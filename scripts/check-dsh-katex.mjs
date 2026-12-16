import { createHash } from 'node:crypto'
import { lstat, open, readdir, readFile, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const LOCAL_DIR = join(ROOT, 'public', 'vendor', 'katex')
const MAX_FILE_BYTES = 8 * 1024 * 1024
const MAX_TOTAL_BYTES = 24 * 1024 * 1024
const MAX_FILES = 16
const MAX_ASAR_HEADER_BYTES = 8 * 1024 * 1024
const EVIDENCE_WINDOW = 900
const BINDING_WINDOW = 1200
// Desktop <= 0.2.2-rc.5 ships KaTeX in the web-frontend vendor bundle.
const ASAR_VENDOR_PARTS = ['dsh', 'node_modules', '@deepseek-ai', 'dsh-web-frontend', 'dist', 'assets']
// Desktop >= 0.3.0-rc.1 bundles KaTeX into the UI primitives client entry.
const ASAR_CLIENT_PARTS = ['dsh', 'node_modules', '@deepseek-ai', 'dsh-client-ui-primitives', 'lib']
const ASAR_CLIENT_FILE = 'client.js'

const SEMVER = String.raw`(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?`
// KaTeX's export object starts with version immediately followed by render.
const LITERAL_REPORT = new RegExp(String.raw`\bversion\s*:\s*(["'])(${SEMVER})\1\s*,\s*render\s*:`, 'g')
const REFERENCE_REPORT = new RegExp(String.raw`\bversion\s*:\s*([A-Za-z_$][\w$]*)\s*,\s*render\s*:`, 'g')
// Minified bundles keep the export object as shorthand properties.
const SHORTHAND_REPORT = /\bversion\s*,\s*render\s*[,:]/g
const KATEX_FEATURES = [
  ['renderToString', /\brenderToString\s*[,}:]/],
  ['ParseError', /\bParseError\s*[,}:]/],
  ['SETTINGS_SCHEMA', /\bSETTINGS_SCHEMA\s*[,}:]/],
  ['__parse', /\b__parse\s*[,}:]/],
  ['__renderToDomTree', /\b__renderToDomTree\s*[,}:]/],
  ['__renderToHTMLTree', /\b__renderToHTMLTree\s*[,}:]/],
  ['__defineSymbol', /\b__defineSymbol\s*[,}:]/],
  ['__defineFunction', /\b__defineFunction\s*[,}:]/],
  ['__setFontMetrics', /\b__setFontMetrics\s*[,}:]/]
]

function isPropertyStart(source, index) {
  let before = index - 1
  while (before >= 0 && /\s/.test(source[before])) before--
  return source[before] === '{' || source[before] === ','
}

function hasRendererEvidence(source, index) {
  const window = source.slice(index, index + EVIDENCE_WINDOW)
  const features = KATEX_FEATURES.filter(([, pattern]) => pattern.test(window)).map(([name]) => name)
  return features.includes('renderToString') && features.includes('ParseError') &&
    (features.includes('SETTINGS_SCHEMA') || features.includes('__parse') || features.includes('__renderToDomTree')) &&
    features.length >= 4
}

function boundVersion(source, index, identifier) {
  const escaped = identifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const assignment = new RegExp(String.raw`(?:^|[,;{])\s*(?:(?:const|let|var)\s+)?${escaped}\s*=\s*(["'\x60])(${SEMVER})\1`, 'gm')
  const window = source.slice(Math.max(0, index - BINDING_WINDOW), index)
  let found = null
  for (const match of window.matchAll(assignment)) found = match
  return found ? found[2] : null
}

export function extractKatexVersions(source) {
  if (typeof source !== 'string') throw new TypeError('KaTeX source must be a string')
  const versions = new Set()
  for (const match of source.matchAll(LITERAL_REPORT)) {
    // A property, not a bare version string or another library's metadata object.
    if (isPropertyStart(source, match.index) && hasRendererEvidence(source, match.index)) versions.add(match[2])
  }
  for (const match of source.matchAll(REFERENCE_REPORT)) {
    if (!isPropertyStart(source, match.index) || !hasRendererEvidence(source, match.index)) continue
    const version = boundVersion(source, match.index, match[1])
    if (version) versions.add(version)
  }
  for (const match of source.matchAll(SHORTHAND_REPORT)) {
    // `{version,render,...}` still needs a nearby semver binding and renderer evidence;
    // the stylesheet's `.katex-version:after{content:"x.y.z"}` never qualifies.
    if (!isPropertyStart(source, match.index) || !hasRendererEvidence(source, match.index)) continue
    const version = boundVersion(source, match.index, 'version')
    if (version) versions.add(version)
  }
  return [...versions]
}

function asarUnknown(message) {
  const error = new Error(message)
  error.code = 'KATEX_ASAR_UNKNOWN'
  return error
}

async function readExact(handle, buffer, position) {
  let offset = 0
  while (offset < buffer.length) {
    const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, position + offset)
    if (!bytesRead) throw asarUnknown('app.asar 读取不完整')
    offset += bytesRead
  }
}

