'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

function load(name) {
  const source = readFileSync(join(__dirname, '../harmonyos-next/entry/src/main/ets/services', name + '.ets'), 'utf8')
  return import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source)))
}

const asArray = data => Uint8Array.from(data).buffer

function zipEnd(comment = '', zip64 = false) {
  const footer = Buffer.alloc(22)
  footer.writeUInt32LE(0x06054b50)
  footer.writeUInt16LE(zip64 ? 65535 : 1, 8)
  footer.writeUInt16LE(zip64 ? 65535 : 1, 10)
  footer.writeUInt32LE(zip64 ? 0xffffffff : 66, 12)
  footer.writeUInt32LE(zip64 ? 0xffffffff : 42, 16)
  footer.writeUInt16LE(Buffer.byteLength(comment), 20)
  if (!zip64) return Buffer.concat([footer, Buffer.from(comment)])
  const record = Buffer.alloc(56)
  record.writeUInt32LE(0x06064b50)
  record.writeBigUInt64LE(44n, 4)
  record.writeBigUInt64LE(1n, 24)
  record.writeBigUInt64LE(1n, 32)
  record.writeBigUInt64LE(66n, 40)
  record.writeBigUInt64LE(42n, 48)
  const locator = Buffer.alloc(20)
  locator.writeUInt32LE(0x07064b50)
  locator.writeBigUInt64LE(108n, 8)
  locator.writeUInt32LE(1, 16)
  return Buffer.concat([record, locator, footer, Buffer.from(comment)])
}

test('HarmonyOS session exports verify ZIP directory bounds and reject truncation and appended errors', async () => {
  const { zipDirectory, hasZipRecord, sessionZipName } = await load('SessionZipFormat')
  for (const zip64 of [false, true]) {
    const tail = zipEnd('archive comment', zip64)
    assert.deepEqual(zipDirectory(asArray(tail), 108 + tail.length), { start: 42, entries: 1 })
    assert.equal(zipDirectory(asArray(tail.subarray(0, -1)), 108 + tail.length - 1), undefined)
    const extra = Buffer.concat([tail, Buffer.from('{"error":"upstream-response-error"}')])
    assert.equal(zipDirectory(asArray(extra), 108 + extra.length), undefined)
    assert.equal(zipDirectory(asArray(tail), 12 + tail.length), undefined)
  }
  const empty = Buffer.alloc(22)
  empty.writeUInt32LE(0x06054b50)
  assert.deepEqual(zipDirectory(asArray(empty), 22), { start: 0, entries: 0 })
  assert.equal(hasZipRecord(asArray([0x50, 0x4b, 0x03, 0x04]), false), true)
  assert.equal(hasZipRecord(asArray([0x50, 0x4b, 0x03, 0x04]), true), false)
  assert.equal(sessionZipName('../folder\\name'), 'dsh-session-___folder_name.zip')
  assert.equal(sessionZipName(''), 'dsh-session-export.zip')
})

function packetReader(data) {
  let offset = 0
  return async () => {
    if (offset >= data.length) return undefined
    const packet = asArray(data.subarray(offset, offset + 8192))
    offset += packet.byteLength
    return packet
  }
}

test('HarmonyOS relay writes fixed-length and chunked ZIP responses without buffering the archive', async () => {
  const { RelayResponseReader } = await load('RelayResponseReader')
  const source = Buffer.alloc(197123, 0xed)
  for (const chunked of [false, true]) {
    const fields = chunked ? 'Transfer-Encoding: chunked' : 'Content-Length: ' + source.length
    const header = Buffer.from('HTTP/1.1 200 OK\r\n' + fields + '\r\n\r\n')
    const body = chunked ? Buffer.concat([Buffer.from(source.length.toString(16) + '\r\n'), source,
      Buffer.from('\r\n0\r\nX-Done: yes\r\n\r\n')]) : source
    const reader = new RelayResponseReader(packetReader(Buffer.concat([header, body])))
    const writes = []
    await reader.streamBody(await reader.finalHead(), source.length, bytes => writes.push(Buffer.from(bytes)))
    assert(writes.length > 1 && writes.every(block => block.length <= 65536))
    assert.deepEqual(Buffer.concat(writes), source)
    const truncated = new RelayResponseReader(packetReader(Buffer.concat([header, body.subarray(0, -4)])))
    const head = await truncated.finalHead()
    await assert.rejects(truncated.streamBody(head, source.length, () => {}))
  }
})
