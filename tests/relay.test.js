'use strict'
const { test: nodeTest } = require('node:test')
const test = (name, fn) => nodeTest(name, { timeout: 30000 }, fn)
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const https = require('node:https')
const tls = require('node:tls')
const crypto = require('node:crypto')
const { gzipSync, gunzipSync } = require('node:zlib')
const { once } = require('node:events')
const { PassThrough, Writable, Duplex } = require('node:stream')
const { setImmediate: immediate } = require('node:timers/promises')
const { spawnSync, spawn } = require('node:child_process')
const { Registry, signingText } = require('../relay/registry.cjs')
const { createBroker } = require('../relay/broker.cjs')
const { RelayClient, enroll, gatewayAddress } = require('../relay/client.cjs')
const { line, send, link } = require('../relay/wire.cjs')
const { DailyQuota, MonthlyQuota, DAILY_BYTES, dayAt, resetAt } = require('../relay/quota.cjs')
const { RelayHost } = require('../relay/host.cjs')
const { E2eeEndpoint } = require('../relay/e2ee-endpoint.cjs')
const { generateIdentity, HOSTNAME } = require('../relay/e2ee-identity.cjs')
const { createPairing, connectPinned } = require('../relay/e2ee-channel.cjs')
const { connectRelay } = require('../relay/e2ee-connect.cjs')
const { DeviceStore } = require('../relay/e2ee-devices.cjs')
const { createRealisticStack } = require('./fixtures/realistic-stack.cjs')

// Public, throwaway TLS material, used only on loopback. Never a deployed key.
const cert = fs.readFileSync(path.join(__dirname, 'fixtures/relay-test-cert.pem'))
const key = fs.readFileSync(path.join(__dirname, 'fixtures/relay-test-key.pem'))
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const largeSessionList = Buffer.from(JSON.stringify({ result: { ok: true, value: { items: [
  { history: crypto.randomBytes(620000).toString('hex') },
] } } }))
const zippedSessionList = gzipSync(largeSessionList)

test('relay wire drains queued bytes after the source closes normally', async () => {
  const source = new PassThrough()
  const chunks = []
  let releaseWrite
  const sink = Duplex.from({ readable: new PassThrough(), writable: new Writable({
    highWaterMark: 2 * 1024 * 1024,
    write(chunk, _encoding, done) { releaseWrite = () => { chunks.push(chunk); done() } },
  }) })
  const closed = once(source, 'close')
  const expected = crypto.randomBytes(1203763)
  try {
    link(source, sink)
    source.end(expected)
    await closed
    await immediate()
    assert.equal(sink.destroyed, false)
    const finished = once(sink, 'finish')
    releaseWrite()
    await finished
    assert.deepEqual(Buffer.concat(chunks), expected)
  } finally {
    source.destroy()
    sink.destroy()
  }
})

test('relay wire closes the peer on an incomplete source', async () => {
  const source = new PassThrough(), peer = new PassThrough()
  const closed = once(peer, 'close')
  link(source, peer)
  source.destroy()
  await closed
  assert.equal(peer.writableFinished, false)
})
async function until(fn, ms = 6000) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) { if (await fn()) return; await pause(20) }
  throw new Error('condition timed out')
}
function keys() {
  const pair = crypto.generateKeyPairSync('ed25519')
  return { publicKey: pair.publicKey.export({ format: 'pem', type: 'spki' }).toString(), privateKey: pair.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString() }
}
async function listen(server) {
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); return server.address().port
}
async function close(server) {
  server.closeAllConnections?.()
  await new Promise(resolve => server.close(resolve))
}
function request(port, domain, route, { method = 'GET', token, data, headers = {}, servername, agent } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request({ host: '127.0.0.1', port, path: route, method, ca: cert, ...(servername ? { servername } : {}), ...(agent === false ? { agent: false } : {}), headers: { host: domain, ...(token ? { authorization: 'Bearer ' + token } : {}), ...headers }, timeout: 6000 }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk)); res.on('error', reject)
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks), headers: res.headers }))
    })
    req.on('timeout', () => req.destroy(new Error('request timeout'))); req.on('error', reject)
    req.end(data)
  })
}
async function fixture(t, hostCount = 2, extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-relay-'))
  const file = path.join(root, 'registry.json')
  const registry = Registry.init(file, { origin: 'https://localhost', baseDomain: 'relay.test', tunnelHost: '127.0.0.1', tunnelPort: 17443 })
  // Old-client compatibility scenarios explicitly supply the previous meter.
  // The shipped broker always uses telemetry-only counters.
  if (extra.legacyLimits) {
    const opts = extra.quotaOptions
    extra.quotaOptions = {
      daily: file => new DailyQuota(path.join(path.dirname(file), 'daily-quota.json'), opts),
      monthly: (file,registry) => new MonthlyQuota(path.join(path.dirname(file), 'monthly-quota.json'), registry, opts)
    }
  }
  let broker = createBroker({ file, cert, key, frontTls: true, sweepMs: 30, heartbeatMs: 1000, fileBytesPerSecond: 512 * 1024, ...extra })
  const port = await listen(broker.front)
  const tunnelPort = await listen(broker.tunnel)
  registry.change(state => { state.origin = `https://localhost:${port}`; state.tunnelPort = tunnelPort })
  const hosts = []; const clients = []; const upgraded = new Set(); const cleanupTasks = []
  t.after(async () => {
    for (const cleanup of cleanupTasks) await cleanup()
    for (const client of clients) client.stop()
    for (const socket of upgraded) socket.destroy()
    await broker.close()
    for (const host of hosts) await close(host.gateway)
    fs.rmSync(root, { recursive: true, force: true })
  })
  for (let i = 0; i < hostCount; i++) {
    const name = i ? 'beta' : 'alpha'; const token = `isolated-${name}-test-token`
    const received = []
    const gateway = http.createServer((req, res) => {
      received.push(req.url)
      if (extra.operationsBase && req.url.startsWith('/api/operations?')) {
        const upstream = http.request(new URL(req.url, extra.operationsBase), { method: req.method, headers: req.headers }, response => {
          res.writeHead(response.statusCode, response.headers)
          response.pipe(res)
        })
        upstream.on('error', () => res.destroy())
        req.pipe(upstream)
        return
      }
      // Model the gateway's origin decision before image validation in the relay.
      if (['http://localhost', 'https://localhost', 'capacitor://localhost'].includes(req.headers.origin)) {
        res.setHeader('access-control-allow-origin', req.headers.origin)
        res.setHeader('access-control-expose-headers', 'etag, last-modified')
        res.setHeader('vary', 'Origin')
      }
      if (req.method === 'OPTIONS' && (req.url.startsWith('/remote/api/extensions/') ||
          ['/fs/file', '/api/session.attachment', '/api/host-state-access', '/api/session.queueState'].includes(req.url.split('?', 1)[0]))) {
        res.writeHead(204, {
          'access-control-allow-headers': 'authorization, content-type, x-dsh-remote-client',
          'access-control-allow-methods': 'GET, HEAD, POST',
        })
        return res.end()
      }
      if (req.headers.authorization !== 'Bearer ' + token) { res.writeHead(401); return res.end('unauthorized') }
      if (req.url.startsWith('/fs/file?download=1&path=')) {
        const huge = req.url.endsWith('huge')
        const range = req.headers.range
        res.writeHead(range ? 206 : 200, {
          'content-length': range ? 2 : huge ? 10_000_001 : 4,
          ...(range ? { 'content-range': 'bytes 2-3/' + (huge ? 10_000_001 : 4) } : {})
        })
        return res.end(range ? 'cd' : 'abcd')
      }
      if (req.url === '/fs/file?path=image.png') {
        res.setHeader('set-cookie', 'fixture=must-not-forward')
        if (req.headers['if-none-match'] === '"cached"') { res.writeHead(304); return res.end() }
        res.writeHead(200, { 'content-type': 'image/png' })
        return res.end(Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(20)]))
      }
      if (req.url === '/fs/file?path=fake.png') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end('this is a text file') }
      if (req.url === '/fs/download') { res.writeHead(200); return res.end(Buffer.alloc(128 * 1024, 3)) }
      if (req.url === '/slow' || req.url === '/fs/slow') { res.writeHead(200); res.write('first'); const timer = setTimeout(() => res.end('last'), 1500); res.once('close', () => clearTimeout(timer)); return }
      const chunks = []
      req.on('data', chunk => chunks.push(chunk))
      req.on('end', () => {
        const payload = Buffer.concat(chunks)
        if (req.url === '/api/session.attachment') {
          const request = JSON.parse(payload), image = request.payload?.attachmentId !== 'not-image'
          res.writeHead(200, { 'content-type': 'application/json' })
          return res.end(JSON.stringify({ result: { ok: true, value: { attachment: { mediaType: image ? 'image/png' : 'application/octet-stream' }, data: (image ? Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(20)]) : Buffer.from('private file')).toString('base64') } } }))
        }
        if (req.url === '/api/session.list?large=1') {
          const gzip = req.headers['accept-encoding'] === 'gzip'
          const body = gzip ? zippedSessionList : largeSessionList
          res.writeHead(200, { 'content-type': 'application/json', 'content-length': body.length, connection: 'close',
            ...(gzip ? { 'content-encoding': 'gzip' } : {}) })
          return res.end(body)
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ owner: name, method: req.method, path: req.url, authorization: req.headers.authorization, bytes: payload.length, hash: crypto.createHash('sha256').update(payload).digest('hex') }))
      })
    })
    gateway.on('upgrade', (req, socket) => {
      upgraded.add(socket); socket.once('close', () => upgraded.delete(socket)); socket.on('error', () => {})
      if (req.headers.authorization !== 'Bearer ' + token) { socket.end('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n'); return }
      const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n')
      const text = Buffer.from(name)
      socket.write(Buffer.concat([Buffer.from([0x81, text.length]), text]))
      socket.on('data', chunk => {
        // A masked RFC6455 Ping fixture, echoed as an unmasked Pong.
        if (chunk[0] !== 0x89 || !(chunk[1] & 0x80)) return
        const length = chunk[1] & 0x7f
        if (chunk.length !== length + 6) return
        const output = Buffer.alloc(length + 2); output[0] = 0x8a; output[1] = length
        for (let j = 0; j < length; j++) output[j + 2] = chunk[j + 6] ^ chunk[2 + j % 4]
        socket.write(output)
      })
    })
    const gatewayPort = await listen(gateway)
    const issued = registry.issue({ label: name, domain: `${name}.relay.test`, expiresAt: Date.now() + 60000 })
    const basic = extra.basicE2ee || extra.basicHost === name
    if (basic) registry.change(state => Object.assign(state.grants.find(g => g.id === issued.grant.id), { plan: 'sponsor-basic', periodStartsAt: Date.now() }))
    const pair = keys()
    const config = await enroll(`https://localhost:${port}`, issued.code, pair.publicKey, cert)
    const identity = extra.e2ee ? generateIdentity() : null
    let devices, devicePair
    if (extra.devices) {
      const deviceRoot=path.join(root,name);fs.mkdirSync(path.join(deviceRoot,'e2ee'),{recursive:true,mode:0o700})
      devices=new DeviceStore(deviceRoot,identity)
      devicePair=devices.create({label:name,expiresAt:config.expiresAt,publicUrl:config.publicUrl}).pairing
      for(let i=1;i<extra.deviceCount;i++)devices.create({label:'phone'+i,expiresAt:config.expiresAt,publicUrl:config.publicUrl})
    }
    let use
    const endpoint = identity ? new E2eeEndpoint({ identity, target: { host: '127.0.0.1', port: gatewayPort }, policy: basic ? 'sponsor-basic' : 'standard', expiresAt: config.expiresAt, devices,
      allowFiles: () => use?.fileTransfer === true, allowSmallUploads: () => use?.remainingBytes > 0,
      requireFileLane: () => extra.fileLane && use?.basicReserveBytes > 0 }) : null
    if (endpoint) cleanupTasks.push(() => endpoint.close())
    const e2ee = endpoint ? { routeTokenHash: crypto.createHash('sha256').update(identity.routeToken).digest('hex'), policy: endpoint.policy, fileLane: extra.fileLane, accept: (...args) => endpoint.accept(...args),
      ...(extra.allowPlain ? { allowPlain: true, acceptPlain: (...args) => endpoint.acceptPlain(...args) } : {}) } : undefined
    if(devices)e2ee.devices=devices.routes()
    const client = new RelayClient({ ...config, privateKey: pair.privateKey, gateway: `http://127.0.0.1:${gatewayPort}`, ca: cert, reconnectMs: 30, poolSize: 3, e2ee })
    client.on('usage', usage => { use = usage })
    client.start(); clients.push(client)
    hosts.push({ name, token, gateway, gatewayPort, issued, pair, config, client, identity, received, devices, devicePair, domain: `${name}.relay.test`, get usage() { return use } })
  }
  await until(() => broker.stats().filter(s => s.online && s.pooled >= 2).length === hostCount)
  return { root, file, registry, broker, port, tunnelPort, hosts, clients, cleanupTasks, replaceBroker: value => { broker = value } }
}
test('a live relay accepts more than 64 clients on one host without consuming extra grants', async t => {
  const f=await fixture(t,1,{e2ee:true,devices:true,deviceCount:65})
  assert.equal(f.hosts[0].devices.routes().length,65)
  assert.equal(f.registry.list().length,1)
  assert.ok(f.broker.stats().some(s=>s.online))
})
test('Afdian enrollment crosses a real TLS tunnel, bypasses the daily ledger, and renews online', async t => {
  const planId='c'.repeat(32),secret='dsw_'+'s'.repeat(43),trade='20261226000000000001'
  const f=await fixture(t,0,{fairBandwidth:true,sponsor:{maxUsers:5,adminToken:'test-only-'.repeat(5),
    serviceOrders:true,afdian:{api:{},planId,closed:false}}})
  const store=f.broker.afdian.orders
  store.record({user_id:'local-test-buyer',remark:store.view(secret).note,out_trade_no:trade,
    plan_id:planId,status:2,product_type:0,month:3,total_amount:'26.64'},trade)
  const grant=store.allocate(secret,{requestId:'test-new-00000001',targets:[{name:'A',count:2}]}).hosts[0]
  const pair=keys()
  const config=await enroll('https://localhost:'+f.port,store.key(secret,grant.id).key,pair.publicKey,cert)
  const gw=http.createServer((req,res)=>res.end('verified relay'))
  const gatewayPort=await listen(gw)
  f.hosts.push({gateway:gw})
  const client=new RelayClient({...config,privateKey:pair.privateKey,gateway:'http://127.0.0.1:'+gatewayPort,
    ca:cert,reconnectMs:40,poolSize:2})
  let usage,plan
  client.on('usage',u=>{usage=u})
  client.on('authorization',a=>{plan=a})
  f.clients.push(client);client.start()
  await until(()=>usage?.unlimited && plan?.displayPlan==='afdian-31' && f.broker.stats().some(s=>s.pooled))
  const send=()=>request(f.port,config.domain,'/api/session.list',{servername:'localhost'})
  const before=f.broker.quota.view(grant.id).usedBytes
  assert.equal((await send()).body.toString(),'verified relay')
  assert.equal(f.broker.quota.view(grant.id).usedBytes,before)
  assert.ok(f.broker.bandwidth.snapshot().sentBytes>0)
  store.allocate(secret,{requestId:'test-renew-000001',targets:[{id:grant.id,count:1}]})
  await until(()=>plan.expiresAt===config.expiresAt+31*86400000)
  assert.equal((await send()).status,200)
})
function websocket(port, host, route = '/events') {
  return new Promise((resolve, reject) => {
    const req = https.request({ host: '127.0.0.1', port, ca: cert, path: route, headers: { host: host.domain, ...(host.cookie ? {cookie:host.cookie, origin:'https://'+host.domain} : {authorization:'Bearer '+host.token}), upgrade: 'websocket', connection: 'Upgrade', 'sec-websocket-version': '13', 'sec-websocket-key': crypto.randomBytes(16).toString('base64') } })
    req.on('error', reject)
    req.on('response', res => { res.resume(); reject(new Error('Upgrade rejected: ' + res.statusCode)) })
    req.on('upgrade', (res, socket, head) => { socket.on('error', () => {}); socket.on('data', () => {}); resolve({ socket, head, res }) })
    req.end()
  })
}

test('operations shows quota and active device counts from a real broker connection', async t => {
  const operationsToken = 'B'.repeat(43)
  const sponsor = { adminToken: 'isolated-broker-sponsor-admin-123456789', operationsToken }
  const f = await fixture(t, 1, { e2ee: true, devices: true, basicE2ee: true, sponsor })
  const host = f.hosts[0]
  const read = async () => {
    const response = await request(f.port, 'localhost', '/sponsor/api/operations', { token: operationsToken })
    assert.equal(response.status, 200)
    const body = response.body.toString()
    assert.ok(!body.includes(host.devicePair.deviceId))
    assert.ok(!body.includes(host.issued.grant.id))
    return JSON.parse(body)
  }
  const online = await read()
  assert.deepEqual(online.hosts, { active: 1, bound: 1, online: 1, paired: 1, devices: 1, pairingUnknown: 0 })
  assert.equal(online.quota.services, 1)
  assert.equal(online.quota.limitBytes, undefined)

  const device = { ...host.devicePair, relayUrl: `https://${host.domain}:${f.port}/relay/v1/e2ee` }
  const connection = await connectRelay(device, { ca: cert, lookup: localLookup })
  const data = JSON.stringify({ type: 'client-request', method: 'session.list', payload: {} })
  const response = await inner(connection, host, '/api/session.list', {
    data, device, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) }
  })
  assert.equal(response.status, 200)
  connection.destroy()
  const used = await read()
  assert.ok(used.quota.usedBytes > 0)
  assert.equal(used.traffic.samples.reduce((sum, sample) => sum + sample.bytes, 0), used.quota.usedBytes)
  assert.ok(used.traffic.samples.every(sample => sample.dailyBytes === 0))

  host.client.stop()
  await until(() => f.broker.stats().every(row => !row.online))
  const offline = await read()
  assert.deepEqual(offline.hosts, { active: 1, bound: 1, online: 0, paired: 0, devices: 0, pairingUnknown: 1 })
})

test('operations separates daily and sponsor traffic without mixing quotas or exposing tenants', async t => {
  const operationsToken = 'D'.repeat(43)
  const sponsor = { adminToken: 'isolated-broker-sponsor-admin-123456789', operationsToken }
  const f = await fixture(t, 2, { basicHost: 'alpha', sponsor })
  const [basic, daily] = f.hosts
  const read = async () => {
    const res = await request(f.port, 'localhost', '/sponsor/api/operations', { token: operationsToken })
    assert.equal(res.status, 200)
    const body = res.body.toString()
    for (const host of f.hosts) assert.ok(!body.includes(host.issued.grant.id))
    const { traffic, quota } = JSON.parse(body)
    const sum = key => traffic.samples.reduce((total, sample) => total + sample[key], 0)
    return { basic: sum('bytes'), daily: sum('dailyBytes'), quota: quota.usedBytes }
  }
  assert.equal((await request(f.port, daily.domain, '/health', daily)).status, 200)
  const dailyUsed = f.broker.quota.view(daily.issued.grant.id).usedBytes
  assert.ok(dailyUsed > 0)
  assert.deepEqual(await read(), { basic: 0, daily: dailyUsed, quota: 0 })
  assert.equal((await request(f.port, basic.domain, '/health', basic)).status, 200)
  const basicUsed = f.broker.monthlyQuota.view(basic.issued.grant.id).usedBytes
  assert.ok(basicUsed > 0)
  assert.deepEqual(await read(), { basic: basicUsed, daily: dailyUsed, quota: basicUsed })
})

