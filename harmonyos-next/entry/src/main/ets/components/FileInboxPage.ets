import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import type { Connection } from '../services/ConnectionStore';
import { PALETTE_KEY, palette } from '../services/Appearance';
import { FileDownload, StagedFile, removeStaged, saveToDevice } from '../services/FileDownload';
import { InboxTransfer, inboxCanReceive, inboxGatewayMessage, inboxPhase, matchesInboxAcceptance, matchesInboxReceipt,
  validInboxId, validInboxKey } from '../services/FileInbox';
import { Gateway, GatewayError } from '../services/Gateway';
import { authorizationScope } from '../services/HistoryCache';
import { INBOX_PREFS } from '../services/FileInboxIdentity';
import { fileSizeText } from '../services/HostFiles';
import { UiCard, UiChip, UiIconButton, UiPageHead, UiPrimaryButton, UiSectionHead } from './UiKit';

const POLL_MS = 15000;
const REGISTRATION_MS = 20000;

@Component
export struct FileInboxPage {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop @Watch('connectionChanged') connection?: Connection = undefined;
  @Prop @Watch('foregroundChanged') foreground: boolean = true;
  onExit: () => void = () => {};
  @State private rows: InboxTransfer[] = [];
  @State private status: string = '';
  @State private working: boolean = false;
  @State private ready: boolean = false;
  @State private savedAwaitingReceipt: string = '';
  @State private workingTransferId: string = '';
  private reader?: Gateway;
  private download?: FileDownload;
  private receiverKey: string = '';
  private timer: number = -1;
  private lastRegistered: number = 0;
  private active: boolean = false;

  aboutToAppear(): void {
    this.active = true;
    this.connectionChanged();
    this.timer = setInterval(() => {
      if (this.foreground && this.ready) void this.refresh(false);
    }, POLL_MS);
  }

  aboutToDisappear(): void {
    this.active = false;
    clearInterval(this.timer);
    this.closeReader();
  }

  private closeReader(): void {
    const reader = this.reader;
    this.reader = undefined;
    this.download?.cancel();
    this.download = undefined;
    reader?.close();
  }

  private connectionChanged(): void {
    if (!this.active) return;
    this.closeReader();
    this.lastRegistered = 0;
    this.receiverKey = '';
    this.savedAwaitingReceipt = '';
    this.workingTransferId = '';
    this.rows = [];
    this.status = '';
    this.ready = false;
    this.working = false;
    if (this.connection) this.reader = new Gateway(this.connection);
    else this.status = '连接主机后可打开文件收件箱。';
    if (this.foreground) void this.refresh();
  }

  private foregroundChanged(): void {
    if (this.active && this.foreground) void this.refresh(false);
  }

  private context(): common.UIAbilityContext {
    return this.getUIContext().getHostContext() as common.UIAbilityContext;
  }

  private async register(reader: Gateway, storage: preferences.Preferences): Promise<void> {
    const conn = reader.connection;
    const scope = authorizationScope(conn.address, conn.token, conn.computerId);
    if (!scope) throw new GatewayError('无法确认收件设备的主机。');
    const saved = await storage.get('receiver_' + scope, '');
    const old = await storage.get('legacy_' + scope, '');
    const legacyKey = typeof old === 'string' && validInboxKey(old) ? old : undefined;
    let key = typeof saved === 'string' ? saved : '';
    if (!validInboxKey(key)) {
      const bytes = cryptoFramework.createRandom().generateRandomSync(32).data;
      key = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
      await storage.put('receiver_' + scope, key);
      await storage.flush();
    }
    if (this.reader !== reader) return;
    try {
      await reader.fileInbox<Object>(key, { action: 'register-device', name: 'DSH Remote 鸿蒙', legacyKey: legacyKey });
      if (legacyKey) {
        await storage.delete('legacy_' + scope);
        await storage.flush();
      }
    } catch (error) {
      if (!(error instanceof GatewayError)) throw new GatewayError('收件设备登记失败。');
      if (error.status !== 400 || (error.code && error.code !== 'invalid-action') || this.reader !== reader) throw error;
      if (legacyKey) key = legacyKey;
      await reader.fileInbox<Object>(key, { action: 'register', name: 'DSH Remote 鸿蒙' });
    }
    if (this.reader === reader) {
      this.receiverKey = key;
      this.lastRegistered = Date.now();
    }
  }

