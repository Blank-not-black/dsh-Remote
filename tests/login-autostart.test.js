'use strict'

// The registry adapter is faked; even on Windows no login entry is installed.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const vm = require('node:vm')
const net = require('node:net')
const { spawn, spawnSync, execFileSync } = require('node:child_process')
const { once } = require('node:events')
const ROOT = path.resolve(__dirname, '..')
const source = fs.readFileSync(path.join(ROOT, 'gateway.js'), 'utf8')
const context = vm.createContext({ fs, path, crypto, Buffer, URL })
vm.runInContext(source.slice(source.indexOf('// BEGIN LINUX LOGIN VALIDATION'), source.indexOf('// END LINUX LOGIN VALIDATION')), context)
vm.runInContext(source.slice(source.indexOf('// BEGIN LOGIN AUTOSTART'), source.indexOf('// END LOGIN AUTOSTART')), context)
const create = context.createLoginAutostart
test('custom profile login has a separate registration, bundle, and DSH home',async t=>{
  const f=fixture(t),instance='p-'+'1a'.repeat(12),home=path.join(f.home,'lab')
  const env={...f.options.env,DSH_HOME:home,DSH_REMOTE_INSTANCE:instance}
  const manager=create({...f.options,env,port:18921})
  assert.equal((await manager.change(true)).enabled,true)
  const file=path.join(f.home,'.dsh-remote',instance,'autostart','launch.json')
  const config=JSON.parse(fs.readFileSync(file,'utf8'))
  assert.equal(config.env.DSH_HOME,home)
  assert.equal(config.env.DSH_REMOTE_INSTANCE,instance)
  assert.equal(config.env.PORT,'18921')
  assert.ok(f.registry.calls.some(cmd=>cmd.includes('DSHRemoteGateway-'+instance)))
  assert.throws(()=>create({...f.options,env:{...env,DSH_REMOTE_INSTANCE:'p-../invalid'}}),/Invalid DSH_REMOTE_INSTANCE/)
})
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

function fixture(t, overrides = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), overrides.platform === 'linux'
    ? "dsh-login-中文 '空格%h$HOME\\\"-" : "dsh-login-中文 '空格-"))
  const cleanup = []
  t.after(async () => { for (const fn of cleanup) await fn(); fs.rmSync(home, { recursive: true, force: true }) })
  const sourceDir = path.join(home, 'plugin')
  fs.mkdirSync(path.join(sourceDir, 'public'), { recursive: true })
  fs.copyFileSync(path.join(ROOT, 'gateway.js'), path.join(sourceDir, 'gateway.cjs'))
  fs.copyFileSync(path.join(ROOT, 'gateway-stats.cjs'), path.join(sourceDir, 'gateway-stats.cjs'))
  fs.writeFileSync(path.join(sourceDir, 'public', 'admin.html'), '<h1>isolated login gateway</h1>')
  fs.writeFileSync(path.join(sourceDir, 'public', 'version.json'), '{"version":"0.8.0-rc.4"}')
  const registry = { value: '', calls: [], fail: false }
  const options = { home, platform: 'win32', executable: process.execPath, script: path.join(sourceDir, 'gateway.cjs'),
    packaged: false, electron: false, sourceDir, env: { TOKEN: 'login-test-token', TOKEN_FILE: path.join(home, '.dsh-remote', 'token'),
      DSH_REMOTE_FS_ROOT: home, DSH_REMOTE_DSH_CONTROL_MODE: 'disabled', DSH_REMOTE_ANNOUNCEMENTS_URL: '',
      DSH_REMOTE_AUTO_RESTART: '0', UPDATE_CHECK_URL: 'http://127.0.0.1:1', UPDATE_PROXY: '',
      HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: '', NO_PROXY: '*',
      SECRET_UNRELATED: 'never-copy', NODE_OPTIONS: '--inspect', DSH_REMOTE_SUPERVISED: '1', DSH_REMOTE_SUPERVISOR_PID: '999' },
    port: 8787, host: '127.0.0.1', upstream: 'http://127.0.0.1:1',
    run: async code => {
      registry.calls.push(code)
      if (registry.fail) throw Error('denied')
      if (code.includes('.SetValue(')) registry.value = code.match(/\.SetValue\(\$name,'((?:[^']|'')*)'/)[1].replace(/''/g, "'")
      else if (code.includes('.DeleteValue(')) registry.value = ''
      return registry.value
    }, ...overrides }
  return { home, sourceDir, options, registry, manager: create(options), beforeCleanup: fn => cleanup.unshift(fn),
    config: () => JSON.parse(fs.readFileSync(path.join(home, '.dsh-remote', 'autostart', 'launch.json'), 'utf8')) }
}

