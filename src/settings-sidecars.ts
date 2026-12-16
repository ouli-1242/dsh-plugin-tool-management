// 三份界面设置侧车（inject / scene / slash）的读写与 TTL 缓存。
//
// 正文从 index.ts 的 apply 闭包里整段搬来，一字未改（只去一层缩进，并把五个 apply 作用域
// 名字改成走 deps —— moved-verify 按这三类容差机检）。
//
// 为什么三份缓存仍留在闭包里：本工厂在 apply 的同一位置只调用一次，`let *Cache` 还是
// 「每次 apply 一份」。搬到模块级就变成每进程一份，热更新重进 apply 时旧缓存会被复用 ——
// 那是语义翻转，不是搬家。
import { hubPath } from './hub.js'
import { CATALOG_CAP_DEFAULTS } from './catalog-caps.js'
import type { JsonFileRead } from './mcp/disabled-tools.js'
import { DEFAULT_INJECT_SETTINGS, INJECT_DOMAIN_KEYS, normalizeInjectSettings, type InjectSettings } from './context-inject.js'
import { normalizeSceneSettings, type SceneSettings } from './scene-settings.js'
import { normalizeSlashSettings, type SlashSettings } from './slash-settings.js'
import { normalizeSidebarSettings, type SidebarSettings } from './sidebar-settings.js'

/** 设置侧车的依赖：hub 路径与默认值。 */
export interface SettingsSidecarDeps {
  /** apply 里的路径发现（懒建目录）；本层所有调用点都在 await 之后，不依赖它的定义顺序。 */
  ensurePaths(): Promise<unknown>
  readJsonFile(abs: string): Promise<any>
  /** 严格读：写路径用它区分「文件不存在」与「读坏 / 解析不了」。 */
  readJsonFileStrict(abs: string): Promise<JsonFileRead>
  writeJsonFile(abs: string, data: any): Promise<void>
  /** apply 的串行写锁：设置写入与其余写操作共用同一条队列。 */
  withWriteLock<T>(fn: () => Promise<T>): Promise<T>
  message(e: unknown): string
}

/** 设置侧车的对外面：读写场景 / 侧栏 / `/` 菜单三份设置。 */
export interface SettingsSidecars {
  readInjectSettings(force?: boolean): Promise<InjectSettings>
  injectSettingsSync(): InjectSettings
  injectNoticeOptions(): { domains: Record<string, boolean>; presetDomains: Record<string, string[]> }
  injectSettingsOp(args: any): Promise<any>
  readSceneSettings(force?: boolean): Promise<SceneSettings>
  sceneSettingsOp(args: any): Promise<any>
  readSlashSettings(force?: boolean): Promise<SlashSettings>
  slashSettingsOp(args: any): Promise<any>
  readSidebarSettings(force?: boolean): Promise<SidebarSettings>
  sidebarSettingsOp(args: any): Promise<any>
}

