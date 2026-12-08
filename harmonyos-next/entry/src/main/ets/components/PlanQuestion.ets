import { Choice, PlanReview, PLAN_FEEDBACK_LIMIT, QuestionAnswer, planAnswer } from '../services/Interactions';
import { MarkdownView } from './MarkdownView';
import { CONTROL_HEIGHT, FONT, PALETTE_KEY, SPACE, palette } from '../services/Appearance';
import { UiChip, UiPrimaryButton } from './UiKit';

// 选项行（提问选项与计划修订选项共用，docs/harmonyos-ui-parity.md §2.1 的「行」语言）：
// bg2 底 + 1px line、皮肤圆角、最小 48 高；左侧 18 圆环/对勾指示，标题 15/600、描述 12 muted。
// ForEach 在键值不变时会复用旧组件、不再把新的 @Prop 同步进来，所以调用方把「选中态/禁用态」
// 拼进 key；切换时重建这一行即可（行本身没有内部状态，重建代价可以忽略）。
@Component
export struct ChoiceRow {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop label: string = '';
  @Prop description: string = '';
  @Prop selected: boolean = false;
  @Prop isEnabled: boolean = true;
  @Prop controlId: string = '';
  onTap: () => void = () => {};

  build() {
    Row({ space: 10 }) {
      Column() {
        if (this.selected) {
          SymbolGlyph($r('sys.symbol.checkmark'))
            .fontSize(12)
            .fontColor([palette(this.paletteId).accentText])
        }
      }
      .width(18)
      .height(18)
      .borderRadius(9)
      .backgroundColor(this.selected ? palette(this.paletteId).accentSoft : Color.Transparent)
      .border({ width: 1, color: this.selected ? palette(this.paletteId).accent : palette(this.paletteId).line })
      .justifyContent(FlexAlign.Center)
      .alignItems(HorizontalAlign.Center)

      Column({ space: 2 }) {
        Text(this.label)
          .fontSize(FONT.title)
          .fontWeight(600)
          .fontColor(palette(this.paletteId).ink)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
        if (this.description !== '') {
          Text(this.description)
            .fontSize(FONT.meta)
            .fontColor(palette(this.paletteId).muted)
            .maxLines(3)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%')
        }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)
    }
    .width('100%')
    .constraintSize({ minHeight: 48 })
    .padding({ left: SPACE.md, right: SPACE.md, top: 10, bottom: 10 })
    .alignItems(VerticalAlign.Center)
    .borderRadius(12)
    .backgroundColor(palette(this.paletteId).bg2)
    .border({ width: 1, color: this.selected ? palette(this.paletteId).accentLine : palette(this.paletteId).line })
    .enabled(this.isEnabled)
    .opacity(this.isEnabled ? 1 : 0.5)
    .id(this.controlId)
    .accessibilityText(this.label)
    .accessibilitySelected(this.selected)
    .clickEffect({ level: ClickEffectLevel.LIGHT })
    .onClick(() => {
      if (this.isEnabled) this.onTap();
    })
  }
}

// 计划审批卡（workflow-v8）：整卡 surface + 1px line + 皮肤圆角，12×14 内边距；
// 头部 28×28 accentSoft 图标块 + 15/600 标题 + 状态 chip；「查看计划正文」是 32 高的次级 chip，
// 展开后的正文放在 codeBg 容器里（仍由 MarkdownView 渲染，保留 review_plan_<id>）；
// 批准是满宽主按钮，修订选项用 ChoiceRow 的行样式。
// 保留：toggle_plan_body、approve_plan、plan_feedback、revise_plan 与忙/只读/combined 规则。
@Component
export struct PlanQuestion {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop review: PlanReview = { id: '', document: '', revisions: [] };
  @Prop prompt: string = '';
  @Prop busy: boolean = false;
  @Prop readOnly: boolean = false;
  @Prop combined: boolean = false;
  @Prop @Watch('syncRecorded') selected: string = '';
  onAnswer: (answer: QuestionAnswer) => void = () => {};
  @State private expanded: boolean = true;
  @State private feedback: string = '';
  @State private revision: string = '';
  // combined 模式下点击选项只是把回答记到整组里（提交后生效），父级的 selected 又要穿过
  // QuestionForm 的 ForEach 才可能回到这里；本地镜像保证 chip/说明立即反映用户的选择。
  @State private recorded: string = '';

