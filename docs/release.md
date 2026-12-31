# 构建与发布

[文档首页](README.md) · [开发指南](development.md)

本指南对应 [发布脚本](../scripts/release.mjs)、[Android 版本规则](../scripts/android-version.mjs) 和 [Release 工作流](../.github/workflows/release-build.yml)。准备 0.10.1 时先看[累计更新说明与验收清单](plans/0.10.1/README.md)。

## 候选版开发编号

同一轮内部构建使用 `x.y.z-rc.N-dev.M`。例如 `0.10.1-rc.5`（8119）之后的合并开发版是 `0.10.1-rc.1-dev.6`（8120）。同一轮后续开发包递增末尾的 M，重建同一版本沿用 Android 版本码。发布脚本、插件、锁文件、更新清单与 Android 新格式版本名保留完整后缀。

SemVer 将 `1-dev` 作为一个非数字标识。相同主、次、补丁版本下，它排在任意纯数字 RC 后面。切到 `0.10.1-rc.1` 或 `0.10.1-rc.6` 都会被视为降级。保留开发后缀直到正式版，或在下一轮选择经验证的更高版本。跨轮还要注意 `10-dev` 与 `9-dev` 按字典序比较。末尾单独的开发序号按整数比较，dev.10 高于 dev.9。不要用 `+dev.M` 排序，构建元数据不参与 SemVer 比较。

## 命令的实际作用

| 命令 | 动作与副作用 |
| --- | --- |
| `npm run sync-plugin` | 生成内嵌代码、皮肤与构建标识，同步前端、网关、统计和离线 Wiki。仅在根 APK 匹配清单 SHA-256 时复制 APK |
| `npm run build-app` | 写版本元数据、Capacitor sync、Gradle `:app:assembleRelease` |
| `npm run publish` | 本地复制 APK、写 SHA-256/update/version、同步插件；不发布 npm |
| `npm run build-bin` | pkg 打包 Windows/Linux 网关，含 `--no-bytecode --public-packages "*" --public` |
| `npm run sync-standalone` | 在临时目录生成独立插件仓库并推送；需要已有部署配置 |
| `npm run release <version>` | 更新版本、构建和同步。检查两份历史镜像的暂存状态，暂存其余非忽略改动，提交并推送 main，强制更新和推送 tag |
| `npm run release <version> -- --dry-run` | **仍写本地版本文件**，只是提前停止提交/推送；不是只读预览 |
| `npm run release <version> -- --no-build` | 仍 bump/sync/提交/推送/tag；保留旧 update/APK 等待 CI 构建 |

普通开发与文档任务不执行 release、standalone 推送或镜像同步。正式发布前，在目标 `main` 工作树检查已暂存、未暂存和未跟踪文件。`git add -n -A -- . ':!packages/plugin/public/app.js' ':!packages/plugin/public/index.html'` 可预览当前新增的暂存范围，还要用 `git diff --cached --name-status` 检查已有暂存内容，另列构建将生成或替换的文件。取得用户对完整范围的明确接受后才能发布。不要混入本机材料或凭据。

## 内置 KaTeX

内置 KaTeX 的版本、上游出处和逐文件 SHA-256 记录在 `public/vendor/katex/upstream.json`，`README.md` 由脚本生成。默认只读核对内置资源、清单与插件镜像；`--from` 仅用于比较维护者解压的独立目录：

```sh
node scripts/katex-vendor.mjs
node scripts/katex-vendor.mjs --from <package/dist> [--version x.y.z] [--license <LICENSE>]
```

可与实际 DSH 前端对照；已安装 Desktop 可直接传公开的 `app.asar`，无需手工解包：

```sh
node scripts/check-dsh-katex.mjs <公开前端 dist/assets、vendor*.js 或 client.js>
node scripts/check-dsh-katex.mjs "<安装目录>/resources/app.asar"
```

`app.asar` 模式同时支持两代公开布局：旧版（如 Desktop 0.2.2-rc.5）的 `@deepseek-ai/dsh-web-frontend/dist/assets/vendor*.js`，和 Desktop 0.3.0-rc.1 起把 KaTeX 打进客户端包的 `@deepseek-ai/dsh-client-ui-primitives/lib/client.js`。目标文件按 asar 头部偏移在内存只读读取，核验条目 SHA-256 后只做文本扫描，不执行目标 JS；两代布局的 JS 证据合并判定，版本冲突按未知处理。

