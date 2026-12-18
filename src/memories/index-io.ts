// 规则/记忆域的**索引 IO**（从 memories/service.ts 抽出）。
//
// memories-index.json 的解析、校验、原子落盘与损坏隔离都在这里。索引是「启停/排序/标签/
// 启用场景集合」的真源（记忆文件只负责正文），所以这一层必须 fail-closed：解析不出来就隔离
// 坏文件并回退默认索引，绝不让半截数据流进界面。
//
// 对 service.ts 只做 type-only 引用（`import type`），避免与它形成运行时循环依赖。

import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { lstat, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { renameWithRetry } from '../skills/core.js'
import { translateLegacyToolName } from '../legacy-tool-names.js'
import { normalizePresetId } from '../prompts/preset-id.js'
import { migrateHiddenDefaults, TOOL_TABLE_DEFAULTS_VERSION } from '../tool-defaults.js'
import { normalizeArchive } from './archive.js'
import type { ModeState, SceneArchive } from './archive.js'
import { DEFAULT_GROUP_ORDER, GLOBAL_SCENE, GLOBAL_SCENE_LABEL, INDEX_VERSION, isValidGroupPath, MEMORIES_INDEX_FILE } from './constants.js'
import { normalizeActive } from './projection.js'
import type { RulesIndex, SceneRecord } from './service.js'

/** 索引里的场景镜像条目。 */
export interface SceneIndexEntry {
  label?: string
  description?: string
  prompt?: string
  order?: number
  createdAt?: string
  /**
   * 场景锁定：锁定后五个管理域（MCP / 技能 / 子智能体 / 记忆 / 提示词）整体只读 ——
   * 场景页的档案编辑与功能页的启停/编辑都被拒（index.ts 的 handlers 守卫 +
   * 界面按钮禁用）；场景自身的启停（进/退模式）不受影响。任意一个场景锁定即全局冻结。
   */
  locked?: boolean
}

/** 索引里一条记忆的元数据：顺序、标签、置顶、启停。 */
export interface RuleIndexEntry {
  order?: number
  tags?: string[]
  pinned?: boolean
  enabled?: boolean
  note?: string
  updatedAt?: string
}

/** 索引里一个场景的元数据：顺序与显示名。 */
export interface GroupIndexEntry {
  order?: number
  label?: string
}

/**
 * 同目录临时文件 + rename 原子写（临时名 `.xxx.dsh-rules-<uuid>.tmp`）。
 * rename 走 `renameWithRetry`：Windows 上杀软/索引器会短暂占住目标文件报
 * EPERM/EACCES/EBUSY（用户实测：进入/退出模式时 memories-index.json 被 rename 撞上，
 * 运行时已切换但状态落盘失败，界面开关停在旧状态、还得再点一次）。这种占用是
 * 瞬时的，重试几轮就能过去；全失败才清理临时文件并把错误抛出。
 */
export async function writeFileAtomically(path: string, content: string, options: { mode?: number } = {}): Promise<void> {
  const temp = join(dirname(path), `.${basename(path)}.dsh-rules-${randomUUID()}.tmp`)
  try {
    if (options.mode === undefined) await writeFile(temp, content, 'utf8')
    else await writeFile(temp, content, { encoding: 'utf8', mode: options.mode })
    await renameWithRetry(temp, path)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined)
    throw error
  }
}

/** 二进制版原子写（附件用）：临时文件 + rename（同样带瞬时占用重试），失败清理临时文件。 */
export async function writeFileAtomicBinary(path: string, data: Buffer, options: { mode?: number } = {}): Promise<void> {
  const temp = join(dirname(path), `.${basename(path)}.dsh-rules-${randomUUID()}.tmp`)
  try {
    if (options.mode === undefined) await writeFile(temp, data)
    else await writeFile(temp, data, { mode: options.mode })
    await renameWithRetry(temp, path)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined)
    throw error
  }
}

// ── 递归发现 ───────────────────────────────────────────────────────────────

/** 空索引（版本、四个空表、`active: null`）—— 首次落盘与「读不到就当没有」共用这一份。 */
export const defaultIndex = (): RulesIndex => ({ version: INDEX_VERSION, rules: {}, groups: {}, scenes: {}, active: null, archives: {}, mode: { scene: null, snapshot: null } })

/** 场景镜像条目归一化：只保留已知字段，非法值丢弃（容忍脏数据）。 */
export function parseSceneEntry(raw: unknown): SceneIndexEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>
  const out: SceneIndexEntry = {}
  if (typeof obj.label === 'string' && obj.label.trim() !== '') out.label = obj.label
  if (typeof obj.description === 'string' && obj.description !== '') out.description = obj.description
  if (typeof obj.prompt === 'string') {
    const prompt = normalizeScenePromptId(obj.prompt)
    if (prompt) out.prompt = prompt
  }
  if (typeof obj.order === 'number' && Number.isFinite(obj.order)) out.order = obj.order
  if (typeof obj.createdAt === 'string' && obj.createdAt !== '') out.createdAt = obj.createdAt
  // 场景锁定：读盘必须原样保留 —— 这里曾只重建已知字段，锁了也会被剥成未锁。
  if (obj.locked === true) out.locked = true
  return out
}

