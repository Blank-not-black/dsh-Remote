'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { createRealisticStack } = require('./fixtures/realistic-stack.cjs')
const network = require('../public/network.js')
const asset = file => fs.readFileSync(path.join(__dirname, '..', 'public', file), 'utf8')
const hostId = 'b'.repeat(32), token = 'pairing-fixture-key'
const sign = (fields, key = token) => crypto.createHmac('sha256', key)
  .update(JSON.stringify(['dsh-addresses-v1', ...fields])).digest('hex')

test('address discovery uses private host identity, authenticated CORS, and only live device keys', async t => {
  const stack = await createRealisticStack({ token, gatewayEnvironment: () => ({ DSH_REMOTE_ADVERTISE_HOSTS: '10.24.1.8' }) })
  t.after(() => stack.stop())
  const { base } = stack
  const url = base + '/health?probe=addresses'
  const headers = { origin: 'https://localhost' }
  const admin = { authorization: 'Bearer ' + token, 'x-dsh-remote-client': 'admin', 'content-type': 'application/json' }
  const post = async (op, body) => {
    const response = await fetch(base + '/admin/api/device-keys/' + op, { method: 'POST', headers: admin, body: JSON.stringify(body) })
    assert.equal(response.status, 200)
    return response.json()
  }
  const preflight = await fetch(url, { method: 'OPTIONS', headers: { ...headers, 'access-control-request-headers': 'authorization' } })
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('access-control-allow-origin'), headers.origin)
  assert.match(preflight.headers.get('access-control-allow-headers'), /authorization/)
  assert.equal(await preflight.text(), '')
  const unauth = await fetch(url, { headers })
  assert.equal(unauth.status, 401)
  assert.equal(unauth.headers.get('access-control-allow-origin'), headers.origin)
  assert.deepEqual(await unauth.json(), { error: 'UNAUTHORIZED' })
  const forbidden = await fetch(url, { headers: { origin: 'https://external.invalid' } })
  assert.equal(forbidden.status, 403)
  assert.equal(forbidden.headers.get('access-control-allow-origin'), null)
  assert.deepEqual(await forbidden.json(), { error: 'ORIGIN_DENIED' })
  const health = await (await fetch(base + '/health')).json()
  assert.equal(health.capabilities.pairingAddresses, 1)
  const state = await (await fetch(base + '/admin/api/state', { headers: admin })).json()
  const id = state.pairingHostId
  assert.match(id, /^[a-f0-9]{32}$/)
  assert.ok(!JSON.stringify(health).includes(id))
  const nonce = '3'.repeat(32)
  headers.authorization = 'DSH-Addresses ' + nonce + '.' + sign(['request', nonce])
  const live = await fetch(url, { headers })
  assert.equal(live.status, 200)
  assert.equal(live.headers.get('cache-control'), 'no-store')
  assert.equal(live.headers.get('access-control-allow-origin'), headers.origin)
  const { proof, result } = await live.json()
  assert.equal(proof, sign(['reply', nonce, result]))
  assert.equal(result[0], id)
  assert.equal(result[4], '127.0.0.1')
  assert.equal((await fetch(url, { headers })).status, 401, 'recent request replay')
  assert.ok((await network.pairingAddresses(base, token, id)).ips.includes('10.24.1.8'))
  assert.equal(await network.pairingAddresses(base, 'wrong', id), null)
  assert.equal(await network.pairingAddresses(base, token, hostId), null)
  await stack.restartGateway()
  assert.equal((await network.pairingAddresses(base, token, id)).id, id)
  const key = (await post('mode', { enabled: true, note: 'test' })).deviceKeys.entries[0]
  assert.equal(await network.pairingAddresses(base, token, id), null)
  assert.equal((await network.pairingAddresses(base, key.token, id)).id, id)
  const rotated = (await post('rotate', { id: key.id })).entry
  assert.equal(await network.pairingAddresses(base, key.token, id), null)
  assert.equal((await network.pairingAddresses(base, rotated.token, id)).id, id)
})

