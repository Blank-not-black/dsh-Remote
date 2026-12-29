# DSH 插件集成模块

> 源码核对：2026-10-12，仓库 0.7.4；源码能力与历史验收分开说明。[文档首页](../README.md)。


> 状态：现行模块
>
> 核心代码：`packages/plugin/index.mjs`、`packages/plugin/client.js`
>
> 页面：根 `public/plugin.html`、`public/plugin.js`，同步到 `packages/plugin/public/`

## 1. 模块定位

插件把 DSH Remote 接入 DSH Web。它负责在 DSH 内提供入口、挂载 `/remote` 页面、管理内置网关，并把 DSH 原生 commands/agents 能力桥接给远程控制台。

### 多主机迁移

自定义配置按规范化后的 `DSH_HOME` 和 profile 名分配 `p-` 加 24 位十六进制实例目录。旧目录只在归属匹配时复用。端口指向另一实例时，代理、自启管理、停止和更新不得接管另一进程。诊断只携带实例、端口等提示。插件设置页透传设备角色版本、冲突确认和订单报价。回归见 `tests/gateway-profile.test.js`、`tests/phone-settings.test.js`、`tests/plugin-stop-safety.test.js`。

## 2. 代码结构

| 文件 | 作用 |
| --- | --- |
| `index.mjs` | DSH Node half：路由、网关生命周期、管理回退、命令桥接、统计投递 |
| `session-file.mjs` | 在所属会话查找并读取附件，验证引用和内容 |
| `client.js` | DSH client half：侧栏 footer 入口和右侧 shell overlay 抽屉 |
| `public/plugin.html` | 插件内快速状态面板页面 |
| `public/plugin.js` | 网关状态、用量和快捷按钮渲染 |
| `package.json` | 插件元数据与入口 |
| `cordis.patch.yml` | DSH 插件运行环境补丁声明 |

## 3. 当前功能

- 会话附件优先使用宿主的 `events()`。旧版宿主若提供 `page()` 和 `projections()`，先用目标会话的 `sequenced.asOfSeq` 固定本次分页的 `throughSeq`。无效基线直接停止读取。此修复需要更新电脑端插件。用隔离的 0.2.1-rc.2 和 0.3.0-rc.5 宿主验证了上传、原字节下载、跨会话拒绝和带前缀的图片引用。

- DSH 0.3 的本机手动排序通过可选的 `uiWorkspace` 服务同步。Remote 新建会话发出首条消息后，插件调用宿主 `view.syncSessionOrders`，将其加入工作区和单列表的非置顶区首位，保留置顶、后续拖动和当前选中项。按最近更新排序、缺少宿主接口或网关无法确认来源时保留原顺序。
- 在 DSH 原生侧栏注册 DSH Remote 入口。
- 通过 iframe 懒加载快速状态面板，深入管理打开完整控制台。
- 在 DSH Web HTTP Server 上挂 `/remote` 前缀。
- 网关已运行时复用；未运行时按用户意图自启/自愈。
- 优先用 `systemd-run` 启动 transient 网关，失败则 detached spawn 回退。
- 从 `ctx.webServer` 获取真实 DSH host/port，向网关传入 `DSH_UPSTREAM`。
- 管理页在网关不可用时显示插件本地回退状态。
- 斜杠命令兼容 commands.execute 的旧三参数与新四参数方法，见下文。
- 监听 `session/event`，把 usage 投递给网关统计模块。

## 4. 具体实现方式

端口优先级为 `DSH_REMOTE_GATEWAY_PORT` 环境变量、`~/.dsh-remote/gateway-port` 文件、默认 8787。`portInUse()` 在启动前检查端口，避免误杀或覆盖其他服务。

`gatewayRunning()` 通过 `/health?probe=live` 判断网关，并合并同一网关地址的并发查询；DSH 更换回环端口时，`ensureGateway()` 优先让现有网关原地切换。切换请求超时或响应暂不可用时保留现有网关，下次自愈再试。版本或解释器需要更换，或当前网关明确不支持切换时，才回退到重启。自启意图保存在 `gateway.enabled`，用户明确关闭后不能后台拉起。管理代理分别报告超时、连接失败和认证失败；DSH 控制代理保留 `operation` 等查询参数。

插件把 `DSH_REMOTE_ADVERTISE_HOSTS` 和 `DSH_REMOTE_DSH_CONTROL_MODE` 传给网关；前者也会直接合并到 plugin fallback 的 `lanIPs`，确保网关尚未启动时管理页仍能显示 Docker 宿主地址。

