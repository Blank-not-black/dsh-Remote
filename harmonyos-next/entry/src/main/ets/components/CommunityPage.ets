import { bundleManager, common } from '@kit.AbilityKit';
import { url } from '@kit.ArkTS';
import { Gateway } from '../services/Gateway';
import type { Connection } from '../services/ConnectionStore';
import { Announcement, AnnouncementSection, CommunityOption, CommunityPoll, CommunityQuestion, CONTACT_LIMIT,
  FEEDBACK_LIMIT, FeedbackSubmission, FeedbackType, PollAnswer, VoteReceipt, makeVote,
  mergeAnnouncementHistory, pollAvailable, voteKey } from '../services/Community';
import { CommunityJournal } from '../services/CommunityJournal';
import { copyDeviceText } from '../services/Clipboard';
import { LengthMetrics } from '@kit.ArkUI';
import { PALETTE_KEY, palette } from '../services/Appearance';

@Component
export struct CommunityPage {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop connection: Connection = { address: '', token: '' };
  @Prop hostId: string = '';
  @Prop @Watch('back') backSignal: number = 0;
  onExit: () => void = () => {};
  @State private tab: 'board' | 'feedback' = 'board';
  @State private items: Announcement[] = [];
  @State private boardRevision: number = 0;
  @State private live: string[] = [];
  @State private seen: string[] = [];
  @State private votes: VoteReceipt[] = [];
  @State private selected?: Announcement = undefined;
  @State private expandedSections: number[] = [];
  @State private answers: PollAnswer[] = [];
  @State private loading: boolean = false;
  @State private busy: boolean = false;
  @State private boardStatus: string = '';
  @State private detailStatus: string = '';
  @State private feedbackStatus: string = '';
  @State private feedbackUncertain: boolean = false;
  @State private feedbackType: FeedbackType = 'bug';
  @State private message: string = '';
  @State private contact: string = '';
  @State private diagnostics: boolean = false;
  private gateway?: Gateway;
  private journal?: CommunityJournal;
  private version: string = '';

