'use strict'

const $ = id => document.getElementById(id)
const put = (id, value) => { $(id).textContent = value }
const formatTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
})
const time = value => formatTime.format(value)
const labels = {
  SPONSOR_RELAY_SUSTAINED_TRAFFIC: '持续高流量',
  SPONSOR_RELAY_REQUEST_SURGE: '请求量激增',
  SPONSOR_RELAY_POLICY_REJECTIONS: '传输策略拒绝激增',
  SPONSOR_RELAY_ROUTE_AUTH_FAILURES: '路由认证失败激增',
  SPONSOR_RELAY_FAILURE_SURGE: '中转故障激增',
  SPONSOR_RELAY_HOST_OFFLINE: '主机控制连接持续离线',
  SPONSOR_RELAY_QUOTA_ALERT: '流量额度告警'
}
const reasons = { MONTHLY_QUOTA_EXCEEDED: '服务期额度已用完', QUOTA_STORAGE_UNAVAILABLE: '额度账本暂不可读' }
let token = '', request, lastTime, samples = []

function bytes(value) {
  for (const [unit, scale] of [['GB', 1e9], ['MB', 1e6], ['KB', 1e3]]) {
    if (value >= scale) return (value / scale).toFixed(1) + ' ' + unit
  }
  return value + ' B'
}

function drawTraffic() {
  const canvas = $('traffic-chart'), width = canvas.clientWidth, height = canvas.clientHeight
  if (!width || !height) return
  const scale = window.devicePixelRatio || 1
  canvas.width = Math.round(width * scale)
  canvas.height = Math.round(height * scale)
  const context = canvas.getContext('2d')
  if (!context) return
  context.scale(scale, scale)
  const max = Math.max(1, ...samples.map(sample => sample.total)), stride = width / 60
  const style = getComputedStyle(canvas)
  const basic = style.getPropertyValue('--accent'), daily = style.getPropertyValue('--daily')
  samples.forEach((sample, index) => {
    if (!sample.total) return
    const x = (60 - samples.length + index) * stride, w = Math.max(1, stride - 1)
    const bar = Math.max(2, sample.total / max * height)
    const base = bar * sample.bytes / sample.total
    context.fillStyle = basic
    context.fillRect(x, height - base, w, base)
    context.fillStyle = daily
    context.fillRect(x, height - bar, w, bar - base)
  })
}

function showTraffic(traffic, at) {
  samples = (traffic?.samples || []).map(s => ({ ...s, total: s.bytes + (s.dailyBytes ?? 0) }))
  const complete = samples.length > 0 && samples.every(s => Number.isFinite(s.dailyBytes))
  const total = samples.reduce((sum, s) => sum + s.total, 0)
  const basic = samples.reduce((sum, s) => sum + s.bytes, 0)
  const peak = Math.max(0, ...samples.map(s => s.total))
  put('traffic-scope', complete ? '全站合计' : '仅基础档')
  put('traffic-total', samples.length ? bytes(total) : '—')
  put('traffic-basic', samples.length ? bytes(basic) : '—')
  put('traffic-daily', complete ? bytes(total - basic) : '—')
  $('traffic-chart').hidden = !total
  put('traffic-summary', total ? '峰值 ' + bytes(peak) + '/分钟，本分钟 ' + bytes(samples.at(-1).total)
    : samples.length ? '采样时段内没有记账流量。' : '暂无流量采样。')
  if (!samples.length) return put('traffic-status', '')
  const start = Math.max(traffic.since, samples[0].at)
  put('traffic-status', '北京时间 ' + time(start) + ' 至 ' + time(at) +
    (traffic.lastByteAt != null ? '\n最近记账 ' + time(traffic.lastByteAt) : '') +
    (complete ? '\n仅统计双向转发流量，服务重启后重新采样。' : '\n当前服务未提供按日流量。'))
}

