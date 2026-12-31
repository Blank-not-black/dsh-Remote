import { UI_LANGUAGE, uiLabel } from '../services/UiLabels';
import { common } from '@kit.AbilityKit';
import { PALETTE_KEY, palette } from '../services/Appearance';
import { Gateway, GatewayError } from '../services/Gateway';
import { personalDevice } from '../services/DeviceHub';
import { chooseDocument } from '../services/PortableDocuments';
import { RELAY_PORTAL, RelayAccount, RelayChange, RelayStatus, RelayTarget, SavedRelay, ServiceCommand, ServiceHost,
  ServiceView, issueRelay, parseRelayActivation, relayDate, relayLocal, relayOrigin, relayPhase, relayPin,
  relayQuote, relayBytes, SeatAction, ServiceGroup } from '../services/CloudRelay';
import { UiChip, UiGroupHead, UiIconButton, UiPageHead, UiPrimaryButton } from './UiKit';

@Component
export struct CloudRelayPage {
  @StorageProp(UI_LANGUAGE) private uiLanguage: string = 'zh';
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  gateway?: Gateway;
  names: Map<string, string> = new Map<string, string>();
  onCheckPin: (origin: string, pin: string) => boolean = () => false;
  onSave: (gateway: Gateway, relay: SavedRelay) => Promise<boolean> = async () => false;
  onExit: () => void = () => {};
  @State private status?: RelayStatus = undefined;
  @State private services?: ServiceView = undefined;
  @State private targets: RelayTarget[] = [];
  @State private token: string = '';
  @State private trade: string = '';
  @State private busy: boolean = false;
  @State private feedback: string = '';
  @State private confirmation: string = '';
  private action?: () => Promise<void>;
  private active: boolean = false;
  private account: RelayAccount = new RelayAccount();
  private probe?: Gateway;

  private label(text: string): string {
    return uiLabel(text, this.uiLanguage);
  }

  aboutToAppear(): void {
    this.active = true;
    void this.perform(() => this.load());
  }

  aboutToDisappear(): void {
    this.active = false;
    this.action = undefined;
    this.probe?.close();
    this.token = '';
    this.trade = '';
  }

  private async perform(action: () => Promise<void>): Promise<void> {
    if (!this.active || this.busy || !this.gateway) return;
    this.confirmation = '';
    this.action = undefined;
    this.feedback = '';
    this.busy = true;
    try {
      await action();
    } catch (error) {
      if (!this.active) return;
      const status = error instanceof GatewayError ? error.status : 0;
      const reason = error instanceof Error ? error.message : '';
      this.feedback = reason === 'ACCOUNT_CHANGED' || reason === 'STALE_SERVICE' ? '设备或名额已变化，请刷新权益后重新选择。' :
        reason === 'NO_SERVICE_RIGHTS' ? '请用管理设备调整中转名额。' :
        status === 404 || status === 405 ? '主机暂不支持此操作，请检查网关版本。' :
        status === 403 || status === 401 ? '主机未授权，请检查当前电脑与管理权限。' :
          status === 409 ? '主机状态已变化，请刷新后重新确认。' : '未能确认结果，请先刷新核对，避免重复提交。';
    } finally {
      if (this.active) this.busy = false;
    }
  }

  private ask(message: string, action: () => Promise<void>): void {
    if (this.busy || !this.active || this.action) return;
    this.action = action;
    this.confirmation = message;
  }

  private async load(): Promise<void> {
    if (!this.gateway) return;
    this.status = undefined;
    this.services = undefined;
    this.targets = [];
    if (this.gateway.quickTunnel) {
      this.feedback = '已通过加密快速入口连接。请直连局域网管理云中转。';
      return;
    }
    const result = await this.gateway.relayStatus();
    if (this.active) this.status = result;
  }

