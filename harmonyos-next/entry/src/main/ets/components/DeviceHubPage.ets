import { UI_LANGUAGE, uiLabel } from '../services/UiLabels';
import { PALETTE_KEY, palette } from '../services/Appearance';
import { Computer, DevicePreview, computerRoutes, matchingProfiles, personalDevice, privateAddress, routeOrder, sessionPreviews } from '../services/DeviceHub';
import { AccessReply, Controller, DeviceAccess, DeviceCommand, PendingController, accessRequest, allowedCommand,
  roleName } from '../services/DeviceAccess';
import { Gateway } from '../services/Gateway';
import { connectionOrigin } from '../services/ConnectionStore';
import { updatePending } from '../services/Interactions';
import { UiChip, UiGroup, UiGroupHead, UiIconButton, UiPageHead } from './UiKit';

interface ComputerPreview {
  id: string;
  rows: DevicePreview[];
  message: string;
}

@Component
export struct DeviceHubPage {
  @StorageProp(UI_LANGUAGE) private uiLanguage: string = 'zh';
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  gateway?: Gateway;
  items: Computer[] = [];
  @State private shown: Computer[] = [];
  @State overview: boolean = false;
  @Prop foreground: boolean = true;
  legacy: boolean = false;
  unverified: number = 0;
  onUpgrade: (id: string) => void = () => {};
  onRoutes: (source: Gateway, reply: AccessReply, view: DeviceAccess) => Computer[] = () => this.items;
  private updateTimer: number = -1;
  relayOrigins: string[] = [];
  onExit: () => void = () => {};
  onOpen: (profile: string, id: string) => void = () => {};
  onSetup: () => void = () => {};
  onAdd: () => void = () => {};
  onRelay: (overview: boolean) => void = () => {};
  @State private previews: ComputerPreview[] = [];
  @State private access?: DeviceAccess = undefined;
  @State private feedback: string = '';
  @State private busy: boolean = false;
  @State private loading: boolean = false;
  @State private intent?: DeviceCommand = undefined;
  @State private confirmText: string = '';
  @State private expanded: string = '';
  private readers: Set<Gateway> = new Set();
  private mounted: boolean = false;

  aboutToAppear(): void {
    this.mounted = true;
    this.shown = this.items.slice();
    this.updateTimer = setInterval(() => {
      if (this.mounted && this.foreground && !this.loading && !this.busy && !this.intent && !this.expanded &&
        this.gateway && personalDevice(this.gateway.connection.token)) void this.manage({ action: 'sync' }, true);
    }, 12000);
    void this.refresh();
  }

  aboutToDisappear(): void {
    this.mounted = false;
    clearInterval(this.updateTimer);
    for (const reader of this.readers) reader.close();
    this.readers.clear();
  }

  private async preview(item: Computer): Promise<ComputerPreview> {
    for (const profile of matchingProfiles(item.selected, item.profiles)) {
      for (const address of routeOrder(profile, profile.lastAddress)) {
        if (!this.mounted) break;
        if (!profile.relayPairing && this.relayOrigins.includes(connectionOrigin(address))) continue;
        const reader = new Gateway({ address: address, token: profile.token, computerId: item.id,
          excluded: profile.excluded, relayPairing: profile.relayPairing });
        this.readers.add(reader);
        try {
          await reader.check();
          const sessions = await reader.sessions();
          const registry = await reader.workspaceRegistry().catch(() => undefined);
          const pending = await reader.poll('mux', 0, '', 0, true).catch(() => undefined);
          const requests = updatePending([], pending?.pending ?? pending?.baseline ?? []);
          const rows = sessionPreviews(item.selected.id, sessions, registry?.archivedIds ?? [], registry?.pinnedIds ?? [],
            requests.map(request => request.sessionId), profile.opened);
          return { id: item.id, rows: rows, message: rows.length ? '' : '还没有会话' };
        } catch {
          // Try only other routes belonging to this credential. Never display stale titles on rejection.
        } finally {
          this.readers.delete(reader);
          reader.close();
        }
      }
    }
    return { id: item.id, rows: [], message: '暂时无法读取，请检查网络和授权' };
  }

