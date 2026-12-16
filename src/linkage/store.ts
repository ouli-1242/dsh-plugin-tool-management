// 联动规则侧车（`hub/linkage.json`）的读写。
//
// 与 scope/store.ts 同一条纪律：读走短 TTL 缓存、写走 apply 的串行写锁 + 原子落盘；
// 读坏按空表（开关照常可用，只是没有联动），写路径读坏拒绝覆盖。

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { hubPath } from '../hub.js'
import { renameWithRetry } from '../skills/core-util.js'
import { EMPTY_LINKAGE_STATE, normalizeLinkageState, type LinkageState } from './rules.js'

/** 侧车文件名（hub 根）。 */
export const LINKAGE_FILE = 'linkage.json'

/** 读缓存 TTL：拨开关 / 进场景时读一次，足够新鲜又不必每次事件都读盘。 */
const TTL_MS = 300

/** 联动规则存储的依赖。 */
export interface LinkageStoreDeps {
  /** apply 的串行写锁：与其余侧车共用同一条队列。 */
  withWriteLock<T>(fn: () => Promise<T>): Promise<T>
  /** 错误转人话。 */
  message(e: unknown): string
}

/** 联动规则存储的对外面。 */
export interface LinkageStore {
  /** 读整份侧车（TTL 缓存；`force` 跳过缓存）。读不到 / 读坏 = 空表。 */
  read(force?: boolean): Promise<LinkageState>
  /**
   * 改整份侧车：在写锁里严格重读 → 改 → 原子写回。
   *
   * 回调返回原引用表示无改动（不写盘）；回调抛错则把错误转成 `{ok:false}` 且不写盘。
   */
  mutate(fn: (current: LinkageState) => LinkageState): Promise<{ ok: true; state: LinkageState } | { ok: false; error: string }>
}

/** 联动规则侧车（`hub/linkage.json`）的读写门面。 */
export function createLinkageStore(deps: LinkageStoreDeps): LinkageStore {
  let cache: { at: number; value: LinkageState } | null = null

  function file(): string {
    return hubPath(LINKAGE_FILE)
  }

  async function load(): Promise<LinkageState> {
    try {
      return normalizeLinkageState(JSON.parse(await readFile(file(), 'utf8')))
    } catch {
      return EMPTY_LINKAGE_STATE
    }
  }

  async function read(force = false): Promise<LinkageState> {
    if (!force && cache !== null && Date.now() - cache.at < TTL_MS) return cache.value
    const value = await load()
    cache = { at: Date.now(), value }
    return value
  }

  async function readStrict(): Promise<LinkageState> {
    const raw = await readFile(file(), 'utf8').catch((e: unknown) => {
      if ((e as { code?: string } | null)?.code === 'ENOENT') return null
      throw e
    })
    if (raw === null) return EMPTY_LINKAGE_STATE
    return normalizeLinkageState(JSON.parse(raw))
  }

  async function persist(next: LinkageState): Promise<void> {
    const abs = file()
    await mkdir(dirname(abs), { recursive: true })
    const temp = join(dirname(abs), '.' + randomUUID().slice(0, 8) + '.linkage-tmp')
    try {
      await writeFile(temp, JSON.stringify(next, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
      await renameWithRetry(temp, abs)
    } catch (e) {
      await rm(temp, { force: true }).catch(() => undefined)
      throw e
    }
  }

  async function mutate(fn: (current: LinkageState) => LinkageState): Promise<{ ok: true; state: LinkageState } | { ok: false; error: string }> {
    return deps.withWriteLock(async () => {
      try {
        const current = await readStrict()
        const raw = fn(current)
        if (raw === current) return { ok: true, state: current }
        const next = normalizeLinkageState(raw)
        await persist(next)
        cache = { at: Date.now(), value: next }
        return { ok: true, state: next }
      } catch (e) {
        return { ok: false, error: deps.message(e) }
      }
    })
  }

  return { read, mutate }
}
