// dsh-plugin-tool-management —— 规则/记忆（Rules v0.3，见 CHANGE-REQUEST-01）服务层。
//
// 记忆 = $DSH_HOME/tool-management/memories/<场景>/<name>.md（flat）或 <场景>/<name>/<name>.md（bundle）。
// 历史遗留的 bundle 正文文件名 `SKILL.md` 仍被识别（只读兼容），但新建/更新一律写 `<name>.md`。
// **场景是显式记录**，但记录的真源是 `memories-index.json` 的 `scenes` 切片（见 `SceneRecord`
// 与 `sceneRecordOf`），**不是** `scenes/<场景>.json` —— 那个目录是 v0.3 遗留的空壳：代码
// 只 `mkdir` 它、并把路径回显给前端，从不读写里面的文件（`SCENES_DIR` 全仓仅 3 处命中）。
// 场景因此不依赖"memories/ 下恰好有这个名字的目录"这种隐式约定：空场景可以存在，
// 且场景可以有描述。目录名即场景名（任意 Unicode，见 isValidGroupSegment）。
// （按 `scenes/*.json` 去找场景记录、或按它写备份/迁移脚本，都会扑空 —— 订正。）
// 保留场景 `global`（界面显示「全局」）：其记忆注入任何对话；它恒定存在、不可删除。
// 勾选启用后，该目录树内所有 .md 的正文自动进入模型的上下文（index.ts 注册的注入通道，
// 每步一条消息；见 src/context-inject.ts），模型无需做任何动作 —— 这就是"不用每次都要解释"。
//
// 单投影：
//   - 活动场景记忆 → 上下文注入（自动在场，会话级恒定 → 前缀稳定、缓存可命中；
//     文本没变时不重发 —— 从 systemPrompt 段改道，理由见 context-inject.ts 文件头）
//   - `_shared/` 承担"恒常"语义（所有场景共用）；原 per-rule `always` 标志已移除
//   - 不再写 ~/.dsh/AGENTS.md（原始终层投影下线）
//
// 状态分层（两份文件各司其职，互不写回）：
//   - 规则文件：正文真源。frontmatter 可声明 name/whenToUse/globs/metadata（旧数据里的
//     `description` 不再读：它只是正文的有损副本，而正文本身就会注入）。
//   - memories-index.json：启停/排序/标签/启用场景集合等**索引为准**字段（不写回记忆文件）。
//
// 发现必须自实现（不复用 readonly-discovery）：可写来源只扫一层会压扁子目录场景，
// 而规则的目录树天然是多层的；且 readonly-discovery 的 flat 只认顶层。
//
// 缓存红线：段内容只由「启用场景 + 文件内容」决定，禁止时间戳/计数/相对时间
// 场景组合或记忆文件不变 ⇒ 逐字节稳定 ⇒ 前缀缓存命中。切换场景/编辑记忆只变化一次。
//
// 错误约定：业务校验失败返回 { ok:false, error: 中文, code, params? }（与 skills core 一致）；
// ops 成功返回扁平 { ok:true, ... }，不套 { ok:true, data }。

