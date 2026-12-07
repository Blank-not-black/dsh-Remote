import { Choice, PlanReview, Question, QuestionAnswer, planReview, validPlanAnswers } from '../services/Interactions';
import { PlanQuestion } from './PlanQuestion';
import { PALETTE_KEY, palette } from '../services/Appearance';
import { UiChip } from './UiKit';

@Component
export struct QuestionForm {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop questions: Question[] = [];
  @Prop busy: boolean = false;
  @Prop planReadOnly: boolean = false;
  onSubmit: (answers: QuestionAnswer[]) => void = () => {};
  @State private answers: QuestionAnswer[] = [];

  private selected(id: string, label: string): boolean {
    return this.answers.find(item => item.id === id)?.selected.includes(label) === true;
  }

  private change(question: Question, selection?: string, text?: string): void {
    const current = this.answers.find(item => item.id === question.id);
    let selected = current?.selected ?? [];
    if (selection !== undefined) {
      if (selected.includes(selection)) selected = selected.filter(item => item !== selection);
      else selected = question.multiSelect ? [...selected, selection] : [selection];
    }
    const custom = text ?? current?.custom;
    const answer: QuestionAnswer = { id: question.id, selected: selected, custom: custom };
    this.answers = [...this.answers.filter(item => item.id !== question.id), answer];
  }

  private result(): QuestionAnswer[] {
    return this.questions.map((question: Question): QuestionAnswer => {
      const draft = this.answers.find(item => item.id === question.id);
      const selected = (draft?.selected ?? []).filter(label => Array.isArray(question.options) &&
        question.options.some(option => option?.label === label));
      return { id: question.id, selected: question.multiSelect ? selected : selected.slice(0, 1),
        custom: draft?.custom?.trim() || undefined };
    }).filter(item => item.selected.length > 0 || !!item.custom);
  }

  private isSinglePlan(): boolean {
    return this.questions.length === 1 && !!planReview(this.questions[0]);
  }

  private recordPlan(answer: QuestionAnswer): void {
    if (this.isSinglePlan()) this.onSubmit([answer]);
    else this.answers = [...this.answers.filter(item => item.id !== answer.id), answer];
  }

  private submitReady(): boolean {
    const result = this.result();
    return result.length > 0 && validPlanAnswers(this.questions, result);
  }

  private recordedPlan(review: PlanReview): string {
    const draft = this.answers.find(answer => answer.id === review.id);
    if (!draft) return '';
    return review.approve && draft.selected[0] === review.approve.label ? '已选择批准计划' : '已选择继续完善';
  }

  @Builder
  private planFields(review: PlanReview, prompt: string) {
    PlanQuestion({ review: review, prompt: prompt, busy: this.busy, readOnly: this.planReadOnly,
      combined: !this.isSinglePlan(), selected: this.recordedPlan(review),
      onAnswer: (answer: QuestionAnswer) => this.recordPlan(answer) })
  }

  build() {
    Column({ space: 12 }) {
      ForEach(this.questions, (question: Question) => {
        if (planReview(question)) {
          this.planFields(planReview(question) as PlanReview, question.question)
        } else {
          this.ordinaryFields(question)
        }
      }, (question: Question): string => question.id)
      if (!this.isSinglePlan()) {
        Button(this.busy ? '提交中…' : '提交回答').id('submit_question').backgroundColor(palette(this.paletteId).accent)
          .enabled(!this.busy && this.submitReady()).onClick(() => this.onSubmit(this.result()))
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  private ordinaryFields(question: Question) {
    Column({ space: 8 }) {
      if (question.header) {
        Text(question.header).fontSize(15).fontWeight(600).fontColor(palette(this.paletteId).ink)
      }
      Text(question.question).fontSize(15).fontColor(palette(this.paletteId).ink).width('100%')
      if (Array.isArray(question.options)) {
        ForEach(question.options.filter((option: Choice): boolean => typeof option?.label === 'string' && !!option.label),
          (option: Choice) => {
            Column({ space: 2 }) {
              UiChip({ label: option.label, viewId: 'question_option', current: this.selected(question.id, option.label),
                isEnabled: !this.busy, onTap: () => this.change(question, option.label) })
              if (option.description) {
                Text(option.description).fontSize(13).fontColor(palette(this.paletteId).muted)
              }
            }.alignItems(HorizontalAlign.Start).width('100%')
          }, (option: Choice): string => option.label)
      }
      TextArea({ text: this.answers.find(item => item.id === question.id)?.custom ?? '', placeholder: '自定义回答' })
        .constraintSize({ minHeight: 54, maxHeight: 120 }).enabled(!this.busy)
        .width('100%').fontSize(15).fontColor(palette(this.paletteId).ink)
        .placeholderColor(palette(this.paletteId).muted)
        .padding({ left: 14, right: 14, top: 10, bottom: 10 })
        .borderRadius(palette(this.paletteId).radius)
        .backgroundColor(palette(this.paletteId).surface)
        .border({ width: 1, color: palette(this.paletteId).line })
        .onChange((value: string): void => this.change(question, undefined, value))
    }.width('100%').alignItems(HorizontalAlign.Start).padding(12).backgroundColor(palette(this.paletteId).surface).borderRadius(palette(this.paletteId).radius).border({ width: 1, color: palette(this.paletteId).line })
  }
}
