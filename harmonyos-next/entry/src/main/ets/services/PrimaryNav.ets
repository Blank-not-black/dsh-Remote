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
  'notifications' | 'appearance' | 'about' | 'operations';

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

// 操作回执入口同样单列（追加进 MORE_GROUPS 会改变分组断言），
// 在更多页「主机」组末尾按同一套 UiRow / 分发约定渲染。
export const OPERATION_RECEIPTS_ENTRY: MoreEntryDef = {
  key: 'operations', controlId: 'open_operation_receipts', label: '操作回执',
  description: '发送消息与新建会话的结果，结果不明时手动查询原操作编号', needsHost: true, allowBusy: true,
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
  if (key === OPERATION_RECEIPTS_ENTRY.key) return OPERATION_RECEIPTS_ENTRY;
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
  ids.push(OPERATION_RECEIPTS_ENTRY.controlId);
  return ids;
}

export function primaryEntryLabel(key: PrimaryEntry): string {
  for (const entry of PRIMARY_ENTRIES) {
    if (entry.key === key) return entry.label;
  }
  return '';
}

// 会话页左侧抽屉侧栏：对齐 Android/Web 的 group-drawer —— 左边是窄图标栏（icon rail），
// 右边是按图标切换的内容面板。主页面只留新建、待处理、刷新、主机与排序。
//
// 图标栏顺序照抄 Web/*/public/index.html 的 .group-drawer-rail：
//   关闭(×)、新建(+)、搜索、最近(时钟)、文件(文件夹)、操作(清单)、插件、分组、设置(滑杆)，
//   底部固定版本(ⓘ)。Web 的「编辑（勾选左栏功能）」面板本轮未实现，因此这里没有 edit 图标，
//   避免出现点了没反应的死入口（见 docs/harmonyos-skins.md §6）。
//
// symbol 必须是本机 SDK sys.symbol 里真实存在的名称（dev 机的
// D:\DevEco Studio\sdk\default\openharmony\ets\build-tools\ets-loader\sysResource.js 的 symbol 段）。
// 注意 $r('sys.symbol.' + symbol) 是运行时解析、构建期不校验资源名，名字写错只会在真机上缺图标，
// 所以 tests/harmonyos-nav3.test.js 会直接读 SDK 符号表逐个核对。
export type SidebarRailKey = 'close' | 'new' | 'search' | 'recent' | 'files' | 'operations' |
  'plugins' | 'groups' | 'settings' | 'version';

export interface SidebarRailDef {
  key: SidebarRailKey;
  controlId: string;
  label: string;
  symbol: string;
}

export const SIDEBAR_RAIL: SidebarRailDef[] = [
  { key: 'close', controlId: 'side_rail_close', label: '关闭侧栏', symbol: 'xmark' },
  { key: 'new', controlId: 'side_rail_new', label: '新建会话', symbol: 'plus' },
  { key: 'search', controlId: 'side_rail_search', label: '搜索会话', symbol: 'magnifyingglass' },
  { key: 'recent', controlId: 'side_rail_recent', label: '最近会话', symbol: 'clock' },
  { key: 'files', controlId: 'side_rail_files', label: '主机文件', symbol: 'folder' },
  { key: 'operations', controlId: 'side_rail_operations', label: '待处理与回执', symbol: 'doc_text' },
  { key: 'plugins', controlId: 'side_rail_plugins', label: '插件', symbol: 'square_grid_2x2' },
  { key: 'groups', controlId: 'side_rail_groups', label: '主机与分组', symbol: 'square_stack_3d' },
  { key: 'settings', controlId: 'side_rail_settings', label: '设置', symbol: 'slider_horizontal_2' },
  { key: 'version', controlId: 'side_rail_version', label: '版本与关于', symbol: 'info_circle' },
];

export function sidebarRailControlIds(): string[] {
  return SIDEBAR_RAIL.map((rail: SidebarRailDef): string => rail.controlId);
}

export function sidebarRailByKey(key: SidebarRailKey): SidebarRailDef | undefined {
  return SIDEBAR_RAIL.find((rail: SidebarRailDef): boolean => rail.key === key);
}

// 「设置」面板的内容：把原先堆在会话首页的两排按钮按 Android/Web 版的组织方式收进
// 「会话 / 数据 / 设置」三组。
// 与原会话首页按钮同名同 id 的条目沿用旧 controlId，既有 uitest 断言仍可命中；
// 其余条目改用 side_ 前缀，避免和更多页（MORE_GROUPS / APPEARANCE_ENTRY）在同一棵树里撞 id。
export type SidebarEntryKey = 'session_search' | 'pending' | 'archived' | 'host_files' |
  'insights' | 'model_providers' | 'schedule' |
  'connection' | 'send_preferences' | 'clear_cache' | 'appearance' | 'notifications' | 'about';

export interface SidebarEntryDef {
  key: SidebarEntryKey;
  controlId: string;
  label: string;
  hint: string;
}

export interface SidebarGroupDef {
  key: string;
  label: string;
  entries: SidebarEntryDef[];
}

// 设置面板（图标栏「设置」）渲染这三组；侧栏的其他面板各自读取会话/待处理/主机数据，
// 不复用这份列表，避免把面板内的行误当成全局入口。
export const SIDEBAR_GROUPS: SidebarGroupDef[] = [
  {
    key: 'session',
    label: '会话',
    entries: [
      { key: 'session_search', controlId: 'open_session_search', label: '搜索会话',
        hint: '按标题、正文与工作区查找' },
      { key: 'pending', controlId: 'open_pending', label: '待处理请求',
        hint: '审批、提问与计划确认' },
      { key: 'archived', controlId: 'toggle_archived', label: '已归档会话',
        hint: '在会话与已归档之间切换' },
      { key: 'host_files', controlId: 'open_host_files', label: '主机文件',
        hint: '浏览、上传与下载主机文件' },
    ],
  },
  {
    key: 'data',
    label: '数据',
    entries: [
      { key: 'insights', controlId: 'open_insights', label: '会话洞察',
        hint: '上下文占用、Token 与费用估算' },
      { key: 'model_providers', controlId: 'open_model_providers', label: '模型与提供方',
        hint: '查看模型清单与提供方配置' },
      { key: 'schedule', controlId: 'side_schedule', label: '主机自动化',
        hint: '定时投递、触发时间与执行记录' },
    ],
  },
  {
    key: 'settings',
    label: '设置',
    entries: [
      { key: 'connection', controlId: 'open_connection_status', label: '连接与健康',
        hint: '双通道状态、设备凭据与健康检查' },
      { key: 'send_preferences', controlId: 'open_send_preferences', label: '发送设置',
        hint: '会话繁忙时长按发送的处理方式' },
      { key: 'clear_cache', controlId: 'clear_history_cache', label: '清理历史缓存',
        hint: '删除本机缓存的会话历史' },
      { key: 'appearance', controlId: 'side_appearance', label: '外观与皮肤',
        hint: '14 套皮肤、半透明磨砂与切换动效' },
      { key: 'notifications', controlId: 'side_notifications', label: '通知与后台',
        hint: '通知授权、离线审批推送与峰谷提醒' },
      { key: 'about', controlId: 'side_about', label: '关于',
        hint: '本机版本、系统 API 与发布清单' },
    ],
  },
];

export function sidebarControlIds(): string[] {
  const ids: string[] = [];
  for (const group of SIDEBAR_GROUPS) {
    for (const entry of group.entries) ids.push(entry.controlId);
  }
  return ids;
}