import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { clearRuntimeNote, noteRuntime } from '../compat/runtime-notes.js'
import { buildMemoryOps } from '../ops/memory.js'
import { buildTrashOps } from '../ops/trash.js'
import { buildSceneRecordOps } from '../ops/scene-records.js'
import type { MemoriesOpsCtx } from '../ops/ctx.js'
import { resolveDshHome } from '../skills/core.js'
import { type ModeState, type SceneArchive } from './archive.js'
import { buildCatalog, catalogPathOf } from './catalog.js'
// 预算 / 保留场景名 / 目录名常量（抽到 ./constants.ts：投影函数与本服务共用，
// 留在这里会让 projection.ts 反向 import 本文件，形成运行时循环依赖）。
import {
  DEFAULT_MAX_BYTES, GLOBAL_SCENE, HUB_DIR, MEMORIES_DIR, SCENES_DIR, SNAPSHOT_TTL_MS,
} from './constants.js'
import { autoNotesRootOf, migrateLegacyAutoNotes } from '../evolution/notes.js'
import { readIndex, readIndexSync, repairFromQuarantine, writeFileAtomically, writeIndex } from './index-io.js'
import type {
  MemoriesDeps,
  MemoriesService,
  MemoryScopeOverride,
  SceneMemoryProjection,
} from './memories-types.js'
import { enabledSceneOf, normalizeActive } from './projection.js'
import { createPromptResolver } from './prompt-resolver.js'
import { createRuleFiles } from './rule-files.js'
import { createSceneMemoryCache } from './scene-memory-cache.js'
import { buildSceneRows } from './scene-rows.js'
import { buildSnapshot, relocateLegacyLayout } from './snapshot.js'
import type { Snapshot } from './snapshot.js'

// 类型面与导出计划拆出去后，memories/service.js 的公开面照旧（snapshot.ts、projection.ts、
// index-io.ts、ops/* 与 index.ts 都按这个路径引）。
export { planMemoryExport } from './export-plan.js'
export type {
  GroupRow,
  MemoriesDeps,
  MemoriesService,
  MemoryScopeOverride,
  PromptScopeOverride,
  Rule,
  RulesIndex,
  SceneMemoryFile,
  SceneMemoryProjection,
  ScenePromptProjection,
  SceneRecord,
  SceneRow,
} from './memories-types.js'
// 对外契约保持在原路径：目录常量与索引解析工具仍在 service 路径导出。
export { HUB_DIR, MEMORIES_DIR, PRESETS_DIR, SCENES_DIR } from './constants.js'
export { GLOBAL_SCENE, GLOBAL_SCENE_LABEL } from './constants.js'
export { isValidGroupSegment, isValidGroupPath, MEMORIES_INDEX_FILE, MEMORIES_TRASH_DIR } from './constants.js'
// parseModeState 搬到了 index-io.ts，但 test/contracts.test.mjs 按原路径引它 —— 契约不能断。
export { parseModeState } from './index-io.js'

// ── 目录常量与失败约定 ─────────────────────────────────────────────────────
// 其余跨文件共用的常量与无依赖小工具（message / isValidGroupSegment / isValidGroupPath /
// MEMORIES_INDEX_FILE）已下沉到 ./constants.ts，避免 index-io / snapshot 反向引本文件。


