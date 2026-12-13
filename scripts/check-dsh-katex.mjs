import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const LOCAL_DIR = join(ROOT, 'public', 'vendor', 'katex')
const MAX_FILE_BYTES = 8 * 1024 * 1024
const MAX_TOTAL_BYTES = 24 * 1024 * 1024
const MAX_FILES = 16
const EVIDENCE_WINDOW = 900
const BINDING_WINDOW = 1200

const SEMVER = String.raw`(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?`
// KaTeX's export object starts with version immediately followed by render.
const LITERAL_REPORT = new RegExp(String.raw`\bversion\s*:\s*(["'])(${SEMVER})\1\s*,\s*render\s*:`, 'g')
const REFERENCE_REPORT = new RegExp(String.raw`\bversion\s*:\s*([A-Za-z_$][\w$]*)\s*,\s*render\s*:`, 'g')
const KATEX_FEATURES = [
  ['renderToString', /\brenderToString\s*:/],
  ['ParseError', /\bParseError\s*:/],
  ['SETTINGS_SCHEMA', /\bSETTINGS_SCHEMA\s*:/],
  ['__parse', /\b__parse\s*:/],
  ['__renderToDomTree', /\b__renderToDomTree\s*:/],
  ['__renderToHTMLTree', /\b__renderToHTMLTree\s*:/],
  ['__defineSymbol', /\b__defineSymbol\s*:/],
  ['__defineFunction', /\b__defineFunction\s*:/],
  ['__setFontMetrics', /\b__setFontMetrics\s*:/]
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
  const assignment = new RegExp(String.raw`(?:^|[,;{])\s*(?:(?:const|let|var)\s+)?${escaped}\s*=\s*(["'])(${SEMVER})\1`, 'gm')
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
  return [...versions]
}

function allowedFile(file) {
  return /^(?:vendor.*\.js|katex\.min\.js)$/i.test(basename(file))
}

async function candidateFiles(input) {
  if (/(^|[\\/])[^\\/]+\.asar(?:[\\/]|$)/i.test(input)) {
    throw new Error('不支持 asar 内路径；请使用公开发行包解出的 dist/assets 或 vendor*.js')
  }
  const info = await stat(input)
  if (info.isFile()) {
    if (!allowedFile(input)) throw new Error('只接受 dist/assets、vendor*.js 或 KaTeX 目录: ' + input)
    return [input]
  }
  if (!info.isDirectory()) throw new Error('不是文件或目录: ' + input)

  const entries = await readdir(input, { withFileTypes: true })
  const bundles = entries
    .filter(entry => entry.isFile() && /^vendor.*\.js$/i.test(entry.name))
    .map(entry => join(input, entry.name))
    .sort()
  if (bundles.length) return bundles

  for (const relative of ['katex.min.js', join('dist', 'katex.min.js')]) {
    const file = join(input, relative)
    try {
      if ((await stat(file)).isFile()) return [file]
    } catch { /* Try the next conventional location. */ }
  }
  throw new Error('目录中未找到 vendor*.js 或 katex.min.js: ' + input)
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
  const sources = await readCandidates(await candidateFiles(targetPath))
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
    console.error('用法: node scripts/check-dsh-katex.mjs <dist/assets|vendor*.js|katex-dir>')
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
