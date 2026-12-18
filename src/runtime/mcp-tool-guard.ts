// MCP 工具执行守卫与会话可见性接线：预热停用表、监听 agent 生命周期与工具变更。
// 守卫在热路径上只读 TTL 缓存；会话级判据与 tool 表开关都走调用方注入的同步读取。
import type { Context } from '@deepseek-ai/cordis'
import { clearRuntimeNote, noteRuntime } from '../compat/runtime-notes.js'
import { subagentDepthOf } from '../context-inject.js'
import { isMcpResourceTool, MCP_TOOL_PREFIX } from '../host-names.js'
import type { createMcpManager } from '../mcp/manager.js'
import type { createMcpPromptShadow } from '../mcp/prompt-shadow.js'
import { sessionIdOf, sessionScopeIdOf } from '../scope/resolve.js'
import type { createSkillCatalog } from '../skills/catalog.js'
import { toolAccessRoute, type ToolVisibilityJudge } from '../tools/deps.js'
import { PROACTIVE_MEMORY_TOOL } from '../tools/table.js'

/** MCP 工具执行守卫与可见性接线的依赖。 */
export interface McpToolGuardDeps {
  ctx: Pick<Context, 'on' | 'effect' | 'get'>
  mcp: ReturnType<typeof createMcpManager>
  mcpPromptShadow: ReturnType<typeof createMcpPromptShadow>
  skillCatalog: ReturnType<typeof createSkillCatalog>
  tools: { guard?: (fn: (exec: any) => string | undefined) => () => void }
  toolDeps: ToolVisibilityJudge
  warmMcpPromptShadows(agent: unknown): void
  sessionMcpVerdictSync(agent: unknown, toolName: string): 'allow' | 'deny' | undefined
  sessionServerHiddenOf(agent: unknown, serverName: string): boolean
  toolTableHiddenForSession(sessionId: string | null): ReadonlySet<string>
  ensureBaselineFor(sessionId: string): Promise<void>
  scopeKeyForAgent(agent: unknown): string | null
  scopeMode(): string
  message(e: unknown): string
}

