// 规则/记忆域的**投影与渲染**纯函数（从 memories/service.ts 抽出）。
//
// 界定：这里只放「给定索引 + 已发现的条目，算出界面/注入看到的那份结果」的函数 ——
// 不读索引文件、不改索引、不碰服务状态。快照构建（buildSnapshot）与 op 实现留在 service.ts。
//
// 为什么抽出来：service.ts 里这些函数夹在「索引读写」与「24 个 op」之间，而它们其实是
// 另一件事——把磁盘事实翻译成模型与用户看到的文本。分开之后改渲染不必在 op 之间穿行。

import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import {
  ATTACHMENT_LIST_MAX, bundleDocName, DEFAULT_GROUP_ORDER, DEFAULT_ORDER, GLOBAL_SCENE,
  GLOBAL_SCENE_LABEL, INLINE_BODY_MAX, LEGACY_BUNDLE_DOC, SHARED_GROUP, isReservedGroup,
} from './constants.js'
import type { RulesIndex, SceneMemoryFile } from './service.js'

// ── 索引归一化与场景解析 ───────────────────────────────────────────────────

/** 启用场景集合归一化：非数组 → null（= 全部启用）；数组 → 去重后的字符串数组。 */
export function normalizeActive(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const name = item.trim()
    if (name === '' || seen.has(name)) continue
    seen.add(name)
    out.push(name)
  }
  return out
}

/** 给索引补齐缺失的场景记录；返回是否真的改过（调用方据此决定要不要落盘）。 */
export function ensureSceneRecords(index: RulesIndex, probeScenes: string[]): boolean {
  if (!index.scenes) index.scenes = {}
  let dirty = false
  if (!index.scenes[GLOBAL_SCENE]) {
    index.scenes[GLOBAL_SCENE] = { label: GLOBAL_SCENE_LABEL, order: 0 }
    dirty = true
  }
  // 有目录但没记录（旧布局搬进来的、或用户手工建的目录）→ 补记录，label 用目录名。
  // 保留组（`_ws` / `_session` / `_auto` / `_shared`）不补：它们不是场景，补了就会出现在
  // 场景选择器里，用户点进去看到的是一堆按 hash 命名的目录。
  for (const name of probeScenes) {
    if (isReservedGroup(name)) continue
    if (index.scenes[name]) continue
    index.scenes[name] = { order: DEFAULT_GROUP_ORDER }
    dirty = true
  }
  return dirty
}

/**
 * 活动场景解析（**除「全局」外同时只能启用一个场景**）：
 *   - `index.active` 为数组（新写入的唯一形态）→ 至多一个非保留场景启用；
 *   - `index.active` 缺失 / null → 历史默认（"全部场景启用"）；**不再产生**新值，
 *     新建场景时会被收敛成显式数组（见 `collapseActiveForNewScene`），
 *     因此"新建即启用"不会发生；存量数据仍按老语义读，避免升级后注入范围突变。
 *   - `_shared` 恒常启用（公共基线），不受开关影响
 *   - 保留场景 `global` 恒常启用：它的记忆对任何对话都成立
 * 缺失 memories-index.json 一律按默认值运行，不抛错。
 * 场景生效与否只由 index.active 决定（场景档案/模式也写这一份）。
 */