  aboutToAppear(): void {
    this.expanded = this.review.document.length <= 1200;
    if (this.review.revisions.length === 1) this.revision = this.review.revisions[0].label;
    this.recorded = this.selected;
  }

  private syncRecorded(): void {
    this.recorded = this.selected;
  }

  private choose(approve: boolean): void {
    if (!this.busy && !this.readOnly) {
      const answer = planAnswer(this.review, approve, this.revision, this.feedback);
      if (answer) {
        // 计划卡的「已提交」在 combined 模式下其实只是本地已记录，整组回答提交后才生效，
        // 所以 chip 用「已选择」，与下面 12sp 的生效条件说明保持一致。
        if (this.combined) this.recorded = approve ? '已选择批准计划' : '已选择继续完善';
        this.onAnswer(answer);
      }
    }
  }

  private statusLabel(): string {
    if (this.readOnly) return '只读';
    if (this.recorded !== '') return '已选择';
    return this.busy ? '提交中' : '待处理';
  }

  private statusColor(): ResourceColor {
    return this.readOnly ? palette(this.paletteId).muted : palette(this.paletteId).accentText;
  }

  private statusBackground(): ResourceColor {
    return this.readOnly ? palette(this.paletteId).bg2 : palette(this.paletteId).accentSoft;
  }

  private cardBorder(): ResourceColor {
    return this.recorded !== '' && !this.readOnly ? palette(this.paletteId).accentLine : palette(this.paletteId).line;
  }

  private toggleLabel(): string {
    return this.expanded ? '收起计划正文' : '查看计划正文';
  }

  private revisionId(choice: Choice): string {
    return 'plan_revision_' + this.review.id + '_' + choice.label;
  }

  private revisionKey(choice: Choice): string {
    return choice.label + ':' + String(this.revision === choice.label) + ':' + String(this.busy);
  }

