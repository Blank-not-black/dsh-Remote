'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const { Readable } = require('node:stream')
const { once } = require('node:events')
const { setTimeout: delay } = require('node:timers/promises')
const profiles = import('../packages/plugin/gateway-profile.mjs')

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-coexist-'))
  const root = path.join(home, '.dsh-remote')
  const dsh = path.join(home, '.dsh')
  fs.mkdirSync(root)
  t.after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 6 }))
  return { home, root, dsh }
}

test('first host keeps the original identity and port, even after a restart in reverse order', async t => {
  const { gatewayProfile, configuredPort } = await profiles
  for (const first of ['desktop', 'web']) {
    const { home, root } = fixture(t)
    const second = first === 'web' ? 'desktop' : 'web'
    const choose = name => gatewayProfile({ name }, { home, platform: 'win32' })
    fs.writeFileSync(path.join(root, 'gateway-port'), '8788')
    const a = choose(first), b = choose(second)
    assert.equal(a.dir, root)
    assert.equal(b.dir, path.join(root, second))
    assert.notEqual(a.unit, b.unit)
    assert.equal(b.env.DSH_REMOTE_INSTANCE, second)
    assert.ok(b.conflicts(8788))
    assert.ok(a.conflicts(8789))
    fs.writeFileSync(path.join(root, 'gateway-port'), '9901')
    assert.equal(configuredPort(choose(second).dir), 8789)
    assert.equal(choose(first).dir, root)
    assert.equal(choose(second).env.DSH_REMOTE_DSH_CONTROL_MODE, undefined)
  }
})

test('legacy Desktop launch metadata, dedicated Desktop data and damaged owner records', async t => {
  const { gatewayProfile } = await profiles
  const { home, root } = fixture(t)
  const choose = name => gatewayProfile({ name }, { home, platform: 'linux' })
  fs.writeFileSync(path.join(root, 'dsh-launch.json'), JSON.stringify({kind:'desktop'}))
  assert.equal(choose('web').instance, 'web')
  assert.equal(choose('desktop').instance, '')
  assert.equal(choose('desktop').env.DSH_REMOTE_DSH_CONTROL_MODE, 'disabled')
  fs.writeFileSync(path.join(root, 'gateway-owner'), '../desktop')
  assert.throws(() => choose('desktop'), /gateway-owner/)
  const split = fixture(t)
  fs.mkdirSync(path.join(split.root, 'desktop'))
  fs.writeFileSync(path.join(split.root, 'desktop', 'pairing-host-id'), 'existing')
  assert.equal(gatewayProfile({name:'desktop'}, split).instance, 'desktop')
  assert.equal(gatewayProfile({name:'web'}, split).instance, '')
})

test('profile and canonical data root isolate ports, services, defaults and legacy keys', async t => {
  const { gatewayProfile, configuredPort } = await profiles
  const { home, root, dsh } = fixture(t)
  const otherHome = path.join(home, '.dsh-b')
  fs.writeFileSync(path.join(root, 'token'), 'legacy-web')
  const choose = (name, data = dsh) => gatewayProfile({ name, home: data }, { home, platform: 'linux' })
  const lab = choose('lab'), team = choose('team'), twin = choose('lab', otherHome)
  const webB = choose('web', otherHome), desktopB = choose('desktop', otherHome)
  assert.equal(fs.existsSync(path.join(root, 'gateway-owner')), false)
  const web = choose('web'), desktop = choose('desktop')
  const all = [web, desktop, lab, team, twin, webB, desktopB]
  const ports = all.map(layout => configuredPort(layout.dir, layout.fallback))
  for (const key of ['dir', 'unit', 'instance']) assert.equal(new Set(all.map(row => row[key])).size, all.length)
  assert.equal(new Set(ports).size, all.length)
  assert.deepEqual(ports.slice(0, 2), [8787, 8788])
  for (const layout of all.slice(2)) {
    assert.match(layout.instance, /^p-[a-f0-9]{24}$/)
    assert.equal(layout.dir, path.join(root, layout.instance))
    assert.equal(layout.env.DSH_REMOTE_DSH_CONTROL_MODE, 'disabled')
    assert.equal(layout.env.DSH_REMOTE_INSTANCE, layout.instance)
    assert.equal(fs.existsSync(path.join(layout.dir, 'token')), false)
  }
  assert.equal(twin.env.DSH_HOME, otherHome)
  assert.equal(web.dir, root)
  assert.equal(desktop.instance, 'desktop')
  assert.equal(fs.readFileSync(path.join(web.dir, 'token'), 'utf8'), 'legacy-web')
  assert.equal(choose('lab', path.join(dsh, '..', '.dsh')).instance, lab.instance)
  assert.equal(choose('web', otherHome).instance, webB.instance)
  assert.equal(choose('team').dir, team.dir)
  for (const [i, row] of all.entries()) {
    for (const [j, port] of ports.entries()) assert.equal(row.conflicts(port), i !== j)
  }
  assert.throws(() => choose('../web'), /Invalid DSH profile/)
  assert.throws(() => choose('web', 'relative'), /Invalid DSH_HOME/)
})

