// src/subagents/tools.ts —— 模型工具：subagent_manager_list / subagent_manager_run（人设清单 + 官方 ctx.subagents 委派）。
// 本文件返回的是 **author 侧 tool 定义**（parameters 是 property-spec 形态），装配处必须经
// defineTool() 编译后再 register —— 裸 register 会把未编译的参数声明直接发给模型 API。
// 参数与 output schema 用 as const 保留字面量类型，defineTool 才能推断出参数表。
import type { PersonaDoc, SubagentService, ToolFilterDecision } from './service.js'
import { listLimit, moreNotShown, toolAccessSentence } from '../tools/deps.js'

/** 把一段文本包成工具回执要的内容块数组（各工具域共用这一份形状）。 */
export function text(v: string) {
  return [{ type: 'text' as const, text: v }]
}

/**
 * 可见性过滤（两道闸，按序）：
 *   ① 人设开关（全局）：停用的绝不进上下文 —— 即便它被场景绑定（场景启动时会自动把
 *      绑定的人设启用，见 archive-engine 的 applySubagentSwitches）。
 *   ② 场景绑定校验：启用场景的 subagents 并集；空并集 = 全部可用。
 * 之前只有②：全局默认所有子智能体都进上下文，没有开关可言。
 *
 * `includeUnavailable`**只给 `subagent_manager_list` 的
 * `all=true` 用**，两道闸一起放开：停用的人设此前**在任何地方都查不到** —— 注入目录只列可用的，
 * `subagent_manager_switch` 又默认关着，于是模型既发现不了它、也就无从提示用户去启用。
 * 另外三个 `*_list`（MCP / 技能 / 记忆）早就有 `all=true` 这个出口，人设是缺的那一个。
 * 注意放开的只是**可见性**：`subagent_manager_run` 仍然按完整两道闸判"能不能委派"，
 * 列出来 ≠ 可委派（回执里那句「人设不可用」照旧成立）。
 */
export function filterBySceneBinding(
  docs: PersonaDoc[],
  enabledSceneLists: string[][],
  includeUnavailable = false,
): { allowed: PersonaDoc[]; reason: string | null } {
  const live = includeUnavailable ? docs : docs.filter((d) => d.enabled !== false)
  const bound = new Set(enabledSceneLists.flat())
  if (includeUnavailable || !bound.size) return { allowed: live, reason: null }
  const allowed = live.filter((d) => bound.has(d.name))
  return { allowed, reason: allowed.length ? null : `the enabled scene's subagent bindings: ${[...bound].join(', ')}` }
}

/**
 * 本会话这一格怎么说：四层并值（覆盖 → 场景层 → 基线）优先；层里没话说时按
 * **全局口径**判（场景绑定 ∩ 全局启停）。
 *
 * 与旧版的关键差别：那时的会话覆盖只能"关"（场景绑定先过滤、覆盖再过滤
 * 两者叠加），现在**能救回**场景绑定的排除项 —— 进入场景之后还想开什么就开什么。
 */
function decideInSession(
  persona: PersonaDoc,
  flag: ((name: string) => boolean | undefined) | undefined,
  boundSet: ReadonlySet<string>,
): boolean {
  const f = flag ? flag(persona.name) : undefined
  if (typeof f === 'boolean') return f
  if (persona.enabled === false) return false
  return boundSet.size === 0 || boundSet.has(persona.name)
}

/** 从 exec 取本会话的某一格解析（解析失败 = 跟随全局，绝不把异常抛给模型）。 */
function flagOfExec(
  resolve: ((exec: unknown) => ((name: string) => boolean | undefined) | undefined) | undefined,
  exec: unknown,
): ((name: string) => boolean | undefined) | undefined {
  if (resolve === undefined) return undefined
  try { return resolve(exec) } catch { return undefined }
}

/** 从 exec 取本会话的人设**原始覆盖表**（只用于"本会话显式关了几条"那句统计）。 */
function overridesOfExec(
  resolve: ((exec: unknown) => Record<string, boolean> | undefined) | undefined,
  exec: unknown,
): Record<string, boolean> | undefined {
  if (resolve === undefined) return undefined
  try { return resolve(exec) } catch { return undefined }
}

/**
 * `subagent_manager_list` 的工具定义：列出人设目录。
 *
 * 与注入进上下文的「Current subagents」提醒是同一份目录的两种视图 —— 那条提醒只带当前可委派
 * 的那部分，这条工具负责给出全量（`all=true` 时含停用与场景外的），所以两边都必须能被模型找到。
 *
 * @param subagents 宿主侧注入的人设清单、场景绑定与会话层实现
 * @returns 可直接交给工具注册器的工具对象
 */
