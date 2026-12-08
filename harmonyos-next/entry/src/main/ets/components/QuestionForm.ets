import { Choice, PlanReview, Question, QuestionAnswer, planReview, validPlanAnswers } from '../services/Interactions';
import { ChoiceRow, PlanQuestion } from './PlanQuestion';
import { FONT, PALETTE_KEY, SPACE, palette } from '../services/Appearance';
import { UiPrimaryButton } from './UiKit';

// 主机提问卡（workflow-v8）：整卡 surface + 1px line + 皮肤圆角、12×14 内边距；
// 头部 28×28 accentSoft 图标块 + 15/600 标题 + 状态 chip；问题描述 15 ink；
// 选项改成 bg2 + line 的行（18 圆环/对勾指示、最小 48 高），提交是满宽主按钮。
// 单选计划时这份卡就是 PlanQuestion 的计划审批卡；混合请求里它作为子卡嵌在提问卡内。
// 保留：submit_question、选项选中回调与多选/单选逻辑、busy 禁用、planReadOnly 交给计划卡。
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

  // 单问题时把 question.header 提升成卡标题，避免和卡内小节标题重复；多问题保留每节自己的 header。
  private headerTitle(): string {
    if (this.questions.length === 1) {
      const header = this.questions[0].header;
      if (typeof header === 'string' && header.trim() !== '') return header;
    }
    return '主机提问';
  }

  private statusLabel(): string {
    if (this.planReadOnly) return '只读';
    return this.busy ? '提交中' : '待处理';
  }

  private statusColor(): ResourceColor {
    return this.planReadOnly ? palette(this.paletteId).muted : palette(this.paletteId).accentText;
  }

  private statusBackground(): ResourceColor {
    return this.planReadOnly ? palette(this.paletteId).bg2 : palette(this.paletteId).accentSoft;
  }

  private cardBorder(): ResourceColor {
    if (this.planReadOnly || this.busy) return palette(this.paletteId).line;
    return palette(this.paletteId).accentLine;
  }

  // 原来每个选项都是同一个 UiChip id（ui_chip_question_option，重复）；沿用该前缀并补上问题 id 与
  // Host 的选项 label，既是稳定的唯一 id，也保留了原 id 的可检索前缀。
  private optionId(question: Question, option: Choice): string {
    return 'ui_chip_question_option_' + question.id + '_' + option.label;
  }

  // 选中态/忙态直接进 key：ForEach 对相同键值只复用旧组件，选择反馈必须靠重建这一行拿到。
  private optionKey(question: Question, option: Choice): string {
    return option.label + ':' + String(this.selected(question.id, option.label)) + ':' + String(this.busy);
  }

  private answerKey(question: Question): string {
    return JSON.stringify(this.answers.find(item => item.id === question.id)?.selected ?? []);
  }

  // 普通问题小节没有内部状态：选中项/忙态进 key，靠重建同步选项与输入框的禁用态；
  // 自定义回答不参与 key，否则每敲一个字都会重建 TextArea（焦点丢失）。
  // 计划卡自身带着展开/意见等内部状态，不能随 busy 重建，所以只用 question.id。
  private questionKey(question: Question): string {
    if (planReview(question)) return question.id;
    return question.id + ':' + String(this.busy) + ':' + this.answerKey(question);
  }

  @Builder
  private cardHeader() {
    Row({ space: 10 }) {
      Column() {
        SymbolGlyph($r('sys.symbol.questionmark_circle'))
          .fontSize(16)
          .fontColor([palette(this.paletteId).accentText])
      }
      .width(28)
      .height(28)
      .borderRadius(8)
      .backgroundColor(palette(this.paletteId).accentSoft)
      .justifyContent(FlexAlign.Center)
      .alignItems(HorizontalAlign.Center)
      Text(this.headerTitle())
        .fontSize(FONT.title)
        .fontWeight(600)
        .fontColor(palette(this.paletteId).ink)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1)
      Text(this.statusLabel())
        .fontSize(FONT.meta)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.statusColor())
        .padding({ left: SPACE.sm, right: SPACE.sm, top: 2, bottom: 2 })
        .borderRadius(999)
        .backgroundColor(this.statusBackground())
    }
    .width('100%')
    .alignItems(VerticalAlign.Center)
  }

  @Builder
  private planFields(review: PlanReview, prompt: string) {
    PlanQuestion({ review: review, prompt: prompt, busy: this.busy, readOnly: this.planReadOnly,
      combined: !this.isSinglePlan(), selected: this.recordedPlan(review),
      onAnswer: (answer: QuestionAnswer) => this.recordPlan(answer) })
  }

  @Builder
  private questionSection(question: Question) {
    Column({ space: SPACE.sm }) {
      if (this.questions.length > 1 && question.header && question.header.trim() !== '') {
        Text(question.header)
          .fontSize(FONT.title)
          .fontWeight(600)
          .fontColor(palette(this.paletteId).ink)
          .maxLines(2)
          .width('100%')
      }
      Text(question.question)
        .fontSize(FONT.title)
        .fontColor(palette(this.paletteId).ink)
        .width('100%')
        .wordBreak(WordBreak.BREAK_WORD)
      if (Array.isArray(question.options)) {
        Column({ space: SPACE.sm }) {
          ForEach(question.options.filter((option: Choice): boolean =>
            typeof option?.label === 'string' && !!option.label), (option: Choice) => {
            ChoiceRow({ label: option.label, description: option.description ?? '',
              selected: this.selected(question.id, option.label), isEnabled: !this.busy,
              controlId: this.optionId(question, option),
              onTap: () => this.change(question, option.label) })
          }, (option: Choice): string => this.optionKey(question, option))
        }
        .width('100%')
      }
      TextArea({ text: this.answers.find(item => item.id === question.id)?.custom ?? '', placeholder: '自定义回答' })
        .constraintSize({ minHeight: 54, maxHeight: 120 })
        .enabled(!this.busy)
        .width('100%')
        .fontSize(FONT.title)
        .fontColor(palette(this.paletteId).ink)
        .placeholderColor(palette(this.paletteId).muted)
        .padding({ left: SPACE.md, right: SPACE.md, top: 10, bottom: 10 })
        .borderRadius(12)
        .backgroundColor(palette(this.paletteId).bg2)
        .border({ width: 1, color: palette(this.paletteId).line })
        .onChange((value: string): void => this.change(question, undefined, value))
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  private submitArea() {
    Column({ space: SPACE.xs }) {
      if (this.planReadOnly) {
        Text('该会话已归档，恢复会话后可答复。')
          .fontSize(FONT.meta)
          .fontColor(palette(this.paletteId).muted)
          .width('100%')
      } else {
        UiPrimaryButton({ label: this.busy ? '提交中…' : '提交回答', viewId: 'submit_question',
          isEnabled: !this.busy && this.submitReady(), onTap: () => this.onSubmit(this.result()) })
          .id('submit_question')
          .width('100%')
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  build() {
    if (this.isSinglePlan()) {
      this.planFields(planReview(this.questions[0]) as PlanReview, this.questions[0].question)
    } else {
      Column({ space: SPACE.md }) {
        this.cardHeader()
        ForEach(this.questions, (question: Question) => {
          if (planReview(question)) {
            this.planFields(planReview(question) as PlanReview, question.question)
          } else {
            this.questionSection(question)
          }
        }, (question: Question): string => this.questionKey(question))
        this.submitArea()
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding({ left: SPACE.lg, right: SPACE.lg, top: SPACE.md, bottom: SPACE.md })
      .borderRadius(palette(this.paletteId).radius)
      .backgroundColor(palette(this.paletteId).surface)
      .border({ width: 1, color: this.cardBorder() })
    }
  }
}
