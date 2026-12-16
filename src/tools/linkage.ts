// 联动规则域的 model 工具 `linkage_manager`：列规则与目录、保存 / 删除 / 启停规则。
//
// 写操作走 auditOps（冻结闸 + 流水）与确认卡（confirm-gate 按 action 判定）；
// list 是只读，不弹确认。规则是全局一份，动作落层跟着触发发生的作用域走（见 linkage/engine.ts）。

import { text, type ToolDomainDeps } from './deps.js'

/** 联动规则工具要的依赖：联动域 op 表（经 auditOps 包装）。 */
export interface LinkageToolDeps extends ToolDomainDeps {
  linkageOps: Record<string, (args: any) => Promise<any>>
}

function clip(value: unknown, max: number): string {
  const s = String(value ?? '')
  return s.length > max ? s.slice(0, max - 1) + '…' : s
}

function formatTrigger(trigger: any): string {
  if (!trigger || typeof trigger !== 'object') return '(invalid)'
  if (trigger.kind === 'toggle') {
    return `toggle ${trigger.domain}「${trigger.key}」 ${trigger.on ? 'on' : 'off'}`
  }
  if (trigger.kind === 'scene') return `scene ${trigger.action} 「${trigger.scene}」`
  if (trigger.kind === 'workspace') return `workspace 「${trigger.workspace}」`
  return JSON.stringify(trigger)
}

function formatAction(action: any): string {
  if (!action || typeof action !== 'object') return '(invalid)'
  if (action.kind === 'toggle') {
    return `toggle ${action.domain}「${action.key}」 = ${action.enabled ? 'on' : 'off'}`
  }
  if (action.kind === 'scene') {
    return action.action === 'exit' ? 'scene exit' : `scene enter 「${action.scene}」`
  }
  if (action.kind === 'prompt') {
    return action.action === 'unapply' ? 'prompt unapply' : `prompt apply 「${action.presetId}」`
  }
  return JSON.stringify(action)
}

function formatRules(rules: any[]): string {
  if (!rules || rules.length === 0) return 'Linkage rules: (none)'
  return 'Linkage rules (' + rules.length + '):\n' + rules.map((rule) => {
    const name = rule && rule.name ? ' ' + String(rule.name) : ''
    const actions = Array.isArray(rule && rule.actions) ? rule.actions.map(formatAction).join('; ') : ''
    return `- ${rule.id} [${rule.enabled ? 'on' : 'off'}]${name}\n  when: ${formatTrigger(rule.trigger)}\n  do: ${actions}`
  }).join('\n')
}

function formatCatalog(catalog: any): string {
  const lines: string[] = ['Catalog (use these exact keys in rules):']
  const domains = ['mcp', 'skills', 'subagents', 'quickPrompts', 'memory']
  for (const domain of domains) {
    const items: any[] = catalog && catalog.toggle && Array.isArray(catalog.toggle[domain]) ? catalog.toggle[domain] : []
    const textItems = items.map((item) => {
      const label = item && item.label && item.label !== item.key ? ' (' + clip(item.label, 60) + ')' : ''
      const hint = item && item.hint ? ' — ' + clip(item.hint, 100) : ''
      return String(item && item.key) + label + hint
    })
    lines.push('toggle.' + domain + ': ' + (textItems.length ? textItems.join(' | ') : '(none)'))
  }
  const scenes: any[] = catalog && Array.isArray(catalog.scenes) ? catalog.scenes : []
  lines.push('scenes: ' + (scenes.length ? scenes.map((name) => clip(name, 100)).join(' | ') : '(none)'))
  const presets: any[] = catalog && Array.isArray(catalog.presets) ? catalog.presets : []
  lines.push('presets: ' + (presets.length
    ? presets.map((p) => String(p && p.key) + (p && p.hint ? ' — ' + clip(p.hint, 100) : '')).join(' | ')
    : '(none)'))
  const workspaces: any[] = catalog && Array.isArray(catalog.workspaces) ? catalog.workspaces : []
  lines.push('workspaces: ' + (workspaces.length
    ? workspaces.map((w) => String(w && w.key) + (w && w.label ? ' (' + clip(w.label, 60) + ')' : '')).join(' | ')
    : '(none)'))
  return lines.join('\n')
}

async function listLinkage(deps: LinkageToolDeps): Promise<string> {
  const rulesRes: any = await deps.linkageOps['linkage-list']({})
  if (!rulesRes || rulesRes.ok === false) throw new Error((rulesRes && rulesRes.error) || 'failed to read linkage rules')
  const catalogRes: any = await deps.linkageOps['linkage-catalog']({})
  const catalogText = catalogRes && catalogRes.ok !== false && catalogRes.catalog
    ? formatCatalog(catalogRes.catalog)
    : 'Catalog unavailable: ' + ((catalogRes && catalogRes.error) || 'unknown error')
  return formatRules(rulesRes.rules || []) + '\n\n' + catalogText
}