  private async worker(queue: Computer[]): Promise<void> {
    while (this.mounted && queue.length) {
      const item = queue.shift();
      if (!item) break;
      const preview = await this.preview(item);
      if (this.mounted) this.previews = [...this.previews, preview];
    }
  }

  private async refresh(): Promise<void> {
    if (this.loading || this.busy || !this.mounted) return;
    this.intent = undefined;
    this.previews = [];
    this.loading = true;

    if (this.gateway?.connection.computerId && personalDevice(this.gateway.connection.token)) {
      await this.manage({ action: 'sync' });
    }
    const queue = this.shown.slice();
    await Promise.all([this.worker(queue), this.worker(queue)]);
    if (this.mounted) this.loading = false;
  }

  private result(id: string): ComputerPreview | undefined {
    return this.previews.find(item => item.id === id);
  }

  private ask(command: DeviceCommand, message: string): void {
    if (this.busy || !this.access || !allowedCommand(this.access, command)) return;
    this.intent = command;
    this.confirmText = message;
    this.feedback = '';
  }

  private async exchange(ids: string[], blob: string): Promise<string[]> {
    const replies: string[] = [];
    const current = personalDevice(this.gateway?.connection.token ?? '');
    let bytes = 0;
    let attempts = 0;
    for (const item of this.shown) {
      if (!this.mounted || attempts >= 4) break;
      const profile = item.selected;
      if (item.active || !ids.includes(item.id) || !current || current !== personalDevice(profile.token)) continue;
      const address = profile.lastAddress;
      if (!address || !privateAddress(address) || profile.relayPairing || this.relayOrigins.includes(connectionOrigin(address))) continue;
      const reader = new Gateway({ address: address, token: profile.token, computerId: item.id, excluded: profile.excluded });
      this.readers.add(reader);
      attempts++;
      try {
        const reply = await reader.exchangeDevices(blob);
        if (reply && bytes + reply.length < 180000) {
          replies.push(reply);
          bytes += reply.length;
        }
      } catch {
        // Offline peers can converge on a later manual refresh. Never retry an administration command.
      } finally {
        reader.close();
        this.readers.delete(reader);
      }
    }
    return this.mounted ? replies : [];
  }

  private async manage(command: DeviceCommand, quiet: boolean = false): Promise<void> {
    if (!this.gateway || this.busy || !this.mounted) return;
    const sync = command.action === 'sync';
    if (!sync && (!this.access || !allowedCommand(this.access, command))) return;
    this.intent = undefined;
    this.busy = true;
    if (!quiet) this.feedback = sync ? '正在核对设备权限…' : '正在提交…';
    try {
      const source = this.gateway;
      const view = await accessRequest(source, command, (ids: string[], blob: string) => this.exchange(ids, blob),
        (reply: AccessReply, access: DeviceAccess) => {
          if (!this.mounted || !this.foreground) return;
          const next = this.onRoutes(source, reply, access);
          const before = this.shown;
          this.shown = next;
          if (!this.loading) {
            const fresh = next.filter(pc => !before.some(prior => prior.selected.id === pc.selected.id));
            this.previews = this.previews.filter(p => next.some(pc => pc.id === p.id &&
              before.some(prior => prior.selected.id === pc.selected.id)));
            if (fresh.length) void this.worker(fresh);
          }
        });
      if (!this.mounted) return;
      this.access = view;
      this.expanded = '';
      if (!quiet) this.feedback = sync ? '' : '设备权限已更新';
    } catch {
      if (!this.mounted) return;
      this.access = undefined;
      this.feedback = sync ? '未能读取设备权限，请检查连接后刷新。' : '未确认操作结果，请刷新核对。';
    } finally {
      if (this.mounted) this.busy = false;
    }
  }

