'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const project = join(__dirname, '../harmonyos-next/entry/src/main/ets')
const read = name => readFileSync(join(project, name), 'utf8')
const moduleUrl = source => 'data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source))
const load = name => import(moduleUrl(read(name)))
const nextTurn = () => new Promise(resolve => setImmediate(resolve))

let feedFactory
/** 在 Function 作用域里展开 NetworkPolicy / HostEventResume 的纯函数，EventFeed 源码去掉 import 后可直接实例化。 */
async function loadFeed() {
  if (feedFactory) return feedFactory
  const [policy, resume] = await Promise.all([load('services/NetworkPolicy.ets'), load('services/HostEventResume.ets')])
  const shim = Object.entries(policy)
    .filter(([, value]) => typeof value === 'function' || typeof value === 'string')
    .map(([name]) => `const ${name} = __policy.${name};`).join('\n') +
    '\nconst hostEventPosition = __resume.hostEventPosition;'
  const source = read('services/EventFeed.ets').replace(/^import\b[\s\S]*?;\r?\n/gm, '').replace(/\bexport /g, '')
  // Gateway 是 Function 作用域的形参：`use` 在每次用例里把它换成该用例的假网关类。
  const box = Function('Gateway', '__policy', '__resume',
    shim + '\n' + stripTypeScriptTypes(source) +
      '\nreturn { use: (impl) => { Gateway = impl; return EventFeed } }')(null, policy, resume)
  feedFactory = impl => box.use(impl)
  return feedFactory
}

function fakeGateway(options = {}) {
  const calls = { sockets: [], polls: [], streams: [], closed: 0 }
  class Gateway {
    constructor(connection, policy) {
      this.connection = connection
      this.policy = policy
    }
    adoptEventCapabilities() {}
    setPolicy() {}
    async eventSocket(kind) {
      calls.sockets.push(kind)
      if (options.failSocket) throw new Error('fixture socket down')
      return { route: '/api/events.' + kind, headers: {} }
    }
    relayEventSocket() {
      return {
        run(opened, receive) {
          opened()
          for (const frame of options.relayFrames || []) receive(JSON.stringify(frame))
          return Promise.resolve()
        },
        close() {}
      }
    }
    poll(kind, since, epoch, wait, pending) {
      calls.polls.push([kind, since, epoch, wait, pending === true])
      return options.poll ? options.poll(kind) : Promise.resolve({ latestSeq: 0, events: [], epoch: '' })
    }
    startEventStream() {
      calls.streams.push('start')
      return () => {}
    }
    close() { calls.closed += 1 }
  }
  return { Gateway, calls }
}

function newFeed(build, channel, options, captured) {
  const fake = fakeGateway(options)
  const origin = { connection: {}, wsReplayReady: false, supportsEventStream: options.supportsEventStream === true,
    relayPairing: undefined }
  const Feed = build(fake.Gateway)
  const feed = new Feed(origin, channel, batch => captured.batches.push(batch),
    mode => captured.modes.push(mode), undefined, options.networkMode || 'auto')
  feed.pause = options.pause || (() => new Promise(() => {}))
  return { feed, calls: fake.calls }
}

