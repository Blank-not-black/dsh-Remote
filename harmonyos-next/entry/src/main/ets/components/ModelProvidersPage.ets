import { LengthMetrics } from '@kit.ArkUI';
import type { Connection } from '../services/ConnectionStore';
import { Gateway, GatewayError } from '../services/Gateway';
import {
  CredentialStateWire,
  DiscoverReplyWire,
  DiscoveredModelWire,
  MODEL_REASONING_LIMIT,
  ModelProviderDraft,
  ModelProviderRow,
  ProviderModel,
  ProviderModelEffort,
  discoverRequest,
  isHttpUrl,
  mergeDiscoveredModels,
  modelProviderDraft,
  namespaceRevision,
  planProviderSave,
  providerCredentialRefs,
  readDiscoveredModels,
  readProviderCatalog,
  withSavedDraft
} from '../services/ModelProviderSettings';
import { CONTROL_HEIGHT, FONT, PALETTE_KEY, SPACE, palette } from '../services/Appearance';
import { UiChip, UiGroup, UiGroupHead, UiIconButton, UiPageHead, UiPrimaryButton } from './UiKit';

@Component
export struct ModelProvidersPage {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop @Watch('connectionChanged') connection: Connection = { address: '', token: '' };
  @Prop @Watch('back') backSignal: number = 0;
  onExit: () => void = () => {};
  @State private rows: ModelProviderRow[] = [];
  @State private hasDocument: boolean = false;
  @State private writable: boolean = false;
  @State private loading: boolean = false;
  @State private saving: boolean = false;
  @State private message: string = '';
  @State private messageOk: boolean = false;
  @State private editorProvider: string = '';
  @State private editBaseURL: string = '';
  @State private editApi: string = '';
  @State private editModels: ProviderModel[] = [];
  @State private keyDraft: string = '';
  @State private clearKey: boolean = false;
  @State private discovered: DiscoveredModelWire[] = [];
  @State private selectedCandidates: string[] = [];
  @State private discovering: boolean = false;
  private reader?: Gateway;
  private generation: number = 0;
  private disposed: boolean = false;

  aboutToAppear(): void {
    this.disposed = false;
    this.reader = new Gateway(this.connection);
    void this.reload();
  }

  aboutToDisappear(): void {
    this.disposed = true;
    this.generation++;
    this.reader?.close();
    this.reader = undefined;
  }

  private connectionChanged(): void {
    this.generation++;
    this.reader?.close();
    this.reader = new Gateway(this.connection);
    this.saving = false;
    this.loading = false;
    this.rows = [];
    this.writable = false;
    this.hasDocument = false;
    this.editorProvider = '';
    this.discovered = [];
    this.selectedCandidates = [];
    this.keyDraft = '';
    this.clearKey = false;
    this.message = '';
    void this.reload();
  }

  private back(): void {
    if (this.saving) return;
    if (this.editorProvider) {
      this.cancelEdit();
      return;
    }
    this.onExit();
  }

  private current(gateway: Gateway, generation: number): boolean {
    return !this.disposed && generation === this.generation && this.reader === gateway;
  }

  private row(provider: string): ModelProviderRow | undefined {
    return this.rows.find(item => item.provider === provider);
  }

  private currentRow(): ModelProviderRow | undefined {
    return this.row(this.editorProvider);
  }

  private say(message: string, ok: boolean = false): void {
    this.message = message;
    this.messageOk = ok;
  }

  private draft(): ModelProviderDraft {
    return { baseURL: this.editBaseURL, api: this.editApi, models: this.editModels,
      keyDraft: this.keyDraft, clearKey: this.clearKey };
  }

  private errorText(error: Object, fallback: string = '无法读取模型配置，请检查网络和主机连接。'): string {
    if (error instanceof GatewayError) {
      if (error.status === 404 || error.status === 405 || error.status === 501) {
        return '当前主机或网关不支持模型配置接口，只能查看其他功能。';
      }
      const code = error.code ?? '';
      const detail = (error.detail ?? '').toLowerCase();
      if (code.indexOf('conflict') >= 0 || detail.indexOf('conflict') >= 0 || detail.indexOf('revision') >= 0) {
        return '主机上的模型配置已变化，请刷新后重试；当前草稿已保留。';
      }
      return error.message;
    }
    return fallback;
  }

  private replaceRow(next: ModelProviderRow): void {
    this.rows = this.rows.map(item => item.provider === next.provider ? next : item);
  }

