// 联动分组域的 model 工具 `linkage_manager`：列分组与目录、保存 / 删除 / 启停分组。
//
// 写操作走 auditOps（冻结闸 + 流水）与确认卡（confirm-gate 按 action 判定）；
// list 是只读，不弹确认。分组是全局一份，同步动作落层跟着触发发生的作用域走（见 linkage/engine.ts）。

import { text, type ToolDomainDeps } from './deps.js'

/** 联动分组工具要的依赖：联动域 op 表（经 auditOps 包装）。 */
export interface LinkageToolDeps extends ToolDomainDeps {
  linkageOps: Record<string, (args: any) => Promise<any>>
}

const CATALOG_DOMAINS = ['skills', 'mcp', 'scenes', 'prompts', 'subagents', 'memory']

function clip(value: unknown, max: number): string {
  const s = String(value ?? '')
  return s.length > max ? s.slice(0, max - 1) + '…' : s
}

function formatMember(member: any): string {
  if (!member || typeof member !== 'object') return '(invalid)'
  return `${member.domain}「${member.key}」`
}

function formatGroups(groups: any[]): string {
  if (!groups || groups.length === 0) return 'Linkage groups: (none)'
  return 'Linkage groups (' + groups.length + '):\n' + groups.map((group) => {
    const members = Array.isArray(group && group.members) ? group.members.map(formatMember).join(', ') : ''
    const name = group && typeof group.name === 'string' && group.name !== '' ? ` name: ${clip(group.name, 80)}` : ''
    return `- ${group.id} [${group.enabled ? 'on' : 'off'}]${name} members: ${members}`
  }).join('\n')
}

function formatCatalog(catalog: any): string {
  const lines: string[] = ['Catalog (use these exact keys in members):']
  for (const domain of CATALOG_DOMAINS) {
    const items: any[] = catalog && catalog.domains && Array.isArray(catalog.domains[domain]) ? catalog.domains[domain] : []
    const textItems = items.map((item) => {
      const label = item && item.label && item.label !== item.key ? ' (' + clip(item.label, 60) + ')' : ''
      const hint = item && item.hint ? ' — ' + clip(item.hint, 100) : ''
      return String(item && item.key) + label + hint
    })
    lines.push(domain + ': ' + (textItems.length ? textItems.join(' | ') : '(none)'))
  }
  return lines.join('\n')
}

function linkageOp(deps: LinkageToolDeps, name: string): (args: any) => Promise<any> {
  const op = deps.linkageOps[name]
  if (op === undefined) throw new Error('missing linkage op: ' + name)
  return op
}

async function listLinkage(deps: LinkageToolDeps): Promise<string> {
  const listRes: any = await linkageOp(deps, 'linkage-list')({})
  if (!listRes || listRes.ok === false) throw new Error((listRes && listRes.error) || 'failed to read linkage groups')
  const catalogRes: any = await linkageOp(deps, 'linkage-catalog')({})
  const catalogText = catalogRes && catalogRes.ok !== false && catalogRes.catalog
    ? formatCatalog(catalogRes.catalog)
    : 'Catalog unavailable: ' + ((catalogRes && catalogRes.error) || 'unknown error')
  return formatGroups(listRes.groups || []) + '\n\n' + catalogText
}

/** 注册联动分组工具（`linkage_manager`）。 */
export function buildLinkageTools(deps: LinkageToolDeps): void {
  const { defineTool, register } = deps
  register(defineTool({
    name: 'linkage_manager',
    description:
      'Manage global linkage groups: members stay in sync — when any member is turned on or off, the rest of the group follows; members already in that state are left alone; sync actions never trigger other groups and apply to the scope layer where the change happened. '
      + 'Domains: skills, mcp, scenes, prompts (keys: preset:<id> | quick:<id>), subagents, memory. list returns all groups plus the catalog of exact keys. Writes ask the user to confirm; use only on the user\'s instruction.',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: ['list', 'save', 'remove', 'toggle'],
        description: 'list: groups + catalog; save: create/update; remove; toggle.',
      },
      id: { type: 'string', description: 'Group id (save update, remove, toggle).' },
      name: { type: 'string', description: 'save: optional display name (max 80 chars); empty clears it on update.' },
      enabled: { type: 'boolean', description: 'toggle: target state. save: enabled state (default true on create).' },
      members: {
        type: 'array',
        items: { type: 'object', additionalProperties: true },
        description: '2–16 unique members: [{domain, key}], domains: skills | mcp | scenes | prompts | subagents | memory. Use exact catalog keys; prompts use preset:<id> or quick:<id>.',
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
        if (args && args.members !== undefined) payload.members = args.members
        const r: any = await linkageOp(deps, 'linkage-save')(payload)
        if (!r || r.ok === false) throw new Error((r && r.error) || 'failed to save the linkage group')
        return 'OK: saved linkage group.\n' + formatGroups(r.groups || [])
      }
      if (action === 'remove') {
        const id = String((args && args.id) || '').trim()
        if (id === '') throw new Error('missing argument: id')
        const r: any = await linkageOp(deps, 'linkage-remove')({ id })
        if (!r || r.ok === false) throw new Error((r && r.error) || 'failed to remove the linkage group')
        return 'OK: removed linkage group ' + id + '.\n' + formatGroups(r.groups || [])
      }
      if (action === 'toggle') {
        const id = String((args && args.id) || '').trim()
        if (id === '') throw new Error('missing argument: id')
        if (typeof (args && args.enabled) !== 'boolean') throw new Error('missing argument: enabled (true/false)')
        const r: any = await linkageOp(deps, 'linkage-toggle')({ id, enabled: args.enabled })
        if (!r || r.ok === false) throw new Error((r && r.error) || 'failed to toggle the linkage group')
        return 'OK: linkage group ' + id + ' is now ' + (args.enabled ? 'enabled' : 'disabled') + '.\n' + formatGroups(r.groups || [])
      }
      throw new Error('unknown action: ' + (action === '' ? '(missing)' : action) + ' — use list, save, remove or toggle')
    },
  }))
}
