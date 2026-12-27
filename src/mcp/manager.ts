// MCP 管理域 —— 侧车读写（备注 / 设置 / 停用表）+ 补丁文件行编辑 + 17 个 op 的实现。
//
// 为什么单独一个文件：这 1300 行只做一件事 —— 把「MCP 配置」翻译成补丁文件的改动与
// 界面看到的一份状态。它此前夹在注入通道、令牌门禁与场景档案之间，改一处要在 4000 行里穿行。
//
// 边界（两处刻意保留在 index.ts）：
//   * \`pluginVersion\` —— 通用 op，与 MCP 无关；
//   * \`readJsonFile\` / \`writeJsonFile\` —— 通用侧车 JSON 读写，注入设置也在用，
//     所以留在 index.ts 并经 deps 传进来，避免为两个 6 行函数再造一层。
//
// **反向依赖**（本文件被外部调用，共 12 个出口，见 McpManager）：
// 注入通道要 \`mcpmRowsWithNotes(false)\`（打码后那份）、场景档案引擎要读写停用表与备注、
// 工具门禁要读 TTL 缓存判断某工具是否被停用、审批策略要读插件设置。
// 这些以前靠闭包隐式共享，现在全部经返回的 McpManager 显式暴露 —— 谁用了什么一眼可见。
//
// **正向依赖**（本文件调用外部）：补丁行解析用 ./patch-yaml.ts、打码判据用 ./secret-guard.ts，
// 其余 14 项（ensurePaths / withWriteLock / readPatch / pluginInventory / memoriesService 等）
// 由 deps 显式传入。

import { countEnabledTools, isToolDisabledIn, normalizeKnownTools, type KnownMcpTool } from './known-tools.js'
import { createMcpConfigTransfer, parseArgs, parseKv } from './config-transfer.js'
import { clearRuntimeNote, noteRuntime } from '../compat/runtime-notes.js'

import { MCP_CLIENT_MODULE, MCP_TOOL_PREFIX, ambiguousServerNames, looksLikeMcpPrefixDrift, serverNameCandidates, splitMcpToolName, toolSchemasOf } from '../host-names.js'
import { hubPath } from '../hub.js'
import { renameMcpServerInArchives } from '../memories/archive.js'
import type { CatalogCaps } from '../context-inject.js'
import { stampConflict, stampOfText } from '../stale-write.js'
import {
  cloneDisabledTools,
  emptyDisabledTools,
  isUnsafeKey,
  type DisabledToolsIssue,
  type DisabledToolsRead,
  type JsonFileRead,
} from './disabled-tools.js'
import { planOverrideCompaction } from './override-blocks.js'
import { createMcpStateCatalog, type McpStateCatalog } from './state-section.js'
import { createToolVisibility } from './tool-visibility.js'
import {
  appendBlock, buildDisableBlock, buildInsertBlock, insertEntryIds, parseRows, removeEntryAll, removeMarked,
  spliceRanges, splitLines, type ManagedRow,
} from './patch-yaml.js'
import { describeMaskedOutcome, maskSecretValue, maskUrlQuery, maskedKeysIn, missingSecretKeys, resolveMaskedKv, resolveMaskedUrl } from './secret-guard.js'
import { clearMcpRestartMarker, writeMcpRestartMarker } from './restart-marker.js'
import {
  OFFICIAL_MANAGER_SOURCE,
  OFFICIAL_ROW_SOURCE,
  buildOfficialEntry,
  fieldsOfOfficialConfig,
  officialManagerRowId,
  type OfficialMcpBridge,
  type OfficialMcpSnapshot,
  type OfficialServerRow,
} from './official.js'
export { countEnabledTools, isToolDisabledIn, normalizeKnownTools } from './known-tools.js'
export type { KnownMcpTool } from './known-tools.js'

/** 本文件需要的外部能力（全部显式传入，不再靠闭包捕获）。 */
export interface McpManagerDeps {
  /** 通用侧车 JSON 读写（注入设置也在用，所以留在 index.ts）。 */
  readJsonFile(abs: string): Promise<any>
  /** 严格读：区分 ENOENT / 解析失败 / IO 失败，不调 ensurePaths。 */
  readJsonFileStrict(abs: string): Promise<JsonFileRead>
  writeJsonFile(abs: string, data: any): Promise<void>
  /** 确保 hub 目录存在（写盘前调用）。 */
  ensurePaths(): Promise<any>
  /** 全局写锁：补丁与侧车的写都在它下面串行。 */
  withWriteLock<T>(fn: () => Promise<T>): Promise<T>
  /** 错误 → 文案（与全仓同源）。 */
  message(e: unknown): string
  /** 宿主 tools 服务（读 live schema）。 */
  tools: ToolsService
  /** 宿主 pluginInventory 服务（枚举 loader 条目）。 */
  pluginInventory: PluginInventoryService | undefined
  /** 定时等待（ctx.timeout）；重启轮询用。 */
  wait(ms: number): Promise<void>
  /** 宿主设置（toolDescriptionMaxLength 等）。 */
  settings: any
  /**
   * 「模型工具表」关掉的本插件工具（同步快照，读 TTL 缓存）。
   *
   * 为什么由 MCP 域代管这一份名单：官方 `tools.restrict()` 是**每个 agent scope 一层限制**，
   * 两处各调一次会互相覆盖（后一层把前一层顶掉）。而停用工具的可见性只在这一个地方算，
   * 所以两边的名字在这里合并成一次 restrict —— 单向依赖：本文件不知道工具表设置长什么样，
   * 只拿到一串名字。
   */
  pluginHiddenTools?(): string[]
  /**
   * 这个名字是不是本插件注册的工具（注册事实判据，不是前缀枚举）。
   *
   * 透给可见性模块做观测日志：工具表只该管自家那批，deny 名单里出现别的东西
   * 意味着有别的东西混进来了。缺省（未给）时不判，日志少打一行。
   */
  isPluginToolName?(name: string): boolean
  /**
   * 「有官方等价物在场就让位」那半边：按 **agent** 算的额外 hide 名单（异步，读该 agent 的
   * 预设事实 / 观察它 scope 里解析得到什么）。
   *
   * 为什么与 `pluginHiddenTools` 分开：那是用户全局关掉的（一份名单给所有 agent），这是
   * 逐 agent 不同的判断 —— 而本文件不知道哪些工具与官方重复，只负责把两串名字并成该
   * agent 的那一层限制。判错的方向也相反：全局名单来自用户的明确动作，这份是推断出来的，
   * 所以调用方约定**拿不准就返回空**（宁可多花 token，也不让模型少一条路）。
   */
  carrierHiddenTools?(agent: unknown): string[] | Promise<string[]>
  /**
   * 本会话的 MCP 可见性覆盖：在**此刻注册着的**工具全名上算出的两个名单。
   *
   *   · `deny`  —— 本会话关掉的（会话覆盖 / 场景层"没勾" / 基线的都算），在全局名单之外追加；
   *   · `allow` —— 本会话开着的（显式拨开 / 场景层"勾了"），从全局名单里**减去** ——
   *     本会话能把全局停用表关着的工具重新拿出来看、拿出来用，而全局一个字不动。
   *
   * 与 `carrierHiddenTools` 分开的理由同上：那是"官方在场就让位"的推断，这是明确动作。
   * 取不到会话 / 没有任何一层时返回空（= 跟随全局）。
   *
   * @param registered 这一轮已枚举的注册工具名全集 —— 由可见性模块传进来，一轮只枚举一次；
   *   调用方不必（也不该）自己再 `getAll()` 一遍。
   */
  sessionMcpOverlay?(agent: unknown, registered: ReadonlySet<string>): Promise<{ allow?: readonly string[]; deny?: readonly string[] }>
  /**
   * 本会话的**模型工具表**覆盖：本对话自己的整份关停名单相对全局的差异。
   * `allow` = 本对话重新打开、`deny` = 本对话关掉；与 `sessionMcpOverlay` 合进同一层 restrict。
   */
  sessionToolTableOverlay?(agent: unknown): { allow?: readonly string[]; deny?: readonly string[] } | Promise<{ allow?: readonly string[]; deny?: readonly string[] }>
  /**
   * 某台服务器在本会话里是不是**隐藏**的（同步）：状态段与 `mcp_manager_list` 逐行问它 ——
   * 它们手里都有完整的服务器清单（行数组），逐行判定不需要另建一份"全集"。
   */
  sessionHiddenServer?(agent: unknown, serverName: string): boolean
  /**
   * 逐工具的本会话判定：状态段用它把「本会话把这台服务器的工具全关了」标成
   * muted，而不是继续报可用。按 agent 建一次快照，返回的函数逐工具调用。
   */
  sessionToolVerdictFor?(agent?: unknown): (serverName: string, tool: string) => 'allow' | 'deny' | undefined
  /** 读补丁文件原文。 */
  readPatch(abs: string): Promise<string>
  /** 写补丁文件（原子替换；写门禁已在 op 层判定）。 */
  writePatch(abs: string, content: string): Promise<void>
  /**
   * `mcp_manager_list` **在这个 agent 手里**吗（状态段尾句那句"用 X 查"的前提）。
   *
   * 判据由 index.ts 的 `toolVisibleFor` 提供（兼容页开关 + 人设 `toolsDeny`），与技能 / 子智能体
   * 两个目录同一份 —— 见 `skills/catalog.ts` 里 `listToolVisible` 的注释。缺席时按"在手里"算。
   */
  listToolVisible?(agent?: unknown): boolean
  /** 控制面工具（`tool_manager_switch`）在这个 agent 手里吗：尾句中间档（指自举）的前提。同一份判据；缺席按"在手里"算。 */
  controlVisible?(agent?: unknown): boolean
  /** 状态段条数上限的设置来源（`catalogCaps.mcp`；缺席 = 出厂值 50）。 */
  catalogCaps?(): CatalogCaps
  /** 记忆服务：mcpm-edit 要把停用表写进当前模式的快照；mcpm-remove 清场景引用时用它避开被锁场景。 */
  memoriesService: {
    readArchiveSlice(): Promise<any>
    patchIndex(slice: any): Promise<any>
    /** 场景锁定态（场景名 → 是否被锁）；缺席（旧装配）时按"没有场景被锁"处理。 */
    sceneLocks?(): Promise<Record<string, boolean>>
  }
  /**
   * 改名成功后迁移按 serverName 键的会话 / 工作区覆盖与全局意图（侧车归 scope 域）。
   * 缺席时只迁移补丁、停用表与场景档案（旧装配）。
   */
  renameScopedServer?(from: string, to: string): Promise<void>
  /** 删台成功后清掉按 serverName 键的会话 / 工作区覆盖与全局意图。 */
  forgetScopedServer?(serverName: string): Promise<void>
  /** 本次插件启动的 id（BOOT_ID）。重启标记用它区分「同一轮启动的重放」与「上一个进程」。 */
  bootId(): string
  /** 官方 MCP 服务桥（服务在场时双向读写；缺席时只走旧补丁路径）。 */
  officialMcp?: OfficialMcpBridge
}

/** 本文件对外暴露的出口（12 项）。 */
export interface McpManager {
  /** MCP 状态段（注入通道的数据源；index.ts 与重启后的目录刷新都用它）。 */
  stateCatalog: McpStateCatalog
  /** 18 个 MCP op 的 handler（直接 spread 进 ops 表）。 */
  ops: Record<string, (args: any) => Promise<any>>
  /** 停用表（TTL 缓存；force 跳过缓存）。corrupt / unreadable 时抛具名错误。 */
  readDisabledTools(force?: boolean): Promise<Record<string, string[]>>
  /** 四态读：需要区分 ok / missing / corrupt / unreadable 时用。 */
  readDisabledToolsResult(force?: boolean): Promise<DisabledToolsRead>
  /** 同步安全状态：首次读完成前、corrupt / unreadable 都是 unknown。 */
  disabledToolsState(): 'ok' | 'unknown'
  disabledToolsIssue(): DisabledToolsIssue | null
  /** 最后见过的工具名单（未运行的服务器也能算补集）。 */
  readKnownMcpTools(): Promise<Record<string, Array<{ name: string }>>>
  /** 服务器备注（按 loader id）。 */
  readNotes(force?: boolean): Promise<Record<string, string>>
  /** 写停用表：落盘 + 更新缓存 + 重排工具可见性。 */
  writeDisabledTools(entries: Record<string, string[]>, options?: { reason?: 'scene-apply' | 'scene-restore' }): Promise<void>
  /** 在写锁内读-改-写备注（merge 由调用方给）。 */
  updateNotes(mutate: (map: Record<string, string>) => void): Promise<void>
  /** MCP 服务器列表视图（已打码）。 */
  mcpmListView(): Promise<any>
  /**
   * 已配置的 serverName 名单。
   *
   * 存在的理由：切分 `mcp__<server>__<tool>` 需要一个候选
   * serverName 集合，而另外两个来源都是**插件自己写出来的** —— 停用表的键来自界面勾选、
   * 已知工具缓存的键来自上一次切分。拿它们当候选是循环论证：一旦切错，错键进集合，下次照旧
   * 切错，**且不自愈**。补丁里的 `serverName` 是宿主真正用来拼 `mcp__${publicName}__${name}`
   * 的那一份，是唯一与切分结果无关的来源。
   */
  configuredServerNames(): Promise<string[]>
  /**
   * 已配置服务器及其**补丁层**的启停值。
   *
   * 会话作用域的全局快照必须与界面上那颗开关读同一份真值：服务器启停写在
   * `cordis.patch.yml` 的 `disabled` 覆盖块里，**不在**逐工具停用表（那张表的 `*`
   * 只代表场景档案把整台工具收窄）。拿停用表当全局值会让「全局关着」被算成「全局开着」，
   * 会话层写覆盖时被自动清除。
   *
   * 同名服务器在两个层级各有一份时按「任一份开着 = 开着」合并（会话覆盖按 serverName 键）。
   */
  configuredServerStates(): Promise<Array<{ serverName: string; disabled: boolean }>>
  /**
   * 同上，但带一份「这次读全了没有」—— 名册少几条与「名册本来就短」在返回值上同形，
   * 要据此下判断的调用方必须能分辨（见实现处的说明）。
   */
  configuredServerStatesDetailed(): Promise<{ states: Array<{ serverName: string; disabled: boolean }>; complete: boolean }>
  /**
   * 补丁里**真实存在**的服务器行（id / serverName / level / 生效停用值），不枚举工具 schema。
   *
   * 意图对账与全局场景联动用它把 id 映射回 serverName —— 两者都可能不同（改名后的旧 id）。
   * `mcpmListView()` 会顺带枚举 schema 并回写缓存，对账每跑一次都付那份代价不值。
   */
  patchServerRows(): Promise<Array<{ id: string; serverName: string; level: 'global' | 'project'; disabled: boolean }>>
  /** 列表行（mask=false 时**含明文凭据**，只有注入侧该用 false 那份）。 */
  mcpmRowsWithNotes(mask: boolean): Promise<any[]>
  /** 插件设置（轮询间隔 / 描述长度上限 / 两个确认开关）。 */
  readPluginSettings(force?: boolean): Promise<{ pollIntervalMs: number; toolDescriptionMaxLength: number; requireConfirmForModelRuleWrite: boolean; requireConfirmForModelSubagentRun: boolean }>
  /** 某工具全名是否在停用表里（读 TTL 缓存，无 I/O —— 工具门禁在热路径上）。 */
  isToolDisabled(name: string): boolean
  /**
   * 停用表的两个口径（读 TTL 缓存；功能总览用）：整台停用的服务器数（`*`）与单独停用的工具数。
   * `state` = unknown 时两个计数不可当事实用（停用表读不出来），调用方必须换口径。
   */
  disabledToolSummary(): { servers: number; tools: number; state: 'ok' | 'unknown'; issue: DisabledToolsIssue | null }
  /** 启动预热：读一次停用表并应用工具可见性限制。 */
  warmUp(): Promise<void>
  /** 重排工具可见性（tools/change 后调用）。 */
  scheduleToolRestrictions(): void
  /**
   * 可见性半边要落在 agent scope 上（官方 `restrict()` 要求 scoped ctx）：
   * agent 上线时登记并应用当前名单，下线时撤掉。
   */
  attachAgent(agent: unknown): void
  detachAgent(agent: unknown): void
  /** 卸载清理：清掉重排定时器与每个 agent 上的限制。 */
  dispose(): void
  /**
   * 某个补丁 id 的**当前生效**停用值（读盘，不走缓存）。
   *
   * 为什么单独开一个出口：MCP 重启中断收尾必须确认「阶段 1 留下的强制停用
   * 现在还是不是生效值」才敢自动写回 —— 拿缓存值判断会把「用户刚改过」当成「没人动」。
   */
  isRowDisabledPublic(id: string, level: 'global' | 'project'): Promise<boolean>
  /** 从补丁原文取某个 id 的生效停用值；解析不了返回 null（不猜）。 */
  effectiveDisabledIn(content: string, id: string): boolean | null
}

// ── 宿主服务的最小结构面（本插件只碰这几个方法；完整契约在对应 @deepseek-ai 包）──

/** 宿主工具服务的最小面：注册、枚举、可见性摘除、执行前守卫。 */
export interface ToolsService {
  register(definition: unknown): () => void
  getAll(scope?: unknown): readonly { name: string; description?: string }[]
  /** 旧版枚举入口：0.3.0 已移除，保留给测试替身。 */
  schemas?(scope?: unknown): Array<{ name: string; description?: string }> | Promise<Array<{ name: string; description?: string }>>
  /**
   * 可选（dsh-tools）：把全局工具名从每个作用域对模型可见的 schema 列表里摘掉。
   * 名字未注册会抛错，调用方必须先与 `getAll()` 求交。
   */
  restrict?(filter: { deny?: readonly string[] }): () => void
  /**
   * 可选（dsh-tools）：按名字取一条已注册的工具定义。省略 scope = 全局视图。
   *
   * 「这个名字此刻注册着没有」要用它判：官方 `restrict()` 只认全局与祖先层的名字，
   * 而「被限制摘掉」在**本作用域**里读成 absent —— 问全局视图才不会与摘除动作自激。
   */
  get?(name: string, scope?: unknown): unknown
  /**
   * 可选（dsh-tools）：执行前守卫 —— 返回非空原因字符串即拒绝本次调用，工具主体不会运行。
   *
   * `arguments` 是本次调用的已解析参数（官方 `ToolExecution.arguments`）：按参数判可见性的
   * 工具（官方共享资源工具的 `server`）要读它。
   */
  guard?(guard: (execution: { name?: string; arguments?: unknown; agent?: unknown }) => string | undefined): () => void
}

