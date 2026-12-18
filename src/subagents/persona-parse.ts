// 人设文件的读侧与渲染：解析 frontmatter、规整名字、把中性骨架拼成某个语言的提示词，
// 以及工具结果/空结果的文案收口。
//
// 从 subagents/service.ts 整段搬来，一行未改。这一层不认识宿主也不写文件：进来一段文本，
// 出去一个 PersonaDoc；创建与更新走的解析口径与扫描时同一份，两处不能各写一套。
import { translateLegacyToolName } from '../legacy-tool-names.js'
import { decodeYamlScalar } from '../skills/frontmatter.js'
import type { PersonaDoc, PresetToolRule } from './persona-types.js'

/**
 * 按逗号/顿号切名单，引号内的逗号不切 —— 与写侧 `listEntry`（persona-write.ts）配对：
 * 名字本身含逗号时整体加引落盘，这里必须原样取回，不能把一条名字裂成两条。
 * 双引号内按 JSON 转义对（`\"`）原样透传给解码器。
 */
function splitNameList(text: string): string[] {
  const out: string[] = []
  let cur = ''
  let quote = ''
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string
    if (quote !== '') {
      cur += ch
      if (ch === '\\' && i + 1 < text.length) { cur += text[++i] as string; continue }
      if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue }
    if (ch === ',' || ch === '，') { out.push(cur); cur = ''; continue }
    cur += ch
  }
  out.push(cur)
  return out
}

/** 逗号/顿号分隔的名字清单（空串 → undefined）；单条按 YAML 标量解码，配对写侧的引号。 */
export function listOf(value: unknown): string[] | undefined {
  const text = String(value ?? '').trim()
  if (!text) return undefined
  const list = splitNameList(text).map((s) => decodeYamlScalar(s).trim()).filter(Boolean)
  return list.length ? list : undefined
}

/**
 * 工具名名单按旧名表翻译并按新名去重。
 *
 * 人设文件存的是工具名，但不走 `tool-table.json` 那条迁移路（三处旧名翻译都不覆盖它）。
 * 不翻译的话，旧的 `toolsDeny` 条目对新名字**静默失配** —— deny 失效是 fail-open，
 * 比 allow 少一条更危险。幂等：全是现行名时原样返回。
 */
function translateToolNameList(names: string[] | undefined): string[] | undefined {
  if (names === undefined) return undefined
  const out: string[] = []
  for (const name of names) {
    const next = translateLegacyToolName(name)
    if (out.indexOf(next) < 0) out.push(next)
  }
  return out
}

/**
 * frontmatter 里真值标志的写法（`continuable: true` / `yes` / `on` / `1`）。
 *
 * 只认这几种、且**只认真值**：写错的代价是不对称的 —— 少认一个词只是静默保持一次性
 * （与今天的行为一致），而反过来（把 `false` 之类误判成真）会让这个角色突然改成异步回执，
 * 模型拿到一个 id 却以为拿到了结果。所以判据取窄。
 */
export function truthyFlag(value: string | undefined): boolean {
  return value !== undefined && /^(true|yes|on|1)$/i.test(String(value).trim())
}

/**
 * 解析 `toolsByPreset:` 块 —— 每个 Agent 预设一行：
 *
 * ```yaml
 * toolsByPreset:
 *   standard: allow: read, write
 *   ptc: deny: workflow
 * ```
 *
 * 缩进即"在块内"，回到顶格即块结束（frontmatter 只有这一处嵌套，所以不需要完整
 * YAML 解析器）。模式 id 只做形状校验，认不认得由运行时按当前预设名单判断。
 */
