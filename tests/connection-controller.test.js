'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')
const code = fs.readFileSync(path.join(__dirname, '../public/network.js'), 'utf8')
const turn = () => new Promise(setImmediate)
const health = extra => ({ ok: true, service: 'dsh-remote', upstreamOk: true, upstreamCheckedAt: Date.now(), ...extra })

function fixture(fetcher, ticket = async () => 'fixture-ticket', monitorOptions = {}) {
  let now = 100000
  let seq = 0
  let generation = 1
  let enabled = true
  const timers = new Map(), calls = [], sockets = [], delivered = [], auth = [], polls = []
  class Socket {
    constructor(url) { this.url = new URL(url); sockets.push(this) }
    open() { this.onopen() }
    close() { this.closed = true }
    fail(code = 1006) { this.onclose({ code, reason: 'fixture' }) }
    frame(value) { this.onmessage({ data: JSON.stringify(value) }) }
  }
  const ctx = vm.createContext({
    module: { exports: {} }, URL, AbortController, crypto: require('node:crypto').webcrypto,
    Date: { now: () => now }, setTimeout(fn, ms) { timers.set(++seq, { fn, ms, at: now + ms }); return seq },
    clearTimeout(id) { timers.delete(id) },
    async fetch(url, options) {
      calls.push({ url: new URL(url), options })
      return fetcher ? fetcher(new URL(url), options) : new Response(null, { status: 204 })
    }
  })
  vm.runInContext(code, ctx)
  const api = ctx.module.exports
  const capture = () => {
    const g = generation
    return { server: 'https://fixture.invalid', token: 'local-fixture', valid: () => g === generation }
  }
  const pollUrl = connection => connection.server + '/api/events.poll'
  const monitor = new api.ConnectionMonitor({
    capture, online: () => true,
    healthUrl: (c, probe) => c.server + '/health?probe=' + probe, changed() {},
    ...monitorOptions
  })
  const streams = new api.RealtimeStreams({
    Socket, capture, enabled: () => enabled,
    ticket, scope: () => ({ client: 'web', id: 'fixture' }),
    pollUrl, headers: () => ({}), continuity: () => true,
    auth: (_, value) => auth.push(value), frame: (kind, frame) => delivered.push({ kind, frame }),
    pollStarted() {}, changed() {}, opened() {},
    poll: (kind, signal) => { polls.push({ kind, signal }); return new Promise(() => {}) }
  })
  return {
    api, monitor, streams, calls, sockets, auth, polls, delivered,
    setEnabled: value => { enabled = value },
    nextIdentity: () => { generation++ },
    async advance(ms) {
      now += ms
      for (const [id, timer] of [...timers]) {
        if (timer.at <= now && timers.delete(id)) timer.fn()
      }
      await turn()
    },
    snapshot(sync) {
      const { channels } = streams
      return monitor.snapshot({ configured: true, online: true,
        channels: { mux: channels.mux.link, host: channels.host.link }, syncing: sync })
    }
  }
}

test('cold-start liveness publishes before delayed upstream and makes 503 distinct from no response', async () => {
  let complete
  const f = fixture(url => url.search.includes('live')
    ? Response.json(health({ upstreamOk: false, upstreamReachable: false, upstreamCheckedAt: 0 }))
    : new Promise(resolve => { complete = resolve }))
  const check = f.monitor.check()
  assert.equal(f.monitor.check(), check)
  await turn()
  assert.equal(f.snapshot().links.gateway.state, 'ok')
  assert.equal(f.snapshot().primary, 'checking')
  complete(Response.json(health({ upstreamOk: false, upstreamReachable: true, upstreamStatus: 503 })))
  await check
  assert.equal(f.snapshot().primary, 'dshDegraded')
  assert.equal(f.snapshot().links.dsh.code, 'DSH_HTTP_503')
})