/** 解析索引里的场景表；形状不对时返回空表（不半信半疑地用）。 */
export function parseScenes(raw: unknown): Record<string, SceneIndexEntry> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, SceneIndexEntry> = {}
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isValidGroupPath(name)) continue
    const entry = parseSceneEntry(value)
    if (entry) out[name] = entry
  }
  return out
}

/** 档案切片归一化：未知形态 → 空对象（容忍脏数据）。 */
export function parseArchives(raw: unknown): Record<string, SceneArchive> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, SceneArchive> = {}
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    const archive = normalizeArchive(value)
    if (Object.keys(archive).length) out[name] = archive
  }
  return out
}

/** 解析「当前处在哪个场景」这一格；非法值按「没有场景」处理。 */
export function parseModeState(raw: unknown): ModeState {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const scene = typeof obj.scene === 'string' && obj.scene.trim() !== '' ? obj.scene : null
  const snapshotRaw = (obj.snapshot && typeof obj.snapshot === 'object' ? obj.snapshot : {}) as Record<string, unknown>
  const toFlagMap = (v: unknown): Record<string, boolean> => {
    const out: Record<string, boolean> = {}
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const [k, b] of Object.entries(v as Record<string, unknown>)) if (typeof b === 'boolean') out[k] = b
    }
    return out
  }
  // v2 快照：mcp = 停用表原文（serverName → ['*'] / 工具名）；skills = 启停布尔表。
  const mcp: Record<string, string[]> = {}
  const mcpRaw = snapshotRaw.mcp
  if (mcpRaw && typeof mcpRaw === 'object' && !Array.isArray(mcpRaw)) {
    for (const [server, list] of Object.entries(mcpRaw as Record<string, unknown>)) {
      if (Array.isArray(list)) mcp[server] = list.map((x) => String(x))
    }
  } else if (snapshotRaw.tools && typeof snapshotRaw.tools === 'object' && !Array.isArray(snapshotRaw.tools)) {
    // v1 快照兼容（升级前数据）：tools = 布尔启停表（key = `<server>/<tool>`，false = 停用）
    // → 折算成 v2 的停用名单；否则退出模式会把「快照启停」错误还原成「全部启用」。
    for (const [key, on] of Object.entries(snapshotRaw.tools as Record<string, unknown>)) {
      if (on !== false) continue
      const i = key.indexOf('/')
      if (i <= 0 || i === key.length - 1) continue
      const server = key.slice(0, i)
      const tool = key.slice(i + 1)
      const list = mcp[server] || (mcp[server] = [])
      if (list.indexOf(tool) < 0) list.push(tool)
    }
  }
  // v2 快照的**服务器级 / 来源级**名单、子智能体名单、人设全量映射
  // 必须原样透传 —— 这里曾把它们剥掉，结果退出模式时两张恢复名单全是空的：服务器级 MCP 与
  // 技能来源永远不回滚（用户报的「MCP 不复原」「技能目录不回退」），只有工具级 / 技能级能还原。
  const mcpServers = (Array.isArray(snapshotRaw.mcpServers) ? snapshotRaw.mcpServers : [])
    .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
    .map((x) => ({ id: String(x.id || ''), level: String(x.level || ''), disabled: x.disabled === true }))
    .filter((x) => x.id !== '' && (x.level === 'global' || x.level === 'project'))
  const skillSources = (Array.isArray(snapshotRaw.skillSources) ? snapshotRaw.skillSources : [])
    .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
    .map((x) => ({ root: String(x.root || ''), enabled: x.enabled === true }))
    .filter((x) => x.root !== '')
  const subagents = (Array.isArray(snapshotRaw.subagents) ? snapshotRaw.subagents : []).map((x) => String(x)).filter(Boolean)
  // 同 subagents 一组：进入时被档案**关掉**的人设（退出要重新打开）。漏掉它 = 用户实测的
  // 「进场景关掉了，退出却没开回来」——快照落盘后读回来就只剩「被启用」那一半名单。
  const subagentsOn = (Array.isArray(snapshotRaw.subagentsOn) ? snapshotRaw.subagentsOn : []).map((x) => String(x)).filter(Boolean)
  // 人设**全量**开关映射（名字 → 进场景时是否开着）：同样必须原样透传 ——
  // 剥掉它，退出模式就只能退回上面两个部分名单，「场景里手动开过的人设」不再被还原。
  const subagentsAll = toFlagMap(snapshotRaw.subagentsAll)
  // 场景备注恢复名单：**必须原样透传** —— 这里漏掉它，退出模式时备注永不回退
  //（与历史上 mcpServers / skillSources 被剥掉是同一类 bug）。
  const mcpNotes = (Array.isArray(snapshotRaw.mcpNotes) ? snapshotRaw.mcpNotes : [])
    .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
    .map((x) => ({ id: String(x.id || ''), note: typeof x.note === 'string' ? x.note : null }))
    .filter((x) => x.id !== '')
  // 模型工具表原值名单：**同样必须原样透传**（剥掉它 = 退出场景后工具表停在方案那份，
  // 与历史上 mcpServers / mcpNotes 被剥掉是同一类 bug）。老快照没有这一栏 → null = 不还原。
  // 旧工具名顺手翻成新名（合并过的删除族在旧快照里是五条）：翻完可能重复，去掉重复项 ——
  // 名单要跟别处的名单逐字比对，重复项会让"变了没有"的判断失真。
  const toolTableRaw = Array.isArray(snapshotRaw.toolTableHidden)
    ? Array.from(new Set(snapshotRaw.toolTableHidden.map((x) => translateLegacyToolName(String(x)))))
    : null
  const toolTableVersion = typeof snapshotRaw.toolTableDefaultsVersion === 'number'
    ? snapshotRaw.toolTableDefaultsVersion
    : undefined
  const toolTableHidden = toolTableRaw === null ? null : migrateHiddenDefaults(toolTableRaw, toolTableVersion).list
  return {
    scene,
    snapshot: scene
      ? {
          mcp,
          skills: toFlagMap(snapshotRaw.skills),
          ...(mcpServers.length ? { mcpServers } : {}),
          ...(skillSources.length ? { skillSources } : {}),
          ...(subagents.length ? { subagents } : {}),
          ...(subagentsOn.length ? { subagentsOn } : {}),
          ...(Object.keys(subagentsAll).length ? { subagentsAll } : {}),
          ...(mcpNotes.length ? { mcpNotes } : {}),
          ...(toolTableHidden ? { toolTableHidden, toolTableDefaultsVersion: TOOL_TABLE_DEFAULTS_VERSION } : {}),
        }
      : null,
  }
}

