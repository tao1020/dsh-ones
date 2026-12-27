/**
 * dsh-ones — host half.
 *
 * Registers the HTTP bridge the browser panel talks to under ./client. Every
 * ONES call happens here so credentials never reach the page: they are read
 * from the Harness credential store per request.
 *
 * Model: a "site" is one ONES deployment (baseUrl, optional proxy, auth mode);
 * a site holds multiple projects (teamId + projectId + projectKey), each shown
 * as a tab in the panel. Non-secret site configuration lives in
 * `$DSH_HOME/data/dsh-ones/sites.json`; secrets stay in the credential store.
 *
 * Auth modes (per site):
 *   - apiKey: personal API key; default site uses legacy `ones/api-key`
 *     (shared with the MCP server), other sites use `ones/api-key-<siteId>`.
 *   - mcp: the site exposes no API keys, so we authorize through its MCP OAuth
 *     server (dynamic client registration + PKCE), call MCP tools for all
 *     reads/writes, and store tokens in grant record `ones/mcp-<siteId>`.
 *
 * Routes under /api/dsh-ones/:
 *   POST status, config, site/projects, track, project, remove-project, remove-site, active, key,
 *        mcp/start, mcp/logout, meta, list, aggregate, detail, transition, comment
 *   GET  image
 *   MCP OAuth redirect goes to a one-shot loopback listener (`http://127.0.0.1:<port>/callback`),
 *   not the DSH webServer: cross-site navigations from ONES are rejected there with 403.
 */

import { randomUUID, randomBytes, createHash, createHmac } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import net from 'node:net'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import tls from 'node:tls'

const DEFAULTS = {
  baseUrl: '',
  webUrl: '',
  teamId: '',
  projectId: '',
  projectKey: '',
  issueTypeIds: [],
}

const TERMINAL_STATUS_NAMES = ['Done', 'CANCELED']

// 平凯云需求管理（RM）工作项的评估字段。它们只存在于部分工程/站点，读取时
// 不能把缺失当成错误；详情里用 assessPresent 判断当前工作项是否带这些字段。
const ASSESS_FIELDS = [
  { key: 'size', id: '2Ws1AFC3', name: 'Size', kind: 'single_option' },
  { key: 'plannedDelivery', id: 'HCdVb4NJ', name: '计划交付日期', kind: 'date' },
  { key: 'cloudPlan', id: 'Gi7UTy9M', name: 'CloudPlan', kind: 'multi_option' },
]
const ASSESS_FIELD_IDS = ASSESS_FIELDS.map((field) => field.id)

const ONES_ASSESS_PROMPT = [
  'ONES 工作项评估字段（dsh-ones）：',
  '- 接到新的 ONES 需求，评估完成后必须把结论回写到该工作项：Size（2Ws1AFC3，单选，必填）、计划交付日期（HCdVb4NJ，日期），以及 CloudPlan（Gi7UTy9M，多选，必填）。',
  '- 评估时必须先看该工作项的 CloudPlan 字段写明了哪些实例类型（例如 Starter / Essential / Premium，以字段实际选项为准）：里面写了哪些类型，本次就只支持哪些类型的实例；没写的类型不用支持，也不要顺带实现。',
  '- 可用 ONES 面板详情里的「评估字段」保存，或用 ONES MCP 的 update_issue / 面板同款 API Key 接口更新；改完回读确认。未写明的字段先不要编造。',
].join('\n')

const BASE_PATH = '/api/dsh-ones/'
const CREDENTIAL_KEY = 'ones/api-key'
const DEFAULT_SITE_ID = 'default'
const META_TTL_MS = 10 * 60 * 1000
const HTTP_TIMEOUT_MS = 20000
const MAX_BODY_BYTES = 1024 * 1024
const MAX_PAGE = 1000
const MAX_IMAGE_BYTES = 15 * 1024 * 1024
const ATTACHMENT_TTL_MS = 5 * 60 * 1000
const PENDING_AUTH_TTL_MS = 10 * 60 * 1000

export const inject = ['webServer', 'credentials']

export function apply(ctx, config) {
  const defaults = { ...DEFAULTS, ...(config ?? {}) }
  defaults.baseUrl = String(defaults.baseUrl ?? '').replace(/\/+$/, '')
  const caches = { meta: new Map(), facet: new Map() }
  const attachmentCache = new Map()
  const pendingAuth = new Map()
  let mcpSeq = 0

  const routes = [
    route('status', async () => statusReport(ctx, defaults)),
    route('config', (body) => saveSite(ctx, defaults, body, caches)),
    route('project', (body) => saveProject(ctx, defaults, body, caches)),
    route('site/projects', (body) => siteProjects(ctx, defaults, body)),
    route('track', (body) => trackProjects(ctx, defaults, body, caches)),
    route('remove-project', (body) => removeProject(ctx, defaults, body, caches)),
    route('remove-site', (body) => removeSite(ctx, defaults, body, caches)),
    route('active', (body) => setActive(ctx, defaults, body)),
    route('key', (body) => setKey(ctx, defaults, body)),
    route('mcp/start', (body, req) => startMcpAuth(ctx, defaults, body, req, pendingAuth)),
    route('mcp/logout', (body) => mcpLogout(ctx, defaults, body)),
    route('meta', (body) => withProject(ctx, defaults, body, (site, cfg, key) => meta(ctx, site, cfg, key, cacheFor(caches, 'meta', cfg)))),
    route('list', (body) =>
      withProject(ctx, defaults, body, (site, cfg, key) =>
        list(ctx, site, cfg, key, body, cacheFor(caches, 'meta', cfg), cacheFor(caches, 'facet', cfg)),
      ),
    ),
    route('reference/search', (body) => referenceSearch(ctx, defaults, body, caches)),
    route('aggregate', (body) => aggregate(ctx, defaults, body, caches)),
    route('detail', (body) => withProject(ctx, defaults, body, (site, cfg, key) => detail(ctx, site, cfg, key, body, cacheFor(caches, 'meta', cfg)))),
    route('fields', (body) =>
      withProject(ctx, defaults, body, (site, cfg, key) =>
        updateFields(ctx, site, cfg, key, body, cacheFor(caches, 'meta', cfg)),
      ),
    ),
    route('transition', (body) => withProject(ctx, defaults, body, (site, cfg, key) => transition(ctx, site, cfg, key, body))),
    route('comment', (body) => withProject(ctx, defaults, body, (site, cfg, key) => comment(ctx, site, cfg, key, body))),
    imageRoute(ctx, defaults, attachmentCache),
  ]

  ctx.effect(() => routes.map((r) => ctx.get('webServer').register(r)))

  const systemPrompt = typeof ctx.get === 'function' ? ctx.get('systemPrompt') : ctx.systemPrompt
  if (systemPrompt && typeof systemPrompt.section === 'function') {
    ctx.effect(() =>
      systemPrompt.section({
        name: 'dsh-ones:assess-fields',
        order: 500,
        text: ONES_ASSESS_PROMPT,
        retirement: 'The dsh-ones ONES assessment field instructions no longer apply.',
      }),
    )
  }
}

