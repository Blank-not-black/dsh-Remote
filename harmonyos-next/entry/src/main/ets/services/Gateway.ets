import type { RelayChange, RelayPairRequest, RelayGrant, RelayStatus } from './CloudRelay';
import { addressProof, AddressBook } from './AddressProof';
import { DeviceChallenge, DeviceEnvelope } from './DeviceIdentity';
import { DiagnosticErrorLike, DiagnosticStep, endpointKind } from './Diagnostics';
import { connection as networkConnection, http } from '@kit.NetworkKit';
import { util } from '@kit.ArkTS';
import { RelayHttp } from './RelayHttp';
import { RelayWebSocket } from './RelayWebSocket';
import { Connection } from './ConnectionStore';
import { ClientResponse, LiveFrame, PendingResponse } from './Interactions';
import { AssistantSnapshot, LegacyAssistantData } from './AssistantPreview';
import type { PlanLogData, PlanLogEvent, PlanLogResult, PlanLogSource } from './PlanHistory';
import { FileSnapshot, HostDirectory, HostPreview, rangeMatches } from './HostFiles';
import { CommandOperation, PlanProjection, sameCommandOperation } from './PlanMode';
import { SlashEntry, SlashEntryWire, slashCanBecomeMessage, slashCatalog, slashName } from './SlashCommands';
import { CatalogSession, CatalogWorkspace, sessionIds } from './SessionCatalog';
import { WorkspaceChange } from './WorkspaceChanges';
import { ScheduleEdit, ScheduleHistory, ScheduleOutcome, SchedulePage, SchedulePatch, ScheduleReference,
  ScheduleTask } from './HostSchedule';
import { PermissionCatalog, PermissionOption, ReviewSummaryQuery, ReviewSummaryReply, permissionOptions } from './ChatReview';
import type { HostEventPosition } from './HostEventResume';
import { DraftImage, ImageBlock, ImageReference, MAX_VIEW_IMAGE_BYTES, imageBytes, imageReference } from './ChatImageFormat';
import { ConversationFile, DraftFile, MAX_CHAT_FILE_BYTES } from './ChatFileFormat';
import { chatUploadMaxBytes, filePageUploadMaxBytes, chatUploadQuery, uploadChunkHeaders, uploadChunkQuery,
  uploadCancelQuery, uploadErrorText, uploadProbeQuery, UploadCapacity } from './UploadContract';
import { MAX_EXPORT_BYTES } from './SessionZipFormat';
import { InboxAction, InboxList, InboxTransfer, MAX_INBOX_BYTES, inboxGatewayMessage, matchesInboxDownload,
  validInboxKey, validInboxTicket, validInboxTransfer } from './FileInbox';
import { GoalMutation, GoalRef, GoalWire, readGoalRef } from './SessionGoals';
import { QueueMutation, QueueView, readQueue } from './SessionQueue';
import { SearchReply, readSearchReply, searchQueryError } from './SessionSearch';
import { SubagentCatalog, WireSubagentCatalog, readSubagentCatalog } from './Subagents';
import { TurnUsage, validBranchTarget, validForkReceiptId } from './TurnBranches';
import { HandoffPointer, HandoffSession, readHandoff } from './Handoff';
import type { WireDeliveryFile } from './Deliverables';
import type { TurnEndReason } from './Continuation';
import { ComposerReference, WireFileReference, WireSessionReference,
  fileReferenceRows, sessionReferenceRows } from './ComposerReferences';
import { CredentialStatus, GatewayStatus, WireGatewayHealth, failedGateway,
  readGatewayStatus, verifiedGateway } from './GatewayStatus';
import { UsageDetail, UsageSummary, WireUsageDetail, WireUsageSummary,
  readUsageDetail, readUsageSummary, usageDate } from './UsageStats';
import { privateAddress } from './DeviceHub';
import { CuaImage, DoctorReply, ServiceReply, ToolReply, ToolScope, ToolView, serviceAllowed, toolId } from './HostTools';
import { ExtensionIndex, ExtensionInfo, ExtensionReply, ExtensionStatus, ExtensionEvents, RenderedExtension, TOOL_CAPS } from './ToolExtensions';
import { PeakSchedule, readPeakSchedule } from './PeakSchedule';
import { PluginDetails, PluginIndexes, PluginIntent, PluginJob, PluginLockReview, PluginMarketPage, PluginPlan, PluginState, PluginTicket,
  matchingPluginJob, pluginName, pluginVersion, validPluginPlan } from './Plugins';
import { ChangeDiff, ChangeFile, ChangeSummary, TurnChange, WireChangeDiff, WireChangeSummary,
  changesRoute, readChangeDiff, readChangeSummary } from './TurnChanges';
import { ModelCatalog, ModelSelection, WireModelCatalog, readModelCatalog, readModelSelection } from './ModelCatalog';
import { CredentialStateWire, DiscoveredModelWire, DiscoverRequest, ModelProviderEntryWire,
  SettingsDescriptionWire, SettingsMutation, SettingsNamespaceWire } from './ModelProviderSettings';
import { ANNOUNCEMENT_BYTES, Announcement, AnnouncementFeed, FeedbackOutcome, FeedbackReply, FeedbackSubmission,
  WireAnnouncement, feedbackOutcome, readAnnouncements } from './Community';
import { ReleaseCatalog } from './AppRelease';
import { OperationOutcome, operationOutcome, validOperationId, validOperationMethod } from './OperationReceipts';
import type { ContextDetailWire, ContextPressureWire, ContextTimelineWire, CostInsightsWire } from './Insights';
import { NetworkPolicy, SseDecoder, networkPolicy } from './NetworkPolicy';
import type { ReasoningTranslateRequest, ReasoningTranslationSnapshot } from './ReasoningTranslation';

export interface Session extends CatalogSession, HandoffSession {
  title?: string;
  name?: string;
  workspace?: string;
  parentSessionId?: string;
  subagentMode?: string;
  projections?: SessionProjections;
}

export interface SessionProjections {
  values?: SessionProjectionValues;
  asOfSeq?: number;
}

interface PermissionProjection {
  currentValue?: string;
}

interface SessionProjectionValues {
  permissions?: PermissionProjection;
  title?: string;
  plan?: PlanProjection | null;
  goal?: GoalWire | null;
  conversationContinuation?: number | null;
  contextTimeline?: ContextTimelineWire;
  contextPressure?: ContextPressureWire;
}

interface SessionList {
  items: Session[];
}

interface HandoffReply {
  ok?: boolean;
  handoff?: HandoffPointer | null;
}

export interface Workspace extends CatalogWorkspace {
}

export interface AgentPreset {
  id: string;
  name?: string;
  broken?: boolean;
  isDefault?: boolean;
}

interface PinReply {
  pinnedSessionIds?: string[];
}

interface WorkspaceList extends PinReply {
  items: Workspace[];
  archivedSessionIds?: string[];
}

export interface WorkspaceRegistry {
  items?: Workspace[];
  archivedIds?: string[];
  pinnedIds?: string[];
}

interface WorkspacePathRequest {
  path: string;
}

interface WorkspaceTitleRequest {
  workspaceId: string;
  title: string;
}

interface WorkspaceIdentity {
  workspaceId: string;
}

interface WorkspaceOrderRequest {
  workspaceId: string;
  beforeWorkspaceId?: string;
}

interface WorkspaceSessionOrderRequest {
  workspaceId: string;
  sessionId: string;
  beforeSessionId?: string;
}

interface WorkspaceCreation {
  workspace?: Workspace;
}

export interface WorkspaceCreationCheck {
  workspaceId?: string;
  rejected?: string;
}

interface PresetList {
  presets: AgentPreset[];
}

interface CreateRequest {
  workspaceId: string;
  agentPreset?: string;
}

interface SessionTarget {
  sessionId: string;
}

interface GoalPayload extends SessionTarget {
  ref?: GoalRef;
  objective?: string;
}

interface GoalReply {
  id?: string;
  revision?: number;
  ref?: GoalRef;
}

interface ModelRequest extends SessionTarget {
  provider: string;
  model: string;
  reasoningEffort?: string;
}

interface ModelReply {
  selected?: ModelSelection;
}

interface ModelProviderDirectoryReply {
  providers?: ModelProviderEntryWire[];
}

interface SettingsDocumentReply {
  opened?: boolean;
}

interface CredentialsDescriptionReply {
  credentials?: Record<string, CredentialStateWire>;
}

interface DiscoverModelsReply {
  models?: DiscoveredModelWire[];
}

interface CredentialSetRequest {
  ref: string;
  value: string;
}

interface CredentialRefRequest {
  ref: string;
}

interface RenameSessionRequest extends SessionTarget {
  title: string;
}

interface RenameSessionReply {
  title?: string;
  accepted?: boolean;
}

interface ArchiveReply {
  archived?: boolean;
  archivedSessionIds?: string[];
}

interface HealthCapabilities {
  operations?: number | boolean;
  wsReplayReady?: number | boolean;
  eventsStream?: number | boolean;
  eventEpoch?: number | boolean;
  fileInbox?: number | boolean;
  sessionContinuation?: number | boolean;
  chatFileUploadMaxBytes?: number | boolean;
  filePageUploadMaxBytes?: number | boolean;
}

interface Health extends WireGatewayHealth {
  capabilities?: HealthCapabilities;
}

interface PluginDetailsReply {
  ok?: boolean;
  item?: PluginDetails;
}

interface PluginPlanReply {
  ok?: boolean;
  plan?: PluginPlan;
}

interface PluginJobReply {
  ok?: boolean;
  operation?: PluginJob;
}

interface PluginLockRequest {
  id: string;
  revision: string;
  confirmNoRunningProcess: boolean;
}

interface PluginLockReply {
  ok: boolean;
}

export interface PluginReadme {
  ok?: boolean;
  available?: boolean;
  content?: string;
  truncated?: boolean;
}

export interface ContentBlock extends ImageBlock {
  text?: string;
  receiptId?: string;
}

interface ChatUploadValue {
  receiptId: string;
  file?: ImageReference;
}

interface ChatUploadReply {
  ok?: boolean;
  offset?: number;
  value?: ChatUploadValue;
}

interface MessageSource extends PlanLogSource {
  kind?: string;
}

interface NestedMessage extends PlanLogResult {
  toolCallId?: string;
  content?: ContentBlock[];
  source?: MessageSource;
}

interface EventData extends LegacyAssistantData, PlanLogData {
  subCallId?: string;
  rootCallId?: string;
  content?: ContentBlock[];
  message?: NestedMessage;
  source?: MessageSource;
  usage?: TurnUsage;
  files?: WireDeliveryFile[];
  cwd?: string;
  reason?: TurnEndReason;
}

export interface SessionEvent extends PlanLogEvent {
  type: string;
  seq: number;
  data?: EventData;
  time?: number | string;
}

export interface HistoryEntry {
  event: SessionEvent;
}

export interface HistoryPage extends AssistantSnapshot {
  events: HistoryEntry[];
  hasMore?: boolean;
  projections?: SessionProjections;
}

interface ContinuationQuery {
  sessionId: string;
  ending: number;
}

export type ContinuationOutcome = 'accepted' | 'rejected' | 'pending';

interface PollEvent {
  seq?: number;
  event: LiveFrame;
}

export interface PollPage {
  latestSeq: number;
  waitSupported?: boolean;
  epoch?: string;
  reset?: boolean;
  truncated?: boolean;
  baseline?: LiveFrame[];
  pending?: LiveFrame[];
  events: PollEvent[];
}

interface HistoryQuery {
  sessionId: string;
  maxMessages: number;
  beforeSeq?: number;
  parentSessionId?: string;
  subagentMode?: string;
}

interface SubagentQuery {
  parentSessionId: string;
}

interface SubagentInterrupt {
  parentSessionId: string;
  childSessionId: string;
  mode: string;
}

interface ForkQuery {
  sessionId: string;
  atSeq: number;
}

export interface ForkLookup {
  phase: 'complete' | 'rejected' | 'pending';
  sessionId?: string;
}

interface QueueQuery {
  sessionId: string;
}

interface SessionSearchQuery {
  query: string;
}

interface ComposerReferenceQuery {
  sessionId: string;
  query: string;
}

interface AttachmentQuery {
  sessionId: string;
  attachment: ImageReference;
  parentSessionId?: string;
  subagentMode?: string;
}

interface AttachmentResult {
  data: string;
  attachment?: ImageReference;
}

export type PromptMode = 'queue' | 'steer';
export type SendPreference = 'off' | PromptMode;

interface Prompt {
  sessionId: string;
  mode: PromptMode;
  content: ContentBlock[];
}

interface Envelope {
  type: string;
  rpcId: string;
  method: string;
  payload: Object;
}

interface ReceiptStart {
  method: string;
  payload: Object;
}

interface RpcResult {
  ok: boolean;
  value?: Object;
  error?: RpcFailure;
}

interface RpcFailure {
  code?: string;
  message?: string;
}

interface HostStateAccess {
  writable?: boolean;
}

interface SchedulePageQuery {
  limit: number;
  offset: number;
}

interface ScheduleIdQuery {
  id: string;
}

interface ScheduleHistoryQuery {
  id: string;
  limit: number;
  before?: string;
}

interface DeliveryStatusQuery {
  sessionId: string;
  messageId: string;
}

