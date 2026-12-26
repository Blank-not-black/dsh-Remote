# DSH Remote 开发指南

DSH Remote 包含单文件网关、DSH 插件、零构建 WebUI、Android 和 HarmonyOS 客户端，以及可选的云中转。按任务查阅[模块索引](docs/modules/README.md)、[开发与测试](docs/development.md)和[使用说明](docs/usage.md)。进入 `harmonyos/` 前先读 [harmonyos/AGENTS.md](harmonyos/AGENTS.md)。

## 双机开发

双机默认只同步开发进度。当前 Codex 在本机开发、审查和验证，合入后用 `$codex-peer` 的 `sync` 快进对端 `dev`，用 `status --repo dsh-remote` 核对结果。对端离线或分叉时保留现场。仅当用户在当次请求明确要求派工或双端验证时，才使用下面的委派、审查、回收或双端测试流程。

1. **发起端主导任务**。用户在哪端发起，哪端就负责分工、审查、验收和汇报。只有用户明确要求时才安排另一端开发、只读审查或验证。台式机保留 Git 合并职责。执行端只在指定工作树内工作，返回改动、测试和限制，不再委派，不自行同步，不执行 Git 或交付操作。
2. **对齐基线**。发起端用 `status --repo dsh-remote` 核对现场。以合并中心本地 `dev` 为基线，`sync` 只快进。遇到分叉、未提交改动或基线变化就保留现场并检查。离线时先做独立工作，标明未同步和未验证项。
3. **独立开发**。`delegate` 和 `review` 先同步并创建独立工作树。按接收端配对策略，开发可在本次任务工作树内自动写入，禁止修改主工作树或其他任务目录。`delegate --manual` 保留逐次确认。`review` 始终只读。
4. **发起端回收**。用 `result ID` 查看回执，超时先查原任务。用 `collect ID` 将改动收至发起端独立审查工作树，新文件首次收取时逐项核对并用 `--include` 指定。核对差异和测试，回收不等于合入。
5. **合入与复验**。台式机按授权在本机对应工作树提交并用 `land ID --expect 完整提交号` 快进合入，将结果同步到另一端。普通本地任务合入后用 `sync`。核对两端提交及文件树。`verify` 仅测登录自启动，`verify --full` 在两端当前 `dev` 上运行全量检查。确认验收且工作树干净后才用 `finish ID` 清理。推送、打标签、发布和部署需用户另行明确授权。

## 工作区与交付

- 主工作区固定在 `dev`。先用 `git status --short --branch` 和 `git worktree list` 核对现场。保留已有改动，查明分支占用后，在主工作区执行 `git pull --ff-only origin dev`。双机协作时由台式机合并中心执行，另一端通过 `sync` 对齐。
- 每个独立开发任务从 `dev` 创建短期分支和独立 worktree。Codex 使用 `codex/` 前缀。并行写任务各自隔离。在任务目录修改、测试、构建和提交。
- 日常开发按授权小步提交，推送需另行明确授权，普通 PR 目标为 `dev`。用户要求不提交时保留本地改动。合入后在主工作区确认分支、快进同步并复查状态。只移除已合入、干净且无需保留产物的任务工作树。
- 报告改动文件、验证结果、跳过与未测项、未提交状态和产物位置。区分本地构建、真机安装、线上部署和正式发布。

## 不可破坏的约束

- 不新增依赖或 CDN 脚本。网关只用 Node 内置模块，测试用 `node:test` 和内置 `fetch`，前端校验用 `crypto.subtle`。Android 新增能力用系统 API。鸿蒙只用系统 ArkUI 和 SDK，不引第三方 har，允许已有官方 Hypium、Hamock 测试依赖。
- 保留单文件网关和零构建纯 JS 前端。已有随包资源按[发布指南](docs/release.md)校验，保留许可证。README 避免“原生 App”“唯一”“首创”等宣传用语，不贬低竞品。
- 测试不碰真实 `~/.dsh-remote`、用户会话、凭据或生产服务。用 `mkdtemp` 隔离 HOME、USERPROFILE、DSH_HOME 和 DSH_REMOTE_FS_ROOT，清代理，固定测试 TOKEN，绑定回环地址。结束时精确停止测试子进程并清理临时目录。
- 不提交签名材料、本地配置或私密日志。安装、部署、发布和推送发布标签需要明确授权。

## 修改与验证

| 改动 | 做法 |
| --- | --- |
| WebUI、网关、插件 | 修改根 `public/`、`gateway.js`、`gateway-stats.cjs` 或插件自有源码。运行 `npm run sync-plugin`。核对 `packages/plugin/gateway.cjs` 与网关一致。历史同步副本 `packages/plugin/public/app.js` 和 `packages/plugin/public/index.html` 不手改、不提交。 |
| 云中转 | 修改 `relay/*.cjs` 源码，运行同步命令生成网关内嵌段。单独核对 broker 部署范围。新增 Web 资源检查基础档允许路径。跨域回归覆盖预检、实际请求与错误响应，检查响应头和内容。 |
| DSH 协议 | 对照 [接口约定](docs/modules/01-contracts.md)。保留旧宿主兼容性，区分方法未挂载、权限和业务错误。用隔离的实际宿主复验，确认测试未因环境变量或版本判断而跳过。 |
| 设备 | 记录设备、实际包名、版本码、覆盖安装与保留数据情况。区分合成夹具、模拟器和真机结果。鸿蒙单独构建签名，主发布 CI 不生成 HAP。 |

改 JS 前读相应测试。先运行定向测试，再在交付前运行 `npm run check` 和 `git diff --check`。按本次输出报告通过、失败和跳过数量。CI 不替代本地全量检查或真机验收。

- 中转专项用 `node --test tests/relay.test.js tests/relay-e2ee.test.js tests/sponsorship.test.js`。
- 宿主联调将 `DSH_TEST_CLI_ROOT` 指向匹配版本的 `@deepseek-ai/dsh` 包目录，使用满足该版本 engines 的 Node。运行 `node --test tests/installed-dsh.test.js`，再单独设置 `DSH_TEST_CHAT_FILES_ONLY=1` 验证附件。优先复用本机已验证的隔离宿主。详见[测试指南](docs/modules/10-tests-qa.md)。
- 实时通道保持下行协议，不发送应用层心跳。探活默认请求上游根路径，短暂离线只标记降级。斜杠命令通过插件执行。会话请求保留 `sessionId`、`mode: 'queue'` 与结构化 `content`。目标阶段为 `active|paused|blocked|complete`。

## 候选版与发布

1. 每轮先建 `x.y.z-rc.N` 真机验收。更新 `package.json`、锁文件、插件版本与 `updateNotes`。按 `scripts/android-version.mjs` 递增并记录已交付的版本码，同版本重建不重复计数。
2. `npm run build-app` 后运行 `npm run publish` 生成本地 APK、版本文件和更新清单。核对三份 APK、清单与插件包哈希。切勿将本地准备误写成 `npm publish`。本地 RC 不覆盖开发分支的正式版 APK 和更新清单。
3. 全部验收后由维护者将 `dev` 合入 `main`。发布前先列出 `git add -A` 的完整范围并取得用户明确接受。仅在 `main` 执行获准的 `npm run release`，其 `--dry-run` 也会改文件。
4. 按[发布指南](docs/release.md)核对 GitHub、独立仓库、npm 和 Gitee。发布提交与紧急修复都要同步回 `dev`。运行时排障见[故障排查](docs/troubleshooting.md)，贡献与安全约定见 [CONTRIBUTING.md](CONTRIBUTING.md) 和 [SECURITY.md](SECURITY.md)。
