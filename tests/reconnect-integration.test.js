'use strict'
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),http=require('node:http'),crypto=require('node:crypto')
const {createRealisticStack}=require('./fixtures/realistic-stack.cjs')
function handshake(base,ticket){return new Promise((resolve,reject)=>{
 const req=http.request(new URL(base+'/api/events.mux?ticket='+encodeURIComponent(ticket)),{headers:{Connection:'Upgrade',Upgrade:'websocket','Sec-WebSocket-Version':'13','Sec-WebSocket-Key':crypto.randomBytes(16).toString('base64')}})
 req.setTimeout(3000,()=>req.destroy(Error('timeout')));req.once('upgrade',(r,socket)=>{socket.destroy();resolve(r.statusCode)});req.once('response',r=>{r.resume();resolve(r.statusCode)});req.once('error',reject);req.end()
})}
test('Both frontends repeatedly reconnect using fresh gateway tickets, beyond the four-use limit',async t=>{
 const stack=await createRealisticStack();t.after(()=>stack.stop())
 for(const file of ['public/app.js','public/desktop/desktop.js']){
  const source=fs.readFileSync(path.join(__dirname,'..',file),'utf8'),start=source.indexOf('let wsTicketPromise = null'),end=source.indexOf('async function rpc(',start)
  const state={server:stack.base,token:stack.token,wsTicket:{value:'previous-instance',expiresAt:Date.now()+90000,token:stack.token,server:stack.base}}
  const c=vm.createContext({state,Date,fetch,AbortSignal,CAP:null,apiUrl:p=>stack.base+p,clientIdHeaders:()=>({}),activeGatewayCapability:()=>true,captureConnection:()=>({valid:()=>true})})
  vm.runInContext(source.slice(start,end),c)
  const tickets=new Set()
  for(let i=0;i<8;i++){const ticket=await c.getWsTicket();tickets.add(ticket);assert.equal(await handshake(stack.base,ticket),101)}
  assert.equal(tickets.size,8)
 }
})
test('Explicit fresh probe reports an upstream outage despite an earlier healthy liveness snapshot',async t=>{
 const stack=await createRealisticStack();t.after(()=>stack.stop())
 const {ConnectionMonitor}=require('../public/network.js')
 const monitor=new ConnectionMonitor({
  capture:()=>({token:stack.token,valid:()=>true}),online:()=>true,
  healthUrl:(_,probe)=>stack.base+'/health?probe='+probe,changed(){}
 })
 const links={mux:{state:'ws'},host:{state:'ws'}},snapshot=()=>monitor.snapshot({configured:true,online:true,channels:links})
 assert.equal(snapshot().primary,'checking')
 assert.equal((await monitor.check()).upstreamOk,true)
 assert.equal(snapshot().primary,'online')
 await stack.dsh.close()
 const failed=await monitor.check()
 assert.equal(failed.upstreamOk,false)
 assert.equal(failed.upstreamReachable,false)
 assert.equal(failed.readiness.ok,false)
 assert.equal(snapshot().primary,'dshOffline')
 links.mux={state:'poll'}
 assert.equal(snapshot().primary,'dshOffline','gateway polling cannot mask a DSH outage')
 await stack.dsh.restart()
 await monitor.check()
 assert.equal(snapshot().primary,'poll')
})

test('parallel liveness remains available after a failed upstream refresh without losing gateway capabilities', async t => {
  const stack = await createRealisticStack()
  t.after(() => stack.stop())
  const network = fs.readFileSync(path.join(__dirname, '../public/network.js'), 'utf8')
  const probes = []
  let reachable = true
  const c = vm.createContext({
    module: { exports: {} }, AbortController, setTimeout, clearTimeout,
    fetch: (url, options) => {
      const probe = new URL(url).searchParams.get('probe')
      probes.push(probe)
      return probe === 'fresh' || !reachable ? new Response(null, { status: 504 }) : fetch(url, options)
    }
  })
  vm.runInContext(network, c)
  const monitor = new c.module.exports.ConnectionMonitor({
    capture: () => ({ token: stack.token, valid: () => true }), online: () => true,
    healthUrl: (_, probe) => stack.base + '/health?probe=' + probe, changed() {}
  })
  await monitor.check()
  assert.deepEqual(probes, ['live', 'fresh'])
  assert.equal(monitor.current().gateway.state, 'ok')
  assert.ok(monitor.current().health.capabilities.operations)
  reachable = false
  await monitor.check()
  assert.equal(monitor.current().gateway.state, 'ok', 'one failed probe cannot erase recent proof')
  assert.ok(monitor.current().health.capabilities.operations, 'transient failures preserve receipt support')
  reachable = true
  await monitor.check()
  assert.equal(monitor.current().gateway.state, 'ok')
})

test('An authenticated continuity probe reaches only the named socket and channel', async t => {
  const stack = await createRealisticStack()
  t.after(() => stack.stop())
  const stream = crypto.randomBytes(16).toString('hex'), otherStream = crypto.randomBytes(16).toString('hex')
  const nonce = crypto.randomBytes(16).toString('hex')
  const headers = { authorization: 'Bearer ' + stack.token }
  async function connect(id, kind = 'mux') {
    const res = await fetch(stack.base + '/api/ws-ticket', { method: 'POST', headers })
    const { ticket } = await res.json()
    const ws = new WebSocket(stack.base.replace(/^http/, 'ws') + '/api/events.' + kind + '?' + new URLSearchParams({ stream: id, ticket }))
    t.after(() => ws.close())
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true })
      ws.addEventListener('error', reject, { once: true })
    })
    return ws
  }
  const [target, other, host] = await Promise.all([connect(stream), connect(otherStream), connect(stream, 'host')])
  const received = [], otherFrames = [], hostFrames = []
  const record = frames => ({ data }) => {
    const frame = JSON.parse(data)
    if (frame.type === 'relay/ws-probe') frames.push(frame.nonce)
  }
  target.addEventListener('message', record(received))
  other.addEventListener('message', record(otherFrames))
  host.addEventListener('message', record(hostFrames))
  const probe = (id, auth, kind = 'mux') => fetch(stack.base + '/api/events.poll?' + new URLSearchParams({ kind, stream: id, wsProbe: nonce }), { headers: auth })
  assert.equal((await probe(stream, {})).status, 401)
  assert.equal((await probe(crypto.randomBytes(16).toString('hex'), headers)).status, 404)
  assert.equal((await probe(stream, headers)).status, 204)
  for (let i = 0; i < 40 && !received.length; i++) await new Promise(resolve => setTimeout(resolve, 25))
  assert.deepEqual(received, [nonce])
  assert.deepEqual(otherFrames, [])
  assert.deepEqual(hostFrames, [])
  assert.equal((await probe(stream, headers, 'host')).status, 204)
  for (let i = 0; i < 40 && !hostFrames.length; i++) await new Promise(resolve => setTimeout(resolve, 25))
  assert.deepEqual(hostFrames, [nonce])
  assert.deepEqual(received, [nonce])
  const short = stack.base + '/api/events.poll?kind=host&check=1&wait=0'
  assert.equal((await fetch(short)).status, 401)
  assert.deepEqual(await (await fetch(short, { headers })).json(), { ok: true, kind: 'host', check: true })
})
