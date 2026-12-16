// 注入域的身份契约：七个域、每域对应消息 kind 与工具名前缀、子代理深度探针、设置默认值。
//
// 这一层回答的是「哪个域是哪个域」——界面按它排勾选、门禁按它把工具名归域、拦截按它认消息来源，
// 四处读同一份，所以它必须是谁都能引、但自己不依赖任何其它层的那一份。
import type { PresetInjectionFacts } from './compat/preset-reach.js'

/** 可注入的域（界面上的七颗勾选 —— 记忆域拆成全局 / 工作区两颗；顺序即界面与消息顺序）。 */
export type InjectDomainKey = 'scene' | 'memoryGlobal' | 'memoryWorkspace' | 'mcp' | 'skills' | 'subagents' | 'prompt'

/**
 * 权威域顺序（界面勾选、注入消息先后都按它）。
 * 场景排第一、记忆紧跟：场景是"当前模式"的**框架**（有哪些场景、各自是什么约定），
 * 记忆是各场景下的**内容** —— 先给框架再给内容。
 *
 * 记忆只分两块：`memoryGlobal` = 用户全局 / 场景记忆 + 自主全局笔记，`memoryWorkspace` =
 * 自主工作区笔记。两块各自去重、各自可关；用户记忆与全局笔记说的都是"在任何对话里都成立
 * 的东西"，合成一条消息后模型不必在两段相近的授权语之间切换。
 */
export const INJECT_DOMAIN_KEYS = ['scene', 'memoryGlobal', 'memoryWorkspace', 'mcp', 'skills', 'subagents', 'prompt'] as const

/**
 * 域 → 消息来源 kind（轨迹行标签，也是去重时的身份）。
 *
 * 命名对齐官方 `*-catalog` 风格与本插件的工具族（`*_manager_*`）；改名等于换身份，
 * 旧消息会被当成"不在上下文里"而重发一次，所以这几个字符串是稳定契约。
 */
export const INJECT_KIND_OF: Record<InjectDomainKey, string> = {
  scene: 'scene-manager-catalog',
  memoryGlobal: 'memory-global-catalog',
  memoryWorkspace: 'memory-workspace-catalog',
  mcp: 'mcp-manager-catalog',
  skills: 'skill-manager-catalog',
  subagents: 'subagent-manager-catalog',
  prompt: 'prompt-manager-catalog',
}

/**
 * 合并前的记忆 kind → 合并后的域。
 *
 * 会话表面里已有这些消息时，它们仍然是模型眼前的内容：认不出来会让新块的第一条不带
 * `Supersedes`，模型手里就同时有两份口径。`memory-manager-catalog` 与 `auto-global-catalog`
 * 的正文都只是合并后正文的一部分，所以下一次比对必然判"变了"，由新块整份取代。
 */
export const LEGACY_INJECT_KIND_OF: Readonly<Record<string, InjectDomainKey>> = {
  'memory-manager-catalog': 'memoryGlobal',
  'auto-global-catalog': 'memoryGlobal',
  'auto-workspace-catalog': 'memoryWorkspace',
}

/**
 * 域 → 该域在模型工具表里的**工具名前缀**（采纳遥测的唯一映射）。
 *
 * 为什么要这张表：注入只解决"内容到没到"，不解决"模型用没用"。「注入实况」此前
 * 只能答前半句 —— 勾了开关、正文也在上下文里，但模型从头到尾没伸手，界面上和
 * 「用了」长得一模一样。有了映射，就能把「投递 N 次 / 调用 M 次」并排摆出来，
 * 措辞与形式的调整才有依据（否则改文案就是猜）。
 *
 * 前缀而不是精确名：记忆族现在共用 `memory_manager_` 前缀，一条前缀就覆盖手写记忆与
 * 自主笔记两族。改工具名等于换身份，这些字符串是稳定契约。
 *
 * 为什么值是**数组**：工具族与注入域不是一一对应的概念 —— 域是"给模型看的信息分组"
 * （界面上的勾选），族是"操作哪类对象"；一个域可以有多条前缀。顺序不影响判定。
 */
export const DOMAIN_TOOL_PREFIX: Record<InjectDomainKey, readonly string[]> = {
  scene: ['scene_manager_'],
  // 记忆工具的层由参数 / 卡片决定，从工具名反推不出来，所以统一归在合并后的全局块；
  // `memoryWorkspace` 没有专属工具，空数组是显式声明，不是漏配。
  memoryGlobal: ['memory_manager_'],
  memoryWorkspace: [],
  mcp: ['mcp_manager_'],
  skills: ['skill_manager_'],
  subagents: ['subagent_manager_'],
  prompt: ['prompt_manager_'],
}

