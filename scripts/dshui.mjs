#!/usr/bin/env node
/**
 * DSH Remote 自定义页面包（.dshui）命令行工具：打包与摘要检查。
 * 具体归档逻辑在 packages/plugin/dshui-archive.mjs；本文件只处理参数、目录检查与中文输出。
 */
import { lstat, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { TextDecoder } from 'node:util'
import { fileURLToPath } from 'node:url'
import { DshuiArchiveError, packDshui, readDshui } from '../packages/plugin/dshui-archive.mjs'

const COMMAND = 'node scripts/dshui.mjs'
const EXIT_OK = 0
const EXIT_FAILURE = 1
const EXIT_USAGE = 2
const MAX_ARCHIVE_SIZE = 512 * 1024
const MAX_JSON_SIZE = 256 * 1024
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

const HELP_TEXT = `DSH Remote 自定义页面包（.dshui）工具

用法：
  ${COMMAND} pack <目录> <输出.dshui>
  ${COMMAND} inspect <路径>

命令：
  pack <目录> <输出.dshui>
      读取目录中的 manifest.json 与 pages/main.json，打包为标准 ZIP 格式的 .dshui。
      目录只能包含这两个文件（pages/ 目录下只能有 main.json），不允许符号链接。
      输出文件已存在时拒绝覆盖。
  inspect <路径>
      校验 .dshui 归档并仅打印摘要，不输出文件内容。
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
    failCli(`目录只能包含 manifest.json 与 pages/main.json，发现多余项：${formatNames(rootExtras)}。`)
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
  const pageExtras = pageNames.filter(name => name !== 'main.json')
  if (pageExtras.length > 0) {
    failCli(`pages/ 目录只能包含 main.json，发现多余项：${formatNames(pageExtras)}。`)
  }
  if (!pageNames.includes('main.json')) failCli('缺少必需文件：pages/main.json。')

  const manifest = await readJsonFile(path.join(dirPath, 'manifest.json'), 'manifest.json')
  const page = await readJsonFile(path.join(pagesPath, 'main.json'), 'pages/main.json')
  return { manifest, page }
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
  const bundle = await loadBundleDirectory(dirPath)
  const archive = packDshui({ manifest: bundle.manifest, page: bundle.page })
  try {
    await writeFile(outPath, archive, { flag: 'wx' })
  } catch (error) {
    if (error && error.code === 'EEXIST') failCli(`输出文件已存在，拒绝覆盖：${outPath}`)
    failCli(`无法写入归档 ${outPath}：${describeFsError(error)}`)
  }
  write(`✓ 已生成 .dshui 归档：${outPath}`, io.stdout)
  write(`  大小：${archive.length} 字节 · 文件：manifest.json、pages/main.json`, io.stdout)
  return EXIT_OK
}

async function commandInspect(args, io) {
  if (args.includes('--help') || args.includes('-h')) {
    write(HELP_TEXT, io.stdout)
    return EXIT_OK
  }
  for (const arg of args) {
    if (arg.startsWith('--')) throw new UsageError(`未知选项：${arg}`)
  }
  if (args.length !== 1) throw new UsageError('inspect 需要且只需要一个参数：<路径>。')
  const rawTarget = args[0]
  if (!rawTarget) throw new UsageError('inspect 需要非空的 <路径>。')

  const target = path.resolve(rawTarget)
  const info = await lstatOrFail(target, rawTarget)
  assertNotSymlink(info, rawTarget)
  if (!info.isFile()) failCli(`不是普通文件：${rawTarget}`)
  if (info.size > MAX_ARCHIVE_SIZE) failCli('归档大小超过 512 KiB 上限。')
  let bytes
  try {
    bytes = await readFile(target)
  } catch (error) {
    failCli(`无法读取归档 ${rawTarget}：${describeFsError(error)}`)
  }
  if (bytes.length > MAX_ARCHIVE_SIZE) failCli('归档大小超过 512 KiB 上限。')

  const { manifest, page } = readDshui(bytes)
  write(`✓ .dshui 归档有效：${target}`, io.stdout)
  write(`  归档大小：${bytes.length} 字节`, io.stdout)
  write('  包含文件：manifest.json、pages/main.json', io.stdout)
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
    if (command === 'inspect') return await commandInspect(rest, io)
    throw new UsageError(`未知命令：${command}`)
  } catch (error) {
    if (error instanceof UsageError) {
      write(`错误：${error.message}`, io.stderr)
      write(`用法：${COMMAND} <pack|inspect> ...`, io.stderr)
      write(`运行 ${COMMAND} --help 查看完整中文说明。`, io.stderr)
      return EXIT_USAGE
    }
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
