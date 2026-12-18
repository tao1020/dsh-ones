/**
 * dsh-ones — host half.
 *
 * Registers the HTTP bridge the browser panel talks to under ./client. Every
 * ONES call happens here so the personal API key never reaches the page: it is
 * read from the Harness credential store per request.
 *
 * Connections: one project per connection, possibly on different ONES sites,
 * stored together in credential record `ones/connections`. A site
 * may need its own API key, so the default connection keeps the legacy
 * `ones/api-key` credential (shared with the MCP server) and every other
 * connection uses `ones/api-key/<connectionId>`. Before any multi-connection
 * write, the legacy single `ones/config` record is read as the default
 * connection so an existing setup keeps working.
 *
 * Routes: /api/dsh-ones/{status,key,config,active,remove,meta,list,aggregate,detail,transition,comment,image}
 *   POST status     -> { activeId, connections: [...], ...active connection fields }
 *   POST config     { id?: connectionId | 'new', name?, baseUrl, webUrl?, teamId, projectId, projectKey? }
 *   POST key        { connectionId?, key }
 *   POST active     { connectionId }
 *   POST remove     { connectionId }
 *   POST list       { connectionId?, types, statuses, owner, mine, keyword }
 *   POST aggregate  { mine?, keyword?, types?, createdFrom?, createdTo? }
 *   POST detail     { connectionId?, id }
 *   POST transition { connectionId?, id, workflowId }
 *   POST comment    { connectionId?, id, text, repliedMessageID? }
 *   GET  image      ?conn=<connectionId>&issue=<id>&id=<attachmentId>  (same-origin ONES attachment proxy)
 */

import { randomUUID } from 'node:crypto'

const DEFAULTS = {
  baseUrl: '',
  webUrl: '',
  teamId: '',
  projectId: '',
  projectKey: '',
  issueTypeIds: [],
}

const TERMINAL_STATUS_NAMES = ['Done', 'CANCELED']

const BASE_PATH = '/api/dsh-ones/'
const CREDENTIAL_KEY = 'ones/api-key'
const CONFIG_KEY = 'ones/config'
const CONNECTIONS_KEY = 'ones/connections'
const DEFAULT_CONNECTION_ID = 'default'
const META_TTL_MS = 10 * 60 * 1000
const HTTP_TIMEOUT_MS = 20000
const MAX_BODY_BYTES = 1024 * 1024
const MAX_PAGE = 1000
const MAX_IMAGE_BYTES = 15 * 1024 * 1024
const ATTACHMENT_TTL_MS = 5 * 60 * 1000

export const inject = ['webServer', 'credentials']

export function apply(ctx, config) {
  const defaults = { ...DEFAULTS, ...(config ?? {}) }
  defaults.baseUrl = String(defaults.baseUrl ?? '').replace(/\/+$/, '')
  // Cached per connection id; any connection write clears both maps.
  const caches = { meta: new Map(), facet: new Map() }
  const attachmentCache = new Map()

  const routes = [
    route('status', async () => statusReport(ctx, defaults)),
    route('key', (body) => setKey(ctx, defaults, body)),
    route('config', (body) => setConfig(ctx, defaults, body, caches)),
    route('active', (body) => setActive(ctx, defaults, body)),
    route('remove', (body) => removeConnection(ctx, defaults, body, caches)),
    route('meta', (body) => withConnection(ctx, defaults, body, (conn, key) => meta(ctx, conn, key, cacheFor(caches, 'meta', conn)))),
    route('list', (body) =>
      withConnection(ctx, defaults, body, (conn, key) =>
        list(ctx, conn, key, body, cacheFor(caches, 'meta', conn), cacheFor(caches, 'facet', conn)),
      ),
    ),
    route('aggregate', (body) => aggregate(ctx, defaults, body, caches)),
    route('detail', (body) => withConnection(ctx, defaults, body, (conn, key) => detail(ctx, conn, key, body))),
    route('transition', (body) => withConnection(ctx, defaults, body, (conn, key) => transition(ctx, conn, key, body))),
    route('comment', (body) => withConnection(ctx, defaults, body, (conn, key) => comment(ctx, conn, key, body))),
    imageRoute(ctx, defaults, attachmentCache),
  ]

  ctx.effect(() => routes.map((r) => ctx.get('webServer').register(r)))
}

/**
 * The page and ONES are different origins, and ONES attachment URLs require its
 * web login (the OpenAPI key gets 401 there). Serve the image through the host
 * with the API key instead: ask the issue's attachments for a short-lived
 * temporary URL, download the bytes, and return them same-origin.
 */
function imageRoute(ctx, defaults, attachmentCache) {
  return {
    kind: 'exact',
    path: BASE_PATH + 'image',
    async handler(req, res) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        send(res, 405, { error: 'method not allowed' })
        return
      }
      try {
        const query = new URL(req.url ?? '/', 'http://localhost').searchParams
        const issueId = requireId(query.get('issue'))
        const attachmentId = requireId(query.get('id'))
        const { conn, key } = await connectionContext(ctx, defaults, { connectionId: query.get('conn') })
        const tempURL = await attachmentURL(conn, key, issueId, attachmentId, attachmentCache)
        const image = await fetchAttachmentImage(tempURL, conn)
        if (req.method === 'HEAD') {
          res.statusCode = 200
          res.setHeader('content-type', image.contentType)
          res.setHeader('content-length', String(image.bytes.length))
          res.setHeader('cache-control', 'private, max-age=300')
          res.end()
          return
        }
        res.statusCode = 200
        res.setHeader('content-type', image.contentType)
        res.setHeader('content-length', String(image.bytes.length))
        res.setHeader('cache-control', 'private, max-age=300')
        res.setHeader('x-content-type-options', 'nosniff')
        res.end(image.bytes)
      } catch (error) {
        send(res, error?.status ?? 502, { error: describe(error) })
      }
    },
  }
}

