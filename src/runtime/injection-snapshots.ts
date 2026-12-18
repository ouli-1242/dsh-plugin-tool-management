// 注入快照构建：手写记忆域文本、自动记忆投影、场景 / 全局 / 工作区三域增量快照。
// 纯读取与快照缓存更新；记忆写入、学习状态与计划撤销由调用方注入。
import { subagentDepthOf } from '../context-inject.js'
import type { IncrementalSnapshot } from '../context-inject-contract.js'
import { noteStyleLineOf, workspaceHashOf } from '../evolution/config.js'
import { autoIncrementalModeKey, autoSnapshotKey, compactionEpochOf, readAutoSnapshot, writeAutoSnapshot, type AutoSnapshot } from '../evolution/runtime.js'
import type { createLearner } from '../evolution/write.js'
import { createEvolutionRuntime } from '../evolution/runtime.js'
import { COMBINED_MEMORY_NOTE, COMBINED_MEMORY_NOTE_PARTIAL, GLOBAL_MEMORY_NOTE, GLOBAL_MEMORY_NOTE_PARTIAL, GLOBAL_SCENE, WORKSPACE_GROUP_PREFIX, WORKSPACE_MEMORY_HEADING, WORKSPACE_MEMORY_NOTE, WORKSPACE_MEMORY_NOTE_PARTIAL } from '../memories/constants.js'
import { appendToSceneGroup } from '../memories/projection.js'
import { renderAutoLayer, type AutoLayer } from '../memories/render-auto.js'
import type { createMemoriesService } from '../memories/service.js'
import type { MemoryScopeOverride } from '../memories/service.js'
import { sessionIdentityOf } from '../scope/resolve.js'
import { workspaceMemoryKeyOf } from '../scope/workspace-key.js'

/** 注入快照构建的依赖：记忆服务、自主记忆运行时与作用域解析。 */
export interface InjectionSnapshotDeps {
  memoriesService: ReturnType<typeof createMemoriesService>
  evolutionRuntime: ReturnType<typeof createEvolutionRuntime>
  autoLearner: ReturnType<typeof createLearner>
  memoryScopeOf(agent: unknown): MemoryScopeOverride | undefined
}

/** 注入快照构建面：各域同步取文本与增量快照。 */
export interface InjectionSnapshots {
  sceneSnapshot(agent: unknown): IncrementalSnapshot
  memoryGlobalSnapshot(agent: unknown): IncrementalSnapshot
  memoryGlobalText(agent: unknown): string
  memoryWorkspaceSnapshot(agent: unknown): IncrementalSnapshot
  workspaceGroupOf(agent: unknown): string
}