export function resolveActiveScenes(
  index: RulesIndex,
  knownScenes: string[],
  /**
   * 会话层覆盖的场景：`string` = 只启用它；`null` = 钉住"没有场景"（只有
   * `_shared` / `global` 两个恒常桶）；`undefined` = 跟随全局。
   *
   * 语义差别必须写清楚：索引的 `active` 是**全局**的当前场景（进场景模式会改写它），
   * 而这里给的是"本会话用哪个场景"—— 只影响本会话看到什么，**不切运行时、不写 AGENTS.md**
   * 。所以它是纯投影参数，不参与任何写路径。
   */
  override?: string | null,
): { active: Set<string>; mode: 'all' | 'custom' } {
  // 保留组不是场景：`_ws` / `_session` / `_auto` / `_shared` 由各自的层规则处理，
  // 不能进"当前启用场景"集合 —— 否则它们会以 `## Scene Memories: _ws` 的形式注入。
  const scenes = knownScenes.filter((n) => !isReservedGroup(n))
  if (override === null) {
    return { active: new Set<string>([SHARED_GROUP, GLOBAL_SCENE]), mode: 'custom' }
  }
  if (override !== undefined) {
    // 会话层是单选：一个场景 + 两个恒常保留桶。`mode` 报 custom —— 它不是"全部启用"。
    // 传入保留组当作"启用场景"是调用方 bug：忽略它，只留两个恒常桶。
    const active = new Set<string>([SHARED_GROUP, GLOBAL_SCENE])
    if (!isReservedGroup(override)) active.add(override)
    return { active, mode: 'custom' }
  }
  const stored = normalizeActive(index.active)
  const mode: 'all' | 'custom' = stored === null ? 'all' : 'custom'
  const active = new Set<string>(stored === null ? scenes : stored)
  active.add(SHARED_GROUP)
  active.add(GLOBAL_SCENE)
  return { active, mode }
}

/**
 * 当前启用的**非保留**场景（单选模型下至多一个；多个时按场景顺序取第一个）。
 *
 * `global` 必须单独排掉：它不是场景，而是恒常注入的桶，`resolveActiveScenes` 总会把它
 * 放进 active；它的 order 是 0，排在最前 —— 漏掉这一条，`activeScene` 就恒为 `global`，
 * 界面上「当前场景」永远不跟着用户切，按场景过滤的列表（斜杠命令的记忆域）也只剩全局。
 */
export function enabledSceneOf(index: RulesIndex, override?: string | null): string | null {
  const names = Object.keys(index.scenes || {})
  const { active } = resolveActiveScenes(index, names, override)
  const enabled = names
    .filter((n) => n !== GLOBAL_SCENE && !isReservedGroup(n) && active.has(n))
    .sort((a, b) => sceneOrderOf(index, a) - sceneOrderOf(index, b) || a.localeCompare(b))
  return enabled[0] ?? null
}

/**
 * 新建场景前把历史默认（`active = null` = 全部启用）收敛成显式数组，保证
 * **新场景默认不启动**、且收敛后仍满足"至多一个非保留场景启用"：
 *   - 已存在其它非保留场景 → 取顺序第一个作为启用场景（其余收敛掉，返回 `collapsed: true`）
 *   - 不存在 → 空数组（什么都不启用）
 * @returns 是否发生了收敛（供 UI 如实提示）。
 */
export function collapseActiveForNewScene(index: RulesIndex): boolean {
  if (normalizeActive(index.active) !== null) return false
  const names = Object.keys(index.scenes || {}).filter((n) => !isReservedGroup(n))
  const first = names.sort((a, b) => sceneOrderOf(index, a) - sceneOrderOf(index, b) || a.localeCompare(b))[0]
  index.active = first === undefined ? [] : [first]
  return true
}

/** 场景名 = 分组路径的第一段（`web/frontend` 属于场景 `web`）。 */
export function sceneOf(group: string): string {
  const idx = String(group || '').indexOf('/')
  return idx >= 0 ? group.slice(0, idx) : group
}

// ── 指纹 ───────────────────────────────────────────────────────────────────

/** 指纹里必须包含一切影响渲染的索引字段（active / enabled / order / groups.order / scenes.order / label / description）。 */
export function signatureOfIndex(index: RulesIndex): string {
  const active = normalizeActive(index.active)
  const rules = Object.keys(index.rules).sort().map((id) => {
    const e = index.rules[id]!
    return `${id}\u0000${e.enabled === false ? '0' : '1'}\u0000${e.order ?? DEFAULT_ORDER}`
  })
  const groups = Object.keys(index.groups).sort().map((g) => `${g}\u0000${index.groups[g]?.order ?? DEFAULT_GROUP_ORDER}`)
  // 场景顺序决定段内场景的先后 → 必须进指纹，否则改顺序后段文本不会重算。
  // label 与 description 同理（`sceneLine` 把 label 与 description 都渲染进正文）——
  // 手改索引文件（带外变更）时只有指纹变化才会触发重算。
  const scenes = Object.keys(index.scenes || {}).sort().map((s) => {
    const e = index.scenes![s]!
    return `${s}\u0000${e.order ?? (s === GLOBAL_SCENE ? 0 : DEFAULT_GROUP_ORDER)}\u0000${e.label ?? ''}\u0000${e.description ?? ''}`
  })
  return `A:${active === null ? '*' : active.join(',')}|R:${rules.join(';')}|G:${groups.join(';')}|S:${scenes.join(';')}`
}

