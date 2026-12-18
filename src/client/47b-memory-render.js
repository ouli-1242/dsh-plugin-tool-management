// MemoryPage 续片：渲染前数据整理与记忆 CRUD 弹窗。
          // ── 渲染 ──
          var stats = data.stats || EMPTY_STATS
          // 场景段的截断 / 丢弃清单仍来自 rules-list 的 `sceneMemory`；注入预算的已用
          // 改由服务端 `auto.injectBytes` 给（见下方预算那段），这里不再自己算上限与已用。
          var memInfo = data.sceneMemory || EMPTY_MEMORY
          var droppedNames = React.useMemo(function () {
            return (memInfo.dropped || []).map(function (d) { return (d.scene ? d.scene + '/' : '') + d.name })
          }, [memInfo])
          var q = String(dq || '').toLowerCase()

          // 自主记忆的实况（三级开关 + 计数 + 当前工作区）。声明放在这里而不是卡片那一区：
          // 下面 `curWorkspace` / `view` 要读 `evo.status`，而 `var` 只提升声明不提升赋值 ——
          // 放到后面会让这两处拿到 `undefined`，`.status` 当场抛 TypeError，整页崩成空白。
          var evs = React.useState({ loading: true, status: null, entries: [], error: null })
          var evo = evs[0], setEvo = evs[1]
          // 当前对话的工作区：`evo.status.workspace` 已经有 hash 与显示名（与自主记忆同一份），
          // 记忆页用它把「这个项目」那张卡排最前，并给卡头一个可读的名字。
          var curWorkspace = (function () {
            var w = (evo.status && evo.status.workspace) || null
            var hash = String((w && w.hash) || '')
            if (hash === '') return null
            return { group: '_ws/' + hash, label: String(w.label || '') }
          })()
          // 分桶 / 过滤 / 排序只在数据或（防抖后的）搜索词、场景筛选变化时重算（实现与理由
          // 见组件上方的 `memoryView`）：开关、弹窗、编辑器输入这些重渲染不再重扫全表。
          var view = React.useMemo(function () { return memoryView(data, q, sceneFilter, curWorkspace, t) }, [data, q, sceneFilter, curWorkspace && curWorkspace.group, curWorkspace && curWorkspace.label])
          var buckets = view.buckets
          var sceneOptions = view.sceneOptions, sceneChoices = view.sceneChoices
          var createTargets = view.createTargets || { levels: [], workspace: [], scene: sceneChoices, kindOf: function () { return 'scene' } }
          // 「新建记忆」当前选中的层级：跟随 `editor.group` 反推，不另存一份状态 ——
          // 两份状态会在「打开编辑器时带进来一个 group」时打架（层级说全局、group 却是某场景）。
          var createKind = editor ? createTargets.kindOf(editor.group) : 'global'
          /** 切层级：把 `editor.group` 落到该档的第一个可用项。 */
          function onPickCreateLevel(kind) {
            if (!editor) return
            var next = editor.group
            if (kind === 'global') next = GLOBAL_SCENE
            else if (kind === 'workspace') next = (createTargets.workspace[0] || {}).value || ''
            else next = (createTargets.scene[0] || {}).value || ''
            setEditor(Object.assign({}, editor, { group: next }))
          }
          var visibleBuckets = view.visibleBuckets, hasAnyRule = view.hasAnyRule
          // 名称 = .md 文件名（单个路径段，不是路径）：用 segment 校验器，与宿主逐字对齐。
          // 中文等任意 Unicode 都合法（`站会流程` → `站会流程.md`）。
          // 未输入时不标红/不报「不合法」——一打开弹窗就飘红会让人以为中文名被拒；
          // 空值改由提交按钮的 disabled 兜住（见下方 disabled 表达式）。
          var editorNameInvalid = editor ? String(editor.name || '').trim() !== '' && !isValidSceneSegment(String(editor.name || '').trim()) : false
          var editorGroupInvalid = editor && editor.mode === 'create' ? String(editor.group || '').trim() !== '' && !isValidScenePath(String(editor.group || '').trim()) : false
          /** 页头「全部启用 / 全部停用」的作用集 = 当前筛选后可见的、可切换的记忆。 */
          var bulkRules = React.useMemo(function () {
            var list = []
            visibleBuckets.forEach(function (n) { list = list.concat(buckets[n].rules) })
            return list
          }, [visibleBuckets, buckets])
          var bulkIds = toggleableIds(bulkRules)
          var bulkAllOn = allMemoriesOn(bulkRules)
          // 卡内行的顺序（「启用的排前面」）：在页面这一层算一次。**不能**放进 renderSceneCard ——
          // 那是个普通函数、按可见场景数被调用，在里面调 Hooks 会破坏 Hooks 调用序。
          // 行的 key 仍来自规则自己（见 renderRuleRow），未动。
          // 定序表整页一张（key 带上桶名，跨场景不撞）：开关当场不重排，刷新或重进这页才重新置顶。
          var memoryRank = useRank()
          var rowsByBucket = React.useMemo(function () {
            var map = {}
            visibleBuckets.forEach(function (n) {
              map[n] = rankedFirst(memoryRank, function (r) { return n + '|' + String(r.id || r.name) }, buckets[n].rules, function (r) { return r.enabled !== false; })
            })
            return map
          }, [visibleBuckets, buckets])

          /**
           * bundle 记忆的附件标记：回形针 + 个数，挂在名称旁那枚体积后面
           * （用户 2026-10-16：「一个图标加一个数字就行，在 145 B 旁边」，同日又要求
           * 去边框降噪 —— 所以它是 `.dsm-qty` 弱色文字，不再是描边胶囊）。
           *
           * 数量是宿主在 rules-list 里补的（`r.attach`，口径与注入给模型的附件清单逐字一致）；
           * 0 个附件也显示，这样"哪些 bundle 是空壳"一眼可见。两种状态都能点，点了直接开编辑
           * 弹窗并**滚到附件区**（不然这颗标记就只是块装饰）。`r.attach` 缺失 = 宿主没读到这个
           * 目录（索引残留）→ 什么都不显示，不谎报 0。
           */
          function attachTag(r, shadowed) {
            if (r.form !== 'bundle' || !r.attach) return null
            var n = r.attach.count
            var names = r.attach.names || []
            var extra = n > names.length ? t('memory.attach.more', { count: n - names.length }) : ''
            var title = n === 0
              ? t('memory.attach.tip.empty')
              : t('memory.attach.tip', { count: n, size: fmtBytes(r.attach.bytes), names: names.join(t('memory.attach.sep')) + extra })
            return React.createElement('button', {
              type: 'button',
              className: 'dsm-qty',
              disabled: busy || shadowed || anyLocked,
              title: title,
              key: 'attach',
              'aria-label': title,
              onClick: function () { openEditor(r, true) },
            }, React.createElement(PaperclipIcon, { size: 11 }), String(n))
          }

          /** 名称旁那一串量值（体积 · 附件数）：中间点分隔，缺件自动跳过（一件时不留孤点）。 */
          function qtyBits() {
            var list = Array.prototype.slice.call(arguments).filter(Boolean)
            if (!list.length) return null
            var out = []
            list.forEach(function (node, i) {
              if (i) out.push(React.createElement('span', { key: 'sep' + i, className: 'dsm-qty-sep' }, '·'))
              out.push(node)
            })
            return out
          }

          /**
           * 行 2 里那个归属串：场景记忆显示场景名，工作区记忆显示**项目名**。
           *
           * 原来直接把 `r.group` 印出来，于是工作区记忆那一行写着 `_ws/8fce1e9335ad60c8` ——
           * `_ws` 是内部目录前缀、后面那串是哈希，两个都是实现细节，用户读不出这是哪个项目。
           * 场景名照旧（它就是用户自己起的名字），多级场景保留完整路径（`写作/禁用词` 有意义）。
           */
          function groupLabelOf(r) {
            var g = String((r && r.group) || '')
            if (g === '' || g === 'global') return ''
            if (g.indexOf('_ws/') === 0) {
              var hash = g.slice('_ws/'.length)
              var hit = (data.workspaces || []).filter(function (w) { return w && String(w.hash) === hash })[0]
              var label = hit ? String(hit.label || '') : ''
              if (label === '') label = String(r.workspaceLabel || '')
              return label
            }
            return g
          }
          function renderRuleRow(r, sceneActive) {
            var shadowed = r.shadowed === true
            // shadowed = 存在同名 bundle，本条 flat 不会被加载；与文件名是否 kebab-case 无关——
            // 记忆名就是 .md 文件名，中文名同样可以在本页编辑 / 删除。
            var enabled = r.enabled !== false
            // 单条停用（索引层开关）优先于场景状态：原来只有 已启用/被覆盖/场景未启用 三个分支，
            // 单条停用的记忆会被误显示为「已启用」。
            var statusKey = shadowed ? 'status.shadowed' : !enabled ? 'memory.status.off' : sceneActive === false ? 'memory.status.sceneOff' : 'status.enabled'
            // 灰=不进上下文但不是故障（被遮蔽 / 本条停用 / 场景没启用），绿=这条真的会注入。
            var statusTone = shadowed || !enabled || sceneActive === false ? 'muted' : 'ok'
            // 「需要处理」只剩「被覆盖」一种：它看着是开的、实际不注入，必须在行上说出来。
            // 「场景未启用」不再占行内标签（用户 2026-10-15 两条一起提的）：分组卡头已经写着
            // 「未启用」，逐行复述是噪音；更要紧的是它原先会把**行首那颗状态点整颗吃掉** ——
            // 在同一场景里启用一条记忆，点当场消失，看着像这一行坏了。现在点照常画
            //（灰 = 不进上下文），原因留在 title 上。
            var attention = shadowed
            // 行 2 元信息：正文摘要 + 多级分组路径。摘要与自主记忆行同一口径
            // （服务端压平后按 160 显示宽度截断），行宽不够时再由 CSS 省略。
            // 附件计数不在这一行了 —— 它挪到名称旁与体积并排（见 attachTag）。
            //
            // 体积（`145 B`）放在行 1 的名称旁：它是这一行的"量值"，跟名称一样是**扫读**时
            // 先看的，挤在元信息后面容易被挤掉。形态标签「bundle」也不画 —— 形态由附件计数
            // （`📎 N 个附件`）已经说清了。`memory.form.*` 两个键**仍然在用**（回收站/导出
            // 里按 `'memory.form.' + …` 计算取词），别顺手删掉。
            var attachNode = attachTag(r, shadowed)
            // 列表摘要用正文首行（`excerpt`）；旧数据没有这个字段时退回 `description`，
            // 否则升级后老记忆的行会突然只剩名称。
            var excerptText = r.excerpt || r.description || ''
            var metaBits = [
              excerptText ? React.createElement('span', { key: 'excerpt', className: 'dsm-listrow-meta-desc', title: excerptText }, excerptText) : null,
              groupLabelOf(r) ? React.createElement('span', { key: 'group', className: 'dsm-listrow-meta-info' }, groupLabelOf(r)) : null,
            ]
            // 名称旁那颗体积：纯量值、不可点，所以是 span；等宽数字免得整列右缘跟着抖。
            var sizeTag = typeof r.bytes === 'number'
              ? React.createElement('span', {
                key: 'size',
                className: 'dsm-qty',
                title: t('memory.size.tip', { size: fmtBytes(r.bytes) }),
              }, t('memory.size.tokens', { count: fmtTokensOfBytes(r.bytes) }))
              : null
            return React.createElement(ListRow, {
              key: r.id,
              // 会话作用域（0.21.2）：点 = **这一层**开不开（与开关同值）；「来源」只在开着时染色。
              // 全局层维持原来的状态词（场景里被关的那条仍说 sceneOff）。
              dots: attention ? [] : [(function () {
                var flag = scopeFlag('memory', String(r.id), enabled)
                var onHere = scopeIsSession() ? flag.value : statusKey === 'status.enabled'
                var titleKey = onHere ? 'status.enabled' : (scopeIsSession() ? 'memory.status.off' : statusKey)
                return React.createElement(StatusDot, { key: 'dot', tone: onHere ? 'ok' : 'idle', scoped: onHere && flag.scoped, title: t(titleKey) })
              })()],
              name: r.name,
              // 纯视图域的会话覆盖计数（0.21.2）：有几个对话单独拨过这一条记忆。
              // 与技能 / MCP 的真租约不同 —— 记忆没有要落地的运行态，文案因此分开。
              nameAfter: qtyBits(leaseTag({ t: t, domain: 'memory', key: String(r.id), runtime: false }), sizeTag, attachNode),
              tag: attention ? React.createElement(StatusTag, { tone: statusTone, text: t(statusKey) }) : null,
              meta: metaBits,
              extra: shadowed ? React.createElement('div', { className: 'dsm-rule-shadow-hint' }, t('memory.shadowed.hint')) : null,
              // 会话作用域（0.21.2）：会话层下这一格表示"本会话注入不注入它"；来源看行首那颗点。
              side: (function () {
                var flag = scopeFlag('memory', String(r.id), enabled)
                return React.createElement(Switch, { on: flag.value, scoped: flag.scoped, disabled: busy || shadowed || scopeWriteLocked(anyLocked), label: t('memory.enable') + ' ' + r.name, onClick: function () { toggleRule(r) } })
              })(),
              // 行内只留开关这一颗常驻控件（用户 2026-10-16：「记忆看起来很乱」→ 选定
              // 「编辑 / 删除收进 ⋯ 菜单」）：原先每行三颗、删除常年红描边，一屏六条就是
              // 六个红框。删除仍在菜单里用红字标出，但不再占行内的视觉重量。
              actions: [React.createElement(RowMenu, {
                key: 'menu',
                label: t('row.menu', { name: r.name }),
                items: [
                  // 「编辑」在锁定态**照常可点**（用户 2026-10-12：「场景锁定下改成子智能体、
                  // 提示词、记忆可以打开编辑页面，但是不能保存」）：只读地看一眼内容不该被锁挡住，
                  // 真正写盘的那一步（弹窗里的保存键）才置灰。其余会写盘的动作照旧置灰。
                  { key: 'edit', label: t('memory.edit'), disabled: busy || shadowed, onClick: function () { openEditor(r) } },
                  { key: 'delete', label: t('memory.delete'), danger: true, disabled: busy || shadowed || anyLocked, onClick: function () { setModal({ type: 'delete', rule: r }) } },
                  // 「全部关闭」放在最后（删除下面）：它是停机动作（用户 2026-11-06）。
                  ...(scopeLeaseCount('memory', String(r.id)) > 0 ? [{ key: 'stop', label: t('scope.unifiedClose'), danger: true, disabled: busy || scopeWriteLocked(anyLocked), onClick: function () { setModal({ type: 'stop', rule: r }) } }] : []),
                ],
              })],
            })
          }

          function renderSceneCard(name) {
            // 全局卡在搜索态可能被强行保留（里面还有自主记忆分节），此时桶不一定存在。
            var bucket = buckets[name] || { name: name, meta: null, rules: [] }
            var meta = bucket.meta || { name: name, count: 0, active: true, shared: false, label: null }
            var isShared = meta.shared === true
            var isOrphan = name === '' && !bucket.meta
            // 默认展开与否跟着「这个场景启没启」走（用户 2026-10-16）：没启用的场景一屏摊开
            // 只是噪音，启用的那条才要一眼能改。用户手动点过的那一格以手动为准（表里有值），
            // 没点过（undefined）才按状态给默认 —— 所以切换启用场景时，其余卡片自己收回去。
            var openFlag = collapsed['s:' + name]
            var baseOpen = openFlag === undefined ? meta.active === true : openFlag !== true
            var open = baseOpen || !!q
            // 卡内「全部启用 / 全部停用」的判据只算一次：同一份数组此前在这一行里被扫了五遍（两遍 allMemoriesOn
            // + 三遍 toggleableIds），每次重渲染都重来。
            var cardToggles = toggleableIds(bucket.rules)
            var cardAllOn = allMemoriesOn(bucket.rules)
            // 搜索命中后的行；空桶在搜索态下可能整卡不可见，但全局卡会因自主记忆分节被强行保留。
            var bucketRows = rowsByBucket[name] || []

            // 卡头的计数：`启用 / 总数`（与页头统计、技能页来源卡同一个读法）。
            var cardOn = bucket.rules.filter(function (r) { return r.enabled !== false }).length
            // 两种「不进上下文」要分开：游离记忆（没有归属场景）是**真问题**，用错误色；
            // 场景只是没启用是**正常状态**（同时只有一个场景在用），整块灰色置灰即可 ——
            // 此前两者共用一个红类，关着的场景一片红，读起来像出了错。
            var card = React.createElement('div', { key: 's:' + name, className: 'dsm-source' + (isOrphan ? ' dsm-rule-shadowed' : meta.active === false ? ' dsm-rule-off' : '') },
              React.createElement('div', { className: 'dsm-source-head' },
                React.createElement('button', { type: 'button', className: 'dsm-source-head-main dsm-source-head-stack', 'aria-expanded': open, onClick: function () { toggleCollapse('s:' + name, baseOpen) } },
                  React.createElement('span', { className: 'dsm-source-head-line' },
                    React.createElement('span', { className: 'dsm-source-title', title: sceneLabel(t, data.scenes, name) }, sceneLabel(t, data.scenes, name)),
                    React.createElement('span', { className: 'dsm-count dsm-count-tight' }, t('memory.scene.count', { on: cardOn, total: bucket.rules.length })),
                    isShared ? React.createElement('span', { className: 'dsm-tag dsm-tag-on' }, t('memory.scene.shared')) : null,

                    isOrphan ? React.createElement('span', { className: 'dsm-tag dsm-tag-off' }, t('memory.scene.orphan.tag')) : null,
                    meta.active === false ? React.createElement('span', { className: 'dsm-tag' }, t('memory.scene.off')) : null),
                  // 场景备注紧跟名称下面一行（用户 2026-10-16：「备注是显示在名称下面，就像图2一样」），
                  // 收着卡片时也照读 —— 它是"这是哪个场景"的一部分，不是展开后才有的细节。
                  // 挂在卡头左侧那一列里、不是整行之下：整行的话右侧按钮把它和名称隔开，读着像页脚。
                  isOrphan || !meta.description ? null : React.createElement('span', { className: 'dsm-source-desc' }, meta.description)),
                React.createElement('div', { className: 'dsm-source-actions' },
                  // 每个场景一张卡：卡内的「全部启用 / 全部停用」只作用于**这张卡里的**记忆
                  // —— 用户说的「记忆的不同场景都缺少全选清空」。
                  isOrphan || !bucketRows.length ? null : React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet dsm-btn-bulk', disabled: busy || scopeWriteLocked(anyLocked) || !cardToggles.length, onClick: function () { setMemories(cardToggles, !cardAllOn, 's:' + name) } }, bulkPair(cardAllOn ? t('bulk.disableAll') : t('bulk.enableAll'), cardAllOn ? t('bulk.enableAll') : t('bulk.disableAll'))),
                  // 卡内的「新建记忆」是写盘动作，锁定态必须置灰（用户 2026-10-12：
                  // 「场景锁定情况下新建记忆应该也是灰色的，不能点击」）—— 原先这里只看了 busy。
                  isOrphan ? null : React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: busy || anyLocked, onClick: function () { openCreate(name) } }, t('memory.scene.new')))),
              open ? React.createElement('div', { className: 'dsm-source-body' },
                isOrphan ? React.createElement('div', { className: 'dsm-source-note' }, t('memory.scene.orphan.hint')) : null,
                // 表头已随列表行两行制拆除（REDESIGN §3.4 没有表头行；tags 列并入行 2 元信息）。
                bucketRows.length
                  ? bucketRows.map(function (r) { return renderRuleRow(r, meta.active !== false) })
                  : React.createElement('div', { className: 'dsm-empty' }, t('memory.scene.empty'))) : null)
            // 这张卡里那颗批量按钮的撤销条贴在这张卡上方 —— 它只作用于这张卡里的记忆，而页头
            // 那颗的撤销条在搜索框下面（见 content）。撤销条跟着**触发它的按钮**走。
            return React.createElement(React.Fragment, { key: 's:' + name },
              undo && undo.scope === 's:' + name ? React.createElement(UndoBar, { key: 'undo', undo: undo, busy: busy, t: t, onUndo: undoMemories, onClose: dismissUndo }) : null,
              card)
          }

          // D14 导出：可导出的记忆 = 索引里的规则，排除被同名 bundle 遮蔽的 flat
          // （它们不会被加载，导出去只会让人以为能用）。key 用**记忆 id**：
          // 服务端按 id 在索引里查真实文件路径（bundle 型必须这么做，见 planMemoryExport）。
          var exportableRules = React.useMemo(function () {
            return (data.rules || []).filter(function (r) { return r.shadowed !== true })
          }, [data.rules])
          /** 导出条目：按**场景**分组（记忆页的分组维度就是场景），组内只有名称。 */
          function memoryExportItems() {
            var sceneMeta = {}
            ;(data.scenes || []).forEach(function (s) { sceneMeta[s.name] = s })
            return exportableRules.map(function (r) {
              var scene = sceneOf(r.group)
              var meta = sceneMeta[scene]
              var label = (meta && (meta.label || meta.name)) || scene || t('memory.scene.orphan')
              return { key: r.id, name: r.name, group: label }
            })
          }
          function submitExport(names, outDir) {
            setExportState({ busy: true, result: null })
            apiCall('bundle-export', { kind: 'memories', names: names, outDir: outDir }).then(function (res) {
              if (res && res.ok) setExportState({ busy: false, result: { ok: true, text: exportResultText(t, res) } })
              else setExportState({ busy: false, result: { ok: false, text: translateError(t, res) } })
            }).catch(function (e) { setExportState({ busy: false, result: { ok: false, text: errMsg(e) } }) })
          }

