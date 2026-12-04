import { util } from '@kit.ArkTS';
import type { Connection } from '../services/ConnectionStore';
import { Gateway, GatewayError, PluginReadme } from '../services/Gateway';
import { PluginAction, PluginDetails, PluginIndex, PluginIntent, PluginItem, PluginJob, PluginMarketItem, PluginPlan,
  PluginState, PluginTicket, PluginBlocker, RuntimePlugin, matchingPluginJob, pluginActionLabel, pluginIntentAllowed, pluginLocalized, pluginName,
  pluginPhaseLabel, pluginRevision, pluginText, pluginVersion, requiresPluginPlan, validPluginPlan } from '../services/Plugins';
import { MarkdownView } from './MarkdownView';

type PluginTab = 'installed' | 'market' | 'jobs';

@Component
export struct PluginCenterPage {
  @Prop connection: Connection = { address: '', token: '' };
  @Prop @Watch('back') backSignal: number = 0;
  onExit: () => void = () => {};
  onLoadTicket: () => Promise<PluginTicket | undefined> = async () => undefined;
  onSaveTicket: (ticket?: PluginTicket) => Promise<void> = async () => {};
  @State private tab: PluginTab = 'installed';
  @State private state?: PluginState = undefined;
  @State private fresh: boolean = false;
  @State private ready: boolean = false;
  @State private reading: boolean = false;
  @State private filter: string = '';
  @State private status: string = '';
  @State private marketStatus: string = '';
  @State private indexes: PluginIndex[] = [];
  @State private activeIndex: string = '';
  @State private marketItems: PluginMarketItem[] = [];
  @State private query: string = '';
  @State private searching: boolean = false;
  @State private marketOffset?: number = undefined;
  @State private fetchedAt?: number = undefined;
  @State private packageName: string = '';
  @State private packageVersion: string = '';
  @State private detail?: PluginDetails = undefined;
  @State private detailOpen: boolean = false;
  @State private detailLoading: boolean = false;
  @State private detailError: string = '';
  @State private detailCanInstall: boolean = true;
  @State private readme?: PluginReadme = undefined;
  @State private readmeLoading: boolean = false;
  @State private review?: PluginTicket = undefined;
  @State private plan?: PluginPlan = undefined;
  @State private preflighting: boolean = false;
  @State private consent: boolean = false;
  @State private submitting: boolean = false;
  @State private pending?: PluginTicket = undefined;
  @State private expandedJob: string = '';
  @State private showRuntime: boolean = false;
  private reader?: Gateway;
  private marketGeneration: number = 0;
  private detailGeneration: number = 0;
  private planGeneration: number = 0;
  private timer: number = -1;

  aboutToAppear(): void {
    this.reader = new Gateway(this.connection);
    void this.initialize(this.reader);
  }

  aboutToDisappear(): void {
    clearTimeout(this.timer);
    this.reader?.close();
    this.reader = undefined;
  }

  private async initialize(reader: Gateway): Promise<void> {
    try {
      const pending = await this.onLoadTicket();
      if (this.reader !== reader) return;
      this.pending = pending;
      this.ready = true;
    } catch {
      if (this.reader === reader) this.status = '设备无法读取已保存的插件任务。';
    }
    if (this.reader === reader) await this.refresh();
  }

  private back(): void {
    if (this.submitting) {
      this.onExit();
    } else if (this.review) {
      this.cancelReview();
    } else if (this.detailOpen) {
      this.detailGeneration++;
      this.detailOpen = false;
    } else {
      this.onExit();
    }
  }

  private error(error: Object, fallback: string): string {
    if (!(error instanceof GatewayError)) return fallback;
    if (error.status === 404 || error.status === 501) return '此主机暂未提供该插件接口。';
    if (error.status === 409) return '主机配置、任务或预检状态已变化，请刷新后核对。';
    return error.message || fallback;
  }