test('Login startup is opt-in, rejects unsupported platforms and non-boolean changes', async t => {
  const f = fixture(t)
  assert.equal((await f.manager.status()).enabled, false)
  await f.manager.refresh()
  assert.equal(f.registry.calls.length, 1, 'no implicit registration or bundle preparation')
  assert.equal(fs.existsSync(path.join(f.home, '.dsh-remote', 'autostart')), false)
  await assert.rejects(f.manager.change('true'), { code: 'INVALID_ENABLED' })
  const linux = create({ ...f.options, platform: 'linux', systemdAvailable: false })
  assert.equal((await linux.status()).supported, false)
  await assert.rejects(linux.change(true), { code: 'SYSTEMD_UNAVAILABLE' })
})

test('Enable and disable verify registry state; bundle survives plugin removal and excludes unrelated environment', async t => {
  const f = fixture(t)
  assert.equal((await f.manager.change(true)).enabled, true)
  assert.ok(f.registry.value.length <= 260)
  assert.doesNotMatch(f.registry.value, /login-test-token/)
  assert.match(f.registry.value, /-WindowStyle Hidden/)
  const c = f.config()
  assert.equal(c.env.PORT, '8787')
  assert.equal(c.env.TOKEN, 'login-test-token')
  assert.equal(c.env.DSH_UPSTREAM, f.options.upstream)
  for (const key of ['SECRET_UNRELATED', 'NODE_OPTIONS', 'DSH_REMOTE_SUPERVISED', 'DSH_REMOTE_SUPERVISOR_PID']) assert.equal(c.env[key], undefined)
  fs.rmSync(f.sourceDir, { recursive: true })
  assert.equal((await f.manager.status()).enabled, true)
  assert.ok(fs.existsSync(path.join(c.bundle, 'public', 'admin.html')))
  assert.equal((await f.manager.change(false)).enabled, false)
  assert.equal(f.registry.value, '')
})

test('separate Desktop login keeps the legacy registration and persists the instance', async t => {
  const f=fixture(t)
  f.options.env.DSH_REMOTE_INSTANCE='desktop'
  const manager=create(f.options)
  assert.equal((await manager.change(true)).enabled,true)
  assert.ok(f.registry.calls.some(code=>code.includes('DSHRemoteGateway-desktop')))
  const file=path.join(f.home,'.dsh-remote','desktop','autostart','launch.json')
  assert.equal(JSON.parse(fs.readFileSync(file)).env.DSH_REMOTE_INSTANCE,'desktop')
  assert.ok(!fs.existsSync(path.join(f.home,'.dsh-remote','autostart')))
  f.options.env.DSH_REMOTE_INSTANCE='../desktop'
  assert.throws(()=>create(f.options),/Invalid DSH_REMOTE_INSTANCE/)
})

test('Refresh follows port/config changes, refreshes changed bundles and honors disabling', async t => {
  const f = fixture(t)
  await f.manager.change(true)
  const first = f.config()
  const moved = create({ ...f.options, port: 9876, upstream: 'http://127.0.0.1:3333', electron: true })
  await moved.refresh()
  assert.equal(f.config().bundle, first.bundle)
  assert.equal(f.config().env.PORT, '9876')
  assert.equal(f.config().env.DSH_UPSTREAM, 'http://127.0.0.1:3333')
  assert.equal(f.config().env.ELECTRON_RUN_AS_NODE, '1')
  fs.appendFileSync(f.options.script, '\n// updated plugin\n')
  await moved.refresh()
  assert.notEqual(f.config().bundle, first.bundle)
  await moved.change(false)
  const before = fs.readFileSync(path.join(f.home, '.dsh-remote', 'autostart', 'launch.json'), 'utf8')
  await f.manager.refresh()
  assert.equal(fs.readFileSync(path.join(f.home, '.dsh-remote', 'autostart', 'launch.json'), 'utf8'), before)
})