function paired(f, host) {
  return { ...createPairing(host.identity.certificate, HOSTNAME), routeToken: host.identity.routeToken,
    relayUrl: `https://${host.domain}:${f.port}/relay/v1/e2ee` }
}
const localLookup = (_, options, done) => done(null, options.all ? [{ address: '127.0.0.1', family: 4 }] : '127.0.0.1', 4)
function inner(channel, host, route = '/private', { data, method = data ? 'POST' : 'GET', token = host.token, upgrade = false, device, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const agent = new http.Agent({ keepAlive: false }); agent.createConnection = () => channel
    const req = http.request({ host: 'localhost', path: route, method, agent,
      headers: { authorization: 'Bearer ' + token, ...(device ? {'x-dsh-relay-device':device.deviceId+'.'+device.deviceSecret}:{}), ...(upgrade ? { connection: 'Upgrade', upgrade: 'websocket',
        'sec-websocket-key': crypto.randomBytes(16).toString('base64'), 'sec-websocket-version': '13' } : {}), ...headers } }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk)); res.on('error', reject)
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }))
    })
    req.on('error', reject); req.on('upgrade', (res, socket, head) => resolve({ status: res.statusCode, socket, head }))
    req.end(data)
  })
}

for (const e2ee of [false, true]) test(`relay preserves the complete large session list (${e2ee ? 'E2EE' : 'plain HTTP'})`, async t => {
  const f = await fixture(t, 1, { e2ee })
  const [host] = f.hosts
  const route = '/api/session.list?large=1'
  const data = JSON.stringify({ type: 'client-request', method: 'session.list', payload: {} })
  for (let i = 0; i < 6; i++) {
    const gzip = i % 2 === 1
    const headers = { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data), 'accept-encoding': gzip ? 'gzip' : 'identity' }
    const response = e2ee
      ? await inner(await connectRelay(paired(f, host), { ca: cert, lookup: localLookup }), host, route, { data, headers })
      : await request(f.port, host.domain, route, { method: 'POST', data, headers, token: host.token })
    assert.equal(response.status, 200)
    assert.deepEqual(response.body, gzip ? zippedSessionList : largeSessionList)
    if (gzip) assert.deepEqual(gunzipSync(response.body), largeSessionList)
  }
})

test('relay devices: outer routing and inner authorization are independent; revocation kills existing WS and preserves another tenant', async t => {
  const f=await fixture(t,2,{e2ee:true,devices:true}),[a,b]=f.hosts
  const pair=h=>({...h.devicePair,relayUrl:`https://${h.domain}:${f.port}/relay/v1/e2ee`})
  const open=h=>connectRelay(pair(h),{ca:cert,lookup:localLookup})
  assert.equal((await inner(await open(a),a,'/private',{device:pair(a)})).status,200)
  assert.equal((await inner(await open(a),a,'/private')).status,403)
  assert.equal((await inner(await open(a),a,'/private',{device:pair(b)})).status,403)
  const legacy=paired(f,a)
  await assert.rejects(connectRelay(legacy,{ca:cert,lookup:localLookup}),/INVALID_RELAY_ROUTE_TOKEN/)
  const ws=await inner(await open(a),a,'/events',{device:pair(a),upgrade:true})
  assert.equal(ws.status,101);ws.socket.on('data',()=>{});ws.socket.on('error',()=>{})
  const closed=once(ws.socket,'close');a.devices.revoke(a.devicePair.deviceId);await closed
  // Simulate a malicious/stale broker accepting the old outer route: host still rejects it.
  assert.equal((await inner(await open(a),a,'/private',{device:pair(a)})).status,403)
  assert.equal((await inner(await open(b),b,'/private',{device:pair(b)})).status,200)
})

test('relay E2EE: production broker and host endpoint carry inner HTTP, images and WS without cloud plaintext', async t => {
  const f = await fixture(t, 2, { e2ee: true, basicE2ee: true }), [a,b] = f.hosts, traces = [], outerAuth = []
  f.broker.front.on('upgrade', (req, socket) => {
    if (req.url !== '/relay/v1/e2ee') return
    outerAuth.push(req.headers.authorization); socket.on('data', chunk => traces.push(Buffer.from(chunk)))
  })
  const connect = host => connectRelay(paired(f, host), { ca: cert, lookup: localLookup })
  for (const host of [a,b]) {
    const response = await inner(await connect(host), host, '/api/test', { data: JSON.stringify({ text: 'private-e2ee-body' }) })
    assert.equal(response.status, 200); assert.equal(JSON.parse(response.body).owner, host.name)
    assert.equal((await inner(await connect(host), host, '/private', { token: b === host ? a.token : b.token })).status, 401)
    assert.equal((await inner(await connect(host), host, '/fs/file?path=image.png')).status, 200)
    assert.equal((await inner(await connect(host), host, '/fs/file?path=fake.png')).status, 200)
    assert.equal((await inner(await connect(host), host, '/fs/download')).status, 403)
    assert.equal((await inner(await connect(host), host, 'http://untrusted.invalid/api/test')).status, 400)
    const ws = await inner(await connect(host), host, '/api/events.mux', { upgrade: true })
    assert.equal(ws.status, 101)
    const frame = ws.head.length ? ws.head : (await once(ws.socket, 'data'))[0]
    assert.equal(frame.subarray(2).toString(), host.name); ws.socket.destroy()
    assert.equal((await request(f.port, host.domain, '/private', { token: host.token })).status, 426)
  }
  const emptyTicket = await inner(await connect(a), a, '/api/ws-ticket', { method: 'POST' })
  assert.equal(emptyTicket.status, 200)
  assert.equal(JSON.parse(emptyTicket.body).bytes, 0)
  const malformedTicket = await inner(await connect(a), a, '/api/ws-ticket', { data: 'invalid-json' })
  assert.equal(malformedTicket.status, 400)
  assert.equal(JSON.parse(malformedTicket.body).error, 'INVALID_JSON')
  const emptyRpc = await inner(await connect(a), a, '/api/test', { method: 'POST' })
  assert.equal(emptyRpc.status, 400)

  const wire = Buffer.concat(traces)
  for (const secret of [a.token,b.token,'private-e2ee-body','/api/test','/fs/file','/api/ws-ticket']) assert.equal(wire.includes(Buffer.from(secret)), false)
  assert.ok(outerAuth.every(value => value.startsWith('DSHRelay ')))
  assert.ok(f.broker.monthlyQuota.view(a.issued.grant.id).usedBytes > 0)
  await assert.rejects(connectRelay({ ...paired(f,a), routeToken: b.identity.routeToken }, { ca: cert, lookup: localLookup }), { status: 403 })
})

test('upgrade carries current usage forward once and counts only new bytes after restart', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-meter-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const { TrafficMeter } = require('../relay/quota.cjs')
  const file = path.join(root, 'monthly-usage.json'), old = path.join(root, 'monthly-quota.json')
  const id = 'b'.repeat(16), grant = { plan: 'sponsor-basic', periodStartsAt: Date.now(), expiresAt: Date.now()+60000 }
  const registry = { get: () => grant }
  const original = JSON.stringify({ version: 1, accounts: {
    [id]: { period: grant.periodStartsAt, reserved: 5e9, fallbackReserved: 1e9 }
  } })
  fs.writeFileSync(old, original)
  const meter = new TrafficMeter(file, registry)
  assert.equal(meter.view(id).usedBytes, 6e9)
  meter.consume(id, 123)
  meter.checkpoint()
  assert.equal(new TrafficMeter(file, registry).view(id).usedBytes, 6e9+123)
  assert.equal(fs.readFileSync(old, 'utf8'), original)
})

test('metering never blocks HTTPS file transfer, survives restart and rotates by service period', async t => {
  const f = await fixture(t, 1, { basicHost: 'alpha' }), [host] = f.hosts
  const meter = f.broker.monthlyQuota, id = host.issued.grant.id
  meter.consume(id, 75_000_000_000)
  const res = await request(f.port, host.domain, '/fs/file?path=fake.png', { token: host.token, agent: false })
  assert.equal(res.status, 200)
  const bytes = meter.view(id).usedBytes
  assert.ok(bytes > 75_000_000_000)
  assert.equal(meter.view(id).limitBytes, undefined)
  meter.checkpoint()
  const { TrafficMeter } = require('../relay/quota.cjs')
  const next = new TrafficMeter(meter.file, f.registry)
  assert.equal(next.view(id).usedBytes, bytes)
  const grant = f.registry.get(id)
  assert.equal(next.view(id, { ...grant, periodStartsAt: grant.periodStartsAt + 1000 }).usedBytes, 0)
  const invalid = path.join(path.dirname(f.file), 'corrupt-usage.json')
  fs.writeFileSync(invalid, 'corrupt')
  const broken = new TrafficMeter(invalid, f.registry)
  assert.equal(broken.consume(id, 100), true)
  assert.equal(broken.view(id).usedBytes, null)
  assert.equal(broken.view(id).fileTransfer, true)
  broken.checkpoint()
  assert.equal(fs.readFileSync(invalid, 'utf8'), 'corrupt')
})

test('relay E2EE: large usage never blocks traffic, preserves revocation, and tenant isolation', async t => {
  const f = await fixture(t, 2, { e2ee: true, basicE2ee: true, quotaOptions: { limit: 32768, block: 128 } }), [a,b] = f.hosts
  const connect = host => connectRelay(paired(f,host), { ca: cert, lookup: localLookup })
  const active = await inner(await connect(a), a, '/api/events.mux', { upgrade: true })
  active.socket.resume()
  const closed = once(active.socket, 'close')
  f.broker.monthlyQuota.consume(a.issued.grant.id, 50_000_000_000)
  assert.equal((await inner(await connect(a), a)).status, 200)
  assert.ok(f.broker.monthlyQuota.view(a.issued.grant.id).usedBytes > 50_000_000_000)
  assert.ok(!active.socket.destroyed)
  f.registry.revoke(a.issued.grant.id)
  await closed
  assert.equal((await inner(await connect(b), b)).status, 200)
  const bws = await inner(await connect(b), b, '/api/events.mux', { upgrade: true })
  bws.socket.resume()
  const revoked = once(bws.socket, 'close'); f.registry.revoke(b.issued.grant.id); await revoked
  await assert.rejects(connect(b), { status: 403 })
})

test('basic HTTPS inbox works with an unchanged gateway and bounds ticket downloads', async t => {
  const stack = await createRealisticStack({ token: 'isolated-alpha-test-token' })
  t.after(() => stack.stop())
  const f = await fixture(t, 1, { legacyLimits: true, basicHost: 'alpha', fileBytesPerSecond: 256 * 1024 * 1024 })
  const [host] = f.hosts
  host.client.target = gatewayAddress(stack.base)
  const origin = 'https://localhost', key = crypto.randomBytes(32).toString('hex')
  const inbox = '/api/file-inbox', id = host.issued.grant.id, ledger = f.broker.monthlyQuota
  const call = (route, options = {}) => request(f.port, host.domain, route, { token: stack.token, ...options })
  const api = (body, receiver = key) => call(inbox, {
    method: body ? 'POST' : 'GET', data: body && JSON.stringify(body),
    headers: { origin, 'content-type': 'application/json', 'x-dsh-remote-inbox-key': receiver },
  })
  const preflight = async (route, method) => {
    const res = await call(route, { method: 'OPTIONS', token: '', headers: { origin,
      'access-control-request-method': method, 'access-control-request-headers': 'authorization,content-type,x-dsh-remote-inbox-key' } })
    assert.equal(res.status, 204)
    assert.equal(res.headers['access-control-allow-origin'], origin)
    assert.match(res.headers['access-control-allow-headers'], /x-dsh-remote-inbox-key/)
  }
  for (const method of ['GET', 'POST']) await preflight(inbox, method)
  const register = await api({ action: 'register-device', name: 'isolated receiver' })
  assert.equal(register.status, 200, register.body.toString())
  assert.equal(register.headers['access-control-allow-origin'], origin)
  const deviceId = JSON.parse(register.body).id
  const send = async size => {
    const file = path.join(stack.tmpRoot, 'inbox-' + size + '.bin')
    fs.writeFileSync(file, Buffer.alloc(size, 42))
    const res = await fetch(stack.base + '/admin/api/file-inbox', { method: 'POST',
      headers: { authorization: 'Bearer ' + stack.token, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'send', id: crypto.randomUUID(), path: file,
        workspaceRoot: stack.tmpRoot, deviceId, sessionId: 'isolated' }) })
    assert.equal(res.status, 200)
    return res.json()
  }
  const accept = async row => {
    const res = await api({ action: 'accept', id: row.id })
    assert.equal(res.status, 200)
    return '/fs/inbox-file?id=' + row.id + '&ticket=' + JSON.parse(res.body).ticket
  }
  const row = await send(10_000_000)
  assert.equal(JSON.parse((await api()).body).transfers[0].id, row.id)
  assert.equal((await api({ action: 'accept', id: row.id }, 'a'.repeat(64))).status, 403)
  assert.equal((await api({ action: 'register', name: 'other receiver' }, 'a'.repeat(64))).status, 200)
  assert.equal((await api({ action: 'accept', id: row.id }, 'a'.repeat(64))).status, 404)
  assert.equal((await api({ action: 'send' })).status, 403)
  assert.equal((await call('/admin/api/file-inbox')).status, 403)
  assert.equal((await call(inbox + '/file')).status, 403)
  const url = await accept(row)
  await preflight(url, 'GET')
  for (const suffix of ['&id=' + row.id, '&path=x', '&ticket=x']) assert.equal((await call(url + suffix)).status, 403)
  assert.equal((await call(url, { token: 'wrong' })).status, 401)
  assert.equal((await call(url, { headers: { 'x-original-url': '/fs/list' } })).status, 403)
  const before = ledger.view(id).fileRemainingBytes
  const ok = await call(url, { headers: { origin } })
  assert.equal(ok.status, 200)
  assert.equal(ok.headers['access-control-allow-origin'], origin)
  assert.equal(ok.body.length, 10_000_000)
  assert.equal(crypto.createHash('sha256').update(ok.body).digest('hex'), row.sha256)
  assert.ok(before - ledger.view(id).fileRemainingBytes >= ok.body.length)
  assert.equal((await api({ action: 'receipt', id: row.id, phase: 'complete' })).status, 200)
  const spent = await call(url, { headers: { origin } })
  assert.equal(spent.status, 403)
  assert.equal(spent.headers['access-control-allow-origin'], origin)
  assert.equal(JSON.parse(spent.body).error, 'download-not-authorized')
  const over = await send(10_000_001), large = await accept(over)
  const denied = await call(large, { headers: { origin, range: 'bytes=10000000-' } })
  assert.equal(denied.status, 413)
  assert.equal(denied.headers['access-control-allow-origin'], origin)
  assert.equal(JSON.parse(denied.body).limit, 10_000_000)
  assert.equal((await call(large)).status, 413)
  const small = await accept(await send(42))
  assert.equal(ledger.consume(id, ledger.view(id).fileRemainingBytes), true)
  const exhausted = await call(small, { headers: { origin } })
  assert.equal(exhausted.status, 429)
  assert.equal(exhausted.headers['access-control-allow-origin'], origin)
  assert.equal(JSON.parse(exhausted.body).error, 'FILE_QUOTA_EXCEEDED')
  assert.equal(ledger.view(id).remainingBytes, 1_000_000_000)
  assert.equal((await api()).status, 200)
  assert.equal((await call('/health')).status, 200)
  f.registry.change(state => {
    const grant = state.grants.find(g => g.id === id)
    grant.sponsorPeriods = [{ startsAt: grant.periodStartsAt, expiresAt: grant.expiresAt, anchorDay: 23, packIds: ['order:0:0'] }]
  })
  const pack = await call(large)
  assert.equal(pack.status, 200)
  assert.equal(pack.body.length, 10_000_001)
})

for (const encrypted of [false, true]) test(`bounded file downloads over ${encrypted ? 'end-to-end encryption' : 'direct HTTPS'}`, async t => {
  const f = await fixture(t, 1, { legacyLimits: true, e2ee: encrypted, basicHost: 'alpha' })
  const [host] = f.hosts
  await until(() => host.usage?.remainingBytes > 0)
  const open = (route, options = {}) => encrypted
    ? connectRelay(paired(f, host), { ca: cert, lookup: localLookup }).then(socket => inner(socket, host, route, options))
    : request(f.port, host.domain, route, { token: host.token, ...options })

  const download = '/fs/file?download=1&path='
  const cors = { origin: 'https://localhost' }
  const range = { headers: { ...cors, range: 'bytes=2-' } }
  const small = await open(download + 'ok', { headers: cors })
  assert.equal(small.status, 200)
  assert.equal(small.headers['access-control-allow-origin'], cors.origin)
  assert.equal(small.headers['content-disposition'], 'attachment')
  assert.equal(small.headers['x-content-type-options'], 'nosniff')
  assert.equal(String(small.body), 'abcd')
  const resumed = await open(download + 'ok', range)
  assert.equal(resumed.status, 206)
  assert.equal(resumed.headers['content-range'], 'bytes 2-3/4')
  assert.equal(String(resumed.body), 'cd')
  assert.equal((await open(download + 'ok', { method:'HEAD' })).headers['content-length'], '4')
  const huge = await open(download + 'huge', range)
  assert.equal(huge.status, 413)
  assert.equal(huge.headers['access-control-allow-origin'], cors.origin)
  assert.equal(JSON.parse(huge.body).error, 'BASIC_DOWNLOAD_TOO_LARGE')
  assert.equal((await open(download + 'huge')).status, 413)
  assert.equal((await open(download + 'ok&path=huge')).status, 403)
  assert.equal((await open(download + 'ok&download=1')).status, 403)
  assert.equal((await open(download + 'ok', {token:'invalid'})).status, 401)
  const preflight = await open(download + 'ok', {method:'OPTIONS', headers:{...cors, 'access-control-request-method':'GET'}})
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers['access-control-allow-origin'], cors.origin)
})

