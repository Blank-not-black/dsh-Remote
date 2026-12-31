import { UI_LANGUAGE, uiLabel } from '../services/UiLabels';
import type { ImageReference } from '../services/ChatImageFormat';
import { util } from '@kit.ArkTS';
import { image } from '@kit.ImageKit';
import type { Connection } from '../services/ConnectionStore';
import { Gateway, GatewayError, Session } from '../services/Gateway';
import { privateAddress } from '../services/DeviceHub';
import { previewChatImage } from '../services/ChatImages';
import { buildDiagnosticsReport, deviceDiagnostics } from '../services/Diagnostics';
import { ServiceReply, ToolScope, cleanToolText, cuaData, doctorPrompt, doctorScopes, serviceAllowed,
  serviceProgress } from '../services/HostTools';
import { FONT, PALETTE_KEY, palette } from '../services/Appearance';
import { UiChip, UiGroupHead, UiPrimaryButton } from './UiKit';

function rejected(error: Error): boolean {
  return error instanceof GatewayError && (error.status === 401 || error.status === 403);
}

@Component
export struct CuaPreviewPanel {
  @StorageProp(UI_LANGUAGE) private uiLanguage: string = 'zh';
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop connection: Connection = { address: '', token: '' };
  @Prop @Watch('scopeChanged') scope: string = '';
  @Prop sessionId: string = '';
  @Prop @Watch('shotsChanged') shots: ImageReference[] = [];
  @Prop frameHeight: number = 360;
  @State private zoom: number = 1;
  @State private dx: number = 0;
  @State private dy: number = 0;
  private scaleBase: number = 1;
  private baseX: number = 0;
  private baseY: number = 0;
  private previewWidth: number = 0;
  private selectedShot: string = '';
  @Prop @Watch('runningChanged') running: boolean = false;
  isCurrent: () => boolean = () => false;
  @State private frame?: image.PixelMap = undefined;
  @State private live: boolean = false;
  @State private reading: boolean = false;
  @State private note: string = '';
  @State private appName: string = '';
  @State private historyIndex: number = -1;
  private timer: number = -1;
  private expire: number = -1;
  private epoch: number = 0;
  private reader?: Gateway;
  private mounted: boolean = false;

  aboutToAppear(): void {
    this.mounted = true;
  }

  aboutToDisappear(): void {
    this.mounted = false;
    this.stop('');
  }

  private scopeChanged(): void {
    this.stop('');
  }

  private shotsChanged(): void {
    if (!this.selectedShot) return;
    const index = this.shots.findIndex(item => item.attachmentId === this.selectedShot);
    if (index < 0) this.stop('');
    else this.historyIndex = index;
  }

  private setZoom(value: number): void {
    this.zoom = Math.min(5, Math.max(1, value));
    this.move(this.dx, this.dy);
  }

  private move(x: number, y: number): void {
    const h = this.previewWidth * (this.zoom - 1) / 2;
    const v = this.frameHeight * (this.zoom - 1) / 2;
    this.dx = h > 0 ? Math.max(-h, Math.min(x, h)) : 0;
    this.dy = v > 0 ? Math.max(-v, Math.min(y, v)) : 0;
  }

  private direct(): boolean {
    return this.connection.relayPairing === undefined && privateAddress(this.connection.address);
  }

  private runningChanged(): void {
    if (!this.running && this.live) this.stop('会话已停止运行。');
  }

  private clearFrame(): void {
    clearTimeout(this.expire);
    const old = this.frame;
    this.frame = undefined;
    this.appName = '';
    if (old) void old.release().catch(() => {});
  }

  private stop(message: string): void {
    this.epoch++;
    clearTimeout(this.timer);
    this.reader?.close();
    this.reader = undefined;
    this.clearFrame();
    this.historyIndex = -1;
    this.selectedShot = '';
    this.zoom = 1;
    this.dx = 0;
    this.dy = 0;
    this.live = false;
    this.reading = false;
    this.note = message;
  }