function client(fetch) {
  const ctx = vm.createContext({ module: { exports: {} }, fetch, crypto: crypto.webcrypto, URL, TextEncoder,
    AbortController, setTimeout, clearTimeout })
  vm.runInContext(asset('network.js'), ctx)
  return ctx.module.exports
}
test('Wi-Fi handoff learns only verified IPs, ignores tampering, disabled IPs and other hosts', async () => {
  const seen = []
  const addresses = ['10.0.0.30', '10.0.0.31', '10.0.0.32', '10.0.0.33', '10.0.0.34', '10.0.0.35',
    '8.8.8.8', '127.0.0.1', '10.0.0.256', '10.0.0.30', 'example.invalid']
  const api = client(async (url, options) => {
    const host = new URL(url).hostname
    seen.push({ host, options })
    if (host === '10.0.0.5') throw new Error('old network')
    const nonce = options.headers.authorization.split(' ')[1].split('.')[0]
    const result = [host === '10.0.0.31' ? 'c'.repeat(32) : hostId, 8787, addresses, 'pc.local',
      host === '10.0.0.32' ? '10.0.0.30' : host]
    const proof = sign(['reply', host === '10.0.0.33' ? '0'.repeat(32) : nonce, result])
    if (host === '10.0.0.34') result[1] = 1111
    return Response.json({ result, proof })
  })
  const current = 'http://10.0.0.5:8787'
  const book = await api.refreshPairedHost({ token, hostId, current, routes: [current],
    port: 8787, localName: 'pc.local', excluded: ['10.0.0.35'] })
  assert.equal(book.currentVerified, false)
  assert.deepEqual([...book.found], ['http://10.0.0.30:8787'])
  assert.deepEqual(seen.map(x => x.host).sort(), ['10.0.0.5', 'pc.local', ...addresses.slice(0, 5)].sort())
  for (const { options } of seen) {
    assert.match(options.headers.authorization, /^DSH-Addresses [a-f0-9]{32}\.[a-f0-9]{64}$/)
    assert.ok(!JSON.stringify(options).includes(token))
    assert.equal(options.redirect, 'error')
    assert.equal(options.credentials, 'omit')
  }
  const controller = new AbortController()
  controller.abort()
  assert.equal(await api.refreshPairedHost({ token, hostId, current, routes: [current], signal: controller.signal }), null)
  assert.equal(seen.length, 7)
})

test('a blocked virtual adapter does not hold up a healthy pairing route', async () => {
  const good = [{ url: 'http://10.1.2.3' }, 10]
  const pending = new Promise(() => {})
  assert.deepEqual(await network.firstPairedRoute([Promise.resolve(good), pending]), [good])
  assert.deepEqual(await network.firstPairedRoute([pending, Promise.resolve(good), Promise.reject(new Error('offline'))]), [good])
  assert.deepEqual(await network.firstPairedRoute([Promise.reject(new Error('offline'))]), [])
  assert.deepEqual(await network.firstPairedRoute([]), [])
})

function appFixture() {
  const app = asset('app.js')
  const section = (from, to) => {
    const start = app.indexOf(from), end = app.indexOf(to, start)
    assert.ok(start >= 0 && end > start, from)
    return app.slice(start, end)
  }
  const saved = new Map(), picks = []
  const state = { server: '', token: '', servers: [], groups: ['main'], activeGroup: 'main', autoSelect: { main: true }, groupActive: {} }
  const ctx = vm.createContext({
    URL, URLSearchParams, AbortController, setTimeout, clearTimeout, state, connectionGeneration: 0, document: { hidden: false },
    LS: { get: k => saved.get(k), set: (k, v) => saved.set(k, v) }, $: () => ({}), t: k => k,
    resetFsForServer() {}, renderServers() {}, syncBgConfig() {}, selectFastestServer: params => picks.push(params),
    verifiedCachePeer() {}, cacheKeyFor() {}, connectionCacheReadKeys(){return []}, clearSessionCache() {}, window: { DshHistory: { cacheClear() {} }, confirm: () => false },
    DshNetwork: {}, CAP: { isNativePlatform: () => true }
  })
  vm.runInContext([
    section('function captureConnection()', 'const $ ='),
    section('function newServerId()', 'async function pingServer('),
    section('let verifiedPairing = null', 'function renderGroupSelect()'),
    section('function applyPairUrl(', 'let jsqrLoading'),
    section('function removeServer(', 'function switchGroup(')
  ].join('\n'), ctx)
  ctx.schedulePairedRefresh = () => {}
  const pair = (ips, disabled = [], opts) => {
    const url = new URL('dshremote://pair')
    for (const [key, value] of Object.entries({ hostId, token, localName: 'pc.local' })) url.searchParams.set(key, value)
    for (const ip of ips) url.searchParams.append('server', 'http://' + ip + ':8787')
    for (const ip of disabled) url.searchParams.append('exclude', ip)
    return ctx.applyPairUrl(url.href, opts)
  }
  return { ctx, state, picks, pair }
}

