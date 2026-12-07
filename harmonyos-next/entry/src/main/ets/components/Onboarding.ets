import { ONBOARDING_STEPS, OnboardingRestartCopy, OnboardingStep } from '../services/Onboarding';
import { PALETTE_KEY, palette } from '../services/Appearance';
import { UiCard, UiChip, UiPrimaryButton } from './UiKit';

/**
 * In-context guide card for the HarmonyOS client.
 *
 * The card never sends messages, never starts a model call and never fills a feedback
 * form; it only navigates to existing controls and highlights the current one.
 * Heights stay bounded in the conversation so the composer and page title remain usable.
 * 版式对齐 Web `.session-card` / `.mini-btn` / `.btn.primary`。
 */

@Component
export struct OnboardingEntry {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop title: string = '';
  @Prop detail: string = '';
  onStart: () => void = () => {
  };

  build() {
    Row({ space: 10 }) {
      Column({ space: 4 }) {
        Text(this.title).id('onboarding_entry_title').width('100%').fontSize(15).fontWeight(600)
          .fontColor(palette(this.paletteId).accentText).textAlign(TextAlign.Start)
        Text(this.detail).width('100%').fontSize(12).fontColor(palette(this.paletteId).muted)
          .textAlign(TextAlign.Start).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      Text('›').fontSize(20).fontColor(palette(this.paletteId).muted)
    }.id('onboarding_entry').width('100%')
      .padding({ left: 13, right: 13, top: 12, bottom: 12 })
      .borderRadius(palette(this.paletteId).radius)
      .backgroundColor(palette(this.paletteId).surface)
      .border({ width: 1, color: palette(this.paletteId).line })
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
    Column({ space: 10 }) {
      Row({ space: 6 }) {
        Text('新手引导 · ' + (this.step + 1) + '/' + ONBOARDING_STEPS.length).layoutWeight(1).fontSize(12)
          .fontWeight(600).fontColor(palette(this.paletteId).accentText)
        UiChip({ label: this.folded ? '展开' : '收起', viewId: 'onboarding_fold_chip',
          onTap: () => this.onFold() }).id('onboarding_fold')
        UiChip({ label: '稍后继续', viewId: 'onboarding_pause_chip',
          onTap: () => this.onPause() }).id('onboarding_pause')
      }.width('100%').alignItems(VerticalAlign.Center)

      Text(this.current().title).id('onboarding_title').width('100%').fontSize(15).fontWeight(600)
        .fontColor(palette(this.paletteId).ink)

      if (!this.folded) {
        Text(this.current().body).id('onboarding_body').width('100%').fontSize(13)
          .fontColor(palette(this.paletteId).ink).wordBreak(WordBreak.BREAK_WORD)
        Text(this.notice || this.statusText).id('onboarding_status').width('100%').fontSize(12)
          .fontColor(this.notice ? palette(this.paletteId).error : palette(this.paletteId).muted)
          .wordBreak(WordBreak.BREAK_WORD)
        UiChip({ label: this.tipsOpen ? '收起操作说明' : '操作说明与遇到问题怎么办',
          viewId: 'onboarding_tips_chip', onTap: () => this.tipsOpen = !this.tipsOpen }).id('onboarding_tips')
        if (this.tipsOpen) {
          Column({ space: 4 }) {
            ForEach(this.current().tips, (tip: string, index: number) => {
              Text((index + 1) + '. ' + tip).id('onboarding_tip_' + index).width('100%').fontSize(12)
                .fontColor(palette(this.paletteId).muted).wordBreak(WordBreak.BREAK_WORD)
            }, (tip: string, index: number) => this.step + ':' + index)
          }.width('100%').alignItems(HorizontalAlign.Start)
        }
        UiChip({ label: this.current().action, viewId: 'onboarding_practice_chip',
          onTap: () => this.onPractice() }).id('onboarding_practice')
        Row({ space: 8 }) {
          if (this.step > 0) {
            UiChip({ label: '上一步', viewId: 'onboarding_back_chip',
              onTap: () => this.onBack() }).id('onboarding_back')
          }
          UiChip({ label: '先跳过这步', viewId: 'onboarding_skip_step_chip',
            onTap: () => this.onSkip() }).id('onboarding_skip_step')
          UiPrimaryButton({ label: this.nextLabel(), viewId: 'onboarding_next_primary',
            isEnabled: this.ready, onTap: () => this.onNext() }).id('onboarding_next').layoutWeight(1)
        }.width('100%').alignItems(VerticalAlign.Center)
        UiChip({ label: '跳过整个引导，以后在设置中查看', viewId: 'onboarding_skip_all_chip',
          onTap: () => this.onSkipAll() }).id('onboarding_skip_all').layoutWeight(1)
      }
    }.id('onboarding_card').width('100%').alignItems(HorizontalAlign.Start)
      .padding({ left: 13, right: 13, top: 12, bottom: 12 })
      .borderRadius(palette(this.paletteId).radius)
      .backgroundColor(palette(this.paletteId).surface)
      .border({ width: 1, color: palette(this.paletteId).line })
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
      Text('?').width(26).height(26).textAlign(TextAlign.Center).fontSize(15).fontWeight(700)
        .fontColor(palette(this.paletteId).accentText).backgroundColor(palette(this.paletteId).accentSoft)
        .borderRadius(13)
      Column({ space: 2 }) {
        Text(this.copy.name).fontSize(15).fontWeight(600).fontColor(palette(this.paletteId).ink)
        Text(this.copy.description).fontSize(12).fontColor(palette(this.paletteId).muted)
          .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      Text('›').fontSize(20).fontColor(palette(this.paletteId).muted)
    }.id('onboarding_restart').width('100%').padding({ left: 13, right: 13, top: 12, bottom: 12 })
      .borderRadius(palette(this.paletteId).radius)
      .backgroundColor(palette(this.paletteId).surface)
      .border({ width: 1, color: palette(this.paletteId).line })
      .onClick(() => this.onRestart())
  }
}
