'use strict'

// DSH 0.3 moved the Host model catalog from the session-scoped
// session/modelCatalog route to models/catalog and dropped the old alias.
// Remote must still answer session.models with the client's catalog shape on
// both contracts, without ever reporting a business or permission error as
// "this Host version is unsupported".
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const crypto = require('node:crypto')
const { createRealisticStack } = require('./fixtures/realistic-stack.cjs')

const gateway = fs.readFileSync(path.join(__dirname, '../gateway.js'), 'utf8')

const CATALOG = {
  default: { provider: 'prov-a', model: 'model-a' },
  routableProviders: ['prov-a'],
  groups: [{
    id: 'prov-a', name: 'Provider A',
    models: [{ id: 'model-a', name: 'Model A', reasoning: { efforts: [{ id: 'low', name: 'low' }, { id: 'high', name: 'high' }], defaultEffort: 'low' } }],
  }],
  failures: [{ id: 'prov-b', name: 'Provider B', message: 'no credential' }],
}

function slice(start, end) {
  const from = gateway.indexOf(start)
  const to = gateway.indexOf(end, from)
  assert.ok(from >= 0 && to > from, start)
  return gateway.slice(from, to)
}

// Loads the real translation helpers (legacyEnvelope … translateModernRpc) so the
// route order, the error classification and the published value are exercised
// without a network or a real profile.
function bridge() {
  const modernState = {
    sessions: new Map(), sessionCursors: new Map(), assistantStreams: new Map(), sessionInterests: new Map(),
    followedSessions: new Set(), workspaces: { items: [], archivedSessionIds: [], pinnedSessionIds: [] },
  }
  const compatibility = []
  const context = vm.createContext({
    crypto, modernState, UPSTREAM: new URL('http://127.0.0.1:1'), UPSTREAM_REQUEST_TIMEOUT_MS: 1000,
    eventCollectors: { mux: null },
    recordCompatibility: (kind, fields) => compatibility.push({ kind, ...fields }),
    legacyPush() {},
    requestModernSessionStream() {},
    openModernSessionStream() {},
    modernReasoningValue: () => ({}),
    callUpstreamRemote: async () => ({ status: 500 }),
    refreshModernSessions: async () => assert.fail('A known Session must not refresh the list'),
  })
  vm.runInContext(slice('function redactDiagnosticText(', 'function recordCompatibility(')
    + slice('function legacyEnvelope(', 'function wsAccept('), context)
  return { context, modernState, compatibility }
}

function seedSession(modernState, modelSelection) {
  modernState.sessions.set('session-1', {
    sessionId: 'session-1', projections: { kind: 'sequenced', asOfSeq: 4, values: { modelSelection } },
  })
}

function upstream(rows) {
  const requests = []
  return {
    requests,
    call: async (endpoint, args) => {
      requests.push({ endpoint, args })
      const row = rows[endpoint]
      if (!row) return { status: 404, body: null }
      return typeof row === 'function' ? row() : row
    },
  }
}

test('DSH 0.3: session.models reads the Host models/catalog route and keeps the client shape', async () => {
  const { context, modernState } = bridge()
  seedSession(modernState, { lastUsed: { provider: 'prov-a', model: 'model-a' }, pending: { provider: 'prov-a', model: 'model-a', reasoningEffort: 'high' } })
  const host = upstream({ 'models/catalog': { status: 200, body: { result: { ok: true, value: CATALOG } } } })
  context.callUpstreamRemote = host.call
  const reply = await context.translateModernRpc('session.models', { sessionId: 'session-1' }, 'models')
  assert.deepEqual(host.requests.map(row => row.endpoint), ['models/catalog'])
  // The generated contract requires exactly one plain-object args field.
  assert.equal(JSON.stringify(host.requests[0].args), '{}')
  assert.equal(reply.rpcId, 'models')
  assert.equal(reply.result.ok, true)
  const value = reply.result.value
  assert.deepEqual(JSON.parse(JSON.stringify(value.current)), { provider: 'prov-a', model: 'model-a', reasoningEffort: 'high' })
  assert.equal(value.routable, true)
  assert.deepEqual(JSON.parse(JSON.stringify(value.groups)), CATALOG.groups)
  assert.deepEqual(JSON.parse(JSON.stringify(value.failures)), CATALOG.failures)
})

