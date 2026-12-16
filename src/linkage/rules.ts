// 联动分组：同一组条目同步开关，任一条目被开启或关闭时，组内其余条目同步到相同状态。
//
// 纯函数：校验 / 归一化 / 事件匹配。读写与执行分别在 store.ts 与 engine.ts。

import { randomUUID } from 'node:crypto'
import { normalizePresetId } from '../prompts/preset-id.js'

/** 允许参与联动的域。 */
export const LINKAGE_DOMAINS = ['skills', 'mcp', 'scenes', 'prompts', 'subagents', 'memory'] as const

/** 联动域。 */
export type LinkageDomain = (typeof LINKAGE_DOMAINS)[number]

/** 联动组里的一个成员；key 的格式随域而定（见 isValidMemberKey）。 */
export interface LinkageMember {
  domain: LinkageDomain
  key: string
}

/** 一组联动：members 里的条目保持同步开关。 */
export interface LinkageGroup {
  id: string
  /** 用户可选的展示名；空串表示未命名，界面退回用成员摘要。 */
  name: string
  enabled: boolean
  members: LinkageMember[]
  updatedAt: string
}

/** 侧车 `hub/linkage.json` 的形状。旧版 v1 规则不再保留，读取时视为空表。 */
export interface LinkageState {
  version: 2
  groups: LinkageGroup[]
}

/** 联动落层：全局层或某个会话 / 工作区作用域层。 */
export type LinkageLayer = { kind: 'global' } | { kind: 'session'; sessionId: string }

/** 触发事件：某个成员被开启或关闭。 */
export interface LinkageEvent {
  domain: LinkageDomain
  key: string
  on: boolean
}

/** 空状态。 */
export const EMPTY_LINKAGE_STATE: LinkageState = { version: 2, groups: [] }

/** 一组联动至少要有两个成员，否则同步没有对象。 */
export const MEMBERS_MIN = 2
/** 一组联动最多容纳的成员数：防止一次误配置扇出成整批改动。 */
export const MEMBERS_MAX = 16
/** 组 id 上限。 */
const GROUP_ID_MAX = 64
/** 组名上限：列表标题与确认卡单行展示，超出截断。 */
export const GROUP_NAME_MAX = 80

function hasControlChars(value: string): boolean {
  return /[\u0000-\u001f\u007f]/.test(value)
}

/** 是不是联动域。 */
export function isLinkageDomain(value: unknown): value is LinkageDomain {
  return typeof value === 'string' && (LINKAGE_DOMAINS as readonly string[]).includes(value)
}

/** 条目键合法性（与覆盖表 / 意图表同口径）。 */
export function isValidRuleKey(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && value !== '__proto__' && value.length <= 256 && !hasControlChars(value)
}

/** 场景名合法性：单个路径段，非空、无控制字符。 */
export function isValidSceneName(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && value !== '__proto__' && value.length <= 256 && !hasControlChars(value) && value.indexOf('/') < 0 && value.indexOf('\\') < 0
}

/** 组 id 合法性。 */
export function isValidGroupId(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && value !== '__proto__' && value.length <= GROUP_ID_MAX && !hasControlChars(value)
}

/** 成员键是否合法；提示词域用 `preset:<id>` / `quick:<id>` 区分预设与快捷提示词。 */
export function isValidMemberKey(domain: LinkageDomain, key: unknown): key is string {
  if (domain === 'scenes') return isValidSceneName(key)
  if (domain === 'prompts') {
    if (typeof key !== 'string') return false
    if (key.startsWith('preset:')) return normalizePresetId(key.slice(7)).ok
    if (key.startsWith('quick:')) return isValidRuleKey(key.slice(6))
    return false
  }
  return isValidRuleKey(key)
}

/** 校验结果。 */
export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string }

/** 校验并归一化单个成员。 */
export function parseMember(raw: unknown): ParseResult<LinkageMember> {
  if (!raw || typeof raw !== 'object') return { ok: false, error: '成员必须是对象' }
  const obj = raw as Record<string, unknown>
  if (!isLinkageDomain(obj.domain)) return { ok: false, error: '成员 domain 必须是 skills / mcp / scenes / prompts / subagents / memory' }
  if (!isValidMemberKey(obj.domain, obj.key)) return { ok: false, error: `成员 ${obj.domain} 的 key 不合法` }
  return { ok: true, value: { domain: obj.domain, key: obj.key } }
}