/** 安装逐工具 MCP 开关的执行拦截与会话可见性监听。 */
export function installMcpToolGuard(deps: McpToolGuardDeps): void {
  const { ctx, mcp, mcpPromptShadow, skillCatalog, tools, toolDeps, warmMcpPromptShadows, sessionMcpVerdictSync, sessionServerHiddenOf, toolTableHiddenForSession, ensureBaselineFor, scopeKeyForAgent, scopeMode, message } = deps
// ---------- 逐工具 MCP 开关：执行拦截 + 可见性 ----------
try {
  mcp.warmUp().catch((e) => {
    // 读失败本身已经由四态读落过 note；这里只接住“读成功但预热后半段失败”的异常。
    if (mcp.disabledToolsIssue() === null) {
      noteRuntime({
        id: 'mcp-disabled-tools',
        label: 'MCP 停用表',
        kind: 'read',
        fallback: 'refuse-operation',
        detail: 'MCP 停用表预热失败（' + message(e) + '）：MCP 工具保持拒绝，直到读取成功或重置。',
        detailKey: 'mcp-disabled-tools.warmup',
        params: { reason: message(e) },
      })
    }
  })
} catch (e) { /* apply 里的同步异常同样由 unknown 状态兜底 */ }
// 可见性半边：官方 `tools.restrict()` 要求 **agent scope**，所以停用的工具要
// 逐个 agent 应用 —— 与技能侧同一套生命周期写法（`agent/created` / `agent/disposed`
// + 启动期扫一遍 `agents.list()`，见 skills/service.ts）。
if (typeof ctx.on === 'function') {
  try {
    ctx.effect(() => {
      const stop = (ctx.on as (event: string, cb: (payload: any) => void) => (() => void) | void)('agent/created', (payload) => {
        mcp.attachAgent(payload && payload.agent)
        warmMcpPromptShadows(payload && payload.agent)
        // 技能目录按会话 cwd 取数：先热一份，否则该会话首轮注入会少掉整段目录。
        // 子代理热的是**所属用户会话**那一份：它的目录 / 覆盖都继承父会话（见 `sessionScopeIdOf`）。
        const scopeSid = sessionScopeIdOf(payload && payload.agent)
        if (scopeSid !== null) void skillCatalog.warmSession(scopeSid)
        // 基线：**创建时**记一份"这个会话最开始的样子"——「退出模式」要回到它
        // 而只有现在这一刻取得才是创建时的样子（子代理会话不记：它们不占用户会话）。
        const sid = sessionIdOf(payload && payload.agent)
        if (sid !== null && subagentDepthOf(payload && payload.agent) === 0) void ensureBaselineFor(scopeKeyForAgent(payload && payload.agent) ?? sid)
      })
      return typeof stop === 'function' ? stop : () => { /* noop */ }
    }, 'dsh-plugin-tool-management: mcp visibility (agent created)')
    ctx.effect(() => {
      const stop = (ctx.on as (event: string, cb: (payload: any) => void) => (() => void) | void)('agent/disposed', (payload) => {
        mcp.detachAgent(payload && payload.agent)
        mcpPromptShadow.dispose(payload && payload.agent)
      })
      return typeof stop === 'function' ? stop : () => { /* noop */ }
    }, 'dsh-plugin-tool-management: mcp visibility (agent disposed)')
    ctx.effect(() => () => { mcpPromptShadow.disposeAll() }, 'dsh-plugin-tool-management: mcp prompt shadow cleanup')
    const agents = typeof ctx.get === 'function' ? ctx.get('agents') as { list?: () => unknown[] } | undefined : undefined
    if (agents && typeof agents.list === 'function') {
      for (const agent of agents.list()) {
        mcp.attachAgent(agent)
        warmMcpPromptShadows(agent)
        const scopeSid = sessionScopeIdOf(agent)
        if (scopeSid !== null) void skillCatalog.warmSession(scopeSid)
        // 老会话（本功能上线前创建的）没有基线：启动时补记一份"现在"——
        // 取不到创建时那一刻，这是能做到的最好一份（记不上时退出会如实降级为跟随全局）。
        const sid = sessionIdOf(agent)
        if (sid !== null && subagentDepthOf(agent) === 0) void ensureBaselineFor(scopeKeyForAgent(agent) ?? sid)
      }
    }
  } catch (e) { /* agents 服务不可用 → 仅靠事件（与技能侧同一退路） */ }
}
/**
 * 「会话层停用」那句话：按**当前隔离粒度**说清「别人」是谁。
 *
 * 按工作区时那一格是 `ws:<cwd>` —— 同工作区的每个对话都读它，写死「其他对话不受影响」
 * 是假话（与自举工具那轮同一个毛病）。
 */
function sessionDisabledNotice(): string {
  const mode = scopeMode()
  if (mode === 'workspace') return 'this tool is switched off for this workspace (other workspaces are unaffected)'
  if (mode === 'global') return 'this tool is switched off (global setting)'
  return 'this tool is switched off for this conversation (other conversations are unaffected)'
}
if (typeof tools.guard === 'function') {
  try {
    ctx.effect(() => tools.guard!((exec) => {
      const name = String((exec && exec.name) || '')
      const isMcpTool = name.startsWith(MCP_TOOL_PREFIX)
      // 官方那三个共享资源工具：按 `server` 参数判这台服务器在本作用域看不看得见。
      //
      // 为什么必须单独守：官方 `mcpResources.request()` 按「全局层 + 作用域链」解析服务器，
      // 而 provider 注册在**全局层** —— 所以别的会话租约起来的服务器，本会话照样能
      // 列出/读到它的资源。可见性层（restrict）管不到这个粒度（三个工具是共享的一套，
      // 摘掉就连自己看得见的服务器也读不到了）。
      //
      // 失败方向：算不出来**不拦**。与同文件里 `sessionMcpVerdictSync` 同一档：会话层是叠在
      // 全局规则之上的**视图**，读一次失手不该让模型在对话中途丢掉工具（`sessionServerHiddenOf`
      // 是纯内存读，几乎不会抛）。这与下面「停用表读不出来 ⇒ MCP 工具 fail-closed」不矛盾：
      // 那条守的是**停用表**（磁盘上的权威），这条守的是**会话层视图**（读不到就当没有覆盖）。
      if (isMcpResourceTool(name)) {
        try {
          const args = (exec && exec.arguments) as { server?: unknown } | undefined
          const server = String((args && args.server) || '')
          if (server !== '' && sessionServerHiddenOf(exec && exec.agent, server)) {
            return 'MCP server "' + server + '" is not available in this conversation'
          }
        } catch (e) { /* 算不出来 = 不拦 */ }
      }
      try {
        // unknown 必须先于会话 verdict：本会话显式开着也不能越过“停用表读不出来”。
        if (isMcpTool && mcp.disabledToolsState() === 'unknown') {
          return 'the MCP disabled-tools table is unreadable: every MCP tool is refused for now — repair it with tool_manager_switch (action="repair", target="mcp-disabled")'
        }
        // 会话层的判定：它有两个方向 —— `deny` 是"这个对话里关掉了"
        // `allow` 是"这个对话里显式开着"，后者要能**越过全局停用表**（逐工具开关按会话
        // 独立：全局关着的工具，本会话开着就该能调）。判据见 `sessionMcpVerdictSync`。
        const verdict = sessionMcpVerdictSync(exec && exec.agent, name)
        if (verdict === 'deny') return sessionDisabledNotice()
        // 只读 TTL 缓存、不做 I/O —— 这段跑在每一次工具调用的热路径上。
        if (verdict !== 'allow' && mcp.isToolDisabled(name)) {
          // 开关工具出厂默认关着：点名它之前先问一句它在这个 agent 手里没有 ——
          // 不在手但控制面工具在时指自举，两条都没有才让用户去面板（判据同 `toolAccessRoute`）。
          const route = toolAccessRoute(toolDeps, 'mcp_manager_switch', exec && exec.agent)
          return route === 'direct'
            ? 'this tool has been switched off on the MCP page (mcp_manager_switch can turn it back on)'
            : route === 'via-control'
              ? 'this tool has been switched off on the MCP page — enable mcp_manager_switch with tool_manager_switch (action="enable", tools:["mcp_manager_switch"]) and turn it back on there'
              : 'this tool has been switched off on the MCP page (the user has to turn it back on)'
        }
        // 兼容页关掉的工具：可见性半边（restrict）正常时模型根本看不到它，走到这里只有两种
        // 可能 —— 名字是猜的，或者可见性半边没生效（那条降级会上报）。执行侧一律拦住。
        if (toolTableHiddenForSession(scopeKeyForAgent(exec && exec.agent)).has(name)) {
          // 自主笔记那条不归工具表管：`tool_manager_switch` 主动过滤掉它、自己也被总开关
          // 锁着两条方向。让模型照下面的提示去 `tool_manager_switch` 开它只会撞墙，
          // 所以这里必须改指记忆页 —— 那是唯一能改总开关的地方。
          if (name === PROACTIVE_MEMORY_TOOL) {
            return 'this tool follows the autonomous memory master switch: turn it on in Settings → Memory (only the user can) — the tool table cannot enable it separately'
          }
          // 模型自己有出路就别把它推给用户：它手里有控制面工具（tool_manager_switch），
          // 能把这条打开 —— 说清怎么开，比说「去面板点」有用得多。
          return toolAccessRoute(toolDeps, name, exec && exec.agent) === 'none'
            ? 'this tool is switched off in this conversation\'s tool table (the user has to turn it back on)'
            : 'this tool is switched off in this conversation\'s tool table — enable it with tool_manager_switch (action="enable", tools:["' + name + '"])'
        }
      } catch (e) {
        // 守卫自身算不出来时，MCP 工具必须 fail-closed；其余工具保持原来的放行方向，
        // 避免一个守卫 bug 让整个工具表都不可用。
        if (isMcpTool) return 'the MCP disabled-tools table is unreadable: this call is refused'
      }
      return undefined
    }), 'dsh-plugin-tool-management: disabled mcp tool guard')
    clearRuntimeNote('mcp-tool-guard')
  } catch (e) {
    noteRuntime({
      id: 'mcp-tool-guard',
      label: 'MCP 工具执行守卫',
      kind: 'write',
      fallback: 'inform-only',
      detail: '执行守卫注册失败（' + message(e) + '）：停用的 MCP 工具可能仍可被调用；可见性摘除与停用表仍会尽力生效。',
      detailKey: 'mcp-tool-guard.register-failed',
      params: { reason: message(e) },
    })
  }
} else {
  noteRuntime({
    id: 'mcp-tool-guard',
    label: 'MCP 工具执行守卫',
    kind: 'write',
    fallback: 'inform-only',
    detail: '宿主 tools 服务没有 guard（官方接口变了）：执行侧拦截不存在，停用的 MCP 工具可能仍可被调用。',
    detailKey: 'mcp-tool-guard.missing',
  })
}
if (typeof ctx.on === 'function') {
  try {
    // MCP 服务器随实例增删注册 / 注销工具，可见集限制必须跟着变，状态段也是：
    // 工具加载完成后若不重算，注入文本会一直停在「空 / 旧集合」的缓存值上
    //（用户切 MCP 后立刻看上下文注入就是空段 —— 实测）。
    ctx.effect(() => {
      /**
       * 状态段重算的**定窗节流**。
       *
       * 这里原来是裸的 `void mcp.stateCatalog.refresh()`：`tools/change` 来一条就全量重算
       * 一次。而 `refresh()` 会作废缓存并跑 `rows()`（= `mcpmList`，要枚举每个服务器的工具
       * schema、还要逐个读补丁文件），是整条事件链上最重的一步。一旦上游把 `tools/change`
       * 发得密（自激环、或别的插件反复重注册工具），本插件就被动地按同频重解析一遍 ——
       * 报告人在空闲态量到 ~17.8 次/秒 `tools/change`，对应 `readPluginMeta` 20 秒 434 次、
       * 单核 ~46%。
       *
       * 为什么这样写：**前缘立刻刷**，真实的一笔工具变化不拖延（面板里改完马上看注入就是
       * 新值）；窗口内（2s）后续事件只记一个"欠一笔"，窗口结束时补刷 —— 既有上界
       * （≤0.5 次/秒），又不会把连续事件里的最后一笔丢掉。
       *
       * 为什么不怕漏：状态段本身是 SWR，`text()` 在 `ttlMs`（3s）过期后会自己 revalidate，
       * 所以即使尾刷被卸载打断，下一次读也会重建，不会长期停在旧值。
       */
      const MCP_STATE_REFRESH_WINDOW_MS = 2000
      let timer: ReturnType<typeof setTimeout> | null = null
      let pending = false
      const flush = (): void => {
        pending = false
        void mcp.stateCatalog.refresh().catch(() => { /* 下一轮读按 TTL 重建，不影响已完成的写 */ })
      }
      const schedule = (): void => {
        if (timer !== null) { pending = true; return }
        flush()
        timer = setTimeout(function () {
          timer = null
          if (pending) schedule()
        }, MCP_STATE_REFRESH_WINDOW_MS)
      }
      const stop = (ctx.on as (event: string, cb: () => void) => (() => void) | void)('tools/change', () => {
        mcp.scheduleToolRestrictions()
        schedule()
      })
      return () => {
        // 卸载时把窗口定时器一起收掉：留着它会在 dispose 之后再跑一次全量重算。
        if (timer !== null) { clearTimeout(timer); timer = null }
        pending = false
        if (typeof stop === 'function') stop()
      }
    }, 'dsh-plugin-tool-management: tools/change listener')
  } catch (e) { /* ignore */ }
}
ctx.effect(() => () => {
  mcp.dispose()
}, 'dsh-plugin-tool-management: tool restriction cleanup')
}
