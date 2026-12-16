import { Gateway, GatewayError } from '../services/Gateway';
import { OPERATION_NO_RESEND_TEXT, OPERATION_STORAGE_TEXT, OPERATION_UNCERTAIN_TEXT, OPERATION_UNSUPPORTED_TEXT,
  OperationOutcome, OperationReceipt, operationAgeLabel, operationMethodLabel, operationPhaseLabel,
  operationQueryable, restorableOperationReceipts } from '../services/OperationReceipts';
import { PALETTE_KEY, palette } from '../services/Appearance';import { UiChip, UiGroup, UiGroupHead, UiIconButton, UiPageHead, UiPrimaryButton } from './UiKit';

// 操作回执列表 + 详情：只展示本机已保存的「发送消息 / 新建会话」回执，
// 结果不明时只允许按原操作编号 GET 查询或结束跟踪，页面里没有任何重发入口。
@Component
export struct OperationReceiptsPage {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  gateway?: Gateway;
  hostId: string = '';
  @Prop records: OperationReceipt[] = [];
  @Prop @Watch('focus') focusId: string = '';
  @Prop @Watch('back') backSignal: number = 0;
  onExit: () => void = () => {};
  onQuery: (row: OperationReceipt) => Promise<OperationOutcome> = async () => {
    return { phase: 'unknown', detail: '无法查询这台主机的操作回执。' };
  };
  onDismiss: (row: OperationReceipt) => void = () => {};
  @State private selected: string = '';
  @State private querying: string = '';
  @State private busy: boolean = false;
  @State private feedback: string = '';
  @State private feedbackError: boolean = false;
  @State private problem: string = '';
  private mounted: boolean = false;

  aboutToAppear(): void {
    this.mounted = true;
    this.focus();
  }

  aboutToDisappear(): void {
    this.mounted = false;
    this.busy = false;
    this.querying = '';
  }

  private focus(): void {
    if (this.focusId === '' || !this.mounted) return;
    if (this.records.some((row: OperationReceipt): boolean => row.id === this.focusId)) this.selected = this.focusId;
  }

  private back(): void {
    if (this.busy) return;
    if (this.selected !== '') {
      this.selected = '';
      this.feedback = '';
      this.feedbackError = false;
      this.problem = '';
      return;
    }
    this.onExit();
  }

  private supportsQuery(): boolean {
    return this.gateway !== undefined && this.gateway.supportsOperations;
  }

  private canQuery(row: OperationReceipt): boolean {
    return this.supportsQuery() && row.hostId === this.hostId && operationQueryable(row) &&
      !this.busy && this.querying === '';
  }

  private canDismiss(row: OperationReceipt): boolean {
    return row.phase === 'unknown' && row.hostId === this.hostId && !this.busy;
  }

  private uncertainRows(): OperationReceipt[] {
    return this.records.filter((row: OperationReceipt): boolean => row.phase === 'pending' || row.phase === 'unknown');
  }

  private closedRows(): OperationReceipt[] {
    return this.records.filter((row: OperationReceipt): boolean => row.phase === 'completed' || row.phase === 'failed');
  }

  private outcomeText(outcome: OperationOutcome): string {
    if (outcome.phase === 'completed') return '主机确认这笔操作已完成。';
    if (outcome.phase === 'failed') return '主机明确拒绝或未执行这笔操作，不会重发。';
    if (outcome.phase === 'pending') return '主机仍在处理这笔操作，请稍后再查询。';
    if (outcome.receiptMissing === true) return '网关找不到这笔操作的回执，请先核对会话再决定。';
    return OPERATION_UNCERTAIN_TEXT;
  }

  private explain(error: Object): string {
    if (error instanceof GatewayError) {
      if (error.code === 'operations/unsupported') return OPERATION_UNSUPPORTED_TEXT;
      return error.message;
    }
    return '暂时无法查询操作回执，请检查网络后重试。';
  }

  private async query(row: OperationReceipt): Promise<void> {
    if (!this.canQuery(row) || !this.gateway) return;
    this.querying = row.id;
    this.feedback = '';
    this.feedbackError = false;
    this.problem = '';
    try {
      const outcome = await this.onQuery(row);
      if (!this.mounted) return;
      this.feedback = this.outcomeText(outcome);
      this.feedbackError = outcome.phase === 'failed';
    } catch (error) {
      if (this.mounted) this.problem = this.explain(error as Error);
    } finally {
      if (this.mounted) this.querying = '';
    }
  }

  private async queryPending(): Promise<void> {
    if (!this.supportsQuery() || this.busy) return;
    const rows = restorableOperationReceipts(this.records);
    if (rows.length === 0) {
      this.feedback = '没有待确认的操作。';
      return;
    }
    this.busy = true;
    this.feedback = '';
    this.feedbackError = false;
    this.problem = '';
    let completed = 0;
    let failed = 0;
    let unknown = 0;
    for (const row of rows) {
      if (!this.mounted) break;
      try {
        const outcome = await this.onQuery(row);
        if (outcome.phase === 'completed') completed++;
        else if (outcome.phase === 'failed') failed++;
        else unknown++;
      } catch (error) {
        if (!this.mounted) break;
        this.problem = this.explain(error as Error);
        break;
      }
    }
    if (!this.mounted) return;
    this.busy = false;
    if (this.problem === '') {
      this.feedback = '已查询 ' + rows.length + ' 笔：完成 ' + completed + '，明确失败 ' + failed + '，仍未确认 ' + unknown + '。';
    }
  }

