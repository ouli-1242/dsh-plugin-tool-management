// 存储自检：把运行期最容易静默失败的四类问题显式报出来。
//
//   · 权限：数据目录不可读 / 不可写；
//   · 锁竞争：`.write.lock` 被活进程占着（写操作会等锁）或留着已死进程的旧锁；
//   · 读取失败：侧车文件存在却读不动（权限 / 占用）；
//   · 损坏：侧车文件读得到但解析不了。
//
// 只读：不删旧锁、不改任何文件，只把现况交给调用方（state-doctor / 诊断包）。
// 没装过插件的全新机器（目录或侧车不存在）不算问题 —— 不存在与坏了是两回事。

import { access, constants, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'

/** 参与结构解析的 JSON 侧车清单（诊断包与存储体检共用；`audit.jsonl` 不在其中）。 */
export const STORAGE_JSON_SIDECARS = [
  'memories-index.json', 'mcp-disabled-tools.json', 'tool-table.json',
  'scope-overrides.json', 'scope-intent.json',
  'inject-settings.json', 'scene-settings.json', 'slash-settings.json', 'sidebar-settings.json',
  'mcp-notes.json', 'mcp-settings.json', 'mcp-known-tools.json',
  'subagents-index.json', 'skills-state.json', 'mount.json',
] as const

/** 存储自检的问题码（与诊断包 / 界面展示口径共用）。 */
export type StorageIssueCode =
  | 'hub.not-directory'
  | 'hub.permission'
  | 'lock.invalid'
  | 'lock.stale'
  | 'lock.contended'
  | 'sidecar.unreadable'
  | 'sidecar.corrupt'

/** 一条存储自检问题。`path` 只给 hub 内相对路径或绝对目录，不带文件正文。 */
export interface StorageIssue {
  code: StorageIssueCode
  path: string
  detail: string
  pid?: number
}

/** 存储自检的依赖。 */
export interface StorageHealthOptions {
  /** hub 根目录（`<DSH_HOME>/tool-management`）。 */
  hubDir: string
  /** 要检查可读性与 JSON 结构的侧车文件名（相对 hub 根）。 */
  sidecars: readonly string[]
  /** 跨进程写锁文件名，默认 `.write.lock`。 */
  lockFile?: string
  /** 进程存活探测（测试可注入）；默认用 `process.kill(pid, 0)`，`EPERM` 也算活着。 */
  pidAlive?: (pid: number) => boolean
}

const errorText = (error: unknown): string => {
  const code = (error as { code?: unknown } | null)?.code
  const message = (error as { message?: unknown } | null)?.message
  if (typeof code === 'string' && code !== '') return code
  return typeof message === 'string' && message !== '' ? message : String(error)
}

/** 进程是否仍在运行：`EPERM` 表示存在但没权限发信号，按活着算。 */
export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as { code?: string } | null)?.code === 'EPERM'
  }
}

interface LockDocument {
  pid: number
  at: number
  token: string
}

function parseLock(raw: string): LockDocument | null {
  try {
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, '')) as Partial<LockDocument>
    if (typeof parsed.pid !== 'number' || !Number.isInteger(parsed.pid) || parsed.pid <= 0) return null
    if (typeof parsed.at !== 'number' || !Number.isFinite(parsed.at)) return null
    if (typeof parsed.token !== 'string' || parsed.token === '') return null
    return { pid: parsed.pid, at: parsed.at, token: parsed.token }
  } catch {
    return null
  }
}

/**
 * 检查 hub 目录、写锁与侧车文件的可读性 / 结构。
 *
 * 顺序固定：目录 → 锁 → 侧车。目录不存在（全新安装）直接返回空数组；目录读写权限任一缺失
 * 只报一条目录级问题，不把每个侧车重复报成不可读。
 *
 * @param options 见 {@link StorageHealthOptions}。
 * @returns 发现的问题；空数组 = 没发现问题。
 */
export async function inspectStorageHealth(options: StorageHealthOptions): Promise<StorageIssue[]> {
  const issues: StorageIssue[] = []
  let hubStat: Awaited<ReturnType<typeof stat>>
  try {
    hubStat = await stat(options.hubDir)
  } catch (error) {
    if ((error as { code?: string } | null)?.code === 'ENOENT') return issues
    issues.push({ code: 'hub.permission', path: '.', detail: errorText(error) })
    return issues
  }
  if (!hubStat.isDirectory()) {
    issues.push({ code: 'hub.not-directory', path: '.', detail: 'hub 路径不是目录' })
    return issues
  }
  try {
    await access(options.hubDir, constants.R_OK | constants.W_OK)
  } catch (error) {
    issues.push({ code: 'hub.permission', path: '.', detail: errorText(error) })
    return issues
  }

  const lockPath = join(options.hubDir, options.lockFile ?? '.write.lock')
  try {
    const raw = await readFile(lockPath, 'utf8')
    const lock = parseLock(raw)
    if (lock === null) {
      issues.push({ code: 'lock.invalid', path: options.lockFile ?? '.write.lock', detail: '锁文件内容无法解析' })
    } else {
      const alive = (options.pidAlive ?? isProcessAlive)(lock.pid)
      if (alive) {
        issues.push({
          code: 'lock.contended',
          path: options.lockFile ?? '.write.lock',
          detail: `另一个进程（pid ${lock.pid}）正持有写锁`,
          pid: lock.pid,
        })
      } else {
        issues.push({
          code: 'lock.stale',
          path: options.lockFile ?? '.write.lock',
          detail: `锁属于已退出的进程（pid ${lock.pid}），下次写入会清掉`,
          pid: lock.pid,
        })
      }
    }
  } catch (error) {
    if ((error as { code?: string } | null)?.code !== 'ENOENT') {
      issues.push({ code: 'lock.invalid', path: options.lockFile ?? '.write.lock', detail: errorText(error) })
    }
  }

  for (const name of options.sidecars) {
    let raw: string
    try {
      raw = await readFile(join(options.hubDir, name), 'utf8')
    } catch (error) {
      if ((error as { code?: string } | null)?.code === 'ENOENT') continue
      issues.push({ code: 'sidecar.unreadable', path: name, detail: errorText(error) })
      continue
    }
    try {
      JSON.parse(raw.replace(/^\uFEFF/, ''))
    } catch (error) {
      issues.push({ code: 'sidecar.corrupt', path: name, detail: errorText(error) })
    }
  }
  return issues
}
