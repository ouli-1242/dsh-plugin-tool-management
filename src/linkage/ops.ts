// 联动规则的 HTTP ops：列规则、列可选目录、保存 / 删除 / 启停规则。

import { isValidRuleId, newRuleId, validateRuleInput, type LinkageRule, type LinkageToggleDomain } from './rules.js'
import type { LinkageStore } from './store.js'

/** 目录里的一项（key 是规则里要填的键，label 是展示名）。 */
export interface LinkageCatalogItem {
  key: string
  label: string
  hint?: string
}

/** 规则编辑器与模型工具用的可选目录。 */
export interface LinkageCatalog {
  toggle: Record<LinkageToggleDomain, LinkageCatalogItem[]>
  scenes: string[]
  presets: LinkageCatalogItem[]
  workspaces: LinkageCatalogItem[]
}

/** 联动规则 op 的依赖。 */
export interface LinkageOpsDeps {
  store: LinkageStore
  /** 读当前可选目录（各域条目 / 场景 / 预设 / 工作区）；读不到的部分返回空数组。 */
  catalog(): Promise<LinkageCatalog>
}

/** 联动规则域的 op 表。 */
export function buildLinkageOps(deps: LinkageOpsDeps): Record<string, (args: any) => Promise<any>> {
  return {
    'linkage-list': async () => {
      const state = await deps.store.read()
      return { ok: true, rules: state.rules }
    },
    'linkage-catalog': async () => {
      try {
        return { ok: true, catalog: await deps.catalog() }
      } catch (e) {
        return { ok: false, error: '读取联动目录失败: ' + String((e && (e as Error).message) || e) }
      }
    },
    'linkage-save': async (args: any) => {
      const parsed = validateRuleInput(args)
      if (!parsed.ok) return { ok: false, error: parsed.error }
      const input = parsed.value
      const now = new Date().toISOString()
      let saved: LinkageRule | undefined
      const res = await deps.store.mutate((current) => {
        if (input.id !== undefined) {
          const index = current.rules.findIndex((rule) => rule.id === input.id)
          if (index < 0) throw new Error('联动不存在: ' + input.id)
          const prev = current.rules[index]
          saved = {
            id: prev.id,
            name: input.name ?? prev.name,
            enabled: input.enabled ?? prev.enabled,
            trigger: input.trigger,
            actions: input.actions,
            updatedAt: now,
          }
          const rules = current.rules.slice()
          rules[index] = saved
          return { version: 1, rules }
        }
        const existing = new Set(current.rules.map((rule) => rule.id))
        let id = newRuleId()
        while (existing.has(id)) id = newRuleId()
        saved = {
          id,
          name: input.name ?? '',
          enabled: input.enabled ?? true,
          trigger: input.trigger,
          actions: input.actions,
          updatedAt: now,
        }
        return { version: 1, rules: [...current.rules, saved] }
      })
      if (!res.ok) return { ok: false, error: res.error }
      return { ok: true, rule: saved, rules: res.state.rules }
    },
    'linkage-remove': async (args: any) => {
      const id = args && args.id
      if (!isValidRuleId(id)) return { ok: false, error: '缺少或非法的规则 id' }
      const res = await deps.store.mutate((current) => {
        if (!current.rules.some((rule) => rule.id === id)) throw new Error('联动不存在: ' + id)
        return { version: 1, rules: current.rules.filter((rule) => rule.id !== id) }
      })
      if (!res.ok) return { ok: false, error: res.error }
      return { ok: true, rules: res.state.rules }
    },
    'linkage-toggle': async (args: any) => {
      const id = args && args.id
      if (!isValidRuleId(id)) return { ok: false, error: '缺少或非法的规则 id' }
      if (typeof (args && args.enabled) !== 'boolean') return { ok: false, error: '缺少参数：enabled 必须是布尔值' }
      const enabled = args.enabled === true
      const now = new Date().toISOString()
      let saved: LinkageRule | undefined
      const res = await deps.store.mutate((current) => {
        const index = current.rules.findIndex((rule) => rule.id === id)
        if (index < 0) throw new Error('联动不存在: ' + id)
        saved = { ...current.rules[index], enabled, updatedAt: now }
        const rules = current.rules.slice()
        rules[index] = saved
        return { version: 1, rules }
      })
      if (!res.ok) return { ok: false, error: res.error }
      return { ok: true, rule: saved, rules: res.state.rules }
    },
  }
}