for (const encrypted of [false, true]) test(`basic chat uploads and full pack transfers over ${encrypted ? 'end-to-end encryption' : 'direct HTTPS'}`, async t => {
  const f = await fixture(t, 1, { legacyLimits: true, e2ee: encrypted, basicHost: 'alpha' })
  const [host] = f.hosts
  const id = host.issued.grant.id
  const open = (route, options = {}) => encrypted
    ? connectRelay(paired(f, host), { ca: cert, lookup: localLookup }).then(socket => inner(socket, host, route, options))
    : request(f.port, host.domain, route, { token: host.token, ...options })

  assert.equal((await open('/fs/file?path=report.txt')).status, 403)
  assert.equal((await open('/fs/list?path=docs')).status, 200)
  const chatUpload = size => '/fs/upload?' + new URLSearchParams({ chatSessionId: 'fixture', fileName: 'report.txt', uploadId: 'f'.repeat(32), size, offset: 0 })
  const data = 'conversation file'
  const uploadOptions = { method: 'POST', data, headers: { 'content-type': 'application/octet-stream', 'content-length': String(Buffer.byteLength(data)) } }
  await until(() => host.usage?.remainingBytes > 0)
  const denied = await open(chatUpload(5_000_001), uploadOptions)
  assert.equal(denied.status, 413)
  assert.equal(JSON.parse(denied.body).error, 'BASIC_CHAT_UPLOAD_TOO_LARGE')
  assert.equal((await open(chatUpload(5_000_000) + '&size=1', uploadOptions)).status, 403)
  assert.equal((await open(chatUpload(1), uploadOptions)).status, 403)
  assert.equal((await open(chatUpload(5_000_000) + '&path=docs', uploadOptions)).status, 403)
  assert.equal((await open('/api/session/uploadFileBinary', uploadOptions)).status, 403)
  assert.equal((await open(chatUpload(5_000_000), { ...uploadOptions, token: 'invalid' })).status, 401)
  const preflight = { method: 'OPTIONS', headers: { origin: 'https://localhost', 'access-control-request-method': 'POST' } }
  assert.equal((await open(chatUpload(5_000_000), preflight)).status, 200)
  const basicChat = await open(chatUpload(5_000_000), uploadOptions)
  assert.equal(basicChat.status, 200)
  assert.equal(JSON.parse(basicChat.body).bytes, Buffer.byteLength(data))
  assert.ok(f.broker.monthlyQuota.view(id).usedBytes >= Buffer.byteLength(data))
  const target = 'path=docs&name=report.txt&session=fixture-upload'
  assert.equal((await open('/fs/upload-probe?' + target)).status, 200)
  assert.equal((await open('/fs/upload-control?' + target + '&action=cancel', { method: 'POST' })).status, 200)
  const workspaceUpload = size => '/fs/upload?' + target + '&offset=0&size=' + size
  assert.equal((await open(workspaceUpload(5_000_000), uploadOptions)).status, 200)
  assert.equal((await open(workspaceUpload(10_000_000), uploadOptions)).status, 200)
  assert.equal((await open(workspaceUpload(10_000_001), uploadOptions)).status, 413)
  assert.equal((await open(workspaceUpload(1), uploadOptions)).status, 403, 'body cannot exceed the declared remaining size')
  assert.equal((await open('/fs/upload?' + target, uploadOptions)).status, 403, 'no raw upload with an unspecified total')
  assert.equal((await open('/fs/mkdir?path=docs&name=new', { method: 'POST' })).status, 403)
  f.registry.change(state => {
    const grant = state.grants.find(item => item.id === id)
    grant.sponsorPeriods = [{ startsAt: grant.periodStartsAt, expiresAt: grant.expiresAt, anchorDay: 23, packIds: ['order:0:0'] }]
  })
  await until(() => host.usage?.fileTransfer)
  assert.equal(host.usage.limitBytes, 10e9)
  assert.equal((await open('/fs/file?path=report.txt', { token: 'wrong-token' })).status, 401)
  assert.equal((await open('/fs/file?path=report.txt')).status, 200)
  const uploaded = await open('/fs/upload?path=docs', { method: 'POST', data: 'test-content' })
  assert.equal(uploaded.status, 200)
  assert.equal(JSON.parse(uploaded.body).bytes, 12)
  const chatFile = await open(chatUpload(5_000_001), uploadOptions)
  assert.equal(chatFile.status, 200)
  assert.equal(JSON.parse(chatFile.body).bytes, Buffer.byteLength(uploadOptions.data))
  const monthly = f.broker.monthlyQuota
  const view = monthly.view(id)
  assert.equal(monthly.consume(id, view.remainingBytes), true)
  if (encrypted) {
    // Pack fallback must also cover the encrypted tunnel, not just direct HTTPS.
    assert.equal((await open('/health')).status, 200)
    await until(() => host.usage?.exhausted)
    assert.equal((await open(chatUpload(5_000_000), uploadOptions)).status, 403)
  } else {
    const before = monthly.view(id).fallbackUsedBytes
    assert.equal((await open(chatUpload(5_000_000), uploadOptions)).status, 429)
    assert.equal(monthly.view(id).fallbackUsedBytes, before)
    assert.equal((await open('/fs/file?path=report.txt')).status, 403)
    assert.equal((await open('/health')).status, 200)
  }
  assert.ok(monthly.view(id).fallbackUsedBytes > 0)
})

for (const encrypted of [false, true]) test('basic reserve protects interactive traffic over ' + (encrypted ? 'E2EE' : 'HTTPS'), async t => {
  const f = await fixture(t, 1, { legacyLimits: true, basicHost: 'alpha', e2ee: encrypted, fileLane: true, quotaOptions: { limit: 500_000 } })
  const [host] = f.hosts, id = host.issued.grant.id
  const quota = f.broker.monthlyQuota
  const open = async (route, options = {}, fileTraffic = false) => encrypted
    ? inner(await connectRelay(paired(f, host), { ca: cert, lookup: localLookup, fileTraffic }), host, route, options)
    : request(f.port, host.domain, route, { token: host.token, ...options })
  const upload = '/fs/upload?path=docs&name=reserve.txt&session=fixture&offset=0&size=1'
  const options = { method: 'POST', data: 'x', headers: { origin: 'https://localhost', 'content-length': '1', 'content-type': 'application/octet-stream' } }
  const fresh = quota.view(id)
  assert.equal(fresh.basicReserveBytes, 100_000)
  assert.ok(fresh.fileRemainingBytes <= 400_000)
  if (encrypted) {
    await until(() => host.usage?.basicReserveBytes === 100_000)
    assert.equal((await open(upload, options)).status, 403)
  }
  assert.equal((await open(upload, options, true)).status, 200)
  const download = '/fs/file?download=1&path=ok'
  if (encrypted) assert.equal((await open(download)).status, 403)
  assert.equal((await open(download, {}, true)).status, 200)
  const share = quota.view(id).fileRemainingBytes
  assert.equal(quota.consume(id, share), true, 'ordinary requests may spend the entire shared portion')
  if (encrypted) {
    await assert.rejects(open(download, {}, true), { code: 'FILE_QUOTA_EXCEEDED', status: 429 })
    await assert.rejects(open(upload, options, true), { code: 'FILE_QUOTA_EXCEEDED', status: 429 })
  } else {
    assert.equal((await open(download)).status, 429)
    const denied = await open(upload, options)
    assert.equal(denied.status, 429)
    assert.equal(JSON.parse(denied.body).error, 'FILE_QUOTA_EXCEEDED')
    assert.equal(denied.headers['access-control-allow-origin'], 'https://localhost')
  }
  assert.equal(quota.view(id).remainingBytes, 100_000)
  assert.equal((await open('/health')).status, 200)
  assert.equal((await open('/fs/list')).status, 200)
  assert.ok(quota.view(id).remainingBytes > 0)
})

test('offline E2EE host answers with a retryable HOST_OFFLINE', async t => {
  const f = await fixture(t, 1, { e2ee: true, basicE2ee: true }), [a] = f.hosts
  a.client.stop()
  await until(() => !f.broker.stats().find(row => row.grantId === a.issued.grant.id).online)
  await assert.rejects(connectRelay(paired(f, a), { ca: cert, lookup: localLookup }), error =>
    error.code === 'HOST_OFFLINE' && error.status === 503 && error.retryAfterMs === 1000)
})

test('E2EE upgrade attempts are rate limited per tenant', async t => {
  const f = await fixture(t, 1, { e2ee: true, basicE2ee: true, tenantUpgradeRate: 1, tenantUpgradeBurst: 1 }), [a] = f.hosts
  const open = () => connectRelay(paired(f, a), { ca: cert, lookup: localLookup })
  const first = await open(); first.destroy()
  await assert.rejects(open(), error => error.status === 429 && error.code === 'HOST_BUSY' && error.retryAfterMs === 1000)
})

test('relay optional encryption: explicit HTTPS-only choice keeps policy and quota, while default still encrypts', async t => {
  const f = await fixture(t, 1, { e2ee: true, basicE2ee: true, allowPlain: true }), [a] = f.hosts, traces = []
  f.broker.front.on('upgrade', (req, socket) => { if (req.url === '/relay/v1/plain') socket.on('data', chunk => traces.push(Buffer.from(chunk))) })
  const options = { ca: cert, lookup: localLookup }, pairedHost = paired(f,a)
  await assert.rejects(connectRelay(pairedHost, { ...options, mode:'legacy' }), { code:'RELAY_DISCLOSURE_ACK_REQUIRED' })
  const encrypted = await connectRelay(pairedHost, options)
  assert.equal(encrypted.getPeerCertificate().fingerprint256, new crypto.X509Certificate(a.identity.certificate).fingerprint256)
  const active = await inner(encrypted,a,'/api/events.mux',{upgrade:true}); active.socket.resume(); t.after(()=>active.socket.destroy())
  const legacy = () => connectRelay(pairedHost,{...options,mode:'legacy',acknowledgeDisclosure:true})
  assert.equal((await inner(await legacy(),a,'/api/test',{data:JSON.stringify({text:'visible-to-relay-after-warning'})})).status,200)
  assert.equal((await inner(await legacy(),a,'/private',{token:'wrong-token'})).status,401)
  assert.equal((await inner(await legacy(),a,'/fs/download')).status,403)
  const wire = Buffer.concat(traces)
  assert.equal(wire.includes(Buffer.from(a.token)),true); assert.equal(wire.includes(Buffer.from('visible-to-relay-after-warning')),true)
  assert.equal(active.socket.destroyed,false)
  assert.ok(f.broker.monthlyQuota.view(a.issued.grant.id).usedBytes>0)
  const again = await connectRelay(pairedHost,options)
  assert.equal(again.getPeerCertificate().fingerprint256,new crypto.X509Certificate(a.identity.certificate).fingerprint256);again.destroy()
})

test('relay optional encryption: a host without explicit plain capability refuses HTTPS-only route',async t=>{
  const f=await fixture(t,1,{e2ee:true,basicE2ee:true}),[a]=f.hosts
  await assert.rejects(connectRelay(paired(f,a),{ca:cert,lookup:localLookup,mode:'legacy',acknowledgeDisclosure:true}),{status:403})
})

nodeTest('relay E2EE: Android system SSLEngine interoperates with the actual broker and host', { timeout: 60000 }, async t => {
  if (spawnSync('javac', ['-version'], { windowsHide: true }).status !== 0) return t.skip('JDK unavailable')
  const stack = await createRealisticStack({ token: 'isolated-alpha-test-token' })
  t.after(() => stack.stop())
  const f = await fixture(t, 1, { e2ee: true, basicE2ee: true, allowPlain: true, devices:true, operationsBase: stack.base }), [a] = f.hosts
  // Test-only DNS fixture: connect to localhost while exercising production route selection.
  f.registry.change(state => { state.grants[0].domain = 'localhost' })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-e2ee-java-'))
  f.cleanupTasks.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  const source = path.join(dir, 'E2eeClient.java')
  fs.writeFileSync(source, `package com.dshremote.app;
import java.io.*;import java.net.*;import java.util.*;import java.security.*;import java.security.cert.*;import javax.net.ssl.*;
public class E2eeClient {
 static HttpURLConnection request(String url, String method) throws Exception {
  HttpURLConnection conn=(HttpURLConnection)new URL(url).openConnection();
  conn.setRequestMethod(method);conn.setConnectTimeout(5000);conn.setReadTimeout(5000);
  conn.setRequestProperty("Origin","https://localhost");
  return conn;
 }
 public static void main(String[] args) throws Exception {
  Properties p = new Properties();try(InputStream in=new FileInputStream(args[0])){p.load(in);}
  KeyStore ks=KeyStore.getInstance(KeyStore.getDefaultType());ks.load(null);
  ks.setCertificateEntry("fixture",CertificateFactory.getInstance("X.509").generateCertificate(new ByteArrayInputStream(Base64.getDecoder().decode(p.getProperty("ca")))));
  TrustManagerFactory tf=TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());tf.init(ks);
  SSLContext ctx=SSLContext.getInstance("TLS");ctx.init(null,tf.getTrustManagers(),new SecureRandom());SSLContext.setDefault(ctx);
  String mode=args.length>1?args[1]:"",pin=p.getProperty("wrong-host".equals(mode)?"otherpin":"pin");if("bad-pin".equals(mode))pin="0".repeat(64);
  byte[] pairedCert=Base64.getDecoder().decode(p.getProperty("wrong-host".equals(mode)?"othercert":"cert"));
  try(E2eeTls.Channel c=E2eeTls.connect(new URI(p.getProperty("url")),p.getProperty("route"),pairedCert,pin,ctx.getSocketFactory())){
   byte[] request=("GET /private HTTP/1.1\\r\\nHost: localhost\\r\\nAuthorization: Bearer "+p.getProperty("token")+"\\r\\nX-DSH-Relay-Device: "+p.getProperty("device")+"\\r\\nConnection: close\\r\\n\\r\\n").getBytes("UTF-8");c.write(request,0,request.length);
   ByteArrayOutputStream body=new ByteArrayOutputStream();byte[] data=new byte[4096];int n;while((n=c.read(data))>=0)body.write(data,0,n);
   if(!body.toString("UTF-8").contains("paired")&&!body.toString("UTF-8").contains("alpha"))throw new Exception("response missing");
   if(args.length>1)throw new Exception("bad pin accepted");System.out.println("E2EE_NATIVE_OK");
   try(E2eeProxy proxy=new E2eeProxy(new URI(p.getProperty("url")),p.getProperty("route"),Base64.getDecoder().decode(p.getProperty("cert")),pin,true,p.getProperty("device"),Long.parseLong(p.getProperty("expiry")))){
    HttpURLConnection conn=(HttpURLConnection)new URL(proxy.base()+"/private").openConnection();conn.setRequestProperty("Authorization","Bearer "+p.getProperty("token"));
    if(conn.getResponseCode()!=200)throw new Exception("proxy response rejected");try(InputStream bodyStream=conn.getInputStream()){if(!new String(bodyStream.readAllBytes(),"UTF-8").contains("alpha"))throw new Exception("proxy body missing");}conn.disconnect();
    String operation=proxy.base()+"/api/operations?id=android-e2ee-prompt-test";
    HttpURLConnection preflight=request(operation,"OPTIONS");
    preflight.setRequestProperty("Access-Control-Request-Method","POST");
    preflight.setRequestProperty("Access-Control-Request-Headers","authorization,content-type");
    if(preflight.getResponseCode()!=204 || preflight.getHeaderField("Content-Length")!=null
        || !"https://localhost".equals(preflight.getHeaderField("Access-Control-Allow-Origin")))throw new Exception("operation preflight rejected");
    preflight.disconnect();
    HttpURLConnection post=request(operation,"POST");
    post.setRequestProperty("Authorization","Bearer "+p.getProperty("token"));
    post.setRequestProperty("Content-Type","application/json");post.setDoOutput(true);
    byte[] payload="{\\"method\\":\\"session.prompt\\",\\"payload\\":{\\"sessionId\\":\\"session-1\\",\\"mode\\":\\"queue\\",\\"content\\":[{\\"type\\":\\"text\\",\\"text\\":\\"好\\"}]}}".getBytes("UTF-8");
    post.setFixedLengthStreamingMode(payload.length);
    try(OutputStream out=post.getOutputStream()){out.write(payload);}
    if(post.getResponseCode()!=202)throw new Exception("operation receipt missing");
    post.getInputStream().close();post.disconnect();
    URL wrong=new URL(proxy.base());HttpURLConnection denied=(HttpURLConnection)new URL("http://127.0.0.1:"+wrong.getPort()+"/private").openConnection();if(denied.getResponseCode()!=503)throw new Exception("missing capability accepted");denied.disconnect();System.out.println("E2EE_LOOPBACK_OK");
   }
   try(E2eeProxy plain=new E2eeProxy(new URI(p.getProperty("url")),p.getProperty("route"),pairedCert,pin,false,p.getProperty("device"),Long.parseLong(p.getProperty("expiry")))){
    HttpURLConnection conn=(HttpURLConnection)new URL(plain.base()+"/private").openConnection();conn.setRequestProperty("Authorization","Bearer "+p.getProperty("token"));if(conn.getResponseCode()!=200)throw new Exception("HTTPS-only connection failed");conn.disconnect();System.out.println("HTTPS_ONLY_OK");
   }
  }catch(Exception error){if("bad-pin".equals(mode)&&"E2EE_PIN_MISMATCH".equals(error.getMessage())){System.out.println("E2EE_BAD_PIN_REJECTED");return;}if("wrong-host".equals(mode)&&String.valueOf(error.getMessage()).contains("E2EE_PEER_REJECTED")){System.out.println("E2EE_WRONG_HOST_REJECTED");return;}throw error;}
 }
}`)
  const compile = spawnSync('javac', ['-encoding', 'UTF-8', '-d', dir, ...['E2eeTls.java','E2eeProxy.java','E2eeHttpDiagnostics.java'].map(name => path.join(__dirname, '../android/app/src/main/java/com/dshremote/app', name)), source], { encoding: 'utf8', windowsHide: true })
  assert.equal(compile.status, 0, compile.stderr)
  const properties = path.join(dir, 'fixture.properties')
  const other = generateIdentity()
  fs.writeFileSync(properties, [
    'url=https://localhost:' + f.port + '/relay/v1/e2ee', 'route=' + a.devicePair.routeToken,
    'device='+a.devicePair.deviceId+'.'+a.devicePair.deviceSecret,'expiry='+a.devicePair.expiresAt,
    'pin=' + createPairing(a.identity.certificate, HOSTNAME).fingerprint,
    'cert=' + new crypto.X509Certificate(a.identity.certificate).raw.toString('base64'),
    'ca=' + new crypto.X509Certificate(cert).raw.toString('base64'), 'token=' + a.token,
    'otherpin=' + createPairing(other.certificate, HOSTNAME).fingerprint,
    'othercert=' + new crypto.X509Certificate(other.certificate).raw.toString('base64'),
  ].join('\n'))
  async function run(extra = []) {
    const child = spawn('java', ['-Dsun.net.http.allowRestrictedHeaders=true', '-cp', dir, 'com.dshremote.app.E2eeClient', properties, ...extra], { windowsHide: true })
    f.cleanupTasks.push(() => { if (child.exitCode === null) child.kill() })
    let out = '', err = ''; child.stdout.on('data', data => out += data); child.stderr.on('data', data => err += data)
    const [code] = await once(child, 'exit'); assert.equal(code, 0, err); return out
  }
  assert.match(await run(), /HTTPS_ONLY_OK/)
  assert.deepEqual(stack.records.prompts, [{
    sessionId: 'session-1', mode: 'queue', content: [{ type: 'text', text: '好' }], requestId: 'android-e2ee-prompt-test',
  }])
  const count = a.received.length
  assert.match(await run(['bad-pin']), /E2EE_BAD_PIN_REJECTED/)
  assert.match(await run(['wrong-host']), /E2EE_WRONG_HOST_REJECTED/)
  assert.equal(a.received.length, count)
})