/**
 * The page and ONES are different origins, and ONES attachment URLs require its
 * web login (the OpenAPI key gets 401 there). Serve the image through the host
 * with the credential instead: ask the issue's attachments for a short-lived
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
        const { site, cfg, key } = await projectContext(ctx, defaults, {
          connectionId: query.get('conn') ?? undefined, cacheScope: query.get('scope') ?? undefined,
        })
        const tempURL = await attachmentURL(ctx, site, cfg, key, issueId, attachmentId, attachmentCache)
        const image = await fetchAttachmentImage(tempURL, cfg)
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

async function attachmentURL(ctx, site, cfg, key, issueId, attachmentId, cache) {
  const cacheKey = `${cfg.cacheScope}:${issueId}`
  let entry = cache.get(cacheKey)
  if (!entry || Date.now() - entry.at > ATTACHMENT_TTL_MS) {
    let list = []
    if (site.auth === 'mcp') {
      const detail = await mcpTool(ctx, site, key, 'get_issue_details', { issueID: issueId })
      const data = detail?.data ?? detail
      list = Array.isArray(data?.attachments) ? data.attachments : []
    } else {
      const data = await ones(cfg, key, 'GET', path(cfg, '/project/issues/' + issueId + '/attachments'))
      list = Array.isArray(data?.list) ? data.list : asArray(data)
    }
    entry = { at: Date.now(), list }
    cache.set(cacheKey, entry)
    if (cache.size > 50) for (const [k, v] of cache) if (Date.now() - v.at > ATTACHMENT_TTL_MS) cache.delete(k)
  }
  const found = entry.list.find((item) => String(item?.id ?? item?.uuid ?? '') === attachmentId)
  const tempURL = found?.tempURL ?? found?.tempUrl ?? found?.url
  if (!found || typeof tempURL !== 'string' || !tempURL) {
    throw fail(404, '附件不存在或没有可下载地址')
  }
  return tempURL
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
    response = await request(target.toString(), { method: 'GET', headers: { accept: 'image/*' } }, cfg.proxy)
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
        const result = await run(body, req, res)
        if (res.writableEnded) return
        send(res, 200, result)
      } catch (error) {
        if (!res.writableEnded) send(res, error?.status ?? 500, { error: describe(error) })
      }
    },
  }
}

function sendHtml(res, status, message) {
  res.statusCode = status
  res.setHeader('content-type', 'text/html; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(
    '<!doctype html><meta charset="utf-8"><title>ONES 授权</title>' +
      '<body style="font-family:system-ui;padding:40px;line-height:1.7">' +
      `<h2>${status === 200 ? '授权完成' : '授权未完成'}</h2><p>${escapeHtml(message)}</p></body>`,
  )
}

function escapeHtml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

// ── request layer (native fetch or per-connection HTTP proxy) ───────────────

async function request(url, options = {}, proxyUrl) {
  if (proxyUrl) return requestViaProxy(url, options, proxyUrl)
  let response
  try {
    response = await fetch(url, {
      method: options.method ?? 'GET',
      headers: options.headers ?? {},
      body: options.body,
      signal: AbortSignal.timeout(options.timeoutMs ?? HTTP_TIMEOUT_MS),
    })
  } catch (error) {
    throw fail(502, `请求失败：${error?.message ?? error}`)
  }
  return response
}

function requestViaProxy(urlStr, options, proxyUrl) {
  return new Promise((resolve, reject) => {
    let target
    let proxy
    try {
      target = new URL(urlStr)
      proxy = new URL(proxyUrl)
    } catch {
      reject(fail(400, '代理或目标地址格式无效'))
      return
    }
    if (proxy.protocol !== 'http:' && proxy.protocol !== 'https:') {
      reject(fail(400, '代理地址只支持 http(s)'))
      return
    }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      reject(fail(400, '目标地址只支持 http(s)'))
      return
    }
    const isTls = target.protocol === 'https:'
    const method = options.method ?? 'GET'
    const timeoutMs = options.timeoutMs ?? HTTP_TIMEOUT_MS
    const payload = options.body === undefined || options.body === null
      ? Buffer.alloc(0)
      : Buffer.isBuffer(options.body)
        ? options.body
        : Buffer.from(String(options.body))
    const headLines = [
      `${method} ${isTls ? target.pathname + target.search : target.href} HTTP/1.1`,
      `Host: ${target.host}`,
      'Connection: close',
      `Content-Length: ${payload.length}`,
    ]
    for (const [k, v] of Object.entries(options.headers ?? {})) {
      if (v !== undefined && v !== null) headLines.push(`${k}: ${v}`)
    }
    const requestBytes = Buffer.concat([Buffer.from(headLines.join('\r\n') + '\r\n\r\n'), payload])

    let settled = false
    const finish = (error, value) => {
      if (settled) return
      settled = true
      if (error) reject(error)
      else resolve(value)
    }

    const readResponse = (socket) => {
      const chunks = []
      socket.on('data', (chunk) => chunks.push(chunk))
      const done = () => {
        const buffer = Buffer.concat(chunks)
        const parsed = parseHttpResponse(buffer)
        if (!parsed) {
          finish(fail(502, '代理响应无效'))
          return
        }
        let body = parsed.rest
        if (String(parsed.headers['transfer-encoding'] ?? '').toLowerCase().includes('chunked')) {
          body = decodeChunked(body)
        }
        finish(null, new Response(body, { status: parsed.status, headers: parsed.headers }))
      }
      socket.once('end', done)
      socket.once('close', done)
      socket.once('error', (error) => finish(fail(502, '代理请求失败：' + error.message)))
    }

    const openProxyConnection = (then) => {
      const socket = net.connect({ host: proxy.hostname, port: Number(proxy.port || (proxy.protocol === 'https:' ? 443 : 80)) })
      socket.setTimeout(timeoutMs, () => {
        socket.destroy()
        finish(fail(502, '代理请求超时'))
      })
      socket.once('error', (error) => finish(fail(502, '代理连接失败：' + error.message)))
      if (isTls) {
        let buffer = Buffer.alloc(0)
        const onData = (chunk) => {
          buffer = Buffer.concat([buffer, chunk])
          const idx = buffer.indexOf('\r\n\r\n')
          if (idx < 0) return
          socket.removeListener('data', onData)
          const head = buffer.subarray(0, idx).toString('latin1')
          const status = Number(head.split(' ')[1] ?? 0)
          if (status !== 200) {
            socket.destroy()
            finish(fail(502, '代理 CONNECT 失败：HTTP ' + status))
            return
          }
          const secure = tls.connect({ socket, servername: target.hostname })
          secure.setTimeout(timeoutMs, () => {
            secure.destroy()
            finish(fail(502, '代理请求超时'))
          })
          secure.once('error', (error) => finish(fail(502, '代理 TLS 失败：' + error.message)))
          secure.once('secureConnect', () => {
            secure.write(requestBytes)
            readResponse(secure)
          })
        }
        socket.on('data', onData)
        socket.once('connect', () => {
          const hostPort = `${target.hostname}:${Number(target.port || 443)}`
          socket.write(`CONNECT ${hostPort} HTTP/1.1\r\nHost: ${hostPort}\r\n\r\n`)
        })
      } else {
        socket.once('connect', () => {
          socket.write(requestBytes)
          readResponse(socket)
        })
      }
      then?.(socket)
    }

    openProxyConnection()
  })
}

function parseHttpResponse(buffer) {
  const idx = buffer.indexOf('\r\n\r\n')
  if (idx < 0) return null
  const head = buffer.subarray(0, idx).toString('latin1')
  const lines = head.split('\r\n')
  const status = Number(lines[0].split(' ')[1] ?? 0)
  const headers = {}
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(':')
    if (colon > 0) headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim()
  }
  return { status, headers, rest: buffer.subarray(idx + 4) }
}

function decodeChunked(buffer) {
  const parts = []
  let offset = 0
  while (offset < buffer.length) {
    const lineEnd = buffer.indexOf('\r\n', offset)
    if (lineEnd < 0) break
    const size = parseInt(buffer.subarray(offset, lineEnd).toString('latin1').split(';')[0], 16)
    if (!Number.isFinite(size) || size <= 0) break
    const start = lineEnd + 2
    parts.push(buffer.subarray(start, start + size))
    offset = start + size + 2
  }
  return Buffer.concat(parts)
}

// ── sites & projects storage ────────────────────────────────────────────────

function cleanProjectRow(rowId, value) {
  return {
    id: cleanId(rowId),
    name: cleanText(value?.name),
    teamId: cleanText(value?.teamId),
    projectId: cleanText(value?.projectId),
    projectKey: cleanText(value?.projectKey),
    issueTypeIds: cleanList(value?.issueTypeIds),
  }
}

function cleanSite(id, value) {
  const projects = (Array.isArray(value?.projects) ? value.projects : [])
    .map((entry) => cleanProjectRow(entry?.id, entry))
    .filter((entry) => entry.id)
  return {
    id: cleanId(id),
    name: cleanText(value?.name),
    baseUrl: normalizeBaseUrl(value?.baseUrl),
    webUrl: normalizeBaseUrl(value?.webUrl),
    proxy: cleanText(value?.proxy),
    teamId: cleanText(value?.teamId),
    auth: value?.auth === 'mcp' ? 'mcp' : 'apiKey',
    projects,
  }
}

function cleanId(value) {
  const id = typeof value === 'string' ? value.trim() : ''
  return /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : ''
}

function projectLabel(site, project) {
  if (project?.name) return project.name
  if (project?.projectKey) return project.projectKey
  const siteName = site?.name || hostOf(site?.baseUrl) || site?.id || ''
  const projectBit = project?.projectId || ''
  return siteName ? `${siteName} · ${projectBit}` : projectBit
}

function hostOf(url) {
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}

function credentialKeySegment(prefix, siteId) {
  const candidate = `${prefix}-${siteId}`
  if (/^[a-z][a-z0-9-]*$/.test(candidate)) return candidate
  return `${prefix}-${createHash('sha256').update(String(siteId)).digest('hex').slice(0, 32)}`
}

function credentialKeyFor(siteId) {
  return siteId === DEFAULT_SITE_ID ? CREDENTIAL_KEY : `ones/${credentialKeySegment('api-key', siteId)}`
}

function mcpRecordKey(siteId) {
  return `ones/${credentialKeySegment('mcp', siteId)}`
}

function resolveDshHome() {
  const configured = typeof process.env.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : ''
  const raw = configured || join(homedir(), '.dsh')
  if (raw === '~') return homedir()
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return join(homedir(), raw.slice(2))
  return resolve(raw)
}

function sitesFile() {
  return join(resolveDshHome(), 'data', 'dsh-ones', 'sites.json')
}

async function readSitesFile() {
  const file = sitesFile()
  let text
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw fail(500, `读取 ONES 站点配置失败（${file}）：${describe(error)}`)
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    throw fail(500, `ONES 站点配置不是有效的 JSON：${file}`)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.version !== 1 || !Array.isArray(parsed.sites)) {
    throw fail(500, `ONES 站点配置格式无法识别：${file}`)
  }
  return {
    activeProjectRef: typeof parsed.activeProjectRef === 'string' ? parsed.activeProjectRef : '',
    sites: parsed.sites,
  }
}

async function readSites(defaults) {
  const stored = await readSitesFile()
  if (stored && stored.sites.length) {
    const sites = stored.sites.map((entry) => cleanSite(entry?.id, entry)).filter((site) => site.id)
    if (sites.length) {
      const all = sites.flatMap((site) => site.projects.map((project) => `${site.id}:${project.id}`))
      const active = all.includes(stored.activeProjectRef) ? stored.activeProjectRef : all[0]
      return { sites, activeProjectRef: active }
    }
  }
  const base = { ...defaults, issueTypeIds: cleanList(defaults.issueTypeIds) }
  const project = cleanProjectRow('p-default', base)
  const site = cleanSite(DEFAULT_SITE_ID, { ...base, auth: 'apiKey', projects: [project] })
  return { sites: [site], activeProjectRef: `${DEFAULT_SITE_ID}:${project.id}` }
}

let sitesWriteChain = Promise.resolve()

function writeSites(state) {
  const task = sitesWriteChain.then(() => writeSitesFile(state))
  sitesWriteChain = task.catch(() => {})
  return task
}

async function writeSitesFile(state) {
  const file = sitesFile()
  const directory = dirname(file)
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`
  const body = JSON.stringify({
    version: 1,
    activeProjectRef: state.activeProjectRef,
    sites: state.sites,
  }, null, 2) + '\n'
  let handle
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    handle = await open(temp, 'w', 0o600)
    await handle.writeFile(body, 'utf8')
    await handle.sync()
    await handle.close()
    handle = undefined
    await rename(temp, file)
  } catch (error) {
    await handle?.close().catch(() => {})
    await rm(temp, { force: true }).catch(() => {})
    throw fail(500, `保存 ONES 站点配置失败（${file}）：${describe(error)}`)
  }
}

function findProject(state, ref) {
  for (const site of state.sites) {
    for (const project of site.projects) {
      if (`${site.id}:${project.id}` === ref) return { site, project }
    }
  }
  return null
}

function cfgFor(site, project) {
  return {
    id: project.id,
    ref: `${site.id}:${project.id}`,
    siteId: site.id,
    name: project.name,
    baseUrl: site.baseUrl,
    webUrl: site.webUrl,
    proxy: site.proxy,
    auth: site.auth,
    teamId: project.teamId,
    projectId: project.projectId,
    projectKey: project.projectKey,
    issueTypeIds: cleanList(project.issueTypeIds),
  }
}

async function readSiteKey(ctx, siteId) {
  const record = await ctx.credentials.readRecord(credentialKeyFor(siteId))
  return record && record.kind === 'api-key' && record.key ? record.key : ''
}

async function readMcpRecord(ctx, siteId) {
  const record = await ctx.credentials.readRecord(mcpRecordKey(siteId))
  if (!record || record.kind !== 'grant') return null
  const payload = record.payload
  return payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : null
}

// Compare credentials only inside this host. Never send a key, an unkeyed
// fingerprint, or a stable cross-restart account identifier to the browser.
const scopeSalt = randomBytes(32)
function scopeTag(value) {
  return createHmac('sha256', scopeSalt).update(JSON.stringify(value)).digest('base64url')
}

function grantScope(record) {
  return record?.cacheId || scopeTag(record?.refreshToken || record?.accessToken || '')
}

async function siteAuthInfo(ctx, site) {
  if (site.auth === 'mcp') {
    const record = await readMcpRecord(ctx, site.id)
    const token = record?.accessToken || ''
    return { configured: Boolean(token || record?.refreshToken), masked: token ? mask(token) : null, identity: grantScope(record), record }
  }
  const key = await readSiteKey(ctx, site.id)
  return { configured: Boolean(key), masked: key ? mask(key) : null, identity: scopeTag(key), key }
}

async function projectAuth(ctx, site, cfg, expected) {
  const auth = await siteAuthInfo(ctx, site)
  cfg.cacheScope = scopeTag([cfg, auth.identity])
  if (expected !== undefined && expected !== cfg.cacheScope) throw fail(409, '连接已变更，请重新打开面板并核对工程')
  return auth
}

async function projectKey(ctx, site, cfg, expected) {
  const auth = await projectAuth(ctx, site, cfg, expected)
  if (site.auth === 'mcp') return mcpAccessToken(ctx, site, auth.record)
  if (!auth.key) throw fail(428, '还没有配置 ONES API Key')
  return auth.key
}

async function projectTarget(defaults, body) {
  const state = await readSites(defaults)
  const ref = cleanRef(body?.connectionId)
  // Legacy callers omit the reference. An explicit invalid target must never fall back to another project.
  if (body?.connectionId !== undefined && (!ref || ref !== cleanText(body.connectionId))) {
    throw fail(400, '工程引用无效，请重新选择工程')
  }
  const wanted = ref || state.activeProjectRef
  const found = findProject(state, wanted)
  if (!found) throw fail(404, '没有这个 ONES 工程：' + (body?.connectionId ?? ''))
  const { site, project } = found
  const cfg = cfgFor(site, project)
  if (!site.baseUrl || !project.teamId || !project.projectId) {
    throw fail(400, '请先在 ONES 面板设置里配置站点地址、团队 ID、工程 ID')
  }
  return { state, site, project, cfg }
}

async function projectContext(ctx, defaults, body) {
  const target = await projectTarget(defaults, body)
  const key = await projectKey(ctx, target.site, target.cfg, body?.cacheScope)
  return { ...target, key }
}

function cleanRef(value) {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw) return ''
  if (raw.includes(':')) {
    const [siteId, projectId] = raw.split(':')
    return cleanId(siteId) && cleanId(projectId) ? `${siteId}:${projectId}` : ''
  }
  return ''
}

async function withProject(ctx, defaults, body, run) {
  const { site, cfg, key } = await projectContext(ctx, defaults, body)
  return run(site, cfg, key)
}

async function statusReport(ctx, defaults) {
  const state = await readSites(defaults)
  const sites = await Promise.all(
    state.sites.map(async (site) => {
      const auth = await siteAuthInfo(ctx, site)
      return {
        id: site.id,
        name: site.name,
        baseUrl: site.baseUrl,
        webUrl: site.webUrl,
        proxy: site.proxy,
        teamId: site.teamId,
        auth: site.auth,
        configured: auth.configured,
        masked: auth.masked,
        projects: site.projects.map((project) => {
          const ref = `${site.id}:${project.id}`
          return {
            id: project.id,
            ref,
            cacheScope: scopeTag([cfgFor(site, project), auth.identity]),
            siteId: site.id,
            siteName: site.name,
            name: project.name,
            label: projectLabel(site, project),
            baseUrl: site.baseUrl,
            webUrl: site.webUrl,
            teamId: project.teamId,
            projectId: project.projectId,
            projectKey: project.projectKey,
            configured: auth.configured,
            masked: auth.masked,
            connectionConfigured: Boolean(site.baseUrl && project.teamId && project.projectId),
            active: ref === state.activeProjectRef,
          }
        }),
      }
    }),
  )
  const connections = sites.flatMap((site) => site.projects).map((project) => ({ ...project, siteAuth: sites.find((s) => s.id === project.siteId)?.auth ?? 'apiKey' }))
  const activeConn = connections.find((conn) => conn.active) ?? connections[0]
  return {
    configured: Boolean(activeConn?.configured),
    masked: activeConn?.masked ?? null,
    baseUrl: activeConn?.baseUrl ?? '',
    webUrl: activeConn?.webUrl ?? '',
    teamId: activeConn?.teamId ?? '',
    projectId: activeConn?.projectId ?? '',
    projectKey: activeConn?.projectKey ?? '',
    connectionConfigured: Boolean(activeConn?.connectionConfigured),
    activeId: activeConn?.ref ?? '',
    activeSiteId: activeConn?.siteId ?? '',
    connections,
    sites,
  }
}

async function setActive(ctx, defaults, body) {
  const state = await readSites(defaults)
  const ref = cleanRef(body?.connectionId)
  if (!ref || !findProject(state, ref)) throw fail(404, '没有这个 ONES 工程：' + ref)
  state.activeProjectRef = ref
  await writeSites(state)
  return statusReport(ctx, defaults)
}

async function saveSite(ctx, defaults, body, caches) {
  const state = await readSites(defaults)
  const requestedId = typeof body?.siteId === 'string' ? body.siteId.trim() : ''
  // No siteId (legacy single-connection callers) edits the default site; only 'new' creates.
  const creating = requestedId === 'new'
  const siteId = requestedId === 'new' ? randomUUID() : cleanId(requestedId) || DEFAULT_SITE_ID
  if (!cleanId(siteId)) throw fail(400, '站点 id 无效')
  const existing = state.sites.find((site) => site.id === siteId)
  if (!creating && !existing) throw fail(404, '没有这个 ONES 站点：' + siteId)
  const baseUrl = normalizeBaseUrl(body?.baseUrl ?? existing?.baseUrl)
  if (!baseUrl) throw fail(400, '请填写 baseUrl')
  validateHttpUrl(baseUrl, 'baseUrl', 'https://ones.example.com')
  const webUrl = normalizeBaseUrl(body?.webUrl ?? existing?.webUrl)
  if (webUrl) validateHttpUrl(webUrl, 'webUrl', 'https://ones.cn')
  const proxy = cleanText(body?.proxy ?? existing?.proxy)
  if (proxy) validateHttpUrl(proxy, 'proxy', 'http://127.0.0.1:18888')
  const auth = body?.auth === 'mcp' || body?.auth === 'apiKey' ? body.auth : existing?.auth ?? 'apiKey'
  const existingKey = creating ? '' : await readSiteKey(ctx, siteId)
  const checkTeam = cleanText(body?.teamId) || existing?.projects[0]?.teamId || ''
  if (existingKey && baseUrl !== existing?.baseUrl && checkTeam) {
    try {
      await ones({ baseUrl, webUrl, proxy, teamId: checkTeam, projectId: cleanText(body?.projectId) || existing?.projects[0]?.projectId || '' }, existingKey, 'GET', '/openapi/v2/project/projects?teamID=' + encodeURIComponent(checkTeam))
    } catch (error) {
      throw fail(error?.status ?? 400, '连接配置校验失败：' + describe(error))
    }
  }
  const teamId = body?.teamId !== undefined ? cleanText(body.teamId) : existing?.teamId ?? ''
  const next = cleanSite(siteId, {
    name: body?.name !== undefined ? cleanText(body.name) : existing?.name,
    baseUrl,
    webUrl,
    proxy,
    teamId,
    auth,
    projects: existing?.projects ?? [],
  })
  // Legacy single-shot config calls carry teamId/projectId; keep the default project in sync.
  // 旧单 single-shot config calls always carried a projectId alongside teamId;
  // a settings-page site save sends teamId alone and must never require one.
  // 旧的单次配置调用会同时带 teamId 和 projectId；设置页保存站点只带 teamId，不应触发工程必填校验
  const legacyProject = body?.projectId !== undefined
  if (!next.projects.length) {
    if (legacyProject) {
      const teamId = cleanText(body?.teamId)
      const projectId = cleanText(body?.projectId)
      if (!teamId) throw fail(400, '请填写 teamId')
      if (!projectId) throw fail(400, '请填写 projectId')
      next.projects = [cleanProjectRow(existing?.projects[0]?.id ?? 'p-default', { name: next.name, teamId, projectId, projectKey: cleanText(body?.projectKey) })]
    }
  } else if (legacyProject) {
    const first = next.projects[0]
    const teamId = body?.teamId !== undefined ? cleanText(body.teamId) : first.teamId
    const projectId = body?.projectId !== undefined ? cleanText(body.projectId) : first.projectId
    if (!teamId) throw fail(400, '请填写 teamId')
    if (!projectId) throw fail(400, '请填写 projectId')
    next.projects = [{ ...first, teamId, projectId, projectKey: body?.projectKey !== undefined ? cleanText(body.projectKey) : first.projectKey }, ...next.projects.slice(1)]
  }
  const sites = creating ? [...state.sites, next] : state.sites.map((site) => (site.id === siteId ? next : site))
  const activeProjectRef = state.sites.length ? state.activeProjectRef : `${siteId}:${next.projects[0].id}`
  await writeSites({ sites, activeProjectRef })
  caches.meta.clear()
  caches.facet.clear()
  return statusReport(ctx, defaults)
}

/**
 * List every project available on a site so the settings page can offer a
 * multi-select of the ones to track. MCP sites derive teamId from each
 * project URL; API-key sites list per team (site.teamId or existing projects).
 */
