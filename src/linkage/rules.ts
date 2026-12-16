// 联动规则：触发条件 → 动作列表，触发后执行一次（动作不再触发其他规则）。
//
// 纯函数：校验 / 归一化 / 事件匹配。读写与执行分别在 store.ts 与 engine.ts。

import { randomUUID } from 'node:crypto'
import { normalizePresetId } from '../prompts/preset-id.js'
import { workspacePathKey } from '../sessions/path-key.js'

/** 允许参与开关联动的域。 */
export const LINKAGE_TOGGLE_DOMAINS = ['mcp', 'skills', 'subagents', 'quickPrompts', 'memory'] as const

/** 开关联动域。 */
export type LinkageToggleDomain = (typeof LINKAGE_TOGGLE_DOMAINS)[number]

/** 开关触发：某条目被开启 / 关闭。 */
export interface ToggleTrigger {
  kind: 'toggle'
  domain: LinkageToggleDomain
  key: string
  on: boolean
}

/** 场景触发：某场景被进入 / 退出。 */
export interface SceneTrigger {
  kind: 'scene'
  scene: string
  action: 'enter' | 'exit'
}

/** 工作区触发：某工作区的对话创建。 */
export interface WorkspaceTrigger {
  kind: 'workspace'
  workspace: string
}

/** 触发条件。 */
export type LinkageTrigger = ToggleTrigger | SceneTrigger | WorkspaceTrigger

/** 开关动作：把某条目设成开 / 关。 */
export interface ToggleAction {
  kind: 'toggle'
  domain: LinkageToggleDomain
  key: string
  enabled: boolean
}

/** 场景动作：进入指定场景 / 退出当前场景。 */
export interface SceneAction {
  kind: 'scene'
  action: 'enter' | 'exit'
  scene?: string
}

/** 提示词动作：应用 / 取消应用预设。 */
export interface PromptAction {
  kind: 'prompt'
  action: 'apply' | 'unapply'
  presetId?: string
}

/** 动作。 */
export type LinkageAction = ToggleAction | SceneAction | PromptAction

/** 一条联动规则。 */
export interface LinkageRule {
  id: string
  name: string
  enabled: boolean
  trigger: LinkageTrigger
  actions: LinkageAction[]
  updatedAt: string
}

/** 侧车 `hub/linkage.json` 的形状。 */
export interface LinkageState {
  version: 1
  rules: LinkageRule[]
}

/** 动作落层：全局层或某个会话 / 工作区作用域层。 */
export type LinkageLayer = { kind: 'global' } | { kind: 'session'; sessionId: string }

/** 触发事件（执行器按它匹配规则）。 */
export type LinkageEvent =
  | { kind: 'toggle'; domain: LinkageToggleDomain; key: string; on: boolean }
  | { kind: 'scene'; scene: string; action: 'enter' | 'exit' }
  | { kind: 'workspace'; workspace: string }

/** 空状态。 */
export const EMPTY_LINKAGE_STATE: LinkageState = { version: 1, rules: [] }

/** 规则名称上限（字符）。 */
export const RULE_NAME_MAX = 80
/** 一条规则最多容纳的动作数：防止一次误配置扇出成整批改动。 */
export const ACTIONS_MAX = 16
/** 工作区路径键上限：与工作区作用域键的上限同档。 */
export const WORKSPACE_KEY_MAX = 900
/** 规则 id 上限。 */
const RULE_ID_MAX = 64

function hasControlChars(value: string): boolean {
  return /[\u0000-\u001f\u007f]/.test(value)
}

/** 是不是开关联动域。 */
export function isToggleDomain(value: unknown): value is LinkageToggleDomain {
  return typeof value === 'string' && (LINKAGE_TOGGLE_DOMAINS as readonly string[]).includes(value)
}

/** 条目键合法性（与覆盖表 / 意图表同口径）。 */
export function isValidRuleKey(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && value !== '__proto__' && value.length <= 256 && !hasControlChars(value)
}

/** 场景名合法性：单个路径段，非空、无控制字符。 */
export function isValidSceneName(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && value !== '__proto__' && value.length <= 256 && !hasControlChars(value) && value.indexOf('/') < 0 && value.indexOf('\\') < 0
}

