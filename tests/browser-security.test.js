'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const https = require('node:https')
const {createRealisticStack, getFreePort} = require('./fixtures/realistic-stack.cjs')

async function fixture(t, environment = () => ({})) {
  const stack = await createRealisticStack({gatewayEnvironment: dir => ({
    DSH_REMOTE_HTTPS:'0', DSH_REMOTE_WEB_ENTRY:'', ...environment(dir),
  })})
  t.after(() => stack.stop())
  return stack
}
function login(s, route = '/', token = s.token, origin = s.base) {
  return fetch(s.base + route, {method:'POST', headers:{origin, 'content-type':'application/json'}, body:JSON.stringify({token})})
}
async function session(s, route = '/', token = s.token) {
  const response = await login(s, route, token)
  assert.equal(response.status,204)
  const value = response.headers.get('set-cookie')
  assert.match(value,/HttpOnly; SameSite=Strict/)
  assert.ok(!value.includes(token))
  const cookie = value.split(';')[0]
  const result = await fetch(s.base + (route.endsWith('/admin') ? '/admin' : '/'),{headers:{cookie}})
  assert.equal(result.headers.get('cache-control'),'private, no-store')
  const html = await result.text()
  assert.ok(!html.includes(token))
  const handle = html.match(/const handle = "(web\.[\w-]+)"/)[1]
  return {cookie,authorization:'Bearer '+handle}
}
test('signed-in pages combine only ordered shipped assets and keep authentication, build identity and relay eligibility',async t=>{
  const { isWebAsset } = require('../relay/basic-http.cjs')
  const s = await fixture(t)
  const {cookie} = await session(s)
  for(const route of ['/','/desktop/desktop.html']){
    const page = await fetch(s.base + route, {headers:{cookie}})
    const html = await page.text()
    const groups = [...html.matchAll(/(?:src|href)="([^"]+&amp;dsr-pack=[a-z-]+)"/g)]
    assert.ok(groups.length >= 11)
    assert.match(html,/dsr-pack=themes"/)
    assert.match(html,/dsr-pack=events"/)
    assert.match(html, /<script defer src="[^"]*katex\.min\.js\?dsr-build=/)
    assert.match(html, /<script type="module" src="[^"]*morphicons-init\.js\?dsr-build=/)
    for(const [,tag] of groups){
      const url = new URL(tag.replace('&amp;', '&'), s.base+route)
      assert.equal(isWebAsset({method:'GET',url:url.pathname+url.search}),true)
      assert.equal((await fetch(url)).status,404)
      const r = await fetch(url,{headers:{cookie}})
      assert.equal(r.status,200)
      assert.match(r.headers.get('cache-control'),/private, max-age=300/)
      assert.match(r.headers.get('vary'),/Cookie, Authorization/)
      const text = await r.text()
      assert.ok(!text.includes(s.token))
      if(url.pathname.endsWith('.js'))new (require('node:vm').Script)(text)
      if(url.searchParams.get('dsr-pack') === 'themes'){
        const urls = (css,base) => [...css.matchAll(/url\(["']?([^"')]+)["']?\)/g)].map(m=>new URL(m[1],base).href)
        const prefix = s.base + '/remote/'
        const expected = ['blue-fish','penguin','bocchi','kessoku','nijika','ryo','kita','penguin-logistics','miku']
          .flatMap(skin => {
            const file = 'skins/'+skin+'/skin.css'
            return urls(fs.readFileSync(path.join(__dirname,'../public',file),'utf8'),prefix+file)
          })
        assert.deepEqual(urls(text,prefix+url.pathname.slice(1)),expected)
      }
      if(url.searchParams.get('dsr-pack') === 'events'){
        const at = ['cua','activity','reasoning-translation','turn-results','image-cache','chat-copy','image-preview','link-check','network','operations']
          .map(name=>text.indexOf(fs.readFileSync(path.join(__dirname,'../public',name+'.js'),'utf8')))
        assert.ok(at.every((offset,i)=>offset>=0 && (!i||offset>at[i-1])))
        assert.equal(r.headers.get('content-encoding'),'gzip')
        const same = await fetch(url,{headers:{cookie,'if-none-match':r.headers.get('etag')}})
        assert.equal(same.status,304)
        assert.equal((await fetch(url+'&extra=1',{headers:{cookie}})).status,404)
        assert.equal((await fetch(s.base+'/app.js'+url.search,{headers:{cookie}})).status,404)
        url.searchParams.set('dsr-build','f'.repeat(64))
        assert.equal((await fetch(url,{headers:{cookie}})).status,404)
      }
    }
  }
})
test('browser login isolates resources, browser role, cookie, CSRF handle, ticket and logout',async t=>{
  const s = await fixture(t)
  for(const route of ['/','/desktop/desktop.html','/admin/']){
    const response = await fetch(s.base+route)
    assert.equal(response.status,200)
    assert.match(response.headers.get('content-security-policy'),/frame-ancestors 'none'/)
    const html = await response.text()
    assert.match(html,/type="password"/)
    assert.doesNotMatch(html,/src=|href=|app\.js|relay-settings|localStorage/)
  }
  for(const route of ['/app.js','/styles.css','/desktop/desktop.js','/admin.js','/build.json','/icon.svg']){
    assert.equal((await fetch(s.base+route)).status,404)
  }
  assert.equal((await fetch(s.base+'/?token=placeholder')).status,400)
  assert.equal((await login(s,'/',s.token,'https://other.invalid')).status,403)
  const headers = await session(s)
  const get = (url,h=headers)=>fetch(s.base+url,{headers:h})
  assert.equal((await get('/app.js',{cookie:headers.cookie})).status,200)
  assert.equal((await get('/api/host-state-access',{cookie:headers.cookie})).status,401)
  assert.equal((await get('/api/host-state-access',{authorization:headers.authorization})).status,401)
  assert.equal((await get('/api/host-state-access',headers)).status,200)
  assert.equal((await get('/admin/api/state')).status,401)
  const admin = await session(s,'/admin')
  const snapshot=await get('/admin/api/state',admin)
  assert.equal(snapshot.status,200)
  assert.equal(snapshot.headers.get('cache-control'),'no-store')
  assert.ok(!(await snapshot.text()).includes(s.token))
  const reveal=(h,confirm)=>fetch(s.base+'/admin/api/credential',{method:'POST',headers:{...h,origin:s.base,'content-type':'application/json'},body:JSON.stringify({id:'',confirm})})
  assert.equal((await reveal(headers,true)).status,403)
  assert.equal((await reveal(admin,false)).status,400)
  const secret=await reveal(admin,true)
  assert.equal(secret.headers.get('cache-control'),'no-store')
  assert.ok((await secret.json()).token===s.token)
  assert.equal((await get('/auth/session',{...headers,origin:'https://other.invalid'})).status,401)
  const ticket = await (await get('/api/ws-ticket')).json()
  assert.ok(ticket.ticket)
  const logout = origin=>fetch(s.base+'/auth/logout',{method:'POST',headers:{...headers,origin}})
  assert.equal((await logout('https://other.invalid')).status,401)
  assert.equal((await logout(s.base)).status,204)
  assert.equal((await get('/auth/session')).status,401)
  assert.equal((await get('/app.js',{cookie:headers.cookie})).status,404)
  assert.equal((await get('/auth/session',admin)).status,204)
  assert.ok(!s.logs().includes(s.token))
})
test('custom entrance and rate limit preserve native access and minimal remote liveness', async t=>{
  const entry='/'+'Q'.repeat(32)
  const s=await fixture(t,()=>({DSH_REMOTE_WEB_ENTRY:entry.slice(1)}))
  for(const route of ['/','/admin','/index.html','/desktop/desktop.html','/not-an-entry']){
    assert.equal((await fetch(s.base+route)).status,404)
  }
  assert.equal((await fetch(s.base+entry)).status,200)
  const h=await session(s,entry)
  assert.ok(h.cookie)
  const health=await fetch(s.base+'/health?probe=fresh',{headers:{'x-forwarded-for':'192.0.2.10'}})
  assert.deepEqual(Object.keys(await health.json()).sort(),['ok','protocol','service'])
  const negotiation = await (await fetch(s.base+'/health',{headers:{'x-forwarded-for':'192.0.2.10'}})).json()
  assert.deepEqual(Object.keys(negotiation).sort(), ['capabilities','ok','protocol','service'])
  assert.equal(negotiation.capabilities.operations,1)
  assert.equal(negotiation.capabilities.fileInbox,1)
  for(let i=0;i<5;i++)assert.equal((await login(s,entry,'wrong')).status,401)
  const limited=await login(s,entry)
  assert.equal(limited.status,429)
  assert.ok(Number(limited.headers.get('retry-after'))>0)
  assert.equal((await fetch(s.base+'/api/host-state-access',{headers:{authorization:'Bearer '+s.token}})).status,200)
})
test('device expiry and revocation invalidate browser and native credentials',async t=>{
  const expired='expired-fixture-key-00000'
  const s=await fixture(t,dir=>{
    fs.writeFileSync(path.join(dir,'device-keys.json'),JSON.stringify({enabled:true,keys:[{id:'expired',token:expired,expiresAt:Date.now()-1000}]}))
    return {}
  })
  const change=(action,payload)=>fetch(s.base+'/admin/api/device-keys/'+action,{method:'POST',headers:{authorization:'Bearer '+s.token,'content-type':'application/json'},body:JSON.stringify(payload)})
  assert.equal((await login(s,'/',expired)).status,401)
  assert.equal((await login(s)).status,401)
  assert.equal((await fetch(s.base+'/api/host-state-access',{headers:{authorization:'Bearer '+expired}})).status,401)
  assert.equal((await change('rotate',{id:'expired'})).status,409)
  assert.equal((await change('create',{days:-1})).status,400)
  const {entry}=await (await change('create',{days:1,hostStateReadOnly:true})).json()
  assert.equal(entry.expiresAt-entry.createdAt,86400000)
  const admin=await session(s,'/admin')
  const summary=await (await fetch(s.base+'/admin/api/state',{headers:admin})).text()
  assert.ok(!summary.includes(expired) && !summary.includes(entry.token))
  const reveal=id=>fetch(s.base+'/admin/api/credential',{method:'POST',headers:{...admin,origin:s.base,'content-type':'application/json'},body:JSON.stringify({id,confirm:true})})
  assert.equal((await reveal('expired')).status,404)
  assert.ok((await (await reveal(entry.id)).json()).token===entry.token)
  const headers=await session(s,'/',entry.token)
  const access=()=>fetch(s.base+'/api/host-state-access',{headers})
  assert.equal((await (await access()).json()).writable,false)
  assert.equal((await change('revoke',{id:entry.id})).status,200)
  assert.equal((await access()).status,401)
  assert.equal((await fetch(s.base+'/app.js',{headers})).status,401)
})
test('manual HTTPS uses test certificate on loopback, secure cookies, and no URL authentication',async t=>{
  const port = await getFreePort()
  const cert = path.join(__dirname,'fixtures/relay-test-cert.pem')
  const key = path.join(__dirname,'fixtures/relay-test-key.pem')
  const s = await fixture(t,()=>({DSH_REMOTE_HTTPS:'1',DSH_REMOTE_HTTPS_PORT:String(port),DSH_REMOTE_HTTPS_CERT:cert,DSH_REMOTE_HTTPS_KEY:key}))
  const origin = 'https://127.0.0.1:'+port
  const request = (route,body)=>new Promise((resolve,reject)=>{
    const req=https.request(origin+route,{ca:fs.readFileSync(cert),method:body?'POST':'GET',headers:{origin,'content-type':'application/json'}},res=>{
      res.resume();res.on('end',()=>resolve(res))
    })
    req.on('error',reject)
    req.end(body)
  })
  const loginResponse=await request('/',JSON.stringify({token:s.token}))
  assert.equal(loginResponse.statusCode,204)
  assert.match(loginResponse.headers['set-cookie'][0],/^__Host-.*; Secure/)
  assert.equal((await request('/api/host-state-access?token='+s.token)).statusCode,401)
  assert.equal((await fetch(s.base+'/app.js',{headers:{cookie:loginResponse.headers['set-cookie'][0].split(';')[0]}})).status,404)
})


