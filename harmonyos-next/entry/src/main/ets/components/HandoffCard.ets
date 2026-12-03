import { HandoffPointer } from '../services/Handoff';

@Component
export struct HandoffCard {
  @Prop pointer: HandoffPointer = { sessionId: '', title: '', device: '', clientId: '', at: 0 };
  @Prop title: string = '';
  @Prop opening: boolean = false;
  onOpen: (pointer: HandoffPointer) => void = () => {};
  onDismiss: (pointer: HandoffPointer) => void = () => {};

  build() {
    Column({ space: 7 }) {
      Text('跨设备接续').fontSize(13).fontWeight(FontWeight.Medium).fontColor($r('app.color.muted'))
      Text(this.title).id('handoff_title').fontSize(17).fontWeight(FontWeight.Medium).fontColor($r('app.color.ink'))
        .width('100%').maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
      Text((this.pointer.device || '另一台设备') + ' · ' + new Date(this.pointer.at).toLocaleString())
        .id('handoff_source').fontSize(13).fontColor($r('app.color.muted')).width('100%').maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
      Row({ space: 8 }) {
        Button(this.opening ? '正在核对…' : '继续此会话').id('open_handoff').type(ButtonType.Normal)
          .backgroundColor($r('app.color.accent')).fontColor(Color.White).borderRadius(9).height(38).fontSize(14)
          .enabled(!this.opening).onClick(() => this.onOpen(this.pointer))
        Button('忽略').id('dismiss_handoff').type(ButtonType.Normal).borderRadius(9).height(38).fontSize(14)
          .enabled(!this.opening).onClick(() => this.onDismiss(this.pointer))
      }.width('100%')
    }.id('handoff_card').width('100%').alignItems(HorizontalAlign.Start).padding(13)
      .borderRadius(14).backgroundColor($r('app.color.bubble'))
  }
}
