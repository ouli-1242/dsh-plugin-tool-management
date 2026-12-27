// 维护扫描：零模型成本的机械清理（TTL 已取消，长期价值判断交给 Dream）。
//
// 四件事：
//   1. episode / outbox 裁剪 —— 30 天前的轮次摘要没人会再看，这两个目录里的派生数据
//      是真删的（`EPISODE_KEEP_DAYS`）；记忆正文不在其中。
//   2. 候选观察池清理 —— 只在 1 个会话里出现过、且 14 天没再被观察到的 candidate 移进回收站
//      （`learner.discard`：不写墓碑、可恢复，不阻止将来重新学到）。
//   3. 工作区失效 —— 目录拔了 90 天（移动硬盘 / 删了仓库），记忆停用归档；目录回来会还原。
//   4. 孤儿状态回收 —— 笔记文件被用户手动删掉后，清掉 state 里残留的证据与计数。
//
// 纪律：
//   - **生效中的记忆不因时间变老而失效**。长期记忆没有 TTL，不挂「待复核」、不按年龄归档；
//     过时与否由 Dream 语义整理或用户判断。
//   - **扫描不真删记忆正文**。候选超期走 `discard`（进回收站、不写墓碑），工作区失效走 `archived`。
//   - **手写用户记忆不动**：只处理 `origin === 'auto'` 且未锁定（`locked !== true`）的条目。

import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type { MemoryLayer } from '../memories/constants.js'
import type { EvolutionStateStore } from './state.js'
import type { EpisodeStore } from './episodes.js'
import type { Learner } from './write.js'

/**
 * 候选观察池的超期天数：只在 1 个会话出现过、且距上次观察满 14 天的候选移进回收站。
 *
 * 给足两周窗口是为了让它有机会在「下一次相关会话」里复现（复现后 `observedSessions`
 * 变成 ≥2，就脱离机械清理、进入 Dream 晋升池）。生效中的条目绝不适用这条。
 */
export const STALE_CANDIDATE_DAYS = 14
/** 工作区目录消失多久之后归档它的记忆（设计文档：90 天）。 */
export const WORKSPACE_MISSING_DAYS = 90
/** episode / outbox 保留天数。 */
export const EPISODE_KEEP_DAYS = 30

export interface SweepEntry {
  id: string
  layer: MemoryLayer
  key: string
  status: string
  origin: 'user' | 'auto'
  /** 证据档位。 */
  tier: 'confirmed' | 'quoted' | 'inferred'
  tokens: number
  locked?: boolean
  /** `auto_updated`（catalog 的 mtime）；候选超期计时用它与 `lastObservedAt` 的较晚者。 */
  updatedAt: string
  kind?: string
  workspace?: string
  /** 观察到这条内容的会话 id（来自 state，去重）。 */
  observedSessions?: string[]
  /** 最近一次被观察到的时刻（ISO）。 */
  lastObservedAt?: string
  /** 已创建时长对应的最早诞生时刻（ISO，可选；缺省用 `updatedAt`）。 */
  createdAt?: string
  counters: {
    injected: number
    read: number
    lastInjectedAt?: string
    lastUsedAt?: string
  }
  /** 历史遗留的 `reviewDue`：新扫描不再产生，只在扫描时顺手清掉。 */
  reviewDue?: string
}

export type SweepBucket = 'stale' | 'workspace'

export type SweepAction =
  /** 候选观察满 14 天未复现：移进回收站（`discard`，不写墓碑），不真删。 */
  | { kind: 'discard'; id: string; bucket: 'stale'; reason: string }
  | { kind: 'archive'; id: string; bucket: SweepBucket; reason: string }

export interface SweepOptions {
  now?: number
  /** 候选超期天数；默认 `STALE_CANDIDATE_DAYS`。 */
  staleCandidateDays?: number
  /** hash → 目录已消失多少天（只含确实不存在的）。 */
  workspaceMissingDays?: Map<string, number>
  /** 只出计划，不改任何状态（界面的「预览」）。 */
  dry?: boolean
}

const day = 86400_000