/** 规则 id 合法性。 */
export function isValidRuleId(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && value !== '__proto__' && value.length <= RULE_ID_MAX && !hasControlChars(value)
}

/** 工作区路径 → 归一化比较键（空串 = 非法 / 空路径）。 */
export function normalizeWorkspace(value: unknown): string {
  const key = workspacePathKey(value)
  if (key === '' || key.length > WORKSPACE_KEY_MAX || hasControlChars(key)) return ''
  return key
}

/** 触发条件的校验结果。 */
export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string }

/** 校验并归一化触发条件。 */
export function parseTrigger(raw: unknown): ParseResult<LinkageTrigger> {
  if (!raw || typeof raw !== 'object') return { ok: false, error: '缺少 trigger' }
  const obj = raw as Record<string, unknown>
  if (obj.kind === 'toggle') {
    if (!isToggleDomain(obj.domain)) return { ok: false, error: '触发条件 domain 必须是 mcp / skills / subagents / quickPrompts / memory' }
    if (!isValidRuleKey(obj.key)) return { ok: false, error: '触发条件 key 不合法' }
    if (typeof obj.on !== 'boolean') return { ok: false, error: '触发条件 on 必须是布尔值' }
    return { ok: true, value: { kind: 'toggle', domain: obj.domain, key: obj.key, on: obj.on } }
  }
  if (obj.kind === 'scene') {
    if (obj.action !== 'enter' && obj.action !== 'exit') return { ok: false, error: '场景触发 action 必须是 enter / exit' }
    if (!isValidSceneName(obj.scene)) return { ok: false, error: '场景名不合法' }
    return { ok: true, value: { kind: 'scene', scene: obj.scene, action: obj.action } }
  }
  if (obj.kind === 'workspace') {
    const workspace = normalizeWorkspace(obj.workspace)
    if (workspace === '') return { ok: false, error: '工作区路径不合法' }
    return { ok: true, value: { kind: 'workspace', workspace } }
  }
  return { ok: false, error: '未知触发类型（可用：toggle / scene / workspace）' }
}

/** 校验并归一化单个动作。 */
export function parseAction(raw: unknown): ParseResult<LinkageAction> {
  if (!raw || typeof raw !== 'object') return { ok: false, error: '动作必须是对象' }
  const obj = raw as Record<string, unknown>
  if (obj.kind === 'toggle') {
    if (!isToggleDomain(obj.domain)) return { ok: false, error: '动作 domain 必须是 mcp / skills / subagents / quickPrompts / memory' }
    if (!isValidRuleKey(obj.key)) return { ok: false, error: '动作 key 不合法' }
    if (typeof obj.enabled !== 'boolean') return { ok: false, error: '动作 enabled 必须是布尔值' }
    return { ok: true, value: { kind: 'toggle', domain: obj.domain, key: obj.key, enabled: obj.enabled } }
  }
  if (obj.kind === 'scene') {
    if (obj.action === 'exit') return { ok: true, value: { kind: 'scene', action: 'exit' } }
    if (obj.action !== 'enter') return { ok: false, error: '场景动作 action 必须是 enter / exit' }
    if (!isValidSceneName(obj.scene)) return { ok: false, error: '场景动作缺少合法的 scene' }
    return { ok: true, value: { kind: 'scene', action: 'enter', scene: obj.scene } }
  }
  if (obj.kind === 'prompt') {
    if (obj.action === 'unapply') return { ok: true, value: { kind: 'prompt', action: 'unapply' } }
    if (obj.action !== 'apply') return { ok: false, error: '提示词动作 action 必须是 apply / unapply' }
    const normalized = normalizePresetId(obj.presetId)
    if (!normalized.ok) return { ok: false, error: '提示词动作 presetId 不合法：' + normalized.error }
    return { ok: true, value: { kind: 'prompt', action: 'apply', presetId: normalized.id } }
  }
  return { ok: false, error: '未知动作类型（可用：toggle / scene / prompt）' }
}

