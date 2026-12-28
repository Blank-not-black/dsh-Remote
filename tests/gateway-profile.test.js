'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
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

test('two plugin instances share a HOME without exchanging cookies, control, trees or ports', {timeout:40000}, async t => {
  const { home, root, dsh } = fixture(t)
  const old = { ...process.env }
  for (const key of Object.keys(old)) if (/^(DSH_|TOKEN|UPDATE_)|proxy|secret|api[_-]?key/i.test(key)) delete process.env[key]
  // No access to systemd or an installed DSH. Use the detached Node fallback.
  Object.assign(process.env, { HOME:home, USERPROFILE:home, PATH:home, DSH_HOME:dsh,
    DSH_REMOTE_FS_ROOT:home, DSH_REMOTE_NODE:process.execPath, DSH_REMOTE_GATEWAY_HOST:'127.0.0.1',
    DSH_REMOTE_REDISCOVERY:'0', DSH_REMOTE_ANNOUNCEMENTS_URL:'', NO_PROXY:'*', UPDATE_CHECK_URL:'http://127.0.0.1:1' })
  const hosts = []
  async function setup(name) {
    const desktop = name === 'desktop'
    const dir = path.join(dsh, 'profiles', name)
    const conf = desktop ? path.join(root, 'desktop') : root
    const token = 'test-only-remote-' + name
    const cookie = 'testsession=' + name
    fs.mkdirSync(dir, {recursive:true})
    fs.mkdirSync(conf, {recursive:true})
    fs.writeFileSync(path.join(dir,'package.json'), JSON.stringify({dsh:{profile:{bundles:[]}}}))
    fs.writeFileSync(path.join(conf,'token'),token)
    const probe = http.createServer()
    const port = await listen(probe)
    fs.writeFileSync(path.join(conf,'gateway-port'),String(port))
    const upstream = http.createServer((req,res) => {
      if (req.url === '/?token=test') return res.writeHead(303, {location:'/', 'set-cookie':cookie+'; Path=/; HttpOnly'}).end()
      if (req.headers.cookie !== cookie) return res.writeHead(401).end()
      res.writeHead(200, {'content-type':'application/json'}).end(JSON.stringify({ok:true,name}))
    })
    const upstreamPort = await listen(upstream)
    const base = 'http://127.0.0.1:'+port
    const cleanup = []
    const ctx = {
      get:key => key === 'profileContext' ? {name,dir,home:dsh} : undefined,
      webServer:{host:'127.0.0.1',port:upstreamPort,register(){return ()=>{}}},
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
    const host = {name,conf,token,cookie,call,status,stop,async start(){
      const plugin=await import('../packages/plugin/index.mjs?test='+name)
      await new Promise(done=>probe.close(done))
      plugin.apply(ctx)
      await until(async()=>{
        const data=await status()
        return data?.upstreamOk && data.upstream==='http://127.0.0.1:'+upstreamPort
      })
      assert.equal((await status()).instance, desktop?'desktop':'default')
      assert.equal(fs.readFileSync(path.join(conf,'dsh-upstream.cookie'),'utf8').trim(),cookie)
    }}
    hosts.push(host)
    return host
  }
  try {
    const web=await setup('web'), desktop=await setup('desktop')
    await Promise.all([desktop.start(),web.start()])
    const trees=[]
    for(const host of hosts){
      const other=host===desktop?web:desktop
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
    assert.notEqual(trees[0].host,trees[1].host)
    assert.notEqual(trees[0].account,trees[1].account)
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
