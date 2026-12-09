import { LengthMetrics } from '@kit.ArkUI';
import { GOAL_TEXT_LIMIT, GoalAction, GoalMutation, GoalPhase, GoalProjection, GoalWrite,
  canChangeGoal, goalOutcomeMatches } from '../services/SessionGoals';
import { CONTROL_HEIGHT, FONT, PALETTE_KEY, SPACE, palette } from '../services/Appearance';
import { UiChip, UiIconButton, UiPageHead, UiPrimaryButton } from './UiKit';

function phaseLabel(phase: GoalPhase): string {
  switch (phase) {
    case 'active': return '进行中';
    case 'paused': return '已暂停';
    case 'blocked': return '受阻';
    case 'complete': return '已完成';
  }
}

@Component
export struct SessionGoalPage {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop @Watch('observeEditor') projection?: GoalProjection = undefined;
  @Prop pending?: GoalWrite = undefined;
  @Prop readOnly: boolean = false;
  @Prop refreshing: boolean = false;
  @Prop message: string = '';
  onExit: () => void = () => {};
  onRefresh: () => void = () => {};
  onRelease: () => void = () => {};
  onSubmit: (action: GoalMutation) => void = () => {};
  @State private editor?: GoalMutation = undefined;
  @State private draft: string = '';
  @State private confirmation?: GoalMutation = undefined;

  private propose(action: GoalAction): GoalMutation {
    const goal = this.projection?.goal;
    return { action: action, ref: goal ? { id: goal.id, revision: goal.revision } : undefined };
  }

  private editorInput(): GoalMutation | undefined {
    if (!this.editor) return undefined;
    return { action: this.editor.action, ref: this.editor.ref, objective: this.draft.trim() };
  }

  private observeEditor(): void {
    const input = this.editorInput();
    if (input && goalOutcomeMatches(this.projection, input)) {
      this.editor = undefined;
      this.draft = '';
    }
  }

  private beginEditor(action: GoalAction): void {
    if (this.readOnly || this.pending || this.refreshing) return;
    this.confirmation = undefined;
    this.editor = this.propose(action);
    this.draft = action === 'edit' ? this.projection?.goal?.objective ?? '' : '';
  }

  private change(action: GoalAction): void {
    const mutation = this.propose(action);
    if (this.readOnly || this.pending || this.refreshing || !canChangeGoal(this.projection, mutation)) return;
    if (action === 'complete' || action === 'clear') {
      this.editor = undefined;
      this.confirmation = mutation;
    } else {
      this.onSubmit(mutation);
    }
  }

  // 行内危险 chip（清除）：UiChip 的字色固定 accentText、没有 tone 参数，这里按 .mini-btn 的
  // 同一套尺寸自绘 errorSoft 底 + errorLine 描边 + error 字，只在本页用，不改共享 UiKit。
  // 1px 描边必须画在外层容器：内层 Button 同时设 border + borderRadius 时，外层 clip(true)
  // 会在四个圆角处把描边裁断（docs/harmonyos-ui-parity.md §4.5）。
  @Builder
  private dangerChip(label: () => string, controlId: string, isEnabled: () => boolean, action: () => void) {
    Column() {
      Button(label())
        .type(ButtonType.Normal)
        .height('100%')
        .padding({ left: SPACE.md, right: SPACE.md })
        .backgroundColor(Color.Transparent)
        .fontSize(FONT.button)
        .fontWeight(FontWeight.Medium)
        .fontColor(palette(this.paletteId).error)
        .enabled(isEnabled())
        .id(controlId)
        .onClick(action)
    }
    .height(CONTROL_HEIGHT.mini)
    .backgroundColor(palette(this.paletteId).errorSoft)
    .border({ width: 1, color: palette(this.paletteId).errorLine })
    .borderRadius(9)
    .clip(true)
    .opacity(isEnabled() ? 1 : 0.45)
  }

