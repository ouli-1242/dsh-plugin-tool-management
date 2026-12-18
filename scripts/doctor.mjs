#!/usr/bin/env node
/**
 * Compatibility doctor for dsh-plugin-tool-management.
 *
 * Answers, in one command, the questions that decide whether this plugin can
 * safely touch the running host's data:
 *
 *   1. Which DSH installation is this plugin actually running against, and
 *      which physical modules does it resolve for every `@deepseek-ai/*`
 *      package it imports?
 *   2. Is each of those the SAME module the host itself loads (identity, not
 *      version text)? Identity is what makes `instanceof`, `===` and symbol
 *      lookups work across the plugin/host boundary.
 *   3. Which host capabilities the plugin's adapters need are present, whether
 *      the host is byte-compatible with the release this plugin was written
 *      against, and what degrades if it is not.
 *
 * Read-only. It imports the host packages and inspects prototypes; it never
 * mutates host state and only inspects the plugin's hub sidecars for storage
 * health (permissions / write lock / corrupt JSON).
 *
 * Usage:
 *   node scripts/doctor.mjs           # human report, exit 1 on any blocker
 *   node scripts/doctor.mjs --json    # machine-readable report
 *   node scripts/doctor.mjs --strict  # exit 1 on canary / layout drift as well
 */
import { createRequire } from 'node:module'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// Single source of truth: the runtime probe itself. A second hand-written
// capability list here would drift from what the plugin actually gates on, and
// the doctor would then certify a host the plugin refuses to use.
import { IDENTITY_PACKAGES, VERIFIED_HOST_VERSION, VERIFIED_HOST_VERSIONS, EXPECTED_PEER_RANGE, SUPPORTED_HOST_RANGE, CAPABILITY_STATIC, HOST_PACKAGE_BASELINES, hostRootCandidates, hostVersionOf, inspectStaticSchemaContracts, inspectStaticSkillAssets, looksLikeHostPackageDir, matchesPackageBaseline } from '../lib/compat/probe.js'
import { hostModeOf } from '../lib/compat/host-mode.js'
import { packageRootOf } from '../lib/compat/host-probe.js'
// 宿主非 peer 契约（裸模块名 + canary）与兼容页共用同一份清单：此前它们只在这里，命令行
// 报得出来、界面报不出来。现在是共享层，doctor 从 lib/ import。
import {
  AGENTS_MD_REFRESH_MARKERS,
  AGENTS_MD_REFRESH_PACKAGE,
  BARE_HOST_MODULE_CONTRACTS,
  HOST_BEHAVIOR_CONTRACTS,
  HOST_CLIENT_UI_CONTRACTS,
  JSONL_LAYOUT_MARKERS,
  JSONL_LAYOUT_PACKAGE,
} from '../lib/compat/host-contracts.js'
import { inspectStorageHealth, STORAGE_JSON_SIDECARS } from '../lib/runtime/storage-health.js'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const JSON_OUT = process.argv.includes('--json')
// 夜间 canary 用 `--strict`：canary / 布局漂移默认只是警告（功能降级，不是装不上），
// 但 CI 要的是"官方源码变了就红"，否则这份检查永远只能靠人翻日志。
const STRICT = process.argv.includes('--strict')
const require = createRequire(join(ROOT, 'package.json'))

/** Packages whose module identity must match the host's — the runtime list. */
const RUNTIME_PACKAGES = IDENTITY_PACKAGES

/**
 * Host-side presence of each capability the runtime probe gates on, read off the
 * official class prototypes. This is a *static* view (the runtime probe inspects
 * the live service instances and adds behaviour dry-runs); it exists so the CLI
 * can answer the question without a running host.
 *
 * The rows come from the runtime probe's own table — including the capability
 * ids that only make sense against a live host, which are reported as
 * `runtime-only` instead of disappearing from the report.
 */
const CAPABILITY_SOURCES = CAPABILITY_STATIC.map((spec) => ({
  id: spec.id,
  label: spec.label,
  kind: spec.kind,
  optional: spec.optional,
  pkg: spec.check?.pkg,
  target: spec.check?.target,
  members: spec.check?.members ?? [],
  runtimeOnly: spec.check === null,
}))

/**
 * 静态能力检查从哪里读那个官方包。
 *
 * 顺序有含义：先试**插件自己的锚点** —— 那正是运行时真正 import 的那一份（junction 与宿主
 * 同物理文件，"读插件侧"与"读宿主侧"是同一件事，而且身份比对那一段已经验过它）。解析不到时
 * 退回**宿主安装锚点**：有些官方包宿主装、但不要求插件依赖（`@deepseek-ai/dsh-client-connection`
 * 就是），插件侧天生解析不到；而这一节要回答的是"这台机器上装着的宿主有没有这个成员"，
 * 那就得读宿主的安装，而不是读一个插件根本拿不到的包名。
 *
 * 2026-10-17：只认插件侧时，`connection.admit` 被记成 `missing` —— 一句与事实相反的结论
 * （运行时那一条是 `ok`），用户照它去修只会白费功夫。`staticWhen` 负责"这一轮能不能静态回答"，
 * 本函数负责"能回答时读哪一份"，两件事合起来才是完整的口径。
 *
 * @param name - package name from CAPABILITY_SOURCES.
 * @param host - `.../node_modules/@deepseek-ai` of the host installation, or undefined.
 * @returns `{ mod, source }` or `{ error }`.
 */
function requireCapabilityModule(name, host) {
  try {
    return { mod: require(name), source: 'plugin' }
  } catch (pluginError) {
    if (host !== undefined) {
      const anchor = resolveFromHost(host, name)
      if (anchor !== undefined) {
        try {
          return { mod: createRequire(anchor)(name), source: 'host' }
        } catch { /* fall through to the plugin-side error below */ }
      }
    }
    return { error: String(pluginError) }
  }
}


