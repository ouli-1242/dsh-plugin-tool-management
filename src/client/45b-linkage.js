        // ---------- 联动弹窗：一组条目同步开关（入口在场景页头） ----------
        var LINKAGE_DOMAINS = ['skills', 'mcp', 'scenes', 'prompts', 'subagents', 'memory']
        var LINKAGE_MEMBERS_MIN = 2
        var LINKAGE_MEMBERS_MAX = 16
        var LINKAGE_NAME_MAX = 80

        function linkageCatalogItems(catalog, domain) {
          return catalog && catalog.domains && Array.isArray(catalog.domains[domain]) ? catalog.domains[domain] : []
        }

        function linkageCatalogItem(catalog, member) {
          var list = linkageCatalogItems(catalog, member && member.domain)
          var key = String((member && member.key) || '')
          for (var i = 0; i < list.length; i += 1) {
            if (list[i] && String(list[i].key) === key) return list[i]
          }
          return null
        }

        function linkagePromptKey(key) {
          var s = String(key || '')
          if (s.indexOf('preset:') === 0) return { kind: 'preset', name: s.slice(7) }
          if (s.indexOf('quick:') === 0) return { kind: 'quick', name: s.slice(6) }
          return { kind: '', name: s }
        }

        function linkageItemDisplay(t, item) {
          if (!item) return ''
          var label = String(item.label || item.key || '')
          if (item.source && typeof item.source === 'object') {
            var sourceName = rootDisplayName(t, item.source)
            if (sourceName && sourceName !== label) return sourceName + ' · ' + label
          }
          return label
        }

        function linkageMemberName(t, catalog, member) {
          var domain = String((member && member.domain) || '')
          var item = linkageCatalogItem(catalog, member)
          if (domain === 'prompts') {
            var parsed = linkagePromptKey(member && member.key)
            var name = item && item.label ? String(item.label) : parsed.name
            var kind = t(parsed.kind === 'quick' ? 'linkage.prompt.kind.quick' : 'linkage.prompt.kind.preset')
            return t('linkage.member.prompt', { kind: kind, name: name })
          }
          var label = item ? linkageItemDisplay(t, item) : String((member && member.key) || '')
          var domainLabel = t('linkage.domain.' + domain)
          return t('linkage.member.item', { domain: domainLabel, name: label })
        }

        function linkageDefaultDomain(catalog) {
          for (var i = 0; i < LINKAGE_DOMAINS.length; i += 1) {
            if (linkageCatalogItems(catalog, LINKAGE_DOMAINS[i]).length > 0) return LINKAGE_DOMAINS[i]
          }
          return 'skills'
        }

        function linkagePickerLabel(t, domain, item) {
          var key = String((item && item.key) || '')
          var label = item ? linkageItemDisplay(t, item) : key
          if (domain === 'prompts') {
            var parsed = linkagePromptKey(key)
            var kind = t(parsed.kind === 'quick' ? 'linkage.prompt.kind.quick' : 'linkage.prompt.kind.preset')
            label = kind + ' · ' + (label || parsed.name)
          }
          return label
        }

        function linkagePickerDesc(domain, item) {
          if (domain === 'skills') return ''
          return item && item.hint ? String(item.hint) : ''
        }

        function linkageEmptyForm() {
          return { id: '', name: '', enabled: true, members: [], error: null }
        }

        function linkageFormFromGroup(group) {
          return {
            id: String((group && group.id) || ''),
            name: String((group && group.name) || ''),
            enabled: !(group && group.enabled === false),
            members: (Array.isArray(group && group.members) ? group.members : []).map(function (m) {
              return { domain: String((m && m.domain) || ''), key: String((m && m.key) || '') }
            }),
            error: null,
          }
        }

        function linkageFormValid(form) {
          if (!form || !Array.isArray(form.members)) return false
          if (form.members.length < LINKAGE_MEMBERS_MIN || form.members.length > LINKAGE_MEMBERS_MAX) return false
          var seen = {}
          for (var i = 0; i < form.members.length; i += 1) {
            var m = form.members[i]
            if (!m || LINKAGE_DOMAINS.indexOf(m.domain) < 0 || !m.key) return false
            var id = m.domain + '\u0000' + m.key
            if (seen[id]) return false
            seen[id] = true
          }
          return true
        }

        function LinkageModal(props) {
          var state = React.useState({ loading: true, error: null, groups: [], catalog: null })
          var data = state[0], setData = state[1]
          var bs = React.useState(null)
          var busy = bs[0], setBusy = bs[1]
          var rs = React.useState(null)
          var result = rs[0], setResult = rs[1]
          var vs = React.useState({ type: 'list' })
          var view = vs[0], setView = vs[1]
          var fs = React.useState(null)
          var form = fs[0], setForm = fs[1]
          var ds = React.useState('')
          var pickDomain = ds[0], setPickDomain = ds[1]
          var qs = React.useState('')
          var query = qs[0], setQuery = qs[1]

          var catalog = data.catalog
          var anyLocked = !!(catalog && catalog.anyLocked === true)
          var members = form && Array.isArray(form.members) ? form.members : []
          var activeDomain = LINKAGE_DOMAINS.indexOf(pickDomain) >= 0 ? pickDomain : linkageDefaultDomain(catalog)

          function refresh(silent) {
            if (!silent) setData(function (prev) { return Object.assign({}, prev, { loading: true, error: null }) })
            Promise.all([
              apiCall('linkage-list', {}).catch(function (e) { return { ok: false, error: errMsg(e) } }),
              apiCall('linkage-catalog', {}).catch(function (e) { return { ok: false, error: errMsg(e) } }),
            ]).then(function (pair) {
              var listRes = pair[0], catRes = pair[1]
              setData(function (prev) {
                if (!listRes || listRes.ok === false) {
                  return { loading: false, error: translateError(t, listRes), groups: prev.groups, catalog: prev.catalog }
                }
                return {
                  loading: false, error: null,
                  groups: Array.isArray(listRes.groups) ? listRes.groups : [],
                  catalog: catRes && catRes.ok !== false && catRes.catalog ? catRes.catalog : prev.catalog,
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

          function openCreate() {
            if (busy !== null || anyLocked) return
            setResult(null)
            setForm(linkageEmptyForm())
            setPickDomain(linkageDefaultDomain(data.catalog))
            setQuery('')
            setView({ type: 'edit', create: true })
          }

          function openEdit(group) {
            if (busy !== null || anyLocked) return
            setResult(null)
            var next = linkageFormFromGroup(group)
            setForm(next)
            var first = next.members.length ? next.members[0].domain : ''
            setPickDomain(LINKAGE_DOMAINS.indexOf(first) >= 0 ? first : linkageDefaultDomain(data.catalog))
            setQuery('')
            setView({ type: 'edit', create: false, group: group })
          }

          function backToList() {
            if (busy === 'save') return
            setView({ type: 'list' })
            setForm(null)
          }

          function closeView() {
            if (busy === 'save' || busy === 'delete') return
            if (view.type === 'list') props.onClose()
            else backToList()
          }

          function patchForm(patch) {
            setForm(function (prev) { return prev ? Object.assign({}, prev, patch, { error: null }) : prev })
          }

          function toggleMember(domain, key) {
            if (!form || busy === 'save' || anyLocked) return
            var exists = members.some(function (m) { return m && m.domain === domain && m.key === key })
            if (exists) {
              patchForm({ members: members.filter(function (m) { return !(m && m.domain === domain && m.key === key) }) })
              return
            }
            if (members.length >= LINKAGE_MEMBERS_MAX) return
            patchForm({ members: members.concat([{ domain: domain, key: key }]) })
          }

          function removeMember(index) {
            if (!form || busy === 'save' || anyLocked) return
            patchForm({ members: members.filter(function (_, i) { return i !== index }) })
          }

          function submitForm() {
            if (!form || !linkageFormValid(form) || busy === 'save' || anyLocked) return
            setBusy('save')
            var payload = {
              name: String(form.name || '').trim(),
              enabled: form.enabled !== false,
              members: form.members.map(function (m) { return { domain: m.domain, key: m.key } }),
            }
            if (form.id) payload.id = form.id
            apiCall('linkage-save', payload).then(function (res) {
              setBusy(null)
              if (!res || res.ok === false) {
                setForm(function (prev) { return prev ? Object.assign({}, prev, { error: translateError(t, res) }) : prev })
                return
              }
              setView({ type: 'list' })
              setForm(null)
              setResult({ ok: true, text: t('linkage.saved') })
              if (Array.isArray(res.groups)) setData(function (prev) { return Object.assign({}, prev, { groups: res.groups }) })
              else refresh(true)
            }).catch(function (e) {
              setBusy(null)
              setForm(function (prev) { return prev ? Object.assign({}, prev, { error: errMsg(e) }) : prev })
            })
          }

          function toggleGroup(group) {
            if (busy !== null || anyLocked) return
            setResult(null)
            setBusy('toggle:' + group.id)
            var next = group.enabled !== true
            apiCall('linkage-toggle', { id: group.id, enabled: next }).then(function (res) {
              setBusy(null)
              if (!res || res.ok === false) { setResult({ ok: false, text: translateError(t, res) }); return }
              if (Array.isArray(res.groups)) setData(function (prev) { return Object.assign({}, prev, { groups: res.groups }) })
              else refresh(true)
            }).catch(function (e) {
              setBusy(null)
              setResult({ ok: false, text: errMsg(e) })
            })
          }

          function confirmDelete() {
            var group = view && view.group
            if (!group || busy !== null || anyLocked) return
            setBusy('delete')
            apiCall('linkage-remove', { id: group.id }).then(function (res) {
              setBusy(null)
              setView({ type: 'list' })
              if (!res || res.ok === false) { setResult({ ok: false, text: translateError(t, res) }); return }
              setResult({ ok: true, text: t('linkage.deleted') })
              if (Array.isArray(res.groups)) setData(function (prev) { return Object.assign({}, prev, { groups: res.groups }) })
              else refresh(true)
            }).catch(function (e) {
              setBusy(null)
              setView({ type: 'list' })
              setResult({ ok: false, text: errMsg(e) })
            })
          }

          function renderListModal() {
            var groups = data.groups || []
            var listNode
            if (data.loading && !groups.length) listNode = h(ListStates, { key: 'loading', t: t, state: 'loading' })
            else if (data.error && !groups.length) listNode = h(ListStates, { key: 'error', t: t, state: 'error', text: String(data.error), onRetry: function () { refresh() } })
            else if (!groups.length) listNode = h(ListStates, { key: 'empty', t: t, state: 'empty', text: t('linkage.empty') })
            else {
              listNode = h('div', { key: 'list', className: 'dsm-list' }, groups.map(function (group) {
                var list = Array.isArray(group.members) ? group.members : []
                var names = list.map(function (m) { return linkageMemberName(t, data.catalog, m) })
                var first = names.length ? names[0] : t('linkage.unnamed')
                var rest = names.slice(1)
                var summary = names.join(t('linkage.summary.sep'))
                var customName = typeof group.name === 'string' ? group.name.trim() : ''
                var title = customName !== '' ? customName : first
                var metaText = customName !== '' ? (summary || customName) : (rest.length ? rest.join(t('linkage.summary.sep')) : summary)
                var summaryForAria = customName !== '' ? customName + (summary ? t('linkage.summary.sep') + summary : '') : summary
                return h(ListRow, {
                  key: group.id,
                  dots: [h(StatusDot, { key: 'dot', tone: group.enabled === true ? 'ok' : 'idle', title: group.enabled === true ? t('linkage.enabled') : t('linkage.disabled') })],
                  name: title,
                  nameTitle: summary || title,
                  meta: metaText,
                  metaTitle: summary || title,
                  side: h(Switch, {
                    on: group.enabled === true, disabled: busy !== null || anyLocked,
                    label: t('linkage.toggle') + ' ' + summaryForAria,
                    onClick: function () { toggleGroup(group) },
                  }),
                  actions: [h(RowMenu, {
                    key: 'menu', label: t('row.menu', { name: summaryForAria }),
                    items: [
                      { key: 'edit', label: t('linkage.edit'), disabled: busy !== null || anyLocked, onClick: function () { openEdit(group) } },
                      { key: 'delete', label: t('linkage.delete'), danger: true, disabled: busy !== null || anyLocked, onClick: function () { setResult(null); setView({ type: 'delete', group: group }) } },
                    ],
                  })],
                })
              }))
            }
            return h(Modal, {
              key: 'linkage', className: 'dsm-linkage-modal',
              title: t('linkage.title'), closeLabel: t('btn.close'), onClose: closeView,
            },
              h('div', { className: 'dsm-linkage-body' },
                h(Notice, { kind: result && result.ok ? 'ok' : 'err', text: result && result.text }),
                h('p', { className: 'dsm-help' }, t('linkage.desc')),
                anyLocked ? h('div', { className: 'dsm-feedback dsm-warning', role: 'status' }, t('linkage.locked')) : null,
                data.error && groups.length ? h(Notice, { kind: 'err', text: String(data.error) }) : null,
                listNode),
              h('div', { className: 'dsm-modal-actions' },
                h('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: busy !== null, onClick: props.onClose }, t('btn.close')),
                h('button', { type: 'button', className: 'dsm-btn', disabled: busy !== null || anyLocked, onClick: openCreate }, t('linkage.new'))))
          }

          function renderEditModal() {
            var disabled = busy === 'save' || anyLocked
            var valid = linkageFormValid(form)
            var items = linkageCatalogItems(catalog, activeDomain)
            var needle = String(query || '').trim().toLowerCase()
            var visible = needle === ''
              ? items
              : items.filter(function (item) {
                var hay = linkagePickerLabel(t, activeDomain, item) + ' ' + linkagePickerDesc(activeDomain, item) + ' ' + String((item && item.key) || '')
                return hay.toLowerCase().indexOf(needle) >= 0
              })
            var domainTabs = LINKAGE_DOMAINS.map(function (d) {
              return h('button', {
                key: d, type: 'button', 'aria-pressed': activeDomain === d ? 'true' : 'false',
                disabled: disabled,
                onClick: function () { if (!disabled) { setPickDomain(d); setQuery('') } },
              }, t('linkage.domain.' + d))
            })
            var memberNode = members.length
              ? h('div', { className: 'dsm-linkage-chips' }, members.map(function (m, index) {
                var label = linkageMemberName(t, data.catalog, m)
                var removeLabel = t('linkage.member.removeN', { n: index + 1, name: label })
                return h('span', { key: m.domain + '\u0000' + m.key, className: 'dsm-linkage-chip', title: label },
                  h('span', { className: 'dsm-linkage-chip-text' }, label),
                  h('button', {
                    type: 'button', className: 'dsm-linkage-chip-x', disabled: disabled,
                    'aria-label': removeLabel, title: removeLabel,
                    onClick: function () { removeMember(index) },
                  }, '×'))
              }))
              : h('p', { className: 'dsm-help dsm-linkage-hint' }, t('linkage.members.empty'))
            var pickBody
            if (data.loading && !catalog) pickBody = h(ListStates, { t: t, state: 'loading' })
            else if (!items.length) pickBody = h('div', { className: 'dsm-linkage-pick-empty' }, t('linkage.items.none'))
            else if (!visible.length) pickBody = h('div', { className: 'dsm-linkage-pick-empty' }, t('linkage.search.empty'))
            else {
              pickBody = visible.map(function (item) {
                var key = String((item && item.key) || '')
                var checked = members.some(function (m) { return m && m.domain === activeDomain && m.key === key })
                var full = !checked && members.length >= LINKAGE_MEMBERS_MAX
                var label = linkagePickerLabel(t, activeDomain, item)
                var desc = linkagePickerDesc(activeDomain, item)
                return h(RowSelect, {
                  key: activeDomain + '\u0000' + key,
                  checked: checked,
                  disabled: disabled || full,
                  name: label,
                  desc: desc || undefined,
                  descTitle: desc || undefined,
                  onChange: function () { toggleMember(activeDomain, key) },
                })
              })
            }
            var countText = t('linkage.members.count', { count: members.length, max: LINKAGE_MEMBERS_MAX })
              + (members.length < LINKAGE_MEMBERS_MIN ? ' · ' + t('linkage.members.minHint') : '')
            return h(Modal, {
              key: 'linkage-edit', className: 'dsm-linkage-modal',
              title: form.id ? t('linkage.edit.title') : t('linkage.create.title'),
              closeLabel: t('btn.close'), onClose: closeView,
            },
              h('div', { className: 'dsm-linkage-body' },
                h('div', { className: 'dsm-field dsm-linkage-name' },
                  h('label', { className: 'dsm-label', htmlFor: 'dsm-linkage-name-input' }, t('linkage.field.name')),
                  h('input', {
                    id: 'dsm-linkage-name-input', className: 'dsm-control', type: 'text',
                    value: form.name || '', maxLength: LINKAGE_NAME_MAX, disabled: disabled,
                    placeholder: t('linkage.field.name.placeholder'),
                    onChange: function (e) { patchForm({ name: e.target.value }) },
                  })),
                h('p', { className: 'dsm-help dsm-linkage-hint' }, t('linkage.edit.hint')),
                h('div', { className: 'dsm-linkage-head' },
                  h('span', { className: 'dsm-linkage-head-title' },
                    h('span', { className: 'dsm-linkage-section' }, t('linkage.field.members')),
                    h('span', { className: 'dsm-linkage-count' }, countText)),
                  h('span', { className: 'dsm-linkage-enabled' },
                    h('span', null, t('linkage.field.enabled')),
                    h(Switch, {
                      on: form.enabled !== false, disabled: disabled,
                      label: t('linkage.field.enabled'), title: t('linkage.field.enabled'),
                      onClick: function () { if (!disabled) patchForm({ enabled: !(form.enabled !== false) }) },
                    }))),
                memberNode,
                h('div', { className: 'dsm-form-seg dsm-linkage-domains', role: 'group', 'aria-label': t('linkage.field.members') }, domainTabs),
                h('input', {
                  className: 'dsm-control dsm-linkage-search', value: query, disabled: disabled,
                  placeholder: t('linkage.search.placeholder'), 'aria-label': t('linkage.search.placeholder'),
                  onChange: function (e) { setQuery(e.target.value) },
                }),
                h('div', { className: 'dsm-linkage-pick' }, pickBody),
                form.error ? h('div', { className: 'dsm-feedback dsm-error', role: 'alert' }, String(form.error)) : null,
                anyLocked ? h('div', { className: 'dsm-feedback dsm-warning', role: 'status' }, t('linkage.locked')) : null),
              h('div', { className: 'dsm-modal-actions' },
                h('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: busy === 'save', onClick: backToList }, t('btn.cancel')),
                h('button', { type: 'button', className: 'dsm-btn', disabled: disabled || !valid, onClick: submitForm }, t('btn.save'))))
          }

          function renderDeleteModal() {
            return h(Modal, {
              key: 'linkage-delete', className: 'dsm-modal-sm',
              title: t('linkage.delete.title'), closeLabel: t('btn.close'),
              onClose: function () { if (busy !== 'delete') setView({ type: 'list' }) },
            },
              h('p', { className: 'dsm-help' }, t('linkage.delete.desc')),
              h('div', { className: 'dsm-modal-actions' },
                h('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: busy === 'delete', onClick: function () { setView({ type: 'list' }) } }, t('btn.cancel')),
                h('button', { type: 'button', className: 'dsm-btn dsm-btn-danger', disabled: busy === 'delete' || anyLocked, onClick: confirmDelete }, t('linkage.delete'))))
          }

          if (view.type === 'edit' && form) return renderEditModal()
          if (view.type === 'delete' && view.group) return renderDeleteModal()
          return renderListModal()
        }