test('Missing files are reported and can be repaired or disabled; foreign entries and system failures are preserved', async t => {
  const f = fixture(t)
  await f.manager.change(true)
  fs.unlinkSync(f.config().args[0])
  assert.equal((await f.manager.status()).code, 'STARTUP_FILES_MISSING')
  // Repair must rebuild a damaged bundle, even when the source fingerprint is unchanged.
  assert.equal((await f.manager.change(true)).enabled, true)
  assert.equal((await f.manager.status()).code, undefined)
  fs.unlinkSync(f.config().args[0])
  assert.equal((await f.manager.change(false)).enabled, false)
  f.registry.value = 'some-other-application.exe'
  await assert.rejects(f.manager.change(true), { code: 'STARTUP_CONFLICT' })
  await assert.rejects(f.manager.change(false), { code: 'STARTUP_CONFLICT' })
  assert.equal(f.registry.value, 'some-other-application.exe')
  f.registry.value = ''
  f.registry.fail = true
  await assert.rejects(f.manager.change(true), /denied/)
  assert.equal(f.registry.value, '')
})

test('Overlapping settings changes do not register twice', async t => {
  const f = fixture(t)
  const first = f.manager.change(true)
  await assert.rejects(f.manager.change(false), { code: 'STARTUP_BUSY' })
  await first
  assert.equal(f.registry.calls.filter(code => code.includes('.SetValue(')).length, 1)
})

async function freePort() {
  const server = net.createServer()
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  await new Promise(resolve => server.close(resolve))
  return port
}

test('Windows login launcher cold-starts independent gateway with DSH offline and no plugin directory', { skip: process.platform !== 'win32', timeout: 30000 }, async t => {
  const f = fixture(t, { port: await freePort() })
  await f.manager.change(true) // Only the fake registry changes.
  const launcher = path.join(f.home, '.dsh-remote', 'autostart', 'launch.ps1')
  const config = f.config()
  // Parse the real PowerShell registration code, without executing registry operations.
  for (const code of f.registry.calls) {
    const encoded = Buffer.from(code, 'utf8').toString('base64')
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$s=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}'));$e=$null;[void][Management.Automation.Language.Parser]::ParseInput($s,[ref]$null,[ref]$e);if($e.Count){exit 1}`], { windowsHide: true })
  }
  fs.rmSync(f.sourceDir, { recursive: true })
  let gatewayPid = null
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', launcher],
    { windowsHide: true, cwd: f.home, env: { ...process.env, HOME: f.home, USERPROFILE: f.home }, stdio: 'ignore' })
  f.beforeCleanup(async () => {
    if (gatewayPid) { try { process.kill(gatewayPid) } catch {} }
    child.kill()
    await Promise.race([once(child, 'exit'), pause(1000)])
    const lease = path.join(f.home, '.dsh-remote', `gateway-supervisor-${config.env.PORT}.json`)
    try { process.kill(JSON.parse(fs.readFileSync(lease)).pid) } catch {}
    await pause(300)
  })
  const base = 'http://127.0.0.1:' + config.env.PORT
  let health
  for (let i = 0; i < 100; i++) {
    try { health = await (await fetch(base + '/health', { signal: AbortSignal.timeout(200) })).json(); if (health.pid) break } catch {}
    await pause(100)
  }
  assert.ok(health?.pid, 'standalone gateway must start from persisted login launcher')
  gatewayPid = health.pid
  assert.equal(health.upstreamReachable, false)
  assert.equal((await fetch(base + '/admin')).status, 200)
  const login = await fetch(base+'/admin',{method:'POST',headers:{origin:base,'content-type':'application/json'},body:JSON.stringify({token:'login-test-token'})})
  assert.equal(login.status,204)
  assert.match(await (await fetch(base + '/admin',{headers:{cookie:login.headers.get('set-cookie').split(';')[0]}})).text(), /isolated login gateway/)
  assert.equal((await fetch(base + '/admin/api/autostart')).status, 401)
  const headers = { authorization: 'Bearer login-test-token', 'content-type': 'application/json' }
  assert.equal((await fetch(base + '/admin/api/autostart', { method: 'POST', headers, body: '{"enabled":"yes"}' })).status, 400)
  assert.equal((await fetch(base + '/admin/api/autostart', { method: 'POST', headers, body: '{"enabled":true,"command":"evil"}' })).status, 400)
  assert.equal((await fetch(base + '/admin/api/autostart', { method: 'DELETE', headers })).status, 405)
  assert.equal((await fetch(base + '/admin/api/autostart', { method: 'POST', headers, body: 'x'.repeat(1200) })).status, 413)
  const state = await (await fetch(base + '/admin/api/autostart', { headers })).json()
  assert.equal(state.ok, true)
  assert.equal(state.enabled, false, 'the real Windows login entry is never installed by this test')
  assert.doesNotMatch(JSON.stringify(state), /login-test-token|launch.json/)
})