test('relay registry: hashed invitations, idempotent binding, no host/key reassignment', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-relay-registry-'))
  try {
    const file = path.join(root, 'state.json')
    const registry = Registry.init(file, { origin: 'https://control.relay.test', baseDomain: 'relay.test', tunnelHost: 'tunnel.relay.test', tunnelPort: 17443 })
    const issued = registry.issue({ expiresAt: Date.now() + 60000, domain: 'one.relay.test' })
    assert.ok(!fs.readFileSync(file, 'utf8').includes(issued.code))
    const pair = keys()
    assert.deepEqual(registry.enroll(issued.code, pair.publicKey), registry.enroll(issued.code, pair.publicKey))
    assert.throws(() => registry.enroll(issued.code, keys().publicKey), /HOST_ALREADY_BOUND/)
    assert.throws(() => registry.issue({ expiresAt: Date.now() + 60000, domain: 'one.relay.test' }), /DOMAIN_ALREADY_ASSIGNED/)
    assert.throws(() => registry.issue({ expiresAt: Date.now() + 60000, domain: 'evil.test' }), /INVALID_TENANT_DOMAIN/)
    assert.throws(() => registry.issue({ expiresAt: Date.now() - 1 }), /INVALID_EXPIRY/)
    fs.writeFileSync(file + '.lock', '')
    assert.throws(() => registry.enroll(issued.code, pair.publicKey), /REGISTRY_BUSY/)
    fs.unlinkSync(file + '.lock')
    registry.revoke(issued.grant.id)
    assert.throws(() => registry.enroll(issued.code, pair.publicKey), /INVALID_AUTHORIZATION/)
    assert.equal(registry.list()[0].state, 'revoked')
    assert.ok(!JSON.stringify(registry.list()).includes('codeHash'))
    assert.ok(!JSON.stringify(registry.list()).includes('BEGIN PUBLIC'))
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('relay HTTP: real two-host isolation, original gateway auth, upload integrity and unknown hosts', async t => {
  const f = await fixture(t); const [a, b] = f.hosts
  for (const host of [a, b]) {
    const good = await request(f.port, host.domain, '/private', { token: host.token })
    assert.equal(good.status, 200); assert.equal(JSON.parse(good.body).owner, host.name)
    assert.equal((await request(f.port, host.domain, '/private', { token: host === a ? b.token : a.token })).status, 401)
    assert.equal((await request(f.port, host.domain, '/private')).status, 401)
  }
  assert.equal((await request(f.port, 'unknown.relay.test', '/private', { token: a.token })).status, 404)
  const payload = crypto.randomBytes(1024 * 1024)
  const uploaded = await request(f.port, a.domain, '/upload', { method: 'PUT', token: a.token, data: payload, headers: { 'content-length': payload.length } })
  assert.equal(uploaded.status, 200)
  assert.equal(JSON.parse(uploaded.body).hash, crypto.createHash('sha256').update(payload).digest('hex'))
  assert.equal(JSON.parse(uploaded.body).bytes, payload.length)
  assert.ok(f.broker.stats().find(s => s.grantId === a.issued.grant.id).upstreamBytes >= payload.length)
})

test('sponsor broker blocks file transfers while allowing chat images and normal RPC; monthly quota survives midnight', async t => {
  let now = Date.now()
  const alerts = []
  const f = await fixture(t, 2, { legacyLimits: true, basicHost: 'alpha', quotaOptions: { now: () => now, limit: 4096, block: 128 },
    trafficAlerts: { report: alert => alerts.push(alert) } }), [a, b] = f.hosts
  await assert.rejects(websocket(f.port, a, '/fs/upload'), /403/)
  const ws = await websocket(f.port, a, '/api/events.mux')
  ws.socket.destroy()
  for (const route of ['/fs/upload', '/fs/file?path=a.txt', '/remote/api/session-file', '/api/file-inbox', '/api/session.export']) {
    const result = await request(f.port, a.domain, route, { token: a.token })
    assert.equal(result.status, 403, route)
    assert.equal(JSON.parse(result.body).error, 'FILE_TRANSFER_NOT_ALLOWED')
  }
  const image = await request(f.port, a.domain, '/fs/file?path=image.png', { token: a.token })
  assert.equal(image.status, 200); assert.equal(image.headers['content-type'], 'image/png')
  assert.equal((await request(f.port, a.domain, '/fs/file?path=fake.png', { token: a.token })).status, 403)
  for (const [id, status] of [['chat-image', 200], ['not-image', 403]]) {
    const result = await request(f.port, a.domain, '/api/session.attachment', { token: a.token, method: 'POST', data: JSON.stringify({ type: 'client-request', method: 'session.attachment', payload: { attachmentId: id } }) })
    assert.equal(result.status, status)
    if (status === 403) assert.ok(!result.body.toString().includes(Buffer.from('private file').toString('base64')))
  }
  assert.equal((await request(f.port, a.domain, '/api/session.prompt', { token: a.token, method: 'POST', data: JSON.stringify({ type: 'client-request', method: 'session.prompt', payload: {} }) })).status, 200)
  assert.equal((await request(f.port, a.domain, '/api/session.prompt', { token: a.token, method: 'POST', data: JSON.stringify({ type: 'client-request', method: 'session.attachment', payload: {} }) })).status, 403)
  await request(f.port, a.domain, '/api/session.prompt', { method: 'POST', token: a.token,
    data: JSON.stringify({ type: 'client-request', method: 'session.prompt', payload: { text: 'x'.repeat(8192) } }) }).catch(() => {})
  assert.equal((await request(f.port, a.domain, '/health', { token: a.token })).status, 429)
  now += 86400000
  const blocked = await request(f.port, a.domain, '/health', { token: a.token })
  assert.equal(blocked.status, 429); assert.equal(JSON.parse(blocked.body).error, 'MONTHLY_QUOTA_EXCEEDED')
  assert.equal(JSON.parse(blocked.body).monthly.period, 'month')
  assert.equal(alerts.filter(alert => alert.code === 'MONTHLY_QUOTA_EXCEEDED').length, 1)
  assert.equal((await request(f.port, b.domain, '/private', { token: b.token })).status, 200)
})

for (const transport of ['broker', 'E2EE', 'HTTPS-only']) test('basic queue, permission and extension routes preserve gateway authentication over ' + transport, async t => {
  const plain = transport === 'HTTPS-only'
  // The fixture uses a fresh tunnel for each of 31 requests, unlike a pooled client.
  const f = await fixture(t, 1, transport === 'broker' ? { basicHost: 'alpha' } : { e2ee: true, basicE2ee: true, allowPlain: plain, tenantUpgradeBurst: 32 })
  const [a] = f.hosts
  const connect = { ca: cert, lookup: localLookup, ...(plain ? { mode: 'legacy', acknowledgeDisclosure: true } : {}) }
  const send = async (route, options) => transport === 'broker'
    ? request(f.port, a.domain, route, { token: a.token, ...options })
    : inner(await connectRelay(paired(f, a), connect), a, route, options)
  const origin = 'https://localhost'
  const data = JSON.stringify({ type: 'client-request', method: 'session.queueState', payload: { sessionId: 'isolated' } })
  const ext = '/remote/api/extensions/'
  const routes = [['/api/host-state-access', 'GET'], ['/api/session.queueState', 'POST'],
    ...['list','manifest','status','events','resource'].map(name => [ext + name + '?id=test','GET']),
    ...['render','action','close'].map(name => [ext + name,'POST'])]
  for (const [route, method] of routes) {
    const pre = await send(route, { method: 'OPTIONS', token: '', headers: { origin,
      'access-control-request-method': method, 'access-control-request-headers': 'authorization,content-type' } })
    assert.equal(pre.status, 204)
    assert.equal(pre.headers['access-control-allow-origin'], origin)
    assert.match(pre.headers['access-control-allow-headers'], /authorization/)
    const options = { method, headers: { origin, 'content-type': 'application/json' }, data: method === 'GET' ? undefined : data }
    const ok = await send(route, options)
    assert.equal(ok.status, 200)
    assert.equal(ok.headers['access-control-allow-origin'], origin)
    assert.equal(JSON.parse(ok.body).path, route)
    const denied = await send(route, { ...options, token: 'wrong' })
    assert.equal(denied.status, 401)
    assert.equal(denied.headers['access-control-allow-origin'], origin)
    assert.equal(denied.body.toString(), 'unauthorized')
  }
  const wrong = await send('/api/session.queueState', { method: 'POST', data: data.replace('queueState', 'delete') })
  assert.equal(wrong.status, 403)
  assert.equal(JSON.parse(wrong.body).error, 'RPC_ROUTE_MISMATCH')
  if (transport === 'broker') {
    assert.equal((await send('/api/host-state-access', { method: 'POST', data: '{}' })).status, 403)
    assert.equal((await send('/api/session.queueState', { method: 'GET' })).status, 403)
    for (const route of ['action','close','list/','unknown']) assert.equal((await send(ext + route, {})).status, 403)
    assert.equal((await send(ext + 'list', { method:'POST', data:'{}' })).status, 403)
    assert.equal((await send(ext + 'action', { method:'OPTIONS', headers:{ 'access-control-request-method':'GET' } })).status, 403)
    for (const path of ['/extension-grants.js','/extension-grants.css','/remote-extensions.js','/remote-extensions.css','/host-queue.js', '/host-state.css']) assert.equal((await send(path, {})).status, 200)
  }
})

for (const transport of ['broker', 'E2EE', 'HTTPS-only']) test('basic image CORS survives validation over ' + transport, async t => {
  const plain = transport === 'HTTPS-only'
  const f = await fixture(t, 1, transport === 'broker' ? { legacyLimits: true, basicHost: 'alpha' } : { legacyLimits: true, e2ee: true, basicE2ee: true, allowPlain: plain })
  const [a] = f.hosts
  const connect = { ca: cert, lookup: localLookup, ...(plain ? { mode: 'legacy', acknowledgeDisclosure: true } : {}) }
  const send = async (route, options) => transport === 'broker'
    ? request(f.port, a.domain, route, { token: a.token, ...options })
    : inner(await connectRelay(paired(f, a), connect), a, route, options)
  const path = '/fs/file?path=image.png'
  const attachment = '/api/session.attachment'
  const data = JSON.stringify({ type: 'client-request', method: 'session.attachment', payload: { attachmentId: 'chat-image' } })
  for (const origin of ['http://localhost', 'https://localhost', 'capacitor://localhost']) {
    for (const [route, method] of [[path, 'GET'], [attachment, 'POST']]) {
      const preflight = await send(route, { method: 'OPTIONS', headers: {
        origin, 'access-control-request-method': method, 'access-control-request-headers': 'authorization,content-type',
      } })
      assert.equal(preflight.status, 204, route)
      assert.equal(preflight.headers['access-control-allow-origin'], origin)
      const result = await send(route, { method, headers: { origin }, data: method === 'POST' ? data : undefined })
      assert.equal(result.status, 200)
      assert.equal(result.headers['access-control-allow-origin'], origin, route)
      assert.match(result.headers.vary, /Origin/i)
      assert.match(result.headers['access-control-expose-headers'], /etag/i)
      assert.equal(result.headers['set-cookie'], undefined)
      assert.ok(result.body.length)
    }
  }
  const origin = 'http://localhost'
  const head = await send(path, { method: 'HEAD', headers: { origin } })
  assert.equal(head.status, 200)
  assert.equal(head.headers['access-control-allow-origin'], origin)
  assert.equal(head.body.length, 0)
  const nonImage = await send(attachment, { method: 'POST', headers: { origin }, data: data.replace('chat-image', 'not-image') })
  assert.equal(nonImage.status, 403)
  assert.equal(nonImage.headers['access-control-allow-origin'], origin)
  assert.equal(JSON.parse(nonImage.body).error, 'FILE_TRANSFER_NOT_ALLOWED')
  for (const [url, status, headers] of [[path, 304, { 'if-none-match': '"cached"' }], ['/fs/file?path=fake.png', 403, {}]]) {
    const r = await send(url, { headers: { ...headers, origin } })
    assert.equal(r.status, status)
    assert.equal(r.headers['access-control-allow-origin'], origin)
    assert.equal(r.headers['set-cookie'], undefined)
    assert.ok(!r.body.toString().includes('this is a text file'))
  }
  const denied = await send(path, { headers: { origin: 'https://untrusted.invalid' } })
  assert.equal(denied.headers['access-control-allow-origin'], undefined)
  const range = await send(path, { method: 'OPTIONS', headers: {
    origin, 'access-control-request-method': 'GET', 'access-control-request-headers': 'range',
  } })
  assert.equal(range.status, 403)
})

function webResources(file) {
  const html = fs.readFileSync(path.join(__dirname, '../public', file), 'utf8')
  const base = new URL(file, 'https://web.invalid/')
  return [...new Set(Array.from(html.matchAll(/\b(?:src|href)=["']([^"']+)["']/g), m => new URL(m[1], base))
    .filter(url => url.origin === base.origin && /\.(?:js|css|svg|webmanifest|png|woff2?)$/.test(url.pathname))
    .map(url => url.pathname + url.search))]
}

test('WebUI burst loads every packaged page resource without consuming the interactive queue', async t => {
  const f = await fixture(t, 1, { basicHost: 'alpha' }), [a] = f.hosts
  const assets = [...new Set(['index.html', 'desktop/desktop.html', 'plugin.html', 'admin.html'].flatMap(webResources))]
  assert.ok(assets.length >= 90)
  const results = await Promise.all(assets.map(url => request(f.port, a.domain, url, { token: a.token, agent: false })))
  const failed = results.flatMap(({ status }, i) => status === 200 ? [] : [[assets[i].split('?')[0], status]])
  const counts = results.reduce((c, r) => { c[r.status] = (c[r.status] || 0) + 1; return c }, {})
  t.diagnostic(JSON.stringify(counts))
  assert.deepEqual(failed, [])
  assert.equal(new Set(a.received).size, assets.length)
  const get = (url, method = 'GET') => request(f.port, a.domain, url, { token: a.token, method })
  assert.equal((await get('/remote/session-cache.js?version=1', 'HEAD')).status, 200)
  for (const url of ['/desktop/unknown.js', '/remote/new.js', '/secret.css', '/api/report.js', '/remote/../app.js']) {
    assert.equal((await get(url)).status, 403, url)
  }
  assert.equal((await get('/host-schedule.js', 'POST')).status, 403)
})

for (const encrypted of [false, true]) test('basic relay serves the shipped page authoring kit over ' + (encrypted ? 'E2EE' : 'HTTPS'), async t => {
  const f = await fixture(t, 1, { basicHost: 'alpha', e2ee: encrypted, basicE2ee: encrypted })
  const [a] = f.hosts
  const kit = fs.readFileSync(path.join(__dirname, '../public/page-skill.json'))
  const forward = a.gateway.listeners('request')[0]
  a.gateway.removeListener('request', forward)
  a.gateway.on('request', (req, res) => {
    if (!['/page-skill.json', '/remote/page-skill.json'].includes(req.url.split('?')[0])) return forward(req, res)
    if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405); return res.end() }
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': kit.length })
    res.end(kit)
  })
  const send = async (url, method = 'GET') => encrypted
    ? inner(await connectRelay(paired(f, a), { ca: cert, lookup: localLookup }), a, url, { method })
    : request(f.port, a.domain, url, { method, token: a.token })
  for (const prefix of ['/', '/remote/']) {
    const url = prefix + 'page-skill.json?dsr-build=release'
    const result = await send(url)
    assert.equal(result.status, 200)
    assert.deepEqual(result.body, kit)
    assert.equal((await send(url, 'HEAD')).status, 200)
    // Only the cleartext HTTP broker applies the static path allowlist.
    // Encrypted requests reach the gateway, which must reject writes itself.
    assert.equal((await send(url, 'POST')).status, encrypted ? 405 : 403)
    if (!encrypted) assert.equal((await send(prefix + 'unknown-skill.json')).status, 403)
  }
})

test('WebUI saturation preserves chat and approval slots and reclaims cancelled requests', async t => {
  const f = await fixture(t, 1, { basicHost: 'alpha', assetWaitLimit: 2 }), [a] = f.hosts
  const stats = () => f.broker.stats()[0]
  const get = url => request(f.port, a.domain, url, { token: a.token, agent: false })
  const held = [], normal = a.gateway.listeners('request')[0]
  a.gateway.removeListener('request', normal)
  a.gateway.on('request', (req, res) => {
    if (req.url.startsWith('/app.js?hold')) held.push(res)
    else normal(req, res)
  })
  const active = []
  for (let i = 0; i < 8; i++) {
    active.push(get('/app.js?hold=' + i))
    await until(() => held.length === i + 1)
  }
  const cancelled = https.get({ host: '127.0.0.1', port: f.port, ca: cert, path: '/app.js?cancel',
    headers: { host: a.domain, authorization: 'Bearer ' + a.token } })
  cancelled.on('error', () => {})
  const waiting = get('/styles.css')
  await until(() => stats().assetWaiting === 2)
  const full = await get('/app.js?overflow')
  assert.equal(full.status, 503)
  assert.equal(full.headers['retry-after'], '1')
  cancelled.destroy()
  await until(() => stats().assetWaiting === 1)
  const replacement = get('/session-cache.js')
  await until(() => stats().assetWaiting === 2)
  for (const route of ['/api/session.prompt', '/api/respond']) {
    const data = JSON.stringify({ type: 'client-request', method: route.slice(5), payload: {} })
    const reply = await request(f.port, a.domain, route, { token: a.token, method: 'POST', data,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } })
    assert.equal(reply.status, 200)
  }
  assert.equal(stats().assetActive, 8)
  assert.deepEqual(a.received, ['/api/session.prompt', '/api/respond'])
  for (const res of held) res.end('ok')
  for (const res of await Promise.all([...active, waiting, replacement])) assert.equal(res.status, 200)
  await until(() => !stats().active && !stats().assetWaiting && !stats().assetActive)
  assert.ok(!a.received.includes('/app.js?cancel'))
})

test('WebUI waiters time out cleanly and yield the next work socket to interactive requests', async t => {
  const f = await fixture(t, 1, { basicHost: 'alpha', assetWaitMs: 1200 }), [a] = f.hosts
  const stats = () => f.broker.stats()[0]
  const get = url => request(f.port, a.domain, url, { token: a.token })
  await until(() => stats().pooled === 3)
  a.client.poolSize = 0
  for (let i = 0; i < 3; i++) assert.equal((await get('/health')).status, 200)
  assert.equal((await get('/app.js?timeout')).status, 503)
  assert.equal(stats().assetWaiting, 0)
  const asset = get('/styles.css')
  await until(() => stats().assetWaiting === 1)
  const interactive = get('/health?priority')
  await until(() => stats().waiting === 1)
  a.client.poolSize = 1
  a.client.refill(a.client.context)
  assert.equal((await interactive).status, 200)
  assert.equal((await asset).status, 200)
  assert.deepEqual(a.received.slice(3), ['/health?priority', '/styles.css'])
})

test('basic relay serves packaged KaTeX scripts, styles and fonts only on read routes', async t => {
  const f = await fixture(t, 1, { basicHost: 'alpha' }), [a] = f.hosts
  const get = (asset, method = 'GET') => request(f.port, a.domain, asset, { token: a.token, method })
  for (const asset of ['/vendor/katex/katex.min.js?v=1', '/remote/vendor/katex/katex.min.css',
    '/vendor/katex/fonts/KaTeX_Main-Regular.woff2', '/remote/vendor/katex/fonts/KaTeX_Size4-Regular.woff',
    '/vendor/katex/fonts/KaTeX_Math-Italic.ttf']) {
    assert.equal((await get(asset)).status, 200, asset)
  }
  for (const asset of ['/vendor/katex/other.js', '/vendor/katex/fonts/KaTeX_Main-Regular.js', '/vendor/katex/fonts/../private.ttf']) {
    assert.equal((await get(asset)).status, 403, asset)
  }
  assert.equal((await get('/vendor/katex/katex.min.js', 'POST')).status, 403)
})

test('basic relay forwards the image read preflight and still rejects non-image ones', async t => {
  const f = await fixture(t, 2, { legacyLimits: true, basicHost: 'alpha' }), [a] = f.hosts
  const preflight = route => request(f.port, a.domain, route, { method: 'OPTIONS', headers: {
    origin: 'https://localhost',
    'access-control-request-method': 'GET',
    'access-control-request-headers': 'authorization,x-dsh-remote-client',
  } })
  const allowed = await preflight('/fs/file?path=' + encodeURIComponent('C:\\shots\\screen.png'))
  assert.equal(allowed.status, 204)
  assert.equal(allowed.headers['access-control-allow-origin'], 'https://localhost')
  for (const route of [
    '/fs/file?path=' + encodeURIComponent('C:\\secret\\notes.txt'),
    '/fs/file?path=image.png&path=other.png',
    '/fs/preview?path=' + encodeURIComponent('C:\\shots\\screen.png'),
  ]) assert.equal((await preflight(route)).status, 403, route)
  // A preflight never authorizes the body: the GET still goes through the image guard.
  assert.equal((await request(f.port, a.domain, '/fs/file?path=image.png', { token: a.token })).status, 200)
  assert.equal((await request(f.port, a.domain, '/fs/file?path=fake.png', { token: a.token })).status, 403)
})

