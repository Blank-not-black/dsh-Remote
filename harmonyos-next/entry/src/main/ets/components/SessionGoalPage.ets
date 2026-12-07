import { LengthMetrics } from '@kit.ArkUI';
import { GOAL_TEXT_LIMIT, GoalAction, GoalMutation, GoalPhase, GoalProjection, GoalWrite,
  canChangeGoal, goalOutcomeMatches } from '../services/SessionGoals';
import { PALETTE_KEY, palette } from '../services/Appearance';
import { UiChip, UiIconButton, UiPageHead } from './UiKit';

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

  @Builder
  private editForm() {
    Column({ space: 8 }) {
      Text(this.editor?.action === 'create' ? '目标内容' : '修改目标内容').fontSize(15).fontWeight(600)
        .fontColor(palette(this.paletteId).ink)
      TextArea({ text: this.draft, placeholder: '输入目标' }).id('goal_objective')
        .maxLength(GOAL_TEXT_LIMIT).constraintSize({ minHeight: 120, maxHeight: 210 })
        .enabled(!this.pending && !this.readOnly).onChange(value => this.draft = value)
      Row({ space: 8 }) {
        Button('取消').type(ButtonType.Normal).onClick(() => { this.editor = undefined; this.draft = ''; })
        Button(this.editor?.action === 'create' ? '创建目标' : '保存目标').id('submit_goal')
          .backgroundColor(palette(this.paletteId).accent)
          .enabled(!this.readOnly && !this.pending && !this.refreshing && this.editorInput() !== undefined &&
            canChangeGoal(this.projection, this.editorInput()!))
          .onClick(() => {
            const input = this.editorInput();
            if (input) this.onSubmit(input);
          })
      }.width('100%')
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  private confirmForm() {
    Column({ space: 8 }) {
      Text(this.confirmation?.action === 'clear' ? '清除当前目标？' : '将当前目标标为完成？')
        .id('goal_confirmation').fontSize(16).fontColor(palette(this.paletteId).ink)
      Row({ space: 8 }) {
        Button('取消').type(ButtonType.Normal).id('cancel_goal_action').onClick(() => this.confirmation = undefined)
        Button(this.confirmation?.action === 'clear' ? '确认清除' : '确认完成').id('confirm_goal_action')
          .enabled(!this.readOnly && !this.pending && !this.refreshing)
          .onClick(() => {
            const mutation = this.confirmation;
            this.confirmation = undefined;
            if (mutation) this.onSubmit(mutation);
          })
      }.width('100%')
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  private actions() {
    Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
      if (!this.projection?.goal) {
        Button('新建目标').id('create_goal').enabled(!this.pending && !this.refreshing)
          .onClick(() => this.beginEditor('create'))
      } else {
        if (this.projection?.goal?.phase === 'active') {
          Button('暂停').id('pause_goal').type(ButtonType.Normal).enabled(!this.pending && !this.refreshing)
            .onClick(() => this.change('pause'))
        }
        if (this.projection?.goal?.phase === 'paused' || this.projection?.goal?.phase === 'blocked') {
          Button('恢复').id('resume_goal').type(ButtonType.Normal).enabled(!this.pending && !this.refreshing)
            .onClick(() => this.change('resume'))
        }
        if (this.projection?.goal?.phase !== 'complete') {
          Button('修改').id('edit_goal').type(ButtonType.Normal).enabled(!this.pending && !this.refreshing)
            .onClick(() => this.beginEditor('edit'))
          Button('标为完成').id('complete_goal').type(ButtonType.Normal).enabled(!this.pending && !this.refreshing)
            .onClick(() => this.change('complete'))
        }
        Button('清除').id('clear_goal').type(ButtonType.Normal).enabled(!this.pending && !this.refreshing)
          .onClick(() => this.change('clear'))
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
                Button('已核对，恢复操作').id('release_goal').type(ButtonType.Normal).onClick(() => this.onRelease())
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