test('HarmonyOS network modes normalize persisted values and only change client parameters', async () => {
  const policy = await load('services/NetworkPolicy.ets')
  for (const value of ['auto', 'weak', 'normal']) assert.equal(policy.validNetworkMode(value), true)
  for (const value of ['', 'AUTO', 'Weak', 'weak ', 'off', 'fast', undefined, null, 0]) {
    assert.equal(policy.validNetworkMode(value), false, String(value) + ' must be rejected')
  }
  assert.equal(policy.readNetworkMode('weak'), 'weak')
  assert.equal(policy.readNetworkMode('normal'), 'normal')
  assert.equal(policy.readNetworkMode('auto'), 'auto')
  for (const value of ['unexpected', '', undefined, null]) assert.equal(policy.readNetworkMode(value), 'auto')

  const normal = policy.networkPolicy('normal')
  const weak = policy.networkPolicy('weak')
  assert.equal(normal.mode, 'normal')
  assert.equal(normal.configured, 'normal')
  assert.equal(weak.mode, 'weak')
  assert.equal(weak.configured, 'weak')
  assert.ok(weak.historyPageSize < normal.historyPageSize, 'weak mode reads smaller history pages')
  assert.ok(weak.httpReadTimeout > normal.httpReadTimeout, 'weak mode tolerates slower reads')
  assert.ok(weak.historyReadTimeout > normal.historyReadTimeout)
  assert.ok(weak.connectTimeout > normal.connectTimeout)
  assert.ok(weak.handshakeTimeout > normal.handshakeTimeout)
  assert.ok(weak.relayHandshakeTimeout > normal.relayHandshakeTimeout)
  assert.ok(weak.probeTimeout > normal.probeTimeout)
  assert.ok(weak.pollReadSlack > normal.pollReadSlack)
  assert.ok(weak.pollBackoffCap > normal.pollBackoffCap, 'weak mode relaxes the retry cap')
  assert.ok(weak.socketRetryCap > normal.socketRetryCap)
  assert.ok(weak.pollWait < normal.pollWait)
  assert.equal(normal.eventStream, false)
  assert.equal(weak.eventStream, true)

  // 自动档只在出现失败后使用弱网参数，显式档位不受失败影响。
  assert.equal(policy.networkPolicy('auto').mode, 'normal')
  assert.equal(policy.networkPolicy('auto', true).mode, 'weak')
  assert.equal(policy.networkPolicy('normal', true).mode, 'normal')
  assert.equal(policy.networkPolicy('weak', false).mode, 'weak')

  // 参数只影响本机节奏，不新增协议字段或应用层心跳。
  const fields = Object.keys(normal)
  for (const forbidden of ['url', 'route', 'method', 'heartbeat', 'ping', 'protocol', 'path']) {
    assert.ok(!fields.includes(forbidden), 'policy must not carry protocol fields: ' + forbidden)
  }
  const policySource = read('services/NetworkPolicy.ets')
  assert.ok(!/from '@kit/.test(policySource), 'NetworkPolicy must stay loadable without @kit imports')
  assert.ok(!/heartbeat|\bping\b/i.test(policySource.replace(/\/\/.*$/gm, '')), 'no application-level heartbeat')

  assert.equal(policy.networkModeLabel('auto'), '自动')
  assert.equal(policy.networkModeLabel('weak'), '弱网')
  assert.equal(policy.networkModeLabel('normal'), '标准')
  assert.match(policy.networkPolicyHint(weak), /历史每页 20 条/)
  assert.match(policy.networkPolicyHint(normal), /历史每页 40 条/)
  assert.notEqual(policy.networkPolicyHint(weak), policy.networkPolicyHint(normal))
})

test('HarmonyOS SSE parser handles comments, multi-line data and frames split across packets', async () => {
  const { SseDecoder, decodeSseText } = await load('services/NetworkPolicy.ets')
  assert.deepEqual(decodeSseText(':connected\n\n:hb\n\n'), [], 'comments and heartbeats are not frames')
  assert.deepEqual(decodeSseText('event: batch\ndata: {"ok":true}\n\n'),
    [{ event: 'batch', data: '{"ok":true}' }])
  assert.deepEqual(decodeSseText('data: first\ndata: second\n\n'),
    [{ event: 'message', data: 'first\nsecond' }])
  assert.deepEqual(decodeSseText('event: error\ndata: {"error":"bad-since"}\n\n'),
    [{ event: 'error', data: '{"error":"bad-since"}' }])
  assert.deepEqual(decodeSseText('data:\n\n'), [{ event: 'message', data: '' }])
  assert.deepEqual(decodeSseText('id: 7\ndata: x\n\n'), [{ event: 'message', data: 'x', id: '7' }])
  assert.deepEqual(decodeSseText('retry: 1000\ndata: y\n\n'), [{ event: 'message', data: 'y' }], 'retry is ignored')
  assert.deepEqual(decodeSseText('data: tail-without-blank-line'), [], 'an unfinished frame waits for the blank line')
  assert.deepEqual(decodeSseText('\uFEFF:connected\n\n'), [], 'a BOM before the first comment is ignored')

  const decoder = new SseDecoder()
  assert.deepEqual(decoder.push('event: ba'), [], 'a partial field name is buffered')
  assert.deepEqual(decoder.push('tch\ndata: {"latestSeq":'), [], 'a partial JSON value is buffered')
  assert.deepEqual(decoder.push('12}\n'), [], 'the frame still waits for the terminating blank line')
  assert.deepEqual(decoder.push('\n'), [{ event: 'batch', data: '{"latestSeq":12}' }],
    'a blank line ends the frame even when it arrives in its own packet')
  assert.deepEqual(decoder.push('data: 1\r\n\r\n'), [{ event: 'message', data: '1' }])

  const crlf = new SseDecoder()
  assert.deepEqual(crlf.push('data: 1\r'), [], 'a trailing CR may be half of a CRLF split across packets')
  assert.deepEqual(crlf.push('\n\r\n'), [{ event: 'message', data: '1' }])

  // 超长无分隔缓冲会被丢弃，避免异常对端造成无界内存增长。
  const flood = new SseDecoder()
  assert.deepEqual(flood.push('data: ' + 'x'.repeat(300 * 1024)), [])
  assert.deepEqual(flood.push('\n\n'), [])
})

test('HarmonyOS cursor resyncs on reset, truncation, sequence rollback and epoch change', async () => {
  const policy = await load('services/NetworkPolicy.ets')
  assert.equal(policy.streamGap(12, 'e1', false, false, 10, 'e1'), false)
  assert.equal(policy.streamGap(5, 'e1', false, false, 10, 'e1'), true, 'sequence rollback resyncs')
  assert.equal(policy.streamGap(12, 'e2', false, false, 10, 'e1'), true, 'epoch change resyncs')
  assert.equal(policy.streamGap(12, 'e1', true, false, 10, 'e1'), true)
  assert.equal(policy.streamGap(12, 'e1', false, true, 10, 'e1'), true)
  assert.equal(policy.streamGap(12, '', false, false, 10, 'e1'), false, 'an old gateway without epoch is not a change')
  assert.equal(policy.streamGap(12, 'e1', false, false, 10, ''), false, 'the first request has no local epoch')

  assert.equal(policy.generationCurrent(4, 4), true)
  assert.equal(policy.generationCurrent(4, 3), false)

  assert.equal(policy.pendingCatchUpWanted('mux', 1, true), true)
  assert.equal(policy.pendingCatchUpWanted('mux', 2, true), false)
  assert.equal(policy.pendingCatchUpWanted('host', 1, true), false)
  assert.equal(policy.pendingCatchUpWanted('mux', 1, false), false)

  assert.equal(policy.streamAttemptAllowed(policy.networkPolicy('weak'), true), true)
  assert.equal(policy.streamAttemptAllowed(policy.networkPolicy('weak'), false), false)
  assert.equal(policy.streamAttemptAllowed(policy.networkPolicy('normal'), true), false)

  // 退避上限：标准档 1.5s 起步，弱网档可放宽；封顶后才允许更长的等待。
  assert.equal(policy.socketRetryDelay(1, policy.networkPolicy('normal'), 0), 1200)
  assert.equal(policy.socketRetryDelay(1, policy.networkPolicy('normal'), 1), 1800)
  assert.ok(policy.socketRetryDelay(9, policy.networkPolicy('weak'), 1) <=
    policy.networkPolicy('weak').socketRetryCap)
  assert.ok(policy.socketRetryDelay(9, policy.networkPolicy('weak'), 1) >
    policy.socketRetryDelay(9, policy.networkPolicy('normal'), 1))
  let backoff = 0
  const weak = policy.networkPolicy('weak')
  for (let index = 0; index < 20; index += 1) backoff = policy.pollBackoffDelay(backoff, weak)
  assert.equal(backoff, weak.pollBackoffCap)
  assert.equal(policy.pollWaitFor(policy.networkPolicy('normal'), 60000), 25000)
  assert.equal(policy.pollWaitFor(policy.networkPolicy('weak'), 60000), 20000)
  assert.equal(policy.pollWaitFor(policy.networkPolicy('weak'), 500), 500)
})

test('HarmonyOS feed applies incremental pages with one cursor and drops stale generations', async () => {
  const Feed = await loadFeed()
  const captured = { batches: [], modes: [] }
  const { feed } = newFeed(Feed, 'mux', {}, captured)
  feed.freshPoll = true
  feed.since = 0
  feed.epoch = ''

  feed.applyPage({ latestSeq: 5, epoch: 'e1', events: [] }, feed.generation, false)
  assert.equal(captured.batches.length, 1)
  assert.equal(captured.batches[0].reset, true)
  assert.equal(captured.batches[0].live, false, 'a reset baseline is not a live delta')
  assert.equal(feed.since, 5)
  assert.equal(feed.epoch, 'e1')
  assert.equal(feed.freshPoll, false)

  const event = { seq: 6, event: { type: 'assistant/delta', payload: { type: 'assistant/delta' } } }
  feed.applyPage({ latestSeq: 6, epoch: 'e1', events: [event] }, feed.generation, false)
  assert.equal(captured.batches.length, 2)
  assert.equal(captured.batches[1].reset, false)
  assert.equal(captured.batches[1].live, true)
  assert.equal(captured.batches[1].frames.length, 1)

  feed.applyPage({ latestSeq: 9, epoch: 'e2', events: [] }, feed.generation, false)
  assert.equal(captured.batches[2].reset, true, 'epoch change resyncs with a baseline')
  assert.equal(feed.epoch, 'e2')

  feed.applyPage({ latestSeq: 8, epoch: 'e2', truncated: true, events: [] }, feed.generation, false)
  assert.equal(captured.batches[3].reset, true, 'truncation resyncs')

  const stale = feed.generation
  feed.generation += 1
  const count = captured.batches.length
  feed.applyPage({ latestSeq: 20, epoch: 'e2', events: [event] }, stale, false)
  assert.equal(captured.batches.length, count, 'a page from an older generation is ignored')

  // mux 的 pending=1 快照是独立的 pending-only 批次，不推进执行帧。
  const approval = { payload: { type: 'approval/requested', approvalId: 'a1', sessionId: 's' } }
  feed.applyPage({ latestSeq: 9, epoch: 'e2', pending: [approval], events: [] }, feed.generation, false)
  const pendingBatch = captured.batches[captured.batches.length - 1]
  assert.deepEqual(pendingBatch, { frames: [], baseline: [approval], reset: true,
    pendingSnapshot: true, pendingOnly: true, resync: false })

  const host = { batches: [], modes: [] }
  const hostFeed = newFeed(Feed, 'host', {}, host)
  hostFeed.feed.freshPoll = false
  hostFeed.feed.since = 5
  hostFeed.feed.epoch = 'e1'
  hostFeed.feed.applyPage({ latestSeq: 9, epoch: 'e1', pending: [approval], events: [] }, hostFeed.feed.generation, false)
  assert.deepEqual(host.batches, [], 'pending snapshots belong to mux; host pages stay live-only')
})

test('HarmonyOS suspends feeds in the background and resumes them with the same cursor', async () => {
  const Feed = await loadFeed()
  const captured = { batches: [], modes: [] }
  const { feed, calls } = newFeed(Feed, 'mux', {}, captured)
  feed.since = 42
  feed.epoch = 'epoch-1'
  feed.freshPoll = false
  const before = feed.generation

  feed.suspend()
  assert.equal(feed.suspended, true)
  assert.equal(feed.generation, before + 1, 'suspending invalidates callbacks from the old transport')
  assert.ok(calls.closed > 0, 'suspending closes the event reader')
  assert.equal(feed.since, 42, 'backgrounding must not clear the cursor')
  assert.equal(feed.epoch, 'epoch-1')
  feed.applyPage({ latestSeq: 43, epoch: 'epoch-1', events: [] }, before, false)
  assert.deepEqual(captured.batches, [], 'late pages cannot reach the UI while suspended')

  feed.suspend()
  assert.equal(feed.generation, before + 1, 'a repeated suspend is a no-op')

  feed.failures = 3
  feed.degraded = true
  feed.resume()
  assert.equal(feed.suspended, false)
  assert.equal(feed.failures, 0, 'foreground resume retries the WebSocket instead of staying on polling')
  assert.equal(feed.degraded, false)
  assert.equal(feed.since, 42, 'foreground resume keeps the same cursor')
  assert.equal(feed.epoch, 'epoch-1')
  assert.ok(feed.generation > before + 1)

  feed.stop()
  assert.equal(feed.stopped, true)
})

test('HarmonyOS mux and host recover independently and keep their own cursors', async () => {
  const Feed = await loadFeed()
  const muxCaptured = { batches: [], modes: [] }
  const hostCaptured = { batches: [], modes: [] }
  const mux = newFeed(Feed, 'mux', { failSocket: true, poll: () => Promise.resolve({
    latestSeq: 0, events: [], pending: [], epoch: '' }) }, muxCaptured)
  const host = newFeed(Feed, 'host', { relayFrames: [{ payload: { type: 'host/session-status', sessionId: 's',
    running: true } }] }, hostCaptured)
  void mux.feed.run()
  void host.feed.run()
  await nextTurn()
  await nextTurn()
  try {
    assert.ok(hostCaptured.modes.includes('socket'), 'the host channel reaches the socket state')
    assert.ok(muxCaptured.modes.includes('retrying'), 'the failed mux channel retries on its own')
    assert.ok(hostCaptured.batches.some(batch => batch.reset === true), 'the host channel still syncs its baseline')
    assert.equal(mux.feed.since, 0, 'a failed mux socket does not advance the mux cursor')
    assert.ok(!muxCaptured.modes.includes('socket'))
  } finally {
    mux.feed.stop()
    host.feed.stop()
  }
})

test('HarmonyOS event recovery sends no application heartbeat and keeps the SSE/poll contract', async () => {
  const feed = read('services/EventFeed.ets')
  const gateway = read('services/Gateway.ets')
  const index = read('pages/Index.ets')

  // 不发送应用层心跳：只保留传输层 RFC6455 ping 配置，没有客户端业务心跳消息。
  assert.ok(!/\.send\(/.test(feed), 'EventFeed must not send application messages')
  assert.ok(!/'ping'|"ping"|heartbeat|keepalive/i.test(feed.replace(/\/\/.*$/gm, '')),
    'EventFeed must not invent an application heartbeat')
  assert.match(feed, /pingInterval: 30, pongTimeout: 30/, 'the WebSocket transport ping config stays intact')

  // SSE：仅直连、能力下发时才接入；帧用 requestInStream 解析，不重复握手。
  assert.match(gateway, /requestInStream\(/, 'the SSE transport must use requestInStream')
  assert.match(gateway, /\/api\/events\.stream\?kind=/)
  assert.match(gateway, /text\/event-stream/)
  assert.match(gateway, /SseDecoder/)
  assert.match(gateway, /capabilities\?\.eventsStream/)
  assert.match(gateway, /get supportsEventStream\(\): boolean \{/)
  assert.match(gateway, /this\.relay === undefined/, 'relay keeps the existing WS/poll implementation')
  assert.match(feed, /streamAttemptAllowed\(/)
  assert.match(feed, /startEventStream\(/)

  // 首次重连空窗补查仍待处理请求：mux + pending=1。
  assert.match(gateway, /&pending=1/)
  assert.match(feed, /pendingCatchUpWanted\(/)
  assert.match(feed, /poll\('mux', this\.since, this\.epoch, 0, true\)/)
  assert.match(feed, /page\.pending/)
  assert.match(feed, /pendingSnapshot: true,\s*\n\s*pendingOnly: true/)

  // 旧连接迟到事件：所有回调先校验 generation，epoch/reset 由同一游标判定。
  assert.match(feed, /private stale\(generation: number\): boolean/)
  assert.match(feed, /generationCurrent\(/)
  assert.match(feed, /if \(this\.stale\(generation\)\) return/)
  assert.match(feed, /streamGap\(/)
  assert.match(feed, /this\.epoch = page\.epoch \?\? ''/)

  // 退后台挂起、回前台恢复；不在 onPageHide 粗暴清空游标。
  assert.match(index, /onPageShow\(\)[\s\S]*?this\.resumeFeeds\(\)/)
  assert.match(index, /onPageHide\(\)[\s\S]*?this\.suspendFeeds\(\)/)
  assert.match(index, /private resumeFeeds\(\): void/)
  assert.match(index, /private suspendFeeds\(\): void/)
  assert.ok(!/onPageHide\(\)[\s\S]{0,1200}?this\.stopFeeds\(\)/.test(index), 'onPageHide must not stop the feeds')
  assert.match(feed, /suspend\(\): void/)
  assert.match(feed, /resume\(\): void/)

  // 弱网档位接入 Index/Gateway/EventFeed，协议端点保持主线契约不变。
  assert.match(index, /@StorageProp\(NETWORK_MODE_KEY\)/)
  assert.match(index, /this\.currentPolicy\(\)/)
  assert.match(index, /new EventFeed\(gateway, 'mux'[\s\S]*?mode\)/)
  assert.match(index, /new EventFeed\(gateway, 'host'[\s\S]*?mode\)/)
  assert.match(gateway, /maxMessages: this\.policy\.historyPageSize/)
  assert.match(gateway, /this\.policy\.handshakeTimeout/)
  assert.match(gateway, /'\/api\/events\.poll\?kind='/)
  assert.match(gateway, /'\/api\/events\.' \+ kind/)
  assert.match(read('components/ConnectionStatusPage.ets'), /id\('network_mode_auto'\)/)
  assert.match(read('components/ConnectionStatusPage.ets'), /id\('network_mode_weak'\)/)
  assert.match(read('components/ConnectionStatusPage.ets'), /id\('network_mode_normal'\)/)
  assert.match(read('services/NetworkPolicyStore.ets'), /preferences\.getPreferences/)
})