test('sponsor HTTP permits normal clients, validates operations, and blocks renamed file routes before forwarding', async t => {
  const f = await fixture(t, 1, { basicE2ee: true }), [host] = f.hosts
  const call = (url, options) => request(f.port, host.domain, url, { token: host.token, ...options })
  for (const path of ['/', '/remote/', '/admin.html', '/desktop/desktop.html', '/app.js?v=fixture',
    '/remote/remote-ui.js', '/vendor/gsap/gsap.min.js', '/skins/fixture/preview.html', '/update.json',
    '/remote/api/skills/read?id=fixture',
    '/api/events.poll?kind=mux&since=1&wait=25000', '/api/operations?id=fixture', '/relay', '/health']) {
    assert.equal((await call(path)).status, 200, path)
  }
  assert.equal((await call('/dsh-remote.apk', { method: 'HEAD' })).status, 200)
  assert.equal((await call('/handoff', { method: 'PUT', data: '{"sessionId":"fixture"}' })).status, 200)
  assert.equal((await call('/handoff', { method: 'DELETE' })).status, 200)
  assert.equal((await call('/api/events.poll', { method: 'OPTIONS' })).status, 200)
  assert.equal((await call('/api/ws-ticket', { method: 'POST' })).status, 200)
  for (const method of ['session.prompt', 'session.history']) {
    assert.equal((await call('/api/' + method, { method: 'POST',
      data: JSON.stringify({ type: 'client-request', method, payload: {} }) })).status, 200)
  }
  for (const method of ['session.prompt', 'session.continue']) {
    assert.equal((await call('/api/operations?id=fixture', { method: 'POST',
      data: JSON.stringify({ method, payload: { sessionId: 'fixture', ...(method === 'session.continue' ? { ending: 12 } : {}) } }) })).status, 200)
  }
  const before = host.received.length
  for (const [url, options] of [
    ['/streaming-backup', {}], ['/renamed.js', {}], ['/api/session.backup', { method: 'POST', data: '{}' }],
    ['/api/session.history', { method: 'PUT', data: '{}' }], ['/api//session.history', {}],
    ['/api/%73ession.history', { method: 'POST', data: '{}' }],
    ['/health', { headers: { 'x-original-url': '/fs/list' } }],
    ['/api/session.history', { method: 'POST', data: '{}', headers: { 'x-http-method-override': 'PUT' } }],
    ['/api/session.history', { method: 'POST', data: '{"method":"session.export","payload":{}}' }],
    ['/api/session.continue', { method: 'POST', data: '{"type":"client-request","method":"session.continue","payload":{}}' }],
    ['/api/operations?id=fixture', { method: 'POST', data: '{"method":"arbitrary.backup","payload":{}}' }],
  ]) assert.equal((await call(url, options)).status, 403, url)
  assert.equal(host.received.length, before)
})

test('sponsor HTTP bounds declared and chunked replies and accepts a following request', async t => {
  const f = await fixture(t, 1, { basicE2ee: true }), [host] = f.hosts
  const fallback = host.gateway.listeners('request')[0]
  host.gateway.removeListener('request', fallback)
  host.gateway.on('request', (req, res) => {
    const format = new URL(req.url, 'http://relay.test').searchParams.get('fixture')
    if (!format) return fallback(req, res)
    req.resume()
    if (format === 'length') {
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': 25 * 1024 * 1024 })
      return res.end('{}')
    }
    if (format === 'binary') {
      res.writeHead(200, { 'content-type': 'application/octet-stream' })
      return res.end(Buffer.alloc(1024))
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    const chunk = Buffer.alloc(1024 * 1024, 0x20)
    for (let i = 0; i < 25; i++) res.write(chunk)
    res.end('{}')
  })
  const call = fixture => request(f.port, host.domain, '/api/session.history?fixture=' + fixture,
    { token: host.token, method: 'POST', data: '{"type":"client-request","method":"session.history","payload":{}}' })
  for (const [name, error] of [['length', 'RELAY_RESPONSE_TOO_LARGE'], ['binary', 'RELAY_RESPONSE_TYPE_NOT_ALLOWED']]) {
    const result = await call(name)
    assert.equal(result.status, 502)
    assert.equal(JSON.parse(result.body).error, error)
  }
  await assert.rejects(call('chunked'), { code: 'ECONNRESET' })
  assert.equal((await request(f.port, host.domain, '/health', { token: host.token })).status, 200)
})

test('sponsor E2EE reports consecutive high-volume windows across connections without cutting traffic', async t => {
  const alerts = []
  let now = 1000
  const f = await fixture(t, 2, { e2ee: true, basicE2ee: true,
    trafficAlerts: { report: alert => alerts.push(alert), now: () => now, highBytes: 8192 } })
  const exchange = async (host, bytes) => {
    const channel = await connectRelay(paired(f, host), { ca: cert, lookup: localLookup })
    const response = await inner(channel, host, '/api/test', { data: JSON.stringify({ text: 'x'.repeat(bytes) }) })
    assert.equal(response.status, 200)
  }
  for (let minute = 0; minute < 4; minute++) {
    await exchange(f.hosts[0], 5000)
    await exchange(f.hosts[0], 5000)
    await exchange(f.hosts[1], 50)
    assert.equal(alerts.length, minute < 2 ? 0 : 1)
    now += 60_000
  }
  assert.equal(alerts[0].grantId, f.hosts[0].issued.grant.id)
  assert.equal(alerts[0].consecutiveWindows, 3)
  assert.deepEqual(Object.keys(alerts[0]).sort(),
    ['at', 'consecutiveWindows', 'currentWindowBytes', 'event', 'grantId', 'thresholdBytes', 'windowSeconds'])
})

test('relay authorization: concurrent activation binds exactly one key and hides cloud administration', async t => {
  const f = await fixture(t, 0)
  const issued = f.registry.issue({ domain: 'race.relay.test', expiresAt: Date.now() + 60000 })
  const result = await Promise.allSettled([keys(), keys()].map(pair => enroll(`https://localhost:${f.port}`, issued.code, pair.publicKey, cert)))
  assert.equal(result.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(result.filter(r => r.status === 'rejected' && r.reason.status === 409).length, 1)
  await assert.rejects(enroll(`https://localhost:${f.port}`, issued.code.replace(/.$/, c => c === 'a' ? 'b' : 'a'), keys().publicKey, cert))
  assert.equal((await request(f.port, 'localhost', '/relay/v1/grants')).status, 404)
  assert.equal((await request(f.port, 'localhost', '/admin')).status, 404)
})

test('relay file lane allows five concurrent transfers and rejects the sixth', async t => {
  const f = await fixture(t); const a = f.hosts[0]
  const pending = Array.from({ length: 5 }, () => request(f.port, a.domain, '/fs/slow', { token: a.token }))
  await until(() => f.broker.stats().find(s => s.grantId === a.issued.grant.id).active >= 5)
  assert.equal((await request(f.port, a.domain, '/fs/third', { token: a.token })).status, 429)
  assert.equal((await request(f.port, a.domain, '/private', { token: a.token })).status, 200)
  assert.deepEqual((await Promise.all(pending)).map(r => r.body.toString()), Array(5).fill('firstlast'))
  const payload = crypto.randomBytes(128 * 1024)
  const start = performance.now()
  const result = await request(f.port, a.domain, '/fs/upload', { token: a.token, method: 'PUT', data: payload, headers: { 'content-length': payload.length } })
  assert.equal(JSON.parse(result.body).hash, crypto.createHash('sha256').update(payload).digest('hex'))
  assert.ok(performance.now() - start >= 180, 'file upload was paced instead of bursting the entire body')
  const downloadStart = performance.now()
  const downloaded = await request(f.port, a.domain, '/fs/download', { token: a.token })
  assert.deepEqual(downloaded.body, Buffer.alloc(128 * 1024, 3))
  assert.ok(performance.now() - downloadStart >= 180, 'download remains paced even after upstream has finished')
})

test('relay WebSocket: preserves initial frames and bidirectional RFC6455 Ping/Pong', async t => {
  const f = await fixture(t); const host = f.hosts[0]
  const ws = await websocket(f.port, host)
  t.after(() => ws.socket.destroy())
  let incoming = ws.head
  ws.socket.on('data', data => { incoming = Buffer.concat([incoming, data]) })
  await until(() => incoming.includes(Buffer.from('alpha')))
  const mask = Buffer.from([1, 2, 3, 4]); const text = Buffer.from('alive')
  ws.socket.write(Buffer.concat([Buffer.from([0x89, 0x80 | text.length]), mask, Buffer.from(text.map((v, i) => v ^ mask[i % 4]))]))
  await until(() => incoming.includes(Buffer.concat([Buffer.from([0x8a, 5]), text])))
  assert.equal(ws.res.statusCode, 101)
})

test('WebSocket channels do not consume the HTTP request budget', async t => {
  const f = await fixture(t, 1, { channelLimit: 2 }); const host = f.hosts[0]
  const live = [await websocket(f.port, host), await websocket(f.port, host)]
  t.after(() => { for (const item of live) item.socket.destroy() })
  await until(() => (f.broker.stats().find(row => row.grantId === host.issued.grant.id)?.ws || 0) >= 2)
  assert.equal((await request(f.port, host.domain, '/health', { token: host.token })).status, 200)
})

test('relay revocation: closes existing WebSockets and active HTTP, preserves other tenant', async t => {
  const f = await fixture(t); const [a, b] = f.hosts
  const aws = await websocket(f.port, a); const bws = await websocket(f.port, b)
  t.after(() => { aws.socket.destroy(); bws.socket.destroy() })
  const interrupted = new Promise((resolve, reject) => {
    const req = https.request({ host: '127.0.0.1', port: f.port, ca: cert, path: '/slow', headers: { host: a.domain, authorization: 'Bearer ' + a.token } }, res => {
      res.once('data', () => {
        res.once('aborted', () => resolve(true))
        res.on('error', () => resolve(true))
        f.registry.revoke(a.issued.grant.id)
      })
      res.once('end', () => reject(new Error('revoked stream completed')))
    })
    req.on('error', reject); req.end()
  })
  const aClosed = once(aws.socket, 'close')
  await interrupted; await aClosed
  await until(() => !a.client.running)
  assert.equal((await request(f.port, a.domain, '/private', { token: a.token })).status, 403)
  assert.equal((await request(f.port, b.domain, '/private', { token: b.token })).status, 200)
  assert.equal(bws.socket.destroyed, false)
})

test('relay expiry and host-offline produce distinct failures and cut active connections', async t => {
  const f = await fixture(t); const [a, b] = f.hosts
  const ws = await websocket(f.port, a); const closed = once(ws.socket, 'close')
  f.registry.change(state => { state.grants.find(g => g.id === a.issued.grant.id).expiresAt = Date.now() + 100 })
  await closed
  assert.equal((await request(f.port, a.domain, '/private', { token: a.token })).status, 403)
  b.client.stop()
  await until(() => !f.broker.stats().find(s => s.grantId === b.issued.grant.id).online)
  const response = await request(f.port, b.domain, '/private', { token: b.token })
  assert.equal(response.status, 503); assert.equal(JSON.parse(response.body).error, 'HOST_OFFLINE')
})

test('relay challenge authentication rejects wrong tenant key and replayed signatures', async t => {
  const f = await fixture(t); const [a, b] = f.hosts
  async function rejected(grantId, privateKey, signatureOverride) {
    const socket = tls.connect({ host: '127.0.0.1', port: f.tunnelPort, ca: cert })
    socket.on('error', () => {})
    const challenge = await line(socket)
    const signature = signatureOverride || crypto.sign(null, signingText(challenge.nonce, grantId, 'control', ''), privateKey).toString('base64url')
    const closed = once(socket, 'close')
    send(socket, { role: 'control', grantId, session: '', signature })
    await closed
    return signature
  }
  await rejected(b.issued.grant.id, a.pair.privateKey)
  // Capture a genuinely valid signature, close that session, then replay it
  // against a fresh challenge. Duplicate-host rejection cannot mask the test.
  const third = f.registry.issue({ domain: 'replay.relay.test', expiresAt: Date.now() + 60000 })
  const thirdKeys = keys(); f.registry.enroll(third.code, thirdKeys.publicKey)
  const first = tls.connect({ host: '127.0.0.1', port: f.tunnelPort, ca: cert }); first.on('error', () => {})
  const challenge = await line(first)
  const signature = crypto.sign(null, signingText(challenge.nonce, third.grant.id, 'control', ''), thirdKeys.privateKey).toString('base64url')
  send(first, { role: 'control', grantId: third.grant.id, session: '', signature })
  assert.equal((await line(first)).type, 'accepted')
  first.destroy()
  await until(() => !f.broker.stats().find(s => s.grantId === third.grant.id).online)
  await rejected(third.grant.id, thirdKeys.privateKey, signature)
  assert.equal((await request(f.port, b.domain, '/private', { token: b.token })).status, 200)
})

test('relay live host cannot be displaced by a duplicate connection', async t => {
  const f = await fixture(t); const a = f.hosts[0]
  const duplicate = new RelayClient({ ...a.config, privateKey: a.pair.privateKey, gateway: `http://127.0.0.1:${a.gatewayPort}`, ca: cert, reconnectMs: 100 })
  t.after(() => duplicate.stop()); duplicate.start()
  await pause(250)
  assert.equal(duplicate.context, null)
  assert.equal((await request(f.port, a.domain, '/private', { token: a.token })).status, 200)
})

test('half-open control is replaced after two missed heartbeats', async t => {
  const f = await fixture(t); const a = f.hosts[0]
  const fresh = http.createServer((req, res) => res.end('replacement'))
  const freshPort = await listen(fresh)
  t.after(() => close(fresh))
  // Keep the TCP session open but stop reading, so the broker sees no pongs.
  a.client.context.socket.pause()
  const replacement = new RelayClient({ ...a.config, privateKey: a.pair.privateKey, gateway: `http://127.0.0.1:${freshPort}`, ca: cert, reconnectMs: 100 })
  t.after(() => replacement.stop()); replacement.start()
  await pause(400)
  assert.equal(replacement.context, null, 'a responsive control still wins')
  await until(() => replacement.context !== null, 8000)
  const first = await request(f.port, a.domain, '/private', { token: a.token })
  assert.equal(first.status, 200)
  assert.equal(first.body.toString(), 'replacement')
  assert.equal(a.received.length, 0)
})

test('relay restarts reconnect without exchanging activation codes again', async t => {
  const f = await fixture(t); const a = f.hosts[0]
  a.client.stop()
  await f.broker.close()
  const replacement = createBroker({ file: f.file, cert, key, frontTls: true, sweepMs: 30, heartbeatMs: 1000 })
  replacement.front.listen(f.port, '127.0.0.1'); replacement.tunnel.listen(f.tunnelPort, '127.0.0.1')
  await Promise.all([once(replacement.front, 'listening'), once(replacement.tunnel, 'listening')])
  f.replaceBroker(replacement)
  const offline = await request(f.port, a.domain, '/private', { token: a.token })
  assert.equal(offline.status, 503)
  assert.equal(offline.headers['retry-after'], '1')
  assert.equal(JSON.parse(offline.body).error, 'HOST_OFFLINE')
  a.client.start()
  await until(() => replacement.stats().filter(s => s.online && s.pooled >= 2).length === 2)
  assert.equal((await request(f.port, a.domain, '/private', { token: a.token })).status, 200)
})

test('relay client requires HTTPS and loopback gateway, TLS certificate verification remains enabled', async t => {
  assert.throws(() => gatewayAddress('http://169.254.169.254/'), /LOCAL_GATEWAY_REQUIRED/)
  assert.throws(() => gatewayAddress('http://127.0.0.1:8787/api'), /LOCAL_GATEWAY_REQUIRED/)
  await assert.rejects(enroll('http://localhost', 'invalid', keys().publicKey), /HTTPS_ORIGIN_REQUIRED/)
  const f = await fixture(t); const a = f.hosts[0]
  await assert.rejects(enroll(`https://localhost:${f.port}`, a.issued.code, a.pair.publicKey), /ENROLLMENT_CONNECTION_FAILED/)
})

test('relay admin CLI stores invitations only in private output files and refuses overwrite', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-relay-cli-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const state = path.join(root, 'registry.json'); const out = path.join(root, 'invitation.json')
  const cli = path.join(__dirname, '../relay/admin.cjs')
  const run = args => spawnSync(process.execPath, [cli, ...args], { env: { ...process.env, HOME: root, USERPROFILE: root, HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: '', NO_PROXY: '*' }, encoding: 'utf8' })
  assert.equal(run(['init', '--state', state, '--origin', 'https://control.relay.test', '--base-domain', 'relay.test', '--tunnel-host', 'tunnel.relay.test']).status, 0)
  const issued = run(['issue', '--state', state, '--out', out, '--domain', 'dev.relay.test'])
  assert.equal(issued.status, 0, issued.stderr)
  const invite = JSON.parse(fs.readFileSync(out, 'utf8'))
  assert.ok(!issued.stdout.includes(invite.code))
  assert.ok(!fs.readFileSync(state, 'utf8').includes(invite.code))
  assert.notEqual(run(['issue', '--state', state, '--out', out, '--domain', 'dev2.relay.test']).status, 0)
  if (process.platform !== 'win32') assert.equal(fs.statSync(out).mode & 0o777, 0o600)
})

test('relay client CLI stop actually terminates its control connection and process', async t => {
  const f = await fixture(t, 0)
  const issued = f.registry.issue({ domain: 'cli.relay.test', expiresAt: Date.now() + 60000 })
  const pair = keys(); const config = f.registry.enroll(issued.code, pair.publicKey)
  const state = path.join(f.root, 'client'); fs.mkdirSync(state)
  fs.writeFileSync(path.join(state, 'host-private.pem'), pair.privateKey, { mode: 0o600 })
  fs.writeFileSync(path.join(state, 'connection.json'), JSON.stringify({ ...config, gateway: 'http://127.0.0.1:1' }))
  const cli = path.join(__dirname, '../relay/client.cjs')
  const env = { ...process.env, HOME: f.root, USERPROFILE: f.root, HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: '', NO_PROXY: '*' }
  const child = spawn(process.execPath, [cli, 'run', '--state', state, '--ca', path.join(__dirname, 'fixtures/relay-test-cert.pem')], { env, stdio: 'ignore', cwd: path.join(__dirname, '..') })
  t.after(async () => {
    if (child.exitCode === null) { child.kill('SIGTERM'); await Promise.race([once(child, 'exit'), pause(2000)]) }
  })
  await until(() => f.broker.stats().some(s => s.grantId === issued.grant.id && s.online))
  const exited = once(child, 'exit')
  const stopped = spawnSync(process.execPath, [cli, 'stop', '--state', state], { env, encoding: 'utf8' })
  assert.equal(stopped.status, 0)
  const [code] = await exited; assert.equal(code, 0)
  await until(() => f.broker.stats().every(s => !s.online))
})

test('basic file reservation survives restart without drawing down the reserved gigabyte', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-file-reserve-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const file = path.join(root, 'monthly-quota.json'), id = 'a'.repeat(16)
  const grant = { plan: 'sponsor-basic', periodStartsAt: 1, expiresAt: 100_000, packIds: [] }
  const registry = { get: () => grant }
  const before = new MonthlyQuota(file, registry)
  assert.equal(before.consume(id, 4_000_000_000, false, grant, true), true)
  assert.equal(before.consume(id, 1, false, grant, true), false)
  const after = new MonthlyQuota(file, registry)
  assert.equal(after.view(id).remainingBytes, 1_000_000_000)
  assert.equal(after.view(id).fileRemainingBytes, 0)
  assert.equal(after.consume(id, 1_000_000_000), true)
  assert.equal(after.view(id).exhausted, true)
})

