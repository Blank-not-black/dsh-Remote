/**
 * 主机监控示例 · 电脑端适配 / 远程专属插件处理函数（教学示例，不是完整 DSH 插件包）。
 *
 * 重要边界：
 * - 本文件只定义扩展，**不会在导入时注册或安装**；仓库的 validate / preview 工具也从不导入或执行它。
 * - `register()` 只在真实 DSH 插件生命周期里由插件入口显式调用。是否安装、启用、向哪台设备授权，均由用户通过
 *   DSH 的正式流程确认；示例本身不申请额外权限、不开放公网、不发布。
 * - 只读：只调用 node:os 读取 CPU/内存占用率，不访问会话、文件、网络或模型；不导入任何浏览器代码。
 * - 方法清单与权限以 ./manifest.json 为准；`sample` 声明为 read + monitor.read，不需要 expectedRevision 或幂等写语义。
 *   若把它改造成写操作：必须要求并校验 expectedRevision、保证同一 requestId 幂等；结果未知时先查询状态，不能盲目重放。
 * - 权限清单不提供进程隔离：DSH 插件与宿主通常同进程，安装即信任电脑端代码。
 *
 * 从 remote/ 到仓库根是四级：remote → host-monitor → remote-extensions → examples → 仓库根。
 * 在真实 DSH 插件中使用时，SDK 应由插件自己的依赖/打包方式提供，不要假设这个仓库相对路径在安装后仍存在。
 */
import os from 'node:os'
import { readFileSync } from 'node:fs'
import {
  defineRemoteExtension,
  registerRemoteExtension,
} from '../../../../packages/plugin/remote-extension-sdk.mjs'

const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'))
const pageTemplate = JSON.parse(readFileSync(new URL('./overview.json', import.meta.url), 'utf8'))

function clampPercent(value) {
  if (!Number.isFinite(value)) return 0
  return Math.round(Math.min(100, Math.max(0, value)))
}

// 首次采样用开机以来的平均占用率；同一进程后续采样用两次 os.cpus() 计数器差值，避免瞬时噪声。
let previousCpuSample = null

function measureCpuPercent() {
  const cpus = os.cpus()
  if (!Array.isArray(cpus) || cpus.length === 0) throw new Error('os.cpus() 没有返回处理器计数器')
  let idle = 0
  let total = 0
  for (const cpu of cpus) {
    const times = cpu && cpu.times
    if (!times) throw new Error('os.cpus() 返回的处理器缺少 times')
    const values = [times.user, times.nice, times.sys, times.idle, times.irq]
    if (!values.every(value => Number.isFinite(value) && value >= 0)) throw new Error('os.cpus() 计数器不是有效数字')
    idle += times.idle
    total += values.reduce((sum, value) => sum + value, 0)
  }
  if (!(total > 0)) throw new Error('os.cpus() 计数器总和为零')
  let percent
  if (previousCpuSample && total > previousCpuSample.total) {
    const totalDelta = total - previousCpuSample.total
    const idleDelta = Math.max(0, idle - previousCpuSample.idle)
    percent = ((totalDelta - idleDelta) / totalDelta) * 100
  } else {
    percent = ((total - idle) / total) * 100
  }
  previousCpuSample = { idle, total }
  return clampPercent(percent)
}

function measureMemoryPercent() {
  const total = Number(os.totalmem())
  const free = Number(os.freemem())
  if (!(total > 0) || !Number.isFinite(free)) throw new Error('无法读取系统内存信息')
  return clampPercent(((total - Math.min(Math.max(free, 0), total)) / total) * 100)
}

/** 一次只读采样；任何一项不可用都抛错，由调用方降级，绝不把未知值伪造成 0。 */
function measure() {
  return {
    cpu: measureCpuPercent(),
    memory: measureMemoryPercent(),
    sampledAt: new Date().toISOString(),
  }
}

function healthyRemote(metrics) {
  return {
    view: { data: true, empty: false, loading: false, error: false, denied: false },
    metrics: { cpu: metrics.cpu, memory: metrics.memory },
    sampledAt: metrics.sampledAt,
    stale: false,
  }
}

function failedRemote() {
  return {
    view: { data: false, empty: false, loading: false, error: true, denied: false },
    metrics: { cpu: null, memory: null },
    sampledAt: null,
    stale: false,
  }
}

/**
 * render(ctx)：打开或重新同步插件页时返回页面定义（不是运行时快照）。
 * 只在这里读取本地占用率；不隐式开始长期任务，也不产生付费操作。
 */
function render(ctx) {
  const entry = ctx && typeof ctx === 'object' && typeof ctx.entry === 'string' ? ctx.entry : 'plugins'
  let remote
  try {
    remote = healthyRemote(measure())
  } catch {
    // 不在响应里泄露系统错误细节；页面用 error 视图显示超时/失败降级文案。
    remote = failedRemote()
  }
  return {
    ...pageTemplate,
    meta: { ...pageTemplate.meta, entry },
    state: {
      remote,
      local: { ...(pageTemplate.state && pageTemplate.state.local ? pageTemplate.state.local : {}) },
    },
  }
}

const methods = {
  /**
   * sample：用户点击“刷新”时才执行的一次只读采样。
   * 返回 { remote, result }：运行时把 remote 顶层键合并进 state.remote（revision+1），result 随回执返回。
   */
  sample() {
    let metrics
    try {
      metrics = measure()
    } catch {
      return {
        status: 'failed',
        error: { code: 'monitor-unavailable', message: '本机占用率暂时不可用，未读取到新的采样值。' },
      }
    }
    return {
      remote: healthyRemote(metrics),
      result: { sampledAt: metrics.sampledAt, readOnly: true },
    }
  },
}

/** 经 SDK 在本地校验清单与 handlers 基本形状；defineRemoteExtension 不连接宿主、不注册。 */
export const definition = defineRemoteExtension(manifest, { render, methods })

/**
 * 真实插件入口在激活时显式调用它（需要宿主发布 Remote UI 桥）。
 * 本示例故意不在模块顶层调用；直接 import 本文件不会出现在任何主机的扩展目录里。
 */
export function register() {
  return registerRemoteExtension(definition)
}

export { definition as remoteExtension }
export default definition