/**
 * 距今多少天。**读不到时间 → 0（当作"从没老过"）**。
 *
 * 这是保守方向：少归档一条，代价是它多留一阵；把读不到时间的条目当成很旧，则是
 * 直接停用一条可能还在用的记忆。`updatedAt` 的空串就是"读不到"，与 `isoOfMtime`
 * 的约定一致。
 */
const ageDaysOf = (iso: string | undefined, now: number): number => {
  const t = iso ? Date.parse(iso) : Number.NaN
  return Number.isFinite(t) ? Math.max(0, (now - t) / day) : 0
}

// playbook 有意排除：它是旧数据里用户确认过的成果，机械清理不动它，由用户或 Dream 处理。
const isLive = (e: SweepEntry): boolean =>
  e.origin === 'auto' && e.locked !== true && (e.status === 'active' || e.status === 'core' || e.status === 'candidate')

/**
 * 出计划。纯函数：同一份输入永远给同一份输出（`now` 显式传入）。
 *
 * 顺序固定，前面的动作会把条目从后面的判断里拿掉：一条已经被 TTL 归档的条目，
 * 不该在工作区那一轮又被处理一次。
 */
export function planSweep(entries: SweepEntry[], opts: SweepOptions = {}): { actions: SweepAction[]; counts: Record<SweepBucket, number> } {
  const now = opts.now ?? Date.now()
  const staleDays = opts.staleCandidateDays ?? STALE_CANDIDATE_DAYS
  const actions: SweepAction[] = []
  const at = new Set<string>()
  const counts: Record<SweepBucket, number> = { stale: 0, workspace: 0 }

  const push = (a: SweepAction): void => {
    at.add(a.id)
    actions.push(a)
    counts[a.bucket]++
  }

  // 1. 候选观察池清理：只在 1 个会话出现过、从未被用户确认（tier !== 'confirmed'）、
  //    且最后一次观察距今满 staleDays 的候选，移进回收站（不写墓碑）。
  //
  //    判据用 `observedSessions` 去重后的会话数，而不是 `counters.injected`：注入次数只在
  //    文本变化时 +1，量的是文件改动而不是「在别的会话里又被学到」。跨会话复现 ≥2 的候选
  //    永不在这里清理 —— 它们正是长期信号，交给 Dream 晋升或用户确认。
  for (const e of entries) {
    if (!isLive(e) || e.status !== 'candidate' || at.has(e.id)) continue
    if (e.tier === 'confirmed') continue
    const sessions = new Set(e.observedSessions ?? [])
    if (sessions.size >= 2) continue
    // 旧数据可能没有 `observedSessions`：回退用 `updatedAt`（文件最后修改时间）当最后观察时刻，
    // 但前提同样是「没在任何其它会话里出现过」——旧条目本会话可能反复合并过，满 14 天清掉合理。
    const stamps = [e.lastObservedAt, e.updatedAt]
      .map((iso) => (iso ? Date.parse(iso) : Number.NaN))
      .filter((t) => Number.isFinite(t))
    const last = stamps.length > 0 ? Math.max(...stamps) : 0
    if (last === 0 || now - last < staleDays * day) continue
    push({
      kind: 'discard',
      id: e.id,
      bucket: 'stale',
      reason: `candidate observed in only ${sessions.size || 1} session(s) and not seen again for ${Math.floor((now - last) / day)} days`,
    })
  }

  // 2. 工作区失效：目录拔了 90 天（移动硬盘 / 删了仓库）。记忆留着，但不该继续占注入
  //    名额 —— 它对应的路径已经不存在了。
  //
  // 工作区失效优先级高于候选超期：目录都没了，按目录失效归档（目录回来可随目录还原）。
  const missing = opts.workspaceMissingDays ?? new Map<string, number>()
  for (const e of entries) {
    if (!isLive(e)) continue
    if (e.layer !== 'workspace' || !e.workspace) continue
    const days = missing.get(e.workspace)
    if (days === undefined || days < WORKSPACE_MISSING_DAYS) continue
    if (at.has(e.id)) {
      const idx = actions.findIndex((a) => a.id === e.id)
      if (idx >= 0) {
        const prev = actions[idx]!
        counts[prev.bucket]--
        actions[idx] = { kind: 'archive', id: e.id, bucket: 'workspace', reason: `workspace directory missing for ${Math.floor(days)} days` }
        counts.workspace++
      }
      continue
    }
    push({ kind: 'archive', id: e.id, bucket: 'workspace', reason: `workspace directory missing for ${Math.floor(days)} days` })
  }

  return { actions, counts }
}