/** 设置类侧车（注入设置、工具表等）的读写门面：读宽松、写严格。 */
export function createSettingsSidecars(deps: SettingsSidecarDeps): SettingsSidecars {
  /**
   * 写路径的 strict read：只有文件不存在才回默认值；读坏 / 解析不了一律拒绝保存。
   * 读路径仍用 lenient read，保证界面能打开（坏文件会以默认值显示）。
   */
  async function readForWrite(abs: string, label: string): Promise<{ ok: true; raw: any } | { ok: false; error: string }> {
    const read = await deps.readJsonFileStrict(abs)
    if (read.status === 'corrupt' || read.status === 'unreadable') {
      return {
        ok: false,
        error: `${label}文件${read.status === 'corrupt' ? '损坏' : '不可读'}，已拒绝保存：${read.error}`,
      }
    }
    return { ok: true, raw: read.status === 'ok' ? read.value : null }
  }

  // 注入设置（侧车 `inject-settings.json`，界面在「兼容」页）：
  //   - domains：默认域开关（旧全局开关；未单独配置的非压制型预设沿用）。
  //   - presetDomains：预设 id → 该预设显式开启的域清单；压制型预设默认全关，键存在即视为
  //     用户明确允许该预设注入。每个预设各自独立，互不影响。
  // 注入器每个 step 都要同步读一次设置 → 走 TTL 缓存；未加载时先给默认值并异步预热。
  const INJECT_SETTINGS_FILE = 'inject-settings.json'
  const INJECT_SETTINGS_TTL_MS = 3000
  let injectSettingsCache: { at: number; value: InjectSettings } | null = null
  async function readInjectSettings(force = false): Promise<InjectSettings> {
    if (injectSettingsCache && !force && Date.now() - injectSettingsCache.at < INJECT_SETTINGS_TTL_MS) return injectSettingsCache.value
    await deps.ensurePaths()
    const raw = await deps.readJsonFile(hubPath(INJECT_SETTINGS_FILE))
    injectSettingsCache = { at: Date.now(), value: normalizeInjectSettings(raw) }
    return injectSettingsCache.value
  }
  /** 同步快照（注入器取用）；还没加载时先返回默认值，并顺手预热一次。 */
  function injectSettingsSync(): InjectSettings {
    if (injectSettingsCache) return injectSettingsCache.value
    void readInjectSettings().catch(() => {})
    return DEFAULT_INJECT_SETTINGS
  }
  /** 边界提示要的注入设置快照（默认域开关 + 各预设的显式域清单）。 */
  const injectNoticeOptions = (): { domains: Record<string, boolean>; presetDomains: Record<string, string[]> } => {
    const s = injectSettingsSync()
    return { domains: s.domains, presetDomains: s.presetDomains }
  }
  async function injectSettingsOp(args: any): Promise<any> {
    // 回包带一份**出厂值**：兼容页的输入框用它当 placeholder 灰显（没配 = 出厂值）。
    // 值只有一份真相（src/catalog-caps.ts），界面不再自己写一份字面量。
    const defaults = { catalogDefaults: CATALOG_CAP_DEFAULTS }
    if (!args || args.set !== true) return { ok: true, settings: await readInjectSettings(), ...defaults }
    await deps.ensurePaths()
    return deps.withWriteLock(async () => {
      const read = await readForWrite(hubPath(INJECT_SETTINGS_FILE), '注入设置')
      if (!read.ok) return read
      const current = normalizeInjectSettings(read.raw)
      const domains = { ...current.domains, ...(args.domains && typeof args.domains === 'object' ? args.domains : {}) }
      const presetDomains = { ...current.presetDomains }
      if (args.presetDomains && typeof args.presetDomains === 'object' && !Array.isArray(args.presetDomains)) {
        // 按预设 id 逐项合并：两个窗口分别改不同预设时互不覆盖。
        for (const [presetId, list] of Object.entries(args.presetDomains)) {
          if (presetId !== '' && Array.isArray(list)) presetDomains[presetId] = list as InjectSettings['presetDomains'][string]
        }
      } else if (typeof args.underSuppressingPresets === 'boolean') {
        // 旧快照恢复：旧单开关按标签语义只代表极简模式。
        if (args.underSuppressingPresets) {
          presetDomains.minimal = INJECT_DOMAIN_KEYS.filter((key) => (domains as Record<string, boolean>)[key] === true)
        } else {
          delete presetDomains.minimal
        }
      }
      const next = normalizeInjectSettings({
        domains,
        presetDomains,
        // 目录上限逐项合并（与 domains 同一条规则）：请求里没带的项沿用当前值。
        // 整个字段缺席（旧客户端）= 完全沿用 current，一行都不动。
        catalogCaps: { ...current.catalogCaps, ...(args.catalogCaps && typeof args.catalogCaps === 'object' ? args.catalogCaps : {}) },
      })
      try {
        await deps.writeJsonFile(hubPath(INJECT_SETTINGS_FILE), next)
      } catch (e) {
        return { ok: false, error: '设置保存失败: ' + deps.message(e) }
      }
      injectSettingsCache = { at: Date.now(), value: next }
      return { ok: true, settings: next, ...defaults }
    })
  }

  // 场景页的界面设置（侧车 `scene-settings.json`）：目前只有一项 —— 进入场景前要不要先弹
  // 那张「会改什么」的卡。它纯粹是界面提示，所以**不进场景冻结**（锁着场景的人在场景页
  // 照样能关掉提醒，那与五个管理域的只读无关）。
  const SCENE_SETTINGS_FILE = 'scene-settings.json'
  const SCENE_SETTINGS_TTL_MS = 3000
  let sceneSettingsCache: { at: number; value: SceneSettings } | null = null
  async function readSceneSettings(force = false): Promise<SceneSettings> {
    if (sceneSettingsCache && !force && Date.now() - sceneSettingsCache.at < SCENE_SETTINGS_TTL_MS) return sceneSettingsCache.value
    await deps.ensurePaths()
    const raw = await deps.readJsonFile(hubPath(SCENE_SETTINGS_FILE))
    const value = normalizeSceneSettings(raw)
    sceneSettingsCache = { at: Date.now(), value }
    return value
  }
  async function sceneSettingsOp(args: any): Promise<any> {
    if (!args || args.set !== true) return { ok: true, settings: await readSceneSettings() }
    await deps.ensurePaths()
    return deps.withWriteLock(async () => {
      const read = await readForWrite(hubPath(SCENE_SETTINGS_FILE), '场景设置')
      if (!read.ok) return read
      const current = normalizeSceneSettings(read.raw)
      const next = normalizeSceneSettings({
        enterPreview: typeof args.enterPreview === 'boolean' ? args.enterPreview : current.enterPreview,
      })
      try {
        await deps.writeJsonFile(hubPath(SCENE_SETTINGS_FILE), next)
      } catch (e) {
        return { ok: false, error: '设置保存失败: ' + deps.message(e) }
      }
      sceneSettingsCache = { at: Date.now(), value: next }
      return { ok: true, settings: next }
    })
  }

  // 斜杠命令入口的开关（侧车 `slash-settings.json`）：两段各一颗 —— 「工具」与「快捷提示词」。
  // 判据与 `scene-settings` 同一条 —— 它是入口开关、不是管理动作，所以不冻结；读侧不带 `set`
  // 时是纯读（客户端 boot 时必问一次，不能要令牌）。
  const SLASH_SETTINGS_FILE = 'slash-settings.json'
  const SLASH_SETTINGS_TTL_MS = 3000
  let slashSettingsCache: { at: number; value: SlashSettings } | null = null
  async function readSlashSettings(force = false): Promise<SlashSettings> {
    if (slashSettingsCache && !force && Date.now() - slashSettingsCache.at < SLASH_SETTINGS_TTL_MS) return slashSettingsCache.value
    await deps.ensurePaths()
    const raw = await deps.readJsonFile(hubPath(SLASH_SETTINGS_FILE))
    const value = normalizeSlashSettings(raw)
    slashSettingsCache = { at: Date.now(), value }
    return value
  }
  async function slashSettingsOp(args: any): Promise<any> {
    if (!args || args.set !== true) return { ok: true, settings: await readSlashSettings() }
    await deps.ensurePaths()
    return deps.withWriteLock(async () => {
      const read = await readForWrite(hubPath(SLASH_SETTINGS_FILE), '斜杠入口设置')
      if (!read.ok) return read
      const current = normalizeSlashSettings(read.raw)
      const next = normalizeSlashSettings({
        tools: typeof args.tools === 'boolean' ? args.tools : current.tools,
        quickPrompts: typeof args.quickPrompts === 'boolean' ? args.quickPrompts : current.quickPrompts,
      })
      try {
        await deps.writeJsonFile(hubPath(SLASH_SETTINGS_FILE), next)
      } catch (e) {
        return { ok: false, error: '设置保存失败: ' + deps.message(e) }
      }
      slashSettingsCache = { at: Date.now(), value: next }
      return { ok: true, settings: next }
    })
  }
  // 侧栏入口的开关（侧车 `sidebar-settings.json`）：只一项 —— 侧栏里挂不挂本插件那一行。
  // 与 `slash-settings` 同规格：入口开关，不冻结；读侧不带 `set` 是纯读（客户端 boot 时
  // 必问一次决定注不注册，那一次不能要令牌，否则没配令牌的宿主上这个入口永远出不来）。
  const SIDEBAR_SETTINGS_FILE = 'sidebar-settings.json'
  const SIDEBAR_SETTINGS_TTL_MS = 3000
  let sidebarSettingsCache: { at: number; value: SidebarSettings } | null = null
  async function readSidebarSettings(force = false): Promise<SidebarSettings> {
    if (sidebarSettingsCache && !force && Date.now() - sidebarSettingsCache.at < SIDEBAR_SETTINGS_TTL_MS) return sidebarSettingsCache.value
    await deps.ensurePaths()
    const raw = await deps.readJsonFile(hubPath(SIDEBAR_SETTINGS_FILE))
    const value = normalizeSidebarSettings(raw)
    sidebarSettingsCache = { at: Date.now(), value }
    return value
  }
  async function sidebarSettingsOp(args: any): Promise<any> {
    if (!args || args.set !== true) return { ok: true, settings: await readSidebarSettings() }
    await deps.ensurePaths()
    return deps.withWriteLock(async () => {
      const read = await readForWrite(hubPath(SIDEBAR_SETTINGS_FILE), '侧栏入口设置')
      if (!read.ok) return read
      const current = normalizeSidebarSettings(read.raw)
      const next = normalizeSidebarSettings({
        enabled: typeof args.enabled === 'boolean' ? args.enabled : current.enabled,
      })
      try {
        await deps.writeJsonFile(hubPath(SIDEBAR_SETTINGS_FILE), next)
      } catch (e) {
        return { ok: false, error: '设置保存失败: ' + deps.message(e) }
      }
      sidebarSettingsCache = { at: Date.now(), value: next }
      return { ok: true, settings: next }
    })
  }
  return {
    readInjectSettings,
    injectSettingsSync,
    injectNoticeOptions,
    injectSettingsOp,
    readSceneSettings,
    sceneSettingsOp,
    readSlashSettings,
    slashSettingsOp,
    readSidebarSettings,
    sidebarSettingsOp,
  }
}
