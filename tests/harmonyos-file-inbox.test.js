'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const services = join(__dirname, '../harmonyos-next/entry/src/main/ets/services')
const read = name => readFileSync(join(services, name + '.ets'), 'utf8')
const source = read('FileInbox')
const load = text => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(text)))
const transfer = {
  id: 'da39a3ee-5e6b-4b0d-8255-bfef95601890',
  fileName: '报告.txt',
  size: 3,
  sha256: 'a'.repeat(64),
  phase: 'pending',
  title: '报告',
  message: '请查收',
}
const ticket = 'b'.repeat(48)

test('HarmonyOS inbox accepts every gateway phase and filters malformed transfer metadata', async () => {
  const { MAX_INBOX_BYTES, validInboxTransfer, inboxCanReceive } = await load(source)
  assert.equal(validInboxTransfer({ ...transfer, size: 0 }), true)
  assert.equal(validInboxTransfer({ ...transfer, size: MAX_INBOX_BYTES }), true)
  assert.equal(validInboxTransfer({ ...transfer, fileName: 'a\\b.txt' }), true)
  assert.equal(validInboxTransfer(null), false)
  assert.equal(validInboxTransfer({}), false)
  for (const row of [{ size: MAX_INBOX_BYTES + 1 }, { size: -1 }, { size: 2.5 },
    { id: transfer.id + '\n' }, { fileName: '../file' }, { fileName: 'file\u0000' },
    { sha256: 'z'.repeat(64) }, { title: 'a'.repeat(121) }, { message: 'a'.repeat(601) }, { phase: 'unknown' }]) {
    assert.equal(validInboxTransfer({ ...transfer, ...row }), false)
  }
  for (const phase of ['pending', 'accepted', 'downloading', 'failed', 'downloaded', 'complete', 'rejected', 'expired']) {
    const row = { ...transfer, phase }
    assert.equal(validInboxTransfer(row), true, phase)
    assert.equal(inboxCanReceive(row), ['pending', 'accepted', 'downloading', 'failed'].includes(phase), phase)
  }
})

test('HarmonyOS inbox requires acceptance to identify the listed snapshot and checks receipt phase and ID', async () => {
  const { matchesInboxAcceptance, matchesInboxReceipt, inboxGatewayMessage } = await load(source)
  const accepted = { ...transfer, ticket, phase: 'accepted' }
  assert.equal(matchesInboxAcceptance(transfer, accepted), true)
  for (const changed of [{ phase: 'pending' }, { ticket: undefined }, { ticket: ticket + '\n' }, { size: 4 },
    { id: 'different-transfer' }, { fileName: 'changed.txt' }, { sha256: 'c'.repeat(64) }]) {
    assert.equal(matchesInboxAcceptance(transfer, { ...accepted, ...changed }), false)
  }
  const complete = { ...transfer, phase: 'complete' }
  assert.equal(matchesInboxReceipt(complete, transfer.id, 'complete'), true)
  assert.equal(matchesInboxReceipt({ ...complete, id: 'different-transfer' }, transfer.id, 'complete'), false)
  assert.equal(matchesInboxReceipt({ ...complete, phase: 'downloaded' }, transfer.id, 'complete'), false)
  assert.notEqual(inboxGatewayMessage(401), inboxGatewayMessage(403))
  assert.notEqual(inboxGatewayMessage(403), inboxGatewayMessage(403, 'receiver-not-registered'))
  assert.notEqual(inboxGatewayMessage(404), inboxGatewayMessage(404, 'transfer-not-found'))
})

test('HarmonyOS inbox download uses the ticketed file route and enforces byte count before writing', async () => {
  const gateway = read('Gateway')
  const method = gateway.slice(gateway.indexOf('  async downloadInboxFile('), gateway.indexOf('  private async streamFile('))
  const { TestGateway } = await load([
    source,
    'class GatewayError extends Error {}',
    'const responseHeader = (headers, name) => headers[name] ?? "";',
    'export class TestGateway {',
    '  constructor(headers, packets) { this.headers = headers; this.packets = packets; }',
    '  streamFile(route, timeout, limit, label, head, write) {',
    '    this.route = route;',
    '    this.limit = limit;',
    '    head(this.headers);',
    '    this.packets.forEach(write);',
    '  }',
    method,
    '}',
  ].join('\n'))
  const accepted = { ...transfer, ticket, phase: 'accepted' }
  const headers = { 'content-type': 'application/octet-stream', 'content-length': '3' }
  const body = Uint8Array.of(0, 255, 13)
  const good = new TestGateway(headers, [body.subarray(0, 1), body.subarray(1)])
  const written = []
  assert.equal(await good.downloadInboxFile(accepted, packet => written.push(...packet)), 3)
  assert.deepEqual(written, [...body])
  assert.equal(good.route, '/fs/inbox-file?id=' + transfer.id + '&ticket=' + ticket)
  assert.equal(good.limit, 50 * 1024 * 1024)

  for (const invalid of [{ 'content-type': 'application/json' }, { 'content-length': '2' },
    { 'content-length': '3\n' }, { 'content-length': undefined }, { 'content-encoding': 'gzip' }]) {
    const unsafe = new TestGateway({ ...headers, ...invalid }, [body])
    await assert.rejects(unsafe.downloadInboxFile(accepted, () => assert.fail('unverified response wrote bytes')), /格式或大小/)
  }
  const long = new TestGateway(headers, [Uint8Array.of(0, 255, 13, 10)])
  await assert.rejects(long.downloadInboxFile(accepted, () => assert.fail('oversize packet wrote bytes')), /超过/)
  const short = new TestGateway(headers, [body.subarray(0, 1)])
  await assert.rejects(short.downloadInboxFile(accepted, () => {}), /下载不完整/)
  const empty = new TestGateway({ ...headers, 'content-length': '0' }, [])
  assert.equal(await empty.downloadInboxFile({ ...accepted, size: 0 }, () => {}), 0)
})