/** 记忆域服务门面：索引、场景档案、注入用的投影读口与迁移都在这里。 */
export function createMemoriesService(_ctx: any, deps: MemoriesDeps): MemoriesService {
  // 仅测试注入绝对路径；生产按 $DSH_HOME 解析（与核心技能目录同源）。
  // v0.4：全部落到 $DSH_HOME/tool-management/ 一个目录内（memories/ + scenes/ + 侧车），
  // 旧的 $DSH_HOME/scene-memory 与更旧的 $DSH_HOME/rules 由 relocateLegacyLayout() 搬入。
  const stateDir = deps.stateDir && deps.stateDir.trim() !== '' ? resolve(deps.stateDir) : join(resolveDshHome(), HUB_DIR)
  const memoriesRoot = deps.memoriesRoot && deps.memoriesRoot.trim() !== '' ? resolve(deps.memoriesRoot) : join(stateDir, MEMORIES_DIR)
  // 自主记忆的独立根：正文与它自己的启停索引都住这里，不进用户记忆的场景体系。
  const autoNotesRoot = autoNotesRootOf(stateDir)
  const scenesRoot = deps.scenesDir && deps.scenesDir.trim() !== '' ? resolve(deps.scenesDir) : join(stateDir, SCENES_DIR)
  const maxBytes = Number.isFinite(deps.maxBytes) && deps.maxBytes! > 0 ? deps.maxBytes! : DEFAULT_MAX_BYTES

  // 旧布局迁移：每个进程只跑一次。放在目录解析之后、任何首次读盘之前。
  let legacyRelocated = false
  const ensureLayout = async (): Promise<void> => {
    if (legacyRelocated) return
    legacyRelocated = true
    try {
      await relocateLegacyLayout(memoriesRoot)
    } catch {
      /* 迁移失败不阻断服务：旧目录原样留着，用户可手工搬 */
    }
    try {
      await mkdir(join(memoriesRoot, GLOBAL_SCENE), { recursive: true })
      await mkdir(autoNotesRoot, { recursive: true })
      await mkdir(scenesRoot, { recursive: true })
    } catch {
      /* 目录建不出来时后面的 op 会各自报错，这里不提前抛 */
    }
  }

  let snapCache: { at: number; value: Snapshot } | null = null
  /**
   * 同一拍里的并发读合流。`rules-list` 被斜杠菜单、场景写入后的刷新、记忆页轮询
   * 同时问到时，各建一份快照等于把同一棵目录树扫好几遍；而写操作之后在飞的那份是写之前的，
   * 不能拿它当新鲜数据。`generation` 只让**写之后发起**的扫描落缓存。
   */
  let snapGeneration = 0
  let snapInflight: { gen: number; promise: Promise<Snapshot> } | null = null
  const snapshot = async (): Promise<Snapshot> => {
    if (snapCache && Date.now() - snapCache.at < SNAPSHOT_TTL_MS) return snapCache.value
    if (snapInflight !== null && snapInflight.gen === snapGeneration) return snapInflight.promise
    const gen = snapGeneration
    const promise = (async () => {
      await ensureLayout()
      return buildSnapshot(memoriesRoot, stateDir)
    })()
    snapInflight = { gen, promise }
    try {
      const value = await promise
      if (gen === snapGeneration) snapCache = { at: Date.now(), value }
      return value
    } finally {
      if (snapInflight !== null && snapInflight.promise === promise) snapInflight = null
    }
  }
  const invalidateSnapshot = (): void => {
    snapGeneration += 1
    snapCache = null
    snapInflight = null
  }

  const sceneMemoryView = createSceneMemoryCache({ stateDir, memoriesRoot, maxBytes })
  const {
    assertIndexReadable, requireSceneMemory, sceneMemory, workspaceMemory,
    sceneWithMemoryProjection, sceneCatalog,
  } = sceneMemoryView

  const { scenePrompt, presetExistsSync, promptText, promptFiles, promptBaselineText } = createPromptResolver({
    stateDir,
    globalAgentsMdPath: deps.globalAgentsMdPath,
    assertIndexReadable,
  })

  // ── 写操作串行队列（避免并发覆盖同一索引/文件）──
  let mutationQueue: Promise<unknown> = Promise.resolve()
  const enqueueMutation = <T>(task: () => Promise<T>): Promise<T> => {
    const queued = mutationQueue.then(task, task)
    mutationQueue = queued.catch(() => undefined)
    return queued
  }

  /**
   * 在跨进程写锁里跑一段读-改-写（锁由宿主注入；缺席时原地执行）。
   *
   * 为什么锁要套在**队列内层**：`mutationQueue` 只串行本进程，web 与 desktop 共用同一个
   * `$DSH_HOME` 时，两边各自 readIndex → 改 → writeIndex 会整份覆盖对方。队列在外、锁在内
   * 保证同一进程内先到先得，锁只覆盖真正的临界区（不把等待时间叠进队列）。
   *
   * 锁在同一异步调用链上可重入：MCP 改名 / 删台会在锁内回调本域的 `patchIndex`，那一条
   * 直接并入外层临界区，不会排在**自己**后面。代价是重入方共享外层的持锁时长 ——
   * 所以临界区里仍然只做索引与记忆文件的读写，不夹带目录扫描之类的大动作。
   */
  const withProcessLock = <T>(task: () => Promise<T>): Promise<T> =>
    deps.withWriteLock === undefined ? task() : deps.withWriteLock(task)

  const {
    parseId, locateRule, refuseOutsideRoot, buildProjected,
    serializeRuleFile, serializeUpdatedFile, copyIntoMemoriesTrash, listAttachments,
  } = createRuleFiles({ stateDir, memoriesRoot })

  /**
   * 写操作成功后：失效快照 + 丢弃场景记忆段缓存 + 通知 provider。
   * 指纹本身已能发现变化，这里显式丢弃是为了让写操作返回后**必然**是新鲜结果。
   * 不再写 ~/.dsh/AGENTS.md（原始终层投影已下线）：
   * 公共基线改由 `_shared/` 场景承担，统一走 systemPrompt 段。
   */
  const refresh = async (): Promise<void> => {
    invalidateSnapshot()
    // 两份段缓存**全清**（不是清某一条）：写操作改变的是磁盘事实，它对每个会话的作用
    // 都可能不同（比如某条记忆被本会话覆盖关掉），逐条算哪几条受影响只会漏。
    // 探测缓存同样清：写操作刚改了磁盘，下一拍必须重扫（监听会晚 200ms 才报，别等它）。
    sceneMemoryView.clearSceneCaches()

    // 顺带重建自动记忆的派生索引：删除 / 编辑一条自动记忆走的是本服务的 op，
    // 它不知道 catalog 的存在，而注入只读 catalog —— 不在这里重建，用户就会看到
    // "删了还在注入"。全量重建 300 条约 40ms，写操作本来就不频繁，值得。
    await rebuildCatalog().catch(() => {})
  }

  /**
   * 全量重建 `evolution/catalog.json`（派生数据：丢了可重建）。
   *
   * 两个入口共用：启动时（补齐历史条目 / 版本不符 / 文件缺失）与每次记忆写之后。
   * 失败一律吞掉 —— 派生索引坏了的后果是"这轮注入少几条"，而抛出去会让写操作假失败。
   */
  const rebuildCatalog = async (): Promise<void> => {
    // 一次性迁移放在重建之前：老版本把自动条目写在 memories/ 下，不搬过来它们就永远
    // 不进这份 catalog。marker 让这一步整体幂等，写后每次重建也不会重复搬。
    await migrateLegacyAutoNotes({ memoriesRoot, stateDir, autoRoot: autoNotesRoot }).catch(() => undefined)
    // 读**自主库自己那份**索引，不是用户记忆的 memories-index.json：启停 / 置顶是两码事，
    // 共用一份就会出现「用户停用了一个场景，自动条目跟着消失」。
    await mkdir(autoNotesRoot, { recursive: true })
    const index = await readIndex(autoNotesRoot)
    const built = await buildCatalog(autoNotesRoot, index)
    await mkdir(join(stateDir, 'evolution'), { recursive: true })
    await writeFileAtomically(catalogPathOf(stateDir), JSON.stringify(built, null, 2) + '\n', { mode: 0o600 })
  }

  /**
   * 场景档案引擎专用：读-改-写 mode/archives/active 切片（写队列内，保持与其余索引写串行）。
   *
   * `fields` 是**意图声明**：不传 = 老行为（按 `patch` 里出现的字段
   * 全写）。传了就只写列出的那几项 —— 引擎的每条路径各自动的是哪一片是明确的（"只落 mode"
   * 与"落 mode + active"是两件事），而"我没打算改的字段"必须留给**队列内刚读出来**的值，
   * 否则一次陈旧的整片回写会把窗口期里别人改的东西抹掉。
   */
  const patchIndex = (
    patch: { mode?: ModeState; archives?: Record<string, SceneArchive>; active?: string[] | null },
    fields?: ReadonlyArray<'mode' | 'active' | 'archives'>,
  ): Promise<void> =>
    enqueueMutation(() => withProcessLock(async () => {
      const index = await readIndex(stateDir)
      const want = (f: 'mode' | 'active' | 'archives'): boolean => (fields ? fields.indexOf(f) >= 0 : patch[f] !== undefined)
      if (want('mode') && patch.mode !== undefined) index.mode = patch.mode
      if (want('archives') && patch.archives !== undefined) index.archives = patch.archives
      // active 复用「记忆启用集」语义（null = 全部启用）；进入模式时引擎收窄为 [S]。
      if (want('active') && patch.active !== undefined) index.active = patch.active
      await writeIndex(stateDir, index)
      await refresh()
    }))

  /**
   * 场景档案引擎专用：只写**一个场景**的档案（队列内按**逐场景增量**落盘）。
   *
   * 为什么不能走 `patchIndex({ archives })`：那个接口拿到的是
   * 一份**整表**，而整表是在队外读出来的 —— 引擎保存场景 A 的档案期间，另一个写者（HTTP op /
   * 模型工具 / 另一条引擎路径）保存了场景 B 的档案，前者落盘时会把 B 的整份覆盖掉。
   * 逐场景增量只动自己那一条，其余键保留队列内读到的值。
   */
  const saveArchive = (scene: string, archive: SceneArchive | null): Promise<void> =>
    enqueueMutation(() => withProcessLock(async () => {
      const index = await readIndex(stateDir)
      const archives = index.archives ?? {}
      if (archive === null) delete archives[scene]
      else archives[scene] = archive
      index.archives = archives
      await writeIndex(stateDir, index)
      await refresh()
    }))

  /** 场景档案引擎专用：读 mode/archives/active 切片（容忍缺失，缺省 = 无档案 + 自由模式 + 全部启用）。 */
  const readArchiveSlice = async (): Promise<{ mode: ModeState; archives: Record<string, SceneArchive>; active: string[] | null }> => {
    const index = await readIndex(stateDir)
    return { mode: index.mode ?? { scene: null, snapshot: null }, archives: index.archives ?? {}, active: normalizeActive(index.active) }
  }

  /**
   * 某个场景的完整档案（同步）：会话的**场景层**按它实时计算（档案改了，下一个
   * 请求就跟着变）。读不到索引时返回 `undefined`（= 这一层没话说，按全局算）—— 失败的方向
   * 必须是"少过滤"，不能是"把本会话的东西整个关光"。
   *
   * 这个失败方向是 fail-open 的：场景层消失期间，本该被场景隐藏的 MCP 服务器 / 技能 /
   * 工具表选项会短暂重新可见。所以恢复上报记一条运行时降级（兼容页可见），恢复后撤掉；
   * 只在状态翻转时上报，避免每次渲染都分配一条新记录。
   */
  let sceneArchiveReadAlerted = false
  const sceneArchiveOf = (scene: string): SceneArchive | undefined => {
    try {
      const archive = readIndexSync(stateDir).archives?.[scene]
      if (sceneArchiveReadAlerted) {
        sceneArchiveReadAlerted = false
        clearRuntimeNote('scene-archive-read')
      }
      return archive === undefined ? undefined : archive
    } catch {
      if (!sceneArchiveReadAlerted) {
        sceneArchiveReadAlerted = true
        noteRuntime({
          id: 'scene-archive-read',
          label: '场景档案读不出',
          kind: 'read',
          fallback: 'inform-only',
          detail: '记忆索引里的场景档案本轮读不出来：场景层暂时按「没有档案」处理，本该被场景隐藏的 MCP 服务器 / 技能 / 工具表选项会短暂重新可见。',
        })
      }
      return undefined
    }
  }

  /**
   * 某个场景档案里的人设绑定（同步）。读不到索引时返回 `undefined`（= 不过滤）——
   * 这里失败的方向必须是"多列几个人设"，不能是"把人设目录整个清空"。
   */
  const sceneSubagentsOf = (scene: string): string[] | undefined => {
    try {
      const archive = readIndexSync(stateDir).archives?.[scene]
      const list = archive && Array.isArray(archive.subagents) ? archive.subagents : undefined
      return list === undefined ? undefined : list.map((name) => String(name))
    } catch {
      return undefined
    }
  }

  // 注入文本出口。
  //
  // 历史：本服务先后把场景记忆做成"系统提示词段"（会被 persona complete 压掉）与
  // "写 AGENTS.md 文件"（预设不挂 dsh-agent-instructions 时到不了模型）。现在两条都交给
  // 注入通道（src/context-inject.ts）：每个 step 前把文本并进一条注入消息，任何预设都到得了。
  // 这里只留**同步取文本**的两个出口，注册/生命周期由 index.ts 的注入器统一管。
  //
  //   - `memoryText`：场景记忆段（记忆正文；`''` = 没有可注入的内容）。走**注入侧口径**
  //     （`requireSceneMemory`）：读失败抛异常，由注入通道报 `error` 并保留上一轮内容。
  //     界面投影用的是 `sceneMemory()`（不抛、退回上一轮），两者共用同一个 `requireSceneMemory`。
  //   - `promptText`：全局提示词正文 = 场景期间用场景提示词、平时用 AGENTS.md 正文。
  //     **不判"与文件重复"** —— 预设挂了官方 agent-instructions 时那份正文已经由文件送达
  //     （注入侧会跳过整个域），没挂时（极简）才需要注入兜底；判定在注入器的 `selectInjections` 里。
  const memoryProjection = (scope?: MemoryScopeOverride): SceneMemoryProjection => requireSceneMemory(scope)
  const workspaceMemoryText = (group: string, scope?: MemoryScopeOverride, budgetBytes?: number): string => workspaceMemory(group, scope, budgetBytes).text
  const workspaceMemoryProjection = (group: string, scope?: MemoryScopeOverride, budgetBytes?: number): SceneMemoryProjection => workspaceMemory(group, scope, budgetBytes)
  const memoryText = (scope?: MemoryScopeOverride): string => memoryProjection(scope).text
  // 场景段。与记忆段是**两次探测**：`probeSceneFilesSync` 没有内部缓存（signature 本身就是
  // 扫描的结果，缓存不了），代价是有界的一次目录树 stat（**不读正文**），换来两段各自渲染、
  // 各自去重 —— 只改场景描述时不会连带重发整段记忆正文。
  // 渲染本身在 `sceneCatalog()`（见上面「注入侧取数」那一节，读失败抛）。
  const sceneCatalogText = (scope?: MemoryScopeOverride): string => sceneCatalog(scope).text

  /** 写操作：串行队列内执行，成功后触发 refresh（失效缓存，下一请求即生效）。 */
  const runWrite = (task: () => Promise<any>) =>
    enqueueMutation(async () => {
      // 临界区只包写本身，refresh 放锁外：它只读盘，多挂一会儿只会让另一个宿主空等。
      const result = await withProcessLock(task)
      if (result && result.ok !== false) await refresh()
      return result
    })

  // 写操作清单：与下方 ops 表同文件同源维护（含此前漂移漏掉的
  // rules-attach / rules-detach / rules-trash-remove）；HTTP 端门禁由
  // index.ts 从本集合派生，勿在宿主端另抄一份。
  // 域 op 的显式上下文：成员就是本闭包内的读模型 / 写管道 / 入口，契约见 ops/ctx.ts。
  // 抽出去的 ops/*.ts 只通过它访问闭包，任何漏挂都会在 tsc 阶段报「Cannot find name」。
  const rc: MemoriesOpsCtx = {
    stateDir, memoriesRoot, scenesRoot, maxBytes,
    ...(deps.skillsTrashDir ? { skillsTrashDir: deps.skillsTrashDir } : {}),
    snapshot, invalidateSnapshot, sceneMemory, scenePrompt,
    scopeOverrideOf: (sessionId: string) => deps.scopeOverrideOf?.(sessionId),
    ...(deps.workspacesOf === undefined ? {} : { workspacesOf: deps.workspacesOf }),
    parseId, locateRule, refuseOutsideRoot, buildProjected, sceneRows: buildSceneRows,
    copyIntoMemoriesTrash, listAttachments, serializeRuleFile, serializeUpdatedFile,
    ensureLayout, presetExistsSync,
  }
  const memoryOps = buildMemoryOps(rc)
  const trashOps = buildTrashOps(rc)
  const sceneOps = buildSceneRecordOps(rc)

  const writeOps: ReadonlySet<string> = new Set([
    'rules-create', 'rules-update', 'rules-remove', 'rules-restore', 'rules-toggle', 'rules-import',
    'rules-set-index', 'rules-set-active', 'rules-create-scene', 'rules-update-scene', 'rules-remove-scene', 'rules-rebind-prompt',
    'rules-scene-lock',
    'rules-attach', 'rules-detach', 'rules-trash-remove',
    // 场景回收站（与记忆回收站 rules-trash-* 分开：那套管记忆正文，这套管场景记录与档案）
    'scene-trash-restore', 'scene-trash-delete',
  ])

  const ops: Record<string, (args: any) => Promise<any>> = {
    // 这三个「只读」op 也要进写队列：它们经 snapshot() → buildSnapshot 做悬空记录清理，
    // 而那次清理是**整份 index 覆盖写**。不入队时，一次并发的 rules-list 会把
    // rules-toggle 刚写入的开关用旧快照盖回去（用户点了开关、状态却弹回）。
    // 注意**不能**用 runWrite —— 那个还会 refresh()，会让只读 op 每次都作废快照缓存。
    'rules-list': (args) => enqueueMutation(() => memoryOps.rulesList(args || {})),
    'rules-read': (args) => enqueueMutation(() => memoryOps.rulesRead(args || {})),
    // 只读搜索：与 rules-list / rules-read 同一条队列（snapshot 可能触发索引清理写）。
    'rules-search': (args) => enqueueMutation(() => memoryOps.rulesSearch(args || {})),
    'rules-budget': () => memoryOps.rulesBudget(),
    'rules-diagnose': () => enqueueMutation(() => memoryOps.rulesDiagnose()),
    'rules-create': (args) => runWrite(() => memoryOps.rulesCreate(args || {})),
    'rules-import': (args) => runWrite(() => memoryOps.rulesImport(args || {})),
    'rules-update': (args) => runWrite(() => memoryOps.rulesUpdate(args || {})),
    'rules-remove': (args) => runWrite(() => trashOps.rulesRemove(args || {})),
    'rules-restore': (args) => runWrite(() => trashOps.rulesRestore(args || {})),
    'rules-trash-list': () => trashOps.rulesTrashList(),
    // 回收站「详情」：跨域只读预览（记忆 / 技能 / 提示词 / 人设 / 场景五类的条目都能查）。
    // 只 lstat + 递归读文件，不写任何东西 ⇒ 不进写队列、也不 refresh 快照。
    // 登记在 op-registry 的 `readonly` 一档：**锁定期间照样能看**（锁的是写，不是看）。
    'trash-preview': (args) => trashOps.trashPreview(args || {}),
    'rules-trash-remove': (args) => runWrite(() => trashOps.rulesTrashRemove(args || {})),
    'rules-attach': (args) => runWrite(() => memoryOps.rulesAttach(args || {})),
    'rules-detach': (args) => runWrite(() => memoryOps.rulesDetach(args || {})),
    'rules-toggle': (args) => runWrite(() => memoryOps.rulesToggle(args || {})),
    'rules-set-index': (args) => runWrite(() => memoryOps.rulesSetIndex(args || {})),
    'rules-set-active': (args) => runWrite(() => sceneOps.rulesSetActive(args || {})),
    'rules-create-scene': (args) => runWrite(() => sceneOps.rulesCreateScene(args || {})),
    'rules-update-scene': (args) => runWrite(() => sceneOps.rulesUpdateScene(args || {})),
    'rules-scene-lock': (args) => runWrite(() => sceneOps.rulesSceneLock(args || {})),
    'rules-remove-scene': (args) => runWrite(() => sceneOps.rulesRemoveScene(args || {})),
    'scene-trash-list': () => sceneOps.sceneTrashList(),
    'scene-trash-restore': (args) => runWrite(() => sceneOps.sceneTrashRestore(args || {})),
    'scene-trash-delete': (args) => runWrite(() => sceneOps.sceneTrashDelete(args || {})),
    'rules-rebind-prompt': (args) => runWrite(() => sceneOps.rulesRebindPrompt(args || {})),

    // 一键修复：索引被隔离后唯一的出口。它不"改"状态，是把已被改名移走的
    // 索引装回原位，所以**不走 runWrite / 也不进普通写队列之外的保护** —— 但必须入队：
    // 隔离期间其它 op 全被 writeIndex 拒着，队列里可能正排着几个失败的写，让修复与它们
    // 串行比让它在中间插入更安全（修完的那一刻，队列前面的失败项已经各自报过错）。
    'memories-index-repair': () => enqueueMutation(async () => {
      const repaired = await repairFromQuarantine(stateDir)
      if (repaired === null) {
        return {
          ok: false,
          error: '修复失败：隔离留存的索引文件仍无法解析，已保留现场。'
            + '请手工检查 .corrupt-* 文件后重启 DSH，或删除它与隔离标记从零开始。',
        }
      }
      return {
        ok: true,
        message: '已修复：记忆索引已从隔离留存文件恢复，写入保护已解除。',
        scenes: Object.keys(repaired.scenes || {}).length,
        rules: Object.keys(repaired.rules || {}).length,
      }
    }),
  }

  const service: MemoriesService = {
    ops,
    writeOps,
    memoryText,
    memoryProjection,
    sceneWithMemoryProjection,
    workspaceMemoryText,
    workspaceMemoryProjection,
    sceneCatalogText,
    promptText,
    promptFiles,
    promptBaselineText,
    refresh,
    dispose: () => sceneMemoryView.dispose(),
    patchIndex,
    saveArchive,
    readArchiveSlice,
    sceneArchiveOf,
    sceneSubagentsOf,
    sceneLocks: async (): Promise<Record<string, boolean>> => {
      const index = await readIndex(stateDir)
      const out: Record<string, boolean> = {}
      for (const [name, rec] of Object.entries(index.scenes || {})) {
        if (rec && rec.locked === true) out[name] = true
      }
      return out
    },
    // 自动记忆管线的第二个调用方（见接口注释）：四样都是本域内部已有的能力，这里只是
    // 明确地交出去，不新增实现。
    autoAccess: {
      snapshot,
      // 笔记库有自己的根与自己的索引；门禁读它，不能拿用户记忆快照顶替。
      // 不写索引清理：预演在写锁外跑，写清理会与真正的写入并发。
      autoSnapshot: () => buildSnapshot(autoNotesRoot, autoNotesRoot, { writeCleanup: false }),
      serializeRuleFile,
      // 同步版：注入的 `text(agent)` 没有 await 的位置。读不到索引就当"没有启用场景"，
      // 失败方向是"少注入场景层"而不是"把工作区层也关掉"。
      activeSceneSync: (scope?: MemoryScopeOverride): string | null => {
        try {
          return enabledSceneOf(readIndexSync(stateDir), scope?.scene)
        } catch {
          return null
        }
      },
      memoriesRoot,
      /** 自主记忆自己的根目录（装配 learner 时传它，别再传 memoriesRoot）。 */
      autoNotesRoot,
      stateDir,
      // 自动段与手写段共用同一个盘：两块都进同一次对话的上下文，各算一份就没人说得清
      // "一共能吃多少"。
      maxBytes,
      invalidateSnapshot,
      rebuildCatalog,
    },
  }
  return service
}