// ── 执行 ───────────────────────────────────────────────────────────────────

export interface SweepReport {
  at: string
  /** 预览：所有动作都只是"会这么处理"，没有真的改。 */
  dry: boolean
  episodes: { removed: number }
  outbox: { kept: number; dropped: number }
  /** 回收的孤儿状态条目数：文件已经不在，state 里还留着它的证据与计数。 */
  orphans: { removed: number }
  workspaces: { checked: number; missing: number; back: number; archived: number }
  actions: { id: string; bucket: SweepBucket; kind: string; reason: string; ok: boolean; error?: string }[]
  /** 本次清掉的候选观察池条目数（进回收站、不写墓碑）。 */
  staleDiscarded: number
  counts: Record<SweepBucket, number>
  tokensBefore: number
  tokensAfter: number
  errors: string[]
}

export interface SweepDeps {
  /** 现有自动条目。 */
  entries(): Promise<(SweepEntry & { filePath?: string })[]>
  learner: Learner
  episodes: EpisodeStore
  state: EvolutionStateStore
  config: {
    readWorkspaces(): Promise<{ workspaces: Record<string, { key: string; cwd: string; missingAt?: string | null }> }>
    markWorkspaceMissing(hash: string, missingAt: string | null): Promise<{ ok: true; changed: boolean } | { ok: false; error: string }>
  }
  /**
   * 这条自动笔记的文件是不是**确实**不在了。
   *
   * 由调用方注入（它知道笔记根目录与 id 的拼法）；本模块不猜路径规则。
   * 实现必须只在 `ENOENT` / `ENOTDIR` 时返回 true —— 读不动（`EACCES` / `EBUSY`）
   * 一律当"还在"，否则一次权限抖动就会把证据链删掉。
   */
  noteFileGone(id: string): Promise<boolean>
  withWriteLock<T>(fn: () => Promise<T>): Promise<T>
  log(row: Record<string, unknown>): Promise<void>
  message(e: unknown): string
  now?(): number
}

/**
 * 目录还在不在。
 *
 * 判据分三种，不能一律当成「不存在」：
 *   - `ENOENT` / `ENOTDIR` —— 真的没了；
 *   - 其它任何错误（`EACCES` / `EBUSY` / `EIO` / 网络盘断连）—— **不知道**，按"还在"处理。
 *
 * 早先一律 `return false`：一次瞬时 IO 故障就会给工作区写上 `missingAt`，90 天后该项目的
 * 全部记忆被自动归档。而"读不到"与"不存在"是两件事，只有后者该触发清理。
 */
const exists = async (p: string): Promise<boolean> => {
  try {
    await stat(p)
    return true
  } catch (e) {
    const code = (e as { code?: string } | null)?.code
    return code !== 'ENOENT' && code !== 'ENOTDIR'
  }
}

/**
 * 跑一遍维护。返回的报告要能解释每一条动作 —— 它会原样出现在界面上。
 *
 * 顺序：先裁剪（纯删派生数据）→ 再扫工作区（只改 workspaces.json）→ 最后改记忆状态。
 * 前面两步失败不该挡住后面：episode 目录权限坏了，也不意味着 TTL 就不该跑。
 */
