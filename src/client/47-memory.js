        function MemoryPage() {
          var EMPTY_STATS = { total: 0, enabled: 0, scenes: 0 }
          var EMPTY_MEMORY = { usedBytes: 0, maxBytes: 0, truncated: false }
          var state = React.useState({
            loading: true, error: null,
            rules: [], scenes: [], activeMode: 'all',
            sceneMemory: EMPTY_MEMORY, stats: EMPTY_STATS,
            // 服务端的如实清单（扫描/读取被跳过的条目）—— 以前整份丢掉，用户只看到"少了一条"。
            warnings: [],
            // 工作区清单（`rules-list` 回）：名称与目录是否还在。首帧为空，取数后填。
            workspaces: [],
          })
          var data = state[0], setData = state[1]
          // 切走这一页 → 记忆编辑弹窗关窗时那份暂存作废（见 42-shared-ui.js 的 useFormDraftScope）。
          useFormDraftScope('mem:')
          var qs = React.useState('')
          // 场景锁定（v0.8）：任一场景锁定 = 五个域整体冻结；本页全部写控件禁用。
          var anyLocked = data.anyLocked === true
          // 场景内开关由档案定义：本页开关置灰，横幅说明"改动会同步写进该场景的档案"。
          // 与技能 / 子智能体 / MCP 页同源（都取列表响应的 `activeScene`）。
          var sceneName = data.activeScene || null
          var query = qs[0], setQuery = qs[1]
          // 过滤用防抖值（输入框仍绑 `query`）：本页的编辑器弹窗每敲一个字都会重渲染整页，
          // 不防抖就是"每个按键 + 每次重渲染"都重扫全表（视图重算见下方 useMemo）。
          var dq = useDebouncedValue(query)
          var sfs = React.useState('')
          var sceneFilter = sfs[0], setSceneFilter = sfs[1]
          var cs = React.useState({})
          var collapsed = cs[0], setCollapsed = cs[1]
          var ms = React.useState(null)
          var modal = ms[0], setModal = ms[1]
          var rs = React.useState(null)
          var result = rs[0], setResult = rs[1]
          var bs = React.useState(false)
          var busy = bs[0], setBusy = bs[1]
          var es = React.useState(null)
          var editor = es[0], setEditor = es[1]
          var ups = useUndoState()
          var undo = ups[0], setUndo = ups[1], dismissUndo = ups[2]
          var imps = React.useState('global')
          var importScene = imps[0], setImportScene = imps[1]
          // 新建场景弹窗与场景建/删已移至「场景」页（ScenesPage）。
          // D14：导出弹窗的状态（busy + 结果）。刻意不复用本页的 `result`：
          // 那个是页面级回执（会自动消失），导出结果只该出现在弹窗里。
          var exs = React.useState(null)
          var exportState = exs[0], setExportState = exs[1]
          // 「已存在同名记忆」确认弹窗的状态（用户 2026-10-14）：`{ name, finalName }` 或 null。
          // 撞名不再静默退号，先问一句；确认后才按 `finalName` 提交（见 submitCreate）。
          var dqs = React.useState(null)
          var dupAsk = dqs[0], setDupAsk = dqs[1]
          // bundle 附件的隐藏文件选择器；上限与服务端 MAX_ATTACH_ENTRY_BYTES 对齐。
          var attachRef = React.useRef(null)
          var ATTACH_MAX_MB = 8
          var ATTACH_MAX_BYTES = ATTACH_MAX_MB << 20
          // 从「N 个附件」标签进来的那一次，要把附件区滚进视野（否则那颗标签就只是块装饰：
          // 打开弹窗后还得自己往下找）。用回调 ref 会随每次 render 重跑 → 一打字就把页面拽回去，
          // 所以走 effect + 一次性标志，滚完立刻把标志清掉。
          var attachFieldRef = React.useRef(null)
          React.useEffect(function () {
            if (!editor || editor.focusAttach !== true) return
            var node = attachFieldRef.current
            if (node && typeof node.scrollIntoView === 'function') {
              try { node.scrollIntoView({ block: 'center' }) } catch (e) { /* 滚不动不影响使用 */ }
            }
            setEditor(function (prev) { return prev && prev.focusAttach ? Object.assign({}, prev, { focusAttach: false }) : prev })
          }, [editor])

          /** 场景名 = 分组路径的第一段（`web/frontend` 属于场景 `web`）。 */
          function sceneOf(group) {
            var s = String(group == null ? '' : group)
            var i = s.indexOf('/')
            return i >= 0 ? s.slice(0, i) : s
          }
          /** 存的是**有效状态**（true=收起），不是翻转旧值：默认收起的卡片旧值是 undefined，
           *  翻一下算出来还是 true，第一次点击看不出任何变化，要点第二下才展开（用户 2026-10-16 实测）。 */
          function toggleCollapse(key, open) {
            setCollapsed(function (prev) {
              var next = Object.assign({}, prev)
              next[key] = open
              return next
            })
          }

          // 本页订阅当前层（0.21.2）：逐条开关的生效值与来源都跟着层走。
          var scopeState = useScopeLayer()
          /** 取数用的会话 id：全局层传空串（= 服务端按全局口径算）。 */
          function scopeSessionId() { return scopeIsSession() ? scopeState.sessionId : '' }
          // 切层 / 进场景会连着发几次 rules-list；只认最后一次请求的结果 —— 否则先发后到的
          // 旧响应会把界面盖回上一层的数据，用户看到的是"切了层，列表还是旧的"。
          var refreshSeqRef = React.useRef(0)
          function refresh(silent) {
            var seq = ++refreshSeqRef.current
            if (!silent) setData(function (prev) { return Object.assign({}, prev, { loading: true, error: null }) })
            apiCall('rules-list', { sessionId: scopeSessionId() }).then(function (r) {
              if (seq !== refreshSeqRef.current) return
              if (r && r.ok) {
                // 合并式更新：只覆盖本页由 rules-list 驱动的字段，其余 state 键保持不变。
                // `anyLocked` / `activeScene` 必须一起合并 —— 它们此前**从没被写进 state**
                // （初始值里没有、这里也没搬），于是本页的写控件在场景锁定时根本没被禁用、
                // 两条横幅也永远不显示（2026-09-19 用户报的横幅问题，顺带修掉前者）。
                setData(function (prev) { return Object.assign({}, prev, {
                  loading: false, error: null,
                  rules: r.rules || [], scenes: r.scenes || [],
                  activeMode: r.activeMode === 'custom' ? 'custom' : 'all',
                  sceneMemory: r.sceneMemory || EMPTY_MEMORY,
                  stats: r.stats || EMPTY_STATS,
                  paths: r.paths || null,
                  warnings: Array.isArray(r.warnings) ? r.warnings : [],
                  anyLocked: r.anyLocked === true,
                  activeScene: r.activeScene || null,
                  // 工作区清单（名称 + 目录是否还在）。**必须一起合并**：漏了这一行，
                  // 服务端回得再对，界面拿到的仍是 `undefined` —— 表现是工作区那一档的
                  // 下拉里一个选项都没有，点了「工作区」看着像没反应。
                  workspaces: Array.isArray(r.workspaces) ? r.workspaces : [],
                }) })
              } else {
                setData(function (prev) { return Object.assign({}, prev, { loading: false, error: translateError(t, r), rules: [], scenes: [], activeMode: 'all', sceneMemory: EMPTY_MEMORY, stats: EMPTY_STATS, warnings: [] }) })
              }
            }).catch(function (e) {
              if (seq !== refreshSeqRef.current) return
              setData(function (prev) { return Object.assign({}, prev, { loading: false, error: errMsg(e), rules: [], scenes: [], activeMode: 'all', sceneMemory: EMPTY_MEMORY, stats: EMPTY_STATS, warnings: [] }) })
            })
          }
          // 切层要重取：逐条记忆的生效值由服务端按 `sessionId` 投影（见 refresh）。
          // 同一层里进 / 退场景、清覆盖也会改投影（场景记忆预览、activeScene）→ 修订号一起进依赖。
          React.useEffect(function () { refresh() }, [scopeState.sessionId, scopeState.revision])

          // 成功提示自动消失（2.6s）：浮层只是「刚做完什么」的短暂回执，不该长期占屏。
          // 错误（ok === false）不自动清理，一直留到下一次操作把它替换掉。
          React.useEffect(function () {
            if (!result || result.ok !== true) return undefined
            var timer = setTimeout(function () { setResult(null) }, 2600)
            return function () { clearTimeout(timer) }
          }, [result])

          // ── 启用场景开关已移至「场景」页（ScenesPage）──

          // ── 记忆 CRUD ──
          /**
           * 取回新建草稿，但**强制覆盖落点**。
           *
           * `closeEditor` 会把整个 editor（含 `group`）暂存下来，那是给「误关弹窗后接着写」用的。
           * 但落点是**这一次点击的意图**：从工作区卡点进来就必须落在工作区，不能被上次在场景卡
           * 里选过的 group 顶掉 —— 否则每个入口打开的都是同一个「上次的位置」。
           * 所以草稿只恢复名称 / 正文 / 形态这些内容字段，`group` 一律用本次传入值。
           */
          function draftForCreate(group) {
            var d = takeFormDraft('mem:create')
            var base = { mode: 'create', id: '', name: '', body: '', form: 'flat', path: '', error: null, files: [], attachments: [] }
            if (!d) return Object.assign(base, { group: group })
            return Object.assign(base, d, { mode: 'create', id: '', group: group })
          }

          function openCreate(sceneName) {
            /**
             * 默认落点 = 保留场景「全局」（`GLOBAL_SCENE`，与 48-slash.js 那份同名常量同值，
             * 服务端出处 `src/memories/constants.ts`）。
             *
             * 这里必须把"空"落成一个**具体名字**，不能留着 `''`：
             *   · 界面上 `''` 会被 `SourceSelect` 兜到第一项，看着是「全局」，但那是巧合；
             *   · `submitCreate` 的本地查重是按 `r.group` **精确比对**的，而全局桶里那些记忆
             *     的 `group` 是 `'global'` 而不是 `''` —— 留着空值就查不到，撞名要等到服务端
             *     才被拒（`error.rules.exists`），用户拿到的是报错而不是那颗确认弹窗。
             * 宿主侧两种写法等价（`rules-create` 自己把空 group 映射到 `global`），所以这里
             * 只是把它提前落定，不改变任何落盘结果。
             */
            setEditor(draftForCreate(sceneName || GLOBAL_SCENE))
            setModal({ type: 'editor' })
          }
          function openEditor(rule, focusAttach) {
            if (busy) return
            setBusy(true); setResult(null)
            var draftKey = 'mem:edit:' + rule.id
            apiCall('rules-read', { id: rule.id }).then(function (res) {
              setBusy(false)
              if (res && res.ok && res.rule) {
                var rd = res.rule
                // 30 秒内重开同一条：把刚才关掉的那份填回来（磁盘那份的内容已经读出来了，
                // 但用户改过的字段以草稿为准，未改的字段两种路径读到的是一样的）。
                var draft = takeFormDraft(draftKey)
                // focusAttach 是"打开就替你把文件框点开"的一次性指令，重放它会凭空弹一次文件选择框。
                if (draft) draft = Object.assign({}, draft, { focusAttach: false, error: null })
                setEditor(draft || { mode: 'edit', id: rd.id, group: rd.group, name: rd.name, body: rd.body || '', form: rd.form === 'bundle' ? 'bundle' : 'flat', path: rd.path || '', error: null, files: [], attachments: rd.attachments || [], focusAttach: focusAttach === true, stamp: res.stamp })
                setModal({ type: 'editor' })
              } else setResult({ ok: false, text: translateError(t, res) })
            }).catch(function (e) { setBusy(false); setResult({ ok: false, text: errMsg(e) }) })
          }
          // 关掉 ≠ 丢掉：只有这一条路存草稿（提交成功走 finishEditor，就地 setModal(null)）。
          function closeEditor() { if (editor) stashFormDraft(editor.mode === 'edit' ? 'mem:edit:' + editor.id : 'mem:create', editor); setModal(null) }
          // ── 导入记忆（.md / .zip；场景留空 = 保留场景「全局」）──
          function submitImport(files) {
            if (!files || !files.length) return
            setBusy(true)
            apiCall('rules-import', { scene: importScene, files: files }).then(function (res) {
              setBusy(false)
              if (res && res.ok) {
                setModal(null)
                var names = res.imported || [], skipped = res.skipped || []
                var text = names.length ? t('memory.result.imported', { count: names.length, names: names.join('、') }) : t('import.none')
                if (skipped.length) text += ' · ' + t('import.skipped', { items: skipped.map(function (s) { return s.name + '（' + s.reason + '）' }).join('；') })
                // 导入会为引用的目录名补出场景记录（宿主回传 scenes）——必须告诉用户，
                // 否则「我的场景列表怎么多了一个」就是静默造数据。
                if (res.scenes && res.scenes.length) text += ' · ' + t('memory.import.scenesCreated', { names: res.scenes.join('、') })
                setResult({ ok: true, text: text }); refresh(true)
              } else setResult({ ok: false, text: translateError(t, res) })
            }).catch(function (e) { setBusy(false); setResult({ ok: false, text: errMsg(e) }) })
          }

          // ── bundle 附件（只有 bundle 有目录可放；flat 是单文件）──
          // `fmtBytes` 在模块作用域（与 ImportModal 共用）—— 别再在这里声明一份。
          function pickAttach() { if (attachRef.current) attachRef.current.click() }
          function onAttachPicked(ev) {
            var picked = Array.prototype.slice.call((ev.target && ev.target.files) || [])
            if (ev.target) ev.target.value = '' // 允许连续选中同一个文件
            if (!picked.length) return
            Promise.all(picked.map(function (f) {
              return f.arrayBuffer().then(function (buf) {
                return { name: String(f.name || ''), size: buf.byteLength, data: bytesToBase64(buf) }
              })
            })).then(function (entries) {
              var tooBig = entries.filter(function (e) { return e.size > ATTACH_MAX_BYTES })
              var keep = entries.filter(function (e) { return e.size <= ATTACH_MAX_BYTES })
              setEditor(function (prev) {
                var next = Object.assign({}, prev, { files: (prev.files || []).concat(keep) })
                // 超限的当场拦下（服务端还会再拦一次），其余照常加入
                if (tooBig.length) next.error = t('memory.attach.tooLarge', { name: tooBig[0].name, limit: ATTACH_MAX_MB })
                return next
              })
            }).catch(function (e) { setEditor(function (prev) { return Object.assign({}, prev, { error: errMsg(e) }) }) })
          }
          function dropPending(index) {
            setEditor(function (prev) {
              var next = (prev.files || []).slice()
              next.splice(index, 1)
              return Object.assign({}, prev, { files: next })
            })
          }
          function removeAttachment(name) {
            if (busy || !editor) return
            setBusy(true)
            apiCall('rules-detach', { id: editor.id, name: name }).then(function (res) {
              setBusy(false)
              if (res && res.ok) setEditor(function (prev) { return Object.assign({}, prev, { attachments: res.attachments || [] }) })
              else setEditor(function (prev) { return Object.assign({}, prev, { error: translateError(t, res) }) })
            }).catch(function (e) { setBusy(false); setEditor(function (prev) { return Object.assign({}, prev, { error: errMsg(e) }) }) })
          }
          /** 附件与记忆本体分两步：先存记忆，再传附件；附件失败只如实报错，不回滚已保存的记忆。 */
          function flushAttachments(id, files) {
            if (!files || !files.length) return Promise.resolve({ ok: true, empty: true })
            return apiCall('rules-attach', { id: id, files: files.map(function (f) { return { path: f.name, data: f.data } }) })
          }

          // （场景档案与当前模式的功能已移至 ScenesPage——「场景」页）

          // （场景建/删也已移至 ScenesPage；场景启停开关同）
          // ── 记忆回收站（rules-remove 移入 / rules-restore 恢复 / rules-trash-remove 永久删除）──
          // 清单加载与恢复/永久删除/批量都在共享 TrashModal（42-shared-ui.js）内部完成；
          // 本页只管开关弹窗（`modal.type === 'trash'`）与写操作后的数据重读。
          function openTrash() { setModal({ type: 'trash' }) }
          // ── 单条记忆启停（索引层开关，不改文件；停用的记忆仍留在磁盘上）──
          function toggleRule(rule) {
            if (busy) return
            setBusy(true); setResult(null)
            // 会话作用域（0.21.2）：会话层只改"本会话注入不注入"，索引里那条记录不动。
            if (scopeIsSession()) {
              var nextOn = rule.enabled === false
              scopeWriteFlag('memory', String(rule.id), nextOn, function () { return { ok: true } })
                .then(function (res) {
                  setBusy(false)
                  if (res && res.ok) { setResult({ ok: true, text: nextOn ? t('done.enabled', { name: rule.name }) : t('done.disabled', { name: rule.name }) }); refresh(true) }
                  else setResult({ ok: false, text: translateError(t, res) })
                })
                .catch(function (e) { setBusy(false); setResult({ ok: false, text: errMsg(e) }) })
              return
            }
            apiCall('rules-toggle', { id: rule.id, enabled: rule.enabled === false }).then(function (res) {
              setBusy(false)
              // 回执动词表（REDESIGN §12.4）：两个方向各取字面量键，不合成三元选词。
              if (res && res.ok) { setResult({ ok: true, text: rule.enabled === false ? t('done.enabled', { name: rule.name }) : t('done.disabled', { name: rule.name }) }); refresh(true) }
              else setResult({ ok: false, text: translateError(t, res) })
            }).catch(function (e) { setBusy(false); setResult({ ok: false, text: errMsg(e) }) })
          }

          /**
           * 批量写 `rules[*].enabled`（记忆页页头、每个场景卡片共用的「全部启用 / 全部停用」）。
           *
           * 顺序提交而不是 Promise.all：宿主侧每次 toggle 都要重写索引文件，并发提交只是排队，
           * 徒增失败时的书写顺序；串行还能「失败即停」并如实报出中止位置。
           */
          /**
           * 批量启停记忆。`scope` 说明触发它的是哪一级按钮：`null` = 页头那颗（作用于当前筛选后
           * 的全部可见记忆），其它 = 某张场景卡的 key（`'s:' + 场景名`）。撤销条据此决定贴在哪里
           * —— 页头那颗的贴在搜索框下面，场景卡那颗的贴在那张卡上方。撤销条跟着**触发它的按钮**
           * 走，别让人回头找（用户裁定 2026-09-18）。
           */
          function setMemories(ids, on, scope) {
            var list = (ids || []).filter(function (id) { return !!id })
            if (!list.length) return
            // 操作前的开关：撤销要靠它逐条写回。传进来的这组本来就可能一半开一半关，
            // 所以不能只记「把 on 反过来」——那只在「原本全关」时才等价于撤销。
            var pre = list.map(function (id) { return { id: id, on: memoryOn(id) } }).filter(function (x) { return x.on !== on })
            setBusy(true); setResult(null)
            var done = 0
            var failed = null
            var chain = Promise.resolve()
            // 会话作用域（0.21.2）：会话层逐条写 `scope-set`，不碰索引 —— `rules-toggle` 改的是
            // 全局启停名单，用它承接批量按钮就是「本会话全关、别的对话一起被关了」（决策 10）。
            var writeOne = function (id, value) {
              return scopeIsSession()
                ? scopeWriteFlag('memory', String(id), value, function () { return { ok: true } }, { noLinkage: true })
                : apiCall('rules-toggle', { id: id, enabled: value, noLinkage: true })
            }
            list.forEach(function (id) {
              chain = chain.then(function () {
                if (failed) return null
                return writeOne(id, on).then(function (res) {
                  if (res && res.ok) done += 1
                  else failed = translateError(t, res)
                }).catch(function (e) { failed = errMsg(e) })
              })
            })
            chain.then(function () {
              setBusy(false)
              var action = t(on ? 'bulk.enabled' : 'bulk.disabled')
              // 成功那条用 `pre.length`（状态确实和目标不同的那些），不用 `done`（成功响应数）——
              // 选中一条本来就启用的记忆再启用一次，`done` 照样 +1，会和撤销条上的数字对不上。
              // 中止那条仍用 `done`：那时要答的是「已经写进去几条」，不是「本该改几条」。
              setResult(failed
                ? { ok: false, text: t('memory.bulk.partial', { action: action, count: done, error: failed }) }
                : { ok: true, text: t('bulk.done.memories', { action: action, count: pre.length, failed: 0 }) })
              // 全部成功、且确实改了东西才给撤销条（本来就在目标状态的条目不算）。
              if (!failed && pre.length) setUndo({
                text: t('undo.memories', {
                  action: action,
                  count: pre.length,
                  // `data.rules` 是刷新前那一帧的快照（= 操作前的值），加减本次改动数即操作后的启用数。
                  enabled: on ? enabledMemoryCount(data.rules) + pre.length : enabledMemoryCount(data.rules) - pre.length,
                }),
                items: pre,
                revert: function (item) { return writeOne(item.id, item.on) },
                scope: scope || null,
              })
              refresh(true)
            })
          }
          /** 一条记忆当前是否开启 —— 与行内 Switch 同一真相源（`rules[*].enabled`）。 */
          function memoryOn(id) {
            var rule = (data.rules || []).find(function (r) { return r.id === id })
            return !!(rule && rule.enabled !== false)
          }
          /** 撤销批量启停：按操作前的状态逐条写回。 */
          function undoMemories() {
            if (!undo) return
            var entry = undo
            setUndo(null); setBusy(true)
            runUndo(entry).then(function (failed) {
              setBusy(false)
              setResult(failed ? { ok: false, text: t('undo.failed', { count: failed }) } : { ok: true, text: t('undo.done') })
              refresh(true)
            })
          }
          /**
           * 页头「全部关闭」：把各会话 / 工作区 / 场景里单独开着的记忆一并停掉。
           * 只改全局索引停不到别的对话 —— 那些是各层自己的认领，得走全部关闭 op 清掉。
           */
          function stopAllMemories() {
            var keys = scopeLeaseKeys('memory')
            if (!keys.length) return
            setBusy(true); setResult(null)
            apiCall('scope-stop-now', { domain: 'memory', keys: keys }).then(function (res) {
              setBusy(false)
              if (res && res.ok === false) { setResult({ ok: false, text: translateError(t, res) }); return }
              if (res && res.warnings && res.warnings.length) { setResult({ ok: false, text: res.warnings.join('；') }); return }
              setResult({ ok: true, text: t('scope.stopAll.done', { count: keys.length }) })
              // 本地摘掉租约：页头按钮与行内「单独设置」徽章立刻消失，不重拉整层。
              scopeForgetLeases('memory', keys)
            }).catch(function (e) { setBusy(false); setResult({ ok: false, text: errMsg(e) }) })
          }
          /** 单条记忆的「全部关闭」：清掉各对话 / 工作区单独打开它的覆盖，全局启停不动。 */
          function stopOneMemory(rule) {
            var id = String(rule.id)
            setBusy(true); setResult(null)
            apiCall('scope-stop-now', { domain: 'memory', key: id }).then(function (res) {
              setBusy(false)
              if (res && res.ok === false) { setResult({ ok: false, text: translateError(t, res) }); return }
              setResult({ ok: true, text: t('scope.unifiedClose.viewDone', { name: rule.name || id }) })
              scopeForgetLeases('memory', [id])
            }).catch(function (e) { setBusy(false); setResult({ ok: false, text: errMsg(e) }) })
          }
          /** 可批量切换的记忆 = 非被同名 bundle 覆盖的（与行内 Switch 同一条件）。 */
          function toggleableIds(rules) {
            return (rules || []).filter(function (r) { return r.shadowed !== true }).map(function (r) { return String(r.id) })
          }
          /** 传进来的一组记忆是否全部开着（决定二合一按钮显示哪一个文案）。 */
          function allMemoriesOn(rules) {
            var rows = (rules || []).filter(function (r) { return r.shadowed !== true })
            return rows.length > 0 && rows.every(function (r) { return r.enabled !== false })
          }

          /** 记忆存好后统一收尾：上传附件 → 关弹窗 → 报结果（附件失败不回滚记忆）。 */
          function finishEditor(id, name, pending, successKey, attachedKey) {
            return flushAttachments(id, pending).then(function (att) {
              setBusy(false)
              setModal(null); setEditor(null)
              if (att && att.ok === false) setResult({ ok: false, text: t('memory.result.attachFailed', { error: translateError(t, att) }) })
              else if (pending.length) setResult({ ok: true, text: t(attachedKey, { name: name, count: pending.length }) })
              else setResult({ ok: true, text: t(successKey, { name: name }) })
              refresh(true)
            })
          }
          /**
           * 记忆页「新增」的提交（用户 2026-10-14 第二轮）：**先问一句，再退号**。
           *
           * 服务端 `rules-create` 撞名是直接拒绝的（`error.rules.exists`），原先界面把这句话
           * 原样摆出来、让用户自己回去改名。现在改成：本地先查一遍**同一组**里的记忆（记忆 id
           * 是 `<场景>/<名>`，所以判据只看同组，跨场景同名是合法的、不该拦），撞上了就弹一个
           * 小窗说明"已有同名"，确认后用 `测（1）` 建 —— 名字在这一刻定死，落盘的就是界面上
           * 写着的那个，不再有"看着叫甲、落盘叫乙"。
           *
           * 本地查重不替代服务端那道闸：期间别人（或模型工具）建了一条同名，提交仍会被拒，
           * 那时照旧如实报错 —— 这里只是把常见情形做顺手，不是替服务端下判断。
           */
          function submitCreate() {
            var typed = String(editor.name || '').trim()
            var group = String(editor.group || '').trim()
            var taken = {}
            ;(data.rules || []).forEach(function (r) { if (String(r.group || '') === group) taken[String(r.name)] = true })
            var finalName = uniqueName(typed, taken)
            if (finalName !== typed) { setDupAsk({ name: typed, finalName: finalName }); return }
            createMemory(typed)
          }
          /** 真正落盘那一步（名字已定）。`name` 来自 `submitCreate` 或确认弹窗。 */
          function createMemory(name) {
            var payload = {
              group: String(editor.group || '').trim(),
              name: name,
              body: editor.body || '',
              form: editor.form || 'flat',
            }
            var pending = editor.files || []
            setBusy(true)
            apiCall('rules-create', payload).then(function (res) {
              if (!res || !res.ok) {
                setBusy(false)
                setEditor(Object.assign({}, editor, { error: translateError(t, res) }))
                return null
              }
              var id = (res.rule && res.rule.id) || (payload.group ? payload.group + '/' + payload.name : payload.name)
              var doneName = (res.rule && (res.rule.id || res.rule.name)) || payload.name
              return finishEditor(id, doneName, pending, 'done.created', 'memory.result.createdAttached')
            }).catch(function (e) { setBusy(false); setEditor(Object.assign({}, editor, { error: errMsg(e) })) })
          }
          function submitUpdate(force) {
            var payload = {
              id: editor.id,
              name: String(editor.name || '').trim(),
              body: editor.body || '',
              form: editor.form || 'flat',
            }
            // 并发编辑判据：打开编辑器时读到的那份指纹。`force` = 用户明确选择覆盖。
            if (!force && editor.stamp) payload.expectedStamp = editor.stamp
            var pending = editor.files || []
            setBusy(true)
            apiCall('rules-update', payload).then(function (res) {
              if (!res || !res.ok) {
                setBusy(false)
                // 冲突不能只报一句错：文件在别处被改过，用户需要「重新加载 / 覆盖保存」两条出路。
                if (res && res.code === 'stale-write') setEditor(Object.assign({}, editor, { error: t('stale.write.conflict'), stale: true }))
                else setEditor(Object.assign({}, editor, { error: translateError(t, res) }))
                return null
              }
              var name = (res.rule && (res.rule.id || res.rule.name)) || payload.name
              return finishEditor(editor.id, name, pending, 'done.saved', 'memory.result.updatedAttached')
            }).catch(function (e) { setBusy(false); setEditor(Object.assign({}, editor, { error: errMsg(e) })) })
          }
          /** 冲突后的「重新加载」：丢掉本地改动，重读磁盘那一份（连同新指纹）。 */
          function reloadEditor() {
            if (!editor || editor.mode !== 'edit') return
            setBusy(true)
            apiCall('rules-read', { id: editor.id }).then(function (res) {
              setBusy(false)
              if (res && res.ok && res.rule) {
                var rd = res.rule
                setEditor({ mode: 'edit', id: rd.id, group: rd.group, name: rd.name, body: rd.body || '', form: rd.form === 'bundle' ? 'bundle' : 'flat', path: rd.path || '', error: null, files: [], attachments: rd.attachments || [], stamp: res.stamp })
              } else setResult({ ok: false, text: translateError(t, res) })
            }).catch(function (e) { setBusy(false); setResult({ ok: false, text: errMsg(e) }) })
          }
          function submitDelete(rule) {
            setBusy(true)
            apiCall('rules-remove', { id: rule.id }).then(function (res) {
              setBusy(false)
              if (res && res.ok) {
                setModal(null)
                setResult({ ok: true, text: t('memory.result.removed', { name: rule.name, trashId: res.trashId != null ? res.trashId : '' }) })
                refresh(true)
              } else setResult({ ok: false, text: translateError(t, res) })
            }).catch(function (e) { setBusy(false); setResult({ ok: false, text: errMsg(e) }) })
          }
