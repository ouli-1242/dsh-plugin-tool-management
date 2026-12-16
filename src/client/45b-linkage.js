        // ---------- 联动页：触发 → 动作 规则（全局一份，动作落在触发发生的作用域层） ----------
        var LINKAGE_DOMAINS = ['mcp', 'skills', 'subagents', 'quickPrompts', 'memory']

        function linkageTriggerText(t, trigger) {
          if (!trigger || typeof trigger !== 'object') return ''
          if (trigger.kind === 'toggle') {
            return t('linkage.summary.trigger.toggle', {
              domain: t('linkage.domain.' + trigger.domain),
              key: String(trigger.key || ''),
              state: t(trigger.on ? 'linkage.summary.on' : 'linkage.summary.off'),
            })
          }
          if (trigger.kind === 'scene') {
            return t('linkage.summary.trigger.scene', {
              scene: String(trigger.scene || ''),
              action: t(trigger.action === 'exit' ? 'linkage.scene.exit' : 'linkage.scene.enter'),
            })
          }
          if (trigger.kind === 'workspace') {
            return t('linkage.summary.trigger.workspace', { workspace: String(trigger.workspace || '') })
          }
          return ''
        }

        function linkageActionText(t, action) {
          if (!action || typeof action !== 'object') return ''
          if (action.kind === 'toggle') {
            return t('linkage.summary.action.toggle', {
              domain: t('linkage.domain.' + action.domain),
              key: String(action.key || ''),
              state: t(action.enabled ? 'linkage.summary.on' : 'linkage.summary.off'),
            })
          }
          if (action.kind === 'scene') {
            return action.action === 'exit'
              ? t('linkage.summary.action.scene.exit')
              : t('linkage.summary.action.scene.enter', { scene: String(action.scene || '') })
          }
          if (action.kind === 'prompt') {
            return action.action === 'unapply'
              ? t('linkage.summary.action.prompt.unapply')
              : t('linkage.summary.action.prompt.apply', { presetId: String(action.presetId || '') })
          }
          return ''
        }

        function linkageItemOptions(catalog, domain, current) {
          var list = catalog && catalog.toggle && Array.isArray(catalog.toggle[domain]) ? catalog.toggle[domain] : []
          var out = list.map(function (item) {
            var key = String((item && item.key) || '')
            var label = String((item && item.label) || key)
            var hint = item && item.hint ? String(item.hint) : ''
            return { value: key, label: label === key ? key : label + ' — ' + key, title: hint || key }
          })
          var cur = String(current || '')
          if (cur !== '' && !out.some(function (o) { return o.value === cur })) out.unshift({ value: cur, label: cur, title: cur })
          return out
        }

        function linkageSceneOptions(catalog, current) {
          var list = catalog && Array.isArray(catalog.scenes) ? catalog.scenes : []
          var out = list.map(function (name) { var s = String(name); return { value: s, label: s, title: s } })
          var cur = String(current || '')
          if (cur !== '' && !out.some(function (o) { return o.value === cur })) out.unshift({ value: cur, label: cur, title: cur })
          return out
        }

        function linkageWorkspaceOptions(catalog, current) {
          var list = catalog && Array.isArray(catalog.workspaces) ? catalog.workspaces : []
          var out = list.map(function (item) {
            var key = String((item && item.key) || '')
            var label = item && item.label ? String(item.label) : key
            return { value: key, label: label === key ? key : label + ' — ' + key, title: String((item && item.hint) || key) }
          })
          var cur = String(current || '')
          if (cur !== '' && !out.some(function (o) { return o.value === cur })) out.unshift({ value: cur, label: cur, title: cur })
          return out
        }

        function linkagePresetOptions(catalog, current) {
          var list = catalog && Array.isArray(catalog.presets) ? catalog.presets : []
          var out = list.map(function (item) {
            var key = String((item && item.key) || '')
            return { value: key, label: key, title: String((item && item.hint) || key) }
          })
          var cur = String(current || '')
          if (cur !== '' && !out.some(function (o) { return o.value === cur })) out.unshift({ value: cur, label: cur, title: cur })
          return out
        }

        function linkageDefaultDomain(catalog) {
          for (var i = 0; i < LINKAGE_DOMAINS.length; i += 1) {
            var list = catalog && catalog.toggle && Array.isArray(catalog.toggle[LINKAGE_DOMAINS[i]]) ? catalog.toggle[LINKAGE_DOMAINS[i]] : []
            if (list.length) return LINKAGE_DOMAINS[i]
          }
          return 'mcp'
        }

        function linkageFirstKey(catalog, domain) {
          var list = catalog && catalog.toggle && Array.isArray(catalog.toggle[domain]) ? catalog.toggle[domain] : []
          return list.length ? String((list[0] && list[0].key) || '') : ''
        }

        function linkageFirstScene(catalog) {
          return catalog && Array.isArray(catalog.scenes) && catalog.scenes.length ? String(catalog.scenes[0]) : ''
        }

        function linkageFirstPreset(catalog) {
          return catalog && Array.isArray(catalog.presets) && catalog.presets.length ? String((catalog.presets[0] && catalog.presets[0].key) || '') : ''
        }

        function linkageFirstWorkspace(catalog) {
          return catalog && Array.isArray(catalog.workspaces) && catalog.workspaces.length ? String((catalog.workspaces[0] && catalog.workspaces[0].key) || '') : ''
        }

        function linkageDefaultTrigger(catalog) {
          var domain = linkageDefaultDomain(catalog)
          return {
            kind: 'toggle', domain: domain, key: linkageFirstKey(catalog, domain), on: true,
            scene: linkageFirstScene(catalog), sceneAction: 'enter', workspace: linkageFirstWorkspace(catalog),
          }
        }

        function linkageDefaultAction(catalog) {
          var domain = linkageDefaultDomain(catalog)
          return {
            kind: 'toggle', domain: domain, key: linkageFirstKey(catalog, domain), enabled: true,
            sceneAction: 'enter', scene: linkageFirstScene(catalog),
            promptAction: 'apply', presetId: linkageFirstPreset(catalog),
          }
        }

        function linkageEmptyForm(catalog) {
          return {
            id: '', name: '', enabled: true, error: null,
            trigger: linkageDefaultTrigger(catalog),
            actions: [linkageDefaultAction(catalog)],
          }
        }

        function linkageFormFromRule(rule, catalog) {
          var tr = rule && rule.trigger && typeof rule.trigger === 'object' ? rule.trigger : {}
          var trigger = {
            kind: tr.kind === 'scene' || tr.kind === 'workspace' ? tr.kind : 'toggle',
            domain: LINKAGE_DOMAINS.indexOf(tr.domain) >= 0 ? tr.domain : 'mcp',
            key: String(tr.key || ''),
            on: tr.on !== false,
            scene: String(tr.scene || ''),
            sceneAction: tr.action === 'exit' ? 'exit' : 'enter',
            workspace: String(tr.workspace || ''),
          }
          var actions = (Array.isArray(rule && rule.actions) ? rule.actions : []).map(function (a) {
            if (a && a.kind === 'scene') {
              return {
                kind: 'scene', domain: 'mcp', key: '', enabled: true,
                sceneAction: a.action === 'exit' ? 'exit' : 'enter', scene: String(a.scene || ''),
                promptAction: 'apply', presetId: '',
              }
            }
            if (a && a.kind === 'prompt') {
              return {
                kind: 'prompt', domain: 'mcp', key: '', enabled: true,
                sceneAction: 'enter', scene: '',
                promptAction: a.action === 'unapply' ? 'unapply' : 'apply', presetId: String(a.presetId || ''),
              }
            }
            return {
              kind: 'toggle',
              domain: LINKAGE_DOMAINS.indexOf(a && a.domain) >= 0 ? a.domain : 'mcp',
              key: String((a && a.key) || ''),
              enabled: !(a && a.enabled === false),
              sceneAction: 'enter', scene: '', promptAction: 'apply', presetId: '',
            }
          })
          return {
            id: String((rule && rule.id) || ''),
            name: String((rule && rule.name) || ''),
            enabled: !(rule && rule.enabled === false),
            trigger: trigger,
            actions: actions.length ? actions : [linkageDefaultAction(catalog)],
            error: null,
          }
        }

        function linkageTriggerValid(trigger) {
          if (!trigger || typeof trigger !== 'object') return false
          if (trigger.kind === 'toggle') return LINKAGE_DOMAINS.indexOf(trigger.domain) >= 0 && String(trigger.key || '') !== ''
          if (trigger.kind === 'scene') return String(trigger.scene || '') !== ''
          if (trigger.kind === 'workspace') return String(trigger.workspace || '') !== ''
          return false
        }

        function linkageActionValid(action) {
          if (!action || typeof action !== 'object') return false
          if (action.kind === 'toggle') return LINKAGE_DOMAINS.indexOf(action.domain) >= 0 && String(action.key || '') !== ''
          if (action.kind === 'scene') return action.sceneAction === 'exit' || String(action.scene || '') !== ''
          if (action.kind === 'prompt') return action.promptAction === 'unapply' || String(action.presetId || '') !== ''
          return false
        }

        function linkageFormValid(form) {
          return !!form && linkageTriggerValid(form.trigger) && Array.isArray(form.actions) && form.actions.length > 0 && form.actions.every(linkageActionValid)
        }

        function linkageTriggerPayload(trigger) {
          if (trigger.kind === 'toggle') return { kind: 'toggle', domain: trigger.domain, key: String(trigger.key), on: trigger.on === true }
          if (trigger.kind === 'scene') return { kind: 'scene', scene: String(trigger.scene), action: trigger.sceneAction === 'exit' ? 'exit' : 'enter' }
          return { kind: 'workspace', workspace: String(trigger.workspace) }
        }

        function linkageActionPayload(action) {
          if (action.kind === 'toggle') return { kind: 'toggle', domain: action.domain, key: String(action.key), enabled: action.enabled === true }
          if (action.kind === 'scene') return action.sceneAction === 'exit' ? { kind: 'scene', action: 'exit' } : { kind: 'scene', action: 'enter', scene: String(action.scene) }
          return action.promptAction === 'unapply' ? { kind: 'prompt', action: 'unapply' } : { kind: 'prompt', action: 'apply', presetId: String(action.presetId) }
        }

        function LinkageSelect(props) {
          if (!props.options || !props.options.length) {
            return h('input', {
              className: 'dsm-control', value: props.value || '', placeholder: props.placeholder || '',
              disabled: props.disabled === true, 'aria-label': props.ariaLabel || props.placeholder || '',
              onChange: function (e) { props.onChange(e.target.value) },
            })
          }
          return h(SourceSelect, {
            options: props.options, value: props.value || '', onChange: props.onChange,
            disabled: props.disabled === true, ariaLabel: props.ariaLabel || props.placeholder || '',
          })
        }

        function linkageSeg(value, choices, onChange, disabled, ariaLabel) {
          return h('div', { className: 'dsm-form-seg', role: 'group', 'aria-label': ariaLabel || '' }, choices.map(function (choice) {
            return h('button', {
              key: String(choice.value), type: 'button',
              'aria-pressed': String(value) === String(choice.value) ? 'true' : 'false',
              disabled: disabled === true,
              onClick: function () { onChange(choice.value) },
            }, choice.label)
          }))
        }

        function linkageIcon(name) {
          var paths = {
            bolt: 'M9.2 1.8L3.6 8.8h4L6.8 14.2l5.6-7H8.3z',
            arrow: 'M2.5 8h10.5M9.5 4.2L13 8l-3.5 3.8',
            plus: 'M8 3v10M3 8h10',
            close: 'M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6',
            down: 'M8 3v9.5M4.5 9.2L8 12.8l3.5-3.6',
          }
          return h('svg', {
            className: 'dsm-linkage-svg', viewBox: '0 0 16 16', width: 14, height: 14,
            'aria-hidden': 'true', focusable: 'false',
          }, h('path', {
            d: paths[name] || '', fill: 'none', stroke: 'currentColor',
            'stroke-width': 1.6, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
          }))
        }

        function linkageField(label, control) {
          return h('div', { className: 'dsm-linkage-field' },
            h('span', { className: 'dsm-linkage-field-label' }, label),
            control)
        }

        function LinkagePage() {
          var state = React.useState({ loading: true, error: null, rules: [], catalog: null, anyLocked: false })
          var data = state[0], setData = state[1]
          var bs = React.useState(null)
          var busy = bs[0], setBusy = bs[1]
          var rs = React.useState(null)
          var result = rs[0], setResult = rs[1]
          var ms = React.useState(null)
          var modal = ms[0], setModal = ms[1]
          var fs = React.useState(null)
          var form = fs[0], setForm = fs[1]

          function refresh(silent) {
            if (!silent) setData(function (prev) { return Object.assign({}, prev, { loading: true, error: null }) })
            Promise.all([
              apiCall('linkage-list', {}).catch(function (e) { return { ok: false, error: errMsg(e) } }),
              apiCall('linkage-catalog', {}).catch(function (e) { return { ok: false, error: errMsg(e) } }),
            ]).then(function (pair) {
              var listRes = pair[0], catRes = pair[1]
              setData(function (prev) {
                if (!listRes || listRes.ok === false) {
                  return { loading: false, error: translateError(t, listRes), rules: prev.rules, catalog: prev.catalog, anyLocked: prev.anyLocked }
                }
                return {
                  loading: false, error: null,
                  rules: Array.isArray(listRes.rules) ? listRes.rules : [],
                  catalog: catRes && catRes.ok !== false && catRes.catalog ? catRes.catalog : prev.catalog,
                  anyLocked: listRes.anyLocked === true,
                }
              })
            })
          }

          React.useEffect(function () { refresh() }, [])
          React.useEffect(function () {
            if (!result || result.ok !== true) return undefined
            var timer = setTimeout(function () { setResult(null) }, 2600)
            return function () { clearTimeout(timer) }
          }, [result])

          function ruleLabel(rule) {
            return rule && rule.name ? String(rule.name) : t('linkage.unnamed')
          }

          function openCreate() {
            if (busy !== null || data.anyLocked) return
            setResult(null)
            setForm(linkageEmptyForm(data.catalog))
            setModal({ type: 'edit', create: true })
          }

          function openEdit(rule) {
            if (busy !== null || data.anyLocked) return
            setResult(null)
            setForm(linkageFormFromRule(rule, data.catalog))
            setModal({ type: 'edit', create: false, rule: rule })
          }

          function closeEditor() {
            if (busy === 'save') return
            setModal(null)
            setForm(null)
          }

          function patchForm(patch) {
            setForm(function (prev) { return prev ? Object.assign({}, prev, patch, { error: null }) : prev })
          }

          function patchTrigger(patch) {
            setForm(function (prev) {
              return prev ? Object.assign({}, prev, { error: null, trigger: Object.assign({}, prev.trigger, patch) }) : prev
            })
          }

          function patchAction(index, patch) {
            setForm(function (prev) {
              if (!prev) return prev
              var actions = prev.actions.slice()
              actions[index] = Object.assign({}, actions[index], patch)
              return Object.assign({}, prev, { error: null, actions: actions })
            })
          }

          function setTriggerKind(kind) {
            var catalog = data.catalog
            setForm(function (prev) {
              if (!prev) return prev
              var trigger = Object.assign({}, prev.trigger, { kind: kind })
              if (kind === 'toggle') {
                if (LINKAGE_DOMAINS.indexOf(trigger.domain) < 0) trigger.domain = linkageDefaultDomain(catalog)
                if (!trigger.key) trigger.key = linkageFirstKey(catalog, trigger.domain)
              } else if (kind === 'scene') {
                if (!trigger.scene) trigger.scene = linkageFirstScene(catalog)
              } else if (kind === 'workspace') {
                if (!trigger.workspace) trigger.workspace = linkageFirstWorkspace(catalog)
              }
              return Object.assign({}, prev, { error: null, trigger: trigger })
            })
          }

          function setTriggerDomain(domain) {
            var catalog = data.catalog
            setForm(function (prev) {
              if (!prev) return prev
              var trigger = Object.assign({}, prev.trigger, { domain: domain })
              var options = linkageItemOptions(catalog, domain, '')
              if (!trigger.key || !options.some(function (o) { return o.value === trigger.key })) {
                trigger.key = options.length ? options[0].value : ''
              }
              return Object.assign({}, prev, { error: null, trigger: trigger })
            })
          }

          function setActionKind(index, kind) {
            var catalog = data.catalog
            setForm(function (prev) {
              if (!prev) return prev
              var actions = prev.actions.slice()
              var action = Object.assign({}, actions[index], { kind: kind })
              if (kind === 'toggle') {
                if (LINKAGE_DOMAINS.indexOf(action.domain) < 0) action.domain = linkageDefaultDomain(catalog)
                if (!action.key) action.key = linkageFirstKey(catalog, action.domain)
              } else if (kind === 'scene') {
                if (!action.scene) action.scene = linkageFirstScene(catalog)
              } else if (kind === 'prompt') {
                if (!action.presetId) action.presetId = linkageFirstPreset(catalog)
              }
              actions[index] = action
              return Object.assign({}, prev, { error: null, actions: actions })
            })
          }

          function setActionDomain(index, domain) {
            var catalog = data.catalog
            setForm(function (prev) {
              if (!prev) return prev
              var actions = prev.actions.slice()
              var action = Object.assign({}, actions[index], { domain: domain })
              var options = linkageItemOptions(catalog, domain, '')
              if (!action.key || !options.some(function (o) { return o.value === action.key })) {
                action.key = options.length ? options[0].value : ''
              }
              actions[index] = action
              return Object.assign({}, prev, { error: null, actions: actions })
            })
          }

          function addAction() {
            setForm(function (prev) {
              if (!prev || prev.actions.length >= 16) return prev
              return Object.assign({}, prev, { error: null, actions: prev.actions.concat([linkageDefaultAction(data.catalog)]) })
            })
          }

          function removeAction(index) {
            setForm(function (prev) {
              if (!prev || prev.actions.length <= 1) return prev
              return Object.assign({}, prev, { error: null, actions: prev.actions.filter(function (_, i) { return i !== index }) })
            })
          }

          function submitForm() {
            if (!form || !linkageFormValid(form) || busy === 'save' || data.anyLocked) return
            setBusy('save')
            var payload = {
              name: String(form.name || '').trim(),
              enabled: form.enabled !== false,
              trigger: linkageTriggerPayload(form.trigger),
              actions: form.actions.map(linkageActionPayload),
            }
            if (form.id) payload.id = form.id
            apiCall('linkage-save', payload).then(function (res) {
              setBusy(null)
              if (!res || res.ok === false) {
                setForm(function (prev) { return prev ? Object.assign({}, prev, { error: translateError(t, res) }) : prev })
                return
              }
              setModal(null)
              setForm(null)
              setResult({ ok: true, text: t('linkage.saved') })
              if (Array.isArray(res.rules)) setData(function (prev) { return Object.assign({}, prev, { rules: res.rules }) })
              else refresh(true)
            }).catch(function (e) {
              setBusy(null)
              setForm(function (prev) { return prev ? Object.assign({}, prev, { error: errMsg(e) }) : prev })
            })
          }

          function toggleRule(rule) {
            if (busy !== null || data.anyLocked) return
            setResult(null)
            setBusy('toggle:' + rule.id)
            var next = rule.enabled !== true
            apiCall('linkage-toggle', { id: rule.id, enabled: next }).then(function (res) {
              setBusy(null)
              if (!res || res.ok === false) { setResult({ ok: false, text: translateError(t, res) }); return }
              if (Array.isArray(res.rules)) setData(function (prev) { return Object.assign({}, prev, { rules: res.rules }) })
              else refresh(true)
            }).catch(function (e) {
              setBusy(null)
              setResult({ ok: false, text: errMsg(e) })
            })
          }

          function confirmDelete(rule) {
            if (!rule || busy !== null || data.anyLocked) return
            setBusy('delete')
            apiCall('linkage-remove', { id: rule.id }).then(function (res) {
              setBusy(null)
              setModal(null)
              if (!res || res.ok === false) { setResult({ ok: false, text: translateError(t, res) }); return }
              setResult({ ok: true, text: t('linkage.deleted') })
              if (Array.isArray(res.rules)) setData(function (prev) { return Object.assign({}, prev, { rules: res.rules }) })
              else refresh(true)
            }).catch(function (e) {
              setBusy(null)
              setModal(null)
              setResult({ ok: false, text: errMsg(e) })
            })
          }

          function renderTriggerFields() {
            var trigger = form.trigger
            var catalog = data.catalog
            var disabled = busy === 'save' || data.anyLocked
            if (trigger.kind === 'toggle') {
              return h('div', { className: 'dsm-linkage-fields dsm-linkage-fields-toggle' },
                linkageField(t('linkage.field.domain'), h(SourceSelect, {
                  options: LINKAGE_DOMAINS.map(function (d) { return { value: d, label: t('linkage.domain.' + d) } }),
                  value: trigger.domain, disabled: disabled, ariaLabel: t('linkage.field.domain'),
                  onChange: function (v) { if (!disabled) setTriggerDomain(v) },
                })),
                linkageField(t('linkage.field.key'), h(LinkageSelect, {
                  options: linkageItemOptions(catalog, trigger.domain, trigger.key), value: trigger.key,
                  disabled: disabled, placeholder: t('linkage.field.key.placeholder'), ariaLabel: t('linkage.field.key'),
                  onChange: function (v) { if (!disabled) patchTrigger({ key: v }) },
                })),
                linkageField(t('linkage.field.on'), linkageSeg(trigger.on === true, [
                  { value: true, label: t('linkage.field.on.true') },
                  { value: false, label: t('linkage.field.on.false') },
                ], function (v) { if (!disabled) patchTrigger({ on: v === true }) }, disabled, t('linkage.field.on'))))
            }
            if (trigger.kind === 'scene') {
              return h('div', { className: 'dsm-linkage-fields dsm-linkage-fields-select-seg' },
                linkageField(t('linkage.field.scene'), h(LinkageSelect, {
                  options: linkageSceneOptions(catalog, trigger.scene), value: trigger.scene,
                  disabled: disabled, placeholder: t('linkage.field.scene.placeholder'), ariaLabel: t('linkage.field.scene'),
                  onChange: function (v) { if (!disabled) patchTrigger({ scene: v }) },
                })),
                linkageField(t('linkage.field.scene.action'), linkageSeg(trigger.sceneAction, [
                  { value: 'enter', label: t('linkage.scene.enter') },
                  { value: 'exit', label: t('linkage.scene.exit') },
                ], function (v) { if (!disabled) patchTrigger({ sceneAction: v }) }, disabled, t('linkage.field.scene.action'))))
            }
            return h('div', { className: 'dsm-linkage-fields dsm-linkage-fields-single' },
              linkageField(t('linkage.field.workspace'), h(LinkageSelect, {
                options: linkageWorkspaceOptions(catalog, trigger.workspace), value: trigger.workspace,
                disabled: disabled, placeholder: t('linkage.field.workspace.placeholder'), ariaLabel: t('linkage.field.workspace'),
                onChange: function (v) { if (!disabled) patchTrigger({ workspace: v }) },
              })))
          }

          function renderActionFields(action, index) {
            var catalog = data.catalog
            var disabled = busy === 'save' || data.anyLocked
            var removeLabel = t('linkage.action.removeN', { n: index + 1 })
            var head = h('div', { className: 'dsm-linkage-card-head' },
              h('span', { className: 'dsm-linkage-card-title' },
                h('span', { className: 'dsm-linkage-icon-badge' }, linkageIcon('arrow')),
                t('linkage.action.index', { n: index + 1 })),
              h('div', { className: 'dsm-linkage-card-tools' },
                linkageSeg(action.kind, [
                  { value: 'toggle', label: t('linkage.action.kind.toggle') },
                  { value: 'scene', label: t('linkage.action.kind.scene') },
                  { value: 'prompt', label: t('linkage.action.kind.prompt') },
                ], function (kind) { if (!disabled) setActionKind(index, kind) }, disabled, t('linkage.field.action.kind')),
                form.actions.length > 1
                  ? h('button', {
                      type: 'button', className: 'dsm-linkage-iconbtn', disabled: disabled,
                      'aria-label': removeLabel, title: removeLabel,
                      onClick: function () { removeAction(index) },
                    }, linkageIcon('close'))
                  : null))
            var body
            if (action.kind === 'toggle') {
              body = h('div', { className: 'dsm-linkage-fields dsm-linkage-fields-toggle' },
                linkageField(t('linkage.field.domain'), h(SourceSelect, {
                  options: LINKAGE_DOMAINS.map(function (d) { return { value: d, label: t('linkage.domain.' + d) } }),
                  value: action.domain, disabled: disabled, ariaLabel: t('linkage.field.domain'),
                  onChange: function (v) { if (!disabled) setActionDomain(index, v) },
                })),
                linkageField(t('linkage.field.key'), h(LinkageSelect, {
                  options: linkageItemOptions(catalog, action.domain, action.key), value: action.key,
                  disabled: disabled, placeholder: t('linkage.field.key.placeholder'), ariaLabel: t('linkage.field.key'),
                  onChange: function (v) { if (!disabled) patchAction(index, { key: v }) },
                })),
                linkageField(t('linkage.field.enabled'), linkageSeg(action.enabled === true, [
                  { value: true, label: t('linkage.field.enabled.true') },
                  { value: false, label: t('linkage.field.enabled.false') },
                ], function (v) { if (!disabled) patchAction(index, { enabled: v === true }) }, disabled, t('linkage.field.enabled'))))
            } else if (action.kind === 'scene') {
              body = h('div', { className: 'dsm-linkage-fields dsm-linkage-fields-seg-select' },
                linkageField(t('linkage.field.scene.action'), linkageSeg(action.sceneAction, [
                  { value: 'enter', label: t('linkage.scene.enter') },
                  { value: 'exit', label: t('linkage.scene.exit') },
                ], function (v) { if (!disabled) patchAction(index, { sceneAction: v }) }, disabled, t('linkage.field.scene.action'))),
                action.sceneAction === 'exit' ? null : linkageField(t('linkage.field.scene'), h(LinkageSelect, {
                  options: linkageSceneOptions(catalog, action.scene), value: action.scene,
                  disabled: disabled, placeholder: t('linkage.field.scene.placeholder'), ariaLabel: t('linkage.field.scene'),
                  onChange: function (v) { if (!disabled) patchAction(index, { scene: v }) },
                })))
            } else {
              body = h('div', { className: 'dsm-linkage-fields dsm-linkage-fields-seg-select' },
                linkageField(t('linkage.field.prompt.action'), linkageSeg(action.promptAction, [
                  { value: 'apply', label: t('linkage.prompt.apply') },
                  { value: 'unapply', label: t('linkage.prompt.unapply') },
                ], function (v) { if (!disabled) patchAction(index, { promptAction: v }) }, disabled, t('linkage.field.prompt.action'))),
                action.promptAction === 'unapply' ? null : linkageField(t('linkage.field.preset'), h(LinkageSelect, {
                  options: linkagePresetOptions(catalog, action.presetId), value: action.presetId,
                  disabled: disabled, placeholder: t('linkage.field.preset.placeholder'), ariaLabel: t('linkage.field.preset'),
                  onChange: function (v) { if (!disabled) patchAction(index, { presetId: v }) },
                })))
            }
            return h('div', { key: index, className: 'dsm-linkage-card dsm-linkage-card-action' }, head, body)
          }

          function renderEditor() {
            var disabled = busy === 'save' || data.anyLocked
            var valid = linkageFormValid(form)
            return h(Modal, {
              key: 'linkage-edit', wide: true, className: 'dsm-linkage-modal',
              title: form.id ? t('linkage.edit.title') : t('linkage.create.title'),
              closeLabel: t('btn.close'), onClose: closeEditor,
            },
              h('div', { className: 'dsm-form dsm-linkage-form' },
                h('div', { className: 'dsm-linkage-top' },
                  h('input', {
                    className: 'dsm-control dsm-linkage-name', value: form.name, disabled: disabled,
                    // 与后端规则名校验上限一致，避免保存时被截断
                    maxLength: 80,
                    placeholder: t('linkage.field.name.placeholder'),
                    'aria-label': t('linkage.field.name'),
                    onChange: function (e) { patchForm({ name: e.target.value }) },
                  }),
                  h('div', { className: 'dsm-linkage-enabled' },
                    h('span', { className: 'dsm-linkage-enabled-label' }, t('linkage.field.ruleEnabled')),
                    h(Switch, {
                      on: form.enabled !== false, disabled: disabled,
                      label: t('linkage.field.ruleEnabled'), title: t('linkage.field.ruleEnabled'),
                      onClick: function () { if (!disabled) patchForm({ enabled: !(form.enabled !== false) }) },
                    }))),
                h('div', { className: 'dsm-linkage-card dsm-linkage-card-trigger' },
                  h('div', { className: 'dsm-linkage-card-head' },
                    h('span', { className: 'dsm-linkage-card-title' },
                      h('span', { className: 'dsm-linkage-icon-badge' }, linkageIcon('bolt')),
                      t('linkage.field.trigger')),
                    h('div', { className: 'dsm-linkage-card-tools' },
                      linkageSeg(form.trigger.kind, [
                        { value: 'toggle', label: t('linkage.trigger.kind.toggle') },
                        { value: 'scene', label: t('linkage.trigger.kind.scene') },
                        { value: 'workspace', label: t('linkage.trigger.kind.workspace') },
                      ], function (kind) { if (!disabled) setTriggerKind(kind) }, disabled, t('linkage.trigger.kind')))),
                  renderTriggerFields()),
                h('div', { className: 'dsm-linkage-connector', 'aria-hidden': 'true' },
                  h('span', { className: 'dsm-linkage-connector-dot' }, linkageIcon('down'))),
                h('div', { className: 'dsm-linkage-actions-section' },
                  h('div', { className: 'dsm-linkage-actions-head' },
                    h('span', { className: 'dsm-linkage-card-title' },
                      h('span', { className: 'dsm-linkage-icon-badge' }, linkageIcon('arrow')),
                      t('linkage.field.actions')),
                    h('button', {
                      type: 'button', className: 'dsm-linkage-add-btn',
                      disabled: disabled || form.actions.length >= 16, onClick: addAction,
                    }, linkageIcon('plus'), h('span', null, t('linkage.action.add')))),
                  h('div', { className: 'dsm-linkage-action-list' }, form.actions.map(renderActionFields))),
                form.error ? h('div', { className: 'dsm-feedback dsm-error', role: 'alert' }, String(form.error)) : null,
                data.anyLocked ? h('div', { className: 'dsm-feedback dsm-warning', role: 'status' }, t('linkage.locked')) : null,
                !valid && !form.error ? h('p', { className: 'dsm-help dsm-linkage-hint' }, t('linkage.form.incomplete')) : null),
              h('div', { className: 'dsm-modal-actions dsm-linkage-footer' },
                h('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: busy === 'save', onClick: closeEditor }, t('btn.cancel')),
                h('button', { type: 'button', className: 'dsm-btn dsm-linkage-save', disabled: disabled || !valid, onClick: submitForm }, t('btn.save'))))
          }

          function renderDelete() {
            var rule = modal.rule
            return h(Modal, {
              key: 'linkage-delete', className: 'dsm-modal-sm',
              title: t('linkage.delete.title'), closeLabel: t('btn.close'),
              onClose: function () { if (busy !== 'delete') setModal(null) },
            },
              h('p', { className: 'dsm-help' }, t('linkage.delete.desc', { name: ruleLabel(rule) })),
              h('div', { className: 'dsm-modal-actions' },
                h('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: busy === 'delete', onClick: function () { setModal(null) } }, t('btn.cancel')),
                h('button', { type: 'button', className: 'dsm-btn dsm-btn-danger', disabled: busy === 'delete' || data.anyLocked, onClick: function () { confirmDelete(rule) } }, t('btn.trash'))))
          }

          var enabledCount = data.rules.filter(function (rule) { return rule.enabled === true }).length
          var listNode
          if (data.loading && !data.rules.length) listNode = h(ListStates, { key: 'loading', t: t, state: 'loading' })
          else if (data.error && !data.rules.length) listNode = h(ListStates, { key: 'err', t: t, state: 'error', text: String(data.error), onRetry: function () { refresh() } })
          else if (!data.rules.length) {
            listNode = h(ListStates, {
              key: 'empty', t: t, state: 'empty', text: t('linkage.empty'),
              action: { label: t('linkage.new'), onClick: openCreate, disabled: busy !== null || data.anyLocked },
            })
          } else {
            listNode = h('div', { key: 'list', className: 'dsm-list' }, data.rules.map(function (rule) {
              var actionTexts = Array.isArray(rule.actions)
                ? rule.actions.map(function (action) { return linkageActionText(t, action) })
                : []
              var triggerText = linkageTriggerText(t, rule.trigger)
              var summary = triggerText + ' → ' + actionTexts.join(t('linkage.summary.sep'))
              var shown = actionTexts.slice(0, 3)
              var extra = actionTexts.length - shown.length
              var label = ruleLabel(rule)
              var chips = [
                h('span', { key: 'trigger', className: 'dsm-linkage-chip dsm-linkage-chip-trigger' }, triggerText),
                h('span', { key: 'arrow', className: 'dsm-linkage-flow-arrow', 'aria-hidden': 'true' }, '→'),
              ]
              shown.forEach(function (txt, i) {
                chips.push(h('span', { key: 'action-' + i, className: 'dsm-linkage-chip' }, txt))
              })
              if (extra > 0) chips.push(h('span', { key: 'more', className: 'dsm-linkage-chip dsm-linkage-chip-more' }, '+' + extra))
              return h(ListRow, {
                key: rule.id,
                dots: [h(StatusDot, { key: 'dot', tone: rule.enabled === true ? 'ok' : 'idle', title: rule.enabled === true ? t('linkage.enabled') : t('linkage.disabled') })],
                name: label,
                meta: h('div', { className: 'dsm-linkage-flow' + (rule.enabled === true ? '' : ' dsm-linkage-flow-off') }, chips),
                metaTitle: summary,
                side: h(Switch, {
                  on: rule.enabled === true, disabled: busy !== null || data.anyLocked,
                  label: t('linkage.toggle') + ' ' + label,
                  onClick: function () { toggleRule(rule) },
                }),
                actions: [h(RowMenu, {
                  key: 'menu', label: t('row.menu', { name: label }),
                  items: [
                    { key: 'edit', label: t('linkage.edit'), disabled: busy !== null || data.anyLocked, onClick: function () { openEdit(rule) } },
                    { key: 'delete', label: t('linkage.delete'), danger: true, disabled: busy !== null || data.anyLocked, onClick: function () { setResult(null); setModal({ type: 'delete', rule: rule }) } },
                  ],
                })],
              })
            }))
          }

          return h('section', { className: 'dsm-section' },
            h(PageHead, {
              title: t('linkage.title'),
              desc: t('linkage.desc'),
              stats: [
                [data.rules.length, t('linkage.stat.total')],
                [enabledCount, t('linkage.stat.enabled')],
              ],
              actions: [
                h('button', { key: 'new', type: 'button', className: 'dsm-btn', disabled: busy !== null || data.anyLocked, onClick: openCreate }, t('linkage.new')),
                h('button', { key: 'refresh', type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: busy !== null || data.loading, onClick: function () { refresh() } }, t('btn.refresh')),
              ],
            }),
            data.anyLocked ? h('div', { className: 'dsm-feedback dsm-warning', role: 'status' }, t('linkage.locked')) : null,
            h(Notice, { kind: result && result.warning ? 'warn' : result && result.ok ? 'ok' : 'err', text: result && result.text }),
            data.error ? h(Notice, { kind: 'err', text: String(data.error) }) : null,
            listNode,
            modal && modal.type === 'edit' && form ? renderEditor() : null,
            modal && modal.type === 'delete' ? renderDelete() : null)
        }