// ── 场景排序与标题 ─────────────────────────────────────────────────────────

/** 场景排序键：索引 scenes.order 优先，回退到旧 groups.order，再回退默认值。 */
export function sceneOrderOf(index: RulesIndex, scene: string): number {
  if (scene === GLOBAL_SCENE) return 0
  const s = index.scenes?.[scene]?.order
  if (typeof s === 'number' && Number.isFinite(s)) return s
  return index.groups[scene]?.order ?? DEFAULT_GROUP_ORDER
}

/** 场景显示名：`global` → 「全局」（磁盘名保持 ASCII），其余用索引 label 或场景名。 */
export function sceneLabel(scene: string, index?: RulesIndex): string {
  if (scene === GLOBAL_SCENE) return index?.scenes?.[GLOBAL_SCENE]?.label || GLOBAL_SCENE_LABEL
  const label = index?.scenes?.[scene]?.label
  return label && label !== '' ? label : scene
}

/**
 * 记忆段里的场景**分组**标题。
 *
 * `global` 是恒常生效的保留桶，不是"一个场景" —— 叫它 `## Scene Memories: 全局` 会让模型以为"全局"
 * 是当前场景的另一种取值（用户 ：「全局不需要写成场景」）。所以它单独成一种标题：
 * `## Always-on memories`。其余场景是 `## Scene Memories: X`。
 *
 * 标题写 `Scene Memories` 而不是 `Scene`：这一块装的是**记忆条目**，而「场景」本身（说明行
 * `**「写作」**`）由场景段单独给。只写 `Scene: 写作` 会让模型把它读成"场景的定义"，
 * 而不是"这个场景下记了哪些条目"。
 *
 * `_shared`（历史保留名）保持原样不动 —— 它只在旧数据里出现，且没有
 * "全局"这种"它不是场景"的语义歧义（它确实曾是一个共享场景）。
 */
export const sceneHeading = (scene: string): string =>
  scene === GLOBAL_SCENE ? '## Always-on memories' : `## Scene Memories: ${sceneLabel(scene)}`

/**
 * 把一段条目并进正文里某个 `##` 组的末尾。
 *
 * 为什么不能直接拼在整段之后：`##` 的作用域一直延续到下一个 `##`，追加在末尾会让这些条目
 * 落进**最后一个场景**。组不存在时插到最前 —— 调用方只用它并全局组，而全局组本就排第一。
 */
export function appendToSceneGroup(body: string, heading: string, extra: string): string {
  const add = String(extra ?? '').trim()
  const src = String(body ?? '').replace(/\s+$/, '')
  if (add === '') return src
  const head = heading.trim()
  const lines = src === '' ? [] : src.split('\n')
  const start = lines.findIndex((line) => line.trim() === head)
  if (start < 0) return src === '' ? `${head}\n\n${add}` : `${head}\n\n${add}\n\n${src}`
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i]!.startsWith('## ')) { end = i; break }
  }
  // 组尾的空行收掉再接：否则条目与组尾之间空出两行，下一条又紧贴上一行。
  let cut = end
  while (cut > start + 1 && lines[cut - 1]!.trim() === '') cut--
  const merged = [...lines.slice(0, cut), ...add.split('\n')]
  if (end < lines.length) merged.push('')
  return [...merged, ...lines.slice(end)].join('\n')
}

