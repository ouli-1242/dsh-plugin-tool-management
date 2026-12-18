// MCP「已知工具」侧车的纯数据处理：归一化、可用工具计数与单工具停用判定。
import { MCP_TOOL_PREFIX, splitMcpToolName } from '../host-names.js'
import { isUnsafeKey } from './disabled-tools.js'

/**
 * 「已知工具」侧车里的一个条目：工具名 + **最后一次运行时的描述**。
 *
 * 描述也一起存（早期只存名字）：未运行的服务器在 `tools.getAll()` 里什么都没有，
 * 详情页只能对每个工具重复一句「描述暂不可用」。而描述在服务器运行时就拿得到，顺手存下来，
 * 未运行时就能显示上次见过的描述（界面标「上次运行时」，不假装是实时数据）。
 * 旧侧车文件是 `string[]`，`normalizeKnownTools` 兼容读取。
 */
export interface KnownMcpTool {
  name: string
  description?: string
}

/**
 * 归一化「已知工具」侧车的一行值。
 *
 * 兼容两种格式：旧版 `string[]`（只存名字）与新版 `Array<{name, description?}>`。
 * 非法名字、重复名字一律丢掉并去重后按名字排序 —— 排序保证写盘内容稳定（不会因为枚举顺序
 * 变化而反复重写侧车）。导出仅为测试接缝（与 client 的 `memDefaultPickIds` 同一用意）。
 */
export function normalizeKnownTools(raw: unknown): KnownMcpTool[] {
  if (!Array.isArray(raw)) return []
  const out: KnownMcpTool[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    const name = typeof item === 'string'
      ? item
      : String((item as { name?: unknown } | null)?.name ?? '')
    if (!name || !/^[A-Za-z0-9_-]{1,128}$/.test(name) || seen.has(name)) continue
    seen.add(name)
    const description = typeof item === 'object' && item !== null && typeof (item as { description?: unknown }).description === 'string'
      ? String((item as { description: string }).description)
      : undefined
    out.push({ name, ...(description ? { description } : {}) })
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

/**
 * 「当前可用」工具数：已知工具名里未被停用表扣减的个数；`*` = 整台停用 → 0。
 *
 * 场景档案收窄与手动逐工具开关写的是同一张停用表，所以**段、页面、`mcp_manager_list`
 * 三处的「N 个工具」都必须是这个数** —— 用扣减前的总数会让模型看到自己 schema 里
 * 并不存在的工具（数字与能调的工具对不上），页面也会和详情页的开关自相矛盾。
 * 导出仅为测试接缝（与 `normalizeKnownTools` 同一用意）。
 */
export function countEnabledTools(known: ReadonlySet<string> | readonly string[], disabled: readonly string[]): number {
  const off = Array.isArray(disabled) ? disabled : []
  if (off.indexOf('*') >= 0) return 0
  let n = 0
  for (const tool of known) if (off.indexOf(tool) < 0) n++
  return n
}


/**
 * 单工具停用判定（含整服务器通配 `*`——场景档案的"MCP 工具集=整台"写的就是它）。
 *
 * 切分走 `splitMcpToolName`（`host-names.ts`）—— **全插件唯一的一套切分规则**。
 *
 * 为什么不能用更简单的切法（两条老路都试过，都会 fail-open）：
 *   * 用 `indexOf('__')` 取**第一个**：serverName 含 `__` 时被截成 `a` → 查表未命中 →
 *     **返回 false（不拦）** → 被停用的工具仍可调用。这是**执行侧**守卫失效，不只是显示问题：
 *     调用链是 `tools.guard`（`index.ts`）→ `mcp.isToolDisabled`（本文件的出口，喂的就是本函数），
 *     而文件头承诺 disabled = invisible AND uncallable。
 *   * 守卫用「最长已知 serverName 前缀匹配」（候选 = 停用表的键）而显示侧（`index.ts` 的
 *     `toolKeyParts`）用「取最后一个 `__`」：**两套规则并存**，于是「工具名含 `__`」时守卫与
 *     界面键仍会给出不同的 `(server, tool)`。
 *   * 现在两侧共用 `splitMcpToolName`（最长候选命中，一个都不命中才退回最后一个 `__`）。
 *
 * 候选集合取**停用表的键**，不是「全部已配置服务器」—— 理由见 `splitMcpToolName` 的文档：
 * 设 `a` 的 `b__c` 被停用、而 `a__b` 只是配置了、没停用任何工具，全名 `mcp__a__b__c` 在放宽后
 * 最长匹配取 `a__b`（tool 只剩 `c`）→ 查 `a__b` 未命中 → **放行一个真的被停用的工具**
 * （fail-open）。候选只有 `{a}` 时切出 `a`/`b__c` → 命中 → 拦住。
 * 歧义时偏向「停用表里有的那个服务器」才是守卫该有的方向。
 *
 * 本函数是**纯函数**（不读闭包状态），因此提到模块作用域并导出：既是"两侧同源"的可测接缝，
 * 也让 `createMcpManager` 不再需要为它保留一个闭包内定义。
 */
export function isToolDisabledIn(map: Record<string, string[]>, fullName: string): boolean {
  const name = String(fullName == null ? '' : fullName)
  if (!name.startsWith(MCP_TOOL_PREFIX)) return false
  const rest = name.slice(MCP_TOOL_PREFIX.length)
  let matchedAny = false
  // `mcp__a__b__c` 在 `a` 与 `a__b` 同时是停用表键时有两种归属。只靠名字无法判定，
  // 守卫按 fail-closed 取“任一候选命中即拒”：宁可误伤另一台的同名工具，也不放行一个
  // 真的被停用的工具。
  for (const [server, list] of Object.entries(map || {})) {
    if (isUnsafeKey(server) || !Array.isArray(list)) continue
    if (rest.length <= server.length + 2) continue
    if (!rest.startsWith(server + '__')) continue
    matchedAny = true
    const tool = rest.slice(server.length + 2)
    if (tool && (list.indexOf('*') >= 0 || list.indexOf(tool) >= 0)) return true
  }
  if (matchedAny) return false
  // 一个候选都没命中 → 与显示侧同一套兜底（最后一个 `__`）。猜出来的 server 不在表里，
  // 查表结果与“没有候选命中”一致。
  const parts = splitMcpToolName(name, [])
  if (parts === null) return false
  const list = map[parts.server]
  if (!list) return false
  return list.indexOf('*') >= 0 || list.indexOf(parts.tool) >= 0
}
