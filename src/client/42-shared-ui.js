
/**
 * 批量开关的撤销条状态：`{ text, items, revert }`。四域共用（MCP / 技能 / 记忆）。
 *
 * **为什么是撤销条而不是确认框**：批量启停是**可逆**操作，事前拦一道只会让每次点击都多一步，
 * 而「一次改了三十条、发现改错了」才是真正需要出路的时候。所以事后给一条退路。
 *
 * **为什么没有倒计时**：最初给的是 8 秒自动消失（照 snackbar 的惯例），但那个惯例的前提是
 * 「错过也无所谓」—— 撤销条不是：它是这次批量操作**唯一的**补救通道，错过就永久失去，
 * 背后可能是几十项改动。而 8 秒的预算还会被别的东西吃掉 —— 用户先要读完旁边的结果提示，
 * 才开始判断「我是不是改错了」，判断本身需要时间。所以改成常驻：直到点「撤销」、点「×」、
 * 或发起新的批量操作（新的替换旧的）。切页签仍会清掉（页面是条件渲染），但那个时点已经
 * 隔得够久，算合理的自然失效。
 *
 * `items` 记的是**操作前**的状态，`revert(item)` 把一条写回原值 —— 撤销复用同一批 op，
 * 不需要服务端新增回滚接口，也就不会出现「回滚接口与写入接口口径不一致」这类新问题。
 */
function useUndoState() {
  var pair = React.useState(null)
  var setUndo = pair[1]
  /** 主动收起撤销条（不想要这条退路时）。 */
  function dismiss() { setUndo(null) }
  return [pair[0], setUndo, dismiss]
}
/**
 * 搜索框的防抖值：输入框继续用 `query`（受控，打字不掉字），**过滤用返回值** ——
 * 每次按键都全量过滤一遍大列表是白费的，用户停手 200ms 才更新一次。
 *
 * 只跟 `value` 走：页面自己的定时轮询 / 手动刷新改的是数据，不是输入框的值，所以
 * 轮询不会把防抖计时重置（也不会吞掉用户正在输入的词）。
 */
function useDebouncedValue(value, delay) {
  var wait = delay === undefined ? 200 : delay
  var pair = React.useState(value)
  var debounced = pair[0], setDebounced = pair[1]
  React.useEffect(function () {
    if (debounced === value) return undefined
    var timer = setTimeout(function () { setDebounced(value) }, wait)
    return function () { clearTimeout(timer) }
  }, [value, debounced, wait])
  return debounced
}
/**
 * 撤销条本体：一句话 + 一个「撤销」按钮 + 一个「×」收起按钮。
 *
 * 样式用 `dsm-warning`（琥珀边框 + 琥珀提示句 + 淡琥珀底，见 10-css.js）：它是这次批量
 * 操作**唯一**的补救通道，而原先的灰边框灰字与旁边的普通回执长得一样，扫一眼根本不会
 * 注意到（用户 2026-09-19：「边框和提示句变成黄色的更醒目」）。按钮保持常规样式 ——
 * 整条都染黄会让"可点的动作"和"要读的提示"分不开。
 */
function UndoBar(props) {
  if (!props.undo) return null
  return React.createElement('div', { className: 'dsm-feedback dsm-undo dsm-warning', role: 'status' },
    React.createElement('span', { className: 'dsm-undo-text' }, props.undo.text),
    React.createElement('button', {
      type: 'button', className: 'dsm-btn dsm-btn-secondary',
      disabled: props.busy === true,
      onClick: props.onUndo,
    }, props.t('undo.action')),
    React.createElement('button', {
      type: 'button', className: 'dsm-undo-close',
      // 视觉上是「×」，屏幕阅读器读不到字形，所以要 aria-label；title 顺带给鼠标用户一个提示。
      'aria-label': props.t('undo.dismiss'), title: props.t('undo.dismiss'),
      onClick: props.onClose,
    }, '×'))
}
/**
 * 逐条写回原值，返回失败条数。
 * 并发提交而非顺序：这些 op 在服务端各自走写队列，天然串行，顺序提交只会拉长等待。
 */