  private async reload(keepMessage: boolean = false): Promise<void> {
    const gateway = this.reader;
    if (!gateway || this.loading || this.saving) return;
    const generation = ++this.generation;
    this.loading = true;
    this.hasDocument = false;
    if (!keepMessage) this.message = '';
    try {
      const providers = await gateway.modelProviders();
      const described = await gateway.settingsDescription();
      if (!this.current(gateway, generation)) return;
      const refs = providerCredentialRefs(providers, described);
      let credentials: Record<string, CredentialStateWire> = {};
      if (refs.length) credentials = await gateway.credentialStates(refs);
      if (!this.current(gateway, generation)) return;
      const catalog = readProviderCatalog(providers, described, credentials);
      this.rows = catalog.rows;
      this.writable = catalog.writable;
      this.hasDocument = catalog.hasDocument;
      if (!this.rows.some(row => row.provider === this.editorProvider)) this.editorProvider = '';
    } catch (error) {
      if (this.current(gateway, generation)) this.say(this.errorText(error));
    } finally {
      if (this.current(gateway, generation)) this.loading = false;
    }
  }

  private async openSettingsDocument(): Promise<void> {
    const gateway = this.reader;
    if (!gateway || this.disposed || !this.hasDocument || !this.writable || this.editorProvider ||
      this.loading || this.saving) return;
    const generation = this.generation;
    this.saving = true;
    this.say('正在请求主机打开配置文件…', true);
    try {
      const opened = await gateway.openSettingsDocument();
      if (this.current(gateway, generation)) {
        this.say(opened ? '已在主机打开配置文件。' : '主机未确认打开，请在电脑上查看。', opened);
      }
    } catch {
      if (this.current(gateway, generation)) this.say('无法打开配置文件，请检查主机连接和设置权限。');
    } finally {
      if (this.current(gateway, generation)) this.saving = false;
    }
  }

  private openEditor(row: ModelProviderRow): void {
    if (!this.writable || this.saving || !row.available) return;
    const draft = modelProviderDraft(row);
    this.editorProvider = row.provider;
    this.editBaseURL = draft.baseURL;
    this.editApi = draft.api;
    this.editModels = draft.models;
    this.keyDraft = '';
    this.clearKey = false;
    this.discovered = [];
    this.selectedCandidates = [];
    this.message = '';
  }

  private cancelEdit(): void {
    this.editorProvider = '';
    this.editBaseURL = '';
    this.editApi = '';
    this.editModels = [];
    this.keyDraft = '';
    this.clearKey = false;
    this.discovered = [];
    this.selectedCandidates = [];
    this.message = '';
  }

  private updateModel(index: number, model: ProviderModel): void {
    const models = this.editModels.slice();
    models[index] = model;
    this.editModels = models;
  }

  private addModel(): void {
    if (this.saving) return;
    if (this.editModels.length >= 32) {
      this.say('单个提供方最多编辑 32 个模型。');
      return;
    }
    const raw: Record<string, Object> = {};
    raw['id'] = '';
    this.editModels = this.editModels.concat([{ id: '', name: '', efforts: [], defaultEffort: '', raw: raw }]);
    this.message = '';
  }

  private removeModel(index: number): void {
    if (this.saving) return;
    const models = this.editModels.slice();
    models.splice(index, 1);
    this.editModels = models;
    this.message = '';
  }

  private copyModel(model: ProviderModel): ProviderModel {
    const next: ProviderModel = { id: model.id, name: model.name, efforts: model.efforts,
      defaultEffort: model.defaultEffort, raw: model.raw };
    if (model.contextWindow !== undefined) next.contextWindow = model.contextWindow;
    if (model.maxTokens !== undefined) next.maxTokens = model.maxTokens;
    return next;
  }

  private setModelId(index: number, value: string): void {
    const model = this.editModels[index];
    if (!model) return;
    const next = this.copyModel(model);
    next.id = value;
    this.updateModel(index, next);
  }

  private setModelName(index: number, value: string): void {
    const model = this.editModels[index];
    if (!model) return;
    const next = this.copyModel(model);
    next.name = value;
    this.updateModel(index, next);
  }

  private setEfforts(index: number, efforts: ProviderModelEffort[], defaultEffort: string): void {
    const model = this.editModels[index];
    if (!model) return;
    const next = this.copyModel(model);
    next.efforts = efforts;
    next.defaultEffort = defaultEffort;
    this.updateModel(index, next);
  }

