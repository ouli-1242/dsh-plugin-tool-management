        // ---------- 联动弹窗：一组条目同步开关（入口在场景页头） ----------
        var LINKAGE_DOMAINS = ['skills', 'mcp', 'scenes', 'prompts', 'subagents', 'memory']
        var LINKAGE_MEMBERS_MIN = 2
        var LINKAGE_MEMBERS_MAX = 16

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

        function linkageItemOptions(t, catalog, domain, current) {
          var list = linkageCatalogItems(catalog, domain)
          var out = list.map(function (item) {
            var key = String((item && item.key) || '')
            var label = item ? linkageItemDisplay(t, item) : key
            if (domain === 'prompts') {
              var parsed = linkagePromptKey(key)
              var kind = t(parsed.kind === 'quick' ? 'linkage.prompt.kind.quick' : 'linkage.prompt.kind.preset')
              label = kind + ' · ' + (label || parsed.name)
            }
            var hint = item && item.hint ? String(item.hint) : ''
            var title = item && item.source && item.source.path ? String(item.source.path) : (hint || key)
            return { value: key, label: label, title: title }
          })
          var cur = String(current || '')
          if (cur !== '' && !out.some(function (o) { return o.value === cur })) out.unshift({ value: cur, label: cur, title: cur })
          return out
        }

        function linkageFirstAvailableItem(t, catalog, domain, members) {
          var options = linkageItemOptions(t, catalog, domain, '')
          var list = Array.isArray(members) ? members : []
          for (var i = 0; i < options.length; i += 1) {
            var value = options[i].value
            if (!list.some(function (m) { return m && m.domain === domain && m.key === value })) return value
          }
          return ''
        }

        function linkageDefaultDomain(t, catalog, members) {
          for (var i = 0; i < LINKAGE_DOMAINS.length; i += 1) {
            if (linkageFirstAvailableItem(t, catalog, LINKAGE_DOMAINS[i], members) !== '') return LINKAGE_DOMAINS[i]
          }
          return 'skills'
        }

        function linkageEmptyForm() {
          return { id: '', enabled: true, members: [], error: null }
        }

        function linkageFormFromGroup(group) {
          return {
            id: String((group && group.id) || ''),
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
          var ps = React.useState({ domain: '', item: '' })
          var picker = ps[0], setPicker = ps[1]

          var catalog = data.catalog
          var anyLocked = !!(catalog && catalog.anyLocked === true)
          var members = form && Array.isArray(form.members) ? form.members : []
          var pickDomain = picker.domain || linkageDefaultDomain(t, catalog, members)
          var pickOptions = linkageItemOptions(t, catalog, pickDomain, '')
          var pickItem = picker.item && pickOptions.some(function (o) { return o.value === picker.item })
            ? picker.item
            : linkageFirstAvailableItem(t, catalog, pickDomain, members)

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
            setPicker({ domain: '', item: '' })
            setView({ type: 'edit', create: true })
          }

          function openEdit(group) {
            if (busy !== null || anyLocked) return
            setResult(null)
            setForm(linkageFormFromGroup(group))
            setPicker({ domain: '', item: '' })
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

          function addMember() {
            if (!form || busy === 'save' || anyLocked) return
            if (pickItem === '' || members.length >= LINKAGE_MEMBERS_MAX) return
            if (members.some(function (m) { return m && m.domain === pickDomain && m.key === pickItem })) return
            var next = members.concat([{ domain: pickDomain, key: pickItem }])
            var nextItem = linkageFirstAvailableItem(t, catalog, pickDomain, next)
            patchForm({ members: next })
            setPicker({ domain: pickDomain, item: nextItem })
          }

          function removeMember(index) {
            if (!form || busy === 'save' || anyLocked) return
            patchForm({ members: members.filter(function (_, i) { return i !== index }) })
            setPicker({ domain: pickDomain, item: '' })
          }

          function submitForm() {
            if (!form || !linkageFormValid(form) || busy === 'save' || anyLocked) return
            setBusy('save')
            var payload = {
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
                return h(ListRow, {
                  key: group.id,
                  dots: [h(StatusDot, { key: 'dot', tone: group.enabled === true ? 'ok' : 'idle', title: group.enabled === true ? t('linkage.enabled') : t('linkage.disabled') })],
                  name: first,
                  nameTitle: summary,
                  meta: rest.length ? rest.join(t('linkage.summary.sep')) : summary,
                  metaTitle: summary,
                  side: h(Switch, {
                    on: group.enabled === true, disabled: busy !== null || anyLocked,
                    label: t('linkage.toggle') + ' ' + summary,
                    onClick: function () { toggleGroup(group) },
                  }),
                  actions: [h(RowMenu, {
                    key: 'menu', label: t('row.menu', { name: summary }),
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
            var domainOptions = LINKAGE_DOMAINS.map(function (d) { return { value: d, label: t('linkage.domain.' + d) } })
            var memberNode = members.length
              ? h('div', { className: 'dsm-linkage-members' }, members.map(function (m, index) {
                var label = linkageMemberName(t, data.catalog, m)
                var removeLabel = t('linkage.member.removeN', { n: index + 1, name: label })
                return h('div', { key: m.domain + '\u0000' + m.key, className: 'dsm-linkage-member' },
                  h('span', { className: 'dsm-linkage-member-label', title: label }, label),
                  h('button', {
                    type: 'button', className: 'dsm-linkage-remove', disabled: disabled,
                    'aria-label': removeLabel, title: removeLabel,
                    onClick: function () { removeMember(index) },
                  }, '×'))
              }))
              : h('p', { className: 'dsm-help' }, t('linkage.members.empty'))
            var canAdd = !disabled && pickItem !== '' && members.length < LINKAGE_MEMBERS_MAX
              && !members.some(function (m) { return m && m.domain === pickDomain && m.key === pickItem })
            return h(Modal, {
              key: 'linkage-edit', className: 'dsm-linkage-modal',
              title: form.id ? t('linkage.edit.title') : t('linkage.create.title'),
              closeLabel: t('btn.close'), onClose: closeView,
            },
              h('div', { className: 'dsm-linkage-body' },
                h('div', { className: 'dsm-linkage-enabled' },
                  h('span', { className: 'dsm-label' }, t('linkage.field.enabled')),
                  h(Switch, {
                    on: form.enabled !== false, disabled: disabled,
                    label: t('linkage.field.enabled'), title: t('linkage.field.enabled'),
                    onClick: function () { if (!disabled) patchForm({ enabled: !(form.enabled !== false) }) },
                  })),
                h('div', { className: 'dsm-field' },
                  h('span', { className: 'dsm-label' }, t('linkage.field.members')),
                  memberNode,
                  h('div', { className: 'dsm-linkage-add' },
                    h(SourceSelect, {
                      options: domainOptions, value: pickDomain, disabled: disabled,
                      ariaLabel: t('linkage.field.domain'),
                      onChange: function (v) { if (!disabled) setPicker({ domain: v, item: '' }) },
                    }),
                    pickOptions.length
                      ? h(SourceSelect, {
                        options: pickOptions, value: pickItem, disabled: disabled,
                        ariaLabel: t('linkage.field.item'),
                        onChange: function (v) { if (!disabled) setPicker({ domain: pickDomain, item: v }) },
                      })
                      : h('div', { className: 'dsm-linkage-empty-select' }, t('linkage.items.none')),
                    h('button', { type: 'button', className: 'dsm-btn dsm-btn-secondary dsm-linkage-addbtn', disabled: !canAdd, onClick: addMember }, t('linkage.member.add')))),
                form.error ? h('div', { className: 'dsm-feedback dsm-error', role: 'alert' }, String(form.error)) : null,
                anyLocked ? h('div', { className: 'dsm-feedback dsm-warning', role: 'status' }, t('linkage.locked')) : null,
                !valid && !form.error ? h('p', { className: 'dsm-help' }, t('linkage.form.incomplete')) : null),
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
