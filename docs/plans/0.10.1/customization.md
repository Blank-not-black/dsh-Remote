# 使用自定义页面

## 在电脑导入页面包

1. 在电脑本机登录网关管理页，打开「设备与访问」中的「管理页面包」。选择可信来源的 `.dshui` 文件，检查名称、版本、数据源和摘要，再确认导入。
2. 选中目标设备的独立密钥，在「扩展授权」里添加该包。没有独立授权的设备看不到这个包。共享令牌不能代替设备授权。
3. 手机或桌面 WebUI 连接同一主机，打开「更多 → 自定义页面 → 刷新列表」。如果列表为空，先核对主机、独立设备密钥、授权版本和包的启用状态。
4. 更新或回滚后，重新核对并授权，再打开页面。停用或卸载会让旧页面失效。导入相同版本号的不同文件也必须重新确认。

## 制作第一个包

从仓库根目录运行以下两条命令。目标文件应选未占用的路径。

```sh
node scripts/dshui.mjs pack examples/dshui/system system.dshui
node scripts/dshui.mjs inspect system.dshui
```

[电脑速览示例](../../../examples/dshui/system/manifest.json)由清单与页面 JSON 组成。静态页面使用包内数据，`system` 可显示主机指标，`feed` 接收同一宿主上可信插件显式发布的数据。所有获准设备都可能读到这份数据，请勿传入密钥、私人会话或设备专属内容。

页面包只允许本地 `set` 操作，不携带脚本。需要调用主机方法时，由可信 DSH 插件通过 [SDK](../../../packages/plugin/remote-extension-sdk.mjs) 注册扩展并单独授权。插件运行在宿主进程内，安装前请核对来源。详见 [Remote UI v1](remote-ui-v1.md) 和 [开发说明](../../../packages/plugin/skills/dsh-remote-extension-dev/SKILL.md)。

## 在 RC3 试用图表

从仓库根目录运行 `node scripts/dshui.mjs pack examples/dshui/trends trends.dshui`，使用同样的导入和授权步骤打开[一周专注记录](../../../examples/dshui/trends/manifest.json)。示例使用固定数据。展开图表下方的「数据」可读到各日数值，拖动目标滑块可以观察刻度线位置变化。页面内的随手记不会保存到磁盘。

折线图和柱状图使用 `data.chart`，声明式画布使用 `draw.canvas`，淡入使用 `motion.basic`。建议把这些能力设为可选，为图形提供文字替代。更换页面包版本仍需重新授权。
