// 官方 MCP 服务桥：把宿主的 `mcpManager` / `configEditor` / `pluginManager` 收成
// MCP 管理域能直接消费的只读快照与写操作。
//
// 为什么单独一层：官方把 MCP 配置拆成两处（manager 行的 `config.servers` 与
// `@deepseek-ai/dsh-mcp-manager/server` 行），读写入口、开关手段、生命周期各不相同；
// MCP 管理域只认「一行服务器」，翻译放在这里。写操作每次现查 `configEditor.configuration()`，
// 不缓存 Loader entry 句柄（条目热重载后会换对象，旧句柄会被 ConfigEditor 拒绝）。

/** 官方 MCP 管理器行的模块名。 */
export const OFFICIAL_MCP_MANAGER_MODULE = '@deepseek-ai/dsh-mcp-manager'
/** 官方单服务器行的模块名。 */
export const OFFICIAL_MCP_SERVER_ROW_MODULE = '@deepseek-ai/dsh-mcp-manager/server'
/** 官方 web/desktop 组合里 MCP 管理器行的 id。 */
export const OFFICIAL_MCP_MANAGER_ENTRY_ID = 'mcp-manager'

/** 官方 manager 配置项的来源标记。 */
export const OFFICIAL_MANAGER_SOURCE = 'manager'
/** 官方 server row 的来源标记。 */
export const OFFICIAL_ROW_SOURCE = 'row'
/** 官方 manager 配置项在插件侧行列表里的稳定 id 前缀。 */
export const OFFICIAL_MANAGER_ID_PREFIX = 'mcp-config:'

/** 只读活动所需的最小 Loader entry 结构。 */
export interface OfficialLoaderEntry {
  /** Cordis Loader entry 的完整标识（嵌套 include 下带父级前缀；pluginManager 用它寻址）。 */
  readonly id?: string
  options: {
    id: string
    name?: string
    config?: unknown
  }
  disabled?: boolean
  fiber?: {
    state?: number
  }
}

/** 官方 `configEditor` 的最小结构面。 */
export interface OfficialConfigEditorService {
  configuration(): Array<{
    entry: OfficialLoaderEntry
    inherited: Record<string, unknown>
    override: Record<string, unknown>
    inserted: boolean
  }>
  edit(
    entry: OfficialLoaderEntry,
    change: (current: Record<string, unknown>, inherited: Record<string, unknown>) => Record<string, unknown>,
  ): Promise<void>
  editRow(
    entry: OfficialLoaderEntry,
    change: (current: Record<string, unknown>, inherited: Record<string, unknown>) => Record<string, unknown>,
  ): Promise<void>
  insert(row: { id: string; name: string; config: Record<string, unknown> }): Promise<void>
  remove(entry: OfficialLoaderEntry): Promise<void>
}

/** 官方管理器的运行状态（联合类型按结构读，不引入官方包依赖）。 */
export interface OfficialMcpStatusLike {
  state?: string
  reason?: string
  lastError?: string
  error?: string
  result?: unknown
  attempt?: number
}

/** 官方 `mcpManager` 的最小结构面。 */
export interface OfficialMcpManagerService {
  list(): Array<{ name: string; configured: boolean; status: OfficialMcpStatusLike }>
  restart(name: string): Promise<void>
}

/** 官方 `pluginManager` 的最小结构面。 */
export interface OfficialPluginManagerService {
  setPluginEnabled(id: string, enabled: boolean): Promise<{ application?: string; error?: { diagnostic?: string; code?: string } }>
}

/** 懒取官方服务（允许服务晚于插件 apply 就绪）。 */
export interface OfficialMcpServiceSource {
  configEditor(): OfficialConfigEditorService | undefined
  mcpManager(): OfficialMcpManagerService | undefined
  pluginManager(): OfficialPluginManagerService | undefined
}

/** 官方 manager 的一台服务器。 */
export interface OfficialManagerServer {
  source: typeof OFFICIAL_MANAGER_SOURCE
  id: string
  serverName: string
  entry: Record<string, unknown>
  enabled: boolean
  disabled: boolean
  live: OfficialLive
}

/** 官方 server row 的一台服务器。 */
export interface OfficialServerRow {
  source: typeof OFFICIAL_ROW_SOURCE
  id: string
  serverName: string
  config: Record<string, unknown>
  inserted: boolean
  disabled: boolean
  live: OfficialLive
}

