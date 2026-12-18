    /**
     * 「生效层级」分段控件的三档（只存键名，取词在渲染时做，跟着宿主语言走）。
     *
     * 顺序 = 从最粗到最细：关（全局一份）→ 按工作区 → 按对话。`global` 不是"第四种键"，
     * 而是**没有会话层** —— 也就是加会话管理之前的样子。
     */
    const SCOPE_MODE_OPTIONS = [
      { value: 'global', labelKey: 'compat.scopeMode.global', tipKey: 'compat.scopeMode.global.tip' },
      { value: 'workspace', labelKey: 'compat.scopeMode.workspace', tipKey: 'compat.scopeMode.workspace.tip' },
      { value: 'session', labelKey: 'compat.scopeMode.session', tipKey: 'compat.scopeMode.session.tip' },
    ]
    function CompatPage(props) {
      const t = props.t
      const presetDisplayName = function (row) {
        return PRESET_MODE_NAME_KEYS[row.presetId] ? t(PRESET_MODE_NAME_KEYS[row.presetId]) : (row.name || row.presetId)
      }
      // 会话作用域（0.21.2）：工具表是**每个对话自己的整份名单**，这一页跟着顶部下拉走。
      // 全局那一层只编辑"新对话的默认模板"。
      const scopeSnap = React.useSyncExternalStore(subscribeScope, scopeSnapshot, scopeSnapshot)
      const scopeSessionId = scopeSnap.sessionId !== SCOPE_GLOBAL ? String(scopeSnap.sessionId || '') : ''
      const scopeSessionLocked = scopeSessionId !== '' && scopeSnap.locked === true
      // 隔离粒度（0.21.2）：会话 / 工作区。切换由服务端落盘并播种另一侧记录，这里只管往返与置灰。
      const scopeMode = scopeSnap.mode === 'workspace' ? 'workspace' : scopeSnap.mode === 'global' ? 'global' : 'session'
      const scopeIsWorkspaceMode = scopeMode === 'workspace'
      const scopeIsGlobalMode = scopeMode === 'global'
      const [scopeModeBusy, setScopeModeBusy] = React.useState(false)
      const [scopeModeError, setScopeModeError] = React.useState(null)
      // 坍缩摘要（0.21.2 审查 P1-2）：切到工作区粒度时，N 个对话的个性化设置收敛成 1 份，
      // 规则是「当前会话优先，否则项数最多」。不告知的话，用户会觉得「切一下我的设置全没了」。
      const [scopeModeNotice, setScopeModeNotice] = React.useState(null)
      const changeScopeMode = function (next) {
        const mode = next === 'workspace' ? 'workspace' : next === 'global' ? 'global' : 'session'
        if (scopeModeBusy || mode === scopeMode) return
        setScopeModeBusy(true)
        setScopeModeError(null)
        setScopeModeNotice(null)
        scopeSetMode(mode)
          .then(function (res) {
            setScopeModeBusy(false)
            if (!res || res.ok === false) { setScopeModeError((res && res.error) || t('compat.scopeMode.failed')); return }
            const sum = res.summary
            if (sum && sum.dropped > 0) {
              setScopeModeNotice(t('compat.scopeMode.collapsed', {
                workspaces: String(sum.workspaces),
                conversations: String(sum.conversations),
                dropped: String(sum.dropped),
              }))
              return
            }
            // 关掉隔离不是删除：那些会话 / 工作区设置原样留着，调回来就恢复。
            const kept = res.kept
            if (kept && kept.scopes > 0) {
              setScopeModeNotice(t('compat.scopeMode.kept', { scopes: String(kept.scopes) }))
            }
          })
          .catch(function (e) { setScopeModeBusy(false); setScopeModeError(errMsg(e)) })
      }
      const [data, setData] = React.useState(null)
      const [presetReach, setPresetReach] = React.useState(null)
      // 注入设置（本插件各注入域的开关，清单见 context-inject 的 INJECT_DOMAIN_KEYS）。它和可达性矩阵是一体两面：
      // 矩阵说"到不到得了"，这里决定"要不要"。读不到时这一节不显示。
      const [inject, setInject] = React.useState(null)
      // 目录上限输入框的本地编辑态（`catalogCaps` 的键 → 未提交的字符串）。输入框不直接受
      // inject 控制：每键一次 apiCall 太吵，blur / 回车才提交。框里恒空（当前值在 placeholder
      // 灰显），所以编辑态只记"用户正在敲的那几个字符"。
      const [capEdits, setCapEdits] = React.useState({})
      // 目录上限的**出厂值**（服务端给的，src/catalog-caps.ts 是唯一真相）：拿不到时显示 `—`。
      const [catalogDefaults, setCatalogDefaults] = React.useState(null)
      // 斜杠命令入口（`/` 菜单里那个「工具」段）的开关。与 inject 同一类：读不到就不渲染这一节。
      const [slash, setSlash] = React.useState(null)
      // 注入 / 斜杠开关保存失败的原因。这两个开关是乐观更新（点一下立刻变），
      // 所以服务端拒绝时必须回滚并说明，否则界面会停在"看起来已保存"的假状态。
      const [saveError, setSaveError] = React.useState(null)
      // 模型工具表（哪些工具整份不发给模型；见 src/tools/table.ts）。与「注入」是两种省法：
      // 注入关掉省的是正文，这里关掉省的是工具 schema（工具表按每个请求付钱）。
      const [toolTable, setToolTable] = React.useState(null)
      // 保存往返期间把整块置灰（见 saveToolTable 的注释：不做乐观更新）。
      const [toolTableBusy, setToolTableBusy] = React.useState(false)
      // 会话锁 / 写失败的原因（不静默失败：用户得知道为什么勾了没保存）。
      const [toolTableError, setToolTableError] = React.useState(null)
      // 工具表回包的作用域校验：切对话后，上一个作用域的慢响应不能写进这一屏。
      // 读请求用自增序号作废；保存请求只看发起时的作用域是否仍是当前作用域。
      const toolTableSeq = React.useRef(0)
      const toolTableScopeRef = React.useRef(scopeSessionId)
      toolTableScopeRef.current = scopeSessionId
      // 侧车损坏时的「修复」二次确认（与作用域条那颗同一条口径：第一次只切到确认）。
      const [toolTableRepairArmed, setToolTableRepairArmed] = React.useState(false)
      // 「方案」弹窗：null = 未打开。`mode:'save'` 给当前这套勾选起名存下来；
      // `mode:'apply'` 列出已存的方案 + 那条不可删的出厂默认，点一行就应用。
      const [toolPreset, setToolPreset] = React.useState(null)
      const toolPresetDialogRef = React.useRef(null)
      const toolPresetInputRef = React.useRef(null)
      // 与备份弹窗同一条依赖口径：用"开 / 关"这个布尔，不是整个 state —— 后者每改一次
      // （输入名字、busy）都会变，会把用户刚聚焦的输入框抢回弹窗根节点。
      React.useEffect(function () {
        if (!toolPreset || !toolPresetDialogRef.current) return
        toolPresetDialogRef.current.focus()
        // 存方案那条路用户是来打字的，光标直接放进输入框，省一次点击。
        if (toolPreset.mode === 'save' && toolPresetInputRef.current) toolPresetInputRef.current.focus()
      }, [!!toolPreset])
      // 注入实况（只读）：最近活跃会话里模型**真正看到**的各域文本 + 那一段对话的投递统计。
      // 与「注入」设置是一体两面：设置说"要送什么"，这里说"实际送到了什么"。
      const [live, setLive] = React.useState(null)
      const [liveOpen, setLiveOpen] = React.useState('')
      const [liveCopied, setLiveCopied] = React.useState(false)
      // 功能总览（B6）：按功能点看"现在到底能不能用"。数据来自 feature-overview（只读聚合）。
      const [features, setFeatures] = React.useState(null)
      // 诊断包（0.21.2）：一段可复制的纯文本，不含密钥 / 正文 / 日志内容。
      const [diagCopied, setDiagCopied] = React.useState(false)
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState(null)
      // 访问令牌（用户裁定 2026-09-18：入口放兼容页）。它不属于"宿主体检"，但**必须有一个
      // 与页面无关的固定入口**：写操作被拒时那条错误会出现在任意页面（场景 / 技能 / 记忆…），
      // 而输入框此前只长在 MCP 页的详情弹窗里 —— 在场景页看到「缺少或错误的访问令牌」的用户
      // 找不到任何地方能填（实测死路）。宿主侧只回报"配没配 / 本次带的这个对不对"，
      // **不回报令牌本身**。
      const [tokenState, setTokenState] = React.useState(null)
      const [tokenDraft, setTokenDraft] = React.useState('')
      const [tokenMsg, setTokenMsg] = React.useState(null)
      // 令牌配置弹窗：null = 未打开；`{ mode: 'set'|'off'|'clear'|'on', current, next, repeat, value, forceProof }` = 已打开。
      // `forceProof`：宿主回了 badToken、但客户端先前以为不用凭证（状态陈旧）时就地补出凭证框，
      // 避免"点了确认却无从输入"的死路。
      // 四种配置操作（设置/修改、关闭保护、删除令牌、开启保护）共用**一个**弹窗 —— 表单
      // 一律不落在页面上（用户 2026-09-19 三次反馈：页面要"不跳来跳去"，功能要分类清楚），
      // 弹窗打开时页面纹丝不动，确认后弹窗收起、状态行自己更新。要求输两遍（用户裁定
      // 2026-09-19）与"再输一次当前令牌"的口径都在弹窗内执行。「锁定本机」只收紧、
      // 不碰配置，因此不走弹窗，点了就地生效。
      const [tokenModal, setTokenModal] = React.useState(null)
      // patch 备份：份数 / 占用（只读，给按钮一个准数）+ 清理弹窗。
      // 每份备份都是整份 patch 的副本，里面的凭据是**明文** —— 所以给一个显式出口让人能删。
      const [backups, setBackups] = React.useState(null)
      // null = 未打开；`{ files, keep, loading, error, confirming, removed, kept, failedCount, failedNames, busy }` = 已打开。
      // `confirming` = 删除的两步确认已经按下第一步（按钮就地变成「确认永久删除」）。
      const [backupClean, setBackupClean] = React.useState(null)
      // 「最近改动」流水（0.15.0 B2）：null = 还没读过；`{entries, loading, error, domain}`。
      // 读的是服务端 hub 里的 `audit.jsonl`（写类 op 成功后的追加式流水），这一栏只读不写。
      const [audit, setAudit] = React.useState(null)
      // 「清除记录」的两步确认（与「清理旧备份」同一口径：不可逆的动作不是一按就删）。
      const [auditConfirm, setAuditConfirm] = React.useState(false)
      const [auditClearing, setAuditClearing] = React.useState(false)
      const loadAudit = function (domain) {
        const want = domain || ''
        setAudit({ entries: [], loading: true, error: null, domain: want })
        apiCall('audit-list', { limit: 100, domain: want })
          .then(function (r) {
            setAudit({
              entries: (r && r.entries) || [],
              loading: false,
              error: (r && r.ok === false) ? ((r && r.error) || t('compat.audit.failed')) : null,
              domain: want,
            })
          })
          .catch(function (e) { setAudit({ entries: [], loading: false, error: errMsg(e), domain: want }) })
      }
      // 进页面读一次：它是「刚才那次改动算没算进去」的核对栏，不该要求用户再点一下。
      React.useEffect(function () { loadAudit('') }, [])
      // 整机迁移（0.15.0 C2）：导出 = 一个目录带走全部；导入 = 先预览、勾选域、再执行。
      // 两个目录初值都取共享的 defaultIoDir()（20 片）—— 导出默认落在那儿，导入也从那儿找
      // 快照。值是**宿主**报的「桌面 → 主目录」，跟着机器与用户走，不写死任何绝对路径
      //（用户 2026-10-12 追问过其他用户 / macOS / Linux 的情况，见 20 片的说明）。
      const [snap, setSnap] = React.useState({ outDir: defaultIoDir(), includeSecrets: false, busy: false, result: null })
      const [snapIn, setSnapIn] = React.useState({ dir: defaultIoDir(), preview: null, loading: false, picked: {}, conflict: 'skip', busy: false, result: null, error: null })
      /**
       * 「浏览」用的目录状态（0.15.0）：`target` 记住这次是给导出选目录还是给导入选快照位置。
       * 走宿主 `dir-list` 逐级列目录 —— 标准浏览器拿不到所选文件夹的绝对路径
       * （`File.path` 只有 Electron 有），所以不能靠 `<input type=file webkitdirectory>` 糊过去。
       */
      const [browse, setBrowse] = React.useState(null)
      const browseLoad = function (dir, target) {
        const want = String(dir || '')
        const keep = target || (browse && browse.target) || 'export'
        setBrowse({ target: keep, path: want, current: '', parent: null, entries: [], loading: true, error: null })
        apiCall('dir-list', { dir: want })
          .then(function (r) {
            if (!r || !r.ok) { setBrowse({ target: keep, path: want, current: '', parent: null, entries: [], loading: false, error: (r && r.error) || t('dir.error.unreadable') }); return }
            setBrowse({ target: keep, path: r.current || want, current: r.current || want, parent: r.parent || null, entries: r.entries || [], loading: false, error: null })
          })
          .catch(function (e) { setBrowse({ target: keep, path: want, current: '', parent: null, entries: [], loading: false, error: errMsg(e) }) })
      }
      /** 把选中的目录落到「导出」或「导入」那一格 —— 系统框与应用内列表两条路共用。 */
      const browseApply = function (target, path) {
        if (target === 'export') setSnap(Object.assign({}, snap, { outDir: path }))
        else setSnapIn(Object.assign({}, snapIn, { dir: path, preview: null, result: null }))
      }
      const browseOpen = function (target, initial) {
        requestHostDirectory(function (path) { browseApply(target, path) }, function () { browseLoad(initial || '', target) })
      }
      const browsePick = function () {
        if (!browse || !browse.current) return
        browseApply(browse.target, browse.current)
        setBrowse(null)
      }
      /** 清空流水。清完会重载 —— 新流水里会留下一条「清空了改动记录」，这是有意的（见 audit-log.ts）。 */
      const doAuditClear = function () {
        setAuditClearing(true)
        apiCall('audit-clear', {})
          .then(function (r) {
            setAuditClearing(false)
            setAuditConfirm(false)
            if (!r || !r.ok) { setAudit(Object.assign({}, audit, { error: (r && r.error) || t('compat.audit.clearFailed') })); return }
            loadAudit((audit && audit.domain) || '')
          })
          .catch(function (e) { setAuditClearing(false); setAudit(Object.assign({}, audit, { error: errMsg(e) })) })
      }
      const doSnapshotExport = function () {        setSnap(Object.assign({}, snap, { busy: true, result: null }))
        apiCall('snapshot-export', { outDir: snap.outDir, includeSecrets: snap.includeSecrets === true })
          .then(function (r) {
            setSnap(Object.assign({}, snap, { busy: false, result: (r && r.ok)
              ? { ok: true, text: t('snapshot.export.done', { dir: r.dir }), counts: domainCountsText((r.manifest && r.manifest.domains) || {}), notes: ((r.manifest && r.manifest.notes) || []).join('；') }
              : { ok: false, text: (r && r.error) || t('snapshot.export.failed') } }))
          })
          .catch(function (e) { setSnap(Object.assign({}, snap, { busy: false, result: { ok: false, text: errMsg(e) } })) })
      }
      const doSnapshotPreview = function () {
        setSnapIn(Object.assign({}, snapIn, { loading: true, error: null, preview: null, result: null }))
        // 顺带问一次场景锁：导入会逐个调各域的 import op，那些 op 在锁定期间被门禁挡着 ——
        // 让用户在执行之前就知道要被拒，而不是点完才看到一屏失败原因。
        Promise.all([apiCall('snapshot-preview', { dir: snapIn.dir }), apiCall('rules-list', {}).catch(function () { return null })])
          .then(function (rs) {
            const r = rs[0], rulesRes = rs[1]
            const scenes = (rulesRes && (rulesRes.scenes || (rulesRes.data && rulesRes.data.scenes))) || []
            const locked = scenes.filter(function (s) { return s && s.locked === true }).map(function (s) { return String(s.name || s.scene || '') }).filter(Boolean)
            if (!r || !r.ok) { setSnapIn(Object.assign({}, snapIn, { loading: false, error: (r && r.error) || t('snapshot.preview.failed'), lockedScenes: locked })); return }
            const picked = {}
            ;(r.domains || []).forEach(function (d) { picked[d.domain] = true })
            setSnapIn(Object.assign({}, snapIn, { loading: false, preview: r, picked: picked, lockedScenes: locked }))
          })
          .catch(function (e) { setSnapIn(Object.assign({}, snapIn, { loading: false, error: errMsg(e) })) })
      }
      const doSnapshotImport = function () {
        const picked = snapIn.picked || {}
        const domains = Object.keys(picked).filter(function (k) { return picked[k] === true })
        if (!domains.length) { setSnapIn(Object.assign({}, snapIn, { result: { ok: false, text: t('snapshot.import.none') } })); return }
        setSnapIn(Object.assign({}, snapIn, { busy: true, result: null }))
        apiCall('snapshot-import', { dir: snapIn.dir, domains: domains, conflict: snapIn.conflict === 'overwrite' ? 'overwrite' : 'skip' })
          .then(function (r) {
            setSnapIn(Object.assign({}, snapIn, { busy: false, result: (r && r.ok)
              ? { ok: true, text: t('snapshot.import.done'), report: r.report || [] }
              : { ok: false, text: (r && r.error) || t('snapshot.import.failed') } }))
          })
          .catch(function (e) { setSnapIn(Object.assign({}, snapIn, { busy: false, result: { ok: false, text: errMsg(e) } })) })
      }
      /** 域名的本地化 + 条数（导出结果与导入预览共用一句人话）。 */
      const domainCountsText = function (domains) {
        return Object.keys(domains).map(function (d) { return t('snapshot.domain.' + d) + ' ' + domains[d] }).join(' · ')
      }
      const tokenInputRef = React.useRef(null)
      // 「设置 / 修改令牌」弹窗里的「当前令牌」那一格：弹窗打开时光标直接落这里（首次设置
      // 没有这一格，落回弹窗根节点）。
      const tokenCurrentRef = React.useRef(null)
      // 令牌弹窗的根节点：打开时把焦点交给它，Esc / Tab 的键盘行为才有个落点（同备份弹窗）。
      // 弹窗是 CompatPage 内联渲染的，拿不到自己的 hooks，所以 ref 与下面的 effect 都在这儿声明。
      const tokenDialogRef = React.useRef(null)
      // 弹窗打开时聚焦一次。依赖用"开 / 关"这个布尔而不是整个 tokenModal —— 后者每敲一个字
      // 都会变，会把焦点从输入框抢回弹窗根节点（同下面备份弹窗的写法）。
      React.useEffect(function () {
        if (!tokenModal || !tokenDialogRef.current) return
        if (tokenModal.mode === 'set' && tokenCurrentRef.current) tokenCurrentRef.current.focus()
        else tokenDialogRef.current.focus()
      }, [tokenModal === null])
      // 备份弹窗的根节点：打开时把焦点交给它，Esc / Tab 的键盘行为才有个落点（同 `Modal`）。
      // 弹窗是 CompatPage 内联渲染的，拿不到自己的 hooks，所以 ref 与下面的 effect 都在这儿声明。
      const backupDialogRef = React.useRef(null)
      /** 被别处要求"填写令牌"时，把光标放进输入框并滚到可见处。令牌弹窗开着的话先收掉：
       *  别处要的是"解锁本次启动"，弹窗（配置操作）不是答案。 */
      const focusTokenInput = function () {
        setTokenModal(null)
        setTimeout(function () {
          const node = tokenInputRef.current
          if (!node) return
          try {
            node.focus()
            if (typeof node.scrollIntoView === 'function') node.scrollIntoView({ block: 'center' })
          } catch (e) { /* 聚焦失败无所谓，用户自己点一下 */ }
        }, 0)
      }
      React.useEffect(function () {
        // 两种到达方式都要管：兼容页已经挂着（订阅者立即聚焦），或刚从别的页签切过来
        // （那时订阅还没建立，靠挂载时消费标记）。
        const off = onTokenFocus(focusTokenInput)
        if (consumeTokenFocus()) focusTokenInput()
        return off
      }, [])
      // 备份弹窗每次「打开」时聚焦一次。依赖用"开 / 关"这个布尔而不是整个 state 对象：
      // 后者每改一次（切层级、busy…）都会变，会把用户刚点的按钮的焦点抢回弹窗根节点。
      React.useEffect(function () {
        if (backupClean && backupDialogRef.current) backupDialogRef.current.focus()
      }, [!!backupClean])
      const apply = function (r, alive) {
        if (alive === false) return
        if (r && r.ok) { setData(r); setError(null) } else { setError((r && r.error) || 'unknown') }
        setBusy(false)
      }
      // 预设可达性是独立的一面镜子：它取不到只意味着这一节不显示，
      // 绝不让它的失败顶掉 compat-status 的结论。
      const applyReach = function (r, alive) {
        if (alive === false) return
        if (r && r.ok) setPresetReach(r)
      }
      const loadReach = function (alive) {
        apiCall('preset-reach', {})
          .then(function (r) { applyReach(r, alive) })
          .catch(function () { /* 未挂载预设服务 → 不渲染这一节 */ })
      }
      // 令牌状态（只读）：宿主配没配、本机浏览器这份对不对。读不到就显示「…」，
      // 不让它把整页顶成错误态。
      const applyTokenState = function (r, alive) {
        if (alive === false || !r || !r.ok) return
        // 收掉那句"去填令牌" + 校准输入框锁态：**判据不在这里**，与横幅的填写弹窗共用
        // `applyTokenStatusSideEffects`（20 片）。抄一份的后果是同一个响应在两边判出不同结论，
        // 而这两个结论直接决定"用户能不能发消息"。
        applyTokenStatusSideEffects(r)
        setTokenState({
          hostConfigured: r.hostConfigured === true,
          disabled: r.disabled === true,
          active: r.active === true,
          accepted: r.accepted === true,
          configHasToken: r.configHasToken === true,
          configDisabled: r.configDisabled === true,
          configFound: r.configFound === true,
          envToken: r.envToken === true,
          pendingRestart: r.pendingRestart === true,
        })
      }
      const loadToken = function (alive) {
        apiCall('token-status', {})
          .then(function (r) { applyTokenState(r, alive) })
          .catch(function () { /* 读不到 → 状态显示「…」 */ })
      }
      // patch 备份的份数与占用：只为了在「清理旧备份」按钮上给个准数。
      // 读不到就留空（按钮照旧可用，点开时会再拉一次完整清单）—— 这一节不参与体检结论。
      const loadBackups = function (alive) {
        apiCall('backups-list', {})
          .then(function (r) { if (alive !== false && r && r.ok) setBackups({ total: r.total || 0, totalSize: r.totalSize || 0 }) })
          .catch(function () { /* 读不到 → 按钮不带数字 */ })
      }
      /** 本次进程用：填一次，跟 bootId 绑定（见文件顶部注释）。成功**不弹任何结果框** ——
       *  胶囊从「待解锁」翻成绿「已解锁」就是回执（面板原位换胶囊，行不消失）；失败时
       *  表单留在原地，错误显示在面板内部（field:'run'）。 */
      const saveToken = function () {
        const value = String(tokenDraft || '').trim()
        if (!value) { setTokenMsg({ kind: 'err', text: t('compat.token.empty'), field: 'run' }); return }
        setAccessToken(value)
        setTokenDraft('')
        apiCall('token-status', {}).then(function (r) {
          applyTokenState(r, true)
          if (!r || !r.ok) { setTokenMsg({ kind: 'err', text: t('compat.token.failed'), field: 'run' }); return }
          if (r.hostConfigured !== true) { setTokenMsg({ kind: 'err', text: t('compat.token.noHost'), field: 'run' }); return }
          // 成功（accepted）→ 一句话都不说：胶囊翻转 + 顶部横幅自动消失已经是回执。
          // 「没在生效」也不算失败 —— 值可能是对的（关着 / 待重启），状态行自己会说。
          if (r.accepted !== true && r.active === true) setTokenMsg({ kind: 'err', text: t('compat.token.mismatch'), field: 'run' })
          else setTokenMsg(null)
        }).catch(function () { setTokenMsg({ kind: 'err', text: t('compat.token.failed'), field: 'run' }) })
      }
      const clearToken = function () {
        setAccessToken('')
        setTokenDraft('')
        setTokenMsg(null)
        // 同步把宿主侧「本次启动已验过」的闩重新挂上（token-unaccept）：否则解锁一次之后
        // 清除 + 强刷新，浏览器里没有令牌，pre-step 门禁却因闩还挂着而放行对话
        // （2026-09-19 实测漏洞）。失败不拦清除本身 —— 本机记录已删，宿主闩重启后
        // 也会自然清零，只是那之前对话门暂时没收回来。
        apiCall('token-unaccept', {}).catch(function () { /* 宿主是没这个 op 的旧版：本机照删 */ })
        loadToken(true)
      }
      /**
       * 改宿主侧配置。四种模式：
       *   `set` —— 写入 / 换掉令牌（新值由表单传进来，必须输两遍；宿主已有令牌时还要在
       *            表单里**当场再输一次当前令牌**当凭证，走 `current` 那一栏）；
       *   `off` —— 关掉保护（**令牌留在配置里**，随时能开回来；凭证只能是**这次输入的**当前令牌，
       *            见下面 `value` 的来源 —— 请求头里"已经解锁"这件事对关闭不算数）；
       *   `on`  —— 重新打开保护（凭证 = 解锁过，或输入框里填着当前令牌）。
       * 改完**必须重启 DSH 才生效** —— 当前进程的令牌是启动时读进来的常量，所以这里如实
       * 说"重启后生效"，而不是让用户以为点了没反应。
       *
       * `value` / `current` 一律由调用方给全（每种模式各有来源），这里不再自己挑 `tokenDraft`
       * —— 关闭与修改的凭证都必须是用户当场输的那串，混进解锁框的值就等于把刚立的要求绕过去了。
       * `fieldKey` 标记错误归属哪个表单（解锁面板 / 设置表单 / 各确认框）：**错误只出现在
       * 触发表单内部**，成功则表单收起、状态行自己更新（胶囊 / 待重启横幅），卡片里永远
       * 不出现游离的结果框。
       */
      const configureHostToken = function (mode, value, current, fieldKey) {
        const proof = String(value || '').trim()
        if (mode === 'set' && !proof) { setTokenMsg({ kind: 'err', text: t('compat.token.empty'), field: 'next' }); return }
        // 只有当前进程**真的拿着**令牌时才要求再输一次。配置里写了、但还没重启加载进来时
        // 没有可验证的值，宿主那边同样不要求 —— 这里不能凭空多要一格。
        if ((mode === 'off' || mode === 'clear') && tokenHostConfigured && !proof) {
          setTokenMsg({ kind: 'err', text: t('compat.token.proofNeed'), field: fieldKey }); return
        }
        setTokenMsg(null)
        // `current` 只有 set 用：那个值是**新**令牌，证明不了你知道旧值，所以凭证单独一栏
        // （宿主侧同样只认它 —— 请求头里更新过的那份对 set 不作数，见 src/index.ts tokenConfigure）。
        apiCall('token-configure', { mode: mode, token: proof, current: String(current || '').trim() }).then(function (r) {
          if (!r || !r.ok) {
            // 令牌不对时，宿主回的还是那个通用错误码（宿主那句提示指向「本次启动」的解锁流程）
            // —— 那条指引在"就地为关闭 / 修改做确认"的场景里是错的，所以这里按本次操作重说
            // 一遍，而不是把人指到别的地方去。四种模式（含开启保护时填错）共用同一句。
            const wrong = !!(r && r.code === 'error.secret.badToken')
            const text = wrong ? t('compat.token.wrong') : ((r && r.error) || t('compat.token.failed'))
            // 宿主说令牌不对、而客户端先前以为"不用凭证"（状态陈旧 / 环境变量刚变化）：
            // 把凭证框补出来，否则用户看着一句"请填入当前令牌"却没有地方可填。
            if (wrong && (mode === 'off' || mode === 'clear') && !tokenHostConfigured) {
              setTokenModal(function (prev) {
                return prev ? Object.assign({}, prev, { forceProof: true, value: '' }) : prev
              })
            }
            // 令牌不对时把**那一格**标红（`field`）：整句提示在框内，但"错在哪个框"得看得出
            // —— set 的凭证是「当前令牌」那一栏，其余错误归属触发它的那个表单。
            setTokenMsg({ kind: 'err', text: text, field: wrong && mode === 'set' ? 'current' : fieldKey })
            return
          }
          // 成功：把弹窗收起来就是回执。"要重启"这件事由「待重启」横幅说（状态一刷新它
          // 自然出现），不再另弹一句"已写入配置"—— 两句话叠在一起只会互相稀释。
          setTokenMsg(null)
          if (mode === 'set') {
            // **不**把本机令牌顺手换成新值：换完之后"当前进程"认的还是旧令牌（配置改动要重启），
            // 换了只会让面板立刻显示「不匹配」—— 看起来像改坏了。保留现值 + 那句"重启后生效"
            // 的横幅，语义才是对的（重启后按第 3 条要求本来也要重填一次）。
            setTokenDraft('')
          }
          setTokenModal(null)
          // 删除配置令牌 = 一步回到"还没有令牌"：本机记住的那串也跟着作废，并把宿主侧
          // 「本次启动已验过」的闩重新挂上（clearToken 同时做这三件事）。只删配置、把本机
          // 令牌留着的话，用户下次还会以为是自己没填对。
          if (mode === 'clear') clearToken()
          else loadToken(true)
        }).catch(function (e) { setTokenMsg({ kind: 'err', text: errMsg(e), field: fieldKey }) })
      }
      /** 打开令牌管理弹窗（四种模式共用一个弹窗，见 tokenModal 的注释）。 */
      const openTokenModal = function (mode) {
        setTokenModal({ mode: mode, current: '', next: '', repeat: '', value: '', forceProof: false })
        setTokenMsg(null)
      }
      const closeTokenModal = function () { setTokenModal(null); setTokenMsg(null) }
      /**
       * 提交弹窗：按钮与回车走**同一条判断**，免得两种入口对"填齐了没有"的要求不一致
       * （按钮那边是 disabled，回车这边只能自己判）。
       */
      const submitTokenModal = function () {
        if (!tokenModal) return
        if (tokenModal.mode === 'set') {
          if (!tokenModal.next.trim() || tokenSetInvalid) return
          if (tokenHostConfigured && !tokenModal.current.trim()) return
          configureHostToken('set', tokenModal.next.trim(), tokenModal.current.trim(), 'next')
          return
        }
        // off / clear 只认当场输入的当前令牌；on 是反风险方向，宿主还接受请求头里
        // 已验过的凭证（accepted 时可以不填直接开，见 src/index.ts tokenConfigure）。
        const needProof = tokenHostConfigured && (tokenModal.mode === 'off' || tokenModal.mode === 'clear')
        const allowEmpty = tokenModal.mode === 'on' && !!(tokenState && tokenState.accepted)
        const value = tokenModal.value.trim()
        if (needProof && !value) return
        if (tokenModal.mode === 'on' && !value && !allowEmpty) return
        configureHostToken(tokenModal.mode, value, '', tokenModal.mode)
      }
      /** 弹窗里的输入框按回车 = 确认（所有框挂同一个，顺序无所谓）。 */
      const enterToSubmit = function (ev) { if (ev.key === 'Enter') submitTokenModal() }
      const loadInject = function (alive) {
        apiCall('inject-settings', {})
          .then(function (r) {
            if (alive === false || !r || !r.ok || !r.settings) return
            setInject(r.settings)
            if (r.catalogDefaults) setCatalogDefaults(r.catalogDefaults)
          })
          .catch(function () { /* 读不到 → 不渲染这一节 */ })
      }
      const loadSlash = function (alive) {
        apiCall('slash-settings', {})
          .then(function (r) { if (alive !== false && r && r.ok && r.settings) setSlash(r.settings) })
          .catch(function () { /* 读不到 → 不渲染这一节 */ })
      }
      // 工具表实况（注册时量到的体积 + 关掉了哪些）。服务端返回的 `report` 自带分组与
      // ≈token 合计 —— 界面不自己算，也不缓存第二份数字。
      const applyToolTable = function (r, alive) {
        if (alive === false) return
        if (r && r.ok && r.report) setToolTable(toolTableFrom(r))
      }
      /** 服务端回包 → 界面那一份状态（三条路径共用：读、改勾选、存/删方案）。 */
      const toolTableFrom = function (r, hiddenFallback) {
        return {
          hidden: r.hidden || hiddenFallback || [], presets: r.presets || [],
          defaultHidden: r.defaultHidden || [], report: r.report,
          // 会话层：当前名单的来源（本对话 / 创建时 / 全局兜底）与全局默认名单（「恢复默认」用）。
          source: r.source || '',
          globalHidden: r.globalHidden || r.hidden || [],
          sessionId: r.sessionId || '',
          // 侧车状态（0.21.2）：unknown 时这一块整体禁写，并挂一条常驻说明。
          state: r.state === 'unknown' ? 'unknown' : 'ok',
          issue: r.issue || null,
        }
      }
      const loadToolTable = function (alive) {
        // 全局层不带 sessionId（老行为）；会话层读这一对话生效的整份名单。
        const sid = scopeSessionId
        const seq = ++toolTableSeq.current
        apiCall('tool-table', sid ? { sessionId: sid } : {})
          .then(function (r) {
            // 切层后旧请求仍可能在途：序号或作用域对不上就丢弃，否则会拿上一层的名单
            // 覆盖这一层（勾选框看起来切了，实际是另一个对话的设置）。
            if (alive === false || seq !== toolTableSeq.current || sid !== toolTableScopeRef.current) return
            if (r && r.ok) { applyToolTable(r, alive); setToolTableError(null) }
          })
          .catch(function () { /* 读不到 → 不渲染这一节 */ })
      }
      /**
       * 保存工具表开关。
       *
       * 刻意**不做乐观更新**（与上面的注入设置不同）：勾选框状态与"关掉后每轮少发多少"
       * 这两个数字必须来自同一份服务端数据（注册时量到的体积），本地先改一个就会在
       * 往返的这几毫秒里出现"框已经勾了、合计还没变"的两种真相。这里是本机 HTTP，
       * 往返可以忽略，所以选择在等待期间把整块变灰。
       */
      const saveToolTable = function (names) {
        if (!toolTable || toolTableBusy || scopeSessionLocked) return
        const sid = scopeSessionId
        // 界面这一份不属于当前层：说明上一个作用域的迟到回包刚覆盖过它。此时按它保存
        // 会把 A 对话的勾选写进 B 对话 —— 先重拉，让用户看到的和写下去的是同一份。
        if (sid && toolTable.sessionId && toolTable.sessionId !== sid) { loadToolTable(true); return }
        // 保存也是一次“最新请求”：作废在途的读，避免读回包晚于保存回包把旧名单写回来。
        const seq = ++toolTableSeq.current
        setToolTableBusy(true)
        setToolTableError(null)
        const payload = { set: true, hidden: names.slice() }
        if (sid) payload.sessionId = sid
        apiCall('tool-table', payload)
          .then(function (r) {
            if (seq !== toolTableSeq.current || sid !== toolTableScopeRef.current) return
            if (r && r.ok && r.report) {
              setToolTable(toolTableFrom(r, names))
              // 会话层的工具表也是"这一层的覆盖"：顶部下拉的条数要跟着变。
              if (sid) refreshScope()
            } else {
              setToolTableError(r && r.error ? String(r.error) : t('compat.tools.saveFailed'))
              loadToolTable(true)
            }
            // 功能总览那一行写着"一轮发出去多少"，它得跟着变。
            loadFeatures(true)
          })
          .catch(function () {
            if (seq !== toolTableSeq.current || sid !== toolTableScopeRef.current) return
            setToolTableError(t('compat.tools.saveFailed'))
            loadToolTable(true)
          })
          .then(function () { setToolTableBusy(false) })
      }
      /**
       * 侧车损坏时的修复：改名留存 + 按出厂名单继续。
       *
       * 没有这条通道时，`unknown` 状态会让所有写都被拒，而界面上只有一句警告 ——
       * 用户唯一能做的动作是去磁盘上删文件。只在异常状态可用（服务端对健康文件会拒绝）。
       */
      const repairToolTable = function () {
        if (toolTableBusy) return
        setToolTableBusy(true)
        setToolTableError(null)
        apiCall('tool-table-repair', {})
          .then(function (r) {
            setToolTableRepairArmed(false)
            if (r && r.ok) {
              loadToolTable(true)
              loadFeatures(true)
              return
            }
            setToolTableError((r && r.error) || t('compat.tools.repair.failed'))
          })
          .catch(function () { setToolTableError(t('compat.tools.repair.failed')) })
          .then(function () { setToolTableBusy(false) })
      }
      /** 单个工具的勾选：在 hidden 名单里加 / 删一个名字。 */
      const toggleToolTableTool = function (name, on) {
        if (!toolTable || scopeSessionLocked) return
        const hid = (toolTable.hidden || []).filter(function (n) { return n !== name })
        if (!on) hid.push(name)
        saveToolTable(hid)
      }
      /** 整个域一起开 / 关（分组勾选框）。 */
      const toggleToolTableGroup = function (group, on) {
        if (!toolTable || scopeSessionLocked) return
        const names = group.tools.map(function (tool) { return tool.name })
        const hid = (toolTable.hidden || []).filter(function (n) { return names.indexOf(n) < 0 })
        if (!on) Array.prototype.push.apply(hid, names)
        saveToolTable(hid)
      }
