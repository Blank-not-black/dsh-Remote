import { LengthMetrics } from '@kit.ArkUI';
import { util } from '@kit.ArkTS';
import type { Connection } from '../services/ConnectionStore';
import { Gateway, GatewayError, PluginReadme } from '../services/Gateway';
import { PLUGIN_BATCH_LIMIT, PLUGIN_BATCH_NAME, PluginAction, PluginBatchOffer, PluginBlocker, PluginDetails,
  PluginIndex, PluginIntent, PluginItem, PluginJob, PluginLockReview, PluginMarketItem, PluginPlan, PluginState,
  PluginTarget, PluginTargetResult, PluginTicket, RuntimePlugin, comparePluginTargets, comparePluginVersions,
  legacyPluginLockAllowed, matchingPluginJob, pluginActionLabel, pluginBatchSkip, pluginIntentAllowed, pluginLocalized,
  pluginName, pluginPhaseLabel, pluginRevision, pluginSelfUpdate, pluginTargetResults, pluginText, pluginVersion, requiresPluginPlan,
  validPluginPlan } from '../services/Plugins';
import { MarkdownView } from './MarkdownView';
import { CONTROL_HEIGHT, FONT, PALETTE_KEY, SPACE, palette } from '../services/Appearance';
import { UiChip, UiGroup, UiGroupHead, UiIconButton, UiPageHead, UiPrimaryButton } from './UiKit';

type PluginTab = 'installed' | 'market' | 'jobs';

