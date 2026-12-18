// 记忆条目的磁盘定位、根内断言与规则文件序列化。
//
// 定位以 bundle 优先、根层（`group === ''`）没有 bundle：一级目录恒为场景。
// 写前经 realpath 断言拦住指向根外的目录链接；序列化只改 frontmatter 中需要动的字段。

import { copyFile, lstat, mkdir, readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { newTrashId } from '../hub.js'
import { isInsideRootResolved } from '../paths.js'
import { parseSkillDoc, rewriteFrontmatterFields, yamlFieldLines } from '../skills/core.js'
import {
  bundleDocName, fail, isValidGroupPath, isValidGroupSegment, LEGACY_BUNDLE_DOC, MEMORIES_TRASH_DIR,
} from './constants.js'
import { readIndex, writeFileAtomically } from './index-io.js'
import type { Rule } from './memories-types.js'
import { deriveFromDoc, projectRule, type DiscoveredEntry, type ParsedSkillDoc } from './snapshot.js'

/** 规则文件层：定位、根内断言、投影构建、序列化与回收站复制。 */
export function createRuleFiles(deps: { stateDir: string; memoriesRoot: string }) {
  const { stateDir, memoriesRoot } = deps

  // ── 定位 / 解析 id ──────────────────────────────────────────────────────

  /** id = "<group>/<name>"；group 可含 '/'（多层），根下规则允许 group 为空。 */
  function parseId(id: string): { group: string; name: string } | null {
    if (typeof id !== 'string' || id === '' || id.startsWith('/') || id.endsWith('/')) return null
    const idx = id.lastIndexOf('/')
    const group = idx >= 0 ? id.slice(0, idx) : ''
    const name = idx >= 0 ? id.slice(idx + 1) : id
    if (!name || !isValidGroupSegment(name)) return null
    if (group && !isValidGroupPath(group)) return null
    return { group, name }
  }

  /**
   * 磁盘定位（bundle 优先）。返回规则文件与条目路径。
   * 根层（`group === ''`）**没有 bundle**：一级目录恒为场景（见 discover 的注释），
   * 否则 `memories/1/1.md`（场景 1 的 flat 记忆 1）会被这里读成根层 bundle「1」，
   * 与列表/注入两端不一致（编辑、删除都会落到错误的文件上）。
   */
  async function locateRule(group: string, name: string): Promise<DiscoveredEntry | null> {
    if (group !== '') {
      const bundleDir = join(memoriesRoot, group, name)
      for (const candidate of [bundleDocName(name), LEGACY_BUNDLE_DOC]) {
        const bundleDoc = join(bundleDir, candidate)
        try {
          const st = await lstat(bundleDoc)
          if (st.isFile() && !st.isSymbolicLink()) {
            return { id: group ? `${group}/${name}` : name, group, name, kind: 'bundle', docPath: bundleDoc, entryPath: bundleDir }
          }
        } catch { /* 该候选名不存在 → 试下一个 */ }
      }
    }
    const flatPath = join(memoriesRoot, group, name + '.md')
    try {
      const st = await lstat(flatPath)
      if (st.isFile() && !st.isSymbolicLink()) {
        return { id: group ? `${group}/${name}` : name, group, name, kind: 'flat', docPath: flatPath, entryPath: flatPath }
      }
    } catch { /* 非 flat */ }
    return null
  }

  /**
   * 写入 / 删除前的根内断言（realpath 口径）。
   *
   * 为什么 `parseId` 还不够：它挡住了 `..` 与分隔符，但**中间目录可以是符号链接** ——
   * `<root>/办公` 若是指向别处的链接，`join(root, '办公', 'x.md')` 看着在根内，
   * 实际会落到链接目标里（`lstat` 只看末级，发现不了）。发现侧已经不跟随链接，
   * 这里是第二道：直接调 op 的调用方（模型工具、HTTP）绕过发现也拦得住。
   * @returns 在根内返回 `null`，否则返回可直接交给调用方的失败对象。
   */
  async function refuseOutsideRoot(target: string): Promise<{ ok: false; error: string; code: string } | null> {
    if (await isInsideRootResolved(memoriesRoot, target)) return null
    return fail('error.rules.outsideRoot', `拒绝操作：解析后的落点不在记忆根目录内（可能存在指向根外的目录链接）：${target}`)
  }

  /** 写操作后构建单条投影（不依赖快照，避免全量重扫）。 */
  async function buildProjected(id: string): Promise<Rule | null> {
    const parts = parseId(id)
    if (!parts) return null
    const entry = await locateRule(parts.group, parts.name)
    if (!entry) return null
    try {
      const text = await readFile(entry.docPath, 'utf8')
      const doc = parseSkillDoc(text) as ParsedSkillDoc
      const derived = deriveFromDoc(entry, doc)
      const index = await readIndex(stateDir)
      return projectRule(entry, derived, index.rules[id])
    } catch {
      return null
    }
  }

  // ── 规则文件序列化 ──────────────────────────────────────────────────────

  function serializeRuleFile(fields: Record<string, string | boolean>, body: string): string {
    const lines: string[] = ['---']
    for (const [key, value] of Object.entries(fields)) lines.push(...yamlFieldLines(key, value))
    lines.push('---', '')
    return lines.join('\n') + String(body ?? '')
  }

  /**
   * update 时重写文件：只替换 name 的取值行，其余字段、嵌套、注释与顺序逐字保留。
   * 盘上残留的旧 `description:` 行**不主动删**：记忆文件是用户资产，读侧已忽略它。
   */
  function serializeUpdatedFile(text: string, newName: string, body: string): string {
    return rewriteFrontmatterFields(text, { name: newName }, body)
  }

  // ── 回收站复制与附件列举 ────────────────────────────────────────────────

  /**
   * 把条目原件复制进 memories 回收站并写 manifest，返回 trashId。只复制、不删除：
   * 原件的 rm 由调用方在复制成功后执行 —— 先有副本才允许删，rm 永远不会销毁唯一数据。
   * manifest 先于原件删除落盘：中途崩溃最坏留下「原件还在 + 一份完整回收站副本」，
   * 不会出现「有文件没清单」的损坏条目。
   */
  async function copyIntoMemoriesTrash(located: DiscoveredEntry, group: string, name: string): Promise<string> {
    const trashId = newTrashId()
    const trashDir = join(stateDir, MEMORIES_TRASH_DIR, trashId)
    const manifest = { group, name, form: located.kind, deletedAt: new Date().toISOString() }
    await mkdir(trashDir, { recursive: true })
    if (located.kind === 'bundle') {
      const { cp } = await import('node:fs/promises')
      await cp(located.entryPath, join(trashDir, 'bundle'), { recursive: true })
    } else {
      await copyFile(located.docPath, join(trashDir, 'rule.md'))
    }
    await writeFileAtomically(join(trashDir, 'manifest.json'), JSON.stringify(manifest, null, 2))
    return trashId
  }

  /** bundle 目录下的附件（顶层普通文件，排除正文 `<名>.md`，兼容旧数据 `SKILL.md`）；不存在/不可读返回空数组。 */
  async function listAttachments(bundleDir: string, name: string): Promise<Array<{ name: string; size: number }>> {
    let entries: import('node:fs').Dirent[]
    try {
      entries = await readdir(bundleDir, { withFileTypes: true })
    } catch {
      return []
    }
    const docNames = new Set([bundleDocName(name), LEGACY_BUNDLE_DOC])
    const out: Array<{ name: string; size: number }> = []
    for (const entry of entries) {
      if (docNames.has(entry.name)) continue
      if (!entry.isFile()) continue // 子目录 / 符号链接不列出（detach 也只动普通文件）
      try {
        out.push({ name: entry.name, size: (await stat(join(bundleDir, entry.name))).size })
      } catch { /* 读不到的条目跳过 */ }
    }
    out.sort((a, b) => a.name.localeCompare(b.name))
    return out
  }

  return {
    parseId,
    locateRule,
    refuseOutsideRoot,
    buildProjected,
    serializeRuleFile,
    serializeUpdatedFile,
    copyIntoMemoriesTrash,
    listAttachments,
  }
}