test('a scanned public relay hint is never a server or speed-test destination before verified pairing', () => {
  const { ctx, state, picks } = appFixture()
  assert.ok(ctx.applyPairUrl('dshremote://pair?token=fixture&server=http://10.0.0.1:8787&server=http://10.0.0.2:8787&relay=https://relay.example.test'))
  assert.equal(state.scannedRelay.origin, 'https://relay.example.test')
  assert.equal(state.servers.length, 2)
  assert.doesNotMatch(JSON.stringify([picks, state.servers]), /relay\.example/)
})
test('one scan saves all addresses together, isolates other credentials, and respects rescanned exclusions', () => {
  const { ctx, state, picks, pair } = appFixture()
  const old = { id: 'old', group: 'main', token: 'unrelated', url: 'http://10.0.0.1:8787' }
  state.servers.push(old)
  const ips = ['10.0.0.1', '192.168.3.6', '100.64.4.1', '169.254.1.12']
  assert.ok(pair([...ips, ips[0]]))
  assert.equal(state.lastPairCount, 4)
  assert.notEqual(state.activeGroup, 'main')
  assert.equal(old.token, 'unrelated')
  assert.equal(picks.length, 1)
  assert.deepEqual([...picks[0].pairedUrls], ips.map(ip => 'http://' + ip + ':8787'))
  ctx.loadServers()
  assert.deepEqual(Array.from(ctx.serverCandidates(), s => new URL(s.url).hostname), ips)
  assert.equal(ctx.currentServerEntry().pairing.id, hostId)
  assert.equal(pair(ips.slice(1), [ips[0]], { confirmExisting: true }), false)
  assert.equal(ctx.serverCandidates().length, 4)
  assert.ok(pair(ips.slice(1), [ips[0]]))
  assert.equal(ctx.serverCandidates().length, 3)
  assert.equal(ctx.groupServers('main')[0].token, 'unrelated')
  assert.equal(ctx.verifiedPairingId(), '')
})

test('an existing direct connection can learn the new host ID only after proving its current address', async () => {
  const { ctx, state } = appFixture()
  const server = 'http://192.168.1.2:8787'
  assert.ok(ctx.applyPairUrl('dshremote://pair?token=' + token + '&server=' + encodeURIComponent(server)))
  ctx.DshNetwork.privateIPv4 = network.privateIPv4
  let reads = 0
  const book = { id: hostId, port: 8787, localName: 'pc.local', currentVerified: true,
    ips: ['192.168.1.2', '10.1.2.3'], found: ['http://10.1.2.3:8787'], peer: '10.1.2.3' }
  ctx.DshNetwork.refreshPairedHost = async () => { reads++; return book }
  await ctx.refreshPairedAddresses()
  assert.equal(reads, 0)
  state.gatewayHealth = { [server]: { capabilities: { pairingAddresses: 1 } } }
  await ctx.refreshPairedAddresses()
  assert.equal(reads, 1)
  assert.equal(state.servers.length, 1)
  assert.equal(ctx.verifiedPairingId(), '')
  book.peer = '192.168.1.2'
  await ctx.refreshPairedAddresses()
  assert.equal(ctx.verifiedPairingId(), hostId)
  assert.equal(state.servers.length, 2)
  assert.equal(ctx.currentServerEntry().pairing.source, 'saved')
})