interface DeliveryStatusReply {
  status?: string;
}

interface ScheduleReply {
  id?: string;
  deleted?: boolean;
  code?: string;
}

interface RpcResponse {
  result?: RpcResult;
}

interface Receipt {
  id?: string;
  method?: string;
  phase: string;
  result?: RpcResponse;
}

interface RespondReceipt {
  accepted: boolean;
}

interface Headers {
  'Content-Type': string;
  'X-Dsh-Remote-Client': string;
  'Accept-Encoding'?: string;
  Accept?: string;
  Authorization?: string;
  Range?: string;
  'If-Range'?: string;
  'X-Dsh-Remote-Inbox-Key'?: string;
}

interface GatewayFailure {
  error?: string;
  message?: string;
}

interface GatewayResponse {
  responseCode: number;
  header: Object;
  result: string | Object | ArrayBuffer;
}

interface DownloadRange {
  start: number;
  end: number;
  snapshot: FileSnapshot;
}

export interface UploadTarget {
  path: string;
  name: string;
  session: string;
  size: number;
}

export interface UploadProbe {
  ok: boolean;
  partialSize: number;
  partExists: boolean;
  targetExists: boolean;
}

export interface UploadReceipt {
  ok: boolean;
  partial?: boolean;
  offset?: number;
  size: number;
  session: string;
  sha256?: string;
}

interface UploadCancellation {
  cancelled: boolean;
}

interface HostCommandInput {
  sessionId: string;
  line: string;
  async: boolean;
}

interface HostCommandResponse {
  ok: boolean;
  executed?: boolean;
  accepted?: boolean;
  operation?: CommandOperation;
}

interface CommandsReply {
  ok?: boolean;
  commands?: SlashEntryWire[];
}

interface SkillsReply {
  skills?: SlashEntryWire[];
}