  private summary(priority: number): DevicePreview[] {
    const rows: DevicePreview[] = [];
    for (const source of this.previews) {
      if (!this.shown.some(pc => pc.id === source.id)) continue;
      for (const row of source.rows) {
        if (row.priority === priority && (priority !== 3 || row.status === '最近打开')) rows.push(row);
      }
    }
    rows.sort((a, b) => b.time - a.time);
    return priority === 3 ? rows.slice(0, 10) : rows;
  }

  private sourceName(profileId: string): string {
    return this.shown.find(pc => pc.selected.id === profileId)?.name ?? '';
  }

  @Builder
  private summaryRows() {
    ForEach(['待处理', '进行中', '置顶', '最近打开'], (title: string, priority: number) => {
      if (this.summary(priority).length > 0) {
        UiGroupHead({ title: uiLabel(title, this.uiLanguage) + ' · ' + this.summary(priority).length, viewId: 'hub_category_' + priority })
        UiGroup({ viewId: 'hub_rows_' + priority }) {
          ForEach(this.summary(priority), (row: DevicePreview) => {
            Column({ space: 3 }) {
              Text(row.title).fontSize(15).fontColor(palette(this.paletteId).ink).maxLines(2)
              Text(this.sourceName(row.profileId)).fontSize(12).fontColor(palette(this.paletteId).muted)
            }.alignItems(HorizontalAlign.Start).width('100%').padding(12).enabled(!this.busy)
              .id('overview_' + row.profileId + '_' + row.id).onClick(() => this.onOpen(row.profileId, row.id))
          }, (row: DevicePreview) => JSON.stringify([row.profileId, row.id, row.title, row.time]))
        }
      }
    }, (title: string) => title)
    if (this.loading || this.previews.some((item: ComputerPreview) => !!item.message)) {
      Text(uiLabel(this.loading ? '正在更新会话…' : '部分电脑没有可显示的会话，请在「我的电脑」核对。', this.uiLanguage))
        .fontSize(13).fontColor(palette(this.paletteId).muted)
    } else {
      Text(uiLabel('这里只显示待处理、进行中、置顶和最近打开的会话。', this.uiLanguage)).fontSize(13).fontColor(palette(this.paletteId).muted)
    }
  }