/** 规则输入（`linkage-save` 的校验结果）。 */
export interface LinkageRuleInput {
  id?: string
  name?: string
  enabled?: boolean
  trigger: LinkageTrigger
  actions: LinkageAction[]
}

/** 校验并归一化 `linkage-save` 的输入。 */
export function validateRuleInput(raw: unknown): ParseResult<LinkageRuleInput> {
  if (!raw || typeof raw !== 'object') return { ok: false, error: '缺少规则内容' }
  const obj = raw as Record<string, unknown>
  let id: string | undefined
  if (obj.id !== undefined && obj.id !== null && obj.id !== '') {
    if (!isValidRuleId(obj.id)) return { ok: false, error: '规则 id 不合法' }
    id = obj.id
  }
  let name: string | undefined
  if (obj.name !== undefined && obj.name !== null) {
    if (typeof obj.name !== 'string') return { ok: false, error: 'name 必须是字符串' }
    name = obj.name.trim().slice(0, RULE_NAME_MAX)
  }
  let enabled: boolean | undefined
  if (obj.enabled !== undefined && obj.enabled !== null) {
    if (typeof obj.enabled !== 'boolean') return { ok: false, error: 'enabled 必须是布尔值' }
    enabled = obj.enabled
  }
  const trigger = parseTrigger(obj.trigger)
  if (!trigger.ok) return { ok: false, error: trigger.error }
  if (!Array.isArray(obj.actions)) return { ok: false, error: '缺少 actions（动作数组）' }
  if (obj.actions.length === 0) return { ok: false, error: '至少需要一个动作' }
  if (obj.actions.length > ACTIONS_MAX) return { ok: false, error: `一条规则最多 ${ACTIONS_MAX} 个动作` }
  const actions: LinkageAction[] = []
  for (let i = 0; i < obj.actions.length; i += 1) {
    const parsed = parseAction(obj.actions[i])
    if (!parsed.ok) return { ok: false, error: `第 ${i + 1} 个动作不合法：${parsed.error}` }
    actions.push(parsed.value)
  }
  return { ok: true, value: { ...(id === undefined ? {} : { id }), ...(name === undefined ? {} : { name }), ...(enabled === undefined ? {} : { enabled }), trigger: trigger.value, actions } }
}

/** 把任意输入夹成合法侧车：非法规则 / 重复 id 丢弃，不抛。 */
export function normalizeLinkageState(raw: unknown): LinkageState {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const list = Array.isArray(obj.rules) ? obj.rules : []
  const rules: LinkageRule[] = []
  const seen = new Set<string>()
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    if (!isValidRuleId(r.id) || seen.has(r.id)) continue
    const input = validateRuleInput({ ...r, id: undefined })
    if (!input.ok) continue
    seen.add(r.id)
    rules.push({
      id: r.id,
      name: input.value.name ?? '',
      enabled: input.value.enabled ?? (r.enabled !== false),
      trigger: input.value.trigger,
      actions: input.value.actions,
      updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : '',
    })
  }
  return { version: 1, rules }
}

/** 生成一个规则 id。 */
export function newRuleId(): string {
  return 'lr-' + randomUUID().slice(0, 8)
}

/** 触发条件是否命中事件。 */
export function matchesTrigger(trigger: LinkageTrigger, event: LinkageEvent): boolean {
  if (trigger.kind === 'toggle' && event.kind === 'toggle') {
    return trigger.domain === event.domain && trigger.key === event.key && trigger.on === event.on
  }
  if (trigger.kind === 'scene' && event.kind === 'scene') {
    return trigger.scene === event.scene && trigger.action === event.action
  }
  if (trigger.kind === 'workspace' && event.kind === 'workspace') {
    return normalizeWorkspace(trigger.workspace) !== '' && normalizeWorkspace(trigger.workspace) === normalizeWorkspace(event.workspace)
  }
  return false
}

/** 规则是否启用且命中事件。 */
export function ruleMatchesEvent(rule: LinkageRule, event: LinkageEvent): boolean {
  return rule.enabled === true && matchesTrigger(rule.trigger, event)
}
