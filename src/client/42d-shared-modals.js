// 通用列表 / 导入导出 / 保留期 / 租约浮窗等共享弹窗组件。
    /**
     * 勾选行（2026-10-11 切片五收编）：本质就是行选择 RowSelect —— 导出列表、导入
     * 预览、模式工具这些「整行可点勾选」的列表行走 RowSelect 本尊，原生勾选框不再
     * 有第二种画法（REDESIGN §5.1）。保留 `pickRow` 这个名字：两处调用点的参数形状
     * （key/checked/name/desc/descTitle/meta/actions/disabled/onChange）与 RowSelect
     * 的 props 完全同形，直接透传。
     */
    function pickRow(props) {
      return h(RowSelect, {
        key: props.key, checked: props.checked === true, disabled: props.disabled === true,
        name: props.name, desc: props.desc, descTitle: props.descTitle,
        meta: props.meta, actions: props.actions, onChange: props.onChange,
      })
    }
    /** 段体顶部的筛选行（条目多的段用；勾选状态不受筛选影响）。 */
    function segFilter(value, onChange, placeholder) {
      return h('div', { className: 'dsm-seg-filter' },
        h('input', { className: 'dsm-control', value: value || '', placeholder: placeholder, onChange: function (e) { onChange(e.target.value) } }))
    }
    /** 分组小标题（长列表里给用户地标，避免「一屏看不出层次」）。 */
    function segGroup(label) {
      return h('div', { className: 'dsm-seg-group' },
        h('span', null, label),
        h('span', { className: 'dsm-seg-group-line' }))
    }
    /**
     * 表单分段标题（「基本信息 / 场景绑定」这类模块切分）。
     *
     * 与 `segGroup` 的差别只在**用在哪**：那个是滚动列表内部的地标（左右各留了内缩），
     * 这个是表单第一层，必须与下面的字段左边缘对齐，所以不套那圈 padding。
     */
    function formSection(label) {
      return h('div', { className: 'dsm-form-section' }, h('span', null, label))
    }
    /**
     * 「全选 ↔ 取消全选」二合一按钮的标签对 —— fixedLabelPair 的语义化别名（同一套定宽机制）。
     *
     * 两种文案宽度不同（中文「全选」2 字 vs「取消全选」4 字；英文 Select all vs
     * Deselect all 差得更多），只渲染当前那一份的话，按钮宽度会随点击变来变去 ——
     * 用户实测「点了『全选』变成『取消全选』，整颗按钮换到第二行」。
     */
    function bulkPair(label, other) {
      return fixedLabelPair(label, other)
    }
    /** 段头公共动作：全选 / 清空 / 移除段（未定义时改为「添加」）。 */
    /**
     * 段头动作。**批量动作合二为一**（D11）：同一时刻只有一个方向是合理的 ——
     * 还有没勾的 → 「全选」；全勾了 → 「全不选」。并列两个必然有一个是废话。
     * 未定义的可选段只给「添加」；「移除段」不属于全选族，保留。
     */
    function segActions(props) {
      if (!props.defined) return [h('button', { key: 'add', type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: props.busy, onClick: props.onAdd }, props.addLabel)]
      var out = [h('button', { key: 'all', type: 'button', className: 'dsm-btn dsm-btn-quiet dsm-btn-bulk', disabled: props.busy, onClick: props.allChecked ? props.onClear : props.onAll }, bulkPair(props.allChecked ? props.clearLabel : props.selectAllLabel, props.allChecked ? props.selectAllLabel : props.clearLabel))]
      // 常驻段（记忆，P5 单一真相源）没有「段定义」可移除 → 不传 onRemove 即不渲染。
      if (props.onRemove) out.push(h('button', { key: 'rm', type: 'button', className: 'dsm-btn dsm-btn-quiet dsm-btn-danger', disabled: props.busy, onClick: props.onRemove }, props.removeLabel))
      return out
    }
    /** 固定高度滚动体内的条目列表（空态居中提示）。 */
    function segList(nodes, emptyText) {
      if (!nodes.length) return h('div', { className: 'dsm-seg-body' }, h('div', { className: 'dsm-pick-empty' }, emptyText))
      return h('div', { className: 'dsm-seg-body' }, nodes)
    }

    /**
     * 字节数转人话（B / KB / MB）。
     *
     * ⚠️ 必须留在**模块作用域**：它被 `ImportModal`（四个页面共用）与记忆页附件列表共用。
     * 它原先只声明在记忆页内部 —— `ImportModal` 一渲染就抛 `fmtBytes is not defined`，
     * 而那是**渲染期**抛错：React 卸载整棵组件树，用户看到的是「设置面板整块空白」
     * （2026-09-19 用户实测：选中导入文件就白屏）。同一个名字声明在兄弟作用域里，
     * 从组件里调用不会报错在编译期，只在**跑到那一行**时炸。
     * 别指望有人替你兜住：原先静态拦它的 `test/client-scope.test.mjs` 已于 2026-09-19
     * 随三份界面测试一并移除（`test/_archive/` 目录并未落盘），这类问题现在是**纯人工**把关
     * —— 所以这个函数的位置是约定，不是被守护的事实。
     */
    function fmtBytes(n) {
      var v = Number(n) || 0
      if (v < 1024) return v + ' B'
      if (v < 1024 * 1024) return Math.ceil(v / 1024) + ' KB'
      return (Math.round((v / (1024 * 1024)) * 10) / 10) + ' MB'
    }

    /** 字节 → 估算 token：与 catalog 的 3 bytes/token 同口径，向上取整。 */
    function fmtTokensOfBytes(n) {
      var v = Number(n) || 0
      return v <= 0 ? 0 : Math.max(1, Math.ceil(v / 3))
    }

    // 通用导入弹窗（人设 / 记忆共用）：拖放或点选 .md / .zip → 已选计数 → 交由调用方走自己的写 op。
    // t 由调用方注入（各页的 t 是局部函数，不在模块作用域）；extra 用于注入「导入到场景」一类的额外字段。
    function ImportModal(props) {
      // 同时持有原始 File[] 与 base64 entries：前者给需要 `_dssmPath`（拖拽保留相对路径）
      // 或自己做校验的调用方（技能页），后者给只关心 `{name, data}` 的调用方。
      var st = react.useState([]); var picked = st[0], setPicked = st[1]
      var es = react.useState([]); var entries = es[0], setEntries = es[1]
      var ref = react.useRef(null)
      var t = props.t
      function add(list) {
        var next = Array.prototype.slice.call(list || [])
        if (!next.length) return
        Promise.all(next.map(function (f) { return f.arrayBuffer().then(function (buf) { return { name: uploadFilePath(f), data: bytesToBase64(buf) } }) }))
          .then(function (added) {
            setPicked(function (prev) { return prev.concat(next) })
            setEntries(function (prev) { return prev.concat(added) })
          })
          // 本弹窗没有错误展示位：读不进来的文件至少在控制台留痕，别让「选了没反应」无线索。
          .catch(function (e) { console.warn('[dsh-plugin-tool-management] 读取所选文件失败：', e) })
      }
      function dropAt(index) {
        setPicked(function (prev) { return prev.filter(function (_, j) { return j !== index }) })
        setEntries(function (prev) { return prev.filter(function (_, j) { return j !== index }) })
      }
      // 拖拽导入属「单表单」档：默认 M=560（REDESIGN §6.1「技能 / 子智能体 / 会话 导入 | M」）。
      return h(Modal, { t: t, title: props.title, closeLabel: t("btn.close"), onClose: props.onClose },
        h("div", { className: "dsm-form" },
          props.extra || null,
          // 拖拽区用**真按钮**而不是带 onClick 的 div：键盘用户 Tab 得到它、Enter/Space 打开文件
          // 选择（原生行为），焦点环也由 .dsm-dropzone:focus-visible 统一给。拖拽与点击语义不变。
          h("button", {
            type: "button",
            className: "dsm-dropzone",
            onClick: function () { if (ref.current) ref.current.click() },
            onDragOver: function (e) { e.preventDefault(); if (e.currentTarget.classList) e.currentTarget.classList.add("dsm-dropzone-active") },
            onDragLeave: function (e) { if (e.currentTarget.classList) e.currentTarget.classList.remove("dsm-dropzone-active") },
            onDrop: function (e) { e.preventDefault(); if (e.currentTarget.classList) e.currentTarget.classList.remove("dsm-dropzone-active"); droppedFiles(e.dataTransfer).then(add) },
          },
            h("span", { className: "dsm-dropzone-title" }, t("upload.drop.title")),
            // 默认文案是**技能页**的（zip / 技能文件夹 / SKILL.md）—— 别的页必须显式传
            // hint（用户 2026-10-15：子智能体 / 提示词 / 记忆 / 会话四页都漏传过，
            // 拖拽区挂着 SKILL.md，而它们根本不收技能）。
            h("span", { className: "dsm-dropzone-copy" }, props.hint || t("upload.drop.copy"))),
          h("input", { ref: ref, type: "file", multiple: true, accept: props.accept || ".md,.zip", className: "dsm-hidden-input", onChange: function (e) { add(e.target.files); e.target.value = "" } }),
          // 已选文件：一行一个（名字 + 大小 + 移除），与技能页同一形态。
          picked.length ? h("div", null, picked.map(function (f, i) {
            return h("div", { key: i, className: "dsm-file", title: f.name },
              h("span", { className: "dsm-file-kind", "aria-hidden": "true" }, "FILE"),
              h("span", { className: "dsm-file-name" }, f.name),
              h("span", { className: "dsm-file-meta" }, fmtBytes(f.size)),
              h("button", { type: "button", className: "dsm-file-remove", disabled: props.busy, "aria-label": t("upload.remove") + " " + f.name, onClick: function () { dropAt(i) } }, "×"))
          })) : null,
          props.result ? h("div", { className: "dsm-feedback" + (props.result.warning ? " dsm-warning" : props.result.ok ? "" : " dsm-error"), role: "alert" }, props.result.text) : null,
          // 文件要求（REDESIGN §7：说明 ≤1 行，机制细节进悬浮）——区内一行正文，全文进 title。
          props.requirement ? h("div", { className: "dsm-upload-requirements" },
            h("div", { className: "dsm-label" }, t("upload.requirements")),
            h("div", { className: "dsm-upload-req", title: props.requirementTitle || undefined }, props.requirement)) : null),
        h("div", { className: "dsm-modal-actions" },
          picked.length ? h("button", { type: "button", className: "dsm-btn dsm-btn-quiet", disabled: props.busy, onClick: function () { setPicked([]); setEntries([]) } }, t("import.clear")) : null,
          // `disabled`（0.21.2）：调用方说"这一档现在写不进去"时（提示词页的会话层 / 锁定态），
          // 确认键与拖拽区一起停 —— 只灰确认键的话，用户还能选完文件再撞一堵墙。
          h("button", { type: "button", className: "dsm-btn", disabled: props.busy || props.disabled === true || !picked.length, title: props.disabled === true ? props.disabledTitle : undefined, onClick: function () { props.onSubmit(entries, picked) } }, props.busy ? t("upload.importing") : t("import.submit"))))
    }

    /**
     * 通用导出弹窗（D14）：选中项 + 目标目录 → 调 `bundle-export` 打包成 zip。
     * 技能 / 子智能体 / 提示词 / 记忆四页共用，避免各写一份。
     * 只读源文件、只往用户指定目录写 zip，不改动任何插件数据。
     */
    function ExportModal(props) {
      var t = props.t
      var ds = react.useState(props.outDir || defaultIoDir()); var outDir = ds[0], setOutDir = ds[1]
      var ps = react.useState(false); var picking = ps[0], setPicking = ps[1]
      var items = props.items || []
      // 默认**不勾选**：导出是"把东西拿出去"，一键全选最容易让人把不该带走的也带走。
      var ss = react.useState([]); var picked = ss[0], setPicked = ss[1]
      var cs = react.useState({}); var collapsed = cs[0], setCollapsed = cs[1]
      function toggle(key) {
        setPicked(function (prev) { return prev.indexOf(key) >= 0 ? prev.filter(function (k) { return k !== key }) : prev.concat([key]) })
      }
      /** 分组：`it.group` 为空 = 不分组（组头不渲染）。组内、组间都保持传入顺序。 */
      var groups = [], byGroup = {}
      items.forEach(function (it) {
        var g = String(it.group == null ? '' : it.group)
        if (!byGroup[g]) { byGroup[g] = []; groups.push({ name: g, rows: byGroup[g] }) }
        byGroup[g].push(it)
      })
      var allKeys = items.map(function (i) { return i.key })
      var allPicked = allKeys.length > 0 && picked.length === allKeys.length
      return h(Modal, { t: t, className: 'dsm-modal-list dsm-export-modal', list: true, title: props.title, closeLabel: t('btn.close'), onClose: props.onClose },
        h('div', { className: 'dsm-form dsm-export-form' },
          h('p', { className: 'dsm-help' }, t('export.hint')),
          h('div', { className: 'dsm-field' },
            h('span', { className: 'dsm-label' }, t('export.outDir')),
            h('div', { className: 'dsm-dir-row' },
              h('input', { className: 'dsm-control', type: 'text', value: outDir, placeholder: defaultIoDir(), onChange: function (e) { setOutDir(e.target.value) } }),
              h('button', { type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: props.busy, onClick: function () { requestHostDirectory(setOutDir, function () { setPicking(true) }) } }, t('btn.openDir')))),
          // 条目列表：始终渲染（哪怕只有一条）—— 默认不勾选意味着「不列出来就没得勾」。
          items.length ? h('div', { className: 'dsm-pick-list' }, groups.map(function (g) {
            var open = collapsed[g.name] !== true
            return h('div', { key: 'g:' + g.name, className: 'dsm-pick-group' },
              g.name ? h('button', {
                type: 'button', className: 'dsm-pick-group-head', 'aria-expanded': open ? 'true' : 'false',
                onClick: function () { setCollapsed(function (prev) { var next = Object.assign({}, prev); next[g.name] = open; return next }) },
              },
                h(CaretIcon, { key: 'caret', open: open, className: 'dsm-pick-caret' }),
                h('span', { className: 'dsm-pick-group-name', title: g.name }, g.name),
                h('span', { className: 'dsm-pick-group-count' }, String(g.rows.length))) : null,
              open ? g.rows.map(function (it) {
                return pickRow({ key: it.key, checked: picked.indexOf(it.key) >= 0, name: it.name, desc: it.desc, descTitle: it.descTitle || it.desc, onChange: function () { toggle(it.key) } })
              }) : null)
          })) : h('div', { className: 'dsm-pick-empty' }, t('export.empty')),
          props.result ? h('div', { className: 'dsm-feedback' + (props.result.ok ? '' : ' dsm-error'), role: 'alert' }, props.result.text) : null),
        h('div', { className: 'dsm-modal-actions' },
          h('button', { type: 'button', className: 'dsm-btn dsm-btn-secondary dsm-btn-bulk', disabled: props.busy || !items.length, onClick: function () { setPicked(allPicked ? [] : allKeys.slice()) } }, bulkPair(allPicked ? t('export.pickNone') : t('export.pickAll'), allPicked ? t('export.pickAll') : t('export.pickNone'))),
          h('button', { type: 'button', className: 'dsm-btn', disabled: props.busy || !picked.length || !outDir.trim(), onClick: function () { props.onSubmit(picked, outDir.trim()) } }, props.busy ? t('export.busy') : t('export.submit'))),
        picking ? h(DirPickerModal, { t: t, key: 'dir', title: t('export.pickDir'), initial: outDir, closeLabel: t('btn.close'), onClose: function () { setPicking(false) }, onPick: function (p) { setOutDir(p); setPicking(false) } }) : null)
    }

    /**
     * 导出结果文案（四个导出页共用）：成功条数 + 被跳过的项。
     *
     * 服务端把读不到的项记进 `missing` 而不是整体失败（部分成功也有价值），但**必须说出来**
     * —— 只报「已导出 N 个文件」会把静默丢项显示成完全成功（bundle 型路径曾经就是这样丢的）。
     */
    function exportResultText(t, res) {
      var text = t('export.done', { count: res.written, path: res.zipPath })
      var skipped = (res && res.missing) || []
      if (skipped.length) text += t('export.missing', { count: skipped.length, names: skipped.join(', ') })
      return text
    }

    // 目录选择器：经 host 的 dir-list 逐级浏览目录树，选中后把绝对路径回填给调用方。
    // 标准浏览器不暴露所选文件夹的绝对路径（File.path 仅 Electron 可用），故不走
    // webkitdirectory，改由宿主端列目录 + 前端目录树完成「选择文件夹」。
    function DirPickerModal(props) {
      var t = props.t
      var stState = react.useState({ loading: true, error: null, current: '', parent: null, entries: [] })
      var st = stState[0], setSt = stState[1]
      var txState = react.useState(props.initial || '')
      var text = txState[0], setText = txState[1]
      function load(dir) {
        setSt({ loading: true, error: null, current: dir || '', parent: null, entries: [] })
        apiCall('dir-list', { dir: dir || '' }).then(function (res) {
          if (res && res.ok) setSt({ loading: false, error: null, current: res.current || '', parent: res.parent || null, entries: res.entries || [] })
          else setSt({ loading: false, error: (res && res.error) || t('dir.error.unreadable'), current: dir || '', parent: null, entries: [] })
        }).catch(function () {
          setSt({ loading: false, error: t('dir.error.unreadable'), current: dir || '', parent: null, entries: [] })
        })
      }
      react.useEffect(function () { load(props.initial || '') }, [])
      function jump() { var v = String(text || '').trim(); if (v) load(v) }
      function goUp() { if (!st.parent) return; setText(st.parent); load(st.parent) }
      function enter(path) { setText(path); load(path) }
      function pick() { var target = String(st.current || '').trim() || String(text || '').trim(); if (target && props.onPick) props.onPick(target) }
      return h(Modal, { t: t, title: props.title || t('dir.title'), closeLabel: props.closeLabel || t('btn.close'), onClose: props.onClose },
        h("div", { className: "dsm-form" },
          h("label", { className: "dsm-field" },
            h("span", { className: "dsm-label" }, t('dir.currentPath')),
            h("div", { className: "dsm-dir-row" },
              h("input", { className: "dsm-control", value: text, placeholder: t('dir.pathPlaceholder'), onChange: function (e) { setText(e.target.value); }, onKeyDown: function (e) { if (e.key === 'Enter') { e.preventDefault(); jump(); } } }),
              h("button", { type: "button", className: "dsm-btn dsm-btn-secondary", disabled: st.loading || !String(text || '').trim(), onClick: jump }, t('dir.jump')))),
          st.error ? h("div", { className: "dsm-feedback dsm-error", role: "alert" }, st.error) : null,
          h("div", { className: "dsm-dir-list" },
            st.loading ? h("div", { className: "dsm-empty" }, t('dir.loading'))
              : st.entries.length ? st.entries.map(function (e) { return h("button", { key: e.path, type: "button", className: "dsm-dir-item", title: e.path, onClick: function () { enter(e.path); } }, e.name); })
              : h("div", { className: "dsm-empty" }, t('dir.empty'))),
          h("div", { className: "dsm-modal-actions" },
            h("button", { type: "button", className: "dsm-btn dsm-btn-secondary", disabled: st.loading || !st.parent, onClick: goUp }, t('dir.up')),
            h("button", { type: "button", className: "dsm-btn", disabled: st.loading || !(String(st.current || '').trim() || String(text || '').trim()), onClick: pick }, t('dir.pick')))))
    }

    // （MCP 配置体检的 `InspectDot` 已随体检功能一起删除 —— 用户 2026-10-12 裁定移除，
    //  见 41-mcp.js 里 openDetail 上方那段说明。行首现在只剩连接态那一枚点。）

    /**
     * 行内状态标签：挂在名字后面的那颗描边胶囊，四个域共用一个出口（配色口径一致）。
     * tone：ok=能用、bad=坏了、warn=当前不能用但不是故障、muted=没在跑 / 不是问题（灰）。
     */
    function StatusTag(props) {
      var tone = props.tone === 'ok' ? ' dsm-tag-on' : props.tone === 'bad' ? ' dsm-tag-off' : props.tone === 'warn' ? ' dsm-tag-warn' : ''
      return h('span', { className: 'dsm-tag' + tone, title: props.title }, props.text)
    }
    /** 租约浮窗的最大高度；`measure` 会按这一侧可用空间再夹一次（CSS 只负责滚动）。 */
    var LEASE_POP_MAX_H = 320
    /**
     * 浮窗里的分组：按**工作区**归拢，同一个工作区的对话挨在一起。
     *
     * 为什么按工作区分组（用户 2026-11-05）：认领是逐个对话记的，但用户找的是"哪个项目
     * 在用它" —— 同一个工作区的那几个对话排成一块，才看得出"是这个项目在跑"。
     * 组内按标题排；没有工作区的那些排在最后（它们不属于任何项目）。
     *
     * 分组键取**与服务端同一口径**的路径键（`scopeWorkspacePathKey`）：同一个目录在清单里
     * 可能写成 `C:\a\b`、`C:/a/b` 与 `c:\a\b\` 几种样子 —— 不归一就会分成两块，组头还同名。
     *
     * 工作区粒度下没有 cwd 的会话是**会话隔离**，不是同一个「无工作区」：它们各自算一组，
     * 否则徽章会把 N 个独立认领显示成 1 个、那颗「×」也只能放掉其中一个。
     */
    function leaseGroups(details, workspaceMode) {
      var byCwd = Object.create(null)
      var order = []
      var nameOf = Object.create(null)
      details.forEach(function (d) {
        var cwd = String((d && d.cwd) || '')
        var key = cwd === ''
          ? (workspaceMode ? '\u0000' + String((d && d.id) || '') : '')
          : scopeWorkspacePathKey(cwd)
        if (!byCwd[key]) { byCwd[key] = []; order.push(key) }
        byCwd[key].push(d)
        if (cwd !== '' && nameOf[key] === undefined) nameOf[key] = cwd
      })
      order.sort(function (a, b) {
        var ac = nameOf[a] === undefined ? '' : nameOf[a]
        var bc = nameOf[b] === undefined ? '' : nameOf[b]
        if (ac === '' && bc === '') return a < b ? -1 : a > b ? 1 : 0
        if (ac === '') return 1
        if (bc === '') return -1
        return ac < bc ? -1 : ac > bc ? 1 : 0
      })
      return order.map(function (key) {
        var rows = byCwd[key].slice().sort(function (x, y) {
          var xt = String((x && x.title) || '')
          var yt = String((y && y.title) || '')
          return xt < yt ? -1 : xt > yt ? 1 : 0
        })
        return { key: key, cwd: nameOf[key] === undefined ? '' : nameOf[key], rows: rows }
      })
    }
    /**
     * 租约徽章 + 悬浮浮窗：**临时运行的是哪几个对话**。
     *
     * 徽章正文只说"几个对话"（`临时运行 · N 个对话`），用户真正要问的是"是哪几个"——
     * 浮窗一行一个对话：标题在左，所属工作区作为弱化后缀，末尾一颗「×」只放开这一个。
     * 工作区粒度下每行就是一个工作区，那一行只显示工作区名。
     *
     * 浮窗用 `position:fixed` + **视口坐标**：徽章所在的列表行是 `overflow:hidden`
     * （`.dsm-listrow-meta`），绝对定位的浮层会被裁掉（与 `SourceSelect` 的菜单同一条理由）。
     *
     * @param {{ t: Function, count: number, runtime: boolean, domain: string, key: string, details: Array<{id?: string, title?: string, cwd?: string, keys?: Array<{domain: string, key: string}>}>, onRelease?: Function, workspaceMode?: boolean }} props
     */
    function LeaseTagBadge(props) {
      var t = props.t
      var runtime = props.runtime === true
      var details = props.details || []
      // 工作区粒度：认领是**按工作区**记的 —— 徽章上的个数得跟浮窗里的行数同一个单位，
      // 否则会出现「2 个对话」配 1 行工作区（看着像漏了一条）。
      // 预览 / 测试可直接指定；正常渲染不传，读当前隔离粒度。
      var workspaceMode = typeof props.workspaceMode === 'boolean' ? props.workspaceMode : scopeIsWorkspace()
      var groups = leaseGroups(details, workspaceMode)
      var count = workspaceMode ? groups.length : props.count
      var openState = React.useState(false), open = openState[0], setOpen = openState[1]
      var posState = React.useState(null), pos = posState[0], setPos = posState[1]
      var busyState = React.useState(null), busyId = busyState[0], setBusyId = busyState[1]
      var ref = React.useRef(null)
      var popRef = React.useRef(null)
      // 浮窗是给键盘用户打开的（Enter/空格）才把焦点送进去；鼠标悬停打开时抢焦点会打断输入。
      var keyboardOpen = React.useRef(false)
      var label = workspaceMode
        ? (runtime ? t('scope.intent.leaseWs', { count: count }) : t('scope.view.leaseWs', { count: count }))
        : (runtime ? t('scope.intent.lease', { count: count }) : t('scope.view.lease', { count: count }))
      /** 指针是否还在徽章或浮窗里：浮窗是 portal，不能只看徽章的 DOM 子树。 */
      function pointerWithin(target) {
        if (!target) return false
        return (ref.current && typeof ref.current.contains === 'function' && ref.current.contains(target))
          || (popRef.current && typeof popRef.current.contains === 'function' && popRef.current.contains(target))
      }
      /** 立即收起。徽章与浮窗之间的空档由不可见的桥接条补上，不再需要关闭延迟。 */
      function closeNow() {
        keyboardOpen.current = false
        setOpen(false)
        setPos(null)
      }
      /**
       * 指针离开徽章或浮窗。relatedTarget 还在两者之内时不动 —— 那只是从徽章跨进浮窗
       * （或反过来），桥接条让这段路始终落在浮窗的命中区里。
       */
      function onLeave(e) {
        if (pointerWithin(e && e.relatedTarget)) return
        closeNow()
      }
      /** 关掉浮窗并把焦点还给徽章：键盘用户按 Escape 或再按一次 Enter 时不能把焦点丢在 body 上。 */
      function closeAndFocus() {
        closeNow()
        var el = ref.current
        if (el && typeof el.focus === 'function') el.focus()
      }
      function onBadgeKeyDown(e) {
        if (e.key === 'Escape') {
          if (open) { e.preventDefault(); closeAndFocus() }
          return
        }
        // 浮窗里的按钮自己处理 Enter/空格，别让它们冒泡成「收起浮窗」。
        if (e.target !== ref.current) return
        if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
          e.preventDefault()
          if (open) { closeAndFocus(); return }
          keyboardOpen.current = true
          setOpen(true)
        }
      }
      /**
       * 放掉**一个**对话的认领：只让它不再临时运行，其它对话照旧。
       *
       * 认领是**逐个对话**记的（会话层那条覆盖），所以放掉一个就是在那条对话的会话层
       * 写一次「关」—— 服务端随即重算租约：最后一个认领者走了，连接 / 来源就跟着停。
       * 工作区粒度下这条覆盖落在工作区上，同工作区的对话一起不再用（标题里说清楚）；
       * 没有 cwd 的会话在工作区粒度下仍是独立的会话覆盖，提示按「对话」说。
       *
       * @param {object} d 认领明细（含 `id` / `title` / `keys`）
       * @param {string} [label] 提示里用的名字
       * @param {boolean} [wholeWorkspace] 这条覆盖是否落在整个工作区上
       */
      function release(d, label, wholeWorkspace) {
        if (busyId !== null) return
        var id = String((d && d.id) || '')
        var name = String(label || (d && d.title) || id)
        // 工作区粒度的默认口径：整条覆盖落在工作区上；单个会话（没有 cwd）传 false。
        var whole = wholeWorkspace === undefined ? workspaceMode : wholeWorkspace === true
        // 调用方自带放掉动作时用它（场景层要的是"退出场景"，不是"关掉某一格"）。
        if (typeof props.onRelease === 'function') {
          props.onRelease(d)
          return
        }
        // 这一条认领落在哪几格，由**服务端**随名单一起给（`keys`）—— 来源格可能是"来源
        // 自己 + 底下那几条技能"，客户端不必（也不该）自己再猜一遍。
        var keys = (d && Array.isArray(d.keys) && d.keys.length > 0)
          ? d.keys
          : [{ domain: props.domain, key: props.key }]
        setBusyId(id)
        // 逐格写、**一次一格**：中途失败就停在那一格 —— 后面的不再写，免得「前面失败、
        // 最后一条成功」被当成整体成功（提示会说反）。
        var applied = 0
        function writeNext(i) {
          if (i >= keys.length) return Promise.resolve()
          var k = keys[i]
          return Promise.resolve()
            .then(function () {
              return apiCall('scope-set', { sessionId: id, domain: String(k.domain), key: String(k.key), value: false })
            })
            .then(function (res) {
              if (!res || res.ok === false) throw new Error(scopeErrorText(res) || t('scope.lease.unknownError'))
              applied += 1
              return writeNext(i + 1)
            })
        }
        writeNext(0).then(function () {
          // 本地先把这一条摘掉（全局快照有 150ms TTL，紧接着的重拉可能还是写前那一份）。
          scopeForgetLeaseSession(props.domain, props.key, id)
          // 整个工作区一起停时提示要说工作区，别让用户以为只关了一个对话；
          // 没有 cwd 的会话仍是单独的会话覆盖。
          showPluginToast(whole ? t('scope.lease.releasedWs', { title: name }) : t('scope.lease.released', { title: name }), 'ok')
          setTimeout(function () { refreshScope({ silent: true }) }, 400)
        }).catch(function (e) {
          if (applied > 0) {
            // 有格子已经放掉了：服务端状态变了，本地快照也得跟上；提示必须说明是**部分**完成。
            scopeForgetLeaseSession(props.domain, props.key, id)
            showPluginToast(t('scope.lease.releasePartial', { title: name, done: applied, total: keys.length }), 'warn')
            setTimeout(function () { refreshScope({ silent: true }) }, 400)
            return
          }
          showPluginToast(t('scope.lease.releaseFailed', { title: name, error: scopeErrorText(e) || t('scope.lease.unknownError') }), 'err')
        }).then(function () { setBusyId(null) })
      }
      /**
       * 量一次徽章的位置，算出浮窗放哪儿。
       *
       * 上下方向按"下方装不下且上方更宽裕才上翻"判；高度夹到那一侧的可用空间，
       * 夹住之后浮窗自己滚 —— 与 `SourceSelect` 的菜单同一条口径。
       */
      function measure() {
        var el = ref.current
        if (!el) return
        var box = el.getBoundingClientRect()
        var gap = 6
        var rowCount = workspaceMode ? groups.length : details.length
        var need = Math.min(rowCount * 28 + 16, LEASE_POP_MAX_H)
        var below = window.innerHeight - box.bottom - gap - 8
        var above = box.top - gap - 8
        var nextUp = below < need && above > below
        // 浮窗比徽章宽得多：按它自己的宽度靠右，别让它顶出窗口。
        var width = popRef.current ? popRef.current.offsetWidth : 260
        var next = {
          left: Math.max(8, Math.min(box.left, window.innerWidth - width - 8)),
          top: nextUp ? null : box.bottom + gap,
          bottom: nextUp ? window.innerHeight - box.top + gap : null,
          maxHeight: Math.max(120, Math.min(need, nextUp ? above : below)),
        }
        // 位置没变就别换新对象（滚动时每次都换会让整个浮窗重渲染一遍）。
        setPos(function (prev) {
          if (prev === null) return next
          return prev.left === next.left && prev.top === next.top && prev.bottom === next.bottom && prev.maxHeight === next.maxHeight ? prev : next
        })
      }
      React.useEffect(function () {
        if (!open) { keyboardOpen.current = false; return undefined }
        measure()
        // 键盘打开时把焦点送到第一颗「×」：否则用户按了 Enter 之后还得再按 Tab 才够得着操作。
        var focusTimer = keyboardOpen.current
          ? setTimeout(function () {
              var el = popRef.current
              var first = el && typeof el.querySelector === 'function' ? el.querySelector('button') : null
              if (first && typeof first.focus === 'function') first.focus()
            }, 0)
          : null
        // 页面滚动 / 窗口尺寸变了，浮窗要跟着徽章走 —— 否则它会停在原地，指着空气。
        var onMove = function () { measure() }
        window.addEventListener('scroll', onMove, true)
        window.addEventListener('resize', onMove)
        return function () {
          if (focusTimer !== null) clearTimeout(focusTimer)
          window.removeEventListener('scroll', onMove, true)
          window.removeEventListener('resize', onMove)
        }
      }, [open])
      var popup = null
      if (open && details.length > 0) {
        var style = { left: '0px', top: '0px', bottom: 'auto', maxHeight: '240px', visibility: 'hidden' }
        if (pos !== null) {
          style.left = pos.left + 'px'
          style.visibility = 'visible'
          style.maxHeight = pos.maxHeight + 'px'
          style.top = pos.top === null || pos.top === undefined ? 'auto' : pos.top + 'px'
          style.bottom = pos.bottom === null || pos.bottom === undefined ? 'auto' : pos.bottom + 'px'
        }
        var releaseBtn = function (d, key, label, wholeWorkspace) {
          var whole = wholeWorkspace === true
          var action = whole ? t('scope.lease.releaseWorkspace') : t('scope.lease.release')
          return h('button', {
            key: key,
            type: 'button',
            className: 'dsm-lease-pop-x',
            disabled: busyId !== null,
            title: action,
            'aria-label': action,
            onClick: function (e) { if (e && e.stopPropagation) e.stopPropagation(); release(d, label, whole) },
          }, '×')
        }
        // 工作区粒度：认领是**按工作区**记的（同工作区的对话共用一份覆盖）—— 逐个列会话标题
        // 只是噪声，列出工作区就够了。没有 cwd 的会话各自是一份独立覆盖（见 `leaseGroups`），
        // 行名用会话标题，否则 N 条都会显示成「无工作区」，根本分不出该放哪一条。
        // 会话粒度：一行一个对话，工作区作为弱化后缀跟在标题后面 —— 不另起组头，
        // 一两个对话时浮窗也就只有一两行高。
        var body = []
        if (workspaceMode) {
          groups.forEach(function (g) {
            var d = g.rows[0]
            var wsName = g.cwd !== '' ? scopeWorkspaceName(g.cwd) : String((d && d.title) || (d && d.id) || t('scope.lease.noWorkspace'))
            body.push(h('div', { key: 'w:' + g.key, className: 'dsm-lease-pop-item' },
              h('span', { className: 'dsm-lease-pop-title', title: g.cwd !== '' ? g.cwd : wsName }, wsName),
              // 工作区行顺带说清「这个工作区里有几个对话在认领它」：那颗「×」放掉的是整片。
              g.cwd !== '' ? h('span', { className: 'dsm-lease-pop-ws' }, t('scope.sessions.count', { count: g.rows.length })) : null,
              d !== undefined ? releaseBtn(d, 'x:' + g.key, wsName, g.cwd !== '') : null))
          })
        } else {
          groups.forEach(function (g, gi) {
            var wsName = g.cwd !== '' ? scopeWorkspaceName(g.cwd) : t('scope.lease.noWorkspace')
            g.rows.forEach(function (d, ri) {
              var title = String((d && d.title) || (d && d.id) || '')
              body.push(h('div', { key: 'r:' + gi + ':' + ri, className: 'dsm-lease-pop-item' },
                h('span', { className: 'dsm-lease-pop-title', title: title }, title),
                h('span', { className: 'dsm-lease-pop-ws', title: g.cwd !== '' ? g.cwd : wsName }, wsName),
                releaseBtn(d, 'x:' + gi + ':' + ri)))
            })
          })
        }
        var up = pos !== null && pos.bottom !== null && pos.bottom !== undefined
        popup = h('div', {
          className: 'dsm-lease-pop' + (up ? ' dsm-lease-pop-up' : ''),
          style: style,
          ref: popRef,
          role: 'dialog',
          'aria-label': label,
          onMouseLeave: onLeave,
          // 浮窗在徽章里面：点它不该触发行上的动作。
          onClick: function (e) { if (e && e.stopPropagation) e.stopPropagation() },
        }, h('div', { className: 'dsm-lease-pop-body' }, body))
        // 浮窗挂到 `document.body` 上：留在面板里会被祖先的 `overflow:hidden` 裁掉
        // （来源卡片就是 `overflow:hidden` —— 浮窗探出去的那截被裁掉，底下一张卡片的
        // 内容透上来，就是用户看到的「穿模」，用户 2026-11-05 实测）。
        // 拿不到 react-dom 就退回就地渲染：功能在，只是可能被裁。
        if (ReactDOM && typeof ReactDOM.createPortal === 'function' && typeof document !== 'undefined' && document.body) {
          popup = ReactDOM.createPortal(popup, document.body)
        }
      }
      return h('span', {
        className: 'dsm-tag dsm-tag-lease',
        ref: ref,
        role: 'button',
        tabIndex: 0,
        'aria-haspopup': 'dialog',
        'aria-expanded': open ? 'true' : 'false',
        onKeyDown: onBadgeKeyDown,
        onBlur: function (e) {
          if (!open) return
          // 焦点还在徽章或浮窗里（浮窗是 portal，不在徽章的 DOM 子树里）。
          if (pointerWithin(e && e.relatedTarget)) return
          // Tab 走出去了：静默收起，不把焦点抢回来。
          closeNow()
        },
        onMouseEnter: function () { keyboardOpen.current = false; setOpen(true) },
        onMouseLeave: onLeave,
      }, label, popup)
    }
    /**
     * 租约徽章（0.21.2）：**六个域共用的唯一出口** —— 同一 HTML 结构、同一 class 族、同一浮窗。
     *
     * 为什么必须共用一个函数：这六处的文案与判据曾经各写一份（技能来源用 `scope.intent.lease`，
     * 其余五处干脆没有），口径一分叉就会出现"同一件事在 MCP 页写着临时运行、在记忆页什么都不说"。
     *
     * 两种语义，靠 `count` 的**来源**区分，文案也据此分开：
     *   · 真写运行态的域（mcp / skillSources / skills）—— 传 `scopeLeaseCount(...)`，
     *     那是"有几个对话在认领、资源因此保持运行"，文案 `scope.intent.lease`；
     *   · 纯视图域（memory / subagents / quickPrompts）—— 传的也是 `scopeLeaseCount(...)`
     *     （服务端 `countViewClaims` 数的是**会话覆盖数**），文案 `scope.view.lease`。
     *
     * `count <= 0` 返回 null（不占位）；会话层一律不画（那一层只回答"本对话看到什么"，
     * 租约是全局层的解释）。
     *
     * @param {{ t: Function, domain: string, key: string, runtime: boolean, tagKey?: string }} props
     */
    function leaseTag(props) {
      var t = props.t
      var count = scopeLeaseCount(props.domain, props.key)
      if (!(count > 0)) return null
      if (scopeIsSession()) return null
      var runtime = props.runtime === true
      return h(LeaseTagBadge, {
        key: props.tagKey || undefined,
        t: t,
        count: count,
        runtime: runtime,
        details: scopeLeaseDetails(props.domain, props.key),
      })
    }