function showSnapshot({ at, orders, hosts, quota, traffic, alerts, alertChannel }) {
  put('pending-orders', orders.pending)
  put('approved-orders', orders.approved)
  put('active-hosts', hosts.active)
  put('bound-hosts', hosts.bound)
  put('online-hosts', hosts.online)
  put('paired-hosts', hosts.paired)
  put('order-age', orders.oldestPendingAt == null ? '' : '最早待审提交于北京时间 ' + time(orders.oldestPendingAt))
  put('pairing-summary', hosts.devices + ' 台有效配对设备，' + hosts.pairingUnknown + ' 台已绑定主机的配对状态未知。')
  put('used-quota', bytes(quota.usedBytes) + ' / ' + bytes(quota.limitBytes))
  put('quota-alerts', quota.nearLimit + ' / ' + quota.exhausted)
  put('quota-status', '各主机当前服务期合计剩余 ' + bytes(quota.remainingBytes) + '。接近上限指已用达 80% 且未用满。' +
    (quota.unavailable ? quota.unavailable + ' 台主机的额度暂不可读。' : ''))
  showTraffic(traffic, at)
  put('alert-channel-status', { hermes: '已配置 Hermes 提醒。', email: '已配置邮件提醒。' }[alertChannel] || '尚未配置外部提醒。')
  $('operational-alerts').replaceChildren(...alerts.map(alert => {
    const item = document.createElement('li')
    const detail = alert.durationSeconds != null
      ? '持续 ' + Math.floor(alert.durationSeconds / 60) + ' 分钟，请求失败 ' + alert.count + ' 次'
      : reasons[alert.code] || alert.code
    item.textContent = [time(alert.at), labels[alert.event] || alert.event, detail].filter(Boolean).join(' · ')
    return item
  }))
  $('alerts-none').hidden = alerts.length > 0
  lastTime = at
  $('monitor-login').hidden = true
  $('monitor-content').hidden = false
  put('monitor-status', '更新于北京时间 ' + time(at))
  drawTraffic()
}

const views = [...$('monitor-views').querySelectorAll('button')]
const picker = $('poll-picker'), body = $('feedback-body')
let view = 'overview', page = 1, feedbackRequest, selectedPoll

function element(tag, text) {
  const node = document.createElement(tag)
  node.textContent = text
  return node
}

function renderQuestion(q) {
  const item = document.createElement('article')
  item.append(element('h3', q.question), element('small', q.total + ' 份作答 · ' +
    (q.type === 'multiple' ? '多选，每项占本题作答数的比例，合计可超过 100%' : '单选')))
  for (const option of q.options) {
    const row = document.createElement('div'), bar = document.createElement('progress')
    const percent = q.total ? Math.round(option.count * 1000 / q.total) / 10 + '%' : '—'
    row.className = 'poll-option'
    row.append(element('span', option.label), element('strong', option.count + ' 票 · ' + percent))
    bar.setAttribute('aria-hidden', 'true')
    bar.max = q.total || 1
    bar.value = option.count
    item.append(row, bar)
  }
  return item
}

function renderEntry(entry) {
  const item = document.createElement('article')
  const label = entry.question || ({ bug: '问题报告', suggestion: '建议', other: '其他' })[entry.type]
  item.append(element('small', [label, entry.at == null ? '' : time(entry.at)].filter(Boolean).join(' · ')),
    element('p', entry.text))
  return item
}

function showFeedback(data) {
  const { polls, entries, pages } = data
  const poll = polls.find(p => p.pollId === selectedPoll?.pollId && p.announcementId === selectedPoll?.announcementId) || polls[0]
  if (view !== 'feedback') {
    selectedPoll = poll && { pollId: poll.pollId, announcementId: poll.announcementId }
    picker.replaceChildren(...polls.map(p => {
      const option = element('option', p.title + (p.status === 'closed' ? '（已结束）' : '（进行中）'))
      option.value = JSON.stringify({ pollId: p.pollId, announcementId: p.announcementId })
      option.selected = p === poll
      return option
    }))
    picker.hidden = polls.length < 2
  } else picker.hidden = true
  const regular = view === 'feedback'
  const heading = view === 'comments' ? '问卷留言' : '投票结果'
  put('feedback-title', regular ? '普通反馈' : !poll ? '暂无已发布的问卷' : picker.hidden ? poll.title : heading)
  const summary = regular ? data.feedbackCount + ' 条反馈' : !poll ? '' :
    [poll.status === 'closed' ? '已结束' : '进行中', poll.submissions + ' 份有效提交', poll.commentCount + ' 条留言'].join(' · ')
  put('feedback-status', (summary ? summary + '\n' : '') + '数据截至北京时间 ' + time(data.at))
  if (view === 'polls') {
    body.replaceChildren(...(poll?.questions || []).map(renderQuestion))
    if (poll && !poll.questions.length) body.append(element('p', '本问卷只有文字题，请查看问卷留言。'))
    if (poll?.commentCount) {
      const link = element('button', '查看问卷留言（' + poll.commentCount + '）')
      link.addEventListener('click', () => switchView('comments'))
      body.append(link)
    }
  } else {
    body.replaceChildren(...entries.map(renderEntry))
    if (!entries.length && (poll || regular)) body.append(element('p', regular ? '暂无普通反馈。' : '暂无问卷留言。'))
    page = data.page
    put('feedback-page', page + ' / ' + pages)
    $('feedback-prev').disabled = page <= 1
    $('feedback-next').disabled = page >= pages
  }
  $('feedback-pages').hidden = !(pages > 1)
}

