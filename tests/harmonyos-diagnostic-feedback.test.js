'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { stripTypeScriptTypes } = require('node:module')
const { createHash } = require('node:crypto')
const { spawnSync } = require('node:child_process')

const root = join(__dirname, '../harmonyos-next/entry/src/main/ets')
const service = name => readFileSync(join(root, 'services', name + '.ets'), 'utf8')
const now = Date.now()
const environment = { appVersion: '0.6.27.1', versionCode: 6270, systemVersion: '6.1.0', apiLevel: 23, model: 'ABC-AL00' }
const secret = 'https://192.168.0.7:8787/private.txt?token=secret-input'
const hash = text => createHash('sha256').update(text).digest('hex')

function execute(sources, names, sdk = {}) {
  const body = [service('Diagnostics'), ...sources].join('\n')
    .replace(/^import [^;]+;/gm, '').replace(/\bexport /g, '')
  return Function(...Object.keys(sdk), stripTypeScriptTypes(body) + '\nreturn {' + names + '}')(...Object.values(sdk))
}

test('only local store versions matching the build code survive, and arbitrary IPv4 and injected fields do not', () => {
  const { diagnosticSubmission, buildDiagnosticsReport, endpointKind } =
    execute([], 'diagnosticSubmission,buildDiagnosticsReport,endpointKind')
  const report = buildDiagnosticsReport({ clientVersion: '0.6.27.1', clientVersionCode: 6270,
    gateway: { version: '0.6.27.1' } })
  assert.equal(report.data.clientVersion, '0.6.27.1')
  assert.equal(report.data.gateway.version, undefined)
  assert.equal(buildDiagnosticsReport({ clientVersion: '0.6.27.1' }).data.clientVersion, 'unknown')
  assert.equal(buildDiagnosticsReport({ clientVersion: '0.6.27.2', clientVersionCode: 6271 }).data.clientVersion, '0.6.27.2')
  const bad = diagnosticSubmission({ appVersion: '192.168.0.7', versionCode: 6270, model: secret,
    systemVersion: '192.168.0.7', apiLevel: secret, serial: secret }, [{ at: now, key: 'lan.wifi', phase: 'failed',
    endpoint: secret, method: secret, code: 987654321, message: secret, path: secret }])
  assert.doesNotMatch(JSON.stringify(bad), /192\.168|secret|987654321/)
  assert.deepEqual(JSON.parse(bad.message).records, [{ at: now, key: 'lan.wifi', phase: 'failed' }])
  for (const [origin, kind] of [['http://169.254.1.2', 'link-local'], ['https://172.16.1.1:8000', 'private'],
    [secret, 'private'], ['http://10.1.2.3', 'private'], ['http://172.32.0.1', 'other'],
    ['https://unit.relay-pilot.blankalwaysgoeson.site', 'relay'],
    ['https://relay-pilot.blankalwaysgoeson.site.invalid', 'other']]) assert.equal(endpointKind(origin, false), kind)
  assert.equal(endpointKind('https://custom.invalid', true), 'relay')
})

