import { Connection } from '../services/ConnectionStore';
import { Gateway } from '../services/Gateway';
import { ContextCategory, ContextChange, ContextInsight, ContextProjection, CostAccount, CostBalance,
  CostCustomBalance, CostGateway, CostHistoryRow, CostInsights, CostPlan, CostPlanWindow, Insights,
  contextCategoryLabel, contextChangeLabel, insightsMoney, insightsPercent, insightsShare, insightsTime,
  insightsTokens, progressPercent } from '../services/Insights';
import { PALETTE_KEY, palette } from '../services/Appearance';
import { UiChip, UiGroup, UiGroupHead, UiIconButton, UiPageHead } from './UiKit';

const MAX_VISIBLE_CHANGES = 20;
const MAX_VISIBLE_WINDOWS = 8;

@Component
export struct InsightsPage {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop connection: Connection = { address: '', token: '' };
  @Prop sessionId: string = '';
  @Prop projection?: ContextProjection = undefined;
  @Prop @Watch('back') backSignal: number = 0;
  onExit: () => void = () => {};
  @State private tab: string = 'context';
  @State private contextInsight?: ContextInsight = undefined;
  @State private contextState: string = '';
  @State private contextMessage: string = '';
  @State private contextStale: boolean = false;
  @State private costData?: CostInsights = undefined;
  @State private costState: string = '';
  @State private costMessage: string = '';
  @State private costStale: boolean = false;
  @State private loadingContext: boolean = false;
  @State private loadingCost: boolean = false;
  private readonly scroller: Scroller = new Scroller();
  private gateway?: Gateway;
  private insights?: Insights;
  private contextGeneration: number = 0;
  private costGeneration: number = 0;
  private disposed: boolean = false;

  aboutToAppear(): void {
    this.disposed = false;
    this.tab = this.sessionId ? 'context' : 'cost';
    const gateway = new Gateway(this.connection);
    this.gateway = gateway;
    this.insights = new Insights(gateway);
    void this.loadInitial();
  }

  aboutToDisappear(): void {
    this.release();
  }

  private release(): void {
    this.disposed = true;
    this.contextGeneration++;
    this.costGeneration++;
    this.insights?.close();
    this.gateway?.close();
    this.insights = undefined;
    this.gateway = undefined;
  }

  private back(): void {
    if (this.disposed) return;
    this.release();
    this.onExit();
  }

  private async loadInitial(): Promise<void> {
    if (this.sessionId) await this.loadContext();
    await this.loadCost();
  }

  private async loadContext(): Promise<void> {
    const insights = this.insights;
    if (!insights || !this.sessionId || this.loadingContext || this.disposed) return;
    const generation = ++this.contextGeneration;
    this.loadingContext = true;
    this.contextMessage = '';
    try {
      const read = await insights.readContext(this.sessionId, this.projection);
      if (generation !== this.contextGeneration || this.disposed) return;
      this.contextState = read.status;
      this.contextStale = read.stale;
      this.contextMessage = read.error ?? '';
      if (read.insight) this.contextInsight = read.insight;
    } catch (error) {
      if (generation !== this.contextGeneration || this.disposed) return;
      this.contextState = 'unavailable';
      this.contextMessage = '暂时无法读取上下文。';
    } finally {
      if (generation === this.contextGeneration && !this.disposed) this.loadingContext = false;
    }
  }

  private async loadCost(): Promise<void> {
    const insights = this.insights;
    if (!insights || this.loadingCost || this.disposed) return;
    const generation = ++this.costGeneration;
    this.loadingCost = true;
    this.costMessage = '';
    try {
      const read = await insights.readCost(this.sessionId);
      if (generation !== this.costGeneration || this.disposed) return;
      this.costState = read.status;
      this.costStale = read.stale;
      this.costMessage = read.error ?? '';
      if (read.data) this.costData = read.data;
    } catch (error) {
      if (generation !== this.costGeneration || this.disposed) return;
      this.costState = 'unavailable';
      this.costMessage = '暂时无法读取费用数据。';
    } finally {
      if (generation === this.costGeneration && !this.disposed) this.loadingCost = false;
    }
  }

  private refresh(): void {
    if (this.loadingContext || this.loadingCost) return;
    if (this.tab === 'context' && this.sessionId) void this.loadContext();
    else void this.loadCost();
  }