  private dismiss(row: OperationReceipt): void {
    if (!this.canDismiss(row)) return;
    this.selected = '';
    this.feedback = '已结束跟踪。请以会话内容为准，不会自动重发。';
    this.feedbackError = false;
    this.onDismiss(row);
  }

  @Builder
  private header() {
    Row({ space: 10 }) {
      UiIconButton({ label: '←', viewId: 'operation_receipts_back', onTap: () => this.back() })
        .id('operation_receipts_back')
      Column() {
        UiPageHead({ title: '操作回执', subtitle: '发送消息与新建会话的操作编号', viewId: 'operation_receipts' }) {
          UiChip({ label: '查询未确认', viewId: 'operation_receipts_query_pending',
            isEnabled: this.supportsQuery() && !this.busy && this.uncertainRows().length > 0,
            onTap: () => { void this.queryPending(); } }).id('operation_receipts_query_pending')
        }
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
    }.width('100%').alignItems(VerticalAlign.Center)
  }

  private phaseColor(row: OperationReceipt): ResourceColor {
    if (row.phase === 'completed') return palette(this.paletteId).success;
    if (row.phase === 'failed') return palette(this.paletteId).error;
    if (row.phase === 'pending') return palette(this.paletteId).accentText;
    return palette(this.paletteId).warning;
  }

  @Builder
  private receiptRow(row: OperationReceipt, first: boolean) {
    Column({ space: 3 }) {
      Row({ space: 8 }) {
        Text(operationMethodLabel(row.method)).fontSize(15).fontWeight(600)
          .fontColor(palette(this.paletteId).ink).layoutWeight(1).maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        Text(operationPhaseLabel(row.phase)).fontSize(11).fontWeight(500)
          .fontColor(this.phaseColor(row)).maxLines(1)
      }.width('100%').alignItems(VerticalAlign.Center)
      Text(row.sessionId !== '' ? '会话 ' + row.sessionId : '尚未创建会话').fontSize(12)
        .fontColor(palette(this.paletteId).muted).width('100%').maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
      Text(operationAgeLabel(row.createdAt) + ' · ' + row.id.slice(0, 8)).fontSize(11)
        .fontColor(palette(this.paletteId).textDisabled).width('100%').maxLines(1)
      if (row.phase === 'unknown') {
        Text('操作可能已生效，请先核对会话。').fontSize(11)
          .fontColor(palette(this.paletteId).warning).width('100%').maxLines(2)
      } else if (row.phase === 'failed' && row.lastError !== '') {
        Text(row.lastError).fontSize(11).fontColor(palette(this.paletteId).error)
          .width('100%').maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding({ left: 14, right: 14, top: 10, bottom: 10 })
    .border({ width: { top: first ? 0 : 1 }, color: palette(this.paletteId).line })
    .backgroundColor(this.selected === row.id ? palette(this.paletteId).panel2 : Color.Transparent)
    .id('operation_row_' + row.id)
    .onClick(() => {
      this.selected = row.id;
      this.feedback = '';
      this.feedbackError = false;
      this.problem = '';
    })
  }

  @Builder
  private list() {
    Column({ space: 12 }) {
      if (this.records.length === 0) {
        Text('本机还没有操作回执。发送消息或新建会话时会先记下操作编号。')
          .id('operation_receipts_empty').fontSize(13)
          .fontColor(palette(this.paletteId).muted).width('100%')
      }
      if (this.uncertainRows().length > 0) {
        Column({ space: 6 }) {
          UiGroupHead({ title: '待确认', viewId: 'operation_receipts_uncertain' })
          UiGroup({ viewId: 'operation_receipts_uncertain', translucent: true }) {
            ForEach(this.uncertainRows(), (row: OperationReceipt, index: number) => {
              this.receiptRow(row, index === 0)
            }, (row: OperationReceipt) => row.id)
          }
        }.width('100%').alignItems(HorizontalAlign.Start)
      }
      if (this.closedRows().length > 0) {
        Column({ space: 6 }) {
          UiGroupHead({ title: '已结束', viewId: 'operation_receipts_closed' })
          UiGroup({ viewId: 'operation_receipts_closed', translucent: true }) {
            ForEach(this.closedRows(), (row: OperationReceipt, index: number) => {
              this.receiptRow(row, index === 0)
            }, (row: OperationReceipt) => row.id)
          }
        }.width('100%').alignItems(HorizontalAlign.Start)
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  private detail(row: OperationReceipt) {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Text(operationMethodLabel(row.method) + ' · ' + operationPhaseLabel(row.phase))
          .id('operation_receipt_detail').fontSize(15).fontWeight(600)
          .fontColor(this.phaseColor(row)).layoutWeight(1)
          .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
        UiChip({ label: '收起', viewId: 'operation_receipt_close_detail', onTap: () => this.selected = '' })
          .id('operation_receipt_close_detail')
      }.width('100%').alignItems(VerticalAlign.Center)
      Text('操作编号 ' + row.id).fontSize(11).fontColor(palette(this.paletteId).muted)
        .width('100%').maxLines(2).copyOption(CopyOptions.LocalDevice)
      Text(row.sessionId !== '' ? '会话 ' + row.sessionId : '新建会话：尚未确定会话编号')
        .fontSize(12).fontColor(palette(this.paletteId).muted).width('100%').maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
      Text('发起 ' + operationAgeLabel(row.createdAt) + ' · 最近更新 ' + operationAgeLabel(row.updatedAt))
        .fontSize(11).fontColor(palette(this.paletteId).textDisabled).width('100%').maxLines(1)
      if (row.lastError !== '') {
        Text(row.lastError).id('operation_receipt_error').fontSize(12)
          .fontColor(row.phase === 'failed' ? palette(this.paletteId).error : palette(this.paletteId).muted)
          .width('100%').maxLines(4).textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      if (row.phase === 'unknown') {
        Text(OPERATION_UNCERTAIN_TEXT).id('operation_receipt_uncertain').fontSize(12)
          .fontColor(palette(this.paletteId).warning).width('100%')
      } else if (row.phase === 'pending') {
        Text('主机仍在处理这笔操作；查询只读取原操作编号。').fontSize(12)
          .fontColor(palette(this.paletteId).muted).width('100%')
      } else if (row.phase === 'completed') {
        Text('主机已确认完成，不会再次查询或重发。').fontSize(12)
          .fontColor(palette(this.paletteId).success).width('100%')
      } else {
        Text('主机明确拒绝或未执行这笔操作；如需重新发送，请自行核对后手动操作。').fontSize(12)
          .fontColor(palette(this.paletteId).error).width('100%')
      }
      if (row.hostId !== this.hostId) {
        Text('这笔回执属于另一台主机，切换到对应主机后才能查询。').fontSize(12)
          .fontColor(palette(this.paletteId).warning).width('100%')
      } else if (!this.supportsQuery()) {
        Text(OPERATION_UNSUPPORTED_TEXT).id('operation_receipts_unsupported').fontSize(12)
          .fontColor(palette(this.paletteId).muted).width('100%')
      }
      Row({ space: 8 }) {
        UiPrimaryButton({ label: this.querying === row.id ? '查询中…' : '查询原操作结果',
          viewId: 'query_operation_receipt', isEnabled: this.canQuery(row),
          onTap: () => { void this.query(row); } }).id('query_operation_receipt')
        if (row.phase === 'unknown') {
          UiChip({ label: '已核对，结束跟踪', viewId: 'dismiss_operation_receipt',
            isEnabled: this.canDismiss(row), onTap: () => this.dismiss(row) }).id('dismiss_operation_receipt')
        }
      }.width('100%').alignItems(VerticalAlign.Center)
      Text(OPERATION_NO_RESEND_TEXT).fontSize(11).fontColor(palette(this.paletteId).muted).width('100%')
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding(12)
    .borderRadius(12)
    .backgroundColor(palette(this.paletteId).bg2)
    .border({ width: 1, color: palette(this.paletteId).line })
    .id('operation_receipt_panel')
  }

  @Builder
  private notice() {
    Column({ space: 6 }) {
      Text(OPERATION_STORAGE_TEXT).fontSize(12).fontColor(palette(this.paletteId).muted).width('100%')
      if (!this.supportsQuery() && this.gateway !== undefined) {
        Text(OPERATION_UNSUPPORTED_TEXT).id('operation_receipts_unsupported_hint').fontSize(12)
          .fontColor(palette(this.paletteId).warning).width('100%')
      }
      if (this.feedback !== '') {
        Text(this.feedback).id('operation_receipts_feedback').fontSize(12)
          .fontColor(this.feedbackError ? palette(this.paletteId).error : palette(this.paletteId).success)
          .width('100%')
      }
      if (this.problem !== '') {
        Text(this.problem).id('operation_receipts_problem').fontSize(12)
          .fontColor(palette(this.paletteId).error).width('100%')
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  private selectedArea() {
    if (this.selected !== '') {
      ForEach(this.records.filter((row: OperationReceipt): boolean => row.id === this.selected),
        (row: OperationReceipt) => { this.detail(row) }, (row: OperationReceipt) => row.id)
    }
  }

  build() {
    Scroll() {
      Column({ space: 12 }) {
        this.header()
        this.notice()
        this.selectedArea()
        this.list()
      }.width('100%').constraintSize({ maxWidth: 680 })
        .padding({ left: 16, right: 16, top: 12, bottom: 24 })
        .alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%').align(Alignment.Top).id('operation_receipts_page')
  }
}
