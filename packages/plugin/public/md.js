/* DSH Remote 轻量 Markdown 渲染器 · 零依赖
 * 用法: mdToHtml(text) -> HTML 字符串
 * 安全: 先 HTML 转义再转标记; 链接仅允许 http/https, 其余保留为纯文本。
 * 支持: 代码块 / 行内代码 / #~### 标题 / **粗体** / *斜体* / - 无序列表 /
 *       1. 有序列表 / > 引用 / GFM 表格 / [text](url) 链接 / 换行。
 *       常用 LaTeX 行内与独立公式，优先使用同源内置 KaTeX 渲染 HTML+MathML；
 *       KaTeX 缺失或公式不支持时保留可展开的原文，不执行公式内命令。
 * 同时支持浏览器全局 window.mdToHtml 与 Node CommonJS module.exports。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./genui.js'), require('./chat-files.js'), () => require('./chat-copy.js'), root)
  else root.mdToHtml = factory(root.DshGenUi, root.DshChatFiles, () => root.DshChatCopy, root)
})(typeof self !== 'undefined' ? self : this, function (genui, files, chatCopy, host) {
  'use strict'

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return {
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
      }[c]
    })
  }

  function decodeEntities(s) {
    const entities = { '&amp;': '&', '&quot;': '"', '&#39;': "'", '&lt;': '<', '&gt;': '>' }
    return String(s).replace(/&(?:amp|quot|lt|gt|#39);/g, entity => entities[entity])
  }


  // KaTeX is the only formula engine. It is vendored with the app, never loaded
  // from a CDN, and is resolved at render time so script order stays flexible.
  const maxMathLength = 4096
  const maxMathCommands = 256
  const maxMathNesting = 32
  const maxMathOutput = 262144
  const maxMathExpand = 100
  const maxMathSize = 20
  const mathDimension = /(-?(?:\d+(?:\.\d+)?|\.\d+))(em|ex|pt|px|mu)\b/gi
  // Only rendered layout styles: MathML width/height can include KaTeX's
  // internal 400em SVG glyph boxes, which are vector viewBox units, not layout.
  const mathSizeAttribute = /(?:^|\s)style="([^"]{0,8192})"/gi
  const mathUnitScale = { em: 1, ex: 2, pt: 10, px: 16, mu: 18 }
  const forbiddenMathCommand = /^\\(?:href|url|includegraphics|htmlClass|htmlId|htmlStyle|htmlData|class|style|cssId|input|include|write|openout|read|directlua|special)(?![A-Za-z])/

  function katexLib() {
    if (host && host.katex && typeof host.katex.renderToString === 'function') return host.katex
    try {
      if (typeof globalThis !== 'undefined' && globalThis.katex && typeof globalThis.katex.renderToString === 'function') return globalThis.katex
    } catch (_) {}
    return null
  }

  // Cheap structural checks run before KaTeX: they reject unbalanced streaming
  // input without a fallback hint, and bound depth, command count and length so
  // a pathological expression cannot consume the parser or renderer budget.
  function inspectMathSource(source) {
    if (!source.trim()) return 'plain'
    if (source.length > maxMathLength) return 'limit'
    let depth = 0
    let commands = 0
    for (let i = 0; i < source.length; i++) {
      const ch = source[i]
      if (ch === '\\') {
        const next = source[i + 1]
        if (next === undefined) return 'unbalanced'
        if (/[A-Za-z]/.test(next)) {
          let end = i + 1
          while (end < source.length && /[A-Za-z]/.test(source[end])) end++
          const name = source.slice(i, end)
          if (forbiddenMathCommand.test(name)) return 'forbidden'
          if (++commands > maxMathCommands) return 'limit'
          i = end - 1
        } else {
          i++
        }
        continue
      }
      if (ch === '{') {
        if (++depth > maxMathNesting) return 'limit'
      } else if (ch === '}' && --depth < 0) {
        return 'unbalanced'
      }
    }
    return depth === 0 ? 'ok' : 'unbalanced'
  }

  const mathFallbackStrings = {
    zh: { syntax: '公式语法暂不支持', unavailable: '公式渲染组件未加载', action: '查看原文' },
    en: { syntax: 'Formula syntax not supported', unavailable: 'Formula renderer not loaded', action: 'View source' }
  }

  function mathLanguage() {
    try {
      if (typeof document !== 'undefined' && document.documentElement && document.documentElement.lang) {
        return /^en(?:[-_]|$)/i.test(document.documentElement.lang) ? 'en' : 'zh'
      }
    } catch (_) {}
    try {
      if (host && host.I18N && host.I18N.lang === 'en') return 'en'
    } catch (_) {}
    return 'zh'
  }

  // Native details/summary and a native checkbox keep expansion keyboard
  // operable without inline script. The inline variant stays phrasing content
  // so it cannot close a paragraph or list item in the HTML parser.
  function mathFallback(original, display, kind, lang) {
    const strings = mathFallbackStrings[lang] || mathFallbackStrings.zh
    const hint = strings[kind] || strings.syntax
    const source = '<code class="md-math-source" translate="no">' + original + '</code>'
    if (display) {
      return '<details class="md-math-fallback" data-math-fallback="' + kind + '"><summary>' +
        '<span class="md-math-hint">' + hint + '</span><span class="md-math-action">' + strings.action + '</span>' +
        '</summary>' + source + '</details>'
    }
    const aria = escapeHtml(hint + (lang === 'en' ? '. ' : '，') + strings.action)
    return '<label class="md-math-fallback md-math-fallback-inline" data-math-fallback="' + kind + '">' +
      '<input type="checkbox" class="md-math-toggle" aria-label="' + aria + '">' +
      '<span class="md-math-hint" aria-hidden="true">' + hint + '</span>' +
      '<span class="md-math-action" aria-hidden="true">' + strings.action + '</span>' + source + '</label>'
  }

  // KaTeX 0.19.1 clamps positive sizes but passes negative ones through.
  // Check rendered layout styles (never the annotation or SVG glyph boxes) and
  // compare absolute lengths with maxMathSize, converted to em. Values are
  // bounded by their quotes, so this stays linear at the maximum output size.
  function hasExtremeMathSize(html) {
    for (const attribute of html.matchAll(mathSizeAttribute)) {
      for (const dimension of attribute[1].matchAll(mathDimension)) {
        const scale = mathUnitScale[dimension[2].toLowerCase()]
        if (scale && Math.abs(Number(dimension[1])) / scale > maxMathSize) return true
      }
    }
    return false
  }

  // The source is already HTML-escaped; decode only the entities produced by
  // escapeHtml before handing it to KaTeX. The escaped original is what the
  // fallback shows, so injected markup stays inert text.
  function renderMath(source, original, display, lang) {
    // protectMath runs on escaped markdown text; KaTeX needs the original TeX.
    const tex = decodeEntities(source)
    const verdict = inspectMathSource(tex)
    if (verdict === 'plain' || verdict === 'unbalanced') return original
    if (verdict !== 'ok') return display
      ? '<div class="md-math-block md-math-block-fallback">' + mathFallback(original, true, 'syntax', lang) + '</div>'
      : mathFallback(original, false, 'syntax', lang)
    const katex = katexLib()
    if (!katex) return display
      ? '<div class="md-math-block md-math-block-fallback">' + mathFallback(original, true, 'unavailable', lang) + '</div>'
      : mathFallback(original, false, 'unavailable', lang)
    let html
    try {
      html = katex.renderToString(tex, {
        displayMode: display,
        throwOnError: true,
        trust: false,
        strict: 'ignore',
        output: 'htmlAndMathml',
        maxExpand: maxMathExpand,
        maxSize: maxMathSize,
        globalGroup: false,
        // A fresh table per expression makes \def/\gdef local and stops macros
        // (including __proto__ tricks) from leaking into later messages.
        macros: Object.create(null)
      })
    } catch (_) {
      // Never surface parser errors: they can quote the injected source.
      return display
        ? '<div class="md-math-block md-math-block-fallback">' + mathFallback(original, true, 'syntax', lang) + '</div>'
        : mathFallback(original, false, 'syntax', lang)
    }
    if (typeof html !== 'string' || !html || html.length > maxMathOutput || hasExtremeMathSize(html)) return display
      ? '<div class="md-math-block md-math-block-fallback">' + mathFallback(original, true, 'syntax', lang) + '</div>'
      : mathFallback(original, false, 'syntax', lang)
    return display ? '<div class="md-math-block">' + html + '</div>' : '<span class="md-math">' + html + '</span>'
  }

  const displayPlaceholder = /^\u0000DISPLAY\d+\u0000$/
  function protectMath(text) {
    const snippets = []
    if (!/[$\\\u0000]/.test(text)) return { text, snippets }
    // A NUL in the input is never an internal placeholder.
    const lines = text.replace(/\u0000/g, '&#0;').split('\n')
    const displayOpen = /^([ \t]*)(\$\$(?!\$)|\\\[)(.*)$/
    const blocks = new Map()
    let start = -1, close = ''
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      if (start >= 0) {
        const sameLine = line.match(displayOpen)
        const selfContained = sameLine && sameLine[3].includes(sameLine[2] === '$$' ? '$$' : '\\]')
        if (!selfContained && line.trimEnd().endsWith(close)) {
          blocks.set(start, i)
          start = -1
          close = ''
        }
        continue
      }
      const match = line.match(displayOpen)
      if (!match) continue
      const delimiter = match[2] === '$$' ? '$$' : '\\]'
      // A complete same-line display is handled by the main loop; only start
      // a multi-line block when this line has no closer of its own.
      if (match[3].includes(delimiter)) continue
      start = i
      close = delimiter
    }

    const lang = mathLanguage()
    function save(source, original, display) {
      snippets.push(renderMath(source, original, display, lang))
      return '\u0000' + (display ? 'DISPLAY' : 'MATH') + (snippets.length - 1) + '\u0000'
    }

    function mathBodyHasCommand(body) {
      return /\\[A-Za-z]+|\\[{}[\]]|\\\\/.test(body)
    }

    function protectInline(line) {
      // Inline code and link/image destinations take precedence over math delimiters.
      const inlineTokens = /`[^`]+`|!?\[[^[\]\n]*\]\([^) \n]*(?: [^)\n]*)?\)|\\[()]|\\[\s\S]|\$+/g
      let out = '', cursor = 0, opener
      for (const match of line.matchAll(inlineTokens)) {
        const marker = match[0]
        const at = match.index
        const spaced = marker === '$' && at + 1 < line.length && /\s/.test(line[at + 1])
        const nextDollar = spaced ? line.indexOf('$', at + 1) : -1
        // A spaced $...$ is accepted only when its body contains TeX syntax;
        // this keeps "$ 5 and $ 10" as an amount while allowing issue #85's
        // spaced aligned/cases environments.
        const spacedOpener = spaced && nextDollar > at + 1 && mathBodyHasCommand(line.slice(at + 1, nextDollar))
        const body = opener ? line.slice(opener.at + opener.marker.length, at) : ''
        const next = line[at + 1] || ''
        // A closing $ may be preceded by whitespace when the body clearly
        // contains TeX (e.g. $\frac{1}{2} $). Keep "$5 and $" prose as an
        // amount because it has no command.
        const trailingClose = !opener?.spaced && /\s+$/.test(body) && mathBodyHasCommand(body) && !/\d/.test(next)
        if (opener && ((marker === '\\)' && opener.marker === '\\(')
          || (marker === '$' && opener.marker === '$'
            && ((!opener.spaced && !/\s/.test(line[at - 1]) && !/\d/.test(next))
              || trailingClose
              || (opener.spaced && mathBodyHasCommand(body) && !/\d/.test(next)))))) {
          const end = at + marker.length
          out += line.slice(cursor, opener.at) + save(line.slice(opener.at + opener.marker.length, at), line.slice(opener.at, end), false)
          cursor = end
          opener = null
        } else if (marker === '\\(' || (marker === '$' && at + 1 < line.length && (!/\s/.test(line[at + 1]) || spacedOpener))) {
          opener = { marker, at, spaced: marker === '$' && /\s/.test(line[at + 1]) }
        } else if (!marker.startsWith('\\') || marker === '\\)') {
          opener = null
        }
      }
      return out + line.slice(cursor)
    }

    const protectedLines = []
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      const block = line.match(displayOpen)
      if (block) {
        const end = blocks.get(i)
        const delimiter = block[2] === '$$' ? '$$' : '\\]'
        const after = block[3].trimEnd()
        if (end !== undefined) {
          const closing = lines[end].trimEnd()
          const last = closing.slice(0, closing.length - delimiter.length)
          const source = [block[3], ...lines.slice(i + 1, end), last].join('\n').trim()
          const original = lines.slice(i, end + 1).join('\n').trim()
          protectedLines.push(block[1] + save(source, original.replace(/\n/g, '<br>'), true))
          i = end
          continue
        }
        if (after.endsWith(delimiter)) {
          protectedLines.push(block[1] + save(after.slice(0, -delimiter.length), line.trim(), true))
          continue
        }
      }
      protectedLines.push(protectInline(line))
    }
    return { text: protectedLines.join('\n'), snippets }
  }

  let imageLabel = '图片'

  /**
   * Markdown images become preview buttons. Remote/data URLs can load directly;
   * local paths are placeholders that the client resolves through the authenticated file API.
   * Returns null when the target is neither an image URL nor a local path.
   */
  function imageHtml(altEscaped, urlEscaped, fileLinks, imageHosts) {
    let raw = String(urlEscaped || '').trim()
    if (raw.startsWith('&lt;') && raw.endsWith('&gt;')) raw = raw.slice(4, -4)
    let target = decodeEntities(raw)
    if (/^file:/i.test(target) && files?.pathOf) target = files.pathOf(target) || target
    const alt = decodeEntities(String(altEscaped || '')).replace(/<[^>]*>/g, '').trim()
    const label = escapeHtml(alt || imageLabel)
    if (Array.isArray(imageHosts)) {
      let allowed = false
      try { const url = new URL(target); allowed = url.protocol === 'https:' && !url.username && !url.password && imageHosts.includes(url.hostname.toLowerCase()) } catch (_) {}
      if (!allowed) return '<span class="md-image-blocked">' + label + '</span>'
      return '<button type="button" class="chat-image" data-chat-image aria-label="' + label + '"><img src="' + escapeHtml(target) + '" alt="' + label + '" loading="lazy" referrerpolicy="no-referrer" draggable="false"></button>'
    }
    if (/^(?:data:image\/|https?:\/\/|\/api\/)/i.test(target)) {
      return '<button type="button" class="chat-image" data-chat-image aria-label="' + label + '">' +
        '<img src="' + escapeHtml(target) + '" alt="' + label + '" loading="lazy" draggable="false"></button>'
    }
    if (!fileLinks) return null
    const local = /^(?:[A-Za-z]:[\\/]|\\\\|\/|\.{1,2}[\\/]|[^:\s]+[\\/])/.test(target)
      || /^[^:\s]+\.(?:png|jpe?g|gif|webp|bmp|svg|avif)$/i.test(target)
    if (!local) return null
    return localImageHtml(target, label)
  }

  function localImageHtml(target, label) {
    return '<button type="button" class="chat-image is-loading" data-chat-image data-chat-image-path="' + escapeHtml(target) +
      '" data-chat-image-alt="' + label + '" aria-label="' + label + '"><span class="chat-image-status">' + label + '</span></button>'
  }

  function genuiImageHtml(target, alt, options) {
    if (!options?.fileLinks || Array.isArray(options.imageHosts) || typeof target !== 'string') return null
    if (/^\/(?:api|fs)\/file\?/.test(target)) {
      const query = new URLSearchParams(target.slice(target.indexOf('?') + 1))
      target = query.size === 1 ? query.get('path') || '' : ''
    }
    if (/^file:/i.test(target)) target = files?.pathOf?.(target) || ''
    // Use the existing authenticated file-image path for this session, including
    // URLs from the host's file picker. Never fetch a model-provided URL directly.
    if (target.length > 4096 || /[\x00-\x1f?#]/.test(target) || !/\.(?:png|jpe?g|gif|webp|bmp|avif)$/i.test(target)) return null
    const drive = /^[A-Za-z]:[\\/]/.test(target)
    const localPath = !/^[\\/]{2}/.test(target) && (target.startsWith('/') || files?.relativePath?.(target))
    if (!drive && !localPath) return null
    return localImageHtml(target, escapeHtml(alt || imageLabel))
  }

  function inline(s, fileLinks, imageHosts) {
    // Pull images out before inline emphasis/link rules so alt text and URLs stay intact.
    const images = []
    s = s.replace(/!\[([^\]]*)\]\(([^)\n]+)\)/g, function (m, alt, url) {
      const html = imageHtml(alt, url, fileLinks, imageHosts)
      if (!html) return m
      images.push(html)
      return '\u0000IMAGE' + (images.length - 1) + '\u0000'
    })
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>')
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    s = s.replace(/\[([^\]]+)\]\(([^)\n]+)\)/g, function (m, text, url) {
      url = url.trim()
      if (url.startsWith('&lt;') && url.endsWith('&gt;')) url = url.slice(4, -4)
      let path
      const entities = { '&amp;': '&', '&quot;': '"', '&#39;': "'", '&lt;': '<', '&gt;': '>' }
      try {
        const raw = url.replace(/&(?:amp|quot|lt|gt);|&#39;/g, entity => entities[entity])
        path = /^file:/i.test(raw) ? files?.pathOf(raw) : decodeURIComponent(raw)
      } catch { return m }
      if (fileLinks && (files?.pathOf(path) || files?.relativePath(path))) return '<a href="#" data-dsh-file-path="' + escapeHtml(path) + '">' + text + '</a>'
      if (!/^https?:\/\//i.test(url) || /\s/.test(url)) return m
      return '<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + text + '</a>'
    })
    return images.length ? s.replace(/\u0000IMAGE(\d+)\u0000/g, (m, index) => images[Number(index)] || '') : s
  }

  function tableCells(line) {
    var s = String(line || '').trim()
    if (s.charAt(0) === '|') s = s.slice(1)
    if (s.charAt(s.length - 1) === '|') s = s.slice(0, -1)
    var cells = []
    var cell = ''
    var escaped = false
    for (var i = 0; i < s.length; i++) {
      var c = s.charAt(i)
      if (escaped) { cell += c; escaped = false; continue }
      if (c === '\\') { escaped = true; continue }
      if (c === '|') { cells.push(cell.trim()); cell = ''; continue }
      cell += c
    }
    if (escaped) cell += '\\'
    cells.push(cell.trim())
    return cells
  }

  function tableAlignment(cell) {
    var s = String(cell || '').trim()
    if (!/^:?-{3,}:?$/.test(s)) return null
    if (s.charAt(0) === ':' && s.charAt(s.length - 1) === ':') return 'center'
    if (s.charAt(0) === ':') return 'left'
    if (s.charAt(s.length - 1) === ':') return 'right'
    return null
  }

  function tableAt(lines, start) {
    if (start + 1 >= lines.length || !/\|/.test(lines[start]) || !/\|/.test(lines[start + 1])) return null
    var headers = tableCells(lines[start])
    var separators = tableCells(lines[start + 1])
    if (headers.length < 2 || separators.length !== headers.length) return null
    if (!separators.every(function (cell) { return /^:?-{3,}:?$/.test(String(cell || '').trim()) })) return null
    var alignments = separators.map(tableAlignment)
    var rows = []
    var i = start + 2
    while (i < lines.length && lines[i].trim() && /\|/.test(lines[i])) {
      var cells = tableCells(lines[i])
      if (cells.length !== headers.length) break
      rows.push(cells)
      i++
    }
    return { headers: headers, alignments: alignments, rows: rows, next: i }
  }

  function tableHtml(table, fileLinks, imageHosts) {
    function cellTag(tag, value, align) {
      var style = align ? ' style="text-align:' + align + '"' : ''
      return '<' + tag + style + '>' + inline(value, fileLinks, imageHosts) + '</' + tag + '>'
    }
    var head = '<thead><tr>' + table.headers.map(function (value, i) {
      return cellTag('th', value, table.alignments[i])
    }).join('') + '</tr></thead>'
    var body = table.rows.length
      ? '<tbody>' + table.rows.map(function (row) {
        return '<tr>' + row.map(function (value, i) {
          return cellTag('td', value, table.alignments[i])
        }).join('') + '</tr>'
      }).join('') + '</tbody>'
      : ''
    return '<div class="md-table-wrap"><table>' + head + body + '</table></div>'
  }

  function listMarker(line) {
    var match = line.match(/^( {0,3})(?:(\d{1,9})([.)])|([-+*]))( +)(.*)$/)
    if (!match) return null
    return {
      indent: match[1].length,
      kind: match[2] === undefined ? match[4] : match[3],
      ordered: match[2] !== undefined,
      start: Number(match[2]),
      offset: match[0].length - match[6].length,
      text: match[6]
    }
  }

  // Keep blank-separated items in one list, and render indented blocks inside
  // their parent item. Otherwise every loose item becomes a new list at 1.
  function listHtml(lines, start, fileLinks, imageHosts, depth) {
    var first = listMarker(lines[start])
    var i = start
    var items = []
    var loose = false
    function sibling(marker) {
      return marker && marker.indent === first.indent && marker.kind === first.kind && marker.ordered === first.ordered
    }
    while (i < lines.length) {
      var marker = listMarker(lines[i])
      if (!sibling(marker)) break
      var content = [marker.text]
      i++
      while (i < lines.length) {
        if (!lines[i].trim()) {
          var next = i + 1
          while (next < lines.length && !lines[next].trim()) next++
          if (next >= lines.length) break
          if (sibling(listMarker(lines[next]))) { loose = true; i = next; break }
          if (lines[next].search(/\S/) < marker.offset) break
          loose = true
          content.push('')
          i = next
        }
        var current = lines[i]
        if (current.search(/\S/) >= marker.offset) {
          content.push(current.slice(marker.offset))
        } else {
          // Unindented continuation text is allowed until a new block starts.
          if (listMarker(current) || /^(?:#{1,3}\s|&gt;)/.test(current) || displayPlaceholder.test(current.trim()) || tableAt(lines, i)) break
          content.push(current)
        }
        i++
      }
      items.push(renderLines(content, fileLinks, imageHosts, depth + 1))
    }
    var tag = first.ordered ? 'ol' : 'ul'
    var attr = first.ordered && first.start !== 1 ? ' start="' + first.start + '"' : ''
    return {
      html: '<' + tag + attr + '>' + items.map(function (item) {
        // Tight lists omit paragraph wrappers; nested block wrappers stay intact.
        if (!loose) item = item.replace(/^<p>([\s\S]*?)<\/p>/, '$1')
        return '<li>' + item + '</li>'
      }).join('') + '</' + tag + '>',
      next: i
    }
  }

  function renderLines(lines, fileLinks, imageHosts, depth = 0) {
    var html = ''
    var i = 0
    while (i < lines.length) {
      var line = lines[i]
      var t = line.trim()
      if (!t) { i++; continue }
      if (displayPlaceholder.test(t)) { html += t; i++; continue }
      var h = line.match(/^(#{1,3})\s+(.*)$/)
      if (h) {
        var level = h[1].length
        html += '<h' + level + '>' + inline(h[2], fileLinks, imageHosts) + '</h' + level + '>'
        i++
        continue
      }
      var table = tableAt(lines, i)
      if (table) {
        html += tableHtml(table, fileLinks, imageHosts)
        i = table.next
        continue
      }
      var q = line.match(/^&gt;\s?(.*)$/)
      if (q) {
        html += '<blockquote>' + inline(q[1], fileLinks, imageHosts) + '</blockquote>'
        i++
        continue
      }
      if (depth < 32 && listMarker(line)) {
        var list = listHtml(lines, i, fileLinks, imageHosts, depth)
        html += list.html
        i = list.next
        continue
      }
      var para = []
      while (i < lines.length) {
        var cur = lines[i]
        var ct = cur.trim()
        if (!ct || displayPlaceholder.test(ct)) break
        if (/^(#{1,3})\s+/.test(cur) || /^&gt;\s?/.test(cur) || (depth < 32 && listMarker(cur))) break
        para.push(inline(cur, fileLinks, imageHosts))
        i++
      }
      if (para.length) html += '<p>' + para.join('<br>') + '</p>'
      else {
        // A block-start check can match a line its full parser rejects. Keep
        // that escaped line as text and always advance instead of spinning.
        html += '<p>' + inline(line, fileLinks, imageHosts) + '</p>'
        i++
      }
    }
    return html
  }

  function codeHtml(code, options, language) {
    var pre = '<pre><code>' + escapeHtml(code) + '</code></pre>'
    return options?.copyCode && chatCopy()?.code ? chatCopy().code(code, language, { label: options.copyCodeLabel, scope: options.copyScope }) : pre
  }
  // Match complete fence lines so Markdown containing its own ``` blocks can
  // use a longer outer fence without splitting the content being copied.
  function fencedParts(raw) {
    var parts = [], cursor = 0, open = /^ {0,3}(`{3,}|~{3,})([^\n]*)(?:\n|$)/gm, match
    while ((match = open.exec(raw))) {
      if (match[1][0] === '`' && match[2].includes('`')) continue
      if (match.index > cursor) parts.push({ text: raw.slice(cursor, match.index) })
      var close = new RegExp('^ {0,3}' + match[1][0] + '{' + match[1].length + ',}[ \\t]*(?:\\n|$)', 'gm')
      close.lastIndex = open.lastIndex
      var end = close.exec(raw)
      var source = raw.slice(open.lastIndex, end ? end.index : raw.length).replace(/\n$/, '')
      var indent = match[0].match(/^ */)[0].length
      if (indent) source = source.replace(new RegExp('^ {0,' + indent + '}', 'gm'), '')
      parts.push({ code: source, info: match[2].trim(), closed: !!end })
      cursor = end ? close.lastIndex : raw.length
      open.lastIndex = cursor
      if (!end) break
    }
    if (cursor < raw.length) parts.push({ text: raw.slice(cursor) })
    return parts
  }
  function mdToHtml(text, options) {
    if (options?.imageLabel) imageLabel = String(options.imageLabel)
    var raw = String(text == null ? '' : text).replace(/\r\n?/g, '\n')
    var parts = fencedParts(raw)
    var out = ''
    for (var i = 0; i < parts.length; i++) {
      var part = parts[i]
      if (part.code !== undefined) {
        var code = part.code
        var language = part.info.toLowerCase()
        // Wait for the closing fence: streaming partial JSON stays readable as source.
        if (options?.richContent !== false && genui && part.closed && code.length <= 200000) {
          try {
            if (/^(?:dsh-ui|json dsh-ui|dsh-ui json)$/.test(language)) {
              out += genui.render(JSON.parse(code), { image: (src, alt) => genuiImageHtml(src, alt, options) }); continue
            }
            if (language === 'html' || language === 'htm') {
              out += genui.html(code) + '<details><summary>HTML / 源码</summary>' + codeHtml(code, options, language) + '</details>'; continue
            }
          } catch (_) { /* Invalid or over-budget specs remain source, never execute. */ }
        }
        // A language header belongs to the fence, not to the copied source.
        out += codeHtml(code, options, part.info.split(/\s+/)[0])
      } else {
        const protectedMath = protectMath(escapeHtml(part.text))
        const html = renderLines(protectedMath.text.split('\n').map(function (line) {
          return line.replace(/^[ \t]+/, function (indent) {
            var spaces = ''
            for (var j = 0; j < indent.length; j++) spaces += indent[j] === '\t' ? ' '.repeat(4 - spaces.length % 4) : ' '
            return spaces
          })
        }), options?.fileLinks === true, options?.imageHosts)
        // Placeholders only expand in text, never inside generated attributes.
        out += protectedMath.snippets.length ? html.replace(/<[^>]*>|\u0000(?:MATH|DISPLAY)(\d+)\u0000/g,
          (match, index) => index === undefined ? match : protectedMath.snippets[Number(index)]) : html
      }
    }
    return out
  }

  return mdToHtml
})
