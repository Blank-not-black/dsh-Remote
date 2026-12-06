import { Choice, PlanReview, PLAN_FEEDBACK_LIMIT, QuestionAnswer, planAnswer } from '../services/Interactions';
import { MarkdownView } from './MarkdownView';
import { PALETTE_KEY, palette } from '../services/Appearance';
import { UiChip } from './UiKit';

@Component
export struct PlanQuestion {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop review: PlanReview = { id: '', document: '', revisions: [] };
  @Prop prompt: string = '';
  @Prop busy: boolean = false;
  @Prop readOnly: boolean = false;
  @Prop combined: boolean = false;
  @Prop selected: string = '';
  onAnswer: (answer: QuestionAnswer) => void = () => {};
  @State private expanded: boolean = true;
  @State private feedback: string = '';
  @State private revision: string = '';

  aboutToAppear(): void {
    this.expanded = this.review.document.length <= 1200;
    if (this.review.revisions.length === 1) this.revision = this.review.revisions[0].label;
  }

  private choose(approve: boolean): void {
    if (!this.busy && !this.readOnly) {
      const answer = planAnswer(this.review, approve, this.revision, this.feedback);
      if (answer) this.onAnswer(answer);
    }
  }

  build() {
    Column({ space: 10 }) {
      if (this.prompt) {
        Text(this.prompt).fontSize(15).fontColor(palette(this.paletteId).ink).width('100%')
      }
      if (this.review.document.trim()) {
        Button(this.expanded ? '收起计划正文' : '查看计划正文').id('toggle_plan_body')
          .type(ButtonType.Normal).onClick(() => this.expanded = !this.expanded)
        if (this.expanded) {
          MarkdownView({ source: this.review.document, viewId: 'review_plan_' + this.review.id })
        }
      } else {
        Text('主机未提供计划正文。').fontSize(14).fontColor(palette(this.paletteId).muted).width('100%')
      }
      if (this.readOnly) {
        Text('该会话已归档，恢复会话后可答复。').fontSize(14).fontColor(palette(this.paletteId).muted).width('100%')
      } else {
        if (this.review.approve) {
          Button(this.combined ? '选择批准计划' : '批准计划').id('approve_plan').width('100%')
            .backgroundColor(palette(this.paletteId).accent).enabled(!this.busy).onClick(() => this.choose(true))
          if (this.review.approve.description) {
            Text(this.review.approve.description).fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
          }
        }
        if (this.review.revisions.length > 1) {
          ForEach(this.review.revisions, (choice: Choice) => {
            Column({ space: 4 }) {
              Button(choice.label).type(ButtonType.Normal).enabled(!this.busy)
                .backgroundColor(this.revision === choice.label ? palette(this.paletteId).bubble : palette(this.paletteId).surface)
                .fontColor(palette(this.paletteId).ink).width('100%').onClick(() => this.revision = choice.label)
              if (choice.description) {
                Text(choice.description).fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
              }
            }.width('100%')
          }, (choice: Choice) => choice.label)
        } else if (this.review.revisions[0]?.description) {
          Text(this.review.revisions[0].description).fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
        }
        TextArea({ text: this.feedback, placeholder: '希望计划如何调整…' })
          .id('plan_feedback').constraintSize({ minHeight: 66, maxHeight: 130 }).width('100%')
          .fontSize(15).fontColor(palette(this.paletteId).ink).placeholderColor(palette(this.paletteId).muted)
          .padding({ left: 14, right: 14, top: 10, bottom: 10 })
          .borderRadius(palette(this.paletteId).radius)
          .backgroundColor(palette(this.paletteId).surface)
          .border({ width: 1, color: palette(this.paletteId).line })
          .maxLength(PLAN_FEEDBACK_LIMIT).enabled(!this.busy).onChange(value => this.feedback = value)
        UiChip({ label: this.combined ? '选择继续完善' : '继续完善计划', viewId: 'plan_revise', current: this.combined,
          isEnabled: !this.busy && !!planAnswer(this.review, false, this.revision, this.feedback),
          onTap: () => this.choose(false) }).id('revise_plan').width('100%')
        if (this.combined && this.selected) {
          Text(this.selected + '，提交整组回答后生效。').fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
        }
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding(14)
      .backgroundColor(palette(this.paletteId).surface).borderRadius(palette(this.paletteId).radius).border({ width: 1, color: palette(this.paletteId).line })
  }
}
