// Browser interactions with synthetic projects. No DSH server or ONES connection.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { setTimeout as wait } from 'node:timers/promises'

const require = createRequire(process.env.DSH_TEST_MODULES ? `${process.env.DSH_TEST_MODULES}/package.json` : import.meta.url)
for (const name of ['jsdom', 'react', 'react-dom/client']) {
  try { require.resolve(name) } catch {
    console.log(`SKIP: workbench needs ${name} (set DSH_TEST_MODULES)`)
    process.exit(0)
  }
}
const { JSDOM } = require('jsdom')
const { window } = new JSDOM('<main></main>', { url: 'https://test.invalid/' })
globalThis.window = window
globalThis.document = window.document
Object.defineProperty(globalThis, 'navigator', { value: { userAgent: window.navigator.userAgent, language: 'zh-CN' }, configurable: true })
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const React = require('react')
const act = React.act ?? require('react-dom/test-utils').act
const root = require('react-dom/client').createRoot(document.querySelector('main'))
let Panel
window.__ModuleLoader__ = { load(def) {
  def.factory(() => React).apply({ slots: {
    inject: (_, cb) => cb(),
    register: (slot, component) => { if (slot.name === 'main') Panel = component },
  } })
} }
await import('../lib/client.js')

const projects = ['a', 'b'].map(id => ({ ref: 'site:' + id, label: id, configured: true, cacheScope: 'generation-' + id }))
const status = activeId => ({ configured: true, baseUrl: 'https://sample.invalid', teamId: 'team', projectId: 'project',
  activeId, connections: projects, sites: [{ id: 'site', projects }] })
