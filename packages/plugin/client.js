/* dsh-remote 插件 client half
 * 手机连接注册到 DSH 设置；更多菜单和首次提示复用同一个组件。
 * 产物入库, 无构建步骤; 参考 @openbiliclaw/dsh-plugin 的官方 slot 注册模式。
 */
window.__ModuleLoader__.load({
  id: 'dsh-remote-plugin',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })
    var React = require('react')
    // DSH 0.1.2-alpha.1 将 defineStore 从已删除的 client-runtime 迁入
    // client-store 平台种子；0.1.1-rc.2 及更早版本仍只提供旧模块。
    var storeRuntime
    try {
      storeRuntime = require('@deepseek-ai/dsh-client-store')
    } catch (_) {
      storeRuntime = require('@deepseek-ai/dsh-client-runtime/client')
    }

    // Each image gets its own SVG document. Gradient IDs stay local even
    // when the host mounts several entries or supplies an older React.
    function PluginIcon() {
      return React.createElement('img', {
        src: '/remote/plugin-icon.svg', alt: '', 'aria-hidden': true, draggable: false,
        width: 16, height: 16, style: { width: 16, height: 16, flexShrink: 0, display: 'block' },
      })
    }

    var SEEN_KEY = 'dshRemoteConnectionEntrySeenV1'
    var ENTRY_HASH = '#dsh-remote-connect'
    var MenuItemButton
    try { MenuItemButton = require('@deepseek-ai/dsh-client-ui-primitives').MenuItemButton } catch (_) {}
    function seen() { try { return localStorage.getItem(SEEN_KEY) === '1' } catch (_) { return false } }
    function remember() { try { localStorage.setItem(SEEN_KEY, '1') } catch (_) {} }

    const h = React.createElement
    const css = `
      .dsr-phone { --edge:var(--dsw-alias-border-l3,#80889940);--dim:var(--dsw-alias-label-secondary,#77808f);
        --blue:var(--dsw-alias-state-business-primary,#3169df);--soft:var(--dsw-alias-interactive-bg-hover,#8192ac12);
        --ok:light-dark(#0c7653,#66d9ae);--warn:light-dark(#9a5204,#ffc16f);--red:light-dark(#b0323d,#ff959b);
        font:inherit;font-size:14px;line-height:1.5;overflow-wrap:anywhere;font-variant-numeric:tabular-nums;
        color:var(--dsw-alias-label-primary,inherit);-webkit-app-region:no-drag;container-type:inline-size;padding:0 0 8px}
      .dsr-phone :is(.owner-review,.owner-setup) {--dim:var(--dsw-alias-label-secondary,light-dark(#546277,#b4bfd0))}
      .dsr-phone .owner-code {font:650 clamp(22px,7cqi,32px)/1.25 ui-monospace,Consolas,monospace;letter-spacing:.18em;
        user-select:all;text-align:center;padding:10px 16px 10px calc(16px + .18em);border-radius:10px;
        background:color-mix(in srgb,var(--blue) 9%,transparent);color:var(--dsw-alias-label-primary,inherit)}
      .dsr-phone .owner-setup {display:grid;gap:12px}
      .dsr-phone .owner-setup .row {align-items:flex-start;padding-block:15px}
      .dsr-phone .owner-setup .fill small,.dsr-phone .owner-review small {font-size:13px;line-height:1.6}
      .dsr-phone .owner-setup .primary,.dsr-phone .owner-review button {min-height:40px}
      .dsr-phone .owner-setup .primary {justify-self:start;min-width:152px}
      .dsr-phone .owner-review {display:flex;flex-direction:column;align-items:center;gap:12px;padding-block:8px}
      .dsr-phone .owner-review>b {font-size:18px;text-align:center}
      .dsr-phone .owner-review .note {width:100%;gap:6px}
      .dsr-phone .owner-review>.line {justify-content:flex-end;width:100%}
      .dsr-phone .owner-review summary {min-height:36px;line-height:36px}
      @container(max-width:380px){.dsr-phone .owner-setup .primary {justify-self:stretch}}
      .eg,.doctor-overlay {--dsr-line:var(--dsw-alias-border-secondary,#8885);--dsr-panel:Canvas;--dsr-panel-2:var(--dsw-alias-interactive-bg-hover,#8192ac12);--dsr-text:CanvasText;--dsr-muted:var(--dsw-alias-label-secondary,GrayText);--dsr-accent:var(--dsw-alias-state-business-primary,#3169df);--dsr-bg:Canvas;--dsr-danger:light-dark(#b0323d,#ff959b);-webkit-app-region:no-drag}
      .eg :is(button,select,input,textarea),.doctor-overlay :is(button,select,input,textarea) {font:inherit}
      .dsr-phone .plan-host {padding:10px var(--pad)}
      .dsr-phone .plan-host+.plan-host {border-block-start:1px solid var(--edge)}
      .dsr-phone .plan-host .note {margin-top:8px}
      .dsr-phone .plan-purchase>summary {color:var(--blue);cursor:pointer;line-height:36px}
      .dsr-phone .plan-host button.plan-switch {position:relative;flex:none;width:48px;height:40px;border:0;padding:0}
      .dsr-phone .plan-switch::before {content:'';width:42px;height:24px;border-radius:99px;background:color-mix(in srgb,currentColor 34%,transparent)}
      .dsr-phone .plan-switch::after {content:'';position:absolute;inset-inline-start:6px;width:18px;height:18px;border-radius:50%;background:white;box-shadow:0 1px 3px #0003}
      .dsr-phone .plan-switch[aria-checked=true]::before {background:var(--blue)}
      .dsr-phone .plan-switch[aria-checked=true]::after {inset-inline-start:24px}
      @media(prefers-reduced-motion:no-preference){.dsr-phone .plan-switch::after {transition:inset-inline-start .18s}}
      .dsr-phone .box.relay-plan {padding:var(--pad);gap:10px}
      .dsr-phone .relay-plan .plan-use {padding:12px 14px;background:var(--soft);border-radius:10px;font-variant-numeric:tabular-nums}
      .dsr-phone .relay-plan .plan-use strong {font-size:20px;letter-spacing:-.02em}
      .dsr-phone .relay-plan .plan-term {border-block-start:1px solid var(--edge);padding-top:11px}
      .dsr-phone .plan-term button:last-child {margin-inline-start:auto}
      .dsr-phone a {color:var(--blue);text-decoration:underline}
      .dsr-phone * {box-sizing:border-box}
      .dsr-phone :is(button,input,select,textarea) {font:inherit;color:inherit;background:transparent;letter-spacing:normal}
      .dsr-phone :is(input,select,textarea) {padding:9px 11px;border-radius:9px;border:1px solid var(--edge);width:100%;min-width:0;user-select:text}
      .dsr-phone select option {background:Canvas;color:CanvasText}
      .dsr-phone .choice select {width:auto;max-width:64%;font-size:13px}
      .dsr-phone :is(input[type=checkbox],input[type=radio]) {padding:0;width:16px;height:16px;flex:none;accent-color:var(--blue);cursor:pointer}
      .dsr-phone label {display:flex;flex-direction:column;gap:6px}
      .dsr-phone b {font-weight:550}
      .dsr-phone button {display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:34px;padding:6px 12px;
        border-radius:9px;cursor:pointer;border:1px solid var(--edge);font-size:13px;font-weight:500;transition:background-color .12s}
      .dsr-phone button:enabled:hover,.dsr-phone label.row:hover,.dsr-phone .row:has(input:focus-visible) {background:var(--soft)}
      .dsr-phone button:disabled {opacity:.5;cursor:default}
      .dsr-phone :is(button,input,textarea,select):focus-visible {outline:2px solid var(--blue);outline-offset:1px}
      .dsr-phone .primary,.dsr-phone .primary:enabled:hover {background:var(--blue);color:light-dark(white,#112443);border-color:transparent}
      .dsr-phone .primary:enabled:hover {filter:brightness(.94)}
      .dsr-phone .quiet {border-color:transparent;padding-inline:6px;color:var(--dim)}
      .dsr-phone .only {padding:0;width:34px;flex:none}
      .dsr-phone .danger {color:var(--red)}
      .dsr-phone .line {display:flex;align-items:center;flex-direction:row;gap:10px;flex-wrap:wrap;min-width:0}
      .dsr-phone .fill {flex:1;min-width:0;text-align:start}
      .dsr-phone .top {margin-bottom:18px;gap:7px}
      .dsr-phone .title {font-size:19px;font-weight:600;line-height:1.35}
      .dsr-phone .group {margin-top:18px;display:grid;gap:7px;grid-template-columns:minmax(0,1fr)}
      .dsr-phone .stack {display:flex;flex-direction:column;gap:13px;min-width:0}
      .dsr-phone .stack>.group {margin-top:2px}
      .dsr-phone .group>small {font-size:13px;font-weight:500;padding:0 2px}
      .dsr-phone .box {--pad:15px;--gap:12px;--rule:var(--pad);border:1px solid var(--edge);border-radius:12px;
        overflow:hidden;padding:0;min-width:0}
      .dsr-phone .box:has(>.nav) {--rule:calc(var(--pad) + var(--gap) + 18px)}
      .dsr-phone .box:has(>.device) {--rule:calc(var(--pad) + var(--gap) + 36px)}
      .dsr-phone .row {position:relative;display:flex;align-items:center;flex-direction:row;justify-content:flex-start;
        gap:var(--gap);text-align:start;min-height:48px;min-width:0;width:100%;padding:11px var(--pad);margin:0;
        border:0;border-radius:0;font-size:14px;font-weight:400}
      .dsr-phone .row:focus-visible {outline-offset:-2px}
      .dsr-phone .row+.row:before {content:"";position:absolute;top:0;left:var(--rule);right:0;height:1px;background:var(--edge)}
      .dsr-phone .row>svg:last-child {color:var(--dim);opacity:.72}
      .dsr-phone .row.nav>svg:first-child {color:var(--dim)}
      .dsr-phone .box label.row {cursor:pointer}
      .dsr-phone small {font-size:12px;font-weight:400;color:var(--dim);display:block;line-height:1.5}
      .dsr-phone .row>small {max-width:50%;text-align:end;font-size:13px}
      .dsr-phone .row .fill small {margin-top:2px}
      .dsr-phone .lan-check {gap:7px;min-width:0;overflow-wrap:anywhere}
      .dsr-phone .lan-check .line {gap:6px 12px;justify-content:space-between}
      .dsr-phone .lan-check .address {font-variant-numeric:tabular-nums;user-select:text}
      .dsr-phone .lan-check .note {padding:10px 12px}
      .dsr-phone svg {flex-shrink:0}
      .dsr-phone .mark {display:grid;place-items:center;flex:none;width:36px;height:36px;color:var(--blue);
        background:color-mix(in srgb,currentColor 11%,transparent);border-radius:10px}
      .dsr-phone .mark.desktopWeb {color:light-dark(#7654be,#b49bf4)}
      .dsr-phone .mark.mobileWeb {color:light-dark(#00787e,#69d2d7)}
      .dsr-phone .device {min-height:65px}
      .dsr-phone .status {display:inline-flex;gap:6px;align-items:center;font-size:12px;color:var(--dim);text-align:end;max-width:100%}
      .dsr-phone .row>.status {max-width:58%}
      .dsr-phone .status:before {content:"";border-radius:50%;width:6px;height:6px;background:currentColor;flex-shrink:0}
      .dsr-phone .online {color:var(--ok)}
      .dsr-phone .attention {color:var(--warn)}
      .dsr-phone .note,.dsr-phone .hero {padding:14px 16px;border-radius:12px;background:color-mix(in srgb,currentColor 4%,transparent)}
      .dsr-phone .alert {color:var(--warn);background:color-mix(in srgb,#ffac3a 12%,transparent)}
      .dsr-phone .alert small {color:inherit}
      .dsr-phone .note + .group {margin-top:14px}
      .dsr-phone .note + .note,.dsr-phone .group + .alert {margin-top:10px}
      .dsr-phone .stack>.note {margin-top:0}
      .dsr-phone .hero {text-align:center;align-items:center;padding:24px 15px;background:color-mix(in srgb,var(--blue) 6%,transparent)}
      .dsr-phone .hero .line {justify-content:center}
      .dsr-phone .hero b {font-size:16px}
      .dsr-phone .code {display:block;max-width:100%;width:264px;aspect-ratio:1;background:white;border-radius:10px;margin:auto}
      .dsr-phone .hero svg.code {width:clamp(264px,40vh,348px)}
      .dsr-phone .msg {white-space:pre-wrap;user-select:text}
      .dsr-phone .mine {margin-left:24px;background:color-mix(in srgb,var(--blue) 10%,transparent)}
      .dsr-phone .footer {margin-top:12px;justify-content:space-between;gap:4px}
      .dsr-phone .footer button {font-size:12px;font-weight:400}
      .dsr-phone .problem {margin:8px 0 14px}
      .dsr-phone .tools {display:flex;flex-wrap:wrap;gap:8px}
      .dsr-phone .tools>.fill {min-width:min(174px,100%)}
      .dsr-phone .value {font-family:ui-monospace,Consolas,monospace;user-select:all;overflow-wrap:anywhere}
      .dsr-phone .bar {height:5px;background:var(--edge);overflow:hidden;border-radius:4px;margin:5px 0}
      .dsr-phone .bar>div {height:100%;background:var(--blue);border-radius:inherit}
      .dsr-phone summary {cursor:pointer}
      .dsr-phone details[open] summary {margin-bottom:10px}
      @container(max-width:410px){
        .dsr-phone .top .title{font-size:17px}.dsr-phone .top{gap:4px}.dsr-phone .top .primary{padding-inline:9px}
        .dsr-phone .box{--pad:11px;--gap:9px}.dsr-phone .row{font-size:13px}
        .dsr-phone .row>small{font-size:12px;max-width:44%}.dsr-phone .alert .fill{flex-basis:100%}
        .dsr-phone .nav .extra{display:none}.dsr-phone .note{padding:12px}
      }
      @container(max-width:315px){.dsr-phone .device .status{font-size:0;gap:0}.dsr-phone .top .primary svg{display:none}
        .dsr-phone .row.nav>svg:first-child{display:none}.dsr-phone .box:has(>.nav){--rule:var(--pad)}}
    `
    const shapes = {
      more: 'M3 7h3m5 0h10M3 17h10m5 0h3M11 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0M18 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0',
      key: 'M14 13a5.5 5.5 0 1 0-3-3L3 18v3h4v-3h3v-2zM16 7h.1',
      lock: 'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 4v3',
      stats: 'M4 20V5M4 20h17M9 15v-4m5 4V4m5 11V8',
      doctor: 'M2 12h5l3-8 4 16 3-8h5',
      port: 'M4 4h16v10h-4v4H8v-4H4zM8 7v3m4-3v3m4-3v3m-4 8v3',
      radar: 'M6 19a9 9 0 1 1 12 0M9 16a5 5 0 1 1 6 0M12 12v9m-2 0h4',
      download: 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
      copy: 'M8 8h12v13H8zM16 5V3H4v13h1',
      check: 'm4 12 5 5L20 6',
      gateway: 'M3 4h18v6H3zM3 14h18v6H3zM6 7h.01M6 17h.01M16 7h2M16 17h2',
      desktopWeb: 'M3 4h18v13H3zM3 8h18M6 6h.01M8 6h.01M12 17v3M8 21h8',
      mobileWeb: 'M6 2h12v20H6zM6 6h12M10 19h4M10 12h4M12 10v4',
      phone: 'M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2ZM11 18.5h2',
      wifi: 'M2 8a16 16 0 0 1 20 0M5 12a11 11 0 0 1 14 0M8.5 16a6 6 0 0 1 7 0M12 20h.01',
      cloud: 'M6.5 18.5a5 5 0 0 1-.6-9.95A6.7 6.7 0 0 1 18.6 10a4.3 4.3 0 0 1-.3 8.5Z',
      tunnel: 'M3 18h18M4 15a4 4 0 0 1 1-7 6 6 0 0 1 11 1 4 4 0 0 1 4 6M8 13h8m-3-3 3 3-3 3',
      message: 'M3 6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 3v-3.5a2 2 0 0 1-1-1.5ZM8 9h8m-8 4h5',
      qr: 'M3 3h7v7H3ZM14 3h7v7h-7ZM3 14h7v7H3ZM14 14v3h3v4m4 0v-3m-3-4h3m-7 7h.1',
      plus: 'M5 12h14M12 5v14', next: 'm9 5 7 7-7 7', back: 'm15 5-7 7 7 7',
      refresh: 'M21 11a9 9 0 0 0-15-6L3 8m0-5v5h5M3 13a9 9 0 0 0 15 6l3-3m0 5v-5h-5',
      close: 'M6 6l12 12M6 18 18 6',
    }
    function glyph(name, size = 17) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true }, h('path', { d: shapes[name] }))
    }
    function PhoneIcon() { return glyph('phone', 16) }
    function PhoneCode({ matrix }) {
      const commands = []
      matrix.forEach((line, y) => {
        for (let x = 0; x < line.length; x++) if (line[x] === '1') commands.push('M' + x + ' ' + y + 'h1v1h-1Z')
      })
      const n = matrix.length + 8
      return h('svg', { className: 'code', role: 'img', 'aria-label': '二维码', viewBox: '-4 -4 ' + n + ' ' + n, shapeRendering: 'crispEdges' },
        h('path', { fill: '#000', d: commands.join('') }))
    }

    const errors = {
      LAN_CHANGED: '网关、网络或防火墙已变化，或确认已超时。请重新检查后再操作。',
      USE_PRIMARY: '已有多台电脑，请从管理电脑重新加入。', BACKUP_REQUIRED: '设备发生变化，请重新备份本机并生成迁移请求。',
      REVIEW_REQUIRED: '请重新核对迁入账户后再确认。', INVALID_KIT: '备份内容或恢复密钥不匹配，请重新粘贴。',
      TREE_UNSUPPORTED: '当前网关不支持设备树，请在网关与版本中更新或重启。', INVALID_TREE: '无法核对设备树，请检查请求或回执并重试。',
      TREE_DAMAGED: '本机设备树无法读取，已停止写入，请保留原文件。', INVALID_WALLET: '原办理凭证格式不正确。',
      INVALID_NAME: '请使用 1 至 26 个有效字符。', PAIR_ROLE_CHANGED: '控制设备已变化，请重新核对权限后确认。',
      ROLE_CHANGED: '权限已变更，请同步设备并重新核对。', ROLE_CONFLICT: '多台电脑修改了权限，请同步设备并确认最终权限。',
      HOST_CHANGED: '当前电脑已变化，请同步设备并重新核对。', INVALID_ROLE: '控制设备或权限已变化，请同步设备后重试。',
      ACCOUNT_MISMATCH: '设备树不属于此账户，已停止合并。', EXPIRED: '加入请求已过期，请在新电脑重新生成。', ALREADY_LINKED: '这台电脑已加入设备树，请同步设备。',
      LEGACY_CHECKOUT: '旧版订单请先取消自动分配，再用原凭证核单并重新分配，不要重复付款。',
      TREE_FULL: '设备树已满。', TREE_HOST_LIMIT: '这份资格已满，请在「主机分配」释放名额或增购资格。', TREE_MISMATCH: '资格已绑定其他设备树。',
      LINK_TREE_FIRST: '请先在原电脑绑定中转资格。', TERM_LIMIT: '每份资格最多 3 期，含在用和排队期数。', PURCHASE_PENDING: '上次办理尚未结束，请先核单。',
      QUOTE_CHANGED: '价格、名额或可用期数有变，请刷新权益后重新确认。', TARGET_OFFLINE_ONLY: '请在目标电脑启用云同步。', OLD_PLAN: '原套餐请从原申请续费。',
      CLOUD_UNAVAILABLE: '暂时无法核单，请稍后刷新，不要重复付款。', ORDER_REVIEW: '请核对付款账号、订单号和专属留言。',
      SERVER_UPDATE_REQUIRED: '中转服务暂不支持自动绑定。', SALES_CLOSED: '已停止新购买和激活。', INSUFFICIENT_TERMS: '可分配期数不足，请刷新权益。',
      MODULE_UNAVAILABLE: '无法加载随插件安装的管理组件，请重新打开设置或检查插件版本。',
      HOST_APPLICATION_UNAVAILABLE: '这台主机没有可关联的自助申请。试用或人工开通的资格可在消息与反馈中联系运营。',
      HOST_PROOF_INVALID: '主机绑定已变化，请核对当前中转服务。', HOST_BILLING_UNAVAILABLE: '暂时无法通过主机办理，请检查网关版本和网络，或恢复原申请。',
      HOST_SESSION_EXPIRED: '本次续费授权已过期，请重新通过主机进入。已生成的订单仍可找回。',
      PRIVATE_ORDER_PENDING: '原申请中已有办理中的订单，请从原申请继续，切勿重复付款。',
      STOP_FAILED: '网关未能安全停止，请刷新状态后重试。', GATEWAY_BUSY: '网关正在切换状态，请稍候。',
      STARTUP_FAILED: '无法更改登录自启，请在网关与版本中刷新状态。', CHECK_FAILED: '更新检查暂不可用，请确认网关版本与运行状态。',
      PORT_LOCKED: '当前端口由环境变量或外部网关指定。', PORT_CHANGED: '当前端口已变化，请重新确认。',
      INVALID_PORT: '端口必须为 1 至 65535 之间的整数。', PORT_FAILED: '无法更改端口，请检查原网关状态和写入权限。',
      SAVE_ADDRESS_FAILED: '地址已变动或网关无法保存选择，请刷新后重试。',
      INVALID_HOST: '请输入有效的非回环 IPv4 地址或主机名，不含协议和端口。', STATS_FAILED: '暂无可用的用量统计。',
      KEY_UPDATE_FAILED: '密钥操作未完成，请刷新后检查当前权限。', LAN_FAILED: '无法更新限时配对，请核对独立密钥模式及当前网络。',
      INVALID_FILE: '请选择有效的云中转激活文件。', FILE_EXPIRED: '激活文件已过期，请重新领取。',
      CONFIRM_REQUIRED: '请先确认本次操作。', DEVICE_NOT_FOUND: '设备连接已变化，请返回设备列表重新选择。',
      INVALID_KEY: '请填写完整的个人中转密钥。', RELAY_FAILED: '操作未完成，请核对中转密钥、绑定状态和网络。',
      FEEDBACK_FAILED: '反馈未能发送，内容已保留。可以复制后通过 QQ 群联系。', FEEDBACK_UNCERTAIN: '暂时无法确认是否收到反馈。内容已保留，请勿重复提交。',
      INVALID_FEEDBACK: '请填写反馈正文，并检查内容长度。',
      OWNER_REQUIRED: '当前宿主未提供身份验证，请检查 DSH 版本。', FORBIDDEN: '请在这台电脑的 DSH 中操作。',
      GATEWAY_UNAVAILABLE: '网关没有响应，请检查运行状态。', START_FAILED: '启动失败，请在高级设置中检查网关端口。',
      MODE_CHANGED: '密钥模式已变化，请刷新后重新配对。', NO_ADDRESS: '没有可用地址，请检查网络和已启用地址。',
      LOCAL_ONLY: '网关只监听本机，请检查网关的监听地址。', KEY_EXPIRED: '密钥已过期，请新建设备密钥后重新配对。', KEY_REQUIRED: '设备密钥已失效，请刷新后重新选择。',
      CREATE_FAILED: '无法创建设备密钥，请检查设备数量和写入权限。', QR_CAPACITY: '地址数量超过二维码容量，请减少启用的地址。',
      STORAGE_ERROR: '查询凭证无法安全读写，请检查主机目录权限，暂勿付款。', SERVICE_OFFLINE: '中转服务暂时无法访问，请稍后再试。',
      CLOSED: '目前暂停受理新申请。', INVALID_CODE: '请粘贴完整的查询凭证。', APPLICATION_UNAUTHORIZED: '查询凭证无效，请核对后重试。',
      ORDER_CHANGED: '订单、价格或可选套餐有变化，请返回云中转重新核对。', INVALID_PACK_SELECTION: '请核对服务期。',
      PACK_LIMIT_EXCEEDED: '请核对服务期。', PACK_STOCK_EXHAUSTED: '请核对服务期。',
      PACK_SALES_CLOSED: '请核对服务期。', PACK_WINDOW_CLOSED: '已过本期加购时间。', PREPAID_TERM_LIMIT: '预付服务月已达上限。',
      SPONSOR_ORDER_PENDING: '已有办理中的订单，请从原申请查看。', APPLICATION_EXPIRED: '订单已过期，请勿付款，刷新后查看进度。',
      APPLICATION_NOT_EDITABLE: '订单状态已变化，请刷新查看。', RENEWAL_PAYMENT_OUTSIDE_WINDOW: '续费付款时间已过，请勿付款。',
      EMAIL_ALREADY_ACTIVE: '该邮箱已有服务，请恢复原申请办理续费。', PILOT_FULL: '当前开通名额已满。',
      APPLICATION_CHANGED: '申请进度已变化，请刷新后核对当前申请。', SERVICE_BUSY: '正在同步申请，请稍后再试。',
      CONTACT_REQUIRED: '请先保存本单的联系邮箱。已付款请直接上传截图提交。',
      INVALID_EMAIL: '请填写有效的联系邮箱。', INVALID_SCREENSHOT: '请选择 2 MB 以内的 PNG、JPEG 或 WebP 付款截图。',
      RENEWAL_UNAVAILABLE: '当前还不能续费，请稍后刷新。', INVALID_AMOUNT: '请核对实际付款金额。', EMAIL_CONFLICT: '该邮箱已有申请，请恢复原申请。',
      ACTIVATION_FAILED: '主机绑定失败，请核对网关在线状态和现有绑定。', TRY_LATER: '操作较频繁，请稍后重试。',
      ADDRESS: '请输入不带路径、端口和参数的 HTTPS 域名，本机端口范围 1024 至 65535。',
      POLICY: '主机策略已禁用加密，请检查 DSH_REMOTE_RELAY_E2EE。', DEVICE_LIMIT: '无法创建配对，请检查设备数量和密钥目录。',
      REVOKE_FAILED: '撤销失败，入口已关闭。请检查密钥目录权限。',
      QUICK_UNAVAILABLE: '隧道不可用。请检查本机网关版本和监听地址，更新后重启网关再试。',
      TIMEOUT: '请求超时，请先刷新确认结果。', CLIPBOARD: '无法写入剪贴板，请检查权限。',
    }
    const appPhase = { draft: '申请未提交', submitted: '等待审核', approved: '审核通过', rejected: '未通过', revoked: '已撤销', expired: '已到期' }
    const relayPhase = { online: '在线', connected: '在线', expired: '已到期', disabled: '已暂停', 'quota-exceeded': '旧版中转暂不可用',
      reconnecting: '重连中', 'authorization-inactive': '授权已失效',
      'quota-unavailable': '暂时无法获取流量', connecting: '连接中', offline: '离线', error: '连接异常', disconnected: '已断开' }
    const when = n => n ? new Date(n).toLocaleString('zh-CN', { hour12: false }) : '暂无记录'
    const deviceType = { app: 'App', mobileWeb: '手机 Web', desktopWeb: '电脑 Web' }
    const authLabel = { tree: '个人设备授权', device: '独立设备密钥', shared: '共享令牌', quick: '临时连接', anonymous: '未认证' }
    const qq = '1106138825'
    const releases = 'https://github.com/Blank-not-black/dsh-Remote/releases/latest'
    const div = (className, ...children) => h('div', { className }, ...children)
    const sub = text => h('small', null, text)
    const section = (title, ...children) => div('group', sub(title), div('box', ...children))
    const field = (label, attrs) => h('label', null, label, h('input', attrs))
    const storageKey = 'dshAdminExcludedHostIPsV2'
    const manualKey = 'dshAdminManualHostIPsV1'
    const status = (text, tone) => h('span', { className: 'status ' + (tone || '') }, text)
    const detail = (key, value) => div('row', div('fill', key), sub(value))
    const orderIPs = ips => Array.from(new Set(ips.map(ip => ip.toLowerCase()))).sort((a, b) => Number(a.startsWith('169.254.')) - Number(b.startsWith('169.254.')))
    const localIP = ip => /^(127\.|::1$|::ffff:127\.)/.test(ip)
    function validHost(host) {
      if (typeof host !== 'string' || !host || host.length > 253 || /(^|\.)localhost$|^(0|127)\./i.test(host)) return false
      if (host.split('.').some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) return false
      try { return new URL('http://' + host).hostname === host.toLowerCase() } catch { return false }
    }
    function hostIPScope(data, manual = false) {
      const key = manual ? data.hostname : data.hostname + '|' + data.host
      return data.instance && data.instance !== 'default' ? key + '|' + data.instance : key
    }
    function getManual(data) {
      try {
        const value = JSON.parse(localStorage.getItem(manualKey) || '{}')[hostIPScope(data, true)]
        if (Array.isArray(value)) return value.filter(validHost).map(ip => ip.toLowerCase()).slice(0, 32)
      } catch {}
      return []
    }
    function savedExclusions(data) {
      const scope = hostIPScope(data)
      try {
        const prefs = JSON.parse(localStorage.getItem(storageKey) || '{}')
        const value = prefs[scope]
        if (Array.isArray(value)) return value.filter(ip => typeof ip === 'string')
        const v1 = JSON.parse(localStorage.getItem('dshAdminEnabledHostIPsV1') || '{}')[scope]
        if (Array.isArray(v1) && data.ips.length) {
          const disabled = v1.every(ip => data.ips.includes(ip)) ? data.ips.filter(ip => !v1.includes(ip)) : []
          prefs[scope] = disabled
          try { localStorage.setItem(storageKey, JSON.stringify(prefs)) } catch {}
          return disabled
        }
      } catch {}
      return []
    }
    function getExclusions(data) {
      const disabled = new Set(savedExclusions(data).map(ip => ip.toLowerCase()))
      for (const o of data.lanOptions || []) {
        if (o.custom) disabled.delete(o.ip)
        if (!o.enabled && (o.custom || !data.manual?.includes(o.ip))) disabled.add(o.ip)
      }
      return [...disabled]
    }
    const networkKind = { configured: '指定地址', wifi: '无线网络', other: '本机网卡', overlay: '虚拟组网',
      proxy: '代理隧道', isolated: '虚拟机或容器内部网络', linkLocal: '链路本地地址', hotspot: '热点或 Wi-Fi 直连', vpn: 'VPN 专用网络' }
    async function callSettings(action, payload, controller) {
      const timer = setTimeout(() => controller.abort(), action === 'summary' ? 9000 :
        ['lanAllow', 'lanInspect'].includes(action) ? 390000 : 45000)
      try {
        const response = await fetch('/remote/admin/api/phone-settings', {
          method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: controller.signal,
          headers: { 'content-type': 'application/json', 'x-dsh-remote-client': 'settings' },
          body: JSON.stringify({ ...payload, action }),
        })
        const reply = await response.json()
        if (!response.ok || !reply.ok) throw Error(reply.code || 'REQUEST_FAILED')
        return reply
      } catch (e) {
        if (controller.signal.aborted) throw Error('TIMEOUT')
        throw e
      } finally { clearTimeout(timer) }
    }
    // Load only bundled, same-origin components, on demand. The host settings
    // section owns navigation and authentication, including in the More dialog.
    const components = new Map()
    function bundled(file) {
      if (components.has(file)) return components.get(file)
      const promise = new Promise((resolve, reject) => {
        const style = file.endsWith('.css')
        const el = document.createElement(style ? 'link' : 'script')
        if (style) { el.rel = 'stylesheet'; el.href = '/remote/' + file }
        else el.src = '/remote/' + file
        el.onload = () => resolve()
        el.onerror = () => { components.delete(file); el.remove(); reject(Error('MODULE_UNAVAILABLE')) }
        document.head.append(el)
      })
      components.set(file, promise)
      return promise
    }
    function ProfileSkins() {
      const [library, setLibrary] = React.useState(null)
      const [pending, setPending] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [notice, setNotice] = React.useState('')
      const job = React.useRef(null)
      async function run(task) {
        if (job.current) return
        const controller = new AbortController()
        job.current = controller
        setBusy(true); setNotice('')
        const request = async body => {
          const res = await fetch('/remote/admin/api/skin-packages', { method: 'POST', credentials: 'same-origin',
            cache: 'no-store', redirect: 'error', headers: { 'content-type': 'application/json', 'x-dsh-remote-client': 'settings' },
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]), body: JSON.stringify(body) })
          if (!res.ok) throw Error(res.status === 409 ? '皮肤库已变化，请刷新后重新确认。' : res.status === 413 ? '已超出皮肤库容量限制。' : '无法读写当前配置的皮肤库。')
          return res.json()
        }
        try { await task(request, controller.signal) }
        catch (e) { if (!controller.signal.aborted) setNotice(e.message === 'MODULE_UNAVAILABLE' ? errors.MODULE_UNAVAILABLE : e.message) }
        finally { if (job.current === controller) { setBusy(false); job.current = null } }
      }
      async function load(request, signal) {
        await bundled('skins/custom/pack.js')
        const list = await request({ action: 'list' })
        if (!signal.aborted) { setLibrary(list); setPending(null) }
      }
      React.useEffect(() => {
        run(load)
        return () => { job.current?.abort(); job.current = null }
      }, [])
      const button = (text, onClick, className = '') => h('button', { type: 'button', disabled: busy, onClick, className }, text)
      const download = (filename, content, type) => {
        const link = document.createElement('a')
        link.download = filename
        link.href = URL.createObjectURL(new Blob([content], { type }))
        link.click()
        setTimeout(() => URL.revokeObjectURL(link.href), 30000)
      }
      const inspect = e => {
        const file = e.target.files?.[0]
        e.target.value = ''
        if (!file) return
        setPending(null)
        run(async (_, signal) => {
          if (file.size > window.DshSkinPack.MAX_BYTES) throw Error('皮肤包最大 2 MiB。')
          const text = await file.text()
          if (signal.aborted) return
          let skin
          try { skin = window.DshSkinPack.parse(text) } catch { throw Error('文件未通过皮肤包格式检查。') }
          setPending({ action: 'install', id: 'custom:' + skin.id, name: skin.name, text })
        })
      }
      function save(action, id, text) {
        run(async (request, signal) => {
          await request({ action, id, text, revision: library.revision })
          await load(request, signal)
          if (!signal.aborted) setNotice('已保存，重新打开本机 Remote 网页后生效。')
        })
      }
      function design(zip) {
        run(async (_, signal) => {
          const response = await fetch('/remote/skins/custom/skill.json', { cache: 'no-store', redirect: 'error', signal })
          if (!response.ok) throw Error('无法读取皮肤设计说明。')
          const data = await response.json()
          if (zip && data.zip?.startsWith('UEsDB')) download('dsh-remote-skin.zip', Uint8Array.from(atob(data.zip), c => c.charCodeAt(0)), 'application/zip')
          else if (!zip && data.prompt) {
            await navigator.clipboard.writeText(data.prompt)
            setNotice('已复制设计说明，可粘贴到自己的 AI 对话中。')
          } else throw Error('无法读取皮肤设计说明。')
        })
      }
      return div('stack', sub('管理当前 DSH 配置中的 Remote 网页皮肤。手机有独立的本地皮肤库，可导出后在手机导入。'),
        div('line', button('刷新皮肤库', () => run(load)), button('复制 AI 设计说明', () => design(false)), button('导出设计技能', () => design(true))),
        !!notice && h('div', { role: 'status', className: 'note' }, notice),
        library && field('导入或更新皮肤', { type: 'file', accept: '.json,application/json', disabled: busy, onChange: inspect }),
        pending && div('note stack', h('b', null, pending.name),
          sub(pending.action === 'install' ? '导入并应用。同名 ID 更新会保留上一版。' : pending.action === 'remove' ? '删除此皮肤和保留的上一版。' : '恢复上一版皮肤。'),
          div('line', button('取消', () => setPending(null)), button('确认' + ({ install: '导入', remove: '删除', rollback: '回滚' })[pending.action],
            () => save(pending.action, pending.id, pending.text), pending.action === 'remove' ? 'danger' : 'primary'))),
        library && !library.rows.length && sub('尚未导入自定义皮肤。'),
        ...(library?.rows || []).map(row => {
          let skin
          try { skin = window.DshSkinPack.parse(row.current) } catch {}
          const { id } = row, active = id === library.active
          const name = skin?.name || id
          return h('div', { className: 'box stack owner-host', key: id },
            div('line', div('fill', h('b', null, name), skin && sub(' · v' + skin.revision)), active && status('已应用', 'online')),
            skin && div('line', ...Object.entries(skin.colors).slice(0, 8).map(([key, color]) =>
              h('span', { key, title: key, style: { background: color, width: 20, height: 20, borderRadius: 6, border: '1px solid var(--edge)' } }))),
            div('line', skin && button(active ? '取消应用' : '应用', () => save(active ? 'deselect' : 'select', id)),
              skin && button('导出', () => download(skin.id + '.dshskin.json', row.current, 'application/json')),
              row.previous && button('回滚', () => setPending({ action: 'rollback', id, name })),
              button('删除', () => setPending({ action: 'remove', id, name }), 'danger')))
        }))
    }
    function PhoneSettings(props) {
      const [state, update] = React.useState({ page: 'home', excluded: [], messages: [], form: {}, autoPair: !!props.autoPair })
      const current = React.useRef(state)
      const requests = React.useRef({})
      const visible = React.useRef(true)
      const root = React.useRef(null)
      const { data, page, busy, error, excluded, form, code, application, messages, original, info } = state
      const manual = state.manual || []
      const allIPs = orderIPs([...(data?.ips || []), ...manual])
      const addresses = allIPs.filter(ip => !excluded.includes(ip))
      const relay = data?.relay
      const tunnel = data?.cloudflare
      const quickPhase = { off: '固定域名或临时地址', starting: '正在建立隧道', downloading: '正在下载并校验工具',
        registered: '已注册 · 等待手机连接', reconnecting: '正在重连', failed: '启动失败或已断开' }
      const quickLabel = tunnel?.phase === 'registered' && tunnel.reached ? '手机已通过验证' : tunnel?.fixed && tunnel.phase === 'registered' ? '本机就绪 · 等待手机验证' : quickPhase[tunnel?.phase || 'off']
      const totalUnread = (application?.unread || 0) + (application?.inboxUnread || 0)
      function change(patch) {
        if (!visible.current) return
        current.current = { ...current.current, ...patch }
        update(current.current)
      }
      function fail(e) {
        const reason = errors[e.message] || '操作未完成，请刷新后重试或查看连接诊断。'
        change({ error: reason, info: '' })
      }
      function cancel(key) {
        const pending = requests.current[key]
        if (pending) { delete requests.current[key]; pending.abort() }
      }
      async function run(key, action, args, done) {
        if (requests.current[key] || (key !== 'submit' && requests.current.submit)) return
        if (key === 'submit') {
          cancel('cloud'); cancel('gateway'); cancel('panel'); cancel('redraw'); cancel('startup')
          change({ busy: true, error: '', info: '' })
        }
        const request = new AbortController()
        requests.current[key] = request
        try {
          const value = await callSettings(action, args, request)
          if (visible.current && requests.current[key] === request) done(value)
        } catch (e) {
          if (requests.current[key] === request) {
            if (key === 'gateway') change({ code: null, lan: null, data: { running: false, unknown: true } })
            if (key === 'redraw') change({ code: null })
            if (key === 'startup') change({ startup: { unavailable: true } })
            else if (key === 'cloud') change({ cloudError: errors[e.message] || '中转进度暂时无法更新。' })
            else fail(e)
          }
        } finally {
          if (requests.current[key] === request) {
            delete requests.current[key]
            if (key === 'submit') change({ busy: false })
          }
        }
      }
      function refreshCloud(force) {
        const now = current.current
        if (now.page === 'messages' && now.application?.id) {
          return run('cloud', 'sponsor/messages', { id: now.application.id, original: now.original }, result =>
            change({ messages: result.messages, cloudError: '' }))
        }
        if (now.application?.id || force) return run('cloud', 'sponsor/status', { bound: now.application?.bound }, result => {
          const next = result.application
          const changed = next?.id !== current.current.application?.id
          change({ application: next, cloudError: '', ...(changed ? { form: {}, messages: [], original: false } : {}),
            ...(changed || next?.status !== 'draft' ? { payment: '' } : {}) })
        })
      }
      function refresh(manual = false) {
        if (manual) change({ error: '', info: '' })
        const scanned = current.current.code
        return run('gateway', 'summary', { tracking: scanned?.tracking, session: scanned?.session }, value => {
          const prev = current.current
          const extra = value.running ? getManual(value) : []
          const ips = orderIPs([...(value.ips || []), ...extra])
          const disabled = value.running ? getExclusions({ ...value, ips, manual: extra }) : []
          const next = { data: value, excluded: disabled, manual: extra }
          const changedInstance = prev.data && value.instance !== prev.data.instance
          if (!value.running || !value.local || changedInstance || prev.data && (value.hostname !== prev.data.hostname || value.port !== prev.data.port || value.dedicated !== prev.data.dedicated)) {
            next.secret = null
            next.tree = null
            next.records = null
          }
          if (prev.page === 'doctor' && (!value.running || !value.local || changedInstance || prev.data?.port !== value.port ||
              prev.data?.host !== value.host || prev.data?.ips?.join() !== value.ips?.join() || prev.excluded.join() !== disabled.join())) {
            cancel('panel')
            Object.assign(next, { lanReport: null, lanTask: '', confirm: null })
          }
          if (prev.quickCode && (value.cloudflare?.url !== prev.quickCode.url ||
              (value.cloudflare?.reached && !prev.data?.cloudflare?.reached))) next.quickCode = null
          if (value.cloudflare?.phase === 'failed') next.awaitQuick = false
          if (!value.running || !value.dedicated) next.lan = null
          if (prev.code && prev.code === scanned) {
            const paired = !changedInstance && !scanned.pairId && !scanned.download && prev.page === 'pair' && scanned.session && value.devices?.find(d =>
              d.online && (d.justPaired || scanned.reserved && scanned.keyId && d.keyId === scanned.keyId))
            if (paired && !document.hidden && scanned.until > Date.now()) {
              cancel('redraw')
              change({ ...next, page: 'home', parent: null, form: {}, code: null, error: '',
                info: paired.name + ' 已连接' + (value.upstream === false ? '，正在等待 DSH 就绪。' :
                  scanned.relayUrl ? '。请在手机上确认外网访问。' : '，现在可以在手机上使用了。') })
              return
            }
            const enabled = ips.filter(ip => !disabled.includes(ip))
            const reset = !value.running || changedInstance || !enabled.length || prev.data?.port !== value.port || prev.data?.host !== value.host ||
              prev.data?.dedicated !== value.dedicated || prev.code.keyId && !prev.code.reserved && !value.keys.some(k => k.id === prev.code.keyId)
            const relayChanged = !prev.code.download && (prev.code.relayUrl || '') !==
              (value.relay?.enabled && value.relay.phase !== 'expired' ? value.relay.publicUrl || '' : '')
            if (reset || relayChanged || prev.code.ips.join() !== enabled.join() || prev.excluded.join() !== disabled.join()) {
              next.code = null
              next.info = '连接配置已变化，请重新显示二维码。'
              if (!reset && !prev.code.download && !prev.code.pairId && !document.hidden) {
                // Retain the original deadline and key. A network change must
                // never create a second credential or extend QR visibility.
                next.info = '地址有变化，正在更新配对码…'
                const tracking = prev.code.tracking
                const { session, reserved } = prev.code
                run('redraw', 'pair', { dedicated: value.dedicated, excluded: disabled, manual: extra,
                  keyId: prev.code.keyId, tracking, session, reserve: reserved }, result => {
                  if (!document.hidden && current.current.page === 'pair' && prev.code.until > Date.now())
                    change({ code: { ...result, tracking, session, until: prev.code.until }, info: '已按当前网络更新配对码。' })
                })
              }
            }
          }
          const bound = prev.application?.bound
          const detached = bound && (!value.relay?.configured || prev.data?.relay?.publicUrl !== value.relay.publicUrl)
          const appChanged = detached || !bound && value.application?.id !== prev.application?.id
          if (appChanged || !prev.application) {
            next.application = value.application
            if (appChanged && prev.data && ['relay', 'messages', 'restore'].includes(prev.page))
              Object.assign(next, { form: {}, messages: [], original: false, payment: '' })
          }
          change(next)
          if ((value.application?.id || bound) && (appChanged || manual)) refreshCloud(true)
          if (prev.page === 'gateway' && value.running && (manual || !prev.data?.running)) loadStartup()
          if (value.running && (manual || prev.page === 'lan')) loadPanel(prev.page)
        })
      }
      React.useEffect(() => {
        visible.current = true
        remember()
        props.actions.dismiss()
        const sync = () => {
          if (document.hidden) { cancel('redraw'); cancel('panel'); change({ secret: null, ...(current.current.page === 'owner' ? { form: {}, tree: null, amounts: {} } : {}), code: null, quickCode: null, awaitQuick: false, autoPair: false, payment: '', lan: null, confirm: null, activation: null }) }
          else refresh(true)
        }
        sync()
        const timer = setInterval(() => { if (!document.hidden) refresh() }, 12000)
        const poll = setInterval(() => { if (!document.hidden) refreshCloud() }, 45000)
        document.addEventListener('visibilitychange', sync)
        window.addEventListener('online', sync)
        return () => {
          visible.current = false
          clearInterval(timer); clearInterval(poll)
          Object.keys(requests.current).forEach(cancel)
          document.removeEventListener('visibilitychange', sync)
          window.removeEventListener('online', sync)
        }
      }, [])
      React.useEffect(() => {
        if (!state.payment) return
        const timer = setTimeout(() => {
          change({ payment: '', error: errors.APPLICATION_EXPIRED })
          refreshCloud()
        }, Math.max(0, state.paymentEnd - Date.now()))
        return () => clearTimeout(timer)
      }, [state.payment, state.paymentEnd])
      React.useEffect(() => {
        if (!code) return
        const timer = setTimeout(() => change({ code: null, info: '已自动隐藏二维码。' }), Math.max(0, code.until - Date.now()))
        const watch = !code.download && setInterval(() => {
          if (!document.hidden && current.current.code === code) {
            if (code.pairId) updatePersonalPair(code)
            else refresh()
          }
        }, code.pairId ? 1100 : 1800)
        return () => { clearTimeout(timer); if (watch) clearInterval(watch) }
      }, [code])
      React.useEffect(() => {
        if (!state.lan?.expiresAt) return
        const timer = setTimeout(() => change({ lan: { enabled: false } }), Math.max(0, state.lan.expiresAt - Date.now()))
        return () => clearTimeout(timer)
      }, [state.lan?.expiresAt])
      React.useEffect(() => {
        if (page !== 'quick' || !tunnel || ['off', 'failed'].includes(tunnel.phase)) return
        const timer = setInterval(() => { if (!document.hidden) refresh() }, 2000)
        return () => clearInterval(timer)
      }, [page, tunnel?.phase])
      React.useEffect(() => {
        if (page === 'quick' && state.awaitQuick && tunnel?.phase === 'registered' && !busy && !document.hidden) showQuickCode()
      }, [page, state.awaitQuick, tunnel?.phase, busy])
      React.useEffect(() => {
        if (!state.quickCode) return
        const timer = setTimeout(() => change({ quickCode: null }), 120000)
        return () => clearTimeout(timer)
      }, [state.quickCode])
      React.useEffect(() => {
        if (page !== 'home' && data?.running) loadPanel(page)
        root.current?.querySelector('.top')?.scrollIntoView({ block: 'nearest' })
      }, [page])
      React.useEffect(() => {
        if (!state.secret) return
        const timer = setTimeout(() => change({ secret: null }), Math.max(0, state.secret.until - Date.now()))
        return () => clearTimeout(timer)
      }, [state.secret])
      React.useEffect(() => {
        if (!['owner','relay'].includes(page) || !data?.local || !data.running) return
        const timer = setInterval(() => {
          if (['owner','relay'].includes(current.current.page) && current.current.data?.local && !document.hidden && !current.current.busy && !current.current.confirm)
            treeRequest(current.current.tree?.billing?.waiting || current.current.tree?.billing?.applications?.length ? 'refresh' : 'sync')
        }, state.tree?.billing?.waiting || state.tree?.billing?.applications?.length ? 15000 : 30000)
        return () => clearInterval(timer)
      }, [page, data?.local, data?.running, state.secret, !!state.tree?.billing?.waiting, !!state.tree?.billing?.applications?.length])
      function loadPanel(target) {
        if (target === 'doctor') return checkLan()
        if (['owner','relay'].includes(target) && current.current.data?.local) return treeRequest('sync')
        const action = { encrypted: 'relayDevices', usage: 'usage', lan: 'lan', records: 'accessLog' }[target]
        if (!action) return
        run('panel', action, {}, value => {
          if (target !== current.current.page) return
          if (target === 'lan') {
            if (document.hidden) return
            const prev = current.current.lan
            if (prev?.expiresAt === value.expiresAt && value.enabled) value.passcode = prev.passcode
          }
          change({ [target]: value })
        })
      }
      function go(target, patch = {}) {
        cancel('cloud'); cancel('redraw'); cancel('startup'); cancel('panel')
        if (application?.bound && !['plans', 'relay'].includes(target)) patch.application = data.application
        change({ page: target, records: null, editing: null, secret: null, tree: null, amounts: {}, adding: false, autoPair: false, error: '', info: '', cloudError: '', code: null, quickCode: null, awaitQuick: false, payment: '', messages: [], original: false,
          form: {}, confirm: null, activation: null, startup: null, encrypted: null, usage: null, lan: null, lanTask: '', lanReport: null, parent: null, ...patch })
        if (target === 'gateway' && data.running) loadStartup()
        if (target === 'messages' && application?.id) refreshCloud()
        if (target === 'relay') {
          if (application?.id) refreshCloud()
          else if (!data.local && !data.relay?.configured) run('cloud', 'sponsor/config', {}, value => change({ config: value, cloudError: '' }))
        }
      }
      function mutate(action, payload, done) {
        return run('submit', action, payload, done).then(() => { if (visible.current) refresh() })
      }
      function sponsor(action, args = {}, done) {
        return mutate('sponsor/' + action, { id: application?.id, bound: application?.bound, original, ...args }, result => {
          if (Object.hasOwn(result, 'application')) change({ application: result.application, cloudError: '', payment: '', form: {} })
          if (done) done(result)
        })
      }
      function toggle(ip, restore = false) {
        const options = data.lanOptions || []
        const affected = options.filter(o => !ip || o.ip === ip)
        if (ip && !excluded.includes(ip) && addresses.length === 1) return change({ error: '请至少保留一个连接地址。' })
        const selected = ip ? excluded.includes(ip) : true
        const save = lanOptions => {
          const next = { ...data, lanOptions }
          try {
            // Only persist local exceptions here. Gateway defaults may change with the network.
            const prefs = JSON.parse(localStorage.getItem(storageKey) || '{}')
            const disabled = new Set(savedExclusions(data))
            for (const addr of allIPs) {
              if (ip && ip !== addr || restore && !affected.some(o => o.ip === addr)) continue
              if (selected || affected.length) disabled.delete(addr)
              else disabled.add(addr)
            }
            prefs[hostIPScope(data)] = [...disabled]
            localStorage.setItem(storageKey, JSON.stringify(prefs))
            change({ data: next, excluded: getExclusions({ ...next, manual }), code: null, error: '' })
          } catch { change({ error: '无法保存地址选择，请检查本机存储。' }) }
        }
        if (!affected.length) return save(data.lanOptions)
        const changes = affected.map(o => ({ ip: o.ip, enabled: restore ? null : selected }))
        mutate('lanChoices', { host: data.host, instance: data.instance, changes }, value => save(value.lanOptions))
      }
      function editHost(value, remove = false) {
        const host = (value || '').trim().toLowerCase()
        if (!validHost(host)) return fail(Error('INVALID_HOST'))
        if (!remove && allIPs.includes(host)) return change({ error: '此地址已在列表中。' })
        if (!remove && manual.length >= 32) return change({ error: '最多可添加 32 个手动地址。' })
        try {
          const prefs = JSON.parse(localStorage.getItem(manualKey) || '{}')
          const values = remove ? manual.filter(ip => ip !== host) : [...manual, host]
          prefs[hostIPScope(data, true)] = values
          localStorage.setItem(manualKey, JSON.stringify(prefs))
          change({ manual: values, excluded: getExclusions({ ...data, manual: values }), form: {}, code: null, error: '' })
        } catch { change({ error: '无法保存手动地址，请检查本机存储。' }) }
      }
      const btn = (title, onClick, style = '', icon, disabled = false) =>
        h('button', { type: 'button', onClick, className: style, disabled: !!(disabled || busy), 'aria-label': title, title: !style.includes('only') ? undefined : title },
          icon && glyph(icon), !style.includes('only') && title)
      const row = (key, name, value, onClick, hint) => h('button', { key, type: 'button', className: 'row nav', onClick, disabled: !!busy },
        glyph(key, 18), div('fill', h('span', null, name), hint && sub(hint)), value && sub(value), glyph('next', 14))
      const verify = (key, title, hint, act, disabled = false, style = '') =>
        state.confirm === key ? div('note alert stack', hint,
          div('line', btn('取消', () => change({ confirm: null })), btn('确认' + title, () => { change({ confirm: null }); act() }, style, null, disabled))) :
          btn(title, () => change({ confirm: key }), style, null, disabled)
      const input = (name, label, attrs = {}) => field(label, { value: form[name] || '', onChange: e =>
        change({ form: { ...form, [name]: e.target.value } }), ...attrs })
      const days = Math.ceil(((relay?.expiresAt || application?.expiresAt || 0) - Date.now()) / 86400000)
      const expiring = !!(relay?.expiresAt || application?.expiresAt) && days <= 7
      const service = application?.status === 'draft' ? '申请未提交' : application?.status === 'submitted' ? '等待审核'
        : relay?.phase === 'authorization-inactive' ? relayPhase[relay.phase]
        : expiring ? (days > 0 ? days + ' 天后到期' : '已到期') : relay?.configured
          ? (relayPhase[relay.phase] || (relay.enabled ? '已绑定' : '已暂停')) : appPhase[application?.status] || (relay ? '未绑定' : '状态未知')
      const openRelay = () => go('relay')
      const openGateway = () => go('gateway')
      const openFeedback = () => go('feedback')
      const gatewayStatus = data?.authError ? '身份验证失败' : data?.unknown ? '状态未知' : data?.reachable ? '管理接口不可用'
        : !data?.running ? '未就绪' : data.upstream === false ? 'DSH 未连接' : data.upstream ? '运行中' : 'DSH 状态未知'
      const gatewayLabel = gatewayStatus + (data?.gatewayVersion ? ' · v' + data.gatewayVersion : '')
      const mismatch = data?.gatewayVersion && data.pluginVersion && data.gatewayVersion !== data.pluginVersion
      const relayHint = relay?.encrypted ? '在局域网内确认端到端加密配对后，手机会验证并保存公网地址。'
        : '只填中转密钥也可以使用。首次连接请在手机上确认普通 HTTPS，验证通过后自动保存公网地址。'
      async function copy(text, info) {
        try { await navigator.clipboard.writeText(text); change({ info, error: '' }) }
        catch { fail(Error('CLIPBOARD')) }
      }
      function loadStartup() {
        return run('startup', 'startup', {}, startup => change({ startup }))
      }
      // Only an explicit connect intent may start a gateway or display a
      // credential. Opening Settings, tab focus and polling stay read-only.
      const connect = () => {
        if (!data.running) {
          if (data.authError || data.reachable || data.unknown) return go('doctor', { parent: 'home' })
          change({ autoPair: false, startingPair: true })
          return mutate('start', {}, () => {
            if (!document.hidden && current.current.page === 'home') change({ autoPair: 'started', data: null })
          }).finally(() => change({ startingPair: false }))
        }
        go('pair')
        if (!addresses.length || data.localOnly) return
        if (data.personalPair && addresses.some(ip => /^(?:192\.168\.|10\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(ip)))
          return showCode({ personal: true })
        if (data.dedicated && !data.quickPair) return
        showCode({ reserve: data.dedicated })
      }
      React.useEffect(() => {
        if (!state.autoPair || !data || busy || page !== 'home' || document.hidden || !current.current.autoPair) return
        change({ autoPair: false })
        // startGateway waits for a healthy listener. Do not loop if it was
        // stopped or replaced between its readiness check and the summary.
        if (!data.running && state.autoPair === 'started') return fail(Error('START_FAILED'))
        connect()
      }, [state.autoPair, data, busy, page])
      function showCode(options = {}, download = false) {
        const kind = download ? 'download' : 'pair'
        const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('')
        const tracking = !download && relay?.enabled && relay.encrypted && relay.canManageDevices ? randomId() : ''
        const session = !download && data.quickPair ? randomId() : ''
        const start = Date.now()
        mutate(kind, { dedicated: data.dedicated, excluded, manual, tracking, session, ...options }, result => {
          const until = start + Math.min(120000, result.remaining || 120000)
          if (!document.hidden && current.current.page === kind && until > Date.now())
            change({ code: { ...result, download, tracking, session, until }, pair: null, form: {} })
        })
      }
      const roleName = { manager: '管理设备', personal: '普通设备', limited: '受限设备' }
      function updatePersonalPair(qr, role, defaultRole) {
        const action = role ? { operation: 'decidePair', device: current.current.pair?.device, role, defaultRole, confirm: true }
          : { operation: 'pairStatus' }
        run(role ? 'submit' : 'panel', 'ownerTree', { id: qr.pairId, ...action }, ({ pair }) => {
          if (document.hidden || current.current.code !== qr || qr.until <= Date.now()) return
          if (pair.status === 'received' || pair.status === 'denied') {
            go('home', { info: pair.status === 'denied' ? '已拒绝这台设备。' : pair.name + ' 已获得授权，请在手机上查看会话加载结果。' })
          } else change({ pair })
        })
      }
      function personalApproval(pair) {
        if (pair.status === 'joining') return div('hero stack', glyph('phone', 32), h('b', null, '请在管理手机上确认添加这台电脑'))
        if (pair.status === 'approved') return div('hero stack', glyph('phone', 32), h('b', null, '已授权 ' + pair.name),
          sub('等待手机取回连接信息。请保持手机联网。'))
        const role = form.role || pair.role
        return div('owner-review', div('mark', glyph('phone', 23)), h('b', null, pair.name + ' 请求连接'),
          sub('核对手机上的六位标识，一致后允许连接。'), h('output', { className: 'owner-code', 'aria-label': '设备标识' }, pair.device.slice(-6).toUpperCase()),
          div('note stack', h('b', null, pair.join ? '将这台电脑加入手机的个人设备' : roleName[role]),
            sub(pair.join ? '这台电脑将能管理个人设备和已购服务。' : role === 'manager' ? '可访问你的电脑、批准新设备、撤销授权和管理服务。' :
              role === 'personal' ? '可访问你的个人电脑，不能管理其他设备。' : '仅可访问这台电脑。'),
            !pair.join && pair.roster && sub(pair.known && !pair.upgrade ? '已识别这台设备，将沿用原有权限，不会重复添加。' :
              pair.roster.soleController && pair.role === 'manager' ? '这是唯一的控制设备，默认设为管理设备。首台电脑仍可管理设备树。' :
                '确认后共有 ' + pair.roster.controllers + ' 台控制设备，含离线设备。'),
            (!pair.known || pair.upgrade) && !pair.join && h('details', null, h('summary', null, '更改权限'),
              div('line', ...Object.keys(roleName).map(r => btn(roleName[r], () => change({ form: { role: r } }), role === r ? 'primary' : ''))))),
          div('line', btn('拒绝', () => updatePersonalPair(code, 'deny')),
            btn(pair.join ? '允许加入' : pair.known && !pair.upgrade ? '允许连接' : '允许并设为' + roleName[role], () => updatePersonalPair(code, role, form.role ? undefined : pair.role), 'primary')))
      }
      function downloadApp() {
        go('download')
        if (addresses.length && !data.localOnly) showCode({}, true)
      }
      function devicesView(list, full = false) {
        const visible = full ? list : list.slice(0, 3)
        const count = list.filter(d => d.online).length
        return section('最近的连接' + (list.length > 3 ? ' · ' + count + ' 条在线' : ''),
          ...visible.map(d => h('button', { type: 'button', className: 'row device', key: d.id, disabled: !!busy,
            onClick: () => go('device', { device: d, parent: full ? 'devices' : 'home', form: { name: d.note } }) },
            div('mark ' + d.kind, glyph(d.kind === 'app' ? 'phone' : d.kind, 20)),
            div('fill', h('b', null, d.name), sub([deviceType[d.kind] || '远控', authLabel[d.authType]].filter(Boolean).join(' · ') + ' · ' +
              (d.online ? localIP(d.ip) ? '本机回环' : d.ip : '上次连接 ' + when(d.lastSeen)))),
            status(d.online ? '在线' : '离线', d.online ? 'online' : ''), glyph('next', 14))),
          list.length > visible.length && h('button', { className: 'row', type: 'button', onClick: () => go('devices') },
            div('fill', '查看全部 ' + list.length + ' 条连接'), glyph('next', 14)))
      }
      function treeRequest(operation, payload = {}, message = '') {
        const sourcePage = current.current.page
        const read = operation === 'sync' || operation === 'refresh'
        const started = Date.now()
        run(read ? 'panel' : 'submit', 'ownerTree', { operation, confirm: !read, ...payload }, reply => {
          const now = current.current
          if (document.hidden || now.page !== sourcePage || !['owner','relay'].includes(now.page) || !now.data?.local || !now.data.running) return
          if (operation === 'checkout' && reply.order) {
            change({ secret: { type: 'checkout', ...reply.order, until: started + 120000 }, confirm: null, info: '' })
          } else if (operation === 'exportKit' && reply.archive && reply.key) {
            change({ secret: { type: 'kit', text: reply.key, archive: reply.archive, until: started + 120000 }, form: {}, confirm: null, info: '' })
          } else if (operation === 'reviewMove' && reply.target) {
            change({ secret: { type: 'review', target: reply.target, hosts: reply.hosts, response: payload.response, until: started + 120000 }, confirm: null })
          } else if (reply.result) {
            const duration = operation === 'backup' ? 60000 : 600000
            change({ secret: { type: operation, text: reply.result, until: started + duration }, form: {}, confirm: null, info: '' })
          } else {
            const reset = !read || now.tree?.account !== reply.tree.account || now.tree?.host !== reply.tree.host ||
              JSON.stringify(now.tree?.billing?.services) !== JSON.stringify(reply.tree.billing?.services)
            // A sync started before the first click can finish while the user is reviewing.
            const changed = now.confirm && (JSON.stringify(now.tree?.devices) !== JSON.stringify(reply.tree.devices) ||
              JSON.stringify(now.tree?.billing) !== JSON.stringify(reply.tree.billing))
            change({ tree: reply.tree, ...(operation === 'refresh' && now.secret?.type === 'checkout' ? { secret: null } : {}), error: '',
              ...(reset ? { secret: null, confirm: null, form: {}, amounts: {}, info: message } : changed ? { confirm: null } : {}) })
          }
        })
      }
      function privateValue() {
        const secret = state.secret
        if (!secret) return null
        if (secret.type === 'checkout') return div('note stack',
          h('b', null, '申请 ' + secret.id),
          sub('微信付款备注申请编号，上传截图后等待人工审核。链接限用一次，2 分钟内有效。'),
          h('a', { target: '_blank', rel: 'noopener noreferrer', href: 'https://relay-pilot.blankalwaysgoeson.site/sponsor/#tree-order=' + secret.ticket }, '打开微信赞赏办理页 →'),
          btn('刷新权益', () => treeRequest('refresh')))
        if (secret.type === 'kit') return div('note stack',
          h('b', null, '1 · 单独保存加密备份和恢复密钥'),
          sub('请把两份内容分别保存在安全的位置。两分钟后隐藏，切勿分享。'),
          btn('复制加密备份', () => copy(secret.archive, '请保存加密备份，然后单独保存恢复密钥。')),
          btn('复制恢复密钥', () => copy(secret.text, '请将恢复密钥单独保存并清空剪贴板。')),
          btn('已保存，关闭', () => change({ secret: null })),
          verify('move', '继续迁入其他设备树', '仅当这台电脑是独立的一棵树时才需要迁移。请确认已分开保存备份和密钥。', () => treeRequest('prepareMove')))
        if (secret.type === 'review') return div('note stack',
          h('b', null, '3 · 核对主账户尾号 ' + secret.target.slice(-8)),
          sub('将加入 ' + secret.hosts.join('、')),
          sub('迁入后请在管理手机重新扫码并同步。此电脑的云同步将关闭。'),
          verify('moveFinal', '迁入主账户', '原设备树将被替换，旧手机授权失效。订单、独立访问密钥和中转服务不会转移。请保留原备份。', () =>
            treeRequest('finishMove', { response: secret.response }, '已迁入。请用主账户的管理手机重新扫码并同步。'), false, 'danger'),
          btn('取消迁移', () => change({ secret: null, form: {}, confirm: null })))
        const label = {
          prepareMove: '迁移请求', prepare: '新电脑请求', approve: '加入回执', backup: '办理凭证', key: '访问凭证',
        }[secret.type]
        const hint = {
          prepareMove: '2 · 到主电脑的「我的设备 → 添加电脑」粘贴请求，取得回执后回到这里核对。10 分钟内有效。',
          prepare: '在已有电脑的「我的设备 → 添加电脑」粘贴，取得回执后在下方完成加入。请求有效期 10 分钟。',
          approve: '把回执粘贴到发出请求的那台电脑，须在申请后 10 分钟内完成。',
          backup: '请妥善保管，以便恢复已购买的服务。60 秒后自动隐藏。',
          key: '仅供本人查看，60 秒后自动隐藏。',
        }[secret.type]
        return div('note stack', div('line', div('fill', h('b', null, label)), btn('隐藏', () => change({ secret: null }))),
            h('textarea', { readOnly: true, rows: 3, value: secret.text, 'aria-label': label, onFocus: e => e.target.select() }),
          sub(hint + ' 请勿向他人发送或截图。'),
          btn('复制' + label, () => copy(secret.text, '已复制，使用后请清空剪贴板。'), '', 'copy'))
      }
      function treeInput(name, placeholder) {
        return h('textarea', { value: form[name] || '', rows: 3, placeholder, 'aria-label': placeholder,
          autoComplete: 'off', spellCheck: false, onChange: e => change({ form: { ...form, [name]: e.target.value }, confirm: null }) })
      }
      function deviceAccess(tree, d) {
        const describe = ({ role, scope }) => {
          if (role !== 'limited' || !scope) return roleName[role] || roleName.personal
          const host = tree.hosts.find(h => h.id === scope)
          return roleName.limited + ' · ' + (host ? host.name + ' ' : '') + scope.slice(-6)
        }
        const conflict = !!d.roleConflict?.length
        const currentRole = d.roleSuspended ? '已暂停访问' : describe(d)
        const locked = (conflict && !d.roleVersion) || (d.roleSuspended && !conflict)
        const options = Object.keys(roleName).filter(role => conflict || role !== d.role || role === 'limited' && d.scope !== tree.host)
        return h('details', null, h('summary', null, (conflict ? '权限冲突 · ' : '') + currentRole),
          conflict && div('note alert', '多台电脑修改了权限。待确认的设置为' + d.roleConflict.map(describe).join('、') + '。'),
          ...(locked ? [sub('请更新网关并同步设备后再核对权限。')] : options.map(role => {
            const payload = { account: tree.account, host: tree.host, id: d.id, role,
              ...(d.roleVersion ? { expectedRoleVersion: d.roleVersion } : {}), ...(conflict ? { resolveConflict: true } : {}) }
            const title = (conflict ? '解决冲突并设为' : '设为') + roleName[role]
            const hint = role === 'limited' ? '仅允许访问这台电脑（' + describe({ role, scope: tree.host }) + '）。' :
              role === 'manager' ? '允许访问整棵设备树并管理设备和中转资格。' : '允许访问设备树内的所有电脑。'
            return verify('role-' + JSON.stringify(payload), title, '确认' + (conflict ? '解决冲突并' : '') + '将「' + d.name + '」设为' + roleName[role] + '？' + hint + '其他电脑同步后生效。',
              () => treeRequest('setRole', payload, '已更新权限。'))
          })))
      }
      function owner() {
        const tree = state.tree
        if (!data.local) return div('note', '仅可在电脑本机管理个人设备。')
        if (!tree) return error ? btn('重试', () => treeRequest('sync')) : sub('正在读取本机设备树…')
        const name = form.name?.trim() || ''
        const wallet = form.wallet?.trim() || ''
        const nameField = input('name', '电脑名称（建议不超过 4 个字）', { maxLength: 26, placeholder: data.hostname || '默认使用本机名称' })
        function rename(target, item) {
          if (!tree.canRename) return null
          const key = 'rename-' + target + '-' + item.id
          const draft = form[key] ?? item.name ?? ''
          const title = target === 'host' ? '电脑名称（建议不超过 4 个字）' : target === 'device' ? '控制设备名称' : '设备树名称'
          return h('details', null, h('summary', null, target === 'tree' ? '修改设备树名称' : '改名'),
            div('stack', input(key, title, { maxLength: 26, value: draft, autoComplete: 'off' }),
              btn('保存名称', () => treeRequest('rename', { target, id: item.id, name: draft.trim(), account: tree.account }, '名称已更新，其他设备将在同步后显示。'),
                'primary', null, !draft.trim() || (draft.trim() === item.name && !item.autoName))))
        }
        if (!tree.configured) return div('stack',
          div('owner-setup',
            div('fill', h('b', null, '规划我的设备'), sub('保留旧版连接，直连和中转按电脑归类。')),
            div('box',
              div('row device', div('mark', glyph('desktopWeb', 21)), div('fill', h('b', null, '从这台电脑开始'),
                sub('用手机扫码，在这台电脑上确认。电脑和首台手机默认可管理设备，云同步默认关闭。'))),
              div('row device', div('mark', glyph('phone', 21)), div('fill', h('b', null, '已有其他管理电脑'),
                sub('先用管理手机连接原电脑，点「设备 → 添加电脑」，再扫描这台电脑的配对码。')))),
            btn('显示配对码', connect, 'primary', 'qr')),
          h('details', null, h('summary', null, '从加密备份恢复设备树'),
            div('stack', sub('适用于重装已停用的原管理电脑。保留个人身份和办理凭证，手机需重新扫码。还有管理电脑时请直接加入。'),
              treeInput('archive', '加密备份 dtb1.…'),
              input('kitKey', '恢复密钥', { type: 'password', autoComplete: 'off', placeholder: 'dtk1.…' }),
              verify('restoreKit', '恢复设备树', '请确认旧电脑已停用。恢复后默认关闭云同步，不恢复旧的手机权限。', () =>
                treeRequest('restoreKit', { archive: form.archive.trim(), key: form.kitKey.trim() }, '设备树已恢复，请重新授权手机。'),
                !form.archive?.trim() || !form.kitKey?.trim()))),
          h('details', null, h('summary', null, '手动创建或恢复服务'),
          div('stack',
          privateValue(), nameField,
          input('wallet', '旧办理凭证（可选）', { type: 'password', autoComplete: 'off', placeholder: '在办理页买过服务请填入 dsw_…' }),
          sub('开启云同步后，有效资格可备份加密设备树。'),
          div('line', btn('创建我的设备树', () => treeRequest('create', { name, wallet }, '已创建，请点击「连接手机」。'), 'primary'),
            btn('仅在本地创建', () => treeRequest('create', { name, cloud: false }, '已创建，可授权自己的手机。'), '', null, !!wallet)))),
          h('details', { open: state.secret?.type === 'prepare' || undefined }, h('summary', null, '加入已有设备树'),
            div('stack', sub('此电脑加入后可以管理账户和所有主机。仅在自己的电脑之间操作。'),
              btn('生成请求', () => treeRequest('prepare', { name })),
              treeInput('response', '在这里粘贴加入回执'),
              btn('完成加入', () => treeRequest('accept', { response: form.response.trim() }, '本机已加入。'), 'primary', null, !form.response?.trim()))))
        return div('stack', upgradeReview(tree), div('note stack',
          div('line', div('fill', h('b', null, (tree.name || '我的设备') + (tree.cloud ? ' · 云同步已开启' : ' · 仅本地同步') + ' · ' + tree.account.slice(-8)), sub(tree.hosts.length + ' 台电脑 · ' + tree.devices.length + ' 台控制设备')),
            btn('同步设备', () => treeRequest('sync'), 'quiet', 'refresh')),
          rename('tree', { id: tree.account, name: tree.name }),
          tree.roster?.soleComputer && sub('当前只有这一台管理电脑。请在「备份与迁移」保留加密备份，换手机后可在此重新授权。'),
          tree.devices.length > 0 && !tree.devices.some(d => d.role === 'manager') &&
            sub('暂无管理手机。请在下方核对设备并授予管理权限，或用新手机扫码后选择管理设备。'),
          sub('管理设备可添加电脑、批准新设备和分配服务。普通设备可访问自己的电脑。'),
          div('line', btn('连接手机', connect, 'primary', 'qr'), btn('添加电脑', () => change({ adding: !state.adding, secret: null, confirm: null, form: {} }))),
          state.adding && div('stack', treeInput('request', '粘贴新电脑生成的请求'),
            verify('approve', '同意加入', '新电脑将有权管理整个账户。请确认它属于你。',
              () => treeRequest('approve', { request: form.request.trim() }), !form.request?.trim()))),
          privateValue(),
          tree.roster?.soleComputer && h('details', { open: state.secret?.type === 'prepareMove' || undefined }, h('summary', null, '备份与迁移'),
            div('stack', sub('重装前请备份。若另一台电脑也单独创建了设备树，在这台电脑备份后可迁入另一台。请先同步并处理未完成的订单。'),
              verify('kit', '生成加密备份', '两份内容合在一起可以恢复本机个人身份和办理凭证。请仅在可信电脑上操作。', () => treeRequest('exportKit')),
              treeInput('receipt', '迁移回执 dta1.…'),
              btn('核对迁入账户', () => treeRequest('reviewMove', { response: form.receipt.trim() }), '', null, !form.receipt?.trim()))),
          h('details', null, h('summary', null, '本机与同步设置'), div('stack', !tree.canRename && nameField,
            !tree.canRename && btn('重命名本机', () => treeRequest('rename', { name }, '已更新电脑名称。'), '', null, !name),
            verify('cloud', tree.cloud ? '关闭本机云同步' : '启用本机云同步',
              tree.cloud ? '本机将停止云端备份。已开启的中转仍会检查名额，待核单的购买将继续。' : '自动核单并在有订单时备份加密设备树。',
              () => treeRequest('cloud', { enabled: !tree.cloud })),
            verify('backup', '备份办理凭证', '凭证可管理已购服务，仅在安全的电脑上查看。', () => treeRequest('backup')))),
          section('我的电脑', ...tree.hosts.map(host => h('div', { className: 'row', key: host.id },
            glyph('gateway'), div('fill', host.name, rename('host', host)), sub(host.id === tree.host ? '这台电脑 · 可管理' : '已加入')))),
          section('手机与浏览器', !tree.devices.length && div('row', sub('尚未授权手机或浏览器。')),
            ...tree.devices.map(d => h('div', { className: 'row', key: d.id }, div('fill', d.name, sub(' · ' + d.id.slice(-6)), rename('device', d),
              deviceAccess(tree, d)),
              verify('remove-' + d.id, '撤销', '本机立即拒绝访问，其他主机同步后生效。', () => treeRequest('revoke', { id: d.id }, '已撤销授权。'), false, 'danger')))),
          allocation(tree))
      }
      function upgradeReview(tree) {
        const request = tree?.upgrade
        if (!request || request.until <= Date.now()) return null
        const decide = decision => treeRequest('decideRelayUpgrade', { id: request.id, decision },
          decision === 'approve' ? '已授权。请保持手机和两台电脑在线，等待整合与激活完成。' : '已拒绝本次升级。')
        return div('note stack', h('b', null, '核对旧版设备与中转'),
          sub('管理设备 · ' + request.phone + ' · ' + request.device.slice(-6).toUpperCase()),
          sub('加入的电脑 · ' + request.computer + ' · ' + request.target.slice(-6).toUpperCase()),
          sub('仅在你已用这部手机发起请求并核对两个尾号后确认。将授予手机管理权限，保留本机设备树，绑定原资格，备份并替换对方的独立树。两台电脑都能管理整棵树，现有成员按原权限访问。使用 1 个空位，到期日不变，不扣费。'),
          div('line', btn('拒绝', () => decide('deny')), btn('确认升级并开启中转', () => decide('approve'), 'primary')))
      }
      function usageText(n) {
        return n == null ? '—' : n >= 1e9 ? (n / 1e9).toFixed(2) + ' GB' : n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : n >= 1000 ? (n / 1000).toFixed(1) + ' KB' : n + ' B'
      }
      function allocation(tree) {
        const b = tree.billing, groups = b.services || []
        // Older gateways omit the offer. New subscriptions and existing
        // services may have different seat counts, independent of term limits.
        const offer = { currency: b.currency ?? 'CNY', priceCents: b.priceCents ?? 500,
          maxHosts: b.maxHosts ?? 3, maxInitialPeriods: b.maxInitialPeriods ?? 3 }
        const limit = group => group?.maxHosts ?? offer.maxHosts
        const positive = n => Number.isSafeInteger(n) && n > 0
        const supported = offer.currency === 'CNY' && [offer.priceCents, offer.maxHosts, offer.maxInitialPeriods].every(positive) &&
          Number.isSafeInteger(offer.priceCents * offer.maxInitialPeriods)
        const amount = months => {
          const cents = offer.priceCents * months
          return '¥' + (cents / 100).toFixed(cents % 100 ? 2 : 0)
        }
        const spare = offer.maxHosts > 1 ? '，另留 ' + (offer.maxHosts - 1) + ' 个空位。' : '。'
        const plans = groups.map((group, index) => ({ group, index, label: '资格 ' + (index + 1) }))
        const free = plans.filter(({ group: g }) => g.active && g.seats.length < limit(g) && !(b.closed && g.plan === 'afdian-31'))
        const available = free.length > 0
        const bindings = plans.flatMap(plan => plan.group.seats.map(seat => ({ ...plan, seat })))
        const hosts = tree.hosts.map(host => {
          const grant = b.hosts.find(row => row.id === host.id)
          const matches = bindings.filter(m => m.seat.host === host.id)
          const member = matches.find(m => m.group.active) || matches.find(m => m.group.renewable)
          const pending = b.applications?.find(a => !a.service && a.host === host.id)
          const eligible = !member && !grant?.active && !grant?.linkable && !grant?.legacy && !pending
          return { host, grant, member, pending, eligible }
        })
        const candidates = hosts.filter(row => row.eligible)
        const full = !available && groups.some(g => g.active) && candidates.length > 0
        const addresses = host => host?.urls.length > 0 && h('details', null, h('summary', null, '连接地址 · ' + host.urls.length),
          ...host.urls.map(url => h('div', { className: 'value', key: url }, url)))
        function checkout(host, group, index) {
          if (!b.manual || !supported || !positive(limit(group))) return null
          const id = host?.id || '', service = group?.id || '', key = service || id
          const pending = b.applications?.find(a => service ? a.service === service : a.host === id && !a.service)
          const quote = { ...offer, maxHosts: limit(group) }
          const cap = group ? Math.min(group.renewable, quote.maxInitialPeriods) : quote.maxInitialPeriods
          if (!pending && (b.closed || !cap || !group && available)) return null
          const months = pending?.months || Math.min(state.amounts?.[key] || 1, cap)
          const update = n => change({ amounts: { ...state.amounts, [key]: n }, confirm: null })
          const payload = { id, service, months, quote }
          const action = () => treeRequest('checkout', payload)
          const title = group ? '续费资格 ' + (index + 1) : groups.length ? '增购 ' + quote.maxHosts + ' 个名额' : '开通中转'
          if (pending) return div('line', sub(pending.id), btn(pending.status === 'submitted' ? '查看审核进度' : '继续办理', action))
          return div('line plan-term', cap > 1 && btn('−', () => update(months - 1), '', null, months <= 1),
            months + ' 个服务月', cap > 1 && btn('＋', () => update(months + 1), '', null, months >= cap),
            verify('order-' + JSON.stringify(payload), title + ' · ' + amount(months), (group ? '本资格内所有主机共同延期。' : '为「' + host.name + '」开启中转' + spare) +
              months + ' 个服务月，共 ' + amount(months) + '。生成申请后通过微信赞赏，提交截图并等待人工审核。', action, false, 'primary'))
        }
        function purchase() {
          if (!b.manual || !supported || b.closed || available || !candidates.length || hosts.some(row => row.grant?.linkable)) return null
          const chosen = candidates.length === 1 ? candidates[0] : candidates.find(c => c.host.id === state.amounts?.firstHost)
          const body = div('stack',
            candidates.length > 1 ? div('stack', sub('选择第一台开启中转的主机'),
              div('line', ...candidates.map(({ host }) => btn(host.name, () =>
                change({ amounts: { ...state.amounts, firstHost: host.id }, confirm: null }), chosen?.host === host ? 'primary' : '')))) :
              sub('首先为「' + chosen.host.name + '」开启' + spare),
            chosen && checkout(chosen.host))
          return groups.length ? h('details', { className: 'plan-purchase' }, h('summary', null, '增购资格 · 增加 ' + offer.maxHosts + ' 个名额'), body) : body
        }
        function release(name, { group, seat }) {
          return () => treeRequest('removeRelayHost', { service: group.id, seat: seat.id }, '已释放「' + name + '」的名额，资格到期日不变。')
        }
        function hostRow({ host, grant, member, pending, eligible }) {
          const { id, name } = host
          const on = !!member?.group.active
          const note = member ? member.label + ' · ' + (!on ? '已到期，保留绑定' : member.seat.pending ? host.cloud === false ? '待本机刷新' : '待上线' : '已分配')
            : pending ? pending.status === 'submitted' ? '待审核' : '办理中' : grant?.legacy ? '原套餐，请从云中转原申请续费' :
              grant?.active ? '已绑定，待同步' : !b.known ? '待刷新' : available ? '未开启 · 可使用空位' : full ? '未开启 · 暂无空位' : '未开启'
          const key = on ? 'release-' + member.seat.id : 'assign-' + id
          const asking = state.confirm === key
          const localOnly = id !== tree.host && host.cloud === false
          const cancel = btn('取消', () => change({ confirm: null }))
          const control = b.treeReady && grant?.linkable ?
            verify('link-' + id, '绑定本设备树', '沿用本机资格和剩余时间，仅本设备树可分配其他名额。',
              () => treeRequest('linkRelay', { id, service: grant.linkable }, '资格已绑定。')) :
            member && !on ? verify('expired-' + member.seat.id, '释放名额', '续费后需要重新分配这台主机。', release(name, member)) :
              !grant?.legacy && h('button', { type: 'button', className: 'plan-switch', role: 'switch',
                'aria-label': name + '的中转名额', 'aria-checked': String(on), disabled: !!busy || !on && (!eligible || !available),
                onClick: () => change({ confirm: asking ? null : key }) })
          return h('div', { className: 'plan-host', key: id },
            div('line', div('fill', h('b', null, name + (tree.host === id ? ' · 本机' : '')), sub(note), addresses(host)), control),
            asking && on && div('note stack', '释放「' + name + '」的名额？仅断开这台主机的云中转。' + member.label + ' 的到期日、其他主机和局域网配对不变。重新开启后公网地址会变。',
              div('line', cancel, btn('释放名额', release(name, member), 'primary'))),
            asking && eligible && available && div('note stack', '为「' + name + '」开启中转？使用已有空位，共用到期日，无需付费。' +
              (localOnly ? '请在这台电脑刷新权益完成激活。' : ''),
              div('line', cancel, ...free.map(({ group, label }) => btn('使用' + label + (group.pending ? ' · 待首次激活' : ' · ' + when(group.expiresAt) + ' 到期'),
                () => treeRequest('addRelayHost', { id, service: group.id }, '已分配名额。'), free.length === 1 ? 'primary' : '')))))
        }
        return div('stack',
          div('line', div('fill', h('b', null, '中转资格')), btn('刷新权益', () => treeRequest('refresh'), 'quiet', 'refresh')),
          sub(b.manual && !supported ? '报价格式暂不支持，请更新网关并刷新权益。' :
            (b.manual ? amount(1) + ' / 服务月，' : '') + '每份资格可在同一设备树任选 ' + offer.maxHosts + ' 台主机。客户端和流量不限。'),
          ...plans.map(({ group: g, index, label }) => h('div', { className: 'box stack relay-plan', key: g.id },
            div('line', div('fill', h('b', null, label + ' · ' + g.seats.length + '/' + limit(g) + ' 台')),
              sub(g.pending ? '待首次激活' : when(g.expiresAt) + (g.active ? ' 到期' : ' 已到期'))),
            g.active && div('line plan-use', div('fill', '本期流量', sub('上传与下载合计')), h('strong', null, usageText(g.usedBytes))),
            checkout(null, g, index))),
          ...hosts.filter(row => row.pending).map(({ host }) => h('div', { key: host.id, className: 'box stack relay-plan' },
            h('b', null, '申请中 · ' + host.name), checkout(host))),
          purchase(),
          h('b', null, '主机分配'),
          tree.roster?.soleComputer && h('details', null, h('summary', null, '找不到手机里已连接的其他电脑？'),
            sub('手机可保存不同设备树的连接。请更新两台电脑的插件和 App，让同一部管理手机在局域网连接已有中转的电脑，打开「云中转 → 其他已连接电脑」。'),
            !tree.devices.some(d => d.role === 'manager') && sub('当前没有管理手机。请在「我的设备 → 手机与浏览器」核对并授权。')),
          sub(full ? '名额已满。换机请先关闭一台，保留资格和到期日。' : '开启占用一个名额，关闭释放名额。资格有效期不变。'),
          div('box plan-hosts', ...hosts.map(hostRow)),
          ...bindings.filter(m => !hosts.some(row => row.host.id === m.seat.host)).map(m =>
            h('div', { className: 'line', key: m.seat.id }, div('fill', m.label + ' · 已离开设备树的主机'),
              verify('orphan-' + m.seat.id, '释放名额', '仅释放这台主机的名额，其他主机和到期日不变。', release('已离开设备树的主机', m)))),
          b.error && div('note alert', errors[b.error] || '同步未完成，请稍后刷新，切勿重复付款。'),
          b.closed && sub('当前暂停办理，已开通的服务继续有效。'),
          !b.known && sub('刷新权益后可查看已有资格和办理选项。'))
      }
      function home() {
        const ready = data.running
        const devices = data.devices || []
        const gatewayValue = data.latest?.newer ? status('可更新至 v' + data.latest.version, 'attention')
          : mismatch ? status('版本不一致', 'attention') : status(gatewayLabel, ready && data.upstream ? 'online' : 'attention')
        return h(React.Fragment, null,
          application?.storageError && div('note alert', errors.STORAGE_ERROR),
          relay?.pending && div('line note alert', div('fill', '有手机请求绑定云中转'), btn('查看请求', openRelay)),
          application?.status === 'draft' ?
            div('line note alert', div('fill', h('b', null, '中转申请尚未提交'), sub('若已付款，请补全邮箱和截图，避免重复付款。')), btn('继续填写', openRelay)) :
          expiring && div('line note alert', div('fill', h('b', null, days > 0 ? '云中转还有 ' + days + ' 天到期' : '云中转已到期'), sub('到期后仍可使用局域网直连。')), btn('查看续费', openRelay)),
          !ready ? div('hero stack', glyph('gateway', 32), h('b', null, '网关 · ' + gatewayStatus),
            data.authError || data.reachable || data.unknown ? btn('查看连接诊断', () => go('doctor', { parent: 'home' })) :
            h(React.Fragment, null, sub('连接时会自动启动网关。'), btn('连接手机', connect, 'primary', 'qr'))) :
          devices.length ? devicesView(devices) :
          div('hero stack', div('line', glyph('wifi', 28), glyph('phone', 32)), h('b', null, '用手机连接这台电脑'),
            sub('手机和电脑连到同一网络，用 App 扫码后在这里确认。'),
            btn('连接手机', connect, 'primary', 'qr')),
          ready && data.upstream === false && div('line note alert', div('fill', '网关正在等待 DSH 恢复连接。'), btn('查看连接诊断', () => go('doctor', { parent: 'home' }))),
          section('连接与服务',
            data.local && row('key', '我的设备', '电脑与控制设备', () => go('owner'), '管理多台电脑和云中转期数'),
            row('gateway', '网关与版本', gatewayValue, openGateway),
            ready && row('wifi', '连接地址', data.localOnly ? '仅限本机' : '已启用 ' + addresses.length + ' / ' + allIPs.length + ' 个' +
              (relay?.configured ? ' · 公网' + (relayPhase[relay.phase] || '已绑定') : ''), () => go('network')),
            row('cloud', '云中转', ['authorization-inactive', 'reconnecting', 'quota-exceeded', 'error'].includes(relay?.phase)
              ? status(relayPhase[relay.phase], 'attention') : relay?.configured && !expiring && relay.expiresAt && !application?.id ?
                service + ' · ' + new Date(relay.expiresAt).toLocaleDateString('zh-CN') + ' 到期' : service, openRelay),
            data.local && row('tunnel', 'Cloudflare 隧道', quickLabel, () => go('quick')),
            row('message', '消息与反馈', totalUnread ? totalUnread + ' 条新回复' : '', () => go('messages')),
            row('more', '高级设置', h('span', { className: 'extra' }, '密钥、端口与诊断'), () => go('advanced'))))
      }
      function accessWarning() {
        return h('aside', { className: 'note', role: 'note' },
          h('b', null, '仅在可信网络使用，切勿直接开放公网端口'),
          sub('远程访问可能允许查看文件、审批任务或操作电脑。HTTPS 只保护传输，原 HTTP 端口仍会运行。跨网优先使用 Tailscale 或加密中转。'),
          sub('请用户和协助配置的 AI 先确认访问范围。不要自动配置端口映射、开放防火墙、开启公网隧道或忽略证书错误。不要分享令牌、配对码和私钥。'))
      }
      function showQuickCode() {
        change({ awaitQuick: false })
        run('redraw', 'quickPair', { encrypted: tunnel?.encrypted === true }, result => {
          if (!document.hidden && current.current.page === 'quick' && current.current.data?.cloudflare?.url === result.url)
            change({ quickCode: result })
        })
      }
      function quick() {
        if (!data.local) return div('note', errors.FORBIDDEN)
        if (data.running && !tunnel) return div('note', errors.QUICK_UNAVAILABLE)
        const active = tunnel && !['off', 'failed'].includes(tunnel.phase)
        const ready = tunnel?.phase === 'registered'
        const fixed = active ? tunnel.fixed : !!form.fixed
        const encrypted = active ? tunnel.encrypted : fixed || !!form.encrypted
        const port = active ? tunnel.port : Number(form.port ?? 18787)
        const service = 'http://127.0.0.1:' + port
        const start = () => {
          const url = form.url?.trim() || ''
          if (fixed && (!/^https:\/\/[a-z0-9.-]+\/?$/i.test(url) || !Number.isInteger(port) || port < 1024 || port > 65535))
            return change({ error: errors.ADDRESS })
          mutate('quickStart', { confirm: true, encrypted, fixed, ...(fixed ? { url, port } : {}) }, result =>
            change({ data: { ...data, cloudflare: result.cloudflare }, awaitQuick: !fixed && !document.hidden }))
        }
        const failure = { DOWNLOAD: '无法下载 cloudflared，请检查 GitHub 连接或配置本机工具路径。',
          INTEGRITY: '工具校验未通过，已拒绝运行。请检查本机 cloudflared 缓存。',
          BINARY: '无法启动 cloudflared。请安装官方工具并设置 DSH_REMOTE_CLOUDFLARED 绝对路径。',
          IDENTITY: '无法读取加密身份，请检查本机密钥目录权限。',
          TIMEOUT: '下载或连接超时，请检查网络后重试。', LISTENER: '本机端口不可用，请检查端口占用。' }
        return div('stack',
          !active && div('line',
            btn('免账号临时隧道', () => change({ form: { ...form, fixed: false } }), fixed ? '' : 'primary'),
            btn('已有域名', () => change({ form: { ...form, fixed: true } }), fixed ? 'primary' : '')),
          fixed ? div('note stack',
            h('b', null, '1 · 在 Cloudflare 登录并创建隧道'),
            sub('进入 Networking → Tunnels，按指引在本机运行连接器。不要将账号、令牌或安装命令粘贴到 DSH。'),
            btn('复制官方指引链接', () => copy('https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel/', '已复制官方指引链接')),
            h('b', null, '2 · 添加 Published application 路由'),
            sub('选择独立子域名，类型 HTTP，路径留空。使用下方本机入口，勿转发管理端口。'),
            !active && field('本机端口', { type: 'number', min: 1024, max: 65535, value: form.port ?? '18787',
              onChange: e => change({ form: { ...form, port: e.target.value } }) }),
            div('line', service, btn('复制地址', () => copy(service, '已复制本机入口'))),
            !active && input('url', '公开 HTTPS 地址', { placeholder: 'https://phone.example.com', autoComplete: 'off' }),
            h('b', null, '3 · 开启本机入口并用手机扫码'),
            sub('关闭入口不会停止用户自行运行的连接器。网关重启后需重新开启，同域名可复用已配对设备。')) :
          div('note stack', sub('无需账号或域名。每次开启生成新地址，关闭或重启网关后失效。仅供临时测试。'),
            !active && h('label', { className: 'line' }, h('input', { type: 'checkbox', checked: encrypted,
              onChange: e => change({ form: { ...form, encrypted: e.target.checked } }) }), '启用端到端加密')),
          div('note stack', active && h('b', null, quickLabel),
            sub(encrypted ? '仅允许端到端加密。请使用支持隧道配对的新版 Android 客户端，连接失败不会降级。' :
              '流量经 Cloudflare 解密转发，不提供端到端加密。'),
            sub('持码者可操作会话和文件，请勿分享。')),
          tunnel?.phase === 'failed' && div('note alert', failure[tunnel.error] || '隧道已断开，请检查网络后重新开启。'),
          !active && div('stack',
            !fixed && sub('首次开启会按需启动网关，并下载和校验官方 cloudflared（约 55 MB）。不安装系统服务。'),
            btn(fixed ? '开启本机入口' : '开启临时隧道', start, 'primary', 'cloud')),
          ready && div('hero stack',
            state.quickCode ? h(React.Fragment, null, h('b', null, '在手机 App 中扫码连接电脑'),
              h(PhoneCode, { matrix: state.quickCode.matrix }), sub(encrypted ? '请在 2 分钟内首次连接，设备授权最长 90 天。' : '二维码 2 分钟后隐藏。'),
              btn('隐藏二维码', () => change({ quickCode: null }))) :
              btn(encrypted ? '生成加密配对码' : '显示临时连接码', showQuickCode, 'primary', 'qr'),
            sub(tunnel.url), sub('请在手机上用移动网络打开会话验证连接。')),
          ready && encrypted && verify('forgetTunnel', '撤销全部隧道配对', '该入口的所有手机将断开并需要重新扫码。', () =>
            mutate('quickForget', { confirm: true }, result => change({ data: { ...data, cloudflare: result.cloudflare }, quickCode: null }))),
          active && btn(fixed ? '关闭本机入口' : '关闭临时隧道', () => mutate('quickStop', {}, result =>
            change({ data: { ...data, cloudflare: result.cloudflare }, quickCode: null, awaitQuick: false }))))
      }
      async function openPackages(selected) {
        if (!data.local) return
        try {
          await Promise.all([bundled('extension-grants.css'), bundled('extension-grants.js')])
          if (!visible.current || !current.current.data?.local || page !== current.current.page || document.hidden) return
          const request = body => fetch('/remote/admin/api/extension-grants', {
            method: 'POST', cache: 'no-store', credentials: 'same-origin', redirect: 'error',
            headers: { 'content-type': 'application/json', 'x-dsh-remote-client': 'settings' },
            signal: AbortSignal.timeout(30000),
            body: JSON.stringify(selected ? { ...body, deviceId: selected.id } : body),
          })
          const grants = window.DshExtensionGrants
          if (selected) grants.open(selected.note || selected.id, zh => zh, request)
          else grants.openPackages(zh => zh, request)
        } catch { fail(Error('MODULE_UNAVAILABLE')) }
      }
      async function openDiagnosis() {
        try {
          await Promise.all([bundled('doctor.css'), bundled('doctor.js'), bundled('doctor-entry.js')])
          if (!visible.current || !current.current.data?.local || current.current.page !== 'doctor' || document.hidden) return
          // The settings shell may itself be a modal portal. Put the diagnosis
          // above it and release the modal as soon as Doctor hides its overlay.
          const container = document.createElement('dialog')
          container.setAttribute('aria-label', 'AI 排障')
          container.style.cssText = 'position:fixed;inset:0;margin:0;border:0;padding:0;max-width:none;max-height:none;width:100vw;height:100dvh;background:transparent'
          window.DshDoctorEntry.open({
            state: () => {
              const value = current.current.data
              if (!visible.current || !value?.local || current.current.page !== 'doctor') return null
              return { ...value, version: value.pluginVersion, mode: value.running ? 'gateway' : 'plugin',
                upstream: { reachable: value.upstream }, events: { mux: { connected: value.runtime?.mux }, host: { connected: value.runtime?.host } } }
            }, pluginMode: true, copy: text => navigator.clipboard.writeText(text),
            toast: (message, tone) => change(tone === 'err' ? { error: message } : { info: message }),
          })
          const overlay = document.querySelector('.doctor-overlay')
          if (!overlay) throw Error('MODULE_UNAVAILABLE')
          const observer = new MutationObserver(() => {
            if (overlay.getAttribute('aria-hidden') === 'true') container.close()
          })
          observer.observe(overlay, { attributes: true, attributeFilter: ['aria-hidden'] })
          container.addEventListener('close', () => {
            observer.disconnect()
            window.DshDoctor.close()
            document.body.append(overlay)
            container.remove()
          }, { once: true })
          container.addEventListener('keydown', e => { if (e.key === 'Escape') e.stopPropagation() })
          container.append(overlay)
          document.body.append(container)
          container.showModal()
        } catch { fail(Error('MODULE_UNAVAILABLE')) }
      }
      function advanced() {
        return div('stack', accessWarning(),
          data.local && section('自定义内容',
            row('more', '皮肤包管理', '', () => go('skins'), '导入、应用、导出和回滚 Remote 皮肤'),
            row('more', '管理页面包', '', () => openPackages(), '导入、更新、启停、回滚或删除页面包')),
          data.running && section('访问管理',
            data.local && row('stats', '访问记录', '全部 IP', () => go('records'), '查看通道、失败次数与客户端信息'),
            data.running && row('key', '访问密钥', data.dedicated ? data.keys.length + ' 个密钥' : '共享令牌', () => go('keys'), '切换独立密钥，管理权限与撤销'),
            data.running && row('radar', '限时配对', null, () => go('lan'), '让 Android 在同一 Wi-Fi 下发现这台电脑'),
            relay?.configured && relay.canManageDevices && relay.encryptedAllowed && row('lock', '中转加密设备', relay.encrypted ? relay.deviceCount + ' 台' : '未开启', () => go('encrypted'), '查看公网访问记录或撤销设备')),
          section('检查与维护',
            row('port', '网关端口', String(data.port || data.configuredPort || '待确认'), () => go('port'), '查看监听地址，修改连接端口'),
            row('doctor', '连接诊断', '', () => go('doctor'), '检查网络、防火墙和实时连接'),
            data.running && row('stats', '运行统计', '', () => go('usage'), '网关请求与近 7 天 Token 用量')))
      }
      function records() {
        if (!data.local) return div('note', errors.FORBIDDEN)
        if (!state.records) return sub(error ? '无法获取记录，请重试。' : '正在读取访问记录…')
        const entries = state.records.entries
        const edit = (action, id) => mutate(action, { id, name: form.name || '', confirm: true }, () => {
          change({ editing: null, form: {}, info: action === 'noteAccess' ? '备注已保存。' : '已请求断开。' })
          if (current.current.page === 'records') loadPanel('records')
        })
        return div('stack', sub('网关记录了 ' + entries.length + ' 个来源，当前在线 ' + entries.filter(d => d.online).length + ' 个。包含管理请求和未通过验证的连接。'),
          ...entries.map(d => h('div', { key: d.id, className: 'box owner-host stack' },
            div('line', div('fill', h('b', null, d.note || d.ip),
              sub([d.note && d.ip, deviceType[d.kind] || (d.kind === 'admin' ? '管理端' : d.kind), authLabel[d.authType]].filter(Boolean).join(' · '))),
              status(d.online ? '在线' : '离线', d.online ? 'online' : '')),
            sub('最近访问 ' + when(d.lastSeen) + ' · ' + d.requests + ' 次请求 · ' + d.failures + ' 次认证失败'),
            sub('实时通道 ' + ([d.mux && 'mux', d.host && 'host'].filter(Boolean).join(' / ') || '未连接')),
            d.ua && h('details', null, h('summary', null, '客户端信息'), div('value', d.ua)),
            state.editing === d.id && input('name', '来源备注', { maxLength: 40 }),
            div('line', state.editing === d.id ? btn('保存备注', () => edit('noteAccess', d.id)) :
              btn('修改备注', () => change({ editing: d.id, form: { name: d.note }, confirm: null })),
              d.online && d.kind !== 'admin' && verify('kick-' + d.id, '断开连接', '仅断开当前连接，凭证仍可用于重连。', () => edit('kickAccess', d.id))))))
      }
      function network() {
        if (!data.running || data.localOnly) return div('note', data.localOnly ? errors.LOCAL_ONLY : errors.GATEWAY_UNAVAILABLE)
        return div('stack',
          div('line', div('fill', h('b', null, '局域网直连 · ' + data.hostname),
            sub('端口 ' + data.port + ' · 已启用 ' + addresses.length + ' / ' + allIPs.length + ' 个地址')),
            !!data.lanOptions?.length && btn('恢复推荐', () => toggle(null, true), 'quiet'),
            btn('全部启用', () => toggle(), '', null, addresses.length === allIPs.length)),
          !!allIPs.length && div('box', ...allIPs.map(ip => {
            const option = data.lanOptions?.find(o => o.ip === ip)
            const added = manual.includes(ip)
            const enabled = !excluded.includes(ip)
            return h('div', { className: 'row', key: ip },
              h('label', { className: 'fill line' },
                h('input', { type: 'checkbox', checked: enabled, disabled: !!busy, onChange: () => toggle(ip) }),
                div('fill', h('span', null, ip), added ? sub(data.ips.includes(ip) ? '手动添加 · 系统也已发现' : '手动添加') :
                  option && sub((option.recommended ? '推荐' : '可选') + ' · ' + (networkKind[option.kind] || '本机网卡') + (option.custom ? ' · 已自选' : '')))),
              btn('复制 ' + ip, () => copy('http://' + ip + ':' + data.port, '已复制连接地址。'), 'only quiet', 'copy'),
              added && btn('移除 ' + ip, () => editHost(ip, true), 'only quiet', 'close'))
          })),
          div('tools', div('fill', input('host', null, { 'aria-label': '主机地址', placeholder: 'IPv4 地址或主机名', maxLength: 253, spellCheck: false })),
            btn('添加地址', () => editHost(form.host), '', 'plus', !form.host?.trim())),
          sub(data.lanOptions ? '默认勾选推荐地址。需要使用热点或虚拟网络时可自行勾选。手机重新连接后同步已启用地址。' : '仅添加属于这台电脑的可信地址。选择保存在当前 DSH。'),
          data.local && btn('检查局域网连接', () => go('doctor', { parent: 'network' }), '', 'doctor'),
          div('note stack', div('line', div('fill', h('b', null, '公网中转 · ' + (relayPhase[relay?.phase] || service)),
            relay?.publicUrl && sub(relay.publicUrl)), btn('管理中转', openRelay)),
            sub(relay?.enabled ? relayHint : '公网连接独立于局域网 IP。启用云中转后可在手机上添加。')),
          div('line', btn('配对手机', connect, 'primary', 'qr', !addresses.length),
            btn('复制全部地址', () => copy(addresses.map(ip => 'http://' + ip + ':' + data.port).join('\n'), '已复制全部启用的直连地址。'), '', 'copy', !addresses.length)))
      }
      function pairing() {
        const download = page === 'download'
        if (!data.running || data.localOnly) return div('note', data.localOnly ? errors.LOCAL_ONLY : errors.GATEWAY_UNAVAILABLE)
        if (!addresses.length) return div('stack', sub(errors.NO_ADDRESS), btn('查看连接地址', () => go('network')))
        if (busy && !code) return null
        if (code?.pairId && state.pair?.id === code.pairId && state.pair.status !== 'ready') return personalApproval(state.pair)
        if (code) return div('hero stack',
          h('b', null, download ? '用手机相机扫码安装' : '打开 DSH Remote，点「扫码连接电脑」'),
          sub(download ? '手机和电脑需要连接同一网络。' : code.pairId ? '保持同一网络，扫码后在这里确认。请勿分享配对码。' : '扫码后会自动连接这台电脑，请勿分享配对码。'),
          h(PhoneCode, { matrix: code.matrix }),
          download ? sub('下载地址 · ' + code.downloadHost) :
            status('等待手机连接' + (code.relayUrl ? ' · 支持外网访问' : ''), ''),
          !download && !!data.lanOptions?.length && btn('选择连接地址（' + addresses.length + '/' + allIPs.length + '）', () => go('network'), 'quiet', 'wifi'),
          data.local && btn(download ? '下载失败？检查连接' : '扫码没反应？检查连接',
            () => go('doctor', { parent: page }), 'quiet', 'doctor'),
          code.pairId && btn('旧版客户端配对', () => showCode({ reserve: data.dedicated }), 'quiet'),
          !!code.relayUrl && sub(relayHint),
          !!code.tracking && !!code.relayUrl && !!relay?.progress &&
            sub(relay.progress === 'reached' ? '手机已通过公网访问，验证结果请看手机。' : '电脑已收到配对，等待公网验证。'),
          sub(download ? '安装完成后，返回这里显示配对码。' : '2 分钟后自动隐藏，已连接的设备不受影响。'),
          download ? div('line', btn('换个下载地址', () => change({ code: null })), btn('已安装，去配对', connect, 'primary', 'qr')) :
            div('line', btn('还没安装 App', downloadApp, 'quiet', 'download'), btn('隐藏配对码', () => change({ code: null }))))
        if (download) return div('stack', sub('下载失败时可换一个地址，配对时仍会导入全部启用地址。'),
          div('box', ...addresses.map(ip => h('button', { key: ip, type: 'button', className: 'row', disabled: !!busy, onClick: () => showCode({ ip }, true) },
            glyph('qr'), div('fill', ip), glyph('next', 14)))))
        return div('stack', sub('已启用 ' + addresses.length + ' 个地址。请让手机和电脑处于同一局域网。'),
          !!data.lanOptions?.length && btn('选择连接地址', () => go('network'), 'quiet', 'wifi'),
          data.dedicated && !data.quickPair ? h(React.Fragment, null,
            input('name', '新设备备注', { placeholder: '留空将优先显示手机型号', maxLength: 40 }),
            btn('创建设备密钥并显示配对码', () => showCode({ create: true, name: form.name }), 'primary', 'qr'),
            !!data.keys.length && section('复用已有设备密钥', ...data.keys.map((key, i) => h('button', { type: 'button', className: 'row', key: key.id, disabled: !!busy,
              onClick: () => showCode({ keyId: key.id }) }, glyph('phone'), div('fill', key.note || '设备 ' + (i + 1)), glyph('qr'))))) :
          btn('显示配对码', connect, 'primary', 'qr'),
          btn('下载 Android App', downloadApp),
          data.local && btn('检查局域网连接', () => go('doctor', { parent: 'pair' }), 'quiet', 'doctor'))
      }
      function device() {
        const d = data.devices?.find(entry => entry.id === state.device.id) || state.device
        const key = data.keys?.find(k => k.id === d.keyId)
        return div('stack', div('note', h('b', null, d.name), sub([deviceType[d.kind], authLabel[d.authType], d.model !== d.name && d.model, d.ip].filter(Boolean).join(' · ')), sub('上次连接 ' + when(d.lastSeen))),
          div('box', detail('首次连接', when(d.firstSeen)), detail('请求次数', d.requests), detail('认证失败', d.failures),
            detail('实时连接', d.realtime ? '已建立' : '暂无活动'),
            key && row('key', '独立设备密钥', key.note || '查看详情', () => openKey(key))),
          input('name', '设备备注', { maxLength: 40, placeholder: d.model || '留空使用默认名称' }),
          btn('保存备注', () => mutate('rename', { id: d.id, name: form.name || '' }, () => go('home', { info: '已保存设备备注。' })), 'primary'),
          state.confirm === d.id ? div('note stack', '断开当前会话后，手机仍可再次连接。',
            btn('确认断开', () => mutate('disconnect', { id: d.id }, () => go('home', { info: '已请求断开连接。' })))) :
          btn('断开连接', () => change({ confirm: d.id })))
      }

      function gateway() {
        const latest = data.latest || {}
        const startup = state.startup
        const confirm = state.confirm
        const act = action => mutate(action, { confirm: true }, () => change({ info: '操作完成，正在核对网关状态。', confirm: null }))
        return div('stack',
          div('note', h('b', null, '本机网关 · ' + gatewayStatus),
            data.running && sub(data.hostname + ' · 端口 ' + data.port + ' · 已运行 ' + (data.uptime < 60 ? '不足 1 分钟' : Math.floor(data.uptime / 60) + ' 分钟'))),
          div('box',
            detail('DSH 插件', data.pluginVersion ? 'v' + data.pluginVersion : '未知'),
            detail('运行中的网关', data.gatewayVersion ? 'v' + data.gatewayVersion : '未获取'),
            detail('DSH 连接', !data.running || typeof data.upstream !== 'boolean' ? '未知' : data.upstream ? '已连接' : '未连接'),
            detail('最新正式版', latest.version ? 'v' + latest.version + (latest.newer ? ' · 可更新' : '') : '尚未获取')),
          mismatch && div('note alert', '插件和运行中的网关版本不同。更新插件后，请重启网关以加载随包版本。'),
          sub(latest.error ? '检查更新失败，已保留上次结果。' : latest.checkedAt ? '上次检查 ' + when(latest.checkedAt)
            : '网关启动后检查更新，之后每 6 小时检查一次。'),
          div('line', btn('检查更新', () => mutate('checkUpdates', {}, result =>
            change({ info: result.latest.error ? '无法连接更新源，请稍后重试。' : result.latest.newer ? '可更新至 v' + result.latest.version : '没有更新的正式版。' })), '', 'refresh', !data.running),
            btn('查看发布说明', () => window.open(releases, '_blank', 'noopener,noreferrer'), 'quiet')),
          latest.newer && sub('在 DSH 插件管理中更新 DSH Remote，然后重启网关。'),
          data.running && div('line note', div('fill', '登录系统时启动网关',
            sub(!startup ? '正在读取…' : startup.unavailable ? '暂时无法读取，请刷新' : !startup.supported ? '当前系统不支持' : startup.repair ? '自启文件缺失' : startup.problem ? '自启配置异常，请检查系统权限' : startup.enabled ? '已开启' : '已关闭')),
            startup?.repair && btn('修复自启', () => mutate('setStartup', { enabled: true }, value => change({ startup: value }))),
            startup?.supported && !startup.problem && btn(startup.enabled ? '关闭自启' : '开启自启', () =>
              mutate('setStartup', { enabled: !startup.enabled }, value => change({ startup: value })))),
          data.running ? (confirm ? div('note alert stack',
            confirm === 'stop' ? '停止后所有远控设备将断开，需在电脑上重新启动网关。' : '重启会暂时断开所有远控设备。',
            div('line', btn('取消', () => change({ confirm: null })), btn(confirm === 'stop' ? '确认停止' : '确认重启', () => act(confirm)))) :
            div('line', btn('重启网关', () => change({ confirm: 'restart' })), btn('停止网关', () => change({ confirm: 'stop' })))) :
            !data.authError && !data.reachable && !data.unknown && btn('启动网关', () => act('start'), 'primary'))
      }
      function openKey(k) {
        go('key', { selected: k.id, form: { name: k.note }, parent: page === 'device' ? 'device' : 'keys' })
      }
      function credential(id) {
        return div('line', verify('reveal', id ? '显示设备密钥' : '显示共享令牌', '仅在安全的电脑上查看，不要向他人展示。',
          () => run('submit', 'copyAccess', { id, confirm: true, dedicated: data.dedicated }, result => {
            if (!document.hidden && current.current.page === page)
              change({ secret: { type: 'key', text: result.credential, until: Date.now() + 60000 } })
          })), verify('copy', id ? '复制设备密钥' : '复制共享令牌',
          '剪贴板中的凭证可以访问这台电脑。请仅粘贴到自己的受信设备，使用后清空剪贴板。', () =>
            run('submit', 'copyAccess', { id, confirm: true, dedicated: data.dedicated }, result => {
              if (!document.hidden) copy(result.credential, '已复制私密凭证。')
            }), false, 'quiet'))
      }
      function keys() {
        const mode = data.dedicated
        const enabled = data.keysSupported && data.local
        return div('stack',
          div('note stack', div('', h('b', null, mode ? '独立设备密钥' : '共享令牌'),
            sub(mode ? '每台设备单独配对，可随时撤销某台设备的访问。' : '多台设备共用同一令牌。轮换后所有使用它的设备都要重新连接。')),
            enabled ? verify('mode', mode ? '切换为共享令牌' : '启用独立密钥',
              '切换会立即断开远控设备、关闭限时配对。' + (mode ? '已有独立密钥会保留，切换回来可复用。' : '原共享令牌将不能用于远控。'),
              () => mutate('keyMode', { dedicated: mode, enabled: !mode, confirm: true }, () => change({ info: '已切换，请重新配对设备。' }))) :
              sub(data.local ? '当前网关不支持切换密钥。' : errors.FORBIDDEN)),
          !mode && data.local && !!data.inactiveKeys?.length && h('details', null, h('summary', null, '已停用密钥的扩展授权'),
            div('stack', sub('共享模式下可以检查并撤销先前的扩展授权。'),
              ...data.inactiveKeys.map(k => btn(k.note || k.id, () => openPackages(k))))),
          mode ? h(React.Fragment, null,
            !!data.keys.length && section('已保存的密钥', ...data.keys.map((k, i) =>
              h('button', { key: k.id, type: 'button', className: 'row nav', disabled: !!busy, onClick: () => openKey(k) },
                glyph('key', 18), div('fill', k.note || '设备 ' + (i + 1), sub(k.lastUsed ? '上次使用 ' + when(k.lastUsed) : '尚未使用'),
                  k.expiresAt && sub(k.expiresAt <= Date.now() ? '已过期' : new Date(k.expiresAt).toLocaleDateString() + ' 到期')),
                sub(k.readOnly ? '主机状态只读' : '读写'), glyph('next', 14)))),
            enabled && div('stack', input('name', '新密钥备注', { placeholder: '例如 工作手机', maxLength: 40 }),
              h('label', { className: 'line' }, h('input', { type: 'checkbox', checked: !!form.readOnly,
                onChange: e => change({ form: { ...form, readOnly: e.target.checked } }) }), '主机状态只读'),
              sub('只读会限制队列和定时任务的修改，仍允许发送会话消息。'),
              input('keyDays', '有效天数（1–365，留空长期有效）', { type: 'number', min: 1, max: 365 }),
              btn('添加设备密钥', () => mutate('createKey', { dedicated: true, name: form.name || '', readOnly: !!form.readOnly,
                ...(form.keyDays ? { days: Number(form.keyDays) } : {}) },
                () => change({ form: {}, info: '已添加。点击密钥可显示配对码。' })), 'primary', 'plus'))) :
            div('stack', btn('显示配对码', connect, 'primary', 'qr'), data.local && credential(), data.local && privateValue(),
              data.sharedLocked ? sub('共享令牌由环境变量提供，无法在此轮换。') :
              data.local && verify('rotate', '轮换共享令牌', '旧令牌立即失效，所有远控设备需要重新扫码。', () =>
                mutate('rotateShared', { dedicated: false, confirm: true }, () => change({ info: '共享令牌已更新。', secret: null })), false, 'danger')))
      }
      function key() {
        const selected = data.keys.find(k => k.id === state.selected)
        if (!selected) return div('note', errors.KEY_REQUIRED)
        const expired = selected.expiresAt && selected.expiresAt <= Date.now()
        const act = (action, args, message) => mutate(action, { dedicated: true, id: selected.id, confirm: true, ...args },
          () => action === 'revokeKey' ? go('keys', { info: message }) : change({ info: message, secret: null }))
        return div('stack', div('note', h('b', null, selected.note || '独立密钥'), sub('上次使用 ' + when(selected.lastUsed))),
          expired ? sub('密钥已过期，请新建设备密钥后重新配对。') : div('line', btn('显示配对码', () => { go('pair', { parent: 'key' }); showCode({ keyId: selected.id }) }, 'primary', 'qr', !addresses.length || data.localOnly),
            data.local && credential(selected.id)),
          data.local && !expired && privateValue(),
          data.local && h(React.Fragment, null,
            btn('扩展授权', () => openPackages(selected)),
            input('name', '密钥备注', { maxLength: 40 }),
            btn('保存备注', () => act('keyNote', { name: form.name || '' }, '已更新密钥备注。')),
            section('主机状态权限', detail('队列和定时任务', selected.readOnly ? '只读' : '读写')),
            sub('只读限制对队列和定时任务的修改。此权限不限制会话消息。'),
            verify('access', selected.readOnly ? '允许修改' : '改为只读', '确认更改这台设备的主机状态权限？',
              () => act('keyAccess', { readOnly: !selected.readOnly }, '权限已更新。')),
            !expired && verify('rotate', '轮换密钥', '旧密钥立即失效，使用该密钥的设备需要重新扫码。', () => act('rotateKey', {}, '密钥已更新，请重新配对。')),
            verify('revoke', '撤销密钥', '撤销后立即断开该设备。此操作无法撤销。', () => act('revokeKey', {}, '已撤销设备密钥。'), false, 'danger')))
      }
      function lan() {
        const value = state.lan
        const set = enabled => mutate('setLan', { enabled }, result => change({ lan: document.hidden ? null : result }))
        return div('stack', sub('在 Android 上搜索同一 Wi-Fi 下的电脑，选中这台主机后输入限时码。配对成功或 10 分钟后自动关闭。'),
          sub('限时码只用于这次验证。验证通过后，网关自动给手机签发独立密钥，方便下次连接，也能单独撤销。'),
          !data.dedicated ? div('note stack', '当前使用共享令牌。限时配对需要开启独立密钥，切换后原设备需要重新配对。',
            btn('直接扫码配对', connect, 'primary', 'qr'), btn('管理访问密钥', () => go('keys'))) :
          !value ? sub('正在读取配对状态…') : value.enabled ? div('hero stack',
            h('b', null, '开放至 ' + when(value.expiresAt)),
            value.passcode ? h('span', { className: 'value' }, value.passcode) : sub('限时码只显示一次。需要新码时，请关闭后重新开放。'),
            btn('关闭配对', () => set(false))) :
            btn('开放 10 分钟配对', () => set(true), 'primary', 'radar'),
          btn('改用扫码配对', connect, '', 'qr'))
      }
      function port() {
        const next = Number(form.port)
        const valid = Number.isInteger(next) && next > 0 && next < 65536 && next !== data.configuredPort
        return div('stack',
          accessWarning(),
          div('box', detail('当前监听', data.running ? data.host + ':' + data.port : '网关未运行'),
            detail('配置端口', data.configuredPort || '未知')),
          data.portLocked ? sub(data.local ? errors.PORT_LOCKED : errors.FORBIDDEN) :
          h(React.Fragment, null, input('port', '新端口', { type: 'number', min: 1, max: 65535, step: 1, placeholder: '1 – 65535',
            onChange: e => change({ confirm: null, form: { port: e.target.value } }) }),
            sub('修改后，已有手机可能需要重新扫码。请同时核对防火墙与登录自启。'),
            verify('port', '保存端口', '切换到端口 ' + next + ' 会断开已连接设备，运行中的网关将重新启动。', () =>
              mutate('setPort', { previous: data.configuredPort, port: next, confirm: true }, result =>
                change({ form: {}, info: '已保存端口 ' + result.port + (result.running ? '，网关已连接。' : '，请检查网关是否启动。') })), !valid, 'primary')))
      }
      function checkLan(item) {
        const now = current.current
        if (now.page !== 'doctor' || !now.data?.local || !now.data.running || now.data.localOnly || now.busy || document.hidden) return
        const action = !item ? 'lanCheck' : item.status === 'permission' ? 'lanInspect' : 'lanAllow'
        cancel('panel')
        change({ lanReport: null, confirm: null, error: '', lanTask: item ? '请在系统窗口授权，完成后将核对规则…' : '正在检查监听地址和入站规则…' })
        const payload = { excluded: now.excluded, ...(item ? { ticket: item.ticket, confirm: true } : {}) }
        return run(item ? 'submit' : 'panel', action, payload, result => {
          if (current.current.page !== 'doctor' || !current.current.data?.local) return
          if (result.port && result.port !== current.current.data.port) return fail(Error('LAN_CHANGED'))
          change({ lanReport: result })
        }).finally(() => {
          if (!requests.current.panel && current.current.page === 'doctor') change({ lanTask: '' })
        })
      }
      const firewallText = {
        missing: '未发现匹配的放行规则', allowed: '已有相关放行规则', off: '防火墙未开启', managed: '由组织管理',
        blocked: '系统阻止所有入站', conflict: '发现相关阻止规则', permission: '需要权限查看规则',
        listener: '此地址未响应', unknown: '无法判定规则', unsupported: '请手动检查防火墙',
        noAgent: '无法获得系统授权', cancelled: '已取消授权', failed: '系统操作失败',
        runtimeOnly: '规则已生效，未确认持久保存', unverified: '未能核实规则'
      }
      function lanCard(item) {
        const { ip, name, cidr, profile, engine, ticket, applied } = item
        const inspect = item.status === 'permission'
        const ok = applied || ['allowed', 'off'].includes(item.status)
        const scope = [engine, ({ Private: '专用网络', Public: '公用网络', Domain: '域网络' })[profile] || profile].filter(Boolean).join(' · ')
        const hint = {
          missing: '防火墙可能拦截了手机的请求。请先核对手机和这张网卡是否在同一网络。',
          conflict: '请在系统中核对阻止规则的范围。新增允许规则可能无效。',
          listener: '先检查网关的监听地址和端口，再尝试放行。',
          blocked: '请在系统中检查是否启用了阻止所有传入连接。',
          permission: item.saved ? '已找到保存的放行规则。需要授权才能核对当前是否生效。' : '仅查看规则，系统可能要求管理员验证。',
          noAgent: '请在图形桌面检查 polkit 授权服务，或请管理员手动处理。',
          runtimeOnly: '可先扫码验证。重启后可能失效，请管理员检查永久配置。',
          unverified: '操作可能已生效。请重新检查后再决定是否重试。',
          failed: '请检查管理员权限及网络策略，然后重新检查。'
        }[item.status]
        const confirm = '只在可信局域网继续。将长期允许 ' + cidr + ' 访问 ' + ip + ' 的 TCP ' + data.port +
          '（' + scope + '）。相同网络配置下也会生效。' + (engine === 'Windows' ? '请在 Windows 授权窗口确认。' : '系统可能分次请求授权。')
        return h('div', { className: 'row', key: ip }, div('fill stack lan-check',
          div('line', h('b', null, name), status(applied ? '已放行并核对' : firewallText[item.status], ok ? 'online' : 'attention')),
          h('span', { className: 'address' }, ip + ':' + data.port),
          sub([scope, cidr, item.status !== 'listener' && '本机访问正常'].filter(Boolean).join(' · ')),
          applied ? sub('请用同一网络的手机重新扫码，确认电脑能收到请求。') : hint && sub(hint),
          ticket && (inspect ? btn('授权查看规则', () => checkLan(item)) :
            verify(ticket, '放行 TCP ' + data.port, confirm, () => checkLan(item), false, 'primary'))))
      }
      function doctor() {
        const ready = data.running
        const stats = data.runtime || {}
        const online = (data.devices || []).filter(d => d.online)
        const network = ready && !data.localOnly && addresses.length > 0
        const lan = data.local && ready && !data.localOnly && state.lanReport
        const adapters = lan?.adapters || []
        const summary = [...new Set(adapters.map(a => firewallText[a.status]))].join('、')
        const manual = { external: '当前使用外部网关，请在网关所在电脑检查。', noLan: '未找到已启用且可安全识别的本机私网网卡。请核对监听地址、网段和网卡选择。',
          unsupported: '当前系统需要手动检查防火墙。' }[lan?.reason]
        const checks = [
          ['网关', ready, gatewayStatus],
          ['DSH 服务', !!data.upstream, !ready || data.upstream == null ? '待确认' : data.upstream ? '已连接' : '未连接'],
          ['局域网地址', network, network ? addresses.length + ' 个可用地址' : data.localOnly ? '仅监听本机' : '暂无可用地址'],
          ['远控连接', online.length > 0, online.length + ' 条在线'],
          ['实时连接', stats.mux && stats.host, !ready ? '待确认' : '会话 ' + (stats.mux ? '已连接' : '等待中') + ' · 主机 ' + (stats.host ? '已连接' : '等待中')],
        ]
        if (relay?.configured) checks.push(['云中转', ['online', 'connected'].includes(relay.phase), relayPhase[relay.phase] || '待确认'])
        const report = ['DSH Remote ' + (data.pluginVersion || ''), '网关版本 ' + (data.gatewayVersion || '未知'),
          ...checks.map(([title, ok, text]) => title + ' · ' + text), '防火墙 · ' + (summary || manual || '待检查'),
          '系统 ' + (stats.platform || '未知') + ' · 端口 ' + (data.port || data.configuredPort || '未知')].join('\n')
        const guide = stats.platform === 'win32' ? '在 Windows 防火墙中检查专用网络下的入站规则。' :
          stats.platform === 'darwin' ? '在系统设置的网络与防火墙选项中检查 Node.js 的入站权限。' : '请检查系统防火墙的入站规则。'
        return div('stack',
          div('line', div('fill', h('b', null, '局域网直连' + (ready ? ' · TCP ' + data.port : '')),
            sub('每个网关端口单独生效，其他实例的放行规则不通用。')), btn('重新检查', () => refresh(true), '', 'refresh')),
          !busy && state.lanTask && h('div', { role: 'status' }, state.lanTask),
          !!adapters.length && div('box', ...adapters.map(lanCard)),
          !ready ? btn('查看网关', openGateway) : div('note stack',
            manual && h('b', null, manual),
            sub(network ? '用同一 Wi-Fi 的手机打开下方地址。若打不开，请检查访客网络、设备隔离或 VPN。电脑自测和中转在线都不能证明手机可达。' : '请核对网卡和监听地址。'),
            network && div('value', 'http://' + (adapters.find(a => a.applied)?.ip || adapters[0]?.ip || addresses[0]) + ':' + data.port),
            !state.lanTask && (!adapters.length || adapters.some(a => ['unsupported', 'unknown'].includes(a.status))) && sub(guide + '仅在可信网络检查 TCP ' + data.port + '。'),
            div('line', network && btn('配对手机', connect, 'primary', 'qr'), btn('查看连接地址', () => go('network')))),
          div('box', ...checks.map(([name, ok, text]) => div('row', div('fill', name), status(text, ok ? 'online' : 'attention')))),
          div('line',
            btn('复制诊断', () => copy(report, '诊断已复制，未包含密钥、设备名称或 IP。'), '', 'copy'),
            btn('带上诊断去反馈', () => {
              const draft = state.feedback || {}
              const message = draft.message || ''
              const next = message.includes(report) ? message : [message, report].filter(Boolean).join('\n\n')
              if (next.length > 20000) return change({ error: '反馈草稿长度不足以附加诊断，请先精简内容。' })
              go('feedback', { parent: 'doctor', feedback: { type: 'bug', ...draft, message: next }, info: '已将诊断放入草稿。请补充问题，核对后再提交。' })
            }, 'quiet')),
          data.local && btn('发起 AI 排障', openDiagnosis, '', 'doctor'),
          h('details', null, h('summary', null, 'AI 排查问题'),
            div('stack', sub('将以下摘要和只读排查指令复制到 DSH 对话中。可自行补充现象，确认后再发送。'),
              div('note msg', report),
              btn('复制排查指令', () => copy(['/dsh-remote-doctor', '请只读检查当前安装的 DSH Remote 插件、网关和连接，不修改配置、不重启、不读取密钥。请先向我确认故障现象。', report].join('\n\n'),
                '已复制，请粘贴到 DSH 对话中审阅。'), '', 'copy'))))
      }
      function usage() {
        const r = data.runtime
        const days = state.usage?.days
        const total = day => day.input + day.output + day.read + day.written
        const max = Math.max(1, ...(days || []).map(total))
        const fmt = n => n.toLocaleString('zh-CN')
        return div('stack', div('box', detail('网关运行时间', data.uptime < 60 ? '不足 1 分钟' : fmt(Math.floor(data.uptime / 60)) + ' 分钟'),
          detail('收到请求', fmt(r.requests)), detail('认证失败', fmt(r.failures)), detail('远控设备', data.devices.length + ' 台')),
          days ? section('近 7 天 Token 用量 · 北京时间', ...days.slice().reverse().map(d =>
            h('div', { className: 'row', key: d.date }, div('fill',
              div('line', div('fill', d.date), h('b', null, fmt(total(d)))),
              div('bar', h('div', { style: { width: (total(d) / max * 100) + '%' } })),
              sub('输入 ' + fmt(d.input) + ' · 输出 ' + fmt(d.output) + ' · 缓存读写 ' + fmt(d.read + d.written)))))) :
          sub(error ? '未获取到用量数据。' : '正在读取本机统计…'),
          sub('请求数和认证失败数从本次启动开始统计，包含管理请求。Token 用量以本机网关记录为准。'))
      }
      async function importFile(event) {
        const file = event.target.files[0]
        event.target.value = ''
        if (!file) return
        try {
          if (file.size > 4096) throw Error()
          const activation = JSON.parse(await file.text())
          if (!activation || activation.type !== 'dsh-remote-relay-activation' || activation.version !== 1) throw Error()
          if (current.current.page === 'relay' && !document.hidden) change({ confirm: 'import', activation, error: '' })
        } catch { fail(Error('INVALID_FILE')) }
      }
      function relayAccess() {
        if (!relay || relay.configured) return null
        if (relay.pending) {
          const { id, expires } = relay.pending
          const decide = action => mutate(action, { id, confirm: true }, () => change({ info: action === 'approveFile' ? '已确认绑定。' : '已拒绝请求。' }))
          return div('note stack', h('b', null, '手机请求绑定中转'), sub('请核对操作是否由本人发起。请求有效期至 ' + when(expires)),
            div('line', verify('approve-' + id, '绑定此电脑', '这项申请将绑定到当前电脑。', () => decide('approveFile')),
              btn('拒绝请求', () => decide('rejectFile'), 'danger')))
        }
        if (!relay.canImport && !(relay.legacy && data.local)) return null
        return h(React.Fragment, null,
          relay.legacy && data.local && verify('legacy', '导入旧配置', '将沿用本机旧版中转配置。', () =>
            mutate('importLegacy', { confirm: true }, () => change({ info: '已导入原中转配置。' }))),
          relay.canImport && h('details', null, h('summary', null, '导入云中转激活文件'),
            div('stack', field('选择本机激活文件', { type: 'file', onChange: importFile }),
              state.confirm === 'import' && state.activation && div('note stack', '确认使用此文件绑定当前电脑？',
                sub('激活文件有效期至 ' + when(state.activation.expiresAt)),
                div('line', btn('取消', () => change({ activation: null, confirm: null })), btn('确认导入', () => {
                  change({ activation: null, confirm: null })
                  mutate('importFile', { file: state.activation, confirm: true }, () => change({ info: '已导入激活文件。' }))
                }, 'primary'))))))
      }
      function encrypted() {
        if (!relay?.canManageDevices || !relay.encryptedAllowed || !relay.configured) return div('note', errors.FORBIDDEN)
        const devices = state.encrypted?.devices
        const act = (action, args = {}) => mutate(action, { ...args, confirm: true }, result => {
          change({ encrypted: { devices: result.devices }, form: {}, info: '已保存，请等待中转重新连接。' })
          if (result.pairing) {
            const url = URL.createObjectURL(new Blob([JSON.stringify(result.pairing, null, 2)], { type: 'application/json' }))
            const a = document.createElement('a')
            a.href = url
            a.download = 'dsh-remote-device-' + result.pairing.deviceId + '.json'
            a.click()
            setTimeout(() => URL.revokeObjectURL(url), 10000)
            change({ info: '已请求下载私密配对文件。请核对下载结果，未保存成功时可撤销对应设备。' })
          }
        })
        const days = Number(form.days ?? 30)
        return div('stack', div('note', h('b', null, relay.encrypted ? '已开启端到端加密' : '当前使用普通 HTTPS'),
          sub('仅管理公网设备，局域网访问密钥独立管理。变更设备会暂时断开中转。')),
          !relay.encrypted && verify('enable', '开启加密', '旧公网入口将停止使用，手机需要重新配对。', () => act('enableEncrypted')),
          devices?.length ? section('公网设备', ...devices.map(d =>
            h('div', { className: 'row', key: d.id }, div('fill', d.name,
              sub(d.active ? (d.used ? '已通过公网访问' : '等待首次访问') + ' · 有效至 ' + when(d.expires) : d.revoked ? '已撤销' : '已到期')),
              d.active && verify(d.id, '撤销', '这台设备将断开，需要重新配对。', () => act('revokeEncrypted', { id: d.id }), false, 'danger')))) :
          sub(devices ? '暂无中转设备。' : '正在读取公网设备…'),
          relay.encrypted && h('details', null, h('summary', null, '手动创建加密配对文件'),
            div('stack', input('name', '设备名称', { maxLength: 80 }),
              input('days', '有效期（1 至 30 天）', { value: form.days ?? '30', type: 'number', min: 1, max: 30 }),
              verify('export', '创建并下载', '文件含有私密凭证，请仅传给目标设备。', () => act('createEncrypted', { name: form.name, days }),
                !form.name?.trim() || !Number.isInteger(days) || days < 1 || days > 30))),
          verify('rotate', '重置主机身份', '所有公网加密设备立即失效，都需要重新配对。此操作无法撤销。', () => act('rotateIdentity'), false, 'danger'))
      }
      function restore() {
        return div('stack', sub('在手机的云中转办理页选择「备份查询凭证」，粘贴到这里。验证通过后会保存在这台电脑上。'),
          input('restore', '查询凭证', { type: 'password', autoComplete: 'off', spellCheck: false, maxLength: 72 }),
          application?.id && sub('恢复后将切换当前申请。请先备份原凭证。'),
          btn('验证并保存', () => sponsor('restore', { code: form.restore }, () => go('relay', { info: '申请已恢复。' })), 'primary', null, !form.restore))
      }
      function submitApplication(e) {
        e.preventDefault()
        const file = e.currentTarget.elements.proof.files[0]
        if (!file || file.size > 2 * 1024 * 1024 || !/^image\/(png|jpeg|webp)$/.test(file.type)) return fail(Error('INVALID_SCREENSHOT'))
        const reader = new FileReader()
        reader.onerror = () => fail(Error('INVALID_SCREENSHOT'))
        reader.onload = () => {
          if (!visible.current || current.current.page !== 'relay' || current.current.application?.id !== application.id) return
          sponsor('submit', { amount: form.amount, email: (form.email ?? application.email).trim(),
            notifyEmail: !!form.notifyEmail, screenshot: reader.result }, () => change({ info: '提交成功，请等待审核。' }))
        }
        reader.readAsDataURL(file)
      }
      const money = cents => '¥' + (cents / 100).toFixed(2)
      const planTitle = { begin: '开通云中转', renew: '续费云中转', addon: '历史订单' }
      function choosePlan(action) {
        const pending = action === 'renew' ? application?.renewalPending : action === 'addon' && application?.addonPending
        if (pending) return sponsor(action, { recover: true })
        sponsor('config', {}, config => go('plans', { parent: 'relay', config, orderAction: action, orderOwner: application?.id }))
      }
      function plans() {
        const { config, orderAction: action } = state
        const renew = action === 'renew'
        const count = form.periods || 1
        const limit = renew ? application?.renewalPeriods : config.maxPeriods
        if (!config.accepting || config.serviceOrders && config.priceCents !== 500)
          return div('note', config.accepting ? '价格暂时无法确认，请稍后重试。' : errors.CLOSED)
        if (state.orderOwner !== application?.id || (renew && (!application?.renewable || application.renewalPending)) || count > limit)
          return div('note stack', errors.ORDER_CHANGED, btn('返回云中转', () => go('relay')))
        const packs = Array(count).fill(0)
        function select(key, label, value, min, max, describe) {
          return h('label', { key, className: 'row choice' }, h('span', { className: 'fill' }, label),
            h('select', { value, 'aria-label': label, disabled: !!busy, onChange: e =>
              change({ form: { ...form, [key]: Number(e.target.value) } }) },
            Array.from({ length: max - min + 1 }, (_, i) => h('option', { key: i, value: i + min }, describe(i + min)))))
        }
        const ordered = config.serviceOrders
        return div('stack',
          action !== 'begin' && div('note', h('b', null, '服务申请 ' + application.id),
            sub((application.expiresAt ? '当前有效期至 ' + when(application.expiresAt) + '。' : '') +
              '审核通过后沿用原主机和公网地址。')),
          ordered ? div('stack',
            sub('每份资格 5 元 / 服务月，可同时开启 3 台主机，流量不限。'),
            div('box', select('periods', renew ? '续费时长' : '开通时长', count, 1, limit, n => n + ' 个服务月')),
            div('line', div('fill', '预计合计'), h('strong', null, money(count * config.priceCents)))) :
            sub('赞助金额最低 ' + config.minimumYuan + ' 元，付款后填写实付金额。'),
          btn('生成订单', () => sponsor(action, { serviceOrders: ordered, priceCents: config.priceCents, ...(ordered ? { packs } : {}) },
            () => go('relay', { info: '请核对订单金额和服务期，付款后记得提交。' })), 'primary'),
          sub('生成订单后，请填写邮箱再查看付款码。' + (application?.bound ? '从这台主机可继续办理。' : '查询凭证自动保存在这台电脑。')))
      }
      function orderDetail(order) {
        const addon = order.kind === 'packs'
        return div('stack',
          div('line', div('fill', addon ? '历史订单' : (order.kind === 'renew' ? '续费' : '开通') + ' · ' + order.periods.length + ' 个服务月'),
            h('b', null, money(order.amountCents))),
          div('box', order.periods.map((p, i) => h('div', { key: i, className: 'row' },
            div('fill', addon ? '本期' : '第 ' + (i + 1) + ' 个服务月', p.startsAt && p.expiresAt ? sub(when(p.startsAt) + ' 至 ' + when(p.expiresAt)) : null),
            null))),
          order.status === 'approved' && order.kind === 'renew' && sub('已续费，原主机和公网地址继续使用。'))
      }
      function draft() {
        const order = application
        const email = form.email ?? order.email ?? ''
        const valid = email.trim().length <= 254 && /^[^\s@<>\x00-\x1f]+@[^\s@<>\x00-\x1f]+\.[^\s@<>\x00-\x1f]+$/.test(email.trim())
        function viewPayment() {
          if (!valid) return fail(Error('INVALID_EMAIL'))
          const started = Date.now()
          sponsor('payment', { amountCents: order.amountCents, email: email.trim() }, r => {
            if (document.hidden || current.current.page !== 'relay' || current.current.application?.id !== order.id) return
            const paymentEnd = started + r.remaining
            if (paymentEnd <= Date.now()) return fail(Error('APPLICATION_EXPIRED'))
            change({ payment: r.image, paymentEnd, paymentLocal: !r.contactSaved, form: { ...form, email: email.trim() } })
          })
        }
        return h('form', { className: 'stack', key: order.id, onSubmit: submitApplication },
          div('note alert', h('b', null, '尚未提交 · ' + when(order.reservedUntil) + ' 前有效'),
            sub('已付款可直接在下方上传截图并提交。请勿重复付款。')),
          field('联系邮箱', { type: 'email', required: true, maxLength: 254, value: email, placeholder: '用于核对本次付款和联系你',
            autoComplete: 'email', disabled: !!busy, onChange: e => change({ payment: '', form: { ...form, email: e.target.value } }) }),
          !valid && !!email && sub('请填写完整的邮箱地址。'),
          state.payment ? div('stack', h('img', { alt: '云中转付款码', src: state.payment, className: 'code', style: { objectFit: 'contain' } }),
            state.paymentLocal && sub(order.bound ? '本次邮箱暂留在当前页面，提交申请后才会发送。' : '邮箱暂存在这台电脑，提交申请后才会发送。'),
            h('b', null, '付款备注请填写 ' + order.id),
            sub('付款完成后，请回来提交截图。'),
            btn('我已付款，去提交', () => {
              change({ payment: '' })
              root.current?.querySelector('input[name="proof"]')?.focus()
            }, 'primary')) :
            div('stack', sub('查看付款码时会保存本单邮箱，供运营核对付款。'),
              btn('保存邮箱并查看付款码', viewPayment, '', 'qr', !valid)),
          !order.amountCents && input('amount', '实付金额（元）', { required: true, type: 'number', min: 1, step: '0.01' }),
          field('付款截图（2 MB 以内）', { required: true, name: 'proof', type: 'file', accept: 'image/png,image/jpeg,image/webp' }),
          h('label', { className: 'line' }, h('input', { type: 'checkbox', checked: !!form.notifyEmail, onChange: e =>
            change({ form: { ...form, notifyEmail: e.target.checked } }) }), '也通过邮件接收通知'),
          h('button', { type: 'submit', className: 'primary', disabled: !!busy || !valid }, '提交审核'))
      }
      function cloud() {
        const a = application
        const cfg = state.config
        const assigned = data.local && state.tree?.billing?.manual && state.tree.billing.services?.some(g => g.active && g.seats.some(s => s.host === state.tree.host))
        const showApplication = !a?.bound && (!a?.id || ['expired', 'revoked', 'rejected'].includes(a.status) && !a.renewable && !a.parent)
        const host = div('stack',
          div('note stack', h('b', null, relay?.configured ? '已绑定这台电脑 · ' + (relayPhase[relay.phase] || service)
            : relay ? '这台电脑尚未绑定云中转' : '无法读取网关中转状态'),
            !!relay?.expiresAt && sub('主机有效期至 ' + when(relay.expiresAt)),
            relay?.publicUrl && div('line', div('fill', sub('公网地址'), relay.publicUrl), btn('复制地址', () => copy(relay.publicUrl, '已复制公网地址。'))),
            relay?.enabled && sub(relayHint),
            relay?.configured && (relay.enabled && state.confirm !== 'disableRelay' ?
              btn('暂停本机中转', () => change({ confirm: 'disableRelay' })) :
              div('line', relay.enabled && btn('取消', () => change({ confirm: null })),
                btn(relay.enabled ? '确认暂停本机中转' : '恢复本机中转', () => mutate('setRelay', { enabled: !relay.enabled }, () => change({ confirm: null }))))),
            assigned && sub('暂停保留名额。要换机，请在「主机分配」中关闭这台主机的开关。'),
            !assigned && relay?.configured && detail(relay.monthly ? '本期流量' : '今日流量', usageText(relay.used)),
            relay?.encrypted && sub('已启用端到端加密'),
            relay?.enabled && relay.publicUrl && !!addresses.length && !data.localOnly && btn('配对手机', connect, '', 'qr')),
          relayAccess(),
          relay && !relay.configured && h('details', null, h('summary', null, '已有中转密钥'),
            div('stack', field('个人中转密钥', { type: 'password', autoComplete: 'off', maxLength: 128, value: form.key || '',
              onChange: e => change({ form: { ...form, key: e.target.value } }) }),
              sub('绑定此电脑后，请在同一局域网扫码。手机会单独确认公网连接。'),
              btn('绑定此电脑', () => mutate('relayKey', { key: form.key }, () => change({ form: { ...form, key: '' }, info: '已绑定，请在手机上确认公网连接。' })), '', null, !form.key?.trim()))))
        const pending = a?.status === 'draft' || a?.status === 'submitted'
        return div('stack',
          data.local && state.tree?.configured && div('stack', upgradeReview(state.tree), privateValue(), allocation(state.tree)),
          data.local && div('box', row('key', '我的设备', '授权与办理', () => go('owner', { parent: 'relay' }),
            '管理设备权限与多台电脑的服务')),
          !pending && host,
          !!data.local && !assigned && !!relay?.configured && !a?.bound && div('stack',
            btn('通过本机续费', () => sponsor('host'), !a?.id ? 'primary' : '', 'cloud'),
            sub('自动匹配这台主机的中转服务，无需查询凭证。原申请的邮箱、留言和密钥保持私密。')),
          a?.id && div('stack',
            div('line', div('fill', h('b', null, a.bound && !a.parent ? '已关联主机服务' : appPhase[a.status] || '正在查询进度…'), sub('申请编号 ' + a.id)),
              a.bound ? btn('退出办理', () => sponsor('status', { bound: null })) : btn('备份查询凭证', () => sponsor('backup', {}, async r => {
                try { await navigator.clipboard.writeText(r.code); change({ info: '已复制私密凭证，请妥善保存，不要分享。' }) }
                catch { fail(Error('CLIPBOARD')) }
              }), 'quiet')),
            sub((a.bound ? '本次授权仅用于续费，30 分钟后失效。' : '查询凭证已保存在这台电脑。') + (a.expiresAt ? '服务有效期至 ' + when(a.expiresAt) : '')),
            !!a.note && div('note', a.note),
            !!a.amountCents && (pending ? orderDetail(a) :
              h('details', null, h('summary', null, '订单明细 · ' + money(a.amountCents)), orderDetail(a))),
            a.status === 'draft' && draft(),
            a.status === 'submitted' && sub('已提交，等待审核。进度会自动更新，请勿重复付款。'),
            !a.bound && a.status === 'approved' && a.kind !== 'packs' && (!relay?.configured || a.renewal && !a.amountCents) && btn('领取激活文件并绑定此主机', () =>
              sponsor('activate', {}, () => change({ info: '主机已绑定，请检查中转状态。' })), 'primary', 'cloud', !data.running),
            !(a.bound && a.parent) && (!!a.renewable || !!a.renewalPending) && btn(a.renewalPending ? '查看续费订单' : '续费', () => choosePlan('renew'), 'primary'),
            a.status === 'approved' && !a.renewable && a.kind !== 'packs' && !!a.periods && sub('暂不可续费。可续期数以服务端为准。'),
            !!a.parent && btn('返回原服务申请', () => sponsor('parent')),
            !!a.previous && a.previous !== a.parent && btn('切换到上一份申请', () => sponsor('previous')),
            !a.bound && btn(totalUnread ? '消息与反馈 · ' + totalUnread + ' 条未读' : '消息与反馈', () => go('messages'), '', 'message')),
          pending && h('details', null, h('summary', null, '主机连接与公网地址'), host),
          showApplication && !a?.storageError && div('stack',
            relay?.configured && sub('需要查看原申请的私人留言或领取密钥时，可单独恢复查询凭证。'),
            !relay?.configured && (!data.local || a?.id) && (cfg ? div('stack',
              sub(cfg.accepting ? (cfg.serviceOrders ? '1 个服务月 · ¥' + (cfg.priceCents / 100).toFixed(2) :
                '赞助开通，最低 ' + cfg.minimumYuan + ' 元。') + ' 创建申请后，查询凭证自动保存在这台电脑。' : '当前暂停新申请。'),
              cfg.accepting && btn('选择开通套餐', () => choosePlan('begin'), 'primary')) :
              btn('查看开通条件', () => sponsor('config', {}, result => change({ config: result }))))),
          !a?.id && btn('消息与反馈', () => go('messages'), '', 'message'),
          !a?.bound && btn(a?.id ? '恢复其他申请' : '已有申请，恢复查询凭证', () => go('restore')))
      }
      function feedback() {
        const draft = state.feedback || {}
        const edit = (name, value) => change({ feedback: { ...draft, [name]: value } })
        const submit = () => run('submit', 'feedback', draft, () => change({ feedback: {}, info: '反馈已收到，谢谢。' }))
        return div('stack',
          div('line', div('fill', h('b', null, '通用反馈'), sub('无需开通中转。请勿填写密钥、连接码或查询凭证。')),
            application?.id && btn('申请留言', () => go('messages'))),
          h('label', null, '反馈类型', h('select', { value: draft.type || 'other', onChange: e => edit('type', e.target.value) },
            h('option', { value: 'other' }, '一般反馈'), h('option', { value: 'bug' }, '问题报告'), h('option', { value: 'suggestion' }, '功能建议'))),
          h('textarea', { rows: 6, placeholder: '描述遇到的问题或建议…', 'aria-label': '反馈内容', value: draft.message || '', maxLength: 20000,
            disabled: !!busy, onChange: e => edit('message', e.target.value) }),
          field('联系方式（选填）', { value: draft.contact || '', placeholder: '邮箱或 QQ，方便回复', maxLength: 200, disabled: !!busy, onChange: e => edit('contact', e.target.value) }),
          sub('提交时发送正文、所填联系方式、版本信息和脱敏 IP，不自动附带对话或日志。'),
          !data.running && div('note alert', '网关不可用，仍可填写并复制反馈，通过 QQ 群联系。'),
          div('line', btn('提交反馈', submit, 'primary', null, !data.running || !draft.message?.trim()),
            btn('复制正文', () => copy(draft.message, '已复制反馈正文。'), '', null, !draft.message?.trim())),
          !application?.id && div('line note', div('fill', sub('已有云中转申请？恢复后可查看该申请的私密留言。')), btn('恢复申请', () => go('restore'))))
      }
      function inbox() {
        const a = application
        if (!a?.id) return feedback()
        const unread = original ? a.inboxUnread : a.unread
        function received(result) {
          const key = original ? 'inboxUnread' : 'unread'
          change({ messages: result.messages, application: { ...a, [key]: result.unread }, form: {} })
        }
        const send = () => {
          const requestId = form.requestId || Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('')
          change({ form: { ...form, requestId } })
          sponsor('send', { text: form.text.trim(), requestId }, received)
        }
        return div('stack', div('line', div('fill', h('b', null, '中转申请留言')), btn('通用反馈', openFeedback)),
          div('line', div('fill', sub((original ? '原申请 ' : '当前申请 ') + (original ? a.inbox : a.id))),
          a.inbox && btn(original ? '查看当前订单' : '查看原申请留言', () => go('messages', { original: !original }))),
          ...messages.map(m => h('div', { key: m.number, className: 'note msg' + (m.sender === 'operator' ? '' : ' mine') },
            sub((m.sender === 'operator' ? '云中转支持' : '我') + ' · ' + when(m.at)), m.text,
            m.deliveryId && btn('领取并绑定此主机', () => sponsor('activate', { deliveryId: m.deliveryId }, () => go('relay'))))),
          !messages.length && sub('暂无留言。请勿在留言中发送令牌或查询凭证。'),
          !!unread && !!messages.length && btn('标记为已读', () => sponsor('read', { seenThrough: messages.at(-1).number }, received), 'quiet'),
          h('textarea', { rows: 3, placeholder: '向云中转支持反馈问题…', 'aria-label': '留言', value: form.text || '', maxLength: 1500,
            onChange: e => change({ form: { text: e.target.value } }) }),
          btn('发送留言', send, 'primary', null, !form.text?.trim()))
      }
      const pages = { home: '手机连接', skins: '皮肤包管理', records: '访问记录', owner: '我的设备', quick: 'Cloudflare 隧道', devices: '全部设备', device: '设备详情', network: '连接地址', pair: '扫码配对', download: '下载 Android App',
        gateway: '网关与版本', feedback: '消息与反馈', relay: '云中转', messages: '消息与反馈', restore: '恢复申请', plans: planTitle[state.orderAction],
        advanced: '高级设置', port: '网关端口', keys: '访问密钥', key: '设备密钥', doctor: '连接诊断', lan: '限时配对', usage: '运行统计', encrypted: '中转加密设备' }
      const views = { home, skins: () => data.local ? h(ProfileSkins) : sub(errors.FORBIDDEN), records, owner, quick, devices: () => devicesView(data.devices, true), device, gateway, network, pair: pairing, download: pairing,
        relay: cloud, plans, messages: inbox, feedback, restore, advanced, port, keys, key, doctor, lan, usage, encrypted }
      const back = () => {
        const target = state.parent || ({ skins: 'advanced', records: 'advanced', port: 'advanced', keys: 'advanced', key: 'keys', doctor: 'advanced', lan: 'advanced',
          usage: 'advanced', encrypted: 'advanced', restore: 'relay' })[page] || 'home'
        go(target, { form: target === 'device' ? { name: state.device.note } : target === 'key' ? { name: data.keys?.find(k => k.id === state.selected)?.note } : {} })
      }
      const offline = !data?.running && ['records', 'owner', 'devices', 'device', 'keys', 'key', 'lan', 'usage', 'encrypted'].includes(page)
      return h('section', { ref: root, className: 'dsr-phone', 'aria-label': '手机连接' }, h('style', null, css),
        div('line top', page !== 'home' && btn('返回', back, 'quiet only', 'back'),
          div('title fill', pages[page]), btn('刷新', () => refresh(true), 'quiet only', 'refresh'),
          page === 'home' && !!data?.devices?.length && btn('连接手机', connect, 'primary', 'qr'),
          props.dismiss && btn('关闭', props.dismiss, 'quiet only', 'close')),
        (error || state.cloudError) && h('div', { role: 'alert', className: 'note alert problem' }, error || state.cloudError),
        (busy || info || !data && !error) && h('div', { className: 'problem', role: 'status' },
          busy ? state.lanTask || (state.startingPair ? '正在启动网关…' : page === 'pair' ? '正在生成配对码…' : '正在处理…') : info || '正在读取连接状态…'),
        data && (offline ? div('note stack', errors.GATEWAY_UNAVAILABLE, btn('查看网关', openGateway)) : views[page]()),
        (page === 'home' || page === 'feedback' || page === 'messages') &&
          div('line footer', btn('QQ 群 ' + qq, () => copy(qq, '已复制 QQ 群号。'), 'quiet', 'copy'),
            page === 'home' && data?.running && btn('下载 Android App', downloadApp, 'quiet', 'download')))
    }

    function PhoneDialog(props) {
      const dialog = React.useRef(null)
      React.useEffect(() => {
        const el = dialog.current
        el.showModal()
        return () => el.close()
      }, [])
      return h('dialog', { ref: dialog, 'aria-label': '手机连接', onCancel: props.actions.closePanel,
        onClick: e => { if (e.target === dialog.current) props.actions.closePanel() },
        style: { margin: 'auto', border: '1px solid var(--dsw-alias-border-l3,#8884)', borderRadius: 18, width: 'min(590px,94vw)',
          maxHeight: '85vh', padding: 0, background: 'var(--dsw-alias-button-elevated-fill,Canvas)', color: 'var(--dsw-alias-label-primary,CanvasText)',
          boxShadow: '0 10px 65px #0003' } }, h('div', { style: { padding: 22 } }, h(PhoneSettings, { ...props, dismiss: props.actions.closePanel })))
    }

    function MoreEntry(props) {
      var opening = props.useStore(function (s) { return s.opening })
      var select = function () { props.onDismiss?.(); props.openPhone(props.actions) }
      if (MenuItemButton) return React.createElement(MenuItemButton, { icon: React.createElement(PluginIcon), disabled: opening, onSelect: select }, '手机连接（DSH Remote）')
      return React.createElement('button', { type: 'button', role: 'menuitem', disabled: opening, onClick: select,
        style: { display: 'flex', alignItems: 'center', gap: 8, width: '100%', padding: '10px 12px', border: 0, background: 'transparent', color: 'inherit', font: 'inherit', cursor: 'pointer' } },
        React.createElement(PluginIcon), '手机连接（DSH Remote）')
    }

    function LegacyEntry(props) {
      if (props.useMore()) return null
      return React.createElement('button', { type: 'button', title: '手机连接（DSH Remote）', onClick: function () { props.openPhone(props.actions) },
        style: { display: 'flex', alignItems: 'center', gap: 8, padding: 8, border: 0, background: 'transparent', color: 'inherit', cursor: 'pointer' } },
        React.createElement(PluginIcon), props.wide ? '手机连接' : null)
    }

    function EntryNotice(props) {
      var state = props.useStore(function (s) { return s })
      var more = props.useMore()
      var settings = props.useSettings()
      const [updateVersion, setUpdateVersion] = React.useState('')
      React.useEffect(() => {
        if (!settings || typeof document === 'undefined') return
        let request, disposed = false
        // Read the gateway's cached check only. The settings panel always shows
        // the result, even after the one-time notice for this version is dismissed.
        async function check() {
          if (request || document.hidden || disposed) return
          request = new AbortController()
          try {
            const { latest } = await callSettings('versions', {}, request)
            const next = latest?.newer && !latest.error ? latest.version : ''
            if (!disposed) setUpdateVersion(next && localStorage.getItem('dshRemoteUpdateSeen') !== next ? next : '')
          } catch { if (!disposed) setUpdateVersion('') }
          finally { request = null }
        }
        const first = setTimeout(check, 18000)
        const timer = setInterval(check, 5 * 60000)
        document.addEventListener('visibilitychange', check)
        return () => {
          disposed = true; request?.abort(); clearTimeout(first); clearInterval(timer)
          document.removeEventListener('visibilitychange', check)
        }
      }, [settings])
      function dismissUpdate() {
        try { localStorage.setItem('dshRemoteUpdateSeen', updateVersion) } catch {}
        setUpdateVersion('')
      }
      if (state.panel) return h(PhoneDialog, { ...props, autoPair: state.autoPair })
      const update = !state.notice && updateVersion
      if (!state.notice && !update) return null
      var button = { minHeight: 36, padding: '7px 12px', borderRadius: 8, cursor: 'pointer', font: 'inherit', border: '1px solid var(--dsw-alias-border-l3, #ccd2da)' }
      return React.createElement('aside', { 'data-dsh-remote-entry-notice': true, role: 'region', 'aria-label': '手机连接提示',
        style: { position: 'fixed', right: 16, bottom: 16, width: 'min(352px, calc(100vw - 32px))', boxSizing: 'border-box', padding: 16, zIndex: 100,
          border: '1px solid var(--dsw-alias-border-l3, #ccd2da)', borderRadius: 12, background: 'var(--dsw-alias-button-elevated-fill, #fff)', color: 'var(--dsw-alias-label-primary, #17212f)',
          boxShadow: '0 6px 24px rgba(0,0,0,.14)', font: '13px/1.6 system-ui, sans-serif', WebkitAppRegion: 'no-drag' } },
        React.createElement('strong', { style: { fontSize: 15 } }, update ? 'DSH Remote v' + update + ' 可用' : '用手机连接这台电脑'),
        React.createElement('p', { style: { margin: '8px 0' } }, update ? '在「设置 → 手机连接 → 网关与版本」查看当前版本和更新说明。' : settings ? '打开「设置 → 手机连接」，扫码一次导入所有启用地址，也可以在这里管理云中转。' : more ? '以后在左侧「更多 → 手机连接（DSH Remote）」打开配对和连接管理。' : '以后点击左侧底部的「手机连接」打开配对和连接管理。'),
        !settings && React.createElement('p', { style: { margin: '8px 0' } }, '点击后在浏览器打开，按步骤安装 App、扫码连接。'),
        state.error ? React.createElement('p', { role: 'alert' }, '浏览器打开失败。请重试；也可在 DSH 的插件管理中检查 Remote 是否正常运行。') : null,
        React.createElement('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 } },
          React.createElement('button', { type: 'button', disabled: state.opening, style: Object.assign({}, button, { background: 'var(--dsw-alias-state-business-primary, #2665cf)', color: '#fff' }),
            onClick: function () { if (update) dismissUpdate(); props.openPhone(props.actions, !update) } }, update ? '查看更新' : state.opening ? '正在打开…' : state.error ? '重试打开' : '开始连接'),
          React.createElement('button', { type: 'button', style: Object.assign({}, button, { background: 'transparent', color: 'inherit' }),
            onClick: function () { if (update) dismissUpdate(); else { remember(); props.actions.dismiss() } } }, update ? '知道了' : '稍后')))
    }

    // Use Desktop's own CUA consent and window selection. Never acquire a
    // display, ask for OS permissions or accept a target handle from a phone.
    function mountCuaSource(ctx) {
      if (typeof ctx.inject !== 'function') return
      ctx.inject(['remote.appCast', 'frameForwarding'], scope => {
        const lifetime = new AbortController()
        let viewer, timer, stoppedKey
        function release() {
          if (!viewer) return
          const previous = viewer
          viewer = null
          previous.controller.abort()
          previous.detach?.()
          previous.frame = undefined
          previous.indicator.remove()
        }
        function attach(v, states) {
          // Never guess between multiple windows of one application.
          const matching = states.filter(item => item.status === 'streaming' && item.media?.rx &&
            item.window?.appName === v.app)
          const next = matching.length === 1 ? matching[0] : null
          if (!next) v.phase = states.some(s => s.status === 'failed') ? 'failed' : states.length ? 'starting' : 'empty'
          if (v.rx === next?.media.rx) return
          v.detach?.()
          v.detach = v.frame = undefined
          v.rx = next?.media.rx
          if (!next) return
          const rx = v.rx
          const channel = scope.frameForwarding.connect(rx)
          const failed = () => {
            if (viewer !== v || v.rx !== rx) return
            v.frame = undefined
            v.phase = 'failed'
          }
          // A DOM video mount suspends when Desktop is minimized. Consume
          // borrowed VideoFrames synchronously during the short lease.
          v.phase = 'connected'
          let due = 0
          const unsubscribe = channel.consume(({image}) => {
            if (viewer !== v || v.rx !== rx || performance.now() < due) return
            due = performance.now() + 260
            const width = image.displayWidth, height = image.displayHeight
            if (!width || !height) return
            const scale = Math.min(1, 1024 / Math.max(width, height))
            const canvas = v.canvas
            canvas.width = Math.max(1, Math.round(width * scale))
            canvas.height = Math.max(1, Math.round(height * scale))
            canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height)
            if (v.png) {
              // Consume just this frame. Bound PNG size for the existing
              // local control endpoint, even on a high entropy window.
              due = Infinity
              for (;;) {
                const png = canvas.toDataURL('image/png')
                if (png.length < 450000) { v.frame = png; v.phase = 'streaming'; break }
                if (Math.max(canvas.width, canvas.height) <= 320) { failed(); break }
                canvas.width = Math.max(1, Math.floor(canvas.width * 0.75))
                canvas.height = Math.max(1, Math.floor(canvas.height * 0.75))
                canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height)
              }
              return
            }
            const jpeg = canvas.toDataURL('image/jpeg', 0.68)
            v.frame = jpeg.length < 450000 ? jpeg : canvas.toDataURL('image/jpeg', 0.44)
            v.phase = 'streaming'
          }, failed)
          v.detach = () => {
            unsubscribe()
            Promise.resolve(channel.close()).catch(() => {})
            v.canvas.width = 0
          }
          channel.closed.then(failed,failed)
          channel.setViewport({version:1, width:1024, height:768, deviceScaleFactor:1, visible:true}).catch(failed)
        }
        async function follow(v) {
          try {
            for await (const states of scope.remote.appCast.events(v.sessionId, v.controller.signal)) {
              if (viewer !== v) return
              v.states = states
              attach(v, states)
            }
          } catch { if (viewer === v) v.phase = 'error' } finally { if (viewer === v) { v.detach?.(); v.detach = v.frame = undefined } }
        }
        function start(job) {
          const canvas = document.createElement('canvas')
          const indicator = document.createElement('button')
          indicator.textContent = job.png ? '手机正在截图 · 停止共享' : '手机正在预览 · 停止共享'
          indicator.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483646;padding:9px 14px;color:white;background:#284da4;border:0;border-radius:20px;cursor:pointer;-webkit-app-region:no-drag'
          indicator.onclick = () => { stoppedKey = job.key; release() }
          document.body.append(indicator)
          viewer = { ...job, controller: new AbortController(), canvas, indicator, states: [], phase:'waiting' }
          if (!job.states) void follow(viewer)
        }
        async function pump() {
          if (lifetime.signal.aborted) return
          let delay = 300
          try {
            const input = viewer ? { key: viewer.key, app: viewer.app, phase: viewer.phase, frame: viewer.frame } : { key: stoppedKey, stopped: !!stoppedKey }
            if (viewer) viewer.frame = undefined
            const response = await fetch('/remote/admin/api/cua-source', {
              method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
              signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(input.key ? 2400 : 16000)]),
              headers: { 'content-type': 'application/json', 'x-dsh-remote-client': 'cua-source' },
              body: JSON.stringify(input)
            })
            if (!response.ok) throw Error()
            const job = await response.json()
            if (lifetime.signal.aborted) return
            if (!job.key || job.key !== viewer?.key) release()
            if (job.key !== stoppedKey) stoppedKey = undefined
            if (job.key && job.key !== stoppedKey && !viewer) start(job)
            if (viewer && job.states) {
              viewer.states = job.states
              attach(viewer, job.states)
            }
            if (viewer && viewer.app !== job.app) { viewer.app = job.app; attach(viewer, viewer.states) }
          } catch { release(); delay = 12000 }
          if (!lifetime.signal.aborted) timer = setTimeout(pump, delay)
        }
        scope.effect(() => {
          void pump()
          return () => { lifetime.abort(); clearTimeout(timer); release() }
        }, 'dsh-remote: desktop CUA preview')
      })
    }

    // DSH 0.3 stores manual order in the renderer, independently of workspace
    // membership. Read its saved order but let its own action update the live
    // store. Never switch modes, select a session, or change global pins.
    function watchRemoteCreations(ui) {
      const sessions = ui?.sessions?.list, workspaces = ui?.workspaces?.list
      if (![sessions, workspaces].every(store => typeof store?.subscribe === 'function' && typeof store.getSnapshot === 'function') ||
          typeof ui.view?.syncSessionOrders !== 'function') return
      const flat = '__flat_session_order__'
      let stopped = false, timer, retryTimer, pending, dirty = false, previous = ''
      // DSH may have saved its current blank and appended a newly arrived
      // row before our asynchronous lookup returns. Protect the preexisting
      // order and each already handled id, not this automatic append.
      const handled = new Set()
      function rememberOrder(order) {
        for (const ids of Object.values(order || {})) {
          if (Array.isArray(ids)) for (const id of ids) handled.add(id)
        }
      }
      let manual = false
      try {
        const order = manualOrder()
        manual = !!order
        rememberOrder(order)
      } catch { return }
      function manualOrder() {
        const view = JSON.parse(localStorage.getItem('dsh.workspace.view.v5') || 'null')
        return view?.orderBy === 'manual' && typeof view.sessionOrderByAccount === 'object' ? view.sessionOrderByAccount : null
      }
      function reconcile(rows) {
        const list = sessions.getSnapshot(), groups = workspaces.getSnapshot(), saved = manualOrder()
        if (!saved) { manual = false; previous = ''; return }
        if (list.phase !== 'ready' || groups.phase !== 'ready' || groups.state === 'loading') return
        const changes = Object.create(null)
        // Gateway returns oldest first. Update both views with a single action.
        const placed = []
        for (const { sessionId: id, workspaceId } of rows) {
          const item = Object.hasOwn(list.byId, id) && list.byId[id]
          if (handled.has(id) || !item || item.blank || ['subagent', 'side'].includes(item.origin) || groups.archivedSessionIds.includes(id)) continue
          const key = groups.items.find(group => group.sessionIds.includes(id))?.workspaceId || ''
          if (workspaceId && workspaceId !== key) continue
          for (const account of [key, flat]) {
            const current = saved[account] || []
            if (!Array.isArray(current)) continue
            // A newly appended row can be dragged while the lookup is in flight.
            // Keep its position if it already precedes an existing manual row.
            const index = current.indexOf(id)
            if (index >= 0 && current.slice(index + 1).some(old => handled.has(old))) continue
            const order = changes[account] || current
            if (order[0] !== id) changes[account] = [id, ...order.filter(old => old !== id)]
          }
          placed.push(id)
        }
        if (Object.keys(changes).length) ui.view.syncSessionOrders(changes)
        for (const id of placed) handled.add(id)
      }
      async function refresh(retry) {
        if (stopped) return
        if (pending) { dirty = true; return }
        let changed = false
        try {
          const list = sessions.getSnapshot(), groups = workspaces.getSnapshot()
          if (list.phase !== 'ready' || groups.phase !== 'ready' || groups.state === 'loading') { previous = ''; return }
          const order = manualOrder()
          if (!order) { manual = false; previous = ''; return }
          if (!manual) { rememberOrder(order); manual = true }
          const signature = JSON.stringify([list.ids.map(id => [id, list.byId[id]?.blank]), groups.items.map(g => [g.workspaceId, g.sessionIds])])
          if (!retry && signature === previous) return
          changed = !retry
          previous = signature
          pending = new AbortController()
          const reply = await callSettings('sessionCreations', {}, pending)
          if (!stopped) reconcile(reply.sessions)
        } catch {
          // Older gateways and renderers without the matching store stay unchanged.
        } finally {
          pending = null
          if (!stopped && dirty) { dirty = false; schedule() }
          // The Host can publish a changed list before the create RPC returns.
          if (!stopped && changed) {
            clearTimeout(retryTimer)
            retryTimer = setTimeout(() => refresh(true), 1200)
          }
        }
      }
      function schedule() {
        if (stopped || timer !== undefined) return
        timer = setTimeout(() => { timer = undefined; return refresh(false) }, 180)
      }
      const offSessions = sessions.subscribe(schedule)
      const offWorkspaces = workspaces.subscribe(schedule)
      schedule()
      return () => { stopped = true; clearTimeout(timer); clearTimeout(retryTimer); pending?.abort(); offSessions(); offWorkspaces() }
    }

    var inject = ['slots']
    function apply(ctx) {
      mountCuaSource(ctx)
      // The authenticated browser landing is fixed; no caller-controlled redirect.
      if (location.protocol !== 'dsh-app:' && location.hash === ENTRY_HASH) {
        remember()
        location.replace('/remote/admin/#remote/devices')
        return
      }
      // Optional injection keeps older Hosts' connection entry available.
      ctx.inject?.(['uiWorkspace'], child => {
        child.effect(() => watchRemoteCreations(child.get('uiWorkspace')), 'dsh-remote: manual session order')
      })
      var moreAvailable = false, listeners = new Set(), active = true, pending = null
      let settingsAvailable = false
      const settingsListeners = new Set()
      function useSettings() {
        const [available, set] = React.useState(() => settingsAvailable)
        React.useEffect(() => { settingsListeners.add(set); set(settingsAvailable); return () => settingsListeners.delete(set) }, [])
        return available
      }
      function notifyMore() { listeners.forEach(function (fn) { fn(moreAvailable) }) }
      function useMore() {
        var value = React.useState(function () { return moreAvailable })
        React.useEffect(function () { listeners.add(value[1]); value[1](moreAvailable); return function () { listeners.delete(value[1]) } }, [])
        return value[0]
      }
      var store = storeRuntime.defineStore({
        init: function () { return { notice: !seen(), opening: false, error: false, panel: false } },
        actions: {
          showPanel: function (d) { d.panel = true; d.notice = false; d.error = false; d.autoPair = false },
          pairPanel: function (d) { d.panel = true; d.notice = false; d.error = false; d.autoPair = true },
          closePanel: function (d) { d.panel = false },
          start: function (d) { d.opening = true; d.error = false },
          opened: function (d) { d.opening = false; d.notice = false; d.error = false },
          failed: function (d) { d.opening = false; d.notice = true; d.error = true },
          dismiss: function (d) { d.notice = false },
        },
      })
      async function openConsole(actions) {
        if (pending || !active) return
        var request = new AbortController()
        pending = request
        actions.start()
        var timer = setTimeout(function () { request.abort() }, 8000)
        try {
          var target = '/remote/admin/#remote/devices'
          if (location.protocol === 'dsh-app:') {
            var response = await fetch('/remote/admin/api/browser-launch', { method: 'POST', credentials: 'same-origin',
              headers: { 'x-dsh-remote-client': 'entry' }, signal: request.signal })
            if (!response.ok) throw new Error('launch-unavailable')
            var result = await response.json(), url = new URL(result.url)
            if (result.ok !== true || !['http:', 'https:'].includes(url.protocol) || !['127.0.0.1', '[::1]'].includes(url.hostname)
              || url.username || url.password || url.pathname !== '/' || url.hash !== ENTRY_HASH) throw new Error('invalid-launch')
            target = url.href
          }
          if (!active) return
          if (request.signal.aborted) throw new Error('launch-cancelled')
          // Desktop handles HTTP(S) window.open with its external browser handler.
          // noopener browsers and Electron can return null on successful handoff.
          window.open(target, '_blank', 'noopener,noreferrer')
          remember()
          actions.opened()
        } catch (_) { if (active) actions.failed() }
        finally { clearTimeout(timer); if (pending === request) pending = null }
      }
      function openPhone(actions, autoPair) {
        if (!settingsAvailable) return void openConsole(actions)
        remember()
        if (autoPair) actions.pairPanel()
        else actions.showPanel()
      }
      var injected = function () { return { openConsole, openPhone, useMore, useSettings } }
      ctx.effect(() => ctx.slots.inject('settings.section', () => {
        const dispose = ctx.slots.register({ name: 'settings.section', id: 'dsh-remote-phone', order: 26,
          label: () => '手机连接', store, inject: injected }, PhoneSettings)
        settingsAvailable = true
        settingsListeners.forEach(fn => fn(true))
        return () => { settingsAvailable = false; settingsListeners.forEach(fn => fn(false)); dispose() }
      }), 'dsh-remote: phone settings')
      ctx.effect(() => ctx.slots.inject('settings.section.icon', () =>
        ctx.slots.register({ name: 'settings.section.icon', id: 'dsh-remote-phone' }, PhoneIcon)), 'dsh-remote: phone settings icon')
      ctx.effect(function () { return function () { active = false; pending?.abort(); listeners.clear() } }, 'dsh-remote: entry lifetime')
      ctx.effect(function () {
        return ctx.slots.inject('sidebar.panellist.actions', function () {
          var dispose = ctx.slots.register({ name: 'sidebar.panellist.actions', id: 'dsh-remote', order: 100, store, inject: injected }, MoreEntry)
          moreAvailable = true; notifyMore()
          return function () { moreAvailable = false; notifyMore(); dispose() }
        })
      }, 'dsh-remote: More menu entry')
      ctx.effect(function () {
        return ctx.slots.inject('sidebar.footer.action', function () {
          return ctx.slots.register({ name: 'sidebar.footer.action', id: 'dsh-remote', store, inject: injected }, LegacyEntry)
        })
      }, 'dsh-remote: old host entry fallback')
      ctx.effect(function () {
        return ctx.slots.inject('shell.overlay', function () {
          return ctx.slots.register({ name: 'shell.overlay', id: 'dsh-remote-entry-notice', store, inject: injected }, EntryNotice)
        })
      }, 'dsh-remote: first-use entry notice')
    }
    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
})