/** 解析 memories-index.json 原文；任何异常/版本不符 → 默认索引（容忍缺失）。 */
export function parseIndex(raw: string): RulesIndex {
  const parsed = JSON.parse(raw) as Partial<RulesIndex>
  if (!parsed || parsed.version !== INDEX_VERSION || typeof parsed.rules !== 'object' || parsed.rules === null) throw new Error('bad index')
  return {
    version: INDEX_VERSION,
    rules: (parsed.rules || {}) as Record<string, RuleIndexEntry>,
    groups: (parsed.groups || {}) as Record<string, GroupIndexEntry>,
    scenes: parseScenes((parsed as Record<string, unknown>).scenes),
    active: normalizeActive(parsed.active),
    archives: parseArchives((parsed as Record<string, unknown>).archives),
    mode: parseModeState((parsed as Record<string, unknown>).mode),
  }
}

// 索引损坏的进程级记录：stateDir → 损坏原文件被改名后的落点。
//
// 为什么需要它：原来 readIndex 的 catch 把「文件不存在」「读失败」「解析失败」三者合并成
// 「返回默认索引」，而索引是启停/排序/标签/场景描述/归档/模式快照的**唯一**真相源 ——
// 于是任意一次写操作都会把这份空索引落盘，一次解析失败就静默换掉用户全部配置，且没有
// 任何提示；模式快照丢了之后，运行时 MCP/技能开关再也无法回滚。
// 触发不限于文件损坏：parseIndex 对字段类型严格，跨版本降级读到新版结构同样会抛。
//
// 现在的口径分开处理两条路：
//   - 读侧降级 —— 注入路径（readIndexSync）不能抛，返回默认索引，界面表现为「记忆都没了」，
//     是可见症状而不是静默改写；
//   - 写侧 fail-closed —— 拒绝落盘并把原因回给界面，用户的数据一个字节不动。
//
// 隔离只由 parse 失败触发，读失败仍被并进「文件不存在」这条路。于是「文件在、这一次读不到」
// 依然能走完整条静默覆盖链。现在**读失败（非 ENOENT）也判不可信**：它和「解析不出来」是
// 同一件事的两面 —— 我们都不知道里面是什么，都不许拿一份空索引去覆盖它。
//
// 但两条路的**处置**必须分开（自查，避免修 A 挖 B）：
//   - parse 失败 → `quarantineIndex`：改名留存 + 标记。同一份内容每次 parse 都失败，文件
//     确实坏了，改名是恰当的处置。
//   - 读失败   → `markIndexUntrusted`：**只标记，不动文件**。读失败常常是瞬时的（见该函数注释）。
// Map 的值 = 改名后的留存路径；`''` = 文件未被改动（仍在原位），供 `writeIndex` 换措辞。
/** 读坏过的索引路径 → 原因。只用于界面如实上报，不参与任何判定。 */
export const corruptIndexes = new Map<string, string>()