  private async refresh(): Promise<void> {
    const reader = this.reader;
    if (!reader || this.reading) return;
    this.reading = true;
    clearTimeout(this.timer);
    try {
      const state = await reader.pluginState();
      if (this.reader !== reader) return;
      this.state = state;
      this.fresh = true;
      const pending = this.pending;
      if (pending && !this.submitting && state.operations.some(job => matchingPluginJob(job, pending))) {
        await this.clearTicket();
        if (this.reader === reader) this.status = '已找到主机任务，请查看操作记录。';
      }
    } catch (error) {
      if (this.reader !== reader) return;
      this.fresh = false;
      this.status = this.error(error as Object, '暂时无法读取插件清单。');
    } finally {
      if (this.reader === reader) {
        this.reading = false;
        if (this.pending || this.state?.busy || this.state?.operations.some(job => job.phase === 'queued' || job.phase === 'running')) {
          this.timer = setTimeout(() => { void this.refresh(); }, 1300);
        }
      }
    }
  }

  private async clearTicket(): Promise<void> {
    try {
      await this.onSaveTicket();
      this.pending = undefined;
    } catch {
      this.status = '设备暂时无法清除已核对的任务编号。';
    }
  }

  private chooseTab(tab: PluginTab): void {
    this.tab = tab;
    if (tab === 'market' && !this.indexes.length && !this.searching) void this.loadMarketIndexes();
    if (tab === 'jobs') void this.refresh();
  }

  private async loadMarketIndexes(): Promise<void> {
    const reader = this.reader;
    if (!reader || this.searching) return;
    const generation = ++this.marketGeneration;
    this.searching = true;
    this.marketStatus = '';
    try {
      const reply = await reader.pluginIndexes();
      if (this.reader !== reader || generation !== this.marketGeneration) return;
      this.indexes = reply.indexes;
      if (!this.indexes.length) {
        this.marketStatus = '主机未提供可用市场索引，请在 DSH 中核对索引配置。';
        return;
      }
      this.activeIndex = this.indexes[0].url;
    } catch (error) {
      if (this.reader === reader && generation === this.marketGeneration) {
        this.marketStatus = this.error(error as Object, '暂时无法读取官方市场索引。');
      }
      return;
    } finally {
      if (this.reader === reader && generation === this.marketGeneration) this.searching = false;
    }
    if (this.reader === reader && generation === this.marketGeneration) void this.searchMarket(false);
  }

  private async searchMarket(append: boolean): Promise<void> {
    const reader = this.reader;
    const offset = append ? this.marketOffset : 0;
    if (!reader || !this.activeIndex || offset === undefined) return;
    const generation = ++this.marketGeneration;
    this.searching = true;
    this.marketStatus = '';
    if (!append) {
      this.marketItems = [];
      this.marketOffset = undefined;
      this.fetchedAt = undefined;
    }
    try {
      const result = await reader.pluginMarket(this.activeIndex, this.query, offset, append ? this.fetchedAt : undefined);
      if (this.reader !== reader || generation !== this.marketGeneration) return;
      if (!result.available) {
        this.marketStatus = '此索引暂不可用，请重新搜索。';
        return;
      }
      const known = new Set(append ? this.marketItems.map(row => row.name) : []);
      const additions = result.items.filter(row => {
        if (known.has(row.name)) return false;
        known.add(row.name);
        return true;
      });
      this.marketItems = append ? this.marketItems.concat(additions) : additions;
      const next = result.nextOffset;
      this.marketOffset = typeof next === 'number' && Number.isSafeInteger(next) && next > offset ? next : undefined;
      this.fetchedAt = result.fetchedAt ?? undefined;
      if (!this.marketItems.length) this.marketStatus = '没有匹配的插件。';
    } catch (error) {
      if (this.reader === reader && generation === this.marketGeneration) {
        this.marketStatus = this.error(error as Object, '暂时无法读取插件候选。');
      }
    } finally {
      if (this.reader === reader && generation === this.marketGeneration) this.searching = false;
    }
  }