function filesIn(node) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return null
  const files = node.files
  return files && typeof files === 'object' && !Array.isArray(files) ? files : null
}

function targetFiles(header, parts) {
  let node = { files: header?.files }
  for (const part of parts) {
    if (!node || typeof node !== 'object' || Array.isArray(node) || node.unpacked === true || Object.hasOwn(node, 'link')) {
      throw asarUnknown('app.asar 目标路径含链接或结构不明确')
    }
    const files = filesIn(node)
    if (!files) throw asarUnknown('app.asar 目标路径结构不明确')
    if (!Object.hasOwn(files, part)) return null
    node = files[part]
  }
  if (!node || typeof node !== 'object' || Array.isArray(node) || node.unpacked === true ||
    Object.hasOwn(node, 'link') || !filesIn(node)) {
    throw asarUnknown('app.asar 公开前端目标目录结构不明确')
  }
  return filesIn(node)
}

function asarTargets(header) {
  const layouts = [
    { parts: ASAR_VENDOR_PARTS, match: name => /^vendor.*\.js$/i.test(name) },
    { parts: ASAR_CLIENT_PARTS, match: name => name === ASAR_CLIENT_FILE }
  ]
  const targets = []
  for (const layout of layouts) {
    const files = targetFiles(header, layout.parts)
    if (!files) continue
    for (const [name, entry] of Object.entries(files)) {
      if (layout.match(name)) targets.push({ file: name, entry })
    }
  }
  if (!targets.length) {
    throw asarUnknown('app.asar 目标路径未找到 vendor*.js 或 @deepseek-ai/dsh-client-ui-primitives/lib/client.js')
  }
  if (targets.length > MAX_FILES) throw asarUnknown(`app.asar 目标文件超过 ${MAX_FILES} 个`)
  return targets
}

async function readAsar(input) {
  const info = await lstat(input)
  if (!info.isFile()) throw asarUnknown('app.asar 必须是普通文件，拒绝链接或其他类型')
  if (info.size < 16) throw asarUnknown('app.asar 头不完整')

  const handle = await open(input, 'r')
  try {
    const prefix = Buffer.alloc(16)
    await readExact(handle, prefix, 0)
    if (prefix.readUInt32LE(0) !== 4) throw asarUnknown('app.asar 头部结构不明确')
    const dataStart = 8 + prefix.readUInt32LE(4)
    const jsonSize = prefix.readUInt32LE(12)
    if (jsonSize < 2 || jsonSize > MAX_ASAR_HEADER_BYTES) throw asarUnknown('app.asar 头大小超出限制')
    const headerEnd = 16 + jsonSize
    const padding = dataStart - headerEnd
    if (padding < 0 || padding > 3 || dataStart > info.size) throw asarUnknown('app.asar 头部长度或偏移非法')
    if (padding) {
      const bytes = Buffer.alloc(padding)
      await readExact(handle, bytes, headerEnd)
      if (bytes.some(Boolean)) throw asarUnknown('app.asar 头部填充非法')
    }

    const bytes = Buffer.alloc(jsonSize)
    await readExact(handle, bytes, 16)
    let header
    try {
      header = JSON.parse(bytes.toString('utf8'))
    } catch {
      throw asarUnknown('app.asar 头 JSON 无效')
    }

    const targets = asarTargets(header)

    let total = 0
    const sources = []
    for (const { file: name, entry } of targets) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry) || Object.hasOwn(entry, 'files')) {
        throw asarUnknown('app.asar 目标条目结构不明确: ' + name)
      }
      if (Object.hasOwn(entry, 'link')) throw asarUnknown('app.asar 目标条目是链接: ' + name)
      if (entry.unpacked === true) throw asarUnknown('app.asar 目标条目为 unpacked: ' + name)
      if (!Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > MAX_FILE_BYTES) {
        throw asarUnknown('app.asar 目标条目大小非法或超限: ' + name)
      }
      if (typeof entry.offset !== 'string' || !/^(?:0|[1-9]\d*)$/.test(entry.offset)) {
        throw asarUnknown('app.asar 目标条目偏移格式非法: ' + name)
      }
      const offset = Number(entry.offset)
      const start = dataStart + offset
      const end = start + entry.size
      if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
        start < dataStart || end > info.size) {
        throw asarUnknown('app.asar 目标条目偏移越界: ' + name)
      }
      total += entry.size
      if (total > MAX_TOTAL_BYTES) throw asarUnknown(`app.asar 目标文件合计超过 ${MAX_TOTAL_BYTES} 字节`)
      const content = Buffer.alloc(entry.size)
      await readExact(handle, content, start)
      const integrity = entry.integrity
      if (!integrity || integrity.algorithm !== 'SHA256' || typeof integrity.hash !== 'string' ||
        !/^[0-9a-f]{64}$/i.test(integrity.hash)) {
        throw asarUnknown('app.asar 目标条目完整性信息不明确: ' + name)
      }
      const digest = createHash('sha256').update(content).digest('hex')
      if (digest !== integrity.hash.toLowerCase()) throw asarUnknown('app.asar 目标条目完整性校验失败: ' + name)
      sources.push({ file: name, source: content.toString('utf8') })
    }
    return sources
  } finally {
    await handle.close()
  }
}