async function siteProjects(ctx, defaults, body) {
  const state = await readSites(defaults)
  const site = state.sites.find((entry) => entry.id === cleanId(body?.siteId))
  if (!site) throw fail(404, '没有这个 ONES 站点：' + (body?.siteId ?? ''))
  if (!site.baseUrl) throw fail(400, '请先在站点配置里填写 ONES 地址')
  const knownKey = new Map(site.projects.map((p) => [p.projectId, p]))
  const rows = []
  if (site.auth === 'mcp') {
    const token = await mcpAccessToken(ctx, site)
    const result = await mcpTool(ctx, site, token, 'search_for_projects', {})
    const list = Array.isArray(result?.data?.list) ? result.data.list : Array.isArray(result?.list) ? result.list : asArray(result)
    for (const item of list) {
      const id = String(item?.id ?? item?.uuid ?? '')
      if (!id) continue
      const known = knownKey.get(id)
      let teamId = known?.teamId ?? ''
      if (!teamId) {
        const match = String(item?.url ?? '').match(/\/team\/([A-Za-z0-9_-]+)\//)
        if (match) teamId = match[1]
      }
      rows.push({ id, name: String(item?.name ?? id), teamId, projectId: id, projectKey: known?.projectKey ?? '', url: String(item?.url ?? '') })
    }
  } else {
    const key = await readSiteKey(ctx, site.id)
    if (!key) throw fail(428, '请先在站点配置里填写并保存 API Key')
    const requestedTeam = cleanText(body?.teamId)
    const teams = [
      ...new Set(
        (requestedTeam ? [requestedTeam] : [site.teamId, ...site.projects.map((p) => p.teamId)].map((t) => cleanText(t)).filter(Boolean))
      ),
    ]
    if (!teams.length) throw fail(400, '请先填写团队 ID（API Key 模式按团队拉取工程列表）')
    for (const teamId of teams) {
      const data = await ones({ baseUrl: site.baseUrl, webUrl: site.webUrl, proxy: site.proxy, teamId, projectId: '' }, key, 'GET', '/openapi/v2/project/projects?teamID=' + encodeURIComponent(teamId), undefined, { allowNoProject: true })
      const list = Array.isArray(data?.list) ? data.list : asArray(data)
      for (const item of list) {
        const id = String(item?.id ?? item?.uuid ?? '')
        if (!id) continue
        const known = knownKey.get(id)
        rows.push({ id, name: String(item?.name ?? id), teamId, projectId: id, projectKey: known?.projectKey ?? '', url: '' })
      }
    }
  }
  return { siteId: site.id, projects: rows }
}

/** Replace a site's tracked projects with the selected subset. */
async function trackProjects(ctx, defaults, body, caches) {
  const state = await readSites(defaults)
  const siteId = cleanId(body?.siteId)
  const site = state.sites.find((entry) => entry.id === siteId)
  if (!site) throw fail(404, '没有这个 ONES 站点：' + (body?.siteId ?? ''))
  const selected = Array.isArray(body?.projects) ? body.projects : []
  const byProjectId = new Map(site.projects.map((p) => [p.projectId, p]))
  const projects = []
  for (const entry of selected) {
    const projectId = cleanText(entry?.projectId ?? entry?.id)
    const teamId = cleanText(entry?.teamId) || byProjectId.get(projectId)?.teamId || site.teamId || ''
    if (!projectId) continue
    if (!teamId) throw fail(400, '工程缺少团队 ID：' + (entry?.name ?? projectId))
    const existing = byProjectId.get(projectId)
    projects.push(cleanProjectRow(existing?.id ?? 'p-' + randomUUID(), {
      name: cleanText(entry?.name) || existing?.name || '',
      teamId,
      projectId,
      projectKey: cleanText(entry?.projectKey) || existing?.projectKey || '',
      issueTypeIds: existing?.issueTypeIds ?? [],
    }))
  }
  const nextSites = state.sites.map((entry) => (entry.id === siteId ? { ...entry, projects } : entry))
  let activeProjectRef = state.activeProjectRef
  if (!findProject({ sites: nextSites }, activeProjectRef)) {
    const firstSite = nextSites.find((entry) => entry.projects.length)
    activeProjectRef = firstSite ? `${firstSite.id}:${firstSite.projects[0].id}` : ''
  }
  await writeSites({ sites: nextSites, activeProjectRef })
  caches.meta.clear()
  caches.facet.clear()
  return statusReport(ctx, defaults)
}

async function saveProject(ctx, defaults, body, caches) {
  const state = await readSites(defaults)
  const siteId = cleanId(body?.siteId)
  const site = state.sites.find((entry) => entry.id === siteId)
  if (!site) throw fail(404, '没有这个 ONES 站点：' + (body?.siteId ?? ''))
  const rowId = body?.rowId === 'new' || !body?.rowId ? randomUUID() : cleanId(body.rowId)
  if (!cleanId(rowId)) throw fail(400, '工程 id 无效')
  const existing = site.projects.find((project) => project.id === rowId)
  if (body?.rowId && body.rowId !== 'new' && !existing) throw fail(404, '没有这个 ONES 工程：' + rowId)
  const teamId = cleanText(body?.teamId)
  const projectId = cleanText(body?.projectId)
  const projectKey = cleanText(body?.projectKey)
  if (!teamId) throw fail(400, '请填写团队 ID')
  if (!projectId) throw fail(400, '请填写工程 ID')
  const next = cleanProjectRow(rowId, {
    name: body?.name !== undefined ? cleanText(body.name) : existing?.name,
    teamId,
    projectId,
    projectKey,
    issueTypeIds: existing?.issueTypeIds ?? [],
  })
  if (site.auth === 'apiKey') {
    const key = await readSiteKey(ctx, site.id)
    if (key) {
      try {
        await ones({ baseUrl: site.baseUrl, webUrl: site.webUrl, proxy: site.proxy, teamId, projectId }, key, 'GET', '/openapi/v2/project/projects?teamID=' + encodeURIComponent(teamId))
      } catch (error) {
        throw fail(error?.status ?? 400, '工程配置校验失败：' + describe(error))
      }
    }
  }
  const projects = existing ? site.projects.map((project) => (project.id === rowId ? next : project)) : [...site.projects, next]
  const nextSites = state.sites.map((entry) => (entry.id === siteId ? { ...entry, projects } : entry))
  const activeProjectRef = state.sites.length ? state.activeProjectRef : `${siteId}:${rowId}`
  await writeSites({ sites: nextSites, activeProjectRef })
  caches.meta.clear()
  caches.facet.clear()
  return statusReport(ctx, defaults)
}

async function removeProject(ctx, defaults, body, caches) {
  const state = await readSites(defaults)
  const ref = cleanRef(body?.connectionId)
  if (!ref || !findProject(state, ref)) throw fail(404, '没有这个 ONES 工程：' + (body?.connectionId ?? ''))
  const total = state.sites.reduce((sum, site) => sum + site.projects.length, 0)
  if (total <= 1) throw fail(400, '至少保留一个 ONES 工程')
  const sites = state.sites.map((site) => ({
    ...site,
    projects: site.projects.filter((project) => `${site.id}:${project.id}` !== ref),
  }))
  let activeProjectRef = state.activeProjectRef
  if (activeProjectRef === ref) {
    const firstSite = sites.find((site) => site.projects.length)
    activeProjectRef = firstSite ? `${firstSite.id}:${firstSite.projects[0].id}` : ''
  }
  await writeSites({ sites, activeProjectRef })
  caches.meta.clear()
  caches.facet.clear()
  return statusReport(ctx, defaults)
}

async function removeSite(ctx, defaults, body, caches) {
  const state = await readSites(defaults)
  const siteId = cleanId(body?.siteId)
  if (!siteId || !state.sites.some((site) => site.id === siteId)) throw fail(404, '没有这个 ONES 站点：' + (body?.siteId ?? ''))
  if (siteId === DEFAULT_SITE_ID) throw fail(400, '默认站点承载 MCP 共享的 API Key，不能删除')
  if (state.sites.length <= 1) throw fail(400, '至少保留一个 ONES 站点')
  const sites = state.sites.filter((site) => site.id !== siteId)
  const removed = state.sites.find((site) => site.id === siteId)
  const activeStill = findProject({ sites }, state.activeProjectRef)
  const firstWithProject = sites.find((site) => site.projects.length)
  const activeProjectRef = activeStill
    ? state.activeProjectRef
    : firstWithProject
      ? `${firstWithProject.id}:${firstWithProject.projects[0].id}`
      : ''
  await writeSites({ sites, activeProjectRef })
  await ctx.credentials.deleteRecord(credentialKeyFor(siteId)).catch(() => {})
  await ctx.credentials.deleteRecord(mcpRecordKey(siteId)).catch(() => {})
  // Drop any per-project attachment cache entries for the removed site.
  void removed
  caches.meta.clear()
  caches.facet.clear()
  return statusReport(ctx, defaults)
}

async function setKey(ctx, defaults, body) {
  const state = await readSites(defaults)
  const siteId = cleanId(body?.siteId) || state.sites.find((site) => site.projects.some((p) => `${site.id}:${p.id}` === (cleanRef(body?.connectionId) || state.activeProjectRef)))?.id
  const site = state.sites.find((entry) => entry.id === siteId)
  if (!site) throw fail(404, '没有这个 ONES 站点：' + (body?.siteId ?? ''))
  if (site.auth === 'mcp') throw fail(400, '该站点使用 MCP 授权，不需要 API Key')
  const key = typeof body?.key === 'string' ? body.key.trim() : ''
  if (!key) {
    await ctx.credentials.deleteRecord(credentialKeyFor(site.id))
    return statusReport(ctx, defaults)
  }
  const sample = site.projects[0] ?? {}
  const verifyTeam = cleanText(body?.teamId) || cleanText(site.teamId) || cleanText(sample.teamId)
  if (verifyTeam) {
    try {
      await ones(cfgFor(site, { ...sample, teamId: verifyTeam }), key, 'GET', '/openapi/v2/project/projects?teamID=' + encodeURIComponent(verifyTeam))
    } catch (error) {
      throw fail(error?.status ?? 400, 'API Key 校验失败：' + describe(error))
    }
  }
  await ctx.credentials.modifyRecord(credentialKeyFor(site.id), () => ({ kind: 'api-key', key }))
  return statusReport(ctx, defaults)
}

// ── MCP OAuth + tool bridge ─────────────────────────────────────────────────

async function oauthMetadata(site) {
  const paths = ['/.well-known/oauth-authorization-server', '/mcp/.well-known/oauth-authorization-server']
  for (const suffix of paths) {
    try {
      const response = await request(site.baseUrl + suffix, { headers: { accept: 'application/json' } }, site.proxy)
      if (!response.ok) continue
      const meta = await response.json()
      if (meta && meta.authorization_endpoint && meta.token_endpoint) return meta
    } catch {
      /* try next */
    }
  }
  throw fail(502, '该站点没有提供可用的 OAuth 元数据（/.well-known/oauth-authorization-server）')
}

function base64Url(buffer) {
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/**
 * MCP OAuth for a site: dynamic client registration (public client, PKCE) +
 * authorization-code flow. ONES redirects back from another origin, and DSH's
 * webServer rejects cross-site navigations (`Sec-Fetch-Site: cross-site`) with
 * 403 before any plugin route runs — so the callback is served by a throwaway
 * loopback listener owned by this plugin instead of the webServer.
 */
async function startMcpAuth(ctx, defaults, body, req, pendingAuth) {
  const state = await readSites(defaults)
  const siteId = cleanId(body?.siteId)
  const site = state.sites.find((entry) => entry.id === siteId)
  if (!site) throw fail(404, '没有这个 ONES 站点：' + (body?.siteId ?? ''))
  if (!site.baseUrl) throw fail(400, '请先填写 ONES 地址')
  const meta = await oauthMetadata(site)

  const callback = await openLoopbackCallback()
  let client
  try {
    if (!meta.registration_endpoint) throw fail(502, '该站点不支持动态客户端注册')
    const response = await request(
      meta.registration_endpoint,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          client_name: 'dsh-ones',
          redirect_uris: [callback.redirectUri],
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
        }),
      },
      site.proxy,
    )
    if (!response.ok) throw fail(response.status, `MCP 客户端注册失败：HTTP ${response.status}`)
    client = await response.json()
    if (!client?.client_id) throw fail(502, 'MCP 客户端注册未返回 client_id')
  } catch (error) {
    callback.server.close()
    throw error
  }

  const verifier = base64Url(randomBytes(32))
  const challenge = base64Url(createHash('sha256').update(verifier).digest())
  const stateToken = base64Url(randomBytes(16))
  pendingAuth.set(stateToken, {
    siteId: site.id,
    verifier,
    redirectUri: callback.redirectUri,
    client,
    meta,
    server: callback.server,
    at: Date.now(),
  })
  // Prune stale pending authorizations.
  for (const [key, value] of pendingAuth) {
    if (Date.now() - value.at > PENDING_AUTH_TTL_MS) {
      pendingAuth.delete(key)
      try {
        value.server?.close()
        value.server?.closeAllConnections?.()
      } catch {
        /* already closed */
      }
    }
  }
  // One authorization per listener: answer the callback, then close.
  callback.server.once('request', (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    completeMcpCallback(ctx, defaults, url, pendingAuth)
      .then((reply) => sendHtml(res, reply.status, reply.message))
      .catch((error) => sendHtml(res, 502, `授权失败：${error?.message ?? error}`))
      .finally(() => {
        pendingAuth.delete(stateToken)
        callback.server.close()
        callback.server.closeAllConnections?.()
      })
  })
  callback.server.on('clientError', () => {})

  const url = new URL(meta.authorization_endpoint)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', client.client_id)
  url.searchParams.set('redirect_uri', callback.redirectUri)
  url.searchParams.set('code_challenge', challenge)
  url.searchParams.set('code_challenge_method', 'S256')
  url.searchParams.set('state', stateToken)
  return { authorizationUrl: url.toString() }
}