  aboutToAppear(): void {
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    this.journal = new CommunityJournal(context.filesDir, this.hostId);
    const history = this.journal.read();
    this.items = history.history;
    this.seen = history.seen;
    this.votes = history.votes;
    try {
      this.version = bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT).versionName;
    } catch (_error) {}
    this.gateway = new Gateway(this.connection);
    void this.refresh();
  }

  aboutToDisappear(): void {
    this.gateway?.close();
    this.gateway = undefined;
  }

  private back(): void {
    if (this.busy) return;
    if (this.selected) {
      this.selected = undefined;
      this.answers = [];
    } else if (this.tab === 'feedback') {
      this.tab = 'board';
    } else {
      this.onExit();
    }
  }

  private persist(votes: VoteReceipt[] = this.votes): boolean {
    try {
      this.journal?.write(this.items, this.seen, votes);
      return true;
    } catch (_error) {
      return false;
    }
  }

  private async refresh(): Promise<void> {
    const gateway = this.gateway;
    if (!gateway || this.loading || this.busy) return;
    this.loading = true;
    this.boardStatus = '';
    try {
      const fresh = await gateway.announcements(this.version);
      if (this.gateway !== gateway) return;
      this.live = fresh.map(item => item.id);
      this.items = mergeAnnouncementHistory(this.items, fresh);
      this.boardRevision++;
      if (this.selected) {
        const id = this.selected.id;
        const updated = fresh.find(item => item.id === id);
        if (updated) {
          this.open(updated);
          this.detailStatus = '公告已刷新。';
        }
      }
      if (!this.persist()) this.boardStatus = '公告已刷新，本机暂时无法保存历史。';
    } catch (_error) {
      if (this.gateway !== gateway) return;
      this.live = [];
      this.boardStatus = '暂时无法刷新公告，已保存的公告仍可查看。';
    } finally {
      if (this.gateway === gateway) this.loading = false;
    }
  }

  private open(item: Announcement): void {
    this.detailStatus = '';
    this.answers = [];
    this.expandedSections = [];
    item.sections.forEach((section, index) => {
      if (section.expanded) this.expandedSections.push(index);
    });
    this.selected = item;
    if (!this.seen.includes(item.id)) {
      this.seen = [...this.seen, item.id].slice(-300);
      if (!this.persist()) this.detailStatus = '本机暂时无法保存已读状态。';
    }
  }

  private toggleSection(index: number): void {
    this.expandedSections = this.expandedSections.includes(index) ?
      this.expandedSections.filter(num => num !== index) : [...this.expandedSections, index];
  }

  private async openLink(action: string): Promise<void> {
    try {
      const target = url.URL.parseURL(action, this.connection.address + '/');
      if ((target.protocol !== 'https:' && target.protocol !== 'http:') || target.username || target.password) {
        throw new Error('unsupported address');
      }
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      await context.startAbility({ action: 'ohos.want.action.viewData', entities: ['entity.system.browsable'], uri: target.href });
    } catch (_error) {
      this.detailStatus = '无法打开这个链接。';
    }
  }

  private receipt(item: Announcement): VoteReceipt | undefined {
    if (!item.poll) return undefined;
    const key = voteKey(item.id, item.poll.id);
    return this.votes.find(vote => vote.key === key);
  }

  private receiptLabel(item: Announcement): string {
    const receipt = this.receipt(item);
    if (receipt?.state === 'unknown') return '提交结果未确认，可能已送达。';
    const option = item.poll?.options.find(row => row.id === receipt?.optionId);
    return option ? '已提交 · ' + option.label : '已提交';
  }

  private answer(question: CommunityQuestion, option?: string, text?: string): void {
    if (this.busy) return;
    const current = this.answers.find(row => row.questionId === question.id);
    const ids = current?.optionIds ?? [];
    const selected = option === undefined ? undefined : ids.includes(option) ? ids.filter(id => id !== option) :
      question.type === 'multiple' ? [...ids, option] : [option];
    if (selected && selected.length > question.max) return;
    this.answers = [...this.answers.filter(value => value.questionId !== question.id),
      { questionId: question.id, text: text, optionIds: selected }];
    this.detailStatus = '';
  }

  private async submitVote(item: Announcement): Promise<void> {
    const gateway = this.gateway;
    const poll = item.poll;
    if (!gateway || !poll || this.busy || this.receipt(item) || !pollAvailable(item, this.live.includes(item.id))) return;
    const payload = makeVote(item, this.answers, this.version);
    if (!payload) {
      this.detailStatus = '请检查必答项、选项数量和答案长度。';
      return;
    }
    const key = voteKey(item.id, poll.id);
    const pending: VoteReceipt = { key: key, state: 'unknown' };
    const votes = [...this.votes, pending].slice(-300);
    if (!this.persist(votes)) {
      this.detailStatus = '无法在本机保存投票状态，请稍后重试。';
      return;
    }
    this.votes = votes;
    this.busy = true;
    this.detailStatus = '';
    const result = await gateway.submitCommunity(payload);
    if (this.gateway !== gateway) return;
    if (result.state !== 'unknown') {
      const final = this.votes.filter(receipt => receipt.key !== key);
      if (result.state === 'accepted') final.push({ key: key, state: 'sent', optionId: payload.optionId });
      const saved = this.persist(final);
      this.votes = final;
      this.detailStatus = result.message + (saved ? '' : ' 本机暂时无法更新投票记录。');
      if (result.state === 'accepted') this.answers = [];
    } else {
      this.detailStatus = result.message;
    }
    this.busy = false;
  }

  private feedbackReady(): boolean {
    const body = this.message.trim();
    return !this.busy && !this.feedbackUncertain && !!body && body.length <= FEEDBACK_LIMIT &&
      this.contact.trim().length <= CONTACT_LIMIT;
  }

  private async submitFeedback(): Promise<void> {
    const gateway = this.gateway;
    if (!gateway || !this.feedbackReady()) return;
    const payload: FeedbackSubmission = { type: this.feedbackType, message: this.message.trim(),
      appVersion: this.version, contact: this.contact.trim(), includeDiagnostics: this.diagnostics };
    this.busy = true;
    this.feedbackStatus = '';
    const result = await gateway.submitCommunity(payload);
    if (this.gateway !== gateway) return;
    this.feedbackStatus = result.message;
    this.feedbackUncertain = result.state === 'unknown';
    if (result.state === 'accepted') {
      this.message = '';
      this.contact = '';
      this.diagnostics = false;
    }
    this.busy = false;
  }

  private async copyFeedback(): Promise<void> {
    try {
      await copyDeviceText(this.message);
      if (this.gateway) this.getUIContext().getPromptAction().showToast({ message: '正文已复制' });
    } catch (_error) {
      if (this.gateway) this.getUIContext().getPromptAction().showToast({ message: '无法复制正文' });
    }
  }

  @Builder
  private board() {
    if (this.boardStatus) {
      Text(this.boardStatus).id('announcement_status').fontSize(14).fontColor(palette(this.paletteId).muted)
    }
    if (!this.items.length) {
      Text(this.loading ? '正在读取公告…' : '目前没有公告').fontSize(16).fontColor(palette(this.paletteId).muted)
    }
    ForEach(this.items, (item: Announcement, index: number) => {
      Column({ space: 6 }) {
        Button(item.title).id('announcement_' + index).type(ButtonType.Normal).width('100%')
          .fontColor(palette(this.paletteId).ink).onClick(() => this.open(item))
        if (!this.seen.includes(item.id)) Text('未读').fontSize(12).fontColor(palette(this.paletteId).accentText)
        if (item.publishedAt) {
          Text(new Date(item.publishedAt).toLocaleDateString()).fontSize(13).fontColor(palette(this.paletteId).muted)
        }
        if (item.summary) {
          Text(item.summary).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
            .fontSize(14).fontColor(palette(this.paletteId).muted)
        }
      }.padding(12).width('100%').alignItems(HorizontalAlign.Start).backgroundColor(palette(this.paletteId).surface).borderRadius(12)
    }, (item: Announcement) => item.id + ':' + this.boardRevision)
  }

  @Builder
  private detail(item: Announcement) {
    Text(item.title).id('announcement_title').fontSize(23).fontWeight(FontWeight.Bold).fontColor(palette(this.paletteId).ink)
    if (item.sections.length) {
      Text(item.summary).fontColor(palette(this.paletteId).ink).width('100%')
      ForEach(item.sections, (section: AnnouncementSection, index: number) => {
        Column({ space: 8 }) {
          Button(section.title).id('announcement_section_' + index).type(ButtonType.Normal).width('100%')
            .accessibilityDescription(this.expandedSections.includes(index) ? '收起' : '展开')
            .onClick(() => this.toggleSection(index))
          if (this.expandedSections.includes(index)) {
            Text(section.content).fontColor(palette(this.paletteId).ink).width('100%')
          }
        }.width('100%').alignItems(HorizontalAlign.Start)
      }, (_section: AnnouncementSection, index: number) => index.toString())
    } else {
      Text(item.content).id('announcement_body').fontColor(palette(this.paletteId).ink).width('100%')
    }
    if (item.actionUrl) {
      Button(item.actionText || '打开公告链接').id('announcement_link').type(ButtonType.Normal)
        .onClick(() => { void this.openLink(item.actionUrl); })
    }
    if (item.poll) {
      if (this.receipt(item) && !this.busy) {
        Text(this.receiptLabel(item)).id('community_vote_receipt').fontColor(palette(this.paletteId).ink)
      } else if (pollAvailable(item, this.live.includes(item.id))) {
        this.poll(item, item.poll)
      } else {
        Text('当前无法投票').fontColor(palette(this.paletteId).muted)
      }
    }
    if (this.detailStatus) Text(this.detailStatus).id('community_vote_status').fontColor(palette(this.paletteId).muted)
  }

  @Builder
  private poll(item: Announcement, poll: CommunityPoll) {
    Column({ space: 12 }) {
      Text(poll.question).fontSize(18).fontWeight(FontWeight.Medium).fontColor(palette(this.paletteId).ink)
      ForEach(poll.questions, (question: CommunityQuestion, index: number) => {
        Column({ space: 6 }) {
          if (poll.questions.length !== 1 || question.question !== poll.question) {
            Text(question.question).fontSize(15).fontColor(palette(this.paletteId).ink)
          }
          if (question.type === 'text') {
            TextArea({ text: this.answers.find(row => row.questionId === question.id)?.text ?? '',
              placeholder: question.placeholder || '输入回答' })
              .id('community_text_' + index).enabled(!this.busy).constraintSize({ minHeight: 60, maxHeight: 180 })
              .onChange(value => this.answer(question, undefined, value))
            Text((question.min ? '必填 · ' : '选填 · ') + '最多 ' + question.max + ' 字符')
              .fontSize(13).fontColor(palette(this.paletteId).muted)
          } else {
            Text(question.type === 'single' ? (question.min ? '请选择一项' : '可选择一项') :
              '可选 ' + question.min + '–' + question.max + ' 项').fontSize(13).fontColor(palette(this.paletteId).muted)
            ForEach(question.options, (option: CommunityOption, optionIndex: number) => {
              Button(option.label).type(ButtonType.Normal).id('community_option_' + index + '_' + optionIndex)
                .width('100%').enabled(!this.busy)
                .accessibilitySelected(this.answers.find(row => row.questionId === question.id)?.optionIds?.includes(option.id) === true)
                .backgroundColor(this.answers.find(row => row.questionId === question.id)?.optionIds?.includes(option.id) ?
                  palette(this.paletteId).accent : palette(this.paletteId).bubble)
                .fontColor(this.answers.find(row => row.questionId === question.id)?.optionIds?.includes(option.id) ?
                  Color.White : palette(this.paletteId).ink).onClick(() => this.answer(question, option.id))
              if (option.description) Text(option.description).fontSize(13).fontColor(palette(this.paletteId).muted)
            }, (option: CommunityOption) => option.id)
          }
        }.width('100%').alignItems(HorizontalAlign.Start)
      }, (question: CommunityQuestion) => question.id)
      Button(this.busy ? '提交中…' : '提交投票').id('submit_community_vote').enabled(!this.busy)
        .onClick(() => { void this.submitVote(item); })
    }.width('100%').padding(12).alignItems(HorizontalAlign.Start).backgroundColor(palette(this.paletteId).surface).borderRadius(12)
  }

  @Builder
  private feedbackChoice(value: FeedbackType, label: string) {
    Button(label).id('feedback_type_' + value).type(ButtonType.Normal).enabled(!this.busy)
      .accessibilitySelected(this.feedbackType === value)
      .backgroundColor(this.feedbackType === value ? palette(this.paletteId).accent : palette(this.paletteId).bubble)
      .fontColor(this.feedbackType === value ? Color.White : palette(this.paletteId).ink)
      .onClick(() => this.feedbackType = value)
  }

  @Builder
  private feedbackForm() {
    Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(6) } }) {
      this.feedbackChoice('bug', '问题')
      this.feedbackChoice('suggestion', '建议')
      this.feedbackChoice('other', '其他')
    }.width('100%')
    TextArea({ text: this.message, placeholder: '描述遇到的问题或建议' }).id('community_feedback_message')
      .accessibilityText('反馈正文').enabled(!this.busy).width('100%').constraintSize({ minHeight: 140, maxHeight: 260 })
      .onChange(value => this.message = value)
    Text(this.message.trim().length + ' / ' + FEEDBACK_LIMIT).fontSize(13)
      .fontColor(this.message.trim().length > FEEDBACK_LIMIT ? $r('app.color.danger') : palette(this.paletteId).muted)
    TextInput({ text: this.contact, placeholder: '联系方式（选填）' }).id('community_feedback_contact')
      .accessibilityText('联系方式').enabled(!this.busy).width('100%').onChange(value => this.contact = value)
    if (this.contact.trim().length > CONTACT_LIMIT) {
      Text('联系方式最多 ' + CONTACT_LIMIT + ' 字符').fontSize(13).fontColor($r('app.color.danger'))
    }
    Row({ space: 10 }) {
      Text('附加网关诊断摘要').layoutWeight(1).fontColor(palette(this.paletteId).ink)
      Toggle({ type: ToggleType.Switch, isOn: this.diagnostics }).id('community_feedback_diagnostics')
        .accessibilityText('附加网关诊断摘要').enabled(!this.busy).onChange(value => this.diagnostics = value)
    }.width('100%')
    Text('反馈由当前网关转发至项目反馈服务。').fontSize(13).fontColor(palette(this.paletteId).muted)
    if (this.feedbackStatus) Text(this.feedbackStatus).id('community_feedback_status').fontColor(palette(this.paletteId).ink)
    Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(6) } }) {
      Button(this.busy ? '提交中…' : '发送反馈').id('submit_community_feedback').enabled(this.feedbackReady())
        .onClick(() => { void this.submitFeedback(); })
      if (this.message) {
        Button('复制正文').id('copy_community_feedback').type(ButtonType.Normal).enabled(!this.busy)
          .onClick(() => { void this.copyFeedback(); })
      }
      if (this.feedbackUncertain) {
        Button('允许再次提交').id('retry_community_feedback').type(ButtonType.Normal)
          .onClick(() => this.feedbackUncertain = false)
      }
    }.width('100%')
  }

  build() {
    Scroll() {
      Column({ space: 14 }) {
        Row({ space: 8 }) {
          Button('返回').type(ButtonType.Normal).id('close_community').enabled(!this.busy).onClick(() => this.back())
          Text(this.selected ? '公告详情' : this.tab === 'feedback' ? '用户反馈' : '公告')
            .fontSize(22).fontWeight(FontWeight.Bold).fontColor(palette(this.paletteId).ink).layoutWeight(1)
          if (!this.selected && this.tab === 'board') {
            Button('刷新').id('refresh_announcements').type(ButtonType.Normal).enabled(!this.loading)
              .onClick(() => { void this.refresh(); })
            Button('反馈').id('open_community_feedback').type(ButtonType.Normal).onClick(() => this.tab = 'feedback')
          }
        }.width('100%')
        if (this.selected) this.detail(this.selected)
        else if (this.tab === 'feedback') this.feedbackForm()
        else this.board()
      }.width('100%').constraintSize({ maxWidth: 720 }).padding(16).alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%').align(Alignment.Top).id('community_page')
  }
}
