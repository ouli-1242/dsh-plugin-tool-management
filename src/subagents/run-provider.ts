// 人设的**运行侧**：官方 provider 包是否挂载、按需取用，以及在父 agent 上跑一次或继续一次委派。
//
// 运行模型（只有一种）：
//   · 每次委派都同步跑完这一轮、返回子代理的最终输出文本；
//   · 子会话本身是官方的持久可继续会话（`continuable`），跑完由官方回收运行时实例与并发名额，
//     持久会话保留在磁盘与父会话的子智能体目录里；
//   · 想接着聊：`continueRun` 经官方 `ctx.subagents.prompt` 投递到同一个子会话（冷子会话自动恢复），
//     等到它就绪后取这一轮新增的 assistant 输出返回。
//
// 人设与工具限制的持久化（不依赖进程内状态）：
//   · 挂载在子会话自己的 `agent.ctx` 上（`systemPrompt.section` 覆盖 `deployment:persona-prefix`，
//     `tools.restrict` 施加限制）—— 离会话最近的这层作用域在官方 `chainLayers` 里优先级最高；
//   · 首次启动时同时用官方 `appendPluginRecord` 把 `{ prompt, filter }` 写进子会话日志
//     （`plugin:` 命名空间 + `ignorable: true`，不进入模型上下文，fork / resume 自动携带）；
//   · 进程重启后的冷恢复：`agents.resume` 同样触发 `agent/created`（官方 `serial` 会 await 监听器后才放行
//     第一条 prompt），全局监听读回子会话日志里这条记录重新挂载，人设与工具限制不会因重启丢失。

import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { joinAssistantStreamText } from '@deepseek-ai/dsh-llm'
import { EXPECTED_MIN_HOST_VERSION } from '../compat/probe.js'
import {
  emptyResultNote,
  renderPersonaPrompt,
  RESULT_MAX,
  textOfBlocks,
} from './persona-parse.js'
import { childPresetDefinition, personaPresetFromShell, personaPresetId } from './child-preset.js'
import type { PersonaDoc, ToolFilter } from './persona-types.js'
import type { PresetDefinition } from '@deepseek-ai/dsh-agent-preset-registry'

const PERSONA_RECORD_TYPE = 'plugin:tool-management/persona'
const PERSONA_SECTION_NAME = 'deployment:persona-prefix'

interface PersonaRuntimeSpec {
  prompt: string
  filter: ToolFilter | null
}

/** 懒取官方 `dsh-session-store` 的插件记录读写函数；拿不到时退回进程内 Map 兜底。 */
let sessionStoreModule: { appendPluginRecord?: unknown; pluginRecordOf?: unknown } | null | undefined
function sessionStoreApi(): { appendPluginRecord?: unknown; pluginRecordOf?: unknown } | undefined {
  if (sessionStoreModule !== undefined) return sessionStoreModule ?? undefined
  try {
    const req = createRequire(import.meta.url)
    sessionStoreModule = req('@deepseek-ai/dsh-session-store')
  } catch {
    sessionStoreModule = null
  }
  return sessionStoreModule ?? undefined
}

export {
  catalogInjectedAt,
  catalogDepthOf,
  DEFAULT_PERSONA_CATALOG_DEPTH,
  emptyResultNote,
  neutralizePromptVariables,
  normalizeReasoningEffort,
  parsePersona,
  parsePresetToolRules,
  renderPersonaPrompt,
  REASONING_EFFORT_MAX_LENGTH,
  textOfBlocks,
  UNLIMITED_PERSONA_CATALOG_DEPTH,
} from './persona-parse.js'
export { presetRulesOf, serializePersona, validPersonaName } from './persona-write.js'
export { decideToolFilter } from './tool-filter.js'

/** 委派 provider 的依赖：宿主 subagent 服务与人设解析。 */
export interface RunProviderDeps {
  /** 宿主上下文：委派要在父 agent 上开子 run。 */
  ctx: any
  /** `createRequire(import.meta.url)` 造出来的解析器 —— 基准必须是 service.js，所以由调用方传进来。 */
  req: NodeRequire
  message(e: unknown): string
}