export function parsePresetToolRules(frontmatter: string): Record<string, PresetToolRule> | undefined {
  const rules: Record<string, PresetToolRule> = {}
  let inBlock = false
  for (const raw of frontmatter.split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '')
    if (!inBlock) {
      if (/^toolsbypreset\s*:\s*$/i.test(line.trim())) inBlock = true
      continue
    }
    if (line.trim() === '') continue
    if (!/^\s/.test(line)) break
    const m = /^\s*([A-Za-z0-9._-]+)\s*:\s*(allow|deny)\s*:\s*(.*)$/i.exec(line)
    if (!m) continue
    const names = translateToolNameList(listOf(m[3]))
    // 空名单 = 不限制 = 不落盘，读到时也直接忽略，免得把"没开"读成"开了但空"。
    if (!names) continue
    rules[m[1] ?? ''] = { mode: (m[2] ?? '').toLowerCase() === 'deny' ? 'deny' : 'allow', names }
  }
  return Object.keys(rules).length ? rules : undefined
}

/** 行式 frontmatter 解析：只认 description / provider / model / reasoningEffort / tools / toolsDeny / toolsByPreset / catalogDepth / output / continuable。 */
/**
 * 思考强度档位 id 的归一：单行、去空白、限长。**不校验它是不是合法档位** —— 清单要问 adapter
 * 才拿得到（可能拿不到），而官方本来就会在 provider I/O 之前拒掉不支持的显式值。
 *
 * 为什么必须去换行：frontmatter 是**逐行**解析的（`parsePersona`），值里带换行会把后面半截
 * 变成一行无主文本。限长是防脏值（正常档位 id 都很短）。
 */
export const REASONING_EFFORT_MAX_LENGTH = 64
/** 归一化推理强度：去换行、trim、按上限截断。 */
export function normalizeReasoningEffort(value: unknown): string {
  return String(value ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, REASONING_EFFORT_MAX_LENGTH)
}

/** 解析人设 `.md`：frontmatter 可选，缺名字时用文件名兜底。 */
export function parsePersona(raw: string, fallbackName: string): PersonaDoc {
  // Windows 编辑器常写 UTF-8 BOM。不剥掉时首行不是 `---`，整段 frontmatter 被当成正文：
  // tools / toolsDeny / toolsByPreset / continuable / output 全部静默丢失，deny 失效。
  const src = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(src)
  const data: Record<string, string> = {}
  const outputLines: string[] = []
  let body = src
  let toolsByPreset: Record<string, PresetToolRule> | undefined
  if (m) {
    // 新写入用 `output:` + YAML 序列；旧文件是重复的 `output: 一行`。两种都读。
    let inOutputSequence = false
    for (const line of (m[1] ?? '').split(/\r?\n/)) {
      if (inOutputSequence) {
        const item = /^\s*-\s?(.*)$/.exec(line)
        if (item) {
          const value = decodeYamlScalar(item[1]).trim()
          if (value !== '') outputLines.push(value)
          continue
        }
        if (line.trim() === '') continue
        inOutputSequence = false
      }
      const kv = /^([A-Za-z_-]+)\s*:\s*(.*)$/.exec(line.trim())
      if (!kv) continue
      const key = (kv[1] ?? '').toLowerCase()
      if (key === 'output') {
        const value = decodeYamlScalar(kv[2] ?? '').trim()
        if (value === '') inOutputSequence = true
        else outputLines.push(value)
        continue
      }
      // 名单字段的引号是**逐条**的（含逗号的名字整体加引）：整值解码会把唯一加引的
      // 条目提前解开、再被 listOf 按逗号切坏 —— 这两个键存原值，解码交给 listOf。
      if (key === 'tools' || key === 'toolsdeny') {
        data[key] = (kv[2] ?? '').trim()
        continue
      }
      data[key] = decodeYamlScalar(kv[2] ?? '').trim()
    }
    toolsByPreset = parsePresetToolRules(m[1] ?? '')
    body = src.slice(m[0].length)
  }
  const tools = translateToolNameList(listOf(data.tools))
  // 兼容两种写法：`toolsdeny: a, b`（线上格式）与 `toolsDeny: a, b`（键名统一小写后同形）。
  const toolsDeny = translateToolNameList(listOf(data.toolsdeny))
  const firstLine = body.split(/\r?\n/).find((l) => l.trim())?.trim() ?? ''
  const catalogDepth = parseCatalogDepth(data)
  return {
    name: fallbackName,
    description: data.description || firstLine,
    provider: data.provider || undefined,
    model: data.model || undefined,
    // frontmatter 键统一小写后是 `reasoningeffort`（写出去的是 camelCase）。
    reasoningEffort: normalizeReasoningEffort(data.reasoningeffort) || undefined,
    tools,
    toolsDeny,
    ...(toolsByPreset === undefined ? {} : { toolsByPreset }),
    ...(catalogDepth === undefined ? {} : { catalogDepth }),
    // 允许追问：只有真值才落这个字段（缺省 = 一次性，与今天的行为一致）。
    ...(truthyFlag(data.continuable) ? { continuable: true } : {}),
    ...(outputLines.length ? { output: outputLines.join('\n') } : {}),
    body: body.trim(),
    path: '',
  }
}