  private begin(live: boolean): void {
    if (!this.mounted || !this.isCurrent() || this.reading || this.live || !this.sessionId ||
      (live && (!this.direct() || !this.running))) return;
    this.stop(live ? '正在向主机请求实时预览…' : '正在截取已授权的窗口…');
    this.live = live;
    this.reader = new Gateway(this.connection);
    void this.read(this.epoch);
  }

  private valid(epoch: number): boolean {
    return this.mounted && this.epoch === epoch && this.isCurrent() && (!this.live || (this.running && this.direct()));
  }

  private async history(index: number): Promise<void> {
    if (!this.mounted || !this.isCurrent() || this.live || this.reading || !this.sessionId || !this.shots[index]) return;
    this.stop('正在读取本轮截图…');
    const epoch = this.epoch;
    const reader = new Gateway(this.connection);
    this.reader = reader;
    this.reading = true;
    try {
      const reference = this.shots[index];
      this.selectedShot = reference.attachmentId;
      const result = await reader.attachment({ sessionId: this.sessionId }, reference);
      if (!this.valid(epoch)) return;
      const pixel = await previewChatImage(result.data, reference.mediaType, reference.bytes);
      if (!this.valid(epoch)) {
        void pixel.release().catch(() => {});
        return;
      }
      this.frame = pixel;
      this.historyIndex = this.shots.findIndex(item => item.attachmentId === reference.attachmentId);
      this.appName = uiLabel('本轮截图', this.uiLanguage);
      this.note = uiLabel('双击或双指缩放，放大后可拖动画面。', this.uiLanguage);
    } catch {
      if (this.valid(epoch)) this.stop('无法读取本轮截图，请确认原会话和附件仍可用。');
    } finally {
      reader.close();
      if (this.epoch === epoch) {
        this.reader = undefined;
        this.reading = false;
      }
    }
  }

  private async read(epoch: number): Promise<void> {
    const reader = this.reader;
    if (!reader || !this.valid(epoch)) return;
    this.reading = true;
    const live = this.live;
    try {
      const reply = await reader.cuaFrame(this.sessionId, live);
      if (!this.valid(epoch)) return;
      const data = cuaData(reply, live);
      if (data) {
        const pixel = await previewChatImage(data, live ? 'image/jpeg' : 'image/png');
        if (!this.valid(epoch)) {
          void pixel.release().catch(() => {});
          return;
        }
        this.clearFrame();
        this.frame = pixel;
        this.appName = cleanToolText(reply.app, 100) || '已授权窗口';
        this.note = uiLabel(live ? '实时画面' : '手动截图', this.uiLanguage) + ' · ' + new Date().toLocaleTimeString();
        if (live) this.expire = setTimeout(() => {
          if (!this.valid(epoch)) return;
          this.clearFrame();
          this.note = '未收到新画面，等待主机刷新…';
        }, 2400);
      } else if (!this.frame) this.note = '等待主机返回画面…';
      if (live && this.valid(epoch)) this.timer = setTimeout(() => { void this.read(epoch); }, 420);
    } catch (error) {
      if (!this.valid(epoch)) return;
      this.stop((error as Error).message === 'BUSY' ? '窗口正在使用或刚刚截过图，请稍后重试。' :
        rejected(error as Error) ? '主机拒绝请求，请核对原窗口授权和直连条件。' :
        '没有可用画面。请核对电脑操作是否正在运行、原窗口是否仍获授权。');
    } finally {
      if (this.epoch === epoch) this.reading = false;
      if (!live) reader.close();
    }
  }

