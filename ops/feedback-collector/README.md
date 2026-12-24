# 反馈收集器

Python 标准库服务，与客户端、网关共同完成普通反馈、可选诊断附件、中央公告和公开投票统计。

## 部署文件与核验

一起部署 `server.py`、`diagnostic-schema.json`、`public_polls.py`。白名单由根目录 `npm run sync-plugin` 生成；不要仅覆盖 `server.py`。投票模块来自现有线上服务，已纳入源码，避免更新反馈功能时丢失 `/public-polls.json`。

`GET /health` 返回 `protocol: 2`、正文/投票/请求体预算、正文摘要和诊断报告编号回执能力，以及运行进程启动时加载的源码和白名单 SHA-256。通过客户端实际 HTTPS 域名读取这些字段并与待部署文件比较，不能只看文件上传成功或服务 active。

普通反馈上限为 20000 个 UTF-16 单元，请求体上限 256 KiB；投票仍为 2000。JSONL 写入、flush 和 fsync 成功后才返回正文 `messageSha256`；保存诊断时返回 `clientDiagnosticsReceived`。客户端和网关仍需同步升级。网络结果不确定时不自动重发。

## 更新步骤

1. 先运行 `node --test tests/diagnostic-feedback.test.js` 和全量 `npm run check`。
2. 核对当前 systemd 服务的运行用户、工作目录和启动文件，记录现有 `/health`、公告文件摘要及公开投票结果。不要输出真实反馈正文或联系方式。
3. 将三份文件上传到服务目录内的独立暂存目录，逐一比较 SHA-256；校验 Python 语法、JSON 和模块导入。不要修改 `data/`。
4. 在权限为 0700 的备份目录保存当前代码、白名单（若存在）、投票模块和数据快照。用 `os.replace` 替换代码文件，再重启已确认的 `feedback-collector.service`。
5. 通过服务内部地址和客户端 HTTPS 地址读取 `/health`，确认源码/白名单摘要与限制；核对公告、投票汇总及原反馈数据。失败时恢复代码并重启，数据保持原样。
6. 用隔离网关发一条标明「验收测试」的合成反馈，检查长正文、可选诊断、网关回执与 JSONL 记录摘要。不要把 HTTP 200 当作正文和附件都已保存，也不要在结果不确定时重复提交。

公开投票只返回最新已公布投票的选择题累计数，不公开反馈记录、IP、联系方式或填空答案。回归测试同时覆盖该隐私边界和升级兼容。

## 监控页私有反馈

仅适用于收集器与中转同机且所有只读监控人员均获准阅读反馈的场景。将本目录的 `monitor_feedback.py` 和配套 `public_polls.py` 独立安装到 `/opt/dsh-monitor-feedback/`，无需改动或重启公开收集器。核对两个 systemd 单元中的用户、组、数据路径后安装并启用 `dsh-monitor-feedback.timer`。它每 30 秒以收集器用户运行一次，原子更新 `/run/dsh-monitor-feedback/snapshot.json`（目录 0750，文件 0640，中转组只读）。不要将该目录映射到 Web 服务器。

给中转进程设置 `DSH_RELAY_MONITOR_FEEDBACK=/run/dsh-monitor-feedback/snapshot.json` 并重启。仅 `GET /sponsor/api/operations/feedback` 使用这份快照，沿用只读监控密钥，禁止缓存。未配置、读取失败或快照超过两分钟时返回 503，不影响中转概况。公告、反馈源文件、快照上限分别为 512 KiB、32 MiB、8 MiB。停用时撤下环境变量和定时器，清理私有快照。

快照不复制联系方式、IP、服务器信息或诊断附件等字段。用户自行写入正文的信息会原样显示。公开统计与看板共用验票规则，只有私有快照保留有效答卷的非空留言及普通反馈正文。

## 跨机合成快照演练

`drill/` 仅演练传输，不读取上面的真实快照。源机创建没有业务组权限的专用账户，限制公钥来源和执行命令，使用 `restrict` 和固定的 `python3 -I -B .../fixture.py`。脚本只接受 `fixture-v1`，生成一条带时间戳的固定测试反馈。不要向此账户开放收集器目录。

目标机用单独的非登录账户 dsh-fixture-pull，在 /opt/dsh-feedback-drill 安装 pull.py 和本地 ssh_config。后者定义 source，固定用户名、目标、端口、专用密钥及核验过的 known_hosts，启用 StrictHostKeyChecking、IdentitiesOnly、BatchMode、ClearAllForwardings，关闭 ForwardAgent。密钥和部署地址不进仓库。

使用配套同名单元临时启动 dsh-feedback-drill.timer，检查多次执行成功后停止定时器。输出仅保留 /run/dsh-feedback-drill/snapshot.json，目录 0700，文件 0600。接收端只认合成格式，拒绝超过 8 MiB、倒序、超时或非预期内容。旧快照不会因收到坏数据被替换。可用 `python -B ops/feedback-collector/drill/test_pull.py` 复测。

正式迁移需要另行授权和独立的真实快照读取路径。演练文件不能作为生产输入。保持来源单一，按原生成时间检查新鲜度，并验证监控鉴权及超过两分钟时的 503 响应。

## 2026-10-30 部署记录

已升级 `feedback-collector.service`；回滚备份位于服务器 `/home/ubuntu/feedback-collector/backups/feedback-v2-20261030T105506Z`。该目录包含旧代码、原反馈/公告快照及部署校验记录，仅服务账号可访问。回滚时只恢复代码，不用旧快照覆盖升级后收到的反馈。

内部地址和实际 HTTPS `/health` 的源码/白名单摘要均与本次上传文件一致。原反馈数据、公告和公开投票汇总保持一致。通过隔离网关提交的合成验收正文为 20000 个 UTF-16 单元，含 160 条客户端诊断；记录摘要及附件逐项匹配，修复后的网关收到完整保存回执。详见[链路验收](../../docs/diagnostic-feedback.md)。
