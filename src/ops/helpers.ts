// 通用 op helper：版本回执、打开技能来源、按当前预设计算子智能体工具限制。
import { spawn } from 'node:child_process'
import { MCP_TOOL_PREFIX, toolSchemasOf } from '../host-names.js'
import { isInsideRootResolved } from '../paths.js'
import type { createCandidates } from '../scenes/candidates.js'
import { defaultPersonasDir } from '../subagents/service.js'
import { decideToolFilter } from '../subagents/tool-filter.js'
import type { ToolFilterDecision } from '../subagents/persona-types.js'

/** 通用 op helper 的依赖：当前版本、技能来源判断与候选源。 */
export interface OpsHelpersDeps {
  version: string
  skills: { isInsideKnownSkillRoot(abs: string): Promise<boolean> }
  exists(abs: string): Promise<boolean>
  tools: unknown
  candidates(): ReturnType<typeof createCandidates>
}

/** 通用 op helper 面。 */
export interface OpsHelpers {
  pluginVersion(): Promise<any>
  skillOpen(args: any): Promise<any>
  subagentToolFilterFor(persona: any, agentCtx: unknown): Promise<ToolFilterDecision>
}

/** 创建通用 op helper 函数组。 */
export function createOpsHelpers(deps: OpsHelpersDeps): OpsHelpers {
// ---------- ops ----------
async function pluginVersion(): Promise<any> {
  return { ok: true, version: deps.version }
}


// ---------- 用系统默认编辑器打开技能来源 ----------
// 发出去就不管：启动器自己 detach，编辑器卡住也不会挂住请求。只接受**已存在的
// Markdown 源文件** —— 这条路由虽然同源 + token 门控，也不能变成「启动任意程序」的入口。
function openWithSystemEditor(abs: string): boolean {
  try {
    const platform = process.platform
    const command = platform === 'win32' ? 'explorer.exe' : platform === 'darwin' ? 'open' : 'xdg-open'
    const child = spawn(command, [abs], { detached: true, stdio: 'ignore', windowsHide: true })
    child.on('error', () => {})
    child.unref()
    return true
  } catch (e) { return false }
}
async function skillOpen(args: any): Promise<any> {
  const abs = String((args && args.path) || '').trim()
  if (!abs) return { ok: false, error: '缺少 path' }
  if (!/^([A-Za-z]:[\\/]|\\\\|\/)/.test(abs)) return { ok: false, error: '需要绝对路径' }
  // 接受面与报错文案必须一致：这里认 `.md` / `.markdown` / `.txt`，错误文案就得照实说
  // （此前写"只支持打开 Markdown 源文件"，把 `.txt` 藏在接受面里 —— 用户按文案判断
  // 哪些文件能开，会与实际对不上）。
  if (!/\.(md|markdown|txt)$/i.test(abs)) return { ok: false, error: '只支持打开文本源文件（.md / .markdown / .txt）' }
  // 边界：只允许打开「技能来源」或人设目录里的文件。这个 op 会把路径交给系统默认编辑器，
  // 不设边界就等于「任意绝对路径 → 启动外部程序」（此前只校验了后缀与存在性）。
  const inPersonas = await isInsideRootResolved(defaultPersonasDir(), abs).catch(() => false)
  if (!inPersonas && !(await deps.skills.isInsideKnownSkillRoot(abs))) {
    return { ok: false, error: '只能打开技能来源或人设目录内的文件' }
  }
  if (!(await deps.exists(abs))) return { ok: false, error: '文件不存在：' + abs }
  if (!openWithSystemEditor(abs)) return { ok: false, error: '无法调用系统默认打开方式' }
  return { ok: true, path: abs }
}

/** 调用方 agent 跑在哪个 Agent 预设上；判断不了返回 null（绝不猜）。 */
function currentPresetId(agentCtx: unknown): string | null {
  if (agentCtx === undefined || agentCtx === null) return null
  try {
    const roster = deps.candidates().presetRoster()
    if (roster === undefined || typeof roster.composedPreset !== 'function') return null
    const id = String(roster.composedPreset(agentCtx) ?? '')
    return id === '' ? null : id
  } catch { return null }
}

/**
 * 人设的工具限制：按**当前会话的预设**决定这次委派下发什么（规则见 decideToolFilter）。
 * 已知工具名 = 宿主平面（含 MCP）∪ 当前预设的工具；枚举失败时退化成宿主平面，
 * 于是模式名单里的预设侧工具会被如实记为"当前不存在"，而不是造成官方 restrict 抛错。
 */
async function subagentToolFilterFor(persona: any, agentCtx: unknown): Promise<ToolFilterDecision> {
  let hostNames: string[] = []
  try {
    hostNames = (await toolSchemasOf(deps.tools)).map((s) => String(s.name)).filter(Boolean)
  } catch { hostNames = [] }
  const mcp = hostNames.filter((name) => name.startsWith(MCP_TOOL_PREFIX))
  const known = new Set<string>(hostNames)
  const presetId = currentPresetId(agentCtx)
  if (presetId !== null) for (const name of await deps.candidates().presetToolNames(presetId)) known.add(name)
  return decideToolFilter(persona, presetId, { names: known, mcp })
}

  return { pluginVersion, skillOpen, subagentToolFilterFor }
}