  private addEffort(index: number): void {
    if (this.saving) return;
    const model = this.editModels[index];
    if (!model) return;
    if (model.efforts.length >= MODEL_REASONING_LIMIT) {
      this.say('每个模型最多配置 ' + MODEL_REASONING_LIMIT + ' 个思考档位。');
      return;
    }
    this.setEfforts(index, model.efforts.concat([{ id: '', name: '', description: '' }]), model.defaultEffort);
    this.message = '';
  }

  private clearEfforts(index: number): void {
    if (this.saving) return;
    const model = this.editModels[index];
    if (!model) return;
    this.setEfforts(index, [], '');
    this.message = '';
  }

  private removeEffort(index: number, effortIndex: number): void {
    if (this.saving) return;
    const model = this.editModels[index];
    if (!model) return;
    const efforts = model.efforts.slice();
    if (!efforts[effortIndex]) return;
    const removed = efforts[effortIndex].id;
    efforts.splice(effortIndex, 1);
    this.setEfforts(index, efforts, model.defaultEffort === removed ? '' : model.defaultEffort);
    this.message = '';
  }

  private setEffortField(index: number, effortIndex: number, field: string, value: string): void {
    const model = this.editModels[index];
    if (!model) return;
    const efforts = model.efforts.slice();
    const effort = efforts[effortIndex];
    if (!effort) return;
    const next: ProviderModelEffort = { id: effort.id, name: effort.name, description: effort.description };
    if (field === 'id') next.id = value;
    else if (field === 'name') next.name = value;
    else next.description = value;
    efforts[effortIndex] = next;
    this.setEfforts(index, efforts, model.defaultEffort);
  }

  private setDefaultEffort(index: number, id: string): void {
    const model = this.editModels[index];
    if (!model) return;
    this.setEfforts(index, model.efforts, id);
  }

  private async discover(): Promise<void> {
    const gateway = this.reader;
    const row = this.currentRow();
    if (!gateway || !row || this.discovering || this.saving) return;
    const draft = this.draft();
    const baseURL = draft.baseURL.trim();
    if (baseURL && !isHttpUrl(baseURL)) {
      this.say('API 地址需要以 http:// 或 https:// 开头，并包含主机名。');
      return;
    }
    const generation = this.generation;
    this.discovering = true;
    this.message = '';
    try {
      const found = await gateway.discoverModels(discoverRequest(row, draft));
      if (!this.current(gateway, generation)) return;
      const reply: DiscoverReplyWire = { models: found };
      const candidates = readDiscoveredModels(reply);
      if (!candidates.length) {
        this.say('提供方没有返回可用模型。');
        return;
      }
      const known = new Set<string>();
      for (const model of this.editModels) known.add(model.id.trim());
      this.discovered = candidates;
      this.selectedCandidates = candidates.filter(item => !known.has(item.id ?? '')).map(item => item.id ?? '');
      this.say('发现 ' + candidates.length + ' 个候选模型，请选择后加入模型目录。', true);
    } catch (error) {
      if (this.current(gateway, generation)) this.say('获取模型失败：' + this.errorText(error, '主机未返回模型。'));
    } finally {
      if (this.current(gateway, generation)) this.discovering = false;
    }
  }

  private toggleCandidate(id: string, selected: boolean): void {
    const next = new Set<string>(this.selectedCandidates);
    if (selected) next.add(id);
    else next.delete(id);
    this.selectedCandidates = Array.from(next.values());
  }

  private addSelected(): void {
    if (this.saving) return;
    if (!this.selectedCandidates.length) {
      this.say('请先选择要加入的候选模型。');
      return;
    }
    this.editModels = mergeDiscoveredModels(this.editModels, this.selectedCandidates, this.discovered);
    this.discovered = [];
    this.selectedCandidates = [];
    this.say('已加入模型目录，保存后生效。', true);
  }

