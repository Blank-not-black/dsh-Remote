import { LengthMetrics } from '@kit.ArkUI';
import { Gateway, GatewayError } from '../services/Gateway';
import { ModelCatalog, ModelChoice, ModelGroup, ModelSelection, ReasoningEffort, findModel, matchesModel } from '../services/ModelCatalog';
import { PALETTE_KEY, palette } from '../services/Appearance';
import { UiChip, UiIconButton, UiPageHead } from './UiKit';

@Component
export struct SessionModelsPage {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  gateway?: Gateway;
  @Prop sessionId: string = '';
  @Prop readOnly: boolean = false;
  @Prop @Watch('back') backSignal: number = 0;
  onExit: () => void = () => {};
  @State private catalog: ModelCatalog = { groups: [] };
  @State private provider: string = '';
  @State private model: string = '';
  @State private effort: string = '';
  @State private loading: boolean = false;
  @State private catalogReady: boolean = false;
  @State private saving: boolean = false;
  @State private message: string = '';
  @State private receipt: string = '';
  @State private unresolved: ModelSelection | undefined = undefined;
  @State private checked: boolean = false;
  private disposed: boolean = false;

  aboutToAppear(): void {
    this.disposed = false;
    void this.reload();
  }

  aboutToDisappear(): void {
    this.disposed = true;
  }

  private back(): void {
    if (!this.saving) this.onExit();
  }

  private selected(): ModelChoice | undefined {
    return findModel(this.catalog, this.provider, this.model);
  }

  private updateDraft(selection?: ModelSelection): void {
    this.provider = selection?.provider ?? '';
    this.model = selection?.model ?? '';
    this.effort = selection?.reasoningEffort ?? this.selected()?.defaultEffort ?? '';
  }

  private choose(provider: string, model: ModelChoice): void {
    if (this.readOnly || this.saving || this.loading || this.unresolved ||
      (provider === this.provider && model.id === this.model)) return;
    const current = this.catalog.current;
    const effort = current?.provider === provider && current.model === model.id ? current.reasoningEffort : undefined;
    this.updateDraft({ provider: provider, model: model.id, reasoningEffort: effort });
    this.message = '';
  }

  private canSave(): boolean {
    const selected = this.selected();
    return this.catalogReady && !this.readOnly && !this.loading && !this.saving && !this.unresolved && !!selected &&
      !matchesModel(this.catalog.current, { provider: this.provider, model: this.model, reasoningEffort: this.effort },
        selected.defaultEffort);
  }

  private async reload(): Promise<void> {
    const gateway = this.gateway;
    if (!gateway || this.loading || this.saving) return;
    this.loading = true;
    this.catalogReady = false;
    this.checked = false;
    this.message = '';
    try {
      await this.readCatalog(gateway);
    } catch (error) {
      if (!this.disposed) {
        this.catalog = { groups: [] };
        this.updateDraft();
        // A 404 alone does not establish that the route is missing. Host compatibility
        // belongs to the gateway. Do not probe another RPC or retry a pending write.
        if (error instanceof GatewayError && error.status === 404) {
          this.message = '无法读取模型目录（HTTP 404）。请核对会话是否仍可用。若电脑使用 DSH 0.3 和旧版网关，请更新网关后刷新。';
        } else {
          this.message = error instanceof GatewayError ? error.message : '无法读取主机模型目录，请稍后刷新。';
        }
      }
    } finally {
      if (!this.disposed) this.loading = false;
    }
  }

  private async readCatalog(gateway: Gateway): Promise<void> {
    const catalog = await gateway.models(this.sessionId);
    if (this.disposed) return;
    this.catalog = catalog;
    this.catalogReady = true;
    this.updateDraft(catalog.current);
    const requested = this.unresolved;
    if (!requested) return;
    this.checked = true;
    const defaultEffort = findModel(catalog, requested.provider, requested.model)?.defaultEffort;
    if (matchesModel(catalog.current, requested, defaultEffort)) this.confirmed();
    else this.message = '主机尚未确认切换。请核对当前模型后再操作。';
  }

  private confirmed(): void {
    this.unresolved = undefined;
    this.receipt = '';
    this.checked = false;
    this.message = '主机已确认新的模型配置。';
  }

  private async save(): Promise<void> {
    const gateway = this.gateway;
    if (!gateway || !this.canSave()) return;
    const selected = this.selected();
    const requested: ModelSelection = { provider: this.provider, model: this.model,
      reasoningEffort: this.effort || undefined };
    this.saving = true;
    this.receipt = '';
    this.message = '';
    try {
      const current = await gateway.selectModel(this.sessionId, requested, id => {
        if (!this.disposed) this.receipt = id;
      });
      if (this.disposed) return;
      if (matchesModel(current, requested, selected?.defaultEffort)) {
        this.catalog = { groups: this.catalog.groups, current: current, failedProviders: this.catalog.failedProviders };
        this.updateDraft(current);
        this.confirmed();
        return;
      }
    } catch (error) {
      if (this.disposed) return;
      if (error instanceof GatewayError && error.rejected) {
        this.receipt = '';
        this.message = error.message;
        return;
      }
    } finally {
      if (!this.disposed) this.saving = false;
    }
    this.unresolved = requested;
    this.checked = false;
    await this.reload();
  }