/**
 * 场景段（`scene-manager-catalog`）里的一行：`**"<场景名>" — user description: <场景说明>**`。
 *
 * 用户看到**实际注入**之后提的：
 *   - **场景名只出现一次**。框架线索"现在处在哪个场景"、引导语里的「代码」、标题里的
 *     `## Scene Memories: 代码` 三处都写一遍，等于把同一件事换个标签说三次；说明行只是注解，不重复它。
 *   - **场景说明是「标签」，不是「约定」**。它答的是"这个场景是干什么的"，用户的实例就是
 *     「写代码」「前端相关」。把它写成"一律照办、覆盖你的默认做法"，等于要求模型
 *     "照办一个标签" —— 那正是它读不懂这一段的根源。说明只作注解跟在名字后面，不带授权。
 *   - **没填说明就不带后缀**。补 `defaultSceneDescription` 的默认句（"用户配置的上下文，
 *     当前启用"）贴在名字后面，读起来像一句真的说明，而用户并没有写过它。
 *
 * `user description:` 这半句是同日追加的（用户：「防止模型误解这是场景名或者其它」）：破折号后面
 * 那截的形态本来有歧义 —— `**「代码」—— 写代码**` 读起来像"名字 —— 别名"，而它其实是
 * **用户写的一句说明**。加这半句把来源点明，模型就不会把它当成场景的另一个名字或某种标识符。
 * 前缀只在真有描述时出现（没填描述时整截不出现，不存在"user description:"后面空着）。
 *
 * 为什么不再用 `##` 标题：这一段只讲"当前启用的是哪个 + 它是什么"，一行说完就够。
 * 场景**分组**标题仍在记忆段里用（`sceneHeading`），两段各自承担自己的职责。
 */
export const sceneLine = (scene: string, index?: RulesIndex): string => {
  const described = String(index?.scenes?.[scene]?.description ?? '').replaceAll(/\s+/g, ' ').trim()
  return `**"${sceneLabel(scene)}"${described === '' ? '' : ` — user description: ${described}`}**\n\n`
}

/** 场景渲染顺序：全局 `global` 最先（它的记忆对任何对话都成立，先讲总则），
 *  其次 `_shared`（历史保留名），其余按（索引 scenes.order, 场景名）。 */
export function compareSceneBuckets(a: string, b: string, index: RulesIndex): number {
  if (a === b) return 0
  if (a === GLOBAL_SCENE) return -1
  if (b === GLOBAL_SCENE) return 1
  if (a === SHARED_GROUP) return -1
  if (b === SHARED_GROUP) return 1
  const ao = sceneOrderOf(index, a)
  const bo = sceneOrderOf(index, b)
  return ao - bo || a.localeCompare(b)
}

// ── bundle 附件 ────────────────────────────────────────────────────────────

/**
 * bundle 记忆的附件名（**同步**版 —— 段渲染必须同步返回，`listAttachments` 是异步的）。
 * 口径与异步版一致：跳过正文本体（`<名>.md`，旧数据可能是 `SKILL.md`），只认普通文件。
 */
export function attachmentNamesSync(bundleDir: string, name: string): string[] {
  try {
    const docNames = new Set([bundleDocName(name), LEGACY_BUNDLE_DOC])
    return readdirSync(bundleDir, { withFileTypes: true })
      .filter((e) => e.isFile() && !docNames.has(e.name))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b))
  } catch {
    return []
  }
}

/**
 * bundle 记忆的附件**摘要**（列表页用）：数量 / 总体积 / 前几个文件名。
 *
 * 口径与 `attachmentNamesSync`（也就是注入给模型的那份清单）逐字一致：跳过正文本体，
 * 只认普通文件 —— 所以页面上的数字与模型实际看到的一致，不会出现「界面说 3 个、模型只见 2 个」。
 * `names` 截到 ATTACHMENT_LIST_MAX：tooltip 列不下更多，要全看到编辑弹窗里去看。
 *
 * 目录读不到（索引残留了已消失的条目）→ 返回 null，让界面**什么都不显示**，
 * 而不是谎报「0 个附件」。
 */
export function attachmentSummarySync(bundleDir: string, name: string): { count: number; bytes: number; names: string[] } | null {
  let names: string[]
  try {
    const docNames = new Set([bundleDocName(name), LEGACY_BUNDLE_DOC])
    names = readdirSync(bundleDir, { withFileTypes: true })
      .filter((e) => e.isFile() && !docNames.has(e.name))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b))
  } catch {
    return null
  }
  let bytes = 0
  for (const entry of names) {
    try { bytes += statSync(join(bundleDir, entry)).size } catch { /* 读不到的条目不计体积 */ }
  }
  return { count: names.length, bytes, names: names.slice(0, ATTACHMENT_LIST_MAX) }
}

