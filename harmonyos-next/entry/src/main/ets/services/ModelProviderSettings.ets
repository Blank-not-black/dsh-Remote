// 模型提供方设置：目录读取、表单草稿、校验与写回计划。
//
// 契约依据：docs/modules/01-contracts.md §5 的模型配置段落。
// - llm.providers / settings.describe / credentials.describe 读取提供方、设置与凭据状态；
// - settings.mutate 写入非秘密字段（API 地址、协议、模型目录）；
// - credentials.set / credentials.unset 单独写入或清除密钥，密钥永不回读；
// - llm.discoverModels 获取候选模型，用户选择后才加入目录。
// 本文件不引入运行时依赖，便于在 Node 中擦除类型后直接测试。

export interface ModelProviderEntryWire {
  provider?: string;
  displayName?: string;
  settingsNs?: string;
  settingsPath?: string[];
  declared?: boolean;
}

export interface SettingsNamespaceWire {
  ns?: string;
  revision?: number;
  value?: Object;
  user?: Object;
  base?: Object;
  applies?: string;
}

export interface SettingsDescriptionWire {
  namespaces?: SettingsNamespaceWire[];
  writable?: boolean;
  hasDocument?: boolean;
}

export interface CredentialStateWire {
  configured?: boolean;
  writable?: boolean;
}

export interface DiscoveredModelWire {
  id?: string;
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
}

export interface DiscoverReplyWire {
  models?: DiscoveredModelWire[];
}

export interface DiscoverRequest {
  settingsNs: string;
  provider?: string;
  baseURL?: string;
  api?: string;
  apiKey?: string;
}

export interface SettingsMutation {
  ns: string;
  ops: SettingsOp[];
  expectedRevision?: number;
}

export interface SettingsOp {
  op: string;
  path: string[];
  value?: Object;
}

export interface CredentialMutation {
  action: string;
  ref: string;
  value?: string;
}

export interface ProviderModelEffort {
  id: string;
  name: string;
  description: string;
}

export interface ProviderModel {
  id: string;
  name: string;
  contextWindow?: number;
  maxTokens?: number;
  efforts: ProviderModelEffort[];
  defaultEffort: string;
  // 主机的原始模型对象，用于写回时保留本页未编辑的字段（例如 inputModalities）。
  raw: Object;
}

export interface ModelProviderRow {
  provider: string;
  displayName: string;
  settingsNs: string;
  settingsPath: string[];
  revision?: number;
  writable: boolean;
  applies: string;
  declared?: boolean;
  available: boolean;
  configured: boolean;
  keyRef: string;
  keyConfigured: boolean;
  keyWritable: boolean;
  userProfile: Record<string, Object>;
  effectiveProfile: Record<string, Object>;
  editBaseURL: string;
  editApi: string;
  editModels: ProviderModel[];
}

export interface ModelProviderCatalog {
  writable: boolean;
  hasDocument: boolean;
  rows: ModelProviderRow[];
}

export interface ModelProviderDraft {
  baseURL: string;
  api: string;
  models: ProviderModel[];
  keyDraft: string;
  clearKey: boolean;
}

export interface ModelProviderSavePlan {
  error: string;
  ops: SettingsOp[];
  credential: CredentialMutation;
}

// 与 Web/Android 模型设置一致的字段值约束。
export const MODEL_REASONING_LIMIT = 12;
export const MODEL_REASONING_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const MODEL_ID_MAX = 200;
const MODEL_NAME_MAX = 200;
const CONTROL_RE = /[\x00-\x1f\x7f]/;