/** One-shot loopback listener on 127.0.0.1 with an OS-assigned port. */
function openLoopbackCallback() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.unref()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      resolve({ redirectUri: `http://127.0.0.1:${port}/callback`, server })
    })
  })
}

async function completeMcpCallback(ctx, defaults, url, pendingAuth) {
  const stateToken = url.searchParams.get('state') || ''
  const pending = pendingAuth.get(stateToken)
  if (!pending) return { status: 400, message: '授权请求已过期或无效，请回到 ONES 面板设置里重新点击「通过 MCP 授权」。' }
  if (url.searchParams.get('error')) {
    return { status: 400, message: `站点拒绝了授权：${url.searchParams.get('error_description') || url.searchParams.get('error')}` }
  }
  const code = url.searchParams.get('code')
  if (!code) return { status: 400, message: '回调缺少授权码（code）。' }
  const state = await readSites(defaults)
  const site = state.sites.find((entry) => entry.id === pending.siteId)
  if (!site) return { status: 404, message: '发起授权的站点已被删除。' }
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: pending.redirectUri,
    client_id: pending.client.client_id,
    code_verifier: pending.verifier,
  })
  if (pending.client.client_secret) form.set('client_secret', pending.client.client_secret)
  let response
  try {
    response = await request(
      pending.meta.token_endpoint,
      { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: form.toString() },
      site.proxy,
    )
  } catch (error) {
    return { status: 502, message: `换取访问令牌失败：${error?.message ?? error}` }
  }
  const text = await response.text()
  if (!response.ok) return { status: 502, message: `换取访问令牌失败：HTTP ${response.status}` }
  let tokens
  try {
    tokens = JSON.parse(text)
  } catch {
    return { status: 502, message: '令牌端点返回了无法解析的内容。' }
  }
  await ctx.credentials.modifyRecord(mcpRecordKey(site.id), () => ({
    kind: 'grant',
    payload: {
      cacheId: randomUUID(),
      client: pending.client,
      meta: {
        authorization_endpoint: pending.meta.authorization_endpoint,
        token_endpoint: pending.meta.token_endpoint,
        registration_endpoint: pending.meta.registration_endpoint ?? null,
      },
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token ?? null,
      expiresAt: tokens.expires_in ? Date.now() + Number(tokens.expires_in) * 1000 : null,
      scope: tokens.scope ?? null,
      at: Date.now(),
    },
  }))
  return { status: 200, message: '授权成功，可以关闭这个页面并回到 DeepSeek Harness 面板。' }
}