function allowedFile(file) {
  return /^(?:vendor.*\.js|client\.js|katex\.min\.js)$/i.test(basename(file))
}

async function inputSources(input) {
  if (basename(input).toLowerCase() === 'app.asar') return readAsar(input)
  if (/\.asar(?:[\\/]|$)/i.test(input)) throw new Error('只接受 app.asar 文件本身；不支持 asar 内路径')
  return readCandidates(await candidateFiles(input))
}

async function candidateFiles(input) {
  const info = await stat(input)
  if (info.isFile()) {
    if (!allowedFile(input)) throw new Error('只接受 dist/assets、vendor*.js、client.js 或 KaTeX 目录: ' + input)
    return [input]
  }
  if (!info.isDirectory()) throw new Error('不是文件或目录: ' + input)

  const entries = await readdir(input, { withFileTypes: true })
  const bundles = entries
    .filter(entry => entry.isFile() && /^vendor.*\.js$/i.test(entry.name))
    .map(entry => join(input, entry.name))
    .sort()
  if (bundles.length) return bundles

  for (const relative of ['katex.min.js', join('dist', 'katex.min.js'), 'client.js', join('lib', 'client.js')]) {
    const file = join(input, relative)
    try {
      if ((await stat(file)).isFile()) return [file]
    } catch { /* Try the next conventional location. */ }
  }
  throw new Error('目录中未找到 vendor*.js、katex.min.js 或 client.js: ' + input)
}

async function readCandidates(files) {
  if (files.length > MAX_FILES) throw new Error(`候选文件超过 ${MAX_FILES} 个，拒绝继续读取`)
  let total = 0
  const sources = []
  for (const file of files) {
    const info = await stat(file)
    if (!info.isFile()) throw new Error('不是普通文件: ' + file)
    if (info.size > MAX_FILE_BYTES) throw new Error(`文件超过 ${MAX_FILE_BYTES} 字节读取上限: ${file}`)
    total += info.size
    if (total > MAX_TOTAL_BYTES) throw new Error(`候选文件合计超过 ${MAX_TOTAL_BYTES} 字节读取上限`)
    const source = await readFile(file, 'utf8')
    if (Buffer.byteLength(source, 'utf8') > MAX_FILE_BYTES) throw new Error('文件读取后超过大小上限: ' + file)
    sources.push({ file, source })
  }
  return sources
}

async function localKatex() {
  const file = join(LOCAL_DIR, 'katex.min.js')
  const [source] = await readCandidates([file])
  const versions = extractKatexVersions(source.source)
  if (versions.length !== 1) throw new Error('无法从内置 katex.min.js 确认唯一 KaTeX 版本')
  return { version: versions[0], file }
}

export async function checkKatex(input) {
  const targetPath = resolve(input)
  const current = await localKatex()
  let sources
  try {
    sources = await inputSources(targetPath)
  } catch (error) {
    if (error.code === 'KATEX_ASAR_UNKNOWN') {
      return { current, target: null, status: 'unknown', reason: error.message, versions: [], files: [] }
    }
    throw error
  }
  const matches = []
  for (const { file, source } of sources) {
    for (const version of extractKatexVersions(source)) matches.push({ version, file })
  }
  const versions = [...new Set(matches.map(match => match.version))]
  const files = [...new Set(matches.map(match => match.file))]
  if (versions.length === 1) {
    const status = versions[0] === current.version ? 'same' : 'different'
    return { current, target: versions[0], status, versions, files }
  }
  const reason = versions.length > 1
    ? '检出多个 KaTeX 版本: ' + versions.join(', ')
    : '未发现 KaTeX 导出对象'
  return { current, target: null, status: 'unknown', reason, versions, files }
}

function displayFiles(files) {
  const names = [...new Set(files.map(file => basename(file)))]
  return names.length > 3 ? names.slice(0, 3).join(', ') + ` 等 ${names.length} 个` : names.join(', ')
}

async function runCli() {
  const input = process.argv[2]
  if (!input || process.argv.length > 3) {
    console.error('用法: node scripts/check-dsh-katex.mjs <dist/assets|vendor*.js|client.js|app.asar>')
    process.exitCode = 2
    return
  }
  try {
    const result = await checkKatex(input)
    console.log(`内置 KaTeX: ${result.current.version}（${basename(result.current.file)}）`)
    if (result.status === 'unknown') {
      console.log(`目标 KaTeX: 未知（${result.reason}）`)
      console.log('结果: 未知；未修改任何文件')
      process.exitCode = 2
      return
    }
    console.log(`目标 KaTeX: ${result.target}（${displayFiles(result.files)}）`)
    if (result.status === 'same') {
      console.log('结果: 相同；未修改任何文件')
      return
    }
    console.log('结果: 不同；未修改任何文件')
    process.exitCode = 1
  } catch (error) {
    console.error('check-dsh-katex: ' + error.message)
    process.exitCode = 2
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await runCli()
