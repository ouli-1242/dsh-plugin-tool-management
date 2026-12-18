// 宿主补丁文件的路径发现、备份、原子写入与校验告警。
// 路径推导结果在本进程内缓存；补丁写前按层各留备份，写时经宿主 fs 服务做原子替换。
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { checkPatchWrite, notePatchWriteWarning, takePatchGuardWarnings } from '../compat/patch-dialect.js'
import { clearRuntimeNote, noteRuntime } from '../compat/runtime-notes.js'
import { DEFAULT_PROFILE_NAME, PROFILE_CANDIDATES } from '../host-names.js'
import { hubBackupDir } from '../hub.js'
import { renameWithRetry } from '../skills/core.js'

/** 宿主 fs 服务的最小面（路径解析、存在性、文本读写、目录枚举）。 */
export interface FsService {
  resolve(path: string): Promise<string>
  stat(path: string): Promise<{ isFile(): boolean; isDirectory(): boolean } | undefined>
  readText(path: string): Promise<string>
  writeText(path: string, content: string, encoding?: unknown, flag?: unknown, policy?: unknown): Promise<void>
  listDir(path: string): Promise<Array<{ name: string }>>
}

/** 宿主设置文档服务的最小面。 */
export interface SettingsService {
  prepareDocument(): Promise<unknown>
}

/** 宿主沙箱策略服务的最小面。 */
export interface SandboxPolicyService {
  resolve(options: { mode: string }): Promise<unknown>
}

/** 补丁路径发现的产物：主目录、当前 profile 目录与三份 patch 文件路径。 */
export interface PatchPaths {
  home: string
  profileDir: string
  profileName: string
  projectPatch: string
  globalPatch: string
  bundlePatch: string
}

/** 补丁运行时依赖的宿主服务与小工具。 */
export interface HostPatchDeps {
  fs: FsService
  settings: SettingsService
  sandboxPolicy: SandboxPolicyService
  message(e: unknown): string
}

/** 宿主补丁文件的读写面：路径发现、备份清单与原子写入。 */
export interface HostPatchRuntime {
  ensurePaths(): Promise<PatchPaths>
  cachedPaths(): PatchPaths | null
  exists(abs: string): Promise<boolean>
  readPatch(abs: string): Promise<string>
  patchCarrierText(): Promise<string>
  listPatchBackups(): Promise<Array<{ name: string; level: string; mtime: number; size: number }>>
  cleanPatchBackups(delByLevel: Record<string, number>): Promise<{ removed: string[]; failed: string[]; kept: number }>
  writePatch(abs: string, content: string): Promise<void>
  withPatchWarnings(result: any): any
}