/** 官方状态投影成插件行的 `live` 形状。 */
export interface OfficialLive {
  enabled: boolean
  phase: 'active' | 'loading' | 'failed' | 'disposed'
  status?: string
  error?: string
}

/** 一次快照：官方两处来源的服务器与运行状态。 */
export interface OfficialMcpSnapshot {
  available: boolean
  managerEntryFound: boolean
  servers: OfficialManagerServer[]
  rows: OfficialServerRow[]
  errors: string[]
}

/** MCP 管理域用到的官方桥接面。 */
export interface OfficialMcpBridge {
  /** 官方 `configEditor` 与 `mcpManager` 是否都在场。 */
  available(): boolean
  /** 读配置与状态（不写任何东西，失败收进 `errors`）。 */
  snapshot(): Promise<OfficialMcpSnapshot>
  /** 在 manager 的 `config.servers` 新增一台（带 `enabled`）。 */
  addManagerServer(serverName: string, entry: Record<string, unknown>): Promise<void>
  /** 改 manager 的一台；改名时同时移动键。 */
  updateManagerServer(oldName: string, serverName: string, entry: Record<string, unknown>): Promise<void>
  /** 设置 manager 的一台启停意图。 */
  setManagerServerEnabled(serverName: string, enabled: boolean): Promise<void>
  /** 从 manager 的 `config.servers` 删除一台。 */
  removeManagerServer(serverName: string): Promise<void>
  /** 当前宿主能否创建 server row；默认禁用需要 `pluginManager` 在插入后关闭行。 */
  canInsertServerRow(enabled?: boolean): boolean
  /** 插入一条 `@deepseek-ai/dsh-mcp-manager/server` 行（config 不含 `enabled`）；`enabled: false` 会在插入后立刻关闭，关闭失败回滚。 */
  insertServerRow(serverName: string, config: Record<string, unknown>, options?: { enabled?: boolean }): Promise<string>
  /** 改一条 server row 的配置（保留行 id）。 */
  updateServerRow(id: string, serverName: string, config: Record<string, unknown>): Promise<void>
  /** 用官方插件管理器开关一条 server row。 */
  setServerRowEnabled(id: string, enabled: boolean): Promise<void>
  /** 删除一条 profile 插入的 server row。 */
  removeServerRow(id: string): Promise<void>
  /** 让官方管理器重建一台连接。 */
  restart(serverName: string): Promise<void>
  /** 批量开关官方 manager 配置项与 server row（一次 manager 编辑 + 逐行 pluginManager）。 */
  setAllEnabled(enabled: boolean, include: { managers: boolean; rows: boolean }): Promise<{ changed: string[]; failures: string[] }>
}

/** 安全取对象。 */
export function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 官方 manager 配置项在插件侧的稳定 id。 */
export function officialManagerRowId(serverName: string): string {
  return OFFICIAL_MANAGER_ID_PREFIX + serverName
}

/**
 * 官方运行状态 → 插件行的 `live` 形状。
 *
 * `connected` 才叫 active；`disabled` 与配置停用都归 disposed；`failed` 和等待凭据/授权
 * 归 failed（后者附状态名，界面至少能看出不是普通掉线）；其余（connecting / reconnecting /
 * 无状态）都算 loading，沿用现有「启动中」呼吸灯。
 */
export function mapOfficialLive(status: OfficialMcpStatusLike | undefined, disabled: boolean): OfficialLive {
  const state = status && typeof status.state === 'string' ? status.state : ''
  if (state === 'connected') return { enabled: true, phase: 'active', status: state }
  if (state === 'disabled') return { enabled: false, phase: 'disposed', status: state }
  if (state === 'failed') {
    const error = (typeof status?.lastError === 'string' && status.lastError)
      || (typeof status?.error === 'string' && status.error)
      || (typeof status?.reason === 'string' && status.reason)
      || 'failed'
    return { enabled: !disabled, phase: 'failed', status: state, error }
  }
  if (state === 'waiting-credentials' || state === 'waiting-authorization') {
    return { enabled: !disabled, phase: 'failed', status: state, error: state }
  }
  if (disabled) return { enabled: false, phase: 'disposed', ...(state ? { status: state } : {}) }
  return { enabled: true, phase: 'loading', ...(state ? { status: state } : {}) }
}

