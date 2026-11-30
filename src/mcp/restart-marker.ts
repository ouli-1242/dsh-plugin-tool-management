// MCP 重启做了一半的状态标记。
//
// 为什么必须有它：`mcpm-restart` 是**两段写**——阶段 1 强制停用并落盘，等 loader 反映
// （最多 ~11s），阶段 2 再按重启前的状态写回。补丁里阶段 1 落下的 `disabled: true` 与
// 「用户主动停用」**完全同形**：同一行内容、同一份文件、同一个生效值。于是进程在这 ~11s
// 里被杀（崩溃 / 断电 / 用户手动重启 DSH），那个服务器就永远停在停用态，而没有任何代码、
// 任何界面能把它与「用户自己关的」区分开 —— 用户看到的是「重启了一下，服务器再也回不来」。
//
// 标记只回答一个问题：**这次重启有没有干完**。它记 server/level/phase/at/pid/bootId
// 与 wasDisabled：
//   · server / level  哪个 id、哪张补丁
//   · phase   1 = 已强制停用、等 loader；2 = 正在写回；3 = 已写回
//   · at      哪个时刻
//   · pid     写下这个标记的进程 —— 它**还活着就什么都不做**（重启可能还在正常跑）
//   · bootId  插件的本次启动 id，用于识别「同一轮启动内的重放」
//   · wasDisabled  强制停用**之前**的生效值 —— 收尾只需要把这一个布尔写回去
//
// 为什么只存这一个布尔、不存完整状态：恢复要动的是"这台服务器重启前是开是关"，
// 而这正是阶段 1 唯一抹掉的信息。从补丁备份反推会在「阶段 1 没写成 / 备份停在更早状态」
// 时读到错误的旧值（用户主动停用的服务器被恢复成启用）；阶段 1 之前记下这一个值，
// 收尾就有确定答案，不再依赖备份的时间顺序。其余状态照旧重新读。

import { readFileSync } from 'node:fs'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { writeFileAtomically } from '../memories/index-io.js'
import { hubPath } from '../hub.js'

/** 标记文件名（hub 根）。 */
export const MCP_RESTART_STATE_FILE = 'mcp-restart-state.json'

/** 重启三阶段：已强制停用等 loader、正在写回、已写回。 */
export type McpRestartPhase = 1 | 2 | 3

/** 重启标记：停用 → 等 loader → 写回的三阶段进度，跨进程可续。 */
export interface McpRestartMarker {
  v: 1
  /** 卡住的那个补丁条目 id。 */
  server: string
  /** global / project —— 决定动哪张补丁。 */
  level: 'global' | 'project'
  phase: McpRestartPhase
  /** 写下这个标记的毫秒时间戳。 */
  at: number
  /** 写下这个标记的进程 pid。 */
  pid: number
  /** 插件本次启动的 id（同 index.ts 的 BOOT_ID）。 */
  bootId: string
  /** 强制停用之前的生效停用值；老标记没有这一栏，收尾退回按补丁备份反推。 */
  wasDisabled?: boolean
}

/** 标记文件绝对路径。 */
export function mcpRestartMarkerPath(): string {
  return hubPath(MCP_RESTART_STATE_FILE)
}

/**
 * 写标记（**原子写**）。返回是否写成。
 *
 * 阶段 1 之前写失败必须让调用方**取消重启**：没有标记，阶段 1 留下的强制停用与
 * 用户主动停用完全同形，崩溃后没人能收尾。阶段 2 的标记只是进度更新，写失败只 warn。
 */
export async function writeMcpRestartMarker(marker: Omit<McpRestartMarker, 'v' | 'at'>): Promise<boolean> {
  try {
    const path = mcpRestartMarkerPath()
    await mkdir(dirname(path), { recursive: true })
    await writeFileAtomically(
      path,
      JSON.stringify({ v: 1, at: Date.now(), ...marker } satisfies McpRestartMarker, null, 2),
    )
    return true
  } catch (e) {
    console.warn(
      `[dsh-plugin-tool-management] MCP 重启标记写入失败（进程若中断将无法自动收尾）：`
      + `${String((e as Error)?.message ?? e)}`,
    )
    return false
  }
}

/** 读标记；不存在 / 读不出 / 形状不对 → `null`（一律不猜）。 */
export async function readMcpRestartMarker(): Promise<McpRestartMarker | null> {
  try {
    const obj = JSON.parse(await readFile(mcpRestartMarkerPath(), 'utf8')) as Partial<McpRestartMarker>
    if (!obj || typeof obj !== 'object') return null
    if (typeof obj.server !== 'string' || obj.server === '') return null
    const level = obj.level === 'project' ? 'project' : 'global'
    const phase = obj.phase === 2 || obj.phase === 3 ? obj.phase : 1
    return {
      v: 1,
      server: obj.server,
      level,
      phase,
      at: Number.isFinite(obj.at) ? Number(obj.at) : 0,
      pid: Number.isFinite(obj.pid) ? Number(obj.pid) : 0,
      bootId: typeof obj.bootId === 'string' ? obj.bootId : '',
      ...(typeof obj.wasDisabled === 'boolean' ? { wasDisabled: obj.wasDisabled } : {}),
    }
  } catch { return null }
}

/** 同步版：探测链（state-doctor、守卫 probe）里不能 await。读不到就当作没有。 */
export function hasMcpRestartMarker(): boolean {
  try {
    readFileSync(mcpRestartMarkerPath(), 'utf8')
    return true
  } catch { return false }
}

/** 清掉标记（重启正常跑完之后）。不存在就算了。 */
export async function clearMcpRestartMarker(): Promise<void> {
  await rm(mcpRestartMarkerPath(), { force: true }).catch(() => undefined)
}

/**
 * 进程是否**可能**还活着（同机）。与 `hub-lock.ts` 里那把锁的判定方向相反（那边把非法
 * pid 当没活，因为要允许抢锁），两处不能合并成一份实现。
 *
 * `pid <= 0`（老标记 / 读不出来）按**活着**处理 —— 那种情况下自动恢复才是最危险的分支
 * （可能在一次正常的重启中途插进去改补丁）。宁可漏一次自动恢复（用户手动重启即可），
 * 也不要在一个未知进程可能正持有写锁时动它的文件。
 */
export function pidLikelyAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return true
  try { process.kill(pid, 0); return true } catch (e) {
    const code = (e as NodeJS.ErrnoException)?.code
    // EPERM = 进程存在但不在同一个用户下 → 活着；ESRCH = 真的没有。
    return code === 'EPERM'
  }
}

