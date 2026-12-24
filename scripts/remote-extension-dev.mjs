#!/usr/bin/env node
/**
 * DSH Remote 扩展开发 CLI（薄入口）：静态校验、夹具列表、自包含离线预览。
 * 具体逻辑在 packages/plugin/remote-extension-dev.mjs；本文件只处理参数、中文输出与 fs/promises 写文件。
 */
import { mkdir, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_FIXTURE,
  createPreviewHtml,
  listFixtures,
  loadExtensionBundle,
  validateExtensionBundle,
} from '../packages/plugin/remote-extension-dev.mjs'

const COMMAND = 'node scripts/remote-extension-dev.mjs'
const EXIT_OK = 0
const EXIT_FAILURE = 1
const EXIT_USAGE = 2

const HELP_TEXT = `DSH Remote 扩展开发工具（Remote UI v1 · 0.10.1 实验）

用法：
  ${COMMAND} <命令> <bundleDir> [选项]

命令：
  validate <bundleDir> [--json]
      静态校验 remote/manifest.json、remote/overview.json 与 fixtures/*.json。
      只读取 JSON，不导入或执行 remote/actions.js，也不执行夹具中的任何内容。
  preview <bundleDir> [--fixture <name>] [--out <file>]
      读取真实 public/remote-extensions.js 与 public/remote-extensions.css，生成自包含离线预览 HTML。
      默认夹具 normal；省略 --out 时写入当前目录的 remote-extension-preview-<fixture>.html。
  fixtures <bundleDir>
      列出可用夹具、标题与说明。
  --help, -h
      显示本帮助。

选项：
  --json               仅 validate：以 JSON 输出 { ok, errors, warnings }（失败时同样输出，退出码仍为 1）
  --fixture <name>     仅 preview：normal / empty / loading / error / denied 等，或自定义夹具名
  --out <file>         仅 preview：输出 HTML 路径；父目录不存在时会自动创建
  --help, -h           显示帮助
  也可用 --fixture=name、--out=file 形式。

退出码：
  0  成功（校验通过、预览已生成或夹具列表已输出）
  1  校验未通过、目录或夹具缺失、预览生成/写入失败
  2  命令或参数用法错误（含无参数、未知命令、未知选项）

校验输出：
  errors / warnings 每项为 { file, field, code, message }。
  file 是相对扩展目录的路径（如 remote/overview.json、fixtures/normal.json），field 是该文件内的字段路径（$ 表示整个文件）。

离线预览说明：
  生成的页面内调用真实渲染器的 DshRemoteExtensions.mount({ mode: 'preview', page: <合成快照>, ... })。
  页面明确标注“离线预览 · 未连接主机”；按钮只生成模拟回执，不连接主机、不读取真实数据、不发送网络请求。
  预览成功 ≠ 主机已注册 ≠ 设备已授权 ≠ 真实操作已完成。

示例：
  ${COMMAND} validate examples/remote-extensions/host-monitor
  ${COMMAND} validate examples/remote-extensions/host-monitor --json
  ${COMMAND} fixtures examples/remote-extensions/host-monitor
  ${COMMAND} preview examples/remote-extensions/host-monitor --fixture normal --out ./preview-normal.html
  ${COMMAND} preview examples/remote-extensions/host-monitor --fixture error --out ./preview-error.html
`

class UsageError extends Error {}

function parseOptions(args, { values = [], flags = [] } = {}) {
  const valueSet = new Set(values)
  const flagSet = new Set(flags)
  const options = {}
  const positionals = []
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '--help' || arg === '-h') {
      options.help = true
      continue
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=')
      const name = eq >= 0 ? arg.slice(0, eq) : arg
      if (valueSet.has(name)) {
        let value
        if (eq >= 0) value = arg.slice(eq + 1)
        else {
          const next = args[index + 1]
          if (next === undefined || next.startsWith('--')) throw new UsageError(`选项 ${name} 需要一个值。`)
          value = next
          index += 1
        }
        if (value === '') throw new UsageError(`选项 ${name} 需要一个非空值。`)
        options[name.slice(2)] = value
        continue
      }
      if (flagSet.has(name)) {
        if (eq >= 0) throw new UsageError(`选项 ${name} 不接受值。`)
        options[name.slice(2)] = true
        continue
      }
      throw new UsageError(`未知选项：${name}`)
    }
    if (arg.startsWith('-') && arg !== '-') throw new UsageError(`未知选项：${arg}`)
    positionals.push(arg)
  }
  return { options, positionals }
}

function formatIssue(issue) {
  const location = issue.field && issue.field !== '$' ? `${issue.file}:${issue.field}` : issue.file
  return `${location} [${issue.code}] ${issue.message}`
}

function write(text, stream = process.stdout) {
  stream.write(text.endsWith('\n') ? text : `${text}\n`)
}

