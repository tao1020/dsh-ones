// Throwaway harness: drives the host half of dsh-ones with a fake ctx and fake ONES.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { register } from '../lib/index.js'

const routes = new Map()
const store = new Map()
const promptSections = []
const disposers = []
function unload() {
  for (const dispose of disposers.splice(0).reverse()) dispose()
  assert.equal(routes.size, 0)
  assert.equal(promptSections.length, 0)
}
const testHome = await mkdtemp(join(tmpdir(), 'dsh-ones-test-'))
process.env.DSH_HOME = `  ${testHome}  `
const sitesPath = join(testHome, 'data', 'dsh-ones', 'sites.json')

async function sitesFileExists() {
  try {
    await stat(sitesPath)
    return true
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
}

function assertCredentialRecord(key, record) {
  assert.ok(record && typeof record === 'object' && !Array.isArray(record), `record ${key} is a mapping`)
  if (record.kind === 'api-key') {
    for (const field of Object.keys(record)) {
      assert.ok(['kind', 'key', 'env'].includes(field), `api-key record ${key} has unknown field ${field}`)
    }
    if (record.key !== undefined) assert.ok(typeof record.key === 'string' && record.key.length > 0, 'api-key key is non-empty')
  } else {
    assert.equal(record.kind, 'grant', `record ${key} must use a kind dsh-credentials supports`)
    assert.deepEqual(Object.keys(record).sort(), ['kind', 'payload'], `grant record ${key} has only kind/payload`)
  }
  assert.deepEqual(JSON.parse(JSON.stringify(record)), record, `record ${key} survives a JSON round trip`)
}

function assertCredentialKey(key) {
  const segments = key.split('/')
  assert.equal(segments.length, 2, `credential key ${key} has exactly two segments`)
  for (const segment of segments) {
    assert.match(segment, /^[a-z][a-z0-9-]*$/, `credential key ${key} matches the two-segment grammar`)
  }
}

const ctx = {
  effect(fn) {
    disposers.push(fn())
  },
  get(name) {
    if (name === 'webServer') {
      return {
        register(route) {
          assert.equal(route.kind, 'exact')
          assert.ok(!routes.has(route.path), `duplicate route ${route.path}`)
          routes.set(route.path, route)
          return () => routes.delete(route.path)
        },
      }
    }
    if (name === 'systemPrompt') {
      return {
        section(definition) {
          promptSections.push(definition)
          return () => promptSections.splice(promptSections.indexOf(definition), 1)
        },
      }
    }
    return undefined
  },
  credentials: {
    async readRecord(key) {
      assertCredentialKey(key)
      return store.get(key)
    },
    async modifyRecord(key, mutate) {
      assertCredentialKey(key)
      const next = await mutate(store.get(key))
      if (next) {
        assertCredentialRecord(key, next)
        store.set(key, next)
      }
      return next
    },
    async deleteRecord(key) {
      assertCredentialKey(key)
      store.delete(key)
    },
  },
}

const load = () => register(ctx, {
  baseUrl: 'https://ones.example.com',
  teamId: 'team-test',
  projectId: 'project-test',
  projectKey: 'PROJ',
  issueTypeIds: ['type-req', 'type-bug', 'type-subtask', 'type-release'],
}, (...args) => globalThis.fetch(...args))
load()

assert.equal(promptSections.length, 1, 'assessment guidance is contributed to the system prompt')
assert.equal(promptSections[0].name, 'dsh-ones:assess-fields')
assert.match(promptSections[0].text, /Size/)
assert.match(promptSections[0].text, /计划交付日期/)
assert.match(promptSections[0].text, /CloudPlan/)
assert.match(promptSections[0].text, /Starter \/ Essential \/ Premium/)
assert.match(promptSections[0].text, /没写的类型不用支持/)

const PATHS = {
  status: '/api/dsh-ones/status',
  key: '/api/dsh-ones/key',
  config: '/api/dsh-ones/config',
  active: '/api/dsh-ones/active',
  project: '/api/dsh-ones/project',
  'remove-project': '/api/dsh-ones/remove-project',
  'site/projects': '/api/dsh-ones/site/projects',
  'track': '/api/dsh-ones/track',
  'remove-site': '/api/dsh-ones/remove-site',
  'mcp/start': '/api/dsh-ones/mcp/start',
  'mcp/logout': '/api/dsh-ones/mcp/logout',
  meta: '/api/dsh-ones/meta',
  list: '/api/dsh-ones/list',
  'reference/search': '/api/dsh-ones/reference/search',
  aggregate: '/api/dsh-ones/aggregate',
  detail: '/api/dsh-ones/detail',
  fields: '/api/dsh-ones/fields',
  transition: '/api/dsh-ones/transition',
  comment: '/api/dsh-ones/comment',
  image: '/api/dsh-ones/image',
}

function request(name, body) {
  const route = routes.get(PATHS[name])
  assert.ok(route, `route ${name} registered`)
  return new Promise((resolve) => {
    const payload = Buffer.from(JSON.stringify(body ?? {}))
    const req = {
      method: 'POST',
      headers: { host: '127.0.0.1:55163' },
      async *[Symbol.asyncIterator]() {
        yield payload
      },
    }
    const res = {
      statusCode: 0,
      headers: {},
      _body: '',
      setHeader(k, v) {
        this.headers[k] = v
      },
      end(chunk) {
        this._body = chunk
        resolve({ status: this.statusCode, body: JSON.parse(chunk) })
      },
    }
    route.handler(req, res)
  })
}

function requestImage(query) {
  const route = routes.get(PATHS.image)
  assert.ok(route, 'route image registered')
  return new Promise((resolve) => {
    const req = { method: 'GET', url: PATHS.image + '?' + query }
    const res = {
      statusCode: 0,
      headers: {},
      _body: Buffer.alloc(0),
      setHeader(k, v) {
        this.headers[k] = v
      },
      end(chunk) {
        this._body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk ?? '')
        let body = this._body.toString('utf8')
        try {
          body = JSON.parse(body)
        } catch {
          /* binary image */
        }
        resolve({ status: this.statusCode, headers: this.headers, body, bytes: this._body })
      },
    }
    route.handler(req, res)
  })
}

