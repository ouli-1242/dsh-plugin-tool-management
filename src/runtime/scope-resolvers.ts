// 会话作用域解析：作用域键、会话层四层并值、提示词基线与会话级资源视图。
// 所有读取都走 scopeStore / intentStore 的缓存快照；写入与对账由调用方负责。
import type { createMemoriesService } from '../memories/service.js'
import type { MemoryScopeOverride, PromptScopeOverride } from '../memories/service.js'
import type { SceneArchive } from '../memories/archive.js'
import { promptBaselineDiffers } from '../memories/prompt-layer.js'
import type { ScopeSessionRow } from '../ops/scope.js'
import type { IntentStore } from '../scope/intent-store.js'
import { effectiveLayerOf, intentOf, resolveResource } from '../scope/intent.js'
import { rememberSessionCwd, scopeKeyOfAgent, scopeKeyOfIdSync, sessionIdOf, sessionIdentityOf } from '../scope/resolve.js'
import {
  clampPromptBaseline,
  hasPromptOverride,
  promptBaselineOf,
  promptOverrideOf,
  sessionScenePinOf,
  type ScopeFlagDomain,
  type SessionScope,
} from '../scope/scope-overrides.js'
import type { ScopeStore } from '../scope/store.js'
import { isWorkspaceScopeKey } from '../scope/workspace-key.js'

/** 会话作用域解析的依赖：两份侧车存储、惰性记忆服务与租约快照。 */
export interface ScopeResolverDeps {
  scopeStore: ScopeStore
  intentStore: IntentStore
  scopeSessionRows(): Promise<ScopeSessionRow[]>
  /** 记忆服务在装配更晚处创建，按需取值避免初始化顺序耦合。 */
  memories(): ReturnType<typeof createMemoriesService>
  skillLeases(): ReadonlyMap<string, readonly string[]>
  sourceLeases(): ReadonlyMap<string, readonly string[]>
}

/** 会话作用域解析面。 */
export interface ScopeResolvers {
  scopeMode(): ReturnType<ScopeStore['modeSync']>
  scopeKeyForAgent(agent: unknown): string | null
  scopeKeyForIdSync(id: string): string
  scopeKeyForId(id: string): Promise<string>
  sceneArchiveOfSession(scope: SessionScope | undefined): SceneArchive | undefined
  flagResolverOfSession(sessionId: string | null, domain: ScopeFlagDomain): ((key: string) => boolean | undefined) | undefined
  flagResolverOfAgent(agent: unknown, domain: ScopeFlagDomain): ((key: string) => boolean | undefined) | undefined
  layerKeyOfAgent(agent: unknown): string
  memoryScopeOfSession(sessionId: string): MemoryScopeOverride | undefined
  memoryScopeOf(agent: unknown): MemoryScopeOverride | undefined
  persistPromptBaseline(sessionId: string, text: string): void
  ensurePromptBaseline(sessionId: string): string | undefined
  promptBaselineDivergedOf(agent: unknown): boolean
  promptScopeOf(agent: unknown): PromptScopeOverride | undefined
  promptOverrideActiveOf(agent: unknown): boolean
  promptScopeOfSession(sessionId: string): PromptScopeOverride | undefined
  mcpServerViewOf(sessionId: string | null, serverName: string): ReturnType<typeof resolveResource>
  skillSourceViewOf(sessionId: string | null, rootKey: string): ReturnType<typeof resolveResource>
  skillViewOf(sessionId: string | null, key: string): ReturnType<typeof resolveResource>
  skillCatalogHasForeignLease(agent: unknown): boolean
}

