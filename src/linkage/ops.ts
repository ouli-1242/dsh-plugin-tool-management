// 联动分组的 HTTP ops：列分组、列可选目录、保存 / 删除 / 启停分组。

import { isValidGroupId, newGroupId, validateGroupInput, type LinkageDomain, type LinkageGroup } from './rules.js'
import type { LinkageStore } from './store.js'

/** 目录里的一项（key 是分组里要填的键，label 是展示名）。 */
export interface LinkageCatalogItem {
  key: string
  label: string
  hint?: string
  /** 技能域：来源展示元数据，客户端按 `root.<localeKey>` 本地化来源名。 */
  source?: { key: string; kind?: string; localeKey?: string; label?: string; projectName?: string; path?: string }
}

/** 编辑器与模型工具用的可选目录。 */
export interface LinkageCatalog {
  domains: Record<LinkageDomain, LinkageCatalogItem[]>
  /** 有场景锁定时联动只读；缺省 = 未锁定。 */
  anyLocked?: boolean
}

/** 联动分组 op 的依赖。 */
export interface LinkageOpsDeps {
  store: LinkageStore
  /** 读当前可选目录（六个域的条目）；读不到的部分返回空数组。 */
  catalog(): Promise<LinkageCatalog>
}

/** 联动分组域的 op 表。 */
export function buildLinkageOps(deps: LinkageOpsDeps): Record<string, (args: any) => Promise<any>> {
  return {
    'linkage-list': async () => {
      const state = await deps.store.read()
      return { ok: true, groups: state.groups }
    },
    'linkage-catalog': async () => {
      try {
        return { ok: true, catalog: await deps.catalog() }
      } catch (e) {
        return { ok: false, error: '读取联动目录失败: ' + String((e && (e as Error).message) || e) }
      }
    },
    'linkage-save': async (args: any) => {
      const parsed = validateGroupInput(args)
      if (!parsed.ok) return { ok: false, error: parsed.error }
      const input = parsed.value
      const now = new Date().toISOString()
      let saved: LinkageGroup | undefined
      const res = await deps.store.mutate((current) => {
        if (input.id !== undefined) {
          const index = current.groups.findIndex((group) => group.id === input.id)
          if (index < 0) throw new Error('联动不存在: ' + input.id)
          const prev = current.groups[index]
          if (prev === undefined) throw new Error('联动不存在: ' + input.id)
          saved = {
            id: prev.id,
            name: input.name ?? prev.name,
            enabled: input.enabled ?? prev.enabled,
            members: input.members,
            updatedAt: now,
          }
          const groups = current.groups.slice()
          groups[index] = saved
          return { version: 2, groups }
        }
        const existing = new Set(current.groups.map((group) => group.id))
        let id = newGroupId()
        while (existing.has(id)) id = newGroupId()
        saved = {
          id,
          name: input.name ?? '',
          enabled: input.enabled ?? true,
          members: input.members,
          updatedAt: now,
        }
        return { version: 2, groups: [...current.groups, saved] }
      })
      if (!res.ok) return { ok: false, error: res.error }
      return { ok: true, group: saved, groups: res.state.groups }
    },
    'linkage-remove': async (args: any) => {
      const id = args && args.id
      if (!isValidGroupId(id)) return { ok: false, error: '缺少或非法的联动 id' }
      const res = await deps.store.mutate((current) => {
        if (!current.groups.some((group) => group.id === id)) throw new Error('联动不存在: ' + id)
        return { version: 2, groups: current.groups.filter((group) => group.id !== id) }
      })
      if (!res.ok) return { ok: false, error: res.error }
      return { ok: true, groups: res.state.groups }
    },
    'linkage-toggle': async (args: any) => {
      const id = args && args.id
      if (!isValidGroupId(id)) return { ok: false, error: '缺少或非法的联动 id' }
      if (typeof (args && args.enabled) !== 'boolean') return { ok: false, error: '缺少参数：enabled 必须是布尔值' }
      const enabled = args.enabled === true
      const now = new Date().toISOString()
      let saved: LinkageGroup | undefined
      const res = await deps.store.mutate((current) => {
        const index = current.groups.findIndex((group) => group.id === id)
        if (index < 0) throw new Error('联动不存在: ' + id)
        const prev = current.groups[index]
        if (prev === undefined) throw new Error('联动不存在: ' + id)
        saved = { ...prev, enabled, updatedAt: now }
        const groups = current.groups.slice()
        groups[index] = saved
        return { version: 2, groups }
      })
      if (!res.ok) return { ok: false, error: res.error }
      return { ok: true, group: saved, groups: res.state.groups }
    },
  }
}
