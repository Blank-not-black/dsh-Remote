/* Small transport policy and independent fallback channels. No dependencies. */
'use strict';
;(function(root){
  let weakSamples = [], lastLatencyAt = -Infinity, weakUntil = 0
  const nowMs = () => Date.now()
  function observeLatency(ms, at = nowMs()) {
    if (!Number.isFinite(ms) || at - lastLatencyAt < 5000) return
    lastLatencyAt = at
    weakSamples = [...weakSamples.filter(sample => at - sample.at <= 90000), { ms, at }].slice(-3)
    if (weakSamples.length === 3 && at - weakSamples[0].at >= 25000 && weakSamples.every(sample => sample.ms >= 1200)) {
      weakUntil = at + 90000
    }
    const [before, latest] = weakSamples.slice(-2)
    if (latest && latest.at - before.at >= 10000 && before.ms <= 650 && latest.ms <= 650) weakUntil = 0
  }

  function resetLatency() {
    weakSamples = []
    lastLatencyAt = -Infinity
    weakUntil = 0
  }
  const sharedReads=new Map()
  // Bound the whole read (including response bodies), even if WebView fetch
  // does not reject promptly after a network handoff or an abort.
  function readWithDeadline(read,timeoutMs,signal){
    const controller=new AbortController()
    return new Promise((resolve,reject)=>{
      let timer,settled=false
      const finish=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',cancel);if(error)reject(error);else resolve(value)}
      const cancel=()=>{controller.abort();finish(Object.assign(new Error('Read cancelled'),{name:'AbortError'}))}
      signal?.addEventListener('abort',cancel,{once:true})
      if(signal?.aborted){cancel();return}
      timer=setTimeout(()=>{controller.abort();finish(Object.assign(new Error('Read timed out'),{name:'TimeoutError'}))},timeoutMs)
      try{Promise.resolve(read(controller.signal)).then(value=>finish(null,value),error=>finish(error))}catch(error){finish(error)}
    })
  }
  function shareRead(key,read){
    if(sharedReads.has(key))return sharedReads.get(key)
    const job=Promise.resolve().then(read).finally(()=>{if(sharedReads.get(key)===job)sharedReads.delete(key)})
    sharedReads.set(key,job);return job
  }
  // Public health covers reachability. Automatic selection also needs proof
  // that the gateway accepts this saved credential.
  async function probeGateway(base, { headers, onHealth } = {}) {
    const url = String(base || '').replace(/\/+$/, '')
    if (!url || (headers && !headers.authorization)) return Infinity
    try {
      return await readWithDeadline(async signal => {
        const started = root.performance.now()
        const response = await root.fetch(url + '/health?probe=live&t=' + Date.now(), { signal, cache: 'no-store' })
        if (!response.ok) return Infinity
        const health = await response.json().catch(() => null)
        if (signal.aborted) return Infinity
        if (!isGateway(health)) return Infinity
        onHealth?.(health)
        const latency = Math.round(root.performance.now() - started)
        if (!headers) return latency
        const auth = await checkEventPoll(url + '/api/events.poll', headers, 'host', signal)
        return auth.ok ? latency : Infinity
      }, 3500)
    } catch {
      return Infinity
    }
  }
  function mode(){try{return ['auto','weak','normal'].includes(root.localStorage.getItem('dshNetworkModeV1'))?root.localStorage.getItem('dshNetworkModeV1'):'auto'}catch{return 'auto'}}
  function profile(){
    const selected=mode()
    const weak=selected==='weak'||selected==='auto'&&nowMs()<weakUntil
    return {weak,historyPageSize:weak?20:60,readTimeout:weak?90000:45000,pingTimeout:weak?12000:6000,pollTimeout:weak?45000:30000}
  }
  function setMode(value){if(!['auto','weak','normal'].includes(value))return;try{root.localStorage.setItem('dshNetworkModeV1',value)}catch{};return profile()}
  // 弱网下可选关闭流式输出：只保留已完成的消息与工具结果。
  const STREAM_KEY='dshWeakStreamOff'
  function streamSetting(){try{return root.localStorage.getItem(STREAM_KEY)!=='0'}catch{return true}}
  function streamTrimmed(){return streamSetting()&&profile().weak}
  function replayPollPage(cursors, kind, page, { onReset, beforeReplay, apply }) {
    const since = cursors[kind] || 0
    const epochKey = kind + 'Epoch'
    const reset = page.reset === true || (page.epoch && cursors[epochKey] && cursors[epochKey] !== page.epoch)
      || page.truncated === true || (typeof page.latestSeq === 'number' && page.latestSeq < since)
    if (reset) {
      cursors[kind] = 0
      onReset()
    }
    if (page.epoch) cursors[epochKey] = page.epoch
    beforeReplay?.(page.events, reset ? 0 : since)
    for (const frame of page.baseline || []) apply(frame)
    for (const item of page.events) {
      if (item.seq <= (cursors[kind] || 0)) continue
      cursors[kind] = item.seq
      apply(item.event)
    }
  }
  class PollLoop {
    constructor(options){this.options=options;this.jobs={};this.setTimer=options.setTimer||((fn,ms)=>setTimeout(fn,ms));this.clearTimer=options.clearTimer||(timer=>clearTimeout(timer))}
    stop(kind) {
      for (const key of kind ? [kind] : Object.keys(this.jobs)) {
        const job = this.jobs[key]
        if (!job) continue
        delete this.jobs[key]
        job.controller.abort()
        this.clearTimer(job.timer)
      }
    }
    tick(){
      const pending=[]
      for(const kind of ['mux','host']){
        if (!this.options.active(kind)) { this.stop(kind); continue }
        const previous=this.jobs[kind]
        if(previous?.identity.valid())continue
        previous?.controller.abort();this.clearTimer(previous?.timer)
        const job={identity:this.options.capture(),controller:new AbortController(),failures:0}
        this.jobs[kind]=job;pending.push(this.run(kind,job))
      }
      return Promise.all(pending)
    }
    async run(kind,job){
      let delay
      try{delay=await this.options.read(kind,job.controller.signal)}catch{}
      if(this.jobs[kind]!==job||!job.identity.valid()||!this.options.active(kind)||job.controller.signal.aborted)return
      if(Number.isFinite(delay)){job.failures=0;delay=Math.max(100,delay)}
      else{job.failures++;delay=Math.min(30000,4000*2**Math.min(job.failures-1,3))}
      job.timer=this.setTimer(()=>{job.timer=null;if(this.jobs[kind]===job&&job.identity.valid()&&this.options.active(kind))void this.run(kind,job)},delay)
      job.timer?.unref?.()
    }
  }
  const CHECK_INTERVAL_MS = 15000
  const FRESH_PROBE_MS = 6500
  const EVIDENCE_MS = 45000
  const status = (state, code = '', fields = {}) => ({ state, code, ...fields })
  const checking = () => status('checking')
  const isGateway = value => value?.ok === true && (value.service === 'dsh-remote' ||
    (!value.service && typeof value.version === 'string' &&
      (typeof value.upstreamOk === 'boolean' || typeof value.upstreamReachable === 'boolean')))
  const boundedCode = (value, fallback) => typeof value === 'string' && /^DSH_[A-Z0-9_]{2,40}$/.test(value) ? value : fallback

  function upstreamStatus(health) {
    if (!health || health.upstreamCheckedAt === 0) return checking()
    const at = health.upstreamCheckedAt
    // Freshness is assigned by the client; gateway check timestamps are diagnostic.
    // `phase` lets the label distinguish "DSH is still starting" from "DSH stopped
    // answering"; older gateways omit it and keep the single generic label.
    const phase = typeof health.upstreamPhase === 'string' ? health.upstreamPhase : ''
    const fields = { at, phase, httpStatus: health.upstreamStatus, elapsedMs: health.upstreamLatencyMs }
    if (health.upstreamOk === true || (health.upstreamOk == null && health.upstreamReachable === true &&
        (!health.upstreamStatus || health.upstreamStatus >= 200 && health.upstreamStatus < 300))) return status('ok', '', fields)
    if (health.upstreamReachable === true) return status('degraded', health.upstreamStatus ? 'DSH_HTTP_' + health.upstreamStatus : 'DSH_HTTP_ERROR', fields)
    if (health.upstreamReachable === false || health.upstreamOk === false) {
      return status('unavailable', boundedCode(health.upstreamCode, 'DSH_UNREACHABLE'), fields)
    }
    return checking()
  }

  async function checkEventPoll(url, headers, kind, signal) {
    try {
      return await readWithDeadline(async inner => {
        const reply = await root.fetch(url + '?kind=' + kind + '&wait=0&check=1',
          { headers, signal: inner, cache: 'no-store', redirect: 'error' })
        if (reply.status === 401 || reply.status === 426) return { auth: reply.status, httpStatus: reply.status }
        if (!reply.ok) return { code: 'POLL_HTTP_' + reply.status, httpStatus: reply.status }
        let value
        try { value = await reply.json() } catch { return { code: 'POLL_RESPONSE_INVALID' } }
        return (value?.kind === kind && value.check === true && value.ok === true) ||
          (Array.isArray(value?.events) && (!value.kind || value.kind === kind))
          ? { ok: true } : { code: 'POLL_RESPONSE_INVALID' }
      }, 5000, signal)
    } catch (error) {
      return { code: error?.name === 'TimeoutError' ? 'POLL_PROBE_TIMEOUT' : 'POLL_REQUEST_FAILED' }
    }
  }

  class ConnectionMonitor {
    constructor(options) {
      this.options = options
    }

    current() {
      if (!this.sample?.connection.valid()) {
        this.reset()
        this.sample = {
          connection: this.options.capture(),
          gateway: checking(), upstream: checking(), auth: checking(),
          health: null, failed: 0, provenAt: -Infinity
        }
      }
      return this.sample
    }

    reset() {
      this.sample?.controller?.abort()
      this.sample = null
    }

    suspend() {
      const sample = this.sample
      if (!sample) return
      sample.controller?.abort()
      sample.controller = null
    }

    observeAuth(connection, httpStatus = 200) {
      if (!connection.valid()) return
      const sample = this.current()
      const at = nowMs()
      sample.provenAt = at
      sample.failed = 0
      const gateway = sample.gateway
      sample.gateway = { ...gateway, state: 'ok', at: gateway.at || at }
      const previous = sample.auth
      sample.auth = httpStatus === 401 || httpStatus === 426
        ? status('unavailable', httpStatus === 426 ? 'PAIRING_REQUIRED' : 'AUTH_REJECTED', { at, httpStatus })
        : status('ok', '', { at })
      if (gateway.state !== 'ok' || previous.state !== sample.auth.state || previous.code !== sample.auth.code) this.options.changed()
    }

    recentHealth() {
      const sample = this.current()
      return sample.healthAt && nowMs() - sample.healthAt < EVIDENCE_MS ? sample.health : null
    }

    acceptHealth(sample, health) {
      if (sample.health?.pid !== health.pid || sample.health?.upstream !== health.upstream) {
        sample.upstream = checking()
        sample.upstreamAt = 0
      }
      const incomingTime = health.upstreamCheckedAt || 0
      if (!sample.health || incomingTime >= (sample.health.upstreamCheckedAt || 0) ||
          health.pid !== sample.health.pid || health.upstream !== sample.health.upstream) {
        sample.health = health
        sample.healthAt = nowMs()
        const upstream = upstreamStatus(health)
        if (upstream.state !== 'checking' && (incomingTime !== sample.upstream.at || !sample.upstreamAt)) {
          sample.upstream = upstream
          sample.upstreamAt = nowMs()
        }
        this.options.onHealth?.(sample.connection, health)
      }
    }

    check({ fresh = true } = {}) {
      const sample = this.current()
      const { connection } = sample
      if (!connection.token || !this.options.online()) return Promise.resolve(null)
      if (sample.task && !sample.controller?.signal.aborted && sample.controller) {
        if (fresh && sample.freshSkipped) {
          return sample.task.then(() => this.sample === sample && connection.valid() ? this.check() : null)
        }
        if (fresh) sample.requestFresh = true
        return sample.task
      }
      const controller = new AbortController()
      sample.controller = controller
      sample.requestFresh = fresh
      sample.freshSkipped = false
      const started = nowMs()
      const valid = () => this.sample === sample && sample.controller === controller && connection.valid() && !controller.signal.aborted
      const read = (probe, timeout) => readWithDeadline(async signal => {
        const response = await root.fetch(this.options.healthUrl(connection, probe), { signal, cache: 'no-store', redirect: 'error' })
        if (!response.ok) return { code: 'GATEWAY_HTTP_' + response.status, httpStatus: response.status }
        let health
        try { health = await response.json() } catch { return { code: 'GATEWAY_RESPONSE_INVALID' } }
        return isGateway(health) ? { health } : { code: 'GATEWAY_RESPONSE_INVALID' }
      }, timeout, controller.signal).catch(error => ({ code: error?.name === 'TimeoutError' ? 'GATEWAY_TIMEOUT' : 'GATEWAY_REQUEST_FAILED' }))
      let liveFailed = false, freshFailed = false
      const report = (result, live) => {
        if (!valid()) return
        const at = nowMs()
        if (result.health) {
          this.acceptHealth(sample, result.health)
          sample.provenAt = at
          sample.failed = 0
          // Keep the lightweight probe error available if the other HTTP request succeeded.
          const code = live ? '' : liveFailed ? sample.gateway.code : ''
          sample.gateway = status('ok', code, { at, elapsedMs: at - started })
          if (live) observeLatency(at - started, at)
        } else if (live) {
          liveFailed = true
          const canReach = at - sample.provenAt < EVIDENCE_MS
          sample.gateway = status(canReach ? 'ok' : 'checking', result.code,
            { at, elapsedMs: at - started, httpStatus: result.httpStatus })
        } else {
          freshFailed = true
        }
        this.options.changed()
      }
      const healthCheck = read('live', 3500).then(async result => {
        report(result, true)
        if (!valid()) return
        // The gateway refreshes its snapshot itself. Confirm a fault or an old
        // sample with a fresh probe after publishing gateway liveness.
        const current = sample.upstreamAt && nowMs() - sample.upstreamAt < EVIDENCE_MS
        if (sample.requestFresh || !result.health || !current || sample.upstream.state !== 'ok') {
          report(await read('fresh', FRESH_PROBE_MS), false)
        } else sample.freshSkipped = true
      })
      const auth = this.options.pollUrl && started - (sample.auth.at || 0) >= EVIDENCE_MS
        ? checkEventPoll(this.options.pollUrl(connection), this.options.headers(connection), 'mux', controller.signal).then(result => {
          if (valid() && (sample.auth.at || 0) <= started && (result.ok || result.auth)) {
            this.observeAuth(connection, result.auth || 200)
          }
        }) : null
      sample.task = Promise.all([healthCheck, auth]).then(() => {
        if (!valid()) return null
        if (liveFailed && freshFailed && sample.provenAt < started) {
          sample.failed++
          if (sample.failed >= 2 && nowMs() - sample.provenAt >= EVIDENCE_MS) {
            sample.gateway = { ...sample.gateway, state: 'unavailable' }
          }
        }
        this.options.changed()
        return sample.health
      }).finally(() => {
        if (this.sample === sample && sample.controller === controller) sample.task = null
      })
      return sample.task
    }

    snapshot({ configured, online, recovering, channels, syncing }) {
      const sample = this.current()
      const upstream = sample.upstreamAt && nowMs() - sample.upstreamAt >= EVIDENCE_MS
        ? status('checking', 'DSH_SAMPLE_STALE', { at: sample.upstream.at }) : sample.upstream
      const links = { gateway: sample.gateway, auth: sample.auth, dsh: upstream,
        mux: channels.mux, host: channels.host, sync: syncing || status('ok') }
      let primary
      if (!configured) primary = 'unconfigured'
      else if (!online) primary = 'deviceOffline'
      else if (links.auth.code === 'PAIRING_REQUIRED') primary = 'pairing'
      else if (links.auth.code === 'AUTH_REJECTED') primary = 'auth'
      else if (links.gateway.state === 'unavailable') primary = 'gatewayOffline'
      else if (upstream.state === 'unavailable') {
        primary = upstream.phase === 'starting' ? 'dshStarting'
          : upstream.phase === 'stopped' ? 'dshStopped'
            : upstream.phase === 'timeout' ? 'dshTimeout'
              : 'dshOffline'
      }
      else if (upstream.state === 'degraded') primary = 'dshDegraded'
      else if (recovering) primary = 'recovering'
      else if (upstream.state !== 'ok') primary = 'checking'
      else if (Object.values(channels).some(link => link.state === 'poll')) primary = 'poll'
      else if (Object.values(channels).some(link => link.state === 'degraded')) primary = 'partial'
      else if (links.mux.state === 'ws' && links.host.state === 'ws') primary = 'online'
      else if (links.mux.state === 'ws' || links.host.state === 'ws') primary = 'partial'
      else primary = 'checking'
      return { primary, links }
    }
  }

  const CHANNELS = ['mux', 'host']
  const PROBE_TIMEOUT_MS = 6000
  const STABLE_WS_MS = 30000
  const FALLBACK_MIN_SPAN_MS = 10000
  // A page hidden longer than this cannot rely on surviving NAT/app-suspend.
  const RESUME_PROBE_SKIP_MS = 60000

  function socketId() {
    const bytes = root.crypto?.getRandomValues?.(new Uint8Array(16))
    return bytes ? Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('') : ''
  }

  function createChannel() {
    return { failures: 0, firstFailure: 0, attemptCount: 0, poll: false, pollReady: false, link: checking() }
  }

  class RealtimeStreams {
    constructor(options) {
      this.options = options
      this.channels = Object.fromEntries(CHANNELS.map(kind => [kind, createChannel()]))
      this.pollLoop = new PollLoop({
        active: kind => this.options.enabled() && this.channels[kind].poll,
        capture: () => this.options.capture(),
        read: (kind, signal) => this.options.poll(kind, signal)
      })
    }

    isPolling(kind) {
      return this.channels[kind].poll
    }

    pollResult(kind, ready, code = '') {
      const channel = this.channels[kind]
      if (!channel.poll) return
      if (channel.pollReady === ready && (ready || channel.link.code === code)) return
      channel.pollReady = ready
      this.setLink(kind, ready ? 'poll' : 'recovering', ready ? 'WS_FALLBACK' : code)
    }

    setLink(kind, state, code = '', fields = {}) {
      this.channels[kind].link = status(state, code, { at: nowMs(), ...fields })
      this.options.changed()
    }

    repair() {
      if (!this.options.enabled()) return
      void this.pollLoop.tick()
      for (const kind of CHANNELS) this.open(kind)
    }

    async open(kind) {
      const channel = this.channels[kind]
      if (!this.options.enabled() || channel.attempt || channel.retry || channel.socket) return
      const connection = this.options.capture()
      const attempt = {}
      channel.attempt = attempt
      const valid = () => this.channels[kind] === channel && channel.attempt === attempt && connection.valid()
      let ticket
      try {
        ticket = await this.options.ticket()
        if (!valid()) return
        this.options.auth(connection, 200)
      } catch (error) {
        if (!valid()) return
        if (error.unsupported) ticket = ''
        else {
          channel.attempt = null
          if (error.status === 401 || error.status === 426) this.options.auth(connection, error.status)
          const code = error.status ? 'WS_TICKET_HTTP_' + error.status : 'WS_TICKET_REQUEST_FAILED'
          this.retry(kind, connection, code, { httpStatus: error.status })
          return
        }
      }
      if (!valid()) return
      if (!this.options.enabled()) { channel.attempt = null; return }
      const id = socketId()
      const scope = this.options.scope()
      let ws
      try {
        const base = (connection.server || root.location.origin).replace(/\/+$/, '')
        const url = new URL(base + '/api/events.' + kind)
        url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
        url.searchParams.set(ticket ? 'ticket' : 'token', ticket || connection.token)
        url.searchParams.set('client', scope.client)
        if (scope.id) url.searchParams.set('clientId', scope.id)
        if (id) url.searchParams.set('stream', id)
        const Socket = this.options.Socket || root.WebSocket
        ws = new Socket(url.href)
      } catch {
        channel.attempt = null
        this.retry(kind, connection, 'WS_START_FAILED')
        return
      }
      channel.socket = ws
      channel.socketId = id
      channel.connection = connection
      channel.pendingFrames = []
      channel.pendingBytes = 0
      const opened = () => valid() && channel.socket === ws
      channel.deadline = setTimeout(() => {
        if (opened()) this.onSocketLost(kind, channel, connection, 'WS_HANDSHAKE_TIMEOUT')
      }, 12000)
      ws.onopen = () => {
        if (!opened()) return
        clearTimeout(channel.deadline)
        channel.openedAt = nowMs()
        this.options.auth(connection, 200)
        if (channel.poll) {
          this.verify(kind, false)
          return
        }
        this.promote(kind, false)
      }
      ws.onmessage = message => {
        if (!opened()) return
        let frame
        try { frame = JSON.parse(message.data) } catch { return }
        if (frame?.type === 'relay/ws-probe') {
          if (channel.probe && frame.nonce === channel.probe.nonce) channel.probe.finish(true)
          return
        }
        // During poll handover, hold the candidate socket's initial replay until
        // the channel is verified. Long message bodies are recovered via history.
        if (channel.poll) {
          if (channel.pendingBytes + message.data.length <= 262144 && channel.pendingFrames.length < 128) {
            channel.pendingBytes += message.data.length
            channel.pendingFrames.push(frame)
          }
          return
        }
        this.options.frame(kind, frame)
      }
      ws.onclose = event => {
        if (!opened()) return
        const code = channel.openedAt ? 'WS_CLOSED' : 'WS_HANDSHAKE_FAILED'
        this.onSocketLost(kind, channel, connection, code, { closeCode: Number(event.code) || 0 })
      }
      ws.onerror = () => { try { ws.close() } catch {} }
    }

    promote(kind, restoring) {
      const channel = this.channels[kind]
      root.DshDiagnostics?.record('stream.state', { channel: kind, status: 'open' })
      const queued = channel.pendingFrames
      channel.pendingFrames = []
      channel.pendingBytes = 0
      channel.attemptCount = 0
      if (restoring) {
        channel.poll = false
        channel.pollReady = false
        this.pollLoop.stop(kind)
      }
      this.setLink(kind, 'ws')
      this.options.opened(kind, restoring)
      for (const frame of queued) this.options.frame(kind, frame)
    }

    verify(kind, retained) {
      const channel = this.channels[kind]
      const connection = channel.connection
      const ws = channel.socket
      if (!ws || channel.probe || !connection?.valid()) return
      const nonce = channel.socketId && socketId()
      const supported = this.options.continuity(kind) && nonce
      const controller = new AbortController()
      const finish = (ok, code = 'WS_PROBE_TIMEOUT') => {
        if (channel.probe?.controller !== controller) return
        this.cancelProbe(channel)
        if (!connection.valid() || channel.socket !== ws || !this.options.enabled()) return
        if (ok) {
          this.options.auth(connection, 200)
          if (retained && !channel.poll) this.setLink(kind, 'ws')
          else this.promote(kind, true)
        } else if (retained && !channel.poll) {
          this.close(kind)
          this.setLink(kind, 'recovering', code)
          this.open(kind)
        } else {
          this.close(kind)
          this.retry(kind, connection, code)
        }
      }
      const timer = setTimeout(() => finish(!supported && !retained), PROBE_TIMEOUT_MS)
      channel.probe = { nonce, controller, finish, timer }
      if (!channel.poll) this.setLink(kind, 'recovering')
      if (!supported) {
        if (retained) finish(false, 'WS_PROBE_UNSUPPORTED')
        return
      }
      const url = this.options.pollUrl(connection) + '?kind=' + kind + '&stream=' +
        channel.socketId + '&wsProbe=' + nonce
      void root.fetch(url, { headers: this.options.headers(connection), signal: controller.signal, cache: 'no-store', redirect: 'error' })
        .then(response => {
          if (channel.probe?.controller !== controller || !connection.valid()) return
          if (response.status === 401 || response.status === 426) this.options.auth(connection, response.status)
          if (response.status !== 204) finish(false, 'WS_PROBE_HTTP_' + response.status)
        }, () => finish(false, 'WS_PROBE_REQUEST_FAILED'))
    }

    cancelProbe(channel) {
      const probe = channel.probe
      if (!probe) return
      channel.probe = null
      clearTimeout(probe.timer)
      probe.controller.abort()
    }

    close(kind) {
      const channel = this.channels[kind]
      this.cancelProbe(channel)
      clearTimeout(channel.deadline)
      clearTimeout(channel.retry)
      channel.retry = null
      channel.attempt?.controller?.abort()
      channel.attempt = null
      const ws = channel.socket
      channel.socket = null
      channel.openedAt = 0
      channel.pendingFrames = []
      try { ws?.close() } catch {}
    }

    reset() {
      this.pollLoop.stop()
      for (const kind of CHANNELS) {
        this.close(kind)
        this.channels[kind] = createChannel()
      }
    }

    suspend() {
      this.pollLoop.stop()
      // Remember when the page went away: after a long freeze the retained
      // socket is usually dead and the 6s continuity probe only delays recovery.
      this.suspendedAt = nowMs()
      for (const kind of CHANNELS) {
        const channel = this.channels[kind]
        this.cancelProbe(channel)
        clearTimeout(channel.retry)
        channel.retry = null
        // A pending handshake cannot be treated as recent failure after suspension.
        if (!channel.openedAt) this.close(kind)
      }
    }

    resume() {
      const suspendedFor = this.suspendedAt ? nowMs() - this.suspendedAt : 0
      this.suspendedAt = 0
      for (const kind of CHANNELS) {
        const channel = this.channels[kind]
        channel.failures = 0
        channel.firstFailure = 0
        channel.attemptCount = 0
        if (!channel.socket || !channel.openedAt) continue
        if (suspendedFor >= RESUME_PROBE_SKIP_MS) {
          // The socket through a frozen browser is almost certainly gone; probing
          // it costs the full timeout before the replacement connection starts.
          this.close(kind)
          this.setLink(kind, 'recovering', 'WS_RESUME_REPLACED')
          void this.open(kind)
        } else {
          this.verify(kind, true)
        }
      }
      this.repair()
    }

    async onSocketLost(kind, channel, connection, code, fields = {}) {
      const at = nowMs()
      const wasStable = channel.openedAt && at - channel.openedAt >= STABLE_WS_MS
      root.DshDiagnostics?.record('stream.state', { channel: kind, status: 'closed', closeCode: fields.closeCode })
      this.close(kind)
      if (!this.options.enabled() || !connection.valid()) return
      if (wasStable || at - channel.firstFailure > 120000) {
        channel.failures = 0
        channel.firstFailure = 0
      }
      if (!channel.failures++) channel.firstFailure = at
      if (!channel.poll && channel.failures >= 3 && at - channel.firstFailure >= FALLBACK_MIN_SPAN_MS) {
        const attempt = { controller: new AbortController() }
        channel.attempt = attempt
        this.setLink(kind, 'recovering', code, fields)
        const result = await checkEventPoll(this.options.pollUrl(connection), this.options.headers(connection), kind, attempt.controller.signal)
        if (channel.attempt !== attempt || !connection.valid() || this.channels[kind] !== channel) return
        channel.attempt = null
        if (!this.options.enabled()) return
        if (result.auth) this.options.auth(connection, result.auth)
        if (result.ok) {
          this.options.auth(connection, 200)
          channel.poll = channel.pollReady = true
          root.DshDiagnostics?.record('poll.state', { channel: kind, status: 'poll' })
          this.options.pollStarted(kind)
          void this.pollLoop.tick()
        } else {
          code = result.code || code
          fields = { ...fields, httpStatus: result.httpStatus }
        }
      }
      this.retry(kind, connection, code, fields)
    }

    retry(kind, connection, code, fields = {}) {
      const channel = this.channels[kind]
      if (!this.options.enabled() || !connection.valid()) return
      const base = channel.poll ? STABLE_WS_MS : Math.min(1500 * 2 ** Math.min(channel.attemptCount++, 6), 60000)
      const delay = Math.round(base * (0.8 + Math.random() * 0.4))
      channel.retry = setTimeout(() => {
        channel.retry = null
        if (connection.valid() && this.channels[kind] === channel) void this.open(kind)
      }, delay)
      this.setLink(kind, channel.pollReady ? 'poll' : 'recovering', code, { ...fields, retryAt: nowMs() + delay })
      root.DshDiagnostics?.record('stream.retry', { channel: kind, attempt: channel.attemptCount, delayMs: delay })
    }
  }

  function connectionLabel(primary, english) {
    const labels = {
      unconfigured: ['未连接', 'Connect host'], deviceOffline: ['设备离线', 'Device offline'],
      pairing: ['需配对', 'Pair device'], auth: ['鉴权失败', 'Access denied'],
      gatewayOffline: ['网关无响应', 'Gateway not responding'], dshOffline: ['DSH 无响应', 'DSH not responding'],
      dshStarting: ['DSH 启动中', 'DSH starting'], dshStopped: ['DSH 未启动', 'DSH not running'],
      dshTimeout: ['DSH 响应超时', 'DSH timed out'],
      dshDegraded: ['DSH 响应异常', 'DSH response error'], recovering: ['恢复连接中', 'Reconnecting'],
      checking: ['检查连接中', 'Checking connection'], poll: ['轮询接收中', 'Polling'],
      online: ['已连接', 'Connected'], partial: ['实时部分可用', 'Realtime partially available']
    }
    return (labels[primary] || labels.checking)[english ? 1 : 0]
  }

  function linkLabel(state, english) {
    const labels = {
      idle: ['未开始', 'Idle'], checking: ['检查中', 'Checking'], ok: ['正常', 'Available'],
      ws: ['实时', 'Realtime'], poll: ['轮询', 'Polling'], recovering: ['恢复中', 'Recovering'],
      unavailable: ['无响应或被拒绝', 'Unavailable'], degraded: ['异常', 'Degraded'], cached: ['使用缓存', 'Using cache']
    }
    return (labels[state] || labels.checking)[english ? 1 : 0]
  }

  function preferences(){
    const panel=root.document?.getElementById('settings-page-general');if(!panel)return
    const desktop=panel.classList.contains('ds-settings')
    let row=root.document.getElementById('network-preferences')
    if(!row){
      row=root.document.createElement('div');row.id='network-preferences';row.className=desktop?'ds-setting-row':'setting-row'
      const copy=root.document.createElement('div'),title=root.document.createElement('div'),detail=root.document.createElement('div'),select=root.document.createElement('select')
      title.dataset.networkTitle='';detail.dataset.networkDetail='';title.className=desktop?'ds-setting-name':'setting-name';detail.className=desktop?'ds-setting-desc':'setting-desc';select.id='network-mode';select.className='setting-select'
      for(const value of ['auto','weak','normal']){const option=root.document.createElement('option');option.value=value;select.append(option)}
      copy.append(title,detail);row.append(copy,select)
      const target=panel.querySelector('[data-workflow-settings-slot="input"]')||panel
      target.append(row)
      const section=target.closest?.('.workflow-settings-section');if(section)section.hidden=false
      select.addEventListener('change',()=>{setMode(select.value);root.applyStreamPreference?.();root.enhanceCustomSelect?.(select)})
    }
    let streamRow=root.document.getElementById('network-stream-preferences')
    if(!streamRow){
      streamRow=root.document.createElement('div');streamRow.id='network-stream-preferences';streamRow.className=desktop?'ds-setting-row':'setting-row'
      const copy=root.document.createElement('div'),title=root.document.createElement('div'),detail=root.document.createElement('div'),label=root.document.createElement('label'),input=root.document.createElement('input'),slider=root.document.createElement('span')
      title.dataset.streamTitle='';detail.dataset.streamDetail='';title.className=desktop?'ds-setting-name':'setting-name';detail.className=desktop?'ds-setting-desc':'setting-desc'
      input.type='checkbox';input.id='opt-weak-stream-off';label.className=desktop?'ds-switch':'switch';slider.className=desktop?'ds-slider':'slider'
      label.append(input,slider);copy.append(title,detail);streamRow.append(copy,label)
      const target=panel.querySelector('[data-workflow-settings-slot="input"]')||panel
      target.append(streamRow)
      const section=target.closest?.('.workflow-settings-section');if(section)section.hidden=false
      input.addEventListener('change',()=>{try{root.localStorage.setItem(STREAM_KEY,input.checked?'1':'0')}catch{};root.applyStreamPreference?.()})
    }
    const english=root.I18N?.lang==='en'
    row.querySelector('[data-network-title]').textContent=english?'Network mode':'网络模式'
    row.querySelector('[data-network-detail]').textContent=english?'Weak mode loads fewer history entries and allows longer read waits. Sending is never retried automatically.':'弱网模式减少每页历史条数、延长读取等待；发送操作不会自动重试。'
    const select=row.querySelector('select');select.setAttribute('aria-label',english?'Network mode':'网络模式');['auto','weak','normal'].forEach((v,i)=>select.options[i].textContent=(english?['Automatic','Weak network','Standard']:['自动判断','弱网优先','标准模式'])[i]);select.value=mode();root.enhanceCustomSelect?.(select);root.syncCustomSelect?.(select)
    const streamInput=streamRow.querySelector('input');if(streamInput){streamInput.checked=streamSetting();streamInput.setAttribute('aria-label',english?'Disable streaming on weak networks':'弱网时关闭流式输出')}
    const streamTitle=streamRow.querySelector('[data-stream-title]'),streamDetail=streamRow.querySelector('[data-stream-detail]')
    if(streamTitle)streamTitle.textContent=english?'No streaming on weak networks':'弱网时关闭流式输出'
    if(streamDetail)streamDetail.textContent=english?'Show only finished messages and tool results on weak networks; live thinking and calls that have not returned stay hidden.':'弱网下只显示已完成的消息和工具结果，隐藏流式思考和尚未返回的工具调用；标准网络不受影响。'
  }
  const api={profile,setMode,PollLoop,replayPollPage,ConnectionMonitor,RealtimeStreams,CHECK_INTERVAL_MS,connectionLabel,linkLabel,checkEventPoll,shareRead,readWithDeadline,probeGateway,observeLatency,resetLatency,preferences,streamTrimmed}
  if(typeof module!=='undefined'&&module.exports)module.exports=api
  else{root.DshNetwork=api;root.document.addEventListener('DOMContentLoaded',()=>{preferences();new MutationObserver(preferences).observe(root.document.documentElement,{attributes:true,attributeFilter:['lang']})})}
})(typeof window==='undefined'?globalThis:window)
