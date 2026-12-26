/* Native browser APIs only. The operator, never this page, verifies actual payment. */
;(function () {
  'use strict'
  const $ = id => document.getElementById(id)
  const message = (text, target = $('message')) => {
    $('message').textContent = text
    if (target !== $('message')) target.textContent = text
    if (text) target.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }
  const dateText = value => new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
  const when = value => dateText(value) + '（北京时间）'
  function serviceExpiry(value) {
    if (!value || value.order?.kind === 'packs') return 0
    const expiry = value.serviceExpiresAt ?? (value.status === 'approved' || value.renewable ? value.expiresAt : 0)
    return Number.isSafeInteger(expiry) && expiry > 0 && expiry <= 8640000000000000 ? expiry : 0
  }
  const yuan = cents => '¥' + (cents / 100).toFixed(2).replace(/\.00$/, '')
  const orderNames = { open: '开通', renew: '续费', packs: '加购' }
  const prepaidTermLimit = '续费最多预付三个服务月，含当前期和已预付的未来期。'
  function downloadActivation(file, filename) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(file) + '\n'], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  function showPeriods(list, order) {
    if (!order) { list.replaceChildren(); return }
    const extra = order.kind === 'packs'
    const price = order.amountCents / order.periods.reduce((sum, period) => sum + period.packs + (extra ? 0 : 1), 0)
    list.replaceChildren(...order.periods.map((period, index) => {
      const row = document.createElement('li'), scope = document.createElement('strong')
      const packs = document.createElement('span'), dates = document.createElement('small')
      scope.textContent = extra ? '当前服务月' : '第 ' + (index + 1) + ' 个服务月'
      const included = extra ? 0 : 1
      const volume = (period.packs + included) * 5
      packs.textContent = (period.packs ? period.packs + ' 包 · ' : '') + (extra ? '+' : '') + volume + ' GB · ' + yuan(price * (period.packs + included))
      dates.textContent = dateText(period.startsAt) + ' 至 ' + when(period.expiresAt)
      row.append(scope, packs, dates)
      return row
    }))
  }
  let running = false, pageGeneration = 0
  const errors = { PILOT_FULL: '当前名额已满，请勿付款。', APPLICATIONS_PAUSED: '当前暂停新申请，请勿付款。', TRY_LATER: '操作较频繁，请稍后再试。', APPLICATION_EXPIRED: '编号预留已到期。已付款请保留截图联系运营者，切勿重复付款。', APPLICATION_NOT_EDITABLE: '申请已提交或编号已到期，请刷新进度确认，切勿重复付款。', EMAIL_ALREADY_ACTIVE: '此邮箱已有待审核或有效资格，暂不能预付下个月。', RECEIPT_ALREADY_USED: '这笔到账已用于其他申请，不能重复开通。', VERIFIED_RECEIPT_REQUIRED: '请核实到账并填写收款端交易编号。', INVALID_SCREENSHOT: '请选择不超过 2MiB 的 PNG、JPG 或 WebP 付款截图。', MINIMUM_ONE_YUAN: '赞助金额至少为1元。', INVALID_AMOUNT: '请填写正确的赞助金额，最多两位小数。', INVALID_EMAIL: '请填写有效的接收邮箱。', UNAUTHORIZED: '审核密钥无效。', APPLICATION_UNAUTHORIZED: '申请查询凭证无效，请保留付款信息联系运营者。', DELIVERY_INACTIVE: '该开通信息已到期、撤销或被后续申请替换。', DELIVERY_KEY_UNAVAILABLE: '无法解密交付密钥，请检查服务端审核密钥是否被更换。', REVIEW_NOTE_REQUIRED: '请填写未通过原因及后续处理方式。' }
  Object.assign(errors, {
    CONTACT_REQUIRED: '请先保存本次订单的联系邮箱。如无保存按钮，请更新办理页。已付款可直接补交截图。',
    HOST_SESSION_EXPIRED: '本次主机授权已过期。请返回云中转重新进入，已有订单仍可找回。已付款请勿重复付款。',
    PRIVATE_ORDER_PENDING: '私人申请中已存在待办订单，请从原申请继续，切勿重复付款。',
    CLOSED: '当前暂停新申请。已有编号可继续办理。',
    MAIL_UNAVAILABLE: '邮件暂时未发出。可继续在申请页查询和留言。',
    EMAIL_VERIFICATION_COOLDOWN: '请在上次试发 60 秒后重试。',
    INVALID_CODE: '收信确认链接无效。',
    CODE_EXPIRED: '收信确认链接已失效。',
    INVALID_MESSAGE: '请输入 1 至 1500 字的留言。',
    MESSAGE_LIMIT: '本申请的留言已达到上限，请保留申请编号联系运营者。',
    EMAIL_ALREADY_ACTIVE: '该邮箱有待审核申请、有效资格或尚在续费期。请恢复原申请，切勿重复付款。',
    RENEWAL_UNAVAILABLE: '此资格当前不能续费。请刷新原申请，若已付款请在原申请留言。',
    RENEWAL_PAYMENT_OUTSIDE_WINDOW: '到账时间必须在该续费编号有效的付款窗口内，且不能晚于材料提交。请核对微信收款记录。',
    RENEWAL_TERM_ENDED: '拟续费的 30 天已结束，不能开通。请联系申请人处理。',
    PACK_SALES_CLOSED: '流量包尚未开放购买。请刷新办理页后选择基础档。',
    PACK_STOCK_EXHAUSTED: '该服务月的流量包库存不足。可减少包数后重试。首次开通也可以只选基础档。',
    PACK_WINDOW_CLOSED: '本期加购窗口已关闭，可以在续费时为下一期选包。',
    PACK_LIMIT_EXCEEDED: '每个服务月最多新购 2 个流量包。',
    PACK_PERIOD_ENDED: '加购归属的服务月已结束，请联系申请人处理退款。',
    PREPAID_TERM_LIMIT: prepaidTermLimit,
    SPONSOR_ORDER_PENDING: '该资格已有同类订单。请用创建该订单时的原申请凭证恢复进度。',
    ORDER_AMOUNT_MISMATCH: '到账金额与订单金额不符，请按实际收款记录核对。',
    ORDER_PAYMENT_OUTSIDE_WINDOW: '到账时间不在该订单的付款窗口内，请核对收款记录。',
    INVALID_PACK_SELECTION: '请选择有效的流量包数量。'
  })
  async function api(route, { token, data, blob } = {}) {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 25000)
    try {
      const response = await fetch('/sponsor/api/' + route, { method: data === undefined ? 'GET' : 'POST', headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(data === undefined ? {} : { 'content-type': 'application/json' }) }, ...(data === undefined ? {} : { body: JSON.stringify(data) }), credentials: 'omit', cache: 'no-store', redirect: 'error', signal: controller.signal })
      if (blob && response.ok) return await response.blob()
      const result = await response.json()
      if (!response.ok) {
        throw Object.assign(Error(errors[result.error] || '操作未完成：' + result.error), { code: result.error })
      }
      return result
    } finally { clearTimeout(timer) }
  }
  async function run(button, fn, notice = $('message')) {
    if (button.disabled || running) return
    const version = pageGeneration
    running = true
    button.disabled = true; button.setAttribute('aria-busy', 'true'); message('', notice)
    try { await fn() } catch (error) { if (version === pageGeneration) message(error.name === 'AbortError' || error instanceof TypeError ? '结果尚未确认，请刷新进度后再决定是否重试。不要重复付款。' : error.message || '暂时无法连接，请稍后刷新确认。', notice.closest('[hidden]') ? $('message') : notice) }
    finally { button.disabled = false; button.removeAttribute('aria-busy'); running = false }
  }
  function inbox(getContext, role, applyActivation) {
    let pending = null, displayed = 0, revision = 0
    const panel = $('inbox-panel'), field = $('message-text'), form = $('message-form')
    function clear() {
      revision++
      pending = null; displayed = 0; field.value = ''; $('messages').replaceChildren()
    }
    function show(data, ctx) {
      $('messages').replaceChildren()
      for (const row of data.messages) {
        const item = document.createElement('li'), author = document.createElement('strong'), body = document.createElement('p')
        author.textContent = (row.sender === 'operator' ? '运营方' : '申请人') + ' · ' + when(row.at)
        body.textContent = row.text
        item.append(author, body)
        if (applyActivation && row.sender === 'operator' && /^[a-f0-9]{32}$/.test(row.activation?.id || '')) {
          const apply = document.createElement('button')
          apply.type = 'button'
          apply.textContent = '领取并配置主机'
          apply.addEventListener('click', () => void run(apply, () => applyActivation(ctx, row.activation.id)))
          item.append(apply)
        }
        if (row.activation?.expired === true) {
          const expired = document.createElement('p')
          expired.textContent = '这次激活已失效，可联系运营重新投递。'
          item.append(expired)
        }
        $('messages').append(item)
      }
      displayed = data.messages.at(-1)?.number || 0
      if (role === 'operator') $('notify-reply').hidden = !data.canNotify
    }
    async function refresh(visible = () => true) {
      const ctx = getContext()
      if (!ctx || panel.hidden || document.hidden || !visible()) return
      const request = ++revision
      const data = await api(ctx.route + '/messages', { token: ctx.token })
      if (request !== revision || !ctx.valid() || panel.hidden || document.hidden || !visible()) return
      // Operator messages are append-only. Preserve selection in unchanged text.
      if (role === 'operator' && displayed && displayed === data.messages.at(-1)?.number) {
        $('notify-reply').hidden = !data.canNotify
      } else show(data, ctx)
      if (data.unread && displayed) await api(ctx.route + '/messages', { token: ctx.token, data: { seenThrough: displayed } })
    }
    form.addEventListener('submit', event => {
      event.preventDefault()
      void run($('send-message'), async () => {
        const ctx = getContext(), text = field.value.trim()
        if (!ctx || !text) return
        if (pending?.text !== text || pending.route !== ctx.route) {
          const requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
          pending = { text, requestId, route: ctx.route }
        }
        const { requestId } = pending
        revision++
        const data = await api(ctx.route + '/messages', { token: ctx.token, data: { text, requestId } })
        if (!ctx.valid()) return
        if (field.value.trim() === text) field.value = ''
        pending = null
        show(data, ctx)
      })
    })
    return { clear, refresh }
  }
  if (document.body.hasAttribute('data-admin')) {
    const paymentTemplate = $('renewal-payment-field')
    if (paymentTemplate?.content) $('review-form').prepend(paymentTemplate.content.cloneNode(true))
    const reviewNotice = $('review-message') || $('message'), revokeNotice = $('revoke-message') || $('message'), deliveryNotice = $('delivery-message') || $('message')
    let token = '', selected = '', proofUrl = '', generation = 0, rows = [], settings = null, thread = ''
    let threadTimer, threadVersion = 0
    const adminInbox = inbox(() => {
      if (!thread || !token) return null
      const id = thread, current = generation
      return { route: 'admin/applications/' + id, token, valid: () => thread === id && generation === current }
    }, 'operator')
    function followThread() {
      clearTimeout(threadTimer)
      const version = ++threadVersion
      const visible = () => {
        if (version !== threadVersion || !token || !thread || running || $('inbox').hidden) return false
        const rect = $('inbox-panel').getBoundingClientRect()
        return rect.bottom > 0 && rect.top < window.innerHeight
      }
      const poll = async () => {
        if (version !== threadVersion) return
        let delay = 5000
        try { await adminInbox.refresh(visible) }
        catch { delay = 15000 }
        if (version === threadVersion) threadTimer = setTimeout(poll, delay)
      }
      threadTimer = setTimeout(poll, 5000)
    }
    function clear() {
      clearTimeout(threadTimer); threadVersion++
      generation++; pageGeneration++; token = ''; selected = ''; rows = []; settings = null; thread = ''
      $('inbox').hidden = true; adminInbox.clear(); $('admin-token').value = ''; $('applications').replaceChildren()
      $('inbox-title').textContent = ''; $('notify-reply').hidden = true
      $('review').hidden = $('delivery').hidden = true; $('delivery-text').value = ''; $('delivery-email').textContent = ''; $('delivery-subject').value = ''; $('review-info').textContent = ''; $('review-title').textContent = ''; $('receipt').value = ''; $('verified').checked = false
      $('review-proof').removeAttribute('src'); if (proofUrl) URL.revokeObjectURL(proofUrl); proofUrl = ''; message('')
      $('admin-capacity').textContent = ''; $('reject-note').value = ''; reviewNotice.textContent = ''; revokeNotice.textContent = ''; deliveryNotice.textContent = ''
      $('reload').hidden = true
      $('traffic-alerts').hidden = true; $('alerts-list').replaceChildren()
      $('diagnostics-summary').textContent = ''; $('diagnostics-list').replaceChildren()
      $('paid-at').value = ''; $('paid-at').required = false; $('paid-at-label').hidden = true
      $('verified-amount').value = ''; $('verified-amount').required = false; $('verified-amount-label').hidden = true
      $('review-periods').replaceChildren(); $('review-periods').hidden = true
      $('admin-controls').hidden = $('revoke-panel').hidden = true; $('revoke-note').value = ''; $('revoke-confirm').checked = false; $('revoke-title').textContent = ''; $('search').value = ''; $('filter').value = 'all'; $('accepting-status').textContent = ''
    }
    async function load() {
      const version = generation, [data, config] = await Promise.all([api('admin/applications', { token }), api('admin/config', { token })])
      if (version !== generation) return
      $('reload').hidden = false
      $('admin-capacity').textContent = '剩余可申请名额 ' + data.capacity.remaining + ' / ' + data.capacity.maxUsers + '。待审核申请、有效资格及续费保留期占用名额。邮件服务' + (config.mailEnabled ? '已配置。' : '未配置。')
      rows = data.applications; settings = config; $('admin-controls').hidden = false
      $('accepting-status').textContent = config.emergencyPaused ? '环境配置已紧急暂停新申请。' : config.accepting ? '正在接受新申请。' : '已暂停新申请。'
      $('toggle-accepting').textContent = config.accepting ? '暂停新申请' : '恢复新申请'; $('toggle-accepting').disabled = config.emergencyPaused
      renderRows(version)
      renderAlerts(data.alerts || [], data.diagnostics)
    }
    function renderAlerts(alerts, diagnostics) {
      const labels = { SPONSOR_RELAY_SUSTAINED_TRAFFIC: '持续高流量', SPONSOR_RELAY_REQUEST_SURGE: '请求突增', SPONSOR_RELAY_POLICY_REJECTIONS: '多次触发转发限制', SPONSOR_RELAY_ROUTE_AUTH_FAILURES: '多次中转路由鉴权失败', SPONSOR_RELAY_QUOTA_ALERT: '流量额度或账本异常', SPONSOR_RELAY_FAILURE_SURGE: '故障信号突增', SPONSOR_RELAY_HOST_OFFLINE: '主机控制连接持续离线' }
      const sources = { client: '客户端请求', host: '主机端', relay: '中转端', unknown: '未定位' }
      const reasons = { E2EE_TRANSPORT_REQUIRED: '客户端未按要求使用加密通道', INVALID_RELAY_ROUTE_TOKEN: '中转路由鉴权未通过',
        UPSTREAM_HTTP_503: '主机侧返回 HTTP 503', UPSTREAM_HTTP_403: '主机侧返回 HTTP 403', UPSTREAM_HTTP_426: '主机侧返回 HTTP 426',
        RELAY_BUFFER_LIMIT: '中转缓冲并发已满', RELAY_TENANT_CONCURRENCY_LIMIT: '中转单授权并发已满', QUOTA_STORAGE_UNAVAILABLE: '中转账本不可用',
        HOST_CONTROL_DISCONNECTED: '未检测到主机控制连接', HOST_WORK_QUEUE_FULL: '等待主机通道的队列已满', HOST_WORK_TIMEOUT: '等待主机通道超时',
        HOST_CONNECTION_LOST: '未收到完整主机握手或响应头', HOST_RESPONSE_INTERRUPTED: '主机响应传输中断', RELAY_TUNNEL_INTERRUPTED: '中转隧道异常中断' }
      const reason = code => reasons[code] || code
      $('alerts-list').replaceChildren(...alerts.map(alert => {
        const item = document.createElement('li')
        const application = alert.grantId && rows.find(row => row.grantId === alert.grantId)
        const duration = alert.durationSeconds != null ? Math.floor(alert.durationSeconds / 60) : alert.consecutiveWindows
        item.textContent = [when(alert.at), labels[alert.event] || alert.event, sources[alert.source], application?.id || alert.grantId,
          alert.count ? alert.count + ' 次' : '', duration ? '连续 ' + duration + ' 分钟' : '', reason(alert.code)].filter(Boolean).join(' · ')
        return item
      }))
      $('diagnostics-summary').textContent = diagnostics
        ? '自 ' + when(diagnostics.since) + ' 起累计' + (diagnostics.failures.length ? '。分类是观测位置，不代表已经确认根因。' : '，未观察到可分类的故障。')
        : '当前中转服务未提供分端统计。'
      $('diagnostics-list').replaceChildren(...(diagnostics?.failures || []).map(signal => {
        const item = document.createElement('li')
        item.textContent = [sources[signal.source], reason(signal.code), signal.total + ' 次', '最近 ' + when(signal.lastAt)].join(' · ')
        return item
      }))
      $('alerts-empty').hidden = alerts.length > 0
      $('traffic-alerts').hidden = false
    }
    function renderRows(version = generation) {
      $('applications').replaceChildren()
      const filter = $('filter').value, query = $('search').value.trim().toLowerCase()
      for (const row of rows) {
        if (query && !(row.id + ' ' + (row.email || '')).toLowerCase().includes(query)) continue
        if (filter !== 'all' && filter !== row.status && !(filter === 'unsubmitted' && row.unsubmitted) &&
            !(filter === 'unread' && row.unreadMessages > 0) && !(filter === 'unsent' && row.status === 'approved' && !row.deliveredAt)) continue
        const card = document.createElement('article'); card.className = 'card'
        const heading = document.createElement('h2'); heading.textContent = row.id
        const info = document.createElement('p')
        if (row.unsubmitted) {
          info.textContent = '未提交 · ' + (row.status === 'expired' ? '编号已过期' : '预留至 ' + when(row.reservedUntil)) +
            '\n获取编号时间 ' + when(row.createdAt) + '。是否到账请在收款端核实。'
          if (row.email) info.textContent += '\n本单联系邮箱 ' + row.email + (row.emailVerified ? '（已确认收信）' : '（未验证）')
        } else {
          const label = { draft: '尚未提交', submitted: '待审核', approved: row.deliveredAt ? '已标记发送' : '已通过，待发送',
            rejected: '未通过', expired: '已到期', revoked: '已撤销' }[row.status] || row.status
          info.textContent = (row.email || '未填写邮箱') + (row.amountCents ? ' · ¥' + (row.amountCents / 100).toFixed(2) : '') + ' · ' + label
          info.textContent += row.emailVerified ? ' · 邮箱已验证' : ' · 邮箱未验证'
          if (row.expiresAt) info.textContent += '\n有效期至 ' + when(row.expiresAt) + (row.bound ? ' · 已绑定网关' : ' · 未绑定网关')
          if (row.note) info.textContent += '\n处理说明：' + row.note
        }
        if (row.order) info.textContent += '\n' + orderNames[row.order.kind] + '订单 · ' + yuan(row.order.amountCents)
        if (row.renewalOf) info.textContent += '\n续费原申请 ' + row.renewalOf + ' · 付款截止 ' + when(row.renewalDeadline) + (row.paidAt ? ' · 实际到账 ' + when(row.paidAt) : '')
        if (row.usage) info.textContent += row.usage.unavailable ? '\n云端流量账本暂不可读，传输暂停。' : '\n' + (row.usage.online ? '网关在线' : '网关离线') + ' · 本服务月已用 ' + (Number(row.usage.usedBytes) / 1e9).toFixed(2) + ' / ' + (Number(row.usage.limitBytes) / 1e9).toFixed(2) + ' GB'
        card.append(heading, info)
        const reply = document.createElement('button')
        reply.textContent = row.unreadMessages ? '用户有新留言（' + row.unreadMessages + '）' : '发送站内消息'
        const openThread = (button, template = '') => void run(button, async () => {
          thread = row.id; adminInbox.clear(); $('inbox').hidden = false
          followThread()
          $('notify-reply').hidden = true
          $('inbox-title').textContent = '站内消息 · ' + thread
          await adminInbox.refresh()
          if (version !== generation) return
          row.unreadMessages = 0; reply.textContent = '发送站内消息'
          $('inbox').scrollIntoView({ behavior: 'smooth', block: 'start' })
          if (template) { $('message-text').value = template; $('message-text').focus() }
        })
        reply.addEventListener('click', () => openThread(reply))
        card.append(reply)
        if (row.unsubmitted) {
          const remind = document.createElement('button')
          remind.className = 'secondary'
          remind.textContent = '拟写补交提醒'
          remind.addEventListener('click', () => openThread(remind,
            '如果你已付款，请勿重复付款。' + (row.status === 'expired' ? '编号已过期，请保留付款记录，在这里留言核对。'
              : '请在编号有效期内填写邮箱、上传付款截图并提交审核。若已过期，请保留付款记录并在这里留言。') +
            '请勿发送查询凭证或密钥。'))
          card.append(remind)
        }
        if (['submitted', 'approved'].includes(row.status)) {
          const button = document.createElement('button'); button.textContent = row.status === 'submitted' ? '查看付款并审核' : '查看通过通知'
          button.addEventListener('click', () => void run(button, async () => {
            if (row.status === 'approved') return delivery(row.id)
            const image = await api('admin/applications/' + row.id + '/proof', { token, blob: true })
            if (version !== generation) return
            selected = row.id; $('revoke-panel').hidden = $('delivery').hidden = true; $('delivery-text').value = ''; $('delivery-email').textContent = ''; $('delivery-subject').value = ''; $('review').hidden = false
            $('review-title').textContent = row.id; $('review-info').textContent = info.textContent
            if (proofUrl) URL.revokeObjectURL(proofUrl); proofUrl = URL.createObjectURL(image); $('review-proof').src = proofUrl
            $('receipt').value = ''; $('verified').checked = false; $('reject-note').value = ''; reviewNotice.textContent = ''
            const needsPaymentTime = !!(row.order || row.renewalOf)
            $('paid-at-label').hidden = !needsPaymentTime; $('paid-at').required = needsPaymentTime; $('paid-at').value = ''
            $('verified-amount-label').hidden = !row.order; $('verified-amount').required = !!row.order; $('verified-amount').value = ''
            $('review-periods').hidden = !row.order; showPeriods($('review-periods'), row.order)
            $('approve').textContent = row.order ? '核验到账并批准' + orderNames[row.order.kind] : row.renewalOf ? '核验付款并延长原到期时间 30 天' : '审核通过并生成一个月密钥'
            $('review').scrollIntoView({ behavior: 'smooth', block: 'start' })
          }))
          card.append(button)
          if (row.status === 'approved' && row.order?.kind !== 'packs') {
            const revoke = document.createElement('button'); revoke.textContent = '撤销资格'; revoke.className = 'secondary'
            revoke.addEventListener('click', () => {
              if (running || version !== generation) return
              selected = row.id; $('review').hidden = $('delivery').hidden = true; $('delivery-text').value = ''; $('delivery-subject').value = ''; $('delivery-email').textContent = ''
              $('review-proof').removeAttribute('src'); if (proofUrl) URL.revokeObjectURL(proofUrl); proofUrl = ''
              $('revoke-title').textContent = '撤销资格 · ' + row.id; $('revoke-panel').hidden = false; $('revoke-note').value = ''; $('revoke-confirm').checked = false; revokeNotice.textContent = ''
              $('revoke-panel').scrollIntoView({ behavior: 'smooth', block: 'start' })
            }); card.append(revoke)
          }
        }
        $('applications').append(card)
      }
    }
    async function delivery(id) {
      const version = generation, data = await api('admin/applications/' + id + '/delivery', { token })
      if (version !== generation) return
      selected = id; $('review').hidden = $('revoke-panel').hidden = true; $('delivery').hidden = false
      $('review-proof').removeAttribute('src'); if (proofUrl) URL.revokeObjectURL(proofUrl); proofUrl = ''
      $('delivery-email').textContent = '收件人：' + data.email; $('delivery-subject').value = data.subject; $('delivery-text').value = data.text; deliveryNotice.textContent = ''
      $('download-activation').hidden = data.activationAvailable !== true
      $('deliver-activation').hidden = data.activationAvailable !== true
      $('delivery-help').textContent = rows.find(row => row.id === id)?.order?.kind === 'packs'
        ? '用户可在原申请页查看流量包订单。实际通知后再标记。'
        : data.activationAvailable
          ? '可投递到申请人的 App 收件箱，也可下载最长有效 7 天的邮件附件。重新生成附件会作废上一份。'
          : '用户可在原申请页查看结果。实际通知后再标记。'
      $('delivery').scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
    const login = $('admin-form')
    login.addEventListener('submit', event => {
      event.preventDefault()
      if (running) return
      const entered = $('admin-token').value
      clear(); token = entered
      void run(event.submitter || login.querySelector('button'), load)
    })
    $('logout').addEventListener('click', clear)
    $('reload').addEventListener('click', () => void run($('reload'), async () => { await load(); await adminInbox.refresh() }))
    $('notify-reply').addEventListener('click', () => void run($('notify-reply'), async () => {
      const id = thread, version = generation
      await api('admin/applications/' + id + '/notify', { token, data: {} })
      if (version === generation && thread === id) {
        await adminInbox.refresh()
        message('回复提醒已发送。')
      }
    }))
    $('filter').addEventListener('change', () => renderRows())
    $('search').addEventListener('input', () => renderRows())
    $('toggle-accepting').addEventListener('click', () => { const version = generation; void run($('toggle-accepting'), async () => { await api('admin/config', { token, data: { accepting: !settings.accepting } }); if (version === generation) await load() }) })
    $('revoke').addEventListener('click', () => { const id = selected, version = generation; void run($('revoke'), async () => {
      if (!$('revoke-confirm').checked) throw Error('请先确认撤销资格。')
      await api('admin/applications/' + id + '/revoke', { token, data: { note: $('revoke-note').value.trim() } })
      if (version !== generation) return
      $('revoke-panel').hidden = true; await load(); message('使用资格已撤销。请另行完成通知或退款。')
    }, revokeNotice) })
    const receiptError = '请填写微信收款记录中的真实交易编号（8–120 位字母、数字、下划线或连字符）。'
    $('receipt').addEventListener('invalid', () => message(receiptError, reviewNotice))
    $('verified').addEventListener('invalid', () => message('请先核实微信真实到账，并勾选核验确认。', reviewNotice))
    $('review-form').addEventListener('submit', event => {
      event.preventDefault(); const id = selected, version = generation
      void run($('approve'), async () => {
        const receipt = $('receipt').value.trim()
        if (!/^[A-Za-z0-9_-]{8,120}$/.test(receipt)) throw Error(receiptError)
        if (!$('verified').checked) throw Error('请先核实微信真实到账，并勾选核验确认。')
        const row = rows.find(row => row.id === id), needsPaymentTime = row?.order || row?.renewalOf
        const paidAt = needsPaymentTime ? Date.parse($('paid-at').value + '+08:00') : null
        if (needsPaymentTime && !Number.isSafeInteger(paidAt)) throw Error('请填写收款记录中的实际到账时间（北京时间）。')
        const amount = $('verified-amount').value.trim()
        const verifiedAmountCents = /^\d{1,7}(?:\.\d{1,2})?$/.test(amount) ? Math.round(Number(amount) * 100) : null
        if (row?.order && verifiedAmountCents !== row.order.amountCents) throw Error(errors.ORDER_AMOUNT_MISMATCH)
        const resultText = row?.order?.kind === 'packs' ? '用户可在原申请页查看加购结果。' : '用户可在原申请页领取密钥。'
        await api('admin/applications/' + id + '/approve', { token, data: { verified: true, receipt, ...(needsPaymentTime ? { paidAt } : {}), ...(row?.order ? { verifiedAmountCents } : {}) } })
        if (version !== generation) return
        $('review').hidden = true
        try { await load(); if (version !== generation) return; await delivery(id) }
        catch (error) { throw Error('审核已通过，但页面刷新或通知读取失败：' + error.message + ' 请刷新申请。' + resultText + '无需再次审批。') }
        if (version === generation) message('审核通过。' + resultText, deliveryNotice)
      }, reviewNotice)
    })
    $('reject').addEventListener('click', () => { const id = selected, version = generation; void run($('reject'), async () => { await api('admin/applications/' + id + '/reject', { token, data: { note: $('reject-note').value.trim() } }); if (version !== generation) return; $('review').hidden = true; await load(); message('已记录未通过原因。需要联系对方或退款时，请另行完成。') }, reviewNotice) })
    $('copy-mail').addEventListener('click', () => void run($('copy-mail'), async () => { await navigator.clipboard.writeText($('delivery-text').value); message('邮件正文已复制。', deliveryNotice) }, deliveryNotice))
    $('deliver-activation').addEventListener('click', () => {
      if (!selected || $('delivery').hidden || $('deliver-activation').hidden) return
      const id = selected, version = generation
      void run($('deliver-activation'), async () => {
        const delivery = await api('admin/applications/' + id + '/activation-inbox', { token, data: {} })
        if (version !== generation || selected !== id) return
        message('已投递到 App 收件箱。用户可在 ' + when(delivery.expiresAt) + ' 前领取并配置。', deliveryNotice)
      }, deliveryNotice)
    })
    $('download-activation').addEventListener('click', () => {
      if (!selected || $('delivery').hidden || $('download-activation').hidden) return
      const id = selected, version = generation
      void run($('download-activation'), async () => {
        const file = await api('admin/applications/' + id + '/activation', { token, data: {} })
        if (version !== generation || selected !== id) return
        downloadActivation(file, 'dsh-remote-relay-activation-' + id + '.json')
        message('激活文件已下载，有效至 ' + when(file.expiresAt) + '。可作为邮件附件发给申请人。', deliveryNotice)
      }, deliveryNotice)
    })
    $('delivered').addEventListener('click', () => { const id = selected, version = generation; void run($('delivered'), async () => { await api('admin/applications/' + id + '/delivered', { token, data: {} }); if (version !== generation) return; await load(); message('已标记人工发送。', deliveryNotice) }, deliveryNotice) })
    window.addEventListener('pagehide', clear)
    return
  }
  const storageKey = 'dsh-relay-sponsor-application-v1'
  const appMode = location.search === '?app=1'
  const hostMode = appMode && location.hash === '#bound'
  let activationPort = null
  if (appMode && !hostMode) window.addEventListener('message', event => {
    if (event.data !== 'dsh-relay-activation-port' || event.ports?.length !== 1) return
    activationPort?.close()
    activationPort = event.ports[0]
  })
  const orderInboxEntry = appMode && location.hash === '#order-inbox'
  const inboxEntry = location.hash === '#inbox' || orderInboxEntry
  const renewalEntry = appMode && location.hash === '#renew'
  const packsEntry = appMode && location.hash === '#add-packs'
  const manageEntry = location.hash === '#manage' || renewalEntry || packsEntry || hostMode
  const automaticCheckout = appMode ? /^#activate-([a-f0-9]{32})$/.exec(location.hash)?.[1] : null
  let openInboxOnLoad = inboxEntry
  let focusManagement = manageEntry
  const restoreEntry = $('restore-entry')
  const initialCount = $('initial-count')
  if (appMode) document.body.setAttribute?.('data-app-mode', '')
  if (inboxEntry) document.body.setAttribute?.('data-manage-only', '')
  const storage = () => appMode ? localStorage : sessionStorage
  let application = null, parentApplication = null, serviceApplication = null, serviceOptions = null
  let status = null, config = null, serviceOrders = false, automaticTicket = null
  let boundInbox = null, messageApplication = null
  let storageFailed = false, backedUp = false
  let qrUrl = '', qrTimer, qrRevision = 0, cooldown = 0, pollTimer, cooldownTimer, stopped = false
  // Older open pages may still have the test-mail button as the only submit action.
  const showPayment = $('show-payment') || document.createElement('button')
  if (!$('show-payment')) {
    showPayment.type = 'submit'
    showPayment.textContent = '保存邮箱并查看付款码'
    $('email-form').append(showPayment)
  }
  $('send-code').type = 'button'
  const applicantInbox = inbox(() => {
    const current = messageApplication || application, version = pageGeneration
    if (!current) return null
    return { route: 'applications/' + current.id, token: current.token,
      valid: () => current === (messageApplication || application) && version === pageGeneration && !stopped }
  }, 'applicant', appMode ? async (ctx, deliveryId) => {
    if (!ctx.valid()) return
    const port = activationPort
    if (!port) throw Error('请更新 Android App 后领取站内激活，或用激活文件手动配置。')
    const file = await api(ctx.route + '/activation-inbox', { token: ctx.token, data: { deliveryId } })
    if (ctx.valid() && port === activationPort) port.postMessage(JSON.stringify(file))
  } : null)
  const emailLink = /^#confirm=(R[A-F0-9]{16})\.([A-Za-z0-9_-]{43})$/.exec(location.hash || '')
  if (emailLink) {
    history.replaceState(null, '', location.pathname + location.search)
    $('confirm-email').hidden = false
    $('confirm-email-button').addEventListener('click', () => void run($('confirm-email-button'), async () => {
      await api('applications/' + emailLink[1] + '/verify', { data: { code: emailLink[2] } })
      $('confirm-email-button').hidden = true
      message('已确认收信，可以返回原申请页。', $('confirm-email-status'))
    }, $('confirm-email-status')))
  }
  // Android bundles the portal, which can be newer than the broker. Only a
  // successful legacy config and draft may opt into local-only contact storage.
  const contactKey = storageKey + '-contact'
  const legacyCheckout = value => config?.enabled === true && typeof config.open === 'boolean' &&
    !('contactBeforePayment' in config) && value?.status === 'draft' && !('contactSaved' in value)
  function localContact(id, discard = false) {
    if (hostMode) return ''
    try {
      const saved = JSON.parse(storage().getItem(contactKey))
      if (saved?.id !== id) return ''
      if (discard) storage().removeItem(contactKey)
      else if (typeof saved.email === 'string' && saved.email.length <= 254) return saved.email
    } catch {}
    return ''
  }
  function saveLocalContact(id, email) {
    if (hostMode) return
    try {
      storage().setItem(contactKey, JSON.stringify({ id, email }))
      if (localContact(id) === email) return
    } catch {}
    throw Error('本机无法保存联系邮箱，请检查存储权限后重试。已付款可直接补交。')
  }
  function credential(value) {
    return typeof value?.id === 'string' && /^R[A-F0-9]{16}$/.test(value.id) &&
      typeof value.token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value.token)
      ? { id: value.id, token: value.token } : null
  }
  try {
    const raw = hostMode ? null : storage().getItem(storageKey)
    const saved = raw == null ? null : JSON.parse(raw)
    application = credential(saved)
    if (raw != null && !application) storageFailed = true
    if (application) {
      parentApplication = credential(saved.parent)
      if (appMode) boundInbox = credential(saved.inbox) || parentApplication || application
      if (appMode && /^[a-f0-9]{32}$/.test(saved.automaticTicket || '')) automaticTicket = saved.automaticTicket
    }
  } catch { storageFailed = true }
  if (openInboxOnLoad && !application && !restoreEntry) $('recovery').open = true
  function save() {
    if (hostMode) return
    const serialized = JSON.stringify({ ...application, ...(parentApplication ? { parent: parentApplication } : {}),
      ...(boundInbox && boundInbox.id !== application.id ? { inbox: boundInbox } : {}), ...(automaticTicket ? { automaticTicket } : {}) })
    backedUp = false
    try {
      storage().setItem(storageKey, serialized)
      storageFailed = storage().getItem(storageKey) !== serialized
    } catch { storageFailed = true }
    if (storageFailed && !$('storage-warning')) message('无法保存申请进度，请先私下备份查询凭证。')
  }
  function recovery() {
    if (hostMode) return
    $('recovery-label').hidden = $('copy-recovery').hidden = !application
    $('recovery-code').value = application ? application.id + '.' + application.token : ''
  }
  function resetView(keepThread = false) {
    clearQr(); clearClaim()
    if (!keepThread) { closeMessages(); $('inbox').hidden = true }
    status = serviceApplication = serviceOptions = null
    $('proof').value = $('amount').value = $('email').value = ''
    $('notify-email').checked = false
    for (const id of ['verification', 'submission', 'order-quote', 'add-packs', 'renewal', 'progress',
      'claim', 'download-activation', 'download-activation-app', 'service-expiry', 'finish-draft', 'contact-operator', 'expiry-reminder']) {
      if ($(id)) $(id).hidden = true
    }
  }
  function clearQr() {
    qrRevision++
    clearTimeout(qrTimer)
    if (qrUrl) URL.revokeObjectURL(qrUrl)
    qrUrl = ''; $('qr').removeAttribute('src'); $('payment').hidden = true
  }
  const unitPrice = () => config?.priceCents || 500
  const offersPacks = () => serviceOrders && config?.packSales !== false
  const initialPackIds = ['initial-packs', 'initial-packs-2', 'initial-packs-3']
  const renewalPackIds = ['renewal-packs-1', 'renewal-packs-2', 'renewal-packs-3']
  const orderPacks = (count, ids) => ids.slice(0, Number(count) || 1).map(id => offersPacks() ? Number($(id).value) || 0 : 0)
  const initialPacks = () => orderPacks(initialCount?.value, initialPackIds)
  const renewalPacks = () => orderPacks($('renewal-count').value, renewalPackIds)
  const estimate = packs => yuan(unitPrice() * packs.reduce((sum, count) => sum + 1 + count, 0))
  function showEstimate() {
    const packs = initialPacks()
    if (initialCount) {
      $('initial-pack-field-2').hidden = packs.length < 2
      $('initial-pack-field-3').hidden = packs.length < 3
    }
    const first = packs[0]
    $('initial-total').textContent = estimate(packs)
    $('initial-entitlements').textContent = packs.length > 1 ? packs.length + ' 个服务月 · 流量按期发放'
      : '1 个服务月 · ' + (5 + 5 * first) + ' GB · ' + (first ? '含文件传输' : '文件上传使用前 4 GB 的共享额度 · 1 GB 预留给基本使用')
  }
  function showRenewalEstimate() {
    const packs = renewalPacks()
    for (let i = 1; i <= 3; i++) $('renewal-pack-label-' + i).hidden = !offersPacks() || i > packs.length
    $('renewal-total').textContent = '预计应付 ' + estimate(packs) + ' · 各期 ' + packs.map(n => (n + 1) * 5 + ' GB').join(' / ') + '。以生成的续费订单为准。'
  }
  function showAddonEstimate() {
    const count = Number($('addon-count').value) || 1
    if ($('addon-total')) $('addon-total').textContent = '本期增加 ' + count * 5 + ' GB · 预计应付 ' + yuan(unitPrice() * count)
  }
  function limitChoices(id, count) {
    const select = $(id)
    for (const option of select.options || []) option.disabled = option.hidden = Number(option.value) > count
    if (!Number(select.value) || Number(select.value) > count) select.value = '1'
  }
  function updateCountdown() {
    clearTimeout(cooldownTimer)
    const seconds = Math.max(0, Math.ceil((cooldown - performance.now()) / 1000))
    $('send-code').disabled = !config?.mailEnabled || seconds > 0
    $('send-code').textContent = seconds ? '可在 ' + seconds + ' 秒后重试' : '发送测试邮件'
    if (seconds && !$('verification').hidden && !stopped) cooldownTimer = setTimeout(updateCountdown, 1000)
  }
  function controls() {
    const ordered = serviceOrders || !!status?.order
    if ($('app-onboarding')) $('app-onboarding').hidden = !appMode || storageFailed
    if ($('app-saved')) $('app-saved').hidden = !appMode || !application || storageFailed
    if ($('storage-warning')) {
      $('storage-warning').hidden = !storageFailed
      $('storage-error').textContent = application ? '本机无法自动保存当前申请。关闭前请私下备份查询凭证，切勿发给他人。已付款仍可在此提交或留言。'
        : '无法读取本机申请记录。如果已付款，请恢复原申请或联系运营，切勿重复付款。'
      $('backup-now').hidden = !application
      $('backup-done').hidden = backedUp || status?.status !== 'draft'
    }
    $('open-recovery').textContent = appMode && !storageFailed ? '备份查询凭证（可选）' : '保存查询凭证'
    for (const id of ['order-package', 'order-estimate', 'order-rules', 'begin-help', 'service-steps']) $(id).hidden = !ordered
    $('initial-pack-selection').hidden = $('pack-rules').hidden = !offersPacks()
    if (initialCount && config) {
      const maxPeriods = serviceOrders ? config.maxInitialPeriods || 1 : 1
      $('initial-term-selection').hidden = maxPeriods <= 1
      limitChoices('initial-count', maxPeriods)
    }
    $('pilot-package').hidden = $('pilot-rules').hidden = ordered
    $('begin').textContent = ordered ? '确认套餐并获取付款编号' : '获取开通编号'
    $('service-summary').textContent = ordered ? '先保存邮箱，微信付款后回到本页提交截图，等待人工审核。' : '首次开通、查询进度与续费，都在这里。'
    $('existing-help').textContent = ordered ? '用原申请的查询凭证恢复进度或续费。' + prepaidTermLimit : '用原申请的查询凭证恢复进度。到期后 7 天内付款，审核后从原到期日延长 30 天。'
    const step = !application ? 'step-select' : status?.status === 'draft' ? 'step-pay' : 'step-review'
    for (const id of ['step-select', 'step-pay', 'step-review']) {
      if (id === step) $(id).setAttribute('aria-current', 'step')
      else $(id).removeAttribute('aria-current')
    }
    const hideStart = !!application || inboxEntry || manageEntry
    $('first-application').hidden = hideStart
    $('existing-application').hidden = !!application || (inboxEntry && !!restoreEntry)
    // A page opened before deployment can still load this script with the old HTML.
    if (restoreEntry) {
      const needsRestore = inboxEntry && !application
      restoreEntry.hidden = !needsRestore
      $('recovery-card').hidden = needsRestore
      const restoreForm = $('restore-form'), formParent = needsRestore ? restoreEntry : $('recovery')
      if (restoreForm.parentElement !== formParent) formParent.append(restoreForm)
    }
    $('capacity').textContent = !config ? '暂时无法确认申请名额，请勿付款。'
      : !config.open ? '当前暂停新申请。已有编号的申请可继续办理。'
      : config.remaining ? (ordered ? '剩余可申请名额 ' + config.remaining + ' / ' + config.maxUsers : '可全天申请。请先获取编号并保存邮箱，再付款。') : '当前名额已满，请勿付款。'
    $('begin').hidden = hideStart || config?.open === false
    $('begin').disabled = hideStart || !config?.open || !config.remaining
    showEstimate()
    updateCountdown()
    if (hostMode) {
      for (const id of ['app-saved', 'existing-application', 'recovery-card', 'open-recovery', 'claim', 'download-activation',
        'download-activation-app', 'inbox', 'contact-operator', 'restart', 'send-code', 'verification-hint']) $(id).hidden = true
      $('bound-help').hidden = false
      $('email').autocomplete = 'off'
      if (parentApplication) $('renewal').hidden = $('add-packs').hidden = true
    }
  }
  function showOrder(value, draft) {
    const order = value.order, kind = order?.kind
    $('order-quote').hidden = $('payment-order-help').hidden = !order
    $('return-application').hidden = !parentApplication
    $('verification-title').textContent = '1. 填写联系邮箱'
    $('payment-title').textContent = '2. 在微信付款并备注编号'
    $('submission-title').textContent = order ? '3. 提交' + orderNames[kind] + '凭证' : value.renewal ? '3. 提交续费申请' : '3. 提交开通申请'
    $('amount-label').textContent = order ? '订单金额（元）' : '赞助金额（元）'
    $('amount').readOnly = !!order
    if (!order) return
    $('amount').value = (order.amountCents / 100).toFixed(2)
    $('quote-title').textContent = orderNames[kind] + '订单'
    $('quote-total').textContent = yuan(order.amountCents)
    $('quote-deadline').textContent = draft
      ? '请在 ' + when(value.reservedUntil) + ' 前付款并提交。服务日期以审核结果为准。' + (kind === 'renew' ? prepaidTermLimit : '')
      : value.status === 'submitted' ? '已提交凭证，等待人工核对。' : value.status === 'approved' ? '人工审核已通过。' : '可在申请进度查看结果。'
    $('payment-order-help').textContent = '请支付 ' + yuan(order.amountCents) + '。请勿重复付款。' +
      (order.periods.some(period => period.packs) ? '如主机使用端到端加密，请先确认网关已更新到支持流量包的版本。' : '')
    showPeriods($('quote-periods'), order)
  }
  function showOrderChoices(value, draft) {
    // A completed child order can point back to its parent. Show the same application
    // that relatedOrder will use, never a lookup secret or the device's current group.
    const target = $('renewal-target')
    if (target) {
      const id = serviceApplication?.id
      target.hidden = !/^R[A-F0-9]{16}$/.test(id)
      target.textContent = target.hidden ? '' : '续费对象 · 原申请 ' + id
    }
    const options = value.orderOptions, pending = options?.renewalPending
    const ordered = serviceOrders || !!value.order || !!options
    $('renewal').hidden = !value.renewable && !(draft && value.renewal && !ordered)
    $('renew').hidden = !value.renewable
    $('renewal-order').hidden = !options?.renewalPeriods || !!pending
    serviceOptions = options
    $('renew').textContent = pending ? '查看续费订单' : ordered ? '生成续费订单' : '获取或恢复续费编号'
    const selectable = options?.renewalPeriods && !pending
    if (selectable) { limitChoices('renewal-count', options.renewalPeriods); showRenewalEstimate() }
    $('renewal-detail').textContent = ordered ? prepaidTermLimit + (selectable ? '本次最多可续 ' + options.renewalPeriods + ' 个服务月。' : '') +
      (offersPacks() ? '每期可选流量包，到对应服务期才生效。' : '各期流量按对应服务期生效。')
      : value.renewable || value.renewal ? '请在 ' + when(value.renewalDeadline) + '前完成付款。人工确认到账后，按原到期日加 30 天，保留原网关和公网地址。' : ''
    if (!ordered && value.renewalDeadline && value.serverTime > value.renewalDeadline) $('renewal-detail').textContent = '付款窗口已结束，切勿付款。已有续费编号可恢复申请，已付款可在编号预留时间内提交材料。'
    $('add-packs').hidden = !(options?.addPacks || options?.addonPending)
    $('addon-count').disabled = !!options?.addonPending
    if (options?.addPacks) limitChoices('addon-count', options.addPacks)
    if ($('addon-total')) $('addon-total').hidden = !!options?.addonPending || !options?.addPacks
    showAddonEstimate()
    $('add-packs-detail').textContent = options?.addonPending ? '本期已有加购订单，可查看审核进度。' : '每个包增加 5 GB。当前服务期开始后 72 小时内可加购。'
    $('begin-addon').textContent = options?.addonPending ? '查看加购订单' : '生成加购订单'
  }
  function showStatus(value, original) {
    const draft = value.status === 'draft', legacy = legacyCheckout(value)
    const cached = localContact(value.id, !draft || value.contactSaved === true)
    if (qrUrl && (legacy !== legacyCheckout(status) || status?.email !== value.email)) clearQr()
    if (status?.id !== value.id || status.email !== value.email && $('email').value === (status.email || '')) {
      $('email').value = hostMode ? '' : cached || value.email || ''
    }
    status = value
    showPayment.textContent = legacy && hostMode ? '确认邮箱并查看付款码' : '保存邮箱并查看付款码'
    $('verify-help').textContent = legacy
      ? (hostMode ? '本次主机授权不会读取原申请邮箱。邮箱只保留在当前页面，退出后需重新填写，提交截图时才发送给运营。'
        : '邮箱仅保存在' + (appMode ? '本机 App' : '当前浏览器标签页') + '，提交截图时才发送给运营。' +
          (config.mailEnabled ? '主动试发测试邮件也会发送邮箱。' : ''))
      : (hostMode ? '主机不会读取原申请邮箱。' : '') + '查看付款码前，邮箱会保存到本单，供运营核对和联系。无需验证邮箱。'
    const pending = draft || value.status === 'submitted'
    const ownService = serviceExpiry(value) || value.renewable || value.orderOptions
    const useOriginal = !ownService && !!original
    serviceApplication = useOriginal ? parentApplication : application
    $('verification').hidden = $('submission').hidden = !draft
    showPayment.hidden = !draft || !!(value.renewal && value.serverTime > value.renewalDeadline)
    if (qrUrl && (showPayment.hidden || !legacy && !value.contactSaved ||
        !hostMode && (legacy ? cached : value.email) !== $('email').value.trim().toLowerCase())) clearQr()
    showOrder(value, draft)
    showOrderChoices(useOriginal && !pending ? original : value, draft)
    $('verification-hint').textContent = value.emailVerified ? '这个邮箱已确认收信。'
      : value.verifySent ? '测试邮件已提交发送。收到后可点击邮件里的确认链接。'
      : config?.mailEnabled ? '试发为可选项。' : '邮件试发暂不可用，申请和留言可继续办理。'
    cooldown = performance.now() + Math.max(0, (value.cooldownUntil || 0) - (value.serverTime || 0))
    $('draft-reservation').textContent = draft ? '编号预留至 ' + when(value.reservedUntil) +
      (hostMode ? '。退出后可从原主机找回订单，需重新填写联系邮箱。'
        : appMode && !storageFailed ? '。付款后请继续上传截图并提交。' : '。请私下备份查询凭证，关闭网页后凭此恢复。') : ''
    $('application-id').textContent = value.id
    $('verified-email').textContent = draft ? '接收邮箱：' + ($('email').value || '请在上方填写') : ''
    $('reservation').textContent = draft ? '该编号预留至 ' + when(value.reservedUntil) + (value.renewal ? '，付款截止以两者中较早的时间为准。' : '。请在此之前完成付款并提交。') : ''
    $('progress').hidden = false
    $('inbox').hidden = hostMode
    $('claim').hidden = hostMode || value.status !== 'approved' || value.order?.kind === 'packs'
    const activationAvailable = !$('claim').hidden && config?.activationFiles === true
    $('download-activation').hidden = !activationAvailable || appMode
    $('download-activation-app').hidden = !activationAvailable || !appMode || value.order?.kind === 'renew'
    if ($('claim').hidden) clearClaim()
    $('inbox-binding').hidden = !boundInbox
    if (boundInbox) $('inbox-binding').textContent = 'App 联系编号 ' + boundInbox.id + '。运营可按此编号发送站内消息。'
    $('open-bound-inbox').hidden = !boundInbox || boundInbox.id === application?.id
    $('open-inbox').textContent = value.unreadMessages ? '查看留言（' + value.unreadMessages + ' 条新消息）' : '查看本单留言'
    if ($('finish-draft')) $('finish-draft').hidden = !draft
    if ($('contact-operator')) {
      $('contact-operator').hidden = false
      $('contact-operator').textContent = value.unreadMessages ? $('open-inbox').textContent :
        value.status === 'expired' && !value.approvedAt ? '已付款，联系运营核对' : '联系运营 / 反馈问题'
    }
    const expiresAt = serviceExpiry(value) || serviceExpiry(original)
    const currentService = useOriginal ? original : value
    const active = expiresAt > value.serverTime
    const expiry = $('service-expiry')
    const reminder = $('expiry-reminder')
    if (reminder) {
      const days = Math.ceil((expiresAt - value.serverTime) / 86400000)
      reminder.hidden = !expiresAt || !Number.isFinite(days) || days > 7 || !active && !currentService.renewable
      reminder.textContent = (active ? (days === 1 ? '服务将在 24 小时内到期。' : '服务将在 ' + days + ' 天内到期。') : '原服务已到期。') +
        (pending && value.renewal || currentService.orderOptions?.renewalPending ? '已有续费申请，请查看进度，切勿重复付款。'
          : pending && useOriginal && currentService.renewable ? '可返回原申请查看续费选项。'
          : currentService.renewable ? '可在下方续费原中转。' : '请留意续费开放时间。')
    }
    if (expiry) {
      expiry.hidden = !expiresAt
      expiry.textContent = expiresAt ? (active ? '服务有效期至 ' : '原服务有效期至 ') + when(expiresAt) : ''
    }
    $('restart').hidden = inboxEntry || currentService.renewable || active || !['expired', 'rejected', 'revoked'].includes(value.status)
    $('restart').textContent = value.status === 'expired' && !value.approvedAt ? '未付款，重新申请' : '开始新的申请'
    const overdue = value.renewal && value.serverTime > value.renewalDeadline
    const approved = value.order?.kind === 'renew' ? '续费通过。继续使用原主机和公网地址。' : value.order?.kind === 'packs'
      ? '流量包审核通过。归属服务期至 ' + when(value.expiresAt) : value.renewal ? '续费通过。请领取新密钥，在原网关重新激活。' : '审核通过。请在此页领取密钥。'
    const approvalDate = value.order?.kind !== 'packs' && value.expiresAt && (!expiry || !expiresAt) ? '有效期至 ' + when(value.expiresAt) : ''
    $('status').textContent = value.id + '\n' + ({
      draft: overdue ? '付款窗口已结束。已付款可继续提交，未付款请勿付款。' :
        '申请尚未提交。若已付款，请勿重复付款，直接上传截图并提交审核。' +
        (value.contactSaved ? '本单联系邮箱已保存。' : legacy && cached ? '本单邮箱仅保存在本机。' : '未付款请先填写邮箱，再查看付款码。'),
      submitted: '已提交，等待人工审核。可在本页查看回复，请勿重复付款。',
      approved: approved + approvalDate,
      rejected: '申请未通过：' + value.note,
      revoked: '使用资格已撤销：' + (value.note || '可在申请留言中联系运营方。'),
      expired: value.approvedAt ? '本订单对应的服务期已结束。' : '编号预留已到期。如果已经付款，请保留付款记录并在本单留言，切勿重复付款。'
    }[value.status] || value.status)
    if (hostMode && !parentApplication) {
      $('status').textContent = value.id + '\n' + (value.renewable || value.orderOptions?.addPacks || value.orderOptions?.addonPending
        ? '可核对服务期、续费或查看已有订单。' : '当前没有可办理的续费或加购选项。')
    }
    controls()
  }
  async function refresh(version = pageGeneration, value) {
    const current = application
    if (!current || stopped) return
    recovery()
    const route = 'applications/' + current.id, token = current.token
    const parent = parentApplication
    const [result, original] = await Promise.all([value || api(route, { token }).catch(error => {
      if (error.code !== 'NOT_FOUND') throw error
      return null
    }),
      parent && parent.id !== current.id ? api('applications/' + parent.id, { token: parent.token }).catch(() => null) : null])
    if (version !== pageGeneration) return
    if (!result) {
      const otherThread = messageApplication && messageApplication.id !== current.id
      localContact(current.id, true)
      resetView(otherThread)
      if (otherThread) $('open-inbox').hidden = true
      $('progress').hidden = false
      $('status').textContent = current.id + '\n找不到这份申请。若已付款，请保留编号和付款记录联系运营，切勿重复付款。'
      $('return-application').hidden = !parent
      $('restart').hidden = !!parent || inboxEntry
      controls()
      return
    }
    if (result.id !== current.id) throw Error('无法确认本次申请，请刷新进度。')
    $('open-inbox').hidden = false
    showStatus(result, original)
  }
  // Restoring a draft or polling it must never prompt a second payment.
  async function saveAndShowPayment() {
    if (status?.status !== 'draft' || showPayment.hidden) return
    const email = $('email').value.trim().toLowerCase()
    if (!$('email').reportValidity() || email.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)) throw Error(errors.INVALID_EMAIL)
    if (!config) throw Error('暂时无法确认付款方式，请刷新进度。已付款可直接补交。')
    if (storageFailed && !backedUp) {
      backup()
      throw Error('无法自动保存进度。请先私下备份查询凭证并确认，已付款可直接补交。')
    }
    clearQr()
    const revision = qrRevision, version = pageGeneration, current = application
    const valid = () => revision === qrRevision && version === pageGeneration && current === application &&
      !stopped && $('email').value.trim().toLowerCase() === email
    const route = 'applications/' + current.id, token = current.token
    const legacy = legacyCheckout(status)
    if (legacy) saveLocalContact(current.id, email)
    else {
      const saved = await api(route + '/contact', { token, data: { email } }).catch(error => {
        if (error.code === 'NOT_FOUND') throw Error('当前服务无法保存邮箱，请更新办理页或联系运营。已付款可直接补交。')
        throw error
      })
      if (!valid()) return
      if (saved.id !== current.id || saved.status !== 'draft' || saved.contactSaved !== true) throw Error(errors.CONTACT_REQUIRED)
    }
    const started = performance.now()
    await refresh(version)
    if (revision !== qrRevision || version !== pageGeneration || stopped || status?.status !== 'draft') return
    if (!valid() || legacy !== legacyCheckout(status) || !legacy && !status.contactSaved ||
        !hostMode && (legacy ? localContact(current.id) : status.email) !== email) throw Error(errors.CONTACT_REQUIRED)
    const deadline = Math.min(status.reservedUntil, status.renewal && status.renewalDeadline || Infinity)
    const expires = started + (deadline - status.serverTime)
    if (!Number.isFinite(expires) || performance.now() >= expires) throw Error(errors.APPLICATION_EXPIRED)
    const image = await api(route + '/qr', { token, blob: true })
    if (!valid()) return
    if (performance.now() >= expires) throw Error(errors.APPLICATION_EXPIRED)
    qrTimer = setTimeout(() => {
      clearQr()
      showPayment.hidden = true
      $('quote-deadline').textContent = '付款窗口已结束。已付款请及时补交，编号过期请保留凭证联系运营。'
    }, expires - performance.now())
    qrUrl = URL.createObjectURL(image); $('qr').src = qrUrl; $('payment').hidden = false
    focusStep('payment')
  }
  async function applicantAction(button, fn, notice) {
    if (button.disabled || running) return
    pageGeneration++
    await run(button, fn, notice)
    controls()
  }
  async function poll(first = false) {
    const version = pageGeneration
    try {
      if (running) return
      try {
        const value = await api('config')
        if (version !== pageGeneration) return
        config = value
        if ($('afdian-entry')) {
          $('afdian-entry').hidden = appMode || hostMode || !['open','closed'].includes(value.afdian)
          $('afdian-description').textContent = value.afdian==='closed' ? '已停止新付款和新激活，已排期服务继续。可查询订单和申请退款。' :
            '每期 8.88 元，31 天。每台主机最多 3 期。请先核对可购期数，勿超量购买或重复付款。'
        }
        serviceOrders = value.serviceOrders === true
      } catch (error) {
        if (version === pageGeneration) { config = null; controls() }
        throw error
      }
      const refundCard = $('refund-card')
      if (refundCard) {
        // Only the broker's public contact belongs here. Never include private credentials in a mailto URL.
        const email = config.contactEmail
        const valid = typeof email === 'string' && /^[\w.+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email)
        refundCard.hidden = !valid
        $('refund-address').textContent = valid ? email : ''
        const subject = 'DSH Remote 云中转退款申请'
        const body = ['订单号或申请编号', '支付时间', '实付金额', '申请退款的期数及对应主机', '情况说明'].join('　\r\n')
        $('refund-draft').href = valid ? 'mailto:' + email + '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body) : ''
      }
      if (config.contactEmail && $('contact').hidden) {
        const link = document.createElement('a'); link.textContent = config.contactEmail; link.href = 'mailto:' + encodeURIComponent(config.contactEmail)
        $('contact').textContent = '到账核对、补充材料或退款联系：'; $('contact').append(link); $('contact').hidden = false
      }
      controls()
      const openingInbox = openInboxOnLoad
      if (openInboxOnLoad && application && !document.hidden) {
        try { await openMessages(!orderInboxEntry) }
        catch (error) {
          if (version !== pageGeneration || stopped) return
          if (error.code !== 'NOT_FOUND') throw error
          closeMessages()
          message('找不到这份申请的站内消息。若已付款，请保留编号和付款记录联系运营。')
        }
        if (version !== pageGeneration || stopped) return
        openInboxOnLoad = false
      }
      await refresh(version)
      if (version !== pageGeneration || stopped) return
      if (focusManagement && application) focusApplication()
      if (!openingInbox && !$('inbox-panel').hidden && (messageApplication || status?.unreadMessages)) await applicantInbox.refresh()
    } catch (error) {
      if (version === pageGeneration) {
        clearQr()
        if (hostMode && ['HOST_SESSION_EXPIRED', 'APPLICATION_UNAUTHORIZED'].includes(error.code)) {
          stopped = true
          resetView()
          application = parentApplication = null
          controls()
          message(errors.HOST_SESSION_EXPIRED)
        } else if (first) message(error.message)
      }
    } finally {
      clearTimeout(pollTimer)
      if (!stopped) pollTimer = setTimeout(poll, 5000)
    }
  }
  function openRecovery() {
    $('recovery').open = true
    $('restore-code').focus()
  }
  function focusStep(id) {
    const step = $(id)
    step.focus()
    if (appMode) step.scrollIntoView?.({ block: 'start' })
  }
  function focusApplication() {
    const id = focusManagement && status?.status === 'draft' ? status.order ? 'order-quote' : 'verification'
      : focusManagement && packsEntry ? (!$('add-packs').hidden ? 'add-packs' : 'progress')
      : focusManagement && !$('renewal').hidden && !$('renew').hidden ? 'renewal'
      : focusManagement && renewalEntry ? 'progress'
      : focusManagement && !$('add-packs').hidden ? 'add-packs'
      : 'progress'
    focusManagement = false
    focusStep(id)
  }
  $('lookup').addEventListener('click', openRecovery)
  function backup() { $('recovery').open = true; $('recovery-code').focus() }
  $('open-recovery').addEventListener('click', backup)
  $('backup-now')?.addEventListener('click', backup)
  $('backup-done')?.addEventListener('click', () => void applicantAction($('backup-done'), async () => {
    backedUp = true
    await refresh()
    if (status?.status === 'draft') focusStep('verification')
  }))
  function finishDraft() {
    if (status?.status !== 'draft') return
    clearQr()
    if (!$('email').value.trim() || !$('email').reportValidity()) {
      $('email').focus()
      message('请填写本单联系邮箱，再直接补交截图，无需再次付款。')
    } else {
      message('')
      focusStep('submission')
    }
  }
  for (const id of ['finish-draft', 'skip-payment', 'to-proof']) $(id)?.addEventListener('click', finishDraft)
  $('contact-operator')?.addEventListener('click', () => void applicantAction($('contact-operator'), () => openMessages(false)))
  $('copy-recovery').addEventListener('click', () => void run($('copy-recovery'), async () => { await navigator.clipboard.writeText($('recovery-code').value); message('查询凭证已复制，请私下保存。它不能用来连接中转。') }))
  $('restore-form').addEventListener('submit', event => {
    event.preventDefault()
    if (hostMode) return
    void applicantAction($('restore'), async () => {
      const code = $('restore-code').value.trim(), match = /^(R[A-F0-9]{16})\.([A-Za-z0-9_-]{43})$/.exec(code)
      $('restore-code').value = ''
      if (!match) throw Error('查询凭证格式不正确，请粘贴完整凭证。')
      const restored = { id: match[1], token: match[2] }
      // Verify before replacing the existing application; wrong credentials cannot lose it.
      const value = await api('applications/' + restored.id, { token: restored.token })
      if (value.id !== restored.id) throw Error(errors.APPLICATION_UNAUTHORIZED)
      resetView()
      if (application?.id !== restored.id) {
        parentApplication = null
        automaticTicket = null
        if (appMode) boundInbox = restored
      }
      application = restored; save(); $('recovery').open = false
      await refresh(pageGeneration, value)
      if (openInboxOnLoad) { openInboxOnLoad = false; await openMessages(!orderInboxEntry) }
      else focusApplication()
    }, restoreEntry && inboxEntry && !application ? $('restore-message') : undefined)
  })
  async function continueApplication(value, parent = null, ticket = null, verified) {
    const next = hostMode ? (value?.token === application?.token && /^R[A-F0-9]{16}$/.test(value?.id)
      ? { id: value.id, token: value.token } : null) : credential(value)
    if (!next) throw Error('无法确认申请编号，请勿付款。')
    resetView()
    application = next
    parentApplication = parent
    automaticTicket = ticket
    if (appMode && !hostMode && !boundInbox) boundInbox = parent || application
    save()
    await refresh(pageGeneration, verified)
    if (storageFailed && $('backup-now')) $('backup-now').focus()
    else if (status?.status === 'draft') focusStep(status.order ? 'order-quote' : 'verification')
  }
  for (const id of ['initial-count', ...initialPackIds]) $(id)?.addEventListener('change', showEstimate)
  for (const id of ['renewal-count', ...renewalPackIds]) $(id).addEventListener('change', showRenewalEstimate)
  $('addon-count').addEventListener('change', showAddonEstimate)
  $('begin').addEventListener('click', () => void applicantAction($('begin'), async () =>
    continueApplication(await api('applications', { data: serviceOrders ? { packs: initialPacks() } : {} }), null, automaticCheckout)))
  function relatedOrder(action, packs) {
    const source = serviceApplication
    const pending = action === 'renew' ? serviceOptions?.renewalPending : serviceOptions?.addonPending
    // Pending orders are returned before a new selection is validated. An empty
    // selection makes a stale "view" click harmless if the existing order expired.
    const data = pending ? { packs: [] } : serviceOrders || serviceOptions ? { packs } : {}
    return api('applications/' + source.id + '/' + action, { token: source.token, data })
      .then(value => continueApplication(value, source))
  }
  $('renew').addEventListener('click', () => void applicantAction($('renew'), () => relatedOrder('renew', renewalPacks())))
  $('begin-addon').addEventListener('click', () => void applicantAction($('begin-addon'), () => relatedOrder('add-packs', [Number($('addon-count').value) || 1])))
  $('return-application').addEventListener('click', () => void applicantAction($('return-application'), async () => {
    if (!parentApplication) return
    const source = parentApplication
    const original = await api('applications/' + source.id, { token: source.token })
    if (original.id !== source.id) throw Error(errors.APPLICATION_UNAUTHORIZED)
    await continueApplication(source, null, null, original)
    $('progress').focus()
  }))
  $('email-form').addEventListener('submit', event => {
    event.preventDefault()
    void applicantAction(showPayment, saveAndShowPayment)
  })
  $('send-code').addEventListener('click', () => {
    if (hostMode || !$('email').reportValidity()) return
    void applicantAction($('send-code'), async () => {
      await api('applications/' + application.id + '/email', { token: application.token, data: { email: $('email').value.trim() } })
      await refresh()
    })
  })
  $('email').addEventListener('input', () => {
    clearQr()
    $('verified-email').textContent = '接收邮箱：' + $('email').value
  })
  function closeMessages() {
    messageApplication = null; applicantInbox.clear(); $('inbox-panel').hidden = true
  }
  async function openMessages(binding) {
    const previous = messageApplication || application
    const selected = binding ? boundInbox : null
    const current = selected || application
    if (!current) return
    if ($('inbox-panel').hidden || previous?.id !== current.id) applicantInbox.clear()
    messageApplication = selected
    $('inbox').hidden = false
    $('inbox-thread').textContent = '申请编号 ' + current.id
    $('inbox-panel').hidden = false
    $('inbox').focus()
    await applicantInbox.refresh()
  }
  $('open-inbox').addEventListener('click', () => void applicantAction($('open-inbox'), () => openMessages(false)))
  $('open-bound-inbox').addEventListener('click', () => void applicantAction($('open-bound-inbox'), () => openMessages(true)))
  function clearClaim() {
    $('claim-code').value = ''; $('claim-panel').hidden = $('claim-help').hidden = true
  }
  $('download-activation-app').addEventListener('click', () => void applicantAction($('download-activation-app'), async () => {
    if (!appMode || $('download-activation-app').hidden || !application) return
    const current = application, version = pageGeneration, port = activationPort
    if (!port) throw Error('App 暂时无法接收激活文件，请重新打开办理页。')
    const file = await api('applications/' + current.id + '/activation', { token: current.token, data: {} })
    if (version === pageGeneration && current === application && port === activationPort && !stopped)
      port.postMessage(JSON.stringify(file))
  }))
  $('download-activation').addEventListener('click', () => void applicantAction($('download-activation'), async () => {
    const current = application, version = pageGeneration
    const file = await api('applications/' + current.id + '/activation', { token: current.token, data: {} })
    if (version !== pageGeneration || current !== application) return
    downloadActivation(file, 'dsh-remote-relay-activation.json')
    message('激活文件有效至 ' + when(file.expiresAt) + '。可导入电脑管理页或 Android 的「云中转」，也可领取密钥手动配置。')
  }))
  $('claim').addEventListener('click', () => void applicantAction($('claim'), async () => {
    const version = pageGeneration, current = application
    const result = await api('applications/' + current.id + '/claim', { token: current.token })
    if (version !== pageGeneration || current !== application) return
    $('claim-code').value = result.code
    $('claim-panel').hidden = $('claim-help').hidden = false
  }))
  $('copy-claim').addEventListener('click', () => void run($('copy-claim'), async () => { await navigator.clipboard.writeText($('claim-code').value); message('密钥已复制，请在原主机的 Remote 管理页绑定。') }))
  $('copy-id').addEventListener('click', () => void run($('copy-id'), async () => { await navigator.clipboard.writeText(application.id); message('已复制，请将编号填写在微信付款备注中。') }))
  $('refresh').addEventListener('click', () => void applicantAction($('refresh'), refresh))
  $('restart').addEventListener('click', () => {
    if (hostMode) return
    try {
      if (application) localContact(application.id, true)
      storage().removeItem(storageKey)
      if (storage().getItem(storageKey) != null) throw Error()
    } catch { message('无法清除本机的旧申请，已保留当前进度。'); return }
    application = null
    if (manageEntry) history.replaceState(null, '', location.pathname + location.search)
    location.reload()
  })
  $('application-form').addEventListener('submit', event => {
    event.preventDefault()
    void applicantAction($('submit'), async () => {
      if (status?.status !== 'draft') return
      clearQr()
      if (!$('email').reportValidity()) throw Error(errors.INVALID_EMAIL)
      const current = application, version = pageGeneration
      const file = $('proof').files[0]
      if (!file || file.size > 2 * 1024 * 1024) throw Error(errors.INVALID_SCREENSHOT)
      const data = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(Error('截图读取失败')); reader.readAsDataURL(file) })
      if (current !== application || version !== pageGeneration || stopped) return
      const result = await api('applications/' + current.id, { token: current.token, data: { amount: status?.order ? (status.order.amountCents / 100).toFixed(2) : $('amount').value, screenshot: data, email: $('email').value.trim(), notifyEmail: $('notify-email').checked } })
      if (current !== application || version !== pageGeneration || stopped) return
      if (result.id !== current.id || result.status !== 'submitted') throw Error('提交结果待确认，请刷新进度，切勿重复付款。')
      $('proof').value = ''
      showStatus({ ...status, status: 'submitted' })
      focusStep('progress')
      // The submit response is authoritative even if the next poll is offline.
    })
  })
  window.addEventListener('pagehide', () => {
    stopped = true; pageGeneration++
    clearTimeout(pollTimer); clearTimeout(cooldownTimer); clearQr(); clearClaim(); applicantInbox.clear()
  })
  window.addEventListener('pageshow', event => { if (event.persisted) { stopped = false; void poll(true) } })
  recovery()
  controls()
  if (hostMode) {
    message('正在核对主机服务…')
    window.addEventListener('message', event => {
      if (stopped || application || typeof event.data !== 'string') return
      const match = /^dsh-host-billing:(R[A-F0-9]{16})\.(hr1\.[A-Za-z0-9_-]{43})$/.exec(event.data)
      if (!match) return
      application = { id: match[1], token: match[2] }
      message('')
      void poll(true)
    })
    return
  }
  if (manageEntry && !application) openRecovery()
  void poll(true)
})()