function printWarnings(warnings, stream = process.stdout) {
  if (!warnings.length) return
  write(`警告（${warnings.length}）：`, stream)
  for (const warning of warnings) write(`  ! ${formatIssue(warning)}`, stream)
}

function safeText(value, fallback = '') {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback
}

function manifestSummary(bundle) {
  const manifest = bundle && bundle.manifest && typeof bundle.manifest === 'object' && !Array.isArray(bundle.manifest) ? bundle.manifest : {}
  const page = bundle && bundle.page && typeof bundle.page === 'object' && !Array.isArray(bundle.page) ? bundle.page : {}
  const methods = Array.isArray(manifest.methods) ? manifest.methods.filter(item => item && typeof item === 'object') : []
  const meta = page.meta && typeof page.meta === 'object' ? page.meta : {}
  return {
    name: safeText(manifest.name, '（未命名扩展）'),
    extensionId: safeText(manifest.extensionId, '（缺少 extensionId）'),
    version: safeText(manifest.version, '?'),
    pageTitle: safeText(meta.title, '（未命名页面）'),
    pageId: safeText(meta.id, '?'),
    entry: safeText(meta.entry, 'plugins'),
    methods: methods.map(method => {
      const id = safeText(method.id, '?')
      const effect = safeText(method.effect, '?')
      const permission = safeText(method.permission)
      return `${id}（${effect}${permission ? `，权限 ${permission}` : ''}）`
    }),
  }
}

async function commandValidate(args, io) {
  const { options, positionals } = parseOptions(args, { flags: ['--json'] })
  if (options.help) {
    write(HELP_TEXT, io.stdout)
    return EXIT_OK
  }
  if (positionals.length !== 1) throw new UsageError('validate 需要且只需要一个参数：<bundleDir>。')
  const bundle = loadExtensionBundle(positionals[0])
  const result = validateExtensionBundle(bundle)
  if (options.json) {
    write(JSON.stringify({ ok: result.ok, errors: result.errors, warnings: result.warnings }, null, 2), io.stdout)
    return result.ok ? EXIT_OK : EXIT_FAILURE
  }
  if (result.ok) {
    const summary = manifestSummary(bundle)
    const fixtureNames = Object.keys(bundle.fixtures && typeof bundle.fixtures === 'object' ? bundle.fixtures : {}).sort((a, b) => a.localeCompare(b, 'en'))
    write(`✓ 校验通过：${summary.name}（${summary.extensionId}）v${summary.version}`, io.stdout)
    write(`  页面：${summary.pageTitle}（${summary.pageId}，入口 ${summary.entry}）`, io.stdout)
    write(`  方法：${summary.methods.length > 0 ? summary.methods.join('、') : '未声明方法'}`, io.stdout)
    write(`  夹具：${fixtureNames.length > 0 ? `${fixtureNames.length} 个（${fixtureNames.join('、')}）` : '无'}`, io.stdout)
    write(`  警告：${result.warnings.length}`, io.stdout)
    printWarnings(result.warnings, io.stdout)
    return EXIT_OK
  }
  write(`✗ 校验未通过：${result.errors.length} 个错误，${result.warnings.length} 个警告`, io.stderr)
  for (const error of result.errors) write(`  ✗ ${formatIssue(error)}`, io.stderr)
  printWarnings(result.warnings, io.stderr)
  return EXIT_FAILURE
}

async function commandFixtures(args, io) {
  const { options, positionals } = parseOptions(args)
  if (options.help) {
    write(HELP_TEXT, io.stdout)
    return EXIT_OK
  }
  if (positionals.length !== 1) throw new UsageError('fixtures 需要且只需要一个参数：<bundleDir>。')
  const dir = positionals[0]
  let info
  try {
    info = await stat(dir)
  } catch {
    write(`✗ 目录不存在或无法读取：${dir}`, io.stderr)
    return EXIT_FAILURE
  }
  if (!info.isDirectory()) {
    write(`✗ 不是目录：${dir}`, io.stderr)
    return EXIT_FAILURE
  }
  const names = listFixtures(dir)
  const bundle = loadExtensionBundle(dir)
  const fixtureProblems = (bundle.loadErrors || []).filter(issue => issue.file.startsWith('fixtures/'))
  if (names.length === 0) {
    write(`没有找到夹具：${path.resolve(dir, 'fixtures')} 中没有 .json 文件。`, io.stderr)
    for (const issue of fixtureProblems) write(`  ✗ ${formatIssue(issue)}`, io.stderr)
    return EXIT_FAILURE
  }
  write(`可用夹具（${names.length} 个）：`, io.stdout)
  for (const name of names) {
    const fixture = bundle.fixtures && typeof bundle.fixtures === 'object' ? bundle.fixtures[name] : undefined
    if (fixture === undefined || fixture === null || typeof fixture !== 'object' || Array.isArray(fixture)) {
      write(`  ${name.padEnd(10)} （无法读取：夹具 JSON 无效或重名，详见 validate 输出）`, io.stdout)
      continue
    }
    const title = safeText(fixture.title, '（未命名夹具）')
    const description = safeText(fixture.description)
    write(`  ${name.padEnd(10)} ${title}${description ? ` — ${description}` : ''}`, io.stdout)
  }
  if (fixtureProblems.length > 0) {
    write(`注意：有 ${fixtureProblems.length} 个夹具文件无法读取：`, io.stderr)
    for (const issue of fixtureProblems) write(`  ! ${formatIssue(issue)}`, io.stderr)
  }
  return EXIT_OK
}