// ── fake ONES ───────────────────────────────────────────────────────────────
const calls = []
let restIdentity = { uuid: 'issue-1', project: { uuid: 'project-test' } }
let mcpIdentity = { id: 'mcp-issue-1', projectID: 'AQJC' }
let mcpDenied = ''
let returnedDate = 1798027200000
globalThis.fetch = async (url, init) => {
  let bodyValue = init.body
  if (typeof bodyValue === 'string') { try { bodyValue = JSON.parse(bodyValue) } catch { /* form body */ } }
  else if (bodyValue && typeof bodyValue === 'object') { bodyValue = Object.fromEntries(bodyValue.entries ? bodyValue.entries() : []) }
  calls.push({ url, method: init.method, body: bodyValue, auth: init.headers.authorization })
  const u = new URL(url)
  const p = u.pathname
  const ok = (data) => new Response(JSON.stringify({ code: 200, data }), { status: 200 })

  if (u.hostname === 'reject.ones.example.com') {
    return new Response(JSON.stringify({ code: 401, message: 'bad key' }), { status: 401 })
  }

  // Self-hosted ONES with MCP OAuth only (no API keys).
  if (u.hostname === 'ones.pingcap.net') {
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
    if (p === '/.well-known/oauth-authorization-server' || p === '/mcp/.well-known/oauth-authorization-server') {
      return json({
        issuer: 'https://ones.pingcap.net/mcp',
        authorization_endpoint: 'https://ones.pingcap.net/mcp/oauth/authorize',
        token_endpoint: 'https://ones.pingcap.net/mcp/oauth/token',
        registration_endpoint: 'https://ones.pingcap.net/mcp/oauth/register',
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
      })
    }
    if (p === '/mcp/oauth/register') return json({ client_id: 'mcp-client-1', client_secret: 'mcp-client-secret', client_name: 'dsh-ones' })
    if (p === '/mcp/oauth/token') return json({ access_token: 'mcp-token-1', refresh_token: 'mcp-refresh-1', expires_in: 3600, scope: 'openid' })
    if (p === '/mcp') {
      const message = JSON.parse(init.body)
      const tool = message.params?.name
      const args = message.params?.arguments ?? {}
      if (message.method === 'tools/call') {
        const okTool = (structured) => json({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: JSON.stringify(structured) }], structuredContent: structured } })
        if (tool === mcpDenied) return okTool({ result: 'FAILURE', message: 'PermissionDenied', errorData: { fields: [{ fieldID: 'field036' }] } })
        if (tool === 'get_issue_fields') {
          if (args.cursor === undefined) return okTool({ data: { list: [{ uuid: 'unrelated' }], pageInfo: { hasNextPage: true, endCursor: '49' } } })
          assert.equal(args.cursor, '50')
          return okTool({
            result: 'SUCCESS',
            data: {
              list: [
                {
                  uuid: '2Ws1AFC3',
                  name: 'Size',
                  options: [
                    { uuid: 'DotmmjsG', value: '未评估' },
                    { uuid: 'MTZF287r', value: 'M - 5 人天' },
                  ],
                },
                { uuid: 'HCdVb4NJ', name: '计划交付日期', options: [] },
                {
                  uuid: 'Gi7UTy9M',
                  name: 'CloudPlan',
                  options: [
                    { uuid: 'UU29waaZ', value: 'Starter' },
                    { uuid: 'LaMM21Kg', value: 'Essential' },
                    { uuid: 'A53PHqS6', value: 'Premium' },
                  ],
                },
              ],
            },
          })
        }
        if (tool === 'update_issue') {
          return okTool({ result: 'SUCCESS', data: { id: args.issueID } })
        }
        if (tool === 'get_issue_types') {
          if (args.projectID === 'PROJ2') return okTool({ issueTypes: [] })
          if (args.cursor === undefined) return okTool({ issueTypes: [{ id: 'mcp-type-1', name: '需求' }], pageInfo: { hasNextPage: true, endCursor: 'page2' } })
          assert.equal(args.cursor, 'page2')
          return okTool({ issueTypes: [{ id: 'mcp-type-2', name: '缺陷' }] })
        }
        if (tool === 'get_issue_status') {
          return okTool({ result: 'SUCCESS', data: [{ uuid: 'mcp-status-todo', name: 'TODO' }, { uuid: 'mcp-status-done', name: 'Done' }] })
        }
        if (tool === 'query_issues_by_onesql') {
          const query = String(args.query ?? '')
          if (query.includes("uid('basic-type')") || (query.startsWith('SELECT uuid') && query.includes("uid('PROJ2')"))) {
            if (query.includes('2Ws1AFC3')) {
              if (query.includes("uid('PROJ2')")) return okTool({ code: 404, errcode: 'NotFound.WorkItem.Field.InvalidFieldUUID', reason: 'InvalidFieldUUID' })
              return okTool({ result: 'FAILURE', message: 'NotFound.WorkItem.Field.InvalidFieldUUID', status_code: 404, data: { reason: 'InvalidFieldUUID' } })
            }
            return okTool({ data: [1, 2, 3, 4].map((n) => ({ item: { uuid: 'basic-' + n, display_id: 'SEC-' + n, title: '基础任务 ' + n, field005: { status: '未开始' } } })) })
          }
          if (query.includes("uid('denied-type')")) return okTool({ result: 'FAILURE', message: 'PermissionDenied' })
          if (/uid\('mcp-type-1'\)/.test(query)) {
            return okTool({ data: [{ type: 'item', item: { uuid: 'mcp-issue-1', display_id: 'SEC-1', title: 'MCP 需求 A', field005: { status: 'TODO' }, field004: { assignee: '黄少涛', ownerUuid: 'u9' }, field007: { typeName: '需求' }, field012: { priority: '普通' }, field054: [{ moduleUuid: 'm1', moduleName: '安全' }], field037: [], created: 1797000000000 } }] })
          }
          // 筛选选项查询（无类型过滤）：ONES MCP 要求 SELECT 带 field001（标题）才返回数据
          if (/SELECT field001 as title/.test(query) && !/uid\(field007\)/.test(query)) {
            return okTool({ data: [{ type: 'item', item: { uuid: 'mcp-issue-1', display_id: 'SEC-1', title: 'MCP 需求 A', field003: { creatorUuid: 'c1', creatorName: '示例创建人' }, field005: { status: 'TODO' }, field004: { assignee: '黄少涛', ownerUuid: 'u9' }, field054: [{ moduleUuid: 'm1', moduleName: '安全' }] } }] })
          }
          return okTool({ data: [] })
        }
        if (tool === 'search_for_projects') {
          return okTool({ result: 'SUCCESS', data: { list: [
            { id: 'AQJC', name: '安全基础设施', url: 'https://ones.pingcap.net/project/#/team/N82rF5gn/project/AQJC', isArchive: false },
            { id: 'PROJ2', name: '平台工程', url: 'https://ones.pingcap.net/project/#/team/N82rF5gn/project/PROJ2', isArchive: false },
          ] } })
        }
        if (tool === 'get_issue_details') {
          return okTool({ result: 'SUCCESS', data: { ...mcpIdentity, humanReadableKey: 'SEC-1', title: 'MCP 需求 A', description: '<p>详情</p>', issueType: { id: 'mcp-type-1', name: '需求' }, status: { id: 'mcp-status-todo', name: 'TODO' }, assignee: { id: 'u9', name: '黄少涛' }, projectModules: [{ id: 'm1', name: '安全' }], publishVersion: [], fieldValues: [{ fieldID: '2Ws1AFC3', type: 1, value: 'DotmmjsG' }, { fieldID: 'Gi7UTy9M', type: 16, value: ['UU29waaZ'] }], createTime: 1797000000000000, url: 'https://ones.pingcap.net/project/#/team/N82rF5gn/task/mcp-issue-1' } })
        }
        if (tool === 'get_list_of_issue_comments') {
          return okTool({ result: 'SUCCESS', data: [{ uuid: 'c1', owner: { name: '黄少涛' }, text: 'MCP 评论', createTime: 1797000100000000 }] })
        }
        if (tool === 'get_issue_executable_workflows') {
          return okTool({ result: 'SUCCESS', data: [{ id: 'wf-mcp-1', start: 'mcp-status-todo', end: 'mcp-status-done', name: 'Done' }] })
        }
        if (tool === 'execute_issue_workflow') {
          return okTool({ result: 'SUCCESS' })
        }
        if (tool === 'post_issue_comment') {
          return okTool({ result: 'SUCCESS', data: { id: 'mcp-comment-1' } })
        }
        return okTool({ result: 'SUCCESS' })
      }
      return json({ jsonrpc: '2.0', id: message.id, result: {} })
    }
  }

  if (p === '/openapi/v2/project/projects') return ok({ list: [{ id: 'project-test', name: '测试工程' }, { id: 'project-test-2', name: '测试工程二' }] })
  if (p === '/openapi/v2/project/issueTypes') {
    return ok({ items: [
      { item: { id: 'type-req', name: '需求' } },
      { item: { id: 'type-bug', name: '缺陷' } },
      { item: { id: 'type-subtask', name: '子任务' } },
      { item: { id: 'type-release', name: '发布' } },
      { item: { id: 'type-epic', name: '史诗' } },
    ] })
  }
  if (p === '/openapi/v2/project/issueStatuses') {
    const type = u.searchParams.get('issueTypeID')
    const table = {
      'type-req': [['status-todo', 'TODO'], ['status-in-dev', 'In Dev'], ['status-ready', 'READY FOR RELEASE'], ['status-done', 'Done'], ['status-canceled', 'CANCELED']],
      'type-bug': [['bug-todo', 'TODO'], ['bug-done', 'Done']],
    }
    return ok({ items: (table[type] ?? [['x', 'TODO']]).map(([id, name]) => ({ item: { id, name } })) })
  }
  if (p === '/openapi/v2/project/issueFields') {
    return ok({
      list: [
        {
          id: '2Ws1AFC3',
          name: 'Size',
          options: [
            { id: 'DotmmjsG', value: '未评估' },
            { id: 'MTZF287r', value: 'M - 5 人天' },
          ],
        },
        { id: 'HCdVb4NJ', name: '计划交付日期', options: [] },
        {
          id: 'Gi7UTy9M',
          name: 'CloudPlan',
          options: [
            { id: 'UU29waaZ', value: 'Starter' },
            { id: 'LaMM21Kg', value: 'Essential' },
            { id: 'A53PHqS6', value: 'Premium' },
          ],
        },
      ],
    })
  }
  if (p === '/openapi/v3alpha/onesql/query') {
    // Real envelope: {result, error_code, data:{data:[{type:'item', item:{...}}]}},
    // and a field alias lands INSIDE that field's object.
    const respond = (rows) => new Response(JSON.stringify({ result: 'SUCCESS', error_code: '', data: { data: rows } }), { status: 200 })
    const query = JSON.parse(init.body).query
    const single = (query.match(/WHERE uuid = '([^']+)'/) ?? [])[1]
    if (single) {
      return respond([
        { type: 'item', item: { uuid: single, display_id: 'PROJ-882', title: '示例工作项',
          field054: [{ moduleUuid: 'module-1', moduleName: '模块一' }],
          field037: [{ releaseName: 'release-demo-2', releaseUuid: 'R2' }] } },
      ])
    }
    const type = (query.match(/field007\) = uid\('([^']+)'\)/) ?? [])[1]
    if (!type) {
      return respond([
        { type: 'item', item: { display_id: 'PROJ-686', field003: { creatorUuid: 'c1', creatorName: '示例创建人' }, field004: { ownerUuid: 'u1', assignee: '张三' }, field054: [{ moduleUuid: 'module-1', moduleName: '模块一' }] } },
        { type: 'item', item: { display_id: 'PROJ-738', field004: { ownerUuid: 'u2', assignee: '李四' }, field054: [{ moduleUuid: 'module-2', moduleName: '模块二' }] } },
        { type: 'item', item: { display_id: 'PROJ-882', field004: { ownerUuid: 'u1', assignee: '张三' }, field054: [{ moduleUuid: 'module-1', moduleName: '模块一' }] } },
      ])
    }
    if (type !== 'type-req') return respond([])
    const rows = [
      {
        type: 'item',
        item: {
          uuid: 'issue-1',
          display_id: 'PROJ-686',
          title: '示例需求 A',
          field005: { status: 'TODO' },
          field004: { assignee: '张三', ownerUuid: 'u1' },
          field007: { typeName: '需求' },
          field012: { priority: '普通' },
          field054: [{ moduleUuid: 'module-1', moduleName: '模块一' }],
          field037: [{ releaseName: 'release-demo-1', releaseUuid: 'R1' }],
          '2Ws1AFC3': { sizeName: 'M - 5 人天' },
          sizeId: 'MTZF287r',
          plannedDelivery: '2026-12-23',
          Gi7UTy9M: [{ cloudPlanName: 'Essential' }, { cloudPlanName: 'Premium' }],
          cloudPlanRaw: ['LaMM21Kg', 'A53PHqS6'],
          created: 1765000000000,
        },
      },
      { type: 'item', item: { uuid: 'issue-2', display_id: 'PROJ-738', title: '示例需求 B', field005: { status: 'Done' }, field004: { assignee: '李四', ownerUuid: 'u2' }, field007: { typeName: '需求' }, field054: [{ moduleUuid: 'module-2', moduleName: '模块二' }], created: 1764000000000 } },
    ]
    const wanted = [...query.matchAll(/uid\('([^']+)'\)/g)].map((m) => m[1])
    if (/uid\(field054\) IN \(uid\('module-1'\)\)/.test(query)) {
      return respond(rows.filter((row) => row.item.field054.some((m) => m.moduleUuid === 'module-1')))
    }
    if (/uid\(field005\) IN \(/.test(query)) {
      return respond(rows.filter((row) => wanted.includes(row.item.field005.status === 'TODO' ? 'status-todo' : 'status-done')))
    }
    return respond(rows)
  }
  if (p === '/openapi/v2/project/issues/issue-1' && init.method === 'PUT') {
    return ok({ id: 'issue-1' })
  }
  if (p === '/openapi/v2/project/issues/issue-1' && init.method === 'GET' && !u.searchParams.get('action')) {
    return ok({ item: { ...restIdentity, display_id: 'PROJ-686', field001: { value: '示例需求 A' }, status: { uuid: 'status-todo', name: 'TODO' }, field004: { uuid: 'u1', name: '张三' }, description: '<!--version:3--><!doctype html><html><head><meta charset="utf-8"></head><body><img data-embed-type="image" data-uuid="image:ones-file:att-1" src="https://ones.example.com/project/api/project/team/team-test/res/attachment/att-1?redirect=true"><p>第一行 <a href="https://github.com/example/example-repo/pull/1">PR 链接</a></p><p>第二行 <a href="javascript:alert(1)">坏链接</a></p><p>**加粗了**、*斜体*、`code`、[文档](https://example.com/doc)</p><p>裸链接 https://github.com/tao1020/dsh-ones/releases/tag/v0.3.0 收尾</p><script>alert(1)</script></body></html>', fieldValues: [{ fieldID: '2Ws1AFC3', type: 1, value: 'MTZF287r' }, { fieldID: 'HCdVb4NJ', type: 5, value: returnedDate }, { fieldID: 'Gi7UTy9M', type: 16, value: ['A53PHqS6', 'LaMM21Kg'] }] } })
  }
  if (p === '/openapi/v2/project/issues/issue-2' && init.method === 'GET' && !u.searchParams.get('action')) {
    return ok({ item: { id: 'issue-2', field006: { id: 'project-test' } } })
  }
  if (p === '/openapi/v2/project/issues/issue-1/attachments') {
    return ok({
      list: [
        { id: 'att-1', name: 'a.png', mime: 'image/png', tempURL: 'https://ones.example.com/ones-private-files/private/hash1?X-Amz-Signature=x' },
        { id: 'att-2', name: 'b.png', mime: 'image/png', tempURL: 'https://evil.example.com/private/hash2' },
      ],
    })
  }
  if (p === '/ones-private-files/private/hash1') {
    return new Response(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), {
      status: 200,
      headers: { 'content-type': 'image/png', 'content-length': '8' },
    })
  }
  if (u.hostname === 'evil.example.com') {
    return new Response('nope', { status: 500 })
  }
  if (p === '/openapi/v2/project/issues/issue-1/comments') {
    if (init.method === 'POST') {
      const posted = JSON.parse(init.body)
      return ok({ id: 'c-new', owner: { id: 'u1', name: '张三' }, text: posted.text, createTime: 1765000600000000, repliedMessageID: posted.repliedMessageID })
    }
    return ok({ list: [{ id: 'c1', owner: { id: 'u1', name: '王五' }, text: '已确认', createTime: 1765000500000000 }, { id: 'c2', owner: { id: 'u2', name: '李四' }, text: '该评论已删除', createTime: 1765000500000000 }] })
  }
  if (p === '/openapi/v2/project/issues/issue-1' && u.searchParams.get('action') === 'executableWorkflow') {
    return ok({ items: [{ item: { id: 'workflow-1', start_state: { name: 'TODO' }, end_state: { id: 'status-in-dev', name: 'In Dev' } } }, { item: { id: 'workflow-2', start_state: { name: 'TODO' }, end_state: { name: 'CANCELED' } } }] })
  }
  if (p === '/openapi/v2/project/issues/issue-2' && u.searchParams.get('action') === 'executeWorkflow') {
    return new Response(JSON.stringify({ code: 400, message: 'MissingRequiredFields', errorData: { fields: [{ fieldID: 'field036' }] } }), { status: 400 })
  }
  if (p === '/openapi/v2/project/issues/issue-1' && u.searchParams.get('action') === 'executeWorkflow') {
    return ok({ issue: { uuid: 'issue-1' } })
  }
  return new Response(JSON.stringify({ code: 404, message: 'unexpected ' + p }), { status: 404 })
}

