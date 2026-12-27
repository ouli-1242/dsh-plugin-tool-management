// 更新检查与安装的宿主桥：完整模式与仅更新模式共用一份。
//
// 版本列表与升级优先走官方 `pluginManager.listVersions` / `updateBundle`：兼容性判定、
// 下载源与代理都由宿主负责。`configuredRegistries` / `registries` / `pluginRegistryProbe.fastest`
// 只服务官方不可用时的内置回退检查。都软取 —— 服务没挂载或字段不在就退化为既有路径。

import type { Context } from '@deepseek-ai/cordis'
import { PACKAGE_NAME, type OfficialVersionList, type UpdateCheckerOptions, type UpdateInstallResult } from './update-check.js'

interface OfficialPluginManagerLike {
  listVersions?(name: string): Promise<unknown>
  updateBundle?(name: string, version: string): Promise<unknown>
  configuredRegistries?: { registry?: unknown; fallbackRegistries?: unknown }
  registries?(): Promise<unknown>
}

function managerOf(ctx: Pick<Context, 'get'>): OfficialPluginManagerLike | undefined {
  try {
    const value = ctx.get('pluginManager')
    return value && typeof value === 'object' ? value as OfficialPluginManagerLike : undefined
  } catch {
    return undefined
  }
}

function errorOf(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return undefined
  const rec = value as Record<string, unknown>
  for (const key of ['diagnostic', 'code', 'message']) {
    if (typeof rec[key] === 'string' && rec[key] !== '') return rec[key] as string
  }
  return undefined
}

/** 官方插件管理器更新面（版本列表 + 安装）。 */
export interface HostOfficialUpdates {
  /** 调 `pluginManager.listVersions(PACKAGE_NAME)`；服务缺席时抛错，由更新检查回退到内置路径。 */
  listVersions(): Promise<OfficialVersionList>
  /** 调 `pluginManager.updateBundle(PACKAGE_NAME, version)`，把结果投影成插件可回执的形状。 */
  install(version: string): Promise<UpdateInstallResult>
}

/** 懒取官方 `pluginManager` 的版本列表与安装入口（服务晚到也能用）。 */
export function hostOfficialUpdates(ctx: Pick<Context, 'get'>, packageName: string = PACKAGE_NAME): HostOfficialUpdates {
  return {
    async listVersions() {
      const manager = managerOf(ctx)
      if (!manager || typeof manager.listVersions !== 'function') throw new Error('宿主未提供 pluginManager.listVersions')
      const raw = await manager.listVersions(packageName)
      if (!raw || typeof raw !== 'object') throw new Error('pluginManager.listVersions 没有返回结果')
      const status = (raw as { status?: unknown }).status
      if (status !== 'listed' && status !== 'refused') throw new Error('pluginManager.listVersions 返回了未知形状')
      return raw as OfficialVersionList
    },
    async install(version) {
      const clean = String(version || '').trim()
      if (!clean) return { ok: false, error: '缺少目标版本' }
      const manager = managerOf(ctx)
      if (!manager || typeof manager.updateBundle !== 'function') {
        return { ok: false, error: '宿主未提供 pluginManager.updateBundle，无法直接更新' }
      }
      let raw: unknown
      try {
        raw = await manager.updateBundle(packageName, clean)
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) }
      }
      const rec = raw && typeof raw === 'object' ? raw as Record<string, any> : {}
      const change = rec.result && typeof rec.result === 'object' ? rec.result as Record<string, any> : {}
      const application = typeof change.application === 'string' ? change.application : undefined
      const step = typeof rec.step === 'string' ? rec.step : undefined
      const ok = step === 'install' && application !== undefined && application !== 'failed' && application !== 'cancelled'
      const restore = rec.restore && typeof rec.restore === 'object' ? rec.restore as Record<string, any> : undefined
      const restored = restore ? restore.application !== 'failed' && restore.application !== 'cancelled' : undefined
      const restoreError = restore ? errorOf(restore.error) || (restore.application === 'failed' ? String(restore.application) : undefined) : undefined
      const warnings = Array.isArray(change.warnings) ? change.warnings.map(String) : undefined
      return {
        ok,
        ...(typeof rec.from === 'string' ? { from: rec.from } : {}),
        to: typeof rec.to === 'string' ? rec.to : clean,
        ...(step ? { step } : {}),
        ...(application ? { application } : {}),
        ...(application === 'restart-required' ? { restartRequired: true } : {}),
        ...(!ok ? { error: errorOf(change.error) || '更新未完成' } : {}),
        ...(restored !== undefined ? { restored } : {}),
        ...(restoreError ? { restoreError } : {}),
        ...(warnings && warnings.length ? { warnings } : {}),
      }
    },
  }
}

/** 宿主侧更新源的读取器；字段与 `createUpdateChecker` 的选项同名，直接展开即可。 */
export function hostUpdateSources(
  ctx: Pick<Context, 'get'>,
): Pick<UpdateCheckerOptions, 'registries' | 'fastest' | 'listVersions'> {
  const official = hostOfficialUpdates(ctx)
  return {
    listVersions: () => official.listVersions(),
    // 先读 `configuredRegistries` 属性，不先调 `registries()`：后者每次都会 spawn
    // `pnpm config get registry`（宿主默认 20 秒超时），而更新检查只等 2.5 秒 —— 冷启动时
    // 会把用户显式配置的私有源丢掉。属性里已经有显式源时不需要 pnpm 的 `resolved`；
    // 只有「没配置第一源、也没有 fallback」的 `.npmrc`-only 机器才回退去问宿主。
    registries: async () => {
      try {
        const manager = managerOf(ctx)
        if (!manager) return null
        const direct = manager.configuredRegistries
        if (direct && typeof direct === 'object') {
          const fallback = Array.isArray(direct.fallbackRegistries)
            ? direct.fallbackRegistries.filter((value): value is string => typeof value === 'string' && value.trim() !== '')
            : []
          const registry = typeof direct.registry === 'string' && direct.registry.trim() !== '' ? direct.registry : null
          if (registry !== null || fallback.length > 0) {
            return { registry, fallbackRegistries: fallback, resolved: null }
          }
        }
        if (typeof manager.registries !== 'function') return null
        const raw = await manager.registries() as
          { registry?: unknown; fallbackRegistries?: unknown; resolved?: unknown } | null
        if (!raw || typeof raw !== 'object') return null
        const fallback = Array.isArray(raw.fallbackRegistries)
          ? raw.fallbackRegistries.filter((value): value is string => typeof value === 'string' && value.trim() !== '')
          : []
        return {
          registry: typeof raw.registry === 'string' && raw.registry.trim() !== '' ? raw.registry : null,
          fallbackRegistries: fallback,
          resolved: typeof raw.resolved === 'string' && raw.resolved.trim() !== '' ? raw.resolved : null,
        }
      } catch { return null }
    },
    fastest: async () => {
      try {
        const probe = ctx.get('pluginRegistryProbe') as { fastest?: () => Promise<unknown> } | undefined
        if (!probe || typeof probe.fastest !== 'function') return null
        const answer = await probe.fastest()
        return typeof answer === 'string' && answer.trim() !== '' ? answer : null
      } catch { return null }
    },
  }
}