/**
 * 逐条核对契约标记：缺省读包入口，带 `file` 的读包内相对文件。
 *
 * @param entry - 已解析的包入口。
 * @param markers - 共享契约清单里的标记。
 * @returns 缺失标记（含 needle / why / file），入口读不到时返回全部缺失。
 */
function readContractMarkers(entry, markers) {
  const root = packageRootOf(entry)
  const cache = new Map()
  const read = (file) => {
    const key = file ?? ''
    if (cache.has(key)) return cache.get(key)
    let source = null
    try {
      const target = file === undefined ? entry : (root === null ? null : join(root, ...file.split('/')))
      source = target === null ? null : readFileSync(target, 'utf8')
    } catch { source = null }
    cache.set(key, source)
    return source
  }
  return markers
    .filter((marker) => {
      const source = read(marker.file)
      return source === null || !source.includes(marker.needle)
    })
    .map((marker) => ({ needle: marker.needle, why: marker.why, ...(marker.file === undefined ? {} : { file: marker.file }) }))
}

/**
 * 从宿主锚点解析这批裸模块名，逐条给状态（B3：宿主是否仍暴露）。
 *
 * 清单与"每个包守着什么"都来自共享层 `compat/host-contracts.js`（兼容页读同一份），这里只做
 * 检查：包从宿主锚点解析不解析得到、入口里那几条 canary 还在不在。缺 canary 不是"包坏了"，
 * 是"该人工复核这条契约" —— 所以它落在 `rows[].missingMarkers` 上，不改变 status。
 */
function inspectBareHostModules(hostDir) {
  if (hostDir === undefined) return { status: 'unknown', detail: 'host installation not found', rows: [] }
  const rows = BARE_HOST_MODULE_CONTRACTS.map((contract) => {
    const entry = resolveFromHost(hostDir, contract.package)
    let missingMarkers = []
    if (entry !== undefined && contract.markers.length > 0) {
      try { missingMarkers = readContractMarkers(entry, contract.markers).map((marker) => marker.needle) }
      catch { /* 读不到入口时只报"解析不到"，不额外造一条 */ }
    }
    return { package: contract.package, feature: contract.feature, resolved: entry ?? null, missingMarkers }
  })
  const missing = rows.filter((row) => row.resolved === null)
  const drifted = rows.filter((row) => row.missingMarkers.length > 0)
  return {
    status: missing.length === 0 ? 'ok' : 'absent',
    detail: missing.length === 0
      ? `all ${rows.length} runtime-required host modules resolvable from the host`
      : `not resolvable from the host: ${missing.map((row) => row.package).join(', ')}`,
    rows,
    ...(drifted.length === 0 ? {} : {
      drifted: drifted.map((row) => ({ package: row.package, missingMarkers: row.missingMarkers })),
    }),
  }
}

/**
 * 一份契约清单的静态实况：包能否从宿主锚点解析、标记是否还在。
 *
 * 行为契约与客户端 UI 契约共用这一套判定；差别只在清单与展示名。
 *
 * @param hostDir - `.../node_modules/@deepseek-ai` of the host installation.
 * @param contracts - 共享契约清单。
 * @param label - 报告里用的类别名（behavior / client UI）。
 */
function inspectContractList(hostDir, contracts, label) {
  if (hostDir === undefined) return { status: 'unknown', detail: 'host installation not found', rows: [] }
  const rows = contracts.map((contract) => {
    const entry = resolveFromHost(hostDir, contract.package)
    let missingMarkers = []
    if (entry !== undefined && contract.markers.length > 0) {
      try { missingMarkers = readContractMarkers(entry, contract.markers) }
      catch { /* 读不到入口时只报"解析不到"，不额外造一条 canary 结论 */ }
    }
    return {
      package: contract.package,
      feature: contract.feature,
      impact: contract.impact,
      optional: contract.optional === true,
      resolved: entry ?? null,
      missingMarkers,
      ...(contract.manual === undefined ? {} : { manual: contract.manual }),
    }
  })
  const absent = rows.filter((row) => row.resolved === null && !row.optional)
  const drifted = rows.filter((row) => row.missingMarkers.length > 0)
  return {
    status: absent.length === 0 ? 'ok' : 'absent',
    detail: absent.length === 0
      ? `all ${rows.length} ${label} contracts resolvable from the host`
      : `not resolvable from the host: ${absent.map((row) => row.package).join(', ')}`,
    rows,
    ...(drifted.length === 0 ? {} : {
      drifted: drifted.map((row) => ({
        package: row.package,
        missingMarkers: row.missingMarkers.map((marker) => marker.needle),
      })),
    }),
  }
}

/** 宿主行为契约（事件名 / 配置键 / 方言标记）。 */
function inspectBehaviorContracts(hostDir) {
  return inspectContractList(hostDir, HOST_BEHAVIOR_CONTRACTS, 'behavior')
}

/** 宿主客户端 UI 契约（模块加载器 / 插槽名 / 客户端服务）。 */
function inspectClientUiContracts(hostDir) {
  return inspectContractList(hostDir, HOST_CLIENT_UI_CONTRACTS, 'client UI')
}

