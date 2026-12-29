import { cameraPicker, camera } from '@kit.CameraKit'
import { Theme, Design } from '../models/Theme'
import { image } from '@kit.ImageKit'
import { fileIo as fs, picker } from '@kit.CoreFileKit'
import { util } from '@kit.ArkTS'
import { AppState } from '../services/AppState'
import { GatewayApi, ErrorRpcRejected } from '../services/GatewayApi'
import { FileExporter } from '../services/FileExporter'
import { ImageDecoder } from '../services/ImageDecoder'
import { AppNav } from '../common/AppNav'
import { Constants } from '../common/Constants'
import { StorageService } from '../services/StorageService'
import { SessionView } from '../models/SessionView'
import { ChatMessage } from '../models/ChatMessage'
import { MsgDataSource } from '../models/MsgDataSource'
import { PendingApproval, PendingQuestion } from '../models/PendingItem'
import {
  SessionHistoryPayload, SessionPromptPayload, TextBlock, ImageBlock, AnswerItem,
  SessionModelsPayload, SelectModelPayload, SessionCancelPayload
} from '../models/RpcPayloads'
import { ModelGroup, ModelEntry, CurrentModel, EffortOption } from '../models/ModelInfo'
import { MarkdownView } from '../components/MarkdownView'
import { I18n } from '../common/I18n'
import { SkeletonModels } from '../components/SkeletonList'

/**
 * 提问选项选择状态（每题一份）。
 */
class ChoiceState {
  requestId: number
  qIndex: number
  selected: string[]
  custom: string

  constructor(requestId: number, qIndex: number, selected: string[], custom: string) {
    this.requestId = requestId
    this.qIndex = qIndex
    this.selected = selected
    this.custom = custom
  }
}

/** 已解码的消息图片（按消息 seq + 图索引定位） */
class DecodedImage {
  seq: number
  index: number
  pixelMap: image.PixelMap

  constructor(seq: number, index: number, pixelMap: image.PixelMap) {
    this.seq = seq
    this.index = index
    this.pixelMap = pixelMap
  }
}

/** 待发送的图片附件 */
class AttachmentItem {
  name: string
  mediaType: string
  data: string

  constructor(name: string, mediaType: string, data: string) {
    this.name = name
    this.mediaType = mediaType
    this.data = data
  }
}

/**
 * 会话详情视图（可内嵌组件）：历史消息、实时回复、发送、审批/提问处理。
 * 会话事件经 AppState.chatSink 回调实时追加。
 *
 * 由 ChatPage（@Entry 壳，手机端）与 TabletIndex 的 navDestination
 * builder（平板分栏右栏）共同复用；sessionId 由宿主传入，
 * 返回/关闭经 AppNav 双模式分发（手机 router / 平板 NavPathStack）。
 */
@Component
export struct ChatView {
  /** 目标会话 id；宿主 aboutToAppear 前赋值（@Prop 会在首帧前同步） */
  @Prop @Watch('onSessionIdChange') sessionId: string = ''
  @StorageLink('appState') appState: AppState = AppState.instance
  @StorageLink('connectionGeneration') @Watch('onConnectionChanged') connectionGeneration: number = 0
  /** 深浅判定（AppState 写入）；变更驱动整页刷新 */
  @StorageLink('uiDark') uiDark: boolean = false
  /** 当前主题 id 原语（AppState 写入）；主题切换驱动整页刷新 */
  @StorageLink('uiTheme') uiTheme: string = 'deep-space'

  /**
   * 消息数据源（LazyForEach 懒加载）：普通属性持有，UI 经 msgDs 键值变化刷新；
   * 仅下面两处突变——历史加载 setAll（reload）、实时事件 append（add）。
   * 禁止再对 messages 做数组重赋值（LazyForEach 不响应 dataSource 换引用）。
   */
  private messages: ChatMessage[] = []
  private msgDs: MsgDataSource = new MsgDataSource()
  @State title: string = I18n.t('会话', 'Session')
  @State running: boolean = false
  @State inputText: string = ''
  @State sending: boolean = false
  @State showPending: boolean = false
  @State choiceStates: ChoiceState[] = []
  @State pendingNote: string = ''
  @State modelGroups: ModelGroup[] = []
  @State currentModel: CurrentModel | null = null
  /** 模型面板首拉中（骨架屏判定：仅首拉显示，加载完回落空态或分组列表） */
  @State modelsLoading: boolean = false
  @State showModels: boolean = false
  /** 模型/档位 chip 的按压缩放（key=provider/model 或 effort id） */
  @State pressedChip: string = ''
  @State decodedImages: DecodedImage[] = []
  @State attachments: AttachmentItem[] = []
  @State streamText: string = ''
  @State streamActive: boolean = false
  /** 已展开思考过程的 assistant 消息 seq */
  @State expandedReasoning: number[] = []
  /** 重命名弹层 */
  @State showRename: boolean = false
  @State renameText: string = ''
  /** 输入栏加号/斜杠命令菜单 */
  @State showPlusMenu: boolean = false
  /** 加号按钮按压态（弹簧缩放） */
  @State plusPressed: boolean = false
  /** 加号菜单内行按压态（key：photo/gallery/命令名） */
  @State pressedMenuRow: string = ''
  // ---- 长按插队发送（对齐 Web 端 #14 steer 规格）----
  /** 长按插队发送开关（Web 端 steerSendingEnabled，默认关） */
  @State steerEnabled: boolean = false
  /** 繁忙时默认发送方式：queue / steer（Web 端 busySendMode） */
  @State busySendMode: string = 'queue'
  /** 长按进行中且已过判定时长：按钮显示「松开插队/排队」 */
  @State holdReady: boolean = false
  /** steer 提交反馈条：'' 无 / pending / slow / accepted / unknown / error */
  @State steerFeedback: string = ''
  /** steer 反馈附加信息（拒绝原因等） */
  @State steerFeedbackMsg: string = ''
  /** 当前展开的压缩摘要条 seq（-1 = 全部折叠） */
  @State expandedCompaction: number = -1
  /** 会话投影快照（goal/todos/sessionStats，AppState 推送 + session.list 初值） */
  @State projValues: Record<string, Object> = {}
  /** 消息列表实测宽度（vp）：气泡内 Markdown 块级换行上限的基准 */
  @State listWidth: number = 0
  private scroller: Scroller = new Scroller()
  /** 长按定时器句柄（press 生命周期内有效） */
  private holdTimer: number = -1
  /** 所有按压都绑定按下时的连接、会话与页面生命周期。 */
  private holdContext: string = ''
  /** 长按期间移动手指超阈值即取消（对齐 Web 端 12px） */
  private holdCancelled: boolean = false
  private holdStartX: number = 0
  private holdStartY: number = 0
  /** 本次按压是否仍有效（未取消/未抬起），Up 时决定是否走普通发送 */
  private pressActive: boolean = false
  private pressGeneration: number = 0
  /** 长按发送后抑制紧随的合成 click（对齐 Web 端 suppressClickUntil） */
  private suppressClickUntil: number = 0
  /** 在途 steer 提交（server\0sessionId → true），同一上下文不并发提交 */
  private steeringInFlight: Set<string> = new Set<string>()
  /** steer 慢等待提醒定时器 */
  private steerSlowTimer: number = -1
  private composerGeneration: number = 0
  private composerActive: boolean = false
  private attachedOwner: string = ''

  /** 会话上下文指纹：长按与提交期间切会话/服务器则作废（对齐 Web 端 composerContext） */
  private composerContext(): string {
    return this.appState.connectionContext() + JSON.stringify([this.sessionId, this.composerGeneration])
  }

  private ownsComposer(context: string): boolean {
    return this.composerActive && this.composerContext() === context
  }

  private cancelSendPress(): void {
    this.pressGeneration++
    if (this.holdTimer >= 0) {
      clearTimeout(this.holdTimer)
      this.holdTimer = -1
    }
    this.holdCancelled = true
    this.holdReady = false
    this.pressActive = false
    this.suppressClickUntil = Date.now() + 1000
  }

  private invalidateComposer(): void {
    this.composerGeneration++
    this.cancelSendPress()
    if (this.steerSlowTimer >= 0) {
      clearTimeout(this.steerSlowTimer)
      this.steerSlowTimer = -1
    }
    this.steerFeedback = ''
    this.steerFeedbackMsg = ''
    this.sending = false
  }

  private staleSession(): boolean {
    return !!this.attachedOwner && this.attachedOwner !== this.appState.connectionContext()
  }

  private closePending(): void {
    this.showPending = false
    this.choiceStates = []
    this.pendingNote = ''
  }

  onConnectionChanged(): void {
    this.invalidateComposer()
    this.closePending()
    if (!this.staleSession()) return
    this.messages = []
    this.msgDs.setAll([])
    this.decodedImages = []
    this.projValues = {}
    this.currentModel = null
    this.modelGroups = []
    this.modelsLoading = false
    this.showModels = false
    this.showRename = false
    this.showPlusMenu = false
    this.title = I18n.t('电脑已切换，请重新打开会话', 'Computer changed. Reopen the chat.')
    this.running = false
    this.streamText = ''
    this.streamActive = false
    this.inputText = ''
    this.attachments = []
  }

  /** 繁忙判定：会话运行中（对齐 Web 端 composerIsBusy；鸿蒙无本地队列条目视图，仅 running） */
  private composerIsBusy(): boolean {
    return this.running
  }

  /** 繁忙时的实际发送方式：默认档位 + 长按取反（空闲一律排队） */
  private sendModeFor(alternate: boolean): string {
    if (!this.steerEnabled || !this.composerIsBusy()) {
      return 'queue'
    }
    const preferred = this.busySendMode === 'steer' ? 'steer' : 'queue'
    return alternate ? (preferred === 'steer' ? 'queue' : 'steer') : preferred
  }

  private loadSteerPrefs(): void {
    this.steerEnabled = StorageService.getString(Constants.KEY_STEER_SEND, '0') === '1'
    this.busySendMode = StorageService.getString(Constants.KEY_BUSY_SEND_MODE, 'queue') === 'steer'
      ? 'steer' : 'queue'
  }

  /**
   * steer 提交（对齐 Web 端 submitSteer）：单次直发，不经 sending 守卫；
   * 返回 DSH 是否确认接受。反馈状态机：pending → 3s 无回切 slow →
   * accepted（确认）/ unknown（超时或网络错，结果未知）/ error（DSH 明确拒绝或 AUTH）。
   * 同一上下文已有 steer 在途时不重复提交。
   */
  private async submitSteer(payload: SessionPromptPayload, context: string): Promise<boolean> {
    if (!this.ownsComposer(context)) {
      return false
    }
    if (this.steeringInFlight.has(context)) {
      this.steerFeedback = 'pending'
      this.steerFeedbackMsg = I18n.t('已有插队请求在途，请勿重复发送', 'A steer request is already in flight')
      return false
    }
    this.steeringInFlight.add(context)
    this.steerFeedback = 'pending'
    this.steerFeedbackMsg = I18n.t('正在提交插队请求，尚未确认；请勿认为当前任务已打断',
      'Submitting steering request, not yet confirmed. The current task may still be running.')
    if (this.steerSlowTimer >= 0) {
      clearTimeout(this.steerSlowTimer)
    }
    const slowTimer = setTimeout(() => {
      if (!this.ownsComposer(context) || !this.steeringInFlight.has(context) ||
        this.steerSlowTimer !== slowTimer) {
        return
      }
      this.steerFeedback = 'slow'
      this.steerFeedbackMsg = I18n.t('仍在等待 DSH 确认插队，请勿重复发送；当前任务可能仍在执行',
        'Still waiting for DSH to confirm. Do not resend; the current task may still be running.')
    }, Constants.STEER_SLOW_MS) as number
    this.steerSlowTimer = slowTimer
    const s = this.appState.server
    try {
      if (!s) {
        throw new Error(I18n.t('未连接服务器', 'Server not connected'))
      }
      const value = await GatewayApi.rpc(s.normalizedUrl(), s.token, 'session.prompt', payload)
      if (!this.ownsComposer(context)) {
        return false
      }
      const accepted = value !== null && value !== undefined &&
        (value as Record<string, Object>)['accepted'] === true
      if (!accepted) {
        this.steerFeedback = 'unknown'
        this.steerFeedbackMsg = I18n.t('插队结果未确认，消息可能已送达。请先检查会话与队列，勿直接重复发送',
          'Steering is unconfirmed; the message may have arrived. Check the conversation and queue before resending.')
        return false
      }
      this.steerFeedback = 'accepted'
      this.steerFeedbackMsg = I18n.t('DSH 已接受插队请求；不代表当前工具已中断',
        'DSH accepted the steering request. The current tool may still be running.')
      return true
    } catch (e) {
      if (!this.ownsComposer(context)) {
        return false
      }
      const err = e as ErrorRpcRejected
      if (err.rpcRejected === true || err.message === 'AUTH') {
        this.steerFeedback = 'error'
        this.steerFeedbackMsg = I18n.t('插队未成功：', 'Steering failed: ') + err.message +
          I18n.t('。未自动改为排队。', '. Not automatically queued.')
      } else {
        this.steerFeedback = 'unknown'
        this.steerFeedbackMsg = I18n.t('插队结果未确认，消息可能已送达。请先检查会话与队列，勿直接重复发送',
          'Steering is unconfirmed; the message may have arrived. Check the conversation and queue before resending.')
      }
      return false
    } finally {
      clearTimeout(slowTimer)
      if (this.steerSlowTimer === slowTimer) {
        this.steerSlowTimer = -1
      }
      this.steeringInFlight.delete(context)
    }
  }

