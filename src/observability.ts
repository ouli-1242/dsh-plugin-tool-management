// 结构化日志的公共格式。
//
// 日志是 JSON Lines，一行一条：`ts` / `level` / `code` / `event` / `detail`。
// `code` 从事件名归一化而来（`compat/probe` → `compat.probe`），便于按错误码 / 事件族
// 过滤；`event` 保留原值，旧读者不受影响。

/** 日志级别。 */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

/** 一条结构化日志的形状。 */
export interface StructuredLogEntry {
  ts: string
  level: LogLevel
  code: string
  event: string
  detail?: unknown
}

/**
 * 把事件名归一化成稳定的事件码：分隔符统一成 `.`，去掉其余不合法字符。
 *
 * @param event 事件名（如 `compat/probe`）。
 * @returns 非空事件码；空输入返回 `unknown`。
 */
export function logCodeOf(event: string): string {
  const code = String(event ?? '').trim().replace(/[\\/\s]+/g, '.').replace(/[^A-Za-z0-9._-]/g, '').replace(/\.+/g, '.').replace(/^\.|\.$/g, '')
  return code === '' ? 'unknown' : code
}

/**
 * 序列化一条日志（不含换行）。
 *
 * @param event 事件名。
 * @param detail 附加细节（任意可 JSON 序列化值）。
 * @param level 日志级别，默认 `info`。
 * @param now 时间戳（测试注入用）。
 * @returns 一行 JSON 文本（无尾换行）。
 */
export function formatStructuredLog(
  event: string,
  detail?: unknown,
  level: LogLevel = 'info',
  now: Date = new Date(),
): string {
  const entry: StructuredLogEntry = { ts: now.toISOString(), level, code: logCodeOf(event), event, detail }
  return JSON.stringify(entry)
}