test('only a proven saved route of the current credential gains a host ID, once',async()=>{
  const {ctx,state,pair}=appFixture()
  pair(['10.0.0.5'])
  const existing='http://10.0.0.7:8787'
  state.servers.push({id:'saved',url:existing,group:'main',token},
    {id:'old',url:existing,group:'main',token:'old'},
    {id:'off',url:'http://10.0.0.8:8787',group:'main',token})
  ctx.DshNetwork.refreshPairedHost=async()=>({id:hostId,port:8787,localName:'pc.local',currentVerified:true,
    ips:['10.0.0.7','10.0.0.8'],found:[existing]})
  await ctx.refreshPairedAddresses()
  ctx.loadServers()
  assert.equal(state.servers.length,4)
  const saved=state.servers.find(s=>s.id==='saved')
  assert.equal(saved.pairing.source,'saved')
  assert.equal(saved.pairing.id,hostId)
  assert.ok(!state.servers.find(s=>s.id==='off').pairing)
  assert.ok(!state.servers.find(s=>s.id==='old').pairing)
})

test('automatic reconnect can use the same paired computer in another automatic group only',()=>{
  const {ctx,state,pair}=appFixture()
  pair(['10.0.0.5'])
  const saved={token,url:'https://relay',group:'extra',id:'relay',pairing:{id:hostId,source:'relay'}}
  state.servers.push(saved,{...saved,id:'alt',token:'different'},{...saved,id:'other',pairing:{id:'x'}},
    {...saved,id:'manual',group:'manual'},{...saved,id:'legacy',pairing:null})
  state.autoSelect.manual=false
  assert.equal(ctx.serverCandidates().length,1)
  assert.deepEqual([...ctx.serverCandidates(true)].map(s=>s.id),[state.servers[0].id,'relay'])
  state.autoSelect.main=false
  assert.equal(ctx.serverCandidates(true).length,1)
})

test('pairing a different installation at an unchanged address invalidates the active credential first',()=>{
  const {ctx,state,pair}=appFixture()
  assert.ok(pair(['10.0.0.5']))
  const writes=[]
  let value=state.token
  Object.defineProperty(state,'token',{get:()=>value,set:next=>{writes.push(next);value=next}})
  const replacement='f'.repeat(32)
  assert.notEqual(replacement,hostId)
  assert.ok(ctx.applyPairUrl('dshremote://pair?server=http://10.0.0.5:8787&hostId='+replacement+'&token='+token))
  assert.equal(writes[0],'')
  assert.equal(ctx.currentServerEntry().pairing.id,replacement)
})

test('refresh persists additions, respects manual mode, and discards stale responses after a change or deletion', async () => {
  const { ctx, state, picks, pair } = appFixture()
  assert.ok(pair(['10.0.0.5', '10.0.0.6']))
  const learned = 'http://10.0.0.7:8787'
  const result = { id: hostId, port: 8787, localName: 'pc.local', currentVerified: true, ips: ['10.0.0.7'], found: [learned] }
  ctx.DshNetwork.refreshPairedHost = async () => result
  await ctx.refreshPairedAddresses()
  assert.equal(ctx.verifiedPairingId(), hostId)
  assert.equal(picks.length, 2)
  ctx.loadServers()
  assert.equal(state.servers.length, 3)
  const entry = state.servers.find(s => s.url === learned)
  assert.equal(entry.pairing.source, 'auto')
  let finish
  ctx.DshNetwork.refreshPairedHost = () => new Promise(resolve => { finish = () => resolve({ ...result, found: ['http://10.0.0.8:8787'] }) })
  let task = ctx.refreshPairedAddresses()
  ctx.removeServer(entry.id)
  finish()
  await task
  assert.equal(state.servers.length, 2)
  assert.deepEqual([...ctx.currentServerEntry().pairing.excluded], ['10.0.0.7'])
  task = ctx.refreshPairedAddresses()
  ctx.connectionGeneration++
  finish()
  await task
  assert.equal(state.servers.length, 2)
  assert.equal(ctx.verifiedPairingId(), '')
  state.autoSelect.main = false
  ctx.DshNetwork.refreshPairedHost = async () => ({ ...result, currentVerified: false, found: ['http://10.0.0.8:8787'] })
  await ctx.refreshPairedAddresses()
  assert.equal(state.servers.length, 3)
  assert.equal(state.server, 'http://10.0.0.5:8787')
  assert.equal(picks.length, 2)
})