export async function runSweep(deps: SweepDeps, opts: SweepOptions = {}): Promise<SweepReport> {
  const now = deps.now ? deps.now() : Date.now()
  const at = new Date(now).toISOString()
  const dry = opts.dry === true
  const report: SweepReport = {
    at,
    dry,
    episodes: { removed: 0 },
    outbox: { kept: 0, dropped: 0 },
    orphans: { removed: 0 },
    workspaces: { checked: 0, missing: 0, back: 0, archived: 0 },
    actions: [],
    staleDiscarded: 0,
    counts: { stale: 0, workspace: 0 },
    tokensBefore: 0,
    tokensAfter: 0,
    errors: [],
  }

  // `dry` 是「先看看会发生什么」——它**不许删任何东西**。
  //
  // 早先这里不判 `dry`：报告说「只出报告，一个状态都不改」，实际已经把过期的复习原料
  // 与 outbox 行删掉了。用户点「预览」等于真的清理了一次，而报告里只有数字，没有「已删除」。
  if (dry) {
    try {
      report.episodes = await deps.episodes.planPrune(EPISODE_KEEP_DAYS, now)
    } catch (e) {
      report.errors.push('episodes: ' + deps.message(e))
    }
    try {
      report.outbox = await deps.episodes.planCompact(EPISODE_KEEP_DAYS, now)
    } catch (e) {
      report.errors.push('outbox: ' + deps.message(e))
    }
  } else {
    try {
      // 这里**真的删文件**，而且是有意的：episode 是每轮对话的派生摘要，只服务于尚未跑完的
      // 复习项（`referencedEpisodes` 保证在用的不删），保留期之外没有读者。记忆正文不在此列。
      report.episodes = await deps.episodes.prune(EPISODE_KEEP_DAYS, now)
    } catch (e) {
      report.errors.push('episodes: ' + deps.message(e))
    }
    try {
      report.outbox = await deps.episodes.compact(EPISODE_KEEP_DAYS, now)
    } catch (e) {
      report.errors.push('outbox: ' + deps.message(e))
    }
  }

  const missingDays = new Map<string, number>()
  try {
    const file = await deps.config.readWorkspaces()
    for (const [hash, w] of Object.entries(file.workspaces)) {
      report.workspaces.checked++
      // 判存在性优先用**工作区根**（`key` = scopeKey），不是 `cwd`。
      //
      // `cwd` 是"最近一次在哪个子目录里干过活"，可能是仓库里的 `repo/src`；拿它判断会把
      // "删了一个子目录"读成"整个工作区没了"，90 天后这个项目的全部记忆被归档。
      // 根在，工作区就在。
      //
      // `key` 不是绝对路径时（旧记录 / 非目录型 scope 键）退回 `cwd`：拿一个相对串去 stat
      // 只会得到"不存在"，那是比原来更糟的误判。
      const key = String(w.key || '')
      const root = isAbsolute(key) ? key : String(w.cwd || '')
      const present = root !== '' && (await exists(root))
      if (present) {
        if (w.missingAt) {
          const r = dry ? { ok: true as const, changed: true } : await deps.config.markWorkspaceMissing(hash, null)
          if (r.ok && r.changed) {
            report.workspaces.back++
            // 目录回来了，把它"因工作区失效"归档的记忆同步恢复（用户：删除与恢复要对等）。
            // 只认这条原因的归档：ttl 归档的是"真死了"的记忆，回来的是目录，
            // 不是那些记忆的尸检结论。整段包住：恢复失败不该挡住后面的 TTL / 工作区扫描。
            if (!dry) {
              try {
                const all = await deps.entries()
                const stRead = await deps.state.read()
                const transitionsOf = (id: string): Array<{ from?: string; to?: string; reason?: string }> =>
                  stRead.ok ? (stRead.state.entries[id]?.transitions ?? []) : []
                for (const e of all) {
                  if (e.layer !== 'workspace' || e.workspace !== hash) continue
                  if (e.status !== 'archived') continue
                  const lastArchive = [...transitionsOf(e.id)].reverse().find((x) => x.to === 'archived')
                  if (!lastArchive || !String(lastArchive.reason || '').includes('workspace directory missing')) continue
                  // 还原到**归档前的状态**，不是一律 active。
                  //
                  // 工作区失效会把候选一起归档（理由是「这个目录不在了」，与用户有没有确认过无关，
                  // 所以候选也该归档）。但插回硬盘不该等于用户点了确认 —— 早先这里硬编码 `active`，
                  // 于是一条用户从没看过的候选记忆，因为插回一块硬盘就生效并进入之后每一次对话。
                  // 授权只能由用户给，环境恢复只该把状态还原成原来的样子。
                  const restoreTo = lastArchive.from === 'candidate' ? 'candidate' : 'active'
                  try {
                    await deps.learner.setStatus(e.id, restoreTo, 'sweep', { reason: 'workspace directory is back' })
                  } catch (err) {
                    report.errors.push('workspace-restore: ' + deps.message(err))
                  }
                }
              } catch (err) {
                report.errors.push('workspace-restore: ' + deps.message(err))
              }
            }
          }
        }
        continue
      }
      report.workspaces.missing++
      const markedAt = w.missingAt ?? new Date(now).toISOString()
      if (!w.missingAt && !dry) {
        const r = await deps.config.markWorkspaceMissing(hash, markedAt)
        if (!r.ok) report.errors.push('workspace: ' + r.error)
      }
      missingDays.set(hash, ageDaysOf(markedAt, now))
    }
  } catch (e) {
    report.errors.push('workspaces: ' + deps.message(e))
  }

  const raw = await deps.entries()
  const entries: SweepEntry[] = []
  for (const e of raw) {
    const { filePath: _drop, ...rest } = e
    entries.push(rest)
  }
  report.tokensBefore = entries.filter(isLive).reduce((n, e) => n + e.tokens, 0)

  const { actions, counts } = planSweep(entries, { ...opts, now, workspaceMissingDays: missingDays })
  report.counts = counts

  for (const a of actions) {
    if (dry) {
      report.actions.push({ id: a.id, bucket: a.bucket, kind: a.kind, reason: a.reason, ok: true })
      if (a.bucket === 'workspace') report.workspaces.archived++
      continue
    }
    try {
      const r = a.kind === 'discard'
        ? await deps.learner.discard(a.id, { actor: 'sweep', reason: a.reason })
        : await deps.learner.setStatus(a.id, 'archived', 'sweep', { reason: a.reason })
      const ok = Boolean(r && r.ok)
      const err = (r as { error?: string } | undefined)?.error
      report.actions.push({ id: a.id, bucket: a.bucket, kind: a.kind, reason: a.reason, ok, ...(ok ? {} : { error: err }) })
      if (a.bucket === 'workspace' && ok) report.workspaces.archived++
      if (a.kind === 'discard' && ok) report.staleDiscarded++
    } catch (e) {
      report.actions.push({ id: a.id, bucket: a.bucket, kind: a.kind, reason: a.reason, ok: false, error: deps.message(e) })
    }
  }

  // 归档与丢弃的候选都不再留在生效/待确认池里。
  const changed = new Set(report.actions.filter((x) => x.ok && (x.kind === 'archive' || x.kind === 'discard')).map((x) => x.id))
  report.tokensAfter = entries.filter((e) => isLive(e) && !changed.has(e.id)).reduce((n, e) => n + e.tokens, 0)

  if (!dry) {
    // 孤儿状态：条目文件被删了（用户删文件 / 同步工具 / 换机器），state 里还留着它的
    // 证据链与计数。留着只会让「自动记忆」的数字对不上列表，而且它永远不会自己消失。
    //
    // **不能拿 catalog 当"文件已删"的依据**：`buildCatalog` 逐条 `catch { continue }`
    // （读不动就跳过），目录被临时占住、网络盘断连、权限抖动都会让某一轮少几条。
    // 而 state 里是证据链与计数（不可重建），误删不可恢复。所以逐个确认文件确实不在。
    let orphans: string[] = []
    try {
      // **不能用 `cachedSync()`**：它在缓存冷的时候返回空 state 并后台刷新 —— 空 entries
      // 等于"一条都不在"，孤儿列表会恒为空（这个清理永远不生效）。读侧用带 1 秒缓存的
      // `read()` 就够，写路径才需要 `readFresh()`。
      const snap = await deps.state.read()
      if (!snap.ok) throw new Error(snap.error)
      const live = new Set(entries.map((e) => e.id))
      for (const id of Object.keys(snap.state.entries)) {
        if (live.has(id)) continue
        if (await deps.noteFileGone(id)) orphans.push(id)
      }
    } catch (e) {
      report.errors.push('orphans: ' + deps.message(e))
      orphans = []
    }

    // **走写锁**：`state.update` 是读-改-整份写回，与并发的写入路径（学习 / 确认 / 维护
    // 自己）叠在一起会互相覆盖 —— 典型症状是刚确认的证据链或新写的墓碑在扫描后消失。
    // 上面的 `markReview` / `setStatus` 各自有锁，只有这一笔漏在外面。
    try {
      const doomed = new Set(orphans)
      const staleIds = new Set(report.actions.filter((a) => a.kind === 'discard' && a.ok).map((a) => a.id))
      const r = await deps.withWriteLock(() => deps.state.update((st) => {
        st.watermarks.lastSweepAt = at
        // 清掉历史 TTL 留下的 `reviewDue` 标记（现已不再产生），避免老数据永远挂着「待复核」。
        for (const entry of Object.values(st.entries)) {
          if (entry.reviewDue !== undefined) delete entry.reviewDue
        }
        for (const id of staleIds) {
          // 已进回收站的候选清掉待确认理由，避免恢复后残留过期说明。
          const e = st.entries[id]
          if (e && e.transitions.at(-1)?.to === 'archived') delete e.pendingReason
        }
        for (const id of doomed) {
          // 锁内再确认一次：算列表到拿锁之间可能有人刚写了这条。
          if (st.entries[id] === undefined) continue
          delete st.entries[id]
          report.orphans.removed++
        }
        return true
      }))
      if (!r.ok) report.errors.push('state: ' + r.error)
    } catch (e) {
      report.errors.push('state: ' + deps.message(e))
    }
  }

  await deps.log({
    at,
    event: 'sweep',
    counts,
    actions: report.actions.length,
    orphans: report.orphans.removed,
    errors: report.errors.length,
  })
  return report
}