/**
 * 附件行（只有 bundle 记忆才有）：**给目录与文件名，不给内容**。
 * 附件可能是图片、二进制、大 md —— 全文注入又贵又会把段预算吃光；给路径，模型需要时自己读。
 *
 * 计数词 —— 目录 + 文件名已经把"内容不在这里、要读就照路径去读"说清楚了，而这两处纯修饰
 * 每轮都在付钱（实测两行 289 B ≈73 tok/轮，占记忆段的 23%）。总数只在**列不全**时才需要
 * （否则数一下文件名就知道有几个）。
 *
 * **路径必须绝对**：模型拿到它要去 `Read`，相对路径等于没给。所以前缀省不掉。
 */
export function attachmentLine(file: SceneMemoryFile): string {
  if (file.kind !== 'bundle') return ''
  const names = attachmentNamesSync(file.bundleDir, file.name)
  if (names.length === 0) return ''
  const shown = names.slice(0, ATTACHMENT_LIST_MAX)
  const more = names.length - shown.length
  return `Attachments: ${file.bundleDir} (${shown.join(', ')}${more > 0 ? `, ${names.length} total` : ''})`
}

// ── 单条记忆的渲染 ─────────────────────────────────────────────────────────

/**
 * 多行正文的渲染形态之一：**围栏代码块**，整体缩进 2 格挂在条目下。
 *
 * 只在正文会**逃出条目**时才用它（判据见 `escapesItem`）—— 围栏块在宿主里被画成带
 * 「复制」按钮的代码框，一条两句话的笔记不该长成代码的样子。普通多行正文走
 * `indentBody` 的缩进段落。
 *
 * 为什么围栏仍然保留：markdown 里缩进 ≤3 格的 `#` **仍然算标题**，所以正文里一句手写的
 * `# 代码/需求` 会渲染成 H1，**盖过容器自己的 `## Scene Memories: X`** —— 用户看到的就是这个：
 * 内容看起来"逃出了条目"，与场景标题平级甚至更高。缩到 4 格能压住标题（块级标记都要求
 * ≤3 格缩进），但正文里的列表/引用只是被"压平"，视觉上仍与条目正文同级，达不到"明显从属"。
 *
 * 围栏块一次解决两件事（用户 明确要这两条）：
 *   - **不能逃出**：块内一切都是字面量，正文的 `#` / `>` / `---` / ``` 再也无法参与外围结构；
 *   - **明显从属**：`<pre>` 的缩进在渲染视图里可见、复制出来也不丢，正文明确挂在条目下。
 *
 * 代价如实记：块内的行内 markdown（`**粗体**`、链接）按字面显示、不再被渲染。记忆正文的定位
 * 是"记录"（可能过期、以实际情况为准），按字面呈现比让它参与排版更贴合这个定位。
 *
 * 围栏用**反引号**且长度取"正文里最长反引号串 + 1"（最少 3 个）：正文自带 ``` 时不会把块
 * 提前闭合（闭合需要**至少**与开栏等长的反引号串）。
 */