test('existing registration pins a nonstandard web root even when the default profile boots first', async t => {
  const { gatewayProfile } = await profiles
  const { home, root, dsh } = fixture(t)
  const data = path.join(home, 'portable')
  fs.writeFileSync(path.join(root, 'gateway-owner'), 'web')
  fs.writeFileSync(path.join(root, 'token'), 'old-portable')
  fs.mkdirSync(path.join(root, 'autostart'))
  fs.writeFileSync(path.join(root, 'autostart/launch.json'), JSON.stringify({env:{DSH_HOME:data,DSH_REMOTE_INSTANCE:'default'}}))
  const choose = dir => gatewayProfile({ name:'web', home:dir }, { home, platform:'win32' })
  const fallback = choose(dsh)
  assert.match(fallback.instance, /^p-[a-f0-9]{24}$/)
  assert.equal(choose(data).dir, root)
  fs.unlinkSync(path.join(root, 'autostart/launch.json'))
  assert.equal(choose(data.toUpperCase()).dir, root)
  assert.equal(choose(dsh).instance, fallback.instance)
  assert.equal(fs.readFileSync(path.join(root,'token'),'utf8'), 'old-portable')
  assert.equal(fs.existsSync(path.join(fallback.dir,'token')), false)
})

test('an explicitly registered old custom profile keeps its credentials when web starts first', async t => {
  const { gatewayProfile } = await profiles
  const { home, root, dsh } = fixture(t)
  fs.writeFileSync(path.join(root, 'token'), 'old-lab')
  fs.writeFileSync(path.join(root, 'dsh-launch.json'), JSON.stringify({profile:'lab',env:{DSH_HOME:dsh}}))
  const choose = name => gatewayProfile({ name, home:dsh }, { home })
  assert.notEqual(choose('web').dir, root)
  assert.equal(choose('lab').dir, root)
  fs.unlinkSync(path.join(root,'dsh-launch.json'))
  assert.notEqual(choose('desktop').dir, root)
  assert.equal(choose('lab').dir, root)
  assert.equal(fs.readFileSync(path.join(root,'token'),'utf8'), 'old-lab')
})

async function listen(server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server.address().port
}
async function until(check) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return
    await delay(100)
  }
  throw Error('gateway did not reach the requested state')
}