function asRecord(value?: Object): Record<string, Object> | undefined {
  if (value === undefined || value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as Record<string, Object>;
}

function textField(node: Record<string, Object> | undefined, key: string): string {
  if (!node) return '';
  const value = node[key];
  return typeof value === 'string' ? value : '';
}

function numberField(node: Record<string, Object> | undefined, key: string): number | undefined {
  if (!node) return undefined;
  const value = node[key];
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function pathStrings(value?: string[]): string[] {
  if (!Array.isArray(value)) return [];
  const parts: string[] = [];
  for (const part of value) {
    if (typeof part === 'string' && part.length > 0 && part.length <= 200) parts.push(part);
  }
  return parts;
}

export function valueAt(value: Object | undefined, path: string[]): Object | undefined {
  let current: Object | undefined = value;
  for (const part of path) {
    const node = asRecord(current);
    if (!node) return undefined;
    current = node[part];
  }
  return current;
}

function profileAt(value: Object | undefined, path: string[]): Record<string, Object> {
  const found = valueAt(value, path);
  const node = asRecord(found);
  if (node) return node;
  const empty: Record<string, Object> = {};
  return empty;
}

function namespaceMap(described?: SettingsDescriptionWire): Map<string, SettingsNamespaceWire> {
  const map = new Map<string, SettingsNamespaceWire>();
  if (!described || !Array.isArray(described.namespaces)) return map;
  for (const view of described.namespaces) {
    if (!view || typeof view.ns !== 'string' || !view.ns) continue;
    if (!map.has(view.ns)) map.set(view.ns, view);
  }
  return map;
}

function providerKeyRef(provider: string, ns: string, user: Record<string, Object>,
  effective: Record<string, Object>): string {
  const named = textField(user, 'apiKeyEnv') || textField(effective, 'apiKeyEnv');
  if (named) return named;
  if (ns === 'llm-deepseek') return 'DEEPSEEK_API_KEY';
  if (ns === 'llm-pi-ai') return provider.toUpperCase().replace(/[^A-Z0-9]+/g, '_') + '_API_KEY';
  return '';
}

function readEfforts(model: Record<string, Object>): ProviderModelEffort[] {
  const reasoning = asRecord(model['reasoning']);
  const modern = reasoning ? reasoning['efforts'] : undefined;
  let options: Object[] | undefined = undefined;
  if (Array.isArray(modern)) {
    const list = modern as Object[];
    if (list.length) options = list;
  }
  if (options === undefined) {
    const legacy = model['reasoningEfforts'];
    if (Array.isArray(legacy)) options = legacy as Object[];
  }
  if (options === undefined) return [];
  const rows: ProviderModelEffort[] = [];
  for (const item of options) {
    if (typeof item === 'string') {
      rows.push({ id: item.trim(), name: '', description: '' });
      continue;
    }
    const node = asRecord(item);
    if (!node) continue;
    rows.push({
      id: textField(node, 'id').trim(),
      name: textField(node, 'name').trim(),
      description: textField(node, 'description').trim()
    });
  }
  return rows;
}

function readModel(item: Object): ProviderModel | undefined {
  const node = asRecord(item);
  if (!node) return undefined;
  const contextWindow = numberField(node, 'contextWindow');
  const maxTokens = numberField(node, 'maxTokens');
  const model: ProviderModel = {
    id: textField(node, 'id').trim(),
    name: textField(node, 'name').trim(),
    efforts: readEfforts(node),
    defaultEffort: textField(asRecord(node['reasoning']), 'defaultEffort'),
    raw: item
  };
  if (contextWindow !== undefined && contextWindow > 0) model.contextWindow = contextWindow;
  if (maxTokens !== undefined && maxTokens > 0) model.maxTokens = maxTokens;
  return model;
}

export function readProviderModels(value?: Object): ProviderModel[] {
  if (!Array.isArray(value)) return [];
  const models: ProviderModel[] = [];
  for (const item of value as Object[]) {
    const model = readModel(item);
    if (model) models.push(model);
  }
  return models;
}

function cloneEffort(row: ProviderModelEffort): ProviderModelEffort {
  return { id: row.id, name: row.name, description: row.description };
}

function cloneModel(model: ProviderModel): ProviderModel {
  const copy: ProviderModel = { id: model.id, name: model.name, efforts: model.efforts.map(cloneEffort),
    defaultEffort: model.defaultEffort, raw: model.raw };
  if (model.contextWindow !== undefined) copy.contextWindow = model.contextWindow;
  if (model.maxTokens !== undefined) copy.maxTokens = model.maxTokens;
  return copy;
}

export function cloneProviderModels(models: ProviderModel[]): ProviderModel[] {
  return models.map(cloneModel);
}

export function readProviderCatalog(entries?: ModelProviderEntryWire[], described?: SettingsDescriptionWire,
  credentials?: Record<string, CredentialStateWire>): ModelProviderCatalog {
  const namespaces = namespaceMap(described);
  const rows: ModelProviderRow[] = [];
  const seen = new Set<string>();
  const writable = described !== undefined && described.writable === true;
  if (Array.isArray(entries)) {
    for (const entry of entries) {
      if (!entry || typeof entry.provider !== 'string' || !entry.provider || entry.provider.length > 200) continue;
      if (typeof entry.settingsNs !== 'string' || !entry.settingsNs || entry.settingsNs.length > 200) continue;
      const provider = entry.provider;
      if (seen.has(provider)) continue;
      seen.add(provider);
      const settingsNs = entry.settingsNs;
      const settingsPath = pathStrings(entry.settingsPath);
      const namespace = namespaces.get(settingsNs);
      const effective = profileAt(namespace ? namespace.value : undefined, settingsPath);
      const user = profileAt(namespace ? namespace.user : undefined, settingsPath);
      const present = namespace !== undefined &&
        (settingsPath.length === 0 || valueAt(namespace.value, settingsPath) !== undefined);
      const keyRef = namespace ? providerKeyRef(provider, settingsNs, user, effective) : '';
      const credential = keyRef && credentials ? credentials[keyRef] : undefined;
      const rawBase = user['baseURL'];
      const rawApi = user['api'];
      const baseURL = rawBase !== undefined ? (typeof rawBase === 'string' ? rawBase : '') : textField(effective, 'baseURL');
      const api = rawApi !== undefined ? (typeof rawApi === 'string' ? rawApi : '') : textField(effective, 'api');
      const modelsValue = user['models'] !== undefined ? user['models'] : effective['models'];
      const revision = namespace && typeof namespace.revision === 'number' && Number.isSafeInteger(namespace.revision) ?
        namespace.revision : undefined;
      const applies = namespace && typeof namespace.applies === 'string' ? namespace.applies : '';
      const row: ModelProviderRow = {
        provider: provider,
        displayName: typeof entry.displayName === 'string' && entry.displayName.trim() ?
          entry.displayName.trim() : provider,
        settingsNs: settingsNs,
        settingsPath: settingsPath,
        writable: writable,
        applies: applies,
        available: namespace !== undefined,
        configured: present,
        keyRef: keyRef,
        keyConfigured: credential !== undefined && credential.configured === true,
        keyWritable: credential === undefined || credential.writable !== false,
        userProfile: user,
        effectiveProfile: effective,
        editBaseURL: baseURL,
        editApi: api,
        editModels: readProviderModels(modelsValue)
      };
      if (revision !== undefined) row.revision = revision;
      if (typeof entry.declared === 'boolean') row.declared = entry.declared;
      rows.push(row);
    }
  }
  return { writable: writable, hasDocument: described !== undefined && described.hasDocument === true, rows: rows };
}

export function modelProviderDraft(row: ModelProviderRow): ModelProviderDraft {
  return { baseURL: row.editBaseURL, api: row.editApi, models: cloneProviderModels(row.editModels),
    keyDraft: '', clearKey: false };
}

// credentials.describe 只需提供本页会用到的引用；与 readProviderCatalog 使用同一套推导。
export function providerCredentialRefs(entries?: ModelProviderEntryWire[], described?: SettingsDescriptionWire): string[] {
  const namespaces = namespaceMap(described);
  const refs: string[] = [];
  const seen = new Set<string>();
  if (!Array.isArray(entries)) return refs;
  for (const entry of entries) {
    if (!entry || typeof entry.provider !== 'string' || !entry.provider ||
      typeof entry.settingsNs !== 'string' || !entry.settingsNs) continue;
    const namespace = namespaces.get(entry.settingsNs);
    if (!namespace) continue;
    const path = pathStrings(entry.settingsPath);
    const effective = profileAt(namespace.value, path);
    const user = profileAt(namespace.user, path);
    const ref = providerKeyRef(entry.provider, entry.settingsNs, user, effective);
    if (ref && !seen.has(ref)) {
      seen.add(ref);
      refs.push(ref);
    }
  }
  return refs;
}

export function isHttpUrl(value: string): boolean {
  if (!/^https?:\/\/[^\s]+$/i.test(value)) return false;
  const rest = value.replace(/^https?:\/\//i, '');
  return rest.length > 0 && rest.indexOf('/') !== 0;
}

function validModelId(id: string): boolean {
  return id.length > 0 && id.length <= MODEL_ID_MAX && !CONTROL_RE.test(id);
}

function validModelName(name: string): boolean {
  return name.length <= MODEL_NAME_MAX && !CONTROL_RE.test(name);
}

export function providerDraftError(row: ModelProviderRow, draft: ModelProviderDraft): string {
  if (!row.writable) return '当前主机的模型配置为只读。';
  const baseURL = draft.baseURL.trim();
  if (baseURL && !isHttpUrl(baseURL)) return 'API 地址需要以 http:// 或 https:// 开头，并包含主机名。';
  const ids = new Set<string>();
  for (const model of draft.models) {
    const id = model.id.trim();
    if (!id) return '模型 ID 不能为空。';
    if (!validModelId(id)) return '模型 ID 过长或包含不可用字符。';
    if (ids.has(id)) return '模型 ID 不能重复。';
    ids.add(id);
    if (!validModelName(model.name)) return '模型名称过长或包含不可用字符。';
    if (model.efforts.length > MODEL_REASONING_LIMIT) {
      return '每个模型最多配置 ' + MODEL_REASONING_LIMIT + ' 个思考档位。';
    }
    const efforts = new Set<string>();
    for (const effort of model.efforts) {
      const effortId = effort.id.trim();
      if (!effortId) return '思考档位值不能为空。';
      if (!MODEL_REASONING_ID_RE.test(effortId)) {
        return '思考档位值仅支持字母、数字、点、下划线、冒号和连字符。';
      }
      if (efforts.has(effortId)) return '同一模型的思考档位值不能重复。';
      efforts.add(effortId);
    }
    if (model.defaultEffort && !efforts.has(model.defaultEffort)) {
      return '默认思考档位必须是已配置的档位。';
    }
  }
  if (draft.keyDraft.trim() && !row.keyRef) return '此提供方没有可写入的凭据引用。';
  return '';
}

function settingsOp(op: string, path: string[], value?: Object): SettingsOp {
  const row: SettingsOp = { op: op, path: path };
  if (value !== undefined) row.value = value;
  return row;
}

function effortValue(effort: ProviderModelEffort): Object {
  const node: Record<string, Object> = {};
  node['id'] = effort.id.trim();
  if (effort.name.trim()) node['name'] = effort.name.trim();
  if (effort.description.trim()) node['description'] = effort.description.trim();
  return node;
}

function wireModel(model: ProviderModel): Object {
  const source = asRecord(model.raw);
  const node: Record<string, Object> = {};
  if (source) {
    for (const key of Object.keys(source)) {
      if (key === 'id' || key === 'name' || key === 'reasoning' || key === 'reasoningEfforts') continue;
      node[key] = source[key];
    }
  }
  node['id'] = model.id.trim();
  if (model.name.trim()) node['name'] = model.name.trim();
  const existing = source ? asRecord(source['reasoning']) : undefined;
  const efforts: Object[] = [];
  for (const effort of model.efforts) {
    if (effort.id.trim()) efforts.push(effortValue(effort));
  }
  if (efforts.length) {
    const reasoning: Record<string, Object> = {};
    if (existing) {
      for (const key of Object.keys(existing)) {
        if (key === 'efforts' || key === 'defaultEffort') continue;
        reasoning[key] = existing[key];
      }
    }
    reasoning['efforts'] = efforts;
    const defaultEffort = model.defaultEffort.trim();
    if (defaultEffort && model.efforts.some(effort => effort.id.trim() === defaultEffort)) {
      reasoning['defaultEffort'] = defaultEffort;
    }
    node['reasoning'] = reasoning;
  } else if (existing) {
    const reasoning: Record<string, Object> = {};
    for (const key of Object.keys(existing)) {
      if (key === 'efforts' || key === 'defaultEffort') continue;
      reasoning[key] = existing[key];
    }
    if (Object.keys(reasoning).length) node['reasoning'] = reasoning;
  }
  return node;
}

export function providerSettingsOps(row: ModelProviderRow, draft: ModelProviderDraft): SettingsOp[] {
  const ops: SettingsOp[] = [];
  const basePath = row.settingsPath.concat(['baseURL']);
  const apiPath = row.settingsPath.concat(['api']);
  const modelsPath = row.settingsPath.concat(['models']);
  const baseURL = draft.baseURL.trim();
  const api = draft.api.trim();
  // 表单元值可能来自提供方默认（生效值）。只有用户改动过才提交；清空继承值不会凭空 unset。
  if (baseURL !== row.editBaseURL.trim()) {
    if (baseURL) ops.push(settingsOp('set', basePath, baseURL));
    else if (row.userProfile['baseURL'] !== undefined) ops.push(settingsOp('unset', basePath));
  }
  if (api !== row.editApi.trim()) {
    if (api) ops.push(settingsOp('set', apiPath, api));
    else if (row.userProfile['api'] !== undefined) ops.push(settingsOp('unset', apiPath));
  }
  const models = cloneProviderModels(draft.models);
  const unchangedModels = JSON.stringify(models.map(wireModel)) === JSON.stringify(row.editModels.map(wireModel));
  if (!unchangedModels) ops.push(settingsOp('set', modelsPath, models.map(wireModel)));
  if (row.settingsNs === 'llm-pi-ai' && draft.keyDraft.trim() && row.keyRef &&
    row.userProfile['apiKeyEnv'] === undefined) {
    ops.push(settingsOp('set', row.settingsPath.concat(['apiKeyEnv']), row.keyRef));
  }
  return ops;
}

export function providerCredentialChange(row: ModelProviderRow, draft: ModelProviderDraft): CredentialMutation {
  const value = draft.keyDraft.trim();
  if (value) return row.keyRef ? { action: 'set', ref: row.keyRef, value: value } : { action: 'none', ref: '' };
  if (draft.clearKey && row.keyConfigured && row.keyRef) return { action: 'unset', ref: row.keyRef };
  return { action: 'none', ref: '' };
}

export function planProviderSave(row: ModelProviderRow, draft: ModelProviderDraft): ModelProviderSavePlan {
  const error = providerDraftError(row, draft);
  if (error) return { error: error, ops: [], credential: { action: 'none', ref: '' } };
  return { error: '', ops: providerSettingsOps(row, draft),
    credential: providerCredentialChange(row, draft) };
}

// 写入成功后更新本页的行快照：主机已接受这些字段，重试时不再重复提交。
export function withSavedDraft(row: ModelProviderRow, draft: ModelProviderDraft, revision?: number): ModelProviderRow {
  const profile: Record<string, Object> = {};
  for (const key of Object.keys(row.userProfile)) {
    if (key === 'baseURL' || key === 'api' || key === 'models' || key === 'apiKeyEnv') continue;
    profile[key] = row.userProfile[key];
  }
  const baseURL = draft.baseURL.trim();
  const api = draft.api.trim();
  if (baseURL) profile['baseURL'] = baseURL;
  if (api) profile['api'] = api;
  if (row.settingsNs === 'llm-pi-ai' && draft.keyDraft.trim() && row.keyRef) {
    profile['apiKeyEnv'] = row.keyRef;
  }
  const models = draft.models.map(wireModel);
  if (models.length || row.userProfile['models'] !== undefined) profile['models'] = models;
  const next: ModelProviderRow = {
    provider: row.provider,
    displayName: row.displayName,
    settingsNs: row.settingsNs,
    settingsPath: row.settingsPath,
    writable: row.writable,
    applies: row.applies,
    available: row.available,
    configured: true,
    keyRef: row.keyRef,
    keyConfigured: row.keyConfigured,
    keyWritable: row.keyWritable,
    userProfile: profile,
    effectiveProfile: row.effectiveProfile,
    editBaseURL: baseURL,
    editApi: api,
    editModels: cloneProviderModels(draft.models)
  };
  if (revision !== undefined) next.revision = revision;
  else if (row.revision !== undefined) next.revision = row.revision;
  if (row.declared !== undefined) next.declared = row.declared;
  return next;
}

export function readDiscoveredModels(reply?: DiscoverReplyWire): DiscoveredModelWire[] {
  const rows: DiscoveredModelWire[] = [];
  if (!reply || !Array.isArray(reply.models)) return rows;
  const seen = new Set<string>();
  for (const item of reply.models) {
    if (!item || typeof item.id !== 'string') continue;
    const id = item.id.trim();
    if (!validModelId(id) || seen.has(id)) continue;
    seen.add(id);
    const row: DiscoveredModelWire = { id: id };
    if (typeof item.name === 'string' && item.name.trim() && item.name.trim().length <= MODEL_NAME_MAX) {
      row.name = item.name.trim();
    }
    if (typeof item.contextWindow === 'number' && Number.isSafeInteger(item.contextWindow) && item.contextWindow > 0) {
      row.contextWindow = item.contextWindow;
    }
    if (typeof item.maxTokens === 'number' && Number.isSafeInteger(item.maxTokens) && item.maxTokens > 0) {
      row.maxTokens = item.maxTokens;
    }
    rows.push(row);
  }
  return rows;
}

export function discoverRequest(row: ModelProviderRow, draft: ModelProviderDraft): DiscoverRequest {
  const request: DiscoverRequest = { settingsNs: row.settingsNs, provider: row.provider };
  const baseURL = draft.baseURL.trim();
  const api = draft.api.trim();
  const apiKey = draft.keyDraft.trim();
  if (baseURL) request.baseURL = baseURL;
  if (api) request.api = api;
  if (apiKey) request.apiKey = apiKey;
  return request;
}

export function mergeDiscoveredModels(models: ProviderModel[], selected: string[], discovered: DiscoveredModelWire[]): ProviderModel[] {
  const next = cloneProviderModels(models);
  const known = new Set<string>();
  for (const model of next) known.add(model.id.trim());
  const wanted = new Set(selected);
  for (const candidate of discovered) {
    const id = typeof candidate.id === 'string' ? candidate.id.trim() : '';
    if (!id || !wanted.has(id) || known.has(id)) continue;
    const raw: Record<string, Object> = {};
    raw['id'] = id;
    if (candidate.name) raw['name'] = candidate.name;
    if (candidate.contextWindow !== undefined) raw['contextWindow'] = candidate.contextWindow;
    if (candidate.maxTokens !== undefined) raw['maxTokens'] = candidate.maxTokens;
    const model: ProviderModel = {
      id: id,
      name: candidate.name ?? '',
      efforts: [],
      defaultEffort: '',
      raw: raw
    };
    if (candidate.contextWindow !== undefined) model.contextWindow = candidate.contextWindow;
    if (candidate.maxTokens !== undefined) model.maxTokens = candidate.maxTokens;
    next.push(model);
    known.add(id);
  }
  return next;
}

export function namespaceRevision(view?: SettingsNamespaceWire): number | undefined {
  if (!view || typeof view.revision !== 'number' || !Number.isSafeInteger(view.revision)) return undefined;
  return view.revision;
}