const MOUNT_HEARTBEAT_FILE = join(process.env.DSH_HOME || join(process.env.USERPROFILE || process.env.HOME || '', '.dsh'), 'tool-management', 'mount.json')
/**
 * 插件的挂载心跳（B3）：apply 成功时由插件写 `hub/mount.json`。
 *
 * 为什么需要它：官方改名 `inject` 里的任何一个服务名时，插件**根本不会 apply**，而且 cordis
 * 对未解析的 inject 不抛错、不打日志（2026-09-20 实测）—— 那种情形下界面上连插件都不见了，
 * 没有任何信号。心跳是唯一的线索：**如果刚重启过 DSH 而这个时间没更新，就说明这一轮插件
 * 没挂上**，下面那份 inject 名单就是要核对的清单。
 *
 * 2026-09-30 审查 §5 F1：把「这一轮挂上没」从"要用户自己记得何时重启"升级成**可计算的结论** ——
 * 插件与宿主同进程，所以心跳里的 `pid` 就是宿主的进程号。于是：
 *   - pid 已不存在 → 那份心跳来自**已经结束**的进程（宿主自那以后重启过）；
 *   - pid 仍在    → 心跳来自**当前正在跑**的宿主，插件这一轮确实 apply 过。
 * 局限如实标注：进程号会被复用，且这里无法取到"该 pid 的启动时刻"（跨平台没有便宜的办法），
 * 所以 `pid 仍在` 只是一个**很强但不是证明**的证据 —— 刚重启过的机器请以 `hostStartedAt` 为准。
 */
function inspectMount() {
  let raw
  try {
    raw = readFileSync(MOUNT_HEARTBEAT_FILE, 'utf8')
  } catch (error) {
    return { status: 'never', detail: `no mount heartbeat at ${MOUNT_HEARTBEAT_FILE} (the plugin has never mounted on this machine)`, file: MOUNT_HEARTBEAT_FILE }
  }
  try {
    const parsed = JSON.parse(raw)
    const pid = Number.isFinite(Number(parsed.pid)) ? Number(parsed.pid) : undefined
    const started = Number.isFinite(Number(parsed.hostStartedAt)) ? Number(parsed.hostStartedAt) : undefined
    const alive = pid === undefined ? undefined : pidAlive(pid)
    const verdict = alive === true
      ? '该心跳来自**当前仍在运行**的宿主进程：插件这一轮已挂载'
      : alive === false
        ? '写入该心跳的宿主进程**已经不在了**：宿主自那以后重启过（若你现在开着 DSH 而面板不见，说明这一轮插件没挂上）'
        : '心跳里没有进程号（旧版本写的），无法判断它是否来自当前这一轮宿主'
    const startedText = started === undefined ? '' : `，宿主进程启动于 ${new Date(started).toISOString()}`
    return {
      status: 'ok',
      at: parsed.at,
      iso: parsed.iso,
      version: parsed.version,
      injects: Array.isArray(parsed.injects) ? parsed.injects : [],
      pid,
      hostStartedAt: started,
      alive,
      file: MOUNT_HEARTBEAT_FILE,
      detail: `last mounted ${parsed.iso ?? '?'} (plugin ${parsed.version ?? '?'})${startedText}${pid === undefined ? '' : `, pid ${pid}`} — ${verdict}`,
    }
  } catch (error) {
    return { status: 'unreadable', detail: `mount heartbeat is not valid JSON: ${String(error)}`, file: MOUNT_HEARTBEAT_FILE }
  }
}

/**
 * 进程号是否仍然存活。`process.kill(pid, 0)` 只做存在性/权限检查、**不发信号**
 * （信号 0 是约定俗成的探测值）。EPERM 说明进程在但属于别的用户 → 仍算存活。
 */
function pidAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return String(error && error.code) === 'EPERM'
  }
}

/**
 * Check the layout assumption against the host's own copy of the backend.
 * `n/a` means the host does not ship/use the JSONL backend, which is not a
 * fault: the adapter simply never claims directory ownership there.
 * @param hostDir - `.../node_modules/@deepseek-ai` of the host installation.
 */
function inspectJsonlLayout(hostDir) {
  if (hostDir === undefined) return { status: 'unknown', detail: 'host installation not found' }
  const entry = resolveFromHost(hostDir, JSONL_LAYOUT_PACKAGE)
  if (entry === undefined) {
    return { status: 'n/a', detail: `${JSONL_LAYOUT_PACKAGE} is not resolvable from the host (this host does not use the JSONL backend)` }
  }
  let source
  try {
    source = readFileSync(entry, 'utf8')
  } catch (error) {
    return { status: 'unknown', detail: `cannot read ${entry}: ${String(error)}` }
  }
  const missing = JSONL_LAYOUT_MARKERS.filter((marker) => !source.includes(marker.needle))
  if (missing.length === 0) return { status: 'ok', detail: `layout markers intact (${entry})` }
  return {
    status: 'drift',
    entry,
    detail: `layout markers missing: ${missing.map((marker) => `"${marker.needle}" (${marker.why})`).join('; ')}`,
    impact: 'session deletion can no longer claim the session directory: it deletes the transcript artifact only and leaves the directory behind',
  }
}

/** Version of a package root, read from its own manifest. */
function versionOf(entry) {
  try {
    const manifest = require.resolve(`${entry}/package.json`)
    return JSON.parse(readFileSync(manifest, 'utf8')).version
  } catch {
    return undefined
  }
}

/**
 * The host installation the plugin is currently attached to.
 *
 * 候选序列直接取 `lib/compat/probe.js` 的 `hostRootCandidates()` —— 与运行时**同一份**
 * （2026-09-30 审查 §5 F10）。此前这里自己写了一份，而且少了桌面版（`resources/app.asar`）
 * 那一条：桌面宿主上会报 "host installation not found"，或拿 npx 缓存里**另一代宿主**当
 * 锚点比出假 SEPARATE COPY。那份逻辑运行时早就修过，doctor 没跟上。
 */
function findHost() {
  for (const candidate of hostRootCandidates()) {
    if (looksLikeHostPackageDir(candidate)) return candidate
  }
  return undefined
}

/**
 * 找不到宿主时的提示。桌面版宿主**装不到 doctor 能看见的地方**（`process.resourcesPath`
 * 只有 electron 进程才有，而这个 CLI 是普通 node），所以这一句要把它说清 —— 否则用户看到
 * 的是一句无从下手的 "host installation not found"。
 */