/** 创建注入快照函数组。 */
export function createInjectionSnapshots(deps: InjectionSnapshotDeps): InjectionSnapshots {
  const { memoriesService, evolutionRuntime, autoLearner, memoryScopeOf } = deps
function memoryDomainText(agent: unknown): string {
  return memoriesService.memoryText(memoryScopeOf(agent))
}

/**
 * 自动记忆某一层的注入正文（按会话快照）。
 *
 * 只有 depth 0 有（与记忆域同一条 `applicableTo`：子代理的上下文要收敛为
 * 「角色 + 任务」，而自动记忆是父会话的处境）。
 *
 * **永不抛**：自动段只是附加信息，坏了就当没有；注入失败会让整段上下文停摆，
 * 而自动段是可选内容。读不动用户记忆时预算按 0 算，不让它连累自动段。
 */
interface AutoDomainProjection {
  text: string
  body: string
  truncated: boolean
  picked: Array<{ id: string; line: string }>
  /** 渲染环境签名（复用会话快照键）；变了就让增量回全量。 */
  mode: string
  /** 当前笔记风格的注入行；默认档为空。全局合并块用它，工作区块已拼进 `text`。 */
  styleLine: string
}
const emptyAutoProjection = (): AutoDomainProjection =>
  ({ text: '', body: '', truncated: false, picked: [], mode: '', styleLine: '' })

function autoDomainProjection(layer: AutoLayer, agent: unknown): AutoDomainProjection {
  try {
    if (subagentDepthOf(agent) !== 0) return emptyAutoProjection()
    if (!agent || typeof agent !== 'object') return emptyAutoProjection()
    const identity = sessionIdentityOf(agent)
    const sid = identity?.sessionId ?? undefined
    const cwd = identity?.cwd
    const scopeKey = cwd ? workspaceMemoryKeyOf(cwd) : undefined
    const cfg = evolutionRuntime.effectiveSync(scopeKey, sid)
    // 注入没有独立开关：层的开关一关，这一层已有的条目也不再进上下文，只剩风格行。
    //
    // 所以这里不能整段返回空：风格行是「以后怎么写」的写作规范，而 `memory_manager_note` 的工具
    // 描述明确让模型 `follow the style line in the learned-notes section`。整段清空会让
    // 那句指引指向一个不存在的段落，模型只能退回默认档 —— 用户选了「详细 / 极简 / 自定义」，
    // 期间学的笔记却全按默认写，界面还显示风格已保存。
    // 两层各有自己的开关：关掉一层 = 不再学这一层，也不再注入这一层已有的条目。
    // 注入器的域开关对这两块仍然生效；这里的层开关是自动记忆自己的门。
    if (layer === 'global' ? !cfg.learnGlobal : !cfg.learnWorkspace) return emptyAutoProjection()

    const scene = memoriesService.autoAccess.activeSceneSync(memoryScopeOf(agent)) ?? undefined
    const enabledScenes = new Set<string>(scene ? [scene] : [])
    const view = evolutionRuntime.view()

    // 手写记忆段占掉的字节：自动段是共享总盘里**排在它后面**的那一块，必须知道还剩多少。
    // 读不动按 0 算 —— 自动段只是附加信息，不能因为手写段读失败就整段不注入。
    let userSegmentBytes = 0
    try { userSegmentBytes = Buffer.byteLength(memoryDomainText(agent), 'utf8') } catch { userSegmentBytes = 0 }
    // 工作区记忆也排在自主段之前（丢弃顺序：工作区自主 → 全局自主 → 工作区记忆 →
    // 场景记忆 → 全局记忆），所以两层自主段都要先把它扣掉。扣漏了，两块各自以为还有
    // 整个总盘，加起来就超了。
    let userWorkspaceBytes = 0
    try {
      const group = workspaceGroupOf(agent)
      if (group !== '') userWorkspaceBytes = Buffer.byteLength(memoriesService.workspaceMemoryText(group, memoryScopeOf(agent)), 'utf8')
    } catch { userWorkspaceBytes = 0 }
    // 非默认风格要告诉模型：它是**写作规范**，与"现在有没有条目可注入"无关。
    //
    // 早先的判据是「全局块为空时才由工作区块兜底」，于是全新用户 / 升级后还没有任何
    // 自主笔记时，两段都不发风格行 —— 而工具描述让模型"follow the style line in the
    // learned-notes section when present"。结果：用户选了「详细 / 极简 / 自定义」，
    // 最先学、也最关键的那批笔记仍按默认档写，界面却显示已保存。
    //
    // 现在只按「谁携带」分工：全局层一律带；全局层关掉时才由工作区层带。两层都关
    // 本来就不注入任何东西，风格行也无处可去。
    const styleLine = (layer === 'global' || !cfg.learnGlobal)
      ? noteStyleLineOf(cfg.noteStyle, cfg.customNoteStyles)
      : ''

    // 快照键含 revision（用户动作后重建本会话的段）；增量模式键**不含** —— 学习 / 确认 /
    // 删除本来就会改变条目集合，差集能表达成 `+ / -`；把 revision 并进模式键只会让每次
    // 学习都判"环境变了"而回全量，增量等于没做。总盘 / 已占字节 / 场景 / 工作区 / 开关
    // 仍在模式键里：手写段变大变小都要让自动段按新余量重算。
    // catalog 的身份：见 `AutoSnapshotKeyParts.catalogKey` —— 少了它，启动期
    // 「重建还没完成时写下的空段」会被一直复用，整场会话看不到自主记忆。
    const catalogEntries = Object.values(view.catalog.entries)
    const catalogKey = view.catalog.builtAt + ':' + catalogEntries.length
    // `catalogKey` **不进** `modeParts`（只进快照键）。
    //
    // 它是缓存身份：条目数管「多了 / 少了」、`builtAt` 管「正文被重写」，用来判断能不能
    // 复用上一次渲染的正文。而 `mode` 回答的是另一个问题 —— 这一步发**全量还是差集**。
    //
    // 放进 mode 的后果：每学一条新笔记，条目数与 `builtAt` 都变 → mode 变 →
    // `planIncremental` 判「环境变了」回全量 → 全局记忆与工作区记忆整块重发。
    // 而条目集合的变化本来就能被 `diffIncremental` 表达成 `+ / ~ / -`，那正是差集存在的理由。
    //
    // 启动期那个陷阱（catalog 异步重建完成前写下空段快照）由快照键挡住：它仍含
    // `catalogKey`，重建完成后键一变就重渲染，不需要在 mode 里再放一份。
    const modeParts = {
      layer,
      ...(sid !== undefined ? { sessionId: sid } : {}),
      ...(cfg.workspaceHash !== undefined ? { workspaceHash: cfg.workspaceHash } : {}),
      // `scenes` 进快照键但**不进 mode**（由 `autoIncrementalModeKey` 清零，见那里）：
      // 自主记忆按**层**分组（全局 / 工作区），不按场景分组 —— 条目本身与场景无关，
      // 那一段的结构不会因为换了场景而变。而进入 / 退出场景时 `enabledScenes` 从 `[]`
      // 变成 `['写作']`，留在 mode 里会让全局域与工作区域都判「环境变了」整块重发，
      // 它们的内容却一个字都没变。条目集合的变化由 entries 差集表达。
      scenes: [...enabledScenes],
      enabled: cfg.enabled,
      totalBytes: memoriesService.autoAccess.maxBytes,
      reservedBytes: userSegmentBytes + userWorkspaceBytes,
      // 风格变了要重渲染：工作区块的正文里带着风格行，不能等下一次无关的 revision。
      noteStyle: cfg.noteStyle,
      customNoteStyles: cfg.customNoteStyles.map((s) => `${s.id}:${s.name}:${s.guide}`).join('\u0000'),
      // 压缩后回全量：差集是相对「模型上下文里已有上一版整段」算的，而压缩把那份
      // 正文折进了摘要（摘要里没有它）。代数一变，这一层自然判"环境变了"重发整段。
      compactionEpoch: compactionEpochOf(sid),
    }
    const key = autoSnapshotKey({ ...modeParts, catalogKey, revision: view.state.watermarks.autoRevision ?? 0 })
    const mode = autoIncrementalModeKey(modeParts)
    const prev = readAutoSnapshot(agent, layer)
    if (prev && prev.key === key) {
      // `??` 兜住热重载前写下的旧快照（那个形状没有这三个字段）：宁可这一轮少一块
      // 自动正文，也不能让 `undefined` 流进合并块。
      return { text: prev.text, body: prev.body ?? '', truncated: prev.truncated === true, picked: prev.picked ?? [], mode, styleLine }
    }

    // 工作区层排在全局层之后：全局自主段已经吃掉的字节也要先扣掉，否则两块各自
    // 以为还有整个总盘，加起来就超了。
    //
    // 扣的是**合并块真正用到的字节**（`body`），不是 `text`：`text` 还带着收尾语与
    // 风格行，而全局那块并进 `## Always-on memories` 时只取 `body`，收尾语由合并块
    // 自己给一句。按 `text` 扣会多扣上百字节 —— 工作区那块于是少放一条本来放得下的
    // 笔记，而总盘其实还有余量。
    const globalAutoBytes = layer === 'global'
      ? 0
      : Buffer.byteLength(autoDomainProjection('global', agent).body, 'utf8')
    const result = renderAutoLayer(layer, {
      // 条目一条都不进的情况由上面的层开关提前返回处理了；走到这里就是这一层开着。
      entries: Object.values(view.catalog.entries),
      state: view.state,
      scope: {
        ...(cfg.workspaceHash !== undefined ? { workspaceHash: cfg.workspaceHash } : {}),
        ...(sid !== undefined ? { sessionId: sid } : {}),
        enabledScenes,
      },
      totalBytes: memoriesService.autoAccess.maxBytes,
      reservedBytes: userSegmentBytes + userWorkspaceBytes + globalAutoBytes,
      noteStyleLine: styleLine,
    })
    const snap: AutoSnapshot = {
      key,
      text: result.text,
      body: result.body,
      truncated: result.truncated,
      picked: result.picked,
      count: result.count,
      tokens: result.tokens,
      budget: result.budget,
      dropped: result.dropped,
      builtAt: Date.now(),
    }
    writeAutoSnapshot(agent, layer, snap)
    // 计数只记「正文真的变了」的那一次：revision 重建后正文可能逐字节相同，
    // 那一份没有重新发给模型，不该把注入次数 +1。
    if (prev === undefined || prev.text !== result.text) {
      void autoLearner.noteInjected(result.pickedIds).catch(() => undefined)
    }
    return { text: result.text, body: result.body, truncated: result.truncated, picked: result.picked, mode, styleLine }
  } catch {
    return emptyAutoProjection()
  }
}


/**
 * 场景域的增量快照：场景说明 + 该场景的记忆条目。
 *
 * 为什么需要它：这一域原来只有 `text`（没有 `incremental`），于是**任何**变化都整块
 * 重发 —— 改一条场景记忆，场景说明与全部场景条目一起重来。接了增量之后，改一条就只发
 * 那一条的 `~`。
 *
 * `mode` 必须只含「改变分组结构」的因素，不含条目集合：
 *   · `scenes`：启用了哪些场景 —— 变了就是整块换分组，差集表达不了。
 *   · `enabled`：场景域没有独立开关，但会话覆盖可能整体关掉它。
 * 条目本身（增 / 删 / 改）由 `entries` 差集表达，不进 mode —— 否则改一条就回全量。
 */
function sceneSnapshot(agent: unknown): IncrementalSnapshot {
  const proj = memoriesService.sceneWithMemoryProjection(memoryScopeOf(agent))
  // 条目键用 `block.id`（`场景/名称`，与记忆 id 同一口径）：改正文 / 改顺序都算同一条的
  // 更新，不是删一条再加一条。分组标题取 `block.group`，与全量块的 `##` 标题逐字一致。
  const entries: IncrementalSnapshot['entries'] = proj.blocks.map(function (b) {
    return { key: b.id, text: b.block, group: b.group }
  })
  return {
    text: proj.text,
    entries,
    truncated: proj.truncated,
    mode: ['scene', proj.scenes.join('\u0000')].join('\u0001'),
  }
}

/**
 * 合并后的全局记忆块：全局记忆（含 `_shared`）+ 自主全局笔记。
 *
 * 两块都在任何对话里成立，合成一条消息后只需要一句授权语。用户记忆读失败照旧抛
 * （`memoryProjection` 的口径）：不能把"读不动"报成"用户清空了记忆"；自动段坏了
 * 只当没有（`autoDomainProjection` 自己吞）。
 */
function memoryGlobalSnapshot(agent: unknown): IncrementalSnapshot {
  const full = memoriesService.memoryProjection(memoryScopeOf(agent))
  // 场景记忆搬去 `scene` 域（与场景说明同一条消息），这里只留**全局桶**：
  // 全局记忆 + `_shared`（`renderSceneMemory` 已把它并进 global 桶）+ 自主·全局。
  //
  // 拆的理由：场景说明与场景记忆是同一个问题的框架与内容，分属两个域时模型读到的顺序
  // 是「场景说明 … 全局记忆 … 场景记忆」，`## Scene Memories: X` 与它的说明被隔开。而全局记忆
  // 在任何对话里都成立，不该夹在两者中间。
  //
  // 只留 `global` 桶的条目与正文：`blocks` 里 `scene === 'global'` 的那些就是它。
  const user = (function () {
    const kept = full.blocks.filter(function (b) { return b.scene === GLOBAL_SCENE })
    // 一条全局记忆都没有 → 空正文。此时场景部分全在 `scene` 域，这里不该重复。
    if (kept.length === 0) return { ...full, text: '', body: '', blocks: [], items: [], scenes: [GLOBAL_SCENE], truncated: false }
    // 正文按 `## Always-on memories` 段落重建：全局桶是唯一剩下的，标题只发一次。
    const body = kept.map(function (b) { return b.block }).join('\n')
    const text = '## Always-on memories\n\n' + body + '\n\n' + GLOBAL_MEMORY_NOTE
    return { ...full, text, body: '## Always-on memories\n\n' + body, blocks: kept, scenes: [GLOBAL_SCENE], truncated: false }
  })()
  const auto = autoDomainProjection('global', agent)
  const autoBody = auto.body.replace(/\s+$/, '')
  // 全局自主笔记**并进 `## Always-on memories` 组**，不再单起 `## Learned notes`。
  //
  // 两块本来就是同一层的东西（都在这台机器上任何对话都成立），各起一个标题只会让模型
  // 把同一层读成两类，还要在两段之间自己对齐 —— 而工作区那块另有 `# Workspace notes`，
  // 三个名字摆在一起更容易认错。
  //
  // 必须**插到该组末尾**而不是整段末尾：用户记忆的最后一个 `## Scene Memories: X` 会一直延续到
  // 下一个 `##`，追加在整段之后会让这些全局笔记落进那个场景。
  let body = user.body.replace(/\s+$/, '')
  if (autoBody !== '') body = appendToSceneGroup(body, '## Always-on memories', autoBody)
  const parts: string[] = []
  if (body !== '') parts.push(body)
  const tail = user.tail.trim()
  // 只有真的并进了自主笔记才用合并段那句：块里没有笔记时它会把模型引去找
  // "learned notes"，而这一段一条都没有。
  const merged = autoBody !== ''
  const note = user.truncated || auto.truncated
    ? (merged ? COMBINED_MEMORY_NOTE_PARTIAL : GLOBAL_MEMORY_NOTE_PARTIAL)
    : (merged ? COMBINED_MEMORY_NOTE : GLOBAL_MEMORY_NOTE)
  // 尾注（`## Not injected`）放在最后当附录：夹在用户记忆与全局笔记之间会把后者
  // 读成"未注入清单"的一部分。风格行跟在尾注之后 —— 它约束的是"以后怎么写"，
  // 不是对当前条目的解释。
  //
  // **没有任何记忆内容时仍然发风格行**：它是写作规范，不是条目注解。不发的话，
  // 全新用户选的自定义风格对最先学的那批笔记完全无效（工具描述让模型去看风格行）。
  // 代价是空库时多一行常驻字节，换的是"用户的选择真的生效"。
  const style = auto.styleLine.trim()
  const text = parts.length === 0 && tail === '' && style === ''
    ? ''
    : [...parts, ...(parts.length === 0 ? [] : [note]), ...(tail === '' ? [] : [tail]), ...(style === '' ? [] : [style])].join('\n\n') + '\n'
  // 自动条目带上 `Always-on memories` 组名：它们已经并进那个组，差集里必须与全量块的
  // `##` 标题一致，否则差集会把它们画成另一个分组。
  const entries: IncrementalSnapshot['entries'] = [
    ...user.blocks.map((block) => ({ key: 'user:' + block.id, text: block.block, group: block.group })),
    ...auto.picked.map((line) => ({ key: 'auto:' + line.id, text: line.line, group: 'Always-on memories' })),
  ]
  return {
    text,
    entries,
    truncated: user.truncated || auto.truncated,
    // 用户记忆按场景集合分组；自动段复用会话快照键（含预算档 / 工作区 / 层开关）。
    // mode **不含 `user.scenes`**：全局块里只有 `global` 桶（场景记忆已搬到 `scene` 域），
    // 场景集合对它没有任何意义。带上它的后果是：改某个场景的记忆会让「入选场景集合」
    // 变化（某场景从无条目变有条目，或反之）→ 全局块的 mode 变 → 全局记忆整块重发，
    // 而它的内容一个字都没变。
    mode: ['user', 'global-only', 'auto', auto.mode].join('\u0001'),
  }
}

function memoryGlobalText(agent: unknown): string {
  return memoryGlobalSnapshot(agent).text
}

/**
 * 合并后的工作区块：**用户手写的工作区记忆** + **自主工作区笔记**。
 *
 * 两块都只在本项目成立，所以同一条消息、同一句收尾语。分两块注入会让模型读成
 * "这个项目有两套记忆"，而它需要知道的只是"这些约定属于当前项目"。
 *
 * 用户那半读失败照旧抛（`workspaceMemoryText` 的口径）：不能把"读不动"报成"用户清空了"。
 */
function memoryWorkspaceSnapshot(agent: unknown): IncrementalSnapshot {
  const auto = autoDomainProjection('workspace', agent)
  const group = workspaceGroupOf(agent)
  let userBody = ''
  let userTruncated = false
  const userEntries: Array<IncrementalSnapshot['entries'][number]> = []
  if (group !== '') {
    try {
      // 预算 = 总盘减去**排在工作区记忆之前**那些块已用掉的字节。
      //
      // 丢弃顺序：工作区自主 → 全局自主 → 工作区记忆 → 场景记忆 → 全局记忆。
      // 反过来就是分配顺序，所以工作区记忆要扣掉排在前面的那两块 —— 而
      // `memoryGlobalSnapshot().text` 正好就是「全局记忆 + 全局自主」合起来的正文
      //（自主·全局已并进 `## Always-on memories` 组）。给它剩下的部分，不多不少。
      const total = memoriesService.autoAccess.maxBytes
      let used = 0
      try { used = Buffer.byteLength(memoryGlobalSnapshot(agent).text, 'utf8') } catch { used = 0 }
      const proj = memoriesService.workspaceMemoryProjection(group, memoryScopeOf(agent), Math.max(0, total - used))
      userBody = proj.body.replace(/\s+$/, '')
      userTruncated = proj.truncated
      for (const block of proj.blocks) {
        userEntries.push({ key: 'user:' + block.id, text: block.block, group: WORKSPACE_MEMORY_HEADING })
      }
    } catch {
      // 读不动：这一轮不给用户那半（注入侧同样按空段处理，不把"读不动"报成"用户清空了"）。
      userBody = ''
    }
  }
  const autoBody = auto.body.replace(/\s+$/, '')
  const parts: string[] = []
  if (userBody !== '') parts.push(userBody)
  if (autoBody !== '') parts.push(autoBody)
  if (parts.length === 0) {
    // 同样只留风格行：它是写作规范，与"现在有没有条目"无关。
    const styleOnly = auto.styleLine.trim()
    return {
      text: styleOnly === '' ? '' : styleOnly + '\n',
      entries: [],
      truncated: auto.truncated || userTruncated,
      mode: ['ws', group, 'auto', auto.mode].join('\u0001'),
      groupTitle: WORKSPACE_MEMORY_HEADING,
    }
  }
  const note = userTruncated || auto.truncated ? WORKSPACE_MEMORY_NOTE_PARTIAL : WORKSPACE_MEMORY_NOTE
  // 全局层关掉时风格行由这一层携带（全局块整块不注入，它没地方说）。
  const style = auto.styleLine.trim()
  const text = [...parts, note, ...(style === '' ? [] : [style])].join('\n\n') + '\n'
  return {
    text,
    entries: [...userEntries, ...auto.picked.map((line) => ({ key: 'auto:' + line.id, text: line.line, group: WORKSPACE_MEMORY_HEADING }))],
    truncated: userTruncated || auto.truncated,
    mode: ['ws', group, 'auto', auto.mode].join('\u0001'),
    // 差集的分组标题要与这一域的板块标题一致（`Workspace memories`）：默认值 `Learned
    // notes` 是全局块里那个 `##` 组的名字，用在这里会让两块在差集里又变成同名。
    groupTitle: WORKSPACE_MEMORY_HEADING,
  }
}

/** 本会话的工作区组名（`_ws/<hash16>`）；取不到 cwd 或工作区身份时为空串。 */
function workspaceGroupOf(agent: unknown): string {
  const identity = sessionIdentityOf(agent)
  const key = identity?.cwd ? workspaceMemoryKeyOf(identity.cwd) : undefined
  if (key === undefined) return ''
  return WORKSPACE_GROUP_PREFIX + '/' + workspaceHashOf(key)
}

  return { sceneSnapshot, memoryGlobalSnapshot, memoryGlobalText, memoryWorkspaceSnapshot, workspaceGroupOf }
}