  /** sessionId 从空到非空（宿主异步赋参）时初始化会话 */
  onSessionIdChange(): void {
    this.invalidateComposer()
    this.closePending()
    if (this.composerActive && this.sessionId.length > 0) {
      this.attachSession()
    }
  }

  aboutToAppear(): void {
    this.invalidateComposer()
    this.composerActive = true
    this.loadSteerPrefs()
    if (this.sessionId.length > 0) {
      this.attachSession()
    }
  }

  /** 绑定会话：注册事件/投影回调并拉历史（sessionId 就绪后调用一次） */
  private attachSession(): void {
    this.attachedOwner = this.appState.connectionContext()
    this.appState.activeSessionId = this.sessionId
    this.appState.chatSink = (ev: Record<string, Object>) => {
      this.onChatEvent(ev)
    }
    // 投影卡片：先取缓存初值，再注册增量回调
    this.projValues = this.appState.projectionOf(this.sessionId)
    this.appState.projectionSink = (values: Record<string, Object>) => {
      this.projValues = values
    }
    this.resolveTitle()
    this.loadHistory()
  }

  /** 挂载自定义覆盖层的返回拦截：返回 true 表示已消费（tablet NavDestination onBackPressed） */
  handleBack(): boolean {
    if (this.showRename) {
      this.showRename = false
      return true
    }
    if (this.showModels) {
      this.showModels = false
      return true
    }
    if (this.showPending) {
      this.showPending = false
      return true
    }
    if (this.showPlusMenu) {
      this.showPlusMenu = false
      return true
    }
    return false
  }

  aboutToDisappear(): void {
    this.composerActive = false
    this.invalidateComposer()
    this.closePending()
    if (this.staleSession()) return
    // 跨端接续：离开时把"最近在看的会话"指针写到网关（fire-and-forget），
    // 另一台设备的会话列表据此展示接续卡片。失败静默，不影响退出。
    if (this.sessionId.length > 0) {
      this.appState.putHandoff(this.sessionId, this.title)
    }
    // 与 WebUI closeSession 对齐：离开时若会话仍为空（无任何消息且无待处理），
    // 从本地列表移除，避免“新建后没发一句话”的空会话堆积。
    if (this.appState.activeSessionId === this.sessionId) {
      this.appState.activeSessionId = ''
      this.appState.chatSink = null
      this.appState.projectionSink = null
    }
    if (this.sessionId.length > 0) {
      this.appState.discardEmptySession(this.sessionId)
    }
  }

  /** 打开重命名弹层，预填当前标题 */
  private openRename(): void {
    const s = this.findSession()
    this.renameText = s ? s.title.trim() : ''
    this.showRename = true
  }

  private findSession(): SessionView | null {
    for (const s of this.appState.sessions) {
      if (s.sessionId === this.sessionId) {
        return s
      }
    }
    return null
  }

  /** 提交重命名 */
  private async submitRename(): Promise<void> {
    if (this.staleSession()) return
    const owner = this.composerContext()
    const title = this.renameText.trim()
    if (title.length === 0) {
      this.pendingNote = I18n.t('标题不能为空', 'Title cannot be empty')
      return
    }
    const ok = await this.appState.renameSession(this.sessionId, title)
    if (ok) {
      this.showRename = false
      this.title = title
      this.pendingNote = ''
    } else {
      this.pendingNote = I18n.t('重命名失败', 'Rename failed')
    }
  }

  private resolveTitle(): void {
    for (const s of this.appState.sessions) {
      if (s.sessionId === this.sessionId) {
        this.title = s.displayTitle()
        this.running = s.running
        return
      }
    }
  }

  private async loadHistory(): Promise<void> {
    if (this.staleSession()) return
    const owner = this.composerContext()
    const s = this.appState.server
    if (!s || this.sessionId.length === 0) {
      return
    }
    try {
      const payload: SessionHistoryPayload = { sessionId: this.sessionId, maxMessages: 60 }
      const v = await GatewayApi.rpc(s.normalizedUrl(), s.token, 'session.history', payload)
      if (!this.ownsComposer(owner)) return
      const vv = v as Record<string, Object>
      const events = vv['events'] as Array<Record<string, Object>>
      const list: ChatMessage[] = []
      if (events) {
        for (const entry of events) {
          const ev = entry['event'] as Record<string, Object>
          if (ev) {
            const m = ChatMessage.fromEvent(ev)
            if (m) {
              list.push(m)
            }
          }
        }
      }
      list.sort((a: ChatMessage, b: ChatMessage) => a.seq - b.seq)
      this.messages = list
      this.msgDs.setAll(list)
      for (const m of list) {
        this.decodeImages(m)
      }
      this.scroller.scrollEdge(Edge.Bottom)
    } catch (e) {
      if (!this.ownsComposer(owner)) return
      this.pendingNote = I18n.t('历史加载失败：', 'History load failed: ') + (e as Error).message
    }
  }

  private onChatEvent(ev: Record<string, Object>): void {
    const type = String(ev['type'] ?? '')
    if (type === 'session/reasoning') {
      this.handleReasoningBaseline(ev)
      return
    }
    if (type === 'assistant/chunk') {
      this.handleStreamChunk(ev)
      this.scroller.scrollEdge(Edge.Bottom)
      return
    }
    if (type === 'assistant/message' || type === 'turn/end') {
      this.streamActive = false
      this.streamText = ''
    }
    if (String(ev['type'] ?? '') === 'agent/status') {
      const data = ev['data'] as Record<string, Object> ?? {}
      this.running = data['running'] as boolean ?? false
      if (!this.running) {
        this.streamActive = false
      }
    }
    const m = ChatMessage.fromEvent(ev)
    if (m) {
      this.messages = [...this.messages, m]
      this.msgDs.setAll(this.messages)
      this.decodeImages(m)
      this.scroller.scrollEdge(Edge.Bottom)
    }
    this.resolveTitle()
  }

  /**
   * 思考基线（v0.6.26 网关新事件 session/reasoning）：晚加入/重连/切后台回来时，
   * 网关用 partialReasoning（聚合好的思考块数组）重放当前流式进度，
   * 对齐 Web 端 applyReasoningBaseline——直接替换本地 streamText，不与增量叠加。
   */
  private handleReasoningBaseline(ev: Record<string, Object>): void {
    const raw = ev['partialReasoning'] as Array<Record<string, Object>> ?? []
    let text = ''
    for (const item of raw) {
      const t = String(item['text'] ?? '')
      if (t.length > 0) {
        text += t + '\n\n'
      }
    }
    if (text.length > 0) {
      this.streamText = text.trimEnd()
      this.streamActive = true
      this.scroller.scrollEdge(Edge.Bottom)
    }
  }

  /** 流式思考块聚合：assistant/chunk → streamText */
  private handleStreamChunk(ev: Record<string, Object>): void {
    const data = ev['data'] as Record<string, Object> ?? {}
    const chunk = data['chunk'] as Record<string, Object> ?? {}
    const type = String(chunk['type'] ?? '')
    if (type === 'block-start') {
      this.streamActive = true
      return
    }
    if (type === 'reasoning-delta') {
      const text = String(chunk['text'] ?? '')
      if (text.length > 0) {
        this.streamText += text
        this.streamActive = true
      }
      return
    }
    if (type === 'block-end') {
      const block = chunk['block'] as Record<string, Object>
      if (block) {
        const finalText = String(block['text'] ?? block['content'] ?? '')
        if (finalText.length > 0) {
          this.streamText = finalText
          this.streamActive = true
        }
      }
    }
  }

  /**
   * 发送入口：mode 由 sendModeFor 决定（空闲恒排队；开启插队且繁忙时长按取反）。
   * steer 路径对齐 Web 端 sendMessage/sendSessionContent——accepted 且上下文未变
   * 且草稿未被编辑才清空输入；结果未知时保留原文。
   */
  private async send(alternate: boolean = false): Promise<void> {
    if (this.staleSession()) return
    const text = this.inputText.trim()
    if (!this.composerActive || (text.length === 0 && this.attachments.length === 0) || this.sending) {
      return
    }
    const s = this.appState.server
    if (!s) {
      this.pendingNote = I18n.t('未连接服务器', 'Server not connected')
      return
    }
    const context = this.composerContext()
    const mode = this.sendModeFor(alternate)
    const originalText = this.inputText
    const originalAttNames = this.attachments.map((a: AttachmentItem): string => a.name)
    // steer 与斜杠命令互斥（对齐 Web 端 send.steerSlash）
    if (mode === 'steer' && text.startsWith('/')) {
      this.steerFeedback = 'error'
      this.steerFeedbackMsg = I18n.t('斜杠命令不支持插队发送，请使用排队发送执行命令',
        'Slash commands cannot be sent as steering. Use queue mode to execute the command.')
      return
    }
    this.sending = true
    if (mode === 'queue') {
      // 新一次排队发送清除上一条 steer 反馈（对齐 Web 端 composerSendFeedback.delete）
      this.steerFeedback = ''
      this.steerFeedbackMsg = ''
    }
    try {
      // 纯文本斜杠命令优先（compact/export 不回退文本发送）
      if (this.attachments.length === 0 && text.startsWith('/')) {
        const handled = await this.trySlashCommand(text)
        if (!this.ownsComposer(context)) {
          return
        }
        if (handled) {
          this.inputText = ''
          return
        }
      }
      const content: Array<TextBlock | ImageBlock> = []
      for (const att of this.attachments) {
        const block: ImageBlock = { type: 'image', mediaType: att.mediaType, data: att.data, name: att.name }
        content.push(block)
      }
      if (text.length > 0) {
        const tb: TextBlock = { type: 'text', text: text }
        content.push(tb)
      }
      const payload: SessionPromptPayload = { sessionId: this.sessionId, mode: mode, content: content }
      if (mode === 'steer') {
        const accepted = await this.submitSteer(payload, context)
        if (accepted && this.composerContext() === context) {
          if (this.inputText === originalText) {
            this.inputText = ''
          }
          const atts = this.attachments
          if (atts.length === originalAttNames.length &&
            atts.every((a: AttachmentItem, i: number): boolean => a.name === originalAttNames[i])) {
            this.attachments = []
          }
          this.scroller.scrollEdge(Edge.Bottom)
        }
        return
      }
      await GatewayApi.rpc(s.normalizedUrl(), s.token, 'session.prompt', payload)
      if (!this.ownsComposer(context)) {
        return
      }
      // 不乐观插入：等待实时事件回显（与 Web 端一致）
      this.inputText = ''
      this.attachments = []
      this.scroller.scrollEdge(Edge.Bottom)
    } catch (e) {
      if (this.ownsComposer(context)) {
        this.pendingNote = I18n.t('发送失败：', 'Send failed: ') + (e as Error).message
      }
    } finally {
      if (this.ownsComposer(context)) {
        this.sending = false
      }
    }
  }