  private async change(body: RelayChange): Promise<void> {
    const gateway = this.gateway;
    if (!gateway || !relayLocal(gateway, this.status)) return;
    if (body.activation && body.activation.expiresAt <= Date.now()) {
      this.feedback = '激活文件已过期。';
      return;
    }
    this.services = undefined;
    this.targets = [];
    const next = await gateway.relayStatus(body);
    if (!this.active) return;
    this.status = next;
    if (next.canPairLocally === undefined) {
      const refreshed = await gateway.relayStatus();
      if (!this.active) return;
      this.status = refreshed;
    }
    this.feedback = next.activationRequest?.phase === 'pending' ? '已提交，请在电脑确认后刷新。' :
      '主机已接收操作，请刷新核对中转状态。';
  }

  private async activate(): Promise<void> {
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    let raw: string | undefined;
    try {
      raw = await chooseDocument(context, 4096);
      if (raw === undefined || !this.active || !this.gateway || !relayLocal(this.gateway, this.status)) return;
      const activation = parseRelayActivation(raw, Date.now());
      this.busy = false;
      this.ask('将激活文件提交给 ' + this.gateway.connection.address + '？文件有效期至 ' +
        relayDate(activation.expiresAt) + '。请先核对电脑和对应的中转资格。',
        () => this.change({ action: 'activate-file', activation: activation }));
    } catch {
      if (this.active) this.feedback = '无法读取有效的激活文件，请检查格式和有效期。';
    }
  }

  private askEnrollment(): void {
    const key = this.token.trim();
    this.token = '';
    if (!/^dsrp_[a-f0-9]{16}\.[\w-]{43}$/.test(key)) {
      this.feedback = '请填写完整的中转密钥。';
      return;
    }
    this.ask('使用此密钥绑定当前局域网电脑？密钥仅在此次提交时使用。',
      () => this.change({ action: 'enroll', key: key }));
  }

  private async pair(status: RelayStatus): Promise<void> {
    const gateway = this.gateway;
    if (!gateway) return;
    if (!this.onCheckPin(relayOrigin(status.publicUrl), relayPin(status))) {
      this.feedback = '证书与本机已有配对不同。请核实电脑后再移除旧配对。';
      return;
    }
    const paired = await issueRelay(gateway, status, () => this.active && this.gateway === gateway &&
      this.onCheckPin(relayOrigin(status.publicUrl), relayPin(status)));
    if (!this.active || !await this.onSave(gateway, paired)) throw new Error('STALE');
    if (!this.active) return;
    this.feedback = '已保存加密配对，正在检查公网会话。';
    const reader = new Gateway({ address: paired.origin, relayPairing: paired.file, token: gateway.connection.token,
      computerId: gateway.connection.computerId });
    this.probe = reader;
    try {
      await reader.check();
      const remote = await reader.relayStatus();
      if (relayPin(remote) !== paired.pin || remote.publicUrl !== paired.origin) throw new Error('MISMATCH');
      await reader.sessions();
      if (this.active) this.feedback = '公网会话读取成功。当前仍使用局域网连接。';
    } catch {
      if (this.active) this.feedback = '配对已保存，公网连接尚未验证成功。请稍后从连接管理中重试已保存的线路。';
    } finally {
      reader.close();
      this.probe = undefined;
    }
  }

  private async updateServices(command: ServiceCommand): Promise<void> {
    const gateway = this.gateway;
    if (!gateway) return;
    this.targets = [];
    this.trade = '';
    this.services = undefined;
    let reply: ServiceView;
    try {
      reply = await this.account.update(gateway, command, () => this.active && this.gateway === gateway, this.names);
    } catch (error) {
      if (this.active && this.gateway === gateway) this.status = undefined;
      throw error as Error;
    }
    if (!this.active || this.gateway !== gateway) return;
    this.services = reply;
    this.feedback = command.action === 'buy' ? '分配已登记，请核对办理状态。' : '已更新服务记录。';
    if (reply.groups) {
      // Refresh may activate or detach this computer. Never leave a stale
      // pairing button visible if the new connection status cannot be read.
      this.status = undefined;
      try {
        const current = await gateway.relayStatus();
        if (this.active && this.gateway === gateway) this.status = current;
      } catch {
        if (this.active) this.feedback = '权益已更新，当前电脑的连接状态待刷新。';
      }
    }
  }

