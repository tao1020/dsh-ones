// Throwaway harness: drives the host half of dsh-ones with a fake ctx and fake ONES.
import assert from 'node:assert/strict'
import { apply } from '/Users/tao/code/dsh-ones/lib/index.js'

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

  if (p === '/openapi/v2/project/projects') return ok({ item_list: [{ uuid: 'QJv9kdXfXdJAEwwr' }] })
  if (p === '/openapi/v2/project/issueTypes') {
    return ok({ items: [
      { item: { id: 'D1dvpJoD', name: '需求' } },
      { item: { id: 'AeZLDR19', name: '缺陷' } },
      { item: { id: 'NvKw55ry', name: '子任务' } },
      { item: { id: 'GhRQ9TVb', name: '发布' } },
      { item: { id: 'J1A1tKCD', name: '史诗' } },
    ] })
  }
  if (p === '/openapi/v2/project/issueStatuses') {
    const type = u.searchParams.get('issueTypeID')
    const table = {
      D1dvpJoD: [['LWNg9fFx', 'TODO'], ['3E9ASxcY', 'In Dev'], ['HsYpvGnx', 'READY FOR RELEASE'], ['NqyW7uzv', 'Done'], ['NARBH5tm', 'CANCELED']],
      AeZLDR19: [['1111aaaa', 'TODO'], ['2222bbbb', 'Done']],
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
        { type: 'item', item: { uuid: single, display_id: 'DM-882', title: 'severless events功能接入',
          field054: [{ moduleUuid: 'HE1USqBn', moduleName: '全局管控面' }],
          field037: [{ releaseName: 'release-20261215', releaseUuid: 'R2' }] } },
      ])
    }
    const type = (query.match(/field007\) = uid\('([^']+)'\)/) ?? [])[1]
    if (!type) {
      return respond([
        { type: 'item', item: { display_id: 'DM-686', field004: { ownerUuid: 'u1', assignee: '黄少涛' }, field054: [{ moduleUuid: 'HE1USqBn', moduleName: '全局管控面' }] } },
        { type: 'item', item: { display_id: 'DM-738', field004: { ownerUuid: 'u2', assignee: '徐建华' }, field054: [{ moduleUuid: 'AUPwQaro', moduleName: '运营' }] } },
        { type: 'item', item: { display_id: 'DM-882', field004: { ownerUuid: 'u1', assignee: '黄少涛' }, field054: [{ moduleUuid: 'HE1USqBn', moduleName: '全局管控面' }] } },
      ])
    }
    if (type !== 'D1dvpJoD') return respond([])
    const rows = [
      { type: 'item', item: { uuid: 'G4CMheMhXTUBJpxK', display_id: 'DM-686', title: '平凯云需求A', field005: { status: 'TODO' }, field004: { assignee: '黄少涛', ownerUuid: 'u1' }, field007: { typeName: '需求' }, field012: { priority: '普通' }, field054: [{ moduleUuid: 'HE1USqBn', moduleName: '全局管控面' }], field037: [{ releaseName: 'release-20261208', releaseUuid: 'R1' }], created: 1765000000000 } },
      { type: 'item', item: { uuid: '9kX2WvRgn4nfE5vd', display_id: 'DM-738', title: '平凯云需求B', field005: { status: 'Done' }, field004: { assignee: '徐建华', ownerUuid: 'u2' }, field007: { typeName: '需求' }, field054: [{ moduleUuid: 'AUPwQaro', moduleName: '运营' }], created: 1764000000000 } },
    ]
    const wanted = [...query.matchAll(/uid\('([^']+)'\)/g)].map((m) => m[1])
    if (/uid\(field054\) IN \(uid\('HE1USqBn'\)\)/.test(query)) {
      return respond(rows.filter((row) => row.item.field054.some((m) => m.moduleUuid === 'HE1USqBn')))
    }
    if (/uid\(field005\) IN \(/.test(query)) {
      return respond(rows.filter((row) => wanted.includes(row.item.field005.status === 'TODO' ? 'LWNg9fFx' : 'NqyW7uzv')))
    }
    return respond(rows)
  }
  if (p === '/openapi/v2/project/issues/G4CMheMhXTUBJpxK' && !u.searchParams.get('action')) {
    return ok({ item: { uuid: 'G4CMheMhXTUBJpxK', display_id: 'DM-686', field001: { value: '平凯云需求A' }, status: { uuid: 'LWNg9fFx', name: 'TODO' }, field004: { uuid: 'u1', name: '黄少涛' }, description: '<!--version:3--><!doctype html><html><head><meta charset="utf-8"></head><body><img src="https://sz.ones.cn/x"><p>第一行 <a href="https://github.com/pingkaicloud/dbaas-ui/pull/266">PR 链接</a></p><p>第二行 <a href="javascript:alert(1)">坏链接</a></p><p>**加粗了**、*斜体*、`code`、[文档](https://example.com/doc)</p><p>裸链接 https://github.com/tao1020/dsh-ones/releases/tag/v0.3.0 收尾</p><script>alert(1)</script></body></html>' } })
  }
  if (p === '/openapi/v2/project/issues/MdUuid0001' && !u.searchParams.get('action')) {
    return ok({ item: { uuid: 'MdUuid0001', display_id: 'DM-1', field001: { value: 'markdown 正文' },
      status: { uuid: 'LWNg9fFx', name: 'TODO' }, field004: { uuid: 'u1', name: '黄少涛' },
      description: '## 小标题\n1. 第一项\n2. 第二项 **重点**\n- 无序列' } })
  }
  if (p === '/openapi/v2/project/issues/MdUuid0001/comments') return ok({ items: [] })
  if (p === '/openapi/v2/project/issues/G4CMheMhXTUBJpxK/comments') {
    return ok({ items: [{ item: { uuid: 'c1', owner: { name: '刘恒' }, text: '<p>已确认</p>', created: 1765000500000 } }] })
  }
  if (p === '/openapi/v2/project/issues/G4CMheMhXTUBJpxK' && u.searchParams.get('action') === 'executableWorkflow') {
    return ok({ items: [{ item: { id: 'TU3yYg6H', start_state: { name: 'TODO' }, end_state: { name: 'In Dev' } } }, { item: { id: 'LAGP9nPc', start_state: { name: 'TODO' }, end_state: { name: 'CANCELED' } } }] })
  }
  if (p === '/openapi/v2/project/issues/9kX2WvRgn4nfE5vd' && u.searchParams.get('action') === 'executeWorkflow') {
    return new Response(JSON.stringify({ code: 400, message: 'MissingRequiredFields', errorData: { fields: [{ fieldID: 'field036' }] } }), { status: 400 })
  }
  if (p === '/openapi/v2/project/issues/G4CMheMhXTUBJpxK' && u.searchParams.get('action') === 'executeWorkflow') {
    return ok({ issue: { uuid: 'G4CMheMhXTUBJpxK' } })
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
assert.ok(calls[0].url.startsWith('https://sz.ones.cn/openapi/v2/project/projects'))

const meta = await request('meta')
assert.deepEqual(meta.body.types.map((x) => x.name), ['需求', '缺陷', '子任务', '发布'], 'epic filtered out')
assert.equal(meta.body.statusesByType.D1dvpJoD.length, 5)

const listed = await request('list', { types: [], includeClosed: false })
assert.equal(listed.body.items.length, 1, 'Done filtered out by default')
assert.equal(listed.body.items[0].key, 'DM-686')
assert.equal(listed.body.items[0].statusName, 'TODO')
assert.equal(listed.body.items[0].ownerName, '黄少涛')
assert.deepEqual(listed.body.owners.map((x) => [x.name, x.count]), [['黄少涛', 2], ['徐建华', 1]])
assert.deepEqual(listed.body.modules.map((x) => [x.name, x.count]), [['全局管控面', 2], ['运营', 1]])

// 多选负责人：走 `uid(field004) IN (…)`，两个 uuid 都在条件里
calls.length = 0
await request('list', { owners: ['u1', 'u2'] })
const multiOwner = calls.find((call) => call.url.includes('/onesql/query'))
assert.ok(multiOwner, 'multi-owner query issued')
assert.match(multiOwner.body.query, /uid\(field004\) IN \(uid\('u1'\), uid\('u2'\)\)/)
assert.deepEqual(listed.body.items[0].moduleNames, ['全局管控面'])
assert.deepEqual(listed.body.items[0].releaseNames, ['release-20261208'])
assert.deepEqual(listed.body.items[0].releaseIds, ['R1'])
assert.match(listed.body.items[0].url, /issue\/G4CMheMhXTUBJpxK$/, 'list items carry detail url for copy reference')
const byModule = await request('list', { modules: ['HE1USqBn'] })
assert.equal(byModule.body.items.length, 1)
assert.equal(byModule.body.items[0].key, 'DM-686')
assert.match(calls.filter((c) => c.url.includes('onesql')).map((c) => c.body.query).join('\n'), /uid\(field054\) IN \(uid\('HE1USqBn'\)\)/)

const listAll = await request('list', { includeClosed: true })
assert.equal(listAll.body.items.length, 2, 'includeClosed keeps Done')

const allQueries = () => calls.filter((c) => c.url.includes('onesql')).map((c) => c.body.query).join('\n')
const query = allQueries()
assert.match(query, /uid\(field006\) = uid\('QJv9kdXfXdJAEwwr'\)/)
assert.match(query, /uid\(field007\) = uid\('D1dvpJoD'\)/)
assert.match(query, /ORDER BY field010 DESC/)
assert.match(query, /LIMIT 1000, 1000/)

const mine = await request('list', { mine: 'assignee', keyword: "it's" })
assert.match(allQueries(), /uid\(field004\) = currentUser\(\)/)
assert.match(allQueries(), /field001 ~ 'it\\'s'/)

const filtered = await request('list', { statuses: ['TODO', 'In Dev'] })
console.log('FILTERED BODY', JSON.stringify(filtered.body).slice(0,500)); assert.equal(filtered.body.items.length, 1)
assert.match(allQueries(), /uid\(field005\) IN \(uid\('LWNg9fFx'\), uid\('3E9ASxcY'\)\)/)

const detail = await request('detail', { id: 'G4CMheMhXTUBJpxK' })
assert.equal(detail.body.issue.title, '平凯云需求A')
assert.match(detail.body.issue.descriptionHtml, /<p>第一行 <a href="https:\/\/github\.com\/pingkaicloud\/dbaas-ui\/pull\/266" target="_blank"/)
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
assert.match(detail.body.issue.url, /issue\/G4CMheMhXTUBJpxK$/)
assert.equal(detail.body.comments[0].author, '刘恒')
assert.equal(detail.body.comments[0].text, '已确认')
assert.deepEqual(detail.body.workflows.map((w) => w.endName), ['In Dev', 'CANCELED'])
assert.deepEqual(detail.body.issue.releaseNames, ['release-20261215'], 'detail merges release links')
assert.deepEqual(detail.body.issue.moduleNames, ['全局管控面'], 'detail merges modules')

const ranged = await request('list', { createdFrom: 1764547200000, createdTo: 1767225599999 })
assert.match(ranged.body.query, /field010 >= 1764547200000/, 'lower time bound pushed into ONESQL')
assert.match(ranged.body.query, /field010 <= 1767225599999/, 'upper time bound pushed into ONESQL')

const moved = await request('transition', { id: 'G4CMheMhXTUBJpxK', workflowId: 'TU3yYg6H' })
assert.equal(moved.body.ok, true)

const blocked = await request('transition', { id: '9kX2WvRgn4nfE5vd', workflowId: 'wfx1' })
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
