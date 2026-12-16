// The 0.3 store mounts before sessionData. Register the dependency only on
// hosts that split the two services so older hosts can still load the probe.
export async function sessionFactory(ctx) {
  if (typeof ctx.sessions.create === 'function') return (id, meta) => ctx.sessions.create(id, { meta })
  const injected = await new Promise(resolve => ctx.inject(['sessionData'], child => resolve(child)))
  return async (id, meta) => {
    const data = await injected.sessionData.create(id, meta)
    const session = ctx.sessions.prepare(data, { mode: 'create' })
    ctx.effect(() => ctx.sessions.enter(session))
    ctx.sessions.announce(session)
    return session
  }
}