/** 一个 fs 错误的 `code`（取不到就返回空串）。 */
function errnoCode(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null | undefined)?.code
  return typeof code === 'string' ? code : ''
}

/** `code` 或消息，拼进日志用。 */
function errnoText(error: unknown): string {
  return errnoCode(error) || String((error as Error | null | undefined)?.message || error)
}

/**
 * 该错误是不是「目标**不存在**」（`ENOENT`）。
 *
 * 这是本仓「全新用户」与「这一次读失败」的**唯一分界**：那次数据丢失事故
 * （见 `readIndex` 的长注释）就源于把两者合并。凡是要把 IO 失败与"本来就没有"分开的读路径
 * 都应当用这一条判据，而不要各写一套。
 */
export function isAbsentError(error: unknown): boolean {
  return errnoCode(error) === 'ENOENT'
}

/**
 * 隔离标记文件名。
 *
 * 为什么必须有它：`corruptIndexes` 是**进程内** Map，重启即清零。而隔离的同时文件已被改名
 * 移走，重启后读到的是一次 ENOENT —— 那条路被当成「全新用户」返回默认索引，`writeIndex`
 * 于是被接受，第一次普通写入（界面 5s 轮询的 `rules-list` → `buildSnapshot` → `writeIndex`）
 * 就把空索引落盘。实测链条：截断 → 隔离 → 重启 → 空索引写回，场景/档案/记忆全没，
 * 原始内容只剩 `.corrupt-*` 文件，而全仓没有任何代码读它。
 *
 * 标记文件是**权威闸门**，`corruptIndexes` 退化为同进程内的快速路径：
 * 判「要不要拒写」时两者取或，判「是不是全新用户」时只看标记文件。
 */
export const QUARANTINE_MARKER = `${MEMORIES_INDEX_FILE}.quarantine.json`

/** 坏索引被隔离时的记录：时间、隔离文件、原因。 */
export interface QuarantineInfo {
  v: 1
  /** 隔离时刻（毫秒）。 */
  at: number
  /** 改名后的留存文件绝对路径；改名失败时是原文件路径（没有留存副本）。 */
  corruptFile: string
  /** 隔离原因，原样带给用户。 */
  reason: string
  /** 写下这个标记的插件版本，便于日后判断布局兼容性。 */
  pluginVersion: string
}

/** 标记文件绝对路径。 */
export function quarantineMarkerPath(stateDir: string): string {
  return join(stateDir, QUARANTINE_MARKER)
}

/**
 * 写隔离标记（**原子写**，best-effort）。
 *
 * 失败不改变隔离判定 —— 该拒的写照样拒（进程内 Map 仍在），只是重启后没有持久闸门。
 * 所以这里 catch 后只 warn：写标记失败是「保护降级」，不是「本次操作失败」。
 */
export async function writeQuarantineMarker(stateDir: string, info: Omit<QuarantineInfo, 'v' | 'at'>): Promise<void> {
  try {
    await mkdir(stateDir, { recursive: true })
    await writeFileAtomically(
      quarantineMarkerPath(stateDir),
      JSON.stringify({ v: 1, at: Date.now(), ...info } satisfies QuarantineInfo, null, 2),
    )
  } catch (e) {
    console.warn(
      `[dsh-plugin-tool-management] 隔离标记写入失败（重启后失去持久闸门）：`
      + `${String((e as Error)?.message ?? e)}`,
    )
  }
}

/** 读隔离标记；不存在 / 读不出 / 形状不对 → `null`（一律不猜）。 */
export async function readQuarantineMarker(stateDir: string): Promise<QuarantineInfo | null> {
  try {
    const obj = JSON.parse(await readFile(quarantineMarkerPath(stateDir), 'utf8')) as Partial<QuarantineInfo>
    if (!obj || typeof obj !== 'object') return null
    if (typeof obj.corruptFile !== 'string') return null
    return {
      v: 1,
      at: Number.isFinite(obj.at) ? Number(obj.at) : 0,
      corruptFile: obj.corruptFile,
      reason: typeof obj.reason === 'string' ? obj.reason : '',
      pluginVersion: typeof obj.pluginVersion === 'string' ? obj.pluginVersion : '',
    }
  } catch { return null }
}

/** 同步版（`writeIndex` 的闸门是同步的，不能 await）。读不到就当作没有。 */
export function hasQuarantineMarker(stateDir: string): boolean {
  return readFileIfExistsSync(quarantineMarkerPath(stateDir)) !== null
}