  private async openDetails(name: string, version: string, installable: boolean = true): Promise<void> {
    const reader = this.reader;
    if (!reader) return;
    const generation = ++this.detailGeneration;
    this.detail = undefined;
    this.readme = undefined;
    this.readmeLoading = false;
    this.detailOpen = true;
    this.detailCanInstall = installable;
    this.detailLoading = true;
    this.detailError = '';
    try {
      const detail = await reader.pluginDetails(name.trim(), version.trim() || 'latest');
      if (this.reader === reader && generation === this.detailGeneration) this.detail = detail;
    } catch (error) {
      if (this.reader === reader && generation === this.detailGeneration) {
        this.detailError = this.error(error as Object, '暂时无法读取插件详情。');
      }
    } finally {
      if (this.reader === reader && generation === this.detailGeneration) this.detailLoading = false;
    }
  }

  private async loadReadme(): Promise<void> {
    const reader = this.reader;
    const name = this.detail?.name;
    const generation = this.detailGeneration;
    if (!reader || !name || this.readmeLoading) return;
    this.readmeLoading = true;
    this.detailError = '';
    try {
      const readme = await reader.pluginReadme(name);
      if (this.reader === reader && generation === this.detailGeneration) this.readme = readme;
    } catch (error) {
      if (this.reader === reader && generation === this.detailGeneration) {
        this.detailError = this.error(error as Object, '暂时无法读取插件说明。');
      }
    } finally {
      if (this.reader === reader && generation === this.detailGeneration) this.readmeLoading = false;
    }
  }

  private canManage(): boolean {
    return this.ready && this.fresh && this.state?.writable === true && !this.state.busy &&
      !this.pending && !this.submitting && !this.review;
  }

  private async begin(action: PluginAction, name: string, version?: string, restoreFrom?: string): Promise<void> {
    const state = this.state;
    const reader = this.reader;
    if (!state?.profile || !state.revision || !reader || !this.canManage()) return;
    const intent: PluginIntent = { id: util.generateRandomUUID(), revision: state.revision, action: action,
      name: name, version: version, restoreFrom: restoreFrom };
    if (!pluginIntentAllowed(state, intent)) {
      this.status = '当前主机状态不允许此操作，请刷新后核对。';
      return;
    }
    this.review = { profile: state.profile, intent: intent };
    this.plan = undefined;
    this.consent = false;
    this.status = '';
    if (!requiresPluginPlan(action)) return;
    const generation = ++this.planGeneration;
    this.preflighting = true;
    try {
      const plan = await reader.preflightPlugin(intent);
      if (this.reader === reader && generation === this.planGeneration) this.plan = plan;
    } catch (error) {
      if (this.reader === reader && generation === this.planGeneration) {
        this.status = this.error(error as Object, '插件预检失败。');
      }
    } finally {
      if (this.reader === reader && generation === this.planGeneration) this.preflighting = false;
    }
  }

  private cancelReview(): void {
    this.planGeneration++;
    this.review = undefined;
    this.plan = undefined;
    this.preflighting = false;
    this.consent = false;
  }

  private needsConsent(): boolean {
    return !!this.plan && (this.plan.blockers.length > 0 || this.plan.ruleChanges.length > 0);
  }

  private canConfirm(): boolean {
    const review = this.review;
    if (!review || !this.fresh || this.submitting || this.preflighting || this.pending ||
      this.state?.profile !== review.profile || !pluginIntentAllowed(this.state, review.intent)) return false;
    return !requiresPluginPlan(review.intent.action) ||
      (validPluginPlan(this.plan, review.intent, Date.now()) && (!this.needsConsent() || this.consent));
  }

  private async confirm(): Promise<void> {
    const review = this.review;
    if (!review || !this.canConfirm()) return;
    const intent: PluginIntent = { id: review.intent.id, revision: review.intent.revision, action: review.intent.action,
      name: review.intent.name, version: review.intent.version, restoreFrom: review.intent.restoreFrom,
      preflightKey: this.plan?.key, confirmReleasePolicy: this.needsConsent() && this.consent,
      confirmSelfUpdate: review.intent.action === 'update' && review.intent.name === 'dsh-remote-plugin',
      confirmRestore: review.intent.action === 'restore' };
    await this.submit({ profile: review.profile, intent: intent }, true);
  }