test('relay daily quota: decimal 5GB, Beijing midnight, durable reservations and no restart reset', t => {
  assert.equal(DAILY_BYTES, 5_000_000_000)
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-relay-quota-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  let now = Date.parse('2026-10-16T15:59:59Z')
  const file = path.join(root, 'daily.json'), id = '1122334455667788', other = '8877665544332211'
  const options = { now: () => now, limit: 1000, block: 64 }
  const quota = new DailyQuota(file, options)
  assert.equal(dayAt(now), '2026-10-16')
  assert.equal(resetAt(now), Date.parse('2026-10-16T16:00:00Z'))
  assert.equal(quota.consume(id, 65), true)
  assert.equal(quota.view(id).usedBytes, 65)
  const recovered = new DailyQuota(file, options)
  assert.equal(recovered.view(id).usedBytes, 128, 'uncertain unused reservation stays charged after a crash')
  assert.equal(recovered.consume(id, 1000), false)
  assert.equal(recovered.view(id).exhausted, true)
  assert.equal(new DailyQuota(file, options).view(id).remainingBytes, 0)
  assert.equal(recovered.view(other).remainingBytes, 1000)
  now += 1000
  assert.equal(recovered.view(id).day, '2026-10-17')
  assert.equal(recovered.view(id).usedBytes, 0)
  assert.equal(recovered.consume(id, 10), true)
  recovered.checkpoint()
  assert.equal(new DailyQuota(file, options).view(id).usedBytes, 10)
})

test('relay quota storage fails closed on corrupt state or unavailable disk', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-relay-ledger-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const file = path.join(root, 'daily.json')
  fs.writeFileSync(file, '{broken')
  assert.throws(() => new DailyQuota(file))
  fs.writeFileSync(file, JSON.stringify({ version: 1, accounts: { bad: { day: 'x', reserved: -1 } } }))
  assert.throws(() => new DailyQuota(file), /QUOTA_STORAGE_UNAVAILABLE/)
  fs.unlinkSync(file)
  const quota = new DailyQuota(file)
  fs.unlinkSync(file); fs.mkdirSync(file)
  assert.throws(() => quota.consume('1122334455667788', 1), /QUOTA_STORAGE_UNAVAILABLE/)
  assert.throws(() => quota.view('1122334455667788'), /QUOTA_STORAGE_UNAVAILABLE/)
})

test('relay quota enforces HTTP and existing WS, survives restart, resets by server day and isolates users', async t => {
  let now = Date.parse('2026-10-16T15:59:59Z')
  const quotaOptions = { now: () => now, limit: 4096, block: 128 }
  const f = await fixture(t, 2, { legacyLimits: true, quotaOptions }); const [a,b] = f.hosts
  const aws = await websocket(f.port, a), bws = await websocket(f.port, b)
  t.after(() => { aws.socket.destroy(); bws.socket.destroy() })
  const closed = once(aws.socket, 'close')
  await request(f.port, a.domain, '/upload', { method: 'PUT', token: a.token, data: Buffer.alloc(8192) }).catch(() => {})
  await closed
  const blocked = await request(f.port, a.domain, '/private', { token: a.token })
  assert.equal(blocked.status, 429)
  assert.equal(JSON.parse(blocked.body).daily.remainingBytes, 0)
  assert.equal(JSON.parse(blocked.body).error, 'DAILY_QUOTA_EXCEEDED')
  await until(() => a.client.running && a.client.context)
  assert.equal((await request(f.port, b.domain, '/private', { token: b.token })).status, 200)
  assert.equal(bws.socket.destroyed, false)
  await f.broker.close()
  const replacement = createBroker({ file: f.file, cert, key, frontTls: true, quotaOptions: {daily: file => new DailyQuota(path.join(path.dirname(file), "daily-quota.json"), quotaOptions)}, sweepMs: 30, heartbeatMs: 1000 })
  replacement.front.listen(f.port, '127.0.0.1'); replacement.tunnel.listen(f.tunnelPort, '127.0.0.1')
  await Promise.all([once(replacement.front, 'listening'), once(replacement.tunnel, 'listening')]); f.replaceBroker(replacement)
  await until(() => replacement.stats().filter(s => s.online && s.pooled >= 2).length === 2)
  assert.equal((await request(f.port, a.domain, '/private', { token: a.token })).status, 429)
  now += 1000
  assert.equal((await request(f.port, a.domain, '/private', { token: a.token })).status, 200)
  assert.equal(replacement.quota.view(a.issued.grant.id).day, '2026-10-17')
})

for (const encrypted of [false, true, 'default']) test('relay gateway settings: single-file enrollment, admin boundary, restart recovery and disable' + (encrypted === 'default' ? ' with default encryption' : encrypted ? ' with E2EE' : ''), async t => {
  const f = await fixture(t, 0), home = path.join(f.root, 'isolated-home')
  fs.mkdirSync(home)
  const gatewayCopy = path.join(home, 'gateway.cjs')
  fs.copyFileSync(path.join(__dirname, '../gateway.js'), gatewayCopy)
  const reservation = http.createServer(); const gatewayPort = await listen(reservation); await close(reservation)
  const origin = `https://localhost:${f.port}`, base = `http://127.0.0.1:${gatewayPort}`
  const env = { ...process.env, HOME: home, USERPROFILE: home, DSH_REMOTE_FS_ROOT: home,
    DSH_REMOTE_RELAY_ORIGIN: origin, DSH_REMOTE_RELAY_CA_FILE: path.join(__dirname, 'fixtures/relay-test-cert.pem'),
    PORT: String(gatewayPort), HOST: '127.0.0.1', TOKEN: 'relay-settings-admin-test', DSH_UPSTREAM: 'http://127.0.0.1:1',
    DSH_REMOTE_DSH_CONTROL_MODE: 'disabled', UPDATE_CHECK_URL: 'http://127.0.0.1:1', DSH_REMOTE_ANNOUNCEMENTS_URL: '',
    DSH_REMOTE_RELAY_E2EE: encrypted ? '1' : '0',
    HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: '', NO_PROXY: '*',
    http_proxy: '', https_proxy: '', all_proxy: '', no_proxy: '*' }
  // Do not inherit real profile/file overrides from the invoking shell.
  if (encrypted === 'default') delete env.DSH_REMOTE_RELAY_E2EE
  for (const name of ['TOKEN_FILE','DSH_REMOTE_DEVICE_KEYS','DSH_REMOTE_RELAY_STATE','DSH_REMOTE_NOTES','DSH_REMOTE_WORKBENCH','DSH_REMOTE_CRASH_LOG_FILE','DSH_REMOTE_DSH_COOKIE_FILE','DSH_REMOTE_PAIR_LOG']) delete env[name]
  let child
  const start = async () => {
    child = spawn(process.execPath, [gatewayCopy], { env, cwd: home, stdio: 'ignore' })
    await until(async () => { try { return (await fetch(base+'/health')).ok } catch { return false } })
  }
  const stop = async () => { if (child && child.exitCode===null) { const done=once(child,'exit');child.kill();await done } }
  f.cleanupTasks.push(stop)
  const api = async (route, payload, token=env.TOKEN, extraHeaders = {}) => {
    const res = await fetch(base+route,{method:payload===undefined?'GET':'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json',...extraHeaders},...(payload===undefined?{}:{body:JSON.stringify(payload)})})
    return { status:res.status, body:await res.json() }
  }
  await start()
  if (encrypted === 'default') {
    const pub=path.join(home,'public');fs.mkdirSync(pub)
    const resource=path.join(pub,'cache.js');fs.writeFileSync(resource,'const a=1;')
    const url=base+'/cache.js?dsr-build='+'a'.repeat(64)
    const headers={authorization:'Bearer '+env.TOKEN,'accept-encoding':'identity'}
    const stat=fs.statSync(resource),first=await fetch(url,{headers}),old=first.headers.get('etag')
    await first.text();fs.writeFileSync(resource,'const a=2;');fs.utimesSync(resource,stat.atime,stat.mtime)
    const changed=await fetch(url,{headers:{...headers,'if-none-match':old,'if-modified-since':stat.mtime.toUTCString()}})
    assert.equal(changed.status,200);assert.equal(await changed.text(),'const a=2;');assert.notEqual(changed.headers.get('etag'),old)
  }
  assert.equal((await api('/relay',undefined,'invalid')).status,401)
  assert.equal((await api('/relay',{action:'host-billing'},'invalid')).status,401)
  assert.equal((await api('/relay',{action:'host-billing',grantId:'0123456789abcdef'})).status,403)
  assert.equal((await api('/relay',{action:'host-billing'})).body.error,'HOST_NOT_CONFIGURED')
  assert.equal((await api('/relay',{action:'enroll',key:'invalid',server:'http://169.254.169.254'})).status,400)
  const initial = await api('/relay'); assert.equal(initial.body.canManage,true);assert.equal(initial.body.configured,false)
  assert.equal(initial.body.canPairLocally,true)
  const preflight=await fetch(base+'/relay/pair',{method:'OPTIONS',headers:{origin:'https://localhost','access-control-request-method':'POST','access-control-request-headers':'authorization, content-type'}})
  assert.equal(preflight.status,204);assert.equal(preflight.headers.get('access-control-allow-origin'),'https://localhost')
  assert.equal((await api('/relay/pair',undefined,'invalid')).status,401)
  assert.equal((await api('/relay/pair')).status,405)
  for(const headers of [{'x-forwarded-for':'192.168.1.2'},{host:'public.example.test:'+gatewayPort}]) {
    const denied=await new Promise((resolve,reject)=>{
      const req=http.request(base+'/relay/pair',{method:'POST',headers:{authorization:'Bearer '+env.TOKEN,'content-type':'application/json',...headers}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode))})
      req.on('error',reject);req.end('{}')
    })
    assert.equal(denied,403,'proxy or public Host cannot export pairing credentials: '+JSON.stringify(headers))
  }
  const issued = f.registry.issue({domain:'alpha.relay.test',expiresAt:Date.now()+60000})
  let activated
  if (encrypted === 'default') {
    const code = 'dsra_' + issued.grant.id + '.' + crypto.randomBytes(32).toString('base64url')
    const expiresAt = Date.now() + 30000
    f.registry.change(state => {
      const grant = state.grants.find(item => item.id === issued.grant.id)
      grant.activation = { hash: crypto.createHash('sha256').update(code).digest('hex'), expiresAt, codeHash: grant.codeHash }
    })
    const activation = { type: 'dsh-remote-relay-activation', version: 1, code, expiresAt }
    const payload = { action: 'activate-file', activation }
    assert.equal((await api('/relay', payload, env.TOKEN, { 'x-forwarded-for': '192.168.1.2' })).status, 403)
    assert.equal((await api('/relay', { ...payload, activation: { ...activation, origin: 'https://test.invalid' } })).status, 400)
    assert.equal((await api('/admin/api/device-keys/mode', { enabled: true })).status, 200)
    const device = await api('/admin/api/device-keys/create', { note: 'activation phone' })
    assert.equal(device.status, 201)
    const phoneHeaders = { 'x-dsh-remote-client-id': 'activation-owner' }
    const submitted = await api('/relay', payload, device.body.entry.token, phoneHeaders)
    assert.equal(submitted.body.activationRequest.phase, 'pending')
    const id = submitted.body.activationRequest.id
    assert.equal((await api('/relay', payload, device.body.entry.token, phoneHeaders)).body.activationRequest.id, id)
    assert.equal((await api('/relay', undefined, device.body.entry.token, { 'x-dsh-remote-client-id': 'other-device' })).body.activationRequest, undefined)
    assert.equal(f.registry.get(issued.grant.id).publicKey, null)
    assert.equal((await api('/relay', { action: 'approve-activation', requestId: id }, device.body.entry.token)).status, 403)
    assert.equal((await api('/relay', { action: 'approve-activation', requestId: 'another-request' })).status, 409)
    activated = await api('/relay', { action: 'approve-activation', requestId: id })
    assert.equal(activated.body.activationRequest.phase, 'bound')
    assert.equal((await api('/relay', undefined, device.body.entry.token, phoneHeaders)).body.activationId, id)
    assert.ok(!JSON.stringify(activated.body).includes(code))
    assert.equal((await api('/relay', payload)).body.activationId, id, 'same imported file is safe to retry on this host')
    const updates = await api('/api/events.poll?kind=host&wait=0', undefined, device.body.entry.token, phoneHeaders)
    assert.deepEqual(updates.body.events.map(item => item.event.payload).filter(item => item.type === 'host/relay-activation'),
      [{ type: 'host/relay-activation', activationId: id }])
    assert.equal((await api('/admin/api/device-keys/mode', { enabled: false })).status, 200)
  } else {
    activated = await api('/relay',{action:'enroll',key:issued.code})
  }
  assert.equal(activated.status,200,JSON.stringify(activated.body));assert.equal(activated.body.enabled,true)
  if(!encrypted)assert.equal((await api('/relay/e2ee',{action:'enable-encryption'})).status,409,'an explicit operator environment policy cannot be bypassed by the UI')
  if (encrypted === 'default') {
    const off = await api('/relay')
    assert.equal(off.body.e2ee.allowed,true)
    assert.equal(off.body.e2ee.enabled,false,'new hosts keep encryption off by default')
    assert.equal((await api('/relay/e2ee',{action:'enable-encryption'})).status,200)
  }
  await until(()=>f.broker.stats().some(s=>s.online&&s.pooled>=2))
  const identityFile = path.join(home,'.dsh-remote/relay-pilot/integrated/e2ee/identity.json')
  let originalPairing = null
  const setupId = '5'.repeat(32)
  if (encrypted) {
    const state=await api('/relay')
    assert.equal((await api('/relay/pair',{label:'Test Android',fingerprint:'0'.repeat(64)})).status,409)
    const made=encrypted==='default'
      ?await api('/relay/pair',{label:'Test Android',fingerprint:state.body.e2ee.fingerprint,setupId})
      :await api('/relay/e2ee',{action:'create-device',label:'Test Android',days:7})
    assert.equal(made.status,200,JSON.stringify(made.body));originalPairing=made.body.pairing
    assert.ok(originalPairing.deviceSecret);assert.ok(!fs.existsSync(path.join(path.dirname(identityFile),'pairing.json')))
    if (encrypted === 'default') {
      const pairingLog = fs.readFileSync(path.join(home,'.dsh-remote/pairing.log'),'utf8')
      const [activity] = (await api('/relay')).body.pairingActivity
      assert.equal(activity.setupId,setupId)
      assert.ok(activity.createdAt>0)
      assert.equal(activity.firstPublicAccessAt,null)
      const duplicate = await api('/relay/pair',{label:'Duplicate',fingerprint:state.body.e2ee.fingerprint,setupId})
      assert.equal(duplicate.body.error,'E2EE_SETUP_ALREADY_USED')
      assert.equal((await api('/relay')).body.pairingActivity.length,1)
      assert.match(pairingLog,/"event":"pair\.created"/)
      assert.ok(pairingLog.includes(originalPairing.deviceId))
      assert.equal(pairingLog.includes(originalPairing.deviceSecret),false,'pairing log must not contain the device secret')
      assert.equal(pairingLog.includes(originalPairing.routeToken),false,'pairing log must not contain the route token')
      assert.match(pairingLog,/"event":"pair\.denied"/)
      assert.match(pairingLog,/"event":"pair\.rejected"/)
    }
    await until(()=>f.broker.stats().some(s=>s.online&&s.pooled>=2))
  }
  const publicRead = async () => {
    if (!encrypted) return request(f.port,'alpha.relay.test','/relay',{token:env.TOKEN})
    const pairing = { ...originalPairing, relayUrl: `https://alpha.relay.test:${f.port}/relay/v1/e2ee` }
    return inner(await connectRelay(pairing,{ca:cert,lookup:localLookup}),{token:env.TOKEN},'/relay',{device:pairing})
  }
  const publicStatus = await publicRead()
  assert.equal(JSON.parse(publicStatus.body).configured,true)
  assert.equal(JSON.parse(publicStatus.body).canManageDevices,false,'relay TCP provenance forbids local management even with the admin token')
  assert.equal(JSON.parse(publicStatus.body).canPairLocally,false,'relay connections cannot bootstrap trust')
  assert.equal(JSON.parse(publicStatus.body).pairingActivity,undefined)
  if (encrypted) {
    const p={...originalPairing,relayUrl:`https://alpha.relay.test:${f.port}/relay/v1/e2ee`}
    assert.equal((await inner(await connectRelay(p,{ca:cert,lookup:localLookup}),{token:env.TOKEN},'/relay/e2ee',{device:p,headers:{host:'127.0.0.1:'+gatewayPort}})).status,403,'even a forged local Host plus admin token is blocked by TCP provenance')
    const blocked=await inner(await connectRelay(p,{ca:cert,lookup:localLookup}),{token:env.TOKEN},'/relay/pair',{data:JSON.stringify({fingerprint:p.fingerprint,label:'forged'}),device:p,headers:{host:'127.0.0.1:'+gatewayPort}})
    assert.equal(blocked.status,403,'public relay cannot provision a device using a forged LAN Host')
    assert.equal((await inner(await connectRelay(p,{ca:cert,lookup:localLookup}),{token:env.TOKEN},'/relay')).status,403,'inner device secret is required independently of outer route and Remote token')
  } else assert.equal((await request(f.port,'alpha.relay.test','/relay/e2ee',{token:env.TOKEN})).status,403)
  const local = await api('/relay')
  assert.equal(local.body.daily.unlimited,true)
  assert.ok(!JSON.stringify(local).includes(issued.code))
  assert.ok(!JSON.stringify(local).includes('PRIVATE KEY'))
  if (encrypted) {
    assert.equal(local.body.e2ee.configured,true)
    if (encrypted === 'default') {
      assert.equal(local.body.pairingActivity[0].setupId,setupId)
      assert.ok(local.body.pairingActivity[0].firstPublicAccessAt>0)
    }
    assert.equal(JSON.stringify(local).includes(originalPairing.routeToken),false)
    assert.equal((await request(f.port,'alpha.relay.test','/relay',{token:env.TOKEN})).status,426)
  }
  const localState = path.join(home,'.dsh-remote/relay-pilot/integrated/connection.json')
  assert.ok(!fs.readFileSync(localState,'utf8').includes(issued.code))
  const device = await api('/admin/api/device-keys/create',{note:'isolated device'})
  const deviceToken = device.body.entry?.token
  assert.ok(deviceToken,'fixture created a device key')
  assert.equal((await api('/admin/api/device-keys/mode',{enabled:true})).status,200)
  const deviceRead = await api('/relay',undefined,deviceToken)
  assert.equal(deviceRead.status,200);assert.equal(deviceRead.body.canManage,false)
  assert.equal((await api('/relay',{action:'disable'},deviceToken)).status,403)
  assert.equal((await api('/relay/e2ee',undefined,deviceToken)).status,403)
  await stop();await until(()=>f.broker.stats().every(s=>!s.online));await start()
  await until(()=>f.broker.stats().some(s=>s.online&&s.pooled>=2))
  assert.equal((await api('/relay')).body.configured,true)
  if (encrypted) {
    assert.equal(createPairing(JSON.parse(fs.readFileSync(identityFile,'utf8')).certificate,HOSTNAME).fingerprint,originalPairing.fingerprint)
    assert.equal((await publicRead()).status,200)
    const before=await api('/relay/e2ee')
    assert.equal(before.body.devices.filter(d=>d.active).length,1)
    assert.ok(!JSON.stringify(before).includes(originalPairing.deviceSecret))
    assert.equal((await api('/relay/e2ee',{action:'revoke-device',id:originalPairing.deviceId})).status,200)
    assert.equal((await api('/relay/e2ee')).body.devices[0].active,false)
    await until(()=>f.broker.stats().some(s=>s.online&&s.pooled>=2))
    const p={...originalPairing,relayUrl:`https://alpha.relay.test:${f.port}/relay/v1/e2ee`}
    await assert.rejects(connectRelay(p,{ca:cert,lookup:localLookup}),/INVALID_RELAY_ROUTE_TOKEN/)
    assert.equal((await api('/relay/e2ee',{action:'rotate-identity',confirm:'wrong'})).status,400)
    const rotated=await api('/relay/e2ee',{action:'rotate-identity',confirm:'REPAIR_ALL_DEVICES'})
    assert.equal(rotated.status,200);assert.notEqual(rotated.body.e2ee.fingerprint,originalPairing.fingerprint);assert.equal(rotated.body.devices.length,0)
    const own=await api('/admin/api/relay/pair',{label:'Authorized LAN phone',fingerprint:rotated.body.e2ee.fingerprint},deviceToken)
    assert.equal(own.status,200,JSON.stringify(own.body));assert.ok(own.body.pairing.deviceSecret)
    assert.ok(!JSON.stringify(own.body).includes('PRIVATE KEY'))
  }
  assert.equal((await api('/admin/api/relay',{action:'disable'})).body.enabled,false)
  await until(()=>f.broker.stats().every(s=>!s.online))
  await until(async()=>(await request(f.port,'alpha.relay.test','/health')).status===503)
})

