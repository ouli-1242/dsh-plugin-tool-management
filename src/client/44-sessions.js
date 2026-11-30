        function SessionsPage() {
          var state = React.useState({ loading: true, items: [], workspaces: {}, groups: [], retentionDays: 0, error: null })
          var data = state[0], setData = state[1]
          var modalState = React.useState(null)
          var modal = modalState[0], setModal = modalState[1]
          var searchState = React.useState('')
          var query = searchState[0], setQuery = searchState[1]
          // 过滤用防抖值（视图重算见下方 useMemo）：输入框仍绑 `query`，打字不掉字。
          var dq = useDebouncedValue(query)
          var busyState = React.useState(false)
          var busy = busyState[0], setBusy = busyState[1]
          // 多选集合：勾选的 sessionId。最小 React 支持函数式初值（Set 惰性创建）。
          var selState = React.useState(function () { return new Set() })
          var selected = selState[0], setSelected = selState[1]
          // 导入对话弹窗：null = 关闭；{ busy, error, result, cwd } = 打开。
          var impState = React.useState(null)
          var imp = impState[0], setImp = impState[1]
          // 导出对话弹窗：null = 关闭；{ busy, error, result, outDir, format, detail, wsFilter, selectedIds } = 打开。
          var expState = React.useState(null)
          var exp = expState[0], setExp = expState[1]
          // 分组卡片折叠状态：key → true（收起）。默认全部展开。
          var collState = React.useState({})
          var collapsed = collState[0], setCollapsed = collState[1]
          // 操作结果提示（成功/警告一句话），与 MCP 等页共用 Notice 组件。
          var noticeState = React.useState(null)
          var notice = noticeState[0], setNotice = noticeState[1]
          // （这里曾经有一颗「回收站」：会话本域没有回收站类目，点开的是六类共用的全局视图。
          //  2026-10-12 裁定「回收站一个功能页就是一个」后删掉 —— 这一页的「归档」列表本身就是
          //  会话的回收站（archive / restore 一对 op），不需要第六个入口。）

          function refresh(silent) {
            // 手动刷新（含首次加载）要把按钮切到「刷新中…」——点完毫无反馈等于没点。
            // 页面内部那些「操作完顺手重读」的调用传 silent，免得按钮每次都闪一下。
            if (!silent) setData(function (prev) { return Object.assign({}, prev, { loading: true, error: null }) })
            apiCall('history-list', {}).then(function (r) {
              if (r && r.ok) {
                var items = r.items || []
                setData({ loading: false, items: items, workspaces: r.workspaces || {}, groups: r.groups || [], retentionDays: r.retentionDays || 0, error: null })
                // 裁剪选中集合：已被外部恢复/删除的会话不再计入。
                setSelected(function (prev) {
                  var has = new Set(items.map(function (it) { return it.sessionId }))
                  var next = new Set()
                  prev.forEach(function (id) { if (has.has(id)) next.add(id) })
                  return next
                })
              } else setData({ loading: false, items: [], workspaces: {}, groups: [], retentionDays: 0, error: (r && r.error) || t('hist.err.load') })
            }).catch(function (e) {
              // 请求被拒 / 网络异常：必须把 loading 收回来，否则按钮会永远停在「刷新中…」
              // 且一直禁用（这一支原来根本没有 —— 失败时页面停在旧数据上，什么都没有说）。
              setData(function (prev) { return Object.assign({}, prev, { loading: false, error: errMsg(e) }) })
            })
          }
          React.useEffect(function () { refresh() }, [])

          function shortId(id) { var s = String(id || ''); return s.length > 12 ? s.slice(0, 8) + '…' + s.slice(-4) : s }

          // 视图只在数据 / （防抖后的）搜索词 / 词条变化时重算：勾选、翻弹窗、按钮 busy
          // 这些与列表内容无关的重渲染不再重扫全表（`historyView` 的实现与理由见组件上方）。
          var view = React.useMemo(function () { return historyView(data, dq, t) }, [data, dq, t])
          var filtered = view.filtered, grouped = view.grouped, groups = view.groups, visibleIds = view.visibleIds

          // 「全选」状态：当前过滤结果是否全部选中（按钮文案切换为「取消全选」）。
          var allVisible = filtered.length > 0 && visibleIds.every(function (id) { return selected.has(id) })

          function doUnarchive(sessionId) {
            setBusy(true)
            apiCall('history-unarchive', { sessionId: sessionId }).then(function (r) {
              setBusy(false)
              if (r && r.ok) { setNotice(restoreNotice(r, 1)); refresh() } else setModal({ type: 'error', message: (r && r.error) || t('hist.err.unarchive') })
            })
          }
          /**
           * 恢复归档的归属结果 → 一句话结论。宿主恢复只移出归档集合；登记被删过的情况下
           * 插件会顺带把工作区重新登记并把会话挂回（`ensureWorkspaceAccounting`），
           * 这属于写宿主状态，必须如实告诉用户；没有变化时返回 null（不打扰）。
           */
          function restoreNotice(res, count) {
            var ws = res && res.workspace
            if (!ws) return null
            var attached = (ws.attached || []).length
            var createdList = (ws.registered || []).filter(function (item) { return item.created })
            var skipped = ws.skipped || []
            var title = (ws.registered && ws.registered[0] && ws.registered[0].title) || ''
            if (skipped.length) {
              return { kind: 'warn', text: t('hist.restore.note.skip', { count: skipped.length, reason: String(skipped[0].reason || '') }) }
            }
            if (attached && createdList.length) {
              return { kind: 'ok', text: t('hist.restore.note.registered', { count: attached, title: (createdList[0] && createdList[0].title) || title }) }
            }
            if (attached) return { kind: 'ok', text: t('hist.restore.note.attached', { count: attached, title: title }) }
            return null
          }
          function doDelete(sessionId) {
            setBusy(true)
            apiCall('history-delete', { sessionId: sessionId }).then(function (r) {
              setBusy(false)
              if (r && r.ok) { setModal(null); refresh() } else setModal({ type: 'error', message: (r && r.error) || t('hist.err.delete') })
            })
          }
          function setRetention(days) {
            apiCall('history-retention-set', { retentionDays: days }).then(function (r) {
              if (r && r.ok) setData(Object.assign({}, data, { retentionDays: days }))
              else setModal({ type: 'error', message: (r && r.error) || t('hist.err.retention') })
            })
          }

          // ---------- 多选 / 批量交互 ----------
          function toggleSelect(id) {
            setSelected(function (prev) {
              var next = new Set(prev)
              if (next.has(id)) next.delete(id); else next.add(id)
              return next
            })
          }
          /** 勾选是「看不见却生效」的高危动作：组默认收起后（见 renderGroup），在组头或页头
           *  勾一批会话会选中一堆收着的行，而「删除所选」就挂在页头。勾完把相关组展开，
           *  让人看清到底选中了哪些。 */
          function expandGroups(keys) {
            setCollapsed(function (prev) {
              var next = Object.assign({}, prev)
              keys.forEach(function (k) { next[k] = false })
              return next
            })
          }
          function toggleGroup(key, ids) {
            expandGroups([key])
            setSelected(function (prev) {
              var next = new Set(prev)
              var all = ids.every(function (id) { return next.has(id) })
              ids.forEach(function (id) { if (all) next.delete(id); else next.add(id) })
              return next
            })
          }
          function toggleAllVisible(ids) {
            if (!ids.length) return
            expandGroups(groups.map(function (g) { return g.key }))
            setSelected(function (prev) {
              var next = new Set(prev)
              var all = ids.every(function (id) { return next.has(id) })
              ids.forEach(function (id) { if (all) next.delete(id); else next.add(id) })
              return next
            })
          }
          function doUnarchiveBatch() {
            var ids = Array.from(selected)
            if (!ids.length) return
            setBusy(true)
            apiCall('history-unarchive-batch', { target: { scope: 'sessions', sessionIds: ids } }).then(function (r) {
              setBusy(false)
              if (r && r.ok) {
                var gone = new Set(r.unarchivedSessionIds || [])
                setSelected(function (prev) { var next = new Set(prev); gone.forEach(function (id) { next.delete(id) }); return next })
                setNotice(restoreNotice(r, gone.size))
                refresh()
              } else setModal({ type: 'error', message: (r && r.error) || t('hist.err.unarchive') })
            })
          }
          function doDeleteBatch() {
            var ids = Array.from(selected)
            if (!ids.length) return
            setBusy(true)
            apiCall('history-delete-batch', { target: { scope: 'sessions', sessionIds: ids } }).then(function (r) {
              setBusy(false)
              if (r && r.ok) { setModal(null); setSelected(new Set()); refresh() }
              else setModal({ type: 'error', message: (r && r.error) || t('hist.err.delete') })
            })
          }
          // 重新登记工作区：写宿主状态（新增一条登记），因此只走确认弹窗，不静默执行。
          function doRegisterWorkspace(path) {
            if (busy) return
            setBusy(true)
            apiCall('history-workspace-register', { path: path }).then(function (r) {
              setBusy(false)
              if (r && r.ok) { setModal({ type: 'registered', workspace: r.workspace || {} }); refresh() }
              else setModal({ type: 'error', message: (r && r.error) || t('hist.err.register') })
            })
          }

          // ---------- 导入对话（从其他 Agent）----------
          function doImportFile(file) {
            if (!file || !imp) return
            var reader = new FileReader()
            reader.onload = function () {
              var snap = imp
              setImp(Object.assign({}, imp, { busy: true, error: null, result: null }))
              apiCall('history-import', {
                fileName: String(file.name || 'transcript.txt'),
                content: String(reader.result || ''),
                cwd: String(snap.cwd || '').trim(),
              }).then(function (res) {
                if (res && res.ok) {
                  setImp(Object.assign({}, snap, { busy: false, result: res }))
                  refresh()
                } else setImp(Object.assign({}, snap, { busy: false, error: (res && res.error) || t('hist.err.import') }))
              }).catch(function () {
                setImp(Object.assign({}, snap, { busy: false, error: t('hist.err.import') }))
              })
            }
            reader.readAsText(file)
          }
          /**
           * 拖拽区允许多选，导入就按顺序逐个送：只取第一个会把其余文件静默丢掉，
           * 用户以为都导入了。失败即停（已导入的保留），回执显示失败那一个的原因。
           */
          function doImportFiles(files) {
            var list = Array.prototype.slice.call(files || []).filter(function (f) { return f && typeof f.name === 'string' })
            if (!list.length || !imp) return
            if (list.length === 1) { doImportFile(list[0]); return }
            var snap = imp
            var cwd = String(snap.cwd || '').trim()
            setImp(Object.assign({}, snap, { busy: true, error: null, result: null }))
            function readOne(file) {
              return new Promise(function (resolve, reject) {
                var reader = new FileReader()
                reader.onload = function () { resolve(String(reader.result || '')) }
                reader.onerror = function () { reject(reader.error || new Error('read failed')) }
                reader.readAsText(file)
              })
            }
            function step(index, last) {
              if (index >= list.length) {
                setImp(Object.assign({}, snap, { busy: false, result: last }))
                refresh()
                return
              }
              var file = list[index]
              readOne(file).then(function (content) {
                return apiCall('history-import', {
                  fileName: String(file.name || 'transcript.txt'),
                  content: content,
                  cwd: cwd,
                }).then(function (res) {
                  if (!res || res.ok === false) {
                    setImp(Object.assign({}, snap, { busy: false, error: (res && res.error) || t('hist.err.import') }))
                    return
                  }
                  step(index + 1, res)
                })
              }).catch(function () {
                setImp(Object.assign({}, snap, { busy: false, error: t('hist.err.import') }))
              })
            }
            step(0, null)
          }
          function openImportPicker() {
            setImp({ busy: false, error: null, result: null, cwd: '' })
          }
          // ---------- 导出对话：弹窗内选范围/工作区 → 勾选会话 → 写入指定目录 ----------
          function openExportPicker() {
            // 导出目录初值取共享的 defaultIoDir()（20 片）：它是 apply 启动时就问过宿主、
            // 缓存在本地的那份（桌面 → 主目录，跨平台跨用户），同步取用、不用在这里等一次往返
            // —— 弹窗一打开输入框里就有值，不是先空着再补。
            setExp({ busy: false, error: null, result: null, outDir: defaultIoDir(), format: 'markdown', detail: 'simple', wsFilter: '', archFilter: 'all', items: [], loading: true, selectedIds: new Set() })
            // 拉取全部持久化会话（含未归档/冷会话），供选择导出。
            apiCall('history-sessions', {}).then(function (res) {
              setExp(function (prev) {
                if (!prev) return prev
                return Object.assign({}, prev, {
                  loading: false,
                  error: (res && res.ok) ? prev.error : ((res && res.error) || t('hist.err.sessions')),
                  items: (res && res.ok && Array.isArray(res.items)) ? res.items : prev.items,
                })
              })
            }).catch(function () {
              setExp(function (prev) { return prev ? Object.assign({}, prev, { loading: false, error: t('hist.err.sessions') }) : prev })
            })
          }
          // 弹出目录选择器：选中后把导出目录回填到输入框。
          function openExportDir() {
            if (exp.busy) return
            requestHostDirectory(function (path) { setExp(Object.assign({}, exp, { outDir: path })) }, function () { setExp(Object.assign({}, exp, { pickingDir: true })) })
          }
          function toggleExportSelect(id) {
            setExp(function (prev) {
              var next = new Set(prev.selectedIds)
              if (next.has(id)) next.delete(id); else next.add(id)
              return Object.assign({}, prev, { selectedIds: next })
            })
          }
          function doExport() {
            var ids = Array.from(exp.selectedIds)
            if (!ids.length || !String(exp.outDir || '').trim()) return
            setExp(Object.assign({}, exp, { busy: true, error: null, result: null }))
            apiCall('history-export', { sessionIds: ids, format: exp.format, detail: exp.detail, outDir: String(exp.outDir).trim() }).then(function (res) {
              if (res && res.ok) setExp(Object.assign({}, exp, { busy: false, result: res }))
              else setExp(Object.assign({}, exp, { busy: false, error: (res && res.error) || t('hist.err.export') }))
            }).catch(function () {
              setExp(Object.assign({}, exp, { busy: false, error: t('hist.err.export') }))
            })
          }

          var RETENTION_OPTS = [
            { value: 0, label: t('hist.retention.forever') },
            { value: 7, label: t('hist.retention.days', { count: 7 }) },
            { value: 30, label: t('hist.retention.days', { count: 30 }) },
            { value: 90, label: t('hist.retention.days', { count: 90 }) },
          ]
          // 侧车里的值不在预设里时把它补成一项。`SourceSelect` 取不到就 `|| options[0]` 回退，
          // 于是「实际设的是 15 天」会显示成「永久保留」—— 是**静默误报**（用户以为不会自动删，
          // 其实会）。与回收站那套 RetentionSelect 同形；90 天之外用户仍可能从旧版本或手改带来别的值。
          var retentionDays = Number(data.retentionDays) || 0
          var retentionOpts = RETENTION_OPTS.some(function (o) { return o.value === retentionDays })
            ? RETENTION_OPTS
            : [{ value: retentionDays, label: t('hist.retention.days', { count: retentionDays }) }].concat(RETENTION_OPTS)
          var EXPORT_FORMAT_OPTS = [
            { value: 'markdown', label: 'Markdown' },
            { value: 'jsonl', label: 'JSONL' },
          ]
          var EXPORT_DETAIL_OPTS = [
            { value: 'simple', label: t('hist.export.detail.simple') },
            { value: 'tools', label: t('hist.export.detail.tools') },
            { value: 'full', label: t('hist.export.detail.full') },
          ]
          var EXPORT_ARCH_OPTS = [
            { value: 'all', label: t('hist.arch.all') },
            { value: 'archived', label: t('hist.arch.archived') },
            { value: 'live', label: t('hist.arch.live') },
            { value: 'missing', label: t('hist.arch.missing') },
          ]
          // 导出弹窗内的工作区筛选选项与候选会话（随弹窗状态/数据刷新重算）。
          // 组 id 与列表页同源（活登记 + 按会话目录重建的分组）。
          var exportWsOptions = [{ value: '', label: t('hist.ws.all') }]
          if (exp && data.groups && data.groups.length) {
            data.groups.forEach(function (g) { exportWsOptions.push({ value: g.id, label: g.title }) })
            exportWsOptions.push({ value: 'ungrouped', label: t('hist.ungrouped') })
          } else if (exp && data.workspaces) {
            Object.keys(data.workspaces).forEach(function (wid) {
              exportWsOptions.push({ value: 'ws:' + wid, label: (data.workspaces[wid].title || wid) })
            })
            exportWsOptions.push({ value: 'ungrouped', label: t('hist.ungrouped') })
          }
          // 导入弹窗的工作区候选：只列**活登记**的组，值用目录路径（history-import 吃的就是路径）。
          // 「已移除」的游离组不进来 —— 它按定义就是没登记，让它冒充「选一个工作区」会静默造出
          // 本页标着「已移除」的那种状态；真要用那个目录还有「浏览」，手输也一直留着。
          var importWsOptions = []
          ;(function () {
            var seen = {}
            function pushOption(title, path) {
              var p = String(path || '')
              if (!p || seen[p]) return
              seen[p] = true
              importWsOptions.push({ value: p, label: (title ? title + ' — ' : '') + p })
            }
            ;(data.groups || []).forEach(function (g) { if (g && g.kind === 'live') pushOption(g.title, g.path) })
            if (!importWsOptions.length) {
              var ws = data.workspaces || {}
              Object.keys(ws).forEach(function (wid) { pushOption(ws[wid] && ws[wid].title, ws[wid] && ws[wid].path) })
            }
          })()
          var exportItems = []
          if (exp) {
            var useGroups = !!(data.groups && data.groups.length)
            exportItems = (exp.items || []).filter(function (it) {
              if (exp.archFilter === 'archived' && !it.archived) return false
              if (exp.archFilter === 'live' && it.archived) return false
              if (exp.archFilter === 'missing' && !it.cwdMissing) return false
              if (!exp.wsFilter) return true
              if (useGroups) {
                if (exp.wsFilter === 'ungrouped') return !it.groupId
                return it.groupId === exp.wsFilter
              }
              if (exp.wsFilter === 'ungrouped') return !it.workspaceId || !data.workspaces[it.workspaceId]
              var wid = exp.wsFilter.slice(3)
              return it.workspaceId === wid && !!data.workspaces[wid]
            })
          }
          // 「全选」只看**当前筛出来的**那些（折叠的组也算在里面：折叠不是排除）。
          var allExportPicked = !!(exp && exportItems.length) && exportItems.every(function (it) { return exp.selectedIds.has(it.sessionId) })
          function toggleAllExportPicked() {
            setExp(Object.assign({}, exp, {
              selectedIds: allExportPicked ? new Set() : new Set(exportItems.map(function (it) { return it.sessionId })),
            }))
          }

          function renderRow(it) {
            // 列表行两行制（REDESIGN §3.4，切片四）：行 1 标题，行 2 目录 + 归档时间。
            // 行尾两颗常驻按钮（用户 2026-10-16 第二轮：「永久删除拿出来」—— 这一页就是来
            // 删东西的，把删除藏进菜单等于每行多点一次）：恢复 quiet，永久删除 quiet-danger。
            // 行首勾选是自绘框 RowCheck（REDESIGN §5.1，切片五换装），**整行也可点**
            //（用户 2026-10-16：「点击其他地方也应该可以勾选，当前只能点击勾选框」）：
            // 行主区域走 ListRow 的 onToggle，框自己 stopPropagation 所以不会翻两次，
            // 右侧那两颗按钮整块挡冒泡 —— 点「恢复」不该顺带把这条勾上。
            var at = it.archivedAt || it.createdAt || 0
            var metaBits = []
            if (it.cwd) metaBits.push(React.createElement('span', { key: 'cwd', className: 'dsm-listrow-meta-desc dsm-listrow-meta-path', title: it.cwd }, it.cwd))
            // 归档时间排在目录**后面且不可收缩**：长目录会被截，但"什么时候收进来的"必须留下
            //（保留期默认 30 天，它其实就是"还剩几天"）。宿主没给时间就不显示，不拿未知占位。
            if (at) metaBits.push(React.createElement('span', { key: 'at', className: 'dsm-listrow-meta-info' }, new Date(at).toLocaleDateString()))
            return React.createElement(ListRow, {
              key: it.sessionId,
              // 行比别处松一档（用户 2026-10-18：「归档会话太拥挤了」）：这一页的行夹着
              // 目录 + 日期两段文字，还常驻两颗按钮，48px 的通用行高塞下来标题和元信息贴在一起。
              className: 'dsm-hist-row',
              leading: React.createElement(RowCheck, { checked: selected.has(it.sessionId), label: t('hist.select'), onChange: function () { toggleSelect(it.sessionId) } }),
              onToggle: function () { toggleSelect(it.sessionId) },
              name: it.title || ('Session ' + shortId(it.sessionId)),
              meta: metaBits.length ? metaBits : null,
              actions: [
                React.createElement('button', { key: 'restore', type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: busy, onClick: function () { doUnarchive(it.sessionId) } }, t('hist.btn.restore')),
                React.createElement('button', { key: 'purge', type: 'button', className: 'dsm-btn dsm-btn-quiet dsm-btn-danger', disabled: busy, onClick: function () { setModal({ type: 'delete', sessionId: it.sessionId, title: it.title || ('Session ' + shortId(it.sessionId)) }) } }, t('hist.btn.purge')),
              ],
            })
          }

          // 分组卡片：dsm-source 卡片 + 可折叠表头（与 MCP / Skills 页一致的源卡片语言）。
          function toggleGroupCollapse(key, open) {
            setCollapsed(function (prev) {
              var next = Object.assign({}, prev)
              // 存的是**有效状态**（true=收起），不是翻转旧值：默认收起的组旧值是 undefined，
              // 翻一下算出来还是 true，第一次点击看不出任何变化，得点第二下才展开。
              next[key] = open
              return next
            })
          }
          function renderGroup(g) {
            var groupIds = g.items.map(function (it) { return it.sessionId })
            var allChecked = groupIds.length > 0 && groupIds.every(function (id) { return selected.has(id) })
            // 工作区组默认收起（用户 2026-10-16：「会话应该默认折叠」）：这一页是归档台账，
            // 一屏摊开每个工作区的全部会话只是噪音，先看哪个工作区、再点开它。
            // 没手动点过（undefined）才走默认；手动展开过的那组（false）保持展开。
            var baseOpen = collapsed[g.key] === false
            // 打了字强制展开（技能 / 提示词页同口径）：组收着的话命中的那几行一行都看不见。
            var open = baseOpen || !!dq
            // 重建组（宿主里没有对应登记）：标出「曾登记、已被移除」或「从未登记」，目录仍在则给一键重新登记。
            var detached = g.kind === 'detached'
            return React.createElement('div', { className: 'dsm-source', key: 'g:' + g.key },
              React.createElement('div', { className: 'dsm-source-head dsm-hist-group-head' },
                React.createElement(RowCheck, { checked: allChecked, label: t('hist.selectGroup', { title: g.title }), onChange: function () { toggleGroup(g.key, groupIds) } }),
                React.createElement('button', { type: 'button', className: 'dsm-source-head-main', 'aria-expanded': open, onClick: function () { toggleGroupCollapse(g.key, baseOpen) } },
                  React.createElement('span', { className: 'dsm-source-title dsm-hist-group-title', title: g.title }, g.title),
                  React.createElement('span', { className: 'dsm-count' }, String(g.items.length)),
                  // 目录挪进标题栏、落到第二行（靠 flex-wrap + width:100%）：起点与标题左端对齐，
                  // 不再被右侧那颗标签挤着走（用户 2026-10-18：「应该开头对齐……放在标题下面是不是更好」）。
                  g.path ? React.createElement('span', { className: 'dsm-path', title: g.path }, g.path) : null),
                // 目录已被删除（dirMissing）时：既不给「重新登记」入口，也不再并列「已移除」标签 ——
                // 只留一枚醒目告警，明确告诉用户这个工作区的磁盘文件夹已经不存在了
                // （用户 2026-10-12：「如果工作区已经被删除应该不能恢复……要怎么及时知道这个工作区
                // 实际文件夹已经被删除了」）。宿主 registerWorkspace 的 realpath 本来就会拒绝
                // 不存在的目录，这里把入口提前收掉，避免点了才报错。
                // 目录随标题走：放进 .dsm-source-head-main 里，靠 flex-wrap 落到第二行、
                // 与标题左端对齐（用户 2026-10-18：「应该开头对齐……放在标题下面是不是更好」）。
                (detached || g.dirMissing) ? React.createElement('div', { className: 'dsm-hist-group-extra' },
                  g.dirMissing
                    // 「原目录不存在」：红色描边标签（用户 2026-10-12：「改成『原目录不存在』
                    // 也加一个边框，但是不能点击」）。边框是它唯一的视觉标记 —— 原先靠行首的
                    // ⚠ 符号，混在一堆文字里看不出这是一枚"状态标签"。它是个 span，本来就不可点。
                    ? React.createElement('span', { className: 'dsm-hist-dir-missing', title: t('hist.group.dirMissing.hint') }, t('hist.group.dirMissing'))
                    : detached ? React.createElement('span', { className: 'dsm-tag', title: t('hist.group.removed.hint') }, t('hist.group.removed')) : null,
                  detached && !g.dirMissing && g.canRegister ? React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: busy, title: t('hist.btn.registerWs.hint'), onClick: function () { setModal({ type: 'register', path: g.path, title: g.title }) } }, t('hist.btn.registerWs')) : null) : null),
              open ? React.createElement('div', { className: 'dsm-source-body' }, g.items.map(renderRow)) : null)
          }

          // 两颗批量键 2026-10-12 从工具条上移页头，紧挨「全选」（用户：「会话的恢复所选和
          // 删除所选应该在上面导入、导出、全选旁边」）。选中态与它们强相关：在工具条上时
          // 「先勾选、再回到上面找按钮」是两段视线；挨着「全选」则选完就地可点。
          // 没选中时是 null —— 展进 actions 前先 concat 空数组，免得页头渲染出一个空槽。
          // Toolbar 的 batch 槽随之空出来（不再传），空壳会把搜索框往里挤。
          var batchActions = selected.size > 0 ? [
            React.createElement('button', { key: 'restore', type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: busy, onClick: function () { doUnarchiveBatch() } }, t('hist.btn.restoreSelected', { count: selected.size })),
            React.createElement('button', { key: 'purge', type: 'button', className: 'dsm-btn dsm-btn-danger', disabled: busy, onClick: function () { setModal({ type: 'deleteBatch', count: selected.size }) } }, t('hist.btn.deleteSelected', { count: selected.size })),
          ] : []

          return React.createElement('section', { className: 'dsm-section' },
            // 页头一行化（REDESIGN §3 + §6）：导入 · 导出 · 全选 —— 会话没有创建语义，
            // 整行全 ghost（§3.2.1 主操作恰好 0 颗实底）；统计内联。
            // 「全选」2026-10-12 从工具条上移到页头、紧挨最后一颗页头键（用户：「全选移到
            // 回收站旁边」，会话页没有回收站，就挨着「导出」）；工具条那一行让位给搜索框。
            // 同日两颗批量键（恢复所选 / 删除所选）也上移到「全选」右边 —— 勾选与批量操作
            // 是一件事，原先「先勾选、再回头去工具条找按钮」是两段视线（用户：「应该在上面
            // 导入、导出、全选旁边」）。没选中时它们不出现，页头仍是原来三颗。
            React.createElement(PageHead, {
              title: t('tabs.sessions'),
              desc: t('sessions.desc'),
              // 三格（用户 2026-10-12 重设计）：归档条数 · 工作区分组数 · 保留期。
              // 保留期那格的值自带单位（"30 天" / "∞"），标签只做说明 —— 免得读成"保留 30"
              // 还要猜单位。前两格是这一页真正要看的两件事：收了多少、分在几个工作区。
              stats: [
                [data.items.length, t('hist.stat.archived')],
                [grouped ? groups.length : '—', t('hist.stat.projects')],
                [data.retentionDays ? t('hist.retention.days', { count: data.retentionDays }) : '∞', t('hist.stat.retention')],
              ],
              actions: [
                React.createElement('button', { key: 'import', type: 'button', className: 'dsm-btn dsm-btn-secondary', onClick: openImportPicker }, t('hist.btn.import')),
                React.createElement('button', { key: 'export', type: 'button', className: 'dsm-btn dsm-btn-secondary', onClick: openExportPicker }, t('hist.btn.export')),
                React.createElement('button', { key: 'all', type: 'button', className: 'dsm-btn dsm-btn-secondary dsm-btn-bulk', disabled: !filtered.length, onClick: function () { toggleAllVisible(visibleIds) } }, bulkPair(allVisible ? t('hist.deselectAll') : t('hist.selectAll'), allVisible ? t('hist.selectAll') : t('hist.deselectAll'))),
              ].concat(batchActions),
            }),
            // 工具条（REDESIGN §3.3，切片四换共享 Toolbar）：搜索 + 保留期住 children。
            // batch 槽已空 —— 两颗批量键上移页头、挨着「全选」（见上），空槽不传，
            // 免得渲染出一个没有内容的 .dsm-toolbar-batch 把搜索框往里挤。
            // 「已选 N 项」不另立一栏：两颗按钮各自带着份数（恢复所选 (152) / 删除所选 (152)），
            // 第三遍数字只会把这一行挤到折行（用户 2026-09-19：把「已选 152 项」删掉就有位置了）。
            React.createElement(Toolbar, { key: 'filters' },
              React.createElement('input', { className: 'dsm-control dsm-search', type: 'text', placeholder: t('hist.search.placeholder'), value: query, onChange: function (e) { setQuery(e.target.value) } }),
              React.createElement('div', { className: 'dsm-source-filter' },
                React.createElement(SourceSelect, {
                  options: retentionOpts, value: data.retentionDays, onChange: function (v) { setRetention(Number(v)) },
                }))),
            // 走 Notice 而不是裸 div：令牌没过的提醒会在右侧自动多出一颗「填写令牌」按钮。
            data.error ? React.createElement(Notice, { kind: 'err', text: String(data.error) }) : null,
            notice ? React.createElement(Notice, { kind: notice.kind, text: notice.text }) : null,
            // 列表四态（REDESIGN §12.2，切片四）：加载 / 失败（EmptyState + 重试）/ 无结果
            //（+ 清除筛选）/ 空 / 有数据。data.error 横幅照旧 —— 它同时承担有缓存数据时的错误。
            data.loading && !data.items.length ? React.createElement(ListStates, { key: 'loading', t: t, state: 'loading' })
              : data.error && !data.items.length ? React.createElement(ListStates, { key: 'errstate', t: t, state: 'error', text: String(data.error), onRetry: function () { refresh() } })
                : filtered.length === 0
                  ? (dq ? React.createElement(ListStates, { key: 'search', t: t, state: 'search', text: t('hist.empty.search'), onClearFilter: function () { setQuery('') } })
                    : React.createElement(ListStates, { key: 'empty', t: t, state: 'empty', text: t('hist.empty.none') }))
                  : React.createElement('div', { className: 'dsm-sources' },
                    grouped ? groups.map(renderGroup) : React.createElement('div', { className: 'dsm-source' }, filtered.map(renderRow))),
            modal && modal.type === 'delete' ? React.createElement(Modal, { key: 'del', className: 'dsm-modal-sm', title: t('hist.purge.title'), closeLabel: t('btn.close'), onClose: function () { setModal(null) } },
              React.createElement('p', { className: 'dsm-help' }, t('hist.purge.one', { title: modal.title })),
              React.createElement('div', { className: 'dsm-modal-actions' },
                React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-danger', disabled: busy, onClick: function () { doDelete(modal.sessionId) } }, t('hist.btn.confirmPurge')))) : null,
            modal && modal.type === 'deleteBatch' ? React.createElement(Modal, { key: 'delb', className: 'dsm-modal-sm', title: t('hist.purge.title'), closeLabel: t('btn.close'), onClose: function () { setModal(null) } },
              React.createElement('p', { className: 'dsm-help' }, t('hist.purge.batch', { count: modal.count })),
              React.createElement('div', { className: 'dsm-modal-actions' },
                React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-danger', disabled: busy, onClick: function () { doDeleteBatch() } }, t('hist.btn.confirmPurge')))) : null,
            modal && modal.type === 'register' ? React.createElement(Modal, { key: 'reg', className: 'dsm-modal-sm', title: t('hist.register.title'), closeLabel: t('btn.close'), onClose: function () { setModal(null) } },
              React.createElement('p', { className: 'dsm-help' }, t('hist.register.body', { title: modal.title })),
              React.createElement('p', { className: 'dsm-help dsm-hist-register-path' }, String(modal.path || '')),
              React.createElement('div', { className: 'dsm-modal-actions' },
                React.createElement('button', { type: 'button', className: 'dsm-btn', disabled: busy, onClick: function () { doRegisterWorkspace(modal.path) } }, t('hist.register.confirm')))) : null,
            modal && modal.type === 'registered' ? React.createElement(Modal, { key: 'regdone', className: 'dsm-modal-sm', title: t('hist.register.done.title'), closeLabel: t('btn.close'), onClose: function () { setModal(null) } },
              React.createElement('p', { className: 'dsm-help' }, t('hist.register.done.body', { title: (modal.workspace && modal.workspace.title) || '' })),
              (modal.workspace && modal.workspace.attached && modal.workspace.attached.length)
                ? React.createElement('p', { className: 'dsm-help' }, t('hist.register.done.attached', { count: modal.workspace.attached.length }))
                : null,
              (modal.workspace && modal.workspace.attachSkipped && modal.workspace.attachSkipped.length)
                ? React.createElement('p', { className: 'dsm-help dsm-warning' }, t('hist.register.done.skipped', { count: modal.workspace.attachSkipped.length, reason: String(modal.workspace.attachSkipped[0].reason || '') }))
                : null) : null,
            // D13：会话页也改用共享 ImportModal（能力取三者并集）。差异只在 extra 区
            // （项目目录）与提交回调：选完文件直接导入，没有二次确认。
            imp ? React.createElement(ImportModal, {
              key: 'imp',
              t: t,
              title: t('hist.btn.import'),
              accept: '.jsonl,.json,.md,.markdown,.txt',
              hint: t('upload.drop.session'),
              busy: imp.busy === true,
              requirement: t('upload.req.session'),
              requirementTitle: [t('upload.requirement.session.1'), t('upload.requirement.session.2'), t('upload.requirement.session.3')].join('\n'),
              result: imp.error ? { ok: false, text: String(imp.error) } : (imp.result ? { ok: true, warning: imp.result.lossy === true, text: t('hist.import.done', { id: imp.result.sessionId, count: imp.result.count }) + (imp.result.lossy === true ? ' ' + t('hist.import.lossy') : '') } : null),
              extra: React.createElement('div', null,
                React.createElement('div', { className: 'dsm-field' },
                  React.createElement('label', { className: 'dsm-label' }, t('hist.import.cwd')),
                  // 两条路：从已登记的工作区挑、直接粘路径（用户 2026-10-15：删掉
                  // 「浏览文件夹」那颗 —— 它和底下的文件拖拽区在 import 语境里都叫
                  // "选择"，功能重叠；要选没登记过的目录，粘绝对路径即可）。
                  // 标签是 combo 的**兄弟**而不是祖先 —— 嵌套 label 会把点击转给清单里第一项。
                  React.createElement(SceneCombo, {
                    options: importWsOptions, value: imp.cwd || '',
                    placeholder: t('hist.import.cwd.placeholder'), label: t('hist.import.cwd'),
                    browseLabel: t('hist.import.workspace'),
                    disabled: imp.busy === true,
                    onChange: function (v) { setImp(Object.assign({}, imp, { cwd: v })) },
                  }),
                  importWsOptions.length ? null : React.createElement('p', { className: 'dsm-help' }, t('hist.import.workspace.none')))),
              onClose: function () { setImp(null) },
              onSubmit: function (entries, files) { doImportFiles(files) },
            }) : null,
            // 导出弹窗（0.18.5）：字段从五行压成三行（格式｜导出内容 一行、会话范围｜工作区
            // 一行），整块包进 .dsm-export-form 让列表吃掉剩下的高度。范围和工作是两个正交
            // 条件，不做成笛卡尔积的单个下拉 —— 合成一行只是省位置，语义没合。
            exp ? React.createElement(Modal, { key: 'exp', className: 'dsm-modal-list dsm-export-modal', list: true, title: t('hist.btn.export'), closeLabel: t('btn.close'), onClose: function () { setExp(null) } },
              React.createElement('div', { className: 'dsm-form dsm-export-form' },
                React.createElement('p', { className: 'dsm-help' }, t('hist.export.hint')),
                React.createElement('div', { className: 'dsm-field' },
                  React.createElement('label', { className: 'dsm-label' }, t('hist.export.dir')),
                  React.createElement('div', { className: 'dsm-dir-row' },
                    React.createElement('input', { className: 'dsm-control', type: 'text', placeholder: defaultIoDir(), value: exp.outDir || '', onChange: function (e) { setExp(Object.assign({}, exp, { outDir: e.target.value })) } }),
                    React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: exp.busy, onClick: openExportDir, title: t('hist.export.browse') }, t('hist.btn.browse'))),
                  exp.pickingDir ? React.createElement(DirPickerModal, { key: 'exp-dir-picker', title: t('hist.export.pickDir'), initial: String(exp.outDir || ''), closeLabel: t('btn.close'), onClose: function () { setExp(Object.assign({}, exp, { pickingDir: false })) }, onPick: function (path) { setExp(Object.assign({}, exp, { outDir: path, pickingDir: false })) } }) : null),
                React.createElement('div', { className: 'dsm-field-row' },
                  React.createElement('div', { className: 'dsm-field' },
                    React.createElement('label', { className: 'dsm-label' }, t('hist.export.format')),
                    React.createElement(SourceSelect, { options: EXPORT_FORMAT_OPTS, value: exp.format, onChange: function (v) { setExp(Object.assign({}, exp, { format: v })) } })),
                  React.createElement('div', { className: 'dsm-field' },
                    React.createElement('label', { className: 'dsm-label' }, t('hist.export.detail')),
                    React.createElement(SourceSelect, { options: EXPORT_DETAIL_OPTS, value: exp.detail, onChange: function (v) { setExp(Object.assign({}, exp, { detail: v })) } }))),
                React.createElement('div', { className: 'dsm-field-row' },
                  React.createElement('div', { className: 'dsm-field' },
                    React.createElement('label', { className: 'dsm-label' }, t('hist.export.scope')),
                    React.createElement(SourceSelect, { options: EXPORT_ARCH_OPTS, value: exp.archFilter, onChange: function (v) { setExp(Object.assign({}, exp, { archFilter: v, selectedIds: new Set() })) } })),
                  React.createElement('div', { className: 'dsm-field' },
                    React.createElement('label', { className: 'dsm-label' }, t('hist.export.workspace')),
                    React.createElement(SourceSelect, { options: exportWsOptions, value: exp.wsFilter, onChange: function (v) { setExp(Object.assign({}, exp, { wsFilter: v, selectedIds: new Set() })) } }))),
                React.createElement('div', { className: 'dsm-field dsm-export-body' },
                React.createElement('div', { className: 'dsm-label' }, t('hist.export.sessions', { count: exportItems.length })),
                React.createElement('div', { className: 'dsm-source dsm-pick-list' },
                  exp.loading ? React.createElement('div', { className: 'dsm-empty' }, t('hist.export.loading'))
                    : exportItems.length ? (function () {
                        // 按**工作区目录**分组：不同文件夹的会话分开列，组头可折叠。
                        var groups = [], byCwd = {}
                        exportItems.forEach(function (it) {
                          var ck = String(it.cwd || '')
                          if (!byCwd[ck]) { byCwd[ck] = []; groups.push({ cwd: ck, rows: byCwd[ck] }) }
                          byCwd[ck].push(it)
                        })
                        return groups.map(function (g) {
                          var key = 'exp:' + g.cwd
                          var open = collapsed[key] !== true
                          return React.createElement('div', { key: key, className: 'dsm-pick-group' },
                            React.createElement('button', { type: 'button', className: 'dsm-pick-group-head', 'aria-expanded': open ? 'true' : 'false', onClick: function () { toggleGroupCollapse(key, open) } },
                              React.createElement(CaretIcon, { open: open, className: 'dsm-pick-caret' }),
                              React.createElement('span', { className: 'dsm-pick-group-name', title: g.cwd || t('hist.ungrouped') }, g.cwd || t('hist.ungrouped')),
                              React.createElement('span', { className: 'dsm-pick-group-count' }, String(g.rows.length))),
                            open ? g.rows.map(function (it) {
                              // 导出列表整行可点勾选（REDESIGN §5.1，切片五）：RowSelect 本尊，
                              // 目录走 desc 槽（缺目录的带 ⚠），归档态标签走 meta 槽。
                              return React.createElement(RowSelect, {
                                key: it.sessionId,
                                checked: exp.selectedIds.has(it.sessionId),
                                name: it.title || ('Session ' + shortId(it.sessionId)),
                                desc: it.cwd ? (it.cwdMissing ? '⚠ ' + it.cwd : it.cwd) : null,
                                descTitle: it.cwdMissing ? t('hist.cwd.missing') + it.cwd : undefined,
                                meta: React.createElement('span', { className: 'dsm-tag' + (it.archived ? '' : ' dsm-tag-on') }, it.archived ? t('hist.tag.archived') : t('hist.tag.live')),
                                onChange: function () { toggleExportSelect(it.sessionId) },
                              })
                            }) : null)
                        })
                      })() : React.createElement('div', { className: 'dsm-empty' }, t('hist.export.empty'))))),
              // ↑ 最后那个括号收掉 .dsm-export-form：结果条与动作行留在表单外面，才能常驻不动。
              exp.error ? React.createElement('div', { className: 'dsm-feedback dsm-error' }, String(exp.error)) : null,
              exp.result ? React.createElement('div', { className: 'dsm-feedback' },
                t('hist.result.exported', { count: (exp.result.exported || []).length, dir: String(exp.outDir || '').trim() })
                + ((exp.result.skipped && exp.result.skipped.length) ? t('hist.result.skipped', { count: exp.result.skipped.length, ids: exp.result.skipped.map(function (s) { return s.sessionId }).join('、') }) : '')) : null,
              React.createElement('div', { className: 'dsm-modal-actions' },
                // 「已选 N 项」不占一栏：右边那颗导出键本身就带着份数（导出 N 个会话），
                // 与本页回收站那条批量条同一口径。「归档所选」换成「全选」（用户 2026-10-16）。
                React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-secondary dsm-btn-bulk', disabled: exp.busy || !exportItems.length, onClick: toggleAllExportPicked }, bulkPair(allExportPicked ? t('hist.deselectAll') : t('hist.selectAll'), allExportPicked ? t('hist.selectAll') : t('hist.deselectAll'))),
                React.createElement('button', { type: 'button', className: 'dsm-btn', disabled: exp.busy || !exp.selectedIds.size || !String(exp.outDir || '').trim(), onClick: doExport }, exp.busy ? t('hist.export.busy') : t('hist.btn.exportSelected', { count: exp.selectedIds.size })))) : null,
            modal && modal.type === 'error' ? React.createElement(Modal, { key: 'err', className: 'dsm-modal-sm', title: t('hist.error.title'), closeLabel: t('btn.close'), onClose: function () { setModal(null) } },
              React.createElement('p', { className: 'dsm-help' }, String(modal.message || t('hist.error.unknown')))) : null)
        }

    // ---------- Rules 页（v0.3 规则层：场景 = 一级目录，勾选即自动生效）----------
    // 场景/分组名校验：与宿主 src/memories/service.ts 的 isValidGroupSegment 保持一致。
    // 变更单 01 放宽为**任意 Unicode**（`办公` / `日常` 必须通过），只保留文件系统安全约束。
    var SCENE_RESERVED_RE = /[<>:"|?*\\/]/
    function isValidSceneSegment(segment) {
      var s = String(segment == null ? '' : segment)
      if (s === '' || s === '.' || s === '..') return false
      if (s.length > 64) return false
      if (s.charAt(0) === '.') return false
      if (SCENE_RESERVED_RE.test(s)) return false
      if (s !== s.trim()) return false
      if (/[.\s]$/.test(s)) return false
      return true
    }
    function isValidScenePath(group) {
      var s = String(group == null ? '' : group)
      if (s === '' || s.charAt(0) === '/' || s.charAt(s.length - 1) === '/') return false
      return s.split('/').every(isValidSceneSegment)
    }
    var RULE_FORM_OPTIONS = [
      { value: 'flat', label: 'flat' },
      { value: 'bundle', label: 'bundle' },
    ]
    /**
     * 场景显示名：宿主给出的 `label` 优先（保留场景 `global` 的 label 是「全局」，由宿主决定），
     * 界面不再自己拼中文；没有元数据的游离桶（`''`）用专门的说明文案。
     *
     * 定义在模块作用域、把 `scenes` 作为**参数**传入：它原本是 MemoryPage 内部的闭包，
     * 而 ScenesPage 也调用它——两个页面是各自独立的函数作用域，闭包不可能共享。
     * 那正是「工具」页整页白屏的原因（ScenesPage 渲染卡片时 ReferenceError: sceneLabel
     * is not defined，被 shell 的 slot 边界吞成一条日志，面板什么都不画）。
     */
    function sceneLabel(scenes, name) {
      if (name === '') return t('memory.scene.orphan')
      // 两个保留场景的名字由宿主回传（label 恒为中文「全局」/「常开」），必须先按名字取词条：
      // 放在 `row.label` 之后就会被中文 label 抢先，英文界面下这两个名字一直是中文。
      if (name === 'global') return t('memory.scene.global')
      if (name === '_shared') return t('memory.scene.shared')
      var row = (scenes || []).filter(function (s) { return s.name === name })[0]
      if (row && row.label) return row.label
      return name
    }

    /**
     * 场景描述最多存多少个字（新建/编辑表单的 `maxLength` 与字数计数都用它）。
     *
     * 行内那一格**不靠这个数撑腰**：`.dsm-scene-tile-desc` 是 `nowrap` + 省略号，
     * 再长也只占一行、不会把行撑成纵向（2026-10-18 起描述与名字同一行）。显示层仍按它裁一次，
     * 兜住历史数据。
     */
    var SCENE_DESC_MAX = 300
    /** 记忆描述在勾选行里最多显示多少个字：记忆正文可能很长，行内只留一行，超长截断（全文进 title）。 */
    var MEM_DESC_MAX = 80
    /** 压平空白并裁到 max 个字符（含省略号）；返回空串 = 没有描述。 */
    function clipText(value, max) {
      var s = String(value == null ? '' : value).replace(/\s+/g, ' ').trim()
      if (s.length <= max) return s
      return s.slice(0, max - 1) + '…'
    }
    /**
     * 记忆归属的场景名 = 分组路径的第一段（`办公/流程/站会` → `办公`）。
     *
     * 与宿主的 `sceneOf()`、渲染路径里的 `ref.scene` 逐字一致（`src/memories/service.ts:763`、
     * `scene` 由一级目录写入 `probe.refs`）。界面若按完整 group 比对，多级分组的记忆会整个看不见。
     */
    function sceneOfGroup(group) {
      var s = String(group == null ? '' : group)
      var i = s.indexOf('/')
      return i >= 0 ? s.slice(0, i) : s
    }
    /** 某个场景的记忆（按名称排序）。**只含该场景自己的**——跨场景勾选在宿主侧是不生效的，见下。 */
    function sceneMemoriesOf(memories, scene) {
      var list = Array.isArray(memories) ? memories : []
      return list
        .filter(function (m) { return m && sceneOfGroup(m.scene) === scene })
        .sort(function (a, b) { return String(a.name).localeCompare(String(b.name)) })
    }
    /**
     * 「添加记忆段」的默认勾选：**只勾被编辑场景里已启用的那几条**，其余一律不勾。
     *
     * 记忆段的语义是「勾 = 该场景的记忆是否注入」，所以默认值取「用户已经让这个场景生效的那几条」——
     * 既不改变现状，也不会把没打算注入的记忆塞进档案。启用状态来自 `rules-list`（记忆 id 就是
     * 规则 id），因此纯客户端可算，不需要宿主配合。
     */
    function memDefaultPickIds(memories, rules, scene) {
      var enabled = {}
      var rows = Array.isArray(rules) ? rules : []
      rows.forEach(function (r) {
        if (!r || r.shadowed === true || r.enabled === false) return
        enabled[String(r.id)] = true
      })
      return sceneMemoriesOf(memories, scene)
        .filter(function (m) { return enabled[String(m && m.id)] === true })
        .map(function (m) { return String(m.id) })
    }
    /** 场景页卡片上的描述行：**只有描述**，数量（记忆条数 / 已配 N 台 MCP…）不进卡片。 */
    function sceneTileDesc(scene) {
      return clipText(scene && scene.description, SCENE_DESC_MAX)
    }

    /**
     * 回收站详情里「条目信息」那几行（用户 2026-10-18：「回收站的详细功能做的不够好，显示的内容
     * 不够全，例如场景没有显示勾选了什么，设置了什么」）。
     *
     * 数据来自 `trash-preview` 回传的 `manifest`（就是条目目录里那份 `manifest.json`），按域各取：
     *   · scenes —— 记录（显示名 / 备注 / 锁定）+ 档案四段勾了多少条 + 绑的提示词与工具表；
     *   · memories —— 属于哪个场景、形态（flat / bundle）、删除时间；
     *   · skills / presets / quick / agents —— 名字 + 删除时间（它们的"内容"就是文件本身）。
     *
     * 只报**有值的**：段未定义 = 该域不碰（不是"勾了 0 个"），两者不能混成一句话。
     */
    function manifestInfoRows(t, domain, manifest, skillRoots) {
      var rows = []
      var m = manifest && typeof manifest === 'object' ? manifest : null
      if (!m) return rows
      var deleted = m.deletedAt ? new Date(m.deletedAt).toLocaleString() : ''
      if (deleted) rows.push([t('trash.preview.field.deletedAt'), deleted])
      if (domain === 'memories') {
        // 自动记忆的副本：没有场景、不是 bundle，只多报一条属于自己的层。
        if (m.auto === true) {
          rows.push([t('trash.preview.field.auto'), t('trash.preview.yes')])
          rows.push([t('trash.preview.field.layer'), t('evo.layer.' + (m.autoLayer === 'global' ? 'global' : 'workspace'))])
          return rows
        }
        if (m.group !== undefined) rows.push([t('trash.preview.field.scene'), sceneLabel([], String(m.group || ''))])
        if (m.form) rows.push([t('trash.preview.field.form'), t('memory.form.' + (m.form === 'bundle' ? 'bundle' : 'flat'))])
        return rows
      }
      if (domain !== 'scenes') return rows
      var data = (m.data && typeof m.data === 'object') ? m.data : {}
      var rec = (data.record && typeof data.record === 'object') ? data.record : {}
      var arc = (data.archive && typeof data.archive === 'object') ? data.archive : {}
      if (rec.label) rows.push([t('trash.preview.field.label'), String(rec.label)])
      if (rec.description) rows.push([t('trash.preview.field.desc'), String(rec.description)])
      if (rec.locked === true) rows.push([t('trash.preview.field.locked'), t('trash.preview.yes')])
      // 档案四段：只有**段已定义**才报（undefined = 这个域不动，与"勾了 0 个"是两件事）。
      if (arc.mcp && typeof arc.mcp === 'object') {
        var servers = Object.keys(arc.mcp)
        // 工具级收窄：`'*'` 是整台，数组是指定工具 —— 明细放在同一格里，别让人以为只是"勾了几台"。
        var detail = servers.map(function (k) {
          var v = arc.mcp[k]
          return Array.isArray(v) ? k + '（' + v.length + '）' : k
        }).join('、')
        rows.push([t('trash.preview.field.mcp'), detail || t('trash.preview.none')])
      }
      if (Array.isArray(arc.skills)) {
        // 技能 id 是 `<rootKey>/<name>`，而 rootKey 对「手动添加的目录」是一串
        // `custom-<uuid前16位>`（用户 2026-10-18：「场景详细页的 custom-d38da02b873bdb5c
        // 是什么鬼」）。那一串只是磁盘上的去重键，对人没有意义 —— 详情里把根键换成人看的
        // 名字，查不到的（来源已被移除）就退回"名字 + 已移除来源"，不把 uuid 摆给人看。
        rows.push([t('trash.preview.field.skills'), arc.skills.map(function (id) {
          var s = String(id)
          var at = s.indexOf('/')
          if (at < 0) return s
          var rootKey = s.slice(0, at)
          var root = (skillRoots || []).filter(function (r) { return r.key === rootKey })[0]
          var rootName = root ? rootDisplayName(t, root) : (rootKey.indexOf('custom-') === 0 ? t('trash.preview.sourceGone') : rootKey)
          return rootName + ' / ' + s.slice(at + 1)
        }).join('、') || t('trash.preview.none')])
      }
      if (Array.isArray(arc.subagents)) rows.push([t('trash.preview.field.subagents'), arc.subagents.join('、') || t('trash.preview.none')])
      if (Array.isArray(arc.quickPrompts)) rows.push([t('trash.preview.field.quick'), arc.quickPrompts.join('、') || t('trash.preview.none')])
      if (arc.toolTablePreset) rows.push([t('trash.preview.field.toolTable'), String(arc.toolTablePreset)])
      if (rec.prompt) rows.push([t('trash.preview.field.prompt'), String(rec.prompt)])
      if (Array.isArray(data.memories)) rows.push([t('trash.preview.field.memories'), String(data.memories.length)])
      return rows
    }

    // ---------- 场景记忆页（场景 = scene-memory/ 下的一级目录；内容自动生效）----------
        //