async function attachmentURL(cfg, key, issueId, attachmentId, cache) {
  const cacheKey = `${cfg.baseUrl}|${cfg.teamId}|${issueId}`
  let entry = cache.get(cacheKey)
  if (!entry || Date.now() - entry.at > ATTACHMENT_TTL_MS) {
    const data = await ones(cfg, key, 'GET', path(cfg, '/project/issues/' + issueId + '/attachments'))
    const list = Array.isArray(data?.list) ? data.list : asArray(data)
    entry = { at: Date.now(), list }
    cache.set(cacheKey, entry)
    if (cache.size > 50) for (const [k, v] of cache) if (Date.now() - v.at > ATTACHMENT_TTL_MS) cache.delete(k)
  }
  const found = entry.list.find((item) => String(item?.id ?? item?.uuid ?? '') === attachmentId)
  if (!found || typeof found.tempURL !== 'string' || !found.tempURL) {
    throw fail(404, '附件不存在或没有可下载地址')
  }
  return found.tempURL
}

async function fetchAttachmentImage(tempURL, cfg) {
  let target
  try {
    target = new URL(tempURL)
  } catch {
    throw fail(502, '附件下载地址无效')
  }
  const base = new URL(cfg.baseUrl)
  if ((target.protocol !== 'http:' && target.protocol !== 'https:') || target.host !== base.host) {
    throw fail(502, '附件下载地址不在 ONES 域名内')
  }
  let response
  try {
    response = await fetch(target.toString(), {
      method: 'GET',
      headers: { accept: 'image/*' },
      redirect: 'follow',
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    })
  } catch (error) {
    throw fail(502, `附件下载失败：${error?.message ?? error}`)
  }
  if (!response.ok) throw fail(response.status === 404 ? 404 : 502, `附件下载失败：HTTP ${response.status}`)
  const contentType = String(response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
  if (!contentType.startsWith('image/')) throw fail(502, `附件不是图片（${contentType || '未知类型'}）`)
  const declared = Number(response.headers.get('content-length') ?? 0)
  if (declared > MAX_IMAGE_BYTES) throw fail(413, '图片过大')
  const bytes = Buffer.from(await response.arrayBuffer())
  if (bytes.length > MAX_IMAGE_BYTES) throw fail(413, '图片过大')
  return { contentType, bytes }
}

function route(name, run) {
  return {
    kind: 'exact',
    path: BASE_PATH + name,
    async handler(req, res) {
      if (req.method !== 'POST') {
        send(res, 405, { error: 'method not allowed' })
        return
      }
      try {
        const body = await readJson(req)
        send(res, 200, await run(body))
      } catch (error) {
        send(res, error?.status ?? 500, { error: describe(error) })
      }
    },
  }
}

// ── connections ─────────────────────────────────────────────────────────────

function cleanConnection(id, value) {
  return {
    id,
    name: cleanText(value?.name),
    baseUrl: normalizeBaseUrl(value?.baseUrl),
    webUrl: normalizeBaseUrl(value?.webUrl),
    teamId: cleanText(value?.teamId),
    projectId: cleanText(value?.projectId),
    projectKey: cleanText(value?.projectKey),
    issueTypeIds: cleanList(value?.issueTypeIds),
  }
}

function connectionReady(conn) {
  return Boolean(conn && conn.baseUrl && conn.teamId && conn.projectId)
}

function connectionLabel(conn) {
  if (!conn) return ''
  if (conn.name) return conn.name
  if (conn.projectKey) return conn.projectKey
  if (conn.projectId) return conn.projectId
  try {
    return new URL(conn.baseUrl).hostname
  } catch {
    return conn.id
  }
}

function credentialKeyFor(id) {
  return id === DEFAULT_CONNECTION_ID ? CREDENTIAL_KEY : `${CREDENTIAL_KEY}/${id}`
}

async function readConnections(ctx, defaults) {
  const record = await ctx.credentials.readRecord(CONNECTIONS_KEY)
  const stored = record && record.kind === 'ones-connections' && Array.isArray(record.connections) ? record.connections : null
  if (stored && stored.length) {
    const connections = stored
      .map((entry) => cleanConnection(cleanConnectionId(entry?.id), entry))
      .filter((entry) => entry.id)
    if (connections.length) {
      const activeId = connections.some((c) => c.id === record.activeId) ? record.activeId : connections[0].id
      return { activeId, connections, legacy: false }
    }
  }
  // Not converted yet: the legacy single config (or profile defaults) is the default connection.
  const legacy = await readStoredConfig(ctx.credentials)
  const base = legacy
    ? { ...defaults, ...legacy, webUrl: legacy.webUrl || defaults.webUrl || '' }
    : { ...defaults, issueTypeIds: cleanList(defaults.issueTypeIds) }
  const conn = cleanConnection(DEFAULT_CONNECTION_ID, base)
  return { activeId: DEFAULT_CONNECTION_ID, connections: [conn], legacy: true }
}

function cleanConnectionId(value) {
  const id = typeof value === 'string' ? value.trim() : ''
  return /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : ''
}

async function writeConnections(ctx, state) {
  await ctx.credentials.modifyRecord(CONNECTIONS_KEY, () => ({
    kind: 'ones-connections',
    activeId: state.activeId,
    connections: state.connections,
  }))
}

async function connectionContext(ctx, defaults, body) {
  const state = await readConnections(ctx, defaults)
  const requested = cleanConnectionId(body?.connectionId)
  const wanted = requested || state.activeId
  const conn = state.connections.find((entry) => entry.id === wanted)
  if (!conn) throw fail(404, '没有这个 ONES 连接：' + wanted)
  const key = await requireKey(ctx.credentials, conn.id)
  return { state, conn, key }
}

async function withConnection(ctx, defaults, body, run) {
  const { conn, key } = await connectionContext(ctx, defaults, body)
  return run(conn, key)
}

async function connectionSummary(ctx, conn, activeId) {
  const key = await readKeyFor(ctx.credentials, conn.id)
  return {
    id: conn.id,
    name: conn.name,
    label: connectionLabel(conn),
    baseUrl: conn.baseUrl,
    webUrl: conn.webUrl,
    teamId: conn.teamId,
    projectId: conn.projectId,
    projectKey: conn.projectKey,
    configured: Boolean(key),
    masked: key ? mask(key) : null,
    connectionConfigured: connectionReady(conn),
    active: conn.id === activeId,
  }
}

async function statusReport(ctx, defaults) {
  const state = await readConnections(ctx, defaults)
  const connections = await Promise.all(state.connections.map((conn) => connectionSummary(ctx, conn, state.activeId)))
  const active = connections.find((entry) => entry.id === state.activeId) ?? connections[0]
  return {
    configured: Boolean(active?.configured),
    masked: active?.masked ?? null,
    baseUrl: active?.baseUrl ?? '',
    webUrl: active?.webUrl ?? '',
    teamId: active?.teamId ?? '',
    projectId: active?.projectId ?? '',
    projectKey: active?.projectKey ?? '',
    connectionConfigured: Boolean(active?.connectionConfigured),
    activeId: state.activeId,
    connections,
  }
}

async function setKey(ctx, defaults, body) {
  const state = await readConnections(ctx, defaults)
  const wanted = cleanConnectionId(body?.connectionId ?? body?.id) || state.activeId
  const conn = state.connections.find((entry) => entry.id === wanted)
  if (!conn) throw fail(404, '没有这个 ONES 连接：' + wanted)
  const key = typeof body?.key === 'string' ? body.key.trim() : ''
  if (!key) {
    await ctx.credentials.deleteRecord(credentialKeyFor(conn.id))
    return statusReport(ctx, defaults)
  }
  // Verify before storing so a typo never replaces a working key.
  await ones(conn, key, 'GET', '/openapi/v2/project/projects?teamID=' + encodeURIComponent(conn.teamId))
  await ctx.credentials.modifyRecord(credentialKeyFor(conn.id), () => ({ kind: 'api-key', key }))
  return statusReport(ctx, defaults)
}

async function setConfig(ctx, defaults, body, caches) {
  const state = await readConnections(ctx, defaults)
  const requested = typeof body?.id === 'string' ? body.id.trim() : ''
  const creating = requested === 'new'
  const targetId = creating ? randomUUID() : cleanConnectionId(requested) || state.activeId
  if (!cleanConnectionId(targetId)) throw fail(400, '连接 id 无效')
  const existing = state.connections.find((entry) => entry.id === targetId)
  if (!creating && !existing) throw fail(404, '没有这个 ONES 连接：' + targetId)
  const next = cleanConnection(targetId, validateConfig(body))
  if (body?.name !== undefined) next.name = cleanText(body.name)
  else if (existing?.name) next.name = existing.name
  next.issueTypeIds = existing?.issueTypeIds ?? []
  const key = creating ? '' : await readKeyFor(ctx.credentials, targetId)
  if (key) {
    // Verify against the new endpoint before replacing a working connection.
    try {
      await ones(next, key, 'GET', '/openapi/v2/project/projects?teamID=' + encodeURIComponent(next.teamId))
    } catch (error) {
      throw fail(error?.status ?? 400, '连接配置校验失败：' + describe(error))
    }
  }
  let connections
  if (creating) connections = [...state.connections, next]
  else connections = state.connections.map((entry) => (entry.id === targetId ? next : entry))
  const activeId = creating ? targetId : state.activeId
  await writeConnections(ctx, { activeId, connections })
  caches.meta.clear()
  caches.facet.clear()
  return statusReport(ctx, defaults)
}

async function setActive(ctx, defaults, body) {
  const state = await readConnections(ctx, defaults)
  const id = cleanConnectionId(body?.connectionId ?? body?.id)
  if (!id || !state.connections.some((entry) => entry.id === id)) throw fail(404, '没有这个 ONES 连接：' + id)
  await writeConnections(ctx, { activeId: id, connections: state.connections })
  return statusReport(ctx, defaults)
}

async function removeConnection(ctx, defaults, body, caches) {
  const state = await readConnections(ctx, defaults)
  const id = cleanConnectionId(body?.connectionId ?? body?.id)
  if (!id || !state.connections.some((entry) => entry.id === id)) throw fail(404, '没有这个 ONES 连接：' + id)
  if (id === DEFAULT_CONNECTION_ID) throw fail(400, '默认连接承载 MCP 共享的 API Key，不能删除')
  if (state.connections.length <= 1) throw fail(400, '至少保留一个 ONES 连接')
  const connections = state.connections.filter((entry) => entry.id !== id)
  const activeId = state.activeId === id ? connections[0].id : state.activeId
  await writeConnections(ctx, { activeId, connections })
  await ctx.credentials.deleteRecord(credentialKeyFor(id)).catch(() => {})
  caches.meta.clear()
  caches.facet.clear()
  return statusReport(ctx, defaults)
}

// ── routes ──────────────────────────────────────────────────────────────────

async function meta(ctx, cfg, key, cache) {
  if (cache.value && Date.now() - cache.at < META_TTL_MS) return cache.value
  const configuredTypes = cleanList(cfg.issueTypeIds)
  const types = await ones(cfg, key, 'GET', path(cfg, '/project/issueTypes'))
    .then((data) => asArray(data))
    .then((rows) => (configuredTypes.length ? rows.filter((t) => configuredTypes.includes(t.id)) : rows))
    .catch(() => configuredTypes.map((id) => ({ id, name: id })))

  const statusLists = await Promise.all(
    types.map((t) =>
      ones(cfg, key, 'GET', path(cfg, '/project/issueStatuses', { issueTypeID: t.id }))
        .then((data) => asArray(data).map((s) => ({ id: s.id, name: s.name })))
        .catch(() => []),
    ),
  )

  const statusesByType = {}
  types.forEach((t, i) => {
    statusesByType[t.id] = statusLists[i]
  })

  const value = { types, statusesByType, terminal: TERMINAL_STATUS_NAMES, fetchedAt: Date.now() }
  cache.value = value
  cache.at = Date.now()
  return value
}

async function list(ctx, cfg, key, body, metaCache, facetCache) {
  const configuredTypes = cleanList(cfg.issueTypeIds)
  let types = cleanList(body?.types).length ? cleanList(body?.types) : configuredTypes
  const warnings = []
  if (!types.length) {
    const known = await meta(ctx, cfg, key, metaCache).catch(() => null)
    types = (known?.types ?? []).map((type) => type.id)
    if (!types.length) warnings.push('没有可查询的工作项类型，请检查 issueTypeIds 或工程配置')
  }
  const statusNames = cleanList(body?.statuses)
  const keyword = typeof body?.keyword === 'string' ? body.keyword.trim() : ''
  const from = Number.isFinite(body?.createdFrom) ? Number(body.createdFrom) : null
  const to = Number.isFinite(body?.createdTo) ? Number(body.createdTo) : null
  const ownerIds = cleanList(body?.owners).length
    ? cleanList(body?.owners)
    : typeof body?.owner === 'string' && body.owner
      ? [body.owner]
      : []
  const moduleIds = cleanList(body?.modules)
  const mine = body?.mine === 'assignee' || body?.mine === 'creator' ? body.mine : ''

  const queries = []
  // ONESQL rejects `field005.name IN (...)`, so status names resolve to status uuids per type.
  const statusIdsByType = {}
  if (statusNames.length) {
    const known = await meta(ctx, cfg, key, metaCache).catch(() => null)
    const wanted = new Set(statusNames.map((name) => name.toLowerCase()))
    for (const typeId of types) {
      const ids = (known?.statusesByType?.[typeId] ?? [])
        .filter((status) => wanted.has(String(status.name).toLowerCase()))
        .map((status) => status.id)
      if (ids.length) statusIdsByType[typeId] = ids
    }
    if (!Object.keys(statusIdsByType).length) {
      warnings.push('状态名没有匹配到状态 ID，已改为本地过滤')
    }
  }
  const pages = await Promise.all(
    types.map(async (typeId) => {
      const statusIds = statusIdsByType[typeId] ?? []
      const query = issueQuery(cfg, typeId, { statusIds, owners: ownerIds, mine, keyword, modules: moduleIds, from, to })
      queries.push(query)
      try {
        return asArray(await onesQuery(cfg, key, query))
      } catch (error) {
        if (!statusIds.length) {
          warnings.push('查询失败：' + describe(error))
          return []
        }
        warnings.push('状态筛选回退到本地过滤：' + describe(error))
        try {
          return asArray(await onesQuery(cfg, key, issueQuery(cfg, typeId, { owners: ownerIds, mine, keyword, modules: moduleIds, from, to })))
        } catch (retryError) {
          warnings.push('查询失败：' + describe(retryError))
          return []
        }
      }
    }),
  )

  // 列表条目带上 ONES 详情链接，客户端右键「复制引用」要直接可用。
  let items = pages.flat().map(toSummary).map((it) => ({
    ...it,
    connectionId: cfg.id,
    url: it.id ? onesWebUrl(cfg, it.id) : '',
  }))
  if (statusNames.length) {
    const wanted = new Set(statusNames.map((s) => s.toLowerCase()))
    items = items.filter((it) => wanted.has(String(it.statusName ?? '').toLowerCase()))
  }
  if (body?.includeClosed !== true && !statusNames.length) {
    const terminal = new Set(TERMINAL_STATUS_NAMES)
    items = items.filter((it) => !terminal.has(String(it.statusName)))
  }
  items.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
  // 筛选器选项来自一次不带人员/状态条件的项目级查询，否则多选后选项会互相吃掉。
  const facet = await facets(cfg, key, facetCache).catch(() => null)
  const owners = facet?.owners ? facet.owners : deriveOwners(items)
  const modules = facet?.modules ?? []
  return { items, owners, modules, warnings, query: queries.join('; '), fetchedAt: Date.now() }
}

async function aggregate(ctx, defaults, body, caches) {
  const state = await readConnections(ctx, defaults)
  const mine = body?.mine === 'creator' ? 'creator' : 'assignee'
  const keyword = typeof body?.keyword === 'string' ? body.keyword.trim() : ''
  const types = cleanList(body?.types)
  const from = Number.isFinite(body?.createdFrom) ? Number(body.createdFrom) : null
  const to = Number.isFinite(body?.createdTo) ? Number(body.createdTo) : null
  const groups = await Promise.all(
    state.connections.map(async (conn) => {
      const base = {
        id: conn.id,
        name: conn.name,
        label: connectionLabel(conn),
        baseUrl: conn.baseUrl,
        webUrl: webUrlOf(conn),
        teamId: conn.teamId,
        projectId: conn.projectId,
        projectKey: conn.projectKey,
        items: [],
        warnings: [],
        error: null,
      }
      if (!connectionReady(conn)) return { ...base, error: '连接配置不完整' }
      try {
        const key = await requireKey(ctx.credentials, conn.id)
        const result = await list(
          ctx,
          conn,
          key,
          { types, mine, keyword, createdFrom: from ?? undefined, createdTo: to ?? undefined },
          cacheFor(caches, 'meta', conn),
          cacheFor(caches, 'facet', conn),
        )
        return { ...base, items: result.items, warnings: result.warnings ?? [], fetchedAt: result.fetchedAt }
      } catch (error) {
        return { ...base, error: describe(error) }
      }
    }),
  )
  return { groups, mine, keyword, fetchedAt: Date.now() }
}

async function detail(ctx, cfg, key, body) {
  const id = requireId(body?.id)
  const extrasQuery = [
    'SELECT uuid, display_id, field001 as title,',
    'field054.uuid as moduleUuid, field054.name as moduleName,',
    'field037.name as releaseName, field037.uuid as releaseUuid',
    'FROM issue',
    `WHERE uuid = '${escape(id)}'`,
    'LIMIT 0, 10',
  ].join(' ')
  const [raw, comments, workflows, extras] = await Promise.all([
    ones(cfg, key, 'GET', path(cfg, '/project/issues/' + id)),
    ones(cfg, key, 'GET', path(cfg, '/project/issues/' + id + '/comments'))
      .then((d) => asArray(d))
      .catch(() => []),
    ones(cfg, key, 'GET', path(cfg, '/project/issues/' + id, { action: 'executableWorkflow' }))
      .then((d) => asArray(d))
      .catch(() => []),
    // 详情接口不返回自定义字段，模块与关联发布靠一条按 uuid 的 ONESQL 补齐。
    onesQuery(cfg, key, extrasQuery)
      .then((rows) => asArray(rows)[0] ?? null)
      .catch(() => null),
  ])
  const item = { ...unwrapItem(raw), ...(extras ? { field054: extras.field054, field037: extras.field037 } : {}) }
  return {
    issue: toDetail(item, id, cfg),
    comments: comments.map(toComment).filter((c) => c.text && c.text !== '该评论已删除'),
    workflows: workflows.map((w) => ({
      id: w?.id ?? w?.uuid,
      name: w?.name ?? w?.start_state?.name ?? '',
      startName: w?.start_state?.name ?? '',
      endName: w?.end_state?.name ?? '',
    })).filter((w) => w.id),
  }
}

async function transition(ctx, cfg, key, body) {
  const id = requireId(body?.id)
  const workflowId = requireId(body?.workflowId)
  try {
    const result = await ones(cfg, key, 'POST', path(cfg, '/project/issues/' + id, { action: 'executeWorkflow' }), {
      id: workflowId,
    })
    return { ok: true, result: result ?? null }
  } catch (error) {
    // MissingRequiredFields carries the field list that blocks the transition.
    const data = error?.payload?.errorData ?? error?.payload?.data ?? null
    return { ok: false, error: describe(error), requiredFields: data?.fields ?? null }
  }
}

/** 发表评论；带 repliedMessageID 时是回复某条评论。ONES 评论正文上限 65535 字符，这里按界面显示限制到 2000。 */
const MAX_COMMENT_LENGTH = 2000

async function comment(ctx, cfg, key, body) {
  const id = requireId(body?.id)
  const text = typeof body?.text === 'string' ? body.text.trim() : ''
  if (!text) throw fail(400, '评论内容不能为空')
  if (text.length > MAX_COMMENT_LENGTH) throw fail(400, `评论最多 ${MAX_COMMENT_LENGTH} 字`)
  const payload = { text }
  if (body?.repliedMessageID) {
    payload.repliedMessageID = requireCommentId(body.repliedMessageID)
  }
  const result = await ones(cfg, key, 'POST', path(cfg, '/project/issues/' + id + '/comments'), payload)
  return { ok: true, comment: result ?? null }
}

function requireCommentId(value) {
  const id = typeof value === 'string' ? value.trim() : ''
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw fail(400, '评论 id 无效')
  return id
}

// ── ONES call helpers ───────────────────────────────────────────────────────

async function ones(cfg, key, method, suffix, body) {
  if (!cfg.baseUrl || !cfg.teamId || !cfg.projectId) {
    throw fail(400, '请先在 ONES 面板设置里配置 baseUrl、teamId、projectId')
  }
  const url = cfg.baseUrl + suffix
  let response
  try {
    response = await fetch(url, {
      method,
      headers: {
        authorization: 'Bearer ' + key,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    })
  } catch (error) {
    throw fail(502, `ONES 请求失败（${method} ${suffix}）：${error?.message ?? error}`)
  }
  const text = await response.text()
  let payload = null
  try {
    payload = text ? JSON.parse(text) : null
  } catch {
    throw fail(502, `ONES 返回非 JSON（${response.status}）：${text.slice(0, 200)}`)
  }
  if (!response.ok || (payload && typeof payload.code === 'number' && payload.code !== 200)) {
    throw fail(response.ok ? 502 : response.status, onesError(payload) || `ONES HTTP ${response.status}`, payload)
  }
  return payload && 'data' in payload ? payload.data : payload
}

async function onesQuery(cfg, key, query) {
  const suffix = '/openapi/v3alpha/onesql/query?teamUUID=' + encodeURIComponent(cfg.teamId)
  return ones(cfg, key, 'POST', suffix, { query })
}

function issueQuery(cfg, typeId, { statusIds = [], owners = [], owner = '', mine = '', keyword = '', modules = [], from = null, to = null } = {}) {
  const where = [
    `uid(field006) = uid('${cfg.projectId}')`,
    `uid(field007) = uid('${typeId}')`,
  ]
  // `field005.name IN ('TODO')` fails with NotFound; the uuid form is the verified one.
  if (statusIds.length) {
    where.push(`uid(field005) IN (${statusIds.map((id) => `uid('${escape(id)}')`).join(', ')})`)
  }
  if (modules.length) {
    where.push(`uid(field054) IN (${modules.map((id) => `uid('${escape(id)}')`).join(', ')})`)
  }
  // field010 = 创建时间；ONESQL 接受毫秒时间戳字面量，日期字符串别用（返回不一致）。
  if (Number.isFinite(from)) where.push(`field010 >= ${Math.trunc(from)}`)
  if (Number.isFinite(to)) where.push(`field010 <= ${Math.trunc(to)}`)
  if (owners.length) {
    where.push(`uid(field004) IN (${owners.map((id) => `uid('${escape(id)}')`).join(', ')})`)
  } else if (owner) {
    where.push(`uid(field004) = uid('${escape(owner)}')`)
  }
  if (mine === 'assignee') where.push('uid(field004) = currentUser()')
  if (mine === 'creator') where.push('uid(field003) = currentUser()')
  if (keyword) where.push(`field001 ~ '${escape(keyword)}'`)

  return [
    'SELECT uuid, display_id, field001 as title, field005.name as status, field004.name as assignee,',
    'field004.uuid as ownerUuid, field007.name as typeName, field012.name as priority, field010 as created,',
    'field054.uuid as moduleUuid, field054.name as moduleName,',
    'field037.name as releaseName, field037.uuid as releaseUuid',
    'FROM issue',
    'WHERE ' + where.join(' AND '),
    'ORDER BY field010 DESC',
    `LIMIT 1000, ${MAX_PAGE}`,
  ].join(' ')
}

function path(cfg, suffix, params = {}) {
  const search = new URLSearchParams({ teamID: cfg.teamId, ...params })
  return '/openapi/v2' + suffix + '?' + search.toString()
}

// ── shaping ─────────────────────────────────────────────────────────────────

function asArray(data) {
  return collectRows(data).map((row) => row?.item ?? row).filter(Boolean)
}

function collectRows(data, depth = 0) {
  if (Array.isArray(data)) return data
  if (!data || typeof data !== 'object' || depth > 3) return []
  for (const key of ['items', 'issues', 'issue_list', 'list', 'records', 'rows', 'data', 'result', 'results']) {
    const value = data[key]
    if (Array.isArray(value)) return value
    if (value && typeof value === 'object') {
      const nested = collectRows(value, depth + 1)
      if (nested.length) return nested
    }
  }
  return []
}

function unwrapItem(data) {
  if (data?.item) return data.item
  if (data?.issue) return data.issue
  return data
}

function pick(item, ...keys) {
  for (const key of keys) {
    const value = item?.[key]
    if (value !== undefined && value !== null && value !== '') return value
  }
  return undefined
}

function nameOf(value) {
  if (!value) return ''
  if (typeof value === 'string') return value
  return value.name ?? value.title ?? value.value ?? ''
}

/**
 * ONESQL puts a field alias INSIDE that field's object: `field005.name as status`
 * arrives as `{ field005: { status: 'In Dev' } }`, not as a flat `status` key.
 */
function aliasOf(value, ...names) {
  if (!value || typeof value !== 'object') return ''
  for (const name of names) {
    const found = value[name]
    if (found !== undefined && found !== null && found !== '') return String(found)
  }
  return ''
}

function toSummary(item) {
  const created = pick(item, 'field010', 'created')
  return {
    id: pick(item, 'uuid', 'id'),
    key: pick(item, 'display_id', 'displayId'),
    title: String(nameOf(pick(item, 'title', 'field001')) || '(无标题)'),
    statusName: aliasOf(pick(item, 'field005'), 'status', 'name') || nameOf(pick(item, 'status')),
    typeName: aliasOf(pick(item, 'field007'), 'typeName', 'name') || nameOf(pick(item, 'type')),
    ownerName: aliasOf(pick(item, 'field004'), 'assignee', 'name') || nameOf(pick(item, 'owner')),
    ownerId: aliasOf(pick(item, 'field004'), 'ownerUuid') || undefined,
    priorityName: aliasOf(pick(item, 'field012'), 'priority', 'name') || nameOf(pick(item, 'priority')),
    moduleNames: normalizeModules(pick(item, 'field054')).map((entry) => entry.name),
    releaseNames: normalizeReleases(pick(item, 'field037')).map((entry) => entry.name),
    releaseIds: normalizeReleases(pick(item, 'field037')).map((entry) => entry.id),
    createdAt: Number(created ?? 0) || parseTime(created),
  }
}

// ONES 描述是富文本 HTML（整篇 <html><body>…），直接 htmlToText 会丢链接与分段。
// 这里只保留排版需要的少量标签，属性只允许受控的 http(s) 链接，其余一律丢弃。
const RICH_TAGS = new Set([
  'p', 'br', 'strong', 'b', 'em', 'i', 'u', 'code', 'pre',
  'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'blockquote',
])
const DROP_WITH_CONTENT = new Set(['script', 'style', 'head', 'title', 'meta', 'link', 'noscript', 'iframe', 'object', 'embed', 'svg'])

function escapeText(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

const BARE_URL = /https?:\/\/[^\s<>()（）"'\u3000]+/g

/**
 * 正文里的裸 URL 转成可点链接（ONES 编辑器不会自动把 URL 变链接）；
 * 已经在 <a> 里就只转义，避免嵌套链接。
 */
function linkifyText(value, allowLinks = true) {
  const text = String(value ?? '')
  if (!allowLinks) return escapeText(text)
  BARE_URL.lastIndex = 0
  let out = ''
  let last = 0
  let match
  while ((match = BARE_URL.exec(text))) {
    if (match.index > last) out += escapeText(text.slice(last, match.index))
    const href = match[0].replace(/[.,;:!?]+$/, '')
    const tail = match[0].slice(href.length)
    out += `<a href="${href.replace(/"/g, '%22')}" target="_blank" rel="noreferrer noopener">${escapeText(href)}</a>`
    out += escapeText(tail)
    last = match.index + match[0].length
  }
  if (last < text.length) out += escapeText(text.slice(last))
  return out
}

function sanitizeHref(raw) {
  const match = String(raw).match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i)
  if (!match) return ''
  const href = (match[1] ?? match[2] ?? match[3] ?? '').trim()
  if (!href || href.length > 2048) return ''
  if (!/^https?:\/\//i.test(href)) return ''
  if (/[\s<>\u0000-\u001f]/.test(href)) return ''
  return href.replace(/"/g, '%22')
}

function sanitizeRich(input, issueId = '', connectionId = '') {
  const source = String(input ?? '')
  if (!source) return { html: '', hasImage: false }
  const bodyMatch = source.match(/<body[^>]*>([\s\S]*?)<\/body>/i)
  const body = bodyMatch ? bodyMatch[1] : source.replace(/<!--[\s\S]*?-->/g, '')
  let out = ''
  let hasImage = false
  let open = []
  let index = 0
  while (index < body.length && out.length < 200000) {
    const lt = body.indexOf('<', index)
    const allowLinks = !open.includes('a') && !open.includes('code') && !open.includes('pre')
    if (lt < 0) {
      out += linkifyText(body.slice(index), allowLinks)
      break
    }
    if (lt > index) out += linkifyText(body.slice(index, lt), allowLinks)
    const gt = body.indexOf('>', lt)
    if (gt < 0) {
      out += linkifyText(body.slice(lt), allowLinks)
      break
    }
    const raw = body.slice(lt + 1, gt)
    index = gt + 1
    if (!raw || raw.startsWith('!') || raw.startsWith('?')) continue
    const closing = raw.startsWith('/')
    const nameMatch = raw.replace(/^\//, '').match(/^([a-zA-Z0-9]+)/)
    if (!nameMatch) continue
    const name = nameMatch[1].toLowerCase()

    if (DROP_WITH_CONTENT.has(name)) {
      if (!closing) {
        const end = body.toLowerCase().indexOf('</' + name, index)
        if (end >= 0) {
          const close = body.indexOf('>', end)
          index = close < 0 ? body.length : close + 1
        }
      }
      continue
    }

    if (closing) {
      const at = open.lastIndexOf(name)
      if (at >= 0) {
        for (let k = open.length - 1; k > at; k -= 1) out += `</${open[k]}>`
        out += `</${name}>`
        open = open.slice(0, at)
      }
      continue
    }

    if (name === 'img') {
      const image = proxiedImage(raw, issueId, connectionId)
      if (image) {
        hasImage = true
        out += image
      }
      continue
    }
    if (name === 'a') {
      const href = sanitizeHref(raw)
      if (!href) continue
      out += `<a href="${href}" target="_blank" rel="noreferrer noopener">`
      open.push('a')
      continue
    }
    if (!RICH_TAGS.has(name)) continue
    if (name === 'br') {
      out += '<br>'
      continue
    }
    out += `<${name}>`
    if (!raw.trimEnd().endsWith('/')) open.push(name)
  }
  while (open.length) out += `</${open.pop()}>`
  return { html: out, hasImage }
}

function decodeAttr(value) {
  return String(value ?? '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
}

function attrValue(raw, name) {
  const match = raw.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i'))
  if (!match) return ''
  return decodeAttr(match[1] ?? match[2] ?? match[3] ?? '').trim()
}

/** Map an ONES description <img> to a same-origin proxy URL when it is an attachment. */
function proxiedImage(raw, issueId, connectionId = '') {
  const src = attrValue(raw, 'src')
  const dataUUID = attrValue(raw, 'data-uuid')
  let attachmentId = ''
  const uuidMatch = dataUUID.match(/^image:ones-file:(.+)$/)
  if (uuidMatch) attachmentId = uuidMatch[1]
  if (!attachmentId && src) {
    const srcMatch = src.match(/\/res\/attachment\/([A-Za-z0-9_-]+)(?:[/?#]|$)/)
    if (srcMatch) attachmentId = srcMatch[1]
  }
  if (attachmentId && issueId && /^[A-Za-z0-9_-]{4,64}$/.test(attachmentId)) {
    const conn = connectionId ? `conn=${encodeURIComponent(connectionId)}&` : ''
    const proxy =
      `api/dsh-ones/image?${conn}issue=${encodeURIComponent(issueId)}&id=${encodeURIComponent(attachmentId)}`
    return `<img class="dso-img" src="${escapeAttr(proxy)}" loading="lazy" decoding="async" alt="">`
  }
  if (!/^https?:\/\//i.test(src) || /[\s"<>]/.test(src)) return ''
  return `<img class="dso-img" src="${escapeAttr(src)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" alt="">`
}

function escapeAttr(value) {
  return String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function toDetail(item, id, cfg) {
  const html = String(pick(item, 'description') ?? pick(item, 'field016') ?? '')
  const plain = pick(item, 'descriptionText', 'description_text')
  const rich = sanitizeRich(html, id, cfg.id)
  return {
    ...toSummary({ ...item, uuid: pick(item, 'uuid') ?? id }),
    connectionId: cfg.id,
    description: plain ? String(plain) : htmlToText(html),
    descriptionHtml: rich.html || '',
    hasImage: rich.hasImage,
    url: onesWebUrl(cfg, id),
    raw: undefined,
  }
}

function toComment(row) {
  const raw = Number(pick(row, 'createTime', 'created', 'create_time') ?? 0)
  // ONES 评论 createTime 实测是微秒（16 位），毫秒/秒都能兼容。
  const created = raw > 1e14 ? Math.floor(raw / 1000) : raw > 1e11 ? raw : raw > 0 ? raw * 1000 : 0
  return {
    id: pick(row, 'uuid', 'id'),
    author: String(nameOf(pick(row, 'owner', 'field004', 'creator')) || ''),
    text: String(htmlToText(String(pick(row, 'text', 'description', 'field016') ?? ''))),
    createdAt: created,
    repliedMessageID: pick(row, 'repliedMessageID', 'replied_message_id') ?? '',
  }
}

const MODULE_TTL_MS = 5 * 60 * 1000

/**
 * ONESQL 不支持对模块数组字段做 GROUP BY，筛选器选项靠一次轻查询在本地汇总。
 * 一个工作项可能挂多个模块，所以计数是「包含该模块的工作项数」；负责人计数同理。
 * 这个查询刻意不带人员/状态条件，否则多选之后选项会越来越少。
 */
async function facets(cfg, key, cache) {
  if (cache.value && Date.now() - cache.at < MODULE_TTL_MS) return cache.value
  const query = [
    'SELECT display_id, field004.uuid as ownerUuid, field004.name as assignee,',
    'field054.uuid as moduleUuid, field054.name as moduleName',
    'FROM issue',
    `WHERE uid(field006) = uid('${cfg.projectId}')`,
    'ORDER BY field010 DESC',
    'LIMIT 0, 1000',
  ].join(' ')
  const rows = asArray(await onesQuery(cfg, key, query)).map((row) => row?.item ?? row)
  const ownerSeen = new Map()
  const moduleSeen = new Map()
  for (const row of rows) {
    const ownerId = row?.field004?.ownerUuid
    const ownerName = row?.field004?.assignee
    if (ownerId || ownerName) {
      const key2 = ownerId || ownerName
      const entry = ownerSeen.get(key2) ?? { id: ownerId || ownerName, name: ownerName || key2, count: 0 }
      entry.count += 1
      ownerSeen.set(key2, entry)
    }
    for (const module of normalizeModules(row.field054)) {
      const entry = moduleSeen.get(module.id) ?? { id: module.id, name: module.name, count: 0 }
      entry.count += 1
      moduleSeen.set(module.id, entry)
    }
  }
  const byCount = (a, b) => b.count - a.count || a.name.localeCompare(b.name)
  const value = {
    owners: [...ownerSeen.values()].sort(byCount),
    modules: [...moduleSeen.values()].sort(byCount),
  }
  cache.value = value
  cache.at = Date.now()
  return value
}

function normalizeModules(value) {
  const list = Array.isArray(value) ? value : value ? [value] : []
  return list
    .map((entry) => ({ id: entry?.moduleUuid ?? entry?.uuid ?? entry?.id, name: entry?.moduleName ?? entry?.name }))
    .filter((entry) => entry.id && entry.name)
}

function normalizeReleases(value) {
  const list = Array.isArray(value) ? value : value ? [value] : []
  return list
    .map((entry) => ({
      id: entry?.releaseUuid ?? entry?.uuid ?? entry?.id,
      name: entry?.releaseName ?? entry?.name,
    }))
    .filter((entry) => entry.id && entry.name)
}

function deriveOwners(items) {
  const seen = new Map()
  for (const item of items) {
    const key = item.ownerId || item.ownerName
    if (!key) continue
    const entry = seen.get(key) ?? { id: item.ownerId || item.ownerName, name: item.ownerName || key, count: 0 }
    entry.count += 1
    seen.set(key, entry)
  }
  return [...seen.values()].sort((a, b) => b.count - a.count)
}

function onesWebUrl(cfg, id) {
  // API host and web login host can differ (e.g. sz.ones.cn API vs ones.cn web login).
  // Use the web origin: explicit webUrl, else strip "sz." for ONES hosts, else baseUrl.
  const base = webOrigin(cfg)
  return `${base}/project/#/team/${encodeURIComponent(cfg.teamId)}/task/${encodeURIComponent(id)}`
}

function webOrigin(cfg) {
  const explicit = String(cfg.webUrl ?? '').trim().replace(/\/+$/, '')
  if (explicit) return explicit
  const api = String(cfg.baseUrl || 'https://ones.cn').replace(/\/+$/, '')
  try {
    const parsed = new URL(api)
    if (parsed.hostname.startsWith('sz.')) parsed.hostname = parsed.hostname.slice(3)
    return parsed.origin
  } catch {
    return api
  }
}

function webUrlOf(cfg) {
  return webOrigin(cfg)
}

function htmlToText(html) {
  return html
    .replace(/<ones-editor-doc[\s\S]*?>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function parseTime(value) {
  if (typeof value !== 'string') return 0
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : 0
}

// ── plumbing ────────────────────────────────────────────────────────────────

async function readKeyFor(credentials, connectionId) {
  const record = await credentials.readRecord(credentialKeyFor(connectionId))
  return record && record.kind === 'api-key' && record.key ? record.key : ''
}

async function readStoredConfig(credentials) {
  const record = await credentials.readRecord(CONFIG_KEY)
  if (!record || record.kind !== 'ones-config') return null
  const baseUrl = normalizeBaseUrl(record.baseUrl)
  const webUrl = normalizeBaseUrl(record.webUrl)
  const teamId = cleanText(record.teamId)
  const projectId = cleanText(record.projectId)
  if (!baseUrl || !teamId || !projectId) return null
  return { baseUrl, webUrl, teamId, projectId, projectKey: cleanText(record.projectKey) }
}

function cacheFor(caches, kind, conn) {
  let entry = caches[kind].get(conn.id)
  if (!entry) {
    entry = { at: 0, value: null }
    caches[kind].set(conn.id, entry)
  }
  return entry
}

function validateConfig(body) {
  const baseUrl = normalizeBaseUrl(body?.baseUrl)
  const webUrl = normalizeBaseUrl(body?.webUrl)
  const teamId = cleanText(body?.teamId)
  const projectId = cleanText(body?.projectId)
  const projectKey = cleanText(body?.projectKey)
  if (!baseUrl) throw fail(400, '请填写 baseUrl')
  validateHttpUrl(baseUrl, 'baseUrl', 'https://ones.example.com')
  if (webUrl) validateHttpUrl(webUrl, 'webUrl', 'https://ones.cn')
  if (!teamId) throw fail(400, '请填写 teamId')
  if (!projectId) throw fail(400, '请填写 projectId')
  return { baseUrl, webUrl, teamId, projectId, projectKey }
}

function validateHttpUrl(value, field, example) {
  let parsed
  try {
    parsed = new URL(value)
  } catch {
    throw fail(400, `${field} 必须是 http(s) 地址，例如 ${example}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw fail(400, `${field} 必须是 http(s) 地址，例如 ${example}`)
  }
}

function normalizeBaseUrl(value) {
  return cleanText(value).replace(/\/+$/, '')
}

function cleanText(value) {
  return typeof value === 'string' ? value.trim() : ''
}

async function requireKey(credentials, connectionId) {
  const key = await readKeyFor(credentials, connectionId)
  if (!key) throw fail(428, '还没有配置 ONES API Key')
  return key
}

function mask(key) {
  if (key.length <= 8) return '••••'
  return key.slice(0, 3) + '••••' + key.slice(-4)
}

function requireId(value) {
  const id = typeof value === 'string' ? value.trim() : ''
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(id)) throw fail(400, '工作项 id 无效')
  return id
}

function cleanList(value) {
  if (!Array.isArray(value)) return []
  return value.filter((v) => typeof v === 'string' && v.trim()).map((v) => v.trim())
}

function escape(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")
}

async function readJson(req) {
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw fail(413, '请求体过大')
    chunks.push(chunk)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (!raw) return {}
  try {
    return JSON.parse(raw)
  } catch {
    throw fail(400, '请求体不是合法 JSON')
  }
}

function send(res, status, body) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(body))
}

function fail(status, message, payload) {
  const error = new Error(message)
  error.status = status
  if (payload) error.payload = payload
  return error
}

function onesError(payload) {
  if (!payload || typeof payload !== 'object') return ''
  return payload.message ?? payload.msg ?? payload.error ?? ''
}

function describe(error) {
  if (!error) return '未知错误'
  return String(error.message ?? error)
}
