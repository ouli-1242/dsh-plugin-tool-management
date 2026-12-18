// MemoryPage 续片：自主记忆的设置、复习与笔记风格。
          var evsStyle = React.useState({ busy: false, mode: '', id: '', name: '', guide: '', error: '' })
          var evoStyle = evsStyle[0], setEvoStyle = evsStyle[1]

          function evoCustomStyles() {
            return (evo.settings && evo.settings.customNoteStyles) || []
          }

          function evoCustomStyle(id) {
            var hit = evoCustomStyles().filter(function (s) { return s.id === id })
            return hit.length > 0 ? hit[0] : null
          }

          function evoStyleCustomId(style) {
            var s = String(style || '')
            return s.indexOf('custom:') === 0 ? s.slice('custom:'.length) : ''
          }

          /**
           * 名称的显示宽度与宽字符数：汉字 / 全角 / emoji 算 2，其余算 1。
           * 上限 16 = 8 个汉字 = 16 个字母。口径与服务端 config.ts 的 truncateStyleName 一致。
           */
          function evoNameMetrics(value) {
            var chars = Array.from(String(value || ''))
            var width = 0
            var wide = 0
            for (var i = 0; i < chars.length; i++) {
              var code = chars[i].codePointAt(0)
              var w = (
                (code >= 0x1100 && code <= 0x115f) ||
                code === 0x2329 || code === 0x232a ||
                (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
                (code >= 0xac00 && code <= 0xd7a3) ||
                (code >= 0xf900 && code <= 0xfaff) ||
                (code >= 0xfe10 && code <= 0xfe19) ||
                (code >= 0xfe30 && code <= 0xfe6f) ||
                (code >= 0xff00 && code <= 0xff60) ||
                (code >= 0xffe0 && code <= 0xffe6) ||
                (code >= 0x1f300 && code <= 0x1f64f) ||
                (code >= 0x1f900 && code <= 0x1f9ff) ||
                (code >= 0x20000 && code <= 0x3fffd)
              ) ? 2 : 1
              width += w
              if (w === 2) wide += 1
            }
            return { width: width, wide: wide }
          }

          function evoStyleSet(patch) {
            setEvoStyle(function (cur) { return Object.assign({}, cur, patch) })
          }

          /** 选预设 / 已保存的自定义档：即时保存。自定义档同时打开编辑表单。 */
          function selectNoteStyle(style) {
            var customId = evoStyleCustomId(style)
            var hit = customId === '' ? null : evoCustomStyle(customId)
            evoStyleSet({
              busy: true, error: '',
              mode: hit ? 'edit' : '',
              id: hit ? hit.id : '',
              name: hit ? hit.name : '',
              guide: hit ? hit.guide : '',
            })
            apiCall('evolution-settings', { set: true, settings: { noteStyle: style } }).then(function (res) {
              if (res && res.ok !== false) {
                setResult({ ok: true, text: t('evo.style.saved') })
                refreshEvolution()
                evoStyleSet({ busy: false })
              } else {
                setResult({ ok: false, text: translateError(t, res) })
                evoStyleSet({ busy: false })
              }
            }).catch(function (e) {
              setResult({ ok: false, text: errMsg(e) })
              evoStyleSet({ busy: false })
            })
          }

          function openNewNoteStyle() {
            if (evoCustomStyles().length >= 3) {
              evoStyleSet({ busy: false, mode: '', error: t('evo.style.err.limit') })
              return
            }
            evoStyleSet({ busy: false, mode: 'new', id: '', name: '', guide: '', error: '' })
          }

          function closeNoteStyleForm() {
            evoStyleSet({ busy: false, mode: '', id: '', name: '', guide: '', error: '' })
          }

          /** 新建 / 编辑自定义档：校验通过才写，写成功后选中它。 */
          function saveCustomNoteStyle() {
            var mode = evoStyle.mode
            if (mode !== 'new' && mode !== 'edit') return
            var name = String(evoStyle.name || '').trim()
            var guide = String(evoStyle.guide || '').trim().slice(0, 200)
            var nameMetrics = evoNameMetrics(name)
            if (nameMetrics.width < 1 || nameMetrics.width > 16 || nameMetrics.wide > 8) {
              evoStyleSet({ error: t('evo.style.err.name') })
              return
            }
            if (guide === '') {
              evoStyleSet({ error: t('evo.style.err.content') })
              return
            }
            var styles = evoCustomStyles().slice()
            var id = mode === 'edit' ? evoStyle.id : ''
            if (styles.some(function (s) { return s.name === name && s.id !== id })) {
              evoStyleSet({ error: t('evo.style.err.duplicate') })
              return
            }
            if (mode === 'new') {
              if (styles.length >= 3) {
                evoStyleSet({ error: t('evo.style.err.limit') })
                return
              }
              id = 'c' + Date.now().toString(36)
              styles.push({ id: id, name: name, guide: guide })
            } else {
              var hit = false
              styles = styles.map(function (s) {
                if (s.id !== id) return s
                hit = true
                return { id: id, name: name, guide: guide }
              })
              if (!hit) {
                closeNoteStyleForm()
                return
              }
            }
            evoStyleSet({ busy: true, error: '' })
            apiCall('evolution-settings', {
              set: true,
              settings: { customNoteStyles: styles, noteStyle: 'custom:' + id },
            }).then(function (res) {
              if (res && res.ok !== false) {
                setResult({ ok: true, text: t('evo.style.saved') })
                refreshEvolution()
                evoStyleSet({ busy: false, mode: 'edit', id: id, name: name, guide: guide })
              } else {
                setResult({ ok: false, text: translateError(t, res) })
                evoStyleSet({ busy: false })
              }
            }).catch(function (e) {
              setResult({ ok: false, text: errMsg(e) })
              evoStyleSet({ busy: false })
            })
          }

          /** 删除自定义档；删的是当前选中档时回到默认档。 */
          function deleteCustomNoteStyle() {
            if (evoStyle.mode !== 'edit') return
            var id = evoStyle.id
            var styles = evoCustomStyles().filter(function (s) { return s.id !== id })
            var settings = { customNoteStyles: styles }
            if ((evo.settings && evo.settings.noteStyle) === 'custom:' + id) settings.noteStyle = 'default'
            evoStyleSet({ busy: true, error: '' })
            apiCall('evolution-settings', { set: true, settings: settings }).then(function (res) {
              if (res && res.ok !== false) {
                setResult({ ok: true, text: t('evo.style.deleted') })
                closeNoteStyleForm()
                refreshEvolution()
              } else {
                setResult({ ok: false, text: translateError(t, res) })
                evoStyleSet({ busy: false })
              }
            }).catch(function (e) {
              setResult({ ok: false, text: errMsg(e) })
              evoStyleSet({ busy: false })
            })
          }

          /** 笔记风格：预设 + 已保存的自定义档 + 「自定义」新建入口。 */
          function renderEvolutionStyle() {
            var s = (evo.settings && evo.settings.noteStyle) || 'default'
            var customStyles = evoCustomStyles()
            var builtins = [
              ['default', 'evo.style.default'],
              ['detailed', 'evo.style.detailed'],
              ['minimal', 'evo.style.minimal'],
            ]
            var chip = function (key, label, pressed, onClick) {
              return React.createElement('button', {
                key: key, type: 'button', 'aria-pressed': pressed,
                disabled: evoStyle.busy, onClick: onClick,
              }, label)
            }
            var chips = builtins.map(function (o) {
              return chip(o[0], t(o[1]), s === o[0], function () { selectNoteStyle(o[0]) })
            }).concat(customStyles.map(function (cs) {
              var id = 'custom:' + cs.id
              return chip(id, cs.name, s === id, function () { selectNoteStyle(id) })
            }))
            chips.push(React.createElement('button', {
              key: 'custom-new', type: 'button',
              className: 'dsm-evo-style-add',
              disabled: evoStyle.busy || customStyles.length >= 3,
              title: customStyles.length >= 3 ? t('evo.style.err.limit') : '',
              onClick: openNewNoteStyle,
            }, t('evo.style.custom')))
            var formOpen = evoStyle.mode === 'new' || evoStyle.mode === 'edit'
            return React.createElement('div', { className: 'dsm-evo-style' },
              React.createElement('div', { className: 'dsm-form-seg', role: 'group' }, chips),
              formOpen
                ? React.createElement('div', { className: 'dsm-evo-style-custom' },
                    React.createElement('div', { className: 'dsm-evo-style-row' },
                      React.createElement('input', {
                        className: 'dsm-control dsm-evo-style-name', type: 'text', maxLength: 32,
                        size: Math.max(8, Math.min(16, evoNameMetrics(evoStyle.name).width)),
                        placeholder: t('evo.style.name.placeholder'),
                        'aria-label': t('evo.style.name.placeholder'),
                        value: evoStyle.name,
                        disabled: evoStyle.busy,
                        onChange: function (e) { evoStyleSet({ name: e.target.value, error: '' }) },
                      }),
                      React.createElement('input', {
                        className: 'dsm-control dsm-evo-style-guide', type: 'text', maxLength: 200,
                        placeholder: t('evo.style.custom.hint'),
                        'aria-label': t('evo.style.custom.hint'),
                        value: evoStyle.guide,
                        disabled: evoStyle.busy,
                        onChange: function (e) { evoStyleSet({ guide: e.target.value, error: '' }) },
                      })),
                    React.createElement('div', { className: 'dsm-evo-style-actions' },
                      React.createElement('button', {
                        type: 'button', className: 'dsm-btn dsm-btn-quiet',
                        disabled: evoStyle.busy, onClick: saveCustomNoteStyle,
                      }, t('evo.style.save')),
                      evoStyle.mode === 'edit'
                        ? React.createElement('button', {
                            type: 'button', className: 'dsm-btn dsm-btn-quiet',
                            disabled: evoStyle.busy, onClick: deleteCustomNoteStyle,
                          }, t('evo.style.delete'))
                        : null,
                      React.createElement('button', {
                        type: 'button', className: 'dsm-btn dsm-btn-quiet',
                        disabled: evoStyle.busy, onClick: closeNoteStyleForm,
                      }, t('evo.style.cancel'))))
                : null,
              evoStyle.error ? React.createElement('p', { className: 'dsm-evo-style-error' }, evoStyle.error) : null)
          }

          /**
           * 一行开关：左标题，右控件固定列；三颗开关共用同一条对齐线。
           *
           * 只有一行标题、没有说明：开关名（全局自主记忆 / 工作区自主记忆 / 自动确认）
           * 已经把范围与后果说清，补一句「所有项目都生效」只是重复（用户 2026-11-11）。
           */
          function renderEvolutionSwitchRow(o) {
            return React.createElement('div', { className: 'dsm-evo-row' + (o.sep ? ' dsm-evo-row-sep' : '') },
              React.createElement('div', { className: 'dsm-evo-row-main' },
                React.createElement('span', { className: 'dsm-label' }, o.label),
                // 说明行只给「标题说不完后果」的开关用（目前只有「只学不用」）。
                // 其余三个开关名已经把范围与后果说清，加一句只是重复。
                o.help ? React.createElement('span', { className: 'dsm-help' }, o.help) : null),
              React.createElement('div', { className: 'dsm-evo-row-control' },
                React.createElement(Switch, {
                  on: o.on,
                  disabled: o.disabled,
                  label: o.label,
                  onClick: o.onClick,
                })))
          }

          /**
           * 学习频率里的一个数字框。空框 + placeholder = 当前值，失焦 / 回车提交。
           * 用 text + inputMode 而不是 number：小框里不需要步进箭头。
           */
          function renderEvolutionRateInput(o) {
            var raw = evoRateEdits[o.key]
            return React.createElement('input', {
              className: 'dsm-control dsm-cap-input', type: 'text', inputMode: 'numeric',
              value: raw === undefined ? '' : raw,
              placeholder: String(o.placeholder),
              disabled: o.disabled,
              'aria-label': o.label,
              onChange: function (e) {
                var next = Object.assign({}, evoRateEdits)
                next[o.key] = e.target.value
                setEvoRateEdits(next)
              },
              onBlur: function () { commitEvolutionRate(o.key) },
              onKeyDown: function (e) { if (e.key === 'Enter') { e.preventDefault(); commitEvolutionRate(o.key) } },
            })
          }

          /**
           * 复习模型：**下拉框**（首项「跟随当前会话」= 空值）。
           *
           * 原来是自由文本框，要用户自己打 `provider/model` —— 打错不会报错，只会在后台复习时
           * 静默失败，用户看不出原因。改成从宿主 `listProviders()` × `listModels()` 列出的
           * 真实模型里挑，选不到就说明没有可选模型。
           *
           * 取不到清单（老宿主 / llm 服务缺席）时退回原来的文本框：降级方向是「还能用」。
           */
          function renderEvolutionModelInput(o) {
            var current = String(o.value || '')
            // 清单还没到 / 空 → 退回文本框。不显示空下拉：那看起来像坏了。
            if (!evoModelsReady || evoModels.length === 0) {
              var raw = evoRateEdits.model
              return React.createElement('input', {
                className: 'dsm-control dsm-cap-input dsm-evo-model-input', type: 'text',
                value: raw === undefined ? current : raw,
                placeholder: t('evo.review.model.placeholder'),
                disabled: o.disabled,
                'aria-label': t('evo.review.model.label'),
                onChange: function (e) {
                  var next = Object.assign({}, evoRateEdits)
                  next.model = e.target.value
                  setEvoRateEdits(next)
                },
                onBlur: function () { commitEvolutionModel() },
                onKeyDown: function (e) { if (e.key === 'Enter') { e.preventDefault(); commitEvolutionModel() } },
              })
            }
            // 选项：首项是「跟随当前会话」（空串），其余按 `provider/model` 拼值。
            //
            // 选项文字**只放模型名**，完整路由进 `title`（悬停可见）。原来的 `名字 (路由)`
            // 形状会把每一行撑到 60+ 字符 —— 菜单宽度跟着触发器走，于是每项折成两三行。
            // 而同一模型名会在不同 provider 下重复（`deepseek-official` / `deepseek-account`），
            // 光看名字分不出来，所以重名时补一个 provider 短名。
            var nameCount = {}
            evoModels.forEach(function (m) { nameCount[m.name] = (nameCount[m.name] || 0) + 1 })
            var opts = [{ value: '', label: t('evo.review.model.follow') }]
            evoModels.forEach(function (m) {
              var v = m.provider + '/' + m.id
              var short = m.provider.indexOf('deepseek-') === 0 ? m.provider.slice('deepseek-'.length) : m.provider
              var label = nameCount[m.name] > 1 ? m.name + ' · ' + short : m.name
              opts.push({ value: v, label: label, title: v })
            })
            // 已保存的值不在清单里（模型被下线 / 换过配置）：补一项，否则下拉会显示成首项，
            // 用户以为设置丢了 —— 实际存的是这个值，只是当前列不出来。
            if (current !== '' && !opts.some(function (x) { return x.value === current })) {
              opts.push({ value: current, label: current + ' · ' + t('evo.review.model.missing') })
            }
            return React.createElement(SourceSelect, {
              options: opts,
              value: current,
              ariaLabel: t('evo.review.model.label'),
              disabled: o.disabled,
              // 菜单至少 380px：触发器只有 260px，而模型名普遍 25–40 字符。
              // 菜单宽度默认跟触发器对齐（`max(box.width, menuMinWidth)`），不抬下限就会折行。
              menuMinWidth: 380,
              onChange: function (v) { commitEvolutionModelValue(v) },
            })
          }
          /** 下拉框直接提交（没有「失焦才提交」这回事：选中即生效）。 */
          function commitEvolutionModelValue(value) {
            var current = (evo.settings && typeof evo.settings.model === 'string') ? evo.settings.model : ''
            if (value === current) return
            setEvoBusy(true)
            apiCall('evolution-settings', { set: true, settings: { model: value } }).then(function (res) {
              setEvoBusy(false)
              if (res && res.ok !== false) {
                setResult({ ok: true, text: t('evo.saved') })
                refreshEvolution()
              } else setResult({ ok: false, text: translateError(t, res) })
            }).catch(function (e) { setEvoBusy(false); setResult({ ok: false, text: errMsg(e) }) })
          }

          /** 提交复习模型：空串是合法值（跟随会话），所以不能复用数字那条的 null 归一。 */
          function commitEvolutionModel() {
            var raw = evoRateEdits.model
            if (raw === undefined) return
            var nextEdits = Object.assign({}, evoRateEdits)
            delete nextEdits.model
            setEvoRateEdits(nextEdits)
            var value = String(raw).trim()
            var current = (evo.settings && typeof evo.settings.model === 'string') ? evo.settings.model : ''
            if (value === current) return
            // 半截路由（`provider/` 或 `/model`）存下去不会报错，但 `routeOf` 会把它当**裸 model**
            // 整个当模型名用，于是复习静默拿不到路由 —— 用户看不出是自己写错了。
            // 这里只挡这一个明确的形状，不去猜模型 id 是否存在（那要联网查目录）。
            // 判据必须先排除空串：`lastIndexOf('/')` 与 `length - 1` 在空串上都是 -1，
            // 只写后半句会把「清空输入框 = 回到跟随会话」误判成格式错误 —— 那恰恰是这个
            // 框最常见的用法。
            if (value !== '' && (value.indexOf('/') === 0 || value.lastIndexOf('/') === value.length - 1)) {
              setResult({ ok: false, text: t('evo.review.model.badFormat') })
              return
            }
            setEvoBusy(true)
            apiCall('evolution-settings', { set: true, settings: { model: value } }).then(function (res) {
              setEvoBusy(false)
              if (res && res.ok !== false) {
                setResult({ ok: true, text: t('evo.saved') })
                refreshEvolution()
              } else setResult({ ok: false, text: translateError(t, res) })
            }).catch(function (e) { setEvoBusy(false); setResult({ ok: false, text: errMsg(e) }) })
          }

          /**
           * 学习频率：一句话里两个可填框 —— 「每 [10] 分钟最多产生 [5] 条记忆」。
           * 全局 / 工作区共用这一份设置，两层各自计数。
           */
          function renderEvolutionRate(o) {
            return React.createElement('div', { className: 'dsm-caps-row' },
              React.createElement('div', { className: 'dsm-cap-field' },
                React.createElement('span', { className: 'dsm-cap-label' }, t('evo.rate.every')),
                renderEvolutionRateInput({
                  key: 'learnWindowMinutes', placeholder: o.minutes,
                  label: t('evo.rate.window'), disabled: o.disabled,
                }),
                React.createElement('span', { className: 'dsm-cap-unit' }, t('evo.rate.minutes')),
                renderEvolutionRateInput({
                  key: 'maxLearnsPerWindow', placeholder: o.notes,
                  label: t('evo.rate.count'), disabled: o.disabled,
                }),
                React.createElement('span', { className: 'dsm-cap-unit' }, t('evo.rate.notes'))))
          }

          /** 草案里的 id → 用户看得懂的名称；找不到（已归档 / 已删）才退回 id。 */
          function evoNameById(id) {
            var hit = (evo.entries || []).find(function (x) { return x.id === id })
            return hit ? evolutionNameOf(hit) : String(id || '')
          }

          /**
           * 整理结果：始终占一块位置。
           *
           * 没点过 → 一句范围提示；点过没草案 → 报扫描条数；有草案 → 逐条「应用」。
           * 只飘一句「无需整理」会让用户以为按钮没生效。
           */
          function renderEvolutionOrganize() {
            if (!evoOrg) return React.createElement('p', { className: 'dsm-help' }, t('evo.organize.hint'))
            if (evoOrg.busy) return React.createElement('p', { className: 'dsm-help' }, t('evo.organize.scanning'))
            if (evoOrg.error) return React.createElement(Notice, { kind: 'err', text: evoOrg.error })
            var drafts = evoOrg.drafts || []
            if (drafts.length === 0) {
              return React.createElement('p', { className: 'dsm-help' }, t('evo.organize.none', { scanned: Number(evoOrg.scanned) || 0 }))
            }
            return React.createElement('div', { className: 'dsm-evo-organize' },
              React.createElement('div', { className: 'dsm-evo-detail-key' }, t('evo.organize.title', { count: drafts.length })),
              drafts.map(function (d) {
                var names = (d.ids || []).map(evoNameById)
                var reason = String(d.reason || '')
                return React.createElement('div', { key: d.id, className: 'dsm-evo-draft' },
                  React.createElement('span', { className: 'dsm-tag' }, t('evo.organize.action.' + d.action)),
                  React.createElement('span', { className: 'dsm-evo-draft-name', title: names.join(' + ') }, names.join(' + ')),
                  React.createElement('button', {
                    type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: !!evoOrg.busy,
                    onClick: function () { applyOrganizeDraft(d) },
                  }, t('evo.organize.apply')),
                  reason !== '' ? React.createElement('span', { className: 'dsm-evo-draft-reason', title: reason }, reason) : null)
              }))
          }

          function renderEvolutionModal() {
            var st = evo.status
            var auto = (st && st.auto) || { entries: 0, active: 0, pending: 0 }
            var eff = (st && st.effective) || {}
            var overall = eff.enabled === true
            var globalOn = eff.learnGlobal === true
            var workspaceOn = eff.learnWorkspace === true
            var autoConfirm = eff.autoConfirm === true

            // 当前频率：`evolution-list` 回的设置已归一化，字段一定在；拿不到时按出厂值兜底。
            var rateMinutes = evo.settings && typeof evo.settings.learnWindowMinutes === 'number' ? evo.settings.learnWindowMinutes : 10
            var rateNotes = evo.settings && typeof evo.settings.maxLearnsPerWindow === 'number' ? evo.settings.maxLearnsPerWindow : 5
            // 复习成本两项：缺省值与 `DEFAULT_EVOLUTION_SETTINGS` 同源（3 / 空串 = 跟随会话）。
            var reviewLimit = evo.settings && typeof evo.settings.maxReviewsPerSession === 'number'
              ? evo.settings.maxReviewsPerSession : 3
            var reviewModel = (evo.settings && typeof evo.settings.model === 'string') ? evo.settings.model : ''
            var statText = t('evo.stat', {
              learned: auto.entries || 0,
              active: auto.active || 0,
              pending: auto.pending || 0,
            })
            // 待复核只在非零时追加：它表示"需要你做什么"，恒显示一个 0 只会让这行变长。
            var evoDue = Number(auto.reviewDue) || 0
            if (evoDue > 0) statText += t('evo.stat.reviewDue', { due: evoDue })
            // 索引读坏：条目可能整块为空，而用户看到的是"我明明学过几条"。这一句必须显式
            // 说清是读不到，不是没有 —— 否则他会以为自己的记忆丢了。
            if (auto.broken === true) statText += t('evo.stat.broken')
            return React.createElement(Modal, {
              key: 'evo', className: 'dsm-modal-evo', title: t('evo.title'),
              closeLabel: t('btn.close'), onClose: function () { setEvoOpen(false) },
            },
              React.createElement('div', { className: 'dsm-evo-modal' },
                // 学习范围：两层开关 + 自动确认。自动确认是「问不问」，用一条细线和「学不学」分开。
                React.createElement('div', { className: 'dsm-evo-section' },
                  React.createElement('div', { className: 'dsm-evo-section-title' }, t('evo.section.scope')),
                  React.createElement('div', { className: 'dsm-evo-switch-box' },
                    renderEvolutionSwitchRow({
                      label: t('evo.switch.global'),
                      on: globalOn,
                      disabled: evoBusy || (evo.loading && !st),
                      onClick: function () { setEvolutionLayer('global', !globalOn) },
                    }),
                    renderEvolutionSwitchRow({
                      label: t('evo.switch.workspace'),
                      on: workspaceOn,
                      disabled: evoBusy || (evo.loading && !st),
                      onClick: function () { setEvolutionLayer('workspace', !workspaceOn) },
                    }),
                    renderEvolutionSwitchRow({
                      sep: true,
                      label: t('evo.switch.autoConfirm'),
                      on: autoConfirm,
                      disabled: evoBusy || (evo.loading && !st) || !overall,
                      onClick: function () { setEvolutionAutoConfirm(!autoConfirm) },
                    }))),
                // 学习频率：全局 / 工作区共用一份设置；到量后拒绝新的 learn（合并 / 更新不受影响）。
                overall ? React.createElement('div', { className: 'dsm-evo-section' },
                  React.createElement('div', { className: 'dsm-evo-section-title' }, t('evo.rate.title')),
                  // 不再套 dsm-evo-box：`renderEvolutionRate` 里的 .dsm-caps-row 自己带边框，
                  // 再包一层就是两层框套在一起。
                  renderEvolutionRate({
                    minutes: rateMinutes, notes: rateNotes,
                    disabled: evoBusy || (evo.loading && !st),
                  })) : null,
                // 复习成本：**必须挂在这里，不能挂进后台复习那块**。那一块在队列接口拿不到时
                // 整段返回 null（它回答的是「后台在干什么」），设置是配置，不该跟着一起消失 ——
                // 否则队列一出错，用户连复习次数与模型都改不了。
                //
                // 每会话 24 小时窗口内的上限直接决定后台花多少钱；0 是合法值 = 这个会话一次都不复习。
                // 模型是下拉框：选项来自宿主的 `listProviders()` × `listModels()`，
                // 首项「跟随当前会话」= 空值。手打 provider/model 会静默写错一个不存在的
                // 模型名，而失败发生在后台复习时，用户看不到原因。
                overall ? React.createElement('div', { className: 'dsm-evo-section' },
                  React.createElement('div', { className: 'dsm-evo-section-title' }, t('evo.review.cost.title')),
                  React.createElement('div', { className: 'dsm-evo-box' },
                    React.createElement('div', { className: 'dsm-evo-review-limit' },
                      React.createElement('span', { className: 'dsm-cap-label' }, t('evo.review.limit.label')),
                      renderEvolutionRateInput({
                        key: 'maxReviewsPerSession',
                        placeholder: reviewLimit,
                        label: t('evo.review.limit.label'),
                        disabled: evoBusy || (evo.loading && !st),
                      }),
                      React.createElement('span', { className: 'dsm-cap-unit' }, t('evo.review.limit.unit'))),
                    React.createElement('div', { className: 'dsm-evo-review-limit' },
                      React.createElement('span', { className: 'dsm-cap-label' }, t('evo.review.model.label')),
                      renderEvolutionModelInput({ value: reviewModel, disabled: evoBusy || (evo.loading && !st) })))) : null,
                // 笔记风格：模型写新记忆的口吻（默认均衡——1–2 句，无表情和语气词）。
                overall ? React.createElement('div', { className: 'dsm-evo-section' },
                  React.createElement('div', { className: 'dsm-evo-section-title' }, t('evo.style')),
                  renderEvolutionStyle()) : null,
                // 学习记录 / 后台复习各成一段：标题在框外，内容在框里 —— 与上面三段
                // （学习范围 / 学习频率 / 笔记风格）同一版式，不再是「两张卡套在一起」。
                React.createElement('div', { className: 'dsm-evo-section' },
                  React.createElement('div', { className: 'dsm-evo-section-title' }, t('evo.section.records')),
                  React.createElement('div', { className: 'dsm-evo-box' },
                    React.createElement('div', { className: 'dsm-evo-records-head' },
                      React.createElement('span', { className: 'dsm-evo-records-stat' }, statText),
                      React.createElement('button', {
                        key: 'org', type: 'button', className: 'dsm-btn dsm-btn-quiet',
                        disabled: !!(evoOrg && evoOrg.busy) || auto.entries === 0, onClick: runOrganize,
                      }, evoOrg && evoOrg.busy ? t('evo.organize.scanning') : t('evo.organize'))),
                    renderEvolutionOrganize())),
                renderEvolutionReview(),
                evo.error ? React.createElement(Notice, { key: 'e', kind: 'err', text: evo.error }) : null,
                evo.loading && !st ? React.createElement('p', { key: 'l', className: 'dsm-help' }, t('loading')) : null))
          }

