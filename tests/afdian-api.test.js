'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { createAfdianApi } = require('../relay/afdian-api.cjs')

const config = { userId: 'fake-user', token: 'fake-token' }
const order = { out_trade_no: '00012345678901234567890', status: 1, extra: { items: ['sample'] } }
const other = { out_trade_no: order.out_trade_no + '1', status: 2 }
const api = (fetchImpl, timeoutMs) => createAfdianApi({ ...config, fetchImpl, timeoutMs })
const success = list => Response.json({ ec: 200, data: { list, debug: 'private' } })

test('getOrder signs the exact JSON params and matches the entire string including leading zeros', async t => {
  t.mock.method(Date, 'now', () => 1700000000999)
  let call
  const client = api((url, options) => {
    call = { url, ...options }
    return success([other, order])
  })
  assert.deepEqual(await client.getOrder(order.out_trade_no), order)
  assert.equal(call.url, 'https://afdian.com/api/open/query-order')
  assert.equal(call.method, 'POST')
  assert.equal(call.redirect, 'error')
  assert.equal(call.headers['Content-Type'], 'application/json')
  assert.deepEqual(JSON.parse(call.body), {
    user_id: 'fake-user', ts: 1700000000, params: '{"page":1,"out_trade_no":"00012345678901234567890"}',
    sign: 'e130c67226692e2f73ab17d3458c899a'
  })
  assert.equal(await client.getOrder('12345678901234567890'), null)
  assert.equal(await api(() => success([])).getOrder('123'), null)
})

test('ping and pagination send signed POSTs and omit envelope metadata', async () => {
  const calls = []
  const client = api((url, options) => {
    calls.push({ url, ...options })
    return success([order, other])
  })
  assert.equal(await client.ping(), true)
  assert.deepEqual(await client.listOrders(), [order, other])
  assert.deepEqual(await client.listOrders(3), [order, other])
  assert.equal(calls.length, 3)
  for (const [i, call] of calls.entries()) {
    assert.equal(call.url, 'https://afdian.com/api/open/' + (i ? 'query-order' : 'ping'))
    assert.equal(call.method, 'POST')
    assert.equal(call.redirect, 'error')
    const { params, ts, sign } = JSON.parse(call.body)
    assert.equal(params, ['{"page":1}', '{"page":1}', '{"page":3}'][i])
    assert.equal(sign, createHash('md5').update(`fake-tokenparams${params}ts${ts}user_idfake-user`).digest('hex'))
  }
})

test('invalid configuration, multi-order queries and invalid pages never reach fetch', async () => {
  let count = 0
  const fetchImpl = () => { count++ }
  for (const invalid of [{ token: ' ' }, { userId: '' }, { timeoutMs: 0 }, { timeoutMs: Infinity }, { fetchImpl: null }]) {
    assert.throws(() => createAfdianApi({ ...config, fetchImpl, ...invalid }), /AFDIAN_INVALID_CONFIG/)
  }
  const client = api(fetchImpl)
  for (const id of ['', ' ', '1,2', '1\n', 123, null]) await assert.rejects(client.getOrder(id), /AFDIAN_INVALID_ORDER/)
  for (const page of [0, -1, 1.1, '1', NaN]) await assert.rejects(client.listOrders(page), /AFDIAN_INVALID_PAGE/)
  assert.equal(count, 0)
})

test('transport, redirect, HTTP, JSON and API failures discard sensitive details', async () => {
  const secret = 'fake-token fake-user private-debug ' + order.out_trade_no
  for (const fetchImpl of [
    async () => { throw new Error(secret) },
    () => Response.redirect('https://example.invalid/'),
    () => Object.assign(Object.create(null), { redirected: true, ok: true, body: success([]).body, headers: new Headers() }),
    () => new Response(secret, { status: 503 }),
    () => new Response(secret),
    () => Response.json({ ec: 400, em: secret, data: { list: [order], debug: secret } }),
    () => new Response(new ReadableStream({ start(c) { c.error(new Error(secret)) } }))
  ]) {
    await assert.rejects(api(fetchImpl).getOrder(order.out_trade_no), error => {
      assert.equal(error.message, 'AFDIAN_REQUEST_FAILED')
      assert.equal(error.cause, undefined)
      assert.doesNotMatch(error.stack, /fake-token|fake-user|private-debug|000123456789/)
      return true
    })
  }
})

test('malformed lists are errors, distinct from a missing order', async () => {
  for (const list of [undefined, {}, [null], [{}], [{ out_trade_no: 123 }]]) {
    await assert.rejects(api(() => success(list)).getOrder('123'), /AFDIAN_INVALID_RESPONSE/)
  }
})

test('response limit checks declared and streamed byte sizes and cancels unread data', async () => {
  for (const declared of [true, false]) {
    let cancelled = false
    const body = new ReadableStream({
      start(c) {
        c.enqueue(Buffer.from('{"ec":200,"data":"'))
        if (!declared) c.enqueue(Buffer.from('测'.repeat(350000)))
        c.enqueue(Buffer.from('"}'))
      },
      cancel() { cancelled = true }
    })
    const headers = declared ? { 'content-length': '1048577' } : {}
    await assert.rejects(api(() => new Response(body, { headers }), 500).ping(), /AFDIAN_REQUEST_FAILED/)
    assert.equal(cancelled, true)
  }
})

test('deadline covers both a stalled fetch and a stalled body even when fetch ignores abort', async () => {
  for (const stalledBody of [false, true]) {
    let signal, cancelled = false
    const client = api((url, options) => {
      signal = options.signal
      if (!stalledBody) return new Promise(() => {})
      return new Response(new ReadableStream({ cancel() { cancelled = true } }))
    }, 20)
    await assert.rejects(client.ping(), /AFDIAN_TIMEOUT/)
    assert.equal(signal.aborted, true)
    assert.equal(cancelled, stalledBody)
  }
})