/** 从官方原始配置生成插件表单要的扁平字段。 */
export function fieldsOfOfficialConfig(config: Record<string, unknown>): {
  transport: 'stdio' | 'streamable-http'
  url: string | null
  command: string | null
  args: string[] | null
  env: Record<string, string> | null
  headers: Record<string, string> | null
  toolCallTimeoutMs?: number
} {
  const transport: 'stdio' | 'streamable-http' = config.transport === 'stdio' ? 'stdio' : 'streamable-http'
  const strMap = (value: unknown): Record<string, string> | null => {
    const rec = recordOf(value)
    const keys = Object.keys(rec)
    if (!keys.length) return null
    const out: Record<string, string> = {}
    for (const key of keys) out[key] = String(rec[key])
    return out
  }
  const strList = (value: unknown): string[] | null => {
    if (!Array.isArray(value)) return null
    return value.map((item) => String(item))
  }
  const toolCallTimeoutMs = typeof config.toolCallTimeoutMs === 'number' && Number.isFinite(config.toolCallTimeoutMs)
    ? config.toolCallTimeoutMs
    : undefined
  return {
    transport,
    url: transport === 'streamable-http' && typeof config.url === 'string' ? config.url : null,
    command: transport === 'stdio' && typeof config.command === 'string' ? config.command : null,
    args: transport === 'stdio' ? strList(config.args) : null,
    env: transport === 'stdio' ? strMap(config.env) : null,
    headers: transport === 'streamable-http' ? strMap(config.headers) : null,
    ...(toolCallTimeoutMs === undefined ? {} : { toolCallTimeoutMs }),
  }
}

/**
 * 由插件表单字段构造官方条目。
 *
 * 表单没建模的官方字段（`cwd` / `oauth` / `reconnect` / `toolLoading` / `startupTimeoutMs` /
 * `closeTimeoutMs` 与 `toolCallTimeoutMs`）从旧条目原样带回，避免一次「编辑」静默删掉。
 * server row 不接受 `enabled`，构造时剥掉。
 */
export function buildOfficialEntry(
  form: {
    transport: 'stdio' | 'streamable-http'
    url?: string
    headers?: Record<string, string>
    command?: string
    args?: string[]
    env?: Record<string, string>
  },
  options: {
    previous?: Record<string, unknown>
    enabled?: boolean
    forRow?: boolean
  } = {},
): Record<string, unknown> {
  const previous = options.previous || {}
  const out: Record<string, unknown> = {}
  const modeled = new Set(['serverName', 'transport', 'url', 'headers', 'command', 'args', 'env', 'enabled'])
  for (const [key, value] of Object.entries(previous)) {
    if (modeled.has(key)) continue
    out[key] = value
  }
  out.transport = form.transport
  if (form.transport === 'streamable-http') {
    out.url = String(form.url || '')
    out.headers = form.headers || {}
    delete out.command
    delete out.args
    delete out.env
  } else {
    out.command = String(form.command || '')
    out.args = form.args || []
    out.env = form.env || {}
    delete out.url
    delete out.headers
  }
  if (options.forRow) delete out.enabled
  else out.enabled = options.enabled !== false && (options.enabled === true || previous.enabled !== false)
  return out
}

function findManagerEntry(editor: OfficialConfigEditorService): OfficialLoaderEntry | undefined {
  const rows = editor.configuration()
  return rows.find((row) => row.entry.options.name === OFFICIAL_MCP_MANAGER_MODULE)?.entry
    || rows.find((row) => row.entry.options.id === OFFICIAL_MCP_MANAGER_ENTRY_ID)?.entry
}

function findServerRow(editor: OfficialConfigEditorService, id: string): { entry: OfficialLoaderEntry; inserted: boolean; config: Record<string, unknown> } | undefined {
  const found = editor.configuration().find((row) => row.entry.options.name === OFFICIAL_MCP_SERVER_ROW_MODULE && row.entry.options.id === id)
  if (!found) return undefined
  return { entry: found.entry, inserted: found.inserted, config: recordOf(found.entry.options.config) }
}

