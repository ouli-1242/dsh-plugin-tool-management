// 带版本号的侧车文档：显式迁移、未来版本拒读与失败回滚。
//
// 侧车文件的形状会随插件演进（字段增删、语义调整）。读侧不能把「不认识的版本」当成
// 普通脏数据夹一遍再写回去 —— 那会把新版本独有的字段静默抹掉。这里把版本检查与逐级
// 迁移收口成一处：旧版本按注册的步骤升到当前版本；比当前版本新的文档直接拒绝；迁移
// 中途抛错就放弃这一份输入，不把半截结果交给调用方。
//
// 文件迁移额外留一步可回滚的写：先备份原文，再原子写入迁移后的内容；写入失败就把原文
// 放回去。默认写实现用临时文件 + rename，原文件在 rename 成功前不会被动到。

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { renameWithRetry } from './skills/core-util.js'

/** 版本迁移失败的原因码。 */
export type SchemaIssueCode =
  | 'not-json'
  | 'not-object'
  | 'invalid-version'
  | 'future-version'
  | 'unsupported-version'
  | 'migration-failed'

/** 解析版本化文档的结果：成功带规范化后的值与来源版本，失败只给原因。 */
export type VersionedParseResult<T> =
  | { ok: true; value: T; fromVersion: number; migrated: boolean }
  | { ok: false; code: SchemaIssueCode; error: string }

/** 一份侧车文档的版本与迁移规格。 */
export interface VersionedSchema<T> {
  /** 当前代码理解的最高版本。 */
  currentVersion: number
  /** 文档里没有 `version` 字段时按哪一版解释（旧文件缺字段用）。默认 1。 */
  missingVersion?: number
  /** 按来源版本登记的迁移步骤：键 = 来源版本，返回下一版文档。 */
  migrations?: Readonly<Record<number, (doc: Record<string, unknown>) => Record<string, unknown>>>
  /** 把已是当前版本的文档夹成调用方要的形状；抛错会按迁移失败处理。 */
  normalize(doc: Record<string, unknown>): T
}

const errorMessage = (error: unknown): string => String((error as { message?: unknown } | null)?.message ?? error)

/**
 * 把已解析的 JSON 文档按规格迁移到当前版本并规范化。
 *
 * @param parsed JSON.parse 的结果。
 * @param schema 版本与迁移规格。
 * @returns 成功时 `fromVersion` 是原文档版本、`migrated` 表示是否真的走过迁移；
 *   失败时 `code` 区分坏 JSON / 未来版本 / 找不到迁移步骤 / 迁移本身抛错。
 */
export function migrateVersionedDocument<T>(parsed: unknown, schema: VersionedSchema<T>): VersionedParseResult<T> {
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, code: 'not-object', error: '文档不是 JSON 对象' }
  }
  const doc = parsed as Record<string, unknown>
  const rawVersion = doc.version
  if (rawVersion !== undefined && (typeof rawVersion !== 'number' || !Number.isInteger(rawVersion) || rawVersion < 0)) {
    return { ok: false, code: 'invalid-version', error: '文档的 version 字段不是非负整数' }
  }
  const version = rawVersion === undefined ? (schema.missingVersion ?? 1) : rawVersion
  if (version > schema.currentVersion) {
    return {
      ok: false,
      code: 'future-version',
      error: `文档版本 ${version} 高于当前支持的 ${schema.currentVersion}：拒绝按旧格式解读或覆盖`,
    }
  }
  const fromVersion = version
  let current = doc
  let v = version
  try {
    while (v < schema.currentVersion) {
      const step = schema.migrations?.[v]
      if (step === undefined) {
        return { ok: false, code: 'unsupported-version', error: `缺少版本 ${v} → ${v + 1} 的迁移步骤` }
      }
      const next = step(current)
      if (next === null || typeof next !== 'object' || Array.isArray(next)) {
        return { ok: false, code: 'migration-failed', error: `版本 ${v} → ${v + 1} 的迁移没有返回对象` }
      }
      current = next
      v += 1
    }
    return { ok: true, value: schema.normalize(current), fromVersion, migrated: fromVersion !== schema.currentVersion }
  } catch (error) {
    return { ok: false, code: 'migration-failed', error: errorMessage(error) }
  }
}

