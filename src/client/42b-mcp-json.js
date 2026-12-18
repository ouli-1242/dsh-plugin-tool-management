    // MCP JSON 导入 / 导出弹窗（格式模型在 21e-mcp-json-model.js）。


    function McpJsonImportModal(props) {
      var t = props.t
      // 打开时框子是空的（用户 2026-10-15 回退上一版的"预填模板"：预填让人以为已经填好了，
      // 而且大多数人是要粘贴自己那份，不是改这份示例）。模板只留在 placeholder 里 ——
      // 空框显示它，一敲字就没了，两处内容同源（MCP_IMPORT_TEMPLATE）。
      var ts = react.useState(''); var text = ts[0], setText = ts[1]
      // 解析走防抖值：整份 JSON 在每次按键上都重解析没有意义。
      var dq = useDebouncedValue(text)
      var bs = react.useState(false); var busy = bs[0], setBusy = bs[1]
      var rs = react.useState(null); var result = rs[0], setResult = rs[1]
      var cs = react.useState('skip'); var conflict = cs[0], setConflict = cs[1]
      var os = react.useState({}); var off = os[0], setOff = os[1]
      var fileRef = react.useRef(null)
      // 预览结果。JSON 那条路在浏览器里同步算完；补丁片段（YAML）得问宿主，所以这份是
      // effect 的产物 —— 换文本时先落一个 parsing 占位，回来再覆盖（alive 挡旧请求的迟到响应）。
      var vs = react.useState(null); var converted = vs[0], setConverted = vs[1]
      react.useEffect(function () {
        var raw = String(dq || '').trim()
        if (!raw) { setConverted(null); return }
        var fromJson = convertMcpJsonToRows(raw)
        if (fromJson) { setConverted(fromJson); return }
        var alive = true
        setConverted({ ok: false, code: 'parsing' })
        apiCall('mcpm-parse-patch', { text: raw }).then(function (res) {
          if (!alive) return
          if (!res || !res.ok) { setConverted({ ok: false, code: 'parse', error: (res && res.error) || '' }); return }
          var patchRows = mcpRowsFromPairs(patchEntriesToPairs(res.rows))
          // 读通了却一条 MCP 也没有（整份文件只有别的 loader）→ 交给「没有条目」那一句。
          if (patchRows.length) setConverted({ ok: true, rows: patchRows })
          else if (looksLikePatchText(raw)) setConverted({ ok: true, rows: [] })
          else setConverted({ ok: false, code: 'shape' })
        }).catch(function (e) { if (alive) setConverted({ ok: false, code: 'parse', error: errMsg(e) }) })
        return function () { alive = false }
      }, [dq])
      var rows = converted && converted.ok ? converted.rows : []
      var chosen = rows.filter(function (r) { return !r.fatal && off[r.key] !== true })
      /** 与现有配置的重名判定：名字或 id 任一命中就算冲突（服务端两张表都查）。 */
      function conflictOf(row) {
        var names = props.existingNames || [], ids = props.existingIds || []
        var hit = names.indexOf(row.serverName) >= 0 || ids.indexOf(row.id) >= 0
        if (!hit) return ''
        return conflict === 'overwrite' ? 'overwrite' : 'skip'
      }
      function toggle(key) { var next = Object.assign({}, off); next[key] = !next[key]; setOff(next) }
      function onPickFile(files) {
        var f = files && files[0]
        if (!f) return
        f.text().then(function (s) { setText(String(s)) }).catch(function (e) { setResult({ ok: false, text: errMsg(e) }) })
      }
      function submit() {
        if (!chosen.length) { setResult({ ok: false, text: t('mcp.importJson.none') }); return }
        setBusy(true); setResult(null)
        var args = { json: JSON.stringify({ rows: chosen.map(function (r) { return r.payload }) }) }
        if (conflict === 'overwrite') args.conflict = 'overwrite'
        apiCall('mcpm-import', args).then(function (res) {
          setBusy(false)
          if (!res || !res.ok) { setResult({ ok: false, text: (res && res.error) || t('mcp.msg.failed') }); return }
          setResult({
            ok: true,
            text: t('mcp.importJson.result', {
              added: (res.added || []).length,
              overwritten: (res.overwritten || []).length,
              skipped: (res.skipped || []).length,
            }),
            skipped: res.skipped || [],
            warning: res.warning || '',
          })
          if (props.onDone) props.onDone(res)
        }).catch(function (e) { setBusy(false); setResult({ ok: false, text: errMsg(e) }) })
      }

      var preview = !converted ? null
        : converted.code === 'parsing' ? h('div', { className: 'dsm-help' }, t('mcp.importJson.parsing'))
        : !converted.ok ? h('div', { className: 'dsm-feedback dsm-error', role: 'alert' },
            converted.code === 'parse' ? t('mcp.importJson.parseError', { error: converted.error }) : t('mcp.importJson.parseError.shape'))
        : !rows.length ? h('div', { className: 'dsm-empty' }, t('mcp.importJson.empty'))
        : h(react.Fragment, null,
            rows.length > 20 ? h('div', { className: 'dsm-help' }, t('mcp.importJson.bigBatch', { count: rows.length })) : null,
            // 预览表头整行删除（用户 2026-10-15）：「服务名与连接参数」「状态」两个
            // 表头 label 是给三列网格看的，删掉后每行自带 transport 标签与端点，
            // 信息不丢；勾选框随之改为随行内容垂直居中（.dsm-imp-row align-items:center）。
            h('div', { className: 'dsm-imp-list' }, rows.map(function (r) {
              var cf = conflictOf(r)
              var endpoint = r.transport === 'stdio' ? [r.command].concat(r.args).join(' ') : r.url
              return h('div', { key: r.key, className: 'dsm-imp-row' + (r.fatal ? ' dsm-imp-bad' : '') },
                h(RowCheck, { checked: !r.fatal && off[r.key] !== true, disabled: !!r.fatal, label: r.serverName, onChange: function () { toggle(r.key) } }),
                h('div', { className: 'dsm-imp-main' },
                  h('div', { className: 'dsm-imp-name' },
                    r.serverName,
                    r.transport ? h('span', { className: 'dsm-tag' }, r.transport) : null,
                    r.disabled ? h('span', { className: 'dsm-tag dsm-tag-off' }, t('mcp.importJson.disabled')) : null),
                  endpoint ? h('div', { className: 'dsm-imp-endpoint' }, endpoint) : null,
                  r.originalName && r.originalName !== r.serverName ? h('div', { className: 'dsm-imp-sub' }, t('mcp.importJson.original', { name: r.originalName })) : null,
                  r.fatal ? h('div', { className: 'dsm-imp-err' }, t('mcp.importJson.err.' + r.fatal)) : null,
                  r.notices.map(function (n) { return h('div', { key: n.code, className: 'dsm-imp-note' }, t('mcp.importJson.' + n.code, n.params || {})) })),
                h('div', { className: 'dsm-imp-meta' },
                  cf ? h('span', { className: 'dsm-tag' + (cf === 'skip' ? ' dsm-tag-off' : '') }, t('mcp.importJson.will.' + cf)) : null,
                  r.secretCount ? h('span', { className: 'dsm-tag' }, t('mcp.importJson.preview.secret', { count: r.secretCount })) : null))
            })),
            // 冲突处理上移到预览之前（见 dsm-imp-conflict），页脚只剩计数。
            h('div', { className: 'dsm-imp-foot' },
              h('span', { className: 'dsm-imp-count' }, t('mcp.importJson.chosen', { count: chosen.length }))))

      return h(Modal, { t: t, className: 'dsm-modal-lg', title: t('mcp.importJson.title'), closeLabel: t('btn.close'), onClose: props.onClose },
        h('div', { className: 'dsm-form' },
          h('p', { className: 'dsm-help' }, t('mcp.importJson.hint')),
          h('textarea', {
            className: 'dsm-control dsm-textarea-md', rows: 14, value: text, spellCheck: false,
            placeholder: MCP_IMPORT_TEMPLATE, onChange: function (e) { setText(e.target.value) },
          }),
          h('div', { className: 'dsm-upload-choices' },
            h('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: busy, onClick: function () { if (fileRef.current) fileRef.current.click() } }, t('btn.file.pick')),
            h('span', { className: 'dsm-upload-divider' }, t('mcp.importJson.orPaste')),
            h('input', { ref: fileRef, type: 'file', accept: '.json,.yml,.yaml,.txt', className: 'dsm-hidden-input', onChange: function (e) { onPickFile(e.target.files); e.target.value = '' } })),
          // 重名处理（用户 2026-10-15 两连）：从预览底部上移到预览之前 —— 埋在列表
          // 脚下的二选一，导入前根本看不见；radio 换成「提示词类型」同款分段控件 ——
          // 排他二选一的正解控件，恒有一颗按下，没有「都不选」这一态。
          rows.length ? h('div', { className: 'dsm-imp-conflict' },
            // 「重名时」文字 label 删除（用户 2026-10-15）：两颗互斥按钮自己说清
            // 「跳过 / 覆盖」，前置标签是废话；可访问性由 aria-label 承担。
            h('div', { className: 'dsm-form-seg', role: 'group', 'aria-label': t('mcp.importJson.conflict.label') },
              h('button', { key: 'skip', type: 'button', 'aria-pressed': conflict === 'skip' ? 'true' : 'false', onClick: function () { setConflict('skip') } }, t('mcp.importJson.conflict.skip')),
              h('button', { key: 'ov', type: 'button', 'aria-pressed': conflict === 'overwrite' ? 'true' : 'false', onClick: function () { setConflict('overwrite') } }, t('mcp.importJson.conflict.overwrite')))) : null,
          rows.some(function (r) { return r.secretCount > 0 }) ? h(Notice, { kind: 'warn', text: t('mcp.importJson.secretHint') }) : null,
          preview,
          result ? h('div', { className: 'dsm-feedback' + (result.ok ? (result.warning ? ' dsm-warning' : '') : ' dsm-error'), role: 'status' },
            h('div', null, result.text),
            result.skipped && result.skipped.length ? h('div', { className: 'dsm-imp-note' }, t('mcp.importJson.skipped', { items: result.skipped.map(function (s) { return s.id + '：' + s.reason }).join('；') })) : null,
            result.warning ? h('div', { className: 'dsm-imp-note' }, result.warning) : null) : null),
        h('div', { className: 'dsm-modal-actions' },
          h('button', { type: 'button', className: 'dsm-btn', disabled: busy || !chosen.length, onClick: submit }, busy ? t('mcp.importJson.busy') : t('mcp.importJson.submit', { count: chosen.length }))))
    }

    function McpJsonExportModal(props) {
      var t = props.t
      var ls = react.useState(true); var loading = ls[0], setLoading = ls[1]
      var es = react.useState(null); var err = es[0], setError = es[1]
      var js = react.useState(''); var json = js[0], setJson = js[1]
      var ss = react.useState(null); var savedTo = ss[0], setSavedTo = ss[1]
      var cs = react.useState(false); var copied = cs[0], setCopied = cs[1]
      // 导出目录（用户 2026-10-12：「mcp 的导出缺少选择导出目录」）：此前这一档只能落到
      // `~/.dsh/tool-management/mcp-export.json`，界面没有任何可改的出口。初值取共享的
      // defaultIoDir()（20 片），与其余四个导出弹窗同一个默认目录。
      var ds = react.useState(defaultIoDir()); var dir = ds[0], setDir = ds[1]
      var bs = react.useState(false); var busy = bs[0], setBusy = bs[1]
      var ps = react.useState(false); var picking = ps[0], setPicking = ps[1]
      // 打开时**只取 JSON 做预览**（dryRun），不落盘 —— 落盘由用户点「导出到目录」触发。
      // 不开弹窗就写文件是副作用，其余四个导出弹窗都是"点了才写"。
      react.useEffect(function () {
        var alive = true
        apiCall('mcpm-export', { dryRun: true }).then(function (res) {
          if (!alive) return
          if (res && res.ok) { setJson(res.json || ''); setSavedTo(null) }
          else setError((res && res.error) || t('mcp.exportJson.failed'))
        }).catch(function (e) { if (alive) setError(errMsg(e)) }).then(function () { if (alive) setLoading(false) })
        return function () { alive = false }
      }, [])
      function doExport() {
        var target = String(dir || '').trim()
        if (!target) return
        setBusy(true); setError(null)
        apiCall('mcpm-export', { outDir: target }).then(function (res) {
          setBusy(false)
          if (!res || !res.ok) { setError((res && res.error) || t('mcp.exportJson.failed')); return }
          setJson(res.json || '')
          // 服务端写失败是 non-fatal（不抛），此时 savedTo 为 null —— 要如实说出来，
          // 否则界面会显示"已导出到 …"，而磁盘上什么都没有。
          if (res.savedTo) setSavedTo(res.savedTo)
          else setError(t('mcp.exportJson.writeFailed'))
        }).catch(function (e) { setBusy(false); setError(errMsg(e)) })
      }
      function copy() {
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(json).then(function () {
              setCopied(true)
              setTimeout(function () { setCopied(false) }, 1500)
            })
          }
        } catch (e) { /* 剪贴板不可用就算了：下面的文本仍可手动选中复制 */ }
      }
      return h(Modal, { t: t, className: 'dsm-modal-lg', title: t('mcp.exportJson.title'), closeLabel: t('btn.close'), onClose: props.onClose },
        h('div', { className: 'dsm-form' },
          h(Notice, { kind: 'warn', text: t('mcp.exportJson.warn') }),
          h('div', { className: 'dsm-field' },
            h('span', { className: 'dsm-label' }, t('export.outDir')),
            h('div', { className: 'dsm-dir-row' },
              h('input', { className: 'dsm-control', value: dir, placeholder: defaultIoDir(), disabled: busy, onChange: function (e) { setDir(e.target.value) } }),
              h('button', { type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: busy, onClick: function () { requestHostDirectory(setDir, function () { setPicking(true) }) } }, t('btn.openDir')))),
          loading ? h('div', { className: 'dsm-empty' }, t('mcp.exportJson.loading')) : null,
          err ? h('div', { className: 'dsm-feedback dsm-error', role: 'alert' }, err) : null,
          !loading && json ? h(react.Fragment, null,
            h('pre', { className: 'dsm-code' }, json),
            savedTo ? h('div', { className: 'dsm-help' }, t('mcp.exportJson.savedTo', { path: savedTo })) : null,
          ) : null),
        h('div', { className: 'dsm-modal-actions' },
          h('button', { type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: loading || busy || !json || !String(dir || '').trim(), onClick: doExport }, busy ? t('mcp.exportJson.exporting') : t('mcp.exportJson.exportBtn')),
          h('button', { type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: loading || !!err || !json, onClick: copy }, copied ? t('mcp.exportJson.copied') : t('mcp.exportJson.copy'))),
        picking ? h(DirPickerModal, { t: t, key: 'mcp-export-dir', title: t('export.pickDir'), initial: String(dir || ''), closeLabel: t('btn.close'), onClose: function () { setPicking(false) }, onPick: function (p) { setDir(p); setPicking(false) } }) : null)
    }