test('signed addresses fold old QR entries without deleting or hiding hand-edited routes, and restore them after Wi-Fi returns',async()=>{
  const {ctx,state,pair}=appFixture()
  pair(['10.0.0.1','10.0.0.2','10.0.0.3','10.0.0.4','10.0.0.5'])
  state.servers[1].note='手工备注'
  state.servers[2].pairing.source='manual'
  state.servers[3].url='http://10.0.0.4:8888'
  const book={id:hostId,port:8787,localName:'pc.local',currentVerified:true,ips:['10.0.0.1'],found:[]}
  ctx.DshNetwork.privateIPv4=network.privateIPv4
  ctx.DshNetwork.refreshPairedHost=async()=>book
  await ctx.refreshPairedAddresses()
  ctx.loadServers()
  assert.equal(state.servers.length,5)
  const older=()=>state.servers.filter(s=>ctx.historicalRoute(s))
  assert.deepEqual(Array.from(older(),s=>s.url),['http://10.0.0.5:8787'])
  state.autoSelect.main=false
  assert.equal(older().length,0)
  state.autoSelect.main=true
  book.currentVerified=false
  book.ips=['10.0.0.5']
  await ctx.refreshPairedAddresses()
  assert.equal(older().length,1)
  book.currentVerified=true
  book.ips=['10.0.0.1','10.0.0.5']
  await ctx.refreshPairedAddresses()
  assert.equal(older().length,0)
  assert.equal(state.servers.length,5)
})
test('removing the active route cannot select a different computer in that group on restart',()=>{
  const {ctx,state,pair}=appFixture()
  ctx.toast=()=>{}
  pair(['10.0.0.5'])
  const active=ctx.currentServerEntry()
  state.servers.push({id:'other',group:'main',token:'another',url:'http://10.0.0.8:8787'})
  ctx.removeServer(active.id)
  ctx.loadServers()
  assert.deepEqual([state.server,state.token],['',''])
  assert.equal(state.servers[0].token,'another')
})
test('refresh checks the entire book for ownership and keeps tree grants on newly verified routes',async()=>{
  const {ctx,state,pair}=appFixture()
  pair(['10.0.0.5'])
  const current=ctx.currentServerEntry(), elsewhere='http://10.0.0.7:8787', claimed='http://10.0.0.8:8787', fresh='http://10.0.0.9:8787'
  Object.assign(current,{treeOwner:'account',treeHost:hostId,treeEncrypted:true})
  ctx.ensureGroup('remote')
  state.servers.push({...current,id:'other',group:'remote',url:elsewhere},
    {id:'claimed',group:'remote',url:claimed,token:'other',pairing:{id:'b'.repeat(32),excluded:[]}})
  ctx.DshNetwork.refreshPairedHost=async()=>({id:hostId,port:8787,localName:'pc.local',currentVerified:true,
    ips:['10.0.0.5','10.0.0.7','10.0.0.8','10.0.0.9'],found:[elsewhere,claimed,fresh]})
  await ctx.refreshPairedAddresses()
  ctx.loadServers()
  assert.equal(state.servers.length,4)
  assert.equal(state.servers.find(s=>s.url===elsewhere).group,'remote')
  assert.equal(state.servers.find(s=>s.url===claimed).token,'other')
  const learned=state.servers.find(s=>s.url===fresh)
  assert.deepEqual([learned.treeOwner,learned.treeHost,learned.treeEncrypted],['account',hostId,true])
})
test('a QR rescan preserves manual groups, notes and sources, and never duplicates one host across groups',()=>{
  const {ctx,state,pair}=appFixture()
  assert.ok(pair(['10.0.0.5','10.0.0.6']))
  const moved=state.servers[1]
  moved.group=ctx.ensureGroup('work')
  moved.note='工作地址'
  moved.pairing.source='manual'
  state.groupActive.work=moved.id
  assert.ok(pair(['10.0.0.6','10.0.0.5','10.0.0.7']))
  assert.equal(state.servers.length,3)
  assert.equal(state.activeGroup,'work')
  assert.equal(ctx.currentServerEntry(),moved)
  assert.equal(moved.pairing.source,'manual')
  assert.equal(moved.note,'工作地址')
  assert.ok(pair(['10.0.0.5'],['10.0.0.6']))
  assert.ok(state.servers.includes(moved))
  assert.equal(state.activeGroup,'main')
})
test('the first scan for another computer labels its new address group with a recognizable name',()=>{
  const {ctx,state,pair}=appFixture()
  state.servers=[{id:'legacy',url:'http://other',token:'other',group:'main'}]
  assert.ok(pair(['10.0.0.7'],[],{personal:true,computer:'hpnya',computerAuto:true}))
  assert.equal(state.activeGroup,'hpnya')
  assert.equal(ctx.currentServerEntry().computer,'hpnya')
})
test('secure tunnel QR needs a matching native pin, consent and a working loopback mapping', () => {
  const { ctx, state } = appFixture()
  const origin = 'https://phone.example.test', fingerprint = 'f'.repeat(64), secret = 's'.repeat(43)
  const fields = [origin, 'a'.repeat(620), fingerprint, 'r'.repeat(43), 'a'.repeat(32), secret, Date.now()+60000]
  const raw = 'dshremote://pair?secure=' + encodeURIComponent(JSON.stringify(fields))
  assert.equal(ctx.applyPairUrl(raw), false)
  let imports = 0
  ctx.window.NativeE2ee = { supported: () => true, info: () => '{}', configure: data => {
    imports++
    assert.equal(JSON.parse(data).deviceSecret,secret)
    return JSON.stringify({origin,fingerprint})
  } }
  ctx.window.DshE2eeTransport = { resolve: () => 'http://127.0.0.1:9090/e2ee-x/health' }
  assert.equal(ctx.applyPairUrl(raw), false)
  ctx.window.confirm = () => true
  assert.equal(ctx.applyPairUrl(raw+'&server='+origin+'&token=plain'), false)
  assert.equal(imports,0)
  assert.ok(ctx.applyPairUrl(raw))
  assert.equal(imports,1)
  assert.equal(state.servers[0].url,origin)
  assert.equal(JSON.stringify(state).includes(secret),false)
  ctx.window.NativeE2ee.info = () => JSON.stringify({fingerprint:'0'.repeat(64)})
  assert.equal(ctx.applyPairUrl(raw), false)
  assert.equal(imports,1)
})