function runUndo(entry) {
  return Promise.all(entry.items.map(function (item) {
    return entry.revert(item)
      .then(function (res) { return res && res.ok === false ? 1 : 0 })
      .catch(function () { return 1 })
  })).then(function (codes) {
    var failed = 0
    for (var i = 0; i < codes.length; i++) failed += codes[i]
    return failed
  })
}
    // 弹窗的键盘行为（Esc 关闭 / Tab 焦点陷阱）在**模块作用域**（本文件顶部「弹窗键盘行为」
    // 一节，20-helpers.js）—— 兼容页在 `apply` 之外，它的手工弹窗与 `Modal` 共用这三个函数。

    /**
     * 「亮着的排在前面」，但**序是定好的**（取代原先每渲染重排的 `enabledFirst`）。
     *
     * 用户 2026-10-12 两条口径：「当时选择时不用置顶，刷新或者重新打开这个功能页才置顶」。
     * 原先每渲染一次就照当前状态分区，于是开关一打、行当场跳位 —— 连着勾几条时点不准，
     * 列表也在晃。这里给每个条目记**第一次被看到时**的序（当时亮着 = 0），之后一律按那个
     * 序排，同半区内保持原有相对次序（`i` 兜底，等价于原先"稳定分区"的语义）。
     *
     * `rank` 由 `useRank()` 给出：**一页一张表，随组件挂载而生**。所以重新定序的时机就是
     * 重新挂载 —— 浏览器刷新、或从别的页签切回来（各页的刷新都是重新拉数据、不换组件）。
     * 返回新数组：入参多是 React state 里的数组，就地改会让列表在别处一起变。
     */
    function rankedFirst(rank, idOf, items, isOn) {
      var list = items || [];
      var table = rank.table;
      return list.map(function (item, i) {
        var k = String(idOf(item));
        if (table[k] === undefined) table[k] = isOn(item) ? 0 : 1;
        return { item: item, rank: table[k], i: i };
      }).sort(function (a, b) { return a.rank - b.rank || a.i - b.i; }).map(function (x) { return x.item });
    }
    /** 一页一张定序表（见 rankedFirst）。组件卸载即丢弃，重挂载 = 重新定序。 */
    function useRank() {
      var ref = React.useRef(null);
      if (!ref.current) ref.current = { table: {} };
      return ref.current;
    }

    // （FLIP 滑移动画与 `useFlipReorder` / `FLIP_MS` / 行上的 data-flip-* 锚点已整体删除：
    //  它是为「开关一打、行当场换位」那套重排做的补偿，而 2026-10-12 起列表改成定序
    //  （rankedFirst：当场不重排，重新挂载才置顶）—— 行不再动，动画就没有触发的时候，
    //  留着只剩成本。）

    // SourceSelect 已上移 20 片（2026-10-11 切片五）：兼容页的下拉也要收编到这里，
    // 而 apply 作用域的声明对兼容页不可见。
    // 场景输入（combobox）：既能从已有场景里挑，也能直接手输一个新场景名——
    // 宿主 rules-create 用 mkdir(recursive) 落盘，所以「自定义场景」无需先建目录。
    //
    // `onPickFolder` 是可选的第二颗按钮（0.18.5，会话导入选工作区）：选项来自登记列表，但用户
    // 也可能要挑一个从没登记过的目录，那就得走目录浏览器。它渲染在 .dsm-combo-row **里面**
    // 而不是外面 —— .dsm-field 是列向 flex，放外面会掉到下拉框下方；而 .dsm-select-menu 相对
    // .dsm-select 绝对定位，另起一行就没有对齐的锚点了。两颗都是 .dsm-btn-secondary，同高。
    function SceneCombo(props) {
      var state = react.useState(false), open = state[0], setOpen = state[1], ref = react.useRef(null);
      react.useEffect(function () { if (!open) return undefined; function close(event) { if (!ref.current || !ref.current.contains(event.target)) setOpen(false); } document.addEventListener("pointerdown", close); return function () { document.removeEventListener("pointerdown", close); }; }, [open]);
      var options = props.options || [];
      return h("div", { className: "dsm-select", ref: ref },
        h("div", { className: "dsm-combo-row" },
          h("input", { className: "dsm-control" + (props.invalid ? " dsm-rule-invalid" : ""), type: "text", value: props.value || "", placeholder: props.placeholder, "aria-label": props.label, onChange: function (e) { props.onChange(e.target.value); } }),
          h("button", { type: "button", className: "dsm-btn dsm-btn-secondary", "aria-haspopup": "listbox", "aria-expanded": open, disabled: props.disabled || !options.length, onClick: function () { setOpen(!open); } }, props.browseLabel),
          // 开目录浏览器前先收菜单：这颗按钮在 ref 里面，document 上那个 pointerdown 关闭器不会替我关。
          props.onPickFolder ? h("button", { type: "button", className: "dsm-btn dsm-btn-secondary", title: props.pickFolderTitle, disabled: props.disabled === true, onClick: function () { setOpen(false); props.onPickFolder(); } }, props.pickFolderLabel) : null),
        open && options.length ? h("div", { className: "dsm-select-menu", role: "listbox" }, options.map(function (o) { return h("button", { key: o.value, type: "button", role: "option", className: "dsm-option", "aria-selected": o.value === props.value, onClick: function () { props.onChange(o.value); setOpen(false); } }, o.label); })) : null);
    }
    function GithubMark16() { return h("svg", { viewBox: "0 0 16 16", width: 16, height: 16, "aria-hidden": true, focusable: "false" }, h("path", { fill: "currentColor", d: "M8 0a8 8 0 0 0-2.53 15.59c.4.074.547-.173.547-.385 0-.19-.007-.693-.01-1.36-2.226.484-2.695-1.073-2.695-1.073-.364-.924-.89-1.17-.89-1.17-.726-.496.055-.486.055-.486.803.056 1.225.824 1.225.824.714 1.223 1.872.87 2.328.665.072-.517.28-.87.508-1.07-1.777-.202-3.645-.888-3.645-3.956 0-.874.31-1.588.823-2.148-.083-.202-.357-1.017.078-2.12 0 0 .672-.215 2.2.82A7.65 7.65 0 0 1 8 4.8c.68.003 1.365.092 2.004.27 1.527-1.035 2.197-.82 2.197-.82.437 1.103.162 1.918.08 2.12.513.56.822 1.274.822 2.148 0 3.076-1.872 3.752-3.654 3.95.288.248.544.735.544 1.482 0 1.07-.01 1.932-.01 2.195 0 .214.144.463.55.384A8.001 8.001 0 0 0 8 0Z" })); }
    /**
     * 「检查更新」图标（0.21.2）：**向上的箭头 + 下面一横**，与 GithubMark16 同为 16×16。
     *
     * 形状是用户 2026-10-22 定的（「一个向上的箭头，下面一横这样更好」）：箭头表示"有新版本
     * 可以往上走"，那一横是"底座/当前版本"，合起来就是通用的"更新/升级"符号。比旋转箭头好读
     * —— 圆弧箭头在 16px 里只剩一个带缺口的圆圈，箭头根本看不出是箭头（试过，用户否了）。
     *
     * 尺寸是照着 16px 下的可读性定的：描边 2、箭头底边 7.2 宽、底座 10.8 宽，视觉分量与旁边
     * 实心的 GitHub 标接近；描边用 currentColor，hover / 压暗时整套一起变色。
     */
    function UpdateMark16() {
      return h("svg", { viewBox: "0 0 16 16", width: 16, height: 16, "aria-hidden": true, focusable: "false" },
        h("path", { d: "M8 2.8v7.4M4.4 6.2 8 2.8l3.6 3.4", fill: "none", stroke: "currentColor", "stroke-width": 2, "stroke-linecap": "round", "stroke-linejoin": "round" }),
        h("path", { d: "M2.6 13h10.8", fill: "none", stroke: "currentColor", "stroke-width": 2, "stroke-linecap": "round" }))
    }
    /**
     * 弹窗原语。`list: true` 时走「列表类」三段式：固定头 / 滚动体 / 固定底，
     * 配 `.dsm-modal-list`（宽高都固定），滚动只发生在 body 这一层 —— 条目数变化时
     * 弹窗不跳、也不会出现嵌套滚动条。普通表单/确认类**不传 list**，结构保持原样。
     */
    /**
     * 工具描述：超过两行才默认只显示两行，点「展开」看全文。
     *
     * 为什么需要：MCP 工具描述动辄几百字（官方 server 的说明普遍很长），全展开会把详情弹窗
     * 撑成一面墙，用户反而找不到工具名。截断 + 展开把「扫一遍有哪些工具」和「细读某一个」
     * 分成两步。纯 CSS 行数裁剪（`-webkit-line-clamp`），不做字符截断 —— 展开时给的是原文，
     * 所以宿主的 `toolDescriptionMaxLength` 设置不影响这里（默认 0 = 不截断）。
     *
     * 按钮只按**真实溢出**显示：短的（哪怕字数不少、两行放得下）不给按钮 —— 字符数阈值
     * 会造出「点了没任何变化」的死按钮。收起态才量（展开后不裁剪，scrollHeight 不再代表
     * 被裁掉的高度）；没有 DOM（测试里的假 dispatcher）时 ref 为空，静默跳过。
     */
    function ToolDesc(props) {
      var openState = react.useState(false)
      var open = openState[0]
      var setOpen = openState[1]
      var overState = react.useState(false)
      var overflow = overState[0]
      var setOverflow = overState[1]
      var ref = react.useRef(null)
      var text = String(props.text || '')
      react.useEffect(function () {
        if (open) return
        var el = ref.current
        if (!el || typeof el.scrollHeight !== "number" || typeof el.clientHeight !== "number") return
        setOverflow(el.scrollHeight > el.clientHeight + 1)
      }, [text, open])
      return h("div", { className: "dsm-tool-desc-wrap" },
        h("div", { ref: ref, className: "dsm-tool-desc" + (open ? "" : " dsm-tool-desc-clamp") }, text),
        overflow ? h("button", {
          type: "button",
          className: "dsm-tool-desc-toggle",
          onClick: function () { setOpen(!open) },
        }, open ? props.collapseLabel : props.expandLabel) : null)
    }

    /**
     * 「令牌没过」提示条的唯一形态：一句话 + 右侧「填写令牌」。
     *
     * 由 `Modal`（弹窗打开时）或 `ToolsSection`（没有弹窗时）渲染 —— 同时只渲染一份。
     * 见模块顶部 gateText 的说明。
     *
     * 用**告警色**而不是错误色（用户 2026-10-12：「改成黄色警告风格」）：它不是"操作失败"，
     * 而是"还差一步"—— 令牌没验过这件事用户自己能解决，而且顶部那条横幅本来就是琥珀色，
     * 两处同一件事不该一个红一个黄。错误色留给真正的失败（`.dsm-error`）。
     */
    function tokenGateRow(text, t) {
      return h('div', { className: 'dsm-feedback dsm-warning dsm-feedback-row', role: 'alert' },
        h('span', { className: 'dsm-feedback-text' }, text),
        h('button', { type: 'button', className: 'dsm-btn dsm-btn-secondary', onClick: openTokenPanel }, t('token.jump')))
    }
    /**
     * 令牌提示的渲染入口：读那份集中状态（而不是"谁拿到这句话谁渲染"）。
     *
     * 为什么不能靠各页把文本交给 `Notice`：页面各有各的错误渲染写法（有的走 `Notice`、
     * 有的是裸 div、有的只把错误塞进自己的 state），漏一个地方用户就看不到提示，
     * 而且完全看不出为什么（2026-09-19 实测漏了十来个弹窗）。改成集中一份之后，
     * 提示的可见性与"哪个页面怎么渲染错误"彻底无关。
     *
     * @param {object} props 组件 props
     * @param {Function} props.t 取词函数。
     * @param props.pageLevel 页面级那份：**有弹窗打开时让位**给弹窗里那份（否则同一条话
     *   会在弹窗里外各出现一次，弹窗背后那份还被遮罩压暗）。
     */
    function TokenGateNotice(props) {
      var gate = useGateSnapshot()
      if (!gate.text) return null
      if (props && props.pageLevel && gate.modalDepth > 0) return null
      return tokenGateRow(gate.text, props.t)
    }
    /**
     * 「填写令牌」弹窗（用户 2026-10-12 提案：横幅那颗键点开一个弹窗，填对自动关）。
     *
     * 为什么是弹窗而不是"跳到设置 → 工具管理 → 兼容"：那条路要求设置面板已经挂载
     * （`navigateToTab` 只在 ToolsSection 挂载时才有值），从对话页点它就得先想办法把宿主的
     * 设置对话框打开 —— 宿主没有这个服务，只能去 DOM 里认领它自己的设置导航行，又脆又绕。
     * 一个自包含的输入框把整条依赖都去掉了：不碰宿主 DOM、不需要跳页、也不必知道用户当时
     * 在哪一页（横幅是在**任何**页面都能出现的）。
     *
     * 它做的是**解锁**（本次进程填一次），不是改配置：横幅出现的条件就是"宿主配了令牌、
     * 本次启动还没验过"。改配置（换 / 关 / 删）仍然留在兼容页那四态弹窗里 —— 那是持久改动，
     * 带"要重启 DSH 才生效"这类后果，不该塞进一个从横幅弹出来的小框。
     *
     * 字段与按钮与兼容页的解锁面板**逐字同源**（`type=password` + `compat.token.placeholder`
     * + `compat.token.save`「解锁」）：两处填令牌的手感不该有差别。锁态口径也共用
     * `applyTokenStatusSideEffects`，不在这里另判一遍。
     *
     * props：`t` / `onClose`。
     */
    function TokenUnlockDialog(props) {
      var t = props.t
      var draft = React.useState('')
      var value = draft[0], setValue = draft[1]
      var busyState = React.useState(false)
      var busy = busyState[0], setBusy = busyState[1]
      var errState = React.useState(null)
      var err = errState[0], setErr = errState[1]
      var inputRef = React.useRef(null)
      // 打开就聚焦：这个框唯一的用途就是"把一串东西粘进去"。
      React.useEffect(function () { if (inputRef.current) inputRef.current.focus() }, [])
      var submit = function () {
        if (busy) return
        var v = String(value || '').trim()
        if (!v) { setErr(t('compat.token.empty')); return }
        setBusy(true)
        setErr(null)
        // 先把令牌交给本进程（写内存 + 本机存储，并顺手收掉"去填令牌"那句提示），再问宿主
        // 认不认 —— 与兼容页 saveToken 同一顺序。
        setAccessToken(v)
        apiCall('token-status', {}).then(function (r) {
          setBusy(false)
          if (!r || !r.ok) { setErr(t('compat.token.failed')); return }
          // 锁态与提示的口径只有一处（见 applyTokenStatusSideEffects），与兼容页同源。
          applyTokenStatusSideEffects(r)
          // 宿主认可 = 用户要的"输入正确后自动关闭"。锁一解，横幅自己就消失了（同一份锁态）。
          if (r.accepted === true) { props.onClose(); return }
          if (r.hostConfigured !== true) { setErr(t('compat.token.noHost')); return }
          setErr(t('compat.token.mismatch'))
        }).catch(function (e) { setBusy(false); setErr(errMsg(e)) })
      }
      return h(Modal, { t: t,
        className: 'dsm-modal-sm',
        title: t('token.dialog.title'),
        closeLabel: t('btn.close'),
        // 这个框里不挂那条「缺少访问令牌，或令牌不对 + 填写令牌」的提示条（用户 2026-10-12）：
        // 用户已经站在"填令牌"这件事里面了，再提示一次"还差令牌"、再给一颗同样通向这里的按钮，
        // 是自指。横幅/页面级那份照旧 —— 它们才是"你还没填"的地方。
        hideGateNotice: true,
        onClose: function () { if (!busy) props.onClose() },
      },
        h('input', {
          ref: inputRef,
          className: 'dsm-control' + (err ? ' dsm-rule-invalid' : ''),
          type: 'password',
          value: value,
          placeholder: t('compat.token.placeholder'),
          'aria-label': t('compat.token'),
          onChange: function (e) { setValue(e.target.value); setErr(null) },
          // 回车 = 解锁（与兼容页解锁面板同一口径：按钮与回车行为一致）。
          onKeyDown: function (e) { if (e.key === 'Enter') submit() },
        }),
        err ? h('p', { className: 'dsm-rule-hint' }, err) : null,
        h('div', { className: 'dsm-modal-actions' },
          h('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: busy, onClick: function () { props.onClose() } }, t('btn.cancel')),
          h('button', { type: 'button', className: 'dsm-btn', disabled: busy || !String(value || '').trim(), onClick: submit }, t('compat.token.save'))))
    }
    /**
     * 空态组件（REDESIGN §4.4，全站复用）：16px 线性图标（tertiary）+ 一句话（12 tertiary），
     * 高度 clamp 120~160、垂直居中。禁止「标题 + 巨大空白」；有出路时给一颗 quiet 按钮。
     * `icon` 缺省用一只中性「空盒」线性图标；传 null 可不带图标。
     */
    function EmptyState(props) {
      var icon = props.icon === null ? null : (props.icon || EmptyState.boxIcon)
      return h('div', { className: 'dsm-empty-state' },
        icon ? h('span', { className: 'dsm-empty-state-icon', 'aria-hidden': 'true' }, icon) : null,
        h('p', { className: 'dsm-empty-state-text' }, props.text),
        props.action ? h('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: props.action.disabled === true, onClick: props.action.onClick }, props.action.label) : null)
    }
    EmptyState.boxIcon = h('svg', { viewBox: '0 0 16 16', width: 16, height: 16, focusable: 'false' },
      h('path', {
        d: 'M2.5 6.5V13A1 1 0 0 0 3.5 14H12.5A1 1 0 0 0 13.5 13V6.5M2.5 6.5L4.5 2.5H11.5L13.5 6.5M2.5 6.5H6A2 2 0 0 0 10 6.5H13.5',
        fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
      }))
    // RowSelect 已上移 20 片（2026-10-11 切片五）：快照导入预览（兼容页）也要用行选择。
    /**
     * 行状态点（REDESIGN §3.4，切片三）：6px 圆点替代「启用 / 未启用 / 已连」这类
     * 只会复述开关状态的装饰性标签 —— 开关本身就是状态，标签只该留给需要处理的事。
     * tone：ok=启用/已连（success）、idle=默认/未启（灰）、bad=失败/丢失（error）、
     * warn=当前不能用但不是故障、busy=进行中（闪）。
     *
     * `scoped`（0.21.2）：这一行的值来自**本会话覆盖** → 点染绿（来源），形状/大小不变。
     * 用户 2026-10-19 裁定：来源一律标在圆点上，开关不染色（见 20-helpers 的 Switch）；
     * 2026-10-20 二次裁定：全局与会话**统一绿色**，不再分深浅。
     * 读屏读不到颜色：title 必填（role=img + aria-label 同源，与状态点同一口径）。
     */
    function StatusDot(props) {
      return h('span', {
        className: 'dsm-dot dsm-dot-' + (props.tone || 'idle') + (props.scoped === true ? ' dsm-dot-scoped' : ''),
        role: 'img',
        'aria-label': props.title,
        title: props.title,
      })
    }
    // PageHead（页头，REDESIGN §3）在 20-helpers（factory 作用域）：兼容页（apply 之外）
    // 的单行页头也要用它，apply 侧声明对 factory 作用域不可见 —— 与 ModalCloseButton
    // 同一条边界（2026-10-11 切片五修正：切片三把它落在这里，兼容页一打开就白屏）。
    /**
     * 列表工具条（REDESIGN §3.3，2026-10-11 切片四）：页头之下、列表之上的那一层 ——
     * 搜索 / 筛选住 `children`，全选与批量动作住 `batch`（右侧成组，「出现选中时才有的
     * 批量按钮」也在这里）。八页共用一个出口，禁止页面私拼同款 DOM（§12.6）。
     */
    function Toolbar(props) {
      return h('div', { className: 'dsm-filters' },
        props.children,
        props.batch ? h('div', { className: 'dsm-toolbar-batch' }, props.batch) : null)
    }
    /**
     * 列表行（REDESIGN §3.4，2026-10-11 切片四）：48px 两行制 ——
     *   行1  状态点 + 名称(13/600) + 至多 1 个「需要处理」的 tag
     *   行2  元信息(12 弱色，截断 + title)
     * 右侧：常驻开关（`side` 槽）+ quiet 24px 次级动作组。动作组怎么摆由页面定：
     * 2026-10-11 裁的是「不做悬停浮现」（划动时行尾乱闪），2026-10-16 记忆页改成收进
     * 一颗 RowMenu（⋯）—— 一行三颗控件、删除常年红框，一屏只剩边框。两条都不往 `actions`
     * 里塞 hover 才出现的按钮。删除类一律 quiet-danger。
     * 去卡片：行本身不描边，行间 1px 分隔线由容器负责（`.dsm-list` 或分组卡的
     * `.dsm-source-body` 里「.dsm-listrow + .dsm-listrow」），容器才带边框与圆角。
     * 状态点单独一列（`dots`）：名称与元信息都从同一竖线起步 —— 点挂在名字前会造出
     * 「名称比描述右移一格」的错位（dsm-dot-indent 当初修的就是它），把点拎出主列后
     * 两行天然对齐。传空数组 = 保留点槽（同一页里带 tag 的行与带点的行左缘对齐）。
     *
     * props：`dots`（状态点，可省=无点列）/ `name` / `nameTitle` / `nameAfter`
     * （名称**紧邻**之后的一件小东西，如记忆行的体积标签；与 `tag` 分开是因为 `tag` 的契约是
     * 「至多 1 个需要处理的 tag」——状态类，而这个是量值类，两者可能同时出现）/ `tag` / `meta`
     * （字符串或节点数组；空不渲染）/ `metaTitle` / `extra`（行2 之下的追加行，如体检
     * 结果、⚠ 提示）/ `leading`（行首件，会话页勾选框；切片五换 RowSelect）/ `side`
     * （开关等常驻件）/ `actions`（quiet 24px 按钮数组）/ `onToggle`（整行可点勾选，见上）。
     */
    function ListRow(props) {
      // `onToggle` = 整行可点勾选（会话页要的"点哪儿都算勾上"）。行的可访问控件仍是行首那颗
      // RowCheck（role=checkbox），行本身不重复挂 role —— 两个 checkbox 指向同一件事更糟。
      // 右侧那一栏（开关 / 恢复 / 删除）整块挡掉冒泡：点按钮不该顺带改勾选。
      var pickable = typeof props.onToggle === 'function'
      var swallow = function (e) { e.stopPropagation() }
      var pick = pickable ? function (e) {
        // 拖选文字不算勾选：这一页的行 2 就是给人复制的目录串，选完松手却多出一个勾，
        // 比少一个可点区域糟得多。
        var sel = window.getSelection ? window.getSelection() : null
        if (sel && String(sel).trim() && e.currentTarget.contains(sel.anchorNode)) return
        props.onToggle()
      } : undefined
      return h('div', {
        className: 'dsm-listrow' + (props.className ? ' ' + props.className : '') + (pickable ? ' dsm-listrow-pick' : ''),
        onClick: pick,
      },
        props.leading || null,
        props.dots !== undefined ? h('div', { className: 'dsm-listrow-dots' }, props.dots) : null,
        h('div', { className: 'dsm-listrow-main' },
          h('div', { className: 'dsm-listrow-name-row' },
            typeof props.name === 'string'
              ? h('span', { className: 'dsm-listrow-name', title: props.nameTitle || props.name }, props.name)
              : h('span', { className: 'dsm-listrow-name' }, props.name),
            props.nameAfter || null,
            props.tag || null),
          props.meta ? h('div', { className: 'dsm-listrow-meta', title: props.metaTitle || undefined },
            // 字符串元信息包一层可收缩 span：flex 容器本身不吃 text-overflow，
            // 不包的话长描述只会被硬裁、没有省略号。
            typeof props.meta === 'string' ? h('span', { className: 'dsm-listrow-meta-desc' }, props.meta) : props.meta) : null,
          props.extra || null),
        (props.side || props.actions) ? h('div', { className: 'dsm-listrow-side', onClick: pickable ? swallow : undefined },
          props.side || null,
          props.actions ? h('div', { className: 'dsm-listrow-actions' }, props.actions) : null) : null)
    }
    /**
     * 行尾「⋯」菜单（用户 2026-10-16：记忆页每行三颗控件、删除常年红框，一屏看下来只剩边框）。
     * 一行只留**一颗**常驻控件（开关），编辑 / 删除这类次级动作收进这一颗入口。
     * 定位抄 SourceSelect：`position:fixed` + 打开时量一次 + 滚动/缩放重量 —— 分组卡带
     * `overflow:hidden`，absolute 会被裁成"点一下闪一下"（2026-10-12 那条）。菜单右缘对齐
     * 触发器右缘（往左长），因为它总贴在行的最右边。
     * 菜单节点 portal 到 `document.body`：留在 `.dsm-rowmenu` 里时，祖先若成为 fixed 包含块
     * （`contain` / `transform` 等）或建立层叠上下文，按视口量出来的坐标会被二次偏移或盖住。
     * 拿不到 react-dom 时就地渲染，功能仍在。
     * 键盘：打开即聚焦第一项，↑↓ 在项间走，Esc 关掉并把焦点还给触发器。
     * props：`label`（触发器的 aria-label / title，带行名）/ `items`
     * `[{key,label,onClick,danger?,disabled?}]` / `disabled?`（整颗入口禁用）。
     */
    function RowMenu(props) {
      var st = react.useState(false), open = st[0], setOpen = st[1]
      var ps = react.useState(null), pos = ps[0], setPos = ps[1]
      var wrapRef = react.useRef(null), menuRef = react.useRef(null), triggerRef = react.useRef(null)
      var items = props.items || []
      var MENU_W = 148
      function measure() {
        var el = wrapRef.current
        if (!el) return
        var box = el.getBoundingClientRect()
        var need = Math.min(items.length * 34 + 14, MENU_MAX_H)
        var gap = 4
        var below = window.innerHeight - box.bottom - gap - 8
        var above = box.top - gap - 8
        var nextUp = below < need && above > below
        var left = Math.max(8, Math.min(box.right - MENU_W, window.innerWidth - MENU_W - 8))
        var next = {
          left: left, up: nextUp,
          top: nextUp ? null : box.bottom + gap,
          bottom: nextUp ? window.innerHeight - box.top + gap : null,
          maxHeight: Math.max(96, Math.min(need, nextUp ? above : below)),
        }
        setPos(function (prev) {
          return prev && prev.left === next.left && prev.top === next.top && prev.bottom === next.bottom && prev.maxHeight === next.maxHeight ? prev : next
        })
      }
      react.useEffect(function () {
        if (!open) return undefined
        measure()
        function close(event) {
          var target = event.target
          if (wrapRef.current && wrapRef.current.contains(target)) return
          if (menuRef.current && menuRef.current.contains(target)) return
          setOpen(false)
        }
        document.addEventListener('pointerdown', close)
        window.addEventListener('resize', measure)
        window.addEventListener('scroll', measure, true)
        return function () {
          document.removeEventListener('pointerdown', close)
          window.removeEventListener('resize', measure)
          window.removeEventListener('scroll', measure, true)
        }
      }, [open])
      // 打开的那一帧聚焦第一条可用项：菜单是给键盘用户的一条路，不能开完还停在触发器上。
      react.useEffect(function () {
        if (!open || !menuRef.current) return
        var first = menuRef.current.querySelector('[role=menuitem]:not([disabled])')
        if (first) first.focus()
      }, [open])
      function onMenuKeyDown(event) {
        var key = event.key
        if (key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'Home' && key !== 'End') return
        event.preventDefault()
        var nodes = Array.prototype.slice.call(menuRef.current ? menuRef.current.querySelectorAll('[role=menuitem]') : [])
        if (!nodes.length) return
        var at = nodes.indexOf(document.activeElement)
        var next = key === 'Home' ? 0 : key === 'End' ? nodes.length - 1
          : key === 'ArrowDown' ? (at < 0 ? 0 : (at + 1) % nodes.length)
            : (at <= 0 ? nodes.length - 1 : at - 1)
        nodes[next].focus()
      }
      // 挂到 body 后菜单与宿主浮层同层比较：1300 压过设置弹窗（1000）、租约浮窗（1200）与 toast（1250）。
      var menuStyle = pos
        ? {
          position: 'fixed', zIndex: 1300, left: pos.left + 'px', width: MENU_W + 'px',
          top: pos.top === null ? 'auto' : pos.top + 'px',
          bottom: pos.bottom === null ? 'auto' : pos.bottom + 'px',
          maxHeight: pos.maxHeight + 'px',
        }
        : { position: 'fixed', zIndex: 1300, left: '-9999px', top: '-9999px', width: MENU_W + 'px', maxHeight: MENU_MAX_H + 'px' }
      var menu = open ? h('div', { className: 'dsm-select-menu', role: 'menu', ref: menuRef, style: menuStyle, onKeyDown: onMenuKeyDown },
        items.map(function (it) {
          return h('button', {
            key: it.key, type: 'button', role: 'menuitem',
            className: 'dsm-option' + (it.danger ? ' dsm-option-danger' : ''),
            disabled: it.disabled === true, title: it.title || undefined,
            onClick: function () { setOpen(false); if (triggerRef.current) triggerRef.current.focus(); it.onClick() },
          }, it.label)
        })) : null
      // 菜单挂到 body：留在 `.dsm-rowmenu` 内会被祖先的包含块 / 层叠上下文 / 裁剪影响，
      // fixed 菜单的视口坐标就失效了。拿不到 react-dom 时就地渲染，功能仍在。
      if (menu && ReactDOM && typeof ReactDOM.createPortal === 'function' && typeof document !== 'undefined' && document.body) {
        menu = ReactDOM.createPortal(menu, document.body)
      }
      return h('div', { className: 'dsm-rowmenu', ref: wrapRef },
        h('button', {
          type: 'button', className: 'dsm-rowmenu-btn', ref: triggerRef,
          'aria-haspopup': 'menu', 'aria-expanded': open, 'aria-label': props.label, title: props.label,
          disabled: props.disabled === true,
          onClick: function () { if (!open) measure(); setOpen(!open) },
        }, h(MoreIcon, { size: 14 })),
        menu)
    }
    /**
     * 列表四态（REDESIGN §12.2，2026-10-11 切片四）：加载 / 空 / 无结果 / 失败 / 有数据，
     * 全站同一套表现 —— 加载 = 一行弱色文字（**不做骨架屏**，§12.8）；空 / 无结果 / 失败 =
     * EmptyState，有出路时带一颗 quiet 按钮（无结果 → 清除筛选；失败 → 重试 —— 这是
     * 错误恢复入口，不属于已裁掉的常驻刷新）；有数据 = 原样渲染 children。
     *
     * 失败态的令牌口径：加载失败可能是「令牌没过」—— 那句话由页面级 TokenGateNotice
     * 渲染（带「填写令牌」直达），这里识别出来后只给通用一句 + 重试，同一句红字不在
     * 两处逐字重复。
     *
     * props：`t`（取词）/ `state`（'loading' | 'empty' | 'search' | 'error' | 'data'）/
     * `text`（empty/search/error 的说明；search/error 缺省走词典）/ `onRetry`（失败态的
     * 重试回调，缺省不渲染按钮）/ `onClearFilter`（无结果态的清除筛选回调）/ `action`
     * （空态出路 {label, onClick, disabled}，如「去新增」）/ `busy`（重试进行中置灰）/
     * `children`（state === 'data' 时的列表本体）。
     */
    function ListStates(props) {
      var t = props.t
      if (props.state === 'loading') return h('div', { className: 'dsm-empty' }, props.text || (t ? t('list.loading') : '…'))
      if (props.state === 'error') {
        var errText = props.text
        if (typeof errText === 'string' && isTokenGateText(errText)) errText = t ? t('list.error') : ''
        return h(EmptyState, {
          text: errText || (t ? t('list.error') : ''),
          action: props.onRetry ? { label: t('list.retry'), onClick: props.onRetry, disabled: props.busy === true } : undefined,
        })
      }
      if (props.state === 'search') {
        return h(EmptyState, {
          text: props.text || (t ? t('list.noMatch') : ''),
          action: props.onClearFilter ? { label: t('list.clearFilter'), onClick: props.onClearFilter } : undefined,
        })
      }
      if (props.state === 'empty') return h(EmptyState, { text: props.text, action: props.action })
      return h(react.Fragment, null, props.children)
    }
    /**
     * 同名退号：`测` → `测（1）` → `测（2）`…（全角括号，用户 2026-10-14 定的写法）。
     *
     * `taken` 是「已经被占用的名字」集合 —— 数组按值判、对象按键判，两种写法在各调用点
     * 手头的数据形状不同（一处是 `list.map(name)`，一处是现拼的字典），这里一并收下。
     *
     * `style`：`'paren'`（缺省）= 全角括号，用在**名字即文件名**的三个域（记忆 / 场景 /
     * 子智能体）；`'dash'` = 半角连字符，只有技能域用 —— 技能名必须过 `KEBAB_RE`
     * （`^[a-z0-9]+(?:-[a-z0-9]+)*$`），全角括号会被 `toKebab` 抹成 `-`，写出来是
     * `foo-1` 而不是 `foo（1）`，不如一开始就按 `-1` 退号，省得"看着叫甲、落盘叫乙"。
     *
     * 上限 999 只是兜底：真到那里说明有一千条同名，再往后试没有意义。
     */
    function uniqueName(raw, taken, style) {
      var isArray = Array.isArray(taken)
      // `hasOwnProperty` 而不是 `!!taken[n]`：占用表是各调用点现拼的普通对象，直接取属性会
      // 把原型上的东西（`constructor` / `toString` / `__proto__`）算成"已被占用" —— 用户给
      // 记忆起名叫 `constructor` 就会被莫名退号。
      var has = isArray
        ? function (n) { return taken.indexOf(n) >= 0 }
        : function (n) { return !!taken && Object.prototype.hasOwnProperty.call(taken, n) }
      var name = String(raw == null ? '' : raw).trim()
      if (!has(name)) return name
      var dash = style === 'dash'
      for (var i = 1; i <= 999; i += 1) {
        var candidate = dash ? name + '-' + i : name + '（' + i + '）'
        if (!has(candidate)) return candidate
      }
      return name
    }
    /**
     * 「已存在同名 X」确认弹窗（用户 2026-10-14）。
     *
     * 起因：撞名原先在**提交那一刻静默退号**（`测` → `测（1）`）—— 名字是被自动改掉的，
     * 用户看着输入框里写着「测」、落盘的却叫「测（1）」。改成先问一句：把撞上的名字与
     * 将要用的名字都摆出来，确认了才建 / 才恢复。
     *
     * 刻意做成**最小的一档**（`dsm-modal-sm`）：这里只有「继续 / 取消」两个答案，没有别的
     * 字段可填 —— 用大弹窗会让人以为还要再改点什么。四个域 × 新建 / 恢复共八个入口共用它，
     * 所以文案走 `dup.*` 一组跨域词条，只有名词（记忆 / 场景 / 技能 / 子智能体）由调用方传。
     *
     * props：`t` / `kind`（已取过词的名词）/ `name`（撞上的名字）/ `finalName`（确认后实际
     * 用的名字）/ `action`（`'create'` | `'restore'`）/ `busy` / `onConfirm` / `onCancel`。
     */
    function DupNameDialog(props) {
      var t = props.t
      var restore = props.action === 'restore'
      return h(Modal, { t: t,
        key: 'dup-name', className: 'dsm-modal-sm',
        title: t('dup.title', { kind: props.kind }),
        closeLabel: t('btn.close'), onClose: props.onCancel,
      },
        h('p', { className: 'dsm-desc' }, t('dup.body', { kind: props.kind, name: props.name })),
        h('p', { className: 'dsm-help' }, t(restore ? 'dup.restore' : 'dup.create', { name: props.finalName })),
        h('div', { className: 'dsm-modal-actions' },
          h('button', { type: 'button', className: 'dsm-btn', disabled: props.busy === true, onClick: props.onConfirm }, t(restore ? 'dup.confirm.restore' : 'dup.confirm.create')),
          h('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: props.busy === true, onClick: props.onCancel }, t('btn.cancel'))))
    }
    /**
     * 创建 / 编辑弹窗的「关掉 ≠ 丢掉」（用户 2026-10-16：误点背板就得重头填一遍）。
     *
     * 只兜"手滑关掉"这一件事：关窗那一下把表单暂存，30 秒内重开就填回去。三条作废的路都
     * 是"已经不需要它了"—— 提交成功（成功那条路不走 onClose，所以根本不进这里）、过点时间、
     * 切走这一页（页面组件卸载）。不落盘、不跨重启，也就不需要「草稿」标记与清空键：
     * 一分钟内回来就是要它，超过 30 秒它自己没了。
     */
    var FORM_DRAFT_TTL_MS = 30000
    var formDrafts = {}
    function stashFormDraft(key, value) { formDrafts[key] = { at: Date.now(), value: value } }
    /** 取回即销账（一次性）：没有或已过期都回 null，调用方照常按空表打开。 */
    function takeFormDraft(key) {
      var hit = formDrafts[key]
      if (!hit) return null
      delete formDrafts[key]
      return Date.now() - hit.at < FORM_DRAFT_TTL_MS ? hit.value : null
    }
    /** 页面组件挂一次：卸载（= 切到别的功能页）时把这一页的暂存全清掉。 */
    function useFormDraftScope(prefix) {
      react.useEffect(function () {
        return function () {
          Object.keys(formDrafts).forEach(function (key) { if (key.indexOf(prefix) === 0) delete formDrafts[key] })
        }
      }, [])
    }
    function Modal(props) {
      var ref = react.useRef(null)
      // 弹窗存在期间，令牌提示交给**弹窗自己**渲染：页面级那份会被遮罩压暗、盖在弹窗背后，
      // 用户看到的是"弹窗里什么提示都没有"（2026-09-19 实测「新增 MCP」）。
      // 用计数器而不是布尔：弹窗会叠（回收站套详情、导入套导出）。
      react.useEffect(function () {
        gateModalDepth += 1
        emitGate()
        return function () { gateModalDepth -= 1; emitGate() }
      }, [])
      react.useEffect(function () { if (ref.current) ref.current.focus(); }, [])
      var body = props.list ? h("div", { className: "dsm-modal-body" }, props.children) : props.children
      // ⚠️ 提示挂在**头部那一层里面**，而不是插在 head 与 body 之间：后者会让 body 的
      // 位置索引从 1 变 2，React 按位置认子节点 —— 提示一出现/消失就把 body 整棵重挂
      // （输入框失焦、下拉状态归零）。放在 head 的尾部则所有位置都稳定。
      // 关闭钮是 X 图标钮（§4.3）：closeLabel 只进 aria-label / title，不再渲染文字。
      // props.hideGateNotice = 这个弹窗自己就是"填令牌"的地方，提示条在这里是自指（见 TokenUnlockDialog）。
      var head = h("div", { className: "dsm-modal-head-wrap" },
        h("div", { className: "dsm-modal-head" },
          h("h3", { className: "dsm-modal-title" }, props.title),
          h(ModalCloseButton, { label: props.closeLabel, onClick: props.onClose })),
        props.hideGateNotice === true ? null : h(TokenGateNotice, { t: props.t }))
      return h("div", { className: "dsm-mask", onMouseDown: function (e) { if (e.target === e.currentTarget) props.onClose(); } }, h("div", { ref: ref, tabIndex: -1, className: "dsm-modal" + (props.wide ? " dsm-modal-wide" : "") + (props.className ? " " + props.className : ""), role: "dialog", "aria-modal": "true", onKeyDown: function (e) { if (!handleModalEscape(e, props.onClose)) trapModalFocus(e.currentTarget, e); } }, head, body));
    }
    /**
     * 全插件唯一的「操作结果」呈现方式：成功 = 右下角浮层（固定定位，不改变页面高度），
     * 警告 / 错误 = 文档流内横幅（需要用户处理，常驻到下一次操作）。所有页面共用，
     * 避免同一件事在不同页看起来不一样、也让成功反馈不再把下方内容顶来顶去。
     */
    function Notice(props) {
      var text = props && props.text
      if (!text) return null
      if (props.kind === "ok") return h("div", { className: "dsm-toast", role: "status", "aria-live": "polite" }, text)
      // 「令牌没过」由 `TokenGateNotice` 统一渲染一份（弹窗里 / 页面顶部），这里不再插手 ——
      // 谁拿到这句话谁渲染，就必然有的地方渲染、有的地方漏（而且漏了看不出来）。
      if (isTokenGateText(text)) return null
      return h("div", { className: "dsm-feedback" + (props.kind === "warn" ? " dsm-warning" : " dsm-error"), role: "alert" }, text)
    }
    /* ── 勾选列表原语（场景档案编辑器 / 人设工具选择器 / 任何「多选一组条目」的地方共用）────
       原先这套排版只在 ScenesPage 内部，人设的工具选择器要么复制一份、要么写成裸 input；
       现在提到模块作用域，页面之间才可能真正长得一样。 */
    /**
     * 回收站保留期选择器（0.19.1）。
     *
     * 自己拉、自己写：它是一个**全局设置**（`hub/trash-retention.json`），而回收站的界面
     * 散在五个页面（提示词 / 场景 / 子智能体 / 技能 / 记忆）。把状态放在每个页面的父组件里，
     * 等于同一段读-写-回执逻辑抄五遍，任何一遍漂了都会表现成「这页设了、那页没生效」。
     *
     * 回执写在选择器右边而不是弹窗顶部：用户改完这一格马上要看的是「这次清掉了什么」，
     * 而不是去别处找消息（清扫是异步发生的，没有回执就等于"改了个数字，什么也没看见"）。
     *
     * 副作用面：`trash-retention-set` 成功后服务端会**立即扫一次**，可能真的永久删掉条目。
     * 所以调用方要传 `onReload` —— 否则弹窗里还列着已经不存在的条目，点恢复会报"条目不存在"。
     */
    function RetentionSelect(props) {
      var t = props.t
      var st = React.useState({ loading: true, days: null, busy: false, note: null, error: null })
      var s = st[0], set = st[1]
      React.useEffect(function () {
        var alive = true
        apiCall('trash-retention-get', {}).then(function (res) {
          if (!alive) return
          if (res && res.ok) set({ loading: false, days: Number(res.retentionDays) || 0, busy: false, note: null, error: null })
          else set({ loading: false, days: null, busy: false, note: null, error: (res && res.error) || t('trash.retention.loadFailed') })
        }).catch(function (e) {
          if (alive) set({ loading: false, days: null, busy: false, note: null, error: errMsg(e) })
        })
        return function () { alive = false }
      }, [])
      function choose(value) {
        var days = Number(value) || 0
        set(function (prev) { return Object.assign({}, prev, { busy: true, note: null, error: null }) })
        apiCall('trash-retention-set', { retentionDays: days }).then(function (res) {
          if (res && res.ok) {
            var swept = Number(res.swept) || 0
            var failed = Number(res.failed) || 0
            set({
              loading: false, days: Number(res.retentionDays) || 0, busy: false, error: null,
              // 只在**真的发生了事**的时候出回执：一条都没清掉时写「已保存；本次清理 0 项」
              // 是纯噪音（下拉框本身的值就是"已保存"的回执）。删除失败要如实说 ——
              // `failed > 0` 说明有条目删不掉（IO 错误），只报清掉几项会让用户以为回收站干净了。
              note: failed > 0
                ? t('trash.retention.savedFailed', { count: swept, failed: failed })
                : swept > 0 ? t('trash.retention.saved', { count: swept }) : null,
            })
            // 只在本轮真的删了东西时重读列表：没删东西还重读一次会让弹窗闪一下。
            if (swept > 0 && props.onReload) props.onReload()
          } else {
            set(function (prev) { return Object.assign({}, prev, { busy: false, error: translateError(t, res) }) })
          }
        }).catch(function (e) {
          set(function (prev) { return Object.assign({}, prev, { busy: false, error: errMsg(e) }) })
        })
      }
      // 选项与 History 页那套同形（永久保留 / 7 / 30 天），外加 90 天 —— 回收站里的东西
      // 比归档会话更常需要"留久一点再看"。`0` 是默认值，也是唯一不删任何东西的那一档。
      var PRESETS = [0, 7, 30, 90]
      var days = s.days
      // 侧车里的值可能是手改的、或来自更早的版本（例如 15）—— 不在预设里时把它补成一项，
      // 否则下拉框会显示成空白，用户会以为"根本没设置过"而重设一遍。
      var values = days !== null && PRESETS.indexOf(days) < 0 ? [days].concat(PRESETS) : PRESETS
      // 选项先算好再交给 SourceSelect（它要的是 [{value,label}]）。读不到保留期时只有一项
      // 「读取中…」，且整颗下拉禁用 —— 与原生件时代同一套语义。
      var selectOptions = days === null
        ? [{ value: '', label: t('trash.retention.loading') }]
        : values.map(function (v) {
          return { value: String(v), label: v === 0 ? t('trash.retention.forever') : t('trash.retention.days', { count: v }) }
        })
      return React.createElement('div', { className: 'dsm-trash-retention' },
        React.createElement('span', { className: 'dsm-label' }, t('trash.retention.label')),
        // 原生 `<select>` 换成自绘 SourceSelect（用户 2026-10-12：「回收站的下拉框能不能设计成
        // <MCP 页那个>」）：原生件在深色主题下由系统画高亮（整条实底蓝），与全站自绘控件是两套
        // 长相，菜单样式也完全不可控。SourceSelect 是八页 + 兼容页唯一那一种下拉。
        React.createElement('div', { className: 'dsm-trash-retention-select' },
          React.createElement(SourceSelect, {
            options: selectOptions,
            value: days === null ? '' : String(days),
            disabled: s.loading || s.busy || days === null,
            ariaLabel: t('trash.retention.label'),
            onChange: choose,
          })),
        s.error ? React.createElement('span', { className: 'dsm-trash-hint dsm-trash-retention-err' }, s.error) : null,
        s.note ? React.createElement('span', { className: 'dsm-trash-hint' }, s.note) : null,
        // 说明只在**真的开了保留期**时出现：选着「永久保留」还写「超期自动删除」是自相矛盾的。
        // 文案本身压到 6 个字（用户 2026-10-10：「保留期一行就够了」），全文进 title ——
        // 这一行恒为一行，长句放不下的问题从源头消掉，而不是靠折行兜着。
        days !== null && days > 0
          ? React.createElement('span', { className: 'dsm-trash-hint', title: t('trash.retention.hintFull') }, t('trash.retention.hint'))
          : null)
    }

    /**
     * 通用回收站弹窗：一行一个条目（勾选框 + 名字 + 删除时间），右侧「恢复 / 永久删除」。
     *
     * 子智能体 / 场景 / 提示词预设三处共用；永久删除就在本弹窗里就地二次确认，
     * 不再叠一层弹窗。恢复失败的原因显示在弹窗顶部 —— 不静默（同名已存在时必须说清）。
     *
     * 0.19.1 加的两件事：
     *   · **保留期选择器**（`RetentionSelect`）：回收站此前只有"进来"没有"出去"。
     *   · **批量永久删除**：条目多的时候（本机实测场景回收站 68 条、记忆 120 条）
     *     一条条点等于没法用。勾选 + 「全选」+「永久删除 (N)」。
     *
     * 批量控件**只有一颗删除键**，与「全选」同处工具栏那一行、靠最右（用户 2026-10-10 裁定）：
     * 原先并列「永久删除所选」与「清空回收站」两颗，两者是同一件事的两种范围，
     * 并列必然有一颗是废话 —— 要清空就先「全选」再删，两步。
     * 同理，勾选是**跨组**的（提示词页一次列两组），所以「全选」也必须是全局那一颗：
     * 每组各留一颗「全选」就等于每组也要各配一颗删除键，又变回多颗。
     *
     * 批量为什么走**前端循环调已有的单条删除 op**（`onPurgeMany` 由调用方实现）：
     * 服务端那六条 `*-trash-delete` 各自带着自己的存在性校验与回滚，再写一条"批量版"
     * 就等于把六份判据复制一遍 —— 而且新 op 还要重新过一遍令牌/冻结登记。
     * 条数天然有限（用户手删出来的），循环没有性能问题。
     *
     * `split: true` = **分栏模式**（用户 2026-10-10：「提示词的回收站也要像技能回收站一样分成两部分」）：
     * 两块上下各占一半、各自滚动、**每块自带一条**「已选 N 项 + 全选 + 永久删除 (N)」，
     * 大弹窗自己不滚。为什么不沿用顶部那一颗全局删除键：两块的后果不同（提示词页是
     * 「提示词预设目录」与「快捷提示词目录」），全局「全选 + 永久删除」要跨两块删 ——
     * 勾完之后根本看不出那一键会删掉哪几个。与技能回收站（43-skills.js 的 `trashPane`）
     * 同一套结构与类名，只是那份是手写的，这份做成了 `TrashModal` 的一个模式。
     */
    /**
     * 串行逐条执行一批单条 op。服务端的六条 `*-trash-*` 各自带着存在性校验与回滚，
     * 批量 = 前端循环**已有的单条 op**，不另造批量版（0.19.1 起的口径不变）。
     * 串行而不是并发：条数天然有限（用户手删出来的），串行才给得出
     * 「成功几条、为什么没删掉」；返回 `{ done, failed, firstErr }`。
     * `one(item)` 返回服务端信封（`res.ok`）；抛错按失败计。
     */
    function runSerial(items, one) {
      return new Promise(function (resolve) {
        // `results` 与 `items` **逐位对齐**（失败位是 null）：回收站恢复要用成功那一条回传的
        // 最终名字来回执（退号恢复时它与回收站里的原名不同），只数成功个数是不够的。
        /** @type {{ done: number, failed: number, firstErr: any, firstFail: any, results: any[] }} */
        var out = { done: 0, failed: 0, firstErr: null, firstFail: null, results: [] }
        var step = function (i) {
          if (i >= items.length) { resolve(out); return }
          Promise.resolve().then(function () { return one(items[i]) }).then(function (res) {
            if (res && res.ok === true) { out.done += 1; out.results.push(res) }
            else {
              out.failed += 1
              // `firstErr` 仍旧只存**错误文案**（部分失败的回执一直用它，换成整份结果会把
              // 措辞一起换掉 —— 词典里的模板句比 op 原文笼统）；`firstFail` 另存整份失败结果，
              // 因为只有它带着 `code` / `params`（`error.dup.conflict` 的候选名字就在
              // `params.next` 里），回收站那条"撞名先问一句"要靠它。
              if (!out.firstErr) out.firstErr = (res && res.error) || res || 'error'
              if (!out.firstFail) out.firstFail = res || null
              out.results.push(null)
            }
            step(i + 1)
          }, function (e) {
            out.failed += 1; if (!out.firstErr) out.firstErr = errMsg(e)
            if (!out.firstFail) out.firstFail = null
            out.results.push(null)
            step(i + 1)
          })
        }
        step(0)
      })
    }
    /**
     * 这条失败结果是不是「撞名」（四个回收站统一的 `error.dup.conflict`）？
     *
     * 判据是**错误码**，不是文案 —— 文案会随语言和措辞变，码不会。`params.next` 必须有：
     * 弹窗要把它当作"确认后会叫什么"如实写出来，没有候选名字就退回普通报错，别弹一个
     * 说不出结果的确认窗。
     */
    function isDupConflict(res) {
      return !!(res && res.code === 'error.dup.conflict' && res.params && res.params.next)
    }
