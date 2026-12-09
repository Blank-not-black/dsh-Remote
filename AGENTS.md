# AGENTS.md — dsh-remote 开发指南

DSH（DeepSeek Harness）手机远程控制台：DSH 插件（内置网关自启停）+ 独立单文件网关 + Android App（Capacitor）+ WebUI（零构建纯 JS）。

## 硬性约束（违反即返工）

1. **零新增依赖**：测试只用 Node 内置 `node:test` + `fetch`；前端校验用浏览器原生 `crypto.subtle`；Android 只用系统 API；鸿蒙端只用系统 ArkUI 组件与系统 SDK（`@ohos/hypium`/`@ohos/hamock` 等官方 devDependencies 除外）。**不引第三方库**（含 npm 运行时依赖、ohpm 运行时依赖/har 包、CDN 脚本）——教训：PR #12 曾引入 `@ibestservices/ibest-ui-v2`，整库打进 HAP 且与自研主题/状态管理范式冲突，已移除；勿再以"方便""后续替换自研组件"为由引入
2. **不改变发布形态**：单文件网关（gateway.js/gateway.cjs）、零构建纯 JS 前端
3. **历史遗留文件不要动、不要提交**：`packages/plugin/public/app.js`、`packages/plugin/public/index.html`（它们是同步产物副本，修改一律改根 `public/` 后跑同步）
4. **开发提交与发布分离**：日常开发在 `dev`，允许按任务形成较小提交并推送 GitHub，不因此发布版本；用户明确要求“不提交”时以该要求为准。需要发布时才将验收后的改动合入 `main` 并执行发布流程，发布仍需明确授权
5. **gateway.js 改动必须同步**：`cp gateway.js packages/plugin/gateway.cjs`（或跑 `npm run sync-plugin`——它含自动复制），否则插件包运行旧代码
6. **测试隔离铁律**：不碰真实 `~/.dsh-remote`；子进程测试用 HOME/USERPROFILE/`DSH_REMOTE_FS_ROOT` 指临时目录、清代理变量、固定 TOKEN、mkdtemp + rmSync + kill
7. **宣传口径**：README 禁用"原生 App"字样；不提"唯一/首创"；不点名贬低竞品

## 架构速览