test('healthy snapshots avoid a second health request and loss is confirmed in order', async () => {
  let healthy = true
  let checkedAt = 100
  const f = fixture(url => {
    const sample = { upstreamCheckedAt: ++checkedAt }
    if (url.search.includes('live') && !healthy) {
      Object.assign(sample, { upstreamOk: false, upstreamReachable: false, upstreamCode: 'DSH_PROBE_TIMEOUT' })
    }
    return Response.json(health(sample))
  })
  await f.monitor.check({ fresh: false })
  assert.deepEqual(f.calls.map(call => call.url.search), ['?probe=live'])
  healthy = false
  await f.monitor.check({ fresh: false })
  assert.deepEqual(f.calls.map(call => call.url.search), ['?probe=live', '?probe=live', '?probe=fresh'])
  assert.equal(f.snapshot().links.dsh.state, 'ok')
})

test('an explicit fresh check still runs if a lightweight round is finishing authentication', async () => {
  let finishAuth
  const f = fixture(url => url.pathname === '/api/events.poll'
    ? new Promise(resolve => { finishAuth = resolve })
    : Response.json(health()), undefined, {
      pollUrl: c => c.server + '/api/events.poll',
      headers: () => ({})
    })
  const lightweight = f.monitor.check({ fresh: false })
  await turn()
  const healthProbes = () => f.calls.map(call => call.url.searchParams.get('probe')).filter(Boolean)
  assert.deepEqual(healthProbes(), ['live'])
  const explicit = f.monitor.check()
  finishAuth(Response.json({ kind: 'mux', check: true, ok: true }))
  await lightweight
  await explicit
  assert.deepEqual(healthProbes(), ['live', 'live', 'fresh'])
})

test('stale health cannot publish after a switch; two failed rounds without proof mark gateway unreachable', async () => {
  let settleOld
  let hold = true
  const f = fixture(url => hold && url.search.includes('fresh') ? new Promise(resolve => { settleOld = resolve }) :
    new Response(null, { status: 504 }))
  const old = f.monitor.check()
  await turn()
  f.nextIdentity()
  hold = false
  await f.monitor.check()
  assert.equal(f.snapshot().primary, 'checking')
  await f.advance(15000)
  await f.monitor.check()
  assert.equal(f.snapshot().primary, 'gatewayOffline')
  settleOld(Response.json(health()))
  assert.equal(await old, null)
  assert.equal(f.snapshot().primary, 'gatewayOffline')
})

test('healthy realtime survives delayed history; explicit authentication results retain their own codes', async () => {
  const f = fixture(() => Response.json(health()))
  await f.monitor.check()
  f.streams.repair()
  await turn()
  for (const ws of f.sockets) ws.open()
  const snapshot = f.snapshot({ state: 'checking' })
  assert.equal(snapshot.primary, 'online')
  assert.equal(snapshot.links.sync.state, 'checking')
  f.monitor.observeAuth(f.monitor.current().connection, 426)
  assert.equal(f.snapshot().primary, 'pairing')
  assert.equal(f.snapshot().links.auth.code, 'PAIRING_REQUIRED')
  f.streams.reset()
})

test('brief or unverified WS failure keeps the healthy channel and requires a usable poll before fallback', async () => {
  const f = fixture(() => Response.json({}, { status: 503 }))
  f.streams.repair()
  await turn()
  const [mux, host] = f.sockets
  mux.open()
  host.fail(1008)
  assert.equal(f.streams.channels.host.link.closeCode, 1008)
  f.streams.repair()
  assert.equal(f.sockets.length, 2, 'a scheduled retry cannot be bypassed')
  await f.advance(2200)
  f.sockets.at(-1).fail()
  await f.advance(3900)
  f.sockets.at(-1).fail()
  assert.equal(f.calls.length, 0, 'three rapid closures do not suffice')
  await f.advance(8000)
  f.sockets.at(-1).fail()
  await turn()
  assert.equal(f.streams.isPolling('host'), false)
  assert.equal(f.streams.channels.host.link.code, 'POLL_HTTP_503')
  assert.equal(f.streams.channels.mux.socket, mux)
  assert.equal(mux.closed, undefined)
  f.streams.reset()
})