/** 零宽空格：用来拆开 `{{`，视觉上不留痕。 */
export const ZERO_WIDTH = '\u200b'

/**
 * 拆开正文里的 `{{`，让它不再被宿主当作提示词变量引用。
 *
 * 宿主对 section 文本做**严格**变量插值（dsh-system-prompt 的 `interpolate`）：
 * 命中 `{{name}}` 而该变量没注册就抛错，整个子代理启动失败。人设是用户自由文本，
 * 作者写 `{{foo}}` 几乎一定是字面量，却会让委派直接崩掉。这里在两个花括号之间插一个
 * 零宽空格：模型看到的仍是 `{{foo}}`，宿主再也找不到 `{{`。**只拆开，不删除**——
 * 用户写下的每一个可见字符都保留。
 */
export function neutralizePromptVariables(text: string): string {
  // 在"后面还是左花括号"的 `{` 之后插入零宽空格，把 `{{` 拆成 `{<ZWSP>{`。
  // 用前瞻断言而不是 `replace(/\{\{/g, …)`：后者的替换串**尾字符也是 `{`**，
  // 遇到 `{{{` 会与被替换掉的首括号后面的原字符重新拼出 `{{`（实测踩到）。
  // 前瞻写法一次扫描就够，连续多少个左括号都处理干净。
  return text.replace(/\{(?=\{)/g, `{${ZERO_WIDTH}`)
}

/**
 * 这个人设主要用中文写的？启发式，判错的代价只是框的语言不搭。
 *
 * 判定范围是**人设整体**（名字 + 描述 + 正文），不只是正文：正文可能是占位符、
 * 代码片段或纯英文标识（实测有人的正文是 `123`），只看正文会把一个中文人设
 * 判成英文、配上英文框。名字与描述是作者写的，同样能说明语言。
 */
export function isChinesePersona(name: string, description: string, body: string): boolean {
  const sample = `${name}\n${description}\n${body}`
  const cjk = (sample.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g) || []).length
  if (cjk === 0) return false
  const latin = (sample.match(/[A-Za-z]/g) || []).length
  // 汉字信息密度高于字母，1 个汉字按 2 个字母折算，避免"中文正文夹少量英文术语"被判成英文。
  return cjk * 2 >= latin
}

/**
 * 人设 → 子代理系统提示词里那一段的**成品文本**。
 *
 * 为什么需要这层框：宿主给子代理的 persona 只占一个槽位 —— `deployment:persona-prefix`，
 * section order 0，位置紧贴 `harness:identity`（order -1000，那句 "You are an AI agent
 * powered by DeepSeek Harness."）。而宿主自己的 `personaPrefix` 配置是**部署级短前缀**，
 * 它默认由部署方承担框架。我们把整篇人设正文直接填进这个槽，等于交出一段无标题、无归属、
 * 无授权的裸文本：模型读到的是"身份句后面又跟了两句话"，而不是"我被指定为一个角色"。
 * 用户写的 `必须…` 因此只是背景信息，没有上位效力。
 *
 * 两份参考实现都靠**框**解决同一件事：Claude Code 把代理提示词放在系统提示词**首位**，
 * 追加内容一律带 `#`/`##` 标题与指令段（`AgentTool/agentMemory.ts`、`memdir/memdir.ts`）；
 * Codex 在指令文件交界处插入来源标记 `--- project-doc ---`，让模型知道权威边界从哪开始
 * （`core/src/agents_md.rs`）。两者都没有"把用户正文裸拼进系统提示词"这种做法。
 *
 * 框里四样东西各有分工，缺一样就退化成原来的裸文本：
 *   - `# 角色：名` —— 结构信号（markdown 标题是模型最强的分段线索）+ 可引用的名字；
 *   - 归属 + 授权一行 —— "由调用方指定、与默认倾向冲突时以它为准"，给正文上位效力；
 *     （父代理按自己的框架写的具体指令）读成人设的上级，人设只剩风格提示的分量；
 *   - 边界一句 —— 角色决定**怎么做**，不改变**能做什么**。这不是装饰：官方
 *     `subagent:delegation` 运行时上下文已经声明"权限在启动时固定"，两处不呼应的话，
 *     写着"你可以随意写文件"的人设会读起来像与工具限制矛盾；
 *   - `## 角色定义` 标题 + 正文 —— 明确起止，把用户文本围起来。
 *
 * 语言跟随人设整体（名字 + 描述 + 正文）：中文人设配中文框，英文配英文。
 *
 * 框里**不列 `description`**：那个字段的用途是**给调用方
 * 选用**（本机那份写的是"当用户提到审查或使用审查子智能体时使用"），对已经在执行的人设
 * 子代理是错位信息 —— 可能被读成"满足某个条件才按这个角色"的前置条件。要给人设子代理
 * 看的简介属于正文（`description` 仍照常参与语言判定与目录展示）。
 *
 * 正文为空时退化成只给一个名字 —— 空框比没有框更糟。
 */
export function renderPersonaPrompt(persona: PersonaDoc): string {
  // 名字与正文/输出过同一道中和：名字原样进框时，宿主对 section 文本的严格插值会把
  // `{{…}}` 当未注册变量抛错，委派直接硬失败 —— 中和只盖了正文与输出，漏了名字
  // （validPersonaName 不挡花括号，手写 frontmatter 造得出这种名字）。
  const name = neutralizePromptVariables(String(persona.name || '').trim()) || '(unnamed)'
  const raw = String(persona.body ?? '')
  const body = neutralizePromptVariables(raw.trim())
  if (body === '') return name
  const rawDescription = String(persona.description ?? '').trim()
  const output = neutralizePromptVariables(String(persona.output ?? '').trim())
  // 身份定位句：此前只有"你正在以「X」的身份执行本次委派任务"一句，它说的是
  // **角色**，没说**身份**。而子会话是整份 join 父会话预设的（官方 `composeFrom`，无分项
  // 开关），于是 `~/.dsh/AGENTS.md` 那份"写给主代理的操作手册"也进了它的上下文 —— 通篇是
  // "最新用户消息""向用户确认""开分支""等 review"。子代理据此认定自己是主代理。
  // 官方的 `SUBAGENT_DELEGATION_CONTEXT` 只讲**权限范围**（"your permission scope was
  // fixed…"），不讲身份，所以补这句不是重复。
  // 位置放最前：先定"你是谁"，后面那段角色定义才是"你怎么做"。
  const lines = isChinesePersona(name, rawDescription, raw)
    ? [
        `# 角色：${name}`,
        '',
        `你是被委派的子代理，不是主代理：只做调用方交给你的这一件事，产出交回调用方，不要向用户提问。`,
        '',
        `你正在以「${name}」的身份执行本次委派任务。以下角色定义由调用方指定，是你本次运行的固定行为准则：与你的默认倾向冲突时，以它为准；任务说要什么，怎么做以它为准。它决定你如何工作，不改变你的权限范围。`,
        '',
        '## 角色定义',
        '',
        body,
        ...(output === '' ? [] : ['', '## 输出要求（硬性）', '', output]),
      ]
    : [
        `# Persona: ${name}`,
        '',
        `You are a delegated subagent, not the primary agent: do only the one thing the caller gave you, return the output to the caller, and do not ask the user anything.`,
        '',
        `You are running this delegated task as "${name}". The persona below was specified by the caller and is your fixed operating guideline for this run: where it conflicts with your default inclinations, it wins; the task states what to achieve, and this persona governs how. It governs how you work, not what you are permitted to do.`,
        '',
        '## Persona',
        '',
        body,
        ...(output === '' ? [] : ['', '## Output requirements (hard)', '', output]),
      ]
  return lines.join('\n')
}

/** 一个人设没写 `catalogDepth` 时的目录注入深度：1 —— 只在顶层注入目录。 */
export const DEFAULT_PERSONA_CATALOG_DEPTH = 1

/**
 * 允许追问人设的标记，由人设目录与 `subagent_manager_list` 两处共用。
 *
 * 为什么标在目录行上：`continuable` 改变的是**委派的返回值形态**（回执一个 id 而不是产出），
 * 模型必须在这一刻就知道 —— 否则它会按"等下会拿到结果"来安排后续动作，然后拿到一个 id
 * 不知如何处理。标在这里的成本是**按需**的（没有人设开它就不出现），而写进工具描述是每轮
 * 都付一遍。
 *
 * 放在本模块（叶子）而不是 `catalog.ts`：`tools.ts` 也要用它，而 `catalog.ts` 反向依赖
 * `tools.ts` 的 `filterBySceneBinding` —— 放那边会形成 tools ↔ catalog 的循环。
 */
export const CONTINUABLE_MARK = ' (continuable)'

/**
 * 「不限制嵌套」的目录注入深度（界面下拉的第四档，前端同值见 client.js 的
 * `CATALOG_DEPTH_UNLIMITED`）。
 *
 * 取值远大于宿主能嵌套到的深度（0.2.1 的 `dsh-subagent` 默认 `maxDepth: 1`），所以判据
 * `深度 < catalogDepth` 在任何可达的会话里都成立 —— 判据本身不必为它加特例分支。
 */
export const UNLIMITED_PERSONA_CATALOG_DEPTH = 99

/**
 * 这个人设的目录注入深度（非法值一律退回默认，**默认从不放宽**）。
 *
 * 为什么非法值退回默认而不是报错：`catalogDepth` 是 frontmatter 里手写的字段，写错一个
 * 数字不该让整个人设不可用；而"退回默认"是安全方向 —— 默认只注入到顶层，噪声最小。
 */
export function catalogDepthOf(persona: Pick<PersonaDoc, 'catalogDepth'>): number {
  const value = persona?.catalogDepth
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return DEFAULT_PERSONA_CATALOG_DEPTH
  return value
}

/**
 * 深度为 `depth` 的会话里，该不该注入这个人设所在的目录？
 *
 * 判据是 `depth < 目录注入深度`。**这个函数是三处口径的唯一来源** —— 目录要不要列出、
 * 域该不该注入、实况报什么状态，全都问它。各写一份必然分叉。
 *
 * ⚠️ 它回答的**不是**"能不能委派"（那由官方决定，且默认能嵌套到 3 层）。这个区分是
 * "委派可行性"，于是同一个子会话里官方工具能委派、我们的工具被自己的守卫拦下。
 */
export function catalogInjectedAt(persona: Pick<PersonaDoc, 'catalogDepth'>, depth: number): boolean {
  const from = Number.isSafeInteger(depth) && depth >= 0 ? depth : 0
  return from < catalogDepthOf(persona)
}

/** frontmatter 里目录注入深度的几种写法都认（含旧的 `maxDepth`，见下）。 */
export function parseCatalogDepth(data: Record<string, string>): number | undefined {
  // 旧键 `maxDepth` 也读：这个字段早先叫过那个名字，且当时语义是"递归上限"。
  // 读它只是为了不让手写过旧键的文件静默失效；**写回时一律写新键**（见 serializePersona）。
  const raw = data.catalogdepth ?? data['catalog-depth'] ?? data.catalog_depth ?? data.maxdepth ?? data['max-depth'] ?? data.max_depth
  if (raw === undefined || raw.trim() === '') return undefined
  const value = Number(raw.trim())
  if (!Number.isSafeInteger(value) || value < 0) return undefined
  return value
}

/** 子智能体结果回传的截断上限 16 KiB：它是进父会话上下文的正文，不是日志。 */
export const RESULT_MAX = 16 * 1024

/**
 * 从内容块数组里按 `type` 取文本并拼接 —— 官方 `finalText` 的口径
 * （`dsh-subagent/lib/index.js:2658`：`blocks.filter(block => block.type === "text")`；
 * `dsh-tool-subagent` 的 `outputValueText`、`withDiagnosticAndPartialText` 同样如此）。
 *
 * **必须按 `type` 过滤，不能只判有没有 `text` 字段**：`ContentBlock` 里 `TextBlock` 与
 * `ReasoningBlock` 的结构完全相同（都是 `{ type, text: string }`，见 dsh-llm 的
 * `types.d.ts:39/44`），只判字段会把**思考**当成正文拼进去。本机 298 条子代理终局消息里
 * 294 条受影响：211 条思考与正文并存（返回结果的开头变成「我做了 1、2、3」这类自我校验，
 * 正文被顶到后面），83 条压根没有正文。
 *
 * `typeof b.text === 'string'` 这层是防 provider 给出畸形块（官方工具也这么防）。
 */
export function textOfBlocks(blocks: unknown, type: string): string {
  if (!Array.isArray(blocks)) return ''
  return blocks
    .filter((b: any) => b !== null && typeof b === 'object' && b.type === type && typeof b.text === 'string')
    .map((b: any) => b.text)
    .join('')
    .trim()
}

/**
 * 没有正文时给调用方的一句话。
 *
 * 要解决的是**误读**：原来一律回 `(子代理无输出)`，而「子代理没干活」和「干了活但没写出
 * 正文」是两件事，报成同一句会让调用方把它当成一次空跑。所以这一句里必须同时说清两件事：
 *   ① 它**干了活**（产出了思考）—— 否则会被读成空跑；
 *   ② 这次委派**没有拿到可用结果** —— 否则会被当成一份内容读下去。
 *
 * 按收尾原因分档，而不是给一句通用话：实测数据推翻了「它忘了写结论」这个想当然的解释 ——
 * 本机 83 条「没有正文」的终局里**没有一条是 `completed`**（max-tokens 36、error 20、
 * 无收尾记录 22、aborted 5），而有正文那批 215 条里 195 条是 `completed`。官方自己也是
 * 这么分的：`dsh-tool-subagent/lib/index.js:316` 对任何非 `completed` 的收尾**直接抛错**
 * （`stopReasonError` → `withDiagnosticAndPartialText`），只有 `completed` 才当结果返回。
 * 所以这个兜底出现的场合，对策基本都是「拆小任务 / 查诊断 / 换人设」，不是原样再发一次。
 *
 * 分档用的是官方 `stopReasonError` 认的那几个值，出现新值时落回最后那句通用说明。
 *
 * 刻意**不把思考正文塞回来**：那正是这次要修的泄漏，换个标签塞回去等于没修。
 */
export function emptyResultNote(output: unknown, stopReason?: string): string {
  // 连思考都没有 → 子代理确实什么都没产出，这时说「没干活」是对的。
  if (textOfBlocks(output, 'reasoning') === '') return '(the subagent produced no output)'
  const head = 'the subagent returned no text — only reasoning'
  switch (stopReason) {
    case 'max-tokens':
      return `(${head}, but it hit the token limit before writing a conclusion; split the task smaller and delegate again if you need a result.)`
    case 'error':
      return `(${head}, but it errored; diagnostics follow.)`
    case 'aborted':
      return `(${head}, but it was aborted before writing a conclusion.)`
    case 'refusal':
      return `(${head}, but it refused this task.)`
    default:
      return `(${head}, and wrote no conclusion; split the task and delegate again, or carry on yourself.)`
  }
}
