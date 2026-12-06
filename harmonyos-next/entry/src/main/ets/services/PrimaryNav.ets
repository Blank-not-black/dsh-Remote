// 0.8 三入口导航：会话、文件、更多。
// 这里只放纯数据与判据，方便在 Node 中擦除类型后直接验证；@Builder 渲染留在 pages/Index.ets。

export type PrimaryEntry = 'sessions' | 'files' | 'more';

export interface PrimaryEntryDef {
  key: PrimaryEntry;
  label: string;
  accessibility: string;
}

// 手机底部 Tab 与宽屏左侧入口栏共用这一份顺序，新增入口必须同步这里。
export const PRIMARY_ENTRIES: PrimaryEntryDef[] = [
  { key: 'sessions', label: '会话', accessibility: '会话列表与会话' },
  { key: 'files', label: '文件', accessibility: '主机文件与交付文件' },
  { key: 'more', label: '更多', accessibility: '健康、用量、插件、社区与设置' },
];

export type MoreEntryKey = 'connection' | 'usage' | 'workspace' | 'schedule' | 'plugins' | 'community' |
  'notifications' | 'appearance' | 'about';

export interface MoreEntryDef {
  key: MoreEntryKey;
  // 沿用收敛前会话首页已有的控件 id，界面上换了位置，自动化入口不变。
  controlId: string;
  label: string;
  description: string;
  // 需要当前主机（网关已连接且已选中主机）才可打开。
  needsHost: boolean;
  // 发送中仍可打开（只读或设置类）。
  allowBusy: boolean;
}

export interface MoreGroupDef {
  key: string;
  label: string;
  entries: MoreEntryDef[];
}

// 更多页聚合原先分散在会话首页的主页（健康/用量）、插件、社区与设置入口。
export const MORE_GROUPS: MoreGroupDef[] = [
  {
    key: 'host',
    label: '主机',
    entries: [
      { key: 'connection', controlId: 'more_open_connection_status', label: '连接与健康',
        description: '双通道状态、设备凭据和主机健康检查', needsHost: false, allowBusy: true },
      { key: 'usage', controlId: 'open_usage', label: '用量统计',
        description: '最近 7、30、90 天的 Token 与费用估算', needsHost: false, allowBusy: false },
      { key: 'workspace', controlId: 'open_workspace_manager', label: '工作区',
        description: '登记、改名、移除登记与会话排序', needsHost: false, allowBusy: false },
      { key: 'schedule', controlId: 'open_host_schedule', label: '自动化',
        description: '定时投递、触发时间与执行记录', needsHost: false, allowBusy: false },
    ],
  },
  {
    key: 'extend',
    label: '扩展',
    entries: [
      { key: 'plugins', controlId: 'open_plugins', label: '插件中心',
        description: '主机插件清单、市场、预检与启停', needsHost: true, allowBusy: false },
      { key: 'community', controlId: 'open_community', label: '社区与公告',
        description: '公告、投票、问卷与反馈', needsHost: false, allowBusy: false },
    ],
  },
  {
    key: 'settings',
    label: '设置',
    entries: [
      { key: 'notifications', controlId: 'open_notification_settings', label: '通知与后台',
        description: '通知授权、离线审批推送与峰谷提醒', needsHost: false, allowBusy: true },
      { key: 'about', controlId: 'open_app_about', label: '关于',
        description: '本机版本、系统 API 与发布清单', needsHost: false, allowBusy: true },
    ],
  },
];

// 外观与皮肤入口独立于既有三组：追加到 MORE_GROUPS 会改变既有分组断言与排序，
// 这里单列一条并复用同一套 MoreEntryDef / 分发约定。
export const APPEARANCE_ENTRY: MoreEntryDef = {
  key: 'appearance', controlId: 'open_appearance', label: '外观与皮肤',
  description: '14 套皮肤、半透明磨砂与切换动效，点选立即生效', needsHost: false, allowBusy: true,
};

export interface MoreEntryContext {
  connected: boolean;
  hostReady: boolean;
  sending: boolean;
}

export function moreEntryEnabled(entry: MoreEntryDef, context: MoreEntryContext): boolean {
  if (!context.connected) return false;
  if (context.sending && !entry.allowBusy) return false;
  if (entry.needsHost && !context.hostReady) return false;
  return true;
}

export function moreEntryByKey(key: MoreEntryKey): MoreEntryDef | undefined {
  if (key === APPEARANCE_ENTRY.key) return APPEARANCE_ENTRY;
  for (const group of MORE_GROUPS) {
    for (const entry of group.entries) {
      if (entry.key === key) return entry;
    }
  }
  return undefined;
}

export function moreControlIds(): string[] {
  const ids: string[] = [];
  for (const group of MORE_GROUPS) {
    for (const entry of group.entries) ids.push(entry.controlId);
  }
  ids.push(APPEARANCE_ENTRY.controlId);
  return ids;
}

export function primaryEntryLabel(key: PrimaryEntry): string {
  for (const entry of PRIMARY_ENTRIES) {
    if (entry.key === key) return entry.label;
  }
  return '';
}
