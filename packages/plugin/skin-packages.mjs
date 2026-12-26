// Only reached through the authenticated, same-origin loopback console.
// Desktop changes its loopback port on restart, so the profile owns this library.
import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import pack from './skills/dsh-remote-skin/scripts/pack.cjs'

const limit = 16 * 1024 * 1024
const digest = text => createHash('sha256').update(text).digest('hex')
function fail(code, status) { throw Object.assign(new Error(code), { code, status }) }
function read(file) {
  try {
    const stat = lstatSync(file)
    if (!stat.isFile() || stat.size > limit) fail('SKIN_STORAGE', 500)
    return readFileSync(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return '{"version":1,"active":null,"rows":[]}'
    fail('SKIN_STORAGE', 500)
  }
}

function write(file, text, revision) {
  if (Buffer.byteLength(text) > limit) fail('SKIN_LIMIT', 413)
  const temp = file + '.' + randomUUID()
  let created = false
  try {
    writeFileSync(temp, text, {flag:'wx', mode:0o600})
    created = true
    if (digest(read(file)) !== revision) fail('SKIN_CHANGED', 409)
    renameSync(temp, file)
  } catch (error) {
    if (created) { try { unlinkSync(temp) } catch {} }
    if (error.code === 'SKIN_CHANGED') throw error
    fail('SKIN_STORAGE', 500)
  }
}

export function manageSkins(dir, input) {
  const file = join(dir, 'skin-packages.json')
  const raw = read(file), revision = digest(raw)
  let state
  try { state = JSON.parse(raw) } catch { fail('SKIN_STORAGE', 500) }
  const rows = state?.rows
  const validId = id => typeof id === 'string' && /^custom:[a-z][a-z0-9-]{0,39}$/.test(id)
  if (state?.version !== 1 || !Array.isArray(rows) || rows.length > 12 ||
      rows.some(row => !validId(row?.id) || typeof row.current !== 'string' ||
        (row.previous !== undefined && typeof row.previous !== 'string')) ||
      new Set(rows.map(row => row.id)).size !== rows.length ||
      (state.active !== null && !rows.some(row => row.id === state.active))) fail('SKIN_STORAGE', 500)
  const { action, id, text } = input || {}
  const selected = () => rows.find(row => row.id === state.active)?.current || null
  if (action === 'current') return { ok:true, current:selected() }
  if (action === 'list') return { ok:true, revision, active:state.active,
    rows:rows.map(({id,current,previous}) => ({ id, current, previous:!!previous })) }
  const row = rows.find(item => item.id === id)
  if (action === 'deselect') {
    if (state.active !== id) fail('SKIN_CHANGED', 409)
    state.active = null
  } else {
    if (input?.revision !== revision) fail('SKIN_CHANGED', 409)
    if (!validId(id)) fail('SKIN_INVALID', 400)
    if (action === 'install') {
      if (row && row.current !== text) {
        row.previous = row.current
        row.current = text
      } else if (!row) {
        if (rows.length >= 12) fail('SKIN_LIMIT', 413)
        rows.push({id, current:text})
      }
      state.active = id
    } else if (!row) fail('SKIN_CHANGED', 409)
    else if (action === 'select') state.active = id
    else if (action === 'rollback' && row.previous) {
      const backup = row.previous
      row.previous = row.current
      row.current = backup
    } else if (action === 'remove') {
      rows.splice(rows.indexOf(row), 1)
      if (state.active === id) state.active = null
    } else fail('SKIN_INVALID', 400)
  }
  const current = rows.find(item => item.id === id)?.current
  if (action !== 'deselect' && action !== 'remove') {
    let skin
    try { skin = pack.parse(current) } catch { fail('SKIN_INVALID', 400) }
    if ('custom:' + skin.id !== id) fail('SKIN_INVALID', 400)
  }
  const next = JSON.stringify(state)
  if (next !== raw) write(file, next, revision)
  return { ok:true, revision:digest(next), current }
}