  private async save(): Promise<void> {
    const gateway = this.reader;
    const row = this.currentRow();
    if (!gateway || !row || this.saving) return;
    const draft = this.draft();
    const plan = planProviderSave(row, draft);
    if (plan.error) {
      this.say(plan.error);
      return;
    }
    if (!plan.ops.length && plan.credential.action === 'none') {
      this.say('没有需要保存的更改。', true);
      return;
    }
    const generation = this.generation;
    let mutated = false;
    let saved = false;
    this.saving = true;
    this.message = '';
    try {
      let revision = row.revision;
      if (plan.ops.length) {
        const view = await gateway.mutateSettings({ ns: row.settingsNs, ops: plan.ops,
          expectedRevision: revision });
        if (!this.current(gateway, generation)) return;
        mutated = true;
        const next = namespaceRevision(view);
        if (next !== undefined) revision = next;
        this.replaceRow(withSavedDraft(row, draft, revision));
      }
      if (plan.credential.action === 'set') {
        await gateway.setCredential(plan.credential.ref, plan.credential.value ?? '');
        if (!this.current(gateway, generation)) return;
      } else if (plan.credential.action === 'unset') {
        await gateway.unsetCredential(plan.credential.ref);
        if (!this.current(gateway, generation)) return;
      }
      saved = true;
    } catch (error) {
      if (this.current(gateway, generation)) {
        this.say((mutated ? '模型配置已保存，但密钥未能写入：' : '保存模型配置失败：') + this.errorText(error,
          '主机未确认保存。'));
      }
    } finally {
      if (this.current(gateway, generation)) this.saving = false;
    }
    if (!saved || !this.current(gateway, generation)) return;
    this.editorProvider = '';
    this.editBaseURL = '';
    this.editApi = '';
    this.editModels = [];
    this.keyDraft = '';
    this.clearKey = false;
    this.discovered = [];
    this.selectedCandidates = [];
    this.say('模型配置已保存。', true);
    await this.reload(true);
  }

  private keyPlaceholder(): string {
    if (this.clearKey) return '将清除已保存的密钥';
    return this.currentRow()?.keyConfigured === true ? '已保存的密钥，留空保持不变' : '输入 API 密钥（留空保持不变）';
  }

  private effectText(): string {
    return this.currentRow()?.applies === 'restart' ? '保存后需重启 DSH 才生效' : '保存后立即生效';
  }

  // 行内危险 chip（删除模型/清除档位/清除密钥）：UiChip 的字色固定 accentText、没有 tone 参数，
  // 这里按 .mini-btn 的同一套尺寸自绘 errorSoft 底 + errorLine 描边 + error 字，只在本页用，不改共享 UiKit。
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

