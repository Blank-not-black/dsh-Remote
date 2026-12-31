import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'

const scoped = /^p-[a-f0-9]{24}$/
const legacy = name => name === 'web' || name === 'desktop'

function read(path) {
  try { return readFileSync(path, 'utf8').trim() }
  catch (error) { if (error.code !== 'ENOENT') throw error }
}

export function configuredPort(dir, fallback) {
  const value = read(join(dir, 'gateway-port'))
  return /^\d+$/.test(value) && Number(value) > 0 && Number(value) <= 65535 ? Number(value) : fallback
}

function hasState(dir) {
  return ['gateway-profile-id', 'token', 'gateway-port', 'gateway.enabled', 'pairing-host-id',
    'dsh-launch.json', 'autostart/launch.json', 'relay-pilot/integrated/owner-tree.v1']
    .some(file => existsSync(join(dir, file)))
}

// Publish complete records without replacing a concurrent startup's choice.
function claim(file, value) {
  const tmp = file + '.' + randomUUID()
  writeFileSync(tmp, value + '\n', { flag: 'wx', mode: 0o600 })
  try { linkSync(tmp, file) }
  catch (error) { if (error.code !== 'EEXIST') throw error }
  finally { unlinkSync(tmp) }
  return read(file)
}

function canonical(dir, platform) {
  if (!isAbsolute(dir) || /[\0\r\n]/.test(dir)) throw Error('Invalid DSH_HOME')
  try { dir = realpathSync(dir) }
  catch (error) { if (error.code !== 'ENOENT') throw error }
  dir = resolve(dir)
  return platform === 'win32' ? dir.toLowerCase() : dir
}

function profileId(dir, name, platform) {
  const key = [canonical(dir, platform), platform === 'win32' ? name.toLowerCase() : name]
  return 'p-' + createHash('sha256').update(JSON.stringify(key)).digest('hex').slice(0, 24)
}

function launchAt(dir, file) {
  const value = read(join(dir, file))
  if (value === undefined) return null
  try { return JSON.parse(value) }
  catch { throw Error('Invalid ' + file) }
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
    const launch = launchAt(root, 'dsh-launch.json')
    if (launch?.kind === 'desktop' || launch?.profile === 'desktop') owner = 'desktop'
    else if (launch?.profile === 'web') owner = 'web'
    else {
      const sibling = profile === 'web' ? 'desktop' : 'web'
      const alongside = dshHome && existsSync(join(dshHome, 'profiles', sibling, 'node_modules', 'dsh-remote-plugin', 'package.json'))
      owner = alongside ? 'web' : profile
    }
  }
  mkdirSync(root, { recursive: true, mode: 0o700 })
  claim(file, owner)
  return primary(root, profile, dshHome)
}

// An old Windows launch file identifies both the profile and its data root.
// A login registration may also identify the data root. Never let a different
// root inherit an old token just because both profiles happen to be named web.
function legacySlot(root, name, dshHome, platform, id, standardHome) {
  const primaryOwner = read(join(root, 'gateway-owner'))
  if (primaryOwner !== undefined && !legacy(primaryOwner)) throw Error('Invalid gateway-owner')
  const primaryLaunch = launchAt(root, 'dsh-launch.json')
  const customOwner = !primaryOwner && (primaryLaunch?.profile && !legacy(primaryLaunch.profile)
    || existsSync(join(root, 'gateway-profile-id')))
  for (const slot of legacy(name) ? ['', name] : ['']) {
    const dir = join(root, slot)
    if (slot && customOwner && !hasState(dir)) continue
    const record = read(join(dir, 'gateway-profile-id'))
    if (record !== undefined) {
      if (!scoped.test(record)) throw Error('Invalid gateway-profile-id')
      if (record === id) return slot
      continue
    }
    const launch = slot ? launchAt(dir, 'dsh-launch.json') : primaryLaunch
    const owner = slot || primaryOwner
    if (owner && owner !== name) continue
    const declared = launch?.kind === 'desktop' ? 'desktop' : launch?.profile
    if (declared && declared !== name) continue
    if (!legacy(name) && !(declared === name && launch.env?.DSH_HOME)) continue
    const login = launchAt(dir, 'autostart/launch.json')
    if (login?.env?.DSH_REMOTE_INSTANCE && login.env.DSH_REMOTE_INSTANCE !== (slot || 'default')) continue
    const roots = [launch?.env?.DSH_HOME, login?.env?.DSH_HOME].filter(Boolean)
    if (!roots.length && !standardHome) continue
    if (roots.some(path => profileId(path, name, platform) !== id)) continue
    if (legacy(name) && !owner && !declared && !standardHome) continue
    if (legacy(name) && !customOwner && (primary(root, name, dshHome) === name ? '' : name) !== slot) continue
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    if (claim(join(dir, 'gateway-profile-id'), id) === id) return slot
  }
  return id
}

function peerPorts(root, instance) {
  const ports = new Set()
  if (instance) ports.add(configuredPort(root, 8787))
  for (const peer of readdirSync(root, { withFileTypes: true })) {
    if (peer.name === instance || !peer.isDirectory() || !(legacy(peer.name) || scoped.test(peer.name))) continue
    const dir = join(root, peer.name)
    if (hasState(dir)) ports.add(configuredPort(dir, 8788))
  }
  return ports
}

export function gatewayProfile(profile, { home = homedir(), platform = process.platform } = {}) {
  const root = join(home, '.dsh-remote')
  const name = profile?.name
  if (profile && !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(name || '')) throw Error('Invalid DSH profile')
  const standard = join(home, '.dsh')
  const dshHome = profile?.home || standard
  const standardHome = !profile || canonical(dshHome, platform) === canonical(standard, platform)
  const id = profile && profileId(dshHome, name, platform)
  // Once assigned, never move a scoped installation back to the legacy root.
  const instance = !profile ? '' : hasState(join(root, id)) ? id :
    legacySlot(root, name, dshHome, platform, id, standardHome)
  const dir = join(root, instance)
  let fallback = !instance ? 8787 : scoped.test(instance) ? 18000 + parseInt(id.slice(2, 10), 16) % 10000 : 8788
  if (instance) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const ports = peerPorts(root, instance)
    while (ports.has(fallback) && fallback < 65535) fallback++
    if (ports.has(fallback)) throw Error('No available gateway port')
    const file = join(dir, 'gateway-port')
    if (!existsSync(file)) claim(file, fallback)
  }
  const unit = instance ? 'dsh-remote-' + instance + '-gateway' : 'dsh-remote-gateway'
  const env = { DSH_REMOTE_INSTANCE: instance || 'default' }
  if (profile) env.DSH_HOME = dshHome
  if (platform === 'linux' && profile && (name !== 'web' || !standardHome)) {
    if (name === 'desktop') env.DSH_REMOTE_DSH_SERVICE = 'dsh-desktop'
    env.DSH_REMOTE_DSH_CONTROL_MODE = 'disabled'
  }
  function conflicts(port) {
    return !!profile && peerPorts(root, instance).has(Number(port))
  }
  return { dir, instance, unit, fallback, env, conflicts }
}