  private seatName(host: ServiceHost): string {
    return host.name || this.label('已离开设备树的电脑') + ' · ' + host.id.slice(-6);
  }

  private seatLabel(option: SeatAction): string {
    if (option.command.action === 'linkRelay') return this.label('绑定本设备树');
    if (option.command.action === 'removeRelayHost') return this.label('释放名额');
    return this.label('使用资格') + ' ' + option.number;
  }

  private confirmSeat(host: ServiceHost, option: SeatAction): void {
    const command = option.command;
    const group = option.number ? this.label('资格') + ' ' + option.number + ' · ' : '';
    const effect = command.action === 'linkRelay' ? '绑定已有资格，保留原到期日。本设备树内的电脑将可共享名额。' :
      command.action === 'removeRelayHost' ? '将断开这台电脑的云中转。局域网配对和到期日不变，重新开启时公网地址会变。' :
        '使用一个已有名额，共用到期日，无需付款。若显示待激活，请在目标电脑刷新权益。';
    const warning = host.current && command.action === 'removeRelayHost' ?
      '\n' + this.label('如果正在使用中转，当前连接会断开。') : '';
    this.ask(this.seatLabel(option) + ' · ' + this.seatName(host) + '\n' + group +
      (option.expiry ? this.label('到期日') + ' ' + this.label(option.expiry) : this.label('待首次激活')) +
      '\n' + this.label(effect) + warning, () => this.updateServices(command));
  }

  private async openSite(uri: string): Promise<void> {
    if (!uri || (uri !== RELAY_PORTAL && uri !== RELAY_PORTAL + '#manage' && uri !== this.account.paymentUrl)) return;
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    await context.startAbility({ action: 'ohos.want.action.viewData', entities: ['entity.system.browsable'], uri: uri });
  }

  private portal(manage: boolean): void {
    this.ask('在浏览器打开官方办理页？请自行保管查询凭证。申请进度、续费和站内消息可以在办理页查看。',
      () => this.openSite(RELAY_PORTAL + (manage ? '#manage' : '')));
  }

  private local(): boolean {
    return !!this.gateway && relayLocal(this.gateway, this.status);
  }

  private count(id: string): number {
    return this.targets.find(target => target.id === id)?.count ?? 0;
  }

  private adjust(host: ServiceHost, delta: number): void {
    const count = this.count(host.id) + delta;
    if (count < 0 || count > host.capacity || this.busy || this.action) return;
    const next = this.targets.filter(item => item.id !== host.id);
    if (count) next.push({ id: host.id, count: count });
    this.targets = next;
  }

  private quote(): void {
    if (!this.services) return;
    try {
      const value = relayQuote(this.services, this.targets);
      this.ask(value.message, () => this.updateServices(value.command));
    } catch {
      this.feedback = '请核对可用期数，每次最多补买三期。';
    }
  }

