// CompatPage 续片：令牌管理弹窗与体检页主体。
      // ── 令牌管理弹窗（手工拼装 —— `Modal` 在 apply 内引用不到，照备份弹窗的模式）──
      // 遮罩点击关闭 + 头部标题/关闭键 + body + 底部动作行；Esc 关闭 / Tab 焦点陷阱
      // 复用模块作用域的那三个助手；打开时的聚焦见 tokenDialogRef 上的 effect。
      // 弹窗内不挂令牌提示（TokenGateNotice 在 apply 内，引它=白屏）：被令牌挡下的操作
      // 由弹窗自己的错误行如实显示。
      let tokenModalEl = null
      if (tokenModal) {
        const m = tokenModal
        const title = t(m.mode === 'set'
          ? (tokenConfigured ? 'compat.token.edit' : 'compat.token.setHost')
          : m.mode === 'off' ? 'compat.token.offHost'
            : m.mode === 'clear' ? 'compat.token.clearHost' : 'compat.token.onHost')
        let fields
        if (m.mode === 'set') {
          // 竖排三格（圆点看不出填的是哪格，竖排靠顺序当说明）：当前令牌（仅宿主已配时 ——
          // 首次设置没有"当前"可证明，宿主同样不要求）、新令牌、再输一次；三格都齐了
          // 才让按：当前令牌是凭证（宿主会验），新令牌输两遍防手滑（用户裁定 2026-09-19）。
          fields = [
            // 配置改动一律要重启才生效 —— 写在这里，免得用户改完以为没反应。
            React.createElement('p', { key: 'restart', className: 'dsm-help' }, t('compat.token.edit.restartHint')),
            tokenHostConfigured ? React.createElement('input', {
              key: 'current', ref: tokenCurrentRef,
              className: 'dsm-control' + (tokenMsg && tokenMsg.field === 'current' ? ' dsm-rule-invalid' : ''),
              type: 'password', value: m.current,
              placeholder: t('compat.token.edit.current'), 'aria-label': t('compat.token.edit.current'),
              onChange: function (ev) { setTokenModal({ mode: 'set', current: ev.target.value, next: m.next, repeat: m.repeat, value: '' }) },
              onKeyDown: enterToSubmit,
            }) : null,
            React.createElement('input', {
              key: 'next',
              className: 'dsm-control' + (tokenMsg && tokenMsg.field === 'next' ? ' dsm-rule-invalid' : ''),
              type: 'password', value: m.next,
              placeholder: t('compat.token.edit.new'), 'aria-label': t('compat.token.edit.new'),
              onChange: function (ev) { setTokenModal({ mode: 'set', current: m.current, next: ev.target.value, repeat: m.repeat, value: '' }) },
              onKeyDown: enterToSubmit,
            }),
            React.createElement('input', {
              key: 'repeat',
              className: 'dsm-control' + (tokenSetInvalid ? ' dsm-rule-invalid' : ''), type: 'password', value: m.repeat,
              placeholder: t('compat.token.edit.repeat'), 'aria-label': t('compat.token.edit.repeat'),
              onChange: function (ev) { setTokenModal({ mode: 'set', current: m.current, next: m.next, repeat: ev.target.value, value: '' }) },
              onKeyDown: enterToSubmit,
            }),
            tokenSetInvalid ? React.createElement('p', { key: 'mis', className: 'dsm-help dsm-rule-hint' }, t('compat.token.edit.mismatch')) : null,
            tokenFormError(['current', 'next']),
          ]
        } else {
          // "再输一次当前令牌"确认：关闭 / 删除只认当场输入的值（用户裁定 2026-09-19）；
          // 但当前进程没拿着令牌时（配置里刚写入、还没重启）没有可验证的值，宿主也
          // 不要求 —— 此时不摆输入框，只让用户确认。
          // 开启是反风险方向，accepted 时宿主还认请求头凭证，可以不填直接开。
          const proofRequired = (tokenHostConfigured || m.forceProof === true) && (m.mode === 'off' || m.mode === 'clear')
          const allowEmpty = m.mode === 'on' && !!(tokenState && tokenState.accepted)
          const showProof = proofRequired || (m.mode === 'on' && !allowEmpty)
          fields = [
            showProof ? React.createElement('input', {
              key: 'proof',
              className: 'dsm-control' + (tokenMsg && tokenMsg.field === m.mode ? ' dsm-rule-invalid' : ''),
              type: 'password', value: m.value,
              placeholder: t('compat.token.proofPlaceholder'), 'aria-label': t('compat.token.proofPlaceholder'),
              onChange: function (ev) { setTokenModal({ mode: m.mode, current: '', next: '', repeat: '', value: ev.target.value, forceProof: m.forceProof === true }) },
              onKeyDown: function (ev) { if (ev.key === 'Enter' && (m.value.trim() || allowEmpty)) submitTokenModal() },
            }) : null,
            React.createElement('p', { key: 'hint', className: 'dsm-help' },
              t(m.mode === 'off' ? (proofRequired ? 'compat.token.offConfirm.hint' : 'compat.token.offConfirm.hintNoProof')
                : m.mode === 'clear' ? (proofRequired ? 'compat.token.clearConfirm.hint' : 'compat.token.clearConfirm.hintNoProof')
                  : 'compat.token.onHint')),
            tokenFormError([m.mode]),
          ]
        }
        const yesLabel = m.mode === 'set' ? t('compat.token.edit.save')
          : m.mode === 'off' ? t('compat.token.offConfirm.yes')
            : m.mode === 'clear' ? t('compat.token.clearConfirm.yes') : t('compat.token.onConfirm.yes')
        const proofRequired = (tokenHostConfigured || m.forceProof === true) && (m.mode === 'off' || m.mode === 'clear')
        const yesDisabled = m.mode === 'set'
          ? (!m.next.trim() || tokenSetInvalid || (tokenHostConfigured && !m.current.trim()))
          : (proofRequired && !m.value.trim())
            || (m.mode === 'on' && !m.value.trim() && !(tokenState && tokenState.accepted))
        tokenModalEl = React.createElement('div', {
          key: 'token-modal',
          className: 'dsm-mask',
          onMouseDown: function (e) { if (e.target === e.currentTarget) closeTokenModal() },
        }, React.createElement('div', {
          ref: tokenDialogRef, tabIndex: -1,
          className: 'dsm-modal dsm-modal-sm', role: 'dialog', 'aria-modal': 'true',
          'aria-labelledby': 'dsm-token-modal-title',
          onKeyDown: function (e) { if (!handleModalEscape(e, closeTokenModal)) trapModalFocus(e.currentTarget, e) },
        },
          React.createElement('div', { className: 'dsm-modal-head-wrap' },
            React.createElement('div', { className: 'dsm-modal-head' },
              React.createElement('h3', { className: 'dsm-modal-title', id: 'dsm-token-modal-title' }, title),
              // 关闭钮统一走共享的 X 图标钮（REDESIGN §4.2）。
              React.createElement(ModalCloseButton, { label: t('btn.close'), onClick: closeTokenModal }))),
          React.createElement('div', { className: 'dsm-modal-body' },
            React.createElement('div', { className: 'dsm-token-form' }, fields),
            React.createElement('div', { className: 'dsm-modal-actions' }, [
              React.createElement('button', {
                key: 'yes', type: 'button',
                className: 'dsm-btn' + (m.mode === 'off' || m.mode === 'clear' ? ' dsm-btn-danger' : ''),
                disabled: yesDisabled, onClick: submitTokenModal,
              }, yesLabel),
              React.createElement('button', {
                key: 'cancel', type: 'button', className: 'dsm-btn dsm-btn-secondary', onClick: closeTokenModal,
              }, t('compat.token.edit.cancel'))]))))
      }

      // 注入设置块：本插件注入给模型哪些内容的开关 + 对话输入框的斜杠命令入口（`/` 菜单里的
      // 「工具」与「快捷提示词」两段）。域开关按预设逐行独立配置：给 chat 开的域不会影响
      // 极简或其他预设；压制型预设默认全关，勾任意域即视为允许该预设注入。
      //
      // 排版口径（用户裁定 2026-09-16）：勾选**横排**（短标签一行放得下，不再一人一行竖着排），
      // 文案只说到"有这个内容"为止 —— 用户是普通使用者，不解释 persona/载体/路径这些内部机制。
      //
      // 斜杠命令入口并进这一块（用户 2026-09-30 裁定）：它原先自己成一节，那一节的说明又长又和
      // 勾选框自己的标签重复。现在只剩一条分组标题 + 两段各自一颗勾选框（「工具」/「快捷提示词」，
      // 各自就是一个源，所以能各挂各的）+ 一句"重启才生效"。
      const slashParts = []
      if (slash) {
        // 名字右边那枚标签是"本次启动真挂上了没"：开关值说的是"要不要"，挂没挂上只有浏览器知道
        // （服务端看不到源注册的结果），两件事不能合成一句 —— 合了必有一句是假的。标签只说
        // 已生效 / 未生效，**为什么**没生效挂在悬停那句里（重名抢占 / 宿主没这个服务 / 还没就绪，
        // 三种的处置完全不同）—— 见 48-slash.js 的 setSlashMount。
        // 位置（用户裁定 2026-10-15）：跟在名字右边，不摆开关旁 —— 状态说的是"这一段入口
        // 挂上没"，跟着名字读；与 switch 并排会被读成"开关自己的状态"，而开关只说要不要。
        const liveTag = function (key) {
          const state = slashMountStateOf(key)
          const on = state === 'registered'
          return React.createElement('span', {
            key: 'live-' + key,
            className: 'dsm-tag' + (on ? ' dsm-tag-on' : ''), title: t('compat.slash.mount.' + state),
          }, t(on ? 'compat.slash.live.on' : 'compat.slash.live.off'))
        }
        slashParts.push(
          React.createElement('div', { key: 'slash-head', className: 'dsm-seg-group' },
            React.createElement('span', null, t('compat.slash.title')),
            React.createElement('span', { className: 'dsm-seg-group-line' })),
          // 开关行（REDESIGN §5.2 SettingsRow + Switch，切片五换装）：名字+说明在左，
          // 开关在右；「本次启动真挂上了没」的标签在名字右边（tag，见上）。
          React.createElement(SettingsRow, { key: 'slash-tools', name: t('compat.slash.tools'), desc: t('compat.slash.tools.desc'),
            tag: liveTag('tools'),
            control: React.createElement(Switch, { key: 'sw', on: slash.tools !== false, label: t('compat.slash.tools'), onClick: function () { saveSlash({ tools: slash.tools === false }) } }) }),
          React.createElement(SettingsRow, { key: 'slash-quick', name: t('compat.slash.quick'), desc: t('compat.slash.quick.desc'),
            tag: liveTag('quickPrompts'),
            control: React.createElement(Switch, { key: 'sw', on: slash.quickPrompts !== false, label: t('compat.slash.quick'), onClick: function () { saveSlash({ quickPrompts: slash.quickPrompts === false }) } }) }))
      }
      const injectParts = []
      if (inject) {
        const domains = (inject && inject.domains) || {}
        const presetDomains = inject.presetDomains || {}
        const presetRows = (presetReach && Array.isArray(presetReach.rows)) ? presetReach.rows : []
        // 域名与顺序都取响应里的 `domains`：服务端已按注入域清单规范化成完整的七个键，
        // 界面再写一份字面量就会在加域 / 调序时与注入通道对不上。
        //
        // 两块记忆在界面上合成一颗「记忆」：后端仍保留 `memoryGlobal` / `memoryWorkspace`
        // 两个域（各自预算、各自快照），开关处只把这个合成键同时写进两个布尔值，避免出现
        // 「界面上关了、实际还剩半层在注入」的半开状态。
        const chipKeys = Object.keys(domains).reduce(function (out, key) {
          if (key === 'memoryWorkspace') return out
          out.push(key === 'memoryGlobal' ? 'memory' : key)
          return out
        }, [])
        // 多域**挤在一块**（用户 2026-10-12：「分六行很占用空间，能不能一行显示，而且还能美观、
        // 简洁、高级」）：每颗 chip 等宽排开，开 = 成功色描边 + 主字色、关 = 默认描边 + 灰字。
        // 不用一排 32px 开关 —— 名字与开关并排要 ~105px，七份就是 700px；chip 把「名字」本身
        // 变成控件，列宽由 CSS 的 auto-fit 决定，窄栏折成两三行而不是缩小字号硬塞。
        // a11y：role=switch + aria-checked 挂在 chip 上（它就是一个开关，只是长成了标签的样子），
        // 键盘可聚焦、Enter/Space 由 button 语义自带。
        const renderChips = function (rowKey, effective, onToggle, ariaPrefix) {
          return React.createElement('div', { className: 'dsm-inject-domains', key: rowKey },
            chipKeys.map(function (key) {
              const merged = key === 'memory'
              // 技能与提示词两域在标准类预设下由宿主送、本插件让位 —— 关掉它们时本插件会连
              // 宿主那条一起拦下（见 context-inject.ts 的 officialKindsToSuppress）。这里给
              // 那两项一句 title，免得用户以为"关了没用"。
              const carrier = key === 'skills' || key === 'prompt'
              const on = merged
                ? effective.memoryGlobal === true || effective.memoryWorkspace === true
                : effective[key] === true
              // 有专属说明的域用自己的 title，其余回落到通用的 carrier 说明。
              const tipKey = 'compat.inject.domain.' + key + '.title'
              const tip = t(tipKey)
              const title = tip !== tipKey ? tip : carrier ? t('compat.inject.domain.carrier.title') : undefined
              return React.createElement('button', {
                key: 'domain-' + key,
                type: 'button',
                role: 'switch',
                'aria-checked': on,
                className: 'dsm-inject-chip' + (on ? ' dsm-inject-chip-on' : ''),
                title: title,
                'aria-label': (ariaPrefix ? ariaPrefix + ' · ' : '') + t('compat.inject.domain.' + key),
                onClick: function () { onToggle(key, !on, merged) },
              },
                React.createElement('span', { className: 'dsm-inject-chip-name' }, t('compat.inject.domain.' + key)))
            }))
        }
        injectParts.push(
          React.createElement('div', { key: 'domains-head', className: 'dsm-seg-group' },
            React.createElement('span', null, t('compat.inject.domains')),
            React.createElement('span', { className: 'dsm-seg-group-line' })))
        if (presetRows.length) {
          injectParts.push(React.createElement('div', { key: 'presets', className: 'dsm-inject-presets' },
            presetRows.map(function (row) {
              const presetId = String(row.presetId || '')
              const label = presetDisplayName(row)
              const explicit = Object.prototype.hasOwnProperty.call(presetDomains, presetId)
              const configuredList = explicit && Array.isArray(presetDomains[presetId]) ? presetDomains[presetId] : []
              const effective = /** @type {Record<string, boolean>} */ ({})
              Object.keys(domains).forEach(function (key) {
                effective[key] = explicit
                  ? configuredList.indexOf(key) >= 0
                  : (row.suppressing ? false : domains[key] !== false)
              })
              const togglePresetDomain = function (key, nextOn, merged) {
                const nextEffective = /** @type {Record<string, boolean>} */ (Object.assign({}, effective))
                if (merged) {
                  nextEffective.memoryGlobal = nextOn
                  nextEffective.memoryWorkspace = nextOn
                } else {
                  nextEffective[key] = nextOn
                }
                const list = Object.keys(domains).filter(function (k) { return nextEffective[k] === true })
                const patch = {}
                patch[presetId] = list
                saveInject({ presetDomains: patch })
              }
              return React.createElement('div', { className: 'dsm-inject-preset', key: 'preset-' + presetId },
                React.createElement('div', { className: 'dsm-inject-preset-head' },
                  React.createElement('span', { className: 'dsm-inject-preset-name', title: label }, label)),
                renderChips('chips-' + presetId, effective, togglePresetDomain, label))
            })))
        } else {
          // 预设名单读不到（宿主未挂预设服务）时退回旧口径：只能改默认域开关。
          const effective = /** @type {Record<string, boolean>} */ ({})
          Object.keys(domains).forEach(function (key) { effective[key] = domains[key] !== false })
          const toggleDefaultDomain = function (key, nextOn, merged) {
            const nextDomains = Object.assign({}, domains)
            if (merged) {
              nextDomains.memoryGlobal = nextOn
              nextDomains.memoryWorkspace = nextOn
            } else {
              nextDomains[key] = nextOn
            }
            saveInject({ domains: nextDomains })
          }
          injectParts.push(renderChips('domains', effective, toggleDefaultDomain, ''))
        }
        const caps = inject.catalogCaps || {}
        // 键 = `catalogCaps` 里的字段名（skills / skillsDescription / mcp / subagents /
        // subagentsDescription），五域各一个，天然唯一 —— 编辑态直接用数据键，不做二次拼接。
        // 框**永远空着**：当前生效值只在 placeholder 里灰显（没配 = 出厂值），提交后即清空
        // —— 界面常态是"空框 + 灰字"，不与真值打架，也看不出这是能编辑的既有值还是占位。
        // 清空发 `null`（回出厂值）而不是 `undefined`：后者会被 JSON 丢掉，服务端逐项合并
        // 时会把旧值留下来。
        const capValueShown = function (key) {
          return Object.prototype.hasOwnProperty.call(capEdits, key) ? capEdits[key] : ''
        }
        const capPlaceholder = function (key, fallback) {
          const v = caps[key]
          if (v !== undefined && v !== null) return String(v)
          // 没配 = 出厂值：只用服务端给的那份（src/catalog-caps.ts 是唯一真相，界面不写第二份
          // 字面量 —— 改一次默认值要改三四处，漏一处就显示陈旧值）。拿不到时显示 `—`。
          const d = catalogDefaults && catalogDefaults[key]
          return d === undefined || d === null ? fallback : String(d)
        }
        const capCommit = function (key) {
          const raw = capEdits[key]
          if (raw === undefined) return
          setCapEdits(function (prev) { const next = Object.assign({}, prev); delete next[key]; return next })
          const text = String(raw).trim()
          const parsed = text === '' ? null : Number(text)
          const value = parsed !== null && Number.isFinite(parsed) ? Math.floor(parsed) : null
          const current = caps[key] === undefined || caps[key] === null ? null : caps[key]
          if (value === current) return
          // 清空发 `null`（回出厂值）而不是 `undefined`：后者会被 JSON 丢掉，
          // 服务端逐项合并时会把旧值留下来。
          const patchCaps = Object.assign({}, caps)
          patchCaps[key] = value
          saveInject({ catalogCaps: patchCaps })
        }
        const capInput = function (key, label, unit, fallback) {
          return React.createElement('label', { key: key, className: 'dsm-cap-field' },
            React.createElement('span', { className: 'dsm-cap-label' }, label),
            React.createElement('input', {
              className: 'dsm-control dsm-cap-input', type: 'number', min: 1,
              value: capValueShown(key), placeholder: capPlaceholder(key, fallback),
              onChange: function (e) { setCapEdits(Object.assign({}, capEdits, (function () { const p = {}; p[key] = e.target.value; return p }()) )) },
              onBlur: function () { capCommit(key) },
              onKeyDown: function (e) { if (e.key === 'Enter') { e.preventDefault(); capCommit(key) } },
            }),
            React.createElement('span', { className: 'dsm-cap-unit' }, unit))
        }
        // 三个域各占一行（域名固定宽，三行的「最多注入」列左右对齐）：域名 + 「最多注入 [框] 条
        // 描述最多显示 [框] 字符」。单位跟在框后（不塞进 placeholder）：框里的数是当前生效值，
        // 单位是这一格的量纲，两者分开才读得出「最多注入 100 条」是一句话。
        const capGroup = function (domain, fields) {
          return React.createElement('span', { key: 'cap-' + domain, className: 'dsm-cap-group' },
            React.createElement('span', { className: 'dsm-cap-name' }, t('compat.inject.domain.' + domain)),
            fields.map(function (f) { return capInput(f.key, t(f.label), t(f.unit), f.ph) }))
        }
        injectParts.push(
          React.createElement('div', { key: 'caps-head', className: 'dsm-seg-group' },
            React.createElement('span', null, t('compat.inject.caps')),
            React.createElement('span', { className: 'dsm-seg-group-line' })),
          React.createElement('div', { key: 'caps', className: 'dsm-caps-row' },
            capGroup('skills', [
              { key: 'skills', label: 'compat.inject.caps.entries', unit: 'compat.inject.caps.entriesUnit', ph: '—' },
              { key: 'skillsDescription', label: 'compat.inject.caps.descLen', unit: 'compat.inject.caps.descLenUnit', ph: '—' },
            ]),
            capGroup('mcp', [
              { key: 'mcp', label: 'compat.inject.caps.entries', unit: 'compat.inject.caps.entriesUnit', ph: '—' },
            ]),
            capGroup('subagents', [
              { key: 'subagents', label: 'compat.inject.caps.entries', unit: 'compat.inject.caps.entriesUnit', ph: '—' },
              { key: 'subagentsDescription', label: 'compat.inject.caps.descLen', unit: 'compat.inject.caps.descLenUnit', ph: '—' },
            ])))
      }
      // 两块数据各自独立加载：inject 读不到时斜杠入口照样要出现，反之也一样，所以整块的条件是
      // 「任一有值」—— 缺的那半只是不出现，不把另一半一起吞掉。
      if (inject || slash) {
        push(section(inject ? t('compat.inject') : t('compat.slash.title'), inject ? t('compat.inject.hint') : null,
          React.createElement('div', { className: 'dsm-inject-settings' }, injectParts.concat(slashParts,
            saveError ? [React.createElement('div', { key: 'save-error', className: 'dsm-feedback dsm-error', role: 'alert' },
              t('compat.save.failed') + ': ' + saveError)] : []))))
      }
      // 模型工具表：与「注入」并列的第二种省法 —— 那边省正文，这边省工具 schema。
      // 工具表**每个请求都发一遍**（哪怕这一轮用不上），所以关掉的工具是整份不进请求，
      // 这是本插件省 token 最实在的一处；代价是模型调不到它（面板不受影响）。
      // 排版（用户 2026-09-23 指出太乱）：**一行一个工具**、四列固定宽度 —— 勾选框 / 名字 /
      // ≈tok / 一句话介绍。挤成一排的小块每行宽度都不一样，竖着扫不出任何一列。
      // 文字两档：行内那句是"干什么用的"（统一动词开头），悬停给稍详细的一句（含边界与代价）。
      // 两档都按工具名去词典取，取不到就让那一格空着（`translateOrFallback`），
      // 绝不把 `compat.tools.about.x` 这种键名当文案显示出来。
      if (toolTable) {
        const report = toolTable.report
        const hidden = toolTable.hidden || []
        const groups = report.groups || []
        const groupLabel = function (key) {
          if (key === 'other') return t('compat.tools.other')
          if (key === 'control') return t('compat.tools.group.control')
          // 分组键来自注入域内部名（`memoryGlobal` / `memoryWorkspace`），而工具表里记忆是
          // 一组 —— 折到合并后的「记忆」标签。注入实况仍按全局 / 工作区分行显示，用各自的
          // 词条；不折的话组头会把内部键名原样显示出来。
          const uiKey = key === 'memoryGlobal' || key === 'memoryWorkspace' ? 'memory' : key
          return t('compat.inject.domain.' + uiKey)
        }
        const toolTableDisabled = toolTableBusy || scopeSessionLocked || toolTable.state === 'unknown'
        // 自主记忆那条工具没有独立开关：它的可见性只跟记忆页的两个开关走，
        // 因此不在这份报表的分组里（服务端已把它从分组与计数中摘掉），界面上没有它的勾选行。
        // 它到底下发没下发、以及"实际一共几个工具"，由下面那一行补上。
        const rows = []
        groups.forEach(function (group) {
          const tools = group.tools
          if (!tools.length) return
          const onCount = tools.filter(function (tool) { return !tool.hidden }).length
          const groupTok = tools.reduce(function (sum, tool) { return sum + (Number(tool.tok) || 0) }, 0)
            rows.push(React.createElement('div', { className: 'dsm-tooltable-group', key: 'g-' + group.key },
              // 组头与工具行：原生勾选框换自绘框 RowCheck（REDESIGN §5.1，切片五）。
              // label 包裹照旧 —— 点击行内任意文字都翻勾（button 是可标注控件）。
              React.createElement('label', { className: 'dsm-tooltable-ghead' },
                React.createElement(RowCheck, {
                  checked: onCount === tools.length,
                  // 半开半关时显示成"未全选"，点一下 = 全开（与其余全选控件同款：勾选框只表达
                  // 两种意思，第三种状态靠计数说清）。
                  onChange: function () { toggleToolTableGroup(group, onCount !== tools.length) },
                  disabled: toolTableDisabled || tools.length === 0,
                  label: groupLabel(group.key),
                }),
                React.createElement('span', { className: 'dsm-tooltable-gname' }, groupLabel(group.key)),
                React.createElement('span', { className: 'dsm-tooltable-gcount' }, t('compat.tools.groupCount', { on: onCount, total: tools.length, tok: groupTok }))),
              React.createElement('div', { className: 'dsm-tooltable-tools' },
                group.tools.map(function (tool) {
                  const about = translateOrFallback(t, 'compat.tools.about.' + tool.name, '')
                  // 悬停 = 稍详细那句 + 空行 + 当前状态。取不到详细那句时退回行内那句，
                  // 于是"悬停什么也没有"不会发生。
                  const hover = translateOrFallback(t, 'compat.tools.hover.' + tool.name, about)
                  return React.createElement('label', {
                    className: 'dsm-tooltable-tool',
                    key: tool.name,
                    title: (hover ? hover + '\n\n' : '') + (tool.hidden
                      ? (tool.defaultHidden ? t('compat.tools.defaultOffTitle') : t('compat.tools.offTitle'))
                      : t('compat.tools.onTitle')),
                  },
                    React.createElement(RowCheck, {
                      checked: !tool.hidden,
                      disabled: toolTableDisabled,
                      label: tool.name,
                      onChange: function () { toggleToolTableTool(tool.name, !!tool.hidden) },
                    }),
                    React.createElement('span', { className: 'dsm-tooltable-name' }, tool.name),
                    React.createElement('span', { className: 'dsm-tooltable-tok' }, '≈' + tool.tok),
                    React.createElement('span', { className: 'dsm-tooltable-about' }, about))
                }))))
        })
        const presetCount = (toolTable.presets || []).length
        // 会话 / 工作区层那一句：这一张表是谁的、改动影响谁。全局层不显示。
        const scopeLine = scopeSessionId
          ? t('compat.tools.scope.' + (toolTable.source === 'session'
            ? (scopeIsWorkspaceMode ? 'workspace' : 'session')
            : toolTable.source === 'baseline'
              ? (scopeIsWorkspaceMode ? 'baseline.workspace' : 'baseline')
              : (scopeIsWorkspaceMode ? 'global.workspace' : 'global')))
          : null
        push(section(t('compat.tools'), null,
          React.createElement('div', { className: 'dsm-tooltable' + (toolTableBusy ? ' dsm-tooltable-busy' : '') },
            React.createElement('div', { className: 'dsm-tooltable-summary' },
              React.createElement('span', null, hidden.length === 0
                ? t('compat.tools.summaryAll', { total: report.totalCount, tok: report.totalTok })
                : t('compat.tools.summary', { on: report.visibleCount, total: report.totalCount, tok: report.visibleTok, saved: report.hiddenTok })),
              // 按钮钉在合计那一行的最右（用户 2026-09-23 指定位置）：方案管的是**整块**
              // 勾选，不属于任何一个域，所以既不放分组头也不放表尾。
              React.createElement('span', { className: 'dsm-tooltable-preset-actions' },
                // 会话 / 工作区层（0.21.2）：把这一层的工具表恢复成**当前全局默认**（只影响这一层）。
                scopeSessionId ? React.createElement('button', {
                  type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: toolTableDisabled,
                  title: scopeIsWorkspaceMode ? t('compat.tools.reset.tip.workspace') : t('compat.tools.reset.tip'),
                  onClick: function () { saveToolTable((toolTable.globalHidden || []).slice()) },
                }, t('compat.tools.reset')) : null,
                React.createElement('button', {
                  type: 'button', className: 'dsm-btn dsm-btn-secondary',
                  // 方案库是全局的：会话 / 工作区层只允许"应用"，存 / 删先切到全局默认。
                  disabled: toolTableDisabled || !!scopeSessionId,
                  title: scopeSessionId
                    ? (scopeIsWorkspaceMode ? t('compat.tools.preset.save.workspaceTip') : t('compat.tools.preset.save.sessionTip'))
                    : t('compat.tools.preset.save.tip'),
                  onClick: function () { setToolPreset({ mode: 'save', name: '', error: '' }) },
                }, t('compat.tools.preset.save')),
                React.createElement('button', {
                  type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: toolTableDisabled,
                  title: presetCount ? t('compat.tools.preset.apply.tip') : t('compat.tools.preset.apply.tipEmpty'),
                  onClick: function () { setToolPreset({ mode: 'apply' }) },
                }, t('compat.tools.preset.apply')))),
            // 表里能勾的只有手动清单里的工具；正文里还固定搭着一份跟随自主记忆开关的
            // 记忆工具，它没有勾选框、不占一行。开启时补一行写明它和"实际一共下发几个"
            // —— 否则合计行的数字与模型真正看到的工具数会差一个；关闭时没有这个差额，
            // 整行不显示。
            report.derived && report.derived.active ? React.createElement('div', { key: 'derived', className: 'dsm-tooltable-derived' },
              t('compat.tools.derived', { name: report.derived.name, tok: report.derived.tok }),
              ' · ',
              t('compat.tools.sent', { count: report.sentCount })) : null,
            // 这一张表归属哪一层 / 为什么勾不动（锁）。读不到时这一节本来就不渲染。
            scopeLine ? React.createElement('div', { className: 'dsm-tooltable-scope' }, scopeLine) : null,
            scopeSessionLocked
              ? React.createElement('div', { className: 'dsm-feedback dsm-warning', role: 'status' },
                scopeIsWorkspaceMode ? t('scope.lock.blockedWorkspace') : scopeT('scope.lock.blockedSession'))
              : null,
            toolTableError ? React.createElement('div', { className: 'dsm-feedback dsm-warning', role: 'alert' }, toolTableError) : null,
            // 侧车 unknown：当前名单是"上次成功值 → 出厂默认"的兜底，保存会被服务端拒绝。
            // 旁边那颗是唯一出口：把损坏文件改名留存、按出厂名单继续（第一次点击只切到确认）。
            toolTable.state === 'unknown' ? React.createElement('div', { className: 'dsm-feedback dsm-warning', role: 'status' },
              React.createElement('span', null, t('compat.tools.stateUnknown')),
              React.createElement('button', {
                type: 'button',
                className: 'dsm-btn dsm-btn-quiet',
                disabled: toolTableBusy,
                title: t('compat.tools.repair.hint'),
                onClick: function () {
                  if (!toolTableRepairArmed) { setToolTableRepairArmed(true); return }
                  repairToolTable()
                },
              }, toolTableRepairArmed ? t('compat.tools.repair.confirm') : t('compat.tools.repair.action'))) : null,
            // 合计只留一行。此前下面还有一句"其中 ≈X 是出厂默认关掉的 N 条…"，2026-10-12
            // 删除（用户裁定）：同一件事在说明行与工具悬停提示里都说过了，这里是第三次；
            // 而且"出厂默认关掉"这件事用户不需要为此做什么 —— 要用就勾上，不用管它。
            rows)))
      }
      // 预设注入边界：五类内容（记忆 / 全局提示词 / 技能 / MCP / 子智能体）在**每个 Agent
      // 预设**下到不到得了模型。回答的是"面板标着已注入，模型真的看得到吗"——本插件的
      // 注入由它自己在每步发出（极简这类预设下默认不发，可用上面的「注入」块强制），
      // 而全局提示词与技能目录还要看官方那两条行挂没挂（极简都没挂）。紧挨模型工具表下方；
      // 取不到时这一节不显示，不影响上面的结论。
      //
      // 排版口径（用户裁定 2026-09-15）：每格一枚描边标签，**绿框=能用、红框=不能用、
      // 灰框=判断不了**；不再出现 ✓/✗ 符号，也不再有任何整行的解释文字 —— 预设损坏与
      // 解析失败缩成预设名旁边的小标签。MCP 与子智能体两列由宿主侧的 preset-reach 给出。
      if (presetReach && Array.isArray(presetReach.rows) && presetReach.rows.length) {
        push(section(t('compat.reach'), null,
          React.createElement('div', { className: 'dsm-compat-mod-list dsm-compat-cards' },
            presetReach.rows.map(function (row) {
              // ok → 绿框；absent / suppressed → 红框；其余（unknown，含宿主还没回传该字段）
              // 一律灰框，绝不把"读不到"画成"不能用"。
              const chip = function (label, state) {
                const kind = state === 'ok' ? 'ok' : (state === 'absent' || state === 'suppressed') ? 'bad' : 'unknown'
                return React.createElement('span', { className: 'dsm-reach-chip dsm-reach-' + kind, key: label }, label)
              }
              const tags = []
              if (row.suppressing) tags.push(React.createElement('span', { className: 'dsm-tag dsm-tag-off', key: 'suppressing' }, t('compat.reach.suppressing')))
              if (row.broken) tags.push(React.createElement('span', { className: 'dsm-tag dsm-tag-off', key: 'broken' }, t('compat.reach.broken')))
              else if (row.reason) tags.push(React.createElement('span', { className: 'dsm-tag', key: 'reason' }, t('compat.reach.whyUnknown')))
              return React.createElement('div', { className: 'dsm-compat-mod-row', key: row.presetId },
                React.createElement('span', { className: 'dsm-compat-name dsm-reach-name' },
                  React.createElement('span', null, presetDisplayName(row) + (row.isDefault ? ' · ' + t('compat.reach.default') : '')),
                  tags.length ? React.createElement('span', { className: 'dsm-tags' }, tags) : null),
                // 芯片顺序与「注入」块的勾选顺序一致（用户裁定 2026-09-16；2026-09-23 起
                // 场景与记忆是两个域，各占一枚）：场景 → 记忆 → MCP → 技能 → 子智能体 → 提示词。
                React.createElement('span', { className: 'dsm-compat-reach-marks' },
                  chip(t('compat.reach.mark.scene'), row.scene),
                  chip(t('compat.reach.mark.memory'), row.memory),
                  chip(t('compat.reach.mark.mcp'), row.mcp),
                  chip(t('compat.reach.mark.skill'), row.skillCatalog),
                  chip(t('compat.reach.mark.subagent'), row.subagent),
                  chip(t('compat.reach.mark.agentsMd'), row.agentsMd)))
            }))))

        // 页脚用「标题 + 条目」清单，与导入弹窗的「文件要求」同款结构与样式（用户裁定
        // 2026-09-16 第二版：条目要短、不列路径与内部机制，使用者知道"有这回事"就够）。
        push(React.createElement('div', { className: 'dsm-upload-requirements' },
          React.createElement('div', { className: 'dsm-label' }, t('compat.reach.tools.title')),
          React.createElement('ul', null,
            [1, 2, 3, 4].map(function (n) {
              return React.createElement('li', { key: n }, t('compat.reach.tools.' + n))
            }))))
      }
      // 注入实况：紧挨「注入」设置块下方。数据来自 `injection-live`（宿主读最近活跃会话的
      // 可见表面），是"回放"不是"重算"—— 界面显示已注入而模型实际没收到时（场景接管、
      // 压制型预设、开关被关、压缩后还没补发），这里一眼可见。
      // 排版口径：与可达性矩阵同款（名称 + 状态胶囊），正文默认收起、点域名展开；
      // 体积与 ≈tokens 只做展示（token 是估算，标「≈」）。
      if (live) {
        const domainLabel = function (key) { return t('compat.inject.domain.' + key) }
        const fmtSize = function (bytes) {
          var v = Number(bytes) || 0
          if (v < 1024) return v + ' B'
          return (Math.round((v / 1024) * 10) / 10) + ' KB'
        }
        // 中英混合估算：ASCII 按 4 字符/词、非 ASCII 按 2 字符/词（只影响展示）。
        const estTokens = function (text) {
          var ascii = 0
          var wide = 0
          for (var i = 0; i < text.length; i += 1) { if (text.charCodeAt(i) < 128) ascii += 1; else wide += 1 }
          return Math.ceil(ascii / 4 + wide / 2)
        }
        // 状态 → 胶囊：绿 = 本插件注入且已在上下文；琥珀只留给"该投却没投"。
        // 官方载体（技能 / 提示词在标准类预设下由官方送）、已关闭、无内容一律灰的
        // —— 它们都不是问题，报成琥珀会把用户自己的选择读成故障（用户 2026-09-16 指出）。
        const stateOf = function (row) {
          if (row.state === 'in-context') return { cls: ' dsm-compat-pill-ok', text: t('compat.live.state.inContext'), title: '' }
          if (row.state === 'absent') return { cls: ' dsm-compat-pill-warn', text: t('compat.live.state.absent'), title: t('compat.live.state.absent.title') }
          if (row.state === 'official') return { cls: '', text: t('compat.live.state.official'), title: t('compat.live.state.official.title') }
          if (row.state === 'off') return { cls: '', text: t('compat.live.state.off'), title: '' }
          if (row.state === 'empty') return { cls: '', text: t('compat.live.state.empty'), title: '' }
          if (row.state === 'cleared') return { cls: '', text: t('compat.live.state.cleared'), title: '' }
          // 子会话不适用：与「已关闭 / 无内容」同档的灰 —— 它是设计选择，不是故障。
          if (row.state === 'child') return { cls: '', text: t('compat.live.state.child'), title: t('compat.live.state.child.title') }
          // 取数抛异常：这是**故障**（该域内容还在，但这一步取不到），所以给琥珀 ——
          // 与「未投递」（压缩后待补发）不同档，混在一起会把故障读成延迟（2026-09-30 P1-8）。
          if (row.state === 'error') return { cls: ' dsm-compat-pill-warn', text: t('compat.live.state.error'), title: t('compat.live.state.error.title') }
          return { cls: '', text: t('compat.live.state.unknown'), title: '' }
        }
        // 采纳一行：注入 N 次 / 调用 M 次 / 其中"调用时正文就在眼前"K 次。
        // 只在真的投递过该域时出现 —— 从没投过的域摆一行 0 只是噪声。
        const adoptText = function (row) {
          const a = row.adoption || {}
          const injected = Number(a.injected) || 0
          if (injected === 0) return ''
          const used = Number(a.used) || 0
          if (used === 0) return t('compat.live.adopt.none', { injected: injected })
          return t('compat.live.adopt', { injected: injected, used: used, adopted: Number(a.adopted) || 0 })
        }
        // 有正文的域就是"模型看到的内容"：本插件注入的与官方注入的（技能 / 提示词）都算。
        const hasText = function (row) { return (row.state === 'in-context' || row.state === 'official') && row.text !== '' }
        const copyAll = function () {
          const parts = []
          ;(live.domains || []).forEach(function (row) {
            if (hasText(row)) parts.push('## ' + domainLabel(row.key) + '\n' + row.text)
          })
          const text = parts.join('\n\n')
          if (!text) return
          try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
              navigator.clipboard.writeText(text).then(function () {
                setLiveCopied(true)
                setTimeout(function () { setLiveCopied(false) }, 1500)
              })
            }
          } catch (e) { /* 剪贴板不可用就算了：正文仍可手动选中复制 */ }
        }
        const delivered = live.delivered || {}
        const deliveredText = delivered.count > 0
          ? t('compat.live.delivered', { count: delivered.count, time: new Date(delivered.lastAt).toTimeString().slice(0, 5) })
          : t('compat.live.never')
        // 观测面：这段对话里到底看到过几次本插件的工具调用。必须显示 —— 采纳全是 0 时，
        // 要能分清"模型真的没用"（结论）和"遥测没接上"（故障）。
        const observedCalls = Number((live.observed || {}).toolCalls) || 0
        const observedText = observedCalls > 0
          ? t('compat.live.observe.some', { count: observedCalls })
          : t('compat.live.observe.none')
        // 成本一行：总量 / 最费的域 / 重发最多的域。只在**真投过东西**时出现 ——
        // 全 0 时摆一行「累计约 0 B」是噪声（与上面 adoptText 的取向一致：没投过的域不报统计）。
        // 字节数是「当前正文 × 投递次数」的近似（服务端已注明），所以句子带「约」。
        const cost = live.cost || {}
        const costName = function (entry) { return entry ? (domainLabel(entry.key) || String(entry.label || '')) : '' }
        const costBytes = Number(cost.injectedBytes) || 0
        const costText = costBytes > 0 && cost.topDomain
          ? t('compat.live.cost', {
              size: fmtSize(costBytes),
              domain: costName(cost.topDomain),
              resent: costName(cost.mostDelivered),
            })
          : ''
        const canCopy = (live.domains || []).some(hasText)
        liveContent = React.createElement('section', { className: 'dsm-compat-section' },
          React.createElement('div', { className: 'dsm-compat-section-head' },
            // 标题交给弹窗头部，这一行只留实况句与「复制」
            React.createElement('span', { className: 'dsm-compat-section-hint' }, t('compat.live.hint') + ' · ' + deliveredText + ' · ' + observedText + (costText ? ' · ' + costText : '')),
            React.createElement('span', { className: 'dsm-inject-live-actions' },
              React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: !canCopy, onClick: copyAll },
                liveCopied ? t('compat.live.copied') : t('compat.live.copy')))),
          // 边框只包内容、小标题留在框外（与「访问令牌」同一口径，照「注入」那一块的样子）。
          React.createElement('div', { className: 'dsm-compat-box' },
            live.hasAgent === false
              ? React.createElement('div', { className: 'dsm-empty' }, t('compat.live.noAgent'))
              : React.createElement('div', { className: 'dsm-compat-mod-list dsm-compat-cards' },
              (live.domains || []).map(function (row) {
                const st = stateOf(row)
                const open = liveOpen === row.key
                const canOpen = hasText(row)
                const adopt = adoptText(row)
                return React.createElement('div', { className: 'dsm-compat-mod-row', key: row.key },
                  // 域名 + 体积 + 采纳统计都在**同一格**里，不要拆成三个网格子项。
                  // 这行是两列网格（名字 minmax(0,1fr) | 状态胶囊 max-content），第一行只能放两个子项；
                  // 多塞一个会把胶囊挤到第二行，而第二行落在 1fr 那一列里 → 胶囊被拉成整行宽
                  // （用户 2026-09-17 看到"在上下文中跑到下面"就是这个）。采纳统计与体积同性质
                  // （都是关于这个域的统计），跟着名字走；右列只留状态，胶囊右缘才能跨行对齐。
                  React.createElement('span', { className: 'dsm-compat-name dsm-inject-live-name' },
                    // 展开箭头只有"有正文可看"的行才有。但**它占的位置必须给没正文的行留着** ——
                    // 否则那几行的域名会比别行左移一个字宽，整列名字就参差不齐（用户 2026-09-17 指出）。
                    // 用一个 `visibility:hidden` 的同字符占位，而不是给不可展开的行画一个点了没反应的
                    // 箭头：宽度逐像素一致，且不假装它可点。
                    canOpen
                      ? React.createElement('button', { type: 'button', className: 'dsm-inject-live-toggle', onClick: function () { setLiveOpen(open ? '' : row.key) } },
                        (open ? '▾ ' : '▸ ') + domainLabel(row.key))
                      : React.createElement('span', { className: 'dsm-inject-live-static' },
                        React.createElement('span', { className: 'dsm-inject-live-mark-blank', 'aria-hidden': 'true' }, '▸ '),
                        domainLabel(row.key)),
                    // 最新一条是差集而不是整块：体积会比全量小，别让用户以为内容丢了。
                    row.incremental === true
                      ? React.createElement('span', { className: 'dsm-inject-live-delta', title: t('compat.live.delta.title') }, t('compat.live.delta'))
                      : null,
                    canOpen
                      ? React.createElement('span', { className: 'dsm-inject-live-size' }, '· ' + fmtSize(row.bytes) + ' · ' + t('compat.live.est', { count: estTokens(row.text) }))
                      : null,
                    // 分隔符「· 」**恒定带上**：体积那一段自带一个前导「· 」，采纳这段也得有，
                    // 否则拿不到体积（状态是"已关闭 / 未投递"）时会挤成「提示词注入 3 次」。
                    adopt ? React.createElement('span', { className: 'dsm-inject-live-adopt', title: t('compat.live.adopt.title') }, '· ' + adopt) : null),
                  React.createElement('span', { className: 'dsm-compat-pill' + st.cls, title: st.title || undefined }, st.text),
                  open && canOpen ? React.createElement('pre', { className: 'dsm-code dsm-compat-mod-self' }, row.text) : null)
              }))))
      }
      if (error) body.push(React.createElement('div', {
        // CompatPage 在 apply **之外**，用不了 apply 内的 `Notice`（那会白屏），所以这里
        // 按本页既有写法手工拼；令牌没过时同样要挂跳转按钮 —— 本页就是目的地，按下即聚焦输入框。
        className: 'dsm-feedback dsm-error' + (isTokenGateText(error) ? ' dsm-feedback-row' : ''),
        role: 'alert',
      },
        React.createElement('span', { className: 'dsm-feedback-text' }, t('compat.failed') + ': ' + error),
        isTokenGateText(error) ? React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-secondary', onClick: openTokenPanel }, t('token.jump')) : null))
      // 体检要跑一轮宿主能力探测，不是瞬时的：此前这一段是空白，用户点「刷新」后看不到任何反馈。
      if (busy && !data && !error) body.push(React.createElement('div', { className: 'dsm-empty' }, t('compat.checking')))
      else if (!busy && !data && !error) body.push(React.createElement('div', { className: 'dsm-empty' }, t('compat.empty')))

      if (data) {
        // 结论条：一句话说清"现在能不能安全动数据"。边框颜色只表达"有没有事"，
        // 与"官方少了几个入口"无关 —— 那些入口缺失时插件自己顶上，不算异常。
        // 这句在客户端按当前语言拼（服务端的 compat-status 只给结构化字段，
        // 它自带的 summary 是中文，直接渲染会让英文界面露出中文）。
        const findingsN = Array.isArray(data.findings) ? data.findings.length : 0
        const degradedN = Array.isArray(data.degraded) ? data.degraded.length : 0
        // 摘要四形态：能力降级 / 仅身份待处理 / 契约待复核 / 全部可用。后两种都不能说
        // 「全部可用」—— 横幅已转黄或转红，摘要却报一切正常，两句自相矛盾。
        const summaryKey = degradedN > 0 ? 'compat.summary.degraded'
          : blockedCount > 0 ? 'compat.summary.identity'
            : contractReviewCount > 0 ? 'compat.summary.review' : 'compat.summary.ok'
        const summaryCount = degradedN > 0 ? degradedN : blockedCount > 0 ? blockedCount : contractReviewCount
        const summaryText = findingsN === 0
          ? (data.summary || '')
          : t(summaryKey)
            .replace('{version}', String((data.host && data.host.version) || '?'))
            .replace('{ok}', String(findingsN - degradedN))
            .replace('{total}', String(findingsN))
            .replace('{count}', String(summaryCount))
        push(React.createElement('div', { className: 'dsm-compat-bar' + (attention !== 'ok' ? ' dsm-compat-bar-warn' : '') },
          React.createElement('span', { className: 'dsm-compat-dot' + (attention !== 'ok' ? ' dsm-compat-dot-warn' : '') }),
          React.createElement('strong', null, attention === 'blocked' ? t('compat.state.blocked')
            : attention === 'review' ? t('compat.state.review') : t('compat.state.ok')),
          React.createElement('span', { className: 'dsm-compat-sum' }, summaryText)))
        // 诊断包：排障时用户能一键复制一份"环境 + 状态"，不必逐项截图。
        // 放在结论条下面而不是页脚：有阻塞项时它就在眼前。
        // 同时给出检测时间：compat-status 有 5s 短 TTL，用户得知道眼前这份结论有多旧。
        push(React.createElement('div', { className: 'dsm-feedback-row' },
          React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', onClick: copyDiagnostics },
            diagCopied ? t('compat.diag.copied') : t('compat.diag.copy')),
          data.generatedAt
            ? React.createElement('span', { className: 'dsm-help' },
              t('compat.generatedAt').replace('{time}', new Date(Number(data.generatedAt)).toLocaleString()))
            : null))

        // 指标卡：宿主 / 本插件适配版本 / 可用能力（含插件自补的 optional 槽位）。
        // 三张卡都只在**有事要说**时带注脚：
        //   * 宿主、适配版本：一个值就够（2026-09-29 用户裁定：删掉「最低要求 ≥ …」与
        //     「本插件按此版本验证」—— 前者是安装期门槛，后者是同一件事说两遍）；
        //   * 可用能力：全通过时不再写「全部通过」（分子分母已经说了这件事），只在有降级
        //     或有插件自补时说清楚是哪一种（2026-09-29 用户裁定）。
        //   * 注脚与红色只跟**能力**降级走（degraded）：身份阻塞项（两份拷贝 / 待处理）
        //     不是能力不可用 —— 此前用 blockedCount（能力 + 身份）当注脚数，桌面版上出现
        //     过「可用能力 18/18」旁边标红「5 项不可用」的自相矛盾（2026-09-30 实测）。
        const verifiedVersions = Array.isArray(data.verifiedVersions) && data.verifiedVersions.length
          ? data.verifiedVersions.map(String)
          : (data.verifiedVersion ? [String(data.verifiedVersion)] : [])
        const verifiedLabel = verifiedVersions.length ? verifiedVersions.join(' / ') : '?'
        const capsNote = degraded.length > 0
          ? t('compat.caps.degraded').replace('{count}', String(degraded.length))
          : (usableCount === findings.length ? null : t('compat.caps.substituted'))
        push(React.createElement('div', { className: 'dsm-compat-grid' },
          card(t('compat.host'), (data.host && data.host.version) || '?', null, false),
          card(t('compat.verified'), verifiedLabel, null, false),
          card(t('compat.caps'), String(usableCount) + '/' + String(findings.length), capsNote, degraded.length > 0)))

        // 版本栅栏（B3）：实际宿主不在本插件验证过的版本清单里时说出来 —— 否则"照旧版本的
        // 印象判断"会让人把探测结果当成 bug。只提示、不拦（peer 的上界只管**安装期**收不收，
        // 这里管的是"已经跑起来了，版本对不上要说一声"）。
        const hostVersion = (data.host && data.host.version) || ''
        if (hostVersion && verifiedVersions.length && verifiedVersions.indexOf(String(hostVersion)) < 0) {
          push(React.createElement('p', { className: 'dsm-help' },
            t('compat.host.mismatch')
              .replace('{host}', String(hostVersion))
              .replace('{verified}', verifiedLabel)))
        }

        // 功能总览（B6）：一行一个功能点，状态 = 装配层 + 宿主能力层 + 用户配置层 的合成
        // （服务端聚合，见 feature-overview）。行可点，跳到该功能所在的页签。
        if (features && Array.isArray(features.rows) && features.rows.length) {
          push(section(t('compat.features'), null,
            React.createElement('div', { className: 'dsm-compat-mod-list dsm-compat-cards' },
              features.rows.map(function (row) {
                const cls = row.state === 'ok' ? 'dsm-compat-pill-ok'
                  : (row.state === 'disabled' || row.state === 'locked' || row.state === 'locked-scene') ? ''
                    : 'dsm-compat-pill-warn'
                return React.createElement('div', {
                  className: 'dsm-compat-mod-row' + (row.tab ? ' dsm-compat-row-link' : ''),
                  key: row.key,
                  role: row.tab ? 'button' : undefined,
                  tabIndex: row.tab ? 0 : undefined,
                  onClick: row.tab ? function () { jumpToTab(row.tab) } : undefined,
                },
                  React.createElement('span', { className: 'dsm-compat-name' }, ovLabel(row.key) || row.label),
                  React.createElement('span', { className: 'dsm-compat-pill ' + cls },
                    t('compat.feature.state.' + String(row.state || 'unknown'))),
                  React.createElement('span', { className: 'dsm-compat-mod dsm-compat-mod-self' },
                    React.createElement('span', { className: 'dsm-compat-label' }, t('compat.reason')),
                    ovDetail(row)))
              }))))
        }

        // 阻塞项放最前：这是唯一"必须动手"的东西。
        if (blockers.length) {
          push(section(t('compat.blockers'), null,
            React.createElement('div', { className: 'dsm-feedback dsm-error' },
              React.createElement('ul', { className: 'dsm-compat-list' },
                blockers.map(function (item, i) { return React.createElement('li', { key: i }, item) })))))
        }

        // 宿主契约（0.2.1 新增的三处适配面 + Web 连接准入）：这几条在能力表里是**必填项**，
        // 不是"宿主没有、插件自己顶上"的可选槽。缺了不抛错，只是功能少一半 —— 所以单独一块
        // 列出来，让"升级后某处悄悄不工作"有一个显眼的位置。
        const contractFindings = findings.filter(function (item) {
          return CONTRACT_CAPABILITY_IDS.indexOf(item.id) !== -1 && item.state !== 'ok'
        })
        push(section(t('compat.contracts'), null,
          contractFindings.length === 0
            ? React.createElement('p', { className: 'dsm-help' }, t('compat.contracts.allOk'))
            : React.createElement('div', { className: 'dsm-compat-mod-list dsm-compat-cards' },
                contractFindings.map(function (item) {
                  return React.createElement('div', { className: 'dsm-compat-mod-row', key: item.id },
                    React.createElement('span', { className: 'dsm-compat-name' }, capLabel(item.id, item.label)),
                    React.createElement('span', { className: 'dsm-compat-pill dsm-compat-pill-warn' }, t('compat.contracts.missing')),
                    React.createElement('span', { className: 'dsm-compat-mod dsm-compat-mod-self' },
                      React.createElement('span', { className: 'dsm-compat-label' }, t('compat.reason')), item.detail))
                }))))

        // 动作可用性：一行一个动作 + 路径标记（不可用的标红）。
        push(section(t('compat.ops'), null,
          React.createElement('div', { className: 'dsm-compat-mod-list' },
            React.createElement('div', { className: 'dsm-compat-table-head' },
              React.createElement('span', null, t('compat.op.name')),
              React.createElement('span', null, t('compat.op.state'))),
            Object.keys(OPERATION_LABELS).map(function (op) {
              const via = routes[op]
              return React.createElement('div', { className: 'dsm-compat-mod-row', key: op },
                React.createElement('span', { className: 'dsm-compat-name' }, t(OPERATION_LABELS[op])),
                React.createElement('span', { className: routeClass(via) }, routeText(via)))
            }))))

        if (unavailableCount > 0) {
          push(React.createElement('p', { className: 'dsm-help' },
            t('compat.ops.disabled').replace('{count}', String(unavailableCount))))
        }

        // 真降级：名称 + 后果 + 原因。原因必须给全，否则用户只看到"不可用"。
        if (degraded.length) {
          push(section(t('compat.degraded'), t('compat.degraded.hint'),
            React.createElement('div', { className: 'dsm-compat-mod-list dsm-compat-cards' },
              degraded.map(function (item) {
                return React.createElement('div', { className: 'dsm-compat-mod-row', key: item.id },
                  React.createElement('span', { className: 'dsm-compat-name' }, capLabel(item.id, item.label)),
                  React.createElement('span', { className: 'dsm-compat-pill dsm-compat-pill-warn' },
                    item.fallback === 'native-entry' ? t('compat.fallback.native')
                      : item.fallback === 'refuse-operation' ? t('compat.fallback.refuse')
                      : item.fallback === 'inform-only' ? t('compat.fallback.inform')
                      : t('compat.fallback.blocked')),
                  React.createElement('span', { className: 'dsm-compat-mod dsm-compat-mod-self' },
                    React.createElement('span', { className: 'dsm-compat-label' }, t('compat.reason')),
                    item.detail))
              }))))
        }

        // 其它非 ok 项：`optional` 表示"宿主没有这个入口，插件自己顶上"——功能完好，
        // 既不算降级，也不能说按钮被禁用（那句只对真降级成立；早先把两者混在一起
        // 会让用户以为删除功能坏了，实际它照常可用）。
        //
        // 与上面「宿主契约」那块的区别：这里的条目缺了，插件**自有等价实现**（适配路完整可用）；
        // 那块的条目缺了，没有替代实现，功能就是少一半。两块都是"非 ok"，但后果不同，
        // 所以分开显示、各自的胶囊文案也不同。
        const optionalAbsent = findings.filter(function (item) { return item.state !== 'ok' && item.optional === true })
        if (optionalAbsent.length) {
          push(section(t('compat.others'), null,
            React.createElement('div', { className: 'dsm-compat-mod-list dsm-compat-cards' },
              optionalAbsent.map(function (item) {
                return React.createElement('div', { className: 'dsm-compat-mod-row', key: item.id },
                  React.createElement('span', { className: 'dsm-compat-name' }, capLabel(item.id, item.label)),
                  React.createElement('span', { className: 'dsm-compat-pill' }, item.fallback === 'inform-only'
                    ? t('compat.fallback.informOnly')
                    : t('compat.fallback.substituted')),
                  React.createElement('span', { className: 'dsm-compat-mod dsm-compat-mod-self' },
                    React.createElement('span', { className: 'dsm-compat-label' }, t('compat.reason')),
                    item.detail))
              }))))
        }

        // 模块实体：一行一个包，右侧是"同一份模块 / 两份拷贝"。
        // 归档宿主（桌面版）先把清单读出来：那几个包两侧的**版本相同**，只是宿主那份在
        // app.asar 里 —— 它们不能显示成「无法比较」后就此打住，得说清是哪种比不了。
        const identityNotes = (data && data.notes) || []
        const asarNote = identityNotes.filter(function (note) {
          return note && note.kind === 'asar-host'
        })[0]
        const asarPackages = (asarNote && asarNote.packages) || []
        const asarNames = asarPackages.map(function (item) { return String(item && item.name || '') })
        // 真实形态取不到的包：那一格同样「无法比较」，但原因与归档无关，得分开标。
        const realpathNoteForPill = identityNotes.filter(function (note) {
          return note && note.kind === 'realpath'
        })[0]
        const realpathNames = ((realpathNoteForPill && realpathNoteForPill.failures) || []).map(function (item) {
          return String(item && item.name || '')
        })
        push(section(t('compat.modules'), null,
          React.createElement('div', { className: 'dsm-compat-mod-list' },
            Object.keys(sameAsHost).map(function (name) {
              const same = sameAsHost[name]
              const inRealpath = realpathNames.indexOf(name) !== -1
              const inAsar = asarNames.indexOf(name) !== -1
              const cls = same === true ? 'dsm-compat-pill-ok' : same === false ? 'dsm-compat-pill-bad' : ''
              const text = same === true ? t('compat.module.same')
                : same === false ? t('compat.module.separate')
                  : inRealpath ? t('compat.module.realpath')
                    : inAsar ? t('compat.module.sameVersion') : t('compat.module.unknown')
              return React.createElement('div', { className: 'dsm-compat-mod-row', key: name },
                React.createElement('span', { className: 'dsm-compat-name dsm-compat-mod' }, name),
                React.createElement('span', { className: 'dsm-compat-pill ' + cls }, text))
            }))))

        // 裸模块解析（与上面那一块的分工：上面比的是**同一份物理模块**，这里看的是**包还在不在**）。
        //
        // 为什么分开：上面那 6 个包是插件的 peerDependency，「两份不同拷贝」那种故障只可能发生在
        // 它们身上；而下面这 5 个包是插件按**裸模块名**在运行时 require 的官方包，宿主不要求插件
        // 依赖它们。官方撤掉其中一个，对应功能静默降级，而身份比对那一栏根本看不见它们 —— 所以
        // 必须在这里列一行。canary 缺失不是「包坏了」，是「该人工复核这条契约」，显示成提示而非红色。
        const contractPackages = (data && data.contracts && data.contracts.packages) || []
        if (contractPackages.length) {
          push(section(t('compat.bareModules'), null,
            React.createElement('div', { className: 'dsm-compat-mod-list dsm-compat-cards' },
              contractPackages.map(function (item) {
                const missing = item.resolved === null
                const drifted = !missing && (item.missingMarkers || []).length > 0
                return React.createElement('div', { className: 'dsm-compat-mod-row', key: item.package },
                  React.createElement('span', { className: 'dsm-compat-name dsm-compat-mod' }, item.package),
                  React.createElement('span', { className: 'dsm-compat-pill ' + (missing ? 'dsm-compat-pill-bad' : drifted ? 'dsm-compat-pill-warn' : 'dsm-compat-pill-ok') },
                    missing ? t('compat.bareModules.absent') : drifted ? t('compat.bareModules.drift') : t('compat.bareModules.present')),
                  React.createElement('span', { className: 'dsm-compat-mod dsm-compat-mod-self' },
                    React.createElement('span', { className: 'dsm-compat-label' }, t('compat.reason')),
                    missing ? t('compat.bareModules.absentWhy', { feature: item.feature })
                      : drifted ? t('compat.bareModules.driftWhy', { feature: item.feature, markers: (item.missingMarkers || []).join('、') })
                        : t('compat.bareModules.presentWhy', { feature: item.feature })))
              }))))
        }

        // 宿主行为契约：插件没有 require 这些包，但把事件名 / 磁盘布局 / 配置键 / 补丁方言
        // 写死在自己代码里。官方改掉其中一个不抛错，对应功能只是悄悄失效 —— 所以单独一块
        // 列出「守着什么、缺了会怎样」，而不是混进能力降级里。
        const behaviorPackages = (data && data.behaviors && data.behaviors.packages) || []
        if (behaviorPackages.length) {
          push(section(t('compat.behaviors'), t('compat.behaviors.hint'),
            React.createElement('div', { className: 'dsm-compat-mod-list dsm-compat-cards' },
              behaviorPackages.map(function (item) {
                const missing = item.resolved === null
                const optionalAbsent = missing && item.optional === true
                const drifted = !missing && (item.missingMarkers || []).length > 0
                const cls = optionalAbsent ? ''
                  : missing ? 'dsm-compat-pill-bad'
                    : drifted ? 'dsm-compat-pill-warn' : 'dsm-compat-pill-ok'
                const pill = optionalAbsent ? t('compat.behaviors.optional')
                  : missing ? t('compat.behaviors.absent')
                    : drifted ? t('compat.behaviors.drift') : t('compat.behaviors.present')
                const notes = item.missingMarkerNotes || []
                const markers = notes.length
                  ? notes.map(function (note) { return String(note.needle || '') + '（' + String(note.why || '') + '）' }).join('；')
                  : (item.missingMarkers || []).join('、')
                const detail = optionalAbsent
                  ? t('compat.behaviors.optionalWhy', { feature: item.feature || '', impact: item.impact || '' })
                  : missing
                    ? t('compat.behaviors.absentWhy', { feature: item.feature || '', impact: item.impact || '' })
                    : drifted
                      ? t('compat.behaviors.driftWhy', { feature: item.feature || '', markers: markers, impact: item.impact || '' })
                      : t('compat.behaviors.presentWhy', { feature: item.feature || '' })
                return React.createElement('div', { className: 'dsm-compat-mod-row', key: item.package },
                  React.createElement('span', { className: 'dsm-compat-name dsm-compat-mod' }, item.package),
                  React.createElement('span', { className: 'dsm-compat-pill ' + cls }, pill),
                  React.createElement('span', { className: 'dsm-compat-mod dsm-compat-mod-self' },
                    React.createElement('span', { className: 'dsm-compat-label' }, t('compat.reason')), detail))
              }))))
        }

        // 宿主客户端 UI 契约：模块加载器 / 插槽名 / 客户端服务都在宿主客户端 bundle 里；
        // 服务端看不见浏览器，只能核对字符串标记。缺失只说明「该人工复核」，不是已坏。
        const clientUiPackages = (data && data.clientUi && data.clientUi.packages) || []
        if (clientUiPackages.length) {
          push(section(t('compat.clientUi'), t('compat.clientUi.hint'),
            React.createElement('div', { className: 'dsm-compat-mod-list dsm-compat-cards' },
              clientUiPackages.map(function (item) {
                const missing = item.resolved === null
                const optionalAbsent = missing && item.optional === true
                const drifted = !missing && (item.missingMarkers || []).length > 0
                const cls = optionalAbsent ? ''
                  : missing ? 'dsm-compat-pill-bad'
                    : drifted ? 'dsm-compat-pill-warn' : 'dsm-compat-pill-ok'
                const pill = optionalAbsent ? t('compat.clientUi.optional')
                  : missing ? t('compat.clientUi.absent')
                    : drifted ? t('compat.clientUi.drift') : t('compat.clientUi.present')
                const notes = item.missingMarkerNotes || []
                const markers = notes.length
                  ? notes.map(function (note) { return String(note.needle || '') + '（' + String(note.why || '') + '）' }).join('；')
                  : (item.missingMarkers || []).join('、')
                const detail = optionalAbsent
                  ? t('compat.clientUi.optionalWhy', { feature: item.feature || '', impact: item.impact || '' })
                  : missing
                    ? t('compat.clientUi.absentWhy', { feature: item.feature || '', impact: item.impact || '' })
                    : drifted
                      ? t('compat.clientUi.driftWhy', { feature: item.feature || '', markers: markers, impact: item.impact || '' })
                      : t('compat.clientUi.presentWhy', { feature: item.feature || '' })
                return React.createElement('div', { className: 'dsm-compat-mod-row', key: item.package },
                  React.createElement('span', { className: 'dsm-compat-name dsm-compat-mod' }, item.package),
                  React.createElement('span', { className: 'dsm-compat-pill ' + cls }, pill),
                  React.createElement('span', { className: 'dsm-compat-mod dsm-compat-mod-self' },
                    React.createElement('span', { className: 'dsm-compat-label' }, t('compat.reason')), detail))
              }))))
        }

        // 归档宿主的说明排最前 —— 它解释的正是这一排「无法比较」的成因，而且必须讲明白
        // **不要去跑 host-deps --fix**：那条命令会把插件的依赖指向 npx 缓存里另一个版本。
        if (asarNote) {
          const count = asarPackages.length
          const version = asarNote.hostVersion || '?'
          push(React.createElement('p', { className: 'dsm-help' },
            t('compat.modules.asarHost')
              .replace('{name}', String(asarNote.asarName || 'app.asar'))
              .replace('{count}', String(count))
              .replace('{version}', version)))
          push(React.createElement('p', { className: 'dsm-help' },
            t('compat.modules.asarHostPackages')
              .replace('{count}', String(count))
              .replace('{version}', version)
              .replace('{names}', asarNames.join('、'))))
        }
        if (unverified.length) {
          push(React.createElement('p', { className: 'dsm-help' },
            t('compat.modules.unverified')
              .replace('{count}', String(unverified.length))
              .replace('{names}', unverified.join('、'))))
        }
        // 路径取不到真实形态：这一格是「比不了」，不是「两份拷贝」。必须把原因摆出来 ——
        // 否则用户只会看到一排「无法比较」，而不知道是路径/权限的问题（issue #1）。
        const realpathNote = identityNotes.filter(function (note) {
          return note && note.kind === 'realpath'
        })[0]
        if (realpathNote) {
          const failures = realpathNote.failures || []
          const names = failures.map(function (item) { return String(item && item.name || '') })
          const sideText = function (side) {
            return failures.filter(function (item) { return item && item.side === side })
              .map(function (item) { return String(item && item.path || '') + '（' + String(item && item.reason || '') + '）' })
              .join('；')
          }
          push(React.createElement('p', { className: 'dsm-help' },
            t('compat.modules.realpath')
              .replace('{count}', String(failures.length))
              .replace('{names}', names.join('、'))))
          push(React.createElement('p', { className: 'dsm-help' },
            t('compat.modules.realpathSides')
              .replace('{host}', sideText('host') || t('compat.modules.realpathNone'))
              .replace('{plugin}', sideText('plugin') || t('compat.modules.realpathNone'))))
        }

        // 命令行体检那句只在源码检出时说：npm 安装形态不带 scripts/，指过去是条走不通的路。
        if (data && data.sourceInstall === true) {
          push(React.createElement('p', { className: 'dsm-help' },
            t('compat.hint.doctor'),
            React.createElement('code', { className: 'dsm-compat-code' }, ' node scripts/doctor.mjs')))
        }
      }