function reportPreviewError(error, io) {
  if (error && error.name === 'RemoteExtensionDevError') {
    write(`✗ ${error.message}`, io.stderr)
    if (Array.isArray(error.issues)) {
      for (const issue of error.issues) write(`  ✗ ${formatIssue(issue)}`, io.stderr)
    }
    return
  }
  write(`✗ 生成离线预览失败：${error && error.message ? error.message : String(error)}`, io.stderr)
}

async function commandPreview(args, io) {
  const { options, positionals } = parseOptions(args, { values: ['--fixture', '--out'] })
  if (options.help) {
    write(HELP_TEXT, io.stdout)
    return EXIT_OK
  }
  if (positionals.length !== 1) throw new UsageError('preview 需要且只需要一个参数：<bundleDir>。')
  const fixtureName = options.fixture === undefined ? DEFAULT_FIXTURE : options.fixture
  const bundle = loadExtensionBundle(positionals[0])
  let html
  try {
    html = createPreviewHtml({ bundle, fixture: fixtureName })
  } catch (error) {
    reportPreviewError(error, io)
    return EXIT_FAILURE
  }
  const outPath = options.out === undefined
    ? path.resolve(process.cwd(), `remote-extension-preview-${fixtureName}.html`)
    : path.resolve(options.out)
  try {
    await mkdir(path.dirname(outPath), { recursive: true })
    await writeFile(outPath, html, 'utf8')
  } catch (error) {
    write(`✗ 无法写入预览文件 ${outPath}：${error && error.message ? error.message : String(error)}`, io.stderr)
    return EXIT_FAILURE
  }
  const fixture = bundle.fixtures && bundle.fixtures[fixtureName]
  const title = fixture && typeof fixture.title === 'string' && fixture.title.trim() ? `（${fixture.title.trim()}）` : ''
  write(`✓ 已生成自包含离线预览：${outPath}`, io.stdout)
  write(`  夹具：${fixtureName}${title} · 仅内嵌合成快照，不连接主机`, io.stdout)
  write('  提示：用浏览器直接打开该 HTML 即可；页面标注“离线预览 · 未连接主机”，按钮只生成模拟回执。', io.stdout)
  write('  预览成功 ≠ 主机已注册 ≠ 设备已授权 ≠ 真实操作已完成。', io.stdout)
  return EXIT_OK
}

/**
 * CLI 主入口（可导出供测试在进程内调用，避免沙箱禁止子进程时无法覆盖退出码与输出）。
 * io 可传入 { stdout, stderr } 的可写流替代 process 流；返回退出码而不是直接 exit。
 */
export async function runCli(argv, io = {}) {
  const streams = { stdout: io.stdout || process.stdout, stderr: io.stderr || process.stderr }
  return main(argv, streams)
}

async function main(argv, io) {
  if (argv.length === 0) {
    write('错误：缺少命令。', io.stderr)
    write('', io.stderr)
    write(HELP_TEXT, io.stderr)
    return EXIT_USAGE
  }
  if (argv[0] === '--help' || argv[0] === '-h' || argv[0] === 'help') {
    write(HELP_TEXT, io.stdout)
    return EXIT_OK
  }
  const [command, ...rest] = argv
  try {
    if (command === 'validate') return await commandValidate(rest, io)
    if (command === 'preview') return await commandPreview(rest, io)
    if (command === 'fixtures') return await commandFixtures(rest, io)
    throw new UsageError(`未知命令：${command}`)
  } catch (error) {
    if (error instanceof UsageError) {
      write(`错误：${error.message}`, io.stderr)
      write(`用法：${COMMAND} <validate|preview|fixtures> <bundleDir> [选项]`, io.stderr)
      write(`运行 ${COMMAND} --help 查看完整中文说明。`, io.stderr)
      return EXIT_USAGE
    }
    write(`✗ 执行失败：${error && error.message ? error.message : String(error)}`, io.stderr)
    return EXIT_FAILURE
  }
}

function isDirectRun() {
  try {
    if (!process.argv[1]) return false
    const invoked = path.resolve(process.argv[1])
    const self = path.resolve(fileURLToPath(import.meta.url))
    return process.platform === 'win32' ? invoked.toLowerCase() === self.toLowerCase() : invoked === self
  } catch {
    return false
  }
}

if (isDirectRun()) {
  const code = await runCli(process.argv.slice(2))
  process.exitCode = code
}