test('journal prunes untrusted persisted data on startup, restores failures, and cancels queued writes on clear', () => {
  const files = new Map(), timers = new Map()
  const path = 'cache/connection-diagnostics-v1.json'
  files.set(path, JSON.stringify([{ key: 'pair.parse', phase: 'failed', at: now, input: secret },
    { key: 'pair.scan', phase: 'complete', at: now - 86400000 }, { key: secret, at: now }]))
  const open = () => {
    const sdk = { setTimeout: fn => { timers.set(1, fn); return 1 }, clearTimeout: id => timers.delete(id),
      fileIo: { OpenMode: {}, accessSync: p => files.has(p), statSync: p => ({ size: files.get(p).length }),
        readTextSync: p => files.get(p), openSync: fd => ({ fd }), closeSync() {},
        writeSync: (fd, text) => { files.set(fd, text); return text.length }, unlinkSync: p => files.delete(p) } }
    const instance = execute([service('DiagnosticJournal')], 'diagnosticJournal,deviceDiagnostics', sdk)
    instance.diagnosticJournal.open('cache')
    return instance
  }
  const first = open()
  assert.deepEqual(JSON.parse(files.get(path)), [{ key: 'pair.parse', phase: 'failed', at: now }])
  first.deviceDiagnostics.record({ key: 'download.verify', phase: 'failed', code: 403, message: secret })
  assert.ok(!files.get(path).includes('secret'))
  const second = open()
  assert.equal(second.deviceDiagnostics.rows().at(-1).code, 403)
  second.deviceDiagnostics.record({ key: 'lan.broadcast', phase: 'complete' })
  assert.equal(timers.size, 1)
  assert.equal(second.diagnosticJournal.clear(), true)
  assert.equal(timers.size, 0)
  assert.equal(files.size, 0)
  assert.deepEqual(open().deviceDiagnostics.rows(), [])
  for (const injected of ['{bad', 'x'.repeat(48001)]) {
    files.set(path, injected)
    assert.deepEqual(open().deviceDiagnostics.rows(), [])
    assert.equal(files.size, 0)
  }
})

test('Wi-Fi lookup, bind, send failure and no reply are separate stages without raw errors', async () => {
  for (const fault of ['wifi', 'bind', 'broadcast', 'reply']) {
    const code = fault === 'wifi' ? 2100003 : fault === 'bind' ? 2100002 : 201
    const fail = () => { throw Object.assign(new Error(secret), { code }) }
    const udp = { on() {}, off() {}, close: async () => {}, bind: async () => {}, setExtraOptions: async () => {},
      send: async () => { if (fault === 'broadcast') fail() } }
    const { LanDiscovery, deviceDiagnostics } = execute([service('LanDiscoveryProtocol'), service('LanDiscovery')],
      'LanDiscovery,deviceDiagnostics', { connection: { getAllNetsSync: fail }, socket: { constructUDPSocketInstance: () => udp },
        util: { generateRandomUUID: () => 'a'.repeat(32) }, setTimeout: () => 1, clearTimeout() {} })
    const lan = new LanDiscovery(() => {})
    if (fault !== 'wifi') lan.lookupWifi = () => ({ link: { address: '192.168.1.4', prefix: 24,
      handle: { bindSocket: async () => { if (fault === 'bind') fail() } } } })
    lan.start()
    await new Promise(resolve => setImmediate(resolve))
    if (fault === 'reply') {
      lan.deadline = Date.now() - 1
      lan.tick(lan.generation)
    }
    const rows = deviceDiagnostics.rows()
    assert.equal(rows[0].phase, 'start')
    assert.equal(rows.at(-1).key, 'lan.' + fault)
    assert.equal(rows.at(-1).phase, 'failed')
    if (fault === 'reply') assert.equal(rows.at(-1).category, 'timeout')
    else assert.equal(rows.at(-1).code, code)
    assert.doesNotMatch(JSON.stringify(rows), /192\.168|secret/)
  }
})

test('403 restricts the probe only, 401 rejects credentials and the real session request remains required', async () => {
  const gateway = service('Gateway')
  const method = gateway.slice(gateway.indexOf('  async connectionCredential('), gateway.indexOf('  async usageSummary('))
  const { Probe, GatewayError, credentialLabel } = execute([service('GatewayStatus'), 'class GatewayError extends Error {}',
    'class Probe {' + method + '}'], 'Probe,GatewayError,credentialLabel', { http: { RequestMethod: { GET: 'GET' } } })
  const probe = new Probe()
  for (const [status, result] of [[401, 'rejected'], [403, 'restricted'], [502, 'unknown']]) {
    probe.request = async () => { throw Object.assign(new GatewayError(secret), { status }) }
    assert.equal(await probe.connectionCredential(), result)
  }
  assert.match(credentialLabel('restricted'), /未确认/)
  const index = readFileSync(join(root, 'pages/Index.ets'), 'utf8')
  assert.match(index, /await diagnosticTask\('connect.health', \(\) => candidate\.check\(\)\)[\s\S]*?await diagnosticTask\('connect.sessions', \(\) => candidate\.sessions\(\)\)[\s\S]*?gateway = candidate/)
  assert.match(index, /this\.manualSection\(\)\s*DiagnosticPanel\(\)/)
  assert.match(index, /手机访问的电脑地址/)
})

