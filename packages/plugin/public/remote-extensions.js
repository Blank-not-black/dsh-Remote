/* DSH Remote · 自定义扩展（Remote UI v1）零构建客户端。
 * 只把主机返回的声明式 JSON 渲染为 DOM：不使用 innerHTML/eval/Function，不加载外部脚本、样式、图片或链接。
 * 所有远端字符串只经 textContent / setAttribute 进入页面；样式只接受白名单属性与主题 token。
 * 本文件与 public/remote-extensions.css 配套；插件页集成由 public/extensions.js 完成。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(root)
  else root.DshRemoteExtensions = factory(root)
})(typeof window !== 'undefined' ? window : this, function (root) {
  'use strict'

  // ============================================================================
  // 1. 常量、限额与基础工具
  // ============================================================================
  const PROTOCOL_VERSION = 1
  const PROTOCOL = 'dsh-remote-extensions'
  const SCHEMA = 'remote-ui'
  const MISSING = '—'
  const UNSAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor'])
  const SAFE_NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/
  // 无 DOM 的离线校验器描述当前 WebUI。浏览器按实际绘图和媒体查询能力协商。
  const canDraw = typeof document === 'undefined' || typeof document.createElementNS === 'function'
  const canAnimate = canDraw && (typeof document === 'undefined' || typeof root.matchMedia === 'function')
  const CAPABILITIES = Object.freeze(Array.from(new Set([
    // 布局
    'layout.basic', 'layout.grid', 'layout.card', 'layout.list', 'layout.scroll', 'layout.safearea',
    // 展示
    'display.text', 'display.stat', 'display.badge', 'display.progress', 'display.icon', 'display.image',
    // 输入
    'input.button', 'input.input', 'input.textarea', 'input.switch', 'input.select', 'input.slider', 'form.input',
    // 数据与状态
    'data.table', 'data.list', 'data.empty', 'data.alert', 'state.local', 'state.patch', 'package.pages',
    ...(canDraw ? ['draw.canvas', 'data.chart'] : []),
    ...(canAnimate ? ['motion.basic'] : []),
    // 动作与主题
    'action.set', 'action.call', 'action.refresh', 'resource.image', 'theme.tokens', 'theme.dark', 'a11y.keyboard',
  ])))
  const CAPABILITY_SET = new Set(CAPABILITIES)
  const LIMITS = Object.freeze({
    nodes: 500, depth: 16, text: 4000, listItems: 200, tableRows: 200, tableColumns: 30,
    components: 64, expansions: 80, httpBodyChars: 4 * 1024 * 1024, resourceBytes: 8 * 1024 * 1024,
    actions: 64, actionParams: 64 * 1024, contextKey: 256,
    graphics: 8, marksPerGraphic: 64, marksPerPage: 256,
  })
  const DEFAULT_ACTION_TIMEOUT = 12000
  const DEFAULT_RENDER_TIMEOUT = 15000
  const DEFAULT_LIST_TIMEOUT = 8000
  const DEFAULT_STATUS_TIMEOUT = 10000
  const DEFAULT_RESOURCE_TIMEOUT = 15000
  const EVENT_WAIT = 15000
  const EVENT_GRACE = 5000
  const RETRY_BASE = 1200
  const RETRY_MAX = 10000
  const REQUEST_SEQ_KEY = '__dshRemoteExtensionRequestSeq'
  const TOKEN_VARS = Object.freeze({
    primary: 'var(--re-primary)', accent: 'var(--re-primary)', background: 'var(--re-background)',
    surface: 'var(--re-surface)', surfaceAlt: 'var(--re-surface-alt)', surfaceVariant: 'var(--re-surface-alt)',
    text: 'var(--re-text)', secondaryText: 'var(--re-secondary)', muted: 'var(--re-secondary)',
    divider: 'var(--re-divider)', success: 'var(--re-success)', warning: 'var(--re-warning)',
    error: 'var(--re-error)', danger: 'var(--re-error)', onPrimary: 'var(--re-on-primary)', info: 'var(--re-primary)',
  })
  const HOST_TOKENS = Object.freeze({
    primary: 'var(--dsr-accent, #2563eb)', accent: 'var(--dsr-accent, #2563eb)', background: 'var(--dsr-bg, #ffffff)',
    surface: 'var(--dsr-panel, #ffffff)', surfaceAlt: 'var(--dsr-panel-2, #f3f4f6)', surfaceVariant: 'var(--dsr-panel-2, #f3f4f6)',
    text: 'var(--dsr-text, #111827)', secondaryText: 'var(--dsr-muted, #6b7280)', muted: 'var(--dsr-muted, #6b7280)',
    divider: 'var(--dsr-line, #d1d5db)', success: 'var(--dsr-success, #15803d)', warning: 'var(--dsr-warning, #b45309)',
    error: 'var(--dsr-error, #dc2626)', danger: 'var(--dsr-error, #dc2626)', info: 'var(--dsr-accent, #2563eb)',
  })
  const ICONS = Object.freeze({
    check: '✓', close: '✕', alert: '!', warning: '!', info: 'i', refresh: '↻', settings: '⚙', home: '⌂',
    search: '⌕', user: '●', lock: '▣', clock: '◷', cpu: '▦', memory: '▤', chart: '▥', file: '▤',
    play: '▶', stop: '■', pause: '⏸', plus: '+', minus: '−', arrowRight: '→', arrowLeft: '←', dot: '•',
    success: '✓', error: '✕', question: '?', puzzle: '◆', monitor: '▣', list: '≡', star: '★', bolt: 'ϟ',
  })
  const SAFE_TONES = new Set(['neutral', 'primary', 'success', 'warning', 'error', 'info'])
  const SAFE_VARIANTS = new Set(['primary', 'secondary', 'ghost', 'danger'])
  const SAFE_ALIGN = new Set(['left', 'center', 'right'])
  const SAFE_TEXT_VARIANTS = new Set(['title', 'subtitle', 'body', 'caption', 'label', 'code'])

  const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key)
  const isObj = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  const get = (obj, key) => obj !== null && typeof obj === 'object' && hasOwn(obj, key) ? obj[key] : undefined
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
  const setLocalOnlyKey = key => key !== REQUEST_SEQ_KEY
  // CSSStyleDeclaration.setProperty 接受 kebab-case 属性名；自定义属性 --* 原样保留。
  const cssProp = name => name.startsWith('--') ? name : name.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase())

  function isEnglish() {
    try { return !!(root && root.I18N && root.I18N.lang === 'en') } catch (_) { return false }
  }
  function T(zh, en) { return isEnglish() ? en : zh }

  function cleanString(value, limit = LIMITS.text) {
    let text = typeof value === 'string' ? value : String(value == null ? '' : value)
    text = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    if (text.length > limit) text = text.slice(0, Math.max(0, limit - 1)) + '…'
    return text
  }
  function clipText(value, limit) {
    const text = typeof value === 'string' ? value : String(value == null ? '' : value)
    if (text.length <= limit) return text
    return text.slice(0, Math.max(0, limit - 1)) + '…'
  }
  function finiteNumber(value, fallback) {
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback
  }
  function isBind(value) {
    return isObj(value) && typeof get(value, 'bind') === 'string' && Object.keys(value).length === 1
  }

  // 只负责产生 data-re-* 属性与可读文本的 DOM 构造；不接触 innerHTML。
  function h(tag, cls, text) {
    const el = document.createElement(tag)
    if (cls) el.className = cls
    if (text !== undefined && text !== null) el.textContent = String(text)
    return el
  }
  function setAttr(el, name, value) {
    if (value !== undefined && value !== null && value !== '') el.setAttribute(name, String(value))
    return el
  }
  // 克隆 JSON 数据并丢弃原型污染键；保持 null 等显式值。
  function cloneJson(value, depth = 0, seen) {
    if (value === null) return null
    const type = typeof value
    if (type === 'string') return value.length > 20000 ? value.slice(0, 19999) + '…' : value
    if (type === 'number') return Number.isFinite(value) ? value : null
    if (type === 'boolean') return value
    if (type !== 'object') return undefined
    if (depth > 16) return undefined
    const stack = seen || new Set()
    if (stack.has(value)) return undefined
    stack.add(value)
    let result
    if (Array.isArray(value)) {
      result = []
      const length = Math.min(value.length, 1000)
      for (let i = 0; i < length; i++) {
        const item = cloneJson(value[i], depth + 1, stack)
        result.push(item === undefined ? null : item)
      }
    } else {
      result = {}
      let count = 0
      for (const key of Object.keys(value)) {
        if (UNSAFE_KEYS.has(key)) continue
        if (++count > 200) break
        const item = cloneJson(value[key], depth + 1, stack)
        if (item !== undefined) result[key] = item
      }
    }
    stack.delete(value)
    return result
  }
  function deepFreeze(value, depth = 0, seen = new Set()) {
    if (value === null || typeof value !== 'object' || depth > 16 || seen.has(value)) return value
    seen.add(value)
    for (const key of Object.keys(value)) deepFreeze(value[key], depth + 1, seen)
    try { Object.freeze(value) } catch (_) { /* ignore */ }
    return value
  }

  // ============================================================================
  // 2. 路径解析、绑定与插值
  // ============================================================================
  const PATH_SCOPES = { remote: 1, local: 1, device: 1, props: 1, item: 1 }
  function parsePath(path) {
    if (typeof path !== 'string' || path.length > 160) return null
    const raw = path.trim()
    if (!raw) return null
    const parts = raw.split('.')
    if (parts.length > 8) return null
    for (const seg of parts) {
      if (!seg || seg.length > 64 || UNSAFE_KEYS.has(seg) || !/^[A-Za-z0-9_$-]+$/.test(seg)) return null
    }
    return parts
  }
  // 根作用域为 remote/local/device/props/item；无前缀路径按 remote 处理（例如 {{cpu}}）。
  function resolvePath(path, ctx) {
    const parts = parsePath(path)
    if (!parts || !ctx || typeof ctx !== 'object') return undefined
    let scope = parts[0]
    let rest
    if (hasOwn(PATH_SCOPES, scope)) rest = parts.slice(1)
    else { rest = parts; scope = 'remote' }
    let value = ctx[scope]
    for (const seg of rest) {
      if (value === null || value === undefined || typeof value !== 'object') return undefined
      if (!hasOwn(value, seg)) return undefined
      value = value[seg]
    }
    return value
  }
  function parseLocalTarget(path) {
    const parts = parsePath(path)
    if (!parts || parts.length < 2 || parts[0] !== 'local') return null
    return parts.slice(1)
  }
  function setLocalPath(localObj, path, value) {
    const segs = parseLocalTarget(path)
    if (!segs) return { ok: false, changed: false, reason: 'forbidden' }
    let target = localObj
    for (let i = 0; i < segs.length - 1; i++) {
      const seg = segs[i]
      if (!hasOwn(target, seg) || target[seg] === null || typeof target[seg] !== 'object') target[seg] = {}
      target = target[seg]
    }
    const last = segs[segs.length - 1]
    const previous = hasOwn(target, last) ? target[last] : undefined
    if (Object.is(previous, value)) return { ok: true, changed: false }
    target[last] = value
    return { ok: true, changed: true }
  }
  // 解析动作参数/组件 props 内的 {bind}；state.missing 记录缺失绑定。
  function resolveDeep(value, ctx, state, depth = 0) {
    if (depth > 12) { if (state) state.missing = true; return undefined }
    if (isBind(value)) {
      const resolved = resolvePath(value.bind, ctx)
      if (resolved === undefined) { if (state) state.missing = true; return undefined }
      return cloneJson(resolved)
    }
    if (Array.isArray(value)) {
      const out = []
      for (const item of value.slice(0, 200)) {
        const resolved = resolveDeep(item, ctx, state, depth + 1)
        out.push(resolved === undefined ? null : resolved)
      }
      return out
    }
    if (isObj(value)) {
      const out = {}
      let count = 0
      for (const key of Object.keys(value)) {
        if (UNSAFE_KEYS.has(key)) continue
        if (++count > 100) break
        const resolved = resolveDeep(value[key], ctx, state, depth + 1)
        if (resolved !== undefined) out[key] = resolved
      }
      return out
    }
    return value
  }
  function formatScalar(value) {
    if (value === undefined || value === null) return MISSING
    if (typeof value === 'string') return value
    if (typeof value === 'number') return Number.isFinite(value) ? String(value) : MISSING
    if (typeof value === 'boolean') return value ? 'true' : 'false'
    try { return JSON.stringify(value) } catch (_) { return MISSING }
  }
  // {{remote.cpu}}% —— 只解析字段路径，不执行表达式；缺失值显示 —。
  function interpolate(template, ctx) {
    const source = typeof template === 'string' ? template : String(template == null ? '' : template)
    if (source.indexOf('{{') < 0 || source.indexOf('}}') < 0) return clipText(source, LIMITS.text)
    const pattern = /\{\{\s*([A-Za-z0-9_$.-]+)\s*\}\}/g
    let out = ''
    let last = 0
    let match
    while ((match = pattern.exec(source)) !== null) {
      out += source.slice(last, match.index)
      const value = resolvePath(match[1], ctx)
      out += value === undefined ? MISSING : formatScalar(value)
      last = match.index + match[0].length
    }
    out += source.slice(last)
    return clipText(out, LIMITS.text)
  }
  function textField(value, ctx, fallback = '') {
    if (value === undefined || value === null) return fallback
    if (isBind(value)) {
      const resolved = resolvePath(value.bind, ctx)
      return resolved === undefined || resolved === null ? MISSING : clipText(formatScalar(resolved), LIMITS.text)
    }
    if (typeof value === 'string') return interpolate(value, ctx)
    if (typeof value === 'number' || typeof value === 'boolean') return String(value)
    return MISSING
  }
  function valueText(value, ctx) {
    if (value === undefined) return MISSING
    if (isBind(value)) {
      const resolved = resolvePath(value.bind, ctx)
      return resolved === undefined || resolved === null ? MISSING : clipText(formatScalar(resolved), LIMITS.text)
    }
    return textField(value, ctx, MISSING)
  }
  function isVisible(visible, ctx) {
    if (typeof visible === 'boolean') return visible
    if (isBind(visible)) return Boolean(resolvePath(visible.bind, ctx))
    return true
  }

  // ============================================================================
  // 3. 白名单样式与主题 token
  // ============================================================================
  function colorValue(value, forTheme = false) {
    if (typeof value !== 'string') return null
    const s = value.trim()
    if (!s || s.length > 80) return null
    if (['transparent', 'black', 'white', 'red', 'green', 'blue', 'orange', 'purple', 'gray', 'grey', 'yellow', 'teal'].includes(s)) return s
    if (s.charAt(0) === '$') {
      const name = s.slice(1)
      if (!/^[A-Za-z][A-Za-z0-9]{0,30}$/.test(name)) return null
      const table = forTheme ? HOST_TOKENS : TOKEN_VARS
      return hasOwn(table, name) ? table[name] : null
    }
    if (/^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(s)) return s
    if (/^rgba?\(\s*[\d.]+%?(?:\s*[, ]\s*[\d.]+%?){2,3}\s*\)$/i.test(s)) return s
    return null
  }
  const SPACING = new Set(['padding', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'gap', 'rowGap', 'columnGap'])
  const MARGIN = new Set(['margin', 'marginTop', 'marginRight', 'marginBottom', 'marginLeft'])
  const SIZES = new Set(['width', 'height', 'minWidth', 'minHeight', 'maxWidth', 'maxHeight'])
  const COLORS = new Set(['color', 'background', 'backgroundColor', 'borderColor'])
  const FLEX_ALIGN = new Set(['stretch', 'flex-start', 'flex-end', 'center', 'baseline', 'start', 'end', 'space-between', 'space-around', 'space-evenly'])
  const TEXT_ALIGN = new Set(['left', 'right', 'center', 'start', 'end', 'justify'])
  function lengthValue(value, min, max) {
    if (typeof value === 'number' && Number.isFinite(value)) return clamp(value, min, max) + 'px'
    if (typeof value !== 'string') return null
    const s = value.trim()
    if (s === 'auto' && min < 0) return s
    const m = /^(-?\d+(?:\.\d+)?)(px|%|em|rem)$/.exec(s)
    if (!m) return null
    const n = Number(m[1])
    if (!Number.isFinite(n)) return null
    if (m[2] === 'px') return clamp(n, min, max) + 'px'
    if (m[2] === '%') return clamp(n, 0, 100) + '%'
    return clamp(n, -8, 8) + m[2]
  }
  function sizeValue(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return clamp(value, 0, 2048) + 'px'
    if (typeof value !== 'string') return null
    const s = value.trim()
    if (s === 'auto') return 'auto'
    if (s === 'fill') return '100%'
    if (s === 'fit-content') return 'fit-content'
    const m = /^(\d+(?:\.\d+)?)(%|px|em|rem)$/.exec(s)
    if (!m) return null
    const n = Number(m[1])
    if (!Number.isFinite(n)) return null
    if (m[2] === '%') return clamp(n, 0, 100) + '%'
    if (m[2] === 'px') return clamp(n, 0, 2048) + 'px'
    return clamp(n, 0, 16) + m[2]
  }
  function styleDeclarations(rawKey, rawValue) {
    if (typeof rawKey !== 'string' || rawKey.length > 40) return []
    const key = rawKey === 'radius' ? 'borderRadius' : rawKey === 'justify' ? 'justifyContent' : rawKey === 'bg' ? 'background' : rawKey === 'fg' ? 'color' : rawKey
    if (key === 'align') {
      if (typeof rawValue !== 'string') return []
      const out = []
      if (TEXT_ALIGN.has(rawValue)) out.push({ prop: 'textAlign', value: rawValue })
      if (FLEX_ALIGN.has(rawValue) && rawValue !== 'justify') out.push({ prop: 'alignItems', value: rawValue })
      return out
    }
    if (SPACING.has(key)) {
      const value = lengthValue(rawValue, 0, 64)
      return value ? [{ prop: key, value }] : []
    }
    if (MARGIN.has(key)) {
      const value = lengthValue(rawValue, -64, 64)
      return value ? [{ prop: key, value }] : []
    }
    if (SIZES.has(key)) {
      const value = sizeValue(rawValue)
      return value ? [{ prop: key, value }] : []
    }
    if (COLORS.has(key)) {
      const value = colorValue(rawValue)
      return value ? [{ prop: key, value }] : []
    }
    switch (key) {
      case 'border': {
        if (typeof rawValue !== 'string') return []
        const m = /^(\d{1,2})px\s+(solid|dashed|dotted)\s+(.+)$/.exec(rawValue.trim())
        if (!m) return []
        const width = Number(m[1])
        const color = colorValue(m[3])
        if (!color || width < 0 || width > 8) return []
        return [{ prop: 'border', value: width + 'px ' + m[2] + ' ' + color }]
      }
      case 'borderRadius': {
        if (typeof rawValue === 'number' && Number.isFinite(rawValue)) return [{ prop: 'borderRadius', value: clamp(rawValue, 0, 64) + 'px' }]
        if (typeof rawValue === 'string') {
          const s = rawValue.trim()
          if (s === 'pill') return [{ prop: 'borderRadius', value: '999px' }]
          const m = /^(\d+(?:\.\d+)?)(px|%)$/.exec(s)
          if (m) {
            const n = Number(m[1])
            if (m[2] === '%') return [{ prop: 'borderRadius', value: clamp(n, 0, 50) + '%' }]
            return [{ prop: 'borderRadius', value: clamp(n, 0, 999) + 'px' }]
          }
        }
        return []
      }
      case 'fontSize': {
        if (typeof rawValue === 'number' && Number.isFinite(rawValue)) return [{ prop: 'fontSize', value: clamp(rawValue, 8, 64) + 'px' }]
        if (typeof rawValue !== 'string') return []
        const s = rawValue.trim()
        const m = /^(\d+(?:\.\d+)?)(px|em|rem)$/.exec(s)
        if (!m) return []
        const n = Number(m[1])
        if (m[2] === 'px') return [{ prop: 'fontSize', value: clamp(n, 8, 64) + 'px' }]
        return [{ prop: 'fontSize', value: clamp(n, 0.65, 4) + m[2] }]
      }
      case 'fontWeight': {
        if (typeof rawValue === 'number' && Number.isFinite(rawValue)) return [{ prop: 'fontWeight', value: String(clamp(Math.round(rawValue / 100) * 100, 100, 900)) }]
        if (rawValue === 'normal') return [{ prop: 'fontWeight', value: '400' }]
        if (rawValue === 'bold') return [{ prop: 'fontWeight', value: '700' }]
        if (typeof rawValue === 'string' && /^[1-9]00$/.test(rawValue)) return [{ prop: 'fontWeight', value: rawValue }]
        return []
      }
      case 'textAlign': return TEXT_ALIGN.has(rawValue) ? [{ prop: 'textAlign', value: rawValue }] : []
      case 'alignItems': return FLEX_ALIGN.has(rawValue) && !/^space-/.test(rawValue) ? [{ prop: 'alignItems', value: rawValue }] : []
      case 'justifyContent': return FLEX_ALIGN.has(rawValue) ? [{ prop: 'justifyContent', value: rawValue }] : []
      case 'flexDirection': return ['row', 'column', 'row-reverse', 'column-reverse'].includes(rawValue) ? [{ prop: 'flexDirection', value: rawValue }] : []
      case 'flexWrap': return ['wrap', 'nowrap', 'wrap-reverse'].includes(rawValue) ? [{ prop: 'flexWrap', value: rawValue }] : []
      case 'flexGrow':
      case 'flexShrink': return typeof rawValue === 'number' && Number.isFinite(rawValue) ? [{ prop: key, value: String(clamp(rawValue, 0, 10)) }] : []
      case 'opacity': return typeof rawValue === 'number' && Number.isFinite(rawValue) ? [{ prop: 'opacity', value: String(clamp(rawValue, 0, 1)) }] : []
      case 'lineHeight': {
        if (rawValue === 'normal') return [{ prop: 'lineHeight', value: 'normal' }]
        return typeof rawValue === 'number' && Number.isFinite(rawValue) ? [{ prop: 'lineHeight', value: String(clamp(rawValue, 1, 2.5)) }] : []
      }
      case 'overflow': return ['hidden', 'auto', 'visible'].includes(rawValue) ? [{ prop: 'overflow', value: rawValue }] : []
      case 'whiteSpace': return ['normal', 'pre-wrap', 'nowrap'].includes(rawValue) ? [{ prop: 'whiteSpace', value: rawValue }] : []
      case 'letterSpacing': return typeof rawValue === 'number' && Number.isFinite(rawValue) ? [{ prop: 'letterSpacing', value: clamp(rawValue, -2, 8) + 'px' }] : []
      default: return []
    }
  }
  function applyStyle(el, style) {
    if (!isObj(style)) return
    let count = 0
    for (const key of Object.keys(style)) {
      if (++count > 32 || UNSAFE_KEYS.has(key)) continue
      const value = style[key]
      if (typeof value !== 'number' && typeof value !== 'string') continue
      for (const declaration of styleDeclarations(key, value)) {
        try { el.style.setProperty(cssProp(declaration.prop), declaration.value) } catch (_) { /* ignore */ }
      }
    }
  }
  function applyTheme(el, theme) {
    const vars = {
      primary: '--re-primary', accent: '--re-primary', background: '--re-background', surface: '--re-surface',
      surfaceAlt: '--re-surface-alt', surfaceVariant: '--re-surface-alt', text: '--re-text', secondaryText: '--re-secondary',
      muted: '--re-secondary', divider: '--re-divider', success: '--re-success', warning: '--re-warning',
      error: '--re-error', danger: '--re-error', info: '--re-primary',
    }
    for (const prop of new Set(Object.values(vars))) el.style.removeProperty?.(prop)
    if (!isObj(theme)) return
    for (const key of Object.keys(theme)) {
      if (!hasOwn(vars, key)) continue
      const value = colorValue(theme[key], true)
      if (value) { try { el.style.setProperty(vars[key], value) } catch (_) { /* ignore */ } }
    }
  }

  // ============================================================================
  // 4. 页面校验与发现数据整理
  // ============================================================================
  function validateUi(input) {
    const errors = []
    const page = isObj(input) && input.ok === true && isObj(input.page) ? input.page : input
    if (!isObj(page)) return { ok: false, errors: [T('页面快照格式无效', 'Invalid page snapshot')], page: null }
    if (get(page, 'schema') !== SCHEMA) errors.push(T('缺少 remote-ui schema', 'Missing remote-ui schema'))
    if (get(page, 'version') !== PROTOCOL_VERSION) errors.push(T('不支持的页面协议版本', 'Unsupported page protocol version'))
    const extensionId = get(page, 'extensionId')
    const pageId = get(page, 'pageId')
    const revision = get(page, 'revision')
    if (typeof extensionId !== 'string' || !extensionId || extensionId.length > 160) errors.push(T('扩展标识无效', 'Invalid extension id'))
    if (typeof pageId !== 'string' || !pageId || pageId.length > 200) errors.push(T('页面实例标识无效', 'Invalid page id'))
    if (!Number.isInteger(revision) || revision < 0) errors.push(T('页面修订号无效', 'Invalid page revision'))
    const body = get(page, 'body')
    if (!isObj(body) && !Array.isArray(body)) errors.push(T('页面没有可渲染的内容', 'Page has no renderable body'))
    return { ok: errors.length === 0, errors, page: errors.length ? null : page }
  }
  function unsupportedCode(code) {
    return typeof code === 'string' && ['unsupported', 'not-supported', 'not_supported', 'unknown-endpoint', 'endpoint-missing', 'not-implemented', 'not_implemented', 'method-not-allowed', 'extensions-unsupported'].includes(code.toLowerCase())
  }
  function sanitizeSource(source) {
    if (typeof source === 'string') return cleanString(source, 120)
    if (!isObj(source)) return ''
    const parts = []
    for (const key of ['kind', 'type', 'name', 'id', 'plugin', 'package']) {
      const value = get(source, key)
      if (typeof value === 'string' && value.trim()) parts.push(cleanString(value.trim(), 80))
      if (parts.length >= 3) break
    }
    return parts.filter((value, index) => parts.indexOf(value) === index).join(' · ')
  }
  function stringList(value, max = 32, limit = 80) {
    if (!Array.isArray(value)) return []
    const out = []
    for (const item of value) {
      if (typeof item !== 'string' || !item || out.length >= max) continue
      const clean = cleanString(item, limit)
      if (clean && !out.includes(clean)) out.push(clean)
    }
    return out
  }
  function sanitizeExtension(row) {
    if (!isObj(row)) return null
    const extensionId = typeof get(row, 'extensionId') === 'string' ? cleanString(get(row, 'extensionId'), 160) : ''
    if (!extensionId) return null
    const nameRaw = get(row, 'name')
    const name = typeof nameRaw === 'string' && nameRaw.trim() ? cleanString(nameRaw.trim(), 80) : extensionId
    const methods = []
    if (Array.isArray(get(row, 'methods'))) {
      for (const method of get(row, 'methods').slice(0, 64)) {
        if (!isObj(method) || typeof get(method, 'id') !== 'string') continue
        methods.push({ id: cleanString(get(method, 'id'), 80), effect: cleanString(get(method, 'effect') || 'unknown', 20), permission: cleanString(get(method, 'permission') || '', 80) })
      }
    }
    return {
      extensionId, name,
      version: cleanString(get(row, 'version') || '', 40),
      description: typeof get(row, 'description') === 'string' ? cleanString(get(row, 'description'), 500) : '',
      source: sanitizeSource(get(row, 'source')),
      entries: stringList(get(row, 'entries'), 16, 40),
      protocols: Array.isArray(get(row, 'protocols')) ? get(row, 'protocols').filter(n => Number.isInteger(n) && n > 0 && n < 1000).slice(0, 8) : [],
      required: stringList(get(row, 'required'), 32, 64),
      optional: stringList(get(row, 'optional'), 32, 64),
      permissions: stringList(get(row, 'permissions'), 32, 80),
      methods,
      available: get(row, 'available') !== false,
      unavailableReason: typeof get(row, 'unavailableReason') === 'string' ? cleanString(get(row, 'unavailableReason'), 300) : '',
    }
  }
  // 客户端能力/协议兼容检查；主机不可用或缺少插件入口也在这里拒绝。
  function checkExtension(ext, capabilities = CAPABILITIES) {
    if (!isObj(ext)) return { ok: false, missing: [], reason: T('扩展信息无效', 'Invalid extension metadata') }
    const entries = Array.isArray(ext.entries) ? ext.entries : []
    if (!entries.includes('plugins')) return { ok: false, missing: [], reason: T('未提供插件页入口', 'No plugins entry') }
    if (ext.available === false) return { ok: false, missing: [], reason: ext.unavailableReason || T('主机标记为当前不可用', 'Marked unavailable by the host') }
    const protocols = Array.isArray(ext.protocols) ? ext.protocols : []
    if (!protocols.includes(PROTOCOL_VERSION)) {
      return { ok: false, missing: [], reason: T('需要 Remote UI 协议 v' + (protocols.join('/') || '?') + '，当前客户端仅支持 v' + PROTOCOL_VERSION,
        'Requires Remote UI protocol v' + (protocols.join('/') || '?') + '; this client supports v' + PROTOCOL_VERSION) }
    }
    const caps = Array.isArray(capabilities) ? capabilities : CAPABILITIES
    const missing = (Array.isArray(ext.required) ? ext.required : []).filter(name => typeof name === 'string' && !caps.includes(name))
    if (missing.length) return { ok: false, missing, reason: T('客户端缺少必需能力：' + missing.join('、'), 'Client lacks required capabilities: ' + missing.join(', ')) }
    return { ok: true, missing: [], reason: '' }
  }

  // ============================================================================
  // 5. 传输层：HTTP、离线模拟与请求超时
  // ============================================================================
  function taggedError(code, message) {
    const error = new Error(message || code)
    error.code = code
    return error
  }
  function queryString(query) {
    if (!isObj(query)) return ''
    const params = []
    for (const key of Object.keys(query)) {
      const value = query[key]
      if (value === undefined || value === null) continue
      params.push(encodeURIComponent(key) + '=' + encodeURIComponent(String(value)))
    }
    return params.length ? '?' + params.join('&') : ''
  }
  function createHttpTransport(config) {
    return {
      kind: 'http',
      async request(method, path, options) {
        const opts = options || {}
        if (!config || typeof config.url !== 'function') throw taggedError('network', 'Connection unavailable')
        const base = String(config.url('/remote/api/extensions'))
        if (!base || base === 'undefined' || base === 'null') throw taggedError('network', 'Connection unavailable')
        const url = base + path + queryString(opts.query)
        const headers = Object.assign({}, config.headers || {})
        let hasType = false
        for (const key of Object.keys(headers)) if (key.toLowerCase() === 'content-type') hasType = true
        const init = { method, headers, signal: opts.signal, cache: 'no-store' }
        if (opts.body !== undefined) {
          if (!hasType) headers['content-type'] = 'application/json'
          init.body = JSON.stringify(opts.body)
        }
        const response = await fetch(url, init)
        const status = typeof response.status === 'number' ? response.status : response.ok ? 200 : 0
        if (opts.raw) {
          if (!response.ok) {
            let parsed = null
            try { parsed = await response.json() } catch (_) { parsed = null }
            return { ok: false, status, body: parsed }
          }
          const type = response.headers && typeof response.headers.get === 'function' ? response.headers.get('content-type') || '' : ''
          if (type && !/^image\//i.test(type)) return { ok: false, status, body: { ok: false, code: 'invalid-resource' } }
          const blob = await response.blob()
          return { ok: true, status, body: blob, contentType: type }
        }
        let text = ''
        try { text = await response.text() } catch (_) { text = '' }
        if (text.length > LIMITS.httpBodyChars) return { ok: false, status, body: { ok: false, code: 'response-too-large' } }
        let parsed = null
        if (text) { try { parsed = JSON.parse(text) } catch (_) { parsed = null } }
        return { ok: !!response.ok, status, body: parsed }
      },
    }
  }
  // 统一超时/取消：即使注入的 transport 不响应 signal，也会在超时后结束等待，避免界面卡死。
  async function callTransport(transport, method, path, options) {
    const opts = options || {}
    const controller = new AbortController()
    let timedOut = false
    let timer = null
    const signals = (opts.signals || []).concat(opts.signal ? [opts.signal] : []).filter(Boolean)
    const onAbort = () => { try { controller.abort() } catch (_) { /* ignore */ } }
    for (const signal of signals) {
      if (signal.aborted) { onAbort(); break }
      try { signal.addEventListener('abort', onAbort, { once: true }) } catch (_) { /* ignore */ }
    }
    const abortPromise = new Promise((_, reject) => {
      try {
        controller.signal.addEventListener('abort', () => {
          reject(timedOut ? taggedError('timeout', 'Request timed out') : taggedError('aborted', 'Request aborted'))
        }, { once: true })
      } catch (_) { /* ignore */ }
    })
    if (opts.timeoutMs > 0) {
      timer = setTimeout(() => { timedOut = true; onAbort() }, opts.timeoutMs)
    }
    try {
      const pending = Promise.resolve().then(() => transport.request(method, path, {
        query: opts.query, body: opts.body, raw: opts.raw, signal: controller.signal, timeoutMs: opts.timeoutMs,
      }))
      pending.catch(() => { /* 由 race 处理；避免超时后迟到的 rejection 变成未处理拒绝 */ })
      return await Promise.race([pending, abortPromise])
    } catch (error) {
      if (error && (error.code === 'timeout' || error.code === 'aborted')) throw error
      if (timedOut) throw taggedError('timeout', 'Request timed out')
      throw taggedError('network', 'Network request failed')
    } finally {
      if (timer !== null) clearTimeout(timer)
      for (const signal of signals) { try { signal.removeEventListener('abort', onAbort) } catch (_) { /* ignore */ } }
    }
  }
  function currentRequestSeq() {
    const value = root[REQUEST_SEQ_KEY]
    return typeof value === 'number' && Number.isFinite(value) ? value : 0
  }
  function nextRequestId() {
    try {
      if (typeof crypto !== 'undefined' && crypto && typeof crypto.randomUUID === 'function') return 'req-' + crypto.randomUUID()
    } catch (_) { /* fall through */ }
    let seq = currentRequestSeq() + 1
    try { root[REQUEST_SEQ_KEY] = seq } catch (_) { /* ignore */ }
    return 'req-' + Date.now().toString(36) + '-' + seq.toString(36) + '-' + Math.random().toString(36).slice(2, 8)
  }
  // 供插件页发现的 GET /list；旧测试/旧网关返回的快照结构一律视为无效，绝不当作扩展列表。
  async function listExtensions(config, options = {}) {
    const valid = () => { try { return !(config && typeof config.valid === 'function') || !!config.valid() } catch (_) { return false } }
    if (!valid()) return { state: 'unavailable', extensions: [], unavailableCount: 0 }
    const transport = createHttpTransport(config)
    let response
    try {
      response = await callTransport(transport, 'GET', '/list', { timeoutMs: options.timeoutMs || DEFAULT_LIST_TIMEOUT, signal: options.signal })
    } catch (error) {
      return { state: error && error.code === 'aborted' ? 'aborted' : 'unavailable', extensions: [], unavailableCount: 0 }
    }
    if (!valid()) return { state: 'aborted', extensions: [], unavailableCount: 0 }
    const body = response.body
    if (response.ok && isObj(body) && body.ok === true && body.protocol === PROTOCOL && Array.isArray(body.versions) && body.versions.includes(PROTOCOL_VERSION) && Array.isArray(body.extensions)) {
      const extensions = []
      let unavailableCount = 0
      for (const row of body.extensions.slice(0, 100)) {
        const clean = sanitizeExtension(row)
        if (clean) {
          extensions.push(clean)
          if (clean.entries.includes('plugins') && clean.available === false) unavailableCount += 1
        }
      }
      return { state: 'ok', protocol: PROTOCOL, versions: body.versions.filter(n => Number.isInteger(n)).slice(0, 8), extensions, unavailableCount }
    }
    if (response.status === 403 && body?.error === 'independent-device-grant-required')
      return { state:'device-grant-required', extensions:[], unavailableCount:0 }
    if (response.status === 403 && body && (body.error === 'RELAY_ROUTE_NOT_ALLOWED' || body.code === 'RELAY_ROUTE_NOT_ALLOWED')) {
      return { state: 'relay-limited', extensions: [], unavailableCount: 0 }
    }
    if (!response.ok && (response.status === 404 || response.status === 501)) return { state: 'unsupported', extensions: [], unavailableCount: 0 }
    if (isObj(body) && body.ok === false && unsupportedCode(body.code)) return { state: 'unsupported', extensions: [], unavailableCount: 0 }
    if (isObj(body) && body.ok === true && (body.protocol !== PROTOCOL || !Array.isArray(body.extensions))) return { state: 'invalid', extensions: [], unavailableCount: 0 }
    return { state: 'invalid', extensions: [], unavailableCount: 0 }
  }

  // ============================================================================
  // 6. 渲染器：内置组件
  // ============================================================================
  const BUILTINS = Object.create(null)
  const BUILTIN_NAMES = [
    'Column', 'Row', 'Stack', 'Grid', 'Card', 'Container', 'SafeArea', 'Scroll', 'Spacer', 'Divider', 'List',
    'Text', 'Stat', 'Badge', 'Icon', 'Image', 'Progress',
    'Button', 'Input', 'TextArea', 'Switch', 'Select', 'Slider',
    'Table', 'Empty', 'Loading', 'Alert', 'Error', 'Canvas', 'LineChart', 'BarChart',
  ]
  const RESERVED = new Set(BUILTIN_NAMES.concat(['Animation', 'RichText', 'Markdown', 'Link', 'HTML', 'Script', 'Style', 'Frame']))

  function placeholderElement(message, kind) {
    const el = h('div', 're-placeholder')
    setAttr(el, 'role', 'note')
    setAttr(el, 'data-re-placeholder', kind || 'unavailable')
    el.append(h('span', 're-placeholder-mark', '!'), h('span', 're-placeholder-text', cleanString(message, 240)))
    return el
  }
  function missingElement(message) {
    return h('div', 're-empty re-missing', cleanString(message, 240))
  }
  function toneOf(value, fallback = 'neutral') {
    return typeof value === 'string' && SAFE_TONES.has(value) ? value : fallback
  }
  function iconGlyph(name) {
    return typeof name === 'string' && hasOwn(ICONS, name) ? ICONS[name] : null
  }
  function resolveDisabled(node, ctx) {
    const disabled = get(node, 'disabled')
    if (typeof disabled === 'boolean') return disabled
    if (isBind(disabled)) return Boolean(resolvePath(disabled.bind, ctx))
    return false
  }
  function handlerActionName(handler) {
    if (typeof handler === 'string') return handler
    if (!isObj(handler)) return null
    const action = get(handler, 'action')
    return typeof action === 'string' && action ? action : null
  }
  function rowKeyOf(node) {
    for (const key of ['itemKey', 'keyField', 'rowKey']) {
      const value = get(node, key)
      if (typeof value === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,40}$/.test(value)) return value
    }
    return null
  }
  function deepArrayGuard(value, depth) {
    if (!Array.isArray(value) || depth > 8) return false
    for (const item of value) if (Array.isArray(item) && !deepArrayGuard(item, depth + 1)) return false
    return true
  }
  // 把节点/节点数组追加到 parent；数组仅用于 body、children、fallback 等集合位置。
  function appendNodes(parent, value, depth, ctx, env, arrayDepth = 0) {
    if (value === undefined || value === null || value === false) return
    if (Array.isArray(value)) {
      if (arrayDepth > 8 || !deepArrayGuard(value, 0)) { parent.append(placeholderElement(T('内容结构无效', 'Invalid content structure'), 'invalid')); return }
      for (const item of value) {
        if (env.nodes >= LIMITS.nodes) { env.truncated = true; break }
        appendNodes(parent, item, depth, ctx, env, arrayDepth + 1)
      }
      return
    }
    const el = buildNode(value, depth, ctx, env)
    if (el) parent.append(el)
  }
  function buildNode(node, depth, ctx, env) {
    if (env.nodes >= LIMITS.nodes) { env.truncated = true; return null }
    env.nodes += 1
    if (depth > LIMITS.depth) return placeholderElement(T('内容层级超出限制', 'Content is nested too deeply'), 'depth')
    if (!isObj(node)) return placeholderElement(T('无效的组件节点', 'Invalid component node'), 'invalid')
    const visible = get(node, 'visible')
    if (visible !== undefined && !isVisible(visible, ctx)) return null
    const type = get(node, 'type')
    if (typeof type !== 'string' || !type || type.length > 80) return placeholderElement(T('无效的组件类型', 'Invalid component type'), 'invalid')
    const requires = get(node, 'requires')
    if (Array.isArray(requires)) {
      const missing = requires.filter(name => typeof name !== 'string' || !CAPABILITY_SET.has(name))
      if (missing.length) return renderFallback(node, depth, ctx, env, T('此组件需要客户端能力：', 'Requires client capability: ') + missing.map(name => cleanString(name, 40)).join(', '), true)
    }
    if (type === 'Animation') {
      return renderFallback(node, depth, ctx, env, T('不支持独立动画节点', 'Standalone animations are unsupported'), true)
    }
    const builder = BUILTINS[type]
    if (builder) return builder(node, depth, ctx, env)
    const definition = env.components.get(type)
    if (definition) return expandComponent(type, definition, node, depth, ctx, env)
    return renderFallback(node, depth, ctx, env, T('不支持的组件：', 'Unsupported component: ') + cleanString(type, 40), false)
  }
  function renderFallback(node, depth, ctx, env, message, allowText) {
    const fallback = get(node, 'fallback')
    if (Array.isArray(fallback) && fallback.length) {
      const wrap = h('div', 're-fragment')
      appendNodes(wrap, fallback, depth + 1, ctx, env)
      if (wrap.children.length) return wrap
    } else if (isObj(fallback)) {
      const el = buildNode(fallback, depth + 1, ctx, env)
      if (el) return el
    }
    const label = allowText ? textField(get(node, 'accessibilityLabel') ?? get(node, 'label') ?? get(node, 'text'), ctx, '') : ''
    if (allowText && label && label !== MISSING) {
      const el = h('p', 're-text re-text-caption re-fallback-text', cleanString(label, 500))
      el.setAttribute('data-re-fallback', 'text')
      return el
    }
    return placeholderElement(message, 'unsupported')
  }
  function expandComponent(name, definition, node, depth, ctx, env) {
    if (env.stack.includes(name)) return placeholderElement(T('组件循环引用不可用：', 'Recursive component unavailable: ') + name, 'component-cycle')
    if (env.expansions >= LIMITS.expansions) return placeholderElement(T('组件展开次数超出限制', 'Too many component expansions'), 'component-limit')
    const body = get(definition, 'body')
    if (body === undefined || body === null || (!isObj(body) && !Array.isArray(body))) return placeholderElement(T('组件定义无效：', 'Invalid component: ') + name, 'component-invalid')
    const declared = get(definition, 'props')
    const rawProps = get(node, 'props')
    const names = Array.isArray(declared)
      ? declared.filter(prop => typeof prop === 'string' && SAFE_NAME.test(prop) && !UNSAFE_KEYS.has(prop)).slice(0, 32)
      : (isObj(rawProps) ? Object.keys(rawProps).filter(prop => !UNSAFE_KEYS.has(prop)).slice(0, 32) : [])
    const props = {}
    if (isObj(rawProps)) {
      for (const prop of names) {
        if (!hasOwn(rawProps, prop)) continue
        // 调用处字符串里的 {{path}} 按外层作用域插值；{bind:'path'} 保留原类型。
        if (typeof rawProps[prop] === 'string' && rawProps[prop].includes('{{')) { props[prop] = interpolate(rawProps[prop], ctx); continue }
        const state = { missing: false }
        const resolved = resolveDeep(rawProps[prop], ctx, state)
        if (state.missing) props[prop] = undefined
        else if (resolved !== undefined) props[prop] = resolved
        else if (rawProps[prop] === null) props[prop] = null
      }
    }
    deepFreeze(props)
    const wrapper = h('div', 're-fragment')
    wrapper.setAttribute('data-re-component', cleanString(name, 64))
    applyStyle(wrapper, get(node, 'style'))
    env.stack.push(name)
    env.expansions += 1
    try { appendNodes(wrapper, body, depth + 1, Object.assign({}, ctx, { props }), env) }
    finally { env.stack.pop() }
    return wrapper
  }
  function focusMark(el, env) {
    env.focusSeq += 1
    el.setAttribute('data-re-focus', 'f' + env.focusSeq)
    return el
  }

  // ---- 布局 ----
  BUILTINS.Column = (node, depth, ctx, env) => {
    const el = h('div', 're-col')
    applyStyle(el, get(node, 'style'))
    appendNodes(el, get(node, 'children'), depth + 1, ctx, env)
    return el
  }
  BUILTINS.Stack = BUILTINS.Column
  BUILTINS.Row = (node, depth, ctx, env) => {
    const el = h('div', 're-row')
    applyStyle(el, get(node, 'style'))
    appendNodes(el, get(node, 'children'), depth + 1, ctx, env)
    return el
  }
  BUILTINS.Grid = (node, depth, ctx, env) => {
    const el = h('div', 're-grid')
    applyStyle(el, get(node, 'style'))
    const columns = get(node, 'columns')
    const column = value => { const n = finiteNumber(value, NaN); return Number.isFinite(n) ? String(clamp(Math.round(n), 1, 6)) : null }
    if (typeof columns === 'number' || typeof columns === 'string') {
      const compact = column(columns)
      if (compact) {
        try { el.style.setProperty('--re-grid-compact', compact); el.style.setProperty('--re-grid-medium', compact); el.style.setProperty('--re-grid-expanded', compact) } catch (_) { /* ignore */ }
      }
    } else if (isObj(columns)) {
      const compact = column(get(columns, 'compact')) || '1'
      const medium = column(get(columns, 'medium')) || compact
      const expanded = column(get(columns, 'expanded')) || medium
      try { el.style.setProperty('--re-grid-compact', compact); el.style.setProperty('--re-grid-medium', medium); el.style.setProperty('--re-grid-expanded', expanded) } catch (_) { /* ignore */ }
    }
    appendNodes(el, get(node, 'children'), depth + 1, ctx, env)
    return el
  }
  BUILTINS.Card = (node, depth, ctx, env) => {
    const el = h('section', 're-card')
    applyStyle(el, get(node, 'style'))
    const title = textField(get(node, 'title'), ctx, '')
    if (title) {
      const heading = h('h3', 're-card-title', cleanString(title, 240))
      el.append(heading)
      setAttr(el, 'aria-label', cleanString(title, 240))
    }
    appendNodes(el, get(node, 'children'), depth + 1, ctx, env)
    return el
  }
  BUILTINS.Container = (node, depth, ctx, env) => {
    const el = h('div', 're-container')
    applyStyle(el, get(node, 'style'))
    appendNodes(el, get(node, 'children'), depth + 1, ctx, env)
    return el
  }
  BUILTINS.SafeArea = (node, depth, ctx, env) => {
    const el = h('div', 're-container re-safe-area')
    applyStyle(el, get(node, 'style'))
    appendNodes(el, get(node, 'children'), depth + 1, ctx, env)
    return el
  }
  BUILTINS.Scroll = (node, depth, ctx, env) => {
    const el = h('div', 're-scroll')
    applyStyle(el, get(node, 'style'))
    el.tabIndex = 0
    setAttr(el, 'role', 'group')
    const label = textField(get(node, 'label') ?? get(node, 'title'), ctx, '')
    if (label) el.setAttribute('aria-label', cleanString(label, 120))
    const maxHeight = get(node, 'maxHeight') ?? get(node, 'height')
    if (typeof maxHeight === 'number' && Number.isFinite(maxHeight)) { try { el.style.setProperty('max-height', clamp(maxHeight, 40, 4096) + 'px') } catch (_) { /* ignore */ } }
    appendNodes(el, get(node, 'children'), depth + 1, ctx, env)
    return el
  }
  BUILTINS.Spacer = node => {
    const el = h('div', 're-spacer')
    el.setAttribute('aria-hidden', 'true')
    applyStyle(el, get(node, 'style'))
    const width = get(node, 'width'); const size = get(node, 'size'); const height = get(node, 'height')
    try {
      if (typeof width === 'number' && Number.isFinite(width)) el.style.setProperty('width', clamp(width, 0, 512) + 'px')
      else if (typeof height === 'number' && Number.isFinite(height)) el.style.setProperty('height', clamp(height, 0, 512) + 'px')
      else el.style.setProperty('height', clamp(finiteNumber(size, 8), 0, 512) + 'px')
    } catch (_) { /* ignore */ }
    return el
  }
  BUILTINS.Divider = node => {
    const el = h('hr', 're-divider')
    applyStyle(el, get(node, 'style'))
    return el
  }

  // ---- 展示 ----
  BUILTINS.Text = (node, depth, ctx, env) => {
    const variant = get(node, 'variant')
    const kind = typeof variant === 'string' && SAFE_TEXT_VARIANTS.has(variant) ? variant : 'body'
    const tag = kind === 'title' ? 'h2' : kind === 'subtitle' ? 'h3' : 'p'
    const el = h(tag, 're-text re-text-' + kind)
    const tone = get(node, 'tone')
    if (typeof tone === 'string' && SAFE_TONES.has(tone)) el.classList.add('re-tone-' + tone)
    applyStyle(el, get(node, 'style'))
    el.textContent = cleanString(textField(get(node, 'text') ?? get(node, 'value') ?? get(node, 'content'), ctx, ''), LIMITS.text)
    return el
  }
  BUILTINS.Stat = (node, depth, ctx, env) => {
    const el = h('div', 're-stat')
    applyStyle(el, get(node, 'style'))
    const label = textField(get(node, 'label'), ctx, '')
    if (label) el.append(h('div', 're-stat-label', cleanString(label, 240)))
    const valueEl = h('strong', 're-stat-value', cleanString(valueText(get(node, 'value'), ctx), 240))
    const tone = get(node, 'tone')
    if (typeof tone === 'string' && SAFE_TONES.has(tone)) valueEl.classList.add('re-tone-' + tone)
    el.append(valueEl)
    const hint = textField(get(node, 'hint') ?? get(node, 'delta') ?? get(node, 'caption'), ctx, '')
    if (hint) el.append(h('div', 're-stat-hint', cleanString(hint, 300)))
    return el
  }
  BUILTINS.Badge = (node, depth, ctx, env) => {
    const el = h('span', 're-badge re-badge-' + toneOf(get(node, 'tone'), 'neutral'))
    applyStyle(el, get(node, 'style'))
    el.textContent = cleanString(textField(get(node, 'text') ?? get(node, 'label'), ctx, ''), 160)
    return el
  }
  BUILTINS.Icon = (node, depth, ctx, env) => {
    const name = get(node, 'name') ?? get(node, 'icon')
    const label = textField(get(node, 'label') ?? get(node, 'accessibilityLabel'), ctx, '')
    const el = h('span', 're-icon')
    applyStyle(el, get(node, 'style'))
    const glyph = iconGlyph(name)
    el.textContent = glyph || '•'
    if (label) { el.setAttribute('role', 'img'); el.setAttribute('aria-label', cleanString(label, 160)) }
    else el.setAttribute('aria-hidden', 'true')
    return el
  }
  BUILTINS.Image = (node, depth, ctx, env) => {
    const wrap = h('figure', 're-image-wrap')
    applyStyle(wrap, get(node, 'style'))
    const alt = cleanString(textField(get(node, 'alt'), ctx, T('图片', 'Image')), 300) || T('图片', 'Image')
    const resource = get(node, 'resource')
    const fallback = h('span', 're-image-fallback', alt)
    const img = h('img', 're-image')
    img.alt = alt
    img.hidden = true
    img.loading = 'lazy'
    img.decoding = 'async'
    img.referrerPolicy = 'no-referrer'
    wrap.append(img, fallback)
    // 只接受资源标识；src/url/href 等外部地址字段一律忽略。
    if (typeof resource !== 'string' || !resource.trim() || resource.length > 160 || /[\u0000-\u001F\u007F]/.test(resource)) {
      wrap.classList.add('is-unavailable')
      return wrap
    }
    const finish = (ok, url) => {
      if (env.isClosed()) return
      if (ok && url) {
        fallback.hidden = true
        img.hidden = false
        img.src = url
        wrap.classList.remove('is-unavailable')
      } else {
        img.hidden = true
        try { img.removeAttribute('src') } catch (_) { /* ignore */ }
        fallback.hidden = false
        wrap.classList.add('is-unavailable')
      }
    }
    img.addEventListener('error', () => finish(false))
    img.addEventListener('load', () => { if (img.src) { img.hidden = false; fallback.hidden = true } })
    env.loadResource(resource.trim(), finish, wrap)
    return wrap
  }
  BUILTINS.Progress = (node, depth, ctx, env) => {
    const el = h('div', 're-progress')
    applyStyle(el, get(node, 'style'))
    const label = textField(get(node, 'label'), ctx, '')
    if (label) el.append(h('div', 're-progress-label', cleanString(label, 240)))
    const maxRaw = get(node, 'max')
    const max = typeof maxRaw === 'number' && Number.isFinite(maxRaw) && maxRaw > 0 ? clamp(maxRaw, 1, 1e9) : 100
    const minRaw = get(node, 'min')
    const min = typeof minRaw === 'number' && Number.isFinite(minRaw) ? clamp(minRaw, -1e9, max - 1) : 0
    let raw = get(node, 'value')
    if (isBind(raw)) raw = resolvePath(raw.bind, ctx)
    let value = typeof raw === 'number' && Number.isFinite(raw) ? raw : (typeof raw === 'string' && raw.trim() !== '' && Number.isFinite(Number(raw)) ? Number(raw) : null)
    const row = h('div', 're-progress-row')
    const track = h('div', 're-progress-track')
    track.setAttribute('role', 'progressbar')
    track.setAttribute('aria-valuemin', String(min))
    track.setAttribute('aria-valuemax', String(max))
    let shown = MISSING
    if (value === null) {
      track.classList.add('is-missing')
      track.setAttribute('aria-valuetext', T('不可用', 'Unavailable'))
      track.append(h('span', 're-progress-missing', MISSING))
    } else {
      value = clamp(value, min, max)
      const percent = max > min ? ((value - min) / (max - min)) * 100 : 0
      track.setAttribute('aria-valuenow', String(value))
      const fill = h('div', 're-progress-fill')
      try { fill.style.setProperty('width', clamp(percent, 0, 100).toFixed(2) + '%') } catch (_) { /* ignore */ }
      const tone = get(node, 'tone')
      if (typeof tone === 'string' && SAFE_TONES.has(tone)) fill.classList.add('re-tone-' + tone)
      track.append(fill)
      shown = max === 100 ? Math.round(value) + '%' : String(value) + ' / ' + String(max)
    }
    row.append(track)
    if (get(node, 'showValue') !== false) row.append(h('span', 're-progress-value', shown))
    el.append(row)
    return el
  }

  // ---- 输入 ----
  function fieldBinding(node, ctx, env) {
    let rawPath = null
    const bind = get(node, 'bind')
    if (typeof bind === 'string') rawPath = bind
    else if (isBind(bind)) rawPath = bind.bind
    else { const value = get(node, 'value'); if (isBind(value)) rawPath = value.bind }
    if (!rawPath) {
      const name = get(node, 'name')
      if (typeof name === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,40}$/.test(name)) rawPath = 'local.' + name
      else rawPath = 'local.__fields.f' + (env.fieldSeq++)
    }
    const writable = !!parseLocalTarget(rawPath)
    return { path: writable ? rawPath : null, writable, value: resolvePath(rawPath, ctx) }
  }
  function fieldElement(node, ctx, env, binding, kind) {
    const wrap = h('label', 're-field')
    applyStyle(wrap, get(node, 'style'))
    const label = textField(get(node, 'label'), ctx, '')
    if (label) wrap.append(h('span', 're-label', cleanString(label, 240)))
    let control
    let read
    if (kind === 'textarea') {
      control = h('textarea', 're-input re-textarea')
      const rows = clamp(Math.round(finiteNumber(get(node, 'rows'), 3)), 1, 12)
      control.rows = rows
      const maxLength = clamp(Math.round(finiteNumber(get(node, 'maxLength'), 2000)), 1, 8000)
      control.maxLength = maxLength
      let value = binding.value
      if (value === undefined && binding.writable) { const literal = get(node, 'value'); if (literal !== undefined && !isBind(literal) && literal !== null) value = literal }
      control.value = clipText(value === undefined || value === null ? '' : value, maxLength)
      read = () => control.value.slice(0, maxLength)
    } else {
      control = h('input', 're-input')
      control.type = ['text', 'password', 'number', 'email', 'tel', 'search', 'url'].includes(get(node, 'type')) ? get(node, 'type') : 'text'
      const maxLength = clamp(Math.round(finiteNumber(get(node, 'maxLength'), 2000)), 1, 8000)
      control.maxLength = maxLength
      let value = binding.value
      if (value === undefined && binding.writable) { const literal = get(node, 'value'); if (literal !== undefined && !isBind(literal) && literal !== null) value = literal }
      const numeric = control.type === 'number' && (typeof value === 'number' || typeof binding.value === 'number')
      control.value = clipText(value === undefined || value === null ? '' : value, maxLength)
      for (const key of ['min', 'max', 'step']) {
        const raw = get(node, key)
        if (typeof raw === 'number' && Number.isFinite(raw)) control[key] = String(raw)
      }
      read = () => {
        let next = control.value.slice(0, maxLength)
        if (numeric && next !== '' && Number.isFinite(Number(next))) next = Number(next)
        return next
      }
    }
    const placeholder = textField(get(node, 'placeholder'), ctx, '')
    if (placeholder) control.placeholder = cleanString(placeholder, 200)
    const disabled = resolveDisabled(node, ctx)
    if (!binding.writable) { control.readOnly = true; control.classList.add('is-readonly') }
    if (!binding.writable || disabled) control.disabled = true
    if (kind === 'textarea' && get(node, 'readonly') !== true && binding.writable) control.readOnly = false
    control.setAttribute('autocomplete', 'off')
    focusMark(control, env)
    wrap.append(control)
    if (!binding.writable) wrap.classList.add('is-readonly')
    const onInput = get(node, 'onInput')
    const onChange = get(node, 'onChange')
    const onSubmit = get(node, 'onSubmit')
    let composing = false
    const emit = handler => {
      if (!binding.writable) return
      env.fieldChanged(binding.path, read(), handler || null, ctx)
    }
    control.addEventListener('compositionstart', () => {
      if (binding.writable) { composing = true; env.beginComposition(control) }
    })
    control.addEventListener('compositionend', () => {
      if (!composing) return
      composing = false
      if (!env.endComposition(control)) return
      env.fieldChanged(binding.path, read(), onInput || onChange || null, ctx)
      env.flushComposition()
    })
    control.addEventListener('input', () => {
      if (!binding.writable) return
      if (composing) { env.setLocalOnly(binding.path, read()); return }
      emit(onInput)
    })
    control.addEventListener('change', () => {
      if (!binding.writable || composing) return
      emit(onChange)
    })
    control.addEventListener('keydown', event => {
      if (!onSubmit || event.key !== 'Enter' || composing) return
      if (kind === 'textarea' && !(event.ctrlKey || event.metaKey)) return
      if (typeof event.preventDefault === 'function') event.preventDefault()
      if (!binding.writable) { env.runHandler(onSubmit, ctx); return }
      env.fieldChanged(binding.path, read(), null, ctx)
      env.runHandler(onSubmit, ctx)
    })
    return wrap
  }
  BUILTINS.Input = (node, depth, ctx, env) => {
    const binding = fieldBinding(node, ctx, env)
    return fieldElement(node, ctx, env, binding, 'input')
  }
  BUILTINS.TextArea = (node, depth, ctx, env) => {
    const binding = fieldBinding(node, ctx, env)
    return fieldElement(node, ctx, env, binding, 'textarea')
  }
  BUILTINS.Button = (node, depth, ctx, env) => {
    const variantRaw = get(node, 'variant') ?? get(node, 'tone')
    const variant = typeof variantRaw === 'string' && SAFE_VARIANTS.has(variantRaw) ? variantRaw : 'secondary'
    const btn = h('button', 're-button re-button-' + variant)
    btn.type = 'button'
    const text = textField(get(node, 'text') ?? get(node, 'label') ?? get(node, 'title'), ctx, T('按钮', 'Button'))
    const glyph = iconGlyph(get(node, 'icon'))
    if (glyph) { const icon = h('span', 're-icon', glyph); icon.setAttribute('aria-hidden', 'true'); btn.append(icon) }
    btn.append(h('span', 're-button-text', cleanString(text || T('按钮', 'Button'), 300)))
    applyStyle(btn, get(node, 'style'))
    focusMark(btn, env)
    if (resolveDisabled(node, ctx)) { btn.disabled = true; btn.classList.add('is-static-disabled') }
    const click = get(node, 'onClick')
    if (click === undefined || click === null) {
      btn.disabled = true
      btn.classList.add('is-static-disabled')
      btn.setAttribute('title', T('此按钮未绑定操作', 'This button has no action'))
      return btn
    }
    const actionName = handlerActionName(click)
    if (!actionName || !hasOwn(env.actions, actionName)) {
      btn.classList.add('is-unknown-action')
      btn.addEventListener('click', event => { if (typeof event.preventDefault === 'function') event.preventDefault(); env.unknownAction(actionName) })
      return btn
    }
    btn.setAttribute('data-re-action', actionName)
    env.registerButton(actionName, btn)
    btn.addEventListener('click', event => {
      if (typeof event.preventDefault === 'function') event.preventDefault()
      if (env.isClosed()) return
      env.runAction(actionName, ctx)
    })
    return btn
  }
  BUILTINS.Switch = (node, depth, ctx, env) => {
    const binding = fieldBinding(node, ctx, env)
    const wrap = h('label', 're-switch')
    applyStyle(wrap, get(node, 'style'))
    const input = h('input', 're-switch-input')
    input.type = 'checkbox'
    input.setAttribute('role', 'switch')
    let checked = binding.value === true || binding.value === 'true' || binding.value === 1
    if (binding.value === undefined && binding.writable) { const literal = get(node, 'checked') ?? get(node, 'value'); if (typeof literal === 'boolean') checked = literal }
    input.checked = checked
    const disabled = resolveDisabled(node, ctx)
    if (!binding.writable || disabled) input.disabled = true
    focusMark(input, env)
    wrap.append(input)
    const text = textField(get(node, 'label') ?? get(node, 'text'), ctx, '')
    if (text) wrap.append(h('span', 're-switch-label', cleanString(text, 400)))
    input.addEventListener('change', () => {
      if (!binding.writable) { input.checked = checked; return }
      env.fieldChanged(binding.path, Boolean(input.checked), get(node, 'onChange') ?? null, ctx)
    })
    return wrap
  }
  BUILTINS.Select = (node, depth, ctx, env) => {
    const binding = fieldBinding(node, ctx, env)
    const wrap = h('label', 're-field')
    applyStyle(wrap, get(node, 'style'))
    const label = textField(get(node, 'label'), ctx, '')
    if (label) wrap.append(h('span', 're-label', cleanString(label, 240)))
    let options = get(node, 'options')
    if (isBind(options)) options = resolvePath(options.bind, ctx)
    if (!Array.isArray(options)) { wrap.append(h('div', 're-placeholder', T('选项不可用', 'Options unavailable'))); return wrap }
    const select = h('select', 're-input re-select')
    const items = []
    for (const option of options.slice(0, 100)) {
      if (typeof option === 'string' || typeof option === 'number') { items.push({ label: String(option), value: option }); continue }
      if (!isObj(option)) continue
      const rawLabel = get(option, 'label'); const rawValue = get(option, 'value')
      const value = rawValue !== undefined ? rawValue : rawLabel
      if (typeof value !== 'string' && typeof value !== 'number') continue
      const labelText = textField(rawLabel !== undefined ? rawLabel : value, ctx, String(value))
      items.push({ label: labelText, value })
    }
    let value = binding.value
    if (value === undefined && binding.writable) { const literal = get(node, 'value'); if (literal !== undefined && !isBind(literal)) value = literal }
    let selected = items.findIndex(item => item.value === value)
    if (selected < 0 && value !== undefined && value !== null) selected = items.findIndex(item => String(item.value) === String(value))
    const placeholder = textField(get(node, 'placeholder'), ctx, T('请选择', 'Select…'))
    if (selected < 0) { const first = h('option', null, cleanString(placeholder, 120)); first.value = ''; select.append(first); select.value = '' }
    items.forEach((item, index) => { const option = h('option', null, cleanString(item.label, 160)); option.value = String(index); select.append(option) })
    select.value = selected >= 0 ? String(selected) : ''
    if (!binding.writable || resolveDisabled(node, ctx)) select.disabled = true
    focusMark(select, env)
    select.addEventListener('change', () => {
      if (!binding.writable) return
      const index = select.value === '' ? -1 : Number(select.value)
      const next = index >= 0 && items[index] ? items[index].value : ''
      env.fieldChanged(binding.path, next, get(node, 'onChange') ?? null, ctx)
    })
    wrap.append(select)
    return wrap
  }
  BUILTINS.Slider = (node, depth, ctx, env) => {
    const binding = fieldBinding(node, ctx, env)
    const min = finiteNumber(get(node, 'min'), 0)
    const maxCandidate = finiteNumber(get(node, 'max'), 100)
    const max = maxCandidate > min ? maxCandidate : min + 100
    const stepRaw = finiteNumber(get(node, 'step'), 1)
    const step = stepRaw > 0 ? stepRaw : 1
    let value = binding.value
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      const literal = get(node, 'value')
      value = typeof literal === 'number' && Number.isFinite(literal) ? literal : (binding.writable ? min : null)
    }
    const current = value === null ? min : clamp(value, min, max)
    const wrap = h('label', 're-field re-field-slider')
    applyStyle(wrap, get(node, 'style'))
    const labelText = textField(get(node, 'label'), ctx, '')
    const head = h('span', 're-label')
    if (labelText) head.append(h('span', null, cleanString(labelText, 240)), ' ')
    const output = h('output', 're-slider-value', String(current))
    head.append(output)
    wrap.append(head)
    const input = h('input', 're-input re-slider')
    input.type = 'range'
    input.min = String(min); input.max = String(max); input.step = String(step); input.value = String(current)
    if (!binding.writable || resolveDisabled(node, ctx)) input.disabled = true
    focusMark(input, env)
    input.addEventListener('input', () => {
      if (!binding.writable) return
      const next = clamp(Number(input.value), min, max)
      env.setLocalOnly(binding.path, next)
      output.textContent = String(next)
    })
    input.addEventListener('change', () => {
      if (!binding.writable) return
      const next = clamp(Number(input.value), min, max)
      env.setLocalOnly(binding.path, next)
      env.rebuild()
      env.runHandler(get(node, 'onChange') ?? get(node, 'onInput') ?? null, ctx)
    })
    wrap.append(input)
    return wrap
  }

  // ---- 数据与状态 ----
  // Canvas 是声明式绘图区。仅从固定图元和已验证的数字/颜色构造 SVG，不复制输入属性。
  function graphicPart(tag, attributes) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag)
    for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, String(value))
    return el
  }
  function graphicSurface(width, height, label) {
    return graphicPart('svg', { viewBox: '0 0 ' + width + ' ' + height, role: 'img', 'aria-label': label, focusable: 'false' })
  }
  function drawSurface(node, marks, label, ctx) {
    const width = get(node, 'width'), height = get(node, 'height')
    if (!Number.isInteger(width) || width < 16 || width > 640 || !Number.isInteger(height) || height < 16 || height > 320) return null
    const surface = graphicSurface(width, height, label)
    const n = (mark, key) => {
      const v = get(mark, key)
      return isBind(v) ? resolvePath(v.bind, ctx) : v
    }
    const inRange = (v, max) => Number.isFinite(v) && v >= 0 && v <= max
    for (const mark of marks) {
      if (!isObj(mark)) return null
      const type = get(mark, 'type')
      if (type === 'line') {
        const x1 = n(mark, 'x1'), y1 = n(mark, 'y1'), x2 = n(mark, 'x2'), y2 = n(mark, 'y2')
        const stroke = colorValue(get(mark, 'stroke')), size = get(mark, 'lineWidth') ?? 2
        if (!stroke || !inRange(x1, width) || !inRange(x2, width) || !inRange(y1, height) || !inRange(y2, height) || !inRange(size, 16) || size < 1) return null
        surface.append(graphicPart('line', { x1, y1, x2, y2, stroke, 'stroke-width': size }))
      } else {
        const x = n(mark, 'x'), y = n(mark, 'y'), fill = colorValue(get(mark, 'fill'))
        if (!fill || !inRange(x, width) || !inRange(y, height)) return null
        if (type === 'circle') {
          const r = n(mark, 'radius')
          if (!inRange(r, Math.max(width, height))) return null
          surface.append(graphicPart('circle', { cx: x, cy: y, r, fill }))
        } else if (type === 'rect') {
          const w = n(mark, 'width'), h = n(mark, 'height')
          if (!inRange(w, width) || !inRange(h, height)) return null
          surface.append(graphicPart('rect', { x, y, width: w, height: h, fill }))
        } else return null
      }
    }
    return surface
  }
  function drawChart(node, values, label, ctx) {
    const rawLabels = get(node, 'labels')
    const labels = isBind(rawLabels) ? resolvePath(rawLabels.bind, ctx) : rawLabels
    if (rawLabels !== undefined && (!Array.isArray(labels) || labels.length !== values.length || !labels.every(s => typeof s === 'string'))) return null
    if (!values.every(v => Number.isFinite(v) && Math.abs(v) <= 1e9)) return null
    const unit = cleanString(textField(get(node, 'unit'), ctx, ''), 12)
    const color = colorValue(get(node, 'color') ?? '$primary')
    if (!color) return null
    const bars = node.type === 'BarChart'
    const min = Math.min(...values), max = Math.max(...values)
    const bottom = bars || min === max ? Math.min(0, min) : min
    const top = bars || min === max ? Math.max(0, max) : max
    const y = v => 101 - (v - bottom) / (top - bottom || 1) * 94
    const step = 296 / values.length
    const x = i => bars || values.length === 1 ? 12 + step * (i + 0.5) : 12 + 296 * i / (values.length - 1)
    const surface = graphicSurface(320, 108, label)
    const baseline = y(Math.min(top, Math.max(0, bottom)))
    surface.append(graphicPart('line', { x1: 4, x2: 316, y1: baseline, y2: baseline, stroke: TOKEN_VARS.divider }))
    if (bars) {
      values.forEach((v, i) => surface.append(graphicPart('rect', {
        x: x(i) - step * 0.33, y: Math.min(y(v), baseline), width: step * 0.66,
        height: Math.abs(y(v) - baseline), fill: color,
      })))
    } else {
      const points = values.map((v, i) => x(i) + ',' + y(v)).join(' ')
      surface.append(graphicPart('polyline', { points, fill: 'none', stroke: color, 'stroke-width': 2.5, 'stroke-linejoin': 'round' }))
      surface.append(graphicPart('circle', { cx: x(values.length - 1), cy: y(values[values.length - 1]), r: 4, fill: color }))
    }
    const chart = h('div', 're-chart')
    const caption = i => (labels ? cleanString(labels[i], 40) : '#' + (i + 1)) + ' · ' + values[i] + unit
    const footer = h('div', 're-chart-ends')
    footer.append(h('span', '', caption(0)))
    if (values.length > 1) footer.append(h('span', '', caption(values.length - 1)))
    const details = h('details', 're-chart-data')
    details.append(h('summary', '', T('数据', 'Data') + ' · ' + min + ' – ' + max + unit))
    values.forEach((_, i) => details.append(h('div', '', caption(i))))
    chart.append(h('strong', '', label), surface, footer, details)
    return chart
  }
  BUILTINS.LineChart = BUILTINS.BarChart = BUILTINS.Canvas = (node, depth, ctx, env) => {
    const fallback = () => renderFallback(node, depth, ctx, env, T('无法绘制此图形', 'Graphic unavailable'), true)
    const canvas = node.type === 'Canvas'
    const data = get(node, canvas ? 'draw' : 'values')
    const marks = isBind(data) ? resolvePath(data.bind, ctx) : data
    if (!canDraw || !Array.isArray(marks) || !marks.length || marks.length > LIMITS.marksPerGraphic ||
        env.graphics >= LIMITS.graphics || env.marks + marks.length > LIMITS.marksPerPage) return fallback()
    env.graphics++
    env.marks += marks.length
    const label = cleanString(textField(get(node, 'accessibilityLabel') ?? get(node, 'label'), ctx, T('图形', 'Graphic')), 120)
    const graphic = canvas ? drawSurface(node, marks, label, ctx) : drawChart(node, marks, label, ctx)
    if (!graphic) return fallback()
    const wrap = h('div', canvas ? 're-graphic re-canvas' : 're-graphic')
    applyStyle(wrap, get(node, 'style'))
    wrap.append(graphic)
    const a = get(node, 'animation')
    if (env.enter && canAnimate && isObj(a) && a.type === 'tween' && a.property === 'opacity' && a.to === 1 &&
        Number.isFinite(a.from) && a.from >= 0.25 && a.from < 1 && Number.isInteger(a.duration) && a.duration >= 100 && a.duration <= 800 &&
        root.matchMedia('(prefers-reduced-motion: no-preference)').matches) {
      wrap.style.setProperty('--re-fade-from', String(a.from))
      wrap.style.setProperty('--re-fade-time', a.duration + 'ms')
      wrap.classList.add('re-fade-in')
    }
    return wrap
  }
  BUILTINS.Table = (node, depth, ctx, env) => {
    const wrap = h('div', 're-table-wrap')
    applyStyle(wrap, get(node, 'style'))
    let columns = get(node, 'columns'); if (isBind(columns)) columns = resolvePath(columns.bind, ctx)
    let rows = get(node, 'rows'); if (isBind(rows)) rows = resolvePath(rows.bind, ctx)
    if (columns === undefined && Array.isArray(rows) && rows.length && isObj(rows[0])) {
      columns = Object.keys(rows[0]).filter(key => !UNSAFE_KEYS.has(key)).slice(0, LIMITS.tableColumns).map(key => ({ key, label: key }))
    }
    if (!Array.isArray(columns) || !Array.isArray(rows)) { wrap.append(missingElement(T('表格数据不可用', 'Table data unavailable'))); return wrap }
    const cols = []
    for (const column of columns.slice(0, LIMITS.tableColumns)) {
      if (typeof column === 'string' || typeof column === 'number') { cols.push({ index: cols.length, key: typeof column === 'string' ? column : null, label: cleanString(String(column), 80), align: 'left' }); continue }
      if (!isObj(column)) continue
      const rawKey = get(column, 'key') ?? get(column, 'field')
      const key = typeof rawKey === 'string' && rawKey && !UNSAFE_KEYS.has(rawKey) ? rawKey : null
      const labelText = textField(get(column, 'label') ?? key ?? '', ctx, '')
      cols.push({ index: cols.length, key, label: cleanString(labelText || key || MISSING, 100), align: SAFE_ALIGN.has(get(column, 'align')) ? get(column, 'align') : 'left' })
    }
    if (!cols.length) { wrap.append(missingElement(T('表格没有可显示的列', 'Table has no columns'))); return wrap }
    const table = h('table', 're-table')
    const caption = textField(get(node, 'caption'), ctx, '')
    if (caption) table.append(h('caption', null, cleanString(caption, 200)))
    const head = h('thead'); const headRow = h('tr')
    for (const column of cols) { const th = h('th', 're-align-' + column.align, column.label); th.setAttribute('scope', 'col'); headRow.append(th) }
    head.append(headRow); table.append(head)
    const body = h('tbody')
    const limit = Math.min(rows.length, LIMITS.tableRows)
    if (!rows.length) {
      const row = h('tr'); const cell = h('td', 're-table-empty', cleanString(textField(get(node, 'empty'), ctx, T('暂无数据', 'No data')), 200))
      cell.colSpan = cols.length; row.append(cell); body.append(row)
    } else {
      for (let i = 0; i < limit; i++) {
        const source = rows[i]
        const tr = h('tr')
        for (const column of cols) {
          let raw
          if (Array.isArray(source)) raw = column.key !== null && /^\d+$/.test(column.key) ? source[Number(column.key)] : (column.key !== null && isObj(source) ? get(source, column.key) : source[column.index])
          else if (isObj(source)) raw = column.key !== null ? get(source, column.key) : undefined
          else raw = column.index === 0 ? source : undefined
          tr.append(h('td', 're-align-' + column.align, cleanString(formatCell(raw), 500)))
        }
        body.append(tr)
      }
    }
    table.append(body); wrap.append(table)
    if (rows.length > limit) wrap.append(h('p', 're-note', T('仅显示前 ' + limit + ' 行', 'Showing first ' + limit + ' rows')))
    return wrap
  }
  function formatCell(value) {
    if (value === undefined || value === null) return MISSING
    if (typeof value === 'string') return value
    if (typeof value === 'number') return Number.isFinite(value) ? String(value) : MISSING
    if (typeof value === 'boolean') return value ? 'true' : 'false'
    try { return JSON.stringify(value) } catch (_) { return MISSING }
  }
  BUILTINS.List = (node, depth, ctx, env) => {
    const wrap = h('div', 're-list')
    applyStyle(wrap, get(node, 'style'))
    const itemsEl = h('div', 're-list-items')
    itemsEl.setAttribute('role', 'list')
    const rawItems = get(node, 'items')
    const template = get(node, 'template') ?? get(node, 'item') ?? get(node, 'row')
    if (rawItems !== undefined) {
      const items = isBind(rawItems) ? resolvePath(rawItems.bind, ctx) : rawItems
      if (items === undefined || items === null) itemsEl.append(missingElement(textField(get(node, 'unavailable') ?? get(node, 'missing'), ctx, T('数据不可用', 'Data unavailable'))))
      else if (!Array.isArray(items)) itemsEl.append(missingElement(T('列表数据不可用', 'List data unavailable')))
      else if (!items.length) itemsEl.append(h('div', 're-empty', cleanString(textField(get(node, 'empty'), ctx, T('暂无数据', 'No data')), 240)))
      else {
        const limit = Math.min(items.length, LIMITS.listItems)
        const keyField = rowKeyOf(node)
        for (let i = 0; i < limit; i++) {
          const entry = items[i]
          const row = h('div', 're-list-item')
          row.setAttribute('role', 'listitem')
          const rawKey = keyField && isObj(entry) ? get(entry, keyField) : (isObj(entry) ? (get(entry, 'key') ?? get(entry, 'id')) : undefined)
          if (typeof rawKey === 'string' || typeof rawKey === 'number') row.setAttribute('data-re-key', cleanString(String(rawKey), 64))
          const item = deepFreeze(cloneJson(entry))
          if (item === undefined) row.append(missingElement(T('无效的列表项', 'Invalid list item')))
          else {
            let rowTemplate = template
            if (rowTemplate === undefined && isObj(entry) && typeof get(entry, 'type') === 'string') rowTemplate = entry
            if (rowTemplate !== undefined) appendNodes(row, rowTemplate, depth + 1, Object.assign({}, ctx, { item }), env)
            else if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') row.append(h('span', 're-list-text', cleanString(String(item), 1000)))
            else if (isObj(item)) {
              let shown
              for (const key of ['label', 'title', 'text', 'name', 'value']) { const candidate = get(item, key); if (typeof candidate === 'string' || typeof candidate === 'number') { shown = candidate; break } }
              row.append(h('span', 're-list-text', shown !== undefined ? cleanString(String(shown), 1000) : MISSING))
            } else row.append(h('span', 're-list-text', MISSING))
          }
          itemsEl.append(row)
        }
        if (items.length > limit) itemsEl.append(h('p', 're-note', T('仅显示前 ' + limit + ' 项', 'Showing first ' + limit + ' items')))
      }
    }
    appendNodes(itemsEl, get(node, 'children'), depth + 1, ctx, env)
    if (!itemsEl.children.length) itemsEl.append(h('div', 're-empty', cleanString(textField(get(node, 'empty'), ctx, T('暂无数据', 'No data')), 240)))
    wrap.append(itemsEl)
    return wrap
  }
  BUILTINS.Empty = (node, depth, ctx, env) => {
    const el = h('div', 're-empty-state')
    applyStyle(el, get(node, 'style'))
    const glyph = iconGlyph(get(node, 'icon'))
    if (glyph) { const icon = h('span', 're-icon re-empty-icon', glyph); icon.setAttribute('aria-hidden', 'true'); el.append(icon) }
    const title = textField(get(node, 'title'), ctx, '')
    if (title) el.append(h('strong', 're-empty-title', cleanString(title, 160)))
    const text = textField(get(node, 'text') ?? get(node, 'description'), ctx, T('暂无数据', 'Nothing here'))
    el.append(h('span', 're-empty-text', cleanString(text, 400)))
    return el
  }
  BUILTINS.Loading = (node, depth, ctx, env) => {
    const el = h('div', 're-loading')
    el.setAttribute('role', 'status')
    applyStyle(el, get(node, 'style'))
    const spinner = h('span', 're-spinner'); spinner.setAttribute('aria-hidden', 'true')
    el.append(spinner, h('span', 're-loading-text', cleanString(textField(get(node, 'text') ?? get(node, 'label'), ctx, T('加载中…', 'Loading…')), 240)))
    return el
  }
  function alertBuilder(node, depth, ctx, env, forcedTone) {
    const tone = forcedTone || toneOf(get(node, 'tone'), 'info')
    const el = h('div', 're-alert re-alert-' + tone)
    el.setAttribute('role', tone === 'error' ? 'alert' : 'status')
    applyStyle(el, get(node, 'style'))
    const title = textField(get(node, 'title'), ctx, '')
    if (title) el.append(h('strong', 're-alert-title', cleanString(title, 200)))
    const text = textField(get(node, 'text') ?? get(node, 'message') ?? get(node, 'description'), ctx, '')
    if (text) el.append(h('div', 're-alert-text', cleanString(text, 1000)))
    return el
  }
  BUILTINS.Alert = (node, depth, ctx, env) => alertBuilder(node, depth, ctx, env, null)
  BUILTINS.Error = (node, depth, ctx, env) => alertBuilder(node, depth, ctx, env, 'error')

  // ============================================================================
  // 7. 会话：生命周期、快照/补丁/回执、事件长轮询与资源
  // ============================================================================
  const sessions = new Set()

  // The trusted built-in panel has a native chart. No plugin-supplied SVG or timer.
  function createPerformanceView(sample) {
    const root = h('section', 're-performance')
    const state = h('span', 're-live-state')
    const toggle = h('button', 're-live-toggle')
    toggle.type = 'button'
    const grid = h('div', 're-trends')
    const caption = h('p', 're-trend-caption')
    root.append(grid, caption)
    let history = [], timer, paused = false, enabled = false, waiting = false

    const svgNode = graphicPart
    function metric(key, title) {
      const card = h('article', 're-trend re-trend-' + key)
      const header = h('div', 're-trend-head')
      const value = h('strong', 're-trend-value')
      header.append(h('h3', '', title), value)
      const plot = h('div', 're-plot')
      const svg = svgNode('svg', {viewBox:'0 0 600 100',preserveAspectRatio:'none','aria-hidden':'true'})
      const dot = h('span','re-trend-dot')
      plot.append(svg, dot)
      const axis = h('div', 're-trend-axis')
      axis.append(h('span','',T('60 秒前','60s ago')), h('span','','0 – 100%'), h('span','',T('最新','Latest')))
      const range = h('div', 're-trend-range')
      card.append(header, plot, axis, range)
      grid.append(card)
      return now => {
        const latest = history[history.length - 1][key]
        value.textContent = latest + '%'
        dot.style.bottom = latest + '%'
        const values = history.map(row => row[key])
        const mean = Math.round(values.reduce((sum,n) => sum+n,0) / values.length)
        range.textContent = T('平均 ', 'Avg ') + mean + '%   ·   ' + T('峰值 ', 'Peak ') + Math.max(...values) + '%'
        // Do not interpolate across a background interval or an interrupted connection.
        const segments = []
        for (let i=0; i<history.length; i++) {
          const row = history[i]
          if (!i || row.at - history[i-1].at > 6500) segments.push([])
          segments[segments.length-1].push([600-(now-row.at)/100, 100-row[key]])
        }
        svg.replaceChildren()
        for (const points of segments) {
          if (points.length < 2) continue
          const coords = points.map(pair => pair.join(',')).join(' ')
          svg.append(svgNode('polygon',{points: points[0][0]+',100 '+coords+' '+points[points.length-1][0]+',100',fill:'currentColor',opacity:'.13'}),
            svgNode('polyline',{points:coords,fill:'none',stroke:'currentColor','stroke-width':2.4,'stroke-linejoin':'round','vector-effect':'non-scaling-stroke'}))
        }
      }
    }
    const cpu = metric('cpu','CPU')
    const memory = metric('memory',T('内存','Memory'))
    function schedule() {
      clearTimeout(timer)
      state.setAttribute('data-live', String(enabled && !paused))
      state.textContent = paused ? T('已暂停','Paused') : !enabled ? T('等待连接','Waiting for connection') : T('实时 · 每 3 秒','Live · Every 3s')
      toggle.textContent = paused ? T('继续采样','Resume') : T('暂停采样','Pause')
      toggle.setAttribute('aria-pressed',String(paused))
      if (!enabled || paused || waiting) return
      timer = setTimeout(async () => {
        waiting = true
        try { await sample() } finally { waiting = false; schedule() }
      },3000)
    }
    toggle.addEventListener('click',()=>{paused=!paused;schedule()})
    return {
      root, state, toggle,
      enable(value) { enabled=value; schedule() },
      draw(id, revision, data) {
        if (history.length && history[history.length-1].id !== id) history=[]
        if (history.length && history[history.length-1].revision === revision) return
        const at = Date.now()
        history = history.filter(p => p.at <= at && at-p.at <= 60000).slice(-119)
        history.push({id,revision,at,cpu:data.cpu,memory:data.memory})
        cpu(at); memory(at)
        root.setAttribute('data-points',String(history.length))
        caption.textContent = T('最近采样 ','Updated ') + new Date(at).toLocaleTimeString() + ' · ' +
          (history.length === 1 ? T('正在积累趋势数据','Collecting trend data') : T('最近 60 秒','Last 60 seconds'))
      }
    }
  }

  function createSession(options) {
    const opts = options && typeof options === 'object' ? options : {}
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') throw new Error('DshRemoteExtensions requires a DOM')
    const preview = opts.mode === 'preview' || opts.mode === 'offline' || opts.offline === true || opts.fixture !== undefined || opts.page !== undefined
    const target = opts.target || opts.container
    if (!target || typeof target.replaceChildren !== 'function') throw new Error('DshRemoteExtensions.mount requires a target element')
    const config = opts.config || null
    const mode = preview ? 'preview' : 'live'
    const fallbackExtensionId = typeof opts.extensionId === 'string' ? opts.extensionId : (isObj(opts.extension) && typeof opts.extension.extensionId === 'string' ? opts.extension.extensionId : '')
    const extensionMeta = isObj(opts.extension) ? opts.extension : {}
    const builtinMonitor = !preview && fallbackExtensionId === 'example.monitor:panel' && extensionMeta.source === 'builtin' &&
      typeof document.createElementNS === 'function' && Array.isArray(extensionMeta.methods) &&
      extensionMeta.methods.some(m => m.id === 'sample' && m.effect === 'read' && m.permission === 'monitor.read')
    let monitor = null, offline = false, catchupTimer
    const extensionName = typeof extensionMeta.name === 'string' && extensionMeta.name ? cleanString(extensionMeta.name, 80) : ''
    const packaged = !preview && fallbackExtensionId.startsWith('dshui:')
    const sourceLabel = packaged ? T('页面包','Page package') : sanitizeSource(extensionMeta.source)
    const entry = typeof opts.entry === 'string' && opts.entry ? opts.entry : 'plugins'
    const actionTimeout = finiteNumber(opts.actionTimeout, DEFAULT_ACTION_TIMEOUT)
    const renderTimeout = finiteNumber(opts.renderTimeout, DEFAULT_RENDER_TIMEOUT)
    const statusTimeout = finiteNumber(opts.statusTimeout, DEFAULT_STATUS_TIMEOUT)
    const resourceTimeout = finiteNumber(opts.resourceTimeout, DEFAULT_RESOURCE_TIMEOUT)
    const eventWait = clamp(Math.round(finiteNumber(opts.eventWait, EVENT_WAIT)), 0, 20000)
    const retryBase = clamp(finiteNumber(opts.retryBaseDelay, RETRY_BASE), 0, 60000)
    const retryMax = Math.max(retryBase, finiteNumber(opts.retryMaxDelay, RETRY_MAX))
    const useEvents = opts.events !== false
    const requestIdFactory = typeof opts.requestIdFactory === 'function' ? opts.requestIdFactory : null

    // --- 会话局部状态 ---
    let closed = false
    let page = null
    let routes = [], routeIndex = 0, liveKeys = [], companion = null
    const drafts = new Map()
    let remote = {}
    let local = {}
    let revision = null
    let components = new Map()
    let actions = Object.create(null)
    let phase = 'loading'
    let buildGen = 0
    let composingField = null
    let pendingRebuild = false
    let actionButtons = new Map()
    let actionStates = new Map()
    let statusState = null
    let bannerState = null
    let actionSeq = 0
    let refreshTask = null
    let refreshController = null
    let eventsActive = false
    let eventEpoch = 0
    let eventController = null
    let retryTimer = null
    let retryWaiter = null
    let retryCount = 0
    let lastReceipt = null
    const resources = new Map()
    let neededResources = new Set()
    const sessionAbort = new AbortController()
    let pendingReadyResolve
    let readySettled = false
    const ready = new Promise(resolve => { pendingReadyResolve = resolve })

    // --- 传输：预览模式绝不触碰全局 fetch ---
    const transport = opts.transport || (preview ? null : createHttpTransport(config))
    function previewFixture() {
      let fixture = opts.fixture !== undefined ? opts.fixture : opts.page
      if (isObj(fixture) && hasOwn(fixture, 'fixture')) fixture = fixture.fixture
      if (isObj(fixture) && fixture.ok === true && isObj(fixture.page)) fixture = fixture.page
      if (isObj(fixture) && isObj(fixture.page) && !hasOwn(fixture, 'schema')) fixture = fixture.page
      return fixture
    }
    function offlineRequest(method, path, requestOpts) {
      const o = requestOpts || {}
      if (path === '/action') {
        const payload = o.body || {}
        const receipt = {
          ok: true, requestId: payload.requestId, extensionId: payload.extensionId, pageId: payload.pageId,
          status: 'completed', revision: revision === null ? 0 : revision, result: { simulated: true, method: payload.method },
        }
        lastSimulatedReceipt = receipt
        return Promise.resolve({ ok: true, status: 200, body: receipt })
      }
      if (path === '/status') {
        if (lastSimulatedReceipt) return Promise.resolve({ ok: true, status: 200, body: Object.assign({ found: true }, lastSimulatedReceipt) })
        return Promise.resolve({ ok: true, status: 200, body: { ok: true, found: false, status: 'unknown' } })
      }
      if (path === '/resource') return Promise.resolve({ ok: false, status: 404, body: { ok: false, code: 'not-found' } })
      return Promise.resolve({ ok: false, status: 404, body: { ok: false, code: 'unsupported' } })
    }
    let lastSimulatedReceipt = null
    function transportRequest(method, path, requestOpts) {
      if (preview) {
        if (opts.transport && typeof opts.transport.request === 'function') {
          return callTransport(opts.transport, method, path, Object.assign({}, requestOpts, { signals: [sessionAbort.signal] }))
        }
        return callTransport({ request: offlineRequest }, method, path, Object.assign({}, requestOpts, { signals: [sessionAbort.signal] }))
      }
      return callTransport(transport, method, path, Object.assign({}, requestOpts, { signals: [sessionAbort.signal] }))
    }

    // --- DOM 骨架：工具栏与状态区在页面树之外，重绘页面不会打断读屏/输入状态区 ---
    const rootEl = h('div', 're-root')
    rootEl.setAttribute('data-re-mode', mode)
    if (extensionIdForDom()) rootEl.setAttribute('data-re-extension', extensionIdForDom())
    const noticeEl = h('div', 're-notice re-preview-notice')
    noticeEl.hidden = mode !== 'preview'
    if (mode === 'preview') {
      noticeEl.setAttribute('role', 'note')
      noticeEl.textContent = T('离线预览 · 未连接主机：按钮只会生成模拟回执，不会向主机发送任何请求。', 'Offline preview · Not connected to a host: buttons only produce simulated receipts and send nothing.')
    }
    const bannerEl = h('div', 're-banner')
    bannerEl.hidden = true
    const toolbar = h('header', 're-toolbar')
    const titleWrap = h('div', 're-title-wrap')
    const titleEl = h('h2', 're-title', cleanString(extensionName || T('自定义扩展', 'Custom extension'), 120))
    const metaEl = h('div', 're-meta')
    titleWrap.append(titleEl, metaEl)
    const toolbarActions = h('div', 're-toolbar-actions')
    const refreshButton = h('button', 're-button re-button-secondary re-refresh', T('刷新', 'Refresh'))
    refreshButton.type = 'button'
    refreshButton.addEventListener('click', () => {
      if (monitor) void sampleMonitor()
      else if (!closed) void refreshSnapshot({ reason: 'manual' })
    })
    toolbarActions.append(refreshButton)
    toolbar.append(titleWrap, toolbarActions)
    const statusEl = h('div', 're-action-status')
    statusEl.hidden = true
    statusEl.setAttribute('role', 'status')
    statusEl.setAttribute('aria-live', 'polite')
    const bodyEl = h('div', 're-body')
    const nav = h('nav','re-pages')
    nav.setAttribute('aria-label',T('包内页面','Package pages'))
    const skinButton = h('button','re-companion')
    skinButton.type = 'button'
    nav.hidden = skinButton.hidden = true
    skinButton.addEventListener('click',previewCompanion)
    rootEl.append(noticeEl, bannerEl, toolbar, nav, skinButton, statusEl, bodyEl)
    applyTheme(rootEl, isObj(opts.theme) ? opts.theme : null)
    target.replaceChildren(rootEl)

    function extensionIdForDom() { return page ? page.extensionId : fallbackExtensionId }
    function connected() {
      if (preview) return true
      if (!config) return true
      try { return typeof config.valid === 'function' ? !!config.valid() : true } catch (_) { return false }
    }
    function sameConnection() {
      if (preview || !config || !isObj(config.connection)) return true
      if (sessionConnection.server !== undefined && config.connection.server !== sessionConnection.server) return false
      return connected()
    }
    const sessionConnection = { server: config && isObj(config.connection) ? config.connection.server : undefined }
    function isCurrent() {
      if (closed) return false
      if (preview) return true
      return sameConnection()
    }
    function visibleNow() {
      if (preview) return false
      try { return !(document.hidden === true || document.visibilityState === 'hidden') } catch (_) { return true }
    }
    function requestId() { return requestIdFactory ? String(requestIdFactory()) : nextRequestId() }

    // --- 状态与提示 ---
    function setStatus(next) {
      statusState = next || null
      renderStatus()
    }
    function renderStatus() {
      statusEl.replaceChildren()
      if (!statusState) { statusEl.hidden = true; statusEl.className = 're-action-status'; return }
      statusEl.hidden = false
      statusEl.className = 're-action-status re-tone-' + (SAFE_TONES.has(statusState.tone) ? statusState.tone : 'info')
      const textWrap = h('div', 're-status-main')
      if (statusState.title) textWrap.append(h('strong', 're-status-title', cleanString(statusState.title, 120)))
      if (statusState.text) textWrap.append(h('span', 're-status-text', cleanString(statusState.text, 1200)))
      statusEl.append(textWrap)
      if (Array.isArray(statusState.actions) && statusState.actions.length) {
        const buttons = h('div', 're-status-actions')
        for (const action of statusState.actions.slice(0, 4)) {
          const button = h('button', 're-button re-button-secondary re-status-button', cleanString(action.label, 60))
          button.type = 'button'
          if (action.disabled) button.disabled = true
          button.addEventListener('click', () => { if (!closed && !button.disabled) action.onClick() })
          buttons.append(button)
        }
        statusEl.append(buttons)
      }
      if (statusState.busy) { const spinner = h('span', 're-spinner re-status-spinner'); spinner.setAttribute('aria-hidden', 'true'); statusEl.append(spinner) }
    }
    function setBanner(next) {
      bannerState = next || null
      renderBanner()
    }
    function renderBanner() {
      bannerEl.replaceChildren()
      if (!bannerState) { bannerEl.hidden = true; bannerEl.className = 're-banner'; return }
      bannerEl.hidden = false
      bannerEl.className = 're-banner re-tone-' + (SAFE_TONES.has(bannerState.tone) ? bannerState.tone : 'info')
      bannerEl.append(h('div', 're-banner-text', cleanString(bannerState.text, 600)))
      if (bannerState.retry) {
        const retry = h('button', 're-button re-button-secondary re-banner-retry', T('重试连接', 'Retry'))
        retry.type = 'button'
        retry.addEventListener('click', () => { if (!closed) void refreshSnapshot({ reason: 'retry' }) })
        bannerEl.append(retry)
      }
      if (mode === 'preview') {
        // 预览提示始终在最上方可见，不因会话状态被覆盖。
        noticeEl.hidden = false
      }
    }
    function updateToolbar() {
      const title = page && isObj(page.meta) && typeof page.meta.title === 'string' && page.meta.title ? page.meta.title : (extensionName || (preview ? T('离线预览', 'Offline preview') : T('自定义扩展', 'Custom extension')))
      titleEl.textContent = cleanString(routes.length > 1 && extensionName ? extensionName : title, 120)
      refreshButton.disabled = mode === 'live' && (!connected() || !!monitor && (offline || isActionBlocked('refresh')))
      if (monitor) {
        if (metaEl.firstChild !== monitor.state) metaEl.replaceChildren(monitor.state)
        return
      }
      metaEl.replaceChildren()
      if (sourceLabel) metaEl.append(h('span', 're-meta-chip', T('来源：', 'Source: ') + sourceLabel))
      if (mode === 'preview') metaEl.append(h('span', 're-meta-chip re-meta-preview', T('未连接主机', 'Not connected')))
      else if (page) metaEl.append(h('span', 're-meta-chip', T('修订 ', 'Revision ') + String(revision)))
      if (extensionMeta.version) {
        // The installation suffix belongs to the device grant, not the author's version.
        const version = cleanString(extensionMeta.version, 64)
        const chip = h('span','re-meta-chip','v' + (packaged ? version.replace(/\.[a-f0-9]{24}$/,'') : version))
        chip.title = version
        metaEl.append(chip)
      }
    }

    function pageContext() {
      const ctx = { remote:routeRemote(), local, device: deviceInfo() }
      return ctx
    }
    function routeRemote() {
      if (!routeIndex) return remote
      const values = {...routes[routeIndex].state.remote}
      for (const key of liveKeys) if (hasOwn(remote,key)) values[key] = remote[key]
      return values
    }
    function deviceInfo() {
      let themeName = 'default'
      try { themeName = document.documentElement && typeof document.documentElement.getAttribute === 'function' ? document.documentElement.getAttribute('data-theme') || 'default' : 'default' } catch (_) { /* ignore */ }
      let width = 0
      try { width = typeof root.innerWidth === 'number' ? root.innerWidth : (typeof innerWidth === 'number' ? innerWidth : 0) } catch (_) { /* ignore */ }
      return { platform: 'web', theme: themeName, width, capabilities: CAPABILITIES }
    }

    // --- 构建页面树 ---
    function buildTree(enter) {
      buildGen += 1
      actionButtons = new Map()
      neededResources = new Set()
      const env = {
        enter, graphics: 0, marks: 0,
        beginComposition(control) { composingField = control },
        endComposition(control) {
          if (closed || composingField !== control) return false
          composingField = null
          return true
        },
        flushComposition() { if (pendingRebuild && !closed) rebuild({ preserveFocus: true }) },
        components, actions, nodes: 0, expansions: 0, focusSeq: 0, fieldSeq: 0, stack: [], truncated: false,
        focus(el) { env.focusSeq += 1; el.setAttribute('data-re-focus', 'f' + env.focusSeq); return el },
        isClosed() { return closed },
        registerButton(name, btn) {
          if (!actionButtons.has(name)) actionButtons.set(name, [])
          actionButtons.get(name).push(btn)
          if (isActionBlocked(name)) btn.disabled = true
        },
        runAction(name, ctx) { if (closed) return; if (isActionBlocked(name)) return; void runAction(name, ctx) },
        unknownAction(name) {
          if (closed) return
          setStatus({ tone: 'error', title: T('操作不可用', 'Action unavailable'), text: T('未在页面声明中登记的操作，已忽略：', 'Action is not declared by this page; ignored: ') + cleanString(name || '?', 80) })
        },
        runHandler(handler, ctx) {
          if (closed) return
          const name = handlerActionName(handler)
          if (!name || !hasOwn(actions, name)) {
            if (handler !== undefined && handler !== null) setStatus({ tone: 'error', title: T('操作不可用', 'Action unavailable'), text: T('未在页面声明中登记的操作，已忽略：', 'Action is not declared by this page; ignored: ') + cleanString(name || '?', 80) })
            return
          }
          if (isActionBlocked(name)) return
          void runAction(name, ctx)
        },
        loadResource(resourceId, finish, wrap) { loadResource(resourceId, finish, wrap) },
        fieldChanged(path, value, handler, ctx) {
          if (closed) return
          if (!path) return
          const result = setLocalPath(local, path, value)
          if (result.ok && result.changed) rebuild({ preserveFocus: true })
          if (handler !== undefined && handler !== null) env.runHandler(handler, ctx || pageContext())
        },
        setLocalOnly(path, value) {
          if (closed || !path) return
          setLocalPath(local, path, value)
          if (composingField) pendingRebuild = true
        },
        rebuild() { if (!closed) rebuild({ preserveFocus: true }) },
      }
      const ctx = pageContext()
      let tree
      if (Array.isArray(page.body)) {
        const wrap = h('div', 're-fragment')
        appendNodes(wrap, page.body, 0, ctx, env)
        tree = wrap
      } else {
        tree = buildNode(page.body, 0, ctx, env) || placeholderElement(T('页面没有可显示的内容', 'Nothing to display'), 'empty')
      }
      if (env.truncated) tree.append(h('p', 're-note re-limit-note', T('部分内容超出显示限制，已截断。', 'Some content exceeded display limits and was truncated.')))
      return tree
    }
    function captureFocus() {
      try {
        const active = document.activeElement
        if (!active || active === document.body || (typeof rootEl.contains === 'function' && !rootEl.contains(active))) return null
        const key = typeof active.getAttribute === 'function' ? active.getAttribute('data-re-focus') : null
        if (!key) return null
        let selection = null
        try {
          if (typeof active.selectionStart === 'number') selection = { start: active.selectionStart, end: active.selectionEnd, direction: active.selectionDirection }
        } catch (_) { selection = null }
        return { key, selection }
      } catch (_) { return null }
    }
    function restoreFocus(saved) {
      if (!saved || !saved.key || /[^A-Za-z0-9_-]/.test(saved.key)) return
      try {
        const next = typeof bodyEl.querySelector === 'function' ? bodyEl.querySelector('[data-re-focus="' + saved.key + '"]') : null
        if (!next || typeof next.focus !== 'function') return
        next.focus({ preventScroll: true })
        if (saved.selection && typeof next.setSelectionRange === 'function') {
          try { next.setSelectionRange(saved.selection.start, saved.selection.end, saved.selection.direction || 'none') } catch (_) { /* ignore */ }
        }
      } catch (_) { /* ignore */ }
    }
    function stopMonitor() {
      clearTimeout(catchupTimer)
      if (monitor) {
        monitor.enable(false)
        monitor = null
        toolbar.classList.remove('re-monitor-toolbar')
        toolbarActions.replaceChildren(refreshButton)
        updateToolbar()
      }
    }
    function monitorActive() {
      return !!monitor && isCurrent() && visibleNow() && !offline && phase === 'ready'
    }
    async function sampleMonitor() {
      if (!monitorActive()) { monitor?.enable(false); return }
      if (refreshTask || isActionBlocked('refresh')) return
      const active = monitor
      await runAction('refresh', pageContext())
      if (active !== monitor || !monitorActive()) return
      if (isActionBlocked('refresh') || statusState?.tone === 'error') {
        monitor.enable(false)
        return
      }
      // An older gateway may deliver receipts without the events channel.
      const expected = lastReceipt?.revision
      if (Number.isInteger(expected) && expected > revision) {
        clearTimeout(catchupTimer)
        catchupTimer = setTimeout(() => {
          if (active === monitor && monitorActive() && expected > revision) void refreshSnapshot({reason:'monitor'})
        }, 850)
      }
    }
    // 同一页面替换 DOM 时按容器种类和顺序保留视口，避免新实例复用旧输入或滚动位置。
    function viewGroups() {
      const groups = [[rootEl, bodyEl]]
      if (typeof bodyEl.querySelectorAll === 'function') {
        for (const selector of ['.re-chart-data', '.re-scroll', '.re-table-wrap', '.re-textarea']) {
          groups.push(Array.from(bodyEl.querySelectorAll(selector)))
        }
      }
      return groups
    }
    function rebuild(options) {
      if (closed) return
      const preserveFocus = !options || options.preserveFocus !== false
      if (preserveFocus && composingField && bodyEl.contains(composingField)) {
        pendingRebuild = true
        return
      }
      composingField = null
      pendingRebuild = false
      if (builtinMonitor && page?.extensionId === fallbackExtensionId &&
          actions.refresh?.type === 'call' && actions.refresh.method === 'sample' &&
          [remote.cpu, remote.memory].every(n => Number.isFinite(n) && n >= 0 && n <= 100)) {
        if (!monitor) {
          monitor = createPerformanceView(sampleMonitor)
          toolbar.classList.add('re-monitor-toolbar')
          toolbarActions.replaceChildren(monitor.toggle, refreshButton)
          updateToolbar()
          bodyEl.replaceChildren(monitor.root)
        }
        monitor.draw(page.pageId, revision, remote)
        return
      }
      stopMonitor()
      const saved = preserveFocus ? captureFocus() : null
      const previous = preserveFocus ? viewGroups().map(group => group.map(el => ({
        open: el.open, scrollTop: el.scrollTop, scrollLeft: el.scrollLeft,
      }))) : null
      const tree = buildTree(!!options?.enter)
      bodyEl.replaceChildren(tree)
      syncActionButtons()
      restoreFocus(saved)
      if (previous) {
        viewGroups().forEach((group, g) => group.forEach((el, i) => {
          const old = previous[g][i]
          if (!old) return
          if (old.open) el.open = true
          if (old.scrollTop) el.scrollTop = old.scrollTop
          if (old.scrollLeft) el.scrollLeft = old.scrollLeft
        }))
      }
    }

    // --- 动作状态与按钮同步 ---
    function isActionBlocked(name) {
      const state = actionStates.get(name)
      return !!state && (state.status === 'pending' || state.status === 'processing' || state.status === 'unknown' || state.status === 'querying')
    }
    function syncActionButtons() {
      if (monitor) updateToolbar()
      for (const pair of actionButtons) {
        const name = pair[0]; const buttons = pair[1]; const blocked = isActionBlocked(name)
        for (const button of buttons) {
          if (button.classList && button.classList.contains('is-static-disabled')) continue
          button.disabled = blocked
          if (blocked) button.setAttribute('aria-busy', 'true')
          else button.removeAttribute('aria-busy')
        }
      }
    }

    // --- 页面/快照 ---
    function safeMeta(raw) {
      const meta = { id: '', title: '', entry: '' }
      if (!isObj(raw)) return meta
      for (const key of ['id', 'title', 'entry']) { const value = get(raw, key); if (typeof value === 'string') meta[key] = cleanString(value, key === 'title' ? 160 : 120) }
      return meta
    }
    function resetResources(abortPending) {
      for (const rec of resources.values()) {
        if (abortPending && rec.controller) { try { rec.controller.abort() } catch (_) { /* ignore */ } }
        if (rec.url) { try { if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(rec.url) } catch (_) { /* ignore */ } }
      }
      resources.clear()
      neededResources = new Set()
    }
    function clearRoutes() {
      routes = []; routeIndex = 0; liveKeys = []; companion = null
      drafts.clear()
      nav.replaceChildren()
      nav.hidden = skinButton.hidden = true
      toolbar.classList.remove('re-pages-toolbar')
    }
    async function previewCompanion() {
      if (!isCurrent() || !page || !companion || skinButton.disabled || preview) return
      const {extensionId,pageId} = page
      skinButton.disabled = true
      try {
        const response = await transportRequest('POST','/render',{
          body:{extensionId,pageId,companion:true},timeoutMs:renderTimeout
        })
        if (!isCurrent() || page?.pageId !== pageId) return
        const skin = response.body?.skin
        if (!response.ok || !response.body?.ok || !skin || !companion ||
            ['id','revision','version','name'].some(key=>skin[key] !== companion[key])) throw new Error('skin')
        config.previewSkin(skin)
      } catch {
        if (isCurrent() && page?.pageId === pageId)
          setBanner({tone:'warning',text:T('配套皮肤读取失败，请刷新并检查页面授权。','Could not load the skin. Refresh and check device access.'),retry:true})
      } finally { skinButton.disabled = false }
    }
    function chooseRoute(index) {
      if (!page || !isCurrent() || !routes[index] || index === routeIndex) return
      drafts.set(routeIndex,local)
      routeIndex = index
      setStatus(null)
      activateRoute(false)
      bodyEl.scrollTop = 0
      const selected = nav.children[index]
      selected?.focus?.({preventScroll:true})
      selected?.scrollIntoView?.({block:'nearest',inline:'nearest'})
    }
    function activateRoute(preserveFocus) {
      const route = routes[routeIndex]
      local = drafts.get(routeIndex) || (isObj(route.state?.local) && cloneJson(route.state.local)) || {}
      if (routes.length > 1) local.page = route.meta.id
      components = buildComponents(get(route,'components'))
      actions = buildActions(get(route,'actions'))
      page.meta = safeMeta(route.meta)
      page.theme = route.theme
      page.body = route.body
      for (let i=0;i<nav.children.length;i++) nav.children[i].setAttribute('aria-pressed',String(i === routeIndex))
      applyTheme(rootEl,isObj(page.theme) ? page.theme : opts.theme)
      updateToolbar()
      rebuild({preserveFocus,enter:!preserveFocus})
      sweepResources()
    }
    function adoptSnapshot(rawPage, preserveLocal) {
      const nextPageId = rawPage.pageId
      const samePage = !!page && page.extensionId === rawPage.extensionId && page.pageId === nextPageId
      const keep = !!preserveLocal && samePage
      if (!keep) clearRoutes()
      else drafts.set(routeIndex,local)
      if (!samePage) resetResources(true)
      remote = cloneJson(isObj(rawPage.state) && isObj(rawPage.state.remote) ? rawPage.state.remote : {}) || {}
      const info = rawPage.extensionId.startsWith('dshui:') && rawPage.meta?.dshui
      routes = [rawPage,...(Array.isArray(info?.pages) ? info.pages.slice(0,7).filter(p=>isObj(p?.meta) && isObj(p?.state)) : [])]
      liveKeys = Array.isArray(info?.keys) ? info.keys.filter(k=>['cpu','memory','uptime','feed','connected'].includes(k)) : []
      if (!routes[routeIndex]) routeIndex = 0
      for (const [index,draft] of drafts) {
        const initial = routes[index]?.state?.local
        const defaults = (isObj(initial) && cloneJson(initial)) || {}
        for (const key of Object.keys(defaults)) if (!hasOwn(draft,key) && setLocalOnlyKey(key)) draft[key] = defaults[key]
      }
      nav.hidden = routes.length < 2
      if (!nav.hidden) toolbar.classList.add('re-pages-toolbar')
      if (!nav.hidden && (!keep || nav.children.length !== routes.length)) {
        nav.replaceChildren(...routes.map((route,index) => {
          const tab = h('button','re-page-tab',safeMeta(route.meta).title)
          tab.type = 'button'
          tab.addEventListener('click',()=>chooseRoute(index))
          return tab
        }))
      }
      companion = packaged && isObj(info?.skin) ? info.skin : null
      skinButton.hidden = !companion || typeof config?.previewSkin !== 'function'
      if (!skinButton.hidden) syncCompanion()
      revision = rawPage.revision
      page = {
        schema: SCHEMA, version: rawPage.version, extensionId: rawPage.extensionId, pageId: nextPageId, revision,
      }
      // 同一页面实例的待确认动作保留（回执/查询可能稍后到达）；新实例不再接受旧实例的回执。
      if (!samePage) { actionStates = new Map(); syncActionButtons() }
      activateRoute(keep)
    }
    function syncCompanion() {
      if (skinButton.hidden || !companion) return
      const active = root.DSHTheme?.currentSkin?.()
      const selected = active && active.id === companion.id && active.revision === companion.revision
      skinButton.textContent = (selected ? T('查看配套皮肤 · ','View skin · ') : T('预览配套皮肤 · ','Preview skin · ')) + cleanString(companion.name,40)
    }
    function buildComponents(raw) {
      const map = new Map()
      if (!isObj(raw)) return map
      let count = 0
      for (const name of Object.keys(raw)) {
        if (++count > LIMITS.components) break
        if (typeof name !== 'string' || !SAFE_NAME.test(name) || RESERVED.has(name) || UNSAFE_KEYS.has(name)) continue
        const definition = raw[name]
        if (!isObj(definition) || !hasOwn(definition, 'body')) continue
        map.set(name, definition)
      }
      return map
    }
    function buildActions(raw) {
      const map = Object.create(null)
      if (!isObj(raw)) return map
      let count = 0
      for (const name of Object.keys(raw)) {
        if (++count > LIMITS.actions) break
        if (typeof name !== 'string' || !SAFE_NAME.test(name) || UNSAFE_KEYS.has(name)) continue
        const definition = raw[name]
        if (!isObj(definition)) continue
        const type = get(definition, 'type')
        if (type === 'set') {
          const target = get(definition, 'target')
          if (typeof target !== 'string') continue
          map[name] = { type: 'set', target, hasValue: hasOwn(definition, 'value'), value: cloneJson(definition.value) }
        } else if (type === 'call') {
          const method = get(definition, 'method')
          if (typeof method !== 'string' || !method || method.length > 80) continue
          const rawParams = get(definition, 'params')
          map[name] = { type: 'call', method, params: cloneJson(rawParams === undefined || rawParams === null ? {} : rawParams) }
        } else if (type === 'refresh') {
          map[name] = { type: 'refresh' }
        } else {
          map[name] = { type: typeof type === 'string' ? type.slice(0, 32) : 'unknown' }
        }
      }
      return map
    }

    // --- 资源图片：fetch blob → object URL，缓存/失败回退/离开时 revoke ---
    function sweepResources() {
      for (const pair of Array.from(resources)) {
        const id = pair[0]; const rec = pair[1]
        if (neededResources.has(id)) continue
        if (rec.controller) { try { rec.controller.abort() } catch (_) { /* ignore */ } }
        if (rec.url) { try { if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(rec.url) } catch (_) { /* ignore */ } }
        resources.delete(id)
      }
    }
    function showResourceImage(finish, url) { finish(true, url) }
    function loadResource(resourceId, finish, wrap) {
      const id = resourceId
      neededResources.add(id)
      let record = resources.get(id)
      if (!record) {
        record = { status: 'loading', url: null, waiters: [], controller: null }
        resources.set(id, record)
        void fetchResource(id, record)
      }
      if (record.status === 'ready' && record.url) finish(true, record.url)
      else if (record.status === 'error') finish(false, null)
      else record.waiters.push(finish)
      return wrap
    }
    async function fetchResource(id, record) {
      if (preview && !(opts.transport && typeof opts.transport.request === 'function')) { record.status = 'error'; for (const waiter of record.waiters) waiter(false, null); record.waiters = []; return }
      let response
      try {
        response = await transportRequest('GET', '/resource', { query: { extensionId: page.extensionId, pageId: page.pageId, resourceId: id }, raw: true, timeoutMs: resourceTimeout })
      } catch (_) {
        if (closed || resources.get(id) !== record) return
        record.status = 'error'; for (const waiter of record.waiters) waiter(false, null); record.waiters = []
        return
      }
      if (closed || resources.get(id) !== record || !page) return
      const blob = response && response.ok ? response.body : null
      let url = null
      try {
        if (blob && typeof blob === 'object' && !(typeof blob.size === 'number' && blob.size > LIMITS.resourceBytes) && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') url = URL.createObjectURL(blob)
      } catch (_) { url = null }
      if (!url) {
        record.status = 'error'; for (const waiter of record.waiters) waiter(false, null); record.waiters = []
        return
      }
      if (closed || resources.get(id) !== record) {
        try { URL.revokeObjectURL(url) } catch (_) { /* ignore */ }
        return
      }
      record.status = 'ready'; record.url = url
      for (const waiter of record.waiters) waiter(true, url)
      record.waiters = []
    }

    // --- 状态查询 ---
    function describeHostError(status, body, fallback) {
      const code = isObj(body) && typeof body.code === 'string' ? body.code : ''
      const message = isObj(body) && typeof body.message === 'string' ? cleanString(body.message, 300) : ''
      return { code, message, status, text: message || fallback || code || '' }
    }
    function errorToneForAction(status, body) {
      const code = isObj(body) && typeof body.code === 'string' ? body.code.toLowerCase() : ''
      if (status === 403 || /read-?only|readonly|forbidden|permission|denied|revoked/.test(code)) return 'rejected'
      if (status === 409 || /conflict|stale|expired|revision/.test(code)) return 'conflict'
      return 'rejected'
    }
    function setUnknown(name, record, reason) {
      const state = { status: 'unknown', record, reason: reason || T('无法确认操作结果', 'Outcome unknown') }
      actionStates.set(name, state)
      syncActionButtons()
      setStatus({
        tone: 'warning', title: T('结果待确认', 'Outcome pending confirmation'),
        text: reason ? reason + '。' + T('无法确认主机是否已执行该操作，请勿重复提交；可查询结果。', ' The host may or may not have executed it; do not resubmit. You can check the result.')
          : T('无法确认主机是否已执行该操作，请勿重复提交；可查询结果。', 'Could not confirm whether the host executed this action; do not resubmit. You can check the result.'),
        actions: [{ label: T('查询结果', 'Check result'), onClick: () => { void queryActionStatus(name) } }],
      })
    }
    function setBlocked(name, status, record, statusInfo) {
      actionStates.set(name, { status, record, querying: false })
      syncActionButtons()
      setStatus(statusInfo)
    }
    function receiptText(result) {
      if (typeof result === 'string' || typeof result === 'number') return cleanString(String(result), 200)
      if (isObj(result)) {
        for (const key of ['message', 'text', 'summary']) { const value = get(result, key); if (typeof value === 'string' && value) return cleanString(value, 200) }
      }
      return ''
    }
    function handleReceipt(name, record, status, receipt) {
      if (closed) return
      if (!isCurrent()) return
      const currentState = actionStates.get(name)
      if (currentState && currentState.record && currentState.record.requestId !== record.requestId) return
      if (!page || page.pageId !== record.pageId || page.extensionId !== record.extensionId) {
        if (currentState && currentState.record === record) { actionStates.delete(name); syncActionButtons() }
        return
      }
      const extra = receiptText(get(receipt, 'result'))
      lastReceipt = {
        requestId: record.requestId, status, revision: get(receipt, 'revision'),
        error: isObj(get(receipt, 'error')) ? { code: cleanString(get(get(receipt, 'error'), 'code') || '', 60), message: cleanString(get(get(receipt, 'error'), 'message') || '', 300) } : null,
        result: get(receipt, 'result') === undefined ? undefined : cloneJson(get(receipt, 'result')),
      }
      if (status === 'completed') {
        actionStates.delete(name)
        syncActionButtons()
        if (monitor && name === 'refresh') {
          setStatus(null)
          monitor.enable(monitorActive())
        } else setStatus({ tone: 'success', title: T('操作已完成', 'Done'), text: extra || T('主机已处理该操作。', 'The host completed the action.') })
      } else if (status === 'processing') {
        setBlocked(name, 'processing', record, {
          tone: 'info', title: T('主机处理中', 'Processing'), text: extra || T('主机已受理，尚未给出最终结果；可稍后查询结果。', 'The host accepted the request but has not finished; you can check again shortly.'),
          actions: [{ label: T('查询结果', 'Check result'), onClick: () => { void queryActionStatus(name) } }],
        })
      } else if (status === 'rejected') {
        actionStates.delete(name)
        syncActionButtons()
        const error = isObj(get(receipt, 'error')) ? get(receipt, 'error') : {}
        const code = typeof get(error, 'code') === 'string' ? get(error, 'code').toLowerCase() : ''
        const message = typeof get(error, 'message') === 'string' ? cleanString(get(error, 'message'), 300) : ''
        const detail = /read-?only|readonly/.test(code) ? T('当前设备为只读，主机拒绝了写入操作。', 'This device is read-only; the host rejected the write action.') : T('主机拒绝了该操作。', 'The host rejected the action.')
        setStatus({ tone: 'error', title: T('操作被拒绝', 'Rejected'), text: detail + (message ? ' ' + message : '') })
      } else if (status === 'failed') {
        actionStates.delete(name)
        syncActionButtons()
        const error = isObj(get(receipt, 'error')) ? get(receipt, 'error') : {}
        const message = typeof get(error, 'message') === 'string' ? cleanString(get(error, 'message'), 300) : ''
        setStatus({ tone: 'error', title: T('操作失败', 'Failed'), text: extra || message || T('主机执行该操作失败。', 'The host failed to execute the action.') })
      } else {
        setUnknown(name, record, T('主机未返回明确结果', 'The host did not return a definite result'))
      }
    }
    function handleActionResult(name, record, response) {
      if (closed || !isCurrent()) return
      if (!page || page.pageId !== record.pageId || page.extensionId !== record.extensionId) {
        const currentState = actionStates.get(name)
        if (currentState && currentState.record === record) { actionStates.delete(name); syncActionButtons() }
        return
      }
      const status = response && typeof response.status === 'number' ? response.status : 0
      const body = response ? response.body : null
      if (response && response.ok === true && isObj(body) && body.ok === true &&
          body.requestId === record.requestId && body.extensionId === record.extensionId && body.pageId === record.pageId) {
        handleReceipt(name, record, body.status, body)
        return
      }
      if (body && body.code === 'receipt-expired') {
        setUnknown(name, record, T('回执已过期，请核对主机状态', 'Receipt expired. Check the host state'))
        return
      }
      // 2xx 但回执结构不符：无法判断是否执行，进入待确认。
      if (response && response.ok === true) { setUnknown(name, record, T('主机回执不完整', 'The host receipt is incomplete')); return }
      // 5xx 或没有状态码：可能已执行，按未知处理。
      if (!status || status >= 500 || status === 408 || status === 429) { setUnknown(name, record, T('主机响应异常', 'The host response was abnormal')); return }
      const info = describeHostError(status, body)
      actionStates.delete(name)
      syncActionButtons()
      const code = info.code.toLowerCase()
      if (status === 409 || /conflict|revision|stale/.test(code)) {
        setStatus({ tone: 'error', title: T('页面已过期', 'Page is stale'), text: T('操作未执行：页面修订已变化，正在获取最新数据。', 'The action was not executed because the page revision changed; refreshing the latest data.') + (info.message ? ' ' + info.message : '') })
        void refreshSnapshot({ reason: 'conflict' })
        return
      }
      if (/read-?only|readonly/.test(code)) {
        setStatus({ tone: 'error', title: T('只读设备', 'Read-only device'), text: T('当前设备为只读，主机拒绝了写入操作。', 'This device is read-only; the host rejected the write action.') + (info.message ? ' ' + info.message : '') })
      } else if (status === 401 || status === 403) {
        setStatus({ tone: 'error', title: T('操作被拒绝', 'Rejected'), text: T('主机拒绝了该操作：未授权或权限不足。', 'The host rejected the action: unauthorized or insufficient permission.') + (info.message ? ' ' + info.message : '') })
      } else if (status === 404 || status === 410) {
        setStatus({ tone: 'error', title: T('操作不可用', 'Unavailable'), text: T('操作未执行：当前页面或方法在主机上已不可用。', 'The action was not executed: the page or method is unavailable on the host.') + (info.message ? ' ' + info.message : '') })
      } else {
        setStatus({ tone: 'error', title: T('操作被拒绝', 'Rejected'), text: T('主机拒绝了该操作。', 'The host rejected the action.') + (info.message ? ' ' + info.message : '') })
      }
    }

    async function runAction(name, ctx) {
      if (closed) return
      const definition = actions[name]
      if (!definition) {
        setStatus({ tone: 'error', title: T('操作不可用', 'Action unavailable'), text: T('未在页面声明中登记的操作，已忽略：', 'Action is not declared by this page; ignored: ') + cleanString(name, 80) })
        return
      }
      const type = get(definition, 'type')
      if (type === 'set') {
        const target = get(definition, 'target')
        if (!parseLocalTarget(target)) {
          setStatus({ tone: 'error', title: T('操作被拒绝', 'Rejected'), text: T('该操作只能修改页面本地状态，已忽略。', 'This action may only change page-local state; ignored.') })
          return
        }
        if (!get(definition, 'hasValue')) {
          setStatus({ tone: 'error', title: T('操作无效', 'Invalid action'), text: T('缺少要设置的本地值。', 'Missing value for local state.') })
          return
        }
        let next
        if (isBind(get(definition, 'value'))) {
          const resolved = resolveDeep(get(definition, 'value'), ctx || pageContext(), { missing: false })
          if (resolved === undefined) { setStatus({ tone: 'error', title: T('操作无效', 'Invalid action'), text: T('绑定值当前不可用，未修改本地状态。', 'The bound value is unavailable; local state was not changed.') }); return }
          next = resolved
        } else next = cloneJson(get(definition, 'value'))
        if (next === undefined) next = null
        if (target === 'local.page' && routes.length > 1) {
          chooseRoute(routes.findIndex(route=>route.meta.id === next))
          return
        }
        const result = setLocalPath(local, target, next)
        if (!result.ok) { setStatus({ tone: 'error', title: T('操作被拒绝', 'Rejected'), text: T('该操作只能修改页面本地状态，已忽略。', 'This action may only change page-local state; ignored.') }); return }
        if (result.changed) rebuild({ preserveFocus: true })
        return
      }
      if (type === 'refresh') {
        void refreshSnapshot({ reason: 'action' })
        return
      }
      if (type !== 'call') {
        setStatus({ tone: 'error', title: T('操作不可用', 'Action unavailable'), text: T('不支持的操作类型：', 'Unsupported action type: ') + cleanString(type, 60) })
        return
      }
      if (isActionBlocked(name)) return
      if (!isCurrent()) {
        setStatus({ tone: 'error', title: T('连接已断开', 'Disconnected'), text: T('当前连接不可用，未发送操作。', 'The connection is unavailable; the action was not sent.') })
        return
      }
      const method = get(definition, 'method')
      if (typeof method !== 'string' || !method) {
        setStatus({ tone: 'error', title: T('操作无效', 'Invalid action'), text: T('没有可调用的主机方法。', 'No host method to call.') })
        return
      }
      const rawParams = get(definition, 'params')
      const missingState = { missing: false }
      const params = resolveDeep(rawParams === undefined || rawParams === null ? {} : rawParams, ctx || pageContext(), missingState)
      if (missingState.missing || !isObj(params)) {
        setStatus({ tone: 'error', title: T('参数不可用', 'Parameters unavailable'), text: T('动作参数缺失或无效，未发送操作。', 'Action parameters are missing or invalid; nothing was sent.') })
        return
      }
      let serialized
      try { serialized = JSON.stringify(params) } catch (_) { serialized = null }
      if (serialized === null || serialized.length > LIMITS.actionParams) {
        setStatus({ tone: 'error', title: T('参数无效', 'Invalid parameters'), text: T('动作参数过大或无法序列化，未发送操作。', 'Action parameters are too large or unserializable; nothing was sent.') })
        return
      }
      const record = {
        requestId: requestId(), action: name, method, params,
        expectedRevision: revision, extensionId: page.extensionId, pageId: page.pageId,
        nonce: ++actionSeq,
      }
      const requestIdPattern = /^[A-Za-z0-9._:-]{1,128}$/
      if (!requestIdPattern.test(record.requestId)) record.requestId = nextRequestId()
      actionStates.set(name, { status: 'pending', record })
      syncActionButtons()
      if (!monitor) setStatus({ tone: 'info', title: T('正在执行', 'Working'), text: T('已向主机发送操作，正在等待回执…', 'Sent to the host; waiting for the receipt…'), busy: true })
      let response
      try {
        response = await transportRequest('POST', '/action', {
          body: { extensionId: record.extensionId, pageId: record.pageId, requestId: record.requestId, expectedRevision: record.expectedRevision, method: record.method, params: record.params },
          timeoutMs: actionTimeout,
        })
      } catch (error) {
        if (closed || !isCurrent()) return
        if (!page || page.pageId !== record.pageId || page.extensionId !== record.extensionId) {
          const currentState = actionStates.get(name)
          if (currentState && currentState.record === record) { actionStates.delete(name); syncActionButtons() }
          return
        }
        if (error && error.code === 'aborted') return
        if (error && error.code === 'timeout') { setUnknown(name, record, T('请求超时', 'Request timed out')); return }
        setUnknown(name, record, T('网络连接中断', 'Network connection interrupted'))
        return
      }
      if (closed || !isCurrent()) return
      handleActionResult(name, record, response)
    }

    async function queryActionStatus(name) {
      if (closed) return
      const state = actionStates.get(name)
      if (!state || !state.record || state.querying) return
      const record = state.record
      if (!isCurrent()) {
        setStatus({ tone: 'error', title: T('连接已断开', 'Disconnected'), text: T('当前连接不可用，无法查询结果。', 'The connection is unavailable; cannot check the result.'), actions: [{ label: T('查询结果', 'Check result'), onClick: () => { void queryActionStatus(name) } }] })
        return
      }
      state.querying = true
      syncActionButtons()
      const previous = (statusState && statusState.title) || T('结果待确认', 'Outcome pending confirmation')
      setStatus({
        tone: 'info', title: previous, busy: true,
        text: T('正在向主机查询该请求的结果…', 'Checking the result with the host…'),
      })
      let response
      try {
        response = await transportRequest('GET', '/status', { query: { extensionId: record.extensionId, pageId: record.pageId, requestId: record.requestId }, timeoutMs: statusTimeout })
      } catch (error) {
        if (closed) return
        state.querying = false
        syncActionButtons()
        if (!isCurrent()) {
          setStatus({ tone: 'error', title: T('连接已断开', 'Disconnected'), text: T('当前连接不可用，无法查询结果。', 'The connection is unavailable; cannot check the result.'), actions: [{ label: T('查询结果', 'Check result'), onClick: () => { void queryActionStatus(name) } }] })
          return
        }
        setStatus({
          tone: 'warning', title: T('结果待确认', 'Outcome pending confirmation'),
          text: T('暂时无法查询结果，请稍后重试；不会自动重发操作。', 'Could not check the result right now; try again later. The action will not be resent automatically.'),
          actions: [{ label: T('查询结果', 'Check result'), onClick: () => { void queryActionStatus(name) } }],
        })
        return
      }
      if (closed) return
      state.querying = false
      if (!isCurrent()) { syncActionButtons(); return }
      if (!response || response.ok !== true || !isObj(response.body) || response.body.ok !== true) {
        syncActionButtons()
        setStatus({
          tone: 'warning', title: T('结果待确认', 'Outcome pending confirmation'),
          text: T('主机暂时无法提供该请求的结果，请稍后重试；不会自动重发操作。', 'The host could not provide the result right now; try again later. The action will not be resent automatically.'),
          actions: [{ label: T('查询结果', 'Check result'), onClick: () => { void queryActionStatus(name) } }],
        })
        return
      }
      const body = response.body
      // 宿主 status 响应：{ok:true,found:false,status:'unknown'} 或 {ok:true,found:true,receipt}；也兼容扁平回执。
      const receipt = isObj(body.receipt) ? body.receipt : body
      const receiptStatus = get(receipt, 'status')
      if (body.found === false) {
        // No receipt can also mean pending, expired, or a restarted host.
        setUnknown(name, record, T('主机未找到该请求的回执', 'The host has no receipt for this request'))
        return
      }
      if (receipt.requestId !== undefined && receipt.requestId !== record.requestId) {
        syncActionButtons()
        setStatus({ tone: 'warning', title: T('结果待确认', 'Outcome pending confirmation'), text: T('主机返回的请求标识不匹配，请稍后重试查询。', 'The host returned a mismatched request id; try checking again later.'), actions: [{ label: T('查询结果', 'Check result'), onClick: () => { void queryActionStatus(name) } }] })
        return
      }
      if (receipt.extensionId !== undefined && receipt.extensionId !== record.extensionId || receipt.pageId !== undefined && receipt.pageId !== record.pageId) {
        syncActionButtons()
        setStatus({ tone: 'warning', title: T('结果待确认', 'Outcome pending confirmation'), text: T('主机返回的页面标识不匹配，请稍后重试查询。', 'The host returned mismatched page metadata; try checking again later.'), actions: [{ label: T('查询结果', 'Check result'), onClick: () => { void queryActionStatus(name) } }] })
        return
      }
      if (receiptStatus === 'completed' || receiptStatus === 'processing' || receiptStatus === 'rejected' || receiptStatus === 'failed') {
        handleReceipt(name, record, receiptStatus, receipt)
        return
      }
      // found:true 且 status 仍为 unknown：保持未知，提供再次查询。
      actionStates.set(name, { status: 'unknown', record, reason: state.reason })
      syncActionButtons()
      setStatus({ tone: 'warning', title: T('结果待确认', 'Outcome pending confirmation'), text: T('主机尚未给出确定结果，请稍后再次查询；不会自动重发操作。', 'The host has not reported a definite result yet; check again later. The action will not be resent automatically.'), actions: [{ label: T('查询结果', 'Check result'), onClick: () => { void queryActionStatus(name) } }] })
    }

    // --- 快照加载与恢复 ---
    function renderFatal(kind, title, text, retry) {
      stopMonitor()
      composingField = null
      pendingRebuild = false
      phase = kind === 'unsupported' ? 'unsupported' : 'error'
      const panel = h('div', 're-fatal re-fatal-' + kind)
      panel.setAttribute('role', 'alert')
      panel.append(h('strong', 're-fatal-title', cleanString(title, 160)), h('p', 're-fatal-text', cleanString(text, 600)))
      if (retry) {
        const button = h('button', 're-button re-button-secondary re-fatal-retry', T('重试', 'Retry'))
        button.type = 'button'
        button.addEventListener('click', () => { if (!closed) void refreshSnapshot({ reason: 'retry' }) })
        panel.append(button)
      }
      bodyEl.replaceChildren(panel)
      return panel
    }
    function isUnsupportedRender(status, body) {
      const code = isObj(body) && typeof body.code === 'string' ? body.code.toLowerCase() : ''
      if (status === 501) return true
      if (status === 404) return !/extension|page|revoked|disabled|uninstalled|removed|expired/.test(code)
      return isObj(body) && body.ok === false && unsupportedCode(code)
    }
    function isRevokedRender(status, body) {
      const code = isObj(body) && typeof body.code === 'string' ? body.code.toLowerCase() : ''
      if (status === 401 || status === 403) return true
      if (status === 404 || status === 410) return /page|extension|revoked|disabled|uninstalled|removed|expired|not-found/.test(code) || status === 410
      return /unauthorized|forbidden|revoked|permission|read-only|readonly|uninstalled|disabled/.test(code)
    }
    function clearPageForRevocation() {
      clearRoutes()
      stopMonitor()
      stopEvents()
      resetResources(true)
      page = null; remote = {}; local = {}; revision = null; components = new Map(); actions = Object.create(null)
      actionStates = new Map(); syncActionButtons()
      neededResources = new Set()
      updateToolbar()
    }
    async function refreshSnapshot(refreshOptions) {
      if (closed) return false
      const reason = refreshOptions && refreshOptions.reason ? refreshOptions.reason : 'manual'
      if (preview) {
        const fixture = previewFixture()
        const validation = validateUi(fixture)
        if (!validation.ok) { setBanner(null); renderFatal('error', T('离线预览数据无效', 'Invalid offline preview data'), validation.errors.join('；'), false); return false }
        const keepLocal = !!page
        adoptSnapshot(validation.page, keepLocal)
        phase = 'ready'
        setBanner(null)
        return true
      }
      if (!isCurrent()) {
        setBanner({ tone: 'warning', text: T('连接已断开，无法刷新页面。', 'Disconnected; the page cannot be refreshed.'), retry: false })
        updateToolbar()
        return false
      }
      if (refreshTask) return refreshTask
      const task = (async () => {
        const hadPage = !!page
        stopEvents()
        const controller = new AbortController()
        refreshController = controller
        if (!hadPage) {
          phase = 'loading'
          const loading = h('div', 're-loading')
          const spinner = h('span', 're-spinner'); spinner.setAttribute('aria-hidden', 'true')
          loading.append(spinner, h('span', 're-loading-text', T('正在连接主机并加载页面…', 'Connecting to the host and loading the page…')))
          bodyEl.replaceChildren(loading)
        }
        const extensionId = hadPage ? page.extensionId : fallbackExtensionId
        if (!extensionId) { phase = 'error'; renderFatal('error', T('缺少扩展标识', 'Missing extension id'), T('无法请求页面，请返回插件列表后重试。', 'Cannot request the page; return to the plugin list and try again.'), false); return false }
        const context = pageContextForRequest()
        const payload = { extensionId, entry, protocolVersion: PROTOCOL_VERSION, capabilities: CAPABILITIES.slice() }
        if (context) payload.context = context
        if (hadPage && page.pageId) payload.pageId = page.pageId
        let response
        try {
          response = await transportRequest('POST', '/render', { body: payload, timeoutMs: renderTimeout })
        } catch (error) {
          if (closed || refreshController !== controller) return false
          if (error && error.code === 'aborted') return false
          if (!isCurrent()) {
            setBanner({ tone: 'warning', text: T('连接已断开，请重新连接后刷新。', 'Disconnected; reconnect and refresh.'), retry: false })
            updateToolbar()
            return false
          }
          if (!hadPage || !page) {
            setBanner(null)
            renderFatal('error', T('无法连接主机', 'Cannot reach the host'), error && error.code === 'timeout' ? T('请求超时，页面未加载。请检查网络后重试。', 'The request timed out and the page was not loaded. Check the network and retry.') : T('无法连接主机，页面未加载。请检查网络后重试。', 'Cannot reach the host; the page was not loaded. Check the network and retry.'), true)
            phase = 'error'
            return false
          }
          setBanner({ tone: 'warning', text: T('刷新失败，当前显示可能已过期。', 'Refresh failed; the current view may be stale.'), retry: true })
          return false
        }
        if (closed || refreshController !== controller) return false
        if (!isCurrent()) {
          setBanner({ tone: 'warning', text: T('连接已断开，请重新连接后刷新。', 'Disconnected; reconnect and refresh.'), retry: false })
          updateToolbar()
          return false
        }
        const status = response.status
        const body = response.body
        if (response.ok === true && isObj(body) && body.ok === true) {
          const validation = validateUi(body)
          if (validation.ok && validation.page.extensionId !== extensionId) validation.ok = false
          if (!validation.ok) {
            if (!hadPage) { setBanner(null); renderFatal('error', T('主机返回的页面无效', 'The host returned an invalid page'), T('页面数据无法安全渲染，已停止加载。', 'The page data could not be rendered safely; loading stopped.'), true); return false }
            setBanner({ tone: 'warning', text: T('刷新返回的数据无效，保留上次显示的页面。', 'The refresh returned invalid data; keeping the last rendered page.'), retry: true })
            return false
          }
          const snapshot = validation.page
          const keepLocal = hadPage && page && page.pageId === snapshot.pageId
          adoptSnapshot(snapshot, !!keepLocal)
          phase = 'ready'
          setBanner(null)
          retryCount = 0
          return true
        }
        // 明确错误
        const info = describeHostError(status, body, '')
        const code = info.code.toLowerCase()
        if (isUnsupportedRender(status, body)) {
          stopEvents()
          if (hadPage && page) {
            setBanner({ tone: 'warning', text: T('当前主机或网关不支持自定义扩展。', 'Custom extensions are not supported by this host or gateway.'), retry: false })
            phase = 'unsupported'
            return false
          }
          const title = T('当前主机或网关不支持自定义扩展', 'Custom extensions are not supported by this host or gateway')
          const text = T('该主机可能运行旧版本或当前通道未开放扩展路由；原有插件管理仍可正常使用。', 'This host may be running an older version or the current channel does not expose extension routes. Existing plugin management still works.')
          setBanner({ tone: 'warning', text: title + '。', retry: true })
          renderFatal('unsupported', title, text, true)
          return false
        }
        if (hadPage && status === 400 && /^(page-mismatch|context-mismatch|entry-not-allowed|invalid-context)$/.test(code)) {
          // 页面实例绑定入口/上下文；宿主报告不一致时不再继续展示旧上下文的数据。
          stopEvents()
          clearPageForRevocation()
          const title = T('页面上下文已变化', 'Page context changed')
          const text = info.message || T('当前页面对应的会话、工作区或入口已变化，旧页面已关闭。请返回插件列表后重新打开该扩展。', 'The session, workspace, or entry bound to this page changed; the old page was closed. Return to the plugin list and reopen the extension.')
          setBanner({ tone: 'error', text, retry: false })
          renderFatal('error', title, text, false)
          return false
        }
        if (isRevokedRender(status, body)) {
          options.onRevoked?.()
          stopEvents()
          if (hadPage) clearPageForRevocation()
          const title = status === 403 || /revoked|forbidden/.test(code) ? T('无权访问该扩展或授权已撤销', 'Access denied or authorization revoked') : T('该扩展或页面当前不可用', 'This extension or page is unavailable')
          const text = info.message || (status === 403 || /revoked|forbidden/.test(code) ? T('该扩展可能已被停用、移除，或当前设备无权访问。已停止显示其内容。', 'The extension may be disabled, removed, or not authorized for this device. Its content is no longer shown.') : T('主机上可能已停用、升级或移除该扩展；请返回插件列表刷新。原有插件管理不受影响。', 'The extension may be disabled, upgraded, or removed on the host; return to the plugin list and refresh. Existing plugin management is unaffected.'))
          setBanner({ tone: 'error', text: text, retry: false })
          renderFatal('error', title, text, status >= 400 && status < 500 ? false : true)
          return false
        }
        if (hadPage && page) {
          setBanner({ tone: 'warning', text: T('刷新失败，当前显示可能已过期。', 'Refresh failed; the current view may be stale.') + (info.message ? ' ' + info.message : ''), retry: true })
          return false
        }
        const title = T('无法加载页面', 'Cannot load the page')
        const text = info.message || (status === 400 || status === 422 ? T('主机拒绝了页面请求，请确认扩展与能力声明后重试。', 'The host rejected the page request; check the extension and capability declarations and retry.') : T('主机暂时无法提供该页面，请稍后重试。', 'The host could not provide the page right now; try again later.'))
        setBanner({ tone: 'error', text: text, retry: true })
        renderFatal('error', title, text, true)
        return false
      })()
      refreshTask = task
      try { return await task } finally {
        if (refreshTask === task) {
          refreshTask = null; refreshController = null
          if (!closed) { updateToolbar(); scheduleEventsAfterRefresh(); monitor?.enable(monitorActive() && !isActionBlocked('refresh')) }
        }
      }
    }
    function pageContextForRequest() {
      let raw = opts.context
      try { if (typeof raw === 'function') raw = raw() } catch (_) { raw = null }
      if (!isObj(raw)) return undefined
      const context = {}
      for (const key of ['workspaceId', 'sessionId']) {
        const value = get(raw, key)
        if (typeof value === 'string' && value && value.length <= LIMITS.contextKey) context[key] = value
      }
      return Object.keys(context).length ? context : undefined
    }
    function scheduleEventsAfterRefresh() {
      if (closed || preview || !page || !connected()) return
      if (refreshFailedForRevocation()) return
      void startEvents()
    }
    function refreshFailedForRevocation() { return !page || phase === 'error' || phase === 'unsupported' }

    // --- 事件长轮询 ---
    function stopEvents() {
      eventEpoch += 1
      eventsActive = false
      if (retryTimer !== null) { clearTimeout(retryTimer); retryTimer = null }
      if (retryWaiter) { const resolve = retryWaiter; retryWaiter = null; resolve(false) }
      if (eventController) { try { eventController.abort() } catch (_) { /* ignore */ } eventController = null }
    }
    function waitRetry(epoch) {
      return new Promise(resolve => {
        const delay = Math.min(retryMax, retryBase * Math.pow(2, Math.min(retryCount, 6)))
        retryWaiter = resolve
        retryTimer = setTimeout(() => {
          retryTimer = null; retryWaiter = null
          resolve(epoch === eventEpoch && eventsActive && !closed)
        }, delay)
      })
    }
    function applyPatchEvent(event) {
      if (!isObj(event)) return false
      if (get(event, 'type') !== 'state.patch') return false
      if (get(event, 'extensionId') !== page.extensionId || get(event, 'pageId') !== page.pageId) return true // 其它实例的事件直接忽略
      const base = get(event, 'baseRevision'); const next = get(event, 'revision'); const changes = get(event, 'changes')
      if (!Number.isInteger(base) || !Number.isInteger(next) || !isObj(changes)) return false
      if (next <= revision) return true // 旧补丁/重复补丁丢弃
      if (base !== revision || next !== revision + 1) return false // 缺口或乱序重叠：重取权威快照
      for (const key of Object.keys(changes)) {
        if (UNSAFE_KEYS.has(key) || !/^[A-Za-z0-9_$-]+$/.test(key) || key.length > 80) continue
        const cloned = cloneJson(changes[key])
        remote[key] = cloned === undefined ? null : cloned
      }
      revision = next
      page.revision = next
      updateToolbar()
      rebuild({ preserveFocus: true })
      return true
    }
    async function startEvents() {
      if (closed || preview || !useEvents || !page || eventsActive || !connected() || !visibleNow()) return
      const epoch = ++eventEpoch
      eventsActive = true
      const extensionId = page.extensionId
      try {
        while (!closed && eventsActive && epoch === eventEpoch && page && connected() && visibleNow()) {
          const controller = new AbortController()
          eventController = controller
          let response
          try {
            response = await transportRequest('GET', '/events', {
              query: { extensionId: page.extensionId, pageId: page.pageId, sinceRevision: revision, wait: eventWait },
              timeoutMs: eventWait + EVENT_GRACE,
              signal: controller.signal,
            })
          } catch (error) {
            if (eventController === controller) eventController = null
            if (closed || epoch !== eventEpoch || !eventsActive) return
            if (error && error.code === 'timeout') continue // 长轮询正常超时：直接继续
            if (error && error.code === 'aborted') continue
            if (!connected()) {
              eventsActive = false
              setBanner({ tone: 'warning', text: T('连接已断开，重新连接后点击刷新。', 'Disconnected; reconnect and refresh.'), retry: true })
              return
            }
            retryCount += 1
            const retry = await waitRetry(epoch)
            if (!retry || closed || epoch !== eventEpoch || !eventsActive) return
            if (!connected()) {
              eventsActive = false
              setBanner({ tone: 'warning', text: T('连接已断开，重新连接后点击刷新。', 'Disconnected; reconnect and refresh.'), retry: true })
              return
            }
            // 网络恢复后先核对权威修订，再继续订阅。
            await refreshSnapshot({ reason: 'reconnect' })
            return
          }
          if (eventController === controller) eventController = null
          if (closed || epoch !== eventEpoch || !eventsActive || !page) return
          if (!response || response.ok !== true || !isObj(response.body) || response.body.ok !== true) {
            const status = response ? response.status : 0
            const body = response ? response.body : null
            const unsupportedEvents = status === 501 || (status === 404 && isUnsupportedRender(status, body)) || (isObj(body) && body.ok === false && unsupportedCode(body.code))
            if (unsupportedEvents) {
              stopEvents()
              setBanner({ tone: 'warning', text: T('当前主机或网关不支持自定义扩展的事件订阅，可点击刷新获取最新数据。', 'This host or gateway does not support extension events; use Refresh to get the latest data.'), retry: false })
              return
            }
            if (isRevokedRender(status, body)) {
              options.onRevoked?.()
              stopEvents()
              const info = describeHostError(status, body, '')
              clearPageForRevocation()
              const title = T('扩展会话已失效', 'Extension session expired')
              const text = info.message || T('主机已撤销或停用该扩展，页面数据已清除。请返回插件列表。', 'The host revoked or disabled this extension; page data was cleared. Return to the plugin list.')
              setBanner({ tone: 'error', text, retry: false })
              renderFatal('error', title, text, false)
              return
            }
            retryCount += 1
            const retry = await waitRetry(epoch)
            if (!retry || closed || epoch !== eventEpoch || !eventsActive) return
            await refreshSnapshot({ reason: 'events-error' })
            return
          }
          const data = response.body
          if (data.extensionId !== undefined && data.extensionId !== page.extensionId || data.pageId !== undefined && data.pageId !== page.pageId) continue
          retryCount = 0
          const since = revision
          const events = Array.isArray(data.events) ? data.events.slice(0, LIMITS.listItems) : []
          let needsRefresh = data.gap === true || (Array.isArray(data.events) && data.events.length > LIMITS.listItems)
          for (const event of events) {
            if (!applyPatchEvent(event)) { needsRefresh = true; break }
          }
          if (!needsRefresh && events.length === 0 && typeof data.revision === 'number' && data.revision > revision && data.revision !== since) needsRefresh = true
          if (needsRefresh) {
            await refreshSnapshot({ reason: 'gap' })
            return
          }
          if (data.timeout === true) continue // 长轮询正常超时：立即开始下一次等待
          if (events.length === 0) {
            // 既非超时也没有补丁：短暂退避后继续，避免异常代理导致紧密循环。
            retryCount += 1
            const again = await waitRetry(epoch)
            if (!again || closed || epoch !== eventEpoch || !eventsActive) return
            continue
          }
        }
      } finally {
        if (epoch === eventEpoch) { eventsActive = false; eventController = null }
      }
    }
    // --- 生命周期与系统事件 ---
    function onVisibilityChange() {
      if (closed) return
      if (!visibleNow()) {
        monitor?.enable(false)
        stopEvents()
        return
      }
      if (preview || !page) return
      if (connected()) void refreshSnapshot({ reason: 'visible' })
      else {
        stopEvents()
        setBanner({ tone: 'warning', text: T('连接已断开，重新连接后点击刷新。', 'Disconnected; reconnect and refresh.'), retry: true })
      }
    }
    function onOnline() {
      offline = false
      if (closed || preview || !page) return
      if (connected()) void refreshSnapshot({ reason: 'online' })
      else {
        stopEvents()
        setBanner({ tone: 'warning', text: T('连接已断开，重新连接后点击刷新。', 'Disconnected; reconnect and refresh.'), retry: true })
      }
    }
    function onOffline() {
      offline = true
      monitor?.enable(false)
      if (monitor) updateToolbar()
      if (closed || preview || !page) return
      stopEvents()
      setBanner({ tone: 'warning', text: T('网络已断开，正在等待恢复；已保留当前页面与输入。', 'Network offline; waiting to reconnect. Current page and inputs are kept.'), retry: true })
    }
    function attachListeners() {
      if (preview) return
      if (packaged) root.addEventListener?.('dsh-theme-change',syncCompanion)
      try { if (typeof document.addEventListener === 'function') document.addEventListener('visibilitychange', onVisibilityChange) } catch (_) { /* ignore */ }
      try { if (root && typeof root.addEventListener === 'function') { root.addEventListener('online', onOnline); root.addEventListener('offline', onOffline) } } catch (_) { /* ignore */ }
    }
    function detachListeners() {
      root.removeEventListener?.('dsh-theme-change',syncCompanion)
      try { if (typeof document.removeEventListener === 'function') document.removeEventListener('visibilitychange', onVisibilityChange) } catch (_) { /* ignore */ }
      try { if (root && typeof root.removeEventListener === 'function') { root.removeEventListener('online', onOnline); root.removeEventListener('offline', onOffline) } } catch (_) { /* ignore */ }
    }

    function close() {
      if (closed) return
      if (!preview && page && isCurrent()) {
        // Independent of the session abort. Lost closes are covered by the idle timeout.
        const body = { extensionId: page.extensionId, pageId: page.pageId }
        void callTransport(transport, 'POST', '/close', { body, timeoutMs: 3000 }).catch(() => {})
      }
      closed = true
      clearRoutes()
      composingField = null
      pendingRebuild = false
      stopMonitor()
      stopEvents()
      try { sessionAbort.abort() } catch (_) { /* ignore */ }
      detachListeners()
      resetResources(true)
      actionStates = new Map()
      actionButtons = new Map()
      statusState = null
      bannerState = null
      refreshTask = null
      refreshController = null
      try { if (rootEl.parentNode && typeof rootEl.parentNode.removeChild === 'function') rootEl.parentNode.removeChild(rootEl) } catch (_) { /* ignore */ }
      try { bodyEl.replaceChildren() } catch (_) { /* ignore */ }
      sessions.delete(handle)
      try { options.onClose && typeof options.onClose === 'function' && options.onClose() } catch (_) { /* ignore */ }
      settleReady()
    }
    let readyDone = false
    function settleReady() { if (readyDone) return; readyDone = true; if (pendingReadyResolve) pendingReadyResolve() }

    const handle = {
      mode, extensionId: fallbackExtensionId, root: rootEl, body: bodyEl, ready,
      close, destroy: close,
      refresh: refreshOptions => refreshSnapshot(refreshOptions || { reason: 'manual' }),
      queryStatus: name => queryActionStatus(name || firstBlockedAction()),
      isClosed: () => closed,
      getState() {
        const actionState = {}
        for (const pair of actionStates) actionState[pair[0]] = { status: pair[1].status, requestId: pair[1].record ? pair[1].requestId || pair[1].record.requestId : undefined, querying: !!pair[1].querying }
        return {
          mode, closed, phase, extensionId: page ? page.extensionId : fallbackExtensionId, pageId: page ? page.pageId : null,
          revision, remote: cloneJson(routeRemote()) || {}, local: cloneJson(local) || {}, actionStates: actionState,
          status: statusState ? { tone: statusState.tone, title: statusState.title || '', text: statusState.text || '' } : null,
          banner: bannerState ? { tone: bannerState.tone, text: bannerState.text } : null,
          eventsActive, listeners: !preview && !closed, pendingResources: Array.from(resources.values()).filter(rec => rec.status === 'loading').length,
          lastReceipt,
        }
      },
    }
    function firstBlockedAction() {
      for (const pair of actionStates) { const state = pair[1]; if (state.status === 'unknown' || state.status === 'processing') return pair[0] }
      return null
    }

    // --- 启动 ---
    attachListeners()
    updateToolbar()
    sessions.add(handle)
    if (preview) {
      const fixture = previewFixture()
      // 预览启动是同步的，但保留 Promise 形状；无效数据进入可见错误面板。
      if (fixture && typeof fixture.then === 'function') {
        void Promise.resolve(fixture).then(value => {
          if (closed) return
          const validation = validateUi(value)
          if (!validation.ok) { renderFatal('error', T('离线预览数据无效', 'Invalid offline preview data'), validation.errors.join('；'), false); settleReady(); return }
          phase = 'ready'; adoptSnapshot(validation.page, false); settleReady()
        }, () => { if (!closed) { renderFatal('error', T('离线预览数据无效', 'Invalid offline preview data'), T('无法读取预览数据。', 'Could not read preview data.'), false); settleReady() } })
      } else {
        const validation = validateUi(fixture)
        if (!validation.ok) renderFatal('error', T('离线预览数据无效', 'Invalid offline preview data'), validation.errors.join('；'), false)
        else { phase = 'ready'; adoptSnapshot(validation.page, false) }
        settleReady()
      }
    } else {
      void refreshSnapshot({ reason: 'initial' }).then(() => settleReady(), () => settleReady())
    }
    return handle
  }

  function mount(options) {
    return createSession(options)
  }
  // 纯预览/离线挂载：fixture 可以是页面快照或 {ok:true,page}；不触发任何真实网络请求。
  function renderTo(container, fixtureOrOptions, maybeOptions) {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') throw new Error('DshRemoteExtensions.renderTo requires a DOM')
    let fixture = fixtureOrOptions
    let options = maybeOptions && typeof maybeOptions === 'object' ? maybeOptions : {}
    if (isObj(fixtureOrOptions) && !isObj(fixtureOrOptions.page) && !hasOwn(fixtureOrOptions, 'schema') && (hasOwn(fixtureOrOptions, 'fixture') || hasOwn(fixtureOrOptions, 'offline') || hasOwn(fixtureOrOptions, 'transport'))) {
      fixture = fixtureOrOptions.fixture !== undefined ? fixtureOrOptions.fixture : fixtureOrOptions.page
      options = Object.assign({}, fixtureOrOptions, options)
    }
    return createSession(Object.assign({}, options, { target: container, fixture, mode: 'preview', offline: true }))
  }
  // 关闭当前页面创建的全部扩展会话（预览/宿主插件页关闭时调用）。
  function close() {
    for (const session of Array.from(sessions)) { try { session.close() } catch (_) { /* ignore */ } }
    sessions.clear()
  }

  return Object.freeze({
    PROTOCOL_VERSION, SCHEMA, CAPABILITIES, LIMITS,
    mount, renderTo, close, validateUi, listExtensions, checkExtension, createHttpTransport,
    // 供测试/静态检查使用的纯函数
    resolvePath, interpolate, setLocalPath, colorValue, styleDeclarations,
  })
})
