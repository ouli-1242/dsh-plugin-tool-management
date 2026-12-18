// 自主记忆的生效层判定与「这条记忆放哪」询问卡：只读运行时视图，不写状态。
// 询问超时按会话阶梯递减，卡片交互失败不阻断记忆写入。
import type { Context } from '@deepseek-ai/cordis'
import { subagentDepthOf } from '../context-inject.js'
import type { createEvolutionRuntime } from '../evolution/runtime.js'
import { buildScopeQuestion, scopeChoiceOf, scopeFailureOf, type ScopeAskRequest, type ScopeChoice } from '../evolution/scope-card.js'
import { sessionCwdOfId, sessionIdentityOf, sessionScopeIdOf } from '../scope/resolve.js'
import { workspaceMemoryKeyOf } from '../scope/workspace-key.js'

/** 自主记忆作用域判定与询问卡的依赖。 */
export interface AutoMemoryScopeDeps {
  ctx: Pick<Context, 'get'>
  evolutionRuntime: ReturnType<typeof createEvolutionRuntime>
}

/** 自主记忆作用域判定面。 */
export interface AutoMemoryScope {
  autoLearnEnabledFor(agent: unknown): boolean
  autoNotesReadableFor(agent: unknown): boolean
  autoNoteLayersFor(agent?: unknown): { global: boolean; workspace: boolean }
  autoNoteReadLayersFor(agent: unknown): { global: boolean; workspace: boolean }
  askMemoryScopeFor(agent: unknown, req: ScopeAskRequest): Promise<ScopeChoice | null>
}