/** 清掉隔离标记（修复完成后调用）。不存在就算了。 */
export async function clearQuarantineMarker(stateDir: string): Promise<void> {
  await rm(quarantineMarkerPath(stateDir), { force: true }).catch(() => undefined)
}

/** 同步版：只给 `readIndexSync` 的成功解析路径用（不能在注入热路径上 await）。 */
function clearQuarantineMarkerSync(stateDir: string): void {
  try { rmSync(quarantineMarkerPath(stateDir), { force: true }) } catch { /* best effort */ }
}

/**
 * 把**解析失败**的索引改名留存并记录该 stateDir 已损坏（幂等，只记一次）。
 *
 * 只给 `parseOrQuarantine` 用（解析失败）。**读失败不要用它** —— 那条路要的是
 * `markIndexUntrusted`：读失败可能是瞬时的，改名会把"重试即可恢复"升级成"记忆全没了"。
 *
 * 改名成功后**追加写持久标记**。没有它，重启即失去闸门（见 `QUARANTINE_MARKER` 注释）。
 */
export async function quarantineIndex(stateDir: string): Promise<void> {
  const key = resolve(stateDir)
  if (corruptIndexes.has(key)) return
  const abs = join(stateDir, MEMORIES_INDEX_FILE)
  // 同毫秒两次隔离会撞名：Date.now() 之外补一个进程内序号（与 runtime/host-patch.ts 的 backupStamp 同思路）。
  const kept = `${abs}.corrupt-${quarantineStamp()}`
  try {
    renameSync(abs, kept)
    corruptIndexes.set(key, kept)
    await writeQuarantineMarker(stateDir, {
      corruptFile: kept,
      reason: '记忆索引解析失败（JSON 无法解析或形状不合法）',
      pluginVersion: pluginVersionOf(),
    })
  } catch {
    // 改名失败（被占用/权限）不改判定：仍然标记损坏并拒绝写，只是没有留存副本。
    corruptIndexes.set(key, abs)
  }
  console.warn(
    `[dsh-plugin-tool-management] 记忆索引解析失败，已停止写入以免覆盖你的数据。`
    + `损坏的原文件已留存为 ${kept} —— 请检查它（或删除后重启 DSH）再继续操作。`,
  )
}

/** 隔离文件名的 `ms+序号` 戳：同毫秒多次隔离不撞名。 */
let quarantineSeq = 0
function quarantineStamp(): string {
  quarantineSeq = (quarantineSeq + 1) % 1000
  return `${String(Date.now()).padStart(13, '0')}${String(quarantineSeq).padStart(3, '0')}`
}

/**
 * 插件版本号（只读一次，读不到就是 'unknown'）。
 *
 * 不引 `index.ts` 的 `PKG_VERSION`：本文件被 `service.ts` 引用，反向依赖会在运行时成环。
 * 读失败不该影响隔离本身 —— 它只写进标记文件供人判断布局兼容性。
 */
let cachedVersion: string | undefined
function pluginVersionOf(): string {
  if (cachedVersion !== undefined) return cachedVersion
  try {
    const req = createRequire(import.meta.url)
    cachedVersion = String((req('../../package.json') as { version?: unknown })?.version || 'unknown')
  } catch { cachedVersion = 'unknown' }
  return cachedVersion
}

/**
 * 标记该 stateDir 的索引**不可信** → 写侧拒写、读侧按「全部未启用」投影。**不动文件**。
 *
 * 为什么读失败不能走 `quarantineIndex`（次生风险）：那条路会
 * `renameSync` 把文件改名成 `.corrupt-*`。但「读失败」与「解析失败」的**确定性**不同 ——
 * parse 失败对同一份内容可复现（文件确实坏了，改名留存是对的）；而读失败常常是**瞬时**的
 * （Windows 上杀软 / 索引器 / 备份软件占住会报 EACCES/EBUSY），内容很可能完好。对一次瞬时
 * 故障执行改名，等于把「重试即可恢复」升级成「记忆全没了（数据在 `.corrupt-*` 里，需人工
 * 恢复）」。所以这里只标记：数据留在原位，当前进程拒写（不会被空索引覆盖），故障过去后
 * 自动恢复 —— `parseOrQuarantine` 成功时会解除标记。
 */
export function markIndexUntrusted(stateDir: string, reason: string): void {
  const key = resolve(stateDir)
  const first = !corruptIndexes.has(key)
  // 值 `''` = 文件未被改动（仍在原位）—— `writeIndex` 的错误消息据此换措辞。
  corruptIndexes.set(key, '')
  if (!first) return // 幂等：重复的失败不再刷日志
  console.warn(
    `[dsh-plugin-tool-management] ${reason}，已停止写入以免覆盖你的数据。`
    + `原文件未被改动（仍在 ${join(stateDir, MEMORIES_INDEX_FILE)}）—— 若它其实完好，`
    + `下次读取成功会自动恢复；也可检查后重启 DSH。`,
  )
}

