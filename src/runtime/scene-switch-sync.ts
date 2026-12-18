// 场景内改开关时同步写回当前场景档案：域开关到档案字段的映射与串行写回。
// 锁定或非场景模式直接放行；运行态写成功后由调用方保证本同步只做档案侧改动。
import type { createArchiveEngine } from '../memories/archive-engine.js'
import type { createMemoriesService } from '../memories/service.js'
import type { createMcpManager } from '../mcp/manager.js'

/** 场景档案同步的依赖：各域当前 op、档案引擎与场景锁。 */
export interface SceneSwitchSyncDeps {
  memoriesService: ReturnType<typeof createMemoriesService>
  rawSkillState(args?: any): Promise<any>
  mcp: ReturnType<typeof createMcpManager>
  archiveService: ReturnType<typeof createArchiveEngine>
  activeSceneName(): Promise<string | null>
  lockedSceneNames(): Promise<string[]>
  message(e: unknown): string
}

/** 场景开关同步面。 */
export interface SceneSwitchSync {
  syncSwitchToScene(opName: string, args: any): Promise<string | null>
}

/** 创建场景内开关 → 档案的同步器。 */
export function createSceneSwitchSync(deps: SceneSwitchSyncDeps): SceneSwitchSync {
  const { memoriesService, rawSkillState, mcp, archiveService, activeSceneName, lockedSceneNames, message } = deps
// ---------- 场景内改开关 = 同步改档案 ----------
/**
 * 用户要求：场景**未锁定**时，页面上的开关（MCP / 技能 / 子智能体 / 提示词）
 * 照常可用，改动**同步写进当前场景的档案**；只有「锁定」才冻结这些开关。
 * 记忆不在此列 —— 它的开关是 `rules[*].enabled` 单一真相源，本来就不经过场景档案。
 *
 * 为什么必须同步：档案的语义是「勾选集 = 该场景下开着的东西，段未定义 = 全关」（见
 * archive-engine 的四域同口径）。只改运行时、不改档案，退出场景会被快照整体回滚 ——
 * 用户看到的「改了」是假的；写进档案才既当下生效、下次进这个场景又照样生效。
 * 新增 / 改名 / 删除 / 备注 / 导入导出这些**内容**操作不进档案（它们不是场景维度）。
 */

/**
 * 技能档案 key 映射：`<来源 key>\u0000<条目名>` → `{ 档案 key, selectable }`。
 *
 * `selectable=false` = 被同名技能覆盖的副本，或结构不完整（core 拒绝启停）——
 * 这两种都**不可能生效**，勾进档案只会让「档案说开着、技能页说没启动」（用户实测）。
 * `skill-disable` 不受此限：它只是把键从档案里删掉，任何键都可以删。
 */
async function skillArchiveKeys(): Promise<Map<string, { key: string; selectable: boolean }>> {
  const map = new Map<string, { key: string; selectable: boolean }>()
  try {
    const r: any = await rawSkillState({})
    for (const root of ((r && r.data && r.data.roots) || [])) {
      const rootKey = String((root && root.key) || '')
      if (!rootKey) continue
      for (const sk of ((root && root.skills) || [])) {
        const entry = String((sk && sk.name) || '')
        if (!entry) continue
        // 与 skillRows / skillScan 同口径：档案里存**声明名**（frontmatter name）。
        // 用条目名拼 key 会被保存时的 stale 校验当成未知键丢掉。
        map.set(rootKey + '\u0000' + entry, {
          key: rootKey + '/' + String(sk.declaredName || entry),
          selectable: !sk.shadowedBy && sk.loadable !== false,
        })
      }
    }
  } catch { /* 读不到状态 → 调用方退化为原样拼 key */ }
  return map
}

/**
 * 某个来源下的技能档案 key（来源级开关用）：
 *  - `all`：该来源下**全部**键 —— 停用来源时按它清理（连历史残留一起清掉）；
 *  - `selectable`：真正**生效得了**的那些 —— 启用来源时只并入这一批。
 */
async function skillArchiveKeysOfRoot(rootKey: string): Promise<{ all: string[]; selectable: string[] }> {
  const all: string[] = []
  const selectable: string[] = []
  try {
    const r: any = await rawSkillState({})
    for (const root of ((r && r.data && r.data.roots) || [])) {
      if (String((root && root.key) || '') !== rootKey) continue
      for (const sk of ((root && root.skills) || [])) {
        const name = String((sk && sk.declaredName) || (sk && sk.name) || '')
        if (!name) continue
        const key = rootKey + '/' + name
        all.push(key)
        if (!sk.shadowedBy && sk.loadable !== false) selectable.push(key)
      }
    }
  } catch { /* 读不到 → 空列表 */ }
  return { all, selectable }
}

/** 字符串数组的「勾上 / 取消」（已处于目标状态时原样返回，避免无谓的档案写入）。 */
function toggleInList(list: string[], key: string, on: boolean): string[] {
  if (!key) return list
  const has = list.indexOf(key) >= 0
  if (on === has) return list
  return on ? [...list, key] : list.filter((x) => x !== key)
}

/** loader 条目 id → 服务器名（档案的 mcp 段按 serverName 存）。 */
async function serverNameOfId(id: string): Promise<string | null> {
  try {
    const r: any = await mcp.mcpmListView()
    for (const row of ((r && r.rows) || [])) {
      if (String((row && row.id) || '') === id) return String(row.serverName || row.id)
    }
  } catch { /* 读不到 → null（这一笔不同步，如实跳过） */ }
  return null
}

/**
 * 某台服务器当前**启用**的工具名（把档案里的 `'*'` 具化成具体名单时用）。
 *
 * live schema 优先（就是此刻真的存在的工具）；服务器没跑起来时退回「最后见过的工具名单 −
 * 停用表」——与 `computeMcpPlan` 的 `knownTools` 同源，别把「不知道」当成「一个都没有」。
 */
async function enabledToolNames(server: string): Promise<string[]> {
  // 停用表 unknown：这个函数的返回值会被**写进场景档案**。此时既不能报"全部启用"
  // （空数组 = 全部停用，正是旧的错误结果），也不能猜 —— 直接抛，让这一笔同步失败，
  // 由档案同步的回执如实告诉用户（见 syncSceneArchive 的 catch）。
  const read = await mcp.readDisabledToolsResult()
  if (read.status === 'corrupt' || read.status === 'unreadable') {
    throw new Error('the MCP disabled-tools table is unreadable: cannot expand the "all tools" entry into a name list (nothing was written to the archive)')
  }
  const live = await (async () => {
    try {
      const r: any = await mcp.ops['mcpm-tools']?.({ serverName: server })
      return ((r && r.tools) || []).filter((t: any) => t.enabled !== false).map((t: any) => String(t.name))
    } catch { return [] }
  })()
  if (live.length) return live
  try {
    const known = (await mcp.readKnownMcpTools())[server] || []
    const off = new Set(await mcp.readDisabledTools().then((m) => m[server] || []))
    if (off.has('*')) return []
    return known.map((item) => String(item.name)).filter((n) => !off.has(n))
  } catch { return [] }
}

/**
 * 把一次开关落到当前场景的档案上。
 * 返回 null = 无需改动（没有活动场景 / 已锁定 / 这一笔不影响档案）；
 * 返回字符串 = 档案没跟上（运行时已经生效，如实告诉用户，而不是假装成功）。
 *
 * **串行闸门**：档案是「读 → 改 → 写」三步，而撤销是**并发**发的
 * （`runUndo` 对每条改动各发一个请求）。5 条并发时每个请求都从同一份「全开」快照出发、
 * 各自只删掉自己那一台，最后落盘的是"只删掉一台"的结果 —— 表现就是**撤销把状态改成
 * 了反的**：场景里原本只开 1 台 MCP，全选后点撤销，结果变成 5 台开、1 台关。
 * 技能页同理（`skill-set-all` 逐条并发）。`scene-archive-save` 自己虽有写队列，
 * 但读发生在那条队列之外，所以队列救不了这个竞态 —— 必须把整段读改写串起来。
 * 非场景模式下没有这一步同步，所以只有"开着场景模式"才复现。
 */
let sceneSyncTail: Promise<unknown> = Promise.resolve()
function syncSwitchToScene(opName: string, args: any): Promise<string | null> {
  const run = () => syncSwitchToSceneLocked(opName, args)
  const next = sceneSyncTail.then(run, run)
  // 尾巴只用于排序，不传播结果/错误（否则一次失败会让后续每一次都跟着拒绝）。
  sceneSyncTail = next.then(() => undefined, () => undefined)
  return next
}
async function syncSwitchToSceneLocked(opName: string, args: any): Promise<string | null> {
  const scene = await activeSceneName()
  if (!scene) return null
  if ((await lockedSceneNames()).includes(scene)) return null
  // 开关方向。**先按 op 名判定「动词即方向」的那几个**，再看 `args.enabled`：
  // `skill-enable` / `skill-disable` / `skill-source-enable` / `skill-source-disable`
  // 的参数里**根本没有 `enabled` 字段**（只有 root / name），早先统一读 `args.enabled`
  // 会把它们一律读成 false，于是「在场景里打开某个技能」被同步成「关闭」——目标集合
  // 一次变化都没有 → 直接早退不写盘，用户看到的就是「开关了但档案不跟着变」
  // （用真实产物复现）。反向更糟：启用一个来源会被同步成「把该来源下的
  // 技能全部从档案里删掉」，档案与运行时当场对不上。
  // 其余 op 仍按宿主逐字对齐：`mcpm-tool-enabled` 的语义是「缺省 = 启用」（`enabled !== false`）。
  const enabled = opName === 'skill-enable' || opName === 'skill-source-enable'
    ? true
    : opName === 'skill-disable' || opName === 'skill-source-disable'
      ? false
      : args && typeof args.enabled === 'boolean'
        ? args.enabled === true
        : opName === 'mcpm-tool-enabled'
  let next: any
  let cur: any = {}
  try {
    const slice = await memoriesService.readArchiveSlice()
    cur = (slice.archives && slice.archives[scene]) || {}
    next = { ...cur }
    switch (opName) {
      case 'skill-enable':
      case 'skill-disable': {
        const root = String((args && args.root) || 'dsh')
        const entry = String((args && args.name) || '')
        const hit = (await skillArchiveKeys()).get(root + '\u0000' + entry)
        const key = (hit && hit.key) || root + '/' + entry
        // 勾进来这件事只对**生效得了**的技能做：被同名覆盖的副本、结构不完整的技能
        // 写进去也永远不生效（运行时那一步本来就跳过了它们），档案就会开始说谎。
        // 取消勾选（enabled=false）不受限——它只是把键删掉，历史残留正好顺手清掉。
        if (enabled && hit && !hit.selectable) return null
        next.skills = toggleInList(Array.isArray(next.skills) ? next.skills.slice() : [], key, enabled)
        break
      }
      case 'skill-set-all': {
        const items: any[] = Array.isArray(args && args.items) ? args.items : []
        const map = await skillArchiveKeys()
        let list: string[] = Array.isArray(next.skills) ? next.skills.slice() : []
        for (const item of items) {
          const root = String((item && item.root) || '')
          const entry = String((item && item.name) || '')
          if (!root || !entry) continue
          const hit = map.get(root + '\u0000' + entry)
          if (enabled && hit && !hit.selectable) continue
          list = toggleInList(list, (hit && hit.key) || root + '/' + entry, enabled)
        }
        next.skills = list
        break
      }
      case 'skill-source-enable':
      case 'skill-source-disable': {
        // 来源级没有独立字段：档案靠「来源下有没有被勾的技能」反推（computeSkillsPlan）。
        // 启用时只并入**生效得了**的技能（被覆盖的副本/结构不完整的整批不进档案）；
        // 停用时按**全部**键清（连历史残留一起清掉）。
        const keys = await skillArchiveKeysOfRoot(String((args && args.root) || ''))
        const pick = enabled ? keys.selectable : keys.all
        let list: string[] = Array.isArray(next.skills) ? next.skills.slice() : []
        if (enabled) { for (const k of pick) if (list.indexOf(k) < 0) list.push(k) }
        else { const drop = new Set(pick); list = list.filter((k) => !drop.has(k)) }
        next.skills = list
        break
      }
      case 'scope-intent-set': {
        // 全局意图改的是"这个场景下开着哪些东西"本身：MCP 段按服务器名勾选，
        // 来源段按"来源下可生效的技能"并入 / 清出（与来源开关同一条反推口径）。
        const domain = String((args && args.domain) || '')
        const state = String((args && args.value) || '')
        const keys: string[] = Array.isArray(args && args.keys)
          ? (args.keys as unknown[]).map((key) => String(key))
          : (args && args.key !== undefined && String(args.key) !== '' ? [String(args.key)] : [])
        if (domain === 'mcp') {
          const mcpSection = { ...((next.mcp && typeof next.mcp === 'object') ? next.mcp : {}) }
          for (const server of keys) {
            if (state === 'on') mcpSection[server] = '*'
            else delete mcpSection[server]
          }
          next.mcp = mcpSection
        } else if (domain === 'skillSources') {
          let list: string[] = Array.isArray(next.skills) ? next.skills.slice() : []
          for (const root of keys) {
            const rootKeys = await skillArchiveKeysOfRoot(root)
            const pick = state === 'on' ? rootKeys.selectable : rootKeys.all
            if (state === 'on') {
              for (const key of pick) if (list.indexOf(key) < 0) list.push(key)
            } else {
              const drop = new Set(pick)
              list = list.filter((key) => !drop.has(key))
            }
          }
          next.skills = list
        }
        break
      }
      case 'mcpm-set-enabled': {
        const server = await serverNameOfId(String((args && args.id) || ''))
        if (!server) return null
        next.mcp = { ...(next.mcp || {}) }
        if (enabled) next.mcp[server] = '*'
        else delete next.mcp[server]
        break
      }
      case 'mcpm-set-all': {
        if (!enabled) { next.mcp = {}; break }
        const all: Record<string, string> = {}
        try {
          const r: any = await mcp.mcpmListView()
          for (const row of ((r && r.rows) || [])) {
            const n = String((row && row.serverName) || '')
            if (n) all[n] = '*'
          }
        } catch { return null }
        next.mcp = all
        break
      }
      case 'mcpm-tool-enabled': {
        const server = String((args && args.serverName) || '')
        const tool = String((args && args.tool) || '')
        if (!server || !tool) return null
        const has = next.mcp && Object.prototype.hasOwnProperty.call(next.mcp, server)
        // 服务器没勾 = 该场景下这台服务器关着，工具级开关在运行时本来就不生效（工具不存在）。
        if (!has) return null
        const spec = next.mcp[server]
        if (spec === '*') {
          // '*' = 全部工具。只有「关掉某个工具」才需要具化；否则 '*' 已经涵盖了启用这一笔。
          if (enabled) return null
          const live = await enabledToolNames(server)
          next.mcp = { ...next.mcp, [server]: live.filter((t) => t !== tool) }
        } else {
          const list = Array.isArray(spec) ? spec.slice() : []
          next.mcp = {
            ...next.mcp,
            [server]: enabled
              ? (list.indexOf(tool) < 0 ? [...list, tool] : list)
              : list.filter((t) => t !== tool),
          }
        }
        break
      }
      case 'subagent-toggle': {
        const name = String((args && args.name) || '')
        next.subagents = toggleInList(Array.isArray(next.subagents) ? next.subagents.slice() : [], name, enabled)
        break
      }
      case 'quickprompt-toggle': {
        // 与上面几段**不同**：这一段未定义说的是"这一域保持现状"，不是"一个都没勾"。
        // 所以在没绑定的场景里手动勾一条快捷词，不该悄悄把它变成"按场景勾选"——
        // 那会让下一次进场景的行为整个换掉（用户看到的只是"我开了一个开关"）。
        if (!Array.isArray(next.quickPrompts)) return null
        const id = String((args && args.id) || '')
        if (!id) return null
        next.quickPrompts = toggleInList(next.quickPrompts.slice(), id, enabled)
        break
      }
      default: return null
    }
  } catch (e) {
    return message(e)
  }
  // 空段 = 未定义（「一个都没勾 = 全关」），删掉以免两种语义并存（与 scene-archive-save 同口径）。
  for (const seg of ['skills', 'subagents']) {
    const list = next[seg]
    if (Array.isArray(list) && list.length === 0) delete next[seg]
  }
  if (next.mcp && Object.keys(next.mcp).length === 0) delete next.mcp
  if (JSON.stringify(next) === JSON.stringify(cur)) return null   // 档案本来就是这样 → 不写盘
  // 与「在档案弹窗里点保存」走同一条路：落盘 + 就地重应用 + 快照并入（退出仍按进场景前还原）。
  try {
    const save: any = archiveService.ops['scene-archive-save']
    const res: any = await save({ scene, archive: next })
    if (res && res.ok === false) return String(res.error || '场景档案保存失败')
    if (res && res.applyError) return String(res.applyError)
  } catch (e) {
    return message(e)
  }
  return null
}

// handlers 后处理（抽到 ./request-gate.ts）：场景锁定守卫、开关同步档案、
// 读 op 的 anyLocked/activeScene 注解、子智能体失败清单 attach。
// 顺序即语义（先装的在内层），整段搬运未改。
//
// 整机迁移快照在门禁装好**之前**并入 handlers：它自己不写任何域的数据，
// 而是逐域调 handlers 表里那些 op —— 装好后取到的就是带门禁的那一份，场景锁定期间各域
// 自己拒绝，迁移这边不必再判一套锁。

  return { syncSwitchToScene }
}