function responseHeader(header: Object, name: string): string {
  const headers = header as Record<string, string | string[] | number>;
  if (!headers) return '';
  const key = Object.keys(headers).find(key => key.toLowerCase() === name);
  if (!key) return '';
  const value = headers[key];
  return Array.isArray(value) ? value[0] ?? '' : typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

interface SocketHeaders {
  'X-Dsh-Remote-Client': string;
  Authorization?: string;
}

interface SocketTicket {
  ticket: string;
}

export interface EventSocketTarget {
  route: string;
  address?: string;
  headers: Object;
}

export type EventChannel = 'mux' | 'host';

/** SSE 事件流的三个回调；`batch` 收到 `event: batch` 的原始 JSON，由 EventFeed 校验。 */
export interface EventStreamSink {
  open: () => void;
  batch: (raw: string) => void;
  closed: (failed: boolean) => void;
}

export interface HarmonyPushRegistration {
  configured: boolean;
  expiresAt: number;
}

interface HarmonyPushToken {
  token: string;
  renewFrom?: number;
}

interface ContextDetailRequest {
  sessionId: string;
}

export class GatewayError extends Error {
  readonly rejected: boolean;
  readonly status: number;
  readonly code?: string;
  readonly detail?: string;
  constructor(message: string, rejected: boolean = false, status: number = 0, code?: string, detail?: string) {
    super(message);
    this.rejected = rejected;
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

interface DeviceAccessFailure {
  code?: string;
  error?: string;
}

interface CreatedDirectory {
  ok: boolean;
  name: string;
  path: string;
}

interface ServiceAction {
  action: string;
  requestId: string;
}

interface DoctorCreate {
  cwd?: string;
  workspaceId?: string;
}

interface ExtensionImage {
  data: Uint8Array;
  mime: string;
}

interface ExtensionPageKey {
  extensionId: string;
  pageId: string;
}

interface ExtensionRead extends ExtensionPageKey {
  expectedRevision: number;
  method: string;
  requestId: string;
  params: Record<string, Object>;
}

interface ExtensionRender {
  extensionId: string;
  entry: string;
  protocolVersion: number;
  capabilities: string[];
  pageId?: string;
}

interface DevicePacket {
  blob: string;
}

interface OperationScope {
  sessionId?: string;
}

export class Gateway {
  readonly connection: Connection;
  onWriteStart?: (id: string, method: string, sessionId: string, payload: Object) => Promise<void>;
  onWriteFinish?: (id: string, result: OperationOutcome) => void;
  private readonly requests: Set<http.HttpRequest> = new Set();
  private readonly streamCancels: Set<() => void> = new Set();
  private readonly relay?: RelayHttp;
  private policy: NetworkPolicy;
  private receipts: boolean = false;
  private continuation: boolean = false;
  private replayReady: boolean = false;
  private eventStreamReady: boolean = false;
  private fileInboxAvailable: boolean = false;
  private chatMaxBytes: number = chatUploadMaxBytes();
  private fileMaxBytes: number = filePageUploadMaxBytes();
  private closed: boolean = false;

  constructor(connection: Connection, policy: NetworkPolicy = networkPolicy('normal')) {
    this.connection = connection;
    this.policy = policy;
    if (connection.relayPairing !== undefined) {
      this.relay = new RelayHttp(connection.address, connection.relayPairing);
    }
  }

  /** 切换弱网档位后更新超时与分页；已建立的连接不受影响。 */
  setPolicy(policy: NetworkPolicy): void {
    this.policy = policy;
  }

  get wsReplayReady(): boolean {
    return this.replayReady;
  }

  /**
   * `/api/events.stream` 只在直连且网关公布 `eventsStream` 能力时可用。
   * 加密中转暂不承载长连接 SSE（需要为 RelayHttp 增加长驻流语义）。
   */
  get supportsEventStream(): boolean {
    return this.eventStreamReady && this.relay === undefined;
  }

  /** EventFeed 的独立读连接继承主连接的实时能力，避免重复探测 `/health`。 */
  adoptEventCapabilities(source: Gateway): void {
    this.replayReady = source.wsReplayReady;
    this.eventStreamReady = source.eventStreamReady;
  }

  get supportsFileInbox(): boolean {
    return this.fileInboxAvailable;
  }

  get supportsOperations(): boolean {
    return this.receipts;
  }

  get supportsContinuation(): boolean {
    return this.receipts && this.continuation;
  }

  /** From `/health` capabilities; defaults to the direct/full-connection limit until checked. */
  get chatFileUploadMaxBytes(): number {
    return this.chatMaxBytes;
  }

  /** From `/health` capabilities; defaults to the gateway's 2 GiB file-page limit until checked. */
  get filePageUploadMaxBytes(): number {
    return this.fileMaxBytes;
  }

  close(): void {
    this.closed = true;
    this.relay?.close();
    this.streamCancels.forEach(cancel => cancel());
    this.requests.forEach((request: http.HttpRequest) => request.destroy());
    this.requests.clear();
  }

  private async request<T>(route: string, method: http.RequestMethod, body?: Object,
    readTimeout?: number, authenticated: boolean = true, maxBytes?: number): Promise<T> {
    const options: http.HttpRequestOptions = { method: method,
      extraData: body === undefined ? undefined : JSON.stringify(body), expectDataType: http.HttpDataType.STRING,
      readTimeout: readTimeout ?? this.policy.httpReadTimeout };
    if (maxBytes !== undefined) options.maxLimit = maxBytes;
    const response = await this.exchange(route, options, authenticated);
    return this.decode<T>(response);
  }

  private decode<T>(response: GatewayResponse): T {
    if (typeof response.result !== 'string') throw new GatewayError('网关返回了无法读取的数据。', false, 0, 'INVALID_JSON');
    try {
      return JSON.parse(response.result) as T;
    } catch {
      throw new GatewayError('网关返回了无法读取的数据。', false, 0, 'INVALID_JSON');
    }
  }

  private async exchange(route: string, options: http.HttpRequestOptions,
    authenticated: boolean = true, range?: DownloadRange, readErrorResponse: boolean = false): Promise<GatewayResponse> {
    if (this.closed) {
      throw new GatewayError('连接已关闭。');
    }
    if (options.readTimeout === undefined) options.readTimeout = this.policy.httpReadTimeout;
    const explicitType = options.header ? responseHeader(options.header, 'content-type') : '';
    const contentType = explicitType || (options.extraData instanceof ArrayBuffer ? 'application/octet-stream' : 'application/json');
    let headers: Headers = range ? { 'Content-Type': contentType, 'X-Dsh-Remote-Client': 'app',
      Range: 'bytes=' + range.start + '-' + range.end, 'If-Range': range.snapshot.etag } :
      { 'Content-Type': contentType, 'X-Dsh-Remote-Client': 'app' };
    if (route === '/api/file-inbox' && options.header) {
      const key = responseHeader(options.header, 'x-dsh-remote-inbox-key');
      if (!validInboxKey(key)) throw new GatewayError('收件设备凭据无效。');
      headers = { 'Content-Type': contentType, 'X-Dsh-Remote-Client': 'app', 'X-Dsh-Remote-Inbox-Key': key };
    }
    if (authenticated) {
      if (this.connection.computerId) await this.verifyAddress();
      if (this.closed) throw new GatewayError('连接已关闭。');
      headers.Authorization = 'Bearer ' + this.connection.token;
    }
    const endpoint = endpointKind(this.connection.address, !!this.relay);
    const step = new DiagnosticStep(endpoint === 'relay' ? 'http.relay' :
      endpoint === 'other' ? 'http.other' : 'http.direct', endpoint);
    try {
      const response = await this.exchangeTransport(route, options, headers).catch((error: Error) => {
        step.fail(error as DiagnosticErrorLike, 'network');
        throw error;
      });
      const status = response.responseCode;
      step.finish(status);
      if (readErrorResponse) return response;
      if (route === '/admin/api/tree' && status >= 400 && status < 500 && typeof response.result === 'string') {
        let reason = '';
        try {
          const body = JSON.parse(response.result) as DeviceAccessFailure;
          reason = body.code ?? body.error ?? '';
        } catch {}
        if (reason === 'ROLE_CHANGED' || reason === 'ROLE_CONFLICT') {
          throw new GatewayError('设备权限已变化，请刷新核对。', true, status, reason);
        }
      }
      if (status === 401 || status === 403) {
        throw new GatewayError('网关拒绝了访问，请核对令牌或设备权限。', true, status);
      }
      if (status === 426) {
        throw new GatewayError('此入口需要加密中转配对。请从主机管理页获取设备配对文件。', true, status);
      }
      if (status < 200 || status >= 300) {
        throw new GatewayError('网关返回 HTTP ' + status + '。', status >= 400 && status < 500, status);
      }
      return response;
    } catch (error) {
      if (error instanceof GatewayError) {
        throw error;
      }
      throw new GatewayError(this.relay ? '无法连接加密中转，请检查网络、配对有效期和主机状态。' :
        '无法读取网关响应，请检查网络和主机地址。');
    }
  }

  private async exchangeTransport(route: string, options: http.HttpRequestOptions,
    headers: Headers): Promise<GatewayResponse> {
    if (this.relay) {
      const data = options.extraData;
      const response = await this.relay.request({ method: options.method ?? http.RequestMethod.GET,
        route: route, headers: headers, body: typeof data === 'string' || data instanceof ArrayBuffer ? data : undefined,
        timeout: options.readTimeout ?? 15000, maxBytes: options.maxLimit });
      return { responseCode: response.status, header: response.headers,
        result: options.expectDataType === http.HttpDataType.ARRAY_BUFFER ? response.body :
          util.TextDecoder.create('utf-8').decodeToString(new Uint8Array(response.body)) };
    }
    const request = http.createHttp();
    this.requests.add(request);
    options.header = headers;
    if (this.connection.computerId) options.usingProxy = false;
    options.connectTimeout = this.policy.connectTimeout;
    options.maxRedirects = 0;
    options.usingCache = false;
    try {
      const response = await request.request(this.connection.address + route, options);
      return { responseCode: response.responseCode, header: response.header, result: response.result };
    } finally {
      if (this.requests.delete(request)) {
        request.destroy();
      }
    }
  }

  async announcements(appVersion: string): Promise<Announcement[]> {
    const result = await this.request<AnnouncementFeed | WireAnnouncement | WireAnnouncement[]>('/announcements.json',
      http.RequestMethod.GET, undefined, 12000, false, ANNOUNCEMENT_BYTES);
    if (!result || typeof result !== 'object') throw new GatewayError('网关返回了无法读取的公告。');
    return readAnnouncements(result, Date.now(), appVersion);
  }

  async appReleaseCatalog(localVersion: string): Promise<ReleaseCatalog> {
    const catalog = await this.request<ReleaseCatalog>('/update.json?local=' + encodeURIComponent(localVersion),
      http.RequestMethod.GET, undefined, 8000, false, 256 * 1024);
    if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog)) {
      throw new GatewayError('网关返回了无法读取的发布信息。');
    }
    return catalog;
  }

  get quickTunnel(): boolean {
    return this.relay?.quickTunnel === true;
  }

  get securePushTransport(): boolean {
    return !this.quickTunnel && (!!this.relay || this.connection.address.startsWith('https://'));
  }

  async harmonyPush(method: http.RequestMethod = http.RequestMethod.GET, token?: string,
    renewFrom?: number): Promise<HarmonyPushRegistration> {
    if (!this.securePushTransport) throw new GatewayError(this.quickTunnel ?
      '加密快速入口仅支持后台定时检查。' : '离线推送需要 HTTPS 或加密中转。');
    const body: HarmonyPushToken | undefined = token === undefined ? undefined : { token: token, renewFrom: renewFrom };
    try {
      const state = await this.request<HarmonyPushRegistration>('/api/harmony-push', method, body, 8000);
      if (!state || typeof state.configured !== 'boolean' || !Number.isSafeInteger(state.expiresAt) || state.expiresAt < 0) {
        throw new GatewayError('网关返回了无法识别的推送状态。');
      }
      return state;
    } catch (error) {
      if (error instanceof GatewayError) {
        if (method === http.RequestMethod.GET && (error.status === 404 || error.status === 405)) {
          return { configured: false, expiresAt: 0 };
        }
        throw error;
      }
      throw new GatewayError('无法读取当前网关的离线推送状态。');
    }
  }

  async submitCommunity(payload: FeedbackSubmission): Promise<FeedbackOutcome> {
    try {
      const response = await this.exchange('/feedback', { method: http.RequestMethod.POST, extraData: JSON.stringify(payload),
        expectDataType: http.HttpDataType.STRING, readTimeout: 40000, maxLimit: 64 * 1024 }, true, undefined, true);
      let data: FeedbackReply | undefined;
      try { data = this.decode<FeedbackReply>(response); } catch (_error) {}
      return feedbackOutcome(response.responseCode, data);
    } catch (_error) {
      return feedbackOutcome(0);
    }
  }

  async fileDirectory(path: string): Promise<HostDirectory> {
    const data = await this.request<HostDirectory>('/fs/list?path=' + encodeURIComponent(path), http.RequestMethod.GET);
    if (typeof data?.path !== 'string' || !data.path || !Array.isArray(data.entries)) {
      throw new GatewayError('网关返回了无法读取的目录。');
    }
    return { path: data.path, platform: data.platform, separator: data.separator,
      roots: Array.isArray(data.roots) ? data.roots.filter(root => typeof root === 'string' && !!root) : [],
      entries: data.entries.filter(entry => !!entry && typeof entry.name === 'string' && !!entry.name &&
        typeof entry.path === 'string' && !!entry.path && (entry.type === 'dir' ||
          (entry.type === 'file' && Number.isSafeInteger(entry.size) && entry.size >= 0))) };
  }

  async createDirectory(parent: string, input: string): Promise<string> {
    const name = input.trim();
    if (!parent || !name || name.length > 160 || /^[.]{1,2}$/.test(name) || /[\\/\u0000-\u001f\u007f]/.test(name)) {
      throw new GatewayError('请填写单个文件夹名称，不能包含路径。', true);
    }
    const route = '/fs/mkdir?path=' + encodeURIComponent(parent) + '&name=' + encodeURIComponent(name);
    try {
      const created = await this.request<CreatedDirectory>(route, http.RequestMethod.POST, undefined, 10000);
      if (!created?.ok || created.name !== name || typeof created.path !== 'string' ||
        created.path.split(/[\\/]/).pop() !== name) throw new GatewayError('未能核对创建结果，请刷新文件列表。');
      return created.path;
    } catch (err) {
      if (err instanceof GatewayError && err.status === 409) throw new GatewayError('同名目录已存在，请换一个名称。', true);
      throw err as Error;
    }
  }

  async filePreview(path: string): Promise<HostPreview> {
    const data = await this.request<HostPreview>('/fs/preview?path=' + encodeURIComponent(path), http.RequestMethod.GET);
    if (typeof data?.content !== 'string' || typeof data.extension !== 'string') {
      throw new GatewayError('网关返回了无法读取的预览。');
    }
    return data;
  }

  async fileSnapshot(path: string): Promise<FileSnapshot> {
    const response = await this.exchange('/fs/file?path=' + encodeURIComponent(path) + '&download=1',
      { method: http.RequestMethod.HEAD, readTimeout: 12000 });
    const length = responseHeader(response.header, 'content-length');
    const size = Number(length);
    const etag = responseHeader(response.header, 'etag');
    if (!/^[0-9]+$/.test(length) || !Number.isSafeInteger(size) || size < 0 || !/^"[^"\r\n]+"$/.test(etag)) {
      throw new GatewayError('网关未提供可验证的文件版本。');
    }
    return { size: size, etag: etag };
  }

  async fileRange(path: string, snapshot: FileSnapshot, start: number, end: number): Promise<ArrayBuffer> {
    const response = await this.exchange('/fs/file?path=' + encodeURIComponent(path) + '&download=1',
      { method: http.RequestMethod.GET, expectDataType: http.HttpDataType.ARRAY_BUFFER, readTimeout: 30000,
        maxLimit: Math.max(65536, end - start + 1) }, true, { start: start, end: end, snapshot: snapshot });
    const range = responseHeader(response.header, 'content-range');
    const etag = responseHeader(response.header, 'etag');
    if (response.responseCode !== 206 || !(response.result instanceof ArrayBuffer) ||
      !rangeMatches(snapshot, start, end, range, etag, response.result.byteLength)) {
      throw new GatewayError('下载期间主机文件已变化，或网关返回的分段不完整。');
    }
    return response.result;
  }

  uploadProbe(target: UploadTarget): Promise<UploadProbe> {
    return this.uploadExchange('/fs/upload-probe' + uploadProbeQuery(target.path, target.name, target.session, target.size),
      { method: http.RequestMethod.GET, expectDataType: http.HttpDataType.STRING, readTimeout: 20000,
        maxLimit: 65536 }).then(response => this.decode<UploadProbe>(response));
  }

  async uploadChunk(target: UploadTarget, offset: number, bytes: ArrayBuffer, sha256: string = ''): Promise<UploadReceipt> {
    // Every frame (including a zero-byte finish) keeps the binary content type and a body, so the
    // direct transport still sends Content-Length: 0 and RelayHttp writes the same length itself.
    const response = await this.uploadExchange('/fs/upload' + uploadChunkQuery(target.path, target.name, target.session,
      target.size, offset, sha256), { method: http.RequestMethod.POST, extraData: bytes,
      header: uploadChunkHeaders(bytes.byteLength), expectDataType: http.HttpDataType.STRING,
      readTimeout: sha256 ? 120000 : 45000, maxLimit: 65536 });
    if (response.responseCode !== (sha256 ? 201 : 200)) throw new GatewayError('主机未确认上传进度。');
    return this.decode<UploadReceipt>(response);
  }

  async cancelUpload(target: UploadTarget): Promise<void> {
    const result = await this.uploadExchange('/fs/upload-control' + uploadCancelQuery(target.path, target.name,
      target.session, target.size), { method: http.RequestMethod.POST, expectDataType: http.HttpDataType.STRING,
      readTimeout: 20000, maxLimit: 65536 }).then(response => this.decode<UploadCancellation>(response));
    if (result?.cancelled !== true) throw new GatewayError('主机暂未确认清理上传分片。');
  }

  async uploadChatFileChunk(sessionId: string, file: DraftFile, uploadId: string, offset: number,
    bytes: ArrayBuffer, checksum: string): Promise<string> {
    const route = '/fs/upload' + chatUploadQuery(sessionId, file.name, uploadId, file.size, offset);
    const response = await this.uploadExchange(route, { method: http.RequestMethod.POST, extraData: bytes,
      header: uploadChunkHeaders(bytes.byteLength), expectDataType: http.HttpDataType.STRING,
      readTimeout: 120000, maxLimit: 16384 });
    const reply = this.decode<ChatUploadReply>(response);
    const end = offset + bytes.byteLength;
    if (reply?.ok === true) {
      if (end < file.size && reply.offset === end) return '';
      const value = reply.value;
      if (end === file.size && typeof value?.receiptId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value.receiptId) &&
        value.file?.bytes === file.size && value.file.attachmentId === 'sha256:' + checksum) return value.receiptId;
    }
    throw new GatewayError('主机未确认收到完整附件。', true);
  }

  /**
   * Reads the JSON failure body of an upload/file-transfer request so callers can show an
   * actionable sentence instead of only the HTTP status. Binary responses never reach here:
   * every caller sets `expectDataType: STRING` with a small `maxLimit`.
   */
  private async uploadExchange(route: string, options: http.HttpRequestOptions): Promise<GatewayResponse> {
    const response = await this.exchange(route, options, true, undefined, true);
    const status = response.responseCode;
    if (status >= 200 && status < 300) return response;
    let failure: GatewayFailure = {};
    if (typeof response.result === 'string') {
      try {
        const value = JSON.parse(response.result) as GatewayFailure;
        if (value && typeof value === 'object') failure = value;
      } catch (_error) {
        // Older gateways and relay edges can answer with a non-JSON error page.
      }
    }
    const code = typeof failure.error === 'string' ? failure.error : '';
    const message = typeof failure.message === 'string' ? failure.message : '';
    throw new GatewayError(uploadErrorText(status, code, message), status >= 400 && status < 500, status,
      code ? code : undefined, message ? message : undefined);
  }

  async downloadSessionZip(sessionId: string, started: (total?: number) => void,
    write: (bytes: ArrayBuffer) => void): Promise<void> {
    const route = '/api/session.export?sessionId=' + encodeURIComponent(sessionId) + '&includeDescendants=true';
    const deadline = 125000;
    await this.exchange(route, { method: http.RequestMethod.HEAD, readTimeout: deadline });
    if (this.closed) throw new GatewayError('已取消下载。');
    const receiveHeaders = (values: Object): void => {
      const type = responseHeader(values, 'content-type').split(';', 1)[0].trim().toLowerCase();
      const encoding = responseHeader(values, 'content-encoding').toLowerCase();
      const length = responseHeader(values, 'content-length');
      if (!['application/zip', 'application/octet-stream', 'application/x-zip-compressed'].includes(type) ||
        (encoding && encoding !== 'identity')) throw new GatewayError('主机未返回可保存的 ZIP 文件。');
      if (length && (!/^\d+$/.test(length) || Number(length) > MAX_EXPORT_BYTES)) {
        throw new GatewayError('会话导出超过 64 MiB 或大小无效。');
      }
      started(length ? Number(length) : undefined);
    };
    await this.streamFile(route, deadline, MAX_EXPORT_BYTES, '会话 ZIP', receiveHeaders, write);
  }

  async downloadSessionFile(sessionId: string, file: ConversationFile, write: (bytes: ArrayBuffer) => void): Promise<number> {
    if (!sessionId || sessionId.length > 200 || !/^[a-f0-9]{64}$/.test(file.attachmentId)) {
      throw new GatewayError('会话附件引用无效。');
    }
    const route = '/remote/api/session-file?sessionId=' + encodeURIComponent(sessionId) +
      '&attachmentId=' + encodeURIComponent(file.attachmentId);
    const deadline = 125000;
    const head = await this.exchange(route, { method: http.RequestMethod.HEAD, readTimeout: deadline });
    const validate = (values: Object, expected?: number): number => {
      const type = responseHeader(values, 'content-type').split(';', 1)[0].trim().toLowerCase();
      const encoding = responseHeader(values, 'content-encoding').trim().toLowerCase();
      const length = responseHeader(values, 'content-length');
      const size = Number(length);
      if (type !== 'application/octet-stream' || (encoding && encoding !== 'identity') || !/^\d+$/.test(length) ||
        !Number.isSafeInteger(size) || (expected !== undefined && expected !== size)) {
        throw new GatewayError('会话附件的响应大小或格式无效。');
      }
      if (size > MAX_CHAT_FILE_BYTES) throw new GatewayError('会话附件超过 64 MiB。');
      return size;
    };
    const size = validate(head.header, file.bytes);
    let received = 0;
    await this.streamFile(route, deadline, MAX_CHAT_FILE_BYTES, '会话附件', values => { validate(values, size); }, packet => {
      if (packet.byteLength > size - received) throw new GatewayError('会话附件超过主机声明的大小。');
      write(packet);
      received += packet.byteLength;
    });
    if (received !== size) throw new GatewayError('会话附件下载不完整。');
    return received;
  }

  async fileInbox<T>(key: string, action?: InboxAction): Promise<T> {
    if (!validInboxKey(key)) throw new GatewayError('收件设备凭据无效。');
    const response = await this.exchange('/api/file-inbox', { method: action ? http.RequestMethod.POST : http.RequestMethod.GET,
      extraData: action ? JSON.stringify(action) : undefined, header: { 'X-Dsh-Remote-Inbox-Key': key },
      expectDataType: http.HttpDataType.STRING, maxLimit: 1024 * 1024, readTimeout: 12000 }, true, undefined, true);
    const status = response.responseCode;
    if (status < 200 || status >= 300) {
      let code: string | undefined;
      try {
        code = this.decode<GatewayFailure>(response)?.error;
      } catch {
        // Older gateways can return a non-JSON error page.
      }
      throw new GatewayError(inboxGatewayMessage(status, code) || '网关无法处理收件箱请求。', status < 500, status, code);
    }
    return this.decode<T>(response);
  }

  async inboxTransfers(key: string): Promise<InboxTransfer[]> {
    const result = await this.fileInbox<InboxList>(key);
    if (!Array.isArray(result?.transfers)) throw new GatewayError('无法读取收件箱。');
    return result.transfers.filter(row => validInboxTransfer(row));
  }

  async downloadInboxFile(file: InboxTransfer, write: (bytes: ArrayBuffer) => void): Promise<number> {
    if (!validInboxTicket(file)) throw new GatewayError('收件箱下载凭据无效。');
    const route = '/fs/inbox-file?id=' + encodeURIComponent(file.id) + '&ticket=' + encodeURIComponent(file.ticket ?? '');
    let received = 0;
    await this.streamFile(route, 125000, MAX_INBOX_BYTES, '收件箱文件', headers => {
      if (!matchesInboxDownload(file.size, responseHeader(headers, 'content-type'),
        responseHeader(headers, 'content-encoding'), responseHeader(headers, 'content-length'))) {
        throw new GatewayError('主机返回的文件格式或大小与投递记录不一致。');
      }
    }, packet => {
      if (packet.byteLength > file.size - received) throw new GatewayError('下载内容超过主机声明的文件大小。');
      write(packet);
      received += packet.byteLength;
    });
    if (received !== file.size) throw new GatewayError('收件箱文件下载不完整。');
    return received;
  }

  private async streamFile(route: string, deadline: number, limit: number, label: string,
    receiveHeaders: (values: Object) => void, write: (bytes: ArrayBuffer) => void): Promise<void> {
    if (this.connection.computerId) await this.verifyAddress();
    if (this.closed) throw new GatewayError('已取消下载。');
    const headers: Headers = { 'Content-Type': 'application/json', 'X-Dsh-Remote-Client': 'app',
      'Accept-Encoding': 'identity', Authorization: 'Bearer ' + this.connection.token };
    if (this.relay) {
      await this.relay.stream({ method: http.RequestMethod.GET, route: route, headers: headers,
        timeout: deadline, maxBytes: limit }, head => {
        if (head.status !== 200) throw new GatewayError('主机拒绝下载' + label + '。', true, head.status);
        receiveHeaders(head.headers);
      }, write);
    } else {
      await this.streamDirectFile(route, headers, deadline, limit, label, receiveHeaders, write);
    }
  }

  private streamDirectFile(route: string, headers: Headers, timeout: number, limit: number, label: string,
    receiveHeaders: (values: Object) => void, write: (bytes: ArrayBuffer) => void): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const request = http.createHttp();
      let done = false;
      let ended = false;
      let gotHeaders = false;
      let headerError: GatewayError | undefined;
      let status: number | undefined;
      let timer = -1;
      const finish = (error?: GatewayError): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.streamCancels.delete(cancel);
        request.off('headersReceive');
        request.off('dataReceive');
        request.off('dataEnd');
        request.destroy();
        if (error) reject(error);
        else resolve();
      };
      const cancel = (): void => finish(new GatewayError('已取消下载。'));
      const settle = (): void => {
        if (status === undefined) return;
        if (status !== 200) finish(new GatewayError('主机拒绝下载' + label + '。', true, status));
        else if (headerError) finish(headerError);
        else if (ended) finish(gotHeaders ? undefined : new GatewayError(label + '响应缺少文件信息。'));
      };
      this.streamCancels.add(cancel);
      request.on('headersReceive', values => {
        if (done) return;
        try {
          receiveHeaders(values);
          gotHeaders = true;
        } catch (error) {
          headerError = error instanceof GatewayError ? error : new GatewayError(label + '文件信息无效。');
          settle();
        }
      });
      request.on('dataReceive', bytes => {
        if (done || headerError) return;
        try {
          write(bytes);
        } catch (error) {
          finish(error instanceof GatewayError ? error : new GatewayError('无法暂存' + label + '。'));
        }
      });
      request.on('dataEnd', () => { ended = true; settle(); });
      timer = setTimeout(() => finish(new GatewayError('下载' + label + '超时。')), timeout);
      void request.requestInStream(this.connection.address + route, { method: http.RequestMethod.GET,
        header: headers, usingProxy: !this.connection.computerId, connectTimeout: 6000, readTimeout: timeout, maxRedirects: 0,
        usingCache: false, maxLimit: limit }).then(code => {
        status = code;
        settle();
      }).catch(() => finish(new GatewayError(label + '下载中断。')));
    });
  }

  async executePlanMode(sessionId: string, turnOn: boolean): Promise<void> {
    if (!await this.executeSlashCommand(sessionId, turnOn ? '/plan' : '/plan off')) {
      throw new GatewayError('主机未执行计划模式命令。', true);
    }
  }

  async permissions(): Promise<PermissionOption[]> {
    try {
      const reply = await this.rpc<PermissionCatalog>('permissionPresets.catalog', new Object(), 10000);
      return permissionOptions(reply);
    } catch (error) {
      if (!(error instanceof GatewayError) || error.status === 401 || error.status === 403) throw error as Error;
      if (![404, 405, 501].includes(error.status) && !['method_not_found', 'method-not-found', 'METHOD_NOT_FOUND', '-32601'].includes(error.code ?? '')) throw error as Error;
      return ['read-only', 'workspace-write', 'danger-full-access'].map((mode: string): PermissionOption =>
        ({ value: mode, name: mode, description: '旧版主机兼容选项，请核对主机支持情况。' }));
    }
  }

  async reviewSummary(sessionId: string, approvalId: string, callId?: string): Promise<string> {
    const query: ReviewSummaryQuery = { sessionId: sessionId, approvalId: approvalId, callId: callId, consent: true };
    const reply = await this.request<ReviewSummaryReply>('/remote/api/approval-summary', http.RequestMethod.POST,
      query, 18000, true, 8192);
    if (reply?.ok !== true || typeof reply.summary !== 'string' || !reply.summary.trim() || reply.summary.length > 240) {
      throw new GatewayError('未收到完整摘要。');
    }
    return reply.summary;
  }

  async listSlashCommands(sessionId: string): Promise<SlashEntry[]> {
    const scope: SessionTarget = { sessionId: sessionId };
    const replies = await Promise.all([
      this.request<CommandsReply>('/remote/api/command?sessionId=' + encodeURIComponent(sessionId),
        http.RequestMethod.GET, undefined, 5000).catch(() => undefined),
      this.rpc<SkillsReply>('skills.list', scope, 5000).catch(() => undefined)
    ]);
    const commands = replies[0];
    const skills = replies[1];
    if (commands?.ok !== true && !Array.isArray(skills?.skills)) throw new GatewayError('暂时无法读取主机命令。');
    return slashCatalog(commands?.ok === true ? commands.commands : undefined, skills?.skills);
  }

  async executeSlashCommand(sessionId: string, line: string, onAccepted?: (operation: CommandOperation) => void): Promise<boolean> {
    const name = slashName(line);
    if (!name) throw new GatewayError('主机命令格式有误。', true);
    const input: HostCommandInput = { sessionId: sessionId, line: line, async: true };
    if (new util.TextEncoder().encodeInto(JSON.stringify(input)).byteLength > 8192) {
      throw new GatewayError('主机命令参数太长。', true);
    }
    let reply: HostCommandResponse;
    try {
      reply = await this.request<HostCommandResponse>('/remote/api/command', http.RequestMethod.POST, input, 10000);
    } catch (error) {
      if (error instanceof GatewayError && [404, 405].includes(error.status) && slashCanBecomeMessage(name)) return false;
      throw error as Error;
    }
    if (reply?.ok === true && reply.executed === false) return false;
    if (name === 'plan' && reply?.ok === false) throw new GatewayError('主机未执行计划模式命令。', true);
    if (reply?.ok !== true || reply.executed !== true) throw new GatewayError('未收到可确认的主机命令回执。');
    if (reply.accepted !== true) return true;
    const first = reply.operation;
    if (!first || !sameCommandOperation(name, first, first)) throw new GatewayError('主机未提供可追踪的命令回执。');
    onAccepted?.(first);
    const deadline = Date.now() + (['compact', 'export'].includes(name) ? 125000 : 20000);
    let current = first;
    while (current.active === true && Date.now() < deadline && !this.closed) {
      await new Promise<void>(resolve => setTimeout(resolve, 400));
      if (this.closed || Date.now() >= deadline) break;
      let status: HostCommandResponse;
      try {
        status = await this.request<HostCommandResponse>(
          '/remote/api/command-status?sessionId=' + encodeURIComponent(sessionId), http.RequestMethod.GET, undefined,
          Math.max(1, Math.min(4500, deadline - Date.now())));
      } catch {
        throw new GatewayError('暂时无法核对主机命令状态。');
      }
      if (status?.ok !== true || !status.operation || !sameCommandOperation(name, first, status.operation)) {
        throw new GatewayError('未收到匹配的主机命令状态。');
      }
      current = status.operation;
    }
    if (current.active === false && current.executed === false && ['complete', 'failed'].includes(current.phase)) return false;
    if (current.active === false && current.phase === 'failed') throw new GatewayError('主机报告命令执行失败。', true);
    if (current.active !== false || current.phase !== 'complete') throw new GatewayError('命令结果仍待主机确认。');
    return true;
  }

  private verifiedUntil: number = 0;
  private verifiedNetwork: number = -1;
  private verifying?: Promise<void>;
  private verifiedBook?: AddressBook;

  get addressBook(): AddressBook | undefined {
    return this.verifiedBook;
  }

  private defaultNetwork(): number {
    try {
      return networkConnection.getDefaultNetSync().netId;
    } catch {
      return -1;
    }
  }

  private async proveAddress(network: number): Promise<void> {
    const connection = this.connection;
    try {
      const book = await addressProof(connection.token, connection.computerId ?? '', connection.excluded ?? [],
        async (authorization: string): Promise<string> => {
          const headers: Headers = { 'Content-Type': 'application/json', 'X-Dsh-Remote-Client': 'app',
            Authorization: authorization };
          const options: http.HttpRequestOptions = { method: http.RequestMethod.GET, readTimeout: 4000, maxLimit: 4096,
            usingProxy: false, expectDataType: http.HttpDataType.STRING };
          const result = await this.exchangeTransport('/health?probe=addresses', options, headers);
          if (result.responseCode !== 200 || typeof result.result !== 'string') throw new Error('UNVERIFIED');
          return result.result;
        });
      if (this.closed || this.defaultNetwork() !== network) throw new Error('HOST_CHANGED');
      this.verifiedNetwork = network;
      this.verifiedBook = book;
      this.verifiedUntil = Date.now() + 15000;
    } catch {
      throw new GatewayError('无法核对电脑身份，请检查网络或重新配对。', true, 0, 'HOST_CHANGED');
    }
  }

  private async verifyAddress(): Promise<void> {
    if (!this.connection.computerId) return;
    if (this.closed) throw new GatewayError('连接已关闭。');
    const network = this.defaultNetwork();
    if (network > 0 && network === this.verifiedNetwork && this.verifiedUntil > Date.now()) return;
    if (!this.verifying) this.verifying = this.proveAddress(network);
    try {
      await this.verifying;
      if (this.closed || this.verifiedNetwork !== this.defaultNetwork()) throw new GatewayError('网络已变化，请重新连接。');
    } finally {
      this.verifying = undefined;
    }
  }

  async exchangeDevices(blob: string): Promise<string> {
    if (!this.connection.computerId || this.relay || !blob || blob.length > 196608) throw new Error('INVALID_TREE');
    await this.verifyAddress();
    const reply = await this.request<DevicePacket>('/device-tree/exchange', http.RequestMethod.POST, { blob: blob } as DevicePacket,
      3500, false, 197000);
    if (typeof reply?.blob !== 'string' || !/^[\w-]{1,196608}$/.test(reply.blob)) throw new Error('INVALID_TREE');
    return reply.blob;
  }

  async relayStatus(change?: RelayChange): Promise<RelayStatus> {
    const result = await this.request<RelayStatus>(change ? '/admin/api/relay' : '/relay',
      change ? http.RequestMethod.POST : http.RequestMethod.GET, change, 20000, true, 128 * 1024);
    if (result?.supported !== true) throw new GatewayError('此主机不支持中转管理。');
    return result;
  }

  async provisionRelay(input: RelayPairRequest): Promise<RelayGrant> {
    return this.request<RelayGrant>('/admin/api/relay/pair', http.RequestMethod.POST, input, 15000, true, 32768);
  }

  async deviceRequest(data: DeviceEnvelope): Promise<DeviceChallenge> {
    return this.request<DeviceChallenge>('/admin/api/tree', http.RequestMethod.POST, data, 20000, true, 512 * 1024);
  }

  async check(): Promise<void> {
    if (this.connection.computerId) await this.verifyAddress();
    const health = await this.request<Health>('/health', http.RequestMethod.GET, undefined, 6000, false);
    if (!verifiedGateway(health)) {
      throw new GatewayError('此地址没有返回 DSH Remote 网关状态。');
    }
    this.applyHealth(health);
  }

  /**
   * Reads `/health` again before a file-page upload so a changed basic/full allowance is noticed
   * up front. Errors are mapped from the JSON body (`FILE_QUOTA_EXCEEDED` and similar) instead of
   * surfacing a bare HTTP status.
   */
  async uploadCapacity(): Promise<UploadCapacity> {
    const response = await this.uploadExchange('/health', { method: http.RequestMethod.GET,
      expectDataType: http.HttpDataType.STRING, readTimeout: 12000, maxLimit: 65536 });
    const health = this.decode<Health>(response);
    if (!verifiedGateway(health)) throw new GatewayError('此地址没有返回 DSH Remote 网关状态。');
    this.applyHealth(health);
    return { chatFileUploadMaxBytes: this.chatMaxBytes, filePageUploadMaxBytes: this.fileMaxBytes };
  }

  private applyHealth(health: Health): void {
    const operations = health.capabilities?.operations;
    this.receipts = operations === true || operations === 1;
    const continuation = health.capabilities?.sessionContinuation;
    this.continuation = continuation === true || continuation === 1;
    const replayReady = health.capabilities?.wsReplayReady;
    this.replayReady = replayReady === true || replayReady === 1;
    const eventsStream = health.capabilities?.eventsStream;
    this.eventStreamReady = eventsStream === true || eventsStream === 1;
    const fileInbox = health.capabilities?.fileInbox;
    this.fileInboxAvailable = fileInbox === true || fileInbox === 1;
    this.chatMaxBytes = chatUploadMaxBytes(health.capabilities?.chatFileUploadMaxBytes);
    this.fileMaxBytes = filePageUploadMaxBytes(health.capabilities?.filePageUploadMaxBytes);
  }

  async connectionStatus(): Promise<GatewayStatus> {
    try {
      const route = '/health?probe=fresh';
      const timeout = this.relay ? this.policy.relayProbeTimeout : this.policy.probeTimeout;
      const reply = await this.request<Health>(route, http.RequestMethod.GET, undefined, timeout, false, 65536);
      const status = readGatewayStatus(reply);
      // New gateways omit upstream details on anonymous remote probes. Older
      // gateways can already report a full or cold status in the first reply.
      if (this.closed || status.gateway !== 'online' || status.upstream !== 'unknown' ||
        reply.service !== 'dsh-remote' || reply.upstreamCheckedAt !== undefined || !this.connection.token.trim()) {
        return status;
      }
      try {
        const detail = await this.request<Health>(route, http.RequestMethod.GET, undefined, timeout, true, 65536);
        if (!this.closed && verifiedGateway(detail)) return readGatewayStatus(detail);
      } catch {
        // Credential status is checked separately. Keep the proven reachability.
      }
      return status;
    } catch (error) {
      if (error instanceof GatewayError && error.status === 426) return failedGateway('relay-required');
      if (error instanceof GatewayError && (error.code === 'INVALID_JSON' || [404, 405].includes(error.status))) {
        return failedGateway('unexpected');
      }
      return failedGateway('offline');
    }
  }

  async connectionCredential(): Promise<CredentialStatus> {
    try {
      const access = await this.request<HostStateAccess>('/api/host-state-access', http.RequestMethod.GET, undefined, 5000,
        true, 4096);
      return access?.writable === true ? 'accepted' : access?.writable === false ? 'host-read-only' : 'unknown';
    } catch (error) {
      // Basic relay can forbid this probe independently of session authentication.
      if (error instanceof GatewayError && error.status === 403) return 'restricted';
      return error instanceof GatewayError && error.status === 401 ? 'rejected' : 'unknown';
    }
  }

  async usageSummary(days: number): Promise<UsageSummary> {
    if (!Number.isSafeInteger(days) || days < 1 || days > 90) throw new GatewayError('用量查询范围无效。', true);
    const wire = await this.request<WireUsageSummary>('/stats/summary?days=' + days, http.RequestMethod.GET,
      undefined, 15000, true, 2 * 1024 * 1024);
    const summary = readUsageSummary(wire, days);
    if (!summary) throw new GatewayError('网关返回的用量汇总格式有误。');
    return summary;
  }

  async usageDetail(date: string): Promise<UsageDetail> {
    if (!usageDate(date)) throw new GatewayError('用量查询日期无效。', true);
    const wire = await this.request<WireUsageDetail>('/stats/detail?date=' + encodeURIComponent(date), http.RequestMethod.GET,
      undefined, 10000, true, 1024 * 1024);
    const detail = readUsageDetail(wire, date);
    if (!detail) throw new GatewayError('网关返回的用量明细与所选日期不符，或格式有误。');
    return detail;
  }

  async peakReminderSchedule(): Promise<PeakSchedule> {
    const wire = await this.request<PeakSchedule>('/remote/api/insights/peak-reminders', http.RequestMethod.GET,
      undefined, 23000, true, 128 * 1024);
    const schedule = readPeakSchedule(wire, Date.now());
    if (!schedule) throw new GatewayError('主机返回了无效或过期的峰谷时间表。');
    return schedule;
  }

  // Read-only dsh-context detail. The Web panel sends the same JSON body to this exact
  // Connection Fetch route; the gateway forwards it without an RPC envelope.
  async insightsContext(sessionId: string): Promise<ContextDetailWire> {
    const body: ContextDetailRequest = { sessionId: sessionId };
    return this.request<ContextDetailWire>('/api/dsh-context/detail', http.RequestMethod.POST, body, 25000,
      true, 512 * 1024);
  }

  // Read-only dsh-cost-meter bridge. Omit sessionId for the host overview.
  async insightsCost(sessionId: string = ''): Promise<CostInsightsWire> {
    const route = sessionId === '' ? '/remote/api/insights/cost' :
      '/remote/api/insights/cost?sessionId=' + encodeURIComponent(sessionId);
    return this.request<CostInsightsWire>(route, http.RequestMethod.GET, undefined, 25000, true, 512 * 1024);
  }

  async pluginState(): Promise<PluginState> {
    const state = await this.request<PluginState>('/remote/api/plugins/state', http.RequestMethod.GET, undefined,
      15000, true, 2 * 1024 * 1024);
    if (state?.ok !== true || !Array.isArray(state.items) || !Array.isArray(state.operations)) {
      throw new GatewayError('主机未返回可读取的插件清单。');
    }
    state.items = state.items.filter(item => typeof item?.name === 'string' && !!item.name && item.name.length <= 300);
    state.operations = state.operations.filter(job => typeof job?.id === 'string' && !!job.id && typeof job.name === 'string');
    return state;
  }

  async pluginIndexes(): Promise<PluginIndexes> {
    const reply = await this.request<PluginIndexes>('/remote/api/plugins/market/indexes', http.RequestMethod.GET,
      undefined, 23000, true, 256 * 1024);
    if (reply?.ok !== true || !Array.isArray(reply.indexes)) throw new GatewayError('主机未返回可读取的市场索引。');
    reply.indexes = reply.indexes.filter(row => typeof row?.url === 'string' && /^https?:\/\//i.test(row.url) &&
      row.url.length <= 2048 && !row.code);
    return reply;
  }

  async pluginMarket(index: string, query: string, offset: number, fetchedAt?: number): Promise<PluginMarketPage> {
    let route = '/remote/api/plugins/market?index=' + encodeURIComponent(index) + '&q=' + encodeURIComponent(query.trim()) +
      '&offset=' + offset;
    if (fetchedAt !== undefined) route += '&fetchedAt=' + fetchedAt;
    const reply = await this.request<PluginMarketPage>(route, http.RequestMethod.GET, undefined, 23000, true, 512 * 1024);
    if (reply?.ok !== true || !Array.isArray(reply.items)) throw new GatewayError('主机未返回可读取的市场内容。');
    reply.items = reply.items.filter(row => pluginName(row?.name));
    return reply;
  }

  async pluginDetails(name: string, version: string): Promise<PluginDetails> {
    if (!pluginName(name) || (version !== 'latest' && !pluginVersion(version))) {
      throw new GatewayError('请填写合法的包名和版本。', true);
    }
    const route = '/remote/api/plugins/details?name=' + encodeURIComponent(name) + '&version=' + encodeURIComponent(version);
    const reply = await this.request<PluginDetailsReply>(route, http.RequestMethod.GET, undefined, 23000, true, 128 * 1024);
    if (reply?.ok !== true || !reply.item || reply.item.name !== name || !pluginVersion(reply.item.version) ||
      (version !== 'latest' && reply.item.version !== version)) throw new GatewayError('主机返回的包名或版本不匹配。');
    return reply.item;
  }

  async pluginReadme(name: string): Promise<PluginReadme> {
    if (!pluginName(name)) throw new GatewayError('插件包名无效。', true);
    const route = '/remote/api/plugins/readme?name=' + encodeURIComponent(name);
    const reply = await this.request<PluginReadme>(route, http.RequestMethod.GET, undefined, 23000, true, 512 * 1024);
    if (reply?.ok !== true) throw new GatewayError('主机未返回可读取的说明。');
    return reply;
  }

  async preflightPlugin(intent: PluginIntent): Promise<PluginPlan> {
    const reply = await this.request<PluginPlanReply>('/remote/api/plugins/preflight', http.RequestMethod.POST, intent,
      130000, true, 1024 * 1024);
    const plan = reply?.plan;
    if (reply?.ok !== true || !plan || !validPluginPlan(plan, intent, Date.now())) {
      throw new GatewayError('主机未返回有效的预检计划。');
    }
    return plan;
  }

  async submitPlugin(ticket: PluginTicket): Promise<PluginJob> {
    const reply = await this.request<PluginJobReply>('/remote/api/plugins/operations', http.RequestMethod.POST, ticket.intent,
      30000, true, 128 * 1024);
    if (reply?.ok !== true || !reply.operation || !matchingPluginJob(reply.operation, ticket)) {
      throw new GatewayError('暂未收到匹配的插件任务回执。');
    }
    return reply.operation;
  }

  async recoverPluginLock(review: PluginLockReview): Promise<void> {
    const body: PluginLockRequest = { id: review.id, revision: review.revision, confirmNoRunningProcess: true };
    const reply = await this.request<PluginLockReply>('/remote/api/plugins/recover', http.RequestMethod.POST,
      body, 15000, true, 64 * 1024);
    if (reply?.ok !== true) throw new GatewayError('主机未确认解除旧任务锁。');
  }

  private unwrap<T>(response?: RpcResponse): T {
    if (!response?.result) {
      throw new GatewayError('网关响应缺少操作结果。');
    }
    if (response.result.ok !== true) {
      const failure = response.result.error;
      throw new GatewayError('主机拒绝了本次操作。', true, 0,
        typeof failure?.code === 'string' ? failure.code : undefined,
        typeof failure?.message === 'string' ? failure.message.slice(0, 1000) : undefined);
    }
    return response.result.value as T;
  }

  private async rpc<T>(method: string, payload: Object, timeout?: number, maxBytes?: number): Promise<T> {
    const body: Envelope = { type: 'client-request', rpcId: util.generateRandomUUID(), method: method, payload: payload };
    return this.unwrap<T>(await this.request<RpcResponse>('/api/' + method, http.RequestMethod.POST, body, timeout, true, maxBytes));
  }

  async sessions(): Promise<Session[]> {
    const list = await this.rpc<SessionList>('session.list', new Object());
    if (!Array.isArray(list?.items)) {
      throw new GatewayError('网关返回了无法读取的会话列表。');
    }
    return list.items.filter((session: Session) => typeof session?.sessionId === 'string' && session.sessionId.length > 0);
  }

  async handoff(clientId: string): Promise<HandoffPointer | undefined> {
    const reply = await this.request<HandoffReply>('/handoff', http.RequestMethod.GET, undefined, 5000, true, 4096);
    return reply?.ok === true ? readHandoff(reply.handoff, clientId, Date.now()) : undefined;
  }

  async publishHandoff(pointer: HandoffPointer): Promise<void> {
    await this.request<HandoffReply>('/handoff', http.RequestMethod.PUT, pointer, 5000, true, 4096);
  }

  async toolCatalog(view: ToolView, workspaceId: string, archived: boolean): Promise<ToolReply> {
    if (view === 'skills') return this.request<ToolReply>('/remote/api/skills/list', http.RequestMethod.GET, undefined,
      25000, true, 4 * 1024 * 1024);
    if (!toolId(workspaceId) || (view !== 'teams' && view !== 'tasks')) throw new Error('SCOPE');
    const scope = encodeURIComponent(workspaceId);
    const route = view === 'teams' ? '/remote/api/teams?workspaceId=' + scope + '&archived=' + (archived ? '1' : '0') :
      '/remote/api/task-board?workspaceId=' + scope;
    return this.request<ToolReply>(route, http.RequestMethod.GET, undefined, 25000, true, 2 * 1024 * 1024);
  }

  async toolSkill(id: string): Promise<ToolReply> {
    if (!/^[0-9a-f]{64}$/.test(id)) throw new Error('CHANGED');
    return this.request<ToolReply>('/remote/api/skills/read?id=' + id, http.RequestMethod.GET, undefined, 25000, true, 768000);
  }

  async extensionIndex(): Promise<ExtensionIndex> {
    return this.request<ExtensionIndex>('/remote/api/extensions/list', http.RequestMethod.GET, undefined, 15000, true, 1048576);
  }

  async extensionPage(info: ExtensionInfo, pageId: string = ''): Promise<ExtensionReply> {
    if (info.reason) throw new Error('UNAVAILABLE');
    const input: ExtensionRender = { extensionId: info.id, entry: 'plugins', protocolVersion: 1, capabilities: TOOL_CAPS.slice() };
    if (pageId) input.pageId = pageId;
    return this.request<ExtensionReply>('/remote/api/extensions/render', http.RequestMethod.POST, input, 15000, true, 2097152);
  }

  async extensionRead(info: ExtensionInfo, view: RenderedExtension, method: string, id: string): Promise<ExtensionReply> {
    if (info.reason || info.id !== view.id || !info.reads.includes(method) ||
      !view.lines.some(line => line.read === method)) throw new Error('UNAVAILABLE');
    const input: ExtensionRead = { extensionId: view.id, pageId: view.pageId, expectedRevision: view.revision,
      method: method, requestId: id, params: {} };
    return this.request<ExtensionReply>('/remote/api/extensions/action', http.RequestMethod.POST, input, 12000, true, 256000);
  }

  async extensionAction(info: ExtensionInfo, view: RenderedExtension, index: number,
    id: string, confirmed: boolean): Promise<ExtensionReply> {
    const line = view.lines[index];
    const command = line?.command;
    if (info.reason || info.id !== view.id || !command || line.disabled || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(id) ||
      !(command.kind === 'read' || (command.kind === 'write' && confirmed)) ||
      !info.methods.some(method => method.id === command.method && method.effect === command.kind)) throw new Error('UNAVAILABLE');
    const input: ExtensionRead = { extensionId: view.id, pageId: view.pageId, expectedRevision: view.revision,
      method: command.method, requestId: id, params: command.params };
    return this.request<ExtensionReply>('/remote/api/extensions/action', http.RequestMethod.POST, input, 15000, true, 256000);
  }

  async extensionStatus(view: RenderedExtension, id: string): Promise<ExtensionStatus> {
    return this.request<ExtensionStatus>('/remote/api/extensions/status?extensionId=' + encodeURIComponent(view.id) +
      '&pageId=' + encodeURIComponent(view.pageId) + '&requestId=' + encodeURIComponent(id),
      http.RequestMethod.GET, undefined, 10000, true, 256000);
  }

  async extensionEvents(view: RenderedExtension): Promise<ExtensionEvents> {
    return this.request<ExtensionEvents>('/remote/api/extensions/events?extensionId=' + encodeURIComponent(view.id) +
      '&pageId=' + encodeURIComponent(view.pageId) + '&sinceRevision=' + view.revision + '&wait=12000',
      http.RequestMethod.GET, undefined, 18000, true, 2097152);
  }

  async extensionImage(view: RenderedExtension, index: number): Promise<ExtensionImage> {
    const id = view.lines[index]?.resource;
    if (!id || id.includes('..') || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id)) throw new Error('SCOPE');
    const route = '/remote/api/extensions/resource?extensionId=' + encodeURIComponent(view.id) +
      '&pageId=' + encodeURIComponent(view.pageId) + '&resourceId=' + encodeURIComponent(id);
    const response = await this.exchange(route, { method: http.RequestMethod.GET, readTimeout: 12000,
      expectDataType: http.HttpDataType.ARRAY_BUFFER, maxLimit: 262144 });
    const mime = responseHeader(response.header, 'content-type').split(';')[0].trim().toLowerCase();
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mime) ||
      !(response.result instanceof ArrayBuffer) || !response.result.byteLength || response.result.byteLength > 262144) {
      throw new Error('RESPONSE');
    }
    return { data: new Uint8Array(response.result), mime: mime };
  }

  async extensionClose(view: RenderedExtension): Promise<void> {
    const input: ExtensionPageKey = { extensionId: view.id, pageId: view.pageId };
    await this.request<Object>('/remote/api/extensions/close', http.RequestMethod.POST, input, 3000, true, 64000);
  }

  async cuaFrame(sessionId: string, live: boolean): Promise<CuaImage> {
    if (!toolId(sessionId, 256) || (live && (this.relay || !privateAddress(this.connection.address)))) throw new Error('SCOPE');
    const session = encodeURIComponent(sessionId);
    if (live) return this.request<CuaImage>('/remote/api/cua-preview?sessionId=' + session + '&live=1',
      http.RequestMethod.GET, undefined, 4000, true, 512000);
    return this.request<CuaImage>('/remote/api/cua-snapshot?sessionId=' + session, http.RequestMethod.POST,
      undefined, 10000, true, 17 * 1024 * 1024);
  }

  async doctorTargets(): Promise<DoctorReply> {
    return this.request<DoctorReply>('/remote/api/doctor/target', http.RequestMethod.GET, undefined, 15000, true, 524288);
  }

  async doctorSession(scope: ToolScope, onReceipt: (id: string) => void): Promise<Session> {
    const input: DoctorCreate = scope.workspaceId ? { workspaceId: scope.workspaceId } : { cwd: scope.path };
    const result = await this.write<Session>('session.create', input, onReceipt);
    if (!toolId(result?.sessionId)) throw new Error('RESPONSE');
    return result;
  }

  async doctorSend(sessionId: string, prompt: string, onReceipt: (id: string) => void): Promise<void> {
    if (!toolId(sessionId) || !prompt || prompt.length > 18000) throw new Error('RESPONSE');
    const input: Prompt = { sessionId: sessionId, mode: 'queue', content: [{ type: 'text', text: prompt }] };
    const reply = await this.write<RespondReceipt>('session.prompt', input, onReceipt);
    if (reply?.accepted === false) throw new Error('DECLINED');
  }

  async serviceStatus(operationId: string = ''): Promise<ServiceReply> {
    if (operationId && !toolId(operationId, 128)) throw new Error('RESPONSE');
    return this.request<ServiceReply>('/admin/api/dsh' + (operationId ? '?operation=' + encodeURIComponent(operationId) : ''),
      http.RequestMethod.GET, undefined, 8000, true, 256000);
  }

  async serviceAction(status: ServiceReply, action: string, id: string): Promise<ServiceReply> {
    if (!serviceAllowed(status, action) || !toolId(id, 128)) throw new Error('UNAVAILABLE');
    const input: ServiceAction = { action: action, requestId: id };
    return this.request<ServiceReply>('/admin/api/dsh', http.RequestMethod.POST, input, 8000, true, 256000);
  }

  async workspaces(): Promise<Workspace[]> {
    const registry = await this.workspaceRegistry();
    if (!registry.items) {
      throw new GatewayError('网关返回了无法读取的工作区列表。');
    }
    return registry.items;
  }

  async mutateWorkspace(change: WorkspaceChange, onReceipt: (id: string) => void): Promise<string | undefined> {
    const workspaceId = change.workspaceId ?? '';
    switch (change.action) {
      case 'create': {
        const request: WorkspacePathRequest = { path: change.value ?? '' };
        const result = await this.write<WorkspaceCreation>('workspace.create', request, onReceipt);
        return this.createdWorkspaceId(result);
      }
      case 'rename': {
        const request: WorkspaceTitleRequest = { workspaceId: workspaceId, title: change.value ?? '' };
        await this.rpc<Object>('workspace.rename', request);
        break;
      }
      case 'remove': {
        const request: WorkspaceIdentity = { workspaceId: workspaceId };
        await this.rpc<Object>('workspace.delete', request);
        break;
      }
      case 'workspace-order': {
        const request: WorkspaceOrderRequest = { workspaceId: workspaceId };
        if (change.before !== undefined) request.beforeWorkspaceId = change.before;
        await this.rpc<Object>('workspace.insertBefore', request);
        break;
      }
      case 'session-order': {
        const request: WorkspaceSessionOrderRequest = { workspaceId: workspaceId, sessionId: change.sessionId ?? '' };
        if (change.before !== undefined) request.beforeSessionId = change.before;
        await this.rpc<Object>('workspace.insertSessionBefore', request);
        break;
      }
    }
    return undefined;
  }

  private createdWorkspaceId(result?: WorkspaceCreation): string | undefined {
    const id = result?.workspace?.workspaceId;
    return typeof id === 'string' && id.length > 0 ? id : undefined;
  }

  async workspaceCreationResult(id: string): Promise<WorkspaceCreationCheck> {
    const route = '/api/operations?id=' + encodeURIComponent(id);
    const receipt = await this.request<Receipt>(route, http.RequestMethod.GET, undefined, 5000);
    if (receipt?.id !== id || receipt.method !== 'workspace.create') return {};
    if (receipt.phase === 'complete' && receipt.result?.result?.ok === true) {
      return { workspaceId: this.createdWorkspaceId(this.unwrap<WorkspaceCreation>(receipt.result)) };
    }
    if (receipt.phase === 'rejected' && receipt.result?.result?.ok === false) {
      try {
        this.unwrap<WorkspaceCreation>(receipt.result);
      } catch (error) {
        return { rejected: error instanceof GatewayError ? error.message : '主机拒绝登记工作区。' };
      }
    }
    return {};
  }

  /**
   * 用发起时生成的操作编号只读查询结果（GET `/api/operations?id=`）。
   * 404 + `operation-not-found` 由纯逻辑映射为「结果不明」，绝不据此重建或重发操作；
   * 网络失败由调用方决定是否保留原状态。
   */
  async operationResult(id: string, method: string): Promise<OperationOutcome> {
    if (!this.receipts) throw new GatewayError('当前网关不支持查询操作回执。', true, 0, 'operations/unsupported');
    if (!validOperationId(id) || !validOperationMethod(method)) throw new GatewayError('操作编号或方法无效。', true);
    const response = await this.exchange('/api/operations?id=' + encodeURIComponent(id),
      { method: http.RequestMethod.GET, expectDataType: http.HttpDataType.STRING, readTimeout: 5000, maxLimit: 65536 },
      true, undefined, true);
    const status = response.responseCode;
    if (status === 401 || status === 403) {
      throw new GatewayError('网关拒绝了回执查询，请核对令牌或设备权限。', true, status);
    }
    return operationOutcome(id, method, status, typeof response.result === 'string' ? response.result : '');
  }

  async workspaceRegistry(): Promise<WorkspaceRegistry> {    const value = await this.rpc<WorkspaceList>('workspace.list', new Object());
    const items = Array.isArray(value?.items) ? value.items.filter(item =>
      typeof item?.workspaceId === 'string' && !!item.workspaceId).map((item: Workspace): Workspace => {
      return { workspaceId: item.workspaceId, title: typeof item.title === 'string' ? item.title : undefined,
        path: typeof item.path === 'string' ? item.path : undefined, sessionIds: sessionIds(item.sessionIds) };
    }) : undefined;
    const archived = Array.isArray(value?.archivedSessionIds) ?
      value.archivedSessionIds.filter(id => typeof id === 'string' && !!id) : undefined;
    return { items: items, archivedIds: archived, pinnedIds: sessionIds(value?.pinnedSessionIds) };
  }

  async presets(): Promise<AgentPreset[]> {
    const value = await this.rpc<PresetList>('agentPresets.list', new Object());
    if (!Array.isArray(value?.presets)) return [];
    const seen = new Set<string>();
    return value.presets.filter((item: AgentPreset): boolean => {
      if (typeof item?.id !== 'string' || !item.id || item.id.length > 200 || seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
  }

  async create(workspaceId: string, presetId: string, onReceipt: (id: string) => void | Promise<void>): Promise<Session> {
    const request: CreateRequest = { workspaceId: workspaceId };
    if (presetId) request.agentPreset = presetId;
    const created = await this.write<Session>('session.create', request, onReceipt);
    if (typeof created?.sessionId !== 'string' || !created.sessionId) {
      throw new GatewayError('主机响应未能确认新会话。');
    }
    return created;
  }

  async respond(rpcId: string, value: PendingResponse): Promise<boolean> {
    const body: ClientResponse = { type: 'client-response', rpcId: rpcId, result: { ok: true, value: value } };
    const reply = await this.request<RespondReceipt>('/api/respond', http.RequestMethod.POST, body);
    if (typeof reply?.accepted !== 'boolean') {
      throw new GatewayError('网关未能确认处理结果。');
    }
    return reply.accepted;
  }

  /**
   * Official cot-translation plugin: `cotTranslation.limits` is an optional
   * bundle. A Host without it rejects this call, which the UI treats as
   * "translation unavailable" and keeps rendering only the original reasoning.
   */
  async reasoningTranslationLimits(): Promise<ReasoningTranslationSnapshot> {
    return this.rpc<ReasoningTranslationSnapshot>('cotTranslation.limits', new Object(), 20000);
  }

  /** Official `cotTranslation.translate`; never talks to a translation provider directly. */
  async translateReasoning(request: ReasoningTranslateRequest): Promise<string> {
    if (typeof request?.text !== 'string' || !request.text || typeof request.targetLanguage !== 'string' ||
      !request.targetLanguage || typeof request.sessionId !== 'string' || !request.sessionId) {
      throw new GatewayError('思考翻译请求无效。', true, 0, 'cotTranslation/invalid-request');
    }
    const value = await this.rpc<string>('cotTranslation.translate', request, 120000);
    if (typeof value !== 'string' || !value) throw new GatewayError('主机返回了无法读取的译文。');
    return value;
  }

  async history(session: Session, beforeSeq?: number): Promise<HistoryPage> {
    const query: HistoryQuery = { sessionId: session.sessionId, maxMessages: this.policy.historyPageSize,
      beforeSeq: beforeSeq };
    if (session.origin === 'subagent' && session.parentSessionId) {
      query.parentSessionId = session.parentSessionId;
      query.subagentMode = session.subagentMode || 'unknown';
    }
    const page = await this.rpc<HistoryPage>('session.history', query, this.policy.historyReadTimeout);
    if (!Array.isArray(page?.events)) {
      throw new GatewayError('网关返回了无法读取的会话历史。');
    }
    return page;
  }

  async turnChanges(sessionId: string, change: TurnChange): Promise<ChangeSummary> {
    const route = changesRoute(sessionId, change.seq);
    if (!route) throw new GatewayError('回合改动引用无效。', true);
    const summary = readChangeSummary(await this.request<WireChangeSummary>(route, http.RequestMethod.GET,
      undefined, 12000, true, 1024 * 1024), change.turn);
    if (!summary) throw new GatewayError('主机返回的摘要与此回合不匹配，或格式有误。', true);
    return summary;
  }

  async turnDiff(sessionId: string, change: TurnChange, file: ChangeFile): Promise<ChangeDiff> {
    const route = changesRoute(sessionId, change.seq, file.index);
    if (!route) throw new GatewayError('文件改动引用无效。', true);
    const diff = readChangeDiff(await this.request<WireChangeDiff>(route, http.RequestMethod.GET,
      undefined, 15000, true, 8 * 1024 * 1024), file.path);
    if (!diff) throw new GatewayError('主机返回的对比与此文件不匹配，或格式有误。', true);
    return diff;
  }

  async subagents(parentId: string, ancestors: string[]): Promise<SubagentCatalog> {
    const query: SubagentQuery = { parentSessionId: parentId };
    const reply = readSubagentCatalog(await this.rpc<WireSubagentCatalog>('subagent.list', query, 15000, 1024 * 1024), ancestors);
    if (!reply) throw new GatewayError('主机未返回可读取的子任务目录。');
    return reply;
  }

  async interruptSubagent(parentId: string, childId: string): Promise<void> {
    const query: SubagentInterrupt = { parentSessionId: parentId, childSessionId: childId, mode: 'continuable' };
    await this.rpc<Object>('subagent.interrupt', query);
  }

  private forkId(result: Session, sourceId: string): string {
    const id = result?.sessionId;
    if (!id || id === sourceId || !validBranchTarget(id, 0)) throw new GatewayError('主机未返回可核对的分支会话。');
    return id;
  }

  async fork(sourceId: string, atSeq: number, onReceipt: (id: string) => Promise<void>): Promise<string> {
    if (!this.receipts || !validBranchTarget(sourceId, atSeq)) throw new GatewayError('当前会话无法从此回合创建分支。', true);
    const query: ForkQuery = { sessionId: sourceId, atSeq: atSeq };
    return this.forkId(await this.write<Session>('session.fork', query, onReceipt), sourceId);
  }

  async forkResult(id: string, sourceId: string): Promise<ForkLookup> {
    if (!validForkReceiptId(id)) throw new GatewayError('分支操作编号无效。');
    const receipt = await this.request<Receipt>('/api/operations?id=' + id, http.RequestMethod.GET, undefined, 5000);
    if (receipt?.id !== id || receipt.method !== 'session.fork') return { phase: 'pending' };
    if (receipt?.phase === 'complete' && receipt.result?.result?.ok === true) {
      return { phase: 'complete', sessionId: this.forkId(this.unwrap<Session>(receipt.result), sourceId) };
    }
    return { phase: receipt?.phase === 'rejected' && receipt.result?.result?.ok === false ? 'rejected' : 'pending' };
  }

  async continueTurn(sessionId: string, ending: number, onReceipt: (id: string) => Promise<void>): Promise<void> {
    if (!this.supportsContinuation || !validBranchTarget(sessionId, ending)) {
      throw new GatewayError('当前主机无法继续此回合。', true);
    }
    const query: ContinuationQuery = { sessionId: sessionId, ending: ending };
    const result = await this.write<RespondReceipt>('session.continue', query, onReceipt);
    if (result?.accepted !== true) throw new GatewayError('主机尚未确认继续生成。');
  }

  async continuationResult(id: string): Promise<ContinuationOutcome> {
    if (!validForkReceiptId(id)) throw new GatewayError('继续生成的操作编号无效。');
    const receipt = await this.request<Receipt>('/api/operations?id=' + id, http.RequestMethod.GET, undefined, 5000);
    if (receipt?.id !== id || receipt.method !== 'session.continue') return 'pending';
    if (receipt.phase === 'complete' && receipt.result?.result?.ok === true &&
      this.unwrap<RespondReceipt>(receipt.result)?.accepted === true) return 'accepted';
    return receipt.phase === 'rejected' && receipt.result?.result?.ok === false ? 'rejected' : 'pending';
  }

  async searchSessions(query: string): Promise<SearchReply> {
    const validation = searchQueryError(query);
    if (validation) throw new GatewayError(validation, true);
    const request: SessionSearchQuery = { query: query.trim() };
    const result = readSearchReply(await this.rpc<SearchReply>('session.search', request, 12000, 512 * 1024));
    if (!result) throw new GatewayError('主机返回了无法读取的搜索结果。');
    return result;
  }

  async composerFiles(sessionId: string, query: string): Promise<ComposerReference[]> {
    const input: ComposerReferenceQuery = { sessionId: sessionId, query: query };
    const rows = await this.rpc<WireFileReference[]>('fileReferences.list', input, 6000, 512 * 1024);
    if (!Array.isArray(rows)) throw new GatewayError('主机未返回文件引用。');
    return fileReferenceRows(rows);
  }

  async composerSessions(sessionId: string, query: string): Promise<ComposerReference[]> {
    const input: ComposerReferenceQuery = { sessionId: sessionId, query: query };
    const rows = await this.rpc<WireSessionReference[]>('sessionReferenceResolver.candidates', input, 6000, 512 * 1024);
    if (!Array.isArray(rows)) throw new GatewayError('主机未返回会话引用。');
    const encoder = new util.TextEncoder();
    const base64 = new util.Base64Helper();
    return sessionReferenceRows(rows, id => base64.encodeToStringSync(encoder.encodeInto(JSON.stringify(id)))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''));
  }

  /**
   * Incremental event poll. `pending = true` adds the gateway's narrow replay of
   * still-pending approval/question requests (`pending=1`); older gateways ignore
   * the unknown query parameter, so the response shape stays backward compatible.
   */
  poll(kind: EventChannel, since: number, epoch: string, wait: number, pending: boolean = false): Promise<PollPage> {
    const route = '/api/events.poll?kind=' + kind + '&wait=' + wait + '&since=' + since + '&epoch=' +
      encodeURIComponent(epoch) + (pending ? '&pending=1' : '');
    return this.request<PollPage>(route, http.RequestMethod.GET, undefined,
      Math.max(5000, Math.max(0, wait) + this.policy.pollReadSlack));
  }

  /**
   * SSE 断点续传（`/api/events.stream`）。同一份 poll payload 作为 `event: batch` 帧下发，
   * 因此与长轮询共用 `since/epoch` 游标；服务端 15–25s 的 `:hb` 注释行只是传输层心跳。
   * 返回取消函数；`closed(failed)` 在服务端结束、出错或取消后恰好触发一次。
   * 仅直连可用，加密中转走原有 WS/长轮询（见 `supportsEventStream`）。
   */
  startEventStream(kind: EventChannel, since: number, epoch: string, pending: boolean,
    sink: EventStreamSink): () => void {
    if (!this.supportsEventStream) {
      sink.closed(true);
      return (): void => {};
    }
    let done = false;
    const request = http.createHttp();
    const decoder = new SseDecoder();
    const finish = (failed: boolean): void => {
      if (done) return;
      done = true;
      this.streamCancels.delete(cancel);
      request.off('headersReceive');
      request.off('dataReceive');
      request.off('dataEnd');
      request.destroy();
      sink.closed(failed);
    };
    const cancel = (): void => finish(false);
    this.streamCancels.add(cancel);
    request.on('headersReceive', (values): void => {
      if (done) return;
      const type = responseHeader(values, 'content-type').toLowerCase();
      if (type.indexOf('text/event-stream') < 0) {
        finish(true);
        return;
      }
      sink.open();
    });
    request.on('dataReceive', (bytes): void => {
      if (done) return;
      try {
        // stream: true 让跨包的多字节 UTF-8 字符留到下一包再解码。
        const text = util.TextDecoder.create('utf-8').decodeToString(new Uint8Array(bytes), { stream: true });
        for (const frame of decoder.push(text)) {
          if (done) return;
          if (frame.event === 'error') {
            finish(true);
            return;
          }
          if (frame.event !== 'batch' || !frame.data) continue;
          sink.batch(frame.data);
        }
      } catch {
        finish(true);
      }
    });
    request.on('dataEnd', () => finish(true));
    const headers: Headers = { 'Content-Type': 'application/json', 'X-Dsh-Remote-Client': 'app',
      Accept: 'text/event-stream', 'Accept-Encoding': 'identity', Authorization: 'Bearer ' + this.connection.token };
    const query = '/api/events.stream?kind=' + kind + '&since=' + Math.max(0, Math.floor(since)) + '&epoch=' +
      encodeURIComponent(epoch) + (pending ? '&pending=1' : '');
    const verified = this.connection.computerId ? this.verifyAddress() : Promise.resolve();
    void verified.then(() => {
      if (done || this.closed) return;
      return request.requestInStream(this.connection.address + query, { method: http.RequestMethod.GET,
        header: headers, usingProxy: !this.connection.computerId, connectTimeout: this.policy.connectTimeout,
        readTimeout: this.policy.streamReadTimeout, maxRedirects: 0, usingCache: false, maxLimit: 8 * 1024 * 1024 });
    }).then((): void => {
      // 流结束（含服务端主动关闭/代理断开）都按失败上报；调用方按游标重连。
      finish(true);
    }).catch(() => finish(true));
    return cancel;
  }

  async eventSocket(kind: EventChannel, ready: boolean, resume?: HostEventPosition): Promise<EventSocketTarget> {
    const headers: SocketHeaders = { 'X-Dsh-Remote-Client': 'app' };
    let route = '/api/events.' + kind + '?client=app';
    if (ready) route += '&replayReady=1';
    if (kind === 'host' && ready && resume) {
      route += '&taskEpoch=' + encodeURIComponent(resume.epoch) + '&taskSince=' + resume.seq;
    }
    try {
      const result = await this.request<SocketTicket>('/api/ws-ticket', http.RequestMethod.POST, undefined,
        this.policy.handshakeTimeout);
      if (typeof result?.ticket !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(result.ticket)) {
        throw new GatewayError('无法读取实时连接凭证。');
      }
      route += '&ticket=' + encodeURIComponent(result.ticket);
    } catch (error) {
      if (!(error instanceof GatewayError && [404, 405, 501].includes(error.status))) {
        throw new GatewayError('无法获取实时连接凭证。');
      }
      headers.Authorization = 'Bearer ' + this.connection.token;
    }
    const address = this.relay ? undefined : this.connection.address.replace(/^http/i, 'ws') + route;
    return { route: route, address: address, headers: headers };
  }

  relayEventSocket(target: EventSocketTarget): RelayWebSocket {
    if (!this.relay || target.address !== undefined) throw new GatewayError('缺少实时连接的中转配对。');
    return new RelayWebSocket(this.relay, target.route, target.headers);
  }

  async send(sessionId: string, text: string, pictures: DraftImage[], onReceipt: (id: string) => void | Promise<void>,
    mode: PromptMode = 'queue', fileReceipts: string[] = []): Promise<void> {
    const content = pictures.map((item): ContentBlock =>
      ({ type: 'image', data: item.data, mediaType: item.mediaType, name: item.name }));
    fileReceipts.forEach(receiptId => content.push({ type: 'file', receiptId: receiptId }));
    if (text) content.push({ type: 'text', text: text });
    const prompt: Prompt = { sessionId: sessionId, mode: mode, content: content };
    const reply = await this.write<RespondReceipt>('session.prompt', prompt, onReceipt);
    if (mode === 'steer' && reply?.accepted !== true) throw new GatewayError('主机尚未确认插队发送。');
  }

  async attachment(session: Session, reference: ImageReference): Promise<AttachmentResult> {
    const expected = imageReference(reference);
    if (!expected) throw new GatewayError('图片引用无效。', true);
    const query: AttachmentQuery = { sessionId: session.sessionId, attachment: expected };
    if (session.origin === 'subagent' && session.parentSessionId) {
      query.parentSessionId = session.parentSessionId;
      query.subagentMode = session.subagentMode || 'unknown';
    }
    const result = await this.rpc<AttachmentResult>('session.attachment', query, 60000,
      Math.ceil(MAX_VIEW_IMAGE_BYTES / 3) * 4 + 16384);
    const size = imageBytes(result?.data);
    const actual = imageReference(result?.attachment);
    if (!size || (expected.bytes !== undefined && expected.bytes !== size) ||
      (result?.attachment !== undefined && (!actual ||
        actual.attachmentId.replace(/^sha256:/, '') !== expected.attachmentId.replace(/^sha256:/, '') ||
        (actual.bytes !== undefined && actual.bytes !== size) ||
        (actual.mediaType && expected.mediaType && actual.mediaType !== expected.mediaType)))) {
      throw new GatewayError('主机返回的图片与会话记录不符。');
    }
    return { data: result.data, attachment: actual ?? expected };
  }

  async models(sessionId: string): Promise<ModelCatalog> {
    const request: SessionTarget = { sessionId: sessionId };
    const result = await this.rpc<WireModelCatalog>('session.models', request);
    if (!Array.isArray(result?.groups)) throw new GatewayError('主机未返回可用的模型目录。');
    return readModelCatalog(result);
  }

  async selectModel(sessionId: string, selection: ModelSelection,
    onReceipt: (id: string) => void): Promise<ModelSelection | undefined> {
    const request: ModelRequest = { sessionId: sessionId, provider: selection.provider, model: selection.model,
      reasoningEffort: selection.reasoningEffort };
    const result = await this.write<ModelReply>('session.selectModel', request, onReceipt);
    return readModelSelection(result?.selected);
  }

  // 模型提供方配置沿用 DSH 设置/凭据服务（docs/modules/01-contracts.md §5）。
  async modelProviders(): Promise<ModelProviderEntryWire[]> {
    const reply = await this.rpc<ModelProviderDirectoryReply>('llm.providers', new Object());
    if (!Array.isArray(reply?.providers)) throw new GatewayError('当前主机未提供可配置的模型提供方目录。');
    return reply.providers;
  }

  async settingsDescription(): Promise<SettingsDescriptionWire> {
    const reply = await this.rpc<SettingsDescriptionWire>('settings.describe', new Object());
    if (!reply || !Array.isArray(reply.namespaces)) throw new GatewayError('当前主机未提供模型设置接口。');
    return reply;
  }

  async openSettingsDocument(): Promise<boolean> {
    const result = await this.rpc<SettingsDocumentReply>('settings.openDocument', new Object());
    return result?.opened === true;
  }

  async credentialStates(refs: string[]): Promise<Record<string, CredentialStateWire>> {
    if (!refs.length) return {};
    const request: Record<string, Object> = {};
    request['refs'] = refs;
    const reply = await this.rpc<CredentialsDescriptionReply>('credentials.describe', request);
    const credentials = reply?.credentials;
    if (credentials === undefined || credentials === null || typeof credentials !== 'object' || Array.isArray(credentials)) {
      throw new GatewayError('当前主机未提供凭据状态接口。');
    }
    return credentials;
  }

  async mutateSettings(mutation: SettingsMutation): Promise<SettingsNamespaceWire | undefined> {
    return this.rpc<SettingsNamespaceWire>('settings.mutate', mutation);
  }

  async setCredential(ref: string, value: string): Promise<void> {
    const request: CredentialSetRequest = { ref: ref, value: value };
    await this.rpc<Object>('credentials.set', request);
  }

  async unsetCredential(ref: string): Promise<void> {
    const request: CredentialRefRequest = { ref: ref };
    await this.rpc<Object>('credentials.unset', request);
  }

  async discoverModels(request: DiscoverRequest): Promise<DiscoveredModelWire[]> {
    const reply = await this.rpc<DiscoverModelsReply>('llm.discoverModels', request);
    if (!Array.isArray(reply?.models)) throw new GatewayError('当前主机未返回可发现的模型目录。');
    return reply.models;
  }

  async rename(sessionId: string, title: string, onReceipt: (id: string) => void): Promise<string> {
    const request: RenameSessionRequest = { sessionId: sessionId, title: title };
    const result = await this.write<RenameSessionReply>('session.rename', request, onReceipt);
    if (typeof result?.title === 'string' && result.title.trim()) return result.title;
    if (result?.accepted === true) return title;
    const actual = (await this.sessions()).find(session => session.sessionId === sessionId);
    if ((actual?.projections?.values?.title ?? actual?.title ?? actual?.name) === title) return title;
    throw new GatewayError('主机未确认新名称。');
  }

  async stop(sessionId: string, onReceipt: (id: string) => void): Promise<void> {
    const request: SessionTarget = { sessionId: sessionId };
    const result = await this.write<RespondReceipt>('session.cancel', request, onReceipt);
    if (result?.accepted !== true) {
      throw new GatewayError('主机未接受停止请求。', result?.accepted === false);
    }
  }

  async archive(sessionId: string, archive: boolean, onReceipt: (id: string) => void): Promise<string[] | undefined> {
    const request: SessionTarget = { sessionId: sessionId };
    const result = archive ? await this.write<ArchiveReply>('workspace.archiveSession', request, onReceipt) :
      await this.rpc<ArchiveReply>('workspace.unarchiveSession', request);
    if (Array.isArray(result?.archivedSessionIds) && result.archivedSessionIds.includes(sessionId) === archive) {
      return result.archivedSessionIds;
    }
    if (archive && result?.archived === true) return undefined;
    const current = (await this.workspaceRegistry()).archivedIds;
    if (current && current.includes(sessionId) === archive) return current;
    throw new GatewayError('主机未确认归档状态。');
  }

  async setPinned(sessionId: string, pinned: boolean): Promise<string[]> {
    const request: SessionTarget = { sessionId: sessionId };
    const method = pinned ? 'workspace.pinSession' : 'workspace.unpinSession';
    try {
      const reply = await this.rpc<PinReply>(method, request);
      const ids = sessionIds(reply?.pinnedSessionIds);
      if (ids && ids.includes(sessionId) === pinned) return ids;
    } catch (error) {
      if (error instanceof GatewayError && error.rejected) throw error;
    }
    const registry = await this.workspaceRegistry().catch(() => undefined);
    const current = registry?.pinnedIds;
    if (current && current.includes(sessionId) === pinned) return current;
    throw new GatewayError('主机未确认置顶状态。');
  }

  async mutateGoal(sessionId: string, mutation: GoalMutation, onReceipt: (id: string) => void): Promise<GoalRef | undefined> {
    const input: GoalPayload = { sessionId: sessionId, ref: mutation.ref, objective: mutation.objective };
    const method = 'goal.' + mutation.action;
    const result = mutation.action === 'create' ? await this.rpc<GoalReply>(method, input) :
      await this.write<GoalReply>(method, input, onReceipt);
    if (result?.ref) return readGoalRef({ id: result.ref.id, revision: result.ref.revision });
    return readGoalRef({ id: result?.id, revision: result?.revision });
  }

  async queueState(sessionId: string): Promise<QueueView> {
    const query: QueueQuery = { sessionId: sessionId };
    const reply = await this.rpc<QueueView>('session.queueState', query);
    const queue = readQueue(reply?.items, reply?.seq, reply?.running);
    if (!queue || typeof queue.running !== 'boolean') throw new GatewayError('主机未返回可核对的队列。');
    return queue;
  }

  async hostStateWritable(): Promise<boolean | undefined> {
    try {
      const access = await this.request<HostStateAccess>('/api/host-state-access', http.RequestMethod.GET);
      return typeof access?.writable === 'boolean' ? access.writable : undefined;
    } catch (error) {
      return error instanceof GatewayError && error.status === 403 ? false : undefined;
    }
  }

  async schedulePage(offset: number, limit: number): Promise<SchedulePage> {
    const query: SchedulePageQuery = { limit: limit, offset: offset };
    const page = await this.rpc<SchedulePage>('schedule.list', query);
    if (!Array.isArray(page?.items) || !Number.isSafeInteger(page.total) || page.total < 0) {
      throw new GatewayError('主机未提供兼容的自动化列表。', true, 0, 'schedule/unsupported');
    }
    return { items: page.items.filter(item => typeof item?.id === 'string' && !!item.id && typeof item.title === 'string'),
      total: page.total };
  }

  async scheduleTask(id: string): Promise<ScheduleTask> {
    const query: ScheduleIdQuery = { id: id };
    const task = await this.rpc<ScheduleTask>('schedule.view', query);
    if (task?.id !== id || typeof task.title !== 'string') {
      throw new GatewayError('暂时无法核对该任务。');
    }
    return task;
  }

  async scheduleHistory(id: string, before?: string): Promise<ScheduleHistory> {
    const query: ScheduleHistoryQuery = { id: id, limit: 10, before: before };
    const reply = await this.rpc<ScheduleHistory>('schedule.history', query);
    if (reply?.code) throw new GatewayError('主机无法提供该任务的投递记录。', true, 0, reply.code);
    if (reply?.id !== id || !Array.isArray(reply.records)) throw new GatewayError('主机返回了无法读取的投递记录。');
    reply.records = reply.records.filter(item => typeof item?.messageId === 'string' && !!item.messageId);
    if (typeof reply.nextBefore !== 'string' || reply.nextBefore === before) reply.nextBefore = undefined;
    return reply;
  }

  async scheduleDeliveryStatus(sessionId: string, messageId: string): Promise<string> {
    const query: DeliveryStatusQuery = { sessionId: sessionId, messageId: messageId };
    const reply = await this.rpc<DeliveryStatusReply>('session.deliveryStatus', query);
    return typeof reply?.status === 'string' ? reply.status : 'unverified';
  }

  async mutateSchedule(reference: ScheduleReference, settings: SchedulePatch | ScheduleEdit | undefined,
    checkpoint: (id?: string) => Promise<void>): Promise<void> {
    const query: ScheduleIdQuery = { id: reference.taskId ?? '' };
    const payload: Object = settings ?? query;
    if (!this.receipts) await checkpoint();
    const reply = await this.write<ScheduleReply>(reference.method, payload, checkpoint);
    if (reply?.code) throw new GatewayError('主机拒绝了自动化操作。', true, 0, reply.code);
    if (this.scheduleOutcome(reference, reply).phase !== 'confirmed') {
      throw new GatewayError('无法确认主机是否已执行。');
    }
  }

  private scheduleOutcome(reference: ScheduleReference, reply?: ScheduleReply): ScheduleOutcome {
    if (typeof reply?.id !== 'string' || !reply.id ||
      (reference.taskId && reply.id !== reference.taskId) || (reference.deleting && reply.deleted !== true)) {
      return { phase: 'unknown' };
    }
    return { phase: 'confirmed', taskId: reply.id };
  }

  async scheduleReceipt(reference: ScheduleReference): Promise<ScheduleOutcome> {
    if (!reference.receiptId) return { phase: 'unknown' };
    const route = '/api/operations?id=' + encodeURIComponent(reference.receiptId);
    const reply = await this.request<Receipt>(route, http.RequestMethod.GET, undefined, 5000);
    if (reply?.id !== reference.receiptId || reply.method !== reference.method) return { phase: 'unknown' };
    if (reply.phase === 'complete' && reply.result?.result?.ok === true) {
      return this.scheduleOutcome(reference, this.unwrap<ScheduleReply>(reply.result));
    }
    if (reply.phase === 'rejected' && reply.result?.result?.ok === false) {
      return { phase: 'rejected', code: reply.result.result.error?.code };
    }
    return { phase: reply.phase === 'running' ? 'running' : 'unknown' };
  }

  async updateQueue(mutation: QueueMutation, onReceipt: (id: string) => void): Promise<void> {
    const reply = await this.write<RespondReceipt>('session.updateQueue', mutation, onReceipt);
    if (reply?.accepted !== true) throw new GatewayError('主机尚未确认队列操作。');
  }

  private async write<T>(method: string, payload: Object, onReceipt: (id: string) => void | Promise<void>): Promise<T> {
    if (!this.receipts) {
      return this.rpc<T>(method, payload);
    }
    const id = util.generateRandomUUID();
    const route = '/api/operations?id=' + id;
    const body: ReceiptStart = { method: method, payload: payload };
    const track = method !== 'session.prompt' && method !== 'session.create' && validOperationMethod(method);
    const sid = (payload as OperationScope).sessionId;
    if (track && this.onWriteStart) await this.onWriteStart(id, method, typeof sid === 'string' ? sid : '', payload);
    try {
      await onReceipt(id);
      if (this.closed) throw new GatewayError('连接已关闭。', true);
      const value = await this.submitRecorded<T>(route, body, id, method);
      if (track) this.onWriteFinish?.(id, { phase: 'completed' });
      return value;
    } catch (error) {
      if (track) this.onWriteFinish?.(id, { phase: error instanceof GatewayError && error.rejected ? 'failed' : 'unknown' });
      throw error as Error;
    }
  }

  private async submitRecorded<T>(route: string, body: ReceiptStart, id: string, method: string): Promise<T> {
    let receipt: Receipt | undefined;
    try {
      receipt = await this.request<Receipt>(route, http.RequestMethod.POST, body);
    } catch (error) {
      if (error instanceof GatewayError && error.rejected) {
        throw error;
      }
    }
    const deadline = Date.now() + 30000;
    while (!this.closed) {
      if (receipt?.id !== id || receipt.method !== method) receipt = undefined;
      if (method === 'session.continue' && ((receipt?.phase === 'complete' && receipt.result?.result?.ok !== true) ||
        (receipt?.phase === 'rejected' && receipt.result?.result?.ok !== false))) receipt = undefined;
      if (receipt?.phase === 'complete' || receipt?.phase === 'rejected') {
        return this.unwrap<T>(receipt.result);
      }
      if (receipt?.phase === 'unknown' || Date.now() >= deadline) {
        break;
      }
      await new Promise<void>((resolve: () => void) => setTimeout(resolve, 1000));
      try {
        receipt = await this.request<Receipt>(route, http.RequestMethod.GET, undefined, 5000);
      } catch (error) {
        if (error instanceof GatewayError && error.rejected) {
          break;
        }
      }
    }
    throw new GatewayError('操作结果待确认，请先检查主机状态。');
  }
}
