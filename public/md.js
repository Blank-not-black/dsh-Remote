/* DSH Remote 轻量 Markdown 渲染器 · 零依赖
 * 用法: mdToHtml(text) -> HTML 字符串
 * 安全: 先 HTML 转义再转标记; 链接仅允许 http/https, 其余保留为纯文本。
 * 支持: 代码块 / 行内代码 / #~### 标题 / **粗体** / *斜体* / - 无序列表 /
 *       1. 有序列表 / > 引用 / GFM 表格 / [text](url) 链接 / 换行。
 *       常用 LaTeX 行内与独立公式，使用原生 MathML。
 * 同时支持浏览器全局 window.mdToHtml 与 Node CommonJS module.exports。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./genui.js'), require('./chat-files.js'), () => require('./chat-copy.js'))
  else root.mdToHtml = factory(root.DshGenUi, root.DshChatFiles, () => root.DshChatCopy)
})(typeof self !== 'undefined' ? self : this, function (genui, files, chatCopy) {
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


  const maxMathLength = 4096
  const mathSymbols = new Map(Object.entries({
    alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', theta: 'θ', lambda: 'λ',
    mu: 'μ', pi: 'π', rho: 'ρ', sigma: 'σ', phi: 'φ', omega: 'ω',
    Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Omega: 'Ω',
    times: '×', cdot: '⋅', div: '÷', pm: '±', le: '≤', leq: '≤', ge: '≥', geq: '≥',
    ne: '≠', neq: '≠', approx: '≈', to: '→', in: '∈', notin: '∉', infty: '∞',
    partial: '∂', sum: '∑', prod: '∏', int: '∫', ldots: '…', cdots: '⋯'
  }))
  const mathSpaces = new Map([['\\,', '0.167em'], ['\\:', '0.222em'], ['\\;', '0.278em'],
    ['\\ ', '0.333em'], ['\\quad', '1em'], ['\\qquad', '2em']])
  const mathFences = new Map([['\\{', '{'], ['\\}', '}'], ['\\langle', '⟨'], ['\\rangle', '⟩'],
    ['\\lvert', '|'], ['\\rvert', '|'], ['\\vert', '|'], ['\\|', '‖']])
  const mathSets = new Map(Object.entries({ C: 'ℂ', H: 'ℍ', N: 'ℕ', P: 'ℙ', Q: 'ℚ', R: 'ℝ', Z: 'ℤ' }))

  // A bounded TeX subset. Only fixed MathML elements and escaped token text become markup.
  function mathMarkup(source) {
    if (source.length > maxMathLength || !source.trim()) return null
    const tokens = decodeEntities(source).match(/\\(?:[A-Za-z]+|[\s\S])|\s+|[\s\S]/gu)
    const invalid = new Error('Unsupported math expression')
    let i = 0
    const element = (tag, text) => '<' + tag + '>' + text + '</' + tag + '>'
    const peek = () => {
      while (tokens[i] && /^\s/.test(tokens[i])) i++
      return tokens[i]
    }
    const take = () => { const token = peek(); i++; return token }

    function fence() {
      const token = take()
      if (token === '.') return ''
      const symbol = mathFences.get(token) || token
      if (!symbol || !'()[]{}|‖⟨⟩'.includes(symbol)) throw invalid
      return '<mo stretchy="true">' + symbol + '</mo>'
    }

    function atom(depth, single) {
      if (depth >= 32) throw invalid
      const token = take()
      if (!token) throw invalid
      if (token === '{') return element('mrow', row(depth + 1, '}'))
      if (token === '\\frac' || token === '\\dfrac' || token === '\\tfrac') {
        const style = token === '\\frac' ? '' : ' displaystyle="' + (token === '\\dfrac') + '"'
        return '<mfrac' + style + '>' + atom(depth + 1, true) + atom(depth + 1, true) + '</mfrac>'
      }
      if (token === '\\sqrt') {
        if (peek() !== '[') return element('msqrt', atom(depth + 1, true))
        take()
        const index = row(depth + 1, ']')
        return element('mroot', atom(depth + 1, true) + element('mrow', index))
      }
      if (token === '\\left') {
        const left = fence()
        return element('mrow', left + row(depth + 1, '\\right') + fence())
      }
      if (token === '\\mathbb') {
        const grouped = peek() === '{'
        if (grouped) take()
        const symbol = mathSets.get(take())
        if (!symbol || (grouped && take() !== '}')) throw invalid
        return element('mi', symbol)
      }
      if (/^\\(?:sin|cos|tan|cot|sec|csc|arcsin|arccos|arctan|log|ln|exp|lim|min|max)$/.test(token)) {
        return '<mi mathvariant="normal">' + token.slice(1) + '</mi>'
      }
      const symbol = mathSymbols.get(token.slice(1))
      if (token.startsWith('\\') && symbol) return element(/^\p{L}$/u.test(symbol) ? 'mi' : 'mo', symbol)
      const space = mathSpaces.get(token)
      if (space) return '<mspace width="' + space + '"></mspace>'
      if (/^\d$/.test(token)) {
        let number = token
        if (!single) {
          while (/^\d$/.test(tokens[i] || '') || (tokens[i] === '.' && /^\d$/.test(tokens[i + 1] || '') && !number.includes('.'))) {
            number += tokens[i++]
          }
        }
        return element('mn', number)
      }
      if (/^\p{L}$/u.test(token)) return element('mi', token)
      if (/^[+\-=<>*.,:;!?/()[\]|&%]$/.test(token)) return element('mo', escapeHtml(token === '-' ? '−' : token))
      if (/^\\[{}$%&_#]$/.test(token)) return element('mo', escapeHtml(token[1]))
      if (token === '\\|') return element('mo', '‖')
      throw invalid
    }

    function row(depth, end) {
      let html = ''
      while (peek() && peek() !== end) {
        const base = atom(depth, false)
        let sub = '', sup = ''
        while (peek() === '_' || peek() === '^') {
          const marker = take()
          if (marker === '_' && !sub) sub = atom(depth + 1, true)
          else if (marker === '^' && !sup) sup = atom(depth + 1, true)
          else throw invalid
        }
        const tag = sub ? (sup ? 'msubsup' : 'msub') : 'msup'
        html += sub || sup ? element(tag, base + sub + sup) : base
      }
      if (end && take() !== end) throw invalid
      return html
    }

    try { return element('mrow', row(0)) } catch (error) {
      if (error !== invalid) throw error
      return null
    }
  }

  let browserMath
  function supportsMath() {
    if (typeof document === 'undefined') return true
    if (browserMath !== undefined) return browserMath
    if (!document.body) return false
    const namespace = 'http://www.w3.org/1998/Math/MathML'
    const math = document.createElementNS(namespace, 'math')
    const space = document.createElementNS(namespace, 'mspace')
    space.setAttribute('width', '23px')
    math.setAttribute('style', 'position:absolute;visibility:hidden')
    math.appendChild(space)
    document.body.appendChild(math)
    browserMath = space.getBoundingClientRect().width > 0
    math.remove()
    return browserMath
  }

  const displayPlaceholder = /^\u0000DISPLAY\d+\u0000$/
  function protectMath(text) {
    const snippets = []
    if (!/[$\\\u0000]/.test(text)) return { text, snippets }
    // A NUL in the input is never an internal placeholder.
    const lines = text.replace(/\u0000/g, '&#0;').split('\n')
    const blocks = new Map()
    let start = -1, close
    for (let i = 0; i < lines.length; i++) {
      const marker = lines[i].trim()
      if (start >= 0 && marker === close) {
        blocks.set(start, i)
        start = -1
      } else if (marker === '$$' || marker === '\\[') {
        start = i
        close = marker === '$$' ? '$$' : '\\]'
      }
    }

    function save(source, original, display) {
      const markup = mathMarkup(source)
      const math = markup && supportsMath() ? '<math' + (display ? ' display="block"' : '') + '>' + markup + '</math>' : null
      const html = math || original
      snippets.push(display ? '<div class="md-math-block">' + html + '</div>' : html)
      return '\u0000' + (display ? 'DISPLAY' : 'MATH') + (snippets.length - 1) + '\u0000'
    }

    function protectInline(line) {
      // Inline code and link/image destinations take precedence over math delimiters.
      const inlineTokens = /`[^`]+`|!?\[[^[\]\n]*\]\([^) \n]*(?: [^)\n]*)?\)|\\[()]|\\[\s\S]|\$+/g
      let out = '', cursor = 0, opener
      for (const match of line.matchAll(inlineTokens)) {
        const marker = match[0]
        const at = match.index
        if (opener && ((marker === '\\)' && opener.marker === '\\(')
          || (marker === '$' && opener.marker === '$' && !/\s/.test(line[at - 1]) && !/\d/.test(line[at + 1] || '')))) {
          const end = at + marker.length
          out += line.slice(cursor, opener.at) + save(line.slice(opener.at + opener.marker.length, at), line.slice(opener.at, end), false)
          cursor = end
          opener = null
        } else if (marker === '\\(' || (marker === '$' && at + 1 < line.length && !/\s/.test(line[at + 1]))) {
          opener = { marker, at }
        } else if (!marker.startsWith('\\') || marker === '\\)') {
          opener = null
        }
      }
      return out + line.slice(cursor)
    }

    const protectedLines = []
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      const block = line.match(/^([ \t]*)(\$\$(?!\$)|\\\[)(.*)$/)
      if (block) {
        const end = blocks.get(i)
        const delimiter = block[2] === '$$' ? '$$' : '\\]'
        const after = block[3].trimEnd()
        if (end !== undefined) {
          const original = lines.slice(i, end + 1).join('\n').trim()
          protectedLines.push(block[1] + save(lines.slice(i + 1, end).join('\n'), original.replace(/\n/g, '<br>'), true))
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