function hostNotFoundHint() {
  return [
    'no DSH host installation found — 已按以下顺序找过：',
    '  ① 正在运行的宿主入口（仅宿主内可见；CLI 下查不到）与桌面版归档（`resources/app.asar`，仅 electron 进程可见）',
    '  ② $DSH_HOME/profiles/node_modules/@deepseek-ai（或 ~/.dsh/...）',
    '  ③ 全局 npm 前缀（`<prefix>/node_modules/@deepseek-ai` 及其 `dsh/node_modules` 内层）',
    '  ④ 本插件自身位置逐级上溯的 node_modules/@deepseek-ai',
    '  ⑤ npx 缓存 <npm cache>/_npx/*/node_modules/@deepseek-ai',
    '若你用的是**桌面版 DSH**：这是预期结果（归档路径 CLI 读不到），请改在宿主内看「兼容」页的能力探测；',
    '若你用的是 `dsh web`：确认 DSH_HOME 指向正确的档案目录（当前 DSH_HOME=' + (process.env.DSH_HOME || '(未设置)') + '）。',
  ].join('\n')
}

/** 见 AGENTS_MD_REFRESH_MARKERS。只读：从宿主锚点解析官方源码并做字符串包含检查。 */
function inspectAgentsMdRefresh(hostDir) {
  if (hostDir === undefined) return { status: 'unknown', detail: 'host installation not found' }
  const entry = resolveFromHost(hostDir, AGENTS_MD_REFRESH_PACKAGE)
  if (entry === undefined) {
    return { status: 'n/a', detail: `${AGENTS_MD_REFRESH_PACKAGE} is not resolvable from the host (optional: 该宿主不注入工作区指令)` }
  }
  let source
  try {
    source = readFileSync(entry, 'utf8')
  } catch (error) {
    return { status: 'unknown', detail: `cannot read ${entry}: ${String(error)}` }
  }
  const missing = AGENTS_MD_REFRESH_MARKERS.filter((marker) => !source.includes(marker.needle))
  if (missing.length === 0) return { status: 'ok', detail: `refresh markers intact (${entry})` }
  return {
    status: 'drift',
    entry,
    detail: `refresh markers missing: ${missing.map((marker) => `"${marker.needle}" (${marker.why})`).join('; ')}`,
    impact: '「应用提示词预设」可能静默失效：写入全局 AGENTS.md 后官方不再每步重读，旧正文会继续注入模型上下文。请人工复核该包的指令刷新路径。',
  }
}

/**
 * 0.1.5 时代宿主在 `profiles/node_modules` 投影的 junction 树，0.1.7 起不再维护
 * （link-backend 已移除）。npx 升级会删掉旧缓存目录，树里的 junction 全部悬空。
 * 检测：目录在、`dsh/package.json` 却不可达 = 悬空。报告为警告（不影响判定，
 * 宿主已经从 npx 缓存锚点找到了），提示用户可手动删除。
 */
function inspectProfileLinkTree(home) {
  const tree = join(home || process.env.DSH_HOME || join(process.env.USERPROFILE || process.env.HOME || '', '.dsh'), 'profiles', 'node_modules', '@deepseek-ai')
  if (!existsSync(tree)) return { status: 'absent' }
  if (existsSync(join(tree, 'dsh', 'package.json'))) return { status: 'ok' }
  return {
    status: 'dangling',
    detail: `${tree} 存在，但里面的 junction 已悬空（0.1.5 时代的投影，0.1.7 起宿主不再维护）`,
    impact: '宿主发现已改走 npx 缓存锚点，不影响插件运行；这棵树可以手动删除',
  }
}

/**
 * 仓库构建产物与各 profile 里已安装副本的同步状态。
 *
 * 跨卷/不支持硬链接时 sync-profile 只能复制（如实报告，不是错误）；但复制副本不会随
 * `npm run build` 原地更新，doctor 把「链接 / 复制且新鲜 / 已落后」摊开，避免用户改完
 * 源码却发现宿主仍在跑旧副本。
 */
function inspectProfileBuild(home) {
  const repo = join(ROOT, 'lib', 'index.js')
  if (!existsSync(repo)) {
    return { status: 'unknown', detail: 'lib/index.js 不存在（先跑 npm run build）', profiles: [] }
  }
  const profilesDir = join(home || process.env.DSH_HOME || join(process.env.USERPROFILE || process.env.HOME || '', '.dsh'), 'profiles')
  let names = []
  try { names = readdirSync(profilesDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name) } catch { names = [] }
  const repoStat = statSync(repo)
  const rows = []
  for (const profile of names) {
    const file = join(profilesDir, profile, 'node_modules', 'dsh-plugin-tool-management', 'lib', 'index.js')
    if (!existsSync(file)) continue
    const targetStat = statSync(file)
    const linked = repoStat.ino !== 0 && repoStat.ino === targetStat.ino && repoStat.dev === targetStat.dev
    let fresh = linked || (repoStat.size === targetStat.size && readFileSync(repo).equals(readFileSync(file)))
    rows.push({ profile, file, mode: linked ? 'linked' : 'copied', fresh })
  }
  if (rows.length === 0) return { status: 'absent', detail: '没有任何 profile 装着本插件', profiles: [] }
  const stale = rows.filter((row) => !row.fresh)
  if (stale.length > 0) {
    return {
      status: 'stale',
      detail: `${stale.map((r) => r.profile).join('、')} 的 lib/index.js 与仓库构建产物不一致（重跑 npm run build / sync-profile）`,
      profiles: rows,
    }
  }
  return {
    status: rows.every((row) => row.mode === 'linked') ? 'linked' : 'copied',
    detail: rows.every((row) => row.mode === 'linked')
      ? '所有 profile 都与仓库硬链接，构建后原地生效'
      : '部分/全部 profile 为复制同步（跨卷或文件系统不支持硬链接）：改源码后需重跑 npm run build',
    profiles: rows,
  }
}