function linuxFixture(t, port) {
  const f = fixture(t, { platform: 'linux', systemdAvailable: true, port })
  const xdg = path.join(f.home, 'custom config')
  const dir = path.join(f.home, '.dsh-remote', 'autostart')
  const unitDir = path.join(xdg, 'systemd', 'user')
  const name = 'dsh-remote-login.service'
  Object.assign(f.options.env, { HOME: f.home, USERPROFILE: f.home, DSH_HOME: path.join(f.home, '.dsh'), XDG_CONFIG_HOME: xdg })
  return { ...f, manager: create(f.options), dir, launcher: path.join(dir, 'launch.sh'),
    unit: path.join(unitDir, name), link: path.join(unitDir, 'default.target.wants', name) }
}

const linuxOnly = { skip: process.platform !== 'linux' }
test('Linux login uses a private standalone bundle and only refreshes enabled registrations', linuxOnly, async t => {
  const f = linuxFixture(t, 32123)
  assert.equal((await f.manager.status()).enabled, false)
  await f.manager.refresh()
  assert.ok(!fs.existsSync(f.dir) && !fs.existsSync(f.unit))
  assert.equal((await f.manager.change(true)).enabled, true)
  assert.equal(fs.realpathSync(f.link), fs.realpathSync(f.unit))
  const service = fs.readFileSync(f.unit, 'utf8')
  assert.doesNotMatch(service, /SuccessExitStatus/)
  fs.writeFileSync(f.unit, service.replace('StandardError=null', 'StandardError=null\nSuccessExitStatus=78'))
  assert.equal((await f.manager.status()).code, 'STARTUP_FILES_MISSING')
  await f.manager.change(true)
  assert.equal(fs.readFileSync(f.unit, 'utf8'), service)
  assert.match(service, /WantedBy=default.target/)
  assert.match(service, /ExecStart=:\/bin\/sh .*%%h\$HOME/)
  assert.doesNotMatch(service + fs.readFileSync(f.launcher, 'utf8'), /login-test-token|dsh-remote-gateway/)
  assert.equal(fs.statSync(f.dir).mode & 0o777, 0o700)
  assert.equal(fs.statSync(path.join(f.dir, 'launch.json')).mode & 0o777, 0o600)
  assert.equal(f.config().env.NODE_OPTIONS, undefined)
  assert.equal(f.config().env.DSH_REMOTE_SUPERVISED, undefined)
  const old = f.config().bundle
  fs.appendFileSync(f.options.script, '\n// upgraded')
  const updated = create({ ...f.options, port: 32124 })
  await updated.refresh()
  assert.notEqual(f.config().bundle, old)
  assert.equal((await updated.status()).port, 32124)
  fs.unlinkSync(f.unit)
  assert.equal((await updated.status()).code, 'STARTUP_FILES_MISSING')
  await updated.change(true)
  fs.unlinkSync(f.launcher)
  assert.equal((await updated.status()).code, 'STARTUP_FILES_MISSING')
  await updated.change(true)
  await updated.change(false)
  await f.manager.refresh()
  assert.equal(f.config().env.PORT, '32124')
  assert.ok(!fs.existsSync(f.unit) && !fs.lstatSync(f.link, { throwIfNoEntry: false }))
  assert.equal(f.registry.calls.length, 0)
})

