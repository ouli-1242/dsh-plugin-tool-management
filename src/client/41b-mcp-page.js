        // MCP 服务页：与 Skills 页共用 dsm-* 设计语言（统计卡 / 筛选 / 分组卡片 / 模态框）。
        function MCPPage() {
          // 本页订阅当前层（0.21.2）：行首圆点的蓝标、开关的生效值都跟着层走。
          // `mcpm-list` 是全局口径（服务端不认识 sessionId），会话层只做本地投影，
          // 所以这里**不重取**，只重渲染 —— 5 秒一次的轮询已经把全局那份带回来了。
          var scopeState = useScopeLayer()
          const [state, setState] = React.useState({ loading: true, error: null, rows: [], paths: null, errors: [], warnings: [], patchStamps: {} })
          const [msg, setMsg] = React.useState(null)
          const [busy, setBusy] = React.useState(null)
          const [query, setQuery] = React.useState('')
          // 过滤用防抖值（输入框仍绑 `query`）：本页每 5 秒轮询一次（内容没变不重渲染，
          // 见 applyRows 的指纹去重），不防抖就是"每个按键"都全量扫一遍列表。轮询改的是
          // rows 不是 query，所以输入期间不会被轮询打断。
          const debouncedQuery = useDebouncedValue(query)
          const [levelFilter, setLevelFilter] = React.useState('')
          const [collapsed, setCollapsed] = React.useState({})
          const [formModal, setFormModal] = React.useState(null)
          // 切走这一页 → 这一页的关窗暂存作废（见 42-shared-ui.js 的 useFormDraftScope）。
          useFormDraftScope('mcp:')
          // 表单的本地校验结果（不塞进 formModal：那对象是发给服务端的 payload 形状）。
          const [formError, setFormError] = React.useState(null)
          const [detail, setDetail] = React.useState(null)
          // 工具列表的本地搜索：只影响详情弹窗内的渲染，不发给服务端。
          const [toolQuery, setToolQuery] = React.useState('')
          // 详情弹窗的请求序号：见 openDetail / closeDetail（晚到响应不得复活弹窗）。
          const detailSeqRef = React.useRef(0)
          const [confirmRow, setConfirmRow] = React.useState(null)
          // 「全部关闭」确认：与删除不同，它切断的是**正在用它的会话** —— 必须问一次。
          const [stopConfirm, setStopConfirm] = React.useState(null)
          const [reveal, setReveal] = React.useState(false)
          const [settings, setSettings] = React.useState(null)
          const [compactConfirm, setCompactConfirm] = React.useState(false)
          // 停用表损坏 / 不可读时的恢复入口（0.21.2）：破坏性写，先确认再执行。
          const [disabledResetConfirm, setDisabledResetConfirm] = React.useState(false)
          // A1：粘贴 JSON 导入 / 导出两个弹窗（0.15.0）。
          const [jsonImportOpen, setJsonImportOpen] = React.useState(false)
          const [jsonExportOpen, setJsonExportOpen] = React.useState(false)
          // （这里曾经有一颗「回收站」：MCP 本域没有回收站类目，点开的是六类共用的全局视图。
          //  2026-10-12 裁定「回收站一个功能页就是一个」后删掉 —— 会话页同理。MCP 的删除走
          //  宿主配置，插件不留快照，所以这一域本来就没有可恢复的东西。）
          // （B1 的「配置体检」状态与 `inspectKeyOf` 已随体检功能一起删除，见下方 openDetail
          //  上面那段说明。原先这里还有一颗每行「检查」按钮和它的结果面板。）
          const [undo, setUndo, dismissUndo] = useUndoState()

          // 上一次列表响应的内容指纹（applyRows 写入）。轮询通常带回一模一样的数据：
          // 指纹没变就跳过 setState，否则每 5 秒整页换一批新对象，所有 useMemo、React
          // 协调、开着的弹窗全部跟着空转一遍 —— 自动化点击与用户输入都可能被这阵重渲染
          // 打断（2026-09-29 GUI 测试实录）。
          const lastListFingerprint = React.useRef(null)

          const refresh = (withReveal, onRows, silent) => {
            const useReveal = withReveal === undefined ? reveal : withReveal === true
            // 手动刷新（含首次加载）先把按钮切到「刷新中…」并禁用 —— 点完毫无反馈等于没点。
            // 轮询不算（定时器传 silent=true）：它每几秒跑一次，切文案会让按钮一直闪。
            if (!silent) setState((prev) => Object.assign({}, prev, { loading: true }))
            // 明文视图走独立的 mcpm-reveal op（host 端要求带对的访问令牌），
            // mcpm-list 始终脱敏、无令牌也能渲染页面。
            const applyRows = (res) => {
              const rows = (res && res.rows) || []
              // 指纹必须覆盖 setState 会写进 state 的每个字段（loading / error 除外：
              // 它们由下面的 updater 单独判定 —— 手动刷新挂起的 loading、上一轮的错误
              // 提示，即使数据没变也要用这次响应收尾）。
              const fingerprint = JSON.stringify([
                res && res.ok, res && res.error, rows, res && res.paths, res && res.errors,
                res && res.warnings, (res && res.anyLocked) === true, (res && res.activeScene) || null,
                (res && res.disabledState) || 'ok', (res && res.disabledIssue) || null,
                (res && res.patchStamps) || {},
              ])
              const changed = fingerprint !== lastListFingerprint.current
              lastListFingerprint.current = fingerprint
              setState((prev) => (changed || prev.loading || prev.error ? {
                loading: false,
                error: res && res.ok ? null : ((res && res.error) || mt('mcp.msg.loadFailed')),
                rows,
                paths: (res && res.paths) || null,
                errors: (res && res.errors) || [],
                warnings: (res && res.warnings) || [],
                locked: (res && res.anyLocked) === true,
                // 场景内开关由档案定义：页面上这些开关置灰，并说明去哪儿改。
                scene: (res && res.activeScene) || null,
                // 停用表状态（0.21.2）：unknown 时所有 mcp__* 都被执行侧拒绝，
                // 页面要挂横幅并把逐工具开关锁住，不能报成"全部开着"。
                disabledState: (res && res.disabledState) || 'ok',
                disabledIssue: (res && res.disabledIssue) || null,
                // 每层补丁的内容指纹：编辑表单保存时带回去，服务端核对后才写。
                patchStamps: (res && res.patchStamps) || {},
              } : prev))
              if (onRows) onRows(rows)
            }
            apiCall(useReveal ? 'mcpm-reveal' : 'mcpm-list', {}).then((res) => {
              // 明文被拒（未配令牌 / 令牌不对）：退回脱敏列表。**提示本身不在这里管** ——
              // apiCall 已经把「令牌没过」记进了那份与页面无关的状态，由弹窗或页面级提示条
              // 渲染一份（原来这里存一份 revealError，好处是没有的，坑是：每次刷新都得
              // 小心别把它抹掉 —— 见 2026-09-18 的"提示几秒后自己消失"）。
              if (useReveal && res && res.ok === false) {
                setReveal(false)
                return apiCall('mcpm-list', {}).then(applyRows)
              }
              applyRows(res)
            }).catch((e) => setState({
              loading: false, error: errMsg(e), rows: [], paths: null, errors: [], warnings: [], locked: false,
              disabledState: 'ok', disabledIssue: null, patchStamps: {},
            }))
          }
          // The polling tick must always call the newest refresh closure, while
          // the interval itself only changes when the saved settings change.
          const refreshRef = React.useRef(refresh)
          refreshRef.current = refresh

          React.useEffect(() => { refresh(false) }, [])
          React.useEffect(() => {
            apiCall('mcpm-settings', {}).then((res) => {
              if (res && res.ok && res.settings) setSettings(res.settings)
            }).catch(() => {})
          }, [])
          React.useEffect(() => {
            const ms = (settings && settings.pollIntervalMs) || 5000
            return ctx.interval(() => {
              // 窗口隐藏时暂停轮询：回来后的第一次请求会带回最新列表。
              if (typeof document !== 'undefined' && document.hidden) return
              refreshRef.current(undefined, null, true)
            }, ms)
          }, [settings])
          React.useEffect(() => {
            // 只有**成功**提示才自动消失：警告 / 错误要么需要用户去处理（点提示右侧的
            // 「填写令牌」之类），要么是"这次没生效"的唯一线索 —— 4 秒后自己没了，用户
            // 就只能看到「点了没反应」。这也与 Notice 的既定语义一致（错误常驻到下一次操作，
            // 而 run() 每次操作都会先 setMsg(null) 收掉旧的）。2026-09-19 用户实测。
            if (!msg || msg.kind !== 'ok') return undefined
            return ctx.timeout(() => setMsg(null), 4000)
          }, [msg])

          const run = (method, args, label, onOk, onFail) => {
            setMsg(null)
            setBusy(label)
            apiCall(method, args).then((res) => {
              if (res && res.ok) {
                // 场景内改开关：档案没跟上的话要说出来，别只报「成功」（详见 sceneSyncWarn）。
                const warn = sceneSyncWarn(mt, res)
                setMsg(warn ? { kind: 'warn', text: opMsg(res) + ' ' + warn } : opMsg(res))
                refresh()
                if (onOk) onOk()
              } else if (!(onFail && onFail(res) === true)) {
                setMsg({ kind: 'err', text: (res && res.error) || mt('mcp.msg.failed') })
              }
            }).catch((e) => setMsg({ kind: 'err', text: errMsg(e) })).then(() => setBusy(null))
          }

          /**
           * 全部启动 / 全部停用。
           *
           * 只算本操作真正管得到的行：`mcpm-set-all` 改的是补丁里的行，而列表里还混着 loader 行
           * （`level === 'loader'` —— 宿主 loader 清单里有、补丁里却没有对应条目的那些）。
           * 把它们算进来会让「本次改动 N 个」虚高，撤销还会去调一个补丁里并不存在的条目。
           *
           * 撤销条上的「当前共 N 个处于启用状态」用目标态直接推算，不等刷新回来 ——
           * 全部启动 / 停用会把每一条都设成目标态，所以结果是个确定值。
           */
          const setAllServers = () => {
            const turnOn = !bulkAllOn
            const changed = bulkServers
              .map((row) => ({ serverName: String(row.serverName || row.id), on: rowOnInLayer(row) }))
              .filter((item) => item.on !== turnOn)
            if (!changed.length) return
            // 会话作用域（0.21.2，决策 9）：会话层只改"本对话看不看得到"（认领 / 撤销认领），
            // **不写补丁**。逐台写 `scope-set`；撤销按操作前的生效值写回。
            if (scopeIsSession()) {
              const sessionId = scopeState.sessionId
              setMsg(null)
              setBusy('setall')
              Promise.all(changed.map((item) => apiCall('scope-set', {
                sessionId: sessionId, domain: 'mcp', key: item.serverName, value: turnOn, noLinkage: true,
              }).catch((e) => ({ ok: false, error: errMsg(e) })))).then((results) => {
                setBusy(null)
                const failed = results.filter((r) => !r || r.ok === false).length
                if (failed) setMsg({ kind: 'err', text: mt('mcp.msg.failed') })
                else setMsg({ kind: 'ok', text: mt('mcp.msg.ok') })
                try { refreshScope() } catch (e) { /* 面板没开着也只是白跑一次读 */ }
                refresh()
                if (failed) return
                setUndo({
                  text: mt('undo.mcp', {
                    action: mt(turnOn ? 'bulk.enabled' : 'bulk.disabled'),
                    count: changed.length,
                    enabled: turnOn ? bulkServers.length : 0,
                  }),
                  items: changed,
                  sessionScoped: true,
                  revert: (item) => apiCall('scope-set', {
                    sessionId: sessionId, domain: 'mcp', key: item.serverName, value: item.on, noLinkage: true,
                  }),
                })
              })
              return
            }
            // 全局层 = 写**意图**（0.21.2）：off 不再立刻停 —— 还在用它的会话按租约继续跑，
            // 只有「全部关闭」才切断。撤销按操作前的意图值逐台写回。
            setMsg(null)
            setBusy('setall')
            apiCall('scope-intent-set', { domain: 'mcp', keys: changed.map((item) => item.serverName), value: turnOn ? 'on' : 'off', noLinkage: true })
              .then((res) => {
                if (res && res.ok === false) { setMsg({ kind: 'err', text: (res && res.error) || mt('mcp.msg.failed') }); return }
                if (res && res.warnings && res.warnings.length) setMsg({ kind: 'warn', text: res.warnings.join('；') })
                else setMsg({ kind: 'ok', text: mt('mcp.msg.ok') })
                try { refreshScope() } catch (e) { /* 同上 */ }
                refresh()
                setUndo({
                  text: mt('undo.mcp', {
                    action: mt(turnOn ? 'bulk.enabled' : 'bulk.disabled'),
                    count: changed.length,
                    enabled: turnOn ? bulkServers.length : 0,
                  }),
                  items: changed,
                  // 这一栏只用来在撤销后重拉作用域（意图改了，面板的全局开关要跟着变）。
                  sessionScoped: true,
                  revert: (item) => apiCall('scope-intent-set', { domain: 'mcp', keys: [item.serverName], value: item.on ? 'on' : 'off', noLinkage: true }),
                })
              })
              .catch((e) => setMsg({ kind: 'err', text: errMsg(e) }))
              .then(() => setBusy(null))
          }

          /**
           * 撤销刚做的批量启停：按**操作前**的状态逐条写回。
           * 复用 `mcpm-set-enabled` 而不是再调一次 `mcpm-set-all` —— 后者只有一个 enabled 参数，
           * 「原本一半开一半关」时会把那些也一并打开，等于撤销撤销错了。
           */
          const undoSetAll = () => {
            const entry = undo
            if (!entry) return
            setUndo(null)
            setBusy('undo')
            runUndo(entry).then((failed) => {
              setBusy(null)
              setMsg(failed ? { kind: 'err', text: mt('undo.failed', { count: failed }) } : { kind: 'ok', text: mt('undo.done') })
              if (entry.sessionScoped === true) {
                try { refreshScope() } catch (e) { /* 面板没开着也只是白跑一次读 */ }
              }
              refresh()
            })
          }

            // 新增与编辑各存一份（编辑按条目 id 分键：改 A 关窗不会串到 B）。
            const formDraftKey = (modal) => (modal && modal.mode === 'edit' ? 'mcp:edit:' + modal.id : 'mcp:create')
            const openAdd = () => {
              setFormError(null)
              setFormModal(takeFormDraft('mcp:create') || Object.assign({ mode: 'add', id: null }, emptyForm()))
            }
              const openEdit = (row, force) => {
                setFormError(null)
                // `force` = 冲突后重新加载：跳过草稿，用磁盘上的最新一行重建表单。
                if (!force) {
                  const draft = takeFormDraft('mcp:edit:' + row.id)
                  if (draft) { setFormModal(draft); return }
                }
                setFormModal({
                  mode: 'edit',
                  id: row.id,
                  serverName: row.serverName || '',
                  transport: row.transport === 'stdio' ? 'stdio' : 'streamable-http',
                  url: row.url || '',
                  command: row.command || '',
                  args: (row.args || []).join('\n'),
                  headers: kvToLines(row.headers),
                  env: kvToLines(row.env),
                  level: row.level === 'global' ? 'global' : 'project',
                  // 备注也在编辑表单里改（用户 2026-10-18：「mcp 备注编辑功能应该在编辑页，
                  // 详细页只能看」）：详情页是只读视图，写动作一律回到这张表。
                  // `origNote` 留一份原文用于判断"这次到底改没改备注"—— 没改就不多写一次侧车。
                  note: row.notes || '',
                  origNote: row.notes || '',
                  // 打开时那一层补丁的内容指纹：保存时带回去，服务端核对后才写（并发编辑判据）。
                  stamp: (state.patchStamps || {})[row.level] || null,
                })
              }
            const closeForm = () => { setFormError(null); setFormModal(null) }
            // 只有"关掉"这条路存草稿（提交成功走的是 closeForm 本身，不进这里）——
            // 所以不需要"成功后清草稿"那一步。
            const dismissForm = () => { const cur = formModal; closeForm(); if (cur) stashFormDraft(formDraftKey(cur), cur) }
            const setFormField = (key) => (ev) => { setFormError(null); setFormModal(Object.assign({}, formModal, { [key]: ev.target.value })) }
            const setFormValue = (key, value) => { setFormError(null); setFormModal(Object.assign({}, formModal, { [key]: value })) }
            /**
             * 提交前先把服务端的三条硬规则在本地过一遍（`mcpm-add` / `mcpm-edit` 里同一套判据）：
             * 服务名 1-32 位 `[A-Za-z0-9_-]`、http(s) 传输的地址必须以 http(s):// 开头、stdio 的命令非空。
             * 不在本地拦，就得等一次往返才拿到一句报错 —— 而且弹窗还开着，用户看不出刚才错在哪。
             * 判据刻意只抄这三条：**重名**依赖服务端全量名单，本地拿不全，交给服务端。
             */
            const validateForm = (payload) => {
              const serverName = String(payload.serverName || '').trim()
              if (!/^[A-Za-z0-9_-]{1,32}$/.test(serverName)) return mt('mcp.form.err.serverName')
              if (payload.transport === 'stdio') {
                if (!String(payload.command || '').trim()) return mt('mcp.form.err.command')
              } else if (!/^https?:\/\//.test(String(payload.url || '').trim())) {
                return mt('mcp.form.err.url')
              }
              return null
            }
            const submitForm = (force) => {
              const payload = Object.assign({}, formModal)
              if (payload.transport === 'stdio') { payload.url = ''; payload.headers = '' }
              else { payload.command = ''; payload.args = ''; payload.env = '' }
              const invalid = validateForm(payload)
              if (invalid) { setFormError(invalid); return }
            const args = {
              serverName: payload.serverName,
              transport: payload.transport,
              level: payload.level,
              url: payload.url,
              command: payload.command,
              args: payload.args,
              headers: payload.headers,
              env: payload.env,
            }
            if (payload.mode === 'edit') {
              args.id = payload.id
              // 并发编辑判据：打开表单时那一层补丁的指纹。`force` = 用户明确选择覆盖。
              if (!force && payload.stamp) args.expectedStamp = payload.stamp
            }
            // 备注只在新增时带：服务端在写补丁的同一次锁里落进侧车（见 mcpmAdd）。
            else args.note = payload.note
            // 编辑态：备注在**保存之后**单独写一次（`mcpm-edit` 不碰侧车）。改过才写 ——
            // 没改就多一次写盘 + 刷新 updatedAt，没有意义。
            const noteChanged = payload.mode === 'edit' && String(payload.note || '').trim() !== String(payload.origNote || '').trim()
            run(payload.mode === 'edit' ? 'mcpm-edit' : 'mcpm-add', args, 'form', function () {
              closeForm()
              if (noteChanged) {
                apiCall('mcpm-note', { id: payload.id, note: payload.note }).then(function (res) {
                  if (res && res.ok === false) setMsg({ kind: 'warn', text: mt('mcp.msg.noteFailed') })
                }).catch(function () { setMsg({ kind: 'warn', text: mt('mcp.msg.noteFailed') }) }).then(function () { refresh() })
              }
            }, function (res) {
              // 补丁文件在别处被改过：留在表单里，给出「重新加载 / 覆盖保存」两条出路。
              if (res && res.code === 'stale-write') {
                setFormModal(Object.assign({}, formModal, { stale: true }))
                setFormError(t('stale.write.conflict'))
                return true
              }
              return false
            })
          }
          /**
           * 冲突后的「重新加载」：重读补丁，用磁盘上的那一行重建表单（丢掉本地改动）。
           * 直接调 `mcpm-list` 而不是等下一次轮询 —— 轮询的 5 秒里用户会以为按钮坏了。
           */
          const reloadForm = () => {
            if (!formModal || formModal.mode !== 'edit') return
            setBusy('form')
            apiCall('mcpm-list', {}).then(function (res) {
              setBusy(null)
              if (!res || !res.ok) { setFormError((res && res.error) || mt('mcp.msg.loadFailed')); return }
              const rows = res.rows || []
              setState(function (prev) { return Object.assign({}, prev, { rows: rows, patchStamps: res.patchStamps || {} }) })
              const row = rows.find(function (r) { return r.id === formModal.id && r.level === formModal.level })
              if (!row) { closeForm(); refresh(); return }
              setFormModal({
                mode: 'edit',
                id: row.id,
                serverName: row.serverName || '',
                transport: row.transport === 'stdio' ? 'stdio' : 'streamable-http',
                url: row.url || '',
                command: row.command || '',
                args: (row.args || []).join('\n'),
                headers: kvToLines(row.headers),
                env: kvToLines(row.env),
                level: row.level === 'global' ? 'global' : 'project',
                note: row.notes || '',
                origNote: row.notes || '',
                stamp: (res.patchStamps || {})[row.level] || null,
              })
              setFormError(null)
            }).catch(function (e) { setBusy(null); setFormError(errMsg(e)) })
          }

          // 「启动中」的乐观记账（用户 2026-10-15：呼吸灯要过一会才出现）：翻开开关那一刻宿主
          // 还没把条目起起来，轮询到的仍是停用前的那份状态，于是灯要等下一次轮询（5 秒）才呼吸。
          // 点下时先记一笔，相位报回 active 即不再算数；30 秒后自动作废 —— 真起不来的条目不该永远呼吸。
          const STARTING_TTL_MS = 30000
          const [startingRows, setStartingRows] = React.useState({})
          const startingKey = (row) => row.id + '@' + row.level
          const markStarting = (row) => {
            setStartingRows((prev) => Object.assign({}, prev, { [startingKey(row)]: Date.now() }))
          }
          const clearStarting = (row) => {
            setStartingRows((prev) => {
              if (prev[startingKey(row)] === undefined) return prev
              const next = Object.assign({}, prev)
              delete next[startingKey(row)]
              return next
            })
          }
          const isStarting = (row) => {
            const ts = startingRows[startingKey(row)]
            return ts !== undefined && Date.now() - ts < STARTING_TTL_MS
          }

          // Toggling updates only the clicked row (scroll position and expanded
          // groups survive); a failed write re-reads the server state instead.
          const toggleRow = (row) => {
            setMsg(null)
            // 会话作用域（0.21.2）：会话层下只改"本会话看不看得到这台服务器"（租约 / 撤销认领），
            // **不动补丁、不断连接** —— 别的对话照常用。
            if (scopeIsSession()) {
              // 同名两层行按"任一行开着"算全局（与会话快照同一口径）。
              const globalOn = serverGlobalOn(row)
              const current = scopeFlag('mcp', String(row.serverName || row.id), globalOn)
              const nextOn = !current.value
              setBusy(row.id + ':toggle')
              scopeWriteFlag('mcp', String(row.serverName), nextOn, function () { return { ok: true } })
                .then((res) => {
                  if (res && res.ok === false) { setMsg({ kind: 'err', text: (res && res.error) || mt('mcp.msg.failed') }); return }
                  // 拨开一台全局关着的服务器会成为本会话的**租约**（连接跑起来、别的对话
                  // 看不到）；服务端把这件事写进回执的警告里，这里照实转述。
                  if (res && res.warnings && res.warnings.length) setMsg({ kind: 'warn', text: res.warnings.join('；') })
                  refresh()
                })
                .catch((e) => { setMsg({ kind: 'err', text: errMsg(e) }); refresh() })
                .then(() => setBusy(null))
              return
            }
            // 全局层（0.21.2）= 写**意图**，不是补丁：off 之后仍被会话认领的服务器保持运行
            // （租约），只有「全部关闭」才切断它们。开关读的也是意图（见 `serverGlobalOn`）。
            const name = String(row.serverName || row.id)
            const nextOn = !serverGlobalOn(row)
            // 翻开 = 先按「启动中」显示（宿主拉起进程要几秒）；关掉 = 销账。
            if (nextOn) markStarting(row); else clearStarting(row)
            setBusy(row.id + ':toggle')
            scopeWriteIntent('mcp', [name], nextOn ? 'on' : 'off')
              .then((res) => {
                if (res && res.ok === false) { setMsg({ kind: 'err', text: (res && res.error) || mt('mcp.msg.failed') }); return }
                if (res && res.warnings && res.warnings.length) { setMsg({ kind: 'warn', text: res.warnings.join('；') }); return }
                const leases = scopeLeaseUnitCount('mcp', name)
                if (!nextOn && leases > 0) setMsg({ kind: 'warn', text: mt(scopeIsWorkspace() ? 'mcp.intent.keptRunningWs' : 'mcp.intent.keptRunning', { count: leases }) })
                else setMsg({ kind: 'ok', text: mt(nextOn ? 'mcp.intent.onOk' : 'mcp.intent.offOk', { name: name }) })
                refresh()
              })
              .catch((e) => { setMsg({ kind: 'err', text: errMsg(e) }); refresh() })
              .then(() => setBusy(null))
          }
          /**
           * 重连一台服务（`mcpm-restart`）：服务端先把它临时停用、等 loader 摘掉、再按重启前的
           * 状态恢复 —— 最长约 11 秒，所以**不走 `run()`**（那条路只服务"一按就回"的写操作，
           * 也没有地方放 warnings）。启用状态不变，这正是"重启"与"关掉再打开"的区别。
           * 只有驻留在补丁文件里的条目可重连：loader 行没有可写的 id/level，调用点据此置灰。
           */
          const restartRow = (row) => {
            setMsg(null)
            setBusy(row.id + ':restart')
            apiCall('mcpm-restart', { id: row.id, level: row.level }).then((res) => {
              if (res && res.ok === false) {
                setMsg({ kind: 'err', text: (res && res.error) || mt('mcp.msg.failed') })
              } else if (res && res.warnings && res.warnings.length) {
                setMsg({ kind: 'warn', text: mt('mcp.msg.restartWarn', { warning: res.warnings.join('；') }) })
              } else {
                setMsg({ kind: 'ok', text: mt('mcp.msg.restarted', { name: row.serverName }) })
              }
            }).catch((e) => setMsg({ kind: 'err', text: errMsg(e) })).then(() => { setBusy(null); refresh() })
          }

          /**
           * MCP「全部关闭」是一次性动作：全局意图写 off，并把正在认领它的会话 / 工作区
           * 一并写成显式关闭 —— 这样租约不会把它重新拉起来，也不会留下「恢复启用」状态。
           * 走 op 而不是 `scope-intent-set`：后者只能写意图，写不到那些层的开关。
           */
          const stopServerNow = (row) => {
            const name = String(row.serverName || row.id)
            setMsg(null)
            setBusy(row.id + ':intent')
            apiCall('scope-stop-now', { domain: 'mcp', key: name }).then((res) => {
              if (res && res.ok === false) { setMsg({ kind: 'err', text: (res && res.error) || mt('mcp.msg.failed') }); return }
              if (res && res.warnings && res.warnings.length) setMsg({ kind: 'warn', text: res.warnings.join('；') })
              else setMsg({ kind: 'ok', text: mt('mcp.intent.stopped', { name: name }) })
              // 租约徽章 / 行菜单立即跟着消失。不重拉整层：紧接着的 `scope-get` 可能读到写前
              // 的短 TTL 快照，而且整层重拉会按新状态重排列表。
              scopeForgetLeases('mcp', [name])
            }).catch((e) => { setMsg({ kind: 'err', text: errMsg(e) }) }).then(() => setBusy(null))
          }

          /**
           * 页头「全部关闭」：逐台走同一个 op，与行菜单里的「全部关闭」是一回事 ——
           * 只改意图停不掉正在认领它的场景 / 工作区，那些层的开关也得写成显式关闭。
           * 只在真有临时运行时出现（`scopeLeaseKeys` 非空），没东西可停就不占页头。
           */
          const stopAllServers = () => {
            const keys = scopeLeaseKeys('mcp')
            if (!keys.length) return
            setMsg(null)
            setBusy('stopall')
            apiCall('scope-stop-now', { domain: 'mcp', keys }).then((res) => {
              if (res && res.ok === false) { setMsg({ kind: 'err', text: (res && res.error) || mt('mcp.msg.failed') }); return }
              if (res && res.warnings && res.warnings.length) setMsg({ kind: 'warn', text: res.warnings.join('；') })
              else setMsg({ kind: 'ok', text: mt('scope.stopAll.done', { count: keys.length }) })
              // 页头按钮、行内徽章与开关都靠本地快照这一改立刻收掉；列表状态由 5 秒轮询跟上。
              scopeForgetLeases('mcp', keys)
            }).catch((e) => setMsg({ kind: 'err', text: errMsg(e) })).then(() => setBusy(null))
          }

          const toggleReveal = () => {
            const next = !reveal
            setReveal(next)
            // Re-read the list and feed the fresh row back into the open dialog,
            // so the masking actually flips where the user is looking.
            // 取序号：弹窗若在这趟请求回来之前就被关掉（或换了另一台服务器的详情），
            // 这次回写必须作废 —— 否则晚到的响应会把刚关掉的弹窗重新打开。
            const seq = detailSeqRef.current
            refresh(next, (rows) => {
              if (!detail || seq !== detailSeqRef.current) return
              const fresh = rows.find((item) => item.id === detail.row.id && item.level === detail.row.level)
              if (fresh) setDetail(Object.assign({}, detail, { row: fresh }))
            })
          }
          // 备注的写入随「编辑」一起提交（见 submitForm 的 noteChanged），详情页只读 ——
          // 原先这里那颗 saveNote / noteDraft 随「详细页只能看」一并删除。
          const confirmRemove = () => {
            const row = confirmRow
            setConfirmRow(null)
            if (row) run('mcpm-remove', { id: row.id, level: row.level }, row.id + ':remove')
          }
          // 「整理补丁」：删掉多余的启停覆盖块（生效值不变，只删被盖住的块与纯 no-op）。
          // 成功文案带真实删除数量；一条都没删时如实说"已经是干净的"，而不是笼统的"成功"。
          const doCompact = () => {
            setCompactConfirm(false)
            setMsg(null)
            setBusy('compact')
            apiCall('mcpm-compact', {}).then((res) => {
              if (res && res.ok) {
                const n = Number(res.removed || 0)
                setMsg({ kind: 'ok', text: n > 0 ? mt('mcp.compact.done', { count: n }) : mt('mcp.compact.clean') })
                refresh()
              } else setMsg({ kind: 'err', text: (res && res.error) || mt('mcp.msg.failed') })
            }).catch((e) => setMsg({ kind: 'err', text: errMsg(e) })).then(() => setBusy(null))
          }
          /**
           * 重置停用表（恢复通道）：只在停用表 corrupt / unreadable 时可用，服务端会拒绝
           * 正常状态下的调用。损坏时先留取证副本再写空表 —— 回执里把副本路径如实带回来。
           */
          const doDisabledReset = () => {
            setDisabledResetConfirm(false)
            setMsg(null)
            setBusy('disabled-reset')
            apiCall('mcpm-disabled-reset', {}).then((res) => {
              if (res && res.ok) {
                setMsg({
                  kind: 'ok',
                  text: res.forensics
                    ? mt('mcp.disabledReset.doneWithCopy', { path: res.forensics })
                    : mt('mcp.disabledReset.done'),
                })
                refresh()
              } else setMsg({ kind: 'err', text: (res && res.error) || mt('mcp.msg.failed') })
            }).catch((e) => setMsg({ kind: 'err', text: errMsg(e) })).then(() => setBusy(null))
          }
          /**
           * 体检（`mcpm-inspect`）已整条移除（用户 2026-10-12：「MCP 的检查功能可以移除，
           * 作用不大」）：页头那颗「全部检查」与每行的「检查」按钮、结果面板、`inspections`
           * 状态、配置指纹失效这几处一起删。它要发连通性探测、还要把 PATH 查询结果铺成
           * 一列检查项，而它给出的结论（"命令在不在 PATH 上""端点通不通"）用户在点一次
           * 「详情」时就看到了，不值得占页头一格 + 每行一颗按钮。
           * 宿主侧也一并拆掉：op-registry 的登记、manager 的装配与 `mcpm-inspect` 句柄、
           * `mcp/inspect-probe.ts` 整个模块 —— 界面既然不再有调用方，留着就是一条没人走、
           * 却仍要维护的免令牌出口。
           */
          const openDetail = (row) => {
            // 请求序号（每次开窗 +1）：两处详情弹窗共用同一份 `detail`，连点两台服务器时
            // 先发的响应可能后到并覆盖后发的那份 —— 序号对不上就丢弃。
            const seq = ++detailSeqRef.current
            setToolQuery('')
            setDetail({ row, loading: true, error: null, tools: [], disabledState: 'ok' })
            apiCall('mcpm-tools', { serverName: row.serverName }).then((res) => {
              if (seq !== detailSeqRef.current) return
              if (res && res.ok) setDetail({ row, loading: false, error: null, tools: res.tools || [], disabledState: res.disabledState || 'ok' })
              else setDetail({ row, loading: false, error: (res && res.error) || mt('mcp.tools.loadFailed'), tools: [], disabledState: 'ok' })
            }).catch((e) => {
              if (seq !== detailSeqRef.current) return
              setDetail({ row, loading: false, error: errMsg(e), tools: [], disabledState: 'ok' })
            })
          }
          /** 关闭详情弹窗：先作废在途响应（否则晚到的那份会把弹窗重新打开），再清 state。 */
          const closeDetail = () => {
            detailSeqRef.current += 1
            setDetail(null)
          }

          /** 详情页的停用表是不是读不出来：此时执行侧拒绝所有 mcp__*，任何"开着"都是谎话。 */
          const detailToolsUnknown = !!detail && detail.disabledState === 'unknown'
          /** 详情页某条工具在**本层**的值（`{ value, scoped }`）。会话层 = `mcpTools` 域
           *  （键 `<server>/<tool>`，与注入段、模型工具同一套）；全局层 = `mcpm-tools` 的读数。 */
          const toolFlag = (row, tool) => {
            const globalOn = detailToolsUnknown ? false : tool.enabled !== false
            return scopeIsSession()
              ? scopeFlag('mcpTools', String(row.serverName || row.id) + '/' + tool.name, globalOn)
              : { value: globalOn, scoped: false }
          }
          const toggleTool = (row, tool) => {
            setMsg(null)
            setBusy('tool:' + tool.name)
            // 会话作用域（0.21.2，用户裁定「逐工具开关也按会话独立」）：会话层写 `mcpTools`。
            // 开关只在服务器于本层已可见时可用（见 `detailServerHidden`）；服务器由上面
            // 那颗开关按租约拉起，警告随回执带回来，照实转述。
            if (scopeIsSession()) {
              const serverName = String(row.serverName || row.id)
              const nextEnabled = !toolFlag(row, tool).value
              scopeWriteFlag('mcpTools', serverName + '/' + tool.name, nextEnabled, function () { return { ok: true } })
                .then((res) => {
                  if (res && res.ok === false) { setMsg({ kind: 'err', text: (res && res.error) || mt('mcp.msg.failed') }); return }
                  // 乐观翻一下那一行（`scopeFlag` 的回退值就是它）：refreshScope 回来之前
                  // 屏幕上的开关就该是刚点出来的样子。
                  setDetail((prev) => (prev === null ? prev : Object.assign({}, prev, { tools: (prev.tools || []).map((item) => (item.name === tool.name ? Object.assign({}, item, { enabled: nextEnabled }) : item)) })))
                  if (res && res.warnings && res.warnings.length) setMsg({ kind: 'warn', text: res.warnings.join('；') })
                  else setMsg({ kind: 'ok', text: nextEnabled ? mt('done.enabled', { name: tool.name }) : mt('done.disabled', { name: tool.name }) })
                })
                .catch((e) => setMsg({ kind: 'err', text: errMsg(e) }))
                .then(() => setBusy(null))
              return
            }
            const nextEnabled = tool.enabled === false
            apiCall('mcpm-tool-enabled', { serverName: row.serverName, tool: tool.name, enabled: nextEnabled }).then((res) => {
              if (res && res.ok) {
                setDetail(Object.assign({}, detail, { tools: (detail.tools || []).map((item) => (item.name === tool.name ? Object.assign({}, item, { enabled: nextEnabled }) : item)) }))
                // 回执动词表（REDESIGN §12.4）：两个方向各取字面量键，不合成三元。
                setMsg({ kind: 'ok', text: nextEnabled ? mt('done.enabled', { name: tool.name }) : mt('done.disabled', { name: tool.name }) })
              } else setMsg({ kind: 'err', text: (res && res.error) || mt('mcp.msg.failed') })
            }).catch((e) => setMsg({ kind: 'err', text: errMsg(e) })).then(() => setBusy(null))
          }

          /**
           * 详情页里"现在去问一次工具清单"（`mcpm-tools-refresh`）：对还没有缓存的服务器，
           * 服务端是真的**临时启动一次**去抓工具名，拿到后恢复原启用状态 —— 所以它慢、也可能失败。
           * 详情那节的「工具：N」平时只读缓存，这是唯一的主动刷新入口；在途响应按打开详情时的
           * 序号作废（换了一台服务器就不该把旧结果写进去）。
           */
          const refreshTools = () => {
            const row = detail && detail.row
            if (!row) return
            const seq = detailSeqRef.current
            setMsg(null)
            setBusy('tools:refresh')
            apiCall('mcpm-tools-refresh', { serverName: row.serverName }).then((res) => {
              if (seq !== detailSeqRef.current) return
              if (res && res.ok === false) {
                setMsg({ kind: 'err', text: (res && res.error) || mt('mcp.msg.failed') })
                return
              }
              const tools = (res && res.tools) || []
              setDetail((prev) => (prev === null ? prev : Object.assign({}, prev, { loading: false, error: null, tools: tools })))
              if (res && res.warning) setMsg({ kind: 'warn', text: mt('mcp.msg.warn', { warning: res.warning }) })
              else setMsg({ kind: 'ok', text: mt('mcp.msg.toolsRefreshed', { count: tools.length }) })
            }).catch((e) => { if (seq === detailSeqRef.current) setMsg({ kind: 'err', text: errMsg(e) }) }).then(() => setBusy(null))
          }

          const rows = state.rows || []
          /**
           * 同一台服务器可能在两层各有一行（project + global）。`mcpm-list` 的 `disabled` 是
           * **逐行**的，而会话覆盖的键是 serverName —— 会话层问的是"这台服务器看不看得到"，
           * 所以先按名字合并成"任一行开着 = 这台开着"，与 `configuredServerStates()` 同口径。
           */
          const serverOnMap = React.useMemo(() => {
            const map = new Map()
            for (const row of rows) {
              const name = String(row.serverName || row.id)
              map.set(name, map.get(name) === true || row.disabled !== true)
            }
            return map
          }, [rows])
          /**
           * 这台服务器在**全局**开没开（合并同名行）—— 读**意图**（0.21.2），运行态兜底。
           *
           * 必须读意图而不是补丁：全局 off、但还有会话在用（租约）时补丁仍是开着，读补丁会把
           * "临时运行"显示成"全局开着"。`scopeGlobalOn` 就是这条口径。
           */
          const serverGlobalOn = (row) => {
            const name = String(row.serverName || row.id)
            return scopeGlobalOn('mcp', name, serverOnMap.get(name) === true)
          }
          /** 这一行在**本层**开不开：会话层 = 本地投影（含租约认领），全局层 = 全局意图。 */
          const rowOnInLayer = (row) => scopeIsSession()
            ? scopeFlag('mcp', String(row.serverName || row.id), serverGlobalOn(row)).value
            : serverGlobalOn(row)
          // 工具数的三个口径（与 src/mcp/state-section.ts 同源，理由见那里的文件头）：
          //   liveToolCount        当前真实注册了几个工具（**不含**「已知工具」缓存）
          //   liveEnabledToolCount 其中未被停用表扣减的（真正能调到的）
          //   knownToolCount       缓存里的数量 —— >0 表示这台 server **曾经真的连上过**
          // 拆分的原因：缓存里的工具名在服务器已经连不上时依然存在，把它算进"当前工具数"
          // 会让一台挂掉的 server 显示成「已运行」并被注入上下文（2026-09-17 实测）。
          // 旧数据没有前两个字段时逐级退回，行为与拆分之前一致。
          const liveEnabledOf = (row) => {
            if (typeof row.liveEnabledToolCount === 'number') return row.liveEnabledToolCount
            return typeof row.enabledToolCount === 'number' ? row.enabledToolCount : (typeof row.toolCount === 'number' ? row.toolCount : 0)
          }
          const liveOf = (row) => typeof row.liveToolCount === 'number' ? row.liveToolCount : liveEnabledOf(row)
          const knownOf = (row) => typeof row.knownToolCount === 'number' ? row.knownToolCount : 0
          const normalizedQuery = debouncedQuery.trim().toLowerCase()
          // 「已加载」= 当前真正在运行的条目（loader 已启用且 active）。
          const isRunning = (row) => !!(row.live && row.live.enabled && row.live.phase === 'active')
          const matchesRow = (row) => {
            if (levelFilter === 'loader') { if (!isRunning(row)) return false }
            else if (levelFilter && row.level !== levelFilter) return false
            if (!normalizedQuery) return true
            return [row.serverName, row.id, row.url, row.command, row.transport].some((value) => String(value == null ? '' : value).toLowerCase().indexOf(normalizedQuery) >= 0)
          }
          // 过滤只在 rows / 搜索词 / 层级筛选变化时重算（轮询换 rows 时会重算一次，那是必要的）。
          const visibleRows = React.useMemo(() => rows.filter(matchesRow), [rows, normalizedQuery, levelFilter])
          // 工具数两个口径：total = 当前真实注册数；enabled = 其中可用的（停用表扣减后，
          // 与详情页每行的开关一致）。两者不同时显示「可用/总数」，不让全部数量冒充可用数。
          // 只数真实注册的 —— 缓存里那些"上次见过"的名字不能计入页面总数，否则一台挂掉的
          // server 会让这里的数字虚高，与它自己那行的「无可用工具」自相矛盾。
          const toolTotals = React.useMemo(() => rows.reduce((acc, row) => {
            const total = liveOf(row)
            acc.total += total
            // 会话层藏掉的服务器，它的工具在这个对话里一条也调不到 —— 分子按本层算。
            // 分母仍是全机注册数，这样这组数字回答的是"这台机器上注册的里面，本对话能用几个"。
            if (rowOnInLayer(row)) acc.enabled += liveEnabledOf(row)
            return acc
          }, { total: 0, enabled: 0 }), [rows, scopeState])
          const summary = React.useMemo(() => ({
            total: rows.length,
            enabled: rows.filter(rowOnInLayer).length,
            tools: toolTotals.enabled,
            toolsTotal: toolTotals.total,
          }), [rows, toolTotals, scopeState])
          // 「全部启用 / 全部停用」按**服务器名**去重（会话覆盖与全局意图都按 serverName 键）：
          // 同名两层行只算一台，loader 行在全局层不可操作（补丁里没有它）。
          const bulkServers = React.useMemo(() => {
            const byName = new Map()
            for (const row of rows) {
              const name = String(row.serverName || row.id)
              if (byName.has(name)) continue
              if (!scopeIsSession() && row.level === 'loader') continue
              byName.set(name, row)
            }
            return [...byName.values()]
          }, [rows, scopeState.sessionId])
          const bulkAllOn = bulkServers.length > 0 && bulkServers.every(rowOnInLayer)
          const bulkEmpty = bulkServers.length === 0
          const profilePath = state.paths && state.paths.profile ? 'profile: ' + state.paths.profile : null
          const groups = React.useMemo(() => (levelFilter === 'loader'
            ? [{ key: 'live', title: mt('mcp.level.loader'), path: profilePath, match: isRunning }]
            // 分组顺序（用户要求 2026-09-17）：全局在前、应用级在后 —— 全局那一层跨应用
            // 生效，是更"外面"的一层；此前应用级在前，与"局部覆盖全局"的读法相反。
            // 组内顺序直接用行的到达顺序：服务端 `mcpmList` 已按 全局 → 应用级 → loader、
            // 同级内按服务器名排好（同一个顺序也是场景档案勾选器与模型侧列表的顺序）。
            : [
                { key: 'global', title: mt('mcp.level.global'), path: state.paths ? state.paths.global : null, match: (row) => row.level === 'global' },
                { key: 'project', title: mt('mcp.level.project'), path: state.paths ? state.paths.project : null, match: (row) => row.level === 'project' },
                { key: 'loader', title: mt('mcp.level.loader'), path: profilePath, match: (row) => row.level === 'loader' && isRunning(row) },
              ]), [levelFilter, profilePath])
          // 分组 + 「启用的排前面」一次算完：以前这步在 renderGroup 里，每个组每次渲染各跑一遍
          // filter 与分区（5 秒轮询换 rows 时整页重渲染也要重跑）。行的 key 未动。
          // 定序表 `mcpRank`：开关当场**不重排**，只有重新进这一页（组件重挂载）才重新置顶
          // —— 这一页没有「刷新」按钮（它自己 5 秒轮询），所以也不往 refresh 上挂 resetRank。
          const mcpRank = useRank()
          const grouped = React.useMemo(
            () => groups.map((group) => ({ group: group, rows: rankedFirst(mcpRank, (row) => row.id, visibleRows.filter(group.match), rowOnInLayer) })),
            [groups, visibleRows, scopeState],
          )

          // 状态口径：tone 只决定胶囊配色（ok=能用、bad=坏了、warn=当前没工具、muted=没在跑）。
          const liveStatus = (row) => {
            // 「刚翻开开关」这一条排在最前（但仍在 failed 之后）：新写进补丁的条目在宿主读到
            // 之前 `row.live` 干脆是空的，若让它先落到「未加载 / 已停止」，界面就是"点了开关
            // 先灰几秒才绿" —— 用户 2026-10-15 报的"看不出是不是启动中"正是这几秒。
            if (row.live && row.live.phase === 'failed') return { text: mt('mcp.live.failed'), tone: 'bad' }
            if (isStarting(row) && !(row.live && row.live.phase === 'active')) return { text: mt('mcp.live.loading'), tone: 'busy' }
            if (!row.live) return { text: mt('mcp.live.notLoaded'), tone: 'muted' }
            if (!row.live.enabled) return { text: mt('mcp.live.stopped'), tone: 'muted' }
            if (row.live.phase && row.live.phase !== 'active') return { text: mt('mcp.live.loading'), tone: 'busy' }
            // 判"有没有可用工具"只看**真实注册**的那个数（缓存不算）。
            if (liveEnabledOf(row) === 0) return { text: mt('mcp.live.noTools'), tone: 'warn' }
            return { text: mt('mcp.live.running'), tone: 'ok' }
          }
          const liveHint = (row) => {
            if (!row.live) return null
            if (row.live.phase === 'failed') return mt('mcp.live.failedHint')
            if (row.live.phase === 'active' && liveEnabledOf(row) === 0) {
              if (liveOf(row) === 0) {
                // 一个工具都没注册。曾经连上过 → 这是"断了"，给可行动的说明；
                // 从未连上过 → 说清"从来没成功过"，别让用户以为是刚坏的。
                return knownOf(row) > 0
                  ? mt('mcp.live.offlineHint', { count: knownOf(row) })
                  : mt('mcp.live.neverHint')
              }
              // 注册了但全被停用：这是用户自己的选择，不是故障。
              return mt('mcp.live.allOffHint')
            }
            return null
          }
          // 工具数元信息：有被停用的工具时给「可用/总数」（场景档案收窄与手动逐工具开关
          // 写的是同一张停用表），否则就是总数 —— 与详情页每个工具的开关状态一致。
          //
          // 只按**真实注册**的数来显示：一个都没注册时不给数字（那台 server 现在没有工具，
          // 摆一个"13 个工具"就是拿缓存冒充现状；它上次连上时有多少个，由下面那行提示说明）。
          // 列表行改两行制（REDESIGN §3.4）后它从行中标签降为行 2 的元信息文字（tabular-nums）。
          const toolCountText = (row) => {
            const total = liveOf(row)
            if (total <= 0) return null
            const enabled = liveEnabledOf(row)
            return enabled < total
              ? mt('mcp.tools.countPartial', { enabled: enabled, total: total })
              : mt('mcp.tools.count', { count: total })
          }

          const renderRow = (row) => {
            const status = liveStatus(row)
            const hint = liveHint(row)
            // `loader` 行本来就没有可编辑面（配置来自 profile，不是补丁），开关 / 编辑 / 删除
            // 一律不出现；场景锁定则是"能改但被冻住" —— 控件**照常显示、置灰**，不再凭空消失
            //（用户 2026-10-12：「锁定情况下的 mcp 应该显示药丸开关、编辑、删除，只是变灰且
            // 不能删除」，与子智能体页锁定态同一副长相）。消失的控件让人以为"这行本来就不能
            // 编辑"，灰掉的控件才说得清"现在不能改"。
            const editable = row.level !== 'loader'
            const frozen = state.locked === true
            const actDisabled = frozen || busy !== null
            // 行 2 元信息：层级（loader 视图）/ 工具数 / 备注 —— 原行中标签列并入（REDESIGN §3.4）。
            // 启动命令 / URL **不上行**（用户 2026-10-16：`python -m fastgraph` 那串不需要显示）：
            // 它是详情弹窗里的字段，摆在列表行只会把行 2 变成一屏等宽噪声。
            const meta = []
            if (levelFilter === 'loader' && row.level && row.level !== 'loader') meta.push(React.createElement('span', { key: 'level' }, mt('mcp.level.' + row.level)))
            const toolCount = toolCountText(row)
            if (toolCount) meta.push(React.createElement('span', { key: 'tools', className: 'dsm-listrow-meta-info' }, toolCount))
            // 备注可能很长：给可收缩的 desc 类（min-width:0 + 省略号），超宽时截断而不是把行撑爆。
            if (row.notes) meta.push(React.createElement('span', { key: 'note', className: 'dsm-listrow-meta-desc', title: row.notes }, mt('mcp.note.prefix') + row.notes))
            // 全局层的意图状态只挂**临时运行 · N 个对话** —— 它是"全局 off 却仍在跑"的
            // 唯一解释，不标出来，用户会以为全局开关坏了。
            // 全部关闭不挂标签：开关本身就是关的，标签会长期占着这一行；状态由开关的
            // 悬浮说明承担。
            // 同名两层行只标在**第一行**上（两行说同一件事，标两遍只是噪声）。
            if (!scopeIsSession()) {
              const rowName = String(row.serverName || row.id)
              const firstOfName = rows.find((item) => String(item.serverName || item.id) === rowName) === row
              if (firstOfName) {
                // 六域共用的租约徽章出口：同一 HTML / class / tooltip。
                meta.push(leaseTag({ t: mt, tagKey: 'intent', domain: 'mcp', key: rowName, runtime: true }))
              }
            }
            // 行尾与技能页一致：一颗「详情」+ 一颗 ⋯（编辑 / 删除 / 全部关闭）。
            const actions = [
              React.createElement('button', { key: 'detail', type: 'button', className: 'dsm-btn dsm-btn-quiet', onClick: () => openDetail(row) }, mt('mcp.btn.detail')),
            ]
            if (editable) actions.push(React.createElement(RowMenu, {
              key: 'menu',
              label: mt('row.menu', { name: row.serverName }),
              items: [
                { key: 'edit', label: mt('mcp.btn.edit'), disabled: actDisabled, onClick: () => openEdit(row) },
                { key: 'remove', label: mt('mcp.btn.remove'), danger: true, disabled: actDisabled, onClick: () => setConfirmRow(row) },
                // 全局层的「全部关闭」：只在真有其他对话 / 工作区在临时用它时出现（没有租约时
                // 普通开关就能停）；会话层没有这一项，停整台机器是全局动作。放在最后。
                ...(scopeIsSession() || scopeLeaseCount('mcp', String(row.serverName || row.id)) <= 0 ? [] : [{ key: 'intent-stop', label: mt('mcp.intent.stop'), danger: true, disabled: actDisabled, onClick: () => setStopConfirm(row) }]),
              ],
            }))
            return React.createElement(ListRow, {
              key: row.id,
              // 行首状态点只剩连接态一个（体检态那枚随体检一起删）：它的 title 就是
              // 「已连接 / 未运行 / 未启用」，正是原来那枚体检点想说的"这台现在什么状态"。
              // 会话作用域（0.21.2）：来源标记打在点上（用户 2026-10-19 裁定，开关不染色）。
              // 0.21.2 起不再用"全局开着"当门禁：全局关着的服务器也能被本会话拨开，
              // 那一格的来源标记照实画（点 = 这一格与本对话以外的状态不一样）。
              dots: [(function () {
                const name = String(row.serverName || row.id)
                const running = serverGlobalOn(row)
                const flag = scopeFlag('mcp', name, running)
                // 点 = **这一层**开不开（与右边那颗开关同值）。全局关着、被某个会话的租约
                // 拉起时点仍是灰的 —— 谁在用它由行 2 的「临时运行 · N 个对话」说明
                // （用户 2026-10-21）。开着的行继续用连接态（失败 / 加载中 / 工具全停）。
                const layerOn = scopeIsSession() ? flag.value : scopeGlobalOn('mcp', name, running)
                return React.createElement(StatusDot, {
                  key: 'live',
                  tone: layerOn ? (status.tone === 'muted' ? 'idle' : status.tone) : 'idle',
                  // 来源色只在「开着」时染；连接失败的红不能被来源绿盖掉。
                  scoped: layerOn && flag.scoped && (status.tone === 'ok' || status.tone === 'muted'),
                  title: layerOn ? status.text : mt('mcp.live.stopped'),
                })
              })()],
              name: row.serverName,
              tag: row.duplicate ? React.createElement('span', { className: 'dsm-tag dsm-tag-off' }, mt('mcp.duplicate')) : null,
              meta: meta.length ? meta : null,
              extra: [
                hint ? React.createElement('div', { key: 'hint', className: 'dsm-row-hint' }, '⚠ ' + hint) : null,
              ],
              // 会话作用域（0.21.2）：会话层下这一格表示"本会话看不看得到它"；来源看行首那颗点。
              // 会话层不要求可编辑（补丁里那行怎么配的与本会话无关）。
              side: (function () {
                if (scopeIsSession()) {
                  // 会话层的开关是**服务器级**（同名两层行合并后只有一个状态）。
                  var globalOn = serverGlobalOn(row)
                  var flag = scopeFlag('mcp', String(row.serverName || row.id), globalOn)
                  // 旧的全局 blocked 记录压过会话层：那颗开关拨了也会被服务端拒掉，直接置灰并说明。
                  var blockedHere = scopeIntentOf('mcp', String(row.serverName || row.id)) === 'blocked'
                  // 全局关着的服务器也能在本会话拨开（0.21.2）：成为本会话的租约（仅本对话可见）。
                  return React.createElement(Switch, {
                    on: flag.value,
                    scoped: flag.scoped,
                    disabled: busy !== null || scopeWriteLocked(false) || blockedHere,
                    title: blockedHere ? mt('scope.intent.blockedHint')
                      : globalOn ? undefined : mt('mcp.session.startGlobal'),
                    label: mt('mcp.toggleServer') + ' ' + row.serverName,
                    onClick: () => toggleRow(row),
                  })
                }
                // 全局层 = **意图**（0.21.2）：开关值是 `on / off`，运行态（补丁）由对账器维持。
                // 同名两行显示同一个意图值（意图按 serverName 键），不会一行开一行关。
                const nameHere = String(row.serverName || row.id)
                const intentHere = scopeIntentOf('mcp', nameHere)
                const leasesHere = scopeLeaseUnitCount('mcp', nameHere)
                return editable ? React.createElement(Switch, {
                  on: serverGlobalOn(row),
                  scoped: false,
                  disabled: actDisabled,
                  title: intentHere === 'blocked' ? mt('mcp.intent.blockedHint')
                    : leasesHere > 0 ? mt(scopeIsWorkspace() ? 'mcp.intent.leaseHintWs' : 'mcp.intent.leaseHint', { count: leasesHere })
                      : undefined,
                  label: mt('mcp.toggleServer') + ' ' + row.serverName,
                  onClick: () => toggleRow(row),
                }) : null
              })(),
              actions,
            })
          }

          const renderGroup = (group, groupRows) => {
            if (groupRows.length === 0) return null
            const open = collapsed[group.key] !== true || !!normalizedQuery
            // 翻的是**收起标记本身**（与记忆 / 会话页的 `toggleCollapse` 同一写法）。这里原先写的是
            // `!open` —— 展开态下 `!open` 是 false，而 `false` 在这张表里的意思正是"没收起"，
            // 于是每次点击都把同一个值写回去：**这张卡片从写下那天起就收不起来**（0.11.0 起，用户实测）。
            const flip = () => setCollapsed((prev) => Object.assign({}, prev, { [group.key]: prev[group.key] !== true }))
            return React.createElement('section', { key: group.key, className: 'dsm-source' },
              React.createElement('div', { className: 'dsm-source-head' },
                React.createElement('button', { type: 'button', className: 'dsm-source-head-main', 'aria-expanded': open, onClick: flip },
                  React.createElement('span', { className: 'dsm-source-title', title: group.title }, group.title),
                  // 分组头只留数字（用户 2026-10-17）：量词（"个服务"）在每一组的标题里已经说过
                  // 一遍，再挂在数字后面只是重复；同一个数字在三页里一个样，扫起来才对得齐。
                  React.createElement('span', { className: 'dsm-count' }, String(groupRows.length)),
                  group.path ? React.createElement('span', { className: 'dsm-path', title: group.path }, group.path) : null)),
              open ? React.createElement('div', { className: 'dsm-source-body' },
                // 表头已随两行制拆除（REDESIGN §3.4 没有表头行；列对齐改由行内两行承担），
                // 行直接铺在卡片体里、行间分隔线（切片四）。
                groupRows.map(renderRow)) : null)
          }

          const configRow = (label, value) => React.createElement('div', { className: 'dsm-fm-row', key: label },
            React.createElement('div', { className: 'dsm-fm-key' }, label),
            React.createElement('div', { className: 'dsm-fm-val' }, value))

          // 会话层里服务器本身看不到时，逐工具开关置灰（先开服务器再拨工具）：
          // 这里不提供"拨一个工具就把整台服务器拉起来"的捷径，避免用户只想要一条工具、
          // 结果整台服务器临时跑起来。服务器开关本身仍可在本层打开（按租约临时运行）。
          const detailServerHidden = !!detail && scopeIsSession() &&
            !scopeFlag('mcp', String(detail.row.serverName || detail.row.id), serverGlobalOn(detail.row)).value
          const toolFilter = toolQuery.trim().toLowerCase()
          const visibleTools = detail
            ? (detail.tools || []).filter((tool) => !toolFilter || (tool.name + ' ' + (tool.description || '')).toLowerCase().includes(toolFilter))
            : []
          const toolListNode = detail && (detail.loading
            ? React.createElement('div', { className: 'dsm-help' }, mt('mcp.tools.loading'))
            : detail.error
              ? React.createElement('div', { className: 'dsm-feedback dsm-error', role: 'alert' }, mt('mcp.tools.loadFailed') + detail.error)
              : (detail.tools || []).length === 0
                ? React.createElement('div', { className: 'dsm-help' }, mt('mcp.tools.none'))
                : React.createElement(React.Fragment, null,
                    // 停用表读不出来：所有开关都会是灰的，先解释为什么，别让用户以为是自己关的。
                    detailToolsUnknown ? React.createElement('div', { className: 'dsm-feedback dsm-warning', role: 'status' }, mt('mcp.tools.stateUnknown')) : null,
                    React.createElement('input', {
                      className: 'dsm-control dsm-search dsm-tool-search',
                      value: toolQuery,
                      'aria-label': mt('mcp.tools.search'),
                      placeholder: mt('mcp.tools.search.placeholder'),
                      onChange: (ev) => setToolQuery(ev.target.value),
                    }),
                    visibleTools.length === 0 ? React.createElement('div', { className: 'dsm-help' }, mt('mcp.tools.noMatch')) : null,
                    React.createElement('div', { className: 'dsm-tools' }, visibleTools.map((tool) => React.createElement('div', { className: 'dsm-tool' + ((detailServerHidden ? false : toolFlag(detail.row, tool).value) === false ? ' dsm-tool-off' : ''), key: tool.name },
                      React.createElement('div', { className: 'dsm-tool-name-row' },
                        React.createElement('div', { className: 'dsm-tool-name' }, tool.name),
                        // 描述来自「已知工具」缓存（服务器未运行）→ 标明是旧数据，不假装实时。
                        tool.stale ? React.createElement('span', { className: 'dsm-tag' }, mt('mcp.tools.stale')) : null,
                        // 逐工具的「N 个对话单独设置」：这一格此前**两侧都没有徽章来源**
                        // （`countViewClaims` 只列了 memory / subagents / quickPrompts，
                        // `INTENT_DOMAINS` 又不含 mcpTools）—— 会话里拨开一个全局关着的工具，
                        // 全局页这一格什么标记都没有。键与覆盖表 / 档案同一套 `<server>/<tool>`。
                        leaseTag({ t: mt, tagKey: 'lease', domain: 'mcpTools', key: String(detail.row.serverName || detail.row.id) + '/' + tool.name, runtime: false }),
                        // 会话作用域（0.21.2）：逐工具开关在本层拨（会话层写 `mcpTools`，
                        // 键 `<server>/<tool>`）。全局关着的那条也能在本会话拨开 ——
                        // 服务端把它的服务器按租约临时运行，警告随回执带回来。
                        React.createElement(Switch, {
                          on: detailServerHidden ? false : toolFlag(detail.row, tool).value,
                          scoped: detailServerHidden ? false : toolFlag(detail.row, tool).scoped,
                          disabled: busy !== null || scopeWriteLocked(state.locked === true) || detailServerHidden || detailToolsUnknown,
                          title: detailToolsUnknown ? mt('mcp.tools.stateUnknown')
                            : detailServerHidden ? mt('mcp.tools.serverOff')
                              : !scopeIsSession() || tool.enabled !== false ? undefined : mt('mcp.session.startGlobal'),
                          label: mt('mcp.toggleTool') + ' ' + tool.name,
                          onClick: () => toggleTool(detail.row, tool),
                        })),
                      tool.description ? React.createElement(ToolDesc, { text: tool.description, expandLabel: mt('mcp.tools.expand'), collapseLabel: mt('mcp.tools.collapse') }) : null,
                      (tool.parameters && tool.parameters.length > 0) ? React.createElement('div', { className: 'dsm-tool-params' }, tool.parameters.map((param) => React.createElement('div', { className: 'dsm-tool-param', key: param.key },
                          React.createElement('span', { className: 'dsm-tool-param-key' }, param.key + (param.required ? ' *' : '')),
                          React.createElement('span', { className: 'dsm-tool-param-type' }, param.type || 'any'),
                          React.createElement('span', { className: 'dsm-tool-param-desc' }, param.description || '')))) : null)))))

          const anyGroupVisible = grouped.some((entry) => entry.rows.length > 0)
          // 列表四态（REDESIGN §12.2，切片四）：加载 / 失败（EmptyState + 重试）/ 无结果
          // （EmptyState + 清除筛选）/ 空 / 有数据。失败时页面顶部那条错误横幅照旧 ——
          // 它同时承担「有缓存数据时的错误」与令牌没过两种渠道，列表区这里不再裸奔空话。
          const groupsNode = (state.loading && rows.length === 0)
            ? React.createElement(ListStates, { key: 'states', t: mt, state: 'loading' })
            : state.error
              ? React.createElement(ListStates, { key: 'states', t: mt, state: 'error', text: state.error, onRetry: () => refresh() })
              : anyGroupVisible
                ? React.createElement('div', { className: 'dsm-sources' }, grouped.map((entry) => renderGroup(entry.group, entry.rows)))
                : (normalizedQuery || levelFilter)
                  ? React.createElement(ListStates, { key: 'states', t: mt, state: 'search', text: mt('mcp.empty.search'), onClearFilter: () => { setQuery(''); setLevelFilter('') } })
                  : React.createElement(ListStates, { key: 'states', t: mt, state: 'empty', text: mt('mcp.empty') })

          // 密钥框里出现打码值时给一句说明：宿主侧会拿旧真值顶替、不会把打码值写进补丁
          // （见 src/mcp/secret-guard.ts），但用户得先知道自己眼前看到的**不是原文** ——
          // 否则他会以为真密钥长这样，或者以为保存会把它改掉。
          // `!!formModal` 不能省：弹窗关着时它就是 null，这里先读 `.env` 会在每次渲染抛错。
          const maskedInForm = !!formModal && /•{3,}/.test(String(formModal.env || '') + String(formModal.headers || ''))
          const formModalNode = formModal && React.createElement(Modal, {
            key: 'mcp-form',
            className: 'dsm-modal-mcp-form',
            title: formModal.mode === 'edit' ? mt('mcp.form.editTitle') + formModal.id : mt('mcp.form.addTitle'),
            closeLabel: mt('btn.close'),
            onClose: dismissForm,
          },
              React.createElement('div', { className: 'dsm-form' },
                maskedInForm ? React.createElement(Notice, { kind: 'warn', text: mt('mcp.form.maskedHint') }) : null,
                formError ? React.createElement(Notice, { kind: 'error', text: formError }) : null,
              React.createElement('label', { className: 'dsm-field' },
                React.createElement('span', { className: 'dsm-label' }, mt('mcp.field.serverName')),
                React.createElement('input', { className: 'dsm-control', value: formModal.serverName, placeholder: 'github', onChange: setFormField('serverName') })),
              // 传输方式用分段控件而不是下拉（用户 2026-10-15）：只有 stdio /
              // streamable-http 两个互斥值，下拉要多点一下才能看见全部选项，
              // 且选中态只占一行里的一小条。与「重名处理」「提示词类型」同款。
              React.createElement('div', { className: 'dsm-field' },
                React.createElement('span', { className: 'dsm-label' }, mt('mcp.field.transport')),
                React.createElement('div', { className: 'dsm-form-seg', role: 'group', 'aria-label': mt('mcp.field.transport') },
                  MCP_TRANSPORT_OPTIONS.map(function (o) {
                    return React.createElement('button', {
                      key: o.value, type: 'button',
                      'aria-pressed': formModal.transport === o.value ? 'true' : 'false',
                      onClick: function () { setFormValue('transport', o.value) },
                    }, o.label);
                  }))),
              React.createElement('label', { className: 'dsm-field' },
                React.createElement('span', { className: 'dsm-label' }, mt('mcp.field.level')),
                React.createElement(SourceSelect, {
                  value: formModal.level,
                  options: [
                    { value: 'global', label: mt('mcp.level.global'), title: mt('mcp.field.level.global', { path: state.paths ? state.paths.global : '~/.dsh/cordis.patch.yml' }) },
                    { value: 'project', label: mt('mcp.level.project'), title: mt('mcp.field.level.project', { path: state.paths ? state.paths.project : 'profiles/*/cordis.patch.yml' }) },
                  ],
                  onChange: (value) => setFormValue('level', value),
                })),
              formModal.transport === 'streamable-http'
                ? React.createElement('label', { className: 'dsm-field' },
                    React.createElement('span', { className: 'dsm-label' }, mt('mcp.field.url')),
                    React.createElement('input', { className: 'dsm-control', value: formModal.url, placeholder: 'https://host/mcp', onChange: setFormField('url') }))
                : React.createElement(React.Fragment, null,
                    React.createElement('label', { className: 'dsm-field' },
                      React.createElement('span', { className: 'dsm-label' }, mt('mcp.field.command')),
                      React.createElement('input', { className: 'dsm-control', value: formModal.command, placeholder: 'npx -y @modelcontextprotocol/server-github', onChange: setFormField('command') })),
                    React.createElement('label', { className: 'dsm-field dsm-field-fill' },
                      React.createElement('span', { className: 'dsm-label' }, mt('mcp.field.args')),
                      React.createElement('textarea', { className: 'dsm-control dsm-textarea-sm', value: formModal.args, placeholder: '-y\n@modelcontextprotocol/server-github', onChange: setFormField('args') })),
                    // 环境变量的「路径按系统写法填」那句提示删除（用户 2026-10-15）：它讲的是
                    // 少数人才会碰的细节，却把这一格顶高一行、也让 stdio 与 http 两档更不齐。
                    React.createElement('label', { className: 'dsm-field dsm-field-fill' },
                      React.createElement('span', { className: 'dsm-label' }, mt('mcp.field.env')),
                      React.createElement('textarea', { className: 'dsm-control dsm-textarea-sm', value: formModal.env, placeholder: 'GITHUB_TOKEN=xxx', onChange: setFormField('env') }))),
              formModal.transport === 'streamable-http'
                ? React.createElement('label', { className: 'dsm-field dsm-field-fill' },
                    React.createElement('span', { className: 'dsm-label' }, mt('mcp.field.headers')),
                    React.createElement('textarea', { className: 'dsm-control dsm-textarea-sm', value: formModal.headers, placeholder: 'Authorization=Bearer xxx', onChange: setFormField('headers') }))
                : null,
              // 备注放在表单**最下面**：它是可选项，说的又是"这台怎么用"，不该插在必填的连接参数中间。
              // 默认不填 = 侧车里不产生条目。新增与编辑**都出现**（用户 2026-10-18：「备注编辑功能
              // 应该在编辑页，详细页只能看」）：详情页只读，写备注这一件事只在这里做。
              // 上限就是注入段的截断长度 `MCP_NOTE_MAX` —— 写多少模型就能读到多少。
              React.createElement('label', { className: 'dsm-field' },
                React.createElement('div', { className: 'dsm-budget-meta' },
                  React.createElement('span', { className: 'dsm-label' }, mt('mcp.field.note')),
                  React.createElement('span', { className: 'dsm-char-count' }, String(formModal.note || '').length + ' / ' + MCP_NOTE_MAX)),
                React.createElement('input', { className: 'dsm-control', value: formModal.note || '', maxLength: MCP_NOTE_MAX, placeholder: mt('mcp.field.note.placeholder'), onChange: setFormField('note') }))),
            // 冲突（补丁在别处被改过）：两条出路，别让用户只能关掉重来。
            formModal.stale ? React.createElement('div', { className: 'dsm-feedback-row' },
              React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: busy === 'form', onClick: reloadForm }, t('stale.write.reload')),
              React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: busy === 'form', onClick: function () { submitForm(true) } }, t('stale.write.overwrite'))) : null,
            React.createElement('div', { className: 'dsm-modal-actions' },
              React.createElement('button', { type: 'button', className: 'dsm-btn', disabled: busy === 'form' || !formModal.serverName.trim(), onClick: function () { submitForm(false) } }, formModal.mode === 'edit' ? mt('mcp.btn.save') : mt('mcp.btn.add'))))

          const detailStatus = detail ? liveStatus(detail.row) : null
          const detailHint = detail ? liveHint(detail.row) : null
          // 令牌没过的提示面板。**页面上一份、详情弹窗里也要有一份** —— 用户是在弹窗里点的
          // 「显示密钥」，而提示此前只长在弹窗背后：弹窗盖着它，等于没有提示（2026-09-18 用户指出）。
          //
          // 这里**不再放输入框**（用户裁定 2026-09-18）：提示右侧已经有「填写令牌」直达兼容页，
          // 那里能填写、也能设置/关闭令牌；同一件事摆两个入口，用户还得先判断该用哪个。
          // 宿主根本没配令牌时同样只给说明 + 跳转 —— 输入框按了必然失败。
          const detailNode = detail && React.createElement(Modal, {
            key: 'mcp-detail',
            wide: true,
            // 运行状态做成标题右侧的描边标签（用户裁定 2026-09-16）：状态是「一眼」信息，
            // 不该占一整块，也不该跟配置事实（是否登记在 Loader）用冒号拼成一句话。
            title: React.createElement('span', { className: 'dsm-modal-title-row' },
              mt('mcp.detail.title') + detail.row.serverName,
              React.createElement('span', { className: 'dsm-pill dsm-pill-' + detailStatus.tone }, detailStatus.text)),
            closeLabel: mt('btn.close'),
            onClose: closeDetail,
          },
            React.createElement('div', { className: 'dsm-detail-section' },
              React.createElement('div', { className: 'dsm-detail-title dsm-detail-title-row' },
                mt('mcp.detail.config'),
                // 两颗动作包成一组（用户 2026-10-15：「重启怎么在中间」）—— space-between
                // 摊三个子元素时中间那个会被顶到整行正中，标题左、动作组右才对。
                React.createElement('span', { className: 'dsm-detail-title-acts' },
                  React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', title: mt('mcp.btn.restart.title'), disabled: busy !== null || detail.row.level === 'loader', onClick: () => restartRow(detail.row) }, mt('mcp.btn.restart')),
                  React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: busy !== null, onClick: toggleReveal }, reveal ? mt('mcp.detail.hideSecret') : mt('mcp.detail.showSecret')))),
              React.createElement('div', { className: 'dsm-fm' },
                configRow(mt('mcp.detail.entryId'), detail.row.id),
                configRow(mt('mcp.field.level'), mt('mcp.level.' + detail.row.level)),
                configRow(mt('mcp.field.transport'), detail.row.transport || '—'),
                configRow(mt('mcp.detail.loader'), detail.row.live ? mt('mcp.detail.loader.yes') : mt('mcp.detail.loader.no')),
                detail.row.url ? configRow(mt('mcp.field.url'), detail.row.url) : null,
                detail.row.command ? configRow(mt('mcp.field.command'), detail.row.command + ((detail.row.args && detail.row.args.length) ? ' ' + detail.row.args.join(' ') : '')) : null,
                (detail.row.headers && Object.keys(detail.row.headers).length > 0) ? configRow(mt('mcp.field.headersShort'), Object.keys(detail.row.headers).map((k) => k + ': ' + detail.row.headers[k]).join('\n')) : null,
                (detail.row.env && Object.keys(detail.row.env).length > 0) ? configRow(mt('mcp.field.envShort'), Object.keys(detail.row.env).map((k) => k + ' = ' + detail.row.env[k]).join('\n')) : null)),
            // 运行状态一节只在**有可操作信息**时出现（启动失败 / 连上了但没工具）——
            // 状态本身已在标题标签里，再复述一遍就是噪音。
            detailHint ? React.createElement('div', { className: 'dsm-detail-section' },
              React.createElement('div', { className: 'dsm-detail-title' }, mt('mcp.detail.status')),
              React.createElement('div', { className: 'dsm-feedback' + (detailStatus.tone === 'bad' ? ' dsm-error' : ' dsm-warning') }, detailHint)) : null,
            React.createElement('div', { className: 'dsm-detail-section' },
              // 备注在详情页**只读**（用户 2026-10-18：「mcp 备注编辑功能应该在编辑页，详细页只能看」）：
              // 详情是"看这台现在配了什么"的地方，要改就走 ⋯ →「编辑」那张表 ——
              // 写动作只有一个入口，不会出现"改了这里忘了那里"。
              // 没备注时**也渲染同一个框**（用户 2026-10-18：「没备注也应该有边框，只是显示灰色字
              // 当前没有备注」）：有备注时是一块正文，没备注时只剩标题、这一节看着像没渲染出来。
              React.createElement('div', { className: 'dsm-detail-title' }, mt('mcp.detail.note')),
              React.createElement('p', { className: 'dsm-detail-note' + (detail.row.notes ? '' : ' dsm-detail-note-empty') },
                detail.row.notes || mt('mcp.detail.note.empty'))),
            React.createElement('div', { className: 'dsm-detail-section' },
              React.createElement('div', { className: 'dsm-detail-title dsm-detail-title-row' },
                mt('mcp.detail.tools', { count: detail.loading ? '…' : (detail.tools || []).length }),
                React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: busy !== null || detail.loading === true, onClick: refreshTools }, mt('mcp.detail.toolsRefresh'))),
              toolListNode))


          const compactNode = compactConfirm && React.createElement(Modal, {
            key: 'mcp-compact',
            title: mt('mcp.compact.title'),
            closeLabel: mt('btn.close'),
            onClose: () => setCompactConfirm(false),
          },
            React.createElement('p', { className: 'dsm-desc' }, mt('mcp.compact.desc')),
            // 底部不再放「关闭」：头部已有一个，同一个动作两个按钮是重复（用户 2026-09-18 指出）。
            React.createElement('div', { className: 'dsm-modal-actions' },
              React.createElement('button', { type: 'button', className: 'dsm-btn', disabled: busy !== null, onClick: doCompact }, mt('mcp.compact.confirm'))))

          const disabledResetNode = disabledResetConfirm && React.createElement(Modal, {
            key: 'mcp-disabled-reset',
            title: mt('mcp.disabledReset.title'),
            closeLabel: mt('btn.close'),
            onClose: () => setDisabledResetConfirm(false),
          },
            React.createElement('p', { className: 'dsm-desc' }, mt('mcp.disabledReset.desc')),
            React.createElement('div', { className: 'dsm-modal-actions' },
              React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-danger', disabled: busy !== null, onClick: doDisabledReset }, mt('mcp.disabledReset.confirm'))))

          const confirmNode = confirmRow && React.createElement(Modal, {
            key: 'mcp-remove',
            title: mt('mcp.remove.title'),
            closeLabel: mt('btn.close'),
            onClose: () => setConfirmRow(null),
          },
            React.createElement('p', { className: 'dsm-desc' }, mt('mcp.remove.desc', { name: confirmRow.serverName })),
            React.createElement('div', { className: 'dsm-modal-actions' },
              React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-danger', onClick: confirmRemove }, mt('mcp.btn.remove'))))

          // 「全部关闭」确认：它会**立即**停掉连接，还会把正在用它的会话 / 工作区的开关
          // 一并关掉 —— 与普通关闭不是一回事，必须问一次，并把影响说清。
          const stopNode = stopConfirm && React.createElement(Modal, {
            key: 'mcp-stop',
            title: mt('mcp.intent.stopTitle'),
            closeLabel: mt('btn.close'),
            onClose: () => setStopConfirm(null),
          },
            React.createElement('p', { className: 'dsm-desc' }, mt('mcp.intent.stopDesc', { name: stopConfirm.serverName })),
            React.createElement('div', { className: 'dsm-modal-actions' },
              React.createElement('button', {
                type: 'button',
                className: 'dsm-btn dsm-btn-danger',
                onClick: () => { const row = stopConfirm; setStopConfirm(null); stopServerNow(row) },
              }, mt('mcp.intent.stop'))))

          return React.createElement('section', { className: 'dsm-section' },
            // 页头一行化：新增 · 导入 · 导出 · 整理补丁 · 全部启用停用；统计内联。
            React.createElement(PageHead, {
              title: 'MCP',
              desc: mt('mcp.desc'),
              badge: (state.locked !== true && state.scene && state.scene !== 'global' && !scopeIsSession())
                ? React.createElement(HeadBadge, { label: mt('scene.badge', { scene: state.scene }), title: mt('scene.badge.title') })
                : null,
              stats: [
                // 两格都是「开着的 / 总数」的比例口径（用户 2026-10-12：统计要"有用"）：
                // 「7 个服务」答不了"有几个真在跑"，「42 个工具」也答不了"挂了多少没挂上"。
                // 分母服务端一直在给（summary.total / toolsTotal），此前只显示分子等于把答案丢了。
                [summary.enabled + '/' + summary.total, mt('mcp.stat.total')],
                [summary.tools + '/' + summary.toolsTotal, mt('mcp.stat.tools')],
              ],
              actions: [
                React.createElement('button', { key: 'new', type: 'button', className: 'dsm-btn', disabled: state.locked === true, onClick: openAdd }, mt('mcp.btn.new')),
                // 「导入」是「一次建好一批」，与新增同一个写路径（`mcpm-import`），所以场景锁定期间同样置灰。
                React.createElement('button', { key: 'import', type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: state.locked === true, onClick: () => setJsonImportOpen(true) }, mt('mcp.importJson.btn')),
                React.createElement('button', { key: 'export', type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: state.loading, onClick: () => setJsonExportOpen(true) }, mt('mcp.exportJson.btn')),
                React.createElement('button', { key: 'compact', type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: busy !== null || state.loading || state.locked === true, title: mt('mcp.btn.compact.title'), onClick: () => setCompactConfirm(true) }, mt('mcp.btn.compact')),
                // 两个方向各取各的字面量键，不合成三元（词典键必须 t('字面量') 直传）。
                React.createElement('button', { key: 'setall', type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: busy !== null || state.loading || bulkEmpty || scopeWriteLocked(false), onClick: setAllServers },
                  bulkAllOn ? mt('mcp.btn.disableAll') : mt('mcp.btn.enableAll')),
                scopeLeaseKeys('mcp').length > 0 ? React.createElement('button', { key: 'stopall', type: 'button', className: 'dsm-btn dsm-btn-danger-outline', disabled: busy !== null || state.loading || state.locked === true, onClick: stopAllServers }, mt('scope.stopAll')) : null,
              ],
            }),
            // 场景锁只冻结全局写入；会话层改的是本对话的可见性，照样能改 —— 不显示这条。
            state.locked === true && !scopeIsSession() ? React.createElement('div', { className: 'dsm-feedback dsm-warning', role: 'status' }, mt('lock.banner')) : null,
            // 列表工具条（REDESIGN §3.3，切片四）：搜索 + 层级筛选住 children；本页无批量动作，
            // batch 槽留空。
            React.createElement(Toolbar, { key: 'filters' },
              React.createElement('input', { className: 'dsm-control dsm-search', value: query, 'aria-label': mt('mcp.search'), placeholder: mt('mcp.search.placeholder'), onChange: (ev) => setQuery(ev.target.value) }),
              React.createElement('div', { className: 'dsm-source-filter' },
                React.createElement(SourceSelect, { value: levelFilter, options: mcpLevelOptions(), onChange: setLevelFilter }))),
            React.createElement(Notice, { kind: msg && msg.kind, text: msg && msg.text }),
            React.createElement(Notice, { kind: 'err', text: state.error }),
            React.createElement(Notice, { kind: 'warn', text: (state.errors && state.errors.length > 0) ? mt('mcp.err.warnings') + state.errors.join('；') : null }),
            React.createElement(Notice, { kind: 'warn', text: (state.warnings && state.warnings.length > 0) ? state.warnings.join('；') : null }),
            // 停用表 unknown：不是"没有停用"，而是"读不出来"。所有 mcp__* 已被执行侧拒绝，
            // 详情页的逐工具开关也会锁住（见 detailToolsUnknown）。这一条必须带恢复入口 ——
            // 只告诉用户"坏了"而不给动作，等于把他推回文件系统。
            state.disabledState === 'unknown' ? React.createElement('div', { className: 'dsm-feedback dsm-warning', role: 'status' },
              React.createElement('span', null, mt('mcp.disabled.unknown')),
              React.createElement('button', { key: 'reset', type: 'button', className: 'dsm-btn dsm-btn-danger', disabled: busy !== null, onClick: () => setDisabledResetConfirm(true) }, mt('mcp.disabledReset.btn'))) : null,
            React.createElement(UndoBar, { key: 'undo', undo: undo, busy: busy !== null, t: mt, onUndo: undoSetAll, onClose: dismissUndo }),
            groupsNode,
            formModalNode,
            detailNode,
            compactNode,
            disabledResetNode,
            confirmNode,
            stopNode,
            jsonImportOpen ? React.createElement(McpJsonImportModal, {
              key: 'mcp-import-json',
              t: mt,
              // 冲突标记按当前列表判（名字与 id 两张表，与服务端一致）：预览说「将新增」而服务端
              // 回头报「已存在」是最糟的结果。
              existingNames: rows.map((r) => r.serverName),
              existingIds: rows.map((r) => r.id),
              onClose: () => setJsonImportOpen(false),
              onDone: () => refresh(),
            }) : null,
            jsonExportOpen ? React.createElement(McpJsonExportModal, { key: 'mcp-export-json', t: mt, onClose: () => setJsonExportOpen(false) }) : null)
        }

