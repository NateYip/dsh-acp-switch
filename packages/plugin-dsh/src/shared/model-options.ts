// ACP categories are optional. Prefer an explicit category to an inferred ID.
// Keep wire IDs intact: e.g. "thought_level" may have configId "effort".
import type {
  SessionConfigOption,
  SessionConfigSelectOption,
  SessionConfigSelectGroup,
} from '@agentclientprotocol/sdk'
import type { Config } from './events.js'
import type { Payload } from './contracts.js'

// Shared helpers also run on the Host, where there is no client locale service.
export const modelZh = {
  'session.enabled': '开启',
  'session.disabled': '关闭',
  'session.defaultModel': '默认模型',
  'session.disconnected': '未连接',
  'session.agentChanged': '当前 Agent 已变化，请重新选择模型',
  'session.fixedModel': 'Agent 使用默认模型',
  'session.unsupportedEffort': '当前模型不支持此推理强度',
}
type TranslateModel = (key: keyof typeof modelZh) => string
const defaultLabel: TranslateModel = (key) => modelZh[key]

export type Selection = {
  provider: string
  model: string
  reasoningEffort?: string
}
type Model = {
  id: string
  name: string
  description?: string
  reasoning?: {
    defaultEffort: string
    efforts: { id: string; name: string }[]
  }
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
  t: TranslateModel = defaultLabel,
): { name: string; value: string | boolean }[] {
  if (option?.type === 'boolean')
    return [
      { value: true, name: t('session.enabled') },
      { value: false, name: t('session.disabled') },
    ]
  if (option?.type !== 'select') return []
  return option.options.flatMap((item) =>
    'options' in item ? item.options : [item],
  )
}

// Promote only one switchable mode. Leave other options in the settings form.
export function modeControl(
  config?: Partial<Config> | null,
  t: TranslateModel = defaultLabel,
) {
  const options = config?.configOptions
  if (!options?.length) {
    const modes = config?.modes
    if (!modes || modes.availableModes.length < 2) return
    return {
      option: undefined,
      value: modes.currentModeId,
      items: modes.availableModes.map(({ id, name }) => ({ id, label: name })),
      change: (modeId: string) => ({ modeId }),
    }
  }
  const option =
    options.find((o) => o.category === 'mode') ??
    options.find((o) => !o.category && o.id === 'mode')
  if (!option) return
  const values = choices(option, t)
  if (values.length < 2) return
  return {
    option,
    value: String(option.currentValue),
    items: values.map(({ value, name }) => ({
      id: String(value),
      label: option.type === 'boolean' ? `${option.name} · ${name}` : name,
    })),
    change: (id: string) => ({
      configId: option.id,
      value: option.type === 'boolean' ? id === 'true' : id,
    }),
  }
}

// Apply only explicit changes, in the agent's order: a model can change the
// legal values of a later option. Never send the full preview as defaults.
export function initialValues(
  options: SessionConfigOption[],
  edits: ReadonlyMap<string, string | boolean>,
) {
  const entries: NonNullable<Payload<'new'>['configOptions']> = []
  for (const option of options) {
    const configId = option.id
    const value = edits.get(configId)
    if (value === undefined || value === option.currentValue) continue
    if (!choices(option).some((item) => item.value === value)) continue
    entries.push(
      typeof value === 'boolean'
        ? { configId, type: 'boolean', value }
        : { configId, value },
    )
  }
  return entries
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
  t: TranslateModel = defaultLabel,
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
        name:
          model?.currentValue ||
          t(config ? 'session.defaultModel' : 'session.disconnected'),
      },
    ])
    group = groups.at(-1)!
  }
  const active = group.models.find((m) => m.id === modelId)!
  const current: Selection = { provider: group.id, model: modelId }
  const levels = choices(effort, t)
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
  t: TranslateModel = defaultLabel,
) {
  const { model, effort } = modelControls(config?.configOptions)
  const group = catalog.groups.find((g) => g.id === selection.provider)
  if (!group?.models.some((m) => m.id === selection.model))
    throw Error(t('session.agentChanged'))
  if (selection.model !== catalog.current.model) {
    if (!model) throw Error(t('session.fixedModel'))
    return { configId: model.id, value: selection.model }
  }
  const level = selection.reasoningEffort
  if (level == null || level === catalog.current.reasoningEffort) return null
  const match = choices(effort, t).find((o) => String(o.value) === level)
  if (!match || !effort) throw Error(t('session.unsupportedEffort'))
  return { configId: effort.id, value: match.value }
}
