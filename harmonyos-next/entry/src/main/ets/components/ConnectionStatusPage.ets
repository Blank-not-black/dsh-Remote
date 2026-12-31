import { DiagnosticPanel } from './DiagnosticPanel';
import { bundleManager, common } from '@kit.AbilityKit';
import { deviceInfo } from '@kit.BasicServicesKit';
import { notificationManager } from '@kit.NotificationKit';
import type { Connection } from '../services/ConnectionStore';
import { Gateway, GatewayError } from '../services/Gateway';
import { ClientEventStatus, CredentialStatus, GatewayStatus, collectorLabel, connectionSummary,
  credentialLabel, eventStatusLabel, failedGateway, gatewayLabel, upstreamLabel } from '../services/GatewayStatus';
import { copyDeviceText } from '../services/Clipboard';
import type { HistoryCacheStore } from '../services/HistoryCacheStore';
import { scanCacheUsage } from '../services/CacheUsage';
import { PushReadiness, readPushDevice } from '../services/PushReadiness';
import type { DiagnosticCategory, DiagnosticChannel, DiagnosticEntry } from '../services/Diagnostics';
import { buildDiagnosticsReport, buildFingerprint, categorizeError, deviceDiagnostics } from '../services/Diagnostics';
import type { DiagnosticsCacheInput, DiagnosticsEventsInput, DiagnosticsGatewayInput, DiagnosticsHostInput,
  DiagnosticsInput, DiagnosticsNotificationsInput } from '../services/Diagnostics';
import { PALETTE_KEY, palette } from '../services/Appearance';
import { networkModeDescription, networkModeLabel, networkPolicy, networkPolicyHint,
  readNetworkMode } from '../services/NetworkPolicy';
import { UiChip, UiGroup, UiGroupHead, UiIconButton, UiPageHead, UiPill, UiPrimaryButton, UiRow } from './UiKit';

@Component
export struct ConnectionStatusPage {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop connection: Connection = { address: '', token: '' };
  @Prop connected: boolean = false;
  @Prop @Watch('onMuxMode') mux: ClientEventStatus = 'idle';
  @Prop @Watch('onHostMode') host: ClientEventStatus = 'idle';
  @Prop networkMode: string = 'auto';
  onExit: () => void = () => {};
  onConnect: () => void = () => {};
  onService: () => void = () => {};
  onResync: () => Promise<boolean> = async () => false;
  onNetworkModeChange: (mode: string) => void = () => {};
  @State private status?: GatewayStatus = undefined;
  @State private credential: CredentialStatus = 'unknown';
  @State private probing: boolean = false;
  @State private syncing: boolean = false;
  @State private message: string = '';
  @State private preview: string = '';
  @State private diagnosticsMessage: string = '';
  @State private environmentReady: boolean = false;
  private reader?: Gateway;
  private open: boolean = false;
  private reporting: boolean = false;
  private configured: boolean = false;
  private versionCode: number = 0;
  private versionText: string = '';
  private fingerprint: string = '';
  private cacheDir: string = '';
  historyCache?: HistoryCacheStore;
  private cacheBytes: number = 0;
  private cacheEntries: number = 0;
  private cacheAvailable: boolean = false;
  private notificationAllowed: boolean | undefined = undefined;
  private pushReadiness: string = 'unchecked';
  private probeStarted: number = 0;
  private healthElapsed: number = 0;
  private probeState: string = '';
  private probeCategory: DiagnosticCategory = 'unknown';
  private credentialChecked: boolean = false;
  private credentialOk: boolean = false;
  private credentialRejected: boolean = false;
  private probeGeneration: number = 0;

  aboutToAppear(): void {
    this.open = true;
    this.configured = !!this.connection.token;
    this.readInstalledApp();
    void this.probeAndRecord();
    void this.collectEnvironment();
  }

  aboutToDisappear(): void {
    this.open = false;
    this.reader?.close();
    this.reader = undefined;
  }

