        // 变更单 01 之后 Rules 与 Scenes 合并为本页：**场景（一级目录）是分组维度，
        // 记忆（.md）是内容**；勾选启用后该目录树内所有 .md 正文自动进入系统提示词。
        // 原 Scenes 页的「agent preset ↔ 分组绑定」降级为页底的「高级」折叠区（可选）。
        // ---------- 场景页：场景清单 + 档案（MCP 工具集/技能集/子智能体绑定，三段自由搭配）+ 当前模式 ----------
        function ScenesPage() {
          var EMPTY_MODE = { scene: null, snapshot: null }
          var state = React.useState({ loading: true, error: null, scenes: [], rules: [], activeMode: 'all', mode: EMPTY_MODE, archives: {} })
          var data = state[0], setData = state[1]
          var bs = React.useState(false)
          var busy = bs[0], setBusy = bs[1]
          var rs = React.useState(null)
          var result = rs[0], setResult = rs[1]
          // 场景徽章那颗「×」的请求在途标记（`onRelease` 走这里，徽章内部的 busy 管不到）。
          var sceneReleaseBusy = React.useRef(null)
          var ups = useUndoState()
          var undo = ups[0], setUndo = ups[1], dismissUndo = ups[2]
          var ms = React.useState(null)
          var modal = ms[0], setModal = ms[1]
          var sfs = React.useState({ name: '', error: null })
          var sceneForm = sfs[0], setSceneForm = sfs[1]
          // 切走这一页 → 场景编辑器关窗时那份暂存作废（见 42-shared-ui.js 的 useFormDraftScope）。
          useFormDraftScope('scene:')
          // 「新建记忆」子弹窗误关后的暂存槽（用户 2026-10-17：编辑器里那颗「创建」点开写完，
          // 手一滑点到背板就全没了，而记忆页 / 技能页都有 30 秒兜底）。
          // key 跟着**这次编辑的是哪个场景**走（`modal.draftKey` 就是 `scene:create` /
          // `scene:edit:<名字>`）：固定一个槽会让「在 A 里关掉、到 B 里点创建」取回 A 的草稿。
          // 新建 / 编辑**两个槽分开** —— takeFormDraft 是取回即销账，共用一个槽的话，
          // 先误关一条编辑中的、再去点「创建」，那份就会被当成"不是新建"而白白丢掉。
          // 前缀仍是 `scene:`，切走这一页照旧整组作废。
          function memNewDraftKey(editing) {
            return String((modal && modal.draftKey) || 'scene:create') + (editing ? ':memedit' : ':memnew')
          }
          var pos = React.useState([])
          var presetOptions = pos[0], setPresetOptions = pos[1]
          // 当前**生效中**的提示词预设 id（`agentsmd-list` 里 active 的那份）。预览卡要用它把
          // 「本场景没绑 = 保持现状」写成一句能对照的话 —— 用户 2026-10-12 报障「全局提示词明明
          // 绑定了还显示未绑定」：事实是全局那份一直在生效，只是**这个场景**没去改它；不把那份的
          // 名字报出来，"保持现状"和"未绑定"在用户眼里就是同一个意思。
          var aps = React.useState('')
          var appliedPreset = aps[0], setAppliedPreset = aps[1]
          // 工具表方案下拉的数据源（C1；按用户 2026-09-28 裁定从档案编辑器移进「编辑场景」表单）。
          var tts = React.useState(null)
          var ttInfo = tts[0], setTtInfo = tts[1]
          // 快捷提示词候选（同一族：勾选入口在「修改场景」表单里，档案编辑器不带这一栏）。
          var qps = React.useState([])
          var quickOptions = qps[0], setQuickOptions = qps[1]
          // 快捷提示词的勾选弹窗（2026-10-12 用户「能不能设置成弹窗」）：清单不再就地展开成
          // 一张横跨整行的卡片（它属于顶部第 4 格那颗下拉，却离得很远、又和四组不是同一套卡片），
          // 改成表单格里一颗按钮点开的独立弹窗。null = 关闭；{ draft } = 草稿（确定才写回表单）。
          var qks = React.useState(null)
          var quickPick = qks[0], setQuickPick = qks[1]
          var dts = React.useState(null)
          var drillTools = dts[0], setDrillTools = dts[1]
          // 记忆集组头的「创建」（用户 2026-10-14）：套用记忆页的「新建记忆」表单，但**不带场景
          // 选择器** —— 记忆归属由当前编辑的场景定死，于是这里建出来的条目立刻出现在本组清单里。
          // null = 关闭；{ name, body, form, files, error } = 草稿。
          var mns = React.useState(null)
          var memNew = mns[0], setMemNew = mns[1]
          // 「已存在同名记忆」确认弹窗（用户 2026-10-14 第二轮）：`{ name, finalName }` 或 null。
          // 撞名不再在提交那一刻静默退号，先问一句；确认后才按 `finalName` 攒成草稿。
          var mds = React.useState(null)
          var memDupAsk = mds[0], setMemDupAsk = mds[1]
          // 场景本身撞名的确认弹窗（同一天同一套设计）：`{ name, finalName }` 或 null。
          // 场景与记忆共用一颗弹窗组件，但状态分开 —— 两个入口能同时存在（编辑器里开着
          // 记忆新建窗时再点保存场景），合成一个状态会让其中一个把另一个顶掉。
          var sds = React.useState(null)
          var sceneDupAsk = sds[0], setSceneDupAsk = sds[1]
          var memAttachRef = React.useRef(null)
          // 附件上限与服务端 MAX_ATTACH_ENTRY_BYTES 对齐（记忆页同一口径）。
          var MEM_ATTACH_MAX_MB = 8
          var MEM_ATTACH_MAX_BYTES = MEM_ATTACH_MAX_MB << 20
          // 场景回收站：true = 打开本页那一个回收站（42-shared-ui.js 的 TrashModal）。
          // 清单加载 / 恢复 / 永久删除 / 批量都在组件内部完成，本页只在写操作后重读自己的数据。
          var sts = React.useState(false)
          var trash = sts[0], setTrash = sts[1]
          // 「进入场景」前的改动预览卡（null = 关闭；{name, loading, error, plan}）。
          // 只有**进入**这条路走它：退出是按快照回原位，不是新做一次改动，再问一遍纯添摩擦。
          var pvs = React.useState(null)
          var preview = pvs[0], setPreview = pvs[1]
          // 要不要弹那张卡（侧车 `scene-settings.json`）。默认开；卡上「不再显示」与右上那颗
          // 按钮改的都是它。读不到时按默认（弹）—— 少弹一次卡是"我没被告知就改了环境"，
          // 多弹一次只是多按一下。
          var eps = React.useState(true)
          var enterPreview = eps[0], setEnterPreview = eps[1]
          // 场景页搜索：与 MCP / 技能 / 提示词 / 子智能体 / 记忆页同一形态（防抖 + `matchByText`）。
          var qs = React.useState('')
          var query = qs[0], setQuery = qs[1]
          var dq = useDebouncedValue(query)
          /**
           * 「勾选的排前面」的定序快照（用户 2026-10-12：「选择的时候可以不置顶，
           * 但是创建后打开编辑需要置顶」）：编辑器四组共用一张表，**换一次打开就重建**
           * （关弹窗时 `modal` 归 null，key 变化 → 清表）。排序本身用全站同一个 rankedFirst。
           */
          var editorRankRef = React.useRef(null)
          var editorKey = modal && modal.type === 'scene-editor' ? 'editor:' + String(modal.name) : ''
          if (!editorRankRef.current || editorRankRef.current.key !== editorKey) editorRankRef.current = { key: editorKey, table: {} }
          function checkedFirst(group, list, idOf, isChecked) {
            return rankedFirst(editorRankRef.current, function (item) { return group + '|' + String(idOf(item)) }, list, isChecked)
          }
          // 场景卡片的「启用的排前面」同一口径：开关当场不重排，刷新或重进这页才重新置顶。
          var sceneRank = useRank()
          React.useEffect(function () { if (!result || result.ok !== true) return undefined; var timer = setTimeout(function () { setResult(null) }, 2600); return function () { clearTimeout(timer) } }, [result])
          /**
           * 本页要订阅当前层（0.21.2）：卡片边框、开关值、三格统计都跟着层走。
           * 不订阅时切层只重画顶部那颗下拉，卡片还是上一层那一份（"切换会话没有刷新"）。
           */
          var scopeState = useScopeLayer()
          // 悬空引用体检延后发起：先把 rules-list 等主数据画出来，再在后台补体检结果。
          var doctorTimer = React.useRef(null)
          React.useEffect(function () { return function () {
            if (doctorTimer.current) { clearTimeout(doctorTimer.current); doctorTimer.current = null }
          } }, [])
          /** 取数用的会话 id：全局层传空串（= 服务端按全局口径算）。 */
          function scopeSessionId() { return scopeIsSession() ? scopeState.sessionId : '' }
          function refresh(silent) {
            if (!silent) setData(function (prev) { return Object.assign({}, prev, { loading: true, error: null }) })
            apiCall('scene-mode-get', {}).then(function (m) {
              if (m && m.ok) setData(function (prev) { return Object.assign({}, prev, { mode: m.mode || EMPTY_MODE, archives: m.archives || {} }) })
            }).catch(function () { /* 模式信息拿不到按空模式渲染；主数据 rules-list 的错误有自己的通道 */ })
            // 悬空引用体检：跟着列表一起读一次（这一页就是档案与绑定的所在地）。
            // **只在首次加载与手动刷新时跑** —— 它要把四个域各枚举一遍（服务器 / 技能 /
            // 人设 / 预设），而页内那些"操作完顺手重读"的 silent 刷新一次点开关就来一趟，
            // 为一个横幅把列表拖慢不值。横幅因此可能滞后一次操作，可它本来就是提示，不是控件。
            // 再延后 220ms 发起，避免它和主列表请求抢首屏渲染。
            if (!silent) {
              if (doctorTimer.current) clearTimeout(doctorTimer.current)
              doctorTimer.current = setTimeout(function () {
                doctorTimer.current = null
                apiCall('state-doctor', {}).then(function (d) {
                  setData(function (prev) { return Object.assign({}, prev, { doctor: d && d.ok ? { findings: d.findings || [], skipped: d.skipped || [] } : null }) })
                }).catch(function () { setData(function (prev) { return Object.assign({}, prev, { doctor: null }) }) })
              }, 220)
            }
            // 记忆开关在这页是**全局**状态的一部分：档案弹窗的勾选、进入预览、档案摘要说的都是
            // "全局进入这个场景会发生什么"。会话层不能拿投影后的 `enabled` 顶替 —— 看到的是本
            // 会话的值、点下去写的是 `rules-toggle`（全局），两者会错位成"点了没反应"。
            // 先挂一个 catch：它要在投影那次请求成功之后才被消费，若投影先失败，这个
            // promise 会没有人接 —— 一次网络抖动就会在控制台留一条未处理拒绝。
            var globalRulesCall = scopeIsSession() ? apiCall('rules-list', {}).catch(function () { return null }) : null
            apiCall('rules-list', { sessionId: scopeSessionId() }).then(function (r) {
              // rules 也留下来：档案弹窗「记忆」段的默认勾选要用每条记忆的启用状态
              //（scene-inventory 的 memories 里没有 enabled，客户端自己算，省一次宿主改动）。
              if (r && r.ok) {
                setData(function (prev) { return Object.assign({}, prev, { loading: false, error: null, scenes: r.scenes || [], rules: r.rules || [], activeMode: r.activeMode === 'custom' ? 'custom' : 'all', activeScene: r.activeScene || null, scenePrompt: r.scenePrompt || null, stats: r.stats || prev.stats }) })
                if (globalRulesCall) globalRulesCall.then(function (g) {
                  if (g && g.ok) setData(function (prev) { return Object.assign({}, prev, { rules: g.rules || [] }) })
                }).catch(function () { /* 读不到就先用投影那份兜底，下一次刷新再来 */ })
              } else setData(function (prev) { return Object.assign({}, prev, { loading: false, error: translateError(t, r) }) })
            }).catch(function (e) { setData(function (prev) { return Object.assign({}, prev, { loading: false, error: errMsg(e) }) }) })
          }
          // 切层时**重取**（不是只重渲染）：本层的场景生效值、记忆开关都由服务端按
          // `sessionId` 投影，手里那份是上一层算出来的。
          React.useEffect(function () { refresh() }, [scopeState.sessionId])
          /** 读一次界面设置（读不到就保持默认 = 弹卡，本页其它功能不受影响）。 */
          function loadSceneSettings() {
            apiCall('scene-settings', {}).then(function (res) {
              if (res && res.ok && res.settings) setEnterPreview(res.settings.enterPreview !== false)
            }).catch(function () { /* 读不到 → 保持默认（弹卡） */ })
          }
          React.useEffect(function () { loadSceneSettings() }, [])
          // 预设候选与"当前生效的那份"在挂载时就取一次：预览卡要用后者（见 appliedPreset），
          // 而它此前只在打开编辑器时才拉 —— 于是不打开编辑器就永远读不到。
          React.useEffect(function () { loadPresetOptions() }, [])
          /**
           * 改「进入场景前弹不弹卡」。乐观更新（点一下就该翻转），失败回读一次并弹结果条 ——
           * 这颗按钮的状态必须与侧车一致，否则会出现"以为关了、下次还弹"。
           */
          function saveEnterPreview(next) {
            setEnterPreview(next)
            apiCall('scene-settings', { set: true, enterPreview: next }).then(function (res) {
              if (res && res.ok && res.settings) setEnterPreview(res.settings.enterPreview !== false)
              else { loadSceneSettings(); setResult({ ok: false, text: translateError(t, res) }) }
            }).catch(function (e) { loadSceneSettings(); setResult({ ok: false, text: errMsg(e) }) })
          }
          /**
           * 场景开关（P6）：**唯一入口**。
           *
           * 开 = 进入该场景：应用档案（MCP/技能双向切换）+ 启用场景（提示词绑定生效 + 记忆范围收窄）；
           * 关 = 回到全局默认：恢复档案快照 + 取消场景启用。
           *
           * ⚠️ 核心约束：`mode.scene` 与 `active` **必须恒等**。此前开关只写 `active`、
           * 「切入此模式」按钮只写 `mode.scene`，两者互不知情 —— 于是「拨开关不应用档案」与
           * 「顶部横幅永远不显示」同时发生。现在两条路径都走 enterMode / exitMode。
           */
          function toggleScene(scene) {
            if (busy || scene.shared || scene.global) return
            // 会话作用域（0.21.2）：会话层切场景 = **进入 / 退出场景模式** —— 不调
            // scene-mode-set、不调 rules-set-active、不写 AGENTS.md。与全局层同一副交互：
            // 点生效中的那个 = 退出模式（回到本对话创建时的样子），点别的 = 进入它。
            // 进入时服务端会把档案里勾中、而全局关着的服务器 / 来源按租约临时运行
            // （连接是进程级的，但只有本对话看得见），警告挂到作用域条上。
            if (scopeIsSession()) {
              var flagHere = scopeScene(data.activeScene)
              var next = flagHere.value === scene.name ? null : scene.name
              setBusy(true)
              scopeWriteScene(next, function () { return { ok: true } })
                .then(function (res) {
                  setBusy(false)
                  if (res && res.ok === false) { setResult({ ok: false, text: translateError(t, res) }); return }
                  // 场景绑了工具表方案时把这一档也报出来（0.21.2：方案只套到**本对话**）。
                  var tt = res && res.toolTable
                  var ttText = next !== null && tt && tt.applied
                    ? ' ' + t('scope.scene.toolTable', { preset: tt.preset, count: tt.hidden })
                    : ''
                  setResult({ ok: true, text: (next === null
                    ? scopeT('scope.scene.exitMode')
                    : scopeT('scope.scene.entered', { name: sceneLabel(t, data.scenes, scene.name) || scene.name })) + ttText })
                  refresh(true)
                })
                .catch(function (e) { setBusy(false); setResult({ ok: false, text: errMsg(e) }) })
              return
            }
            if (scene.active === true) exitMode()
            else if (enterPreview) askEnter(scene.name)
            else enterMode(scene.name)
          }
          /** 场景锁定（v0.8）：锁上后五个管理域整体只读（场景页 + 各功能页）；启停不受影响。 */
          function toggleSceneLock(scene) {
            if (busy || scene.shared || scene.global) return
            setBusy(true)
            apiCall('rules-scene-lock', { scene: scene.name, locked: scene.locked !== true }).then(function (res) {
              setBusy(false)
              if (res && res.ok) refresh(true)
              else setResult({ ok: false, text: translateError(t, res) })
            }).catch(function (e) { setBusy(false); setResult({ ok: false, text: errMsg(e) }) })
          }
          /**
           * 提示词预设候选（打开表单时拉一次；失败就只留「不绑定」）。
           * 顺带回传**当前生效的预设 id**：场景表单默认就选它（用户裁定「默认就是当前启动的」），
           * 用户仍可改成别的或选「不绑定」。
           */
          function loadPresetOptions(onLoaded) {
            apiCall('agentsmd-list', {}).then(function (res) {
              var list = (res && res.presets) || []
              // 这里只放预设本身；表单里那颗下拉会在最前面补一条「无（不绑定提示词）」。
              // 默认选中当前生效的那份（用户裁定「默认就是当前启动的」）。
              var opts = []
              list.forEach(function (p) { opts.push({ value: p.id, label: p.active ? (p.id + ' · ' + t('scenes.prompt.activeTag')) : p.id }) })
              setPresetOptions(opts)
              var activeId = ''
              for (var i = 0; i < list.length; i += 1) { if (list[i].active) { activeId = list[i].id; break } }
              setAppliedPreset(activeId)
              if (typeof onLoaded === 'function') onLoaded(activeId)
            }).catch(function () { /* 候选项加载失败只影响下拉默认值，不值得打断表单 */ })
          }
          /** 表单里没显式选过时，把「提示词」默认填成当前生效的那份（不覆盖已有选择）。 */
          function defaultPromptToActive(activeId) {
            if (!activeId) return
            setSceneForm(function (f) { return (f && String(f.prompt || '') !== '') ? f : Object.assign({}, f, { prompt: activeId }) })
          }