  private async loadRows(reader: Gateway, storage: preferences.Preferences): Promise<void> {
    const rows = await reader.inboxTransfers(this.receiverKey);
    if (this.reader !== reader) return;
    this.rows = rows;
    const id = this.savedAwaitingReceipt;
    if (!id) return;
    const receipt = rows.find(row => row.id === id);
    if (receipt?.phase === 'complete') {
      await this.clearReceipt(reader, storage, id, '文件已保存，主机已收到回执。');
    } else if (receipt?.phase === 'downloaded') {
      await this.clearReceipt(reader, storage, id, '文件已保存在本机，主机已记录下载。');
    } else if (receipt?.phase === 'rejected' || receipt?.phase === 'expired') {
      await this.clearReceipt(reader, storage, id, '文件已保存在本机，主机上的投递已结束。');
    }
  }

  private async refresh(reportError: boolean = true): Promise<void> {
    const reader = this.reader;
    if (!reader || this.working) return;
    this.working = true;
    if (reportError || !this.ready) this.status = '';
    try {
      const storage = await preferences.getPreferences(this.context(), INBOX_PREFS);
      if (this.reader !== reader) return;
      if (!this.savedAwaitingReceipt) {
        const saved = await storage.get(this.receiptKey(reader.connection), '');
        if (this.reader !== reader) return;
        if (typeof saved === 'string' && validInboxId(saved)) this.savedAwaitingReceipt = saved;
      }
      if (!this.receiverKey || Date.now() - this.lastRegistered >= REGISTRATION_MS) await this.register(reader, storage);
      if (this.reader !== reader) return;
      try {
        await this.loadRows(reader, storage);
      } catch (error) {
        if (!(error instanceof GatewayError)) throw new GatewayError('无法更新收件箱。');
        if (error.status !== 403 || error.code !== 'receiver-not-registered' || this.reader !== reader) throw error;
        await this.register(reader, storage);
        if (this.reader === reader) await this.loadRows(reader, storage);
      }
      if (this.reader === reader) this.ready = true;
    } catch (error) {
      if (this.reader !== reader || this.handleAccessDenied(error)) return;
      if (reportError || !this.ready) this.status = this.message(error, '无法更新收件箱，请重试。');
    } finally {
      if (this.reader === reader) this.working = false;
    }
  }

  private handleAccessDenied(error: Object): boolean {
    if (!(error instanceof GatewayError) || (error.status !== 401 && error.status !== 403)) return false;
    this.rows = [];
    this.ready = false;
    this.receiverKey = '';
    if (!this.savedAwaitingReceipt) this.status = this.message(error, '');
    else if (error.status === 401) this.status = '当前授权无效，无法查询传输状态。请核对连接令牌。';
    else if (error.code === 'receiver-not-registered') this.status = '设备尚未登记，无法查询传输状态。';
    else this.status = '当前权限不足，无法查询传输状态。请核对设备和中转权限。';
    return true;
  }

  private async reloadAfterAction(reader: Gateway, storage: preferences.Preferences): Promise<void> {
    if (this.reader !== reader || !this.ready) return;
    try {
      await this.loadRows(reader, storage);
    } catch (error) {
      if (this.reader === reader && this.savedAwaitingReceipt) this.handleAccessDenied(error);
    }
  }

  private message(error: Object, fallback: string): string {
    return error instanceof GatewayError ? inboxGatewayMessage(error.status, error.code) || error.message : fallback;
  }

  // 同一电脑和凭据的直连及中转共用回执。未验证电脑时按地址隔离。
  private receiptKey(connection: Connection): string {
    return 'receipt_' + authorizationScope(connection.address, connection.token, connection.computerId);
  }

  private async clearReceipt(reader: Gateway, storage: preferences.Preferences, id: string, message: string): Promise<void> {
    const key = this.receiptKey(reader.connection);
    try {
      if (await storage.get(key, '') === id) {
        await storage.delete(key);
        await storage.flush();
      }
    } catch {
      // 回执是幂等的。下次读取时可以再次向主机核对。
    }
    if (this.reader === reader) {
      this.savedAwaitingReceipt = '';
      this.status = message;
    }
  }

  private async sendReceipt(reader: Gateway, storage: preferences.Preferences, id: string): Promise<void> {
    try {
      const result = await reader.fileInbox<InboxTransfer>(this.receiverKey, { action: 'receipt', id: id, phase: 'complete' });
      if (!matchesInboxReceipt(result, id, 'complete')) throw new GatewayError('主机未确认回执。');
      await this.clearReceipt(reader, storage, id, '文件已保存，主机已收到回执。');
    } catch (error) {
      if (this.reader !== reader || this.handleAccessDenied(error)) return;
      if (error instanceof GatewayError && error.code === 'transfer-not-found') {
        await this.clearReceipt(reader, storage, id, '文件已保存在本机，主机上的投递已移除。');
      } else {
        this.status = '主机回执待确认。' + this.message(error, '');
      }
    }
  }

