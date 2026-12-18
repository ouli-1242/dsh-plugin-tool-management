// MCP JSON 导入 / 导出的纯模型（工厂作用域）：格式识别、名字净化、配置到预览行的转换。
// 不取词、不碰界面；弹窗组件在 42b-mcp-json.js。

    // ---------- MCP 导入 / 导出（0.15.0 A1；0.20.x 起收 dsh 补丁片段）------------------
    // 服务端 `mcpm-import` / `mcpm-export` 早就实现完整，缺的只是界面与**格式转换**。
    // 导入面（三条路）：
    //   · 社区流通的 `{"mcpServers": {...}}`
    //   · 服务端自己的 `{rows: [...]}` / 裸数组
    //   · **dsh 补丁片段**（用户 2026-10-15 指出这才是真实模板）：`- insert:` 块 +
    //     `name: '@deepseek-ai/dsh-mcp-client'` + `config:`，也就是 `cordis.patch.yml` 里
    //     本插件自己写出来的形状（生成侧见 src/mcp/patch-yaml.ts 的 buildInsertBlock）。
    // 且 `transport` 只要不是字面 `'stdio'` 就一律落 streamable-http、`serverName` 不合规矩
    // 就整条丢弃。这些判定必须在提交前做完并让用户看见，否则导入完只剩一串跳过原因。

    /** 本插件写入补丁时用的 loader 名（单一真相源在 src/host-names.ts 的 MCP_CLIENT_MODULE）。 */
    var MCP_CLIENT_MODULE = '@deepseek-ai/dsh-mcp-client'

    function isPlainObject(v) { return !!v && typeof v === 'object' && !Array.isArray(v) }

    /** 名字净化：非 `[A-Za-z0-9_-]` → `-`，去空壳横线，截到 32（与服务端那条正则同口径）。 */
    function sanitizeMcpServerName(raw) {
      var s = String(raw == null ? '' : raw).trim().replace(/[^A-Za-z0-9_-]/g, '-')
      s = s.replace(/^-+/, '').replace(/-+$/, '')
      return s.slice(0, 32)
    }
    /** 派生 id 与 `normalizeImportItem` 的算法一致 —— 预览里的重名判定按 id 比一次才不作弊。 */
    function mcpImportIdOf(serverName) {
      return 'mcp-' + String(serverName).toLowerCase().replace(/[^a-z0-9-]/g, '-')
    }
    /** 裸映射的识别：每个值都是「有 command 或有 url」的对象（`{servers:{…}}` 这类变体也走得通）。 */
    function looksLikeServerMap(obj) {
      var keys = Object.keys(obj)
      if (!keys.length) return false
      return keys.every(function (k) { var v = obj[k]; return isPlainObject(v) && (!!v.command || !!v.url) })
    }
    /**
     * 外层包装键：社区各家写法不一（`mcpServers` / `servers`），内容都是「名字 → 配置」。
     * 判据放宽到「至少有一个值是对象」：整块里混一条坏配置很常见，那要交给逐条判定去说，
     * 不能因为一条坏掉就把整份判成「认不出结构」。
     */
    function mcpServerMapOf(parsed) {
      var wrappers = ['mcpServers', 'servers', 'mcp']
      for (var i = 0; i < wrappers.length; i += 1) {
        var wrapper = wrappers[i]
        if (!wrapper) continue
        var v = parsed[wrapper]
        if (isPlainObject(v) && Object.keys(v).length && Object.keys(v).some(function (k) { return isPlainObject(v[k]) })) return v
      }
      return null
    }

    // ---------- dsh 补丁片段（YAML）：解析在宿主侧 ------------------------------------
    // 客户端**不解析 YAML**：这一半跑在浏览器里（`window.__ModuleLoader__`），那里的
    // `require` 只认宿主注册过的浏览器模块（react / react-dom/client），`js-yaml` 取不到 ——
    // 把它当"本机大概装了就能用"是 0.20.1 那次改错的根因。补丁片段一律发给
    // `mcpm-parse-patch`（宿主侧 `parseRows`，纯字符串运算，与本插件读真身补丁同一口径）。
    /** 文本看着像不像 dsh 补丁片段（只用来在"读通了但没有条目"与"结构不认识"之间挑一句对症的报错）。 */
    function looksLikePatchText(raw) {
      return String(raw).indexOf('- insert:') >= 0 || String(raw).indexOf(MCP_CLIENT_MODULE) >= 0
    }
    /**
     * 宿主解析回来的条目 → `[名字, 配置]` 对。`config` 里的 serverName 优先，
     * 没有就退回 insert 子条目的 id（与宿主写补丁时的取名口径一致）。
     * 启停在子条目自己身上、或由后面的覆盖块改写，`parseRows` 已按文件顺序合好。
     */
    function patchEntriesToPairs(entries) {
      var list = Array.isArray(entries) ? entries : []
      return list.map(function (e) {
        var cfg = isPlainObject(e && e.config) ? Object.assign({}, e.config) : {}
        if (e && e.id !== undefined && cfg.id === undefined) cfg.id = String(e.id)
        if (e && e.disabled !== undefined && cfg.disabled === undefined) cfg.disabled = e.disabled
        var name = cfg.serverName !== undefined && String(cfg.serverName).trim() ? String(cfg.serverName) : String(e && e.id == null ? '' : e.id)
        return [name, cfg]
      })
    }

    var MCP_CFG_KEYS = ['command', 'args', 'url', 'env', 'headers', 'disabled', 'type', 'transport', 'serverName', 'id', 'level']

    /** 一条配置 → 预览行（含服务端会拒绝的形状问题）。不取词：问题以 code 回给界面翻译。 */
    function mcpRowFromConfig(name, cfg, index) {
      var c = isPlainObject(cfg) ? cfg : {}
      var notices = []
      var rawName = String(name == null ? '' : name)
      var serverName = sanitizeMcpServerName(rawName) || ('server-' + (index + 1))
      if (serverName !== rawName) notices.push({ code: 'renamed', params: { from: rawName || '-', to: serverName } })
      var ignored = Object.keys(c).filter(function (k) { return MCP_CFG_KEYS.indexOf(k) < 0 })
      if (ignored.length) notices.push({ code: 'ignoredFields', params: { keys: ignored.join('、') } })
      var command = String(c.command == null ? '' : c.command).trim()
      var url = String(c.url == null ? '' : c.url).trim()
      // 判传输方式看「有没有 command」而不是 `type` 写了什么：社区配置里 type 的取值太杂
      // （sse / http / streamableHttp…），而服务端只认 'stdio'，照抄会把 stdio 变成连不上的 http 条目。
      var transport = command ? 'stdio' : (url ? 'streamable-http' : '')
      var args = []
      if (Array.isArray(c.args)) args = c.args.map(String)
      else if (typeof c.args === 'string' && c.args.trim()) { args = c.args.trim().split(/\s+/); notices.push({ code: 'argsSplit' }) }
      else if (c.args != null && c.args !== '') notices.push({ code: 'argsIgnored' })
      var env = null, headers = null
      if (c.env != null && c.env !== '') { if (isPlainObject(c.env)) env = c.env; else notices.push({ code: 'kvIgnored', params: { key: 'env' } }) }
      if (c.headers != null && c.headers !== '') { if (isPlainObject(c.headers)) headers = c.headers; else notices.push({ code: 'kvIgnored', params: { key: 'headers' } }) }
      var fatal = !transport ? 'noEndpoint' : (transport === 'streamable-http' && !/^https?:\/\//.test(url) ? 'badUrl' : '')
      var payload = { serverName: serverName, transport: transport || 'streamable-http', level: c.level === 'global' ? 'global' : 'project', disabled: !!c.disabled }
      if (c.id && /^[A-Za-z0-9_.:@%+=/-]+$/.test(String(c.id))) payload.id = String(c.id)
      if (transport === 'stdio') { payload.command = command; payload.args = args; payload.env = env || {} }
      else { payload.url = url; if (headers) payload.headers = headers }
      return {
        key: '', serverName: serverName, originalName: rawName, transport: transport,
        command: command, args: args, url: url, disabled: !!c.disabled, fatal: fatal, notices: notices,
        secretCount: (env ? Object.keys(env).length : 0) + (headers ? Object.keys(headers).length : 0),
        payload: payload, id: payload.id || mcpImportIdOf(serverName),
      }
    }

    /**
     * `[名字, 配置]` 对 → 预览行。JSON 那条路与宿主补丁解析那条路共用这一份判定
     * （重名退号 / 传输方式 / 致命项因此不会有两副口径）。
     */
    function mcpRowsFromPairs(pairs) {
      var used = {}
      return pairs.map(function (pair, i) {
        var row = mcpRowFromConfig(pair[0], pair[1], i)
        // 批次内重名：serverName 全局唯一，第二条起服务端必然「serverName 已存在」。
        // 与其让用户导入一半才发现，不如现在就改名并在预览里标出来。
        if (used[row.serverName]) {
          var n = 2, next = row.serverName
          while (n < 1000) {
            next = row.serverName.slice(0, Math.max(1, 30 - String(n).length)) + '-' + n
            if (!used[next]) break
            n += 1
          }
          row.notices.push({ code: 'dupInBatch', params: { from: row.serverName, to: next } })
          row.serverName = next
          row.payload.serverName = next
          delete row.payload.id
        }
        used[row.serverName] = true
        row.key = row.serverName + '#' + i
        row.id = row.payload.id || mcpImportIdOf(row.serverName)
        return row
      })
    }

    /**
     * 粘贴的文本按 **JSON** 试：`{mcpServers:{…}}` → `{rows:[…]}` → 裸数组 → 裸映射。
     * 返回 `{ok, rows}` / `{ok:false, code}`；**JSON 根本不成立时返回 null** —— 那份文本
     * 该走补丁片段那条路（宿主侧 `mcpm-parse-patch`，见上）。
     */
    function convertMcpJsonToRows(text) {
      var raw = String(text == null ? '' : text).trim()
      var parsed = null
      try { parsed = JSON.parse(raw) } catch (e) { return null }
      if (!isPlainObject(parsed) && !Array.isArray(parsed)) return { ok: false, code: 'shape' }
      var pairs = []
      var map = isPlainObject(parsed) ? mcpServerMapOf(parsed) : null
      if (map) {
        Object.keys(map).forEach(function (k) { pairs.push([k, map[k]]) })
      } else if (Array.isArray(parsed) || Array.isArray(parsed.rows)) {
        var list = Array.isArray(parsed) ? parsed : parsed.rows
        list.forEach(function (it, i) { pairs.push([it && it.serverName != null ? String(it.serverName) : String(i + 1), it]) })
      } else if (looksLikeServerMap(parsed)) {
        Object.keys(parsed).forEach(function (k) { pairs.push([k, parsed[k]]) })
      } else return { ok: false, code: 'shape' }
      return { ok: true, rows: mcpRowsFromPairs(pairs) }
    }

    /**
     * 导入框的「dsh 标准模板」。打开弹窗即预填这份，用户直接改；删空后 placeholder
     * 显示同一份（useState 初值与 placeholder 同源，两条路径永远是这一份）。
     *
     * 用**真实**的补丁格式而不是社区的 `{"mcpServers": …}`（用户 2026-10-15：贴出
     * `cordis.patch.yml` 里的真身，"默认模板不对"）：这正是 `buildInsertBlock`
     * （src/mcp/patch-yaml.ts）写进补丁的形状，也是宿主真正读的那份 —— 缩进、引号、
     * `config:` 的层级都按生成器逐字取。两条示例覆盖两种传输方式（stdio 看 command、
     * http 看 url；判传输不看 `transport` 字段，见 mcpRowFromConfig 注释），
     * serverName 带 example- 前缀就是让人一眼看出"这是模板，改我"。
     *
     * 顶层的 `# dsh-plugin-tool-management:server:<id>` 标记**不写进模板**：那是本插件
     * 自己落盘时加的，用户手写的片段不需要它（解析时按注释忽略）。
     */
    var MCP_IMPORT_TEMPLATE = [
      '- insert:',
      '    - id: mcp-example',
      "      name: '" + MCP_CLIENT_MODULE + "'",
      '      config:',
      '        serverName: "example"',
      '        transport: "stdio"',
      '        command: "npx"',
      '        args:',
      '          - "-y"',
      '          - "your-package"',
      '        env:',
      '          "API_KEY": ""',
      '- insert:',
      '    - id: mcp-example-remote',
      "      name: '" + MCP_CLIENT_MODULE + "'",
      '      config:',
      '        serverName: "example-remote"',
      '        transport: "streamable-http"',
      '        url: "https://your-server.com/mcp"',
    ].join('\n')
