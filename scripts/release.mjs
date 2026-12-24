#!/usr/bin/env node
/* 一键发版: bump 版本 → 本地构建 APK + 同步插件包 → commit → push main → 打 tag → push tag
 * CI (release-build.yml) 会自动完成: 重新构建发布资产 → GitHub Release → npm → 独立仓库。
 * 本地构建是为了让 git 源安装的插件包(apk + public/version.json)与版本号一致;
 * 用 --no-build 可跳过(CI 产物仍正确, 但 monorepo 内插件产物会滞后一个版本)。
 * 用法: npm run release 0.4.9          (完整发布)
 *       npm run release 0.4.9 -- --no-build  (只 bump+tag, 交给 CI)
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { RELEASE_VERSION, releaseAndroidVersion } from './android-version.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const version = process.argv[2] || ''
const dry = process.argv.includes('--dry-run')
const noBuild = process.argv.includes('--no-build')
// Windows cannot spawn npm.cmd directly with execFileSync.
const runNpm = (args) => process.platform === 'win32'
  ? execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm.cmd', ...args], { cwd: root, stdio: 'inherit' })
  : execFileSync('npm', args, { cwd: root, stdio: 'inherit' })
if (!RELEASE_VERSION.test(version)) {
  console.error('用法: npm run release <x.y.z、x.y.z-rc.N 或 x.y.z-rc.N-dev.M> [-- --dry-run] [--no-build]')
  process.exit(1)
}

// The release push below explicitly targets main. Reject other checkouts before
// writing metadata, building artifacts, staging files or creating a commit.
if (!dry) {
  let branch = ''
  try {
    branch = execFileSync('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], {
      cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']
    }).trim()
  } catch {}
  if (branch !== 'main') {
    console.error('发布只能从 main 分支执行。请先通过 PR 将 dev 合入 main，再从 main 发布。')
    process.exit(1)
  }
}

const writeJson = (file, data) => writeFileSync(file, JSON.stringify(data, null, 2) + '\n')
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'))

// Fail before changing release metadata if this tag needs a missing or modified preview.
if (!dry) {
  const { harmonyPreview } = await import('./harmonyos-preview.mjs')
  harmonyPreview(root, 'v' + version)
}

// 1) 版本号
const rootPkg = readJson(join(root, 'package.json'))
const old = rootPkg.version
// Validate before writing any files. Retrying the same release keeps its code.
rootPkg.androidVersionCode = releaseAndroidVersion(rootPkg, version).versionCode
rootPkg.version = version
writeJson(join(root, 'package.json'), rootPkg)

const pluginPkg = readJson(join(root, 'packages', 'plugin', 'package.json'))
pluginPkg.version = version
writeJson(join(root, 'packages', 'plugin', 'package.json'), pluginPkg)

const lock = readJson(join(root, 'package-lock.json'))
lock.version = version
if (lock.packages?.['']) lock.packages[''].version = version
writeJson(join(root, 'package-lock.json'), lock)

writeJson(join(root, 'public', 'version.json'), { version })
const updatePath = join(root, 'public', 'update.json')
let history = []
let harmonyos
if (existsSync(updatePath)) {
  try {
    const old = readJson(updatePath)
    harmonyos = old.harmonyos
    if (Array.isArray(old.history)) {
      history = old.history.filter(h => h && typeof h.version === 'string' && typeof h.notes === 'string')
    }
  } catch {}
}
if (!String(version).includes('-rc')) {
  history = history.filter(h => h.version !== version)
  history.unshift({ version, notes: rootPkg.updateNotes || '' })
  history = history.filter(h => !String(h.version).includes('-rc')).slice(0, 10)
}
// CI 构建前，已有 APK 必须继续对应原更新元数据。
if (!noBuild) writeJson(join(root, 'public', 'update.json'), {
  version,
  apkUrl: 'dsh-remote.apk',
  notes: rootPkg.updateNotes || '',
  history,
  harmonyos
})
console.log(`版本 ${old} -> ${version}`)
if (dry) {
  console.log('--dry-run: 已写入本地文件, 未提交/未推送')
  process.exit(0)
}

if (!noBuild) {
  console.log('本地构建 APK + 同步插件包(保证 git 源安装产物与版本一致)…')
  runNpm(['run', 'build-app'])
  runNpm(['run', 'publish'])
} else {
  // 即使跳过构建，也要同步版本/前端/网关文件；否则 release 重试或 CI 前置校验
  // 会看到 public/ 与 packages/plugin/public/ 的 update.json 不一致。
  console.log('跳过构建，仅同步插件包文件…')
  runNpm(['run', 'sync-plugin'])
}

// 2) commit + push + tag
const run = (args) => execFileSync('git', args, { cwd: root, stdio: 'inherit' })
// Keep the historical mirrors out of Git, as in the release workflow. The
// synchronized copies still ship in the APK, npm package and standalone repo.
const mirrors = ['packages/plugin/public/app.js', 'packages/plugin/public/index.html']
run(['diff', '--cached', '--exit-code', '--name-only', '--', ...mirrors])
run(['add', '-A', '--', '.', ...mirrors.map(file => ':!' + file)])
run(['commit', '-m', `release: v${version}`])
run(['push', 'origin', 'main'])
run(['tag', '-f', `v${version}`])
run(['push', 'origin', `v${version}`, '--force'])

console.log(`\n已推送 tag v${version}。CI 将自动完成:`)
console.log('  GitHub Release 资产 (APK + Linux/Win 单文件网关)')
console.log('  npm publish (dsh-remote-plugin)')
console.log('  独立仓库 dsh-remote-plugin 同步')
console.log('本机验证: gh run watch $(gh run list --workflow=release-build.yml --limit 1 --json databaseId --jq .[0].databaseId)')
