// 工具表默认关停名单的版本与增量迁移。
//
// 旧侧车 / 方案 / 作用域名单没有版本标记：新工具加入 DEFAULT_HIDDEN_TOOLS 后，
// 旧名单不会自动包含它。读取旧数据时按版本补一次并记下版本；之后用户显式打开
// （从名单里移除）不再被补回。

/** 当前默认关停名单的版本；缺版本标记的旧数据按 1 处理。 */
export const TOOL_TABLE_DEFAULTS_VERSION = 2

/** 旧数据之后新加入默认关停名单的工具。 */
export const ADDED_DEFAULT_HIDDEN_TOOLS: readonly string[] = Object.freeze(['linkage_manager'])

/**
 * 按版本把新增的默认关停工具补进一份名单。
 *
 * @param list 已存盘的关停名单。
 * @param version 该数据记录的默认名单版本；缺省或低于当前版本才补。
 * @returns 补齐后的新数组与是否发生变化；已达到当前版本时原样返回副本。
 */
export function migrateHiddenDefaults(list: readonly string[], version: unknown): { list: string[]; changed: boolean } {
  const current = typeof version === 'number' && version >= TOOL_TABLE_DEFAULTS_VERSION
  if (current) return { list: list.slice(), changed: false }
  const out = list.slice()
  let changed = false
  for (const name of ADDED_DEFAULT_HIDDEN_TOOLS) {
    if (!out.includes(name)) {
      out.push(name)
      changed = true
    }
  }
  return { list: out, changed }
}