  @Builder
  private computer(item: Computer) {
    Column({ space: 6 }) {
      Row({ space: 8 }) {
        Column({ space: 3 }) {
          Text(item.name).fontSize(17).fontWeight(600).fontColor(palette(this.paletteId).ink)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
          Text(computerRoutes(item, this.uiLanguage) + (item.active ? ' · ' + uiLabel('当前电脑', this.uiLanguage) : ''))
            .fontSize(12).fontColor(palette(this.paletteId).muted)
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        UiChip({ label: item.active ? '会话' : '连接', viewId: 'hub_connect_' + item.id, isEnabled: !this.busy,
          onTap: () => this.onOpen(item.selected.id, '') })
      }.width('100%')
      if (!this.result(item.id) || this.result(item.id)?.message) {
        Text(uiLabel(this.result(item.id)?.message ?? '正在读取会话…', this.uiLanguage)).fontSize(13).fontColor(palette(this.paletteId).muted)
          .padding({ top: 8 }).width('100%')
      }
      ForEach(this.result(item.id)?.rows ?? [], (row: DevicePreview) => {
        Row({ space: 10 }) {
          Text(row.title).fontSize(15).fontColor(palette(this.paletteId).ink).layoutWeight(1)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(uiLabel(row.status, this.uiLanguage)).fontSize(12).fontColor(row.priority < 2 ? palette(this.paletteId).accentText :
            palette(this.paletteId).muted)
        }.width('100%').constraintSize({ minHeight: 42 })
          .border({ width: { top: 1 }, color: palette(this.paletteId).line })
          .id('hub_session_' + row.profileId + '_' + row.id).enabled(!this.busy)
          .onClick(() => this.onOpen(row.profileId, row.id))
      }, (row: DevicePreview) => JSON.stringify([row.profileId, row.id, row.title, row.status]))
    }.width('100%').padding(16).borderRadius(16).alignItems(HorizontalAlign.Start)
      .backgroundColor(palette(this.paletteId).surface).border({ width: 1, color: palette(this.paletteId).line })
  }

  @Builder
  private pendingRow(row: PendingController) {
    Column({ space: 8 }) {
      Text(row.name + ' 申请配对 · ' + row.device.slice(-6).toUpperCase()).fontSize(16).fontWeight(600)
        .fontColor(palette(this.paletteId).ink)
      Text('请与对方核对设备标识。授权为' + roleName(row.role) + '。').fontSize(13)
        .fontColor(palette(this.paletteId).muted)
      Row({ space: 10 }) {
        UiChip({ label: '同意', viewId: 'hub_allow', onTap: () => this.ask({ action: 'decidePair', id: row.id,
          role: row.role, device: row.device }, '允许 ' + row.name + ' 以' + roleName(row.role) + '身份连接？') })
        UiChip({ label: '拒绝', viewId: 'hub_deny', onTap: () => this.ask({ action: 'decidePair', id: row.id,
          role: 'deny', device: row.device }, '拒绝 ' + row.name + ' 的配对申请？') })
      }
    }.width('100%').padding(14).borderRadius(14).alignItems(HorizontalAlign.Start)
      .backgroundColor(palette(this.paletteId).card)
  }

  @Builder
  private controller(row: Controller) {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Column({ space: 4 }) {
          Text(row.name + (row.id === this.access?.device ? ' · ' + uiLabel('本机', this.uiLanguage) : '')).fontSize(15).fontWeight(500)
            .fontColor(palette(this.paletteId).ink).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(uiLabel(roleName(row.role), this.uiLanguage) + ' · ' + row.id.slice(-6).toUpperCase()).fontSize(12)
            .fontColor(palette(this.paletteId).muted)
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        if (this.access?.manager && row.id !== this.access?.device) {
          UiChip({ label: this.expanded === row.id ? '收起' : '管理', viewId: 'hub_edit_' + row.id,
            isEnabled: !this.busy, onTap: () => {
              this.intent = undefined;
              this.expanded = this.expanded === row.id ? '' : row.id;
            } })
        }
      }.width('100%')
      if (this.expanded === row.id && this.access?.manager && row.id !== this.access?.device) {
        Flex({ wrap: FlexWrap.Wrap }) {
          ForEach(['manager', 'personal', 'limited'], (role: string) => {
            if (role !== row.role) {
              UiChip({ label: roleName(role), viewId: 'hub_role_' + role, onTap: () =>
                this.ask({ action: 'setRole', id: row.id, role: role }, '将 ' + row.name + ' 设为' + roleName(role) +
                  '？' + (role === 'manager' ? '对方可管理其他设备和服务。' : role === 'limited' ?
                  '对方只能访问当前电脑。' : '对方可以访问同一账户下的电脑。')) }).margin({ right: 6, bottom: 6 })
            }
          }, (role: string) => role)
          UiChip({ label: '撤销授权', viewId: 'hub_revoke', onTap: () =>
            this.ask({ action: 'revoke', id: row.id }, '撤销 ' + row.name + ' 的访问权限？该设备将无法继续使用此身份。') })
        }
      }
    }.padding(14).width('100%').alignItems(HorizontalAlign.Start)
  }

