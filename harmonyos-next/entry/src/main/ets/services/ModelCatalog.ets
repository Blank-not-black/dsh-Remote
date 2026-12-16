export interface ModelSelection {
  provider: string;
  model: string;
  reasoningEffort?: string;
}

export interface ReasoningEffort {
  id: string;
  name?: string;
  description?: string;
}

interface ModelReasoning {
  efforts?: (string | ReasoningEffort)[];
  defaultEffort?: string;
}

interface WireModel {
  id: string;
  name?: string;
  reasoning?: ModelReasoning;
  reasoningEfforts?: (string | ReasoningEffort)[];
}

interface WireGroup {
  id: string;
  name?: string;
  models?: WireModel[];
}

export interface WireModelCatalog {
  current?: ModelSelection;
  groups?: WireGroup[];
  failures?: Object[];
}

export interface ModelChoice {
  id: string;
  name: string;
  efforts: ReasoningEffort[];
  defaultEffort?: string;
}

export interface ModelGroup {
  id: string;
  name: string;
  models: ModelChoice[];
}

export interface ModelCatalog {
  current?: ModelSelection;
  groups: ModelGroup[];
  failedProviders?: number;
}

function isId(value?: string): boolean {
  return typeof value === 'string' && !!value.trim() && value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value);
}

export function readModelSelection(selection?: ModelSelection): ModelSelection | undefined {
  if (!selection || !isId(selection.provider) || !isId(selection.model)) return undefined;
  return {
    provider: selection.provider, model: selection.model,
    reasoningEffort: isId(selection.reasoningEffort) ? selection.reasoningEffort : undefined
  };
}

function effortName(id: string): string {
  switch (id) {
    case 'off': return '关闭';
    case 'low': return '低';
    case 'medium': return '中';
    case 'high': return '高';
    case 'max': return '最高';
    default: return id;
  }
}

function modelChoice(model: WireModel): ModelChoice {
  const modern = model.reasoning?.efforts;
  const legacy = model.reasoningEfforts;
  const options = Array.isArray(modern) && modern.length ? modern :
    Array.isArray(legacy) ? legacy : [];
  const efforts = new Map<string, ReasoningEffort>();
  for (const item of options) {
    const id = typeof item === 'string' ? item : item?.id;
    if (!id || !isId(id) || efforts.has(id)) continue;
    efforts.set(id, {
      id: id, name: typeof item !== 'string' && typeof item.name === 'string' ? item.name : effortName(id),
      description: typeof item !== 'string' && typeof item.description === 'string' ? item.description : undefined
    });
  }
  const defaultId = model.reasoning?.defaultEffort;
  return { id: model.id, name: typeof model.name === 'string' && model.name ? model.name : model.id,
    efforts: Array.from(efforts.values()), defaultEffort: defaultId && efforts.has(defaultId) ? defaultId : undefined };
}

export function readModelCatalog(value?: WireModelCatalog): ModelCatalog {
  const groups = new Map<string, ModelGroup>();
  const wireGroups = value?.groups;
  if (Array.isArray(wireGroups)) {
    for (const group of wireGroups) {
      if (!group || !isId(group.id) || groups.has(group.id) || !Array.isArray(group.models)) continue;
      const models = new Map<string, ModelChoice>();
      for (const model of group.models) {
        if (model && isId(model.id) && !models.has(model.id)) models.set(model.id, modelChoice(model));
      }
      if (models.size) groups.set(group.id, {
        id: group.id, name: typeof group.name === 'string' && group.name ? group.name : group.id,
        models: Array.from(models.values())
      });
    }
  }
  const failures = value?.failures;
  // Only the count is useful here. Provider messages may include private configuration.
  return { current: readModelSelection(value?.current), groups: Array.from(groups.values()),
    failedProviders: Array.isArray(failures) ? failures.length : 0 };
}

export function findModel(catalog: ModelCatalog, provider: string, id: string): ModelChoice | undefined {
  return catalog.groups.find(group => group.id === provider)?.models.find(model => model.id === id);
}

export function matchesModel(current: ModelSelection | undefined, requested: ModelSelection, defaultEffort?: string): boolean {
  return !!current && current.provider === requested.provider && current.model === requested.model &&
    (!requested.reasoningEffort || (current.reasoningEffort ?? defaultEffort) === requested.reasoningEffort);
}
