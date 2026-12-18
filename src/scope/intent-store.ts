// 全局意图侧车的读写（`hub/scope-intent.json`）。形状与判定在 ./intent.ts。
//
// 与 `scope-store.ts` 同一条纪律：读走 TTL 缓存、写走 apply 的串行写锁、读坏 = 空表不抛。
// 写路径是例外：写锁内必须 strict read，读坏就拒绝落盘 —— 否则一次读失败之后的
// 「改一处 → 整份写」会把 blocked 意图换成空表，对账可能把用户要求停用的资源重新拉起。
//
// 读坏 = 空表 = "还没有意见"：对账会从运行态反推一条（见 intent.ts 的 planReconcile）。
// 这比"读坏 = 全关"安全：全关会让下次对账把所有服务器停掉。

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { hubPath } from '../hub.js'
import { renameWithRetry } from '../skills/core-util.js'
import { parseVersionedJson, type VersionedSchema } from '../storage-schema.js'
import { normalizeScopeIntent, type ScopeIntent } from './intent.js'

/** 侧车文件名（hub 根，与 `scope-overrides.json` 并排）。 */
export const SCOPE_INTENT_FILE = 'scope-intent.json'

/** 读缓存 TTL：与覆盖表同一量级（界面点一下就回）。 */
const TTL_MS = 300

/** `scope-intent.json` 的版本规格：当前第 1 版；缺 `version` 的旧文件按第 1 版读。 */
const SCOPE_INTENT_SCHEMA: VersionedSchema<ScopeIntent> = {
  currentVersion: 1,
  missingVersion: 1,
  normalize: (doc) => normalizeScopeIntent(doc),
}

/** 意图存储的依赖：侧车文件路径与写锁。 */
export interface IntentStoreDeps {
  withWriteLock<T>(fn: () => Promise<T>): Promise<T>
  message(e: unknown): string
}

/** 意图存储的对外面：读、写、按需重建。 */
export interface IntentStore {
  /** 读整份侧车（TTL 缓存；`force` 跳过缓存）。 */
  read(force?: boolean): Promise<ScopeIntent>
  /** 同步快照（注入 / 守卫用）：还没加载时返回空表并异步预热。 */
  snapshot(): ScopeIntent
  /** 缓存代次：每次加载完成 / 写入都自增（渲染缓存键用）。 */
  revision(): number
  /**
   * 读-改-写（写锁内强制重读）。`mutate` 返回新意图；返回 `undefined` = 放弃写入。
   */
  mutate(mutate: (current: ScopeIntent) => ScopeIntent | undefined): Promise<{ ok: true; intent: ScopeIntent } | { ok: false; error: string }>
  /**
   * 隔离损坏的侧车：解析不了就改名成 `scope-intent.json.corrupt-<时间戳>`，然后按空表继续。
   *
   * 只在用户明确点「修复」时调用；健康的文件什么都不做。空表意味着"还没有意见"，
   * 下一次对账会从运行态反推 —— 调用方必须先把这一点讲清楚，不能静默执行。
   */
  repair(): Promise<{ ok: true; quarantined: string | null } | { ok: false; error: string }>
  /** 丢掉缓存（测试与启动对账用）。 */
  invalidate(): void
}

/** 全局意图侧车（`scope-intent.json`）的读写门面：用户想要什么与运行态分开记。 */
export function createIntentStore(deps: IntentStoreDeps): IntentStore {
  let cache: { at: number; value: ScopeIntent } | null = null
  let warming = false
  let rev = 0

  function file(): string {
    return hubPath(SCOPE_INTENT_FILE)
  }

  function empty(): ScopeIntent {
    return normalizeScopeIntent(undefined)
  }

  async function load(): Promise<ScopeIntent> {
    try {
      const parsed = parseVersionedJson(await readFile(file(), 'utf8'), SCOPE_INTENT_SCHEMA)
      return parsed.ok ? parsed.value : empty()
    } catch {
      return empty()
    }
  }

  /** 写路径专用：只有文件不存在才按空表；读不动 / JSON 坏一律抛，绝不拿空表覆盖。 */
  async function loadForWrite(): Promise<ScopeIntent> {
    let raw: string
    try {
      raw = await readFile(file(), 'utf8')
    } catch (e) {
      if ((e as { code?: string } | null)?.code === 'ENOENT') return empty()
      throw e
    }
    const parsed = parseVersionedJson(raw, SCOPE_INTENT_SCHEMA)
    if (!parsed.ok) throw new Error(parsed.error)
    return parsed.value
  }

  async function read(force = false): Promise<ScopeIntent> {
    if (!force && cache !== null && Date.now() - cache.at < TTL_MS) return cache.value
    const value = await load()
    cache = { at: Date.now(), value }
    rev += 1
    return value
  }

  function snapshot(): ScopeIntent {
    if (cache !== null) return cache.value
    if (!warming) {
      warming = true
      void read().catch(() => {}).finally(() => { warming = false })
    }
    return empty()
  }

  async function persist(next: ScopeIntent): Promise<void> {
    const abs = file()
    await mkdir(dirname(abs), { recursive: true })
    const temp = join(dirname(abs), '.' + randomUUID().slice(0, 8) + '.intent-tmp')
    try {
      await writeFile(temp, JSON.stringify(next, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
      await renameWithRetry(temp, abs)
    } catch (e) {
      await rm(temp, { force: true }).catch(() => undefined)
      throw e
    }
  }

  async function mutate(fn: (current: ScopeIntent) => ScopeIntent | undefined): Promise<{ ok: true; intent: ScopeIntent } | { ok: false; error: string }> {
    return deps.withWriteLock(async () => {
      try {
        const current = await loadForWrite()
        const next = fn(current)
        if (next === undefined) {
          cache = { at: Date.now(), value: current }
          rev += 1
          return { ok: true, intent: current }
        }
        await persist(next)
        cache = { at: Date.now(), value: next }
        rev += 1
        return { ok: true, intent: next }
      } catch (e) {
        return { ok: false, error: deps.message(e) }
      }
    })
  }

  async function repair(): Promise<{ ok: true; quarantined: string | null } | { ok: false; error: string }> {
    return deps.withWriteLock(async () => {
      let raw: string
      try {
        raw = await readFile(file(), 'utf8')
      } catch (e) {
        if ((e as { code?: string } | null)?.code === 'ENOENT') return { ok: true, quarantined: null }
        return { ok: false, error: deps.message(e) }
      }
      const parsed = parseVersionedJson(raw, SCOPE_INTENT_SCHEMA)
      if (parsed.ok) return { ok: true, quarantined: null }
      // 与覆盖表同一条：未来版本原样留着，不隔离也不覆盖。
      if (parsed.code === 'future-version') return { ok: false, error: parsed.error }
      const target = file() + '.corrupt-' + Date.now()
      try {
        await renameWithRetry(file(), target)
      } catch (e) {
        return { ok: false, error: deps.message(e) }
      }
      cache = null
      rev += 1
      return { ok: true, quarantined: target }
    })
  }

  function invalidate(): void {
    cache = null
    rev += 1
  }

  return { read, snapshot, revision: () => rev, mutate, repair, invalidate }
}