// ── assertions ──────────────────────────────────────────────────────────────
const config = await request('status')
assert.equal(config.body.configured, false)
assert.equal(config.body.connectionConfigured, true)
assert.equal(config.body.baseUrl, 'https://ones.example.com')
assert.equal(config.body.teamId, 'team-test')
assert.equal(config.body.projectId, 'project-test')
assert.equal(config.body.projectKey, 'PROJ')

const listWithoutKey = await request('list', {})
assert.equal(listWithoutKey.status, 428)

const saved = await request('key', { key: 'abc123456789' })
assert.equal(saved.body.configured, true)
assert.equal(calls.length, 1, 'key verified with exactly one ONES call')
assert.equal(calls[0].auth, 'Bearer abc123456789')
assert.ok(calls[0].url.startsWith('https://ones.example.com/openapi/v2/project/projects'))

// 连接配置：必填与地址校验失败时不请求 ONES、不保存
calls.length = 0
const badBaseUrl = await request('config', { baseUrl: 'ftp://ones.example.com', teamId: 'team-test', projectId: 'project-test' })
assert.equal(badBaseUrl.status, 400)
assert.match(badBaseUrl.body.error, /baseUrl/)
const missingTeam = await request('config', { baseUrl: 'https://ones.example.com', teamId: '  ', projectId: 'project-test' })
assert.equal(missingTeam.status, 400)
assert.match(missingTeam.body.error, /teamId/)
const missingProject = await request('config', { baseUrl: 'https://ones.example.com', teamId: 'team-test', projectId: '' })
assert.equal(missingProject.status, 400)
assert.match(missingProject.body.error, /projectId/)
assert.equal(calls.length, 0, 'invalid config never calls ONES')
assert.equal(await sitesFileExists(), false, 'invalid config does not create a sites file')

// Do not send an existing credential to a replacement endpoint, even for validation.
calls.length = 0
const rejected = await request('config', {
  baseUrl: 'https://reject.ones.example.com/',
  teamId: 'team-new',
  projectId: 'project-new',
  projectKey: 'NEW',
})
assert.equal(rejected.status, 409)
assert.match(rejected.body.error, /清除.*API Key/)
assert.equal((await request('config', { auth: 'mcp' })).status, 409)
assert.equal((await request('status')).body.baseUrl, config.body.baseUrl)
assert.equal(store.get('ones/api-key').key, 'abc123456789')
assert.equal(calls.length, 0)
assert.equal(await sitesFileExists(), false, 'failed validation does not create a sites file')
await request('key', { key: '' })

// 保存成功：去掉末尾斜杠、写入凭据库、下一次请求立即用新配置覆盖 profile 默认值
calls.length = 0
const savedConfig = await request('config', {
  baseUrl: 'https://new.ones.example.com/',
  teamId: 'team-new',
  projectId: 'project-new',
  projectKey: 'NEW',
})
assert.equal(savedConfig.status, 200)
assert.equal(savedConfig.body.connectionConfigured, true)
assert.equal(savedConfig.body.baseUrl, 'https://new.ones.example.com')
assert.equal(savedConfig.body.teamId, 'team-new')
assert.equal(savedConfig.body.projectId, 'project-new')
assert.equal(savedConfig.body.projectKey, 'NEW')
assert.equal(calls.length, 0)
assert.equal(savedConfig.body.configured, false)
assert.equal((await request('key', { key: 'abc123456789' })).status, 200)
assert.equal(calls.length, 1, 'only the explicitly entered key is verified')
assert.ok(calls[0].url.startsWith('https://new.ones.example.com/openapi/v2/project/projects?teamID=team-new'))
const storedSites = JSON.parse(await readFile(sitesPath, 'utf8'))
assert.deepEqual(storedSites, {
  version: 1,
  activeProjectRef: 'default:p-default',
  sites: [
    {
      id: 'default',
      name: '',
      baseUrl: 'https://new.ones.example.com',
      webUrl: '',
      proxy: '',
      teamId: 'team-new',
      auth: 'apiKey',
      projects: [
        {
          id: 'p-default',
          name: '',
          teamId: 'team-new',
          projectId: 'project-new',
          projectKey: 'NEW',
          issueTypeIds: ['type-req', 'type-bug', 'type-subtask', 'type-release'],
        },
      ],
    },
  ],
})
assert.equal(store.has('ones/sites'), false, 'sites never enter the credential store')
assert.equal((await stat(sitesPath)).mode & 0o777, 0o600, 'sites file is owner-readable only')