/** 创建会话作用域解析函数组。 */
export function createScopeResolvers(deps: ScopeResolverDeps): ScopeResolvers {
  const { scopeStore, intentStore } = deps
  const memories = () => deps.memories()
// ── 作用域键解析────────────────────────────────────────────────
//
// 会话模式 = 会话 id；工作区模式 = `ws:<cwd>`。注入 / 守卫 / 工具表 / 提示词这些热路径
// （同步）用 agent 自带 / 记忆下来的 cwd；ops 入口拿到的可能是真实 sessionId（斜杠菜单）
// 或工作区键（面板），异步那一路查一次会话清单补齐。
/** 当前隔离粒度（同步；侧车缓存未加载时按 session）。 */
const scopeMode = () => scopeStore.modeSync()
/** agent → 作用域键。 */
const scopeKeyForAgent = (agent: unknown): string | null => scopeKeyOfAgent(agent, scopeMode())
/** 会话 id / 作用域键 → 作用域键（同步；冷会话 cwd 未知时原样退回会话键）。 */
const scopeKeyForIdSync = (id: string): string => scopeKeyOfIdSync(id, scopeMode())
/** 会话 id / 作用域键 → 作用域键（异步；cwd 未知时查一次会话清单并记住）。 */
async function scopeKeyForId(id: string): Promise<string> {
  if (id === '' || scopeMode() !== 'workspace' || isWorkspaceScopeKey(id)) return id
  const sync = scopeKeyForIdSync(id)
  if (sync !== id) return sync
  try {
    const rows = await deps.scopeSessionRows()
    const row = rows.find((item) => item.id === id)
    if (row !== undefined && row.cwd) {
      rememberSessionCwd(id, row.cwd)
      return scopeKeyForIdSync(id)
    }
  } catch { /* 清单读不到 → 回退会话键（宁可少共享，不串工作区） */ }
  return id
}

// ── 会话层解析：四层并值的唯一出处 ─────────────────────────────
//
//   行情的四层：会话覆盖 → 场景层（在场景模式时按档案实时算）→ 基线（脱离时）→ 全局。
//   前两层 + 基线在这里收口（`flagResolverOfSession` / `layeredFlag`），全局由各消费方
//   （各域自己的 op / 目录）照旧兜底 —— 所以消费方拿到的签名统一是
//   `(key) => boolean | undefined`，`undefined` = "这一层没话说，去问全局"。
//
//   为什么做成解析器而不是合并好的表：键全集在各消费方手里（技能清单 / 服务器行 /
//   人设清单），在这里攒一份全集等于把"哪些算存在"抄第二遍。
/** 某个会话进入的场景档案（同步；没进场景 / 档案读不到 → undefined）。 */
function sceneArchiveOfSession(scope: SessionScope | undefined): SceneArchive | undefined {
  if (scope?.scene === undefined) return undefined
  return memories().sceneArchiveOf(scope.scene)
}
/**
 * 某个会话某一格的**有效层**解析器（覆盖 → 场景层 → 基线）。没有任何一层时返回
 * `undefined` —— 快路径：调用方全按全局算，一个字节都不改。
 *
 * 必须带上显式覆盖：调用方（技能目录 / 人设目录 / 快捷提示词 / 列表工具）拿到的是
 * "这一格在本会话里是什么"，不是"覆盖之下的那一层"。少了它，会话里拨的开关只在
 * `effectiveDiff`（界面画勾）里生效，注入与工具看到的仍是下层值。
 */
function flagResolverOfSession(sessionId: string | null, domain: ScopeFlagDomain): ((key: string) => boolean | undefined) | undefined {
  if (sessionId === null) return undefined
  const scope = scopeStore.scopeOfSync(scopeKeyForIdSync(sessionId))
  if (scope === undefined) return undefined
  if (scope.scene === undefined && scope.detached !== true && scope[domain] === undefined) return undefined
  const archive = sceneArchiveOfSession(scope)
  return (key: string) => effectiveLayerOf(scope, archive, domain, key)
}
/** 按 agent 取（注入侧专用）。 */
function flagResolverOfAgent(agent: unknown, domain: ScopeFlagDomain): ((key: string) => boolean | undefined) | undefined {
  return flagResolverOfSession(scopeKeyForAgent(agent), domain)
}
/**
 * 本会话的**层指纹**（覆盖 + 进入的场景档案 + 意图代次）。注入目录的渲染缓存键吃它 ——
 * 少了它，同一个会话拨过开关之后目录不会重算（键里只有 sessionId 是不够的）；意图代次
 * 则覆盖"没有会话层、但全局意图改了"的那一半（技能来源的可见性依赖它）。
 */
function layerKeyOfAgent(agent: unknown): string {
  const rev = 'i' + intentStore.revision()
  const sessionId = scopeKeyForAgent(agent)
  if (sessionId === null) return rev
  const scope = scopeStore.scopeOfSync(sessionId)
  if (scope === undefined) return rev
  return JSON.stringify([scope, sceneArchiveOfSession(scope) ?? null, rev])
}

/**
 * 某个会话的记忆域覆盖（带层语义）。**唯一**的一处转换：侧车形状 →
 * 记忆域要的那两项。
 *
 * 两个入口都走它 —— 注入域（同步，`text(agent)` 契约）与 `rules-list`（按 sessionId）。
 * 分开写两份转换就是给"注入看到 A、界面看到 B"留机会，而那种症状没有任何报错。
 *
 * 记忆**不走场景层**（档案里"哪些记忆进"由场景名 + 逐条开关决定，见 scope-overrides.ts
 * 文件头），但基线要铺（脱离时 = 创建时的逐条开关）。场景名走 `sessionScenePinOf`：
 * 进入的场景 → 基线里的场景（脱离时）→ 跟随全局。基线里记的是"创建时没有场景"时
 * 必须传 `null`（钉住没有场景），不能折成 undefined 去跟随**后来**才启用的全局场景。
 */
const memoryScopeOfSession = (sessionId: string): MemoryScopeOverride | undefined => {
  // 工作区模式下，面板 / 斜杠菜单给的真实 sessionId 先折成作用域键（同步；cwd 见过才算）。
  const scopeId = scopeKeyForIdSync(sessionId)
  const scope = scopeStore.scopeOfSync(scopeId)
  if (scope === undefined) return undefined
  const scene = sessionScenePinOf(scope)
  const base = scope.detached === true ? scope.baseline?.flags?.memory : undefined
  const memory = base === undefined ? scope.memory : { ...base, ...(scope.memory ?? {}) }
  return {
    sessionId: scopeId,
    ...(scene === undefined ? {} : { scene }),
    ...(memory === undefined ? {} : { memory }),
  }
}

/**
 * 注入侧取本会话的记忆覆盖：**同步**，因为注入域的 `text(agent)` 是同步契约。
 * 取不到会话 id → `undefined` = 跟随全局（风险表最后一条）。
 */
function memoryScopeOf(agent: unknown): MemoryScopeOverride | undefined {
  const sessionId = scopeKeyForAgent(agent)
  return sessionId === null ? undefined : memoryScopeOfSession(sessionId)
}

/**
 * 提示词冻结快照：**首见捕获**，内存先生效、异步落侧车。
 *
 * 为什么在注入器里捕获：插件拿不到宿主「会话创建」事件，只能在第一次看见这个会话时
 * 取当前 `~/.dsh/AGENTS.md`。对还没有快照的老会话，等价于「从现在起冻结」。
 *
 * 两处状态：
 *   - 侧车 `prompt.baseline` 是持久的那一份（跨重启、归档恢复都在）；
 *   - `pendingPromptBaselines` 是「已捕获但落盘还没成功」的那一份 —— 写盘失败不能让
 *     本进程里的冻结失效（失败只意味着重启后会重新捕获）。写成功就删掉。
 *
 * 捕获本身**不读用户覆盖**：不管这个会话有没有 content / presetId，快照都要落，
 * 否则用户清掉覆盖的那一刻会解冻到当时的全局文件（不是会话创建时的基线）。
 */
const pendingPromptBaselines = new Map<string, string>()
function persistPromptBaseline(sessionId: string, text: string): void {
  void scopeStore.mutate(sessionId, (cur) => {
    // 锁内再判一次：并发 / 上一个进程可能已经写过，绝不覆盖已有快照。
    if (cur?.prompt?.baseline !== undefined) return cur
    return {
      ...(cur === undefined ? {} : cur),
      prompt: { ...(cur?.prompt === undefined ? {} : cur.prompt), baseline: text },
    }
  }).then((res) => {
    if (res.ok) pendingPromptBaselines.delete(sessionId)
    // 失败不报警：下一轮注入会拿着 pending 再试；本进程内冻结照旧生效。
  }).catch(() => { /* 同上 */ })
}
/**
 * 取本会话的冻结快照；没有就**现在捕获**一份。`undefined` = 读文件失败（这一轮不捕获，
 * 注入退化为当前文件）。
 */
function ensurePromptBaseline(sessionId: string): string | undefined {
  // 工作区模式下把真实 sessionId 折成作用域键：冻结快照按工作区存，工作区里第一个
  // 被注入的会话负责捕获。已经是 ws: 键的原样通过。
  const scopeId = scopeKeyForIdSync(sessionId)
  // 全局粒度 = 没有会话层，也就没有"这个会话出生时的 AGENTS.md"这回事：一个空键
  // 什么都存不下（`mutate('')` 会被合法键检查拒掉），继续往下走就是每轮一次注定
  // 失败的写盘。返回 undefined = 这一轮不冻结，与"读文件失败"同一条降级。
  if (scopeId === '') return undefined
  const stored = promptBaselineOf(scopeStore.scopeOfSync(scopeId))
  if (stored !== undefined) return stored
  const pending = pendingPromptBaselines.get(scopeId)
  if (pending !== undefined) {
    // 上次落盘没成功 → 再排一次（成功后从 pending 删除）。
    persistPromptBaseline(scopeId, pending)
    return pending
  }
  let text: string
  try { text = clampPromptBaseline(memories().promptBaselineText()) } catch { return undefined }
  pendingPromptBaselines.set(scopeId, text)
  persistPromptBaseline(scopeId, text)
  return text
}
/**
 * 注入侧判据：本会话的快照与当前 `~/.dsh/AGENTS.md` 是否不一致（同步）。
 *
 * 首见那一轮先捕获、按「无差异」返回（快照就是这一版，官方照送）。之后文件怎么改，
 * 本会话都判有差异 → 拦官方、由插件送快照链。读文件失败按「无差异」处理 ——
 * 宁可让官方照旧、也不能在这一轮把两份都拦掉。
 */
function promptBaselineDivergedOf(agent: unknown): boolean {
  const sessionId = scopeKeyForAgent(agent)
  if (sessionId === null) return false
  const baseline = ensurePromptBaseline(sessionId)
  let current: string
  try { current = memories().promptBaselineText() } catch { return false }
  return promptBaselineDiffers(baseline, current)
}

/**
 * 注入侧取本会话的提示词作用域：`cwd` 定位项目指令链、`scene` 是生效场景
 * `override` 是会话级提示词覆盖、`baseline` 是冻结快照（第三轮）。
 *
 * 提示词**接管官方那条 AGENTS.md** 的三种情形：有覆盖、快照与当前文件不一致、本插件
 * 此前已为该会话送过提示词（接管持续）。接管时拦下 `agent-instructions`（仅本会话），
 * 由插件送用户级整份；首份带「Supersedes …」把已进历史的官方那份压下去。无接管时维持
 * 原口径：官方在送就让位（见 domain 注释）。
 *
 * 取不到会话 → `undefined`（= 不带项目链）。
 */
function promptScopeOf(agent: unknown): PromptScopeOverride | undefined {
  const identity = sessionIdentityOf(agent)
  if (identity === null) return undefined
  // 子代理 / 侧聊继承所属用户会话的提示词作用域；工作区模式下再折到工作区键。
  // cwd 仍用会话自己的 —— 项目指令链按它所在的工作目录往上找，与父会话通常相同。
  //
  // `null` = 全局粒度（没有会话层），**不能**退回 `identity.sessionId`：切到「全部全局」
  // 之后侧车里那些旧会话记录仍然留着（`switchMode` 刻意保留，切回「按对话」还要用），
  // 退回它等于让它们继续生效 —— 同一个全局设置下，这个对话按它当年钉的场景 / 覆盖走、
  // 别的对话按全局走。判定侧（`promptOverrideActiveOf` / `promptBaselineDivergedOf`）
  // 在 `null` 时一律按"没有覆盖"算，这里若还读旧记录，两边就自相矛盾：判定说不接管，
  // 正文却是按覆盖算出来的。
  const key = scopeKeyForAgent(agent)
  const scope = key === null ? undefined : scopeStore.scopeOfSync(key)
  const scene = sessionScenePinOf(scope)
  const override = promptOverrideOf(scope)
  // 首见捕获也在这里兜一次：`promptBaselineDiverged` 与域取数各自独立，
  // 任何一个先跑到都能保证快照落下来。（`key === null` 时不捕获：全局档没有
  // "这个对话出生时的 AGENTS.md"这回事，见 `ensurePromptBaseline`。）
  const baseline = key === null ? undefined : ensurePromptBaseline(key)
  if (identity.cwd === undefined && scene === undefined && override === undefined && baseline === undefined) return undefined
  return {
    ...(identity.cwd === undefined ? {} : { cwd: identity.cwd }),
    ...(scene === undefined ? {} : { scene }),
    ...(override === undefined ? {} : { override }),
    ...(baseline === undefined ? {} : { baseline }),
  }
}

/** 本会话有没有**用户写的**提示词覆盖（注入侧同步判据：拦官方 kind / 决定 replacing）。 */
function promptOverrideActiveOf(agent: unknown): boolean {
  const sessionId = scopeKeyForAgent(agent)
  return sessionId === null ? false : hasPromptOverride(scopeStore.scopeOfSync(sessionId))
}

/**
 * 按会话 id 取提示词作用域（`scope-get` 的编辑预填用）。
 *
 * 没有 agent，取不到 `cwd` —— 预填的是**用户级那一槽**（会话覆盖 / 场景预设 / 快照），
 * 项目指令链本来就不在这里编辑，不影响写回（写回只存用户级正文）。
 * 快照用侧车那份 / 内存里待落盘的那份，**不在这里新捕获**（界面读不该改状态）。
 */
function promptScopeOfSession(sessionId: string): PromptScopeOverride | undefined {
  const scopeId = scopeKeyForIdSync(sessionId)
  const scope = scopeStore.scopeOfSync(scopeId)
  const scene = sessionScenePinOf(scope)
  const override = promptOverrideOf(scope)
  const baseline = promptBaselineOf(scope) ?? pendingPromptBaselines.get(scopeId)
  if (scene === undefined && override === undefined && baseline === undefined) return undefined
  return {
    ...(scene === undefined ? {} : { scene }),
    ...(override === undefined ? {} : { override }),
    ...(baseline === undefined ? {} : { baseline }),
  }
}

/**
 * 某台 MCP 服务器在某个会话里的解析：**注入段 / 工具表 / 执行守卫三处同源**。
 *
 *   有效层（覆盖 → 场景层 → 基线）→ 全局意图（on / off / blocked）→ 运行态兜底。
 *
 * `visible === undefined` 只在"意图还没落盘、会话层也没话说"时出现（升级首轮 / 新服务器），
 * 调用方按运行态处理。`claim` = 全局意图不是 on，但这个会话要它（租约的来源）。
 */
function mcpServerViewOf(sessionId: string | null, serverName: string): ReturnType<typeof resolveResource> {
  const intent = intentOf(intentStore.snapshot(), 'mcp', serverName)
  const scope = sessionId === null ? undefined : scopeStore.scopeOfSync(scopeKeyForIdSync(sessionId))
  const archive = sceneArchiveOfSession(scope)
  const lower = effectiveLayerOf(scope, archive, 'mcp', serverName)
  return resolveResource(intent, lower)
}

/** 某个技能来源在某个会话里的解析（与 `mcpServerViewOf` 同一套判据）。 */
function skillSourceViewOf(sessionId: string | null, rootKey: string): ReturnType<typeof resolveResource> {
  const intent = intentOf(intentStore.snapshot(), 'skillSources', rootKey)
  const scope = sessionId === null ? undefined : scopeStore.scopeOfSync(scopeKeyForIdSync(sessionId))
  const archive = sceneArchiveOfSession(scope)
  const lower = effectiveLayerOf(scope, archive, 'skillSources', rootKey)
  return resolveResource(intent, lower)
}

/**
 * 单条技能在某个会话里的解析（与来源 / 服务器同一套判据）。
 *
 * 为什么单条技能也要走意图：那张策略表是**机器级**的，租约把它拉起来之后
 * `skill-state` 回的是运行态，直接读就等于"某个对话开了一条技能，别的对话也看得见"
 * —— 与服务器那格修过的串味同一条路径。`visible === undefined`（没有意图、会话层也没
 * 说话）时调用方按运行态兜底。
 */
function skillViewOf(sessionId: string | null, key: string): ReturnType<typeof resolveResource> {
  const intent = intentOf(intentStore.snapshot(), 'skills', key)
  const scope = sessionId === null ? undefined : scopeStore.scopeOfSync(scopeKeyForIdSync(sessionId))
  const archive = sceneArchiveOfSession(scope)
  const lower = effectiveLayerOf(scope, archive, 'skills', key)
  return resolveResource(intent, lower)
}

/**
 * 此刻是否有技能 / 来源**只靠别的会话的租约**在跑（同步）。
 *
 * 为什么需要它：拦官方技能目录的判据本来是 `skillCatalog.delta()`，而那份差异要读
 * **本会话的目录数据** —— 它是异步取的（`skill-state` 冷启实测 3.4s），新对话第一轮
 * 常常还没到，于是差异算成空、官方那份照旧到达模型。官方那份列的是**运行态**，其中就
 * 包含别的会话靠租约开着的技能 —— 用户实测：新建一个对话、什么都没设置，上下文里却出现
 * 了别的对话开的三条技能。租约表是对账器维护的同步视图，判"这个会话该不该看到官方那份"
 * 不需要等目录数据。
 *
 * 认领者名单里放的是**真实会话 id**（清单读不到时才退成作用域键），所以两个都比对。
 * 本会话自己认领的那条不算差异：官方列出它来对这个会话也是对的。
 */
function skillCatalogHasForeignLease(agent: unknown): boolean {
  const mine: string[] = []
  const sid = sessionIdOf(agent)
  if (sid !== null) mine.push(sid)
  const scopeKey = scopeKeyForAgent(agent)
  if (scopeKey !== null && !mine.includes(scopeKey)) mine.push(scopeKey)
  if (mine.length === 0) return false
  const claimedByMe = (list: readonly string[]): boolean => list.some((id) => mine.includes(id))
  for (const list of deps.skillLeases().values()) if (!claimedByMe(list)) return true
  for (const list of deps.sourceLeases().values()) if (!claimedByMe(list)) return true
  return false
}
  return {
    scopeMode, scopeKeyForAgent, scopeKeyForIdSync, scopeKeyForId,
    sceneArchiveOfSession, flagResolverOfSession, flagResolverOfAgent, layerKeyOfAgent,
    memoryScopeOfSession, memoryScopeOf,
    persistPromptBaseline, ensurePromptBaseline, promptBaselineDivergedOf,
    promptScopeOf, promptOverrideActiveOf, promptScopeOfSession,
    mcpServerViewOf, skillSourceViewOf, skillViewOf, skillCatalogHasForeignLease,
  }
}