  @Builder
  private hostSettings(status: RelayStatus) {
    Column({ space: 10 }) {
      Text(this.label('当前电脑') + ' · ' + (this.names.get(this.gateway?.connection.computerId ?? '') ||
        this.gateway?.connection.address || ''))
        .fontSize(13).fontColor(palette(this.paletteId).muted).wordBreak(WordBreak.BREAK_ALL)
      Text(this.label(!status.configured ? '尚未开通' : status.enabled ? relayPhase(status.phase) : '已停用'))
        .fontSize(20).fontWeight(600).fontColor(palette(this.paletteId).ink)
      if (status.configured) {
        Text((relayOrigin(status.publicUrl) || this.label('等待主机确认地址')) + ' · ' +
          this.label('到期日') + ' ' + this.label(relayDate(status.expiresAt)))
          .fontSize(14).fontColor(palette(this.paletteId).muted).wordBreak(WordBreak.BREAK_ALL)
        Text(this.label(status.e2ee?.enabled ? '端到端加密' : '当前主机未启用端到端加密'))
          .fontSize(14).fontColor(palette(this.paletteId).muted)
        if (status.daily?.unlimited || status.daily?.limitBytes) {
          Text(this.label((status.daily.period ?? status.quotaPeriod) === 'month' ? '本期流量' : '今日流量') +
            ' · ' + relayBytes(status.daily.usedBytes) +
            (status.daily.unlimited ? ' · ' + this.label('不限流量') : ' / ' + relayBytes(status.daily.limitBytes)))
            .fontSize(14).fontColor(palette(this.paletteId).muted)
        }
      }
      if (status.activationRequest) {
        Text('激活申请 · ' + relayPhase(status.activationRequest.phase)).fontSize(14).fontColor(palette(this.paletteId).ink)
      }
      if (this.local() && relayPin(status)) {
        UiPrimaryButton({ label: '配置本机加密中转', viewId: 'cloud_pair', isEnabled: !this.busy,
          onTap: () => this.ask('确认通过 ' + this.gateway?.connection.address + ' 配对 ' + status.publicUrl +
            '？请核对电脑证书指纹。\n' + relayPin(status) + '\n会在电脑创建设备授权并验证公网连接。',
            () => this.pair(status)) })
      }
      if (this.local() && status.activationImport) {
        UiChip({ label: '导入激活文件', viewId: 'cloud_file', isEnabled: !this.busy,
          onTap: () => { void this.perform(() => this.activate()); } })
      }
      if (!this.local()) {
        Text(this.label('请直连电脑的局域网地址后再激活或添加公网配对。')).fontSize(13).fontColor(palette(this.paletteId).muted)
      } else if (status.canManage) {
        if (status.configured) {
          UiChip({ label: status.enabled ? '停用中转' : '启用中转', viewId: 'cloud_toggle', isEnabled: !this.busy,
            onTap: () => this.ask((status.enabled ? '停用' : '启用') + '当前电脑的中转服务？',
              () => this.change({ action: status.enabled ? 'disable' : 'enable' })) })
        } else {
          TextInput({ text: this.token, placeholder: uiLabel('已有中转密钥', this.uiLanguage) }).type(InputType.Password).maxLength(70)
            .id('cloud_enroll_key').onChange((value: string) => { this.token = value; })
          UiChip({ label: '使用密钥绑定', viewId: 'cloud_enroll', isEnabled: !this.busy, onTap: () => this.askEnrollment() })
        }
      }
    }.width('100%').padding(16).backgroundColor(palette(this.paletteId).card)
      .alignItems(HorizontalAlign.Start).borderRadius(16)
  }

  @Builder
  private sharedLedger(view: ServiceView) {
    Text(this.label(view.hint ?? '')).fontSize(14).fontColor(palette(this.paletteId).muted)
    ForEach(view.groups ?? [], (group: ServiceGroup) => {
      Column({ space: 6 }) {
        Row({ space: 8 }) {
          Text(this.label('资格') + ' ' + group.number).fontSize(16).fontWeight(600)
            .fontColor(palette(this.paletteId).ink).layoutWeight(1)
          Text(group.total + ' / 3').fontSize(16).fontWeight(600).fontColor(palette(this.paletteId).accentText)
        }.width('100%')
        Text((group.expiry ? this.label(group.active ? '到期日' : '已到期') + ' ' + this.label(group.expiry) :
          this.label('待首次激活')) + (group.renewal ? ' · ' + this.label(group.renewal) : ''))
          .fontSize(14).fontColor(palette(this.paletteId).ink)
        if (group.active) {
          Text(this.label('可用名额') + ' ' + group.free + ' · ' + this.label('本期流量') + ' ' + group.usage)
            .fontSize(13).fontColor(palette(this.paletteId).muted)
        }
      }.width('100%').padding(16).borderRadius(16).alignItems(HorizontalAlign.Start)
        .backgroundColor(palette(this.paletteId).card)
    }, (group: ServiceGroup) => JSON.stringify(group))
    UiGroupHead({ title: '电脑分配', viewId: 'cloud_computers' })
    ForEach(view.hosts, (host: ServiceHost) => {
      Column({ space: 6 }) {
        Text(this.seatName(host) + (host.current ? ' · ' + this.label('当前电脑') : '')).fontSize(16)
          .fontWeight(500).fontColor(palette(this.paletteId).ink).wordBreak(WordBreak.BREAK_ALL)
        Text((host.number ? this.label('资格') + ' ' + host.number + ' · ' : '') + this.label(host.status))
          .fontSize(14).fontColor(palette(this.paletteId).muted)
        ForEach(host.actions ?? [], (option: SeatAction) => {
          Button(this.seatLabel(option)).type(ButtonType.Normal).borderRadius(12).width('100%')
            .constraintSize({ minHeight: 48 }).fontSize(14).fontColor(palette(this.paletteId).accentText)
            .backgroundColor(palette(this.paletteId).accentSoft).enabled(!this.busy)
            .accessibilityText(this.seatLabel(option) + ' · ' + this.seatName(host))
            .id('cloud_' + option.command.action + '_' + host.id + '_' + option.number)
            .onClick(() => this.confirmSeat(host, option))
        }, (option: SeatAction) => JSON.stringify(option))
      }.width('100%').alignItems(HorizontalAlign.Start).padding(14).borderRadius(16)
        .backgroundColor(palette(this.paletteId).card)
    }, (host: ServiceHost) => JSON.stringify(host))
  }