- `gateway.js`：单文件网关（Node，默认 `0.0.0.0:8787`，CJS 零依赖）。静态托管 `public/` + `/api/*` 代理到 DSH + WS 透传 + `/fs/*` 文件传输（Bearer token 鉴权，路径穿越拒绝）
- `packages/plugin/index.mjs`：DSH 插件入口。`inject ['webServer','commands','agents']`，在 DSH web httpServer 挂 `/remote` 前缀路由；内置网关自启停（systemd-run 优先，回退 detached spawn）；**网关端口**：`DSH_REMOTE_GATEWAY_PORT` env > `~/.dsh-remote/gateway-port` 文件 > 8787（插件管理页可改）；spawn 前 `net.connect` 端口占用预检
- `public/`：Web UI 三端——`index.html`（手机端/App 同源）、`desktop/desktop.html`（桌面端）、`admin.html`（管理页）；`md.js` 是零依赖 Markdown 渲染器（先 esc 再转标记，XSS 安全）；i18n 用 `i18n.js`
- `android/`：Capacitor 壳。`MainActivity` 的 `BackgroundBridge`（@JavascriptInterface）暴露原生能力（`startPeakReminder` 只按已保存的插件规则恢复接收器，不自建计时器）；`RemotePollService`（后台轮询前台服务）、`PeakReminderService` + `PeakReminderPolicy`（峰谷通知的**投递端**：每 5 分钟从 `/remote/api/insights/peak-reminders` 拉取 `dsh-cost-meter` 规则时间表，每 30 秒在缓存有效期内发送、去重、限时补发，插件不可用或过期即停用；规则本身仍由 `dsh-cost-meter` 拥有，见 docs/usage.md 与 docs/peak-reminders-and-issue18.md）
- `harmonyos/`：HarmonyOS 原生客户端（ArkTS/ArkUI，侧载分发，`com.dshremote.app`）。DevEco CLI 构建（产物 `entry/build/default/outputs/default/*.hap`）。页面/服务清单以源码与模块文档为准，主要功能及平台差异见 docs/usage.md；峰谷提醒用代理提醒（1700002 时降级进程内定时器），后台轮询用长时任务（dataTransfer）。模块文档 `docs/modules/11-harmonyos-app.md`。**在该目录工作前先读目录内守则 `harmonyos/AGENTS.md`**（零第三方依赖细则、隐私清理、踩坑记录）。**注意**：`signingConfigs` 各人本地用 DevEco 自动签名重新生成（仓库内为空数组），`build.cmd`、`local.properties` 为本机文件不入库
- 实时通道：客户端 WS 双流（mux/host）遵守 DSH downlink-only 协议，不发送应用层心跳；网关每个通道只维护一条上游 collector，并向已认证客户端广播下行帧，连接新加入时重放 session 基线和仍待处理请求。DSH 0.1.2-alpha.1 起，网关自动识别斜杠 RPC，并把单一 `/api/remote.mux` 中的 `$events`、`session/control`、`workspace/follow`、`session/follow` 逻辑流转换回旧双流契约；旧版继续直连 `/api/events.mux|host`。**事件流（SSE）**：0.9.3 起网关提供单条长连接的事件流并支持断点续传，用于 WS 不可用时的连续事件接收。客户端接入网关本地 WS，网关两侧各发送 RFC6455 Ping（默认 30s）并等待 Pong（默认 90s，VPN 友好），仅在控制帧无响应时清理连接。前端按通道 generation 防旧连接竞态，指数退避重连（1.5s 起步、60s 上限 +20% 抖动）→ 单通道连续失败 3 次降级轮询（mux/host 独立长轮询拉 `/api/events.poll`（最长等待 25s，4s 检查任务），30s 试恢复 WS）
- `relay/`：可选云中转服务端。`broker.cjs`（转发与配额）、`quota.cjs`（基础档/流量包额度与流量记账）、`sponsorship.cjs` + `sponsor/portal.js`（开通、续费、流量包与人工审核入口）、`basic-policy.cjs`（基础档文件上传预留），客户端嵌入 `client.cjs`/`host.cjs`，由 `scripts/embed-relay.mjs` 打包进网关。规则与定价见 docs/relay-sponsorship-terms.md、docs/relay-sponsorship-pilot.md，加密模式见 docs/relay-e2ee-integration.md
- 健康检查：`/health` 返回 `{ok, version, pid, upstream, upstreamProbe, upstreamOk, upstreamReachable, upstreamStatus, events, runtime}`；默认探测 DSH 根路径 `/`，探测失败只显示 degraded，不触发插件重启。插件仅在网关版本或 DSH 上游地址变化时重启，避免 VPN/DSH 短暂不可达造成重启风暴。DSH 0.1.2-alpha.1 起，插件通过 `connection.authenticatedUrl()` 兑换上游会话 Cookie，按 `0600` 写入 `~/.dsh-remote/dsh-upstream.cookie`，网关动态读取用于 RPC/WS 且不转发客户端 Cookie；旧版无此方法时自动跳过。WebSocket 默认使用短时 `/api/ws-ticket`，旧网关不可用时前端才回退 token 握手；CORS 默认只放行同源、Capacitor/localhost 和 `DSH_REMOTE_CORS_ORIGINS`
- 斜杠命令：客户端 `/xxx` → 网关 `/remote/api/command` → 插件命令服务（DSH api-proxy 白名单**没有** commands.*，只能插件内执行）；新 DSH 调用 `ctx.commands.execute(agent, line, [], signal)`，老版三参数方法则调用 `ctx.commands.execute(agent, line, signal)`；返回 executed:false 回退当文本

## 开发流程（用户主导的协作管线）

### 分支约定

- `dev` 用于日常开发与集成，普通 PR 目标为 `dev`；`main` 用于验收后的发布，保留为 GitHub 默认分支。
- **主工作区固定检出 `dev`**。DSH 日常打开的仓库主目录保留在 `dev`。开工前用 `git status --short --branch` 和 `git worktree list` 核对分支、未提交改动和已有工作树。遇到其他任务留下的改动或其他工作树占用 `dev`，先保留现场并查明归属。
- **在独立 worktree 开发**。开工前在主工作区用 `git pull --ff-only origin dev` 同步基线，再从 `dev` 给每项日常任务创建短期分支和独立 worktree。Codex 使用 `codex/` 分支前缀，例如 `git worktree add -b codex/example-task dist/worktrees/example-task dev`。在任务目录修改、测试和提交。并行指派任务时，为每个负责独立任务的 Agent 指定各自的 worktree 路径和分支。
- **合并后更新主工作区**。任务合入 `dev` 后，在主工作区确认当前分支为 `dev`，远端合并后用 `git pull --ff-only origin dev` 同步，再用 `git status --short --branch` 核对结果。合并只更新目标分支，工作树的检出分支需要单独管理。确认任务已合入且工作树干净后，才移除该任务的 worktree。
- 验收后由维护者将 `dev` 合入 `main`。实际 `npm run release` 只能在 `main` 执行；`--dry-run` 仍会修改文件。发布后将 `main` 的版本及产物改动同步回 `dev`。
- 紧急修复可从 `main` 开分支、PR 到 `main`，随后同步回 `dev`。日常提交和推送 `dev` 不等于部署或发布；部署、发布和推送发布标签仍需明确授权。
- 面向社区的贡献、行为、安全与支持约定见 [CONTRIBUTING.md](CONTRIBUTING.md)、[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)、[SECURITY.md](SECURITY.md) 和 [SUPPORT.md](SUPPORT.md)。

