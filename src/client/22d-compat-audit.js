// CompatPage 续片：最近改动、整机迁移与旧备份清理。
      // ── 最近改动（0.15.0 B2）─────────────────────────────────────────────────
      // 倒序列表 + 按域过滤 + 「同秒同来源」合并。落盘不去重（保真），合并只发生在展示层：
      // 进一次场景会连写几条，逐条铺开会把「一次动作」读成「很多次改动」。
      // [op 前缀, i18n 键尾]：键名不用前缀原文，`tool-table` 这类带短横线的名字进不了词典键的
      // 正则（check:i18n 只认 [A-Za-z0-9._]），漏过去就是"英文界面显示原始键名"。
      const AUDIT_DOMAINS = [['', 'all'], ['mcpm', 'mcpm'], ['skill', 'skill'], ['rules', 'rules'], ['scene', 'scene'], ['subagent', 'subagent'], ['agentsmd', 'agentsmd'], ['history', 'history'], ['tool-table', 'toolTable'], ['inject-settings', 'injectSettings'], ['backups', 'backups']]
      // 时间列恒显示「月-日 时:分」：流水一屏跨好几天是常态，"今天只给时分"会让人
      // 分不清 22:04 是今晚还是昨晚（用户 2026-09-28）。
      const auditTimeText = function (sec) {
        const d = new Date(sec * 1000)
        return ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2) + ' ' +
          ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2)
      }
      const auditGroups = function (entries) {
        const out = []
        for (const e of (entries || [])) {
          const sec = Math.floor(Number(e.ts) / 1000)
          const last = out.length ? out[out.length - 1] : null
          // 列表已经是倒序，所以「同一组」必然相邻；不排序也就不破坏服务端给的时序。
          if (last && last.sec === sec && last.source === e.source) { last.items.push(e); continue }
          out.push({ sec: sec, source: e.source, items: [e] })
        }
        return out
      }
      auditContent = React.createElement('div', { className: 'dsm-audit' },
          React.createElement('div', { className: 'dsm-audit-bar' },
            React.createElement(SourceSelect, {
              className: 'dsm-audit-filter', ariaLabel: t('compat.audit.domain'),
              options: AUDIT_DOMAINS.map(function (d) { return { value: d[0], label: t('compat.audit.domain.' + d[1]) } }),
              value: (audit && audit.domain) || '', disabled: !audit || audit.loading === true,
              onChange: function (v) { loadAudit(v) },
            }),
            React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: !audit || audit.loading === true, onClick: function () { loadAudit((audit && audit.domain) || '') } }, t('compat.audit.reload')),
            // 清除是两步：按钮先变成「确认清除」+「取消」，不做"一按就没了"（与清理旧备份同口径）。
            auditConfirm === true
              ? React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet dsm-btn-danger', disabled: auditClearing === true, onClick: doAuditClear }, t('compat.audit.clear.confirm'))
              : React.createElement('button', {
                type: 'button', className: 'dsm-btn dsm-btn-quiet', title: t('compat.audit.clear.title'),
                disabled: !audit || audit.loading === true || auditClearing === true || !(audit.entries || []).length,
                onClick: function () { setAuditConfirm(true) },
              }, t('compat.audit.clear')),
            auditConfirm === true ? React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: auditClearing === true, onClick: function () { setAuditConfirm(false) } }, t('btn.cancel')) : null),
          (!audit || audit.loading) ? React.createElement('div', { className: 'dsm-empty' }, t('compat.audit.loading')) : null,
          audit && audit.error ? React.createElement('div', { className: 'dsm-feedback dsm-error', role: 'alert' }, audit.error) : null,
          audit && !audit.loading && !audit.error && !audit.entries.length ? React.createElement('div', { className: 'dsm-empty' }, t('compat.audit.empty')) : null,
          audit && !audit.loading && audit.entries.length ? React.createElement('div', { className: 'dsm-audit-list' },
            React.createElement('div', { className: 'dsm-compat-table-head dsm-audit-head' },
              React.createElement('span', null, t('compat.audit.col.time')),
              React.createElement('span', null, t('compat.audit.col.action'))),
            auditGroups(audit.entries).map(function (g, i) {
              return React.createElement('div', { className: 'dsm-audit-row', key: g.sec + '-' + g.source + '-' + i },
                React.createElement('span', { className: 'dsm-audit-time' }, auditTimeText(g.sec)),
                React.createElement('span', { className: 'dsm-audit-main' },
                  g.items.map(function (e, j) {
                    return React.createElement('span', { className: 'dsm-audit-item', key: j },
                      AUDIT_OP_LABELS[e.op] ? t(AUDIT_OP_LABELS[e.op]) : e.op,
                      e.target && e.target !== '@config' ? React.createElement('span', { className: 'dsm-audit-target' }, '「' + e.target + '」') : null)
                  }),
                  g.items.length > 1 ? React.createElement('span', { className: 'dsm-audit-more' }, t('compat.audit.group.more', { count: g.items.length })) : null,
                  React.createElement('span', { className: 'dsm-pill' }, t('compat.audit.source.' + g.source))))
            })) : null)

      // ── 整机迁移（0.15.0 C2）──────────────────────────────────────────────────
      // 导出 = 一个目录带走全部；导入 = 先读清单预览、勾选域、选冲突策略，再执行。
      // 两步是硬要求：一次写多个域的失败面太大，用户必须先看到"哪域有多少、几个重名"。
      /** 内联的目录浏览面板（挂在对应输入框下面，不再套一层弹窗）。 */
      const snapBrowsePanel = function (target) {
        if (!browse || browse.target !== target) return null
        return React.createElement('div', { className: 'dsm-snap-browse' },
          React.createElement('div', { className: 'dsm-dir-row' },
            React.createElement('input', {
              className: 'dsm-control', value: browse.path, placeholder: t('dir.pathPlaceholder'),
              onChange: function (e) { setBrowse(Object.assign({}, browse, { path: e.target.value })) },
              onKeyDown: function (e) { if (e.key === 'Enter') { e.preventDefault(); browseLoad(e.target.value, target) } },
            }),
            React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', onClick: function () { browseLoad(browse.path, target) } }, t('dir.jump')),
            React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: !browse.parent, onClick: function () { browseLoad(browse.parent, target) } }, t('dir.up'))),
          browse.loading ? React.createElement('div', { className: 'dsm-empty' }, t('dir.loading'))
            : browse.error ? React.createElement('div', { className: 'dsm-feedback dsm-error', role: 'alert' }, browse.error)
              : React.createElement('div', { className: 'dsm-dir-list' }, (browse.entries || []).length
                ? browse.entries.map(function (e) {
                  return React.createElement('button', { key: e.path, type: 'button', className: 'dsm-dir-item', title: e.path, onClick: function () { browseLoad(e.path, target) } }, e.name)
                })
                : React.createElement('div', { className: 'dsm-empty' }, t('dir.empty'))),
          React.createElement('div', { className: 'dsm-snap-browse-foot' },
            React.createElement('span', { className: 'dsm-help' }, browse.current || ''),
            React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: !browse.current, onClick: browsePick }, t('dir.pick'))))
      }
      snapshotContent = React.createElement('div', { className: 'dsm-snap' },
        React.createElement('div', { className: 'dsm-field' },
          React.createElement('span', { className: 'dsm-label' }, t('snapshot.export.dir')),
          React.createElement('div', { className: 'dsm-snap-row' },
            React.createElement('input', {
              className: 'dsm-control', value: snap.outDir, placeholder: defaultIoDir(),
              disabled: snap.busy === true, onChange: function (e) { setSnap(Object.assign({}, snap, { outDir: e.target.value })) },
            }),
            React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: snap.busy === true, onClick: function () { browseOpen('export', snap.outDir) } }, t('snapshot.browse')),
            React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: snap.busy === true || !String(snap.outDir).trim(), onClick: doSnapshotExport }, snap.busy ? t('snapshot.export.busy') : t('snapshot.export.btn'))),
          snapBrowsePanel('export')),
        React.createElement(SettingsRow, { name: t('snapshot.export.secrets'),
          control: React.createElement(Switch, { on: snap.includeSecrets === true, disabled: snap.busy === true, label: t('snapshot.export.secrets'), onClick: function () { setSnap(Object.assign({}, snap, { includeSecrets: !(snap.includeSecrets === true) })) } }) }),
        // 明文警告只在**勾了之后**才出现：默认那一份是打码的，常驻一段吓人的话只会稀释重点。
        snap.includeSecrets === true ? React.createElement('p', { className: 'dsm-help' }, t('snapshot.export.secrets.warn')) : null,
        snap.result ? React.createElement('div', { className: 'dsm-feedback' + (snap.result.ok ? '' : ' dsm-error'), role: snap.result.ok ? 'status' : 'alert' },
          React.createElement('div', null, snap.result.text),
          snap.result.ok && snap.result.counts ? React.createElement('div', { className: 'dsm-help' }, t('snapshot.counts', { items: snap.result.counts })) : null,
          snap.result.ok && snap.result.notes ? React.createElement('div', { className: 'dsm-help' }, t('snapshot.notes', { items: snap.result.notes })) : null) : null,
        React.createElement('div', { className: 'dsm-field' },
          React.createElement('span', { className: 'dsm-label' }, t('snapshot.import.dir')),
          React.createElement('div', { className: 'dsm-snap-row' },
            React.createElement('input', {
              className: 'dsm-control', value: snapIn.dir, placeholder: defaultIoDir(),
              disabled: snapIn.busy === true, onChange: function (e) { setSnapIn(Object.assign({}, snapIn, { dir: e.target.value, preview: null, result: null })) },
            }),
            React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: snapIn.busy === true, onClick: function () { browseOpen('import', snapIn.dir) } }, t('snapshot.browse')),
            React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: snapIn.loading === true || snapIn.busy === true || !String(snapIn.dir).trim(), onClick: doSnapshotPreview }, snapIn.loading ? t('snapshot.import.busy') : t('snapshot.import.preview'))),
          snapBrowsePanel('import')),
        snapIn.error ? React.createElement('div', { className: 'dsm-feedback dsm-error', role: 'alert' }, snapIn.error) : null,
        snapIn.preview ? React.createElement('div', { className: 'dsm-snap-preview' },
          React.createElement('div', { className: 'dsm-help' },
            t('snapshot.import.versionNote', { version: snapIn.preview.pluginVersion || '?' })
            + ' · ' + (snapIn.preview.masked === false ? t('snapshot.import.unmasked') : t('snapshot.import.masked'))
            + ((snapIn.preview.notes || []).length ? ' · ' + t('snapshot.notes', { items: snapIn.preview.notes.join('；') }) : '')),
          (snapIn.preview.domains || []).length ? React.createElement('div', { className: 'dsm-snap-picks' }, (snapIn.preview.domains || []).map(function (d) {
            // 导入预览 = 行选择（REDESIGN §5.1，切片五）：整行可点勾选，域/条数/冲突数一句话。
            return React.createElement(RowSelect, {
              key: d.domain,
              checked: snapIn.picked[d.domain] === true, disabled: snapIn.busy === true,
              name: t('snapshot.import.row', { domain: t('snapshot.domain.' + d.domain), count: d.count, clashes: d.clashes }),
              onChange: function () { var next = Object.assign({}, snapIn.picked); next[d.domain] = snapIn.picked[d.domain] !== true; setSnapIn(Object.assign({}, snapIn, { picked: next })) },
            })
          })) : React.createElement('div', { className: 'dsm-empty' }, t('snapshot.import.notFound')),
          React.createElement('div', { className: 'dsm-audit-bar' },
            // 冲突策略二选一：分段控件（REDESIGN §5.2，切片五换装，原为两颗单选框）。
            React.createElement('div', { className: 'dsm-form-seg', role: 'group' },
              React.createElement('button', { type: 'button', 'aria-pressed': snapIn.conflict === 'skip', onClick: function () { setSnapIn(Object.assign({}, snapIn, { conflict: 'skip' })) } },
                t('snapshot.import.conflict.skip')),
              React.createElement('button', { type: 'button', 'aria-pressed': snapIn.conflict === 'overwrite', onClick: function () { setSnapIn(Object.assign({}, snapIn, { conflict: 'overwrite' })) } },
                t('snapshot.import.conflict.overwrite'))),
            React.createElement('button', {
              type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: snapIn.busy === true || !(snapIn.preview.domains || []).some(function (d) { return snapIn.picked[d.domain] === true }),
              onClick: doSnapshotImport,
            }, snapIn.busy ? t('snapshot.import.busy') : t('snapshot.import.run'))),
          (snapIn.lockedScenes || []).length ? React.createElement('div', { className: 'dsm-feedback dsm-warning', role: 'status' }, t('snapshot.import.locked', { names: snapIn.lockedScenes.join('、') })) : null) : null,
        snapIn.result ? React.createElement('div', { className: 'dsm-feedback' + (snapIn.result.ok ? '' : ' dsm-error'), role: snapIn.result.ok ? 'status' : 'alert' },
          React.createElement('div', null, snapIn.result.text),
          (snapIn.result.report || []).map(function (row, i) {
            var warn = (row.warnings || []).length ? ' ' + t('snapshot.import.reportWarning', { warnings: row.warnings.join('；') }) : ''
            return React.createElement('div', { key: i, className: 'dsm-help' + (warn ? ' dsm-warning' : '') }, (row.error
              ? t('snapshot.import.reportFailed', { domain: t('snapshot.domain.' + row.domain), error: row.error })
              : t('snapshot.import.report', { domain: t('snapshot.domain.' + row.domain), imported: row.imported, skipped: row.skipped })) + warn)
          })) : null)

      // ── 清理旧备份（兼容页，紧挨「刷新」）──────────────────────────────────────
      // 每份 patch 备份都是**整份配置文件的副本**，env / headers 与令牌在里面是明文。
      // 自动剪枝只保证"每个层级最多 5 份"，不提供"我现在就想清掉多余副本"的出口 —— 而这 5 份
      // 常常挤在几分钟内（本机实测 4 分钟），对回滚几乎没价值、对密钥扩散全是成本。
      // 删除不可逆，所以先拉清单、把"将删几份"摆在按钮上，再让人确认。
      //
      // ⚠⚠ **CompatPage 在 `apply` 之外**（见本文件顶部与下方弹窗处的说明），所以它
      // **引用不到 `apply` 内的任何东西** —— 包括 `Modal` 与 `fmtBytes`。引用了就是渲染期
      // ReferenceError，React 卸载整棵组件树、整个设置面板变空白（2026-09-19 真踩了一次：
      // 点「清理旧备份」直接白屏）。所以这里的弹窗与体积文案都按本页既有写法手工拼，
      // 不用 `Modal`。动这段之前先确认那个符号是不是也在 `apply` 里面。
      // 「删除几份」的档位：**每个层级各自选一份数**（用户裁定 2026-09-19）。此前是一组共用的
      // "各删 N 份"，那条口径有个说不圆的地方：两个层级的份数常常不等（本机实测 4 / 5），
      // 两边都够时总数是偶数，份数少的那层先删光、步长就断了 —— 选「各 5 份」得到 9（奇数），
      // 选中的档位与"删了几个"对不上。逐层级各选一份，任意总数（奇偶都行）都能表达：
      // 全局删 1 + 配置删 2 = 合计 3。
      // 每层档位 = 1..该层现有份数。5 是自动剪枝的封顶（正常每层 ≤ 5），所以档位通常正好
      // 是 1..现有份数；万一手工塞进来更多，仍封顶 5 档，免得摆出一排按钮。
      const BACKUP_DELETE_MAX_TIERS = 5
      // 每层默认删 2 份：跑满的层级（5 份）留 3 份，够回滚一次配置改动，又确实把明文副本压下来。
      const BACKUP_DELETE_DEFAULT = 2
      const backupSizeText = function (n) {
        const v = Number(n) || 0
        if (v < 1024) return v + ' B'
        if (v < 1024 * 1024) return Math.ceil(v / 1024) + ' KB'
        return (v / 1024 / 1024).toFixed(1) + ' MB'
      }
      // 层级显示名（宿主 backupLevelOf 给的是 global / profile:<名> / legacy）。只做名字映射，
      // 不认识的层级原样显示 —— 猜错了比显示原文更坏。
      const backupLevelLabel = function (level) {
        if (level === 'global') return t('compat.backups.level.global')
        if (level.indexOf('profile:') === 0) return t('compat.backups.level.profile', { name: level.slice(8) })
        if (level === 'legacy') return t('compat.backups.level.legacy')
        return level
      }
      // 逐层级明细：每层现有几份、这一层选了几份、删完还剩几份。与删除那边同一套分组口径；
      // 顺序固定 global → profile:* → legacy → 其它（按名），免得同一份清单两次打开顺序还不一样。
      // `delByLevel` 是**每层各删几份**（键就是层级标签，宿主按同一套标签删）；清单新的在前，
      // 所以留下前 `count - del` 份，del 超过该层份数就删空该层。
      const backupBreakdown = function (files, delByLevel) {
        const del = delByLevel || {}
        const byLevel = {}
        for (const f of (files || [])) (byLevel[f.level] = byLevel[f.level] || []).push(f)
        const rank = function (lv) { return lv === 'global' ? 0 : lv.indexOf('profile:') === 0 ? 1 : lv === 'legacy' ? 2 : 3 }
        return Object.keys(byLevel).sort(function (a, b) { return rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0) })
          .map(function (lv) {
            const n = byLevel[lv].length
            const doomed = Math.min(n, Math.max(0, Number(del[lv]) || 0))
            return { level: lv, count: n, kept: n - doomed, doomed: doomed }
          })
      }
      const doomedForDelete = function (files, delByLevel) {
        let n = 0
        for (const row of backupBreakdown(files, delByLevel)) n += row.doomed
        return n
      }
      /** 每层的默认档位：删 2 份（少于 2 份的层就是它全部份数）。 */
      const defaultDelByLevel = function (files) {
        const out = {}
        for (const row of backupBreakdown(files, null)) out[row.level] = Math.min(BACKUP_DELETE_DEFAULT, row.count)
        return out
      }
      const openBackupClean = function () {
        setBackupClean({ files: null, delByLevel: {}, confirming: false, loading: true })
        // 弹窗可能在请求返回前被关掉：函数式更新看到 null 就保持关闭，不再把它重新打开。
        apiCall('backups-list', {})
          .then(function (r) {
            setBackupClean(function (cur) {
              if (!cur) return cur
              if (!r || !r.ok) return { files: [], delByLevel: {}, confirming: false, error: (r && r.error) || t('compat.backups.loadFailed') }
              return { files: r.files || [], delByLevel: defaultDelByLevel(r.files || []), confirming: false }
            })
          })
          .catch(function (e) {
            setBackupClean(function (cur) { return cur ? { files: [], delByLevel: {}, confirming: false, error: errMsg(e) } : cur })
          })
      }
      /**
       * 真正落盘删。
       *
       * 异步回包一律走函数式更新：弹窗在这期间被关掉（`null`）时保持关闭，
       * 否则迟到回包会把用户刚关掉的弹窗重新打开。
       *
       * @param patch 与当前状态合并的额外字段。
       */
      const doBackupClean = function (patch) {
        if (!backupClean) return
        const delByLevel = backupClean.delByLevel || {}
        setBackupClean(function (cur) {
          return cur ? Object.assign({}, cur, { busy: true, confirming: false }, patch || {}) : cur
        })
        apiCall('backups-clean', { del: delByLevel })
          .then(function (r) {
            if (!r || !r.ok) {
              setBackupClean(function (cur) {
                return cur ? Object.assign({}, cur, { busy: false, confirming: false, error: (r && r.error) || t('compat.backups.cleanFailed') }) : cur
              })
              return
            }
            // 失败原因（文件被占用等）由界面按当前语言拼：宿主只回结构化字段，
            // 回中文串会让英文界面原样露出中文（与 compat-status 的 summary 同一条纪律）。
            setBackupClean(function (cur) {
              return cur ? Object.assign({}, cur, {
                busy: false, confirming: false, removed: r.removed || 0, kept: r.kept || 0,
                failedCount: r.failedCount || 0, failedNames: r.failedNames || [], files: [],
              }) : cur
            })
            loadBackups(true)
          })
          .catch(function (e) {
            setBackupClean(function (cur) {
              return cur ? Object.assign({}, cur, { busy: false, confirming: false, error: errMsg(e) }) : cur
            })
          })
      }
      let backupModal = null
      if (backupClean) {
        const files = backupClean.files || []
        const delByLevel = backupClean.delByLevel || {}
        // 清单回落时（比如刚删完）把已选档位夹回该层现有份数，别停在一个已经不存在的档上。
        const breakdown = backupBreakdown(files, delByLevel).map(function (row) {
          const del = Math.min(row.count, Math.max(0, Number(delByLevel[row.level]) || 0))
          return { level: row.level, count: row.count, kept: row.count - del, doomed: del }
        })
        const doomed = doomedForDelete(files, delByLevel)
        // 弹窗自己的忙碌态。**不要**叫 busy：那是本页「刷新」的状态，同名会看错。
        const dialogBusy = !!backupClean.busy || !!backupClean.loading
        const done = backupClean.removed !== undefined
        const rows = []
        // ① 说明：不裁剪、不写文件名、不用字面 `**`（`**` 在这里不会被渲染成加粗，用户看到
        //    的就是两个星号）。用 `.dsm-desc-plain` —— `.dsm-desc` 有 2 行裁剪，照搬进来
        //    会把这段话截断（此前就是截到「而它们常常挤…」）。
        rows.push(React.createElement('p', { className: 'dsm-desc-plain', key: 'desc' }, t('compat.backups.desc')))
        rows.push(React.createElement('p', { className: 'dsm-help', key: 'count' },
          t('compat.backups.count', { count: files.length, size: backupSizeText(files.reduce(function (s, f) { return s + (f.size || 0) }, 0)) })))
        // ② 删除份数：**每个层级一行自己的档位**（用户裁定 2026-09-19）。共用一组"各删 N 份"
        //    时，两份不等量就凑不出奇数总数（4+5 选 5 得 9，选中档位与"删了几个"对不上）；
        //    逐层各选一份，任意总数都能表达：全局删 1 + 配置删 2 = 合计 3。
        //    每行 = 层级名 + 档位组 + 一句"删完还剩几份"（这一层的全部后果都在这一行里，
        //    所以不再另列一份明细表去重复它）。共用同一个 `delByLevel`，键就是层级标签。
        if (!backupClean.loading && !backupClean.error && breakdown.length) {
          rows.push(React.createElement('span', { className: 'dsm-label', key: 'del-label' }, t('compat.backups.del')))
          for (const row of breakdown) {
            const label = backupLevelLabel(row.level)
            const tiers = []
            for (let n = 1; n <= Math.min(row.count, BACKUP_DELETE_MAX_TIERS); n++) tiers.push(n)
            rows.push(React.createElement('div', { className: 'dsm-field', key: 'del-' + row.level },
              React.createElement('span', { className: 'dsm-label' }, label),
              React.createElement('div', { className: 'dsm-form-seg', role: 'group', 'aria-label': label },
                tiers.map(function (n) {
                  return React.createElement('button', {
                    key: n, type: 'button', disabled: dialogBusy,
                    'aria-pressed': n === row.doomed,
                    // 换档位顺手把两步确认收回去：这一按等于"重新考虑过了"。
                    onClick: function () {
                      const next = Object.assign({}, delByLevel)
                      next[row.level] = n
                      setBackupClean(Object.assign({}, backupClean, { delByLevel: next, confirming: false }))
                    },
                  }, t('compat.backups.delOption', { count: n }))
                })),
              React.createElement('p', { className: 'dsm-help' },
                row.kept > 0
                  ? t('compat.backups.levelKeep', { count: row.count, kept: row.kept })
                  : t('compat.backups.levelClear', { count: row.count }))))
          }
        }
        // 合计（到底会删掉几个文件）只在按下删除后的确认行里出现一次。
        rows.push(React.createElement('p', { className: 'dsm-help', key: 'will' },
          doomed > 0 ? t('compat.backups.irreversible') : t('compat.backups.nothing')))
        if (backupClean.loading) rows.push(React.createElement('div', { className: 'dsm-empty', key: 'loading' }, t('compat.backups.loading')))
        if (backupClean.error) rows.push(React.createElement('div', { className: 'dsm-feedback dsm-error', role: 'alert', key: 'err' }, backupClean.error))
        if (backupClean.failedCount) {
          rows.push(React.createElement('div', { className: 'dsm-feedback dsm-warning', role: 'alert', key: 'warn' },
            t('compat.backups.warnFailed', { count: backupClean.failedCount, names: (backupClean.failedNames || []).join('、') })))
        }
        if (done) {
          rows.push(React.createElement('div', { className: 'dsm-feedback', key: 'done' },
            t('compat.backups.done', { removed: backupClean.removed, kept: backupClean.kept })))
        }
        // ④ 动作：底部行里**只有**这一步该做的事，右上「关闭」是全弹窗唯一的出口 ——
        //    此前底部还常驻一颗「取消」，与右上那颗完全同义（用户 2026-09-19：「功能冗余、
        //    层级浪费」）。两步确认的第 2 步就地替换（同回收站「永久删除」，不叠弹窗）。
        //    完成后不再摆动作行：那时底部再放一颗「关闭」又是重复。
        if (!done) {
          if (backupClean.confirming) {
            rows.push(React.createElement('p', { className: 'dsm-help dsm-rule-hint', key: 'ask' },
              t('compat.backups.confirm.ask', { count: doomed })))
            rows.push(React.createElement('div', { className: 'dsm-modal-actions', key: 'actions' },
              React.createElement('button', {
                type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: dialogBusy,
                onClick: function () { setBackupClean(Object.assign({}, backupClean, { confirming: false })) },
              }, t('btn.cancel')),
              React.createElement('button', {
                type: 'button', className: 'dsm-btn dsm-btn-danger', disabled: dialogBusy,
                onClick: function () { doBackupClean() },
              }, t('compat.backups.confirm.yes'))))
          } else {
            rows.push(React.createElement('div', { className: 'dsm-modal-actions', key: 'actions' },
              React.createElement('button', {
                type: 'button', className: 'dsm-btn dsm-btn-danger',
                disabled: dialogBusy || doomed <= 0,
                onClick: function () { setBackupClean(Object.assign({}, backupClean, { confirming: true })) },
              }, t('compat.backups.confirm'))))
          }
        }
        // 手工拼弹窗（不能用 `Modal`：它在 apply 内，详见上方注释）。结构与 `Modal` 一致 ——
        // 遮罩点击关闭 + 头部标题/关闭键 + body + 底部动作行 —— 键盘行为（Esc 关闭 / Tab 焦点
        // 陷阱）复用模块作用域的那三个函数（20-helpers.js 的「弹窗键盘行为」一节），打开时把焦点交给弹窗自己。
        // 这里**不**挂令牌提示（`TokenGateNotice` 在 apply 内，引它=白屏）：删除被令牌挡下时
        // 弹窗自己的错误行会如实显示那句话。
        backupModal = React.createElement('div', {
          key: 'backup-modal',
          className: 'dsm-mask',
          onMouseDown: function (e) { if (e.target === e.currentTarget) setBackupClean(null) },
        }, React.createElement('div', {
          ref: backupDialogRef, tabIndex: -1,
          className: 'dsm-modal dsm-modal-sm', role: 'dialog', 'aria-modal': 'true',
          'aria-labelledby': 'dsm-backup-clean-title',
          onKeyDown: function (e) { if (!handleModalEscape(e, function () { setBackupClean(null) })) trapModalFocus(e.currentTarget, e) },
        },
          React.createElement('div', { className: 'dsm-modal-head-wrap' },
            React.createElement('div', { className: 'dsm-modal-head' },
              React.createElement('h3', { className: 'dsm-modal-title', id: 'dsm-backup-clean-title' }, t('compat.backups.title')),
              // 关闭钮统一走共享的 X 图标钮（REDESIGN §4.2）。
              React.createElement(ModalCloseButton, { label: t('btn.close'), onClick: function () { setBackupClean(null) } }))),
          React.createElement('div', { className: 'dsm-modal-body' }, rows)))
      }

      // 「方案」弹窗（保存与恢复共用一颗入口、两种 mode）：结构与令牌 / 备份清理弹窗同款 ——
      // 遮罩点击关闭 + 头部标题与关闭键 + body + 底部动作行，Esc 与焦点陷阱复用模块作用域助手。
      // 为什么恢复要能删：方案是试出来的一旦攒多了就没人在清单里认得出哪个是哪个，
      // 不给出口就只能到磁盘上改文件（用户 2026-09-23 明确要"在恢复弹窗里也能删"）。
      let toolPresetModal = null
      if (toolPreset) {
        const closePreset = function () { setToolPreset(null) }
        const presetBusy = !!toolPreset.busy || toolTableBusy
        const presetRows = []
        if (toolPreset.mode === 'save') {
          const report0 = (toolTable && toolTable.report) || {}
          const nameDraft = String(toolPreset.name || '')
          presetRows.push(React.createElement('p', { className: 'dsm-help', key: 'hint' },
            t('compat.tools.preset.saveHint', {
              on: report0.visibleCount || 0, total: report0.totalCount || 0, tok: report0.visibleTok || 0,
            })))
          presetRows.push(React.createElement('label', { className: 'dsm-field', key: 'name' },
            React.createElement('span', { className: 'dsm-label' }, t('compat.tools.preset.name')),
            React.createElement('input', {
              ref: toolPresetInputRef, className: 'dsm-control', type: 'text',
              maxLength: 40, value: nameDraft, placeholder: t('compat.tools.preset.namePlaceholder'),
              onChange: function (e) { setToolPreset(Object.assign({}, toolPreset, { name: e.target.value, error: '' })) },
              onKeyDown: function (e) { if (e.key === 'Enter') submitToolPreset() },
            })))
          if (toolPreset.error) {
            presetRows.push(React.createElement('p', { className: 'dsm-feedback dsm-warning', role: 'alert', key: 'err' }, toolPreset.error))
          }
          presetRows.push(React.createElement('div', { className: 'dsm-modal-actions', key: 'act' },
            React.createElement('button', {
              type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: presetBusy, onClick: closePreset,
            }, t('btn.cancel')),
            React.createElement('button', {
              type: 'button', className: 'dsm-btn', disabled: presetBusy || !nameDraft.trim(), onClick: submitToolPreset,
            }, t('compat.tools.preset.saveYes'))))
        } else {
          const tokOf = toolTokByName()
          const rep = (toolTable && toolTable.report) || {}
          const total = rep.totalCount || 0
          const totalTok = rep.totalTok || 0
          const entries = [{
            key: '', name: t('compat.tools.preset.default'), builtin: true,
            hidden: (toolTable && toolTable.defaultHidden) || [],
          }]
          const storedPresets = (toolTable && toolTable.presets) || []
          storedPresets.forEach(function (p) {
            // `builtin` 必须显式给 false：数组类型由首元素（出厂默认，builtin: true）推断，
            // 漏了它 typecheck:client 会红；运行时 `e.builtin ? 删除键 : null` 依赖这个假值。
            entries.push({ key: p.name, name: p.name, builtin: false, hidden: p.hidden || [] })
          })
          presetRows.push(React.createElement('p', { className: 'dsm-help', key: 'hint' },
            t('compat.tools.preset.applyHint') + (scopeSessionId
              ? ' ' + (scopeIsWorkspaceMode ? t('compat.tools.preset.applyHint.workspace') : t('compat.tools.preset.applyHint.session'))
              : '')))
          presetRows.push(React.createElement('div', { className: 'dsm-preset-list', key: 'list' },
            entries.map(function (e) {
              // 只数**注册表里真有的**名字：方案可能存自更早的版本（那条工具已经不叫这个了），
              // 把陌生名字算进"关着的"会让这一行报出一个假的合计。应用时服务端本来也会把这些
              // 名字滤掉（`tool-table` 的 set 路径），所以这里显示的与真会生效的是同一份。
              const known = e.hidden.filter(function (n) { return tokOf[n] !== undefined })
              let offTok = 0
              known.forEach(function (n) { offTok += tokOf[n] })
              return React.createElement('div', { className: 'dsm-preset-row', key: e.key },
                React.createElement('span', { className: 'dsm-preset-name' },
                  e.name,
                  e.builtin ? React.createElement('span', { className: 'dsm-preset-tag' }, t('compat.tools.preset.builtin')) : null),
                React.createElement('span', { className: 'dsm-preset-meta' }, t('compat.tools.preset.count', {
                  on: total - known.length, total: total, tok: totalTok - offTok,
                })),
                React.createElement('button', {
                  type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: presetBusy,
                  onClick: function () { applyToolPreset(e.hidden) },
                }, t('compat.tools.preset.use')),
                // 出厂默认不在文件里（它是代码里那份名单），所以没有删除键 —— 删它没有意义，
                // 下次读盘它还会回来；能删的只有用户自己存的那几份。
                e.builtin ? null : React.createElement('button', {
                  type: 'button', className: 'dsm-btn dsm-btn-danger', disabled: presetBusy || !!scopeSessionId,
                  title: scopeSessionId
                    ? (scopeIsWorkspaceMode ? t('compat.tools.preset.delete.workspaceTip') : t('compat.tools.preset.delete.sessionTip'))
                    : t('compat.tools.preset.removeTitle', { name: e.name }),
                  onClick: function () { deleteToolPreset(e.name) },
                }, t('btn.custom.remove')))
            })))
          if (toolPreset.error) {
            presetRows.push(React.createElement('p', { className: 'dsm-feedback dsm-warning', role: 'alert', key: 'err' }, toolPreset.error))
          }
        }
        toolPresetModal = React.createElement('div', {
          key: 'preset-modal',
          className: 'dsm-mask',
          onMouseDown: function (e) { if (e.target === e.currentTarget) closePreset() },
        }, React.createElement('div', {
          ref: toolPresetDialogRef, tabIndex: -1,
          className: 'dsm-modal dsm-modal-sm', role: 'dialog', 'aria-modal': 'true',
          'aria-labelledby': 'dsm-preset-title',
          onKeyDown: function (e) { if (!handleModalEscape(e, closePreset)) trapModalFocus(e.currentTarget, e) },
        },
          React.createElement('div', { className: 'dsm-modal-head-wrap' },
            React.createElement('div', { className: 'dsm-modal-head' },
              React.createElement('h3', { className: 'dsm-modal-title', id: 'dsm-preset-title' },
                t(toolPreset.mode === 'save' ? 'compat.tools.preset.saveTitle' : 'compat.tools.preset.applyTitle')),
              // 关闭钮统一走共享的 X 图标钮（REDESIGN §4.2）。
              React.createElement(ModalCloseButton, { label: t('btn.close'), onClick: closePreset }))),
          React.createElement('div', { className: 'dsm-modal-body' }, presetRows)))
      }

      /**
       * 侧栏入口的开关（2026-10-18）：按钮文字说的是**点下去会发生什么**（开着 → 「关闭侧栏」），
       * 与「全选 ↔ 取消全选」「刷新 ↔ 刷新中…」同一套写法。默认开（侧车默认值同）。
       * 失败只回一行提示，不改按钮 —— 回滚由 saveSidebarEntry 做（乐观更新那一步）。
       */
      const sidebarEntry = useSidebarEntrySnapshot()
      const toggleSidebarEntry = function () {
        if (sidebarEntry.busy === true) return
        saveSidebarEntry(sidebarEntry.enabled === false).then(function (r) {
          if (!r || r.ok) return
          showPluginToast(r.error || t('compat.sidebar.failed'), 'err')
        })
      }
      // 三块内容各自只在**打开时**挂进弹窗；说明句留在框内第一行（原来长在区块小标题右侧，
      // 进了弹窗就没有"标题右边"这个位置了）。
      // 按钮**永远点得开**：数据没读到时框里给一句话，而不是摆一枚按了没反应的按钮
      // （与提示词页「被引用的预设点得动但删不掉」同一条口径 —— 禁用按钮连 title 都不弹）。
      const dialogFallback = function () {
        return React.createElement('div', { className: 'dsm-empty' }, t('compat.dialog.empty'))
      }
      const auditDialog = compatDialogOpen === 'audit'
        ? compatDialog('audit', t('compat.audit'), [
          // 说明 ≤1 行（REDESIGN §7）；512KB 清理机制那句全文进悬浮。
          React.createElement('p', { key: 'hint', className: 'dsm-help', title: t('compat.audit.hint.full') }, t('compat.audit.hint')),
          auditContent ? React.cloneElement(auditContent, { key: 'body' }) : dialogFallback(),
        ], true)
        : null
      const snapshotDialog = compatDialogOpen === 'snapshot'
        ? compatDialog('snapshot', t('snapshot.title'), [
          React.createElement('p', { key: 'hint', className: 'dsm-help' }, t('snapshot.hint')),
          snapshotContent ? React.cloneElement(snapshotContent, { key: 'body' }) : dialogFallback(),
        ])
        : null
      const liveDialog = compatDialogOpen === 'live'
        ? compatDialog('live', t('compat.live.title'), liveContent
          ? React.cloneElement(liveContent, { key: 'body' })
          : [dialogFallback()])
        : null

      return React.createElement('div', { className: 'dsm-section dsm-compat' },
        // 页头一行化（REDESIGN §3 + §6 特例 §9-1）：本页没有统计可内联，描述占统计的位置；
        // 四个诊断工具钮保持可见、quiet 弱化（§9-1：诊断工具页，使用者为维护者本人）。
        React.createElement(PageHead, {
          title: t('compat.title'),
          desc: t('compat.desc'),
          actions: [
            React.createElement('button', {
              key: 'refresh',
              type: 'button',
              className: 'dsm-btn dsm-btn-quiet',
              disabled: busy,
              title: t('compat.refresh.title'),
              onClick: refreshAll,
            }, t('compat.refresh')),
            compatDialogButton('audit', t('compat.audit')),
            compatDialogButton('snapshot', t('snapshot.title')),
            compatDialogButton('live', t('compat.live.title')),
            React.createElement('button', {
              key: 'backups',
              type: 'button',
              className: 'dsm-btn dsm-btn-quiet',
              disabled: busy,
              // 份数直接写进按钮文字：它是"要不要清理"的决策依据，只藏在 tooltip 里等于没有
              // （触屏上没有 hover）。体积放不进按钮，留在 title 里补一份。
              title: backups && backups.total
                ? t('compat.backups.btnTitle', { count: backups.total, size: backupSizeText(backups.totalSize || 0) })
                : t('compat.backups.btnHint'),
              onClick: openBackupClean,
            }, backups && backups.total ? t('compat.backups.btnCount', { count: backups.total }) : t('compat.backups.btn')),
            // 侧栏入口的开关：放在诊断工具后面，它改的是本插件自己的入口，与上面三块"看数据"
            // 不是一类（用户 2026-10-18 要求摆在兼容页这一排）。
            React.createElement('button', {
              key: 'sidebar-entry',
              type: 'button',
              className: 'dsm-btn dsm-btn-quiet',
              disabled: sidebarEntry.busy === true,
              title: t(sidebarEntry.enabled === false ? 'compat.sidebar.showHint' : 'compat.sidebar.hideHint'),
              onClick: toggleSidebarEntry,
            }, t(sidebarEntry.enabled === false ? 'compat.sidebar.show' : 'compat.sidebar.hide')),
          ],
        }),
        body,
        backupModal,
        tokenModalEl,
        toolPresetModal,
        auditDialog,
        snapshotDialog,
        liveDialog)
    }
