// 归档会话页的视图模型（工厂作用域）：过滤、按项目分组与逐组排序，t 由调用方传入。
        // ---------- History 页（归档会话管理：恢复 / 永久删除 / 保留期）----------
        // 折叠自 dsh-archive-manager 的归档会话设置页，但客户端经本插件 HTTP API
        // 驱动（history-list / -archive / -unarchive / -delete / -retention-*），不依赖
        // ui-workspace 客户端 store 或 typert remote——会话标题由 host 端 best-effort 读取。
        /**
         * 会话列表的视图（过滤 + 按项目分组 + 逐组排序）。
         *
         * 提到组件外，是为了让它能被 `useMemo` 包住：这段要重扫全表、逐组排序、再对组排序，
         * 而本页**点一次勾选就会重渲染一次**（勾选与列表内容无关）。传进来的 `q` 已经过防抖。
         */
        function historyView(data, q, t) {
          var filtered = data.items
          if (q) {
            var needle = q.toLowerCase()
            filtered = data.items.filter(function (it) {
              return (it.title && it.title.toLowerCase().indexOf(needle) >= 0)
                || (it.sessionId && it.sessionId.toLowerCase().indexOf(needle) >= 0)
                || (it.cwd && it.cwd.toLowerCase().indexOf(needle) >= 0)
            })
          }
          // 按项目分组：宿主回传 groups（活登记 + 按会话目录重建的分组）时用组 id 归并；
          // 旧宿主只回 workspaces 时退回原来的扁平/工作区分组逻辑。
          var groupMeta = new Map()
          ;(data.groups || []).forEach(function (g) { if (g && g.id) groupMeta.set(g.id, g) })
          var grouped = groupMeta.size > 0
          var visibleIds = filtered.map(function (it) { return it.sessionId })
          var groups = []
          var byKey = null
          if (grouped) {
            byKey = new Map()
            filtered.forEach(function (it) {
              var key = it.groupId || 'ungrouped'
              if (!byKey.has(key)) byKey.set(key, [])
              byKey.get(key).push(it)
            })
            byKey.forEach(function (items2, key) {
              var meta = groupMeta.get(key)
              var wid = key.indexOf('ws:') === 0 ? key.slice(3) : null
              var wsRec = wid ? data.workspaces[wid] : null
              var title = (meta && meta.title) || (wid ? ((wsRec && wsRec.title) || wid) : t('hist.ungrouped'))
              items2.sort(function (a, b) { return ((b.archivedAt || b.createdAt) || 0) - ((a.archivedAt || a.createdAt) || 0) })
              var maxAt = 0
              items2.forEach(function (it) { var at = (it.archivedAt || it.createdAt) || 0; if (at > maxAt) maxAt = at })
              groups.push({
                key: key, title: title, workspaceId: wid,
                path: (meta && meta.path) || (wsRec && wsRec.path),
                kind: meta ? meta.kind : null,
                registered: !!(meta && meta.registered),
                canRegister: !!(meta && meta.canRegister),
                dirMissing: !!(meta && meta.dirMissing),
                ungrouped: key === 'ungrouped',
                items: items2, maxAt: maxAt,
              })
            })
          } else if (data.workspaces && Object.keys(data.workspaces).length) {
            grouped = true
            byKey = new Map()
            filtered.forEach(function (it) {
              var wid = data.workspaces[it.workspaceId] ? it.workspaceId : null
              var key = wid ? ('ws:' + wid) : 'ungrouped'
              if (!byKey.has(key)) byKey.set(key, [])
              byKey.get(key).push(it)
            })
            byKey.forEach(function (items2, key) {
              var wid = key === 'ungrouped' ? null : key.slice(3)
              var wsRec = wid ? data.workspaces[wid] : null
              var title = wid ? ((wsRec && wsRec.title) || wid) : t('hist.ungrouped')
              items2.sort(function (a, b) { return ((b.archivedAt || b.createdAt) || 0) - ((a.archivedAt || a.createdAt) || 0) })
              var maxAt = 0
              items2.forEach(function (it) { var at = (it.archivedAt || it.createdAt) || 0; if (at > maxAt) maxAt = at })
              groups.push({ key: key, title: title, workspaceId: wid, path: wsRec && wsRec.path, kind: null, registered: false, canRegister: false, dirMissing: false, ungrouped: key === 'ungrouped', items: items2, maxAt: maxAt })
            })
          }
          if (grouped) {
            // 组按组内最新时间戳降序；未分组固定最后。
            groups.sort(function (g1, g2) {
              if (g1.ungrouped) return 1
              if (g2.ungrouped) return -1
              return g2.maxAt - g1.maxAt
            })
          }
          return { filtered: filtered, grouped: grouped, groups: groups, visibleIds: visibleIds }
        }