/** 用懒取服务建官方桥。 */
export function createOfficialMcpBridge(source: OfficialMcpServiceSource): OfficialMcpBridge {
  const editor = () => source.configEditor()
  const manager = () => source.mcpManager()

  async function snapshot(): Promise<OfficialMcpSnapshot> {
    const ed = editor()
    const mgr = manager()
    if (!ed || !mgr) return { available: false, managerEntryFound: false, servers: [], rows: [], errors: [] }
    const errors: string[] = []
    let statuses = new Map<string, OfficialMcpStatusLike>()
    try {
      for (const item of mgr.list()) statuses.set(item.name, item.status)
    } catch (e) {
      errors.push('mcpManager.list: ' + messageOf(e))
    }
    let configuration: ReturnType<OfficialConfigEditorService['configuration']> = []
    try {
      configuration = ed.configuration()
    } catch (e) {
      errors.push('configEditor.configuration: ' + messageOf(e))
      return { available: true, managerEntryFound: false, servers: [], rows: [], errors }
    }
    const managerRow = configuration.find((row) => row.entry.options.name === OFFICIAL_MCP_MANAGER_MODULE)
      || configuration.find((row) => row.entry.options.id === OFFICIAL_MCP_MANAGER_ENTRY_ID)
    const servers: OfficialManagerServer[] = []
    if (managerRow) {
      const config = recordOf(managerRow.entry.options.config)
      const entries = recordOf(config.servers)
      for (const [serverName, rawEntry] of Object.entries(entries)) {
        const entry = recordOf(rawEntry)
        const enabled = entry.enabled !== false
        servers.push({
          source: OFFICIAL_MANAGER_SOURCE,
          id: officialManagerRowId(serverName),
          serverName,
          entry,
          enabled,
          disabled: !enabled,
          live: mapOfficialLive(statuses.get(serverName), !enabled),
        })
      }
    }
    const rows: OfficialServerRow[] = []
    for (const item of configuration) {
      if (item.entry.options.name !== OFFICIAL_MCP_SERVER_ROW_MODULE) continue
      const config = recordOf(item.entry.options.config)
      const id = item.entry.options.id
      const serverName = typeof config.serverName === 'string' && config.serverName ? config.serverName : id
      const disabled = item.entry.disabled === true
      const status = statuses.get(serverName)
      const failedToLoad = !disabled && !status && item.entry.fiber !== undefined && item.entry.fiber.state !== 2
      const live: OfficialLive = failedToLoad
        ? { enabled: true, phase: 'failed', status: 'failed', error: 'load' }
        : mapOfficialLive(status, disabled)
      rows.push({
        source: OFFICIAL_ROW_SOURCE,
        id,
        serverName,
        config,
        inserted: item.inserted,
        disabled,
        live,
      })
    }
    return { available: true, managerEntryFound: !!managerRow, servers, rows, errors }
  }

  async function mutateManagerServers(
    mutate: (servers: Record<string, Record<string, unknown>>) => void,
  ): Promise<void> {
    const ed = editor()
    if (!ed) throw new Error('宿主未提供 configEditor')
    const entry = findManagerEntry(ed)
    if (!entry) throw new Error('未找到官方 mcp-manager 配置行')
    await ed.edit(entry, (current) => {
      const next = structuredClone(current || {}) as Record<string, unknown>
      const servers: Record<string, Record<string, unknown>> = {}
      for (const [name, value] of Object.entries(recordOf(next.servers))) servers[name] = recordOf(value)
      mutate(servers)
      next.servers = servers
      return next
    })
  }

  function needManager(): OfficialMcpManagerService {
    const mgr = manager()
    if (!mgr) throw new Error('宿主未提供 mcpManager')
    return mgr
  }

  return {
    available: () => !!editor() && !!manager(),
    snapshot,
    async addManagerServer(serverName, entry) {
      await mutateManagerServers((servers) => {
        if (Object.prototype.hasOwnProperty.call(servers, serverName)) throw new Error('serverName "' + serverName + '" 已存在')
        servers[serverName] = entry
      })
    },
    async updateManagerServer(oldName, serverName, entry) {
      await mutateManagerServers((servers) => {
        if (oldName !== serverName) {
          if (Object.prototype.hasOwnProperty.call(servers, serverName)) throw new Error('serverName "' + serverName + '" 已被其他服务占用')
          delete servers[oldName]
        }
        servers[serverName] = entry
      })
    },
    async setManagerServerEnabled(serverName, enabled) {
      await mutateManagerServers((servers) => {
        if (!Object.prototype.hasOwnProperty.call(servers, serverName)) throw new Error('未找到条目 ' + serverName)
        servers[serverName] = { ...servers[serverName], enabled }
      })
    },
    async removeManagerServer(serverName) {
      await mutateManagerServers((servers) => {
        if (!Object.prototype.hasOwnProperty.call(servers, serverName)) throw new Error('未找到条目 ' + serverName)
        delete servers[serverName]
      })
    },
    canInsertServerRow(enabled = false) {
      if (!editor() || !manager()) return false
      return enabled || !!source.pluginManager()
    },
    async insertServerRow(serverName, config, options = {}) {
      const ed = editor()
      if (!ed) throw new Error('宿主未提供 configEditor')
      const enabled = options.enabled !== false
      if (!enabled && !source.pluginManager()) throw new Error('宿主未提供 pluginManager，无法创建默认关闭的服务器行')
      const baseId = 'mcp-server-' + serverName.toLowerCase().replace(/[^a-z0-9_-]/g, '-')
      const ids = new Set(ed.configuration().map((row) => row.entry.options.id))
      let id = baseId
      let n = 2
      while (ids.has(id)) { id = baseId + '-' + n; n++ }
      const nextConfig: Record<string, unknown> = { ...config, serverName }
      delete nextConfig.enabled
      await ed.insert({ id, name: OFFICIAL_MCP_SERVER_ROW_MODULE, config: nextConfig })
      if (!enabled) {
        try {
          await this.setServerRowEnabled(id, false)
        } catch (e) {
          // 新行已启动但关闭失败：删除刚插入的行，避免留下用户未要求启用的服务器。
          try {
            const inserted = findServerRow(ed, id)
            if (inserted) await ed.remove(inserted.entry)
          } catch { /* 回滚尽力而为，保留原始关闭错误 */ }
          throw e
        }
      }
      return id
    },
    async updateServerRow(id, serverName, config) {
      const ed = editor()
      if (!ed) throw new Error('宿主未提供 configEditor')
      const row = findServerRow(ed, id)
      if (!row) throw new Error('未找到条目 ' + id)
      const nextConfig: Record<string, unknown> = { ...config, serverName }
      delete nextConfig.enabled
      await ed.editRow(row.entry, () => nextConfig)
    },
    async setServerRowEnabled(id, enabled) {
      const ed = editor()
      if (!ed) throw new Error('宿主未提供 configEditor')
      const row = findServerRow(ed, id)
      if (!row) throw new Error('未找到条目 ' + id)
      const plugins = source.pluginManager()
      if (!plugins) throw new Error('宿主未提供 pluginManager，无法开关官方服务器行')
      const result = await plugins.setPluginEnabled(row.entry.id ?? row.entry.options.id, enabled)
      if (result && result.application && result.application !== 'applied') {
        const detail = result.error?.diagnostic || result.error?.code || result.application
        throw new Error('官方插件管理器未能应用开关：' + detail)
      }
    },
    async removeServerRow(id) {
      const ed = editor()
      if (!ed) throw new Error('宿主未提供 configEditor')
      const row = findServerRow(ed, id)
      if (!row) throw new Error('未找到条目 ' + id)
      if (!row.inserted) throw new Error('该服务器行来自组合层，不是当前配置档案添加的行，无法在这里删除')
      await ed.remove(row.entry)
    },
    async restart(serverName) {
      await needManager().restart(serverName)
    },
    async setAllEnabled(enabled, include) {
      const changed: string[] = []
      const failures: string[] = []
      if (include.managers) {
        try {
          const snap = await snapshot()
          const names = new Set(snap.servers.map((server) => server.serverName))
          const toggled: string[] = []
          await mutateManagerServers((servers) => {
            for (const name of names) {
              if (!Object.prototype.hasOwnProperty.call(servers, name)) continue
              const previous = servers[name]
              if (!previous || (previous.enabled !== false) === enabled) continue
              servers[name] = { ...previous, enabled }
              toggled.push(name)
            }
          })
          for (const name of toggled) changed.push(officialManagerRowId(name))
        } catch (e) {
          failures.push('manager 配置写入失败：' + messageOf(e))
        }
      }
      if (include.rows) {
        let rows: OfficialServerRow[] = []
        try {
          rows = (await snapshot()).rows
        } catch (e) {
          failures.push('读取 server row 失败：' + messageOf(e))
        }
        for (const row of rows) {
          if (row.disabled === !enabled) continue
          try {
            await this.setServerRowEnabled(row.id, enabled)
            changed.push(row.id)
          } catch (e) {
            failures.push(row.id + '：' + messageOf(e))
          }
        }
      }
      return { changed, failures }
    },
  }
}
