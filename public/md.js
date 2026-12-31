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

  function codeHtml(code, options, language, renderFence) {
    if (renderFence) {
      const html = renderFence(code, language.toLowerCase())
      if (html) return html
    }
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
    const renderFence = options?.filePreview && options.richContent !== false && !options.copyCode
      ? createFilePreview(escapeHtml, mathLanguage()) : null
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
              out += genui.html(code) + '<details><summary>HTML / 源码</summary>' + codeHtml(code, options, language, renderFence) + '</details>'; continue
            }
          } catch (_) { /* Invalid or over-budget specs remain source, never execute. */ }
        }
        // A language header belongs to the fence, not to the copied source.
        out += codeHtml(code, options, part.info.split(/\s+/)[0], part.closed && renderFence)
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

  // File-only fence rendering. Keep this in the existing asset so the relay needs no extra requests.
  const createFilePreview = (function () {
    const languages = new Map()
    function register(aliases, name, comments, words) {
      const keywords = new Set(words.split(' '))
      for (const alias of aliases.split(' ')) languages.set(alias, { name, comments, keywords })
    }
    const common = 'if else switch case break continue default for while do return try catch finally throw new class public private protected static void this const import export interface enum extends abstract super final implements typeof in instanceof as from async await yield let var function get set '
    register('js javascript jsx mjs cjs', 'JavaScript', '//', common + 'of delete debugger with')
    register('ts typescript tsx', 'TypeScript', '//', common + 'of delete type number boolean string any never unknown keyof readonly declare satisfies namespace')
    register('py python python3', 'Python', '#', 'and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case')
    register('c h', 'C', '//', 'auto break case char const continue default do double else enum extern float for if int long register return short signed sizeof static struct switch typedef union unsigned void volatile while')
    const types = 'int float double long short char string bool boolean byte unsigned struct namespace using auto virtual override operator template typedef sizeof include '
    register('cpp c++ cxx hpp', 'C++', '//', common + types + 'constexpr nullptr typename friend noexcept')
    register('cs csharp c#', 'C#', '//', common + types + 'readonly sealed partial record delegate out ref internal')
    register('java', 'Java', '//', common + types + 'package throws synchronized native record transient')
    register('kt kotlin kts', 'Kotlin', '//', common + 'val fun package when object suspend internal data override is by')
    register('go golang', 'Go', '//', 'break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var')
    register('rs rust', 'Rust', '//', 'as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while')
    register('sh shell bash zsh', 'Shell', '#', 'if then elif else fi for do done in while case esac export local function echo printf return exit set source cd')
    register('ps1 powershell pwsh', 'PowerShell', '#', 'if else elseif foreach for while in function return try catch finally param switch throw')
    register('sql', 'SQL', '--', 'select from insert into values update set delete create table index alter drop join left right inner outer on where and or not is as order by group having union all distinct asc desc offset limit case when then else end with between in like count sum avg primary key')
    register('json', 'JSON', '', '')
    register('jsonc', 'JSONC', '//', '')
    register('yaml yml', 'YAML', '#', '')
    register('css', 'CSS', '/*', '')
    register('xml svg', 'XML', '<!--', '')
    register('html htm', 'HTML', '<!--', '')

    // Sticky matching advances from a single cursor. Consume unfinished strings/comments
    // to the end, and cap the number of spans before constructing an oversized DOM.
    function highlight(code, spec, esc, budget) {
      const { name, comments, keywords } = spec
      const markup = comments === '<!--'
      const token = /[a-zA-Z_$][\w$]*|(?:0[xX][\da-fA-F]+|\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)|\s+|./sy
      let html = '', start = 0, inTag = false
      while (start < code.length) {
        let end, kind, ch = code[start]
        const block = (comments === '//' || comments === '--' || comments === '/*') && code.startsWith('/*', start)
        if (block || (markup && code.startsWith('<!--', start))) {
          const close = block ? '*/' : '-->'
          end = code.indexOf(close, start + (block ? 2 : 4))
          end = end < 0 ? code.length : end + close.length
          kind = 'comment'
        } else if (!markup && comments && comments !== '/*' && code.startsWith(comments, start)) {
          end = code.indexOf('\n', start)
          if (end < 0) end = code.length
          kind = 'comment'
        } else if ((!markup || inTag) && (ch === '"' || ch === "'" || ch === '`')) {
          const quote = name === 'Python' && code.startsWith(ch.repeat(3), start) ? ch.repeat(3) : ch
          end = start + quote.length
          while (end < code.length) {
            if (code.startsWith(quote, end)) { end += quote.length; break }
            if (code[end] === '\n' && quote.length === 1 && ch !== '`') break
            end += code[end] === '\\' ? 2 : 1
          }
          kind = name.startsWith('JSON') && code[end] === ':' ? 'key' : 'string'
        } else {
          token.lastIndex = start
          const word = token.exec(code)[0]
          end = token.lastIndex
          if (markup) {
            if (ch === '<') inTag = true
            if (inTag && /^[\w]/.test(word)) kind = /[</]/.test(code[start - 1]) ? 'keyword' : 'key'
            if (ch === '>') inTag = false
          } else if (/^\d/.test(word)) kind = 'number'
          else if (/^[a-zA-Z_$]/.test(word)) {
            const key = name === 'SQL' || name === 'PowerShell' ? word.toLowerCase() : word
            if (keywords.has(key)) kind = 'keyword'
            else if (/^(?:true|false|null|none|nil|undefined|NaN|Infinity)$/i.test(key)) kind = 'number'
            else if (code[end] === '(' || word[0] === '$' || (code[end] === ':' && (name === 'YAML' || name === 'CSS'))) kind = 'key'
          }
        }
        const text = esc(code.slice(start, end))
        if (kind && --budget.spans < 0) return null
        html += kind ? `<span class="mdp-${kind}">${text}</span>` : text
        start = end
      }
      return `<div class="mdp-block"><div class="mdp-caption">${spec.name}</div><pre tabindex="0"><code>${html}</code></pre></div>`
    }

    function check(ok) {
      if (!ok) throw new Error('Unsupported diagram or limit exceeded')
    }
    function label(value) {
      value = value.trim().replace(/^"([^"]*)"$/, '$1')
      check(value && value.length <= 100 && !value.includes('`'))
      return value
    }
    // Conservative width estimate for Latin and CJK text, independent of DOM/font loading.
    function width(value) {
      let total = 0
      for (const c of value) total += /[^\x00-\x7f]/.test(c) ? 15 : /[MW@]/.test(c) ? 13 : 8
      return total
    }
    function svg(w, h, body, title) {
      check(w <= 4600 && h <= 4600 && w * h <= 3000000)
      const fit = w <= 300 ? ' class="mdp-fit"' : ''
      return `<div class="mdp-scroll" tabindex="0"><svg role="img" aria-label="${title}"${fit} width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg></div>`
    }
    function box(x, y, w, h, radius = 8) {
      return `<rect class="mdp-node" x="${x-w/2}" y="${y-h/2}" width="${w}" height="${h}" rx="${radius}"/>`
    }
    function text(x, y, escaped, badge = false) {
      return `<text x="${x}" y="${y+5}"${badge ? ' class="mdp-badge"' : ''}>${escaped}</text>`
    }
    function link(points, style, arrow) {
      const [x,y] = points.at(-1), [px,py] = points.at(-2)
      const angle = Math.atan2(y-py, x-px) * 180 / Math.PI
      const head = arrow === 'open' ? 'M-8 -4L0 0L-8 4' : 'M-9 -4L0 0L-9 4Z'
      return `<polyline class="mdp-edge ${style}" points="${points.join(' ')}"/>` +
        (arrow ? `<path class="mdp-${arrow}" transform="translate(${x} ${y}) rotate(${angle})" d="${head}"/>` : '')
    }

    // Lay out ranks along the flow axis. Ignore DFS back edges for ranking only,
    // then draw them (and long edges) in separate lanes outside the nodes.
    function layout(nodes, edges, dir, esc, title) {
      check(nodes.size && nodes.size <= 40 && edges.length <= 64)
      const horizontal = dir === 'LR' || dir === 'RL'
      const reverse = dir === 'BT' || dir === 'RL'
      const order = []
      function visit(node) {
        node.active = true
        for (const edge of edges) {
          if (edge.from !== node) continue
          edge.back = edge.to.active
          if (!edge.to.visited && !edge.back) visit(edge.to)
        }
        node.active = false
        node.visited = true
        order.push(node)
      }
      for (const node of nodes.values()) if (!node.visited) visit(node)
      for (const node of order.reverse()) {
        for (const e of edges) if (e.from === node && !e.back) e.to.rank = Math.max(e.to.rank, node.rank + 1)
      }
      const ranks = []
      for (const n of nodes.values()) {
        const w = width(n.name) + 26
        n.w = Math.max(72, w)
        n.h = 40
        if (n.shape === 'diamond') { n.w = Math.max(96, w * 1.45); n.h = 68 }
        if (n.shape === 'circle') n.h = n.w = Math.max(48, w)
        if (n.shape === 'start' || n.shape === 'end') n.h = n.w = 20
        n.depth = horizontal ? n.w : n.h
        n.span = horizontal ? n.h : n.w
        ;(ranks[n.rank] ||= []).push(n)
      }
      // Keep sibling labels apart even when a short node has a longer incoming label.
      for (const edge of edges) {
        if (horizontal || !edge.label) continue
        for (const n of [edge.from, edge.to]) n.span = Math.max(n.span, width(edge.label) + 16)
      }
      const gap = horizontal ? Math.max(46, ...edges.map(e => width(e.label) + 24)) : 46
      const breadths = ranks.map(row => row.reduce((s,n) => s + n.span + 24, -24))
      const breadth = Math.max(...breadths) + 32
      let length = 32
      ranks.forEach((row, i) => {
        const depth = Math.max(...row.map(n => n.depth))
        let side = (breadth - breadths[i]) / 2
        for (const n of row) {
          n.u = length + depth / 2
          n.v = side + n.span / 2
          side += n.span + 24
        }
        length += depth + gap
      })
      length -= gap - 32
      const point = (u,v) => {
        if (reverse) u = length - u
        return horizontal ? [u,v] : [v,u]
      }
      let outer = breadth, lines = '', labels = '', shapes = ''
      const direct = new Set()
      for (const {from:a, to:b, label, style, arrow} of edges) {
        const s = a.u + a.depth/2, t = b.u - b.depth/2
        const pair = [a.u,a.v,b.u,b.v].join(',')
        let route, middle
        if (b.rank === a.rank + 1 && !direct.has(pair)) {
          direct.add(pair)
          route = [point(s,a.v), point(t,b.v)]
          middle = point((s+t)/2, (a.v+b.v)/2)
        } else {
          const lane = outer + (horizontal ? 14 : width(label)/2 + 6)
          outer = lane + (horizontal ? 18 : width(label)/2 + 10)
          route = [point(s,a.v), point(s+15,a.v), point(s+15,lane), point(t-15,lane), point(t-15,b.v), point(t,b.v)]
          middle = point((s+t)/2,lane)
        }
        lines += link(route, style, arrow)
        if (label) labels += text(middle[0], middle[1], esc(label), true)
      }
      for (const n of nodes.values()) {
        const [x,y] = point(n.u,n.v)
        if (n.shape === 'diamond') {
          shapes += `<polygon class="mdp-decision" points="${x},${y-n.h/2} ${x+n.w/2},${y} ${x},${y+n.h/2} ${x-n.w/2},${y}"/>`
        } else if (n.shape === 'start' || n.shape === 'end') {
          if (n.shape === 'end') shapes += box(x,y,20,20,10)
          shapes += `<circle cx="${x}" cy="${y}" r="${n.shape === 'end' ? 6 : 10}" class="mdp-head"/>`
          continue
        } else {
          const radius = n.shape === 'rect' ? 4 : n.shape === 'rounded' ? 11 : n.h/2
          shapes += box(x,y,n.w,n.h,radius)
        }
        shapes += text(x,y,esc(n.name))
      }
      return svg(horizontal ? length : outer, horizontal ? outer : length, lines + labels + shapes, title)
    }

    function graph(lines, direction, state, esc, title) {
      const nodes = new Map(), edges = []
      function node(id, shape, name) {
        if (!nodes.has(id)) nodes.set(id, { name:label(id), shape:state ? 'rounded' : 'rect', rank:0 })
        const n = nodes.get(id)
        if (shape) { n.shape = shape; n.name = label(name) }
        return n
      }
      for (let line of lines) {
        check(line.length <= 500)
        if (state) {
          const dir = /^direction\s+(LR|RL|TB|BT|TD)$/.exec(line)
          if (dir) { direction = dir[1]; continue }
          const alias = /^state\s+"([^"]+)"\s+as\s+([\w\u0080-\uffff]+)$/.exec(line)
          if (alias) { node(alias[2], 'rounded', alias[1]); continue }
          const step = /^(\[\*\]|[\w\u0080-\uffff]+)\s*-->\s*(\[\*\]|[\w\u0080-\uffff]+)(?:\s*:\s*(.+))?$/.exec(line)
          check(step)
          const from = step[1] === '[*]' ? node(':start', 'start', '*') : node(step[1])
          const to = step[2] === '[*]' ? node(':end', 'end', '*') : node(step[2])
          edges.push({ from, to, label:step[3] ? label(step[3]) : '', style:'', arrow:'head' })
          continue
        }
        function take(pattern) {
          const m = pattern.exec(line)
          if (m) line = line.slice(m[0].length).trimStart()
          return m
        }
        function readNode() {
          const id = take(/^[\w\u0080-\uffff]+(?:-[\w\u0080-\uffff]+)*/)
          check(id && !/^(?:end|subgraph|click|style|classDef|class|linkStyle|direction)$/.test(id[0]))
          const shape = take(/^(\(\[|\(\(|\[|\{|\()/)
          if (!shape) return node(id[0])
          const [close, kind] = { '([':['])','pill'], '((':['))','circle'], '[':[']','rect'], '{':['}','diamond'], '(':[')','rounded'] }[shape[0]]
          const quoted = take(/^"([^"]+)"/)
          const end = line.indexOf(close)
          check(end >= 0)
          const name = quoted ? quoted[1] : line.slice(0, end)
          if (!quoted) {
            check(!/[[\](){}"]/.test(name))
            line = line.slice(name.length)
          }
          check(line.startsWith(close))
          line = line.slice(close.length).trimStart()
          return node(id[0],kind,name)
        }
        function group() {
          const list = [readNode()]
          while (take(/^&/)) list.push(readNode())
          return list
        }
        let sources = group()
        while (line) {
          const edge = take(/^(-->|---|==>|-\.->|-\.-|===)/) || take(/^(--)\s*([^-]+?)\s*-->/)
          check(edge)
          const name = edge[2] || take(/^\|([^|]+)\|/)?.[1]
          const targets = group()
          const style = edge[1].includes('.') ? 'mdp-dashed' : edge[1][0] === '=' ? 'mdp-thick' : ''
          const arrow = edge[1].endsWith('>') || edge[2] ? 'head' : ''
          check(edges.length + sources.length * targets.length <= 64)
          for (const from of sources) for (const to of targets) {
            edges.push({ from, to, style, arrow, label:name ? label(name) : '' })
          }
          sources = targets
        }
      }
      return layout(nodes,edges,direction,esc,title)
    }

    function sequence(lines, esc, title) {
      const people = new Map(), events = []
      function actor(id) {
        if (!people.has(id)) people.set(id, { index:people.size, name:label(id) })
        return people.get(id)
      }
      let number = 0
      for (const line of lines) {
        if (line === 'autonumber') { number = 1; continue }
        const alias = /^(?:participant|actor)\s+([\w\u0080-\uffff]+)(?:\s+as\s+(.+))?$/.exec(line)
        if (alias) { actor(alias[1]).name = label(alias[2] || alias[1]); continue }
        const note = /^Note\s+over\s+([\w\u0080-\uffff]+)(?:\s*,\s*([\w\u0080-\uffff]+))?\s*:\s*(.+)$/i.exec(line)
        if (note) {
          events.push({ from:actor(note[1]), to:actor(note[2] || note[1]), name:label(note[3]), note:true })
          continue
        }
        const message = /^([\w\u0080-\uffff]+)\s*(--?>>?)\s*([\w\u0080-\uffff]+)\s*:\s*(.+)$/.exec(line)
        check(message)
        events.push({ from:actor(message[1]), to:actor(message[3]), name:(number ? number++ + '. ' : '') + label(message[4]),
          style:message[2].startsWith('--') ? 'mdp-dashed' : '', arrow:message[2].endsWith('>>') ? 'head' : 'open' })
      }
      check(people.size > 0 && people.size <= 12 && events.length > 0 && events.length <= 60)
      const step = Math.max(118, ...Array.from(people.values(), a => width(a.name) + 46), ...events.map(e => width(e.name) + 38))
      const x = a => step * (a.index + 0.5)
      let body = '', y = 60, w = step * people.size
      for (const e of events) {
        const a = x(e.from), b = x(e.to)
        if (e.note) {
          body += box((a+b)/2,y+20,width(e.name)+22,34) + text((a+b)/2,y+20,esc(e.name))
          y += 50
        } else if (a === b) {
          const end = a + width(e.name) + 20
          w = Math.max(w,end + 16)
          body += text((a+end)/2,y+11,esc(e.name),true) + link([[a,y+26],[end,y+26],[end,y+48],[a,y+48]],e.style,e.arrow)
          y += 62
        } else {
          body += text((a+b)/2,y+12,esc(e.name),true) + link([[a,y+29],[b,y+29]],e.style,e.arrow)
          y += 48
        }
      }
      let lanes = ''
      for (const a of people.values()) {
        lanes += link([[x(a),52],[x(a),y]],'mdp-lifeline','')
        lanes += box(x(a),32,Math.max(90,width(a.name)+24),40) + text(x(a),32,esc(a.name))
      }
      return svg(w,y+10,lanes+body,title)
    }

    function pie(lines, heading, esc, title) {
      if (!heading && /^title\s+/.test(lines[0])) heading = lines.shift().slice(6).trim()
      const colors = ['#4784ce','#e38c44','#319b89','#ac7acd','#dc687c','#8e9c48','#6082a4','#bc765e','#54a8c6','#8a79d3']
      check(lines.length && lines.length <= colors.length)
      const parts = lines.map(line => {
        const m = /^"([^"]+)"\s*:\s*(\d+(?:\.\d+)?)$/.exec(line)
        check(m)
        return { name:esc(label(m[1])), value:Number(m[2]) }
      })
      const sum = parts.reduce((s,p) => s+p.value,0)
      check(Number.isFinite(sum) && sum > 0)
      let offset = 0, rings = '', list = ''
      parts.forEach(({name,value},i) => {
        const pct = value / sum * 100
        rings += `<circle cx="88" cy="88" r="42" stroke="${colors[i]}" stroke-width="84" fill="none" pathLength="100" stroke-dasharray="${pct} ${100-pct}" stroke-dashoffset="${-offset}" transform="rotate(-90 88 88)"/>`
        list += `<li><svg width="10" height="10" aria-hidden="true"><circle cx="5" cy="5" r="5" fill="${colors[i]}"/></svg>${name}<b>${value} · ${pct.toFixed(1)}%</b></li>`
        offset += pct
      })
      return (heading ? `<strong>${esc(label(heading))}</strong>` : '') +
        `<div class="mdp-pie">${svg(176,176,rings,title)}<ul>${list}</ul></div>`
    }

    function diagram(code, esc, en) {
      check(code.length <= 8192 && !code.includes('%%{'))
      const lines = code.split('\n').map(s => s.trim()).filter(s => s && !s.startsWith('%%'))
      check(lines.length && lines.length <= 100)
      const flow = /^(?:flowchart|graph)\s+(TD|TB|BT|LR|RL)\s*(?:;|$)/.exec(lines[0])
      if (flow) {
        const statements = lines.join('\n').slice(flow[0].length).split(/[;\n]/).map(s => s.trim()).filter(Boolean)
        return graph(statements,flow[1],false,esc,en ? 'Flowchart' : '流程图')
      }
      const type = lines.shift()
      if (/^stateDiagram(?:-v2)?$/.test(type)) return graph(lines,'TB',true,esc,en ? 'State diagram' : '状态图')
      if (type === 'sequenceDiagram') return sequence(lines,esc,en ? 'Sequence diagram' : '时序图')
      const header = /^pie(?:\s+showData)?(?:\s+title\s+(.+))?$/.exec(type)
      check(header)
      return pie(lines,header[1],esc,en ? 'Pie chart' : '饼图')
    }

    function create(esc, lang) {
      const en = lang === 'en'
      const budget = { spans:12000 }
      let diagrams = 16, chars = 131072, blocks = 120
      return (code, language) => {
        if (language === 'mermaid') {
          if (--diagrams < 0) return null
          const source = `<pre tabindex="0"><code>${esc(code)}</code></pre>`
          try {
            const chart = diagram(code,esc,en)
            return `<figure class="mdp-block mdp-chart">${chart}<details><summary>Mermaid · ${en ? 'Source' : '源码'}</summary>${source}</details></figure>`
          } catch {
            return `<div class="mdp-block"><div class="mdp-caption">Mermaid · ${en ? 'Unable to render, showing source' : '无法绘制，已显示源码'}</div>${source}</div>`
          }
        }
        const spec = languages.get(language)
        if (!spec || code.length > 32768 || --blocks < 0 || (chars -= code.length) < 0 || budget.spans <= 0) return null
        return highlight(code,spec,esc,budget)
      }
    }
    return create
  })()

  return mdToHtml
})
