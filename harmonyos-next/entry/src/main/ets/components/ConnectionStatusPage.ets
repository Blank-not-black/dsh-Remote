import type { Connection } from '../services/ConnectionStore';
import { Gateway } from '../services/Gateway';
import { ClientEventStatus, CredentialStatus, GatewayStatus, collectorLabel, connectionSummary,
  credentialLabel, eventStatusLabel, failedGateway, gatewayLabel, upstreamLabel } from '../services/GatewayStatus';
import { copyDeviceText } from '../services/Clipboard';

@Component
export struct ConnectionStatusPage {
  @Prop connection: Connection = { address: '', token: '' };
  @Prop connected: boolean = false;
  @Prop mux: ClientEventStatus = 'idle';
  @Prop host: ClientEventStatus = 'idle';
  onExit: () => void = () => {};
  onConnect: () => void = () => {};
  onResync: () => Promise<boolean> = async () => false;
  @State private status?: GatewayStatus = undefined;
  @State private credential: CredentialStatus = 'unknown';
  @State private probing: boolean = false;
  @State private syncing: boolean = false;
  @State private message: string = '';
  private reader?: Gateway;
  private open: boolean = false;

  aboutToAppear(): void {
    this.open = true;
    void this.probe();
  }

  aboutToDisappear(): void {
    this.open = false;
    this.reader?.close();
    this.reader = undefined;
  }

  private async probe(): Promise<void> {
    if (this.probing || !this.open) return;
    this.probing = true;
    this.message = '';
    this.status = undefined;
    this.credential = 'unknown';
    let reader: Gateway | undefined;
    try {
      reader = new Gateway(this.connection);
      this.reader = reader;
      const result = await reader.connectionStatus();
      if (!this.open || this.reader !== reader) return;
      this.status = result;
      if (result.gateway === 'online' && this.connection.token) {
        const credential = await reader.connectionCredential();
        if (this.open && this.reader === reader) this.credential = credential;
      }
    } catch {
      if (this.open && this.reader === reader) this.status = failedGateway('offline');
    } finally {
      reader?.close();
      if (this.open && this.reader === reader) {
        this.reader = undefined;
        this.probing = false;
      }
    }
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

  @Builder
  private line(title: string, value: () => string, id: string) {
    Row({ space: 10 }) {
      Text(title).fontSize(14).fontColor($r('app.color.muted')).layoutWeight(1)
      Text(value()).fontSize(15).fontColor($r('app.color.ink')).id(id).maxLines(2)
    }.width('100%').alignItems(VerticalAlign.Center)
  }

  @Builder
  private details() {
    Column({ space: 10 }) {
      this.line('连接方式', () => this.connection.relayPairing === undefined ? '直连' : '加密中转', 'connection_transport')
      this.line('网关', () => this.status ? gatewayLabel(this.status.gateway) : '正在检测…', 'connection_gateway')
      if (this.status?.version) {
        this.line('网关版本', () => this.status?.version ?? '', 'connection_version')
      }
      this.line('设备凭据', () => !this.connection.token ? '未填写访问令牌' :
        this.credential === 'unknown' && this.probing ? '正在确认…' : credentialLabel(this.credential),
        'connection_credential')
      this.line('网关到 DSH', () => this.status ? upstreamLabel(this.status) : '正在检测…', 'connection_upstream')
    }.width('100%').padding(14).borderRadius(14).backgroundColor($r('app.color.surface'))
  }

  @Builder
  private events() {
    Column({ space: 10 }) {
      Text('事件通道').fontSize(17).fontWeight(FontWeight.Medium).fontColor($r('app.color.ink')).width('100%')
      this.line('应用对话事件', () => eventStatusLabel(this.mux), 'connection_app_mux')
      this.line('应用主机事件', () => eventStatusLabel(this.host), 'connection_app_host')
      this.line('网关对话接收', () => this.status ? collectorLabel(this.status.mux) : '未知', 'connection_gateway_mux')
      this.line('网关主机接收', () => this.status ? collectorLabel(this.status.host) : '未知', 'connection_gateway_host')
    }.width('100%').padding(14).borderRadius(14).backgroundColor($r('app.color.surface'))
  }

  build() {
    Scroll() {
      Column({ space: 14 }) {
        Row({ space: 12 }) {
          Button('返回').id('close_connection_status').type(ButtonType.Normal).onClick(() => this.onExit())
          Text('连接状态').fontSize(24).fontWeight(FontWeight.Bold).fontColor($r('app.color.ink'))
        }.width('100%')
        Text(this.connection.address).fontSize(13).fontColor($r('app.color.muted')).width('100%')
          .wordBreak(WordBreak.BREAK_ALL)
        this.details()
        this.events()
        Flex({ wrap: FlexWrap.Wrap }) {
          Button(this.probing ? '正在检测…' : '重新检测').id('probe_connection').type(ButtonType.Normal)
            .enabled(!this.probing).margin(4).onClick(() => { void this.probe(); })
          if (this.connected) {
            Button(this.syncing ? '正在同步…' : '重新同步').id('resync_connection').type(ButtonType.Normal)
              .enabled(!this.syncing && this.credential !== 'rejected').margin(4).onClick(() => { void this.resync(); })
          } else {
            Button('连接此主机').id('connect_diagnosed_host').type(ButtonType.Normal)
              .enabled(!this.probing && !!this.connection.token && this.credential !== 'rejected')
              .margin(4).onClick(() => this.onConnect())
          }
          Button('复制状态摘要').id('copy_connection_status').type(ButtonType.Normal)
            .enabled(!!this.status && !this.probing).margin(4).onClick(() => { void this.copy(); })
        }.width('100%')
        if (this.message) {
          Text(this.message).id('connection_feedback').fontSize(14).fontColor($r('app.color.muted')).width('100%')
        }
      }.width('100%').constraintSize({ maxWidth: 640 }).alignItems(HorizontalAlign.Start).padding(16)
    }.width('100%').height('100%').align(Alignment.Top)
  }
}