  build() {
    Column({ space: 12 }) {
      Text(uiLabel('仅在点按后读取画面。收起或离开即清除。', this.uiLanguage))
        .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width('100%')
      if (!this.direct() || !this.running) {
        Text(uiLabel(!this.direct() ? '实时预览仅限局域网直连。' : '会话运行中才可开启实时预览。', this.uiLanguage))
          .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width('100%')
      }
      Flex({ wrap: FlexWrap.Wrap }) {
        UiChip({ label: '截取当前窗口', viewId: 'host_capture_once', isEnabled: !this.live && !this.reading,
          onTap: () => this.begin(false) }).margin(4)
        if (this.live) {
          UiChip({ label: '停止预览', viewId: 'host_live_stop', current: true, onTap: () => this.stop('已停止预览。') }).margin(4)
        } else if (this.direct() && this.running) {
          UiChip({ label: '开启实时预览', viewId: 'host_live_start', isEnabled: !this.reading,
            onTap: () => this.begin(true) }).margin(4)
        }
      }.width('100%')
      if (this.shots.length && !this.live) {
        UiGroupHead({ title: '本轮截图', viewId: 'window_history' })
        Flex({ wrap: FlexWrap.Wrap }) {
          ForEach(this.shots, (shot: ImageReference, index: number) => {
            UiChip({ label: index === 0 ? '最新截图' : String(index + 1), viewId: 'window_history_' + index,
              current: index === this.historyIndex, isEnabled: !this.reading,
              onTap: () => { void this.history(index); } }).margin(4)
          }, (shot: ImageReference) => shot.attachmentId)
        }.width('100%')
      }
      if (this.note) {
        Text(uiLabel(this.note, this.uiLanguage)).fontSize(FONT.meta).fontColor(palette(this.paletteId).accentText).width('100%')
      }
      if (this.frame) {
        Row({ space: 8 }) {
          Text(this.appName).fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).layoutWeight(1)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          UiChip({ label: '−', viewId: 'window_zoom_out', isEnabled: this.zoom > 1, onTap: () => this.setZoom(this.zoom / 1.5) })
          UiChip({ label: Math.round(this.zoom * 100) + '%', viewId: 'window_zoom_reset', onTap: () => this.setZoom(1) })
          UiChip({ label: '+', viewId: 'window_zoom_in', isEnabled: this.zoom < 5, onTap: () => this.setZoom(this.zoom * 1.5) })
        }.width('100%').justifyContent(FlexAlign.Center)
        Stack() {
          Image(this.frame).width('100%').height('100%').objectFit(ImageFit.Contain).id('host_window_frame')
            .draggable(false).scale({ x: this.zoom, y: this.zoom }).translate({ x: this.dx, y: this.dy })
        }.width('100%').height(this.frameHeight).clip(true).borderRadius(12)
          .backgroundColor(palette(this.paletteId).surface)
          .onAreaChange((_previous: Area, current: Area) => {
            this.previewWidth = Number(current.width);
            this.move(this.dx, this.dy);
          })
          .gesture(GestureGroup(GestureMode.Exclusive,
            PinchGesture().onActionStart(() => { this.scaleBase = this.zoom; })
              .onActionUpdate((event: GestureEvent) => this.setZoom(this.scaleBase * event.scale)),
            TapGesture({ count: 2 }).onAction(() => this.setZoom(this.zoom > 1 ? 1 : 2)),
            PanGesture({ fingers: 1 }).onActionStart(() => { this.baseX = this.dx; this.baseY = this.dy; })
              .onActionUpdate((event: GestureEvent) => this.move(this.baseX + event.offsetX, this.baseY + event.offsetY))))
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
}

@Component
export struct ServiceControlPanel {
  @StorageProp(UI_LANGUAGE) private uiLanguage: string = 'zh';
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop connection: Connection = { address: '', token: '' };
  isCurrent: () => boolean = () => false;
  @State private status?: ServiceReply = undefined;
  @State private busy: boolean = false;
  @State private intent: string = '';
  @State private note: string = '';
  @State private progress: string = '';
  @State private operationId: string = '';
  private reader?: Gateway;
  private timer: number = -1;
  private deadline: number = 0;

  aboutToAppear(): void {
    this.reader = new Gateway(this.connection);
    void this.refresh();
  }

  aboutToDisappear(): void {
    clearTimeout(this.timer);
    this.reader?.close();
    this.reader = undefined;
  }

  private valid(reader: Gateway): boolean {
    return this.isCurrent() && reader === this.reader;
  }

  private async refresh(): Promise<void> {
    const reader = this.reader;
    if (!reader || !this.valid(reader) || this.busy) return;
    this.busy = true;
    this.intent = '';
    this.status = undefined;
    this.note = '正在检查服务…';
    try {
      const value = await reader.serviceStatus();
      if (!this.valid(reader)) return;
      if (value?.ok !== true || value.supported === false || typeof value.running !== 'boolean') {
        this.note = '主机暂不支持服务控制或无法读取状态。 ' + cleanToolText(value?.code, 64);
      } else {
        this.status = value;
        this.note = (value.running ? '运行中' : '未运行') + ' · ' + cleanToolText(value.service || 'DSH') +
          (value.mainPid && Number.isSafeInteger(value.mainPid) ? ' · PID ' + value.mainPid : '');
        if (value.operation?.operationId && !value.operation.done) {
          this.follow(value.operation.operationId, value.operation);
          return;
        }
      }
    } catch (error) {
      if (!this.valid(reader)) return;
      this.note = rejected(error as Error) ? '当前设备未获服务控制授权。' : '无法读取 DSH 服务状态，请核对网关版本和连接。';
    }
    this.busy = false;
  }

  private follow(id: string, value?: ServiceReply): void {
    if (!/^[\w-]{16,80}$/.test(id)) {
      this.unknown('主机返回的操作编号无效，请重新检查状态。');
      return;
    }
    this.operationId = id;
    this.status = undefined;
    this.busy = true;
    this.deadline = Math.min(Date.now() + 320000, Math.max(Date.now() + 60000, Number(value?.deadlineAt) || 0));
    this.note = '正在确认操作结果…';
    void this.poll(id);
  }

  private unknown(message: string): void {
    this.status = undefined;
    this.note = message;
    this.busy = false;
  }

  private async poll(id: string): Promise<void> {
    const reader = this.reader;
    if (!reader || !this.valid(reader) || this.operationId !== id) return;
    try {
      const step = await reader.serviceStatus(id);
      if (!this.valid(reader) || this.operationId !== id) return;
      this.progress = serviceProgress(step, id);
      if (step.done) {
        this.operationId = '';
        this.busy = false;
        void this.refresh();
        return;
      }
    } catch (error) {
      if (!this.valid(reader)) return;
      if (rejected(error as Error) || (error as Error).message === 'RESPONSE') {
        this.unknown('授权或操作编号不匹配，已停止查询。请核对主机状态。');
        return;
      }
      this.note = '等待网关恢复，正在按原操作编号查询…';
    }
    if (Date.now() >= this.deadline) {
      this.unknown('结果待确认。请按原编号查询，不要重复提交。');
      return;
    }
    this.timer = setTimeout(() => { void this.poll(id); }, 1400);
  }

  private async perform(): Promise<void> {
    const reader = this.reader;
    const action = this.intent;
    const status = this.status;
    if (!reader || !this.valid(reader) || this.busy || !status || !serviceAllowed(status, action)) return;
    this.intent = '';
    this.busy = true;
    this.status = undefined;
    this.progress = '';
    const id = util.generateRandomUUID();
    try {
      const result = await reader.serviceAction(status, action, id);
      if (!this.valid(reader)) return;
      if (result?.operationId && result.operationId === id) {
        this.follow(id, result);
      } else if (!result?.operationId && typeof result?.ok === 'boolean' && !result.accepted) {
        this.progress = result.ok ? '主机已确认完成。' : '主机报告操作失败。';
        this.busy = false;
        void this.refresh();
      } else this.follow(id);
    } catch (error) {
      if (!this.valid(reader)) return;
      if (rejected(error as Error)) this.unknown('当前设备未获服务控制授权。');
      else if (error instanceof GatewayError && error.rejected) {
        this.unknown('主机未接受本次操作，请刷新状态，核对是否有其他任务正在执行。');
      } else this.follow(id);
    }
  }

  build() {
    Column({ space: 12 }) {
      Text('实验功能 · 仅支持已配置服务控制的主机。').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width('100%')
      Text(this.note).fontSize(FONT.body).fontColor(palette(this.paletteId).ink).width('100%')
      if (this.progress) {
        Text(this.progress).fontSize(FONT.body).fontColor(palette(this.paletteId).ink).width('100%')
          .backgroundColor(palette(this.paletteId).surface).padding(12).borderRadius(14)
      }
      if (this.operationId) {
        Text('操作编号 ' + this.operationId).fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
          .width('100%').copyOption(CopyOptions.InApp)
      }
      if (this.intent) {
        Text(this.intent === 'restart' ? '重启当前主机的 DSH 会中断运行中的任务和连接，确定继续？' :
          '确定启动当前主机的 DSH 服务？').fontSize(FONT.body).fontColor(palette(this.paletteId).ink).width('100%')
        Row({ space: 10 }) {
          UiChip({ label: '取消', viewId: 'host_service_cancel', onTap: () => { this.intent = ''; } })
          UiChip({ label: this.intent === 'restart' ? '确认重启' : '确认启动', viewId: 'host_service_confirm',
            isEnabled: !this.busy, onTap: () => { void this.perform(); } })
        }
      } else {
        Flex({ wrap: FlexWrap.Wrap }) {
          UiChip({ label: this.operationId ? '查询原操作' : '刷新状态', viewId: 'host_service_refresh', isEnabled: !this.busy,
            onTap: () => {
              if (this.operationId) this.follow(this.operationId);
              else void this.refresh();
            } }).margin(3)
          if (serviceAllowed(this.status, 'start')) {
            UiChip({ label: '启动服务', viewId: 'host_service_start', isEnabled: !this.busy,
              onTap: () => { this.intent = 'start'; } }).margin(3)
          }
          if (serviceAllowed(this.status, 'restart')) {
            UiChip({ label: '重启服务', viewId: 'host_service_restart', isEnabled: !this.busy,
              onTap: () => { this.intent = 'restart'; } }).margin(3)
          }
        }.width('100%')
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
}

@Component
export struct DoctorPanel {
  @StorageProp(UI_LANGUAGE) private uiLanguage: string = 'zh';
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop connection: Connection = { address: '', token: '' };
  owner?: Gateway;
  isCurrent: () => boolean = () => false;
  onOpen: (session: Session) => void = () => {};
  @State private targets: ToolScope[] = [];
  @State private selected: number = 0;
  @State private symptom: string = '';
  @State private include: boolean = false;
  @State private busy: boolean = false;
  @State private note: string = '';
  @State private prompt: string = '';
  @State private receipt: string = '';
  @State private attempted: boolean = false;
  @State private created?: Session = undefined;
  private reader?: Gateway;

  aboutToAppear(): void {
    this.reader = new Gateway(this.connection);
    void this.load();
  }

  aboutToDisappear(): void {
    this.reader?.close();
    this.reader = undefined;
  }

  private async load(): Promise<void> {
    const reader = this.reader;
    if (!reader || !this.isCurrent() || this.busy) return;
    this.note = '正在定位已加载的主机插件…';
    this.busy = true;
    try {
      const scopes = doctorScopes(await reader.doctorTargets());
      if (!this.isCurrent() || reader !== this.reader) return;
      this.targets = scopes;
      this.note = '';
    } catch (error) {
      if (this.isCurrent() && reader === this.reader) this.note = rejected(error as Error) ? '无权读取诊断目标。' :
        '无法确认当前运行的插件，请检查主机 Remote 版本。';
    } finally {
      if (this.isCurrent() && reader === this.reader) this.busy = false;
    }
  }

  private preview(): void {
    if (!this.isCurrent() || this.attempted || !this.targets[this.selected]) return;
    const diagnostics = this.include ? buildDiagnosticsReport({ records: deviceDiagnostics.rows(), dropped: deviceDiagnostics.dropped }).text : '';
    this.prompt = doctorPrompt(this.symptom, !!this.targets[this.selected].workspaceId, diagnostics);
  }

  private async run(): Promise<void> {
    const gateway = this.owner;
    const reader = this.reader;
    const scope = this.targets[this.selected];
    const content = this.prompt;
    if (!gateway || !reader || this.attempted || this.busy || !scope || !content || !this.isCurrent()) return;
    this.attempted = true;
    this.busy = true;
    this.note = '正在创建诊断会话…';
    const current = (): boolean => reader === this.reader && this.isCurrent();
    const remember = (id: string): void => {
      if (!current()) throw new Error('CANCELLED');
      this.receipt = id;
    };
    try {
      const created = await gateway.doctorSession(scope, remember);
      if (!current()) return;
      this.created = created;
      this.receipt = '';
      this.note = '正在发送已确认的诊断请求…';
      await gateway.doctorSend(created.sessionId, content, remember);
      if (!current()) return;
      this.receipt = '';
      this.note = '请求已提交，请在诊断会话中查看进度。';
      this.onOpen(created);
    } catch (error) {
      if (!current()) return;
      this.note = rejected(error as Error) ? '主机拒绝诊断操作。' : this.created ?
        '会话已创建，未确认诊断请求是否送达。请先查看会话，避免重复发送。' :
        '未能确认会话创建结果。请先在主机会话列表核对。';
    } finally {
      if (current()) this.busy = false;
    }
  }

  build() {
    Column({ space: 12 }) {
      Text('将在当前主机新建会话，使用主机配置的模型并消耗额度。只读要求通过提示词传递，实际权限由主机控制。')
        .fontColor(palette(this.paletteId).ink).fontSize(FONT.body).width('100%')
      if (this.targets.length > 0) {
        UiGroupHead({ title: '诊断目标', viewId: 'tool_doctor_target' })
        if (!this.prompt) {
          Scroll() {
            Row({ space: 8 }) {
              ForEach(this.targets, (target: ToolScope, index: number) => {
                UiChip({ label: target.name, literal: true, viewId: 'doctor_scope_' + index,
                  current: this.selected === index, onTap: () => { this.selected = index; } })
              }, (target: ToolScope) => target.workspaceId || 'loaded-plugin')
            }
          }.scrollable(ScrollDirection.Horizontal).width('100%')
        }
        Text(this.targets[this.selected].name + '\n' + this.targets[this.selected].path)
          .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width('100%')
        if (!this.prompt) {
          TextArea({ text: this.symptom, placeholder: uiLabel('说明出现问题时的操作和现象，请勿填写令牌或个人信息', this.uiLanguage) })
            .id('doctor_symptom').height(126).maxLength(2000).fontSize(FONT.body).width('100%')
            .fontColor(palette(this.paletteId).ink).backgroundColor(palette(this.paletteId).surface)
            .onChange(value => { this.symptom = value; })
          Row({ space: 8 }) {
            Text('附带本机脱敏操作日志').fontSize(FONT.body).fontColor(palette(this.paletteId).ink).layoutWeight(1)
            Toggle({ type: ToggleType.Switch, isOn: this.include }).id('doctor_attach_log')
              .selectedColor(palette(this.paletteId).accent).onChange(on => { this.include = on; })
          }.width('100%')
          UiPrimaryButton({ label: '预览完整请求', viewId: 'tool_doctor_preview',
            isEnabled: !!this.symptom.trim() && !this.busy, onTap: () => this.preview() })
        } else {
          Text('以下内容将发送给主机配置的模型，请先核对。').fontSize(FONT.meta)
            .fontColor(palette(this.paletteId).muted).width('100%')
          Text(this.prompt).fontSize(FONT.body).fontColor(palette(this.paletteId).ink)
            .copyOption(CopyOptions.InApp).padding(14).backgroundColor(palette(this.paletteId).surface)
            .borderRadius(14).width('100%')
          if (!this.attempted) {
            Row({ space: 8 }) {
              UiChip({ label: '返回编辑', viewId: 'doctor_edit', onTap: () => { this.prompt = ''; } })
              UiChip({ label: '确认创建并发送', viewId: 'doctor_send', current: true, onTap: () => { void this.run(); } })
            }
          }
        }
      } else if (!this.busy) {
        UiChip({ label: '重试', viewId: 'doctor_retry', onTap: () => { void this.load(); } })
      }
      if (this.note) {
        Text(this.note).fontSize(FONT.body).fontColor(palette(this.paletteId).accentText).width('100%')
      }
      if (this.receipt) {
        Text('操作编号 ' + this.receipt).fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
          .copyOption(CopyOptions.InApp).width('100%')
      }
      if (this.created && !this.busy) {
        UiChip({ label: '打开诊断会话', viewId: 'doctor_open', onTap: () => {
          if (this.created && this.isCurrent()) this.onOpen(this.created);
        } })
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
}