/** 工具名 → 域（`undefined` = 不是本插件的域工具）。纯函数，便于单独推理。 */
export function domainOfTool(toolName: string): InjectDomainKey | undefined {
  const name = String(toolName ?? '')
  for (const key of INJECT_DOMAIN_KEYS) {
    for (const prefix of DOMAIN_TOOL_PREFIX[key]) {
      if (name.startsWith(prefix)) return key
    }
  }
  return undefined
}

/**
 * 这个 agent 在委派链上的**深度**（0 = 顶层会话，1 = 子会话，2 = 孙会话…）。
 *
 * 为什么需要它：`agent/pre-step` 挂在宿主平面，天然覆盖所有 agent（含子智能体）——
 * 这是当初选这条通道的代价。而人设目录该不该注入，取决于会话**有多深**（人设的
 * `catalogDepth` 决定"目录注入到几层"，默认 1 = 只在顶层），那是个关于深度的判断，
 * 不是一个布尔的身份标签。
 *
 * 口径照抄官方 `delegationDepthOf()`（`dsh-subagent/lib/index.js:144`）：持久化头
 * `session.header.delegationDepth` 与运行期选项 `agent.options.subagentDepth` 取较大者
 * —— 单看头会让"恢复的子会话"重新变成顶层（官方注释明说这是它要防的事）。
 * `header.origin === 'subagent'` 是"是子会话"的硬信号，深度至少算 1（头里没记深度时
 * 不能退回 0）。任一探针取不到或不是有限数都当它缺席：宁可把深度算浅一次（多注入一域），
 * 也不要把正常会话误判成子会话而静默少一域。
 */
export function subagentDepthOf(agent: unknown): number {
  try {
    const a = agent as {
      session?: { header?: { origin?: unknown; delegationDepth?: unknown } }
      options?: { subagentDepth?: unknown }
    } | null | undefined
    const header = a?.session?.header
    const finite = (value: unknown): number =>
      typeof value === 'number' && Number.isFinite(value) ? value : 0
    const persisted = header !== undefined && header !== null ? finite(header.delegationDepth) : 0
    const runtime = finite(a?.options?.subagentDepth)
    const floor = header !== undefined && header !== null && header.origin === 'subagent' ? 1 : 0
    return Math.max(floor, persisted, runtime)
  } catch {
    return 0
  }
}

/**
 * 这个 agent 是不是**子会话**（子代理派生的会话）。深度判定的布尔投影。
 *
 * ⚠️ 生产代码现在只用 `subagentDepthOf` —— 判据是"目录该不该注入到这么深的会话"，
 * 需要的是**深度数字**，不是一个布尔身份（方案 A：委派可行性由官方决定，
 * 与"是不是子会话"无关）。这个投影留给真正需要布尔判断的场合，以及测试。
 */
export function isSubagentSession(agent: unknown): boolean {
  return subagentDepthOf(agent) >= 1
}

/**
 * 宿主 `MessageSource.form`（语义轴）：catalog = 本会话可用的条目、随变随重发；
 * snapshot = 当前状态、同源后发取代先发；instructions = 模型应当遵循的指令。
 * 只有 snapshot 形态要求带 `sections`。
 */
export type InjectForm = 'catalog' | 'snapshot' | 'instructions'

/**
 * 「官方已经送得到就别再送」的域 → 对应预设事实的键。
 *
 * 这两个域的内容官方也有：提示词（AGENTS.md 正文；场景期间换成场景提示词）由
 * `dsh-agent-instructions` 连着文件一起送，技能目录由 `dsh-tool-skill` 送。预设挂得到官方
 * 那条行时本插件不重复注入（否则同一段正文进上下文两次）；挂不到（极简两行都没挂）时才
 * 由本插件兜底 —— 于是"极简也能选择是否注入"成立，而普通预设下不会出现两份。
 */
export const CARRIER_FACT_OF: Partial<Record<InjectDomainKey, keyof PresetInjectionFacts>> = {
  prompt: 'carriesAgentsMd',
  skills: 'carriesSkillCatalog',
}

/** 一个来源文件（instructions 形态的 UI 文件清单条目；digest 只作悬停的身份提示）。 */
export interface InjectSourceFile {
  /** 非空路径（UI 的 `changes` 读取是全有全无：路径不合法的条目会让整份清单退回原文渲染）。 */
  path: string
  digest?: string
}

/** 增量快照里的一条：`key` 是稳定身份，`text` 是这一条当前的注入文本。 */
export interface IncrementalEntry {
  key: string
  text: string
  /**
   * 分组标题，必须与全量块里的 `##` 标题一致（`Always-on memories` / `Scene Memories: <名>`）。
   * `undefined` = 没有分组，差集里归到 `groupTitle`（缺省 `Learned notes`）。
   */
  group?: string
}