  private async retryReceipt(): Promise<void> {
    const reader = this.reader;
    if (!reader || !this.receiverKey || this.working || !this.savedAwaitingReceipt) return;
    this.working = true;
    try {
      const storage = await preferences.getPreferences(this.context(), INBOX_PREFS);
      if (this.reader !== reader) return;
      await this.sendReceipt(reader, storage, this.savedAwaitingReceipt);
      await this.reloadAfterAction(reader, storage);
    } catch {
      if (this.reader === reader) this.status = '无法读取本机的回执记录，请重试。';
    } finally {
      if (this.reader === reader) this.working = false;
    }
  }

  private async decide(row: InboxTransfer, accept: boolean): Promise<void> {
    const reader = this.reader;
    if (!reader || !this.receiverKey || this.working || this.savedAwaitingReceipt) return;
    if (accept ? !inboxCanReceive(row) : row.phase !== 'pending') return;
    this.working = true;
    this.workingTransferId = row.id;
    this.status = '';
    let accepted = false;
    let saved = false;
    let staged: StagedFile | undefined;
    try {
      const context = this.context();
      const storage = await preferences.getPreferences(context, INBOX_PREFS);
      if (this.reader !== reader) return;
      const transfer = await reader.fileInbox<InboxTransfer>(this.receiverKey,
        { action: accept ? 'accept' : 'reject', id: row.id });
      if (this.reader !== reader) return;
      accepted = accept;
      if (accept) {
        if (!matchesInboxAcceptance(row, transfer)) throw new GatewayError('文件信息已变化，请刷新后重试。');
        const download = new FileDownload(reader.connection);
        this.download = download;
        staged = await download.stageInboxFile(transfer, context.cacheDir);
        if (this.reader !== reader) return;
        try {
          saved = await saveToDevice(context, staged, row.fileName, () => this.reader === reader);
        } catch (error) {
          if (error instanceof GatewayError) throw error;
          throw new GatewayError('无法保存到所选位置，请检查设备的文件访问权限或选择其他目录。');
        }
        if (saved) {
          if (this.reader === reader) this.savedAwaitingReceipt = row.id;
          const key = this.receiptKey(reader.connection);
          let persisted = true;
          try {
            await storage.put(key, row.id);
            await storage.flush();
          } catch {
            persisted = false;
          }
          if (this.reader !== reader) return;
          await this.sendReceipt(reader, storage, row.id);
          if (this.reader === reader && this.savedAwaitingReceipt && !persisted) {
            this.status += '设备未能保存回执记录。';
          }
        } else if (this.reader === reader) {
          this.status = '已取消保存，可以重新接收。';
        }
      } else {
        if (!matchesInboxReceipt(transfer, row.id, 'rejected')) throw new GatewayError('主机未确认拒绝。');
        this.status = '已拒绝接收。';
      }
      await this.reloadAfterAction(reader, storage);
    } catch (error) {
      if (this.reader === reader) this.status = this.message(error, '文件接收未完成，请重试。');
    } finally {
      if (staged) await removeStaged(staged.path);
      if (this.reader === reader) {
        this.download = undefined;
        if (accepted && !saved) {
          const outcome = await reader.fileInbox<InboxTransfer>(this.receiverKey,
            { action: 'receipt', id: row.id, phase: 'failed' }).catch(() => undefined);
          if (this.reader === reader && outcome && matchesInboxReceipt(outcome, row.id, 'failed')) {
            this.rows = this.rows.map(item => item.id === row.id ? outcome : item);
          }
        }
        if (this.reader === reader) {
          this.workingTransferId = '';
          this.working = false;
        }
      }
    }
  }

