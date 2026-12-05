/*
 * Guided onboarding for the HarmonyOS client.
 *
 * Pure state machine: no network, no UI, no persistence. The Web/Android guide in
 * `public/onboarding.js` and `docs/onboarding-guided-practice.md` defines the order,
 * the skip/pause rules and the completion gates that are mirrored here.
 *
 * Progress only remembers schema, step and status. The accepted-message flag is
 * deliberately kept out of storage: it belongs to one connection and one session and
 * must never be reused across hosts or conversations.
 */

export const ONBOARDING_SCHEMA: number = 1

export type OnboardingStatus = 'new' | 'paused' | 'complete' | 'skipped'

export interface OnboardingProgress {
  schema: number
  step: number
  status: OnboardingStatus
}

export interface OnboardingStep {
  id: string
  title: string
  body: string
  tips: string[]
  action: string
  /** Existing control id on the HarmonyOS side this step points at. */
  target: string
}

export interface OnboardingLive {
  connected: boolean
  session: boolean
  sessionReady: boolean
  sent: boolean
}

export interface OnboardingNotice {
  sent: boolean
  sessionId: string
}

export interface OnboardingRestartCopy {
  name: string
  description: string
}

export const ONBOARDING_STEPS: OnboardingStep[] = [
  {
    id: 'connect',
    title: '先连接你的电脑',
    body: '手机是遥控器，DSH 和模型运行在电脑上。电脑需要开机，DSH 与 Remote 网关需要保持运行。',
    tips: [
      '在电脑的 DSH 中安装 Remote 插件并打开连接向导：手机可以扫码配对、粘贴配对链接，或填写网关地址与访问令牌。下载安装包的二维码只能安装，不能配对。',
      '同一 Wi-Fi 下可使用局域网地址。离开家后需要可达的中转或组网地址；手机里的 localhost 指向手机自己。加密中转主机请先导入配对文件。',
      '配对链接和访问令牌包含凭证，请不要公开截图。返回主机列表后可以重新扫码或修改地址。',
    ],
    action: '查看主机与连接',
    target: 'setup_connect',
  },
  {
    id: 'session',
    title: '选择工作区，打开一段对话',
    body: '工作区是电脑上的项目目录；会话是在这个目录里进行的一段对话。可以打开已有会话，也可以新建。',
    tips: [
      '新建时先确认工作区名称和完整路径，再选主机提供的对话类型。不确定时保留「跟随主机默认」。',
      '没有可选工作区时，先在「工作区」里登记电脑目录。这里选择的是电脑目录，不是手机目录。',
      '切换主机会切换对应的工作区和历史；请先确认页面显示的主机。',
    ],
    action: '选择或新建会话',
    target: 'open_create',
  },
  {
    id: 'message',
    title: '亲手发出第一条消息',
    body: '在下方输入需求，点击「发送」。消息会发给当前电脑的 DSH，使用你已配置的模型和额度。',
    tips: [
      '输入区的「模型」按钮可以选择模型与思考深度；「命令」提供常用指令。不确定时保留主机默认设置。',
      '会话繁忙时轻点是排队；在「发送设置」里可以改成轻点插队，或长按发送键切换本次的发送方式。',
      '引导不会替你发送，也不会改写草稿。暂时不想调用模型时，可以跳过这一步。',
    ],
    action: '定位输入框',
    target: 'composer',
  },
  {
    id: 'results',
    title: '看懂回复、审批和发送结果',
    body: '「已发送」表示主机已接受，不代表模型已经回复。运行状态、对话记录和待处理事项会告诉你下一步。',
    tips: [
      '出现审批或提问时，先看具体内容，再允许、拒绝或回答。「操作」里可以请求停止本轮。',
      '网络断开或「结果未确认」时，先核对历史和操作回执；重复发送可能执行两次。',
      '模型或权限报错会保留在对话里。重试前先看错误原因，必要时查看连接状态或写反馈。',
    ],
    action: '查看待处理请求',
    target: 'open_pending',
  },
  {
    id: 'files',
    title: '分清图片附件和文件传输',
    body: '输入区的「图片」用来附上截图或照片；「文件」页用来浏览、上传和下载电脑文件。',
    tips: [
      '选择图片后先看附件预览，再随消息发送。能否理解图片取决于主机模型或图片理解插件。',
      '「附件」用于普通文件：上传到当前电脑、当前目录。上传前确认路径，上传后核对列表与进度；传到电脑不等于已作为对话附件发送。',
      '本步只带你查看入口，不会自动选择或上传任何文件。',
    ],
    action: '打开文件页',
    target: 'open_host_files',
  },
  {
    id: 'branch',
    title: '从一条回复继续尝试另一条思路',
    body: '一轮回复结束后，结果栏可出现「从此处分支」。分支会创建另一段会话，从选定位置继续。',
    tips: [
      '适合比较另一种方案，同时保留原会话。分支不会撤销已经修改的文件。',
      '看不到按钮时，可能还没有完整回复，或当前主机、会话不支持分支；可以跳过，不需要为了学习额外运行任务。',
      '引导只定位分支入口，不会替你创建分支。',
    ],
    action: '回到会话查看分支入口',
    target: 'fork_',
  },
  {
    id: 'diagnosis',
    title: '遇到异常，先做只读诊断',
    body: '鸿蒙端当前没有手机网页与 Android 版的「AI 排查」面板。可以先打开只读的「连接状态」，再按需要写反馈。',
    tips: [
      '连接状态显示手机到网关、网关到 DSH 以及两条事件通道的状态，可重新同步目录与历史并保留当前草稿。',
      '复制到剪贴板的诊断摘要只包含版本、连接方式和状态，不含令牌、地址或会话内容。',
      '这一步只打开只读页面，不会开始诊断会话、调用模型或提交反馈。',
    ],
    action: '打开连接状态',
    target: 'open_connection_status',
  },
  {
    id: 'feedback',
    title: '写一条能复现问题的反馈',
    body: '不需要 GitHub 账号。从会话列表的「公告」进入反馈页即可填写，反馈由当前网关转发。',
    tips: [
      '按顺序写：在哪个页面 → 点了什么 → 预期发生什么 → 实际发生什么。补充是否每次出现，以及 App 和电脑系统。',
      '「附加网关诊断摘要」由你自己决定是否打开；不要在描述中公开令牌、配对码或密钥。',
      '只有服务器确认后才会显示发送成功。现在只是学习入口，不必为了完成引导提交测试反馈；引导也不会代填。',
    ],
    action: '打开反馈表单',
    target: 'community_feedback_message',
  },
]

