// Local product preview only. All amounts are integer cents and dates are UTC milliseconds.
;(function (root) {
  'use strict'
  const term = 31 * 86400000, price = 888, limit = 3
  function remaining(host, now) {
    return host.periods.filter(p => p.end > now)
  }
  function plan(account, choices, now) {
    const ids = new Set()
    const rows = account.hosts.map(host => {
      if (!host.id || ids.has(host.id)) throw Error('主机编号重复')
      ids.add(host.id)
      const existing = remaining(host, now)
      const start = Math.max(now, ...existing.map(p => p.end))
      const capacity = Math.max(0, limit - existing.length)
      const count = choices.get(host.id) ?? 0
      if (!Number.isInteger(count) || count < 0 || count > capacity) throw Error('请重新核对可用期数')
      return { host, existing, capacity, count, start, end: start + count * term }
    })
    if ([...choices.keys()].some(id=>!ids.has(id))) throw Error('主机列表有变化')
    const total = rows.reduce((n, row)=>n + row.count, 0)
    const needed = Math.max(0, total - account.codes.length)
    return { rows, total, needed, cents: needed * price, unused: Math.max(0, account.codes.length - total) }
  }
  function allocate(account, choices, now) {
    if (account.closed) throw Error('已停止新激活')
    const proposal = plan(account, choices, now)
    if (!proposal.total || proposal.needed) throw Error('请先核对可用激活码')
    const used = new Set(account.hosts.flatMap(h => h.periods.map(p=>p.id)))
    const codes = account.codes.slice()
    const hosts = proposal.rows.map(({host, start, count})=>{
      const periods = host.periods.slice()
      for (let i=0; i<count; i++) {
        const code = codes.shift()
        if (!code.id || used.has(code.id)) throw Error('激活码已使用')
        used.add(code.id)
        periods.push({ ...code, start, end:start + term })
        start += term
      }
      return { ...host, periods }
    })
    return { hosts, codes }
  }
  function refundInfo(account) {
    const lastEnd = account.hosts.reduce((last,host) =>
      host.periods.reduce((end,p)=>Math.max(end,p.end),last),0)
    return { count:account.codes.length, cents:account.codes.reduce((sum,c)=>sum+c.paid,0), lastEnd }
  }
  const api = { plan, allocate, refundInfo, term, price, limit }
  if (typeof module === 'object' && module.exports) module.exports = api
  else root.RelayPeriods = api
})(globalThis)