  private currentLabel(): string {
    const current = this.catalog.current;
    if (!current) return '当前模型由主机决定';
    const group = this.catalog.groups.find(item => item.id === current.provider);
    const model = findModel(this.catalog, current.provider, current.model);
    const effort = current.reasoningEffort ?? model?.defaultEffort;
    const effortLabel = model?.efforts.find(item => item.id === effort)?.name ?? effort;
    return (group?.name ?? current.provider) + ' · ' + (model?.name ?? current.model) +
      (effortLabel ? ' · ' + effortLabel : '');
  }

  build() {
    Column({ space: 12 }) {
      Row({ space: 10 }) {
        UiIconButton({ label: '←', viewId: 'models_back', isEnabled: !this.saving,
          onTap: () => this.back() }).id('close_models')
        Column() {
          UiPageHead({ title: '模型与推理', subtitle: '为当前会话选择模型与推理档位', viewId: 'session_models' }) {
            UiChip({ label: '刷新', viewId: 'models_reload', isEnabled: !this.saving && !this.loading,
              onTap: () => { void this.reload(); } }).id('reload_models')
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      }.width('100%').alignItems(VerticalAlign.Center)
      Scroll() {
        Column({ space: 13 }) {
          if (this.loading) {
            Text('正在读取模型目录…').fontSize(14).fontColor(palette(this.paletteId).muted).width('100%')
          } else if (this.catalogReady) {
            if (this.catalog.current || !this.catalog.failedProviders) {
              Text('当前配置').fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
              Text(this.currentLabel()).id('current_model').fontSize(17).fontColor(palette(this.paletteId).ink).width('100%')
            }
            if (this.catalog.failedProviders) {
              Text(this.catalog.failedProviders + ' 个模型提供方暂不可用，请检查主机配置后刷新。')
                .id('model_providers_unavailable').fontSize(14).fontColor(palette(this.paletteId).muted).width('100%')
            } else if (!this.catalog.groups.length) {
              Text('主机暂无可选模型').fontSize(14).fontColor(palette(this.paletteId).muted).width('100%')
            }
          }
          if (this.readOnly) {
            Text('已归档会话可查看模型配置').fontSize(14).fontColor(palette(this.paletteId).muted).width('100%')
          }
          ForEach(this.catalog.groups, (group: ModelGroup) => {
            Column({ space: 6 }) {
              Text(group.name).fontWeight(600).fontColor(palette(this.paletteId).ink).width('100%')
              Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
                ForEach(group.models, (item: ModelChoice) => {
                  Button(item.name).id('model_' + group.id + '_' + item.id).type(ButtonType.Normal).borderRadius(10)
                    .accessibilitySelected(this.provider === group.id && this.model === item.id)
                    .backgroundColor(this.provider === group.id && this.model === item.id ?
                      palette(this.paletteId).bubble : palette(this.paletteId).surface)
                    .fontColor(palette(this.paletteId).ink).enabled(!this.saving && !this.loading && !this.unresolved && !this.readOnly)
                    .onClick(() => this.choose(group.id, item))
                }, (item: ModelChoice) => item.id + ':' + item.name)
              }.width('100%')
            }.width('100%')
          }, (group: ModelGroup) => JSON.stringify(group))
          if (this.selected()?.efforts.length) {
            Text('推理档位').fontSize(15).fontWeight(600).fontColor(palette(this.paletteId).ink).width('100%')
            Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
              ForEach(this.selected()?.efforts ?? [], (item: ReasoningEffort) => {
                Button(item.name ?? item.id).id('effort_' + item.id).type(ButtonType.Normal).borderRadius(10)
                  .accessibilitySelected(this.effort === item.id).accessibilityDescription(item.description ?? '')
                  .backgroundColor(this.effort === item.id ? palette(this.paletteId).bubble : palette(this.paletteId).surface)
                  .fontColor(palette(this.paletteId).ink).enabled(!this.saving && !this.loading && !this.unresolved && !this.readOnly)
                  .onClick(() => { this.effort = item.id; this.message = ''; })
              }, (item: ReasoningEffort) => JSON.stringify(item))
            }.width('100%')
          }
          if (this.receipt && this.unresolved) {
            Text('操作编号 ' + this.receipt).fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
          }
          if (this.message) {
            Text(this.message).id('model_feedback').fontSize(14).fontColor(palette(this.paletteId).muted).width('100%')
          }
        }.width('100%').alignItems(HorizontalAlign.Start)
      }.width('100%').layoutWeight(1).align(Alignment.Top)
      if (this.unresolved) {
        Button('已核对，继续').id('unlock_models').type(ButtonType.Normal).enabled(this.checked && !this.loading)
          .onClick(() => {
            this.unresolved = undefined;
            this.receipt = '';
            this.checked = false;
            this.message = '';
          })
      } else if (!this.readOnly) {
        Button(this.saving ? '正在保存…' : '应用配置').id('save_model').width('100%')
          .backgroundColor(palette(this.paletteId).accent).enabled(this.canSave()).onClick(() => { void this.save(); })
      }
    }.width('100%').height('100%').constraintSize({ maxWidth: 690 }).padding(18).alignItems(HorizontalAlign.Start)
  }
}
