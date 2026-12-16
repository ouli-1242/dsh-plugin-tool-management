// 联动规则执行器：事件命中启用规则后顺序执行动作，动作不再触发其他规则。
//
// 动作一律走 handlers（或 index 里包装好的 op），保持冻结闸、场景档案同步与审计；
// 动作执行期间用 AsyncLocalStorage 抑制重入 —— 开关动作改到的条目不会再触发下一轮联动。

import { AsyncLocalStorage } from 'node:async_hooks'
import {
  ruleMatchesEvent,
  type LinkageAction,
  type LinkageEvent,
  type LinkageLayer,
  type LinkageToggleDomain,
} from './rules.js'
import type { LinkageStore } from './store.js'

const DOMAIN_LABELS: Record<LinkageToggleDomain, string> = {
  mcp: 'MCP 服务器',
  skills: '技能',
  subagents: '子智能体',
  quickPrompts: '快捷提示词',
  memory: '记忆',
}

/** 联动执行器的依赖。 */
export interface LinkageEngineDeps {
  store: LinkageStore
  /** 全部 HTTP op 的最终实现（含门禁与场景档案同步）。 */
  handlers: Record<string, (args: any) => Promise<any>>
  /** 技能键 `<root>/<声明名>` → core 启停 op 要的 root 与目录名。 */
  skillTarget(key: string): Promise<{ root: string; name: string } | undefined>
  /** 错误转人话。 */
  message(e: unknown): string
}

/** 一次触发的结果：命中规则 id 与需要并进主回执的警告。 */
export interface LinkageFireResult {
  fired: string[]
  warnings: string[]
}

/** 联动规则执行器。 */
export interface LinkageEngine {
  /** 当前是否在联动动作执行中（用于抑制重入）。 */
  active(): boolean
  /** 执行命中规则；动作失败 / 被拦截写入 warnings，不回滚已成功的动作。 */
  fire(event: LinkageEvent, layer: LinkageLayer): Promise<LinkageFireResult>
}

function actionLabel(action: LinkageAction): string {
  if (action.kind === 'toggle') {
    return `${action.enabled ? '开启' : '关闭'}${DOMAIN_LABELS[action.domain]}「${action.key}」`
  }
  if (action.kind === 'scene') {
    return action.action === 'enter' ? `进入场景「${action.scene ?? ''}」` : '退出当前场景'
  }
  return action.action === 'apply' ? `应用提示词「${action.presetId ?? ''}」` : '取消应用提示词'
}

/** 创建联动执行器。 */
export function createLinkageEngine(deps: LinkageEngineDeps): LinkageEngine {
  const running = new AsyncLocalStorage<boolean>()

  async function runAction(action: LinkageAction, layer: LinkageLayer): Promise<any> {
    const h = deps.handlers
    if (action.kind === 'toggle') {
      if (layer.kind === 'session') {
        return await h['scope-set']({ sessionId: layer.sessionId, domain: action.domain, key: action.key, value: action.enabled })
      }
      if (action.domain === 'mcp') {
        return await h['scope-intent-set']({ domain: 'mcp', key: action.key, value: action.enabled ? 'on' : 'off' })
      }
      if (action.domain === 'skills') {
        const target = await deps.skillTarget(action.key)
        if (target === undefined) return { ok: false, error: `技能不存在：${action.key}` }
        return await h[action.enabled ? 'skill-enable' : 'skill-disable']({ root: target.root, name: target.name })
      }
      if (action.domain === 'subagents') {
        return await h['subagent-toggle']({ name: action.key, enabled: action.enabled })
      }
      if (action.domain === 'quickPrompts') {
        return await h['quickprompt-toggle']({ id: action.key, enabled: action.enabled })
      }
      return await h['rules-toggle']({ id: action.key, enabled: action.enabled })
    }
    if (action.kind === 'scene') {
      if (action.action === 'enter' && (action.scene === undefined || action.scene === '')) {
        return { ok: false, error: '缺少场景名' }
      }
      if (layer.kind === 'session') {
        return await h['scope-set']({ sessionId: layer.sessionId, domain: 'scene', value: action.action === 'enter' ? action.scene : null })
      }
      return await h['rules-set-active']({ scenes: action.action === 'enter' && action.scene !== undefined ? [action.scene] : [] })
    }
    if (action.action === 'apply' && (action.presetId === undefined || action.presetId === '')) {
      return { ok: false, error: '缺少提示词预设 id' }
    }
    if (layer.kind === 'session') {
      return action.action === 'apply'
        ? await h['scope-prompt-set']({ sessionId: layer.sessionId, action: 'apply', presetId: action.presetId })
        : await h['scope-prompt-set']({ sessionId: layer.sessionId, action: 'unapply' })
    }
    return action.action === 'apply'
      ? await h['agentsmd-apply']({ id: action.presetId })
      : await h['agentsmd-unapply']({})
  }

  async function fire(event: LinkageEvent, layer: LinkageLayer): Promise<LinkageFireResult> {
    if (running.getStore() === true) return { fired: [], warnings: [] }
    let rules
    try {
      const state = await deps.store.read()
      rules = state.rules.filter((rule) => ruleMatchesEvent(rule, event))
    } catch (e) {
      return { fired: [], warnings: ['读取联动规则失败：' + deps.message(e)] }
    }
    if (rules.length === 0) return { fired: [], warnings: [] }
    return running.run(true, async () => {
      const fired: string[] = []
      const warnings: string[] = []
      for (const rule of rules) {
        fired.push(rule.id)
        const name = rule.name !== '' ? rule.name : rule.id
        for (const action of rule.actions) {
          let res: any
          try {
            res = await runAction(action, layer)
          } catch (e) {
            warnings.push(`联动「${name}」：${actionLabel(action)}失败（${deps.message(e)}）`)
            continue
          }
          if (!res || res.ok === false) {
            const reason = res && typeof res.error === 'string' && res.error !== '' ? res.error : '未知错误'
            warnings.push(`联动「${name}」：${actionLabel(action)}失败（${reason}）`)
            continue
          }
          if (Array.isArray(res.warnings)) {
            for (const warning of res.warnings) {
              if (typeof warning === 'string' && warning !== '') {
                warnings.push(`联动「${name}」：${actionLabel(action)}：${warning}`)
              }
            }
          }
          if (typeof res.sceneSyncError === 'string' && res.sceneSyncError !== '') {
            warnings.push(`联动「${name}」：${actionLabel(action)}成功，但${res.sceneSyncError}`)
          }
        }
      }
      return { fired, warnings }
    })
  }

  return { active: () => running.getStore() === true, fire }
}
