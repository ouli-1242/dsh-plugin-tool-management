        // ---------- AGENTS.md 预设页：多套全局指令基线，应用=写入 ~/.dsh/AGENTS.md ----------
        function PromptsPage() {
          // deny = 一次性「拒绝」说明（如：被引用的预设不能删）。它**不替换列表**——
          // 复用 error 会让整页列表消失，用户删不动之后连列表都看不到了。
          var st = React.useState({ loading: true, error: null, presets: [], current: null, deny: null })
          var state = st[0], setState = st[1]
          // 搜索词独立一处：`state` 在 refresh 时被整对象替换（见下方 setState({...})），
          // 寄在它里面的话每次刷新搜索词都会被清空。过滤用防抖值，输入框仍绑原值。
          var pq = React.useState(''), query = pq[0], setQuery = pq[1]
          var dq = useDebouncedValue(query)
          var busyState = React.useState(null), busy = busyState[0], setBusy = busyState[1]
          var em = React.useState(null), editModal = em[0], setEditModal = em[1]
          var cm = React.useState(null), createModal = cm[0], setCreateModal = cm[1]
          // 新建撞名确认窗（42-shared-ui.js 的 DupNameDialog）：`{ name, finalName, kind }`。
          // 提示词是**第五个**用它的域（记忆 / 场景 / 技能 / 子智能体之外）—— 前四个在 2026-10-14
          // 一起改成了"先问一句"，提示词当时漏在外面，撞名照旧是一句「id 已存在」把人挡回去。
          var ca = React.useState(null), dupAsk = ca[0], setDupAsk = ca[1]
          var ac = React.useState(null), applyConfirm = ac[0], setApplyConfirm = ac[1]
          // 回收站：true = 打开本页那一个回收站（42-shared-ui.js 的 TrashModal，domain = prompts）。
          // 提示词域（预设 + 快捷）的清单加载与恢复/永久删除都在组件内部完成，
          // 本页只在写操作后重读自己的数据。
          var ts = React.useState(false), trash = ts[0], setTrash = ts[1]
          // 会话层「编辑本会话生效正文」（0.21.2）：null = 关闭；{content, error}。
          var se = React.useState(null), sessionEdit = se[0], setSessionEdit = se[1]
          // D14：导出弹窗（null = 关闭；{busy, result}）。
          var xo = React.useState(null), exportState = xo[0], setExportState = xo[1]
          // ── 快捷提示词（用户存好的现成文字，只在对话框 `/` 菜单里由自己点出来）────
          // 独立一处状态，不塞进上面的 `state`：那边 `refresh()` 是整对象替换，两份数据混在
          // 一次替换里更容易漏；而快捷列表读失败不该把预设列表一起打成错误页。
          var qs = React.useState({ loading: true, error: null, prompts: [] })
          var quick = qs[0], setQuick = qs[1]
          var qk = React.useState(null), quickEdit = qk[0], setQuickEdit = qk[1]
          var qf = React.useState(null), quickConfirm = qf[0], setQuickConfirm = qf[1]
          // 单条快捷提示词的「全部关闭」确认（`{ id }`）：切断的是各对话 / 工作区正在单独用它的那份。
          var qz = React.useState(null), quickStop = qz[0], setQuickStop = qz[1]
          // 三个弹窗（新增预设 / 编辑预设 / 编辑快捷提示词）各自一份关窗暂存（见 42-shared-ui.js：
          // 关窗存、打开取，成功提交不走这条路，所以没有"成功后要记得清"那一步）。
          useFormDraftScope('prompt:')
          /** 取数用的会话 id：全局层传空串（= 服务端按全局口径算）。 */
          function scopeSessionId() { return scopeIsSession() ? scopeState.sessionId : '' }
          function refreshQuick() {
            // 快捷词的 `enabled` 按本会话覆盖投影（quick-prompts.ts）；不带 sessionId 时
            // 会话层看到的永远是全局值 —— 切了层却看不出任何一行变了，就是这个漏。
            apiCall('quickprompt-list', { sessionId: scopeSessionId() })
              .then(function (res) {
                if (res && res.ok) setQuick({ loading: false, error: null, prompts: res.prompts || [] })
                else setQuick({ loading: false, error: (res && res.error) || t('mcp.msg.loadFailed'), prompts: [] })
              })
              .catch(function (e) { setQuick({ loading: false, error: errMsg(e), prompts: [] }) })
          }
          // 导入：与技能页同一个 ImportModal（拖拽区 + 文件要求清单 + 结果反馈）。
          // 一次可选多份 .md，逐个读取正文导入；同名/失败逐条回报，不因一个失败中断其余的。
          // 两个提示词域共用这一颗按钮，类型在弹窗顶部选（`extra` 槽）—— 选完导入的是哪一档
          // 就写进哪一档，不靠"看当前在哪个分组"猜。
          var impOpenState = React.useState(false); var importOpen = impOpenState[0], setImportOpen = impOpenState[1]
          var impBusyState = React.useState(false); var importBusy = impBusyState[0], setImportBusy = impBusyState[1]
          var impResultState = React.useState(null); var importResult = impResultState[0], setImportResult = impResultState[1]
          var impKindState = React.useState('global'); var importKind = impKindState[0], setImportKind = impKindState[1]
          /**
           * 「全局提示词 / 快捷提示词」二选一（REDESIGN §5.2 分段控件，切片五换装）。
           *
           * 为什么放在弹窗里而不是页头：这两类东西的**读法完全不同**（一份会覆盖写全局
           * AGENTS.md、一份只是贴进对话框的文字），把它们混进同一个列表再打标签，用户要先
           * 看懂标签才知道点下去会发生什么。新建与导入都先问一次，问在最贴近动作的地方。
           *
           * 两项恒有一项按下（点已按下的那颗不改状态）—— 没有"都不选"这一态，所以是
           * 单选的语义；原先是「单选语义、打勾框的样子」，现在是同语义的正确控件。
           */
          function kindPicker(value, onChange) {
            const pick = function (kind) {
              return React.createElement('button', { key: kind, type: 'button', 'aria-pressed': value === kind, onClick: function () { onChange(kind) } },
                t('prompts.kind.' + kind))
            }
            return React.createElement('div', { className: 'dsm-field' },
              React.createElement('span', { className: 'dsm-label' }, t('prompts.kind.label')),
              React.createElement('div', { className: 'dsm-form-seg', role: 'group' }, pick('global'), pick('quick')),
              React.createElement('p', { className: 'dsm-help' }, t('prompts.kind.' + value + '.hint')))
          }
          function importIdOf(name) {
            return String(name || '').replace(/\.(md|markdown|txt)$/i, '').trim().replace(/[\\/<>:"|?*]+/g, '-') || 'imported'
          }
          function doImportFiles(files) {
            if (promptWriteDenied()) return
            var list = Array.prototype.slice.call(files || [])
            if (!list.length) return
            setImportBusy(true); setImportResult(null)
            var done = [], failed = []
            var quickIn = importKind === 'quick'
            var chain = Promise.resolve()
            list.forEach(function (file) {
              chain = chain.then(function () {
                return file.text().then(function (text) {
                  var id = importIdOf(file.name)
                  return apiCall(quickIn ? 'quickprompt-create' : 'agentsmd-import', { id: id, content: String(text) }).then(function (res) {
                    if (res && res.ok) done.push(res.id || id)
                    else failed.push(String(file.name) + '（' + ((res && res.error) || '') + '）')
                  })
                })
              }).catch(function (e) { failed.push(String(file.name) + '（' + errMsg(e) + '）') })
            })
            chain.then(function () {
              setImportBusy(false)
              if (!done.length) setImportResult({ ok: false, text: failed.length ? t('import.skipped', { items: failed.join('、') }) : t('import.none') })
              else setImportResult({
                ok: true, warning: failed.length > 0,
                text: t('agm.result.imported', { count: done.length, names: done.join('、') }) + (failed.length ? t('import.skipped', { items: failed.join('、') }) : ''),
              })
              refresh()
            })
          }

          function refresh(silent) {
            // 手动刷新（含首次加载）要把按钮切到「刷新中…」——点完毫无反馈等于没点。
            // 页面内部那些「操作完顺手重读」的调用传 silent，免得按钮每次都闪一下。
            if (!silent) setState(function (s) { return Object.assign({}, s, { loading: true }) })
            refreshQuick()
            // 会话层把本会话 id 一起带上：服务端拿「本会话真正注入的正文」与每份预设比对，
            // 标出会话层沿用的那一份（全局应用 / 场景 / 冻结快照都不带 presetId，只能比内容）。
            apiCall('agentsmd-list', scopeIsSession() ? { sessionId: scopeState.sessionId } : {}).then(function (res) {
              // 刷新即清掉上一次的「拒绝」说明（它解释的是那一次点击，不是常驻状态）。
              // **`notice` 要留着**：操作成功后是先写回执、再调 refresh 重读的；这里返回一个
              // 新状态对象会把回执一起吞掉（全局应用的「不影响已存在会话」正是这样消失的）。
              setState(function (s) { return { loading: false, error: res && res.ok ? null : ((res && res.error) || mt('mcp.msg.loadFailed')), presets: (res && res.presets) || [], current: s.current, scenePrompt: (res && res.scenePrompt) || null, anyLocked: (res && res.anyLocked) === true, deny: res && res.ok ? null : s.deny, notice: s.notice } })
            }).catch(function (e) { setState(function (s) { return { loading: false, error: errMsg(e), presets: [], current: null, scenePrompt: null, deny: null, notice: s.notice } }) })
            apiCall('agentsmd-get-current', {}).then(function (res) {
              if (res && res.ok) setState(function (s) { return Object.assign({}, s, { current: res }) })
              else actionFailed(res)
            }).catch(actionFailed)
          }
          /**
           * 局部操作的失败出口。这些调用原先一律 `.catch(function () {})` —— 点了没反应，
           * 用户只能猜是「还没加载完」还是「坏了」（编辑按钮尤其：读不到正文就什么都不发生）。
           * 走一次性提示条，不顶掉列表（`state.error` 走的是三分支里的一支，会把列表换成错误页）。
           */
          function actionFailed(resOrErr) {
            var text = (resOrErr && resOrErr.ok === false)
              ? translateError(t, resOrErr)
              : errMsg(resOrErr)
            setState(function (s) { return Object.assign({}, s, { notice: { kind: 'err', text: t('error.action', { error: text }) } }) })
          }
          // 本页订阅当前层（0.21.2）：快捷词每一行的生效值与来源都跟着层走。
          var scopeState = useScopeLayer()
          // 本会话的提示词覆盖（会话层才有）：`{presetId?} / {content?}`，null = 没覆盖。
          var sessionPrompt = scopeIsSession() && scopeState.prompt ? scopeState.prompt.override : null
          // 本会话正文是**手写**的（不是某份预设）：此时列表里哪一份都不该标「沿用」——
          // 注入的正文不来自任何预设，标了就会让用户以为应用的是那一份（0.21.2 复核）。
          var sessionCustomBody = !!sessionPrompt && typeof sessionPrompt.content === 'string' && sessionPrompt.content !== ''
          // 切层要重取：`quickprompt-list` 带 `sessionId` 时按本会话投影 `enabled`；
          // 预设那两块（`agentsmd-list` / `agentsmd-get-current`）是全局口径，跟着重取一次
          // 也无妨 —— 它们在会话层里不该显示覆盖值，重取正好把上一层的残留清掉。
          React.useEffect(function () { refresh() }, [scopeState.sessionId, scopeState.revision])

          // 场景接管基线时（scenePrompt 指向某个启用场景的绑定），提示词页的「应用」只对
          // 场景绑定的那一份可用：应用别的预设会绕过场景绑定，造成「场景页显示 A、实际注入 B、
          // A 不能删而 B 能删」这类各说各话的状态（用户实测）。同一份 = 「重新应用」
          // （把被手改的 AGENTS.md 写回场景绑定的内容）→ 仍放行。
          var sceneDriver = state.scenePrompt && state.scenePrompt.scene && state.scenePrompt.presetId && state.scenePrompt.missing !== true ? state.scenePrompt : null
          var sceneDriverLabel = sceneDriver ? (sceneDriver.label || sceneDriver.scene) : ''
          // 「取消应用」可不可用 = 宿主那边 `__last-applied__` 里有没有「链起点」
          // （`agentsmd-get-current` 回的 `unapplyAvailable`）。**播种出来的 default 没有记录**
          // —— 它内容与 AGENTS.md 相同、显示「生效中」，却从未发生过写入，所以关不掉；
          // 那种情况点开关只给一条说明，并把出路（应用别的预设 / 直接编辑 AGENTS.md）说清楚。
          var unapplyReady = !!(state.current && state.current.unapplyAvailable === true)
          // 取消应用会**删掉文件**（开始应用之前 AGENTS.md 根本不存在）—— 这是个不可逆感很强的动作，
          // 确认弹窗与开关悬停都必须提前说清，不能点下去才知道（用户 2026-10-10 反馈
          // 「取消应用，AGENTS.md 还是存在」，那次的成因是删文件这一支压根走不通）。
          var unapplyRemoves = unapplyReady && state.current.unapplyRemoves === true
          /** 引用说明：判定在宿主（scene-prompt-sync），这里只负责把它说成人话。 */
          function refText(r) {
            if (r.kind === 'scene') return t(r.active ? 'agm.ref.sceneActive' : 'agm.ref.scene', { scene: r.label || r.scene })
            if (r.kind === 'restore') return t('agm.ref.restore')
            // 两处 `t(...)` 分开写，**不要合成 `t(cond ? 'a' : 'b')`**：check-i18n 只认
            // `t('字面量')`，写成三元之后两个键都不再被统计，改名或打错字就没人拦得住了。
            return r.applied === true ? t('agm.ref.fileApplied') : t('agm.ref.file')
          }
          /**
           * **拦得住删除的**引用说明（其余引用由行上的标签承担）。
           *
           * 判据与宿主逐字一致（`ops/prompts.ts` 的 `agentsmd-remove`），两边必须同源 ——
           * 不同源就会出现「按钮点得动、点了却被拒」或反过来「按钮灰着、其实删得掉」。
           *   ① 场景绑定 → 删了场景静默失效。
           *   ② **当前应用的**那份（`file` + `applied`）→ 删了会留下一个用户看不懂的中间态：
           *      AGENTS.md 内容一字不变、**照旧生效**，但界面上再没有预设对应它。用户看到的是
           *      「我把它删了，怎么全局提示词还在？」（2026-10-10 反馈），所以拦住并引导先取消应用。
           *
           * **`applied === false` 的 `file` 必须放行**：那是首次打开时自动播种出来的副本（内容与
           * AGENTS.md 相同、却从未被「应用」过），拦它没有任何出路 —— 它没有链起点可回，
           * 取消应用也关不掉，就是死路。
           */
          function blockingRefsOf(p) {
            return (p.refs || []).filter(function (r) { return r.kind === 'scene' || (r.kind === 'file' && r.applied === true) }).map(refText)
          }
          // 结果提示的存续时长：**成功**短暂显示（与场景页的结果条同一节奏），
          // **失败常驻**到下一次操作为止 —— 这正是 Notice 的既定语义（「警告 / 错误需要
          // 用户处理，常驻到下一次操作」）。此前不分种类一律 4 秒消失，等于把唯一的线索
          // 丢掉：令牌没过时用户还要点提示右侧的「填写令牌」，提示先没了就什么都做不了
          // （2026-09-19 用户实测）。
          React.useEffect(function () {
            if (!state.notice || state.notice.kind !== 'ok') return undefined
            var timer = setTimeout(function () { setState(function (s) { return Object.assign({}, s, { notice: null }) }) }, 4000)
            return function () { clearTimeout(timer) }
          }, [state.notice])

          /**
           * 开始一次新操作：把上一次的结果提示收起来。
           *
           * 结果提示的存续规则是「常驻到下一次操作」（见 Notice 的说明），这句话要成立
           * 就得有人来收 —— 否则一次失败会一直挂在页面上，直到用户离开这个页签。
           */
          function beginAction() {
            setState(function (s) { return Object.assign({}, s, { notice: null }) })
          }
          /**
           * 写口的**最后一道收口**（0.21.2）：按钮置灰只是提示，键盘 / 残留状态 / 未来的新入口
           * 都可能绕过它。所有会写提示词内容的函数开头都过这一关，拦下时把原因说成一条 notice。
           *
           * `promptWriteBlocked` 是渲染期赋值的 `var`（函数作用域提升），这些写函数只在
           * 用户事件里调用 —— 那时渲染早已跑完，读到的是最新一份判据。
           */
          function promptWriteDenied() {
            if (!promptWriteBlocked) return false
            setState(function (s) { return Object.assign({}, s, { notice: { kind: 'warn', text: promptBlockTitle } }) })
            return true
          }
          function openEdit(p) {
            beginAction()
            // 30 秒内重开同一份：把刚才关掉的那份编辑内容填回去，不重读磁盘。
            var draft = takeFormDraft('prompt:edit:' + p.id)
            if (draft) { setEditModal(draft); return }
            // id 可改：改名 = 目录改名，宿主会把场景绑定一起改名（见 rules-rebind-prompt）。
            apiCall('agentsmd-read', { id: p.id }).then(function (res) {
              if (res && res.ok) setEditModal({ id: p.id, nextId: p.id, content: res.content, description: p.description || '', stamp: res.stamp })
              else actionFailed(res)
            }).catch(actionFailed)
          }
          /**
           * 冲突后的「重新加载」：丢掉本地改动，重读磁盘那一份（连同新指纹）。
           * 不做静默合并 —— 两边都改过时没有任何可靠的合并判据，让用户看着最新内容重改更安全。
           */
          function reloadEdit() {
            if (!editModal) return
            beginAction()
            setBusy('reload')
            apiCall('agentsmd-read', { id: editModal.id }).then(function (res) {
              setBusy(null)
              if (res && res.ok) {
                setEditModal({ id: editModal.id, nextId: editModal.nextId || editModal.id, content: res.content, description: editModal.description || '', stamp: res.stamp })
              } else actionFailed(res)
            }).catch(function (e) { setBusy(null); actionFailed(e) })
          }
          function doApply(id) {
            // 会话层：应用预设 = 写侧车 `prompt.presetId`（全局基线一个字不动）。
            if (scopeIsSession()) {
              beginAction()
              setBusy('apply-' + id)
              scopeWritePrompt({ action: 'apply', presetId: id }).then(function (res) {
                setBusy(null); setApplyConfirm(null)
                if (res && res.ok === false) { actionFailed(res); return }
                setState(function (s) { return Object.assign({}, s, { notice: { kind: 'ok', text: scopeT('scope.prompt.appliedToSession', { id: id }) } }) })
                refresh()
              }).catch(function (e) { setBusy(null); setApplyConfirm(null); actionFailed(e) })
              return
            }
            if (promptWriteDenied()) return
            beginAction()
            setBusy('apply-' + id)
            // 应用会写全局基线（接管期间还可能改绑场景），失败必须可见 —— 静默返回会让
            // 用户以为已写入（按钮恢复可点，文件却没变）。与 doRemove 同一套显示路径。
            //
            // ⚠️ 失败**不能**写进 `state.error`：那一支是「列表加载失败」的位置，会把整份
            // 预设列表换成一条错误横幅 —— 统计还在（读的是 state.presets）、列表没了，看起来
            // 就像「提示词被覆盖了」（用户实测 2026-09-19，令牌没过时点「重新应用」即如此）。
            // 走 actionFailed 的一次性横幅：可见、不顶掉列表。
            // `expectedStamp` = 页面加载 / 上次刷新时那份全局文件的指纹：文件在别处被改过时
            // 拒绝覆盖（应用会整份改写 AGENTS.md，静默覆盖别人的手改是最贵的一种丢数据）。
            var applyArgs = { id: id }
            if (state.current && state.current.stamp) applyArgs.expectedStamp = state.current.stamp
            apiCall('agentsmd-apply', applyArgs).then(function (res) {
              setBusy(null); setApplyConfirm(null)
              if (res && res.ok === false) {
                actionFailed(res.code === 'stale-write' ? { ok: false, error: t('stale.write.conflictApply') } : res)
                return
              }
              // 0.21.2 第三轮：全局写口改成「未来基线的来源」，已存在会话冻结在各自快照里。
              // 回执必须把这一点说出来，否则用户会以为刚应用的那份已经进了当前上下文。
              setState(function (s) { return Object.assign({}, s, { notice: { kind: 'ok', text: scopeIsWorkspace() ? t('scope.prompt.globalApplied.workspace', { id: id }) : t('scope.prompt.globalApplied', { id: id }) } }) })
              refresh()
            }).catch(function (e) { setBusy(null); setApplyConfirm(null); actionFailed(e) })
          }
          /**
           * 取消应用：把全局基线恢复成**链起点**（宿主按 `__last-applied__` 里的记录办）——
           * 起点有内容就把那份写回去，起点文件不存在就把 AGENTS.md 删掉。**中途应用过别的预设
           * 也一并撤销**（一步回到起点，不是只退一步；见 `service.ts` 的 `backupGlobal`）。
           * 这是那颗「生效中」开关的**关**方向 —— 此前只有「应用」没有反向动作，于是
           * 「只有一份预设且它生效中」时开关关不掉、删除又被引用拦着（2026-10-10 实测反馈）。
           * 显示路径与 doApply 完全相同：失败走一次性横幅（不顶掉列表），成功重读页面。
           *
           * 成功时给一条**回执**（0.19.1，用户 2026-10-10 反馈「取消应用，AGENTS.md 还是存在」）：
           * 原来只 `refresh()`，界面上唯一的变化是那颗开关灭了 —— 而"文件被删掉了"和"文件还在、
           * 只是内容换回去了"在界面上长得一模一样，用户只能自己去翻磁盘。回执按宿主回的
           * `removed` 分两种说法，把"到底发生了什么"直接写在页面上。
           */
          function doUnapply() {
            // 会话层：取消应用 = 清侧车 `prompt` 域，内容回退全局链。
            if (scopeIsSession()) {
              beginAction()
              setBusy('unapply')
              scopeWritePrompt({ action: 'unapply' }).then(function (res) {
                setBusy(null); setApplyConfirm(null)
                if (res && res.ok === false) { actionFailed(res); return }
                setState(function (s) { return Object.assign({}, s, { notice: { kind: 'ok', text: scopeT('scope.prompt.clearedToGlobal') } }) })
                refresh()
              }).catch(function (e) { setBusy(null); setApplyConfirm(null); actionFailed(e) })
              return
            }
            if (promptWriteDenied()) return
            beginAction()
            setBusy('unapply')
            apiCall('agentsmd-unapply', {}).then(function (res) {
              setBusy(null); setApplyConfirm(null)
              if (res && res.ok === false) { actionFailed(res); return }
              setState(function (s) {
                // 同样分开写（见 refText 的说明）：check-i18n 只统计字面量调用。
                return Object.assign({}, s, { notice: { kind: 'ok', text: (res && res.removed) ? t('agm.result.unappliedRemove') : t('agm.result.unapplied') } })
              })
              refresh()
            }).catch(function (e) { setBusy(null); setApplyConfirm(null); actionFailed(e) })
          }
          /**
           * 会话层「编辑本会话生效正文」（0.21.2）：以**当前生效正文**预填
           * （`scope-get` 的 `prompt.effective`，含会话覆盖 / 场景预设 / AGENTS.md 的退化结果）；
           * 保存写侧车 `prompt.content` —— 原本是 `presetId` 引用时，这一步展开为正文并清引用。
           */
          function openSessionEdit() {
            beginAction()
            var draft = takeFormDraft('prompt:session')
            if (draft) { setSessionEdit(draft); return }
            var effective = scopeState.prompt && typeof scopeState.prompt.effective === 'string' ? scopeState.prompt.effective : ''
            setSessionEdit({ content: effective, error: null })
          }
          function doSessionEditSave() {
            if (!sessionEdit) return
            if (String(sessionEdit.content || '').trim() === '') {
              setSessionEdit(Object.assign({}, sessionEdit, { error: t('scope.prompt.contentEmpty') }))
              return
            }
            beginAction()
            setBusy('session-edit')
            scopeWritePrompt({ action: 'edit', content: String(sessionEdit.content) }).then(function (res) {
              setBusy(null)
              if (res && res.ok === false) { setSessionEdit(Object.assign({}, sessionEdit, { error: res.error })); return }
              setSessionEdit(null)
              setState(function (s) { return Object.assign({}, s, { notice: { kind: 'ok', text: scopeT('scope.prompt.editSaved') } }) })
              refresh()
            }).catch(function (e) { setBusy(null); setSessionEdit(Object.assign({}, sessionEdit, { error: errMsg(e) })) })
          }
          function doRemove(p) {
            if (promptWriteDenied()) return
            beginAction()
            setBusy('rm-' + p.id)
            // 删除只有**场景绑定**拦得住（宿主侧 agentsmd-remove 同一判据）。被场景绑定的那份
            // 按钮点得动但删不掉（点了当面列出「谁在用」），所以响应里的错误必须显示出来，
            // 不能静默什么都不发生。
            apiCall('agentsmd-remove', { id: p.id }).then(function (res) {
              setBusy(null); setApplyConfirm(null)
              if (res && res.ok === false) actionFailed(res)
              else refresh()
            }).catch(function (e) { setBusy(null); setApplyConfirm(null); actionFailed(e) })
          }
          /**
           * 新建提示词的**入口**：先按目标那一档的现有 id 查重（用户 2026-10-14）。
           *
           * 撞名原先只在服务端被拒（`agentsmd-create` / `quickprompt-create` 各回一句
           * 「id 已存在」），用户看到的是"这条 id 不能用"，而不是"要不要叫 `1（1）`" ——
           * 与其余四个域（记忆 / 场景 / 技能 / 子智能体）的口径不一致。这里补上同一套：
           * 撞名先弹 `DupNameDialog`，确认了才带着退号后的 id 落盘。
           *
           * 查重只在**同一档内部**做：全局提示词与快捷提示词各占一个目录
           * （`prompts/<id>/` 与 `quick-prompts/<id>/`），两边的 id 互不影响。
           *
           * 本地查重不替代服务端那道闸：期间别人（或模型工具）建了同一条，提交仍会被拒，
           * 那时照旧如实报错 —— 这里只是把常见情形做顺手，不是替服务端下判断。
           */
          function submitCreate(id, content, description) {
            var typed = String(id || '').trim()
            var isQuick = createModal && createModal.kind === 'quick'
            var taken = {}
            ;(isQuick ? quick.prompts : state.presets).forEach(function (p) { taken[String(p.id)] = true })
            var finalId = uniqueName(typed, taken)
            // 正文与描述一并带进确认窗：确认时直接用它们，不再回头读 `createModal` ——
            // 那样确认动作就依赖"那个弹窗还开着"，而这两件事没有必然关系。
            if (finalId !== typed) { setDupAsk({ name: typed, finalId: finalId, content: content, description: description }); return }
            doCreate(typed, content, description)
          }
          /** 真正落盘那一步（id 已定）。`id` 来自 `submitCreate` 或确认弹窗。 */
          function doCreate(id, content, description) {
            if (promptWriteDenied()) return
            beginAction()
            setBusy('create')
            if (createModal && createModal.kind === 'quick') {
              // 快捷提示词：正文原样存。没有"空模板"也没有"从现有复制"——那两个概念都属于
              // 会覆盖全局 AGENTS.md 的基线预设，套到快捷词上只会让人以为贴进对话框的文字会被注入。
              apiCall('quickprompt-create', {
                id: id, content: String(content || ''), description: String(description == null ? '' : description),
              }).then(function (res) {
                setBusy(null)
                if (res && res.ok) { setCreateModal(null); refreshQuick() }
                else if (res) setCreateModal(Object.assign({}, createModal, { error: res.error }))
              }).catch(function () { setBusy(null) })
              return
            }
            // 留空 = 宿主那一份空白模板（`agentsmd-create` 自己的默认）。
            apiCall('agentsmd-create', {
              id: id,
              ...(content ? { content: content } : {}),
              // 描述存 meta.json，**不写进 AGENTS.md**（那个文件的正文会被原样注入）。
              // 0.14.0 起模型也在 `prompt_manager_list` 的清单里看得到它，所以有了字数上限
              // （输入框那枚 maxLength / 计数就是它）。
              description: String(description == null ? '' : description),
            }).then(function (res) {
              setBusy(null)
              if (res && res.ok) { setCreateModal(null); refresh() }
              else if (res) setCreateModal(Object.assign({}, createModal, { error: res.error }))
            }).catch(function () { setBusy(null) })
          }
          function doUpdate(force) {
            if (promptWriteDenied()) return
            beginAction()
            setBusy('update')
            // `expectedStamp`：打开编辑时读到的那一份指纹。服务端不符就拒绝，界面据此给出
            // 「重新加载 / 覆盖保存」两条出路。`force` = 用户明确选择覆盖。
            var payload = { id: editModal.id, nextId: String(editModal.nextId || editModal.id), content: editModal.content, description: String(editModal.description == null ? '' : editModal.description) }
            if (!force && editModal.stamp) payload.expectedStamp = editModal.stamp
            apiCall('agentsmd-update', payload).then(function (res) {
              setBusy(null)
              if (res && res.ok) {
                setEditModal(null)
                if (res.renamedFrom) setState(function (s) { return Object.assign({}, s, { notice: { kind: 'ok', text: t('agm.result.renamed', { id: res.id }) + (res.reboundScenes ? t('agm.result.rebound', { count: res.reboundScenes }) : '') } }) })
                refresh()
              } else if (res && res.code === 'stale-write') {
                setEditModal(Object.assign({}, editModal, { error: t('stale.write.conflict'), stale: true }))
              } else if (res) setEditModal(Object.assign({}, editModal, { error: res.error }))
            }).catch(function () { setBusy(null) })
          }
          /**
           * 快捷提示词的编辑与删除。
           *
           * 打开编辑**不再发一次读请求**：`quickprompt-list` 连正文一起回（服务端那份清单的
           * 理由见 `src/prompts/quick-service.ts` 头注 —— `/` 菜单点的时候要当场有字可插），
           * 预设那边要单独 `agentsmd-read` 是因为它的 list 只有元信息。
           * 改名也不牵连别处：快捷提示词不被场景绑定、不被引用，改完就是改完。
           */
          function openQuickEdit(p) {
            beginAction()
            var draft = takeFormDraft('prompt:quick:' + p.id)
            if (draft) { setQuickEdit(draft); return }
            setQuickEdit({ id: p.id, nextId: p.id, content: p.content || '', description: p.description || '' })
          }
          function doQuickUpdate() {
            if (promptWriteDenied()) return
            beginAction()
            setBusy('quick-update')
            apiCall('quickprompt-update', {
              id: quickEdit.id, nextId: String(quickEdit.nextId || quickEdit.id),
              content: quickEdit.content, description: String(quickEdit.description == null ? '' : quickEdit.description),
            }).then(function (res) {
              setBusy(null)
              if (res && res.ok) { setQuickEdit(null); refreshQuick() }
              else if (res) setQuickEdit(Object.assign({}, quickEdit, { error: res.error }))
            }).catch(function () { setBusy(null) })
          }
          function doQuickRemove(id) {
            if (promptWriteDenied()) return
            beginAction()
            setBusy('quick-remove')
            apiCall('quickprompt-remove', { id: id }).then(function (res) {
              setBusy(null); setQuickConfirm(null)
              if (res && res.ok) refreshQuick()
              else if (res) actionFailed(res)
            }).catch(function (e) { setBusy(null); setQuickConfirm(null); actionFailed(e) })
          }
          /**
           * 单条快捷提示词的「全部关闭」：清掉各对话 / 工作区单独打开它的覆盖。
           * 全局启停不动（页面那颗开关管的是它），这里只收临时的那一份。
           */
          function doQuickStop(id) {
            beginAction()
            setBusy('quick-stop')
            apiCall('scope-stop-now', { domain: 'quickPrompts', key: id }).then(function (res) {
              setBusy(null); setQuickStop(null)
              if (res && res.ok === false) { actionFailed(res); return }
              setState(function (s) { return Object.assign({}, s, { notice: { kind: 'ok', text: t('scope.unifiedClose.viewDone', { name: id }) } }) })
              scopeForgetLeases('quickPrompts', [id])
            }).catch(function (e) { setBusy(null); setQuickStop(null); actionFailed(e) })
          }
          /**
           * 那颗开关：只改"这条在不在对话框 `/` 菜单里出现"，正文与备注一个字不动。
           * 与子智能体那一档同一条口径：成功不弹提示（列表重读后开关自己翻过来），失败要说人话。
           */
          function toggleQuick(p) {
            beginAction()
            const next = p.enabled === false
            setBusy('quick-toggle-' + p.id)
            // 会话作用域（0.21.2，决策 8）：会话层下写 `scope-set`（`quickPrompts` 域），
            // 全局层仍走 `quickprompt-toggle`。两条路不能合并：后者改的是 `meta.json`，
            // 前者只写一个侧车 —— 合并就意味着会话层要把全局值改掉。
            if (scopeIsSession()) {
              scopeWriteFlag('quickPrompts', p.id, next, function () { return { ok: true } })
                .then(function (res) { setBusy(null); if (res && res.ok) refreshQuick(); else if (res) actionFailed(res) })
                .catch(function (e) { setBusy(null); actionFailed(e) })
              return
            }
            apiCall('quickprompt-toggle', { id: p.id, enabled: next }).then(function (res) {
              setBusy(null)
              if (res && res.ok) refreshQuick()
              else if (res) actionFailed(res)
            }).catch(function (e) { setBusy(null); actionFailed(e) })
          }
          // 只有「还没有任何内容」时才让加载占位顶掉列表：手动点刷新时列表不该凭空消失，
          // 反馈由刷新按钮自己的「刷新中…」承担（与记忆页 / 技能页同一口径）。
          // 过滤只跟数据与（防抖后的）搜索词有关：每次渲染重扫一整份列表没有必要。
          var visiblePresets = React.useMemo(function () {
            return state.presets.filter(function (p) { return matchPresetQuery(p, dq) })
          }, [state.presets, dq])
          // 启用的排前面（用户要求）：与过滤分开记忆 —— 分区只跟过滤结果有关，弹窗/提示条之类
          // 的状态变化不再重跑它。
          // 两张定序表分开：预设 id 与快捷提示词 id 是两个命名空间，共用一张表会互相顶位。
          var presetRank = useRank()
          var quickRank = useRank()
          var orderedPresets = React.useMemo(function () {
            return rankedFirst(presetRank, function (p) { return p.id }, visiblePresets, function (p) { return !!p.active; })
          }, [visiblePresets])
          var activeCount = React.useMemo(function () {
            return state.presets.filter(function (p) { return p.active }).length
          }, [state.presets])
          // 会话层的「生效中」：本会话真正注入的正文对上哪一份预设就是哪一份 —— 会话覆盖、
          // 全局沿用、场景绑定、冻结快照都算（服务端按内容比对，见 agentsmd-list 的 sessionActive）。
          // 手写的会话正文不算任何预设（见 `sessionCustomBody`），但它本身是一份生效中的正文。
          var sessionActiveCount = sessionCustomBody ? 1 : (state.presets.some(function (p) { return p.sessionActive === true }) ? 1 : 0)
          // 快捷提示词里"还开着"的条数（关掉的留在列表里，只是不进 `/` 菜单）。页头统计要用
          // 「启用 / 总数」，所以除了总数还得有这个分子。
          var quickEnabledCount = React.useMemo(function () {
            return quick.prompts.filter(function (p) { return scopeFlag('quickPrompts', p.id, p.enabled !== false).value }).length
          }, [quick.prompts, scopeState])
          var visibleQuick = React.useMemo(function () {
            return quick.prompts.filter(function (p) { return matchPresetQuery(p, dq) })
          }, [quick.prompts, dq])
          // 与上面预设那一档同一条口径：亮着的排前面。关掉的照样列着（那只是"不在 `/` 菜单里出现"，
          // 不是删掉），沉到底部是为了让常用的那几条留在第一眼。
          var orderedQuick = React.useMemo(function () {
            return rankedFirst(quickRank, function (p) { return p.id }, visibleQuick, function (p) { return scopeFlag('quickPrompts', p.id, p.enabled !== false).value })
          }, [visibleQuick, scopeState])
          // ── 两组都是**可折叠卡片**（用户 2026-10-01 裁定：做成技能那样）──────────
          // 默认展开；打了字强制展开 —— 卡片收着的话搜索结果一行都看不见（技能页 / MCP 页同口径）。
          var cg = React.useState({})
          var groupsCollapsed = cg[0], setGroupsCollapsed = cg[1]
          function toggleGroup(key, baseOpen) {
            // 存的是**有效状态**（true=收起），不是翻转旧值：默认收起的那一组旧值是 undefined，
            // 翻一下算出来还是 true，第一次点击看不出任何变化，得点第二下才展开（用户 2026-10-16 实测）。
            setGroupsCollapsed(function (prev) { return Object.assign({}, prev, { [key]: baseOpen }) })
          }
          /** 一张分组卡片：标题 + 条数（点标题行收起/展开）+ 右侧动作 + 展开时的卡片体。
           *  `defaultOpen` = 没手动点过时要不要展开（记忆页 / 技能页同一口径：这一组里
           *  一条都没在用的就默认收着，用户 2026-10-16「提示词也是」）。 */
          function groupCard(key, label, count, actions, bodyNode, defaultOpen) {
            var openFlag = groupsCollapsed[key]
            var baseOpen = openFlag === undefined ? defaultOpen !== false : openFlag !== true
            var open = baseOpen || !!dq
            return React.createElement('section', { key: key, className: 'dsm-source' },
              React.createElement('div', { className: 'dsm-source-head' },
                React.createElement('button', { type: 'button', className: 'dsm-source-head-main', 'aria-expanded': open, onClick: function () { toggleGroup(key, baseOpen) } },
                  React.createElement('span', { className: 'dsm-source-title', title: label }, label),
                  React.createElement('span', { className: 'dsm-count' }, String(count))),
                actions ? React.createElement('div', { className: 'dsm-source-actions' }, actions) : null),
              open ? React.createElement('div', { className: 'dsm-source-body' }, bodyNode) : null)
          }
          /**
           * 快捷那组的「全部启用 / 全部停用」：只作用于**当前可见**的那几条（与技能页那颗同一条口径），
           * 目标集 = 状态与"这一组现在是不是全开"相反的行。点完顺带把卡片展开 —— 收着的话
           * 到底改了哪几条看不见。
           *
           * 全局那一组**不给**这颗按钮（用户 2026-10-01 明确裁定）：那一档是单选，
           * "把所有基线都应用"根本没有意义 —— 应用一份就是关掉其余每一份。
           */
          function toggleQuickBulk() {
            var list = visibleQuick
            if (!list.length) return
            // 本层的生效值（会话层 = 覆盖优先，全局层 = meta.json）。
            var onOf = function (p) { return scopeFlag('quickPrompts', p.id, p.enabled !== false).value }
            var turnOn = !list.every(onOf)
            var targets = list.filter(function (p) { return onOf(p) !== turnOn })
            if (!targets.length) return
            beginAction()
            setGroupsCollapsed(Object.assign({}, groupsCollapsed, { quick: false }))
            setBusy('quick-bulk')
            // 会话作用域（0.21.2，决策 8）：会话层逐条写 `scope-set`，**不动 meta.json**。
            // 用 `quickprompt-toggle` 承接批量就是「本会话全开、别的对话一起被打开」。
            if (scopeIsSession()) {
              var sid = scopeState.sessionId
              Promise.all(targets.map(function (p) {
                return apiCall('scope-set', { sessionId: sid, domain: 'quickPrompts', key: p.id, value: turnOn, noLinkage: true })
                  .catch(function (e) { return { ok: false, error: errMsg(e) } })
              })).then(function (all) {
                setBusy(null)
                try { refreshScope() } catch (e) { /* 面板没开着也只是白跑一次读 */ }
                refreshQuick()
                var bad = all.filter(function (r) { return !r || r.ok !== true }).length
                if (bad) setState(function (s) { return Object.assign({}, s, { notice: { kind: 'err', text: t('prompts.bulk.failed', { done: all.length - bad, failed: bad }) } }) })
              })
              return
            }
            // 逐条走同一个 `quickprompt-toggle`（不新增批量 op）：每条都要能被场景档案同步跟上
            // （登记表里那颗 syncsArchive），自己拼一条批量通道就会把这件事漏掉。
            Promise.all(targets.map(function (p) {
              return apiCall('quickprompt-toggle', { id: p.id, enabled: turnOn, noLinkage: true })
                .catch(function (e) { return { ok: false, error: errMsg(e) } })
            })).then(function (all) {
              setBusy(null)
              refreshQuick()
              var bad = all.filter(function (r) { return !r || r.ok !== true }).length
              if (bad) setState(function (s) { return Object.assign({}, s, { notice: { kind: 'err', text: t('prompts.bulk.failed', { done: all.length - bad, failed: bad }) } }) })
            })
          }
          var quickAllOn = visibleQuick.length > 0 && visibleQuick.every(function (p) { return scopeFlag('quickPrompts', p.id, p.enabled !== false).value })
          /**
           * 页头「全部关闭」：把各会话 / 工作区 / 场景里单独开着的快捷提示词一并停掉 ——
           * 「本对话关掉、别的对话还开着」不算全部关闭，所以走全部关闭 op 清各层认领，
           * 而不是只写全局 `meta.json`。全局那一档是单选基线，没有"临时运行"可言。
           */
          function stopAllQuick() {
            var keys = scopeLeaseKeys('quickPrompts')
            if (!keys.length) return
            beginAction()
            setBusy('quick-stopall')
            apiCall('scope-stop-now', { domain: 'quickPrompts', keys: keys }).then(function (res) {
              setBusy(null)
              if (res && res.ok === false) { actionFailed(res); return }
              if (res && res.warnings && res.warnings.length) {
                setState(function (s) { return Object.assign({}, s, { notice: { kind: 'warn', text: res.warnings.join('；') } }) })
                return
              }
              setState(function (s) { return Object.assign({}, s, { notice: { kind: 'ok', text: t('scope.stopAll.done', { count: keys.length }) } }) })
              // 本地摘掉租约：页头按钮与行内「单独设置」徽章立刻消失，不重拉整层。
              scopeForgetLeases('quickPrompts', keys)
            }).catch(function (e) { setBusy(null); actionFailed(e) })
          }
          /**
           * **预设库**（新建 / 导入 / 编辑 / 删除 / 回收站恢复）是全局资产：
           *   · 会话层：一律置灰并提示切到全局默认（预设库写口不随对话走）；
           *   · 全局层：受场景锁（`anyLocked`）拦。
           *
           * 应用 / 取消应用 / 编辑本会话正文**不在此列**：会话层写的是侧车 `prompt` 域，
           * 场景锁不挡（`scopeWritePrompt` 只受会话锁约束）。
           */
          var promptWriteBlocked = state.anyLocked === true || scopeIsSession()
          var promptBlockTitle = scopeIsSession() ? t('scope.prompt.libraryGlobalOnly') : t('scenes.lock.blockedEdit')
          var quickBulkButton = React.createElement('button', {
            type: 'button', className: 'dsm-btn dsm-btn-quiet dsm-btn-bulk',
            disabled: busy !== null || scopeWriteLocked(state.anyLocked === true) || !visibleQuick.length,
            title: t('prompts.bulk.quick'),
            onClick: toggleQuickBulk,
          }, bulkPair(t(quickAllOn ? 'bulk.disableAll' : 'bulk.enableAll'), t(quickAllOn ? 'bulk.enableAll' : 'bulk.disableAll')))
          function renderQuick(p) {
            // 列表行两行制（REDESIGN §3.4，切片四）：行 1 状态点 + id，行 2 描述；
            // 开关 + 编辑/删除（quiet 24px，删除 quiet-danger）常驻右侧。
            // 不挂「生效中」那类标签：快捷提示词不写 AGENTS.md、不进上下文，它唯一的两种状态
            // （在不在 `/` 菜单里出现）就是左边那颗开关，行首点只复述它。
            return React.createElement(ListRow, {
              key: p.id,
              dots: [(function () {
                var flag = scopeFlag('quickPrompts', p.id, p.enabled !== false)
                return React.createElement(StatusDot, {
                  key: 'dot',
                  tone: flag.value ? 'ok' : 'idle',
                  scoped: flag.value && flag.scoped,
                  title: flag.value ? t('status.enabled') : t('status.disabled'),
                })
              })()],
              name: p.id,
              // 纯视图域的会话覆盖计数（0.21.2）：有几个对话单独拨过这一条快捷提示词。
              nameAfter: leaseTag({ t: t, domain: 'quickPrompts', key: String(p.id), runtime: false }),
              meta: p.description || null,
              // 会话作用域（0.21.2）：值来自 `scopeFlag`；来源看行首那颗点，开关本身不染色。
              side: (function () {
                var flag = scopeFlag('quickPrompts', p.id, p.enabled !== false)
                return React.createElement(Switch, {
                  on: flag.value,
                  scoped: flag.scoped,
                  disabled: busy !== null || scopeWriteLocked(state.anyLocked === true),
                  label: t('quickprompt.toggle') + ' ' + p.id,
                  title: t('quickprompt.toggle.hint'),
                  onClick: function () { toggleQuick(p) },
                })
              })(),
              actions: [
                // 编辑 / 删除**都**收进 ⋯（用户 2026-10-16 第二轮）：这一页的行只有名字与描述，
                // 行尾留两颗按钮就把两行文字挤没了。删除在菜单里是红字。
                // 「编辑」在锁定态照常可点（用户 2026-10-12：「子智能体、提示词、记忆可以打开
                // 编辑页面，但是不能保存」）：看内容不该被锁挡住，写盘那一步（弹窗里的保存键）才置灰。
                React.createElement(RowMenu, {
                  key: 'menu',
                  label: t('row.menu', { name: p.id }),
                  items: [
                    { key: 'edit', label: t('agm.btn.edit'), disabled: busy !== null || scopeIsSession(), title: scopeIsSession() ? promptBlockTitle : undefined, onClick: function () { openQuickEdit(p) } },
                    { key: 'delete', label: t('agm.btn.delete'), danger: true, disabled: busy !== null || promptWriteBlocked, title: promptWriteBlocked ? promptBlockTitle : undefined, onClick: function () { setQuickConfirm({ id: p.id }) } },
                    // 「全部关闭」放在最后（删除下面）：它是停机动作（用户 2026-11-06）。
                    ...(scopeLeaseCount('quickPrompts', p.id) > 0 ? [{ key: 'stop', label: t('scope.unifiedClose'), danger: true, disabled: busy !== null || state.anyLocked === true, onClick: function () { setQuickStop({ id: p.id }) } }] : []),
                  ],
                }),
              ],
            })
          }
          // 快捷提示词那一组。整段独立于上面的 `body`：它读失败只红自己那一组，
          // 不该把预设列表一起打成错误页（两件事各自有各自的结论）。
          // 列表四态（切片四）：失败 = EmptyState + 重试（只重读本组清单）。
          var quickSection = groupCard('quick', t('prompts.group.quick'), quick.prompts.length, quickBulkButton,
            quick.error
              ? React.createElement(ListStates, { t: t, state: 'error', text: quick.error, onRetry: function () { refreshQuick() } })
              : !quick.prompts.length
                ? React.createElement(ListStates, { t: t, state: 'empty', text: t('quickprompt.empty') })
                : !visibleQuick.length
                  ? React.createElement(ListStates, { t: t, state: 'search', text: t('agm.empty.search'), onClearFilter: function () { setQuery('') } })
                  : orderedQuick.map(renderQuick), quickEnabledCount > 0)
          // 列表四态（切片四）：加载 / 失败（EmptyState + 重试）/ 空 / 无结果（+ 清除筛选）/ 有数据。
          var body = state.loading && !state.presets.length
            ? React.createElement(ListStates, { t: t, state: 'loading' })
            : state.error
              ? React.createElement(ListStates, { t: t, state: 'error', text: state.error, onRetry: function () { refresh() } })
              : !state.presets.length
                ? React.createElement(ListStates, { t: t, state: 'empty', text: t('agm.empty') })
                : !visiblePresets.length
                  ? React.createElement(ListStates, { t: t, state: 'search', text: t('agm.empty.search'), onClearFilter: function () { setQuery('') } })
                  : React.createElement('div', null, orderedPresets.map(function (p) {
                    // 「生效中」= 当前真正在起作用的基线：启用的场景绑了它，就是它（用户裁定）；
                    // 否则看文件比对。p.fileApplied 单独留着，说明「AGENTS.md 里确实是它」。
                    var viaScene = p.activeVia === 'scene'
                    // 会话层（0.21.2）：生效标记按**本会话真正注入的正文**投影 —— 会话覆盖、
                    // 全局沿用、场景绑定、冻结快照都算（服务端按内容比对，见 sessionActive）。
                    // `sessionOwned` 才是「本会话单独应用了它」；开关的开态看**是否生效**
                    // （用户 2026-10-21：全局那行明明「本会话沿用」，开关却是关的，看起来像没开）。
                    // 沿用的那份点开关 = 把它钉到本会话（不是关掉：提示词域没有「不用任何预设」态）。
                    var sessionOwned = scopeIsSession() && !!sessionPrompt && sessionPrompt.presetId === p.id
                    var sessionActive = scopeIsSession() && !sessionCustomBody && (sessionOwned || p.sessionActive === true)
                    var rowOn = scopeIsSession() ? sessionActive : p.active === true
                    var refs = p.refs || []
                    var restoreRef = refs.some(function (r) { return r.kind === 'restore' })
                    // 场景绑定与「当前应用的」那份拦得住删除（判据见 blockingRefsOf 的说明）。
                    var blockingTexts = blockingRefsOf(p)
                    // 场景绑的就是它，但 AGENTS.md 里的内容不是它（被手改过？）→ 说清楚，
                    // 并留"再点一次那颗开关"这条路写回。
                    var fileMismatch = !!sceneDriver && sceneDriver.presetId === p.id && !p.fileApplied
                    // 场景接管的是**别的**预设时，应用这一份 = 把该场景改绑到它（用户裁定
                    // 2026-09-17：未锁定时切换要可用，并且同步写进场景档案），所以不再拦截；
                    // 只在 title 里把后果说出来，用户点了才知道会发生什么。
                    var applyRebinds = !!sceneDriver && sceneDriver.presetId !== p.id
                    // 列表行两行制（REDESIGN §3.4，切片四）：行 1 状态点 + id + 至多 1 个
                    // tag（生效中 / 内容与 AGENTS.md 不一致）；行 2 描述 + 元信息。
                    // 「AGENTS.md 里是它 / 退出场景后恢复」降为行 2 的弱色元信息；
                    // 场景绑定不在这里标（谁在引用它，点「删除」时会逐条说出来）。
                    return React.createElement(ListRow, {
                      key: p.id,
                      dots: [React.createElement(StatusDot, {
                        key: 'dot',
                        tone: (scopeIsSession() ? sessionActive : rowOn) ? 'ok' : 'idle',
                        // 来源标记只标**本会话覆盖**：沿用的那一份是绿点但不是 scoped（用户
                        // 2026-10-21：沿用被点上"来源"环，看起来像本会话单独设过）。
                        scoped: scopeIsSession() && sessionOwned,
                        title: scopeIsSession()
                          ? (sessionOwned ? scopeT('scope.prompt.sessionOverride')
                            : sessionActive ? scopeT('scope.prompt.inherited') : t('agm.inactive'))
                          : (rowOn
                            ? (viaScene ? t('agm.active.hint.scene', { scene: (state.scenePrompt && state.scenePrompt.label) || (state.scenePrompt && state.scenePrompt.scene) || '' }) : t('agm.active.hint.file'))
                            : t('agm.inactive')),
                      })],
                      name: p.id,
                      tag: !scopeIsSession() && fileMismatch
                        ? React.createElement('span', { className: 'dsm-tag dsm-tag-off', title: t('agm.file.mismatch.hint') }, t('agm.file.mismatch'))
                        : (!scopeIsSession() && rowOn ? React.createElement('span', { className: 'dsm-tag' }, t('agm.active')) : null),
                      // 会话层只留描述：AGENTS.md 的文件比对 / 退出恢复是全局口径，摆在这一层会各说各话。
                      meta: [
                        p.description ? React.createElement('span', { key: 'desc', className: 'dsm-listrow-meta-desc', title: p.description }, p.description) : null,
                        // 会话层沿用（全局 / 场景 / 冻结快照）时点出「这不是本会话单独应用的」，
                        // 否则用户会以为右边那颗开关本来就开着。
                        scopeIsSession() && sessionActive && !sessionOwned
                          ? React.createElement('span', { key: 'inherited', className: 'dsm-listrow-meta-info', title: scopeT('scope.prompt.inherited.hint') }, scopeT('scope.prompt.inherited'))
                          : null,
                        !scopeIsSession() && !p.active && p.fileApplied ? React.createElement('span', { key: 'applied', className: 'dsm-listrow-meta-info', title: t('agm.file.applied.hint') }, t('agm.file.applied')) : null,
                        !scopeIsSession() && restoreRef ? React.createElement('span', { key: 'restore', className: 'dsm-listrow-meta-info', title: t('agm.restore.tag.hint') }, t('agm.restore.tag')) : null,
                      ],
                      side: React.createElement(Switch, {
                        // 「应用 / 取消应用」同一颗药丸开关（0.19.1 起有两个方向）：
                        //   关 → 点 = 应用（把这份内容写进 AGENTS.md）；
                        //   开（AGENTS.md 里就是它）→ 点 = **取消应用**（把 AGENTS.md 恢复成
                        //     **开始应用提示词之前**的那一份 —— 中途应用过别的预设也一并撤销，
                        //     不是只退一步；见 `service.ts` 的 `backupGlobal`）。此前这颗开关只有
                        //     「应用」一个方向，用户实测「开启后无法关闭，也不能删除」—— 那是开关
                        //     与删除保护一起构成的死锁。
                        //   开但由**场景**驱动（`activeVia === 'scene'`）→ 点 = 应用（重新写回 /
                        //     换绑场景）；撤销归场景页管，本页不该把场景的绑定偷偷撤掉。
                        // 没有链起点可回时（播种出来的 default 就是这样）不开弹窗，
                        // 只给一条说明，并把出路（应用别的预设 / 直接编辑 AGENTS.md）说清楚。
                        on: rowOn,
                        disabled: busy !== null || (scopeIsSession() ? scopeState.locked === true : promptWriteBlocked),
                        label: t('agm.apply.switch') + ' ' + p.id,
                        title: scopeIsSession()
                          ? (sessionOwned ? t('scope.prompt.restoreGlobal')
                            : sessionActive ? scopeT('scope.prompt.pinSwitch', { id: p.id })
                            : scopeT('scope.prompt.applyToSession', { id: p.id }))
                          : promptWriteBlocked ? promptBlockTitle
                          : applyRebinds ? t('agm.apply.rebindScene', { scene: sceneDriverLabel })
                          : p.active
                            ? (viaScene ? t('agm.apply.switch.on')
                              : (unapplyReady ? (unapplyRemoves ? t('agm.unapply.switch.onRemove') : t('agm.unapply.switch.on')) : t('agm.unapply.switch.blocked')))
                            : t('agm.apply.hint'),
                        onClick: function () {
                          if (scopeIsSession()) {
                            if (sessionOwned) { setApplyConfirm({ id: p.id, unapply: true, session: true }); return }
                            setApplyConfirm({ id: p.id, session: true }); return
                          }
                          if (!p.active || viaScene) { setApplyConfirm({ id: p.id }); return }
                          if (!unapplyReady) { setState(function (s) { return Object.assign({}, s, { deny: t('agm.unapply.unavailable') }) }); return }
                          setApplyConfirm({ id: p.id, unapply: true })
                        },
                      }),
                      actions: [
                        // 同快捷提示词：编辑与删除都收进 ⋯，锁定态能打开编辑页、保存键在弹窗里置灰。
                        React.createElement(RowMenu, {
                          key: 'menu',
                          label: t('row.menu', { name: p.id }),
                          items: [
                            // 会话层（0.21.2 第三轮）：预设库仍是全局资产，「编辑」这一项切换语义 ——
                            // 编辑的是**本会话生效正文**（写侧车），不再禁用。全局状态区块删除后，
                            // 「编辑本会话正文」就靠这一项保持可达（用户裁定不新开区块）。
                            scopeIsSession()
                              ? { key: 'edit-session', label: scopeT('scope.prompt.editSessionBody'), disabled: busy !== null || scopeState.locked === true, title: scopeState.locked === true ? scopeT('scope.lock.blockedSession') : undefined, onClick: openSessionEdit }
                              : { key: 'edit', label: t('agm.btn.edit'), disabled: busy !== null, onClick: function () { openEdit(p) } },
                            // 「恢复全局」在会话层必须有出口：content 覆盖时没有哪一行显示「生效中」，
                            // 那颗开关也就指不到它。挂在行菜单里（覆盖存在时每行都有，语义相同）。
                            scopeIsSession() && sessionPrompt
                              ? { key: 'restore-global', label: t('scope.prompt.restoreGlobal'), disabled: busy !== null || scopeState.locked === true, onClick: function () { setApplyConfirm({ id: sessionPrompt.presetId || '', unapply: true, session: true }) } }
                              : null,
                            {
                              key: 'delete', label: t('agm.btn.delete'), danger: true,
                              disabled: busy !== null || promptWriteBlocked,
                              title: blockingTexts.length > 0 ? t('agm.btn.delete.blocked.refs', { refs: blockingTexts.join(t('agm.ref.sep')) }) : promptBlockTitle,
                              onClick: function () {
                                // 被引用中的预设**点得动但删不掉**：当面说出「谁在用 / 该怎么解除」，
                                // 而不是让用户对着禁用按钮猜（disabled 的按钮连 title 都不弹）。
                                // 宿主侧同一判据同样拒绝，这里只是先说。
                                // 拦的是两类：场景绑定、以及**当前应用的**那份（后者删了 AGENTS.md
                                // 照旧生效，会留下一个看不懂的中间态）。播种出来的副本不在其列。
                                if (blockingTexts.length > 0) { setState(function (s) { return Object.assign({}, s, { deny: t('agm.btn.delete.blocked.refs', { refs: blockingTexts.join(t('agm.ref.sep')) }) }) }); return }
                                setApplyConfirm({ id: p.id, remove: true, removeFileApplied: p.fileApplied === true })
                              },
                            },
                          ].filter(Boolean),
                        }),
                      ],
                    })
                  }))

          return React.createElement('section', { className: 'dsm-section' },
            // 页头一行化：新增 · 导入 · 导出 · 回收站；统计内联。
            React.createElement(PageHead, {
              title: t('tabs.prompts'),
              desc: t('prompts.desc'),
              // 三格：两类各自计数 + 生效中。第一格的文案点明「全局」—— 页面上现在有两类
              // 提示词，只说「提示词」会让用户以为快捷那几条没被算进来。快捷那格用
              // 「启用 / 总数」的比例（关掉的照样列着，只是不进 `/` 菜单，所以"总数"要看得见）。
              stats: [
                [state.presets.length, t('agm.stat.total')],
                [scopeIsSession() ? sessionActiveCount : activeCount, t('agm.stat.active')],
                [quickEnabledCount + '/' + quick.prompts.length, t('quickprompt.stat')],
              ],
              actions: [
                React.createElement('button', { key: 'new', type: 'button', className: 'dsm-btn', disabled: promptWriteBlocked, title: promptWriteBlocked ? promptBlockTitle : undefined, onClick: function () { setCreateModal(takeFormDraft('prompt:create') || { kind: 'global', id: '', content: '', description: '', error: null }) } }, t('agm.btn.new')),
                React.createElement('button', { key: 'import', type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: busy !== null || promptWriteBlocked, title: promptWriteBlocked ? promptBlockTitle : undefined, onClick: function () { setImportResult(null); setImportOpen(true) } }, t('agm.btn.import')),
                React.createElement('button', { key: 'export', type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: busy !== null || !(state.presets.length || quick.prompts.length), onClick: function () { setExportState({ busy: false, result: null }) } }, t('export.presets')),
                React.createElement('button', { key: 'trash', type: 'button', className: 'dsm-btn dsm-btn-secondary', onClick: function () { setTrash(true) } }, t('trash.btn.open')),
                scopeLeaseKeys('quickPrompts').length > 0 ? React.createElement('button', { key: 'stopall', type: 'button', className: 'dsm-btn dsm-btn-danger-outline', disabled: busy !== null || state.anyLocked === true, onClick: stopAllQuick }, t('scope.stopAll')) : null,
              ],
            }),
            state.anyLocked === true && !scopeIsSession() ? React.createElement('div', { className: 'dsm-feedback dsm-warning', role: 'status' }, t('lock.banner')) : null,
            // 场景接管时把「为什么应用按钮点不动」直接写出来，而不是让用户对着置灰的按钮猜。
            // **锁定期间不显示**：那时「应用别的预设会改绑场景」是句空话（按钮全灰），与上面
            // 那条锁定横幅并排还会互相矛盾 —— MCP / 技能 / 子智能体 / 记忆四页都是
            // 「锁定时只显示锁定横幅」，提示词页此前漏了这层互斥，于是同一件事说了两遍
            // （用户 2026-09-19 截图：提示词页两条黄条，其他管理页只有一条）。
            (state.anyLocked !== true && sceneDriver && !scopeIsSession()) ? React.createElement('div', { className: 'dsm-feedback dsm-warning', role: 'status' }, t('agm.sceneLock.notice', { scene: sceneDriverLabel, id: sceneDriver.presetId })) : null,
            // 共享 agents 根那一份 AGENTS.md（`~/.agents/AGENTS.md`）**只读提示**：0.2.1 起
            // 官方把用户全局链扩成两份并列（`$DSH_HOME/AGENTS.md` → `<agentsHome>/AGENTS.md`），
            // 这一页只管得到前一份。所以"改了没生效"有了第二个解释 —— 真正在说话的是后一份。
            // 只提示、不给写入入口：这不是本插件的预设，写它会与官方的去重/刷新规则互相覆盖。
            (state.current && state.current.agentsHomeAgentsMd && state.current.agentsHomeAgentsMd.exists)
              ? React.createElement('div', { className: 'dsm-feedback', role: 'status' }, t('agm.agentsHome.present', { path: state.current.agentsHomeAgentsMd.path }))
              : null,
            // 本会话正文是手写的（不属于任何预设）：列表里没有一行会显示「生效中」，
            // 不说一句用户就会以为提示词没生效（0.21.2 复核）。恢复入口在行菜单的「恢复全局」。
            scopeIsSession() && sessionCustomBody
              ? React.createElement('div', { className: 'dsm-feedback', role: 'status' }, scopeT('scope.prompt.customBody'))
              : null,
            // 一次性拒绝说明（被引用的预设删不掉）：不替换列表，只加一条横幅。
            state.deny ? React.createElement(Notice, { kind: 'warn', text: state.deny }) : null,
            // 搜索框：页头之下、列表之前（与 MCP / 技能 / 记忆页同一位置与样式）。
            // 只放一个输入框、没有第二个筛选器，就不套 `dsm-source-filter`（宽度交给 CSS）。
            // 列表工具条（REDESIGN §3.3，切片四）：搜索住 children；两类共用一颗搜索框，
            // 批量启停（快捷组那颗）按 2026-10-01 裁定留在组头，batch 槽留空。
            React.createElement(Toolbar, null,
              React.createElement('input', {
                className: 'dsm-control dsm-search', value: query, 'aria-label': t('search'),
                placeholder: t('agm.search.placeholder'),
                onChange: function (e) { setQuery(e.target.value) },
              })),
            // 会话层不再有独立状态区块（用户 2026-10-21 裁定）：应用 / 取消应用仍是行内那颗
            // 开关，编辑本会话正文 / 恢复全局走行菜单（见上面 RowMenu）。冻结状态不另做展示 ——
            // 需要查证时看「注入实况」。
            // 两段各一张可折叠卡片：卡片头是组名 + 条数（点它收起/展开），卡片体里才是条目。
            groupCard('global', t('prompts.group.global'), state.presets.length, null, body, activeCount > 0),
            quickSection,
            state.notice ? React.createElement(Notice, { kind: state.notice.kind, text: state.notice.text }) : null,
            exportState ? React.createElement(ExportModal, {
              key: 'export', t: t, title: t('export.presets'),
              // 两类一起列、按类分组（键前缀 `q:` 标快捷）：勾完一次就能把两类都带走，
              // 不必为了导另一类再开一次弹窗。
              items: state.presets.map(function (p) { return { key: p.id, name: p.id, desc: p.description || '', group: t('prompts.group.global') } })
                .concat(quick.prompts.map(function (p) { return { key: 'q:' + p.id, name: p.id, desc: p.description || '', group: t('prompts.group.quick') } })),
              busy: exportState.busy, result: exportState.result,
              onClose: function () { setExportState(null) },
              onSubmit: function (names, outDir) {
                setExportState({ busy: true, result: null })
                var quickIds = [], presetIds = []
                names.forEach(function (k) {
                  if (String(k).indexOf('q:') === 0) quickIds.push(String(k).slice(2))
                  else presetIds.push(String(k))
                })
                var calls = []
                if (presetIds.length) calls.push({ kind: 'presets', call: apiCall('bundle-export', { kind: 'presets', names: presetIds, outDir: outDir }) })
                if (quickIds.length) calls.push({ kind: 'quick-prompts', call: apiCall('bundle-export', { kind: 'quick-prompts', names: quickIds, outDir: outDir }) })
                Promise.all(calls.map(function (c) { return c.call.catch(function (e) { return { ok: false, error: errMsg(e) } }) })).then(function (all) {
                  // 两类各打一个 zip（文件名里带 kind，不会互相覆盖）。两份结果都要说出来：
                  // 只报第一个就是"看起来全导了"，而第二个可能根本没写出去。
                  var texts = all.map(function (res, i) {
                    var one = res && res.ok ? exportResultText(t, res) : translateError(t, res)
                    return calls.length > 1 ? t(calls[i].kind === 'presets' ? 'prompts.group.global' : 'prompts.group.quick') + '：' + one : one
                  })
                  var okAll = all.length > 0 && all.every(function (res) { return res && res.ok })
                  setExportState({ busy: false, result: { ok: okAll, warning: okAll && all.some(function (r) { return (r.missing || []).length }) }, text: texts.join('；') })
                })
              },
            }) : null,
            // 本页的回收站（42-shared-ui.js）：两组 —— 提示词预设 + 快捷提示词，
            // 各带标题与自己的批量条（2026-10-10「提示词的回收站要分成两部分」的裁定不变）。
            trash ? React.createElement(TrashModal, {
              t: t,
              domain: 'prompts',
              // 恢复 / 永久删除写的都是全局那一份提示词内容 → 与其余写口同一判据（0.21.2：
              // 此前只挡会话层，场景锁着时回收站里的写仍然能过）。
              locked: promptWriteBlocked,
              onClose: function () { setTrash(false) },
              onReload: function () { refresh(true) },
            }) : null,
            // 编辑：id 与内容都可改（改 id = 目录改名，场景绑定由宿主一起改名）。
            editModal ? React.createElement(Modal, { className: 'dsm-modal-form-tall', title: t('agm.edit.title') + ' · ' + editModal.id, closeLabel: t('btn.close'), onClose: function () { stashFormDraft('prompt:edit:' + editModal.id, editModal); setEditModal(null) } },
              React.createElement('div', { className: 'dsm-field' },
                React.createElement('label', { className: 'dsm-label' }, t('agm.field.id')),
                React.createElement('input', { className: 'dsm-control', value: editModal.nextId || '', onChange: function (e) { setEditModal(Object.assign({}, editModal, { nextId: e.target.value, error: null })) } }),
                React.createElement('p', { className: 'dsm-help' }, t('agm.field.id.hint'))),
              React.createElement('div', { className: 'dsm-field' },
                // 上限与宿主侧 `src/prompts/service.ts` 的 `DEFAULT_PRESET_DESC_MAX_LENGTH`
                // 同数（客户端镜像 `PRESET_DESC_MAX`）：描述从 0.14.0 起会进模型清单
                // （`prompt_manager_list` 要打出来，模型才能在预设之间做选择），所以它有了
                // 预算 —— 写多少模型就能读到多少，与 MCP 备注那条同一条口径。
                React.createElement('div', { className: 'dsm-budget-meta' },
                  React.createElement('label', { className: 'dsm-label' }, t('agm.field.desc')),
                  React.createElement('span', { className: 'dsm-char-count' + (String(editModal.description || '').length > PRESET_DESC_MAX ? ' dsm-char-over' : '') }, String(editModal.description || '').length + ' / ' + PRESET_DESC_MAX)),
                React.createElement('input', { className: 'dsm-control', maxLength: PRESET_DESC_MAX, placeholder: t('agm.field.desc.placeholder'), value: editModal.description || '', onChange: function (e) { setEditModal(Object.assign({}, editModal, { description: e.target.value })) } })),
              React.createElement('div', { className: 'dsm-field' },
                React.createElement('label', { className: 'dsm-label' }, t('agm.field.content')),
                React.createElement('textarea', { className: 'dsm-control dsm-textarea-lg', value: editModal.content, onChange: function (e) { setEditModal(Object.assign({}, editModal, { content: e.target.value })) } })),
              editModal.error ? React.createElement('div', { className: 'dsm-feedback dsm-error' }, editModal.error) : null,
              // 冲突（文件在别处被改过）：给两条出路，别让用户只能关掉重来。
              // 覆盖保存 = 不带指纹重发，服务端按旧行为写；重新加载 = 丢掉本地改动读磁盘那份。
              editModal.stale ? React.createElement('div', { className: 'dsm-feedback-row' },
                React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: busy !== null, onClick: reloadEdit }, t('stale.write.reload')),
                React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: busy !== null, onClick: function () { doUpdate(true) } }, t('stale.write.overwrite'))) : null,
              // 锁定态与会话层都说「为什么保存键是灰的」：编辑页照常能打开（用户 2026-10-12），
              // 挡的只是写盘那一步 —— 提示词全局一份，停在某个对话里改不动它。
              promptWriteBlocked ? React.createElement('div', { className: 'dsm-feedback dsm-warning', role: 'status' }, promptBlockTitle) : null,
              React.createElement('div', { className: 'dsm-modal-actions' },
                React.createElement('button', { type: 'button', className: 'dsm-btn', disabled: busy !== null || promptWriteBlocked || !String(editModal.nextId || '').trim(), onClick: function () { doUpdate(false) } }, t('agm.btn.save')))) : null,
            // 新建：id + 描述 + **正文文本框**（用户直接写内容）。原先还有一格「或从现有预设复制」，
            // 用户 2026-09-30 要求删掉 —— 抄一份再改是编辑页的事，新建时只想直接写。
            // 弹窗高度跟着内容走（2026-10-10 拆掉 `dsm-modal-fixed` 定高）：当初定高是怕切类型时
            // 「从现有预设复制」那行出现/消失让框跳，那格删掉后内容不再随类型变化，定高失去
            // 理由；余下高度留在正文框和动作栏之间，成了一截空白（用户截图）。普通弹窗装不下
            // 自己滚，正文框静止在 dsm-textarea-lg 的下限上、只能往下拖（与新建人设同款手感）。
            // 标题用 agm.new.title（「新增提示词」）而不是按钮那颗 agm.btn.new（「新增」）：
            // 弹窗里已经看不到那颗按钮了，标题光写"新增"不知道在新增什么（用户 2026-10-12）。
            createModal ? React.createElement(Modal, { className: 'dsm-modal-form-tall', title: t('agm.new.title'), closeLabel: t('btn.close'), onClose: function () { stashFormDraft('prompt:create', createModal); setCreateModal(null) } },
              kindPicker(createModal.kind, function (v) { setCreateModal(Object.assign({}, createModal, { kind: v, error: null })) }),
              React.createElement('div', { className: 'dsm-field' },
                React.createElement('label', { className: 'dsm-label' }, t('agm.field.id')),
                React.createElement('input', { className: 'dsm-control', placeholder: t('agm.field.id.placeholder'), value: createModal.id, onChange: function (e) { setCreateModal(Object.assign({}, createModal, { id: e.target.value, error: null })) } }),
                React.createElement('p', { className: 'dsm-help' }, t('agm.field.id.hint'))),
              React.createElement('div', { className: 'dsm-field' },
                React.createElement('div', { className: 'dsm-budget-meta' },
                  React.createElement('label', { className: 'dsm-label' }, t('agm.field.desc')),
                  React.createElement('span', { className: 'dsm-char-count' + (String(createModal.description || '').length > PRESET_DESC_MAX ? ' dsm-char-over' : '') }, String(createModal.description || '').length + ' / ' + PRESET_DESC_MAX)),
                React.createElement('input', { className: 'dsm-control', maxLength: PRESET_DESC_MAX, placeholder: t('agm.field.desc.placeholder'), value: createModal.description || '', onChange: function (e) { setCreateModal(Object.assign({}, createModal, { description: e.target.value })) } })),
              // 原先这里有一格「或从现有预设复制」—— 用户 2026-09-30 要求删掉：新建时想要的正文
              // 直接写在下面那格里，抄一份再改是编辑页的事。
              React.createElement('div', { className: 'dsm-field' },
                React.createElement('label', { className: 'dsm-label' }, t('agm.field.content')),
                React.createElement('textarea', { className: 'dsm-control dsm-textarea-lg', placeholder: t(createModal.kind === 'quick' ? 'quickprompt.field.content.placeholder' : 'agm.field.content.placeholder'), value: createModal.content || '', onChange: function (e) { setCreateModal(Object.assign({}, createModal, { content: e.target.value })) } })),
              createModal.error ? React.createElement('div', { className: 'dsm-feedback dsm-error' }, createModal.error) : null,
              // 与编辑弹窗同一口径（0.21.2）：会话层 / 锁定态都能打开表单，写盘那一步置灰并说明。
              promptWriteBlocked ? React.createElement('div', { className: 'dsm-feedback dsm-warning', role: 'status' }, promptBlockTitle) : null,
              React.createElement('div', { className: 'dsm-modal-actions' },
                React.createElement('button', { type: 'button', className: 'dsm-btn', disabled: busy !== null || promptWriteBlocked || !String(createModal.id || '').trim(), onClick: function () { submitCreate(createModal.id, createModal.content, createModal.description) } }, t('agm.btn.create')))) : null,
            // 三种确认共用一个弹窗：删除 / 取消应用 / 应用（`applyConfirm` 上的标记位区分）。
            applyConfirm ? React.createElement(Modal, {
              className: 'dsm-modal-sm',
              title: applyConfirm.session
                ? (applyConfirm.unapply ? t('scope.prompt.restoreGlobal') : scopeT('scope.prompt.applyToSession', { id: applyConfirm.id }))
                : applyConfirm.remove ? (t('agm.remove.title') + ' · ' + applyConfirm.id) : ((applyConfirm.unapply ? t('agm.unapply.title') : t('agm.applyModal.title')) + ' · ' + applyConfirm.id),
              closeLabel: t('btn.close'), onClose: function () { setApplyConfirm(null) },
            },
              applyConfirm.session
                ? React.createElement('div', null,
                    React.createElement('p', { className: 'dsm-help' }, applyConfirm.unapply
                      ? scopeT('scope.prompt.clearSessionBodyGeneric')
                      : scopeT('scope.prompt.applySessionBody', { id: applyConfirm.id })),
                    React.createElement('div', { className: 'dsm-feedback dsm-warning' }, scopeT('scope.prompt.applySessionNote')))
                : applyConfirm.remove
                ? React.createElement('div', null,
                    React.createElement('p', { className: 'dsm-help' }, t('agm.remove.title') + ' ' + applyConfirm.id + t('agm.remove.suffix')),
                    // 删的正是「AGENTS.md 里就是它」的那一份 → 必须说清**文件不会被改动、
                    // 全局提示词照旧生效**，否则用户会以为删除把全局提示词一起清掉了。
                    // 注意这条只可能落在**播种出来的副本**上：真正「当前应用的」那份已经在
                    // blockingRefsOf 里被拦住，根本走不到这个弹窗（用户 2026-10-10 的要求）。
                    applyConfirm.removeFileApplied ? React.createElement('div', { className: 'dsm-feedback dsm-warning' }, t('agm.remove.fileNote')) : null)
                : applyConfirm.unapply
                  ? React.createElement('div', null,
                      // 删文件那一支必须换文案：说"恢复成开始应用之前的那份内容"会让用户以为文件还在。
                      React.createElement('p', { className: 'dsm-help' }, unapplyRemoves ? t('agm.unapply.bodyRemove', { id: applyConfirm.id }) : t('agm.unapply.body', { id: applyConfirm.id })),
                      React.createElement('div', { className: 'dsm-feedback dsm-warning' }, unapplyRemoves ? t('agm.unapply.noteRemove') : t('agm.unapply.note')))
                  : React.createElement('div', null,
                      React.createElement('p', { className: 'dsm-help' }, t('agm.apply.prefix') + applyConfirm.id + t('agm.apply.suffix')),
                      React.createElement('div', { className: 'dsm-feedback dsm-warning' }, t('agm.apply.note')),
                      // 0.21.2 第三轮：全局层写的是**未来基线**，已存在会话冻结在各自快照里。
                      // 必须在点下去之前就说清，否则"应用了却没变化"会被当成故障。
                      React.createElement('div', { className: 'dsm-feedback dsm-warning', role: 'status' }, scopeIsWorkspace() ? t('scope.prompt.globalApplyNote.workspace') : t('scope.prompt.globalApplyNote'))),
              React.createElement('div', { className: 'dsm-modal-actions' },
                React.createElement('button', { type: 'button', className: 'dsm-btn ' + (!applyConfirm.session && (applyConfirm.remove || (applyConfirm.unapply && unapplyRemoves)) ? 'dsm-btn-danger' : ''), disabled: busy !== null, onClick: function () { if (applyConfirm.remove) doRemove({ id: applyConfirm.id }); else if (applyConfirm.unapply) doUnapply(); else doApply(applyConfirm.id) } }, applyConfirm.session
                  ? (applyConfirm.unapply ? t('scope.prompt.restoreGlobal') : t('agm.btn.confirmApply'))
                  : applyConfirm.remove ? t('agm.btn.confirmRemove') : (applyConfirm.unapply ? (unapplyRemoves ? t('agm.btn.confirmUnapplyRemove') : t('agm.btn.confirmUnapply')) : t('agm.btn.confirmApply'))))) : null,
            // 会话层「编辑本会话生效正文」（0.21.2）：预填生效正文，保存写侧车。
            sessionEdit ? React.createElement(Modal, {
              className: 'dsm-modal-form-tall',
              title: scopeT('scope.prompt.editTitle'),
              closeLabel: t('btn.close'),
              onClose: function () { stashFormDraft('prompt:session', sessionEdit); setSessionEdit(null) },
            },
              React.createElement('p', { className: 'dsm-help' }, scopeT('scope.prompt.editHint')),
              React.createElement('div', { className: 'dsm-field' },
                React.createElement('label', { className: 'dsm-label' }, scopeT('scope.prompt.editTitle')),
                React.createElement('textarea', {
                  className: 'dsm-control dsm-textarea-lg',
                  value: sessionEdit.content || '',
                  onChange: function (e) { setSessionEdit(Object.assign({}, sessionEdit, { content: e.target.value, error: null })) },
                })),
              sessionEdit.error ? React.createElement('div', { className: 'dsm-feedback dsm-error' }, sessionEdit.error) : null,
              React.createElement('div', { className: 'dsm-modal-actions' },
                React.createElement('button', { type: 'button', className: 'dsm-btn', disabled: busy !== null, onClick: doSessionEditSave }, t('agm.btn.save')))) : null,
            importOpen ? React.createElement(ImportModal, {
              key: 'imp', t: t, title: t('agm.btn.import'), accept: '.md', hint: t('upload.drop.prompt'),
              busy: importBusy, result: importResult,
              // 会话层 / 锁定态：提示词内容写的是全局那一份，导入链同样收口（0.21.2）。
              disabled: promptWriteBlocked,
              disabledTitle: promptBlockTitle,
              // 类型选择放在弹窗顶部（`extra` 槽）：一次导入只进一类，选完再拖文件。
              extra: kindPicker(importKind, setImportKind),
              requirement: t('upload.req.prompt'),
              requirementTitle: [t('upload.requirement.prompt.1'), t('upload.requirement.prompt.2'), t('upload.requirement.prompt.3')].join('\n'),
              onClose: function () { setImportOpen(false); setImportResult(null) },
              onSubmit: function (_entries, files) { doImportFiles(files) },
            }) : null,
            // 快捷提示词的编辑：正文直接来自列表（`quickprompt-list` 连正文一起回），
            // 不像预设那样还要再发一次 read。
            quickEdit ? React.createElement(Modal, { title: t('quickprompt.edit.title') + ' · ' + quickEdit.id, closeLabel: t('btn.close'), onClose: function () { stashFormDraft('prompt:quick:' + quickEdit.id, quickEdit); setQuickEdit(null) } },
              React.createElement('div', { className: 'dsm-field' },
                React.createElement('label', { className: 'dsm-label' }, t('agm.field.id')),
                React.createElement('input', { className: 'dsm-control', value: quickEdit.nextId || '', onChange: function (e) { setQuickEdit(Object.assign({}, quickEdit, { nextId: e.target.value, error: null })) } }),
                React.createElement('p', { className: 'dsm-help' }, t('quickprompt.field.id.hint'))),
              React.createElement('div', { className: 'dsm-field' },
                React.createElement('div', { className: 'dsm-budget-meta' },
                  React.createElement('label', { className: 'dsm-label' }, t('agm.field.desc')),
                  React.createElement('span', { className: 'dsm-char-count' + (String(quickEdit.description || '').length > PRESET_DESC_MAX ? ' dsm-char-over' : '') }, String(quickEdit.description || '').length + ' / ' + PRESET_DESC_MAX)),
                React.createElement('input', { className: 'dsm-control', maxLength: PRESET_DESC_MAX, placeholder: t('quickprompt.field.desc.placeholder'), value: quickEdit.description || '', onChange: function (e) { setQuickEdit(Object.assign({}, quickEdit, { description: e.target.value })) } })),
              React.createElement('div', { className: 'dsm-field' },
                React.createElement('label', { className: 'dsm-label' }, t('quickprompt.field.content')),
                React.createElement('textarea', { className: 'dsm-control dsm-textarea-lg', value: quickEdit.content, onChange: function (e) { setQuickEdit(Object.assign({}, quickEdit, { content: e.target.value })) } })),
              quickEdit.error ? React.createElement('div', { className: 'dsm-feedback dsm-error' }, quickEdit.error) : null,
              // 同预设编辑：锁定态 / 会话层都能打开，保存键置灰并说明原因（0.21.2：
              // 会话层那句用 `scope.prompt.libraryGlobalOnly`，与预设编辑弹窗同一口径）。
              promptWriteBlocked ? React.createElement('div', { className: 'dsm-feedback dsm-warning', role: 'status' }, promptBlockTitle) : null,
              React.createElement('div', { className: 'dsm-modal-actions' },
                React.createElement('button', { type: 'button', className: 'dsm-btn', disabled: busy !== null || promptWriteBlocked || !String(quickEdit.nextId || '').trim(), onClick: doQuickUpdate }, t('agm.btn.save')))) : null,
            quickConfirm ? React.createElement(Modal, { className: 'dsm-modal-sm', title: t('quickprompt.remove.title') + ' · ' + quickConfirm.id, closeLabel: t('btn.close'), onClose: function () { setQuickConfirm(null) } },
              React.createElement('p', { className: 'dsm-help' }, t('quickprompt.remove.hint')),
              React.createElement('div', { className: 'dsm-modal-actions' },
                React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: busy !== null, onClick: function () { setQuickConfirm(null) } }, t('btn.cancel')),
                React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-danger', disabled: busy !== null, onClick: function () { doQuickRemove(quickConfirm.id) } }, t('agm.btn.confirmRemove')))) : null,
            quickStop ? React.createElement(Modal, { key: 'quick-stop', className: 'dsm-modal-sm', title: t('scope.unifiedClose'), closeLabel: t('btn.close'), onClose: function () { setQuickStop(null) } },
              React.createElement('p', { className: 'dsm-help' }, t('scope.unifiedClose.viewDesc', { name: quickStop.id })),
              React.createElement('div', { className: 'dsm-modal-actions' },
                React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: busy !== null, onClick: function () { setQuickStop(null) } }, t('btn.cancel')),
                React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-danger', disabled: busy !== null, onClick: function () { doQuickStop(quickStop.id) } }, t('scope.unifiedClose')))) : null,
            // 新建撞名确认窗。放在最后渲染 = 盖在新建弹窗之上（两个弹窗都开着，用户确认/取消
            // 之后回到那张还填着内容的表单，不用重新输入）。
            dupAsk ? React.createElement(DupNameDialog, {
              key: 'dup-name', t: t, kind: t('dup.kind.prompt'),
              name: dupAsk.name, finalName: dupAsk.finalId, action: 'create',
              busy: busy !== null,
              onConfirm: function () { setDupAsk(null); doCreate(dupAsk.finalId, dupAsk.content, dupAsk.description) },
              onCancel: function () { setDupAsk(null) },
            }) : null)
        }

