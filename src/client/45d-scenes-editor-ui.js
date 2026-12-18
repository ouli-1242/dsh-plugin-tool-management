// ScenesPage 续片：档案四组（MCP / 技能 / 子智能体 / 记忆）的读取与编辑弹窗。
          // ── 档案四组（MCP / 技能 / 子智能体 / 记忆）已并入场景编辑器（openEditor）──
          /**
           * 快捷提示词候选（只读 op，没填令牌也拿得到）。读不到就当没有：下拉仍给
           * 「当前启用的（保持现状）」这一项，只是切到「按场景勾选」时列表是空的。
           */
          function loadQuickOptions() {
            apiCall('quickprompt-list', {}).then(function (res) {
              setQuickOptions((res && res.ok && Array.isArray(res.prompts)) ? res.prompts : [])
            }).catch(function () { setQuickOptions([]) })
          }
          /**
           * 工具表方案下拉的数据源（C1）：只读调用（不带 `set:true`），
           * 所以没填令牌也能拿。读不到就当没有（下拉只剩「不绑定」+「出厂默认」）。
           */
          function loadToolTablePresets() {
            apiCall('tool-table', {}).then(function (tt) {
              setTtInfo({
                presets: (tt && tt.ok && Array.isArray(tt.presets)) ? tt.presets : [],
                factoryHiddenCount: (tt && tt.ok && Array.isArray(tt.defaultHidden)) ? tt.defaultHidden.length : 0,
              })
            }).catch(function () { setTtInfo({ presets: [], factoryHiddenCount: 0 }) })
          }
          /**
           * 工具表方案下拉的选项（C1）：不绑定（默认）→ 出厂默认 → 用户存过的方案。
           * 档案里绑的名字若已不在方案清单里（被删了 / 档案是从别的机器带来的），仍把它列出来
           * 并标「方案已不存在」—— 静默把用户存的值改成「不绑定」是替他做决定。
           */
          function toolTablePresetOptions() {
            var info = ttInfo || { presets: [], factoryHiddenCount: 0 }
            var current = String((sceneForm && sceneForm.toolTablePreset) || '')
            var opts = [{ value: '', label: t('scenes.field.toolTable.none') }, { value: 'factory-default', label: t('scenes.field.toolTable.factory', { count: info.factoryHiddenCount || 0 }) }]
            ;(info.presets || []).forEach(function (p) {
              opts.push({ value: p.name, label: p.name + ' · ' + t('scenes.field.toolTable.count', { count: (p.hidden || []).length }) })
            })
            if (current && current !== 'factory-default' && !opts.some(function (o) { return o.value === current })) {
              opts.push({ value: current, label: current + ' · ' + t('scenes.field.toolTable.missing') })
            }
            return opts
          }
          function modalSections() { return modal && modal.type === 'scene-editor' ? modal.sections : null }
          function setSections(sections) { if (modal && modal.type === 'scene-editor') setModal(Object.assign({}, modal, { sections: sections })) }
          function toggleMcpServer(server) {
            var sections = modalSections(); if (!sections) return
            var mcp = Object.assign({}, sections.mcp || {})
            if (mcp[server] !== undefined) delete mcp[server]
            else mcp[server] = '*'
            setSections(Object.assign({}, sections, { mcp: mcp }))
          }
          /**
           * 场景级 MCP 备注（v0.8.1）：该场景进入时覆盖全局备注、退出恢复。
           * 空值 = 删除该服务器的场景备注；mcpNotes 全空 → null（等同未定义，保存时不上报）。
           */
          function setMcpNote(server, value) {
            var sections = modalSections(); if (!sections) return
            var notes = Object.assign({}, sections.mcpNotes || {})
            var v = String(value == null ? '' : value).trim()
            if (v) notes[server] = v
            else delete notes[server]
            setSections(Object.assign({}, sections, { mcpNotes: Object.keys(notes).length ? notes : null }))
          }
          /**
           * 新加段一律**默认不勾选**（用户明确要求：MCP 工具集 / 技能集 / 子智能体绑定都不预勾）。
           *
           * 取 2026-09-13 前的「预勾当前运行时状态」是错的方向：用户点「添加」只是想开始配，
           * 不是想把自己现有的启用状态抄进档案。代价要讲清楚——勾选集语义是「勾 = 启用」，
           * 空段 = 全部停用（未定义段也是同一个意思，见 archive-engine 的四域同口径），
           * 所以「添加 MCP 工具集」当下就等价于「该场景下全部 MCP 停用」。段脚注原先把这句话
           * 印在每一段底下，2026-09-30 用户裁定撤掉（四段同屏时同一件事说了四遍）。
           */
          function emptyMcpPreset() { return {} }
          /** 全选：列出全部服务器（含未运行的）并各勾「全部工具」。 */
          function mcpSelectAll() {
            var all = {}
            ;(modal.inventory.mcpServers || []).forEach(function (server) { all[server.name] = '*' })
            setSections(Object.assign({}, modalSections(), { mcp: all }))
          }
          function mcpDrillSpec(value) {
            var sections = modalSections(); if (!sections) return
            var mcp = Object.assign({}, sections.mcp || {})
            mcp[modal.drill] = value
            setSections(Object.assign({}, sections, { mcp: mcp }))
          }
          /** 档案各段共用的段头动作（包装共享的 segActions，把 busy / 文案在这里补上）。 */
          function archiveSegActions(defined, addLabel, onAdd, onRemove, onAll, onClear, allChecked, extraBusy) {
            return segActions({
              defined: defined, busy: busy || extraBusy === true, addLabel: addLabel,
              selectAllLabel: t('bulk.selectAll'), clearLabel: t('bulk.unselectAll'), removeLabel: t('memory.archive.removeSection'),
              onAdd: onAdd, onRemove: onRemove, onAll: onAll, onClear: onClear, allChecked: allChecked,
            })
          }

          // ── 段 4：记忆（P5：单一真相源 = `rules[*].enabled`）────────────────────
          // 这个段**没有自己的「段定义」概念**：勾选状态**就是**记忆自身的 `enabled`，
          // 与记忆页同一个写入口（`rules-toggle`）。于是「记忆页开了 → 档案页显示开启」
          // 天然成立，不存在两套状态、也不需要双向同步代码。
          //
          // 已存在记忆的勾选**立即提交**（不等「保存」）：它是全局状态，不属于场景档案。
          // 本次新配的记忆是**草稿**，走另一条路 —— 存在 `modal.pendingMems` 里，点「创建 /
          // 保存」时才落盘（见 flushPendingMemories），所以两种时机的行为没有分叉。
          //
          // **只列被编辑场景自己的记忆**：保留场景 `global` 恒定注入（任何对话都生效），
          // 不需要在这里配置，列出来只会让人以为「不勾就不注入」。
          function sceneMemories(sceneName) {
            // inventory 未就位（弹窗刚开、清单在途）时按空清单算，组头动作点下去不会抛错。
            return sceneMemoriesOf((modal.inventory && modal.inventory.memories) || [], sceneName)
          }
          /** 「全选 / 全不选」作用的 id 集合 = 本场景的全部记忆。 */
          function allMemoryIds() {
            return sceneMemories(modal.name).map(function (m) { return String(m.id) })
          }
          /** 记忆是否开启 —— 直接读 `rules[*].enabled`（单一真相源）。 */
          function memoryEnabled(id) {
            var rule = (data.rules || []).find(function (r) { return r.id === id })
            return !!(rule && rule.enabled !== false)
          }
          function toggleMemory(id) {
            var next = !memoryEnabled(id)
            setBusy(true)
            apiCall('rules-toggle', { id: id, enabled: next }).then(function (res) {
              setBusy(false)
              if (res && res.ok) refresh(true)
              else setResult({ ok: false, text: translateError(t, res) })
            }).catch(function (e) { setBusy(false); setResult({ ok: false, text: errMsg(e) }) })
          }
          /** 全选 / 全不选：批量写 `enabled`。并发提交而非顺序 —— 服务端 `rules-toggle` 走写队列天然串行，所以并发不产生竞态；任一失败即如实报错。 */
          function setAllMemories(on) {
            var ids = allMemoryIds()
            if (!ids.length) return
            // 操作前的开关：撤销靠它逐条写回（这组本来就可能一半开一半关）。
            var pre = ids.map(function (id) { return { id: id, on: memoryEnabled(id) } }).filter(function (x) { return x.on !== on })
            setBusy(true)
            Promise.all(ids.map(function (id) { return apiCall('rules-toggle', { id: id, enabled: on }) }))
              .then(function () {
                setBusy(false)
                if (pre.length) setUndo({
                  text: t('undo.memories', {
                    action: t(on ? 'bulk.enabled' : 'bulk.disabled'),
                    count: pre.length,
                    // `data.rules` 是刷新前那一帧的快照（= 操作前的值），加减本次改动数即操作后的启用数。
                    enabled: on ? enabledMemoryCount(data.rules) + pre.length : enabledMemoryCount(data.rules) - pre.length,
                  }),
                  items: pre,
                  revert: function (item) { return apiCall('rules-toggle', { id: item.id, enabled: item.on }) },
                })
                refresh(true)
              })
              .catch(function (e) { setBusy(false); setResult({ ok: false, text: errMsg(e) }) })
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
           * 编辑器四组共用的组块（REDESIGN §6.2）：组头（标题 + 计数 + 动作）+ 筛选行 + 滚动体。
           * 容器用 --dsw-alias-bg-layer-1 底色 + 1px border-l2 圆角块分层
           * （.dsm-editor-group，描边是 2026-10-12 补的：浅色主题下 layer-1 与弹窗的
           * layer-2 同为白，单靠底色层次四组会融成一片、失去分块）。
           *
           * `hideFilter` = 未建段时不画那一行筛选框：段里一条都没有，筛选框筛不出任何东西，
           * 但它照旧占 30px + 4px 间距 —— 四组 2×2 就是 136px，正好是清单体从 144 涨到 176
           * 抠不出来的那部分（2026-10-12 重排）。
           */
          function editorGroupNode(opts) {
            return React.createElement('div', { className: 'dsm-editor-group' },
              React.createElement('div', { className: 'dsm-editor-group-head' },
                React.createElement('span', { className: 'dsm-editor-group-title' }, opts.title),
                React.createElement('span', { className: 'dsm-editor-group-count' }, opts.count),
                React.createElement('div', { className: 'dsm-editor-group-actions' }, opts.actions || null)),
              React.createElement('div', { className: 'dsm-editor-group-body' },
                opts.hideFilter ? null : segFilter(opts.query, opts.onQuery, opts.queryPlaceholder),
                opts.body))
          }
          /**
           * 组 4：记忆集。两段内容拼在一张清单里：
           *   · 已存在的记忆 —— 勾选**立即提交**（P5：单一真相源 = `rules[*].enabled`，不随「保存」落盘）；
           *   · 本次新配的草稿 —— 只存在于编辑器里，随「创建 / 保存」一起落盘（`pendingMems`）。
           */
          /**
           * 附件标记（回形针 + 个数）。两种来源同一副长相：已落盘的真记忆读宿主在
           * `rules-list` 里补的 `attach` 摘要，本次新配的草稿读弹窗攒下的 `files` ——
           * 不标出来，「勾这条会把参考资料一起带进场景」这件事在行上完全看不出来。
           */
          function attachMark(count, bytes) {
            if (!count) return null
            return React.createElement('span', {
              className: 'dsm-tag dsm-tag-attach',
              title: t('scenes.mem.attach.tip', { count: count, size: fmtBytes(bytes || 0) }),
            }, React.createElement(PaperclipIcon, { size: 11 }), String(count))
          }
          function memoriesGroup() {
            var inv = modal.inventory || { memories: [] }
            var own = sceneMemoriesOf(inv.memories, modal.name || '')
            var q = String(modal.memQuery || '').trim().toLowerCase()
            var items = checkedFirst('memories', q ? own.filter(function (m) {
              return String(m.name).toLowerCase().indexOf(q) >= 0
                // 与记忆页同一口径：搜索命中正文首行（`excerpt`），旧数据退回 description。
                || String(m.excerpt || m.description || '').toLowerCase().indexOf(q) >= 0
            }) : own, function (m) { return String(m.id) }, function (m) { return memoryEnabled(String(m.id)) })
            var enabledCount = own.filter(function (m) { return memoryEnabled(String(m.id)) }).length
            // 草稿**另算一栏**（`· N 条待创建`），不并进 `x/y 已勾选`：那一栏是「全选 / 全不选」
            // 的作用面（它只认已存在的记忆），并进去就会出现"写着 5/5、全选却只勾了 3 条"。
            // 两栏各说各的：前者 = 这个场景现在有几条、开着几条；后者 = 我这次还配了几条。
            var pending = modal.pendingMems || []
            // 本次编辑里攒下的记忆草稿（还没落盘，两种时机都有）。它们：
            //   · 勾选框照常可用 —— 勾 = 落盘时直接开启，与下面那些真记忆同一语义（新草稿默认勾上）；
            //   · 「编辑」回填草稿，「移除」撤掉草稿；
            //   · 行首标「待创建」，免得跟真的记忆混成一片（标签的 title 补两句非显然的话：
            //     落点取点「创建」那一刻的场景名、勾选的含义）。
            // 草稿行**不受筛选框影响**：它是"我这次配了什么"的台账，被搜索词筛掉只会让人以为它没了。
            var rows = pending.map(function (m, i) {
              return RowSelect({
                disabled: busy,
                key: 'pending:' + i,
                checked: m.enabled === true,
                name: m.name,
                desc: m.description ? clipText(m.description, MEM_DESC_MAX) : null,
                descTitle: m.description || null,
                // 单行：与下面的真记忆同一形状（用户 2026-11-06）。
                compact: true,
                meta: React.createElement(React.Fragment, null,
                  React.createElement('span', { className: 'dsm-tag', title: t('scenes.mem.pendingTagTitle') }, t('scenes.mem.pendingTag')),
                  attachMark((m.files || []).length, (m.files || []).reduce(function (sum, f) { return sum + Number(f.size || 0) }, 0))),
                actions: [
                  // 编辑与移除都收进 ⋯（用户 2026-10-16 第三轮）：这一列的行本来就是"勾或不勾"，
                  // 两颗按钮把名称与描述挤没；移除在菜单里是红字。
                  // 「移除」撤的只是本次编辑里攒下的草稿，不写盘。
                  React.createElement(RowMenu, {
                    key: 'menu',
                    label: t('row.menu', { name: m.name }),
                    items: [
                      { key: 'edit', label: t('memory.edit'), disabled: busy, onClick: function () { openMemoryEdit(i) } },
                      { key: 'rm', label: t('scenes.mem.removePending'), danger: true, disabled: busy, onClick: function () { dropPendingMemory(i) } },
                    ],
                  }),
                ],
                onChange: function () { togglePendingMemory(i) },
              })
            }).concat(items.map(function (m) {
              // 记忆正文首行由服务端以 `excerpt` 给出（`description` 是另一份独立维护的说明）；
              // 旧数据没有 `excerpt` 时才退回 description。
              var desc = m.excerpt || m.description || ''
              return RowSelect({
                disabled: busy,
                key: m.id,
                checked: memoryEnabled(String(m.id)),
                name: m.name,
                // 记忆描述是自由正文的首行，可能很长：截断到 MEM_DESC_MAX，全文放 title。
                desc: desc ? clipText(desc, MEM_DESC_MAX) : null,
                descTitle: desc || null,
                // 单行：描述排在名字右边（用户 2026-11-06）。
                compact: true,
                // 带附件的 bundle 记忆标一枚回形针 + 个数（见 attachMark）。
                meta: attachMark(m.attach && m.attach.count, m.attach && m.attach.bytes),
                onChange: function () { toggleMemory(String(m.id)) },
              })
            }))
            return editorGroupNode({
              title: t('memory.archive.memories'),
              count: t('scenes.seg.checked', { checked: enabledCount, total: own.length })
                + (pending.length ? ' · ' + t('scenes.mem.pending', { count: pending.length }) : ''),
              // 「创建」排在最前（用户 2026-10-14：在全选左边），点开的是记忆页那个「新建记忆」
              // 弹窗（少了场景选择器，见 memoryCreateNode）。其余三个组没有这颗 —— 它们的条目
              // 来自磁盘扫描（服务器 / 技能 / 人设），不在这里现造。
              actions: [memoryCreateButton()].concat(segActions({
                defined: true, busy: busy,
                selectAllLabel: t('bulk.selectAll'), clearLabel: t('bulk.unselectAll'),
                onAll: function () { setAllMemories(true) },
                onClear: function () { setAllMemories(false) },
                allChecked: own.length > 0 && enabledCount === own.length,
              })),
              query: modal.memQuery,
              onQuery: function (v) { setModal(Object.assign({}, modal, { memQuery: v })) },
              queryPlaceholder: t('scenes.mem.search'),
              body: rows.length
                ? React.createElement('div', null, rows)
                : React.createElement('div', { className: 'dsm-pick-empty' }, q ? t('scenes.mem.noMatch') : t('scenes.mem.emptyScene')),
            })
          }
          /*
           * 记忆集组头的「创建」（用户 2026-10-14）：套用记忆页那个「新建记忆」弹窗，**只少了
           * 场景选择器** —— 场景由编辑器上下文定死，以只读一行显示。
           *
           * 与其余三组同一条模型：**弹窗里建出来的都只是草稿**，存在 `modal.pendingMems` 里，
           * 点「创建 / 保存」那一刻才真正落盘（`flushPendingMemories`）。创建态如此，
           * 编辑态也一样（用户 2026-10-14：「已经存在的场景，本次创建记忆应该也能编辑、移除，
           * 也是未创建的记录」）—— 于是两种时机只有**落点**不同，行为不再分叉：草稿行一律
           * 可勾选、可编辑、可移除。
           *
           * 落盘仍走记忆页那两个宿主 op（`rules-create` + `rules-attach`）。一处刻意的偏离：
           * 服务端新建记忆默认 `enabled: false`（`ops/memory.ts` 的 P5 口径，记忆页照此），
           * 而这里的草稿**默认勾选**（用户 2026-10-14 裁定）—— 在这个场景里新建记忆本就是为了
           * 让它生效，落盘时按勾选补一次 `rules-toggle`；记忆页那条路径不受影响。
           *
           * 落点：编辑态 = 场景名；创建态 = 左边**正在填**的场景名（没填或非法就没有落点，
           * 入口置灰）。草稿**不记场景名** —— 落点统一取点「创建」那一刻的名字，所以中途改名
           * 不会把早先那条留在旧名字下，也不会各落一半。场景名此刻还只是表单里的一个字串，
           * 把它抄进草稿只会抄出一个马上过期的副本；代价是草稿行上不能写场景名（写了改名后
           * 就是假话），这件事由「待创建」标签的 title 说清。
           */
          /** 这次新建的记忆落到哪个场景：编辑态是场景名，创建态是表单里正在填的那个名字。 */
          function memoryCreateTarget() {
            if (!modal || modal.type !== 'scene-editor') return ''
            return modal.name != null ? String(modal.name) : String(sceneForm.name || '').trim()
          }
          function memoryCreateReady() {
            if (!modal || modal.type !== 'scene-editor') return false
            if (modal.name != null) return true
            return isValidSceneSegment(String(sceneForm.name || '').trim())
          }
          function openMemoryCreate() {
            if (!memoryCreateReady()) return
            // 30 秒内重开：把刚才误关掉的那份填回来（与记忆页 / 技能页同一套，见
            // 42-shared-ui.js 的 stashFormDraft）。只认"新建"那一槽。
            var draft = takeFormDraft(memNewDraftKey(false))
            // `editing` = 这一窗改的是第几条草稿；null = 新建一条。
            setMemNew(draft
              ? Object.assign({}, draft, { editing: null, error: null })
              : { editing: null, name: '', body: '', form: 'flat', files: [], error: null })
          }
          /** 改一条待创建的记忆：草稿回填进弹窗，保存时**替换**原来那条，而不是又添一条。 */
          function openMemoryEdit(index) {
            if (!modal || modal.type !== 'scene-editor') return
            var m = (modal.pendingMems || [])[index]
            if (!m) return
            // 同一份草稿被误关掉：30 秒内重开填回改了一半的内容。索引会随「删掉别的草稿」
            // 漂移，所以连**目标名**一起核对 —— 只认索引与名字都对得上的那一份，否则宁可
            // 从 `pendingMems` 重读，也不能把 A 改了一半的内容塞进 B 的弹窗里。
            var draft = takeFormDraft(memNewDraftKey(true))
            var restore = draft && draft.editing === index && draft.linkedName === m.name ? draft : null
            setMemNew(restore
              ? Object.assign({}, restore, { editing: index, error: null })
              : {
                editing: index, name: m.name, body: m.body || '',
                form: m.form || 'flat', files: (m.files || []).slice(), error: null,
              })
          }
          /** 撤掉一条还没落盘的记忆草稿。 */
          function dropPendingMemory(index) {
            if (!modal || modal.type !== 'scene-editor') return
            var next = (modal.pendingMems || []).slice()
            next.splice(index, 1)
            setModal(Object.assign({}, modal, { pendingMems: next }))
          }
          /**
           * 勾 / 取消勾一条待创建的记忆。语义与记忆页、本组其余行**完全一致**（勾 = 启用），
           * 只是生效时刻晚一步：服务端新建记忆默认不开启（`ops/memory.ts`），所以落盘时
           * create 之后要显式补一次 `rules-toggle`（见 flushPendingMemories）。
           */
          function togglePendingMemory(index) {
            if (!modal || modal.type !== 'scene-editor') return
            var next = (modal.pendingMems || []).slice()
            if (!next[index]) return
            next[index] = Object.assign({}, next[index], { enabled: next[index].enabled !== true })
            setModal(Object.assign({}, modal, { pendingMems: next }))
          }
          function pickMemAttach() { if (memAttachRef.current) memAttachRef.current.click() }
          function onMemAttachPicked(ev) {
            var picked = Array.prototype.slice.call((ev.target && ev.target.files) || [])
            if (ev.target) ev.target.value = '' // 允许连续选中同一个文件
            if (!picked.length) return
            Promise.all(picked.map(function (f) {
              return f.arrayBuffer().then(function (buf) {
                return { name: String(f.name || ''), size: buf.byteLength, data: bytesToBase64(buf) }
              })
            })).then(function (entries) {
              var tooBig = entries.filter(function (e) { return e.size > MEM_ATTACH_MAX_BYTES })
              var keep = entries.filter(function (e) { return e.size <= MEM_ATTACH_MAX_BYTES })
              setMemNew(function (prev) {
                if (!prev) return prev
                var next = Object.assign({}, prev, { files: (prev.files || []).concat(keep) })
                // 超限的当场拦下（服务端还会再拦一次），其余照常加入。
                if (tooBig.length) next.error = t('memory.attach.tooLarge', { name: tooBig[0].name, limit: MEM_ATTACH_MAX_MB })
                return next
              })
            }).catch(function (e) { setMemNew(function (prev) { return prev ? Object.assign({}, prev, { error: errMsg(e) }) : prev }) })
          }
          function dropMemPending(index) {
            setMemNew(function (prev) {
              if (!prev) return prev
              var next = (prev.files || []).slice()
              next.splice(index, 1)
              return Object.assign({}, prev, { files: next })
            })
          }
          /**
           * 名称去重：`测` 已被占用就退成 `测（1）`，再撞就 `测（2）`……
           *
           * 判据是**会落盘的那一套名字** = 本场景已有的记忆 + 本次已攒下的其它草稿。
           * 服务端 `rules-create` 撞名是直接拒绝的（`error.rules.exists`），所以这一步的作用是
           * 让「配两条同名」能正常落盘，而不是报个错让用户自己回去改名（用户 2026-10-14 要求）。
           *
           * `skipIndex` 跳过正在编辑的那条草稿：不跳的话改一次名就会把自己也算成占用者，
           * 于是每保存一次名字就往后挪一位。
           *
           * 退号本身走共享的 `uniqueName`（42-shared-ui.js，八个入口同一套）；这里只负责
           * 把"占用者"凑出来 —— 各域的判据不同，凑法也就留在各域。
           */
          function uniqueMemoryName(raw, skipIndex) {
            var taken = {}
            sceneMemories(modal.name).forEach(function (m) { taken[String(m.name)] = true })
            ;(modal.pendingMems || []).forEach(function (m, i) { if (i !== skipIndex) taken[String(m.name)] = true })
            return uniqueName(raw, taken)
          }
          /**
           * 弹窗的提交动作：**先问一句再退号**（用户 2026-10-14 第二轮）。
           *
           * 原来这里静默退号 —— 输入框里写着「测」，草稿行上却是「测（1）」。现在撞名先弹一个
           * 小窗说明，确认后才按 `测（1）` 攒草稿。落盘仍然是点「创建 / 保存」那一刻
           * （见 flushPendingMemories）：这里一个请求都不发。
           */
          function submitMemoryCreate() {
            if (!memNew || !modal || modal.type !== 'scene-editor') return
            var typed = String(memNew.name || '').trim()
            var finalName = uniqueMemoryName(typed, memNew.editing != null ? memNew.editing : null)
            if (finalName !== typed) { setMemDupAsk({ name: typed, finalName: finalName }); return }
            stageMemoryDraft(typed)
          }
          /**
           * 把草稿写回 `modal.pendingMems`（新增一条，或**替换**被编辑的那条）。`name` 已定。
           *
           * 写的是草稿的**拷贝**：弹窗一关 `memNew` 就归 null，不能再引用它。
           */
          function stageMemoryDraft(name) {
            if (!memNew || !modal || modal.type !== 'scene-editor') return
            var list = (modal.pendingMems || []).slice()
            var editing = memNew.editing != null && list[memNew.editing] ? memNew.editing : null
            var draft = {
              name: name,
              body: memNew.body || '',
              form: memNew.form || 'flat',
              files: (memNew.files || []).slice(),
              // 新草稿默认勾选（用户 2026-10-14 裁定：这个场景里新建的记忆就是要它生效）；
              // 勾选本身住在**行上**（编辑弹窗里没有这一栏，与记忆页的新建弹窗一致），
              // 所以改草稿时原样保留它，别让一次改名顺手抹掉「建好后开启」的意图。
              enabled: editing != null ? list[editing].enabled === true : true,
            }
            if (editing != null) list[editing] = draft
            else list.push(draft)
            setModal(Object.assign({}, modal, { pendingMems: list }))
            setMemNew(null)
          }
          /** 组头那颗「创建」：创建态且场景名还没填/非法时置灰，title 说清差什么。 */
          function memoryCreateButton() {
            var ready = memoryCreateReady()
            return React.createElement('button', {
              key: 'memnew', type: 'button', className: 'dsm-btn dsm-btn-quiet',
              disabled: busy || !ready,
              title: ready ? '' : t('scenes.mem.createNeedScene'),
              onClick: openMemoryCreate,
            }, t('memory.btn.create'))
          }
          /**
           * 把攒下的记忆草稿真正落盘 —— 排在场景本体（与档案）之后，因为 `rules-create` 要求
           * 目标场景**已存在**。两种时机共用这一条：创建态是"场景刚建出来"，编辑态是"场景已改完"。
           * 某一条失败不回滚场景、也不影响同批其余条目，逐条如实报出名字与原因。
           */
          function flushPendingMemories(name, isEdit, sceneRes, archiveRes) {
            var pending = (modal && modal.pendingMems) || []
            if (!pending.length) { finishSceneEditor(name, isEdit, sceneRes, archiveRes, null); return }
            setBusy(true)
            var created = 0
            // 两个失败桶分开：`failed` = 这条记忆压根没建出来；`incomplete` = 建出来了，但
            // 后续两步（开启 / 传附件）有一处没做成。混成一个桶就会谎报 —— 后者文件是存在的。
            var failed = []
            var incomplete = []
            var chain = Promise.resolve()
            pending.forEach(function (m) {
              chain = chain.then(function () {
                return apiCall('rules-create', { group: name, name: m.name, body: m.body, form: m.form }).then(function (res) {
                  if (!res || !res.ok) { failed.push(m.name + '（' + translateError(t, res) + '）'); return null }
                  created += 1
                  var id = (res.rule && res.rule.id) || (name + '/' + m.name)
                  var post = []
                  // 勾选 = 建好后直接开启（服务端新建记忆默认不开启）。
                  if (m.enabled === true) post.push(apiCall('rules-toggle', { id: id, enabled: true }).then(function (tg) {
                    if (!tg || !tg.ok) incomplete.push(m.name + '（' + translateError(t, tg) + '）')
                  }, function (e) { incomplete.push(m.name + '（' + errMsg(e) + '）') }))
                  if ((m.files || []).length) post.push(apiCall('rules-attach', { id: id, files: m.files.map(function (f) { return { path: f.name, data: f.data } }) }).then(function (att) {
                    if (att && att.ok === false) incomplete.push(m.name + '（' + translateError(t, att) + '）')
                  }, function (e) { incomplete.push(m.name + '（' + errMsg(e) + '）') }))
                  // 两个 onRejected 都就地收下错误：漏出去会被外层 catch 记成"没建出来"，
                  // 而那时记忆其实已经在磁盘上了。
                  return post.length ? Promise.all(post) : null
                }).catch(function (e) { failed.push(m.name + '（' + errMsg(e) + '）') })
              })
            })
            chain.then(function () {
              setBusy(false)
              finishSceneEditor(name, isEdit, sceneRes, archiveRes, { created: created, failed: failed, incomplete: incomplete })
            })
          }
          /**
           * 「新建记忆」弹窗本体。字段与记忆页逐项一致（名称 / 正文 / 形态 + bundle 附件），
           * 场景一栏改成只读展示 —— 这正是「套用记忆页的新建，但不需要选择场景」。
           */
          function memoryCreateNode() {
            if (!memNew || !modal || modal.type !== 'scene-editor') return null
            var nameInvalid = String(memNew.name || '').trim() !== '' && !isValidSceneSegment(String(memNew.name || '').trim())
            var target = memoryCreateTarget()
            // 撞名改由提交时的确认窗处理（`DupNameDialog`）：输入框下面那行"保存会记为「X」"
            // 是它的**预告版**，用户 2026-10-14 裁定啰嗦，删掉 —— 真撞上了才弹窗问一句。
            // 改草稿时标题与主按钮换成「编辑 / 保存」那一套（与记忆页同词条）——否则同一个弹窗
            // 在"新建"和"改一条已存在的东西"两种语义下长得一模一样，用户分不清点下去会加一条还是改一条。
            var editing = memNew.editing != null
            // 关掉 ≠ 丢掉（与记忆页的 closeEditor 同一条口径）：只有误关这条路进暂存 ——
            // 提交成功走 stageMemoryDraft，它不经过 onClose，所以不会存下一份已经用掉的草稿。
            // 编辑态额外记 `linkedName`：`editing` 是数组下标，期间删掉别的草稿就会漂移，
            // 取回时两个都对得上才认（见 openMemoryEdit）。
            var closeMemoryCreate = function () {
              var pending = (modal.pendingMems || [])[memNew.editing]
              stashFormDraft(memNewDraftKey(editing), {
                editing: editing ? memNew.editing : null,
                linkedName: editing && pending ? pending.name : null,
                name: memNew.name || '', body: memNew.body || '',
                form: memNew.form || 'flat', files: (memNew.files || []).slice(),
              })
              setMemNew(null)
            }
            return React.createElement(Modal, { key: 'memnew', className: 'dsm-modal-compact', title: editing ? t('memory.edit.title') : t('memory.create.title'), closeLabel: t('btn.close'), onClose: closeMemoryCreate },
              React.createElement('div', { className: 'dsm-form' },
                React.createElement('label', { className: 'dsm-field' },
                  React.createElement('span', { className: 'dsm-label' }, t('memory.field.group')),
                  // 只读一行：场景由上下文决定，不给选择器，也不加说明（用户 2026-10-14 裁定
                  // 撤掉那句「记忆归属于当前编辑的场景」—— 灰掉的框里写着场景名，本身就是答案）。
                  React.createElement('input', { className: 'dsm-control', value: sceneLabel(t, data.scenes, target), disabled: true, onChange: function () {} })),
                React.createElement('label', { className: 'dsm-field' },
                  React.createElement('span', { className: 'dsm-label' }, t('memory.field.name')),
                  React.createElement('input', { className: 'dsm-control' + (nameInvalid ? ' dsm-rule-invalid' : ''), value: memNew.name || '', placeholder: t('memory.field.name.placeholder'), onChange: function (e) { setMemNew(Object.assign({}, memNew, { name: e.target.value })) } }),
                  nameInvalid ? React.createElement('p', { className: 'dsm-rule-hint' }, t('memory.name.invalid')) : null),
                React.createElement('label', { className: 'dsm-field' },
                  React.createElement('span', { className: 'dsm-label' }, t('memory.field.body')),
                  React.createElement('textarea', { className: 'dsm-control dsm-textarea-md', value: memNew.body || '', placeholder: t('memory.field.body.placeholder'), onChange: function (e) { setMemNew(Object.assign({}, memNew, { body: e.target.value })) } })),
                React.createElement('div', { className: 'dsm-field' },
                  React.createElement('span', { className: 'dsm-label' }, t('memory.field.form')),
                  // flat / bundle 就两个值：分段按钮摊开、点击即切（与记忆页同一控件）。
                  React.createElement('div', { className: 'dsm-form-seg', role: 'group' },
                    RULE_FORM_OPTIONS.map(function (o) {
                      return React.createElement('button', { key: o.value, type: 'button', 'aria-pressed': (memNew.form || 'flat') === o.value, onClick: function () { setMemNew(Object.assign({}, memNew, { form: o.value })) } }, o.label);
                    })),
                  memNew.form === 'bundle'
                    ? React.createElement('div', { className: 'dsm-field' },
                      React.createElement('div', { className: 'dsm-budget-meta' },
                        React.createElement('span', { className: 'dsm-label' }, t('memory.field.attach')),
                        React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: busy, onClick: pickMemAttach }, t('memory.attach.add'))),
                      React.createElement('input', { ref: memAttachRef, type: 'file', multiple: true, className: 'dsm-hidden-input', onChange: onMemAttachPicked }),
                      (memNew.files || []).length
                        ? React.createElement('div', { className: 'dsm-attach-list' }, (memNew.files || []).map(function (f, i) {
                            return React.createElement('div', { key: 'p:' + i + ':' + f.name, className: 'dsm-file', title: f.name },
                              React.createElement('span', { className: 'dsm-file-kind', 'aria-hidden': 'true' }, 'NEW'),
                              React.createElement('span', { className: 'dsm-file-name' }, f.name),
                              React.createElement('span', { className: 'dsm-file-meta' }, fmtBytes(f.size) + ' · ' + t('memory.attach.pending')),
                              React.createElement('button', { type: 'button', className: 'dsm-file-remove', disabled: busy, 'aria-label': t('memory.attach.remove') + ' ' + f.name, onClick: function () { dropMemPending(i) } }, '×'))
                          }))
                        : null)
                    : null),
                memNew.error ? React.createElement('div', { className: 'dsm-feedback dsm-error', role: 'alert' }, String(memNew.error)) : null),
              React.createElement('div', { className: 'dsm-modal-actions' },
                React.createElement('button', { type: 'button', className: 'dsm-btn', disabled: busy || nameInvalid || !String(memNew.name || '').trim() || !String(memNew.body || '').trim(), onClick: submitMemoryCreate }, editing ? t('memory.btn.save') : t('memory.btn.create'))))
          }
          /** 组 1：MCP 工具集（服务器级行选择 → 行内「编辑」打开次级弹窗：备注 + 工具行选择）。 */
          function mcpGroup() {
            var sections = modalSections()
            var defined = !!sections.mcp
            var servers = (modal.inventory && modal.inventory.mcpServers) || []
            // 停用表 unknown：服务端 apply 会拒绝写入（fail-closed），勾选此刻既读不准也写不进，
            // 所以整段锁住并说明原因（不是"没有停用"，而是"读不出来"）。
            var mcpUnknown = !!(modal.inventory && modal.inventory.disabledState === 'unknown')
            return editorGroupNode({
              title: t('memory.archive.tools'),
              count: defined ? t('scenes.seg.checked', { checked: Object.keys(sections.mcp).length, total: servers.length }) : t('scenes.archive.sectionOff'),
              actions: archiveSegActions(defined, t('memory.archive.addTools'),
                function () { setSections(Object.assign({}, modalSections(), { mcp: emptyMcpPreset() })) },
                function () { var s = Object.assign({}, modalSections()); delete s.mcp; setSections(s) },
                mcpSelectAll,
                function () { setSections(Object.assign({}, modalSections(), { mcp: {} })) },
                // 「全选」按钮的全选态：档案里勾了全部服务器（含没在过滤结果里的）。
                defined && servers.length > 0 && servers.every(function (x) { return sections.mcp[x.name] !== undefined }),
                mcpUnknown),
              query: modal.mcpQuery,
              onQuery: function (v) { setModal(Object.assign({}, modal, { mcpQuery: v })) },
              queryPlaceholder: t('scenes.filter.servers'),
              hideFilter: !defined,
              // 未建段：空态只留一行（全文进悬浮，REDESIGN §7）—— 长段在 2×2 的格子里
              // 一摆出来就把清单区整个顶掉（用户 2026-10-12「四个集挤在一起」）。
              body: mcpUnknown
                ? React.createElement(React.Fragment, null,
                    React.createElement('div', { className: 'dsm-feedback dsm-warning', role: 'status', title: t('scenes.mcp.stateUnknown') }, t('scenes.mcp.stateUnknown')),
                    listBody())
                : listBody(),
            })
            // 清单本体与 unknown 横幅分开构造：unknown 只加一条说明，不改变原有空态 / 行结构。
            function listBody() {
              if (!defined) return React.createElement('div', { className: 'dsm-pick-empty', title: t('scenes.mcp.hint') }, t('scenes.mcp.hint.short'))
              var q = String(modal.mcpQuery || '').trim().toLowerCase()
              var shown = checkedFirst('mcp', q ? servers.filter(function (s) { return String(s.name).toLowerCase().indexOf(q) >= 0 }) : servers,
                function (s) { return String(s.name) }, function (s) { return sections.mcp[s.name] !== undefined })
              if (!shown.length) return React.createElement('div', { className: 'dsm-pick-empty' }, q ? t('scenes.mem.noMatch') : t('scenes.mcp.noServers'))
              return React.createElement('div', null, shown.map(function (server) {
                var selected = sections.mcp[server.name] !== undefined
                var spec2 = sections.mcp[server.name]
                var specText = !selected ? '' : spec2 === '*' ? t('scenes.mcp.allTools') : t('scenes.mcp.pickedCount', { count: spec2.length })
                var hasNote = Boolean((sections.mcpNotes || {})[server.name])
                // 工具数未知（从未运行过且无记录）：显示引导而不是误导性的 0。
                var desc = server.toolCount === null || server.toolCount === undefined
                  ? (server.live || server.serverDisabled ? null : t('scenes.mcp.unknownCount'))
                  : t('scenes.mcp.toolCount', { count: server.toolCount })
                return RowSelect({
                  disabled: busy || mcpUnknown,
                  key: server.name,
                  checked: selected,
                  name: server.name,
                  desc: desc,
                  // 单行：名字与工具数并排，标签与「编辑」在右边 —— 一屏多看几台（用户 2026-11-06）。
                  compact: true,
                  meta: [
                    server.live ? null : React.createElement('span', { key: 'nr', className: 'dsm-tag dsm-tag-quiet' }, t('scenes.mcp.notRunning')),
                    specText ? React.createElement('span', { key: 'spec' }, specText) : null,
                    hasNote ? React.createElement('span', { key: 'note', className: 'dsm-tag' }, t('scenes.mcp.hasNote')) : null,
                  ],
                  actions: selected ? React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: busy || mcpUnknown, onClick: function () { openDrill(server.name) } }, t('scenes.mcp.edit')) : null,
                  onChange: function () { toggleMcpServer(server.name) },
                })
              }))
            }
          }
          /**
           * 服务器编辑弹窗（v0.8.1 重做）：固定尺寸的次级弹窗，第一栏是场景备注输入框，
           * 第二栏是工具勾选列表 —— 「选工具」并入这里，行内不再塞备注输入框。
           */
          function mcpEditNode() {
            var sections = modalSections(); if (!sections) return null
            var server = modal.drill
            var spec = (sections.mcp || {})[server]
            var noteVal = (sections.mcpNotes || {})[server] || ''
            var known = drillTools
            var checkedCount = spec === '*' ? (known || []).length : (Array.isArray(spec) ? spec.length : 0)
            // 工具级的「全选 / 取消全选」也是二合一：全勾了就该给「取消全选」，
            // 并列两个按钮必然有一个是废话（与段头同一口径）。
            var allToolsChecked = checkedCount > 0 && (known || []).length > 0 && checkedCount === (known || []).length
            // 走共享 `Modal`（而不是自己拼遮罩 + dsm-modal）：自己拼的那份会漏掉令牌提示、
            // 也没有 Esc 关闭与焦点陷阱 —— 「令牌提示同时只渲染一份」这条规则的前提正是
            // **所有弹窗都经过同一个出口**（用户裁定 2026-09-19 的审查结论）。
            return React.createElement(Modal, {
              key: 'mcp-edit',
              title: t('scenes.mcp.edit') + ' · ' + server + '（' + t('scenes.seg.checked', { checked: checkedCount, total: (known || []).length }) + '）',
              closeLabel: t('scenes.mcp.done'),
              // 「完成」= 退回上一级（场景档案），而不是把整个弹窗关掉 —— 与原来那颗按钮的行为一致。
              onClose: function () { setModal(Object.assign({}, modal, { drill: null })) },
            },
              React.createElement('div', { className: 'dsm-modal-body' },
                  React.createElement('div', { className: 'dsm-field' },
                    // 上限 = 注入段的截断长度（`MCP_NOTE_MAX`），计数与标签同行（与场景描述框同款）；
                    // 存量的超长备注标红（服务端不校验长度，只有注入时截）。
                    React.createElement('div', { className: 'dsm-budget-meta' },
                      React.createElement('span', { className: 'dsm-label' }, t('scenes.mcp.noteLabel')),
                      React.createElement('span', { className: 'dsm-char-count' + (String(noteVal || '').length > MCP_NOTE_MAX ? ' dsm-char-over' : '') }, String(noteVal || '').length + ' / ' + MCP_NOTE_MAX)),
                    React.createElement('input', { className: 'dsm-control', type: 'text', value: noteVal, maxLength: MCP_NOTE_MAX, placeholder: t('scenes.mcp.notePlaceholder'), onChange: function (e) { setMcpNote(server, e.target.value) } })),
                  React.createElement('div', { className: 'dsm-field' },
                    React.createElement('div', { className: 'dsm-mcp-edit-tools-head' },
                      React.createElement('label', { className: 'dsm-label' }, t('scenes.mcp.toolsOf')),
                      React.createElement('div', { className: 'dsm-mcp-edit-tools-actions' },
                        React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet dsm-btn-bulk', disabled: busy || !known, onClick: function () { mcpDrillSpec(allToolsChecked ? [] : '*') } }, bulkPair(allToolsChecked ? t('bulk.unselectAll') : t('bulk.selectAll'), allToolsChecked ? t('bulk.selectAll') : t('bulk.unselectAll'))))),
                    known === null
                      ? React.createElement('div', { className: 'dsm-seg-body' }, React.createElement('div', { className: 'dsm-pick-empty' }, t('memory.loading')))
                      : (known || []).length
                        // 探测成功也可能带 warning（临时启用的服务器没能恢复成停用）：这个槽位
                        // 是 drill 面板唯一的提示位，两个分支都得渲染，否则那条提示又变成静默。
                        ? React.createElement(React.Fragment, null,
                            modal.drillError ? React.createElement('div', { className: 'dsm-seg-empty-error' }, modal.drillError) : null,
                            segList((known || []).map(function (item) {
                              var on = spec === '*' ? true : (Array.isArray(spec) && spec.indexOf(item.short) >= 0)
                              return RowSelect({
                                disabled: busy,
                                key: item.key,
                                checked: on,
                                name: item.short,
                                onChange: function () { toggleDrillTool(server, item.short) },
                              })
                            }), t('scenes.mcp.noTools')))
                        : React.createElement('div', { className: 'dsm-seg-body' },
                            React.createElement('div', { className: 'dsm-pick-empty' }, t('scenes.mcp.noTools')),
                            modal.drillError ? React.createElement('div', { className: 'dsm-seg-empty-error' }, modal.drillError) : null,
                            React.createElement('div', { className: 'dsm-seg-empty-actions' },
                              React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: drillTools === null, onClick: probeMcpTools }, t('scenes.mcp.probeTools')))))))
          }
          /** 段 2：技能集。 */
          /**
           * 技能行的人类可读展示：技能名 + 来源名。
           *
           * 勾选集里存的仍是 `key`（`<来源 key>/<技能名>`）——它才是身份的载体；但**显示**
           * 必须用技能名与来源名：自定义目录的来源 key 是 `custom-<hash>`，直接显示 key 会
           * 让导入的技能在场景里变成一串哈希（用户 2026-09-15 报的）。
           * 老宿主没回传 name/root* 时退回按 key 拆，至少不再显示整串哈希前缀之外的路径。
           */
          function skillDisplay(item) {
            var key = String((item && item.key) || '')
            var slash = key.indexOf('/')
            var keyName = slash >= 0 ? key.slice(slash + 1) : key
            var keyRoot = slash >= 0 ? key.slice(0, slash) : ''
            var root = {
              key: String((item && item.rootKey) || keyRoot),
              label: String((item && item.rootLabel) || keyRoot),
              localeKey: item && item.rootLocaleKey,
              kind: item && item.rootKind,
            }
            return {
              name: String((item && item.name) || keyName || key),
              source: root.key ? rootDisplayName(t, root) : '',
              key: key,
            }
          }
          /** 组 2：技能集（可勾选集 = 未被覆盖且结构完整的技能，与旧档案弹窗同一口径）。 */
          function skillsGroup() {
            var sections = modalSections()
            var defined = !!sections.skills
            var allItems = (modal.inventory && modal.inventory.skills) || []
            /**
             * 可勾选集：**被同名技能覆盖的副本**与**结构不完整的技能**都不算。
             * 它们勾了也不生效（运行时那一步本来就跳过），后端保存时还会按同一口径当失效项丢掉
             * —— 留着只会造成「档案说开着、技能页说没启动」（用户实测：启动一个目录后档案里
             * 多出被覆盖的那个技能）。计数、「全选」、行内开关全部按这一份来。
             */
            var pickable = function (x) { return !x.shadowed && x.loadable !== false }
            var pickableItems = allItems.filter(pickable)
            var q = String(modal.skillQuery || '').trim().toLowerCase()
            var matches = function (x) {
              if (!q) return true
              // 搜索同时匹配技能名与来源名（用户按"来源"找技能是常见动作）。
              var d = skillDisplay(x)
              return (d.name + ' ' + d.source + ' ' + d.key).toLowerCase().indexOf(q) >= 0
            }
            /**
             * **按来源分组**（用户 2026-11-06）：平铺按技能名排，一屏四十六条混在一起很乱。
             * 组的次序 = 技能页里的次序（服务端给的 `rootIndex`）；组内按技能名排。
             */
            var groups = []
            var groupOf = {}
            allItems.forEach(function (x) {
              var d = skillDisplay(x)
              var rootKey = String((x && x.rootKey) || '')
              var g = groupOf[rootKey]
              if (!g) {
                g = { key: rootKey, label: d.source, rootIndex: Number(x.rootIndex) || 0, all: [], rows: [] }
                groupOf[rootKey] = g
                groups.push(g)
              }
              g.all.push(x)
              if (matches(x)) g.rows.push(x)
            })
            groups.sort(function (a, b) {
              if (a.rootIndex !== b.rootIndex) return a.rootIndex - b.rootIndex
              return a.label < b.label ? -1 : a.label > b.label ? 1 : 0
            })
            // 没有（匹配到的）技能的目录不显示（用户 2026-11-06）。
            groups = groups.filter(function (g) { return g.rows.length > 0 })
            groups.forEach(function (g) {
              g.rows.sort(function (x, y) {
                var xn = String((x && x.name) || '')
                var yn = String((y && y.name) || '')
                return xn.localeCompare(yn)
              })
            })
            var pickedCount = pickableItems.filter(function (x) { return sections.skills && sections.skills.indexOf(x.key) >= 0 }).length
            /** 展开状态：默认"这一组有勾选的就展开"（编辑时一眼看见自己选了什么）。 */
            function expandedOf(g, picked) {
              if (q) return true
              var saved = modal.skillExpanded
              if (saved && saved[g.key] !== undefined) return saved[g.key] === true
              return picked > 0
            }
            function setExpanded(key, open) {
              var next = Object.assign({}, modal.skillExpanded || {})
              next[key] = open === true
              setModal(Object.assign({}, modal, { skillExpanded: next }))
            }
            /** 组勾选框：全选 / 全不选这一整个来源。 */
            function toggleGroup(g, allChecked) {
              var list = sections.skills.slice()
              g.all.filter(pickable).forEach(function (x) {
                var i = list.indexOf(x.key)
                if (allChecked) { if (i >= 0) list.splice(i, 1) } else if (i < 0) list.push(x.key)
              })
              // 全不选就把这一组收起来（全选则展开）——「关闭后不显示里面的技能」。
              var nextExpanded = Object.assign({}, modal.skillExpanded || {})
              nextExpanded[g.key] = !allChecked
              // **一次写回**：两次 setModal 都拿同一份旧 modal，后一次会把前一次盖掉（勾选与
              // 展开会互相抵消）。
              setModal(Object.assign({}, modal, {
                sections: Object.assign({}, modalSections(), { skills: list }),
                skillExpanded: nextExpanded,
              }))
            }
            return editorGroupNode({
              title: t('memory.archive.skills'),
              count: defined ? t('scenes.seg.checked', { checked: pickedCount, total: pickableItems.length }) : t('scenes.archive.sectionOff'),
              actions: archiveSegActions(defined, t('memory.archive.addSkills'),
                function () { setSections(Object.assign({}, modalSections(), { skills: [] })) },
                function () { var s = Object.assign({}, modalSections()); delete s.skills; setSections(s) },
                function () { setSections(Object.assign({}, modalSections(), { skills: pickableItems.map(function (x) { return x.key }) })) },
                function () { setSections(Object.assign({}, modalSections(), { skills: [] })) },
                defined && pickableItems.length > 0 && pickableItems.every(function (x) { return sections.skills.indexOf(x.key) >= 0 })),
              query: modal.skillQuery,
              onQuery: function (v) { setModal(Object.assign({}, modal, { skillQuery: v })) },
              queryPlaceholder: t('scenes.filter.skills'),
              hideFilter: !defined,
              body: !defined
                ? React.createElement('div', { className: 'dsm-pick-empty', title: t('scenes.skills.hint') }, t('scenes.skills.hint.short'))
                : groups.length
                  ? React.createElement('div', { className: 'dsm-skill-groups' }, groups.map(function (g) {
                      var pickableInGroup = g.all.filter(pickable)
                      var picked = pickableInGroup.filter(function (x) { return sections.skills.indexOf(x.key) >= 0 }).length
                      var allChecked = pickableInGroup.length > 0 && picked === pickableInGroup.length
                      var some = picked > 0 && !allChecked
                      var expanded = expandedOf(g, picked)
                      return React.createElement('div', { key: 'g:' + g.key, className: 'dsm-skill-group' },
                        React.createElement('div', { className: 'dsm-skill-group-head' },
                          // 组勾选框：全选 / 全不选这一整个来源（部分勾上是横杠）。
                          React.createElement('button', {
                            key: 'box',
                            type: 'button',
                            className: 'dsm-rowselect-box' + (allChecked ? ' dsm-rowselect-box-on' : ''),
                            disabled: busy || pickableInGroup.length === 0,
                            title: allChecked ? t('scenes.skills.groupUncheck') : t('scenes.skills.groupCheck'),
                            'aria-label': (allChecked ? t('scenes.skills.groupUncheck') : t('scenes.skills.groupCheck')) + ' · ' + g.label,
                            onClick: function (e) { e.stopPropagation(); toggleGroup(g, allChecked) },
                          }, allChecked
                            ? React.createElement('svg', { viewBox: '0 0 12 12', width: 10, height: 10, focusable: 'false' },
                                React.createElement('path', { d: 'M2.5 6.5L5 9L9.5 3.5', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' }))
                            : some ? React.createElement('span', { className: 'dsm-rowselect-dash' }) : null),
                          // 来源名 = 展开 / 收起（点勾选框才是全选 / 全不选）。
                          React.createElement('button', {
                            key: 'name',
                            type: 'button',
                            className: 'dsm-skill-group-name',
                            title: g.label,
                            onClick: function () { setExpanded(g.key, !expanded) },
                          }, React.createElement(CaretIcon, { open: expanded, className: 'dsm-skill-group-caret' }), g.label),
                          React.createElement('span', { key: 'count', className: 'dsm-skill-group-count' }, picked + '/' + pickableInGroup.length)),
                        expanded
                          ? React.createElement('div', { className: 'dsm-skill-group-items' }, g.rows.map(function (item) {
                              var offered = pickable(item)
                              return RowSelect({
                                disabled: busy || !offered,
                                key: item.key,
                                checked: offered && sections.skills.indexOf(item.key) >= 0,
                                name: String((item && item.name) || ''),
                                desc: null,
                                descTitle: item.key,
                                meta: item.shadowed
                                  ? React.createElement('span', { className: 'dsm-tag dsm-tag-off', title: t('scenes.skills.shadowed.hint') }, t('status.shadowed'))
                                  : (item.loadable === false
                                    ? React.createElement('span', { className: 'dsm-tag', title: t('scenes.skills.invalid.hint') }, t('status.invalid'))
                                    : (item.enabled === false ? React.createElement('span', { className: 'dsm-tag' }, t('memory.scene.off')) : null)),
                                onChange: function () {
                                  var list = sections.skills.slice(); var i = list.indexOf(item.key)
                                  if (i >= 0) list.splice(i, 1); else list.push(item.key)
                                  setSections(Object.assign({}, modalSections(), { skills: list }))
                                },
                              })
                            }))
                          : null)
                    }))
                  : React.createElement('div', { className: 'dsm-pick-empty' }, modal.skillQuery ? t('scenes.mem.noMatch') : t('scenes.skills.empty')),
            })
          }
          /** 段 3：子智能体绑定。 */
          /** 模式名（官方四个走词典，自建预设用它自己的名字，不翻译）。 */
          function scenePresetLabel(id, short) {
            var presets = (modal.inventory && modal.inventory.presets) || []
            var hit = presets.filter(function (p) { return p.id === id })[0]
            var shipped = { minimal: 1, chat: 1, standard: 1, ptc: 1, cordis: 1 }
            if (shipped[id] === 1 && (!hit || String(hit.trust || 'system') !== 'user')) {
              return t((short ? 'preset.short.' : 'preset.name.') + id)
            }
            return hit ? String(hit.name || id) : id
          }
          /**
           * 人设的按模式工具限制摘要（「标准 白3 · PTC 黑2」）。场景本身不引入"模式"这个
           * 维度 —— 会话跑在哪个模式是建会话时定的，场景改不了；这里只如实显示配了什么。
           */
          function personaRuleSummary(p) {
            var rules = (p && p.toolsByPreset) || {}
            var order = ((modal.inventory && modal.inventory.presets) || []).map(function (x) { return x.id })
            // 按 roster 顺序排（标准 → PTC → 极简 → 创造 → 自建），文件里的书写顺序不参与展示。
            var ids = Object.keys(rules).sort(function (a, b) {
              var ia = order.indexOf(a), ib = order.indexOf(b)
              return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib)
            })
            if (!ids.length) return null
            return ids.map(function (id) {
              var rule = rules[id] || {}
              var count = (rule.names || []).length
              return scenePresetLabel(id, true) + ' ' + t(rule.mode === 'deny' ? 'subagents.mode.denyOn' : 'subagents.mode.allowOn', { count: count })
            }).join(' · ')
          }
          function subagentsGroup() {
            var sections = modalSections()
            var defined = !!sections.subagents
            var allItems = (modal.inventory && modal.inventory.subagents) || []
            var items = checkedFirst('subagents', (function () {
              var q = String(modal.subQuery || '').trim().toLowerCase()
              return q ? allItems.filter(function (x) {
                return String(x.name).toLowerCase().indexOf(q) >= 0 || String(x.description || '').toLowerCase().indexOf(q) >= 0
              }) : allItems
            })(), function (x) { return String(x.name) },
              function (x) { return !!sections.subagents && sections.subagents.indexOf(x.name) >= 0 })
            return editorGroupNode({
              title: t('memory.archive.subagents'),
              count: defined ? t('scenes.seg.checked', { checked: sections.subagents.length, total: allItems.length }) : t('scenes.archive.sectionOff'),
              actions: archiveSegActions(defined, t('memory.archive.addSubagents'),
                function () { setSections(Object.assign({}, modalSections(), { subagents: [] })) },
                function () { var s = Object.assign({}, modalSections()); delete s.subagents; setSections(s) },
                function () { setSections(Object.assign({}, modalSections(), { subagents: allItems.map(function (x) { return x.name }) })) },
                function () { setSections(Object.assign({}, modalSections(), { subagents: [] })) },
                defined && allItems.length > 0 && allItems.every(function (x) { return sections.subagents.indexOf(x.name) >= 0 })),
              query: modal.subQuery,
              onQuery: function (v) { setModal(Object.assign({}, modal, { subQuery: v })) },
              queryPlaceholder: t('scenes.filter.subagents'),
              hideFilter: !defined,
              body: !defined
                ? React.createElement('div', { className: 'dsm-pick-empty', title: t('scenes.subagents.hint') }, t('scenes.subagents.hint.short'))
                : items.length
                  ? React.createElement('div', null, items.map(function (item) {
                      return RowSelect({
                        disabled: busy,
                        key: item.name,
                        checked: sections.subagents.indexOf(item.name) >= 0,
                        name: item.name,
                        desc: item.description || null,
                        // 单行：描述截断排在名字右边（全文在悬浮里），一屏多看几条（用户 2026-11-06）。
                        descTitle: item.description || null,
                        compact: true,
                        // 按模式配的工具限制摘要（没配就不显示）：场景改不了会话的模式，
                        // 但要让用户看得见"这条人设在某些模式下是被限工具的"。
                        meta: personaRuleSummary(item),
                        onChange: function () {
                          var list = sections.subagents.slice(); var i = list.indexOf(item.name)
                          if (i >= 0) list.splice(i, 1); else list.push(item.name)
                          setSections(Object.assign({}, modalSections(), { subagents: list }))
                        },
                      })
                    }))
                  : React.createElement('div', { className: 'dsm-pick-empty' }, modal.subQuery ? t('scenes.mem.noMatch') : t('scenes.subagents.empty')),
            })
          }
          /**
           * 场景编辑器（新建 / 编辑 / 档案三弹窗融合，REDESIGN §6.2）：L=720 列表壳。
           * 一行两格（场景名 | 描述）→ 绑定行（三下拉并排）→ 摘要行 → 四组 2×2 →
           * footer [删除场景(仅编辑态,左)] [取消] [保存/创建]。
           * MCP 服务器编辑弹窗渲染在外层：不能放进列表 Modal 的滚动容器里（会被裁掉）。
           */
          function editorNode() {
            if (!modal || modal.type !== 'scene-editor') return null
            var isEdit = modal.name != null
            var label = isEdit ? (sceneLabel(t, data.scenes, modal.name) || modal.name) : ''
            var own = modal.inventory ? sceneMemories(modal.name || '') : []
            var summary = t('scenes.editor.summary', {
              mcp: modal.sections.mcp ? Object.keys(modal.sections.mcp).length : 0,
              skills: modal.sections.skills ? modal.sections.skills.length : 0,
              subagents: modal.sections.subagents ? modal.sections.subagents.length : 0,
              // 创建态还没落盘的那批也算进去：它们同样会在「创建」那一刻变成这个场景的记忆。
              memories: own.length + ((modal.pendingMems || []).length),
            })
            var descLen = String(sceneForm.description || '').length
            // 字段级错误只留**真正关于本字段**的（用户 2026-10-12：「场景名下面的删除」）。
            // 保存失败时这里会被塞进 `translateError(t, res)`，其中"缺少访问令牌，或令牌不对"
            // 属于门禁、不属于场景名 —— 挂在字段下面既是第二次重复（弹窗头部 TokenGateNotice
            // 已经说了一遍，还带「填写令牌」），又会顺手把名称框标成非法（`dsm-rule-invalid`）。
            // 名称本身的校验错误（error.rules.invalidGroup）照旧显示。
            var fieldError = isTokenGateText(sceneForm.error) ? null : sceneForm.error
            // 快捷提示词下拉里「自定义」那一项要带计数（用户 2026-10-12：「自定义选项应该是
            // 自定义(*/*)」）：`picked` 是已经勾了几个，`total` 是可勾的总数。还没切到自定义时
            // `picked` 取"点下去会被预勾上的那批"（下面 onChange 里预勾的正是"当前启用"的那些）——
            // 两边口径必须一致，否则点一下数字会从 0 跳到 3。
            var quickTotal = (quickOptions || []).length
            var quickPicked = sceneForm.quickMode === 'custom'
              ? (sceneForm.quickPrompts || []).length
              : (quickOptions || []).filter(function (p) { return p.enabled !== false }).length
            // 「删除场景」已从编辑页移除（用户 2026-10-12）：删除是**场景卡片**上那一颗
            // （行内二次确认弹窗），编辑页的主职责是改内容 —— 左下角再挂一颗红键，和
            // 「取消 / 保存」并排，误触代价又最大（会带走该场景下的全部记忆）。
            var main = React.createElement(Modal, { key: 'sedit', list: true, className: 'dsm-modal-list dsm-modal-editor',
              // 档案摘要挂在**标题旁边**（2026-10-12 重排）：它是一句"现在配了多少"的概览，
              // 原来单占一行（24px + 12px 间距）把四组往下顶；并入标题后这一行省给清单体。
              title: React.createElement('span', { className: 'dsm-modal-title-row' },
                isEdit ? t('scenes.editor.title', { name: label }) : t('memory.scene.createTitle'),
                React.createElement('span', { className: 'dsm-editor-summary' }, summary)),
              closeLabel: t('btn.close'), onClose: function () {
                if (modal.draftKey) stashFormDraft(modal.draftKey, { form: sceneForm, sections: modal.sections, pendingMems: modal.pendingMems })
                setModal(null)
              } },
              modal.error ? React.createElement(Notice, { kind: 'err', text: modal.error }) : null,
              React.createElement('div', { className: 'dsm-form' },
                React.createElement('div', { className: 'dsm-field-row dsm-editor-basics' },
                  React.createElement('label', { className: 'dsm-field' },
                    React.createElement('span', { className: 'dsm-label' }, t('memory.scene.field.name')),
                    isEdit
                      ? React.createElement('span', { className: 'dsm-editor-name', title: modal.name }, modal.name)
                      : React.createElement('input', {
                          className: 'dsm-control' + (fieldError ? ' dsm-rule-invalid' : ''),
                          value: sceneForm.name || '',
                          placeholder: t('memory.scene.field.name.placeholder'),
                          onChange: function (e) { setSceneForm(Object.assign({}, sceneForm, { name: e.target.value, error: null })) },
                        }),
                    // 编辑态那一行「一级目录名，创建后不可改」已删（用户 2026-10-12）：
                    // 名字在这里是**只读展示**，改不了这件事界面已经替他做到了，不必再说一遍。
                    fieldError ? React.createElement('p', { className: 'dsm-rule-hint' }, fieldError) : null),
                  React.createElement('label', { className: 'dsm-field' },
                    React.createElement('div', { className: 'dsm-budget-meta' },
                      React.createElement('span', { className: 'dsm-label' }, t('memory.scene.field.desc')),
                      // 字数计数只在逼近上限时出现（≥80%，REDESIGN §12.3），平时不占视线。
                      descLen >= SCENE_DESC_MAX * 0.8
                        ? React.createElement('span', { className: 'dsm-char-count' }, descLen + '/' + SCENE_DESC_MAX)
                        : null),
                    React.createElement('input', {
                      className: 'dsm-control',
                      value: sceneForm.description || '',
                      maxLength: SCENE_DESC_MAX,
                      placeholder: t('memory.scene.field.desc.placeholder'),
                      onChange: function (e) { setSceneForm(Object.assign({}, sceneForm, { description: e.target.value, error: null })) },
                    })),
                // 三个绑定与名称/描述**同一行**（2026-10-12 压缩）：原先单独占一行、整行 56px + 12px
                // 间距，而这一档弹窗的高度是四组清单在用的。不带提示 bullet（§6.2「去杂」；
                // 机制细节进 placeholder / title）。
                React.createElement('div', { className: 'dsm-field' },
                    React.createElement('span', { className: 'dsm-label' }, t('scenes.field.prompt')),
                    presetOptions.length > 0
                      ? React.createElement(SourceSelect, {
                          options: [{ value: '', label: t('scenes.field.prompt.none') }].concat(presetOptions),
                          value: sceneForm.prompt || '',
                          onChange: function (v) { setSceneForm(Object.assign({}, sceneForm, { prompt: v })) },
                        })
                      : React.createElement('p', { className: 'dsm-help' }, t('scenes.prompt.noPresets'))),
                  React.createElement('div', { className: 'dsm-field' },
                    // 标签行：标题在左，勾选入口「选择」在右（只在「自定义」时出现）。
                    // 入口是标签行里的一颗小按钮（用户 2026-10-12：「改成『选择』，放在快捷提示词
                    // 标题最右边」）—— 早先那颗整宽按钮会把这一格顶高、还和下拉抢位置。
                    React.createElement('div', { className: 'dsm-label-row' },
                      React.createElement('span', { className: 'dsm-label' }, t('scenes.field.quickPrompts')),
                      sceneForm.quickMode === 'custom' && (quickOptions || []).length
                        ? React.createElement('button', {
                            type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: busy, onClick: openQuickPick,
                          }, t('scenes.field.quickPrompts.pick'))
                        : null),
                    React.createElement(SourceSelect, {
                      value: sceneForm.quickMode || 'current',
                      // 「无」排第一（用户 2026-10-10：「无应该是第一条」）—— 与全局提示词那一格
                      // 同一条排法，把"新建场景会看到的那个"放在最上面。
                      options: [
                        { value: 'none', label: t('scenes.field.quickPrompts.noneOption') },
                        { value: 'current', label: t('scenes.field.quickPrompts.current') },
                        { value: 'custom', label: t('scenes.field.quickPrompts.customCount', { picked: quickPicked, total: quickTotal }) },
                      ],
                      onChange: function (v) {
                        setSceneForm(Object.assign({}, sceneForm, {
                          quickMode: v,
                          quickPrompts: v === 'none'
                            ? []
                            : v === 'custom'
                              ? (quickOptions || []).filter(function (p) { return p.enabled !== false }).map(function (p) { return p.id })
                              : null,
                        }))
                      },
                    }),
                    // 一条候选都没有时（「提示词」页还没建过）说清去哪儿建 —— 这时标签行里没有入口。
                    sceneForm.quickMode === 'custom' && !(quickOptions || []).length
                      ? React.createElement('p', { className: 'dsm-help' }, t('scenes.field.quickPrompts.none'))
                      : null),
                  React.createElement('div', { className: 'dsm-field' },
                    React.createElement('span', { className: 'dsm-label' }, t('scenes.field.toolTable')),
                    React.createElement(SourceSelect, {
                      value: String(sceneForm.toolTablePreset || ''),
                      options: toolTablePresetOptions(),
                      onChange: function (v) { setSceneForm(Object.assign({}, sceneForm, { toolTablePreset: v })) },
                    }))),
                // （原先这里是「自定义」时就地展开的勾选段卡片，2026-10-12 用户「能不能设置成弹窗」
                // 改为独立弹窗 —— 见下面的 quickPick 与 openQuickPick。）
                // 四组 2×2（档案四段并入）：行选择 + 组内滚，组容器底色分层不画边框。
                // 摘要已经并到标题那一行（见上面的 title），这里不再单占一行往下顶。
                React.createElement('div', { className: 'dsm-editor-grid' },
                  mcpGroup(),
                  skillsGroup(),
                  subagentsGroup(),
                  memoriesGroup())),
              React.createElement('div', { className: 'dsm-modal-actions' },
                React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: busy, onClick: function () { setModal(null) } }, t('btn.cancel')),
                // 「照现在的样子存」只在新建态：编辑态是用户正在逐项改的档案，
                // 一键覆盖等于把他改的东西扔掉。
                !isEdit ? React.createElement('button', {
                  type: 'button', className: 'dsm-btn dsm-btn-secondary', title: t('scenes.capture.hint'),
                  disabled: busy || !String(sceneForm.name || '').trim(), onClick: submitSceneCapture,
                }, t('scenes.capture.btn')) : null,
                React.createElement('button', { type: 'button', className: 'dsm-btn', disabled: busy || !String(sceneForm.name || '').trim(), onClick: submitSceneEditor }, isEdit ? t('memory.archive.save') : t('memory.btn.create'))))
            var edit = modal.drill ? mcpEditNode() : null
            return edit ? React.createElement(React.Fragment, { key: 'sedit-wrap' }, main, edit) : main
          }
          function openDrill(server) {
            setModal(Object.assign({}, modal, { drill: server, drillError: null }))
            setDrillTools(null)
            apiCall('mcpm-tools', { serverName: server }).then(function (res) {
              if (res && res.ok) {
                // 停用表读不出来：服务端把每一行都报成停用，勾选没有意义 —— 直接说明原因。
                if (res.disabledState === 'unknown') {
                  setDrillTools([])
                  setModal(Object.assign({}, modal, { drillError: t('scenes.mcp.stateUnknown') }))
                  return
                }
                setDrillTools((res.tools || []).map(function (x) { return { key: server + '/' + x.name, short: x.name, enabled: x.enabled !== false } }))
              } else setDrillTools([])
            }).catch(function () { setDrillTools([]) })
          }
          /** 从未运行过的服务器：临时启动枚举工具（后端会轮询并在完成后恢复原启停状态）。 */
          function probeMcpTools() {
            var server = modal.drill
            setDrillTools(null)
            apiCall('mcpm-tools-refresh', { serverName: server }).then(function (res) {
              // 成功也可能带 warning：临时启用过的服务器没能恢复成停用。必须落到提示槽，
              // 否则用户看到工具列表、却不知道自己的服务器已被留在启用态。
              if (res && res.ok) {
                if (res.disabledState === 'unknown') {
                  setDrillTools([])
                  setModal(Object.assign({}, modal, { drillError: t('scenes.mcp.stateUnknown') }))
                  return
                }
                setDrillTools((res.tools || []).map(function (x) { return { key: server + '/' + x.name, short: x.name, enabled: x.enabled !== false } }))
                setModal(Object.assign({}, modal, { drillError: res.warning ? String(res.warning) : null }))
              }
              else { setDrillTools([]); setModal(Object.assign({}, modal, { drillError: res && res.error ? String(res.error) : '' })) }
            }).catch(function (e) { setDrillTools([]); setModal(Object.assign({}, modal, { drillError: errMsg(e) })) })
          }
          function toggleDrillTool(server, short) {
            var sections = modalSections(); if (!sections) return
            var mcp = Object.assign({}, sections.mcp || {})
            var cur = mcp[server] === '*' ? (drillTools || []).filter(function (t) { return t.enabled }).map(function (t) { return t.short }) : (mcp[server] || []).slice()
            var i = cur.indexOf(short)
            if (i >= 0) cur.splice(i, 1); else cur.push(short)
            mcp[server] = cur
            setSections(Object.assign({}, sections, { mcp: mcp }))
          }
          /**
           * 「进入场景」先问一次：拉 `scene-mode-preview` 把这次会改的东西列出来。
           *
           * 为什么值得多这一步：进入场景是本页**唯一一次改运行时环境**的动作（服务器级 +
           * 工具级 + 来源级 + 技能级 + 人设 + 备注六处），而它此前的反馈只有事后那句结果条。
           * 用户实测的用法是"点进去看看"，出来才发现十几个技能被停了 —— 只能靠退出还原，
           * 而还原读的是快照，快照记的是"进场景前"，不是"你以为你改之前的样子"。
           * 预览失败**不拦**：卡上留一条错误 + 「仍然进入」，别让一个附属读数变成进入场景的
           * 新前置条件。
           */
          function askEnter(name) {
            setPreview({ name: name, loading: true, error: null, plan: null })
            apiCall('scene-mode-preview', { scene: name }).then(function (res) {
              if (res && res.ok) setPreview({ name: name, loading: false, error: null, plan: res })
              else setPreview({ name: name, loading: false, error: translateError(t, res), plan: null })
            }).catch(function (e) { setPreview({ name: name, loading: false, error: errMsg(e), plan: null }) })
          }
          function confirmEnter() {
            if (!preview) return
            var name = preview.name
            setPreview(null)
            enterMode(name)
          }
          /**
           * 名单只铺前若干个：一行塞 60 个名字，卡就变成另一份档案编辑器了。
           *
           * `nameOnly`：技能键是 `<来源>/<名字>`，而自定义来源的键是一串机器名
           * （`custom-d38da02b873bdb5c`）—— 铺在卡上没人认得出那是哪个技能。技能只取名字
           * （最后一段），人设本来就是短名。**技能目录（来源）不上卡**：来源级切换是技能
           * 启停的实现细节（勾了技能的来源才启用、一条都没勾就停用），项目来源的 key 还是
           * 一串路径哈希（`project-dsh:47d48f408c5edc5e`），而那个目录对用户可能根本不存在、
           * 也不是新建技能的落点 —— 报出来只会被当成故障（用户 2026-10-15 裁定）。
           */
          function previewNames(list, nameOnly) {
            var names = (list || []).map(function (item) {
              var text = String(item)
              if (!nameOnly) return text
              var parts = text.split('/')
              return parts[parts.length - 1] || text
            })
            var shown = names.slice(0, 12).join('、')
            return names.length > 12 ? shown + t('scenes.preview.more') : shown
          }
          /**
           * 预览卡正文。三段，顺序固定：
           *
           *   ① 绑定三行（全局提示词 / 快捷提示词 / 模型工具表）—— 排最前，写成 `标签：值`。
           *   ② 会改什么 —— 每域一行，没改动的域不出行。
           *   ③ 进入后是什么 —— MCP 服务器 / 记忆的结果口径。
           *
           * 为什么必须补出①、而且非写成 `标签：值` 不可（用户 2026-10-12：「提醒页正文不清楚」）：
           * 这三个域绑在**场景本体**上（`scene.prompt` / 档案里的 `quickPrompts`、`toolTablePreset`），
           * 进入时要么切换、要么原样不动。原先把"不动"写成「…不接管（这个场景没绑）」这种整句：
           *   · 形态上和下面那些 `标签：值` 的行不是一类，一眼扫不出"这三行是绑定的读数"；
           *   · 更糟的是把"保持现状"说成了"未绑定" —— 用户看到「全局提示词不接管」，理解成
           *     "我的全局提示词没绑"，而事实相反：全局那份一直在生效，只是**这个场景**没去改它。
           *     （用户 2026-10-12 报障：「全局提示词明明绑定了还显示未绑定」。）
           * 所以现在一律把值落在冒号右边，并且"保持现状"必须**带上当前那份的名字**：
           *   · 会切   → `全局提示词：切到「X」`
           *   · 不变   → `全局提示词：保持「X」不变（本场景未绑定）`
           * 拿不到当前那份（一份预设都没有）时才退回不带名字的说法。
           */
          function previewRows(plan) {
            var out = []
            if (plan.hasArchive !== true) out.push(React.createElement('div', { key: 'noarch', className: 'dsm-feedback dsm-warning' }, t('scenes.preview.noArchive')))
            if (plan.exit && plan.exit.scene) out.push(React.createElement('p', { key: 'exit', className: 'dsm-help' }, t(plan.exit.snapshotMissing ? 'scenes.preview.exitNoSnapshot' : 'scenes.preview.exitFirst', { scene: plan.exit.scene })))
            var mcp = plan.mcp || {}
            var sk = plan.skills || {}
            var sub = plan.subagents || {}
            var qp = plan.quickPrompts || {}
            var changed = 0
            /**
             * 进入 `target` 之后**会注入**的记忆：该场景自己 + 恒常启用的那两个（服务端给
             * `_shared`（公共基线）与 `global`（全局）的 `active` 恒为 true，所以不必在客户端
             * 写死场景名）。逐条判据与记忆页那一行同源（`!shadowed && enabled !== false && 场景 active`），
             * 差别只有一处：目标场景按"进入后它就是活动场景"算 —— 它现在的 `meta.active` 还是 false。
             */
            function memoriesInScopeAfterEnter(target) {
              var meta = {}
              ;(data.scenes || []).forEach(function (s) { meta[String(s.name)] = s })
              return (data.rules || []).filter(function (r) {
                if (!r || r.shadowed === true || r.enabled === false) return false
                var scene = sceneOfGroup(r.group)
                if (scene === target) return true
                var m = meta[scene]
                return !!(m && m.active !== false)
              })
            }
            /** 一行改动：`names` 为空就不出行（卡片只报真的会变的方向）。 */
            function pushRow(rows, key, list, nameOnly) {
              var names = list || []
              if (!names.length) return
              changed += 1
              rows.push(React.createElement('p', { key: key, className: 'dsm-help' }, t(key, { count: names.length, names: previewNames(names, nameOnly === true) })))
            }
