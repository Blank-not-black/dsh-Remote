'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

function load(name = 'RelayResponseReader') {
  const source = readFileSync(join(__dirname, '../harmonyos-next/entry/src/main/ets/services/', name + '.ets'), 'utf8')
  return import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source)))
}

function fragmented(input, packetSize) {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input)
  let offset = 0
  return async () => {
    if (offset >= bytes.length) return undefined
    const end = Math.min(bytes.length, offset + packetSize)
    const buffer = Uint8Array.from(bytes.subarray(offset, end)).buffer
    offset = end
    return buffer
  }
}

test('HarmonyOS relay reads split headers and exact binary response bytes, including after informational responses', async () => {
  const { RelayResponseReader } = await load()
  const prefix = 'HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 206 Partial Content\r\nContent-Length: 4\r\nETag: "fixture"\r\n\r\n'
  const binary = Buffer.from([0, 255, 0, 13])
  for (const size of [1, 3, 64, 512]) {
    const reader = new RelayResponseReader(fragmented(Buffer.concat([Buffer.from(prefix), binary]), size))
    const reply = await reader.response(false, 4)
    assert.equal(reply.status, 206)
    assert.equal(reply.headers.etag, '"fixture"')
    assert.deepEqual(Buffer.from(reply.body), binary)
  }
})

test('HarmonyOS relay accepts bounded chunking and trailers across packet boundaries', async () => {
  const { RelayResponseReader } = await load()
  const input = 'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3;x=a\r\nabc\r\n1\r\nd\r\n0\r\nX-Trailer: done\r\n\r\n'
  const reply = await new RelayResponseReader(fragmented(input, 2)).response(false, 4)
  assert.equal(Buffer.from(reply.body).toString(), 'abcd')
  await assert.rejects(new RelayResponseReader(fragmented(input, 3)).response(false, 3))
})

test('HarmonyOS relay rejects ambiguous, oversized, unsupported and truncated responses', async () => {
  const { RelayResponseReader } = await load()
  const cases = [
    'Content-Length: 3\r\nContent-Length: 3\r\n\r\naaa',
    'Transfer-Encoding: chunked\r\nContent-Length: 3\r\n\r\n0\r\n\r\n',
    'Content-Length: 2\r\nContent-Encoding: gzip\r\n\r\nab',
    'Content-Length: 4\r\n\r\na',
    'Content-Length: 1000000000\r\n\r\n',
    'Content-Length: 4\n\nabcd',
    'Content-Length: 4\r\n\r\nabcd'.replace('Content-Length', '__proto__'),
    'Content-Length: 4\r\nX-Large: ' + 'x'.repeat(8193) + '\r\n\r\nabcd',
    'Content-Length: 8\r\n\r\n12345678',
    'Transfer-Encoding: chunked\r\n\r\n4\r\nabcd\r\n0\r\n',
    'Transfer-Encoding: chunked\r\n\r\n4\r\nab',
    'Transfer-Encoding: gzip, chunked\r\n\r\n0\r\n\r\n',
    '\r\nabc'
  ]
  for (const fields of cases) {
    const reader = new RelayResponseReader(fragmented('HTTP/1.1 200 OK\r\n' + fields, 47))
    await assert.rejects(reader.response(false, 4), /HTTP/)
  }
})

test('HarmonyOS relay handles HEAD and returns redirects and authentication errors to the caller', async () => {
  const { RelayResponseReader } = await load()
  const head = new RelayResponseReader(fragmented('HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\n', 1))
  const headReply = await head.response(true, 1)
  assert.equal(headReply.headers['content-length'], '100')
  assert.equal(headReply.body.byteLength, 0)
  for (const status of [204, 302, 401, 403]) {
    const reader = new RelayResponseReader(fragmented('HTTP/1.1 ' + status + ' fixture\r\nLocation: https://unrelated.invalid/\r\n\r\n', 16))
    assert.equal((await reader.response(false, 0)).status, status)
  }
})

test('HarmonyOS relay delivers a native message queued after close, before publishing EOF', async () => {
  const { RelayBytes } = await load('RelayBytes')
  const queue = new RelayBytes()
  const pending = queue.read()
  queue.endAfterSocketEvents()
  await Promise.resolve()
  assert.equal(queue.add(Uint8Array.of(0, 255, 13).buffer), true)
  assert.deepEqual(new Uint8Array(await pending), Uint8Array.of(0, 255, 13))
  assert.equal(await queue.read(), undefined)
})

test('HarmonyOS relay cancellation publishes EOF immediately and refuses subsequent packets', async () => {
  const { RelayBytes } = await load('RelayBytes')
  const queue = new RelayBytes()
  queue.endAfterSocketEvents()
  const pending = queue.read()
  queue.end()
  assert.equal(await pending, undefined)
  assert.equal(queue.add(Uint8Array.of(1).buffer), false)
})