async function loadFeedback(clear = false) {
  if (view === 'overview' || !token) return
  if (feedbackRequest && !clear) return
  feedbackRequest?.abort()
  const current = feedbackRequest = new AbortController()
  const timer = setTimeout(() => current.abort(), 8000)
  if (clear) {
    body.replaceChildren()
    $('feedback-pages').hidden = true
    put('feedback-status', '正在读取…')
  }
  const params = new URLSearchParams({ view, page })
  if (view === 'comments' && selectedPoll) {
    params.set('announcement', selectedPoll.announcementId)
    params.set('poll', selectedPoll.pollId)
  }
  try {
    const response = await fetch('/sponsor/api/operations/feedback?' + params, {
      headers: { authorization: 'Bearer ' + token }, credentials: 'omit', cache: 'no-store', signal: current.signal
    })
    if (feedbackRequest !== current) return
    if (response.status === 401) return logout('监控密钥无效，请重新输入。')
    if (response.status === 404 && params.has('poll')) {
      selectedPoll = undefined
      return loadFeedback(true)
    }
    if (!response.ok) throw Error()
    const data = await response.json()
    if (feedbackRequest === current) showFeedback(data)
  } catch {
    if (feedbackRequest === current) {
      body.replaceChildren()
      $('feedback-pages').hidden = true
      put('feedback-status', '暂时读不到投票与反馈，请稍后刷新。')
    }
  } finally {
    clearTimeout(timer)
    if (feedbackRequest === current) feedbackRequest = undefined
  }
}

function switchView(next, nextPage = 1) {
  feedbackRequest?.abort()
  feedbackRequest = undefined
  view = next
  page = nextPage
  for (const button of views) button.setAttribute('aria-pressed', String(button.dataset.view === view))
  $('monitor-overview').hidden = view !== 'overview'
  $('feedback-panel').hidden = view === 'overview'
  picker.hidden = true
  picker.replaceChildren()
  body.replaceChildren()
  put('feedback-title', '')
  put('feedback-status', '')
  put('feedback-page', '')
  if (view === 'overview') drawTraffic()
  else {
    void loadFeedback(true)
    $('monitor-views').scrollIntoView({ block: 'nearest' })
  }
}

for (const button of views) button.addEventListener('click', () => switchView(button.dataset.view))
picker.addEventListener('change', () => {
  selectedPoll = JSON.parse(picker.value)
  switchView(view)
})
$('feedback-prev').addEventListener('click', () => switchView(view, page - 1))
$('feedback-next').addEventListener('click', () => switchView(view, page + 1))

function logout(status = '') {
  request?.abort()
  request = undefined
  token = ''
  lastTime = undefined
  samples = []
  selectedPoll = undefined
  switchView('overview')
  $('monitor-content').hidden = true
  $('monitor-login').hidden = false
  $('monitor-token').value = ''
  $('monitor-refresh').disabled = false
  $('monitor-login').querySelector('button').disabled = false
  $('monitor-content').querySelectorAll('dd, p').forEach(node => { if (node.id !== 'alerts-none') node.textContent = '' })
  $('operational-alerts').replaceChildren()
  $('traffic-chart').width = 0
  put('monitor-status', status)
}

async function refresh() {
  if (!token || request) return
  void loadFeedback()
  const current = request = new AbortController()
  const timer = setTimeout(() => current.abort(), 8000)
  const buttons = [$('monitor-refresh'), $('monitor-login').querySelector('button')]
  buttons.forEach(button => { button.disabled = true })
  try {
    const response = await fetch('/sponsor/api/operations', {
      headers: { authorization: 'Bearer ' + token }, credentials: 'omit', cache: 'no-store', signal: current.signal
    })
    if (request !== current) return
    if (response.status === 401) { logout('监控密钥无效，请重新输入。'); return }
    if (!response.ok) throw Error()
    const data = await response.json()
    if (request === current) {
      $('monitor-views').hidden = !data.feedbackEnabled
      if (!data.feedbackEnabled && view !== 'overview') switchView('overview')
      showSnapshot(data)
    }
  } catch {
    if (request === current) put('monitor-status', lastTime == null ? '暂时读不到监控数据，请重试。' : '刷新失败。当前显示北京时间 ' + time(lastTime) + ' 的数据。')
  } finally {
    clearTimeout(timer)
    if (request === current) {
      request = undefined
      buttons.forEach(button => { button.disabled = false })
    }
  }
}

$('monitor-login').addEventListener('submit', event => {
  event.preventDefault()
  if (request) return
  token = $('monitor-token').value.trim()
  $('monitor-token').value = ''
  void refresh()
})
$('monitor-logout').addEventListener('click', () => logout())
$('monitor-refresh').addEventListener('click', () => void refresh())
window.addEventListener('resize', drawTraffic)
window.addEventListener('pagehide', () => logout())
document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh() })
setInterval(() => { if (!document.hidden && !$('monitor-content').hidden) void refresh() }, 30000)
