// 两层串行写锁：进程内排队 + hub 文件锁，支持同一条异步调用链重入。
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHubFileLock } from '../hub-lock.js'

/** 并发的 hub 写操作统一经过这把锁：进程内排队，跨进程靠文件锁。 */
export interface WriteLock {
  withWriteLock<T>(fn: () => Promise<T>): Promise<T>
}

/**
 * 创建写锁。
 * 
 * @param lockPath hub 文件锁路径
 */
export function createWriteLock(lockPath: string): WriteLock {
// 两层串行：`writeChain` 管同一进程内的排队；`hubLock` 管 web / desktop 两个进程
// 共用同一个 `$DSH_HOME` 时的整份读-改-写。只保留前者会让后写的整份覆盖先写的
// （停用表丢掉一条 = 已停用的 MCP 工具重新可调用）。
const hubLock = createHubFileLock(lockPath)
let writeChain: Promise<void> = Promise.resolve()
/**
 * 「本条异步调用链已经持有写锁」的标记。
 *
 * 为什么必须可重入：锁内确实会回调别的域 —— MCP 改名 / 删台在锁内调
 * `memoriesService.patchIndex` 同步场景档案，而记忆域自己也取锁。没有这个标记，
 * 那条 op 会排在**自己**后面：不是报错，是永远不返回。
 *
 * 用 `AsyncLocalStorage` 而不是一个布尔：多个请求并发共用同一个进程，布尔会让后到的
 * 请求误以为自己也持锁，直接跳过排队。
 *
 * ⚠️ 由此派生的**游离任务**（在临界区里 `void` 起、活过外层临界区）也会被算作"已持锁"，
 * 这类任务不得写 hub；现有调用点没有这种形状。
 */
const writeLockScope = new AsyncLocalStorage<true>()
function withWriteLock<T>(fn: () => Promise<T>): Promise<T> {
  if (writeLockScope.getStore() === true) return fn()
  const enter = (): Promise<T> => writeLockScope.run(true, fn)
  const run = writeChain.then(() => hubLock.run(enter), () => hubLock.run(enter))
  writeChain = run.then(() => undefined, () => undefined)
  return run
}
  return { withWriteLock }
}