test('private key files are protected even when TLS cannot start, never served on the TLS port as HTTP',async t=>{
  const port = await getFreePort()
  const s = await fixture(t, dir=>{
    const key=path.join(dir,'invalid-private-key.pem')
    fs.writeFileSync(key,'fixture-only invalid key')
    return {DSH_REMOTE_HTTPS:'1',DSH_REMOTE_HTTPS_PORT:String(port),DSH_REMOTE_HTTPS_KEY:key,
      DSH_REMOTE_HTTPS_CERT:path.join(__dirname,'fixtures/relay-test-cert.pem')}
  })
  const url=new URL('/fs/file',s.base)
  url.searchParams.set('path',path.join(s.tmpRoot,'invalid-private-key.pem'))
  assert.equal((await fetch(url,{headers:{authorization:'Bearer '+s.token}})).status,403)
  await assert.rejects(fetch('http://127.0.0.1:'+port+'/health',{signal:AbortSignal.timeout(2000)}))
  assert.doesNotMatch(s.logs(),/fixture-only invalid key|invalid-private-key\.pem/)
})

test('custom entry rejects invalid configuration, restart drops login, native access is independent',async t=>{
  const s=await fixture(t,()=>({DSH_REMOTE_WEB_ENTRY:'invalid'}))
  assert.equal((await login(s)).status,404)
  assert.equal((await fetch(s.base+'/admin')).status,404)
  assert.equal((await fetch(s.base+'/api/host-state-access',{headers:{authorization:'Bearer '+s.token}})).status,200)
  const clean=await fixture(t)
  const headers=await session(clean)
  await clean.restartGateway()
  assert.equal((await fetch(clean.base+'/auth/session',{headers})).status,401)
})