  private async submit(ticket: PluginTicket, newTicket: boolean): Promise<void> {
    const reader = this.reader;
    if (!reader || this.submitting || this.state?.profile !== ticket.profile) return;
    this.submitting = true;
    this.status = '';
    try {
      if (newTicket) {
        try {
          await this.onSaveTicket(ticket);
        } catch {
          if (this.reader === reader) this.status = '设备无法保存操作编号，请重试。';
          return;
        }
        if (this.reader !== reader || this.state?.profile !== ticket.profile) return;
        this.pending = ticket;
        this.cancelReview();
      }
      await reader.submitPlugin(ticket);
      if (this.reader !== reader) return;
      await this.clearTicket();
      if (this.reader !== reader) return;
      this.detailOpen = false;
      this.tab = 'jobs';
      this.status = '主机已受理任务，可在操作记录查看结果。';
    } catch (error) {
      if (this.reader !== reader) return;
      if (error instanceof GatewayError && error.rejected) {
        await this.clearTicket();
        if (this.reader === reader) this.status = this.error(error, '主机拒绝了插件操作。');
      } else {
        this.tab = 'jobs';
        this.detailOpen = false;
        this.status = '任务结果待确认。可刷新核对，或用原编号重试同一请求。';
      }
    } finally {
      if (this.reader === reader) {
        this.submitting = false;
        void this.refresh();
      }
    }
  }

  private runtimeLabel(item: PluginItem): string {
    if (!Array.isArray(item.runtime) || !item.runtime.length) return '运行状态未报告';
    return item.runtime.slice(0, 8).map(row => pluginPhaseLabel(row?.phase)).join(' · ');
  }

  private filteredItems(): PluginItem[] {
    const text = this.filter.trim().toLowerCase();
    return (this.state?.items ?? []).filter(item => item.bundle && (!text || (item.name + ' ' +
      pluginText(item.displayName) + ' ' + pluginText(item.description)).toLowerCase().includes(text)));
  }

  private detailAction(): PluginAction {
    return this.state?.items.some(row => row.name === this.detail?.name) ? 'update' : 'install';
  }

  private canApplyDetails(): boolean {
    const detail = this.detail;
    const state = this.state;
    if (!detail || !state?.revision || !this.canManage() || !this.detailCanInstall || detail.bundle !== true ||
      (detail.protected && detail.name !== 'dsh-remote-plugin')) return false;
    const intent: PluginIntent = { id: '', name: detail.name, version: detail.version, action: this.detailAction(),
      revision: state.revision };
    return pluginIntentAllowed(state, intent);
  }

  @Builder
  private tabButton(tab: PluginTab, title: string) {
    Button(title).id('plugin_tab_' + tab).type(ButtonType.Normal).layoutWeight(1)
      .backgroundColor(this.tab === tab ? $r('app.color.accent') : $r('app.color.surface'))
      .fontColor(this.tab === tab ? Color.White : $r('app.color.ink'))
      .accessibilitySelected(this.tab === tab).onClick(() => this.chooseTab(tab))
  }