/** 每天一次就够：扫描本身很便宜，但它会改状态，跑太勤只会让界面数字乱跳。 */
export const SWEEP_INTERVAL_MS = 24 * 3600_000

export function shouldSweepNow(lastSweepAt: string | undefined, now = Date.now()): boolean {
  if (!lastSweepAt) return true
  const t = Date.parse(lastSweepAt)
  return !Number.isFinite(t) || now - t >= SWEEP_INTERVAL_MS
}

/**
 * 健康度：界面顶部那三行数字。只读，纯统计。
 *
 * `now` 显式传入（默认当前时间）：与 `planSweep` 同一条纪律 —— 纯统计函数不自己看表，
 * 否则测试只能按真实时钟构造数据。
 */
export function healthOf(entries: SweepEntry[], state: { entries: Record<string, { pendingReason?: string }> }, _now = Date.now()) {
  const byLayer: Record<string, { active: number; candidate: number; archived: number; tokens: number }> = {}
  for (const layer of ['session', 'scene', 'workspace', 'global'] as MemoryLayer[]) {
    byLayer[layer] = { active: 0, candidate: 0, archived: 0, tokens: 0 }
  }
  let tokens = 0
  let awaitingReview = 0
  for (const e of entries) {
    const row = byLayer[e.layer]
    if (!row) continue
    if (e.status === 'active' || e.status === 'core' || e.status === 'playbook') {
      row.active++
      row.tokens += e.tokens
      tokens += e.tokens
    } else if (e.status === 'archived' || e.status === 'superseded') row.archived++
    else row.candidate++
    if (state.entries[e.id]?.pendingReason) awaitingReview++
  }
  // 同 slot 多条生效 = 互相矛盾的说法同时进上下文，提示用户处理。
  const liveByKey = new Map<string, string[]>()
  for (const e of entries) {
    if (e.key === '') continue
    if (e.status !== 'active' && e.status !== 'core' && e.status !== 'playbook') continue
    const seen = liveByKey.get(e.key)
    if (seen === undefined) liveByKey.set(e.key, [e.id])
    else seen.push(e.id)
  }
  let conflicts = 0
  for (const ids of liveByKey.values()) if (ids.length > 1) conflicts += ids.length
  // `reviewDue` / `expired` 保留恒 0 字段兼容旧消费者，不再产生非零值。
  return { byLayer, tokens, conflicts, awaitingReview, reviewDue: 0, expired: 0, total: entries.length }
}