  /**
   * 发送按钮触控状态机（对齐 Web 端 bindComposerSend 的 pointer 语义）：
   * Down 记录起点并起 450ms 定时器（仅在开关开启且繁忙时）；Move 超过 12 取消并
   * 抑制合成 click；Cancel 取消；Up 时长按就绪则以取反方式发送。
   * 普通点按（含空闲长按）也在 Up 里发送——ArkUI 的 onClick 在长按后不触发，
   * 不能依赖它，否则空闲长按会变成死按钮（与 Web 的 click-after-hold 行为不一致）。
   */
  private onSendTouch(event: TouchEvent): void {
    const t = event.touches.length > 0 ? event.touches[0] : null
    if (event.type === TouchType.Down) {
      this.cancelSendPress()
      if (!this.composerActive || this.sending || t === null) {
        return
      }
      this.holdCancelled = false
      this.holdReady = false
      this.pressActive = true
      this.holdContext = this.composerContext()
      this.holdStartX = t.windowX
      this.holdStartY = t.windowY
      if (!this.steerEnabled || !this.composerIsBusy()) {
        return
      }
      if (this.holdTimer >= 0) {
        clearTimeout(this.holdTimer)
      }
      const press = this.pressGeneration
      const context = this.holdContext
      this.holdTimer = setTimeout((): void => {
        if (this.pressGeneration !== press || !this.pressActive || !this.ownsComposer(context)) {
          return
        }
        this.holdTimer = -1
        if (!this.holdCancelled) {
          this.holdReady = true
        }
      }, Constants.STEER_HOLD_MS) as number
    } else if (event.type === TouchType.Move) {
      if (this.pressActive && t !== null && !this.holdCancelled) {
        const dx = t.windowX - this.holdStartX
        const dy = t.windowY - this.holdStartY
        if (dx * dx + dy * dy > 12 * 12) {
          if (this.holdTimer >= 0) {
            clearTimeout(this.holdTimer)
            this.holdTimer = -1
          }
          this.holdCancelled = true
          this.holdReady = false
          this.suppressClickUntil = Date.now() + 1000
        }
      }
    } else if (event.type === TouchType.Up) {
      if (!this.pressActive || this.holdCancelled || !this.ownsComposer(this.holdContext)) {
        this.cancelSendPress()
        return
      }
      if (this.holdTimer >= 0) {
        clearTimeout(this.holdTimer)
        this.holdTimer = -1
      }
      if (this.holdReady && !this.holdCancelled && this.composerContext() === this.holdContext) {
        this.holdReady = false
        this.suppressClickUntil = Date.now() + 1000
        this.send(true)
      } else if (this.pressActive && !this.holdCancelled) {
        this.send(false)
      }
      this.pressActive = false
    } else if (event.type === TouchType.Cancel) {
      this.cancelSendPress()
    }
  }

  /** 拍照发图：拉起系统相机（CameraPicker），拍完即读入附件（对齐 Web 端 composer 相机入口） */
  private async takePhoto(): Promise<void> {
    if (this.staleSession()) return
    const owner = this.composerContext()
    try {
      const profile: cameraPicker.PickerProfile = {
        cameraPosition: camera.CameraPosition.CAMERA_POSITION_BACK
      }
      const result = await cameraPicker.pick(getContext(this),
        [cameraPicker.PickerMediaType.PHOTO], profile)
      if (!this.ownsComposer(owner)) return
      if (result.resultCode === 0 && result.resultUri.length > 0) {
        await this.readImage(result.resultUri)
      }
    } catch (e) {
      if (!this.ownsComposer(owner)) return
      this.pendingNote = I18n.t('拍照失败：', 'Camera failed: ') + (e as Error).message
    }
  }

  private async pickImages(): Promise<void> {
    if (this.staleSession()) return
    const owner = this.composerContext()
    try {
      const photoPicker = new picker.PhotoViewPicker()
      const opts = new picker.PhotoSelectOptions()
      opts.MIMEType = picker.PhotoViewMIMETypes.IMAGE_TYPE
      opts.maxSelectNumber = 3
      const result = await photoPicker.select(opts)
      if (!this.ownsComposer(owner)) return
      for (const uri of result.photoUris) {
        this.readImage(uri)
      }
    } catch (e) {
      if (!this.ownsComposer(owner)) return
      this.pendingNote = I18n.t('选择图片失败', 'Failed to pick images')
    }
  }

  private async readImage(uri: string): Promise<void> {
    try {
      const file = fs.openSync(uri, fs.OpenMode.READ_ONLY)
      const stat = fs.statSync(file.fd)
      const buf = new ArrayBuffer(stat.size)
      const read = fs.readSync(file.fd, buf)
      fs.closeSync(file)
      if (read <= 0) {
        return
      }
      const helper = new util.Base64Helper()
      const data = helper.encodeToStringSync(new Uint8Array(buf, 0, read))
      const slash = uri.lastIndexOf('/')
      const rawName = slash >= 0 ? uri.substring(slash + 1) : uri
      const dot = rawName.lastIndexOf('.')
      const ext = dot >= 0 ? rawName.substring(dot + 1).toLowerCase() : ''
      let mime: string = 'image/jpeg'
      if (ext === 'png') {
        mime = 'image/png'
      } else if (ext === 'webp') {
        mime = 'image/webp'
      } else if (ext === 'gif') {
        mime = 'image/gif'
      }
      this.attachments = [...this.attachments, new AttachmentItem(rawName, mime, data)]
    } catch (e) {
      this.pendingNote = I18n.t('图片读取失败：', 'Image read failed: ') + (e as Error).message
    }
  }

  private removeAttachment(index: number): void {
    const next: AttachmentItem[] = []
    for (let i = 0; i < this.attachments.length; i++) {
      if (i !== index) {
        next.push(this.attachments[i])
      }
    }
    this.attachments = next
  }

  private currentApprovals(): PendingApproval[] {
    const out: PendingApproval[] = []
    for (const a of this.appState.pendingApprovals) {
      if (!this.staleSession() && a.sessionId === this.sessionId) {
        out.push(a)
      }
    }
    return out
  }

  private currentQuestions(): PendingQuestion[] {
    const out: PendingQuestion[] = []
    for (const q of this.appState.pendingQuestions) {
      if (!this.staleSession() && q.sessionId === this.sessionId) {
        out.push(q)
      }
    }
    return out
  }

  private pendingTotal(): number {
    return this.currentApprovals().length + this.currentQuestions().length
  }

  private openPending(): void {
    const qs = this.currentQuestions()
    const states: ChoiceState[] = []
    for (const request of qs) {
      for (let i = 0; i < request.questions.length; i++) states.push(new ChoiceState(request.requestId, i, [], ''))
    }
    this.choiceStates = states
    this.pendingNote = ''
    this.showPending = true
  }

  private choiceAt(requestId: number, qIndex: number): ChoiceState {
    for (const st of this.choiceStates) {
      if (st.requestId === requestId && st.qIndex === qIndex) {
        return st
      }
    }
    return new ChoiceState(requestId, qIndex, [], '')
  }

  private isSelected(requestId: number, qIndex: number, label: string): boolean {
    const st = this.choiceAt(requestId, qIndex)
    return st.selected.indexOf(label) >= 0
  }

  private toggleChoice(requestId: number, qIndex: number, label: string): void {
    const st = this.choiceAt(requestId, qIndex)
    const sel: string[] = []
    let found: boolean = false
    for (const v of st.selected) {
      if (v === label) {
        found = true
      } else {
        sel.push(v)
      }
    }
    if (!found) {
      sel.push(label)
    }
    const next: ChoiceState[] = []
    for (const cur of this.choiceStates) {
      if (cur.requestId === requestId && cur.qIndex === qIndex) {
        next.push(new ChoiceState(requestId, qIndex, sel, cur.custom))
      } else {
        next.push(cur)
      }
    }
    this.choiceStates = next
  }

  private setCustom(requestId: number, qIndex: number, value: string): void {
    const st = this.choiceAt(requestId, qIndex)
    const next: ChoiceState[] = []
    for (const cur of this.choiceStates) {
      if (cur.requestId === requestId && cur.qIndex === qIndex) {
        next.push(new ChoiceState(requestId, qIndex, cur.selected, value))
      } else {
        next.push(cur)
      }
    }
    this.choiceStates = next
  }

  private async submitAnswers(target: PendingQuestion): Promise<void> {
    if (!this.showPending || !this.currentQuestions().some(q => q.requestId === target.requestId)) return
    const context = this.composerContext()
    const answers: Array<AnswerItem> = []
    const list = target.questions
    for (let i = 0; i < list.length; i++) {
      const item = list[i]
      const id = String(item['id'] ?? 'q' + i.toString())
      const st = this.choiceAt(target.requestId, i)
      const ans: AnswerItem = { id: id, selected: st.selected }
      if (st.custom.length > 0) {
        ans.custom = st.custom
      }
      if (st.selected.length === 0 && st.custom.length === 0) {
        continue
      }
      answers.push(ans)
    }
    if (answers.length === 0) {
      this.pendingNote = I18n.t('请至少回答一道题', 'Answer at least one question')
      return
    }
    const ok = await this.appState.answerQuestion(target, answers)
    if (!this.ownsComposer(context)) return
    this.pendingNote = ok ? I18n.t('已回答', 'Answered') : I18n.t('提交失败', 'Submit failed')
    if (ok) {
      this.showPending = false
    }
  }

  /**
   * 会话导出：GET /api/session.export（含子代理会话）→ 系统「另存为」落盘。
   * 文件名规则与 WebUI sessionLogFilename 一致。
   */
  private async exportSession(): Promise<void> {
    if (this.staleSession()) return
    const owner = this.composerContext()
    const s = this.appState.server
    if (!s) {
      this.pendingNote = I18n.t('未连接服务器', 'Server not connected')
      return
    }
    this.pendingNote = I18n.t('正在导出会话日志…', 'Exporting session log…')
    try {
      const buf = await GatewayApi.sessionExport(s.normalizedUrl(), s.token, this.sessionId)
      if (!this.ownsComposer(owner)) return
      const safeId = this.sessionId.replace(/[^A-Za-z0-9_-]/g, '_')
      const name = 'dsh-session-' + safeId + '.zip'
      const uri = await FileExporter.saveBytes(buf, name)
      if (!this.ownsComposer(owner)) return
      if (uri.length === 0) {
        this.pendingNote = ''
        return
      }
      this.pendingNote = I18n.t('已导出：', 'Exported: ') + FileExporter.baseName(uri)
    } catch (e) {
      if (!this.ownsComposer(owner)) return
      this.pendingNote = I18n.t('导出失败：', 'Export failed: ') + (e as Error).message
    }
  }