/**
 * 解析一段侧车 JSON 文本：去掉 BOM 后 JSON.parse，再交给 {@link migrateVersionedDocument}。
 *
 * @param raw 文件原文。
 * @param schema 版本与迁移规格。
 */
export function parseVersionedJson<T>(raw: string, schema: VersionedSchema<T>): VersionedParseResult<T> {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ''))
  } catch (error) {
    return { ok: false, code: 'not-json', error: errorMessage(error) }
  }
  return migrateVersionedDocument(parsed, schema)
}

/** 文件迁移结果：缺失文件也算成功（没有要迁的），`rollback` 标明写失败后的恢复情况。 */
export type VersionedFileResult<T> =
  | { ok: true; changed: false; missing?: boolean; value?: T }
  | { ok: true; changed: true; value: T; fromVersion: number; backupPath: string | null }
  | { ok: false; code: SchemaIssueCode | 'read-failed' | 'write-failed'; error: string; rollback?: 'restored' | 'failed' | 'not-attempted' }

/** 文件迁移要用的写入函数：默认走临时文件 + rename。 */
export type VersionedFileWriter = (path: string, content: string, options: { mode?: number }) => Promise<void>

/** 默认原子写：同目录临时文件 + rename（Windows 上瞬时占用由 renameWithRetry 重试）。 */
async function writeAtomically(path: string, content: string, options: { mode?: number } = {}): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temp = join(dirname(path), `.${basename(path)}.schema-${randomUUID().slice(0, 8)}.tmp`)
  try {
    await writeFile(temp, content, { encoding: 'utf8', ...(options.mode === undefined ? {} : { mode: options.mode }) })
    await renameWithRetry(temp, path)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined)
    throw error
  }
}

/**
 * 把一份侧车文件迁移到当前版本并落盘；已经是当前版本时不动文件。
 *
 * 流程：读原文 → 版本化解析 → 需要迁移时先把原文写到 `<path>.pre-migrate.bak` → 写入
 * 迁移后的文本 → 成功后删备份。任何一步写失败都尝试把原文写回并清掉备份；`rollback`
 * 如实报告放回是否成功（读侧调用方据此决定要不要告警）。
 *
 * @param path 侧车文件绝对路径。
 * @param schema 版本与迁移规格。
 * @param options `mode` 落盘权限；`write` 可替换写实现（测试注入失败用）。
 * @returns 迁移前后的版本、是否改动、写失败时的回滚结论。
 */
export async function migrateSidecarFile<T>(
  path: string,
  schema: VersionedSchema<T>,
  options: { mode?: number; write?: VersionedFileWriter } = {},
): Promise<VersionedFileResult<T>> {
  let raw: string
  try {
    raw = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as { code?: string } | null)?.code === 'ENOENT') return { ok: true, changed: false, missing: true }
    return { ok: false, code: 'read-failed', error: errorMessage(error) }
  }
  const parsed = parseVersionedJson<T>(raw, schema)
  if (!parsed.ok) return { ok: false, code: parsed.code, error: parsed.error }
  if (!parsed.migrated) return { ok: true, changed: false, value: parsed.value }

  const writer = options.write ?? writeAtomically
  const backupPath = path + '.pre-migrate.bak'
  const migratedText = JSON.stringify(parsed.value, null, 2) + '\n'
  try {
    await writer(backupPath, raw, { mode: options.mode })
  } catch (error) {
    return { ok: false, code: 'write-failed', error: '写入迁移备份失败：' + errorMessage(error), rollback: 'not-attempted' }
  }
  try {
    await writer(path, migratedText, { mode: options.mode })
  } catch (error) {
    let rollback: 'restored' | 'failed' = 'failed'
    try {
      await writer(path, raw, { mode: options.mode })
      rollback = 'restored'
    } catch { /* 原文放不回去也要把失败如实报出去 */ }
    await rm(backupPath, { force: true }).catch(() => undefined)
    return { ok: false, code: 'write-failed', error: errorMessage(error), rollback }
  }
  await rm(backupPath, { force: true }).catch(() => undefined)
  return { ok: true, changed: true, value: parsed.value, fromVersion: parsed.fromVersion, backupPath: null }
}