test('relay quota also meters WS frames without HTTP body traffic', async t => {
  const f = await fixture(t,1,{legacyLimits:true,quotaOptions:{limit:2048,block:64}}), a=f.hosts[0]
  const ws=await websocket(f.port,a), closed=new Promise(resolve=>ws.socket.once('close',resolve))
  const before=f.broker.quota.view(a.issued.grant.id).usedBytes
  const mask=Buffer.from([1,2,3,4]),payload=Buffer.alloc(120,7)
  const frame=Buffer.concat([Buffer.from([0x89,0x80|120]),mask,Buffer.from(payload.map((v,i)=>v^mask[i%4]))])
  for(let i=0;i<30&&!ws.socket.destroyed;i++){ws.socket.write(frame);await pause(10)}
  await closed
  assert.ok(before>0,'upgrade headers were metered')
  assert.equal(f.broker.quota.view(a.issued.grant.id).remainingBytes,0)
  assert.equal((await request(f.port,a.domain,'/private',{token:a.token})).status,429)
})

test('relay settings takes over the prior CLI trial with the same key and stops only that client', async t => {
  const f=await fixture(t,0),root=path.join(f.root,'private-relay'),legacy=path.join(root,'owner-preview')
  fs.mkdirSync(legacy,{recursive:true})
  const pair=keys(),issued=f.registry.issue({domain:'alpha.relay.test',expiresAt:Date.now()+60000})
  const config=f.registry.enroll(issued.code,pair.publicKey)
  fs.writeFileSync(path.join(legacy,'host-private.pem'),pair.privateKey,{mode:0o600})
  fs.writeFileSync(path.join(legacy,'connection.json'),JSON.stringify({...config,gateway:'http://127.0.0.1:1'}))
  const env={...process.env,HOME:f.root,USERPROFILE:f.root,DSH_REMOTE_FS_ROOT:f.root,TOKEN:'migration-test-token',HTTP_PROXY:'',HTTPS_PROXY:'',ALL_PROXY:'',NO_PROXY:'*'}
  const child=spawn(process.execPath,[path.join(__dirname,'../relay/client.cjs'),'run','--state',legacy,'--ca',path.join(__dirname,'fixtures/relay-test-cert.pem')],{env,cwd:path.join(__dirname,'..'),stdio:'ignore'})
  const manager=new RelayHost({root:path.join(root,'integrated'),gateway:'http://127.0.0.1:1',origin:`https://localhost:${f.port}`,ca:cert})
  f.cleanupTasks.push(async()=>{manager.stop();if(child.exitCode===null&&child.signalCode===null){const done=once(child,'exit');child.kill();await done}})
  await until(()=>f.broker.stats().some(s=>s.online))
  assert.equal(manager.status().legacyAvailable,true)
  fs.mkdirSync(path.join(root,'integrated'))
  const unusedKey=keys().privateKey
  fs.writeFileSync(path.join(root,'integrated/host-private.pem'),unusedKey,{mode:0o600})
  const exited=once(child,'exit')
  await manager.change('import')
  assert.equal((await exited)[0],0)
  await until(()=>manager.phase==='online')
  assert.equal(manager.status().publicUrl,config.publicUrl)
  assert.equal(fs.readFileSync(path.join(root,'integrated/host-private.pem'),'utf8'),pair.privateKey)
  const saved=fs.readdirSync(path.join(root,'integrated')).find(name=>name.startsWith('host-private.pem.before-import-'))
  assert.equal(fs.readFileSync(path.join(root,'integrated',saved),'utf8'),unusedKey)
  assert.equal(f.registry.get(issued.grant.id).publicKey,pair.publicKey)
  await assert.rejects(manager.change('import'),/HOST_ALREADY_CONFIGURED/)
})

test('bound gateway signs a billing proof without the original applicant token and shares only a restricted order session', async t => {
  const admin = 'local-host-billing-admin-only-sandbox-token'
  const now = Date.now()
  const f = await fixture(t, 0, { sponsor: { adminToken: admin, serviceOrders: true, packSales: true, now: () => now } })
  const api = async (route, token, data) => {
    const res = await request(f.port, 'localhost', '/sponsor/api/' + route, {
      token, method: data ? 'POST' : 'GET', ...(data && { data: JSON.stringify(data), headers: { 'content-type': 'application/json' } })
    })
    return JSON.parse(res.body)
  }
  const draft = await api('applications', null, { packs: [0] })
  const route = 'applications/' + draft.id
  const screenshot = 'data:image/png;base64,' + Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(20)]).toString('base64')
  await api(route, draft.token, { amount: '5', screenshot, email: 'original@example.test' })
  await api('admin/' + route + '/approve', admin, { paidAt: now, verifiedAmountCents: 500, verified: true, receipt: 'wx-signed-host-0001' })
  const { code } = await api(route + '/claim', draft.token)
  const root = path.join(f.root, 'host')
  const options = { root, gateway: 'http://127.0.0.1:1', origin: 'https://localhost:' + f.port, ca: cert, e2eeEnabled: false }
  const host = new RelayHost(options)
  f.cleanupTasks.push(async () => host.stop())
  await host.change('enroll', code)
  host.stop()
  const restarted = new RelayHost(options)
  const first = await restarted.billingAccess()
  assert.equal(first.id, draft.id)
  assert.notEqual(first.token, draft.token)
  assert.ok(!JSON.stringify(restarted.status()).includes(first.token))
  assert.ok(!fs.readFileSync(path.join(root, 'connection.json'), 'utf8').includes(first.token))
  const order = await api(route + '/add-packs', first.token, { packs: [1] })
  assert.equal(order.token, first.token)
  const second = await restarted.billingAccess()
  assert.equal((await api(route, second.token)).orderOptions.addonPending, true)
  assert.equal((await api(route + '/add-packs', second.token, { packs: [] })).id, order.id)
  assert.equal((await api(route + '/claim', second.token)).error, 'APPLICATION_UNAUTHORIZED')
})

test('three-role sponsor flow issues, binds, meters and revokes one gateway through the broker', async t => {
  const admin = 'isolated-three-role-admin-test-secret-123456', access = 'isolated-three-role-access-token'
  const sponsorNow = Math.floor((Date.now() + 8 * 3600000) / 86400000) * 86400000 + 4 * 3600000
  const f = await fixture(t, 0, { legacyLimits: true, sponsor: { serviceOrders: false, adminToken: admin, now: () => sponsorNow },
    trafficAlerts: { highRequests: 2, highRejects: 2, now: () => 1000, report() { throw Error('test reporter outage') } } })
  const api = async (route, token, data) => {
    const result = await request(f.port, 'localhost', '/sponsor/api/' + route, {
      token, method: data === undefined ? 'GET' : 'POST', ...(data === undefined ? {} : { data: JSON.stringify(data), headers: { 'content-type': 'application/json' } })
    })
    return { status: result.status, data: JSON.parse(result.body) }
  }
  const draft = (await api('applications', null, {})).data
  const screenshot = 'data:image/png;base64,' + Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(20)]).toString('base64')
  assert.equal((await api('applications/' + draft.id, draft.token, { amount: '1', screenshot, email: 'three-role@example.test' })).status, 200)
  assert.equal((await api('admin/applications/' + draft.id + '/approve', admin, { verified: true, receipt: 'wx-three-role-0001' })).status, 200)
  const { code } = (await api('applications/' + draft.id + '/claim', draft.token)).data
  const gateway = http.createServer((req, res) => {
    res.writeHead(req.headers.authorization === 'Bearer ' + access ? 200 : 401, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true, chatFileUploadMaxBytes: host.uploadLimit(req), filePageDownloadMaxBytes: host.uploadLimit(req, true) }))
  })
  const port = await listen(gateway)
  const host = new RelayHost({ root: path.join(f.root, 'host'), gateway: 'http://127.0.0.1:' + port, origin: 'https://localhost:' + f.port, ca: cert, e2eeEnabled: false })
  f.cleanupTasks.push(async () => { host.stop(); await close(gateway) })
  const state = await host.change('enroll', code)
  assert.equal(state.quotaPeriod, 'month'); assert.equal(state.fileTransfer, false); assert.equal(state.monthlyLimitBytes, undefined)
  assert.ok(!JSON.stringify(state).includes(code))
  await until(() => host.status().phase === 'online' && host.status().daily?.period === 'month')
  const domain = new URL(state.publicUrl).hostname
  // The local fixture certificate identifies localhost; Host still routes the random tenant.
  const tenant = route => request(f.port, domain, route, { token: access, servername: 'localhost', agent: false })
  const health = await tenant('/health')
  assert.equal(health.status, 200)
  assert.equal(JSON.parse(health.body).chatFileUploadMaxBytes, 5_000_000)
  assert.equal(JSON.parse(health.body).filePageDownloadMaxBytes, 10_000_000)
  const local = await fetch('http://127.0.0.1:' + port + '/health', { headers: { authorization: 'Bearer ' + access } })
  assert.equal((await local.json()).chatFileUploadMaxBytes, null)
  assert.equal((await tenant('/fs/preview')).status, 403)
  assert.equal((await tenant('/fs/preview')).status, 403)
  assert.equal((await tenant('/health')).status, 200)
  const { applications: [reviewed], alerts } = (await api('admin/applications', admin)).data
  assert.deepEqual(alerts.map(alert => alert.event), ['SPONSOR_RELAY_POLICY_REJECTIONS', 'SPONSOR_RELAY_REQUEST_SURGE'])
  assert.ok(alerts.every(alert => alert.grantId === reviewed.grantId && alert.count === 2))
  assert.doesNotMatch(JSON.stringify(alerts), /\/fs\/preview|three-role-access-token/)
  assert.equal((await api('admin/applications', draft.token)).status, 401)
  assert.equal((await api('config')).data.alerts, undefined)
  assert.equal(reviewed.usage.period, 'month'); assert.equal(reviewed.usage.online, true); assert.equal(reviewed.usage.limitBytes, undefined)
  assert.ok(reviewed.usage.usedBytes > 0)
  assert.equal((await api('applications/' + draft.id, draft.token)).data.status, 'approved')
  assert.equal((await api('admin/applications/' + draft.id + '/delivered', admin, {})).status, 200)
  assert.equal((await api('admin/applications/' + draft.id + '/revoke', admin, { note: '隔离验收：人工停止并联系申请人。' })).data.status, 'revoked')
  await until(() => f.broker.stats().every(row => !row.online))
  assert.equal((await tenant('/health')).status, 403)
  assert.equal((await api('applications/' + draft.id, draft.token)).data.status, 'revoked')
})

test('early tester authorization refreshes an already-bound host without re-enrolling', async t => {
  const f = await fixture(t, 0, { heartbeatMs: 100 })
  const previousExpiry = Date.now() + 60_000
  const expiry = previousExpiry + 86_400_000
  const issued = f.registry.issue({ label: 'isolated-early-tester', expiresAt: previousExpiry })
  const host = new RelayHost({ root: path.join(f.root, 'early-host'), gateway: 'http://127.0.0.1:1',
    origin: 'https://localhost:' + f.port, ca: cert, e2eeEnabled: false })
  f.cleanupTasks.push(() => host.stop())
  const enrolled = await host.change('enroll', issued.code)
  assert.equal(enrolled.displayPlan, undefined)
  assert.equal(enrolled.expiresAt, previousExpiry)
  await until(() => host.status().phase === 'online')
  f.registry.change(state => Object.assign(state.grants.find(grant => grant.id === issued.grant.id),
    { displayPlan: 'early-test', expiresAt: expiry }))
  await until(() => host.status().displayPlan === 'early-test')
  assert.equal(host.status().expiresAt, expiry)
  assert.equal(host.client.expiresAt, expiry)
  assert.equal(host.status().quotaPeriod, 'day')
  assert.equal(host.status().fingerprint, enrolled.fingerprint)
  assert.equal(JSON.parse(fs.readFileSync(host.file)).expiresAt, expiry)
})

test('sponsor diagnostics distinguish relayed 503, broker capacity, client rejection, and missing host link', async t => {
  const admin = 'isolated-diagnostics-test-admin-secret', report = []
  const holds = new Set()
  let alertClock = 1000
  const operationsToken = 'F'.repeat(43)
  const f = await fixture(t, 2, { legacyLimits: true, basicE2ee: true, sponsor: { adminToken: admin, operationsToken },
    trafficAlerts: { now: () => alertClock, highFailures: 2, report: alert => report.push(alert) } })
  const [alpha, beta] = f.hosts
  for (const host of f.hosts) {
    host.gateway.removeAllListeners('request')
    host.gateway.on('request', (req, res) => {
      res.setHeader('content-type', 'application/json')
      if (req.method === 'POST') {
        holds.add(res); res.once('close', () => holds.delete(res)); req.resume()
        return
      }
      res.writeHead(503)
      res.end('{"error":"host-private-error-detail"}')
    })
  }
  const tenant = (route, options = {}, host = alpha) => request(f.port, host.domain, route, { token: host.token, agent: false, ...options })
  const readAdmin = token => request(f.port, 'localhost', '/sponsor/api/admin/applications', { token })
  assert.equal((await tenant('/fs/preview')).status, 403)
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await tenant('/health')
    assert.equal(response.status, 503)
    assert.equal(JSON.parse(response.body).error, 'host-private-error-detail')
  }
  const rpc = host => tenant('/api/session.list', { method: 'POST', headers: { 'content-type': 'application/json' },
    data: JSON.stringify({ type: 'client-request', method: 'session.list' }) }, host)
  const batches = []
  let results
  try {
    for (let count = 4; count <= 64; count += 4) {
      const host = count <= 32 ? alpha : beta
      batches.push(Promise.allSettled(Array.from({ length: 4 }, () => rpc(host))))
      await until(() => holds.size === count)
    }
    const capacity = await rpc(alpha)
    assert.equal(capacity.status, 503)
    assert.equal(JSON.parse(capacity.body).error, 'HOST_BUSY')
  } finally {
    for (const response of holds) response.end('{}')
    results = await Promise.all(batches)
  }
  for (const result of results.flat()) {
    assert.equal(result.status, 'fulfilled')
    assert.equal(result.value.status, 200)
  }
  alpha.client.stop()
  await until(() => f.broker.stats().some(row => row.grantId === alpha.issued.grant.id && !row.online))
  assert.equal((await tenant('/health')).status, 503)
  const { alerts, diagnostics } = JSON.parse((await readAdmin(admin)).body)
  assert.deepEqual(Object.fromEntries(diagnostics.failures.map(({ code, source, total }) => [code, [source, total]])), {
    FILE_TRANSFER_NOT_ALLOWED: ['client', 1], UPSTREAM_HTTP_503: ['host', 3], RELAY_BUFFER_LIMIT: ['relay', 1], HOST_CONTROL_DISCONNECTED: ['unknown', 1]
  })
  assert.deepEqual(alerts.map(({ code, source, count }) => [code, source, count]), [['UPSTREAM_HTTP_503', 'host', 2]])
  assert.deepEqual(alerts, report)
  assert.doesNotMatch(JSON.stringify({ alerts, diagnostics }), /host-private-error-detail|\/fs\/list|private-gateway-token|alpha\.relay\.test/)
  for (let i = 0; i < 5; i++) {
    alertClock += 60_000
    assert.equal((await tenant('/health')).status, 503)
  }
  assert.equal(report.length, 2)
  assert.equal(report[1].grantId, alpha.issued.grant.id)
  const response = await request(f.port, 'localhost', '/sponsor/api/operations', { token: operationsToken })
  assert.equal(response.status, 200)
  assert.deepEqual(JSON.parse(response.body).alerts[0], {
    event: 'SPONSOR_RELAY_HOST_OFFLINE', at: report[1].at, code: 'HOST_CONTROL_DISCONNECTED',
    count: 6, source: 'unknown', durationSeconds: 300
  })
  alpha.client.start()
  await until(() => f.broker.stats().some(row => row.grantId === alpha.issued.grant.id && row.online))
  alpha.client.stop()
  await until(() => f.broker.stats().some(row => row.grantId === alpha.issued.grant.id && !row.online))
  for (let i = 0; i <= 5; i++) {
    alertClock += 60_000
    assert.equal((await tenant('/health')).status, 503)
  }
  assert.equal(report.length, 3)
  assert.equal(report[2].event, 'SPONSOR_RELAY_HOST_OFFLINE')
  assert.equal((await readAdmin('wrong')).status, 401)
  assert.equal(JSON.parse((await request(f.port, 'localhost', '/sponsor/api/config')).body).diagnostics, undefined)
})

test('sponsor buffered bytes are bounded across requests and images and freed when uploads abort', async t => {
  const f = await fixture(t, 1, { legacyLimits: true, basicHost: 'alpha' }), [host] = f.hosts
  const uploads = []
  let started = 0
  const route = '/api/session.prompt?held=1'
  f.broker.front.prependListener('request', req => { if (req.url === route) started++ })
  try {
    for (let count = 0; count < 6; count++) {
      const req = https.request({ host: '127.0.0.1', port: f.port, ca: cert, path: route, method: 'POST', agent: false,
        headers: { host: host.domain, authorization: 'Bearer ' + host.token, 'content-length': 16 * 1024 * 1024 } })
      req.on('error', () => {})
      req.flushHeaders()
      uploads.push(req)
    }
    await until(() => started === uploads.length)
    const rpc = () => request(f.port, host.domain, '/api/session.prompt', { method: 'POST', token: host.token, agent: false,
      data: JSON.stringify({ type: 'client-request', method: 'session.prompt', payload: {} }) })
    const blocked = await rpc()
    assert.equal(blocked.status, 503)
    assert.equal(JSON.parse(blocked.body).error, 'HOST_BUSY')
    assert.ok(!host.received.includes('/api/session.prompt'))
    const image = await request(f.port, host.domain, '/fs/file?path=image.png', { token: host.token, agent: false })
    assert.equal(image.status, 503)
    uploads[0].destroy()
    await until(async () => (await rpc()).status === 200)
  } finally { for (const req of uploads) req.destroy() }
})

test('sponsor diagnoses incorrect outer transport without inspecting the encrypted tunnel', async t => {
  const admin = 'isolated-transport-diagnostics-secret'
  const f = await fixture(t, 1, { e2ee: true, basicE2ee: true, sponsor: { adminToken: admin } })
  const [host] = f.hosts
  const response = await request(f.port, host.domain, '/health', { token: host.token })
  assert.equal(response.status, 426)
  const adminResponse = await request(f.port, 'localhost', '/sponsor/api/admin/applications', { token: admin })
  const { diagnostics } = JSON.parse(adminResponse.body)
  assert.deepEqual(diagnostics.failures.map(({ code, source, total }) => [code, source, total]), [['E2EE_TRANSPORT_REQUIRED', 'client', 1]])
})