export function defineSubagentManagerListTool(subagents: {
  list(): Promise<PersonaDoc[]>
  /**
   * 启用场景绑定的人设名单（每组 = 一个启用场景的档案 `subagents` 段）。
   *
   * `agent`：会话钉住场景时取**那个场景**的绑定，而不是全局正在用的那个。
   */
  sceneLists(agent?: unknown): Promise<string[][]>
  /**
   * 本会话人设那一格的四层并值。`undefined`（函数本身）= 没有会话层。
   * 为什么按 `exec` 取而不是全局：会话层是**每个会话一套**，而这条工具是同一个注册实例。
   */
  flagFor?: (exec: unknown) => ((name: string) => boolean | undefined) | undefined
  /** 本会话的**原始覆盖表**：只用于"本会话显式关了几条"那句统计。 */
  overridesFor?: (exec: unknown) => Record<string, boolean> | undefined
  /**
   * 预设注入边界提示（可选）。人设目录段在 persona complete 的预设下被压制，此时模型
   * 只看得到工具、看不到任何人设 —— 挂上这条提示，它才不会把「被压制」读成「插件没有
   * 这项能力」。缺省（未注入）时行为与从前一致。
   */
  noticeFor?: (exec: unknown) => Promise<string>
  /**
   * 这个 agent 手里有没有某条工具（兼容页开关 + 本对话的工具表）。
   *
   * 用来点明「这个人设勾的工具里，有几条被这个对话关着」—— 子代理的实际工具集是
   * 人设的限制 ∩ 本对话看得见的，不说清的话，用户看到人设勾着它却用不了。
   */
  toolVisibleFor?: (name: string, agent: unknown) => boolean
}) {
  return {
    name: 'subagent_manager_list',
    // `depth-filtered` 删掉：注入深度是**注入侧**的实现细节
    // 模型看到的是"目录里有哪些人设"，`catalogDepth` 那个词对它没有任何可操作性。
    description: 'List personas (pre-configured subagent profiles) with descriptions and the file holding each body (read it with your file tools). The "Current subagents" reminder carries a view of the same catalog; call this for the always-current full list, or all=true to include disabled personas and ones outside the active scene.',
    parameters: {
      all: { type: 'boolean', description: 'Include disabled personas and ones outside the active scene (default false). Listed ≠ delegable: `run` still refuses those.' },
      limit: { type: 'number', description: 'Max entries (default 50, max 100).' },
    } as const,
    output: {
      schema: { type: 'string' } as const,
      render: (_a: unknown, v: unknown) => text(String(v)),
    },
    async execute(args: unknown, exec: unknown) {
      const includeUnavailable = Boolean((args as { all?: unknown } | null)?.all === true)
      const docs = await subagents.list()
      const sceneLists = await subagents.sceneLists(exec)
      const bound = filterBySceneBinding(docs, sceneLists, includeUnavailable)
      // 会话层：四层并值优先（本会话显式开的**能救回**场景绑定之外的人设）
      // 层里没话说时按全局口径（场景绑定 ∩ 全局启停）判。`all=true` 放开可见性，
      // 但仍逐条标出"现在不可委派"。
      const flag = flagOfExec(subagents.flagFor, exec)
      const overrides = overridesOfExec(subagents.overridesFor, exec)
      const boundSet = new Set<string>(sceneLists.flat())
      const allowed = includeUnavailable
        ? docs
        : docs.filter((p) => decideInSession(p, flag, boundSet))
      const reason = allowed.length === 0 ? bound.reason : null
      // 这里**不再按深度过滤**：`catalogDepth` 只决定常驻目录
      // 注入到哪些会话，与"能不能委派"无关 —— 委派由官方决定（`dsh-tool-subagent` 默认能嵌套
      // 到 3 层）。此前按深度过滤等于把可用人设藏起来：目录不注入时模型只能靠这个工具查，
      // 而工具又不列全，结果是"明明能委派却查不到人设"。
      // `all=true` 时**标出哪些不可用**：只列名字的话，模型照样分不清哪个能直接委派
      // （与技能列表标 `shadowed-by:` 同一条理由 —— 列出来不等于能用）。
      // 每行带**正文文件路径**。这个域刻意没有 `subagent_manager_read`（正文是文件，不是
      // 另一份存储），但模型手里有通用文件工具 —— 不给路径，用户说「读一下这个人设的完整
      // 定义」时它只能回「做不到」。清单本来只有 description，正文在 `PersonaDoc.path`
      // （`service.ts` 扫目录时一起记下的绝对路径），这里原样带出去，零额外读取。
      //
      // 放在行尾而不是表头给一个目录模板：模型拼 `<dir>/<name>.md` 要多一步推理，路径里
      // 有空格或非 ASCII 目录名时还可能拼错；每条一个完整路径是零歧义，代价只在调用时付
      // （不是每轮的 schema 成本）。
      // 返回体也要有上限：返回值进上下文，工具表只管 schema —— 这一笔它管不着。
      const limit = listLimit((args as { limit?: unknown } | null)?.limit)
      const visible = allowed.slice(0, limit)
      // 人设勾的工具里有多少条在这个对话里被关着：子代理的实际工具集是
      // 「人设的限制 ∩ 本对话看得见的」，不说的话用户看到人设勾着它却用不了。
      const visibleTool = (name: string): boolean => {
        if (typeof subagents.toolVisibleFor !== 'function') return true
        try { return subagents.toolVisibleFor(name, (exec as { agent?: unknown } | null)?.agent) } catch { return true }
      }
      const offTools = (p: { tools?: string[] }): number =>
        (Array.isArray(p.tools) ? p.tools : []).filter((t) => !visibleTool(String(t))).length
      const lines = visible.map((p) => '- ' + p.name + ' — ' + (p.description || '(no description)') +
        (includeUnavailable ? (!decideInSession(p, flag, boundSet) ? ' (disabled — turn it on first)' : '') : '') +
        (offTools(p) > 0 ? ' (' + offTools(p) + ' of its tools are off in this conversation)' : '') +
        (p.path ? ' · ' + p.path : ''))
      // 默认口径下有多少个没列出来（停用的 + 不在启用场景里的）：不报的话，模型看到一份短名单
      // 会当成"本机只有这些人设"。数量照报，与另外三个 list 的表头同一口径。
      const hiddenCount = includeUnavailable ? 0 : docs.length - allowed.length
      let notice = ''
      try {
        notice = typeof subagents.noticeFor === 'function' ? await subagents.noticeFor(exec) : ''
      } catch { notice = '' }
      // 会话层（`subagent_manager_list` 按会话过滤）：本会话关掉的人设
      // 与全局停用**同形**（默认不列、all=true 标 disabled），但换个对话就回来了 ——
      // 不说清的话，模型会把这份短名单当成「本机只有这些人设」。
      const offHere = overrides === undefined
        ? 0
        : Object.keys(overrides).filter((name) => {
          const doc = docs.find((d) => d.name === name)
          return overrides[name] === false && doc !== undefined && doc.enabled !== false
        }).length
      const header = 'persona subagents (' + allowed.length + ')' +
        (hiddenCount > 0 ? ' (' + hiddenCount + ' more are disabled or outside the current scene; pass all=true to see them)' : '') +
        (offHere > 0 ? ' (' + offHere + ' switched off here only)' : '') + ':\n'
      return header + (lines.join('\n') || '(none)') + moreNotShown(allowed.length, visible.length)
        + (reason ? '\nnote: ' + reason : '') + notice
    },
  }
}