const items = [
  { id: 'item1', key: 'A-1', title: 'First', statusName: 'Open', createdAt: 20 },
  { id: 'item2', key: 'A-2', title: 'Second', statusName: 'Open', createdAt: 10, plannedDelivery: '2026-12-30' },
]
const calls = []
const count = name => calls.filter(c => c.name === name).length
const last = name => calls.filter(c => c.name === name).at(-1)
let delayMeta, delayWrite, delayRead, delaySwitch, failDetail = false, failMeta = false
let identityVerified = true, dateKnown = true, statusId = 'open', failSave = false
const routes = {
  status: () => status('site:a'),
  active: async ({ connectionId }) => {
    if (delaySwitch) await new Promise(resolve => { delaySwitch = resolve })
    return status(connectionId)
  },
  meta: async ({ connectionId }) => {
    if (connectionId === 'site:a' && !delayMeta) await new Promise(resolve => { delayMeta = resolve })
    if (failMeta) throw new Error('dictionary offline')
    return { types: [{ id: 'type', name: connectionId }], customFields: { plannedDelivery: { name: 'Date' } } }
  },
  list: () => ({ items, owners: [{ id: 'o1', name: 'Alice' }, { id: 'o2', name: 'Bob' }] }),
  aggregate: () => ({ groups: [{ id: 'site:a', label: 'Project A', items }], statuses: ['Open'] }),
  detail: async ({ id, connectionId }) => {
    if (failDetail) throw new Error('detail offline')
    if (delayRead) await new Promise(resolve => { delayRead = resolve })
    const cacheScope = projects.find(project => project.ref === connectionId).cacheScope
    return { issue: { ...items.find(i => i.id === id), connectionId, cacheScope, statusId, identityVerified,
      assessKnown: { plannedDelivery: dateKnown }, assessPresent: true },
      workflows: [{ id: 'move1', endId: 'review', endName: 'Review' }], unavailable: ['comments'] }
  },
  fields: async () => {
    if (failSave) return { ok: false, error: 'PermissionDenied' }
    await new Promise(resolve => { delayWrite = resolve }); return { ok: true }
  },
  transition: () => ({ ok: true }),
}
globalThis.fetch = async (url, init) => {
  const name = new URL(url).pathname.split('/').at(-1)
  const body = JSON.parse(init.body)
  calls.push({ name, body, signal: init.signal })
  return Response.json(await routes[name](body))
}
const one = selector => document.querySelector(selector)
const all = selector => [...document.querySelectorAll(selector)]
const btn = text => all('button').find(b => b.textContent === text)
const click = el => act(async () => el.click())
const key = (el, key) => act(async () => el.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true })))
const change = (el, value) => act(async () => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value)
  el.dispatchEvent(new window.Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
})
const settle = () => act(async () => { await wait(260) }) // panel query debounce: 220 ms
try {
  await act(async () => root.render(React.createElement(Panel)))
  const firstMeta = last('meta')
  await click(all('.dso-tab')[1])
  assert.equal(firstMeta.signal.aborted, true)
  await act(async () => delayMeta())
  assert.ok(btn('site:b'), 'late dictionary for A cannot replace B')
  await settle()
  assert.equal(last('list').body.connectionId, 'site:b')
  assert.equal(last('list').body.cacheScope, 'generation-b')
  await change(one('[aria-label="排序"]'), 'due')
  assert.equal(one('.dso-row .dso-key').textContent, 'A-2', 'missing dates last')
  assert.equal(count('list'), 1)
  items[0].plannedDelivery = '2026-12-01'
  await click(btn('刷新'))
  await settle()
  assert.equal(one('.dso-row .dso-key').textContent, 'A-1', 'assessment-only cache update')
  const owners = all('.dso-ms-btn')[1]
  await click(owners)
  const search = one('.dso-ms-pop input[type=search]')
  await change(search, 'BO')
  assert.deepEqual(all('.dso-ms-name').map(el => el.textContent), ['Bob'])
  await click(one('.dso-ms-item input'))
  await key(search, 'Escape')
  assert.equal(document.activeElement, owners)
  await settle()
  assert.deepEqual(last('list').body.owners, ['o2'])
  assert.equal('owner' in last('list').body, false)
  await change(one('.dso-filters select'), 'creator')
  await settle()
  assert.deepEqual(last('list').body.owners, [])
  assert.equal(last('list').body.mine, 'creator')
  delaySwitch = true
  await click(all('.dso-tab')[0])
  const oldRow = one('.dso-row')
  await click(oldRow)
  await key(oldRow, 'Enter')
  await act(async () => oldRow.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true })))
  assert.equal(count('detail'), 0, 'old rows stay inert until the switch completes')
  assert.equal(one('.dso-menu'), null)
  await act(async () => delaySwitch())
  delaySwitch = false
  await click(btn('聚合'))
  await change(one('[role=search] input'), 'sample')
  await change(one('[role=search] select'), 'custom')
  const [from, to] = all('[role=search] input[type=date]')
  await change(from, '2026-11-10')
  await change(to, '2026-11-09')
  await settle()
  assert.match(one('[role=alert]').textContent, /开始日期/)
  assert.equal(count('aggregate'), 0)
  await change(to, '2026-11-10')
  await click(one('[role=search] input[type=checkbox]'))
  await settle()
  const query = last('aggregate').body
  assert.deepEqual(query.cacheScopes, { 'site:a': 'generation-a', 'site:b': 'generation-b' })
  assert.equal(last('aggregate').signal.aborted, false)
  assert.equal(query.mine, 'assignee')
  assert.deepEqual([query.statuses, query.creators], [[], []])
  assert.equal(query.keyword, 'sample')
  assert.equal(query.includeClosed, true)
  assert.equal(query.createdFrom, new Date(2026, 10, 10).getTime())
  assert.equal(query.createdTo, new Date(2026, 10, 11).getTime() - 1)
  await click(btn('重置筛选'))
  await settle()
  assert.equal(last('aggregate').body.keyword, '')
  assert.equal(last('aggregate').body.createdFrom, undefined)
  assert.match(one('.dso-agg-group .dso-thead').textContent, /Size.*计划交付.*CloudPlan/)
  await click(one('.dso-ms-btn'))
  await click(one('.dso-ms-item input'))
  await key(one('.dso-ms-pop input[type=search]'), 'Escape')
  assert.equal(btn('全部范围').getAttribute('aria-pressed'), 'true')
  await click(btn('我负责的'))
  await settle()
  assert.equal(last('aggregate').body.mine, 'assignee')
  assert.deepEqual(last('aggregate').body.statuses, ['Open'])
  const row = one('.dso-row')
  row.focus()
  failMeta = true
  await key(row, 'Enter')
  assert.equal(last('detail').body.connectionId, 'site:a')
  await key(one('.dso-drawer'), 'Tab')
  assert.equal(document.activeElement, one('.dso-drawer button:not(:disabled)'))
  assert.match(one('.dso-drawer').textContent, /dictionary offline/)
  failMeta = false
  await click(one('.dso-drawer .dso-error button'))
  assert.doesNotMatch(one('.dso-drawer').textContent, /暂无评论/)
  assert.match(one('.dso-drawer').textContent, /加载失败/)
  await change(one('.dso-drawer input[type=date]'), '2027-01-01')
  window.confirm = () => false
  await key(one('.dso-drawer'), 'Escape')
  assert.ok(btn('撤销修改'))
  assert.equal(one('.dso-wf').disabled, true)
  await click(btn('撤销修改'))
  assert.equal(one('.dso-drawer input[type=date]').value, '2026-12-01')
  await change(one('.dso-drawer input[type=date]'), '2027-01-02')
  const save = btn('保存字段')
  await act(async () => { save.click(); save.click() })
  assert.equal(count('fields'), 1)
  assert.deepEqual(last('fields').body, { id: 'item1', connectionId: 'site:a', cacheScope: 'generation-a', fields: { plannedDelivery: '2027-01-02' } })
  assert.equal(one('.dso-wf').disabled, true)
  await act(async () => delayWrite())
  assert.match(one('.dso-drawer').textContent, /回读未确认/)
  assert.doesNotMatch(one('.dso-drawer').textContent, /评估字段已保存/)
  assert.equal(one('.dso-drawer input[type=date]').value, '2027-01-02', 'unconfirmed edit remains in the draft')
  assert.ok(btn('撤销修改'))
  await click(btn('清空'))
  await click(btn('保存字段'))
  dateKnown = false
  delete items[0].plannedDelivery
  await act(async () => delayWrite())
  assert.match(one('.dso-drawer').textContent, /回读未确认/)
  assert.ok(btn('撤销修改'), 'a missing response field does not confirm clearing a date')
  assert.equal(one('.dso-wf').disabled, true)
  dateKnown = true
  await change(one('.dso-drawer input[type=date]'), '2027-01-03')
  failSave = true
  await click(btn('保存字段'))
  assert.match(one('.dso-drawer').textContent, /PermissionDenied/)
  assert.equal(one('.dso-drawer input[type=date]').value, '2027-01-03')
  failSave = false
  await click(btn('保存字段'))
  failDetail = true
  await act(async () => delayWrite())
  assert.match(one('.dso-drawer').textContent, /回读未确认/)
  failDetail = false
  await click(one('.dso-drawer .dso-error button'))
  assert.equal(one('.dso-drawer input[type=date]').value, '2027-01-03', 'retrying the read does not erase a draft')
  await click(btn('保存字段'))
  items[0].plannedDelivery = '2027-01-03'
  await act(async () => delayWrite())
  assert.match(one('.dso-drawer').textContent, /评估字段已保存/)
  const move = routes.transition
  routes.transition = () => ({ ok: false, error: 'PermissionDenied' })
  await click(one('.dso-wf'))
  await click(btn('确定移动'))
  assert.match(one('.dso-drawer').textContent, /PermissionDenied/)
  assert.doesNotMatch(one('.dso-drawer').textContent, /必填字段没填|状态已更新/)
  routes.transition = move
  await click(one('.dso-wf'))
  assert.equal(count('transition'), 1)
  assert.match(one('.dso-confirm').textContent, /A-1 · Open → Review/)
  await click(btn('确定移动'))
  assert.equal(count('transition'), 2)
  assert.match(one('.dso-drawer').textContent, /未确认.*状态/)
  assert.doesNotMatch(one('.dso-drawer').textContent, /状态已更新/)
  assert.equal(one('.dso-wf').disabled, true)
  statusId = 'review'
  await click(btn('重新加载'))
  assert.equal(count('transition'), 2, 'retry only reads')
  assert.match(one('.dso-drawer').textContent, /状态已更新/)
  await key(one('.dso-drawer'), 'Escape')
  assert.equal(document.activeElement, row)
  failDetail = true
  await click(row)
  assert.match(one('.dso-drawer').textContent, /detail offline/)
  assert.equal(one('.dso-wf').disabled, true, 'cached workflow stays read-only')
  failDetail = false
  delayRead = true
  await click(one('.dso-drawer .dso-error button'))
  const pending = last('detail')
  await key(one('.dso-drawer'), 'Escape')
  assert.equal(pending.signal.aborted, true)
  await act(async () => delayRead())
  assert.equal(one('.dso-drawer'), null)
  assert.equal(count('comment'), 0)
  delayRead = false
  identityVerified = false
  await click(row)
  assert.equal(one('.dso-wf').disabled, true)
  assert.equal(one('.dso-composer-box').disabled, true)
  assert.equal(one('.dso-drawer input[type=date]').disabled, true)
  await key(one('.dso-drawer'), 'Escape')
  identityVerified = true
  await click(row)
  routes.comment = () => ({ ok: false, error: 'PermissionDenied' })
  const box = one('.dso-composer-box')
  await change(box, 'synthetic local draft')
  await act(async () => box.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true })))
  assert.equal(count('comment'), 0, 'composing text does not submit the comment')
  await key(box, 'Enter')
  assert.equal(count('comment'), 1)
  assert.equal(last('comment').body.cacheScope, 'generation-a')
  assert.equal(box.value, 'synthetic local draft')
  assert.match(one('.dso-drawer').textContent, /PermissionDenied/)
  assert.doesNotMatch(one('.dso-drawer').textContent, /评论已发送/)
  await change(box, '')
  await key(one('.dso-drawer'), 'Escape')
  // An old settings refresh must not close a drawer opened after navigation.
  let finishStatus
  const previousStatus = routes.status
  routes.status = () => new Promise(resolve => { finishStatus = () => resolve(status('site:b')) })
  await click(all('.dso-head button').at(-1))
  await act(async () => window.dispatchEvent(new window.Event('focus')))
  const background = last('status')
  await click(one('.dso-settings-head .dso-btn'))
  assert.equal(background.signal.aborted, true)
  await settle()
  await click(one('.dso-row'))
  await change(one('.dso-composer-box'), 'local text')
  await act(async () => finishStatus())
  assert.equal(one('.dso-composer-box').value, 'local text')
  await change(one('.dso-composer-box'), '')
  await key(one('.dso-drawer'), 'Escape')
  routes.status = previousStatus
  projects[0].cacheScope = 'new-generation'
  failDetail = true
  await act(async () => root.render(React.createElement(Panel, { key: 'new-login' })))
  await settle()
  await click(one('.dso-row'))
  assert.equal(last('detail').body.cacheScope, 'new-generation')
  assert.equal(one('.dso-wf'), null, 'same connection ref cannot resurrect another login’s detail')

  // Replay the previous JS panel's storage format, including a hostile stale HTML field.
  const storage = window.localStorage
  storage.clear()
  const render = key => act(async () => root.render(React.createElement(Panel, { key })))
  const cid = 'site:a', cacheScope = 'new-generation'
  const listKey = cid + ':' + JSON.stringify({ cid, cacheScope, t: [], s: [], o: [], m: [], mine: '', k: '', c: false, r: {} })
  const listStore = 'dsh-ones.list-cache.v2', detailStore = 'dsh-ones.detail-cache.v2'
  const legacy = { at: Date.now(), items, warnings: ['cached warning'], owners: [], modules: [], signature: 'old' }
  storage.setItem(listStore, JSON.stringify({ [listKey]: legacy }))
  storage.setItem(detailStore, JSON.stringify({ [JSON.stringify([cid, 'item1', cacheScope])]: {
    at: Date.now(), issue: { ...items[0], connectionId: cid, cacheScope, descriptionHtml: '<img id="unsafe" src="bad">' },
  } }))
  let resolveList
  routes.list = () => new Promise(resolve => { resolveList = resolve })
  await render('cached')
  assert.match(one('.dso-list').textContent, /cached warning.*A-1/, 'cache before the network debounce')
  const fromCache = one('.dso-row')
  fromCache.focus()
  await settle()
  await act(async () => resolveList({ items, owners: [{ id: 'o3', name: 'Updated' }], warnings: ['new warning'] }))
  assert.equal(document.activeElement, fromCache, 'facet-only updates preserve rendered rows')
  assert.match(one('.dso-list').textContent, /new warning/)
  assert.equal(JSON.parse(storage.getItem(listStore))[listKey].signature, undefined)
  await click(all('.dso-ms-btn')[1])
  assert.equal(one('.dso-ms-name').textContent, 'Updated')
  await key(one('.dso-ms-pop input[type=search]'), 'Escape')
  await click(fromCache)
  assert.match(one('.dso-drawer').textContent, /detail offline/)
  assert.equal(one('#unsafe'), null)
  await key(one('.dso-drawer'), 'Escape')
  await change(one('[aria-label="排序"]'), 'oldest')
  assert.equal(one('.dso-row .dso-key').textContent, 'A-2')
  await click(btn('重置筛选'))
  assert.equal(one('.dso-row .dso-key').textContent, 'A-1')
  await settle()
  const old = last('list'), late = resolveList
  await change(one('[role=search] input'), 'different')
  assert.ok(old.signal.aborted)
  await settle()
  const many = Array.from({ length: 103 }, (_, i) => ({ id: `issue${i}`, key: `Q-${i}`, title: 'Result', createdAt: i + 1 }))
  await act(async () => resolveList({ items: many }))
  await act(async () => late({ items }))
  assert.equal(all('.dso-row').length, 48)
  assert.equal(one('.dso-thead.dso-assess'), null)
  await change(one('[aria-label="排序"]'), 'newest')
  assert.equal(one('.dso-row .dso-key').textContent, 'Q-102', 'sort all results before slicing')
  await click(btn('显示更多工作项'))
  await click(btn('显示更多工作项'))
  assert.equal(new Set(all('.dso-row .dso-key').map(el => el.textContent)).size, 103)
  assert.equal(btn('显示更多工作项'), undefined)
  await act(async () => one('.dso-row').dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true })))
  assert.equal(all('[role=menu] [role=menuitem]').length, 6)
  await click(btn('复制引用'))
  assert.match(one('.dso-toast').textContent, /复制失败/)
  routes.active = () => { throw new Error('switch failed') }
  await click(all('.dso-tab')[1])
  assert.match(one('[role=alert]').textContent, /switch failed/)
  await settle()
  assert.equal(last('list').body.connectionId, cid)
  await act(async () => resolveList({ items }))
  storage.setItem(listStore, JSON.stringify({ [listKey]: { ...legacy, at: Date.now() - 8 * 86400000 } }))
  storage.removeItem('dsh-ones.filters.v1')
  await render('expired')
  assert.equal(one('.dso-row'), null)
  routes.aggregate = () => ({ groups: [
    { id: cid, label: 'A', items, warnings: ['partial'] },
    { id: 'site:b', label: 'B', items: [], error: 'not available' },
  ], creators: [{ id: 'site:team:abc', name: 'Test creator' }] })
  await click(btn('聚合'))
  await settle()
  assert.match(one('.dso-agg').textContent, /partial.*A-1.*not available/)
  await click(all('.dso-ms-btn')[1])
  await click(one('.dso-ms-item input'))
  await settle()
  assert.deepEqual(last('aggregate').body.creators, ['site:team:abc'])
  assert.equal(last('aggregate').body.mine, 'all')
  console.log('ALL WORKBENCH INTERACTIONS PASSED')
} finally {
  await act(async () => root.unmount())
  window.close()
}