/** 组输入（`linkage-save` 的校验结果）。 */
export interface LinkageGroupInput {
  id?: string
  name?: string
  enabled?: boolean
  members: LinkageMember[]
}

function memberIdentity(member: LinkageMember): string {
  return member.domain + '\u0000' + member.key
}

/** 校验并归一化 `linkage-save` 的输入。 */
export function validateGroupInput(raw: unknown): ParseResult<LinkageGroupInput> {
  if (!raw || typeof raw !== 'object') return { ok: false, error: '缺少联动组内容' }
  const obj = raw as Record<string, unknown>
  let id: string | undefined
  if (obj.id !== undefined && obj.id !== null && obj.id !== '') {
    if (!isValidGroupId(obj.id)) return { ok: false, error: '联动 id 不合法' }
    id = obj.id
  }
  let enabled: boolean | undefined
  if (obj.enabled !== undefined && obj.enabled !== null) {
    if (typeof obj.enabled !== 'boolean') return { ok: false, error: 'enabled 必须是布尔值' }
    enabled = obj.enabled
  }
  let name: string | undefined
  if (obj.name !== undefined && obj.name !== null) {
    if (typeof obj.name !== 'string') return { ok: false, error: 'name 必须是字符串' }
    if (hasControlChars(obj.name)) return { ok: false, error: 'name 不能包含控制字符' }
    name = obj.name.trim().slice(0, GROUP_NAME_MAX).trim()
  }
  if (!Array.isArray(obj.members)) return { ok: false, error: '缺少 members（成员数组）' }
  if (obj.members.length < MEMBERS_MIN) return { ok: false, error: `一组联动至少需要 ${MEMBERS_MIN} 个成员` }
  if (obj.members.length > MEMBERS_MAX) return { ok: false, error: `一组联动最多 ${MEMBERS_MAX} 个成员` }
  const members: LinkageMember[] = []
  const seen = new Set<string>()
  for (let i = 0; i < obj.members.length; i += 1) {
    const parsed = parseMember(obj.members[i])
    if (!parsed.ok) return { ok: false, error: `第 ${i + 1} 个成员不合法：${parsed.error}` }
    const identity = memberIdentity(parsed.value)
    if (seen.has(identity)) return { ok: false, error: `第 ${i + 1} 个成员重复：${parsed.value.domain}「${parsed.value.key}」` }
    seen.add(identity)
    members.push(parsed.value)
  }
  return { ok: true, value: { ...(id === undefined ? {} : { id }), ...(name === undefined ? {} : { name }), ...(enabled === undefined ? {} : { enabled }), members } }
}

/** 把任意输入夹成合法侧车：v1 与非法组 / 重复 id 丢弃，不抛。 */
export function normalizeLinkageState(raw: unknown): LinkageState {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  if (obj.version !== 2) return { version: 2, groups: [] }
  const list = Array.isArray(obj.groups) ? obj.groups : []
  const groups: LinkageGroup[] = []
  const seen = new Set<string>()
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const g = item as Record<string, unknown>
    if (!isValidGroupId(g.id) || seen.has(g.id)) continue
    const rawName = typeof g.name === 'string' ? g.name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, GROUP_NAME_MAX).trim() : ''
    const input = validateGroupInput({ id: undefined, name: rawName, enabled: g.enabled, members: g.members })
    if (!input.ok) continue
    seen.add(g.id)
    groups.push({
      id: g.id,
      name: input.value.name ?? '',
      enabled: input.value.enabled ?? (g.enabled !== false),
      members: input.value.members,
      updatedAt: typeof g.updatedAt === 'string' ? g.updatedAt : '',
    })
  }
  return { version: 2, groups }
}

/** 生成一个联动组 id。 */
export function newGroupId(): string {
  return 'lg-' + randomUUID().slice(0, 8)
}

/** 成员是否命中事件（开 / 关都算）。 */
export function memberMatchesEvent(member: LinkageMember, event: LinkageEvent): boolean {
  return member.domain === event.domain && member.key === event.key
}

/** 联动组是否启用且包含事件成员。 */
export function groupMatchesEvent(group: LinkageGroup, event: LinkageEvent): boolean {
  return group.enabled === true && group.members.some((member) => memberMatchesEvent(member, event))
}