@Component
export struct PluginCenterPage {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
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
  @State private batchOpen: boolean = false;
  @State private batchChecking: boolean = false;
  @State private batchProgress: string = '';
  @State private batchError: string = '';
  @State private batchOffers: PluginBatchOffer[] = [];
  @State private batchSelected: string[] = [];
  @State private batchSkipped: string[] = [];
  @State private showBatchSkipped: boolean = false;
  @State private lockReview?: PluginLockReview = undefined;
  private reader?: Gateway;
  private marketGeneration: number = 0;
  private detailGeneration: number = 0;
  private planGeneration: number = 0;
  private batchGeneration: number = 0;
  private batchRevision: string = '';
  private batchProfile: string = '';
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
    } else if (this.lockReview) {
      this.lockReview = undefined;
    } else if (this.batchOpen) {
      this.closeBatch();
    } else if (this.lockReview) {
      this.lockReview = undefined;
    } else if (this.batchOpen) {
      this.closeBatch();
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
      !this.pending && !this.submitting && !this.review && !this.lockReview && !this.batchChecking;
  }

  private canBatch(): boolean {
    return this.canManage() && this.state?.capabilities?.updateAll === true &&
      this.state.capabilities.preflight === true && pluginRevision(this.state.revision);
  }

  private closeBatch(): void {
    this.batchGeneration++;
    this.batchOpen = false;
    this.batchChecking = false;
  }

  private async checkBatch(): Promise<void> {
    const reader = this.reader;
    if (!reader || !this.canBatch()) return;
    const generation = ++this.batchGeneration;
    const current = (): boolean => this.reader === reader && this.batchGeneration === generation;
    this.batchOpen = true;
    this.batchChecking = true;
    this.batchProgress = '正在读取当前主机插件清单…';
    this.batchError = '';
    this.batchOffers = [];
    this.batchSelected = [];
    this.batchSkipped = [];
    this.showBatchSkipped = false;
    this.batchRevision = '';
    this.batchProfile = '';
    this.status = '';
    try {
      const start = await reader.pluginState();
      if (!current()) return;
      if (!start.writable || start.busy || start.capabilities?.updateAll !== true ||
        start.capabilities.preflight !== true || !start.profile || !start.revision || !pluginRevision(start.revision)) {
        throw new GatewayError('主机无法开始批量更新，请刷新并核对权限和任务状态。');
      }
      const candidates: PluginItem[] = [];
      const skipped: string[] = [];
      const offers: PluginBatchOffer[] = [];
      const seen = new Set<string>();
      for (const item of start.items) {
        if (seen.has(item.name)) continue;
        seen.add(item.name);
        const reason = pluginBatchSkip(item);
        if (reason) skipped.push(item.name + ' · ' + reason);
        else candidates.push(item);
      }
      if (candidates.length > PLUGIN_BATCH_LIMIT) {
        throw new GatewayError('可检查的插件超过单批 100 项，请逐个更新。');
      }
      let checked = 0;
      this.batchProgress = '正在检查更新 0/' + candidates.length;
      for (let offset = 0; offset < candidates.length && current(); offset += 4) {
        await Promise.all(candidates.slice(offset, offset + 4).map(async (item: PluginItem) => {
          try {
            const latest = await reader.pluginDetails(item.name, 'latest');
            if (!current()) return;
            const order = comparePluginVersions(latest.version, item.version);
            if (latest.bundle && order !== null && order > 0 && (!latest.protected || item.name === 'dsh-remote-plugin')) {
              offers.push({ name: item.name, fromVersion: item.version ?? '', version: latest.version });
            } else {
              skipped.push(item.name + ' · ' + (order !== null && order <= 0 ?
                '已是最新或更高版本' : '目标版本不可批量更新'));
            }
          } catch {
            if (current()) skipped.push(item.name + ' · 无法检查最新版本');
          } finally {
            if (current()) this.batchProgress = '正在检查更新 ' + (++checked) + '/' + candidates.length;
          }
        }));
      }
      if (!current()) return;
      const finish = await reader.pluginState();
      if (!current()) return;
      this.state = finish;
      this.fresh = true;
      if (finish.profile !== start.profile || finish.revision !== start.revision || finish.busy || !finish.writable ||
        finish.capabilities?.updateAll !== true || finish.capabilities.preflight !== true) {
        throw new GatewayError('检查期间主机配置或权限已变化，请重新检查。');
      }
      this.batchRevision = start.revision;
      this.batchProfile = start.profile;
      this.batchOffers = offers.sort(comparePluginTargets);
      this.batchSelected = this.batchOffers.map(row => row.name);
      this.batchSkipped = skipped.sort((a, b) => a.localeCompare(b));
    } catch (error) {
      if (current()) this.batchError = this.error(error as Object, '无法检查插件更新。');
    } finally {
      if (current()) this.batchChecking = false;
    }
  }

  private setBatchSelected(name: string, checked: boolean): void {
    const selected = this.batchSelected.filter(value => value !== name);
    if (checked) selected.push(name);
    this.batchSelected = selected;
  }

  private canReviewBatch(): boolean {
    return this.canBatch() && this.state?.profile === this.batchProfile && this.state.revision === this.batchRevision &&
      this.batchSelected.length > 0;
  }

  private async reviewBatch(): Promise<void> {
    if (!this.canReviewBatch()) return;
    const targets = this.batchOffers.filter(row => this.batchSelected.includes(row.name)).map((row): PluginTarget =>
      ({ name: row.name, version: row.version }));
    await this.begin('update-all', PLUGIN_BATCH_NAME, undefined, undefined, targets);
  }

  private canReviewLock(): boolean {
    const state = this.state;
    return this.ready && this.fresh && !this.submitting && !this.pending && typeof state?.profile === 'string' &&
      !!state.revision && !!state.recovery && legacyPluginLockAllowed(state,
        { id: state.recovery.id, revision: state.revision, profile: state.profile });
  }

  private openLockReview(): void {
    const state = this.state;
    if (!this.canReviewLock() || !state?.profile || !state.revision || !state.recovery) return;
    this.lockReview = { id: state.recovery.id, revision: state.revision, profile: state.profile };
    this.status = '';
  }

  private async recoverLock(): Promise<void> {
    const reader = this.reader;
    const review = this.lockReview;
    if (!reader || !review || !this.canReviewLock() || !legacyPluginLockAllowed(this.state, review)) return;
    this.submitting = true;
    this.status = '';
    try {
      await reader.recoverPluginLock(review);
      if (this.reader === reader) this.status = '已解除旧任务锁，可在操作记录查看状态。';
    } catch (error) {
      if (this.reader === reader) this.status = this.error(error as Object, '解除结果待核对，请查看主机状态。');
    } finally {
      if (this.reader === reader) {
        this.submitting = false;
        this.lockReview = undefined;
        this.tab = 'jobs';
        void this.refresh();
      }
    }
  }

  private async begin(action: PluginAction, name: string, version?: string, restoreFrom?: string,
    targets?: PluginTarget[]): Promise<void> {
    const state = this.state;
    const reader = this.reader;
    if (!state?.profile || !state.revision || !reader || !this.canManage()) return;
    const intent: PluginIntent = { id: util.generateRandomUUID(), revision: state.revision, action: action,
      name: name, version: version, restoreFrom: restoreFrom, targets: targets };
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
    if (review.intent.action === 'update-all' && this.plan?.targets?.every(target =>
      this.state?.items.find(item => item.name === target.name)?.version === target.fromVersion) !== true) return false;
    return !requiresPluginPlan(review.intent.action) ||
      (validPluginPlan(this.plan, review.intent, Date.now()) && (!this.needsConsent() || this.consent));
  }

  private async confirm(): Promise<void> {
    const review = this.review;
    if (!review || !this.canConfirm()) return;
    const intent: PluginIntent = { id: review.intent.id, revision: review.intent.revision, action: review.intent.action,
      name: review.intent.name, version: review.intent.version, targets: review.intent.targets, restoreFrom: review.intent.restoreFrom,
      preflightKey: this.plan?.key, confirmReleasePolicy: this.needsConsent() && this.consent,
      confirmSelfUpdate: pluginSelfUpdate(review.intent),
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
      this.closeBatch();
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
        this.closeBatch();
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

  // 危险操作 chip（卸载）：errorSoft 底 + errorLine 描边 + error 字，32 高、圆角 9。
  // 1px 描边必须画在外层容器：内层 Button 同时设 border + borderRadius 时，外层 clip(true) 会在
  // 四个圆角处把描边裁成断框（docs/harmonyos-ui-parity.md §4.5）。
  @Builder
  private dangerChip(label: string, controlId: string, enabled: () => boolean, action: () => void) {
    Column() {
      Button(label)
        .type(ButtonType.Normal)
        .height('100%')
        .padding({ left: SPACE.md, right: SPACE.md })
        .backgroundColor(Color.Transparent)
        .fontSize(FONT.button)
        .fontWeight(FontWeight.Medium)
        .fontColor(palette(this.paletteId).error)
        .enabled(enabled())
        .id(controlId)
        .onClick(action)
    }
    .height(CONTROL_HEIGHT.mini)
    .backgroundColor(palette(this.paletteId).errorSoft)
    .border({ width: 1, color: palette(this.paletteId).errorLine })
    .borderRadius(9)
    .clip(true)
    .opacity(enabled() ? 1 : 0.45)
  }

  // Tab / 分段（已安装 / 发现 / 操作记录）：容器 bg2 + 1px line + 圆角 10，
  // 选中项 accentSoft 底 + accentText 700，未选中 muted；id 仍落在每个分段的 Button 上。
  @Builder
  private segment(tab: PluginTab, title: string) {
    Column() {
      Button(title)
        .type(ButtonType.Normal)
        .width('100%')
        .height('100%')
        .padding({ left: SPACE.xs, right: SPACE.xs })
        .backgroundColor(Color.Transparent)
        .fontSize(FONT.body)
        .fontWeight(this.tab === tab ? FontWeight.Bold : FontWeight.Normal)
        .fontColor(this.tab === tab ? palette(this.paletteId).accentText : palette(this.paletteId).muted)
        .id('plugin_tab_' + tab)
        .accessibilitySelected(this.tab === tab)
        .onClick(() => this.chooseTab(tab))
    }
    .layoutWeight(1)
    .height('100%')
    .backgroundColor(this.tab === tab ? palette(this.paletteId).accentSoft : Color.Transparent)
  }

  @Builder
  private tabs() {
    Row() {
      this.segment('installed', '已安装')
      this.segment('market', '发现')
      this.segment('jobs', '操作记录')
    }
    .width('100%')
    .height(CONTROL_HEIGHT.mini)
    .backgroundColor(palette(this.paletteId).bg2)
    .border({ width: 1, color: palette(this.paletteId).line })
    .borderRadius(10)
    .clip(true)
  }

  @Builder
  private installedRow(item: PluginItem, index: number) {
    Column({ space: 6 }) {
      Text(pluginText(item.displayName) || item.name).fontSize(15).fontWeight(600)
        .fontColor(palette(this.paletteId).ink).width('100%')
      Text(item.name + (pluginText(item.version) ? ' · ' + pluginText(item.version) : '')).fontSize(13)
        .fontColor(palette(this.paletteId).muted).wordBreak(WordBreak.BREAK_ALL).width('100%')
      if (pluginText(item.description)) {
        Text(pluginText(item.description)).fontSize(14).fontColor(palette(this.paletteId).ink).width('100%')
      }
      Text((item.enabled ? '已配置启用' : '已配置停用') + ' · ' + this.runtimeLabel(item))
        .fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
      Flex({ wrap: FlexWrap.Wrap,
        space: { main: LengthMetrics.vp(SPACE.sm), cross: LengthMetrics.vp(SPACE.sm) } }) {
        if (pluginName(item.name)) {
          UiChip({ label: '详情', viewId: 'plugin_details_' + item.name,
            onTap: () => { void this.openDetails(item.name, 'latest'); } }).id('plugin_details_' + item.name)
        }
        if (item.managed && !item.name.startsWith('@deepseek-ai/') && item.name !== 'dsh-remote-plugin') {
          UiChip({ label: item.enabled ? '停用' : '启用', viewId: 'plugin_toggle_' + item.name,
            isEnabled: this.canManage() && typeof item.enabled === 'boolean',
            onTap: () => { void this.begin(item.enabled ? 'disable' : 'enable', item.name); } })
            .id('plugin_toggle_' + item.name)
          this.dangerChip('卸载', 'plugin_remove_' + item.name,
            () => this.canManage() && this.state?.capabilities?.preflight === true,
            () => { void this.begin('remove', item.name); })
        }
      }.width('100%')
    }.width('100%').padding({ left: 14, right: 14, top: 12, bottom: 12 })
      .constraintSize({ minHeight: 56 })
      .border({ width: { top: index === 0 ? 0 : 1 }, color: palette(this.paletteId).line })
      .alignItems(HorizontalAlign.Start)
  }

  @Builder
  private installed() {
    if (this.state?.capabilities?.updateAll === true) {
      Row() {
        UiChip({ label: '检查批量更新', viewId: 'plugin_batch_open', isEnabled: this.canBatch(),
          onTap: () => { void this.checkBatch(); } }).id('plugin_batch_open')
      }.width('100%')
    }
    this.legacyLockNotice()
    TextInput({ text: this.filter, placeholder: '筛选已安装插件' }).id('plugin_filter').maxLength(80)
      .height(CONTROL_HEIGHT.input)
      .fontSize(FONT.title)
      .fontColor(palette(this.paletteId).ink)
      .placeholderColor(palette(this.paletteId).muted)
      .backgroundColor(palette(this.paletteId).bg2)
      .borderRadius(12)
      .border({ width: 1, color: palette(this.paletteId).line })
      .onChange(value => this.filter = value)
    if (this.state && !this.filteredItems().length) {
      Text('没有匹配的已安装插件。').fontSize(14).fontColor(palette(this.paletteId).muted).width('100%')
    }
    if (this.filteredItems().length) {
      Column() {
        UiGroupHead({ title: '已安装', viewId: 'plugin_installed_head' })
        UiGroup({ viewId: 'plugin_installed_group', translucent: true }) {
          ForEach(this.filteredItems(), (item: PluginItem, index: number) => {
            this.installedRow(item, index)
          }, (item: PluginItem) => item.name + ':' + String(item.enabled) + ':' + item.version + ':' +
            this.runtimeLabel(item))
        }
      }.width('100%').alignItems(HorizontalAlign.Start)
    }
    if (Array.isArray(this.state?.runtime) && this.state?.runtime?.length) {
      Row() {
        UiChip({ label: this.showRuntime ? '收起运行状态' : '查看全部运行状态', viewId: 'plugin_runtime',
          onTap: () => this.showRuntime = !this.showRuntime }).id('plugin_runtime')
      }.width('100%')
      if (this.showRuntime) {
        UiGroup({ viewId: 'plugin_runtime_group', translucent: true }) {
          ForEach(this.state?.runtime ?? [], (row: RuntimePlugin, index: number) => {
            if (row?.name) {
              Text(pluginText(row.name) + ' · ' + pluginPhaseLabel(row.phase))
                .fontSize(13).fontColor(palette(this.paletteId).muted).width('100%').wordBreak(WordBreak.BREAK_ALL)
                .padding({ left: 14, right: 14, top: 10, bottom: 10 })
                .border({ width: { top: index === 0 ? 0 : 1 }, color: palette(this.paletteId).line })
            }
          }, (row: RuntimePlugin) => (row?.id ?? '') + ':' + row?.name + ':' + row?.phase)
        }
      }
    }
  }

  @Builder
  private legacyLockNotice() {
    if (this.state?.recovery) {
      Text(pluginText(this.state.recovery.reason) || '主机有旧插件任务锁待人工核对。')
        .fontSize(FONT.body).fontColor(palette(this.paletteId).muted).width('100%')
      Row() {
        UiChip({ label: '核对旧任务锁', viewId: 'plugin_lock_open', isEnabled: this.canReviewLock(),
          onTap: () => this.openLockReview() }).id('plugin_lock_open')
      }.width('100%')
    }
  }

  @Builder
  private legacyLockConfirmation() {
    if (this.lockReview) {
      Column({ space: SPACE.md }) {
        Text('解除旧任务锁').fontSize(FONT.title).fontWeight(600)
          .fontColor(palette(this.paletteId).ink).width('100%')
        Text('请在主机确认安装或卸载进程已经退出。解除锁定会保留当前文件和备份。')
          .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width('100%')
        Text(this.lockReview.profile + ' · ' + this.lockReview.id).fontSize(FONT.meta)
          .fontColor(palette(this.paletteId).muted)
          .width('100%').wordBreak(WordBreak.BREAK_ALL)
        Row({ space: SPACE.sm }) {
          UiPrimaryButton({ label: '已确认进程退出，解除锁定', viewId: 'plugin_lock_confirm',
            isEnabled: this.canReviewLock() && legacyPluginLockAllowed(this.state, this.lockReview),
            onTap: () => { void this.recoverLock(); } })
            .layoutWeight(1).id('plugin_lock_confirm')
          UiChip({ label: '取消', viewId: 'plugin_lock_cancel', isEnabled: !this.submitting,
            onTap: () => this.lockReview = undefined }).id('plugin_lock_cancel')
        }.width('100%').alignItems(VerticalAlign.Center)
      }
      .width('100%').alignItems(HorizontalAlign.Start).padding(SPACE.xl)
      .backgroundColor(palette(this.paletteId).bg2)
      .border({ width: 1, color: palette(this.paletteId).line })
      .borderRadius(18)
    }
  }

  @Builder
  private batchUpdates() {
    Column({ space: SPACE.md }) {
      Text('批量更新').fontSize(FONT.title).fontWeight(600).fontColor(palette(this.paletteId).ink)
        .width('100%')
      if (this.batchChecking) {
        Text(this.batchProgress).id('plugin_batch_progress').fontSize(FONT.meta)
          .fontColor(palette(this.paletteId).muted).width('100%')
        Row() {
          UiChip({ label: '取消检查', viewId: 'plugin_batch_cancel', onTap: () => this.closeBatch() })
            .id('plugin_batch_cancel')
        }.width('100%')
      } else {
        if (this.batchError) {
          Text(this.batchError).id('plugin_batch_error').fontSize(FONT.body)
            .fontColor(palette(this.paletteId).error).width('100%')
        } else {
          Text(this.batchOffers.length ? '已选 ' + this.batchSelected.length + ' / ' + this.batchOffers.length :
            '没有可批量更新的插件。').id('plugin_batch_selection').fontSize(FONT.body)
            .fontColor(palette(this.paletteId).ink).width('100%')
        }
        ForEach(this.batchOffers, (row: PluginBatchOffer) => {
          Row({ space: 10 }) {
            Toggle({ type: ToggleType.Checkbox, isOn: this.batchSelected.includes(row.name) })
              .id('plugin_batch_pick_' + row.name).accessibilityText('更新 ' + row.name)
              .enabled(!this.submitting).onChange(value => this.setBatchSelected(row.name, value))
            Text(row.name + ' · ' + row.fromVersion + ' → ' + row.version).fontSize(FONT.body)
              .fontColor(palette(this.paletteId).ink).layoutWeight(1).wordBreak(WordBreak.BREAK_ALL)
          }.width('100%')
        }, (row: PluginBatchOffer) => row.name)
        Row({ space: SPACE.sm }) {
          UiChip({ label: '重新检查', viewId: 'plugin_batch_rescan', isEnabled: this.canBatch(),
            onTap: () => { void this.checkBatch(); } }).id('plugin_batch_rescan')
          if (this.batchOffers.length) {
            UiPrimaryButton({ label: '预检所选', viewId: 'plugin_batch_preview', isEnabled: this.canReviewBatch(),
              onTap: () => { void this.reviewBatch(); } }).layoutWeight(1).id('plugin_batch_preview')
          }
        }.width('100%').alignItems(VerticalAlign.Center)
        if (this.batchSkipped.length) {
          Row() {
            UiChip({ label: (this.showBatchSkipped ? '收起' : '查看') + '跳过项（' + this.batchSkipped.length + '）',
              viewId: 'plugin_batch_skipped', onTap: () => this.showBatchSkipped = !this.showBatchSkipped })
              .id('plugin_batch_skipped')
          }.width('100%')
          if (this.showBatchSkipped) {
            ForEach(this.batchSkipped, (row: string) => {
              Text(row).fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width('100%')
                .wordBreak(WordBreak.BREAK_ALL)
            }, (row: string, index: number) => index + ':' + row)
          }
        }
      }
    }
    .width('100%').alignItems(HorizontalAlign.Start).padding(SPACE.xl)
    .backgroundColor(palette(this.paletteId).bg2)
    .border({ width: 1, color: palette(this.paletteId).line })
    .borderRadius(18)
  }

  // 市场索引 tab：与插件中心的 Tab 同一套分段语言（容器 bg2 + 1px line + 圆角 10）。
  @Builder
  private marketIndexTab(index: PluginIndex) {
    Column() {
      Button(pluginLocalized(index.title) || '市场索引')
        .type(ButtonType.Normal)
        .width('100%')
        .height('100%')
        .padding({ left: SPACE.xs, right: SPACE.xs })
        .backgroundColor(Color.Transparent)
        .fontSize(FONT.body)
        .fontWeight(this.activeIndex === index.url ? FontWeight.Bold : FontWeight.Normal)
        .fontColor(this.activeIndex === index.url ?
          palette(this.paletteId).accentText : palette(this.paletteId).muted)
        .accessibilitySelected(this.activeIndex === index.url)
        .onClick(() => {
          this.activeIndex = index.url;
          void this.searchMarket(false);
        })
    }
    .layoutWeight(1)
    .height('100%')
    .backgroundColor(this.activeIndex === index.url ? palette(this.paletteId).accentSoft : Color.Transparent)
  }

  @Builder
  private market() {
    if (this.indexes.length > 1) {
      Row() {
        ForEach(this.indexes, (index: PluginIndex) => {
          this.marketIndexTab(index)
        }, (index: PluginIndex) => index.url)
      }
      .width('100%')
      .height(CONTROL_HEIGHT.mini)
      .backgroundColor(palette(this.paletteId).bg2)
      .border({ width: 1, color: palette(this.paletteId).line })
      .borderRadius(10)
      .clip(true)
    }
    Row({ space: SPACE.sm }) {
      TextInput({ text: this.query, placeholder: '搜索官方市场' }).id('plugin_market_query').maxLength(80)
        .layoutWeight(1)
        .height(CONTROL_HEIGHT.input)
        .fontSize(FONT.title)
        .fontColor(palette(this.paletteId).ink)
        .placeholderColor(palette(this.paletteId).muted)
        .backgroundColor(palette(this.paletteId).bg2)
        .borderRadius(12)
        .border({ width: 1, color: palette(this.paletteId).line })
        .onChange(value => this.query = value)
      UiChip({ label: '搜索', viewId: 'plugin_market_search', isEnabled: !!this.activeIndex,
        onTap: () => { void this.searchMarket(false); } }).id('plugin_market_search')
    }.width('100%').alignItems(VerticalAlign.Center)
    if (this.searching) {
      Text('正在查询市场…').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width('100%')
    }
    if (this.marketStatus) {
      Text(this.marketStatus).id('plugin_market_status').fontSize(FONT.meta)
        .fontColor(palette(this.paletteId).muted).width('100%')
    }
    if (!this.indexes.length && !this.searching) {
      Row() {
        UiChip({ label: '重读市场索引', viewId: 'plugin_market_reload',
          onTap: () => { void this.loadMarketIndexes(); } })
      }.width('100%')
    }
    if (this.marketItems.length) {
      Column() {
        UiGroupHead({ title: '市场结果', viewId: 'plugin_market_head' })
        UiGroup({ viewId: 'plugin_market_group', translucent: true }) {
          ForEach(this.marketItems, (row: PluginMarketItem, index: number) => {
            Column({ space: 6 }) {
              Text(pluginLocalized(row.title) || row.name).fontSize(FONT.title).fontWeight(600)
                .fontColor(palette(this.paletteId).ink).width('100%')
              Text(row.name + (row.version ? ' · ' + row.version : '')).fontSize(FONT.meta)
                .fontColor(palette(this.paletteId).muted).width('100%').wordBreak(WordBreak.BREAK_ALL)
              if (pluginLocalized(row.description)) {
                Text(pluginLocalized(row.description)).fontSize(FONT.body)
                  .fontColor(palette(this.paletteId).ink).width('100%')
              }
              if (row.compatibility?.compatible === false) {
                Text('需要其他 DSH 版本').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width('100%')
              }
              Row() {
                UiChip({ label: '查看版本', viewId: 'plugin_market_item_' + row.name, onTap: () => {
                  void this.openDetails(row.name, pluginVersion(row.version) ? row.version ?? 'latest' : 'latest',
                    row.installSupported === true && row.compatibility?.compatible !== false && pluginVersion(row.version));
                } }).id('plugin_market_item_' + row.name)
              }.width('100%')
            }.width('100%').padding({ left: 14, right: 14, top: 12, bottom: 12 })
              .constraintSize({ minHeight: 56 })
              .border({ width: { top: index === 0 ? 0 : 1 }, color: palette(this.paletteId).line })
              .alignItems(HorizontalAlign.Start)
          }, (row: PluginMarketItem) => row.name + ':' + row.version)
        }
      }.width('100%').alignItems(HorizontalAlign.Start)
    }
    if (this.marketOffset !== undefined) {
      Row() {
        UiChip({ label: '加载更多', viewId: 'plugin_market_more', isEnabled: !this.searching,
          onTap: () => { void this.searchMarket(true); } }).id('plugin_market_more')
      }.width('100%')
    }
    Column({ space: SPACE.md }) {
      Text('按包名查询').fontSize(FONT.title).fontWeight(600).fontColor(palette(this.paletteId).ink)
        .width('100%')
      TextInput({ text: this.packageName, placeholder: '包名，例如 package-name' }).id('plugin_exact_name')
        .maxLength(214)
        .height(CONTROL_HEIGHT.input)
        .fontSize(FONT.title)
        .fontColor(palette(this.paletteId).ink)
        .placeholderColor(palette(this.paletteId).muted)
        .backgroundColor(palette(this.paletteId).bg2)
        .borderRadius(12)
        .border({ width: 1, color: palette(this.paletteId).line })
        .onChange(value => this.packageName = value)
      Row({ space: SPACE.sm }) {
        TextInput({ text: this.packageVersion, placeholder: '留空查询最新版本' }).id('plugin_exact_version')
          .maxLength(100)
          .layoutWeight(1)
          .height(CONTROL_HEIGHT.input)
          .fontSize(FONT.title)
          .fontColor(palette(this.paletteId).ink)
          .placeholderColor(palette(this.paletteId).muted)
          .backgroundColor(palette(this.paletteId).bg2)
          .borderRadius(12)
          .border({ width: 1, color: palette(this.paletteId).line })
          .onChange(value => this.packageVersion = value)
        UiChip({ label: '查看', viewId: 'plugin_exact_lookup',
          isEnabled: pluginName(this.packageName.trim()) &&
            (!this.packageVersion.trim() || pluginVersion(this.packageVersion.trim())),
          onTap: () => { void this.openDetails(this.packageName, this.packageVersion); } })
          .id('plugin_exact_lookup')
      }.width('100%').alignItems(VerticalAlign.Center)
    }
    .width('100%').alignItems(HorizontalAlign.Start).padding(SPACE.xl)
    .backgroundColor(palette(this.paletteId).surface)
    .border({ width: 1, color: palette(this.paletteId).line })
    .borderRadius(18)
  }

  @Builder
  private jobs() {
    this.legacyLockNotice()
    if (this.pending) {
      Column({ space: SPACE.md }) {
        Text('待核对任务 ' + this.pending.intent.id).id('plugin_pending').fontSize(FONT.body)
          .fontColor(palette(this.paletteId).ink).width('100%').wordBreak(WordBreak.BREAK_ALL)
        Row() {
          UiChip({ label: '重试同一请求', viewId: 'plugin_retry_ticket',
            isEnabled: this.ready && this.fresh && this.state?.writable === true &&
              this.state.profile === this.pending.profile && !this.submitting,
            onTap: () => { if (this.pending) void this.submit(this.pending, false); } })
            .id('plugin_retry_ticket')
        }.width('100%')
      }.width('100%').padding(SPACE.xl).borderRadius(18).backgroundColor(palette(this.paletteId).bg2)
        .alignItems(HorizontalAlign.Start)
        .border({ width: 1, color: palette(this.paletteId).line })
    }
    if (!this.state?.operations.length) {
      Text('主机暂无插件操作记录。').fontSize(FONT.body).fontColor(palette(this.paletteId).muted).width('100%')
    }
    if ((this.state?.operations.length ?? 0) > 0) {
      Column() {
        UiGroupHead({ title: '任务记录', viewId: 'plugin_jobs_head' })
        UiGroup({ viewId: 'plugin_jobs_group', translucent: true }) {
          ForEach(this.state?.operations ?? [], (job: PluginJob, index: number) => {
            Column({ space: 6 }) {
              Text(job.name === PLUGIN_BATCH_NAME ? pluginActionLabel(job.action) :
                pluginActionLabel(job.action) + ' ' + job.name + (job.version ? ' · ' + job.version : ''))
                .fontSize(15).fontWeight(600).fontColor(palette(this.paletteId).ink).width('100%')
              Text(pluginPhaseLabel(job.phase)).id('plugin_job_' + job.id)
                .fontSize(14).fontColor(palette(this.paletteId).muted).width('100%')
              if (pluginText(job.message)) Text(pluginText(job.message, 1000)).fontSize(14).fontColor(palette(this.paletteId).ink).width('100%')
              ForEach(pluginTargetResults(job), (row: PluginTargetResult) => {
                Text(row.name + ' · ' + row.fromVersion + ' → ' + row.version + ' · ' + pluginPhaseLabel(row.phase) +
                  (pluginText(row.message) ? ' · ' + pluginText(row.message) : ''))
                  .id('plugin_batch_result_' + row.name).fontSize(13).fontColor(palette(this.paletteId).muted)
                  .width('100%').wordBreak(WordBreak.BREAK_ALL)
              }, (row: PluginTargetResult) => row.name + ':' + row.phase + ':' + row.message)
              if (pluginText(job.log) || (job.canRestore && this.state?.capabilities?.restore === true)) {
                Flex({ wrap: FlexWrap.Wrap,
                  space: { main: LengthMetrics.vp(SPACE.sm), cross: LengthMetrics.vp(6) } }) {
                  if (pluginText(job.log)) {
                    UiChip({ label: this.expandedJob === job.id ? '收起日志' : '展开日志',
                      viewId: 'plugin_job_log_' + job.id,
                      onTap: () => this.expandedJob = this.expandedJob === job.id ? '' : job.id })
                  }
                  if (job.canRestore && this.state?.capabilities?.restore === true) {
                    UiChip({ label: '恢复更新前状态', viewId: 'plugin_restore_' + job.id,
                      isEnabled: this.canManage(),
                      onTap: () => { void this.begin('restore', job.name, undefined, job.id); } })
                      .id('plugin_restore_' + job.id)
                  }
                }.width('100%')
              }
              if (pluginText(job.log) && this.expandedJob === job.id) {
                Text(pluginText(job.log, 4000)).fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
                  .width('100%')
                  .wordBreak(WordBreak.BREAK_ALL).copyOption(CopyOptions.LocalDevice)
              }
            }.width('100%').padding({ left: 14, right: 14, top: 12, bottom: 12 })
              .constraintSize({ minHeight: 56 })
              .border({ width: { top: index === 0 ? 0 : 1 }, color: palette(this.paletteId).line })
              .alignItems(HorizontalAlign.Start)
          }, (job: PluginJob) => job.id + ':' + job.phase + ':' + job.canRestore + ':' + job.message + ':' +
            job.log?.length + ':' +
            pluginTargetResults(job).map(row => row.name + ':' + row.phase + ':' + row.message).join('|'))
        }
      }.width('100%').alignItems(HorizontalAlign.Start)
    }
  }

  @Builder
  private details() {
    Column({ space: SPACE.md }) {
      if (this.detailLoading) {
        Text('正在读取插件详情…').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width('100%')
      }
      if (this.detailError) {
        Text(this.detailError).fontSize(FONT.meta).fontColor(palette(this.paletteId).error).width('100%')
      }
      if (this.detail) {
        Text(this.detail.name).fontSize(FONT.title).fontWeight(600).fontColor(palette(this.paletteId).ink)
          .width('100%').wordBreak(WordBreak.BREAK_ALL)
        Text('版本 ' + this.detail.version).id('plugin_detail_version').fontSize(FONT.meta)
          .fontColor(palette(this.paletteId).muted).width('100%')
        if (pluginText(this.detail.description)) {
          Text(pluginText(this.detail.description, 2000)).fontSize(FONT.body)
            .fontColor(palette(this.paletteId).ink).width('100%')
        }
        if (this.detail.bundle !== true) {
          Text('此版本未声明 DSH 插件。').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width('100%')
        }
        Row({ space: SPACE.sm }) {
          if (this.canApplyDetails()) {
            UiPrimaryButton({ label: '预检' + pluginActionLabel(this.detailAction()),
              viewId: 'plugin_begin_version', onTap: () => {
                if (this.detail) void this.begin(this.detailAction(), this.detail.name, this.detail.version);
              } }).layoutWeight(1).id('plugin_begin_version')
          }
          UiChip({ label: this.readmeLoading ? '正在读取说明…' : '读取说明', viewId: 'plugin_readme',
            isEnabled: !this.readmeLoading, onTap: () => { void this.loadReadme(); } }).id('plugin_readme')
        }.width('100%').alignItems(VerticalAlign.Center)
        if (this.readme) {
          if (this.readme.available && typeof this.readme.content === 'string') {
            Text('包级 README').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width('100%')
            // 第三方 README 与 Web 插件中心一致（richContent: false）：GenUI 与旧只读预览都关闭，保留源码。
            MarkdownView({ source: this.readme.content.slice(0, 100000), viewId: 'plugin_readme_body',
              richContent: false })
            if (this.readme.truncated) Text('较长的说明已截断。').fontSize(FONT.meta)
              .fontColor(palette(this.paletteId).muted).width('100%')
          } else {
            Text('此包暂无 README。').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width('100%')
          }
        }
      }
    }
    .width('100%').alignItems(HorizontalAlign.Start).padding(SPACE.xl)
    .backgroundColor(palette(this.paletteId).surface)
    .border({ width: 1, color: palette(this.paletteId).line })
    .borderRadius(18)
  }

  @Builder
  private confirmation() {
    if (this.review) {
      Column({ space: SPACE.md }) {
        Text('确认' + pluginActionLabel(this.review.intent.action)).fontSize(FONT.title).fontWeight(600)
          .fontColor(palette(this.paletteId).ink).width('100%')
        Text((this.review.intent.action === 'update-all' ? '共 ' + (this.review.intent.targets?.length ?? 0) + ' 个插件' :
          this.review.intent.name + (this.review.intent.version ? ' · ' + this.review.intent.version : '')) +
          ' · ' + this.review.profile).fontSize(FONT.body).fontColor(palette(this.paletteId).ink).width('100%')
        Text('配置修改在重启 DSH 后生效。').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
          .width('100%')
        if (pluginSelfUpdate(this.review.intent)) {
          Text('这是主机 Remote 插件的更新，重启期间连接可能短暂中断。').fontSize(FONT.meta)
            .fontColor(palette(this.paletteId).muted).width('100%')
        }
        if (this.review.intent.action === 'restore') {
          Text(this.review.intent.name === PLUGIN_BATCH_NAME ? '恢复备份会撤销整批更新，包括已完成的项目。' :
            '恢复该任务开始前备份的插件及配置。').fontSize(FONT.meta)
            .fontColor(palette(this.paletteId).muted).width('100%')
        }
        if (this.preflighting) {
          Text('正在检查版本和主机发布年龄规则…').id('plugin_preflighting').fontSize(FONT.meta)
            .fontColor(palette(this.paletteId).muted).width('100%')
        }
        if (this.plan) {
          if (this.review.intent.action === 'update-all') {
            Text('主机按顺序执行，遇到失败会停止后续项目。').fontSize(FONT.meta)
              .fontColor(palette(this.paletteId).muted).width('100%')
            ForEach(this.plan.targets ?? [], (row: PluginBatchOffer) => {
              Text(row.name + ' · ' + row.fromVersion + ' → ' + row.version).id('plugin_batch_plan_' + row.name)
                .fontSize(FONT.body).fontColor(palette(this.paletteId).ink).width('100%')
                .wordBreak(WordBreak.BREAK_ALL)
            }, (row: PluginBatchOffer) => row.name)
          }
          if (this.plan.baselineWarning) {
            Text(pluginText(this.plan.baselineWarning, 1500)).fontSize(FONT.meta)
              .fontColor(palette(this.paletteId).error).width('100%')
          }
          if (this.needsConsent()) {
            Text('发布年龄要求 ' + this.plan.minutes + ' 分钟').fontSize(FONT.body)
              .fontWeight(FontWeight.Medium).fontColor(palette(this.paletteId).ink).width('100%')
            ForEach(this.plan.blockers, (row: PluginBlocker) => {
              Text(row.name + '@' + row.version + ' · 可用时间 ' + new Date(row.eligibleAt).toLocaleString())
                .fontSize(FONT.meta).fontColor(palette(this.paletteId).ink).width('100%')
                .wordBreak(WordBreak.BREAK_ALL)
            }, (row: PluginBlocker) => row.name + '@' + row.version)
            ForEach(this.plan.ruleChanges, (rule: string, index: number) => {
              Text(rule).fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width('100%')
                .wordBreak(WordBreak.BREAK_ALL)
            }, (rule: string, index: number) => String(index) + ':' + rule)
            Row({ space: 8 }) {
              Toggle({ type: ToggleType.Checkbox, isOn: this.consent }).id('plugin_policy_consent')
                .accessibilityText('批准列出的精确版本豁免与规则调整').onChange(value => this.consent = value)
              Text('批准列出的精确版本豁免与规则调整').fontSize(FONT.body)
                .fontColor(palette(this.paletteId).ink).layoutWeight(1)
            }.width('100%')
          }
        }
        Row({ space: SPACE.sm }) {
          UiPrimaryButton({ label: '确认提交', viewId: 'plugin_confirm', isEnabled: this.canConfirm(),
            onTap: () => { void this.confirm(); } }).layoutWeight(1).id('plugin_confirm')
          UiChip({ label: '取消', viewId: 'plugin_cancel', isEnabled: !this.submitting,
            onTap: () => this.cancelReview() }).id('plugin_cancel')
        }.width('100%').alignItems(VerticalAlign.Center)
      }
      .width('100%').alignItems(HorizontalAlign.Start).padding(SPACE.xl)
      .backgroundColor(palette(this.paletteId).bg2)
      .border({ width: 1, color: palette(this.paletteId).line })
      .borderRadius(18)
    }
  }

  @Builder
  private header() {
    Row({ space: 10 }) {
      UiIconButton({ label: '←', viewId: 'plugin_back_icon', onTap: () => this.back() }).id('plugin_back')
      Column() {
        UiPageHead({ title: '主机插件', viewId: 'plugin_center' }) {
          UiChip({ label: '刷新', viewId: 'plugin_refresh_chip', isEnabled: !this.reading,
            onTap: () => { this.status = ''; void this.refresh(); } }).id('plugin_refresh')
        }
        Text((this.state?.profile || '当前主机') + (this.state?.writable === false ? ' · 只读' : ''))
          .id('plugin_profile').fontSize(12).fontColor(palette(this.paletteId).muted).maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
    }.width('100%').alignItems(VerticalAlign.Center)
  }

  build() {
    Column({ space: 10 }) {
      this.header()
      if (this.state?.pendingRestart) {
        Text('有插件改动待重启 DSH 生效。').id('plugin_restart_needed').fontSize(12)
          .fontColor(palette(this.paletteId).warning).width('100%')
      }
      if (!this.state && this.reading) {
        Text('正在读取主机插件…').fontSize(12).fontColor(palette(this.paletteId).muted).width('100%')
      }
      if (this.status) {
        Text(this.status).id('plugin_status').fontSize(12)
          .fontColor(palette(this.paletteId).muted).width('100%')
      }
      if (!this.detailOpen && !this.review && !this.batchOpen && !this.lockReview) {
        this.tabs()
      }
      Scroll() {
        Column({ space: 10 }) {
          if (this.review) this.confirmation()
          else if (this.lockReview) this.legacyLockConfirmation()
          else if (this.batchOpen) this.batchUpdates()
          else if (this.detailOpen) this.details()
          else if (this.tab === 'installed') this.installed()
          else if (this.tab === 'market') this.market()
          else this.jobs()
        }.width('100%').alignItems(HorizontalAlign.Start).padding({ bottom: 24 })
      }.width('100%').layoutWeight(1).align(Alignment.Top).scrollBar(BarState.Off)
    }.id('plugin_center_page').width('100%').height('100%').constraintSize({ maxWidth: 720 })
      .padding({ left: 16, right: 16, top: 12 })
  }
}