test('Linux login keeps foreign units, masks and conflicting wants links untouched', linuxOnly, async t => {
  const f = linuxFixture(t, 32125)
  fs.mkdirSync(path.dirname(f.link), { recursive: true })
  for (const [file, target] of [[f.unit, null], [f.unit, '/dev/null'], [f.link, '../other.service']]) {
    if (target) fs.symlinkSync(target, file)
    else fs.writeFileSync(file, 'foreign')
    assert.equal((await f.manager.status()).code, 'STARTUP_CONFLICT')
    for (const enabled of [true, false]) await assert.rejects(f.manager.change(enabled), { code: 'STARTUP_CONFLICT' })
    await f.manager.refresh()
    assert.equal(target ? fs.readlinkSync(file) : fs.readFileSync(file, 'utf8'), target || 'foreign')
    fs.unlinkSync(file)
  }
  assert.ok(!fs.existsSync(f.dir))
})

test('Linux login cold-starts the copied gateway once and disabling leaves it online', { ...linuxOnly, timeout: 20000 }, async t => {
  const f = linuxFixture(t, await freePort())
  await f.manager.change(true)
  fs.rmSync(f.sourceDir, { recursive: true })
  const start = () => {
    const child = spawn('/bin/sh', [f.launcher], {
      cwd: f.home, stdio: 'ignore', env: { HOME: f.home, USERPROFILE: f.home,
        DSH_HOME: f.options.env.DSH_HOME, DSH_REMOTE_FS_ROOT: f.home, XDG_CONFIG_HOME: f.options.env.XDG_CONFIG_HOME,
        PATH: '/usr/bin:/bin', NODE_OPTIONS: '--invalid', DSH_REMOTE_SUPERVISED: '1' }
    })
    const done = once(child, 'exit')
    f.beforeCleanup(async () => {
      if (child.exitCode === null && !child.signalCode) child.kill()
      await done
    })
    return { child, done }
  }
  const first = start()
  const base = 'http://127.0.0.1:' + f.options.port
  let health
  for (let i = 0; i < 80 && first.child.exitCode === null; i++) {
    try { health = await (await fetch(base + '/health', { signal: AbortSignal.timeout(250) })).json(); if (health.pid) break } catch {}
    await pause(100)
  }
  assert.ok(health?.pid)
  const login = await fetch(base+'/admin',{method:'POST',headers:{origin:base,'content-type':'application/json'},body:JSON.stringify({token:'login-test-token'})})
  assert.equal(login.status,204)
  assert.match(await (await fetch(base + '/admin',{headers:{cookie:login.headers.get('set-cookie').split(';')[0]}})).text(), /isolated login gateway/)
  assert.equal((await start().done)[0], 0)
  const url = base + '/admin/api/autostart'
  assert.equal((await fetch(url)).status, 401)
  const headers = { authorization: 'Bearer login-test-token', 'content-type': 'application/json' }
  const state = await (await fetch(url, { headers })).json()
  assert.doesNotMatch(JSON.stringify(state), /login-test-token|launch.json/)
  if (state.supported) {
    assert.equal(state.enabled, true)
    assert.equal((await fetch(url, { method: 'POST', headers, body: '{"enabled":true,"command":"evil"}' })).status, 400)
    assert.equal((await (await fetch(url, { method: 'POST', headers, body: '{"enabled":false}' })).json()).enabled, false)
  } else await f.manager.change(false)
  assert.equal((await (await fetch(base + '/health')).json()).pid, health.pid)
})

test('Linux shell launcher restores private settings before supervisor initialization', linuxOnly, async t => {
  const f = linuxFixture(t, crypto.randomInt(40000, 60000))
  // Stop after the real config bootstrap, before any socket or service access.
  fs.writeFileSync(f.options.script, source.slice(0, source.indexOf('// BEGIN GENERATED RELAY HOST')) + `
    const assert = require('node:assert/strict')
    assert.deepEqual(process.argv.slice(2), ['--supervise'])
    assert.equal(process.env.TOKEN, 'login-test-token')
    assert.equal(process.env.PORT, '${f.options.port}')
    assert.equal(process.env.HOST, '127.0.0.1')
    assert.equal(process.env.DSH_REMOTE_SUPERVISED, undefined)
    assert.equal(process.env.NODE_OPTIONS, undefined)
    assert.equal(process.cwd(), path.join(os.homedir(), '.dsh-remote', 'autostart'))
  `)
  await f.manager.change(true)
  fs.rmSync(f.sourceDir, { recursive: true })
  execFileSync('/bin/sh', [f.launcher], {
    cwd: f.home, timeout: 5000, stdio: ['ignore', 'ignore', 'inherit'], env: { HOME: f.home, USERPROFILE: f.home,
      DSH_HOME: f.options.env.DSH_HOME, DSH_REMOTE_FS_ROOT: f.home, XDG_CONFIG_HOME: f.options.env.XDG_CONFIG_HOME,
      PATH: '/usr/bin:/bin', NODE_OPTIONS: '--invalid', DSH_REMOTE_SUPERVISED: '1' }
  })
})