/** 宿主插件清单服务的最小面。 */
export interface PluginInventoryService {
  list(): Promise<{ entries: PluginInventoryEntry[] }>
}

// ── MCP 域专属的类型与纯函数（从 index.ts 搬来，逐字未改）──

/** 宿主插件清单里的一条（id、模块名、启停、fiber 阶段）。 */
export interface PluginInventoryEntry {
  entryId: string
  moduleName?: string
  enabled?: boolean
  fiberPhase?: string
}


/** MCP 域的全部门面：补丁读写、启停、重启收尾、工具预览与导入导出。 */
export function createMcpManager(deps: McpManagerDeps): McpManager {
  // 外部能力一次解构成局部名：块内代码是逐字搬来的，保持原样最不容易出错。
  const {
    readJsonFile, readJsonFileStrict, writeJsonFile, ensurePaths, withWriteLock, message,
    tools, pluginInventory, readPatch, writePatch, memoriesService, wait,
  } = deps

  // MCP 状态段（注入通道的数据源）由本域自己建：它要的 rows 就是本域的 mcpmRowsWithNotes(false)，
  // 让 index.ts 建再传进来会形成 index ↔ manager 的循环引用。
  // `listToolVisible` 是唯一从外面进来的：它要看**这个 agent** 手里有没有 `mcp_manager_list`
  // （兼容页开关 + 人设 toolsDeny），判据在 index.ts 的 `toolVisibleFor`，不在这里复制一份。
  const mcpStateCatalog = createMcpStateCatalog({
    rows: () => mcpmRowsWithNotes(false),
    ...(deps.listToolVisible === undefined ? {} : { listToolVisible: deps.listToolVisible }),
    ...(deps.controlVisible === undefined ? {} : { controlVisible: deps.controlVisible }),
    // 条数上限吃兼容页注入设置（`catalogCaps.mcp`）：函数式取值，设置有 TTL 缓存，这里只是转发。
    ...(deps.catalogCaps === undefined ? {} : { maxEntries: () => deps.catalogCaps!().mcp }),
    // 会话层：本会话隐藏的服务器整条不进段（理由见 state-section.ts）。逐行问谓词 ——
    // 行数组本身就是服务器全集，不需要另建一份。
    ...(deps.sessionHiddenServer === undefined ? {} : { sessionServerHidden: deps.sessionHiddenServer }),
    // 逐工具会话判定：一台服务器在本会话里的工具全关掉时，段里标 muted 而不是可用。
    ...(deps.sessionToolVerdictFor === undefined ? {} : { sessionToolVerdictFor: deps.sessionToolVerdictFor }),
  })



  // ---------- 重复 loader id 的拦截 ----------
  // 同一个 loader id 出现两行会让插件组装失败、宿主起不来（上游改名后撞过一次），
  // 所以读时报告重复、写前拒绝新增。
  function duplicateIdsOf(content: string): string[] {
    const counts = new Map<string, number>()
    // 扫**全部** insert 子条目的 id，不只 MCP 行。原实现走
    // `parseRows`，而它只收 `name === MCP_CLIENT_MODULE` 的行 —— 于是导入一条非 MCP 的
    // loader（例如 `{"id":"dsh-plugin-tool-management", ...}`）能撞出第二条同 id 条目，
    // 守卫看不见、直接 `appendBlock` 落盘。而按本仓一贯记载（`:229-231`），同 id 的两条
    // insert 会让插件组装失败、**DSH 下次起不来**。这个约束对任何 loader 都成立。
    for (const id of insertEntryIds(content)) counts.set(id, (counts.get(id) || 0) + 1)
    return [...counts.entries()].filter(([, n]) => n > 1).map(([id]) => id)
  }
  function duplicateGuard(before: string, after: string): { ok: false; error: string } | null {
    const known = new Set(duplicateIdsOf(before))
    const introduced = duplicateIdsOf(after).filter((id) => !known.has(id))
    if (!introduced.length) return null
    return { ok: false, error: '写入会产生重复的 loader id（重复 id 会导致 DSH 无法启动）：' + introduced.join('、') }
  }

  // ---------- shared state ----------
  async function officialSnapshotSafe(): Promise<{ available: boolean; snapshot: OfficialMcpSnapshot | null }> {
    const bridge = deps.officialMcp
    if (!bridge || !bridge.available()) return { available: false, snapshot: null }
    try {
      return { available: true, snapshot: await bridge.snapshot() }
    } catch {
      return { available: true, snapshot: null }
    }
  }

  async function collectAll(): Promise<{
    ids: Set<string>
    serverNames: Set<string>
    rows: Array<{ id: string; serverName: string; level: string; disabled: boolean; config: Record<string, unknown>; source?: 'legacy' | 'manager' | 'row' }>
  }> {
    const p = await ensurePaths()
    const ids = new Set<string>()
    const serverNames = new Set<string>()
    const rows: Array<{ id: string; serverName: string; level: string; disabled: boolean; config: Record<string, unknown>; source?: 'legacy' | 'manager' | 'row' }> = []
    for (const level of ['project', 'global']) {
      const abs = level === 'project' ? p.projectPatch : p.globalPatch
      let content = ''
      try { content = await readPatch(abs) } catch (e) { continue }
      const { rows: fileRows } = parseRows(content)
      for (const r of fileRows) {
        ids.add(r.id)
        const sn = r.config && r.config.serverName ? String(r.config.serverName) : r.id
        serverNames.add(sn)
        // `config` 一并带出：`mcpm-import` 的覆盖模式要靠它拿**旧真值**
        // 顶替表单里的打码值（URL 的 userinfo/查询串/片段、env/headers 的整串 `•`）。
        // 此前这里只带 id/serverName/level/disabled，于是 `prevRow.url` 恒为 `undefined` ——
        // 覆盖模式也走"没有原值"分支，把打码值丢弃并报一句"没有原值可保留"（诊断也是错的）。
        rows.push({ id: r.id, serverName: sn, level, disabled: !!r.disabled, config: (r.config || {}) as Record<string, unknown>, source: 'legacy' })
      }
    }
    const official = await officialSnapshotSafe()
    if (official.snapshot) {
      for (const server of official.snapshot.servers) {
        ids.add(server.id)
        serverNames.add(server.serverName)
        rows.push({
          id: server.id,
          serverName: server.serverName,
          level: 'global',
          disabled: server.disabled,
          config: server.entry,
          source: OFFICIAL_MANAGER_SOURCE,
        })
      }
      for (const row of official.snapshot.rows) {
        ids.add(row.id)
        serverNames.add(row.serverName)
        rows.push({
          id: row.id,
          serverName: row.serverName,
          level: 'project',
          disabled: row.disabled,
          config: { ...row.config, serverName: row.serverName },
          source: OFFICIAL_ROW_SOURCE,
        })
      }
    }
    return { ids, serverNames, rows }
  }

  /** 官方 manager 配置项 → 插件列表行。 */
  function officialManagerRowView(server: OfficialMcpSnapshot['servers'][number]): any {
    const fields = fieldsOfOfficialConfig(server.entry)
    return {
      id: server.id,
      serverName: server.serverName,
      transport: fields.transport,
      url: fields.url,
      command: fields.command,
      args: fields.args,
      env: fields.env,
      headers: fields.headers,
      level: 'global',
      disabled: server.disabled,
      managed: false,
      source: OFFICIAL_MANAGER_SOURCE,
      live: { ...server.live },
      ...(server.live.status ? { officialStatus: server.live.status } : {}),
      ...(server.live.error ? { officialError: server.live.error } : {}),
      ...(fields.toolCallTimeoutMs === undefined ? {} : { toolCallTimeoutMs: fields.toolCallTimeoutMs }),
    }
  }

  /** 官方 server row → 插件列表行。 */
  function officialServerRowView(row: OfficialServerRow): any {
    const fields = fieldsOfOfficialConfig(row.config)
    return {
      id: row.id,
      serverName: row.serverName,
      transport: fields.transport,
      url: fields.url,
      command: fields.command,
      args: fields.args,
      env: fields.env,
      headers: fields.headers,
      level: 'project',
      disabled: row.disabled,
      managed: false,
      source: OFFICIAL_ROW_SOURCE,
      live: { ...row.live },
      ...(row.live.status ? { officialStatus: row.live.status } : {}),
      ...(row.live.error ? { officialError: row.live.error } : {}),
      ...(fields.toolCallTimeoutMs === undefined ? {} : { toolCallTimeoutMs: fields.toolCallTimeoutMs }),
    }
  }

  const bareEntryId = (v: string) => { const s = String(v); const i = s.lastIndexOf(':'); return i >= 0 ? s.slice(i + 1) : s }

  async function liveEntry(id: string): Promise<PluginInventoryEntry | null> {
    if (!pluginInventory) return null
    try {
      const res = await pluginInventory.list()
      return res.entries.find((e) => e.moduleName === MCP_CLIENT_MODULE && bareEntryId(e.entryId) === id) || null
    } catch (e) { return null }
  }

  async function waitFor(pred: () => Promise<boolean>, timeoutMs: number, stepMs: number): Promise<boolean> {
    const start = Date.now()
    for (;;) {
      const v = await pred()
      if (v) return true
      if (Date.now() - start > timeoutMs) return false
      await wait(stepMs)
    }
  }

  /** 按 id 找官方服务器（manager 配置项或 server row）；找不到返回 null。 */
  async function findOfficialServer(id: string): Promise<{
    source: 'manager' | 'row'
    serverName: string
    config: Record<string, unknown>
    disabled: boolean
  } | null> {
    const { snapshot } = await officialSnapshotSafe()
    if (!snapshot) return null
    const managed = snapshot.servers.find((server) => server.id === id)
    if (managed) return { source: OFFICIAL_MANAGER_SOURCE, serverName: managed.serverName, config: managed.entry, disabled: managed.disabled }
    const row = snapshot.rows.find((item) => item.id === id)
    if (row) return { source: OFFICIAL_ROW_SOURCE, serverName: row.serverName, config: row.config, disabled: row.disabled }
    return null
  }

  /** 官方条目改名后的侧车迁移（best-effort；失败收进 guardNotes，不回滚已写入的官方配置）。 */
  async function migrateOfficialRename(oldId: string, newId: string, oldName: string, newName: string, guardNotes: string[]): Promise<void> {
    if (oldId !== newId) {
      try {
        const notes = await readNotes(true)
        if (notes[oldId]) {
          await writeNoteUnderLock(oldId, '')
          await writeNoteUnderLock(newId, notes[oldId])
        }
      } catch (e) {
        guardNotes.push('备注未迁移：' + message(e))
      }
    }
    try {
      const read = await readDisabledToolsResult(true)
      if (read.status === 'corrupt' || read.status === 'unreadable') {
        guardNotes.push('MCP 停用表不可读，旧服务器名下的逐工具停用项未迁移')
      } else {
        const map = cloneDisabledTools(read.status === 'ok' ? read.value : emptyDisabledTools())
        if (map[oldName]) {
          map[newName] = Array.from(new Set([...(map[newName] || []), ...(map[oldName] || [])]))
          delete map[oldName]
          await writeJsonFile(mcpSidecar(MCP_DISABLED_TOOLS_FILE), map)
          setDisabledToolsCache(map)
        }
      }
    } catch (e) {
      guardNotes.push('逐工具停用项未迁移：' + message(e))
    }
    try {
      const slice: any = await memoriesService.readArchiveSlice()
      const locked = new Set<string>()
      try {
        if (typeof memoriesService.sceneLocks === 'function') {
          const locks = (await memoriesService.sceneLocks()) || {}
          for (const [name, isLocked] of Object.entries(locks)) if (isLocked === true) locked.add(name)
        }
      } catch { /* 锁态读不到时按未锁处理 */ }
      const archiveRename = renameMcpServerInArchives(slice.archives || {}, oldName, newName, locked)
      if (archiveRename.skipped.length > 0) {
        guardNotes.push(`场景 ${archiveRename.skipped.join('、')} 已锁定，档案里的服务器名保留未改（解锁后重新保存档案即可对齐）`)
      }
      const mode: any = slice && slice.mode
      const mcpMap: any = mode && mode.snapshot && mode.snapshot.mcp
      let sceneNext: any = null
      if (mcpMap && Object.prototype.hasOwnProperty.call(mcpMap, oldName)) {
        const next: any = {}
        for (const [k, v] of Object.entries(mcpMap)) if (k !== oldName) next[k] = v
        next[newName] = Array.from(new Set([
          ...(Array.isArray(mcpMap[newName]) ? mcpMap[newName] : []),
          ...(Array.isArray(mcpMap[oldName]) ? mcpMap[oldName] : []),
        ]))
        sceneNext = { ...mode, snapshot: { ...mode.snapshot, mcp: next } }
      }
      if (archiveRename.changed.length > 0 || sceneNext) {
        await memoriesService.patchIndex({
          ...(archiveRename.changed.length > 0 ? { archives: archiveRename.archives } : {}),
          ...(sceneNext ? { mode: sceneNext } : {}),
        })
      }
    } catch (e) {
      guardNotes.push('场景档案 / 运行时快照未迁移：' + message(e))
    }
    if (deps.renameScopedServer) {
      try {
        await deps.renameScopedServer(oldName, newName)
      } catch (e) {
        guardNotes.push('会话覆盖 / 全局意图未迁移：' + message(e))
      }
    }
  }

  /** 官方条目删除后的侧车 / 引用清理（调用方已持有写锁）。 */
  async function cleanupOfficialReferences(
    id: string,
    serverName: string,
    removedScenes: string[],
    skippedLockedScenes: string[],
    cleanupWarnings: string[],
  ): Promise<void> {
    try {
      const slice: any = await memoriesService.readArchiveSlice()
      let mode = slice.mode
      const snapMcp = mode && mode.snapshot && mode.snapshot.mcp
      if (snapMcp && Object.prototype.hasOwnProperty.call(snapMcp, serverName)) {
        const rest = Object.assign({}, snapMcp)
        delete rest[serverName]
        mode = Object.assign({}, mode, { snapshot: Object.assign({}, mode.snapshot, { mcp: rest }) })
      }
      let locks: Record<string, boolean> = {}
      try {
        if (typeof memoriesService.sceneLocks === 'function') locks = (await memoriesService.sceneLocks()) || {}
      } catch { /* 锁态读不到时按未锁处理 */ }
      const archives: Record<string, any> = {}
      let archivesTouched = false
      for (const [name, archive] of Object.entries(slice.archives || {})) {
        const a: any = archive || {}
        const hasMcp = !!(a.mcp && Object.prototype.hasOwnProperty.call(a.mcp, serverName))
        const hasNote = !!(a.mcpNotes && Object.prototype.hasOwnProperty.call(a.mcpNotes, serverName))
        if (!hasMcp && !hasNote) { archives[name] = archive; continue }
        if (locks[name] === true) { skippedLockedScenes.push(name); archives[name] = archive; continue }
        const copy: any = Object.assign({}, a)
        if (hasMcp) {
          const rest = Object.assign({}, a.mcp)
          delete rest[serverName]
          copy.mcp = rest
        }
        if (hasNote) {
          const rest = Object.assign({}, a.mcpNotes)
          delete rest[serverName]
          copy.mcpNotes = Object.keys(rest).length ? rest : null
        }
        archives[name] = copy
        archivesTouched = true
        removedScenes.push(name)
      }
      if (archivesTouched || mode !== slice.mode) {
        const patch: any = {}
        if (archivesTouched) patch.archives = archives
        if (mode !== slice.mode) patch.mode = mode
        await memoriesService.patchIndex(patch)
      }
    } catch { /* 清理失败不拦删除本身 */ }
    try {
      const read = await readDisabledToolsResult(true)
      if (read.status === 'corrupt' || read.status === 'unreadable') {
        cleanupWarnings.push('MCP 停用表不可读，未清理该服务器名下的逐工具停用项')
      } else {
        const toolMap = cloneDisabledTools(read.status === 'ok' ? read.value : emptyDisabledTools())
        if (Object.prototype.hasOwnProperty.call(toolMap, serverName)) {
          delete toolMap[serverName]
          await writeJsonFile(mcpSidecar(MCP_DISABLED_TOOLS_FILE), toolMap)
          setDisabledToolsCache(toolMap)
          await applyToolRestrictions()
        }
      }
      const knownMap = Object.assign(Object.create(null), await readKnownMcpTools(true))
      if (Object.prototype.hasOwnProperty.call(knownMap, serverName)) {
        delete knownMap[serverName]
        await writeKnownMcpTools(knownMap)
      }
    } catch { /* non-fatal */ }
    try {
      await writeNoteUnderLock(id, '')
    } catch { /* non-fatal */ }
    try {
      await deps.forgetScopedServer?.(serverName)
    } catch (e) {
      cleanupWarnings.push('作用域覆盖 / 全局意图清理失败：' + message(e))
    }
  }

  async function entryExists(id: string, level: string): Promise<boolean> {
    const p = await ensurePaths()
    const abs = level === 'global' ? p.globalPatch : p.projectPatch
    let content = ''
    try { content = await readPatch(abs) } catch (e) { return false }
    const { rows } = parseRows(content)
    if (rows.some((r) => r.id === id)) return true
    return (await liveEntry(id)) !== null
  }

  function normalizeRow(r: ManagedRow, level: string, _abs: string) {
    const cfg = r.config || {}
    return {
      id: r.id,
      serverName: cfg.serverName || r.id,
      transport: cfg.transport || null,
      url: cfg.url || null,
      command: cfg.command || null,
      args: cfg.args || null,
      env: cfg.env || null,
      headers: cfg.headers || null,
      level,
      disabled: !!r.disabled,
      managed: !!r.managed,
    }
  }

  // ---------- import helpers ----------
  function toStrMap(v: unknown): Record<string, string> {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
    const out: Record<string, string> = {}
    for (const k of Object.keys(v)) out[k] = String((v as Record<string, unknown>)[k])
    return out
  }
  function normalizeImportItem(item: unknown): { ok: true; row: any } | { ok: false; error: string } {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return { ok: false, error: '条目不是对象' }
    const it = item as Record<string, unknown>
    const serverName = String(it.serverName || '').trim()
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(serverName)) return { ok: false, error: 'serverName 非法: ' + String(it.serverName) }
    const transport = it.transport === 'stdio' ? 'stdio' : 'streamable-http'
    const level = it.level === 'global' ? 'global' : 'project'
    const baseId = 'mcp-' + serverName.toLowerCase().replace(/[^a-z0-9-]/g, '-')
    const rawId = String(it.id || '').trim()
    const id = rawId && /^[A-Za-z0-9_.:@%+=/-]+$/.test(rawId) ? rawId : baseId
    const row: any = { id, serverName, transport, level, disabled: !!it.disabled }
    if (transport === 'streamable-http') {
      const url = String(it.url || '').trim()
      if (!/^https?:\/\//.test(url)) return { ok: false, error: serverName + ': url 非法' }
      row.url = url
      row.headers = toStrMap(it.headers)
    } else {
      const command = String(it.command || '').trim()
      if (!command) return { ok: false, error: serverName + ': command 缺失' }
      row.command = command
      row.args = Array.isArray(it.args) ? it.args.map(String) : []
      row.env = toStrMap(it.env)
    }
    return { ok: true, row }
  }

  // 用户备注按 loader id 归档：服务器改名后备注还在，配置重写也从不碰它。
  //
  // 侧车缓存（备注 / 设置 / 停用工具）是短 TTL 的：读走缓存，但**每次写**都重新读盘
  // （force=true）并合到刚读出的状态之上。少了这次强制重读，手工改侧车会被旧缓存静默覆盖。
  //
  // 落点：**hub 内**（`~/.dsh/tool-management/`），文件名按域取（`mcp-*`）。
  // 它们曾经躺在 `$DSH_HOME` 根下、还带着插件名前缀（`dsh-plugin-tool-management-notes.json`），
  // 旧文件由 hub.ts 的 `migrateHubLayoutSync()` 在启动时搬进来（见 apply()）。
  const SIDECAR_TTL_MS = 3000
  const MCP_NOTES_FILE = 'mcp-notes.json'
  const MCP_SETTINGS_FILE = 'mcp-settings.json'
  const MCP_DISABLED_TOOLS_FILE = 'mcp-disabled-tools.json'
  const MCP_KNOWN_TOOLS_FILE = 'mcp-known-tools.json'
  /** MCP 侧车绝对路径（都在 hub 内）。 */
  const mcpSidecar = (name: string): string => hubPath(name)
  let notesCache: { at: number; value: Record<string, string> } | null = null
  /** 备注侧车的形状归一化（读路径与写路径共用；写路径的 raw 来自 strict read）。 */
  function normalizeNotes(raw: any): Record<string, string> {
    const out = Object.create(null) as Record<string, string>
    if (raw && typeof raw === 'object') {
      for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
        if (isUnsafeKey(key)) continue
        if (typeof value === 'string' && value.trim()) out[key] = value
      }
    }
    return out
  }
  async function readNotes(force = false): Promise<Record<string, string>> {
    if (notesCache && !force && Date.now() - notesCache.at < SIDECAR_TTL_MS) return notesCache.value
    const raw = await readJsonFile(mcpSidecar(MCP_NOTES_FILE))
    const out = normalizeNotes(raw)
    notesCache = { at: Date.now(), value: out }
    return out
  }
  /**
   * 备注侧车的读-改-写。**必须在调用方已持有写锁时调用** —— 自己再去拿一次锁会自锁。
   * 空 note = 删掉该条目（与 `mcpm-note` 的语义一致）；强制重读，外部改过的侧车是合并而不是覆盖。
   * 读坏时拒绝写入：`readNotes` 的 lenient 读会把坏文件当空表，照旧写就是整份备注丢失。
   */
  async function writeNoteUnderLock(id: string, note: string): Promise<{ ok: true; notes: Record<string, string> } | { ok: false; error: string }> {
    const read = await readJsonFileStrict(mcpSidecar(MCP_NOTES_FILE))
    if (read.status === 'corrupt' || read.status === 'unreadable') {
      return { ok: false, error: `MCP 备注文件${read.status === 'corrupt' ? '损坏' : '不可读'}，已拒绝保存：${read.error}` }
    }
    const map = Object.assign(Object.create(null), normalizeNotes(read.status === 'ok' ? read.value : null)) as Record<string, string>
    if (note) map[id] = note
    else delete map[id]
    try {
      await writeJsonFile(mcpSidecar(MCP_NOTES_FILE), map)
    } catch (e) {
      return { ok: false, error: '备注保存失败: ' + message(e) }
    }
    notesCache = { at: Date.now(), value: map }
    return { ok: true, notes: map }
  }
  async function mcpmNote(args: any): Promise<any> {
    const id = String((args && args.id) || '').trim()
    if (!id) return { ok: false, error: '缺少 id' }
    const note = String((args && args.note) == null ? '' : args.note).trim()
    await ensurePaths()
    return withWriteLock(async () => await writeNoteUnderLock(id, note))
  }

  // 界面轮询间隔的合法区间：再快没有意义（列表刷新本身要读文件），再慢就失去"自动跟上"的
  // 意义。两侧都夹住，避免手改侧车文件时写进一个 0 或无穷大把界面刷爆。
  const POLL_INTERVAL_MIN_MS = 2000
  const POLL_INTERVAL_MAX_MS = 60_000
  const SETTINGS_DEFAULTS = { pollIntervalMs: 5000, toolDescriptionMaxLength: 0, requireConfirmForModelRuleWrite: true, requireConfirmForModelSubagentRun: true }
  interface PluginSettings {
    pollIntervalMs: number
    toolDescriptionMaxLength: number
    requireConfirmForModelRuleWrite: boolean
    requireConfirmForModelSubagentRun: boolean
  }
  let pluginSettingsCache: { at: number; value: PluginSettings } | null = null
  function clampInt(value: unknown, min: number, max: number, fallback: number): number {
    // `Number(null)` 与 `Number('')` 都是 0 —— 缺省与空串必须当「用默认值」，不能当 0。
    if (value === null || value === undefined || value === '') return fallback
    const n = Number(value)
    if (!Number.isFinite(n)) return fallback
    return Math.min(max, Math.max(min, Math.round(n)))
  }
  function normalizePluginSettings(raw: any): PluginSettings {
    return {
      pollIntervalMs: clampInt(raw && raw.pollIntervalMs, POLL_INTERVAL_MIN_MS, POLL_INTERVAL_MAX_MS, SETTINGS_DEFAULTS.pollIntervalMs),
      // 0 = 描述全留（界面默认）；> 0 才截断。
      toolDescriptionMaxLength: clampInt(raw && raw.toolDescriptionMaxLength, 0, 2000, SETTINGS_DEFAULTS.toolDescriptionMaxLength),
      // 模型写规则需确认：程序化强制，只读设置供 tools/pre-execute 判定。
      requireConfirmForModelRuleWrite: (raw && typeof raw.requireConfirmForModelRuleWrite === 'boolean')
        ? raw.requireConfirmForModelRuleWrite
        : SETTINGS_DEFAULTS.requireConfirmForModelRuleWrite,
      // 子代理运行花真 token：默认确认，设置可关。
      requireConfirmForModelSubagentRun: (raw && typeof raw.requireConfirmForModelSubagentRun === 'boolean')
        ? raw.requireConfirmForModelSubagentRun
        : SETTINGS_DEFAULTS.requireConfirmForModelSubagentRun,
    }
  }
  async function readPluginSettings(force = false): Promise<PluginSettings> {
    if (pluginSettingsCache && !force && Date.now() - pluginSettingsCache.at < SIDECAR_TTL_MS) return pluginSettingsCache.value
    // 读路径不调 ensurePaths：hubPath 走 resolveDshHome，与补丁路径推导无关。
    const raw = await readJsonFile(mcpSidecar(MCP_SETTINGS_FILE))
    const value = normalizePluginSettings(raw)
    pluginSettingsCache = { at: Date.now(), value }
    return value
  }
  async function mcpmSettings(args: any): Promise<any> {
    if (!args || args.set !== true) return { ok: true, settings: await readPluginSettings() }
    await ensurePaths()
    return withWriteLock(async () => {
      // 写锁内 strict read：读坏时不能拿默认值当基线，否则一次保存就把原设置洗掉。
      const read = await readJsonFileStrict(mcpSidecar(MCP_SETTINGS_FILE))
      if (read.status === 'corrupt' || read.status === 'unreadable') {
        return { ok: false, error: `MCP 设置文件${read.status === 'corrupt' ? '损坏' : '不可读'}，已拒绝保存：${read.error}` }
      }
      const current = normalizePluginSettings(read.status === 'ok' ? read.value : null)
      const next: PluginSettings = {
        pollIntervalMs: clampInt(args.pollIntervalMs, POLL_INTERVAL_MIN_MS, POLL_INTERVAL_MAX_MS, current.pollIntervalMs),
        toolDescriptionMaxLength: clampInt(args.toolDescriptionMaxLength, 0, 2000, current.toolDescriptionMaxLength),
        requireConfirmForModelRuleWrite: (args && typeof args.requireConfirmForModelRuleWrite === 'boolean')
          ? args.requireConfirmForModelRuleWrite
          : current.requireConfirmForModelRuleWrite,
        requireConfirmForModelSubagentRun: (args && typeof args.requireConfirmForModelSubagentRun === 'boolean')
          ? args.requireConfirmForModelSubagentRun
          : current.requireConfirmForModelSubagentRun,
      }
      try {
        await writeJsonFile(mcpSidecar(MCP_SETTINGS_FILE), next)
      } catch (e) {
        return { ok: false, error: '设置保存失败: ' + message(e) }
      }
      pluginSettingsCache = { at: Date.now(), value: next }
      return { ok: true, settings: next }
    })
  }

  // ---------- per-tool enable/disable + 可见性半边 → ./tool-visibility.ts ----------
  // 那 294 行整段搬进同目录模块，靠 deps 拿这里的闭包名字（侧车读写、写锁、tools 服务、
  // 三个侧车常量），所以母文件这一段只剩接线。
  // 唯一被块外改写的状态是停用表缓存：改名迁移、删台、整表回写三处写它，出口两处同步读它
  // （isToolDisabled / disabledToolSummary）—— 于是块交回两个句柄，语义与原样一致：
  // setDisabledToolsCache(x) ≡ `disabledToolsCache = { at: Date.now(), value: x }`，
  // disabledToolsSnapshot() ≡ `disabledToolsCache ? disabledToolsCache.value : {}`。
  const {
    readDisabledTools, readDisabledToolsResult, disabledToolsState, disabledToolsIssue,
    ensureDisabledToolsForensics, resetDisabledTools,
    readKnownMcpTools, writeKnownMcpTools, mutateKnownMcpTools, mergeLiveToolsInto,
    mcpmToolEnabled, applyToolRestrictions, scheduleToolRestrictions, attachAgent, detachAgent,
    setDisabledToolsCache, disabledToolsSnapshot, disposeVisibility,
  } = createToolVisibility({
    readJsonFile, readJsonFileStrict, writeJsonFile, ensurePaths, withWriteLock, message, tools,
    pluginHiddenTools: deps.pluginHiddenTools, carrierHiddenTools: deps.carrierHiddenTools,
    isPluginToolName: deps.isPluginToolName,
    sessionMcpOverlay: deps.sessionMcpOverlay,
    sessionToolTableOverlay: deps.sessionToolTableOverlay,
    normalizeKnownTools, mcpSidecar, SIDECAR_TTL_MS, MCP_DISABLED_TOOLS_FILE, MCP_KNOWN_TOOLS_FILE,
  })

  function truncateText(value: string, limit: number): string {
    if (!limit || value.length <= limit) return value
    return value.slice(0, Math.max(1, limit - 1)).replace(/\s+$/, '') + '…'
  }

  /**
   * 某台服务器**当前真实注册**的工具 schema（未投影的原始对象）。
   *
   * 与 `mcpmList` 那一遍全表扫描同一条取数路径（`tools.getAll()` 的插件级不受限视图），
   * 只是这里按一台筛。`getAll()` 抛错**不由本函数吞**：`mcpmTools` 要把它翻成 ok:false，
   * 「刷新工具」按"这次没取到"处理。
   */
  async function liveSchemasOf(serverName: string): Promise<any[]> {
    const prefix = MCP_TOOL_PREFIX + serverName + '__'
    const schemas = await toolSchemasOf(tools)
    return (schemas || []).filter((s: any) => String(s && s.name || '').startsWith(prefix))
  }
  /** live schema → 「已知工具」侧车那一行的形状（名字 + 描述；按名字排序，与侧车格式一致）。 */
  async function liveToolsOf(serverName: string): Promise<KnownMcpTool[]> {
    const out: KnownMcpTool[] = []
    const seen = new Set<string>()
    for (const s of await liveSchemasOf(serverName)) {
      const rawName = String(s && s.name || '').slice(MCP_TOOL_PREFIX.length + serverName.length + 2)
      if (!rawName || seen.has(rawName)) continue
      seen.add(rawName)
      const desc = typeof s.description === 'string' ? s.description : ''
      out.push({ name: rawName, ...(desc ? { description: desc } : {}) })
    }
    return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  }

  // ---------- 密钥打码（只作用于界面视图）----------
  // `$VAR` / `!!js` 是间接引用而不是密钥本身，原样保留可读。
  // URL 查询串要打码 —— MCP 凭据常常就挂在查询串里。
  // 单值打码（`maskSecretValue`）与 URL 打码（`maskUrlQuery`）都挪到 ./secret-guard.js ——
  // 那里是这两条形态的唯一口径，使用方现在有三个（本文件的列表视图 + index.ts 的确认卡
  // + ops/snapshot.ts 的整机迁移导出）。此处不再自建一份。
  function maskValueMap(map: Record<string, string> | null): Record<string, string> | null {
    if (!map || typeof map !== 'object') return map
    const out: Record<string, string> = {}
    for (const key of Object.keys(map)) out[key] = maskSecretValue(map[key])
    return out
  }
  // `maskUrlQuery` 已挪到 ./secret-guard.js：那里是两条打码形态的唯一口径，而使用方
  // 现在有三个（本文件的列表视图 + index.ts 的确认卡 + ops/snapshot.ts 的整机迁移导出）。
  /** 界面共用行：`mcpmList` 加上备注；除 `reveal` 外一律打码。 */
  async function mcpmRowsWithNotes(reveal: boolean): Promise<any> {
    const result: any = await mcpmList()
    if (!result || result.ok === false) return result
    const notes = await readNotes()
    const rows = (result.rows || []).map((row: any) => {
      const view: any = Object.assign({}, row, { notes: notes[row.id] || '' })
      if (!reveal) {
        view.url = maskUrlQuery(row.url)
        // 默认列表对**所有** env / headers 值打码：键名不可靠 —— `DATABASE_URL`、`OPENAI_KEY`
        // 这类名字看起来不像密钥，却经常直接携带凭据。`$VAR` / `!!js` 是间接引用，
        // 由 maskSecretValue 原样保留；编辑弹窗里的打码值由 resolveMaskedKv 从旧配置回填。
        view.headers = maskValueMap(row.headers)
        view.env = maskValueMap(row.env)
        // **还缺哪几把钥匙**（只有键名）：MCP 认证失败最常见的原因就是「声明了环境变量、
        // 值却是空的」。键名在补丁里本来就有，但没人算过「哪些还没填」—— 模型看不见，
        // 界面上也只是空框。这一栏从**未打码**的那份算（值不出这一层）。
        const missingEnv = missingSecretKeys(row.env)
        const missingHeaders = missingSecretKeys(row.headers)
        if (missingEnv.length) view.missingEnv = missingEnv
        if (missingHeaders.length) view.missingHeaders = missingHeaders
      }
      return view
    })
    return Object.assign({}, result, { rows })
  }
  /** 默认列表视图：密钥一律打码。 */
  async function mcpmListView(): Promise<any> {
    return mcpmRowsWithNotes(false)
  }
  /**
   * 明文视图。从 `mcpm-list` 拆成独立 op 是为了能挂进 `WRITE_OPS`：`mcpm-list` 保持
   * 免 token 以便渲染，而吐明文 env / headers 在配了 token 时必须带 `x-dsh-token` ——
   * 否则暴露到局域网的端口会被只读请求拿到凭据。
   */
  async function mcpmReveal(): Promise<any> {
    return mcpmRowsWithNotes(true)
  }

  // 单台服务器的工具预览：把模型可见的 schema 压成「名字 + 描述 + 参数摘要」。
  // 注册表给每个 MCP 工具加 `mcp__<serverName>__` 前缀，按它筛掉别的服务器再剥前缀显示。
  // 参数只摘 `properties` 的直接子项，对象 / 数组的下一层不展开 —— 预览看到一层就够，
  // 展开会把对话框撑得读不动。
  async function mcpmTools(args: any): Promise<any> {
    const serverName = String(args && args.serverName || '').trim()
    if (!serverName) return { ok: false, error: 'serverName 不能为空' }
    let schemas: any[] = []
    try {
      schemas = await liveSchemasOf(serverName)
    } catch (e) {
      return { ok: false, error: message(e) }
    }
    const descriptionLimit = (await readPluginSettings()).toolDescriptionMaxLength
    const disabledRead = await readDisabledToolsResult()
    // 停用表不可读 = 所有 mcp__* 都被执行侧拒绝（fail-closed）。这里必须报 `false`
    // 而不是让空表把每一行都算成"开着" —— 那正是本次修复要消掉的那句谎话。
    const disabledUnknown = disabledRead.status === 'corrupt' || disabledRead.status === 'unreadable'
    const disabledHere = new Set(disabledUnknown ? ['*'] : (disabledRead.status === 'ok' ? (disabledRead.value[serverName] || []) : []))
    const wildcardHere = disabledHere.has('*')
    const toolsList: any[] = []
    for (const s of schemas) {
      const rawName = String(s && s.name || '').slice(MCP_TOOL_PREFIX.length + serverName.length + 2)
      if (!rawName) continue
      const params: any[] = []
      const props = s.parameters && typeof s.parameters === 'object' ? s.parameters.properties : null
      const requiredSet = new Set<string>()
      if (s.parameters && Array.isArray(s.parameters.required)) {
        for (const k of s.parameters.required) if (typeof k === 'string') requiredSet.add(k)
      }
      if (props && typeof props === 'object') {
        for (const [key, spec] of Object.entries(props as Record<string, any>)) {
          const ps = (spec && typeof spec === 'object') ? spec : {}
          params.push({
            key,
            required: requiredSet.has(key),
            type: typeof ps.type === 'string' ? ps.type : 'any',
            ...(typeof ps.description === 'string' ? { description: ps.description } : {}),
          })
        }
      }
      toolsList.push({
        name: rawName,
        description: truncateText(typeof s.description === 'string' ? s.description : '', descriptionLimit),
        enabled: wildcardHere ? false : !disabledHere.has(rawName),
        parameters: params,
      })
    }
    // 有些 dsh-tools 版本的 `getAll()` 会把被限制的工具整个摘掉；不并上侧车里的名单，
    // 停用的工具就会从对话框里消失、界面上再也开不回来。名字来自侧车，所以永远够得着；
    // schema 没了之后描述拿不到，只能留占位。
    const listed = new Set(toolsList.map((t: any) => t.name))
    for (const name of disabledHere) {
      if (name === '*') continue // 整服务器通配：已在上方逐工具体现，不再展示占位行
      if (!listed.has(name)) {
        toolsList.push({ name, description: '（已停用；描述暂不可用）', enabled: false, parameters: [] })
      }
    }
    // 「已知工具」缓存兜底：服务器没运行时 getAll() 里没有它任何工具 —— 场景档案里
    // 想给未运行服务器挑工具就全靠这份最后见过的名单。描述也一并带上（v缓存），
    // 并标 `stale: true`：界面据此说明「上次运行时」，不假装是实时数据。
    for (const known of (await readKnownMcpTools())[serverName] || []) {
      if (listed.has(known.name)) continue
      toolsList.push({
        name: known.name,
        description: known.description || '（服务器未运行；这个名字来自上次运行记录）',
        // 与上方 live 行同一口径：整台停用（`*`）时 stale 行同样报停用，
        // 否则同页「live 行停用、stale 行启用」自相矛盾。
        enabled: wildcardHere ? false : !disabledHere.has(known.name),
        parameters: [],
        stale: true,
      })
      listed.add(known.name)
    }
    return {
      ok: true,
      tools: toolsList,
      disabledState: disabledUnknown ? 'unknown' : 'ok',
      disabledIssue: disabledUnknown ? disabledRead.status : null,
    }
  }

  /**
   * 临时启动服务器以枚举工具：从未运行过的服务器在 getAll() 与「已知工具」
   * 缓存里都没有工具名，场景档案勾选器对它一无所知。这里**临时**把它启用（写补丁），
   * 轮询等它的工具注册（npx 冷启动要下载，上限 TOOLS_REFRESH_TIMEOUT_MS），拿到名单后就
   * **恢复原启停状态**—— 用户环境的服务器开关不受影响。
   *
   * 缓存里那一台的旧名单 —— 服务器升级改名（dhole 的 `smart_fetch` → `web_read`）之后旧名字
   * 必须消失。原先这里只要缓存非空就直接返回，按钮等于死的；而轮询路径的合并又是只进不出
   * 的并集，于是旧工具永远挂着「上次运行时」的标签赖在详情页里。服务器没在跑时仍退回缓存
   * （没有 live 可看，临时启动一台停着的服务器不是"刷新"该有的代价）。
   */
  // npx 首次启动要下载包，慢的那次可能要好几秒；给 30 秒上限，超了就如实报"没等到"。
  const TOOLS_REFRESH_TIMEOUT_MS = 30_000
  async function mcpmToolsRefresh(args: any): Promise<any> {
    const serverName = String((args && args.serverName) || '').trim()
    if (!serverName) return { ok: false, error: 'serverName 不能为空' }
    const existing = await mcpmTools({ serverName })
    if (existing && existing.ok === false) return existing
    // 服务器**此刻正在跑**：live 名单整体替换缓存里那一台（旧名字随之移除），再把最新清单
    // 返回给界面。这是"刷新工具"该做的事 —— 见上面的函数文档。
    let live: KnownMcpTool[] = []
    try { live = await liveToolsOf(serverName) } catch { /* 取不到 live 就当没在跑，走下面的退路 */ }
    if (live.length) {
      try {
        // 读-改-写整段在写锁内：轮询路径也在回写同一份侧车，锁外两步会互相覆盖。
        // 合并口径与轮询路径同源（`mergeLiveToolsInto`：live 优先、旧的兜底描述）。
        await mutateKnownMcpTools((cache) => mergeLiveToolsInto(cache, { [serverName]: live }))
      } catch { /* 缓存写失败不影响本次返回 */ }
      void mcpStateCatalog.refresh().catch(() => { /* 刷新失败不影响本次结果 */ })
      return await mcpmTools({ serverName })
    }
    // 没在跑：缓存里已有名单就不动它（临时启动一台停着的服务器不是"刷新"该有的代价）。
    if (existing && (existing.tools || []).length) return existing
    const list = await mcpmListView()
    const row = ((list && list.rows) || []).find((r: any) => String(r.serverName) === serverName)
    if (!row) return { ok: false, error: `未找到服务器: ${serverName}` }
    if (row.level !== 'global' && row.level !== 'project') {
      return { ok: false, error: `该服务器不驻留在补丁文件（level=${row.level}），无法临时启动；请先在 MCP 页启用它一次以记录工具` }
    }
    const wasDisabled = !!row.disabled
    // 恢复「停用」必须能被调用方看见：return 的值在 finally 之前就已求值，原来只在
    // finally 里 console.warn，于是恢复失败时调用方仍拿到 ok: true —— 用户停用的服务器
    // 停在启用态，下次会话真的会起进程。所以把结果先存下来、恢复动作在其后显式执行，
    // 失败就改写结果（降级为 ok:false / 附 warning）。
    const restoreDisabled = async (): Promise<string | null> => {
      if (!wasDisabled) return null
      try {
        const r: any = await mcpmSetEnabled({ id: row.id, level: row.level, enabled: false })
        if (!r || r.ok === false) return String((r && r.error) || '未知原因')
        return null
      } catch (e) { return message(e) }
    }
    let result: any
    try {
      if (wasDisabled) {
        const r: any = await mcpmSetEnabled({ id: row.id, level: row.level, enabled: true })
        if (r && r.ok === false) result = r
      }
      if (!result) {
        const deadline = Date.now() + TOOLS_REFRESH_TIMEOUT_MS
        for (;;) {
          const t: any = await mcpmTools({ serverName })
          if (t && t.ok && (t.tools || []).length) {
            // 记进「已知工具」缓存：以后未运行时场景档案也能列出（名字 + 这次的描述）。
            // 只记 **live 那一份**：`mcpmTools` 的返回里混着缓存中的旧名字（服务器升级改名后
            // 的死者），拿它回写等于把死名字又写回去 —— 用户实测的"刷新了还是旧
            // 工具"正是这条。合并口径与轮询路径同源（live 见到即整体替换那一台）。
            let known: KnownMcpTool[] = []
            try { known = await liveToolsOf(serverName) } catch { /* 取不到 live 描述：沿用上面那份清单 */ }
            if (known.length) {
              try {
                // 读-改-写整段在写锁内：轮询路径也在回写同一份侧车，
                // 锁外两步会互相覆盖。
                await mutateKnownMcpTools((cache) => mergeLiveToolsInto(cache, { [serverName]: known }))
              } catch { /* 缓存写失败不影响本次返回 */ }
              // 缓存已整体替换 → 重新取一次再返回：这次清单里不再带旧名字（`t` 里还混着）。
              try { result = await mcpmTools({ serverName }) } catch { result = t }
            } else result = t
            break
          }
          if (Date.now() >= deadline) {
            result = { ok: false, error: `等待超时：${serverName} 在 30 秒内没有注册任何工具（服务器可能启动失败或连接过慢）` }
            break
          }
          await new Promise((resolve) => setTimeout(resolve, 1000))
        }
      }
    } catch (e) {
      // 抛错路径同样要恢复停用状态、同样要刷新目录缓存（原来靠 finally 兜，改显式后不能漏）。
      const failed = await restoreDisabled()
      void mcpStateCatalog.refresh().catch(() => { /* 刷新失败不影响本次结果 */ })
      throw failed ? new Error(`${message(e)}；另外，恢复「${serverName}」的停用状态也失败了（${failed}）`) : e
    }
    const restoreFailed = await restoreDisabled()
    // 目录刷新是副作用，失败不该带崩本次返回（原来没挂 .catch，会变成未处理拒绝）。
    void mcpStateCatalog.refresh().catch(() => { /* 刷新失败不影响本次结果 */ })
    if (restoreFailed) {
      const note = `「${serverName}」的停用状态没能恢复（${restoreFailed}）：它现在处于启用态，下次会话会真的启动它，请到 MCP 页手动关掉`
      if (!result || typeof result !== 'object') result = { ok: true, warning: note }
      else if (result.ok === false) result = { ...result, error: `${result.error}；另外，${note}` }
      else result = { ...result, warning: note }
    }
    return result
  }

  /**
   * 已配置的 serverName 名单 —— 只读补丁 + `parseRows`，**不枚举工具 schema、不回写任何缓存**。
   *
   * 与 `configuredServers`（index.ts 的档案引擎依赖）取的是同一份东西，但那个走
   * `mcpmListView()` → `mcpmList()`，会顺带枚举 schema 并回写「已知工具」缓存；切分的候选集合
   * 只需要名字，不该付那份代价与副作用。顺序与 `mcpmList` 一致（project → global）。
   */
  async function configuredServerNames(): Promise<string[]> {
    const p = await ensurePaths()
    const out: string[] = []
    for (const level of ['project', 'global']) {
      const abs = level === 'project' ? p.projectPatch : p.globalPatch
      let content = ''
      // 读不到某个层级就当它没有条目（与 `mcpmList` 的处理一致：记进 errors 但不影响另一层）。
      try { content = await readPatch(abs) } catch (e) { continue }
      for (const r of parseRows(content).rows) {
        const n = String(normalizeRow(r, level, abs).serverName || '')
        if (n && out.indexOf(n) < 0) out.push(n)
      }
    }
    const official = await officialSnapshotSafe()
    if (official.snapshot) {
      for (const server of official.snapshot.servers) {
        if (out.indexOf(server.serverName) < 0) out.push(server.serverName)
      }
      for (const row of official.snapshot.rows) {
        if (out.indexOf(row.serverName) < 0) out.push(row.serverName)
      }
    }
    return out
  }

  /**
   * 补丁层启停值的合并视图：只读补丁、不枚举工具 schema。
   *
   * 同名服务器在两个层级各有一份时，会话覆盖只能整名隐藏 —— 所以只要有一份是开着的，
   * 全局就按「开着」算（会话层关掉它才有意义）；两份都关着才是「全局关着」。
   */
  async function configuredServerStates(): Promise<Array<{ serverName: string; disabled: boolean }>> {
    return (await configuredServerStatesDetailed()).states
  }

  /**
   * 同 `configuredServerStates()`，但**带一份「这次读全了没有」**。
   *
   * 为什么要有这个：那份名册是**按层**读的，任一层读不动，它就只少几条（读错误在内部被吞成
   * 「跳过这一层」），返回值上与「名册本来就短」同形。调用方要据此回答「这台机器上还有没有
   * MCP 服务器」时必须能分辨这两种 —— 按一份缺项的名册下判断，会把明明在跑的服务器当成不存在。
   *
   * `complete === false` = 有一层没读全（补丁某层读不动，或 loader 清单读不到）。
   * 文件**不存在**不算没读全（那是常态：多数部署没有某一层的补丁；`readPatch` 对
   * FS_NOT_FOUND 返回空串而不抛）。
   */
  async function configuredServerStatesDetailed(): Promise<{ states: Array<{ serverName: string; disabled: boolean }>; complete: boolean }> {
    const p = await ensurePaths()
    const merged = new Map<string, boolean>()
    const patchIds = new Set<string>()
    let complete = true
    for (const level of ['project', 'global']) {
      const abs = level === 'project' ? p.projectPatch : p.globalPatch
      let content = ''
      try { content = await readPatch(abs) } catch { complete = false; continue }
      for (const r of parseRows(content).rows) {
        const row = normalizeRow(r, level, abs)
        const n = String(row.serverName || '')
        if (!n) continue
        patchIds.add(String(row.id))
        const disabled = row.disabled === true
        const prev = merged.get(n)
        merged.set(n, prev === undefined ? disabled : prev && disabled)
      }
    }
    // loader 里有、补丁里没有的条目（临时挂载 / 手写 loader 配置）：`mcpm-list` 会列出它们，
    // 面板的会话开关也能点到 —— 全局快照必须认识，否则「关掉本会话」会被判成与全局同值而清掉。
    if (pluginInventory) {
      try {
        const res = await pluginInventory.list()
        for (const e of res.entries) {
          if (e.moduleName !== MCP_CLIENT_MODULE) continue
          if (patchIds.has(bareEntryId(e.entryId))) continue
          const name = String(e.entryId)
          const prev = merged.get(name)
          merged.set(name, prev === undefined ? e.enabled !== true : prev && e.enabled !== true)
        }
      } catch { complete = false /* loader 清单读不到 → 名册可能缺 loader 上挂着的那几台 */ }
    }
    const official = await officialSnapshotSafe()
    if (official.available && !official.snapshot) complete = false
    if (official.snapshot) {
      for (const server of official.snapshot.servers) {
        const prev = merged.get(server.serverName)
        merged.set(server.serverName, prev === undefined ? server.disabled : prev && server.disabled)
      }
      for (const row of official.snapshot.rows) {
        const prev = merged.get(row.serverName)
        merged.set(row.serverName, prev === undefined ? row.disabled : prev && row.disabled)
      }
    }
    return { states: [...merged].map(([serverName, disabled]) => ({ serverName, disabled })), complete }
  }

  /** 补丁行（只读补丁，不枚举 schema）—— 对账与场景联动的 id → serverName 映射。 */
  async function patchServerRows(): Promise<Array<{ id: string; serverName: string; level: 'global' | 'project'; disabled: boolean }>> {
    const p = await ensurePaths()
    const out: Array<{ id: string; serverName: string; level: 'global' | 'project'; disabled: boolean }> = []
    for (const level of ['project', 'global'] as const) {
      const abs = level === 'project' ? p.projectPatch : p.globalPatch
      let content = ''
      try { content = await readPatch(abs) } catch { continue }
      for (const r of parseRows(content).rows) {
        const row = normalizeRow(r, level, abs)
        const serverName = String(row.serverName || '')
        if (!serverName) continue
        out.push({ id: String(row.id), serverName, level, disabled: row.disabled === true })
      }
    }
    const official = await officialSnapshotSafe()
    if (official.snapshot) {
      for (const server of official.snapshot.servers) {
        out.push({ id: server.id, serverName: server.serverName, level: 'global', disabled: server.disabled })
      }
      for (const row of official.snapshot.rows) {
        out.push({ id: row.id, serverName: row.serverName, level: 'project', disabled: row.disabled })
      }
    }
    return out
  }

  async function mcpmList(): Promise<any> {
    const p = await ensurePaths()
    // 先取四态：后面那段本就在 try 里吞错（schema / 缓存读失败不影响列表），而停用表
    // 读不出来时**不能**让同一个 catch 把状态也一起吞掉 —— 那会退回"工具全部启用"。
    const disabledRead = await readDisabledToolsResult()
    const disabledUnknown = disabledRead.status === 'corrupt' || disabledRead.status === 'unreadable'
    const disabledIssue: DisabledToolsIssue | null = disabledUnknown ? disabledRead.status as DisabledToolsIssue : null
    const rows: any[] = []
    const errors: string[] = []
    // 每层补丁的内容指纹：编辑弹窗带着它回来，`mcpm-edit` 核对后才写（并发编辑判据）。
    const patchStamps: Record<string, string | null> = {}
    for (const level of ['project', 'global']) {
      const abs = level === 'project' ? p.projectPatch : p.globalPatch
      let content = ''
      try { content = await readPatch(abs) } catch (e) { errors.push(level + ': ' + message(e)); continue }
      patchStamps[level] = stampOfText(content)
      const { rows: fileRows } = parseRows(content)
      for (const r of fileRows) rows.push(normalizeRow(r, level, abs))
    }
    const official = await officialSnapshotSafe()
    if (official.snapshot) {
      for (const diagnostic of official.snapshot.errors) errors.push('official: ' + diagnostic)
      for (const server of official.snapshot.servers) rows.push(officialManagerRowView(server))
      for (const row of official.snapshot.rows) rows.push(officialServerRowView(row))
    }
    const toolCounts: Record<string, number> = {}
    const enabledToolCounts: Record<string, number> = {}
    // 只来自**真实 schema** 的两个数，以及只来自**「已知工具」缓存**的一个数。
    //
    // 为什么必须与上面那两个分开（用户实测发现）：`toolCounts` 是三处并集
    // （live ∪ 停用表 ∪ 缓存），把"这台 server 曾经有什么工具"与"它现在有什么工具"混成了
    // 一个数。界面状态胶囊与注入段此前读的就是它，于是**一台已经连不上的 server 会被报成
    // 「已运行」并注入上下文**，模型照着去调 `mcp__X__*`，而那个工具根本没注册 —— 白烧一轮。
    //
    // 分开之后三个数各有明确含义：
    //   liveToolCounts        当前真实注册的工具数（0 = 一个都没注册）
    //   liveEnabledToolCounts 上面这个数里未被停用表扣减的（真正能调到的）
    //   knownToolCounts       缓存里的工具数 —— 它是**曾经真的连上过**的证据（缓存只在真实
    //                         schema 里见到工具时才写入），0 = 从未连上过
    //
    // 前两个给状态胶囊与注入段用；`toolCounts` / `enabledToolCounts` 语义不变，继续给场景
    // 档案挑工具、详情页清单用（那里"上次见过哪些工具"正是需要的，且已标 `stale`）。
    const liveToolCounts: Record<string, number> = {}
    const liveEnabledToolCounts: Record<string, number> = {}
    const liveToolNames: Record<string, string[]> = {}
    const liveEnabledToolNames: Record<string, string[]> = {}
    const knownToolCounts: Record<string, number> = {}
    try {
      const schemas = await toolSchemasOf(tools)
      const knownCache = await readKnownMcpTools()
      // unknown → 按"整台停用"扣减：真实可调用数为 0（执行守卫会拒绝每一个 mcp__*），
      // 但工具**名字**仍如实列出（它们只是此刻调不到，不是不存在）。
      const disabledMap = disabledUnknown ? emptyDisabledTools() : (disabledRead.status === 'ok' ? disabledRead.value : emptyDisabledTools())
      const liveNames: Record<string, string[]> = {}
      const liveTools: Record<string, KnownMcpTool[]> = {}
      const seen = new Set<string>()
      // 切分走 `splitMcpToolName` —— 与执行侧守卫、界面勾选键**同一套规则**。
      //
      // 这里以前是贪婪正则 `^mcp__([A-Za-z0-9_-]+)__(.+)$`（等价于"取最后一个 `__`"）。它不只是
      // 第三套规则：它算出的键就是 `mcp-known-tools.json` 的键，而那个缓存又会被显示侧当候选集合
      // 读回去 —— 规则不一致会**自证**（切错的键进候选，越切越错），所以必须一起换掉。
      //
      // 候选集合取补丁里的真实 serverName ∪ 停用表键 ∪ 已知缓存键：`rows` 来自补丁，是唯一与切分
      // 结果无关的来源；另两份是插件自己写出来的（见 `configuredServerNames` 的文档）。
      const splitCandidates = serverNameCandidates(
        rows.map((r: any) => String((r && r.serverName) || '')).filter(Boolean),
        disabledMap,
        knownCache,
      )
      // 前缀漂移的线索：判据与理由见 `host-names.ts` 的
      // `looksLikeMcpPrefixDrift` —— 关键是**排除 `mcp_` 开头的那一族**（本插件自己的
      // `mcp_manager_*` 就在里面，不排除的话这条上报每台机器都会误报）。
      const mcpStemOther: string[] = []
      for (const s of schemas) {
        const fullName = String(s && s.name || '')
        if (seen.has(fullName)) continue
        seen.add(fullName)
        if (looksLikeMcpPrefixDrift(fullName) && mcpStemOther.length < 3) mcpStemOther.push(fullName)
        const parts = splitMcpToolName(fullName, splitCandidates)
        // serverName 的合法形态与 `mcpm-set-tool-enabled` / `mcpm-edit` 的校验同口径：不合法的一律
        // 不进表（旧正则的 `[A-Za-z0-9_-]+` 就是这个意思，这里保留，免得凭空多出服务器行）。
        if (!parts || !/^[A-Za-z0-9_-]{1,32}$/.test(parts.server)) continue
        const list = liveNames[parts.server] || (liveNames[parts.server] = [])
        if (list.indexOf(parts.tool) < 0) list.push(parts.tool)
        // 顺手把描述记下来：未运行时详情页就有东西可显示，不必再重复「描述暂不可用」。
        const bucket = liveTools[parts.server] || (liveTools[parts.server] = [])
        const desc = typeof s.description === 'string' ? s.description : ''
        if (!bucket.some((t) => t.name === parts.tool)) bucket.push({ name: parts.tool, ...(desc ? { description: desc } : {}) })
      }
      // 前缀契约的 inform-only 上报：宿主面上出现了词根后换了分隔符的 `mcp*` 工具名，
      // 同时按本插件认的前缀一条都筛不出来 —— 大概率官方改了 MCP 工具的命名前缀。这时停用表 /
      // 执行侧门禁 / 工具计数会**一起静默失明**（守卫认为"这工具不在我的表里"，于是放行），
      // 而这是纯字符串契约、没有能力探测能提前发现。
      // 证据门槛刻意收紧（见上）：`mcp_` 开头的一族不算证据，且要**至少两个**同名根的工具
      // （改前缀会重命名全部 MCP 工具，孤零零一个像模像样的名字不足为凭）。条件不成立就清掉，
      // 避免陈旧告警。
      if (mcpStemOther.length >= 2 && Object.keys(liveNames).length === 0) {
        noteRuntime({
          id: 'mcp-tool-prefix',
          label: 'MCP 工具命名前缀',
          kind: 'read',
          fallback: 'inform-only',
          detail: `宿主工具表里有多个以 mcp 开头、但用的不是 \`${MCP_TOOL_PREFIX}\` 的工具名（如 ${mcpStemOther.join('、')}），而按本插件认的前缀一条都筛不出来：官方可能改了 MCP 工具的命名前缀。此时停用表、执行侧门禁与工具计数都会失明（守卫会放行它以为"不在表里"的工具）。`,
          detailKey: 'mcp-tool-prefix.mismatch',
          params: { prefix: MCP_TOOL_PREFIX, samples: mcpStemOther.join('、') },
        })
      } else {
        clearRuntimeNote('mcp-tool-prefix')
      }
      // 命名歧义的 inform-only 上报：`mcp__<server>__<tool>` 这个契约
      // 对 `__` 本身有歧义，而 `serverName` 的校验（`/^[A-Za-z0-9_-]{1,32}$/`）**允许含 `__`**。
      // 两种形状会让切分变成"猜"：① 某个 serverName 自己含 `__`；② 两个 serverName 互为 `__`
      // 前缀（`a` 与 `a__b`）—— 全名 `mcp__a__b__c` 两种归属都讲得通。
      //
      // **只上报、不改行为**：改校验会把存量服务器从"能管"变成"管不了"，而这里要的只是
      // "切不准时出声"。判据本身保证没有这两种形状时一条都不报
      // （`ambiguousServerNames`），条件不成立就清掉，避免陈旧告警 —— 与上面那条同一条纪律。
      // 两条互斥、取**更具体**的那条，永远只出一行：
      // 「互为前缀」必然蕴含「含 `__`」（长的那半就是 `短名 + '__' + 余下`），两条一起报
      // 就是同一件事说两遍。而「互为前缀」更具体 —— 它直接点名了是哪两个名字撞在一起。
      // 反过来「含 `__`」能覆盖"一个前缀对都凑不成"的单名字情形。两边都不成立就都清掉。
      const ambiguous = ambiguousServerNames(splitCandidates)
      const prefixPairs = ambiguous.prefixPairs.map(([a, b]) => `${a} / ${b}`).join('、')
      if (ambiguous.prefixPairs.length) {
        noteRuntime({
          id: 'mcp-server-name-ambiguous',
          label: 'MCP 服务器名互为 `__` 前缀',
          kind: 'read',
          fallback: 'inform-only',
          detail: `这些 MCP 服务器名互为 \`__\` 前缀关系（${prefixPairs}）：例如 \`mcp__a__b__c\` 既可以读成 \`a\` 的 \`b__c\`，也可以读成 \`a__b\` 的 \`c\`，界面上的勾选可能落不到停用表里那条键上（工具本身照常可用）。改名可消除；不改也能用。`,
          detailKey: 'mcp-server-name-ambiguous.prefix',
          params: { pairs: prefixPairs },
        })
      } else if (ambiguous.withSeparator.length) {
        noteRuntime({
          id: 'mcp-server-name-ambiguous',
          label: 'MCP 服务器名含 `__`',
          kind: 'read',
          fallback: 'inform-only',
          detail: `这些 MCP 服务器名里含 \`__\`（${ambiguous.withSeparator.join('、')}）：工具全名 \`mcp__<server>__<tool>\` 因此切不唯一，界面上的勾选可能落不到停用表里那条键上（工具本身照常可用）。改名可消除；不改也能用。`,
          detailKey: 'mcp-server-name-ambiguous.separator',
          params: { names: ambiguous.withSeparator.join('、') },
        })
      } else {
        clearRuntimeNote('mcp-server-name-ambiguous')
      }
      // 工具数 = live ∪ 停用表里的单个工具名 ∪ 「已知工具」缓存 —— 未运行的服务器
      // 也能显示最后一次见过的工具数，而不是永远 0。
      const union: Record<string, Set<string>> = {}
      const addTool = (server: string, tool: string) => {
        if (!server || !tool) return
        const set = union[server] || (union[server] = new Set())
        set.add(tool)
      }
      for (const [server, list] of Object.entries(liveNames)) for (const t of list) addTool(server, t)
      for (const [server, list] of Object.entries(disabledMap)) for (const t of list) if (t !== '*') addTool(server, t)
      for (const [server, list] of Object.entries(knownCache)) for (const t of list) addTool(server, t.name)
      for (const [server, set] of Object.entries(union)) {
        toolCounts[server] = set.size
        // 可用数 = 已知工具里未被停用表扣减的（`*` = 整台停用 → 0）。场景档案收窄与
        // 手动逐工具开关写的是同一张停用表，段与页面的「N 个工具」都必须按它扣减，
        // 否则收窄后模型看到的数字比它能调的工具多，页面与详情页也会互相矛盾。
        enabledToolCounts[server] = disabledUnknown ? 0 : countEnabledTools(set, disabledMap[server] || [])
      }
      // 真实来源的两个数：只数 `liveNames`（schema 里真正注册了的），再按停用表扣减。
      // 同时留一份**工具名**：注入段要按会话逐工具开关在名字上扣减 / 补回。
      for (const [server, list] of Object.entries(liveNames)) {
        const set = new Set(list)
        const off = disabledMap[server] || []
        liveToolCounts[server] = set.size
        // unknown 时"能调到几个"的答案是 0：守卫会把它们全部拒绝，界面与注入段
        // 都不能报成可用（这是本轮修复的核心口径，见 tool-visibility 的 fail-closed）。
        liveEnabledToolCounts[server] = disabledUnknown ? 0 : countEnabledTools(set, off)
        liveToolNames[server] = list.slice()
        liveEnabledToolNames[server] = disabledUnknown || off.indexOf('*') >= 0 ? [] : list.filter((t) => off.indexOf(t) < 0)
      }
      // 「曾经连上过」的证据：缓存里这台 server 见过几个工具。注意读的是**回写之前**的
      // `knownCache` —— 回写会把这次 live 见到的并进去，而这次 live 见到的本来就已经算在
      // liveToolCounts 里了，不需要它来充当"曾经"。
      for (const [server, list] of Object.entries(knownCache)) knownToolCounts[server] = list.length
      // 回写「已知工具」：这次 live 见到几台就整体替换这几台（服务器升级改名后旧名字随之
      // 消失，用户实测）；没见到的服务器原样保留上一份 —— 那是它没跑时的兜底。
      // 先在本地这份上跑一遍只为**判断要不要写盘**；真正落盘的那次合并发生在锁内、对象是
      // 刚读出来的新鲜表。
      const cacheChanged = mergeLiveToolsInto(knownCache, liveTools)
      if (cacheChanged) void mutateKnownMcpTools((fresh) => mergeLiveToolsInto(fresh, liveTools)).catch(() => { /* 侧车写失败不影响列表 */ })
    } catch (e) { /* ignore */ }
    let live: PluginInventoryEntry[] = []
    if (pluginInventory) {
      try {
        const res = await pluginInventory.list()
        live = res.entries.filter((e) => e.moduleName === MCP_CLIENT_MODULE)
      } catch (e) { /* ignore */ }
    }
    for (const e of live) {
      const bid = bareEntryId(e.entryId)
      const found = rows.find((r) => r.id === bid)
      if (found) {
        // **补丁说停用 → 它不可能在运行。** loader 的清单偶尔停在上一帧（用户实测：退出场景后
        // 开关已关、进程已停、AI 也调不到，页面却仍显示「已运行」）——同一个响应里两处矛盾时
        // 以**补丁**为准：开关是真正生效的控制面，显示跟着它走，四者（实际 / 显示 / 开关 / AI）
        // 才一致。反方向的偏差（刚停用、进程还在收尾的几秒）同样由补丁给出的答案兜住。
        found.live = found.disabled
          ? { enabled: false, phase: e.fiberPhase }
          : { enabled: e.enabled, phase: e.fiberPhase }
      } else rows.push({ id: e.entryId, serverName: e.entryId, transport: null, url: null, command: null, args: null, env: null, headers: null, level: 'loader', disabled: !e.enabled, managed: false, live: { enabled: e.enabled, phase: e.fiberPhase } })
    }
    for (const row of rows) {
      if (row.toolCount === undefined) row.toolCount = toolCounts[row.serverName] || 0
      if (row.enabledToolCount === undefined) row.enabledToolCount = enabledToolCounts[row.serverName] || 0
      // 这三个**总是**覆盖：它们描述的是"此刻的真实状态"，而缓存合并出来的那两个数
      // 描述的是"这台 server 有过哪些工具"。两者混淆过一次，代价是注入段谎报可用。
      row.liveToolCount = liveToolCounts[row.serverName] || 0
      row.liveEnabledToolCount = liveEnabledToolCounts[row.serverName] || 0
      // 工具名同样总是覆盖：会话逐工具判定按名字算，用上一轮的旧名单会串会话。
      row.liveTools = liveToolNames[row.serverName] || []
      row.liveEnabledTools = liveEnabledToolNames[row.serverName] || []
      row.knownToolCount = knownToolCounts[row.serverName] || 0
      // 状态段（注入通道）按行渲染，顶层字段到不了它手里 —— unknown 逐行带上。
      if (disabledUnknown) row.disabledState = 'unknown'
    }
    // 列表顺序（用户要求）：**全局在前、应用级在后**，各级按服务器名排，
    // 当前在跑的 loader 行垫底。放在服务端而不是页面里：同一个顺序也是场景档案勾选器
    // （`scene-inventory`）与模型侧 `mcp_manager_list` 的顺序 —— 三处说同一件事。
    // 名字比较与技能页同一套（localeCompare），大小写混排时不会把大写全顶到前面。
    const levelRank: Record<string, number> = { global: 0, project: 1, loader: 2 }
    const serverNameOf = (row: any) => String(row.serverName || row.id || '')
    rows.sort((a, b) =>
      (levelRank[a.level] ?? 3) - (levelRank[b.level] ?? 3) ||
      serverNameOf(a).localeCompare(serverNameOf(b)) ||
      String(a.id).localeCompare(String(b.id)))
    // 同一个 loader id 出现两次（两份补丁各一条，或同一份里两条）会让组装失败、宿主起不来。
    // 暴露出来，不要藏。
    const idCounts = new Map<string, number>()
    for (const row of rows) idCounts.set(String(row.id), (idCounts.get(String(row.id)) || 0) + 1)
    const duplicateIds = [...idCounts.entries()].filter(([, n]) => n > 1).map(([id]) => id)
    for (const row of rows) row.duplicate = duplicateIds.indexOf(String(row.id)) >= 0
    const warnings: string[] = []
    if (duplicateIds.length) warnings.push('检测到重复的 loader id（会导致 DSH 无法启动，请手动清理补丁文件）：' + duplicateIds.join('、'))
    // 补丁文件里**已经**是打码占位符的密钥：那说明真值曾经被写坏过（本机 的
    // `TAVILY_API_KEY` 就是）。主动报出来 —— 不报的话用户只会在下次编辑保存时再次触发
    // 同一个坏结果，而原值已经找不回来了，必须让他知道要去重新填。
    const brokenSecrets = [...new Set(rows.flatMap((row: any) => [
      ...maskedKeysIn(row.env),
      ...maskedKeysIn(row.headers),
    ].map((key) => row.serverName + '.' + key)))]
    if (brokenSecrets.length) warnings.push('这些密钥在补丁文件里已是打码占位符，真实值已丢失，请在编辑里重新填写：' + brokenSecrets.join('、'))
    return {
      ok: true,
      rows,
      // 停用表状态与列表分属两条读路径：后者失败不影响前者，前者 unknown 也不隐藏列表。
      disabledState: disabledUnknown ? 'unknown' : 'ok',
      disabledIssue,
      paths: { project: p.projectPatch, global: p.globalPatch, home: p.home, profile: p.profileName },
      patchStamps,
      official: official.available,
      errors,
      warnings,
    }
  }

  /**
   * 重置停用表（恢复入口）：只在 corrupt / unreadable 时可用。
   * 实现与取证全在 tool-visibility（写锁、先取证后覆盖、清状态都在那一处）；这里只负责
   * 成功后的状态段刷新 —— 段里那些行必须立刻从"全部 muted"回到真实状态。
   */
  async function mcpmDisabledReset(_args: any): Promise<any> {
    const result = await resetDisabledTools()
    if (result.ok) void mcpStateCatalog.refresh().catch(() => { /* 刷新失败不影响本次结果 */ })
    return result
  }

  async function mcpmAdd(args: any): Promise<any> {
    const p = await ensurePaths()
    const serverName = String(args.serverName || '').trim()
    const transport = args.transport === 'stdio' ? 'stdio' : 'streamable-http'
    const level = args.level === 'global' ? 'global' : 'project'
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(serverName)) return { ok: false, error: 'serverName 需为 1-32 位 [A-Za-z0-9_-]' }
    const baseId = 'mcp-' + serverName.toLowerCase().replace(/[^a-z0-9-]/g, '-')
    const existing = await collectAll()
    if (existing.serverNames.has(serverName)) return { ok: false, error: 'serverName "' + serverName + '" 已存在' }
    let id = baseId
    let n = 2
    while (existing.ids.has(id)) { id = baseId + '-' + n; n++ }
    const row: any = { id, serverName, transport }
    // 新增条目**没有旧值可顶替**，所以打码值一律丢弃（判据与理由见 ./mcp/secret-guard.js）：
    // 谁把打码值粘进表单，都不该让它变成一个占位的"密钥"。
    const guardNotes: string[] = []
    const sanitize = (parsed: Record<string, string>): Record<string, string> => {
      const outcome = resolveMaskedKv(parsed, null)
      const note = describeMaskedOutcome(outcome)
      if (note) guardNotes.push(note)
      return outcome.value
    }
    if (transport === 'streamable-http') {
      const url = String(args.url || '').trim()
      if (!/^https?:\/\//.test(url)) return { ok: false, error: 'url 需为 http(s):// 开头的地址' }
      // 新增条目**没有旧值可顶替** —— 打码 URL 一律拒绝，让用户重填完整地址（判据见
      // ./mcp/secret-guard.js）。原来这里直接 `row.url = url`，于是「把列表里那条打码 URL
      // 复制到新增表单」就会把凭据永久写成 `%3Credacted%3E`，界面还显示成功。
      const urlGuard = resolveMaskedUrl(url, null)
      if (urlGuard.unrecoverable) {
        return { ok: false, error: 'URL 里的 userinfo / 查询串 / 片段是打码占位符（新增条目没有原值可恢复）：请重新填写完整 URL 后再保存。' }
      }
      row.url = urlGuard.value
      row.headers = sanitize(parseKv(args.headers))
    } else {
      const command = String(args.command || '').trim()
      if (!command) return { ok: false, error: 'command 不能为空' }
      row.command = command
      row.args = parseArgs(args.args)
      row.env = sanitize(parseKv(args.env))
    }
    const officialBridge = deps.officialMcp
    const wantEnabled = args.enabled === true
    const officialReady = !!officialBridge && officialBridge.available()
    // 默认写入官方 server row：官方 Connectors 开启时可见可改，未开启时仍由
    // mcpManager 管理；要求默认禁用而宿主缺 pluginManager 时退回 manager 配置。
    if (officialBridge && officialReady && officialBridge.canInsertServerRow(wantEnabled)) {
      const entry = buildOfficialEntry(
        transport === 'streamable-http'
          ? { transport, url: row.url, headers: row.headers }
          : { transport, command: row.command, args: row.args, env: row.env },
        { forRow: true },
      )
      return withWriteLock(async () => {
        let officialId: string
        try {
          officialId = await officialBridge.insertServerRow(serverName, entry, { enabled: wantEnabled })
        } catch (e) {
          return { ok: false, error: '写入官方 MCP 配置失败: ' + message(e) }
        }
        const out: any = {
          ok: true,
          row: {
            id: officialId,
            serverName,
            transport,
            url: row.url ?? null,
            command: row.command ?? null,
            args: row.args ?? null,
            env: row.env ?? null,
            headers: row.headers ?? null,
            level: 'project',
            disabled: !wantEnabled,
            source: OFFICIAL_ROW_SOURCE,
          },
          ...(guardNotes.length ? { warning: guardNotes.join('；') } : {}),
        }
        const note = String((args && args.note) == null ? '' : args.note).trim()
        if (note) {
          const noted = await writeNoteUnderLock(officialId, note)
          if (!noted.ok) out.warning = out.warning ? out.warning + '；' + noted.error : noted.error
        }
        return out
      })
    }
    if (officialBridge && officialReady) {
      const entry = buildOfficialEntry(
        transport === 'streamable-http'
          ? { transport, url: row.url, headers: row.headers }
          : { transport, command: row.command, args: row.args, env: row.env },
        { enabled: wantEnabled, forRow: false },
      )
      const officialId = officialManagerRowId(serverName)
      return withWriteLock(async () => {
        try {
          await officialBridge.addManagerServer(serverName, entry)
        } catch (e) {
          return { ok: false, error: '写入官方 MCP 配置失败: ' + message(e) }
        }
        const out: any = {
          ok: true,
          row: {
            id: officialId,
            serverName,
            transport,
            url: row.url ?? null,
            command: row.command ?? null,
            args: row.args ?? null,
            env: row.env ?? null,
            headers: row.headers ?? null,
            level: 'global',
            disabled: !wantEnabled,
            source: OFFICIAL_MANAGER_SOURCE,
          },
          ...(guardNotes.length ? { warning: guardNotes.join('；') } : {}),
        }
        const note = String((args && args.note) == null ? '' : args.note).trim()
        if (note) {
          const noted = await writeNoteUnderLock(officialId, note)
          if (!noted.ok) out.warning = out.warning ? out.warning + '；' + noted.error : noted.error
        }
        return out
      })
    }
    const abs = level === 'global' ? p.globalPatch : p.projectPatch
    return withWriteLock(async () => {
      let content = ''
      try { content = await readPatch(abs) } catch (e) { return { ok: false, error: '读取补丁失败: ' + message(e) } }
      const before = content
      content = appendBlock(content, buildInsertBlock(row))
      // 新增服务器默认不启动（与技能 / 子智能体同口径）；
      // 显式传 enabled: true 才创建即启动。
      const defaultDisabled = args.enabled !== true
      if (defaultDisabled) content = appendBlock(content, buildDisableBlock(id, true))
      const guard = duplicateGuard(before, content)
      if (guard) return guard
      try {
        await writePatch(abs, content)
      } catch (e) {
        return { ok: false, error: '写入补丁失败: ' + message(e) }
      }
      const out: any = { ok: true, row: { ...row, level, disabled: defaultDisabled, source: 'legacy' }, ...(guardNotes.length ? { warning: guardNotes.join('；') } : {}) }
      // 备注跟着新增一起落侧车：**id 只有这里算得出来**（重名会加 `-2` 后缀），留给客户端
      // 补一次 `mcpm-note` 就拿不到最终 id。写失败不回滚已建好的条目，只把失败并进同一条 warning。
      const note = String((args && args.note) == null ? '' : args.note).trim()
      if (note) {
        const noted = await writeNoteUnderLock(id, note)
        if (!noted.ok) out.warning = out.warning ? out.warning + '；' + noted.error : noted.error
      }
      return out
    })
  }

  async function mcpmEdit(args: any): Promise<any> {
    const p = await ensurePaths()
    const id = String(args.id || '')
    const level = args.level === 'global' ? 'global' : 'project'
    if (!id) return { ok: false, error: '缺少 id' }
    const all = await collectAll()
    const cur = all.rows.find((r) => r.id === id)
    if (!cur) return { ok: false, error: '未找到条目 ' + id }
    const serverName = String(args.serverName || '').trim()
    const transport = args.transport === 'stdio' ? 'stdio' : 'streamable-http'
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(serverName)) return { ok: false, error: 'serverName 需为 1-32 位 [A-Za-z0-9_-]' }
    if (serverName !== cur.serverName && all.serverNames.has(serverName)) return { ok: false, error: 'serverName "' + serverName + '" 已被其他服务占用' }
    const row: any = { id, serverName, transport }
    if (transport === 'streamable-http') {
      const url = String(args.url || '').trim()
      if (!/^https?:\/\//.test(url)) return { ok: false, error: 'url 需为 http(s):// 开头的地址' }
      row.url = url
      row.headers = parseKv(args.headers)
    } else {
      const command = String(args.command || '').trim()
      if (!command) return { ok: false, error: 'command 不能为空' }
      row.command = command
      row.args = parseArgs(args.args)
      row.env = parseKv(args.env)
    }
    const officialSource = cur.source === OFFICIAL_MANAGER_SOURCE || cur.source === OFFICIAL_ROW_SOURCE ? cur.source : null
    const oldAbs = cur.level === 'global' ? p.globalPatch : p.projectPatch
    const newAbs = level === 'global' ? p.globalPatch : p.projectPatch
    // 编辑表单不建模 config 里的全部键：手写补丁可能带 toolCallTimeoutMs 这类字段，
    // 重建前从旧条目原样带回，否则一次「编辑」就把它静默删掉。只透传 buildInsertBlock
    // 已有发射路径的键 —— 其余未知键的保真需要值保持式序列化（裸布尔/数字经
    // unquote/yq 往返会漂成字符串），不在此处理，宁可如实丢弃也不写错类型。
    let curRaw: any = null
    let oldContent: string | null = null
    if (!officialSource) {
      try { oldContent = await readPatch(oldAbs) } catch { /* 旧文件读不了时按建模字段重建，与原行为一致 */ }
      if (oldContent !== null) {
        // 并发编辑：界面读到的补丁层指纹对不上就拒绝，别把另一个窗口的改动整份覆盖掉。
        // 不传 expectedStamp = 旧行为（脚本 / 模型工具不受影响）。
        const conflict = stampConflict(stampOfText(oldContent), args && args.expectedStamp)
        if (conflict) return conflict
        curRaw = parseRows(oldContent).rows.find((r) => r.id === id)
        if (curRaw && curRaw.config && curRaw.config.toolCallTimeoutMs != null) {
          row.toolCallTimeoutMs = curRaw.config.toolCallTimeoutMs
        }
      } else if (args && args.expectedStamp !== undefined) {
        // 带了指纹却读不到旧文件：无从校验，按失败处理，不静默放行。
        return { ok: false, error: '读取补丁失败，无法校验是否被并发修改：' + oldAbs }
      }
    }
    // 打码值**不能入库**：编辑弹窗的密钥框预填的就是打码值（界面拿到的行本身就是打码的），
    // 所以这里必须拿旧真值顶替，否则"改个别的字段再保存"就把真密钥覆盖成 `••••••`
    // —— 本机 的 `TAVILY_API_KEY` 就是这样丢的。旧文件读不出来时 `curRaw`
    // 为空，走"丢弃"分支，方向仍是安全的（宁可少一个键，也不写一个假值）。
    const guardNotes: string[] = []
    const curConfig: any = officialSource ? (cur.config || {}) : ((curRaw && curRaw.config) || {})
    const applyGuard = (field: 'env' | 'headers'): void => {
      if (row[field] === undefined) return
      const outcome = resolveMaskedKv(row[field], curConfig[field])
      row[field] = outcome.value
      const note = describeMaskedOutcome(outcome)
      if (note) guardNotes.push(note)
    }
    applyGuard('headers')
    applyGuard('env')
    // URL 的打码形态不是 `••••••` 而是把查询串换成 `<redacted>`（`maskUrlQuery`），
    // `isMaskedValue` 永远认不出来 —— 编辑框预填的同样就是这个形态，所以「改个字段再保存」
    // 会把 URL 里的凭据永久写成占位串（README 承诺「打码值永不入库」，此前 URL 是漏网的
    // 那一条）。没有旧真值可顶替时**拒绝整次保存**：URL 不是可丢的键值对，只删查询串会
    // 留下一个"能连上但鉴权失败"的地址，比报错更难发现。
    if (transport === 'streamable-http') {
      const outcome = resolveMaskedUrl(row.url, curConfig.url)
      if (outcome.unrecoverable) {
        return { ok: false, error: 'URL 里的查询串是打码占位符，而补丁文件里没有原值可恢复：请重新填写完整 URL（含查询串）后再保存。' }
      }
      row.url = outcome.value
      if (outcome.restored) guardNotes.push('URL 未改动，已保留原值')
    }
    if (officialSource) {
      const bridge = deps.officialMcp
      if (!bridge || !bridge.available()) return { ok: false, error: '官方 MCP 服务不可用' }
      const previous = (cur.config || {}) as Record<string, unknown>
      const entry = buildOfficialEntry(
        transport === 'streamable-http'
          ? { transport, url: row.url, headers: row.headers }
          : { transport, command: row.command, args: row.args, env: row.env },
        { previous, enabled: previous.enabled !== false, forRow: officialSource === OFFICIAL_ROW_SOURCE },
      )
      return withWriteLock(async () => {
        const renaming = serverName !== cur.serverName
        try {
          if (officialSource === OFFICIAL_MANAGER_SOURCE) {
            await bridge.updateManagerServer(cur.serverName, serverName, entry)
            if (renaming) await migrateOfficialRename(cur.id, officialManagerRowId(serverName), cur.serverName, serverName, guardNotes)
          } else {
            await bridge.updateServerRow(cur.id, serverName, entry)
            if (renaming) await migrateOfficialRename(cur.id, cur.id, cur.serverName, serverName, guardNotes)
          }
        } catch (e) {
          return { ok: false, error: '写入官方 MCP 配置失败: ' + message(e) }
        }
        return { ok: true, ...(guardNotes.length ? { warning: guardNotes.join('；') } : {}) }
      })
    }
    const block = buildInsertBlock(row)
    return withWriteLock(async () => {
      // 改名要同时动三处：补丁本体、逐工具停用表、运行时场景快照。三者不在一个文件里，
      // 没有事务；顺序固定为「补丁先落 → 侧车后落」，侧车失败就把补丁回滚。反过来的旧顺序
      // （先写停用表 / 快照、再写补丁）在补丁失败时会留下“侧车已改名、补丁还是旧名”的半态。
      const renaming = serverName !== cur.serverName
      // 侧车迁移先在内存里算好，不落盘。停用表新名下可能已有条目：合并去重，不能覆盖。
      let toolMapBefore: Record<string, string[]> | null = null
      let toolMapNext: Record<string, string[]> | null = null
      if (renaming) {
        const read = await readDisabledToolsResult(true)
        if (read.status === 'corrupt' || read.status === 'unreadable') {
          // 全局 unknown 仍然拦住所有 mcp__*；这里只如实说明“旧名字下的停用项没迁移”。
          guardNotes.push('MCP 停用表不可读，旧服务器名下的逐工具停用项未迁移')
        } else {
          const map = cloneDisabledTools(read.status === 'ok' ? read.value : emptyDisabledTools())
          if (map[cur.serverName]) {
            toolMapBefore = cloneDisabledTools(map)
            const merged = Array.from(new Set([...(map[serverName] || []), ...(map[cur.serverName] || [])]))
            map[serverName] = merged
            delete map[cur.serverName]
            toolMapNext = map
          }
        }
      }
      // 场景侧有两份按 serverName 键的状态：运行时快照的 mcp 停用表与各场景档案的
      // mcp / mcpNotes。改名不跟着改，旧键成死键 —— 退出场景回写时停用状态丢失，
      // 档案保存时被当成 stale 删掉，该场景对这台服务器的整台停用 / 工具收窄静默失效。
      // 两份都在补丁落盘后、同一把写锁内迁移；场景锁定的档案原样保留并上报。
      let sceneNext: any = null
      let archiveNext: Record<string, any> | null = null
      if (renaming) {
        try {
          const slice: any = await memoriesService.readArchiveSlice()
          const locked = new Set<string>()
          try {
            if (typeof memoriesService.sceneLocks === 'function') {
              const locks = (await memoriesService.sceneLocks()) || {}
              for (const [name, isLocked] of Object.entries(locks)) if (isLocked === true) locked.add(name)
            }
          } catch { /* 锁态读不到时按未锁处理，与删台路径同口径 */ }
          const archiveRename = renameMcpServerInArchives(slice.archives || {}, cur.serverName, serverName, locked)
          if (archiveRename.changed.length > 0) archiveNext = archiveRename.archives
          if (archiveRename.skipped.length > 0) {
            guardNotes.push(`场景 ${archiveRename.skipped.join('、')} 已锁定，档案里的服务器名保留未改（解锁后重新保存档案即可对齐）`)
          }
          const mode: any = slice && slice.mode
          const mcpMap: any = mode && mode.snapshot && mode.snapshot.mcp
          if (mcpMap && Object.prototype.hasOwnProperty.call(mcpMap, cur.serverName)) {
            const next: any = {}
            for (const [k, v] of Object.entries(mcpMap)) {
              if (k !== cur.serverName) next[k] = v
            }
            next[serverName] = Array.from(new Set([
              ...(Array.isArray(mcpMap[serverName]) ? mcpMap[serverName] : []),
              ...(Array.isArray(mcpMap[cur.serverName]) ? mcpMap[cur.serverName] : []),
            ]))
            sceneNext = { ...mode, snapshot: { ...mode.snapshot, mcp: next } }
          }
        } catch { /* 场景同步失败不阻断改名本身；残留与修复前一致 */ }
      }

      // 补丁是事实源：先写它，并留下能把两份文件都还原的回滚闭包。
      let patchRollback: (() => Promise<void>) | null = null
      if (oldAbs !== newAbs) {
        // 层级迁移：从旧文件删、往新文件插。两步不是原子的，所以留住旧内容，
        // 第二次写失败就还原 —— 丢条目比短暂重复更糟。
        const origOld = await readPatch(oldAbs)
        let c = origOld
        c = removeEntryAll(c, id)
        try {
          await writePatch(oldAbs, c)
        } catch (e) {
          return { ok: false, error: '写入失败: ' + message(e) }
        }
        let beforeNew: string
        try {
          beforeNew = await readPatch(newAbs)
        } catch (e) {
          try { await writePatch(oldAbs, origOld) } catch (e2) { /* best effort */ }
          return { ok: false, error: '读取目标补丁失败（已回滚）: ' + message(e) }
        }
        let c2 = beforeNew
        c2 = appendBlock(c2, block)
        if (cur.disabled) c2 = appendBlock(c2, buildDisableBlock(id, true))
        const migrationGuard = duplicateGuard(beforeNew, c2)
        if (migrationGuard) {
          try { await writePatch(oldAbs, origOld) } catch (e2) { /* best effort */ }
          return migrationGuard
        }
        try {
          await writePatch(newAbs, c2)
        } catch (e) {
          try { await writePatch(oldAbs, origOld) } catch (e2) { /* best effort */ }
          return { ok: false, error: '写入失败（已回滚）: ' + message(e) }
        }
        patchRollback = async () => {
          const errors: string[] = []
          try { await writePatch(newAbs, beforeNew) } catch (e) { errors.push('恢复目标补丁失败：' + message(e)) }
          try { await writePatch(oldAbs, origOld) } catch (e) { errors.push('恢复原补丁失败：' + message(e)) }
          if (errors.length) throw new Error(errors.join('；'))
        }
      } else {
        let before: string
        try {
          before = await readPatch(newAbs)
        } catch (e) {
          return { ok: false, error: '读取补丁失败: ' + message(e) }
        }
        let c = removeEntryAll(before, id)
        c = appendBlock(c, block)
        if (cur.disabled) c = appendBlock(c, buildDisableBlock(id, true))
        const guard = duplicateGuard(before, c)
        if (guard) return guard
        try {
          await writePatch(newAbs, c)
        } catch (e) {
          return { ok: false, error: '写入失败: ' + message(e) }
        }
        patchRollback = async () => { await writePatch(newAbs, before) }
      }

      const rollbackPatch = async (): Promise<string | null> => {
        if (patchRollback === null) return null
        try { await patchRollback(); return null } catch (e) { return message(e) }
      }

      // 停用表迁移：写失败 → 回滚补丁；此时没有别的侧车已被改动。
      if (toolMapNext) {
        try {
          await writeJsonFile(mcpSidecar(MCP_DISABLED_TOOLS_FILE), toolMapNext)
        } catch (e) {
          const patchError = await rollbackPatch()
          return {
            ok: false,
            error: '逐工具停用项迁移失败（改名已回滚）：' + message(e)
              + (patchError ? '；补丁回滚也失败：' + patchError : ''),
          }
        }
        setDisabledToolsCache(toolMapNext)
      }

      // 场景侧迁移最后写：失败时把停用表与补丁一起还原。
      if (sceneNext || archiveNext) {
        try {
          await memoriesService.patchIndex({
            ...(sceneNext ? { mode: sceneNext } : {}),
            ...(archiveNext ? { archives: archiveNext } : {}),
          })
        } catch (e) {
          const errors: string[] = []
          if (toolMapNext && toolMapBefore) {
            try {
              await writeJsonFile(mcpSidecar(MCP_DISABLED_TOOLS_FILE), toolMapBefore)
              setDisabledToolsCache(toolMapBefore)
            } catch (e2) {
              errors.push('停用表恢复失败：' + message(e2))
            }
          }
          const patchError = await rollbackPatch()
          return {
            ok: false,
            error: '场景档案 / 运行时快照迁移失败（改名已回滚）：' + message(e)
              + (errors.length ? '；' + errors.join('；') : '')
              + (patchError ? '；补丁回滚也失败：' + patchError : ''),
          }
        }
      }
      // 会话 / 工作区覆盖与全局意图也按 serverName 键：补丁与场景侧都落盘后再迁移。
      // 失败只告警不回滚 —— 补丁已是新名字，回滚会把已经一致的几份侧车再拆开；
      // 残留的旧键在下一次面板刷新 / 进出场景时按新名重新对齐。
      if (renaming && deps.renameScopedServer) {
        try {
          await deps.renameScopedServer(cur.serverName, serverName)
        } catch (e) {
          guardNotes.push('会话覆盖 / 全局意图未迁移：' + message(e))
        }
      }
      return { ok: true, ...(guardNotes.length ? { warning: guardNotes.join('；') } : {}) }
    })
  }

  async function mcpmSetEnabled(args: any): Promise<any> {
    const p = await ensurePaths()
    const { id, level } = args
    const enabled = !!args.enabled
    if (!id || (level !== 'global' && level !== 'project')) return { ok: false, error: '缺少 id 或 level' }
    const officialBridge = deps.officialMcp
    if (officialBridge && officialBridge.available()) {
      const official = await findOfficialServer(id)
      if (official) {
        return withWriteLock(async () => {
          try {
            if (official.source === OFFICIAL_MANAGER_SOURCE) await officialBridge.setManagerServerEnabled(official.serverName, enabled)
            else await officialBridge.setServerRowEnabled(id, enabled)
          } catch (e) {
            return { ok: false, error: '写入官方 MCP 配置失败: ' + message(e) }
          }
          return { ok: true }
        })
      }
    }
    if (!(await entryExists(id, level))) return { ok: false, error: '未找到条目 ' + id }
    const abs = level === 'global' ? p.globalPatch : p.projectPatch
    return withWriteLock(async () => {
      let c = await readPatch(abs)
      if (enabled) {
        // 先摘掉这个 id 的所有 `disabled: true` 覆盖。若 insert 行本身仍写着 disabled
        // （用户手改过），补一条显式 `disabled: false` 覆盖把生效值翻过来。
        // `enable` 覆盖刻意留着 —— 那是让"默认停用"的行能被打开的机制。
        c = removeMarked(c, id, 'disable')
        const { rows } = parseRows(c)
        const row = rows.find((r) => r.id === id)
        if (row && row.disabled) c = appendBlock(c, buildDisableBlock(id, false))
      } else {
        c = removeMarked(c, id, 'enable')
        // 幂等：已经生效为「停用」时不再追加 disable 块。无条件 append 会让每次点
        // 「停用」都往 patch 里塞一条重复条目（历史上 18 条互相矛盾的条目就是这么来的，
        // 最终生效值只能靠 last-wins 合并顺序猜），且文件会随每次启停线性膨胀。
        const { rows } = parseRows(c)
        const row = rows.find((r) => r.id === id)
        if (!row || !row.disabled) c = appendBlock(c, buildDisableBlock(id, true))
      }
      await writePatch(abs, c)
      return { ok: true }
    })
  }

  // 批量启停补丁里的服务器行：默认两个层级一起，也可用 args.level 只动一层。
  // 只活在 loader 里、从没写进补丁的行不在此列。每个文件最多重写一次，
  // 已在目标状态的行原样不动。
  async function mcpmSetAll(args: any): Promise<any> {
    const p = await ensurePaths()
    const enabled = !!args.enabled
    const levelFilter = args.level === 'global' ? 'global' : args.level === 'project' ? 'project' : null
    return withWriteLock(async () => {
      const changed: string[] = []
      // 静默 `continue` 会让"两层都切了"变成半真半假：一层补丁不可读时用户以为全部生效，
      // 实际只改了一层。失败按层级收集，最后按"全失败 / 部分失败 / 全成功"分三档回执。
      const failures: string[] = []
      let attempted = 0
      for (const level of ['project', 'global']) {
        if (levelFilter && levelFilter !== level) continue
        attempted++
        const abs = level === 'project' ? p.projectPatch : p.globalPatch
        let c = ''
        try { c = await readPatch(abs) } catch (e) { failures.push(level + ' 层补丁读取失败：' + message(e)); continue }
        const { rows } = parseRows(c)
        for (const row of rows) {
          if (!!row.disabled === !enabled) continue
          changed.push(row.id)
          if (enabled) {
            c = removeMarked(c, row.id, 'disable')
            const { rows: after } = parseRows(c)
            const still = after.find((r) => r.id === row.id)
            if (still && still.disabled) c = appendBlock(c, buildDisableBlock(row.id, false))
          } else {
            c = removeMarked(c, row.id, 'enable')
            c = appendBlock(c, buildDisableBlock(row.id, true))
          }
        }
        try { await writePatch(abs, c) } catch (e) { failures.push(level + ' 层补丁写入失败：' + message(e)); continue }
      }
      const officialBridge = deps.officialMcp
      if (officialBridge && officialBridge.available()) {
        const include = {
          managers: !levelFilter || levelFilter === 'global',
          rows: !levelFilter || levelFilter === 'project',
        }
        if (include.managers || include.rows) {
          attempted++
          try {
            const result = await officialBridge.setAllEnabled(enabled, include)
            changed.push(...result.changed)
            if (result.failures.length) failures.push(...result.failures)
          } catch (e) {
            failures.push('官方 MCP 配置写入失败：' + message(e))
          }
        }
      }
      if (failures.length === 0) return { ok: true, enabled, changed }
      const detail = failures.join('；')
      if (failures.length >= attempted) return { ok: false, error: '所有补丁都未能改写：' + detail, changed }
      return { ok: true, enabled, changed, partial: true, warning: '部分层级未能改写：' + detail }
    })
  }

  /** 一份补丁内容里某个 id 的**生效**启停值（insert 行自带的 flag 与顶层覆盖块合并后）。 */
  function effectiveDisabledIn(content: string, id: string): boolean {
    const row = parseRows(content).rows.find((r) => r.id === id)
    return row ? !!row.disabled : false
  }

  /**
   * 补丁行实际生效的停用态（插入行的 flag 与覆盖块合并后的结果）。
   *
   * 读不出来就抛：重启与启动收尾必须能区分「启用」与「读失败」—— 把读失败当成启用
   * 会让收尾误判「已被别人改过」而清掉标记，放弃恢复。
   */
  async function isRowDisabled(id: string, level: string): Promise<boolean> {
    const p = await ensurePaths()
    const abs = level === 'global' ? p.globalPatch : p.projectPatch
    return effectiveDisabledIn(await readPatch(abs), id)
  }

  // 重启等 loader 反映新状态的上限与轮询间隔。改上限时告警文案会跟着变（文案用
  // `LOADER_STATE_WAIT_MS / 1000` 拼，不再另写一遍秒数）。
  const LOADER_STATE_WAIT_MS = 5000
  const LOADER_STATE_POLL_MS = 300

  async function mcpmRestart(args: any): Promise<any> {
    const p = await ensurePaths()
    const { id, level } = args
    if (!id || (level !== 'global' && level !== 'project')) return { ok: false, error: '缺少 id 或 level' }
    const officialBridge = deps.officialMcp
    if (officialBridge && officialBridge.available()) {
      const official = await findOfficialServer(id)
      if (official) {
        try {
          await officialBridge.restart(official.serverName)
        } catch (e) {
          return { ok: false, error: '重启官方 MCP 服务器失败：' + message(e) }
        }
        return { ok: true }
      }
    }
    if (!(await entryExists(id, level))) return { ok: false, error: '未找到条目 ' + id }
    const abs = level === 'global' ? p.globalPatch : p.projectPatch
    // 重启只负责重连，**不得**改启停状态。收尾写回若把所有 disable 覆盖一并摘掉，
    // 会把用户有意停用的服务器悄悄重新启用 —— 所以先拍下重启前的状态，事后原样恢复。
    // 先把"重启前是开是关"读成一个确定值：读失败就取消重启，补丁一个字都不动 ——
    // 拿 fail-soft 的 false 当基线，会把用户主动停用的服务器在收尾时恢复成启用。
    let wasDisabled: boolean
    try {
      wasDisabled = await isRowDisabled(id, level)
    } catch (e) {
      return { ok: false, error: '读不到该服务器当前的启停状态，已取消重启（补丁未改动）：' + message(e) }
    }
    const warnings: string[] = []
    // 落"重启进行中"标记。它存在的唯一理由是给**崩溃后**的收尾留线索 ——
    // 补丁里阶段 1 留下的 disabled:true 与「用户主动停用」完全同形，没有这个标记就再也
    // 分不出来（进程在 ~11s 等待窗口里被杀 → 服务器永久停在停用态、无任何界面能解释）。
    // 标记里带上 wasDisabled，收尾不需要再从备份反推。写不下标记就不重启：没有它，
    // 阶段 1 之后崩溃等于把服务器永久留在停用态。
    const marked = await writeMcpRestartMarker({
      server: id, level, phase: 1, pid: process.pid, bootId: deps.bootId(), wasDisabled,
    })
    if (!marked) {
      return { ok: false, error: '无法写下重启收尾标记（hub 目录不可写），已取消重启：补丁未改动' }
    }
    // 阶段 1 写（短锁）：强制停用。先清掉旧的 disable 覆盖，避免块越积越多。
    await withWriteLock(async () => {
      let c = await readPatch(abs)
      c = removeMarked(c, id, 'enable')
      c = removeMarked(c, id, 'disable')
      c = appendBlock(c, buildDisableBlock(id, true))
      await writePatch(abs, c)
    })
    // 阶段 2 必须**无论中间发生什么都要跑**：阶段 1 已经把服务器写成停用并落盘，
    // 等待窗口里任何一次抛错都会把它永久留在停用态（重启本该是"状态与重启前一致"）。
    // 所以把等待段包进 try/finally，恢复写在 finally 里。
    try {
      if (pluginInventory) {
        const off = await waitFor(async () => {
          const e = await liveEntry(id)
          return e ? e.enabled === false : false
        }, LOADER_STATE_WAIT_MS, LOADER_STATE_POLL_MS)
        if (!off) warnings.push(`loader 未在 ${LOADER_STATE_WAIT_MS / 1000} 秒内停用该服务`)
      }
      await wait(1000)
    } finally {
      // 阶段 2 也标一下：收尾方（启动对账）据此知道"写回走到一半"，恢复时要重新读有效状态
      // 而不是照抄快照。与阶段 1 同一个理由：这段时间里被杀同样看不出状态。
      await writeMcpRestartMarker({
        server: id, level, phase: 2, pid: process.pid, bootId: deps.bootId(), wasDisabled,
      })
      // 阶段 2 写（短锁）：恢复重启前的状态。轮询等待**刻意放在写锁之外** ——
      // 把全局写锁按住约 11s 会卡死其他所有写操作。
      await withWriteLock(async () => {
        // 并发护栏：阶段 1 的强制写自身必然把 effective 状态置为停用，所以走到这里时
        // 若读到「已启用」，只可能是等待窗口内别的写操作重新启用了它 —— 以现状为准并
        // 警告，绝不按重启前快照把用户的显式选择改回去。其余情形按 wasDisabled 原样恢复。
        // （已知残留：窗口内被「停用」与阶段 1 的写不可区分，仍按快照恢复 —— 重启语义
        // 本就是「状态与重启前一致」，方向性无害。）
        let currentDisabled: boolean | null = null
        try {
          currentDisabled = await isRowDisabled(id, level)
        } catch { /* 读不到就按重启前的状态恢复，不让一次读失败把强制停用留在盘上 */ }
        if (currentDisabled === false && wasDisabled) {
          warnings.push('重启等待窗口内该服务被重新启用：已保留启用状态，未按重启前状态恢复')
          return
        }
        let c = await readPatch(abs)
        c = removeMarked(c, id, 'disable')
        c = removeMarked(c, id, 'enable')
        // 覆盖块全删掉之后，生效值**回落**到 insert 行自带的 `disabled:`，而它与「重启前的
        // 生效状态」不一定相同 —— insert 行写着 `disabled: true`、靠一条 enable 覆盖块启用，
        // 就是这种形状。此前只在 `wasDisabled` 为真时补一条 disable，于是这种形状下重启会把
        // 服务器**留在停用态**。所以这里比一次：不等就按 `wasDisabled`
        // 显式补一条覆盖；相等就不补 —— 补了会让每次重启都往补丁里多留一个块，没必要。
        if (effectiveDisabledIn(c, id) !== wasDisabled) c = appendBlock(c, buildDisableBlock(id, wasDisabled))
        await writePatch(abs, c)
      }).catch((e) => {
        warnings.push('恢复重启前状态失败（该服务可能停留在停用态）：' + message(e))
      })
    }
    if (pluginInventory) {
      if (!wasDisabled) {
        const on = await waitFor(async () => {
          const e = await liveEntry(id)
          return e ? e.enabled === true : false
        }, LOADER_STATE_WAIT_MS, LOADER_STATE_POLL_MS)
        if (!on) warnings.push(`loader 未在 ${LOADER_STATE_WAIT_MS / 1000} 秒内重新启用该服务`)
      }
    } else await wait(1500)
    // 走完了（含恢复失败那条 catch 之后）—— 清理"重启进行中"标记。
    // **恢复失败也清**：那时补丁里的停用态要么是用户显式选择（护栏那一支）、要么已经是
    // 恢复不动的既成事实，留着标记只会让下一次启动为一个无法自动处理的现场反复报警。
    // 真正的收尾信号是上面那条 warning（已经回给界面了）。
    await clearMcpRestartMarker()
    return warnings.length ? { ok: true, warning: warnings.join('；') } : { ok: true }
  }

  async function mcpmRemove(args: any): Promise<any> {
    const p = await ensurePaths()
    const { id, level } = args
    if (!id || (level !== 'global' && level !== 'project')) return { ok: false, error: '缺少 id 或 level' }
    const officialBridge = deps.officialMcp
    if (officialBridge && officialBridge.available()) {
      const official = await findOfficialServer(id)
      if (official) {
        const removedScenes: string[] = []
        const skippedLockedScenes: string[] = []
        const cleanupWarnings: string[] = []
        return withWriteLock(async () => {
          try {
            if (official.source === OFFICIAL_MANAGER_SOURCE) await officialBridge.removeManagerServer(official.serverName)
            else await officialBridge.removeServerRow(id)
          } catch (e) {
            return { ok: false, error: '删除官方 MCP 配置失败：' + message(e) }
          }
          await cleanupOfficialReferences(id, official.serverName, removedScenes, skippedLockedScenes, cleanupWarnings)
          const warnings: string[] = [...cleanupWarnings]
          if (removedScenes.length) warnings.push(`已同步摘掉 ${removedScenes.length} 个场景档案里对它的引用（${removedScenes.join('、')}）`)
          if (skippedLockedScenes.length) warnings.push(`场景 ${skippedLockedScenes.join('、')} 已锁定，档案里对它的引用保留未动（解锁后重新保存档案即可清掉）`)
          return warnings.length ? { ok: true, warning: warnings.join('；') } : { ok: true }
        })
      }
    }
    const abs = level === 'global' ? p.globalPatch : p.projectPatch
    const removedScenes: string[] = []
    const skippedLockedScenes: string[] = []
    const cleanupWarnings: string[] = []
    await withWriteLock(async () => {
      // serverName 在锁内取：场景档案（mcp / mcpNotes）与两张工具侧车表都按它键，
      // 补丁条目 id 是另一套；锁外读会和并发写竞态。
      const known = (await collectAll()).rows.find((r) => r.id === id)
      const serverName = known ? known.serverName : ''
      let c = await readPatch(abs)
      c = removeEntryAll(c, id)
      await writePatch(abs, c)
      // ── 同步清引用（best-effort，口径与 mcpm-edit 的改名同步一致）─────────────
      // 只删补丁行的话，引用它的档案/侧车全是死键：场景页会显示一台不存在的服务器，
      // 进/退场景还会去切换一个空条目；界面上则短暂残留宿主 loader 的 include:* 行。
      if (serverName) {
        try {
          const slice: any = await memoriesService.readArchiveSlice()
          let mode = slice.mode
          // 运行时快照的 mcp 同样按 serverName 键：进场景时引擎按它关停/恢复，
          // 死键会在退场景回写时被无害地跳过 —— 但删了就该摘，与改名的 F-025 同口径。
          const snapMcp = mode && mode.snapshot && mode.snapshot.mcp
          if (snapMcp && Object.prototype.hasOwnProperty.call(snapMcp, serverName)) {
            const rest = Object.assign({}, snapMcp)
            delete rest[serverName]
            mode = Object.assign({}, mode, { snapshot: Object.assign({}, mode.snapshot, { mcp: rest }) })
          }
          // 场景档案：被**锁定**的场景档案是用户显式冻结的，跳过并如实上报，
          // 不绕开门禁偷偷写；解锁后重新保存一次档案即可清掉死键。
          let locks: Record<string, boolean> = {}
          try {
            if (typeof memoriesService.sceneLocks === 'function') locks = (await memoriesService.sceneLocks()) || {}
          } catch { /* 锁态读不到时按未锁处理，与修复前的行为一致 */ }
          const archives: Record<string, any> = {}
          let archivesTouched = false
          for (const [name, archive] of Object.entries(slice.archives || {})) {
            const a: any = archive || {}
            const hasMcp = !!(a.mcp && Object.prototype.hasOwnProperty.call(a.mcp, serverName))
            const hasNote = !!(a.mcpNotes && Object.prototype.hasOwnProperty.call(a.mcpNotes, serverName))
            if (!hasMcp && !hasNote) { archives[name] = archive; continue }
            if (locks[name] === true) { skippedLockedScenes.push(name); archives[name] = archive; continue }
            const copy: any = Object.assign({}, a)
            if (hasMcp) {
              const rest = Object.assign({}, a.mcp)
              delete rest[serverName]
              copy.mcp = rest
            }
            if (hasNote) {
              const rest = Object.assign({}, a.mcpNotes)
              delete rest[serverName]
              // mcpNotes 全空 → null：与档案保存（"全空 = 未定义"）同一口径。
              copy.mcpNotes = Object.keys(rest).length ? rest : null
            }
            archives[name] = copy
            archivesTouched = true
            removedScenes.push(name)
          }
          if (archivesTouched || mode !== slice.mode) {
            const patch: any = {}
            if (archivesTouched) patch.archives = archives
            if (mode !== slice.mode) patch.mode = mode
            await memoriesService.patchIndex(patch)
          }
        } catch { /* 清理失败不拦删除本身；死键无行为影响，与修复前一致 */ }
        try {
          // 停用表与「已知工具」也按 serverName 键：整台没了，键留着只会喂出错的口径
          // 。
          const read = await readDisabledToolsResult(true)
          if (read.status === 'corrupt' || read.status === 'unreadable') {
            cleanupWarnings.push('MCP 停用表不可读，未清理该服务器名下的逐工具停用项')
          } else {
            const toolMap = cloneDisabledTools(read.status === 'ok' ? read.value : emptyDisabledTools())
            if (Object.prototype.hasOwnProperty.call(toolMap, serverName)) {
              delete toolMap[serverName]
              await writeJsonFile(mcpSidecar(MCP_DISABLED_TOOLS_FILE), toolMap)
              setDisabledToolsCache(toolMap)
              await applyToolRestrictions()
            }
          }
          const knownMap = Object.assign(Object.create(null), await readKnownMcpTools(true))
          if (Object.prototype.hasOwnProperty.call(knownMap, serverName)) {
            delete knownMap[serverName]
            await writeKnownMcpTools(knownMap)
          }
        } catch { /* non-fatal */ }
        try {
          // 备注按 loader id 键：条目删了备注就该走（writeNoteUnderLock 约定在写锁内调用）。
          await writeNoteUnderLock(id, '')
        } catch { /* non-fatal */ }
        // 会话 / 工作区覆盖与全局意图同样按 serverName 键：不清掉的话，同名重建的服务器
        // 会继承旧对话的隐藏设置与旧的 on 意图，下一次非采纳对账直接把它拉起来。
        try {
          await deps.forgetScopedServer?.(serverName)
        } catch (e) {
          cleanupWarnings.push('作用域覆盖 / 全局意图清理失败：' + message(e))
        }
      }
    })
    // 等 loader 把条目摘掉。等待放在**写锁外**（同 mcpm-restart：锁内等待会卡住其他写）。
    // 宿主清单偶尔停在上一帧，等不到**不算失败** —— 补丁条目确实已经删了，宿主侧收敛有
    // 自己的节奏；但要说出来，否则用户对着残留的 include:* 行只会以为插件没删干净。
    const warnings: string[] = [...cleanupWarnings]
    if (pluginInventory) {
      const gone = await waitFor(async () => (await liveEntry(id)) === null, LOADER_STATE_WAIT_MS, LOADER_STATE_POLL_MS)
      if (!gone) warnings.push(`宿主 loader 清单未在 ${LOADER_STATE_WAIT_MS / 1000} 秒内摘除该条目，列表可能短暂残留它的行（宿主收敛后自动消失）`)
    }
    if (removedScenes.length) warnings.push(`已同步摘掉 ${removedScenes.length} 个场景档案里对它的引用（${removedScenes.join('、')}）`)
    if (skippedLockedScenes.length) warnings.push(`场景 ${skippedLockedScenes.join('、')} 已锁定，档案里对它的引用保留未动（解锁后重新保存档案即可清掉）`)
    return warnings.length ? { ok: true, warning: warnings.join('；') } : { ok: true }
  }

  /**
   * 收敛补丁文件里的启停覆盖块（用户显式点「整理补丁」才走这里）。
   *
   * 只删"删掉也不改变生效状态"的块（判定见 planOverrideCompaction）：insert 行、
   * 带 config 的覆盖块、以及决定当前生效值的那一条都原样保留。删除前 writePatch
   * 会自动备份上一份（保留最近 5 份），所以这一步是可回退的。
   *
   * 基准状态由 planOverrideCompaction 自己从 insert 行读（另一份文件的内容只用来补
   * "insert 行不在本文件里"的情况）。这里**不要**喂 parseRows() 的 rows —— 那是合并
   * 覆盖块之后的生效值，会让每个 decider 都被判成多余 —— 真发生过一次，6 台 MCP 全部
   * 被启用。同理，界面不显示任何"多余块数"（那个数字也来自同一条错误口径）。
   */
  async function mcpmCompact(): Promise<any> {
    const p = await ensurePaths()
    return withWriteLock(async () => {
      const levels = ['project', 'global'] as const
      const absOf = (level: string): string => (level === 'project' ? p.projectPatch : p.globalPatch)
      const contents: Record<string, string> = {}
      for (const level of levels) {
        try { contents[level] = await readPatch(absOf(level)) } catch (e) { contents[level] = '' }
      }
      const removed: Record<string, number> = {}
      const files: string[] = []
      let total = 0
      for (const level of levels) {
        const content = contents[level]
        if (!content) continue
        const others = levels.filter((other) => other !== level).map((other) => contents[other]).filter((v): v is string => typeof v === 'string')
        const plan = planOverrideCompaction(content, others)
        if (!plan.ranges.length) continue
        await writePatch(absOf(level), spliceRanges(splitLines(content), plan.ranges))
        files.push(absOf(level))
        for (const [id, stat] of Object.entries(plan.ids)) {
          if (!stat.dropped) continue
          removed[id] = (removed[id] || 0) + stat.dropped
          total += stat.dropped
        }
      }
      return { ok: true, removed: total, ids: removed, files }
    })
  }

  // ---------- 配置的导出 / 导入 ----------
  /**
   * 导入写入路由：官方服务可用时新条目默认写官方 server row；覆盖已有官方条目时保持其来源。
   * 返回 `null` 交给旧补丁路径（覆盖旧补丁行、或宿主不支持安全写官方来源时）。
   */
  async function importOfficial(
    row: any,
    prevRow: { id: string; serverName: string; disabled: boolean; source?: string; config?: Record<string, unknown> } | null,
    notes: string[],
  ): Promise<{ ok: true; id: string } | { ok: false; error: string } | null> {
    const bridge = deps.officialMcp
    if (!bridge || !bridge.available()) return null
    const prevSource = prevRow && (prevRow.source === OFFICIAL_MANAGER_SOURCE || prevRow.source === OFFICIAL_ROW_SOURCE)
      ? prevRow.source
      : null
    const prevConfig = prevRow?.config || {}
    if (!prevRow) {
      const form = row.transport === 'streamable-http'
        ? { transport: row.transport, url: row.url, headers: row.headers }
        : { transport: row.transport, command: row.command, args: row.args, env: row.env }
      if (bridge.canInsertServerRow(!row.disabled)) {
        const entry = buildOfficialEntry(form, { forRow: true })
        const newId = await bridge.insertServerRow(row.serverName, entry, { enabled: !row.disabled })
        return { ok: true, id: newId }
      }
      if (row.disabled) {
        const entry = buildOfficialEntry(form, { enabled: false, forRow: false })
        await bridge.addManagerServer(row.serverName, entry)
        return { ok: true, id: officialManagerRowId(row.serverName) }
      }
      return null
    }
    if (!prevSource) return null
    return withWriteLock(async () => {
      const renaming = row.serverName !== prevRow.serverName
      try {
        if (prevSource === OFFICIAL_MANAGER_SOURCE) {
          const entry = buildOfficialEntry(
            row.transport === 'streamable-http'
              ? { transport: row.transport, url: row.url, headers: row.headers }
              : { transport: row.transport, command: row.command, args: row.args, env: row.env },
            { previous: prevConfig, enabled: !row.disabled, forRow: false },
          )
          await bridge.updateManagerServer(prevRow.serverName, row.serverName, entry)
          const nextId = officialManagerRowId(row.serverName)
          if (renaming) await migrateOfficialRename(prevRow.id, nextId, prevRow.serverName, row.serverName, notes)
          return { ok: true as const, id: nextId }
        }
        const entry = buildOfficialEntry(
          row.transport === 'streamable-http'
            ? { transport: row.transport, url: row.url, headers: row.headers }
            : { transport: row.transport, command: row.command, args: row.args, env: row.env },
          { previous: prevConfig, forRow: true },
        )
        let isDisabled = prevRow.disabled
        // 先关再改配置：开启中的行改配置会直接重启，连不上时 editRow 会拒绝写入。
        if (row.disabled && !isDisabled) {
          await bridge.setServerRowEnabled(prevRow.id, false)
          isDisabled = true
        }
        await bridge.updateServerRow(prevRow.id, row.serverName, entry)
        if (!row.disabled && isDisabled) {
          try {
            await bridge.setServerRowEnabled(prevRow.id, true)
          } catch (e) {
            notes.push(row.serverName + '：配置已写入，但启用未成功（' + message(e) + '），可在列表手动重试')
          }
        }
        if (renaming) await migrateOfficialRename(prevRow.id, prevRow.id, prevRow.serverName, row.serverName, notes)
        return { ok: true as const, id: prevRow.id }
      } catch (e) {
        return { ok: false as const, error: '写入官方 MCP 配置失败: ' + message(e) }
      }
    })
  }
  const { mcpmExport, mcpmImport, mcpmParsePatch } = createMcpConfigTransfer({
    ensurePaths, withWriteLock, message, readPatch, writePatch, writeJsonFile, mcpmList, collectAll, normalizeImportItem, duplicateGuard, importOfficial,
  })

  /**
   * 写停用表。**顺序照搬**原 index.ts 里 archiveService.applyMcpEntries 的那四步：
   * 先确保目录、再在写锁下落盘、然后更新 TTL 缓存、最后重排工具可见性。
   * 顺序有意义：缓存必须在落盘成功之后才更新（失败时不能留下"已生效"的假象）。
   */
  async function writeDisabledTools(
    entries: Record<string, string[]>,
    options: { reason?: 'scene-apply' | 'scene-restore' } = {},
  ): Promise<void> {
    const reason = options.reason ?? 'scene-apply'
    await deps.ensurePaths()
    await deps.withWriteLock(async () => {
      const read = await readDisabledToolsResult(true)
      if (read.status === 'corrupt' || read.status === 'unreadable') {
        if (reason !== 'scene-restore') {
          throw new Error(`MCP 停用表${read.status === 'corrupt' ? '损坏' : '不可读'}，已拒绝场景写入：${read.error}`)
        }
        // scene-restore 写的是进入场景前拍下的快照；这份快照本身可信，但**落点**现在
        // 已经损坏 / 不可读。覆盖之前必须先留住原文件 —— 否则一次回滚就把现场洗掉，
        // 用户再也查不出为什么会变成这样。取证失败则拒绝回滚（宁可场景退不出去）。
        await ensureDisabledToolsForensics()
      }
      await writeJsonFile(mcpSidecar(MCP_DISABLED_TOOLS_FILE), cloneDisabledTools(entries))
    })
    setDisabledToolsCache(entries)
    scheduleToolRestrictions()
  }

  /**
   * 读-改-写备注，整段在写锁内。调用方只给"怎么改"（场景档案按 serverName 存的映射
   * 由它自己决定），避免把引擎的映射规则搬进本文件。
   */
  async function updateNotes(mutate: (map: Record<string, string>) => void): Promise<void> {
    await deps.withWriteLock(async () => {
      const read = await readJsonFileStrict(mcpSidecar(MCP_NOTES_FILE))
      if (read.status === 'corrupt' || read.status === 'unreadable') {
        throw new Error(`MCP 备注文件${read.status === 'corrupt' ? '损坏' : '不可读'}，已拒绝写入：${read.error}`)
      }
      const map = Object.assign({}, normalizeNotes(read.status === 'ok' ? read.value : null)) as Record<string, string>
      mutate(map)
      await deps.ensurePaths()
      await writeJsonFile(mcpSidecar(MCP_NOTES_FILE), map)
      notesCache = { at: Date.now(), value: map }
    })
  }

  /** 启动预热：先完成首次读（建立 ok / unknown），再应用可见性。读失败不抛给调用方。 */
  async function warmUp(): Promise<void> {
    await readDisabledToolsResult()
    await applyToolRestrictions()
  }

  /** 卸载清理（那六行随可见性段搬进 tool-visibility.ts，这里只留出口接线）。 */
  function dispose(): void {
    disposeVisibility()
  }


  return {
    stateCatalog: mcpStateCatalog,
    ops: {
      'mcpm-list': mcpmListView,
      'mcpm-reveal': mcpmReveal,
      'mcpm-note': mcpmNote,
      'mcpm-settings': mcpmSettings,
      'mcpm-tool-enabled': mcpmToolEnabled,
      'mcpm-tools': mcpmTools,
      'mcpm-tools-refresh': mcpmToolsRefresh,
      'mcpm-add': mcpmAdd,
      'mcpm-edit': mcpmEdit,
      'mcpm-set-enabled': mcpmSetEnabled,
      'mcpm-set-all': mcpmSetAll,
      'mcpm-restart': mcpmRestart,
      'mcpm-remove': mcpmRemove,
      'mcpm-compact': mcpmCompact,
      'mcpm-disabled-reset': mcpmDisabledReset,
      'mcpm-export': mcpmExport,
      'mcpm-import': mcpmImport,
      'mcpm-parse-patch': mcpmParsePatch,
    },
    readDisabledTools,
    readDisabledToolsResult,
    disabledToolsState,
    disabledToolsIssue,
    readKnownMcpTools,
    readNotes,
    writeDisabledTools,
    updateNotes,
    mcpmListView,
    configuredServerNames,
    configuredServerStates,
    configuredServerStatesDetailed,
    patchServerRows,
    mcpmRowsWithNotes,
    readPluginSettings,
    isToolDisabled: (name: string) => {
      // 防御性兜底：unknown 时 mcp__* 一律视为停用。守卫还会先看 disabledToolsState；
      // 这里再兜一层，避免以后有人只读 snapshot 就又回到 fail-open。
      if (disabledToolsState() === 'unknown') return String(name).startsWith(MCP_TOOL_PREFIX)
      return isToolDisabledIn(disabledToolsSnapshot(), String(name))
    },
    /** 停用表的两个口径（读 TTL 缓存；功能总览用）：`*` 通配的台数 + 单独停用的工具数。 */
    disabledToolSummary: () => {
      const map = disabledToolsSnapshot()
      let servers = 0
      let tools = 0
      for (const list of Object.values(map)) {
        if (!Array.isArray(list)) continue
        if (list.indexOf('*') >= 0) servers += 1
        tools += list.filter((name) => name !== '*').length
      }
      // unknown 时两个计数都只是"缓存里剩的东西"，不能当事实报；调用方据此换一句话。
      return { servers, tools, state: disabledToolsState(), issue: disabledToolsIssue() }
    },
    warmUp,
    scheduleToolRestrictions,
    attachAgent,
    detachAgent,
    dispose,
    // 重启中断收尾用的两个读口。isRowDisabled 每次重新读盘（不走缓存）——
    // 收尾要判断「阶段 1 的强制停用现在还是不是生效值」，缓存值会把"用户刚改过"读成"没人动"。
    isRowDisabledPublic: isRowDisabled,
    effectiveDisabledIn: (content: string, id: string) => {
      try { return effectiveDisabledIn(content, id) } catch { return null }
    },
  }
}