  @Builder
  private cardHeader() {
    Row({ space: 10 }) {
      Column() {
        SymbolGlyph($r('sys.symbol.checkmark_clipboard'))
          .fontSize(16)
          .fontColor([palette(this.paletteId).accentText])
      }
      .width(28)
      .height(28)
      .borderRadius(8)
      .backgroundColor(palette(this.paletteId).accentSoft)
      .justifyContent(FlexAlign.Center)
      .alignItems(HorizontalAlign.Center)
      Text('计划审阅')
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
  private docToggle() {
    Row({ space: SPACE.xs }) {
      Text(this.toggleLabel())
        .fontSize(FONT.body)
        .fontWeight(FontWeight.Medium)
        .fontColor(palette(this.paletteId).accentText)
        .maxLines(1)
      SymbolGlyph($r('sys.symbol.chevron_right'))
        .fontSize(12)
        .fontColor([palette(this.paletteId).accentText])
        .rotate({ angle: this.expanded ? 90 : 0 })
    }
    .constraintSize({ minHeight: CONTROL_HEIGHT.mini })
    .padding({ left: 10, right: 10 })
    .alignItems(VerticalAlign.Center)
    .borderRadius(9)
    .backgroundColor(palette(this.paletteId).bg2)
    .border({ width: 1, color: palette(this.paletteId).line })
    .id('toggle_plan_body')
    .accessibilityText(this.toggleLabel())
    .accessibilitySelected(this.expanded)
    .clickEffect({ level: ClickEffectLevel.LIGHT })
    .onClick(() => {
      this.expanded = !this.expanded;
    })
  }

  @Builder
  private docBody() {
    Column() {
      MarkdownView({ source: this.review.document, viewId: 'review_plan_' + this.review.id })
    }
    .width('100%')
    .padding(SPACE.md)
    .borderRadius(12)
    .backgroundColor(palette(this.paletteId).codeBg)
    .border({ width: 1, color: palette(this.paletteId).line })
  }

  @Builder
  private actions() {
    Column({ space: SPACE.sm }) {
      if (this.review.approve) {
        UiPrimaryButton({ label: this.combined ? '选择批准计划' : '批准计划', viewId: 'approve_plan',
          isEnabled: !this.busy, onTap: () => this.choose(true) }).id('approve_plan').width('100%')
        if (this.review.approve.description) {
          Text(this.review.approve.description)
            .fontSize(FONT.meta)
            .fontColor(palette(this.paletteId).muted)
            .width('100%')
        }
      }
      if (this.review.revisions.length > 1) {
        Column({ space: SPACE.sm }) {
          ForEach(this.review.revisions, (choice: Choice) => {
            ChoiceRow({ label: choice.label, description: choice.description ?? '',
              selected: this.revision === choice.label, isEnabled: !this.busy,
              controlId: this.revisionId(choice),
              onTap: () => { this.revision = choice.label; } })
          }, (choice: Choice): string => this.revisionKey(choice))
        }
        .width('100%')
      } else if (this.review.revisions[0]?.description) {
        Text(this.review.revisions[0].description)
          .fontSize(FONT.meta)
          .fontColor(palette(this.paletteId).muted)
          .width('100%')
      }
      TextArea({ text: this.feedback, placeholder: '希望计划如何调整…' })
        .id('plan_feedback')
        .constraintSize({ minHeight: 66, maxHeight: 130 })
        .width('100%')
        .fontSize(FONT.title)
        .fontColor(palette(this.paletteId).ink)
        .placeholderColor(palette(this.paletteId).muted)
        .padding({ left: SPACE.md, right: SPACE.md, top: 10, bottom: 10 })
        .borderRadius(12)
        .backgroundColor(palette(this.paletteId).bg2)
        .border({ width: 1, color: palette(this.paletteId).line })
        .maxLength(PLAN_FEEDBACK_LIMIT)
        .enabled(!this.busy)
        .onChange((value: string): void => { this.feedback = value; })
      UiChip({ label: this.combined ? '选择继续完善' : '继续完善计划', viewId: 'plan_revise',
        current: this.combined,
        isEnabled: !this.busy && !!planAnswer(this.review, false, this.revision, this.feedback),
        onTap: () => this.choose(false) }).id('revise_plan').width('100%')
      if (this.combined && this.recorded !== '') {
        Text(this.recorded + '，提交整组回答后生效。')
          .fontSize(FONT.meta)
          .fontColor(palette(this.paletteId).muted)
          .width('100%')
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  build() {
    Column({ space: 10 }) {
      this.cardHeader()
      if (this.prompt) {
        Text(this.prompt)
          .fontSize(FONT.body)
          .fontColor(palette(this.paletteId).ink)
          .width('100%')
          .wordBreak(WordBreak.BREAK_WORD)
      }
      if (this.review.document.trim()) {
        this.docToggle()
        if (this.expanded) {
          this.docBody()
        }
      } else {
        Text('主机未提供计划正文。')
          .fontSize(FONT.meta)
          .fontColor(palette(this.paletteId).muted)
          .width('100%')
      }
      if (this.readOnly) {
        Text('该会话已归档，恢复会话后可答复。')
          .fontSize(FONT.meta)
          .fontColor(palette(this.paletteId).muted)
          .width('100%')
      } else {
        this.actions()
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding({ left: SPACE.lg, right: SPACE.lg, top: SPACE.md, bottom: SPACE.md })
    .borderRadius(palette(this.paletteId).radius)
    .backgroundColor(palette(this.paletteId).surface)
    .border({ width: 1, color: this.cardBorder() })
  }
}
