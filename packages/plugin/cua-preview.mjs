// Only the owner's Desktop renderer can convert an appCast texture to JPEG.
// No history, file access, screen selection or input channel is exposed here.
import { randomUUID } from 'node:crypto'

// DSH 0.3.0-rc.4 exposes the selected native handles on the CUA access
// service. Only the original session's live grant can dispatch a window PNG.
// No launch, selection, input, display capture or fallback to another window.
function selectedGrant(ctx, id, appId) {
  if (!appId) return
  const policy = ctx.get?.('cuaAccess')?.policy
  if (!policy?.run || !(policy.clients instanceof Map)) return
  for (const [client, owner] of policy.clients) {
    if (client.disposed || owner.agent?.id !== id || !(owner.handles instanceof Map)) continue
    for (const [handle, selection] of [...owner.handles].reverse()) {
      if (selection.identity?.id === appId && !selection.lifetime?.signal.aborted)
        return { client: new WeakRef(client), selection: new WeakRef(selection), handle }
    }
  }
}

const IDLE_LIMIT = 10 * 60 * 1000

export function createCuaPreview(ctx, now = Date.now) {
  const sessions = new Map()
  let demand, expiry, rendererSeen = -Infinity
  // Keep appCast subscription in the owning Host. A third-party renderer
  // cannot necessarily invoke another extension's remote streaming methods.
  // Forward only a receiver for the single admitted app to Desktop itself.
  const cast = () => ctx.get?.('appCast')
  const blocked = () => ctx.get?.('cuaPreviewPreference')?.blocked?.get?.()
  async function observe(slot) {
    const service = cast()
    if (!service?.events) return
    slot.controller = new AbortController()
    slot.states = []
    try {
      for await (const states of service.events(slot.id, slot.controller.signal)) {
        if (current() !== slot || blocked()) break
        const app = sessions.get(slot.id)?.app
        slot.states = states.flatMap(state => {
          if (state.status !== 'streaming') return [{status:state.status}]
          if (state.window?.appName !== app || typeof state.media?.rx !== 'string') return []
          return [{status:'streaming', window:{appName:app}, media:{rx:state.media.rx}}]
        })
      }
    } catch {
      slot.failed = true
      slot.states = []
    }
  }
  async function capability() {
    const frames = ctx.get?.('frameForwarding')
    const status = await frames?.capabilities?.().catch(() => null)
    return { renderer: now()-rendererSeen < 18000, cast:!!cast()?.events, blocked:!!blocked(),
      gpu:!!status?.supported, reason:String(status?.reason || '').split(':')[0].replace(/[^a-z-]/g,'').slice(0,50) }
  }
  const waiters = new Set()
  const wake = () => { for (const finish of waiters) finish() }
  function drop() {
    const previous = demand
    demand = undefined
    previous?.controller?.abort()
    previous?.finish?.()
    wake()
  }
  function clear(id) {
    if (taking?.id === id) taking.cancel()
    sessions.delete(id)
    if (demand?.id === id) drop()
  }
  function current() {
    if (demand && (demand.until <= now() || !sessions.has(demand.id))) drop()
    return demand
  }
  ctx.on('cua/operation-submit', ({sessionId, method, target}) => {
    if (!sessionId || !target?.appName) return
    if (target.windowId == null) {
      if (sessions.get(sessionId)?.appId !== target.appId) clear(sessionId)
      return
    }
    if (!sessions.has(sessionId) && sessions.size >= 32) clear(sessions.keys().next().value)
    const app = String(target.appName).slice(0, 120)
    const previous = sessions.get(sessionId)
    if (demand?.id === sessionId && (previous?.window !== target.windowId || previous?.app !== app)) drop()
    if (taking?.id === sessionId) taking.cancel()
    const grant = selectedGrant(ctx, sessionId, target.appId)
    sessions.set(sessionId, { app, appId:target.appId, grant, stopped: previous?.stopped, window: target.windowId, method: String(method).slice(0, 48), at: now() })
  })
  ctx.on('session/event', (session, event) => {
    if (event.type === 'turn/end') {
      const state = sessions.get(session.id)
      if (state) state.endedAt = now()
      if (demand?.id === session.id) drop()
    }
    if (['turn/start','session/end-seed'].includes(event.type)) clear(session.id)
  })
  ctx.on('agent/disposed', ({agent}) => clear(agent.id))
  ctx.effect(() => () => { taking?.cancel(); sessions.clear(); clearTimeout(expiry); drop() }, 'dsh-remote: dispose computer preview')

  // Each pull renews a short lease. The caller cannot choose a desktop window.
  function read(id, direct, live) {
    const state = sessions.get(id)
    const available = direct && now() - rendererSeen < 18000
    if (state?.stopped || blocked()) return { available:false, active:false }
    if (!available || !state || state.endedAt != null || now() - state.at > 60000) return { available, active: false }
    const result = { available, active: true, app: state.app, method: state.method }
    if (!live) return result
    const previous = current()
    if (previous && (previous.id !== id || previous.finish)) return { ...result, busy: true }
    if (!previous) {
      demand = { id, key: randomUUID(), until: now() + 1600 }
      void observe(demand)
      wake()
    } else previous.until = now() + 1600
    clearTimeout(expiry)
    expiry = setTimeout(() => { current() }, 1650)
    expiry.unref?.()

    if (demand.frame && now() - demand.time < 1200) {
      result.frame = demand.frame
      demand.frame = undefined
    }
    if (demand.phase || demand.failed) result.phase = demand.failed ? 'error' : demand.phase
    return result
  }
  // Only an explicit LAN request can wait for a single new frame. Never
  // reuse a live lease, retain the JPEG or let a different tab drain it.
  async function snapshot(id, res) {
    const status = read(id, true, false)
    if (!status.active || current() || res.destroyed) return { ...status, busy: true }
    return new Promise(resolve => {
      const slot = { id, key: randomUUID(), until: now()+6500, finish }
      function cancel() { if (demand === slot) drop() }
      function finish(frame) {
        clearTimeout(timeout)
        res.off('close', cancel)
        resolve(frame ? { ...status, frame } : { ...status, missed:true })
      }
      const timeout = setTimeout(cancel, 6500)
      res.once('close', cancel)
      demand = slot
      void observe(slot)
      wake()
    })
  }
  // Separate from the appCast lease: one click, one consent-checked native
  // call, no image history. A shared cooldown also covers concurrent phones.
  let taking, nextShot = 0
  async function capture(id, res, direct) {
    const state = sessions.get(id)
    const unavailable = { code:'unavailable' }
    const target = state?.grant
    const client = target?.client.deref()
    const selection = target?.selection.deref()
    const policy = ctx.get?.('cuaAccess')?.policy
    const valid = () => {
      const owner = policy?.clients?.get(client)
      return client && selection && !client.disposed && !selection.lifetime.signal.aborted &&
        owner?.agent?.id === id && owner.handles.get(target.handle) === selection &&
        !blocked() && !state.stopped && !res.destroyed && sessions.get(id) === state &&
        now() - (state.endedAt ?? state.at) < IDLE_LIMIT
    }
    if (!valid()) return unavailable
    if (taking || current() || now() < nextShot) return {code:'busy'}
    nextShot = now() + (direct ? 1000 : 5000)
    const controller = new AbortController()
    const cancel = () => controller.abort()
    taking = {id,cancel}
    res.once('close',cancel)
    const timer = setTimeout(cancel, 6500)
    try {
      const result = await policy.run(client, target.handle, controller.signal, signal => {
        if (!valid() || signal.aborted) return
        return client.request('screenshot', {appHandle:target.handle, windowId:state.window}, signal)
      })
      if (!valid() || controller.signal.aborted || result?.windowId !== state.window ||
          result.mimeType !== 'image/png' || typeof result.data !== 'string' ||
          result.data.length > 16*1024*1024 || !result.data.startsWith('iVBORw0KGgo') ||
          /[^A-Za-z0-9+/=]/.test(result.data)) return unavailable
      return {app:state.app, frame:'data:image/png;base64,' + result.data}
    } catch (error) {
      return error?.code === 'NATIVE_BUSY' ? {code:'busy'} : unavailable
    } finally {
      taking = undefined
      clearTimeout(timer)
      res.off('close',cancel)
    }
  }
  async function source(input, res) {
    rendererSeen = now()
    if (blocked()) { drop(); return {} }
    let slot = current()
    if (slot && input.key === slot.key && input.stopped) {
      sessions.get(slot.id).stopped = true
      drop()
      return {}
    }
    if (slot && input.key === slot.key && ['waiting','starting','streaming','failed','connected','empty','error'].includes(input.phase)) slot.phase = input.phase
    if (slot && input.key === slot.key && input.app === sessions.get(slot.id)?.app &&
        typeof input.frame === 'string' && input.frame.length < 450000 &&
        /^data:image\/jpeg;base64,\/9j\/[a-z0-9+/]+=*$/i.test(input.frame)) {
      if (slot.finish) {
        demand = undefined
        slot.controller?.abort()
        slot.finish(input.frame)
        return {}
      }
      slot.frame = input.frame
      slot.time = now()
    }
    if (!slot && !input.key && waiters.size < 3) {
      await new Promise(resolve => {
        const finish = () => {
          clearTimeout(timeout)
          waiters.delete(finish)
          res.off('close', finish)
          resolve()
        }
        const timeout = setTimeout(finish, 12000)
        waiters.add(finish)
        res.once('close', finish)
      })
      rendererSeen = now()
      slot = current()
    }
    return slot ? { key: slot.key, sessionId: slot.id, app: sessions.get(slot.id).app, ...(slot.states && {states:slot.states}) } : {}
  }
  return { read, source, snapshot, capture, capability }
}