/**
 * Resolve a package the way the HOST resolves it, by anchoring Node's
 * resolution at the host installation's own manifest rather than guessing a
 * path shape (`main`, `exports` and conditional entries all differ per package).
 * @param hostDir - `.../node_modules/@deepseek-ai` of the host installation.
 * @param name - package name to resolve.
 * @returns the resolved entry file, or undefined when the host cannot see it.
 */
function resolveFromHost(hostDir, name) {
  const anchors = [
    join(hostDir, 'dsh', 'package.json'),
    // 全局 npm 安装的宿主在 `.../@deepseek-ai/dsh/node_modules/@deepseek-ai`，
    // 这一层没有 `dsh` 同级包，锚点要落到上一层的 `dsh/package.json`。
    join(dirname(dirname(hostDir)), 'package.json'),
    join(dirname(hostDir), 'package.json'),
  ]
  for (const anchor of anchors) {
    if (!existsSync(anchor)) continue
    try {
      return createRequire(anchor).resolve(name)
    } catch {
      /* try the next anchor */
    }
  }
  return undefined
}

function inspectPackages() {
  const host = findHost()
  const rows = []
  for (const name of RUNTIME_PACKAGES) {
    let pluginPath
    let pluginVersion
    try {
      pluginPath = require.resolve(name)
      pluginVersion = versionOf(name)
    } catch {
      rows.push({ package: name, resolved: null, hostVersion: undefined, sameFile: false, note: 'unresolvable' })
      continue
    }
    const hostPath = host === undefined ? undefined : resolveFromHost(host, name)
    if (hostPath === undefined) {
      // The host does not expose this package under its own installation
      // (optional peers such as a spawn provider): identity is not comparable
      // and therefore not a blocker.
      rows.push({ package: name, resolved: pluginPath, pluginVersion, hostVersion: undefined, sameFile: null, note: 'not shipped by this host — not comparable' })
      continue
    }
    const sameFile = resolve(hostPath) === resolve(pluginPath)
    rows.push({
      package: name,
      resolved: pluginPath,
      pluginVersion,
      hostVersion: versionAtDir(packageDirUnder(host, name)),
      sameFile,
      note: sameFile ? 'same module as host' : 'SEPARATE COPY',
    })
  }
  return { host: host === undefined ? null : host, rows }
}

/** 目录里的 package.json 版本；读不到返回 null。 */
function versionAtDir(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version ?? null
  } catch {
    return null
  }
}

/** `@deepseek-ai/dsh-x` → `<host>/dsh-x`（host 本身已经是 `.../@deepseek-ai`）。 */
function packageDirUnder(host, name) {
  const parts = name.split('/')
  return join(host, ...parts.slice(1))
}

/**
 * 逐包版本审计：peer 判范围，非 peer 的运行时观测包只比基准。
 *
 * 与兼容页共用 `HOST_PACKAGE_BASELINES`（页面按活宿主算，这里按安装目录算）——
 * 官方只升级 `dsh-system-prompt` 这类非 peer 包时，CLI 也能看见版本偏离。
 */
function inspectPackageVersions(host) {
  if (host === undefined) return []
  return HOST_PACKAGE_BASELINES.map((baseline) => {
    const baselineVersions = baseline.baselineVersions ?? [baseline.baselineVersion]
    const hostVersion = versionAtDir(packageDirUnder(host, baseline.name))
    let pluginVersion = null
    try {
      const resolved = require.resolve(`${baseline.name}/package.json`)
      pluginVersion = JSON.parse(readFileSync(resolved, 'utf8')).version ?? null
    } catch { /* 插件侧没有副本：观测包常态 */ }
    return {
      name: baseline.name,
      peerRange: baseline.peerRange,
      baselineVersion: baseline.baselineVersion,
      baselineVersions: [...baselineVersions],
      hostVersion,
      pluginVersion,
      versionDrift: (hostVersion !== null && !matchesPackageBaseline(baseline, hostVersion))
        || (pluginVersion !== null && !matchesPackageBaseline(baseline, pluginVersion)),
      observed: baseline.observed === true,
    }
  })
}

function inspectCapabilities(host) {
  const rows = []
  for (const capability of CAPABILITY_SOURCES) {
    // Instance-field shapes and behaviour dry-runs need a live host; saying so is
    // the point — silently omitting them used to hide the whole delete route.
    if (capability.runtimeOnly) {
      rows.push({ ...capability, status: 'runtime-only', detail: 'checkable only against a live host (instance fields / behaviour dry-run)' })
      continue
    }
    const loaded = requireCapabilityModule(capability.pkg, host)
    if (loaded.error !== undefined) {
      rows.push({ ...capability, status: 'missing', detail: `package unresolvable: ${loaded.error}` })
      continue
    }
    const mod = loaded.mod
    // Provenance, not a state: host-side read is the normal case for packages the
    // host ships but does not ask plugins to depend on (see requireCapabilityModule).
    const source = loaded.source === 'host' ? '（取自宿主安装）' : ''
    const klass = mod[capability.target]
    if (typeof klass !== 'function') {
      rows.push({ ...capability, status: 'missing', detail: `${capability.target} export not found${source}` })
      continue
    }
    const absent = capability.members.filter((member) => typeof klass.prototype?.[member] !== 'function')
    rows.push({
      ...capability,
      source: loaded.source,
      // An optional slot that is absent is the EXPECTED state on hosts whose
      // official API lacks it — it selects the adapter route, it is not a fault.
      status: absent.length === 0 ? 'ok' : capability.optional ? 'absent-optional' : 'missing',
      detail: absent.length === 0 ? `present${source}`
        : capability.optional ? `absent (optional native slot; adapter route is used): ${absent.join(', ')}${source}`
        : `missing: ${absent.join(', ')}${source}`,
    })
  }
  return rows
}