/** `subagent_manager_run` 的依赖：服务本体 + 场景绑定 + 按当前预设决定工具限制。 */
export interface RunToolDeps extends SubagentService {
  /** 启用场景绑定的人设名单（`agent` 用于会话进入的场景）。 */
  sceneLists(agent?: unknown): Promise<string[][]>
  /** 本会话人设那一格的四层并值：与 list 工具同一份判据。 */
  flagFor?: (exec: unknown) => ((name: string) => boolean | undefined) | undefined
  /**
   * 按当前会话的 Agent 预设决定这次委派的工具限制（宿主侧实现：读预设名单 +
   * 枚举该预设的工具名，见 index.ts 的 subagentToolFilterFor）。
   */
  toolFilterFor?(persona: PersonaDoc, agentCtx: unknown): Promise<ToolFilterDecision>
  /** 这个 agent 手里有没有某条工具（兼容页开关 + 人设工具限制）。 */
  toolVisibleFor?(name: string, agent: unknown): boolean
}

/** 回执末尾统一附上的追问指引：固定格式，模型下次直接照抄参数即可。 */
function followUpHint(agentId: string): string {
  if (!agentId) return ''
  return '\n\nagent_id: ' + agentId + '\nTo continue this same subagent with its context intact, call subagent_manager_run with agent_id="' + agentId + '" and your follow-up in task.'
}

/**
 * `subagent_manager_run` 的工具定义：把一个人设当子智能体跑一次，或继续一个已存在的子会话。
 * 每次调用都同步返回这一轮的最终输出；持久子会话保留在官方子智能体目录里，随时可继续。
 */