插件路由使用 `webServer.register({ kind: 'prefix', path: '/remote' })`。`serveStatic()` 服务插件页面，并代理管理/统计/设备密钥请求到本地网关；网关未运行时返回显式能力为 0 的 fallback，而不是假装完整网关能力存在。

网关桥接 `/remote/*` 前校验管理权限：设备密钥只能调用明确列出的命令、插件管理和 DSH 生命周期接口，其他插件管理控制台路由必须使用主令牌。尤其不能通过 `/remote/admin/api/state` 获得主令牌或其他设备密钥。DSH 主机面板直连仍使用 DSH 自身的登录会话。

`plugin-center.mjs` 按 profile 保存插件任务。锁记录启动者、工作进程及 CLI 子进程 PID，启动 PID 使用独立记录避免覆盖工作进程的锁状态。已知工作进程和 CLI 均退出后，下次状态查询或提交会标记任务中断并解除锁；任何进程存活均保留锁，文件和备份不自动回滚。旧版本没有进程归属的锁需要主机人工核对，可通过 Web/App 的“恢复旧任务”明确确认解除；服务端校验锁 id 与 revision 并保留锁备份，不能靠经过一段时间推断安装已结束。

命令桥按 execute.length===3 调用旧 (agent,line,signal)，否则调用新 (agent,line,[],signal)。新版 DSH connection.authenticatedUrl 可兑换主机 Cookie，动态写入本机私有 Cookie 文件供网关使用；客户端 Cookie 不直接转发为上游身份。

斜杠命令先解析 session 对应 agent；执行成功返回 `executed`，未执行时由客户端回退成普通文本。这样 commands 不绕过 DSH 插件注入边界。

Windows CLI/Desktop 启动配置只由主机可信路径生成，含 profile/上游和实例证据，不接受客户端命令字符串。Desktop 网关控制需要独立归属验证；具体实验边界见[配置](../configuration.md)。插件中心和费用桥接由 plugin-center.mjs 与 insights.mjs 提供，不能把独立网关升级当作主机插件已更新。

## 5. 制作目的

- 让用户可以在原有 DSH 工作流中一键打开远程控制台。
- 把网关生命周期绑定到 DSH 生命周期，同时尊重用户的手动停止意图。
- 复用 DSH 原生 command/agent 能力，不在网关重复实现内部控制逻辑。
- 在网关暂时不可用时仍提供可理解的本地主机状态。

## 6. 生命周期

```text
apply(ctx)
  -> 读取 DSH host/port
  -> 注册 /remote prefix
  -> 监听 session/event 统计
  -> ensureGateway()

DSH restart / plugin reload
  -> 检查用户意图、网关版本、上游地址
  -> 必要时精确终止旧网关
  -> 拉起新网关并等待 health
```

## 7. 边界与禁止事项

- 不在插件中复制完整网关协议；网关仍是 `gateway.js` 的职责。
- 不把上游短时不可达当成网关重启条件。
- 不用 `pkill -f` 清理网关；本地处理必须使用 health/PID 后精确 `kill <pid>`。
- 不直接编辑 `packages/plugin/public/*` 的同步文件。
- 不把插件回退状态宣称为真实网关的设备、事件或统计状态。

## 8. 测试与验收

2026-11-01 开发变更：`task-board.mjs` 增加已发布 schema 7 的只读投影，仍拒绝未知 schema；`teams.mjs` 区分原生接口缺失与鉴权失败，工作区查询支持异步 registry。可选真实安装集成通过 `DSH_TEST_COST_ROOT/TASKBOARD_ROOT/SKILLS_ROOT/CONTEXT_ROOT/TEAMS_ROOT` 指向已校验的发布包，在临时 HOME/profile 挂载验证，不能据此升级真实 profile。

- `tests/plugin-runtime.test.js`：真实挂载、管理回退和 command/agent 链路。
- `tests/plugin-autostart.test.js`：systemd-run 失败时的 fallback 启动、管理和停止。
- `tests/network-regression.test.js`：上游不可达不触发重启。
- `tests/plugin-icon.test.js`：插件入口图标约束。
- 本地实装若被明确要求，必须额外核对 profile 包版本、网关 PID、端口和 `/health`，不能以测试代替安装。

## 9. 修改前检查清单

- 是 DSH 原生能力桥接，还是网关能力？归属是否正确？
- 是否会影响 plugin mode 和 standalone gateway mode？
- 是否改变网关启动/停止、端口或 DSH 重启行为？
- 是否需要更新 `packages/plugin` 同步产物？
- 是否同时覆盖 systemd-run 和 detached spawn？

## 10. 未决事项

- systemd-run、用户服务和 detached spawn 的统一日志/状态模型仍可进一步收敛，但不应改变当前自愈边界。