/**
 * 一个域的可增量快照。
 *
 * `text` 仍是**当前全量正文**：它进 `source.body` 供宿主逐字节比对，也是增量不划算时的
 * 回退内容。`entries` 只用于和上一次发送的条目做差集；`mode` 是渲染环境的稳定签名
 * （场景 / 预算档 / 工作区 / 层开关），变了就回全量 —— 模型对条目的理解依赖这层环境，
 * 只补差集会让它拿着旧分组读新条目。
 */
export interface IncrementalSnapshot {
  text: string
  entries: ReadonlyArray<IncrementalEntry>
  /** 有条目被预算截掉：差集无法表达"未列出清单"的变化，这一步回全量。 */
  truncated: boolean
  mode: string
  /**
   * 无分组条目的分组标题。差集沿用它，必须与全量块里的标题一致。
   * 缺省 `Learned notes`；工作区那块传自己的板块名 `Workspace notes`。
   */
  groupTitle?: string
}

/** 一个域的注入声明。 */
export interface InjectDomain {
  key: InjectDomainKey
  /** 段名（进 `source.sections`；snapshot 形态才带上）。 */
  name: string
  /** 短名（模型侧引导语与「已清空」通知里的名字；与界面勾选标签同源）。 */
  label: string
  /** 来源 form。 */
  form: InjectForm
  /**
   * 同步返回域文本；`''` = 该域本次没有内容。
   *
   * 可以看 agent：人设目录要按**调用方深度**过滤 —— 深度 1 的会话
   * 只能看到"预算还够"的人设，否则就是它刚被修掉的那个陷阱（目录写着可委派、真调用必失败）。
   * 仍然必须同步：注入通道每个 step 同步取文本，域自带 SWR 缓存，这里不能读盘。
   */
  text: (agent?: unknown) => string
  /**
   * 可选：同一份内容的逐条快照，供通道在内容变化时只发 `+ / ~ / -` 差集。
   *
   * 给了它就由它提供正文（`text` 仍保留给「注入实况」解释与旧调用方）；返回值里的
   * `text` 必须与 `text()` 逐字节一致，否则 `source.body` 的去重指纹会和模型看到的内容
   * 分家。同步、纯函数，与 `text()` 同一条不能读盘的约束。
   */
  incremental?: (agent?: unknown) => IncrementalSnapshot
  /**
   * 官方载体正在送整份时的**兜底差异行**。`''` = 没有差异。
   *
   * 正常路径：注入器先用这个判据决定**整份接管** —— 有差异就拦下
   * 官方那条、由 `text()` 送会话版整份，首份带取代声明。只在接管判据未接上的旧装配 /
   * 测试里才会真的把这一行发出去。两条路都不提"全局 / 机器"：模型只需要知道这个对话里
   * 哪几条算数。
   */
  delta?: (agent?: unknown) => string
  /**
   * 本域正文的**来源文件**（同步；当前只有 instructions 形态用）。
   *
   * 为什么要有它：instructions 形态的界面契约是「文件清单 + 正文」—— 官方
   * `dsh-agent-instructions` 每条消息都带 `changes: [{path, action, digest?}]`，
   * 界面据此显示哪份文件被载入/更新；我们不带，界面就退回"一坨原文"，看不出这段内容
   * 来自哪个文件、是刚载入还是被替换过。
   *
   * 与 `text` 不同，**只在真要发消息时**调用（不是每个 step），所以允许一点算力
   * （提示词域要读一次盘 + sha1）。抛异常 = 本次不带清单，消息照发（清单是锦上添花）。
   */
  files?: (agent?: unknown) => readonly InjectSourceFile[]
  /**
   * 该域对这个 agent 是否成立（`false` = 本次不注入）。缺省 = 对任何 agent 都成立。
   *
   * 放在域声明上而不是写死在本模块里：这是**域自己的语义**（"人设目录对子会话无意义"），
   * 与通道机制无关；本模块只负责在注入前问一句。判定必须是同步纯函数 —— 注入通道每个
   * step 同步取文本，这里不能读盘。
   */
  applicableTo?: (agent: unknown) => boolean
  /**
   * 本域**这一轮还拿不到数据**（`true` = 别问它，也别说它"空了"）。
   *
   * 与 `text()` 返回 `''` 的区别是**这一位只影响通知**：返回空串下游会理解成"这一域真的
   * 没有内容"，进而给模型发一条「已清空」；而"清单还在读 / 刚被写操作打回重算"这种
   * 情形下那句话是假的（上一轮那份仍然有效）。有它之后，冷缓存只让这一域这一轮沉默。
   *
   * 同步纯函数（每条 step 都会问一次），缺省 = 从不 pending。
   */
  pending?: (agent?: unknown) => boolean
}