test('a stalled current route and repeated fallback URLs do not block a signed backup', async () => {
  const calls = [], pending = new Promise(()=>{})
  const api = client(async (url, {headers,signal}) => {
    const { hostname } = new URL(url)
    calls.push({hostname,signal})
    if (hostname.endsWith('.1')) return pending
    const nonce = headers.authorization.split(' ')[1].split('.')[0]
    const result = [hostId,80,['10.0.0.1','10.0.0.2','10.0.0.3','10.0.0.4'],'',hostname]
    if (hostname.endsWith('.4')) return pending
    return Response.json({result,proof:sign(['reply',nonce,result])})
  })
  const book = await api.refreshPairedHost({ current:'http://10.0.0.1', hostId, token,
    routes:['http://10.0.0.1:80/', 'http://10.0.0.2/', 'http://10.0.0.2:80'] })
  assert.equal(book.currentVerified,false)
  assert.deepEqual([...book.found], ['http://10.0.0.3'])
  assert.deepEqual(calls.map(x=>x.hostname).sort(),['10.0.0.1','10.0.0.2','10.0.0.3','10.0.0.4'])
  assert.ok(calls[0].signal.aborted && calls.find(x=>x.hostname.endsWith('.4')).signal.aborted)
})

test('QR and rescan normalize default ports, case and slashes without merging other services', () => {
  const {ctx,state}=appFixture()
  const scan=urls=>ctx.applyPairUrl('dshremote://pair?hostId='+hostId+'&token='+token+urls.map(s=>'&server='+encodeURIComponent(s)).join(''))
  assert.ok(scan(['http://10.0.0.1:80/','http://10.0.0.1','http://10.0.0.1:8787','https://10.0.0.1','http://DESK.local']))
  assert.equal(state.servers.length,4)
  assert.ok(scan(['http://desk.LOCAL:80/','http://10.0.0.1/']))
  assert.equal(state.servers.length,4)
  assert.equal(state.lastPairCount,2)
})