版本只取 JS 导出对象：`version` 字面量或常量绑定，且附近有 `render`、`renderToString`、`ParseError`、`SETTINGS_SCHEMA` 等渲染面证据。内嵌 CSS 的 `.katex-version:after{content:"x.y.z"}` 只是样式标记，不作为 JS 版本；只有 CSS 版本时返回未知。差异只报告、未知不猜、不自动降级；退出码 0 同版、1 异版、2 不确定，不必为追随 DSH 混合包而降级内置 KaTeX。

更新只接受本地官方 `katex-x.y.z.tgz`，必须显式给出版本和独立从官方 registry 获取的期望 SHA-512 SRI（如 npm `dist.integrity`）；不能用本地 tgz 自算摘要回填冒充可信来源。脚本先核验 tgz 字节与 SRI（严格 base64/64 字节），再用系统 `tar -xOf` 只读固定条目，核对 `package.json` 名称/版本、JS 版本、CSS 字体引用、字体签名和 `package/LICENSE`；SHA-1/SHA-256 从同一 tgz 自动计算。不会联网、把归档整体解压到磁盘或执行来源 JS：

```sh
node scripts/katex-vendor.mjs --tgz katex-x.y.z.tgz --version x.y.z --integrity sha512-... --write
npm run sync-plugin
node --test tests/katex-vendor.test.js
```

写入先落暂存目录并整体替换；校验失败、父路径链接/junction、JS 与 `package.json` 版本不一致时都不替换旧文件。该同步脚本按目录合并覆盖；若上游删除了字体，按核对报告清理镜像中的旧文件。发布前仍执行 `npm run check`。

## RC 准备与版本流

发布脚本接受 `x.y.z`、`x.y.z-rc.N`、`x.y.z-rc.N-dev.M`，N 和 M 为不带前导零的正整数。先用 RC 做设备验收，再准备正式版。

1. 在独立构建目录准备目标版本，核对根 `package.json`、`package-lock.json` 的顶层及 `packages[""]`、插件 `package.json` 和两份 `public/version.json`。切换版本时按下文确定 Android 版本码。正式版 `updateNotes` 汇总上次正式版以来的用户可见变化，脚本不会合并历次 RC 文案。
2. `npm run build-app` 先用 `prepare-version.mjs` 写入 `public/version.json` 和 `public/update.json`，再打包应用。此时内嵌清单用于版本和更新说明，还没有最终 APK 的 SHA-256。
3. 构建成功后运行 `npm run publish`。`publish.js` 检查 Gradle 输出记录中的包名、版本名和版本码，复制 APK，回填外部清单的 SHA-256，再同步插件。只有正式版会更新正式历史，最多保留 10 条。
4. 执行源码门禁、同步一致性与产物核验。需要本地 tgz 时在插件目录执行 `npm pack`，不对外发布；若只供 Desktop 安装且尚未构建 APK，应从排除 `apk/` 的临时副本执行 `npm pack --ignore-scripts --pack-destination dist`，并确认包内没有 `package/apk/`，避免把上一版 APK 标成新版本。
5. 核对 APK manifest 与内嵌 version/static 文件，记录 Android 真机结果；独立二进制需下载/运行验证，构建成功不能代替启动验证。

APK 常用路径：`android/app/build/outputs/apk/release/app-release.apk`、`apk/dsh-remote.apk`、`packages/plugin/apk/dsh-remote.apk`。三者内容哈希应一致。APK 不放进 `public/`，避免被再次打入 App assets。

### Android 版本名和版本码

普通 RC 的 `versionName` 把连字符换为点，例如 `0.10.1.rc.14`。带 `-dev.M` 的内部版本完整保留连字符。根 `package.json` 的 `androidVersionCode` 是独立递增的整数，范围 1 至 2100000000。发布脚本在目标版本变化时加一，同版重建、CI 和插件同步不额外计数。历史基线包括 0.9.3（8091）、0.9.4（8101）、0.9.5（8112）。

独立构建并交付安装的本地 RC 同样占用版本码，不能只记录 GitHub/npm 已发布版本。即使开发源码仍保留上一正式版本号，也须把已使用的最大版本码回写开发分支，为下一次版本切换预留递增基线；不要据此更改旧 APK 或其更新哈希。每次独立 RC 交付后都要重新确认并回写基线。

### 0.10.1 候选版记录