test('Linux login rejects damaged settings before startup and supports repair', linuxOnly, async t => {
  const f = linuxFixture(t, 32126)
  fs.writeFileSync(f.options.script, source.slice(0, source.indexOf('// BEGIN GENERATED RELAY HOST')))
  await f.manager.change(true)
  for (const damage of [
    c => delete c.env, c => delete c.env.HOST, c => delete c.env.HOME, c => delete c.env.PORT,
    c => delete c.env.DSH_UPSTREAM, c => { c.env.PORT = '65536' }, c => { c.env.PORT = '0' },
    c => { c.env.HOST = ' ' }, c => { c.env.HOME = f.sourceDir }, c => { c.bundle = {} },
    c => { c.args[0] = f.options.script }, c => { c.executable = '/bin/sh' },
    c => {
      c.bundle = path.join(f.dir, 'bundle-0123456789abcdef')
      fs.cpSync(path.dirname(c.args[0]), c.bundle, { recursive: true })
      c.args[0] = path.join(c.bundle, 'gateway.cjs')
    }
  ]) {
    const config = f.config()
    damage(config)
    fs.writeFileSync(path.join(f.dir, 'launch.json'), JSON.stringify(config))
    assert.equal((await f.manager.status()).code, 'STARTUP_FILES_MISSING', String(damage))
    const log = path.join(f.home, 'startup.log')
    const fd = fs.openSync(log, 'w')
    let result
    try {
      result = spawnSync('/bin/sh', [f.launcher], { cwd: f.home, timeout: 5000, stdio: ['ignore', fd, fd],
        env: { HOME: f.home, USERPROFILE: f.home, DSH_HOME: f.options.env.DSH_HOME, DSH_REMOTE_FS_ROOT: f.home,
          TOKEN: 'login-test-token', PATH: '/usr/bin:/bin' } })
    } finally { fs.closeSync(fd) }
    assert.equal(result.status, 78, String(damage))
    assert.equal(fs.readFileSync(log, 'utf8'), '[autostart] cannot restore launch configuration\n')
    assert.equal((await f.manager.change(true)).port, 32126)
  }
})

test('Linux login only accepts a verified supervisor conflict as success', linuxOnly, async t => {
  const f = linuxFixture(t, 32127)
  const lease = path.join(f.home, 'gateway-supervisor-32127.json')
  const supervisor = source.slice(source.indexOf('async function runGatewaySupervisor('), source.indexOf("if(process.argv.includes('--supervise')"))
  for (const [linuxLogin, code, alive, expected] of [
    [true, 'EPERM', true, 78], [true, 'EADDRINUSE', false, 78], [true, 'EADDRINUSE', null, 78],
    [true, 'EADDRINUSE', true, 0], [false, 'EADDRINUSE', true, 78],
    [true, 'legacy', true, 0], [false, 'legacy', true, 78]
  ]) {
    fs.writeFileSync(lease, JSON.stringify({ pid: 42 }))
    let exit, closed = false
    const ctx = vm.createContext({ fs, path, crypto, linuxLogin, CRASH_LOG_FILE: path.join(f.home, 'crashes.jsonl'),
      process: { env: { PORT: '32127' }, exit: value => { exit = value } },
      console: { error() {} }, recordCrash() {}, CRASH_CODES: new Set(),
      lockGatewaySupervisor: async () => {
        if (code === 'legacy') return { close() { closed = true } }
        throw Object.assign(Error('private'), { code })
      },
      legacyGatewaySupervisorAlive: async owner => {
        if (alive === null) throw Error('identity unavailable')
        return owner.pid === 42 && alive
      } })
    vm.runInContext(supervisor, ctx)
    await ctx.runGatewaySupervisor()
    assert.equal(exit, expected)
    assert.equal(closed, code === 'legacy')
  }
})