  @Builder
  private installedCard(item: PluginItem) {
    Column({ space: 6 }) {
      Text(pluginText(item.displayName) || item.name).fontSize(17).fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.ink')).width('100%')
      Text(item.name + (pluginText(item.version) ? ' · ' + pluginText(item.version) : '')).fontSize(13)
        .fontColor($r('app.color.muted')).wordBreak(WordBreak.BREAK_ALL).width('100%')
      if (pluginText(item.description)) {
        Text(pluginText(item.description)).fontSize(14).fontColor($r('app.color.ink')).width('100%')
      }
      Text((item.enabled ? '已配置启用' : '已配置停用') + ' · ' + this.runtimeLabel(item))
        .fontSize(13).fontColor($r('app.color.muted')).width('100%')
      Flex({ wrap: FlexWrap.Wrap }) {
        if (pluginName(item.name)) {
          Button('详情').id('plugin_details_' + item.name).type(ButtonType.Normal).height(34).margin(3)
            .onClick(() => { void this.openDetails(item.name, 'latest'); })
        }
        if (item.managed && !item.name.startsWith('@deepseek-ai/') && item.name !== 'dsh-remote-plugin') {
          Button(item.enabled ? '停用' : '启用').id('plugin_toggle_' + item.name).type(ButtonType.Normal)
            .height(34).margin(3).enabled(this.canManage() && typeof item.enabled === 'boolean')
            .onClick(() => { void this.begin(item.enabled ? 'disable' : 'enable', item.name); })
          Button('卸载').id('plugin_remove_' + item.name).type(ButtonType.Normal)
            .height(34).margin(3).enabled(this.canManage() && this.state?.capabilities?.preflight === true)
            .onClick(() => { void this.begin('remove', item.name); })
        }
      }.width('100%')
    }.width('100%').padding(12).borderRadius(12).backgroundColor($r('app.color.surface')).alignItems(HorizontalAlign.Start)
  }

  @Builder
  private installed() {
    TextInput({ text: this.filter, placeholder: '筛选已安装插件' }).id('plugin_filter').maxLength(80)
      .onChange(value => this.filter = value)
    if (this.state && !this.filteredItems().length) {
      Text('没有匹配的已安装插件。').fontSize(14).fontColor($r('app.color.muted')).width('100%')
    }
    ForEach(this.filteredItems(), (item: PluginItem) => {
      this.installedCard(item)
    }, (item: PluginItem) => item.name + ':' + String(item.enabled) + ':' + item.version + ':' + this.runtimeLabel(item))
    if (Array.isArray(this.state?.runtime) && this.state?.runtime?.length) {
      Button(this.showRuntime ? '收起运行状态' : '查看全部运行状态').id('plugin_runtime').type(ButtonType.Normal)
        .onClick(() => this.showRuntime = !this.showRuntime)
      if (this.showRuntime) {
        ForEach(this.state?.runtime ?? [], (row: RuntimePlugin) => {
          if (row?.name) {
            Text(pluginText(row.name) + ' · ' + pluginPhaseLabel(row.phase))
              .fontSize(13).fontColor($r('app.color.muted')).width('100%').wordBreak(WordBreak.BREAK_ALL)
          }
        }, (row: RuntimePlugin) => (row?.id ?? '') + ':' + row?.name + ':' + row?.phase)
      }
    }
  }