/** 该 stateDir 的索引是否已判定不可信（写侧拒绝落盘，读侧按「全部未启用」处理）。 */
export function isIndexQuarantined(stateDir: string): boolean {
  return corruptIndexes.has(resolve(stateDir))
}

/** 解析索引；失败即隔离该文件并返回默认索引（写侧由 writeIndex 拦截）。 */
export async function parseOrQuarantine(stateDir: string, raw: string): Promise<RulesIndex> {
  try {
    const index = parseIndex(raw)
    // 读到了能解析的内容 → 之前那次「不可信」判定已过期，解除。
    // 只对 `markIndexUntrusted` 那类（文件仍在原位）有意义：parse 失败时文件已被改名，
    // 后续读到的是 ENOENT，走不到这里 —— 所以这一行不会削弱 parse 失败的 fail-closed。
    corruptIndexes.delete(resolve(stateDir))
    // 磁盘标记也要一起撤：用户手工把索引修好后，只有内存解除、标记还在，writeIndex 会
    // 继续拒写，直到点「一键修复」或重启 —— 状态与文件已经不一致了。
    if (hasQuarantineMarker(stateDir)) await clearQuarantineMarker(stateDir)
    return index
  } catch {
    await quarantineIndex(stateDir)
    return defaultIndex()
  }
}

/** 读记忆索引。文件不存在按空索引；解析失败会把坏文件改名留存，避免下一次写覆盖用户配置。 */
export async function readIndex(stateDir: string): Promise<RulesIndex> {
  let raw: string
  try {
    raw = await readFile(join(stateDir, MEMORIES_INDEX_FILE), 'utf8')
  } catch (e) {
    // 只有 **ENOENT**（文件不存在）= 全新用户。其余 IO 错误必须与它分开 —— 这里曾经把两者
    // 合并成「返回默认索引」，于是这一次读失败之后的任何一次写都会「读空 → 改一处 → 整份写」，
    // 把用户全部配置（场景记录 / 档案 / 启用集合 / 每条记忆的 enabled/order/tags/pinned/note /
    // 模式快照）换成空索引；更糟的是**纯读 op 也会落盘**（`rules-list` 是界面 5s 轮询的读 op，
    // 而 buildSnapshot 补 `global` 记录后会 writeIndex），也就是打开面板就可能触发覆盖。
    // 现在按 fail-closed 处理：标记该 stateDir 不可信（写侧随即拒写），读侧退默认索引（可见症状）。
    // 用 `markIndexUntrusted` 而不是 `quarantineIndex`：读失败可能是瞬时的，**不改名**用户的文件。
    if (errnoCode(e) === 'ENOENT') {
      // 文件不在，先看是不是隔离改名留下的空位（标记文件）。有标记就不是全新用户，
      // 是「已隔离、闸门只存在于磁盘上」——必须判不可信，否则这条链会继续往下走：
      // 默认索引 → 界面 5s 轮询的 rules-list → buildSnapshot 补 global → writeIndex 整份落盘。
      if (hasQuarantineMarker(stateDir)) {
        markIndexUntrusted(stateDir, '记忆索引此前解析失败已被隔离（见隔离标记）')
        return defaultIndex()
      }
      return defaultIndex()
    }
    markIndexUntrusted(stateDir, `记忆索引读失败（${errnoText(e)}）`)
    return defaultIndex()
  }
  return await parseOrQuarantine(stateDir, raw)
}

/**
 * 同步读索引：注入文本的渲染路径不能 await（见文件内「两相扫描」注释）。
 *
 * 带 `mtimeMs:size` 指纹缓存：一次装配里这个函数会被调到 2 次以上，每个模型 step 都重读
 * 重解一遍整份索引没有意义。指纹**必须**在 —— 索引可能被别的 DSH 实例或用户手工改动，
 * 只按自身写入失效会让插件一直用旧值（表现为「记忆停不掉」）。stat 失败（文件被删 / 被
 * 隔离改名）即丢缓存。同款手法见 `readPresetTextSync` 与 subagents 的 enabledStamp。
 *
 * ⚠️ 返回的可能是**缓存实例**，调用方只许读；写索引一律走异步 `readIndex`（它每次重新解析，
 * 拿到新对象）。当前两个调用方（`sceneMemory` / `resolveScenePreset`）及其下游
 * （`signatureOfIndex` / `resolveActiveScenes` / `sceneLine` / `compareSceneBuckets` /
 * `sceneOrderOf`）都已确认只读 —— 新增调用方请保持这条。
 *
 * 退默认索引在注入侧等于 `enabled ?? true` → 用户显式停用的记忆会**重新注入**；隔离之后
 * `isIndexQuarantined()` 为真，调用方按 `forceDisabled` 投影成「全部未启用」（宁可少注入，
 * 也不注入用户关掉的东西）。写侧同时也被保护（见 writeIndex）。
 */
