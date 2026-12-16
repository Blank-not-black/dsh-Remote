'use strict'

const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const source = readFileSync(join(__dirname, '../harmonyos-next/entry/src/main/ets/services/RelaySocketFrames.ets'), 'utf8')
const load = () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source)))

function readBytes(bytes) {
  let offset = 0
  return async length => {
    assert(offset + length <= bytes.length, 'incomplete test frame')
    const out = Uint8Array.from(bytes.subarray(offset, offset + length)).buffer
    offset += length
    return out
  }
}

test('HarmonyOS relay WebSocket accepts only the authenticated upgrade it requested', async () => {
  const { acceptedSocketUpgrade } = await load()
  const accept = createHash('sha1').update('dGhlIHNhbXBsZSBub25jZQ==258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
  const headers = { upgrade: 'WebSocket', connection: 'keep-alive, Upgrade', 'sec-websocket-accept': accept }
  assert.equal(acceptedSocketUpgrade(101, headers, accept), true)
  assert.equal(acceptedSocketUpgrade(302, headers, accept), false)
  assert.equal(acceptedSocketUpgrade(101, headers, 'wrong'), false)
  assert.equal(acceptedSocketUpgrade(101, { ...headers, connection: 'close' }, accept), false)
  assert.equal(acceptedSocketUpgrade(101, { ...headers, 'sec-websocket-protocol': 'new' }, accept), false)
  assert.equal(acceptedSocketUpgrade(101, { ...headers, 'sec-websocket-extensions': 'permessage-deflate' }, accept), false)
})

test('HarmonyOS relay receives fragment continuations and masks control replies', async () => {
  const { readSocketFrame, maskedSocketControl, RelaySocketMessage, socketCloseCodeValid } = await load()
  const read = readBytes(Buffer.from([0x01, 2, 0xe4, 0xb8, 0x89, 1, 0xff, 0x80, 1, 0xad]))
  const message = new RelaySocketMessage()
  assert.equal(message.add(await readSocketFrame(read)), undefined)
  const ping = await readSocketFrame(read)
  assert.equal(ping.opcode, 9)
  const masked = maskedSocketControl(10, ping.payload, Uint8Array.of(0x22, 0x34, 0x53, 0x10))
  assert.deepEqual(new Uint8Array(masked), Uint8Array.of(0x8a, 0x81, 0x22, 0x34, 0x53, 0x10, 0xdd))
  assert.equal(new TextDecoder('utf-8', { fatal: true }).decode(message.add(await readSocketFrame(read))), '中')
  assert.equal(socketCloseCodeValid(Uint8Array.of(0x03, 0xe8)), true)
  assert.equal(socketCloseCodeValid(Uint8Array.of(0x03, 0xed)), false)
  assert.equal(socketCloseCodeValid(Uint8Array.of(0x03)), false)
})

test('HarmonyOS relay bounds frame lengths before reading payloads and rejects invalid sequences', async () => {
  const { readSocketFrame, RelaySocketMessage } = await load()
  const invalid = [
    [0x81, 0x80], [0xc1, 0], [0x83, 0], [0x09, 0], [0x89, 126],
    [0x81, 126, 0, 125], [0x81, 127, 0, 0, 0, 0, 0, 0, 0xff, 0xff],
    [0x81, 127, 0, 0, 0, 0, 0, 0x20, 0, 1], [0x81, 127, 0x80, 0, 0, 0, 0, 0, 0, 0],
  ]
  for (const bytes of invalid) await assert.rejects(readSocketFrame(readBytes(Buffer.from(bytes))), /实时消息/)
  const valid = Buffer.concat([Buffer.from([0x82, 127, 0, 0, 0, 0, 0, 1, 0, 0]), Buffer.alloc(65536, 0xa0)])
  const large = await readSocketFrame(readBytes(valid))
  assert.equal(large.payload.length, 65536)
  const message = new RelaySocketMessage()
  assert.throws(() => message.add({ opcode: 0, final: true, payload: Uint8Array.of() }), /实时消息/)
  message.add({ opcode: 1, final: false, payload: Uint8Array.of() })
  assert.throws(() => message.add({ opcode: 2, final: true, payload: Uint8Array.of() }), /实时消息/)
  const full = new RelaySocketMessage()
  full.add({ opcode: 1, final: false, payload: new Uint8Array(2 * 1024 * 1024) })
  assert.throws(() => full.add({ opcode: 0, final: true, payload: Uint8Array.of(1) }), /实时消息/)
})
