import { UI_LANGUAGE, uiLabel } from '../services/UiLabels';
import { PALETTE_KEY, palette } from '../services/Appearance';
import { ChatOptions, PermissionOption, SavedPrompt } from '../services/ChatReview';
import { Gateway } from '../services/Gateway';
import { UiChip, UiSheet } from './UiKit';

@Component
export struct ChatPreferences {
  @StorageProp(UI_LANGUAGE) private uiLanguage: string = 'zh';
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  settings: ChatOptions = { enterSends: false, showTools: true, prompts: [] };
  onSave: (next: ChatOptions) => void = () => {};
  onInsert: (value: string) => void = () => {};
  onExit: () => void = () => {};
  @State private title: string = '';
  @State private body: string = '';
  @State private editing: number = -1;
  @State private prompts: SavedPrompt[] = [];
  @State private tools: boolean = true;
  @State private sends: boolean = false;

  aboutToAppear(): void {
    this.prompts = this.settings.prompts.slice();
    this.tools = this.settings.showTools;
    this.sends = this.settings.enterSends;
  }

  private update(): void {
    this.onSave({ enterSends: this.sends, showTools: this.tools, prompts: this.prompts.slice() });
  }

  private edit(index: number): void {
    this.editing = index;
    this.title = this.prompts[index]?.title ?? '';
    this.body = this.prompts[index]?.body ?? '';
  }

  private save(): void {
    if (this.editing < 0 || this.editing > this.prompts.length || this.editing >= 20 ||
      !this.title.trim() || !this.body.trim() || this.title.length > 20 || this.body.length > 2000) return;
    const next = this.prompts.slice();
    next[this.editing] = { title: this.title.trim(), body: this.body };
    this.prompts = next;
    this.edit(-1);
    this.update();
  }

  build() {
    UiSheet({ viewId: 'chat_preferences', title: this.editing === -1 ? '输入与显示' : '编辑提示词',
      onClose: this.onExit }) {
      Scroll() {
        Column({ space: 12 }) {
          if (this.editing === -1) {
            Row() {
              Text(uiLabel('回车发送', this.uiLanguage)).fontSize(15).fontColor(palette(this.paletteId).ink).layoutWeight(1)
              Toggle({ type: ToggleType.Switch, isOn: this.sends }).id('chat_enter_sends')
                .selectedColor(palette(this.paletteId).accent)
                .onChange(enabled => { this.sends = enabled; this.update(); })
            }.width('100%')
            Row() {
              Text(uiLabel('显示工具调用', this.uiLanguage)).fontSize(15).fontColor(palette(this.paletteId).ink).layoutWeight(1)
              Toggle({ type: ToggleType.Switch, isOn: this.tools }).id('chat_show_tools')
                .selectedColor(palette(this.paletteId).accent)
                .onChange(enabled => { this.tools = enabled; this.update(); })
            }.width('100%')
            Row() {
              Text(uiLabel('常用提示词', this.uiLanguage) + ' · ' + this.prompts.length + '/20').fontSize(15).fontWeight(600)
                .fontColor(palette(this.paletteId).ink).layoutWeight(1)
              UiChip({ label: '新增', viewId: 'chat_prompt_add', isEnabled: this.prompts.length < 20,
                onTap: () => this.edit(this.prompts.length) })
            }.width('100%')
            Text('仅保存在此设备的当前授权下。插入后仍可编辑，需手动发送。请勿保存密钥。')
              .fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
            ForEach(this.prompts, (item: SavedPrompt, index: number) => {
              Column({ space: 6 }) {
                Row({ space: 6 }) {
                  Text(item.title).fontSize(15).fontColor(palette(this.paletteId).ink).layoutWeight(1)
                    .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
                  UiChip({ label: '编辑', viewId: 'chat_prompt_edit_' + index, onTap: () => this.edit(index) })
                  UiChip({ label: '插入', viewId: 'chat_prompt_insert_' + index, current: true,
                    onTap: () => this.onInsert(item.body) })
                }.width('100%')
                Text(item.body).fontSize(13).fontColor(palette(this.paletteId).muted).maxLines(2)
                  .textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
              }.padding(12).backgroundColor(palette(this.paletteId).bg2).borderRadius(12)
            }, (item: SavedPrompt, index: number) => JSON.stringify([index, item.title, item.body]))
          } else {
            TextInput({ text: this.title, placeholder: uiLabel('名称，最多 20 字', this.uiLanguage) }).maxLength(20).id('chat_prompt_title')
              .backgroundColor(palette(this.paletteId).bg2).fontColor(palette(this.paletteId).ink)
              .onChange(text => { this.title = text; })
            TextArea({ text: this.body, placeholder: uiLabel('输入常用提示词', this.uiLanguage) }).height(138).maxLength(2000).id('chat_prompt_body')
              .backgroundColor(palette(this.paletteId).bg2).fontColor(palette(this.paletteId).ink)
              .onChange(text => { this.body = text; })
            Row({ space: 8 }) {
              if (this.editing < this.prompts.length) {
                UiChip({ label: '删除', viewId: 'chat_prompt_remove', onTap: () => {
                  this.prompts = this.prompts.filter((item: SavedPrompt, i: number) => i !== this.editing);
                  this.edit(-1);
                  this.update();
                } })
              }
              Blank()
              UiChip({ label: '取消', viewId: 'chat_prompt_cancel', onTap: () => this.edit(-1) })
              UiChip({ label: '保存', viewId: 'chat_prompt_save', current: true,
                isEnabled: !!this.title.trim() && !!this.body.trim(), onTap: () => this.save() })
            }.width('100%')
          }
        }.width('100%').padding(16)
      }.width('100%').layoutWeight(1)
    }
  }
}