  private async trySlashCommand(line: string): Promise<boolean> {
    if (this.staleSession()) return true
    const owner = this.composerContext()
    const trimmed = line.replace(/^\/+/, '')
    const first = trimmed.split(' ')[0].split('/')[0]
    const command = first.toLowerCase()
    if (command === 'export') {
      this.exportSession()
      return true
    }
    const s = this.appState.server
    if (!s) {
      return false
    }
    try {
      const v = await GatewayApi.slashCommand(s.normalizedUrl(), s.token, this.sessionId, line)
      if (!this.ownsComposer(owner)) return true
      const vv = v as Record<string, Object>
      if (vv['ok'] === false) {
        this.pendingNote = String(vv['message'] ?? I18n.t('命令执行失败', 'Command failed'))
        return true
      }
      if (vv['ok'] === true && vv['executed'] === true) {
        this.pendingNote = vv['accepted'] === true ? I18n.t('命令已提交', 'Command queued') : I18n.t('命令已执行', 'Command executed')
        return true
      }
      return false
    } catch (e) {
      if (!this.ownsComposer(owner)) return true
      if (command === 'compact') {
        this.pendingNote = I18n.t('命令执行失败（不回退文本发送）', 'Command failed (not sent as text)')
        return true
      }
      return false
    }
  }

  private async loadModels(): Promise<void> {
    if (this.staleSession()) return
    const owner = this.composerContext()
    const s = this.appState.server
    if (!s || this.sessionId.length === 0) {
      return
    }
    this.modelsLoading = true
    try {
      const payload: SessionModelsPayload = { sessionId: this.sessionId }
      const v = await GatewayApi.rpc(s.normalizedUrl(), s.token, 'session.models', payload)
      if (!this.ownsComposer(owner)) return
      const vv = v as Record<string, Object>
      const rawGroups = vv['groups'] as Array<Record<string, Object>> ?? []
      const groups: ModelGroup[] = []
      for (const g of rawGroups) {
        const parsed = ModelGroup.fromRecord(g)
        // 空分组不渲染（避免面板顶部出现只有标题的空段落）
        if (parsed.models.length > 0) {
          groups.push(parsed)
        }
      }
      this.modelGroups = groups
      const rawCurrent = vv['current'] as Record<string, Object> ?? {}
      this.currentModel = CurrentModel.fromRecord(rawCurrent)
    } catch (e) {
      if (!this.ownsComposer(owner)) return
      this.pendingNote = I18n.t('模型加载失败', 'Model load failed')
    } finally {
      if (this.ownsComposer(owner)) this.modelsLoading = false
    }
  }

  private findModel(provider: string, modelId: string): ModelEntry | null {
    for (const g of this.modelGroups) {
      if (g.id !== provider) {
        continue
      }
      for (const m of g.models) {
        if (m.id === modelId) {
          return m
        }
      }
    }
    return null
  }

  private currentModelEntry(): ModelEntry | null {
    const cur = this.currentModel
    if (!cur) {
      return null
    }
    return this.findModel(cur.provider, cur.model)
  }

  private isCurrentModel(provider: string, modelId: string): boolean {
    const cur = this.currentModel
    if (!cur) {
      return false
    }
    return cur.provider === provider && cur.model === modelId
  }

  private async selectModel(provider: string, modelId: string): Promise<void> {
    if (this.staleSession()) return
    const owner = this.composerContext()
    const s = this.appState.server
    if (!s) {
      return
    }
    const model = this.findModel(provider, modelId)
    const payload: SelectModelPayload = { sessionId: this.sessionId, provider: provider, model: modelId }
    if (model && model.defaultEffort.length > 0) {
      payload.reasoningEffort = model.defaultEffort
    }
    try {
      const v = await GatewayApi.rpc(s.normalizedUrl(), s.token, 'session.selectModel', payload)
      if (!this.ownsComposer(owner)) return
      const vv = v as Record<string, Object>
      const sel = vv['selected'] as Record<string, Object>
      if (sel) {
        this.currentModel = CurrentModel.fromRecord(sel)
      }
    } catch (e) {
      if (!this.ownsComposer(owner)) return
      this.pendingNote = I18n.t('切换模型失败：', 'Model switch failed: ') + (e as Error).message
    }
  }

  private async selectEffort(effortId: string): Promise<void> {
    if (this.staleSession()) return
    const owner = this.composerContext()
    const s = this.appState.server
    const cur = this.currentModel
    if (!s || !cur) {
      return
    }
    const payload: SelectModelPayload = {
      sessionId: this.sessionId,
      provider: cur.provider,
      model: cur.model,
      reasoningEffort: effortId
    }
    try {
      const v = await GatewayApi.rpc(s.normalizedUrl(), s.token, 'session.selectModel', payload)
      if (!this.ownsComposer(owner)) return
      const vv = v as Record<string, Object>
      const sel = vv['selected'] as Record<string, Object>
      if (sel) {
        this.currentModel = CurrentModel.fromRecord(sel)
      }
    } catch (e) {
      if (!this.ownsComposer(owner)) return
      this.pendingNote = I18n.t('切换档位失败：', 'Effort switch failed: ') + (e as Error).message
    }
  }

  /** 顶栏模型 chip 文案：优先当前模型名，未取到时回退「模型」 */
  private headerModelLabel(): string {
    const entry = this.currentModelEntry()
    if (entry) {
      return entry.name
    }
    const cur = this.currentModel
    if (cur && cur.model.length > 0) {
      return cur.model
    }
    return I18n.t('模型', 'Model')
  }

  private pageBg(): string {
    return Theme.bgOf(Theme.get(this.uiTheme), this.uiDark)
  }

  /**
   * 斜杠命令清单（与 WebUI composer 菜单对齐，permission 的子预设让用户补参数）。
   * cmd 填入输入框，desc 展示说明。
   */
  private slashCommands(): string[][] {
    return [
      ['/compact', I18n.t('压缩对话历史', 'Compact conversation history')],
      ['/export', I18n.t('导出会话日志 ZIP', 'Export session log ZIP')],
      ['/feedback', I18n.t('反馈当前会话', 'Give feedback on this session')],
      ['/goal', I18n.t('设置/查看任务目标', 'Set / view the goal')],
      ['/permission', I18n.t('切换权限预设（allow_once / always / deny）', 'Switch permission preset (allow_once / always / deny)')],
      ['/plan', I18n.t('进入/退出计划模式', 'Enter / exit plan mode')]
    ]
  }

  /** 选中命令：填入输入框（含尾随空格）并收起菜单 */
  private applyCommand(cmd: string): void {
    this.inputText = cmd + ' '
    this.showPlusMenu = false
  }