async function mcpLogout(ctx, defaults, body) {
  const state = await readSites(defaults)
  const siteId = cleanId(body?.siteId)
  if (!siteId || !state.sites.some((site) => site.id === siteId)) throw fail(404, '没有这个 ONES 站点：' + (body?.siteId ?? ''))
  await ctx.credentials.deleteRecord(mcpRecordKey(siteId))
  return statusReport(ctx, defaults)
}

async function mcpAccessToken(ctx, site, snapshot) {
  const record = snapshot === undefined ? await readMcpRecord(ctx, site.id) : snapshot
  if (!record || (!record.accessToken && !record.refreshToken)) {
    throw fail(428, '该站点还没有完成 MCP 授权，请在 ONES 面板设置里点击「通过 MCP 授权」')
  }
  const fresh = record.accessToken && (!record.expiresAt || Date.now() < Number(record.expiresAt) - 60000)
  if (fresh) return record.accessToken
  if (!record.refreshToken) throw fail(401, 'MCP 授权已过期，请重新授权')
  const form = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: record.refreshToken,
    client_id: record.client?.client_id ?? '',
  })
  if (record.client?.client_secret) form.set('client_secret', record.client.client_secret)
  const tokenEndpoint = record.meta?.token_endpoint
  if (!tokenEndpoint) throw fail(401, '缺少 token 端点，请重新授权')
  const response = await request(
    tokenEndpoint,
    { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: form.toString() },
    site.proxy,
  )
  if (!response.ok) throw fail(401, 'MCP 授权刷新失败，请重新授权')
  const tokens = await response.json()
  const next = {
    ...record,
    cacheId: grantScope(record),
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token ?? record.refreshToken,
    expiresAt: tokens.expires_in ? Date.now() + Number(tokens.expires_in) * 1000 : null,
    at: Date.now(),
  }
  await ctx.credentials.modifyRecord(mcpRecordKey(site.id), current => {
    if (current?.kind !== 'grant' || grantScope(current.payload) !== next.cacheId) throw fail(409, 'MCP 授权已更改，请重新打开面板')
    return { kind: 'grant', payload: next }
  })
  return next.accessToken
}

async function mcpRpc(ctx, site, token, payload) {
  const body = JSON.stringify({ jsonrpc: '2.0', id: ++mcpSeqGlobal.seq, ...payload })
  const response = await request(
    site.baseUrl + '/mcp',
    {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + token,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body,
    },
    site.proxy,
  )
  if (response.status === 401) return { __unauthorized: true }
  const text = await response.text()
  let message = null
  const dataLines = text.split(/\r?\n/).filter((line) => line.startsWith('data:'))
  try {
    message = dataLines.length ? JSON.parse(dataLines[dataLines.length - 1].slice(5).trim()) : JSON.parse(text)
  } catch {
    throw fail(502, 'MCP 返回了无法解析的内容：' + text.slice(0, 200))
  }
  if (!response.ok || !message || message.error) throw fail(502, message?.error?.message ?? 'MCP 调用失败')
  return message.result ?? null
}

const mcpSeqGlobal = { seq: 0 }

function checkedResult(data) {
  if (data?.result === 'FAILURE' || data?.success === false || data?.ok === false ||
      (data?.errcode && data.errcode !== '0') || Number(data?.code) >= 400) {
    throw fail(502, data.errcode || onesError(data) || data.reason || 'ONES 操作失败', data)
  }
  return data
}

async function mcpTool(ctx, site, token, name, args) {
  // Tokens are refreshed before the operation. Do not replay a write or
  // silently switch accounts after a 401 halfway through an operation.
  const result = await mcpRpc(ctx, site, token, { method: 'tools/call', params: { name, arguments: args } })
  if (result?.__unauthorized) throw fail(401, 'MCP 授权已失效，请重新授权')
  let data = result?.structuredContent
  if (data == null) {
    const text = (result?.content ?? []).filter((entry) => entry.type === 'text').map((entry) => entry.text).join('\n')
    try { data = JSON.parse(text) } catch { data = text || null }
  }
  checkedResult(data)
  if (result?.isError) throw fail(502, onesError(data) || (typeof data === 'string' && data) || 'MCP 工具返回错误', data)
  if (['update_issue', 'execute_issue_workflow', 'post_issue_comment'].includes(name) && data?.result !== 'SUCCESS' && data?.ok !== true && data?.success !== true) {
    throw fail(502, 'MCP 未确认操作结果，请先核对 ONES，不要重复提交')
  }
  return data
}

// ── ONES operations (REST or MCP depending on site.auth) ────────────────────

async function meta(ctx, site, cfg, key, cache) {
  if (cache.value && Date.now() - cache.at < META_TTL_MS) return cache.value
  if (site.auth === 'mcp') return mcpMeta(ctx, site, cfg, key, cache)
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

  const fieldRows = await ones(cfg, key, 'GET', path(cfg, '/project/issueFields')).then(asArray).catch(() => [])
  const customFields = buildAssessFields(fieldRows)

  const value = { types, statusesByType, customFields, terminal: TERMINAL_STATUS_NAMES, fetchedAt: Date.now() }
  cache.value = value
  cache.at = Date.now()
  return value
}

async function mcpMeta(ctx, site, cfg, key, cache) {
  const configuredTypes = cleanList(cfg.issueTypeIds)
  const typesRes = await mcpTool(ctx, site, key, 'get_issue_types', { projectID: cfg.projectId })
  let types = Array.isArray(typesRes?.issueTypes) ? typesRes.issueTypes : asArray(typesRes)
  types = types.map((t) => ({ id: t.id ?? t.uuid, name: t.name ?? t.id ?? t.uuid })).filter((t) => t.id)
  if (configuredTypes.length) types = types.filter((t) => configuredTypes.includes(t.id))

  const statusRes = await mcpTool(ctx, site, key, 'get_issue_status', { projectID: cfg.projectId }).catch(() => null)
  const statuses = asArray(statusRes?.data ?? statusRes)
    .map((s) => ({ id: s.uuid ?? s.id, name: s.name }))
    .filter((s) => s.id && s.name)
  const statusesByType = {}
  for (const type of types) statusesByType[type.id] = statuses

  const fieldRows = await mcpTool(ctx, site, key, 'get_issue_fields', { projectID: cfg.projectId })
    .then((res) => asArray(res))
    .catch(() => [])
  const customFields = buildAssessFields(fieldRows)

  const value = { types, statusesByType, customFields, terminal: TERMINAL_STATUS_NAMES, fetchedAt: Date.now() }
  cache.value = value
  cache.at = Date.now()
  return value
}

function buildAssessFields(rows) {
  const byId = new Map()
  for (const row of rows ?? []) {
    const id = row?.uuid ?? row?.id
    if (typeof id === 'string' && id) byId.set(id, row)
  }
  const out = {}
  for (const spec of ASSESS_FIELDS) {
    const row = byId.get(spec.id)
    if (!row) continue
    const options = (Array.isArray(row.options) ? row.options : [])
      .map((option) => ({ id: option?.uuid ?? option?.id, name: option?.value ?? option?.name }))
      .filter((option) => typeof option.id === 'string' && option.id && typeof option.name === 'string' && option.name)
    out[spec.key] = {
      key: spec.key,
      id: spec.id,
      name: String(row.name || spec.name),
      kind: spec.kind,
      options,
    }
  }
  return out
}

async function runQuery(ctx, site, cfg, key, query) {
  if (site.auth !== 'mcp') return onesQuery(cfg, key, query)
  return mcpTool(ctx, site, key, 'query_issues_by_onesql', { query })
}