async function main() {
  const installed = inspectPackages()
  const capabilities = inspectCapabilities(installed.host)
  const jsonlLayout = inspectJsonlLayout(installed.host)
  const agentsMdRefresh = inspectAgentsMdRefresh(installed.host)
  const bareModules = inspectBareHostModules(installed.host)
  const behaviors = inspectBehaviorContracts(installed.host)
  const clientUi = inspectClientUiContracts(installed.host)
  const packageVersions = inspectPackageVersions(installed.host)
  const schemaContracts = inspectStaticSchemaContracts(installed.host ?? null)
  const skillAssets = inspectStaticSkillAssets(installed.host ?? null)
  const mount = inspectMount()
  const linkTree = inspectProfileLinkTree()
  const hubDir = dirname(MOUNT_HEARTBEAT_FILE)
  const storage = await inspectStorageHealth({ hubDir, sidecars: STORAGE_JSON_SIDECARS })
  const profileBuild = inspectProfileBuild(dirname(hubDir))

  const blockers = []
  // `--strict` 的失败项：canary / 布局漂移这类"功能静默降级"的结论。默认只当警告
  // （不影响安装），夜间 canary 传 `--strict` 让它们变成非零退出。
  const strictFailures = []
  for (const row of installed.rows) {
    if (row.resolved === null) blockers.push(`${row.package}: cannot be resolved at all`)
    else if (row.sameFile === false) blockers.push(`${row.package}: the plugin loads a SEPARATE copy — run 'node scripts/host-deps.mjs --fix'`)
  }
  for (const row of capabilities) {
    if (row.status === 'missing') blockers.push(`${row.id}: ${row.detail}`)
  }
  // Layout drift is a warning, not a blocker: the delete path still removes the
  // artifact and re-checks the result, so the outcome is orphaned directories,
  // not data loss. It must still be loud — the runtime only logs it.
  const warnings = []
  // 宿主不再暴露某个运行时裸模块：功能静默降级（不是安装阻塞项），但必须看得见（B3）。
  if (bareModules.status === 'absent') {
    warnings.push(`${bareModules.detail} — the matching feature degrades silently at runtime`)
    strictFailures.push(`bare host modules: ${bareModules.detail}`)
  }
  for (const row of bareModules.drifted ?? []) {
    warnings.push(`${row.package}: canary missing ${row.missingMarkers.join(', ')} — review the contract before trusting that feature`)
    strictFailures.push(`${row.package}: canary missing ${row.missingMarkers.join(', ')}`)
  }
  // 行为契约（事件名 / 配置键 / 方言标记）：包还在、记号没了 = 官方换了实现，功能会静默降级。
  if (behaviors.status === 'absent') {
    warnings.push(`${behaviors.detail} — the matching feature degrades silently at runtime`)
    strictFailures.push(`host behavior contracts: ${behaviors.detail}`)
  }
  for (const row of behaviors.drifted ?? []) {
    const why = behaviors.rows
      .find((item) => item.package === row.package)
      ?.missingMarkers.map((marker) => `"${marker.needle}" (${marker.why})`).join('; ')
    warnings.push(`${row.package}: behavior canary missing ${why ?? row.missingMarkers.join(', ')} — review the contract before trusting that feature`)
    strictFailures.push(`${row.package}: behavior canary missing ${row.missingMarkers.join(', ')}`)
  }
  // 客户端 UI 契约：槽位 / 模块加载器改名会让插件界面整块消失，服务端零报错。
  if (clientUi.status === 'absent') {
    warnings.push(`${clientUi.detail} — the matching plugin UI will not load`)
    strictFailures.push(`client UI contracts: ${clientUi.detail}`)
  }
  for (const row of clientUi.drifted ?? []) {
    const why = clientUi.rows
      .find((item) => item.package === row.package)
      ?.missingMarkers.map((marker) => `"${marker.needle}" (${marker.why})`).join('; ')
    warnings.push(`${row.package}: client UI canary missing ${why ?? row.missingMarkers.join(', ')} — review the contract before trusting that part of the panel`)
    strictFailures.push(`${row.package}: client UI canary missing ${row.missingMarkers.join(', ')}`)
  }
  // 官方技能资产：包还在但 assets 目录形态变了，技能页只会少来源。
  for (const finding of skillAssets) {
    if (finding.state === 'ok' || finding.optional === true) continue
    warnings.push(`${finding.label}: ${finding.detail}`)
    strictFailures.push(`${finding.label}: ${finding.missing.join(', ') || finding.detail}`)
  }
  // 导出 schema 的字段名（MCP 配置键）：canary 只能证明字符串还在，这里读的是权威字段表。
  for (const finding of schemaContracts) {
    if (finding.state === 'ok') continue
    warnings.push(`${finding.label}: ${finding.detail}`)
    strictFailures.push(`${finding.label}: ${finding.missing.join(', ') || finding.detail}`)
  }
  // 版本偏离适配基准：只提示，不阻塞 —— 官方每次发版都会触发，等适配器更新后自然消失。
  const verifiedLabel = VERIFIED_HOST_VERSIONS.join(' / ')
  const driftedVersions = packageVersions.filter((item) => item.versionDrift)
  if (driftedVersions.length > 0) {
    warnings.push(`official package(s) differ from the verified baselines (${verifiedLabel}): `
      + driftedVersions.map((item) => `${item.name}（宿主 ${item.hostVersion ?? '?'}）`).join('、'))
  }
  if (jsonlLayout.status === 'drift') {
    warnings.push(`${JSONL_LAYOUT_PACKAGE}: ${jsonlLayout.detail} — ${jsonlLayout.impact}`)
    strictFailures.push(`${JSONL_LAYOUT_PACKAGE}: layout canary missing`)
  }
  if (agentsMdRefresh.status === 'drift') {
    warnings.push(`${AGENTS_MD_REFRESH_PACKAGE}: ${agentsMdRefresh.detail} — ${agentsMdRefresh.impact}`)
    strictFailures.push(`${AGENTS_MD_REFRESH_PACKAGE}: refresh canary missing`)
  }
  // 宿主版本栅栏（B3）：先判完整功能范围。越界时插件会进入仅更新模式，这比"版本与基准不同"
  // 更严重，必须单独说清楚；范围内的版本差异仍按「差异未知、以实际探测为准」提示。
  const hostVersion = installed.host === null ? null : hostVersionOf(installed.host)
  const hostMode = hostVersion === null ? 'unknown' : hostModeOf(hostVersion)
  if (hostMode === 'update-only') {
    warnings.push(`host DSH ${hostVersion} is outside the full-function range ${SUPPORTED_HOST_RANGE} — the plugin will mount in update-only mode: version and upgrade entry only, all management writes disabled`)
  } else if (hostVersion !== null && !VERIFIED_HOST_VERSIONS.includes(hostVersion)) {
    warnings.push(`host DSH ${hostVersion} differs from the verified (${verifiedLabel}) — capabilities below are probed against what is actually installed; treat the degraded list as authoritative`)
  }
  // 0.1.5 遗留的 junction 树悬空：不影响判定（宿主已从 npx 缓存找到），但要让用户看得见。
  if (linkTree.status === 'dangling') {
    warnings.push(`${linkTree.detail} — ${linkTree.impact}`)
  }
  for (const issue of storage) {
    warnings.push(`storage [${issue.code}] ${issue.path}: ${issue.detail}`)
    if (issue.code !== 'lock.stale' && issue.code !== 'lock.contended') {
      strictFailures.push(`storage [${issue.code}] ${issue.path}: ${issue.detail}`)
    }
  }
  if (profileBuild.status === 'stale') {
    warnings.push(`profile build: ${profileBuild.detail}`)
    strictFailures.push(`profile build: ${profileBuild.detail}`)
  }

  const failed = blockers.length > 0 || (STRICT && strictFailures.length > 0)

  if (JSON_OUT) {
    console.log(JSON.stringify({
      ok: !failed,
      strict: STRICT,
      host: installed.host,
      mode: hostMode,
      verifiedVersion: VERIFIED_HOST_VERSION,
      verifiedVersions: [...VERIFIED_HOST_VERSIONS],
      expectedPeerRange: EXPECTED_PEER_RANGE,
      supportedHostRange: SUPPORTED_HOST_RANGE,
      packages: installed.rows,
      capabilities,
      jsonlLayout,
      agentsMdRefresh,
      bareModules,
      behaviors,
      clientUi,
      packageVersions,
      schemaContracts,
      skillAssets,
      mount,
      linkTree,
      storage,
      profileBuild,
      blockers,
      strictFailures,
      warnings,
    }, null, 2))
    return failed ? 1 : 0
  }

  console.log('dsh-plugin-tool-management — host compatibility doctor')
  if (installed.host === null) {
    console.log('host packages   : (not found)')
    for (const line of hostNotFoundHint().split('\n')) console.log(`                  ${line}`)
  } else {
    console.log(`host packages   : ${installed.host}${hostVersion === null ? '' : ` (DSH ${hostVersion})`}`)
  }
  console.log(`verified against: DSH ${VERIFIED_HOST_VERSIONS.join(' / ')} (install range ${EXPECTED_PEER_RANGE}; full functionality ${SUPPORTED_HOST_RANGE})`)
  console.log('')
  console.log('module identity (plugin vs host):')
  for (const row of installed.rows) {
    const mark = row.sameFile ? 'ok  ' : row.resolved === null ? 'FAIL' : 'WARN'
    console.log(`  [${mark}] ${row.package.padEnd(46)} ${row.pluginVersion ?? '-'}${row.sameFile ? '' : `  <- ${row.note}`}`)
  }
  console.log('')
  console.log('host capabilities:')
  for (const row of capabilities) {
    const mark = row.status === 'ok' ? 'ok  '
      : row.status === 'runtime-only' ? 'n/a '
      : row.status === 'absent-optional' ? 'n/a ' : 'FAIL'
    console.log(`  [${mark}] ${row.id.padEnd(26)} ${row.kind.padEnd(5)} ${row.detail}`)
  }
  console.log('')
  console.log('runtime-required host modules (bare names the plugin resolves at runtime):')
  for (const row of bareModules.rows) {
    const drift = row.missingMarkers.length > 0 ? `  <- canary missing: ${row.missingMarkers.join(', ')}` : ''
    console.log(`  [${row.resolved === null ? 'WARN' : 'ok  '}] ${row.package.padEnd(46)} ${row.resolved ?? 'not resolvable from the host'}${drift}`)
  }
  console.log('')
  console.log('host behavior contracts (event names / config keys / dialect markers):')
  for (const row of behaviors.rows) {
    const mark = row.resolved === null ? (row.optional ? 'n/a ' : 'WARN') : row.missingMarkers.length > 0 ? 'WARN' : 'ok  '
    const drift = row.missingMarkers.length > 0
      ? '  <- canary missing: ' + row.missingMarkers.map((marker) => `"${marker.needle}" (${marker.why})`).join('; ')
      : ''
    console.log(`  [${mark}] ${row.package.padEnd(46)} ${row.resolved ?? (row.optional ? 'not used by this host' : 'not resolvable from the host')}${drift}`)
  }
  console.log('')
  console.log('host client UI contracts (module loader / slots / client services):')
  for (const row of clientUi.rows) {
    const mark = row.resolved === null ? (row.optional ? 'n/a ' : 'WARN') : row.missingMarkers.length > 0 ? 'WARN' : 'ok  '
    const drift = row.missingMarkers.length > 0
      ? '  <- canary missing: ' + row.missingMarkers.map((marker) => `"${marker.needle}" (${marker.why})`).join('; ')
      : ''
    console.log(`  [${mark}] ${row.package.padEnd(46)} ${row.resolved ?? (row.optional ? 'not used by this host' : 'not resolvable from the host')}${drift}`)
  }
  console.log('')
  console.log('official package versions (peer + observed):')
  for (const row of packageVersions) {
    const mark = row.hostVersion === null ? 'n/a ' : row.versionDrift ? 'WARN' : 'ok  '
    const baselineText = row.baselineVersions.length > 1 ? row.baselineVersions.join(' / ') : row.baselineVersion
    console.log(`  [${mark}] ${row.name.padEnd(46)} host=${row.hostVersion ?? '-'}  baseline=${baselineText}  ${row.observed ? '(observed)' : `peer ${row.peerRange}`}`)
  }
  console.log('')
  console.log('host schema contracts (exported field names):')
  if (schemaContracts.length === 0) {
    console.log('  [n/a ] dsh-mcp-client Config not resolvable — nothing to compare')
  } else {
    for (const finding of schemaContracts) {
      console.log(`  [${finding.state === 'ok' ? 'ok  ' : 'WARN'}] ${finding.label}: ${finding.detail}`)
    }
  }
  console.log('')
  console.log('official skill assets (office / sandbox):')
  if (skillAssets.length === 0) {
    console.log('  [n/a ] host installation not found — nothing to compare')
  } else {
    for (const finding of skillAssets) {
      const mark = finding.state === 'ok' ? 'ok  ' : finding.optional === true ? 'n/a ' : 'WARN'
      console.log(`  [${mark}] ${finding.label}: ${finding.detail}`)
    }
  }
  console.log('')
  console.log('plugin mount heartbeat:')
  console.log(`  [${mount.status === 'ok' ? 'ok  ' : mount.status === 'never' ? 'n/a ' : 'WARN'}] ${MOUNT_HEARTBEAT_FILE}`)
  console.log(`         ${mount.detail}`)
  if (Array.isArray(mount.injects) && mount.injects.length !== 0) {
    console.log(`         declared inject services: ${mount.injects.join(', ')}`)
  }
  console.log('')
  console.log('official JSONL session layout (hard-coded by the history adapter):')
  {
    const mark = jsonlLayout.status === 'ok' ? 'ok  ' : jsonlLayout.status === 'drift' ? 'WARN' : 'n/a '
    console.log(`  [${mark}] ${JSONL_LAYOUT_PACKAGE}`)
    console.log(`         ${jsonlLayout.detail}`)
    if (jsonlLayout.impact !== undefined) console.log(`         impact: ${jsonlLayout.impact}`)
  }
  console.log('')
  console.log('official AGENTS.md incremental-refresh contract ("apply preset" depends on it):')
  {
    const mark = agentsMdRefresh.status === 'ok' ? 'ok  ' : agentsMdRefresh.status === 'drift' ? 'WARN' : 'n/a '
    console.log(`  [${mark}] ${AGENTS_MD_REFRESH_PACKAGE}`)
    console.log(`         ${agentsMdRefresh.detail}`)
    if (agentsMdRefresh.impact !== undefined) console.log(`         impact: ${agentsMdRefresh.impact}`)
  }
  console.log('')
  console.log('0.1.5-era profile link projection tree ($DSH_HOME/profiles/node_modules):')
  {
    const mark = linkTree.status === 'ok' ? 'ok  ' : linkTree.status === 'dangling' ? 'WARN' : 'n/a '
    console.log(`  [${mark}] ${linkTree.status}`)
    if (linkTree.detail !== undefined) console.log(`         ${linkTree.detail}`)
    if (linkTree.impact !== undefined) console.log(`         ${linkTree.impact}`)
  }
  console.log('')
  console.log('plugin storage health (hub permissions / write lock / sidecar JSON):')
  if (storage.length === 0) console.log('  [ok  ] no storage issues found')
  else for (const issue of storage) console.log(`  [WARN] [${issue.code}] ${issue.path}: ${issue.detail}`)
  console.log('')
  console.log('plugin profile build sync (hardlink / copied / stale):')
  {
    const mark = profileBuild.status === 'stale' ? 'WARN' : profileBuild.status === 'absent' || profileBuild.status === 'unknown' ? 'n/a ' : 'ok  '
    console.log(`  [${mark}] ${profileBuild.status}: ${profileBuild.detail}`)
    for (const row of profileBuild.profiles) {
      console.log(`         ${row.profile}: ${row.mode}${row.fresh ? '' : ' (stale)'}`)
    }
  }
  console.log('')
  if (warnings.length !== 0) {
    console.log(`${warnings.length} warning(s):`)
    for (const warning of warnings) console.log(`  - ${warning}`)
    console.log('')
  }
  if (blockers.length !== 0) {
    console.log(`${blockers.length} blocker(s):`)
    for (const blocker of blockers) console.log(`  - ${blocker}`)
    return 1
  }
  if (STRICT && strictFailures.length !== 0) {
    console.log(`${strictFailures.length} strict failure(s) (canary / layout drift):`)
    for (const failure of strictFailures) console.log(`  - ${failure}`)
    return 1
  }
  console.log(warnings.length === 0
    ? 'OK — the plugin shares the host modules and every statically checkable capability is present.'
    : `OK with ${warnings.length} warning(s) above — no blockers, but the host has drifted from what an adapter assumes.`)
  return 0
}

process.exitCode = await main()
