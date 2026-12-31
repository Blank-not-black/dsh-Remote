/* Durable write receipts. POST once, recover using GET only; zero dependencies. */
;(function(root) {
  'use strict'
  const hostStateWrites = new Set(['session.updateQueue','schedule.create','schedule.edit','schedule.run'])
  const methods = new Set(['session.fork','session.create','session.prompt','session.selectModel',
    'session.rename','session.cancel','workspace.create','workspace.archiveSession',
    'goal.edit','goal.pause','goal.resume','goal.complete','goal.clear','session.continue',...hostStateWrites])
  const pending = new Map()
  const storageKey = 'dshRemoteOperationReceiptsV1'
  // Scope of the connection the UI is currently showing. Receipts from another
  // connection stay visible as "unconfirmed" so a pending write is never lost
  // from the user's view merely because the address/token changed.
  let currentScope = ''
  let nextLookup = 0, appliedLookup = 0
  function saved() { try { return JSON.parse(root.localStorage?.getItem(storageKey) || '[]').filter(row => Date.now()-row.createdAt<86400000).slice(-100) } catch { return [] } }
  function originOf(config) {
    try {
      const base = String(config?.server || config?.url?.('/') || '')
      return base ? new URL(base, root.location?.href || 'http://localhost').origin : ''
    } catch { return '' }
  }
  function persist() {
    const rows=new Map(saved().map(row=>[row.id,row]))
    for(const row of pending.values())rows.set(row.id,{id:row.id,scope:row.scope,grant:row.grant,hint:row.hint,intent:row.intent,method:row.method,sessionId:row.sessionId,origin:row.origin,createdAt:row.createdAt})
    try { root.localStorage?.setItem(storageKey,JSON.stringify([...rows.values()].slice(-100))) } catch {}
    root.dispatchEvent?.(new Event('dsh-operation-change'))
  }
  function forget(id) {
    pending.delete(id)
    try { root.localStorage?.setItem(storageKey,JSON.stringify(saved().filter(row=>row.id!==id))) } catch {}
    root.dispatchEvent?.(new Event('dsh-operation-change'))
  }
  async function digest(value) {
    const input=new TextEncoder().encode(value)
    if(root.crypto?.subtle) {
      const bytes=await root.crypto.subtle.digest('SHA-256',input)
      return [...new Uint8Array(bytes)].map(n=>n.toString(16).padStart(2,'0')).join('')
    }
    // LAN HTTP does not expose SubtleCrypto. Reuse the existing upload hasher.
    if(typeof root.SHA256==='function')return new root.SHA256().update(input).hex()
    throw new Error('SHA-256 unavailable')
  }
  function newId() {
    if(root.crypto.randomUUID)return root.crypto.randomUUID()
    return [...root.crypto.getRandomValues(new Uint8Array(16))].map(n=>n.toString(16).padStart(2,'0')).join('')
  }
  async function resolveTarget(config) {
    const lookup = ++nextLookup
    const url = config.url('/api/operations')
    const legacy = await digest(url + '\0' + config.headers.authorization)
    if (!config.valid()) throw unknown('connection-changed')
    let proof
    if (config.scopeEnabled) {
      const response = await root.fetch(url + '?scope=1', { method: 'GET', headers: config.headers,
        cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000) })
      if (!config.valid()) throw unknown('connection-changed')
      if (response.status === 401) throw Error('AUTH')
      if (!response.ok) throw Error('HTTP ' + response.status)
      proof = await response.json()
      if (!/^[a-f0-9]{64}$/.test(proof?.receiptScope) || !/^[a-f0-9]{64}$/.test(proof?.grantRef)
        || !/^[a-zA-Z0-9_-]{16,80}$/.test(proof?.epoch)) throw Error('invalid-receipt-scope')
    }
    if (!config.valid()) throw unknown('connection-changed')
    const scope = proof ? 'v2:' + proof.receiptScope : legacy
    const origin = originOf(config)
    // Two lookups on the same URL can straddle an upstream replacement.
    if (lookup < appliedLookup && scope !== currentScope) throw unknown('connection-changed')
    appliedLookup = Math.max(appliedLookup, lookup)
    currentScope = scope
    // Pre-upgrade receipts may only be queried on their original route.
    const matches = row => row.scope === scope || (row.scope === legacy &&
      (!row.queryScope || row.queryScope === legacy || row.queryScope === scope))
    for (const row of saved()) if (matches(row) && !pending.has(row.id))
      pending.set(row.id, { ...row, origin: row.origin || origin, phase: 'unknown', config })
    for (const row of pending.values()) if (matches(row)) {
      row.config = config
      row.queryScope = scope
      if (!row.origin) row.origin = origin
    }
    return { scope, legacy, proof }
  }
  async function restore(config) { return (await resolveTarget(config)).scope }
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
  function unknown(id, receiptMissing = false) {
    const en = root.I18N?.lang === 'en'
    const message = receiptMissing
      ? (en ? 'The gateway has no receipt for this operation. Check the conversation, then use Check receipts to finish tracking before resending. Operation: '
        : '网关找不到这笔操作的回执。请先核对会话，再到「查看回执」结束跟踪，然后重新提交。操作编号：')
      : (en ? 'Result unconfirmed. The operation may already have been applied. Check before trying again. Operation: '
        : '结果未确认，操作可能已生效。请先核对会话，再决定是否重试。操作编号：')
    const error = new Error(message + id)
    error.operationId = id; error.operationPending = true; error.receiptMissing = receiptMissing
    return error
  }
  const isMissingReceipt = (response, body) => response.status === 404 && body?.error === 'operation-not-found'
  const active = (config, scope) => scope === currentScope && !!config?.valid()
  const receiptPath = (id, scope) => '/api/operations?id=' + encodeURIComponent(id) +
    (scope?.startsWith('v2:') ? '&expectedReceiptScope=' + scope.slice(3) : '')

  // Older V1 records stored neither a grant reference nor a duplicate hint.
  // Reconstruct the old digest locally. A match can block another POST but
  // cannot prove the new route is entitled to read the original receipt.
  async function previousRouteScopes(intent, authorization) {
    const origins = new Set()
    for (const row of saved()) {
      if (row.intent !== intent || row.grant || row.hint || !/^[a-f0-9]{64}$/.test(row.scope)) continue
      if (typeof row.origin === 'string' && row.origin.length <= 2048) origins.add(row.origin)
      origins.add('') // The browser also used relative same-origin URLs.
    }
    return new Set(await Promise.all([...origins].map(origin => digest(origin + '/api/operations\0' + authorization))))
  }

  async function execute(config) {
    const { scope, proof } = await resolveTarget(config)
    const intent = await digest(JSON.stringify([config.method,config.payload]))
    const hint = await digest('unconfirmed-v1\0' + intent + '\0' + config.headers.authorization)
    const older = await previousRouteScopes(intent, config.headers.authorization)
    if (!active(config, scope)) throw unknown('connection-changed')
    const existing=[...pending.values()].find(row=>row.queryScope===scope && row.intent===intent)
    if (!existing) {
      // A matching hint can prevent a duplicate. It never grants permission
      // to query an ID on a different, unproven instance.
      const ambiguous = [...pending.values(), ...saved()].find(row => row.intent === intent &&
        (proof && row.grant ? row.grant === proof.grantRef : row.hint === hint || older.has(row.scope)))
      if (ambiguous) throw unknown(ambiguous.id)
    }
    const id = existing?.id || newId(), createdAt = Date.now()
    if (existing?.inFlight) throw unknown(id)
    const entry = existing || { id, scope, queryScope:scope, intent, grant:proof?.grantRef, hint, method: config.method, sessionId: config.payload.sessionId || '', origin: originOf(config), createdAt, phase: 'running', config }
    if (!entry.origin) entry.origin = originOf(config)
    entry.inFlight = true
    pending.set(id, entry)
    persist()
    const statusUrl = config.url(receiptPath(id, scope))
    const submitUrl = config.url(receiptPath(id))
    let postRejected = false
    const stopChecking = error => postRejected || error.receiptUnavailable || !active(config, scope)
    const request = async (method, body) => {
      if (!active(config, scope)) throw unknown(id)
      const response = await root.fetch(method === 'GET' ? statusUrl : submitUrl, { method, headers: config.headers,
        cache:'no-store', redirect:'error',
        ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000) })
      if (!active(config, scope)) throw unknown(id)
      // A rejected status lookup says nothing about the original write.
      if (method === 'GET' && response.status >= 400 && response.status < 500) {
        const missing = response.status === 404 && isMissingReceipt(response, await response.json().catch(() => null))
        throw Object.assign(unknown(id, missing), { receiptUnavailable:true })
      }
      if (response.status === 401) { postRejected = true; throw Error('AUTH') }
      const value = await response.json()
      if (!active(config, scope)) throw unknown(id)
      if (response.status >= 400) {
        if (response.status >= 500) throw unknown(id)
        postRejected = true
        const error = new Error(value.error || ('HTTP ' + response.status)); error.rpcRejected = true; throw error
      }
      return value
    }
    let status
    try {
      try { status = existing ? await request('GET') : await request('POST', { method: config.method, payload: config.payload,
        ...(proof ? { expectedReceiptScope:proof.receiptScope, expectedEpoch:proof.epoch } : {}) }) }
      catch (error) { if (stopChecking(error)) throw error }
      for (let attempt = 0; active(config, scope) && Date.now() - createdAt < 90000; attempt++) {
        if (status?.phase === 'complete' || status?.phase === 'rejected') {
          entry.phase = status.phase; forget(id)
          return status.result
        }
        if (status?.phase === 'unknown') { entry.phase = 'unknown'; throw unknown(id) }
        await sleep(Math.min(3000, 400 + attempt * 250))
        try { status = await request('GET') }
        catch (error) { if (stopChecking(error)) throw error }
      }
      throw unknown(id)
    } catch (error) {
      if (postRejected) forget(id)
      else { entry.phase = 'unknown'; entry.receiptMissing = error.receiptMissing === true }
      persist()
      throw error
    } finally {
      entry.inFlight = false
    }
  }
  async function check(id) {
    const entry = pending.get(id)
    if (!entry || !active(entry.config, entry.queryScope)) return null
    const {config, queryScope} = entry
    const response = await root.fetch(config.url(receiptPath(id, queryScope)), {
      method:'GET', headers: config.headers, signal: AbortSignal.timeout(15000), cache:'no-store', redirect:'error' })
    if (!active(config, queryScope)) return null
    const value = await response.json()
    if (!active(config, queryScope)) return null
    if (isMissingReceipt(response, value)) return { receiptMissing: true }
    if (response.ok) { entry.phase = value.phase; if (['complete','rejected'].includes(value.phase)) forget(id) }
    return response.ok ? value : null
  }
  function pendingRows() {
    const rows = new Map()
    for (const row of pending.values()) {
      const current = active(row.config, row.queryScope)
      rows.set(row.id, { id: row.id, method: row.method, sessionId: row.sessionId,
        createdAt: row.createdAt, phase: current ? row.phase : 'unknown', origin: row.origin || '',
        receiptMissing: row.receiptMissing === true, current })
    }
    // Receipts persisted for another address/token are still shown, as unknown.
    // They cannot be queried until the user switches back to that connection,
    // but hiding them would let an ambiguous write disappear from the UI.
    for (const row of saved()) {
      if (rows.has(row.id) || (currentScope && row.scope === currentScope)) continue
      rows.set(row.id, { id: row.id, method: row.method, sessionId: row.sessionId, createdAt: row.createdAt,
        phase: 'unknown', origin: row.origin || '', current: false })
    }
    return [...rows.values()].filter(row => row.current || row.phase === 'unknown')
  }
  const api = { supports: method => methods.has(method), requiresReceipt: method => method === 'session.continue' || hostStateWrites.has(method), execute, check, restore,
    dismiss: id => {
      const row = pending.get(id) || saved().find(value => value.id === id)
      if (!row || row.inFlight || (row.phase && row.phase !== 'unknown')) return false
      forget(id)
      return true
    },
    pending: pendingRows }
  root.DshOperations = api
  if (typeof module !== 'undefined') module.exports = api
})(typeof window === 'undefined' ? globalThis : window)