  private selectTab(tab: string): void {
    if (tab === this.tab || (tab === 'context' && !this.sessionId)) return;
    this.tab = tab;
    if (tab === 'context' && !this.contextInsight && this.contextState === '') void this.loadContext();
    if (tab === 'cost' && !this.costData && this.costState === '') void this.loadCost();
  }

  private staleSuffix(stale: boolean): string {
    return stale ? '（显示上次成功读取的数据）' : '';
  }

  private contextStatus(): string {
    if (this.loadingContext) return '正在读取上下文…';
    if (this.contextState === 'missing') return '当前连接暂未提供此会话的上下文数据。' + this.staleSuffix(this.contextStale);
    if (this.contextState === 'unsupported') return '当前插件或 DSH 版本暂不支持此上下文数据格式。' +
      this.staleSuffix(this.contextStale);
    if (this.contextState === 'denied') return '网关拒绝了访问，请核对令牌或设备权限。' +
      this.staleSuffix(this.contextStale);
    if (this.contextState === 'changed') return '上下文已更新，请刷新读取变化记录。';
    if (this.contextState === 'invalid') return '会话标识无效。';
    if (this.contextState === 'unavailable') {
      return (this.contextMessage || '读取失败，请重试。') + this.staleSuffix(this.contextStale);
    }
    return '';
  }

  private costStatus(): string {
    if (this.loadingCost) return '正在读取费用数据…';
    if (this.costState === 'not-installed') {
      return '当前主机未安装费用插件（dsh-cost-meter），或网关暂未提供费用洞察。' +
        this.staleSuffix(this.costStale);
    }
    if (this.costState === 'unsupported') return '当前插件或 DSH 版本暂不支持此费用数据格式。' +
      this.staleSuffix(this.costStale);
    if (this.costState === 'denied') return '网关拒绝了访问，请核对令牌或设备权限。' +
      this.staleSuffix(this.costStale);
    if (this.costState === 'invalid') return '会话标识无效。';
    if (this.costState === 'unavailable') {
      return (this.costMessage || '读取失败，请重试。') + this.staleSuffix(this.costStale);
    }
    return '';
  }

  private statusLabel(status: string): string {
    if (status === 'ok') return '正常';
    if (status === 'off') return '主机未开启查询';
    if (status === 'error') return '供应商查询失败';
    if (status === 'stale') return '缓存数据';
    if (status === 'loading') return '正在查询';
    if (status === 'partial') return '部分账户查询失败';
    return '暂无有效数据';
  }

  private visibleChanges(): ContextChange[] {
    const events = this.contextInsight?.events ?? [];
    if (events.length <= MAX_VISIBLE_CHANGES) return events.slice().reverse();
    return events.slice(events.length - MAX_VISIBLE_CHANGES).reverse();
  }

  private costEmpty(): boolean {
    const data = this.costData;
    if (!data) return false;
    return data.today === undefined && data.session === undefined && data.balance === undefined &&
      !data.plans.length && !data.customBalances.length && !data.gatewayQuotas.length && !data.history.length;
  }

  @Builder
  private metric(title: string, value: string, note: string) {
    Column({ space: 3 }) {
      Row({ space: 8 }) {
        Text(title).fontSize(12).fontColor(palette(this.paletteId).muted).layoutWeight(1)
        Text(value).fontSize(13).fontWeight(600).fontColor(palette(this.paletteId).ink).textAlign(TextAlign.End)
      }.width('100%')
      if (note) Text(note).fontSize(12).fontColor(palette(this.paletteId).muted).width('100%')
    }.width('100%')
  }

  @Builder
  private notice(id: string, text: string, danger: boolean) {
    if (text) {
      Text(text).id(id).fontSize(14).fontColor(danger ? palette(this.paletteId).error : palette(this.paletteId).muted)
        .width('100%')
    }
  }