/**
 * 条数型目录（技能 / MCP / 子智能体）的渲染上限（`inject-settings.json` 的 `catalogCaps`，界面在兼容页）。
 *
 * 每项缺省 = 各目录模块里的出厂常量（技能 100 条、MCP / 子智能体 50 条、描述 500 字符）。
 * 只有这三个域开口子：
 * 场景与记忆走**字节预算**（记忆的旋钮在插件 config 的 `rulesMaxBytes`），提示词整份注入
 * 没有自有上限 —— 官方载体那行的 `maxBytes`（预设配置）才是它的截断点。**上限不改变截断
 * 语义**：超过上限的条目仍以 `(N more not listed…)` 折叠，查询工具可见时照样点名它。
 */
export interface CatalogCaps {
  /** 技能目录最多列几条。 */
  skills?: number
  /** 技能目录单条描述的最大字符数（与官方 `catalogDescriptionMaxLength` 同一语义）。 */
  skillsDescription?: number
  /** MCP 状态段最多列几台服务器（可用与静音两档各按这个数截）。 */
  mcp?: number
  /** 子智能体目录最多列几个人设。 */
  subagents?: number
  /** 子智能体目录单条描述的最大字符数。 */
  subagentsDescription?: number
}

/** 注入设置（插件侧车 `inject-settings.json`；界面在兼容页）。 */
export interface InjectSettings {
  /**
   * 默认域开关：只在预设没有单独配置时生效（压制型预设除外，它默认全关）。
   *
   * 旧版的全局域开关，保留给未在 `presetDomains` 里出现的非压制型预设沿用。
   */
  domains: Record<InjectDomainKey, boolean>
  /**
   * 预设 id → 该预设显式开启的域清单。
   *
   * 键存在就表示该预设已单独配置（空数组 = 全关）；缺失的键走默认：压制型预设
   * （persona `complete: true` 或 `includeRuntimeContext: false`）默认全关，其他预设沿用
   * `domains`。压制型预设一旦出现在这里，就视为用户明确允许它注入。
   */
  presetDomains: Record<string, InjectDomainKey[]>
  /** 条数型目录的渲染上限；缺省项落回各目录模块的出厂常量。 */
  catalogCaps: CatalogCaps
}

/** 出厂注入设置：默认域全开，未单独配置任何预设，目录上限全走出厂值。 */
export const DEFAULT_INJECT_SETTINGS: InjectSettings = {
  domains: { scene: true, memoryGlobal: true, memoryWorkspace: true, mcp: true, skills: true, subagents: true, prompt: true },
  presetDomains: {},
  catalogCaps: {},
}

/** 某个预设是否在设置里有显式的域清单。 */
export function hasPresetDomainSelection(
  settings: { readonly presetDomains?: Readonly<Record<string, readonly string[]>> },
  presetId: string | undefined,
): boolean {
  return typeof presetId === 'string' && presetId !== ''
    && settings.presetDomains !== undefined
    && Object.prototype.hasOwnProperty.call(settings.presetDomains, presetId)
}

/** 把显式域清单转成完整七域表；缺失的域为关闭。 */
export function domainMapOfList(list: readonly string[]): Record<InjectDomainKey, boolean> {
  const enabled = new Set(list)
  const out = {} as Record<InjectDomainKey, boolean>
  for (const key of INJECT_DOMAIN_KEYS) out[key] = enabled.has(key)
  return out
}

/** 注入设置的域开关视角（兼容只带部分字段的调用方）。 */
export interface InjectDomainSettings {
  readonly domains?: Readonly<Record<string, boolean>>
  readonly presetDomains?: Readonly<Record<string, readonly string[]>>
}

/**
 * 某个预设实际生效的域开关。
 *
 * 显式配置优先；压制型预设没有显式配置时全关（跟随预设）；其余沿用默认 `domains`。
 */
export function effectiveInjectDomains(
  settings: InjectDomainSettings,
  presetId: string | undefined,
  suppressing: boolean,
): Record<InjectDomainKey, boolean> {
  if (hasPresetDomainSelection(settings, presetId)) {
    return domainMapOfList(settings.presetDomains?.[String(presetId)] ?? [])
  }
  if (suppressing) {
    const off = {} as Record<InjectDomainKey, boolean>
    for (const key of INJECT_DOMAIN_KEYS) off[key] = false
    return off
  }
  return (settings.domains ?? {}) as Record<InjectDomainKey, boolean>
}

/** 官方载体拦截用的域口径：显式配置优先，未配置沿用旧全局开关（不因压制型默认全关改变拦截策略）。 */
export function configuredOrGlobalDomains(
  settings: InjectDomainSettings,
  presetId: string | undefined,
): Record<InjectDomainKey, boolean> {
  if (hasPresetDomainSelection(settings, presetId)) {
    return domainMapOfList(settings.presetDomains?.[String(presetId)] ?? [])
  }
  return (settings.domains ?? {}) as Record<InjectDomainKey, boolean>
}