  /** 输入栏上方菜单：拍照/相册 + 斜杠命令 */
  @Builder
  plusMenu() {
    Column() {
      Column({ space: 2 }) {
        Row({ space: 10 }) {
          Image($r('app.media.ic_picture'))
            .width(20)
            .height(20)
            .fillColor(Design.TEXT_MAIN(this.uiDark))
          Text(I18n.t('拍照发送', 'Take photo'))
            .fontSize(14)
            .fontColor(Design.TEXT_MAIN(this.uiDark))
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 11, bottom: 11 })
        .borderRadius(Design.RADIUS_CONTROL)
        .scale({
          x: this.pressedMenuRow === 'photo' ? Design.PRESS_SCALE : 1,
          y: this.pressedMenuRow === 'photo' ? Design.PRESS_SCALE : 1
        })
        .animation({ curve: Design.pressCurve })
        .onTouch((event: TouchEvent) => {
          if (event.type === TouchType.Down) {
            this.pressedMenuRow = 'photo'
          } else if (event.type === TouchType.Up || event.type === TouchType.Cancel) {
            this.pressedMenuRow = ''
          }
        })
        .onClick(() => {
          this.showPlusMenu = false
          this.takePhoto()
        })

        Divider().color(Design.FILL_LIGHT(this.uiDark)).margin({ left: 14, right: 14 })

        Row({ space: 10 }) {
          Image($r('app.media.ic_picture'))
            .width(20)
            .height(20)
            .fillColor(Design.TEXT_MAIN(this.uiDark))
          Text(I18n.t('发送图片（相册）', 'Send image (gallery)'))
            .fontSize(14)
            .fontColor(Design.TEXT_MAIN(this.uiDark))
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 11, bottom: 11 })
        .borderRadius(Design.RADIUS_CONTROL)
        .scale({
          x: this.pressedMenuRow === 'gallery' ? Design.PRESS_SCALE : 1,
          y: this.pressedMenuRow === 'gallery' ? Design.PRESS_SCALE : 1
        })
        .animation({ curve: Design.pressCurve })
        .onTouch((event: TouchEvent) => {
          if (event.type === TouchType.Down) {
            this.pressedMenuRow = 'gallery'
          } else if (event.type === TouchType.Up || event.type === TouchType.Cancel) {
            this.pressedMenuRow = ''
          }
        })
        .onClick(() => {
          this.showPlusMenu = false
          this.pickImages()
        })

        Divider().color(Design.FILL_LIGHT(this.uiDark)).margin({ left: 14, right: 14 })

        ForEach(this.slashCommands(), (entry: string[]) => {
          Row({ space: 10 }) {
            Text(entry[0])
              .fontSize(14)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.accent())
              .constraintSize({ minWidth: 96 })
            Text(entry[1])
              .fontSize(12)
              .fontColor(Design.TEXT_SUB(this.uiDark))
              .layoutWeight(1)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 10, bottom: 10 })
          .borderRadius(Design.RADIUS_CONTROL)
          .scale({
            x: this.pressedMenuRow === entry[0] ? Design.PRESS_SCALE : 1,
            y: this.pressedMenuRow === entry[0] ? Design.PRESS_SCALE : 1
          })
          .animation({ curve: Design.pressCurve })
          .onTouch((event: TouchEvent) => {
            if (event.type === TouchType.Down) {
              this.pressedMenuRow = entry[0]
            } else if (event.type === TouchType.Up || event.type === TouchType.Cancel) {
              this.pressedMenuRow = ''
            }
          })
          .onClick(() => {
            this.applyCommand(entry[0])
          })
        }, (entry: string[]) => entry[0])
      }
      .width('100%')
      .padding(6)
      .backgroundColor(Design.SURFACE(this.uiDark))
      .borderRadius(Design.RADIUS_CARD)
      .shadow({
        radius: 20,
        color: Design.scrim(this.uiDark),
        offsetX: 0,
        offsetY: 4
      })
      // 弹出语义（官方 UX：新建/创建类用上下位移）：入场自下方 24vp 弹入 + 淡入，退场淡出
      .transition(TransitionEffect.asymmetric(
        TransitionEffect.translate({ y: 24 })
          .combine(TransitionEffect.OPACITY)
          .animation({ curve: Design.motionCurve }),
        TransitionEffect.OPACITY
          .animation({ curve: Design.motionCurve })
      ))
    }
    .width('100%')
    .padding({ left: Design.PAD_PAGE, right: Design.PAD_PAGE, bottom: 6 })
  }

  private accent(): string {
    return Theme.get(this.uiTheme).accent
  }

  /** 主色 8% 透明度底色（标签/选中态通用） */
  private chipBg(): string {
    return this.accent() + '14'
  }

  // ---------------- 会话投影卡片（goal/todos/统计） ----------------

  /** goal 值：投影里可能是 {goal:{...}} 或 goal 本身（对齐 Web 端 goalOf） */
  private goalOf(): Record<string, Object> | null {
    const p = this.projValues['goal'] as Record<string, Object> ?? null
    if (!p) {
      return null
    }
    const inner = p['goal'] as Record<string, Object> ?? null
    return inner ? inner : p
  }

  /** goal 是否终态（对齐 Web 端 phase 枚举 active|paused|blocked|complete） */
  private goalTerminal(): boolean {
    const g = this.goalOf()
    if (!g) {
      return true
    }
    const phase = String(g['phase'] ?? '')
    return phase === '' ? true : phase === 'complete' || phase === 'cleared'
  }

  /** goal.pause/resume/complete/clear（payload 与 Web 端 goalAction 一致：{sessionId, ref}） */
  private async goalActionRpc(method: string, ref: Record<string, Object>): Promise<void> {
    if (this.staleSession()) return
    const owner = this.composerContext()
    const s = this.appState.server
    if (!s) {
      return
    }
    try {
      const payload: Record<string, Object> = { 'sessionId': this.sessionId, 'ref': ref }
      await GatewayApi.rpc(s.normalizedUrl(), s.token, method, payload)
      if (!this.ownsComposer(owner)) return
      this.pendingNote = I18n.t('操作已提交', 'Action submitted')
    } catch (e) {
      if (!this.ownsComposer(owner)) return
      this.pendingNote = I18n.t('目标操作失败：', 'Goal action failed: ') + (e as Error).message
    }
  }

  private goalActionRpcWrapper(kind: string, goalId: string, revision: number): void {
    const ref: Record<string, Object> = { 'id': goalId, 'revision': revision }
    const method = kind === 'pause' ? 'goal.pause' : kind === 'resume' ? 'goal.resume'
      : kind === 'complete' ? 'goal.complete' : 'goal.clear'
    this.goalActionRpc(method, ref)
  }

  /** 会话卡片集合：goal 卡 + todos 卡 + 统计卡（仅在有数据时渲染） */
  @Builder
  sessionCards() {
    Column({ space: 10 }) {
      if (this.goalOf() !== null && !this.goalTerminal()) {
        this.goalCard()
      }
      if (this.todosItems().length > 0) {
        this.todoCard()
      }
      if (this.sessionStatsInfo() !== null) {
        this.statsCard()
      }
    }
    .width('100%')
  }

  @Builder
  goalCard() {
    Column({ space: 6 }) {
      Row({ space: 8 }) {
        Text(I18n.t('任务目标', 'Goal'))
          .fontSize(13)
          .fontWeight(FontWeight.Bold)
          .fontColor(Design.TEXT_MAIN(this.uiDark))
          .layoutWeight(1)
        Text('phase: ' + String(this.goalOf()!['phase'] ?? '?') +
          ' · rev ' + String(this.goalOf()!['revision'] ?? '?'))
          .fontSize(10)
          .fontColor(Design.TEXT_HINT(this.uiDark))
      }
      .width('100%')
      Text(String(this.goalOf()!['objective'] ?? ''))
        .fontSize(13)
        .fontColor(Design.TEXT_SUB(this.uiDark))
        .width('100%')
      Flex({ wrap: FlexWrap.Wrap }) {
        this.goalActionChip('pause', I18n.t('暂停', 'Pause'), true)
        this.goalActionChip('resume', I18n.t('恢复', 'Resume'), true)
        this.goalActionChip('complete', I18n.t('完成', 'Complete'), false)
        this.goalActionChip('clear', I18n.t('清除', 'Clear'), false)
      }
      .width('100%')
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
    .padding(12)
    .backgroundColor(this.chipBg())
    .borderRadius(Design.RADIUS_CARD)
  }

  @Builder
  goalActionChip(kind: string, label: string, silent: boolean) {
    Text(label)
      .fontSize(12)
      .fontColor(this.accent())
      .padding({ left: 10, right: 10, top: 4, bottom: 4 })
      .borderRadius(Design.RADIUS_PILL)
      .border({ width: 1, color: this.accent() })
      .margin({ right: 6, top: 2 })
      .onClick(() => {
        if (silent) {
          this.goalActionRpcWrapper(kind, String(this.goalOf()!['id'] ?? ''), Number(this.goalOf()!['revision'] ?? 0))
          return
        }
        const confirmText = kind === 'complete' ? I18n.t('确认将当前目标标记为完成？', 'Mark the current goal as complete?') : I18n.t('确认清除当前任务目标？', 'Clear the current goal?')
        AlertDialog.show({
          title: kind === 'complete' ? I18n.t('完成目标', 'Complete goal') : I18n.t('清除目标', 'Clear goal'),
          message: confirmText,
          primaryButton: { value: I18n.t('取消', 'Cancel'), action: () => { } },
          secondaryButton: {
            value: I18n.t('确定', 'Confirm'),
            action: () => {
              this.goalActionRpcWrapper(kind, String(this.goalOf()!['id'] ?? ''), Number(this.goalOf()!['revision'] ?? 0))
            }
          }
        })
      })
  }

  private todosItems(): Array<Record<string, Object>> {
    const p = this.projValues['todos'] as Record<string, Object> ?? null
    if (!p) {
      return []
    }
    const items = p['items'] as Array<Record<string, Object>>
    return items ?? []
  }

  @Builder
  todoCard() {
    Column({ space: 6 }) {
      Text(I18n.t('待办事项', 'Todos'))
        .fontSize(13)
        .fontWeight(FontWeight.Bold)
        .fontColor(Design.TEXT_MAIN(this.uiDark))
        .width('100%')
      ForEach(this.todosItems(), (t: Record<string, Object>) => {
        Row({ space: 6 }) {
          Text(String(t['status'] ?? 'pending'))
            .fontSize(10)
            .fontColor(String(t['status'] ?? '') === 'completed' ? Design.SUCCESS :
              (String(t['status'] ?? '') === 'in_progress' ? this.accent() : Design.TEXT_HINT(this.uiDark)))
            .padding({ left: 6, right: 6, top: 2, bottom: 2 })
            .borderRadius(Design.RADIUS_PILL)
            .backgroundColor(Design.FILL_LIGHT(this.uiDark))
          Text(String(t['content'] ?? ''))
            .fontSize(13)
            .fontColor(Design.TEXT_MAIN(this.uiDark))
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)
      }, (t: Record<string, Object>) => String(t['content'] ?? '') + ':' + String(t['status'] ?? ''))
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
    .padding(12)
    .backgroundColor(Design.SURFACE(this.uiDark))
    .borderRadius(Design.RADIUS_CARD)
    .shadow(Design.cardShadow(this.uiDark))
  }

  /** sessionStats 投影（turns/steps/llmMs + tokenUsage + contextPressure） */
  private sessionStatsInfo(): Record<string, Object> | null {
    const st = this.projValues['sessionStats'] as Record<string, Object> ?? null
    return st
  }

  private usageInfo(): Record<string, Object> {
    return this.projValues['tokenUsage'] as Record<string, Object> ?? {}
  }

  private pressureInfo(): Record<string, Object> {
    return this.projValues['contextPressure'] as Record<string, Object> ?? {}
  }

  private formatTokens(n: number): string {
    if (n >= 1000000) {
      return (Math.round(n / 100000) / 10).toFixed(1) + 'M'
    }
    if (n >= 1000) {
      return (Math.round(n / 100) / 10).toFixed(1) + 'k'
    }
    return Math.round(n).toString()
  }

  private statRow(key: string, value: string): string {
    return key + '：' + value
  }

  @Builder
  statsCard() {
    Column({ space: 6 }) {
      Text(I18n.t('本轮统计', 'Turn stats'))
        .fontSize(13)
        .fontWeight(FontWeight.Bold)
        .fontColor(Design.TEXT_MAIN(this.uiDark))
        .width('100%')
      Text(this.statRow(I18n.t('轮次/步数', 'Turns / steps'), String(this.sessionStatsInfo()!['turns'] ?? '—') + ' / ' +
        String(this.sessionStatsInfo()!['steps'] ?? '—')))
        .fontSize(12)
        .fontColor(Design.TEXT_SUB(this.uiDark))
        .width('100%')
      Text(this.statRow(I18n.t('LLM 耗时', 'LLM time'), (Number(this.sessionStatsInfo()!['llmMs'] ?? 0) / 60000).toFixed(1) + I18n.t(' 分钟', ' min')))
        .fontSize(12)
        .fontColor(Design.TEXT_SUB(this.uiDark))
        .width('100%')
      Text(this.statRow(I18n.t('输出/缓存', 'Output / cache'), this.formatTokens(Number(this.usageInfo()['outputTokens'] ?? 0)) + ' / ' +
        this.formatTokens(Number(this.usageInfo()['cacheReadTokens'] ?? 0))))
        .fontSize(12)
        .fontColor(Design.TEXT_SUB(this.uiDark))
        .width('100%')
      Text(this.statRow(I18n.t('上下文压力', 'Context pressure'), this.formatTokens(Number(this.pressureInfo()['pressureTokens'] ?? 0)) + ' / ' +
        this.formatTokens(Number(this.pressureInfo()['contextWindow'] ?? 0))))
        .fontSize(12)
        .fontColor(Design.TEXT_SUB(this.uiDark))
        .width('100%')
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
    .padding(12)
    .backgroundColor(Design.SURFACE_SUB(this.uiDark))
    .borderRadius(Design.RADIUS_CARD)
  }

  build() {
    Stack() {
      Column() {
        // 顶栏（鸿蒙导航栏：白底 + 底部轻分割投影）
        Row() {
          Row() {
            Image($r('app.media.ic_back'))
              .width(24)
              .height(24)
              .fillColor(Design.TEXT_MAIN(this.uiDark))
          }
          .width(40)
          .height(40)
          .justifyContent(FlexAlign.Center)
          .margin({ left: -8 })
          .borderRadius(Design.RADIUS_PILL)
          .onClick(() => {
            AppNav.back()
          })
          Column({ space: 2 }) {
            Text(this.title + ' ✎')
              .fontSize(17)
              .fontWeight(FontWeight.Bold)
              .fontColor(Design.TEXT_MAIN(this.uiDark))
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
            Text(this.running ? I18n.t('运行中', 'Running') : I18n.t('已停止', 'Stopped'))
              .fontSize(11)
              .fontColor(this.running ? Design.SUCCESS : Design.TEXT_HINT(this.uiDark))
          }
          .alignItems(HorizontalAlign.Start)
          .margin({ left: 8 })
          .layoutWeight(1)
          .onClick(() => {
            this.openRename()
          })

          if (this.running) {
            Text(I18n.t('停止', 'Stop'))
              .fontSize(12)
              .fontColor(Design.DANGER)
              .padding({ left: 10, right: 10, top: 4, bottom: 4 })
              .backgroundColor(Design.dangerBg())
              .borderRadius(Design.RADIUS_PILL)
              .margin({ right: 8 })
              .onClick(() => {
                this.confirmCancel()
              })
          }

          Text(this.headerModelLabel())
            .fontSize(12)
            .fontColor(this.accent())
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .constraintSize({ maxWidth: 150 })
            .padding({ left: 10, right: 10, top: 4, bottom: 4 })
            .backgroundColor(this.chipBg())
            .borderRadius(Design.RADIUS_PILL)
            .onClick(() => {
              this.loadModels()
              this.showModels = true
            })

          if (this.pendingTotal() > 0) {
            Text(I18n.t('待处理 ', 'Pending ') + this.pendingTotal().toString())
              .fontSize(12)
              .fontColor(Design.WARNING)
              .padding({ left: 8, right: 8, top: 4, bottom: 4 })
              .backgroundColor(Design.warningBg())
              .borderRadius(Design.RADIUS_PILL)
              .onClick(() => {
                this.openPending()
              })
          }
        }
        .width('100%')
        .padding({ left: 12, right: 12, top: 10 + Design.safeTop(), bottom: 10 })
        .backgroundColor(Design.SURFACE(this.uiDark))
        .shadow({
          radius: 8,
          color: Design.borderHair(this.uiDark),
          offsetX: 0,
          offsetY: 2
        })

        // 消息列表（IM 惯例：屏幕边距 16，上下留白 16，消息间距 12）
        List({ space: 12, scroller: this.scroller }) {          // 会话卡片（goal / todos / 统计，对齐 Web 端 session-cards）
          ListItem() {
            this.sessionCards()
          }
          .width('100%')

          // LazyForEach 懒加载：可视区 + cachedCount 缓冲按需创建，滑出回收
          LazyForEach(this.msgDs, (item: ChatMessage) => {
            ListItem() {
              this.messageRow(item)
            }
            .width('100%')
          }, (item: ChatMessage) => this.msgDs.keyOf(item))

          if (this.streamActive) {
            ListItem() {
              Row() {
                this.streamRow()
              }
              .width('100%')
              .justifyContent(FlexAlign.Start)
            }
          }
        }
        .width('100%')
        .layoutWeight(1)
        .cachedCount(6)
        .onAreaChange((_o: Area, n: Area) => {
          this.listWidth = Number(n.width)
        })
        .padding({
          left: Design.PAD_PAGE,
          right: Design.PAD_PAGE,
          top: 16,
          bottom: 16
        })
        .backgroundColor(this.pageBg())

        if (this.pendingNote.length > 0) {
          Text(this.pendingNote)
            .fontSize(12)
            .fontColor(Design.DANGER)
            .width('100%')
            .padding({ left: 16, right: 16, bottom: 4 })
            .backgroundColor(this.pageBg())
        }

        // 输入栏
        Column() {
          if (this.showPlusMenu) {
            this.plusMenu()
          }

          if (this.attachments.length > 0) {
            Row({ space: 8 }) {
              ForEach(this.attachments, (att: AttachmentItem, idx: number) => {
                Row({ space: 4 }) {
                  Text(I18n.t('🖼 图片', '🖼 Image ') + (idx + 1).toString())
                    .fontSize(12)
                    .fontColor(this.accent())
                  Text('×')
                    .fontSize(14)
                    .fontColor(Design.DANGER)
                    .onClick(() => {
                      this.removeAttachment(idx)
                    })
                }
                .padding({ left: 8, right: 8, top: 4, bottom: 4 })
                .backgroundColor(Design.chipBg(this.accent()))
                .borderRadius(8)
              }, (att: AttachmentItem, idx: number) => idx.toString() + att.name)
            }
            .width('100%')
            .padding({ left: 8, bottom: 6 })
          }

          // steer 提交反馈条（对齐 Web 端 setComposerSendFeedback）：独立一行在输入行上方，
          // 不能放进输入 Row——width('100%') 会把发送按钮挤出可视区
          if (this.steerFeedback.length > 0) {
            Text(this.steerFeedbackMsg)
              .fontSize(11)
              .fontColor(this.steerFeedback === 'error' ? Design.DANGER
                : (this.steerFeedback === 'accepted' ? Design.SUCCESS : Design.TEXT_HINT(this.uiDark)))
              .width('100%')
              .padding({ left: 12, right: 12, bottom: 3 })
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              // 编辑态反馈语义：淡入淡出（官方 UX 转场检查项）
              .transition(TransitionEffect.OPACITY.animation({ curve: Design.motionCurve }))
          }

          Row({ space: 8 }) {
            // 加号按钮：42vp 圆形背板，菜单展开时旋转 45° 成"×"语义
            Stack() {
              Circle()
                .width(42)
                .height(42)
                .fill(this.showPlusMenu ? Design.chipBgStrong(this.accent()) : Design.SURFACE_SUB(this.uiDark))
              Image($r('app.media.ic_add'))
                .width(22)
                .height(22)
                .fillColor(this.accent())
                .rotate({ angle: this.showPlusMenu ? 45 : 0 })
            }
            .scale({
              x: this.plusPressed ? Design.PRESS_SCALE : 1,
              y: this.plusPressed ? Design.PRESS_SCALE : 1
            })
            .animation({ curve: Design.pressCurve })
            .onTouch((event: TouchEvent) => {
              if (event.type === TouchType.Down) {
                this.plusPressed = true
              } else if (event.type === TouchType.Up || event.type === TouchType.Cancel) {
                this.plusPressed = false
              }
            })
            .onClick(() => {
              this.showPlusMenu = !this.showPlusMenu
            })
            TextInput({ text: $$this.inputText, placeholder: I18n.t('输入消息，/ 唤起命令…', 'Type a message; / for commands…') })
              .height(42)
              .fontSize(14)
              .layoutWeight(1)
              .onChange((v: string) => {
                // 输入 / 开头时弹出命令面板，便于选择
                this.showPlusMenu = v.startsWith('/')
              })
            // 发送按钮：点按走默认方式；开关开启且繁忙时长按 450ms 松开切另一方式（send 路径内守卫）
            Button(this.holdReady
              ? (this.sendModeFor(true) === 'steer'
                ? I18n.t('松开插队', 'Release to steer') : I18n.t('松开排队', 'Release to queue'))
              : (this.sending ? I18n.t('发送中', 'Sending') : I18n.t('发送', 'Send')))
              .height(42)
              .constraintSize({ minWidth: 78 })
              .padding({ left: 12, right: 12 })
              .fontSize(15)
              .fontColor(Color.White)
              .backgroundColor(this.accent())
              .enabled(!this.sending)
              .opacity(this.sending ? 0.6 : 1)
              .onTouch((event: TouchEvent) => {
                this.onSendTouch(event)
              })
          }
          .width('100%')
          .padding({ left: 8, right: 8, top: 8, bottom: 8 + Design.safeBottom() })
          .backgroundColor(Design.SURFACE(this.uiDark))
        }
        .width('100%')
        .backgroundColor(Design.SURFACE(this.uiDark))
      }
      .width('100%')
      .height('100%')

      // 待处理遮罩（审批 + 提问回答）
      if (this.showPending) {
        Column()
          .width('100%')
          .height('100%')
          .backgroundColor(Design.scrim(this.uiDark))
          .onClick(() => {
            this.showPending = false
          })

        Column() {
          Row() {
            Text(I18n.t('待处理', 'Pending'))
              .fontSize(18)
              .fontWeight(FontWeight.Bold)
            Blank()
            Text(I18n.t('关闭', 'Close'))
              .fontSize(14)
              .fontColor(this.accent())
              .onClick(() => {
                this.showPending = false
              })
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 12, bottom: 8 })

          Scroll() {
            Column({ space: 12 }) {
              ForEach(this.currentApprovals(), (a: PendingApproval) => {
                Column({ space: 8 }) {
                  Text(I18n.t('工具审批：', 'Tool approval: ') + a.toolName)
                    .fontSize(15)
                    .fontWeight(FontWeight.Medium)
                  if (a.summary.length > 0) {
                    Text(a.summary)
                      .fontSize(12)
                      .fontColor(Design.TEXT_SUB(this.uiDark))
                  }
                  Row({ space: 10 }) {
                    Button(I18n.t('允许', 'Allow'))
                      .fontSize(14)
                      .height(34)
                      .layoutWeight(1)
                      .backgroundColor(Design.SUCCESS)
                      .onClick(() => {
                        this.appState.approveApproval(a, true)
                      })
                    Button(I18n.t('拒绝', 'Deny'))
                      .fontSize(14)
                      .height(34)
                      .layoutWeight(1)
                      .backgroundColor(Design.DANGER)
                      .onClick(() => {
                        this.appState.approveApproval(a, false)
                      })
                  }.width('100%')
                }
                .width('100%')
                .padding(12)
                .backgroundColor(Design.FILL_LIGHT(this.uiDark))
                .borderRadius(10)
                .alignItems(HorizontalAlign.Start)
              }, (a: PendingApproval) => a.requestId.toString())

              ForEach(this.currentQuestions(), (q: PendingQuestion) => {
                Column({ space: 8 }) {
                  Text(I18n.t('提问', 'Questions'))
                    .fontSize(15)
                    .fontWeight(FontWeight.Bold)
                  ForEach(q.questions, (item: Record<string, Object>, idx: number) => {
                    Column({ space: 6 }) {
                      Text(this.questionText(item, idx))
                        .fontSize(14)
                        .width('100%')
                      ForEach(item['options'] as Array<Record<string, Object>> ?? [], (opt: Record<string, Object>) => {
                        Row() {
                          Text(this.isSelected(q.requestId, idx, String(opt['label'] ?? '')) ? '☑ ' : '☐ ')
                            .fontSize(14)
                            .fontColor(this.accent())
                          Text(String(opt['label'] ?? ''))
                            .fontSize(13)
                            .layoutWeight(1)
                        }
                        .width('100%')
                        .padding({ top: 4, bottom: 4 })
                        .onClick(() => {
                          this.toggleChoice(q.requestId, idx, String(opt['label'] ?? ''))
                        })
                      }, (opt: Record<string, Object>) => String(opt['label'] ?? ''))
                      TextInput({
                        text: this.choiceAt(q.requestId, idx).custom,
                        placeholder: I18n.t('补充说明（可选）', 'Additional note (optional)')
                      })
                        .height(36)
                        .fontSize(13)
                        .onChange((value: string) => {
                          this.setCustom(q.requestId, idx, value)
                        })
                    }
                    .width('100%')
                    .alignItems(HorizontalAlign.Start)
                  }, (item: Record<string, Object>, idx: number) => String(idx) + String(item['id'] ?? ''))

                  Button(I18n.t('提交回答', 'Submit answers'))
                    .fontSize(14)
                    .height(36)
                    .width('100%')
                    .backgroundColor(this.accent())
                    .onClick(() => {
                      this.submitAnswers(q)
                    })
                }
                .width('100%')
                .padding(12)
                .backgroundColor(Design.FILL_LIGHT(this.uiDark))
                .borderRadius(10)
                .alignItems(HorizontalAlign.Start)
              }, (q: PendingQuestion) => q.requestId.toString())

              if (this.pendingNote.length > 0) {
                Text(this.pendingNote)
                  .fontSize(12)
                  .fontColor(Design.DANGER)
                  .width('100%')
              }
            }
            .padding({ left: 16, right: 16, bottom: 16 + Design.safeBottom() })
            .width('100%')
          }
          .layoutWeight(1)
          .scrollBar(BarState.Off)
        }
        .width('100%')
        .height('55%')
        .backgroundColor(Design.SURFACE(this.uiDark))
        .borderRadius({ topLeft: 24, topRight: 24 })
        .align(Alignment.Bottom)
      }

      // 模型选择覆盖层
      if (this.showModels) {
        Column()
          .width('100%')
          .height('100%')
          .backgroundColor(Design.scrim(this.uiDark))
          .onClick(() => {
            this.showModels = false
          })

        // 外层透明容器：四周留缝让面板悬浮（左右 10 / 底部 10+safeBottom）
        Column() {
        Column() {
          // 顶部抓握条（悬浮卡片视觉锚点）
          Row() {
            Column()
              .width(36)
              .height(4)
              .borderRadius(Design.RADIUS_PILL)
              .backgroundColor(Design.FILL_LIGHT(this.uiDark))
          }
          .width('100%')
          .justifyContent(FlexAlign.Center)
          .padding({ top: 10, bottom: 2 })

          Row() {
            Text(I18n.t('模型选择', 'Model selection'))
              .fontSize(18)
              .fontWeight(FontWeight.Bold)
              .fontColor(Design.TEXT_MAIN(this.uiDark))
            Blank()
            Text(I18n.t('关闭', 'Close'))
              .fontSize(14)
              .fontColor(this.accent())
              .padding({ left: 8, right: 8, top: 6, bottom: 6 })
              .onClick(() => {
                this.showModels = false
              })
          }
          .width('100%')
          .padding({ left: 16, right: 12, bottom: 6 })

          Scroll() {
            Column({ space: 14 }) {
              if (this.modelGroups.length === 0) {
                if (this.modelsLoading) {
                  // 首拉骨架屏：灰色块还原分组/chip 布局 + 透明度闪烁（与 SessionsPage 首拉同款）
                  Column() {
                    SkeletonModels()
                  }
                  .width('100%')
                  .padding({ top: 16, bottom: 16 })
                } else {
                  Column({ space: 10 }) {
                    LoadingProgress()
                      .width(26)
                      .height(26)
                      .color(Design.TEXT_HINT(this.uiDark))
                    Text(I18n.t('加载中或暂无可选模型', 'Loading, or no models available'))
                      .fontSize(13)
                      .fontColor(Design.TEXT_SUB(this.uiDark))
                  }
                  .width('100%')
                  .padding({ top: 40, bottom: 40 })
                  .alignItems(HorizontalAlign.Center)
                }
              } else {
                // 当前使用卡片：一眼确认正在跑的模型与档位
                Row({ space: 10 }) {
                  Image($r('app.media.ic_ok'))
                    .width(16)
                    .height(16)
                    .fillColor(this.accent())
                  Column({ space: 2 }) {
                    Text(I18n.t('当前使用', 'Current'))
                      .fontSize(11)
                      .fontColor(Design.TEXT_HINT(this.uiDark))
                    Text(this.currentModelLabel())
                      .fontSize(14)
                      .fontWeight(FontWeight.Medium)
                      .fontColor(Design.TEXT_MAIN(this.uiDark))
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                  }
                  .alignItems(HorizontalAlign.Start)
                  .layoutWeight(1)
                }
                .width('100%')
                .padding(14)
                .backgroundColor(this.chipBg())
                .borderRadius(Design.RADIUS_CARD)

                ForEach(this.modelGroups, (g: ModelGroup) => {
                  Column({ space: 10 }) {
                    // 分组标题：主色竖条 + 名称（与全局分组块视觉语言一致）
                    Row({ space: 8 }) {
                      Column()
                        .width(3)
                        .height(14)
                        .borderRadius(Design.RADIUS_PILL)
                        .backgroundColor(this.accent())
                      Text(g.name)
                        .fontSize(14)
                        .fontWeight(FontWeight.Medium)
                        .fontColor(Design.TEXT_MAIN(this.uiDark))
                    }
                    .width('100%')
                    .alignItems(VerticalAlign.Center)

                    Flex({ wrap: FlexWrap.Wrap }) {
                      ForEach(g.models, (m: ModelEntry) => {
                        this.modelChip(g.id, m)
                      }, (m: ModelEntry) => g.id + '/' + m.id)
                    }
                    .width('100%')
                  }
                  .width('100%')
                  .alignItems(HorizontalAlign.Start)
                }, (g: ModelGroup) => g.id)

                if (this.currentModelEntry() !== null && this.currentEffortOptions().length > 0) {
                  Column({ space: 10 }) {
                    Row({ space: 8 }) {
                      Column()
                        .width(3)
                        .height(14)
                        .borderRadius(Design.RADIUS_PILL)
                        .backgroundColor(this.accent())
                      Text(I18n.t('思考档位', 'Reasoning effort'))
                        .fontSize(14)
                        .fontWeight(FontWeight.Medium)
                        .fontColor(Design.TEXT_MAIN(this.uiDark))
                    }
                    .width('100%')
                    .alignItems(VerticalAlign.Center)

                    Flex({ wrap: FlexWrap.Wrap }) {
                      ForEach(this.currentEffortOptions(), (e: EffortOption) => {
                        this.effortChip(e)
                      }, (e: EffortOption) => e.id)
                    }
                    .width('100%')
                  }
                  .width('100%')
                  .alignItems(HorizontalAlign.Start)
                }
              }
            }
            .padding({ left: 16, right: 16, bottom: 16 })
            .width('100%')
            .alignItems(HorizontalAlign.Start)
          }
          .layoutWeight(1)
          .scrollBar(BarState.Off)
          .edgeEffect(EdgeEffect.Spring)
        }
        .width('100%')
        .height('100%')
        .backgroundColor(Design.SURFACE(this.uiDark))
        .borderRadius(Design.RADIUS_CARD)
        .clip(true)
        .transition(TransitionEffect.asymmetric(
          TransitionEffect.translate({ y: 96 })
            .combine(TransitionEffect.OPACITY)
            .animation({ curve: Design.motionCurve }),
          TransitionEffect.OPACITY
            .animation({ curve: Design.motionCurve })
        ))
        }
        .width('100%')
        .height('60%')
        .padding({ left: 10, right: 10, bottom: 10 + Design.safeBottom() })
        .align(Alignment.Bottom)
      }

      // 重命名覆盖层
      if (this.showRename) {
        this.renameOverlay()
      }
    }
    .width('100%')
    .height('100%')
  }

  private questionText(item: Record<string, Object>, idx: number): string {
    const text = String(item['question'] ?? '')
    const header = String(item['header'] ?? '')
    if (header.length > 0) {
      return `${idx + 1}. ${header}：${text}`
    }
    return `${idx + 1}. ${text}`
  }

  private decodeImages(m: ChatMessage): void {
    for (let i = 0; i < m.images.length; i++) {
      this.decodeOne(m.seq, i, m.images[i])
    }
  }

  private async decodeOne(seq: number, index: number, dataUrl: string): Promise<void> {
    if (this.staleSession()) return
    const owner = this.composerContext()
    try {
      const pixelMap = await ImageDecoder.decode(dataUrl)
      if (!this.ownsComposer(owner)) return
      this.decodedImages = [...this.decodedImages, new DecodedImage(seq, index, pixelMap)]
    } catch (e) {
      if (!this.ownsComposer(owner)) return
      // 解码失败保持占位
    }
  }

  private pixelFor(seq: number, index: number): image.PixelMap | null {
    for (const d of this.decodedImages) {
      if (d.seq === seq && d.index === index) {
        return d.pixelMap
      }
    }
    return null
  }

  private currentEffortOptions(): EffortOption[] {
    const entry = this.currentModelEntry()
    return entry ? entry.effortOptions() : []
  }

  /** 当前模型摘要行（面板顶部卡片）：组名 · 模型名 · 档位，取不到时回退 id */
  private currentModelLabel(): string {
    const cur = this.currentModel
    if (!cur) {
      return I18n.t('未选择', 'Not selected')
    }
    const entry = this.findModel(cur.provider, cur.model)
    if (!entry) {
      return cur.model
    }
    const effort = entry.effortOptions().find((e: EffortOption) => e.id === cur.reasoningEffort)
    let label = entry.name
    if (effort) {
      label += ' · ' + effort.name
    }
    return label
  }

  private currentEffortId(): string {
    const cur = this.currentModel
    return cur ? cur.reasoningEffort : ''
  }

  private isEffortCurrent(effortId: string): boolean {
    const entry = this.currentModelEntry()
    if (!entry) {
      return false
    }
    return entry.isCurrentEffort(effortId, this.currentEffortId())
  }

  /** 统一规格的模型/档位 chip：定高 36、胶囊、按压缩放、选中主色填充+对勾。
   *  注意不能抽成接收 selected 按值参数的公共 @Builder——按值传参不建立渲染依赖，
   *  选中态变化不会刷新；selected/pressed 必须在各自 Builder 体内经 this 求值。 */
  @Builder
  chipBase(key: string, label: string, onTap: () => void) {
    Row({ space: 5 }) {
      if (this.chipSelected(key)) {
        Image($r('app.media.ic_ok'))
          .width(14)
          .height(14)
          .fillColor(Color.White)
      }
      Text(label)
        .fontSize(13)
        .fontColor(this.chipSelected(key) ? Color.White : Design.TEXT_MAIN(this.uiDark))
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
    }
    .height(36)
    .padding({ left: 14, right: 14 })
    .constraintSize({ maxWidth: '100%' })
    .backgroundColor(this.chipSelected(key) ? this.accent() : Design.FILL_LIGHT(this.uiDark))
    .borderRadius(Design.RADIUS_PILL)
    .margin({ right: 8, bottom: 8 })
    .scale({
      x: this.pressedChip === key ? Design.PRESS_SCALE : 1,
      y: this.pressedChip === key ? Design.PRESS_SCALE : 1
    })
    .animation({ curve: Design.pressCurve })
    .onTouch((event: TouchEvent) => {
      if (event.type === TouchType.Down) {
        this.pressedChip = key
      } else if (event.type === TouchType.Up || event.type === TouchType.Cancel) {
        this.pressedChip = ''
      }
    })
    .onClick(onTap)
  }

  /** chip 选中态统一判定：model key 为 'provider/model'，effort key 为 'effort/xxx' */
  private chipSelected(key: string): boolean {
    if (key.startsWith('effort/')) {
      return this.isEffortCurrent(key.substring('effort/'.length))
    }
    const sep = key.indexOf('/')
    if (sep < 0) {
      return false
    }
    return this.isCurrentModel(key.substring(0, sep), key.substring(sep + 1))
  }

  @Builder
  modelChip(provider: string, m: ModelEntry) {
    this.chipBase(provider + '/' + m.id, m.name, () => {
      this.selectModel(provider, m.id)
    })
  }

  @Builder
  effortChip(e: EffortOption) {
    this.chipBase('effort/' + e.id, e.name, () => {
      this.selectEffort(e.id)
    })
  }

  /**
   * 气泡内 Markdown 块级换行上限（vp）：消息区实测宽 × 气泡 maxWidth 占比
   * 再扣气泡左右 padding。constraintSize 的百分比不会下传为子组件测量约束
   * （官方 FAQ faqs-arkui-95/818/1541），必须用数值收住，长文本才在气泡内换行。
   */
  private bubbleMarkdownWidth(ratio: number): number {
    if (this.listWidth <= 0) {
      return 0
    }
    const inner = this.listWidth * ratio - 24
    return inner > 0 ? Math.floor(inner) : 0
  }

  @Builder
  messageRow(item: ChatMessage) {
    if (item.role === 'user') {
      this.userBubble(item)
    } else if (item.role === 'compaction') {
      // 全宽 Row 锚定起始端：气泡 Column 自适应内容宽，直接放进 ListItem 会被水平居中
      Row() {
        this.compactionBar(item)
      }
      .width('100%')
      .justifyContent(FlexAlign.Start)
    } else if (item.role === 'sysnote') {
      // <system-reminder> 注入提示：默认折叠为一行，点击展开正文
      Row() {
        this.sysnoteBar(item)
      }
      .width('100%')
      .justifyContent(FlexAlign.Start)
    } else if (item.role === 'assistant') {
      Row() {
        this.assistantBubble(item)
      }
      .width('100%')
      .justifyContent(FlexAlign.Start)
    } else if (item.role === 'tool') {
      // 工具调用/结果卡片：白底小气泡左对齐，等宽字体
      Row() {
        Column({ space: 4 }) {
          Text(item.text)
            .fontSize(12)
            .fontFamily('monospace')
            .fontColor(Design.TEXT_SUB(this.uiDark))
            .copyOption(CopyOptions.LocalDevice)
        }
        .alignItems(HorizontalAlign.Start)
        .padding({ left: 10, right: 10, top: 7, bottom: 7 })
        .backgroundColor(Design.SURFACE(this.uiDark))
        .borderRadius(Design.RADIUS_CONTROL)
        .constraintSize({ maxWidth: '86%' })
      }
      .width('100%')
      .justifyContent(FlexAlign.Start)
    } else if (item.type === 'agent/status') {
      // 纯状态行（任务开始/结束）：居中灰字，无气泡
      Text(item.text)
        .fontSize(12)
        .fontColor(Design.TEXT_HINT(this.uiDark))
        .width('100%')
        .textAlign(TextAlign.Center)
        .padding({ top: 6, bottom: 6 })
    } else {
      // 其余 role 缺失消息：白底小气泡左对齐，不裸排居中
      Row() {
        this.assistantBubble(item)
      }
      .width('100%')
      .justifyContent(FlexAlign.Start)
    }
  }

  /** 流式气泡内文本的换行上限：与 assistant 气泡同基准（86% − padding），未测得宽时用保守值 */
  private streamTextWidth(): number {
    const w = this.bubbleMarkdownWidth(0.86)
    return w > 0 ? w : 320
  }

  @Builder
  streamRow() {
    Column() {
      Text(this.streamText.length > 0 ? I18n.t('思考中…', 'Thinking…') : I18n.t('正在思考…', 'Thinking…'))
        .fontSize(12)
        .fontColor(Design.TEXT_HINT(this.uiDark))
      if (this.streamText.length > 0) {
        Text(this.streamText)
          .fontSize(14)
          .fontColor(Design.TEXT_MAIN(this.uiDark))
          .copyOption(CopyOptions.LocalDevice)
          .constraintSize({ maxWidth: this.streamTextWidth() })
      }
    }
    .alignItems(HorizontalAlign.Start)
    .padding(12)
    .backgroundColor(Design.SURFACE(this.uiDark))
    .borderRadius({
      topLeft: Design.RADIUS_CARD,
      topRight: Design.RADIUS_CARD,
      bottomLeft: Design.RADIUS_SMALL,
      bottomRight: Design.RADIUS_CARD
    })
    .shadow(Design.cardShadow(this.uiDark))
    .constraintSize({ maxWidth: '86%' })
  }

  @Builder
  userBubble(item: ChatMessage) {
    Row() {
      // 气泡本体（自适应内容宽，受 maxWidth 约束），由外层 justifyContent 锚右
      Column() {
        if (item.images.length > 0) {
          ForEach(item.images, (img: string, idx: number) => {
            if (this.pixelFor(item.seq, idx)) {
              Image(this.pixelFor(item.seq, idx) as image.PixelMap)
                .width(200)
                .height(200)
                .objectFit(ImageFit.Contain)
                .borderRadius(8)
                .margin({ bottom: 4 })
            } else {
              Text(I18n.t('[图片]', '[image]'))
                .fontSize(12)
                .fontColor('#B8D4FF')
                .margin({ bottom: 4 })
            }
          }, (img: string, idx: number) => item.seq.toString() + '-' + idx.toString())
        }
        if (item.text.length > 0) {
          MarkdownView({
            text: item.text,
            baseColor: '#FFFFFF',
            codeBg: '#33FFFFFF',
            codeColor: '#FFFFFF',
            quoteBar: '#66FFFFFF',
            accent: '#FFFFFF',
            followTheme: false,
            maxBlockWidth: this.bubbleMarkdownWidth(0.84)
          })
        }
      }
      .alignItems(HorizontalAlign.End)
      .padding(12)
      .backgroundColor(this.accent())
      .borderRadius({
        topLeft: Design.RADIUS_CARD,
        topRight: Design.RADIUS_CARD,
        bottomLeft: Design.RADIUS_CARD,
        bottomRight: Design.RADIUS_SMALL
      })
      .shadow(Design.cardShadow(this.uiDark))
      .constraintSize({ maxWidth: '84%' })
    }
    .width('100%')
    .justifyContent(FlexAlign.End)
  }

  @Builder
  assistantBubble(item: ChatMessage) {
    Column({ space: 6 }) {
      if (item.images.length > 0) {
        ForEach(item.images, (img: string, idx: number) => {
          if (this.pixelFor(item.seq, idx)) {
            Image(this.pixelFor(item.seq, idx) as image.PixelMap)
              .width(200)
              .height(200)
              .objectFit(ImageFit.Contain)
              .borderRadius(8)
              .margin({ bottom: 4 })
          } else {
            Text(I18n.t('[图片]', '[image]'))
              .fontSize(12)
              .fontColor(Design.TEXT_HINT(this.uiDark))
              .margin({ bottom: 4 })
          }
        }, (img: string, idx: number) => item.seq.toString() + '-' + idx.toString())
      }
      // 思考过程：默认折叠 3 行，点击展开
      if (item.reasoning.length > 0) {
        Column({ space: 4 }) {
          Row() {
            Text(I18n.t('思考过程', 'Reasoning'))
              .fontSize(11)
              .fontColor(Design.TEXT_HINT(this.uiDark))
            Blank().layoutWeight(1)
            Text(this.isReasoningExpanded(item.seq) ? I18n.t('收起', 'Collapse') : I18n.t('展开', 'Expand'))
              .fontSize(11)
              .fontColor(this.accent())
          }

          Text(item.reasoning)
            .fontSize(13)
            .fontColor(Design.TEXT_SUB(this.uiDark))
            .maxLines(this.isReasoningExpanded(item.seq) ? 9999 : 3)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        .alignItems(HorizontalAlign.Start)
        .padding(8)
        .backgroundColor(Design.SURFACE_SUB(this.uiDark))
        .borderRadius(8)
        .onClick(() => {
          this.toggleReasoning(item.seq)
        })
      }
      // 工具调用摘要
      if (item.tools.length > 0) {
        Row({ space: 6 }) {
          Image($r('app.media.ic_code'))
            .width(13)
            .height(13)
            .fillColor(Design.TEXT_HINT(this.uiDark))
          Text(item.toolsLabel())
            .fontSize(11)
            .fontColor(Design.TEXT_HINT(this.uiDark))
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
      }
      if (item.text.length > 0) {
        MarkdownView({
          text: item.text,
          dark: this.uiDark,
          maxBlockWidth: this.bubbleMarkdownWidth(0.86)
        })
      }
    }
    .alignItems(HorizontalAlign.Start)
    .padding(12)
    .backgroundColor(Design.SURFACE(this.uiDark))
    .borderRadius({
      topLeft: Design.RADIUS_SMALL,
      topRight: Design.RADIUS_CARD,
      bottomLeft: Design.RADIUS_CARD,
      bottomRight: Design.RADIUS_CARD
    })
    .shadow(Design.cardShadow(this.uiDark))
    .constraintSize({ maxWidth: '86%' })
  }

  /**
   * 压缩摘要条：默认折叠为一行，点击展开/收起完整摘要。
   * /compact 注入的 checkpoint 对用户是背景信息，折叠避免干扰当前工作。
   */
  @Builder
  compactionBar(item: ChatMessage) {
    Column({ space: 6 }) {
      Row({ space: 8 }) {
        Image($r('app.media.ic_folder'))
          .width(16)
          .height(16)
          .fillColor(this.accent())
        Text(I18n.t('已压缩的历史对话', 'Compacted history'))
          .fontSize(13)
          .fontWeight(FontWeight.Medium)
          .fontColor(Design.TEXT_MAIN(this.uiDark))
          .layoutWeight(1)
        Text(this.expandedCompaction === item.seq ? I18n.t('收起', 'Collapse') : I18n.t('展开', 'Expand'))
          .fontSize(12)
          .fontColor(this.accent())
      }
      .width('100%')
      .onClick(() => {
        if (this.expandedCompaction === item.seq) {
          this.expandedCompaction = -1
        } else {
          this.expandedCompaction = item.seq
        }
      })

      if (this.expandedCompaction === item.seq) {
        MarkdownView({ text: item.compaction, dark: this.uiDark, maxBlockWidth: this.bubbleMarkdownWidth(0.96) })
          .width('100%')
      }
    }
    .alignItems(HorizontalAlign.Start)
    .padding({ left: 12, right: 12, top: 10, bottom: 10 })
    .backgroundColor(Design.FILL_LIGHT(this.uiDark))
    .borderRadius(Design.RADIUS_CONTROL)
    .width('100%')
  }

  /**
   * 系统提示条：DSH 注入的 <system-reminder>（指令提示/技能目录变更等）。
   * 形态与压缩摘要条一致但语义独立：默认折叠一行，点击展开完整正文。
   */
  @Builder
  sysnoteBar(item: ChatMessage) {
    Column({ space: 6 }) {
      Row({ space: 8 }) {
        Image($r('app.media.ic_help'))
          .width(16)
          .height(16)
          .fillColor(this.accent())
        Text(I18n.t('系统提示', 'System note'))
          .fontSize(13)
          .fontWeight(FontWeight.Medium)
          .fontColor(Design.TEXT_MAIN(this.uiDark))
          .layoutWeight(1)
        Text(this.expandedCompaction === item.seq ? I18n.t('收起', 'Collapse') : I18n.t('展开', 'Expand'))
          .fontSize(12)
          .fontColor(this.accent())
      }
      .width('100%')
      .onClick(() => {
        if (this.expandedCompaction === item.seq) {
          this.expandedCompaction = -1
        } else {
          this.expandedCompaction = item.seq
        }
      })

      if (this.expandedCompaction === item.seq) {
        MarkdownView({ text: item.compaction, dark: this.uiDark, maxBlockWidth: this.bubbleMarkdownWidth(0.96) })
          .width('100%')
      }
    }
    .alignItems(HorizontalAlign.Start)
    .padding({ left: 12, right: 12, top: 10, bottom: 10 })
    .backgroundColor(Design.FILL_LIGHT(this.uiDark))
    .borderRadius(Design.RADIUS_CONTROL)
    .width('100%')
  }

  /** 重命名弹层：TextInput + 确认/取消 */
  @Builder
  renameOverlay() {
    Stack() {
      Column()
        .width('100%')
        .height('100%')
        .backgroundColor(Design.scrim(this.uiDark))
        .onClick(() => {
          this.showRename = false
        })
      Column({ space: 14 }) {
        Text(I18n.t('重命名会话', 'Rename session'))
          .fontSize(17)
          .fontWeight(FontWeight.Bold)
          .fontColor(Design.TEXT_MAIN(this.uiDark))
        TextInput({ text: $$this.renameText, placeholder: I18n.t('输入新标题', 'New title') })
          .height(44)
          .fontSize(14)
          .maxLength(80)
          .borderRadius(Design.RADIUS_CONTROL)
        Row({ space: 10 }) {
          Button(I18n.t('取消', 'Cancel'))
            .fontSize(14)
            .height(40)
            .layoutWeight(1)
            .backgroundColor(Design.FILL_LIGHT(this.uiDark))
            .fontColor(Design.TEXT_MAIN(this.uiDark))
            .borderRadius(Design.RADIUS_CONTROL)
            .onClick(() => {
              this.showRename = false
            })
          Button(I18n.t('保存', 'Save'))
            .fontSize(14)
            .height(40)
            .layoutWeight(1)
            .backgroundColor(this.accent())
            .borderRadius(Design.RADIUS_CONTROL)
            .onClick(() => {
              this.submitRename()
            })
        }
        .width('100%')
      }
      .padding(20)
      .borderRadius(Design.RADIUS_CARD)
      .backgroundColor(Design.SURFACE(this.uiDark))
      .margin({ left: 32, right: 32 })
    }
    .width('100%')
    .height('100%')
    .alignContent(Alignment.Center)
  }

  private isReasoningExpanded(seq: number): boolean {
    return this.expandedReasoning.includes(seq)
  }

  private toggleReasoning(seq: number): void {
    if (this.expandedReasoning.includes(seq)) {
      this.expandedReasoning = this.expandedReasoning.filter((n: number) => n !== seq)
    } else {
      this.expandedReasoning = [...this.expandedReasoning, seq]
    }
  }

  /** 停止当前任务：先确认，再发 session.cancel */
  private confirmCancel(): void {
    AlertDialog.show({
      title: I18n.t('停止当前任务', 'Stop current turn'),
      message: I18n.t('将中断正在运行的这一轮对话，已产生的输出会保留。', 'This interrupts the running turn; generated output is kept.'),
      autoCancel: true,
      primaryButton: {
        value: I18n.t('取消', 'Cancel'),
        action: () => {
        }
      },
      secondaryButton: {
        value: I18n.t('停止', 'Stop'),
        fontColor: Design.DANGER,
        action: () => {
          this.cancelSession()
        }
      }
    })
  }

  private async cancelSession(): Promise<void> {
    if (this.staleSession()) return
    const owner = this.composerContext()
    const s = this.appState.server
    if (!s || this.sessionId.length === 0) {
      return
    }
    try {
      const payload: SessionCancelPayload = { sessionId: this.sessionId }
      await GatewayApi.rpc(s.normalizedUrl(), s.token, 'session.cancel', payload)
      if (!this.ownsComposer(owner)) return
      this.pendingNote = I18n.t('已请求停止', 'Stop requested')
    } catch (e) {
      if (!this.ownsComposer(owner)) return
      this.pendingNote = I18n.t('停止失败：', 'Stop failed: ') + (e as Error).message
    }
  }

  private hasImages(item: ChatMessage): boolean {
    return item.images.length > 0
  }
}