test('fallback and small-frame restoration affect only the failed channel', async () => {
  const f = fixture(url => url.searchParams.has('wsProbe') ? new Response(null, { status: 204 }) :
    Response.json({ ok: true, kind: url.searchParams.get('kind'), check: true }))
  f.streams.repair()
  await turn()
  const [mux, firstHost] = f.sockets
  mux.open()
  firstHost.fail()
  await f.advance(2200)
  f.sockets.at(-1).fail()
  await f.advance(4000)
  f.sockets.at(-1).fail()
  await f.advance(8000)
  f.sockets.at(-1).fail()
  await turn()
  assert.equal(f.streams.isPolling('host'), true)
  assert.equal(f.streams.isPolling('mux'), false)
  assert.deepEqual(f.polls.map(poll => poll.kind), ['host'])
  assert.equal(f.sockets[0], mux)
  await f.advance(37000)
  const candidate = f.sockets.at(-1)
  candidate.open()
  await turn()
  const verify = f.calls.at(-1).url
  assert.equal(verify.searchParams.get('kind'), 'host')
  candidate.frame({ type: 'relay/ws-probe', nonce: 'wrong' })
  assert.equal(f.streams.isPolling('host'), true, 'HTTP 204 and a mismatched nonce leave polling active')
  const epochs=[]
  f.streams.options.streamEpoch=(kind,epoch)=>epochs.push([kind,epoch,f.delivered.length])
  candidate.frame({type:'remote/events-epoch',kind:'host',epoch:'new-host'})
  candidate.frame({ payload: { type: 'test' } })
  assert.deepEqual(epochs,[])
  candidate.frame({ type: 'relay/ws-probe', nonce: verify.searchParams.get('wsProbe') })
  assert.deepEqual(epochs,[['host','new-host',0]])
  assert.equal(f.streams.isPolling('host'), false)
  assert.equal(f.polls[0].signal.aborted, true)
  assert.deepEqual(JSON.parse(JSON.stringify(f.delivered)), [{ kind: 'host', frame: { payload: { type: 'test' } } }])
  assert.equal(mux.closed, undefined)
  f.streams.reset()
})

test('foreground continuity keeps the verified socket and replaces only the stale socket', async () => {
  const f = fixture()
  f.streams.repair()
  await turn()
  const [mux, host] = f.sockets
  mux.open()
  host.open()
  f.setEnabled(false)
  f.streams.suspend()
  f.setEnabled(true)
  f.streams.resume()
  f.streams.repair()
  await turn()
  assert.equal(f.calls.length, 2)
  const muxProbe = f.calls.find(({ url }) => url.searchParams.get('kind') === 'mux').url
  mux.frame({ type: 'relay/ws-probe', nonce: muxProbe.searchParams.get('wsProbe') })
  await f.advance(6100)
  assert.equal(mux.closed, undefined)
  assert.equal(host.closed, true)
  assert.equal(f.sockets.length, 3)
  assert.equal(f.sockets[2].url.pathname, '/api/events.host')
  assert.equal(f.streams.isPolling('host'), false)
  f.streams.reset()
})

test('legacy ticket absence permits a legacy handshake, while explicit rejection stays an auth error', async () => {
  const unavailable = fixture(undefined, async () => {
    throw Object.assign(Error('legacy fixture'), { status: 404, unsupported: true })
  })
  await unavailable.streams.open('mux')
  assert.equal(unavailable.sockets[0].url.searchParams.has('ticket'), false)
  assert.equal(unavailable.sockets[0].url.searchParams.get('token'), 'local-fixture')
  unavailable.streams.reset()

  const rejected = fixture(undefined, async () => {
    throw Object.assign(Error('pairing fixture'), { status: 426 })
  })
  await rejected.streams.open('mux')
  assert.equal(rejected.sockets.length, 0)
  assert.equal(rejected.streams.isPolling('mux'), false)
  assert.deepEqual(rejected.auth, [426])
  rejected.streams.reset()
})