export const indexSyncCache = new Map<string, { key: string; value: RulesIndex }>()

/** 同步读记忆索引（带 stat 指纹缓存），给同步调用点用。 */
export function readIndexSync(stateDir: string): RulesIndex {
  const file = join(stateDir, MEMORIES_INDEX_FILE)
  let key: string
  try {
    const st = statSync(file)
    key = `${st.mtimeMs}:${st.size}`
  } catch (e) {
    indexSyncCache.delete(stateDir)
    // 文件不存在 = 全新用户；其余 IO 错误（被占住/权限）→ 标记不可信（写侧拒写 + 读侧 forceDisabled）。
    // 同样**不改名**文件（瞬时故障要能自愈，见 `markIndexUntrusted`）。
    if (errnoCode(e) !== 'ENOENT') {
      markIndexUntrusted(stateDir, `记忆索引读失败（${errnoText(e)}）`)
    } else if (hasQuarantineMarker(stateDir)) {
      // 隔离改名把文件移走了，重启后只剩 ENOENT —— 有标记就不是全新用户（同 readIndex）。
      markIndexUntrusted(stateDir, '记忆索引此前解析失败已被隔离（见隔离标记）')
    }
    return defaultIndex()
  }
  const cached = indexSyncCache.get(stateDir)
  if (cached && cached.key === key) return cached.value
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch (e) {
    // stat 与 read 之间文件可能被换掉（写侧是 temp + rename），ENOENT 属正常竞态 → 只丢缓存；
    // 其余错误与上面同口径：隔离，别把「读失败」当成「全部启用」。
    indexSyncCache.delete(stateDir)
    if (errnoCode(e) !== 'ENOENT') markIndexUntrusted(stateDir, `记忆索引读失败（${errnoText(e)}）`)
    return defaultIndex()
  }
  // 同步路径不能 await：**fire-and-forget** 隔离 + 同步退默认索引。
  // parse 失败时该文件每次都会失败，异步隔离与同步读取无竞态；读侧因此立即按
  // forceDisabled 投影（宁可少注入，也不注入用户关掉的东西），写侧由 writeIndex 兜住。
  let value: RulesIndex
  try {
    value = parseIndex(raw)
    corruptIndexes.delete(resolve(stateDir))
    // 与 parseOrQuarantine 同一条：手工恢复出可解析的文件后，持久闸门必须跟着撤，
    // 否则 writeIndex 会一直拒绝写入。只在标记存在时才碰磁盘。
    if (hasQuarantineMarker(stateDir)) clearQuarantineMarkerSync(stateDir)
  } catch {
    void quarantineIndex(stateDir).catch(() => undefined)
    value = defaultIndex()
  }
  indexSyncCache.set(stateDir, { key, value })
  return value
}

/** 原子写记忆索引；索引不可信（解析失败后）时拒绝写入，不拿空索引换掉用户配置。 */
export async function writeIndex(stateDir: string, index: RulesIndex): Promise<void> {
  // 索引不可信时拒绝写入：这一次写会把空索引落盘，等于用一次解析失败换掉用户全部配置。
  // 值分两种：非空 = parse 失败后改名的留存路径；`''` = 读失败、文件未被改动（仍在原位）。
  const kept = corruptIndexes.get(resolve(stateDir))
  // `durable` = 本进程没触发过隔离，但磁盘上有隔离标记（上一次进程干的）。
  // 只查 Map 会漏掉「重启后第一次写」—— 那正是隔离跨重启失效的那一环。
  const durable = kept === undefined && hasQuarantineMarker(stateDir)
  if (kept !== undefined || durable) {
    // 组织错误消息：durable 时优先用标记里的 corruptFile（比口径更准：文件在哪个盘上一目了然）。
    const markerInfo = durable ? await readQuarantineMarker(stateDir) : null
    const keptPath = kept || markerInfo?.corruptFile || ''
    throw new Error(
      keptPath
        ? `记忆索引文件损坏，已拒绝写入以免覆盖你的数据（原文件留存为 ${keptPath}）。`
          + `请在「记忆管理」页点「一键修复」，或检查/删除该损坏文件后重启 DSH，再重试本次操作。`
        : `记忆索引当前读不到，已拒绝写入以免覆盖你的数据。原文件未被改动`
          + `（仍在 ${join(stateDir, MEMORIES_INDEX_FILE)}）—— 多半是被别的进程暂时占住，`
          + `稍后重试即可；若持续如此，请检查该文件后重启 DSH。`,
    )
  }
  await mkdir(stateDir, { recursive: true })
  await writeFileAtomically(join(stateDir, MEMORIES_INDEX_FILE), JSON.stringify(index, null, 2))
}