// Host-side work-channel pool: the Android pre-handshake pool keeps four ready channels warm,
// so the host parks four by default while the broker accepts up to eight.
test('RelayClient parks four work channels by default and honours DSH_REMOTE_RELAY_POOL', () => {
  const pair = keys()
  const config = { grantId: 'a'.repeat(16), privateKey: pair.privateKey, tunnelHost: '127.0.0.1', tunnelPort: 443, expiresAt: Date.now() + 60000, gateway: 'http://127.0.0.1:8787', ca: cert }
  const previous = process.env.DSH_REMOTE_RELAY_POOL
  try {
    delete process.env.DSH_REMOTE_RELAY_POOL
    assert.equal(new RelayClient(config).poolSize, 4, 'default pool is four')
    process.env.DSH_REMOTE_RELAY_POOL = '3'
    assert.equal(new RelayClient(config).poolSize, 3, 'environment overrides the default')
    assert.equal(new RelayClient({ ...config, poolSize: 2 }).poolSize, 2, 'explicit poolSize wins over the environment')
    process.env.DSH_REMOTE_RELAY_POOL = '99'
    assert.equal(new RelayClient(config).poolSize, 6, 'values above six clamp to the broker limit')
    process.env.DSH_REMOTE_RELAY_POOL = '0'
    assert.equal(new RelayClient(config).poolSize, 1, 'values below one clamp to one')
    process.env.DSH_REMOTE_RELAY_POOL = 'abc'
    assert.equal(new RelayClient(config).poolSize, 4, 'malformed values fall back to four')
  } finally {
    if (previous === undefined) delete process.env.DSH_REMOTE_RELAY_POOL
    else process.env.DSH_REMOTE_RELAY_POOL = previous
  }
})


test('Basic relay separates manual CUA snapshots from bounded live preview reads',async t=>{
  const f=await fixture(t,1,{basicHost:'alpha'}), [a]=f.hosts
  const url='/remote/api/cua-snapshot?sessionId=fixture'
  const call=(route,method)=>request(f.port,a.domain,route,{method,token:a.token})
  assert.equal((await call(url,'POST')).status,200)
  assert.equal((await call(url,'GET')).status,403)
  const preview = '/remote/api/cua-preview?sessionId=fixture'
  assert.equal((await call(preview,'GET')).status,200)
  assert.equal((await call(preview+'&live=1','GET')).status,200)
  for (const suffix of ['&status=1','&shot=1','&windowId=5','&live=0','&live=1&live=1','&sessionId=b'])
    assert.equal((await call(preview+suffix,'GET')).status,403)
  for (const method of ['HEAD','POST']) assert.equal((await call(preview,method)).status,403)
  const { basicHttp, validateResponse } = require('../relay/basic-http.cjs')
  const req = {method:'GET',url:preview,headers:{}}
  const policy = basicHttp(req)
  assert.throws(()=>basicHttp({...req,headers:{'content-length':'1'}}),/BODY_TOO_LARGE/)
  assert.throws(()=>validateResponse(req,{statusCode:200,headers:{'content-length':524289}},policy),/RELAY_RESPONSE_TOO_LARGE/)
  assert.throws(()=>validateResponse(req,{statusCode:200,headers:{'content-type':'image/jpeg'}},policy),/RELAY_RESPONSE_TYPE_NOT_ALLOWED/)
})

for (const encrypted of [false, true]) test('CUA live preview via embedded '+(encrypted ? 'encrypted' : 'HTTPS')+' relay is opt-in and scoped', async t => {
  const f = await fixture(t, 0)
  const { createCuaPreview } = await import('../packages/plugin/cua-preview.mjs')
  const bus = new (require('node:events').EventEmitter)()
  bus.effect = action => f.cleanupTasks.push(action())
  const preview = createCuaPreview(bus)
  bus.emit('cua/operation-submit', { sessionId:'fixture', method:'click', target:{ appName:'Editor', windowId:'42' } })
  const calls = []
  const s = await createRealisticStack({
    gatewayEnvironment: () => ({
      DSH_REMOTE_RELAY_ORIGIN: 'https://localhost:'+f.port, DSH_REMOTE_RELAY_CA_FILE: path.join(__dirname,'fixtures/relay-test-cert.pem'),
      DSH_REMOTE_RELAY_E2EE: encrypted ? '1' : '0', DSH_REMOTE_HTTPS: '0',
    }),
    cuaPreview(req, res) {
      const params = new URL(req.url,'http://localhost').searchParams
      calls.push([req.headers['x-dsh-remote-client'], req.headers['x-forwarded-for'], req.headers.authorization === 'Bearer '+s.token])
      res.writeHead(200, {'content-type':'application/json','cache-control':'no-store'})
      res.end(JSON.stringify(preview.read(params.get('sessionId'), true, params.get('live') === '1')))
    },
  })
  f.cleanupTasks.push(() => s.stop())
  const domain = 'alpha.relay.test'
  const issued = f.registry.issue({ domain, expiresAt:Date.now()+60000 })
  f.registry.change(state => Object.assign(state.grants.find(g => g.id === issued.grant.id), {plan:'sponsor-basic',periodStartsAt:Date.now()}))
  const post = async (route, body) => {
    const res = await fetch(s.base+route, {method:'POST', headers:{authorization:'Bearer '+s.token,'content-type':'application/json'},body:JSON.stringify(body)})
    assert.ok(res.ok, route+' returned '+res.status)
    return res.json()
  }
  await post('/relay',{action:'enroll',key:issued.code})
  await until(() => f.broker.stats().some(row => row.online && row.pooled>=2))
  let device
  if (encrypted) {
    const result = await post('/relay/e2ee',{action:'create-device',label:'preview',days:7})
    device = {...result.pairing,relayUrl:'https://'+domain+':'+f.port+'/relay/v1/e2ee'}
    await until(() => f.broker.stats().some(row => row.online && row.pooled>=2))
  }
  const readOnly = (await post('/admin/api/device-keys/create',{note:'viewer',hostStateReadOnly:true})).entry.token
  const controller = (await post('/admin/api/device-keys/create',{note:'controller'})).entry.token
  await post('/admin/api/device-keys/mode',{enabled:true})
  const route = '/remote/api/cua-preview?sessionId=fixture'
  const origin = 'https://localhost'
  const get = async (suffix, token = controller, method = 'GET') => {
    const headers = method === 'OPTIONS' ? {origin,'access-control-request-method':'GET','access-control-request-headers':'authorization'} :
      {origin,'x-dsh-remote-client':'cua-direct','x-forwarded-for':'192.168.0.1'}
    const opts = {headers,method,token,device}
    return encrypted ? inner(await connectRelay(device,{ca:cert,lookup:localLookup}),s,route+suffix,opts)
      : request(f.port,domain,route+suffix,opts)
  }
  const options = await get('&live=1',controller,'OPTIONS')
  assert.equal(options.status,204)
  assert.equal(options.headers['access-control-allow-origin'],origin)
  const denied = await get('&live=1',readOnly)
  assert.equal(denied.status,403)
  assert.equal(denied.headers['access-control-allow-origin'],origin)
  assert.equal((await get('&live=1','invalid')).status,401)
  for (const suffix of ['&shot=1','&status=1','&live=1&windowId=5','&sessionId=other']) assert.equal((await get(suffix)).status,403)
  assert.equal(calls.length,0)
  await preview.source({key:'probe'})
  const probe = await get('')
  assert.equal(probe.status,200)
  assert.equal(probe.headers['access-control-allow-origin'],origin)
  assert.equal(JSON.parse(probe.body).active,true)
  assert.deepEqual(await preview.source({key:'probe'}),{})
  assert.equal((await get('&live=1')).status,200)
  const job = await preview.source({key:'probe'})
  assert.equal(job.sessionId,'fixture')
  const frame = 'data:image/jpeg;base64,/9j/AA=='
  await preview.source({...job,frame})
  assert.equal(JSON.parse((await get('')).body).frame,undefined)
  const live = await get('&live=1')
  assert.equal(live.headers['cache-control'],'no-store')
  assert.equal(JSON.parse(live.body).frame,frame)
  bus.emit('session/event',{id:'fixture'},{type:'turn/end'})
  assert.equal(JSON.parse((await get('&live=1')).body).active,false)
  assert.equal(calls.length,5)
  for (const call of calls) assert.deepEqual(call,['cua-relay',undefined,true])
})

for (const encrypted of [true,false]) test('CUA snapshot reaches the authenticated host over '+(encrypted?'E2EE':'HTTPS-only'),async t=>{
  const f=await fixture(t,1,{e2ee:true,basicE2ee:true,allowPlain:!encrypted})
  const [a]=f.hosts
  const connect={ca:cert,lookup:localLookup,...(!encrypted?{mode:'legacy',acknowledgeDisclosure:true}:{})}
  const route='/remote/api/cua-snapshot?sessionId=idle-test'
  const send=async token=>inner(await connectRelay(paired(f,a),connect),a,route,{method:'POST',token,headers:{origin:'http://localhost'}})
  assert.equal((await send('wrong-token')).status,401)
  const res=await send(a.token)
  assert.equal(res.status,200)
  assert.equal(res.headers['access-control-allow-origin'],'http://localhost')
  assert.equal(JSON.parse(res.body).path,route)
  assert.equal(JSON.parse(res.body).method,'POST')
})

for (const basic of [false,true]) test('browser and native connections coexist through '+(basic?'basic':'standard')+' relay',async t=>{
  const f=await fixture(t,0)
  const s=await createRealisticStack({gatewayEnvironment:()=>({
    DSH_REMOTE_RELAY_ORIGIN:'https://localhost:'+f.port, DSH_REMOTE_RELAY_CA_FILE:path.join(__dirname,'fixtures/relay-test-cert.pem'),
    DSH_REMOTE_RELAY_E2EE:'0', DSH_REMOTE_WEB_ENTRY:'', DSH_REMOTE_HTTPS:'0',
  })})
  f.cleanupTasks.push(()=>s.stop())
  const domain='alpha.relay.test',origin='https://'+domain
  const issued=f.registry.issue({domain,expiresAt:Date.now()+60000})
  if(basic)f.registry.change(state=>Object.assign(state.grants.find(g=>g.id===issued.grant.id),{plan:'sponsor-basic',periodStartsAt:Date.now()}))
  const activation=await fetch(s.base+'/relay',{method:'POST',headers:{authorization:'Bearer '+s.token,'content-type':'application/json'},body:JSON.stringify({action:'enroll',key:issued.code})})
  assert.equal(activation.status,200)
  await until(()=>f.broker.stats().some(row=>row.online&&row.pooled>=2))
  const get=(route,opts)=>request(f.port,domain,route,opts)
  const page=await get('/')
  assert.equal(page.status,200)
  assert.ok(page.body.includes('onsubmit'))
  const login=async token=>{
    const data=Buffer.from(JSON.stringify({token}))
    return get('/',{method:'POST',headers:{origin,'content-type':'application/json','content-length':data.length,'sec-fetch-site':'same-origin'},data})
  }
  const opened=await login(s.token)
  assert.equal(opened.status,204)
  const cookie=opened.headers['set-cookie'][0].split(';')[0]
  const home=await get('/',{headers:{cookie}})
  const handle=home.body.toString().match(/const handle = "(web\.[\w-]+)"/)[1]
  const session={token:handle,headers:{cookie,origin,'sec-fetch-site':'same-origin'}}
  assert.equal((await get('/app.js',{headers:{cookie}})).status,200)
  assert.equal((await get('/auth/session',session)).status,204)
  assert.equal((await get('/auth/activity',{...session,method:'POST'})).status,204)
  const grant=await get('/api/ws-ticket',{...session,method:'POST'})
  const browser=await websocket(f.port,{domain,cookie},'/api/events.mux?ticket='+JSON.parse(grant.body).ticket)
  const native=await websocket(f.port,{domain,token:s.token},'/api/events.host')
  f.cleanupTasks.push(()=>{browser.socket.destroy();native.socket.destroy()})
  assert.equal((await get('/auth/logout',{...session,method:'POST'})).status,204)
  assert.equal((await get('/auth/session',session)).status,401)
  await until(()=>browser.socket.destroyed)
  assert.equal(native.socket.destroyed,false)
  for(let i=0;i<5;i++)assert.equal((await login('invalid-fixture')).status,401)
  assert.equal((await login(s.token)).status,429)
  for(const route of ['/','/admin']){
    const local=await fetch(s.base+route,{method:'POST',headers:{origin:s.base,'content-type':'application/json'},body:JSON.stringify({token:s.token})})
    assert.equal(local.status,204)
  }
  assert.equal((await get('/api/host-state-access',{token:s.token})).status,200)
})

test('basic browser policy restricts methods, content sizes and response types',()=>{
  const {basicHttp,validateResponse}=require('../relay/basic-http.cjs')
  const policy=(url,method='POST',size=0)=>basicHttp({url,method,headers:{'content-type':'application/json','content-length':size}})
  for(const route of ['/','/admin/','/desktop/desktop.html','/index.html','/'+'A'.repeat(32)+'/admin']) {
    assert.equal(policy(route).requestBytes,2048)
    assert.throws(()=>policy(route,'POST',2049))
  }
  for(const route of ['/app.js','/auth/session','/auth/logout/','/auth/unknown','/unknown','/auth/activity?extra=1']) assert.throws(()=>policy(route))
  assert.throws(()=>policy('/auth/logout','GET'))
  assert.throws(()=>policy('/auth/activity','POST',1))
  const page=policy('/'+'A'.repeat(32),'GET')
  assert.throws(()=>validateResponse({method:'GET'},{statusCode:200,headers:{'content-type':'application/octet-stream'}},page))
})

test('basic extension resources accept bounded raster images and JSON only', () => {
  const { basicHttp, validateResponse } = require('../relay/basic-http.cjs')
  const req = { method:'GET',url:'/remote/api/extensions/resource?resourceId=icon',headers:{} }
  const policy = basicHttp(req)
  const check = (type, size=80, rule=policy) => validateResponse(req,{statusCode:200, headers:{'content-type':type,'content-length':size}},rule)
  check('image/png')
  check('application/json')
  assert.throws(() => check('image/png', 262145), { status:502 })
  for (const type of ['image/svg+xml','text/html','application/octet-stream']) assert.throws(() => check(type), {status:502})
  assert.throws(() => check('image/png',80,basicHttp({...req,url:'/remote/api/extensions/list'})), {status:502})
  assert.throws(() => basicHttp({method:'POST',url:'/remote/api/extensions/render',headers:{'content-length':65537}}), { status:413 })
})

// Production socket integration. A small burst and an intentionally slow cap
// make bypass, a second 100 KiB/s limiter, and per-socket budgets distinguishable.
for (const encrypted of [false, true]) test('shared grant pacing, full upload and response tail: '+(encrypted?'E2EE':'HTTP'), async t => {
  const f = await fixture(t, 1, { e2ee: encrypted, fairBandwidth: { perEntitlementBps: 600000, burstMs: 10 }, fileBytesPerSecond: 1024 })
  const [h] = f.hosts
  const call = async (route, opts = {}) => encrypted
    ? inner(await connectRelay(paired(f,h), {ca:cert,lookup:localLookup}),h,route,opts)
    : request(f.port,h.domain,route,{token:h.token,...opts})
  const data = crypto.randomBytes(256 * 1024)
  const start = performance.now()
  const [up,down] = await Promise.all([
    call('/fs/upload',{ method:'PUT',data,headers:{'content-length':data.length} }),
    call('/fs/download')
  ])
  const elapsed = performance.now() - start
  assert.equal(up.status,200)
  assert.equal(JSON.parse(up.body).hash,crypto.createHash('sha256').update(data).digest('hex'))
  assert.deepEqual(down.body,Buffer.alloc(128*1024,3))
  assert.ok(elapsed >= 605 && elapsed < 2350, 'combined duration '+elapsed)
  await until(() => f.broker.bandwidth.snapshot().openLeases === 0)
  const snapshot = f.broker.bandwidth.snapshot()
  assert.equal(snapshot.openEntitlements,1)
  assert.ok(snapshot.sentBytes >= data.length + down.body.length)
  assert.ok(snapshot.sentBytes < data.length + down.body.length + 20000)
  if (!encrypted) assert.ok(snapshot.priorities.bulk.sentBytes > data.length)
})
test('shared grant: ongoing download does not strand interactive requests or leak timers after disconnect', async t => {
  const f = await fixture(t, 2, { fairBandwidth: {perEntitlementBps: 60000,burstMs: 20} })
  const [a,b] = f.hosts
  const abort = new AbortController()
  const req = https.request({host:'127.0.0.1',port:f.port,ca:cert,path:'/fs/download',headers:{host:a.domain,authorization:'Bearer '+a.token},signal:abort.signal})
  req.on('error',()=>{})
  req.end()
  await until(()=>f.broker.bandwidth.snapshot().priorities.bulk.sentBytes>0)
  const small = await Promise.all([a,b].map(h=>request(f.port,h.domain,'/private',{token:h.token})))
  assert.deepEqual(small.map(r=>r.status),[200,200])
  abort.abort()
  await until(()=>f.broker.bandwidth.snapshot().openLeases===0)
  assert.equal(f.broker.bandwidth.snapshot().openEntitlements,2)
})

// Paired, loopback-only broker and host sockets. Measure user-visible response
// latency while both tenants upload and download against a shared per-grant cap.
for (const encrypted of [false,true]) test('mixed relay workloads: two tenants, interactive reads and duplex file traffic ' + (encrypted?'E2EE':'HTTP'),async t=>{
  const cap=512*1024, f=await fixture(t,2,{e2ee:encrypted,fairBandwidth:{perEntitlementBps:cap,burstMs:20}})
  const call=async (host,route,opts={})=>encrypted
    ? inner(await connectRelay(paired(f,host),{ca:cert,lookup:localLookup}),host,route,opts)
    : request(f.port,host.domain,route,{token:host.token,...opts})
  const upload=crypto.randomBytes(cap), hash=crypto.createHash('sha256').update(upload).digest('hex')
  const expected=Buffer.alloc(128*1024,3)
  const began=performance.now(), samples=[], durations=[]
  let finished=0
  async function files(host){
    await Promise.all([
      call(host,'/fs/upload',{method:'PUT',data:upload,headers:{'content-length':upload.length}}).then(res=>{
        assert.equal(res.status,200)
        assert.equal(JSON.parse(res.body).hash,hash)
      }),
      (async()=>{
        for(let i=0;i<4;i++){
          const res=await call(host,'/fs/download')
          assert.equal(res.status,200)
          assert.deepEqual(res.body,expected)
        }
      })()
    ])
    durations.push(performance.now()-began)
    finished++
  }
  async function interactive(){
    await until(()=>f.broker.bandwidth.snapshot().sentBytes>0)
    for(let i=0;i<20;i++){
      await Promise.all(f.hosts.map(async host=>{
        const start=performance.now()
        const res=await call(host,'/private')
        assert.equal(res.status,200)
        assert.equal(JSON.parse(res.body).owner,host.name)
        if(finished<2)samples.push(performance.now()-start)
      }))
      if(finished===2)break
      await new Promise(resolve=>setTimeout(resolve,45))
    }
  }
  await Promise.all([...f.hosts.map(files),interactive()])
  await until(()=>f.broker.bandwidth.snapshot().openLeases===0)
  assert.ok(samples.length>=10,'interactive traffic must overlap the transfers')
  samples.sort((a,b)=>a-b)
  const p=fraction=>Math.round(samples[Math.ceil(samples.length*fraction)-1])
  const speeds=durations.map(ms=>+(cap*2*8/ms/1000).toFixed(2))
  t.diagnostic(JSON.stringify({mode:encrypted?'E2EE':'HTTP',capBytesPerSecond:cap,duplexMbps:speeds,reads:samples.length,p50ms:p(.5),p95ms:p(.95),maxMs:p(1)}))
  assert.ok(durations.every(ms=>ms>1750 && ms<12000),'aggregate cap and forward progress')
})