const overridden = await request('status')
assert.equal(overridden.body.configured, true)
assert.equal(overridden.body.connectionConfigured, true)
assert.equal(overridden.body.baseUrl, 'https://new.ones.example.com')
assert.equal(overridden.body.teamId, 'team-new')
assert.equal(overridden.body.projectId, 'project-new')
assert.equal(overridden.body.projectKey, 'NEW')

calls.length = 0
await request('meta')
assert.ok(calls.some((call) => call.url.startsWith('https://new.ones.example.com/openapi/v2/project/issueTypes?teamID=team-new')), 'meta uses stored config')

// 恢复原配置，后续断言继续使用 profile 默认值；保存后下一次 meta 必须重新拉取（缓存已清）
await request('key', { key: '' })
calls.length = 0
await request('config', {
  baseUrl: 'https://ones.example.com',
  teamId: 'team-test',
  projectId: 'project-test',
  projectKey: 'PROJ',
})
await request('key', { key: 'abc123456789' })
calls.length = 0
await request('meta')
assert.ok(calls.some((call) => call.url.startsWith('https://ones.example.com/openapi/v2/project/issueTypes?teamID=team-test')), 'meta refetches after config change')

const meta = await request('meta')
assert.deepEqual(meta.body.types.map((x) => x.name), ['需求', '缺陷', '子任务', '发布'], 'epic filtered out')
assert.equal(meta.body.statusesByType['type-req'].length, 5)
assert.deepEqual(meta.body.customFields.size.options, [
  { id: 'DotmmjsG', name: '未评估' },
  { id: 'MTZF287r', name: 'M - 5 人天' },
])
assert.deepEqual(meta.body.customFields.cloudPlan.options.map((o) => o.name), ['Starter', 'Essential', 'Premium'])
assert.equal(meta.body.customFields.plannedDelivery.kind, 'date')

const listed = await request('list', { types: [], includeClosed: false })
assert.equal(listed.body.items.length, 1, 'Done filtered out by default')
assert.equal(listed.body.items[0].key, 'PROJ-686')
assert.equal(listed.body.items[0].statusName, 'TODO')
assert.equal(listed.body.items[0].ownerName, '张三')
assert.deepEqual(listed.body.owners.map((x) => [x.name, x.count]), [['张三', 2], ['李四', 1]])
assert.deepEqual(listed.body.modules.map((x) => [x.name, x.count]), [['模块一', 2], ['模块二', 1]])
assert.equal(listed.body.items[0].sizeName, 'M - 5 人天')
assert.equal(listed.body.items[0].sizeId, 'MTZF287r')
assert.equal(listed.body.items[0].plannedDelivery, '2026-12-23')
assert.deepEqual(listed.body.items[0].cloudPlanNames, ['Essential', 'Premium'])
assert.deepEqual(listed.body.items[0].cloudPlanIds, ['LaMM21Kg', 'A53PHqS6'])
assert.ok(
  calls.some(
    (call) =>
      call.url.includes('/onesql/query') &&
      /2Ws1AFC3\.name as sizeName/.test(call.body.query) &&
      /TODATE\(HCdVb4NJ, 'YYYY-MM-DD'\) as plannedDelivery/.test(call.body.query) &&
      /Gi7UTy9M\.name as cloudPlanName/.test(call.body.query),
  ),
  'list query selects the assessment fields',
)

// 对话 @ 引用：标题关键词与编号查询都返回可插入的 ONES 工作项
calls.length = 0
const refByTitle = await request('reference/search', { query: '示例需求 A' })
assert.equal(refByTitle.status, 200)
assert.deepEqual(refByTitle.body.project, { ref: 'default:p-default', name: 'PROJ' })
assert.equal(refByTitle.body.items.length, 1, 'title search returns only the matching work item')
assert.deepEqual(refByTitle.body.items[0], {
  ref: 'dsh-ones:default:p-default:issue-1',
  id: 'issue-1',
  key: 'PROJ-686',
  title: '示例需求 A',
  statusName: 'TODO',
  ownerName: '张三',
  moduleNames: ['模块一'],
  url: 'https://ones.example.com/project/#/team/team-test/task/issue-1',
  connectionId: 'default:p-default',
  projectName: 'PROJ',
})
assert.ok(calls.some((call) => call.url === 'https://ones.example.com/openapi/v3alpha/onesql/query?teamUUID=team-test'))

const refByKey = await request('reference/search', { query: 'PROJ-738' })
assert.equal(refByKey.status, 200)
assert.deepEqual(refByKey.body.items.map((item) => [item.key, item.title]), [['PROJ-738', '示例需求 B']], 'issue key query matches display_id')

const refNoMatch = await request('reference/search', { query: '不存在的关键词' })
assert.equal(refNoMatch.status, 200)
assert.deepEqual(refNoMatch.body.items, [])

// 多选负责人：走 `uid(field004) IN (…)`，两个 uuid 都在条件里
calls.length = 0
await request('list', { owners: ['u1', 'u2'] })
const multiOwner = calls.find((call) => call.url.includes('/onesql/query'))
assert.ok(multiOwner, 'multi-owner query issued')
assert.match(multiOwner.body.query, /uid\(field004\) IN \(uid\('u1'\), uid\('u2'\)\)/)
assert.deepEqual(listed.body.items[0].moduleNames, ['模块一'])
assert.deepEqual(listed.body.items[0].releaseNames, ['release-demo-1'])
assert.deepEqual(listed.body.items[0].releaseIds, ['R1'])
assert.equal(listed.body.items[0].url, 'https://ones.example.com/project/#/team/team-test/task/issue-1', 'list items carry the canonical ONES task url')
const byModule = await request('list', { modules: ['module-1'] })
assert.equal(byModule.body.items.length, 1)
assert.equal(byModule.body.items[0].key, 'PROJ-686')
assert.match(calls.filter((c) => c.url.includes('onesql')).map((c) => c.body.query).join('\n'), /uid\(field054\) IN \(uid\('module-1'\)\)/)

const listAll = await request('list', { includeClosed: true })
assert.equal(listAll.body.items.length, 2, 'includeClosed keeps Done')

const allQueries = () => calls.filter((c) => c.url.includes('onesql')).map((c) => c.body.query).join('\n')
const query = allQueries()
assert.match(query, /uid\(field006\) = uid\('project-test'\)/)
assert.match(query, /uid\(field007\) = uid\('type-req'\)/)
assert.match(query, /ORDER BY field010 DESC/)
assert.match(query, /LIMIT 1000, 1000/)