export function stepCount(): number {
  return ONBOARDING_STEPS.length
}

function validStatus(value: string): boolean {
  return value === 'new' || value === 'paused' || value === 'complete' || value === 'skipped'
}

export function defaultProgress(): OnboardingProgress {
  return { schema: ONBOARDING_SCHEMA, step: 0, status: 'new' }
}

/** Reads only schema, step and status; anything else is dropped instead of trusted. */
export function parseProgress(raw?: string): OnboardingProgress {
  if (!raw) return defaultProgress()
  try {
    const value = JSON.parse(raw) as OnboardingProgress
    if (value?.schema === ONBOARDING_SCHEMA && Number.isInteger(value.step) && value.step >= 0 &&
      value.step < ONBOARDING_STEPS.length && validStatus(value.status)) {
      return { schema: ONBOARDING_SCHEMA, step: value.step, status: value.status }
    }
  } catch {
  }
  return defaultProgress()
}

/** Minimal durable record: no tokens, addresses, session ids, messages or drafts. */
export function encodeProgress(progress: OnboardingProgress): string {
  return JSON.stringify({ schema: ONBOARDING_SCHEMA, step: progress.step, status: progress.status })
}

/** A reload after an accepted message must not invite a second practice send. */
export function persistedProgress(progress: OnboardingProgress, sent: boolean): OnboardingProgress {
  return { schema: ONBOARDING_SCHEMA, step: progress.step === 2 && sent ? 3 : progress.step, status: progress.status }
}

