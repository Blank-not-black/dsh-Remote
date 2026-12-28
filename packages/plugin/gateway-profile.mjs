import { existsSync, linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'

function read(path) {
  try { return readFileSync(path, 'utf8').trim() }
  catch (error) { if (error.code !== 'ENOENT') throw error }
}

export function configuredPort(dir, fallback) {
  const value = read(join(dir, 'gateway-port'))
  return /^\d+$/.test(value) && Number(value) > 0 && Number(value) <= 65535 ? Number(value) : fallback
}

function hasState(dir) {
  return ['token', 'gateway-port', 'gateway.enabled', 'pairing-host-id', 'relay-pilot/integrated/owner-tree.v1']
    .some(file => existsSync(join(dir, file)))
}

// The first profile keeps the legacy location, even if it is stopped or
// removed later. An existing split installation always takes precedence.
function primary(root, profile, dshHome) {
  const file = join(root, 'gateway-owner')
  const recorded = read(file)
  if (recorded !== undefined) {
    if (recorded !== 'web' && recorded !== 'desktop') throw Error('Invalid gateway-owner')
    return recorded
  }
  const desktop = hasState(join(root, 'desktop'))
  const web = hasState(join(root, 'web'))
  if (desktop && web) throw Error('Ambiguous gateway profiles')
  let owner = desktop ? 'web' : web ? 'desktop' : undefined
  if (!owner) {
    let launch
    try { launch = JSON.parse(read(join(root, 'dsh-launch.json')) || 'null') } catch {}
    if (launch?.kind === 'desktop' || launch?.profile === 'desktop') owner = 'desktop'
    else if (launch?.profile === 'web') owner = 'web'
    else {
      const sibling = profile === 'web' ? 'desktop' : 'web'
      const alongside = dshHome && existsSync(join(dshHome, 'profiles', sibling, 'node_modules', 'dsh-remote-plugin', 'package.json'))
      owner = alongside ? 'web' : profile
    }
  }
  // Publish a complete claim without replacing a concurrent startup's choice.
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const tmp = file + '.' + randomUUID()
  writeFileSync(tmp, owner + '\n', { flag: 'wx', mode: 0o600 })
  try { linkSync(tmp, file) }
  catch (error) { if (error.code !== 'EEXIST') throw error }
  finally { unlinkSync(tmp) }
  return primary(root, profile, dshHome)
}

export function gatewayProfile(profile, { home = homedir(), platform = process.platform } = {}) {
  const root = join(home, '.dsh-remote')
  const name = profile?.name
  const managed = name === 'web' || name === 'desktop'
  const instance = managed && primary(root, name, profile.home) !== name ? name : ''
  const dir = join(root, instance)
  const mainPort = instance ? configuredPort(root, 8787) : 8787
  const fallback = !instance ? 8787 : mainPort === 8788 ? 8789 : 8788
  if (instance) {
    // Persist the second listener so changing the primary's port later
    // cannot silently move a paired computer on the next startup.
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    try { writeFileSync(join(dir, 'gateway-port'), fallback + '\n', { flag: 'wx', mode: 0o600 }) }
    catch (error) { if (error.code !== 'EEXIST') throw error }
  }
  const other = name === 'desktop' ? 'web' : 'desktop'
  const unit = instance ? 'dsh-remote-' + name + '-gateway' : 'dsh-remote-gateway'
  const env = { DSH_REMOTE_INSTANCE: instance || 'default' }
  if (name === 'desktop' && platform === 'linux') {
    env.DSH_REMOTE_DSH_SERVICE = 'dsh-desktop'
    env.DSH_REMOTE_DSH_CONTROL_MODE = 'disabled'
  }
  function conflicts(port) {
    if (!managed) return false
    if (instance) return Number(port) === configuredPort(root, 8787)
    const peer = join(root, other)
    return hasState(peer) && Number(port) === configuredPort(peer, 8788)
  }
  return { dir, instance, unit, fallback, env, conflicts }
}