/**
 * 一键修复：把隔离留存的 `.corrupt-*` 文件重新装回 `memories-index.json`。
 *
 * 前提是索引**已经**处在一个不可信状态：要么本进程隔离过（Map 里有），要么磁盘上有标记。
 * 此时原位置要么空着（改名了）要么是个坏文件 —— 无论哪种，覆盖它都丢不了任何还没丢的东西。
 * 所以触发的先决条件天然就是安全的，不需要两步确认。
 *
 * 行为：解析最新的留存文件 → 通过校验才落盘 → 清 Map + 清标记。
 * 留存文件也解析不了就**什么都不做**（保留现场），让用户去手工处理 —— 修不了还硬写，
 * 等于把「一个已知的坏状态」换成「一个悄悄通过校验的空状态」。
 *
 * 修好后 `.corrupt-*` **不删**：它是这次事故唯一的现场副本（内容与修回去的完全一致，
 * 删了就没有第二次机会）。要清理走「兼容 → 清理旧备份」或手工删。
 */
export async function repairFromQuarantine(stateDir: string): Promise<RulesIndex | null> {
  const abs = join(stateDir, MEMORIES_INDEX_FILE)
  const kept = corruptIndexes.get(resolve(stateDir))
  const marker = await readQuarantineMarker(stateDir)
  // 留存文件候选：Map 里的路径优先（本进程亲眼改名的），否则用标记里的，最后扫目录兜底。
  let source = kept && kept !== abs ? kept : (marker?.corruptFile && marker.corruptFile !== abs ? marker.corruptFile : '')
  if (!source) {
    const dir = dirname(quarantineMarkerPath(stateDir))
    const list = await readdir(dir).catch(() => [] as string[])
    const found = list
      .filter(name => name.startsWith(`${basename(abs)}.corrupt-`))
      .map(name => join(dir, name))
      .sort()
    source = found[found.length - 1] || ''
  }
  if (!source) return null
  let index: RulesIndex
  try {
    index = parseIndex(await readFile(source, 'utf8'))
  } catch {
    return null
  }
  await repairFromQuarantineRaw(stateDir, index)
  // 修好了：本地与持久闸门一起撤。
  corruptIndexes.delete(resolve(stateDir))
  await clearQuarantineMarker(stateDir)
  indexSyncCache.delete(stateDir)
  return index
}

/** writeIndex 的免检版：仅在修复路径调用（闸门正是要撤的对象）。 */
export async function repairFromQuarantineRaw(stateDir: string, index: RulesIndex): Promise<void> {
  await mkdir(stateDir, { recursive: true })
  await writeFileAtomically(join(stateDir, MEMORIES_INDEX_FILE), JSON.stringify(index, null, 2))
  corruptIndexes.delete(resolve(stateDir))
  await clearQuarantineMarker(stateDir)
  indexSyncCache.delete(stateDir)
}

// ── 场景记录（索引内，`memories-index.json` 的 scenes 切片）+ 旧布局迁移 ────────

/** 索引条目 → 场景记录（供 UI 直接渲染）。 */
export function sceneRecordOf(name: string, entry: SceneIndexEntry | undefined): SceneRecord {
  const e = entry || {}
  return {
    name,
    ...(name === GLOBAL_SCENE ? { label: e.label || GLOBAL_SCENE_LABEL } : (e.label ? { label: e.label } : {})),
    ...(e.description ? { description: e.description } : {}),
    ...(e.prompt ? { prompt: e.prompt } : {}),
    order: e.order ?? (name === GLOBAL_SCENE ? 0 : DEFAULT_GROUP_ORDER),
    ...(e.createdAt ? { createdAt: e.createdAt } : {}),
  }
}

/** 提示词预设 id 的口径与提示词预设服务**同源**（id 什么都能写）。 */

/** 校验场景要绑定的提示词预设 id；返回 `''` 表示解绑，`null` 表示非法。 */
export function normalizeScenePromptId(value: unknown): string | null {
  const id = String(value ?? '').trim()
  if (id === '') return ''
  const result = normalizePresetId(id)
  return result.ok ? result.id : null
}

/** 路径是否存在（不跟随符号链接；用于迁移前置判断）。 */
export async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch {
    return false
  }
}

/** 读文件；不存在返回 null，别的错误照抛。 */
export function readFileIfExistsSync(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

/**
 * 同步读文件：**不存在**返回 `null`，其余 IO 失败**抛异常**。
 *
 * 与 `readFileIfExistsSync` 只差这一条，而它正是注入通道要的：那个函数把「不存在」与
 * 「读失败」一起吞成 `null`，调用方据此把后者读成「这一轮没内容」，进而在该域此前发布过时
 * 发出一条假的「已清空 —— 此前注入的同类内容不再有效」。
 * 凡是"读失败必须出声"的读路径都用这个；界面投影那类"失败退化成空"的路径仍用上面那个。
 */
export function readFileOrThrowSync(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch (e) {
    if (isAbsentError(e)) return null
    throw e
  }
}
