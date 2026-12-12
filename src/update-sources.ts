// 更新检查的宿主下载源：完整模式与仅更新模式共用一份。
//
// 下载源跟宿主走，不自己再定一套：`configuredRegistries` 是宿主安装器自己的配置源
// （第一源 + fallback），`fastest()` 是宿主插件页用的双源测速。两个都软取 —— 服务没挂载
// 或字段不在就返回 null，更新检查退回 npm 官方单源，不因为取不到宿主服务而失败。

import type { Context } from '@deepseek-ai/cordis'
import type { UpdateCheckerOptions } from './update-check.js'

/** 宿主侧更新源的读取器；字段与 `createUpdateChecker` 的选项同名，直接展开即可。 */
export function hostUpdateSources(
  ctx: Pick<Context, 'get'>,
): Pick<UpdateCheckerOptions, 'registries' | 'fastest'> {
  return {
    // 先读 `configuredRegistries` 属性，不先调 `registries()`：后者每次都会 spawn
    // `pnpm config get registry`（宿主默认 20 秒超时），而更新检查只等 2.5 秒 —— 冷启动时
    // 会把用户显式配置的私有源丢掉。属性里已经有显式源时不需要 pnpm 的 `resolved`；
    // 只有「没配置第一源、也没有 fallback」的 `.npmrc`-only 机器才回退去问宿主。
    registries: async () => {
      try {
        const manager = ctx.get('pluginManager') as {
          configuredRegistries?: { registry?: unknown; fallbackRegistries?: unknown }
          registries?: () => Promise<unknown>
        } | undefined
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
