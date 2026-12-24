// Local-owner only. ZIP bytes stay in the profile and are never extracted or executed.
import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { uptime } from 'node:os'
import { readDshui } from './dshui-archive.mjs'
import { validateManifest, validatePageDefinition, validateJsonData, isPlainObject } from './remote-ui-protocol.mjs'
import { createCpuSampler, measureMemoryPercent } from './remote-extensions.mjs'

const limit = 8 * 1024 * 1024
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
function fail(code = 'PACKAGE_INVALID', status = 400) {
  throw Object.assign(new Error(code), { code, status })
}
function decode(archive, nonce = randomUUID()) {
  try {
    if (typeof archive !== 'string' || archive.length > 699052 || !/^[0-9a-f-]{36}$/.test(nonce)) fail()
    const bytes = Buffer.from(archive,'base64')
    if (bytes.toString('base64') !== archive) fail()
    const {manifest:raw, page} = readDshui(bytes)
    const {dataSource:source = 'static', ...fields} = raw
    const manifest = validateManifest(fields)
    const {extensionId, name, version, entries, permissions, methods} = manifest
    if (!extensionId.startsWith('dshui:') || entries.length !== 1 || entries[0] !== 'plugins' ||
        methods.length || permissions.length || version.length > 32 ||
        !['static','system','feed'].includes(source) || /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name)) fail()
    const definition = validatePageDefinition(page, manifest)
    if (Object.values(definition.actions).some(action => action.type !== 'set')) fail()
    // Keep space for the host's reserved live fields. Validate them at import as well.
    if (source !== 'static') {
      const keys = source === 'feed' ? ['feed','connected'] : ['cpu','memory','uptime']
      if (keys.some(key => Object.hasOwn(definition.state.remote,key))) fail()
      validatePageDefinition({...page,state:{...page.state, remote:{
        ...page.state.remote, ...Object.fromEntries(keys.map(k=>[k,0])),
      }}},manifest)
    }
    const hash = digest(bytes)
    // A replacement (even with a reused version), uninstall/reinstall or rollback
    // must not accidentally inherit grants from another installation.
    const identity = version + '.' + digest(hash + nonce).slice(0,24)
    const registration = {...fields,version:identity}
    validateManifest(registration)
    return {archive,nonce,manifest:registration,page,
      info:{extensionId,name,version,hash,source}}
  } catch { fail() }
}

