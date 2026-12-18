// Throwaway harness: drives the host half of dsh-ones with a fake ctx and fake ONES.
import assert from 'node:assert/strict'
import { apply } from '../lib/index.js'

const routes = new Map()
const store = new Map()

const ctx = {
  effect(fn) {
    fn()
  },
  get(name) {
    if (name === 'webServer') {
      return {
        register(route) {
          assert.equal(route.kind, 'exact')
          routes.set(route.path, route)
          return () => {}
        },
      }
    }
    return undefined
  },
  credentials: {
    async readRecord(key) {
      return store.get(key)
    },
    async modifyRecord(key, mutate) {
      const next = await mutate(store.get(key))
      if (next) store.set(key, next)
      return next
    },
    async deleteRecord(key) {
      store.delete(key)
    },
  },
}

apply(ctx, {
  baseUrl: 'https://ones.example.com',
  teamId: 'team-test',
  projectId: 'project-test',
  projectKey: 'PROJ',
  issueTypeIds: ['type-req', 'type-bug', 'type-subtask', 'type-release'],
})

const PATHS = {
  status: '/api/dsh-ones/status',
  key: '/api/dsh-ones/key',
  config: '/api/dsh-ones/config',
  active: '/api/dsh-ones/active',
  remove: '/api/dsh-ones/remove',
  meta: '/api/dsh-ones/meta',
  list: '/api/dsh-ones/list',
  aggregate: '/api/dsh-ones/aggregate',
  detail: '/api/dsh-ones/detail',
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
globalThis.fetch = async (url, init) => {
  calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined, auth: init.headers.authorization })
  const u = new URL(url)
  const p = u.pathname
  const ok = (data) => new Response(JSON.stringify({ code: 200, data }), { status: 200 })

  if (u.hostname === 'reject.ones.example.com') {
    return new Response(JSON.stringify({ code: 401, message: 'bad key' }), { status: 401 })
  }

  if (p === '/openapi/v2/project/projects') return ok({ item_list: [{ uuid: 'project-test' }] })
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
        { type: 'item', item: { display_id: 'PROJ-686', field004: { ownerUuid: 'u1', assignee: '张三' }, field054: [{ moduleUuid: 'module-1', moduleName: '模块一' }] } },
        { type: 'item', item: { display_id: 'PROJ-738', field004: { ownerUuid: 'u2', assignee: '李四' }, field054: [{ moduleUuid: 'module-2', moduleName: '模块二' }] } },
        { type: 'item', item: { display_id: 'PROJ-882', field004: { ownerUuid: 'u1', assignee: '张三' }, field054: [{ moduleUuid: 'module-1', moduleName: '模块一' }] } },
      ])
    }
    if (type !== 'type-req') return respond([])
    const rows = [
      { type: 'item', item: { uuid: 'issue-1', display_id: 'PROJ-686', title: '示例需求 A', field005: { status: 'TODO' }, field004: { assignee: '张三', ownerUuid: 'u1' }, field007: { typeName: '需求' }, field012: { priority: '普通' }, field054: [{ moduleUuid: 'module-1', moduleName: '模块一' }], field037: [{ releaseName: 'release-demo-1', releaseUuid: 'R1' }], created: 1765000000000 } },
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
  if (p === '/openapi/v2/project/issues/issue-1' && !u.searchParams.get('action')) {
    return ok({ item: { uuid: 'issue-1', display_id: 'PROJ-686', field001: { value: '示例需求 A' }, status: { uuid: 'status-todo', name: 'TODO' }, field004: { uuid: 'u1', name: '张三' }, description: '<!--version:3--><!doctype html><html><head><meta charset="utf-8"></head><body><img data-embed-type="image" data-uuid="image:ones-file:att-1" src="https://ones.example.com/project/api/project/team/team-test/res/attachment/att-1?redirect=true"><p>第一行 <a href="https://github.com/example/example-repo/pull/1">PR 链接</a></p><p>第二行 <a href="javascript:alert(1)">坏链接</a></p><p>**加粗了**、*斜体*、`code`、[文档](https://example.com/doc)</p><p>裸链接 https://github.com/tao1020/dsh-ones/releases/tag/v0.3.0 收尾</p><script>alert(1)</script></body></html>' } })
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
    return ok({ items: [{ item: { id: 'workflow-1', start_state: { name: 'TODO' }, end_state: { name: 'In Dev' } } }, { item: { id: 'workflow-2', start_state: { name: 'TODO' }, end_state: { name: 'CANCELED' } } }] })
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
assert.equal(store.get('ones/config'), undefined, 'invalid config is not stored')

// 有 API Key 时先用新配置只读校验；ONES 拒绝则返回清晰错误且不保存
calls.length = 0
const rejected = await request('config', {
  baseUrl: 'https://reject.ones.example.com/',
  teamId: 'team-new',
  projectId: 'project-new',
  projectKey: 'NEW',
})
assert.equal(rejected.status, 401)
assert.match(rejected.body.error, /连接配置校验失败/)
assert.equal(calls.length, 1)
assert.ok(calls[0].url.startsWith('https://reject.ones.example.com/openapi/v2/project/projects?teamID=team-new'))
assert.equal(calls[0].auth, 'Bearer abc123456789')
assert.equal(store.get('ones/config'), undefined, 'failed validation does not replace config')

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
assert.equal(calls.length, 1, 'existing key verifies the new config once')
assert.ok(calls[0].url.startsWith('https://new.ones.example.com/openapi/v2/project/projects?teamID=team-new'))
assert.deepEqual(store.get('ones/connections'), {
  kind: 'ones-connections',
  activeId: 'default',
  connections: [
    {
      id: 'default',
      name: '',
      baseUrl: 'https://new.ones.example.com',
      webUrl: '',
      teamId: 'team-new',
      projectId: 'project-new',
      projectKey: 'NEW',
      issueTypeIds: ['type-req', 'type-bug', 'type-subtask', 'type-release'],
    },
  ],
})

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
calls.length = 0
await request('config', {
  baseUrl: 'https://ones.example.com',
  teamId: 'team-test',
  projectId: 'project-test',
  projectKey: 'PROJ',
})
calls.length = 0
await request('meta')
assert.ok(calls.some((call) => call.url.startsWith('https://ones.example.com/openapi/v2/project/issueTypes?teamID=team-test')), 'meta refetches after config change')

const meta = await request('meta')
assert.deepEqual(meta.body.types.map((x) => x.name), ['需求', '缺陷', '子任务', '发布'], 'epic filtered out')
assert.equal(meta.body.statusesByType['type-req'].length, 5)

const listed = await request('list', { types: [], includeClosed: false })
assert.equal(listed.body.items.length, 1, 'Done filtered out by default')
assert.equal(listed.body.items[0].key, 'PROJ-686')
assert.equal(listed.body.items[0].statusName, 'TODO')
assert.equal(listed.body.items[0].ownerName, '张三')
assert.deepEqual(listed.body.owners.map((x) => [x.name, x.count]), [['张三', 2], ['李四', 1]])
assert.deepEqual(listed.body.modules.map((x) => [x.name, x.count]), [['模块一', 2], ['模块二', 1]])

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
console.log('FILTERED BODY', JSON.stringify(filtered.body).slice(0,500)); assert.equal(filtered.body.items.length, 1)
assert.match(allQueries(), /uid\(field005\) IN \(uid\('status-todo'\), uid\('status-in-dev'\)\)/)

const detail = await request('detail', { id: 'issue-1' })
assert.equal(detail.body.issue.title, '示例需求 A')
assert.match(detail.body.issue.descriptionHtml, /<p>第一行 <a href="https:\/\/github\.com\/example\/example-repo\/pull\/1" target="_blank"/)
assert.match(detail.body.issue.descriptionHtml, /<img class="dso-img" src="api\/dsh-ones\/image\?conn=default&amp;issue=issue-1&amp;id=att-1"[^>]*>/, 'ONES attachment images route through the proxy')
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

const cleared = await request('key', { key: '' })
console.log('CLEAR RESPONSE', JSON.stringify(cleared))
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


// ── 多连接：另一个 ONES 站点上的项目 + 独立 Key + 切换 + 聚合 ────────────────
await request('config', { baseUrl: 'https://ones.example.com', teamId: 'team-test', projectId: 'project-test', projectKey: 'PROJ' })
await request('key', { key: 'abc123456789' })
calls.length = 0
const created = await request('config', {
  id: 'new',
  name: '自建 ONES / 需求',
  baseUrl: 'https://ones.pingcap.net/',
  teamId: 'team-b',
  projectId: 'project-b',
  projectKey: 'PB',
})
assert.equal(created.status, 200, 'second connection created')
assert.equal(created.body.connections.length, 2, 'two connections stored')
const createdConn = created.body.connections.find((c) => c.name === '自建 ONES / 需求')
assert.ok(createdConn, 'new connection returned')
assert.equal(createdConn.baseUrl, 'https://ones.pingcap.net')
assert.equal(created.body.activeId, createdConn.id, 'new connection becomes active')
assert.equal(created.body.baseUrl, 'https://ones.pingcap.net', 'status fields follow the active connection')
assert.equal(created.body.configured, false, 'new connection has no key yet')

// 新连接没有 Key 时 list 返回 428；写入独立 Key（存 ones/api-key/<id>，不覆盖默认 Key）
const newListWithoutKey = await request('list', {})
assert.equal(newListWithoutKey.status, 428)
calls.length = 0
const newKey = await request('key', { key: 'newkey123456789' })
assert.equal(newKey.status, 200)
assert.equal(newKey.body.configured, true)
assert.ok(calls[0].url.startsWith('https://ones.pingcap.net/openapi/v2/project/projects?teamID=team-b'))
const storedKey = store.get('ones/api-key/' + createdConn.id)
assert.deepEqual(storedKey, { kind: 'api-key', key: 'newkey123456789' })
assert.equal(store.get('ones/api-key').key, 'abc123456789', 'new connection key never overwrites the default credential')

// 按连接 id 查询，各自用各站的 Key
calls.length = 0
const customList = await request('list', { connectionId: createdConn.id, includeClosed: true })
assert.equal(customList.status, 200)
assert.ok(calls.some((c) => c.url.startsWith('https://ones.pingcap.net/openapi/v2/project/issueTypes?teamID=team-b')))
assert.ok(calls.every((c) => c.auth === 'Bearer newkey123456789'), 'new connection uses its own key')
assert.equal(customList.body.items[0].connectionId, createdConn.id, 'list items carry connection id')

// 切回默认连接后，默认连接仍用自己的 Key 和自己的地址
calls.length = 0
const activated = await request('active', { connectionId: 'default' })
assert.equal(activated.status, 200)
assert.equal(activated.body.activeId, 'default')
assert.equal(activated.body.baseUrl, 'https://ones.example.com')
const defaultMeta = await request('meta')
assert.equal(defaultMeta.status, 200)
assert.ok(calls.some((c) => c.url.startsWith('https://ones.example.com/')))

// 聚合：每个连接一组，我的任务分别查询；单个连接失败不影响其它组
calls.length = 0
const aggregated = await request('aggregate', { mine: 'assignee' })
assert.equal(aggregated.status, 200)
assert.equal(aggregated.body.groups.length, 2)
const groupA = aggregated.body.groups.find((g) => g.id === 'default')
const groupB = aggregated.body.groups.find((g) => g.id === createdConn.id)
assert.equal(groupB.label, '自建 ONES / 需求')
assert.equal(groupA.error, null, 'default group query succeeds')
assert.equal(groupA.items.length, 1, 'default group returns its own items')
assert.ok(groupB.error === null || typeof groupB.error === 'string', 'second group reports its own result')
assert.ok(calls.filter((c) => c.url.includes('onesql')).length >= 2, 'both connections were queried')
assert.ok(calls.some((c) => c.url.startsWith('https://ones.pingcap.net/')), 'aggregate queries the second site')
assert.ok(calls.some((c) => c.url.startsWith('https://ones.example.com/')), 'aggregate queries the default site')

// 某个连接暂时没有 Key 时，聚合仍返回其它组，并为该组单独报错
await request('key', { connectionId: createdConn.id, key: '' })
const partial = await request('aggregate', { mine: 'assignee' })
assert.equal(partial.status, 200, 'aggregate does not fail when one connection fails')
assert.match(partial.body.groups.find((g) => g.id === createdConn.id).error, /还没有配置 ONES API Key/)
assert.equal(partial.body.groups.find((g) => g.id === 'default').items.length, 1, 'other groups still succeed')

// 默认连接同时承载 MCP 共享的 ones/api-key，不允许删除
const removeDefault = await request('remove', { connectionId: 'default' })
assert.equal(removeDefault.status, 400, 'default connection cannot be removed')
const removeCustom = await request('remove', { connectionId: createdConn.id })
assert.equal(removeCustom.status, 200)
assert.equal(removeCustom.body.connections.length, 1)
const unknownActive = await request('active', { connectionId: 'missing-id' })
assert.equal(unknownActive.status, 404)
const unknownConnList = await request('list', { connectionId: 'missing-id' })
assert.equal(unknownConnList.status, 404)

console.log('ALL HOST CHECKS PASSED')