export const bodyBlock = (text: string): string => {
  const longest = (text.match(/`+/g) ?? []).reduce((n, run) => Math.max(n, run.length), 0)
  const fence = '`'.repeat(Math.max(3, longest + 1))
  return ['  ' + fence, indentBody(text), '  ' + fence].join('\n')
}

/**
 * 正文整体缩进 2 格（空行保持空行）。
 *
 * 2 格刚好让正文成为上一条列表项的**续段**：既挂在条目下，又不够 4 格（不会变成缩进代码块）。
 */
const indentBody = (text: string): string =>
  text.split('\n').map((line) => (line === '' ? line : '  ' + line)).join('\n')

/**
 * 这行正文在缩进 2 格后，会不会**逃出条目**变成块级结构。
 *
 * markdown 的块级标记允许 ≤3 格缩进，所以正文里一句手写的 `# 标题` 会盖过容器的
 * `## Scene Memories: X`；围栏与 HTML 块同理，还会把后面的行一起吞进去。命中这些的行必须进
 * 围栏代码块（`bodyBlock`），其余多行正文按普通段落渲染。
 *
 * 不列列表标记（`- ` / `1. `）：缩进后只是条目下的嵌套列表，归属不变。
 */
const ITEM_ESCAPE = /^ {0,3}(?:#{1,6}(?:[ \t]|$)|>|```|~~~|<|(?:-{3,}|\*{3,}|_{3,})[ \t]*$|={3,}[ \t]*$)/

/** 正文里有没有会逃出条目的行（见 `ITEM_ESCAPE`）。 */
export function escapesItem(text: string): boolean {
  return text.split('\n').some((line) => ITEM_ESCAPE.test(line))
}

/**
 * 单条信息的渲染形态 —— **能一行就一行，但恒为列表项**。
 *
 *   单行且不长的正文 → `- **名称** — 正文`（与 MCP / 子智能体两个段的列表同形）
 *   多行或过长的正文 → `- **名称**` + 空行 + 缩进 2 格的正文段落（挂在条目下）
 *   正文里有会逃出条目的块级标记 → 改用**围栏代码块**（判据见 `escapesItem`）
 *
 * 名称恒为标题：它就是这条记忆的身份（工具 id `<场景>/<名称>`、bundle 目录/文件名都以它为准），
 * 用户说「记忆里的 X」、模型再调 `memory_manager_get` 时都对得上号。
 *
 * 为什么全都做成列表项：早先多行正文走 `### 名称` 标题块，附件行只能退化成与记忆**同级**的
 * `- 附件目录：…`（没有父列表项可挂）—— 既可能被读成一条独立记忆，某些渲染器里还会把下一个
 * `###` 标题吞进列表（与上一条粘连）。统一成「一条记忆 = 一个列表项、正文与附件都缩进挂在
 * 条目下」后，两种记忆外观完全一致，归属也不再靠位置猜测。
 *
 * 为什么要分两种：用户常有十几条「一句话事实」（「提交格式：PDF」），每条都占标题 + 空行 +
 * 正文三行，整段会散成一长串标题；压成一行后十条信息就是十行。多行正文是**用户写的完整
 * Markdown**（可能自带标题、代码块、嵌套列表），放进围栏块挂到条目下 —— 让它以普通段落
 * 参与外围排版，正文里的 `#` 就会盖过 `## Scene Memories: X`（见 `bodyBlock` 的说明）。
 *
 * 返回值带 `inline`：调用方据此决定下一条记忆前要不要空行（单行条目连续排列，其余空行分隔）。
 */
export function memoryBlock(file: SceneMemoryFile): { text: string; inline: boolean } {
  const attach = attachmentLine(file)
  return itemBlock(file.name, file.body, attach)
}

/**
 * 一条记忆的注入块（手写记忆与自主笔记共用这一份形态）。
 *
 * @param name 条目标题（加粗）；空串时只输出正文。
 * @param body 完整正文（不截断）。
 * @param attach 附件行（缩进子项）；空串 = 没有附件。
 * @returns `inline` 供调用方决定下一条之前要不要空行。
 */
export function itemBlock(name: string, body: string, attach = ''): { text: string; inline: boolean } {
  // 加粗的只有名称：`- **名称** — 正文`，与 MCP 段 `- **server**（N 个工具） — …` 同形。
  const title = `**${name}**`
  const text = String(body ?? '').trim()
  const inline = text === '' || (!text.includes('\n') && text.length <= INLINE_BODY_MAX)
  const head = text === ''
    ? `- ${title}`
    : (inline
        ? `- ${title} — ${text}`
        : `- ${title}\n\n${escapesItem(text) ? bodyBlock(text) : indentBody(text)}`)
  if (attach === '') return { text: `${head}\n`, inline }
  // 附件行恒为缩进子项：只用 `- ` 会被解析成与记忆**同级**的列表项（`- A` / `- 附件目录：A的` /
  // `- B` … 四条平级，归属读不出来）。单行条目紧跟其后保持列表连续；多行条目前面空一行，
  // 免得被读成用户正文自己的列表项。
  return { text: inline ? `${head}\n  - ${attach}\n` : `${head}\n\n  - ${attach}\n`, inline }
}