@Component
export struct PermissionChooser {
  @StorageProp(UI_LANGUAGE) private uiLanguage: string = 'zh';
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  gateway?: Gateway;
  @Prop mode: string = '';
  onPick: (value: string) => void = () => {};
  onExit: () => void = () => {};
  @State private rows: PermissionOption[] = [];
  @State private status: string = '正在读取主机权限预设…';
  @State private selected: string = '';
  private mounted: boolean = false;

  aboutToAppear(): void {
    this.mounted = true;
    void this.load();
  }

  aboutToDisappear(): void {
    this.mounted = false;
  }

  private async load(): Promise<void> {
    if (!this.gateway) return;
    try {
      const rows = await this.gateway.permissions();
      if (!this.mounted) return;
      this.rows = rows;
      this.status = rows.length ? '' : '主机没有提供可选的权限预设。';
    } catch {
      if (this.mounted) this.status = '未能读取权限预设，请核对主机版本与连接。';
    }
  }

  build() {
    UiSheet({ viewId: 'permission_presets', title: '会话权限', onClose: this.onExit }) {
      Scroll() {
        Column({ space: 10 }) {
          Text(this.mode ? '当前模式 · ' + this.mode : '主机未提供当前模式').fontSize(14)
            .fontColor(palette(this.paletteId).muted).width('100%')
          if (this.status) {
            Text(this.status).fontSize(14).fontColor(palette(this.paletteId).muted).width('100%')
          }
          ForEach(this.rows, (item: PermissionOption) => {
            Column({ space: 8 }) {
              Row({ space: 6 }) {
                Text(item.name).fontColor(palette(this.paletteId).ink).fontSize(16).fontWeight(600).layoutWeight(1)
                UiChip({ label: item.value === this.mode ? '使用中' : '选择', viewId: 'permission_' + item.value,
                  isEnabled: item.value !== this.mode, current: this.selected === item.value || this.mode === item.value,
                  onTap: () => { this.selected = item.value; } })
              }.width('100%')
              Text(item.value + (item.description ? ' · ' + item.description : '')).width('100%')
                .fontColor(palette(this.paletteId).muted).fontSize(13)
              if (this.selected === item.value) {
                if (item.value === 'auto' || item.value === 'danger-full-access') {
                  Text('该模式可在沙箱外访问主机文件与网络，自动审查也可能放行有风险的操作。请确认信任当前会话。')
                    .fontSize(14).fontColor(palette(this.paletteId).ink).width('100%')
                }
                Row({ space: 8 }) {
                  UiChip({ label: '取消', viewId: 'permission_cancel', onTap: () => { this.selected = ''; } })
                  UiChip({ label: '确认切换', viewId: 'permission_apply', current: true, onTap: () => {
                    if (this.mounted && this.selected === item.value && item.value !== this.mode) this.onPick(item.value);
                  } })
                }.width('100%')
              }
            }.width('100%').padding(12).backgroundColor(palette(this.paletteId).bg2).borderRadius(12)
          }, (item: PermissionOption) => item.value)
        }.width('100%').padding(16)
      }.width('100%').layoutWeight(1)
    }
  }
}