用户会给一份**自包含提示词**（含背景、硬约束、精确落点、验收清单），你按提示词改代码并自测。流程：提示词 → 编程 → 本地 rc → 门禁（测试全绿 + 人工验证）→ 发布 → Gitee 同步。

- **在任务 worktree 改代码、跑测试、构建所需的 rc 产物，按任务提交并推送开发代码**。部署和发布须经用户明确授权。
- 提示词里要求"改完不提交"时，绝对不要 `git commit`
- 改 `public/` 后跑 `npm run sync-plugin` 同步插件包；改 gateway.js 同样靠它同步 gateway.cjs
- 完成报告要含：改动文件清单、验证结果、未提交状态说明（不要只报"完成了"）

## 测试与检查

```bash
npm run check   # 检查 package.json 列出的 JS + node --test tests/*.test.js；数量以本次结果为准
```

改任何 JS 前先看对应测试（tests/gateway.test.js 覆盖网关鉴权/路径穿越/上传/WS idle 等）。

## 已知坑（实测踩过）

1. **pnpm 装插件包**：`pnpm add "file:...tgz"` 前必须 `pnpm remove dsh-remote-plugin`（lock 引用旧 tgz 报 ENOENT）
2. **本地网关是 transient systemd 服务**（systemd-run 拉起）：`systemctl --user restart dsh-remote-gateway.service` 会报 not found；正确做法：`pgrep -f "node .../dsh-remote-plugin/gateway.cjs"` 拿精确 PID 后 `kill`，再 `systemctl --user restart dsh-web`（插件自愈拉起）。**不要用 `pkill -f`**（会匹配到命令自身）
3. **npm registry 慢**：用 `npm_config_registry=https://registry.npmmirror.com`
4. **pnpm minimumReleaseAge**：当天发布的新包安装被拒时，检查 profile 的 `pnpm-workspace.yaml` 有 `minimumReleaseAge: 0`
5. **页面黑屏/功能不见 = 浏览器缓存**：升级后强刷（Ctrl+Shift+R）
6. **DSH 侧探测端点**：网关默认探测 `/` 判断可达性，可用 `DSH_HEALTH_PATH` 覆盖；不能把某个不存在的健康路径当作插件重启条件
7. **session.prompt payload**：必须 `{ sessionId, mode: 'queue', content: [{type:'text', text}] }`——旧 `{sessionId, text}` 格式报 `invalid payload for session.prompt`
8. **goal phase 枚举**：`active|paused|blocked|complete`（'completed' 是事件类型不是 phase；blocked 必须显示）

## 发布流程（用户/CI 侧执行，你一般只负责构建产物）

`npm run release <版本号>`：bump → build-app → publish → `git add -A` commit → push → tag → CI（构建 APK + Windows/Linux/macOS arm64 网关 → 独立仓库 → SHA256SUMS → GitHub Release → npm）。

**发布前置**（用户会要求你做的部分）：
- 更新 `package.json` 的 `updateNotes`（用户可见更新说明，release 会写进 update.json 的 notes/history）
- rc 版本：bump 三处（package.json / public/version.json / packages/plugin/package.json）+ update.json，构建 APK（`npm run build-app`）+ `npm run publish`
- Gitee 同步在发布后本地跑（`scripts/sync-gitee-release.sh` + `sync-gitee-code.sh`，需 GITEE_TOKEN）；**Gitee 附件配额 1GB**（约 6 个版本满）——上传 400 报错时先删旧 release（API 按数字 id 删，保留最近 2 个）

详细命令副作用与分发核验见 [docs/release.md](docs/release.md)。release --dry-run 仍写本地文件；当前 CI 不替代全量本地 check、不构建 HAP；macOS 仅构建 Apple Silicon 单文件网关，含全量检查、ad-hoc 签名与隔离启动冒烟，未做 Apple 公证，仍需用户真机验收。Android RC versionCode 槽需额外核对。发布前枚举 git add -A 将包含的完整范围并取得明确接受。

## 版本策略

- 0.x 阶段高频发版正常；**每次迭代先 rc 版本真机验证，全过才发正式版**
- rc 版本号要有信息量（0.6.5-rc.1、rc.2…），正式版 0.6.5