async function runFacets(ctx, site, cfg, key) {
  // ONES MCP's query_issues_by_onesql requires field001 (title) in SELECT; a facet query without
  // it comes back as an empty list on MCP sites, leaving the module filter with no options.
  const query = [
    'SELECT field001 as title, display_id, field004.uuid as ownerUuid, field004.name as assignee,',
    'field003.uuid as creatorUuid, field003.name as creatorName, field005.name as status,',
    'field054.uuid as moduleUuid, field054.name as moduleName',
    'FROM issue',
    `WHERE uid(field006) = uid('${cfg.projectId}')`,
    'ORDER BY field010 DESC',
    'LIMIT 0, 1000',
  ].join(' ')
  const rows = asArray(await runQuery(ctx, site, cfg, key, query)).map((row) => row?.item ?? row)
  const ownerSeen = new Map()
  const creators = new Map()
  const statuses = new Set()
  const moduleSeen = new Map()
  for (const row of rows) {
    const { creatorUuid, creatorName } = row?.field003 ?? {}
    if (creatorUuid && creatorName) creators.set(creatorUuid, creatorName)
    if (row?.field005?.status) statuses.add(row.field005.status)
    const ownerId = row?.field004?.ownerUuid
    const ownerName = row?.field004?.assignee
    if (ownerId || ownerName) {
      const mapKey = ownerId || ownerName
      const entry = ownerSeen.get(mapKey) ?? { id: ownerId || ownerName, name: ownerName || mapKey, count: 0 }
      entry.count += 1
      ownerSeen.set(mapKey, entry)
    }
    for (const module of normalizeModules(row.field054)) {
      const entry = moduleSeen.get(module.id) ?? { id: module.id, name: module.name, count: 0 }
      entry.count += 1
      moduleSeen.set(module.id, entry)
    }
  }
  const byCount = (a, b) => b.count - a.count || a.name.localeCompare(b.name)
  return { owners: [...ownerSeen.values()].sort(byCount), modules: [...moduleSeen.values()].sort(byCount), creators, statuses }
}

async function facets(ctx, site, cfg, key, cache) {
  if (cache.value && Date.now() - cache.at < META_TTL_MS) return cache.value
  const value = await runFacets(ctx, site, cfg, key)
  cache.value = value
  cache.at = Date.now()
  return value
}

