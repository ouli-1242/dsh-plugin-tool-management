// 自主记忆的类型词表与旧数据映射。
//
// 只有这四类有资格跨会话驻留；类型不再决定保质期（长期记忆不设 TTL），而是决定
// 「这条是用户画像、协作规则、项目约束还是外部入口」——Dream 按这个语义判断合并、改写与清理。
//
// 旧版四类（preference / fact / correction / procedure）只出现在历史文件的 `auto_kind`
// 与调用方兼容参数里，读取时统一映射成新四类，不再原样写回。

export type MemoryType = 'user' | 'feedback' | 'project' | 'reference'

export const MEMORY_TYPES: readonly MemoryType[] = ['user', 'feedback', 'project', 'reference']

/** 旧 `kind` 值 → 新四类。认不出的值返回 `undefined`，由调用方走 `inferKind` 或兜底。 */
export function normalizeMemoryType(raw: unknown): MemoryType | undefined {
  const s = typeof raw === 'string' ? raw.trim() : ''
  if (s === 'user' || s === 'feedback' || s === 'project' || s === 'reference') return s
  if (s === 'preference') return 'user'
  if (s === 'procedure' || s === 'correction') return 'feedback'
  if (s === 'fact') return 'project'
  return undefined
}

/** 旧四类字面量（历史 `kind` 入参兼容用）。 */
export type LegacyAutoKind = 'preference' | 'fact' | 'correction' | 'procedure'