  private readInstalledApp(): void {
    try {
      const bundle = bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT);
      this.versionCode = bundle.versionCode;
      this.versionText = bundle.versionName;
      this.fingerprint = buildFingerprint([bundle.name, bundle.versionName, String(bundle.versionCode),
        String(deviceInfo.sdkApiVersion)]);
    } catch (_error) {
      this.versionText = '';
      this.fingerprint = '';
    }
  }

  private async collectEnvironment(): Promise<void> {
    try {
      const context = this.getUIContext().getHostContext();
      if (context) {
        const ability = context as common.UIAbilityContext;
        this.cacheDir = ability.cacheDir;
      }
    } catch (_error) {
      this.cacheDir = '';
    }
    await this.collectCache();
    await this.collectNotifications();
    if (this.open) this.environmentReady = true;
  }

  private async collectCache(): Promise<void> {
    if (!this.cacheDir) return;
    const started = Date.now();
    try {
      const snapshot = await scanCacheUsage(this.cacheDir, this.historyCache);
      this.cacheBytes = snapshot.bytes;
      this.cacheEntries = snapshot.entries;
      this.cacheAvailable = true;
      deviceDiagnostics.record({ key: 'cache.scan', phase: 'complete', ok: true, durationMs: Date.now() - started });
    } catch (_error) {
      this.cacheAvailable = false;
      deviceDiagnostics.record({ key: 'cache.scan', phase: 'failed', ok: false,
        durationMs: Date.now() - started, category: 'unknown' });
    }
  }

  private async collectNotifications(): Promise<void> {
    const started = Date.now();
    let allowed = false;
    try {
      allowed = await notificationManager.isNotificationEnabled();
      this.notificationAllowed = allowed;
      deviceDiagnostics.record({ key: 'notifications.permission', phase: 'complete', ok: true,
        durationMs: Date.now() - started });
    } catch (_error) {
      this.notificationAllowed = undefined;
      deviceDiagnostics.record({ key: 'notifications.permission', phase: 'failed', ok: false,
        durationMs: Date.now() - started, category: 'unknown' });
      return;
    }
    if (!allowed) {
      this.pushReadiness = 'unchecked';
      return;
    }
    const pushStarted = Date.now();
    try {
      // 只保留 Push Kit 的状态，不保存令牌。
      const device = await readPushDevice();
      this.pushReadiness = device.state;
      const entry: DiagnosticEntry = { key: 'notifications.push',
        phase: device.state === 'ready' ? 'complete' : 'failed', ok: device.state === 'ready',
        durationMs: Date.now() - pushStarted };
      if (device.state !== 'ready') entry.category = this.pushCategory(device.state);
      deviceDiagnostics.record(entry);
    } catch (_error) {
      this.pushReadiness = 'unchecked';
      deviceDiagnostics.record({ key: 'notifications.push', phase: 'failed', ok: false,
        durationMs: Date.now() - pushStarted, category: 'unknown' });
    }
  }

  private pushCategory(state: PushReadiness): DiagnosticCategory {
    if (state === 'timeout') return 'timeout';
    if (state === 'network') return 'network';
    if (state === 'identity' || state === 'activation') return 'authentication';
    return 'unknown';
  }

  private onMuxMode(): void {
    this.recordEventMode('mux', this.mux);
  }

  private onHostMode(): void {
    this.recordEventMode('host', this.host);
  }

  private recordEventMode(channel: DiagnosticChannel, mode: ClientEventStatus): void {
    deviceDiagnostics.record({ key: 'events.mode', phase: 'complete', channel: channel, mode: mode });
  }

  private async probe(): Promise<void> {
    if (this.probing || !this.open) return;
    this.probing = true;
    this.message = '';
    this.status = undefined;
    this.credential = 'unknown';
    this.probeStarted = Date.now();
    this.healthElapsed = 0;
    this.probeState = 'running';
    this.probeCategory = 'unknown';
    this.credentialChecked = false;
    this.credentialOk = false;
    this.credentialRejected = false;
    let reader: Gateway | undefined;
    try {
      reader = new Gateway(this.connection, networkPolicy(readNetworkMode(this.networkMode)));
      this.reader = reader;
      const result = await reader.connectionStatus();
      if (!this.open || this.reader !== reader) return;
      this.healthElapsed = Math.max(0, Date.now() - this.probeStarted);
      this.status = result;
      const online = result.gateway === 'online';
      this.probeState = online ? 'online' : 'failed';
      if (!online) this.probeCategory = this.gatewayCategory(result);
      if (online && this.connection.token) {
        const credential = await reader.connectionCredential();
        if (!this.open || this.reader !== reader) return;
        this.credential = credential;
        const accepted = credential === 'accepted' || credential === 'host-read-only';
        this.credentialChecked = true;
        this.credentialOk = accepted;
        this.credentialRejected = credential === 'rejected';
      }
    } catch (error) {
      if (this.open && this.reader === reader) this.status = failedGateway('offline');
      this.probeState = 'failed';
      this.probeCategory = this.categoryOf(error);
    } finally {
      reader?.close();
      if (this.open && this.reader === reader) {
        this.reader = undefined;
        this.probing = false;
      }
    }
  }

  private gatewayCategory(status: GatewayStatus): DiagnosticCategory {
    if (status.gateway === 'offline') return 'network';
    if (status.gateway === 'relay-required') return 'authentication';
    if (status.gateway === 'unexpected') return 'protocol';
    return 'unknown';
  }

  private categoryOf(error: Object): DiagnosticCategory {
    if (error instanceof GatewayError) {
      return categorizeError({ name: error.name, message: error.message, code: error.code,
        status: error.status, rejected: error.rejected });
    }
    if (error instanceof Error) {
      return categorizeError({ name: error.name, message: error.message });
    }
    return 'unknown';
  }

  private async copy(): Promise<void> {
    const status = this.status;
    if (!status || this.probing) return;
    try {
      await copyDeviceText(connectionSummary(status, this.credential, this.mux, this.host,
        this.connection.relayPairing !== undefined));
      if (this.open) this.message = '状态摘要已复制。';
    } catch {
      if (this.open) this.message = '无法复制状态摘要。';
    }
  }

  /** 记录探测结果；记录器调用放在 probe() 之外，保持探测本身只依赖网关读取。 */
  private async probeAndRecord(): Promise<void> {
    if (this.probing) return;
    const generation = ++this.probeGeneration;
    await this.probe();
    if (generation !== this.probeGeneration) return;
    if (this.probeState !== 'online' && this.probeState !== 'failed') return;
    const duration = Math.max(0, Date.now() - this.probeStarted);
    const healthy = this.probeState === 'online';
    const entry: DiagnosticEntry = { key: 'gateway.health', phase: healthy ? 'complete' : 'failed',
      ok: healthy, durationMs: this.credentialChecked ? this.healthElapsed : duration };
    if (!healthy) entry.category = this.probeCategory;
    deviceDiagnostics.record(entry);
    if (this.credentialChecked) {
      const credentialEntry: DiagnosticEntry = { key: 'gateway.credential',
        phase: !this.credentialOk ? 'failed' : 'complete', ok: this.credentialOk,
        durationMs: Math.max(0, duration - this.healthElapsed), method: 'gateway.credential' };
      if (this.credentialRejected) credentialEntry.category = 'authentication';
      if (this.credential === 'restricted') {
        credentialEntry.category = 'permission';
        credentialEntry.code = 403;
      }
      deviceDiagnostics.record(credentialEntry);
    }
  }

  private async resync(): Promise<void> {
    if (!this.connected || this.syncing || this.credential === 'rejected') return;
    this.syncing = true;
    this.message = '';
    try {
      const ok = await this.onResync();
      if (this.open) this.message = ok ? '会话目录已刷新。' : '暂时无法刷新会话目录。';
    } finally {
      if (this.open) this.syncing = false;
    }
  }

  /** 报告输入：只给布尔/白名单状态，不含地址、令牌、备注或原始错误。 */
  private reportInput(): DiagnosticsInput {
    const gateway: DiagnosticsGatewayInput = { credential: this.credential };
    if (this.status !== undefined) {
      gateway.ok = this.status.gateway === 'online';
      if (this.status.version !== undefined) gateway.version = this.status.version;
      if (this.status.upstream === 'ready' || this.status.upstream === 'degraded') gateway.upstreamReachable = true;
      else if (this.status.upstream === 'unreachable') gateway.upstreamReachable = false;
    }
    const events: DiagnosticsEventsInput = { mux: this.mux, host: this.host };
    const cache: DiagnosticsCacheInput = { bytes: this.cacheBytes, entries: this.cacheEntries,
      available: this.cacheAvailable };
    const notifications: DiagnosticsNotificationsInput = { pushReadiness: this.pushReadiness };
    if (this.notificationAllowed !== undefined) notifications.allowed = this.notificationAllowed;
    const host: DiagnosticsHostInput = { configured: this.configured };
    return { clientVersion: this.versionText, clientVersionCode: this.versionCode,
      buildFingerprint: this.fingerprint, host: host, gateway: gateway,
      events: events, cache: cache, notifications: notifications, records: deviceDiagnostics.rows(),
      dropped: deviceDiagnostics.dropped };
  }

  private buildPreview(): void {
    if (this.reporting) return;
    this.reporting = true;
    this.diagnosticsMessage = '';
    try {
      const result = buildDiagnosticsReport(this.reportInput());
      this.preview = result.text;
      this.diagnosticsMessage = '已生成脱敏排查材料（' + result.data.records.length + ' 条记录）。';
    } catch (_error) {
      this.preview = '';
      this.diagnosticsMessage = '暂时无法生成排查材料，请稍后重试。';
    } finally {
      this.reporting = false;
    }
  }

  private async copyDiagnostics(): Promise<void> {
    // 复制前重新生成，避免复制到上一次的旧快照。
    this.buildPreview();
    if (!this.preview) return;
    try {
      await copyDeviceText(this.preview);
      if (this.open) this.diagnosticsMessage = '排查材料已复制，不含访问令牌与地址。';
    } catch (_error) {
      if (this.open) this.diagnosticsMessage = '无法复制排查材料，请重新预览后再试。';
    }
  }

  // 分组行：标题 + 尾部状态值（保留原 id），行间 1px 分隔。
  @Builder
  private detailRow(title: string, value: () => string, id: string, symbol: string, first: boolean) {
    UiRow({ controlId: 'connection_row_' + id, title: title, symbol: symbol, first: first }) {
      Text(value()).id(id).fontSize(13).fontWeight(600).fontColor(palette(this.paletteId).ink)
        .maxLines(2).textAlign(TextAlign.End).constraintSize({ maxWidth: 190 })
    }
  }

  @Builder
  private details() {
    Column() {
      UiGroupHead({ title: '连接', viewId: 'connection_details_section' })
      UiGroup({ viewId: 'connection_details', translucent: true }) {
        this.detailRow('连接方式', () => this.connection.relayPairing === undefined ? '直连' : '加密中转',
          'connection_transport', 'layout_left_right', true)
        this.detailRow('网关', () => this.status ? gatewayLabel(this.status.gateway) : '正在检测…',
          'connection_gateway', 'wifi', false)
        if (this.status?.version) {
          this.detailRow('网关版本', () => this.status?.version ?? '', 'connection_version', 'info_circle', false)
        }
        this.detailRow('设备凭据', () => !this.connection.token ? '未填写访问令牌' :
          this.credential === 'unknown' && this.probing ? '正在确认…' : credentialLabel(this.credential),
          'connection_credential', 'lock', false)
        this.detailRow('网关到 DSH', () => this.status ? upstreamLabel(this.status) : '正在检测…',
          'connection_upstream', 'link', false)
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  private events() {
    Column() {
      UiGroupHead({ title: '事件通道', viewId: 'connection_events' })
      UiGroup({ viewId: 'connection_event_status', translucent: true }) {
        this.detailRow('应用对话事件', () => eventStatusLabel(this.mux), 'connection_app_mux',
          'dot_radiowaves_left_and_right', true)
        this.detailRow('应用主机事件', () => eventStatusLabel(this.host), 'connection_app_host',
          'dot_radiowaves_left_and_right', false)
        this.detailRow('网关对话接收', () => this.status ? collectorLabel(this.status.mux) : '未知',
          'connection_gateway_mux', 'link', false)
        this.detailRow('网关主机接收', () => this.status ? collectorLabel(this.status.host) : '未知',
          'connection_gateway_host', 'link', false)
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  private network() {
    Column() {
      UiGroupHead({ title: '弱网与恢复', viewId: 'connection_network' })
      UiGroup({ viewId: 'connection_network_card', translucent: true }) {
        Column({ space: 10 }) {
          Text('只调整本机请求参数：历史分页、读超时、WebSocket 握手与轮询等待。不改变网关协议，也不发送应用层心跳。')
            .fontSize(12).fontColor(palette(this.paletteId).muted).width('100%')
          Flex({ wrap: FlexWrap.Wrap }) {
            UiChip({ label: '自动', viewId: 'connection_mode_auto',
              isEnabled: readNetworkMode(this.networkMode) !== 'auto',
              onTap: () => this.onNetworkModeChange('auto') }).id('network_mode_auto').margin(4)
            UiChip({ label: '弱网', viewId: 'connection_mode_weak',
              isEnabled: readNetworkMode(this.networkMode) !== 'weak',
              onTap: () => this.onNetworkModeChange('weak') }).id('network_mode_weak').margin(4)
            UiChip({ label: '标准', viewId: 'connection_mode_normal',
              isEnabled: readNetworkMode(this.networkMode) !== 'normal',
              onTap: () => this.onNetworkModeChange('normal') }).id('network_mode_normal').margin(4)
          }.width('100%')
          Text('当前：' + networkModeLabel(readNetworkMode(this.networkMode)) + ' · ' +
            networkModeDescription(readNetworkMode(this.networkMode)))
            .id('network_mode_description').fontSize(12).fontColor(palette(this.paletteId).muted).width('100%')
          Text(networkPolicyHint(networkPolicy(readNetworkMode(this.networkMode))))
            .id('network_policy_hint').fontSize(11.5).fontColor(palette(this.paletteId).textDisabled).width('100%')
        }.width('100%').alignItems(HorizontalAlign.Start).padding({ left: 14, right: 14, top: 12, bottom: 12 })
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  private diagnosticsPanel() {
    Column() {
      UiGroupHead({ title: '排查材料', viewId: 'connection_diagnostics' })
      UiGroup({ viewId: 'connection_diagnostics_card', translucent: true }) {
        Column({ space: 10 }) {
          Text('反馈或交给 AI 排查用的脱敏摘要：只含版本、连接阶段、耗时、错误类别与统计，不含访问令牌、地址、对话正文或文件路径。')
            .fontSize(12).fontColor(palette(this.paletteId).muted).width('100%')
          if (!this.environmentReady) {
            Text('正在采集本机缓存与通知状态，稍后重新预览可补全。').id('diagnostics_pending')
              .fontSize(11).fontColor(palette(this.paletteId).textDisabled).width('100%')
          }
          Row({ space: 8 }) {
            UiChip({ label: this.reporting ? '正在生成…' : '预览排查材料', viewId: 'connection_preview_diag',
              isEnabled: !this.reporting, onTap: () => this.buildPreview() }).id('preview_diagnostics')
            UiChip({ label: '复制排查材料', viewId: 'connection_copy_diag', isEnabled: !this.reporting,
              onTap: () => { void this.copyDiagnostics(); } }).id('copy_diagnostics')
          }.width('100%')
          if (this.diagnosticsMessage) {
            Text(this.diagnosticsMessage).id('diagnostics_feedback').fontSize(12)
              .fontColor(palette(this.paletteId).muted).width('100%')
          }
          if (this.preview) {
            Scroll() {
              Text(this.preview).id('diagnostics_preview').fontSize(11.5).fontFamily('monospace')
                .fontColor(palette(this.paletteId).ink).width('100%').lineHeight(18).copyOption(CopyOptions.LocalDevice)
            }.width('100%').height(320).padding(10).backgroundColor(palette(this.paletteId).codeBg).borderRadius(8)
              .scrollable(ScrollDirection.Vertical).scrollBar(BarState.Auto).align(Alignment.TopStart)
          }
        }.width('100%').alignItems(HorizontalAlign.Start).padding({ left: 14, right: 14, top: 12, bottom: 12 })
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  private gatewayPillStatus(): string {
    if (this.probing) return 'unknown';
    if (!this.status) return 'unknown';
    return this.status.gateway === 'online' ? 'on' : 'off';
  }

  private gatewayPillLabel(): string {
    if (this.probing) return '检测中';
    return this.status ? gatewayLabel(this.status.gateway) : '未检测';
  }

  @Builder
  private header() {
    Row({ space: 10 }) {
      UiIconButton({ label: '←', viewId: 'connection_status_back', onTap: () => this.onExit() })
        .id('close_connection_status')
      Column() {
        UiPageHead({ title: '连接状态', subtitle: this.connection.address, viewId: 'connection_status' }) {
          UiPill({ status: this.gatewayPillStatus(), label: this.gatewayPillLabel(), viewId: 'connection_status_pill' })
        }
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
    }.width('100%').alignItems(VerticalAlign.Center)
  }

  @Builder
  private primaryActions() {
    Column({ space: 8 }) {
      Flex({ wrap: FlexWrap.Wrap }) {
        UiChip({ label: this.probing ? '正在检测…' : '重新检测', viewId: 'connection_probe',
          isEnabled: !this.probing, onTap: () => { void this.probeAndRecord(); } }).id('probe_connection').margin(4)
        if (this.connected) {
          UiChip({ label: this.syncing ? '正在同步…' : '重新同步', viewId: 'connection_resync',
            isEnabled: !this.syncing && this.credential !== 'rejected',
            onTap: () => { void this.resync(); } }).id('resync_connection').margin(4)
        }
        if (this.connection.token && this.status?.gateway === 'online' && this.credential !== 'rejected') {
          UiChip({ label: 'DSH 服务', viewId: 'connection_service',
            isEnabled: !this.probing && !this.syncing, onTap: () => this.onService() }).margin(4)
        }
        UiChip({ label: '复制状态摘要', viewId: 'connection_copy_summary',
          isEnabled: !!this.status && !this.probing,
          onTap: () => { void this.copy(); } }).id('copy_connection_status').margin(4)
      }.width('100%')
      if (!this.connected) {
        UiPrimaryButton({ label: '连接此主机', viewId: 'connection_connect',
          isEnabled: !this.probing && !!this.connection.token && this.credential !== 'rejected',
          onTap: () => this.onConnect() }).id('connect_diagnosed_host').width('100%')
      }
      if (this.message) {
        Text(this.message).id('connection_feedback').fontSize(12)
          .fontColor(palette(this.paletteId).muted).width('100%')
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  build() {
    Scroll() {
      Column({ space: 14 }) {
        this.header()
        this.details()
        this.events()
        this.network()
        this.diagnosticsPanel()
        DiagnosticPanel({ onClear: () => { this.preview = ''; this.diagnosticsMessage = ''; } })
        this.primaryActions()
      }.width('100%').constraintSize({ maxWidth: 640 }).alignItems(HorizontalAlign.Start)
        .padding({ left: 16, right: 16, top: 12, bottom: 24 })
    }.width('100%').height('100%').align(Alignment.Top)
  }
}