export interface RunOutcome {
  text: string
  /** 持久子会话 id，可直接作为 `agent_id` 继续追问。 */
  runId: string
  stopReason: string
}

/** 子智能体运行侧：按 `spawn` / `fork` 挂 provider，统一以可持续会话执行委派。 */
export function createRunProvider(deps: RunProviderDeps): Record<string, any> {
  const PROVIDER_PACKAGES = {
    spawn: { pkg: '@deepseek-ai/dsh-subagent-spawn-in-process', label: 'spawn (fresh session)' },
    fork: { pkg: '@deepseek-ai/dsh-subagent-fork-in-process', label: 'fork (inherits this session)' },
  } as const
  type ProviderKind = keyof typeof PROVIDER_PACKAGES
  const providerMounts: Partial<Record<ProviderKind, { ok: true } | { ok: false; error: string }>> = {}
  /**
   * provider 是否已在宿主运行时里注册。
   *
   * 按名字查（`getProvider`）：宿主公开只读入口，避免在已注册时重复挂载同名 provider。
   */
  function hasProvider(runtime: any, kind: ProviderKind): boolean {
    const getProvider = runtime?.getProvider
    if (typeof getProvider !== 'function') return false
    try {
      return getProvider.call(runtime, kind) !== undefined
    } catch { return false }
  }
  async function ensureProvider(kind: ProviderKind): Promise<any> {
    const runtime = deps.ctx.get?.('subagents')
    if (!runtime || typeof runtime.startActivation !== 'function') {
      throw new Error(
        'the subagent service is not mounted or lacks startActivation '
        + `(ctx.subagents is missing; check that DSH is >= ${EXPECTED_MIN_HOST_VERSION})`,
      )
    }
    if (hasProvider(runtime, kind)) return runtime
    if (typeof runtime.getProvider !== 'function' && typeof runtime.list !== 'function') return runtime
    if (!providerMounts[kind]) {
      const { pkg, label } = PROVIDER_PACKAGES[kind]
      try {
        const mod = deps.req(pkg)
        if (!mod || typeof mod.apply !== 'function') throw new Error('the module does not export apply(ctx, config) (version mismatch?)')
        mod.apply(deps.ctx, { providerName: kind })
        providerMounts[kind] = { ok: true }
      } catch (e) {
        providerMounts[kind] = {
          ok: false,
          error: `the ${label} provider is unavailable: the host did not register it and mounting ${pkg} from this plugin failed too (`
            + deps.message(e) + '). Mount that package in the host profile (this plugin declares it as an optional peerDependency), or install it and restart DSH.',
        }
      }
    }
    const mount = providerMounts[kind]
    if (!mount || !mount.ok) throw new Error(mount ? mount.error : 'provider mount failed (unknown reason)')
    if (!hasProvider(runtime, kind)) throw new Error(`the ${kind} provider still does not appear in ctx.subagents.getProvider("${kind}") after mounting (host version mismatch?)`)
    return runtime
  }

  /** 把人设提示词与工具限制装到恰好那一个子会话作用域上（幂等）。 */
  function applySpecToAgent(agent: any, spec: PersonaRuntimeSpec): void {
    if (!agent?.ctx) throw new Error('subagent agent context is unavailable: cannot apply persona')
    const systemPrompt = agent.ctx.get?.('systemPrompt')
    if (!systemPrompt || typeof systemPrompt.section !== 'function') {
      throw new Error('the subagent context lacks systemPrompt.section(): cannot apply persona prompt')
    }
    systemPrompt.section({
      name: PERSONA_SECTION_NAME,
      order: typeof systemPrompt.getSectionOrder === 'function'
        ? systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX')
        : 0,
      text: spec.prompt,
    })
    if (spec.filter) {
      const tools = agent.ctx.get?.('tools')
      if (!tools || typeof tools.restrict !== 'function') {
        throw new Error('the subagent tool scope lacks tools.restrict(); cannot apply a tool restriction')
      }
      tools.restrict(spec.filter)
    }
  }

  const appliedAgents = new WeakSet<object>()
  /** 首轮新建时按预留 childId 预存的运行参数（在 `agent/created` 里同步挂载，早于首条 prompt）。 */
  const pendingSpecs = new Map<string, PersonaRuntimeSpec>()
  /** 已挂载规格缓存（本进程内的会话 id → 规格），日志记录读取失败时的兜底。 */
  const sessionSpecs = new Map<string, PersonaRuntimeSpec>()
  const SESSION_SPEC_CACHE_LIMIT = 500
  function rememberSessionSpec(id: string, spec: PersonaRuntimeSpec): void {
    if (sessionSpecs.has(id)) sessionSpecs.delete(id)
    sessionSpecs.set(id, spec)
    while (sessionSpecs.size > SESSION_SPEC_CACHE_LIMIT) {
      const oldest = sessionSpecs.keys().next().value
      if (oldest === undefined) break
      sessionSpecs.delete(oldest)
    }
  }

  async function readPersistedSpec(session: any): Promise<PersonaRuntimeSpec | undefined> {
    const api = sessionStoreApi()
    if (!api || typeof api.pluginRecordOf !== 'function' || !session) return undefined
    try {
      const events = await session.readEvents()
      if (!Array.isArray(events)) return undefined
      let found: PersonaRuntimeSpec | undefined
      for (const event of events) {
        const record = (api.pluginRecordOf as (e: unknown) => { type: string; data?: unknown } | undefined)(event)
        if (!record || record.type !== PERSONA_RECORD_TYPE) continue
        const data = record.data as { prompt?: unknown; filter?: unknown } | undefined
        if (!data || typeof data.prompt !== 'string' || !data.prompt.trim()) continue
        const filter = normalizeFilter(data.filter)
        found = { prompt: data.prompt, filter }
      }
      return found
    } catch {
      return undefined
    }
  }

  function normalizeFilter(value: unknown): ToolFilter | null {
    if (!value || typeof value !== 'object') return null
    const v = value as { allow?: unknown; deny?: unknown }
    const allow = Array.isArray(v.allow) ? v.allow.map(String) : undefined
    const deny = Array.isArray(v.deny) ? v.deny.map(String) : undefined
    if (!allow?.length && !deny?.length) return null
    return { ...(allow?.length ? { allow } : {}), ...(deny?.length ? { deny } : {}) }
  }

  // 在 root ctx 监听 `agent/created`：新建、resume、官方冷恢复都会触发；官方 `announce` 以 `serial`
  // await 所有监听器跑完，才向子会话 inbox 放行第一条 prompt，因此这里挂载一定早于首轮模型请求。
  let stopCreatedListener: (() => void) | undefined
  try {
    if (typeof deps.ctx?.on === 'function') {
      const dispose = deps.ctx.on('agent/created', async (payload: { agent?: unknown } | undefined) => {
        const agent = payload?.agent as { id?: unknown; session?: unknown; ctx?: unknown } | undefined
        if (!agent || !agent.ctx) return
        const agentKey = agent as object
        if (appliedAgents.has(agentKey)) return
        const id = String(agent.id ?? '')
        const pending = id ? pendingSpecs.get(id) : undefined
        let spec: PersonaRuntimeSpec | undefined = pending
        if (!spec) {
          spec = (await readPersistedSpec(agent.session)) ?? sessionSpecs.get(id)
        }
        if (!spec) return
        // 挂载前先标记，监听器失败由外层 catch 记录，不让半挂载状态重复叠加
        appliedAgents.add(agentKey)
        applySpecToAgent(agent, spec)
        if (pending && id) pendingSpecs.delete(id)
        rememberSessionSpec(id, spec)
      })
      stopCreatedListener = typeof dispose === 'function' ? dispose : undefined
    }
  } catch { /* ctx.on 不可用时启动路径仍按预留 childId 兜底 */ }

  function installLifecycleCleanup(): void {
    if (typeof deps.ctx?.effect !== 'function') return
    try {
      deps.ctx.effect(() => () => {
        try { stopCreatedListener?.() } catch { /* 已释放 */ }
        stopCreatedListener = undefined
        presetRegistrations.clear()
        presetPrompts.clear()
        presetNames.clear()
        pendingSpecs.clear()
        sessionSpecs.clear()
        const unregisters = [...presetUnregisters.values()]
        presetUnregisters.clear()
        // 串行注销：官方 unregister 会退役一代并回收不再被引用的插件树。
        let chain: Promise<void> = Promise.resolve()
        for (const unregister of unregisters) {
          chain = chain.then(() => Promise.resolve(unregister()).catch(() => undefined))
        }
        void chain
      }, 'dsh-plugin-tool-management: persona runtime cleanup')
    } catch { /* effect 不可用时进程退出自然回收 */ }
  }

  // 固定 id 预设缓存：按人设名固定 id，内容对应当前父预设组合。进程重启后按同 id 重新注册，
  // 子会话日志里记录的 `agent-preset/selected` 仍能命中，冷恢复找到预设。
  const presetRegistrations = new Map<string, string>()
  const presetUnregisters = new Map<string, () => Promise<void>>()
  /** 本进程注册过的固定 id 预设对应的最新人设提示词（用于重建预设壳时保持人设不变）。 */
  const presetPrompts = new Map<string, string>()
  const presetNames = new Map<string, string>()
  /** 同一个预设 id 的注册/替换串行执行，避免并发委派同时 register 同一 id 报 Duplicate。 */
  let presetRegisterTail: Promise<unknown> = Promise.resolve()
  function withPresetRegisterLock<T>(fn: () => Promise<T>): Promise<T> {
    const next = presetRegisterTail.then(fn, fn)
    presetRegisterTail = next.then(() => undefined, () => undefined)
    return next
  }
  installLifecycleCleanup()

  function defaultRosterShellId(): Promise<string | undefined> {
    const roster = deps.ctx.get?.('agentPresets')
    if (!roster || typeof roster.list !== 'function') return Promise.resolve(undefined)
    return Promise.resolve(roster.list()).then((rows: any) => {
      if (!Array.isArray(rows)) return undefined
      const usable = rows.filter((r: any) => r && typeof r.id === 'string' && !String(r.id).startsWith('tool-management-child-') && r.broken === undefined)
      return String((usable.find((r: any) => r.isDefault === true) ?? usable[0])?.id ?? '') || undefined
    }).catch(() => undefined)
  }

  /** 注册或更新固定 id 预设；`forceIdempotent` 为 true 时若定义已在官方表中就只补记句柄。 */
  function registerPresetDefinition(roster: any, definition: PresetDefinition, promptText: string): Promise<void> {
    return withPresetRegisterLock(async () => {
      const id = definition.id
      const fingerprint = JSON.stringify(definition.plugins)
      if (presetRegistrations.get(id) === fingerprint && presetUnregisters.has(id)) return
      const oldUnregister = presetUnregisters.get(id)
      if (oldUnregister) {
        presetUnregisters.delete(id)
        presetRegistrations.delete(id)
        await oldUnregister().catch(() => undefined)
      } else if (typeof roster.list === 'function') {
        // 重启预热或多方并发时官方表里可能已有同 id（不是我们这句柄注册的）：先拿已有读文档确认，避免重复 id 报错。
        const existing = await Promise.resolve(roster.list()).then((rows: any) => Array.isArray(rows) ? rows.find((r: any) => r && r.id === id) : undefined).catch(() => undefined)
        if (existing && typeof roster.readDocument === 'function') {
          presetPrompts.set(id, promptText)
          // 官方表已有同 id 但非本进程句柄：不重复注册，保留它供冷恢复挂载。
          return
        }
      }
      const unregister = await roster.register(definition)
      presetRegistrations.set(id, fingerprint)
      presetUnregisters.set(id, unregister)
      presetPrompts.set(id, promptText)
    })
  }

  async function ensurePersonaPreset(parentAgent: any, p: PersonaDoc): Promise<string> {
    const presetId = personaPresetId(p.name)
    const roster = parentAgent?.ctx?.get?.('agentPresets') ?? deps.ctx.get?.('agentPresets')
    if (!roster || typeof roster.register !== 'function') {
      throw new Error('the agentPresets service is unavailable: cannot register the subagent persona preset')
    }
    const definition = await childPresetDefinition(parentAgent, p, presetId)
    presetNames.set(presetId, p.name)
    await registerPresetDefinition(roster, definition, renderPersonaPrompt(p))
    return presetId
  }

  /** 插件启动预热：按默认预设为当前人设注册固定 id 预设，保证重启后从官方面板继续旧会话也能挂载。 */
  async function warmPresets(personas: PersonaDoc[]): Promise<void> {
    const roster = deps.ctx.get?.('agentPresets')
    if (!roster || typeof roster.register !== 'function') return
    const shellId = await defaultRosterShellId()
    if (!shellId || typeof roster.readDocument !== 'function') return
    for (const p of personas) {
      if (!p || !p.name) continue
      const presetId = personaPresetId(p.name)
      try {
        const promptText = renderPersonaPrompt(p)
        const definition = await personaPresetFromShell(roster, shellId, p.name, presetId, promptText)
        presetNames.set(presetId, p.name)
        await registerPresetDefinition(roster, definition, promptText)
      } catch (error) {
        deps.ctx.logger?.warn?.(`persona preset warm-up failed for "${p.name}": ${deps.message(error)}`)
      }
    }
  }

  /**
   * 继续子会话前的兜底：若子会话日志记录的 `agentPreset` 在本进程官方表里尚未注册
   *（例如进程重启后预热尚未覆盖到），用持久化的人设提示词 + 默认工具壳补注册后再交给官方恢复。
   */
  async function ensurePresetForChild(childId: string): Promise<void> {
    const roster = deps.ctx.get?.('agentPresets')
    if (!roster || typeof roster.register !== 'function' || typeof roster.list !== 'function') return
    const rows = await Promise.resolve(roster.list()).catch(() => [])
    const list = Array.isArray(rows) ? rows : []

    let presetId = ''
    let promptText = ''
    try {
      const query = deps.ctx.get?.('sessionQuery')
      if (query && typeof query.observeSession === 'function') {
        const obs = await query.observeSession(childId, {})
        try {
          presetId = String(obs?.header?.agentPreset ?? '')
          if (!presetId && Array.isArray(obs?.events)) {
            for (const e of obs.events) {
              if (e?.type === 'agent-preset/selected' && e.data?.agentPreset) presetId = String(e.data.agentPreset)
            }
          }
          if (Array.isArray(obs?.events)) {
            const api = sessionStoreApi()
            for (const e of obs.events) {
              const rec = api && typeof api.pluginRecordOf === 'function'
                ? (api.pluginRecordOf as (x: unknown) => { type: string; data?: any } | undefined)(e)
                : undefined
              if (rec && rec.type === PERSONA_RECORD_TYPE && typeof rec.data?.prompt === 'string') promptText = rec.data.prompt
            }
          }
        } finally {
          if (typeof obs?.dispose === 'function') await obs.dispose().catch(() => undefined)
        }
      }
    } catch { /* 读不到观察结果时按内存映射尝试 */ }

    if (!presetId || !presetId.startsWith('tool-management-child-')) return
    if (list.some((r: any) => r && r.id === presetId)) return
    if (!promptText) promptText = presetPrompts.get(presetId) || ''
    if (!promptText) return
    const shellId = (await defaultRosterShellId()) || ''
    if (!shellId || typeof roster.readDocument !== 'function') return
    try {
      const name = presetNames.get(presetId) || childId
      const definition = await personaPresetFromShell(roster, shellId, name, presetId, promptText)
      await registerPresetDefinition(roster, definition, promptText)
    } catch (error) {
      deps.ctx.logger?.warn?.(`persona preset restore fallback failed for "${presetId}": ${deps.message(error)}`)
    }
  }

  /** 把 `{ prompt, filter }` 写进子会话自己的日志，供跨进程重启冷恢复读取。 */
  async function persistSpecToSession(childId: string, spec: PersonaRuntimeSpec): Promise<void> {
    rememberSessionSpec(childId, spec)
    const api = sessionStoreApi()
    if (!api || typeof api.appendPluginRecord !== 'function') return
    try {
      const agents = deps.ctx.get?.('agents')
      const session = agents?.get?.(childId)?.session
      if (!session) return
      ;(api.appendPluginRecord as (s: unknown, t: string, d: unknown) => number)(session, PERSONA_RECORD_TYPE, {
        prompt: spec.prompt,
        filter: spec.filter,
      })
    } catch (error) {
      deps.ctx.logger?.warn?.(`subagent "${childId}" persona record persistence failed (in-memory fallback kept): ${deps.message(error)}`)
    }
  }

  /**
   * 一次委派的启动阶段：串行只护住启动段（provider 挂载检查、预设注册、子会话创建），
   * 启动完成后子代理各自并行跑。
   */
  async function startRun(parentAgent: any, p: PersonaDoc, task: string, signal: AbortSignal | undefined, toolFilter?: ToolFilter | null, inherit?: boolean): Promise<{ childId: string; result: Promise<any> }> {
    const kind: ProviderKind = inherit === true ? 'fork' : 'spawn'
    const runtime = await ensureProvider(kind)
    const legacyFilter: ToolFilter | null = (p.tools?.length || p.toolsDeny?.length)
      ? { ...(p.tools?.length ? { allow: p.tools } : {}), ...(p.toolsDeny?.length ? { deny: p.toolsDeny } : {}) }
      : null
    const resolved = toolFilter === undefined ? legacyFilter : toolFilter
    const routeOptions = (p.provider || p.model || p.reasoningEffort)
      ? {
          agentOptions: {
            ...(p.provider ? { provider: p.provider } : {}),
            ...(p.model ? { model: p.model } : {}),
            ...(p.reasoningEffort ? { reasoningEffort: p.reasoningEffort as never } : {}),
          },
        }
      : {}

    const spec: PersonaRuntimeSpec = {
      prompt: renderPersonaPrompt(p),
      filter: resolved && (resolved.allow?.length || resolved.deny?.length) ? resolved : null,
    }
    const childId = 'tool-management-child-' + randomUUID()
    pendingSpecs.set(childId, spec)
    rememberSessionSpec(childId, spec)

    const request = {
      parent: parentAgent,
      prompt: [{ type: 'text', text: task }],
      ...routeOptions,
    }
    let agentPreset: string | undefined
    if (kind === 'spawn') {
      try {
        agentPreset = await ensurePersonaPreset(parentAgent, p)
      } catch (error) {
        pendingSpecs.delete(childId)
        throw error
      }
      Object.assign(request, { agentPreset })
    }

    const startSignal = signal ?? new AbortController().signal
    let activation: any
    try {
      activation = await runtime.startActivation({
        provider: kind,
        label: p.name,
        childId,
        signal: startSignal,
        // caller 投递：不往父会话塞“去 send_message”的指引、不发结算通知，结果由我们直接 await 返回。
        delivery: 'caller',
        ...request,
      })
    } catch (error) {
      pendingSpecs.delete(childId)
      throw error
    }
    const resolvedChildId = String(activation.childId ?? childId)
    // 首条 prompt 在 startActivation resolve 时已经入 inbox，全局 agent/created 监听已在 announce
    // 阶段挂载过 spec；这里再保险挂载一次（幂等由调用语义保证）并持久化到会话日志。
    await persistSpecToSession(resolvedChildId, spec)
    return { childId: resolvedChildId, result: activation.result }
  }

  async function finishNewRun(started: { childId: string; result: Promise<any> }): Promise<RunOutcome> {
    const result = await started.result
    const output = result?.output
    const text = textOfBlocks(output, 'text')
    const diagnostic = result?.diagnostic ? `\n\n[provider] ${String(result.diagnostic)}` : ''
    const stopReason = String(result?.stopReason ?? 'completed')
    // 不在跑完后 dispose：continuable 子会话由官方在空闲时回收运行时资源并保留持久会话。
    return {
      text: ((text || emptyResultNote(output, stopReason)) + diagnostic).slice(0, RESULT_MAX),
      runId: started.childId,
      stopReason,
    }
  }

  /** 同一子会话的追问串行执行，避免两次并发追问互相把对方的回复取走。 */
  const continueChains = new Map<string, Promise<unknown>>()

  async function continueRun(_parentAgent: any, childId: string, task: string, signal: AbortSignal | undefined): Promise<RunOutcome> {
    const runtime = await ensureProvider('spawn')
    if (typeof runtime.prompt !== 'function') throw new Error('ctx.subagents lacks prompt(): this host cannot continue subagent conversations')
    const signalObj = signal ?? new AbortController().signal
    const agentsService = deps.ctx.get?.('agents')
    let attachedAgent: any = agentsService?.get?.(childId)
    const beforeSeq: number | undefined = attachedAgent?.session && Number.isInteger(attachedAgent.session.seq)
      ? Number(attachedAgent.session.seq)
      : undefined

    const timeZone = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone } catch { return undefined } })()
    await ensurePresetForChild(childId)
    await runtime.prompt({
      requestId: randomUUID(),
      childSessionId: childId,
      delivery: 'queue',
      content: [{ type: 'text', text: task }],
      ...(timeZone ? { clientTimeZone: timeZone } : {}),
    }, signalObj)

    // prompt resolve 表示消息已被 inbox 受理（冷恢复场景此刻 handle 已建立）。
    if (!attachedAgent) {
      const deadline = Date.now() + 5000
      while (!attachedAgent && Date.now() < deadline) {
        attachedAgent = agentsService?.get?.(childId)
        if (!attachedAgent) await new Promise((r) => setTimeout(r, 50))
      }
    }
    if (!attachedAgent) {
      throw new Error(`continued subagent "${childId}" is not live in ctx.agents after prompt acceptance`)
    }
    if (typeof attachedAgent.whenIdle === 'function') {
      await attachedAgent.whenIdle()
    }

    const finalAssistantOutput = foldAssistantOutput
    let output: unknown[] = []
    try {
      const events = await attachedAgent.session?.readEvents?.()
      if (Array.isArray(events) && events.length) {
        const startOffset = findTurnStartIndex(events, beforeSeq, task)
        output = (finalAssistantOutput(events.slice(startOffset)) as any[]) ?? []
      }
    } catch { /* 下面走日志快照兜底 */ }
    if (!output.length && typeof attachedAgent.session?.snapshotEvents === 'function') {
      try {
        const events = attachedAgent.session.snapshotEvents()
        if (Array.isArray(events) && events.length) {
          output = (finalAssistantOutput(events.slice(findTurnStartIndex(events, beforeSeq, task))) as any[]) ?? []
        }
      } catch { /* ignore */ }
    }
    const text = textOfBlocks(output, 'text')
    const reasoning = textOfBlocks(output, 'reasoning')
    // stopReason 尽量取自本轮最后一条 turn/end（区分 completed / max-tokens / aborted / error）。
    let stopReason = 'completed'
    let diagnostic = ''
    try {
      const events = await attachedAgent.session?.readEvents?.()
      if (Array.isArray(events)) {
        for (let i = events.length - 1; i >= findTurnStartIndex(events, beforeSeq, task); i--) {
          if (events[i]?.type === 'turn/end') {
            const reason = events[i].data?.reason
            const kind = typeof reason === 'string' ? reason : (reason?.kind ?? reason?.type ?? 'completed')
            stopReason = String(kind)
            if (stopReason === 'error' && reason?.error?.code) diagnostic = '\n\n[provider] ' + String(reason.error.code)
            break
          }
        }
      }
    } catch { /* 读不到时按 completed */ }
    const fallback = reasoning ? '(the subagent returned no text — only reasoning)' : emptyResultNote(output, stopReason)
    const finalBody = (text || fallback) + diagnostic
    return { text: finalBody.slice(0, RESULT_MAX), runId: childId, stopReason }
  }

  /** 定位本轮开始位置：优先投递前会话末尾序号，其次最后一个匹配本轮文本的用户消息。 */
  function findTurnStartIndex(events: any[], beforeSeq: number | undefined, taskText: string): number {
    if (beforeSeq !== undefined) {
      const idx = events.findIndex((e) => e && Number(e.seq) >= beforeSeq)
      if (idx >= 0) return idx
    }
    const head = taskText.trim().slice(0, 40)
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i]
      if (!e || e.type !== 'user/message') continue
      if (!head) return i
      const msg = e.data?.message ?? e.data
      const content = msg?.content
      const text = textOfBlocks(content, 'text')
      if (!text || text.includes(head)) return i
    }
    return 0
  }

  /**
   * 与官方 `AssistantOutputFold`（`@deepseek-ai/dsh-subagent`）同口径的纯函数：取最后一条非空
   * assistant 消息内容，没有时回退累计的流式 text 块。本地实现避免新增 peer 依赖。
   */
  function foldAssistantOutput(events: readonly any[]): readonly any[] | undefined {
    let message: any[] | undefined
    const partial: string[] = []
    for (const event of events) {
      if (!event || typeof event.type !== 'string') continue
      if (event.type === 'assistant/message') {
        const content = event.data?.message?.content
        if (Array.isArray(content) && content.length > 0) {
          message = content
          partial.length = 0
        }
      }
      if (event.type === 'assistant/message' || event.type === 'assistant/attempt') {
        try {
          const text = joinAssistantStreamText(event.data?.stream ?? [])
          if (message === undefined && typeof text === 'string' && text.length > 0) partial.push(text)
        } catch { /* 畸形 stream 忽略，不影响正文消息 */ }
      }
    }
    if (message !== undefined) return message
    const text = partial.join('')
    return text.length > 0 ? [{ type: 'text', text }] : undefined
  }

  // 启动串行、等待重叠：同一时刻至多一次**启动**在途，启动完之后子代理们各自跑各自的。
  let chain: Promise<unknown> = Promise.resolve()
  const runSerial = (parentAgent: any, p: PersonaDoc, task: string, signal: AbortSignal | undefined, toolFilter?: ToolFilter | null, inherit?: boolean): Promise<RunOutcome> => {
    const start = () => startRun(parentAgent, p, task, signal, toolFilter, inherit)
    const started = chain.then(start, start)
    chain = started.then(() => undefined, () => undefined)
    return started.then(finishNewRun)
  }

  const continueSerial = (parentAgent: any, childId: string, task: string, signal: AbortSignal | undefined): Promise<RunOutcome> => {
    const key = String(childId)
    const prev = continueChains.get(key) ?? Promise.resolve()
    const run = prev.then(
      () => continueRun(parentAgent, key, task, signal),
      () => continueRun(parentAgent, key, task, signal),
    )
    const settled = run.then(() => undefined, () => undefined)
    continueChains.set(key, settled)
    void settled.then(() => {
      if (continueChains.get(key) === settled) continueChains.delete(key)
    })
    return run
  }

  return {
    PROVIDER_PACKAGES, providerMounts, hasProvider, ensureProvider,
    runOnce: (parentAgent: any, p: PersonaDoc, task: string, signal: AbortSignal | undefined, toolFilter?: ToolFilter | null, inherit?: boolean) =>
      runSerial(parentAgent, p, task, signal, toolFilter, inherit),
    runSerial, continueSerial, warmPresets,
  }
}