  @Builder
  private market() {
    if (this.indexes.length > 1) {
      Flex({ wrap: FlexWrap.Wrap }) {
        ForEach(this.indexes, (index: PluginIndex) => {
          Button(pluginLocalized(index.title) || '市场索引').type(ButtonType.Normal).margin(4).height(34)
            .accessibilitySelected(this.activeIndex === index.url)
            .onClick(() => {
              this.activeIndex = index.url;
              void this.searchMarket(false);
            })
        }, (index: PluginIndex) => index.url)
      }.width('100%')
    }
    Row({ space: 6 }) {
      TextInput({ text: this.query, placeholder: '搜索官方市场' }).id('plugin_market_query').maxLength(80)
        .layoutWeight(1).onChange(value => this.query = value)
      Button('搜索').id('plugin_market_search').type(ButtonType.Normal)
        .enabled(!!this.activeIndex).onClick(() => { void this.searchMarket(false); })
    }.width('100%')
    if (this.searching) {
      Text('正在查询市场…').fontSize(14).fontColor($r('app.color.muted')).width('100%')
    }
    if (this.marketStatus) {
      Text(this.marketStatus).id('plugin_market_status').fontSize(14).fontColor($r('app.color.muted')).width('100%')
    }
    if (!this.indexes.length && !this.searching) {
      Button('重读市场索引').type(ButtonType.Normal).onClick(() => { void this.loadMarketIndexes(); })
    }
    ForEach(this.marketItems, (row: PluginMarketItem) => {
      Column({ space: 6 }) {
        Text(pluginLocalized(row.title) || row.name).fontSize(17).fontColor($r('app.color.ink')).width('100%')
        Text(row.name + (row.version ? ' · ' + row.version : '')).fontSize(13)
          .fontColor($r('app.color.muted')).width('100%').wordBreak(WordBreak.BREAK_ALL)
        if (pluginLocalized(row.description)) {
          Text(pluginLocalized(row.description)).fontSize(14).fontColor($r('app.color.ink')).width('100%')
        }
        if (row.compatibility?.compatible === false) {
          Text('需要其他 DSH 版本').fontSize(13).fontColor($r('app.color.muted')).width('100%')
        }
        Button('查看版本').id('plugin_market_item_' + row.name).type(ButtonType.Normal).height(34).onClick(() => {
          void this.openDetails(row.name, pluginVersion(row.version) ? row.version ?? 'latest' : 'latest',
            row.installSupported === true && row.compatibility?.compatible !== false && pluginVersion(row.version));
        })
      }.width('100%').padding(12).borderRadius(12).backgroundColor($r('app.color.surface')).alignItems(HorizontalAlign.Start)
    }, (row: PluginMarketItem) => row.name + ':' + row.version)
    if (this.marketOffset !== undefined) {
      Button('加载更多').id('plugin_market_more').type(ButtonType.Normal).enabled(!this.searching)
        .onClick(() => { void this.searchMarket(true); })
    }
    Text('按包名查询').fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.ink')).width('100%')
    TextInput({ text: this.packageName, placeholder: '包名，例如 package-name' }).id('plugin_exact_name').maxLength(214)
      .onChange(value => this.packageName = value)
    Row({ space: 6 }) {
      TextInput({ text: this.packageVersion, placeholder: '留空查询最新版本' }).id('plugin_exact_version').maxLength(100)
        .layoutWeight(1).onChange(value => this.packageVersion = value)
      Button('查看').id('plugin_exact_lookup').type(ButtonType.Normal)
        .enabled(pluginName(this.packageName.trim()) &&
          (!this.packageVersion.trim() || pluginVersion(this.packageVersion.trim())))
        .onClick(() => { void this.openDetails(this.packageName, this.packageVersion); })
    }.width('100%')
  }

  @Builder
  private jobs() {
    if (this.pending) {
      Column({ space: 8 }) {
        Text('待核对任务 ' + this.pending.intent.id).id('plugin_pending').fontSize(14)
          .fontColor($r('app.color.ink')).width('100%').wordBreak(WordBreak.BREAK_ALL)
        Button('重试同一请求').id('plugin_retry_ticket').type(ButtonType.Normal)
          .enabled(this.ready && this.fresh && this.state?.writable === true && this.state.profile === this.pending.profile &&
            !this.submitting).onClick(() => { if (this.pending) void this.submit(this.pending, false); })
      }.width('100%').padding(12).borderRadius(12).backgroundColor($r('app.color.surface')).alignItems(HorizontalAlign.Start)
    }
    if (!this.state?.operations.length) {
      Text('主机暂无插件操作记录。').fontSize(14).fontColor($r('app.color.muted')).width('100%')
    }
    ForEach(this.state?.operations ?? [], (job: PluginJob) => {
      Column({ space: 6 }) {
        Text(pluginActionLabel(job.action) + ' ' + job.name + (job.version ? ' · ' + job.version : ''))
          .fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.ink')).width('100%')
        Text(pluginPhaseLabel(job.phase)).id('plugin_job_' + job.id)
          .fontSize(14).fontColor($r('app.color.muted')).width('100%')
        if (pluginText(job.message)) Text(pluginText(job.message, 1000)).fontSize(14).fontColor($r('app.color.ink')).width('100%')
        if (pluginText(job.log)) {
          Button(this.expandedJob === job.id ? '收起日志' : '展开日志').type(ButtonType.Normal).height(34)
            .onClick(() => this.expandedJob = this.expandedJob === job.id ? '' : job.id)
          if (this.expandedJob === job.id) {
            Text(pluginText(job.log, 4000)).fontSize(12).fontColor($r('app.color.muted')).width('100%')
              .wordBreak(WordBreak.BREAK_ALL).copyOption(CopyOptions.LocalDevice)
          }
        }
        if (job.canRestore && this.state?.capabilities?.restore === true) {
          Button('恢复更新前状态').id('plugin_restore_' + job.id).type(ButtonType.Normal).height(34)
            .enabled(this.canManage()).onClick(() => { void this.begin('restore', job.name, undefined, job.id); })
        }
      }.width('100%').padding(12).borderRadius(12).backgroundColor($r('app.color.surface')).alignItems(HorizontalAlign.Start)
    }, (job: PluginJob) => job.id + ':' + job.phase + ':' + job.canRestore + ':' + job.message + ':' + job.log?.length)
  }