/** 宿主补丁文件运行时。 */
export function createHostPatchRuntime(deps: HostPatchDeps): HostPatchRuntime {
  const { fs, settings, sandboxPolicy, message } = deps
// ---------- path discovery ----------
// 已知限制：profile 探测按 profiles/<name>/cordis.patch.yml 是否存在，依次试
// PROFILE_CANDIDATES（'web' → 'headless'，见 host-names.ts），再退回"任何有补丁的
// profile"，最后落到 DEFAULT_PROFILE_NAME。目录名不在候选里、又还没有补丁文件的
// profile 探测不到。
let cached: { home: string; profileDir: string; profileName: string; projectPatch: string; globalPatch: string; bundlePatch: string } | null = null
async function ensurePaths() {
  if (cached) return cached
  let home: string | null = null
  let derivedProfileDir: string | null = null
  let derivedProfileName: string | null = null
  let docObserved: string | undefined
  let docError: string | undefined
  try {
    // 注意：这里的 home 来自宿主文档路径的切片，与 `skills/core.js` 的
    // `resolveDshHome()`（`$DSH_HOME` ‖ `~/.dsh`）是**两条独立来源**，本插件同时用着两者。
    // 不合并是有意的：合并会改变所有 profile 补丁的落点，属于行为变更，留给结构性重构那一档。
    const doc = await settings.prepareDocument()
    if (typeof doc === 'string' && doc) {
      docObserved = doc
      const i = Math.max(doc.lastIndexOf('\\'), doc.lastIndexOf('/'))
      const docDir = i > 0 ? doc.slice(0, i) : doc
      // 0.1.7 起 `prepareDocument()` 返回的是 **profile 补丁**（`configEditor.documentPath`，
      // 形如 `<home>\profiles\web\cordis.patch.yml`）；0.1.5 返回的才是主目录下的设置文档。
      // 直接切片会把 profile 目录当成主目录 —— globalPatch 随之指到 profile 补丁，
      // 全局补丁里那些 MCP 行就全部读不到了（实测如此）。所以先认这个形状：
      // 目录以 `profiles\<name>` 结尾 ⇒ 它自己就是 profileDir，主目录上溯两级。
      const profileShaped = /^(.+)[\\/]profiles[\\/]([^\\/]+)$/.exec(docDir)
      if (profileShaped) {
        home = profileShaped[1] ?? null
        derivedProfileDir = docDir
        derivedProfileName = profileShaped[2] ?? null
      } else {
        home = docDir
      }
    }
  } catch (e) {
    docError = String((e as { message?: string })?.message ?? e)
  }
  if (!home) {
    // 推导失败从「静默抛错」升级为「具名上报 + 抛错」：这条路径正是 0.1.7 升级事故的
    // 源头（prepareDocument 返回语义一变这里就指错目录，MCP 页与补丁读写全部失明），
    // 下次契约再变，兼容页必须第一眼看到推导挂了，而不是等某个页面空白再倒查。
    noteRuntime({
      id: 'paths.home-derivation',
      label: '主目录推导',
      kind: 'read',
      fallback: 'refuse-operation',
      detail: docError !== undefined
        ? `settings.prepareDocument() 抛错：${docError}。主目录推导失败，MCP 页与补丁读写不可用。`
        : 'settings.prepareDocument() 未返回可用路径（宿主路径契约可能又变了）。主目录推导失败，MCP 页与补丁读写不可用。',
    })
    throw new Error('无法确定 DSH 主目录（settings.prepareDocument 未返回路径）')
  }
  const sep = home.indexOf('\\') >= 0 ? '\\' : '/'
  // prepareDocument 给出的就是**现存**的 profile 补丁路径（官方注释如此），所以
  // 推导出的 profileDir 直接可信；只有它没给出 profile 形状时才走下面的候选探测。
  const profileShapedPatchExists = derivedProfileDir !== null
    && (await exists(derivedProfileDir + sep + 'cordis.patch.yml'))
  // —— 推导自检：健康时不留 note（运行时上报一律渲染成兼容页的问题行，
  // 常驻健康行会违反「琥珀只留给故障」的口径），只在推导结果反常时记，恢复时收掉。
  // 两条不变量照着 0.1.7 事故的形状挑：那次推出的「主目录」其实存在（是 profile 目录），
  // 存在性检查抓不住，**profiles 子目录**检查才抓得住 —— 主目录下永远有 profiles\
  //（本插件自己的 profile 就住在里面）。官方再改一次语义，两道检查至少一道当场报警。
  const derivationNote = (detail: string): void => {
    noteRuntime({
      id: 'paths.home-derivation',
      label: '主目录推导',
      kind: 'read',
      fallback: 'refuse-operation',
      detail,
    })
  }
  if (!(await exists(home))) {
    derivationNote(`推导出的主目录不存在：${home}（设置文档路径：${docObserved ?? '未知'}）。推导结果不可信，MCP 页与补丁读写会落空。`)
  } else if (!(await exists(home + sep + 'profiles'))) {
    derivationNote(`推导出的主目录下没有 profiles 目录：${home}（设置文档路径：${docObserved ?? '未知'}）。主目录很可能指错了 —— 直接切片一个 profile 补丁路径就是这个形状；MCP 页与补丁读写会读错文件。`)
  } else if (derivedProfileDir !== null && !profileShapedPatchExists) {
    derivationNote(`设置文档路径呈 profile 目录形状，但其中没有 cordis.patch.yml：${docObserved}。官方承诺返回「现存」的 profile 补丁路径，形状对不上说明契约又变了；已回退候选探测。`)
  } else {
    clearRuntimeNote('paths.home-derivation')
  }
  let profileDir: string | null = profileShapedPatchExists ? derivedProfileDir : null
  let profileName = derivedProfileName ?? DEFAULT_PROFILE_NAME
  for (const name of profileDir === null ? PROFILE_CANDIDATES : []) {
    if (await exists(home + sep + 'profiles' + sep + name + sep + 'cordis.patch.yml')) {
      profileDir = home + sep + 'profiles' + sep + name
      profileName = name
      break
    }
  }
  if (!profileDir) {
    try {
      const t = await fs.resolve(home + sep + 'profiles')
      const entries = await fs.listDir(t)
      for (const e of entries) {
        if (e.name === 'node_modules') continue
        if (await exists(home + sep + 'profiles' + sep + e.name + sep + 'cordis.patch.yml')) {
          profileDir = home + sep + 'profiles' + sep + e.name
          profileName = e.name
          break
        }
      }
    } catch (e) { /* ignore */ }
  }
  if (!profileDir) profileDir = home + sep + 'profiles' + sep + DEFAULT_PROFILE_NAME
  cached = {
    home,
    profileDir,
    profileName,
    projectPatch: profileDir + sep + 'cordis.patch.yml',
    globalPatch: home + sep + 'cordis.patch.yml',
    // 0.1.7 bundle 层：插件包内自己的 cordis.patch.yml（`dsh.bundle.patch`）定义 loader
    // 条目。它只是「覆盖目标存在吗」的凭证与读取参照，**绝不是令牌的写点** —— 那份文件
    // 是仓库镜像（sync 每次构建覆盖），把令牌写进去等于把明文密钥提交进仓库。
    bundlePatch: profileDir + sep + 'node_modules' + sep + 'dsh-plugin-tool-management' + sep + 'cordis.patch.yml',
  }
  return cached
}

async function exists(abs: string): Promise<boolean> {
  try {
    const t = await fs.resolve(abs)
    return (await fs.stat(t)) !== undefined
  } catch (e) { return false }
}

// 一次性数据迁移（旧插件名 / 旧侧车名 / 旧 hub 目录名）已统一收进 hub.ts 的
// `migrateHubLayoutSync()`（在 apply() 开头、任何读盘之前同步跑一次）——
// 这里不再维护第二份迁移表，避免两处口径漂移。

async function readPatch(abs: string): Promise<string> {
  try {
    const t = await fs.resolve(abs)
    return await fs.readText(t)
  } catch (e) {
    if (String((e as { code?: string }).code) === 'FS_NOT_FOUND') return ''
    throw e
  }
}

/**
 * 宿主平面 patch 文本（全局 + 当前 profile 两份 `cordis.patch.yml` 拼接）。
 *
 * 官方载体行（`dsh-tool-skill` / `dsh-agent-instructions`）预设事实的第二来源：
 * 组合文本里缺席时，注入侧（`candidates.presetFactsForAgent`）与兼容页矩阵
 * （`preset-reach` op）都拿它做并集判定，两处同一份文本、不会各说各话。
 * 不带缓存：调用方各有自己的节拍（注入事实 15s TTL、矩阵点开才算），缺文件返回空串。
 */
async function patchCarrierText(): Promise<string> {
  const paths = await ensurePaths()
  const [globalText, profileText] = await Promise.all([readPatch(paths.globalPatch), readPatch(paths.projectPatch)])
  return globalText + '\n' + profileText
}

// 每次写补丁前留一份带时间戳的副本：cordis.patch.yml 改坏能让 DSH 起不来，
// 所以写前那份必须不靠 git 也能拿回来。
const KEEP_PATCH_BACKUPS = 5
/**
 * 备份名里的时间戳：**到毫秒 + 进程内序号**（定宽）。
 *
 * 为什么不能只到秒：同一次操作里常常连写两遍补丁（`mcpm-set-enabled`
 * 的强制写 + 恢复写、整理补丁的批量写），两次落在同一秒时**后一份备份会覆盖前一份** ——
 * `KEEP_PATCH_BACKUPS=5` 于是不是"留 5 个历史状态"而是"留 5 个秒"，最坏情况下唯一能回滚的
 * 中间副本被挤掉。序号保证同一毫秒内也不撞名。
 *
 * 两段都是**定宽**，所以按名字排序仍然等于按时间排序（`listPatchBackups` 的剪枝依赖这一点）。
 */
let backupSeq = 0
function backupStamp(): string {
  const d = new Date()
  const p = (n: number, w = 2) => String(n).padStart(w, '0')
  backupSeq = (backupSeq + 1) % 1000
  return '' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + p(d.getMilliseconds(), 3) + p(backupSeq, 3)
}
// 改 patch 前的自动备份：写在 `hub/backups/`（不再堆在 `$DSH_HOME` 根下）。
// 两个 patch 都叫 `cordis.patch.yml`（全局 + `profiles/<名字>/`），所以备份名里带上层级，
// 否则两处在同一个目录里互相撞名、互相挤掉。最坏情况（配置写坏导致 DSH 起不来）
// 按文档里的路径找回：`~/.dsh/tool-management/backups/`。
async function backupPatchFile(abs: string, previous: string): Promise<void> {
  const i = Math.max(abs.lastIndexOf('\\'), abs.lastIndexOf('/'))
  if (i <= 0) return
  const base = abs.slice(i + 1)
  const profile = /(?:^|[\\/])profiles[\\/]([^\\/]+)$/.exec(abs.slice(0, i))
  const tag = profile ? 'profile-' + (profile[1] ?? '').replace(/[^A-Za-z0-9._-]/g, '_') : 'global'
  const stem = base + '.' + tag
  const dir = hubBackupDir()
  await mkdir(dir, { recursive: true })
  // 补丁备份含明文 env / headers 凭据：POSIX 上 0600。备份名带时间戳，每次都是新文件，
  // writeFile 的 mode 会生效；Windows 忽略。
  await writeFile(join(dir, stem + '.bak-' + backupStamp()), previous, { encoding: 'utf8', mode: 0o600 })
  try {
    // 旧位置的备份没有层级后缀（迁移搬进来的），只统计不删错别人的。
    const mine = (name: string): boolean => name.startsWith(stem + '.bak-') || (tag === 'global' && name.startsWith(base + '.bak-'))
    const names = (await readdir(dir)).filter(mine).sort()
    for (const stale of names.slice(0, Math.max(0, names.length - KEEP_PATCH_BACKUPS))) {
      await unlink(join(dir, stale))
    }
  } catch (e) { /* pruning is best-effort */ }
}

/**
 * 备份名：`cordis.patch.yml[.<层级标签>].bak-<时间戳>`。
 *
 * ⚠ 不能用 `hub.ts` 的 `isPatchBackupName` 来列目录：它只认**没有层级标签**的老名字
 * （`cordis.patch.yml.bak-<时间戳>`，那是备份还堆在 `$DSH_HOME` 根下的时期的产物），
 * 而现在 `backupPatchFile` 写出来的名字都带 `.global` / `.profile-<名>` 标签 ——
 * 用它列目录会得到 0 份。它的用途是启动期搬运旧文件，语义不同，别混。
 */
function isBackupFileName(name: string): boolean {
  // 两代时间戳都认：老名字到秒（`\d{6}`），加了毫秒与序号（共 `\d{12}`）。
  // 只认新格式会让**存量备份**在清单与自动剪枝里集体消失 —— 它们既不再被剪掉，
  // 也不再出现在「清理旧备份」里，等于把明文密钥副本永久留在盘上。
  return /^cordis\.patch\.yml(?:\.[A-Za-z0-9._-]+)?\.bak-\d{8}-\d{6}(?:\d{6})?$/.test(basename(String(name || '')))
}

/**
 * 一份备份属于**哪一份 patch**（备份名里的层级标签）。
 *
 * 保留 N 份必须按层级分别算 —— 全局一份、每个 profile 一份，各自独立留 N 份
 * （这才是 `KEEP_PATCH_BACKUPS` 的真实语义；全局共 N 份会把别的层级的备份挤掉）。
 * 更早期的备份没有标签，统一归到 `legacy`，同样单独留 N 份。
 */
function backupLevelOf(name: string): string {
  if (/\.global\.bak-/.test(name)) return 'global'
  const m = /\.profile-([^.]+)\.bak-/.exec(name)
  return m ? 'profile:' + m[1] : 'legacy'
}

/** `hub/backups/` 里的 patch 备份清单（只读；新的在前）。 */
async function listPatchBackups(): Promise<Array<{ name: string; level: string; mtime: number; size: number }>> {
  const dir = hubBackupDir()
  let names: string[]
  try { names = await readdir(dir) } catch { return [] }
  const out: Array<{ name: string; level: string; mtime: number; size: number }> = []
  for (const name of names) {
    if (!isBackupFileName(name)) continue
    try {
      const st = await stat(join(dir, name))
      if (!st.isFile()) continue
      out.push({ name, level: backupLevelOf(name), mtime: Number(st.mtimeMs) || 0, size: Number(st.size) || 0 })
    } catch { /* 单个文件 stat 不了就跳过，不阻断清单 */ }
  }
  return out.sort((a, b) => b.mtime - a.mtime)
}

/**
 * 清理旧备份：**每个层级各删最旧的若干份**（`delByLevel[层级] = 份数`，该层不足就删空它）。
 *
 * 为什么需要它：每份备份都是**整份 patch 的副本**，`env` / `headers` 与 `config.token`
 * 在里面是明文 —— 5 份备份就是 5 份明文副本，而它们常常挤在几分钟内（本机实测 4 分钟），
 * 对"回滚"几乎没有额外价值，对"密钥扩散"却全是成本。自动剪枝只保证上限，不提供"我现在
 * 就想把它们清掉"的出口 —— 这个 op 就是那个出口。
 *
 * 口径沿革：先是"每层留 N 份"，再改成"每层各删 N 份"，最后落到
 * **每个层级各选一份数** —— 两个层级的份数本来就不等（实测 4 / 5），共用一个 N 时总数
 * 只能凑出偶数、份数少的那层先被删光就断档（选 5 得到 9），选中的档位与"删了几个"对不上。
 * 逐层各选就没这个限制，而且"这一份是从哪层删的"一一对应。
 *
 * 只删 `hub/backups/` 下的备份文件，**不碰活动配置**。
 */
async function cleanPatchBackups(delByLevel: Record<string, number>): Promise<{ removed: string[]; failed: string[]; kept: number }> {
  const dir = hubBackupDir()
  const all = await listPatchBackups()
  const byLevel = new Map<string, Array<{ name: string }>>()
  for (const f of all) {
    const list = byLevel.get(f.level)
    if (list) list.push(f)
    else byLevel.set(f.level, [f])
  }
  const doomed: string[] = []
  // 清单新的在前 → 留下前 (份数 - 该层要删的数) 份，删掉剩下的（正是最旧的那几份）。
  // 层级之间互不牵连：某一层份数少只影响它自己，不再有"共用一个 N"带来的断档。
  for (const [level, list] of byLevel) {
    const n = Math.max(0, Math.min(list.length, Math.floor(Number((delByLevel || {})[level]) || 0)))
    for (const f of list.slice(list.length - n)) doomed.push(f.name)
  }
  const removed: string[] = []
  const failed: string[] = []
  for (const name of doomed) {
    try { await unlink(join(dir, name)); removed.push(name) } catch { failed.push(name) }
  }
  return { removed, failed, kept: all.length - removed.length }
}

/**
 * 写**宿主**的补丁文件（全局 + profile 各一份），是插件里唯一改宿主配置的地方。
 *
 * 为什么固定用 `danger-full-access`：目标是 `~/.dsh/cordis.patch.yml` 与
 * `profiles/<名>/cordis.patch.yml`，都在插件自己的数据目录（`hub/`）之外，属于宿主配置；
 * 写它们必须显式升级沙箱策略，没有更窄的模式可用（本模块只声明了
 * `resolve({ mode })`，不去猜官方还有哪些模式 —— 要用别的模式得先读官方源码确认）。
 *
 * 调用面（19 处，务必保持收敛）：MCP 域的增 / 改 / 删 / 启停 / 全部启停 / 整理补丁 /
 * 重启 / 导入 / 导出，以及「设置令牌」。技能 / 记忆 / 提示词 / 子智能体 / 场景 /
 * 历史这些域**一概不经过这里**，它们只写 `hub/` 下自己的文件。
 * 新增"要改宿主配置"的路径请走这个函数（备份与原子替换都在这里），不要绕过它自己写；
 * 反过来，不写宿主配置的动作也不该调用它 —— 多用一次就多扩散一次策略升级。
 */
async function writePatch(abs: string, content: string): Promise<void> {
  const policy = await sandboxPolicy.resolve({ mode: 'danger-full-access' })
  let previous = ''
  try { previous = await readPatch(abs) } catch (e) { /* 读不到就没有基线，校验按「没有基线」判 */ }
  // 写前校验（非对称策略，理由与三条分支见 compat/patch-dialect.ts 的文件头）：
  // 只有「我们这次把产物改成了官方解析不了的样子」才拦；复刻过期 / 依赖缺失一律放行 + 上报。
  const verdict = await checkPatchWrite(previous, content)
  if (!verdict.allow) throw new Error(verdict.error)
  try {
    if (previous && previous !== content) await backupPatchFile(abs, previous)
  } catch (e) {
    // 备份失败不阻断写入（旧行为），但必须让回执说出来：用户以为有备份、
    // 出事时却找不到那才是更坏的结局。warning 走与补丁校验同一条消费式通道。
    notePatchWriteWarning('补丁备份失败（写入照常进行，但没有可回滚副本）：' + message(e))
  }
  // 同目录临时文件 + rename 原子替换：进程中断/磁盘满最坏留下一个 .tmp 兄弟，
  // 不会截断补丁本体。官方 app-boot 写这两个补丁文件用的是同一套模式
  // （`filename + '.tmp'` → rename + 瞬时错误重试，lib/index.js `_writeFile`），
  // 所以 HMR 对 rename 的容忍不需要额外验证。内容写仍走宿主 fs 服务
  // （沙箱策略与审批语义不变），rename 只是元数据动作。
  const temp = abs + '.' + randomUUID().slice(0, 8) + '.dsh-tmp'
  try {
    await fs.writeText(await fs.resolve(temp), content, undefined, undefined, policy)
    await renameWithRetry(temp, abs)
  } catch (e) {
    await rm(temp, { force: true }).catch(() => undefined)
    throw e
  }
}

/**
 * 写入回执的 warning 附着点：把本次请求里「补丁校验没做成」的结论挂在结果上。
 *
 * 口径与既有回执一致 —— `warning` 是**一个字符串**（MCP 域已有同款字段，界面按
 * `mcp.msg.warn` 渲染）。原有 warning 保留，本插件的追加在后面，用「；」分隔。
 */
function withPatchWarnings(result: any): any {
  const warnings = takePatchGuardWarnings()
  if (warnings.length === 0 || !result || typeof result !== 'object') return result
  const extra = warnings.join('；')
  if (typeof result.warning === 'string' && result.warning !== '') return { ...result, warning: result.warning + '；' + extra }
  return { ...result, warning: extra }
}
  return { ensurePaths, cachedPaths: () => cached, exists, readPatch, patchCarrierText, listPatchBackups, cleanPatchBackups, writePatch, withPatchWarnings }
}