  build() {
    Column({ space: 10 }) {
      Row({ space: 10 }) {
        UiIconButton({ label: '←', viewId: 'hub_back', onTap: this.onExit })
        Column() {
          UiPageHead({ title: '我的设备', subtitle: '按电脑查看会话与访问权限', viewId: 'hub' }) {
            UiChip({ label: this.loading ? '读取中' : '刷新', viewId: 'hub_refresh', isEnabled: !this.busy && !this.loading && !this.intent,
              onTap: () => { void this.refresh(); } })
          }
        }.layoutWeight(1)
      }.width('100%')
      Scroll() {
        Column({ space: 12 }) {
          if (this.legacy) {
            UiGroupHead({ title: '整理旧版连接', viewId: 'upgrade_entries' })
            Text('保留旧地址和权限。已有设备组时，请先扫描组内电脑的个人配对码。')
              .fontSize(14).fontColor(palette(this.paletteId).muted)
            ForEach(this.shown, (pc: Computer) => {
              UiChip({ label: '扫码确认 · ' + pc.name, viewId: 'upgrade_' + pc.id,
                onTap: () => this.onUpgrade(pc.id) })
            }, (pc: Computer) => pc.id)
            if (this.unverified > 0 || this.shown.length === 0) {
              UiChip({ label: '扫码整理未确认的地址（' + this.unverified + '）', viewId: 'upgrade_unknown',
                onTap: () => this.onUpgrade('*') })
            }
          }
          Row({ space: 8 }) {
            UiChip({ label: '我的电脑', viewId: 'hub_computers', current: !this.overview,
              onTap: () => { this.overview = false; } })
            UiChip({ label: '跨电脑概览', viewId: 'hub_overview', current: this.overview,
              onTap: () => { this.overview = true; } })
          }
          if (this.shown.length === 0) {
            Text('用电脑上的个人配对码添加设备。旧地址仍可在连接设置中使用。')
              .fontSize(14).fontColor(palette(this.paletteId).muted).width('100%')
          }
          if (this.overview) {
            this.summaryRows()
          } else {
            ForEach(this.shown, (item: Computer) => {
              this.computer(item)
            }, (item: Computer) => item.id + item.name + item.selected.id + computerRoutes(item))
          }
          Flex({ wrap: FlexWrap.Wrap }) {
            UiChip({ label: '云中转', viewId: 'hub_relay', isEnabled: !this.busy && !this.intent,
              onTap: () => this.onRelay(this.overview) }).margin({ right: 8, bottom: 6 })
            if (this.access?.manager) {
              UiChip({ label: '扫码添加电脑', viewId: 'hub_add', isEnabled: !this.busy, onTap: this.onAdd })
                .margin({ right: 8, bottom: 6 })
            }
            UiChip({ label: '断开并管理连接', viewId: 'hub_setup', isEnabled: !this.busy, onTap: this.onSetup })
          }
          if (this.feedback || this.access) {
            UiGroupHead({ title: '当前电脑的授权设备', viewId: 'hub_access' })
            if (this.feedback) {
              Text(uiLabel(this.feedback, this.uiLanguage)).fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
            }
            if (this.access?.pending) {
              this.pendingRow(this.access.pending)
            }
            UiGroup({ viewId: 'hub_controllers', translucent: true }) {
              ForEach(this.access?.devices ?? [], (row: Controller) => {
                this.controller(row)
              }, (row: Controller) => JSON.stringify([row.id, row.name, row.role, this.access?.manager]))
            }
          }
        }.width('100%').alignItems(HorizontalAlign.Start).padding({ bottom: 16 })
      }.width('100%').layoutWeight(1).align(Alignment.Top).enabled(!this.intent)
      if (this.intent) {
        Column({ space: 8 }) {
          Text(this.confirmText).fontColor(palette(this.paletteId).ink).fontSize(15).width('100%')
          Row({ space: 12 }) {
            UiChip({ label: '取消', viewId: 'hub_cancel', onTap: () => { this.intent = undefined; } })
            UiChip({ label: '确认', viewId: 'hub_confirm', onTap: () => {
              if (this.intent) void this.manage(this.intent);
            } })
          }
        }.padding(14).width('100%').borderRadius(16).backgroundColor(palette(this.paletteId).surface)
      }
    }.padding(16).width('100%').constraintSize({ maxWidth: 760 }).height('100%').id('device_hub_page')
  }
}