  @Builder
  private details() {
    if (this.detailLoading) Text('正在读取插件详情…').fontSize(14).fontColor($r('app.color.muted')).width('100%')
    if (this.detailError) Text(this.detailError).fontSize(14).fontColor($r('app.color.danger')).width('100%')
    if (this.detail) {
      Text(this.detail.name).fontSize(20).fontWeight(FontWeight.Medium).fontColor($r('app.color.ink'))
        .width('100%').wordBreak(WordBreak.BREAK_ALL)
      Text('版本 ' + this.detail.version).id('plugin_detail_version').fontSize(14)
        .fontColor($r('app.color.muted')).width('100%')
      if (pluginText(this.detail.description)) {
        Text(pluginText(this.detail.description, 2000)).fontSize(15).fontColor($r('app.color.ink')).width('100%')
      }
      if (this.detail.bundle !== true) {
        Text('此版本未声明 DSH 插件。').fontSize(14).fontColor($r('app.color.muted')).width('100%')
      }
      if (this.canApplyDetails()) {
        Button('预检' + pluginActionLabel(this.detailAction())).id('plugin_begin_version').type(ButtonType.Normal).onClick(() => {
          if (this.detail) void this.begin(this.detailAction(), this.detail.name, this.detail.version);
        })
      }
      Button(this.readmeLoading ? '正在读取说明…' : '读取说明').id('plugin_readme').type(ButtonType.Normal)
        .enabled(!this.readmeLoading).onClick(() => { void this.loadReadme(); })
      if (this.readme) {
        if (this.readme.available && typeof this.readme.content === 'string') {
          Text('包级 README').fontSize(14).fontColor($r('app.color.muted')).width('100%')
          MarkdownView({ source: this.readme.content.slice(0, 100000), viewId: 'plugin_readme_body' })
          if (this.readme.truncated) Text('较长的说明已截断。').fontSize(13).fontColor($r('app.color.muted')).width('100%')
        } else {
          Text('此包暂无 README。').fontSize(14).fontColor($r('app.color.muted')).width('100%')
        }
      }
    }
  }