  @Builder
  private allocation(host: ServiceHost, ledger: ServiceView) {
    Row({ space: 8 }) {
      Column({ space: 4 }) {
        Text(host.name).fontSize(15).fontWeight(500).fontColor(palette(this.paletteId).ink)
        Text(host.status).fontSize(13).fontColor(palette(this.paletteId).muted)
      }.alignItems(HorizontalAlign.Start).layoutWeight(1)
      if (ledger.known && host.capacity && !ledger.closed && !ledger.waiting) {
        UiChip({ label: '−', viewId: 'cloud_less_' + host.id, isEnabled: !this.busy && this.count(host.id) > 0,
          onTap: () => this.adjust(host, -1) })
        Text(String(this.count(host.id))).fontColor(palette(this.paletteId).ink)
        UiChip({ label: '+', viewId: 'cloud_more_' + host.id,
          isEnabled: !this.busy && this.count(host.id) < host.capacity, onTap: () => this.adjust(host, 1) })
      }
    }.width('100%').padding(12).borderRadius(12).backgroundColor(palette(this.paletteId).surface)
  }

  @Builder
  private ledger(view: ServiceView) {
    if (view.known) {
      Text(view.closed ? '已停止新办理，原有排期仍有效。' : '可分配 ' + view.available + ' 期 · 每期 31 天')
        .fontSize(14).fontColor(palette(this.paletteId).ink)
    }
    ForEach(view.hosts, (host: ServiceHost) => {
      this.allocation(host, view)
    }, (host: ServiceHost) => JSON.stringify(host) + this.count(host.id))
    if (view.waiting) {
      Text(view.waiting + '。已付款请勿重复支付。').fontColor(palette(this.paletteId).ink).fontSize(14)
      if (view.unpaid) {
        if (this.account.paymentUrl) {
          UiChip({ label: '查看支付链接', viewId: 'cloud_pay', isEnabled: !this.busy,
            onTap: () => this.ask('将打开爱发电支付页。请保留专属留言，已付款请取消并刷新权益。',
              () => this.openSite(this.account.paymentUrl)) })
        }
        UiChip({ label: '取消待付分配', viewId: 'cloud_cancel_order', isEnabled: !this.busy,
          onTap: () => this.ask('确认尚未付款并取消此次分配？这不会撤回已支付的订单。',
            () => this.updateServices({ action: 'cancel' })) })
      }
    } else if (this.targets.length > 0) {
      UiPrimaryButton({ label: '核对分配和费用', viewId: 'cloud_quote', isEnabled: !this.busy,
        onTap: () => this.quote() })
    }
    ForEach(view.orders, (order: string) => {
      Text(order).fontSize(13).fontColor(palette(this.paletteId).muted)
    })
    TextInput({ text: this.trade, placeholder: uiLabel('输入爱发电订单号', this.uiLanguage) }).id('cloud_trade').maxLength(80)
      .onChange((value: string) => { this.trade = value; })
    UiChip({ label: '核单补发', viewId: 'cloud_check', isEnabled: !this.busy && /^[\w-]{1,80}$/.test(this.trade),
      onTap: () => {
        const trade = this.trade;
        this.ask('向中转服务核对本账户订单？核对成功后可能自动分配至所选电脑。',
          () => this.updateServices({ action: 'check', trade: trade }));
      } })
  }