/** 注册联动规则工具（`linkage_manager`）。 */
export function buildLinkageTools(deps: LinkageToolDeps): void {
  const { defineTool, register } = deps
  register(defineTool({
    name: 'linkage_manager',
    description:
      'Manage linkage rules: when a trigger fires, run its actions once; actions never trigger other rules. '
      + 'Rules are global; actions land on the scope layer where the trigger happened. '
      + '`list` returns every rule plus the catalog of exact keys (MCP servers, skills, subagents, quick prompts, memories, scenes, AGENTS.md presets, workspaces). '
      + '`save` creates a rule (omit id) or replaces one (with id); `remove` deletes one; `toggle` enables or disables one. '
      + 'Trigger shapes: {kind:"toggle",domain:"mcp"|"skills"|"subagents"|"quickPrompts"|"memory",key,on:boolean}, '
      + '{kind:"scene",scene,action:"enter"|"exit"}, {kind:"workspace",workspace}. '
      + 'Action shapes: {kind:"toggle",domain,key,enabled:boolean}, {kind:"scene",action:"enter",scene} or {kind:"scene",action:"exit"}, '
      + '{kind:"prompt",action:"apply",presetId} or {kind:"prompt",action:"unapply"}. '
      + 'Saving, removing and toggling ask the user to confirm first; list does not. Only on the user\'s instruction.',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: ['list', 'save', 'remove', 'toggle'],
        description: 'list = rules + catalog; save = create or update; remove = delete a rule; toggle = enable/disable a rule.',
      },
      id: { type: 'string', description: 'Rule id (for save update, remove, toggle). Omit on save to create a new rule.' },
      name: { type: 'string', description: 'Rule name (optional, ≤80 chars).' },
      enabled: { type: 'boolean', description: 'For toggle: true/false. For save: rule enabled state (default true on create).' },
      trigger: {
        type: 'object',
        additionalProperties: true,
        description: 'Trigger: {kind:"toggle",domain,key,on} | {kind:"scene",scene,action} | {kind:"workspace",workspace}. Use exact keys from list.',
      },
      actions: {
        type: 'array',
        items: { type: 'object', additionalProperties: true },
        description: 'Actions to run once when the trigger fires: {kind:"toggle",domain,key,enabled} | {kind:"scene",action,scene?} | {kind:"prompt",action,presetId?}. At least one.',
      },
    },
    output: { schema: { type: 'string' }, render: (_a, v) => text(String(v)) },
    async execute(args: any) {
      const action = String((args && args.action) || '').trim()
      if (action === 'list') return await listLinkage(deps)
      if (action === 'save') {
        const payload: Record<string, unknown> = {}
        if (args && args.id !== undefined && args.id !== null && String(args.id).trim() !== '') payload.id = String(args.id).trim()
        if (args && args.name !== undefined && args.name !== null) payload.name = String(args.name)
        if (args && args.enabled !== undefined && args.enabled !== null) payload.enabled = args.enabled
        if (args && args.trigger !== undefined) payload.trigger = args.trigger
        if (args && args.actions !== undefined) payload.actions = args.actions
        const r: any = await deps.linkageOps['linkage-save'](payload)
        if (!r || r.ok === false) throw new Error((r && r.error) || 'failed to save the linkage rule')
        return 'OK: saved linkage rule.\n' + formatRules(r.rules || [])
      }
      if (action === 'remove') {
        const id = String((args && args.id) || '').trim()
        if (id === '') throw new Error('missing argument: id')
        const r: any = await deps.linkageOps['linkage-remove']({ id })
        if (!r || r.ok === false) throw new Error((r && r.error) || 'failed to remove the linkage rule')
        return 'OK: removed linkage rule ' + id + '.\n' + formatRules(r.rules || [])
      }
      if (action === 'toggle') {
        const id = String((args && args.id) || '').trim()
        if (id === '') throw new Error('missing argument: id')
        if (typeof (args && args.enabled) !== 'boolean') throw new Error('missing argument: enabled (true/false)')
        const r: any = await deps.linkageOps['linkage-toggle']({ id, enabled: args.enabled })
        if (!r || r.ok === false) throw new Error((r && r.error) || 'failed to toggle the linkage rule')
        return 'OK: linkage rule ' + id + ' is now ' + (args.enabled ? 'enabled' : 'disabled') + '.\n' + formatRules(r.rules || [])
      }
      throw new Error('unknown action: ' + (action === '' ? '(missing)' : action) + ' — use list, save, remove or toggle')
    },
  }))
}
