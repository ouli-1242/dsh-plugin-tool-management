/**
 * 会话标题的投影缓存读取。
 *
 * 0.3.0 把零 I/O 读取从 `sessionProjectionCache.cachedSnapshot()` /
 * `cachedPredecessorTitle()` 移到了 `sessionProjections.getProjectionsFromCache()`：
 * 前者只剩 `checkpointRowsForHeader()` 这类按身份取行的入口，读取门面已删除。
 * 标题读取是归档列表与会话列表的降级路径，读不到只该少一个字段，不该让列表失败 ——
 * 所以这里按「当前格式 → 更低格式 → 旧缓存」依次尝试，任何一步抛错都继续下一步。
 *
 * 旧缓存入口只为测试替身与旧数据形状保留；0.3.0 的生产路径不会走到。
 */

interface ProjectionSnapshotLike {
  readonly values?: Record<string, unknown>
}

interface ProjectionReader {
  getProjectionsFromCache?: (
    header: unknown,
    keys?: readonly string[],
    options?: { readonly acceptLowerFormatVersion?: boolean },
  ) => ProjectionSnapshotLike | undefined
}

interface CacheReader {
  cachedSnapshot?: (header: unknown, keys?: readonly string[]) => ProjectionSnapshotLike | undefined
  cachedPredecessorTitle?: (header: unknown) => ProjectionSnapshotLike | undefined
}

function titleOf(snapshot: ProjectionSnapshotLike | undefined): string | undefined {
  const title = snapshot?.values?.title
  return typeof title === 'string' ? title : undefined
}

/**
 * 建一个按 header 读标题的函数。
 *
 * @param getService 按服务名取宿主服务的函数（`ctx.get` 或 ops 层的 `host()`）
 * @returns 读标题的函数；任何服务缺失或读取失败时返回 undefined
 */
export function createProjectionTitleReader(
  getService: (name: string) => unknown,
): (header: unknown) => string | undefined {
  const projections = getService('sessionProjections') as ProjectionReader | undefined
  const cache = getService('sessionProjectionCache') as CacheReader | undefined
  return (header) => {
    if (header === undefined || header === null) return undefined
    if (projections && typeof projections.getProjectionsFromCache === 'function') {
      try {
        const current = projections.getProjectionsFromCache(header, ['title'])
        const title = titleOf(current)
        if (title !== undefined) return title
      } catch { /* 当前格式不认这份 header → 试更低格式 */ }
      try {
        const legacy = projections.getProjectionsFromCache(header, ['title'], { acceptLowerFormatVersion: true })
        const title = titleOf(legacy)
        if (title !== undefined) return title
      } catch { /* 更低格式也不认 → 试旧缓存 */ }
    }
    if (cache && typeof cache.cachedSnapshot === 'function') {
      try {
        const title = titleOf(cache.cachedSnapshot(header, ['title']))
        if (title !== undefined) return title
      } catch { /* 旧缓存不认这份 header */ }
      try {
        const title = titleOf(cache.cachedPredecessorTitle?.(header))
        if (title !== undefined) return title
      } catch { /* 旧提示面也不认 */ }
    }
    return undefined
  }
}