  @Builder
  private occupancyCard() {
    Column() {
      UiGroupHead({ title: '上下文占用', viewId: 'insights_occupancy_head' })
      UiGroup({ viewId: 'insights_occupancy_group', translucent: true }) {
        Column({ space: 8 }) {
          Row({ space: 8 }) {
            Text('dsh-context · ' + (this.contextInsight?.source ?? '')).fontSize(11)
              .fontColor(palette(this.paletteId).muted).width('100%').maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }.width('100%')
          Row({ space: 8 }) {
            Text(insightsTokens(this.contextInsight?.occupied)).id('insights_occupancy').fontSize(26)
              .fontWeight(FontWeight.Bold).fontColor(palette(this.paletteId).accentText)
            if (this.contextInsight?.window) {
              Text('/ ' + insightsTokens(this.contextInsight?.window) + ' tokens').fontSize(13)
                .fontColor(palette(this.paletteId).muted).layoutWeight(1)
            } else {
              Text('tokens').fontSize(13).fontColor(palette(this.paletteId).muted).layoutWeight(1)
            }
          }.width('100%')
          Progress({ value: progressPercent(this.contextInsight?.percent), total: 100, type: ProgressType.Linear })
            .color(palette(this.paletteId).accent).width('100%').accessibilityLevel('no')
          if (this.contextInsight?.percent !== undefined) {
            Text('窗口占用 ' + insightsPercent(this.contextInsight?.percent)).id('insights_occupancy_percent')
              .fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
          }
          this.metric('当前模型', (this.contextInsight?.timeline.model || '—') +
            (this.contextInsight?.timeline.provider ? ' · ' + this.contextInsight?.timeline.provider : ''), '')
          Text('占用优先使用 DSH 官方投影；组成 Token 由主机插件估算。').fontSize(12)
            .fontColor(palette(this.paletteId).muted).width('100%')
          if (this.contextInsight?.timeline.partial) {
            Text('部分组成字段缺失，仅显示主机提供的数据。').id('insights_partial').fontSize(12)
              .fontColor(palette(this.paletteId).muted).width('100%')
          }
        }.width('100%').alignItems(HorizontalAlign.Start)
          .padding({ left: 14, right: 14, top: 12, bottom: 12 })
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  private compositionCard() {
    Column() {
      UiGroupHead({ title: '当前组成', viewId: 'insights_composition_head' })
      UiGroup({ viewId: 'insights_composition_group', translucent: true }) {
        Column({ space: 7 }) {
          ForEach(this.contextInsight?.timeline.categories ?? [], (row: ContextCategory) => {
            Row({ space: 8 }) {
              Text(contextCategoryLabel(row.key)).fontSize(13).fontColor(palette(this.paletteId).ink).width(76)
              Progress({ value: insightsShare(row.tokens, this.contextInsight?.timeline.total ?? 0), total: 100,
                type: ProgressType.Linear }).color(palette(this.paletteId).accent).layoutWeight(1)
                .accessibilityLevel('no')
              Text(insightsTokens(row.tokens)).fontSize(13).fontColor(palette(this.paletteId).ink).width(70)
                .textAlign(TextAlign.End)
            }.width('100%')
          }, (row: ContextCategory) => row.key)
        }.width('100%').alignItems(HorizontalAlign.Start)
          .padding({ left: 14, right: 14, top: 12, bottom: 12 })
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  private countsCard() {
    if (this.contextInsight?.timeline.counts) {
      Column() {
        UiGroupHead({ title: '累计变化', viewId: 'insights_counts_head' })
        UiGroup({ viewId: 'insights_counts_group', translucent: true }) {
          Row({ space: 10 }) {
            this.countMetric('压缩', insightsTokens(this.contextInsight?.timeline.counts?.compactions))
            this.countMetric('裁剪', insightsTokens(this.contextInsight?.timeline.counts?.prunes))
            this.countMetric('注入', insightsTokens(this.contextInsight?.timeline.counts?.injects))
          }.width('100%').padding({ left: 14, right: 14, top: 12, bottom: 12 })
        }
      }.width('100%').alignItems(HorizontalAlign.Start)
    }
  }

  @Builder
  private countMetric(title: string, value: string) {
    Column({ space: 2 }) {
      Text(title).fontSize(12).fontColor(palette(this.paletteId).muted).width('100%')
      Text(value).fontSize(17).fontColor(palette(this.paletteId).ink).width('100%')
    }.layoutWeight(1)
  }

  @Builder
  private changesCard() {
    Column() {
      UiGroupHead({ title: '最近上下文变化', viewId: 'insights_changes_head' })
      UiGroup({ viewId: 'insights_changes_group', translucent: true }) {
        Column({ space: 0 }) {
          if (this.contextInsight && !this.contextInsight.eventsComplete) {
            Text('变化记录暂不可用，点击刷新重试。').id('insights_changes_unavailable').fontSize(13)
              .fontColor(palette(this.paletteId).muted).width('100%')
              .padding({ left: 14, right: 14, top: 12, bottom: 12 })
          } else if (!this.contextInsight || !this.contextInsight.events.length) {
            Text('尚无压缩、裁剪或注入记录。').id('insights_changes_empty').fontSize(13)
              .fontColor(palette(this.paletteId).muted).width('100%')
              .padding({ left: 14, right: 14, top: 12, bottom: 12 })
          } else {
            ForEach(this.visibleChanges(), (row: ContextChange, index: number) => {
              Row({ space: 8 }) {
                Text(contextChangeLabel(row.kind)).fontSize(13).fontColor(palette(this.paletteId).ink).width(70)
                Text(row.name || '—').fontSize(13).fontColor(palette(this.paletteId).muted).layoutWeight(1)
                  .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                if (row.tokens !== undefined) {
                  Text(insightsTokens(row.tokens)).fontSize(12).fontColor(palette(this.paletteId).muted)
                }
                Text(insightsTime(row.time)).fontSize(11).fontColor(palette(this.paletteId).muted)
              }.id('insights_change_' + index).width('100%')
                .padding({ left: 14, right: 14, top: 10, bottom: 10 })
                .border({ width: { top: index === 0 ? 0 : 1 }, color: palette(this.paletteId).line })
            }, (row: ContextChange, index: number) => row.kind + ':' + index)
          }
        }.width('100%').alignItems(HorizontalAlign.Start)
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  private contextView() {
    Column({ space: 14 }) {
      this.notice('insights_context_status', this.contextStatus(),
        this.contextState === 'unavailable' || this.contextState === 'denied')
      if (!this.sessionId) {
        Text('选择一个会话后查看上下文。').id('insights_context_empty').fontSize(15)
          .fontColor(palette(this.paletteId).muted).width('100%')
      } else if (this.contextInsight) {
        this.occupancyCard()
        this.compositionCard()
        this.countsCard()
        this.changesCard()
        Text('数据来源 · ' + this.contextInsight.source).fontSize(12).fontColor(palette(this.paletteId).muted)
          .width('100%')
      } else if (!this.loadingContext) {
        Text(this.contextState === '' ? '当前连接暂未提供此会话的上下文数据。' : '暂无可展示的上下文。')
          .id('insights_context_unavailable').fontSize(15).fontColor(palette(this.paletteId).muted).width('100%')
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  private costSummary() {
    if (this.costData) {
      Column() {
        UiGroupHead({ title: '摘要 · ' + this.costData.currency, viewId: 'insights_cost_summary_head' })
        UiGroup({ viewId: 'insights_cost_summary', translucent: true }) {
          Column({ space: 9 }) {
            if (this.sessionId) {
              this.metric('当前会话 API 费用', insightsMoney(this.costData.session?.own?.apiCost),
                this.costData.session?.found === false ? '插件账本尚无此会话记录' : '')
              if (this.costData.session?.own?.cost !== undefined &&
                this.costData.session.own.cost !== this.costData.session.own.apiCost) {
                this.metric('含套餐等值估算', insightsMoney(this.costData.session.own.cost), '非实付')
              }
              if ((this.costData.session?.subagentCount ?? 0) > 0) {
                this.metric('子代理 API 费用（单列）', insightsMoney(this.costData.session?.subagents?.apiCost), '')
              }
            }
            this.metric('今日 API 费用', insightsMoney(this.costData.today?.apiCost),
              this.costData.day ? '主机记账日 · ' + this.costData.day :
                (this.costData.today ? '' : '主机未开启查询或暂无数据'))
            if (this.costData.today?.tokens) {
              this.metric('今日 Token（全部渠道）', insightsTokens(this.costData.today.totalTokens),
                this.todayTokenNote());
            } else if (this.costData.today?.totalTokens !== undefined) {
              this.metric('今日 Token（全部渠道）', insightsTokens(this.costData.today.totalTokens), '')
            }
            Text('费用由主机插件账本按用量估算，以供应商账单为准；套餐等值金额不计入 API 费用，子代理费用单独列出。')
              .fontSize(12).fontColor(palette(this.paletteId).muted).width('100%')
          }.width('100%').alignItems(HorizontalAlign.Start)
            .padding({ left: 14, right: 14, top: 12, bottom: 12 })
        }
      }.width('100%').alignItems(HorizontalAlign.Start)
    }
  }

  @Builder
  private balanceCard(balance: CostBalance) {
    Column() {
      UiGroupHead({ title: '账户余额', viewId: 'insights_balance_head' })
      UiGroup({ viewId: 'insights_balance_group', translucent: true }) {
        Column({ space: 6 }) {
          this.metric('账户余额', balance.status === 'ok' ?
            insightsMoney(balance.total, balance.currency || 'USD', 2) : '—',
            balance.status === 'ok' ? '供应商查询于 · ' + insightsTime(balance.fetchedAt) :
              this.statusLabel(balance.status))
        }.width('100%').alignItems(HorizontalAlign.Start)
          .padding({ left: 14, right: 14, top: 12, bottom: 12 })
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  private todayTokenNote(): string {
    const tokens = this.costData?.today?.tokens;
    if (!tokens) return '';
    return '输入 ' + insightsTokens(tokens.input) + ' · 缓存读 ' + insightsTokens(tokens.cacheRead) +
      ' · 缓存写 ' + insightsTokens(tokens.cacheWrite) + ' · 输出 ' + insightsTokens(tokens.output);
  }

  @Builder
  private planRow(row: CostPlanWindow) {
    Column({ space: 3 }) {
      Row({ space: 8 }) {
        Text(row.name).fontSize(13).fontColor(palette(this.paletteId).ink).layoutWeight(1)
        Text(row.unlimited === true ? '不限量' : insightsPercent(row.percent)).fontSize(13)
          .fontColor(palette(this.paletteId).ink)
      }.width('100%')
      if (row.unlimited !== true) {
        Progress({ value: progressPercent(row.percent), total: 100, type: ProgressType.Linear })
          .color(palette(this.paletteId).accent).width('100%').accessibilityLevel('no')
      }
      if (row.resetsAt) {
        Text('重置 · ' + row.resetsAt).fontSize(11).fontColor(palette(this.paletteId).muted).width('100%')
      }
      if (row.localTokens !== undefined) {
        Text('本周期本地 Token · ' + insightsTokens(row.localTokens)).fontSize(11)
          .fontColor(palette(this.paletteId).muted).width('100%')
      }
    }.width('100%')
  }

  @Builder
  private plansCard() {
    if (this.costData) {
      Column() {
        UiGroupHead({ title: '套餐额度 · 已用', viewId: 'insights_plans_head' })
        UiGroup({ viewId: 'insights_plans_group', translucent: true }) {
          Column({ space: 8 }) {
            if (!this.costData.plans.length) {
              Text('主机未启用可展示的套餐额度。').id('insights_plans_empty').fontSize(13)
                .fontColor(palette(this.paletteId).muted).width('100%')
            }
            ForEach(this.costData.plans, (plan: CostPlan, index: number) => {
              Column({ space: 5 }) {
                Row({ space: 8 }) {
                  Text(plan.name).fontSize(14).fontColor(palette(this.paletteId).ink).layoutWeight(1)
                  Text(this.statusLabel(plan.status)).fontSize(12).fontColor(palette(this.paletteId).muted)
                }.width('100%')
                if (plan.status !== 'ok') {
                  Text(this.statusLabel(plan.status)).fontSize(12).fontColor(palette(this.paletteId).muted)
                    .width('100%')
                } else if (!plan.windows.length) {
                  Text('暂无有效数据。').fontSize(12).fontColor(palette(this.paletteId).muted).width('100%')
                } else {
                  ForEach(plan.windows.slice(0, MAX_VISIBLE_WINDOWS), (row: CostPlanWindow, rowIndex: number) => {
                    this.planRow(row)
                  }, (row: CostPlanWindow, rowIndex: number) => plan.name + ':' + rowIndex)
                }
                if (plan.fetchedAt !== undefined) {
                  Text('供应商查询于 · ' + insightsTime(plan.fetchedAt)).fontSize(11)
                    .fontColor(palette(this.paletteId).muted).width('100%')
                }
              }.width('100%')
                .padding({ left: 14, right: 14, top: 12, bottom: 12 })
                .border({ width: { top: index === 0 ? 0 : 1 }, color: palette(this.paletteId).line })
            }, (plan: CostPlan, index: number) => plan.name + ':' + index)
          }.width('100%').alignItems(HorizontalAlign.Start)
        }
      }.width('100%').alignItems(HorizontalAlign.Start)
    }
  }

  @Builder
  private customBalancesCard() {
    if (this.costData && this.costData.customBalances.length) {
      Column() {
        UiGroupHead({ title: '自定义渠道余额', viewId: 'insights_custom_head' })
        UiGroup({ viewId: 'insights_custom_group', translucent: true }) {
          Column({ space: 8 }) {
            ForEach(this.costData.customBalances, (row: CostCustomBalance, index: number) => {
              this.metric(row.name, row.remaining !== undefined ?
                (row.currency || '—') + ' ' + row.remaining.toFixed(2) : '—',
                this.statusLabel(row.status) + (row.fetchedAt !== undefined ? ' · ' + insightsTime(row.fetchedAt) : ''))
            }, (row: CostCustomBalance, index: number) => row.name + ':' + index)
          }.width('100%').alignItems(HorizontalAlign.Start)
            .padding({ left: 14, right: 14, top: 12, bottom: 12 })
        }
      }.width('100%').alignItems(HorizontalAlign.Start)
    }
  }

  @Builder
  private gatewayQuotaCard(source: CostGateway) {
    Column({ space: 5 }) {
      Row({ space: 8 }) {
        Text(source.name).fontSize(14).fontColor(palette(this.paletteId).ink).layoutWeight(1)
        Text(this.statusLabel(source.status)).fontSize(12).fontColor(palette(this.paletteId).muted)
      }.width('100%')
      if (source.fetchedAt !== undefined) {
        Text('供应商查询于 · ' + insightsTime(source.fetchedAt)).fontSize(11)
          .fontColor(palette(this.paletteId).muted).width('100%')
      }
      ForEach(source.accounts, (account: CostAccount, accountIndex: number) => {
        Column({ space: 4 }) {
          Text((account.provider || '—') + ' · ' + account.name).fontSize(13).fontColor(palette(this.paletteId).ink)
            .width('100%').maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          if ((source.status !== 'ok' && source.status !== 'partial') || account.status !== 'ok') {
            Text(this.statusLabel(account.status)).fontSize(12).fontColor(palette(this.paletteId).muted).width('100%')
          } else if (!account.windows.length) {
            Text('暂无有效数据。').fontSize(12).fontColor(palette(this.paletteId).muted).width('100%')
          } else {
            ForEach(account.windows.slice(0, MAX_VISIBLE_WINDOWS), (row: CostPlanWindow, rowIndex: number) => {
              this.planRow(row)
            }, (row: CostPlanWindow, rowIndex: number) => account.name + ':' + rowIndex)
          }
        }.width('100%').padding({ top: 4, bottom: 4 })
      }, (account: CostAccount, accountIndex: number) => account.name + ':' + accountIndex)
    }.width('100%')
      .padding({ left: 14, right: 14, top: 12, bottom: 12 })
      .border({ width: { top: 1 }, color: palette(this.paletteId).line })
  }

  @Builder
  private gatewayQuotasCard() {
    if (this.costData && this.costData.gatewayQuotas.length) {
      Column() {
        UiGroupHead({ title: '网关账户额度 · 已用', viewId: 'insights_quotas_head' })
        UiGroup({ viewId: 'insights_quotas_group', translucent: true }) {
          ForEach(this.costData.gatewayQuotas, (source: CostGateway, index: number) => {
            this.gatewayQuotaCard(source)
          }, (source: CostGateway, index: number) => source.name + ':' + index)
        }
      }.width('100%').alignItems(HorizontalAlign.Start)
    }
  }

  @Builder
  private historyCard() {
    if (this.costData && this.costData.history.length) {
      Column() {
        UiGroupHead({ title: '近 7 日账本', viewId: 'insights_history_head' })
        UiGroup({ viewId: 'insights_history_group', translucent: true }) {
          Column({ space: 0 }) {
            Row({ space: 6 }) {
              Text('日期').fontSize(12).fontColor(palette(this.paletteId).muted).layoutWeight(1)
              Text('Token').fontSize(12).fontColor(palette(this.paletteId).muted).width(78)
                .textAlign(TextAlign.End)
              Text('API').fontSize(12).fontColor(palette(this.paletteId).muted).width(86).textAlign(TextAlign.End)
              Text('Plan').fontSize(12).fontColor(palette(this.paletteId).muted).width(86).textAlign(TextAlign.End)
            }.width('100%').padding({ left: 14, right: 14, top: 8, bottom: 8 })
            ForEach(this.costData.history, (row: CostHistoryRow, index: number) => {
              Row({ space: 6 }) {
                Text(row.date).fontSize(13).fontColor(palette(this.paletteId).ink).layoutWeight(1)
                Text(insightsTokens(row.totalTokens)).fontSize(13).fontColor(palette(this.paletteId).ink).width(78)
                  .textAlign(TextAlign.End)
                Text(insightsMoney(row.apiCost)).fontSize(13).fontColor(palette(this.paletteId).ink).width(86)
                  .textAlign(TextAlign.End)
                Text(insightsMoney(row.planEquivalent)).fontSize(13).fontColor(palette(this.paletteId).ink).width(86)
                  .textAlign(TextAlign.End)
              }.id('insights_history_' + row.date).width('100%')
                .padding({ left: 14, right: 14, top: 9, bottom: 9 })
                .border({ width: { top: 1 }, color: palette(this.paletteId).line })
            }, (row: CostHistoryRow) => row.date)
          }.width('100%').alignItems(HorizontalAlign.Start)
        }
      }.width('100%').alignItems(HorizontalAlign.Start)
    }
  }

  @Builder
  private costView() {
    Column({ space: 14 }) {
      this.notice('insights_cost_status', this.costStatus(),
        this.costState === 'unavailable' || this.costState === 'denied')
      if (this.costData && !this.costEmpty()) {
        this.costSummary()
        if (this.costData.balance) this.balanceCard(this.costData.balance)
        this.plansCard()
        this.customBalancesCard()
        this.gatewayQuotasCard()
        this.historyCard()
        Text('数据来源 · dsh-cost-meter' + (this.costData.generatedAt !== undefined ?
          ' · 摘要读取于 ' + insightsTime(this.costData.generatedAt) : '')).fontSize(12)
          .fontColor(palette(this.paletteId).muted).width('100%')
      } else if (this.costData && this.costEmpty()) {
        Text('主机暂未提供可展示的费用数据。').id('insights_cost_empty').fontSize(15)
          .fontColor(palette(this.paletteId).muted).width('100%')
        if (this.costData.balance) this.balanceCard(this.costData.balance)
      } else if (!this.loadingCost) {
        Text(this.costState === '' ? '主机暂未提供可展示的费用数据。' : '暂无可展示的费用数据。')
          .id('insights_cost_unavailable').fontSize(15).fontColor(palette(this.paletteId).muted).width('100%')
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  private header() {
    Row({ space: 10 }) {
      UiIconButton({ label: '←', viewId: 'insights_back_icon', onTap: () => this.back() }).id('insights_back')
      Column() {
        UiPageHead({ title: this.sessionId ? '上下文与费用' : '主机费用洞察',
          subtitle: '只读视图：不修改主机配置、账本或会话', viewId: 'insights' }) {
          UiChip({ label: this.loadingContext || this.loadingCost ? '读取中…' : '刷新',
            viewId: 'insights_refresh_chip', isEnabled: !this.loadingContext && !this.loadingCost,
            onTap: () => this.refresh() }).id('insights_refresh')
        }
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
    }.width('100%').alignItems(VerticalAlign.Center)
  }

  build() {
    Column({ space: 10 }) {
      this.header()
      if (this.sessionId) {
        Row({ space: 8 }) {
          UiChip({ label: '上下文', viewId: 'insights_tab_context', current: this.tab === 'context',
            onTap: () => this.selectTab('context') }).id('insights_tab_context')
            .accessibilitySelected(this.tab === 'context')
          UiChip({ label: '费用与额度', viewId: 'insights_tab_cost', current: this.tab === 'cost',
            onTap: () => this.selectTab('cost') }).id('insights_tab_cost')
            .accessibilitySelected(this.tab === 'cost')
        }.width('100%')
      }
      Scroll(this.scroller) {
        Column({ space: 12 }) {
          if (this.tab === 'context') this.contextView()
          else this.costView()
        }.width('100%').alignItems(HorizontalAlign.Start).padding({ bottom: 24 })
      }.width('100%').layoutWeight(1).align(Alignment.Top).scrollBar(BarState.Off)
    }.id('insights_page').width('100%').height('100%').constraintSize({ maxWidth: 720 })
      .padding({ left: 16, right: 16, top: 12 })
  }
}
