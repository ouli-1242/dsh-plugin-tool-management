// 通用侧车 JSON 读写：普通读容错返回 null，严格读区分缺失 / 不可读 / 解析失败。
import { readFile } from 'node:fs/promises'
import { writeFileAtomically } from '../memories/index-io.js'
import type { JsonFileRead } from '../mcp/disabled-tools.js'

/** 侧车 JSON 读写依赖的错误消息格式化。 */
export interface JsonFilesDeps {
  message(e: unknown): string
}

/** 侧车 JSON 读写面。 */
export interface JsonFiles {
  readJsonFile(abs: string): Promise<any>
  readJsonFileStrict(abs: string): Promise<JsonFileRead>
  writeJsonFile(abs: string, data: any): Promise<void>
}

/** 创建侧车 JSON 读写函数。 */
export function createJsonFiles(deps: JsonFilesDeps): JsonFiles {
  const { message } = deps
// 侧车读写统一按 0600 原子落盘，避免半写文件被读成损坏。
async function readJsonFile(abs: string): Promise<any> {
  try { return JSON.parse(await readFile(abs, 'utf8')) } catch (e) { return null }
}
/**
 * 严格读：把「文件不在」与「读不出来 / 解析不了」分开。
 *
 * 停用表是安全控制，不能沿用 readJsonFile 的「异常 = null = 空表」。这里不调
 * ensurePaths —— 侧车落点走 resolveDshHome，与补丁路径推导无关。
 */
async function readJsonFileStrict(abs: string): Promise<JsonFileRead> {
  let text: string
  try {
    text = await readFile(abs, 'utf8')
  } catch (e) {
    if (String((e as { code?: string })?.code || '') === 'ENOENT') return { status: 'missing' }
    return { status: 'unreadable', error: message(e) }
  }
  try {
    // Windows 编辑器可能在开头写 BOM；它不是结构错误，先去掉再解析。
    return { status: 'ok', value: JSON.parse(text.replace(/^\uFEFF/, '')) }
  } catch (e) {
    return { status: 'corrupt', error: message(e) }
  }
}
async function writeJsonFile(abs: string, data: any): Promise<void> {
  // 侧车是插件私有配置（备注 / 设置 / 停用表 / 工具表 / 令牌相关状态），
  // POSIX 上按 0600 落盘；Windows 的 mode 语义不生效，无需特判。
  await writeFileAtomically(abs, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 })
}
  return { readJsonFile, readJsonFileStrict, writeJsonFile }
}
