import { lstatSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'

const limit = 65536
const object = v => v && typeof v === 'object' && !Array.isArray(v)
const identifier = v => typeof v === 'string' && v.length > 0 && v.length <= 256 && !/[\x00-\x1f\x7f]/.test(v)
const contextValid = v => object(v) && Object.entries(v).every(([k,id]) =>
  ['sessionId','workspaceId'].includes(k) && identifier(id) && id.length <= 128 && id === id.trim())
const resourceValid = id => typeof id === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(id) && !id.includes('..')
const list = a => Array.isArray(a) && new Set(a).size === a.length
function fail(status = 400, code = 'INVALID_GRANT') {
  throw Object.assign(new Error(code), {status, code})
}
function valid(row) {
  return object(row) && Object.keys(row).every(k => ['scope','extensionId','version','context','methods','resources'].includes(k)) &&
    identifier(row.scope) && identifier(row.extensionId) && identifier(row.version) && contextValid(row.context) &&
    (row.methods === undefined || (object(row.methods) && Object.entries(row.methods).every(([k,v]) =>
      identifier(k) && ['read','write'].includes(v)))) &&
    (row.resources === undefined || (list(row.resources) && row.resources.every(resourceValid)))
}
export function readGrants(dir) {
  const file = join(dir, 'remote-extension-grants.json')
  try {
    const info = lstatSync(file)
    if (info.isFile() && info.size <= limit) {
      const rows = JSON.parse(readFileSync(file, 'utf8'))
      if (Array.isArray(rows) && rows.every(valid)) return rows
    }
  } catch (error) {
    if (error.code === 'ENOENT') return []
  }
  fail(409, 'INVALID_GRANT_FILE')
}

function persist(dir, rows) {
  const file = join(dir, 'remote-extension-grants.json')
  const data = JSON.stringify(rows, null, 2) + '\n'
  if (Buffer.byteLength(data) > limit) fail(413,'GRANT_LIMIT')
  const temp = file + '.' + randomUUID()
  try {
    writeFileSync(temp, data, {flag:'wx', mode:0o600})
    renameSync(temp, file)
  } catch (error) {
    if (error.code !== 'EEXIST') { try { unlinkSync(temp) } catch {} }
    fail(500, 'GRANT_WRITE_FAILED')
  }
}

// Read, check the submitted snapshot and replace synchronously within the owning host.
export function manageGrants(dir, admin, keys, input) {
  const device = keys?.entries?.find(entry => entry.id === input?.deviceId)
  if (!device) fail(404,'DEVICE_NOT_FOUND')
  const scope = 'device:' + device.id
  const readOnly = !!device.hostStateReadOnly
  const enabled = !!keys.enabled && (!device.expiresAt || device.expiresAt > Date.now())
  const extensions = admin.catalog()
  const rows = readGrants(dir)
  const revision = () => createHash('sha256').update(JSON.stringify([scope,enabled,readOnly,extensions,rows])).digest('hex')
  const snapshot = () => ({ok:true,enabled,readOnly,extensions,revision:revision(),
    grants:rows.flatMap((row,rule) => row.scope === scope ? [{...row,rule}] : [])})
  if (input.action === 'list') return snapshot()
  if (input.revision !== revision()) fail(409,'GRANTS_CHANGED')
  const {rule,extensionId,version,context,methods,resources} = input
  const old = Number.isInteger(rule) && rows[rule]
  if (rule !== undefined && old?.scope !== scope) fail()
  if (input.action === 'revoke' && old) {
    rows.splice(rule,1)
  } else if (input.action === 'save') {
    if (!enabled) fail(403,'DEVICE_DISABLED')
    const ext = extensions.find(e => e.extensionId === extensionId && e.version === version)
    if (!ext || (old && (old.extensionId !== extensionId || old.version !== version))) fail(409,'GRANTS_CHANGED')
    if (!contextValid(context) || !list(methods) || !list(resources) || resources.length > 64 ||
        resources.some(id => !resourceValid(id) || (!ext.dynamicResources && !ext.resources.includes(id)))) fail()
    if (rows.some(row => row !== old && row.scope === scope && row.extensionId === extensionId &&
        row.version === version && row.context.workspaceId === context.workspaceId &&
        row.context.sessionId === context.sessionId)) fail(409,'DUPLICATE_CONTEXT')
    const effects = Object.fromEntries(methods.map(id => {
      const method = ext.methods.find(m => m.id === id)
      if (!method || !['read','write'].includes(method.effect)) fail()
      if (method.effect === 'write' && (readOnly || input.confirmWrite !== true)) fail(403,'WRITE_DENIED')
      return [id,method.effect]
    }))
    const row = {scope,extensionId,version,context,methods:effects,resources}
    if (!valid(row)) fail()
    rows[rule ?? rows.length] = row
  } else fail()
  persist(dir,rows)
  admin.invalidate(scope, old ? old.extensionId : extensionId)
  return snapshot()
}