function feedback(request) {
  const sdk = { http: { createHttp: () => ({ request, destroy() {} }), HttpDataType: { STRING: 1 }, RequestMethod: { POST: 'POST' } },
    cryptoFramework: { createMd: () => {
      const h = createHash('sha256')
      return { updateSync: ({ data }) => h.update(data), digestSync: () => ({ data: h.digest() }) }
    } }, util: { TextEncoder: class { encodeInto(text) { return Buffer.from(text) } } },
    bundleManager: { BundleFlag: {}, getBundleInfoForSelfSync: () => ({ versionName: '0.6.27.1', versionCode: 6270 }) },
    deviceInfo: { productModel: 'ABC-AL00', distributionOSVersion: '6.1.0', sdkApiVersion: 23 } }
  return execute([service('DiagnosticFeedback')], 'deviceDiagnostics,previewSubmission,submitDiagnostics', sdk)
}

test('preview freezes the body, no credentials or redirects, only a matching receipt succeeds and no retries', async () => {
  for (const scenario of ['ok', 'timeout', 'redirect', 'rate', 'malformed', 'wrong hash']) {
    let calls = 0
    const client = feedback(async (url, options) => {
      calls++
      assert.equal(url, 'https://vm-0-2-ubuntu.tail1f6fc4.ts.net/submit')
      assert.equal(options.maxRedirects, 0)
      assert.equal(options.method, 'POST')
      assert.deepEqual(options.header, { 'Content-Type': 'application/json' })
      assert.deepEqual(JSON.parse(options.extraData), snapshot)
      if (scenario === 'timeout') throw new Error(secret)
      const result = scenario === 'malformed' ? '' : JSON.stringify({ ok: true,
        messageSha256: scenario === 'wrong hash' ? 'bad' : hash(snapshot.message) })
      return { responseCode: scenario === 'redirect' ? 307 : scenario === 'rate' ? 429 : 200, result }
    })
    client.deviceDiagnostics.record({ key: 'http.direct', phase: 'failed', code: 2300028, detail: secret })
    const snapshot = client.previewSubmission()
    assert.equal(calls, 0)
    assert.deepEqual(JSON.parse(snapshot.message).device, environment)
    assert.deepEqual(Object.keys(snapshot).sort(), ['appVersion', 'message', 'type'])
    client.deviceDiagnostics.record({ key: 'upload.stage', phase: 'complete' })
    const outcome = await client.submitDiagnostics(snapshot)
    assert.equal(calls, 1)
    assert.match(outcome, scenario === 'ok' ? /已核对/ : scenario === 'rate' ? /频繁/ : /未能核实/)
    assert.doesNotMatch(JSON.stringify(snapshot) + outcome, /secret|upload\.stage/)
  }
})