  build() {
    Column({ space: 10 }) {
      Row({ space: 8 }) {
        UiIconButton({ label: '←', viewId: 'cloud_back', onTap: this.onExit })
        Column() {
          UiPageHead({ title: '云中转', subtitle: '公网连接和服务期', viewId: 'cloud_relay' }) {
            UiChip({ label: this.busy ? '处理中' : '刷新', viewId: 'cloud_refresh', isEnabled: !this.busy && !this.confirmation,
              onTap: () => { void this.perform(() => this.load()); } })
          }
        }.layoutWeight(1)
      }.width('100%')
      if (this.feedback) {
        Text(this.label(this.feedback)).width('100%').fontSize(14).fontColor(palette(this.paletteId).ink)
      }
      Scroll() {
        Column({ space: 12 }) {
          if (this.status) {
            this.hostSettings(this.status)
          }
          if ((this.status?.ownerTree || this.services) && personalDevice(this.gateway?.connection.token ?? '')) {
            UiGroupHead({ title: '中转资格', viewId: 'cloud_service_header' })
            UiChip({ label: '刷新权益与核单', viewId: 'cloud_ledger', isEnabled: !this.busy,
              onTap: () => this.ask(this.label('查询已有资格并同步名额？已付款订单可能自动分配。'),
                () => this.updateServices({ action: 'refresh' })) })
            if (this.services?.groups) {
              this.sharedLedger(this.services)
            } else if (this.services) {
              this.ledger(this.services)
            }
          }
          UiGroupHead({ title: '登记与续费', viewId: 'cloud_registration' })
          if (this.services?.groups) {
            Text(this.label('共享资格请在电脑的云中转页办理或续费。下方链接用于独立办理和查询。'))
              .fontColor(palette(this.paletteId).muted).fontSize(13)
          }
          Flex({ wrap: FlexWrap.Wrap }) {
            UiChip({ label: '查看套餐与登记', viewId: 'cloud_apply', isEnabled: !this.busy, onTap: () => this.portal(false) })
              .margin({ right: 8, bottom: 8 })
            UiChip({ label: '查询进度与续费', viewId: 'cloud_renew', isEnabled: !this.busy, onTap: () => this.portal(true) })
          }
        }.width('100%').constraintSize({ maxWidth: 680 }).alignItems(HorizontalAlign.Start).padding({ bottom: 28 })
      }.width('100%').layoutWeight(1).enabled(!this.confirmation)
      if (this.confirmation) {
        Scroll() {
          Text(this.confirmation).fontColor(palette(this.paletteId).ink).fontSize(14).width('100%').wordBreak(WordBreak.BREAK_ALL)
        }.constraintSize({ maxHeight: '32%' })
        Row({ space: 12 }) {
          Button(this.label('取消')).id('cloud_decline').type(ButtonType.Normal).borderRadius(12).layoutWeight(1)
            .constraintSize({ minHeight: 48 }).fontSize(15).fontColor(palette(this.paletteId).ink)
            .backgroundColor(palette(this.paletteId).card).onClick(() => { this.action = undefined; this.confirmation = ''; })
          Button(this.label('确认')).id('cloud_confirm').type(ButtonType.Normal).borderRadius(12).layoutWeight(1)
            .constraintSize({ minHeight: 48 }).fontSize(15).fontColor(palette(this.paletteId).onAccent)
            .backgroundColor(palette(this.paletteId).accent).enabled(!this.busy)
            .onClick(() => { if (this.action) void this.perform(this.action); })
        }
      }
    }.width('100%').height('100%').padding(16).backgroundColor(palette(this.paletteId).surface)
  }
}
