// 联动执行器：事件命中启用分组后，把组内其余成员同步到事件状态（开或关）。
//
// 成员动作一律走 handlers（或 index 里包装好的 op），保持冻结闸、场景档案同步与审计；
// 动作执行期间用 AsyncLocalStorage 抑制重入 —— 同步改到的条目不会再触发下一轮联动。

import { AsyncLocalStorage } from 'node:async_hooks'
import {
  groupMatchesEvent,
  memberMatchesEvent,
  type LinkageDomain,
  type LinkageEvent,
  type LinkageLayer,
  type LinkageMember,
} from './rules.js'
import type { LinkageStore } from './store.js'

const DOMAIN_LABELS: Record<LinkageDomain, string> = {
  skills: '技能',
  mcp: 'MCP 服务器',
  scenes: '场景',
  prompts: '提示词',
  subagents: '子智能体',
  memory: '记忆',
}

/** 触发层当前状态读取器：只回答成员此刻是开还是关；undefined = 读不到。 */
export interface LinkageStateReader {
  isOn(member: LinkageMember): Promise<boolean | undefined>
}

/** 联动执行器的依赖。 */
export interface LinkageEngineDeps {
  store: LinkageStore
  /** 全部 HTTP op 的最终实现（含门禁与场景档案同步）。 */
  handlers: Record<string, (args: any) => Promise<any>>
  /** 技能键 `<root>/<声明名>` → core 启停 op 要的 root 与目录名。 */
  skillTarget(key: string): Promise<{ root: string; name: string } | undefined>
  /** 读取触发层各成员当前状态，用于跳过已在目标状态的成员。 */
  stateReader(layer: LinkageLayer): Promise<LinkageStateReader>
  /** 错误转人话。 */
  message(e: unknown): string
}

/** 一次触发的同步结果：命中分组 id 与需要并进主回执的警告。 */
export interface LinkageFireResult {
  fired: string[]
  warnings: string[]
}

/** 联动执行器。 */
export interface LinkageEngine {
  /** 当前是否在联动动作执行中（用于抑制重入）。 */
  active(): boolean
  /** 同步命中分组；成员失败 / 被拦截写入 warnings，不回滚已成功的成员。 */
  fire(event: LinkageEvent, layer: LinkageLayer): Promise<LinkageFireResult>
}

function memberIdentity(member: LinkageMember): string {
  return member.domain + '\u0000' + member.key
}

function memberLabel(member: LinkageMember): string {
  if (member.domain === 'prompts') {
    if (member.key.startsWith('preset:')) return `提示词预设「${member.key.slice(7)}」`
    if (member.key.startsWith('quick:')) return `快捷提示词「${member.key.slice(6)}」`
  }
  return `${DOMAIN_LABELS[member.domain]}「${member.key}」`
}

