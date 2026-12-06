import { ONBOARDING_STEPS, OnboardingRestartCopy, OnboardingStep } from '../services/Onboarding';
import { PALETTE_KEY, palette } from '../services/Appearance';

/**
 * In-context guide card for the HarmonyOS client.
 *
 * The card never sends messages, never starts a model call and never fills a feedback
 * form; it only navigates to existing controls and highlights the current one.
 * Heights stay bounded in the conversation so the composer and page title remain usable.
 */

@Component
export struct OnboardingEntry {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop title: string = '';
  @Prop detail: string = '';
  onStart: () => void = () => {
  };

  build() {
    Button({ type: ButtonType.Normal }) {
      Column({ space: 4 }) {
        Text(this.title).id('onboarding_entry_title').width('100%').fontSize(15)
          .fontWeight(FontWeight.Medium).fontColor(palette(this.paletteId).accentText).textAlign(TextAlign.Start)
        Text(this.detail).width('100%').fontSize(12).fontColor(palette(this.paletteId).muted)
          .textAlign(TextAlign.Start)
      }.width('100%').alignItems(HorizontalAlign.Start).padding({ left: 14, right: 14, top: 12, bottom: 12 })
    }.id('onboarding_entry').width('100%').borderRadius(14).backgroundColor(palette(this.paletteId).bubble)
      .accessibilityText(this.title).onClick(() => this.onStart())
  }
}

@Component
export struct OnboardingCard {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop step: number = 0;
  @Prop folded: boolean = false;
  @Prop ready: boolean = false;
  @Prop statusText: string = '';
  @Prop notice: string = '';
  @State private tipsOpen: boolean = false;
  onFold: () => void = () => {
  };
  onPause: () => void = () => {
  };
  onPractice: () => void = () => {
  };
  onNext: () => void = () => {
  };
  onSkip: () => void = () => {
  };
  onBack: () => void = () => {
  };
  onSkipAll: () => void = () => {
  };

  private current(): OnboardingStep {
    const index = Math.min(Math.max(this.step, 0), ONBOARDING_STEPS.length - 1);
    return ONBOARDING_STEPS[index];
  }

  private nextLabel(): string {
    return this.step >= ONBOARDING_STEPS.length - 1 ? '完成引导' : '下一步';
  }

  build() {
    Column({ space: 8 }) {
      Row({ space: 6 }) {
        Text('新手引导 · ' + (this.step + 1) + '/' + ONBOARDING_STEPS.length).layoutWeight(1).fontSize(12)
          .fontWeight(FontWeight.Bold).fontColor(palette(this.paletteId).accentText)
        Button(this.folded ? '展开' : '收起').id('onboarding_fold').type(ButtonType.Normal).height(30).fontSize(12)
          .padding({ left: 8, right: 8 }).onClick(() => this.onFold())
        Button('稍后继续').id('onboarding_pause').type(ButtonType.Normal).height(30).fontSize(12)
          .padding({ left: 8, right: 8 }).onClick(() => this.onPause())
      }.width('100%')

      Text(this.current().title).id('onboarding_title').width('100%').fontSize(17).fontWeight(FontWeight.Medium)
        .fontColor(palette(this.paletteId).ink)

      if (!this.folded) {
        Text(this.current().body).id('onboarding_body').width('100%').fontSize(13)
          .fontColor(palette(this.paletteId).ink).wordBreak(WordBreak.BREAK_WORD)
        Text(this.notice || this.statusText).id('onboarding_status').width('100%').fontSize(12)
          .fontColor(this.notice ? $r('app.color.danger') : palette(this.paletteId).muted)
          .wordBreak(WordBreak.BREAK_WORD)
        Button(this.tipsOpen ? '收起操作说明' : '操作说明与遇到问题怎么办').id('onboarding_tips')
          .type(ButtonType.Normal).height(34).fontSize(13).onClick(() => this.tipsOpen = !this.tipsOpen)
        if (this.tipsOpen) {
          Column({ space: 4 }) {
            ForEach(this.current().tips, (tip: string, index: number) => {
              Text((index + 1) + '. ' + tip).id('onboarding_tip_' + index).width('100%').fontSize(12)
                .fontColor(palette(this.paletteId).muted).wordBreak(WordBreak.BREAK_WORD)
            }, (tip: string, index: number) => this.step + ':' + index)
          }.width('100%').alignItems(HorizontalAlign.Start)
        }
        Button(this.current().action).id('onboarding_practice').type(ButtonType.Normal).height(38).fontSize(13)
          .borderRadius(10).backgroundColor(palette(this.paletteId).bubble).fontColor(palette(this.paletteId).accentText)
          .onClick(() => this.onPractice())
        Row({ space: 6 }) {
          if (this.step > 0) {
            Button('上一步').id('onboarding_back').type(ButtonType.Normal).height(38).fontSize(13)
              .onClick(() => this.onBack())
          }
          Button('先跳过这步').id('onboarding_skip_step').type(ButtonType.Normal).height(38).fontSize(13)
            .onClick(() => this.onSkip())
          Button(this.nextLabel()).id('onboarding_next').height(38).fontSize(13)
            .backgroundColor(palette(this.paletteId).accent).enabled(this.ready).onClick(() => this.onNext())
        }.width('100%')
        Button('跳过整个引导，以后在设置中查看').id('onboarding_skip_all').type(ButtonType.Normal).height(34)
          .fontSize(12).fontColor(palette(this.paletteId).muted).onClick(() => this.onSkipAll())
      }
    }.id('onboarding_card').width('100%').alignItems(HorizontalAlign.Start).padding(12)
      .borderRadius(14).backgroundColor(palette(this.paletteId).surface)
      .border({ width: 1, color: palette(this.paletteId).bubble })
  }
}

/** Ordinary settings row, kept after completion/skip so the guide can be replayed. */
@Component
export struct OnboardingRestartRow {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop copy: OnboardingRestartCopy = { name: '新手引导', description: '' };
  onRestart: () => void = () => {
  };

  build() {
    Row({ space: 10 }) {
      Text('?').width(26).height(26).textAlign(TextAlign.Center).fontSize(15).fontWeight(FontWeight.Bold)
        .fontColor(palette(this.paletteId).accentText).backgroundColor(palette(this.paletteId).bubble).borderRadius(13)
      Column({ space: 2 }) {
        Text(this.copy.name).fontSize(15).fontColor(palette(this.paletteId).ink)
        Text(this.copy.description).fontSize(12).fontColor(palette(this.paletteId).muted)
          .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      Text('›').fontSize(22).fontColor(palette(this.paletteId).muted)
    }.id('onboarding_restart').width('100%').padding({ left: 12, right: 12, top: 10, bottom: 10 })
      .borderRadius(12).backgroundColor(palette(this.paletteId).surface).onClick(() => this.onRestart())
  }
}