export function defineSubagentManagerRunTool(subagents: RunToolDeps) {
  return {
    name: 'subagent_manager_run',
    description: 'Run a named persona as a subagent: it gets the persona as its system prompt, works on `task`, and returns only its final output. Every run keeps a resumable subagent conversation; pass its `agent_id` to continue that same conversation with a follow-up. New runs by default cannot see this conversation, so `task` must be self-contained; `inherit: true` also hands it this conversation\'s **finished** turns (never the current one). Use it when the work matches a persona in the "Current subagents" reminder and the detail should not sit in your own context. Not for reading a file (Read), finding a definition (Grep/Glob), or touching two or three files. Asks the user to confirm before it runs.',
    parameters: {
      agent: { type: 'string', description: 'Persona name for a new run — see the "Current subagents" reminder. Omit when passing agent_id.' },
      task: { type: 'string', required: true, description: 'The task for a new run, or the follow-up instruction when agent_id is given.' },
      agent_id: { type: 'string', description: 'Continue an existing subagent conversation returned by an earlier run (keeps its context and persona). Omit for a new run.' },
      inherit: { type: 'boolean', description: 'New runs only: inherit this conversation\'s finished turns (current turn excluded). Default false.' },
    } as const,
    output: {
      schema: { type: 'string' } as const,
      render: (_a: unknown, v: unknown) => text(String(v)),
    },
    /**
     * 并行准入：只有明确的「新开子会话」（无 agent_id 且 inherit 不为 true）允许并发；
     * 同一子会话的追问、继承父会话上下文的 fork 都各自排队，避免上下文交叉。
     */
    isConcurrencySafe: (args: { agent_id?: string; inherit?: boolean }) => !args?.agent_id && args?.inherit !== true,
    async execute(args: { agent?: string; task: string; agent_id?: string; inherit?: boolean }, exec: any) {
      const name = String((args && args.agent) || '').trim()
      const agentId = String((args && args.agent_id) || '').trim()
      const task = String((args && args.task) || '').trim()
      const inherit = args && args.inherit === true
      if (!task) throw new Error('task must not be empty')
      if (!exec || !exec.agent) throw new Error('no caller agent (exec.agent is unavailable): cannot create a subagent run')

      // 继续已有子会话：人设与工具限制已在子会话日志中持久化，不再按当前人设开关/场景绑定拦截。
      if (agentId) {
        if (typeof subagents.continueSerial !== 'function') {
          throw new Error('continuing subagent conversations is unavailable on this host')
        }
        const r = await subagents.continueSerial(exec.agent, agentId, task, exec.signal)
        return r.text + followUpHint(r.runId)
      }
      if (!name) throw new Error('agent (persona name) is required for a new run, or pass agent_id to continue an existing subagent')

      const docs = await subagents.list()
      const sceneLists = await subagents.sceneLists(exec)
      const bound = filterBySceneBinding(docs, sceneLists)
      const flag = flagOfExec(subagents.flagFor, exec)
      const boundSet = new Set<string>(sceneLists.flat())
      const allowed = docs.filter((p) => decideInSession(p, flag, boundSet))
      const reason = allowed.length === 0 ? bound.reason : null
      const persona = allowed.find((p) => p.name === name)
      if (!persona) {
        const offHere = docs.some((p) => p.name === name)
        if (offHere) {
          const vis = subagents.toolVisibleFor
          const fix = typeof vis === 'function'
            ? toolAccessSentence({ toolVisibleFor: vis }, 'subagent_manager_switch', exec && exec.agent, 'the user can enable it')
            : 'the user can enable it'
          throw new Error('persona unavailable: ' + name + ' (turned off — here, by its global switch, or outside the active scene; ' + fix + ')')
        }
        const available = allowed.map((p) => p.name).join(', ') || '(none)'
        throw new Error('persona unavailable: ' + name + (reason ? ' (' + reason + ')' : ' (available: ' + available + ')'))
      }

      const decision = typeof subagents.toolFilterFor === 'function'
        ? await subagents.toolFilterFor(persona, exec.agent && exec.agent.ctx)
        : undefined
      const r = await subagents.runSerial(exec.agent, persona, task, exec.signal, decision === undefined ? undefined : decision.filter, inherit)
      const prefix = r.stopReason && r.stopReason !== 'completed' ? `[stopReason: ${r.stopReason}]\n` : ''
      const note = decision && decision.note ? `⚠ ${decision.note}\n\n` : ''
      let offToolsNote = ''
      if (typeof subagents.toolVisibleFor === 'function' && Array.isArray(persona.tools) && persona.tools.length > 0) {
        const off = persona.tools.filter((t) => {
          try { return !subagents.toolVisibleFor!(String(t), exec.agent) } catch { return false }
        })
        if (off.length > 0) {
          offToolsNote = 'note: ' + off.length + ' of this persona\'s tools are switched off in this conversation, so the subagent cannot call them (' + off.join(', ') + ').\n'
        }
      }
      return offToolsNote + note + prefix + r.text + followUpHint(r.runId)
    },
  }
}
