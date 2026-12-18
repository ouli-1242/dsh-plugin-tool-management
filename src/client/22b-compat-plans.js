// CompatPage 续片：工具表方案、总览本地化与检查项。
      // ---------- 「方案」：把一组勾选存成名字，之后一键换回来 ----------
      // 为什么要它（用户 2026-09-23）：这一块的开关是**成批**用的 —— "这次要让模型自己配
      // 服务器"与"平时只让它查"是两套选择，挨个点二十个框没人愿意重复第二遍。
      // 三条口径：① 方案存的是**关掉的名单**（与 `hidden` 同口径），不是"开着的"，否则
      // 新注册一条工具会让所有旧方案静默地少管一条；② 应用 = 走 `saveToolTable` 那条既有
      // 落盘路径（可见性重排与两处目录刷新都在那边，不开第二条真相）；③ 出厂默认**不在文件里**
      // （它是代码里的 `DEFAULT_HIDDEN_TOOLS`），所以删不掉，界面把它排在第一行。
      /** 工具名 → ≈tok：方案行上那句"开着 X 个 · ≈Y tok/轮"要用，数字仍全部来自服务端报告。 */
      const toolTokByName = function () {
        const map = {}
        const groups = (toolTable && toolTable.report && toolTable.report.groups) || []
        groups.forEach(function (g) {
          (g.tools || []).forEach(function (tool) { map[tool.name] = tool.tok })
        })
        return map
      }
      /** 弹窗里的错误行：服务端回 `code` 时按当前语言出话；回 `error`（落盘失败）只能原样。
       *  认不出的 code 退回通用那句 —— 拼出来的键名如果落空，`t` 会把键本身吐到界面上。 */
      const presetErrorText = function (r) {
        const code = r && r.code
        if (code === 'nameEmpty' || code === 'nameTaken' || code === 'limit' || code === 'notFound') {
          return t('compat.tools.preset.err.' + code, { max: r.limit || 0 })
        }
        return (r && r.error) || t('compat.tools.preset.err.net')
      }
      /** 名字归一化与服务端 `presetNameOf` 同形（折叠空白 + 去首尾），否则本地查重会漏。 */
      const presetNameNorm = function (value) { return String(value || '').replace(/\s+/g, ' ').trim() }
      /** 存方案：空名与撞名在本地先挡住（服务端也会挡，但那是白跑一趟）。 */
      const submitToolPreset = function () {
        if (!toolPreset || toolPreset.busy || scopeSessionId) return
        const name = presetNameNorm(toolPreset.name)
        if (!name) {
          setToolPreset(Object.assign({}, toolPreset, { error: t('compat.tools.preset.err.nameEmpty') }))
          return
        }
        if (((toolTable && toolTable.presets) || []).some(function (p) { return p.name === name })) {
          setToolPreset(Object.assign({}, toolPreset, { name: name, error: t('compat.tools.preset.err.nameTaken', { name: name }) }))
          return
        }
        setToolPreset(Object.assign({}, toolPreset, { busy: true, error: '' }))
        apiCall('tool-table', { presetSave: name })
          .then(function (r) {
            if (r && r.ok) { setToolTable(toolTableFrom(r)); setToolPreset(null) }
            else setToolPreset({ mode: 'save', name: name, error: presetErrorText(r) })
          })
          .catch(function () { setToolPreset({ mode: 'save', name: name, error: presetErrorText(null) }) })
      }
      /** 删方案：留在弹窗里（用户多半还要接着挑），只把清单换成服务端那份。 */
      const deleteToolPreset = function (name) {
        if ((toolPreset && toolPreset.busy) || scopeSessionId) return
        setToolPreset({ mode: 'apply', busy: true })
        apiCall('tool-table', { presetDelete: name })
          .then(function (r) {
            if (r && r.ok) { setToolTable(toolTableFrom(r)); setToolPreset({ mode: 'apply' }) }
            else setToolPreset({ mode: 'apply', error: presetErrorText(r) })
          })
          .catch(function () { setToolPreset({ mode: 'apply', error: presetErrorText(null) }) })
      }
      /** 应用一份方案 = 用它那组名单走既有的保存路径。 */
      const applyToolPreset = function (hidden) {
        setToolPreset(null)
        saveToolTable((hidden || []).slice())
      }
      const loadLive = function (alive) {
        apiCall('injection-live', {})
          .then(function (r) { if (alive !== false && r && r.ok) setLive(r) })
          .catch(function () { /* 读不到 → 不渲染这一节 */ })
      }
      // 功能总览（B6）：服务端按功能点聚合（装配层 + 宿主能力层 + 用户配置层）。
      // 它是只读的派生视图，取不到就不渲染这一节，绝不影响上面那条结论。
      const loadFeatures = function (alive) {
        apiCall('feature-overview', {})
          .then(function (r) { if (alive !== false && r && r.ok) setFeatures(r) })
          .catch(function () { /* 同上 */ })
      }
      /** 复制诊断包：服务端只回白名单字段拼成的纯文本，界面不自己拼（避免两处口径分家）。 */
      const copyDiagnostics = function () {
        apiCall('diagnostics', {}).then(function (r) {
          if (!r || !r.ok || !r.text) return
          try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
              navigator.clipboard.writeText(String(r.text)).then(function () {
                setDiagCopied(true)
                setTimeout(function () { setDiagCopied(false) }, 1500)
              })
            }
          } catch (e) { /* 剪贴板不可用：按钮仍可用，用户可重试 */ }
        }).catch(function () { /* 诊断失败不弹错：它是排障工具，不是结论 */ })
      }
      // 工具表跟着顶部作用域走：切对话 / 进出场景都重拉这一层的生效名单。
      // 首挂载也走这里（`lastToolScope` 初值 null），所以下面的挂载 effect 不再单独拉一次。
      // `revision` 进来兜"同一场景里方案改绑"（服务端会把新名单同步到会话，场景名不变）。
      const lastToolScope = React.useRef(null)
      const toolScopeSig = scopeSessionId + '|' + String(scopeSnap.scene || '') + '|' + (scopeSnap.detached === true ? '1' : '0') + '|' + String(Number(scopeSnap.revision) || 0)
      React.useEffect(function () {
        if (lastToolScope.current === toolScopeSig) return
        lastToolScope.current = toolScopeSig
        setToolTable(null)
        setToolTableError(null)
        // 上一层的保存可能还在路上：它的回包会被作用域校验丢掉，忙碌标记不能跟着卡住。
        setToolTableBusy(false)
        loadToolTable(true)
      }, [toolScopeSig])
      // 总开关在记忆页，工具表在这页：拨完开关这一屏里两处不能一个开一个关。
      // 跟 toolScopeSig 一起重绑，事件回调里拿到的才是当前这一层的 sessionId。
      React.useEffect(function () {
        function onProactiveChange() { loadToolTable(true) }
        try {
          window.addEventListener('dsm:proactive-memory-changed', onProactiveChange)
          return function () { window.removeEventListener('dsm:proactive-memory-changed', onProactiveChange) }
        } catch (e) { return undefined }
      }, [toolScopeSig])
      React.useEffect(function () {
        let alive = true
        setBusy(true)
        apiCall('compat-status', { refresh: true })
          .then(function (r) { apply(r, alive) })
          .catch(function (e) { if (alive) { setError(errMsg(e)); setBusy(false) } })
        loadReach(alive)
        loadInject(alive)
        loadSlash(alive)
        loadLive(alive)
        loadFeatures(alive)
        loadToken(alive)
        loadBackups(alive)
        return function () { alive = false }
      }, [])
      // 页头的「重新检测」：与首挂载同一组请求，显式带 refresh 绕过服务端 5 秒缓存。
      // 契约 / 版本在宿主原地升级后可能已经变了，而用户不该为此退页重进。
      const refreshAll = function () {
        setBusy(true)
        setError(null)
        apiCall('compat-status', { refresh: true })
          .then(function (r) { apply(r, true) })
          .catch(function (e) { setError(errMsg(e)); setBusy(false) })
        loadReach(true)
        loadInject(true)
        loadSlash(true)
        loadLive(true)
        loadFeatures(true)
        loadToken(true)
        loadBackups(true)
      }
      // 保存注入设置：先乐观更新界面（点一下就该有反馈），服务端返回值到达后以其为准；
      // 失败则重新拉一次。可达性矩阵跟着刷新 —— 芯片要反映新的开关状态。
      // `{ok:false}` 与网络异常分开处理：前者是服务端明确拒绝（坏侧车 / 令牌失效），
      // 界面必须回到磁盘真值并给出原因，不能只靠 `.catch`。
      const saveInject = function (patch) {
        if (!inject) return
        const next = Object.assign({}, inject, patch)
        if (patch && patch.presetDomains) {
          next.presetDomains = Object.assign({}, inject.presetDomains || {}, patch.presetDomains)
        }
        setInject(next)
        setSaveError(null)
        // **只发这次改的那几个字段**，不发整份快照。
        //
        // 服务端是按字段合并的（`settings-sidecars.ts` 的 injectSettingsOp），所以发整份
        // 快照等于用"我这个窗口上一次读到的值"覆盖别的窗口在这期间的改动 —— 典型症状是
        // 两个设置页开着，A 改了域开关，B 随后改目录上限，A 的改动被静默回退。
        // 本地已经乐观更新过整份 next，所以回包只用来纠正"服务端实际存了什么"。
        apiCall('inject-settings', Object.assign({ set: true }, patch))
          .then(function (r) {
            if (r && r.ok === false) {
              setSaveError(r.error || t('compat.save.failed'))
              loadInject(true)
              loadReach(true)
              return
            }
            if (r && r.settings) setInject(r.settings)
            loadReach(true)
          })
          .catch(function (e) { setSaveError(errMsg(e)); loadInject(true); loadReach(true) })
      }
      /**
       * 保存斜杠命令入口的两颗开关（「工具」段 / 「快捷提示词」段）。与 saveInject 同一条口径：
       * 先乐观更新（点一下就该有反馈），服务端返回值到达后以其为准，失败重拉。
       *
       * **本次启动不会立刻挂上 / 撤下** —— 源注册是启动期一次性的事，所以说明里写清"重启或
       * 重开页面后生效"，别让"关掉了但菜单还在"变成一次报障。
       */
      const saveSlash = function (patch) {
        if (!slash) return
        const next = Object.assign({}, slash, patch)
        setSlash(next)
        setSaveError(null)
        // 只提交本次改的字段：服务端按“存在的字段”合并，整份快照会把另一个开关在
        // 本页加载之后被别人改过的新值盖回去。
        apiCall('slash-settings', Object.assign({ set: true }, patch))
          .then(function (r) {
            if (r && r.ok === false) {
              setSaveError(r.error || t('compat.save.failed'))
              loadSlash(true)
              loadFeatures(true)
              return
            }
            if (r && r.settings) setSlash(r.settings)
            loadFeatures(true)
          })
          .catch(function (e) { setSaveError(errMsg(e)); loadSlash(true) })
      }

      const findings = (data && data.findings) || []
      const degraded = (data && data.degraded) || []
      const blockers = (data && data.blockers) || []
      const routes = operationRoutes(data)
      const sameAsHost = (data && data.sameAsHost) || {}
      // 「没比成」与「比过、不一样」是两回事：后者是两份拷贝（要动手修），前者是宿主的解析
      // 锚点里找不到这个包 —— 身份校验等于没做。服务端已单列，这里必须说出来，否则界面只有
      // 一排看不懂的「无法比对」，而页头照样报「全部可用」。
      const unverified = (data && data.unverified) || []
      // 可用 = 探测通过 + 宿主没有但插件自己顶上的（optional）。
      // 后者若不算进分子，本机这种"官方缺三个入口"的正常形态会显示成 12/15，
      // 让人以为三成能力坏了 —— 实际上它们全部可用。
      const usableCount = findings.filter(function (item) { return item.state === 'ok' || item.optional === true }).length
      // 页头结论只认这一个数：能力降级 + 身份阻塞 + 无法比对 + 两份拷贝。
      // 少算任何一类，都会出现「横幅转红、摘要报全部可用」的自相矛盾。
      const blockedCount = degraded.length
        + blockers.length
        + unverified.length
        + Object.keys(sameAsHost).filter(function (name) { return sameAsHost[name] === false }).length
      // 契约漂移 / 缺失不一定让能力探测失败，但会让某项功能"看起来在跑、实际按旧契约跑"。
      // 页头必须把它算进结论，否则会出现「能力 18/18 全部可用」配一排黄色契约警告。
      // 可选包（宿主本就不提供）不算 —— 那条是部署形态，不是待复核。
      const contractReviewCount = [data && data.contracts && data.contracts.packages, data && data.behaviors && data.behaviors.packages, data && data.clientUi && data.clientUi.packages]
        .map(function (list) { return Array.isArray(list) ? list : [] })
        .reduce(function (sum, list) {
          return sum + list.filter(function (item) {
            return item && (item.resolved === null ? item.optional !== true : (item.missingMarkers || []).length > 0)
          }).length
        }, 0)
      // 三种结论：真问题（红） / 契约待复核（黄） / 全部可用（无标记）。
      const attention = blockedCount > 0 ? 'blocked' : contractReviewCount > 0 ? 'review' : 'ok'
      const unavailableCount = Object.keys(OPERATION_LABELS).filter(function (op) { return routes[op] === 'none' }).length

      const routeClass = function (via) {
        return 'dsm-compat-pill' + (via === 'none' ? ' dsm-compat-pill-bad' : via === 'native' ? ' dsm-compat-pill-ok' : '')
      }
      const routeText = function (via) {
        return via === 'none' ? t('compat.op.unavailable') : via === 'native' ? t('compat.op.native') : t('compat.op.adapter')
      }
      // ── 功能总览的本地化（2026-09-28：英文界面总览半页中文的整改）────────────────
      // 文案归客户端、数值归服务端：feature-overview 行带 key/state/结构化字段，
      // 这里的解析器按键出对应语言的句子；任何一处对不上（服务端加了新键、词典漏了）
      // 都回退服务端中文原文 —— 宁可退回中文，不显示原始键名。
      /** 路由缺失能力（refusal）的标签：键集对齐服务端 probe 的 spec id 与 operation 兜底 id。 */
      const capLabel = function (id, fallback) {
        switch (id) {
          case 'workspace.read-state': return t('compat.cap.workspaceReadState')
          case 'workspace.read-table': return t('compat.cap.workspaceReadTable')
          case 'workspace.index-shape': return t('compat.cap.workspaceIndexShape')
          case 'workspace.read-header': return t('compat.cap.workspaceReadHeader')
          case 'workspace.enqueue': return t('compat.cap.workspaceEnqueue')
          case 'workspace.set-state': return t('compat.cap.workspaceSetState')
          case 'workspace.index-header': return t('compat.cap.workspaceIndexHeader')
          case 'workspace.archive-native': return t('compat.cap.workspaceArchiveNative')
          case 'workspace.unarchive-native': return t('compat.cap.workspaceUnarchiveNative')
          case 'workspace.batch-native': return t('compat.cap.workspaceBatchNative')
          case 'workspace.delete-native': return t('compat.cap.workspaceDeleteNative')
          case 'sessions.detach-live': return t('compat.cap.sessionsDetachLive')
          case 'sessions.cold-announce': return t('compat.cap.sessionsColdAnnounce')
          case 'sessions.live-access': return t('compat.cap.sessionsLiveAccess')
          case 'persistence.list': return t('compat.cap.persistenceList')
          case 'persistence.transcript-locate': return t('compat.cap.persistenceTranscriptLocate')
          case 'persistence.transcript-read': return t('compat.cap.persistenceTranscriptRead')
          case 'projection.write': return t('compat.cap.projectionWrite')
          case 'projection.table-delete': return t('compat.cap.projectionTableDelete')
          case 'agentPreset.register': return t('compat.cap.agentPresetRegister')
          case 'tools.restrict-method': return t('compat.cap.toolsRestrictMethod')
          case 'tools.schema-list': return t('compat.cap.toolsSchemaList')
          case 'tools.get-method': return t('compat.cap.toolsGetMethod')
          case 'tools.guard-dispatch': return t('compat.cap.toolsGuardDispatch')
          case 'tools.mcp-resource-args': return t('compat.cap.toolsMcpResourceArgs')
          case 'systemPrompt.mcp-section': return t('compat.cap.systemPromptMcpSection')
          case 'mcp-client.config-schema': return t('compat.cap.mcpClientConfigSchema')
          case 'skills.register-provider': return t('compat.cap.skillsRegisterProvider')
          case 'agents.list': return t('compat.cap.agentsList')
          case 'pluginInventory.list': return t('compat.cap.pluginInventoryList')
          case 'webServer.register': return t('compat.cap.webServerRegister')
          case 'sandboxPolicy.resolve': return t('compat.cap.sandboxPolicyResolve')
          case 'projection.cached-title': return t('compat.cap.projectionCachedTitle')
          case 'official-skill-assets': return t('compat.cap.officialSkillAssets')
          case 'official-sandbox-asset': return t('compat.cap.officialSandboxAsset')
          case 'agent.created-event': return t('compat.cap.agentCreatedEvent')
          case 'connection.admit': return t('compat.cap.connectionAdmit')
          case 'subagents.runtime': return t('compat.cap.subagentsRuntime')
          case 'llm.model-catalog': return t('compat.cap.llmModelCatalog')
          case 'approval.effective-policy': return t('compat.cap.approvalEffectivePolicy')
          case 'archive': return t('compat.cap.opArchive')
          case 'unarchive': return t('compat.cap.opUnarchive')
          case 'batch': return t('compat.cap.opBatch')
          case 'delete': return t('compat.cap.opDelete')
          case 'list': return t('compat.cap.opList')
          default: return fallback || id
        }
      }
      /** 行标签：键集对齐服务端 feature-overview 的 row.key；未知键回退服务端原文。 */
      const ovLabel = function (key) {
        switch (key) {
          case 'mount': return t('compat.ov.mount')
          case 'patch-write-guard': return t('compat.ov.patchWriteGuard')
          case 'context-injection': return t('compat.ov.contextInjection')
          case 'official-suppression': return t('compat.ov.officialSuppression')
          case 'skills-provider': return t('compat.ov.skillsProvider')
          case 'projection-cache-adapter': return t('compat.ov.projectionCacheAdapter')
          case 'mcp-tool-visibility': return t('compat.ov.mcpToolVisibility')
          case 'mcp-tool-guard': return t('compat.ov.mcpToolGuard')
          case 'http-fence-fallback': return t('compat.ov.httpFenceFallback')
          case 'session-delete': return t('compat.ov.sessionDelete')
          case 'session-archive': return t('compat.ov.sessionArchive')
          case 'session-unarchive': return t('compat.ov.sessionUnarchive')
          case 'session-batch': return t('compat.ov.sessionBatch')
          case 'session-list': return t('compat.ov.sessionList')
          case 'injection-domains': return t('compat.ov.injectionDomains')
          case 'token': return t('compat.ov.token')
          case 'scene-lock': return t('compat.ov.sceneLock')
          case 'mcp-tools': return t('compat.ov.mcpTools')
          case 'tool-table': return t('compat.ov.toolTable')
          case 'slash-commands': return t('compat.ov.slashCommands')
          case 'native-delete': return t('compat.ov.nativeDelete')
          case 'host-identity': return t('compat.ov.hostIdentity')
          case 'host-contracts': return t('compat.ov.hostContracts')
          case 'memory': return t('compat.ov.memory')
          case 'prompts': return t('compat.ov.prompts')
          case 'subagents': return t('compat.ov.subagents')
          case 'scenes': return t('compat.ov.scenes')
          case 'subagent-persona': return t('compat.ov.subagentPersona')
          case 'subagent-tool-restrict': return t('compat.ov.subagentToolRestrict')
          case 'subagent-created-event': return t('compat.ov.subagentCreatedEvent')
          case 'web-admission': return t('compat.ov.webAdmission')
          default: return null
        }
      }
      /** 行详情：detailKey（note 降级）与 key+state（固定模板）出本地化句子，其余回退原文。 */
      const ovDetail = function (row) {
        const params = row.params || {}
        const list = function (items) { return (items || []).join(t('compat.sep')) }
        if (row.detailKey) {
          switch (row.detailKey) {
            case 'skills-provider': return t('compat.note.skillsProvider', params)
            case 'context-injection': return t('compat.note.contextInjection', params)
            case 'context-injection-runtime.domain': return t('compat.note.contextInjectionRuntime.domain', params)
            case 'context-injection-runtime.throw': return t('compat.note.contextInjectionRuntime.throw')
            case 'cordis-original-symbol': return t('compat.note.cordisOriginalSymbol')
            case 'patch-write-guard.no-dep': return t('compat.note.patchWriteGuard.noDep', params)
            case 'patch-write-guard.stale': return t('compat.note.patchWriteGuard.stale', params)
            case 'official-suppression': return t('compat.note.officialSuppression', params)
            case 'projection-cache-adapter.setup': return t('compat.note.projectionCacheAdapter.setup', params)
            case 'projection-cache-adapter.taken-over': return t('compat.note.projectionCacheAdapter.takenOver')
            case 'projection-cache-adapter.first-use': return t('compat.note.projectionCacheAdapter.firstUse')
            case 'mcp-tool-visibility.no-restrict': return t('compat.note.mcpToolVisibility.noRestrict')
            case 'mcp-tool-visibility.partial': return t('compat.note.mcpToolVisibility.partial', params)
            case 'mcp-tool-visibility.schemas-failed': return t('compat.note.mcpToolVisibility.schemasFailed', params)
            case 'mcp-tool-guard.register-failed': return t('compat.note.mcpToolGuard.registerFailed', params)
            case 'mcp-tool-guard.missing': return t('compat.note.mcpToolGuard.missing')
            case 'mcp-disabled-tools.corrupt': return t('compat.note.mcpDisabledTools.corrupt')
            case 'mcp-disabled-tools.unreadable': return t('compat.note.mcpDisabledTools.unreadable')
            case 'mcp-disabled-tools.unknown': return t('compat.note.mcpDisabledTools.unknown')
            case 'http-fence-fallback.missing': return t('compat.note.httpFenceFallback.missing', params)
            case 'http-fence-fallback.threw': return t('compat.note.httpFenceFallback.threw', params)
            case 'tool-table-file.corrupt': return t('compat.note.toolTableFile.corrupt')
            case 'tool-table-file.unreadable': return t('compat.note.toolTableFile.unreadable')
            case 'workspace.delete-native': return t('compat.note.workspaceDeleteNative', params)
            case 'mcp-server-name-ambiguous.separator': return t('compat.note.mcpServerNameAmbiguous.separator', params)
            case 'mcp-server-name-ambiguous.prefix': return t('compat.note.mcpServerNameAmbiguous.prefix', params)
          }
        }
        if (row.key === 'mount' && row.state === 'ok') return t('compat.ov.mount.ok', params)
        if (row.state === 'ok' && (row.key === 'patch-write-guard' || row.key === 'context-injection' || row.key === 'official-suppression' ||
          row.key === 'skills-provider' || row.key === 'projection-cache-adapter' || row.key === 'mcp-tool-visibility' ||
          row.key === 'mcp-tool-guard' || row.key === 'http-fence-fallback')) {
          return t('compat.ov.assembly.ok')
        }
        if (row.key === 'session-delete' || row.key === 'session-archive' || row.key === 'session-unarchive' ||
          row.key === 'session-batch' || row.key === 'session-list') {
          if (row.state === 'unknown') return t('compat.ov.route.unknown')
          if (row.state === 'unavailable') {
            return t('compat.ov.route.none', { list: list((row.refusals || []).map(function (r) { return capLabel(r.id, r.label) })) })
          }
          return t('compat.ov.route.ok', { via: routeText(row.via) })
        }
        if (row.key === 'injection-domains') {
          return row.state === 'disabled'
            ? t('compat.ov.injectionDomains.off', { total: row.total })
            : t('compat.ov.injectionDomains.on', { count: row.count, total: row.total, list: list(row.domains) })
        }
        if (row.key === 'token') {
          return row.state === 'disabled' ? t('compat.ov.token.disabled')
            : row.state === 'locked' ? t('compat.ov.token.locked')
              : t('compat.ov.token.ok')
        }
        if (row.key === 'scene-lock') {
          return row.state === 'ok' ? t('compat.ov.sceneLock.ok')
            : t('compat.ov.sceneLock.locked', { list: list(row.scenes) })
        }
        if (row.key === 'mcp-tools') {
          // 停用表读不出来：不是"没有停用"，而是"所有 mcp__* 已被拒绝"。计数此时没有意义。
          if (row.state === 'degraded') return t('compat.ov.mcpTools.unknown')
          const servers = Number(row.servers || 0)
          const tools = Number(row.tools || 0)
          const body = servers > 0 && tools > 0 ? t('compat.ov.mcpTools.both', { servers: servers, tools: tools })
            : servers > 0 ? t('compat.ov.mcpTools.servers', { servers: servers })
              : tools > 0 ? t('compat.ov.mcpTools.tools', { tools: tools })
                : t('compat.ov.mcpTools.none')
          return body + (servers + tools > 0 ? t('compat.ov.mcpTools.guard') : '')
        }
        if (row.key === 'tool-table') {
          // 侧车读不出来：数字只是兜底值，不能当成"用户的选择"报。
          if (row.state === 'degraded') return t('compat.ov.toolTable.unknown')
          const hidden = Number(row.hidden || 0)
          if (hidden === 0) return t('compat.ov.toolTable.all', { total: row.total })
          return hidden === Number(row.defaults || 0)
            ? t('compat.ov.toolTable.factory', { hidden: hidden, total: row.total })
            : t('compat.ov.toolTable.mixed', { hidden: hidden, total: row.total, defaults: row.defaults })
        }
        if (row.key === 'native-delete' && row.state === 'ok') return t('compat.ov.nativeDelete.ok')
        if (row.key === 'slash-commands') {
          // 两段各自一颗开关：只开一段时不能沿用"两段都在"那句（服务端把两个布尔一起带回来了）。
          if (row.state === 'disabled') return t('compat.ov.slashCommands.off')
          if (row.slashTools && row.slashQuickPrompts) return t('compat.ov.slashCommands.on')
          return t(row.slashTools ? 'compat.ov.slashCommands.onTools' : 'compat.ov.slashCommands.onQuick')
        }
        if (row.key === 'host-contracts') {
          if (row.state === 'ok') return t('compat.ov.hostContracts.ok')
          const items = (row.contracts || []).map(function (item) {
            return t('compat.ov.hostContracts.item', { package: item.package, feature: item.feature })
          })
          return t('compat.ov.hostContracts.degraded', { count: items.length, list: list(items) })
        }
        if (row.key === 'host-identity') {
          if (row.state === 'unknown') return t('compat.ov.route.unknown')
          if (row.state === 'degraded') return t('compat.ov.hostIdentity.degraded', { list: list(row.blockers) })
          // 归档宿主：同版本但不同文件，不能沿用"同源"那句。
          if (row.asarHost) return t('compat.ov.hostIdentity.asar', { version: row.version, name: row.asarName || 'app.asar' })
          return t('compat.ov.hostIdentity.ok', { version: row.version })
        }
        if (row.key === 'subagent-persona' || row.key === 'subagent-tool-restrict' || row.key === 'subagent-created-event' || row.key === 'web-admission') {
          // 宿主契约行：可用时说的是"运行时看到的那份实现"（它的 detail 由探针写成"成员齐备"），
          // 降级时说的是"这条契约没了，对应功能少一半"——两个方向都得按语言说。
          return row.state === 'unknown' ? t('compat.ov.route.unknown')
            : row.state === 'ok' ? t('compat.ov.contract.ok')
              : t('compat.ov.contract.degraded', { detail: row.detail })
        }
        if (row.state === 'ok' && (row.key === 'memory' || row.key === 'prompts' || row.key === 'subagents' || row.key === 'scenes')) {
          // 有宿主模块可核的域（提示词 / 子智能体）按实况说；确实没有可核对象的才说"无降级上报"。
          if (row.key === 'memory' || row.key === 'scenes') return t('compat.ov.plain.ok')
          return t('compat.ov.domain.contract', { detail: row.detail })
        }
        return row.detail
      }
      const card = function (label, value, note, bad) {
        return React.createElement('div', { className: 'dsm-compat-card' + (bad ? ' dsm-compat-card-bad' : '') },
          React.createElement('span', { className: 'dsm-compat-card-label' }, label),
          React.createElement('strong', { className: 'dsm-compat-card-value' + (bad ? ' dsm-compat-card-value-bad' : '') }, value),
          note ? React.createElement('span', { className: 'dsm-compat-card-note' }, note) : null)
      }
      /**
       * 兼容页的区块。
       *
       * @param boxed 把**内容**包进一圈边框（访问令牌 / 注入实况）。给"可操作的设置块"用：
       *   它们和下面那些只读的体检结论不是一类东西，没有边框时整页就是一长条同质的文字，
       *   用户找不到"我该动哪儿"。
       *   边框只包内容，**小标题留在框外** —— 标题也进框、框里再铺一层深灰底时，
       *   整页会多出一串"盒子里的盒子"，看着更乱（用户裁定 2026-09-19：
       *   「小标题不用在框里」「背景和大背景一样就行」，照「注入」那一块的样子来）。
       */
      const section = function (title, hint, body, boxed) {
        return React.createElement('section', { className: 'dsm-compat-section' },
          React.createElement('div', { className: 'dsm-compat-section-head' },
            React.createElement('h3', { className: 'dsm-compat-section-title' }, title),
            hint ? React.createElement('span', { className: 'dsm-compat-section-hint' }, hint) : null),
          boxed ? React.createElement('div', { className: 'dsm-compat-box' }, body) : body)
      }

      // 「最近改动」「整机迁移」「注入实况」三块收进顶部按钮，点开才看（用户裁定 2026-09-28）：
      // 这三块都是"要看的时候才看"的东西，常驻在长页里把体检结论与设置项挤得更远。
      // 三块的内容各自算成变量（auditContent / snapshotContent / liveContent），这里只给外壳。
      const [compatDialogOpen, setCompatDialog] = React.useState('')
      let auditContent = null
      let snapshotContent = null
      let liveContent = null
      /**
       * 兼容页自己的弹窗外壳。**必须手写 DOM** —— CompatPage 在 `apply` 之外，引用 apply 内的
       * `Modal` 就是渲染期 ReferenceError、整块面板白屏（2026-09-19 真踩过一次）。
       * 与「清理旧备份」「访问令牌」两处同一套行为：点遮罩空白关、Esc 关、Tab 圈在框内。
       *
       * @param fixed 固定高度。只给「最近改动」这种**内容长短会变、但希望框不跳**的列表；
       *   表单类（整机迁移）与条数固定的（注入实况）用自适应高度，否则内容少时框里一片空。
       */
      const compatDialog = function (id, title, content, fixed) {
        const close = function () { setCompatDialog(''); setBrowse(null) }
        return React.createElement('div', {
          key: id + '-mask', className: 'dsm-mask',
          onMouseDown: function (e) { if (e.target === e.currentTarget) close() },
        }, React.createElement('div', {
          tabIndex: -1, className: 'dsm-modal dsm-modal-lg' + (fixed ? ' dsm-compat-dialog' : ''), role: 'dialog', 'aria-modal': 'true',
          'aria-labelledby': 'dsm-compat-dialog-title-' + id,
          onKeyDown: function (e) { if (!handleModalEscape(e, close)) trapModalFocus(e.currentTarget, e) },
        },
          React.createElement('div', { className: 'dsm-modal-head' },
            React.createElement('h3', { className: 'dsm-modal-title', id: 'dsm-compat-dialog-title-' + id }, title),
            // 关闭钮统一走共享的 X 图标钮（REDESIGN §4.2：关闭不是一行文字，是右上角一颗 X）。
            React.createElement(ModalCloseButton, { label: t('btn.close'), onClick: close })),
          React.createElement('div', { className: 'dsm-modal-body' }, content)))
      }
      /** 顶部那一栏的三个入口按钮（quiet 弱化，REDESIGN §6 兼容行特例 §9-1：常驻可见）。 */
      const compatDialogButton = function (id, label) {
        return React.createElement('button', {
          key: id,
          type: 'button', className: 'dsm-btn dsm-btn-quiet',
          onClick: function () { setCompatDialog(id) },
        }, label)
      }

      const body = []
      // 块级子项统一在这里加 key：`body` 是数组，React 要求每个直接子项有稳定 key。
      const push = function (node) {
        body.push(React.cloneElement(node, { key: 'compat-' + String(body.length) }))
      }
      // 访问令牌（用户裁定 2026-09-18：放在「注入」**上面** —— 令牌不过时写操作全被拒，
      // 它是"先解决才能用别的"的一件事，位置就该在设置项之前）。
      //
      // 排版口径（2026-10-22 第四次重构）：原来的「状态框 + 四行管理清单」太占地方，
      // 四行里「删除令牌 / 清除令牌」又几乎看不出区别，于是并成**两行**：
      //
      //   ① 令牌行：胶囊 + 一句实况 + 设置/修改/删除/锁定。待解锁时输入框就长在这一行
      //      下面；写配置的表单全在弹窗里，页面上没有会展开收起的东西。
      //   ② 保护开关行：一颗 Switch（开启后每次启动要解锁）。
      //
      //   「删除令牌」与原来的「清除令牌」合并：删配置的同时忘掉本机记录，一步回到
      //      "还没有令牌"；只想清本机、不动配置时用「锁定」（已解锁时才出现）。
      //
      //   反馈模型不变：页面**永远不出现游离的结果框**。成功 = 弹窗收起 / 胶囊更新；
      //      失败 = 弹窗不关、错误显示在弹窗内部（`field` 归属）。红色只出现在确认按钮上。
      const tokenHostConfigured = !!(tokenState && tokenState.hostConfigured)
      // 配置文件里**有值**（含 tokenDisabled=true 的保留态）。它和 hostConfigured 的区别：
      // 后者说的是"当前进程拿到的值"，刚写入、还没重启时只有它为 true。
      const tokenConfigHasToken = !!(tokenState && tokenState.configHasToken)
      // 「有没有令牌可管理」：配置里有，或当前进程里有（环境变量供的令牌只体现在后者）。
      const tokenConfigured = tokenHostConfigured || tokenConfigHasToken
      // 当前进程里令牌**是否在生效**（宿主回的 `active`：关掉或没配都是 false）。
      const tokenActive = !!(tokenState && tokenState.active)
      // 开关反映**配置意图**（文件里开没开），胶囊反映**当前进程**。改了配置还没重启时
      // 两边会不一致，由下方「待重启」横幅解释；开关若跟着进程走，点完不会动，看起来
      // 像没生效。环境变量供的令牌在配置里没有值，只看文件侧的开关旗标。
      const tokenEnvToken = !!(tokenState && tokenState.envToken)
      const tokenProtectOn = !!tokenState && tokenState.configDisabled !== true
        && (tokenEnvToken || tokenConfigHasToken)
      // 本次进程解锁没有（本机这串被宿主认可了）。
      const tokenUnlocked = !!TOKEN && !!(tokenState && tokenState.accepted)
      // 胶囊五态：未设置 / 待重启 / 已关闭 / 已开启·待解锁 / 已开启·已解锁。
      const tokenKind = !tokenState
        ? 'loading'
        : (!tokenConfigured ? 'unset'
          : (tokenActive
            ? (tokenUnlocked ? 'unlocked' : 'locked')
            : (tokenState.pendingRestart && tokenState.configDisabled !== true ? 'pending' : 'off')))
      // 待解锁 = 胶囊说"待解锁"（本机没填 / 填了没被认可）。控件槽跟胶囊同一判据，
      // 免得出现"说待解锁却没有输入框"的死路。
      const tokenNeedsUnlock = tokenKind === 'locked'
      // 绿=这一程能改配置；告警=要注意（开着但没解锁 / 关着 / 待重启）；灰=还没配。
      const tokenPillTone = tokenKind === 'unlocked'
        ? ' dsm-pill-ok'
        : (tokenKind === 'off' || tokenKind === 'locked' || tokenKind === 'pending' ? ' dsm-pill-warn' : ' dsm-pill-muted')
      const tokenModalOpen = tokenModal !== null
      const tokenSetInvalid = tokenModalOpen && tokenModal.mode === 'set' && tokenModal.next !== tokenModal.repeat
      // 错误只出现在**触发它的弹窗内部**（`field` 归属：run=令牌行的实况 / current·next=
      // 设置弹窗 / off·clear·on=各自弹窗）；成功则弹窗收起、状态自己更新。
      const tokenFormError = function (fields) {
        if (!tokenMsg || !tokenMsg.field || fields.indexOf(tokenMsg.field) < 0) return null
        return React.createElement('p', { className: 'dsm-token-ferr dsm-feedback dsm-error', role: 'alert' }, tokenMsg.text)
      }
      // 令牌行的说明：实况句与解锁 / 开关错误共用一格 —— 错误顶替实况（红色），行高、位置都不变。
      const tokenRowError = !!(tokenMsg && (tokenMsg.field === 'run' || tokenMsg.field === 'protect'))
      const tokenStatusText = !tokenState ? ''
        : tokenRowError
          ? tokenMsg.text
          : (tokenKind === 'unset' ? t('compat.token.sentence.unset')
            : tokenKind === 'pending' ? '' // 下方「待重启」横幅已经把话说完，不重复
              : t('compat.token.sentence.' + tokenKind))
      const tokenStatusLine = tokenStatusText
        ? React.createElement('span', {
            className: tokenRowError ? 'dsm-token-stat-err' : undefined,
          }, tokenStatusText)
        : null
      // 控件槽：只有「待解锁」态才有内容（输入框 + 解锁）。已解锁后胶囊本身就是标识，
      // 不再重复摆一枚「已解锁」。
      const tokenControl = tokenNeedsUnlock
        ? React.createElement('div', { className: 'dsm-token-unlock' },
          React.createElement('input', {
            ref: tokenInputRef,
            // 令牌填错时把这一格标红（`field` 口径见 configureHostToken / saveToken）。
            className: 'dsm-control' + (tokenMsg && tokenMsg.field === 'run' ? ' dsm-rule-invalid' : ''),
            type: 'password', value: tokenDraft,
            placeholder: t('compat.token.placeholder'), 'aria-label': t('compat.token'),
            onChange: function (ev) { setTokenDraft(ev.target.value) },
            // 回车 = 解锁（与弹窗同一口径：按钮与回车行为一致）。
            onKeyDown: function (ev) { if (ev.key === 'Enter' && tokenDraft.trim()) saveToken() },
          }),
          React.createElement('button', {
            type: 'button', className: 'dsm-btn',
            disabled: !tokenDraft.trim(), onClick: saveToken,
          }, t('compat.token.save')))
        : null
      // 令牌行右侧的动作：锁定 / 设置或修改 / 删除，三颗同宽并排。
      // 红色只出现在弹窗里的确认按钮上。
      const tokenActions = []
      // 「锁定」只在本机记住了东西时出现：它只收紧权限（忘掉本机令牌 + 重新挂上
      // 验证闩），不需要再输一次，点了就地生效。
      if (TOKEN) {
        tokenActions.push(React.createElement('button', {
          key: 'lock', type: 'button',
          className: 'dsm-btn dsm-btn-secondary dsm-btn-lock',
          title: t('compat.token.lock.title'),
          onClick: clearToken,
        }, t('compat.token.lock')))
      }
      // 设置↔修改用 fixedLabelPair 定宽：刚写入、还没重启时 tokenHostConfigured 还是
      // false，但配置里已经有值了 —— 文案按 tokenConfigured 判，避免把它说成"设置"。
      tokenActions.push(React.createElement('button', {
        key: 'edit', type: 'button',
        className: 'dsm-btn dsm-btn-secondary dsm-btn-bulk',
        disabled: !tokenState,
        onClick: function () { openTokenModal('set') },
      }, fixedLabelPair(
        t(tokenConfigured ? 'compat.token.edit.btn' : 'compat.token.setHost.btn'),
        t(tokenConfigured ? 'compat.token.setHost.btn' : 'compat.token.edit.btn'))))
      if (tokenConfigured) {
        tokenActions.push(React.createElement('button', {
          key: 'delete', type: 'button',
          className: 'dsm-btn dsm-btn-secondary dsm-btn-bulk',
          // 配置里没有值可删（令牌来自环境变量）时禁用；悬停那句说明原因。
          disabled: !tokenState || !tokenConfigHasToken,
          title: tokenConfigHasToken ? t('compat.token.clearHost.rowHint') : t('compat.token.clearHost.envHint'),
          onClick: function () { openTokenModal('clear') },
        }, fixedLabelPair(t('compat.token.clearHost.btn'), t('compat.token.clearHost.btn'))))
      }
      // 保护开关：没有令牌时没有可开关的东西（开关点了也没有校验对象），禁用。
      // 说明写**当前状态**（不是"点一下会怎样"）—— 开关开着时还写着"暂时停用校验"
      // 会让用户以为它已经停了。
      const tokenProtectHint = !tokenState
        ? ''
        : (!tokenConfigured
          ? t('compat.token.protect.unset')
          : (tokenProtectOn ? t('compat.token.protect.on') : t('compat.token.protect.off')))
      push(section(t('compat.token'), t('compat.token.manage.hint'),
        React.createElement('div', { className: 'dsm-token-block' },
          React.createElement(SettingsRow, {
            name: t('compat.token.row.token'),
            tag: React.createElement('span', { className: 'dsm-pill' + tokenPillTone },
              tokenState ? t('compat.token.pill.' + tokenKind) : '…'),
            desc: tokenStatusLine,
            descTitle: tokenStatusText || null,
            control: tokenActions,
          }),
          tokenControl,
          React.createElement(SettingsRow, {
            name: t('compat.token.row.protect'),
            desc: tokenProtectHint,
            control: React.createElement(Switch, {
              on: tokenProtectOn,
              disabled: !tokenState || !tokenConfigured,
              label: t('compat.token.row.protect'),
              onClick: function () {
                // 关闭是减防护：仍按既定口径弹窗再输一次当前令牌。
                if (tokenProtectOn) { openTokenModal('off'); return }
                // 开启是收紧方向：本次启动已经解锁（请求头带着宿主认可的令牌）就直接开，
                // 不再为一次开关弹一层窗；失败时错误落在令牌行的说明上。
                if (tokenState && tokenState.accepted) {
                  configureHostToken('on', '', '', 'protect')
                  return
                }
                openTokenModal('on')
              },
            }),
          }),
          // 令牌来自环境变量：配置里没有可删的值，删除键是灰的 —— 说清楚它为什么灰。
          tokenEnvToken && !tokenConfigHasToken
            ? React.createElement('p', { className: 'dsm-help' }, t('compat.token.envNote'))
            : null,
          // 配置改了但没重启：这句必须显眼，否则用户会以为"设置了却没反应"。它同时是
          // 写配置成功的**唯一回执** —— 成功 = 弹窗收起 + 这句横幅出现，不另弹结果框。
          tokenState && tokenState.pendingRestart
            ? React.createElement('div', { className: 'dsm-feedback dsm-warning', role: 'status' }, t('compat.token.pendingRestart'))
            : null,
          // loader 行读不到：**所有**写配置的操作都会被宿主拒绝 —— 它是管理区的前置
          // 事实，作为一行说明放在区块底部。
          tokenState && tokenState.configFound === false
            ? React.createElement('p', { className: 'dsm-help' }, t('compat.token.notFound'))
            : null),
        true))

      // 隔离粒度（0.21.2，用户 2026-10-21）：排在「访问令牌」与「注入」之间 —— 它决定这一页
      // 与下面各页"按哪一层取数"。切换不是删除：另一侧的记录原样保留（服务端只播种缺的那一侧）。
      // 小节副标题与"按哪一层隔离"那格按用户口径删掉，只留两颗按钮与当前态那一句。
      push(section(t('compat.scopeMode'), null,
        React.createElement('div', { className: 'dsm-scope-mode' },
          // 两个互斥值用分段控件（与 MCP 的「传输方式」同款，用户 2026-10-21）：下拉要多点一下
          // 才看得见另一档，而这里一共就两档。
          React.createElement('div', { className: 'dsm-form-seg', role: 'group', 'aria-label': t('compat.scopeMode') },
            SCOPE_MODE_OPTIONS.map(function (o) {
              return React.createElement('button', {
                key: o.value, type: 'button', title: t(o.tipKey), disabled: scopeModeBusy,
                'aria-pressed': scopeMode === o.value ? 'true' : 'false',
                onClick: function () { changeScopeMode(o.value) },
              }, t(o.labelKey))
            })),
          React.createElement('span', { className: 'dsm-scope-mode-hint' },
            scopeIsGlobalMode
              ? t('compat.scopeMode.current.global')
              : (scopeIsWorkspaceMode ? t('compat.scopeMode.current.workspace') : t('compat.scopeMode.current.session'))),
          scopeModeError ? React.createElement('span', { className: 'dsm-feedback dsm-warning', role: 'alert' }, scopeModeError) : null,
          // 坍缩摘要只在「确实丢了东西」时出现（dropped > 0），不打扰常规切换。
          scopeModeNotice ? React.createElement('span', { className: 'dsm-feedback dsm-ok', role: 'status' }, scopeModeNotice) : null)))