test('HTTPS terminator requires preserved host, origin and a secure session',async t=>{
  const s=await fixture(t)
  const origin=s.base.replace('http:', 'https:')
  const result=await login(s,'/',s.token,origin)
  assert.equal(result.status,204)
  const value=result.headers.get('set-cookie')
  assert.match(value,/^__Host-.*; Secure/)
  const headers={cookie:value.split(';')[0]}
  const html=await (await fetch(s.base+'/',{headers})).text()
  const handle=html.match(/const handle = "(web\.[\w-]+)"/)[1]
  const check=origin=>fetch(s.base+'/auth/session',{headers:{...headers,authorization:'Bearer '+handle,origin}})
  assert.equal((await check(origin)).status,204)
  assert.equal((await check(s.base)).status,401)
})

test('web downloads stream over LAN using a single use, session-bound grant',async t=>{
  const s=await fixture(t), h=await session(s)
  const grant=target=>fetch(s.base+'/auth/download',{method:'POST',headers:{...h,origin:s.base,'content-type':'application/json'},body:JSON.stringify({target})})
  for(const target of ['/admin/api/state','https://invalid.test/fs/file','/fs/file?token=bad']) assert.equal((await grant(target)).status,400)
  const target='/fs/file?path='+encodeURIComponent(path.join(s.tmpRoot,'sample.txt'))
  const {href}=await (await grant(target)).json()
  assert.ok(href && !href.includes(s.token))
  const get=(suffix,cookie=h.cookie)=>fetch(s.base+suffix,{headers:{cookie}})
  assert.equal((await get(href,'')).status,401)
  assert.equal(await (await get(href)).text(),'真实文件下载内容')
  assert.equal((await get(href)).status,401)
  const next=await (await grant(target)).json()
  assert.equal((await get(next.href+'&path=other')).status,401)
})