async function list(ctx, site, cfg, key, body, metaCache, facetCache) {
  const configuredTypes = cleanList(cfg.issueTypeIds)
  let types = cleanList(body?.types).length ? cleanList(body?.types) : configuredTypes
  const warnings = []
  if (!types.length) {
    const known = await meta(ctx, site, cfg, key, metaCache).catch(() => null)
    types = (known?.types ?? []).map((type) => type.id)
    if (!types.length && site.auth === 'mcp') {
      // No explicit type restriction: a missing type catalog need not block the project query.
      types = [null]
    } else if (!types.length) warnings.push('没有可查询的工作项类型，请检查 issueTypeIds 或工程配置')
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
  const mine = ['assignee', 'creator', 'others'].includes(body?.mine) ? body.mine : ''
  const creators = cleanList(body?.creatorIds)

  const queries = []
  const statusIdsByType = {}
  if (statusNames.length) {
    const known = await meta(ctx, site, cfg, key, metaCache).catch(() => null)
    const wanted = new Set(statusNames.map((name) => name.toLowerCase()))
    for (const typeId of types) {
      const ids = (known?.statusesByType?.[typeId] ?? [])
        .filter((status) => wanted.has(String(status.name).toLowerCase()))
        .map((status) => status.id)
      if (ids.length) statusIdsByType[typeId] = ids
    }
    if (!Object.keys(statusIdsByType).length && !types.includes(null)) {
      warnings.push('状态名没有匹配到状态 ID，已改为本地过滤')
    }
  }
  const pages = await Promise.all(
    types.map(async (typeId) => {
      const statusIds = statusIdsByType[typeId] ?? []
      const base = { owners: ownerIds, creators, mine, keyword, modules: moduleIds, from, to }
      const queryOnce = async (opts, withAssess = true) => {
        const text = issueQuery(cfg, typeId, opts, withAssess)
        queries.push(text)
        try {
          return asArray(await runQuery(ctx, site, cfg, key, text))
        } catch (error) {
          if (withAssess && isUnknownAssessFieldError(error)) {
            const fallback = issueQuery(cfg, typeId, opts, false)
            queries.push(fallback)
            return asArray(await runQuery(ctx, site, cfg, key, fallback))
          }
          throw error
        }
      }
      try {
        return await queryOnce({ ...base, statusIds })
      } catch (error) {
        if (!statusIds.length) {
          warnings.push('查询失败：' + describe(error))
          return []
        }
        warnings.push('状态筛选回退到本地过滤：' + describe(error))
        try {
          return await queryOnce(base)
        } catch (retryError) {
          warnings.push('查询失败：' + describe(retryError))
          return []
        }
      }
    }),
  )

  let items = pages.flat().map(toSummary).map((it) => ({
    ...it,
    connectionId: cfg.ref,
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
  if (!facetCache) return { items, warnings }
  const facet = await facets(ctx, site, cfg, key, facetCache).catch((error) => {
    warnings.push('筛选选项加载失败：' + describe(error))
    return null
  })
  const owners = facet?.owners ?? deriveOwners(items)
  const modules = facet?.modules ?? []
  return { items, owners, modules, warnings, query: queries.join('; '), fetchedAt: Date.now() }
}

/** Search work items of the active project for the conversation @ picker. */
async function referenceSearch(ctx, defaults, body, caches) {
  const { site, project, cfg, key } = await projectContext(ctx, defaults, body)
  const query = cleanText(body?.query).slice(0, 100)
  // ONESQL's ~ operator only filters the title (field001). When the query looks
  // like an issue key (PROJ-123), fetch the page and match display_id locally.
  const keySearch = /^[A-Za-z][A-Za-z0-9_]*-[0-9]*$/.test(query)
  const result = await list(
    ctx,
    site,
    cfg,
    key,
    { keyword: keySearch ? '' : query, includeClosed: true },
    cacheFor(caches, 'meta', cfg),
  )
  // The composer signal does not track project or account changes. Recheck
  // the original selector without refreshing MCP tokens or retrying the query.
  const current = await projectTarget(defaults, body)
  await projectAuth(ctx, current.site, current.cfg, cfg.cacheScope)
  if (!result.items.length && result.warnings.length) throw fail(502, 'ONES 工作项查询失败')
  const needle = query.toLowerCase()
  const projectName = project.name || projectLabel(site, project)
  const items = result.items
    .filter((item) => item.id && (!needle || `${item.key ?? ''} ${item.title ?? ''}`.toLowerCase().includes(needle)))
    .sort((a, b) => Number(b.key?.toLowerCase() === needle) - Number(a.key?.toLowerCase() === needle))
    .slice(0, 20)
    .map((item) => ({
      ref: `dsh-ones:${cfg.siteId}:${cfg.id}:${item.id}`,
      id: item.id,
      key: item.key,
      title: item.title,
      statusName: item.statusName,
      ownerName: item.ownerName,
      moduleNames: item.moduleNames,
      url: item.url || onesWebUrl(cfg, item.id),
      connectionId: cfg.ref,
      projectName,
    }))
  return {
    items,
    project: { ref: cfg.ref, name: projectName },
    fetchedAt: Date.now(),
  }
}

async function aggregate(ctx, defaults, body, caches) {
  const state = await readSites(defaults)
  const mine = ['all', 'creator', 'others'].includes(body?.mine) ? body.mine : 'assignee'
  const selected = cleanList(body?.creators)
  const statuses = cleanList(body?.statuses)
  const statusOptions = new Set(statuses)
  const creatorOptions = new Map()
  const keyword = typeof body?.keyword === 'string' ? body.keyword.trim() : ''
  const types = cleanList(body?.types)
  const from = Number.isFinite(body?.createdFrom) ? Number(body.createdFrom) : null
  const to = Number.isFinite(body?.createdTo) ? Number(body.createdTo) : null
  const groups = await Promise.all(
    state.sites.flatMap((site) =>
      site.projects.map(async (project) => {
        const cfg = cfgFor(site, project)
        const base = {
          id: `${site.id}:${project.id}`,
          connectionId: project.id,
          name: project.name,
          label: projectLabel(site, project),
          baseUrl: site.baseUrl,
          webUrl: webOrigin(cfg),
          teamId: project.teamId,
          projectId: project.projectId,
          projectKey: project.projectKey,
          items: [],
          warnings: [],
          error: null,
        }
        if (!site.baseUrl || !project.teamId || !project.projectId) return { ...base, error: '连接配置不完整' }
        try {
          const expected = body?.cacheScopes === undefined ? undefined : body.cacheScopes?.[cfg.ref] ?? null
          const key = await projectKey(ctx, site, cfg, expected)
          base.cacheScope = cfg.cacheScope
          const prefix = `${site.id}:${project.teamId}:`
          const creatorIds = selected.filter(id => id.startsWith(prefix)).map(id => id.slice(prefix.length)).filter(Boolean)
          const facetCache = cacheFor(caches, 'facet', cfg)
          const skip = selected.length > 0 && !creatorIds.length
          if (skip) await facets(ctx, site, cfg, key, facetCache).catch((error) => {
            base.warnings.push('筛选选项加载失败：' + describe(error))
          })
          const result = skip ? base : await list(
            ctx,
            site,
            cfg,
            key,
            { types, mine, statuses, creatorIds, keyword, includeClosed: body?.includeClosed === true, createdFrom: from ?? undefined, createdTo: to ?? undefined },
            cacheFor(caches, 'meta', cfg),
            facetCache,
          )
          for (const name of facetCache.value?.statuses ?? []) statusOptions.add(name)
          for (const item of result.items) if (item.statusName) statusOptions.add(item.statusName)
          for (const [id, name] of facetCache.value?.creators ?? []) {
            creatorOptions.set(prefix + id, { name, siteName: site.name || site.baseUrl })
          }
          return { ...base, items: result.items, warnings: result.warnings ?? [], fetchedAt: result.fetchedAt }
        } catch (error) {
          return { ...base, error: describe(error) }
        }
      }),
    ),
  )
  const nameCounts = new Map()
  for (const { name } of creatorOptions.values()) nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1)
  const creators = Array.from(creatorOptions, ([id, { name, siteName }]) => ({
    id,
    name: nameCounts.get(name) > 1 ? `${name} · ${siteName}` : name,
  })).sort((a, b) => a.name.localeCompare(b.name))
  return { groups, mine, keyword, creators, statuses: [...statusOptions].sort(), fetchedAt: Date.now() }
}

// Only identifiers supplied by ONES count as evidence. A project-less legacy
// response can still be read, but cannot authorize a write. A conflicting
// response must not be combined with the requested issue's comments or links.
function verifyIssue(item, id, cfg) {
  const supplied = values => values.filter(value => value != null && value !== '')
  const ids = supplied([item?.uuid, item?.id])
  const nested = value => typeof value === 'string' ? [value] : [value?.id, value?.uuid]
  const fields = Array.isArray(item?.fieldValues) ? item.fieldValues : []
  const projects = supplied([item?.projectID, item?.projectId, item?.projectUUID, item?.projectUuid, item?.project_uuid,
    ...nested(item?.project), ...nested(item?.field006),
    ...fields.filter(row => (row?.fieldID ?? row?.fieldId ?? row?.id) === 'field006').flatMap(row => nested(row.value))])
  const teams = supplied([item?.teamID, item?.teamId, item?.teamUUID, item?.teamUuid, item?.team_uuid, ...nested(item?.team)])
  if (!ids.length || ids.some(value => value !== id) || projects.some(value => value !== cfg.projectId) || teams.some(value => value !== cfg.teamId)) {
    throw fail(409, '工作项或工程与请求不一致，请重新选择')
  }
  return projects.length > 0
}

async function verifyWriteTarget(ctx, site, cfg, key, id) {
  const raw = site.auth === 'mcp'
    ? await mcpTool(ctx, site, key, 'get_issue_details', { issueID: id })
    : await ones(cfg, key, 'GET', path(cfg, '/project/issues/' + id))
  const item = unwrapItem(site.auth === 'mcp' ? raw?.data ?? raw : raw)
  if (!verifyIssue(item, id, cfg)) throw fail(409, '无法核实工作项归属，已阻止写入')
}

async function detail(ctx, site, cfg, key, body, metaCache = { at: 0, value: null }) {
  const id = requireId(body?.id)
  if (site.auth === 'mcp') return mcpDetail(ctx, site, cfg, key, id, metaCache)
  const extrasQuery = [
    'SELECT uuid, display_id, field001 as title,',
    'field054.uuid as moduleUuid, field054.name as moduleName,',
    'field037.name as releaseName, field037.uuid as releaseUuid',
    'FROM issue',
    `WHERE uuid = '${escape(id)}'`,
    'LIMIT 0, 10',
  ].join(' ')
  const unavailable = []
  const [raw, comments, workflows, extras] = await Promise.all([
    ones(cfg, key, 'GET', path(cfg, '/project/issues/' + id)),
    ones(cfg, key, 'GET', path(cfg, '/project/issues/' + id + '/comments'))
      .then((d) => asArray(d))
      .catch(() => { unavailable.push('comments'); return [] }),
    ones(cfg, key, 'GET', path(cfg, '/project/issues/' + id, { action: 'executableWorkflow' }))
      .then((d) => asArray(d))
      .catch(() => { unavailable.push('workflows'); return [] }),
    onesQuery(cfg, key, extrasQuery)
      .then((rows) => asArray(rows)[0] ?? null)
      .catch(() => null),
  ])
  const known = await meta(ctx, site, cfg, key, metaCache).catch(() => null)
  const item = { ...unwrapItem(raw), ...(extras ? { field054: extras.field054, field037: extras.field037 } : {}) }
  return {
    issue: toDetail(item, id, cfg, known), unavailable,
    comments: comments.map(toComment).filter((c) => c.text && c.text !== '该评论已删除'),
    workflows: workflows.map((w) => ({
      id: w?.id ?? w?.uuid,
      name: w?.name ?? w?.start_state?.name ?? '',
      startName: w?.start_state?.name ?? '',
      endName: w?.end_state?.name ?? '',
      endId: cleanId(w?.end_state?.uuid ?? w?.end_state?.id ?? w?.end),
    })).filter((w) => w.id),
  }
}

async function mcpDetail(ctx, site, cfg, key, id, metaCache) {
  const unavailable = []
  const [raw, commentsRes, workflowsRes] = await Promise.all([
    mcpTool(ctx, site, key, 'get_issue_details', { issueID: id }),
    mcpTool(ctx, site, key, 'get_list_of_issue_comments', { issueID: id }).catch(() => { unavailable.push('comments'); return null }),
    mcpTool(ctx, site, key, 'get_issue_executable_workflows', { issueID: id }).catch(() => { unavailable.push('workflows'); return null }),
  ])
  const data = unwrapItem(raw?.data ?? raw)
  const known = await meta(ctx, site, cfg, key, metaCache).catch(() => null)
  const statusNames = new Map()
  for (const list of Object.values(known?.statusesByType ?? {})) {
    for (const status of list ?? []) if (!statusNames.has(status.id)) statusNames.set(status.id, status.name)
  }
  const statusName = (statusId, fallback) => statusNames.get(statusId) ?? fallback ?? statusId ?? ''
  const workflows = asArray(workflowsRes?.data ?? workflowsRes)
    .map((w) => ({
      id: w?.id ?? w?.uuid,
      name: w?.name,
      startName: statusName(w?.start?.id ?? w?.start?.uuid ?? w?.start, w?.start?.name ?? w?.name),
      endName: statusName(w?.end?.id ?? w?.end?.uuid ?? w?.end, w?.end?.name ?? w?.name),
      endId: cleanId(w?.end?.id ?? w?.end?.uuid ?? w?.end),
    }))
    .filter((w) => w.id)
  return {
    issue: toDetail(mapMcpIssue(data, cfg), id, cfg, known, data), unavailable,
    comments: asArray(commentsRes?.data ?? commentsRes).map(toComment).filter((c) => c.text && c.text !== '该评论已删除'),
    workflows,
  }
}

function normalizeMcpReleases(value) {
  const list = Array.isArray(value) ? value : value ? [value] : []
  return list
    .map((entry) => ({
      releaseUuid: entry?.releaseUuid ?? entry?.uuid ?? entry?.id,
      releaseName: entry?.releaseName ?? entry?.name,
    }))
    .filter((entry) => entry.releaseUuid && entry.releaseName)
}

function mapMcpIssue(data, cfg) {
  const created = Number(data?.createTime ?? 0)
  return {
    uuid: data?.id ?? data?.uuid,
    display_id: data?.humanReadableKey ?? data?.display_id ?? data?.key,
    title: data?.title ?? '(无标题)',
    field005: { status: data?.status?.name ?? '' },
    field004: { assignee: data?.assignee?.name ?? '', ownerUuid: data?.assignee?.id ?? '' },
    field007: { typeName: data?.issueType?.name ?? '' },
    field012: { priority: data?.priority?.name ?? '' },
    field054: (data?.projectModules ?? []).map((m) => ({ moduleUuid: m.id, moduleName: m.name })),
    field037: normalizeMcpReleases(data?.publishVersion),
    fieldValues: Array.isArray(data?.fieldValues) ? data.fieldValues : [],
    created: created > 1e14 ? Math.floor(created / 1000) : created,
    description: data?.description ?? '',
    url: data?.url ?? '',
    _mcp: true,
    _site: cfg.siteId,
  }
}

async function transition(ctx, site, cfg, key, body) {
  const id = requireId(body?.id)
  const workflowId = requireId(body?.workflowId)
  await verifyWriteTarget(ctx, site, cfg, key, id)
  if (site.auth === 'mcp') {
    try {
      const result = await mcpTool(ctx, site, key, 'execute_issue_workflow', { issueID: id, id: workflowId })
      return { ok: true, result: result ?? null }
    } catch (error) {
      return { ok: false, error: describe(error), requiredFields: error?.payload?.errorData?.fields ?? error?.payload?.data?.fields ?? null }
    }
  }
  try {
    const result = await ones(cfg, key, 'POST', path(cfg, '/project/issues/' + id, { action: 'executeWorkflow' }), {
      id: workflowId,
    })
    return { ok: true, result: result ?? null }
  } catch (error) {
    const data = error?.payload?.errorData ?? error?.payload?.data ?? null
    return { ok: false, error: describe(error), requiredFields: data?.fields ?? null }
  }
}

/** 发表评论；带 repliedMessageID 时是回复某条评论。ONES 评论正文上限 65535 字符，这里按界面显示限制到 2000。 */
const MAX_COMMENT_LENGTH = 2000

async function comment(ctx, site, cfg, key, body) {
  const id = requireId(body?.id)
  const text = typeof body?.text === 'string' ? body.text.trim() : ''
  if (!text) throw fail(400, '评论内容不能为空')
  if (text.length > MAX_COMMENT_LENGTH) throw fail(400, `评论最多 ${MAX_COMMENT_LENGTH} 字`)
  const payload = { text }
  if (body?.repliedMessageID) {
    payload.repliedMessageID = requireCommentId(body.repliedMessageID)
  }
  await verifyWriteTarget(ctx, site, cfg, key, id)
  if (site.auth === 'mcp') {
    const args = { issueID: id, text }
    if (payload.repliedMessageID) args.repliedMessageID = payload.repliedMessageID
    const result = await mcpTool(ctx, site, key, 'post_issue_comment', args)
    return { ok: true, comment: result ?? null }
  }
  const result = await ones(cfg, key, 'POST', path(cfg, '/project/issues/' + id + '/comments'), payload)
  return { ok: true, comment: result ?? null }
}

/** Update the ONES assessment fields (Size / 计划交付日期 / CloudPlan) on one issue. */
async function updateFields(ctx, site, cfg, key, body, metaCache = { at: 0, value: null }) {
  const id = requireId(body?.id)
  const fields = body?.fields
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw fail(400, '缺少要更新的字段')
  const keys = Object.keys(fields)
  if (!keys.length) throw fail(400, '没有要更新的字段')
  const allowedKeys = new Set(ASSESS_FIELDS.map((field) => field.key))
  const unknown = keys.find((key) => !allowedKeys.has(key))
  if (unknown) throw fail(400, `不支持的字段：${unknown}`)

  const known = await meta(ctx, site, cfg, key, metaCache)
  const custom = known?.customFields ?? {}
  const restValues = []
  const mcpValues = []

  if ('size' in fields) {
    const field = custom.size
    if (!field) throw fail(400, '当前工程没有 Size 字段')
    const optionId = cleanText(fields.size)
    if (!optionId || !field.options.some((option) => option.id === optionId)) {
      throw fail(400, 'Size 选项无效')
    }
    restValues.push({ fieldID: field.id, type: 1, value: optionId })
    mcpValues.push({ fieldID: field.id, value: optionId })
  }

  if ('plannedDelivery' in fields) {
    const field = custom.plannedDelivery
    if (!field) throw fail(400, '当前工程没有计划交付日期字段')
    if (typeof fields.plannedDelivery !== 'string' || (fields.plannedDelivery && !fields.plannedDelivery.trim())) {
      throw fail(400, '计划交付日期应为 YYYY-MM-DD，清空请传空字符串')
    }
    const date = cleanText(fields.plannedDelivery)
    if (!date) {
      restValues.push({ fieldID: field.id, type: 2, value: null })
      mcpValues.push({ fieldID: field.id, value: null })
    } else {
      const seconds = assessDateEpochSeconds(date)
      if (seconds === null) throw fail(400, '计划交付日期格式应为 YYYY-MM-DD')
      restValues.push({ fieldID: field.id, type: 2, value: seconds })
      mcpValues.push({ fieldID: field.id, value: date })
    }
  }

  if ('cloudPlan' in fields) {
    const field = custom.cloudPlan
    if (!field) throw fail(400, '当前工程没有 CloudPlan 字段')
    if (!Array.isArray(fields.cloudPlan)) throw fail(400, 'CloudPlan 需要选项列表')
    if (fields.cloudPlan.some((entry) => !cleanText(entry))) throw fail(400, 'CloudPlan 选项无效')
    const ids = [...new Set(fields.cloudPlan.map(cleanText))]
    if (!ids.length) throw fail(400, 'CloudPlan 至少选择一个实例类型')
    const allowed = new Set(field.options.map((option) => option.id))
    if (ids.some((optionId) => !allowed.has(optionId))) throw fail(400, 'CloudPlan 选项无效')
    restValues.push({ fieldID: field.id, type: 16, value: ids })
    mcpValues.push({ fieldID: field.id, value: ids })
  }

  await verifyWriteTarget(ctx, site, cfg, key, id)
  if (site.auth === 'mcp') {
    await mcpTool(ctx, site, key, 'update_issue', { issueID: id, fieldValues: mcpValues })
  } else {
    await ones(cfg, key, 'PUT', path(cfg, '/project/issues/' + id), { fieldValues: restValues })
  }
  return { ok: true }
}

function assessDateEpochSeconds(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const utc = Date.UTC(year, month - 1, day)
  const check = new Date(utc)
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null
  // ONES 的日期字段按 +08:00 归一化；写入当天 00:00 CST 的 epoch 秒，回读会显示毫秒值。
  return Math.floor(utc / 1000) - 8 * 3600
}

function requireCommentId(value) {
  const id = typeof value === 'string' ? value.trim() : ''
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw fail(400, '评论 id 无效')
  return id
}

// ── ONES REST helpers ───────────────────────────────────────────────────────

async function ones(cfg, key, method, suffix, body, options = {}) {
  if (!cfg.baseUrl || !cfg.teamId || (!cfg.projectId && !options.allowNoProject)) {
    throw fail(400, '请先在 ONES 面板设置里配置 baseUrl、teamId、projectId')
  }
  const url = cfg.baseUrl + suffix
  let response
  try {
    response = await request(
      url,
      {
        method,
        headers: {
          authorization: 'Bearer ' + key,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      cfg.proxy,
    )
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
  checkedResult(payload)
  return checkedResult(payload && typeof payload === 'object' && 'data' in payload ? payload.data : payload)
}

async function onesQuery(cfg, key, query) {
  const suffix = '/openapi/v3alpha/onesql/query?teamUUID=' + encodeURIComponent(cfg.teamId)
  return ones(cfg, key, 'POST', suffix, { query })
}

function issueQuery(cfg, typeId, { statusIds = [], owners = [], creators = [], owner = '', mine = '', keyword = '', modules = [], from = null, to = null } = {}, withAssess = true) {
  const where = [`uid(field006) = uid('${cfg.projectId}')`]
  if (typeId !== null) where.push(`uid(field007) = uid('${typeId}')`)
  if (statusIds.length) {
    where.push(`uid(field005) IN (${statusIds.map((id) => `uid('${escape(id)}')`).join(', ')})`)
  }
  if (modules.length) {
    where.push(`uid(field054) IN (${modules.map((id) => `uid('${escape(id)}')`).join(', ')})`)
  }
  if (Number.isFinite(from)) where.push(`field010 >= ${Math.trunc(from)}`)
  if (Number.isFinite(to)) where.push(`field010 <= ${Math.trunc(to)}`)
  if (owners.length) {
    where.push(`uid(field004) IN (${owners.map((id) => `uid('${escape(id)}')`).join(', ')})`)
  } else if (owner) {
    where.push(`uid(field004) = uid('${escape(owner)}')`)
  }
  if (mine === 'assignee') where.push('uid(field004) = currentUser()')
  if (mine === 'creator') where.push('uid(field003) = currentUser()')
  if (mine === 'others') where.push('uid(field003) != currentUser()')
  if (creators.length) where.push(`uid(field003) IN (${creators.map(id => `uid('${escape(id)}')`).join(', ')})`)
  if (keyword) where.push(`field001 ~ '${escape(keyword)}'`)

  const select = [
    'SELECT uuid, display_id, field001 as title, field005.name as status, field004.name as assignee,',
    'field004.uuid as ownerUuid, field007.name as typeName, field012.name as priority, field010 as created,',
    'field054.uuid as moduleUuid, field054.name as moduleName,',
  ]
  if (withAssess) {
    select.push(
      '2Ws1AFC3.name as sizeName, 2Ws1AFC3 as sizeId,',
      "TODATE(HCdVb4NJ, 'YYYY-MM-DD') as plannedDelivery,",
      'Gi7UTy9M.name as cloudPlanName, Gi7UTy9M as cloudPlanRaw,',
    )
  }
  select.push(
    'field037.name as releaseName, field037.uuid as releaseUuid',
    'FROM issue',
    'WHERE ' + where.join(' AND '),
    'ORDER BY field010 DESC',
    `LIMIT 1000, ${MAX_PAGE}`,
  )
  return select.join(' ')
}

function isUnknownAssessFieldError(error) {
  if (!error) return false
  const text = `${error.message ?? ''} ${JSON.stringify(error.payload ?? '')}`
  return /InvalidFieldUUID|NotFound\.WorkItem\.Field|InvalidField/i.test(text)
}

function path(cfg, suffix, params = {}) {
  const search = new URLSearchParams({ teamID: cfg.teamId, ...params })
  return '/openapi/v2' + suffix + '?' + search.toString()
}

function cacheFor(caches, kind, cfg) {
  const key = cfg.ref
  let entry = caches[kind].get(key)
  if (!entry || entry.scope !== cfg.cacheScope) {
    entry = { at: 0, value: null, scope: cfg.cacheScope }
    caches[kind].set(key, entry)
  }
  return entry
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

// ── shaping ─────────────────────────────────────────────────────────────────

function asArray(data) {
  return collectRows(data).map((row) => row?.item ?? row).filter(Boolean)
}

function collectRows(data, depth = 0) {
  if (Array.isArray(data)) return data
  if (!data || typeof data !== 'object' || depth > 3) return []
  for (const key of ['items', 'item_list', 'issues', 'issue_list', 'list', 'records', 'rows', 'data', 'result', 'results']) {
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
    ...assessSummary(item),
    createdAt: Number(created ?? 0) || parseTime(created),
  }
}

function assessSummary(item) {
  const sizeField = pick(item, '2Ws1AFC3')
  const sizeName =
    aliasOf(sizeField, 'sizeName') ||
    (typeof sizeField === 'string' ? sizeField : '') ||
    cleanText(pick(item, 'sizeName'))
  const sizeId =
    cleanText(pick(item, 'sizeId')) ||
    (typeof sizeField === 'string' && !aliasOf(sizeField, 'sizeName') ? sizeField : '')
  const plannedRaw = pick(item, 'plannedDelivery')
  const plannedDelivery = typeof plannedRaw === 'string' ? plannedRaw.slice(0, 10) : ''
  return {
    sizeName,
    sizeId,
    plannedDelivery,
    cloudPlanNames: assessCloudPlanNames(item),
    cloudPlanIds: cleanList(pick(item, 'cloudPlanRaw')),
  }
}

function assessCloudPlanNames(item) {
  const field = pick(item, 'Gi7UTy9M')
  if (Array.isArray(field)) {
    const names = field
      .map((entry) => (typeof entry === 'string' ? entry : aliasOf(entry, 'cloudPlanName') || nameOf(entry)))
      .filter((name) => typeof name === 'string' && name)
    if (names.length) return names
  } else if (field) {
    const one = aliasOf(field, 'cloudPlanName') || nameOf(field)
    if (one) return [String(one)]
  }
  return cleanList(pick(item, 'cloudPlanNames'))
}

function assessFromRaw(item, meta) {
  const values = new Map()
  if (Array.isArray(item?.fieldValues)) {
    for (const entry of item.fieldValues) {
      const fieldId = entry?.fieldID ?? entry?.fieldId ?? entry?.id
      if (typeof fieldId === 'string' && fieldId) values.set(fieldId, entry?.value)
    }
  }
  const present = ASSESS_FIELD_IDS.some((fieldId) => values.has(fieldId))
  if (!present) return { assessPresent: false }
  const custom = meta?.customFields ?? {}
  const optionName = (fieldKey, id) => {
    const found = (custom[fieldKey]?.options ?? []).find((option) => option.id === id)
    return found?.name ?? id
  }
  const sizeId = typeof values.get('2Ws1AFC3') === 'string' ? values.get('2Ws1AFC3') : ''
  const cloudValue = values.get('Gi7UTy9M')
  const cloudPlanIds = toIdList(cloudValue)
  const date = values.get('HCdVb4NJ')
  const plannedDelivery = formatAssessDate(date)
  return {
    assessPresent: true,
    assessKnown: {
      size: Boolean(sizeId),
      plannedDelivery: date === null || date === '' || Boolean(plannedDelivery),
      cloudPlan: Array.isArray(cloudValue) ? cloudPlanIds.length === cloudValue.length : Boolean(cloudPlanIds.length),
    },
    sizeId,
    sizeName: sizeId ? optionName('size', sizeId) : '',
    plannedDelivery,
    cloudPlanIds,
    cloudPlanNames: cloudPlanIds.map((id) => optionName('cloudPlan', id)),
  }
}

function toIdList(value) {
  if (Array.isArray(value)) {
    return value
      .map((entry) => (typeof entry === 'string' ? entry : entry?.uuid ?? entry?.id))
      .filter((entry) => typeof entry === 'string' && entry)
  }
  return typeof value === 'string' && value ? [value] : []
}

function formatAssessDate(value) {
  if (value === null || value === undefined || value === '') return ''
  if (typeof value === 'string') {
    if (/^\d{4}-\d{2}-\d{2}(?:$|[T ]\d{2}:\d{2})/.test(value)) {
      return assessDateEpochSeconds(value.slice(0, 10)) === null || !Number.isFinite(Date.parse(value)) ? '' : value.slice(0, 10)
    }
    if (!/^\d+$/.test(value)) return ''
    const numeric = Number(value)
    if (!Number.isFinite(numeric)) return ''
    return formatEpochDate(numeric)
  }
  if (typeof value === 'number' && Number.isFinite(value)) return formatEpochDate(value)
  return ''
}

function formatEpochDate(value) {
  const ms = value > 1e11 ? value : value > 1e8 ? value * 1000 : value
  const date = new Date(ms)
  if (Number.isNaN(date.getTime())) return ''
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date)
  } catch {
    return date.toISOString().slice(0, 10)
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

function sanitizeRich(input, issueId = '', connectionId = '', cacheScope = '') {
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
      const image = proxiedImage(raw, issueId, connectionId, cacheScope)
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
function proxiedImage(raw, issueId, connectionId, cacheScope) {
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
    const scope = cacheScope ? `&scope=${encodeURIComponent(cacheScope)}` : ''
    const proxy =
      `api/dsh-ones/image?${conn}issue=${encodeURIComponent(issueId)}&id=${encodeURIComponent(attachmentId)}${scope}`
    return `<img class="dso-img" src="${escapeAttr(proxy)}" loading="lazy" decoding="async" alt="">`
  }
  if (!/^https?:\/\//i.test(src) || /[\s"<>]/.test(src)) return ''
  return `<img class="dso-img" src="${escapeAttr(src)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" alt="">`
}

function escapeAttr(value) {
  return String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function toDetail(item, id, cfg, meta, original = item) {
  const identityVerified = verifyIssue(original, id, cfg)
  const html = String(pick(item, 'description') ?? pick(item, 'field016') ?? '')
  const plain = pick(item, 'descriptionText', 'description_text')
  const rich = sanitizeRich(html, id, cfg.ref, cfg.cacheScope)
  const assess = assessFromRaw(item, meta)
  return {
    ...toSummary(item),
    ...assess,
    identityVerified,
    statusId: cleanId(original.status?.uuid ?? original.status?.id ?? original.statusId ?? original.statusID ?? original.field005?.uuid ?? original.field005?.id),
    cacheScope: cfg.cacheScope,
    connectionId: cfg.ref,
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
