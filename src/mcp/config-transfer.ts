// MCP 配置的导出 / 导入 / 补丁片段解析：不直接持有管理器状态，所需读写能力由调用方注入。
import { chmod, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { hubPath } from '../hub.js'
import { appendBlock, buildDisableBlock, buildInsertBlock, parseRows, removeEntryAll } from './patch-yaml.js'
import { describeMaskedOutcome, resolveMaskedKv, resolveMaskedUrl } from './secret-guard.js'

/** `mcpm-parse-patch` 的输入上限：粘贴框不是文件上传口，几十 KB 之外基本都是误贴。 */
const PATCH_PARSE_MAX_CHARS = 200_000
const MCP_EXPORT_FILE = 'mcp-export.json'
/** MCP 侧车绝对路径（都在 hub 内）。 */
const mcpSidecar = (name: string): string => hubPath(name)

export function parseKv(text: string): Record<string, string> {
    const out: Record<string, string> = {}
    String(text || '').split(/\r?\n/).forEach((line) => {
      const t = line.trim()
      if (!t || t.startsWith('#')) return
      const i = t.indexOf('=')
      if (i <= 0) return
      out[t.slice(0, i).trim()] = t.slice(i + 1).trim()
    })
    return out
  }
export function parseArgs(text: string): string[] {
    return String(text || '').split(/[\s,]+/).map((s) => s.trim()).filter((s) => s !== '')
  }

/** MCP 配置导出 / 导入所依赖的管理器能力。 */
export interface McpConfigTransferDeps {
  ensurePaths(): Promise<any>
  withWriteLock<T>(fn: () => Promise<T>): Promise<T>
  message(e: unknown): string
  readPatch(abs: string): Promise<string>
  writePatch(abs: string, content: string): Promise<void>
  writeJsonFile(abs: string, data: any): Promise<void>
  mcpmList(): Promise<any>
  collectAll(): Promise<{ rows: Array<{ id: string; serverName: string; level: string; disabled: boolean; source?: string; config?: any }> }>
  /**
   * 官方来源路由：返回 `null` 表示该条仍走旧补丁路径；返回结果表示已由官方接口处理
   *（失败时 `ok:false`，本条计入 `skipped`，不再回退去写补丁）。
   */
  importOfficial?(row: any, prevRow: any, notes: string[]): Promise<{ ok: true; id: string } | { ok: false; error: string } | null>
  normalizeImportItem(item: unknown): { ok: true; row: any } | { ok: false; error: string }
  duplicateGuard(before: string, after: string): { ok: false; error: string } | null
}

/** MCP 配置导出 / 导入面。 */
export interface McpConfigTransfer {
  mcpmExport(args?: any): Promise<any>
  mcpmImport(args: any): Promise<any>
  mcpmParsePatch(args: any): Promise<any>
}

/** 创建 MCP 配置导出 / 导入函数组。 */
export function createMcpConfigTransfer(deps: McpConfigTransferDeps): McpConfigTransfer {
  const { ensurePaths, withWriteLock, message, readPatch, writePatch, writeJsonFile, mcpmList, collectAll, normalizeImportItem, duplicateGuard } = deps
  // ---------- 配置的导出 / 导入 ----------
  /**
   * `args.outDir`（可选）：给了就写到该目录下的 `mcp-export.json`，不给则照旧写 hub 侧车。
   *
   * 判据与 `bundle-export` / `snapshot-export` 完全一致（必须绝对路径）：相对路径会落到
   * 进程 CWD，那是猜。用户 ：「mcp 的导出缺少选择导出目录」—— 此前这一档只能
   * 落到 `~/.dsh/tool-management/mcp-export.json`，界面上没有任何可改的出口。
   *
   * `args.dryRun`（可选）：只算 JSON、**不落盘**。界面打开弹窗时先用它取预览，真正落盘
   * 由用户点「导出到目录」触发 —— 与其余四个导出弹窗同一套交互（不开弹窗就写文件是副作用）。
   * `snapshot-export` 走的是不带 dryRun 的老路径，行为不变。
   */
  async function mcpmExport(args?: any): Promise<any> {
    await ensurePaths()
    const list = await mcpmList()
    const rows = (list.rows || []).filter((r: any) => r.level !== 'loader').map((r: any) => ({
      id: r.id,
      serverName: r.serverName,
      transport: r.transport,
      url: r.url || undefined,
      command: r.command || undefined,
      args: r.args || undefined,
      env: r.env || undefined,
      headers: r.headers || undefined,
      level: r.level,
      disabled: r.disabled,
    }))
    const payload = { exportedAt: new Date().toISOString(), rows }
    const json = JSON.stringify(payload, null, 2)
    if (args && args.dryRun) return { ok: true, json, savedTo: null }
    const outDir = String((args && args.outDir) || '').trim()
    if (outDir && !/^([A-Za-z]:[\\/]|\\\\|\/)/.test(outDir)) return { ok: false, error: '导出目录需为绝对路径' }
    let savedTo: string | null = null
    try {
      const abs = outDir ? join(outDir, MCP_EXPORT_FILE) : mcpSidecar(MCP_EXPORT_FILE)
      // 用 `writeJsonFile`（直写 JSON）而**不是** `writePatch`：
      // `writePatch` 是宿主**补丁文件**的写口，写前会跑 `checkPatchWrite` 的官方方言校验
      // （顶层必须是 YAML 数组），而这里写的是 hub 里一份 JSON **对象** —— 校验必然失败、
      // 异常被下面的 catch 吞掉，于是 `savedTo` 恒为 null，界面显示"没能落盘（hub 目录写入
      // 失败）"，**诊断是错的**（真实原因是方言校验器拒收 JSON 对象）。而且 `writePatch`
      // 自己的调用面纪律（`index.ts`：「不写宿主配置的动作也不该调用它」）本就排除了它 ——
      // 本处是唯一一个传 hub 路径的调用点。顺带省掉一次 `danger-full-access` 策略升级。
      // `writeJsonFile` 不建父目录（hub 路径总是已存在），所以自定义目录要自己 mkdir。
      if (outDir) await mkdir(outDir, { recursive: true })
      await writeJsonFile(abs, payload)
      // 导出文件含明文 env / headers 凭据：POSIX 上收窄到 0600。Windows 的 chmod 基本
      // 是 no-op（ACL 由目录继承），跳过即可；收窄失败也不抹掉"已经写出去"这个事实。
      if (process.platform !== 'win32') {
        try { await chmod(abs, 0o600) } catch { /* 文件已落盘，权限收紧失败不改变结果 */ }
      }
      savedTo = abs
    } catch (e) {
      // 落盘失败必须让调用方看得见：只返回 ok:true + savedTo:null 的隐式契约让
      // "没写出去"和"写好了"在只看 ok 的调用方眼里完全一样。
      return { ok: false, error: '落盘失败：' + message(e), json, savedTo: null }
    }
    return { ok: true, json, savedTo }
  }

  async function mcpmImport(args: any): Promise<any> {
    const p = await ensurePaths()
    const overwrite = !!(args && args.conflict === 'overwrite')
    let parsed: any = null
    try { parsed = JSON.parse(String(args.json || '')) } catch (e) { return { ok: false, error: 'JSON 解析失败: ' + message(e) } }
    const entries = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.rows) ? parsed.rows : null)
    if (!entries) return { ok: false, error: '导入内容格式不正确：需要数组或 { rows: [...] }' }
    const added: string[] = []
    const overwritten: string[] = []
    const skipped: Array<{ id: string; reason: string }> = []
    // 打码值命中的说明（见 ./mcp/secret-guard.js）：导入的 JSON 可能来自"打码状态下
    // 复制出来的配置"，覆盖模式下更要拿旧真值顶替，否则一次导入就把真密钥换成占位符。
    const importNotes: string[] = []
    // 整批导入持**一次**写锁。原先每条目各持一次、并在锁内重跑 collectAll()：
    //   ① 重扫 = 重新读取并解析两个补丁文件，N 条就是 N 次全量解析（行数多时平方级）；
    //   ② 顺带把「整批导入」变成对其它写者的原子操作，不再允许别的写插到条目之间。
    // 存在性判定仍留在锁内（TOCTOU 的初衷不变），改成从一次性快照增量维护。
    // 注意 withWriteLock 在同一异步调用链上可重入（重入并入外层临界区、不再排队），
    // 循环体里仍不必再包一层：外层已经持锁。
    await withWriteLock(async () => {
      const existing = await collectAll()
      // 按 id / serverName 两张表维护同一份快照：覆盖模式会摘掉旧行，两张表必须同步。
      const byId = new Map(existing.rows.map((r) => [r.id, r] as const))
      const byName = new Map(existing.rows.map((r) => [r.serverName, r] as const))
      for (const item of entries) {
        const norm = normalizeImportItem(item)
        if (!norm.ok) { skipped.push({ id: (item && (item.id || item.serverName)) || '?', reason: norm.error }); continue }
        const row = norm.row
        const idTaken = byId.has(row.id)
        const nameTaken = byName.has(row.serverName)
        // 打码值不能入库（判据见 ./mcp/secret-guard.js）：覆盖模式下拿被覆盖条目在补丁里的
        // 旧真值顶替；非覆盖模式没有旧值可比，走"丢弃"分支。
        //
        // `prevConfig` 同时认两种形状：`collectAll()` 出来的行把配置挂在 `config` 下，
        // 而同一个批次里**先前刚导入**的行（`byId.set(row.id, row)`）是 `mcpmAdd` 那种扁平形状。
        // 少认一种，同批里重复 id 的那条就拿不到旧值、被静默丢弃。
        const prevRow: any = idTaken ? byId.get(row.id) : null
        const prevConfig: any = prevRow ? (prevRow.config || prevRow) : {}
        for (const field of ['env', 'headers'] as const) {
          if (row[field] === undefined) continue
          const outcome = resolveMaskedKv(row[field], prevConfig[field])
          row[field] = outcome.value
          const note = describeMaskedOutcome(outcome)
          if (note) importNotes.push(row.serverName + '：' + note)
        }
        // serverName 全局唯一：名字被**另一个** id 占着时一律跳过，覆盖模式也不例外。
        if (nameTaken && !idTaken) { skipped.push({ id: row.id, reason: 'serverName 已存在' }); continue }
        if (idTaken && !overwrite) { skipped.push({ id: row.id, reason: 'id 已存在' }); continue }
        // URL 与 env / headers 同一条纪律（判据见 ./mcp/secret-guard.js）：打码值绝不入库。
        // 覆盖模式下拿被覆盖条目的旧真值顶替；没有旧真值可顶替时**跳过这一条**并给出理由 ——
        // URL 不是可丢的键值对，写一个"能连上但鉴权失败"的地址比不导入更糟。
        // 这条原先不存在，于是 `snapshot-export`（默认 `includeSecrets=false` 会把 URL 打码）
        // 导到目标机后，补丁里落进 `%3Credacted%3E` 而**没有任何 warning**。
        if (row.transport === 'streamable-http') {
          const urlGuard = resolveMaskedUrl(row.url, prevConfig.url)
          if (urlGuard.unrecoverable) {
            skipped.push({ id: row.id, reason: 'URL 里的 userinfo / 查询串 / 片段是打码占位符，且没有原值可恢复：请重填完整 URL 后再导入' })
            continue
          }
          row.url = urlGuard.value
          if (urlGuard.restored) importNotes.push(row.serverName + '：URL 未改动，已保留原值')
        }
        if (typeof deps.importOfficial === 'function') {
          let handled: { ok: true; id: string } | { ok: false; error: string } | null = null
          try {
            handled = await deps.importOfficial(row, idTaken ? prevRow : null, importNotes)
          } catch (e) {
            handled = { ok: false, error: message(e) }
          }
          if (handled !== null) {
            if (!handled.ok) {
              skipped.push({ id: row.id, reason: handled.error })
              continue
            }
            const prev = byId.get(row.id)
            if (prev) byName.delete(prev.serverName)
            byId.delete(row.id)
            const nextSnapshot = { ...row, id: handled.id }
            byId.set(handled.id, nextSnapshot)
            byName.set(nextSnapshot.serverName, nextSnapshot)
            added.push(handled.id)
            if (idTaken && overwrite) overwritten.push(handled.id)
            continue
          }
        }
        // 覆盖：先把这个 id 从**两份**补丁里彻底清掉，再按它自己的层级插入导入行。
        // 清理与插入不是原子的，所以留住两份文件的清理前内容，插入失败就还原 ——
        // 与 `mcpmEdit` 的层级迁移同一个取舍：丢旧条目比短暂重复更糟。
        const origs: Array<{ abs: string; content: string }> = []
        let purgeFailed = false
        if (idTaken && overwrite) {
          for (const lvl of ['project', 'global']) {
            const lAbs = lvl === 'global' ? p.globalPatch : p.projectPatch
            let lContent = ''
            try { lContent = await readPatch(lAbs) } catch (e) { continue }
            origs.push({ abs: lAbs, content: lContent })
            try {
              await writePatch(lAbs, removeEntryAll(lContent, row.id))
            } catch (e) {
              // 前面已清掉的文件也要恢复：purge 中途失败同样不能留下「旧条目没了」的状态。
              for (const o of origs) { try { await writePatch(o.abs, o.content) } catch { /* best effort */ } }
              skipped.push({ id: row.id, reason: '覆盖旧条目失败（已回滚）: ' + message(e) })
              purgeFailed = true
              break
            }
          }
        }
        if (purgeFailed) continue
        const abs = row.level === 'global' ? p.globalPatch : p.projectPatch
        try {
          let c = await readPatch(abs)
          const before = c
          c = appendBlock(c, buildInsertBlock(row))
          if (row.disabled) c = appendBlock(c, buildDisableBlock(row.id, true))
          const guard = duplicateGuard(before, c)
          if (guard) {
            for (const o of origs) { try { await writePatch(o.abs, o.content) } catch { /* best effort */ } }
            skipped.push({ id: row.id, reason: guard.error })
            continue
          }
          await writePatch(abs, c)
        } catch (e) {
          for (const o of origs) { try { await writePatch(o.abs, o.content) } catch { /* best effort */ } }
          skipped.push({ id: row.id, reason: '写入失败（已回滚）: ' + message(e) })
          continue
        }
        // 增量维护快照：后面的条目必须看得见刚写进去的这一行（覆盖模式下旧行已从两个文件里清掉，
        // 它的 serverName 也要从表里摘掉，否则「换个名字覆盖」会被误判成 serverName 已存在）。
        const prev = byId.get(row.id)
        if (prev) byName.delete(prev.serverName)
        byId.set(row.id, row)
        byName.set(row.serverName, row)
        added.push(row.id)
        if (idTaken && overwrite) overwritten.push(row.id)
      }
    })
    const notes = importNotes.length ? { warning: importNotes.join('；') } : {}
    return overwrite ? { ok: true, added, overwritten, skipped, ...notes } : { ok: true, added, skipped, ...notes }
  }

  /**
   * 补丁片段解析（导入弹窗用）：把用户粘贴的 dsh 补丁文本读成条目 —— 不读盘、不写盘。
   *
   * 为什么这件事在宿主侧：客户端那一半跑在浏览器里（`window.__ModuleLoader__`），那里的
   * `require` 只解析宿主注册过的浏览器模块，`js-yaml` 永远取不到 —— 界面自己解析 YAML 补丁
   * 是死路。这里走 `parseRows`：纯字符串运算，且正是本插件读真身补丁用的同一份口径（只收
   * `name === MCP_CLIENT_MODULE` 的 insert 子条目、覆盖块按文件顺序生效）。
   */
  async function mcpmParsePatch(args: any): Promise<any> {
    const text = String((args && args.text) || '')
    if (!text.trim()) return { ok: false, error: '没有内容' }
    if (text.length > PATCH_PARSE_MAX_CHARS) {
      return { ok: false, error: `内容过长（${text.length} 字符，上限 ${PATCH_PARSE_MAX_CHARS}）：请只粘贴要导入的那几块` }
    }
    const rows = parseRows(text).rows.map((r) => ({ id: r.id, disabled: r.disabled, config: r.config }))
    return { ok: true, rows }
  }

  return { mcpmExport, mcpmImport, mcpmParsePatch }
}