const python = (process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python'])
  .find(cmd => spawnSync(cmd, ['--version'], { windowsHide: true, timeout: 3000 }).status === 0)
test('largest HarmonyOS message preserves failures and survives the actual isolated collector intact', { skip: !python }, () => {
  const { diagnosticSubmission } = execute([], 'diagnosticSubmission')
  const rows = Array.from({ length: 140 }, (_, i) => ({ key: 'download.snapshot', phase: i < 20 ? 'failed' : 'complete',
    at: now + i, method: 'notifications.permission', code: 2300007, channel: 'host', mode: 'connecting',
    durationMs: 200000, endpoint: 'link-local', category: 'authentication', ok: i >= 20 }))
  const snapshot = diagnosticSubmission(environment, rows, now + rows.length)
  const body = JSON.parse(snapshot.message)
  assert.equal(body.records.filter(r => r.phase === 'failed').length, 20)
  assert.ok(snapshot.message.length <= 20000 && body.omitted > 0)
  const program = [
    'import server, io, json, os, sys, tempfile',
    'with tempfile.TemporaryDirectory() as tmp:',
    '    server.DATA_DIR=tmp',
    '    server.DATA_FILE=os.path.join(tmp,"fixture.jsonl")',
    '    body=sys.stdin.buffer.read()',
    '    handler=server.Handler.__new__(server.Handler)',
    '    handler.path="/submit"',
    '    handler.headers={"Content-Length":len(body)}',
    '    handler.rfile=io.BytesIO(body)',
    '    handler._client_ip=lambda: "127.0.0.1"',
    '    handler._send=lambda code,reply: print(json.dumps([code,reply]))',
    '    handler.do_POST()',
    '    print(open(server.DATA_FILE,encoding="utf-8").read().strip())'
  ].join('\n')
  const result = spawnSync(python, ['-B', '-c', program], { cwd: join(__dirname, '../ops/feedback-collector'),
    input: JSON.stringify(snapshot), encoding: 'utf8', timeout: 10000, windowsHide: true })
  assert.equal(result.status, 0, result.stderr)
  const [[code, receipt], stored] = result.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line))
  assert.equal(code, 200)
  assert.equal(receipt.messageSha256, hash(snapshot.message))
  for (const key of Object.keys(snapshot)) assert.equal(stored[key], snapshot[key])
})

test('gateway records original SDK code before mapping the error and never persists routes or credentials', async () => {
  const gateway = service('Gateway')
  const method = gateway.slice(gateway.indexOf('  private async exchange('), gateway.indexOf('  private async exchangeTransport('))
  const { Client, deviceDiagnostics } = execute(['class GatewayError extends Error {}', 'class Client {' + method + '}'],
    'Client,deviceDiagnostics')
  const client = new Client()
  client.connection = { address: 'http://169.254.0.3:8787', token: secret }
  client.policy = { httpReadTimeout: 5000 }
  client.exchangeTransport = async () => { throw Object.assign(new Error(secret), { code: 2300028 }) }
  await assert.rejects(client.exchange(secret, {}), /网关响应/)
  const row = deviceDiagnostics.rows()[0]
  assert.equal(row.code, 2300028)
  assert.equal(row.category, 'timeout')
  assert.equal(row.endpoint, 'link-local')
  assert.doesNotMatch(JSON.stringify(row), /secret|169\.254/)
})

test('failed file transfer retains the precise stage without file path, URI or remote error', async () => {
  const reader = { close() {}, fileSnapshot: async () => ({ size: 10 }), fileRange: async () => {
    throw Object.assign(new Error(secret), { status: 413 })
  } }
  const { FileDownload, deviceDiagnostics } = execute([service('FileDownload')], 'FileDownload,deviceDiagnostics',
    { Gateway: function () { return reader }, util: { generateRandomUUID: () => secret },
      fileIo: { OpenMode: {}, open: async () => ({ fd: 1 }), close: async () => {}, unlink: async () => {} } })
  await assert.rejects(new FileDownload({}).stage(secret, secret, () => {}), /secret/)
  const rows = deviceDiagnostics.rows()
  assert.deepEqual(rows.map(r => r.key), ['download.snapshot', 'download.range'])
  assert.equal(rows[1].code, 413)
  assert.equal(rows[1].phase, 'failed')
  assert.doesNotMatch(JSON.stringify(rows), /192\.168|secret|private\.txt/)
})