test('DSH 0.2: a Host without models/catalog is still served by session/modelCatalog', async () => {
  const { context, modernState } = bridge()
  seedSession(modernState, { next: { provider: 'prov-a', model: 'model-a' } })
  const host = upstream({ 'session/modelCatalog': { status: 200, body: { result: { ok: true, value: CATALOG } } } })
  context.callUpstreamRemote = host.call
  const reply = await context.translateModernRpc('session.models', { sessionId: 'session-1' }, 'old')
  assert.deepEqual(host.requests.map(row => row.endpoint), ['models/catalog', 'session/modelCatalog'])
  assert.equal(JSON.stringify(host.requests[1].args), '{}')
  assert.equal(reply.result.ok, true)
  assert.deepEqual(JSON.parse(JSON.stringify(reply.result.value.groups)), CATALOG.groups)
  assert.deepEqual(JSON.parse(JSON.stringify(reply.result.value.current)), { provider: 'prov-a', model: 'model-a' })
})

test('a selection falls back through pending, lastUsed and finally the Host default', async () => {
  for (const [selection, expected] of [
    [{ pending: { provider: 'prov-a', model: 'p' }, lastUsed: { provider: 'prov-a', model: 'u' } }, 'p'],
    [{ lastUsed: { provider: 'prov-a', model: 'u' } }, 'u'],
    [{}, 'model-a'],
  ]) {
    const { context, modernState } = bridge()
    seedSession(modernState, selection)
    context.callUpstreamRemote = upstream({ 'models/catalog': { status: 200, body: { result: { ok: true, value: CATALOG } } } }).call
    const reply = await context.translateModernRpc('session.models', { sessionId: 'session-1' }, 'current')
    assert.equal(reply.result.value.current.model, expected, JSON.stringify(selection))
  }
})

test('a model outside the routable providers is reported as not routable, not dropped', async () => {
  const { context, modernState } = bridge()
  seedSession(modernState, { pending: { provider: 'prov-b', model: 'model-b' } })
  context.callUpstreamRemote = upstream({ 'models/catalog': { status: 200, body: { result: { ok: true, value: CATALOG } } } }).call
  const reply = await context.translateModernRpc('session.models', { sessionId: 'session-1' }, 'routable')
  assert.equal(reply.result.value.routable, false)
  assert.deepEqual(JSON.parse(JSON.stringify(reply.result.value.groups)), CATALOG.groups)
})

test('a business error from the current catalog route is final, not a version mismatch', async () => {
  const { context, modernState } = bridge()
  seedSession(modernState, {})
  const host = upstream({ 'models/catalog': { status: 200, body: { result: { ok: false, error: { code: 'gateway/input-invalid', message: 'Remote payload must contain exactly one plain-object args field' } } } } })
  context.callUpstreamRemote = host.call
  const reply = await context.translateModernRpc('session.models', { sessionId: 'session-1' }, 'invalid')
  assert.deepEqual(host.requests.map(row => row.endpoint), ['models/catalog'])
  assert.equal(reply.__dshRemoteLegacyFallback, undefined)
  assert.equal(reply.result.error.code, 'gateway/input-invalid')
  assert.equal(reply.result.error.message, 'Remote payload must contain exactly one plain-object args field')
})

test('a permission rejection and an auth rejection are surfaced as-is without a retry', async () => {
  for (const [denied, code] of [
    [{ status: 403, body: { result: { ok: false, error: { code: 'gateway/forbidden', message: 'denied' } } } }, 'gateway/forbidden'],
    [{ status: 401, body: null }, 'upstream-incompatible'],
    // Auth precedes the unmounted-method check: a rejection never moves the read
    // to another route, even when its code looks like a missing method.
    [{ status: 403, body: { result: { ok: false, error: { code: 'gateway/method-unavailable', message: 'denied' } } } }, 'gateway/method-unavailable'],
  ]) {
    const { context, modernState } = bridge()
    seedSession(modernState, {})
    const host = upstream({ 'models/catalog': denied })
    context.callUpstreamRemote = host.call
    const reply = await context.translateModernRpc('session.models', { sessionId: 'session-1' }, 'denied')
    assert.deepEqual(host.requests.map(row => row.endpoint), ['models/catalog'], `HTTP ${denied.status}`)
    assert.equal(reply.__dshRemoteLegacyFallback, undefined)
    assert.equal(reply.result.error.code, code)
  }
})