  @Builder
  private confirmation() {
    if (this.review) {
      Text('确认' + pluginActionLabel(this.review.intent.action)).fontSize(20).fontWeight(FontWeight.Bold)
        .fontColor($r('app.color.ink')).width('100%')
      Text(this.review.intent.name + (this.review.intent.version ? ' · ' + this.review.intent.version : '') +
        ' · ' + this.review.profile).fontSize(15).fontColor($r('app.color.ink')).width('100%')
      Text('配置修改在重启 DSH 后生效。').fontSize(14).fontColor($r('app.color.muted')).width('100%')
      if (this.review.intent.name === 'dsh-remote-plugin' && this.review.intent.action === 'update') {
        Text('这是主机 Remote 插件的更新，重启期间连接可能短暂中断。').fontSize(14)
          .fontColor($r('app.color.muted')).width('100%')
      }
      if (this.review.intent.action === 'restore') {
        Text('恢复该任务开始前备份的插件及配置。').fontSize(14).fontColor($r('app.color.muted')).width('100%')
      }
      if (this.preflighting) {
        Text('正在检查版本和主机发布年龄规则…').id('plugin_preflighting').fontSize(14)
          .fontColor($r('app.color.muted')).width('100%')
      }
      if (this.plan) {
        if (this.plan.baselineWarning) {
          Text(pluginText(this.plan.baselineWarning, 1500)).fontSize(14).fontColor($r('app.color.danger')).width('100%')
        }
        if (this.needsConsent()) {
          Text('发布年龄要求 ' + this.plan.minutes + ' 分钟').fontSize(15).fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.ink')).width('100%')
          ForEach(this.plan.blockers, (row: PluginBlocker) => {
            Text(row.name + '@' + row.version + ' · 可用时间 ' + new Date(row.eligibleAt).toLocaleString())
              .fontSize(13).fontColor($r('app.color.ink')).width('100%').wordBreak(WordBreak.BREAK_ALL)
          }, (row: PluginBlocker) => row.name + '@' + row.version)
          ForEach(this.plan.ruleChanges, (rule: string, index: number) => {
            Text(rule).fontSize(13).fontColor($r('app.color.muted')).width('100%').wordBreak(WordBreak.BREAK_ALL)
          }, (rule: string, index: number) => String(index) + ':' + rule)
          Row({ space: 8 }) {
            Toggle({ type: ToggleType.Checkbox, isOn: this.consent }).id('plugin_policy_consent')
              .accessibilityText('批准列出的精确版本豁免与规则调整').onChange(value => this.consent = value)
            Text('批准列出的精确版本豁免与规则调整').fontSize(14).fontColor($r('app.color.ink')).layoutWeight(1)
          }.width('100%')
        }
      }
      Row({ space: 8 }) {
        Button('取消').id('plugin_cancel').type(ButtonType.Normal).enabled(!this.submitting).onClick(() => this.cancelReview())
        Button('确认提交').id('plugin_confirm').enabled(this.canConfirm()).onClick(() => { void this.confirm(); })
      }.width('100%')
    }
  }

  build() {
    Column({ space: 12 }) {
      Row({ space: 10 }) {
        Button('返回').id('plugin_back').type(ButtonType.Normal).onClick(() => this.back())
        Text('主机插件').fontSize(24).fontWeight(FontWeight.Bold).fontColor($r('app.color.ink')).layoutWeight(1)
        Button('刷新').id('plugin_refresh').type(ButtonType.Normal).enabled(!this.reading)
          .onClick(() => { this.status = ''; void this.refresh(); })
      }.width('100%')
      if (this.state) {
        Text((this.state.profile || '当前主机') + (this.state.writable ? '' : ' · 只读'))
          .id('plugin_profile').fontSize(14).fontColor($r('app.color.muted')).width('100%')
        if (this.state.pendingRestart) {
          Text('有插件改动待重启 DSH 生效。').id('plugin_restart_needed').fontSize(14).fontColor($r('app.color.muted')).width('100%')
        }
      } else if (this.reading) {
        Text('正在读取主机插件…').fontSize(14).fontColor($r('app.color.muted')).width('100%')
      }
      if (this.status) Text(this.status).id('plugin_status').fontSize(14).fontColor($r('app.color.muted')).width('100%')
      if (!this.detailOpen && !this.review) {
        Row({ space: 6 }) {
          this.tabButton('installed', '已安装')
          this.tabButton('market', '发现')
          this.tabButton('jobs', '操作记录')
        }.width('100%')
      }
      Scroll() {
        Column({ space: 10 }) {
          if (this.review) this.confirmation()
          else if (this.detailOpen) this.details()
          else if (this.tab === 'installed') this.installed()
          else if (this.tab === 'market') this.market()
          else this.jobs()
        }.width('100%').alignItems(HorizontalAlign.Start)
      }.width('100%').layoutWeight(1).align(Alignment.Top)
    }.id('plugin_center_page').width('100%').height('100%').constraintSize({ maxWidth: 720 }).padding(16)
  }
}
