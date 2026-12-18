// 提示词段解析：场景绑定预设 / 会话覆盖 / 冻结快照 / `~/.dsh/AGENTS.md` / 项目指令链。
//
// 同步取数（注入通道要求逐字节稳定），预设与基线文件按 `mtimeMs + size` 做 stat 指纹缓存；
// 读失败抛异常，界面投影（`scenePrompt`）自己接住。

import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { discoverProjectInstructions, renderProjectInstructions } from '../prompts/project-instructions.js'
import { resolveDshHome } from '../skills/core.js'
import { GLOBAL_SCENE, HUB_DIR, PRESETS_DIR, SHARED_GROUP } from './constants.js'
import { isAbsentError, readIndexSync } from './index-io.js'
import type { PromptScopeOverride, ScenePromptProjection } from './memories-types.js'
import { resolveActiveScenes, sceneOrderOf } from './projection.js'
import { chooseUserPromptLayer } from './prompt-layer.js'

/** 提示词解析依赖：状态根、宿主实际读取的 AGENTS.md 路径与索引可信断言。 */
export interface PromptResolverDeps {
  stateDir: string
  globalAgentsMdPath?: () => string | null
  assertIndexReadable: () => void
}

/** 提示词段解析器：模型侧文本、界面来源清单与场景预设投影共用同一处结论。 */
export function createPromptResolver(deps: PromptResolverDeps) {
  const { stateDir, assertIndexReadable } = deps

  // ── 场景提示词（绑定预设正文；读盘、只读；写文件由 scene-prompt-sync.ts 负责）──
  //
  // 语义：
  //   - 场景可绑定**一个**提示词预设（`scenes[].prompt` → `prompts/<id>/AGENTS.md`）；
  //   - 除保留场景 `global` 外**同时只能启用一个场景**，所以同一时刻至多一份提示词在场；
  //   - 没有启用其它场景时才轮到 `global` 自己的绑定（它恒常生效，覆盖"永远在场的提示词"）；
  //   - 预设文件不存在 / 未绑定 → 返回 `''`（renderPrompt 会删掉空段，不产生空标题）；
  //     **文件在但读不动** → 抛异常（见 scene-memory-cache.ts 的「注入侧取数」一节）。
  //
  // 为什么不用 fs.watch 也不用每请求读盘：段契约要求**同步返回**且逐字节稳定，
  // 因此按 `mtimeMs + size` 做一次 stat 缓存 —— 命中时零读盘，外部编辑器改了预设
  // 也会在下一个请求自动刷新（与记忆段的"两相扫描"同一哲学）。
  const promptFileCache = new Map<string, { key: string; text: string }>()

  /**
   * 读一个预设正文（同步、带 stat 指纹缓存）；**不存在**返回 `''`，读失败**抛异常**。
   *
   * 抛的理由见 scene-memory-cache.ts 的「注入侧取数：读失败必须出声」一节：调用方（`resolveScenePreset` →
   * `resolvePrompt` → 提示词域）必须能把"预设读不动"与"预设为空/已删"分开，否则前者会
   * 变成一条假的「已清空」。界面侧由 `scenePrompt()` 自己接住（它本来就把失败当"没绑"）。
   */
  function readPresetTextSync(id: string): string {
    const file = join(stateDir, PRESETS_DIR, id, 'AGENTS.md')
    let key: string
    let isFile = false
    try {
      const st = statSync(file)
      isFile = st.isFile()
      key = `${st.mtimeMs}:${st.size}`
    } catch (e) {
      promptFileCache.delete(id)
      if (!isAbsentError(e)) throw e
      return ''
    }
    // 路径上**有东西但不是普通文件**（目录 / 设备）→ 也是故障，不能当成"预设不存在"：
    // 后者会让提示词域静默退回基线、或在该域此前发布过时发一条假的「已清空」。
    if (!isFile) throw new Error(`预设正文不是一个文件：${file}`)
    const cached = promptFileCache.get(id)
    if (cached && cached.key === key) return cached.text
    let text: string
    try {
      text = readFileSync(file, 'utf8')
    } catch (e) {
      if (!isAbsentError(e)) throw e
      return ''
    }
    promptFileCache.set(id, { key, text })
    return text
  }

  /** 预设文件是否存在（同步；绑定前校验用，避免悬空绑定）。 */
  function presetExistsSync(id: string): boolean {
    try {
      return statSync(join(stateDir, PRESETS_DIR, id, 'AGENTS.md')).isFile()
    } catch {
      return false
    }
  }

  /**
   * 读当前 `~/.dsh/AGENTS.md`（同步、带 stat 指纹缓存）。
   * 用途只有一个：**去重**——绑定的预设与文件内容逐字节相同时不再注入第二遍正文。
   *
   * 读失败**抛异常**（同 `readPresetTextSync`）：注入侧必须能把"基线文件读不动"与"基线为空"
   * 分开 —— 后者是正常的（用户没写过 AGENTS.md），前者会让提示词域发出一句假的「已清空」。
   */
  let globalAgentsCache: { key: string; text: string } | null = null
  function readGlobalAgentsMdSync(): string {
    // 优先用宿主实际读的那一份（`deps.globalAgentsMdPath`，与写侧同源）；拿不到时退回
    // `resolveDshHome()`（`$DSH_HOME` ‖ `~/.dsh`）—— 那是**另一条独立来源**，两边不同时
    // 会取到另一个文件。
    const file = deps.globalAgentsMdPath?.() || join(resolveDshHome(), 'AGENTS.md')
    let key: string
    let isFile = false
    try {
      const st = statSync(file)
      isFile = st.isFile()
      key = `${st.mtimeMs}:${st.size}`
    } catch (e) {
      globalAgentsCache = null
      if (!isAbsentError(e)) throw e
      return ''
    }
    // 有东西但不是普通文件 → 故障（同 `readPresetTextSync`）：当成"基线为空"会让提示词域
    // 在该域此前发布过时发一条假的「已清空」。
    if (!isFile) throw new Error(`AGENTS.md 不是一个文件：${file}`)
    if (globalAgentsCache && globalAgentsCache.key === key) return globalAgentsCache.text
    let text: string
    try {
      text = readFileSync(file, 'utf8')
    } catch (e) {
      if (!isAbsentError(e)) throw e
      return ''
    }
    globalAgentsCache = { key, text }
    return text
  }

  /**
   * 当前生效的场景提示词：启用场景的绑定优先，其次 `global` 的绑定；都没有 → `null`。
   * 「绑了但预设为空/已删」按没绑处理（不注入空段），继续找下一个；
   * 「绑了但预设**读不动**」抛异常 —— 注入侧要的是"故障"而不是"没绑"（见 scene-memory-cache.ts 的「注入侧取数」一节）。
   */
  function resolveScenePreset(
    /**
     * 会话层钉住的场景：`string` = 取**这个场景**绑定的预设，而不是全局当前场景的
     * `null` = 钉住"没有场景"（已脱离且基线无场景）→ 场景预设这一层整层不参与。
     *
     * 语义差别必须写清：全局那条走的是"启用场景 → 其绑定 → 退化到 global"这条链（进场景
     * 会改写 AGENTS.md，所以文件里本来就是它）；会话层那条是"本会话要看到哪个场景的提示词"
     * —— 只读预设正文，**不写 AGENTS.md**。
     */
    pinnedScene?: string | null,
  ): { scene: string; presetId: string; text: string } | null {
    // 钉住"没有场景"：不取任何场景绑定（global 的绑定也属于场景层，不参与）。
    if (pinnedScene === null) return null
    const index = readIndexSync(stateDir)
    // 索引读不到 → 连"哪个场景绑了哪个预设"都无从得知，这必须报故障而不是报"没有提示词"。
    assertIndexReadable()
    // 会话层钉住了场景 → 直接取它绑的那份（没有绑定就返回 null，由调用方退化到用户级）。
    if (pinnedScene !== undefined && pinnedScene !== '') {
      const id = index.scenes?.[pinnedScene]?.prompt
      if (!id) return null
      const text = readPresetTextSync(id)
      return text.trim() === '' ? null : { scene: pinnedScene, presetId: id, text }
    }
    const names = Object.keys(index.scenes || {})
    const { active } = resolveActiveScenes(index, names)
    // 单选：取唯一一个非保留启用场景（resolveActiveScenes 已保证 ≤1，这里仍做确定性排序兜底）。
    const enabled = names
      .filter((n) => n !== SHARED_GROUP && n !== GLOBAL_SCENE && active.has(n))
      .sort((a, b) => sceneOrderOf(index, a) - sceneOrderOf(index, b) || a.localeCompare(b))
    for (const scene of enabled) {
      const id = index.scenes?.[scene]?.prompt
      if (!id) continue
      const text = readPresetTextSync(id)
      // 绑了但预设为空/已删 → 继续找下一个（不注入空段）。
      if (text.trim() === '') continue
      return { scene, presetId: id, text }
    }
    const globalId = index.scenes?.[GLOBAL_SCENE]?.prompt
    if (globalId) {
      const text = readPresetTextSync(globalId)
      if (text.trim() !== '') return { scene: GLOBAL_SCENE, presetId: globalId, text }
    }
    return null
  }

  /**
   * 当前生效的场景提示词（只读投影，界面用）：绑定内容与 `~/.dsh/AGENTS.md` 相同时标记
   * `duplicate` 且返回空段 —— 那份正文已经在基线里了，界面据此显示「生效中」。
   * （注入侧不看这个字段：预设挂不到 AGENTS.md 通道时照样要注入，见 `promptText`。）
   *
   * **界面口径：读失败不抛**（接住 `resolveScenePreset` / `readGlobalAgentsMdSync` 的异常）。
   * 退回「没有生效的场景提示词」正是这次读失败下界面此前给出的答案（那两个读函数曾把失败吞成
   * 空串），所以这里没有行为变化；**故障由注入侧如实报出**（提示词域报 `error` 并发琥珀）。
   * 反过来，让这里抛会把 `rules-list` 整个读 op 带崩 —— 一次读不到预设不该让记忆页打不开。
   */
  function scenePrompt(): ScenePromptProjection {
    try {
      const found = resolveScenePreset()
      if (!found) return { scene: null, presetId: null, text: '', missing: false }
      const globalText = readGlobalAgentsMdSync().trim()
      if (globalText !== '' && found.text.trim() === globalText) {
        return { scene: found.scene, presetId: found.presetId, text: '', missing: false, duplicate: true }
      }
      return { scene: found.scene, presetId: found.presetId, text: found.text, missing: false }
    } catch {
      return { scene: null, presetId: null, text: '', missing: false }
    }
  }
  /**
   * `~/.dsh/AGENTS.md` 正文的上限，与官方那一行的 `maxBytes` 同量级（64 KiB）：超大文件按字节
   * 截断并留一行标记，免得一份手写的巨型基线把上下文撑爆。
   */
  const AGENTS_MD_MAX_BYTES = 65536
  /**
   * DSH home 的**展示形态**，规则与官方 `dsh-home-paths` 的 `dshHomeDisplay()` 一致
   * （`dsh-home-paths/lib/index.js:93`）：默认位置显示 `~/.dsh`，被 `DSH_HOME` 指到别处时
   * 才显示 `$DSH_HOME`。只在给**界面**看的字符串里用 —— 读盘一律用真实路径。
   */
  const dshHomeDisplay = (): string => {
    const home = resolveDshHome()
    return resolve(home) === resolve(join(homedir(), '.dsh')) ? '~/.dsh' : '$DSH_HOME'
  }
  /**
   * 当前生效的提示词：**来源文件 + 正文**，一次解析、两处出口共用（模型侧 `promptText`、
   * 界面清单 `promptFiles`）。`null` = 现在没有提示词。
   *
   * 为什么合并成一处：两条出口必须给出**同一个**结论（文件是哪个、正文取哪份），分开写两份
   * 同样的分支判断迟早分叉 —— 分叉的后果就是界面标错文件、或模型看到与文件不符的正文。
   * 合并前那里已经有一处小分叉：场景预设在场但正文为空时，文本退回 AGENTS.md、清单却仍报
   * 预设路径。现在两边同源，这类角落不可能再各说各话。
   *
   * `digest` 照抄官方 `instructionContentSha1`（`dsh-agent-instructions/lib/index.js:90`，
   * sha1 hex）：算的是**文件内容**（AGENTS.md 取截断前的原文），是"文件这一版"的身份，
   * 不是"这次注入了什么"；界面只拿它当悬停提示，不参与任何判定。
   *
   * `text` 是**模型侧**正文，开头一行 `Instructions from: <展示路径>` —— 与官方 agent-instructions
   * 逐字同形（`render.js` 的 `sectionText`；由 `Source:` 改过来：官方注入本来就用
   * 这个措辞，模型对它有现成的先验）。模型据此知道这些规则写在哪个文件里：用户说"把这条记下来"
   * 时它知道该改哪份文件，而不是只能凭印象回答。
   */
  const resolvePrompt = (scope?: PromptScopeOverride, pinnedScene?: string | null): { path: string; digest: string; text: string } | null => {
    // 场景提示词与 AGENTS.md 正文在用户眼里就是同一件事（"全局提示词"）：场景期间前者取代后者，
    // 与官方语义一致（进场景改写文件、退出恢复）。所以一个域、一份文本，取到非空的场景提示词就用它。
    // 项目链：与官方同构，**永远跟着走**（未钉住时官方自己送它，钉住时由我们送）。
    // 取不到 cwd（冷会话 / 子代理）→ 空链，退化成"只有用户级"，与既有行为一致。
    const project = scope === undefined || scope.cwd === undefined ? null : renderProjectInstructions(discoverProjectInstructions(scope.cwd), AGENTS_MD_MAX_BYTES)
    if (project !== null && project.text.trim() !== '') {
      // 有项目链时把它拼在用户级**之后**（官方顺序：用户级 → 项目链，宽 → 窄）。
      // 用户级那一槽由调用方决定用哪一份（场景预设 / ~/.dsh/AGENTS.md）。
      // ⚠️ 拼的是 `user.text` 而不是 `user` 本身：`resolveUserLevelPrompt` 回的是
      // `{ path, digest, text }`，把整个对象 join 进数组会得到字面量 `[object Object]`
      // —— 用户级那一槽就这样被吃掉了（极简下只剩项目级那一段，实测）。
      const user = resolveUserLevelPrompt(pinnedScene, scope?.override, scope?.baseline)
      const combined = [user === null ? '' : user.text, project.text].filter((part) => part !== '').join('\n\n')
      if (combined.trim() === '') return null
      return {
        path: user === null ? (project.files[0]?.path ?? '') : user.path,
        digest: createHash('sha1').update(combined).digest('hex'),
        text: combined,
      }
    }
    return resolveUserLevelPrompt(pinnedScene, scope?.override, scope?.baseline)
  }
  /**
   * 把一份用户级正文夹到预算内（与 `~/.dsh/AGENTS.md` 的 64 KiB 同闸）。
   * 预设 / 会话覆盖 / 文件三条路共用，避免"绑定预设绕过预算"那类口子。
   */
  const clampPromptBody = (text: string, label: string): string => (
    Buffer.byteLength(text, 'utf8') <= AGENTS_MD_MAX_BYTES
      ? text
      : Buffer.from(text, 'utf8').subarray(0, AGENTS_MD_MAX_BYTES).toString('utf8') +
        `\n\n(Truncated: ${label} is over ${Math.floor(AGENTS_MD_MAX_BYTES / 1024)} KiB.)`
  )
  /**
   * 用户级那一条（会话覆盖 > 场景预设 > 本会话冻结快照 > 当前 `~/.dsh/AGENTS.md`）。
   *
   * 从 `resolvePrompt` 里拆出来是因为项目链要**拼在它前面**：两段来源不同、判定不同
   * （预设 / 会话覆盖 / 快照 vs 文件），但用户看到的是同一件事（"全局提示词"）。
   *
   * 会话覆盖取代的正是**这一槽**：
   *   · `content` 直接用（来源行标成侧车，模型能看出这是会话级覆盖）；
   *   · `presetId` 去读那份预设；删了 / 读不动 → 退化到下一层，不报错、不清侧车。
   *
   * 冻结快照：`baseline !== undefined` 时 AGENTS.md 槽位换成它 ——
   * 全局文件之后怎么改都与这个会话无关。**快照为空串也算一层**（返回 null）：
   * 创建时没有 AGENTS.md 的会话，不该因为后来全局应用了预设就突然多出提示词。
   * 只有从来没有快照时才读当前文件（退化路径）。
   */
  const resolveUserLevelPrompt = (
    pinnedScene?: string | null,
    override?: { presetId?: string; content?: string },
    baseline?: string,
  ): { path: string; digest: string; text: string } | null => {
    const sessionContent = override?.content !== undefined && override.content.trim() !== '' ? override.content : undefined
    if (sessionContent !== undefined) {
      const path = `${dshHomeDisplay()}/${HUB_DIR}/scope-overrides.json`
      return {
        path,
        digest: createHash('sha1').update(sessionContent).digest('hex'),
        // 来源行点名"session override"：模型能看出这份取代了全局基线。
        text: `Instructions from: ${path} (session override)\n\n${clampPromptBody(sessionContent, 'the session override')}`,
      }
    }
    const scene = resolveScenePreset(pinnedScene)
    const hasBaseline = baseline !== undefined
    // 有快照时**不读**当前文件：既不需要它的内容，也不需要它此刻读不读得动。
    // 没有快照时仍按老口径读：它是最后一层，读失败必须出声，不能被当成"没有提示词"。
    let raw = ''
    let rawError: unknown = null
    if (!hasBaseline) {
      try { raw = readGlobalAgentsMdSync() } catch (e) { rawError = e }
    }
    const hasGlobalFile = !hasBaseline && raw.trim() !== ''
    let choice = chooseUserPromptLayer({
      sessionContent: false,
      sessionPreset: override?.presetId !== undefined,
      scenePreset: scene !== null,
      sessionBaseline: hasBaseline,
      globalFile: hasGlobalFile,
    })
    if (choice === 'session-preset' && override?.presetId !== undefined) {
      let text = ''
      try { text = readPresetTextSync(override.presetId) } catch { text = '' /* 读不动 = 退化，不报错 */ }
      if (text.trim() !== '') {
        const path = `${dshHomeDisplay()}/${HUB_DIR}/${PRESETS_DIR}/${override.presetId}/AGENTS.md`
        return {
          path,
          digest: createHash('sha1').update(text).digest('hex'),
          text: `Instructions from: ${path} (session override)\n\n${clampPromptBody(text, 'the session preset body')}`,
        }
      }
      // 预设被全局删除 / 为空 → 当次退化回下一层（场景预设 / 快照 / 当前文件）。
      choice = chooseUserPromptLayer({
        sessionContent: false,
        sessionPreset: false,
        scenePreset: scene !== null,
        sessionBaseline: hasBaseline,
        globalFile: hasGlobalFile,
      })
    }
    if (choice === 'scene-preset' && scene !== null) {
      const path = `${dshHomeDisplay()}/${HUB_DIR}/${PRESETS_DIR}/${scene.presetId}/AGENTS.md`
      return {
        path,
        digest: createHash('sha1').update(scene.text).digest('hex'),
        text: `Instructions from: ${path}\n\n${clampPromptBody(scene.text, 'the preset body')}`,
      }
    }
    if (choice === 'session-baseline' && baseline !== undefined) {
      if (baseline.trim() === '') return null
      const path = `${dshHomeDisplay()}/AGENTS.md`
      return {
        path,
        digest: createHash('sha1').update(baseline).digest('hex'),
        text: `Instructions from: ${path}\n\n${clampPromptBody(baseline, 'the frozen session baseline')}`,
      }
    }
    if (choice === 'global-file') {
      if (rawError !== null) throw rawError
      const path = `${dshHomeDisplay()}/AGENTS.md`
      return {
        path,
        digest: createHash('sha1').update(raw).digest('hex'),
        text: `Instructions from: ${path}\n\n${clampPromptBody(raw, 'the file')}`,
      }
    }
    return null
  }
  /**
   * 模型侧的提示词正文（`''` = 没有可注入的内容）。
   *
   * **不判"与文件重复"** —— 预设挂了官方 agent-instructions 时那份正文已经由文件送达
   * （注入侧会跳过整个域），没挂时（极简）才需要注入兜底；判定在注入器的 `selectInjections` 里。
   */
  const promptText = (scope?: PromptScopeOverride): string => resolvePrompt(scope, scope?.scene)?.text ?? ''
  /**
   * `promptText()` 的**来源文件**（同步）：注入通道把它当作 instructions 形态的
   * `changes` 交给界面（文件清单 + 已载入/已更新），见 context-inject.ts 的 `files`。
   * 与文本同源（都走 `resolvePrompt`），所以两边不会分叉；`[]` = 无正文。
   *
   * 路径用**展示形态**（见 `dshHomeDisplay`）：界面里官方 agent-instructions 那条行写的是
   * `~/.dsh/AGENTS.md`，我们写绝对路径的话，同一个界面上会出现两种风格。
   */
  const promptFiles = (scope?: PromptScopeOverride): Array<{ path: string; digest: string }> => {
    const resolved = resolvePrompt(scope, scope?.scene)
    return resolved === null ? [] : [{ path: resolved.path, digest: resolved.digest }]
  }

  return {
    scenePrompt,
    presetExistsSync,
    promptText,
    promptFiles,
    promptBaselineText: readGlobalAgentsMdSync,
  }
}
