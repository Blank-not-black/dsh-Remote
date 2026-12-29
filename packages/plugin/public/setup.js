/* 首次使用：插件抽屉和管理页共用。仅检查本机包，下载进度交给浏览器。 */
'use strict'
;(function () {
  const words = {
    zh: {
      title: '连接你的第一台手机', again: '安装 App 与连接手机', intro: '电脑保持 DSH 运行。已有 App 时，扫一个连接码就能导入所有已启用的地址。', next: '已有 App，显示连接二维码', back: '返回下载',
      service: '准备电脑端', ready: '网关已运行。首次连接请让手机和电脑处于同一 Wi-Fi。', standalone: '网关当前未就绪，请检查主机上的网关进程。',
      down: '网关尚未就绪。插件已包含网关，可在此启动。', auth: '网关认证异常，请打开控制台查看诊断。', upstream: '网关已运行，但 DSH 暂不可达。可先安装 App，再到控制台检查连接。',
      attention: '网关进程已运行，但尚未能读取管理状态。请到控制台检查。',
      start: '启动网关', console: '打开控制台', diagnose: '检查连接', app: '安装 Android App', checking: '正在检查插件内的安装包…',
      package: '当前主机安装包', version: '版本', missing: '当前插件未附带可下载的 APK，或请求失败。可重试，或打开发行页手动下载。',
      download: '下载到当前设备', retry: '重新检查安装包', releases: '发行页（备用下载）', scanDownload: '用手机扫码下载',
      downloadHint: '电脑上打开此页时，推荐用手机相机扫描下载码。安装包由这台电脑提供，无需访问 GitHub。仅适用于 Android；其他设备可使用浏览器版。',
      requested: '已请求浏览器下载，请在下载列表查看进度。下载完成后，在 Android 手机打开 APK；如系统询问，请允许此次来源的安装，再返回 App。',
      install: '手机下载后打开 APK，按系统提示允许此次来源的安装。随后打开 DSH Remote，进入「设置 → 服务器 → 扫码连接」，点击「实时扫码」。',
      connect: '在 App 中扫码连接', pair: '显示连接二维码', key: '添加设备并配对',
      pairHint: '打开 DSH Remote 的「扫码连接」，扫一次即可导入所有已启用地址。连接码含访问凭据，请勿分享。',
      count: '一次配对 · 已启用 {count} 个地址', excluded: '未启用的地址：', includeAll: '启用全部当前地址', hide: '隐藏连接二维码',
      online: '已检测到手机或浏览器在线，可以开始使用。', waiting: '等待手机连接；仅下载或打开安装包不会视为连接成功。',
      noHost: '暂无手机可访问的地址。请先启动网关；若仍无地址，在控制台的「主机 IP 地址」中添加宿主地址。',
      localOnly: '网关仅监听本机，手机无法访问。请在主机配置可供局域网访问的监听地址，再重启网关。',
      host: '仅用于下载安装包的地址', browserHost: '仅用于打开网页版的地址', network: '请确认手机和电脑在同一局域网。',
      noneEnabled: '当前地址均未启用。可在「连接网络 → 主机 IP 地址」逐项启用，或在这里全部启用。',
      reset: '部分旧地址已不在当前网络，旧版筛选已重置。请在「连接网络 → 主机 IP 地址」核对后再扫码。',
      downloadCode: '下载二维码 · 用手机相机扫描', pairCode: '连接二维码 · 包含 {count} 个地址', qrError: '二维码暂不可用，请使用下方地址或打开控制台。',
      unavailable: '状态暂不可用，请稍后重试或打开控制台。', browser: '先用手机版网页', browserHint: '在手机浏览器打开下方地址，再输入控制台中的令牌。', browserKeyHint: '在控制台「添加设备」创建专用密钥；手机浏览器打开下方地址后，输入该设备的令牌。'
    },
    en: {
      title: 'Connect your first phone', again: 'Install the app and connect a phone', intro: 'Keep DSH running. If the app is installed, scan one QR code to import all enabled addresses.', next: 'App installed? Show connection QR', back: 'Back to download',
      service: 'Prepare your computer', ready: 'The gateway is running. For your first connection, use the same Wi-Fi on both devices.', standalone: 'The gateway is not ready. Check its process on the host.',
      down: 'The gateway is not ready. It is included with the plugin; start it here.', auth: 'Gateway authentication needs attention. Open the console for diagnostics.', upstream: 'The gateway is running, but DSH is unreachable. You can install the app first, then check the console.',
      attention: 'The gateway process is running, but its management state is unavailable. Check the console.',
      start: 'Start gateway', console: 'Open console', diagnose: 'Check connection', app: 'Install the Android app', checking: 'Checking the package included with this plugin…',
      package: 'Package on this host', version: 'Version', missing: 'This plugin has no downloadable APK, or the request failed. Retry or download manually from the releases page.',
      download: 'Download on this device', retry: 'Check package again', releases: 'Releases (backup download)', scanDownload: 'Scan to download on phone',
      downloadHint: 'On a computer, use your phone camera to scan the download code. The package comes from this computer without GitHub access. Android only; other devices can use the web client.',
      requested: 'Browser download requested. Check its downloads list for progress. Open the APK on Android when finished, allow installation from this source if prompted, then return to the app.',
      install: 'Open the downloaded APK on your phone and allow installation from this source if prompted. In DSH Remote, go to Settings → Servers → Scan to pair, then tap Live scan.',
      connect: 'Scan in the app to connect', pair: 'Show connection QR', key: 'Add a device to pair', pairHint: 'Use Scan to connect in DSH Remote to import all enabled addresses at once. Keep this code private because it contains credentials.',
      count: 'One scan · {count} enabled addresses', excluded: 'Disabled addresses: ', includeAll: 'Enable all current addresses', hide: 'Hide connection QR',
      online: 'A phone or web client is online. You are ready to use Remote.', waiting: 'Waiting for a phone. Downloading a package does not confirm a connection.',
      noHost: 'No address accessible to your phone. Start the gateway, then add a host address under “Host IP addresses” in the console if needed.',
      localOnly: 'The gateway listens on loopback only. Configure a LAN listening address on the host and restart the gateway.',
      host: 'Address for APK download only', browserHost: 'Address for web access only', network: 'Check that both devices are on the same local network.',
      noneEnabled: 'All current addresses are disabled. Enable individual addresses under Network → Host IP addresses, or enable all here.',
      reset: 'Some previous addresses are no longer present. The old filter was reset. Review Network → Host IP addresses before scanning.',
      downloadCode: 'Download QR · scan with your phone camera', pairCode: 'Connection QR · Addresses included: {count}', qrError: 'QR unavailable. Use the address below or open the console.',
      unavailable: 'Status unavailable. Retry later or open the console.', browser: 'Try the mobile web client', browserHint: 'Open this address in your phone browser, then enter the token from the console.', browserKeyHint: 'Create a dedicated key with Add device in the console, then open this address on your phone and enter that device’s token.'
    }
  }
  const HOST_IP_SELECTION_KEY = 'dshAdminEnabledHostIPsV1'
  const HOST_IP_EXCLUSIONS_KEY = 'dshAdminExcludedHostIPsV2'
  const MANUAL_HOST_IP_KEY = 'dshAdminManualHostIPsV1'
  const resetScopes = new Set()

  function normalizedHostIPs(st) {
    const detected = Array.isArray(st?.lanIPs) ? st.lanIPs : []
    return [...new Set([...detected, ...manualHostIPs(st)].map(validManualHost).filter(Boolean))]
  }

  function validManualHost(value) {
    const host = String(value || '').trim()
    if (!host || host.length > 253 || host === '0.0.0.0' || /^(?:127\.|localhost$)/i.test(host)) return ''
    if (!/^[A-Za-z0-9.-]+$/.test(host) || host.startsWith('.') || host.endsWith('.') || host.includes('..')) return ''
    if (/^\d+(?:\.\d+){3}$/.test(host) && host.split('.').some(part => Number(part) > 255)) return ''
    const labels = host.split('.')
    if (labels.some(label => !label || label.length > 63 || label.startsWith('-') || label.endsWith('-'))) return ''
    return host
  }

  function hostIPScope(st, manual = false) {
    const hostname = st?.hostname || window.location?.hostname || 'host'
    const key = manual ? hostname : hostname + '|' + (st?.host || '')
    return st?.instance && st.instance !== 'default' ? key + '|' + st.instance : key
  }

  function manualHostIPScope(st) {
    return hostIPScope(st, true)
  }

  function readPreferences(key) {
    try {
      const value = JSON.parse(window.localStorage.getItem(key) || '{}')
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
    } catch { return {} }
  }

  function savePreferences(key, value) {
    try { window.localStorage.setItem(key, JSON.stringify(value)) } catch {}
  }

  function manualHostIPs(st) {
    const values = readPreferences(MANUAL_HOST_IP_KEY)[manualHostIPScope(st)]
    return Array.isArray(values) ? [...new Set(values.map(validManualHost).filter(Boolean))] : []
  }

  function saveManualHostIPs(st, values) {
    const prefs = readPreferences(MANUAL_HOST_IP_KEY)
    prefs[manualHostIPScope(st)] = [...new Set(values.map(validManualHost).filter(Boolean))]
    savePreferences(MANUAL_HOST_IP_KEY, prefs)
  }

  function excludedHostIPs(st) {
    const scope = hostIPScope(st)
    const prefs = readPreferences(HOST_IP_EXCLUSIONS_KEY)
    if (Array.isArray(prefs[scope])) return [...new Set(prefs[scope].map(validManualHost).filter(Boolean))]
    const saved = readPreferences(HOST_IP_SELECTION_KEY)[scope]
    if (!Array.isArray(saved)) return []
    // V1 did not record which interfaces existed. If a selected address has
    // disappeared, the old allowlist cannot identify newly joined interfaces.
    const all = normalizedHostIPs(st)
    const changed = saved.some(ip => validManualHost(ip) && !all.includes(ip))
    const disabled = changed ? [] : all.filter(ip => !saved.includes(ip))
    if (all.length && st?.mode !== 'plugin') {
      if (changed) resetScopes.add(scope)
      prefs[scope] = disabled
      savePreferences(HOST_IP_EXCLUSIONS_KEY, prefs)
    }
    return disabled
  }

  function enabledHostIPs(st) {
    const all = normalizedHostIPs(st)
    // Keep the original order within each group. A direct cable can still use a link-local address.
    const priority = host => Number(/^169\.254\./.test(host))
    all.sort((a, b) => priority(a) - priority(b))
    const disabled = excludedHostIPs(st)
    return all.filter(ip => !disabled.includes(ip))
  }

  function saveEnabledHostIPs(st, selected) {
    const disabled = new Set(excludedHostIPs(st))
    resetScopes.delete(hostIPScope(st))
    for (const ip of normalizedHostIPs(st)) {
      if (selected.includes(ip)) disabled.delete(ip)
      else disabled.add(ip)
    }
    const prefs = readPreferences(HOST_IP_EXCLUSIONS_KEY)
    prefs[hostIPScope(st)] = [...disabled]
    savePreferences(HOST_IP_EXCLUSIONS_KEY, prefs)
  }

  function pairingUrl(token, bases, st) {
    const query = new URLSearchParams({ token: String(token || '') })
    for (const base of bases) query.append('server', base)
    // A hint only. Never use the public route for LAN discovery or speed tests.
    if (st?.pairingRelay?.publicUrl) {
      try {
        const u = new URL(st.pairingRelay.publicUrl)
        if (u.protocol === 'https:' && u.href === u.origin + '/') query.set('relay', u.origin)
      } catch {}
    }
    if (typeof st?.pairingHostId === 'string' && /^[a-f0-9]{32}$/.test(st.pairingHostId)) {
      query.set('hostId', st.pairingHostId)
      const label = typeof st.hostname === 'string' ? st.hostname.split('.')[0].toLowerCase() : ''
      if (/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) query.set('localName', label + '.local')
    }
    if (st) {
      for (const ip of excludedHostIPs(st)) {
        if (/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(ip)) query.append('exclude', ip)
      }
    }
    return 'dshremote://pair?' + query.toString()
  }

  function pairingBases(st, hosts) {
    const port = Number(st.port)
    if (!Number.isInteger(port) || port < 1 || port > 65535 || /^(127\.|localhost$|\[?::1\]?$)/i.test(st.host || '')) return []
    return hosts.map(host => 'http://' + host + ':' + port)
  }

  function mount(root, options) {
    if (!root) return { update() {} }
    const lang = () => window.I18N?.lang === 'en' ? 'en' : 'zh'
    const t = key => words[lang()][key]
    const labels = []
    const node = (tag, label, className) => {
      const el = document.createElement(tag)
      if (label) { el.textContent = t(label); labels.push([el, label]) }
      if (className) el.className = className
      return el
    }
    const details = node('details', '', 'remote-setup')
    const summary = node('summary', 'title')
    details.append(summary, node('p', 'intro'))
    const stepNav = node('div', '', 'setup-step-nav')
    stepNav.setAttribute('aria-label', lang() === 'zh' ? '连接步骤' : 'Connection steps')
    details.append(stepNav)
    const pairingSummary = node('div', '', 'setup-pair-summary')
    const count = node('strong'), excluded = node('p', '', 'setup-message')
    count.setAttribute('role', 'status')
    const resetNotice = node('p', 'reset')
    resetNotice.setAttribute('role', 'status')
    pairingSummary.append(count, resetNotice, excluded)
    const includeAll = button(pairingSummary, 'includeAll', () => {
      saveEnabledHostIPs(state, normalizedHostIPs(state))
      update(state)
      options.onAddressesChanged?.()
    })
    const quickPair = button(pairingSummary, 'next', () => {
      chooseStep(2)
      startPairing()
      pair.focus?.()
    }, true)
    details.append(pairingSummary)
    const list = node('ol'); details.append(list); root.append(details)
    const steps = [], stepButtons = []
    let currentStep = 1, stepSelected = false
    function step(title) {
      const el = node('li'); el.append(node('h3', title)); list.append(el); steps.push(el); return el
    }
    function button(parent, label, action, primary = false) {
      const el = node('button', label, primary ? 'setup-primary' : '')
      el.type = 'button'; el.addEventListener('click', action); parent.append(el); return el
    }
    const first = step('service'), service = node('p')
    first.append(service)
    const serviceAction = button(first, 'console', () => {
      if (canStart()) options.start()
      else options.console()
    })
    const second = step('app'), packageInfo = node('p')
    packageInfo.setAttribute('role', 'status'); second.append(packageInfo)
    const actions = node('div', '', 'remote-setup-actions')
    const download = node('a', 'download')
    download.href = options.base + 'dsh-remote.apk'; download.download = 'dsh-remote.apk'; download.hidden = true
    const message = node('p', '', 'setup-message'); message.setAttribute('role', 'status')
    download.addEventListener('click', () => { message.textContent = t('requested') })
    actions.append(download)
    const retry = button(actions, 'retry', () => void checkPackage())
    const releases = node('a', 'releases'); releases.href = 'https://github.com/Blank-not-black/dsh-Remote/releases'; releases.target = '_blank'; releases.rel = 'noopener noreferrer'; actions.append(releases)
    second.append(node('p', 'downloadHint'), message)
    const addressLabel = node('label'), select = node('select'), addressTitle = node('span')
    addressLabel.append(addressTitle, select); second.append(addressLabel)
    const phoneDownload = button(second, 'scanDownload', () => showCode('download'), true)
    second.append(actions)
    const downloadQr = node('div', '', 'setup-qr'); downloadQr.hidden = true; second.append(downloadQr, node('p', 'install'))
    const third = step('connect'), connection = node('p', 'waiting'); connection.setAttribute('role', 'status'); third.append(connection)
    let pairSecret = '', pairRequest = 0
    async function startPairing() {
      if (state?.deviceKeys?.enabled) return options.deviceKey()
      if (!state?.token && options.readCredential) {
        const request = ++pairRequest
        const value = await options.readCredential()
        if (!value || request !== pairRequest || !running() || state.deviceKeys?.enabled) return
        pairSecret = value
      }
      showCode('pair')
    }
    const pair = button(third, 'pair', () => pairQr.hidden ? startPairing() : conceal(), true)
    const pairQr = node('div', '', 'setup-qr'); pairQr.hidden = true; third.append(pairQr, node('p', 'pairHint'))
    const browser = button(third, 'browser', () => showCode('browser'))
    const fallback = node('div'); fallback.hidden = true; third.append(fallback)
    const browserQr = node('div', '', 'setup-qr'); browserQr.hidden = true; fallback.append(browserQr)
    const network = node('p', 'network'); third.append(network)
    for (const [index,title] of ['service','app','connect'].entries()) {
      const control = button(stepNav,title,()=>chooseStep(index))
      stepButtons.push(control)
    }
    const stepActions = node('div','','setup-step-actions')
    const previous = button(stepActions,'back',()=>chooseStep(1))
    details.append(stepActions)
    function chooseStep(index,manual=true) {
      if (currentStep !== index) conceal()
      currentStep = Math.max(0,Math.min(2,index))
      if (manual) stepSelected = true
      steps.forEach((el,i)=>{el.hidden=i!==currentStep})
      pairingSummary.hidden = currentStep === 0
      if (currentStep===2) fallback.insertBefore(addressLabel,browserQr)
      else if (currentStep===1) second.insertBefore(addressLabel,phoneDownload)
      updateAddressLabel()
      stepButtons.forEach((el,i)=>el.setAttribute('aria-current',i===currentStep?'step':'false'))
      previous.hidden=currentStep!==2
      quickPair.hidden=currentStep!==1
    }
    function updateAddressLabel() {
      addressTitle.textContent = t(currentStep === 2 ? 'browserHost' : 'host')
      select.setAttribute('aria-label', addressTitle.textContent)
    }
    chooseStep(1,false)
    let state = null, initialized = false, packageReady = false, checking = false
    let packageVersion = '', packageSize = 0, downloadRequested = false
    let shownCode = '', codeSignature = ''
    const running = () => state?.mode === 'gateway' && !state.gatewayAuthError
    const canStart = () => state && !state.gatewayRunning && state.mode !== 'gateway' && !state.gatewayAuthError && state.gatewayInstalled !== false && options.canStart !== false
    let preferred = ''
    function bases() {
      return running() ? pairingBases(state, enabledHostIPs(state)) : []
    }
    function showCode(kind) {
      if (kind !== shownCode) {
        const pending = kind === 'pair' ? pairSecret : ''
        conceal()
        pairSecret = pending
        options.onShowCode?.()
      }
      const box = kind === 'download' ? downloadQr : kind === 'pair' ? pairQr : browserQr
      const urls = bases()
      if (!urls.length || (kind !== 'pair' && !urls.includes(select.value)) || (kind === 'download' && !packageReady)
        || (kind === 'pair' && (!(state?.token || pairSecret) || state.deviceKeys?.enabled))) return conceal()
      const url = kind === 'pair' ? pairingUrl(state.token || pairSecret, urls, state)
        : select.value + (kind === 'download' ? '/dsh-remote.apk' : '/')
      const signature = lang() + '|' + url + '|' + !!state.deviceKeys?.enabled
      if (!box.hidden && codeSignature === signature) return
      shownCode = kind
      codeSignature = signature
      fallback.hidden = kind !== 'browser'
      if (kind === 'pair') pair.textContent = t('hide')
      box.replaceChildren()
      const caption = node('p')
      const key = kind === 'download' ? 'downloadCode' : kind === 'pair' ? 'pairCode' :
        state.deviceKeys?.enabled ? 'browserKeyHint' : 'browserHint'
      caption.textContent = t(key).replace('{count}', String(urls.length))
      box.append(caption)
      try {
        const qr = window.qrcode(0, 'M'); qr.addData(url); qr.make()
        const image = node('div'); image.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 16, scalable: true }); box.append(image)
      } catch { const error = node('p'); error.textContent = t('qrError'); box.append(error) }
      // 配对凭据只在主动显示连接码后呈现，不写 URL/日志/存储。
      if (kind !== 'pair') {
        const link = node('a', '', 'setup-url'); link.textContent = url; link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer'; box.append(link)
      }
      box.hidden = false
    }
    function update(next) {
      if ((state?.instance || 'default') !== (next?.instance || 'default') || state?.pairingHostId !== next?.pairingHostId) {
        conceal()
        preferred = ''
      }
      state = next
      for (const [el, key] of labels) el.textContent = t(key)
      stepButtons.forEach((el,i)=>{el.textContent=(i+1)+' '+t(['service','app','connect'][i])})
      updateAddressLabel()
      packageInfo.textContent = checking ? t('checking') : packageReady
        ? `${t('package')}${packageVersion ? ' · ' + t('version') + ' ' + packageVersion : ''} · ${(packageSize / 1048576).toFixed(1)} MB` : t('missing')
      if (downloadRequested) message.textContent = t('requested')
      const online = (state?.devices || []).some(d => d.online && (d.kind === 'app' || d.kind === 'web'))
      if (!initialized) { details.open = !online; initialized = !!state }
      const defaultStep = state?.mode === 'gateway' ? 1 : 0
      if (state && !stepSelected && currentStep !== defaultStep) chooseStep(defaultStep, false)
      summary.textContent = t(online ? 'again' : 'title')
      service.textContent = t(!state ? 'unavailable' : state.gatewayAuthError ? 'auth' : !running() ? state.gatewayRunning ? 'attention' : options.canStart === false ? 'standalone' : 'down' : state.upstream?.reachable === false ? 'upstream' : 'ready')
      serviceAction.textContent = t(canStart() ? 'start' : options.inConsole ? 'diagnose' : 'console')
      connection.textContent = t(online ? 'online' : 'waiting')
      pair.textContent = t(state?.deviceKeys?.enabled ? 'key' : shownCode === 'pair' ? 'hide' : 'pair')
      quickPair.textContent = t(state?.deviceKeys?.enabled ? 'key' : 'next')
      const urls = bases()
      const exclusions = running() ? excludedHostIPs(state) : []
      const disabled = exclusions.length ? normalizedHostIPs(state).filter(ip => exclusions.includes(ip)) : []
      const summaryText = t('count').replace('{count}', String(urls.length)) + (state?.pairingRelay?.publicUrl
        ? (lang() === 'en' ? ' · Relay (confirm on phone) ' : ' · 公网中转（手机确认后添加）') + state.pairingRelay.publicUrl : '')
      if (count.textContent !== summaryText) count.textContent = summaryText
      resetNotice.hidden = !running() || !resetScopes.has(hostIPScope(state))
      excluded.hidden = includeAll.hidden = !disabled.length
      excluded.textContent = disabled.length ? t('excluded') + disabled.join(', ') : ''
      if (!urls.includes(preferred)) preferred = ''
      if (Array.from(select.options).map(o => o.value).join('|') !== urls.join('|')) {
        select.replaceChildren(...urls.map(url => { const el = node('option'); el.value = url; el.textContent = url; return el }))
        select.value = preferred || urls[0] || ''
      }
      select.hidden = addressLabel.hidden = !urls.length
      phoneDownload.disabled = !packageReady || !urls.length
      browser.disabled = !urls.length
      quickPair.disabled = pair.disabled = !urls.length || !running() || (!state?.deviceKeys?.enabled && !state?.token && !options.readCredential)
      network.textContent = t(urls.length ? 'network' : /^(127\.|localhost$|\[?::1\]?$)/i.test(state?.host || '') && running() ? 'localOnly' : disabled.length ? 'noneEnabled' : 'noHost')
      if (shownCode) showCode(shownCode)
    }
    select.addEventListener('change', () => {
      preferred = select.value
      if (shownCode === 'download' || shownCode === 'browser') showCode(shownCode)
    })
    async function checkPackage() {
      if (checking) return
      checking = true; retry.disabled = true; download.hidden = true; packageReady = false
      packageInfo.textContent = t('checking'); update(state)
      try {
        const [head, metadata] = await Promise.all([
          fetch(options.base + 'dsh-remote.apk', { method: 'HEAD', cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(10000) }),
          fetch(options.base + 'update.json?local=setup', { cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(10000) }).then(r => r.ok ? r.json() : null).catch(() => null)
        ])
        const size = Number(head.headers.get('content-length'))
        if (!head.ok || !(size > 0) || !/android.package-archive|octet-stream/i.test(head.headers.get('content-type') || '')) throw Error('APK unavailable')
        packageVersion = typeof metadata?.version === 'string' ? metadata.version.slice(0, 60) : ''
        packageSize = size
        packageReady = true; download.hidden = false
      } catch { packageInfo.textContent = t('missing') }
      finally { checking = false; retry.disabled = false; update(state) }
    }
    void checkPackage()
    download.addEventListener('click', () => { downloadRequested = true })
    function conceal() {
      pairSecret = ''; pairRequest++
      shownCode = ''; codeSignature = ''
      fallback.hidden = true
      pair.textContent = t(state?.deviceKeys?.enabled ? 'key' : 'pair')
      for (const box of [downloadQr,pairQr,browserQr]) { box.hidden=true; box.replaceChildren() }
    }
    details.addEventListener('toggle',()=>{if(!details.open)conceal()})
    return { update, conceal, show(step=1) {
      chooseStep(typeof step === 'number'?step:1)
      details.open = true
      if (currentStep === 2) pair.focus?.({ preventScroll: true })
      details.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
    } }
  }
  window.DshSetup = { mount, pairingUrl, pairingBases, validManualHost, normalizedHostIPs, manualHostIPs, saveManualHostIPs,
    enabledHostIPs, saveEnabledHostIPs }
})()
