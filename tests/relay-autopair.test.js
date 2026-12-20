'use strict'
const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path')
const source=fs.readFileSync(path.join(__dirname,'../public/relay-autopair.js'),'utf8')
function setup({local='http://192.168.1.2:8787',confirm=true,old={},failure='',canPair=true,phases=['online'],setupId='',plain=false}={}) {
  const calls=[],saved=[],notices=[],pin='a'.repeat(64),origin='https://public.example.test'
  let valid=true,state={...old},gets=0,clock=Date.now()
  class FakeDate extends Date { static now(){return clock} }
  const host=()=>({enabled:true,canPairLocally:canPair,publicUrl:origin,phase:phases[Math.min(gets++,phases.length-1)],fingerprint:pin,activationId:'d'.repeat(32),e2ee:{enabled:!plain,configured:!plain,fingerprint:pin}})
  const pairing={fingerprint:pin,relayUrl:origin+'/relay/v1/e2ee',deviceId:'b'.repeat(32),deviceSecret:'c'.repeat(43),expiresAt:Date.now()+86400000}
  const root={URL,location:{href:'https://localhost/'},AbortSignal,setTimeout:(fn,delay)=>{clock+=delay;fn()},
    confirm:message=>{calls.push(['confirm',message]);return confirm},NativeE2ee:{
      info:()=>JSON.stringify(state),supported:()=>true,
      configure:(json,expected)=>{calls.push(['configure',expected]);state={...JSON.parse(json),configured:true};return JSON.stringify({origin})},
    },fetch:async(url,options)=>{
      calls.push([options.method||'GET',url,options])
      if(url===origin+'/api/session.list') {
        return {ok:true,json:async()=>({result:failure==='session'?{ok:false}:{ok:true,value:{items:[]}}})}
      }
      if(options.method==='POST') {
        if(failure==='stale')valid=false
        if(failure==='post')throw Error('uncertain')
        return {ok:true,json:async()=>({pairing:failure==='mismatch'?{...pairing,relayUrl:'https://wrong.example.test/relay/v1/e2ee'}:pairing})}
      }
      if(url.startsWith(origin)&&failure==='verify')throw Error('offline')
      return {ok:true,json:async()=>host()}
    }}
  vm.runInNewContext(source,{window:root,URL,Date:FakeDate,JSON,Set,Promise,Error,Number,String,Object,Math})
  const options={connection:()=>({url:()=>local+'/relay',headers:{authorization:'Bearer isolated-fixture-token'},valid:()=>valid,setupId}),onPaired:(...args)=>saved.push(args),onStatus:(...args)=>notices.push(args)}
  return {root,calls,saved,notices,options,host,pairing,offer:(extra={})=>root.DshRelayAutoPair.offer({...options,...extra})}
}
test('LAN bootstrap confirms once, creates an independent device, waits for the relay, verifies public identity then saves the address',async()=>{
  const h=setup();await h.offer();await h.offer()
  assert.deepEqual(h.calls.map(c=>c[0]),['GET','confirm','POST','configure','GET','GET','POST'])
  assert.equal(h.calls[2][1],'http://192.168.1.2:8787/relay/pair')
  assert.equal(h.calls[2][2].redirect,'error');assert.equal(h.saved.length,1)
  assert.equal(h.saved[0][0],'https://public.example.test')
  assert.equal(h.root.DshRelayAutoPair.pairedOrigin('http://192.168.1.2:8787/admin/api/relay'),'https://public.example.test')
  assert.match(h.notices.at(-1)[0],/局域网连接保留/)
  const log=h.root.DshRelayAutoPair.logText()
  assert.match(log,/pair\.created|paired/)
  assert.match(log,/configured/)
  assert.match(log,/verified/)
  assert.equal(log.includes('isolated-fixture-token'),false)
  assert.equal(log.includes('c'.repeat(43)),false)
})
test('key-only HTTPS needs consent and matching verified host, does not downgrade encryption or repeat saved offers', async () => {
  const origin = 'https://public.example.test'
  const run = async (input, options = {}) => {
    const h = setup({ plain: true, ...input })
    const request = h.root.fetch
    h.root.fetch = async (url, opts) => url.startsWith('http://') ?
      { ok: true, json: async () => ({ ...h.host(), configured: true, activationId: undefined }) } : request(url, opts)
    const result = await h.offer(options)
    return { ...h, result }
  }
  const paired = await run({}, { relayHint: origin })
  assert.equal(paired.result.mode, 'https')
  assert.equal(paired.calls[0][0], 'confirm')
  assert.equal(paired.saved[0][0], origin)
  assert.equal((await run({})).result.mode, 'https')
  assert.equal((await run({}, { hasRelay: () => true })).calls.length, 0)
  const cancelled = await run({ confirm: false })
  assert.equal(cancelled.calls.length, 1)
  assert.equal(cancelled.saved.length, 0)
  assert.equal((await run({}, { relayHint: 'https://wrong.example.test' })).calls.length, 0)
  assert.equal((await run({ old: { required: true } })).result.code, 'E2EE_PAIRING_CHANGED')
  assert.equal((await run({ failure: 'session' })).saved.length, 0)
})
test('an explicit HTTPS activation verifies the host and sessions without changing an encrypted pairing', async () => {
  const h = setup({ plain: true })
  const request = { activationId: 'd'.repeat(32) }
  assert.equal((await h.offer(request)).mode, 'https')
  assert.equal(h.saved.length, 1)
  assert.match(h.calls.find(row => row[0] === 'confirm')[1], /普通 HTTPS/)
  assert.equal(h.calls.filter(row => row[0] === 'configure' || row[1].endsWith('/relay/pair')).length, 0)
  const old = setup({ plain: true, old: { configured: true } })
  assert.equal((await old.offer(request)).ok, false)
  assert.equal(old.saved.length, 0)
  assert.equal(old.calls.length, 1)
})
test('browser without the native bridge is told why the button cannot work and nothing is requested',async()=>{
  const h=setup();delete h.root.NativeE2ee.configure
  const result=await h.offer({force:true})
  assert.equal(result.code,'E2EE_NATIVE_UNAVAILABLE')
  assert.equal(h.calls.length,0)
  assert.match(h.notices.at(-1)[0],/Android App/)
  assert.match(h.root.DshRelayAutoPair.logText(),/native-unavailable/)
})
test('waits through reconnecting phases and only verifies after the relay reports online',async()=>{
  const h=setup({phases:['reconnecting','reconnecting','online']})
  await h.offer()
  assert.equal(h.saved.length,1)
  const phases=h.calls.filter(c=>c[0]==='GET').length
  assert.ok(phases>=4)
  const log=h.root.DshRelayAutoPair.logText()
  assert.match(log,/"phase":"reconnecting"/)
  assert.match(log,/"phase":"online"/)
})
test('relay that never comes online fails with a code, keeps the LAN connection and leaves the log for support',async()=>{
  const h=setup({phases:['reconnecting']})
  const result=await h.offer()
  assert.equal(result.code,'E2EE_RELAY_OFFLINE')
  assert.equal(h.saved.length,0)
  assert.equal(h.calls.filter(c=>c[0]==='POST').length,1)
  assert.equal(h.calls.filter(c=>c[0]==='configure').length,1)
  assert.match(h.notices.at(-1)[0],/E2EE_RELAY_OFFLINE/)
  assert.match(h.root.DshRelayAutoPair.logText(),/relay\.phase/)
})
test('cancelling, public URLs, browsers and untrusted sources never create a device',async()=>{
  for(const options of [{confirm:false},{local:'https://public.example.test'},{local:'http://192.168.1.2.attacker.test'},{canPair:false}]) {
    const h=setup(options);await h.offer();assert.equal(h.calls.some(c=>c[0]==='POST'),false);assert.equal(h.saved.length,0)
  }
  const h=setup();delete h.root.NativeE2ee.configure;await h.offer();assert.equal(h.calls.length,0)
})
test('unknown POST outcomes never retry; changed context and mismatched pairing never configure or save',async()=>{
  for(const failure of ['post','stale','mismatch']) {
    const h=setup({failure});await h.offer();await h.offer()
    assert.equal(h.calls.filter(c=>c[0]==='POST').length,1)
    assert.equal(h.calls.some(c=>c[0]==='configure'),false);assert.equal(h.saved.length,0)
  }
})
test('failed verification keeps the address unsaved; retry uses saved pairing without creating another device',async()=>{
  const h=setup({failure:'verify'});await h.offer()
  assert.equal(h.saved.length,0);assert.equal(h.calls.filter(c=>c[0]==='POST').length,1)
  assert.match(h.notices.at(-1)[0],/E2EE_VERIFY_FAILED/)
  await h.root.DshRelayAutoPair.offer({...h.options,force:true})
  assert.equal(h.calls.filter(c=>c[0]==='POST').length,1)
  assert.equal(h.calls.filter(c=>c[0]==='configure').length,1)
})
test('existing valid pairing verifies and restores the address without replacing identity or encryption choice',async()=>{
  const h=setup({old:{configured:true,fingerprint:'a'.repeat(64),deviceId:'b'.repeat(32),expiresAt:Date.now()+86400000,encrypted:false}})
  await h.offer();assert.deepEqual(h.calls.map(c=>c[0]),['GET','GET','POST']);assert.equal(h.saved.length,1)
  assert.match(h.notices.at(-1)[0],/电脑已确认配对.*已验证/)
})
test('certificate changes require confirmation and bind the replacement to the previous fingerprint',async()=>{
  const h=setup({old:{configured:true,fingerprint:'c'.repeat(64)}})
  await h.offer();assert.match(h.calls.find(c=>c[0]==='confirm')[1],/主机证书已改变/)
  assert.equal(h.calls.find(c=>c[0]==='configure')[1],'c'.repeat(64))
})


test('pairing progress correlates the QR and reports a failed session check without saving the public route',async()=>{
  const setupId='e'.repeat(32),h=setup({setupId,failure:'session'})
  const result=await h.offer()
  assert.equal(result.code,'E2EE_SESSION_VERIFY_FAILED')
  assert.equal(h.saved.length,0)
  const request=h.calls.find(call=>call[1].endsWith('/relay/pair'))
  assert.equal(JSON.parse(request[2].body).setupId,setupId)
  assert.equal(h.root.DshRelayAutoPair.progress({...h.options.connection(),url:()=> 'http://192.168.1.2:8787/admin/api/relay'}).phase,'error')
  assert.match(h.notices.map(notice=>notice[0]).join(' '),/电脑已收到并创建设备/)
  assert.equal(h.calls.filter(call=>call[1].endsWith('/api/session.list')).length,1)
})
