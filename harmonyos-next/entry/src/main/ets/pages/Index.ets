import { windowHistory, WindowHistory } from '../services/WindowHistory';
import { UI_LANGUAGE, uiLabel } from '../services/UiLabels';
import { restoreLanguage, saveLanguage, updateLanguage } from '../services/UiLanguage';
import { DiagnosticPanel } from '../components/DiagnosticPanel';
import { diagnosticTask, DiagnosticStep, endpointKind } from '../services/Diagnostics';
import { diagnosticJournal } from '../services/DiagnosticJournal';
import { bundleManager, common } from '@kit.AbilityKit';
import { KeyboardAvoidMode } from '@kit.ArkUI';
import { BusinessError, deviceInfo } from '@kit.BasicServicesKit';
import { scanBarcode, scanCore } from '@kit.ScanKit';
import { picker } from '@kit.CoreFileKit';
import { image } from '@kit.ImageKit';
import { http } from '@kit.NetworkKit';
import { ComputerAlias, ConnectionStore, HostProfile, PAIRING_LINK_KEY, Pairing, connectionOrigin, createConnection, newHost,
  normalizeConnectionAddress, parsePairingLink } from '../services/ConnectionStore';
import type { Connection } from '../services/ConnectionStore';
import { LanDiscovery } from '../services/LanDiscovery';
import type { LanDiscoveryView } from '../services/LanDiscovery';
import type { LanDiscoveryHost } from '../services/LanDiscoveryProtocol';
import { util } from '@kit.ArkTS';
import { Candidate, fastest, importRoutes, probeBatch, reviewRoutes } from '../services/DeviceRoutes';
import { accessRequest, AccessReply, DeviceAccess, approveComputer, joinComputer } from '../services/DeviceAccess';
import { CloudRelayPage } from '../components/CloudRelayPage';
import { skinControlSlot } from '../services/CustomSkinFormat';
import { customIcon } from '../services/CustomSkinLibrary';
import { SavedRelay } from '../services/CloudRelay';
import type { RouteState } from '../services/ConnectionStore';
import { DeviceHubPage } from '../components/DeviceHubPage';
import { PersonalPairing, personalError } from '../services/PersonalPairing';
import { Computer, computerName, computers, computerId, computerRoutes, grantCount, matchingProfiles, personalDevice,
  routeOrder, sameGrant, savedComputerAliases } from '../services/DeviceHub';
import { LanPairing, LanPairingError } from '../services/LanPairing';
import { ConnectionStatusPage } from '../components/ConnectionStatusPage';
import { UsageStatsPage } from '../components/UsageStatsPage';
import { InsightsPage } from '../components/InsightsPage';
import { WindowFloat } from '../components/WindowFloat';
import { HostToolsPage } from '../components/HostToolsPage';
import type { ToolView } from '../services/HostTools';
import { PluginCenterPage } from '../components/PluginCenterPage';
import { CommunityPage } from '../components/CommunityPage';
import { AppAboutPage } from '../components/AppAboutPage';
import { CacheCleanupPage } from '../components/CacheCleanupPage';
import { CommunityJournal } from '../services/CommunityJournal';
import type { PluginTicket } from '../services/Plugins';
import { RelayPairingReview, readRelayPairingFile, reviewSecurePairing } from '../services/RelayPairing';
import { AgentPreset, EventChannel, Gateway, GatewayError, HistoryPage, Session, SessionEvent, Workspace } from '../services/Gateway';
import type { HarmonyPushRegistration, PromptMode, SendPreference, SessionProjections } from '../services/Gateway';
import { PendingRequest, PendingResponse, QuestionAnswer, planRevision, updatePending, validPlanAnswers } from '../services/Interactions';
import { QuestionForm } from '../components/QuestionForm';
import { SessionAction, SessionActions } from '../components/SessionActions';
import { SessionModelsPage } from '../components/SessionModelsPage';
import { ModelProvidersPage } from '../components/ModelProvidersPage';
import { SessionGoalPage } from '../components/SessionGoalPage';
import { SessionQueuePage } from '../components/SessionQueuePage';
import { SessionSearchPage } from '../components/SessionSearchPage';
import { SubagentsPage } from '../components/SubagentsPage';
import { MAX_SUBAGENT_DEPTH, SubagentEntry, SubagentPathEntry, SubagentStop } from '../services/Subagents';
import { SEARCH_OLDER_PAGES, SearchCatalogEntry, SearchMemory, SearchResult, SearchableMessage,
  searchSnippetSeq } from '../services/SessionSearch';
import { QueueFeed, QueueObservation, QueueRisk, queueBusy, queueIsOlder, readQueue } from '../services/SessionQueue';
import { GoalMutation, GoalObservation, GoalProjection, GoalRef, GoalWire, GoalWrite, canChangeGoal,
  goalOutcomeMatches, newerGoal, readGoal } from '../services/SessionGoals';
import { MarkdownView } from '../components/MarkdownView';
import { forgetInboxIdentity, migrateInboxIdentity } from '../services/FileInboxIdentity';
import { FileInboxPage } from '../components/FileInboxPage';
import { HostFilesPage } from '../components/HostFilesPage';
import { WorkspaceManagementPage } from '../components/WorkspaceManagementPage';
import { WorkspaceIntent, WorkspaceWrite, planWorkspace, workspaceConfirmed } from '../services/WorkspaceChanges';
import { HostSchedulePage } from '../components/HostSchedulePage';
import { ScheduleChoice, ScheduleReference } from '../services/HostSchedule';
import { AssistantPreview, isAssistantChunk } from '../services/AssistantPreview';
import { ReasoningTranslation, REASONING_SOURCE_LIMIT, ReasoningTranslateRequest,
  ReasoningTranslationEvent, ReasoningTranslationSnapshot, ReasoningTranslationView } from '../services/ReasoningTranslation';
import { EventBatch, EventFeed, EventMode } from '../services/EventFeed';
import { PlanHistory, PlanRecord, planOutcomeLabel } from '../services/PlanHistory';
import { PlanObservation, PlanProjection, isObservedTarget, observedPlan, validSequence } from '../services/PlanMode';
import { SessionSort, arrangeSessions, sessionIds, sessionTime } from '../services/SessionCatalog';
import { MORE_GROUPS, APPEARANCE_ENTRY, OPERATION_RECEIPTS_ENTRY, PRIMARY_ENTRIES, SIDEBAR_GROUPS, SIDEBAR_RAIL,
  MoreEntryContext, MoreEntryDef, MoreEntryKey, MoreGroupDef, PrimaryEntry, PrimaryEntryDef, SidebarEntryDef,
  SidebarEntryKey, SidebarGroupDef, SidebarRailDef, SidebarRailKey, moreEntryByKey, moreEntryEnabled }
  from '../services/PrimaryNav';
import { PENDING_NOTICE_KEY, TASK_NOTICE_KEY, PendingNoticeCheckpoint, PendingNoticeTarget, TaskNoticeTarget,
  parsePendingNotice, parseTaskNotice, pendingNoticeCheckpoint, pendingNoticeIdentity, recoverPendingNotices,
  requestForPendingNotice } from '../services/PendingNoticeTarget';
import { RemoteNotices } from '../services/RemoteNotices';
import { PushReadiness, PushReadinessCheck, pushReadinessText, readPushDevice } from '../services/PushReadiness';
import { applyBackgroundPolling, forgetBackgroundScope, scopeFor, cancelBackgroundNotices, configureBackgroundPolling,
  markBackgroundVisibility, seedBackgroundPending } from '../services/BackgroundPolling';
import { BACKGROUND_TIER_CAVEAT, backgroundCheckLabel, backgroundMinutesLabel,
  backgroundTierHint } from '../services/BackgroundPollingPolicy';
import { PeakReminderDevice } from '../services/PeakReminderDevice';
import { PeakReminders, PeakReminderView } from '../services/PeakReminders';
import { TaskReminders, TaskResult } from '../services/TaskReminders';
import { TaskCheckpointStore } from '../services/TaskCheckpointStore';
import { HostEventResume } from '../services/HostEventResume';
import { ConversationImage, DraftImage, MAX_DRAFT_IMAGES, MAX_DRAFT_IMAGE_BYTES, conversationImage } from '../services/ChatImageFormat';
import { ConversationFile, DraftFile, MAX_DRAFT_FILES, conversationFile } from '../services/ChatFileFormat';
import { CHAT_FILE_UPLOAD_MAX_BYTES } from '../services/UploadContract';
import { readDraftFile, uploadDraftFile } from '../services/ChatFileUpload';
import { clearHostImageCache, previewChatImage, previewImageBytes, readDraftImage,
  readHostCachedImage, rememberHostChatImage } from '../services/ChatImages';
import { cacheClearText, hostCacheKey } from '../services/CacheUsageFormat';
import { SlashEntry, slashCanBecomeMessage, slashName, slashPrefix } from '../services/SlashCommands';
import { SessionExport, clearSessionZipCache } from '../services/SessionExport';
import { HistoryCacheStore } from '../services/HistoryCacheStore';
import { HISTORY_WINDOW_OVERSCAN, HistoryNotifyScheduler, HistoryRowCache, HistoryRowChanges, HistoryRowRef,
  HistoryRowSeed, ROW_KIND_DELIVERY, ROW_KIND_ENDING, ROW_KIND_MESSAGE,
  buildHistoryRows, diffHistoryRows, findHistoryRowIndex, hasHistoryChanges,
  historyRowCacheKey, historyRowIdentity, historyRowKey, historyTailSeq, historyWindowRange, insertedRowsBefore,
  retainedRowLimit } from '../services/HistoryWindow';
import { FileDownload, StagedFile, clearHostTransferCache, removeStaged, saveToDevice } from '../services/FileDownload';
import { BackgroundFileTransfer, FileTransferSupport, transferSupportLabel } from '../services/BackgroundFileTransfer';
import { sessionZipName } from '../services/SessionZipFormat';
import { BranchMarker, BranchPoint, ForkReceiptReference, TurnBranches, TurnResult, TurnUsage } from '../services/TurnBranches';
import { TurnResultBar } from '../components/TurnResultBar';
import { MessageMetaBar } from '../components/MessageMetaBar';
import { ToolCallRow } from '../components/ToolCallRow';
import { ChatPreferences, PermissionChooser } from '../components/ChatPreferences';
import { ChatOptions, ReviewInput, ReviewRow, addReview, canSummarize, chatOptions, collectReview, reviewOutcome,
  reviewSource } from '../services/ChatReview';
import { ToolBlockView, ToolCallBlock, ToolResults, parseToolContent, toolStamp, toolViews } from '../services/ToolBlocks';
import { TurnChangesPage } from '../components/TurnChangesPage';
import { TurnChange, mergeTurnChanges, turnChange } from '../services/TurnChanges';
import { HandoffPointer, freshHandoff, handoffEligible, handoffKey, handoffPublication } from '../services/Handoff';
import { DeliveredFile, DeliveryDirectory, DeliveryNotice, deliveryDirectory, deliveryNotice, deliveryTarget,
  distinctDeliveries } from '../services/Deliverables';
import type { HostFileLink } from '../services/HostFiles';
import { ContinuationProjection, ContinuationReceipt, TurnFailure, continuationProjection, mergeContinuation,
  turnFailure } from '../services/Continuation';
import { OPERATION_RESTORE_LIMIT, OperationOutcome, OperationReceipt, applyOperationOutcome,
  beginOperationReceipt, forgetOperationReceipt, mergeOperationReceipts, operationIntent,
  restorableOperationReceipts, validOperationId } from '../services/OperationReceipts';
import { OperationReceiptsPage } from '../components/OperationReceiptsPage';
import { ReferenceSuggestions } from '../components/ReferenceSuggestions';
import { ComposerReference, ReferenceCatalog, ReferenceEdit, ReferenceSelection, editedCaret, insertReference,
  openReference, referenceAt, sameReference } from '../services/ComposerReferences';
import { VoiceDictation, VoiceView, insertDictation, voiceDictationSupported } from '../services/VoiceDictation';
import { APP_RADIUS_DEFAULT, CONTROL_HEIGHT, FONT, PANEL_BLUR_RADIUS, PALETTE_KEY, SPACE, findSkin, palette,
  skinFinish, validPalette } from '../services/Appearance';
import { computeLayoutMetrics, normalizeFontScale } from '../services/AdaptiveLayout';
import type { LayoutMetrics } from '../services/AdaptiveLayout';

import { AppearanceStore } from '../services/AppearanceStore';
import { AppearancePage } from '../components/AppearancePage';
import { SkinBackdrop } from '../components/SkinBackdrop';
import { NETWORK_MODE_DEFAULT, NETWORK_MODE_KEY, NetworkPolicy, networkPolicy, readNetworkMode }
  from '../services/NetworkPolicy';
import { NetworkPolicyStore } from '../services/NetworkPolicyStore';
// 与 Web 端一一对应的基础件（docs/harmonyos-ui-parity.md 第 2 节）。
import { UiChip, UiGroup, UiGroupHead, UiIconButton, UiPageHead, UiPill, UiPrimaryButton, UiRow,
  UiSectionHead, UiSheet } from '../components/UiKit';

interface Message extends SearchableMessage {
  user: boolean;
  images: ConversationImage[];
  files: ConversationFile[];
  turn?: number;
  // 历史事件里真实存在的时间（SessionEvent.time）与单条用量（assistant/message.data.usage）。
  time?: number | string;
  usage?: TurnUsage;
  // 工具调用块（assistant/message.content 里的 tool-call）及其折叠视图。
  toolCalls: ToolCallBlock[];
  tools: ToolBlockView[];
  // 生成 tools 时的结果签名：结果晚到时页面只重建签名变化的消息。
  toolStamp?: string;
  // 历史 assistant/message 里的 reasoning/thinking 块（按出现顺序以空行连接）。
  // 只用于折叠展示与思考翻译，不进入 visibleAssistantMessage 的正文判定。
  reasoning: string;
}

interface ChatRow {
  // LazyForEach 行键：会话 + 行类型 + seq + 内容版本（stamp）。键变化才重建该行，
  // 未变化的行沿用原组件实例；CHANGE 通知同时下发新键。
  key: string;
  seq: number;
  kind: string;
  message?: Message;
  delivery?: boolean;
  failure?: TurnFailure;
}

/**
 * LazyForEach 的历史行数据源。
 *
 * 数据源只持有紧凑的行索引（`HistoryRowRef`）与一份有上限的行对象缓存；
 * 消息正文仍只有页面里那一份 `messages` 数组。每次刷新先做增量 diff，再合并成
 * 一次 `onDatasetChange` 批量通知：流式 token 或工具结果只刷新受影响的行，
 * 长会话不会整表重建。窗口外的行对象由 `retainWindow` 释放。
 */
class ChatRowDataSource implements IDataSource {
  private rows: HistoryRowRef[] = [];
  private readonly cache: HistoryRowCache<ChatRow> = new HistoryRowCache<ChatRow>(retainedRowLimit(0));
  private readonly listeners: DataChangeListener[] = [];
  private sessionId: string = '';
  private provider?: (row: HistoryRowRef) => ChatRow = undefined;

  bind(provider: (row: HistoryRowRef) => ChatRow): void {
    this.provider = provider;
  }

  totalCount(): number {
    return this.rows.length;
  }

  getData(index: number): ChatRow {
    const row = this.rows[index];
    if (row === undefined) return this.placeholder();
    const cacheKey = historyRowCacheKey(row);
    const cached = this.cache.get(cacheKey);
    if (cached !== undefined) return cached;
    const materialized = this.provider === undefined ? this.placeholder(row) : this.provider(row);
    materialized.key = historyRowKey(this.sessionId, row);
    this.cache.set(cacheKey, materialized);
    return materialized;
  }

  registerDataChangeListener(listener: DataChangeListener): void {
    if (this.listeners.indexOf(listener) < 0) this.listeners.push(listener);
  }

  unregisterDataChangeListener(listener: DataChangeListener): void {
    const index = this.listeners.indexOf(listener);
    if (index >= 0) this.listeners.splice(index, 1);
  }

  refAt(index: number): HistoryRowRef | undefined {
    if (!Number.isSafeInteger(index) || index < 0 || index >= this.rows.length) return undefined;
    return this.rows[index];
  }

  indexOfIdentity(identity: string): number {
    if (!identity) return -1;
    for (let index = 0; index < this.rows.length; index++) {
      if (historyRowIdentity(this.sessionId, this.rows[index]) === identity) return index;
    }
    return -1;
  }

  indexOfRow(seq: number, kind: string): number {
    return findHistoryRowIndex(this.rows, seq, kind);
  }

  /** 只保留可视窗口附近的行对象；旧窗口随之释放。 */
  retainWindow(firstData: number, visible: number): void {
    const range = historyWindowRange(this.rows.length, firstData, visible, HISTORY_WINDOW_OVERSCAN);
    const keys: string[] = [];
    for (let index = range.start; index < range.start + range.count && index < this.rows.length; index++) {
      keys.push(historyRowCacheKey(this.rows[index]));
    }
    this.cache.retain(keys);
    this.cache.setLimit(retainedRowLimit(visible));
  }

  /** 会话切换或离开会话：清空行与缓存并整表刷新。 */
  reset(sessionId: string): void {
    this.sessionId = sessionId;
    this.rows = [];
    this.cache.clear();
    this.emitReload();
  }

  /** 提交新的行索引，返回实际执行的增量变更（用于滚动锚点校正）。 */
  apply(sessionId: string, rows: HistoryRowRef[]): HistoryRowChanges {
    const next = Array.isArray(rows) ? rows : [];
    if (this.sessionId !== sessionId) {
      this.sessionId = sessionId;
      this.rows = next;
      this.cache.clear();
      this.emitReload();
      return { inserted: [{ start: 0, count: next.length }], removed: [], changed: [], reload: true };
    }
    const changes = diffHistoryRows(this.rows, next);
    if (!hasHistoryChanges(changes)) {
      this.rows = next;
      return changes;
    }
    for (const index of changes.changed) {
      const row = next[index];
      if (row !== undefined) this.cache.release(historyRowCacheKey(row));
    }
    if (changes.reload) this.cache.clear();
    this.rows = next;
    this.emit(changes, next);
    return changes;
  }

  private emit(changes: HistoryRowChanges, rows: HistoryRowRef[]): void {
    if (this.listeners.length === 0) return;
    if (changes.reload) {
      this.emitReload();
      return;
    }
    const operations: DataOperation[] = [];
    for (let index = changes.removed.length - 1; index >= 0; index--) {
      const range = changes.removed[index];
      operations.push({ type: DataOperationType.DELETE, index: range.start, count: range.count });
    }
    for (const range of changes.inserted) {
      const keys: string[] = [];
      for (let index = range.start; index < range.start + range.count && index < rows.length; index++) {
        keys.push(historyRowKey(this.sessionId, rows[index]));
      }
      operations.push({ type: DataOperationType.ADD, index: range.start, count: range.count, key: keys });
    }
    for (const index of changes.changed) {
      if (index >= 0 && index < rows.length) {
        // 新键随 CHANGE 一起下发：stamp 变了的行才会重建，其余行保留组件实例。
        operations.push({ type: DataOperationType.CHANGE, index: index,
          key: historyRowKey(this.sessionId, rows[index]) });
      }
    }
    if (operations.length === 0) return;
    for (const listener of this.listeners) listener.onDatasetChange(operations);
  }

  private emitReload(): void {
    if (this.listeners.length === 0) return;
    const operations: DataOperation[] = [{ type: DataOperationType.RELOAD }];
    for (const listener of this.listeners) listener.onDatasetChange(operations);
  }

  private placeholder(row?: HistoryRowRef): ChatRow {
    return { key: '', seq: row === undefined ? -1 : row.seq, kind: row === undefined ? '' : row.kind };
  }
}

interface ContinuationRun {
  sessionId: string;
  ending: number;
  receiptId?: string;
  phase: 'submitting' | 'checking' | 'unknown' | 'accepted';
}

interface SessionDraft {
  text: string;
  images: DraftImage[];
  files: DraftFile[];
  unconfirmed?: PromptMode;
  receiptId?: string;
}

interface VoiceTarget {
  sessionId: string;
  generation: number;
  draft: string;
  caret: number;
}

interface SendTouch {
  id: number;
  x: number;
  y: number;
}

interface ForkChoice {
  sourceId: string;
  point: BranchPoint;
  summary: string;
}

interface ForkRun {
  sourceId: string;
  atSeq: number;
  phase: 'submitting' | 'checking' | 'unknown';
  receiptId?: string;
  checked?: boolean;
}

interface SlashRun {
  sessionId: string;
  name: string;
  phase: 'running' | 'unknown';
  operationId?: string;
}

interface SessionZip {
  id: number;
  sessionId: string;
  received: number;
  total?: number;
  staged?: StagedFile;
  error?: string;
}

interface RunningState {
  sessionId: string;
  running: boolean;
}

interface CatalogRow {
  key: string;
  label: string;
  session?: Session;
  pinned: boolean;
}

type PlanChangePhase = 'sending' | 'awaiting' | 'unknown';
// 断点、字体缩放与各页内容上限集中在 services/AdaptiveLayout.ets，页面只消费 metrics()。
// 会话页抽屉 = 左侧图标栏 + 右侧内容面板（对齐 Android/Web 的 group-drawer-rail + group-drawer-panel）。
// 图标栏固定 64vp；内容面板最多 340vp，窄屏由 layoutWeight 自动收窄。滑出位移取两者之和，
// 保证抽屉在任何断点都能完全移出屏幕。
const SIDEBAR_RAIL_WIDTH = 64;
const SIDEBAR_PANEL_MAX_WIDTH = 340;
const SIDEBAR_SLIDE_DISTANCE = SIDEBAR_RAIL_WIDTH + SIDEBAR_PANEL_MAX_WIDTH;
// 面板预览条数：最近会话 8 条（需求），待处理 5 条（Web 版为 6，手机屏更窄故再减一）。
const SIDEBAR_RECENT_LIMIT = 8;
const SIDEBAR_PENDING_LIMIT = 5;

interface PlanChange {
  sessionId: string;
  id: number;
  target: boolean;
  phase: PlanChangePhase;
}

function toMessage(event: SessionEvent, toolResults?: ToolResults): Message | undefined {
  if (!event || !Number.isSafeInteger(event.seq) || !event.data) {
    return undefined;
  }
  const user = event.type === 'user/message';
  if (!user && event.type !== 'assistant/message') {
    return undefined;
  }
  const data = event.data;
  const source = data.source ?? data.message?.source;
  if (user && source?.kind && source.kind !== 'user') {
    return undefined;
  }
  const content = data.message?.content ?? data.content;
  const blocks: Object[] = Array.isArray(content) ? content as Object[] : [];
  const text = Array.isArray(content) ? content.filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text).join('\n\n') : (typeof data.text === 'string' ? data.text : '');
  // 思考块与 Web 端相同：保留原文空白，多个 reasoning/thinking 块以空行连接。
  const reasoning = user || !Array.isArray(content) ? '' : content.filter(block =>
    (block?.type === 'reasoning' || block?.type === 'thinking') && typeof block.text === 'string' && block.text)
    .map(block => block.text).join('\n\n').slice(0, REASONING_SOURCE_LIMIT);
  const images: ConversationImage[] = [];
  const files: ConversationFile[] = [];
  if (Array.isArray(content)) {
    for (const block of content) {
      if (!block) continue;
      const image = conversationImage(block);
      if (image) images.push(image);
      const file = conversationFile(block);
      if (file) files.push(file);
    }
  }
  // 历史工具调用：assistant/message.content 里的 tool-call 块按出现顺序折叠；
  // 输出来自 tool/result 事件（或部分主机内联的 tool-result 块）。
  const parsed = parseToolContent(blocks);
  if (!user && toolResults !== undefined) {
    for (const inline of parsed.results) {
      toolResults.addInline(inline);
    }
  }
  const toolRows = user ? [] : toolViews(parsed.calls, toolResults);
  return text.trim() || reasoning.trim() || images.length || files.length || toolRows.length ? { seq: event.seq, user: user, text: text,
    reasoning: reasoning, images: images, files: files, turn: Number.isSafeInteger(data.turn) ? data.turn : undefined,
    time: event.time, usage: user ? undefined : data.usage, toolCalls: user ? [] : parsed.calls,
    tools: toolRows, toolStamp: user ? '' : toolStamp(parsed.calls, toolResults) } : undefined;
}

/**
 * 与旧行为一致：只有带正文/图片/附件的助手消息才算「可见回复」。
 * 新增的工具折叠行不改变分支点与复制回轮的选取（TurnBranches 的 visibleAssistant/hasText 语义不变）。
 */
function visibleAssistantMessage(message?: Message): boolean {
  return !!message && (!!message.text.trim() || message.images.length > 0 || message.files.length > 0);
}

function sessionTitle(session: Session): string {
  return session.projections?.values?.title || session.title || session.name || '未命名会话';
}

// 侧栏「最近会话」的时间戳：只做粗粒度相对时间，不引日期库，也不跟随系统时区格式化。
function sessionTimeLabel(value?: number): string {
  const time = sessionTime(value);
  if (!time) return '';
  const minutes = Math.floor((Date.now() - time) / 60000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return minutes + ' 分钟前';
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + ' 小时前';
  return Math.floor(hours / 24) + ' 天前';
}

interface SavedHostGroup {
  name: string;
  hosts: HostProfile[];
}

@Entry
@Component
struct Index {
  @StorageProp(UI_LANGUAGE) private uiLanguage: string = 'zh';
  @StorageProp('remoteUiChoice') private languageChoice: string = 'system';
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @State private address: string = '';
  @State private token: string = '';
  @State private showCloudRelay: boolean = false;
  @State private showDeviceHub: boolean = false;
  @State private personalProgress: string = '';
  @State private expandAdvanced: boolean = false;
  @State private expandComputer: string = '';
  private personalAttempt?: PersonalPairing;
  private joinSource?: Gateway;
  @State private linkComputer: boolean = false;
  private joinChoice?: (allow: boolean) => void;
  @State private joinName: string = '';
  @State private profiles: HostProfile[] = [];
  @State private computerAliases: ComputerAlias[] = [];
  @State private readingHosts: boolean = true;
  @State private pairing: Pairing | undefined = undefined;
  @State private pairingInput: string = '';
  @State private showPairingInput: boolean = false;
  @State private lanView: LanDiscoveryView = { phase: 'idle', error: '', hosts: [] };
  @State private lanVisible: boolean = false;
  @State private lanHost?: LanDiscoveryHost = undefined;
  @State private lanCode: string = '';
  @State private lanPairingBusy: boolean = false;
  @State private lanPairingError: string = '';
  @State private lanReviewHost?: LanDiscoveryHost = undefined;
  @State private scanning: boolean = false;
  @State private selectingRelay: boolean = false;
  @State private relayReview?: RelayPairingReview = undefined;
  @State private relayToken: string = '';
  @State private removeHostId: string = '';
  // 连接页输入框的聚焦字段（只用于描边换 accentLine，不参与业务判断）。
  @State private setupFocus: string = '';
  // 当前被点开显示的密码字段 key；只影响渲染，不参与鉴权，也不落盘。
  @State private revealedField: string = '';
  private credentialHostId: string = '';
  @StorageLink(PAIRING_LINK_KEY) @Watch('receivePairing') private pairingLink: string = '';
  @StorageLink(PENDING_NOTICE_KEY) @Watch('receivePendingNotice') private pendingNotice: string = '';
  @StorageLink(TASK_NOTICE_KEY) @Watch('receiveTaskNotice') private taskNotice: string = '';
  @State private connected: boolean = false;
  @State private handoff?: HandoffPointer = undefined;
  @State private handoffOpening: boolean = false;
  @State private handoffNotice: string = '';
  @State private connecting: boolean = false;
  @State private sessions: Session[] = [];
  @State private confirmedBranches: Session[] = [];
  @State private turnResults: Map<number, TurnResult> = new Map();
  @State private expandedTurnUsage: number[] = [];
  // 虚拟化列表的行数（只用于「对话」分区头与空态；行本身在 ChatRowDataSource 里）。
  @State private chatRowCount: number = 0;
  @State private turnChanges: TurnChange[] = [];
  @State private changesByReply: Map<number, number> = new Map();
  @State private reviewTurn?: number = undefined;
  @State private reviewBack: number = 0;
  private chatFirstVisible: number = 0;
  // 长历史窗口化：行索引 + 有上限的行对象缓存 + 按帧合并的通知调度器。
  // 行索引是唯一权威；消息正文仍只有 this.messages 一份，数据源不再复制历史。
  private readonly chatSource: ChatRowDataSource = new ChatRowDataSource();
  private readonly chatRowSync: HistoryNotifyScheduler = new HistoryNotifyScheduler();
  private chatSpine: HistoryRowRef[] = [];
  private chatSpineSession: string = '';
  // getData 用的消息镜像（普通字段，避免在行构建时订阅 @State messages 造成全量重建）。
  private chatMessages: Message[] = [];
  // 会话卡的按压态（panel2）；只是视觉状态，不参与业务判断。
  @State private pressedCatalog: string = '';
  // 会话首页的工作区过滤（仅目录呈现，不改 RPC 与会话排序）。
  @State private workspaceFilter: string = '';
  private reviewAnchorIndex: number = 0;
  @State private forkChoice?: ForkChoice = undefined;
  @State private forkRuns: ForkRun[] = [];
  @State private continuation?: ContinuationProjection = undefined;
  @State private continuationRuns: ContinuationRun[] = [];
  @State private continuationReady: boolean = false;
  @State private archivedIds: string[] = [];
  @State private archivesKnown: boolean = false;
  @State private pinnedIds: string[] | undefined = undefined;
  @State private catalogWorkspaces: Workspace[] = [];
  @State private showWorkspaceManager: boolean = false;
  @State private workspaceBack: number = 0;
  @State private workspaceBusy: boolean = false;
  @State private workspaceFeedback: string = '';
  @State private workspacePending?: WorkspaceWrite = undefined;
  @State private showSchedule: boolean = false;
  @State private showUsage: boolean = false;
  @State private showInsights: boolean = false;
  @State private insightsSessionId: string = '';
  @State private insightsProjection?: SessionProjections = undefined;
  @State private windowOpen: boolean = false;
  @State private windowHidden: boolean = false;
  @State private windowInfo: WindowHistory = { available: false, shots: [] };
  @State private hostToolsView?: ToolView = undefined;
  @State private toolsBack: number = 0;
  private toolsGeneration: number = 0;
  @State private showPlugins: boolean = false;
  @State private showCommunity: boolean = false;
  @State private showAbout: boolean = false;
  @State private showCacheCleanup: boolean = false;
  @State private showAppearance: boolean = false;
  @State private communityBack: number = 0;
  @State private pluginsBack: number = 0;
  private pluginHostId: string = '';
  @State private usageBack: number = 0;
  @State private insightsBack: number = 0;
  @State private scheduleBack: number = 0;
  @State private scheduleRefresh: number = 0;
  @State private scheduleCheckpointReady: boolean = false;
  @State private scheduleReference?: ScheduleReference = undefined;
  private scheduleCheckpointSave: Promise<void> = Promise.resolve();
  @State private turnTimes: Map<string, number> = new Map();
  @State private sessionSort: SessionSort = 'time';
  @State private sortError: string = '';
  @State private wideLayout: boolean = false;
  // 多设备/字体放大：窗口尺寸与系统字体缩放统一由 syncViewport() 写入，metrics() 派生布局。
  @State private viewportWidth: number = 0;
  @State private viewportHeight: number = 0;
  @State private fontScale: number = 1;
  @State private showArchived: boolean = false;
  @State private runningStates: RunningState[] = [];
  @State private active: Session | undefined = undefined;
  @State private messages: Message[] = [];
  // 历史工具折叠行的展开状态：按「消息 seq + 工具块序号」记字符串（ArkTS 对 Set 支持有限）。
  @State private toolRowsOpen: string[] = [];
  // 历史 tool/result 事件按 callId 归档（只做展示配对，不进缓存/分页）。
  private toolResults: ToolResults = new ToolResults();
  @State private draft: string = '';
  @State private slashRows: SlashEntry[] = [];
  @State private referenceEdit?: ReferenceEdit = undefined;
  @State private referenceFiles: ReferenceCatalog = { phase: 'loading', rows: [] };
  @State private referenceSessions: ReferenceCatalog = { phase: 'loading', rows: [] };
  @State private slashLoading: boolean = false;
  @State private slashUnavailable: boolean = false;
  @State private slashPanel: boolean = false;
  // 斜杠建议行的按压态（panel2）：纯视觉状态，不参与业务判断。
  @State private slashPressed: string = '';
  @State private slashRuns: SlashRun[] = [];
  @State private sessionZip?: SessionZip = undefined;
  @State private savingZip: boolean = false;
  @State private savingChatFile: string = '';
  @State private draftImages: DraftImage[] = [];
  @State private draftFiles: DraftFile[] = [];
  @State private uploadingChatFiles: boolean = false;
  @State private choosingImages: boolean = false;
  @State private imageTitle: string = '';
  @State private imageError: string = '';
  @State private imagePixel?: image.PixelMap = undefined;
  @State private errorText: string = '';
  @State private syncText: string = '';
  @State private statusConnection?: Connection = undefined;
  @State private statusProfileId: string = '';
  private statusAnchorIndex: number = 0;
  @State private loading: boolean = false;
  @State private sending: boolean = false;
  @State private sendingMode: PromptMode = 'queue';
  @State private sendPreference: SendPreference = 'off';
  @State private showSendPreferences: boolean = false;
  @State private sendPreferenceError: string = '';
  @State private heldSendMode?: PromptMode = undefined;
  private sendHoldConsumed: boolean = false;
  @State private hasOlder: boolean = false;
  @State private sendUncertain: boolean = false;
  @State private receiptId: string = '';
  @State private liveAnswer: string = '';
  @State private liveReasoning: string = '';
  @State private reasoningExpanded: boolean = false;
  // 历史思考行按消息 seq 记录展开状态；切换会话时与译文状态一起清空。
  @State private reasoningRowsOpen: string[] = [];
  // 译文异步更新时只递增本页版本号：思考行就地重绘，LazyForEach 行键不变，
  // 因此已展开的 Scroll 位置和用户选择的原文/译文视图都不会被重置。
  @State private reasoningTranslationVersion: number = 0;
  @State private showCreate: boolean = false;
  @State private folderParent: string = '';
  @State private folderName: string = '';
  @State private folderCreated: string = '';
  @State private folderUnconfirmed: boolean = false;
  @State private createBusy: boolean = false;
  @State private createUnknown: boolean = false;
  @State private createReceiptId: string = '';
  @State private workspaces: Workspace[] = [];
  @State private presets: AgentPreset[] = [];
  @State private selectedWorkspace: string = '';
  @State private selectedPreset: string = '';
  @State private chatPrefs: ChatOptions = chatOptions();
  @State private chatPreferencesOpen: boolean = false;
  @State private permissionSession: string = '';
  @State private permissionMode: string = '';
  @State private reviewRows: ReviewRow[] = [];
  @State private reviewTab: string = 'all';
  @State private summaryConfirm: string = '';
  @State private summaryRevision: number = 0;
  @State private taskAnchorSeq: number = -1;
  @State private taskAnchorLabel: string = '';
  @State private testingNotice: boolean = false;
  @State private testNoticeStatus: string = '';
  private taskAnchorRequest: number = -1;
  private readonly summaries: Map<string, string> = new Map();
  private reviewWrites: Promise<void> = Promise.resolve();
  private preferenceWrites: Promise<void> = Promise.resolve();
  @State private showPending: boolean = false;
  @State private pendingRequests: PendingRequest[] = [];
  @State private selectedPending: string = '';
  @State private pendingSession: string = '';
  @State private pendingBusy: boolean = false;
  @State private pendingFeedback: string = '';
  @State private showNotificationSettings: boolean = false;
  @State private notificationAllowed: boolean | undefined = undefined;
  @State private notificationBusy: boolean = false;
  @State private notificationFeedback: string = '';
  @State private messageNotices: boolean = false;
  @State private messageNoticesReady: boolean = false;
  @State private messageNoticesSaving: boolean = false;
  @State private pushReadiness?: PushReadiness = undefined;
  @State private checkingPushReadiness: boolean = false;
  // 后台检查：档位、系统登记状态与最近一次成功时间都按「地址 + 令牌」作用域显示。
  @State private backgroundPollMinutes: number = 0;
  @State private backgroundPollReady: boolean = false;
  @State private backgroundPollBusy: boolean = false;
  @State private backgroundPollRegistered: boolean = false;
  @State private backgroundPollUnsupported: boolean = false;
  @State private backgroundPollLastSuccess: number = 0;
  @State private backgroundPollFeedback: string = '';
  private backgroundPollSeedSignature: string = '';
  @State private offlinePush?: HarmonyPushRegistration = undefined;
  @State private offlinePushBusy: boolean = false;
  @State private offlinePushFeedback: string = '';
  private offlinePushRevision: number = 0;
  private offlinePushRenewAt: number = 0;
  @State private peakReminder: PeakReminderView = { ready: false, enabled: false, phase: '', next: '', status: '' };
  @State private showSessionActions: boolean = false;
  @State private sessionActionBusy: boolean = false;
  @State private sessionActionUncertain: boolean = false;
  @State private sessionActionReceipt: string = '';
  @State private sessionActionFeedback: string = '';
  @State private sessionNotice: string = '';
  // 操作回执：发送与新建会话的操作编号按主机保存；结果不明时只查询，不重发。
  @State private showOperationReceipts: boolean = false;
  @State private operationReceipts: OperationReceipt[] = [];
  @State private operationReceiptFocus: string = '';
  @State private operationReceiptsBack: number = 0;
  private operationReceiptHostId: string = '';
  private operationReceiptWrites: Promise<void> = Promise.resolve();
  private operationReceiptRestoreGeneration: number = 0;
  // 输入卡「+」的附件入口：v8 底部 sheet（遮罩 + 四行），挂在 build() 最外层 Stack 上。
  @State private showComposerSheet: boolean = false;
  @State private planRecords: PlanRecord[] = [];
  @State private showPlanHistory: boolean = false;
  @State private selectedPlanSeq: number = -1;
  @State private showFiles: boolean = false;
  @State private showFileInbox: boolean = false;
  // 0.8 三入口：会话 / 文件 / 更多。showFiles 保留为「文件入口处于前台」的既有判据。
  @State private primaryTab: PrimaryEntry = 'sessions';
  // 会话页左侧抽屉侧栏：sidebarOpen 控制挂载，shift/shade 供 animateTo 驱动滑入与遮罩淡入。
  // sidebarPanelKey 是图标栏当前展开的面板（'' = 只显示图标栏）；appVersion/gatewayVersion 供「版本」面板。
  @State private sidebarOpen: boolean = false;
  @State private sidebarShift: number = -1;
  @State private sidebarShade: number = 0;
  @State private sidebarPanelKey: string = '';
  private sidebarTimer: number = -1;
  @State private appVersion: string = '';
  @State private gatewayVersion: string = '';
  private gatewayVersionRead: boolean = false;
  @State private showModels: boolean = false;
  @State private showModelProviders: boolean = false;
  @State private modelProvidersBack: number = 0;
  @State private showGoals: boolean = false;
  @State private showQueue: boolean = false;
  @State private showSearch: boolean = false;
  @State private showSubagents: boolean = false;
  @State private subagentsBack: number = 0;
  @State private subagentUpdates: string[] = [];
  @State private subagentStops: SubagentStop[] = [];
  private subagentParents: Session[] = [];
  @State private returnToSearch: boolean = false;
  @State private searchMemory: SearchMemory = { draft: '', workspace: '', includeArchived: false };
  @State private searchHitSeq: number = -1;
  @State private searchHistoryStatus: string = '';
  @State private queueBack: number = 0;
  @State private queueFeed: QueueFeed = { epoch: 0, sessions: [] };
  @State private queueRisks: QueueRisk[] = [];
  @State private goalEvents: GoalObservation[] = [];
  @State private goalWrites: GoalWrite[] = [];
  @State private goalMessage: string = '';
  @State private refreshingGoal: boolean = false;
  @State private modelsBack: number = 0;
  @State private filesPath: string = '';
  @State private deliveredFile?: HostFileLink = undefined;
  @State private deliveryCards: Map<number, DeliveryNotice> = new Map();
  @State private filesBack: number = 0;
  private deliveryAnchorIndex: number = 0;
  private readonly deliveryLog: Map<number, DeliveryNotice> = new Map();
  private readonly deliveryDirectories: Map<number, DeliveryDirectory> = new Map();
  @State private planEvents: PlanObservation[] = [];
  @State private planChanges: PlanChange[] = [];
  @State private planError: string = '';
  private nextPlanChange: number = 0;

  private store?: ConnectionStore;
  private appearanceStore?: AppearanceStore;
  @StorageProp(NETWORK_MODE_KEY) @Watch('onNetworkModeChanged') private networkMode: string = NETWORK_MODE_DEFAULT;
  private networkPolicyStore?: NetworkPolicyStore;
  private feedGateway?: Gateway;
  private lanDiscovery?: LanDiscovery;
  private lanPairingAttempt?: LanPairing;
  private notices?: RemoteNotices;
  private readonly pushReadinessCheck: PushReadinessCheck = new PushReadinessCheck();
  private pendingNoticeSnapshot?: PendingNoticeCheckpoint;
  private pendingNoticeBaseline: boolean = false;
  private pendingNoticeWrites: Promise<void> = Promise.resolve();
  private peakReminders?: PeakReminders;
  private noticeTarget?: PendingNoticeTarget;
  private taskNoticeTarget?: TaskNoticeTarget;
  private readonly taskReminders: TaskReminders = new TaskReminders();
  private readonly hostEventResume: HostEventResume = new HostEventResume();
  private taskCheckpoint?: TaskCheckpointStore;
  private taskPublications: Promise<void> = Promise.resolve();
  private restoringTaskCheckpoint: boolean = false;
  private needsTaskBaseline: boolean = false;
  private pendingReady: boolean = false;
  private activeHostId: string = '';
  private readonly checkingRoutes: Set<Gateway> = new Set();
  private readonly hostFilters: Map<string, string> = new Map();
  private readonly catalogOffsets: Map<string, number> = new Map();
  private readonly catalogScroller: Scroller = new Scroller();
  private switchRevision: number = 0;
  private hostWrites: Promise<void> = Promise.resolve();
  @State private choosingComputer: boolean = false;
  @State private upgradeTarget: string = '';
  @State private separateAccepted: boolean = false;
  @State private showOverview: boolean = false;
  private routeStates: RouteState[] = [];
  private readonly relayOrigins = new Set<string>();
  private gateway?: Gateway;
  private connectionGeneration: number = 0;
  private pairingRevision: number = 0;
  private historyGeneration: number = 0;
  private searchOpenGeneration: number = 0;
  private searchHistorySnippet: string = '';
  private readHistoryAfterSearch: boolean = false;
  private listGeneration: number = 0;
  private handoffGeneration: number = 0;
  private handoffIdentity: Promise<string> = Promise.resolve('');
  private handoffClientId: string = '';
  private handoffDismissed: string = '';
  private handoffUnsupported: boolean = false;
  private handoffWrites: Promise<void> = Promise.resolve();
  private handoffDismissWrites: Promise<void> = Promise.resolve();
  private registryGeneration: number = 0;
  private archiveRevision: number = 0;
  private pinRevision: number = 0;
  private sortSave: Promise<void> = Promise.resolve();
  private sortChanged: boolean = false;
  private sendPreferenceChanged: boolean = false;
  private sendPreferenceSave: Promise<void> = Promise.resolve();
  private sendTouch?: SendTouch;
  private cancelledSendTouch: boolean = false;
  private continuationSave: Promise<void> = Promise.resolve();
  private readonly composerInput: TextAreaController = new TextAreaController();
  private previousKeyboardMode?: KeyboardAvoidMode;
  private voice?: VoiceDictation;
  private voiceTarget?: VoiceTarget;
  @State private showVoice: boolean = false;
  @State private voiceView: VoiceView = { phase: 'idle', text: '', message: '' };
  private referenceSelection?: ReferenceSelection;
  private suppressedReference?: ReferenceEdit;
  private referenceGeneration: number = 0;
  private referenceTimer: number = -1;
  private referenceCaretTimer: number = -1;
  private readonly failures: Map<number, TurnFailure> = new Map();
  private eventGeneration: number = 0;
  private feeds: EventFeed[] = [];
  @State private muxMode: EventMode = 'connecting';
  @State private hostMode: EventMode = 'connecting';
  private refreshingEvents: boolean = false;
  private needsHistory: boolean = false;
  private needsSessions: boolean = false;
  private needsRegistry: boolean = false;
  private previewRevision: number = 0;
  private createGeneration: number = 0;
  @State private visible: boolean = true;
  private oldestSeq: number | undefined = undefined;
  private readonly scroller: Scroller = new Scroller();
  private sessionDrafts: Map<string, SessionDraft> = new Map();
  private readonly savedDrafts: Map<string, Map<string, SessionDraft>> = new Map();
  private readonly turnBranches: TurnBranches = new TurnBranches();
  private conversationGeneration: number = 0;
  private forkSave: Promise<void> = Promise.resolve();
  private imageGeneration: number = 0;
  private imagePickerGeneration: number = 0;
  private slashCatalogGeneration: number = 0;
  private slashCatalogLoaded: boolean = false;
  private zipGeneration: number = 0;
  private zipDownloader?: SessionExport;
  private chatFileDownloader?: FileDownload;
  private chatUploadGateway?: Gateway;
  private zipBackground?: BackgroundFileTransfer;
  @State private zipBackgroundSupport: FileTransferSupport = 'idle';
  private imageReader?: Gateway;
  private readonly preview: AssistantPreview = new AssistantPreview();
  private readonly planLog: PlanHistory = new PlanHistory();
  private reasoningTranslation?: ReasoningTranslation;
  private historyCache?: HistoryCacheStore;
  private cacheFirstPaint: boolean = false;
  private cacheClearArmed: boolean = false;
  private cacheClearTimer: number = -1;

  aboutToAppear(): void {
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    // 平板/横屏的断点必须在窗口布局完成后注册；这里先读一次字体缩放，真正的尺寸由
    // build() 的 onAreaChange/onSizeChange 写入。
    this.syncViewport();
    diagnosticJournal.open(context.cacheDir);
    void clearSessionZipCache(context.cacheDir);
    void clearHostTransferCache(context.cacheDir);
    this.chatSource.bind((row: HistoryRowRef): ChatRow => this.materializeChatRow(row));
    this.chatRowSync.bind((): void => this.flushChatRows());
    this.store = new ConnectionStore(context);
    void restoreLanguage(context);
    this.appearanceStore = new AppearanceStore(context);
    this.networkPolicyStore = new NetworkPolicyStore(context);
    this.historyCache = new HistoryCacheStore(context);
    this.reasoningTranslation = new ReasoningTranslation(
      (): Promise<ReasoningTranslationSnapshot> => this.loadReasoningTranslationLimits(),
      (request: ReasoningTranslateRequest): Promise<string> => this.translateReasoning(request),
      (): string => this.uiLanguage,
      (): void => { this.reasoningTranslationVersion++; });
    this.lanDiscovery = new LanDiscovery(view => this.applyLanDiscovery(view));
    this.voice = new VoiceDictation(context, view => {
      if (this.showVoice) this.voiceView = view;
    });
    this.handoffIdentity = this.store.handoffClientId().catch(() => '');
    this.notices = new RemoteNotices(context);
    this.notices.setEnabled(false);
    this.peakReminders = new PeakReminders(new PeakReminderDevice(context), view => this.peakReminder = view);
    this.taskCheckpoint = new TaskCheckpointStore(context);
    void this.restoreAppearance();
    void this.restoreNetworkMode();
    void this.restoreSessionSort();
    void this.restoreSendPreference();
    void this.refreshBackgroundPolling();
    this.readAppVersion();
    this.receivePairing();
    this.receivePendingNotice();
    this.receiveTaskNotice();
    void this.restore();
  }

  aboutToDisappear(): void {
    this.cancelChecks();
    this.chatRowSync.cancel();
    this.reasoningTranslation?.reset();
    this.closeVoice();
    this.pairingRevision++;
    this.joinChoice?.(false);
    this.personalAttempt?.cancel();
    this.personalAttempt = undefined;
    this.stopLanSearch();
    this.clearLanReview();
    this.peakReminders?.release();
    this.connectionGeneration++;
    this.handoffGeneration++;
    this.stopFeeds();
    this.checkpointTasks();
    this.gateway?.close();
    this.closeImage();
    this.cancelChatFile();
    this.chatUploadGateway?.close();
    this.clearSessionZip();
    this.historyCache?.flush();
    this.imagePickerGeneration++;
    this.closeReferences();
    if (this.sidebarTimer !== -1) {
      clearTimeout(this.sidebarTimer);
      this.sidebarTimer = -1;
    }
  }

  onPageShow(): void {
    if (this.languageChoice === 'system') updateLanguage('system');
    this.visible = true;
    // 回到前台时重新读系统字体缩放（运行中改字号不一定触发窗口尺寸变化）。
    this.syncViewport();
    this.peakReminders?.setForeground(true);
    const backgroundContext = this.backgroundContext();
    if (backgroundContext) markBackgroundVisibility(backgroundContext, true);
    void this.refreshBackgroundPolling();
    if (this.showNotificationSettings && !this.notificationBusy) void this.refreshNotificationPermission();
    if (this.gateway && this.connected) {
      if (this.visible && (this.showNotificationSettings || this.offlinePush?.expiresAt)) void this.refreshOfflinePush(true);
      if (this.showSchedule) this.scheduleRefresh++;
      this.resumeFeeds();
      void this.refreshSessions();
      if (this.activeHostId) void this.restoreOperationReceipts(this.gateway, this.activeHostId);
      if (!this.active) void this.refreshHandoff();
      if (this.active) void this.refreshHistory(false);
      this.openTaskNotice();
    }
  }

  onPageHide(): void {
    this.hostToolsView = undefined;
    this.windowOpen = false;
    if (this.connected) this.cancelChecks();
    diagnosticJournal.flush();
    if (this.visible && !this.choosingImages && !this.imageTitle && !this.showFiles) this.publishActiveHandoff();
    this.visible = false;
    if (this.personalAttempt) this.cancelPairing();
    const backgroundContext = this.backgroundContext();
    if (backgroundContext) markBackgroundVisibility(backgroundContext, false);
    this.seedBackgroundScope();
    this.stopLanSearch();
    this.clearLanReview();
    this.closeVoice();
    // 切后台/离开页面时收回令牌明文，回来仍从遮盖态开始。
    this.revealedField = '';
    this.peakReminders?.setForeground(false);
    this.heldSendMode = undefined;
    this.closeReferences();
    this.conversationGeneration++;
    if (this.pendingNoticeBaseline) void this.recordPendingNoticeCheckpoint(true);
    this.suspendFeeds();
    this.checkpointTasks();
  }

  onBackPress(): boolean {
    if (this.windowOpen && this.canFloat()) {
      this.windowOpen = false;
      return true;
    }
    if (this.chatPreferencesOpen || this.permissionSession) {
      this.chatPreferencesOpen = false;
      this.permissionSession = '';
      return true;
    }
    if (this.hostToolsView && !this.pairing && !this.relayReview) {
      this.toolsBack++;
      return true;
    }
    if (this.showCloudRelay && !this.pairing && !this.relayReview) {
      this.closeCloudRelay();
      return true;
    }
    if (this.showDeviceHub && !this.pairing && !this.relayReview) {
      this.closeDeviceHub();
      return true;
    }
    if (this.showCacheCleanup) {
      this.closeCacheCleanup();
      return true;
    }
    if (this.showAbout) {
      this.closeAbout();
      return true;
    }
    if (this.showVoice) {
      this.closeVoice();
      return true;
    }
    if (this.imageTitle) {
      this.closeImage(true);
      return true;
    }
    if (this.sidebarOpen) {
      // 侧栏盖在主页之上：返回键先收右侧面板，只剩图标栏时再关抽屉（对齐 Web 的面板收起语义）。
      if (this.sidebarPanelKey !== '') this.collapseSidebarPanel();
      else this.closeSidebar();
      return true;
    }
    if (this.relayReview) {
      this.cancelRelayPairing();
      return true;
    }
    if (this.pairing) {
      this.cancelPairing();
      return true;
    }
    if (this.lanVisible || this.lanHost) {
      this.stopLanSearch();
      return true;
    }
    if (this.statusConnection) {
      this.closeConnectionStatus();
      return true;
    }
    if (this.showSearch) {
      this.closeSearch();
      return true;
    }
    if (this.showWorkspaceManager) {
      this.workspaceBack++;
      return true;
    }
    if (this.showSchedule) {
      this.scheduleBack++;
      return true;
    }
    if (this.showUsage) {
      this.usageBack++;
      return true;
    }
    if (this.showInsights) {
      this.insightsBack++;
      return true;
    }
    if (this.showPlugins) {
      this.pluginsBack++;
      return true;
    }
    if (this.showCommunity) {
      this.communityBack++;
      return true;
    }
    if (this.showOperationReceipts) {
      this.operationReceiptsBack++;
      return true;
    }
    if (this.reviewTurn !== undefined) {
      this.reviewBack++;
      return true;
    }
    if (this.forkChoice) {
      this.closeForkChoice();
      return true;
    }
    if (this.showSubagents) {
      this.subagentsBack++;
      return true;
    }
    if (this.showFiles) {
      if (this.showFileInbox) {
        this.showFileInbox = false;
        return true;
      }
      // 文件入口：先交给主机文件页逐级返回，已在根目录时它会回调 closeFiles 回到会话。
      if (this.gateway) this.filesBack++;
      else this.selectPrimaryTab('sessions');
      return true;
    }
    if (this.showModels) {
      this.modelsBack++;
      return true;
    }
    if (this.showModelProviders) {
      this.modelProvidersBack++;
      return true;
    }
    if (this.showGoals) {
      this.closeGoals();
      return true;
    }
    if (this.showQueue) {
      this.queueBack++;
      return true;
    }
    if (this.showCreate) {
      this.closeCreate();
      return true;
    }
    if (this.showNotificationSettings) {
      if (!this.notificationBusy) this.showNotificationSettings = false;
      return true;
    }
    if (this.showPending) {
      this.closePending();
      return true;
    }
    if (this.showPlanHistory) {
      this.closePlanHistory();
      return true;
    }
    if (this.showSessionActions) {
      if (!this.sessionActionBusy && !this.sessionActionUncertain) this.closeSessionActions();
      return true;
    }
    if (this.referenceEdit) {
      this.closeReferences(true);
      return true;
    }
    if (this.primaryTab !== 'sessions') {
      // 更多/文件入口先回到会话，再按既有规则处理会话内返回。
      this.selectPrimaryTab('sessions');
      return true;
    }
    if (!this.active) return false;
    this.backFromConversation();
    return true;
  }

  private async restore(): Promise<void> {
    const generation = this.connectionGeneration;
    try {
      await this.restoreMessageNotices();
      const saved = await this.store?.load();
      if (!saved || generation !== this.connectionGeneration) return;
      const context = this.backgroundContext();
      if (context) await migrateInboxIdentity(context, saved.profiles).catch(() => {});
      if (generation !== this.connectionGeneration) return;
      this.profiles = saved.profiles;
      this.computerAliases = savedComputerAliases(saved.profiles, saved.computerAliases);
      this.routeStates = saved.routeStates ?? [];
      saved.relayOrigins?.forEach(origin => this.relayOrigins.add(origin));
      saved.profiles.filter(profile => profile.relayPairing !== undefined)
        .forEach(profile => profile.addresses.forEach(address => this.relayOrigins.add(connectionOrigin(address))));
      this.activeHostId = saved.activeId;
      const host = saved.profiles.find(profile => profile.id === saved.activeId);
      if (host && !this.pairing) {
        if (host.token) await this.connectHost(host);
        else {
          this.peakReminders?.selectHost('');
          this.requestSavedCredential(host);
        }
      }
      else if (!host) this.peakReminders?.selectHost('');
    } catch {
      if (generation === this.connectionGeneration) this.errorText = '无法读取已保存的主机，请重新连接。';
    } finally {
      this.readingHosts = false;
    }
  }

  private async restoreSessionSort(): Promise<void> {
    try {
      const sort = await this.store?.loadSessionSort();
      if (sort && !this.sortChanged) this.sessionSort = sort;
    } catch {
      // The list can still use the default order when preferences are unavailable.
    }
  }

  private selectSessionSort(sort: SessionSort): void {
    if (sort === this.sessionSort) return;
    this.sortChanged = true;
    this.sessionSort = sort;
    this.sortError = '';
    this.sortSave = this.sortSave.then(async () => {
      try {
        await this.store?.saveSessionSort(sort);
      } catch {
        if (this.sessionSort === sort) this.sortError = '设备未能记住此次排序。';
      }
    });
  }

  private async restoreSendPreference(): Promise<void> {
    try {
      const value = await this.store?.loadSendPreference();
      if (value && !this.sendPreferenceChanged) this.sendPreference = value;
    } catch {
      // Sending is available with the default preference.
    }
  }

  private selectSendPreference(value: SendPreference): void {
    if (value === this.sendPreference) return;
    this.sendPreferenceChanged = true;
    this.sendPreference = value;
    this.heldSendMode = undefined;
    this.sendPreferenceError = '';
    this.sendPreferenceSave = this.sendPreferenceSave.then(async () => {
      try {
        await this.store?.saveSendPreference(value);
      } catch {
        if (this.sendPreference === value) this.sendPreferenceError = '设备未能记住此次发送设置。';
      }
    });
  }

  private profileFor(pairing: Pairing, replaceAddresses: boolean): HostProfile {
    const exact = this.profiles.find(profile => profile.token === pairing.token &&
      (!profile.computerId || !pairing.computerId || profile.computerId === pairing.computerId) &&
      (profile.relayPairing === undefined) === (pairing.relayPairing === undefined) &&
      ((!!pairing.computerId && pairing.computerId === profile.computerId) ||
        profile.addresses.some(address => pairing.addresses.includes(address))));
    const missing = pairing.relayPairing === undefined && this.credentialHostId ?
      this.profiles.find(profile => profile.id === this.credentialHostId && !profile.token &&
        profile.relayPairing === undefined && profile.addresses.some(address => pairing.addresses.includes(address))) : undefined;
    const saved = exact ?? missing;
    if (!saved) return newHost(pairing);
    return { id: saved.id, token: pairing.token, addresses: replaceAddresses ? pairing.addresses : saved.addresses,
      relayPairing: replaceAddresses ? pairing.relayPairing : saved.relayPairing, lastAddress: saved.lastAddress,
      computerId: pairing.computerId ?? saved.computerId, computerName: pairing.computerName || saved.computerName,
      localName: pairing.localName || saved.localName, excluded: pairing.excluded ?? saved.excluded,
      note: saved.note, group: saved.group, opened: saved.opened,
      fixedAddress: saved.fixedAddress, importedFrom: replaceAddresses ? undefined : saved.importedFrom };
  }

  private requestSavedCredential(host: HostProfile): void {
    if (host.relayPairing !== undefined) {
      this.errorText = '请重新导入此主机的加密中转配对文件。';
      return;
    }
    this.credentialHostId = host.id;
    this.address = host.lastAddress ?? host.addresses[0] ?? '';
    this.token = '';
    // 换成另一台主机的令牌目标：上一台的明文状态不能带过来。
    this.revealedField = '';
    this.errorText = '请填写此主机的访问令牌。';
  }

  private savedHostGroups(): SavedHostGroup[] {
    const groups = new Map<string, SavedHostGroup>();
    for (const host of this.profiles) {
      if (computerId(host.computerId) && host.token && host.addresses.length) continue;
      const group = host.group || '默认';
      const known = groups.get(group);
      if (known) known.hosts.push(host);
      else groups.set(group, { name: group, hosts: [host] });
    }
    return Array.from(groups.values());
  }

  private computerList(): Computer[] {
    return computers(this.profiles, this.activeHostId, this.computerAliases);
  }

  private async renameComputer(source: Gateway, item: Computer, value: string): Promise<Computer[]> {
    const current = this.computerList().find(pc => pc.id === item.id);
    const name = computerName(value);
    if (!this.store || !this.connected || this.connecting || !this.showDeviceHub || this.gateway !== source ||
      !current || current.selected.id !== item.selected.id || !sameGrant(current.selected, item.selected) ||
      (value.trim() && !name) || Array.from(name).length > 26) throw new Error('INVALID_COMPUTER_NAME');
    const before = this.computerAliases;
    const aliases = before.filter(row => row.id !== item.id);
    if (name) aliases.push({ id: item.id, name: name });
    this.computerAliases = aliases;
    const pending = this.computerAliases;
    try {
      await this.saveHosts();
    } catch {
      if (this.computerAliases === pending) this.computerAliases = before;
      throw new Error('SAVE_COMPUTER_NAME');
    }
    return this.computerList();
  }

  private computerNames(): Map<string, string> {
    const names = new Map<string, string>();
    for (const pc of this.computerList()) names.set(pc.id, pc.name);
    return names;
  }

  private openCloudRelay(): void {
    if (!this.connected || !this.gateway || this.connecting || this.sending || this.sendUncertain || this.pendingBusy) return;
    this.cancelChecks();
    this.closeSidebar();
    this.showCloudRelay = true;
  }

  private closeCloudRelay(): void {
    this.showCloudRelay = false;
    if (this.showDeviceHub) return;
    this.openPendingNotice();
    this.openTaskNotice();
  }

  private async saveCloudRelay(source: Gateway, grant: SavedRelay): Promise<boolean> {
    if (!this.showCloudRelay || this.gateway !== source || !this.store || this.connecting ||
      !this.relayPinMatches(grant.origin, grant.pin)) return false;
    const active = this.profiles.find(item => item.id === this.activeHostId);
    if (!active || active.relayPairing || active.token !== source.connection.token ||
      active.computerId !== source.connection.computerId) return false;
    // Separate transport and origin. Never add a public URL to the plaintext LAN candidate list.
    const old = this.profiles.find(item => item.relayPairing && item.addresses.includes(grant.origin) &&
      item.token === active.token && item.computerId === active.computerId);
    const candidate = newHost({ addresses: [grant.origin], relayPairing: grant.file, token: active.token,
      computerId: active.computerId, computerName: active.computerName });
    candidate.id = old?.id ?? candidate.id;
    candidate.lastAddress = grant.origin;
    candidate.group = active.group;
    candidate.note = old?.note ?? active.note;
    const profiles = old ? this.profiles.map(item => item.id === old.id ? candidate : item) : [...this.profiles, candidate];
    const origins = new Set<string>(Array.from(this.relayOrigins));
    origins.add(grant.origin);
    await this.hostWrites;
    if (!this.showCloudRelay || this.gateway !== source || this.connecting) return false;
    await this.store.save({ profiles: profiles, activeId: active.id, relayOrigins: Array.from(origins),
      routeStates: this.routeStates, computerAliases: this.computerAliases });
    if (this.gateway !== source) return false;
    this.relayOrigins.add(grant.origin);
    this.profiles = profiles;
    return true;
  }

  private openDeviceHub(overview: boolean = false): void {
    this.showOverview = overview;
    this.leavingCatalog();
    if (!this.connected || this.connecting || this.sending || this.sendUncertain || this.pendingBusy) return;
    this.closeSidebar();
    this.showDeviceHub = true;
  }

  private closeDeviceHub(): void {
    this.cancelChecks();
    this.showDeviceHub = false;
    this.openPendingNotice();
    this.openTaskNotice();
  }

  private cancelChecks(): void {
    this.switchRevision++;
    for (const reader of this.checkingRoutes) reader.close();
    this.checkingRoutes.clear();
  }

  private switchHint(message: string): void {
    this.errorText = message;
    if (this.connected && this.visible) this.getUIContext().getPromptAction().showToast({ message: message });
  }

  private async openComputer(profileId: string, sessionId: string): Promise<void> {
    if (!this.connected || this.connecting || this.sending || this.sendUncertain || this.pendingBusy) return;
    const profile = this.profiles.find(item => item.id === profileId);
    if (!profile || !profile.token || !computerId(profile.computerId)) return;
    const source = this.gateway;
    const revision = ++this.switchRevision;
    if (profile.id !== this.activeHostId) {
      const generation = this.connectionGeneration + 1;
      await this.connectHost(profile);
      const active = this.profiles.find(item => item.id === this.activeHostId);
      if (!this.connected || !active || !sameGrant(active, profile) || this.connectionGeneration !== generation ||
        this.gateway?.connection.token !== profile.token || !this.visible || this.pairing || this.relayReview) return;
    } else if (sessionId) {
      const ready = await this.refreshSessions(false);
      if (source !== this.gateway || revision !== this.switchRevision || !this.visible || this.pairing || this.relayReview) return;
      if (!ready) {
        this.switchHint('无法确认会话，请刷新后重试。');
        return;
      }
    }
    if (this.sending || this.sendUncertain || this.pendingBusy) return;
    this.showDeviceHub = false;
    this.closeSidebar();
    this.primaryTab = 'sessions';
    if (!sessionId) {
      this.backToSessions();
      return;
    }
    const target = this.sessions.find(session => session.sessionId === sessionId &&
      session.origin !== 'subagent' && !session.parentSessionId);
    if (target) this.openSession(target);
    else this.switchHint('该会话已不在当前电脑上，请重新选择。');
  }

  private async connect(): Promise<void> {
    if (this.connecting || this.readingHosts) return;
    this.stopLanSearch();
    this.errorText = '';
    try {
      const connection = createConnection(this.address, this.token);
      const host = this.profileFor({ addresses: [connection.address], token: connection.token }, false);
      await this.connectHost(host, connection.address);
    } catch (error) {
      this.errorText = error instanceof Error && error.message.startsWith('请') ? error.message : '网关地址格式有误。';
    }
  }

  private async connectHost(host: HostProfile, preferred: string = host.lastAddress ?? ''): Promise<void> {
    if (this.connecting) return;
    const previousHostId = this.activeHostId;
    this.stopLanSearch();
    if (!host.token) {
      this.requestSavedCredential(host);
      return;
    }
    // Commit a switch only after both identity and session access are verified.
    let generation = this.connectionGeneration;
    const prior = this.gateway;
    const wasConnected = this.connected;
    const revision = this.switchRevision;
    const pairing = this.pairingRevision;
    const valid = (): boolean => generation === this.connectionGeneration && prior === this.gateway &&
      revision === this.switchRevision && pairing === this.pairingRevision;
    this.connecting = true;
    const selectedProfile = host;
    const choices = matchingProfiles(host, this.profiles);
    let prepared: Gateway | undefined;
    let committed = false;
    try {
      let gateway: Gateway | undefined;
      let sessions: Session[] = [];
      let lastError: GatewayError | undefined;
      for (const choice of choices) {
        host = choice;
        const preference = choice.id === selectedProfile.id ? preferred : choice.lastAddress;
        let remaining = routeOrder(choice, preference).filter(address =>
          !!choice.relayPairing || !this.relayOrigins.has(connectionOrigin(address)));
        if (!remaining.length && !lastError) {
          lastError = new GatewayError('此地址需要加密中转。请选择已配对的主机，或重新导入配对文件。', true);
        }
        while (remaining.length && valid()) {
          const selected = probeBatch(remaining, !!host.computerId && !host.relayPairing);
          const batch = selected.map((address: string): Candidate => {
            const reader = new Gateway({ address: address, token: host.token, relayPairing: host.relayPairing,
              computerId: host.computerId, excluded: host.excluded }, this.currentPolicy());
            this.checkingRoutes.add(reader);
            return { address: address, gateway: reader };
          });
          let winner: Candidate | undefined;
          try {
            winner = await fastest(batch, async (candidate: Gateway): Promise<void> => {
              await diagnosticTask('connect.health', () => candidate.check());
            });
            const candidate = winner.gateway;
            prepared = candidate;
            if (!valid()) return;
            sessions = await diagnosticTask('connect.sessions', () => candidate.sessions());
            gateway = candidate;
            break;
          } catch (error) {
            prepared?.close();
            prepared = undefined;
            if (!valid()) return;
            if (winner && (!host.computerId || !(error instanceof GatewayError) || error.rejected)) throw error as Error;
            lastError = error instanceof GatewayError ? error : undefined;
            const failed = winner?.address;
            remaining = remaining.filter(route => failed ? route !== failed : !selected.includes(route));
          } finally {
            for (const row of batch) this.checkingRoutes.delete(row.gateway);
          }
        }
        if (gateway) break;
      }
      if (!valid()) return;
      if (!gateway) throw lastError ?? new GatewayError('无法连接主机，请检查网关地址。');
      if (wasConnected && (this.sending || this.sendUncertain || this.pendingBusy || !this.visible)) return;
      if (previousHostId) this.hostFilters.set(previousHostId, this.workspaceFilter);
      this.resetConnection();
      generation = this.connectionGeneration;
      committed = true;
      this.gateway = gateway;
      this.workspaceFilter = this.hostFilters.get(host.id) ?? '';
      this.peakReminders?.selectHost(host.id);
      const book = host.relayPairing ? undefined : gateway.addressBook;
      const addressList = book ? Array.from(new Set([gateway.connection.address, ...host.addresses,
        ...book.addresses.filter(item => !this.relayOrigins.has(connectionOrigin(item)))])).slice(0, 64) : host.addresses;
      const saved: HostProfile = { id: host.id, addresses: addressList, token: host.token,
        computerId: host.computerId, computerName: host.computerName || book?.localName.replace(/\.local$/, ''),
        excluded: host.excluded, localName: book?.localName || host.localName,
        lastAddress: gateway.connection.address, relayPairing: host.relayPairing, note: host.note, group: host.group,
        importedFrom: host.importedFrom, opened: host.opened, fixedAddress: host.fixedAddress };
      if (saved.relayPairing !== undefined) this.relayOrigins.add(connectionOrigin(gateway.connection.address));
      const existing = this.profiles.some(profile => profile.id === saved.id);
      this.profiles = existing ? this.profiles.map(profile => profile.id === saved.id ? saved : profile) :
        [...this.profiles, saved];
      this.activeHostId = saved.id;
      const previous = this.profiles.find(row => row.id === previousHostId);
      const draftHost = previous && sameGrant(previous, saved) ? previous.id : saved.id;
      const alternate = this.profiles.find(row => sameGrant(row, saved) && this.savedDrafts.has(row.id));
      const draftKey = this.savedDrafts.has(draftHost) ? draftHost : alternate?.id ?? saved.id;
      this.sessionDrafts = this.savedDrafts.get(draftKey) ?? new Map<string, SessionDraft>();
      this.savedDrafts.delete(draftKey);
      this.credentialHostId = '';
      this.historyCache?.attach(gateway.connection, saved.id);
      try {
        await this.saveHosts();
      } catch {
        if (generation === this.connectionGeneration) this.errorText = '已连接。设备未能保存此主机。';
      }
      if (generation !== this.connectionGeneration) return;
      this.address = gateway.connection.address;
      this.token = '';
      this.sessions = sessions;
      const savedTask = await this.taskCheckpoint?.load(scopeFor(saved), saved.id);
      await Promise.all([this.forkSave, this.continuationSave, this.pendingNoticeWrites]);
      if (generation !== this.connectionGeneration) return;
      const continuationLoad = this.store?.loadContinuationReceipts(saved.id).catch(() => undefined);
      const pendingLoad = this.store?.loadPendingNoticeCheckpoint(saved.id).catch(() => undefined);
      await Promise.all([this.reviewWrites, this.preferenceWrites, this.operationReceiptWrites]);
      if (generation !== this.connectionGeneration) return;
      const reviewLoad = this.store?.loadReviews(saved.id).catch(() => []);
      const preferenceLoad = this.store?.loadChatOptions(saved.id).catch(() => chatOptions());
      const operationLoad = this.store?.loadOperationReceipts(saved.id).catch(() => []);
      const forkReceipts = await this.store?.loadForkReceipts(saved.id).catch(() => []);
      const continuations = await continuationLoad;
      const pendingSnapshot = await pendingLoad;
      const operationRows = await operationLoad;
      const reviewRows = await reviewLoad;
      const chatPrefs = await preferenceLoad;
      if (generation !== this.connectionGeneration) return;
      this.reviewRows = reviewRows ?? [];
      this.chatPrefs = chatPrefs ?? chatOptions();
      gateway.onWriteStart = async (id: string, method: string, sid: string, payload: Object): Promise<void> => {
        if (generation !== this.connectionGeneration || !this.profiles.some(item => item.id === saved.id)) {
          throw new GatewayError('主机已切换。', true);
        }
        await this.recordOperationStart(saved.id, sid, method, operationIntent(method, sid, JSON.stringify(payload)), id);
      };
      gateway.onWriteFinish = (id: string, outcome: OperationOutcome): void => {
        if (generation === this.connectionGeneration && this.profiles.some(item => item.id === saved.id)) {
          this.settleOperationReceipt(saved.id, id, outcome);
        }
      };
      this.pendingNoticeSnapshot = pendingSnapshot;
      this.forkRuns = (forkReceipts ?? []).map((receipt): ForkRun => ({ sourceId: receipt.sourceId,
        atSeq: receipt.atSeq, receiptId: receipt.receiptId, phase: 'unknown' }));
      this.continuationRuns = (continuations ?? []).map((row): ContinuationRun => ({ sessionId: row.sessionId,
        ending: row.ending, receiptId: row.receiptId, phase: row.accepted ? 'accepted' : 'unknown' }));
      this.continuationReady = continuations !== undefined;
      // 恢复只查未确认记录，不重发；记录按主机分桶，切换主机不会串用。
      this.operationReceiptHostId = saved.id;
      this.operationReceipts = operationRows ?? [];
      void this.restoreOperationReceipts(gateway, saved.id);
      await this.loadScheduleCheckpoint(gateway, saved.id);
      if (generation !== this.connectionGeneration) return;
      if (savedTask && this.taskReminders.restore(savedTask.runs)) {
        this.hostEventResume.checkpoint(savedTask.position);
        this.restoringTaskCheckpoint = true;
      } else {
        if (savedTask) this.taskCheckpoint?.forget(scopeFor(saved), saved.id);
        sessions.forEach(session => this.taskReminders.seed(session.sessionId, session.running === true));
      }
      this.connected = true;
      this.notices?.setPendingPushIdentity(gateway.securePushTransport ? gateway.connection.token : '');
      void this.refreshOfflinePush(true);
      this.peakReminders?.selectHost(saved.id, gateway);
      // A different host must not inherit the previous host's background notices;
      // the poller re-registers against the new credentials right away.
      if (previousHostId && previousHostId !== saved.id) void cancelBackgroundNotices();
      void this.refreshBackgroundPolling();
      this.openTaskNotice();
      const registry = this.refreshWorkspaceRegistry();
      void this.initializeHandoff(gateway, saved.id, registry);
      if (this.visible) this.startFeeds(gateway);
    } catch (error) {
      if (generation !== this.connectionGeneration) return;
      if (!committed && wasConnected) {
        if (valid()) this.switchHint('目标电脑暂时不可用，已保留原连接。');
        return;
      }
      this.errorText = error instanceof GatewayError ? error.message : '连接失败，请重新尝试。';
      if (error instanceof GatewayError && (error.status === 401 || error.status === 403)) {
        this.peakReminders?.rejectHost();
      }
      this.gateway?.close();
      this.gateway = undefined;
    } finally {
      if (!committed) prepared?.close();
      if (generation === this.connectionGeneration) this.connecting = false;
    }
  }

  private resetConnection(): void {
    this.hostToolsView = undefined;
    this.windowOpen = false;
    this.cancelChecks();
    this.closeVoice();
    this.reasoningTranslation?.reset();
    this.reasoningRowsOpen = [];
    this.reasoningTranslationVersion++;
    this.pairingRevision++;
    this.connectionGeneration++;
    this.stopFeeds();
    this.gateway?.close();
    this.gateway = undefined;
    this.gatewayVersion = '';
    this.gatewayVersionRead = false;
    this.connected = false;
    this.historyCache?.detach();
    this.statusConnection = undefined;
    this.statusProfileId = '';
    this.handoffGeneration++;
    this.handoffClientId = '';
    this.handoffDismissed = '';
    this.handoffUnsupported = false;
    this.handoffWrites = Promise.resolve();
    this.handoff = undefined;
    this.handoffOpening = false;
    this.handoffNotice = '';
    this.showFileInbox = false;
    this.showFiles = false;
    this.primaryTab = 'sessions';
    this.filesPath = '';
    this.deliveredFile = undefined;
    this.planEvents = [];
    this.planChanges = [];
    this.goalEvents = [];
    this.goalWrites = [];
    this.showSearch = false;
    this.searchOpenGeneration++;
    this.searchMemory = { draft: '', workspace: '', includeArchived: false };
    this.queueFeed = { epoch: 0, sessions: [] };
    this.queueRisks = [];
    this.subagentUpdates = [];
    this.subagentStops = [];
    this.slashRuns = [];
    this.clearSessionZip();
    this.planError = '';
    this.sessions = [];
    this.confirmedBranches = [];
    this.forkRuns = [];
    this.continuationRuns = [];
    this.continuationReady = false;
    this.summaries.clear();
    this.summaryConfirm = '';
    this.reviewRows = [];
    this.chatPrefs = chatOptions();
    this.testNoticeStatus = '';
    this.operationReceiptRestoreGeneration++;
    this.operationReceiptHostId = '';
    this.operationReceipts = [];
    this.operationReceiptFocus = '';
    this.showCloudRelay = false;
    this.showDeviceHub = false;
    this.choosingComputer = false;
    this.showOperationReceipts = false;
    this.operationReceiptsBack = 0;
    this.archivedIds = [];
    this.archivesKnown = false;
    this.pinnedIds = undefined;
    this.catalogWorkspaces = [];
    this.showWorkspaceManager = false;
    this.workspaceBusy = false;
    this.workspaceFeedback = '';
    this.workspacePending = undefined;
    this.showSchedule = false;
    this.showUsage = false;
    this.showInsights = false;
    this.insightsSessionId = '';
    this.insightsProjection = undefined;
    this.showPlugins = false;
    this.showModelProviders = false;
    this.showCommunity = false;
    this.showAbout = false;
    this.pluginHostId = '';
    this.scheduleCheckpointReady = false;
    this.scheduleReference = undefined;
    this.turnTimes = new Map();
    this.showArchived = false;
    this.runningStates = [];
    this.errorText = '';
    this.syncText = '';
    this.pendingRequests = [];
    this.pendingNoticeSnapshot = undefined;
    this.selectedPending = '';
    this.pendingSession = '';
    this.showPending = false;
    this.pendingFeedback = '';
    this.pendingBusy = false;
    this.showNotificationSettings = false;
    this.offlinePushRevision++;
    this.offlinePush = undefined;
    this.offlinePushBusy = false;
    this.offlinePushFeedback = '';
    this.offlinePushRenewAt = 0;
    this.notices?.setPendingPushIdentity('');
    this.notices?.clear();
    this.taskReminders.clear();
    this.hostEventResume.checkpoint();
    this.taskPublications = Promise.resolve();
    this.restoringTaskCheckpoint = false;
    this.needsTaskBaseline = false;
    this.createGeneration++;
    this.showCreate = false;
    this.createBusy = false;
    this.createUnknown = false;
    this.createReceiptId = '';
    this.backToSessions();
    // Keep unsent drafts in memory by local authorization, including across a failed switch.
    if (this.activeHostId && this.sessionDrafts.size) this.savedDrafts.set(this.activeHostId, this.sessionDrafts);
    this.sessionDrafts = new Map<string, SessionDraft>();
    this.removeHostId = '';
    // 重连/断开都会让连接页重新出现：收回密码框的显示状态，回到默认隐藏。
    this.revealedField = '';
  }

  private saveHosts(): Promise<void> {
    const profiles = this.profiles;
    const active = this.activeHostId;
    const origins = Array.from(this.relayOrigins);
    const routeStates = this.routeStates;
    const aliases = this.computerAliases;
    const save = this.hostWrites.then(async (): Promise<void> => {
      await this.store?.save({ profiles: profiles, activeId: active, relayOrigins: origins, routeStates: routeStates,
        computerAliases: aliases });
    });
    this.hostWrites = save.catch(() => {});
    return save;
  }

  private acceptRoutes(source: Gateway, reply: AccessReply, view: DeviceAccess): Computer[] {
    if (!this.connected || source !== this.gateway || !this.showDeviceHub || !this.visible || this.connecting) return this.computerList();
    const checked = reviewRoutes(this.routeStates, reply, view);
    const next = importRoutes(this.profiles, this.activeHostId, checked.reply, view, this.relayOrigins, () => util.generateRandomUUID());
    if (next !== this.profiles || checked.states !== this.routeStates) {
      this.routeStates = checked.states;
      const removed = this.profiles.filter(old => !next.some(item => item.id === old.id));
      this.profiles = next;
      if (removed.length) this.computerAliases = savedComputerAliases(next, this.computerAliases);
      void this.saveHosts().then(async (): Promise<void> => {
        for (const old of removed) {
          if (!this.profiles.some(item => item.id === old.id)) await this.forgetProfileData(old);
        }
      }).catch(() => this.switchHint('没有保存设备列表，请刷新后重试。'));
    }
    return this.computerList();
  }

  private pinAddress(host: HostProfile, address: string): void {
    if (this.connecting || this.connected || (address && !host.addresses.includes(address))) return;
    host.fixedAddress = address || undefined;
    this.profiles = this.profiles.slice();
    void this.saveHosts().catch(() => this.switchHint('未能保存选路设置。'));
  }

  private noteVisit(id: string): void {
    const host = this.profiles.find(entry => entry.id === this.activeHostId);
    if (!host?.computerId || !id) return;
    const visits = (host.opened ?? []).filter(item => item.id !== id).slice(0, 19);
    visits.unshift({ id: id, at: Date.now() });
    host.opened = visits;
    void this.saveHosts().catch(() => {});
  }

  private leavingCatalog(): void {
    if (this.activeHostId && !this.active) {
      try {
        const point = this.catalogScroller.currentOffset();
        if (point) this.catalogOffsets.set(this.activeHostId, point.yOffset);
      } catch {} // The catalogue may already be unmounted on a wide layout.
    }
  }

  private restoreCatalog(): void {
    const offset = this.catalogOffsets.get(this.activeHostId);
    if (offset && offset > 0) this.catalogScroller.scrollTo({ xOffset: 0, yOffset: offset, animation: false });
  }

  private hadPersonalDevice(): boolean {
    return this.profiles.some(profile => !!personalDevice(profile.token));
  }

  private showSeparateWarning(): boolean {
    return !!this.pairing?.personal && !this.linkComputer && this.hadPersonalDevice() &&
      !this.profiles.some(host => host.computerId === this.pairing?.computerId && !!personalDevice(host.token));
  }

  private startUpgrade(target: string): void {
    this.upgradeTarget = target;
    if (this.connected && this.gateway) {
      this.showDeviceHub = true;
      void this.scanPairing(this.gateway, true);
    } else {
      void this.scanPairing(undefined, true);
    }
  }

  private async selectedTree(manager: Gateway, target: string): Promise<string> {
    let account = '';
    let known = false;
    const view = await accessRequest(manager, { action: 'sync' }, undefined, (reply: AccessReply) => {
      account = reply.account ?? '';
      known = reply.hosts?.some(host => host.id === target) ?? false;
    });
    if (!view.manager || !computerId(account)) throw new Error('OWNER_REQUIRED');
    if (known) throw new Error('ALREADY_LINKED');
    return account;
  }

  private async disconnect(): Promise<void> {
    this.resetConnection();
    this.peakReminders?.selectHost('');
    this.address = '';
    this.token = '';
    this.credentialHostId = '';
    this.activeHostId = '';
    this.noticeTarget = undefined;
    this.taskNoticeTarget = undefined;
    // No active host means the system job can no longer use a credential:
    // stop it and drop background notices, keeping the saved tier for next time.
    this.backgroundPollSeedSignature = '';
    void this.refreshBackgroundPolling();
    this.connecting = true;
    try {
      await this.saveHosts();
    } catch {
      this.errorText = '无法保存断开状态。';
    } finally {
      this.connecting = false;
    }
  }

  private openConnectionStatus(host?: HostProfile): void {
    if (this.connecting || this.statusConnection) return;
    if (!host) {
      if (!this.connected || !this.gateway) return;
      this.statusAnchorIndex = this.chatFirstVisible;
      this.statusConnection = this.gateway.connection;
      this.statusProfileId = '';
      return;
    }
    const address = host.lastAddress && host.addresses.includes(host.lastAddress) ? host.lastAddress : host.addresses[0];
    if (!address) return;
    if (host.relayPairing === undefined && this.relayOrigins.has(connectionOrigin(address))) {
      this.errorText = '此地址需要加密中转。请选择已配对的主机，或重新导入配对文件。';
      return;
    }
    this.stopLanSearch();
    this.statusProfileId = host.id;
    this.statusConnection = { address: address, token: host.token, relayPairing: host.relayPairing,
      computerId: host.computerId, excluded: host.excluded };
  }

  private probeTypedConnection(): void {
    if (this.connecting || this.statusConnection || this.connected) return;
    try {
      const connection: Connection = this.token.trim() ? createConnection(this.address, this.token) :
        { address: normalizeConnectionAddress(this.address), token: '' };
      if (this.relayOrigins.has(connectionOrigin(connection.address))) {
        this.errorText = '此地址需要加密中转。请选择已配对的主机，或重新导入配对文件。';
        return;
      }
      this.stopLanSearch();
      this.statusProfileId = '';
      this.statusConnection = connection;
    } catch (error) {
      this.errorText = error instanceof Error ? error.message : '请检查网关地址和访问令牌。';
    }
  }

  private closeConnectionStatus(): void {
    const session = this.active;
    this.statusConnection = undefined;
    this.statusProfileId = '';
    this.openPendingNotice();
    this.openTaskNotice();
    if (session && this.active === session && !this.showPending) this.restoreChatPosition(session, this.statusAnchorIndex);
  }

  private reconnectFromStatus(): void {
    if (this.connected || this.connecting || !this.statusConnection) return;
    if (!this.statusProfileId) {
      void this.connect();
      return;
    }
    const host = this.profiles.find(profile => profile.id === this.statusProfileId);
    if (host) void this.connectHost(host, this.statusConnection.address);
  }

  private async resyncFromStatus(): Promise<boolean> {
    const gateway = this.gateway;
    if (!gateway || !this.connected || !this.visible || !this.statusConnection || this.statusProfileId) return false;
    this.startFeeds(gateway);
    const refresh = this.refreshSessions();
    if (this.active) void this.refreshHistory(false);
    else void this.refreshHandoff();
    return await refresh && this.gateway === gateway;
  }

  private async revokeSavedHostPush(host: HostProfile): Promise<boolean> {
    if (!host.token || this.profiles.some(other => sameGrant(other, host) || other.token === host.token &&
      other.relayPairing === host.relayPairing && other.addresses.some(address => host.addresses.includes(address)))) return true;
    const secureAddresses = host.addresses.filter(address => address.startsWith('https://') &&
      (host.relayPairing !== undefined || !this.relayOrigins.has(connectionOrigin(address))));
    const preferred = host.lastAddress;
    const address = preferred && secureAddresses.includes(preferred) ? preferred : secureAddresses[0];
    if (!address) return true;

    const gateway = new Gateway({ address: address, token: host.token, relayPairing: host.relayPairing,
      computerId: host.computerId, excluded: host.excluded });
    const unregister = async (): Promise<boolean> => {
      await gateway.check();
      const registration = await gateway.harmonyPush();
      if (!registration.configured || registration.expiresAt === 0) return true;
      const removed = await gateway.harmonyPush(http.RequestMethod.DELETE);
      return removed.expiresAt === 0;
    };
    let timer = -1;
    const deadline = new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), 3500); });
    try {
      return await Promise.race([unregister(), deadline]);
    } finally {
      clearTimeout(timer);
      gateway.close();
    }
  }

  private async forgetProfileData(host: HostProfile): Promise<void> {
    const id = host.id;
    const alternate = this.profiles.find(row => sameGrant(row, host));
    const drafts = this.savedDrafts?.get(id);
    if (alternate && drafts && !this.savedDrafts.has(alternate.id)) this.savedDrafts.set(alternate.id, drafts);
    this.savedDrafts?.delete(id);
    this.hostFilters.delete(id);
    this.catalogOffsets.delete(id);
    this.historyCache?.forgetHost(id);
    await this.forkSave.then(async () => {
      await this.store?.saveForkReceipts(id, []).catch(() => {});
    });
    await this.continuationSave;
    await this.store?.saveContinuationReceipts(id, []).catch(() => {});
    // 移除主机时清掉它名下的操作回执；正在查看的列表回到会话入口。
    await this.operationReceiptWrites;
    await this.store?.saveOperationReceipts(id, []).catch(() => {});
    await Promise.all([this.reviewWrites, this.preferenceWrites]);
    await this.store?.saveReviews(id, []).catch(() => {});
    await this.store?.saveChatOptions(id).catch(() => {});
    if (this.operationReceiptHostId === id) {
      this.operationReceiptRestoreGeneration++;
      this.operationReceiptHostId = '';
      this.operationReceipts = [];
      this.showOperationReceipts = false;
    }
    await this.store?.savePluginTicket(id).catch(() => {});
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
    if (context) {
      const scope = scopeFor(host);
      if (scope && !this.profiles.some(row => scopeFor(row) === scope)) {
        this.taskCheckpoint?.forget(scope, id);
        forgetBackgroundScope(context, scope);
        await forgetInboxIdentity(context, scope).catch(() => {});
      }
      new CommunityJournal(context.filesDir, id).clear();
      const imageHostKey = hostCacheKey(id);
      if (imageHostKey) void clearHostImageCache(context.cacheDir, imageHostKey);
    }
    await this.pendingNoticeWrites;
    await this.store?.savePendingNoticeCheckpoint(id).catch(() => {});
    await this.peakReminders?.forget(id).catch(() => {});
    await this.scheduleCheckpointSave;
    await this.store?.saveScheduleReference(id).catch(() => {});
    await this.handoffDismissWrites;
    await this.store?.saveHandoffDismissal(id).catch(() => {});
  }

  private async removeHost(id: string): Promise<void> {
    const host = this.profiles.find(profile => profile.id === id);
    if (this.connecting || !host) return;
    this.connecting = true;
    const profiles = this.profiles.filter(profile => profile.id !== id);
    const activeId = id === this.activeHostId ? '' : this.activeHostId;
    try {
      await this.hostWrites;
      const aliases = this.computerAliases?.filter(row => profiles.some(item => item.computerId === row.id)) ?? [];
      await this.store?.save({ profiles: profiles, activeId: activeId, relayOrigins: Array.from(this.relayOrigins),
        routeStates: this.routeStates, computerAliases: aliases });
      this.computerAliases = aliases;
      this.profiles = profiles;
      this.activeHostId = activeId;
      this.cacheFirstPaint = false;
      if (!activeId) this.historyCache?.detach();
      if (id === this.credentialHostId) {
        this.credentialHostId = '';
        this.address = '';
        this.token = '';
        this.revealedField = '';
      }
      const revoke = this.revokeSavedHostPush(host).catch(() => false);
      await this.forgetProfileData(host);
      this.removeHostId = '';
      this.errorText = await revoke ? '' : '主机已从本机移除，但未确认撤销离线推送。可在主机管理页撤销此设备密钥。';
    } catch {
      this.errorText = '无法移除主机，请重试。';
    } finally {
      this.connecting = false;
    }
  }

  /**
   * Manual clear entry for the local conversation cache. Two taps: the first arms
   * the button, the second clears. Only cached messages are removed; hosts, tokens,
   * preferences and announcement receipts are untouched.
   */
  private clearHistoryCache(): void {
    if (!this.cacheClearArmed) {
      this.cacheClearArmed = true;
      if (this.cacheClearTimer !== -1) clearTimeout(this.cacheClearTimer);
      this.cacheClearTimer = setTimeout(() => {
        this.cacheClearTimer = -1;
        this.cacheClearArmed = false;
      }, 4000);
      return;
    }
    if (this.cacheClearTimer !== -1) {
      clearTimeout(this.cacheClearTimer);
      this.cacheClearTimer = -1;
    }
    this.cacheClearArmed = false;
    let message: string;
    try {
      const cleared = this.historyCache?.clear();
      message = cacheClearText(cleared?.entries ?? 0, cleared?.bytes ?? 0);
    } catch {
      message = '历史缓存未全部清理，请稍后重试。';
    }
    this.getUIContext().getPromptAction().showToast({ message: message });
  }

  private receivePairing(): void {
    const link = this.pairingLink;
    if (!link) return;
    this.pairingLink = '';
    this.reviewPairing(link);
  }

  private receivePendingNotice(): void {
    const value = this.pendingNotice;
    if (!value) return;
    this.pendingNotice = '';
    const target = parsePendingNotice(value);
    if (!target) return;
    this.noticeTarget = target;
    this.openPendingNotice();
  }

  private openPendingNotice(): void {
    if (this.hostToolsView) return;
    const target = this.noticeTarget;
    if (!target) return;
    if (target.expiresAt <= Date.now() || (this.connected && this.activeHostId !== target.hostId)) {
      this.noticeTarget = undefined;
      return;
    }
    if (!this.connected || this.statusConnection || !this.visible || !this.pendingReady || this.pendingBusy ||
      this.showGoals || this.showQueue || this.forkChoice ||
      this.showSearch || this.showSubagents || this.showWorkspaceManager || this.showSchedule || this.showUsage ||
      this.showInsights || this.showPlugins || this.showCommunity || this.showCloudRelay || this.showDeviceHub || this.showOperationReceipts || this.showAbout ||
      this.reviewTurn !== undefined ||
      this.imageTitle || this.choosingImages || this.savingChatFile) return;
    this.noticeTarget = undefined;
    this.closeVoice();
    const request = requestForPendingNotice(target, this.activeHostId, this.pendingRequests);
    this.openPending(target.sessionId);
    this.selectedPending = request?.key ?? '';
    if (!request) this.pendingFeedback = '该通知对应的请求已处理或取消。';
  }

  private receiveTaskNotice(): void {
    const value = this.taskNotice;
    if (!value) return;
    this.taskNotice = '';
    const target = parseTaskNotice(value);
    if (!target) return;
    this.taskNoticeTarget = target;
    this.openTaskNotice();
  }

  private openTaskNotice(): void {
    if (this.hostToolsView) return;
    const target = this.taskNoticeTarget;
    if (!target) return;
    if (target.expiresAt <= Date.now() || (this.connected && this.activeHostId !== target.hostId)) {
      this.taskNoticeTarget = undefined;
      return;
    }
    if (!this.connected || this.statusConnection || !this.visible || this.pairing || this.relayReview || this.showFiles || this.showModels ||
      this.showModelProviders ||
      this.showGoals || this.showQueue || this.showSearch || this.showSubagents || this.showWorkspaceManager || this.showSchedule ||
      this.showUsage || this.showInsights || this.showPlugins || this.showCommunity || this.showCloudRelay || this.showDeviceHub || this.showOperationReceipts ||
      this.showAbout ||
      this.reviewTurn !== undefined ||
      this.forkChoice || this.notificationBusy ||
      this.imageTitle || this.choosingImages || this.savingChatFile || this.sending || this.sendUncertain || this.createBusy ||
      this.pendingBusy || this.sessionActionBusy ||
      this.sessionActionUncertain) return;
    const session = this.sessions.find(item => item.sessionId === target.sessionId);
    if (!session) return;
    this.taskNoticeTarget = undefined;
    this.closeVoice();
    if (this.showCreate) this.closeCreate();
    this.showPending = false;
    this.showNotificationSettings = false;
    this.showPlanHistory = false;
    this.closeSessionActions();
    const same = this.active?.sessionId === session.sessionId;
    this.chatPreferencesOpen = false;
    this.permissionSession = '';
    this.openSession(session);
    if (target.eventSeq) {
      this.taskAnchorRequest = target.eventSeq;
      this.taskAnchorSeq = -1;
      this.taskAnchorLabel = '';
      this.searchHistoryStatus = '正在查找通知对应的结果…';
      if (same) void this.refreshHistory(false);
    }
  }

  private async sendTestNotice(kind: string): Promise<void> {
    if (this.testingNotice || !this.notices || !this.messageNotices || !this.showNotificationSettings) return;
    this.testingNotice = true;
    try {
      this.testNoticeStatus = await this.notices.testNotification(kind) ? '已向系统提交通知，请在通知中心确认。' :
        '通知未能发出，请查看系统通知权限。';
    } catch {
      this.testNoticeStatus = '系统未确认测试通知。';
    } finally {
      this.testingNotice = false;
    }
  }

  private postTaskNotice(result?: TaskResult): void {
    if (!result || !this.activeHostId || !this.notices) return;
    const publication = this.notices.postTask(this.activeHostId, result);
    this.taskPublications = Promise.all([this.taskPublications, publication]).then(() => {}).catch(() => {});
  }

  private checkpointTasks(): void {
    const position = this.hostEventResume.position;
    if (!this.connected || !this.activeHostId || !position || this.restoringTaskCheckpoint || this.needsTaskBaseline) return;
    this.taskCheckpoint?.checkpoint({ hostId: this.backgroundPollScope(), position: position, runs: this.taskReminders.snapshot() },
      this.taskPublications);
  }

  private openNotificationSettings(): void {
    this.showNotificationSettings = true;
    this.notificationFeedback = '';
    void this.refreshNotificationPermission();
    void this.refreshOfflinePush();
  }

  private async refreshOfflinePush(renew: boolean = false): Promise<void> {
    const gateway = this.gateway;
    if (!gateway || !this.connected || !gateway.securePushTransport || this.offlinePushBusy) return;
    const revision = ++this.offlinePushRevision;
    const current = (): boolean => gateway === this.gateway && revision === this.offlinePushRevision;
    try {
      const state = await gateway.harmonyPush();
      if (!current()) return;
      this.offlinePush = state;
      this.offlinePushFeedback = '';
      if (!renew || !state.configured || !state.expiresAt || Date.now() < this.offlinePushRenewAt) return;
      const allowed = await this.notices?.permission();
      if (!current() || allowed === undefined) return;
      const token = allowed ? (await readPushDevice()).token : undefined;
      if (!current() || (allowed && !token)) return;

      this.offlinePushBusy = true;
      try {
        const updated = allowed ? await gateway.harmonyPush(http.RequestMethod.PUT, token, state.expiresAt) :
          await gateway.harmonyPush(http.RequestMethod.DELETE);
        if (current()) {
          this.offlinePush = updated;
          this.offlinePushRenewAt = Date.now() + 60 * 60 * 1000;
        }
      } finally {
        if (current()) this.offlinePushBusy = false;
      }
    } catch (_error) {
      if (current() && !this.offlinePush) this.offlinePushFeedback = '暂时无法读取主机离线推送状态。';
    }
  }

  private async changeOfflinePush(): Promise<void> {
    const gateway = this.gateway;
    if (!gateway || !this.offlinePush?.configured || this.offlinePushBusy) return;
    this.offlinePushBusy = true;
    this.offlinePushFeedback = '';
    const revision = ++this.offlinePushRevision;
    const current = (): boolean => gateway === this.gateway && revision === this.offlinePushRevision;
    try {
      const disabling = this.offlinePush.expiresAt > Date.now();
      let token: string | undefined;
      if (!disabling) {
        const allowed = await this.notices?.permission();
        if (!current()) return;
        if (allowed !== true) {
          this.offlinePushFeedback = '请先允许系统通知。';
          return;
        }
        const device = await readPushDevice();
        if (!current()) return;
        if (!device.token) {
          this.offlinePushFeedback = pushReadinessText(device.state);
          return;
        }
        token = device.token;
      }
      const state = await gateway.harmonyPush(disabling ? http.RequestMethod.DELETE : http.RequestMethod.PUT, token);
      if (!current()) return;
      this.offlinePush = state;
      this.offlinePushRenewAt = Date.now() + 60 * 60 * 1000;
    } catch (_error) {
      if (current()) {
        this.offlinePushFeedback = '主机未确认更新推送设置，请刷新后核对。';
        this.offlinePush = undefined;
      }
    } finally {
      if (current()) this.offlinePushBusy = false;
    }
  }

  private async restoreMessageNotices(): Promise<void> {
    const notices = this.notices;
    try {
      this.messageNotices = await this.store?.loadMessageNotices() === true;
      if (this.notices === notices) notices?.setEnabled(this.messageNotices);
    } catch {
      this.messageNotices = false;
    } finally {
      this.messageNoticesReady = true;
    }
  }

  private async changeMessageNotices(): Promise<void> {
    const store = this.store;
    if (!store || !this.messageNoticesReady || this.messageNoticesSaving) return;
    const enabled = !this.messageNotices;
    this.messageNoticesSaving = true;
    this.notificationFeedback = '';
    try {
      await store.saveMessageNotices(enabled);
      this.messageNotices = enabled;
      this.notices?.setEnabled(enabled);
      // Turning the reminder toggle off also drops a background notice that is
      // already in the notification centre; the poller keeps updating its record.
      if (!enabled) void cancelBackgroundNotices();
    } catch {
      this.notificationFeedback = '设备未能保存通知设置。';
    } finally {
      this.messageNoticesSaving = false;
    }
  }

  private async refreshNotificationPermission(): Promise<void> {
    try {
      this.notificationAllowed = await this.notices?.permission();
    } catch {
      this.notificationAllowed = undefined;
    }
  }

  private async checkPushReadiness(): Promise<void> {
    if (this.checkingPushReadiness || this.notificationAllowed !== true) return;
    this.checkingPushReadiness = true;
    try {
      this.pushReadiness = await this.pushReadinessCheck.check();
    } finally {
      this.checkingPushReadiness = false;
    }
  }

  private async changeNotificationPermission(settings: boolean): Promise<void> {
    if (!this.notices || this.notificationBusy) return;
    this.notificationBusy = true;
    this.notificationFeedback = '';
    try {
      await this.notices.openPermission(settings);
    } catch {
      this.notificationFeedback = settings ?
        '暂时无法打开通知设置。' : '可在系统通知设置中允许发送通知。';
    } finally {
      await this.refreshNotificationPermission();
      this.peakReminders?.refresh();
      this.notificationBusy = false;
      this.openTaskNotice();
    }
  }

  /* 后台检查（WorkScheduler）：档位只允许 0/20/30/60；系统登记失败只提示、不抛错。 */

  private backgroundContext(): common.Context | undefined {
    try {
      return this.getUIContext().getHostContext() as common.Context | undefined;
    } catch {
      return undefined;
    }
  }

  private backgroundPollHost(): HostProfile | undefined {
    if (!this.activeHostId) return undefined;
    return this.profiles.find((profile: HostProfile): boolean => profile.id === this.activeHostId &&
      !!profile.token && profile.addresses.length > 0);
  }

  private backgroundPollScope(): string {
    const host = this.backgroundPollHost();
    return host ? scopeFor(host) : '';
  }

  private async refreshBackgroundPolling(): Promise<void> {
    const context = this.backgroundContext();
    if (!context) return;
    try {
      const status = await applyBackgroundPolling(context);
      if (!this.backgroundPollBusy) {
        this.backgroundPollMinutes = status.minutes;
        this.backgroundPollRegistered = status.registered;
        this.backgroundPollUnsupported = status.unsupported;
        this.backgroundPollLastSuccess = status.lastSuccess;
        this.backgroundPollFeedback = status.feedback;
      }
    } catch {
      this.backgroundPollFeedback = '无法读取后台检查设置。';
    } finally {
      this.backgroundPollReady = true;
    }
  }

  private async selectBackgroundPoll(minutes: number): Promise<void> {
    const context = this.backgroundContext();
    if (!context || !this.backgroundPollReady || this.backgroundPollBusy) return;
    if (minutes === this.backgroundPollMinutes) return;
    this.backgroundPollBusy = true;
    this.backgroundPollFeedback = '';
    try {
      const status = await configureBackgroundPolling(context, minutes);
      this.backgroundPollMinutes = status.minutes;
      this.backgroundPollRegistered = status.registered;
      this.backgroundPollUnsupported = status.unsupported;
      this.backgroundPollLastSuccess = status.lastSuccess;
      this.backgroundPollFeedback = status.feedback;
      if (minutes > 0) this.seedBackgroundScope();
    } catch {
      this.backgroundPollFeedback = '设备未能保存后台检查设置。';
    } finally {
      this.backgroundPollBusy = false;
    }
  }

  /**
   * Publishes the currently outstanding requests to the background scope so the
   * foreground and the background poller share one dedupe set. Writes only when
   * the identity set changed.
   */
  private seedBackgroundScope(): void {
    const context = this.backgroundContext();
    const scope = this.backgroundPollScope();
    if (!context || !scope || this.backgroundPollMinutes <= 0) return;
    const identities = this.pendingRequests.map((item: PendingRequest): string => pendingNoticeIdentity(item)).sort();
    const signature = scope + '|' + identities.join(',');
    if (signature === this.backgroundPollSeedSignature) return;
    this.backgroundPollSeedSignature = signature;
    try {
      seedBackgroundPending(context, scope, this.pendingRequests);
    } catch {
      this.backgroundPollSeedSignature = '';
    }
  }

  private backgroundPollOptionId(minutes: number): string {
    return minutes === 0 ? 'background_poll_off' : 'background_poll_' + minutes;
  }

  private backgroundPollOptionLabel(minutes: number): string {
    return minutes === 0 ? '关闭' : minutes + ' 分钟';
  }

  private backgroundPollChecked(): string {
    return backgroundCheckLabel(this.backgroundPollLastSuccess, Date.now());
  }

  private applyLanDiscovery(view: LanDiscoveryView): void {
    this.lanView = view;
  }

  private startLanSearch(): void {
    if (!this.visible || !this.canImportPairing()) return;
    this.stopLanSearch();
    this.errorText = '';
    this.lanVisible = true;
    this.lanDiscovery?.start();
  }

  private stopLanSearch(): void {
    const attempt = this.lanPairingAttempt;
    this.lanPairingAttempt = undefined;
    attempt?.cancel();
    this.lanPairingBusy = false;
    this.lanCode = '';
    this.lanHost = undefined;
    this.lanPairingError = '';
    this.lanVisible = false;
    this.lanDiscovery?.stop();
  }

  private pickLanHost(id: string): void {
    if (!this.visible || !this.lanVisible || !this.canImportPairing()) return;
    const host = this.lanView.hosts.find(candidate => candidate.id === id);
    if (!host) return;
    this.stopLanSearch();
    this.errorText = '';
    this.lanHost = host;
  }

  private fillLanAddress(): void {
    const host = this.lanHost;
    if (!host || this.lanPairingBusy) return;
    // 填局域网主机等于换连接目标，先收回手动令牌的明文。
    this.revealedField = '';
    if (this.address !== host.server) this.token = '';
    this.address = host.server;
    this.stopLanSearch();
  }

  private async pairLanHost(): Promise<void> {
    const host = this.lanHost;
    const code = this.lanCode;
    if (!host || !code.trim() || !this.visible || !this.canImportPairing() || this.lanPairingAttempt) return;
    const attempt = new LanPairing();
    this.lanPairingAttempt = attempt;
    this.lanPairingBusy = true;
    this.lanPairingError = '';
    this.lanCode = '';
    try {
      const pairing = await diagnosticTask('pair.verify', () => attempt.pair(host, code));
      if (this.lanPairingAttempt !== attempt || !this.visible || !this.canImportPairing()) return;
      this.stopLanSearch();
      this.errorText = '';
      this.pairingInput = '';
      this.showPairingInput = false;
      this.lanReviewHost = host;
      this.pairing = pairing;
    } catch (error) {
      if (this.lanPairingAttempt === attempt) {
        this.lanPairingError = error instanceof LanPairingError ? error.message : '局域网配对失败，请检查网络后重试。';
      }
    } finally {
      if (this.lanPairingAttempt === attempt) {
        this.lanPairingAttempt = undefined;
        this.lanPairingBusy = false;
      }
    }
  }

  private clearLanReview(): void {
    if (!this.lanReviewHost) return;
    this.lanReviewHost = undefined;
    this.pairing = undefined;
  }

  private lanStatus(): string {
    if (this.lanView.error === 'WIFI_REQUIRED') return '请先连接 Wi-Fi。';
    if (this.lanView.error === 'NETWORK_PERMISSION_REQUIRED') return '请检查系统网络访问权限。';
    if (this.lanView.error !== '') return '搜索失败，请检查网络后重试；也可以直接填写下方网关地址。';
    if (this.lanView.phase === 'searching') {
      return this.lanView.hosts.length ? '已找到电脑，正在继续搜索…' : '正在搜索同一 Wi-Fi 下开放配对的电脑…';
    }
    if (this.lanView.phase === 'done') {
      return this.lanView.hosts.length ? '搜索结束，请选择电脑。' :
        '没有找到电脑。请在电脑端开启局域网配对，确认连接同一 Wi-Fi；也可继续手动填写下方地址。';
    }
    return '';
  }

  private lanLatency(host: LanDiscoveryHost): string {
    return host.latencyMs === undefined ? '最近响应' : '延迟 ' + String(host.latencyMs) + ' ms';
  }

  private reviewPairing(link: string, manager?: Gateway): void {
    this.hostToolsView = undefined;
    this.windowOpen = false;
    if (!manager && /^dshremote:\/\/pair\?secure=/i.test(link.trim())) {
      if (!this.connecting && !this.sending && !this.sendUncertain) void this.reviewTunnel(link.trim());
      return;
    }
    const step = new DiagnosticStep('pair.parse');
    try {
      const pairing = parsePairingLink(link);
      this.separateAccepted = false;
      if (this.upgradeTarget && (!pairing.personal ||
        (this.upgradeTarget !== '*' && this.upgradeTarget !== pairing.computerId))) {
        this.switchHint('配对码与选择的电脑不符，请扫描该电脑的个人配对码。');
        return;
      }
      if (manager && (!pairing.personal || manager !== this.gateway || manager.connection.computerId === pairing.computerId)) {
        throw new Error('HOST_CHANGED');
      }
      step.finish();
      this.joinChoice?.(false);
      this.joinSource = manager;
      this.linkComputer = !!manager;
      this.joinName = '';
      this.personalAttempt?.cancel();
      this.personalAttempt = undefined;
      this.personalProgress = '';
      this.lanReviewHost = undefined;
      this.pairing = pairing;
      this.stopLanSearch();
      this.pairingRevision++;
      this.closeVoice();
      this.showCommunity = false;
      this.showAbout = false;
      this.cancelRelayPairing();
      this.pairingInput = '';
      this.showPairingInput = false;
      this.errorText = '';
    } catch {
      step.fail(undefined, 'protocol');
      this.errorText = '配对链接无效，请从主机管理页重新获取。';
    }
  }

  private canImportPairing(): boolean {
    return !this.connecting && !this.readingHosts && !this.scanning && !this.selectingRelay &&
      !this.connected && !this.pairing && !this.relayReview;
  }

  private async scanPairing(manager?: Gateway, upgrading: boolean = false): Promise<void> {
    if (!upgrading) this.upgradeTarget = '';
    if (manager) {
      if (!this.showDeviceHub || manager !== this.gateway || this.scanning || this.connecting || this.pairing) return;
      this.showDeviceHub = false;
    } else if (!this.canImportPairing()) return;
    const context = this.getUIContext().getHostContext();
    if (!context) return;
    const revision = this.pairingRevision;
    this.scanning = true;
    const scan = new DiagnosticStep('pair.scan');
    this.stopLanSearch();
    this.errorText = '';
    try {
      const result = await scanBarcode.startScanForResult(context, {
        scanTypes: [scanCore.ScanType.QR_CODE], enableAlbum: true, enableMultiMode: false
      });
      scan.finish();
      if (revision === this.pairingRevision) this.reviewPairing(result.originalValue, upgrading ? undefined : manager);
    } catch (error) {
      scan.fail({ code: (error as BusinessError | undefined)?.code });
      if (revision === this.pairingRevision && (error as BusinessError | undefined)?.code !== 1000500002) {
        this.errorText = '无法打开或读取二维码，请使用配对链接。';
        this.showPairingInput = true;
      }
    } finally {
      this.scanning = false;
      this.upgradeTarget = '';
      if (manager && revision === this.pairingRevision && manager === this.gateway && !this.pairing) {
        if (this.errorText) this.primaryTab = 'sessions';
        else this.showDeviceHub = true;
      }
    }
  }

  private async confirmPairing(): Promise<void> {
    const pairing = this.pairing;
    if (!pairing || this.connecting || this.readingHosts || this.personalAttempt) return;
    if (pairing.personal) {
      if (!this.visible || (this.showSeparateWarning() && !this.separateAccepted)) return;
      const attempt = new PersonalPairing();
      this.personalAttempt = attempt;
      this.errorText = '';
      this.personalProgress = '正在核对电脑身份…';
      try {
        const manager = this.linkComputer ? this.joinSource ?? this.gateway : undefined;
        if (this.linkComputer && !manager) throw new Error('HOST_CHANGED');
        const target = pairing.personal.host;
        const valid = (): boolean => this.personalAttempt === attempt && this.visible && this.pairing === pairing &&
          this.gateway === manager;
        const approve = async (request: string): Promise<string> => {
          if (!manager || !valid()) throw new Error('CANCELLED');
          this.joinName = joinComputer(request, target);
          this.personalProgress = '请核对新电脑的名称和权限';
          const allow = await new Promise<boolean>(resolve => {
            const timer = setTimeout(() => resolve(false), 90000);
            this.joinChoice = (yes: boolean) => {
              clearTimeout(timer);
              resolve(yes);
            };
          });
          if (!valid() || !allow) throw new Error('DENIED');
          this.joinChoice = undefined;
          this.joinName = '';
          this.personalProgress = '正在添加电脑…';
          return approveComputer(manager, request, target, valid);
        };
        const account = manager ? await this.selectedTree(manager, target) : undefined;
        if (manager && !valid()) return;
        const grant = await attempt.enroll(pairing, (suffix: string) => {
          if (this.personalAttempt === attempt) this.personalProgress = '请在电脑上确认，核对设备标识 ' + suffix;
        }, manager ? approve : undefined, account);
        if (this.personalAttempt !== attempt || !this.visible || this.pairing !== pairing) return;
        this.joinSource = undefined;
        this.linkComputer = false;
        this.personalAttempt = undefined;
        this.personalProgress = '';
        this.pairing = grant;
        await this.confirmPairing();
      } catch (error) {
        if (this.personalAttempt === attempt) this.errorText = personalError((error as Error).message);
      } finally {
        attempt.cancel();
        if (this.personalAttempt === attempt) {
          this.personalAttempt = undefined;
          this.joinChoice = undefined;
          this.joinName = '';
          this.personalProgress = '';
        }
      }
      return;
    }
    if (this.lanReviewHost) {
      await this.connectHost(this.profileFor(pairing, true), pairing.addresses[0]);
      if (this.pairing === pairing && this.connected) this.clearLanReview();
      return;
    }
    this.pairing = undefined;
    this.token = '';
    this.address = '';
    // 配对连接的是另一台主机，手动表单的明文状态一并收回。
    this.revealedField = '';
    await this.connectHost(this.profileFor(pairing, true), pairing.addresses[0]);
    if (!this.connected && !this.pairing) this.pairing = pairing;
  }

  private cancelPairing(): void {
    if (this.lanReviewHost && this.connecting) return;
    this.joinChoice?.(false);
    this.joinName = '';
    this.joinChoice = undefined;
    if (this.joinSource && this.gateway === this.joinSource) this.showDeviceHub = true;
    this.joinSource = undefined;
    this.linkComputer = false;
    this.personalAttempt?.cancel();
    this.personalAttempt = undefined;
    this.personalProgress = '';
    this.lanReviewHost = undefined;
    this.pairing = undefined;
    this.errorText = '';
  }

  private async chooseRelayPairing(): Promise<void> {
    if (!this.canImportPairing()) return;
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    const revision = this.pairingRevision;
    const options = new picker.DocumentSelectOptions();
    options.maxSelectNumber = 1;
    this.selectingRelay = true;
    this.stopLanSearch();
    this.errorText = '';
    try {
      const files = await new picker.DocumentViewPicker(context).select(options);
      if (!files.length || revision !== this.pairingRevision) return;
      const review = await diagnosticTask('pair.relay', () => readRelayPairingFile(files[0]));
      if (revision === this.pairingRevision) this.relayReview = review;
    } catch {
      if (revision === this.pairingRevision) this.errorText = '无法导入加密中转配对。请核对文件来源和有效期。';
    } finally {
      this.selectingRelay = false;
    }
  }

  private async reviewTunnel(link: string): Promise<void> {
    this.cancelPairing();
    this.cancelRelayPairing();
    this.showDeviceHub = false;
    this.showPairingInput = false;
    this.pairingInput = '';
    this.stopLanSearch();
    const revision = ++this.pairingRevision;
    try {
      const review = await diagnosticTask('pair.relay', () => reviewSecurePairing(link));
      if (revision !== this.pairingRevision || this.connecting) return;
      this.relayReview = review;
    } catch {
      if (revision === this.pairingRevision) this.errorText = '加密入口无效或已过期，请重新扫码。';
    }
  }

  private async confirmRelayPairing(): Promise<void> {
    const review = this.relayReview;
    if (!review || this.connecting || this.readingHosts) return;
    let pairing: Pairing;
    try {
      if (review.expiresAt <= Date.now() || !this.relayPinMatches(review.origin, review.fingerprint)) {
        this.errorText = '配对已过期或证书已变化。请在电脑上核实，再移除旧配对并重新扫码。';
        return;
      }
      const connection = createConnection(review.origin,
        review.tunnel ? 'tunnel-' + review.fingerprint : this.relayToken);
      pairing = { addresses: [review.origin], token: connection.token, relayPairing: review.pairingFile };
    } catch {
      this.errorText = '请输入对应主机的访问令牌。';
      return;
    }
    this.relayOrigins.add(review.origin);
    this.cancelRelayPairing();
    await this.connectHost(this.profileFor(pairing, true));
    if (!this.connected && !this.pairing && !this.relayReview) this.relayReview = review;
  }

  private relayPinMatches(origin: string, pin: string): boolean {
    for (const host of this.profiles) {
      if (!host.relayPairing || !host.addresses.includes(origin)) continue;
      try {
        const saved = JSON.parse(host.relayPairing) as Record<string, string>;
        if (saved.fingerprint !== pin) return false;
      } catch { return false; }
    }
    return true;
  }

  private cancelRelayPairing(): void {
    this.relayReview = undefined;
    this.relayToken = '';
    this.errorText = '';
  }

  private async refreshSessions(withRegistry: boolean = true): Promise<boolean> {
    const gateway = this.gateway;
    if (!gateway) return false;
    const registry = withRegistry ? this.refreshWorkspaceRegistry() : undefined;
    const request = ++this.listGeneration;
    try {
      const sessions = await gateway.sessions();
      if (this.gateway === gateway && request === this.listGeneration) {
        this.sessions = sessions;
        const visibleIds = new Set(sessions.map(session => session.sessionId));
        this.confirmedBranches = this.confirmedBranches.filter(branch => !visibleIds.has(branch.sessionId));
        if (this.needsTaskBaseline) {
          this.needsTaskBaseline = false;
          sessions.forEach(session => this.taskReminders.seed(session.sessionId, session.running === true));
          this.checkpointTasks();
        }
        this.openTaskNotice();
        this.confirmPlanChanges();
        this.confirmGoalWrites();
        if (!this.active && !this.showCreate && !this.showPending) this.errorText = '';
        return true;
      }
    } catch (error) {
      if (!this.active && this.gateway === gateway && request === this.listGeneration) {
        this.errorText = error instanceof GatewayError ? error.message : '无法更新会话。';
      }
    } finally {
      await registry;
    }
    return false;
  }

  private async refreshWorkspaceRegistry(): Promise<Workspace[] | undefined> {
    const gateway = this.gateway;
    if (!gateway) return undefined;
    const generation = ++this.registryGeneration;
    const archiveRevision = this.archiveRevision;
    const pinRevision = this.pinRevision;
    try {
      const registry = await gateway.workspaceRegistry();
      if (this.gateway !== gateway || generation !== this.registryGeneration) return undefined;
      if (registry.items) {
        this.catalogWorkspaces = registry.items;
        const pending = this.workspacePending;
        if (pending?.phase === 'unknown' && workspaceConfirmed(registry.items, pending.change, pending.createdId)) {
          this.workspacePending = undefined;
          this.workspaceFeedback = '已核对主机变更。';
        }
      }
      if (registry.archivedIds && archiveRevision === this.archiveRevision) {
        this.archivedIds = registry.archivedIds;
        this.archivesKnown = true;
      }
      if (pinRevision === this.pinRevision) this.pinnedIds = registry.pinnedIds;
      return registry.items;
    } catch {
      // Keep the last known registry when the host is temporarily unreachable.
      return undefined;
    }
  }

  private async initializeHandoff(gateway: Gateway, hostId: string, registry: Promise<Workspace[] | undefined>): Promise<void> {
    const generation = this.connectionGeneration;
    await this.handoffDismissWrites;
    const clientId = await this.handoffIdentity;
    const dismissed = await this.store?.loadHandoffDismissal(hostId).catch(() => '');
    await registry;
    if (generation !== this.connectionGeneration || this.gateway !== gateway || this.activeHostId !== hostId || !clientId) return;
    this.handoffClientId = clientId;
    this.handoffDismissed = dismissed ?? '';
    await this.refreshHandoff();
  }

  private unsupportedHandoff(error: Object): boolean {
    return error instanceof GatewayError && [404, 405, 501].includes(error.status);
  }

  private async refreshHandoff(): Promise<HandoffPointer | undefined> {
    const gateway = this.gateway;
    const clientId = this.handoffClientId;
    if (!gateway || !this.connected || !clientId) return undefined;
    const generation = ++this.handoffGeneration;
    await this.handoffWrites;
    if (this.gateway !== gateway || generation !== this.handoffGeneration) return undefined;
    try {
      const pointer = await gateway.handoff(clientId);
      if (this.gateway !== gateway || generation !== this.handoffGeneration) return undefined;
      this.handoffUnsupported = false;
      this.handoff = pointer && handoffKey(pointer) !== this.handoffDismissed ? pointer : undefined;
      return this.handoff;
    } catch (error) {
      if (this.gateway === gateway && generation === this.handoffGeneration) {
        this.handoffUnsupported = this.handoffUnsupported || this.unsupportedHandoff(error as Error);
        this.handoff = undefined;
      }
      return undefined;
    }
  }

  private publishActiveHandoff(): void {
    const gateway = this.gateway;
    const active = this.active;
    const listed = active && this.findListedSession(active.sessionId);
    if (!gateway || !this.connected || !active || !listed || this.handoffUnsupported || this.isActiveReadOnly()) return;
    const pointer = handoffPublication(listed, this.archivedIds.includes(listed.sessionId),
      this.messages.length > 0 || this.sessionRunning(listed),
      sessionTitle(listed), deviceInfo.marketName || 'HarmonyOS', this.handoffClientId, Date.now());
    if (!pointer) return;
    this.handoffGeneration++;
    this.handoff = undefined;
    this.handoffWrites = this.handoffWrites.then(async () => {
      if (this.gateway !== gateway || this.handoffUnsupported) return;
      try {
        await gateway.publishHandoff(pointer);
      } catch (error) {
        if (this.gateway === gateway) this.handoffUnsupported = this.unsupportedHandoff(error as Error);
      }
    });
  }

  private handoffSession(pointer?: HandoffPointer): Session | undefined {
    if (!pointer || !freshHandoff(pointer.at, Date.now())) return undefined;
    const session = this.findListedSession(pointer.sessionId);
    return session && handoffEligible(session, this.archivedIds.includes(session.sessionId)) ? session : undefined;
  }

  private handoffTitle(): string {
    const session = this.handoffSession(this.handoff);
    return session?.projections?.values?.title || session?.title || session?.name || this.handoff?.title || '未命名会话';
  }

  private canOpenHandoff(): boolean {
    return this.visible && this.connected && !this.hostToolsView && !this.showArchived && !this.active && !this.showSearch && !this.showCreate &&
      !this.showPending && !this.showFiles && !this.showWorkspaceManager && !this.showSchedule && !this.showUsage && !this.showPlugins &&
      !this.showInsights && !this.showModelProviders && !this.showOperationReceipts &&
      !this.showCommunity && !this.showAbout && !this.showNotificationSettings && !this.pairing && !this.relayReview;
  }

  private async openHandoff(pointer: HandoffPointer): Promise<void> {
    const gateway = this.gateway;
    const conversation = this.conversationGeneration;
    const selected = handoffKey(pointer);
    if (!gateway || !this.canOpenHandoff() || this.handoffOpening || !this.handoff || handoffKey(this.handoff) !== selected) return;
    this.handoffOpening = true;
    this.handoffNotice = '';
    try {
      const outcome = await Promise.all([this.refreshHandoff(), this.refreshSessions()]);
      if (this.gateway !== gateway || conversation !== this.conversationGeneration || !this.canOpenHandoff()) return;
      const latest = outcome[0];
      const session = this.handoffSession(latest);
      if (latest && handoffKey(latest) !== selected) {
        this.handoffNotice = '其他设备更新了接续记录，请重新选择。';
      } else if (!outcome[1] || !session) {
        this.handoffNotice = '暂时无法接续这个会话。';
      } else {
        this.handoff = undefined;
        this.openSession(session);
      }
    } finally {
      if (this.gateway === gateway) this.handoffOpening = false;
    }
  }

  private dismissHandoff(pointer: HandoffPointer): void {
    const key = handoffKey(pointer);
    const hostId = this.activeHostId;
    if (!hostId || !this.canOpenHandoff() || !this.handoff || handoffKey(this.handoff) !== key) return;
    this.handoffDismissed = key;
    this.handoff = undefined;
    this.handoffNotice = '';
    this.handoffDismissWrites = this.handoffDismissWrites.then(async () => {
      await this.store?.saveHandoffDismissal(hostId, key).catch(() => {});
    });
  }

  private openWorkspaceManager(): void {
    if (!this.gateway || this.sending || this.sendUncertain || this.createBusy || this.createUnknown) return;
    if (this.showCreate) this.closeCreate();
    this.showWorkspaceManager = true;
    void this.refreshManagedWorkspaces();
  }

  private closeWorkspaceManager(): void {
    if (this.workspaceBusy) return;
    this.showWorkspaceManager = false;
    this.openPendingNotice();
    this.openTaskNotice();
  }

  private async submitWorkspace(intent: WorkspaceIntent): Promise<boolean> {
    const gateway = this.gateway;
    if (!gateway || !this.showWorkspaceManager || this.workspaceBusy || this.workspacePending) return false;
    this.workspaceBusy = true;
    this.workspaceFeedback = '';
    let accepted = false;
    try {
      const items = await this.refreshWorkspaceRegistry();
      if (this.gateway !== gateway) return false;
      if (!items) {
        this.workspaceFeedback = '暂时无法读取工作区，请刷新后再试。';
        return false;
      }
      const plan = planWorkspace(items, intent);
      const change = plan.change;
      if (!change) {
        this.workspaceFeedback = plan.feedback ?? '无法执行此操作。';
        return false;
      }
      let receiptId = '';
      let createdId: string | undefined;
      this.workspacePending = { change: change, phase: 'sending' };
      try {
        createdId = await gateway.mutateWorkspace(change, (id: string): void => {
          if (this.gateway !== gateway) return;
          receiptId = id;
          this.workspacePending = { change: change, phase: 'sending', receiptId: id };
        });
        accepted = true;
      } catch (error) {
        if (this.gateway !== gateway) return false;
        if (error instanceof GatewayError && error.rejected) {
          this.workspacePending = undefined;
          this.workspaceFeedback = error.message;
          return false;
        }
      }
      if (this.gateway !== gateway) return false;
      this.workspacePending = { change: change, phase: 'unknown', receiptId: receiptId, createdId: createdId };
      for (let attempt = 0; attempt < 3 && this.gateway === gateway && this.workspacePending; attempt++) {
        if (attempt > 0) await new Promise<void>((resolve: () => void) => setTimeout(resolve, 350));
        if (this.gateway !== gateway || !this.workspacePending) break;
        await this.refreshWorkspaceRegistry();
      }
      if (this.gateway !== gateway) return false;
      if (!this.workspacePending) return true;
      this.workspaceFeedback = accepted ? '主机已响应，列表尚未显示变更。' : '暂时无法确认主机是否已执行。';
      return true;
    } finally {
      if (this.gateway === gateway) this.workspaceBusy = false;
    }
  }

  private async refreshManagedWorkspaces(): Promise<void> {
    const gateway = this.gateway;
    if (!gateway || this.workspaceBusy) return;
    this.workspaceBusy = true;
    this.workspaceFeedback = '';
    try {
      const saved = this.workspacePending;
      if (saved?.change.action === 'create' && saved.receiptId && !saved.createdId) {
        try {
          const result = await gateway.workspaceCreationResult(saved.receiptId);
          if (this.gateway !== gateway) return;
          if (this.workspacePending?.receiptId === saved.receiptId) {
            if (result.rejected) {
              this.workspacePending = undefined;
              this.workspaceFeedback = result.rejected;
            } else if (result.workspaceId) {
              this.workspacePending = { change: saved.change, phase: 'unknown',
                receiptId: saved.receiptId, createdId: result.workspaceId };
            }
          }
        } catch {
          // An unavailable receipt can still be checked against the workspace registry.
        }
      }
      if (this.gateway !== gateway) return;
      const items = await this.refreshWorkspaceRegistry();
      if (this.gateway !== gateway) return;
      if (!items) {
        if (!this.workspaceFeedback) this.workspaceFeedback = '工作区读取失败，请重试。';
        return;
      }
      const pending = this.workspacePending;
      if (pending?.phase === 'unknown') {
        this.workspacePending = { change: pending.change, phase: 'unknown', receiptId: pending.receiptId,
          createdId: pending.createdId, checked: true };
        this.workspaceFeedback = '刷新后仍未看到变更。请核对当前列表。';
      }
    } finally {
      if (this.gateway === gateway) this.workspaceBusy = false;
    }
  }

  private releaseWorkspaceWrite(): void {
    if (this.workspaceBusy || !this.workspacePending?.checked) return;
    this.workspacePending = undefined;
    this.workspaceFeedback = '已确认当前工作区列表。';
  }

  private async loadScheduleCheckpoint(gateway: Gateway, hostId: string): Promise<void> {
    if (!this.store) return;
    try {
      await this.scheduleCheckpointSave;
      const reference = await this.store.loadScheduleReference(hostId);
      if (this.gateway !== gateway || this.activeHostId !== hostId) return;
      this.scheduleReference = reference;
      this.scheduleCheckpointReady = true;
    } catch {
      if (this.gateway === gateway) this.scheduleCheckpointReady = false;
    }
  }

  private async saveScheduleCheckpoint(gateway: Gateway, reference?: ScheduleReference): Promise<void> {
    const store = this.store;
    const hostId = this.activeHostId;
    if (!store || !hostId || this.gateway !== gateway || !this.scheduleCheckpointReady) {
      throw new GatewayError('无法保存当前主机的操作回执。', true);
    }
    const saved = this.scheduleCheckpointSave.then(() => store.saveScheduleReference(hostId, reference));
    this.scheduleCheckpointSave = saved.catch(() => {});
    try {
      await saved;
    } catch {
      throw new Error('设备未能更新自动化操作回执。');
    }
    if (this.gateway !== gateway || this.activeHostId !== hostId) {
      throw new GatewayError('当前主机连接已变化。', true);
    }
    this.scheduleReference = reference;
  }

  private openSchedule(): void {
    const gateway = this.gateway;
    if (!gateway || this.sending || this.sendUncertain) return;
    this.showSchedule = true;
    if (!this.scheduleCheckpointReady) void this.loadScheduleCheckpoint(gateway, this.activeHostId);
  }

  private closeSchedule(): void {
    this.showSchedule = false;
    this.openPendingNotice();
    this.openTaskNotice();
  }

  private closeUsage(): void {
    this.showUsage = false;
    this.openPendingNotice();
    this.openTaskNotice();
  }

  private openHostInsights(): void {
    if (!this.gateway || this.sending || this.sendUncertain) return;
    this.insightsSessionId = '';
    this.insightsProjection = undefined;
    this.showInsights = true;
  }

  private openSessionInsights(): void {
    if (!this.gateway || !this.active || this.sending || this.sendUncertain) return;
    this.insightsSessionId = this.active.sessionId;
    this.insightsProjection = this.active.projections;
    this.showInsights = true;
  }

  private closeInsights(): void {
    this.showInsights = false;
    this.insightsSessionId = '';
    this.insightsProjection = undefined;
    this.openPendingNotice();
    this.openTaskNotice();
  }

  private canFloat(): boolean {
    return this.visible && this.connected && !!this.gateway && !!this.active && !this.isActiveRecord() &&
      this.primaryTab === 'sessions' && !this.fullScreenRoute() && !this.showFiles && !this.sidebarOpen &&
      !this.imageTitle && !this.showVoice && !this.showComposerSheet && !this.chatPreferencesOpen && !this.permissionSession;
  }

  private windowScope(): string {
    return JSON.stringify([this.connectionGeneration, this.active?.sessionId, this.windowInfo.turn, this.windowInfo.app]);
  }

  private windowPending(): boolean {
    return this.pendingRequests.some(item => item.sessionId === this.active?.sessionId &&
      (item.questions?.some(q => q.id === 'cua-app-access') || (this.windowInfo.available && item.title.toLowerCase().includes('cua'))));
  }

  private openHostTools(view: ToolView): void {
    if (!this.visible || this.sending || this.sendUncertain || this.hostToolsView || this.pairing || this.relayReview) return;
    if (view === 'service' ? !this.statusConnection?.token : !this.connected || !this.gateway) return;
    if (view === 'capture') {
      if (this.canFloat()) {
        this.windowHidden = false;
        this.windowOpen = true;
      }
      return;
    }
    this.toolsGeneration = this.connectionGeneration;
    this.hostToolsView = view;
  }

  private hostToolsCurrent(): boolean {
    if (!this.hostToolsView || !this.visible || this.toolsGeneration !== this.connectionGeneration ||
      this.pairing || this.relayReview) return false;
    if (this.hostToolsView === 'service') return !!this.statusConnection?.token;
    return this.connected && !!this.gateway;
  }

  private closeHostTools(): void {
    this.hostToolsView = undefined;
    this.openPendingNotice();
    this.openTaskNotice();
  }

  private openToolSession(session: Session, member?: SubagentEntry): void {
    if (!this.hostToolsCurrent() || this.hostToolsView !== 'home' || this.sending || this.sendUncertain || !session.sessionId) return;
    if (member && (member.issue || !member.id || member.id === session.sessionId || session.parentSessionId ||
      session.origin === 'subagent')) return;
    this.hostToolsView = undefined;
    this.primaryTab = 'sessions';
    if (!this.sessions.some(row => row.sessionId === session.sessionId)) this.sessions = [session, ...this.sessions];
    if (member) {
      this.openSession(this.childRecord(session, { id: member.id, title: member.label, mode: member.mode }));
      this.subagentParents = [session];
    } else this.openSession(session);
  }

  private openPlugins(): void {
    if (!this.gateway || !this.activeHostId || this.sending || this.sendUncertain) return;
    this.pluginHostId = this.activeHostId;
    this.showPlugins = true;
  }

  private closePlugins(): void {
    this.showPlugins = false;
    this.pluginHostId = '';
    this.openPendingNotice();
    this.openTaskNotice();
  }

  private closeCommunity(): void {
    this.showCommunity = false;
    this.openPendingNotice();
    this.openTaskNotice();
  }

  private closeAbout(): void {
    this.showCacheCleanup = false;
    this.showAbout = false;
    this.openPendingNotice();
    this.openTaskNotice();
  }

  private openCacheCleanup(): void {
    this.showCacheCleanup = true;
  }

  private closeCacheCleanup(): void {
    this.showCacheCleanup = false;
  }

  // 皮肤偏好：启动时读 preferences 写入 AppStorage；切换时立即生效并异步落盘。
  private async restoreAppearance(): Promise<void> {
    const store = this.appearanceStore;
    if (!store) return;
    const id = validPalette(await store.load());
    AppStorage.setOrCreate(PALETTE_KEY, id);
  }

  /** 磨砂材质跟随皮肤深浅，避免深色皮肤配到亮色玻璃。 */
  private blurMode(): ThemeColorMode {
    const skin = findSkin(this.paletteId);
    if (!skin) return ThemeColorMode.SYSTEM;
    return skin.dark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT;
  }

  private applyAppearance(id: string): void {
    const next = validPalette(id);
    if (next === this.paletteId) return;
    this.getUIContext().animateTo({ duration: 220, curve: Curve.EaseOut }, () => {
      AppStorage.setOrCreate(PALETTE_KEY, next);
    });
    void this.persistAppearance(next);
  }

  private async persistAppearance(id: string): Promise<void> {
    try {
      await this.appearanceStore?.save(id);
    } catch (_error) {
      // 偏好写入失败只影响下次启动的默认皮肤，不打断本次切换。
    }
  }

  private openAppearance(): void {
    this.showAppearance = true;
  }

  private closeAppearance(): void {
    this.showAppearance = false;
    this.openPendingNotice();
    this.openTaskNotice();
  }

  // 连接后所有页面都绘制立绘；强度由 backdropLevel() 控制（保留方法作为总开关）。
  private backdropArtwork(): boolean {
    return true;
  }

  // 立绘明暗三档：启动/未连接 quiet；会话对话页 full；会话首页、文件、更多、设置整页与子路由 panel。
  private backdropLevel(): string {
    if (!this.connected) return 'quiet';
    if (this.primaryTab === 'sessions' && this.active && !this.fullScreenRoute()) return 'full';
    return 'panel';
  }

  // —— 视口 / 字体缩放 ——
  // 首帧 onSizeChange 不一定先于 build 完成（平板断点踩过的坑），所以 onAreaChange 与
  // onSizeChange 都汇入这里，只更新 @State，不直接改布局常量。
  private readFontScale(): number {
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
    return normalizeFontScale(context?.config.fontSizeScale);
  }

  private syncViewport(width?: number, height?: number): void {
    if (typeof width === 'number' && Number.isFinite(width) && width > 0) this.viewportWidth = width;
    if (typeof height === 'number' && Number.isFinite(height) && height > 0) this.viewportHeight = height;
    this.fontScale = this.readFontScale();
    const split = this.metrics().split;
    if (split !== this.wideLayout) this.wideLayout = split;
  }

  private metrics(): LayoutMetrics {
    return computeLayoutMetrics(this.viewportWidth, this.viewportHeight, this.fontScale);
  }

  private compactWidth(): boolean {
    return this.metrics().compactWidth;
  }

  private catalogPaneWidth(): string {
    return this.metrics().catalogWidth;
  }

  // 会话首页空态：会话列表不渲染一张空玻璃容器，而是居中的图标 + 标题 + 说明。
  private catalogIsEmpty(): boolean {
    return !this.listedSessions().some(session => session.origin !== 'subagent' &&
      this.archivedIds.includes(session.sessionId) === this.showArchived);
  }

  private fullScreenRoute(): boolean {
    return !!this.hostToolsView || this.showCloudRelay || this.showDeviceHub || this.showAppearance || this.showAbout || this.showCacheCleanup || this.showUsage ||
      this.showWorkspaceManager || this.showSchedule || this.showPlugins || this.showCommunity ||
      this.showOperationReceipts ||
      this.showModelProviders || this.showInsights || this.showSearch || this.showCreate || this.showModels ||
      this.showGoals || this.showQueue || this.showNotificationSettings || this.showPending ||
      this.showSessionActions || this.showPlanHistory || this.showSubagents ||
      this.statusConnection !== undefined || this.pairing !== undefined || this.relayReview !== undefined ||
      this.reviewTurn !== undefined || this.forkChoice !== undefined;
  }

  private async loadPluginTicket(): Promise<PluginTicket | undefined> {
    const host = this.pluginHostId;
    if (!host || host !== this.activeHostId || !this.store) throw new Error('当前主机连接已变化。');
    return this.store.loadPluginTicket(host);
  }

  private async savePluginTicket(ticket?: PluginTicket): Promise<void> {
    const host = this.pluginHostId;
    if (!host || host !== this.activeHostId || !this.store) throw new Error('当前主机连接已变化。');
    await this.store.savePluginTicket(host, ticket);
  }

  private scheduleSessions(): ScheduleChoice[] {
    return [{ value: '', label: '请选择会话' }, ...this.listedSessions()
      .filter(session => session.origin !== 'subagent' && !session.readOnly && !this.archivedIds.includes(session.sessionId))
      .map((session): ScheduleChoice => ({ value: session.sessionId, label: sessionTitle(session) }))];
  }

  private scheduleWorkspaces(): ScheduleChoice[] {
    return [{ value: '', label: '主机默认工作区' }, ...this.catalogWorkspaces
      .filter(item => !!item.path).map((item): ScheduleChoice => ({ value: item.path ?? '', label: item.title || item.path || '' }))];
  }

  private async openScheduleDelivery(id: string): Promise<void> {
    const gateway = this.gateway;
    if (!gateway || !id || !this.showSchedule) return;
    let session = this.findListedSession(id);
    if (!session || !this.archivesKnown) {
      await this.refreshSessions();
      session = this.findListedSession(id);
    }
    if (this.gateway !== gateway || !this.showSchedule) return;
    this.showSchedule = false;
    const target: Session = session ?? { sessionId: id, readOnly: true };
    this.openSession(target);
  }

  private backToSessions(publish: boolean = true): void {
    this.chatPreferencesOpen = false;
    this.permissionSession = '';
    this.permissionMode = '';
    this.taskAnchorRequest = -1;
    this.taskAnchorSeq = -1;
    this.taskAnchorLabel = '';
    this.historyCache?.flush();
    this.cacheFirstPaint = false;
    this.closeVoice();
    if (publish) this.publishActiveHandoff();
    this.handoffNotice = '';
    // 打开会话、关闭子代理或归档都回到会话入口，避免停留在文件/更多入口。
    this.primaryTab = 'sessions';
    this.showFileInbox = false;
    this.showFiles = false;
    if (this.active && (!this.sending || this.uploadingChatFiles) &&
      (this.draft.trim() || this.draftImages.length || this.draftFiles.length || this.sendUncertain)) {
      this.sessionDrafts.set(this.active.sessionId, { text: this.draft, images: this.draftImages, files: this.draftFiles,
        unconfirmed: this.sendUncertain ? this.sendingMode : undefined, receiptId: this.receiptId });
    }
    this.closeImage();
    this.cancelChatFile();
    this.chatUploadGateway?.close();
    this.chatUploadGateway = undefined;
    this.uploadingChatFiles = false;
    this.choosingImages = false;
    this.imagePickerGeneration++;
    this.slashCatalogGeneration++;
    this.slashCatalogLoaded = false;
    this.slashLoading = false;
    this.slashUnavailable = false;
    this.slashPanel = false;
    this.slashRows = [];
    this.closeReferences();
    this.referenceSelection = undefined;
    this.suppressedReference = undefined;
    this.historyGeneration++;
    this.conversationGeneration++;
    this.forkChoice = undefined;
    this.turnBranches.clear();
    this.turnResults = new Map();
    this.continuation = undefined;
    this.failures.clear();
    this.expandedTurnUsage = [];
    this.chatRowSync.cancel();
    this.chatSource.reset('');
    this.chatRowCount = 0;
    this.chatSpine = [];
    this.chatSpineSession = '';
    this.chatMessages = [];
    this.deliveryCards = new Map();
    this.deliveryLog.clear();
    this.deliveryDirectories.clear();
    this.turnChanges = [];
    this.changesByReply = new Map();
    this.reviewTurn = undefined;
    this.chatFirstVisible = 0;
    this.returnToSearch = false;
    this.searchHistorySnippet = '';
    this.readHistoryAfterSearch = false;
    this.searchHitSeq = -1;
    this.searchHistoryStatus = '';
    this.showModels = false;
    this.showModelProviders = false;
    this.showGoals = false;
    this.showQueue = false;
    this.showSubagents = false;
    this.subagentParents = [];
    this.goalMessage = '';
    this.refreshingGoal = false;
    this.active = undefined;
    this.planLog.clear();
    this.planRecords = [];
    this.showPlanHistory = false;
    this.selectedPlanSeq = -1;
    this.messages = [];
    this.windowInfo = { available: false, shots: [] };
    this.windowOpen = false;
    this.windowHidden = false;
    // 工具折叠行按会话隔离：切走时清空结果配对与展开状态，避免串会话。
    this.toolResults.clear();
    this.toolRowsOpen = [];
    this.reasoningRowsOpen = [];
    this.reasoningTranslation?.setSession('');
    this.reasoningTranslationVersion++;
    this.oldestSeq = undefined;
    this.hasOlder = false;
    this.draft = '';
    this.draftImages = [];
    this.draftFiles = [];
    this.loading = false;
    this.sending = false;
    this.heldSendMode = undefined;
    this.sendUncertain = false;
    this.receiptId = '';
    this.preview.clear();
    this.updatePreview();
    this.reasoningExpanded = false;
    this.errorText = '';
    this.sessionNotice = '';
    this.planError = '';
    this.closeSessionActions();
  }

  private openSession(session: Session, snippet?: string): void {
    this.leavingCatalog();
    this.noteVisit(session.sessionId);
    if (this.active?.sessionId !== session.sessionId) {
      this.backToSessions();
      this.active = session;
      this.permissionMode = session.projections?.values?.permissions?.currentValue ?? '';
      this.reasoningTranslation?.setSession(session.sessionId);
      const draft = this.sessionDrafts.get(session.sessionId);
      this.draft = draft?.text ?? '';
      this.draftImages = draft?.images ?? [];
      this.draftFiles = draft?.files ?? [];
      if (draft?.unconfirmed) {
        this.sendingMode = draft.unconfirmed;
        this.sendUncertain = true;
        this.receiptId = draft.receiptId ?? '';
        this.errorText = this.unconfirmedSendText();
      }
      this.sessionDrafts.delete(session.sessionId);
      this.restoreCachedHistory(session);
    } else if (snippet === undefined) {
      return;
    }
    this.searchHistorySnippet = snippet ?? '';
    this.searchHistoryStatus = snippet ? '正在定位搜索命中…' : '';
    this.searchHitSeq = -1;
    this.loading = false;
    void this.refreshHistory(false);
  }

  private backFromConversation(): void {
    if (this.sending) return;
    const reopen = this.returnToSearch;
    const child = this.active;
    if (!reopen && child?.origin === 'subagent' && child.parentSessionId) {
      const trail = this.subagentParents.slice(0, -1);
      const parent = this.subagentParents[this.subagentParents.length - 1] ??
        this.sessions.find(session => session.sessionId === child.parentSessionId);
      if (parent && parent.sessionId !== child.sessionId) {
        this.openSession(parent);
        this.subagentParents = trail;
        return;
      }
    }
    this.backToSessions();
    if (reopen) this.showSearch = true;
    else void this.refreshHandoff();
  }

  private subagentRoot(session: Session): SubagentPathEntry {
    return { id: session.sessionId, title: this.pendingSessionTitle(session.sessionId) };
  }

  private subagentAncestorIds(): string[] {
    const ids = this.subagentParents.map(parent => parent.sessionId);
    let id = this.active?.origin === 'subagent' ? this.active.parentSessionId : undefined;
    while (id && !ids.includes(id) && ids.length < MAX_SUBAGENT_DEPTH) {
      ids.push(id);
      const parent = this.sessions.find(session => session.sessionId === id);
      id = parent?.origin === 'subagent' ? parent.parentSessionId : undefined;
    }
    return ids;
  }

  private closeSubagents(): void {
    this.showSubagents = false;
    this.openPendingNotice();
    this.openTaskNotice();
  }

  private setSubagentStop(gateway: Gateway, parentId: string, childId: string, state?: SubagentStop): void {
    if (this.gateway !== gateway) return;
    const others = this.subagentStops.filter(item => item.parentId !== parentId || item.childId !== childId);
    this.subagentStops = state ? [...others, state] : others;
  }

  private childRecord(parent: Session, child: SubagentPathEntry): Session {
    return { sessionId: child.id, title: child.title, parentSessionId: parent.sessionId,
      origin: 'subagent', subagentMode: child.mode ?? 'unknown' };
  }

  private openSubagentRecord(entry: SubagentEntry, path: SubagentPathEntry[]): void {
    const root = this.active;
    if (!this.showSubagents || !root || path[0]?.id !== root.sessionId || entry.issue) return;
    const ancestorIds = new Set(this.subagentAncestorIds());
    const trail: Session[] = [...this.subagentParents, root];
    for (const step of path.slice(1)) {
      if (ancestorIds.has(step.id) || trail.some(session => session.sessionId === step.id)) return;
      trail.push(this.childRecord(trail[trail.length - 1], step));
    }
    if (ancestorIds.has(entry.id) || trail.some(session => session.sessionId === entry.id)) return;
    this.openSession(this.childRecord(trail[trail.length - 1], { id: entry.id, title: entry.label, mode: entry.mode }));
    this.subagentParents = trail;
  }

  private updateSubagentRoster(batch: EventBatch): void {
    if (!this.showSubagents) return;
    const ids = new Set<string>();
    for (const frame of batch.frames) {
      const payload = frame?.payload;
      if (!payload?.sessionId) continue;
      if (payload.type === 'session/jobs' || payload.type === 'host/session-status' ||
        (payload.type === 'session/projection' && (payload.key === 'subagentCatalog' || payload.key === 'subagentTiming'))) {
        ids.add(payload.sessionId);
      }
    }
    if (batch.reset && this.active) ids.add(this.active.sessionId);
    if (ids.size) this.subagentUpdates = Array.from(ids);
  }

  private searchCatalog(): SearchCatalogEntry[] {
    return this.listedSessions().map((session): SearchCatalogEntry => ({
      sessionId: session.sessionId, title: sessionTitle(session), workspaceId: session.workspaceId, cwd: session.cwd,
      blank: session.blank, origin: session.origin
    }));
  }

  private openSearch(): void {
    if (this.sending || this.sendUncertain) return;
    if (!this.searchMemory.draft && this.showArchived) {
      this.searchMemory = { draft: '', workspace: '', includeArchived: true };
    }
    this.showSearch = true;
  }

  private closeSearch(): void {
    this.searchOpenGeneration++;
    this.showSearch = false;
    this.openPendingNotice();
    this.openTaskNotice();
  }

  private async openSearchResult(result: SearchResult): Promise<boolean> {
    const gateway = this.gateway;
    if (!gateway || !this.showSearch || this.sending || this.sendUncertain) return false;
    const request = ++this.searchOpenGeneration;
    let session = this.findListedSession(result.sessionId);
    if (!session) {
      await this.refreshSessions();
      session = this.findListedSession(result.sessionId);
    } else if (!this.archivesKnown) {
      await this.refreshWorkspaceRegistry();
    }
    if (this.gateway !== gateway || !this.showSearch || this.pairing || this.relayReview ||
      request !== this.searchOpenGeneration) return false;
    this.showSearch = false;
    const selected: Session = session ?? { sessionId: result.sessionId, title: result.title, readOnly: true };
    this.openSession(selected, result.snippet);
    this.returnToSearch = true;
    return true;
  }

  private catalogRows(): CatalogRow[] {
    const archived = new Set(this.archivedIds);
    const sessions = this.listedSessions().filter(session => session.origin !== 'subagent' &&
      archived.has(session.sessionId) === this.showArchived && this.sessionInWorkspaceFilter(session));
    const pins = this.showArchived ? [] : this.pinnedIds ?? [];
    const pinned = new Set(pins);
    const byId = new Map(sessions.map(session => [session.sessionId, session]));
    const rows: CatalogRow[] = [];
    for (const group of arrangeSessions(sessions, this.catalogWorkspaces, pins, this.turnTimes, this.sessionSort)) {
      if (group.title) rows.push({ key: group.key, label: group.title, pinned: false });
      for (const id of group.ids) {
        const session = byId.get(id);
        if (!session) continue;
        const title = sessionTitle(session);
        rows.push({ key: 'session:' + id, label: title, session: session, pinned: pinned.has(id) });
      }
    }
    return rows;
  }

  private sessionRunning(session: Session): boolean {
    return this.runningStates.find(item => item.sessionId === session.sessionId)?.running ?? (session.running === true);
  }

  private activeRunning(): boolean {
    const active = this.active;
    return !!active && this.sessionRunning(this.sessions.find(session => session.sessionId === active.sessionId) ?? active);
  }

  // —— 会话首页统计条（Web .stat-strip）：口径与当前列表一致，只读现有状态，不新增 RPC ——
  // 顶栏连接胶囊：on/off/unknown 分别对应已连接/未连接/连接中。
  private connectionTone(): string {
    if (this.connected) return 'on';
    if (this.connecting) return 'unknown';
    return 'off';
  }

  private connectionLabel(): string {
    if (this.connected) return '已连接';
    if (this.connecting) return '连接中';
    return '未连接';
  }

  // Keep the same local name and duplicate suffix as the switcher.
  private brandSubtitle(): string {
    const pc = this.computerList().find(item => item.active);
    if (pc) return pc.name;
    const host = this.profiles.find((profile: HostProfile): boolean => profile.id === this.activeHostId);
    return (host?.note || host?.computerName || '').trim() || '默认';
  }

  // 底部 Tab 图标：PRIMARY_ENTRIES 仍是唯一入口数据源，这里只补图标映射。
  private primaryTabSymbol(key: string): string {
    if (key === 'sessions') return 'message';
    if (key === 'files') return 'folder';
    return 'square_grid_2x2';
  }

  // 有 nav 素材的皮肤（fish/penguin/bocchi 等）在底部 dock 用整套皮肤图标；
  // 其余皮肤（default/dark/light/neutral/mono/miku）返回空串，回退到上面的 sys.symbol。
  private primaryTabNavIcon(index: number): string {
    const finish = skinFinish(this.paletteId);
    if (!finish || !finish.nav) return '';
    return index >= 0 && index < finish.nav.length ? finish.nav[index] : '';
  }

  // 会话卡第三行：工作区名（与侧栏「最近」同一判据），没有则退回 cwd 末段。
  private sessionWorkspaceLabel(session: Session): string {
    const workspace = this.catalogWorkspaces.find((item: Workspace): boolean =>
      item.workspaceId === session.workspaceId || (item.sessionIds ?? []).includes(session.sessionId));
    const title = (workspace?.title ?? '').trim();
    return title || this.pathTail(session.cwd ?? '');
  }

  // 工作区筛选只影响会话目录的呈现，不改任何 RPC/排序逻辑。
  private workspaceFilterLabel(): string {
    if (this.workspaceFilter === '') return '全部工作区';
    const workspace = this.catalogWorkspaces.find((item: Workspace): boolean =>
      item.workspaceId === this.workspaceFilter);
    const title = (workspace?.title ?? '').trim();
    return title || workspace?.path || '全部工作区';
  }

  private sessionInWorkspaceFilter(session: Session): boolean {
    if (this.workspaceFilter === '') return true;
    if (session.workspaceId === this.workspaceFilter) return true;
    const workspace = this.catalogWorkspaces.find((item: Workspace): boolean =>
      item.workspaceId === this.workspaceFilter);
    return (workspace?.sessionIds ?? []).includes(session.sessionId);
  }

  // 输入区「脑力」chip：当前会话的上下文占用（优先 DSH 投影），拿不到就不显示。
  private contextUsageLabel(): string {
    const pressure = this.active?.projections?.values?.contextPressure;
    const occupied = pressure?.pressureTokens;
    const window = pressure?.contextWindow;
    if (typeof occupied !== 'number' || typeof window !== 'number' || !(window > 0)) return '';
    return '脑力 ' + Math.min(999, Math.round(Math.max(0, occupied) / window * 100)) + '%';
  }

  private shortcutAvailable(): boolean {
    const id = this.active?.sessionId;
    if (!id || this.sendPreference === 'off' || this.draft.trim().startsWith('/')) return false;
    const queue = this.queueFeed.sessions.find(item => item.sessionId === id)?.queue;
    return queueBusy(this.activeRunning(), queue);
  }

  private preferredSendMode(): PromptMode {
    return this.shortcutAvailable() && this.sendPreference === 'steer' ? 'steer' : 'queue';
  }

  private canSendDraft(): boolean {
    return !!this.gateway && !!this.active && (!!this.draft.trim() || this.draftImages.length > 0 || this.draftFiles.length > 0) &&
      !this.choosingImages && !this.sending && !this.sendUncertain && !this.isActiveReadOnly() && !this.activeSlash() &&
      this.activeContinuation()?.phase !== 'submitting';
  }

  private trackSendTouch(event: TouchEvent): void {
    if (event.type === TouchType.Down && event.touches.length === 1) {
      const point = event.touches[0];
      this.sendTouch = { id: point.id, x: point.windowX, y: point.windowY };
      this.cancelledSendTouch = false;
      this.sendHoldConsumed = false;
      return;
    }
    const origin = this.sendTouch;
    if (!origin) return;
    const point = event.changedTouches.find(touch => touch.id === origin.id);
    if (event.type === TouchType.Cancel || event.touches.length > 1 ||
      (point && Math.hypot(point.windowX - origin.x, point.windowY - origin.y) > 12)) {
      this.cancelledSendTouch = true;
      this.heldSendMode = undefined;
      this.sendTouch = undefined;
      // A cancelled gesture must not fall through to the button's tap handler.
      this.sendHoldConsumed = true;
    } else if (event.type === TouchType.Up) {
      this.sendTouch = undefined;
    }
  }

  private armSendShortcut(): void {
    if (!this.cancelledSendTouch && this.shortcutAvailable() && this.canSendDraft()) {
      this.heldSendMode = this.preferredSendMode() === 'steer' ? 'queue' : 'steer';
    }
  }

  private releaseSendShortcut(): void {
    const mode = this.heldSendMode;
    this.heldSendMode = undefined;
    if (!mode) return;
    // A completed long press must not also fire the button's tap handler.
    this.sendHoldConsumed = true;
    if (!this.visible || !this.canSendDraft()) return;
    if (mode === 'steer' && !this.shortcutAvailable()) {
      this.errorText = '当前会话状态已变化，未提交插队。草稿已保留。';
      return;
    }
    this.sendFromComposer(mode);
  }

  private tapSend(): void {
    if (this.sendHoldConsumed) {
      this.sendHoldConsumed = false;
      return;
    }
    this.sendFromComposer(this.preferredSendMode());
  }

  private sendFromComposer(mode: PromptMode): void {
    if (!this.canSendDraft()) return;
    void this.send(mode);
  }

  private sendButtonLabel(): string {
    if (this.heldSendMode) return this.heldSendMode === 'steer' ? '松开插队' : '松开排队';
    if (this.uploadingChatFiles) return '上传附件…';
    if (this.sending) return this.sendingMode === 'steer' ? '提交插队…' : '发送中…';
    if (!this.shortcutAvailable()) return '发送';
    return this.preferredSendMode() === 'steer' ? '插队发送' : '排队发送';
  }

  private unconfirmedSendText(): string {
    return this.sendingMode === 'steer' ? '插队结果待确认：操作可能已生效，请先核对会话和队列。不会自动重发。' :
      '发送结果待确认：操作可能已生效，请先核对会话。不会自动重发。';
  }

  private listedSessions(): Session[] {
    return this.confirmedBranches.length ? [...this.sessions, ...this.confirmedBranches] : this.sessions;
  }

  private findListedSession(id: string): Session | undefined {
    return this.sessions.find(session => session.sessionId === id) ??
      this.confirmedBranches.find(session => session.sessionId === id);
  }

  private isActiveArchived(): boolean {
    return !!this.active && this.archivedIds.includes(this.active.sessionId);
  }

  private isActiveRecord(): boolean {
    return this.active?.origin === 'subagent' || this.active?.readOnly === true;
  }

  private isActiveReadOnly(): boolean {
    return this.isActiveArchived() || this.isActiveRecord();
  }

  private activeFork(): ForkRun | undefined {
    return this.forkRuns.find(run => run.sourceId === this.active?.sessionId);
  }

  private canFork(): boolean {
    return this.gateway?.supportsOperations === true && !!this.active && !this.isActiveReadOnly() &&
      (this.findListedSession(this.active.sessionId)?.formatStatus ?? this.active.formatStatus) !== 'migration-required';
  }

  private activeContinuation(): ContinuationRun | undefined {
    return this.continuationRuns.find(row => row.sessionId === this.active?.sessionId);
  }

  private continuationAvailable(ending: number): boolean {
    const session = this.active;
    const run = this.activeContinuation();
    return !!session && this.archivesKnown && this.continuationReady && this.gateway?.supportsContinuation === true &&
      !this.isActiveReadOnly() &&
      (this.findListedSession(session.sessionId)?.formatStatus ?? session.formatStatus) !== 'migration-required' &&
      this.continuation?.ending === ending && !this.activeRunning() &&
      (!run || (run.phase === 'accepted' && run.ending < ending));
  }

  private setContinuationRun(sessionId: string, next?: ContinuationRun): void {
    const others = this.continuationRuns.filter(row => row.sessionId !== sessionId);
    this.continuationRuns = next ? [...others, next] : others;
  }

  private saveContinuations(): Promise<void> {
    const host = this.activeHostId;
    const store = this.store;
    if (!host || !store) return Promise.reject(new GatewayError('设备无法保存继续生成的操作编号。', true));
    const settled: ContinuationReceipt[] = [];
    const pending: ContinuationReceipt[] = [];
    for (const row of this.continuationRuns) {
      if (!row.receiptId) continue;
      const reference: ContinuationReceipt = { sessionId: row.sessionId, ending: row.ending, receiptId: row.receiptId,
        accepted: row.phase === 'accepted' };
      (reference.accepted ? settled : pending).push(reference);
    }
    if (pending.length > 64) return Promise.reject(new GatewayError('请先核对已有的继续生成回执。', true));
    const references = settled.concat(pending);
    const write = this.continuationSave.then(() => store.saveContinuationReceipts(host, references));
    this.continuationSave = write.catch(() => {});
    return write;
  }

  private async continueTurn(ending: number): Promise<void> {
    const gateway = this.gateway;
    const session = this.active;
    if (!gateway || !session || !this.continuationAvailable(ending) || !this.failures.has(ending) ||
      this.sending || this.sendUncertain || this.activeSlash()) return;
    const id = session.sessionId;
    this.sessionNotice = '';
    let receiptId: string | undefined;
    this.setContinuationRun(id, { sessionId: id, ending: ending, phase: 'submitting' });
    try {
      await gateway.continueTurn(id, ending, async receipt => {
        this.setContinuationRun(id, { sessionId: id, ending: ending, receiptId: receipt, phase: 'submitting' });
        try {
          await this.saveContinuations();
        } catch {
          throw new GatewayError('设备无法保存继续生成的操作编号，请重试。', true);
        }
        receiptId = receipt;
      });
      if (this.gateway === gateway) this.finishContinuation(id, ending, receiptId, true);
    } catch (error) {
      if (this.gateway !== gateway) return;
      if (error instanceof GatewayError && error.rejected) {
        if (receiptId) this.finishContinuation(id, ending, receiptId, false);
        else {
          this.setContinuationRun(id);
          if (this.active?.sessionId === id) this.sessionNotice = error.message;
        }
      } else {
        this.setContinuationRun(id, { sessionId: id, ending: ending, receiptId: receiptId, phase: 'unknown' });
      }
    }
  }

  private finishContinuation(id: string, ending: number, receiptId: string | undefined, accepted: boolean): void {
    this.setContinuationRun(id, accepted ? { sessionId: id, ending: ending, receiptId: receiptId, phase: 'accepted' } : undefined);
    void this.saveContinuations().catch(() => {});
    if (this.active?.sessionId !== id) return;
    const projection = this.continuation;
    if (!accepted && projection?.ending === ending) this.continuation = { seq: projection.seq };
    this.sessionNotice = accepted ? '主机已接受继续生成。' : '主机未接受继续生成，正在核对会话状态。';
    void this.refreshHistory(false);
    void this.refreshSessions(false);
  }

  private async verifyContinuation(): Promise<void> {
    const gateway = this.gateway;
    const run = this.activeContinuation();
    if (!gateway || !run || run.phase !== 'unknown' || !run.receiptId) return;
    const id = run.sessionId;
    this.setContinuationRun(id, { sessionId: id, ending: run.ending, receiptId: run.receiptId, phase: 'checking' });
    try {
      const result = await gateway.continuationResult(run.receiptId);
      if (this.gateway !== gateway) return;
      if (result !== 'pending') {
        this.finishContinuation(id, run.ending, run.receiptId, result === 'accepted');
        return;
      }
    } catch {
      // The saved receipt remains the only way to check this submission.
    }
    if (this.gateway !== gateway) return;
    this.setContinuationRun(id, run);
    if (this.active?.sessionId === id) void this.refreshHistory(false);
  }

  private canDismissContinuation(run?: ContinuationRun): boolean {
    return !!this.continuation && run?.phase === 'unknown' && this.continuation.seq > run.ending &&
      this.continuation.ending !== run.ending;
  }

  private dismissContinuation(): void {
    const run = this.activeContinuation();
    if (!run || !this.canDismissContinuation(run)) return;
    this.setContinuationRun(run.sessionId);
    void this.saveContinuations().catch(() => {});
  }

  /**
   * 操作回执按主机分桶：发起时先写「待确认」，拿到结果后写完成/失败/不明。
   * 结果不明时只按同一操作编号查询，绝不重发原消息或重复创建会话。
   */
  private operationWrite(hostId: string,
    update: (rows: OperationReceipt[]) => OperationReceipt[]): Promise<void> {
    const store = this.store;
    if (!store || !hostId) return Promise.resolve();
    if (hostId === this.operationReceiptHostId) {
      const rows = update(this.operationReceipts);
      this.operationReceipts = rows;
      const write = this.operationReceiptWrites.then(() => store.saveOperationReceipts(hostId, rows));
      this.operationReceiptWrites = write.catch(() => {});
      return write.catch(() => {});
    }
    // 期间切到了别的主机：只改原主机的桶，不动当前可见列表。
    const write = this.operationReceiptWrites.then(async () => {
      const rows = await store.loadOperationReceipts(hostId);
      await store.saveOperationReceipts(hostId, update(rows));
    });
    this.operationReceiptWrites = write.catch(() => {});
    return write.catch(() => {});
  }

  /** 发起写入前调用（Gateway.write 会等待它返回再 POST），确保编号先落盘。 */
  private recordOperationStart(hostId: string, sessionId: string, method: string, intent: string,
    id: string): Promise<void> {
    const record = beginOperationReceipt(hostId, sessionId, method, intent, id, Date.now());
    if (!record) return Promise.resolve();
    return this.operationWrite(hostId, (rows: OperationReceipt[]): OperationReceipt[] =>
      mergeOperationReceipts(rows, [record], Date.now()));
  }

  private settleOperationReceipt(hostId: string, id: string, outcome: OperationOutcome): void {
    if (!validOperationId(id)) return;
    void this.operationWrite(hostId, (rows: OperationReceipt[]): OperationReceipt[] =>
      applyOperationOutcome(rows, id, outcome, Date.now()));
  }

  private dismissOperationReceipt(row: OperationReceipt): void {
    // 只允许对「结果不明」结束跟踪；已完成/失败保留到 24h 或 100 条裁剪。
    if (row.phase !== 'unknown') return;
    void this.operationWrite(row.hostId, (rows: OperationReceipt[]): OperationReceipt[] =>
      forgetOperationReceipt(rows, row.id));
  }

  private openOperationReceipts(focusId: string = ''): void {
    if (!this.gateway || !this.connected || !this.activeHostId) return;
    this.operationReceiptFocus = validOperationId(focusId) ? focusId : '';
    this.showOperationReceipts = true;
  }

  private closeOperationReceipts(): void {
    this.showOperationReceipts = false;
    this.operationReceiptFocus = '';
    this.openTaskNotice();
  }

  /** 启动/重连/回到前台：只查询未确认记录，绝不重发。 */
  private async restoreOperationReceipts(gateway: Gateway, hostId: string): Promise<void> {
    const generation = ++this.operationReceiptRestoreGeneration;
    if (!gateway.supportsOperations) return;
    const due = restorableOperationReceipts(
      this.operationReceipts.filter((row: OperationReceipt): boolean => row.hostId === hostId), OPERATION_RESTORE_LIMIT);
    for (const row of due) {
      if (this.gateway !== gateway || this.activeHostId !== hostId ||
        generation !== this.operationReceiptRestoreGeneration) return;
      try {
        const outcome = await gateway.operationResult(row.id, row.method);
        if (this.gateway !== gateway || generation !== this.operationReceiptRestoreGeneration) return;
        this.settleOperationReceipt(hostId, row.id, outcome);
        if (outcome.phase === 'completed' && row.method === 'session.create') void this.refreshSessions();
      } catch (error) {
        if (this.gateway !== gateway || generation !== this.operationReceiptRestoreGeneration) return;
        // 查询失败只更新错误摘要，保留原状态；不触发任何重发。
        this.settleOperationReceipt(hostId, row.id, { phase: row.phase,
          detail: error instanceof GatewayError ? error.message : '暂时无法查询操作回执。' });
      }
    }
  }

  /** 页面里的手动查询：只按原操作编号 GET，不重发。 */
  private async queryOperationReceipt(row: OperationReceipt): Promise<OperationOutcome> {
    const gateway = this.gateway;
    if (!gateway || !gateway.supportsOperations) {
      throw new GatewayError('当前网关不支持查询操作回执。', true, 0, 'operations/unsupported');
    }
    if (row.hostId !== this.activeHostId) {
      throw new GatewayError('这笔操作属于其他主机，请切换到对应主机后再查询。', true);
    }
    const outcome = await gateway.operationResult(row.id, row.method);
    this.settleOperationReceipt(row.hostId, row.id, outcome);
    return outcome;
  }

  private setForkRun(sourceId: string, next?: ForkRun): Promise<void> {
    const other = this.forkRuns.filter(run => run.sourceId !== sourceId);
    this.forkRuns = next ? [...other, next] : other;
    const hostId = this.activeHostId;
    const store = this.store;
    if (!store || !hostId) return Promise.resolve();
    const rows: ForkReceiptReference[] = [];
    this.forkRuns.forEach(run => {
      if (run.receiptId) rows.push({ sourceId: run.sourceId, atSeq: run.atSeq, receiptId: run.receiptId });
    });
    this.forkSave = this.forkSave.then(() => store.saveForkReceipts(hostId, rows)).catch(() => {});
    return this.forkSave;
  }

  private chooseFork(atSeq: number): void {
    const source = this.active;
    const result = this.turnResults.get(atSeq);
    const message = this.messages.find(item => item.seq === result?.assistantSeq);
    if (!source || !message || !result || !this.canFork() || this.sending || this.sendUncertain || this.activeFork()) return;
    this.forkChoice = { sourceId: source.sessionId, point: { assistantSeq: message.seq, atSeq: result.atSeq },
      summary: message.text.slice(0, 220) };
  }

  private toggleTurnUsage(seq: number): void {
    this.expandedTurnUsage = this.expandedTurnUsage.includes(seq) ? this.expandedTurnUsage.filter(item => item !== seq) :
      [...this.expandedTurnUsage, seq];
  }

  // 历史工具折叠行：展开状态按「消息 seq + 工具块序号」记录；切换会话时随 messages 一起清空。
  private toolRowKey(seq: number, index: number): string {
    return seq + ':' + index;
  }

  private toolRowExpanded(seq: number, index: number): boolean {
    return this.toolRowsOpen.includes(this.toolRowKey(seq, index));
  }

  private toggleToolRow(seq: number, index: number): void {
    const key = this.toolRowKey(seq, index);
    this.toolRowsOpen = this.toolRowsOpen.includes(key) ? this.toolRowsOpen.filter(item => item !== key) :
      [...this.toolRowsOpen, key];
  }

  /** 工具结果签名 → 行内容签名（stamp）：结果晚到时只对该行发 CHANGE，键保持稳定。 */
  private toolSignature(message: Message): string {
    if (message.toolCalls.length === 0) return '';
    return toolStamp(message.toolCalls, this.toolResults);
  }

  private turnResultText(seq: number): string {
    const source = this.turnResults.get(seq)?.copySeq;
    return this.messages.find(message => message.seq === source)?.text ?? '';
  }

  private openTurnChanges(turn: number): void {
    if (!this.gateway || !this.active || this.isActiveRecord() || !this.turnChanges.length) return;
    if (turn !== 0 && !this.turnChanges.some(change => change.turn === turn)) return;
    this.reviewAnchorIndex = this.chatFirstVisible;
    this.reviewTurn = turn;
  }

  private closeTurnChanges(): void {
    const session = this.active;
    const index = this.reviewAnchorIndex;
    this.reviewTurn = undefined;
    this.openPendingNotice();
    this.openTaskNotice();
    this.restoreChatPosition(session, index);
  }

  private restoreChatPosition(session: Session | undefined, index: number): void {
    setTimeout((): void => {
      if (this.active === session && !this.statusConnection && !this.showPending && !this.showFiles &&
        this.reviewTurn === undefined) {
        this.scroller.scrollToIndex(index, false, ScrollAlign.START);
      }
    }, 30);
  }

  private closeForkChoice(): void {
    this.forkChoice = undefined;
    this.openPendingNotice();
    this.openTaskNotice();
  }

  private finishFork(source: Session, newId: string, generation: number): void {
    void this.setForkRun(source.sessionId);
    let branch = this.findListedSession(newId);
    if (!branch) {
      branch = { sessionId: newId, title: sessionTitle(source) + ' 的分支',
        workspaceId: source.workspaceId, cwd: source.cwd, createdAt: Date.now(), origin: 'fork' };
      this.confirmedBranches = [...this.confirmedBranches, branch];
    }
    if (this.active === source && generation === this.conversationGeneration && this.visible && !this.pairing &&
      !this.relayReview && !this.showSearch && !this.showPending && !this.showFiles && !this.showModels &&
      !this.showGoals && !this.showQueue && !this.showSubagents && !this.showSessionActions && !this.showInsights &&
      !this.showModelProviders &&
      !this.showPlanHistory && !this.showCreate && !this.showNotificationSettings && !this.imageTitle && this.reviewTurn === undefined &&
      !this.sending && !this.sendUncertain) {
      this.openSession(branch);
    } else if (this.active === source) {
      this.sessionNotice = '分支已创建，可以在会话列表打开。';
    }
    void this.refreshSessions(false);
  }

  private async submitFork(): Promise<void> {
    const gateway = this.gateway;
    const source = this.active;
    const choice = this.forkChoice;
    if (!gateway || !source || !choice || choice.sourceId !== source.sessionId || !this.canFork() ||
      this.sending || this.sendUncertain || this.activeFork() ||
      this.turnResults.get(choice.point.atSeq)?.assistantSeq !== choice.point.assistantSeq) return;
    const generation = this.conversationGeneration;
    const sourceId = source.sessionId;
    const atSeq = choice.point.atSeq;
    this.forkChoice = undefined;
    this.sessionNotice = '';
    let receiptId: string | undefined;
    void this.setForkRun(sourceId, { sourceId: sourceId, atSeq: atSeq, phase: 'submitting' });
    try {
      const branch = await gateway.fork(sourceId, atSeq, async id => {
        receiptId = id;
        if (this.gateway === gateway) {
          await this.setForkRun(sourceId, { sourceId: sourceId, atSeq: atSeq, receiptId: id, phase: 'submitting' });
        }
      });
      if (this.gateway === gateway) this.finishFork(source, branch, generation);
    } catch (error) {
      if (this.gateway !== gateway) return;
      if (error instanceof GatewayError && error.rejected) {
        await this.setForkRun(sourceId);
        if (this.active === source) this.sessionNotice = error.message;
      } else {
        await this.setForkRun(sourceId, { sourceId: sourceId, atSeq: atSeq, receiptId: receiptId, phase: 'unknown' });
      }
    }
  }

  private async verifyFork(): Promise<void> {
    const gateway = this.gateway;
    const source = this.active;
    const run = this.activeFork();
    if (!gateway || !source || run?.phase !== 'unknown') return;
    const generation = this.conversationGeneration;
    const sourceId = source.sessionId;
    void this.setForkRun(sourceId, { sourceId: sourceId, atSeq: run.atSeq, receiptId: run.receiptId, phase: 'checking' });
    try {
      const reply = run.receiptId ? await gateway.forkResult(run.receiptId, sourceId) : undefined;
      if (this.gateway !== gateway) return;
      if (reply?.phase === 'complete' && reply.sessionId) {
        this.finishFork(source, reply.sessionId, generation);
        return;
      }
      if (reply?.phase === 'rejected') {
        await this.setForkRun(sourceId);
        if (this.active === source) this.sessionNotice = '主机拒绝了分支请求。';
        return;
      }
    } catch {
      // Read failure does not authorize another submission.
    }
    if (this.gateway !== gateway) return;
    const checked = await this.refreshSessions(false);
    if (this.gateway === gateway) {
      await this.setForkRun(sourceId, { sourceId: sourceId, atSeq: run.atSeq, receiptId: run.receiptId,
        phase: 'unknown', checked: checked });
    }
  }

  private releaseFork(): void {
    const run = this.activeFork();
    if (run?.phase === 'unknown' && run.checked) void this.setForkRun(run.sourceId);
  }

  private closeSessionActions(): void {
    this.showSessionActions = false;
    this.sessionActionBusy = false;
    this.sessionActionUncertain = false;
    this.sessionActionFeedback = '';
    this.sessionActionReceipt = '';
  }

  private async verifySessionAction(): Promise<void> {
    const actionId = this.sessionActionReceipt;
    this.closeSessionActions();
    this.sessionNotice = '请核对主机上的会话状态。' + (actionId ? ' 操作编号 ' + actionId : '');
    await Promise.all([this.refreshSessions(), this.refreshHistory(false)]);
  }

  private async submitSessionAction(action: SessionAction, title: string): Promise<void> {
    const gateway = this.gateway;
    const session = this.active;
    if (!gateway || !session || this.isActiveRecord() || this.sessionActionBusy ||
      this.sessionActionUncertain || action === SessionAction.None) return;
    if (this.isActiveArchived() !== (action === SessionAction.Restore)) {
      this.sessionActionFeedback = '会话归档状态已变化，请返回后重新打开操作。';
      return;
    }
    if (action === SessionAction.Rename && (!title || title.length > 160)) return;
    const pins = this.pinnedIds;
    const changePin = action === SessionAction.Pin || action === SessionAction.Unpin;
    const pin = action === SessionAction.Pin;
    if (changePin && (!pins || pins.includes(session.sessionId) === pin)) {
      this.sessionActionFeedback = '置顶状态已变化，请返回后重新打开操作。';
      return;
    }

    this.sessionActionBusy = true;
    this.sessionActionFeedback = '';
    this.sessionActionReceipt = '';
    const sessionId = session.sessionId;
    const onReceipt = (id: string): void => {
      if (this.gateway === gateway && this.active === session) this.sessionActionReceipt = id;
    };
    try {
      if (action === SessionAction.Rename) {
        const name = await gateway.rename(sessionId, title, onReceipt);
        if (this.gateway !== gateway || this.active !== session) return;
        this.listGeneration++;
        this.sessions = this.sessions.map(item => item.sessionId === sessionId ? this.withTitle(item, name) : item);
        if (!this.sessions.some(item => item.sessionId === sessionId)) this.active = this.withTitle(session, name);
        this.sessionNotice = '';
      } else if (action === SessionAction.Stop) {
        await gateway.stop(sessionId, onReceipt);
        if (this.gateway !== gateway || this.active !== session) return;
        this.sessionNotice = '已请求主机停止本轮。';
      } else if (changePin) {
        const pinRevision = this.pinRevision;
        const ids = await gateway.setPinned(sessionId, pin);
        if (this.gateway !== gateway || this.active !== session) return;
        if (pinRevision === this.pinRevision) {
          this.pinRevision++;
          this.pinnedIds = ids;
        }
        this.sessionNotice = '';
      } else {
        const archive = action === SessionAction.Archive;
        const ids = await gateway.archive(sessionId, archive, onReceipt);
        if (this.gateway !== gateway || this.active !== session) return;
        this.archiveRevision++;
        this.archivedIds = ids ?? [...this.archivedIds.filter(id => id !== sessionId), sessionId];
        this.archivesKnown = true;
        if (archive) {
          this.backToSessions(false);
          void this.refreshHandoff();
        }
        else this.sessionNotice = '会话已恢复。';
      }
      this.closeSessionActions();
      void this.refreshSessions();
    } catch (error) {
      if (this.gateway !== gateway || this.active !== session) return;
      if (error instanceof GatewayError && error.rejected) {
        this.sessionActionFeedback = error.message;
      } else {
        this.sessionActionUncertain = true;
        this.sessionActionFeedback = '操作结果待确认，请返回会话核对主机状态。';
      }
    } finally {
      if (this.gateway === gateway && this.active?.sessionId === sessionId) {
        this.sessionActionBusy = false;
        this.openTaskNotice();
      }
    }
  }

  private withTitle(session: Session, title: string): Session {
    return { sessionId: session.sessionId, title: title, name: session.name, workspace: session.workspace,
      cwd: session.cwd, workspaceId: session.workspaceId, createdAt: session.createdAt, updatedAt: session.updatedAt,
      running: session.running, projections: { asOfSeq: session.projections?.asOfSeq,
        values: { title: title, plan: session.projections?.values?.plan } } };
  }

  private planFor(sessionId: string): PlanProjection | undefined {
    const catalog = this.sessions.find(session => session.sessionId === sessionId);
    const session = catalog ?? (this.active?.sessionId === sessionId ? this.active : undefined);
    const event = this.planEvents.find(item => item.sessionId === sessionId);
    return observedPlan(session?.projections?.values?.plan, session?.projections?.asOfSeq, event);
  }

  private activePlan(): PlanProjection | undefined {
    return this.active ? this.planFor(this.active.sessionId) : undefined;
  }

  private activePlanChange(): PlanChange | undefined {
    return this.planChanges.find(item => item.sessionId === this.active?.sessionId);
  }

  private confirmPlanChanges(): void {
    const pending = this.planChanges.filter(item =>
      item.phase === 'sending' || !isObservedTarget(this.planFor(item.sessionId), item.target));
    if (pending.length !== this.planChanges.length) this.planChanges = pending;
  }

  private planChangeIsCurrent(gateway: Gateway, change: PlanChange): boolean {
    return this.gateway === gateway && this.planChanges.some(item => item.id === change.id);
  }

  private changePlanPhase(change: PlanChange, phase: PlanChangePhase): void {
    this.planChanges = this.planChanges.map(item => item.id === change.id ?
      { sessionId: change.sessionId, id: change.id, target: change.target, phase: phase } : item);
  }

  private removePlanChange(change: PlanChange): void {
    this.planChanges = this.planChanges.filter(item => item.id !== change.id);
  }

  private async togglePlanMode(): Promise<void> {
    const gateway = this.gateway;
    const session = this.active;
    const plan = this.activePlan();
    if (!gateway || !session || !plan || plan.pending || this.isActiveReadOnly() || this.activePlanChange() ||
      this.activeSlash()) return;
    this.planError = '';
    const change: PlanChange = { sessionId: session.sessionId, id: ++this.nextPlanChange,
      target: !plan.active, phase: 'sending' };
    this.planChanges = [...this.planChanges, change];
    try {
      await gateway.executePlanMode(change.sessionId, change.target);
      if (!this.planChangeIsCurrent(gateway, change)) return;
      this.changePlanPhase(change, 'awaiting');
      this.confirmPlanChanges();
      for (let attempt = 0; attempt < 5 && this.planChangeIsCurrent(gateway, change); attempt++) {
        await this.refreshSessions(false);
        if (this.planChangeIsCurrent(gateway, change)) await new Promise<void>(resolve => setTimeout(resolve, 1000));
      }
      if (this.planChangeIsCurrent(gateway, change)) this.changePlanPhase(change, 'unknown');
    } catch (error) {
      if (!this.planChangeIsCurrent(gateway, change)) return;
      if (isObservedTarget(this.planFor(change.sessionId), change.target)) {
        this.removePlanChange(change);
      } else if (error instanceof GatewayError && error.rejected) {
        this.removePlanChange(change);
        if (this.active?.sessionId === change.sessionId) {
          this.planError = [404, 405].includes(error.status) ? '当前主机未提供计划模式命令接口。' : error.message;
        }
      } else {
        this.changePlanPhase(change, 'unknown');
        void this.refreshSessions(false);
      }
    }
  }

  private applyPlanEvents(batch: EventBatch): void {
    const frames = [...(batch.baseline ?? []), ...batch.frames].filter(frame =>
      frame?.payload?.type === 'session/projection' && frame.payload.key === 'plan' && !!frame.payload.sessionId);
    if (!batch.reset && !frames.length) return;
    const current = new Map<string, PlanObservation>();
    if (!batch.reset) this.planEvents.forEach(item => current.set(item.sessionId, item));
    for (const frame of frames) {
      const payload = frame?.payload;
      const sessionId = payload?.sessionId;
      if (!payload || !sessionId) continue;
      const prior = current.get(sessionId);
      if (validSequence(prior?.seq) && (!validSequence(payload.seq) || (payload.seq ?? 0) < (prior?.seq ?? 0))) continue;
      current.set(sessionId, { sessionId: sessionId, seq: payload.seq, value: payload.value as PlanProjection | null | undefined });
    }
    this.planEvents = Array.from(current.values());
    if (!batch.reset) this.confirmPlanChanges();
  }

  private goalFor(sessionId: string): GoalProjection | undefined {
    const snapshot = this.sessions.find(session => session.sessionId === sessionId)?.projections;
    return newerGoal(readGoal(snapshot?.values?.goal), snapshot?.asOfSeq,
      this.goalEvents.find(event => event.sessionId === sessionId));
  }

  private applyGoalEvents(batch: EventBatch): void {
    const frames = [...(batch.baseline ?? []), ...batch.frames].filter(frame =>
      frame?.payload?.type === 'session/projection' && frame.payload.key === 'goal');
    if (!batch.reset && !frames.length) return;
    const current = new Map<string, GoalObservation>();
    if (!batch.reset) this.goalEvents.forEach(event => current.set(event.sessionId, event));
    for (const frame of frames) {
      const payload = frame.payload;
      const sessionId = payload?.sessionId;
      const projection = readGoal(payload?.value as GoalWire | null | undefined);
      if (!sessionId || !projection) continue;
      const prior = current.get(sessionId);
      if (validSequence(prior?.seq) && (!validSequence(payload.seq) || (payload.seq ?? 0) < (prior?.seq ?? 0))) continue;
      const previousGoal = prior?.projection.goal;
      const nextGoal = projection.goal;
      if (previousGoal && nextGoal && previousGoal.id === nextGoal.id && previousGoal.revision > nextGoal.revision) continue;
      current.set(sessionId, { sessionId: sessionId, seq: payload.seq, projection: projection });
    }
    this.goalEvents = Array.from(current.values());
    this.confirmGoalWrites();
  }

  private goalWriteFor(sessionId: string): GoalWrite | undefined {
    return this.goalWrites.find(write => write.sessionId === sessionId);
  }

  private setGoalWrite(sessionId: string, value?: GoalWrite): void {
    const others = this.goalWrites.filter(write => write.sessionId !== sessionId);
    this.goalWrites = value ? [...others, value] : others;
  }

  private confirmGoalWrites(): void {
    for (const write of this.goalWrites) {
      if (write.state === 'sending' || !goalOutcomeMatches(this.goalFor(write.sessionId), write.mutation, write.confirmedRef)) continue;
      this.setGoalWrite(write.sessionId);
      if (this.showGoals && this.active?.sessionId === write.sessionId) this.goalMessage = '主机已确认目标变更。';
    }
  }

  private async submitGoalMutation(mutation: GoalMutation): Promise<void> {
    const gateway = this.gateway;
    const sessionId = this.active?.sessionId;
    if (!gateway || !sessionId || this.isActiveReadOnly() || this.refreshingGoal || this.goalWriteFor(sessionId)) return;
    if (!canChangeGoal(this.goalFor(sessionId), mutation)) {
      this.goalMessage = '主机目标已变化，请核对当前内容后再操作。';
      return;
    }
    this.goalMessage = '';
    this.setGoalWrite(sessionId, { sessionId: sessionId, mutation: mutation, state: 'sending' });
    let operationId: string | undefined;
    let confirmedRef: GoalRef | undefined;
    try {
      confirmedRef = await gateway.mutateGoal(sessionId, mutation, id => {
        operationId = id;
        if (this.gateway === gateway) {
          this.setGoalWrite(sessionId, { sessionId: sessionId, mutation: mutation, state: 'sending', operationId: id });
        }
      });
      if (this.gateway !== gateway) return;
      this.setGoalWrite(sessionId, { sessionId: sessionId, mutation: mutation, state: 'checking',
        operationId: operationId, confirmedRef: confirmedRef });
      this.confirmGoalWrites();
      for (let read = 0; read < 3 && this.gateway === gateway && this.goalWriteFor(sessionId); read++) {
        if (read > 0) await new Promise<void>(resolve => setTimeout(resolve, 500));
        if (this.gateway === gateway && this.goalWriteFor(sessionId)) await this.refreshSessions(false);
      }
    } catch (error) {
      if (this.gateway !== gateway) return;
      if (error instanceof GatewayError && error.rejected) {
        this.setGoalWrite(sessionId);
        if (this.showGoals && this.active?.sessionId === sessionId) this.goalMessage = error.message;
        void this.refreshSessions(false);
        return;
      }
    }
    if (this.gateway === gateway && this.goalWriteFor(sessionId)) {
      this.setGoalWrite(sessionId, { sessionId: sessionId, mutation: mutation, state: 'unknown',
        operationId: operationId, confirmedRef: confirmedRef });
      this.confirmGoalWrites();
    }
  }

  private async refreshGoalPage(): Promise<void> {
    const gateway = this.gateway;
    const sessionId = this.active?.sessionId;
    if (!gateway || !sessionId || this.refreshingGoal) return;
    this.refreshingGoal = true;
    this.goalMessage = '';
    const refreshed = await this.refreshSessions(false);
    if (this.gateway !== gateway || this.active?.sessionId !== sessionId) return;
    this.refreshingGoal = false;
    if (!refreshed) {
      if (this.showGoals) this.goalMessage = '暂时无法刷新主机目标。';
      return;
    }
    const write = this.goalWriteFor(sessionId);
    if (write?.state === 'unknown') {
      this.setGoalWrite(sessionId, { sessionId: sessionId, mutation: write.mutation, state: 'unknown',
        operationId: write.operationId, confirmedRef: write.confirmedRef, refreshed: true });
    }
  }

  private releaseGoal(): void {
    const sessionId = this.active?.sessionId;
    const write = sessionId ? this.goalWriteFor(sessionId) : undefined;
    if (!sessionId || write?.state !== 'unknown' || !write.refreshed) return;
    this.setGoalWrite(sessionId);
    this.goalMessage = '';
  }

  private closeGoals(): void {
    this.showGoals = false;
    this.goalMessage = '';
    this.openPendingNotice();
    this.openTaskNotice();
  }

  private setQueueRisk(gateway: Gateway, sessionId: string, risk?: QueueRisk): void {
    if (this.gateway !== gateway) return;
    const others = this.queueRisks.filter(item => item.sessionId !== sessionId);
    this.queueRisks = risk ? [...others, risk] : others;
  }

  private closeQueue(): void {
    this.showQueue = false;
    this.openPendingNotice();
    this.openTaskNotice();
  }

  private applyQueueEvents(batch: EventBatch): void {
    const frames = [...(batch.baseline ?? []), ...batch.frames].filter(frame => frame?.payload?.type === 'session/queue');
    if (!batch.reset && !frames.length) return;
    const current = new Map<string, QueueObservation>();
    if (!batch.reset) this.queueFeed.sessions.forEach(row => current.set(row.sessionId, row));
    for (const frame of frames) {
      const payload = frame.payload;
      const sessionId = payload?.sessionId;
      const queue = readQueue(payload?.items, payload?.seq);
      if (!sessionId || !queue) continue;
      const sequence = current.get(sessionId)?.sequence;
      if (queueIsOlder(queue, sequence)) continue;
      current.set(sessionId, { sessionId: sessionId, queue: queue, sequence: queue.seq ?? sequence });
    }
    this.queueFeed = { epoch: this.queueFeed.epoch + (batch.reset ? 1 : 0), sessions: Array.from(current.values()) };
  }

  private openFiles(path: string = ''): void {
    this.deliveredFile = undefined;
    this.filesPath = path;
    this.showFiles = true;
    this.primaryTab = 'files';
  }

  private openDeliveredFile(seq: number, file: DeliveredFile): void {
    const session = this.active;
    const card = this.deliveryCards.get(seq);
    if (!this.gateway || !session || this.showFiles ||
      !card?.files.some(item => item.index === file.index && item.path === file.path)) return;
    const cwd = deliveryDirectory(seq, this.findListedSession(session.sessionId)?.cwd ?? session.cwd ?? '',
      Array.from(this.deliveryDirectories.values()));
    const target = deliveryTarget(file.path, cwd);
    if (!target) {
      this.sessionNotice = '暂时无法确认此交付文件的主机路径。';
      return;
    }
    this.sessionNotice = '';
    this.deliveryAnchorIndex = this.chatFirstVisible;
    this.deliveredFile = target;
    this.filesPath = '';
    this.showFiles = true;
    this.primaryTab = 'files';
  }

  private closeFiles(): void {
    const restore = this.deliveredFile !== undefined;
    const session = this.active;
    this.showFileInbox = false;
    this.showFiles = false;
    this.primaryTab = 'sessions';
    this.filesPath = '';
    this.deliveredFile = undefined;
    this.openPendingNotice();
    this.openTaskNotice();
    if (restore && session) this.restoreChatPosition(session, this.deliveryAnchorIndex);
  }

  // 底部 Tab / 宽屏入口栏切换。文件入口需要重新确定起始目录，其余入口保留各自页面状态。
  private selectPrimaryTab(entry: PrimaryEntry): void {
    if (this.primaryTab === entry) return;
    const leavingFiles = this.primaryTab === 'files';
    this.primaryTab = entry;
    this.showFileInbox = false;
    this.showFiles = entry === 'files';
    this.filesPath = '';
    this.deliveredFile = undefined;
    // 离开文件入口等同于关闭它：补投被文件页挡住的待处理与任务提醒。
    if (leavingFiles) {
      this.openPendingNotice();
      this.openTaskNotice();
    }
    // 会话内容会随入口切换重建，回到会话入口时按离开前的位置恢复。
    if (entry === 'sessions' && this.active) this.restoreChatPosition(this.active, this.chatFirstVisible);
  }

  // 入口切换动效：状态变更仍交给 selectPrimaryTab，动画只在 UI 入口包一层，保持该方法可被 Node 测试直接执行。
  private switchPrimaryTab(entry: PrimaryEntry): void {
    if (this.primaryTab === entry) return;
    this.getUIContext().animateTo({ duration: 200, curve: Curve.EaseOut }, () => this.selectPrimaryTab(entry));
  }

  // 侧栏开合：animateTo 同时驱动「图标栏 + 内容面板」整体 translate 与遮罩透明度；
  // 关闭后等动画结束再卸载抽屉（期间保留当前面板，滑出时不会突然变窄）。
  private openSidebar(): void {
    if (this.sidebarOpen) return;
    if (this.sidebarTimer !== -1) {
      clearTimeout(this.sidebarTimer);
      this.sidebarTimer = -1;
    }
    // 与 Web 的 openGroupDrawer 一致：打开时只出图标栏，内容面板留给用户点选。
    this.sidebarPanelKey = '';
    this.sidebarShift = -1;
    this.sidebarShade = 0;
    this.sidebarOpen = true;
    this.getUIContext().animateTo({ duration: 200, curve: Curve.EaseOut }, () => {
      this.sidebarShift = 0;
      this.sidebarShade = 1;
    });
  }

  private closeSidebar(): void {
    if (!this.sidebarOpen) return;
    if (this.sidebarTimer !== -1) clearTimeout(this.sidebarTimer);
    this.getUIContext().animateTo({ duration: 200, curve: Curve.EaseOut }, () => {
      this.sidebarShift = -1;
      this.sidebarShade = 0;
    });
    this.sidebarTimer = setTimeout(() => {
      this.sidebarTimer = -1;
      if (this.sidebarShift < 0) {
        this.sidebarOpen = false;
        this.sidebarPanelKey = '';
      }
    }, 220);
  }

  // 图标栏点选：同一图标再点一次收起面板（对齐 Web 的 toggle）；「关闭」直接关抽屉。
  private openSidebarPanel(key: SidebarRailKey): void {
    if (key === 'close') {
      this.closeSidebar();
      return;
    }
    if (this.sidebarPanelKey === key) {
      this.collapseSidebarPanel();
      return;
    }
    this.sidebarPanelKey = key;
    if (key === 'version') void this.readGatewayVersion();
  }

  // 面板标题栏的「‹ 收起」只收右侧内容面板，图标栏保留（对齐 Web 的 group-drawer-collapse）。
  private collapseSidebarPanel(): void {
    this.sidebarPanelKey = '';
  }

  private sidebarPanelTitle(): string {
    switch (this.sidebarPanelKey) {
      case 'new': return '新建会话';
      case 'search': return '搜索会话';
      case 'recent': return '最近会话';
      case 'files': return '主机文件';
      case 'operations': return '待处理与回执';
      case 'plugins': return '插件';
      case 'groups': return '主机与分组';
      case 'settings': return '设置';
      case 'version': return '版本与关于';
      default: return '';
    }
  }

  private sidebarRailSelected(rail: SidebarRailDef): boolean {
    return rail.key !== 'close' && this.sidebarPanelKey === rail.key;
  }

  private sidebarRailMiddle(): SidebarRailDef[] {
    return SIDEBAR_RAIL.slice(1, SIDEBAR_RAIL.length - 1);
  }

  // 待处理角标：超过 99 折成 99+，避免图标上压出长数字。
  private pendingCountLabel(): string {
    const count = this.pendingRequests.length;
    return count > 99 ? '99+' : String(count);
  }

  private pendingKindLabel(kind: string): string {
    if (kind === 'approval') return '审批';
    if (kind === 'question') return '主机提问';
    return '待处理';
  }

  // 「最近」面板：过滤子代理与已归档会话，按更新时间倒序取前 N 条。
  private sidebarRecentSessions(): Session[] {
    const archived = new Set(this.archivedIds);
    return this.listedSessions()
      .filter((session: Session): boolean => session.origin !== 'subagent' && !archived.has(session.sessionId))
      .sort((a: Session, b: Session): number =>
        sessionTime(b.updatedAt ?? b.createdAt) - sessionTime(a.updatedAt ?? a.createdAt))
      .slice(0, SIDEBAR_RECENT_LIMIT);
  }

  private sidebarSessionMeta(session: Session): string {
    const workspace = this.catalogWorkspaces.find((item: Workspace): boolean =>
      item.workspaceId === session.workspaceId || (item.sessionIds ?? []).includes(session.sessionId));
    const where = (workspace?.title ?? '').trim() || this.pathTail(session.cwd ?? '');
    const when = sessionTimeLabel(session.updatedAt ?? session.createdAt);
    if (where && when) return where + ' · ' + when;
    return where || when;
  }

  private pathTail(path: string): string {
    const parts = path.split(/[\\/]/).filter((part: string): boolean => part !== '');
    return parts.length > 0 ? parts[parts.length - 1] : '';
  }

  // 「操作」面板：与 Web 的 GROUP_DRAWER_PREVIEW_LIMIT 一样只预览前几条。
  private sidebarPending(): PendingRequest[] {
    return this.pendingRequests.slice(0, SIDEBAR_PENDING_LIMIT);
  }

  // 当前主机的显示名：优先用户起的别名，其次最近地址。
  private hostTitle(): string {
    const pc = this.computerList().find(item => item.active);
    if (pc) return pc.name;
    const host = this.profiles.find((profile: HostProfile): boolean => profile.id === this.activeHostId);
    const named = (host?.note || host?.computerName || '').trim();
    if (named) return named;
    return (host?.lastAddress ?? this.address).trim() || '未连接主机';
  }


  private pluginsEntryUsable(): boolean {
    const entry = moreEntryByKey('plugins');
    return entry !== undefined && this.moreEntryUsable(entry);
  }

  private gatewayVersionText(): string {
    if (!this.connected) return '未连接';
    if (this.gatewayVersion) return this.gatewayVersion;
    return this.gatewayVersionRead ? '未知' : '读取中…';
  }

  // 「版本」面板：本机 HAP 版本同步读取（失败时留空，面板显示占位）；网关版本按需读一次。
  private readAppVersion(): void {
    try {
      const bundle = bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT);
      this.appVersion = bundle.versionName;
    } catch (_error) {
      this.appVersion = '';
    }
  }

  private async readGatewayVersion(): Promise<void> {
    const gateway = this.gateway;
    // 每次连接只读一次；旧网关不返回版本时显示「未知」，不重复打 /health。
    if (!gateway || this.gatewayVersion !== '' || this.gatewayVersionRead) return;
    const status = await gateway.connectionStatus();
    if (this.gateway !== gateway) return;
    this.gatewayVersion = status.version ?? '';
    this.gatewayVersionRead = true;
  }

  // 侧栏条目分发：先收起抽屉，再走既有入口方法，避免同一次点击里两套浮层叠在一起。
  private openSidebarEntry(key: SidebarEntryKey): void {
    this.closeSidebar();
    switch (key) {
      case 'session_search':
        this.openSearch();
        return;
      case 'pending':
        this.openPending();
        return;
      case 'archived':
        this.showArchived = !this.showArchived;
        return;
      case 'host_files':
        this.openFiles();
        return;
      case 'insights':
        this.openHostInsights();
        return;
      case 'model_providers':
        this.showModelProviders = true;
        return;
      case 'schedule':
        this.openMoreEntry('schedule');
        return;
      case 'connection':
        this.openMoreEntry('connection');
        return;
      case 'send_preferences':
        this.showSendPreferences = !this.showSendPreferences;
        return;
      case 'clear_cache':
        this.clearHistoryCache();
        return;
      case 'appearance':
        this.openAppearance();
        return;
      case 'notifications':
        this.openMoreEntry('notifications');
        return;
      case 'about':
        this.openMoreEntry('about');
        return;
      default:
        return;
    }
  }

  // 侧栏行沿用原会话首页按钮的可用性判据：发送中禁用只读查询，归档未知时禁用切换。
  private sidebarEntryUsable(entry: SidebarEntryDef): boolean {
    switch (entry.key) {
      case 'session_search':
      case 'insights':
        return !this.sending && !this.sendUncertain;
      case 'model_providers':
        return this.gateway !== undefined && !this.sending && !this.sendUncertain;
      case 'schedule':
        return this.gateway !== undefined && !this.sending && !this.sendUncertain;
      case 'archived':
        return this.archivesKnown;
      default:
        return true;
    }
  }

  // 条目文案随状态变化：归档行显示要去哪一侧，清缓存行在第二次点击前提示「确认」。
  private sidebarEntryLabel(entry: SidebarEntryDef): string {
    if (entry.key === 'archived') return this.showArchived ? '日常会话' : entry.label;
    if (entry.key === 'clear_cache' && this.cacheClearArmed) return '确认清理历史缓存';
    return entry.label;
  }

  private sidebarEntryHint(entry: SidebarEntryDef): string {
    if (entry.key === 'clear_cache' && this.cacheClearArmed) return '再次点击才会删除本机会话历史';
    // 实时同步状态原先挂在会话首页的连接按钮上，收进侧栏后跟随「连接与健康」一行显示。
    if (entry.key === 'connection' && this.syncText) return this.syncText + ' · ' + entry.hint;
    return entry.hint;
  }

  private moreEntryUsable(entry: MoreEntryDef): boolean {
    const context: MoreEntryContext = { connected: this.connected && this.gateway !== undefined,
      hostReady: this.activeHostId !== '', sending: this.sending || this.sendUncertain };
    return moreEntryEnabled(entry, context);
  }

  // 更多页行内图标：全部取本机 SDK sys.symbol 里真实存在的名字。
  // 语义上想用的 desktopcomputer / chart_bar / clock_arrow_circlepath / bubble_left_and_bubble_right
  // 在当前 SDK 里没有，改用 desktop / doc_text / clock / text_bubble_left_2；
  // tests/harmonyos-nav3.test.js 会读 SDK 符号表逐个核对。
  private moreEntrySymbol(key: string): string {
    switch (key) {
      case 'connection':
        return 'desktop';
      case 'usage':
        return 'doc_text';
      case 'workspace':
        return 'folder_badge_plus';
      case 'schedule':
        return 'clock';
      case 'plugins':
        return 'square_grid_2x2';
      case 'community':
        return 'text_bubble_left_2';
      case 'notifications':
        return 'bell';
      case 'about':
        return 'info_circle';
      case 'appearance':
        return 'paintbrush';
      case 'operations':
        return 'doc_text';
      default:
        return '';
    }
  }

  // 更多页沿用收敛前的页面与路由，只把入口收拢到一处。
  private openMoreEntry(key: MoreEntryKey): void {
    switch (key) {
      case 'connection':
        this.openConnectionStatus();
        return;
      case 'usage':
        if (this.gateway) this.showUsage = true;
        return;
      case 'workspace':
        this.openWorkspaceManager();
        return;
      case 'schedule':
        this.openSchedule();
        return;
      case 'plugins':
        this.openPlugins();
        return;
      case 'community':
        if (this.gateway) this.showCommunity = true;
        return;
      case 'notifications':
        this.openNotificationSettings();
        return;
      case 'appearance':
        this.openAppearance();
        return;
      case 'operations':
        this.openOperationReceipts();
        return;
      case 'about':
        this.showAbout = true;
        return;
      default:
        return;
    }
  }

  private async openCreate(parent: string = ''): Promise<void> {
    const gateway = this.gateway;
    if (!gateway || this.showCreate) return;
    const generation = ++this.createGeneration;
    this.folderParent = parent;
    this.folderName = '';
    this.folderCreated = '';
    this.folderUnconfirmed = false;
    this.showCreate = true;
    this.createBusy = true;
    this.errorText = '';
    this.workspaces = [];
    this.presets = [];
    this.selectedWorkspace = '';
    this.selectedPreset = '';
    try {
      const workspaces = await gateway.workspaces();
      if (this.gateway !== gateway || generation !== this.createGeneration) return;
      this.workspaces = workspaces;
      this.selectedWorkspace = parent ? '' : workspaces[0]?.workspaceId ?? '';
      try {
        const presets = await gateway.presets();
        if (this.gateway === gateway && generation === this.createGeneration) this.presets = presets;
      } catch {
        // Hosts without a preset catalog still choose their own default.
      }
    } catch (error) {
      if (this.gateway === gateway && generation === this.createGeneration) {
        this.errorText = error instanceof GatewayError ? error.message : '无法读取主机工作区。';
      }
    } finally {
      if (this.gateway === gateway && generation === this.createGeneration) {
        this.createBusy = false;
        this.openTaskNotice();
      }
    }
  }

  private closeCreate(): void {
    if (this.createBusy) return;
    this.createGeneration++;
    this.showCreate = false;
    this.errorText = '';
    if (this.createUnknown) void this.refreshSessions();
  }

  private async createSession(): Promise<void> {
    const gateway = this.gateway;
    if (!gateway || (!this.selectedWorkspace && !this.folderParent) || this.createBusy || this.createUnknown ||
      this.folderUnconfirmed) return;
    const generation = this.createGeneration;
    const hostId = this.activeHostId;
    let operationId = '';
    this.createBusy = true;
    this.errorText = '';
    this.createReceiptId = '';
    try {
      if (this.folderParent && !this.selectedWorkspace) {
        try {
          if (!this.folderCreated) {
            const path = await gateway.createDirectory(this.folderParent, this.folderName);
            if (this.gateway !== gateway || generation !== this.createGeneration) return;
            this.folderCreated = path;
          }
          const created = await gateway.mutateWorkspace({ action: 'create', value: this.folderCreated }, () => {});
          if (this.gateway !== gateway || generation !== this.createGeneration) return;
          if (!created) throw new GatewayError('需核对工作区登记结果。');
          this.selectedWorkspace = created;
          this.workspaceFilter = created;
          void this.refreshWorkspaceRegistry();
        } catch (err) {
          if (this.gateway !== gateway || generation !== this.createGeneration) return;
          this.folderUnconfirmed = !(err instanceof GatewayError && err.rejected);
          this.errorText = (this.folderCreated ? '文件夹已创建，工作区登记未确认。' : '') +
            (this.folderUnconfirmed ? '请先核对文件和工作区列表，未自动重试。' :
              err instanceof GatewayError ? err.message : '无法创建工作区。');
          return;
        }
      }
      const session = await gateway.create(this.selectedWorkspace, this.selectedPreset, async (id: string): Promise<void> => {
        operationId = id;
        // 与发送一致：先把操作编号落盘，Gateway.write 再 POST 一次；结果不明只查询。
        await this.recordOperationStart(hostId, '', 'session.create',
          operationIntent('session.create', '', JSON.stringify({ workspaceId: this.selectedWorkspace,
            preset: this.selectedPreset })), id);
        if (this.gateway === gateway && generation === this.createGeneration) this.createReceiptId = id;
      });
      if (operationId) this.settleOperationReceipt(hostId, operationId, { phase: 'completed' });
      if (this.gateway !== gateway || generation !== this.createGeneration) return;
      this.createReceiptId = '';
      this.showCreate = false;
      this.sessions = [session, ...this.sessions.filter(item => item.sessionId !== session.sessionId)];
      this.openSession(session);
      void this.refreshSessions();
    } catch (error) {
      const rejected = error instanceof GatewayError && error.rejected;
      const failure = error instanceof GatewayError ? error.message : '';
      if (operationId) {
        this.settleOperationReceipt(hostId, operationId, rejected ?
          { phase: 'failed', detail: failure || '主机拒绝了这次新建。' } :
          { phase: 'unknown', detail: failure || '暂时无法确认新建会话的结果。' });
      }
      if (this.gateway !== gateway || generation !== this.createGeneration) return;
      this.createUnknown = !rejected;
      this.errorText = this.createUnknown ? '操作可能已生效，请先核对会话列表；不会自动重发。' :
        (error instanceof GatewayError ? error.message : '无法创建会话。');
      if (!this.createUnknown) this.createReceiptId = '';
    } finally {
      if (this.gateway === gateway && generation === this.createGeneration) {
        this.createBusy = false;
        this.openTaskNotice();
      }
    }
  }

  private saveReviews(rows: ReviewRow[]): void {
    const id = this.activeHostId;
    const store = this.store;
    if (rows === this.reviewRows || !id || !store) return;
    this.reviewRows = rows;
    this.reviewWrites = this.reviewWrites.then(() => store.saveReviews(id, rows)).catch(() => {
      if (this.activeHostId === id) this.pendingFeedback = '审批记录暂时只能保留在内存中。';
    });
  }

  private visibleReviews(): ReviewRow[] {
    return this.reviewRows.filter(row => !this.pendingSession || row.sessionId === this.pendingSession);
  }

  private summaryKey(request: PendingRequest): string {
    return JSON.stringify([request.sessionId, request.approvalId, request.callId, request.rpcId, request.reviewReason]);
  }

  private summaryText(request: PendingRequest): string {
    if (!this.summaryRevision) return '';
    return this.summaries.get(this.summaryKey(request)) ?? '';
  }

  private async generateSummary(request: PendingRequest): Promise<void> {
    const gateway = this.gateway;
    const key = this.summaryKey(request);
    const current = (): boolean => this.gateway === gateway && this.pendingRequests.some(item => this.summaryKey(item) === key);
    if (!gateway || !this.showPending || this.selectedPending !== request.key || !request.approvalId ||
      this.summaryConfirm !== key || !canSummarize(request.reviewReason) || !current() || this.summaries.has(key)) return;
    this.summaryConfirm = '';
    this.summaries.set(key, '正在生成，仍可按原始请求决定。');
    this.summaryRevision++;
    try {
      const result = await gateway.reviewSummary(request.sessionId, request.approvalId, request.callId);
      if (current()) this.summaries.set(key, 'AI 中文摘要（仅供参考）· ' + result);
    } catch {
      if (current()) this.summaries.set(key, '未生成摘要，可能已消耗额度。请按原始请求决定，不会自动重试。');
    } finally {
      if (current()) this.summaryRevision++;
    }
  }

  private openPending(sessionId: string = ''): void {
    this.reviewTab = 'all';
    this.summaryConfirm = '';
    this.selectedPending = '';
    this.pendingFeedback = '';
    this.errorText = '';
    this.showPending = true;
    this.pendingSession = sessionId;
    const requests = this.visiblePending();
    if (requests.length === 1) this.selectedPending = requests[0].key;
  }

  private visiblePending(): PendingRequest[] {
    return this.pendingRequests.filter(item => (!this.pendingSession || item.sessionId === this.pendingSession) &&
      (this.reviewTab === 'all' || this.reviewTab === item.kind));
  }

  private closePending(): void {
    if (this.pendingBusy) return;
    this.summaryConfirm = '';
    if (this.selectedPending) this.selectedPending = '';
    else this.showPending = false;
    this.errorText = '';
  }

  private async submitPending(request: PendingRequest, value: PendingResponse): Promise<void> {
    const gateway = this.gateway;
    if (!gateway || this.pendingBusy) return;
    const current = this.pendingRequests.find(item =>
      item.key === request.key && item.rpcId === request.rpcId && item.sessionId === request.sessionId);
    if (!current) return;
    const revision = planRevision(current.questions);
    if (revision !== planRevision(request.questions) || (revision && (this.archivedIds.includes(request.sessionId) ||
      !validPlanAnswers(current.questions, value.answer?.answers ?? [])))) {
      this.errorText = '计划或可用选项已变化，请核对当前请求。';
      return;
    }
    this.pendingBusy = true;
    this.errorText = '';
    try {
      const accepted = await gateway.respond(request.rpcId, value);
      if (this.gateway !== gateway) return;
      if (request.approvalId) {
        this.summaries.delete(this.summaryKey(request));
        if (accepted) this.saveReviews(addReview(this.reviewRows, request.sessionId, 'approval/resolved',
          { approvalId: request.approvalId, outcome: value.outcome }));
      }
      this.pendingRequests = this.pendingRequests.filter(item => item.key !== request.key || item.rpcId !== request.rpcId);
      this.notices?.update(this.activeHostId, [], this.pendingRequests);
      if (this.pendingNoticeBaseline) void this.recordPendingNoticeCheckpoint();
      this.selectedPending = '';
      this.pendingFeedback = accepted ? '主机已接收处理结果。' : '主机已不再等待此请求。';
      if (this.active?.sessionId === request.sessionId) void this.refreshHistory(false);
    } catch (error) {
      if (this.gateway === gateway) this.errorText = error instanceof GatewayError ? error.message : '未能确认处理结果。';
    } finally {
      if (this.gateway === gateway) {
        this.pendingBusy = false;
        this.openPendingNotice();
        this.openTaskNotice();
      }
    }
  }

  private answer(request: PendingRequest, answers: QuestionAnswer[]): void {
    if (answers.length > 0) void this.submitPending(request, { sessionId: request.sessionId, answer: { answers: answers } });
  }

  private decide(request: PendingRequest, allow: boolean): void {
    void this.submitPending(request, {
      sessionId: request.sessionId, approvalId: request.approvalId, outcome: allow ? 'allowed-once' : 'rejected'
    });
  }

  private applyPending(batch: EventBatch): void {
    const snapshot = batch.reset && Array.isArray(batch.baseline) ? batch.baseline : batch.frames;
    const frames = snapshot.filter(frame => {
      const type = frame?.payload?.type;
      return type === 'approval/requested' || type === 'question/requested' ||
        type === 'approval/resolved' || type === 'question/resolved';
    });
    if (!batch.reset && frames.length === 0) return;
    const previous = this.pendingRequests;
    this.pendingRequests = updatePending(batch.reset ? [] : this.pendingRequests, frames);
    if (batch.reset) this.pendingNoticeBaseline = batch.pendingSnapshot === true;
    const incoming = batch.live || batch.pendingSnapshot ? updatePending([], frames.filter(frame => frame.payload?.replay !== true)) : [];
    this.notices?.update(this.activeHostId, previous, this.pendingRequests, !batch.reset && batch.live ? incoming : []);
    if (this.pendingNoticeBaseline && (batch.pendingSnapshot || batch.live)) {
      const hostId = this.activeHostId;
      const connection = this.connectionGeneration;
      const caughtUp = batch.pendingSnapshot ? recoverPendingNotices(this.pendingNoticeSnapshot, hostId, incoming) : [];
      const write = this.recordPendingNoticeCheckpoint(batch.pendingSnapshot === true);
      if (caughtUp.length) void write.then(saved => {
        if (saved && connection === this.connectionGeneration && this.visible && this.activeHostId === hostId) {
          this.notices?.update(hostId, previous, this.pendingRequests, caughtUp);
        }
      });
    }
    if (!this.pendingBusy && this.selectedPending && !this.pendingRequests.some(item => item.key === this.selectedPending)) {
      this.selectedPending = '';
      this.pendingFeedback = '主机已处理或取消该请求。';
    }
    if (batch.reset) this.pendingReady = true;
    this.openPendingNotice();
  }

  private recordPendingNoticeCheckpoint(refreshTime: boolean = false): Promise<boolean> {
    const store = this.store;
    const hostId = this.activeHostId;
    if (!store || !hostId) return Promise.resolve(false);
    const latest = pendingNoticeCheckpoint(hostId, this.pendingRequests);
    const previous = this.pendingNoticeSnapshot;
    if (!latest && !previous) return Promise.resolve(false);
    if (!refreshTime && latest && previous?.hostId === hostId &&
      JSON.stringify(latest.identities) === JSON.stringify(previous.identities)) return Promise.resolve(true);
    this.pendingNoticeSnapshot = latest;
    const write = this.pendingNoticeWrites.then(() => store.savePendingNoticeCheckpoint(hostId, latest));
    this.pendingNoticeWrites = write.catch(() => {});
    return write.then(() => latest !== undefined, () => {
      if (this.pendingNoticeSnapshot === latest) this.pendingNoticeSnapshot = undefined;
      return false;
    });
  }

  /* ----------------------------------------------------------------------- */
  /* 长历史窗口化：行索引、增量通知与尾部流式行                                */
  /* ----------------------------------------------------------------------- */

  /** List 里数据行之前固定项的数量（「对话」分区头 + 较早消息按钮）。 */
  private chatListPrefix(): number {
    let prefix = this.chatRowCount > 0 ? 1 : 0;
    if (this.hasOlder) prefix += 1;
    return prefix;
  }

  /** 按 seq 二分查找消息（数据源 getData 只拿引用，不复制消息）。 */
  private messageBySeq(seq: number): Message | undefined {
    const messages = this.chatMessages;
    let low = 0;
    let high = messages.length - 1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const value = messages[middle];
      if (value.seq === seq) return value;
      if (value.seq < seq) low = middle + 1;
      else high = middle - 1;
    }
    return undefined;
  }

  /**
   * 消息行的内容签名：工具结果、搜索命中与「查看改动」都可独立刷新该行。
   * 键值不含签名，所以刷新走 CHANGE，不会重建组件实例。
   */
  private messageRowStamp(message: Message): string {
    const tool = this.toolSignature(message) + '|tools:' + this.chatPrefs.showTools + '|reasoning:' + message.reasoning.length;
    if (message.seq === this.searchHitSeq) return tool + '|hit';
    if (this.changesByReply.has(message.seq)) return tool + '|changes';
    return tool;
  }

  private chatRowEndings(): number[] {
    const endings: number[] = [];
    for (const seq of this.turnResults.keys()) endings.push(seq);
    for (const seq of this.failures.keys()) {
      if (!this.turnResults.has(seq)) endings.push(seq);
    }
    if (this.taskAnchorSeq > 0 && !endings.includes(this.taskAnchorSeq)) endings.push(this.taskAnchorSeq);
    return endings;
  }

  /**
   * 由当前状态重建历史行索引，只在历史刷新时调用。
   * 流式预览不在数据源里：它作为 LazyForEach 之后的两条尾部列表项渲染，
   * 文本增长只会刷新这两项，历史数据源不收到通知。
   */
  private refreshChatSpine(): HistoryRowRef[] {
    const seeds: HistoryRowSeed[] = [];
    for (const message of this.chatMessages) {
      if (!this.chatPrefs.showTools && message.toolCalls.length && !message.user && !message.reasoning &&
        !visibleAssistantMessage(message)) continue;
      seeds.push({ seq: message.seq, stamp: this.messageRowStamp(message) });
    }
    const rows = buildHistoryRows({ messages: seeds, endings: this.chatRowEndings(),
      deliveries: Array.from(this.deliveryCards.keys()) });
    this.chatSpine = rows;
    this.chatSpineSession = this.active?.sessionId ?? '';
    return rows;
  }

  /**
   * 合并窗口内的多次刷新为一次数据源通知（host/mux 高频刷新、流式 token）。
   * 首屏与向上翻页用 immediate，保证滚动锚点在行就位后再校正。
   */
  private queueChatRows(immediate: boolean = false): void {
    if (immediate) {
      this.chatRowSync.flushNow();
      return;
    }
    this.chatRowSync.request();
  }

  private flushChatRows(): void {
    const sessionId = this.active?.sessionId ?? '';
    if (!sessionId) {
      this.chatSource.reset('');
      if (this.chatRowCount !== 0) this.chatRowCount = 0;
      return;
    }
    const rows = this.chatSpineSession === sessionId ? this.chatSpine : [];
    const prefix = this.chatListPrefix();
    const firstVisible = this.chatFirstVisible;
    const anchorRef = rows.length > 0 ? this.chatSource.refAt(firstVisible > prefix ? firstVisible - prefix : 0) :
      undefined;
    const anchorIdentity = anchorRef === undefined ? '' : historyRowIdentity(sessionId, anchorRef);
    const changes = this.chatSource.apply(sessionId, rows);
    if (this.chatRowCount !== rows.length) this.chatRowCount = rows.length;
    if (!anchorIdentity || changes.reload || changes.inserted.length === 0 || changes.removed.length > 0) return;
    const anchorIndex = this.chatSource.indexOfIdentity(anchorIdentity);
    if (anchorIndex < 0) return;
    const shifted = insertedRowsBefore(changes, anchorIndex);
    if (shifted <= 0) return;
    // 向上加载更早历史：行插在锚点之前，把同一行重新对齐到顶部，内容不跳。
    const target = this.chatListPrefix() + anchorIndex;
    const session = this.active;
    setTimeout((): void => {
      if (this.active === session && this.reviewTurn === undefined) {
        this.scroller.scrollToIndex(target, false, ScrollAlign.START);
      }
    }, 20);
  }

  /** 数据源 getData 的实体化：只做行包装，正文/结果从页面现有数据取引用。 */
  private materializeChatRow(row: HistoryRowRef): ChatRow {
    if (row.kind === ROW_KIND_MESSAGE) {
      return { key: '', seq: row.seq, kind: row.kind, message: this.messageBySeq(row.seq) };
    }
    if (row.kind === ROW_KIND_ENDING) {
      return { key: '', seq: row.seq, kind: row.kind, failure: this.failures.get(row.seq) };
    }
    if (row.kind === ROW_KIND_DELIVERY) {
      return { key: '', seq: row.seq, kind: row.kind, delivery: true };
    }
    return { key: '', seq: row.seq, kind: row.kind };
  }

  /** 搜索命中标记：仅刷新新旧命中两行（其余历史行不受影响）。 */
  private showSearchHit(seq: number): void {
    const previous = this.searchHitSeq;
    if (previous === seq) return;
    this.searchHitSeq = seq;
    for (const value of [previous, seq]) {
      if (value < 0) continue;
      const index = findHistoryRowIndex(this.chatSpine, value, ROW_KIND_MESSAGE);
      if (index < 0) continue;
      const message = this.messageBySeq(value);
      if (message !== undefined) this.chatSpine[index].stamp = this.messageRowStamp(message);
    }
    this.queueChatRows(true);
  }

  private applyHistory(page: HistoryPage, older: boolean, initial: boolean): void {
    if (!older) {
      const next = windowHistory(page.events);
      if (next.turn !== this.windowInfo.turn || next.app !== this.windowInfo.app) {
        this.windowOpen = false;
        this.windowHidden = false;
      }
      this.windowInfo = next;
    }
    if (!older && page.projections) {
      const mode = page.projections.values?.permissions?.currentValue;
      if (typeof mode === 'string') this.permissionMode = mode;
      this.continuation = mergeContinuation(this.continuation,
        continuationProjection(page.projections.asOfSeq, page.projections.values?.conversationContinuation));
    }
    const previousTail = historyTailSeq(this.chatSpine);
    const translationEvents: ReasoningTranslationEvent[] = [];
    const follow = !older && this.reviewTurn === undefined && !this.forkChoice &&
      !this.searchHistorySnippet && !this.showSearch && !this.showSubagents && !this.showPending &&
      !this.showSessionActions && !this.showPlanHistory &&
      !this.showFiles && !this.showModels && !this.showModelProviders && !this.showGoals && !this.showQueue && this.scroller.isAtEnd();
    const rows = new Map<number, Message>();
    this.messages.forEach(message => rows.set(message.seq, message));
    const toolRevision = this.toolResults.revision();
    // 先归档本页的 tool/result：结果事件排在 assistant/message 之后，先收一遍才能同页配对。
    for (const entry of page.events) {
      const event = entry?.event;
      if (event?.type === 'tool/result') this.toolResults.add(event);
    }
    let floor: number | undefined = undefined;
    let ceiling: number | undefined = undefined;
    const markers: BranchMarker[] = [];
    const changes: TurnChange[] = [];
    let reviews = this.reviewRows;
    let receivedDelivery = false;
    for (const entry of page.events) {
      const event = entry?.event;
      if (!event || !Number.isSafeInteger(event.seq)) continue;
      if (this.active && (event.type === 'approval/asked' || event.type === 'approval/decided' || event.type === 'tool/result')) {
        reviews = collectReview(reviews, this.active.sessionId, event.type, event.data, event.time, event.seq);
      }
      floor = floor === undefined ? event.seq : Math.min(floor, event.seq);
      ceiling = ceiling === undefined ? event.seq : Math.max(ceiling, event.seq);
      if (event.type === 'plugin:translator/request' || event.type === 'plugin:translator/result') {
        translationEvents.push({ type: event.type, seq: event.seq, data: event.data });
      }
      this.planLog.add(event);
      const message = toMessage(event, this.toolResults);
      if (message) rows.set(message.seq, message);
      const failure = turnFailure(event.type, event.seq, event.data?.reason);
      if (failure) this.failures.set(event.seq, failure);
      const change = turnChange(event.type, event.seq, event.data?.turn);
      if (change) changes.push(change);
      const delivery = deliveryNotice(event.type, event.seq, event.data?.turn, event.data?.callId, event.data?.files);
      if (delivery) {
        this.deliveryLog.set(delivery.seq, delivery);
        receivedDelivery = true;
      }
      if (event.type === 'working-directory/change' && typeof event.data?.cwd === 'string' && event.data.cwd) {
        this.deliveryDirectories.set(event.seq, { seq: event.seq, path: event.data.cwd });
      }
      const source = event.data?.source ?? event.data?.message?.source;
      if (event.seq >= 0 && (event.type === 'turn/start' || event.type === 'turn/end' || event.type === 'assistant/message' ||
        (event.type === 'user/message' && (!source?.kind || source.kind === 'user')))) {
        const turn = event.data?.turn;
        markers.push({ seq: event.seq, type: event.type, turn: Number.isSafeInteger(turn) ? turn : undefined,
          visibleAssistant: event.type === 'assistant/message' && visibleAssistantMessage(message),
          hasText: event.type === 'assistant/message' && !!message?.text.trim(), usage: event.data?.usage, time: event.time });
      }
    }
    this.saveReviews(reviews);
    if (translationEvents.length) this.reasoningTranslation?.observe(this.active?.sessionId ?? '', translationEvents);
    this.turnBranches.add(markers, floor, ceiling, older ? this.oldestSeq : undefined);
    const results = this.turnBranches.results();
    this.turnResults = new Map(results.map(result => [result.atSeq, result]));
    this.messages = Array.from(rows.values()).sort((left, right) => left.seq - right.seq);
    // 旧页里的消息可能在新的一页才等到工具结果：只重建结果签名变化的那几条消息。
    if (this.toolResults.revision() !== toolRevision) {
      this.messages = this.messages.map((message): Message => {
        if (message.toolCalls.length === 0) return message;
        const stamp = toolStamp(message.toolCalls, this.toolResults);
        if (message.toolStamp === stamp) return message;
        return { seq: message.seq, user: message.user, text: message.text, reasoning: message.reasoning,
          images: message.images, files: message.files, turn: message.turn, time: message.time, usage: message.usage,
          toolCalls: message.toolCalls, tools: toolViews(message.toolCalls, this.toolResults), toolStamp: stamp };
      });
    }
    // getData 只拿引用：消息正文仍只有这一份 this.messages，不再为每行复制历史。
    this.chatMessages = this.messages;
    if (receivedDelivery) {
      const notices = distinctDeliveries(Array.from(this.deliveryLog.values()));
      this.deliveryCards = new Map(notices.map(notice => [notice.seq, notice]));
    }
    if (changes.length) this.turnChanges = mergeTurnChanges(this.turnChanges, changes);
    if (this.turnChanges.length) {
      const latestReplies = new Map<number, number>();
      for (const message of this.messages) {
        // 「查看改动」仍挂在回合最后一条可见回复上，工具折叠行不改变这个落点。
        if (!message.user && visibleAssistantMessage(message) && message.turn !== undefined) {
          latestReplies.set(message.turn, message.seq);
        }
      }
      const byReply = new Map<number, number>();
      for (const change of this.turnChanges) {
        const reply = latestReplies.get(change.turn);
        if (reply !== undefined) byReply.set(reply, change.turn);
      }
      this.changesByReply = byReply;
    }
    this.planRecords = this.planLog.records();
    if (this.selectedPlanSeq >= 0 && !this.planRecords.some(record => record.seq === this.selectedPlanSeq)) {
      this.selectedPlanSeq = -1;
    }
    if (older || initial || this.oldestSeq === undefined) {
      const previous = this.oldestSeq;
      this.oldestSeq = floor === undefined ? previous : previous === undefined ? floor : Math.min(previous, floor);
      this.hasOlder = page.hasMore === true && floor !== undefined && (!older || previous === undefined || floor < previous);
    }
    // 行索引重建后交给合并调度器：首屏/向上翻页立即提交，其余按帧合并。
    this.refreshChatSpine();
    this.queueChatRows(initial || older);
    const nextTail = historyTailSeq(this.chatSpine);
    if (this.reviewTurn === undefined && !this.forkChoice && !this.searchHistorySnippet && !this.showSearch && !this.showSubagents &&
      (initial || (follow && nextTail > previousTail))) {
      const session = this.active;
      setTimeout((): void => {
        if (this.taskAnchorRequest < 0 && this.taskAnchorSeq < 0 && this.active === session && this.reviewTurn === undefined && !this.forkChoice && !this.searchHistorySnippet && !this.showSearch &&
          !this.showSubagents && !this.showPending &&
          !this.showSessionActions && !this.showPlanHistory &&
          !this.showFiles && !this.showModels && !this.showModelProviders && !this.showGoals && !this.showQueue) {
          this.scroller.scrollEdge(Edge.Bottom);
        }
      }, 30);
    }
  }

  /**
   * Cache-first paint. Reads the local cache synchronously and reuses the normal
   * history path, so cached turn markers, plan calls and deliveries render before
   * the host answers. The host page then merges on top; `applyHistory` only adds
   * rows, so an older host response can never roll the visible tail back.
   */
  private restoreCachedHistory(session: Session): void {
    const page = this.historyCache?.load(session.sessionId);
    if (!page || !page.events.length) return;
    this.cacheFirstPaint = true;
    this.applyHistory(page, false, true);
  }

  private async locateTaskEvent(gateway: Gateway, session: Session, generation: number, first: HistoryPage): Promise<void> {
    const target = this.taskAnchorRequest;
    let page = first;
    const current = (): boolean => this.gateway === gateway && this.active === session &&
      this.historyGeneration === generation && this.taskAnchorRequest === target;
    try {
      for (let pass = 0; current() && pass <= 4; pass++) {
        const event = page.events.find(entry => entry?.event?.seq === target)?.event;
        if (event && ['turn/end', 'goal/completed', 'agent/error'].includes(event.type)) {
          this.taskAnchorSeq = target;
          this.taskAnchorLabel = '通知对应的结果 · ' + (event.type === 'goal/completed' ? '目标完成' :
            event.type === 'agent/error' || event.data?.reason?.kind === 'error' ? '执行失败' : '本轮结束');
          this.refreshChatSpine();
          this.queueChatRows(true);
          this.searchHistoryStatus = '';
          this.taskAnchorRequest = -1;
          setTimeout(() => {
            if (this.gateway !== gateway || this.active !== session || this.taskAnchorSeq !== target) return;
            const row = this.chatSource.indexOfRow(target, ROW_KIND_ENDING);
            if (row >= 0) this.scroller.scrollToIndex(row + this.chatListPrefix(), false, ScrollAlign.CENTER);
          }, 70);
          return;
        }
        const oldest = page.events.reduce((min: number, entry) =>
          Number.isSafeInteger(entry?.event?.seq) ? Math.min(min, entry.event.seq) : min, Number.MAX_SAFE_INTEGER);
        if (pass >= 4 || !page.hasMore || oldest <= target || oldest === Number.MAX_SAFE_INTEGER) break;
        page = await gateway.history(session, oldest);
        if (!current()) return;
        this.applyHistory(page, true, false);
      }
    } catch {}
    if (!current()) return;
    this.taskAnchorRequest = -1;
    this.searchHistoryStatus = '未找到通知对应的原始事件，请核对会话历史。';
  }

  private async refreshHistory(older: boolean): Promise<void> {
    const gateway = this.gateway;
    const session = this.active;
    if (!gateway || !session || (older && (this.loading || !this.hasOlder))) return;
    if (this.searchHistorySnippet && this.loading) {
      this.readHistoryAfterSearch = true;
      return;
    }
    const generation = ++this.historyGeneration;
    const historyCache = this.historyCache;
    const cacheRevision = historyCache?.revision;
    const previewRevision = this.previewRevision;
    const initial = this.oldestSeq === undefined;
    this.loading = true;
    try {
      const page = await gateway.history(session, older ? this.oldestSeq : undefined);
      if (this.gateway === gateway && generation === this.historyGeneration) {
        this.applyHistory(page, older, initial);
        if (!older) {
          if (this.cacheFirstPaint) {
            this.cacheFirstPaint = false;
            this.hasOlder = page.hasMore === true && this.oldestSeq !== undefined;
          }
          if (historyCache && historyCache === this.historyCache && cacheRevision === historyCache.revision) {
            historyCache.remember(session.sessionId, page.events, page.hasMore === true);
          }
        }
        let committed = false;
        if (!older) {
          for (const entry of page.events) {
            if (entry?.event?.type === 'assistant/message') committed = this.preview.commit(entry.event.data) || committed;
          }
        }
        if ((!older && this.previewRevision === previewRevision && this.preview.replace(page)) || committed) this.updatePreview();
        if (!this.showPending && !this.sendUncertain && !this.sending) this.errorText = '';
        if (!older && this.taskAnchorRequest > 0) await this.locateTaskEvent(gateway, session, generation, page);
        else if (!older && this.searchHistorySnippet) await this.locateSearchMessage(gateway, session, generation);
      }
    } catch (error) {
      if (this.gateway === gateway && generation === this.historyGeneration) {
        if (!this.showPending) this.errorText = error instanceof GatewayError ? error.message : '无法更新会话历史。';
        if (this.searchHistorySnippet || this.taskAnchorRequest > 0) this.searchHistoryStatus = '暂时无法读取历史以定位命中。';
        this.searchHistorySnippet = '';
      }
    } finally {
      if (this.gateway === gateway && generation === this.historyGeneration) {
        this.loading = false;
        if (this.readHistoryAfterSearch) {
          this.readHistoryAfterSearch = false;
          void this.refreshHistory(false);
        }
      }
    }
  }

  private async locateSearchMessage(gateway: Gateway, session: Session, generation: number): Promise<void> {
    const snippet = this.searchHistorySnippet;
    const current = (): boolean => this.gateway === gateway && this.active === session && generation === this.historyGeneration;
    try {
      for (let page = 0; page <= SEARCH_OLDER_PAGES; page++) {
        const seq = searchSnippetSeq(this.messages, snippet);
        if (seq !== undefined) {
          this.showSearchHit(seq);
          this.searchHistoryStatus = '';
          setTimeout((): void => {
            if (this.active !== session || this.searchHitSeq !== seq || this.showSearch) return;
            const index = this.chatSource.indexOfRow(seq, ROW_KIND_MESSAGE);
            if (index >= 0) this.scroller.scrollToIndex(index + this.chatListPrefix(), false, ScrollAlign.CENTER);
          }, 35);
          return;
        }
        if (!this.hasOlder || this.oldestSeq === undefined || page === SEARCH_OLDER_PAGES) break;
        const older = await gateway.history(session, this.oldestSeq);
        if (!current()) return;
        this.applyHistory(older, true, false);
      }
      this.searchHistoryStatus = this.hasOlder ? '已加载的历史中未找到命中片段，可继续查看较早消息。' :
        '主机返回的历史中未能定位命中片段。';
    } catch {
      if (current()) this.searchHistoryStatus = '暂时无法读取较早的消息来定位命中。';
    } finally {
      if (current()) this.searchHistorySnippet = '';
    }
  }

  private updatePreview(): void {
    this.previewRevision++;
    const follow = !!this.active && this.reviewTurn === undefined && !this.forkChoice &&
      !this.searchHistorySnippet && !this.showSearch && !this.showSubagents &&
      !this.showPending && !this.showPlanHistory && !this.showFiles && this.scroller.isAtEnd();
    this.liveAnswer = this.preview.answer();
    this.liveReasoning = this.preview.reasoning();
    if (!this.liveReasoning) this.reasoningExpanded = false;
    // 流式文本只写尾部预览状态：历史行走 LazyForEach 数据源，不因 token 收到任何通知。
    if (follow && (this.liveAnswer || this.liveReasoning)) {
      const sessionId = this.active?.sessionId;
      setTimeout((): void => {
        if (this.reviewTurn === undefined && !this.forkChoice && !this.searchHistorySnippet && !this.showSearch && !this.showSubagents &&
          !this.showPending && !this.showPlanHistory &&
          !this.showFiles && this.active?.sessionId === sessionId) {
          this.scroller.scrollEdge(Edge.Bottom);
        }
      }, 30);
    }
  }

  private applyPreview(batch: EventBatch, sessionId: string): void {
    let changed = false;
    if (batch.reset) {
      const snapshot = batch.baseline?.find(frame => frame?.payload?.type === 'session/reasoning' &&
        frame.payload.sessionId === sessionId)?.payload;
      if (snapshot && this.preview.replace(snapshot)) {
        this.updatePreview();
        return;
      }
      this.preview.resetLive();
      changed = true;
    }
    for (const frame of batch.frames) {
      const payload = frame?.payload;
      if (!payload || payload.sessionId !== sessionId) continue;
      if (payload.type === 'session/reasoning') changed = this.preview.replace(payload) || changed;
      if (payload.type === 'session/event' && payload.event && (!payload.replay || batch.reset)) {
        this.reasoningTranslation?.observe(sessionId, [{ type: payload.event.type,
          seq: payload.event.seq, data: payload.event.data }]);
        changed = this.preview.applyLegacy(payload.event.type, payload.event.seq, payload.event.data) || changed;
      }
    }
    if (changed) this.updatePreview();
  }

  private currentPolicy(): NetworkPolicy {
    return networkPolicy(readNetworkMode(this.networkMode));
  }

  // 思考翻译只经当前网关的官方 cotTranslation 端点；请求发出后若切换会话或主机，
  // 控制器会按自己的 generation 丢弃结果，这里也拒绝为旧会话再发请求。
  private async loadReasoningTranslationLimits(): Promise<ReasoningTranslationSnapshot> {
    const gateway = this.gateway;
    if (!gateway || !this.connected) throw new Error('未连接主机。');
    return gateway.reasoningTranslationLimits();
  }

  private async translateReasoning(request: ReasoningTranslateRequest): Promise<string> {
    const gateway = this.gateway;
    const session = this.active;
    if (!gateway || !this.connected || !session || session.sessionId !== request.sessionId) {
      throw new Error('会话已切换。');
    }
    return gateway.translateReasoning(request);
  }

  /** 弱网档位落盘；界面只改 AppStorage，由 @Watch 统一应用到网关与实时通道。 */
  private applyNetworkMode(mode: string): void {
    const next = readNetworkMode(mode);
    if (next === readNetworkMode(this.networkMode)) return;
    AppStorage.setOrCreate(NETWORK_MODE_KEY, next);
    void this.persistNetworkMode(next);
  }

  private async persistNetworkMode(mode: string): Promise<void> {
    try {
      await this.networkPolicyStore?.save(mode);
    } catch (_error) {
      // 偏好写入失败只影响下次启动的默认档位，不打断本次切换。
    }
  }

  private async restoreNetworkMode(): Promise<void> {
    const store = this.networkPolicyStore;
    if (!store) return;
    const mode = readNetworkMode(await store.load());
    // 即使与当前默认值相同也写一次 AppStorage，保证 @StorageProp/@Watch 的键客观存在。
    AppStorage.setOrCreate(NETWORK_MODE_KEY, mode);
  }

  /** 档位变化后只更新已连接网关的超时与分页；实时通道按新档位重建，保留既有待处理状态。 */
  private onNetworkModeChanged(): void {
    this.gateway?.setPolicy(this.currentPolicy());
    if (this.visible && this.gateway && this.connected) this.startFeeds(this.gateway);
  }

  private startFeeds(gateway: Gateway): void {
    this.stopFeeds();
    this.onFeedMode('mux', 'connecting');
    const mode = readNetworkMode(this.networkMode);
    const mux = new EventFeed(gateway, 'mux', batch => this.applyMux(batch), mode => this.onFeedMode('mux', mode),
      undefined, mode);
    const host = new EventFeed(gateway, 'host', batch => this.applyHost(batch), mode => this.onFeedMode('host', mode),
      this.hostEventResume, mode);
    this.feeds = [mux, host];
    this.feedGateway = gateway;
    this.feeds.forEach(feed => { void feed.run(); });
  }

  /**
   * 退后台只挂起实时通道：停掉传输并取消在途请求，但保留 since/epoch 游标与基线。
   * 挂起期间不建立新连接，后台检查由 WorkScheduler 独立承担。
   */
  private suspendFeeds(): void {
    this.eventGeneration++;
    this.feeds.forEach(feed => feed.suspend());
    this.refreshingEvents = false;
    this.needsHistory = false;
    this.needsSessions = false;
    this.needsRegistry = false;
  }

  /** 回前台主动恢复：同一网关下复用挂起的 feed（保留游标），否则按新连接重建。 */
  private resumeFeeds(): void {
    const gateway = this.gateway;
    if (!gateway) return;
    if (this.feedGateway === gateway && this.feeds.length > 0) {
      this.feeds.forEach(feed => feed.resume());
      return;
    }
    this.startFeeds(gateway);
  }

  private stopFeeds(): void {
    this.pendingReady = false;
    this.pendingNoticeBaseline = false;
    this.eventGeneration++;
    this.feeds.forEach(feed => feed.stop());
    this.feeds = [];
    this.feedGateway = undefined;
    this.muxMode = 'connecting';
    this.hostMode = 'connecting';
    this.refreshingEvents = false;
    this.needsHistory = false;
    this.needsSessions = false;
    this.needsRegistry = false;
  }

  private onFeedMode(channel: EventChannel, mode: EventMode): void {
    if (channel === 'mux') this.muxMode = mode;
    else this.hostMode = mode;
    if (this.muxMode === 'socket' && this.hostMode === 'socket') this.syncText = '实时同步';
    else if (this.muxMode === 'stream' || this.hostMode === 'stream') this.syncText = 'SSE 断点续传';
    else if (this.muxMode === 'poll' || this.hostMode === 'poll') this.syncText = '长轮询同步';
    else if (this.muxMode === 'socket' || this.hostMode === 'socket') this.syncText = '部分实时连接已就绪';
    else if (this.muxMode === 'retrying' || this.hostMode === 'retrying') this.syncText = '连接中断，正在重试';
    else this.syncText = '正在连接实时事件';
  }

  private applyMux(batch: EventBatch): void {
    this.applyPending(batch);
    const frames = batch.reset && Array.isArray(batch.baseline) ? batch.baseline : batch.frames;
    let reviews = this.reviewRows;
    for (const frame of frames) {
      const payload = frame?.payload;
      if (!payload || !payload.approvalId) continue;
      reviews = addReview(reviews, payload.sessionId ?? '', payload.type, payload as Object as ReviewInput);
    }
    this.saveReviews(reviews);
    for (const key of this.summaries.keys()) {
      if (!this.pendingRequests.some(request => this.summaryKey(request) === key)) this.summaries.delete(key);
    }
    if (batch.pendingOnly) return;
    this.applyPlanEvents(batch);
    this.applyGoalEvents(batch);
    this.applyQueueEvents(batch);
    this.updateSubagentRoster(batch);
    if (batch.reset) this.continuation = undefined;
    const activeId = this.active?.sessionId;
    let activity: Map<string, number> | undefined;
    let taskChanged = false;
    let referenceDirectoryChanged = false;
    let liveReviews = this.reviewRows;
    for (const frame of [...(batch.baseline ?? []), ...batch.frames]) {
      const payload = frame?.payload;
      const event = payload?.event;
      const id = payload?.sessionId;
      if (id && payload?.type === 'session/event' && event && (event.type === 'approval/asked' ||
        event.type === 'approval/decided' || event.type === 'tool/result')) {
        liveReviews = collectReview(liveReviews, id, event.type, event.data, event.time, event.seq);
      }
      if (activeId && id === activeId && payload?.type === 'session/event' &&
        payload.replay !== true && event?.type === 'working-directory/change') referenceDirectoryChanged = true;
      if (activeId && id === activeId && payload?.type === 'session/projection' &&
        payload.key === 'conversationContinuation' &&
        (typeof payload.value === 'number' || payload.value === null || payload.value === undefined)) {
        const ending = typeof payload.value === 'number' ? payload.value : undefined;
        this.continuation = mergeContinuation(this.continuation, continuationProjection(payload.seq, ending), true);
      }
      if (!this.restoringTaskCheckpoint && !batch.reset && batch.live &&
        payload?.replay !== true && payload?.type === 'session/event' && id && event) {
        const result = this.taskReminders.mux(id, event.type, event.seq, event.data?.reason?.kind);
        if (result) {
          taskChanged = true;
          this.postTaskNotice(result);
        }
      }
      if (!id || payload?.type !== 'session/event' || (event?.type !== 'turn/start' && event?.type !== 'turn/end')) continue;
      const time = sessionTime(event.time);
      if (time > ((activity ?? this.turnTimes).get(id) ?? 0)) {
        if (!activity) activity = new Map(this.turnTimes);
        activity.set(id, time);
      }
    }
    if (taskChanged) this.checkpointTasks();
    if ((referenceDirectoryChanged || batch.reset) && this.referenceEdit) this.loadReferences(this.referenceEdit, true);
    if (activity) this.turnTimes = activity;
    const sessionId = this.active?.sessionId;
    if (sessionId) this.applyPreview(batch, sessionId);
    this.saveReviews(liveReviews);
    const reloadHistory = !!sessionId && (batch.reset || batch.resync || batch.frames.some(frame =>
      frame?.payload?.type === 'session/event' && frame.payload.sessionId === sessionId &&
        !!frame.payload.event && !isAssistantChunk(frame.payload.event.type)));
    const titleChanged = batch.frames.some(frame => frame?.payload?.type === 'session/projection' && frame.payload.key === 'title');
    const goalChanged = batch.frames.some(frame => frame?.payload?.type === 'session/event' &&
      !!frame.payload.event?.type.startsWith('goal/'));
    const reloadSessions = titleChanged || goalChanged || batch.resync || (!sessionId && batch.frames.some(frame =>
      frame?.payload?.type === 'session/subscribed' ||
        (frame?.payload?.type === 'session/event' && !!frame.payload.event && !isAssistantChunk(frame.payload.event.type))));
    this.queueEventReads(reloadHistory, reloadSessions);
    if (this.backgroundPollMinutes > 0) this.seedBackgroundScope();
  }

  private applyHost(batch: EventBatch): void {
    this.updateSubagentRoster(batch);
    const catalogEvents = ['host/session-added', 'host/session-removed', 'host/workspace-changed',
      'host/workspace-removed', 'host/workspace-order-changed', 'host/archived-sessions-changed'];
    const running = new Map<string, RunningState>();
    if (!batch.reset) this.runningStates.forEach(item => running.set(item.sessionId, item));
    if (batch.taskRecovery?.reset) {
      this.taskReminders.clear();
      this.needsTaskBaseline = true;
    }
    if (batch.reset && this.restoringTaskCheckpoint) {
      this.restoringTaskCheckpoint = false;
      this.needsTaskBaseline = true;
    }
    for (const frame of batch.taskRecovery?.frames ?? []) {
      const payload = frame?.payload;
      if (!payload?.sessionId) continue;
      if (payload.type === 'host/session-removed') this.taskReminders.remove(payload.sessionId);
      else this.postTaskNotice(this.taskReminders.host(payload.sessionId, payload.type, payload.running, frame.remoteEventId));
    }
    let catalogChanged = false;
    let statusChanged = batch.reset;
    for (const frame of [...(batch.baseline ?? []), ...batch.frames]) {
      const payload = frame?.payload;
      if (!payload) continue;
      if (!batch.reset && batch.live && payload.replay !== true && payload.sessionId) {
        this.postTaskNotice(this.taskReminders.host(payload.sessionId, payload.type, payload.running, frame.remoteEventId));
      }
      if (catalogEvents.includes(payload.type)) catalogChanged = true;
      if (payload.type === 'schedule/changed' && this.showSchedule) this.scheduleRefresh++;
      if (payload.type === 'host/pinned-sessions-changed') {
        const pins = sessionIds(payload.pinnedSessionIds);
        if (pins) {
          this.pinRevision++;
          this.pinnedIds = pins;
        }
      }
      if (payload.type === 'host/session-status' && typeof payload.sessionId === 'string' &&
        payload.sessionId && typeof payload.running === 'boolean') {
        running.set(payload.sessionId, { sessionId: payload.sessionId, running: payload.running });
        statusChanged = true;
      }
      if (payload.type === 'host/session-removed' && payload.sessionId) {
        this.confirmedBranches = this.confirmedBranches.filter(branch => branch.sessionId !== payload.sessionId);
        statusChanged = running.delete(payload.sessionId) || statusChanged;
        this.sessionDrafts.delete(payload.sessionId);
        this.taskReminders.remove(payload.sessionId);
      }
    }
    if (statusChanged) this.runningStates = Array.from(running.values());
    this.checkpointTasks();
    if (catalogChanged || batch.resync) this.queueEventReads(false, true, true);
  }

  private queueEventReads(history: boolean, sessions: boolean, registry: boolean = false): void {
    this.needsHistory = this.needsHistory || history;
    this.needsSessions = this.needsSessions || sessions;
    this.needsRegistry = this.needsRegistry || registry;
    if (!this.refreshingEvents && (this.needsHistory || this.needsSessions)) {
      void this.drainEventReads(this.eventGeneration);
    }
  }

  private async drainEventReads(generation: number): Promise<void> {
    this.refreshingEvents = true;
    while (generation === this.eventGeneration && (this.needsHistory || this.needsSessions)) {
      const history = this.needsHistory;
      const sessions = this.needsSessions;
      const registry = this.needsRegistry;
      this.needsHistory = false;
      this.needsSessions = false;
      this.needsRegistry = false;
      await Promise.all([history ? this.refreshHistory(false) : undefined,
        sessions ? this.refreshSessions(registry) : undefined]);
    }
    if (generation === this.eventGeneration) this.refreshingEvents = false;
  }

  private async send(mode: PromptMode = 'queue'): Promise<void> {
    const gateway = this.gateway;
    const session = this.active;
    const draft = this.draft;
    const text = draft.trim();
    const pictures = this.draftImages;
    const files = this.draftFiles;
    if (!gateway || !session || !this.canSendDraft()) return;
    if (mode === 'steer' && !this.shortcutAvailable()) {
      this.errorText = '当前会话已不繁忙或队列已变化，未提交插队。草稿已保留。';
      return;
    }
    this.closeReferences();
    const name = pictures.length || files.length ? '' : slashName(text);
    if (name) {
      if (name === 'export' && (this.sessionZip || this.slashRuns.some(run => run.name === 'export'))) {
        this.errorText = '已有会话 ZIP 等待完成。';
        return;
      }
      if (this.activePlanChange()) {
        this.errorText = '当前会话的计划模式命令正在等待确认。';
        return;
      }
      const handled = await this.sendSlash(gateway, session, name, text);
      if (handled || this.gateway !== gateway || this.active !== session || this.draft.trim() !== text ||
        this.draftImages.length || this.draftFiles.length) return;
    }
    this.sendingMode = mode;
    this.sending = true;
    this.sessionNotice = '';
    this.errorText = '';
    this.receiptId = '';
    const current = (): boolean => this.gateway === gateway && this.active === session;
    const hostId = this.activeHostId;
    let submitting = false;
    let operationId = '';
    try {
      const fileReceipts = files.length ? await this.stageChatFiles(gateway, session.sessionId, files, current) : [];
      if (!current()) return;
      submitting = true;
      await gateway.send(session.sessionId, text, pictures, async (id: string): Promise<void> => {
        operationId = id;
        // Gateway.write 会等这里返回再 POST：先把操作编号落到本机，结果不明时才能只查不重发。
        await this.recordOperationStart(hostId, session.sessionId, 'session.prompt',
          operationIntent('session.prompt', session.sessionId, JSON.stringify({ mode: mode, text: text,
            images: pictures.length, files: files.map((file: DraftFile): string => file.name),
            receipts: fileReceipts })), id);
        if (this.gateway === gateway && this.active === session) this.receiptId = id;
      }, mode, fileReceipts);
      if (operationId) this.settleOperationReceipt(hostId, operationId, { phase: 'completed' });
      if (this.gateway === gateway && this.active === session) {
        if (this.draft === draft) this.draft = '';
        if (this.draftImages === pictures) this.draftImages = [];
        if (this.draftFiles === files) this.draftFiles = [];
        this.receiptId = '';
        if (mode === 'steer') this.sessionNotice = '主机已接受插队请求。当前工具可能仍在运行。';
        await this.refreshHistory(false);
        if (this.gateway === gateway && this.active === session) this.scroller.scrollEdge(Edge.Bottom);
      }
    } catch (error) {
      const rejected = error instanceof GatewayError && error.rejected;
      const failure = error instanceof GatewayError ? error.message : '';
      if (operationId) {
        this.settleOperationReceipt(hostId, operationId, rejected ?
          { phase: 'failed', detail: failure || '主机拒绝了这次发送。' } :
          { phase: 'unknown', detail: failure || '暂时无法确认发送结果。' });
      }
      if (this.gateway === gateway && this.active === session) {
        this.sendUncertain = submitting && !rejected;
        if (this.sendUncertain) {
          this.errorText = this.unconfirmedSendText();
        } else {
          if (submitting) files.forEach(file => file.receiptId = undefined);
          this.errorText = mode === 'steer' && error instanceof GatewayError && error.code === 'session/steer-unavailable' ?
            '当前轮次已无法插队，草稿已保留。' :
            (error instanceof GatewayError ? error.message : submitting ? '发送失败。' : '无法读取或上传附件，草稿已保留。');
        }
        if (!this.sendUncertain) this.receiptId = '';
      }
    } finally {
      if (this.gateway === gateway && this.active === session) {
        this.sending = false;
        this.openTaskNotice();
      }
    }
  }

  private activeSlash(): SlashRun | undefined {
    return this.slashRuns.find(run => run.sessionId === this.active?.sessionId);
  }

  private async stageChatFiles(gateway: Gateway, sessionId: string, files: DraftFile[],
    current: () => boolean): Promise<string[]> {
    const uploader = new Gateway(gateway.connection);
    this.chatUploadGateway = uploader;
    this.uploadingChatFiles = true;
    const receipts: string[] = [];
    try {
      for (const file of files) {
        if (!current()) throw new GatewayError('会话已切换。', true);
        const receipt = file.receiptId ?? await uploadDraftFile(uploader, sessionId, file, current,
          gateway.chatFileUploadMaxBytes);
        file.receiptId = receipt;
        receipts.push(receipt);
      }
      return receipts;
    } finally {
      uploader.close();
      if (this.chatUploadGateway === uploader) {
        this.chatUploadGateway = undefined;
        this.uploadingChatFiles = false;
      }
    }
  }

  private setSlashRun(sessionId: string, value?: SlashRun): void {
    const others = this.slashRuns.filter(run => run.sessionId !== sessionId);
    this.slashRuns = value ? [...others, value] : others;
  }

  private async sendSlash(gateway: Gateway, session: Session, name: string, text: string,
    preserveDraft: boolean = false): Promise<boolean> {
    const sessionId = session.sessionId;
    this.slashPanel = false;
    this.errorText = '';
    this.sessionNotice = '';
    let operationId: string | undefined;
    this.setSlashRun(sessionId, { sessionId: sessionId, name: name, phase: 'running' });
    try {
      const executed = await gateway.executeSlashCommand(sessionId, text, operation => {
        operationId = operation.id;
        if (this.gateway === gateway) {
          this.setSlashRun(sessionId, { sessionId: sessionId, name: name, phase: 'running', operationId: operationId });
        }
      });
      if (this.gateway !== gateway) return true;
      this.setSlashRun(sessionId);
      if (!executed) {
        if (slashCanBecomeMessage(name)) return false;
        if (this.active?.sessionId === sessionId) this.errorText = '主机未执行 /' + name + '。';
        return true;
      }
      if (this.active?.sessionId === sessionId) {
        if (!preserveDraft && this.draft.trim() === text) this.draft = '';
        this.sessionNotice = '已执行 /' + name;
        void this.refreshHistory(false);
        void this.refreshSessions();
      } else {
        const saved = this.sessionDrafts.get(sessionId);
        if (!preserveDraft && saved?.text.trim() === text) {
          if (saved.images.length || saved.files.length) saved.text = '';
          else this.sessionDrafts.delete(sessionId);
        }
      }
      if (name === 'export') void this.downloadSessionZip(sessionId);
      return true;
    } catch (error) {
      if (this.gateway !== gateway) return true;
      if (error instanceof GatewayError && error.rejected) {
        this.setSlashRun(sessionId);
        if (this.active?.sessionId === sessionId) this.errorText = error.message;
      } else {
        this.setSlashRun(sessionId, { sessionId: sessionId, name: name, phase: 'unknown', operationId: operationId });
      }
      return true;
    }
  }

  private async downloadSessionZip(sessionId: string): Promise<void> {
    const gateway = this.gateway;
    if (!gateway || this.zipDownloader || this.savingZip) return;
    const id = ++this.zipGeneration;
    this.sessionZip = { id: id, sessionId: sessionId, received: 0 };
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    const download = new SessionExport(gateway.connection);
    this.zipDownloader = download;
    const background = new BackgroundFileTransfer(context, 'export', support => {
      if (this.zipGeneration === id) this.zipBackgroundSupport = support;
    }, () => {
      if (this.zipGeneration === id && this.zipDownloader === download) this.cancelZipDownload();
    });
    this.zipBackground = background;
    background.start();
    try {
      const zipped = await download.stage(sessionId, context.cacheDir, (received, total) => {
        if (id === this.zipGeneration) {
          background.report(received, total);
          this.sessionZip = { id: id, sessionId: sessionId, received: received, total: total };
        }
      });
      background.finish(true);
      if (id === this.zipGeneration) {
        this.sessionZip = { id: id, sessionId: sessionId, received: zipped.size, staged: zipped };
      } else {
        await removeStaged(zipped.path);
      }
    } catch (error) {
      if (id === this.zipGeneration) {
        const message = error instanceof GatewayError ? error.message : '会话 ZIP 下载中断。';
        this.sessionZip = { id: id, sessionId: sessionId, received: 0, error: message };
      }
    } finally {
      background.finish();
      if (this.zipBackground === background) this.zipBackground = undefined;
      if (this.zipDownloader === download) this.zipDownloader = undefined;
    }
  }

  private clearSessionZip(): void {
    this.zipGeneration++;
    this.zipDownloader?.cancel();
    this.zipDownloader = undefined;
    this.zipBackground?.finish();
    this.zipBackground = undefined;
    this.zipBackgroundSupport = 'idle';
    const staged = this.sessionZip?.staged;
    this.sessionZip = undefined;
    if (staged && !this.savingZip) void removeStaged(staged.path);
    this.savingZip = false;
  }

  private cancelZipDownload(): void {
    const sessionId = this.sessionZip?.sessionId;
    if (!sessionId || !this.zipDownloader) return;
    this.clearSessionZip();
    this.sessionZip = { id: this.zipGeneration, sessionId: sessionId, received: 0, error: '已取消会话 ZIP 下载。' };
  }

  private async saveSessionZip(): Promise<void> {
    const current = this.sessionZip;
    const staged = current?.staged;
    if (!current || !staged || this.savingZip) return;
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    this.savingZip = true;
    this.errorText = '';
    try {
      const saved = await saveToDevice(context, staged, sessionZipName(current.sessionId),
        () => this.zipGeneration === current.id && this.active?.sessionId === current.sessionId);
      if (saved && this.zipGeneration === current.id) {
        this.clearSessionZip();
        this.sessionNotice = '会话 ZIP 已保存。';
      }
    } catch {
      if (this.zipGeneration === current.id) this.errorText = '无法保存会话 ZIP，请重试。';
    } finally {
      if (this.zipGeneration === current.id) this.savingZip = false;
      else await removeStaged(staged.path);
    }
  }

  private cancelChatFile(): void {
    this.chatFileDownloader?.cancel();
    this.chatFileDownloader = undefined;
    this.savingChatFile = '';
  }

  private async saveChatFile(key: string, attachment: ConversationFile): Promise<void> {
    const gateway = this.gateway;
    const sessionId = this.active?.sessionId;
    if (!gateway || !sessionId || this.chatFileDownloader) return;
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    const download = new FileDownload(gateway.connection);
    const current = (): boolean => this.chatFileDownloader === download && this.gateway === gateway &&
      this.active?.sessionId === sessionId;
    this.chatFileDownloader = download;
    this.savingChatFile = key;
    this.errorText = '';
    let staged: StagedFile | undefined;
    try {
      staged = await download.stageAttachment(sessionId, attachment, context.cacheDir);
      if (current() && await saveToDevice(context, staged, attachment.name, current) && current()) {
        this.sessionNotice = '附件已保存。';
      }
    } catch (error) {
      if (current()) this.errorText = error instanceof GatewayError ? error.message : '无法保存会话附件，请重试。';
    } finally {
      if (staged) await removeStaged(staged.path);
      if (current()) {
        this.cancelChatFile();
        this.openPendingNotice();
        this.openTaskNotice();
      }
    }
  }

  private openVoice(): void {
    if (!voiceDictationSupported()) {
      this.voiceView = { phase: 'error', text: '', message: '此设备无法使用系统语音识别。' };
      return;
    }
    const session = this.active;
    if (!session || !this.visible || this.isActiveReadOnly() || this.sending || this.sendUncertain) return;
    this.voiceTarget = { sessionId: session.sessionId, generation: this.conversationGeneration,
      draft: this.draft, caret: this.referenceSelection?.end ?? this.draft.length };
    this.closeReferences();
    this.voiceView = { phase: 'idle', text: '', message: '使用系统离线识别普通话。' };
    this.showVoice = true;
  }

  private closeVoice(): void {
    if (!this.showVoice) return;
    this.showVoice = false;
    this.voiceTarget = undefined;
    this.voiceView = { phase: 'idle', text: '', message: '' };
    this.voice?.cancel();
  }

  private insertVoiceDraft(): void {
    const target = this.voiceTarget;
    const session = this.active;
    if (!target || !session || !this.visible || this.voiceView.phase !== 'review' || !this.voiceView.text.trim()) return;
    if (target.sessionId !== session.sessionId || target.generation !== this.conversationGeneration ||
      this.isActiveReadOnly() || this.sending || this.sendUncertain || this.draft !== target.draft) {
      this.voiceView = { phase: 'review', text: this.voiceView.text, message: '草稿或会话已变化，可复制转写后返回。' };
      return;
    }
    const insertion = insertDictation(this.draft, this.voiceView.text, target.caret);
    this.closeVoice();
    this.changeDraft(insertion.text);
    this.referenceSelection = { start: insertion.caret, end: insertion.caret };
    this.referenceCaretTimer = setTimeout(() => {
      if (this.active === session && this.draft === insertion.text) this.composerInput.caretPosition(insertion.caret);
      this.referenceCaretTimer = -1;
    }, 30);
  }

  private saveChatPreferences(settings: ChatOptions): void {
    const id = this.activeHostId;
    const store = this.store;
    if (!id || !store || !this.chatPreferencesOpen) return;
    const changed = this.chatPrefs.showTools !== settings.showTools;
    this.chatPrefs = settings;
    if (changed) {
      this.refreshChatSpine();
      this.queueChatRows(true);
    }
    this.preferenceWrites = this.preferenceWrites.then(() => store.saveChatOptions(id, settings)).catch(() => {
      if (this.activeHostId === id) this.errorText = '偏好未能写入本机，重启后可能丢失。';
    });
  }

  private insertSavedPrompt(text: string): void {
    const session = this.active;
    if (!session || !this.chatPreferencesOpen || this.sending || this.sendUncertain || this.isActiveReadOnly()) return;
    const start = Math.min(this.draft.length, Math.max(0, this.referenceSelection?.start ?? this.draft.length));
    const end = Math.min(this.draft.length, Math.max(start, this.referenceSelection?.end ?? start));
    this.chatPreferencesOpen = false;
    this.changeDraft(this.draft.slice(0, start) + text + this.draft.slice(end));
    const caret = start + text.length;
    const value = this.draft;
    this.referenceSelection = { start: caret, end: caret };
    setTimeout(() => {
      if (this.active === session && this.draft === value) this.composerInput.caretPosition(caret);
    }, 60);
  }

  private changePermission(mode: string): void {
    const session = this.active;
    const gateway = this.gateway;
    if (!session || !gateway || this.permissionSession !== session.sessionId || this.sending || this.sendUncertain ||
      this.activeSlash() || this.isActiveReadOnly() || !/^[a-z][a-z0-9-]{0,63}$/.test(mode) || mode === 'custom') return;
    this.permissionSession = '';
    void this.sendSlash(gateway, session, 'permission', '/permission ' + mode, true);
  }

  private changeDraft(value: string): void {
    if (this.draft !== value) {
      const caret = editedCaret(this.draft, value);
      this.referenceSelection = { start: caret, end: caret };
      this.draft = value;
    }
    this.updateReferences();
    if (slashPrefix(value) === undefined) this.slashPanel = false;
    else if (!this.draftImages.length && !this.draftFiles.length) {
      this.slashPanel = true;
      void this.loadSlashCatalog();
    }
  }

  private canReference(): boolean {
    return !!this.gateway && !!this.active && !this.isActiveReadOnly() && !this.sending && !this.sendUncertain &&
      !this.activeSlash() && !this.draft.trimStart().startsWith('/');
  }

  // OFFSET 只保证光标可见，输入框下方的发送和计划操作仍会被挡住。
  // 在输入框获得焦点前启用 RESIZE，让消息列表随可用高度收缩。离开对话时还原窗口设置。
  private enterComposerLayout(): void {
    if (this.previousKeyboardMode !== undefined) return;
    const ui = this.getUIContext();
    this.previousKeyboardMode = ui.getKeyboardAvoidMode();
    ui.setKeyboardAvoidMode(KeyboardAvoidMode.RESIZE);
  }

  private leaveComposerLayout(): void {
    if (this.previousKeyboardMode === undefined) return;
    this.getUIContext().setKeyboardAvoidMode(this.previousKeyboardMode);
    this.previousKeyboardMode = undefined;
  }

  private changeComposerSelection(start: number, end: number): void {
    if (this.referenceCaretTimer !== -1) return;
    this.referenceSelection = { start: start, end: end };
    if (!this.referenceEdit?.manual) this.updateReferences();
  }

  private updateReferences(): void {
    const edit = this.canReference() ? referenceAt(this.draft, this.referenceSelection) : undefined;
    if (!edit || sameReference(edit, this.suppressedReference)) {
      if (this.referenceEdit) this.closeReferences();
      return;
    }
    this.loadReferences(edit);
  }

  private loadReferences(edit: ReferenceEdit, force: boolean = false): void {
    const gateway = this.gateway;
    const session = this.active;
    if (!gateway || !session || !this.canReference() || (!force && sameReference(edit, this.referenceEdit))) return;
    this.slashPanel = false;
    this.referenceEdit = edit;
    this.referenceFiles = { phase: 'loading', rows: [] };
    this.referenceSessions = { phase: 'loading', rows: [] };
    const generation = ++this.referenceGeneration;
    clearTimeout(this.referenceTimer);
    this.referenceTimer = setTimeout(() => {
      if (!this.ownsReferences(gateway, session, generation)) return;
      void this.readReferences(gateway, session, edit.query, generation, true);
      void this.readReferences(gateway, session, edit.query, generation, false);
    }, force || edit.manual ? 0 : 220);
  }

  private ownsReferences(gateway: Gateway, session: Session, generation: number): boolean {
    return this.gateway === gateway && this.active === session && generation === this.referenceGeneration &&
      !!this.referenceEdit && this.referenceEdit.draft === this.draft && this.canReference();
  }

  private async readReferences(gateway: Gateway, session: Session, query: string, generation: number,
    files: boolean): Promise<void> {
    let catalog: ReferenceCatalog;
    try {
      const rows = await (files ? gateway.composerFiles(session.sessionId, query) : gateway.composerSessions(session.sessionId, query));
      catalog = { phase: 'ready', rows: rows };
    } catch {
      catalog = { phase: 'unavailable', rows: [] };
    }
    if (!this.ownsReferences(gateway, session, generation)) return;
    if (files) this.referenceFiles = catalog;
    else this.referenceSessions = catalog;
  }

  private closeReferences(remember: boolean = false): void {
    if (remember) this.suppressedReference = this.referenceEdit;
    clearTimeout(this.referenceTimer);
    clearTimeout(this.referenceCaretTimer);
    this.referenceCaretTimer = -1;
    this.referenceGeneration++;
    this.referenceEdit = undefined;
    this.referenceFiles = { phase: 'loading', rows: [] };
    this.referenceSessions = { phase: 'loading', rows: [] };
  }

  private chooseReference(row: ComposerReference): void {
    const edit = this.referenceEdit;
    const session = this.active;
    const rows = row.kind === 'session' ? this.referenceSessions.rows : this.referenceFiles.rows;
    if (!edit || !session || !this.canReference() || this.draft !== edit.draft ||
      !rows.some(item => item.kind === row.kind && item.value === row.value)) return;
    const result = insertReference(edit, row);
    this.closeReferences();
    this.draft = result.text;
    this.referenceSelection = { start: result.caret, end: result.caret };
    this.referenceCaretTimer = setTimeout(() => {
      if (this.active === session && this.draft === result.text) this.composerInput.caretPosition(result.caret);
      this.referenceCaretTimer = -1;
    }, 30);
    if (row.kind === 'directory') this.updateReferences();
  }

  private async loadSlashCatalog(): Promise<void> {
    const gateway = this.gateway;
    const session = this.active;
    if (!gateway || !session || this.slashLoading || this.slashCatalogLoaded) return;
    const generation = this.slashCatalogGeneration;
    this.slashLoading = true;
    this.slashUnavailable = false;
    try {
      const rows = await gateway.listSlashCommands(session.sessionId);
      if (generation !== this.slashCatalogGeneration) return;
      this.slashRows = rows;
      this.slashCatalogLoaded = true;
    } catch {
      if (generation === this.slashCatalogGeneration) this.slashUnavailable = true;
    } finally {
      if (generation === this.slashCatalogGeneration) this.slashLoading = false;
    }
  }

  private visibleSlashRows(): SlashEntry[] {
    const prefix = slashPrefix(this.draft) ?? '';
    return this.slashRows.filter(item => item.name.startsWith(prefix)).slice(0, 24);
  }

  private async chooseImages(): Promise<void> {
    if (!this.active || this.choosingImages || this.sending || this.sendUncertain || this.isActiveReadOnly() ||
      this.draftImages.length >= MAX_DRAFT_IMAGES) return;
    const generation = ++this.imagePickerGeneration;
    this.choosingImages = true;
    this.errorText = '';
    const selected = this.draftImages.slice();
    let remaining = MAX_DRAFT_IMAGE_BYTES - selected.reduce((total, item) => total + item.size, 0);
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      const options = new picker.DocumentSelectOptions();
      options.maxSelectNumber = MAX_DRAFT_IMAGES - selected.length;
      options.fileSuffixFilters = ['图片|.png,.jpg,.jpeg,.gif,.webp'];
      const uris = await new picker.DocumentViewPicker(context).select(options);
      for (const uri of uris.slice(0, options.maxSelectNumber)) {
        if (generation !== this.imagePickerGeneration) return;
        try {
          const draft = await readDraftImage(uri, remaining);
          selected.push(draft);
          remaining -= draft.size;
        } catch (error) {
          if (generation === this.imagePickerGeneration) {
            this.errorText = error instanceof Error && /^[\u4e00-\u9fff]/.test(error.message) ? error.message :
              '有一张图片无法添加。';
          }
        }
      }
      if (generation === this.imagePickerGeneration) this.draftImages = selected;
    } catch {
      if (generation === this.imagePickerGeneration) this.errorText = '无法打开图片选择器。';
    } finally {
      if (generation === this.imagePickerGeneration) {
        this.choosingImages = false;
        this.openPendingNotice();
        this.openTaskNotice();
      }
    }
  }

  private async chooseFiles(): Promise<void> {
    if (!this.active || this.choosingImages || this.sending || this.sendUncertain || this.isActiveReadOnly() ||
      this.draftFiles.length >= MAX_DRAFT_FILES) return;
    const generation = ++this.imagePickerGeneration;
    this.choosingImages = true;
    this.errorText = '';
    const selected = this.draftFiles.slice();
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      const options = new picker.DocumentSelectOptions();
      options.maxSelectNumber = MAX_DRAFT_FILES - selected.length;
      const uris = await new picker.DocumentViewPicker(context).select(options);
      for (const uri of uris.slice(0, options.maxSelectNumber)) {
        if (generation !== this.imagePickerGeneration) return;
        if (selected.some(item => item.uri === uri)) continue;
        try {
          selected.push(await readDraftFile(uri,
            this.gateway?.chatFileUploadMaxBytes ?? CHAT_FILE_UPLOAD_MAX_BYTES));
        } catch (error) {
          if (generation === this.imagePickerGeneration) {
            this.errorText = error instanceof GatewayError ? error.message : '有一个文件无法添加。';
          }
        }
      }
      if (generation === this.imagePickerGeneration) this.draftFiles = selected;
    } catch {
      if (generation === this.imagePickerGeneration) this.errorText = '无法打开文件选择器。';
    } finally {
      if (generation === this.imagePickerGeneration) {
        this.choosingImages = false;
        this.openPendingNotice();
        this.openTaskNotice();
      }
    }
  }

  private async openImage(item: ConversationImage): Promise<void> {
    const session = this.active;
    const gateway = this.gateway;
    if (!session || !gateway || this.imageTitle) return;
    const generation = ++this.imageGeneration;
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    const cacheDir = context ? context.cacheDir : '';
    const hostKey = hostCacheKey(this.activeHostId);
    this.imageTitle = item.name;
    this.imageError = '';
    let reader: Gateway | undefined;
    let cached: Uint8Array | undefined = undefined;
    try {
      let data = item.data ?? '';
      let mediaType = item.mediaType;
      let expected = item.attachment?.bytes;
      if (item.attachment) {
        cached = await readHostCachedImage(cacheDir, hostKey, item.attachment);
        if (generation !== this.imageGeneration) return;
        mediaType = item.attachment.mediaType ?? mediaType;
        if (!cached) {
          reader = new Gateway(gateway.connection);
          this.imageReader = reader;
          const result = await reader.attachment(session, item.attachment);
          if (generation !== this.imageGeneration) return;
          data = result.data;
          mediaType = result.attachment?.mediaType ?? mediaType;
          expected = result.attachment?.bytes ?? expected;
        }
      }
      const pixel = cached ? await previewImageBytes(cached, mediaType) :
        await previewChatImage(data, mediaType, expected);
      if (generation === this.imageGeneration) this.imagePixel = pixel;
      else void pixel.release().catch(() => {});
      if (item.attachment && !cached && data) void rememberHostChatImage(cacheDir, hostKey, item.attachment, data);
    } catch {
      if (generation === this.imageGeneration) this.imageError = '无法预览这张图片。';
    } finally {
      reader?.close();
      if (this.imageReader === reader) this.imageReader = undefined;
    }
  }

  private closeImage(resumeNotices: boolean = false): void {
    this.imageGeneration++;
    this.imageReader?.close();
    this.imageReader = undefined;
    const pixel = this.imagePixel;
    this.imagePixel = undefined;
    this.imageTitle = '';
    this.imageError = '';
    if (pixel) void pixel.release().catch(() => {});
    if (resumeNotices) {
      this.openPendingNotice();
      this.openTaskNotice();
    }
  }

  @Builder
  private alert() {
    if (this.errorText) {
      Text(this.errorText).fontSize(FONT.body).fontColor(palette(this.paletteId).error).width('100%')
        .padding({ left: SPACE.md, right: SPACE.md, top: 10, bottom: 10 })
        .backgroundColor(palette(this.paletteId).errorSoft)
        .border({ width: 1, color: palette(this.paletteId).errorLine })
        .borderRadius(12)
    }
  }

  // 连接页（workflow-v8）的页内控件：主操作实心 46/14、次操作描边 40/12、幽灵操作透明 46。
  // 动态文案与启用态用闭包传入，避免 @Builder 按值传参不建立渲染依赖（见 harmonyos/AGENTS.md）。
  // 主操作永远和幽灵/次级按钮并排放进操作行，靠 layoutWeight(1) 吃掉剩余宽度。
  @Builder
  private setupPrimary(label: () => string, controlId: string, isEnabled: () => boolean, action: () => void) {
    Button(uiLabel(label(), this.uiLanguage))
      .type(ButtonType.Normal)
      .layoutWeight(1)
      .height(46)
      .borderRadius(APP_RADIUS_DEFAULT)
      .fontSize(FONT.title)
      .fontWeight(600)
      .fontColor(palette(this.paletteId).onAccent)
      .backgroundColor(palette(this.paletteId).accent)
      .enabled(isEnabled())
      .opacity(isEnabled() ? 1 : 0.45)
      .id(controlId)
      .onClick(action)
  }

  // 次级操作：背景色 + 1px 描边 + 圆角 + clip 都放在外层容器，内层 Button 透明无边框——
  // 若让内层 Button 自己带描边，外层圆角会把 1px 边框裁成断框（真机验收发现）。
  // 内层 Button 保持固有宽度（左右 padding 撑开点击区），这样并排行里的次级按钮不会被拉伸。
  @Builder
  private setupSecondary(label: () => string, controlId: string, isEnabled: () => boolean, action: () => void) {
    Column() {
      Button(uiLabel(label(), this.uiLanguage))
        .type(ButtonType.Normal)
        .height('100%')
        .padding({ left: SPACE.lg, right: SPACE.lg })
        .backgroundColor(Color.Transparent)
        .fontSize(FONT.body)
        .fontWeight(FontWeight.Medium)
        .fontColor(palette(this.paletteId).accentText)
        .enabled(isEnabled())
        .id(controlId)
        .onClick(action)
    }
    .height(40)
    .backgroundColor(palette(this.paletteId).surface)
    .border({ width: 1, color: palette(this.paletteId).line })
    .borderRadius(12)
    .clip(true)
    .opacity(isEnabled() ? 1 : 0.45)
  }

  @Builder
  private setupDanger(label: () => string, controlId: string, isEnabled: () => boolean, action: () => void) {
    Column() {
      Button(uiLabel(label(), this.uiLanguage))
        .type(ButtonType.Normal)
        .height('100%')
        .padding({ left: SPACE.lg, right: SPACE.lg })
        .backgroundColor(Color.Transparent)
        .fontSize(FONT.body)
        .fontWeight(FontWeight.Medium)
        .fontColor(palette(this.paletteId).error)
        .enabled(isEnabled())
        .id(controlId)
        .onClick(action)
    }
    .height(40)
    .backgroundColor(palette(this.paletteId).errorSoft)
    .border({ width: 1, color: palette(this.paletteId).errorLine })
    .borderRadius(12)
    .clip(true)
    .opacity(isEnabled() ? 1 : 0.45)
  }

  // 幽灵次操作（连接页「检测」、复核页「取消」）：透明底、无边框、accentText，与主操作同高 46。
  @Builder
  private setupGhost(label: () => string, controlId: string, isEnabled: () => boolean, action: () => void) {
    Button(uiLabel(label(), this.uiLanguage))
      .type(ButtonType.Normal)
      .height(46)
      .padding({ left: SPACE.lg, right: SPACE.lg })
      .backgroundColor(Color.Transparent)
      .fontSize(FONT.title)
      .fontWeight(FontWeight.Medium)
      .fontColor(palette(this.paletteId).accentText)
      .enabled(isEnabled())
      .opacity(isEnabled() ? 1 : 0.45)
      .id(controlId)
      .onClick(action)
  }

  // 输入框（§2.1）：label 12 muted；bg2 底 + 1px line + 圆角 12 + 44 高 + 15 ink，聚焦换 accentLine。
  // 密码框不再用 TextInput 自带眼睛：系统 ohos_show_password/ohos_hide_password 是固定 #000000 的 SVG，
  // 无 dark 变体，落在深色 bg2（default 皮肤 #12171D）上只有 1.17:1，几乎不可见。这里改用系统 Symbol
  // eye/eye_slash 并以当前皮肤 muted 上色（全部皮肤对 bg2 ≥4.82:1）；默认仍由 InputType.Password
  // 遮住，按钮可点击/读屏切换，聚焦描边与键盘焦点保持不变。
  @Builder
  private setupField(label: string, controlId: string, placeholder: string, focusKey: string,
    value: () => string, secret: boolean, revealable: boolean, editable: () => boolean,
    onChange: (next: string) => void, maxLength: number = 16384) {
    Column({ space: 6 }) {
      Text(uiLabel(label, this.uiLanguage))
        .fontSize(FONT.meta)
        .fontColor(palette(this.paletteId).muted)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
      Stack({ alignContent: Alignment.End }) {
        TextInput({ text: value(), placeholder: uiLabel(placeholder, this.uiLanguage) })
          .id(controlId)
          .type(secret && this.revealedField !== focusKey ? InputType.Password : InputType.Normal)
          .showPasswordIcon(false)
          .enableAutoFill(false)
          .maxLength(maxLength)
          .width('100%')
          .height(CONTROL_HEIGHT.input)
          .padding({ left: SPACE.md, right: secret && revealable ? CONTROL_HEIGHT.input : SPACE.md })
          .fontSize(FONT.title)
          .fontColor(palette(this.paletteId).ink)
          .placeholderColor(palette(this.paletteId).muted)
          .backgroundColor(palette(this.paletteId).bg2)
          .borderRadius(12)
          .border({ width: 1, color: this.setupFocus === focusKey ?
            palette(this.paletteId).accentLine : palette(this.paletteId).line })
          .enabled(editable())
          .onFocus(() => { this.setupFocus = focusKey; })
          .onBlur(() => { if (this.setupFocus === focusKey) this.setupFocus = ''; })
          .onChange(onChange)
        if (secret && revealable) {
          Button() {
            if (this.revealedField === focusKey) {
              SymbolGlyph($r('sys.symbol.eye_slash'))
                .fontSize(20)
                .fontColor([palette(this.paletteId).muted])
            } else {
              SymbolGlyph($r('sys.symbol.eye'))
                .fontSize(20)
                .fontColor([palette(this.paletteId).muted])
            }
          }
          .type(ButtonType.Normal)
          .width(CONTROL_HEIGHT.input)
          .height(CONTROL_HEIGHT.input)
          .padding(0)
          .backgroundColor(Color.Transparent)
          .enabled(editable())
          .opacity(editable() ? 1 : 0.45)
          .accessibilityText((this.revealedField === focusKey ? '隐藏' : '显示') + label)
          .onClick(() => {
            this.revealedField = this.revealedField === focusKey ? '' : focusKey;
            this.setupFocus = focusKey;
            this.getUIContext().getFocusController().requestFocus(controlId);
          })
        }
      }
      .width('100%')
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  // 已保存主机：一台一张 surface 容器（圆角 16 + 1px line），标题 15/600、右侧状态 12 muted，
  // 底部按钮行（连接 / 检测 / 移除）；「移除」展开为危险确认，保留全部既有 id。
  @Builder
  private savedHostCard(host: HostProfile) {
    Column({ space: 10 }) {
      Row({ space: SPACE.sm }) {
        Column({ space: 2 }) {
          Text(host.note || host.computerName || host.addresses[0])
            .fontSize(FONT.title)
            .fontWeight(600)
            .fontColor(palette(this.paletteId).ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%')
          if (host.computerId) {
            Text('授权 ' + host.id.slice(-6).toUpperCase()).fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
          }
          if (!host.computerId && host.note && host.addresses.length > 0) {
            Text(host.addresses[0])
              .fontSize(FONT.meta)
              .fontColor(palette(this.paletteId).muted)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .width('100%')
          }
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)
        if (host.relayPairing !== undefined) {
          Text('加密中转').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).maxLines(1)
        } else if (host.addresses.length > 1) {
          Text('另有 ' + (host.addresses.length - 1) + ' 个备用地址')
            .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).maxLines(1)
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
      if (host.computerId) {
        if (host.addresses.length > 1) {
          UiChip({ label: '自动测速选路', current: !host.fixedAddress, viewId: 'auto_' + host.id,
            onTap: () => this.pinAddress(host, '') })
        }
        ForEach(routeOrder(host, host.lastAddress, true), (address: string) => {
          Text(address + (address === host.lastAddress ? ' · 上次连接' : '')).wordBreak(WordBreak.BREAK_ALL)
            .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width('100%')
          if (host.addresses.length > 1 && host.addresses.includes(address)) {
            UiChip({ label: host.fixedAddress === address ? '已固定此线路' : '固定此线路',
              current: host.fixedAddress === address, viewId: 'pin_route_' + host.id + '_' + host.addresses.indexOf(address),
              onTap: () => this.pinAddress(host, address) })
          }
        }, (address: string) => address + String(host.fixedAddress === address))
      }
      if (this.removeHostId === host.id) {
        Text('移除后需重新配对或填写访问令牌。')
          .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        Row({ space: SPACE.sm }) {
          this.setupSecondary(() => '取消', 'cancel_remove_saved_' + host.id, () => !this.connecting,
            () => { this.removeHostId = ''; })
          this.setupDanger(() => '确认移除', 'confirm_remove_saved_' + host.id, () => !this.connecting,
            () => { void this.removeHost(host.id); })
        }
        .width('100%')
      } else {
        Row({ space: SPACE.sm }) {
          this.setupSecondary(() => host.token ? '连接' : '填写令牌', 'connect_saved_' + host.id,
            () => !this.connecting, () => { void this.connectHost(host); })
          this.setupSecondary(() => '检测', 'probe_saved_' + host.id, () => !this.connecting,
            () => this.openConnectionStatus(host))
          this.setupSecondary(() => '移除', 'remove_saved_' + host.id, () => !this.connecting,
            () => { this.removeHostId = host.id; })
        }
        .width('100%')
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding(SPACE.lg)
    .borderRadius(16)
    .backgroundColor(palette(this.paletteId).surface)
    .border({ width: 1, color: palette(this.paletteId).line })
    .id('saved_host_' + host.id)
  }

  @Builder
  private savedHostsSection() {
    Column({ space: SPACE.sm }) {
      if (this.computerList().length) {
        UiGroupHead({ title: '我的电脑', viewId: 'setup_saved' })
        ForEach(this.computerList(), (item: Computer) => {
          Column({ space: SPACE.sm }) {
            Row({ space: 8 }) {
              Column({ space: 3 }) {
                Text(item.name).fontSize(FONT.title).fontWeight(600).fontColor(palette(this.paletteId).ink)
                  .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                Text(computerRoutes(item, this.uiLanguage) + (grantCount(item) > 1 ? ' · ' + grantCount(item) +
                  uiLabel(' 份授权', this.uiLanguage) : ''))
                  .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
              }.layoutWeight(1).alignItems(HorizontalAlign.Start)
              this.setupSecondary(() => '连接', 'computer_' + item.id, () => !this.connecting,
                () => { void this.connectHost(item.selected); })
            }.width('100%')
            Text(this.expandComputer === item.id ? '收起线路' : '查看线路与授权')
              .fontSize(FONT.meta).fontColor(palette(this.paletteId).accentText).padding({ top: 6, bottom: 6 })
              .id('computer_routes_' + item.id).onClick(() => {
                this.expandComputer = this.expandComputer === item.id ? '' : item.id;
                this.removeHostId = '';
              })
            if (this.expandComputer === item.id) {
              ForEach(item.profiles, (host: HostProfile) => {
                this.savedHostCard(host)
              }, (host: HostProfile) => host.id + host.addresses.join('|') + host.fixedAddress)
            }
          }.padding(14).width('100%').alignItems(HorizontalAlign.Start).borderRadius(16)
            .backgroundColor(palette(this.paletteId).surface).border({ width: 1, color: palette(this.paletteId).line })
        }, (item: Computer) => item.id + item.name + item.selected.id + grantCount(item) +
          item.profiles.map(row => row.id + row.addresses.join('|') + row.fixedAddress).join(','))
      }
      if (this.savedHostGroups().length > 0) {
        Button(this.expandAdvanced ? '收起旧地址' : '高级连接 · 已保存地址')
          .width('100%').height(44).fontSize(FONT.body).fontColor(palette(this.paletteId).accentText)
          .backgroundColor(palette(this.paletteId).surface).borderRadius(12).id('advanced_saved_hosts')
          .onClick(() => { this.expandAdvanced = !this.expandAdvanced; this.removeHostId = ''; })
      }
      ForEach(this.expandAdvanced ? this.savedHostGroups() : [], (group: SavedHostGroup) => {
        Column({ space: SPACE.sm }) {
          if (group.name !== '默认') {
            Text(group.name)
              .fontSize(FONT.meta)
              .fontColor(palette(this.paletteId).muted)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .width('100%')
              .margin({ left: 2, right: 2 })
          }
          ForEach(group.hosts, (host: HostProfile) => {
            this.savedHostCard(host)
          }, (host: HostProfile) => host.id + ':' + host.addresses.join('|') + ':' + String(!!host.token))
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
      }, (group: SavedHostGroup) => group.name + ':' + group.hosts.map(host => host.id).join('|'))
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  // 局域网发现：主机行展示名称、地址及延迟，选择后进入配对码表单。
  @Builder
  private lanHostRow(host: LanDiscoveryHost, index: number) {
    Row({ space: SPACE.sm }) {
      Column({ space: 2 }) {
        Text(host.name)
          .fontSize(FONT.title)
          .fontWeight(600)
          .fontColor(palette(this.paletteId).ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
        Text(host.server)
          .fontSize(FONT.meta)
          .fontColor(palette(this.paletteId).muted)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
        Text(this.lanLatency(host))
          .fontSize(FONT.caption)
          .fontColor(palette(this.paletteId).muted)
          .maxLines(1)
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)
      this.setupSecondary(() => '输入配对码', 'select_lan_host_' + host.id, () => this.canImportPairing(),
        () => this.pickLanHost(host.id))
    }
    .width('100%')
    .padding({ top: index === 0 ? 0 : 10 })
    .alignItems(VerticalAlign.Center)
    .border({ width: { top: index === 0 ? 0 : 1 }, color: palette(this.paletteId).line })
  }

  @Builder
  private lanSection() {
    Column({ space: SPACE.sm }) {
      UiGroupHead({ title: '局域网发现', viewId: 'setup_lan' })
      UiGroup({ viewId: 'setup_lan_group' }) {
        Column({ space: 10 }) {
          Row({ space: SPACE.sm }) {
            this.setupSecondary(() => this.lanView.phase === 'searching' ? '正在搜索…' :
              (this.lanView.phase === 'done' || this.lanView.phase === 'error' ? '重新搜索' : '搜索同一 Wi-Fi 下的电脑'),
              'search_lan_hosts', () => this.canImportPairing() && !this.lanPairingBusy && this.lanView.phase !== 'searching',
              () => this.startLanSearch())
            if (this.lanVisible) {
              this.setupSecondary(() => '停止搜索', 'stop_lan_search', () => true, () => this.stopLanSearch())
            }
          }
          .width('100%')
          if (this.lanVisible) {
            Text(this.lanStatus())
              .id('lan_search_status')
              .fontSize(FONT.body)
              .fontColor(this.lanView.error !== '' ? palette(this.paletteId).error : palette(this.paletteId).muted)
              .maxLines(3)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .width('100%')
            ForEach(this.lanView.hosts, (host: LanDiscoveryHost, index: number) => {
              this.lanHostRow(host, index)
            }, (host: LanDiscoveryHost) => host.id)
          }
          if (this.lanHost) {
            this.lanCodeForm()
          }
          Text('搜索约 6 秒，只使用当前 Wi-Fi 的 IPv4 子网广播；不会自动连接，也可继续扫码或手动填写。')
            .fontSize(FONT.meta)
            .fontColor(palette(this.paletteId).muted)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%')
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding(SPACE.lg)
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  private lanCodeForm() {
    Column({ space: SPACE.sm }) {
      Text(this.lanHost?.name ?? '')
        .fontSize(FONT.title).fontWeight(600).fontColor(palette(this.paletteId).ink)
        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
      Text(this.lanHost?.server ?? '')
        .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width('100%')
      this.setupField('电脑上显示的 20 位配对码', 'lan_pairing_code', 'XXXX-XXXX-XXXX-XXXX-XXXX', 'lanCode',
        () => this.lanCode, true, false, () => !this.lanPairingBusy,
        (value: string) => { if (!this.lanPairingBusy) this.lanCode = value; }, 24)
      if (this.lanPairingError) {
        Text(this.lanPairingError)
          .id('lan_pairing_error').fontSize(FONT.meta).fontColor(palette(this.paletteId).error).width('100%')
      }
      Row({ space: SPACE.sm }) {
        this.setupGhost(() => '取消', 'cancel_lan_pairing', () => true, () => this.stopLanSearch())
        this.setupPrimary(() => this.lanPairingBusy ? '正在验证…' : '验证配对码', 'verify_lan_pairing',
          () => !this.lanPairingBusy && this.canImportPairing() && !!this.lanCode.trim(),
          () => { void this.pairLanHost(); })
      }
      .width('100%')
      this.setupSecondary(() => '填入地址', 'fill_lan_host', () => !this.lanPairingBusy, () => this.fillLanAddress())
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  // 配对：三个入口做成一行 chip（扫码 / 粘贴链接 / 导入文件），粘贴框沿用 showPairingInput 的展开逻辑。
  @Builder
  private pairingSection() {
    Column({ space: SPACE.sm }) {
      UiGroupHead({ title: '配对', viewId: 'setup_pairing' })
      UiGroup({ viewId: 'setup_pairing_group' }) {
        Column({ space: 10 }) {
          Flex({ wrap: FlexWrap.Wrap }) {
            Row() {
              this.setupSecondary(() => this.scanning ? '正在扫码…' : '扫码配对', 'scan_pairing',
                () => this.canImportPairing(), () => { void this.scanPairing(); })
            }.margin({ right: SPACE.sm, bottom: SPACE.sm })
            Row() {
              this.setupSecondary(() => '粘贴配对链接', 'open_pairing_input', () => !this.connecting, () => {
                this.showPairingInput = !this.showPairingInput;
                if (!this.showPairingInput) this.pairingInput = '';
              })
            }.margin({ right: SPACE.sm, bottom: SPACE.sm })
            Row() {
              this.setupSecondary(() => this.selectingRelay ? '正在读取配对文件…' : '导入加密中转配对文件',
                'import_relay_pairing', () => this.canImportPairing(), () => { void this.chooseRelayPairing(); })
            }.margin({ right: SPACE.sm, bottom: SPACE.sm })
          }
          .width('100%')
          if (this.showPairingInput) {
            this.setupField('配对链接', 'pairing_link_input', '粘贴主机管理页提供的配对链接', 'pairing',
              () => this.pairingInput, true, false, () => !this.connecting,
              (value: string) => { this.pairingInput = value; })
            Row({ space: SPACE.sm }) {
              this.setupSecondary(() => '查看配对信息', 'review_pairing_input',
                () => !this.connecting && this.pairingInput.length > 0,
                () => this.reviewPairing(this.pairingInput))
            }
            .width('100%')
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding(SPACE.lg)
      }
      Text('配对链接由主机管理页生成；复核地址后再连接。')
        .fontSize(FONT.meta)
        .fontColor(palette(this.paletteId).muted)
        .maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .width('100%')
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  // 手动连接：地址/令牌表单 + 实心「连接主机」+ 次级「检测」。
  @Builder
  private manualSection() {
    Column({ space: SPACE.sm }) {
      UiGroupHead({ title: '手动连接', viewId: 'setup_manual' })
      UiGroup({ viewId: 'setup_manual_group' }) {
        Column({ space: 10 }) {
          this.setupField('网关地址', 'gateway_address', 'http://电脑地址:8787', 'address',
            () => this.address, false, true, () => !this.connecting,
            (value: string) => { this.address = value; })
          this.setupField('访问令牌', 'gateway_token', '从主机管理页复制', 'token',
            () => this.token, true, true, () => !this.connecting,
            (value: string) => { this.token = value; })
          Text('局域网可用 HTTP，公网请使用 HTTPS。')
            .fontSize(FONT.meta)
            .fontColor(palette(this.paletteId).muted)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding(SPACE.lg)
      }
      // v8 底部操作行：主操作吃满剩余宽度，幽灵「检测」固定在右侧。
      Row({ space: SPACE.sm }) {
        this.setupPrimary(() => this.connecting ? '正在连接…' : '连接主机', 'connect_gateway',
          () => !this.connecting && !this.readingHosts, () => { void this.connect(); })
        this.setupGhost(() => '检测', 'probe_typed_connection',
          () => !this.connecting && !this.readingHosts && !!this.address.trim(),
          () => this.probeTypedConnection())
      }
      .width('100%')
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  // 首次连接 / 设置连接页（workflow-v8）：页头 + 四段分组（已保存主机 / 局域网发现 / 配对 / 手动连接）。
  @Builder
  private setup() {
    Column({ space: 18 }) {
      UiPageHead({ title: '连接主机', subtitle: '连接运行 DSH 的电脑，查看会话并继续对话。',
        subtitleSize: 13, viewId: 'setup' }) {
        Column() {
          UiIconButton({ symbol: 'info_circle', viewId: 'setup_about', iconImage: customIcon(this.paletteId, skinControlSlot('setup_about')), isEnabled: !this.connecting,
            onTap: () => { this.stopLanSearch(); this.showAbout = true; } })
        }
        .id('open_app_about_setup')
        .accessibilityText('关于')
      }
      this.alert()
      if (this.profiles.length > 0) {
        this.savedHostsSection()
      }
      this.lanSection()
      this.pairingSection()
      this.manualSection()
      DiagnosticPanel()
      this.languageControl()
    }
    .width('100%')
    .constraintSize({ maxWidth: 560 })
    .padding({ left: SPACE.xl, right: SPACE.xl, top: SPACE.md, bottom: 24 })
    .alignItems(HorizontalAlign.Start)
    // 从「关于 / 配对复核 / 连接状态」等页面回到连接表单时，令牌回到默认遮盖。
    .onAppear(() => { this.revealedField = ''; })
  }

  // 配对复核（v8）：标题 24/700，地址进 surface 容器（等宽字体），主次按钮 + 底部安全提示。
  @Builder
  private pairingReview() {
    Column({ space: SPACE.xl }) {
      UiPageHead({ title: this.pairing?.personal ? '个人设备配对' : '配对主机',
        subtitle: this.pairing?.personal ? '请核对电脑地址。发起申请后，在电脑上选择权限并确认。' : this.lanReviewHost ? '配对码已验证，请确认电脑和网关地址。' :
        '确认这些地址来自你的 DSH Remote 主机管理页；连接时优先尝试第一个地址。',
        subtitleSize: 13, viewId: 'pairing_review_page' })
        .id('pairing_review')
      this.alert()
      if (this.pairing?.personal && this.gateway?.connection.computerId &&
        this.gateway.connection.computerId !== this.pairing.computerId && personalDevice(this.gateway.connection.token)) {
        Row({ space: 10 }) {
          Column({ space: 5 }) {
            Text('加入我的设备').fontSize(FONT.body).fontWeight(600).fontColor(palette(this.paletteId).ink)
            Text('需要管理权限。开启后，可将新电脑与「' + this.hostTitle() + '」关联，稍后还需单独确认。')
              .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width('100%')
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          Toggle({ type: ToggleType.Switch, isOn: this.linkComputer }).id('link_computer')
            .selectedColor(palette(this.paletteId).accent).enabled(!this.personalProgress && !this.connecting)
            .onChange((enabled: boolean) => { this.linkComputer = enabled; })
        }.width('100%').padding(14).borderRadius(16).backgroundColor(palette(this.paletteId).surface)
      }
      if (this.showSeparateWarning()) {
        Text('单独配对可能创建另一组设备。如要关联，请先连接原电脑并开启「加入我的设备」。')
          .fontSize(FONT.body).fontColor(palette(this.paletteId).ink).width('100%')
        UiChip({ label: this.separateAccepted ? '已确认单独配对' : '仍要单独配对', viewId: 'pair_separate',
          current: this.separateAccepted, onTap: () => { this.separateAccepted = !this.separateAccepted; } })
      }
      if (this.personalProgress) {
        Text(this.personalProgress).id('personal_pair_progress').fontSize(FONT.title).fontWeight(600)
          .fontColor(palette(this.paletteId).accentText).width('100%')
      }
      if (this.joinName) {
        Text('将「' + this.joinName + '」加入我的设备？这台电脑将能管理其他设备和已购服务。')
          .fontSize(FONT.body).fontColor(palette(this.paletteId).ink).width('100%')
        Row() {
          this.setupPrimary(() => '确认添加这台电脑', 'confirm_join_computer', () => true,
            () => { this.joinChoice?.(true); })
        }.width('100%')
      }
      UiGroup({ viewId: 'pairing_review_addresses' }) {
        Column({ space: 10 }) {
          if (this.lanReviewHost) {
            Text(this.lanReviewHost.name)
              .fontSize(FONT.title).fontWeight(600).fontColor(palette(this.paletteId).ink)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
          }
          Text(this.lanReviewHost ? '网关地址' : '地址（按优先级）')
            .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).maxLines(1)
          ForEach(this.pairing?.addresses ?? [], (address: string, index: number) => {
            Text(address)
              .fontSize(FONT.body)
              .fontColor(palette(this.paletteId).ink)
              .fontFamily('monospace')
              .wordBreak(WordBreak.BREAK_ALL)
              .width('100%')
              .padding({ top: index === 0 ? 0 : SPACE.sm })
              .border({ width: { top: index === 0 ? 0 : 1 }, color: palette(this.paletteId).line })
          }, (address: string) => address)
          if (this.pairing?.addresses.some(address => address.startsWith('http://'))) {
            Text('局域网可用 HTTP，公网请使用 HTTPS。')
              .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding(SPACE.lg)
      }
      Row({ space: SPACE.sm }) {
        this.setupGhost(() => '取消', 'cancel_pairing_review', () => !this.connecting, () => this.cancelPairing())
        this.setupPrimary(() => this.personalProgress ? '等待确认…' : this.pairing?.personal ? '申请配对' :
          this.connecting ? '正在连接…' : '确认并连接', 'confirm_pairing',
          () => !this.connecting && !this.readingHosts && !this.personalProgress &&
            (!this.showSeparateWarning() || this.separateAccepted), () => { void this.confirmPairing(); })
      }
      .width('100%')
      if (this.pairing?.addresses.some(origin => endpointKind(origin, false) === 'link-local')) {
        Text('配对地址包含 IPv4 链路本地地址，手机可能无法访问。请检查电脑端「手机访问的电脑地址」，选择与手机同一 Wi-Fi 的网卡地址。')
          .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width('100%')
      }
      DiagnosticPanel()
      Text('只连接你信任的主机；连接后可在「更多 → 连接与健康」断开。')
        .fontSize(FONT.meta)
        .fontColor(palette(this.paletteId).muted)
        .maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
    }
    .width('100%')
    .constraintSize({ maxWidth: 560 })
    .padding({ left: SPACE.xl, right: SPACE.xl, top: SPACE.md, bottom: 24 })
    .alignItems(HorizontalAlign.Start)
  }

  // 加密中转复核（v8）：地址/指纹/到期时间进 surface 容器，令牌走 setupField，主次按钮同上。
  @Builder
  private relayPairingReview() {
    Column({ space: SPACE.xl }) {
      UiPageHead({ title: '加密中转配对', subtitle: '请核对主机管理页上的中转地址和证书指纹。',
        subtitleSize: 13, viewId: 'relay_pairing_review_page' })
        .id('relay_pairing_review')
      this.alert()
      UiGroup({ viewId: 'relay_pairing_review_info' }) {
        Column({ space: 8 }) {
          Text('中转地址').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).maxLines(1)
          Text(this.relayReview?.origin ?? '')
            .fontSize(FONT.body).fontColor(palette(this.paletteId).ink).fontFamily('monospace')
            .wordBreak(WordBreak.BREAK_ALL).width('100%')
          Text('证书 SHA-256 指纹').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).maxLines(1)
            .padding({ top: 4 })
          Text(this.relayReview?.fingerprint ?? '')
            .fontSize(FONT.meta).fontColor(palette(this.paletteId).ink).fontFamily('monospace')
            .wordBreak(WordBreak.BREAK_ALL).width('100%')
          Text('到期时间 ' + new Date(this.relayReview?.expiresAt ?? 0).toLocaleString())
            .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).maxLines(1)
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding(SPACE.lg)
      }
      if (this.relayReview?.tunnel) {
        Text('此入口使用加密设备凭据，请核对电脑上的证书指纹。')
          .fontColor(palette(this.paletteId).muted).fontSize(FONT.meta).width('100%')
      } else {
        this.setupField('访问令牌', 'relay_gateway_token', '输入对应主机的访问令牌', 'relay_token',
          () => this.relayToken, true, false, () => true, (value: string) => { this.relayToken = value; })
      }
      Row({ space: SPACE.sm }) {
        this.setupGhost(() => '取消', 'cancel_relay_pairing_review', () => true,
          () => this.cancelRelayPairing())
        this.setupPrimary(() => '确认并连接', 'confirm_relay_pairing',
          () => !this.connecting && !this.readingHosts && (!!this.relayReview?.tunnel || this.relayToken.trim().length > 0),
          () => { void this.confirmRelayPairing(); })
      }
      .width('100%')
      DiagnosticPanel()
      Text('指纹不一致时不要连接；加密中转只转发密文，令牌仍只保存在本机。')
        .fontSize(FONT.meta)
        .fontColor(palette(this.paletteId).muted)
        .maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
    }
    .width('100%')
    .constraintSize({ maxWidth: 560 })
    .padding({ left: SPACE.xl, right: SPACE.xl, top: SPACE.md, bottom: 24 })
    .alignItems(HorizontalAlign.Start)
  }

  // 新建会话（v8）：不再占整页，改成贴底 sheet——标题「新会话」、内容自适应、上限 62%。
  // 工作区/对话类型选择、错误提示、未知回执与表单内 id 全部沿用；底部「创建会话」主操作吃满剩余宽度，
  // 次操作「取消」是 32 高 chip；遮罩、把手、关闭 icon 与底部安全区由 UiSheet 统一处理。
  @Builder
  private createSheet() {
    UiSheet({ viewId: 'create_sheet', title: '新会话', heightMode: 'max62',
      closeControlId: 'close_create', closeEnabled: !this.createBusy,
      maskLabel: '关闭新建会话', closeLabel: '关闭新建会话', onClose: () => this.closeCreate() }) {
      Column({ space: 10 }) {
        this.alert()
        if (this.createUnknown) {
          Column({ space: 6 }) {
            Text('操作可能已生效，请先核对会话列表；不会自动重发。')
              .fontSize(FONT.body).fontColor(palette(this.paletteId).muted).width('100%')
            if (this.createReceiptId) {
              Text('操作编号 ' + this.createReceiptId)
                .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width('100%')
            }
            Row({ space: 8 }) {
              // 只打开回执页按原编号查询，不会再次提交创建。
              UiChip({ label: '查看回执', viewId: 'create_view_receipt', isEnabled: !this.createBusy,
                onTap: () => {
                  const focus = this.createReceiptId;
                  this.closeCreate();
                  this.openOperationReceipts(focus);
                } }).id('create_view_receipt')
              UiChip({ label: '已核对，恢复创建', viewId: 'create_release', isEnabled: !this.createBusy,
                onTap: () => {
                  this.createUnknown = false;
                  this.createReceiptId = '';
                  this.errorText = '';
                } }).id('create_release')
            }.width('100%').alignItems(VerticalAlign.Center)
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .padding(10)
          .borderRadius(12)
          .backgroundColor(palette(this.paletteId).bg2)
          .border({ width: 1, color: palette(this.paletteId).line })
        }
        Scroll() {
          Column({ space: 10 }) {
            UiSectionHead({ title: '工作区', viewId: 'create_workspace' })
            if (this.folderParent) {
              Text(this.folderParent).fontSize(13).fontColor(palette(this.paletteId).muted).width('100%').maxLines(3)
              TextInput({ text: this.folderName, placeholder: '新文件夹名称' }).maxLength(160).id('new_folder_name')
                .onChange((value: string) => { this.folderName = value; })
                .enabled(!this.folderCreated && !this.createBusy && !this.folderUnconfirmed)
              Text(this.folderCreated ? '已创建目录，未自动重复创建。' : '在此目录新建文件夹，登记工作区并打开会话。')
                .fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
            } else if (this.workspaces.length === 0) {
              Text(this.createBusy ? '正在读取工作区…' : '主机暂无可选工作区')
                .fontSize(FONT.body).fontColor(palette(this.paletteId).muted)
              if (!this.createBusy && !this.createUnknown) {
                UiChip({ label: '管理工作区', viewId: 'create_manage', isEnabled: !this.createBusy,
                  onTap: () => this.openWorkspaceManager() }).id('create_manage_workspaces')
              }
            }
            ForEach(this.folderParent ? [] : this.workspaces, (item: Workspace) => {
              Column({ space: 4 }) {
                Text(item.title || item.path || '未命名工作区').fontSize(16).fontColor(palette(this.paletteId).ink)
                if (item.title && item.path) Text(item.path).fontSize(13).fontColor(palette(this.paletteId).muted)
              }.width('100%').alignItems(HorizontalAlign.Start)
                .padding({ left: 13, right: 13, top: 12, bottom: 12 })
                .borderRadius(palette(this.paletteId).radius)
                .backgroundColor(this.selectedWorkspace === item.workspaceId ?
                  palette(this.paletteId).accentSoft : palette(this.paletteId).surface)
                .border({ width: 1, color: this.selectedWorkspace === item.workspaceId ?
                  palette(this.paletteId).accentLine : palette(this.paletteId).line })
                .onClick(() => { if (!this.createBusy) this.selectedWorkspace = item.workspaceId; })
            }, (item: Workspace): string => item.workspaceId)
            UiSectionHead({ title: '对话类型', viewId: 'create_preset' })
            Column() {
              Button('跟随主机默认').type(ButtonType.Normal).width('100%').height('100%')
                .fontSize(13)
                .fontColor(this.selectedPreset === '' ? palette(this.paletteId).accentText : palette(this.paletteId).ink)
                .backgroundColor(Color.Transparent)
                .enabled(!this.createBusy).onClick(() => { this.selectedPreset = ''; })
            }
            .width('100%').height(44)
            .backgroundColor(this.selectedPreset === '' ? palette(this.paletteId).accentSoft :
              palette(this.paletteId).surface)
            .border({ width: 1, color: this.selectedPreset === '' ? palette(this.paletteId).accentLine :
              palette(this.paletteId).line })
            .borderRadius(10)
            .clip(true)
            ForEach(this.presets, (item: AgentPreset) => {
              Column() {
                Button((item.name || item.id) + (item.isDefault ? '（主机默认）' : '') + (item.broken ? ' · 暂不可用' : ''))
                  .type(ButtonType.Normal).width('100%').height('100%').fontSize(13)
                  .fontColor(this.selectedPreset === item.id ? palette(this.paletteId).accentText :
                    palette(this.paletteId).ink)
                  .backgroundColor(Color.Transparent)
                  .enabled(!this.createBusy && !item.broken).onClick(() => { this.selectedPreset = item.id; })
              }
              .width('100%').height(44)
              .backgroundColor(this.selectedPreset === item.id ? palette(this.paletteId).accentSoft :
                palette(this.paletteId).surface)
              .border({ width: 1, color: this.selectedPreset === item.id ?
                palette(this.paletteId).accentLine : palette(this.paletteId).line })
              .borderRadius(10)
              .clip(true)
            }, (item: AgentPreset): string => item.id)
          }.width('100%').alignItems(HorizontalAlign.Start)
        }
        .width('100%')
        .constraintSize({ maxHeight: 280 })
        .align(Alignment.Top)
        .scrollBar(BarState.Off)
        Row({ space: SPACE.sm }) {
          UiChip({ label: '取消', viewId: 'create_cancel', isEnabled: !this.createBusy,
            onTap: () => this.closeCreate() }).id('cancel_create')
          this.setupPrimary(() => this.createBusy ? '处理中…' : '创建会话', 'create_session',
            () => (!!this.selectedWorkspace || (!!this.folderParent && !!this.folderName.trim())) &&
              !this.createBusy && !this.createUnknown && !this.folderUnconfirmed,
            () => { void this.createSession(); })
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding({ left: SPACE.xl, right: SPACE.xl })
    }
  }

  @Builder
  private notificationSettings() {
    Scroll() {
      this.notificationSettingsContent()
    }.width('100%').height('100%').align(Alignment.Top).constraintSize({ maxWidth: this.metrics().formMaxWidth })
  }

  // 通知与后台（v8）：UiPageHead + UiGroupHead / UiGroup / UiRow 分组，行内状态用 12 muted 描述，
  // 右侧开关/授权/检测/刷新/系统设置改为 32 高 UiChip。开关与授权判据、全部既有 id 不变。
  @Builder
  private notificationSettingsContent() {
    Column({ space: 18 }) {
      UiPageHead({ title: '通知提醒',
        subtitle: '应用在前台时可接收审批、提问和任务结果通知；重新打开应用后可以补收网关仍保留的任务结果。',
        subtitleSize: 13, viewId: 'notification_settings' }) {
        UiIconButton({ symbol: 'arrow_left', viewId: 'notification_close', iconImage: customIcon(this.paletteId, 'back'), isEnabled: !this.notificationBusy,
          onTap: () => { this.showNotificationSettings = false; } }).id('close_notification_settings')
      }
      this.alert()
      UiGroupHead({ title: '通知', viewId: 'notification_notice' })
      UiGroup({ viewId: 'notification_notice_group' }) {
        UiRow({ controlId: 'notification_messages', title: '审批、提问与任务结果',
          description: '应用在前台时接收通知，点通知可打开请求或会话。', symbol: 'bell', first: true,
          onTap: () => {} }) {
          UiChip({ label: this.messageNotices ? '关闭' : '开启', viewId: 'notification_messages_toggle',
            isEnabled: this.messageNoticesReady && !this.messageNoticesSaving,
            onTap: () => { void this.changeMessageNotices(); } }).id('message_notices_toggle')
        }
        UiRow({ controlId: 'notification_permission', title: '系统通知权限',
          description: this.notificationAllowed === undefined ? '正在读取或暂时无法读取权限' :
            (this.notificationAllowed ? '系统已允许通知' : '系统尚未允许通知'),
          symbol: 'info_circle', first: false, onTap: () => {} }) {
          if (this.notificationAllowed !== true) {
            UiChip({ label: '开启通知', viewId: 'notification_request', isEnabled: !this.notificationBusy,
              onTap: () => { void this.changeNotificationPermission(false); } }).id('request_notifications')
          }
        }
        if (this.notificationFeedback) {
          Text(this.notificationFeedback)
            .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
            .width('100%').padding({ left: 14, right: 14, bottom: 10 })
        }
        UiRow({ controlId: 'notification_system', title: '系统通知设置',
          description: '在系统设置里允许通知、选择横幅与声音。', symbol: 'slider_horizontal_2', first: false,
          onTap: () => {} }) {
          UiChip({ label: '系统设置', viewId: 'notification_system_chip', isEnabled: !this.notificationBusy,
            onTap: () => { void this.changeNotificationPermission(true); } }).id('system_notification_settings')
        }
      }
      UiGroupHead({ title: '本机测试通知', viewId: 'notification_test' })
      Column({ space: 8 }) {
        Text(this.testNoticeStatus || (this.messageNotices ? '使用实际通知渠道，不会创建任务或提交审批。' :
          '请先开启审批、提问与任务结果通知。')).fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
        Flex({ wrap: FlexWrap.Wrap }) {
          ForEach(['审批提醒', '本轮结束', '执行失败'], (label: string, index: number) => {
            UiChip({ label: label, viewId: 'test_notice_' + index, isEnabled: !this.testingNotice && this.messageNotices,
              onTap: () => { void this.sendTestNotice(['approval', 'ended', 'error'][index]); } })
              .margin({ right: 6, bottom: 4 })
          }, (label: string) => label)
        }.width('100%')
      }.padding(14).backgroundColor(palette(this.paletteId).bg2).borderRadius(14).width('100%')
      UiGroupHead({ title: '后台检查', viewId: 'notification_background' })
      UiGroup({ viewId: 'notification_background_group' }) {
        UiRow({ controlId: 'background_poll', title: '后台检查',
          description: backgroundTierHint(this.backgroundPollMinutes, this.connected,
            this.notificationAllowed === true),
          symbol: 'clock', first: true, onTap: () => {} }) {
          UiChip({ label: backgroundMinutesLabel(this.backgroundPollMinutes),
            viewId: 'notification_background_current', isEnabled: false,
            onTap: () => {} }).id('background_poll_current')
        }
        Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.Start }) {
          UiChip({ label: this.backgroundPollOptionLabel(0), viewId: this.backgroundPollOptionId(0),
            current: this.backgroundPollMinutes === 0,
            isEnabled: this.backgroundPollReady && !this.backgroundPollBusy,
            onTap: () => { void this.selectBackgroundPoll(0); } }).id('background_poll_off')
            .margin({ right: 8, bottom: 8 })
          UiChip({ label: this.backgroundPollOptionLabel(20), viewId: this.backgroundPollOptionId(20),
            current: this.backgroundPollMinutes === 20,
            isEnabled: this.backgroundPollReady && !this.backgroundPollBusy,
            onTap: () => { void this.selectBackgroundPoll(20); } }).id('background_poll_20')
            .margin({ right: 8, bottom: 8 })
          UiChip({ label: this.backgroundPollOptionLabel(30), viewId: this.backgroundPollOptionId(30),
            current: this.backgroundPollMinutes === 30,
            isEnabled: this.backgroundPollReady && !this.backgroundPollBusy,
            onTap: () => { void this.selectBackgroundPoll(30); } }).id('background_poll_30')
            .margin({ right: 8, bottom: 8 })
          UiChip({ label: this.backgroundPollOptionLabel(60), viewId: this.backgroundPollOptionId(60),
            current: this.backgroundPollMinutes === 60,
            isEnabled: this.backgroundPollReady && !this.backgroundPollBusy,
            onTap: () => { void this.selectBackgroundPoll(60); } }).id('background_poll_60')
            .margin({ right: 8, bottom: 8 })
        }
        .width('100%')
        .padding({ left: 14, right: 14, bottom: 4 })
        Text('上次后台检查：' + this.backgroundPollChecked())
          .id('background_poll_checked').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
          .width('100%').padding({ left: 14, right: 14, bottom: 4 })
        if (this.backgroundPollMinutes > 0 && !this.backgroundPollRegistered &&
          !this.backgroundPollUnsupported && this.connected) {
          Text('系统尚未确认后台任务登记。')
            .id('background_poll_unregistered').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
            .width('100%').padding({ left: 14, right: 14, bottom: 4 })
        }
        Text(BACKGROUND_TIER_CAVEAT)
          .id('background_poll_limit').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
          .width('100%').padding({ left: 14, right: 14, bottom: 10 })
        if (this.backgroundPollFeedback) {
          Text(this.backgroundPollFeedback)
            .id('background_poll_feedback').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
            .width('100%').padding({ left: 14, right: 14, bottom: 10 })
        }
      }
      if (this.connected) {
        UiGroupHead({ title: '离线推送', viewId: 'notification_push' })
        UiGroup({ viewId: 'notification_push_group' }) {
          UiRow({ controlId: 'notification_push_readiness', title: '离线推送诊断',
            description: '检查本机推送能力与主机推送配置。', symbol: 'magnifyingglass', first: true,
            onTap: () => {} }) {
            UiChip({ label: this.checkingPushReadiness ? '检测中…' : '检测', viewId: 'notification_check_push',
              isEnabled: this.notificationAllowed === true && !this.checkingPushReadiness,
              onTap: () => { void this.checkPushReadiness(); } }).id('check_push_readiness')
          }
          if (this.pushReadiness && this.notificationAllowed === true) {
            Text(pushReadinessText(this.pushReadiness))
              .id('push_readiness_status').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
              .width('100%').padding({ left: 14, right: 14, bottom: 10 })
          }
          UiRow({ controlId: 'notification_offline', title: '离线审批与提问',
            description: '退到后台后仍可接收审批与提问提醒。', symbol: 'square_stack_3d', first: false,
            onTap: () => {} }) {
            if (this.offlinePush?.configured) {
              UiChip({ label: this.offlinePush.expiresAt > Date.now() ? '关闭' : '开启',
                viewId: 'notification_offline_toggle', isEnabled: !this.offlinePushBusy,
                onTap: () => { void this.changeOfflinePush(); } }).id('offline_push_toggle')
            } else if (this.gateway?.securePushTransport) {
              UiChip({ label: '刷新', viewId: 'notification_offline_refresh',
                onTap: () => { void this.refreshOfflinePush(); } }).id('refresh_offline_push')
            }
          }
          if (!this.gateway?.securePushTransport) {
            Text(this.gateway?.quickTunnel ? '加密快速入口不支持离线推送，可启用后台定时检查。' :
              '离线推送需要 HTTPS 或加密中转。')
              .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
              .width('100%').padding({ left: 14, right: 14, bottom: 10 })
          } else if (this.offlinePush?.configured === false) {
            Text('此功能需要主机配置推送服务和独立设备密钥。')
              .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
              .width('100%').padding({ left: 14, right: 14, bottom: 10 })
          } else if (this.offlinePush?.expiresAt && this.offlinePush.expiresAt > Date.now()) {
            Text('当前主机已注册离线通知。')
              .id('offline_push_registered').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
              .width('100%').padding({ left: 14, right: 14, bottom: 10 })
          }
          if (this.offlinePushFeedback) {
            Text(this.offlinePushFeedback)
              .id('offline_push_feedback').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
              .width('100%').padding({ left: 14, right: 14, bottom: 10 })
          }
        }
        UiGroupHead({ title: '峰谷提醒', viewId: 'notification_peak' })
        UiGroup({ viewId: 'notification_peak_group' }) {
          UiRow({ controlId: 'notification_peak', title: '峰谷提醒',
            description: '使用当前主机 dsh-cost-meter 的峰谷规则。', symbol: 'clock', first: true,
            onTap: () => {} }) {
            UiChip({ label: this.peakReminder.enabled ? '关闭' : '开启', viewId: 'notification_peak_toggle',
              isEnabled: this.peakReminder.ready,
              onTap: () => this.peakReminders?.setEnabled(!this.peakReminder.enabled) }).id('peak_reminder_toggle')
          }
          Text(this.peakReminder.status)
            .id('peak_reminder_status').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
            .width('100%').padding({ left: 14, right: 14, bottom: this.peakReminder.enabled ? 4 : 10 })
          if (this.peakReminder.enabled) {
            if (this.peakReminder.phase) {
              Text(this.peakReminder.phase)
                .id('peak_reminder_phase').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
                .width('100%').padding({ left: 14, right: 14, bottom: 4 })
            }
            if (this.peakReminder.next) {
              Text(this.peakReminder.next)
                .id('peak_reminder_next').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
                .width('100%').padding({ left: 14, right: 14, bottom: 4 })
            }
            Column() {
              UiChip({ label: '刷新规则', viewId: 'notification_peak_refresh',
                onTap: () => this.peakReminders?.refresh() }).id('peak_reminder_refresh')
            }
            .width('100%')
            .alignItems(HorizontalAlign.End)
            .padding({ left: 14, right: 14, bottom: 10 })
          }
        }
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
      .padding({ left: SPACE.xl, right: SPACE.xl, top: SPACE.md, bottom: 24 })
  }

  // 待处理请求（v8 页面）：UiPageHead（「待处理请求」+「N 条」副标题 + 返回 icon）+ 每条一张卡片
  // （surface + 1px line + radius 16：请求类型 chip、会话名 15/600、摘要 13 ink、12 muted 等待说明、
  // 底部「处理/查看」主 chip + 「会话」次 chip）；详情沿用同一套卡片与 chip。跳转行为与 id 不变。
  @Builder
  private pendingForm() {
    Column({ space: 14 }) {
      Row({ space: 8 }) {
        UiIconButton({ symbol: 'arrow_left', viewId: 'close_pending', iconImage: customIcon(this.paletteId, 'back'), isEnabled: !this.pendingBusy,
          onTap: () => this.closePending() }).id('close_pending')
        Column() {
          UiPageHead({ title: !this.selectedPending && this.reviewTab === 'records' ? '审批记录' : '待处理请求',
            subtitle: this.reviewTab === 'records' && !this.selectedPending ? this.visibleReviews().length + ' 条' : this.pendingFeedback !== '' ? this.pendingFeedback : this.visiblePending().length + ' 条',
            viewId: 'pending' })
        }.layoutWeight(1)
      }.width('100%').alignItems(VerticalAlign.Center)
      this.alert()
      Scroll() {
        Column({ space: 12 }) {
          if (!this.selectedPending) {
            Flex({ wrap: FlexWrap.Wrap }) {
              ForEach(['全部', '审批', '提问', '记录'], (label: string, index: number) => {
                UiChip({ label: label, viewId: 'pending_tab_' + index, current: this.reviewTab === ['all', 'approval', 'question', 'records'][index],
                  onTap: () => { this.reviewTab = ['all', 'approval', 'question', 'records'][index]; } })
                  .margin({ right: 6, bottom: 4 })
              }, (label: string) => label)
            }.width('100%')
            if (this.reviewTab === 'records') {
              Text('按本机授权保留最近 40 条。不会保存请求参数、审查原文或 AI 摘要。')
                .fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
              ForEach(this.visibleReviews(), (row: ReviewRow, index: number) => {
                Column({ space: 6 }) {
                  Text(row.tool + ' · ' + reviewOutcome(row.outcome)).fontSize(15).fontWeight(600)
                    .fontColor(palette(this.paletteId).ink).width('100%')
                  Text(row.source + ' · ' + new Date(row.at).toLocaleString()).fontSize(13)
                    .fontColor(palette(this.paletteId).muted).width('100%')
                  Text(this.pendingSessionTitle(row.sessionId)).fontSize(13).maxLines(2)
                    .fontColor(palette(this.paletteId).muted).width('100%')
                }.width('100%').padding(12).backgroundColor(palette(this.paletteId).bg2).borderRadius(12)
                  .id('review_record_' + index)
              }, (row: ReviewRow) => JSON.stringify(row))
              if (this.visibleReviews().length === 0) {
                Text('暂无审批记录').fontSize(15).fontColor(palette(this.paletteId).muted)
              }
            } else if (this.visiblePending().length === 0) {
              Text('当前没有待处理请求').fontSize(FONT.title).fontColor(palette(this.paletteId).muted)
            }
            ForEach(this.visiblePending(), (request: PendingRequest) => {
              Column({ space: 8 }) {
                Row({ space: 8 }) {
                  Row() {
                    Text(this.pendingKindLabel(request.kind)).fontSize(11.5).fontWeight(FontWeight.Medium)
                      .fontColor(palette(this.paletteId).accentText)
                  }
                  .height(24)
                  .padding({ left: 10, right: 10 })
                  .borderRadius(999)
                  .backgroundColor(palette(this.paletteId).accentSoft)
                  .border({ width: 1, color: palette(this.paletteId).accentLine })
                  Text(this.pendingSessionTitle(request.sessionId)).fontSize(15).fontWeight(600)
                    .fontColor(palette(this.paletteId).ink).layoutWeight(1).maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                }.width('100%').alignItems(VerticalAlign.Center)
                Text(this.pendingSummary(request)).fontSize(FONT.body).fontColor(palette(this.paletteId).ink)
                  .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
                Text(this.pendingMeta(request)).fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
                  .maxLines(1).width('100%')
                Row({ space: SPACE.sm }) {
                  UiChip({ label: '会话', viewId: 'pending_session_' + request.rpcId,
                    isEnabled: this.findListedSession(request.sessionId) !== undefined && !this.pendingBusy,
                    onTap: () => {
                      const session = this.findListedSession(request.sessionId);
                      if (session) {
                        this.showPending = false;
                        this.openSession(session);
                      }
                    } }).id('pending_session_' + request.rpcId)
                  Blank()
                  UiChip({ label: request.kind === 'approval' ? '处理' : '查看',
                    viewId: 'pending_open_' + request.rpcId, isEnabled: !this.pendingBusy, current: true,
                    onTap: () => {
                      this.selectedPending = request.key;
                      this.pendingFeedback = '';
                      this.errorText = '';
                    } }).id('pending_open_' + request.rpcId)
                }.width('100%').alignItems(VerticalAlign.Center)
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start)
              .padding({ left: 13, right: 13, top: 12, bottom: 12 })
              .borderRadius(16)
              .backgroundColor(palette(this.paletteId).surface)
              .border({ width: 1, color: palette(this.paletteId).line })
              .onClick(() => {
                this.selectedPending = request.key;
                this.pendingFeedback = '';
                this.errorText = '';
              })
            }, (request: PendingRequest): string => request.key + ':' + request.rpcId)
          } else {
            ForEach(this.pendingRequests.filter(item => item.key === this.selectedPending), (request: PendingRequest) => {
              Column({ space: 10 }) {
                Text(request.title).fontSize(20).fontWeight(FontWeight.Bold).fontColor(palette(this.paletteId).ink)
                Text(this.pendingSessionTitle(request.sessionId)).fontSize(13).fontColor(palette(this.paletteId).muted)
                if (request.kind === 'approval') {
                  Text(reviewSource(request.reviewReason)).fontSize(13).fontColor(palette(this.paletteId).muted)
                  if (canSummarize(request.reviewReason)) {
                    if (this.summaryText(request)) {
                      Text(this.summaryText(request)).id('approval_summary_result').fontSize(14)
                        .fontColor(palette(this.paletteId).ink).width('100%')
                    } else if (this.summaryConfirm === this.summaryKey(request)) {
                      Text('将工具名称和审查理由交给此会话模型生成中文摘要，会消耗额度。摘要仅供参考，不改变审批决定。')
                        .fontSize(14).fontColor(palette(this.paletteId).ink).width('100%')
                      Row({ space: 8 }) {
                        UiChip({ label: '取消', viewId: 'approval_summary_cancel', onTap: () => { this.summaryConfirm = ''; } })
                        UiChip({ label: '确认生成', viewId: 'approval_summary_confirm', current: true,
                          onTap: () => { void this.generateSummary(request); } })
                      }
                    } else {
                      UiChip({ label: 'AI 中文摘要 · 消耗额度', viewId: 'approval_summary_open',
                        onTap: () => { this.summaryConfirm = this.summaryKey(request); } })
                    }
                  }
                  Text(request.detail || '主机没有提供更多审批详情。').fontSize(FONT.title)
                    .fontColor(palette(this.paletteId).ink)
                    .textSelectable(TextSelectableMode.SELECTABLE_UNFOCUSABLE).width('100%')
                    .padding(12)
                    .backgroundColor(palette(this.paletteId).bg2)
                    .border({ width: 1, color: palette(this.paletteId).line })
                    .borderRadius(12)
                  Row({ space: SPACE.sm }) {
                    UiChip({ label: '拒绝', viewId: 'pending_reject', isEnabled: !this.pendingBusy,
                      onTap: () => this.decide(request, false) }).id('reject_approval')
                    UiChip({ label: '允许一次', viewId: 'pending_allow', isEnabled: !this.pendingBusy,
                      current: true, onTap: () => this.decide(request, true) }).id('allow_approval')
                  }
                } else {
                  QuestionForm({
                    questions: request.questions, busy: this.pendingBusy,
                    planReadOnly: this.archivedIds.includes(request.sessionId),
                    onSubmit: (answers: QuestionAnswer[]): void => this.answer(request, answers)
                  })
                }
              }.alignItems(HorizontalAlign.Start).width('100%')
            }, (request: PendingRequest): string => request.key + ':' + request.rpcId + ':' + planRevision(request.questions))
          }
        }.width('100%').padding({ bottom: 20 }).alignItems(HorizontalAlign.Start)
      }.width('100%').layoutWeight(1).align(Alignment.Top)
    }.width('100%').height('100%').constraintSize({ maxWidth: 720 }).padding(18)
  }

  // 待处理卡片的纯展示字段：摘要 / 等待说明（PendingRequest 没有时间字段，不臆造时间）。
  // 类型 chip 复用上面的 pendingKindLabel(kind)，与侧栏「待处理与回执」的文案一致。
  private pendingSummary(request: PendingRequest): string {
    if (request.kind === 'approval') {
      const line = request.detail.split('\n').find(value => value.trim() !== '') ?? '';
      return line !== '' ? line : request.title;
    }
    const question = request.questions.length > 0 ? request.questions[0].question : '';
    return question !== '' ? question : request.title;
  }

  private pendingMeta(request: PendingRequest): string {
    return request.kind === 'approval' ? '等待允许或拒绝' : '等待回答';
  }

  private pendingSessionTitle(sessionId: string): string {
    const session = this.findListedSession(sessionId);
    if (session) return sessionTitle(session);
    if (this.active?.sessionId === sessionId) return sessionTitle(this.active);
    return sessionId;
  }

  private closePlanHistory(): void {
    if (this.selectedPlanSeq >= 0) this.selectedPlanSeq = -1;
    else this.showPlanHistory = false;
  }

  @Builder
  private planHistoryView() {
    Column({ space: 14 }) {
      Row({ space: 8 }) {
        UiIconButton({ symbol: 'arrow_left', viewId: 'close_plan_history', iconImage: customIcon(this.paletteId, 'back'),
          onTap: () => this.closePlanHistory() }).id('close_plan_history')
        Column() {
          UiPageHead({ title: '历史计划', viewId: 'plan_history' })
        }.layoutWeight(1)
      }.width('100%').alignItems(VerticalAlign.Center)
      Scroll() {
        Column({ space: 10 }) {
          if (this.selectedPlanSeq < 0) {
            ForEach(this.planRecords, (record: PlanRecord) => {
              Column({ space: 4 }) {
                Text(record.title).fontSize(FONT.title).fontWeight(600).fontColor(palette(this.paletteId).ink)
                Text(planOutcomeLabel(record)).fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
              }.width('100%').alignItems(HorizontalAlign.Start)
                .borderRadius(palette(this.paletteId).radius)
                .padding({ left: 13, right: 13, top: 12, bottom: 12 })
                .backgroundColor(palette(this.paletteId).surface)
                .border({ width: 1, color: palette(this.paletteId).line })
                .onClick(() => this.selectedPlanSeq = record.seq)
            }, (record: PlanRecord) => String(record.seq) + ':' + record.outcome)
          } else {
            ForEach(this.planRecords.filter(record => record.seq === this.selectedPlanSeq), (record: PlanRecord) => {
              Column({ space: 9 }) {
                Text(planOutcomeLabel(record)).fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
                MarkdownView({ source: record.document, viewId: 'history_plan_' + record.seq })
              }.width('100%').alignItems(HorizontalAlign.Start)
            }, (record: PlanRecord) => String(record.seq) + ':' + record.outcome)
          }
        }.width('100%').alignItems(HorizontalAlign.Start)
      }.width('100%').layoutWeight(1).align(Alignment.Top)
    }.width('100%').height('100%').constraintSize({ maxWidth: 720 }).padding(18)
  }

  @Builder
  private sendPreferenceButton(value: SendPreference, title: string) {
    UiChip({ label: title, viewId: 'send_preference_' + value, current: this.sendPreference === value,
      onTap: () => this.selectSendPreference(value) }).id('send_preference_' + value)
      .accessibilitySelected(this.sendPreference === value)
  }

  @Builder
  private sendPreferences() {
    Column({ space: 6 }) {
      Text('会话繁忙时，长按发送键可切换本次发送方式。').fontSize(12)
        .fontColor(palette(this.paletteId).muted).width('100%')
      Row({ space: 6 }) {
        this.sendPreferenceButton('off', '关闭长按')
        this.sendPreferenceButton('queue', '轻点排队')
        this.sendPreferenceButton('steer', '轻点插队')
      }.width('100%')
      if (this.sendPreferenceError) {
        Text(this.sendPreferenceError).width('100%').fontSize(12).fontColor(palette(this.paletteId).error)
      }
    }.width('100%')
  }

  // 弹层默认底色取自系统，文字可能仍沿用启动时的主题。两者都跟随当前皮肤。
  private menuOptions(): MenuOptions {
    return { backgroundColor: palette(this.paletteId).surface, backgroundBlurStyle: BlurStyle.NONE };
  }

  @Builder
  private workspaceMenu() {
    Menu() {
      MenuItem({ content: '全部工作区' }).onClick(() => { this.workspaceFilter = ''; })
      ForEach(this.catalogWorkspaces, (item: Workspace) => {
        MenuItem({ content: item.title || item.path || '未命名工作区' })
          .onClick(() => { this.workspaceFilter = item.workspaceId; })
      }, (item: Workspace) => item.workspaceId)
    }.fontColor(palette(this.paletteId).ink)
  }

  // 输入卡「+」的开合：sheet 打开时先收起输入法，草稿/引用/选中态一概不动。
  private openComposerSheet(): void {
    if (this.showComposerSheet) return;
    try {
      this.composerInput.stopEditing();
    } catch (_error) {
    }
    this.showComposerSheet = true;
  }

  private closeComposerSheet(): void {
    if (!this.showComposerSheet) return;
    this.showComposerSheet = false;
  }

  // sheet 行点击：先收起 sheet（不阻塞动画）再执行原动作，原动作的异步调用方式保持不变。
  private runComposerSheetAction(action: () => void): void {
    this.showComposerSheet = false;
    action();
  }

  // 输入卡「+」的 v8 底部 sheet：遮罩 + 贴底容器 + 把手 + 标题 + 关闭由 UiSheet 统一提供，
  // 内容仍是四行入口；id（close_composer_sheet 等）、动作与开合逻辑沿用原菜单。
  @Builder
  private composerSheet() {
    UiSheet({ viewId: 'composer_sheet', title: '添加', heightMode: 'auto',
      closeControlId: 'close_composer_sheet', maskLabel: '关闭添加菜单', closeLabel: '关闭添加菜单',
      onClose: () => this.closeComposerSheet() }) {
      Column() {
        UiRow({ controlId: 'pick_chat_image', title: '图片',
          description: '从相册选择，最多 ' + MAX_DRAFT_IMAGES + ' 张', symbol: 'picture', symbolSize: 24,
          first: true,
          isEnabled: !this.choosingImages && !this.sending && !this.sendUncertain &&
            this.draftImages.length < MAX_DRAFT_IMAGES,
          onTap: () => this.runComposerSheetAction(() => { void this.chooseImages(); }) })
        UiRow({ controlId: 'pick_chat_file',
                  iconImage: customIcon(this.paletteId, skinControlSlot('pick_chat_file')), title: '附件', description: '主机文件或本机文件',
          symbol: 'doc_text', symbolSize: 24, first: false,
          isEnabled: !this.choosingImages && !this.sending && !this.sendUncertain &&
            this.draftFiles.length < MAX_DRAFT_FILES,
          onTap: () => this.runComposerSheetAction(() => { void this.chooseFiles(); }) })
        UiRow({ controlId: 'open_references', title: '引用文件或会话', description: '把文件/会话内容带进指令',
          symbol: 'quote', symbolSize: 24, first: false, isEnabled: this.canReference(),
          onTap: () => this.runComposerSheetAction(() => {
            if (this.referenceEdit) this.closeReferences(true);
            else this.loadReferences(openReference(this.draft, this.referenceSelection));
          }) })
        if (voiceDictationSupported()) {
          UiRow({ controlId: 'open_voice_draft', title: '语音输入', description: '本机语音转文字',
            symbol: 'mic', symbolSize: 24, first: false,
            isEnabled: !this.choosingImages && !this.sending && !this.sendUncertain,
            onTap: () => this.runComposerSheetAction(() => this.openVoice()) })
        }
      }.width('100%')
    }
  }

  // 对话页「更多操作」菜单：原 chip 行的入口全部收进来，id 与动作不变。
  @Builder
  private sessionActionsMenu() {
    Menu() {
      MenuItem({ content: uiLabel('子任务', this.uiLanguage) }).id('open_subagents')
        .enabled(!this.sending && !this.sendUncertain)
        .onClick(() => {
          this.subagentUpdates = [];
          this.showSubagents = true;
        })
      if (!this.isActiveRecord()) {
        MenuItem({ content: uiLabel('文件', this.uiLanguage) }).id('open_session_files')
          .onClick(() => this.openFiles(this.active?.cwd ?? ''))
        MenuItem({ content: uiLabel('队列', this.uiLanguage) }).id('open_queue')
          .onClick(() => { this.showQueue = true; })
        MenuItem({ content: uiLabel('电脑画面', this.uiLanguage) }).id('open_computer_frame')
          .enabled(!this.sending && !this.sendUncertain)
          .onClick(() => this.openHostTools('capture'))
        MenuItem({ content: uiLabel('洞察', this.uiLanguage) }).id('open_session_insights')
          .enabled(!this.sending && !this.sendUncertain)
          .onClick(() => this.openSessionInsights())
        if (this.active && this.goalFor(this.active.sessionId)) {
          MenuItem({ content: '目标' }).id('open_goals').onClick(() => {
            this.goalMessage = '';
            this.showGoals = true;
          })
        }
      }
      MenuItem({ content: uiLabel('连接状态', this.uiLanguage) }).id('open_chat_connection_status')
        .onClick(() => this.openConnectionStatus())
      if (!this.isActiveRecord() && this.pendingRequests.some(item => item.sessionId === this.active?.sessionId)) {
        MenuItem({ content: uiLabel('查看待处理请求', this.uiLanguage) }).id('open_session_pending')
          .onClick(() => this.openPending(this.active?.sessionId))
      }
      if (this.planRecords.length) {
        MenuItem({ content: uiLabel('历史计划', this.uiLanguage) }).id('open_plan_history')
          .onClick(() => this.showPlanHistory = true)
      }
      if (!this.isActiveRecord() && this.turnChanges.length) {
        MenuItem({ content: '回合改动' }).id('open_turn_changes')
          .onClick(() => this.openTurnChanges(0))
      }
      MenuItem({ content: '刷新对话' }).id('refresh_conversation').onClick(() => {
        void this.refreshSessions();
        void this.refreshHistory(false);
      })
    }.fontColor(palette(this.paletteId).ink)
  }

  // 标题行主按钮文案：窄屏/大字体只保留「+」，按钮仍有 40 高触控区与无障碍文案。
  @Builder
  private newSessionLabel() {
    Row({ space: 4 }) {
      Text('+').fontSize(16).fontWeight(600).fontColor(palette(this.paletteId).onAccent)
      if (!this.compactWidth()) {
        Text(uiLabel('新会话', this.uiLanguage)).fontSize(14).fontWeight(650).fontColor(palette(this.paletteId).onAccent)
      }
    }
  }

  @Builder
  private sessionList() {
    Column({ space: SPACE.md }) {
      // 顶栏：品牌点 + 品牌名/当前主机；右侧只有插件快捷与连接胶囊。
      Row({ space: 8 }) {
        Row({ space: 5 }) {
          if (customIcon(this.paletteId, 'avatar')) {
            Image(customIcon(this.paletteId, 'avatar')).width(32).height(32).borderRadius(16)
              .objectFit(ImageFit.Cover).draggable(false)
          } else {
            Row().width(8).height(8).borderRadius(4)
              .linearGradient({ angle: 135, colors: [[palette(this.paletteId).accent, 0],
                [palette(this.paletteId).accentText, 1]] })
          }
          Column({ space: 0 }) {
            Text('DSH Remote').fontSize(13.5).fontWeight(650).fontColor(palette(this.paletteId).ink)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            Text(this.brandSubtitle()).id('host_settings').fontSize(11).fontWeight(FontWeight.Medium)
              .fontColor(palette(this.paletteId).muted).maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .onClick(() => {
                if (this.sidebarPanelKey !== 'groups') this.openSidebarPanel('groups');
                this.openSidebar();
              })
          }.alignItems(HorizontalAlign.Start).constraintSize({ maxWidth: this.metrics().brandMaxWidth })
          SymbolGlyph($r('sys.symbol.layout_left_right')).fontSize(19)
            .fontColor([palette(this.paletteId).muted])
        }
        .layoutWeight(1)
        .padding({ left: 2, right: 5, top: 2, bottom: 2 })
        .borderRadius(11)
        .backgroundColor(this.sidebarOpen ? palette(this.paletteId).accentSoft : Color.Transparent)
        .id('open_app_sidebar')
        .accessibilityText('打开侧栏')
        .clickEffect({ level: ClickEffectLevel.LIGHT })
        .onClick(() => this.openSidebar())
        Blank()
        Button() {
          SymbolGlyph($r('sys.symbol.square_grid_2x2')).fontSize(24)
            .fontColor([palette(this.paletteId).accentText])
        }.type(ButtonType.Normal).width(44).height(44).padding(0).backgroundColor(Color.Transparent)
        .id('open_plugin_shortcuts').accessibilityText('插件中心').onClick(() => this.openPlugins())
        UiPill({ status: this.connectionTone(), label: this.connectionLabel(), viewId: 'conn_badge',
          onTap: () => this.openConnectionStatus() }).id('conn_badge')
      }.width('100%').alignItems(VerticalAlign.Center)
      // 标题行：24sp/700 + 实心「+ 新会话」。
      Row({ space: 8 }) {
        Text(uiLabel(this.showArchived ? '已归档' : '会话', this.uiLanguage)).fontSize(FONT.page).fontWeight(700)
          .fontColor(palette(this.paletteId).ink).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        Button({ type: ButtonType.Normal }) {
          this.newSessionLabel()
        }.height(40)
        .padding({ left: 12, right: 12 })
        .borderRadius(14)
        .backgroundColor(palette(this.paletteId).accent)
        .id('open_create')
        .accessibilityText('新建会话')
        .onClick(() => { void this.openCreate(); })
      }.width('100%').alignItems(VerticalAlign.Center)
      if (this.computerList().length > 1 || (this.profiles.length > 0 && !this.hadPersonalDevice())) {
        Scroll() {
          Row({ space: 8 }) {
            ForEach(this.computerList(), (pc: Computer) => {
              UiChip({ label: pc.name, literal: true, current: pc.active, viewId: 'switch_' + pc.id,
                onTap: () => {
                  if (pc.active) this.openDeviceHub();
                  else { this.leavingCatalog(); void this.openComputer(pc.selected.id, ''); }
                } })
            }, (pc: Computer) => pc.id + pc.name + pc.selected.id + String(pc.active))
            UiChip({ label: this.hadPersonalDevice() ? '跨电脑概览' : '整理旧版连接', viewId: 'device_overview',
              onTap: () => this.openDeviceHub(this.hadPersonalDevice()) })
          }
        }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).width('100%').align(Alignment.Start)
      }
      // 工作区行：整行下拉 + 右侧「…」。
      Row({ space: 8 }) {
        Row({ space: 6 }) {
          Text(this.workspaceFilterLabel()).fontSize(13).fontColor(palette(this.paletteId).ink)
            .layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          Text('▾').fontSize(12).fontColor(palette(this.paletteId).muted)
        }
        .height(38).layoutWeight(1).padding({ left: 12, right: 12 }).borderRadius(12)
        .backgroundColor(palette(this.paletteId).bg2)
        .border({ width: 1, color: palette(this.paletteId).line })
        .id('workspace_selector')
        .bindMenu(this.workspaceMenu, this.menuOptions())
        Column() {
          Button() {
            Text('…').fontSize(20).fontColor(palette(this.paletteId).muted)
          }.type(ButtonType.Normal).width('100%').height('100%').padding(0)
          .backgroundColor(Color.Transparent)
          .id('workspace_more').accessibilityText('管理工作区')
          .onClick(() => this.openWorkspaceManager())
        }
        .width(38).height(38)
        .backgroundColor(palette(this.paletteId).bg2)
        .border({ width: 1, color: palette(this.paletteId).line })
        .borderRadius(12)
        .clip(true)
      }.width('100%')
      // 分区头 + 排序：右侧是 34 高的小控件，点按在「按时间/按工作区」间切换。
      Row({ space: 6 }) {
        Text(uiLabel(this.showArchived ? '已归档' : '最近会话', this.uiLanguage)).fontSize(12.5).fontWeight(500)
          .fontColor(palette(this.paletteId).muted).maxLines(1).layoutWeight(1)
        Row({ space: 4 }) {
          Text(this.sessionSort === 'time' ? '按时间' : '按工作区').fontSize(12)
            .fontColor(palette(this.paletteId).muted)
          Text('▾').fontSize(11).fontColor(palette(this.paletteId).muted)
        }
        .height(34).padding({ left: 10, right: 10 }).borderRadius(10)
        .backgroundColor(palette(this.paletteId).surface)
        .border({ width: 1, color: palette(this.paletteId).line })
        .id(this.sessionSort === 'time' ? 'sort_sessions_time' : 'sort_sessions_workspace')
        .accessibilityText(this.sessionSort === 'time' ? '按时间排序' : '按工作区排序')
        .onClick(() => this.selectSessionSort(this.sessionSort === 'time' ? 'workspace' : 'time'))
      }.width('100%').alignItems(VerticalAlign.Center)
      if (this.pendingRequests.length > 0) {
        UiChip({ label: '待处理 ' + this.pendingRequests.length, viewId: 'open_pending_badge',
          onTap: () => this.openPending() }).id('open_pending_badge')
      }
      if (this.sortError) {
        Text(this.sortError).width('100%').fontSize(12).fontColor(palette(this.paletteId).error)
      }
      if (!this.wideLayout || !this.active) this.alert()
      if (this.catalogIsEmpty()) {
        this.catalogEmpty()
      }
      // 会话列表：一张 77% panelGlass + backdropBlur 的分组容器包住平铺行（与 UiGroup 的 translucent
      // 同口径；真机的 backgroundBlurStyle 是近不透明材料层，会盖住玻璃和立绘，故列表用 backdropBlur），
      // 行间 1px line；模糊半径集中在 Appearance.PANEL_BLUR_RADIUS。
      // 跨设备接续指针仍由网关保存并在进出会话时读取/发布，但客户端暂不在首页展示接续卡。
      // 空态时不渲染列表（Visibility.None 不占位），由上面的 catalogEmpty 居中占满剩余高度。
      List({ space: 0, scroller: this.catalogScroller }) {
        ForEach(this.catalogRows(), (row: CatalogRow) => {
          ListItem() {
            if (row.session) {
              Row({ space: 8 }) {
                Column({ space: 3 }) {
                  Row({ space: 6 }) {
                    Text(row.label).layoutWeight(1).fontSize(FONT.title).fontWeight(600)
                      .fontColor(palette(this.paletteId).ink).maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                    if (row.pinned) {
                      Text(uiLabel('置顶', this.uiLanguage)).fontSize(FONT.caption).fontColor(palette(this.paletteId).accentText)
                    }
                  }.width('100%')
                  Row({ space: 0 }) {
                    Text(this.sessionWorkspaceLabel(row.session) !== '' ?
                      this.sessionWorkspaceLabel(row.session) : '工作区')
                      .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
                    Text(sessionTimeLabel(row.session.updatedAt ?? row.session.createdAt))
                      .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).maxLines(1)
                      .textAlign(TextAlign.End).layoutWeight(1).padding({ left: 8 })
                  }.width('100%').alignItems(VerticalAlign.Center)
                  if (!this.showArchived && this.sessionRunning(row.session)) {
                    Text(uiLabel('运行中', this.uiLanguage)).fontSize(FONT.meta)
                      .fontColor(palette(this.paletteId).muted).maxLines(1)
                  }
                }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                Row() {
                  Text('›').fontSize(20).fontColor(palette(this.paletteId).muted)
                }.width(22).padding({ left: 8 }).justifyContent(FlexAlign.End)
              }.width('100%')
                .padding({ left: 14, right: 14, top: 12, bottom: 12 })
                .backgroundColor(this.active?.sessionId === row.session?.sessionId ?
                  palette(this.paletteId).accentSoft :
                  (this.pressedCatalog === row.session?.sessionId ? palette(this.paletteId).panel2 :
                    Color.Transparent))
                .accessibilitySelected(this.active?.sessionId === row.session?.sessionId)
                .id('catalog_session_' + row.session?.sessionId)
                .enabled(!this.sending && !this.sendUncertain)
                .clickEffect({ level: ClickEffectLevel.LIGHT, scale: 0.99 })
                .transition(TransitionEffect.OPACITY.combine(TransitionEffect.translate({ y: 6 }))
                  .animation({ duration: 220, curve: Curve.EaseOut }))
                .onTouch((event: TouchEvent) => {
                  if (event.type === TouchType.Down) this.pressedCatalog = row.session?.sessionId ?? '';
                  else if (event.type === TouchType.Up || event.type === TouchType.Cancel) this.pressedCatalog = '';
                })
                .onClick(() => {
                  const session = this.findListedSession(row.session?.sessionId ?? '');
                  if (session && !this.sending && !this.sendUncertain) this.openSession(session);
                })
            } else {
              Text(row.label).fontSize(12).fontWeight(500).fontColor(palette(this.paletteId).muted)
                .width('100%').padding({ left: 14, right: 14, top: 10, bottom: 4 })
            }
          }
        }, (row: CatalogRow) => row.key + ':' + row.label + ':' + String(row.pinned))
      }.width('100%').layoutWeight(1)
        .backgroundColor(palette(this.paletteId).panelGlass)
        .backdropBlur(PANEL_BLUR_RADIUS)
        .borderRadius(16)
        .border({ width: 1, color: palette(this.paletteId).line })
        .divider({ strokeWidth: 1, color: palette(this.paletteId).line, startMargin: 14, endMargin: 14 })
        .clip(true)
        .onAppear(() => this.restoreCatalog())
        .visibility(this.catalogIsEmpty() ? Visibility.None : Visibility.Visible)
    }.width('100%').height('100%').constraintSize({ maxWidth: this.metrics().contentMaxWidth })
      .padding({ left: this.metrics().gutter, right: this.metrics().gutter, top: 8, bottom: 4 })
  }

  // 会话首页空态：图标 + 标题 + 说明居中；替换原先「空列表上方只留一行字」的观感。
  @Builder
  private catalogEmpty() {
    Column({ space: 8 }) {
      SymbolGlyph($r('sys.symbol.text_bubble_left_2')).fontSize(28)
        .fontColor([palette(this.paletteId).muted])
      Text(this.showArchived ? '暂无已归档会话' : '这个主机目前没有日常会话')
        .fontSize(FONT.title).fontWeight(600).fontColor(palette(this.paletteId).ink)
        .textAlign(TextAlign.Center).maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
      Text(this.showArchived ? '在会话操作里归档的会话会出现在这里。' : '连接主机上的 DSH 后，新会话会出现在这里。')
        .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
        .textAlign(TextAlign.Center).maxLines(3)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
    }
    .width('100%')
    .layoutWeight(1)
    .padding({ left: 24, right: 24, top: 24, bottom: 24 })
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Center)
    .id('session_catalog_empty')
  }

  // 计划模式收进输入卡：chip 只在主机报过计划状态（或正在切换）时出现，状态说明用同一行的 11sp 单行
  // 文本，「刷新模式 / 已核对，恢复切换」压成两个 30 高小 chip；无计划、无错误时输入卡不增加高度。
  private planModeVisible(): boolean {
    return this.activePlan() !== undefined || this.activePlanChange() !== undefined;
  }

  private planModeActivated(): boolean {
    return this.activePlan()?.active === true;
  }

  private planModeToggleable(): boolean {
    const plan = this.activePlan();
    return !!plan && !plan.pending && !this.activePlanChange() && !this.isActiveReadOnly() && !this.activeSlash();
  }

  // 注意：ArkUI 的 Button 同时设 border 与 borderRadius 会丢圆角，外层 Column 再 clip 又会把
  // 内层描边在四角裁断（docs/harmonyos-ui-parity.md §4.5）。这里按正确写法把背景/描边/圆角/裁切
  // 全放在外层容器，内层 Button 透明无边框，只负责点击与文案。
  @Builder
  private planModeChip() {
    Column() {
      Button() {
        Row({ space: 6 }) {
          if (this.planModeActivated()) {
            Row().width(6).height(6).borderRadius(3).backgroundColor(palette(this.paletteId).accentText)
          }
          Text(this.planModeActivated() ? '计划模式' : '计划').fontSize(12).fontWeight(FontWeight.Medium)
            .fontColor(this.planModeActivated() ?
              palette(this.paletteId).accentText : palette(this.paletteId).muted)
            .maxLines(1)
        }.alignItems(VerticalAlign.Center)
      }
      .type(ButtonType.Normal)
      .height('100%')
      .padding({ left: 10, right: 10 })
      .backgroundColor(Color.Transparent)
      .enabled(this.planModeToggleable())
      .id('toggle_plan_mode')
      .accessibilityText(this.planModeActivated() ? '退出计划模式' : '开启计划模式')
      .accessibilitySelected(this.planModeActivated())
      .onClick(() => { void this.togglePlanMode(); })
    }
    .height(32)
    .backgroundColor(this.planModeActivated() ?
      palette(this.paletteId).accentSoft : palette(this.paletteId).bg2)
    .border({ width: 1, color: this.planModeActivated() ?
      palette(this.paletteId).accentLine : palette(this.paletteId).line })
    .borderRadius(10)
    .clip(true)
    .opacity(this.planModeToggleable() ? 1 : 0.45)
  }

  // 异常态才出现的一行：两个恢复小 chip + 一行 11sp 错误；调用处先判空，空闲时连 6vp 行距也不占。
  // 小 chip 同样把背景/描边/圆角/裁切放在外层 Column，内层 Button 透明无边框。
  @Builder
  private planModeActions() {
    Column({ space: 6 }) {
      if (this.activePlanChange()?.phase === 'unknown') {
        Row({ space: 8 }) {
          Text('切换结果待核对，可刷新主机状态').fontSize(11).fontColor(palette(this.paletteId).muted)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
          Column() {
            Button('刷新模式').type(ButtonType.Normal).height('100%').fontSize(12)
              .fontColor(palette(this.paletteId).accentText)
              .backgroundColor(Color.Transparent)
              .padding({ left: 10, right: 10 })
              .id('refresh_plan_mode')
              .onClick(() => { void this.refreshSessions(false); })
          }
          .height(30)
          .backgroundColor(palette(this.paletteId).bg2)
          .border({ width: 1, color: palette(this.paletteId).line })
          .borderRadius(9)
          .clip(true)
          Column() {
            Button('已核对，恢复切换').type(ButtonType.Normal).height('100%').fontSize(12)
              .fontColor(palette(this.paletteId).accentText)
              .backgroundColor(Color.Transparent)
              .padding({ left: 10, right: 10 })
              .id('unlock_plan_mode')
              .onClick(() => {
                const change = this.activePlanChange();
                if (change?.phase === 'unknown') this.removePlanChange(change);
              })
          }
          .height(30)
          .backgroundColor(palette(this.paletteId).bg2)
          .border({ width: 1, color: palette(this.paletteId).line })
          .borderRadius(9)
          .clip(true)
        }.width('100%').alignItems(VerticalAlign.Center)
      }
      if (this.planError) {
        Text(this.planError).fontSize(11).fontColor(palette(this.paletteId).error)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
          .id('plan_mode_error')
      }
    }.width('100%')
  }

  private planModeLabel(): string {
    const change = this.activePlanChange();
    if (change?.phase === 'sending') return '正在提交切换命令…';
    if (change?.phase === 'awaiting') return '等待主机确认计划模式…';
    const plan = this.activePlan();
    if (!plan) return '等待主机提供计划模式状态';
    if (plan.pending) return plan.active ? '计划模式正在退出…' : '计划模式正在开启…';
    return plan.active ? '计划模式已开启' : '计划模式未开启';
  }

  // 斜杠命令建议（v8 浮层）：surface + 1px line + 圆角 14 + 阴影，行高 46；最多 6 条，
  // 底部一行「N 条匹配」。命令名 13/600 ink、提示与描述 11 muted 单行，按压 panel2。
  // id（slash_option_<name>）、点击回填与输入时按前缀筛选的键盘行为不变。
  @Builder
  private slashSuggestions() {
    Column() {
      if (this.slashLoading) {
        Row() {
          Text('正在读取主机命令…').fontSize(12).fontColor(palette(this.paletteId).muted)
        }.width('100%').height(46).padding({ left: 12, right: 12 }).alignItems(VerticalAlign.Center)
      } else if (this.slashUnavailable) {
        Row({ space: 8 }) {
          Text('暂时无法读取主机命令').fontSize(12).fontColor(palette(this.paletteId).muted)
            .layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          UiChip({ label: '重试', viewId: 'slash_retry', onTap: () => { void this.loadSlashCatalog(); } })
            .id('slash_retry')
        }.width('100%').height(46).padding({ left: 12, right: 12 }).alignItems(VerticalAlign.Center)
      } else if (this.visibleSlashRows().length === 0) {
        Row() {
          Text('没有匹配的命令或技能').fontSize(12).fontColor(palette(this.paletteId).muted)
        }.width('100%').height(46).padding({ left: 12, right: 12 }).alignItems(VerticalAlign.Center)
      } else {
        Column({ space: 2 }) {
          ForEach(this.visibleSlashRows().slice(0, 6), (item: SlashEntry) => {
            Button({ type: ButtonType.Normal, stateEffect: false }) {
              Row({ space: 8 }) {
                Text('/').fontSize(13).fontWeight(FontWeight.Medium).fontColor(palette(this.paletteId).muted)
                  .width(14).textAlign(TextAlign.Center)
                Column({ space: 1 }) {
                  Row({ space: 6 }) {
                    // 命令名优先：不参与弹性挤压，至少 96vp；长签名交给 hint 截断。
                    Text(item.name).fontSize(13).fontWeight(600).fontColor(palette(this.paletteId).ink)
                      .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                      .constraintSize({ minWidth: 96 })
                    if (item.hint !== '') {
                      Text(item.hint).fontSize(11).fontColor(palette(this.paletteId).muted)
                        .layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                    }
                  }.width('100%')
                  if (item.description || item.skill) {
                    Text((item.skill ? '技能 · ' : '') + item.description).fontSize(11)
                      .fontColor(palette(this.paletteId).muted).maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
                  }
                }.layoutWeight(1).alignItems(HorizontalAlign.Start)
              }.width('100%').height('100%').padding({ left: 12, right: 12 })
                .alignItems(VerticalAlign.Center)
                .backgroundColor(this.slashPressed === item.name ? palette(this.paletteId).panel2 : Color.Transparent)
                .borderRadius(10)
            }
            .id('slash_option_' + item.name)
            .width('100%')
            .height(46)
            .padding(0)
            .backgroundColor(Color.Transparent)
            .onTouch((event: TouchEvent) => {
              if (event.type === TouchType.Down) this.slashPressed = item.name;
              else if (event.type === TouchType.Up || event.type === TouchType.Cancel) this.slashPressed = '';
            })
            .onClick(() => {
              this.slashPressed = '';
              this.draft = '/' + item.name + ' ';
              this.slashPanel = false;
            })
          }, (item: SlashEntry) => item.name)
        }.width('100%')
        Row() {
          Text(this.visibleSlashRows().length + ' 条匹配').fontSize(11)
            .fontColor(palette(this.paletteId).muted).maxLines(1)
        }.width('100%').padding({ left: 12, right: 12, top: 6, bottom: 6 })
          .border({ width: { top: 1 }, color: palette(this.paletteId).line })
      }
    }.width('100%').padding(6).borderRadius(14).backgroundColor(palette(this.paletteId).surface)
      .border({ width: 1, color: palette(this.paletteId).line })
      .shadow({ radius: 14, color: palette(this.paletteId).shadow, offsetX: 0, offsetY: 4 })
      .alignItems(HorizontalAlign.Start).id('slash_suggestions')
  }

  // 会话 ZIP 导出提示（v8）：一张 bg2 + 1px line + radius 12 的卡片，动作全部是 32 高 chip。
  @Builder
  private zipExportStatus() {
    Column({ space: 8 }) {
      if (this.sessionZip?.staged) {
        Text('会话 ZIP 已下载').id('zip_export_ready').fontSize(FONT.body)
          .fontColor(palette(this.paletteId).ink)
        Row({ space: SPACE.sm }) {
          UiChip({ label: this.savingZip ? '正在保存…' : '保存 ZIP', viewId: 'zip_save',
            isEnabled: !this.savingZip, current: true,
            onTap: () => { void this.saveSessionZip(); } }).id('save_session_zip')
          UiChip({ label: '放弃', viewId: 'zip_discard', isEnabled: !this.savingZip,
            onTap: () => this.clearSessionZip() }).id('discard_session_zip')
        }
      } else if (this.sessionZip?.error) {
        Text(this.sessionZip?.error).id('zip_export_error').fontSize(FONT.body)
          .fontColor(palette(this.paletteId).error).maxLines(3)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        Row({ space: SPACE.sm }) {
          UiChip({ label: '重试下载', viewId: 'zip_retry',
            onTap: () => { if (this.sessionZip) void this.downloadSessionZip(this.sessionZip.sessionId); } })
            .id('retry_session_zip')
          UiChip({ label: '关闭', viewId: 'zip_close', onTap: () => this.clearSessionZip() })
            .id('close_session_zip_error')
        }
      } else {
        Text('正在下载会话 ZIP · ' + ((this.sessionZip?.received ?? 0) / 1048576).toFixed(1) + ' MiB')
          .id('zip_export_progress').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
        if (this.zipBackgroundSupport !== 'idle') {
          Text(transferSupportLabel(this.zipBackgroundSupport)).id('zip_export_background')
            .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
        }
        if (this.sessionZip?.total) {
          Progress({ value: this.sessionZip?.received ?? 0, total: this.sessionZip?.total }).width('100%')
            .color(palette(this.paletteId).accent)
        }
        Row({ space: SPACE.sm }) {
          UiChip({ label: '取消下载', viewId: 'zip_cancel',
            onTap: () => this.cancelZipDownload() }).id('cancel_session_zip')
        }
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding(10).borderRadius(12)
      .backgroundColor(palette(this.paletteId).bg2)
      .border({ width: 1, color: palette(this.paletteId).line })
  }

  // 分支确认（v8）：从整页改成贴底 sheet——标题「从此处分支」、高度自适应（上限 62%）。
  // 说明 13 ink（当前会话/行为）、要点 12 muted；底部「取消」chip + 满宽主按钮。
  // 保留 confirm_fork / cancel_fork / close_fork_confirmation 等 id 与回调；回执核对仍在 forkStatus()。
  @Builder
  private forkConfirmation() {
    UiSheet({ viewId: 'fork_confirmation', title: '从此处分支', heightMode: 'max62',
      closeControlId: 'close_fork_confirmation', maskLabel: '关闭分支确认', closeLabel: '关闭分支确认',
      onClose: () => this.closeForkChoice() }) {
      Column({ space: 10 }) {
        if (this.active) {
          Text(this.pendingSessionTitle(this.active.sessionId)).fontSize(13)
            .fontColor(palette(this.paletteId).ink).width('100%').maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        if (this.forkChoice?.summary) {
          Text(this.forkChoice?.summary).fontSize(12).fontColor(palette(this.paletteId).muted)
            .maxLines(5).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
            .padding(10).borderRadius(12)
            .backgroundColor(palette(this.paletteId).bg2)
            .border({ width: 1, color: palette(this.paletteId).line })
        }
        Text('新会话包含截至所选回合的历史。创建后可在分支中继续对话。')
          .fontSize(12).fontColor(palette(this.paletteId).muted).width('100%')
        Row({ space: SPACE.sm }) {
          UiChip({ label: '取消', viewId: 'cancel_fork', onTap: () => this.closeForkChoice() })
            .id('cancel_fork')
          UiPrimaryButton({ label: '创建分支', viewId: 'confirm_fork',
            onTap: () => { void this.submitFork(); } }).id('confirm_fork').layoutWeight(1)
        }.width('100%').alignItems(VerticalAlign.Center)
      }.width('100%').alignItems(HorizontalAlign.Start)
        .padding({ left: SPACE.xl, right: SPACE.xl, bottom: SPACE.sm })
    }
  }

  // 分支回执核对（v8）：一张 bg2 + 1px line + radius 12 的提示卡，动作为 32 高 chip。
  @Builder
  private forkStatus() {
    if (this.activeFork()?.phase === 'unknown') {
      Column({ space: 8 }) {
        Text('分支结果待确认。查询回执后可核对会话列表。').id('fork_uncertain')
          .fontSize(FONT.body).fontColor(palette(this.paletteId).error).width('100%')
        if (this.activeFork()?.receiptId) {
          Text('操作编号 ' + this.activeFork()?.receiptId).fontSize(FONT.meta)
            .fontColor(palette(this.paletteId).muted).width('100%')
        }
        Row({ space: SPACE.sm }) {
          UiChip({ label: '查询分支回执', viewId: 'fork_verify',
            onTap: () => { void this.verifyFork(); } }).id('verify_fork_receipt')
          if (this.activeFork()?.checked) {
            UiChip({ label: '已核对，恢复操作', viewId: 'fork_release',
              onTap: () => this.releaseFork() }).id('release_fork_receipt')
          }
        }.width('100%')
      }.width('100%').alignItems(HorizontalAlign.Start).padding(10).borderRadius(12)
        .backgroundColor(palette(this.paletteId).bg2)
        .border({ width: 1, color: palette(this.paletteId).line })
    } else {
      Text(this.activeFork()?.phase === 'checking' ? '正在核对分支…' : '正在创建分支…').id('fork_running')
        .fontSize(FONT.body).fontColor(palette(this.paletteId).muted)
    }
  }

  @Builder
  private deliveryCard(seq: number) {
    Column({ space: 8 }) {
      Text('交付文件').fontSize(14).fontColor(palette(this.paletteId).muted)
      ForEach(this.deliveryCards.get(seq)?.files ?? [], (file: DeliveredFile) => {
        Button({ type: ButtonType.Normal, stateEffect: true }) {
          Column({ space: 4 }) {
            Text(file.name).fontSize(16).fontWeight(FontWeight.Medium).fontColor(palette(this.paletteId).ink)
              .width('100%').maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
              .wordBreak(WordBreak.BREAK_ALL)
            if (file.description) {
              Text(file.description).fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
                .maxLines(4).textOverflow({ overflow: TextOverflow.Ellipsis })
            }
          }.width('100%').alignItems(HorizontalAlign.Start).padding(12)
        }.id('delivered_file_' + seq + '_' + file.index).width('100%').borderRadius(12)
          .backgroundColor(palette(this.paletteId).bubble).onClick(() => this.openDeliveredFile(seq, file))
      }, (file: DeliveredFile): string => String(file.index) + ':' + file.path + ':' + file.description)
    }.id('delivery_card_' + seq).width('91%').constraintSize({ maxWidth: 580 }).alignItems(HorizontalAlign.Start)
      .padding(12).borderRadius(14).backgroundColor(palette(this.paletteId).card)
      .border({ width: 1, color: palette(this.paletteId).line })
  }

  private currentReasoning(key: string, source: string): ReasoningTranslationView | undefined {
    // ArkUI tracks this state read so an arriving translation updates the same Scroll.
    if (!this.reasoningTranslationVersion && !this.reasoningTranslation?.enabledNow) return undefined;
    return this.reasoningTranslation?.viewFor(this.active?.sessionId ?? '', key, source);
  }

  private reasoningText(key: string, source: string): string {
    const view = this.currentReasoning(key, source);
    return view && view.view === 'translated' ? view.text : source;
  }

  private expandReasoning(key: string, source: string): void {
    if (this.active && source) void this.reasoningTranslation?.expand(this.active.sessionId, key, source);
  }

  private toggleHistoryReasoning(key: string, source: string): void {
    if (this.reasoningRowsOpen.includes(key)) {
      this.reasoningRowsOpen = this.reasoningRowsOpen.filter(item => item !== key);
    } else {
      this.reasoningRowsOpen = this.reasoningRowsOpen.concat([key]);
      this.expandReasoning(key, source);
    }
  }

  @Builder
  private reasoningBody(key: string, source: string) {
    if (this.currentReasoning(key, source)) {
      Row({ space: 6 }) {
        if (this.currentReasoning(key, source)?.ready) {
          UiChip({ label: this.currentReasoning(key, source)?.view === 'original' ? '看译文' : '看原文',
            viewId: 'translation_toggle_' + key, onTap: () => { this.reasoningTranslation?.toggle(key); } })
        }
        if (this.currentReasoning(key, source)?.pending) {
          Text('翻译中…').fontSize(12).fontColor(palette(this.paletteId).muted)
        } else if (this.currentReasoning(key, source)?.failed) {
          UiChip({ label: '重试翻译', viewId: 'translation_retry_' + key,
            onTap: () => { void this.reasoningTranslation?.retry(this.active?.sessionId ?? '', key, source); } })
        }
      }.width('100%')
    }
    Scroll() {
      Text(this.reasoningText(key, source)).id(key + '_reasoning_text').fontSize(12)
        .fontColor(palette(this.paletteId).ink).width('100%').wordBreak(WordBreak.BREAK_WORD)
    }.width('100%').constraintSize({ maxHeight: 180 }).scrollBar(BarState.Auto)
    .padding(8).borderRadius(8).backgroundColor(palette(this.paletteId).codeBg)
  }

  @Builder
  private historyReasoning(key: string, source: string) {
    Row({ space: 6 }) {
      Text(this.reasoningRowsOpen.includes(key) ? '⌄' : '›').fontSize(14).fontColor(palette(this.paletteId).muted)
      Text('✦ 思考过程').fontSize(13).fontColor(palette(this.paletteId).muted).layoutWeight(1)
      Text(this.reasoningRowsOpen.includes(key) ? '收起' : '展开').fontSize(12)
        .fontColor(palette(this.paletteId).accentText)
    }.width('100%').height(40).padding({ left: 12, right: 12 })
    .backgroundColor(palette(this.paletteId).codeBg).borderRadius(10)
    .id('toggle_reasoning_' + key).onClick(() => { this.toggleHistoryReasoning(key, source); })
    if (this.reasoningRowsOpen.includes(key)) {
      this.reasoningBody(key, source)
    }
  }

  @Builder
  private chatMessage(message: Message) {
    Row() {
      Column({ space: 3 }) {
        if (message.user) {
          Row() {
            Text('我').fontSize(11).fontColor(palette(this.paletteId).muted)
          }.width('100%').justifyContent(FlexAlign.Start)
        }
        if (message.seq === this.searchHitSeq) {
          Text('搜索命中').id('located_search_message').fontSize(11)
            .fontColor(message.user ? palette(this.paletteId).onAccent : palette(this.paletteId).accentText)
        }
        Column({ space: 6 }) {
          if (message.reasoning) this.historyReasoning(String(message.seq), message.reasoning)
          if (message.user) {
            if (message.text) {
              Text(message.text).fontSize(15).fontColor(palette(this.paletteId).onAccent)
                .wordBreak(WordBreak.BREAK_WORD)
            }
          } else if (message.text) MarkdownView({ source: message.text, viewId: 'message_' + message.seq })
          // 历史工具调用：每个 tool-call 块一行折叠小卡，默认收起；展开内容在 ToolCallRow 内滚动。
          if (this.chatPrefs.showTools && !message.user && message.tools.length > 0) {
            ForEach(message.tools, (tool: ToolBlockView, index: number) => {
              ToolCallRow({ tool: tool, viewKey: message.seq + '_' + index,
                expanded: this.toolRowExpanded(message.seq, index),
                onToggle: () => this.toggleToolRow(message.seq, index) })
            }, (tool: ToolBlockView, index: number) => index + ':' + tool.key)
          }
          ForEach(message.images, (item: ConversationImage, index: number) => {
            Button('图片 · ' + item.name).type(ButtonType.Normal).borderRadius(8).fontSize(13)
              .fontColor(message.user ? palette(this.paletteId).onAccent : palette(this.paletteId).accentText)
              .backgroundColor(message.user ? palette(this.paletteId).accentLine : palette(this.paletteId).accentSoft)
              .id('chat_image_' + message.seq + '_' + index).onClick(() => { void this.openImage(item); })
          }, (item: ConversationImage, index: number) => index + ':' + item.name)
          ForEach(message.files, (item: ConversationFile, index: number) => {
            Button(this.savingChatFile === message.seq + '_' + index ? '正在保存…' : '保存附件 · ' + item.name)
              .type(ButtonType.Normal).borderRadius(8).fontSize(13)
              .fontColor(message.user ? palette(this.paletteId).onAccent : palette(this.paletteId).accentText)
              .backgroundColor(message.user ? palette(this.paletteId).accentLine : palette(this.paletteId).accentSoft)
              .id('chat_file_' + message.seq + '_' + index)
              .enabled(!this.savingChatFile).onClick(() => { void this.saveChatFile(message.seq + '_' + index, item); })
          }, (item: ConversationFile, index: number) => index + ':' + item.attachmentId + ':' + item.name)
          if (!this.isActiveRecord() && this.changesByReply.has(message.seq)) {
            Button('查看改动').type(ButtonType.Normal).id('changes_from_' + message.seq).fontSize(12).height(30)
              .borderRadius(9)
              .fontColor(message.user ? palette(this.paletteId).onAccent : palette(this.paletteId).accentText)
              .backgroundColor(message.user ? palette(this.paletteId).accentLine : palette(this.paletteId).accentSoft)
              .onClick(() => this.openTurnChanges(this.changesByReply.get(message.seq) ?? 0))
          }
          // 逐条助手消息的紧凑 meta（复制本条 / 单条用量 / 单条时间）：放在卡片内容末尾，
          // 卡片已是确定宽度，meta 取 100% 就是卡片内容宽，时间右对齐不会越出卡片圆角。
          if (!message.user) {
            MessageMetaBar({ viewKey: String(message.seq), text: message.text, time: message.time,
              usage: message.usage })
          }
        }.alignItems(HorizontalAlign.Start)
          // 卡片吃满外层列：助手消息的确定宽度只在最外层 Column 给一次（96%）；
          // 卡片内的 ToolCallRow 与卡片末尾的 MessageMetaBar 都按卡片内容宽取 100%。
          // 用户气泡保持内容宽度（auto），不因这里的 100% 被撑成满宽。
          .width(message.user ? 'auto' : '100%')
          .constraintSize({ maxWidth: message.user ? '90%' : '100%' })
          .padding(message.user ?
            { left: 14, right: 14, top: 10, bottom: 10 } :
            { left: 14, right: 14, top: 12, bottom: 12 })
          .borderRadius(message.user ? 16 : 14)
          .backgroundColor(message.user ? palette(this.paletteId).accent : palette(this.paletteId).surface)
          .border({ width: message.seq === this.searchHitSeq ? 2 : (message.user ? 0 : 1),
            color: message.seq === this.searchHitSeq ? palette(this.paletteId).accentText :
              palette(this.paletteId).line })
      }.alignItems(message.user ? HorizontalAlign.End : HorizontalAlign.Start)
        // 唯一的确定宽度：助手 96%（外层 Row 是满宽，因此 96% 有确定基准），用户 auto。
        .width(message.user ? 'auto' : '96%')
        .constraintSize({ maxWidth: '96%' })
    }.width('100%').justifyContent(message.user ? FlexAlign.End : FlexAlign.Start)
      .transition(TransitionEffect.OPACITY.animation({ duration: 200, curve: Curve.EaseOut }))
  }

  @Builder
  private failureCard(failure: TurnFailure) {
    Column({ space: 6 }) {
      Text('运行出错').fontSize(13).fontWeight(600).fontColor(palette(this.paletteId).error)
      Text(failure.message).id('failure_text_' + failure.seq).fontSize(14).fontColor(palette(this.paletteId).ink)
        .width('100%').wordBreak(WordBreak.BREAK_WORD).copyOption(CopyOptions.LocalDevice)
      if (failure.facts) Text(failure.facts).fontSize(12).fontColor(palette(this.paletteId).muted)
      if (this.continuationAvailable(failure.seq)) {
        Column() {
          Button('继续生成').id('continue_turn_' + failure.seq).type(ButtonType.Normal)
            .height('100%').fontSize(13)
            .fontColor(palette(this.paletteId).accentText)
            .backgroundColor(Color.Transparent)
            .enabled(!this.sending && !this.sendUncertain && !this.activeSlash())
            .onClick(() => { void this.continueTurn(failure.seq); })
        }
        .height(32)
        .backgroundColor(palette(this.paletteId).accentSoft)
        .border({ width: 1, color: palette(this.paletteId).accentLine })
        .borderRadius(9)
        .clip(true)
      }
    }.width('91%').constraintSize({ maxWidth: 580 })
      .padding({ left: 11, right: 11, top: 8, bottom: 8 }).borderRadius(10)
      .id('turn_failure_' + failure.seq).backgroundColor(palette(this.paletteId).surface)
      .border({ width: { left: 3, top: 1, right: 1, bottom: 1 },
        color: { left: palette(this.paletteId).error, top: palette(this.paletteId).line,
          right: palette(this.paletteId).line, bottom: palette(this.paletteId).line } })
      .alignItems(HorizontalAlign.Start)
  }

  // 继续生成回执（v8）：未知态用一张 bg2 + 1px line + radius 12 的提示卡，动作为 32 高 chip。
  @Builder
  private continuationStatus() {
    if (this.activeContinuation()?.phase === 'unknown') {
      Column({ space: 8 }) {
        Text('继续生成的结果待确认。').id('continuation_unknown').fontSize(FONT.body)
          .fontColor(palette(this.paletteId).error).width('100%')
        if (this.activeContinuation()?.receiptId) {
          Text('操作编号 ' + this.activeContinuation()?.receiptId).id('continuation_id')
            .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width('100%')
          UiChip({ label: '核对结果', viewId: 'continuation_check',
            onTap: () => { void this.verifyContinuation(); } }).id('check_continuation')
        }
        if (this.canDismissContinuation(this.activeContinuation())) {
          UiChip({ label: '关闭提示', viewId: 'continuation_dismiss',
            onTap: () => this.dismissContinuation() }).id('dismiss_continuation')
        }
      }.width('100%').alignItems(HorizontalAlign.Start).padding(10).borderRadius(12)
        .backgroundColor(palette(this.paletteId).bg2)
        .border({ width: 1, color: palette(this.paletteId).line })
    } else if (this.activeContinuation()?.phase === 'submitting' || this.activeContinuation()?.phase === 'checking') {
      Text('正在核对继续生成的回执…').id('continuation_working').fontSize(FONT.body)
        .fontColor(palette(this.paletteId).muted).width('100%')
    }
  }

  /**
   * LazyForEach 的历史行渲染（消息 / 回合结束 / 交付）。构建方式与原来完全一致，
   * 只换掉外层全量 ForEach；流式预览仍由列表尾部的两条独立 ListItem 承担。
   */
  @Builder
  private chatRowItem(row: ChatRow) {
    if (row.message) {
      this.chatMessage(row.message)
    } else if (row.delivery) {
      this.deliveryCard(row.seq)
    } else {
      Column({ space: 8 }) {
        if (row.seq === this.taskAnchorSeq && this.taskAnchorLabel) {
          Text(this.taskAnchorLabel).id('task_notice_event_' + row.seq).fontSize(14)
            .fontColor(palette(this.paletteId).accentText).padding(10).backgroundColor(palette(this.paletteId).bg2)
            .borderRadius(10).width('100%')
        }
        if (row.failure) this.failureCard(row.failure)
        if (this.turnResults.has(row.seq)) {
          TurnResultBar({ result: this.turnResults.get(row.seq), copyText: this.turnResultText(row.seq),
            expanded: this.expandedTurnUsage.includes(row.seq),
            forkAvailable: this.canFork() && this.turnResults.get(row.seq)?.assistantSeq !== undefined,
            forkEnabled: !this.sending && !this.sendUncertain && !this.activeFork(),
            onFork: () => this.chooseFork(row.seq), onToggle: () => this.toggleTurnUsage(row.seq) })
        }
      }.width('100%').alignItems(HorizontalAlign.Start)
    }
  }

  @Builder
  private sessionMoreButton() {
    Row({ space: 4 }) {
      Text(uiLabel('更多操作', this.uiLanguage)).fontSize(12).fontColor(palette(this.paletteId).muted)
      Text('▾').fontSize(11).fontColor(palette(this.paletteId).muted)
    }
    .height(32).padding({ left: 10, right: 10 }).borderRadius(10)
    .backgroundColor(palette(this.paletteId).surface)
    .border({ width: 1, color: palette(this.paletteId).line })
    .id('open_session_more').accessibilityText('更多会话操作')
    .bindMenu(this.sessionActionsMenu, this.menuOptions())
  }

  @Builder
  private conversation() {
    Column({ space: 10 }) {
      // 浮动顶栏：‹ + 会话标题 +（子代理）+「…」；刷新/操作收进「…」与侧栏。
      Row({ space: 6 }) {
        if (!this.wideLayout || this.returnToSearch || this.active?.origin === 'subagent') {
          UiIconButton({ symbol: 'arrow_left', viewId: 'back_to_sessions', iconImage: customIcon(this.paletteId, 'back'), isEnabled: !this.sending,
            onTap: () => this.backFromConversation() }).id('back_to_sessions')
            .accessibilityText(this.returnToSearch ? '搜索结果' : this.active?.origin === 'subagent' ? '父会话' : '返回')
        }
        Text(this.active ? this.pendingSessionTitle(this.active.sessionId) : '').layoutWeight(1).fontSize(15)
          .fontWeight(600).fontColor(palette(this.paletteId).ink).maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        if (this.active?.origin === 'subagent') {
          Text('子代理').fontSize(11).fontColor(palette(this.paletteId).muted)
            .height(24).padding({ left: 8, right: 8 }).borderRadius(999)
            .backgroundColor(palette(this.paletteId).bg2)
            .border({ width: 1, color: palette(this.paletteId).line })
        }
        if (this.metrics().compactHeight) this.sessionMoreButton()
        if (!this.isActiveRecord()) {
          Button() {
            Text('…').fontSize(20).fontColor(palette(this.paletteId).accentText)
          }.type(ButtonType.Normal).width(34).height(34).padding(0).borderRadius(10)
          .backgroundColor(palette(this.paletteId).surface)
          .id('open_session_actions').enabled(!this.sending)
          .accessibilityText('会话操作')
          .onClick(() => this.showSessionActions = true)
        }
      }.width('100%').padding({ left: 6, right: 6, top: 6, bottom: 6 })
        .backgroundColor(palette(this.paletteId).navGlass)
        .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, { colorMode: this.blurMode() })
        .borderRadius(18)
        .border({ width: 1, color: palette(this.paletteId).line })
        .shadow({ radius: 14, color: palette(this.paletteId).shadow, offsetX: 0, offsetY: 3 })
      if (!this.metrics().compactHeight) {
        // 工作区行：📁 工作区 › + 右侧同步条数。
        Row({ space: 6 }) {
          SymbolGlyph($r('sys.symbol.folder')).fontSize(14).fontColor([palette(this.paletteId).muted])
          Text(this.active && this.sessionWorkspaceLabel(this.active) !== '' ?
            this.sessionWorkspaceLabel(this.active) : '工作区').fontSize(FONT.meta)
            .fontColor(palette(this.paletteId).muted).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          Text('›').fontSize(14).fontColor(palette(this.paletteId).muted)
          Blank()
          if (!this.isActiveRecord() && this.messages.length > 0) {
            Text('最新记录已同步 ' + this.messages.length + ' 条').fontSize(FONT.caption)
              .fontColor(palette(this.paletteId).muted).maxLines(1)
          }
        }.width('100%').padding({ left: 6, right: 6 })
      }
      if (this.isActiveRecord()) {
        Text(uiLabel(this.active?.origin === 'subagent' ? '子任务记录 · 只读' : '只读记录', this.uiLanguage)).id('readonly_conversation')
          .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width('100%')
      } else if (this.isActiveArchived()) {
        Text(uiLabel('已归档', this.uiLanguage)).fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width('100%')
      }
      if (this.sessionNotice) {
        Text(this.sessionNotice).fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width('100%')
      }
      if (this.activeFork()) this.forkStatus()
      if (this.searchHistoryStatus) {
        Text(this.searchHistoryStatus).id('search_history_status').fontSize(14).fontColor(palette(this.paletteId).muted).width('100%')
      }
      // 计划模式不再独占输入卡上方：状态收进输入卡的状态行与 chip 行（见输入卡）。
      if (!this.metrics().compactHeight) {
        Row() {
          Blank()
          this.sessionMoreButton()
        }.width('100%')
      }
      this.alert()
      if (this.sessionZip && this.sessionZip.sessionId === this.active?.sessionId) this.zipExportStatus()
      if (this.activeSlash()?.phase === 'running') {
        Text('主机正在处理 /' + (this.activeSlash()?.name ?? '')).id('slash_running')
          .fontSize(FONT.body).fontColor(palette(this.paletteId).muted).width('100%')
      } else if (this.activeSlash()?.phase === 'unknown') {
        Column({ space: 8 }) {
          Text('/' + (this.activeSlash()?.name ?? '') + ' 的结果待确认。').id('slash_uncertain')
            .fontSize(FONT.body).fontColor(palette(this.paletteId).error).width('100%')
          if (this.activeSlash()?.operationId) {
            Text('操作编号 ' + this.activeSlash()?.operationId).fontSize(FONT.meta)
              .fontColor(palette(this.paletteId).muted).width('100%')
          }
          UiChip({ label: '已核对命令，恢复发送', viewId: 'slash_acknowledge',
            onTap: () => { if (this.active) this.setSlashRun(this.active.sessionId); } })
            .id('acknowledge_slash')
        }.width('100%').alignItems(HorizontalAlign.Start).padding(10).borderRadius(12)
          .backgroundColor(palette(this.paletteId).bg2)
          .border({ width: 1, color: palette(this.paletteId).line })
      }
      if (this.sendUncertain) {
        Column({ space: 8 }) {
          if (this.receiptId) {
            Text('操作编号 ' + this.receiptId).fontSize(FONT.meta)
              .fontColor(palette(this.paletteId).muted).width('100%')
          }
          Row({ space: 8 }) {
            // 只打开回执页按原编号查询，不重发；发送中的草稿仍保留在原会话。
            UiChip({ label: '查看回执', viewId: 'prompt_view_receipt', onTap: () => {
              this.openOperationReceipts(this.receiptId);
            } }).id('prompt_view_receipt')
            UiChip({ label: '已核对，恢复编辑', viewId: 'prompt_acknowledge', onTap: () => {
              this.sendUncertain = false;
              this.receiptId = '';
              this.errorText = '';
              this.openTaskNotice();
            } }).id('acknowledge_prompt')
          }.width('100%').alignItems(VerticalAlign.Center)
        }.width('100%').alignItems(HorizontalAlign.Start).padding(10).borderRadius(12)
          .backgroundColor(palette(this.paletteId).bg2)
          .border({ width: 1, color: palette(this.paletteId).line })
      }
      this.continuationStatus()
      List({ space: 10, scroller: this.scroller }) {
        if (this.chatRowCount > 0 || this.liveAnswer || this.liveReasoning) {
          ListItem() {
            Row({ space: 6 }) {
              Row().width(6).height(6).borderRadius(3)
                .backgroundColor(palette(this.paletteId).accentText)
              Text(uiLabel('对话', this.uiLanguage)).fontSize(12).fontColor(palette(this.paletteId).muted).maxLines(1)
              Blank()
              if (this.activeRunning()) {
                Text(uiLabel('运行中', this.uiLanguage)).fontSize(11).fontColor(palette(this.paletteId).warning).maxLines(1)
              }
            }.width('100%').padding({ left: 6, right: 6, top: 2, bottom: 2 })
            .id('chat_conversation_section')
          }
        }
        if (this.hasOlder) {
          ListItem() {
            Row() {
              UiChip({ label: '较早消息', viewId: 'older_messages', isEnabled: !this.loading,
                onTap: () => { void this.refreshHistory(true); } }).id('older_messages')
            }.width('100%').justifyContent(FlexAlign.Center)
          }
        }
        if (this.chatRowCount === 0 && !this.liveAnswer && !this.liveReasoning) {
          ListItem() {
            Column({ space: 8 }) {
              SymbolGlyph($r('sys.symbol.text_bubble_left_2')).fontSize(26)
                .fontColor([palette(this.paletteId).muted])
              Text(this.loading ? '正在载入会话…' : '这段会话暂无消息')
                .fontSize(15).fontColor(palette(this.paletteId).muted)
                .textAlign(TextAlign.Center).maxLines(2)
            }
            .width('100%')
            .padding({ left: 24, right: 24, top: 40, bottom: 24 })
            .justifyContent(FlexAlign.Center)
            .alignItems(HorizontalAlign.Center)
          }
        }
        // 长历史虚拟化：LazyForEach + 自实现 IDataSource，只构建可视窗口附近的行。
        LazyForEach(this.chatSource, (row: ChatRow) => {
          ListItem() {
            this.chatRowItem(row)
          }
        }, (row: ChatRow) => row.key)
        // 流式预览保持在列表尾部：只写 @State，不通知历史数据源，历史行不会重建。
        if (this.liveReasoning) {
          ListItem() {
            Column({ space: 6 }) {
              Row({ space: 6 }) {
                Text(this.reasoningExpanded ? '⌄' : '›').fontSize(14)
                  .fontColor(palette(this.paletteId).muted)
                Text('✦ 思考过程').fontSize(13).fontColor(palette(this.paletteId).muted).layoutWeight(1).maxLines(1)
                Text(this.reasoningExpanded ? '收起' : '展开').fontSize(11)
                  .fontColor(palette(this.paletteId).accentText)
              }.width('100%').height(40).padding({ left: 12, right: 12 })
              .alignItems(VerticalAlign.Center)
              .backgroundColor(palette(this.paletteId).codeBg)
              .borderRadius(10)
              .id('toggle_live_reasoning').onClick(() => { this.reasoningExpanded = !this.reasoningExpanded; })
              if (this.reasoningExpanded) {
                Scroll() {
                  Text(this.liveReasoning).id('live_reasoning_text').fontSize(11.5)
                    .fontColor(palette(this.paletteId).ink).width('100%')
                }.width('100%').constraintSize({ maxHeight: 180 }).scrollBar(BarState.Auto)
                .padding(8).borderRadius(8).backgroundColor(palette(this.paletteId).codeBg)
              }
            }.width('100%').alignItems(HorizontalAlign.Start)
          }
        }
        if (this.liveAnswer) {
          ListItem() {
            Column({ space: 6 }) {
              Text('DSH 正在回复').fontSize(11).fontColor(palette(this.paletteId).textDisabled).opacity(0.65)
              MarkdownView({ source: this.liveAnswer, streaming: true, viewId: 'live_answer_text' })
            }.constraintSize({ maxWidth: '94%' })
              .padding({ left: 12, right: 12, top: 10, bottom: 10 })
              .borderRadius(palette(this.paletteId).radius).backgroundColor(palette(this.paletteId).surface)
              .border({ width: 1, color: palette(this.paletteId).line })
              .alignItems(HorizontalAlign.Start)
              .transition(TransitionEffect.OPACITY.animation({ duration: 220, curve: Curve.EaseOut }))
          }
        }
      }.width('100%').layoutWeight(1).onScrollIndex((first: number, last: number) => {
        if (first >= 0) this.chatFirstVisible = first;
        // 滚动后只保留窗口附近的行对象，旧窗口释放（历史正文不复制）。
        if (first >= 0 && last >= first) {
          this.chatSource.retainWindow(first - this.chatListPrefix(), last - first + 1);
        }
      })
      if (!this.isActiveReadOnly()) {
        // 浮动输入卡：状态行（运行中 + 停止本轮）、无边框 textarea、指令/模型/脑力 chips、排队/插队发送。
        Column({ space: 6 }) {
          if (this.slashPanel && !this.draftImages.length && !this.draftFiles.length) this.slashSuggestions()
          if (this.referenceEdit) {
            ReferenceSuggestions({ files: this.referenceFiles, sessions: this.referenceSessions,
              onSelect: row => this.chooseReference(row), onClose: () => this.closeReferences(true),
              onRetry: () => { if (this.referenceEdit) this.loadReferences(this.referenceEdit, true); } })
          }
          // 已选附件（v8 行内卡片）：bg2 + 1px line + radius 12；文件名 13 ink 点击预览，
          // 「移除」是 32 高危险 chip（errorSoft/errorLine/error 字，背景/描边/圆角/裁切在外层容器）。
          ForEach(this.draftImages, (item: DraftImage) => {
            Row({ space: 8 }) {
              Button() {
                Text(item.name).fontSize(13).fontColor(palette(this.paletteId).ink)
                  .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
              }.type(ButtonType.Normal).layoutWeight(1).height(36).padding({ left: 10, right: 10 })
                .backgroundColor(Color.Transparent)
                .id('draft_image_' + item.id)
                .onClick(() => { void this.openImage({ name: item.name, mediaType: item.mediaType, data: item.data }); })
              Column() {
                Button('移除').type(ButtonType.Normal).height('100%').fontSize(12)
                  .fontColor(palette(this.paletteId).error)
                  .backgroundColor(Color.Transparent)
                  .enabled(!this.choosingImages && !this.sending && !this.sendUncertain)
                  .id('remove_draft_image_' + item.id)
                  .accessibilityText('移除 ' + item.name)
                  .onClick(() => this.draftImages = this.draftImages.filter(picture => picture.id !== item.id))
              }
              .height(32)
              .backgroundColor(palette(this.paletteId).errorSoft)
              .border({ width: 1, color: palette(this.paletteId).errorLine })
              .borderRadius(9)
              .clip(true)
            }.width('100%').padding({ left: 6, right: 6, top: 4, bottom: 4 })
              .backgroundColor(palette(this.paletteId).bg2)
              .border({ width: 1, color: palette(this.paletteId).line })
              .borderRadius(12)
          }, (item: DraftImage) => item.id)
          ForEach(this.draftFiles, (item: DraftFile) => {
            Row({ space: 8 }) {
              Text(item.name).layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                .fontSize(13).fontColor(palette(this.paletteId).ink)
                .id('draft_file_' + item.id)
              Column() {
                Button('移除').type(ButtonType.Normal).height('100%').fontSize(12)
                  .fontColor(palette(this.paletteId).error)
                  .backgroundColor(Color.Transparent)
                  .enabled(!this.choosingImages && !this.sending && !this.sendUncertain)
                  .id('remove_draft_file_' + item.id)
                  .accessibilityText('移除 ' + item.name)
                  .onClick(() => this.draftFiles = this.draftFiles.filter(file => file.id !== item.id))
              }
              .height(32)
              .backgroundColor(palette(this.paletteId).errorSoft)
              .border({ width: 1, color: palette(this.paletteId).errorLine })
              .borderRadius(9)
              .clip(true)
            }.width('100%').padding({ left: 12, right: 6, top: 4, bottom: 4 })
              .backgroundColor(palette(this.paletteId).bg2)
              .border({ width: 1, color: palette(this.paletteId).line })
              .borderRadius(12)
          }, (item: DraftFile) => item.id)
          Row({ space: 6 }) {
            Row().width(7).height(7).borderRadius(4)
              .backgroundColor(this.activeRunning() ? palette(this.paletteId).accentText :
                palette(this.paletteId).textDisabled)
            Text(uiLabel(this.activeRunning() ? '运行中…' : (this.sending ? '发送中…' : '就绪'), this.uiLanguage)).fontSize(12)
              .fontColor(palette(this.paletteId).muted).maxLines(1)
            // 计划模式的状态说明压成状态行右侧的 11sp 单行文本（超长省略），不再占独立两行。
            if (this.planModeVisible()) {
              Text(this.planModeLabel()).fontSize(11).fontColor(palette(this.paletteId).muted)
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
                .id('plan_mode_status')
            } else {
              Blank()
            }
            if (this.activeRunning() && !this.isActiveRecord()) {
              // 背景/描边/圆角/裁切放外层，内层 Button 透明无边框（docs/harmonyos-ui-parity.md §4.5），
              // 否则 1px 描边会在圆角处被裁断成「上边线 + 左右短线」的断框。
              Column() {
                Button('停止本轮').type(ButtonType.Normal).height('100%').fontSize(12)
                  .fontColor(palette(this.paletteId).error)
                  .backgroundColor(Color.Transparent)
                  .enabled(!this.sessionActionBusy)
                  .onClick(() => { void this.submitSessionAction(SessionAction.Stop, ''); })
              }
              .height(32)
              .backgroundColor(palette(this.paletteId).errorSoft)
              .border({ width: 1, color: palette(this.paletteId).errorLine })
              .borderRadius(999)
              .clip(true)
            }
            Button() {
              if (customIcon(this.paletteId, 'attachment')) {
                Image(customIcon(this.paletteId, 'attachment')).width(22).height(22).objectFit(ImageFit.Contain).draggable(false)
              } else {
                Text('+').fontSize(20).fontColor(palette(this.paletteId).accentText)
              }
            }.type(ButtonType.Normal).width(34).height(34).padding(0).backgroundColor(Color.Transparent)
            .id('open_composer_menu').accessibilityText(uiLabel('添加附件或引用', this.uiLanguage))
            .onClick(() => this.openComposerSheet())
          }.width('100%').alignItems(VerticalAlign.Center)
          TextArea({ text: this.draft, controller: this.composerInput, placeholder: uiLabel('给 DSH 发消息…', this.uiLanguage) }).id('composer').width('100%')
            .constraintSize({ minHeight: 44, maxHeight: this.metrics().composerMaxHeight }).onChange(value => this.changeDraft(value))
            .enterKeyType(this.chatPrefs.enterSends ? EnterKeyType.Send : EnterKeyType.NEW_LINE)
            .onSubmit((key: EnterKeyType) => {
              if (key === EnterKeyType.Send && this.chatPrefs.enterSends && !this.showPending && !this.permissionSession &&
                !this.chatPreferencesOpen && !this.showComposerSheet && !this.showVoice && this.visible) this.tapSend();
            })
            .onAppear(() => this.enterComposerLayout())
            .onDisAppear(() => this.leaveComposerLayout())
            .onTextSelectionChange((start, end) => this.changeComposerSelection(start, end))
            .fontSize(15)
            .backgroundColor(Color.Transparent)
            .fontColor(palette(this.paletteId).ink)
            .placeholderColor(palette(this.paletteId).muted)
            .borderRadius(14)
            .border({ width: 0, color: Color.Transparent })
            .padding({ left: 4, right: 4, top: 2, bottom: 2 })
          // 指令/模型/脑力 + 计划 chip 收在同一行：前三个 chip 放进横向 Scroll（窄屏可滑），
          // 计划 chip 与两个发送键固定在右侧，任何宽度下都不会被挤掉或裁掉。
          Row({ space: 6 }) {
            Scroll() {
              Row({ space: 6 }) {
                Column() {
                  Button() {
                    if (customIcon(this.paletteId, 'commands')) {
                      Image(customIcon(this.paletteId, 'commands')).width(20).height(20).objectFit(ImageFit.Contain).draggable(false)
                    } else {
                      Text(uiLabel('指令', this.uiLanguage)).fontSize(12).fontColor(palette(this.paletteId).muted)
                    }
                  }.type(ButtonType.Normal).height('100%').accessibilityText(uiLabel('指令', this.uiLanguage))
                    .backgroundColor(Color.Transparent)
                    .padding({ left: 8, right: 8 })
                    .enabled(!this.draftImages.length && !this.draftFiles.length && (!this.draft.trim() || slashPrefix(this.draft) !== undefined))
                    .id('open_slash_commands')
                    .onClick(() => {
                      this.closeReferences();
                      this.slashPanel = !this.slashPanel;
                      if (this.slashPanel) void this.loadSlashCatalog();
                    })
                }
                .height(32)
                .backgroundColor(palette(this.paletteId).bg2)
                .border({ width: 1, color: palette(this.paletteId).line })
                .borderRadius(10)
                .clip(true)
                UiChip({ label: '权限', viewId: 'chat_open_permissions', isEnabled: !this.sending && !this.sendUncertain &&
                  !this.isActiveReadOnly() && !this.activeSlash(), onTap: () => {
                    this.slashPanel = false;
                    this.closeReferences();
                    this.permissionSession = this.active?.sessionId ?? '';
                  } })
                UiChip({ label: '常用词与偏好', viewId: 'chat_open_preferences', isEnabled: !this.sending && !this.sendUncertain,
                  onTap: () => {
                    this.slashPanel = false;
                    this.closeReferences();
                    this.chatPreferencesOpen = true;
                  } })
                Column() {
                  Button('模型').type(ButtonType.Normal).height('100%').fontSize(12)
                    .fontColor(palette(this.paletteId).muted)
                    .backgroundColor(Color.Transparent)
                    .padding({ left: 8, right: 8 })
                    .enabled(!this.sending)
                    .id('open_models')
                    .onClick(() => { this.showModels = true; })
                }
                .height(32)
                .backgroundColor(palette(this.paletteId).bg2)
                .border({ width: 1, color: palette(this.paletteId).line })
                .borderRadius(10)
                .clip(true)
                if (this.contextUsageLabel() !== '') {
                  Column() {
                    Button(this.contextUsageLabel()).type(ButtonType.Normal).height('100%').fontSize(12)
                      .fontColor(palette(this.paletteId).muted)
                      .backgroundColor(Color.Transparent)
                      .padding({ left: 8, right: 8 })
                      .onClick(() => this.openSessionInsights())
                  }
                  .height(32)
                  .backgroundColor(palette(this.paletteId).bg2)
                  .border({ width: 1, color: palette(this.paletteId).line })
                  .borderRadius(10)
                  .clip(true)
                }
              }
            }
            .scrollable(ScrollDirection.Horizontal)
            .scrollBar(BarState.Off)
            .edgeEffect(EdgeEffect.None)
            .height(32)
            .layoutWeight(1)
            if (this.planModeVisible()) this.planModeChip()
            if (this.shortcutAvailable()) {
              Column() {
                Button('插队发送').type(ButtonType.Normal).height('100%').fontSize(12)
                  .fontColor(palette(this.paletteId).accentText)
                  .backgroundColor(Color.Transparent)
                  .padding({ left: 8, right: 8 })
                  .enabled(this.canSendDraft())
                  .id('send_prompt_steer')
                  .onClick(() => this.sendFromComposer('steer'))
              }
              .height(36)
              .backgroundColor(palette(this.paletteId).surface)
              .border({ width: 1, color: palette(this.paletteId).line })
              .borderRadius(12)
              .clip(true)
            }
            Button() {
              Row({ space: 4 }) {
                if (customIcon(this.paletteId, 'send')) {
                  Image(customIcon(this.paletteId, 'send')).width(16).height(16).objectFit(ImageFit.Contain).draggable(false)
                }
                Text(uiLabel(this.sendButtonLabel(), this.uiLanguage)).maxLines(1).fontSize(13)
                  .fontColor(palette(this.paletteId).onAccent)
              }
            }.id('send_prompt').backgroundColor(palette(this.paletteId).accent)
              .accessibilityText(uiLabel(this.sendButtonLabel(), this.uiLanguage))
              .height(38).constraintSize({ minWidth: 64, maxWidth: 108 }).padding({ left: 10, right: 10 })
              .borderRadius(14)
              .enabled(this.canSendDraft())
              .opacity(this.canSendDraft() ? 1 : 0.45)
              .accessibilityDescription(this.shortcutAvailable() ?
                (this.preferredSendMode() === 'steer' ? '长按松开排队发送' : '长按松开插队发送') : '')
              .onClick(() => this.tapSend())
              .onTouch(event => this.trackSendTouch(event))
              .priorityGesture(LongPressGesture({ fingers: 1, repeat: false, duration: 450, allowableMovement: 20 })
                .onAction(() => this.armSendShortcut())
                .onActionEnd(() => this.releaseSendShortcut())
                .onActionCancel(() => { this.heldSendMode = undefined; }))
          }.width('100%').alignItems(VerticalAlign.Center)
          // 只有切换待核对或计划命令报错时才多出一行（空闲时不占高度）。
          if (this.activePlanChange()?.phase === 'unknown' || this.planError) this.planModeActions()
        }.width('100%').padding({ left: 12, right: 12, top: 10, bottom: 10 })
          .backgroundColor(palette(this.paletteId).glass)
          .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, { colorMode: this.blurMode() })
          .borderRadius(24)
          .border({ width: 1, color: palette(this.paletteId).line })
          .shadow({ radius: 18, color: palette(this.paletteId).shadow, offsetX: 0, offsetY: 4 })
      }
    }.width('100%').height('100%').constraintSize({ maxWidth: this.metrics().contentMaxWidth })
      .padding({ left: 8, right: 8, top: 6, bottom: 8 })
  }

  // 入口切换的入场动画：淡入 + 轻微上移，由 switchPrimaryTab 的 animateTo 驱动。
  private entryTransition(): TransitionEffect {
    return TransitionEffect.OPACITY.combine(TransitionEffect.translate({ y: 10 }));
  }

  // 0.8 三入口外壳：手机底部 Tab，宽屏左侧入口栏 + 既有会话分栏。
  @Builder
  private primaryShell() {
    Row() {
      if (this.wideLayout) {
        this.primaryRail()
        Divider().vertical(true).height('100%').color(palette(this.paletteId).line)
      }
      Column() {
        Stack() {
          if (this.primaryTab === 'files') {
            Column() {
              this.filesEntry()
            }.width('100%').height('100%').transition(this.entryTransition())
          } else if (this.primaryTab === 'more') {
            Column() {
              this.moreEntry()
            }.width('100%').height('100%').transition(this.entryTransition())
          } else {
            Column() {
              this.sessionBrowser()
            }.width('100%').height('100%').transition(this.entryTransition())
          }
        }.width('100%').layoutWeight(1).clip(true)
        // 进入会话（in-session）后 Android 隐藏底部导航，只留浮动输入卡；返回列表即恢复。
        if (!this.wideLayout && !this.active) this.primaryTabBar()
      }.width('100%').height('100%').layoutWeight(1)
    }.width('100%').height('100%')
  }

  @Builder
  private primaryTabBar() {
    Column() {
      Row() {
        ForEach(PRIMARY_ENTRIES, (entry: PrimaryEntryDef, index: number) => {
          Column({ space: 3 }) {
            // 皮肤自带 nav 素材时用整套角色图标（图片本身带颜色，仅用透明度/缩放强调选中）；
            // 没有 nav 素材的皮肤沿用 24sp 的 sys.symbol 图标。
            if (customIcon(this.paletteId, entry.key === 'sessions' ? 'chat' : entry.key)) {
              Image(customIcon(this.paletteId, entry.key === 'sessions' ? 'chat' : entry.key))
                .width(24).height(24).objectFit(ImageFit.Contain)
                .opacity(this.primaryTab === entry.key ? 1 : 0.72)
            } else if (this.primaryTabNavIcon(index) !== '') {
              Image($rawfile('skins/' + this.primaryTabNavIcon(index)))
                .width(24)
                .height(24)
                .objectFit(ImageFit.Contain)
                .opacity(this.primaryTab === entry.key ? 1 : 0.72)
                .scale({ x: this.primaryTab === entry.key ? 1.06 : 1, y: this.primaryTab === entry.key ? 1.06 : 1 })
                .animation({ duration: 180, curve: Curve.EaseOut })
            } else {
              SymbolGlyph($r('sys.symbol.' + this.primaryTabSymbol(entry.key))).fontSize(24)
                .fontColor([this.primaryTab === entry.key ? palette(this.paletteId).navAccent :
                  palette(this.paletteId).navInk])
            }
            Text(uiLabel(entry.label, this.uiLanguage)).fontSize(11)
              .fontWeight(this.primaryTab === entry.key ? FontWeight.Medium : FontWeight.Normal)
              .fontColor(this.primaryTab === entry.key ? palette(this.paletteId).navAccent :
                palette(this.paletteId).navInk)
              .maxLines(1)
          }
          .layoutWeight(1).height(this.metrics().dockHeight).justifyContent(FlexAlign.Center)
          .id('primary_tab_' + entry.key)
          .accessibilityText(uiLabel(entry.accessibility, this.uiLanguage))
          .accessibilitySelected(this.primaryTab === entry.key)
          .clickEffect({ level: ClickEffectLevel.LIGHT })
          .onClick(() => this.switchPrimaryTab(entry.key))
        }, (entry: PrimaryEntryDef) => entry.key)
      }.width('100%').height(this.metrics().dockHeight).alignItems(VerticalAlign.Center)
        .backgroundColor(palette(this.paletteId).navGlass)
        .backgroundBlurStyle(BlurStyle.COMPONENT_THICK, { colorMode: this.blurMode() })
        .borderRadius(22)
        .border({ width: 1, color: palette(this.paletteId).line })
        .shadow({ radius: 18, color: palette(this.paletteId).shadow, offsetX: 0, offsetY: 4 })
    }.width('100%').padding({ left: 10, right: 10, top: 4, bottom: 8 })
  }

  @Builder
  private primaryRail() {
    Column({ space: 4 }) {
      ForEach(PRIMARY_ENTRIES, (entry: PrimaryEntryDef) => {
        Text(uiLabel(entry.label, this.uiLanguage)).fontSize(13)
          .fontWeight(this.primaryTab === entry.key ? FontWeight.Bold : FontWeight.Normal)
          .fontColor(this.primaryTab === entry.key ? palette(this.paletteId).navAccent : palette(this.paletteId).navInk)
          .width('100%').height(52).textAlign(TextAlign.Center)
          .backgroundColor(this.primaryTab === entry.key ? palette(this.paletteId).navSelection : Color.Transparent)
          .borderRadius(12)
          .id('primary_tab_' + entry.key)
          .accessibilityText(uiLabel(entry.accessibility, this.uiLanguage))
          .accessibilitySelected(this.primaryTab === entry.key)
          .clickEffect({ level: ClickEffectLevel.LIGHT })
          .onClick(() => this.switchPrimaryTab(entry.key))
      }, (entry: PrimaryEntryDef) => entry.key)
    }.width(this.metrics().railWidth).height('100%').padding({ top: 12, bottom: 12, left: 8, right: 8 })
      .backgroundColor(palette(this.paletteId).navGlass)
      .backgroundBlurStyle(BlurStyle.COMPONENT_THICK, { colorMode: this.blurMode() })
  }

  // 文件入口未连接时的空态：图标 + 说明 + 可收缩的主按钮（窄屏/大字体不再固定 220 宽）。
  @Builder
  private filesEntryEmpty() {
    Column({ space: 12 }) {
      SymbolGlyph($r('sys.symbol.folder')).fontSize(30)
        .fontColor([palette(this.paletteId).muted])
      Text('连接主机后可浏览文件').fontSize(16).fontWeight(600)
        .fontColor(palette(this.paletteId).ink).textAlign(TextAlign.Center).maxLines(2)
      Text('在「更多 → 连接与健康」完成连接后，这里会显示主机目录。')
        .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
        .textAlign(TextAlign.Center).maxLines(3)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .constraintSize({ maxWidth: 260 })
      Row() {
        this.setupPrimary(() => '返回会话', 'files_entry_back', () => true,
          () => this.selectPrimaryTab('sessions'))
      }.width('100%').constraintSize({ maxWidth: 260 })
    }
    .width('100%').height('100%').padding({ left: 24, right: 24 })
    .justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Center)
    .id('files_entry_empty')
  }

  @Builder
  private filesEntry() {
    if (this.gateway) {
      // 保留原目录、预览和返回栈，收件箱退出后无需重新加载主机文件。
      Stack() {
        HostFilesPage({ connection: this.gateway.connection, initialPath: this.filesPath, initialFile: this.deliveredFile,
          backSignal: this.filesBack, foreground: this.visible && !this.showFileInbox, onExit: () => this.closeFiles(),
          onCreateWorkspace: (path: string) => {
            if (!path || this.sending || this.sendUncertain || this.showCreate) return;
            this.closeFiles();
            void this.openCreate(path);
          },
          onInbox: this.gateway.supportsFileInbox ? () => { this.showFileInbox = true; } : undefined })
          .visibility(this.showFileInbox ? Visibility.Hidden : Visibility.Visible)
        if (this.showFileInbox) {
          FileInboxPage({ connection: this.gateway.connection, foreground: this.visible,
            onExit: () => { this.showFileInbox = false; } })
        }
      }.width('100%').height('100%')
    } else {
      this.filesEntryEmpty()
    }
  }

  // 更多页（Android 新版）：页头 +「分组标题 + 一张圆角容器 + 行内图标」，不再每行一张独立卡片。
  private chooseLanguage(value: string): void {
    const context = this.getUIContext().getHostContext();
    if (!context) return;
    void saveLanguage(context, value).catch(() => this.switchHint('无法保存语言偏好。'));
  }

  @Builder
  private languageControl() {
    Row({ space: 8 }) {
      Text(this.uiLanguage === 'en' ? 'Language' : '语言').layoutWeight(1)
        .fontSize(14).fontColor(palette(this.paletteId).ink)
      UiChip({ label: '跟随系统', viewId: 'language_system', current: this.languageChoice === 'system',
        onTap: () => this.chooseLanguage('system') })
      UiChip({ label: '中文', viewId: 'language_zh', current: this.languageChoice === 'zh',
        onTap: () => this.chooseLanguage('zh') })
      UiChip({ label: 'English', viewId: 'language_en', current: this.languageChoice === 'en',
        onTap: () => this.chooseLanguage('en') })
    }.width('100%').padding({ top: 5, bottom: 5 })
  }

  @Builder
  private moreEntry() {
    Scroll() {
      Column({ space: 14 }) {
        UiPageHead({ title: '更多', subtitle: this.address, viewId: 'more' }) {
          Column() {
            UiIconButton({ symbol: 'square_stack_3d', viewId: 'more_host', iconImage: customIcon(this.paletteId, skinControlSlot('more_host')),
              onTap: () => { void this.disconnect(); } })
          }
          // 沿用该按钮既有 control id（会话首页 brand 副标题的 host_settings 同时保留，
          // 两处都叫 host_settings 会触发 ArkTS 重复 id 警告）。
          .id('more_host_settings')
          .accessibilityText('主机')
        }
        this.languageControl()
        UiGroup({ viewId: 'more_devices', translucent: true }) {
          UiRow({ controlId: 'open_device_hub',
                  iconImage: customIcon(this.paletteId, skinControlSlot('open_device_hub')), title: '我的设备', description: '跨电脑查看会话、管理授权设备',
            symbol: 'square_stack_3d', first: true, isEnabled: !this.sending && !this.sendUncertain,
            onTap: () => this.openDeviceHub() })
          UiRow({ controlId: 'open_cloud_relay',
                  iconImage: customIcon(this.paletteId, skinControlSlot('open_cloud_relay')), title: '云中转', description: '加密连接、共享名额与到期日',
            symbol: 'cloud', first: false, isEnabled: !!this.gateway && !this.sending && !this.sendUncertain,
            onTap: () => this.openCloudRelay() })
          UiRow({ controlId: 'open_host_tools',
                  iconImage: customIcon(this.paletteId, skinControlSlot('open_host_tools')), title: '主机工具', description: '技能、团队、任务看板、扩展与诊断',
            symbol: 'desktop', first: false, isEnabled: !this.sending && !this.sendUncertain,
            onTap: () => this.openHostTools('home') })
        }
        ForEach(MORE_GROUPS, (group: MoreGroupDef) => {
          Column({ space: 6 }) {
            UiGroupHead({ title: group.label, viewId: 'more_' + group.key })
            UiGroup({ viewId: 'more_' + group.key, translucent: true }) {
              ForEach(group.entries, (entry: MoreEntryDef, index: number) => {
                UiRow({ controlId: entry.controlId,
                  iconImage: customIcon(this.paletteId, skinControlSlot(entry.controlId)), title: entry.label, description: entry.description,
                  symbol: this.moreEntrySymbol(entry.key), first: index === 0,
                  isEnabled: this.moreEntryUsable(entry), onTap: () => this.openMoreEntry(entry.key) })
              }, (entry: MoreEntryDef) => entry.key)
              // 「操作回执」与「外观与皮肤」一样单列（不进 MORE_GROUPS，既有分组断言不变），
              // 视觉上作为「主机」组的最后一行。
              if (group.key === 'host') {
                UiRow({ controlId: OPERATION_RECEIPTS_ENTRY.controlId,
                  iconImage: customIcon(this.paletteId, skinControlSlot(OPERATION_RECEIPTS_ENTRY.controlId)), title: OPERATION_RECEIPTS_ENTRY.label,
                  description: OPERATION_RECEIPTS_ENTRY.description,
                  symbol: this.moreEntrySymbol(OPERATION_RECEIPTS_ENTRY.key), first: false,
                  isEnabled: this.moreEntryUsable(OPERATION_RECEIPTS_ENTRY),
                  onTap: () => this.openMoreEntry('operations') })
              }
              // 「外观与皮肤」保持独立入口数据（不进 MORE_GROUPS，既有分组断言不变），
              // 视觉上作为「设置」组的最后一行。
              if (group.key === 'settings') {
                UiRow({ controlId: APPEARANCE_ENTRY.controlId,
                  iconImage: customIcon(this.paletteId, skinControlSlot(APPEARANCE_ENTRY.controlId)), title: APPEARANCE_ENTRY.label,
                  description: APPEARANCE_ENTRY.description, symbol: this.moreEntrySymbol(APPEARANCE_ENTRY.key),
                  first: false, isEnabled: this.moreEntryUsable(APPEARANCE_ENTRY),
                  onTap: () => this.openMoreEntry('appearance') })
              }
            }
          }.width('100%').alignItems(HorizontalAlign.Start)
        }, (group: MoreGroupDef) => group.key)
      }.width('100%').constraintSize({ maxWidth: this.metrics().contentMaxWidth })
        .padding(this.metrics().pagePadding).alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%').align(Alignment.Top).id('more_entry_page')
  }

  @Builder
  private sessionBrowser() {
    Row() {
      if (this.wideLayout || !this.active) {
        Column() {
          this.sessionList()
        }.width(this.catalogPaneWidth()).height('100%')
          .constraintSize({ minWidth: this.metrics().catalogMinWidth,
            maxWidth: this.wideLayout ? this.metrics().catalogMaxWidth : this.metrics().contentMaxWidth })
          .id('session_catalog_pane')
      }
      if (this.wideLayout) {
        Divider().vertical(true).height('100%').color(palette(this.paletteId).line)
      }
      if (this.wideLayout || this.active) {
        Column() {
          if (this.active) {
            this.conversation()
          } else {
            Column({ space: 8 }) {
              SymbolGlyph($r('sys.symbol.text_bubble_left_2')).fontSize(28)
                .fontColor([palette(this.paletteId).muted])
              Text('选择一个会话').fontSize(18).fontWeight(600)
                .fontColor(palette(this.paletteId).ink).textAlign(TextAlign.Center).maxLines(2)
              Text('从左侧列表打开会话后，可在这里继续对话。')
                .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
                .textAlign(TextAlign.Center).maxLines(3)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .constraintSize({ maxWidth: 320 })
            }
            .padding({ left: 24, right: 24 })
            .alignItems(HorizontalAlign.Center)
          }
        }.height('100%').layoutWeight(1).justifyContent(FlexAlign.Center).id('session_detail_pane')
      }
    }.width('100%').height('100%').justifyContent(FlexAlign.Center)
  }

  // 图片查看器（v8）：canvas 底 + 顶部浮动条（‹ 返回 icon + 文件名 15/600 单行 + 关闭 icon）。
  // 保留 chat_image_viewer / close_chat_image / chat_image_pixels / chat_image_status 与关闭行为。
  @Builder
  private imageViewer() {
    Stack({ alignContent: Alignment.Top }) {
      Column() {
        if (this.imagePixel) {
          Image(this.imagePixel).id('chat_image_pixels').objectFit(ImageFit.Contain)
            .width('100%').layoutWeight(1)
            .accessibilityText(this.imageTitle)
        } else {
          Text(this.imageError || '正在读取图片…').id('chat_image_status').width('100%')
            .layoutWeight(1)
            .fontSize(FONT.title)
            .fontColor(this.imageError ? palette(this.paletteId).error : palette(this.paletteId).muted)
            .textAlign(TextAlign.Center)
        }
      }
      .width('100%')
      .height('100%')
      .padding({ left: SPACE.md, right: SPACE.md, top: 64, bottom: 24 })
      Row({ space: SPACE.sm }) {
        UiIconButton({ symbol: 'arrow_left', viewId: 'chat_image_back', iconImage: customIcon(this.paletteId, 'back'),
          onTap: () => this.closeImage(true) }).id('back_chat_image')
        Text(this.imageTitle).fontSize(15).fontWeight(600).fontColor(palette(this.paletteId).ink)
          .layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        UiIconButton({ symbol: 'xmark', viewId: 'chat_image_close',
          onTap: () => this.closeImage(true) }).id('close_chat_image')
      }
      .width('100%')
      .padding(6)
      .backgroundColor(palette(this.paletteId).bg2)
      .borderRadius(18)
      .border({ width: 1, color: palette(this.paletteId).line })
      .shadow({ radius: 14, color: palette(this.paletteId).shadow, offsetX: 0, offsetY: 3 })
      .margin({ left: SPACE.sm, right: SPACE.sm, top: SPACE.sm })
    }
    .width('100%')
    .height('100%')
    .backgroundColor(palette(this.paletteId).canvas)
    .id('chat_image_viewer')
  }

  // 语音输入改成贴底 sheet（与「+」附件 sheet 共用 UiSheet 的遮罩/容器/把手/标题/关闭）：
  // 不再顶替整页，内容自适应、最高 62%。根容器 id 仍是 voice_draft_page，200ms 上滑/淡入不变。
  @Builder
  private voiceSheet() {
    UiSheet({ viewId: 'voice_draft_page', title: '语音输入', heightMode: 'max62',
      closeControlId: 'close_voice_draft', maskLabel: '关闭语音输入', closeLabel: '关闭语音输入',
      onClose: () => this.closeVoice() }) {
      // 对话输入区存在时页面随键盘缩小，贴底 sheet 也要服从可用高度。
      // 内容再套一层 Scroll + 高度上限兜底。这里刻意不给容器加 expandSafeArea(KEYBOARD)——它的语义是
      // 「不避让键盘」，加了反而会让编辑框钻到键盘下面（docs/harmonyos-ui-parity.md §2.1/§4.5）。
      Scroll() {
        Column({ space: 12 }) {
          Row({ space: 7 }) {
            Row()
              .width(7)
              .height(7)
              .borderRadius(4)
              .backgroundColor(this.voiceStatusTone())
            Text(this.voiceView.message !== '' ? this.voiceView.message : '点开始录音，说完后停止，可编辑再插入草稿。')
              .id('voice_status')
              .fontSize(this.voiceView.message !== '' ? 12 : 13)
              .fontColor(this.voiceView.phase === 'error' ? palette(this.paletteId).error : palette(this.paletteId).muted)
              .maxLines(3)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1)
          }.width('100%').alignItems(VerticalAlign.Center)
          // 阶段内容与原整页分支一一对应：starting/finishing 只留状态文案（主按钮隐藏），
          // recording 显示实时文本 + 停止，review 显示可编辑转写 + 取消/插入，idle/error 显示开始。
          if (this.voiceView.phase === 'review') {
            TextArea({ text: this.voiceView.text, placeholder: '编辑识别结果' }).id('voice_transcript')
              .width('100%')
              .fontSize(15)
              .fontColor(palette(this.paletteId).ink)
              .placeholderColor(palette(this.paletteId).muted)
              .backgroundColor(palette(this.paletteId).bg2)
              .border({ width: 1, color: palette(this.paletteId).line })
              .borderRadius(12)
              .padding({ left: 12, right: 12, top: 10, bottom: 10 })
              .constraintSize({ minHeight: 88, maxHeight: 140 })
              .onChange(text => {
                if (this.showVoice && this.voiceView.phase === 'review') {
                  this.voiceView = { phase: 'review', text: text, message: this.voiceView.message };
                }
              })
            Row({ space: 8 }) {
              UiChip({ label: '取消', viewId: 'voice_discard', onTap: () => this.closeVoice() })
                .id('discard_voice_draft')
              this.setupPrimary(() => '插入草稿', 'insert_voice_draft', () => !!this.voiceView.text.trim(),
                () => this.insertVoiceDraft())
            }.width('100%').alignItems(VerticalAlign.Center)
          } else if (this.voiceView.phase === 'recording') {
            Text(this.voiceView.text).id('voice_live_text').width('100%').fontSize(15)
              .fontColor(palette(this.paletteId).ink)
              .maxLines(3)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
            Column() {
              Button('停止录音').type(ButtonType.Normal).width('100%').height('100%').padding(0)
                .backgroundColor(Color.Transparent).fontSize(FONT.title).fontWeight(600)
                .fontColor(palette(this.paletteId).error)
                .id('stop_voice_recording')
                .onClick(() => this.voice?.stop())
            }
            .width('100%')
            .height(46)
            .backgroundColor(palette(this.paletteId).errorSoft)
            .border({ width: 1, color: palette(this.paletteId).errorLine })
            .borderRadius(APP_RADIUS_DEFAULT)
            .clip(true)
          } else if (this.voiceView.phase === 'idle' || this.voiceView.phase === 'error') {
            Row() {
              this.setupPrimary(() => '开始录音', 'start_voice_recording', () => true,
                () => { void this.voice?.start(); })
            }.width('100%')
          }
        }.width('100%').alignItems(HorizontalAlign.Start).padding({ left: 16, right: 16 })
      }
      .width('100%')
      .constraintSize({ maxHeight: 300 })
      .align(Alignment.Top)
      .scrollBar(BarState.Off)
      .margin({ top: 4 })
    }
  }

  // 语音状态点：错误/录音用危险色，准备/收尾用强调色，其余 muted。
  private voiceStatusTone(): ResourceColor {
    if (this.voiceView.phase === 'error' || this.voiceView.phase === 'recording') return palette(this.paletteId).error;
    if (this.voiceView.phase === 'starting' || this.voiceView.phase === 'finishing') {
      return palette(this.paletteId).accentText;
    }
    return palette(this.paletteId).muted;
  }

  // 会话页左侧抽屉：半透明遮罩 +「左图标栏 + 右内容面板」两栏抽屉，结构对齐 Android/Web 的 #group-drawer。
  // 图标栏与内容面板在同一个滑入容器里；面板按 sidebarPanelKey 切换，同一时刻只挂载一个。
  @Builder
  private sidebarPanel() {
    Stack({ alignContent: Alignment.TopStart }) {
      Column()
        .width('100%')
        .height('100%')
        .backgroundColor(Color.Black)
        .opacity(this.sidebarShade * 0.45)
        .hitTestBehavior(HitTestMode.Block)
        .accessibilityText('关闭侧栏')
        .onClick(() => this.closeSidebar())
      Row() {
        this.sidebarRail()
        if (this.sidebarPanelKey !== '') this.sidebarPanelBody()
      }.width('100%').height('100%')
        .constraintSize({ maxWidth: SIDEBAR_SLIDE_DISTANCE })
        .translate({ x: this.sidebarShift * SIDEBAR_SLIDE_DISTANCE })
        // 面板收起时容器仍占满宽，Transparent 让抽屉右侧空白把点击让给遮罩（点空白即关抽屉），
        // 图标栏与内容面板自身仍响应触摸。
        .hitTestBehavior(HitTestMode.Transparent)
    }.width('100%').height('100%')
  }

  // 左栏：关闭在顶部、功能图标可滚动、版本固定在底部（Web 的 .group-drawer-rail 同布局）。
  @Builder
  private sidebarRail() {
    Column({ space: 4 }) {
      this.sidebarRailIcon(SIDEBAR_RAIL[0])
      Scroll() {
        Column({ space: 4 }) {
          ForEach(this.sidebarRailMiddle(), (rail: SidebarRailDef) => {
            this.sidebarRailIcon(rail)
          }, (rail: SidebarRailDef) => rail.key)
        }.width('100%').alignItems(HorizontalAlign.Center)
      }.width('100%').layoutWeight(1).align(Alignment.Top).scrollBar(BarState.Off)
      this.sidebarRailIcon(SIDEBAR_RAIL[SIDEBAR_RAIL.length - 1])
    }
    .width(SIDEBAR_RAIL_WIDTH)
    .height('100%')
    .padding({ top: 8, bottom: 8 })
    .alignItems(HorizontalAlign.Center)
    .backgroundColor(palette(this.paletteId).surface)
    // 图标栏刻意不加 backgroundBlurStyle：ArkUI 的磨砂材质绘制在 backgroundColor 之上，
    // 深色皮肤下会把 surface(#161B22) 压到 #0D1016 左右，与遮罩后的页面同色，
    // 图标看起来就像浮在页面上。Android 的 group-drawer-rail 也是实色面板，故这里用不透明
    // surface；右侧内容面板保留磨砂（见 docs/harmonyos-skins.md §5/§6）。
    .border({ width: { right: 1 }, color: palette(this.paletteId).line })
    // 图标之间的空隙不把手势让给遮罩，避免「点空一点就关抽屉」。
    .onClick(() => { })
  }

  @Builder
  private sidebarRailIcon(rail: SidebarRailDef) {
    Stack({ alignContent: Alignment.TopEnd }) {
      Column() {
        if (customIcon(this.paletteId, skinControlSlot(rail.controlId))) {
          Image(customIcon(this.paletteId, skinControlSlot(rail.controlId))).width(24).height(24)
            .objectFit(ImageFit.Contain).draggable(false)
        } else {
          SymbolGlyph($r('sys.symbol.' + rail.symbol)).fontSize(22)
            .fontColor([this.sidebarRailSelected(rail) ? palette(this.paletteId).accentText :
              palette(this.paletteId).muted])
        }
      }.width(40).height(40).justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Center)
      // 待处理数量角标：红色小点，最多 99+。
      if (rail.key === 'operations' && this.pendingRequests.length > 0) {
        Text(this.pendingCountLabel()).fontSize(9).fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.surface')).backgroundColor($r('app.color.danger')).borderRadius(9)
          .padding({ left: 4, right: 4, top: 1, bottom: 1 }).constraintSize({ minWidth: 18 })
          .textAlign(TextAlign.Center)
      }
    }
    .width(40).height(40).borderRadius(14)
    .backgroundColor(this.sidebarRailSelected(rail) ? palette(this.paletteId).navSelection : Color.Transparent)
    .id(rail.controlId)
    .accessibilityText(rail.label)
    .accessibilitySelected(this.sidebarRailSelected(rail))
    .clickEffect({ level: ClickEffectLevel.LIGHT, scale: 0.94 })
    .onClick(() => {
      // 「关闭」直接收抽屉；其余图标切换右侧内容面板。
      if (rail.key === 'close') this.closeSidebar();
      else this.openSidebarPanel(rail.key);
    })
  }

  // 右栏：标题行（标题 + 「‹ 收起」）+ 一个面板。收起只收面板，图标栏保留。
  @Builder
  private sidebarPanelBody() {
    Column() {
      Row({ space: 8 }) {
        Text(this.sidebarPanelTitle()).id('side_panel_title').fontSize(19).fontWeight(FontWeight.Bold)
          .fontColor(palette(this.paletteId).ink).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        Text('‹ 收起').id('collapse_sidebar_panel').fontSize(13)
          .fontColor(palette(this.paletteId).accentText).height(34)
          .padding({ left: 8, right: 8 }).borderRadius(10)
          .textAlign(TextAlign.Center)
          .accessibilityText('收起面板')
          .clickEffect({ level: ClickEffectLevel.LIGHT })
          .onClick(() => this.collapseSidebarPanel())
      }.width('100%').padding({ left: 16, right: 8, top: 10, bottom: 8 })
      Divider().width('100%').color(palette(this.paletteId).line)
      Scroll() {
        Column({ space: 10 }) {
          if (this.sidebarPanelKey === 'new') {
            this.sidebarNewPanel()
          } else if (this.sidebarPanelKey === 'search') {
            this.sidebarSearchPanel()
          } else if (this.sidebarPanelKey === 'recent') {
            this.sidebarRecentPanel()
          } else if (this.sidebarPanelKey === 'files') {
            this.sidebarFilesPanel()
          } else if (this.sidebarPanelKey === 'operations') {
            this.sidebarOperationsPanel()
          } else if (this.sidebarPanelKey === 'plugins') {
            this.sidebarPluginsPanel()
          } else if (this.sidebarPanelKey === 'groups') {
            this.sidebarGroupsPanel()
          } else if (this.sidebarPanelKey === 'settings') {
            this.sidebarSettingsPanel()
          } else if (this.sidebarPanelKey === 'version') {
            this.sidebarVersionPanel()
          }
        }.width('100%').padding({ left: 14, right: 14, top: 10, bottom: 16 }).alignItems(HorizontalAlign.Start)
      }.width('100%').layoutWeight(1).align(Alignment.Top).scrollBar(BarState.Off)
    }
    .layoutWeight(1).height('100%')
    .backgroundColor(palette(this.paletteId).surface)
    .backgroundBlurStyle(BlurStyle.COMPONENT_THICK, { colorMode: this.blurMode() })
    .border({ width: { right: 1 }, color: palette(this.paletteId).line })
    .transition(TransitionEffect.OPACITY.animation({ duration: 160, curve: Curve.EaseOut }))
    // 面板空白处不把点击让给遮罩：点面板本身不关抽屉。
    .onClick(() => { })
  }

  // 新建：状态 + 新建按钮；未连接时给「去连接主机」。
  @Builder
  private sidebarNewPanel() {
    Column({ space: 10 }) {
      Text(this.connected ? '在当前主机上新建会话，创建后可继续选择工作区与预设。' :
        '尚未连接主机，先完成连接设置再新建会话。')
        .fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
      Button('新建会话').id('side_new_create').type(ButtonType.Normal).width('100%')
        .height(44).fontSize(15)
        .backgroundColor(palette(this.paletteId).accent).fontColor(palette(this.paletteId).onAccent)
        .borderRadius(12).enabled(this.connected)
        .onClick(() => {
          this.closeSidebar();
          void this.openCreate();
        })
      if (!this.connected) {
        Column() {
          Button('去连接主机').id('side_new_connect').type(ButtonType.Normal).width('100%')
            .height(44).fontSize(14)
            .backgroundColor(Color.Transparent).fontColor(palette(this.paletteId).ink)
            .onClick(() => {
              this.closeSidebar();
              this.openMoreEntry('connection');
            })
        }
        .width('100%')
        .backgroundColor(palette(this.paletteId).card)
        .border({ width: 1, color: palette(this.paletteId).line })
        .borderRadius(12)
        .clip(true)
      }
    }.id('side_panel_new').width('100%').alignItems(HorizontalAlign.Start)
  }

  // 搜索：整页搜索页仍由 SessionSearchPage 承担，这里只做入口。
  @Builder
  private sidebarSearchPanel() {
    Column({ space: 10 }) {
      Text('按标题、正文与工作区查找会话，命中后可回到会话并定位到对应消息。')
        .fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
      Button('打开会话搜索').id('side_search_open').type(ButtonType.Normal).width('100%')
        .height(44).fontSize(15)
        .backgroundColor(palette(this.paletteId).accent).fontColor(palette(this.paletteId).onAccent)
        .borderRadius(12).enabled(!this.sending && !this.sendUncertain)
        .onClick(() => {
          this.closeSidebar();
          this.openSearch();
        })
    }.id('side_panel_search').width('100%').alignItems(HorizontalAlign.Start)
  }

  // 最近：当前会话列表前 8 条，点击直接打开；底部「查看全部」只是收起抽屉回到列表。
  @Builder
  private sidebarRecentPanel() {
    Column({ space: 6 }) {
      if (this.sidebarRecentSessions().length === 0) {
        Text(this.showArchived ? '当前没有已归档会话。' : '这个主机还没有最近会话。')
          .fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
      }
      ForEach(this.sidebarRecentSessions(), (session: Session) => {
        Column({ space: 2 }) {
          Text(sessionTitle(session)).fontSize(14).fontWeight(FontWeight.Medium)
            .fontColor(palette(this.paletteId).ink).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%')
          Text(this.sidebarSessionMeta(session)).fontSize(11)
            .fontColor(palette(this.paletteId).muted).maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
        }
        .width('100%').padding({ left: 10, right: 10, top: 8, bottom: 8 }).borderRadius(12)
        .backgroundColor(palette(this.paletteId).card)
        .border({ width: 1, color: palette(this.paletteId).line })
        .id('side_recent_' + session.sessionId)
        .enabled(!this.sending && !this.sendUncertain)
        .clickEffect({ level: ClickEffectLevel.LIGHT, scale: 0.99 })
        .onClick(() => {
          this.closeSidebar();
          this.openSession(session);
        })
      }, (session: Session) => session.sessionId)
      Row({ space: 6 }) {
        Column() {
          Button('刷新会话').id('refresh_session_catalog').type(ButtonType.Normal).width('100%')
            .height('100%').fontSize(13)
            .backgroundColor(Color.Transparent)
            .fontColor(palette(this.paletteId).accentText)
            .onClick(() => {
              this.handoffNotice = '';
              void this.refreshSessions();
              void this.refreshHandoff();
            })
        }
        .layoutWeight(1).height(36)
        .backgroundColor(palette(this.paletteId).surface)
        .border({ width: 1, color: palette(this.paletteId).line })
        .borderRadius(10)
        .clip(true)
        Column() {
          Button('查看全部').id('side_recent_all').type(ButtonType.Normal).width('100%')
            .height('100%').fontSize(13)
            .backgroundColor(Color.Transparent)
            .fontColor(palette(this.paletteId).ink)
            .onClick(() => this.closeSidebar())
        }
        .layoutWeight(1).height(36)
        .backgroundColor(palette(this.paletteId).card)
        .border({ width: 1, color: palette(this.paletteId).line })
        .borderRadius(10)
        .clip(true)
      }.width('100%')
    }.id('side_panel_recent').width('100%').alignItems(HorizontalAlign.Start)
  }

  // 文件：当前主机 + 当前会话工作目录，按钮整页打开文件入口。
  @Builder
  private sidebarFilesPanel() {
    Column({ space: 10 }) {
      Column({ space: 3 }) {
        Text(uiLabel('当前主机', this.uiLanguage)).fontSize(12).fontColor(palette(this.paletteId).muted)
        Text(this.connected ? this.address : '尚未连接主机')
          .fontSize(13).fontColor(palette(this.paletteId).ink).maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
        if (this.active?.cwd) {
          Text('工作目录 ' + this.active.cwd).fontSize(11).fontColor(palette(this.paletteId).muted)
            .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
        }
      }.width('100%').padding(12).borderRadius(12).alignItems(HorizontalAlign.Start)
        .backgroundColor(palette(this.paletteId).card)
        .border({ width: 1, color: palette(this.paletteId).line })
      Button('打开文件页').id('side_files_open').type(ButtonType.Normal).width('100%')
        .height(44).fontSize(15)
        .backgroundColor(palette(this.paletteId).accent).fontColor(palette(this.paletteId).onAccent)
        .borderRadius(12).enabled(this.connected)
        .onClick(() => {
          this.closeSidebar();
          this.openFiles();
        })
    }.id('side_panel_files').width('100%').alignItems(HorizontalAlign.Start)
  }

  // 操作：待处理请求摘要与预览，整页入口保留「待办与回执」。
  @Builder
  private sidebarOperationsPanel() {
    Column({ space: 6 }) {
      Text(this.pendingRequests.length > 0 ? '待处理 ' + this.pendingRequests.length + ' 项' : '当前没有待处理请求。')
        .fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
      ForEach(this.sidebarPending(), (request: PendingRequest) => {
        Column({ space: 2 }) {
          Text(request.title).fontSize(13).fontWeight(FontWeight.Medium)
            .fontColor(palette(this.paletteId).ink).maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
          Text(this.pendingKindLabel(request.kind) + ' · ' + this.pendingSessionTitle(request.sessionId))
            .fontSize(11).fontColor(palette(this.paletteId).muted).maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
        }
        .width('100%').padding({ left: 10, right: 10, top: 8, bottom: 8 }).borderRadius(12)
        .backgroundColor(palette(this.paletteId).card)
        .border({ width: 1, color: palette(this.paletteId).line })
      }, (request: PendingRequest) => request.key + ':' + request.rpcId)
      Button('查看全部待办').id('side_operations_all').type(ButtonType.Normal).width('100%')
        .height(44).fontSize(15)
        .backgroundColor(palette(this.paletteId).accent).fontColor(palette(this.paletteId).onAccent)
        .borderRadius(12)
        .onClick(() => {
          this.closeSidebar();
          this.openPending();
        })
      // 发送/新建会话的操作编号与「结果不明」在这里可查；只读，不会重发。
      UiChip({ label: '操作回执', viewId: 'side_operations_receipts', isEnabled: this.connected,
        onTap: () => {
          this.closeSidebar();
          this.openOperationReceipts();
        } }).id('side_operations_receipts')
    }.id('side_panel_operations').width('100%').alignItems(HorizontalAlign.Start)
  }

  // 插件：说明 + 插件中心入口，可用性与更多页同一判据。
  @Builder
  private sidebarPluginsPanel() {
    Column({ space: 10 }) {
      Text('插件安装在主机侧，本机负责查看清单、市场与启停。')
        .fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
      Button('打开插件中心').id('side_plugins_open').type(ButtonType.Normal).width('100%')
        .height(44).fontSize(15)
        .backgroundColor(palette(this.paletteId).accent).fontColor(palette(this.paletteId).onAccent)
        .borderRadius(12).enabled(this.pluginsEntryUsable())
        .onClick(() => {
          this.closeSidebar();
          this.openMoreEntry('plugins');
        })
    }.id('side_panel_plugins').width('100%').alignItems(HorizontalAlign.Start)
  }

  // 分组：当前连接方式 + 已登记主机，点一行切换主机；「连接与健康」进整页状态。
  @Builder
  private sidebarGroupsPanel() {
    Column({ space: 6 }) {
      Column({ space: 2 }) {
        Text(uiLabel('当前连接方式', this.uiLanguage)).fontSize(12).fontColor(palette(this.paletteId).muted)
        Text(this.connected ? this.hostTitle() + ' · ' + uiLabel('已连接', this.uiLanguage) : uiLabel('未连接', this.uiLanguage))
          .fontSize(14).fontColor(this.connected ? palette(this.paletteId).accentText : palette(this.paletteId).muted)
          .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
      }.width('100%').padding(12).borderRadius(12).alignItems(HorizontalAlign.Start)
        .backgroundColor(palette(this.paletteId).card)
        .border({ width: 1, color: palette(this.paletteId).line })
      if (this.profiles.length === 0) {
        Text('还没有登记主机。先在「连接与健康」里导入配对信息。')
          .fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
      }
      Button(uiLabel('我的设备', this.uiLanguage)).id('side_device_hub').width('100%').height(48).fontSize(14).borderRadius(12)
        .backgroundColor(palette(this.paletteId).bubble).fontColor(palette(this.paletteId).accentText)
        .enabled(!this.sending && !this.sendUncertain).onClick(() => this.openDeviceHub())
      ForEach(this.computerList(), (item: Computer) => {
        Row({ space: 8 }) {
          Column({ space: 2 }) {
            Text(item.name).fontSize(14).fontWeight(FontWeight.Medium)
              .fontColor(palette(this.paletteId).ink).maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
            Text(computerRoutes(item, this.uiLanguage))
              .fontSize(11).fontColor(palette(this.paletteId).muted).maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          if (item.active) {
            Text(uiLabel('当前', this.uiLanguage)).fontSize(11).fontColor(palette(this.paletteId).accentText)
          }
        }
        .width('100%').padding({ left: 10, right: 10, top: 8, bottom: 8 }).borderRadius(12)
        .backgroundColor(item.active ? palette(this.paletteId).bubble :
          palette(this.paletteId).card)
        .border({ width: 1, color: item.active ? palette(this.paletteId).accent :
          palette(this.paletteId).line })
        .id('side_group_' + item.selected.id)
        .enabled(!this.connecting)
        .clickEffect({ level: ClickEffectLevel.LIGHT, scale: 0.99 })
        .onClick(() => {
          void this.openComputer(item.selected.id, '');
        })
      }, (item: Computer) => item.id + item.name + item.selected.id + computerRoutes(item) + String(item.active))
      Column() {
        Button('连接与健康').id('side_groups_manage').type(ButtonType.Normal).width('100%')
          .height(44).fontSize(14)
          .backgroundColor(Color.Transparent).fontColor(palette(this.paletteId).ink)
          .onClick(() => {
            this.closeSidebar();
            this.openMoreEntry('connection');
          })
      }
      .width('100%')
      .backgroundColor(palette(this.paletteId).card)
      .border({ width: 1, color: palette(this.paletteId).line })
      .borderRadius(12)
      .clip(true)
    }.id('side_panel_groups').width('100%').alignItems(HorizontalAlign.Start)
  }

  // 设置：沿用收敛前的主页入口分组（SIDEBAR_GROUPS），三组各一张 UiGroup，
  // 行结构与更多页一致（UiRow：标题 + hint + ›）；点行收起抽屉后走既有路由。
  @Builder
  private sidebarSettingsPanel() {
    Column({ space: 14 }) {
      ForEach(SIDEBAR_GROUPS, (group: SidebarGroupDef) => {
        Column({ space: 6 }) {
          UiGroupHead({ title: group.label, viewId: 'side_' + group.key })
          UiGroup({ viewId: 'side_' + group.key }) {
            ForEach(group.entries, (entry: SidebarEntryDef, index: number) => {
              UiRow({ controlId: entry.controlId, title: this.sidebarEntryLabel(entry),
                  iconImage: customIcon(this.paletteId, skinControlSlot(entry.controlId)),
                description: this.sidebarEntryHint(entry), first: index === 0,
                isEnabled: this.sidebarEntryUsable(entry), onTap: () => this.openSidebarEntry(entry.key) })
            }, (entry: SidebarEntryDef) => entry.key)
          }
        }.width('100%').alignItems(HorizontalAlign.Start)
      }, (group: SidebarGroupDef) => group.key)
    }.id('side_panel_settings').width('100%').alignItems(HorizontalAlign.Start)
  }

  // 版本：客户端 / 网关版本与主机地址，底部给「关于」（含检查更新）。
  @Builder
  private sidebarVersionPanel() {
    Column({ space: 10 }) {
      Column({ space: 6 }) {
        Row() {
          Text('客户端').fontSize(12).fontColor(palette(this.paletteId).muted).layoutWeight(1)
          Text(this.appVersion || '未知').fontSize(13).fontColor(palette(this.paletteId).ink)
        }.width('100%')
        Row() {
          Text('网关').fontSize(12).fontColor(palette(this.paletteId).muted).layoutWeight(1)
          Text(this.gatewayVersionText()).fontSize(13).fontColor(palette(this.paletteId).ink)
        }.width('100%')
        Row() {
          Text('主机').fontSize(12).fontColor(palette(this.paletteId).muted).layoutWeight(1)
          Text(this.connected ? this.address : '未连接').fontSize(13).fontColor(palette(this.paletteId).ink)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        }.width('100%')
      }.width('100%').padding(12).borderRadius(12).alignItems(HorizontalAlign.Start)
        .backgroundColor(palette(this.paletteId).card)
        .border({ width: 1, color: palette(this.paletteId).line })
      Column() {
        Button('关于').id('side_version_about').type(ButtonType.Normal).width('100%')
          .height(44).fontSize(14)
          .backgroundColor(Color.Transparent).fontColor(palette(this.paletteId).ink)
          .onClick(() => {
            this.closeSidebar();
            this.openMoreEntry('about');
          })
      }
      .width('100%')
      .backgroundColor(palette(this.paletteId).card)
      .border({ width: 1, color: palette(this.paletteId).line })
      .borderRadius(12)
      .clip(true)
    }.id('side_panel_version').width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  private mainPage() {
    Column() {
      if (this.relayReview) {
        Scroll() {
          this.relayPairingReview()
        }.width('100%').height('100%').align(Alignment.Top)
      } else if (this.pairing) {
        Scroll() {
          this.pairingReview()
        }.width('100%').height('100%').align(Alignment.Top)
      } else if (this.hostToolsView === 'service' && this.statusConnection) {
        HostToolsPage({ initial: 'service', connection: this.statusConnection, backSignal: this.toolsBack,
          isCurrent: () => this.hostToolsCurrent(), onExit: () => this.closeHostTools() })
      } else if (this.hostToolsView && this.gateway && this.connected) {
        HostToolsPage({ initial: this.hostToolsView, connection: this.gateway.connection, owner: this.gateway,
          workspaceId: this.active?.workspaceId || this.workspaceFilter,
          backSignal: this.toolsBack, isCurrent: () => this.hostToolsCurrent(), onExit: () => this.closeHostTools(),
          onMember: (parent: Session, child: SubagentEntry) => this.openToolSession(parent, child),
          onOpen: (session: Session) => this.openToolSession(session) })
      } else if (this.statusConnection) {
        ConnectionStatusPage({ connection: this.statusConnection, historyCache: this.historyCache,
          connected: this.connected && !this.statusProfileId,
          mux: this.connected && !this.statusProfileId ? this.muxMode : 'idle',
          host: this.connected && !this.statusProfileId ? this.hostMode : 'idle',
          networkMode: this.networkMode,
          onNetworkModeChange: (mode: string) => this.applyNetworkMode(mode),
          onExit: () => this.closeConnectionStatus(), onConnect: () => this.reconnectFromStatus(),
          onService: () => this.openHostTools('service'), onResync: () => this.resyncFromStatus() })
      } else if (this.showCacheCleanup) {
        CacheCleanupPage({ onExit: () => this.closeCacheCleanup(), historyCache: this.historyCache })
      } else if (this.showAbout) {
        AppAboutPage({ connection: this.connected ? this.gateway?.connection : undefined,
          onExit: () => this.closeAbout(), onOpenCache: () => this.openCacheCleanup() })
      } else if (this.showAppearance) {
        AppearancePage({ onExit: () => this.closeAppearance(),
          onSelect: (id: string) => this.applyAppearance(id) })
      } else if (!this.connected) {
        Scroll() {
          this.setup()
        }.width('100%').height('100%').align(Alignment.Top)
      } else if (this.showCloudRelay && this.gateway) {
        CloudRelayPage({ gateway: this.gateway, names: this.computerNames(), onExit: () => this.closeCloudRelay(),
          onCheckPin: (origin: string, pin: string) => this.relayPinMatches(origin, pin),
          onSave: (source: Gateway, grant: SavedRelay) => this.saveCloudRelay(source, grant) })
      } else if (this.showDeviceHub && this.gateway) {
        DeviceHubPage({ gateway: this.gateway, items: this.computerList(), relayOrigins: Array.from(this.relayOrigins),
          overview: this.showOverview, foreground: this.visible, legacy: !this.hadPersonalDevice(), unverified: this.profiles.filter(row => !row.computerId).length,
          onUpgrade: (id: string) => this.startUpgrade(id),
          routeStates: () => this.routeStates,
          onRoutes: (source: Gateway, reply: AccessReply, view: DeviceAccess) => this.acceptRoutes(source, reply, view),
          onRename: (source: Gateway, item: Computer, value: string) => this.renameComputer(source, item, value),
          onExit: () => this.closeDeviceHub(), onSetup: () => { void this.disconnect(); },
          onRelay: (overview: boolean) => { this.showOverview = overview; this.openCloudRelay(); },
          onAdd: () => { if (this.gateway) void this.scanPairing(this.gateway); },
          onOpen: (profile: string, id: string) => { void this.openComputer(profile, id); } })
      } else if (this.showSearch && this.gateway) {
        SessionSearchPage({ connection: this.gateway.connection, memory: this.searchMemory, catalog: this.searchCatalog(),
          workspaces: this.catalogWorkspaces, archivedIds: this.archivedIds,
          onExit: () => this.closeSearch(), onOpen: (result: SearchResult) => this.openSearchResult(result) })
      } else if (this.showWorkspaceManager && this.gateway) {
        WorkspaceManagementPage({ connection: this.gateway.connection, items: this.catalogWorkspaces,
          sessions: this.listedSessions(), archivedIds: this.archivedIds, backSignal: this.workspaceBack,
          busy: this.workspaceBusy, pending: this.workspacePending, feedback: this.workspaceFeedback,
          onExit: () => this.closeWorkspaceManager(), onRefresh: () => { void this.refreshManagedWorkspaces(); },
          onRelease: () => this.releaseWorkspaceWrite(), onSubmit: (intent: WorkspaceIntent) => this.submitWorkspace(intent) })
      } else if (this.showSchedule && this.gateway) {
        HostSchedulePage({ gateway: this.gateway, sessions: this.scheduleSessions(), workspaces: this.scheduleWorkspaces(),
          reference: this.scheduleReference, checkpointReady: this.scheduleCheckpointReady,
          backSignal: this.scheduleBack, hostSignal: this.scheduleRefresh, onExit: () => this.closeSchedule(),
          onCheckpoint: (gateway: Gateway, reference?: ScheduleReference) => this.saveScheduleCheckpoint(gateway, reference),
          onOpenSession: (id: string) => { void this.openScheduleDelivery(id); } })
      } else if (this.showUsage && this.gateway) {
        UsageStatsPage({ connection: this.gateway.connection, backSignal: this.usageBack, onExit: () => this.closeUsage() })
      } else if (this.showInsights && this.gateway) {
        InsightsPage({ connection: this.gateway.connection, sessionId: this.insightsSessionId,
          projection: this.insightsProjection, backSignal: this.insightsBack, onExit: () => this.closeInsights() })
      } else if (this.showPlugins && this.gateway) {
        PluginCenterPage({ connection: this.gateway.connection, backSignal: this.pluginsBack, onExit: () => this.closePlugins(),
          onLoadTicket: () => this.loadPluginTicket(), onSaveTicket: ticket => this.savePluginTicket(ticket) })
      } else if (this.showModelProviders && this.gateway) {
        ModelProvidersPage({ connection: this.gateway.connection, backSignal: this.modelProvidersBack,
          onExit: () => { this.showModelProviders = false; this.openTaskNotice(); } })
      } else if (this.showCommunity && this.gateway) {
        CommunityPage({ connection: this.gateway.connection, hostId: this.activeHostId,
          backSignal: this.communityBack, onExit: () => this.closeCommunity() })
      } else if (this.showOperationReceipts && this.gateway) {
        OperationReceiptsPage({ gateway: this.gateway, hostId: this.activeHostId, records: this.operationReceipts,
          focusId: this.operationReceiptFocus, backSignal: this.operationReceiptsBack,
          onExit: () => this.closeOperationReceipts(),
          onQuery: (row: OperationReceipt) => this.queryOperationReceipt(row),
          onDismiss: (row: OperationReceipt) => this.dismissOperationReceipt(row) })
      } else if (this.reviewTurn !== undefined && this.gateway && this.active) {
        TurnChangesPage({ connection: this.gateway.connection, sessionId: this.active.sessionId, changes: this.turnChanges,
          initialTurn: this.reviewTurn, backSignal: this.reviewBack, onExit: () => this.closeTurnChanges() })
      } else if (this.showSubagents && this.gateway && this.active) {
        SubagentsPage({ gateway: this.gateway, root: this.subagentRoot(this.active),
          parentIds: this.subagentAncestorIds(),
          readOnly: this.isActiveArchived() || this.active.readOnly === true ||
            this.subagentParents.some(parent => parent.readOnly === true) ||
            this.subagentAncestorIds().some(id => this.archivedIds.includes(id)),
          archivedIds: this.archivedIds, stops: this.subagentStops, updates: this.subagentUpdates, backSignal: this.subagentsBack,
          onExit: () => this.closeSubagents(), onOpen: (entry: SubagentEntry, path: SubagentPathEntry[]) => this.openSubagentRecord(entry, path),
          onStop: (gateway: Gateway, parentId: string, childId: string, state?: SubagentStop) =>
            this.setSubagentStop(gateway, parentId, childId, state) })
      } else if (this.showModels && this.gateway && this.active) {
        SessionModelsPage({ gateway: this.gateway, sessionId: this.active.sessionId, readOnly: this.isActiveArchived(),
          backSignal: this.modelsBack, onExit: () => { this.showModels = false; this.openTaskNotice(); } })
      } else if (this.showGoals && this.active) {
        SessionGoalPage({ projection: this.goalFor(this.active.sessionId), pending: this.goalWriteFor(this.active.sessionId),
          readOnly: this.isActiveArchived(), refreshing: this.refreshingGoal, message: this.goalMessage,
          onExit: () => this.closeGoals(), onRefresh: () => { void this.refreshGoalPage(); },
          onRelease: () => this.releaseGoal(), onSubmit: (mutation: GoalMutation) => { void this.submitGoalMutation(mutation); } })
      } else if (this.showQueue && this.gateway && this.active) {
        SessionQueuePage({ gateway: this.gateway, sessionId: this.active.sessionId, archived: this.isActiveArchived(),
          running: this.activeRunning(), feed: this.queueFeed, backSignal: this.queueBack,
          risk: this.queueRisks.find(item => item.sessionId === this.active?.sessionId),
          onExit: () => this.closeQueue(),
          onRisk: (gateway: Gateway, id: string, risk?: QueueRisk) => this.setQueueRisk(gateway, id, risk) })
      } else if (this.showNotificationSettings) {
        this.notificationSettings()
      } else if (this.showPending) {
        this.pendingForm()
      } else if (this.active && this.showPlanHistory) {
        this.planHistoryView()
      } else if (this.active && this.showSessionActions) {
        SessionActions({
          title: this.pendingSessionTitle(this.active.sessionId),
          archived: this.isActiveArchived(),
          canPin: this.pinnedIds !== undefined,
          pinned: this.pinnedIds?.includes(this.active.sessionId) === true,
          busy: this.sessionActionBusy,
          uncertain: this.sessionActionUncertain,
          receiptId: this.sessionActionReceipt,
          feedback: this.sessionActionFeedback,
          onClose: () => this.closeSessionActions(),
          onSubmit: (action: SessionAction, title: string) => { void this.submitSessionAction(action, title); },
          onVerified: () => { void this.verifySessionAction(); }
        })
      } else {
        this.primaryShell()
      }
    }.width('100%').height('100%').backgroundColor(Color.Transparent).enabled(!this.imageTitle)
  }

  build() {
    // alignContent 取 Bottom：整页内容都是 100%×100%，底部 sheet（UiSheet 自带贴底容器）依赖它贴底。
    Stack({ alignContent: Alignment.Bottom }) {
      // 皮肤背景铺在全部内容之下；立绘强度按当前页面密度切换，且不拦截点击。
      SkinBackdrop({ skinId: this.paletteId, showArtwork: this.backdropArtwork(),
        artworkLevel: this.backdropLevel() })
      this.mainPage()
      if (this.canFloat() && this.gateway && this.active && !this.windowHidden &&
        (this.windowOpen || this.windowInfo.available || this.windowPending())) {
        WindowFloat({ connection: this.gateway.connection, scope: this.windowScope(), sessionId: this.active.sessionId,
          info: this.windowInfo, expanded: this.windowOpen, pending: this.windowPending(),
          availableWidth: this.viewportWidth || 360, availableHeight: this.viewportHeight || 640,
          running: this.activeRunning() && !this.windowInfo.ended,
          isCurrent: (scope: string) => this.canFloat() && this.windowOpen && scope === this.windowScope(),
          onExpand: () => { this.windowOpen = true; }, onCollapse: () => { this.windowOpen = false; },
          onDismiss: () => { this.windowOpen = false; this.windowHidden = true; },
          onReview: () => {
            this.windowOpen = false;
            if (this.active && this.windowPending()) this.openPending(this.active.sessionId);
          },
          onStop: () => {
            if (this.canFloat() && !this.sessionActionBusy && this.activeRunning() && !this.windowInfo.ended) {
              this.windowOpen = false;
              void this.submitSessionAction(SessionAction.Stop, '');
            }
          } })
      }
      if (this.sidebarOpen) this.sidebarPanel()
      // 「+」、语音输入与新建会话的底部 sheet 与侧栏同层：UiSheet 负责整页遮罩 + 贴底容器 + 过渡。
      if (this.showComposerSheet) this.composerSheet()
      if (this.chatPreferencesOpen && this.active && this.gateway) {
        ChatPreferences({ settings: this.chatPrefs, onExit: () => { this.chatPreferencesOpen = false; },
          onSave: options => this.saveChatPreferences(options), onInsert: text => this.insertSavedPrompt(text) })
      }
      if (this.permissionSession && this.gateway && this.permissionSession === this.active?.sessionId) {
        PermissionChooser({ gateway: this.gateway, mode: this.permissionMode, onExit: () => { this.permissionSession = ''; },
          onPick: mode => this.changePermission(mode) })
      }
      if (this.showVoice) this.voiceSheet()
      if (this.showCreate) this.createSheet()
      // 分支确认也走 UiSheet：不再占整页，浮在对话之上。
      if (this.forkChoice) this.forkConfirmation()
      if (this.imageTitle) this.imageViewer()
    }.width('100%').height('100%')
      // onAreaChange 负责首帧（平板/横屏在布局完成后才拿到真实尺寸），onSizeChange 负责后续旋转、
      // 分屏与窗口拉伸；两者都只更新 @State，断点判断集中在 AdaptiveLayout。
      .onAreaChange((_previous: Area, current: Area) => {
        this.syncViewport(Number(current.width), Number(current.height));
      })
      .onSizeChange((_previous: SizeOptions, current: SizeOptions) => {
        this.syncViewport(Number(current.width), Number(current.height));
      })
  }
}