  // 表单输入框（§2.1）：label 12 muted；44 高、bg2 底 + 1px line + 圆角 12（与 Web 的 .text-input /
  // .model-input 一致：bg2 面板上的输入框也只靠 1px 描边区分）。动态值一律走闭包，避免 @Builder
  // 按值传参不建立渲染依赖。
  @Builder
  private formInput(label: string, controlId: string, placeholder: () => string, value: () => string,
    secret: boolean, editable: () => boolean, maxLength: number, onChange: (next: string) => void) {
    Column({ space: 6 }) {
      Text(label)
        .fontSize(FONT.meta)
        .fontColor(palette(this.paletteId).muted)
        .width('100%')
      TextInput({ text: value(), placeholder: placeholder() })
        .id(controlId)
        .type(secret ? InputType.Password : InputType.Normal)
        .height(CONTROL_HEIGHT.input)
        .fontSize(FONT.title)
        .fontColor(palette(this.paletteId).ink)
        .placeholderColor(palette(this.paletteId).muted)
        .padding({ left: SPACE.lg, right: SPACE.lg })
        .backgroundColor(palette(this.paletteId).bg2)
        .border({ width: 1, color: palette(this.paletteId).line })
        .borderRadius(12)
        .enabled(editable())
        .maxLength(maxLength)
        .onChange((next: string) => onChange(next))
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  private providerRow(provider: string, index: number) {
    Column({ space: 5 }) {
      Row({ space: 8 }) {
        Text('●').fontSize(13).fontColor(this.row(provider)?.keyConfigured === true ?
          palette(this.paletteId).accent : palette(this.paletteId).muted)
        Text(this.row(provider)?.displayName ?? provider).fontSize(15).fontWeight(600)
          .fontColor(palette(this.paletteId).ink).layoutWeight(1).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
        // 行内动作：编辑 = 32 高次级 chip（背景/描边/圆角/裁切在外层容器，内层 Button 透明无边框，
        // 见 docs/harmonyos-ui-parity.md §4.5）。
        UiChip({ label: '编辑', viewId: 'provider_edit_' + provider,
          isEnabled: this.writable && !this.saving && (this.row(provider)?.available ?? false),
          onTap: () => {
            const row = this.row(provider);
            if (row) this.openEditor(row);
          } }).id('edit_provider_' + provider)
      }.width('100%')
      Text(provider).id('provider_route_' + provider).fontSize(12).fontColor(palette(this.paletteId).muted).width('100%')
      Row({ space: 8 }) {
        Text(this.row(provider)?.configured === true ? '已配置' : '未配置').fontSize(13)
          .fontColor(this.row(provider)?.configured === true ? palette(this.paletteId).ink : palette(this.paletteId).muted)
        if (this.row(provider)?.keyRef) {
          Text(this.row(provider)?.keyConfigured === true ? '密钥已保存' : '未保存密钥').id('provider_key_state_' + provider)
            .fontSize(13).fontColor(palette(this.paletteId).muted)
        }
        if (this.row(provider)?.declared === true) {
          Text('自定义提供方').fontSize(13).fontColor(palette(this.paletteId).muted)
        }
      }.width('100%')
      if ((this.row(provider)?.editBaseURL ?? '').length > 0) {
        Text('API 地址：' + (this.row(provider)?.editBaseURL ?? '')).id('provider_base_url_' + provider)
          .fontSize(13).fontColor(palette(this.paletteId).muted).width('100%').maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      Text((this.row(provider)?.editModels.length ?? 0) > 0 ?
        '自定义模型目录：' + (this.row(provider)?.editModels.length ?? 0) + ' 个' : '模型目录使用提供方默认')
        .id('provider_models_' + provider).fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
      if (!(this.row(provider)?.available ?? false)) {
        Text('主机没有提供此提供方的设置命名空间，无法编辑。').fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
      }
    }.width('100%').padding({ left: 14, right: 14, top: 12, bottom: 12 })
      .border({ width: { top: index === 0 ? 0 : 1 }, color: palette(this.paletteId).line })
      .alignItems(HorizontalAlign.Start)
  }

  @Builder
  private providerList() {
    if (this.loading) {
      Text('正在读取模型配置…').id('model_providers_loading').fontSize(14).fontColor(palette(this.paletteId).muted).width('100%')
    }
    if (!this.writable) {
      Text('当前主机的模型配置只读，仍可查看提供方与模型目录。').id('model_providers_readonly')
        .fontSize(14).fontColor(palette(this.paletteId).muted).width('100%')
    }
    if (this.message) {
      Text(this.message).id('model_providers_message').fontSize(14)
        .fontColor(this.messageOk ? palette(this.paletteId).muted : palette(this.paletteId).error).width('100%')
        .wordBreak(WordBreak.BREAK_WORD)
    }
    if (this.hasDocument && this.writable) {
      UiChip({ label: '在主机打开配置文件', viewId: 'open_model_settings_document',
        isEnabled: !this.loading && !this.saving, onTap: () => { void this.openSettingsDocument(); } })
    }
    if (this.rows.length) {
      Column() {
        UiGroupHead({ title: '提供方', viewId: 'model_providers_head' })
        UiGroup({ viewId: 'model_providers_group', translucent: true }) {
          ForEach(this.rows, (row: ModelProviderRow, index: number) => {
            this.providerRow(row.provider, index)
          }, (row: ModelProviderRow) => row.provider + ':' + String(row.configured) + ':' + String(row.keyConfigured) +
            ':' + String(row.editModels.length) + ':' + row.displayName + ':' + row.editBaseURL)
        }
      }.width('100%').alignItems(HorizontalAlign.Start)
    }
    if (!this.loading && !this.rows.length) {
      Text('当前 DSH 未声明可配置的模型提供方。').id('model_providers_empty')
        .fontSize(15).fontColor(palette(this.paletteId).muted).width('100%').padding(14)
    }
  }

  @Builder
  private modelCard(modelIndex: number) {
    Column({ space: 7 }) {
      Row({ space: 8 }) {
        Text('模型 ID').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width(64)
        TextInput({ text: this.editModels[modelIndex]?.id ?? '', placeholder: '例如 my-model' })
          .id('model_id_' + modelIndex).layoutWeight(1).enabled(!this.saving).maxLength(200)
          .height(CONTROL_HEIGHT.input).fontSize(FONT.title)
          .fontColor(palette(this.paletteId).ink)
          .placeholderColor(palette(this.paletteId).muted)
          .padding({ left: SPACE.md, right: SPACE.md })
          .backgroundColor(palette(this.paletteId).bg2)
          .border({ width: 1, color: palette(this.paletteId).line })
          .borderRadius(12)
          .onChange(value => this.setModelId(modelIndex, value))
        this.dangerChip(() => '删除', 'remove_model_' + modelIndex, () => !this.saving,
          () => this.removeModel(modelIndex))
      }.width('100%')
      Row({ space: 8 }) {
        Text('名称').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width(64)
        TextInput({ text: this.editModels[modelIndex]?.name ?? '', placeholder: '名称（可选）' })
          .id('model_name_' + modelIndex).layoutWeight(1).enabled(!this.saving).maxLength(200)
          .height(CONTROL_HEIGHT.input).fontSize(FONT.title)
          .fontColor(palette(this.paletteId).ink)
          .placeholderColor(palette(this.paletteId).muted)
          .padding({ left: SPACE.md, right: SPACE.md })
          .backgroundColor(palette(this.paletteId).bg2)
          .border({ width: 1, color: palette(this.paletteId).line })
          .borderRadius(12)
          .onChange(value => this.setModelName(modelIndex, value))
      }.width('100%')
      Row({ space: 8 }) {
        Text('思考档位').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).layoutWeight(1)
        UiChip({ label: '添加档位', viewId: 'add_effort_' + modelIndex,
          isEnabled: !this.saving && (this.editModels[modelIndex]?.efforts.length ?? 0) < MODEL_REASONING_LIMIT,
          onTap: () => this.addEffort(modelIndex) }).id('add_effort_' + modelIndex)
        this.dangerChip(() => '清除档位', 'clear_efforts_' + modelIndex,
          () => !this.saving && (this.editModels[modelIndex]?.efforts.length ?? 0) > 0,
          () => this.clearEfforts(modelIndex))
      }.width('100%').alignItems(VerticalAlign.Center)
      ForEach(this.editModels[modelIndex]?.efforts ?? [], (effort: ProviderModelEffort, effortIndex: number) => {
        Column({ space: 5 }) {
          Row({ space: 8 }) {
            TextInput({ text: effort.id, placeholder: '档位值' })
              .id('effort_id_' + modelIndex + '_' + effortIndex).layoutWeight(1).enabled(!this.saving).maxLength(64)
              .height(CONTROL_HEIGHT.input).fontSize(FONT.body)
              .fontColor(palette(this.paletteId).ink)
              .placeholderColor(palette(this.paletteId).muted)
              .padding({ left: SPACE.md, right: SPACE.md })
              .backgroundColor(palette(this.paletteId).bg2)
              .border({ width: 1, color: palette(this.paletteId).line })
              .borderRadius(12)
              .onChange(value => this.setEffortField(modelIndex, effortIndex, 'id', value))
            TextInput({ text: effort.name, placeholder: '显示名称' })
              .id('effort_name_' + modelIndex + '_' + effortIndex).layoutWeight(1).enabled(!this.saving).maxLength(200)
              .height(CONTROL_HEIGHT.input).fontSize(FONT.body)
              .fontColor(palette(this.paletteId).ink)
              .placeholderColor(palette(this.paletteId).muted)
              .padding({ left: SPACE.md, right: SPACE.md })
              .backgroundColor(palette(this.paletteId).bg2)
              .border({ width: 1, color: palette(this.paletteId).line })
              .borderRadius(12)
              .onChange(value => this.setEffortField(modelIndex, effortIndex, 'name', value))
            this.dangerChip(() => '删除', 'remove_effort_' + modelIndex + '_' + effortIndex,
              () => !this.saving, () => this.removeEffort(modelIndex, effortIndex))
          }.width('100%')
          TextInput({ text: effort.description, placeholder: '说明（可选）' })
            .id('effort_description_' + modelIndex + '_' + effortIndex).width('100%').enabled(!this.saving).maxLength(200)
            .height(CONTROL_HEIGHT.input).fontSize(FONT.body)
            .fontColor(palette(this.paletteId).ink)
            .placeholderColor(palette(this.paletteId).muted)
            .padding({ left: SPACE.md, right: SPACE.md })
            .backgroundColor(palette(this.paletteId).bg2)
            .border({ width: 1, color: palette(this.paletteId).line })
            .borderRadius(12)
            .onChange(value => this.setEffortField(modelIndex, effortIndex, 'description', value))
        }.width('100%').padding({ top: SPACE.xs, bottom: SPACE.xs })
      }, (effort: ProviderModelEffort, effortIndex: number) => String(effortIndex))
      if ((this.editModels[modelIndex]?.efforts.length ?? 0) > 0) {
        Text('默认档位').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width('100%')
        Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(6), cross: LengthMetrics.vp(6) } }) {
          UiChip({ label: '使用提供方默认', viewId: 'default_effort_none_' + modelIndex,
            current: (this.editModels[modelIndex]?.defaultEffort ?? '') === '',
            isEnabled: !this.saving, onTap: () => this.setDefaultEffort(modelIndex, '') })
            .id('default_effort_none_' + modelIndex)
            .accessibilitySelected((this.editModels[modelIndex]?.defaultEffort ?? '') === '')
          ForEach(this.editModels[modelIndex]?.efforts ?? [], (effort: ProviderModelEffort, effortIndex: number) => {
            UiChip({ label: (effort.name || effort.id || '档位 ' + (effortIndex + 1)),
              viewId: 'default_effort_' + modelIndex + '_' + effortIndex,
              current: (this.editModels[modelIndex]?.defaultEffort ?? '') === effort.id,
              isEnabled: !this.saving && !!effort.id,
              onTap: () => this.setDefaultEffort(modelIndex, effort.id) })
              .id('default_effort_' + modelIndex + '_' + effortIndex)
              .accessibilitySelected((this.editModels[modelIndex]?.defaultEffort ?? '') === effort.id)
          }, (effort: ProviderModelEffort, effortIndex: number) => String(effortIndex) + ':' + effort.id)
        }.width('100%')
      } else {
        Text('未配置档位，使用提供方默认行为。').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width('100%')
      }
    }.width('100%').padding({ left: 14, right: 14, top: 12, bottom: 12 })
      .border({ width: { top: modelIndex === 0 ? 0 : 1 }, color: palette(this.paletteId).line })
      .alignItems(HorizontalAlign.Start)
  }

  @Builder
  private discoveryPanel() {
    Column() {
      UiGroupHead({ title: '发现的模型', viewId: 'model_discovery_head' })
      UiGroup({ viewId: 'model_discovery_group', translucent: true }) {
        Row({ space: 8 }) {
          Text('勾选后加入模型目录').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).layoutWeight(1)
          UiChip({ label: '加入选中模型', viewId: 'add_selected_candidates_chip',
            isEnabled: !this.saving && this.selectedCandidates.length > 0,
            onTap: () => this.addSelected() }).id('add_selected_candidates')
        }.width('100%').padding({ left: 14, right: 14, top: 10, bottom: 10 })
        ForEach(this.discovered, (candidate: DiscoveredModelWire, index: number) => {
          Row({ space: 8 }) {
            Toggle({ type: ToggleType.Checkbox, isOn: this.selectedCandidates.includes(candidate.id ?? '') })
              .id('candidate_' + (candidate.id ?? '')).enabled(!this.saving)
              .onChange((value: boolean) => this.toggleCandidate(candidate.id ?? '', value))
            Column({ space: 2 }) {
              Text(candidate.id ?? '').fontSize(14).fontColor(palette(this.paletteId).ink).width('100%')
              if (candidate.name) {
                Text(candidate.name).fontSize(12).fontColor(palette(this.paletteId).muted).width('100%')
              }
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          }.width('100%').padding({ left: 14, right: 14, top: 10, bottom: 10 })
            .border({ width: { top: 1 }, color: palette(this.paletteId).line })
        }, (candidate: DiscoveredModelWire) => candidate.id ?? '')
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  private editor() {
    if (this.currentRow()) {
      Column({ space: SPACE.md }) {
        // 编辑面板（v8 面板）：bg2 底 + 1px line + 圆角 18 + 内边距 16；标题 15/600、说明 12 muted；
        // 输入框 44 高、bg2 底 + 1px line + 圆角 12（与 Web .text-input 一致）。
        Column({ space: 10 }) {
          Row({ space: SPACE.sm }) {
            Text(this.currentRow()?.displayName ?? '').fontSize(FONT.title).fontWeight(600)
              .fontColor(palette(this.paletteId).ink).layoutWeight(1).maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
            Text(this.currentRow()?.provider ?? '').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
          }.width('100%')
          Text('编辑模型提供方').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width('100%')
          this.formInput('API 密钥', 'provider_api_key', () => this.keyPlaceholder(), () => this.keyDraft, true,
            () => !this.saving, 4096, (next: string) => { this.keyDraft = next; })
          Text('密钥只写入主机，不会回显已保存值。').fontSize(FONT.meta)
            .fontColor(palette(this.paletteId).muted).width('100%')
          if ((this.currentRow()?.keyConfigured ?? false) && (this.currentRow()?.keyWritable ?? false)) {
            Row() {
              if (this.clearKey) {
                UiChip({ label: '撤销清除密钥', viewId: 'provider_clear_key_chip', isEnabled: !this.saving,
                  onTap: () => { this.clearKey = !this.clearKey; } }).id('provider_clear_key')
              } else {
                this.dangerChip(() => '清除已保存的密钥', 'provider_clear_key', () => !this.saving,
                  () => { this.clearKey = !this.clearKey; })
              }
            }.width('100%')
          }
          this.formInput('API 地址', 'provider_base_url', () => '提供方默认', () => this.editBaseURL, false,
            () => !this.saving, 2048, (next: string) => { this.editBaseURL = next; })
          if (this.currentRow()?.editApi) {
            this.formInput('协议', 'provider_api', () => '提供方协议', () => this.editApi, false,
              () => !this.saving, 64, (next: string) => { this.editApi = next; })
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding(SPACE.xl)
        .borderRadius(18)
        .backgroundColor(palette(this.paletteId).bg2)
        .border({ width: 1, color: palette(this.paletteId).line })
        UiGroupHead({ title: '模型目录', viewId: 'model_editor_dir' })
        Row({ space: SPACE.sm }) {
          UiChip({ label: this.discovering ? '获取中…' : '获取可用模型', viewId: 'provider_discover_chip',
            isEnabled: !this.saving && !this.discovering, onTap: () => { void this.discover(); } })
            .id('provider_discover')
          UiChip({ label: '添加模型', viewId: 'provider_add_model_chip', isEnabled: !this.saving,
            onTap: () => this.addModel() }).id('provider_add_model')
        }.width('100%')
        Text('模型选择器使用以下模型；不修改则使用提供方默认目录。').fontSize(FONT.meta)
          .fontColor(palette(this.paletteId).muted).width('100%')
        if (this.editModels.length) {
          UiGroup({ viewId: 'model_editor_models', translucent: true }) {
            ForEach(this.editModels, (model: ProviderModel, index: number) => {
              this.modelCard(index)
            }, (model: ProviderModel, index: number) => String(index))
          }
        }
        if (!this.editModels.length) {
          Text('暂无自定义模型，当前使用提供方默认目录。').fontSize(FONT.body)
            .fontColor(palette(this.paletteId).muted).width('100%')
        }
        if (this.discovered.length) this.discoveryPanel()
        if (this.message) {
          Text(this.message).id('model_provider_feedback').fontSize(14)
            .fontColor(this.messageOk ? palette(this.paletteId).muted : palette(this.paletteId).error).width('100%')
            .wordBreak(WordBreak.BREAK_WORD)
        }
        Text(this.effectText()).fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width('100%')
        Row({ space: SPACE.sm }) {
          UiChip({ label: '取消', viewId: 'cancel_provider_edit_chip', isEnabled: !this.saving,
            onTap: () => this.cancelEdit() }).id('cancel_provider_edit')
          UiPrimaryButton({ label: this.saving ? '保存中…' : '保存', viewId: 'save_provider_primary',
            isEnabled: !this.saving && this.writable, onTap: () => { void this.save(); } })
            .id('save_provider').layoutWeight(1)
        }.width('100%').alignItems(VerticalAlign.Center)
      }.width('100%').alignItems(HorizontalAlign.Start)
    }
  }

  @Builder
  private header() {
    Row({ space: 10 }) {
      UiIconButton({ label: '←', viewId: 'model_providers_back', isEnabled: !this.saving,
        onTap: () => this.back() }).id('close_model_providers')
      Column() {
        UiPageHead({ title: '模型与提供方', subtitle: '配置当前主机的模型提供方；API 密钥只写入主机，不在本机保存。',
          viewId: 'model_providers' }) {
          UiChip({ label: '刷新', viewId: 'model_providers_reload',
            isEnabled: !this.saving && !this.loading && !this.editorProvider,
            onTap: () => { void this.reload(); } }).id('reload_model_providers')
        }
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
    }.width('100%').alignItems(VerticalAlign.Center)
  }

  build() {
    Column({ space: 10 }) {
      this.header()
      Scroll() {
        Column({ space: 12 }) {
          if (this.editorProvider && this.currentRow()) this.editor()
          else this.providerList()
        }.width('100%').alignItems(HorizontalAlign.Start).padding({ bottom: 24 })
      }.width('100%').layoutWeight(1).align(Alignment.Top).scrollBar(BarState.Off)
    }.id('model_providers_page').width('100%').height('100%').constraintSize({ maxWidth: 700 })
      .padding({ left: 16, right: 16, top: 12 })
      .alignItems(HorizontalAlign.Start)
  }
}
