import { PALETTE_KEY, palette } from '../services/Appearance';
import { DiagnosticSubmission } from '../services/Diagnostics';
import { DIAGNOSTIC_COLLECTOR, previewSubmission, submitDiagnostics } from '../services/DiagnosticFeedback';
import { diagnosticJournal } from '../services/DiagnosticJournal';
import { UiChip, UiGroup, UiGroupHead, UiPrimaryButton } from './UiKit';

@Component
export struct DiagnosticPanel {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @State private snapshot?: DiagnosticSubmission = undefined;
  @State private sending: boolean = false;
  @State private message: string = '';
  @State private confirmClear: boolean = false;
  onClear: () => void = () => {};

  private async send(): Promise<void> {
    const snapshot = this.snapshot;
    if (!snapshot || this.sending) return;
    this.sending = true;
    this.message = await submitDiagnostics(snapshot);
    this.snapshot = undefined;
    this.sending = false;
  }

  private clear(): void {
    this.snapshot = undefined;
    this.confirmClear = false;
    this.onClear();
    this.message = diagnosticJournal.clear() ? '本机诊断已清除。' : '已清除内存记录，无法确认缓存已删除。';
  }

  build() {
    Column() {
      UiGroupHead({ title: '连接与传输诊断', viewId: 'device_diagnostics' })
      UiGroup({ viewId: 'device_diagnostics_group' }) {
        Column({ space: 10 }) {
          Text('本机保留近 24 小时各主机的脱敏记录。无需连接电脑，预览后可选择提交给 DSH Remote 开发者。')
            .fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
          if (this.confirmClear) {
            Text('清除本机全部诊断记录？已提交的反馈不受影响。')
              .fontSize(13).fontColor(palette(this.paletteId).ink).width('100%')
            Row({ space: 8 }) {
              UiChip({ label: '取消', viewId: 'diagnostics_keep', onTap: () => { this.confirmClear = false; } })
              UiChip({ label: '确认清除', viewId: 'diagnostics_clear_confirm', onTap: () => this.clear() })
            }
          } else if (this.snapshot) {
            Text('用于排查连接和传输问题、统计故障。包含机型、系统与应用版本、时间、地址类别、操作、事件通道、阶段、耗时及错误码，不含地址、凭据、路径、输入或正文。反馈服务按来源 IP 限流并保存脱敏 IP。')
              .fontSize(13).fontColor(palette(this.paletteId).ink).width('100%')
            Text('直接提交至 ' + DIAGNOSTIC_COLLECTOR)
              .fontSize(12).fontColor(palette(this.paletteId).muted).width('100%')
            Scroll() {
              Text('type = bug\nappVersion = ' + this.snapshot.appVersion + '\nmessage = ' + this.snapshot.message)
                .id('diagnostic_submission_body').width('100%').fontSize(12).fontFamily('monospace')
                .wordBreak(WordBreak.BREAK_ALL)
                .fontColor(palette(this.paletteId).ink).copyOption(CopyOptions.LocalDevice)
            }.width('100%').height(240).align(Alignment.TopStart).padding(10)
              .backgroundColor(palette(this.paletteId).codeBg).borderRadius(8)
            UiPrimaryButton({ label: this.sending ? '正在提交…' : '确认提交以上诊断', viewId: 'diagnostics_send',
              isEnabled: !this.sending, onTap: () => { void this.send(); } }).width('100%')
            UiChip({ label: '关闭预览', viewId: 'diagnostics_cancel', isEnabled: !this.sending,
              onTap: () => { this.snapshot = undefined; } })
          } else {
            Flex({ wrap: FlexWrap.Wrap }) {
              UiChip({ label: '预览待提交诊断', viewId: 'diagnostics_review', onTap: () => {
                this.message = diagnosticJournal.available ? '' : '本机缓存不可用，仅显示当前可读记录。';
                this.snapshot = previewSubmission();
              } }).margin(4)
              UiChip({ label: '清除本机记录', viewId: 'diagnostics_clear',
                onTap: () => { this.confirmClear = true; } }).margin(4)
            }.width('100%')
          }
          if (this.message) {
            Text(this.message).id('diagnostic_submit_result').fontSize(13)
              .fontColor(palette(this.paletteId).muted).width('100%')
          }
        }.width('100%').alignItems(HorizontalAlign.Start).padding(14)
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
}