function readStore(file) {
  try {
    const stat = lstatSync(file)
    if (!stat.isFile() || stat.size > limit) fail()
    return readFileSync(file,'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return '[]'
    fail('PACKAGE_STORAGE',500)
  }
}

function serialize(rows) {
  const save = item => item && {archive:item.archive,nonce:item.nonce}
  const text = JSON.stringify([...rows.values()].map(({current,previous,enabled}) =>
    ({current:save(current),previous:save(previous),enabled})))
  if (rows.size > 32 || Buffer.byteLength(text) > limit) fail('PACKAGE_LIMIT',413)
  return text
}

function persist(file, text, revision) {
  const temp = file + '.' + randomUUID()
  let created = false
  try {
    writeFileSync(temp,text,{flag:'wx',mode:0o600})
    created = true
    if (digest(readStore(file)) !== revision) fail('PACKAGE_CHANGED',409)
    renameSync(temp,file)
  } catch (error) {
    if (created) { try { unlinkSync(temp) } catch {} }
    if (error.code === 'PACKAGE_CHANGED') throw error
    fail('PACKAGE_STORAGE',500)
  }
}

export function createPagePackages(dir, admin) {
  const file = join(dir,'dshui-packages.json')
  const original = readStore(file)
  let revision = digest(original)
  let rows = new Map()
  const live = new Map()
  const cpu = createCpuSampler()
  let timer, metrics
  function sample() {
    return {cpu:cpu(),memory:measureMemoryPercent(),uptime:Math.floor(uptime())}
  }
  function tick() {
    const targets = [...live.entries()].filter(([id,item])=>item.source === 'system' && admin.hasPages(id))
    if (!targets.length) {
      clearInterval(timer)
      timer = metrics = undefined
      return
    }
    metrics = sample()
    for (const [,item] of targets) item.handle.emit(metrics)
  }
  function activate(row) {
    if (!row?.enabled) return
    const {manifest,page,info:{extensionId:id,source}} = row.current
    const item = {source,feed:null}
    item.handle = admin.registerPackage(manifest, () => {
      if (source === 'static') return page
      if (source === 'system' && !timer) {
        metrics = sample()
        timer = setInterval(tick,3000)
        timer.unref()
      }
      const data = source === 'system' ? metrics : {feed:item.feed,connected:item.feed !== null}
      return {...page,state:{...page.state,remote:{...page.state.remote,...data}}}
    })
    live.set(id,item)
  }
  function deactivate(id) {
    live.get(id)?.handle.dispose()
    live.delete(id)
  }
  function dispose() {
    clearInterval(timer)
    for (const id of live.keys()) deactivate(id)
  }
  const saved = JSON.parse(original)
  if (!Array.isArray(saved) || saved.length > 32) fail('PACKAGE_STORAGE',500)
  for (const entry of saved) {
    const restore = v => {
      if (typeof v?.nonce !== 'string') fail('PACKAGE_STORAGE',500)
      return decode(v.archive,v.nonce)
    }
    const current = restore(entry.current)
    const previous = entry.previous && restore(entry.previous)
    const id = current.info.extensionId
    if (rows.has(id) || typeof entry.enabled !== 'boolean' || (previous && previous.info.extensionId !== id))
      fail('PACKAGE_STORAGE',500)
    rows.set(id,{current,previous,enabled:entry.enabled})
  }
  try { for (const row of rows.values()) activate(row) }
  catch (error) { dispose(); throw error }

  function summary({current,enabled,previous}) {
    return {...current.info,enabled,previousVersion:previous?.info.version || ''}
  }
  const list = () => ({ok:true,revision,packages:[...rows.values()].map(summary)})
  function manage(input) {
    const {action,archive} = input
    if (action === 'packages.list') return list()
    if (action === 'packages.inspect') return {ok:true,package:summary({current:decode(archive),enabled:true})}
    if (input.revision !== revision) fail('PACKAGE_CHANGED',409)
    const incoming = action === 'packages.install' && decode(archive)
    const id = incoming ? incoming.info.extensionId : input.extensionId
    const old = rows.get(id)
    const next = new Map(rows)
    if (incoming) {
      if (old?.current.info.hash === incoming.info.hash) return list()
      next.set(id,{current:incoming,previous:old?.current,enabled:old?.enabled ?? true})
    } else if (!old) fail('PACKAGE_CHANGED',409)
    else if (action === 'packages.remove') next.delete(id)
    else if (action === 'packages.enable' || action === 'packages.disable') {
      const enabled = action === 'packages.enable'
      if (enabled === old.enabled) return list()
      next.set(id,{...old,enabled})
    } else if (action === 'packages.rollback' && old.previous) {
      next.set(id,{current:decode(old.previous.archive),previous:old.current,enabled:old.enabled})
    } else fail()
    const text = serialize(next)
    // The namespace is reserved. Complete validation and atomic storage before
    // retiring page IDs so failed writes leave live views and feed data intact.
    persist(file,text,revision)
    deactivate(id)
    try {
      activate(next.get(id))
    } catch {
      // Synchronous activation cannot interleave with requests.
      persist(file,serialize(rows),digest(text))
      activate(old)
      fail('PACKAGE_CONFLICT',409)
    }
    rows = next
    revision = digest(text)
    return list()
  }
  function publish(id, data) {
    const item = live.get(id)
    if (item?.source !== 'feed') return false
    const feed = validateJsonData(data,{maxDepth:12,maxStringLength:16384})
    if (feed !== null && (!isPlainObject(feed) || Buffer.byteLength(JSON.stringify(feed)) > 16384)) fail()
    if (!item.handle.emit({feed,connected:feed !== null})) return false
    item.feed = feed
    return true
  }
  return {manage,publish,dispose}
}