test('polling does not extend browser idle timeout; activity never extends the absolute limit',async t=>{
  const args=[]
  const s=await createRealisticStack({gatewayNodeArgs:args,gatewayEnvironment:dir=>{
    const hook=path.join(dir,'clock.cjs')
    fs.writeFileSync(hook,"const fs=require('node:fs'),now=Date.now;Date.now=()=>now()+Number(fs.readFileSync(__dirname+'/offset','utf8'))")
    fs.writeFileSync(path.join(dir,'offset'),'0')
    args.push('--require',hook)
    return {DSH_REMOTE_WEB_ENTRY:'',DSH_REMOTE_HTTPS:'0'}
  }})
  t.after(()=>s.stop())
  const advance=minutes=>fs.writeFileSync(path.join(s.tmpRoot,'offset'),String(minutes*60000))
  const h=await session(s), admin=await session(s,'/admin')
  const status=async(headers,route='/auth/session',method='GET')=>(await fetch(s.base+route,{method,headers:{...headers,origin:s.base}})).status
  advance(29)
  assert.equal(await status(admin,'/admin/api/state'),200)
  assert.equal(await status(h,'/auth/activity','POST'),204)
  advance(31)
  assert.equal(await status(admin),401)
  assert.equal(await status(h),204)
  for(let minute=55;minute<720;minute+=25) {
    advance(minute)
    assert.equal(await status(h,'/auth/activity','POST'),204)
  }
  advance(721)
  assert.equal(await status(h),401)
  assert.equal(await status({authorization:'Bearer '+s.token},'/api/host-state-access'),200)
})