下表记录版本码和对应的复验重点。是否已公开以[发布列表](https://github.com/Blank-not-black/dsh-Remote/releases)和 [npm 标签](https://registry.npmjs.org/-/package/dsh-remote-plugin/dist-tags)为准。

| 版本 | 版本码 | 复验重点 |
| --- | --- | --- |
| rc.3 | 8137 | 从内部 rc.4-dev.13（8136）切换，核对包名、版本与清单 |
| rc.4 | 8138 | 从公开 rc.3 覆盖升级，验证设备备份、平板双会话和横屏皮肤 |
| rc.8 | 8142 | 从 rc.4 升级，验证竖屏导航。8139 至 8141 已由其他验收任务占用 |
| rc.9 | 8143 | 快捷悬浮窗、更新公告、中转实时预览 |
| rc.10 | 8144 | 从文件侧栏上传到工作区目录 |
| rc.11 | 8145 | [旧连接和管理身份恢复](plans/0.10.1/upgrade-rc11.md)、中转资格迁移 |
| rc.12 | 8146 | 同树同步、跨树整合、权限不足与[复用已有名额](usage.md#android-应用内办理) |
| rc.13 | 8147 | 旧版授权的本机确认、资格绑定、Web 和 Desktop 同机共存 |
| rc.14 | 8148 | 主机切换失败、离线缓存与权限拒绝、中转分配和侧滑手势 |
| rc.15 | 8149 | Android 多主机实时连接、跨主机后台通知、离线地址管理和加密配对隔离 |
| rc.16 | 8150 | [多主机授权冲突、回执与上传隔离](plans/multihost-refactor-2026-12-29.md)、DSH 0.4 搜索兼容和应用图标统一 |
| rc.17 | 8151 | [多主机显示名和地址簿升级](plans/multihost-upgrade-rc17.md)、虚拟网卡过滤、后台通知和峰谷提醒的归属校验 |
| rc.18 | 8152 | [旧连接失效后的选路和窄屏显示](plans/multihost-upgrade-rc17.md)、同名主机区分及连接摘要 |
| rc.19 | 8153 | [Markdown 文件预览](usage.md)的 Mermaid 图表和代码高亮。基于 rc.16，另一个工作树已使用 8151、8152 |
| rc.20 | 8154 | 合入[多主机改名、地址簿升级与连接隔离](plans/multihost-upgrade-rc17.md)，保留 rc.19 的 Markdown 文件预览 |
| rc.21 | 8155 | 主设备优先检查更新与公告，复用在线主机的会话列表和实时通道 |
| rc.22 | 8156 | 皮肤预览与深浅筛选、竖屏设置页标题栏、归档和消息链接对比度 |
| rc.23 | 8157 | 插件完整展示候选地址、默认推荐与自选，重复地址识别和多线路等待优化 |
| rc.24 | 8158 | 手机竖屏第四版界面、多文件上传队列、侧栏工作区、首次配对与主机连接管理 |
| rc.25 | 8159 | 恢复竖屏插画皮肤，优化紧凑布局下的控件 |
| rc.26 | 8160 | 删除当前电脑后的交接、后台连接和重新添加 |
| rc.27 | 8161 | 弱网恢复、收件箱断点续传和主机快捷方式 |
| rc.28 | 8162 | 按主机唤醒收件箱轮询和短时断网后的通知恢复 |
| rc.29 | 8163 | 并行读取工作区与历史、复用静态资源和文件读取压缩 |
| rc.30 | 8164 | 减少首页请求与布局计算，复用会话行 |
| rc.31 | 8165 | 合并 Android 启动资源，延迟隐藏页面布局与缓存读取 |
| rc.32 | 8166 | 从 rc.31（8165）原地覆盖，核对 Release 冷启动、启动配置、前台恢复和竖屏首页 |
| rc.33 | 8167 | 首页缓存会话、异步图标初始化、通知设置恢复与诊断、冷启动通知跳转 |
| rc.34 | 8168 | Android 首次导航、WebView 绘制、快速切后台与提醒恢复 |
| rc.35 | 8169 | Android 首页缓存会话提前显示、启动点击和通知跳转优先级 |
| rc.36 | 8170 | Android 会话首页分帧显示、卡片增量刷新和历史消息分批补齐 |
| rc.37 | 8171 | Android 首页优先请求会话列表，实时通道接通时提前展示有效结果并校准 |
| rc.38 | 8172 | Android 减少已配对电脑的缓存查找，首屏绘制时提前请求会话列表 |

从 0.10.1-rc.2 可以正常检测 rc.3。旧的 0.10.1-rc.N-dev.M 客户端按预发布标识比较，会把内测版排在同一基础版本的普通 RC 之后。内测用户需手动覆盖安装 rc.3 并同步更新电脑插件，无需卸载或清除数据。

若从 rc.38（8172）直接切到 0.10.1，且期间未交付其他版本，脚本计算结果为 8173。用下面的只读命令按**实际基线**重算，不要预占或回退编号。

```sh
node --input-type=module -e "import {releaseAndroidVersion} from './scripts/android-version.mjs'; import {readFileSync} from 'node:fs'; console.log(releaseAndroidVersion(JSON.parse(readFileSync('package.json')), '0.10.1'))"
```

覆盖升级需核对 applicationId、签名、版本码和系统安装结果，检查原连接、缓存及后台设置。规则依据 [Android 版本管理说明](https://developer.android.com/studio/publish/versioning)，回归见 `tests/android-version.test.js` 与 `tests/release.test.js`。

### 按构建来源核验 APK

- 在 `dev` 上，源码版本可能领先于已发布的 APK。保留原 `packages/plugin/apk/dsh-remote.apk` 与两份 `public/update.json` 的对应关系。仅打包新源码时不要夹带旧 APK。同步脚本跳过根目录 APK 时，插件目录中已有的 APK 仍可能存在。
- 同一次本地构建中，检查三份 APK、外部清单和插件归档内的文件。用 APK 内的 `assets/public/version.json`、`build.json` 和 `update.json` 核对版本、构建标识和说明。内嵌清单无需也无法包含整个安装包的最终摘要。
- Git 标签中的本地构建和发布 CI 重建的 APK 可能具有不同摘要。Git 副本按该提交的清单核对。GitHub Release 下载按同次 CI 的 `SHA256SUMS.txt` 核对，再比较 npm 归档和独立插件仓库中的清单与安装包。npm 归档自身另核对 registry 的 `dist.integrity`。

## 正式发布与 CI

日常改动先在 `dev` 集成并验收，再由维护者通过 PR 合入 `main`。实际发布必须从 `main` 执行；脚本会在写版本文件和构建前拒绝其他分支或 detached HEAD。`--dry-run` 不受此分支限制，但仍修改本地版本文件。发布后把 `main` 的版本与产物提交合回 `dev`，避免下次开发使用旧元数据；紧急修复也需回同步。

`checks` 在 `main` 和 `dev` 的推送及面向这两个分支的 PR 上执行 Linux 全量检查。`windows-files` 和 `macos-files` 同样覆盖两条分支的推送并检查 PR。macOS 检查与构建使用 `macos-15`（Apple Silicon）。`compat` 的定期安装任务验证 npm 已发布插件，针对 `dev` 的 PR 另有[源码宿主测试](compatibility.md#回归与真实-dsh)。

### 发布前核对通道

用 `gh variable list --json name --jq '.[].name'` 检查是否设置了 `RELEASE_CHANNEL` 和 `RETIRED_NEXT_VERSION`。仅对存在的变量用 `gh variable get <变量名>` 读回值，确认与本次通道一致。此项检查也适用于手动触发工作流。

**若 `RELEASE_CHANNEL=latest`，RC 也会作为正式版发布。** 工作流会把 GitHub prerelease 设为 false，并将 npm `latest` 指向该版本。若目标是普通 RC，先暂停发布，核对变量的保留要求。只有获得明确授权才临时调整，结束后恢复约定状态。正式版默认使用 `latest`。

### 发布与分发

核对完整范围和通道，获得明确发布授权后才执行以下命令。

```sh
npm run release <version>
```

与 CI 一致，`packages/plugin/public/app.js` 和 `packages/plugin/public/index.html` 只同步到分发包，若已暂存则停止发布。脚本提交其余非忽略变更，推送 `origin main`，使用 `tag -f` 与强制推送 tag；没有自动替用户选择分支或判断全部改动是否应发布。已有 tag 的替换也需要符合用户接受的发布范围。

CI 先等待 Windows 文件专项门禁；随后 Node 22/JDK 21 环境执行安装、插件同步一致性、Android 构建、本地 publish 和 Windows/Linux 二进制构建，并在上传前启动 Linux x64 网关，核验进程、静态资源与正常退出。macOS 任务复用 `macos-build.yml`：在 Apple Silicon runner 上先执行全量 `npm run check`，再下载相同 APK 与版本元数据、构建 arm64 网关，完成 ad-hoc 签名、验签和隔离启动/静态资源/关闭冒烟。所有平台成功后，发布任务汇总资产、同步插件，再执行独立插件仓库同步、SHA256SUMS、GitHub Release 和 npm 发布；macOS 失败会阻止发布。本地全量门禁仍不能省略，CI 不替代用户真机与完整 DSH 集成验收。独立仓库同步位于 Release 上传之前，失败可能阻塞后续步骤；npm 在资产上传后执行，npm 失败不撤销已上传资产。

主发布工作流资产为 `dsh-remote.apk`、`dsh-remote-linux-x64`、`dsh-remote-win-x64.exe`、`dsh-remote-macos-arm64` 和 `SHA256SUMS.txt`。macOS 目前仅 Apple Silicon，产物未做 Apple 公证；首次运行见[安装指南](getting-started.md#独立网关)。`macos-preview.yml` 保留手动预览入口，复用相同的 macOS 构建与验证步骤，发布到独立预览 tag。Intel Mac 可使用 npm 插件或 Node.js 源码方式；鸿蒙预览附件见下节。工作流修改需要提交、推送后才在线生效。

RC 默认标记为 prerelease，npm 用 `next`。正式版用 `latest`。若精确版本已存在，CI 跳过重复发布，随后仍执行 `Reconcile npm distribution tags`，将所选标签指向该版本。标签更新不会替换已发布的包内容，应读回标签并核对实际归档。

完成后分别读回 GitHub `/releases/latest` 和 npm dist-tags。

用户指定移除过时的 npm `next` 时，将 `RETIRED_NEXT_VERSION` 设为待移除的精确版本。CI 发布成功后再次确保目标版本绑定到所选通道，仅在 `latest` 发布且当前 `next` 仍指向该精确版本时移除 `next`；若已指向其他版本则保留。完成后清除这次临时退休版本变量，保留用户明确要求的 `RELEASE_CHANNEL` 状态。此操作不撤销历史 npm 包版本。

`public/build.json` 的构建标识以源码内容计算，文本统一为 LF、路径统一为 `/` 后排序，保证 Windows 本机构建与 Linux CI 的插件同步检查一致。

## v0.9.4 鸿蒙开发预览附件

仅主项目正式标签 `v0.9.4` 附带 `dsh-remote-harmonyos-0.6.27-rc.2-unsigned.hap`。附件来自本地 DevEco release 构建，独立版本 `0.6.27-rc.2`（6271）。CI 只核验和分发这份未签名 HAP。普通真机不能直接安装，开发者可参考[自构建与签名](harmonyos-self-build.md)。

1. 用 `scripts/check-harmonyos-hap.ps1 -AllowUnsigned` 核对签名状态为 `unsigned`、包名、版本和 API。已验收产物的 SHA-256 固定在 `scripts/harmonyos-preview.mjs`。重构建的文件即使同版也需重新核验。
2. 在发布工作树把已核验文件放到 `release-assets/v0.9.4/dsh-remote-harmonyos-0.6.27-rc.2-unsigned.hap`。将此文件列入发布前的完整变更清单，获准后随正式发布提交进标签。不要带入开发者证书、APP 或其他构建目录。
3. 本地正式发布在改版本前检查附件，CI 在独立仓库同步前复核。缺文件或摘要不符均停止。核对 GitHub 的附件、Release 说明和 `SHA256SUMS.txt`。其他标签不带此附件。
4. 不将预览包写入 `public/update.json` 的 `harmonyos` 对象，也不打入 npm 插件。发布签名版按鸿蒙独立版本和分发渠道另行处理。

## 发布后独立核验

| 分发面 | 至少确认 |
| --- | --- |
| 本地/Git tag | 版本、实际提交、tag 指向与接受范围 |
| GitHub | CI 状态、Release prerelease/latest、资产可下载及 SHA256SUMS |
| npm | 精确版本、dist-tag、tarball 内容与 registry integrity |
| 独立插件仓库 | 实际推送版本与文件读回 |
| 实际 profile/设备 | 若明确要求安装，先备份，再安装/重启，核对真实版本、health、双事件流和 UI |
