import { PALETTE_KEY, palette } from '../services/Appearance';
import { UiGroup, UiGroupHead, UiIconButton, UiPageHead, UiRow } from './UiKit';
export enum SessionAction {
  None,
  Rename,
  Stop,
  Archive,
  Restore,
  Pin,
  Unpin
}

@Component
export struct SessionActions {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop title: string = '';
  @Prop archived: boolean = false;
  @Prop canPin: boolean = false;
  @Prop pinned: boolean = false;
  @Prop busy: boolean = false;
  @Prop uncertain: boolean = false;
  @Prop receiptId: string = '';
  @Prop feedback: string = '';
  onClose: () => void = () => {};
  onSubmit: (action: SessionAction, title: string) => void = () => {};
  onVerified: () => void = () => {};
  @State private action: SessionAction = SessionAction.None;
  @State private newTitle: string = '';

  private choose(action: SessionAction): void {
    this.action = action;
    if (action === SessionAction.Rename) this.newTitle = this.title;
  }

  private confirmation(): string {
    switch (this.action) {
      case SessionAction.Stop: return '请求主机停止当前这轮运行？';
      case SessionAction.Archive: return '归档后，可在「已归档」中查看历史或恢复会话。';
      case SessionAction.Restore: return '将该会话移回日常会话列表？';
      case SessionAction.Pin: return '在主机上置顶此会话？';
      case SessionAction.Unpin: return '在主机上取消置顶此会话？';
      default: return '';
    }
  }

  private actionLabel(): string {
    switch (this.action) {
      case SessionAction.Rename: return '保存名称';
      case SessionAction.Stop: return '确认停止';
      case SessionAction.Archive: return '确认归档';
      case SessionAction.Restore: return '确认恢复';
      case SessionAction.Pin: return '确认置顶';
      case SessionAction.Unpin: return '确认取消置顶';
      default: return '';
    }
  }

  build() {
    Scroll() {
      Column({ space: 16 }) {
        Row({ space: 10 }) {
          UiIconButton({ label: '←', viewId: 'session_actions_back', isEnabled: !this.busy && !this.uncertain,
            onTap: () => this.onClose() })
          Column() {
            UiPageHead({ title: '会话操作', subtitle: this.title, viewId: 'session_actions' })
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        }.width('100%').alignItems(VerticalAlign.Center)
        if (this.feedback) {
          Text(this.feedback).fontSize(14).fontColor(palette(this.paletteId).error).width('100%')
        }
        if (this.uncertain) {
          if (this.receiptId) {
            Text('操作编号 ' + this.receiptId).fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
          }
          Button('返回会话核对').id('verify_session_action').onClick(() => this.onVerified())
        } else if (this.action === SessionAction.None) {
          Column() {
            UiGroupHead({ title: '会话操作', viewId: 'session_actions_group_head' })
            UiGroup({ viewId: 'session_actions_group' }) {
              if (this.archived) {
                UiRow({ controlId: 'action_restore', title: '恢复会话', description: '移回日常会话列表',
                  symbol: 'arrow_clockwise', first: true, onTap: () => this.choose(SessionAction.Restore) })
              } else {
                UiRow({ controlId: 'action_rename', title: '重命名', description: '修改会话标题',
                  symbol: 'square_and_pencil', first: true, onTap: () => this.choose(SessionAction.Rename) })
                UiRow({ controlId: 'action_stop', title: '停止本轮', description: '请求主机停止当前运行',
                  symbol: 'xmark', first: false, onTap: () => this.choose(SessionAction.Stop) })
                if (this.canPin) {
                  UiRow({ controlId: 'action_pin', title: this.pinned ? '取消置顶' : '置顶',
                    description: this.pinned ? '取消主机上的置顶标记' : '在主机上置顶此会话',
                    symbol: 'bolt', first: false,
                    onTap: () => this.choose(this.pinned ? SessionAction.Unpin : SessionAction.Pin) })
                }
                UiRow({ controlId: 'action_archive', title: '归档会话', description: '可在「已归档」中查看或恢复',
                  symbol: 'archivebox', first: false, onTap: () => this.choose(SessionAction.Archive) })
              }
            }
          }.width('100%').alignItems(HorizontalAlign.Start)
        } else {
          if (this.action === SessionAction.Rename) {
            TextInput({ text: this.newTitle, placeholder: '输入新的会话名称' })
              .id('action_title').maxLength(160).enabled(!this.busy).onChange(value => this.newTitle = value)
          } else {
            Text(this.confirmation()).fontSize(15).fontColor(palette(this.paletteId).ink).width('100%')
          }
          Row({ space: 8 }) {
            Button('取消').type(ButtonType.Normal).enabled(!this.busy).onClick(() => this.choose(SessionAction.None))
            Button(this.busy ? '正在提交…' : this.actionLabel()).id('confirm_session_action')
              .backgroundColor(palette(this.paletteId).accent)
              .enabled(!this.busy && (this.action !== SessionAction.Rename || !!this.newTitle.trim()))
              .onClick(() => this.onSubmit(this.action, this.newTitle.trim()))
          }.width('100%')
        }
      }.width('100%').constraintSize({ maxWidth: 560 }).alignItems(HorizontalAlign.Start).padding(20)
    }.width('100%').height('100%').align(Alignment.Top)
  }
}
