import { i18n } from '@kit.LocalizationKit';
import { ScheduleChoice, ScheduleDraft, SchedulePatch, ScheduleTask, scheduleDraft, schedulePatch,
  scheduleRules, scheduleTargets } from '../services/HostSchedule';
import { PALETTE_KEY, palette } from '../services/Appearance';
import { UiChip, UiPrimaryButton, SkinSelectStyle } from './UiKit';

@Component
export struct ScheduleEditor {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop task?: ScheduleTask = undefined;
  @Prop sessions: ScheduleChoice[] = [];
  @Prop workspaces: ScheduleChoice[] = [];
  @Prop locked: boolean = false;
  onCancel: () => void = () => {};
  onSave: (patch: SchedulePatch) => void = () => {};
  @State private draft: ScheduleDraft = scheduleDraft('UTC');
  @State private problem: string = '';
  private baseline: ScheduleDraft = scheduleDraft('UTC');

  aboutToAppear(): void {
    let zone = 'UTC';
    try {
      zone = i18n.getTimeZone().getID() || zone;
    } catch {
      // UTC is available on all supported Hosts.
    }
    this.baseline = scheduleDraft(zone, this.task);
    this.draft = scheduleDraft(zone, this.task);
  }

  private choices(rows: ScheduleChoice[], value: string): ScheduleChoice[] {
    if (!value || rows.some(row => row.value === value)) return rows;
    return [{ value: value, label: value }, ...rows];
  }

  private timeHint(): string {
    switch (this.draft.kind) {
      case 'after': return '延迟秒数，例如 600';
      case 'every': return '间隔秒数，至少 60';
      case 'at': return '年-月-日 时:分，或带偏移的日期时间';
      case 'cron': return '五字段 Cron 表达式';
      case 'rrule': return 'DTSTART 与 RRULE 各占一行';
      default: return '本地时间，例如 09:30';
    }
  }

  private save(): void {
    try {
      const patch = schedulePatch(this.draft, this.baseline, this.task);
      if (Object.keys(patch).length) this.onSave(patch);
      else this.onCancel();
    } catch (error) {
      this.problem = error instanceof Error ? error.message : '请核对任务设置。';
    }
  }

  @Builder
  private choice(id: string, options: () => ScheduleChoice[], selected: () => string, change: (value: string) => void) {
    Select(options().map((row): SelectOption => ({ value: row.label })))
      .attributeModifier(new SkinSelectStyle(this.paletteId))
      .id(id).width('100%').selected(options().findIndex(row => row.value === selected()))
      .value(options().find(row => row.value === selected())?.label ?? '请选择')
      .enabled(!this.locked).onSelect(index => { const row = options()[index]; if (row) change(row.value); })
  }

  @Builder
  private label(value: string) {
    Text(value).fontWeight(600).fontColor(palette(this.paletteId).ink)
  }

  build() {
    Column({ space: 10 }) {
      this.label('名称')
      TextInput({ text: this.draft.title, placeholder: '任务名称' }).id('schedule_title').maxLength(120)
        .enabled(!this.locked).onChange(value => this.draft.title = value)
      this.label('任务内容')
      TextArea({ text: this.draft.prompt, placeholder: '输入交给 DSH 的任务' }).id('schedule_prompt')
        .height(104).enabled(!this.locked).onChange(value => this.draft.prompt = value)
      this.label('触发规则')
      this.choice('schedule_rule', () => this.choices(scheduleRules, this.draft.kind), () => this.draft.kind,
        value => {
          if (this.draft.kind !== value) {
            this.draft.kind = value;
            this.draft.time = value === this.baseline.kind ? this.baseline.time : '';
          }
        })
      if (this.draft.kind === 'rrule') {
        TextArea({ text: this.draft.time, placeholder: this.timeHint() }).id('schedule_rrule_time')
          .height(100).enabled(!this.locked).onChange(value => this.draft.time = value)
      } else {
        TextInput({ text: this.draft.time, placeholder: this.timeHint() }).id('schedule_time')
          .enabled(!this.locked).onChange(value => this.draft.time = value)
      }
      if (['at', 'daily', 'weekly', 'cron'].includes(this.draft.kind)) {
        this.label('IANA 时区')
        TextInput({ text: this.draft.zone, placeholder: 'Asia/Shanghai' }).id('schedule_zone')
          .maxLength(100).enabled(!this.locked).onChange(value => this.draft.zone = value)
      }
      if (this.draft.kind === 'weekly') {
        this.label('星期编号，周一为 1')
        TextInput({ text: this.draft.days, placeholder: '1,3,5' }).id('schedule_days')
          .maxLength(24).enabled(!this.locked).onChange(value => this.draft.days = value)
      }
      this.label('投递目标')
      this.choice('schedule_target', () => this.choices(scheduleTargets, this.draft.destination),
        () => this.draft.destination, value => this.draft.destination = value)
      if (this.draft.destination === 'session') {
        this.choice('schedule_session', () => this.choices(this.sessions, this.draft.sessionId),
          () => this.draft.sessionId, value => this.draft.sessionId = value)
      } else if (this.draft.destination === 'new' || this.draft.destination === 'new_once') {
        this.choice('schedule_workspace', () => this.choices(this.workspaces, this.draft.cwd),
          () => this.draft.cwd, value => this.draft.cwd = value)
      }
      if (this.problem) {
        Text(this.problem).fontSize(14).fontColor(palette(this.paletteId).error)
      }
      Row({ space: 8 }) {
        UiChip({ label: '取消', viewId: 'schedule_editor_cancel', isEnabled: !this.locked,
          onTap: () => this.onCancel() }).id('cancel_schedule_editor')
        UiPrimaryButton({ label: '保存到主机', viewId: 'schedule_editor_save', isEnabled: !this.locked,
          onTap: () => this.save() }).id('save_schedule').layoutWeight(1)
      }.width('100%')
    }.width('100%').alignItems(HorizontalAlign.Start).padding(14).backgroundColor(palette(this.paletteId).surface).borderRadius(palette(this.paletteId).radius).border({ width: 1, color: palette(this.paletteId).line })
  }
}
