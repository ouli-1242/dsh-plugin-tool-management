// 场景 / 工作区 / 场景目录记忆段的注入投影与缓存。
//
// 每次装配只做「读索引 + stat 遍历」的廉价探测，指纹不变直接返回上次结果；
// 三段缓存按会话作用域分桶（键含覆盖指纹），写操作与目录监听只负责提前失效。

import { watchDirectories } from '../skills/dir-watch.js'
import {
  GLOBAL_SCENE, SCENE_CATALOG_MAX_BYTES, SCENE_MEMORY_NOTE, SCENE_MEMORY_NOTE_PARTIAL, byteLen,
} from './constants.js'
import { isIndexQuarantined, readIndexSync } from './index-io.js'
import type { MemoryScopeOverride, SceneMemoryProjection } from './memories-types.js'
import { signatureOfIndex } from './projection.js'
import {
  probeSceneFilesSync, renderSceneCatalog, renderSceneMemory, renderWorkspaceMemory,
} from './snapshot.js'

/** 场景记忆段读模型：注入侧带缓存读取，界面侧不抛异常。 */
export function createSceneMemoryCache(deps: {
  stateDir: string
  memoriesRoot: string
  maxBytes: number
}) {
  const { stateDir, memoriesRoot, maxBytes } = deps

  // ── 场景记忆段（两相扫描 + 指纹缓存）──────────────────────────────────────
  //
  // 段文本 = 活动场景（`_shared` ∪ index.active，缺失时全部）下所有 .md 正文，
  // 按「场景顺序 → 记忆名」确定性拼接；超预算按同一顺序确定性截断并追加固定标记。
  // 禁止时间戳/计数：否则每请求都变，前缀缓存永远不命中。
  //
  // 每次装配：只做「读索引 + stat 遍历」的廉价探测；指纹不变直接返回上次结果，
  // 指纹一变（切场景 / 改文件 / 外部编辑器改文件 / 改 enabled）才重读正文并重排。
  // 为什么不选 fs.watch 方案见 snapshot.ts 的「两相扫描」注释。

  // ⚠️ 这两份缓存**必须是 Map**：会话作用域让"同一份磁盘、不同会话"能算出两份
  // 不同的段。单槽缓存下 A 算完 B 直接用 —— 症状是「A 的场景记忆出现在 B 的上下文里」，
  // 而且它不报错、只在两个会话交替使用时出现，是最难查的一类。键 = 会话作用域的指纹，
  // 上限 16 条 LRU（会话数量级远小于这个数，超了只说明有大量一次性会话）。
  const SCENE_CACHE_MAX = 16
  const sceneCache = new Map<string, { signature: string; value: SceneMemoryProjection }>()
  const sceneCatalogCache = new Map<string, { signature: string; value: SceneMemoryProjection }>()
  const wsCache = new Map<string, { signature: string; value: SceneMemoryProjection }>()
  /** 取一条缓存并把它移到队尾（Map 保序 ⇒ 头部就是最久没用的那条）。 */
  const cacheGet = <T>(cache: Map<string, T>, key: string): T | undefined => {
    const hit = cache.get(key)
    if (hit === undefined) return undefined
    cache.delete(key)
    cache.set(key, hit)
    return hit
  }
  /** 写一条缓存并按上限淘汰最久没用的。 */
  const cacheSet = <T>(cache: Map<string, T>, key: string, value: T): void => {
    cache.delete(key)
    cache.set(key, value)
    while (cache.size > SCENE_CACHE_MAX) {
      const oldest = cache.keys().next()
      if (oldest.done === true) break
      cache.delete(oldest.value)
    }
  }
  /**
   * 会话作用域的缓存键：会话 id + 覆盖指纹。取不到会话 id 时按全局（空串）。
   *
   * 为什么把覆盖也编进键：同一个会话切场景之后段要重算，而它的 signature 已经变了；
   * 但"覆盖被清空回到全局"这种变化下 signature 未必变（比如覆盖只是把某条记忆关掉又打开），
   * 键里带上覆盖就能保证两种状态各自命中各自的缓存。
   */
  const scopeKeyOf = (scope: MemoryScopeOverride | undefined): string =>
    scope === undefined
      ? ''
      : [
        scope.sessionId ?? '',
        scope.scene === undefined ? '\u0002global' : scope.scene === null ? '\u0002none' : scope.scene,
        JSON.stringify(scope.memory ?? {}),
      ].join('\u0000')

  // ── 注入侧取数：读失败必须出声────────────────────────
  //
  // 注入通道把 `text()` 返回的空串读成"这一轮没有内容"；若该域此前发布过，它会据此发一条
  // 「已清空 —— 此前注入的同类内容不再有效」。但空串有两个来源：**真的没内容**与**读失败**。
  // 后者发「已清空」就是对模型说谎（第一性目的是"让模型看见现在是什么"），而且这条谎在界面上
  // 被报成正常的 `empty`（琥珀只留给"该投却没投"），唯一痕迹是模型行为异常。
  //
  // 所以下面 `require*` 那几个出口在 **非 ENOENT** 的 IO 失败上抛异常 —— 注入通道据此报
  // `error`、跳过该域、**不发「已清空」**，上一轮内容原样留着，恢复可读后自动重发。
  // `ENOENT`（文件 / 目录不存在 = 全新用户或刚删掉）仍按正常空处理，不误报。
  //
  // 判据只有一份（`isAbsentError` 与 `readIndexSync` 的不可信标记），差别只在**处置**：
  // 界面投影（`rulesList` 的内存占用条、`scenePrompt`）走下面**不抛**的包装 —— 一次读失败
  // 不该把整个记忆列表页弄崩，那种处置由注入实况的琥珀来承担。
  //
  // 边界（写清楚免得后来者以为漏改）：技能 / MCP / 子智能体三个域**结构上不会**出现这种假
  // 「已清空」—— 它们是 SWR 缓存，计算失败时保留上一次的值，因此只可能"没能更新"，
  // 不可能从"有内容"变成"空串"；`''` 只在真的渲染不出东西时出现。
  const emptySceneMemory = (): SceneMemoryProjection =>
    ({ text: '', body: '', tail: '', bytes: 0, truncated: false, maxBytes, scenes: [], items: [], dropped: [], blocks: [] })

  /** 索引读不到 / 解析不了 → 注入侧必须报「取数失败」，而不是把"全部未启用"当成"用户清空了记忆"。 */
  const assertIndexReadable = (): void => {
    if (isIndexQuarantined(stateDir)) throw new Error('记忆索引当前读不到，无法确定哪些记忆处于启用状态')
  }

  // ── 探测结果缓存（目录监听 + TTL 兜底）────────────────────────────────────
  //
  // 为什么需要：`probeSceneFilesSync` 是一次**完整目录树**的 readdirSync + 每文件 statSync，
  // 而注入通道每个 step 都要同步取一次文本（scene 与 memory 两域各一次，入参相同）。
  // 实测 2000 个记忆文件 ≈ 23 ms/次，每步 46 ms 全在事件循环上。
  //
  // 为什么不能只靠监听：worker 崩溃 / 某个目录挂不上都**不会**回报（`attached()` 只说
  // "有没有挂上过"），把"监听还在"当成前提，静默失效就会变成永久返回旧内容 —— 那正是
  // 本模块一直在避免的形态。所以监听只用来**提前**失效，TTL 才是兜底：
  //   · 监听挂着 → 命中缓存，watcher 一报变化立刻清；最坏 TTL 过期。
  //   · 监听没挂上 → 不进缓存，保持原来的每次探测。
  //
  // 键 = memoriesRoot + 索引指纹 + 会话覆盖指纹（`probeSceneFilesSync` 的入参三要素），
  // 值 = probe 结果。会话覆盖不同 → 不同条目，与两份段缓存同一口径。
  const PROBE_CACHE_TTL_MS = 5000
  const probeCache = new Map<string, { at: number; value: ReturnType<typeof probeSceneFilesSync> }>()
  /**
   * 监听没挂上时多久重试一次。
   *
   * 为什么不能"试一次就认命"：`watchDirectories` 在目录**当时不存在**时直接返回未挂上，
   * 而全新用户的记忆根目录是在第一次写记忆时才建出来的 —— 一次性的装配会让这个进程
   * 从此永远拿不到缓存（每步仍全树 stat）。也不能每步都重试：没挂上时每步新建一个
   * worker。30s 是两者的折中：最坏多付 30s 的无缓存，之后自动回到稳态。
   *
   * 同时兼作"worker 已崩"的复活间隔 —— 崩溃同样只表现为 `attached()` 为 false。
   */
  const WATCH_RETRY_MS = 30000
  let memoriesWatch: { dispose(): void; attached(): boolean } | null = null
  let memoriesWatchAt = 0
  /** 清空探测缓存（watcher 报变化 / 写操作后 / 索引不可信时）。 */
  const clearProbeCache = (): void => { probeCache.clear() }
  /**
   * 取数时确保监听在。**推迟到首次使用**：apply 期 `roots()` / 目录物化会读宿主目录，
   * 而这里只需要一个已存在的目录。
   *
   * `attached()` 是异步回来的：刚建出来的那一两拍必然读到 false。所以"没挂上"的重试
   * 只在距上次装配超过 `WATCH_RETRY_MS` 时发生 —— 否则每步都会拆了重建一个 worker。
   */
  const ensureMemoriesWatch = (): void => {
    const now = Date.now()
    if (memoriesWatch !== null) {
      if (memoriesWatch.attached()) return
      if (now - memoriesWatchAt < WATCH_RETRY_MS) return
      try { memoriesWatch.dispose() } catch { /* 旧的拆不掉也不挡新建 */ }
      memoriesWatch = null
    }
    memoriesWatchAt = now
    try {
      memoriesWatch = watchDirectories([memoriesRoot], clearProbeCache)
    } catch {
      memoriesWatch = null // 建不出 worker = 没有监听，缓存靠 TTL（见上面的取舍）
    }
  }
  /** 探测：监听挂着时走缓存，否则直连（`clearProbeCache` 之后必然直连一次）。 */
  function probeWithCache(
    index: Parameters<typeof probeSceneFilesSync>[1],
    override: { scene?: string | null; memory?: Record<string, boolean> },
  ): ReturnType<typeof probeSceneFilesSync> {
    ensureMemoriesWatch()
    const watched = memoriesWatch !== null && memoriesWatch.attached()
    if (!watched) return probeSceneFilesSync(memoriesRoot, index, false, override)
    const key = memoriesRoot + '\u0000' + signatureOfIndex(index) + '\u0000' + scopeKeyOf(override as MemoryScopeOverride | undefined)
    // 命中要回移：否则淘汰的是最早写入的那条，而不是最久没用的那条（活跃会话会被挤掉）。
    const hit = cacheGet(probeCache, key)
    if (hit !== undefined && Date.now() - hit.at < PROBE_CACHE_TTL_MS) return hit.value
    const value = probeSceneFilesSync(memoriesRoot, index, false, override)
    probeCache.set(key, { at: Date.now(), value })
    // 上限 100 条：键里带会话覆盖，会话多时会有很多条；同一时刻活跃的会话远少于此。
    while (probeCache.size > 100) {
      const oldest = probeCache.keys().next()
      if (oldest.done === true) break
      probeCache.delete(oldest.value)
    }
    return value
  }

  /**
   * 记忆段：注入侧口径（索引不可信或目录读不动 → 抛）。
   *
   * 这里用的是记忆域**整份**预算：`renderSceneMemory` 一次渲染全局桶 + 场景桶，两者
   * 共用 `rulesMaxBytes` 那一个总盘。工作区桶是另一份渲染，它的预算在调用侧扣掉全局段
   * 之后才给（`workspaceMemory`），所以不能在这里提前分掉。
   */
  function requireSceneMemory(scope?: MemoryScopeOverride): SceneMemoryProjection {
    const index = readIndexSync(stateDir)
    assertIndexReadable() // 抛在这里 ⇒ 下面必然处于「索引可信」状态，无需再传 forceDisabled
    const override = { scene: scope?.scene, memory: scope?.memory }
    const probe = probeWithCache(index, override)
    const key = scopeKeyOf(scope)
    const hit = cacheGet(sceneCache, key)
    if (hit !== undefined && hit.signature === probe.signature) return hit.value
    const value = renderSceneMemory(probe, index, maxBytes, override.scene)
    cacheSet(sceneCache, key, { signature: probe.signature, value })
    return value
  }

  /**
   * 记忆段（界面 / CRUD 口径）：读失败**不抛**，退回上一轮算出来的那份（没有才退空投影）。
   *
   * 为什么退上一轮而不是空投影：界面上的内存占用条突然归零会让用户以为记忆没了；上一轮那个数
   * 是**已知的最后一份真相**，与注入侧"保留上一轮内容"同一取向。故障本身由注入实况报 `error`。
   */
  function sceneMemory(scope?: MemoryScopeOverride): SceneMemoryProjection {
    try { return requireSceneMemory(scope) } catch {
      // 退回**本会话**上一轮算出来的那份（没有才退空投影）：退到别的会话那份就是串内容。
      return cacheGet(sceneCache, scopeKeyOf(scope))?.value ?? emptySceneMemory()
    }
  }

  /**
   * 工作区记忆段：`_ws/<hash16>` 下的用户手写条目，只在本项目成立。
   *
   * 与场景段分开成一条消息：一条"这个仓库用 pnpm"混进"任何对话都成立"的块里，模型会把它
   * 当成通用规则。段内容只由本工作区那一组决定，与"当前启用哪个场景"无关。
   *
   * @param workspaceGroup 目标组；空串 = 本会话没有工作区身份，整段为空（不注入）。
   * @param scope 会话覆盖（只影响缓存分桶与逐条开关）。
   */
  function workspaceMemory(workspaceGroup: string, scope?: MemoryScopeOverride, budgetBytes?: number): SceneMemoryProjection {
    if (workspaceGroup === '') return emptySceneMemory()
    // 预算可以与场景记忆段不同：两块共用一个总盘时，工作区那段只能拿剩下的部分。
    const limit = Number.isFinite(budgetBytes) && (budgetBytes as number) > 0 ? (budgetBytes as number) : maxBytes
    const index = readIndexSync(stateDir)
    assertIndexReadable()
    const override = { scene: scope?.scene, memory: scope?.memory }
    const probe = probeWithCache(index, override)
    const key = 'ws\u0000' + workspaceGroup + '\u0000' + limit + '\u0000' + scopeKeyOf(scope)
    const hit = cacheGet(wsCache, key)
    if (hit !== undefined && hit.signature === probe.signature) return hit.value
    const value = renderWorkspaceMemory(probe, workspaceGroup, limit)
    cacheSet(wsCache, key, { signature: probe.signature, value })
    return value
  }

  /**
   * 「场景 + 场景记忆」合并段：场景说明行紧跟着它的记忆条目，同一个域发出去。
   *
   * 为什么合并：场景说明回答「现在在哪个场景、这个场景是干什么的」，场景记忆是「这个场景下
   * 记了哪些条目」—— 两者是同一个问题的框架与内容。拆成两个域时模型读到的顺序是
   * 「场景说明 …（隔一段全局记忆）… 场景记忆」，中间夹着任何别的东西都会让 `## Scene Memories: X`
   * 与它的说明分成两处，模型得自己回头对齐。
   *
   * 全局记忆与自主·全局仍留在 `memoryGlobal` 域：它们在**任何**对话里都成立，不属于某个
   * 场景，混进来会让「全局」与「本场景」的边界消失。
   *
   * 预算：场景说明行固定先扣，剩下的给条目 —— 说明是框架，永远该在场。
   */
  function sceneWithMemoryProjection(scope?: MemoryScopeOverride): SceneMemoryProjection {
    const catalog = sceneCatalog(scope)
    const memory = requireSceneMemory(scope)
    // 只取**非全局桶**的条目：全局记忆留在 `memoryGlobal` 域（它在任何对话里都成立，
    // 不属于某个场景）。留着会让这一域的顺序变成「场景说明 → 全局记忆 → 场景记忆」，
    // 场景说明与它的条目又被隔开 —— 那正是这次要修的东西。
    const sceneBlocks = memory.blocks.filter(function (b) { return b.scene !== GLOBAL_SCENE })
    // 没有启用任何场景（catalog 为空）→ 这一域没有任何东西可发。
    // 不退回整段记忆：全局记忆归 `memoryGlobal`，两边都发会让它出现两遍。
    if (catalog.text === '' || sceneBlocks.length === 0) {
      if (catalog.text === '') return { text: '', body: '', tail: '', bytes: 0, truncated: catalog.truncated, maxBytes: catalog.maxBytes, scenes: [], items: [], dropped: [], blocks: [] }
    }
    // 场景说明行在前，该场景的条目紧跟其后：先读「在哪个场景」，再读这个场景记了什么。
    const catalogText = catalog.text.replace(/\s+$/, '')
    // 逐块重建正文：`blocks[].block` 只有条目本身，分组标题在 `group` 里（`Scene Memories: <名>`）。
    // 同一个场景的标题只在**首条**出现 —— 与 `renderSceneMemory` 的 `header` 语义一致。
    const chunks: string[] = []
    let lastGroup: string | null = null
    for (const b of sceneBlocks) {
      if (b.group !== lastGroup) {
        lastGroup = b.group
        chunks.push('## ' + b.group)
      }
      chunks.push(b.block)
    }
    const body = chunks.join('\n\n').replace(/\n{3,}/g, '\n\n')
    const parts: string[] = [catalogText]
    if (body !== '') parts.push(body)
    const note = catalog.truncated || memory.truncated ? SCENE_MEMORY_NOTE_PARTIAL : SCENE_MEMORY_NOTE
    const text = parts.join('\n\n') + '\n\n' + note
    return {
      text,
      body: parts.join('\n\n'),
      tail: '',
      bytes: byteLen(text),
      truncated: catalog.truncated || memory.truncated,
      maxBytes: catalog.maxBytes,
      scenes: catalog.scenes,
      items: memory.items.filter(function (it) { return it.scene !== GLOBAL_SCENE }),
      dropped: memory.dropped.filter(function (it) { return it.scene !== GLOBAL_SCENE }),
      blocks: sceneBlocks,
    }
  }
  /** 场景段：只有注入侧一个消费者，直接按注入口径（读失败抛）。 */
  function sceneCatalog(scope?: MemoryScopeOverride): SceneMemoryProjection {
    const index = readIndexSync(stateDir)
    assertIndexReadable()
    const override = { scene: scope?.scene, memory: scope?.memory }
    const probe = probeWithCache(index, override)
    const key = scopeKeyOf(scope)
    const hit = cacheGet(sceneCatalogCache, key)
    if (hit !== undefined && hit.signature === probe.signature) return hit.value
    const value = renderSceneCatalog(probe, index, SCENE_CATALOG_MAX_BYTES, override.scene)
    cacheSet(sceneCatalogCache, key, { signature: probe.signature, value })
    return value
  }

  /** 写操作后清空场景段缓存与探测缓存（watcher 报变化时也会清探测缓存）。 */
  const clearSceneCaches = (): void => {
    sceneCache.clear()
    sceneCatalogCache.clear()
    clearProbeCache()
  }

  /** 卸载时停掉目录监听并清空探测缓存。 */
  const dispose = (): void => {
    try { memoriesWatch?.dispose() } catch { /* 卸载路径上不留抛错 */ }
    memoriesWatch = null
    probeCache.clear()
  }

  return {
    assertIndexReadable,
    requireSceneMemory,
    sceneMemory,
    workspaceMemory,
    sceneWithMemoryProjection,
    sceneCatalog,
    clearSceneCaches,
    dispose,
  }
}