test('a 404 that names the method as unmounted still falls back to session/modelCatalog', async () => {
  const { context, modernState } = bridge()
  seedSession(modernState, { lastUsed: { provider: 'prov-a', model: 'model-a' } })
  const host = upstream({
    'models/catalog': { status: 404, body: { result: { ok: false, error: { code: 'gateway/method-unavailable', message: 'models/catalog is not mounted' } } } },
    'session/modelCatalog': { status: 200, body: { result: { ok: true, value: CATALOG } } },
  })
  context.callUpstreamRemote = host.call
  const reply = await context.translateModernRpc('session.models', { sessionId: 'session-1' }, 'unmounted')
  assert.deepEqual(host.requests.map(row => row.endpoint), ['models/catalog', 'session/modelCatalog'])
  assert.equal(reply.result.ok, true)
  assert.deepEqual(JSON.parse(JSON.stringify(reply.result.value.groups)), CATALOG.groups)
  assert.deepEqual(JSON.parse(JSON.stringify(reply.result.value.current)), { provider: 'prov-a', model: 'model-a' })
})

test('a 404 RPC business error never retries another catalog route', async () => {
  const { context, modernState } = bridge()
  seedSession(modernState, {})
  const host = upstream({ 'models/catalog': { status: 404, body: { result: { ok: false, error: { code: 'session/not-found', message: 'no such session' } } } } })
  context.callUpstreamRemote = host.call
  const reply = await context.translateModernRpc('session.models', { sessionId: 'session-1' }, 'business-404')
  assert.deepEqual(host.requests.map(row => row.endpoint), ['models/catalog'])
  assert.equal(reply.__dshRemoteLegacyFallback, undefined)
  assert.equal(reply.result.error.code, 'session/not-found')
  assert.equal(reply.result.error.message, 'no such session')
})

test('an old catalog error is published unchanged, never as an unsupported version', async () => {
  const { context, modernState } = bridge()
  seedSession(modernState, {})
  const host = upstream({ 'session/modelCatalog': { status: 200, body: { result: { ok: false, error: { code: 'models/provider-failed', message: 'provider failed' } } } } })
  context.callUpstreamRemote = host.call
  const reply = await context.translateModernRpc('session.models', { sessionId: 'session-1' }, 'old-error')
  assert.deepEqual(host.requests.map(row => row.endpoint), ['models/catalog', 'session/modelCatalog'])
  assert.equal(reply.result.error.code, 'models/provider-failed')
})

test('a Host that mounts neither catalog route still falls back to the legacy dotted RPC', async () => {
  const { context, modernState, compatibility } = bridge()
  seedSession(modernState, {})
  const host = upstream({})
  context.callUpstreamRemote = host.call
  const reply = await context.translateModernRpc('session.models', { sessionId: 'session-1' }, 'unsupported')
  assert.deepEqual(host.requests.map(row => row.endpoint), ['models/catalog', 'session/modelCatalog'])
  assert.equal(reply.__dshRemoteLegacyFallback, true)
  assert.ok(compatibility.some(row => row.kind === 'models-catalog-route-missing' && row.method === 'session.models'))
})

test('a Session the gateway has not listed refreshes once before its selection is read', async () => {
  const { context, modernState } = bridge()
  let refreshes = 0
  context.refreshModernSessions = async () => {
    refreshes++
    seedSession(modernState, { pending: { provider: 'prov-a', model: 'fresh' } })
  }
  context.callUpstreamRemote = upstream({ 'models/catalog': { status: 200, body: { result: { ok: true, value: CATALOG } } } }).call
  const reply = await context.translateModernRpc('session.models', { sessionId: 'session-1' }, 'fresh')
  assert.equal(refreshes, 1)
  assert.equal(reply.result.value.current.model, 'fresh')
})

test('a failed Session refresh never hides a catalog the Host can still answer', async () => {
  const { context, modernState } = bridge()
  context.refreshModernSessions = async () => { throw new Error('session/list unavailable') }
  context.callUpstreamRemote = upstream({ 'models/catalog': { status: 200, body: { result: { ok: true, value: CATALOG } } } }).call
  const reply = await context.translateModernRpc('session.models', { sessionId: 'session-1' }, 'refresh-failed')
  assert.equal(reply.result.ok, true)
  assert.deepEqual(JSON.parse(JSON.stringify(reply.result.value.current)), CATALOG.default)
  assert.deepEqual(JSON.parse(JSON.stringify(reply.result.value.groups)), CATALOG.groups)
})

