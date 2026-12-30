#!/usr/bin/env node
/**
 * DSH Remote 自定义页面包工具，复用主机校验器和 WebUI 离线渲染器。
 */
import { lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'
import process from 'node:process'
import { TextDecoder } from 'node:util'
import { fileURLToPath } from 'node:url'
import { DshuiArchiveError, packDshui, readDshui, readDistribution, packDistribution,
  pageOrder, MAX_SUITE_SIZE } from '../packages/plugin/dshui-archive.mjs'
import { validateDshuiDefinition } from '../packages/plugin/remote-ui-protocol.mjs'
import { createPreviewHtml } from '../packages/plugin/remote-extension-dev.mjs'

const COMMAND = 'node scripts/dshui.mjs'
const EXIT_OK = 0
const EXIT_FAILURE = 1
const EXIT_USAGE = 2
const MAX_ARCHIVE_SIZE = 512 * 1024
const MAX_JSON_SIZE = 256 * 1024
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

const HELP_TEXT = `DSH Remote 自定义页面包（.dshui）工具

用法：
  ${COMMAND} init <system|trends|feed|studio> <新目录>
  ${COMMAND} combine <目录或文件.dshui> <皮肤.dshskin.json> <输出.dshpack>
  ${COMMAND} check <目录、文件.dshui 或 .dshpack>
  ${COMMAND} pack <目录> <输出.dshui>
  ${COMMAND} inspect <路径>
  ${COMMAND} preview <目录、文件.dshui 或 .dshpack> <预览.html>
  ${COMMAND} unpack <文件.dshui 或 .dshpack> <新目录>

命令：
  init 从电脑速览、静态趋势、插件数据或三页工作台示例新建。unpack 把合规包还原到新目录。
  check 检查归档和主机导入规范。preview 使用本地渲染器和模拟数据，不连接主机。
  pack <目录> <输出.dshui>
      读取 manifest.json 与 pages/ 下的页面。可在 manifest.pages 声明最多 8 页。
      目录只能包含清单与已声明的页面，不允许符号链接。
      combine 将页面包和皮肤组合成 .dshpack。check、inspect、preview、unpack 支持两种格式。
      输出文件已存在时拒绝覆盖。
  inspect <路径>
      校验页面包或组合包和导入规范，仅打印摘要与 SHA-256，不输出文件内容。
  --help, -h
      显示本帮助。

退出码：
  0  成功
  1  归档、目录或读写校验失败
  2  命令或参数用法错误
`

class UsageError extends Error {}
class CliError extends Error {}

function failCli(message) {
  throw new CliError(message)
}

function write(text, stream = process.stdout) {
  stream.write(text.endsWith('\n') ? text : `${text}\n`)
}

function describeFsError(error) {
  if (!error) return '未知错误'
  switch (error.code) {
    case 'ENOENT':
      return '路径不存在'
    case 'EACCES':
    case 'EPERM':
      return '没有访问权限'
    case 'EEXIST':
      return '文件已存在'
    case 'ENOTDIR':
      return '路径不是目录'
    case 'EISDIR':
      return '路径是目录'
    case 'ENOSPC':
      return '磁盘空间不足'
    case 'EROFS':
      return '文件系统只读'
    default:
      return error.code ? String(error.code) : error.message || String(error)
  }
}

async function lstatOrFail(target, label) {
  try {
    return await lstat(target)
  } catch (error) {
    if (error && error.code === 'ENOENT') failCli(`路径不存在：${label}`)
    failCli(`无法访问 ${label}：${describeFsError(error)}`)
  }
}

function assertNotSymlink(info, label) {
  if (info.isSymbolicLink()) failCli(`不允许符号链接：${label}`)
}

function formatNames(names) {
  const shown = names.slice(0, 5).map(name => JSON.stringify(name))
  return `${shown.join('、')}${names.length > 5 ? ` 等 ${names.length} 项` : ''}`
}

async function readJsonFile(filePath, label) {
  const info = await lstatOrFail(filePath, label)
  assertNotSymlink(info, label)
  if (!info.isFile()) failCli(`不是普通文件：${label}`)
  if (info.size > MAX_JSON_SIZE) failCli(`${label} 超过 256 KiB 上限。`)
  let bytes
  try {
    bytes = await readFile(filePath)
  } catch (error) {
    failCli(`无法读取 ${label}：${describeFsError(error)}`)
  }
  if (bytes.length > MAX_JSON_SIZE) failCli(`${label} 超过 256 KiB 上限。`)
  let text
  try {
    text = UTF8_DECODER.decode(bytes)
  } catch {
    failCli(`${label} 不是有效的 UTF-8 文本。`)
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  try {
    return JSON.parse(text)
  } catch {
    failCli(`${label} 不是有效的 JSON。`)
  }
}

async function loadBundleDirectory(dirPath) {
  const dirInfo = await lstatOrFail(dirPath, dirPath)
  assertNotSymlink(dirInfo, dirPath)
  if (!dirInfo.isDirectory()) failCli(`不是目录：${dirPath}`)

  let rootNames
  try {
    rootNames = await readdir(dirPath)
  } catch (error) {
    failCli(`无法读取目录 ${dirPath}：${describeFsError(error)}`)
  }
  rootNames.sort()
  const rootExtras = rootNames.filter(name => name !== 'manifest.json' && name !== 'pages')
  if (rootExtras.length > 0) {
    failCli(`目录只能包含 manifest.json 与 pages/，发现多余项：${formatNames(rootExtras)}。`)
  }
  if (!rootNames.includes('manifest.json')) failCli('目录缺少必需文件：manifest.json。')
  if (!rootNames.includes('pages')) failCli('目录缺少必需文件：pages/main.json。')

  const pagesPath = path.join(dirPath, 'pages')
  const pagesInfo = await lstatOrFail(pagesPath, 'pages')
  assertNotSymlink(pagesInfo, 'pages')
  if (!pagesInfo.isDirectory()) failCli('pages 必须是目录，且只能包含 main.json。')

  let pageNames
  try {
    pageNames = await readdir(pagesPath)
  } catch (error) {
    failCli(`无法读取目录 pages：${describeFsError(error)}`)
  }
  pageNames.sort()
  const manifest = await readJsonFile(path.join(dirPath, 'manifest.json'), 'manifest.json')
  const ids = pageOrder(manifest)
  const pageExtras = pageNames.filter(name => !ids.some(id => name === id+'.json'))
  if (pageExtras.length > 0) {
    failCli(`pages/ 目录只能包含 ${ids.map(id=>id+'.json').join('、')}，发现多余项：${formatNames(pageExtras)}。`)
  }
  if (!pageNames.includes('main.json')) failCli('缺少必需文件：pages/main.json。')

  const page = await readJsonFile(path.join(pagesPath, 'main.json'), 'pages/main.json')
  const pages = {}
  for (const id of ids.slice(1)) {
    const filename = id+'.json'
    if (!pageNames.includes(filename)) failCli('缺少 pages/'+filename)
    pages[id] = await readJsonFile(path.join(pagesPath,filename),'pages/'+filename)
  }
  return { manifest, page, pages }
}

async function commandPack(args, io) {
  if (args.includes('--help') || args.includes('-h')) {
    write(HELP_TEXT, io.stdout)
    return EXIT_OK
  }
  for (const arg of args) {
    if (arg.startsWith('--')) throw new UsageError(`未知选项：${arg}`)
  }
  if (args.length !== 2) throw new UsageError('pack 需要且只需要两个参数：<目录> <输出.dshui>。')
  const [rawDir, rawOut] = args
  if (!rawDir || !rawOut) throw new UsageError('pack 需要非空的 <目录> 与 <输出.dshui>。')

  const dirPath = path.resolve(rawDir)
  const outPath = path.resolve(rawOut)
  if (!/\.dshui$/i.test(outPath)) failCli('输出文件应以 .dshui 结尾。')
  const bundle = await loadBundleDirectory(dirPath)
  const archive = packDshui(bundle)
  validateForHost(readDshui(archive))
  try {
    await writeFile(outPath, archive, { flag: 'wx' })
  } catch (error) {
    if (error && error.code === 'EEXIST') failCli(`输出文件已存在，拒绝覆盖：${outPath}`)
    failCli(`无法写入归档 ${outPath}：${describeFsError(error)}`)
  }
  write(`✓ 已生成 .dshui 归档：${outPath}`, io.stdout)
  write(`  大小：${archive.length} 字节 · 文件：manifest.json、${pageOrder(bundle.manifest).map(id=>'pages/'+id+'.json').join('、')}`, io.stdout)
  return EXIT_OK
}

function validateForHost(bundle,skin) {
  try { return validateDshuiDefinition(bundle,skin) }
  catch (error) { failCli((error.field || '页面包') + ' · ' + error.message) }
}

async function readInput(rawTarget, allowDirectory) {
  const target = path.resolve(rawTarget)
  const info = await lstatOrFail(target, rawTarget)
  assertNotSymlink(info, rawTarget)
  if (allowDirectory && info.isDirectory()) return packDshui(await loadBundleDirectory(target))
  if (!info.isFile()) failCli(`不是普通文件：${rawTarget}`)
  const suite = /\.dshpack$/i.test(target)
  const limit = suite ? MAX_SUITE_SIZE : MAX_ARCHIVE_SIZE
  if (info.size > limit) failCli(suite ? '组合包超过 3 MiB。' : '归档大小超过 512 KiB 上限。')
  let bytes
  try {
    bytes = await readFile(target)
  } catch (error) {
    failCli(`无法读取归档 ${rawTarget}：${describeFsError(error)}`)
  }
  if (bytes.length > limit) failCli('归档大小超过上限。')
  if (suite !== (bytes[0] === 0x7b)) failCli('文件内容与 .dshui 或 .dshpack 扩展名不一致。')

  return bytes
}

async function combine(args,io) {
  const [input,skinFile,out] = args
  if (args.length !== 3 || !/\.dshpack$/i.test(out)) throw new UsageError('combine <目录或文件.dshui> <皮肤.dshskin.json> <输出.dshpack>')
  const archive = await readInput(input,true)
  const bundle = readDshui(archive)
  const info = await lstatOrFail(skinFile,skinFile)
  assertNotSymlink(info,skinFile)
  if (!info.isFile() || info.size > 2*1024*1024) failCli('请选择不超过 2 MiB 的皮肤文件。')
  const bytes = packDistribution(archive,UTF8_DECODER.decode(await readFile(skinFile)))
  const {skin} = readDistribution(bytes)
  const {titles} = validateForHost(bundle,skin)
  await writeFile(out,bytes,{flag:'wx'})
  write(`✓ 已生成 ${out} · ${titles.length} 页 · ${skin.name} · ${bytes.length} 字节`,io.stdout)
  return EXIT_OK
}

function previewColors(skin) {
  // Only fixed properties and validated six-digit colors enter the HTML.
  const css = c => `:root{--dsr-bg:${c.background};--dsr-panel:${c.panel};--dsr-panel-2:${c.panel};--dsr-text:${c.text};--dsr-muted:${c.muted};--dsr-accent:${c.accent};--dsr-accent-strong:${c.accent};--dsr-on-accent:${c.onAccent};--dsr-line:${c.text}26;--dsr-accent-soft:${c.accent}18}`
  const alternate = skin.mode === 'dark' ? 'light' : 'dark'
  return '<style>'+css(skin.colors)+(skin.alternate ? `@media(prefers-color-scheme:${alternate}){${css(skin.alternate.colors)}}` : '')+'</style>'
}

async function commandPage(command, args, io) {
  const [target, output] = args
  const summary = command === 'inspect' || command === 'check'
  if (args.length !== (summary ? 1 : 2) || args.some(arg => !arg || arg.startsWith('--'))) {
    throw new UsageError(command + (summary ? ' 需要且只需要一个参数：<路径>。' : ' 需要输入和输出两个参数。'))
  }
  const init = command === 'init'
  if (init && !['system','trends','feed','studio'].includes(target)) throw new UsageError('请选择 system、trends、feed 或 studio。')
  const input = init ? fileURLToPath(new URL('../examples/dshui/' + target + '/', import.meta.url)) : target
  const bytes = await readInput(input, !['inspect','unpack'].includes(command))
  const {bundle,skin,archive} = readDistribution(bytes)
  const {manifest, page, pages = {}} = bundle
  const {fields, source, main, titles} = validateForHost(bundle,skin)
  if (command === 'preview') {
    if (!/\.html$/i.test(output)) failCli('预览文件应以 .html 结尾。')
    const remote = source === 'system' ? {cpu:23, memory:61, uptime:7200}
      : source === 'feed' ? {connected:false, feed:null} : {}
    const description = source === 'system' ? '示例读数，未采集本机数据。'
      : source === 'feed' ? '未连接数据发布插件，展示等待数据时的页面。' : '静态示例，操作只影响当前预览。'
    let html
    try {
      const note = skin ? description+' 配套皮肤「'+skin.name+'」在此预览基础配色，正式使用时由设备确认。' : description
      html = createPreviewHtml({bundle:{manifest:fields, page:main, fixtures:{normal:{description:note,state:{remote}}}}})
      if (skin) html = html.replace('</head>',previewColors(skin)+'</head>')
    } catch (error) {
      const issue = error.issues?.[0]
      if (issue) failCli((issue.field || '页面') + ' · ' + issue.message)
      throw error
    }
    await writeFile(output,html,{flag:'wx'})
    write('✓ 已生成离线预览：' + output,io.stdout)
    return EXIT_OK
  }
  if (!summary) {
    await mkdir(output)
    const dir = skin ? path.join(output,'ui') : output
    if (skin) {
      await mkdir(dir)
      await writeFile(path.join(output,'page.dshui'),archive,{flag:'wx'})
      await writeFile(path.join(output,'skin.dshskin.json'),JSON.stringify(skin),{flag:'wx'})
    }
    await mkdir(path.join(dir,'pages'))
    const files = [['manifest.json',manifest],['pages/main.json',page],...Object.entries(pages).map(([id,p])=>['pages/'+id+'.json',p])]
    for (const [name,value] of files) {
      const pretty = JSON.stringify(value,null,2)+'\n'
      await writeFile(path.join(dir,name),Buffer.byteLength(pretty) > MAX_JSON_SIZE ? JSON.stringify(value) : pretty,{flag:'wx'})
    }
    write('✓ 已生成页面源文件：' + output,io.stdout)
    return EXIT_OK
  }
  write(`✓ ${skin ? '.dshpack' : '.dshui'} 归档有效：${target}`, io.stdout)
  write('  已通过主机导入规则检查，尚未安装或授权。',io.stdout)
  write('  SHA-256：' + createHash('sha256').update(bytes).digest('hex'),io.stdout)
  write(`  归档大小：${bytes.length} 字节`, io.stdout)
  write('  包含文件：manifest.json、'+pageOrder(manifest).map(id=>'pages/'+id+'.json').join('、'), io.stdout)
  write('  页面数量 · '+titles.length,io.stdout)
  if (skin) write(`  可选皮肤 · 格式 v${skin.version} · 修订 ${skin.revision}`,io.stdout)
  write(`  manifest.json：顶层字段 ${Object.keys(manifest).length} 个`, io.stdout)
  write(`  pages/main.json：顶层字段 ${Object.keys(page).length} 个`, io.stdout)
  return EXIT_OK
}

/**
 * CLI 主入口（可导出供测试在进程内调用，避免沙箱禁止子进程时无法覆盖退出码与输出）。
 * io 可传入 { stdout, stderr } 的可写流；返回退出码而不是直接 exit。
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
    if (command === 'pack') return await commandPack(rest, io)
    if (command === 'combine') return await combine(rest,io)
    if (['init','check','inspect','unpack','preview'].includes(command)) {
      if (rest.includes('--help') || rest.includes('-h')) { write(HELP_TEXT,io.stdout); return EXIT_OK }
      return await commandPage(command,rest,io)
    }
    throw new UsageError(`未知命令：${command}`)
  } catch (error) {
    if (error instanceof UsageError) {
      write(`错误：${error.message}`, io.stderr)
      write(`用法：${COMMAND} <init|check|pack|combine|inspect|unpack|preview> ...`, io.stderr)
      write(`运行 ${COMMAND} --help 查看完整中文说明。`, io.stderr)
      return EXIT_USAGE
    }
    if (error.code === 'EEXIST') { write('✗ 输出已存在，拒绝覆盖。',io.stderr); return EXIT_FAILURE }
    if (error instanceof CliError || error instanceof DshuiArchiveError) {
      write(`✗ ${error.message}`, io.stderr)
      return EXIT_FAILURE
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
    return process.platform === 'win32'
      ? invoked.toLowerCase() === self.toLowerCase()
      : invoked === self
  } catch {
    return false
  }
}

if (isDirectRun()) {
  const code = await runCli(process.argv.slice(2))
  process.exitCode = code
}
