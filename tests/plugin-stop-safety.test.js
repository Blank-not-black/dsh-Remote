'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const source = fs.readFileSync(path.join(__dirname, '../packages/plugin/index.mjs'), 'utf8')
const healthCode = source.slice(source.indexOf('let gatewayHealthJob = null'), source.indexOf('\nfunction gatewayPidFile('))
const stopCode = source.slice(source.indexOf('async function killGateway('), source.indexOf('\n/** 用户意图持久化'))
function load(fetch, instance = '', env = {}) {
  return vm.runInNewContext(healthCode + stopCode + '; ({ gatewayRunning, killGateway })', {
    fetch, AbortSignal, gatewayBase: () => 'http://127.0.0.1:1234', gatewayToken: () => 'test-token',
    logGateway() {}, sleep: async () => {},
    layout: { instance }, process: { env, kill() { assert.fail('must not kill a PID') } },
    runExit() { assert.fail('must not invoke taskkill') },
  })
}
test('其他服务和非法 PID 不能成为自动停止目标', async () => {
  for (const body of [{}, { pid: 1234 }, { service: 'dsh-remote', pid: -1, version: '1', upstream: 'http://localhost', events: { mux: {}, host: {} } }]) {
    const api = load(async () => ({ ok: true, json: async () => body }))
    assert.equal((await api.gatewayRunning()).running, false)
  }
  const api = load(() => assert.fail('invalid PID must not make a shutdown request'))
  for (const pid of [-1, 0, 1, 1.5, NaN]) assert.equal(await api.killGateway({ running: true, pid }), false)
  assert.equal(await api.killGateway(), false) // 过期 PID 文件不再作为回退
})
test('仅认证关闭成功才允许重启；拒绝认证或错误响应均停止处理', async () => {
  for (const [status, body, expected] of [[200, { ok: true, bye: true }, true], [401, {}, false], [200, { ok: true }, false]]) {
    const api = load(async (url, opts) => {
      assert.equal(url, 'http://127.0.0.1:4321/admin/api/shutdown')
      assert.equal(opts.headers.authorization, 'Bearer test-token')
      return { ok: status === 200, json: async () => body }
    })
    assert.equal(await api.killGateway({ running: true, pid: 1234, base: 'http://127.0.0.1:4321' }), expected)
  }
})

test('旧版精简 live 探活使用 liveness.pid，升级仍须认证关闭', async () => {
  const calls = []
  const api = load(async (url, opts) => {
    calls.push(url)
    if (url.endsWith('/health?probe=live')) return { ok: true, json: async () => ({
      ok: true, service: 'dsh-remote', version: '0.7.0', probe: 'live', liveness: { ok: true, pid: 4321 },
    }) }
    assert.equal(opts.headers.authorization, 'Bearer test-token')
    return { ok: true, json: async () => ({ ok: true, bye: true }) }
  })
  const health = await api.gatewayRunning()
  assert.equal(health.running, true)
  assert.equal(health.pid, 4321)
  assert.equal(health.version, '0.7.0')
  assert.equal(health.upstream, '') // 未提供的信息不能伪造为当前上游
  assert.equal(await api.killGateway(health), true)
  assert.deepEqual(calls, ['http://127.0.0.1:1234/health?probe=live', 'http://127.0.0.1:1234/admin/api/shutdown'])
})

test('独立实例不能接管无标识的旧网关、默认网关或同端口的其他实例', async () => {
  const selected = 'p-' + 'a'.repeat(24)
  for (const instance of [undefined, 'default', 'desktop', 'p-' + 'b'.repeat(24), selected]) {
    const api = load(async url => {
      assert.match(url, /\/health\?probe=live$/)
      return { ok: true, json: async () => ({ instance, ok: true, service: 'dsh-remote',
        version: '1.0', probe: 'live', liveness: { ok: true, pid: 4321 } }) }
    }, selected, instance === 'desktop' ? {DSH_REMOTE_GATEWAY:'http://127.0.0.1:1234'} : {})
    const health = await api.gatewayRunning()
    assert.equal(health.running, instance === selected)
    if (!health.running) assert.equal(await api.killGateway(health), false)
  }
})

test('精简探活不能放宽服务身份、PID 或响应结构检查', async () => {
  const compact = { ok: true, service: 'dsh-remote', version: '0.7.0', probe: 'live', liveness: { ok: true, pid: 4321 } }
  for (const body of [
    { ...compact, service: 'another-service' }, { ...compact, ok: false }, { ...compact, version: '' },
    { ...compact, probe: 'ready' }, { ...compact, liveness: { ok: false, pid: 4321 } },
    ...[-1, 0, 1, 1.5, '4321'].map(pid => ({ ...compact, liveness: { ok: true, pid } })),
    { ...compact, pid: -1 }, { ...compact, upstream: 'http://localhost' }, { ...compact, events: {} },
  ]) {
    const api = load(async () => ({ ok: true, json: async () => body }))
    assert.equal((await api.gatewayRunning()).running, false, JSON.stringify(body))
  }
})
