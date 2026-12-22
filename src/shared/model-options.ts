// ACP categories are optional. Prefer an explicit category to an inferred ID.
// Keep wire IDs intact: e.g. "thought_level" may have configId "effort".
import type {
  SessionConfigOption,
  SessionConfigSelectOption,
  SessionConfigSelectGroup,
} from '@agentclientprotocol/sdk'
import type { Config } from './events.js'
export type Selection = {
  provider: string
  model: string
  reasoningEffort?: string
}
type Model = {
  id: string
  name: string
  description?: string
  reasoning?: { defaultEffort: string; efforts: { id: string; name: string }[] }
}
export type Group = { id: string; name: string; models: Model[] }
export type Catalog = {
  groups: Group[]
  current?: Selection
  pending?: Selection | null
  failures?: unknown[]
  routable?: boolean
  status?: string
  error?: unknown
}
const key = (id: string) => id.replace(/[\s_-]/g, '').toLowerCase()
const effortIds = new Set([
  'thoughtlevel',
  'reasoningeffort',
  'reasoninglevel',
  'thinkinglevel',
  'thinkingeffort',
  'modelreasoningeffort',
  'effort',
  'reasoning',
  'thinking',
])

export function choices(
  option?: SessionConfigOption,
): { name: string; value: string | boolean }[] {
  if (option?.type === 'boolean')
    return [
      { value: true, name: '开启' },
      { value: false, name: '关闭' },
    ]
  if (option?.type !== 'select') return []
  return option.options.flatMap((item) =>
    'options' in item ? item.options : [item],
  )
}

export function modelControls(options: SessionConfigOption[] | null = []) {
  const controls = (options ?? []).filter(
    (o) => o.type === 'select' || o.type === 'boolean',
  )
  const model =
    controls.find((o) => o.type === 'select' && o.category === 'model') ??
    controls.find(
      (o) =>
        o.type === 'select' &&
        !o.category &&
        ['model', 'modelid'].includes(key(o.id)),
    )
  const effort =
    controls.find((o) => o.category === 'thought_level') ??
    controls.find(
      (o) =>
        o.category === 'reasoning_effort' ||
        ((!o.category || o.category === 'model_config') &&
          effortIds.has(key(o.id))),
    )
  return { model: model?.type === 'select' ? model : undefined, effort }
}

// Model groups and efforts are scoped to this ACP session only. The current
// model owns the advertised effort list; other models may support different ones.
export function modelCatalog(
  chat: string,
  name: string,
  config?: Partial<Config> | null,
) {
  const { model, effort } = modelControls(config?.configOptions)
  // /model can keep a popup open over a background config update.
  const prefix =
    'acp-switch:' + chat + ':' + (config?.revision ?? 'offline') + ':'
  const groups: Group[] = []
  const addGroup = (label: string, items: SessionConfigSelectOption[]) => {
    if (!items.length) return
    groups.push({
      id: prefix + groups.length,
      name: label,
      models: items.map((x) => ({
        id: x.value,
        name: x.name,
        description: x.description ?? '',
      })),
    })
  }
  if (model?.options[0] && 'options' in model.options[0]) {
    for (const group of model.options as SessionConfigSelectGroup[])
      addGroup(group.name, group.options)
  } else if (model) addGroup(name, model.options as SessionConfigSelectOption[])
  const modelId = model?.currentValue ?? 'default'
  let group = groups.find((g) => g.models.some((m) => m.id === modelId))
  if (!group) {
    // A fixed agent still needs a current row for DSH to show the trigger.
    // This display-only value is never sent to the agent.
    addGroup(name, [
      {
        value: modelId,
        name: model?.currentValue || (config ? '默认模型' : '未连接'),
      },
    ])
    group = groups.at(-1)!
  }
  const active = group.models.find((m) => m.id === modelId)!
  const current: Selection = { provider: group.id, model: modelId }
  const levels = choices(effort)
  if (levels.length) {
    current.reasoningEffort = String(effort!.currentValue)
    active.reasoning = {
      defaultEffort: current.reasoningEffort,
      efforts: levels.map((x) => ({ id: String(x.value), name: x.name })),
    }
  }
  return {
    groups,
    current,
    failures: [],
    routable: true,
    status: 'ready',
    pending: null,
    error: null,
  }
}

export function selectionChange(
  catalog: ReturnType<typeof modelCatalog>,
  config: Partial<Config>,
  selection: Selection,
) {
  const { model, effort } = modelControls(config?.configOptions)
  const group = catalog.groups.find((g) => g.id === selection.provider)
  if (!group?.models.some((m) => m.id === selection.model))
    throw Error('当前 Agent 已变化，请重新选择模型')
  if (selection.model !== catalog.current.model) {
    if (!model) throw Error('Agent 使用默认模型')
    return { configId: model.id, value: selection.model }
  }
  const level = selection.reasoningEffort
  if (level == null || level === catalog.current.reasoningEffort) return null
  const match = choices(effort).find((o) => String(o.value) === level)
  if (!match || !effort) throw Error('当前模型不支持此推理强度')
  return { configId: effort.id, value: match.value }
}
