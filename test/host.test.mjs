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

apply(ctx, {})

const PATHS = {
  status: '/api/dsh-ones/status',
  key: '/api/dsh-ones/key',
  meta: '/api/dsh-ones/meta',
  list: '/api/dsh-ones/list',
  detail: '/api/dsh-ones/detail',
  transition: '/api/dsh-ones/transition',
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

// ── fake ONES ───────────────────────────────────────────────────────────────
const calls = []
globalThis.fetch = async (url, init) => {
  calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined, auth: init.headers.authorization })
  const u = new URL(url)
  const p = u.pathname
  const ok = (data) => new Response(JSON.stringify({ code: 200, data }), { status: 200 })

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
      type-req: [['status-todo', 'TODO'], ['status-in-dev', 'In Dev'], ['status-ready', 'READY FOR RELEASE'], ['status-done', 'Done'], ['status-canceled', 'CANCELED']],
      type-bug: [['bug-todo', 'TODO'], ['bug-done', 'Done']],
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
    return ok({ item: { uuid: 'issue-1', display_id: 'PROJ-686', field001: { value: '示例需求 A' }, status: { uuid: 'status-todo', name: 'TODO' }, field004: { uuid: 'u1', name: '张三' }, description: '<!--version:3--><!doctype html><html><head><meta charset="utf-8"></head><body><img src="https://ones.example.com/x"><p>第一行 <a href="https://github.com/example/example-repo/pull/1">PR 链接</a></p><p>第二行 <a href="javascript:alert(1)">坏链接</a></p><p>**加粗了**、*斜体*、`code`、[文档](https://example.com/doc)</p><p>裸链接 https://github.com/tao1020/dsh-ones/releases/tag/v0.3.0 收尾</p><script>alert(1)</script></body></html>' } })
  }
  if (p === '/openapi/v2/project/issues/MdUuid0001' && !u.searchParams.get('action')) {
    return ok({ item: { uuid: 'MdUuid0001', display_id: 'PROJ-1', field001: { value: 'markdown 正文' },
      status: { uuid: 'status-todo', name: 'TODO' }, field004: { uuid: 'u1', name: '张三' },
      description: '## 小标题\n1. 第一项\n2. 第二项 **重点**\n- 无序列' } })
  }
  if (p === '/openapi/v2/project/issues/MdUuid0001/comments') return ok({ items: [] })
  if (p === '/openapi/v2/project/issues/issue-1/comments') {
    return ok({ items: [{ item: { uuid: 'c1', owner: { name: '王五' }, text: '<p>已确认</p>', created: 1765000500000 } }] })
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

const listWithoutKey = await request('list', {})
assert.equal(listWithoutKey.status, 428)

const saved = await request('key', { key: 'abc123456789' })
assert.equal(saved.body.configured, true)
assert.equal(calls.length, 1, 'key verified with exactly one ONES call')
assert.equal(calls[0].auth, 'Bearer abc123456789')
assert.ok(calls[0].url.startsWith('https://ones.example.com/openapi/v2/project/projects'))

const meta = await request('meta')
assert.deepEqual(meta.body.types.map((x) => x.name), ['需求', '缺陷', '子任务', '发布'], 'epic filtered out')
assert.equal(meta.body.statusesByType.type-req.length, 5)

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
assert.match(listed.body.items[0].url, /issue\/issue-1$/, 'list items carry detail url for copy reference')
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
assert.match(detail.body.issue.descriptionHtml, /\[图片\]/, 'images become a placeholder')
assert.ok(!/javascript:/i.test(detail.body.issue.descriptionHtml), 'javascript: hrefs are dropped')
assert.ok(!/script/i.test(detail.body.issue.descriptionHtml), 'script tags and their content are dropped')
assert.ok(detail.body.issue.hasImage, 'hasImage flag set')
assert.match(
  detail.body.issue.descriptionHtml,
  /<a href="https:\/\/github\.com\/tao1020\/dsh-ones\/releases\/tag\/v0\.3\.0" target="_blank"[^>]*>https:\/\/github\.com\/tao1020\/dsh-ones\/releases\/tag\/v0\.3\.0<\/a>/,
  'bare url becomes a link',
)
assert.ok(!/<a[^>]*>[^<]*<a/.test(detail.body.issue.descriptionHtml), 'no nested anchors')
assert.match(detail.body.issue.descriptionHtml, /<strong>加粗了<\/strong>/, 'markdown bold')
assert.match(detail.body.issue.descriptionHtml, /<em>斜体<\/em>/, 'markdown italic')
assert.match(detail.body.issue.descriptionHtml, /<code>code<\/code>/, 'markdown code')
assert.match(detail.body.issue.descriptionHtml, /<a href="https:\/\/example\.com\/doc"/, 'markdown link')
assert.match(detail.body.issue.url, /issue\/issue-1$/)
assert.equal(detail.body.comments[0].author, '王五')
assert.equal(detail.body.comments[0].text, '已确认')
assert.deepEqual(detail.body.workflows.map((w) => w.endName), ['In Dev', 'CANCELED'])
assert.deepEqual(detail.body.issue.releaseNames, ['release-demo-2'], 'detail merges release links')
assert.deepEqual(detail.body.issue.moduleNames, ['模块一'], 'detail merges modules')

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

// 纯文本正文（无 HTML 标签）按 Markdown 块解析
const md = await request('detail', { id: 'MdUuid0001' })
assert.equal(md.status, 200)
assert.match(md.body.issue.descriptionHtml, /<h2>小标题<\/h2>/, 'markdown heading')
assert.match(md.body.issue.descriptionHtml, /<ol><li>第一项<\/li><li>第二项 <strong>重点<\/strong><\/li><\/ol>/, 'markdown ordered list')
assert.match(md.body.issue.descriptionHtml, /<ul><li>无序列<\/li><\/ul>/, 'markdown bullet list')

const cleared = await request('key', { key: '' })
console.log('CLEAR RESPONSE', JSON.stringify(cleared))
assert.equal(cleared.body.configured, false)

console.log('ALL HOST CHECKS PASSED')