  @Builder
  private editForm() {
    Column({ space: SPACE.md }) {
      Text(this.editor?.action === 'create' ? '目标内容' : '修改目标内容').fontSize(FONT.title).fontWeight(600)
        .fontColor(palette(this.paletteId).ink).width('100%')
      TextArea({ text: this.draft, placeholder: '输入目标' }).id('goal_objective')
        .maxLength(GOAL_TEXT_LIMIT).constraintSize({ minHeight: 120, maxHeight: 210 })
        .fontSize(FONT.title).fontColor(palette(this.paletteId).ink)
        .placeholderColor(palette(this.paletteId).muted)
        .padding({ left: SPACE.lg, right: SPACE.lg, top: SPACE.md, bottom: SPACE.md })
        .backgroundColor(palette(this.paletteId).bg2)
        .border({ width: 1, color: palette(this.paletteId).line })
        .borderRadius(12)
        .enabled(!this.pending && !this.readOnly).onChange(value => this.draft = value)
      Row({ space: SPACE.sm }) {
        UiChip({ label: '取消', viewId: 'goal_edit_cancel', onTap: () => { this.editor = undefined; this.draft = ''; } })
        UiPrimaryButton({ label: this.editor?.action === 'create' ? '创建目标' : '保存目标', viewId: 'goal_submit',
          isEnabled: !this.readOnly && !this.pending && !this.refreshing && this.editorInput() !== undefined &&
            canChangeGoal(this.projection, this.editorInput()!),
          onTap: () => {
            const input = this.editorInput();
            if (input) this.onSubmit(input);
          } }).id('submit_goal').layoutWeight(1)
      }.width('100%').alignItems(VerticalAlign.Center)
    }
    .width('100%')
    .padding(SPACE.xl)
    .borderRadius(18)
    .backgroundColor(palette(this.paletteId).bg2)
    .border({ width: 1, color: palette(this.paletteId).line })
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  private confirmForm() {
    Column({ space: SPACE.md }) {
      Text(this.confirmation?.action === 'clear' ? '清除当前目标？' : '将当前目标标为完成？')
        .id('goal_confirmation').fontSize(FONT.title).fontWeight(600)
        .fontColor(palette(this.paletteId).ink).width('100%')
      Row({ space: SPACE.sm }) {
        UiChip({ label: '取消', viewId: 'goal_confirm_cancel',
          onTap: () => this.confirmation = undefined }).id('cancel_goal_action')
        UiPrimaryButton({ label: this.confirmation?.action === 'clear' ? '确认清除' : '确认完成', viewId: 'goal_confirm',
          isEnabled: !this.readOnly && !this.pending && !this.refreshing,
          onTap: () => {
            const mutation = this.confirmation;
            this.confirmation = undefined;
            if (mutation) this.onSubmit(mutation);
          } }).id('confirm_goal_action').layoutWeight(1)
      }.width('100%').alignItems(VerticalAlign.Center)
    }
    .width('100%')
    .padding(SPACE.xl)
    .borderRadius(18)
    .backgroundColor(palette(this.paletteId).bg2)
    .border({ width: 1, color: palette(this.paletteId).line })
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  private actions() {
    Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(SPACE.sm), cross: LengthMetrics.vp(SPACE.sm) } }) {
      if (!this.projection?.goal) {
        UiPrimaryButton({ label: '新建目标', viewId: 'goal_create', isEnabled: !this.pending && !this.refreshing,
          onTap: () => this.beginEditor('create') }).id('create_goal')
      } else {
        if (this.projection?.goal?.phase === 'active') {
          UiChip({ label: '暂停', viewId: 'goal_pause', isEnabled: !this.pending && !this.refreshing,
            onTap: () => this.change('pause') }).id('pause_goal')
        }
        if (this.projection?.goal?.phase === 'paused' || this.projection?.goal?.phase === 'blocked') {
          UiChip({ label: '恢复', viewId: 'goal_resume', isEnabled: !this.pending && !this.refreshing,
            onTap: () => this.change('resume') }).id('resume_goal')
        }
        if (this.projection?.goal?.phase !== 'complete') {
          UiChip({ label: '修改', viewId: 'goal_edit', isEnabled: !this.pending && !this.refreshing,
            onTap: () => this.beginEditor('edit') }).id('edit_goal')
          UiChip({ label: '标为完成', viewId: 'goal_complete', isEnabled: !this.pending && !this.refreshing,
            onTap: () => this.change('complete') }).id('complete_goal')
        }
        this.dangerChip(() => '清除', 'clear_goal', () => !this.pending && !this.refreshing,
          () => this.change('clear'))
      }
    }.width('100%')
  }

  build() {
    Column({ space: 14 }) {
      Row({ space: 10 }) {
        UiIconButton({ label: '←', viewId: 'goals_back', onTap: () => this.onExit() }).id('close_goals')
        Column() {
          UiPageHead({ title: '会话目标', subtitle: '查看与修改当前会话目标', viewId: 'goals' }) {
            UiChip({ label: this.refreshing ? '刷新中…' : '刷新', viewId: 'goals_refresh',
              isEnabled: !this.refreshing && this.pending?.state !== 'sending' && this.pending?.state !== 'checking',
              onTap: () => this.onRefresh() }).id('refresh_goal')
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      }.width('100%').alignItems(VerticalAlign.Center)
      Scroll() {
        Column({ space: 12 }) {
          if (this.projection?.goal) {
            Text(phaseLabel(this.projection!.goal!.phase)).id('goal_phase').fontWeight(600)
              .fontColor(this.projection?.goal?.phase === 'blocked' ? palette(this.paletteId).error : palette(this.paletteId).muted)
            Text(this.projection?.goal?.objective).id('goal_current_objective').width('100%').fontSize(17)
              .fontColor(palette(this.paletteId).ink).copyOption(CopyOptions.LocalDevice)
            if (this.projection?.goal?.phase === 'blocked' && this.projection?.goal?.blockedReason) {
              Text(this.projection?.goal?.blockedReason).id('goal_blocked_reason').fontSize(14).fontColor(palette(this.paletteId).muted)
            }
          } else {
            Text(this.projection ? '当前没有目标。' : '主机暂未返回目标状态。').id('goal_empty')
              .fontSize(15).fontColor(palette(this.paletteId).muted)
          }
          if (this.message) {
            Text(this.message).id('goal_feedback').fontSize(14).fontColor(palette(this.paletteId).muted).width('100%')
          }
          if (this.pending) {
            if (this.pending?.state === 'unknown') {
              Text('操作结果待确认。请先刷新并核对主机目标。').id('goal_uncertain')
                .fontSize(14).fontColor(palette(this.paletteId).error)
              if (this.pending?.refreshed) {
                UiChip({ label: '已核对，恢复操作', viewId: 'goal_release', onTap: () => this.onRelease() })
                  .id('release_goal')
              }
            } else {
              Text('正在确认主机目标…').id('goal_pending').fontSize(14).fontColor(palette(this.paletteId).muted)
            }
            if (this.pending?.operationId) {
              Text('操作编号 ' + this.pending?.operationId).fontSize(12).fontColor(palette(this.paletteId).muted)
            }
          }
          if (!this.readOnly && this.projection) {
            if (this.confirmation) {
              this.confirmForm()
            } else if (this.editor) {
              this.editForm()
            } else {
              this.actions()
            }
          }
        }.width('100%').alignItems(HorizontalAlign.Start)
      }.width('100%').layoutWeight(1)
    }.width('100%').height('100%').padding(18).constraintSize({ maxWidth: 760 })
  }
}