test('browser re-login preserves pending inbox transfers and keeps real credentials out of page scripts',async t=>{
  const s=await fixture(t), storage=new Map()
  const localStorage={getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}
  async function signIn(){
    const headers=await session(s)
    const html=await (await fetch(s.base+'/',{headers:{cookie:headers.cookie}})).text()
    const inboxScope=html.match(/inboxScope: "([a-f0-9]{64})"/)[1]
    const handle=headers.authorization.slice(7)
    const window={localStorage,crypto,DshWebSession:{handle,inboxScope},fetch:(u,o)=>fetch(u,{...o,headers:{...o.headers,cookie:headers.cookie,origin:s.base}})}
    require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname,'../public/file-inbox.js'),'utf8'),{window,TextEncoder,AbortController,AbortSignal})
    const client=window.DshFileInbox.createClient({url:r=>s.base+r,headers:()=>({authorization:headers.authorization}),capture:()=>({token:handle,valid:()=>true})})
    return {headers,client}
  }
  const a=await signIn(), device=(await a.client.sync()).device
  const payload={action:'send',id:crypto.randomUUID(),path:path.join(s.tmpRoot,'sample.txt'),workspaceRoot:s.tmpRoot,sessionId:'fixture',deviceId:device.id}
  const send=await fetch(s.base+'/admin/api/file-inbox',{method:'POST',headers:{authorization:'Bearer '+s.token,'content-type':'application/json'},body:JSON.stringify(payload)})
  assert.equal(send.status,200)
  assert.equal((await a.client.sync()).transfers.length,1)
  assert.equal((await fetch(s.base+'/auth/logout',{method:'POST',headers:{...a.headers,origin:s.base}})).status,204)
  const b=await signIn(), after=await b.client.sync()
  assert.notEqual(a.headers.authorization,b.headers.authorization)
  assert.equal(device.id,after.device.id)
  assert.equal(after.transfers[0].id,payload.id)
  assert.ok(!JSON.stringify([...storage]).includes(s.token))
})

test('manual HTTPS origin is admin-only metadata and cannot configure network access',async t=>{
  for(const [input,code] of [['',200],['https://Example.COM:8443/',200],['https://[2606:4700:4700::1111]',200],['https://1.1.1.1',200],
    ['https://127.0.0.1',422],['http://example.com',422],['https://invalid:secret@example.com',422],['https://example.com/sub',422]]){
    const s=await fixture(t,()=>({DSH_REMOTE_PUBLIC_ORIGIN:input}))
    const url=s.base+'/admin/api/public-entry'
    const headers={authorization:'Bearer '+s.token}
    assert.equal((await fetch(url)).status,401)
    const response=await fetch(url,{headers}),body=await response.json()
    assert.equal(response.status,code)
    if(code===422)assert.deepEqual(body,{error:'invalid-public-origin'})
    else if(input){
      assert.equal(body.origin,new URL(input).origin)
      assert.equal(body.verified,false)
      assert.ok(body.pairingHostId)
      assert.ok(!JSON.stringify(await (await fetch(s.base+'/health')).json()).includes(body.origin))
    }else assert.deepEqual(body,{configured:false})
    assert.equal((await fetch(url,{method:'POST',headers})).status,405)
  }
})