test('five plugin instances share a HOME without exchanging cookies, control, trees or ports', {timeout:40000}, async t => {
  const { home, root, dsh } = fixture(t)
  const { gatewayProfile } = await profiles
  const old = { ...process.env }
  for (const key of Object.keys(old)) if (/^(DSH_|TOKEN|UPDATE_)|proxy|secret|api[_-]?key/i.test(key)) delete process.env[key]
  // No access to systemd or an installed DSH. Use the detached Node fallback.
  Object.assign(process.env, { HOME:home, USERPROFILE:home, PATH:home, DSH_HOME:dsh,
    DSH_REMOTE_FS_ROOT:home, DSH_REMOTE_NODE:process.execPath, DSH_REMOTE_GATEWAY_HOST:'127.0.0.1',
    DSH_REMOTE_REDISCOVERY:'0', DSH_REMOTE_ANNOUNCEMENTS_URL:'', NO_PROXY:'*', UPDATE_CHECK_URL:'http://127.0.0.1:1' })
  const hosts = []
  async function setup(name, data = dsh) {
    const desktop = name === 'desktop'
    const label = name + (data === dsh ? '' : '-other')
    const dir = path.join(data, 'profiles', name)
    // Match the host's realpath even when the temporary root is a symlink.
    fs.mkdirSync(dir, {recursive:true})
    const instance = desktop ? 'desktop' : name === 'web' ? '' : gatewayProfile({name,home:data},{home}).instance
    const conf = path.join(root, instance)
    const token = 'test-only-remote-' + label
    const cookie = 'testsession=' + label
    fs.mkdirSync(conf, {recursive:true})
    fs.writeFileSync(path.join(dir,'package.json'), JSON.stringify({dsh:{profile:{bundles:[]}}}))
    fs.writeFileSync(path.join(conf,'token'),token)
    const probe = http.createServer()
    const port = await listen(probe)
    fs.writeFileSync(path.join(conf,'gateway-port'),String(port))
    const upstream = http.createServer((req,res) => {
      if (req.url === '/?token=test') return res.writeHead(303, {location:'/', 'set-cookie':cookie+'; Path=/; HttpOnly'}).end()
      if (req.headers.cookie !== cookie) return res.writeHead(401).end()
      res.writeHead(200, {'content-type':'application/json'}).end(JSON.stringify({ok:true,name:label}))
    })
    const upstreamPort = await listen(upstream)
    const base = 'http://127.0.0.1:'+port
    const cleanup = []
    let handler
    const ctx = {
      get:key => key === 'profileContext' ? {name,dir,home:data} : undefined,
      webServer:{host:'127.0.0.1',port:upstreamPort,register(route){if(route.kind==='prefix')handler=route.handler;return ()=>{}}},
      connection:{authenticatedUrl:base => base+'/?token=test'},
      effect(fn){const dispose=fn();if(typeof dispose==='function') cleanup.push(dispose)},
      agents:{get(){}}, commands:{async list(){return []}}, on(){},
    }
    const call=(route,body,auth=token)=>fetch(base+route,{
      method:body?'POST':'GET',body:body?JSON.stringify(body):undefined,
      headers:{authorization:'Bearer '+auth,'content-type':'application/json','x-dsh-remote-client':'admin'},
      signal:AbortSignal.timeout(1500)})
    const status=()=>call('/health').then(r=>r.json(),()=>null)
    const stop=async()=>{
      cleanup.splice(0).forEach(fn=>fn())
      if(probe.listening)probe.close()
      if((await status())?.service==='dsh-remote'){
        await call('/admin/api/shutdown',{}).catch(()=>{})
        await until(async()=>!(await status()))
      }
      upstream.closeAllConnections();upstream.close()
    }
    const admin = (route, body) => new Promise(done => {
      const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : [])
      Object.assign(req,{method:body?'POST':'GET',url:'/remote/admin/api/'+route,headers:{}})
      handler(req,{setHeader(){},writeHead(){},end:raw=>done(JSON.parse(raw))})
    })
    const host = {name:label,conf,token,cookie,call,status,stop,ctx,admin,port,async start(){
      const plugin=await import('../packages/plugin/index.mjs?test='+label)
      await new Promise(done=>probe.close(done))
      plugin.apply(ctx)
      await until(async()=>{
        const data=await status()
        return data?.upstreamOk && data.upstream==='http://127.0.0.1:'+upstreamPort
      })
      assert.equal((await status()).instance, instance || 'default')
      const state=await (await call('/admin/api/state')).json()
      assert.equal(state.instance, instance || 'default')
      const target=await admin('doctor-target')
      assert.deepEqual(target.gateway, {instance:instance || 'default',port})
      await until(()=>fs.existsSync(path.join(conf,'gateway.enabled')))
      assert.equal(fs.readFileSync(path.join(conf,'dsh-upstream.cookie'),'utf8').trim(),cookie)
    }}
    hosts.push(host)
    return host
  }
  try {
    const web=await setup('web'), desktop=await setup('desktop')
    const lab=await setup('lab')
    await setup('team')
    const otherLab=await setup('lab',path.join(home,'.dsh-b'))
    await Promise.all(hosts.map(host=>host.start()))
    const loaded = await import('../packages/plugin/index.mjs?test=lab')
    assert.throws(() => loaded.apply(otherLab.ctx), /own plugin instance/)
    assert.throws(() => loaded.apply({get:()=>({name:'unverified'})}), /verify DSH profileContext/)
    const trees=[]
    for(const host of hosts){
      const other=host===lab?otherLab:host===desktop?web:desktop
      const result=await host.call('/admin/api/tree',{action:'create',name:host.name,cloud:false})
      assert.equal(result.status,200)
      trees.push(await result.json())
      assert.ok(fs.existsSync(path.join(host.conf,'relay-pilot','integrated','owner-tree.v1')))
      const denied=await host.call('/admin/api/tree',{action:'sync'},other.token)
      assert.ok([401,403].includes(denied.status))
      await denied.body.cancel()
      const proxy=await host.call('/api/upstream-test')
      assert.equal((await proxy.json()).name,host.name)
    }
    assert.equal(new Set(trees.map(t=>t.host)).size, hosts.length)
    assert.equal(new Set(trees.map(t=>t.account)).size, hosts.length)
    const otherPid = (await otherLab.status()).pid
    fs.writeFileSync(path.join(lab.conf,'gateway-port'),String(otherLab.port))
    try {
      assert.equal((await lab.admin('relay')).code, 'GATEWAY_UNREACHABLE')
      assert.equal((await lab.admin('gateway',{action:'stop'})).ok,false)
    } finally { fs.writeFileSync(path.join(lab.conf,'gateway-port'),String(lab.port)) }
    assert.equal((await lab.admin('gateway',{action:'stop'})).ok,true)
    assert.equal(fs.readFileSync(path.join(lab.conf,'gateway.enabled'),'utf8').trim(),'off')
    assert.equal(fs.readFileSync(path.join(otherLab.conf,'gateway.enabled'),'utf8').trim(),'on')
    assert.equal((await otherLab.status()).pid,otherPid)
    const pid=(await web.status()).pid
    await desktop.stop()
    assert.equal((await web.status()).pid,pid)
    assert.equal(fs.readFileSync(path.join(web.conf,'dsh-upstream.cookie'),'utf8').trim(),web.cookie)
  } finally {
    await Promise.allSettled(hosts.map(h=>h.stop()))
    for(const k of Object.keys(process.env)) if(!(k in old))delete process.env[k]
    Object.assign(process.env,old)
  }
})