const mine = await request('list', { mine: 'assignee', keyword: "it's" })
assert.match(allQueries(), /uid\(field004\) = currentUser\(\)/)
assert.match(allQueries(), /field001 ~ 'it\\'s'/)

const filtered = await request('list', { statuses: ['TODO', 'In Dev'] })
assert.equal(filtered.body.items.length, 1)
assert.match(allQueries(), /uid\(field005\) IN \(uid\('status-todo'\), uid\('status-in-dev'\)\)/)

const detail = await request('detail', { id: 'issue-1' })
assert.equal(detail.body.issue.title, '示例需求 A')
assert.match(detail.body.issue.descriptionHtml, /<p>第一行 <a href="https:\/\/github\.com\/example\/example-repo\/pull\/1" target="_blank"/)
assert.match(detail.body.issue.descriptionHtml, /<img class="dso-img" src="api\/dsh-ones\/image\?conn=default%3Ap-default&amp;issue=issue-1&amp;id=att-1&amp;scope=[\w-]+"[^>]*>/, 'ONES attachment images use the current connection scope')
assert.ok(!/javascript:/i.test(detail.body.issue.descriptionHtml), 'javascript: hrefs are dropped')
assert.ok(!/script/i.test(detail.body.issue.descriptionHtml), 'script tags and their content are dropped')
assert.ok(detail.body.issue.hasImage, 'hasImage flag set')
assert.match(
  detail.body.issue.descriptionHtml,
  /<a href="https:\/\/github\.com\/tao1020\/dsh-ones\/releases\/tag\/v0\.3\.0" target="_blank"[^>]*>https:\/\/github\.com\/tao1020\/dsh-ones\/releases\/tag\/v0\.3\.0<\/a>/,
  'bare url becomes a link',
)
assert.ok(!/<a[^>]*>[^<]*<a/.test(detail.body.issue.descriptionHtml), 'no nested anchors')
assert.ok(!/<strong>加粗了<\/strong>/.test(detail.body.issue.descriptionHtml), 'markdown bold markers stay literal')
assert.match(detail.body.issue.descriptionHtml, /\*\*加粗了\*\*/, 'markers rendered as text')
assert.equal(detail.body.issue.url, 'https://ones.example.com/project/#/team/team-test/task/issue-1')
assert.equal(detail.body.comments[0].author, '王五')
assert.equal(detail.body.comments[0].text, '已确认')
assert.equal(detail.body.comments[0].createdAt, 1765000500000, 'microsecond createTime converted to ms')
assert.equal(detail.body.comments[0].repliedMessageID, '', 'plain comment has no repliedMessageID')
assert.equal(detail.body.comments.length, 1, 'deleted comments omitted from detail')
assert.deepEqual(detail.body.workflows.map((w) => w.endName), ['In Dev', 'CANCELED'])
assert.deepEqual(detail.body.issue.releaseNames, ['release-demo-2'], 'detail merges release links')
assert.deepEqual(detail.body.issue.moduleNames, ['模块一'], 'detail merges modules')
assert.equal(detail.body.issue.assessPresent, true, 'assessment fields present on this work item')
assert.equal(detail.body.issue.sizeId, 'MTZF287r')
assert.equal(detail.body.issue.sizeName, 'M - 5 人天')
assert.equal(detail.body.issue.plannedDelivery, '2026-12-23')
assert.deepEqual(detail.body.issue.cloudPlanIds, ['A53PHqS6', 'LaMM21Kg'])
assert.deepEqual(detail.body.issue.cloudPlanNames, ['Premium', 'Essential'])
assert.equal(detail.body.issue.identityVerified, true)
assert.equal(detail.body.issue.statusId, 'status-todo')
assert.equal(detail.body.workflows[0].endId, 'status-in-dev')
const initialScope = (await request('status', {})).body.connections[0].cacheScope
assert.ok(initialScope && initialScope === detail.body.issue.cacheScope)
for (const value of [null, '', undefined, 'bad-date', '2026-02-30', '2026-10-22bad', 1798027200000]) {
  returnedDate = value
  const fresh = await request('detail', { id: 'issue-1' })
  assert.equal(fresh.body.issue.assessKnown.plannedDelivery, [null, '', 1798027200000].includes(value))
}
const validRest = restIdentity
restIdentity = { id: 'issue-1', projectId: 'project-test' }
assert.equal((await request('detail', { id: 'issue-1' })).body.issue.identityVerified, true)
const mutations = { fields: { fields: { plannedDelivery: '' } }, comment: { text: 'draft' }, transition: { workflowId: 'workflow-1' } }
for (const bad of [{ uuid: 'issue-1' }, { projectId: 'project-test' }, { ...validRest, id: 'wrong' },
  { ...validRest, projectID: 'other' }, { ...validRest, teamId: 'other' }, { id: 'wrong', projectId: 'project-test' }]) {
  restIdentity = bad
  const suspect = await request('detail', { id: 'issue-1' })
  assert.ok(suspect.status === 409 || suspect.body.issue.identityVerified === false)
  calls.length = 0
  for (const [route, args] of Object.entries(mutations)) {
    assert.equal((await request(route, { id: 'issue-1', ...args })).status, 409, route)
  }
  assert.equal(calls.some(call => call.method !== 'GET'), false, 'unverified issue cannot be written')
}
restIdentity = validRest

// 评估字段保存：REST 走 PUT + fieldValues，日期换算成 +08:00 当天 00:00 的 epoch 秒
calls.length = 0
const beforeInvalidWrites = calls.length
for (const connectionId of ['', null, 'broken', 'default:p-default:extra']) {
  for (const route of ['fields', 'comment', 'transition']) {
    const invalid = await request(route, { connectionId, id: 'issue-1', text: 'example', workflowId: 'wf-test', fields: { plannedDelivery: '' } })
    assert.equal(invalid.status, 400)
    assert.match(invalid.body.error, /工程引用/)
  }
}
for (const fields of [{ plannedDelivery: null }, { plannedDelivery: 0 }, { plannedDelivery: ' ' }, { cloudPlan: ['A53PHqS6', null] }]) {
  assert.equal((await request('fields', { id: 'issue-1', fields })).status, 400)
}
assert.equal(calls.length, beforeInvalidWrites, 'bad targets and malformed fields never reach write APIs')
const mockFetch = globalThis.fetch
globalThis.fetch = (url, init) => String(url).includes('/comments') ? Promise.reject(new Error('offline')) : mockFetch(url, init)
try {
  const partial = await request('detail', { id: 'issue-1' })
  assert.deepEqual(partial.body.unavailable, ['comments'])
  assert.ok(partial.body.workflows.length)
} finally {
  globalThis.fetch = mockFetch
}

const savedFields = await request('fields', {
  id: 'issue-1',
  fields: {
    size: 'DotmmjsG',
    plannedDelivery: '2026-12-24',
    cloudPlan: ['LaMM21Kg', 'A53PHqS6', 'LaMM21Kg'],
  },
})
assert.equal(savedFields.status, 200)
assert.equal(savedFields.body.ok, true)
const fieldPut = calls.find((call) => call.method === 'PUT' && call.url.includes('/project/issues/issue-1'))
assert.ok(fieldPut, 'field save PUTs the ONES issue')
assert.deepEqual(fieldPut.body, {
  fieldValues: [
    { fieldID: '2Ws1AFC3', type: 1, value: 'DotmmjsG' },
    {
      fieldID: 'HCdVb4NJ',
      type: 2,
      value: Math.floor(Date.parse('2026-12-24T00:00:00+08:00') / 1000),
    },
    { fieldID: 'Gi7UTy9M', type: 16, value: ['LaMM21Kg', 'A53PHqS6'] },
  ],
})

calls.length = 0
const clearedDate = await request('fields', { id: 'issue-1', fields: { plannedDelivery: '' } })
assert.equal(clearedDate.status, 200)
const clearPut = calls.find((call) => call.method === 'PUT' && call.url.includes('/project/issues/issue-1'))
assert.deepEqual(clearPut.body, { fieldValues: [{ fieldID: 'HCdVb4NJ', type: 2, value: null }] })

calls.length = 0
const badSize = await request('fields', { id: 'issue-1', fields: { size: 'not-an-option' } })
assert.equal(badSize.status, 400)
assert.match(badSize.body.error, /Size/)
const emptyCloudPlan = await request('fields', { id: 'issue-1', fields: { cloudPlan: [] } })
assert.equal(emptyCloudPlan.status, 400)
assert.match(emptyCloudPlan.body.error, /CloudPlan/)
const badDate = await request('fields', { id: 'issue-1', fields: { plannedDelivery: '2026-02-30' } })
assert.equal(badDate.status, 400)
assert.match(badDate.body.error, /YYYY-MM-DD/)
const badField = await request('fields', { id: 'issue-1', fields: { priority: 'x' } })
assert.equal(badField.status, 400)
assert.match(badField.body.error, /不支持/)
const emptyFields = await request('fields', { id: 'issue-1', fields: {} })
assert.equal(emptyFields.status, 400)
assert.equal(calls.filter((call) => call.method === 'PUT').length, 0, 'invalid field updates never PUT')

// 图片代理：GET 路由返回 ONES 附件字节；只放行 ONES 域名的临时地址
const image = await requestImage('issue=issue-1&id=att-1')
assert.equal(image.status, 200)
assert.equal(image.headers['content-type'], 'image/png')
assert.deepEqual([...image.bytes], [137, 80, 78, 71, 13, 10, 26, 10])
const missingImage = await requestImage('issue=issue-1&id=att-404')
assert.equal(missingImage.status, 404)
const foreignImage = await requestImage('issue=issue-1&id=att-2')
assert.equal(foreignImage.status, 502)
assert.match(foreignImage.body.error, /不在 ONES 域名内/)

const ranged = await request('list', { createdFrom: 1764547200000, createdTo: 1767225599999 })
assert.match(ranged.body.query, /field010 >= 1764547200000/, 'lower time bound pushed into ONESQL')
assert.match(ranged.body.query, /field010 <= 1767225599999/, 'upper time bound pushed into ONESQL')

const moved = await request('transition', { id: 'issue-1', workflowId: 'workflow-1' })
assert.equal(moved.body.ok, true)

const blocked = await request('transition', { id: 'issue-2', workflowId: 'workflow-3' })
assert.equal(blocked.body.ok, false)
assert.deepEqual(blocked.body.requiredFields, [{ fieldID: 'field036' }])

const badId = await request('detail', { id: '../../etc/passwd' })
assert.equal(badId.status, 400, 'path traversal rejected')

// 发评论与回复评论
calls.length = 0
const sentComment = await request('comment', { id: 'issue-1', text: '来了' })
assert.equal(sentComment.status, 200)
assert.equal(sentComment.body.ok, true)
const postCall = calls.find((c) => c.method === 'POST' && c.url.includes('/project/issues/issue-1/comments'))
assert.ok(postCall, 'comment posts to ONES comments endpoint')
assert.deepEqual(postCall.body, { text: '来了' })

calls.length = 0
const sentReply = await request('comment', { id: 'issue-1', text: '回复你', repliedMessageID: 'c1' })
assert.equal(sentReply.status, 200)
assert.deepEqual(calls.find((c) => c.method === 'POST' && c.url.includes('/comments')).body, { text: '回复你', repliedMessageID: 'c1' }, 'reply carries repliedMessageID')

calls.length = 0
const emptyComment = await request('comment', { id: 'issue-1', text: '   ' })
assert.equal(emptyComment.status, 400, 'blank comment rejected without calling ONES')
assert.equal(calls.length, 0)

const longComment = await request('comment', { id: 'issue-1', text: 'x'.repeat(2001) })
assert.equal(longComment.status, 400, 'overlong comment rejected')
const badReply = await request('comment', { id: 'issue-1', text: 'ok', repliedMessageID: 'bad id!' })
assert.equal(badReply.status, 400, 'invalid repliedMessageID rejected')

// A pending read must not publish results from a previous project or identity.
async function searchDuring(change, connectionId, route = 'reference/search') {
  let changed = false
  const target = { image: '/ones-private-files/', meta: '/project/issueTypes' }[route] ?? '/onesql/query'
  globalThis.fetch = async (url, init) => {
    const response = await mockFetch(url, init)
    if (!changed && String(url).includes(target)) {
      changed = true
      await change()
    }
    return response
  }
  try {
    const result = route === 'image' ? await requestImage('issue=issue-1&id=att-1')
      : await request(route, { query: 'PROJ-686', id: 'issue-1', connectionId })
    assert.ok(changed)
    return result
  } finally {
    globalThis.fetch = mockFetch
  }
}
let replaced
const rotated = await searchDuring(async () => {
  replaced = await request('key', { key: 'abcDifferent6789' })
})
assert.equal(rotated.status, 409)
assert.equal(rotated.body.items, undefined)
assert.notEqual(replaced.body.connections[0].cacheScope, initialScope, 'key rotation with similar mask changes scope')
assert.doesNotMatch(JSON.stringify(replaced.body), /abcDifferent6789/)
calls.length = 0
for (const [route, args] of Object.entries({ ...mutations, detail: {}, list: {}, meta: {} })) {
  assert.equal((await request(route, { id: 'issue-1', ...args, cacheScope: initialScope })).status, 409, route)
}
assert.equal((await requestImage('issue=issue-1&id=att-1&scope=' + initialScope)).status, 409)
assert.equal(calls.length, 0, 'stale panels cannot use replacement credentials')
for (const route of ['meta', 'image', 'list', 'detail', 'aggregate']) {
  const stale = await searchDuring(() => request('key', { key: 'offline-rotated-' + route }), undefined, route)
  if (route === 'aggregate') {
    assert.equal(stale.status, 200)
    assert.deepEqual(stale.body.groups[0].items, [])
    assert.match(stale.body.groups[0].error, /连接已变更/)
  } else {
    assert.equal(stale.status, 409, route)
    assert.deepEqual(Object.keys(stale.body), ['error'])
  }
}
const cleared = await request('key', { key: '' })
assert.equal(cleared.body.configured, false)

// 没有 API Key 时保存连接配置不做远程校验；projectKey 可清空
calls.length = 0
const configWithoutKey = await request('config', {
  baseUrl: 'https://nokey.ones.example.com',
  teamId: 'team-nokey',
  projectId: 'project-nokey',
  projectKey: '',
})
assert.equal(configWithoutKey.status, 200)
assert.equal(calls.length, 0, 'no remote verification without an API key')
assert.equal(configWithoutKey.body.configured, false)
assert.equal(configWithoutKey.body.connectionConfigured, true)
assert.equal(configWithoutKey.body.projectKey, '')
const finalStatus = await request('status')
assert.equal(finalStatus.body.configured, false)
assert.equal(finalStatus.body.connectionConfigured, true)
assert.equal(finalStatus.body.baseUrl, 'https://nokey.ones.example.com')
assert.equal(finalStatus.body.projectKey, '')


// 之前测试可能清空了默认站点的 Key；这里恢复，后续用默认站点做多工程测试
await request('key', { key: 'abc123456789' })

// ── 多站点 / 多工程：一个站点挂多个工程标签 + 独立站点 Key + 聚合 + MCP 授权 ──
calls.length = 0
// 在默认站点下新增第二个工程（同一个 sz.ones.cn，不同团队/工程），不需要再填 Key
const multiProject = await request('project', {
  siteId: 'default',
  rowId: 'new',
  name: '平台工程',
  teamId: 'team-b',
  projectId: 'project-b',
  projectKey: 'PB',
})
assert.equal(multiProject.status, 200, 'second project added to the default site')
assert.equal(multiProject.body.connections.length, 2, 'one tab per project')
assert.equal(multiProject.body.sites.length, 1, 'still a single site')
const projectB = multiProject.body.connections.find((c) => c.projectId === 'project-b')
assert.ok(projectB, 'new project returned')
assert.equal(projectB.ref, 'default:' + projectB.id)
assert.equal(projectB.connectionId, undefined)

// 按工程引用查询：各自用自己的工程 id 发 ONESQL，站点 Key 共用
calls.length = 0
const listB = await request('list', { connectionId: projectB.ref, includeClosed: true })
assert.equal(listB.status, 200)
assert.ok(calls.some((c) => c.url.includes('/onesql/query')), 'queries the project')
const queryB = calls.filter((c) => c.url.includes('/onesql/query')).map((c) => c.body.query).join('\n')
assert.match(queryB, /uid\('project-b'\)/, 'query filters by the new project id')

const projectARef = 'default:p-default'
const activate = connectionId => request('active', { connectionId })
await activate(projectARef)
const switched = await searchDuring(() => activate(projectB.ref))
assert.equal(switched.status, 409)
assert.equal(switched.body.items, undefined)
const pinned = await searchDuring(() => activate(projectARef), projectB.ref)
assert.equal(pinned.status, 200, 'explicit target is independent of the active project')
assert.equal(pinned.body.project.ref, projectB.ref)

// 切换当前工程
const activated = await request('active', { connectionId: projectB.ref })
assert.equal(activated.status, 200)
assert.equal(activated.body.activeId, projectB.ref)
assert.equal(activated.body.teamId, 'team-b')
assert.equal(activated.body.projectId, 'project-b')
const unknownActive = await request('active', { connectionId: 'default:missing' })
assert.equal(unknownActive.status, 404)

// 聚合：每个工程一组（同一站点的两个工程分成两组），单组失败不影响其它组
calls.length = 0
const aggregated = await request('aggregate', { mine: 'assignee' })
assert.equal(aggregated.status, 200)
assert.equal(aggregated.body.groups.length, 2, 'aggregate groups one entry per project')
assert.ok(aggregated.body.groups.some((g) => g.id === projectB.ref))
assert.ok(aggregated.body.groups.every((g) => typeof g.error === 'string' || g.error === null))

// 另建一个 MCP 站点（不填 API Key），并挂一个工程；站点级代理也一起配置
const mcpSite = await request('config', {
  siteId: 'new',
  name: '自建 ONES',
  baseUrl: 'https://ones.pingcap.net',
  webUrl: 'https://ones.pingcap.net',
  auth: 'mcp',
})
assert.equal(mcpSite.status, 200)
assert.equal(mcpSite.body.sites.length, 2)
const mcpSiteInfo = mcpSite.body.sites.find((s) => s.id !== 'default')
assert.equal(mcpSiteInfo.auth, 'mcp')
assert.equal(mcpSiteInfo.proxy, '')
assert.equal(mcpSiteInfo.configured, false, 'MCP site auth starts unconfigured')
const mcpProject = await request('project', {
  siteId: mcpSiteInfo.id,
  rowId: 'new',
  name: '安全基础设施',
  teamId: 'N82rF5gn',
  projectId: 'AQJC',
  projectKey: 'SEC',
})
assert.equal(mcpProject.status, 200)
const mcpProjectInfo = mcpProject.body.connections.find((c) => c.siteId === mcpSiteInfo.id)
assert.ok(mcpProjectInfo, 'MCP project returned')

// apiKey 站点对 key 写入校验；MCP 站点拒绝 API Key（改用授权）
const keyRejected = await request('key', { siteId: mcpSiteInfo.id, key: 'some-key' })
assert.equal(keyRejected.status, 400)
assert.match(keyRejected.body.error, /MCP/)

// 未授权的 MCP 工程：list 返回 428 并提示去授权
const mcpListNoAuth = await request('list', { connectionId: mcpProjectInfo.ref })
assert.equal(mcpListNoAuth.status, 428)
assert.match(mcpListNoAuth.body.error, /MCP 授权/)

// 授权启动：动态注册 + PKCE 授权地址；带回环回调地址
calls.length = 0
const started = await request('mcp/start', { siteId: mcpSiteInfo.id })
assert.equal(started.status, 200)
assert.match(started.body.authorizationUrl, /^https:\/\/ones\.pingcap\.net\/mcp\/oauth\/authorize\?/)
assert.match(started.body.authorizationUrl, /code_challenge_method=S256/)
assert.match(started.body.authorizationUrl, /client_id=/)
const startedRedirect = new URL(started.body.authorizationUrl).searchParams.get('redirect_uri')
assert.match(startedRedirect, /^http:\/\/127\.0\.0\.1:\d+\/callback$/, 'callback uses a loopback redirect, not the DSH web route')
assert.equal(routes.get('/api/dsh-ones/mcp/callback'), undefined, 'no webServer callback route (DSH rejects cross-site navigations with 403)')

// 代理配置：非法地址被拒绝；合法地址保存到站点并回显
// 用当前保存的地址，仅改代理，避免触发地址变化后的远程校验
const currentBase = (await request('status')).body.sites.find((site) => site.id === 'default').baseUrl
const badProxy = await request('config', { siteId: 'default', baseUrl: currentBase, proxy: 'not a url' })
assert.equal(badProxy.status, 400)
assert.match(badProxy.body.error, /proxy/)
const withProxy = await request('config', { siteId: 'default', baseUrl: currentBase, proxy: 'http://127.0.0.1:9' })
assert.equal(withProxy.status, 200)
assert.equal(withProxy.body.sites.find((site) => site.id === 'default').proxy, 'http://127.0.0.1:9', 'proxy is stored on the site')
// 用错的代理请求会失败并报告代理错误，而不是绕过代理直连
let proxyAttempted = false
const originalFetch = globalThis.fetch
globalThis.fetch = (url, init) => {
  if (String(url).startsWith('https://ones.example.com/')) proxyAttempted = true
  return originalFetch(url, init)
}
const viaProxy = await request('list', { connectionId: 'default:p-default' })
globalThis.fetch = originalFetch
// 列表查询失败会转成 warnings 而不是整体报错；代理不可达时错误应来自代理层
assert.equal(viaProxy.status, 200, 'list degrades per-type query failures into warnings')
assert.ok(viaProxy.body.warnings.some((w) => /代理/.test(w)), 'proxy failure is reported in warnings')
assert.equal(proxyAttempted, false, 'a configured proxy prevents a direct fetch to the site')
// 清掉代理，后面继续用直连
await request('config', { siteId: 'default', baseUrl: currentBase, proxy: '' })

// MCP 授权回调：用 authorization code 换 token 并保存；之后列表/详情/流转都走 MCP 工具
// 回调由插件自己的 loopback listener 接收（DSH webServer 会 403 掉跨站 navigate），所以直接请求那个 URL。
async function httpGet(target) {
  const { request: httpRequest } = await import('node:http')
  return new Promise((resolve, reject) => {
    const req = httpRequest(target, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', reject)
    req.end()
  })
}
const startAgain = await request('mcp/start', { siteId: mcpSiteInfo.id })
await assert.rejects(httpGet(startedRedirect), { code: 'ECONNREFUSED' }, 'new authorization closes earlier listener')
const authUrl = new URL(startAgain.body.authorizationUrl)
const stateParam = authUrl.searchParams.get('state')
assert.ok(stateParam, 'authorization url carries state')
const loopbackRedirect = new URL(authUrl.searchParams.get('redirect_uri'))
assert.equal(loopbackRedirect.hostname, '127.0.0.1')
assert.match(loopbackRedirect.pathname, /^\/callback$/)
assert.equal((await httpGet(`${loopbackRedirect}?state=invalid`)).status, 400)
const callbackResult = await httpGet(`${loopbackRedirect.origin}${loopbackRedirect.pathname}?code=mcp-code-1&state=${encodeURIComponent(stateParam)}`)
assert.equal(callbackResult.status, 200, 'callback exchanges the code for tokens')
assert.match(callbackResult.body, /授权成功/)
const mcpKey = 'ones/mcp-' + mcpSiteInfo.id
const mcpGrant = store.get(mcpKey)
assert.equal(mcpGrant?.kind, 'grant', 'mcp tokens stored as a supported grant record')
assert.equal(mcpGrant.payload.accessToken, 'mcp-token-1')
assert.equal(mcpGrant.payload.refreshToken, 'mcp-refresh-1')

const mcpStatus = await request('status')
const mcpSiteAfter = mcpStatus.body.sites.find((s) => s.id === mcpSiteInfo.id)
assert.equal(mcpSiteAfter.configured, true, 'MCP site is configured after authorization')

// 强制过期，验证刷新后的 token 仍写回 grant/payload，而不是旧的自定义 kind
store.set(mcpKey, { kind: 'grant', payload: { ...mcpGrant.payload, expiresAt: Date.now() - 1000 } })
calls.length = 0
const mcpList = await request('list', { connectionId: mcpProjectInfo.ref })
assert.equal(mcpList.status, 200, 'MCP list succeeds')
assert.equal(mcpList.body.items.length, 1)
assert.equal(mcpList.body.items[0].key, 'SEC-1')
assert.equal(mcpList.body.items[0].connectionId, mcpProjectInfo.ref)
assert.ok(calls.some((c) => c.url === 'https://ones.pingcap.net/mcp'), 'MCP calls hit the /mcp endpoint')
const refreshedGrant = store.get(mcpKey)
assert.equal(refreshedGrant.kind, 'grant', 'token refresh keeps the grant kind')
assert.ok(refreshedGrant.payload.expiresAt > Date.now(), 'token refresh updates the grant payload')
assert.deepEqual(mcpList.body.modules, [{ id: 'm1', name: '安全', count: 1 }], 'MCP list returns module facet with its Chinese name')

// MCP can return a business failure inside a successful tools/call response.
const basicList = await request('list', { connectionId: mcpProjectInfo.ref, types: ['basic-type'] })
assert.equal(basicList.body.items.length, 4, 'missing assessment fields must not hide open issues')
assert.deepEqual(basicList.body.warnings, [])
assert.deepEqual(basicList.body.modules, mcpList.body.modules, 'repeat queries retain cached filter options')
const deniedList = await request('list', { connectionId: mcpProjectInfo.ref, types: ['denied-type'] })
assert.match(deniedList.body.warnings.join(' '), /PermissionDenied/)
assert.ok(!deniedList.body.query.includes(';'), 'permission failures must not trigger a fallback')

const mcpDetailRes = await request('detail', { connectionId: mcpProjectInfo.ref, id: 'mcp-issue-1' })
assert.equal(mcpDetailRes.status, 200)
assert.equal(mcpDetailRes.body.issue.title, 'MCP 需求 A')
assert.equal(mcpDetailRes.body.issue.key, 'SEC-1')
assert.equal(mcpDetailRes.body.comments[0].text, 'MCP 评论')
assert.deepEqual(mcpDetailRes.body.workflows.map((w) => w.endName), ['Done'], 'workflow end state resolved to status name')
assert.equal(mcpDetailRes.body.issue.assessPresent, true)
assert.equal(mcpDetailRes.body.issue.sizeName, '未评估')
assert.deepEqual(mcpDetailRes.body.issue.cloudPlanNames, ['Starter'])
assert.equal(mcpDetailRes.body.issue.identityVerified, true)
assert.equal(mcpDetailRes.body.issue.statusId, 'mcp-status-todo')
assert.equal(mcpDetailRes.body.workflows[0].endId, 'mcp-status-done')
assert.equal(mcpDetailRes.body.issue.assessKnown.plannedDelivery, false)
const mcpTarget = { connectionId: mcpProjectInfo.ref, id: 'mcp-issue-1' }
const writeTools = { fields: 'update_issue', comment: 'post_issue_comment', transition: 'execute_issue_workflow' }
const validMcp = mcpIdentity
for (const bad of [{ id: 'mcp-issue-1' }, { ...validMcp, uuid: 'other' }, { ...validMcp, project: { id: 'PROJ2' } }]) {
  mcpIdentity = bad
  calls.length = 0
  for (const [route, args] of Object.entries(mutations)) {
    assert.equal((await request(route, { ...mcpTarget, ...args })).status, 409)
  }
  assert.ok(!calls.some(call => Object.values(writeTools).includes(call.body?.params?.name)))
}
mcpIdentity = validMcp
for (const [route, tool] of Object.entries(writeTools)) {
  mcpDenied = tool
  const response = await request(route, { ...mcpTarget, ...mutations[route] })
  assert.notEqual(response.body.ok, true)
  assert.match(response.body.error, /PermissionDenied/)
  if (route === 'transition') assert.deepEqual(response.body.requiredFields, [{ fieldID: 'field036' }])
}
mcpDenied = 'get_list_of_issue_comments'
assert.deepEqual((await request('detail', mcpTarget)).body.unavailable, ['comments'])
mcpDenied = ''

calls.length = 0
const mcpFields = await request('fields', {
  connectionId: mcpProjectInfo.ref,
  id: 'mcp-issue-1',
  fields: { size: 'MTZF287r', plannedDelivery: '2026-12-24', cloudPlan: ['A53PHqS6'] },
})
assert.equal(mcpFields.status, 200, 'MCP site updates assessment fields')
const mcpUpdateCall = calls.find(
  (call) => call.url === 'https://ones.pingcap.net/mcp' && call.body?.params?.name === 'update_issue',
)
assert.ok(mcpUpdateCall, 'MCP site uses update_issue')
assert.deepEqual(mcpUpdateCall.body.params.arguments, {
  issueID: 'mcp-issue-1',
  fieldValues: [
    { fieldID: '2Ws1AFC3', value: 'MTZF287r' },
    { fieldID: 'HCdVb4NJ', value: '2026-12-24' },
    { fieldID: 'Gi7UTy9M', value: ['A53PHqS6'] },
  ],
})

const mcpMoved = await request('transition', { connectionId: mcpProjectInfo.ref, id: 'mcp-issue-1', workflowId: 'wf-mcp-1' })
assert.equal(mcpMoved.body.ok, true, 'MCP transition succeeds')
const mcpComment = await request('comment', { connectionId: mcpProjectInfo.ref, id: 'mcp-issue-1', text: '来自面板' })
assert.equal(mcpComment.status, 200)

// 聚合把所有工程（两个默认站点工程 + 一个 MCP 工程）分成三组，各自独立
const aggAll = await request('aggregate', { mine: 'assignee' })
assert.equal(aggAll.status, 200)
assert.equal(aggAll.body.groups.length, 3, 'aggregate includes every project across sites')
const mcpGroup = aggAll.body.groups.find((g) => g.id === mcpProjectInfo.ref)
assert.ok(mcpGroup && mcpGroup.items.length === 1, 'MCP project group has its own items')
const sameName = aggAll.body.creators.filter(c => c.name.startsWith('示例创建人 · '))
assert.equal(new Set(sameName.map(c => c.name)).size, 2, 'same names on different sites have distinct labels')
const creator = sameName.find(c => c.id.startsWith(mcpSiteInfo.id + ':'))
assert.ok(creator && aggAll.body.statuses.includes('TODO'))
const aggregateQueries = async (body) => {
  const offset = calls.length
  const response = await request('aggregate', body)
  assert.equal(response.status, 200)
  const queries = calls.slice(offset).map(c => c.body?.params?.arguments?.query ?? c.body?.query).filter(Boolean)
  assert.ok(queries.length)
  return { groups: response.body.groups, sql: queries.join('\n') }
}
const aggFiltered = await aggregateQueries({ mine: 'all', keyword: 'needle', createdFrom: 100, createdTo: 200, includeClosed: true })
assert.match(aggFiltered.sql, /field001 ~ 'needle'/)
assert.match(aggFiltered.sql, /field010 >= 100/)
assert.match(aggFiltered.sql, /field010 <= 200/)
assert.ok(aggFiltered.groups.some((group) => group.items.some((item) => /done|cancel/i.test(item.statusName))))
const dev = await aggregateQueries({ mine: 'all', statuses: ['In Dev'] })
assert.doesNotMatch(dev.sql, /currentUser/)
assert.ok(!dev.groups.some(g => g.items.some(i => i.statusName !== 'In Dev')))
assert.match((await aggregateQueries({ mine: 'others' })).sql, /uid\(field003\) != currentUser\(\)/)
const chosen = await aggregateQueries({ mine: 'all', creators: [creator.id], statuses: ['TODO', 'In Dev'] })
assert.match(chosen.sql, /uid\(field003\) IN \(uid\('c1'\)\)/)
assert.deepEqual(chosen.groups.flatMap(g => g.items.map(i => i.key)), ['SEC-1'], 'other sites must not return unfiltered rows')
assert.ok(aggAll.body.groups.filter((g) => g.id !== mcpProjectInfo.ref).every((g) => typeof g.error === 'string' || g.error === null))

// 默认站点不能删除；最后一个工程/站点保护
const removeDefaultSite = await request('remove-site', { siteId: 'default' })
assert.equal(removeDefaultSite.status, 400)
const removeSecondProject = await request('remove-project', { connectionId: projectB.ref })
assert.equal(removeSecondProject.status, 200)
const unknownConnList = await request('list', { connectionId: 'default:missing' })
assert.equal(unknownConnList.status, 404)

// 站点级拉取工程列表 + 多选跟踪工程
// API Key 站点：按站点团队 ID 拉兄弟工程
calls.length = 0
const apiSiteProjects = await request('site/projects', { siteId: 'default' })
assert.equal(apiSiteProjects.status, 200, 'API-key site lists its projects')
assert.ok(apiSiteProjects.body.projects.length >= 2, 'returns the site projects')
assert.ok(apiSiteProjects.body.projects.every((p) => p.teamId && p.projectId && p.name), 'projects carry team id, project id and name')

// MCP 站点：一次授权后列出所有工程（teamId 从工程 URL 解析）
const mcpSiteProjects = await request('site/projects', { siteId: mcpSiteInfo.id })
assert.equal(mcpSiteProjects.status, 200, 'MCP site lists all projects after authorization')
assert.deepEqual(mcpSiteProjects.body.projects.map((p) => [p.id, p.teamId, p.name]), [
  ['AQJC', 'N82rF5gn', '安全基础设施'],
  ['PROJ2', 'N82rF5gn', '平台工程'],
])

// 多选跟踪：替换站点跟踪的工程集合
const tracked = await request('track', {
  siteId: mcpSiteInfo.id,
  projects: [
    { projectId: 'AQJC', teamId: 'N82rF5gn', name: '安全基础设施' },
    { projectId: 'PROJ2', teamId: 'N82rF5gn', name: '平台工程' },
  ],
})
assert.equal(tracked.status, 200)
const trackedSite = tracked.body.sites.find((s) => s.id === mcpSiteInfo.id)
assert.equal(trackedSite.projects.length, 2, 'two tracked projects saved')
assert.deepEqual(trackedSite.projects.map((p) => p.projectId), ['AQJC', 'PROJ2'])
const noTypes = await request('list', { connectionId: trackedSite.projects[1].ref, mine: 'assignee' })
assert.equal(noTypes.body.items.length, 4, 'empty type metadata must not skip a project query')
assert.match(noTypes.body.query, /uid\(field006\) = uid\('PROJ2'\) AND uid\(field004\) = currentUser\(\)/)
assert.doesNotMatch(noTypes.body.query, /uid\(field007\)/)
assert.ok(tracked.body.connections.some((c) => c.siteId === mcpSiteInfo.id && c.projectId === 'AQJC'), 'tracked project appears as a tab')

// 缩回只跟踪一个工程：移除的工程不再出现在标签里
const trackedOne = await request('track', {
  siteId: mcpSiteInfo.id,
  projects: [{ projectId: 'AQJC', teamId: 'N82rF5gn', name: '安全基础设施' }],
})
assert.equal(trackedOne.status, 200)
assert.equal(trackedOne.body.sites.find((s) => s.id === mcpSiteInfo.id).projects.length, 1)

// 站点地址为空时拉取工程失败给出明确错误
const emptySite = await request('config', { siteId: 'new', name: '', baseUrl: '', webUrl: '', proxy: '', auth: 'apiKey' })
assert.equal(emptySite.status, 400, 'creating a site needs a baseUrl')

// 新建站点只带空 teamId（设置页保存站点时的实际请求）不应报「请填写 teamId」
const brandNew = await request('config', {
  siteId: 'new',
  name: '内网 ones',
  baseUrl: 'https://ones2.pingcap.net',
  webUrl: 'https://ones2.pingcap.net',
  proxy: 'http://127.0.0.1:18888',
  teamId: '',
  auth: 'mcp',
})
assert.equal(brandNew.status, 200, 'a new MCP site saves without a teamId')
const brandInfo = brandNew.body.sites.find((x) => x.baseUrl === 'https://ones2.pingcap.net')
assert.ok(brandInfo, 'new site returned')
assert.equal(brandInfo.auth, 'mcp')

// API Key 站点：site/projects 支持临时传 teamId（第三步选择工程时填写），无需先保存到站点
const legacySite = await request('config', {
  siteId: 'new',
  name: 'API key site',
  baseUrl: 'https://ones.example.com',
  webUrl: '',
  proxy: '',
  teamId: '',
  auth: 'apiKey',
})
assert.equal(legacySite.status, 200)
const legacyInfo = legacySite.body.sites.find((x) => x.name === 'API key site')
assert.ok(legacyInfo)
await request('key', { siteId: legacyInfo.id, key: 'abc123456789' })
assert.equal(store.get('ones/api-key-' + legacyInfo.id)?.kind, 'api-key', 'non-default site key uses a valid two-segment key')
calls.length = 0
const picked = await request('site/projects', { siteId: legacyInfo.id, teamId: 'team-pick' })
assert.equal(picked.status, 200, 'site/projects accepts a team id from the picker')
assert.ok(calls.some((c) => c.url.includes('projects?teamID=team-pick')), 'uses the picker team id to list projects')

for (const [key, record] of store) {
  assert.ok(record.kind === 'api-key' || record.kind === 'grant', `credential record ${key} has a supported kind`)
}
for (const legacyKey of ['ones/sites', 'ones/config', 'ones/connections']) {
  assert.equal(store.has(legacyKey), false, `${legacyKey} is not stored in credentials`)
}
const pendingAuth = await request('mcp/start', { siteId: mcpSiteInfo.id })
const pendingRedirect = new URL(pendingAuth.body.authorizationUrl).searchParams.get('redirect_uri')
assert.equal((await request('mcp/logout', { siteId: mcpSiteInfo.id })).status, 200)
await assert.rejects(httpGet(pendingRedirect), { code: 'ECONNREFUSED' })
assert.equal(store.has(mcpKey), false)
// A Cordis restart must release the old callback socket and all contributions.
const beforeRestart = await request('mcp/start', { siteId: mcpSiteInfo.id })
const callback = new URL(beforeRestart.body.authorizationUrl).searchParams.get('redirect_uri')
unload()
await assert.rejects(httpGet(callback), { code: 'ECONNREFUSED' })
load()
assert.deepEqual(new Set(routes.keys()), new Set(Object.values(PATHS)))
assert.deepEqual(promptSections.map(section => section.name), ['dsh-ones:assess-fields'])
assert.equal((await request('status')).status, 200)
unload()
await rm(testHome, { recursive: true, force: true })
console.log('ALL HOST CHECKS PASSED')