test('a payload without a Session id never triggers a list refresh', async () => {
  const { context } = bridge()
  let refreshes = 0
  context.refreshModernSessions = async () => { refreshes++ }
  context.callUpstreamRemote = upstream({ 'models/catalog': { status: 200, body: { result: { ok: true, value: CATALOG } } } }).call
  await context.translateModernRpc('session.models', {}, 'no-session')
  assert.equal(refreshes, 0)
})

test('realistic stack: /api/session.models routes to the mounted catalog route for both protocols', { timeout: 90000 }, async t => {
  const missing = { status: 404, body: { error: 'not-found' } }
  const modes = new Set(['modern', 'legacy', 'error', 'denied'])
  let mode = 'modern'
  const sessions = [{
    sessionId: 'session-1', running: false, updatedAt: Date.now(),
    projections: { kind: 'sequenced', asOfSeq: 4, values: {
      modelSelection: { lastUsed: { provider: 'prov-a', model: 'model-a' }, pending: { provider: 'prov-b', model: 'model-b', reasoningEffort: 'high' } },
    } },
  }]
  const stack = await createRealisticStack({ waitForEvents: false, rpcResponse: request => {
    if (request.method === 'session/list') return { status: 200, body: { result: { ok: true, value: { items: sessions } } } }
    if (request.method === 'models/catalog') {
      if (mode === 'legacy') return missing
      if (mode === 'error') return { status: 200, body: { result: { ok: false, error: { code: 'gateway/input-invalid', message: 'Remote payload must contain exactly one plain-object args field' } } } }
      if (mode === 'denied') return { status: 403, body: { result: { ok: false, error: { code: 'gateway/forbidden', message: 'denied' } } } }
      return { status: 200, body: { result: { ok: true, value: CATALOG } } }
    }
    if (request.method === 'session/modelCatalog') return mode === 'legacy' ? { status: 200, body: { result: { ok: true, value: CATALOG } } } : missing
  } })
  t.after(() => stack.stop())
  const asked = () => stack.records.requests
    .map(row => row.body?.method)
    .filter(method => method === 'models/catalog' || method === 'session/modelCatalog')
  const call = async () => {
    const before = stack.records.requests.length
    const response = await fetch(stack.base + '/api/session.models', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + stack.token, 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: 'models-' + mode, method: 'session.models', payload: { sessionId: 'session-1' } }),
    })
    return { status: response.status, body: await response.json(), rows: stack.records.requests.slice(before) }
  }
  for (const name of modes) {
    await t.test(name, async () => {
      mode = name
      const reply = await call()
      assert.equal(reply.status, 200, JSON.stringify(reply.body))
      const methods = reply.rows.map(row => row.body?.method).filter(method => method === 'models/catalog' || method === 'session/modelCatalog')
      if (name === 'modern') {
        assert.deepEqual(methods, ['models/catalog'])
        assert.equal(reply.body.result.ok, true)
        assert.deepEqual(reply.body.result.value.groups, CATALOG.groups)
        assert.deepEqual(reply.body.result.value.failures, CATALOG.failures)
        assert.equal(reply.body.result.value.current.model, 'model-b')
        assert.equal(reply.body.result.value.current.reasoningEffort, 'high')
        assert.equal(reply.body.result.value.routable, false, 'the pending provider is not routable')
      } else if (name === 'legacy') {
        assert.deepEqual(methods, ['models/catalog', 'session/modelCatalog'], JSON.stringify(asked()))
        assert.equal(reply.body.result.ok, true)
        assert.deepEqual(reply.body.result.value.groups, CATALOG.groups)
        assert.equal(reply.body.result.value.current.model, 'model-b')
      } else {
        // A Host answer must survive untouched instead of becoming "unsupported".
        assert.deepEqual(methods, ['models/catalog'], name + ': ' + JSON.stringify(asked()))
        assert.equal(reply.body.result.ok, false)
        assert.equal(reply.body.result.error.code, name === 'error' ? 'gateway/input-invalid' : 'gateway/forbidden')
      }
      for (const row of reply.rows.filter(row => row.body?.method === 'models/catalog')) {
        assert.equal(row.path, '/api/models/catalog')
        assert.deepEqual(row.body.payload, { args: {} })
      }
    })
  }
})