  @Builder
  private transferCard(row: InboxTransfer) {
    UiCard({ viewId: 'inbox_' + row.id }) {
      Column({ space: 8 }) {
        Row({ space: 10 }) {
          SymbolGlyph($r('sys.symbol.doc_text')).fontSize(20).fontColor([palette(this.paletteId).accentText])
          Column({ space: 3 }) {
            Text(row.fileName || '未命名文件').fontSize(16).fontWeight(FontWeight.Medium)
              .fontColor(palette(this.paletteId).ink).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
            Text(fileSizeText(row.size)).fontSize(12).fontColor(palette(this.paletteId).muted)
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          Text(inboxPhase(row.phase)).fontSize(12).fontWeight(FontWeight.Medium)
            .fontColor(inboxCanReceive(row) ? palette(this.paletteId).accentText : palette(this.paletteId).muted)
        }.width('100%')
        if (row.title) Text(row.title).fontSize(14).fontColor(palette(this.paletteId).ink).width('100%')
        if (row.message) Text(row.message).fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
        if (inboxCanReceive(row)) {
          Row({ space: 8 }) {
            if (row.phase === 'pending') {
              UiChip({ label: '拒绝', viewId: 'reject_inbox_' + row.id,
                isEnabled: !this.working && !this.savedAwaitingReceipt, onTap: () => { void this.decide(row, false); } })
            }
            UiPrimaryButton({ label: this.workingTransferId === row.id ? '正在处理…' : '接收并保存',
              viewId: 'accept_inbox_' + row.id, isEnabled: !this.working && !this.savedAwaitingReceipt,
              onTap: () => { void this.decide(row, true); } })
          }.width('100%').justifyContent(FlexAlign.End)
        }
      }.width('100%').alignItems(HorizontalAlign.Start)
    }
  }

  build() {
    Column({ space: 10 }) {
      Row({ space: 10 }) {
        UiIconButton({ label: '←', viewId: 'file_inbox_back', onTap: () => this.onExit() }).accessibilityText('返回')
        Column() {
          UiPageHead({ title: '文件收件箱', viewId: 'file_inbox' }) {
            UiIconButton({ symbol: 'arrow_clockwise', viewId: 'refresh_file_inbox', isEnabled: !this.working,
              onTap: () => { void this.refresh(); } }).accessibilityText('刷新收件箱')
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      }.width('100%')
      if (this.status || this.savedAwaitingReceipt) {
        UiCard({ viewId: 'file_inbox_status' }) {
          Column({ space: 8 }) {
            if (this.savedAwaitingReceipt) {
              Text('文件已保存在本机。').id('file_inbox_local_saved')
                .fontSize(14).fontWeight(FontWeight.Medium).fontColor(palette(this.paletteId).ink).width('100%')
            }
            Text(this.status || '主机回执待确认。').id('file_inbox_status')
              .fontSize(14).fontColor(palette(this.paletteId).ink).width('100%')
            if (this.savedAwaitingReceipt && this.ready) {
              UiChip({ label: '重试发送回执', viewId: 'retry_inbox_receipt',
                isEnabled: !this.working && !!this.receiverKey, onTap: () => { void this.retryReceipt(); } })
            }
          }.width('100%').alignItems(HorizontalAlign.Start)
        }
      }
      if (!this.ready && this.working) {
        Row({ space: 8 }) {
          LoadingProgress().width(18).height(18).color(palette(this.paletteId).accent)
          Text('正在读取收件箱…').fontSize(14).fontColor(palette(this.paletteId).muted)
        }.width('100%').layoutWeight(1).justifyContent(FlexAlign.Center)
      } else if (this.ready && this.rows.length === 0) {
        Text('暂无主机投递的文件。').id('file_inbox_empty').fontSize(15).fontColor(palette(this.paletteId).muted)
          .width('100%').layoutWeight(1).textAlign(TextAlign.Center)
      } else {
        List({ space: 8 }) {
          if (this.rows.some(row => inboxCanReceive(row))) {
            ListItem() { UiSectionHead({ title: '待接收' }) }
          }
          ForEach(this.rows.filter(row => inboxCanReceive(row)), (row: InboxTransfer) => {
            ListItem() { this.transferCard(row) }
          }, (row: InboxTransfer) => row.id + ':' + row.phase)
          if (this.rows.some(row => !inboxCanReceive(row))) {
            ListItem() { UiSectionHead({ title: '投递记录' }) }
          }
          ForEach(this.rows.filter(row => !inboxCanReceive(row)), (row: InboxTransfer) => {
            ListItem() { this.transferCard(row) }
          }, (row: InboxTransfer) => row.id + ':' + row.phase)
        }.width('100%').layoutWeight(1)
      }
    }.width('100%').height('100%').constraintSize({ maxWidth: 760 }).alignItems(HorizontalAlign.Start)
      .padding({ left: 16, right: 16, top: 12, bottom: 8 }).id('file_inbox_page')
  }
}