/** 创建联动执行器。 */
export function createLinkageEngine(deps: LinkageEngineDeps): LinkageEngine {
  const running = new AsyncLocalStorage<boolean>()

  function handlerOf(name: string): (args: any) => Promise<any> {
    const handler = deps.handlers[name]
    if (handler === undefined) throw new Error('联动缺少所需 op：' + name)
    return handler
  }

  async function runMember(member: LinkageMember, on: boolean, layer: LinkageLayer): Promise<any> {
    if (member.domain === 'skills') {
      if (layer.kind === 'session') {
        return await handlerOf('scope-set')({ sessionId: layer.sessionId, domain: 'skills', key: member.key, value: on })
      }
      const target = await deps.skillTarget(member.key)
      if (target === undefined) return { ok: false, error: `技能不存在：${member.key}` }
      return await handlerOf(on ? 'skill-enable' : 'skill-disable')({ root: target.root, name: target.name })
    }
    if (member.domain === 'mcp') {
      if (layer.kind === 'session') {
        return await handlerOf('scope-set')({ sessionId: layer.sessionId, domain: 'mcp', key: member.key, value: on })
      }
      return await handlerOf('scope-intent-set')({ domain: 'mcp', key: member.key, value: on ? 'on' : 'off' })
    }
    if (member.domain === 'scenes') {
      if (layer.kind === 'session') {
        return await handlerOf('scope-set')({ sessionId: layer.sessionId, domain: 'scene', value: on ? member.key : null })
      }
      return await handlerOf('rules-set-active')({ scenes: on ? [member.key] : [] })
    }
    if (member.domain === 'prompts') {
      if (member.key.startsWith('quick:')) {
        const id = member.key.slice(6)
        if (layer.kind === 'session') {
          return await handlerOf('scope-set')({ sessionId: layer.sessionId, domain: 'quickPrompts', key: id, value: on })
        }
        return await handlerOf('quickprompt-toggle')({ id, enabled: on })
      }
      if (!member.key.startsWith('preset:') || member.key.slice(7) === '') {
        return { ok: false, error: `未知提示词条目：${member.key}` }
      }
      const presetId = member.key.slice(7)
      if (layer.kind === 'session') {
        return on
          ? await handlerOf('scope-prompt-set')({ sessionId: layer.sessionId, action: 'apply', presetId })
          : await handlerOf('scope-prompt-set')({ sessionId: layer.sessionId, action: 'unapply' })
      }
      return on
        ? await handlerOf('agentsmd-apply')({ id: presetId })
        : await handlerOf('agentsmd-unapply')({})
    }
    if (member.domain === 'subagents') {
      if (layer.kind === 'session') {
        return await handlerOf('scope-set')({ sessionId: layer.sessionId, domain: 'subagents', key: member.key, value: on })
      }
      return await handlerOf('subagent-toggle')({ name: member.key, enabled: on })
    }
    if (layer.kind === 'session') {
      return await handlerOf('scope-set')({ sessionId: layer.sessionId, domain: 'memory', key: member.key, value: on })
    }
    return await handlerOf('rules-toggle')({ id: member.key, enabled: on })
  }

  async function fire(event: LinkageEvent, layer: LinkageLayer): Promise<LinkageFireResult> {
    if (running.getStore() === true) return { fired: [], warnings: [] }
    let groups
    try {
      const state = await deps.store.read()
      groups = state.groups.filter((group) => groupMatchesEvent(group, event))
    } catch (e) {
      return { fired: [], warnings: ['读取联动规则失败：' + deps.message(e)] }
    }
    if (groups.length === 0) return { fired: [], warnings: [] }
    return running.run(true, async () => {
      const fired: string[] = []
      const warnings: string[] = []
      let reader: LinkageStateReader
      try {
        reader = await deps.stateReader(layer)
      } catch {
        reader = { isOn: async () => undefined }
      }
      const applied = new Map<string, boolean>()
      for (const group of groups) {
        fired.push(group.id)
        for (const member of group.members) {
          if (memberMatchesEvent(member, event)) continue
          const id = memberIdentity(member)
          let current: boolean | undefined
          if (applied.has(id)) current = applied.get(id)
          else {
            try {
              current = await reader.isOn(member)
            } catch {
              current = undefined
            }
          }
          if (current === event.on) continue
          const actionText = `同步${event.on ? '开启' : '关闭'}${memberLabel(member)}`
          let res: any
          try {
            res = await runMember(member, event.on, layer)
          } catch (e) {
            warnings.push(`联动：${actionText}失败（${deps.message(e)}）`)
            continue
          }
          if (!res || res.ok === false) {
            const reason = res && typeof res.error === 'string' && res.error !== '' ? res.error : '未知错误'
            warnings.push(`联动：${actionText}失败（${reason}）`)
            continue
          }
          applied.set(id, event.on)
          if (Array.isArray(res.warnings)) {
            for (const warning of res.warnings) {
              if (typeof warning === 'string' && warning !== '') {
                warnings.push(`联动：${actionText}：${warning}`)
              }
            }
          }
          if (typeof res.sceneSyncError === 'string' && res.sceneSyncError !== '') {
            warnings.push(`联动：${actionText}成功，但${res.sceneSyncError}`)
          }
        }
      }
      return { fired, warnings }
    })
  }

  return { active: () => running.getStore() === true, fire }
}