/** 创建自主记忆作用域判定函数组。 */
export function createAutoMemoryScope(deps: AutoMemoryScopeDeps): AutoMemoryScope {
  const { ctx, evolutionRuntime } = deps
/**
 * 「这个 agent 现在能不能主动学」。三个条件缺一不可：
 *
 *   ① 两个开关至少开一层（解析后的 `enabled`）；只开工作区时还必须拿得到 cwd；
 *   ② 深度 0（子代理有**自己的** session id，让它学就会把父子两套记忆写进不同目录，
 *      而回收 / 合并 / 墓碑都按 id 走，父代理根本看不到子代理写的那份）；
 *   ③ 能取到会话身份（取不到就没有"哪一层"这一说）。
 *
 * 状态文件读坏**不**影响可见性：让它调用并拿到"state.json 损坏"比让它消失有用 ——
 * 用户能从模型的回执里知道出了什么事。停写是在写入管线里做的，不是在这里。
 */
function autoLearnEnabledFor(agent: unknown): boolean {
  try {
    if (subagentDepthOf(agent) !== 0) return false
    const identity = sessionIdentityOf(agent)
    if (identity === null) return false
    const scopeKey = identity.cwd ? workspaceMemoryKeyOf(identity.cwd) : undefined
    const cfg = evolutionRuntime.effectiveSync(scopeKey, identity.sessionId)
    if (!cfg.enabled) return false
    // 只开工作区时没有 cwd 就无处可写：让工具消失，别让模型调到一个必然失败的动作。
    return cfg.learnGlobal || Boolean(identity.cwd)
  } catch {
    return false
  }
}

/**
 * 「这个 agent 现在能不能读自主笔记」。
 *
 * 读与学分开：子代理不能学（写入会让父子记忆分叉），但应该能读到父会话已经学到的内容。
 * 作用域归到父会话（`sessionScopeIdOf`），开关仍按生效配置判；取不到身份时按关处理。
 * 不控制注入：子代理的 learned-notes 段仍为空（见 `autoDomainProjection`）。
 */
function autoNotesReadableFor(agent: unknown): boolean {
  try {
    const identity = sessionIdentityOf(agent)
    if (identity === null) return false
    const sid = sessionScopeIdOf(agent) ?? identity.sessionId
    // 子会话的头里没带 cwd 时用父会话记下的那份，否则"只开了本工作区"会被误判成关。
    const cwd = identity.cwd ?? sessionCwdOfId(sid)
    const scopeKey = cwd ? workspaceMemoryKeyOf(cwd) : undefined
    const cfg = evolutionRuntime.effectiveSync(scopeKey, sid)
    return cfg.enabled
  } catch {
    return false
  }
}

/**
 * 当前实际开启的自主记忆层。`agent` 省略时取全局设置 —— `memory_manager_note` 的工具 schema
 * 只有一份，不能按会话变；具体会话的层由执行侧再判一次。
 */
function autoNoteLayersFor(agent?: unknown): { global: boolean; workspace: boolean } {
  try {
    const identity = agent === undefined ? null : sessionIdentityOf(agent)
    if (agent !== undefined && identity === null) return { global: false, workspace: false }
    const scopeKey = identity?.cwd ? workspaceMemoryKeyOf(identity.cwd) : undefined
    const cfg = evolutionRuntime.effectiveSync(scopeKey, identity?.sessionId)
    return { global: cfg.learnGlobal === true, workspace: cfg.learnWorkspace === true }
  } catch {
    return { global: false, workspace: false }
  }
}

/** 读侧实际开启的层：子代理按父会话作用域判，与 `autoNotesReadableFor` 同口径。 */
function autoNoteReadLayersFor(agent: unknown): { global: boolean; workspace: boolean } {
  try {
    const identity = sessionIdentityOf(agent)
    if (identity === null) return { global: false, workspace: false }
    const sid = sessionScopeIdOf(agent) ?? identity.sessionId
    const cwd = identity.cwd ?? sessionCwdOfId(sid)
    const scopeKey = cwd ? workspaceMemoryKeyOf(cwd) : undefined
    const cfg = evolutionRuntime.effectiveSync(scopeKey, sid)
    return { global: cfg.learnGlobal === true, workspace: cfg.learnWorkspace === true }
  } catch {
    return { global: false, workspace: false }
  }
}

/**
 * 弹卡等待上限（毫秒），**按本会话里「连续没被回答」的次数**递减。
 *
 * 一次都没超时过 → 5 分钟：足够读完一条笔记再做决定。
 * 已经超时一次   → 3 分钟：上一次他没在，多半还没回来，别让他再等满 5 分钟。
 * 两次以上       → 1 分钟：这个人在忙别的，让 agent 尽快回到正事上。
 *
 * 用户答过一次就归零：他回来了，第一张卡理应重新有完整的 5 分钟。
 * 计数**按会话**，不跨会话累计 —— 另一个对话里的等待与这里无关。
 */
const SCOPE_ASK_TIMEOUT_STEPS = [5 * 60 * 1000, 3 * 60 * 1000, 1 * 60 * 1000]

/**
 * 会话 id → 连续超时次数（只增到最后一档为止，答一次就删掉）的上限。
 *
 * 条目活到进程退出为止，而每开一个会话就会留下一条：不设上限就是慢性泄漏 ——
 * 宿主长期开着、会话越开越多时，这张表只长不缩。丢掉的只是一句"下次等短点"的
 * 提示，不是记忆数据，所以溢出时淘汰最早的即可。
 */
const SCOPE_ASK_MISSES_MAX = 64

/** 会话 id → 连续超时次数。只增到最后一档为止，答一次就删掉。 */
const scopeAskMisses = new Map<string, number>()

/** 记一次超时；表满时先淘汰最久没被写过的会话（Map 的插入顺序当 LRU 用）。 */
function noteScopeAskMiss(sessionId: string): void {
  if (sessionId === '') return
  const prev = scopeAskMisses.get(sessionId)
  // 已有条目先删再写，让它回到插入顺序末尾：淘汰时先丢的是真正常驻的旧会话。
  if (prev !== undefined) scopeAskMisses.delete(sessionId)
  else if (scopeAskMisses.size >= SCOPE_ASK_MISSES_MAX) {
    const oldest = scopeAskMisses.keys().next()
    if (!oldest.done) scopeAskMisses.delete(oldest.value)
  }
  scopeAskMisses.set(sessionId, Math.min((prev ?? 0) + 1, SCOPE_ASK_TIMEOUT_STEPS.length - 1))
}

/** 这一轮该等多久：按本会话已连续超时几次取对应档位。 */
function scopeAskTimeoutFor(sessionId: string): number {
  const misses = scopeAskMisses.get(sessionId) ?? 0
  const at = Math.min(misses, SCOPE_ASK_TIMEOUT_STEPS.length - 1)
  return SCOPE_ASK_TIMEOUT_STEPS[at] as number
}

/**
 * 在对话里问「这条记忆放哪」。
 *
 * 走官方 `ctx.userQuestions.ask`，**不传 `wait.callId`**：我们的工具不是
 * `ask_user_question`，卡片按非 `ask_user_question` 行无法重开；传了 callId 后用户关卡片
 * 会把等待永久挂起。不传时客户端把关闭当成取消（`ASK_CANCELLED`），可以安全收尾。
 *
 * 失败语义（见 scope-card 的 `scopeFailureOf`）：用户关卡片 = 不加入；本轮取消 = 上抛；
 * 没有 answerer / 非 live root / 未知异常 = 返回 null，调用方退回待确认，不丢笔记。
 *
 * 超时（见 `SCOPE_ASK_TIMEOUT_STEPS`）也退回待确认：卡片挂着时工具调用不返回，
 * agent 只能干等 —— 那是整轮对话里最没价值的一段等待。
 */
async function askMemoryScopeFor(agent: unknown, req: ScopeAskRequest): Promise<ScopeChoice | null> {
  /** 弹卡是否因超时而结束（与「用户取消了整轮」区分）。跨 try / catch 读，所以提到外面。 */
  let timedOut = false
  const askSessionId = sessionIdentityOf(agent)?.sessionId ?? ''
  try {
    const svc = typeof ctx.get === 'function' ? ctx.get('userQuestions') as any : undefined
    if (!svc || typeof svc.ask !== 'function') return null
    // 等待上限：超过就当用户不在电脑前，退回待确认（`null` → 调用方按 candidate 落盘）。
    // 不这么做时卡片会一直挂着，而它挡着工具返回 —— agent 只能干等，整轮对话停摆。
    // 用户回来后在记忆页的待确认里照样能处理，一条都不会丢。
    //
    // 为什么不用 `AbortSignal.timeout` 直接判类型：官方把**任何** signal 中止都包成
    // `ASK_ABORTED`（见 `dsh-user-questions` 的 `abortedQuestion`），超时与用户取消
    // 在异常上完全同形。所以自己记一个标志，超时触发后据此分流。
    const waitMs = scopeAskTimeoutFor(askSessionId)
    const timeout = setTimeout(() => { timedOut = true }, waitMs)
    const timeoutSignal = AbortSignal.timeout(waitMs)
    const signal = req.signal === undefined ? timeoutSignal : AbortSignal.any([req.signal, timeoutSignal])
    try {
      const answer = await svc.ask({
        agent,
        questions: [buildScopeQuestion(req)],
        signal,
      })
      // 答上了：他回来了，本会话的连续超时计数归零 —— 下一张卡重新有完整的 5 分钟。
      if (askSessionId !== '') scopeAskMisses.delete(askSessionId)
      return scopeChoiceOf(answer)
    } finally {
      clearTimeout(timeout)
    }
  } catch (e) {
    const action = scopeFailureOf(e)
    if (action === 'abort') {
      // 超时不是「用户取消了这一轮」：只退回待确认，笔记要留下。
      // 真取消才向上抛（整轮作废）。
      if (timedOut) {
        // 记一次没答上：下一张卡等得短一些。只增到最后一档，避免计数无限长大。
        noteScopeAskMiss(askSessionId)
        return null
      }
      throw e
    }
    if (action === 'skip') return { choice: 'skip' }
    return null
  }
}

  return { autoLearnEnabledFor, autoNotesReadableFor, autoNoteLayersFor, autoNoteReadLayersFor, askMemoryScopeFor }
}