export function startProgress(progress: OnboardingProgress, reset: boolean): OnboardingProgress {
  if (reset || progress.status === 'complete' || progress.status === 'skipped') {
    return { schema: ONBOARDING_SCHEMA, step: 0, status: 'paused' }
  }
  return { schema: ONBOARDING_SCHEMA, step: progress.step, status: 'paused' }
}

export function pauseProgress(progress: OnboardingProgress, sent: boolean): OnboardingProgress {
  const step = progress.step === 2 && sent ? 3 : progress.step
  return { schema: ONBOARDING_SCHEMA, step: step, status: 'paused' }
}

export function skipAllProgress(progress: OnboardingProgress): OnboardingProgress {
  return { schema: ONBOARDING_SCHEMA, step: progress.step, status: 'skipped' }
}

export function advanceProgress(progress: OnboardingProgress, skip: boolean, ready: boolean): OnboardingProgress {
  if (!skip && !ready) return progress
  if (progress.step >= ONBOARDING_STEPS.length - 1) {
    return { schema: ONBOARDING_SCHEMA, step: progress.step, status: 'complete' }
  }
  return { schema: ONBOARDING_SCHEMA, step: progress.step + 1, status: progress.status }
}

export function backProgress(progress: OnboardingProgress): OnboardingProgress {
  return { schema: ONBOARDING_SCHEMA, step: progress.step > 0 ? progress.step - 1 : 0, status: progress.status }
}

/** Steps 1-3 gate on real acceptance; the remaining steps only need to be read. */
export function stepReady(progress: OnboardingProgress, live: OnboardingLive): boolean {
  if (progress.step === 0) return live.connected
  if (progress.step === 1) return live.connected && live.session && live.sessionReady
  if (progress.step === 2) return live.connected && live.session && live.sent
  return true
}

export function statusText(progress: OnboardingProgress, live: OnboardingLive): string {
  if (progress.step < 3 && stepReady(progress, live)) return '✓ 已确认这一步，可以继续。'
  if (progress.step < 3 && !live.connected) {
    return '尚未确认电脑连接。先打开主机与连接，确认地址和电脑上的 DSH 正在运行。'
  }
  if (progress.step === 1) return '等你打开会话并加载历史后，这一步才会完成。'
  if (progress.step === 2 && !live.session) return '当前没有打开会话，先打开或新建一段会话。'
  if (progress.step === 2) return '等待主机确认接受你发出的普通消息；点击发送或「结果未确认」都不算完成。'
  return '先看说明，需要时再打开入口练习；不必真的执行操作。'
}

function done(progress: OnboardingProgress): boolean {
  return progress.status === 'complete' || progress.status === 'skipped'
}

/** Hidden after completion or a whole-guide skip; existing users with sessions start hidden. */
export function entryVisible(progress: OnboardingProgress, hasSessions: boolean): boolean {
  if (done(progress)) return false
  return !(progress.status === 'new' && hasSessions)
}

export function entryTitle(progress: OnboardingProgress): string {
  if (progress.status === 'paused') return '继续新手引导 · ' + (progress.step + 1) + '/' + ONBOARDING_STEPS.length
  return '第一次用？一步一步带你上手'
}

export function entryDetail(): string {
  return '每次只做一件事，随时暂停或跳过。'
}

export function restartCopy(progress: OnboardingProgress): OnboardingRestartCopy {
  return {
    name: '新手引导',
    description: done(progress) ? '重新查看连接、对话与常见操作' : '按步骤熟悉连接、对话与常见操作',
  }
}

export const EMPTY_NOTICE: OnboardingNotice = { sent: false, sessionId: '' }

/**
 * Records the accepted receipt for a normal message. Callers pass the session the host
 * accepted the message for; the flag stays valid only while that session is active.
 * Clicking send, an unknown result, a rejection or a slash command never reaches here.
 */
export function acceptNotice(progress: OnboardingProgress, active: boolean, sessionId: string): OnboardingNotice {
  if (!active || !sessionId || progress.step !== 2) return EMPTY_NOTICE
  return { sent: true, sessionId: sessionId }
}

export function noticeSent(notice: OnboardingNotice, sessionId: string): boolean {
  return notice.sent && sessionId !== '' && notice.sessionId === sessionId
}
