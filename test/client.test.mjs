// Throwaway harness: loads the browser half as the client loader would, then
// checks slot registration and a server render of the panel.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'

// react 只用于渲染校验，不在插件依赖里：优先用本仓 node_modules，
// 其次用 DSH_TEST_MODULES 指向的目录（本机 harness 常用 /tmp/dsh-ones-ssr）。
function resolveReact() {
  const candidates = [new URL('../package.json', import.meta.url), process.env.DSH_TEST_MODULES]
  for (const base of candidates) {
    if (!base) continue
    const require = createRequire(base instanceof URL ? base : base + '/package.json')
    try {
      require.resolve('react')
      require.resolve('react-dom/server')
      return require
    } catch {
      /* try next */
    }
  }
  return null
}
const profileRequire = resolveReact()
if (!profileRequire) {
  console.log('SKIP: react 未安装（设 DSH_TEST_MODULES=/path/to/node_modules 后可跑客户端渲染检查）')
  process.exit(0)
}
const react = profileRequire('react')
const { renderToStaticMarkup } = profileRequire('react-dom/server')

let captured = null
globalThis.window = {
  __ModuleLoader__: {
    load(definition) {
      captured = definition
    },
  },
}
Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true, writable: true })

await import(new URL('../lib/client.js', import.meta.url).href)
assert.ok(captured, 'module loader received a definition')
assert.equal(captured.id, 'dsh-ones', 'module id equals the package name')

const mod = captured.factory((name) => {
  if (name === 'react') return react
  throw new Error('unexpected runtime import: ' + name)
})

const injections = []
const registrations = []
const triggerSources = []
let releaseSource
const ctx = {
  get: () => undefined,
  effect(fn) {
    fn()
    return () => {}
  },
  inject(deps, callback) {
    if (deps.includes('inputTriggers')) {
      callback({
        effect(fn) { releaseSource = fn() },
        inputTriggers: {
          registerSource(source) {
            triggerSources.push(source)
            return () => triggerSources.splice(triggerSources.indexOf(source), 1)
          },
        },
        get: () => undefined,
      })
    }
  },
  slots: {
    inject(key, callback) {
      injections.push(key)
      callback()
      return () => {}
    },
    register(definition, component) {
      registrations.push({ definition, component })
      return () => {}
    },
  },
}

assert.deepEqual(mod.inject, ['slots'])
mod.apply(ctx)

assert.deepEqual(injections, ['sidebar.panellist', 'main'])
assert.equal(registrations.length, 2)
assert.equal(triggerSources.length, 1, '@ ONES work-item source registered')
const mention = triggerSources[0]
assert.equal(mention.trigger, '@')
assert.equal(mention.name, 'ONES 工作项')
assert.equal(typeof mention.candidates, 'function')
assert.equal(typeof mention.onPick, 'function')
assert.equal(typeof mention.codec.serialize, 'function')

const [sidebar, main] = registrations
assert.equal(sidebar.definition.name, 'sidebar.panellist')
assert.equal(sidebar.definition.id, 'dsh-ones')
assert.equal(sidebar.definition.order, 31)
assert.equal(sidebar.definition.label(), 'ONES')
assert.equal(typeof sidebar.component, 'function')

const icon = renderToStaticMarkup(react.createElement(sidebar.component))
assert.match(icon, /^<svg/, 'sidebar entry renders an svg')

assert.equal(main.definition.name, 'main')
assert.equal(main.definition.key, 'dsh-ones')

const panel = renderToStaticMarkup(react.createElement(main.component))
assert.match(panel, /ONES 工作项/, 'panel header renders')
assert.match(panel, /我负责的/, 'default filter chip renders')
assert.match(panel, /我创建的/, 'created-by-me chip renders')
assert.match(panel, /搜索标题/, 'search field renders')
assert.match(panel, /--dsw-alias-label-primary/, 'theme tokens are used, not literal colors')
assert.doesNotMatch(panel, /#[0-9a-fA-F]{6}/, 'no hardcoded hex colors in markup')
assert.match(panel, /list|空/, 'list area renders')
assert.match(panel, />设置<\/button>/, 'settings button renders with new label')

// @ ONES work-item mention source
const originalDocument = globalThis.document
const originalFetch = globalThis.fetch
globalThis.document = { baseURI: 'http://127.0.0.1:55163/' }
const mentionCalls = []
const mentionItem = {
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
}
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(String(init?.body ?? '{}'))
  mentionCalls.push({ url: String(url), body })
  const items = body.query === '无结果' ? [] : [mentionItem]
  return new Response(JSON.stringify({ items }), { status: 200, headers: { 'content-type': 'application/json' } })
}
try {
  const rows = await mention.candidates({ sessionId: 's1' }, { query: '示例', signal: new AbortController().signal })
  assert.equal(mentionCalls.length, 1)
  assert.equal(mentionCalls[0].url, 'http://127.0.0.1:55163/api/dsh-ones/reference/search')
  assert.deepEqual(mentionCalls[0].body, { query: '示例' })
  assert.equal(rows.length, 1)
  assert.equal(rows[0].name, 'PROJ-686 示例需求 A')
  assert.equal(rows[0].description, 'TODO · 张三 · PROJ')
  assert.equal(rows[0].section, 'ONES 工作项')
  const picked = mention.onPick({ candidate: rows[0] })
  assert.deepEqual(picked, {
    insert: {
      source: 'ONES 工作项',
      ref: JSON.stringify(mentionItem),
      label: 'PROJ-686 示例需求 A',
      clipboardText: mentionItem.url,
    },
  })
  assert.equal(mention.codec.clipboardText(JSON.stringify(mentionItem)), mentionItem.url)
  assert.equal(
    await mention.codec.serialize(JSON.stringify(mentionItem), new AbortController().signal),
    '[ONES 工作项 PROJ-686] 示例需求 A — 状态 TODO — 负责人 张三 — 模块 模块一 — 详情 https://ones.example.com/project/#/team/team-test/task/issue-1 — （引用自 dsh-ones 面板）',
  )

  const emptyRows = await mention.candidates({ sessionId: 's1' }, { query: '无结果', signal: new AbortController().signal })
  assert.equal(emptyRows.length, 1)
  assert.equal(emptyRows[0].name, '没有匹配的 ONES 工作项')
  assert.equal(mention.onPick({ candidate: emptyRows[0] }), undefined)

  const aborted = new AbortController()
  const pending = mention.candidates({}, { query: 'old', signal: aborted.signal })
  aborted.abort()
  assert.deepEqual(await pending, [])
  assert.deepEqual(await mention.candidates({}, { query: 'src/main.js', signal: new AbortController().signal }), [])
  await assert.rejects(mention.codec.serialize(picked.insert.ref, aborted.signal), { name: 'AbortError' })
  assert.deepEqual(await mention.candidates({ sessionId: 's1' }, { query: 'aborted', signal: aborted.signal }), [])
  assert.equal(mentionCalls.length, 2, 'aborted request does not hit the host')
} finally {
  globalThis.fetch = originalFetch
  if (originalDocument === undefined) delete globalThis.document
  else globalThis.document = originalDocument
}

releaseSource()
assert.equal(triggerSources.length, 0, 'optional input service owns source teardown')

// English locale path
Object.defineProperty(globalThis, 'navigator', { value: { language: 'en-US' }, configurable: true, writable: true })
let enCaptured = null
globalThis.window.__ModuleLoader__.load = (definition) => {
  enCaptured = definition
}
const clientUrl = new URL('../lib/client.js?en=1', import.meta.url).href
await import(clientUrl)
const enMod = enCaptured.factory((name) => {
  if (name === 'react') return react
  throw new Error('unexpected: ' + name)
})
const enRegs = []
enMod.apply({
  get: () => undefined,
  slots: {
    inject: (_key, callback) => {
      callback()
      return () => {}
    },
    register: (definition, component) => {
      enRegs.push({ definition, component })
      return () => {}
    },
  },
})
const enPanel = renderToStaticMarkup(react.createElement(enRegs[1].component))
assert.match(enPanel, /ONES work items/, 'english copy used for en-US')
assert.match(enPanel, />Settings<\/button>/, 'english settings button label')
assert.equal(enRegs[0].definition.label(), 'ONES')

const enSettings = renderToStaticMarkup(
  react.createElement(enRegs[1].component, {
    initialInfo: {
      configured: true,
      masked: 'abc••••7890',
      baseUrl: 'https://ones.example.com',
      teamId: 'team-test',
      projectId: 'project-test',
      projectKey: 'PROJ',
      connectionConfigured: false,
    },
  }),
)
assert.match(enSettings, />Settings<\/h2>/, 'english settings title')
assert.match(enSettings, /Add site/, 'english add-site label')
assert.match(enSettings, /ONES URL/, 'english baseUrl label')
assert.match(enSettings, /Authentication/, 'english auth field')
assert.match(enSettings, /API Key/, 'english API key option')
assert.match(enSettings, /Proxy \(optional\)/, 'english proxy field')
assert.match(enSettings, /Tracked projects/, 'english tracked section')
assert.match(enSettings, /aria-label="Help"/, 'english help label')
assert.match(enSettings, /dso-card/, 'settings uses DSH-style cards')

// 回归守卫：列表请求必须转发多选负责人（曾经漏传 owners，导致筛选看起来没生效）
const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
assert.match(source, /owners: current\.owners/, 'list request forwards the owners array')
assert.doesNotMatch(source, /^\s*owner: current\.owner,/m, 'no stale single-owner field in the list payload')

// 回归守卫：列表缓存必须按筛选条件分桶，并且内容没变时不重绘（否则每次打开面板都会闪一下）
assert.match(source, /LIST_CACHE_KEY/, 'list cache key present')
assert.match(source, /function filterSignature/, 'cache keyed by filters')
assert.match(source, /cached\.signature !== nextSignature/, 'skips re-render when the fresh result matches the cache')
assert.match(source, /const facetsSignature = JSON\.stringify\(\[owners, modules\]\)/, 'module/owner options are part of the cache comparison')
assert.match(source, /cached\.facets !== facetsSignature/, 'new module/owner options trigger a re-render')
assert.match(source, /modules: \[\],\n          \}\)/, 'switching project clears project-scoped filters')
assert.match(source, /item\.url/, 'list cache signature includes link changes')
assert.match(source, /dsh-ones\.list-cache\.v2/, 'stale v1 list cache dropped')
assert.match(source, /dsh-ones\.detail-cache\.v2/, 'stale v1 detail cache dropped')
assert.match(source, /function clearListCache/, 'cache can be invalidated after a status change')

// 设置视图：保存走 config 路由，问号提示支持 hover 与点击
assert.match(source, /call\('config',/, 'settings save posts to config route')
assert.match(source, /\.dso-help:hover \.dso-help-pop/, 'help opens on hover')
assert.match(source, /onClick: \(\) => setOpen\(\(value\) => !value\)/, 'help toggles on click')
assert.match(source, /t\('settings'\)/, 'settings label comes from the dictionary')

// 回归守卫：详情图片用放大镜查看，右键菜单包含操作项，复制有兜底与失败提示
assert.match(source, /event\.target\?\.tagName === 'IMG'/, 'clicking an image opens the zoom overlay')
assert.match(source, /document\.execCommand\('copy'\)/, 'copy falls back to execCommand when Clipboard API is unavailable')
assert.match(source, /t\('copyFailed'\)/, 'copy failure is reported to the user')
assert.match(source, /onContextMenu: \(event\) => \{/, 'list rows open an action menu on right-click')
assert.match(source, /setMenu\(\{ item, x, y \}\)/, 'right-click stores the target item and position')
assert.match(source, /className: 'dso-menu'/, 'context menu renders as a positioned popup')
assert.match(source, /role: 'menu'/, 'popup carries menu semantics')
assert.match(source, /t\('menuCopyRef'\)/, 'menu has a copy-reference item')
assert.match(source, /t\('menuView'\)/, 'menu has a view-details item')
assert.match(source, /t\('menuOpenOnes'\)/, 'menu has an open-in-ONES item')
assert.doesNotMatch(source, /onContextMenu: async/, 'right-click no longer copies directly')

// 详情里的评论输入与回复
assert.match(source, /className: 'dso-composer-box'/, 'comment composer textarea renders')
assert.match(source, /className: 'dso-comment-reply'/, 'each comment has a reply button')
assert.match(source, /t\('commentSend'\)/, 'send comment button uses dictionary label')
assert.match(source, /await call\('comment', payload\)/, 'composer posts to the comment route')
assert.match(source, /repliedMessageID = replyTo\['id'\]/, 'replying attaches repliedMessageID')
assert.match(source, /sendComment\(\)/, 'Enter sends the comment')

// 评估字段：列表三列、详情编辑、保存 route 与清空日期
assert.match(source, /function hasAssessItem\(item\)/, 'list decides assessment columns from row data')
assert.match(source, /t\('colSize'\)/, 'list header includes Size')
assert.match(source, /t\('colPlannedDelivery'\)/, 'list header includes planned delivery date')
assert.match(source, /t\('colCloudPlan'\)/, 'list header includes CloudPlan')
assert.match(source, /t\('assessTitle'\)/, 'detail has an assessment fields block')
assert.match(source, /await call\('fields', \{ id, connectionId, cacheScope, fields \}\)/, 'detail saves assessment fields against the same account and project')
assert.match(source, /fields\.plannedDelivery = assessDraft\.plannedDelivery/, 'date edits are sent')
assert.match(source, /fields\.cloudPlan = assessDraft\.cloudPlan/, 'CloudPlan edits are sent')
assert.match(source, /setAssessDraft\(\(prev\) => \(\{ \.\.\.prev, plannedDelivery: '' \}\)\)/, 'planned delivery date can be cleared')
assert.match(source, /dso-thead' \+ \(showAssess \? ' dso-assess' : ''\)/, 'aggregate tables grow assessment columns only when rows carry them')
assert.match(source, /dso-thead' \+ \(listShowAssess \? ' dso-assess' : ''\)/, 'main table grows assessment columns only when rows carry them')


// 多站点 / 多工程：工程标签页、聚合按钮、缓存按连接分桶
const multiInfo = {
  configured: true,
  masked: 'abc••••7890',
  baseUrl: 'https://sz.ones.cn',
  teamId: 'L2Lt9J6g',
  projectId: 'QJv9kdXfXdJAEwwr',
  projectKey: 'DM',
  connectionConfigured: true,
  activeId: 'default:p-default',
  activeSiteId: 'default',
  connections: [
    { id: 'p-default', ref: 'default:p-default', siteId: 'default', siteName: '平凯云', label: '平凯云', baseUrl: 'https://sz.ones.cn', teamId: 'L2Lt9J6g', projectId: 'QJv9kdXfXdJAEwwr', configured: true, active: true, siteAuth: 'apiKey' },
    { id: 'p-sec', ref: 'default:p-sec', siteId: 'default', siteName: '平凯云', label: '安全基础设施', baseUrl: 'https://sz.ones.cn', teamId: 'L2Lt9J6g', projectId: 'AQJC', configured: true, active: false, siteAuth: 'apiKey' },
  ],
  sites: [
    {
      id: 'default',
      name: '平凯云',
      baseUrl: 'https://sz.ones.cn',
      webUrl: '',
      proxy: '',
      auth: 'apiKey',
      configured: true,
      masked: 'abc••••7890',
      projects: [
        { id: 'p-default', ref: 'default:p-default', siteId: 'default', siteName: '平凯云', name: '', label: '平凯云', baseUrl: 'https://sz.ones.cn', teamId: 'L2Lt9J6g', projectId: 'QJv9kdXfXdJAEwwr', configured: true, active: true },
        { id: 'p-sec', ref: 'default:p-sec', siteId: 'default', siteName: '平凯云', name: '安全基础设施', label: '安全基础设施', baseUrl: 'https://sz.ones.cn', teamId: 'L2Lt9J6g', projectId: 'AQJC', configured: true, active: false },
      ],
    },
  ],
}
const multiPanel = renderToStaticMarkup(react.createElement(main.component, { initialInfo: multiInfo }))
assert.match(multiPanel, /聚合/, 'aggregate mode toggle renders')
assert.match(multiPanel, /dso-tabs/, 'projects render as tabs')
assert.match(multiPanel, /平凯云/, 'first project tab appears')
assert.match(multiPanel, /安全基础设施/, 'second project tab appears')
assert.ok((multiPanel.match(/class="dso-tab"/g) ?? []).length >= 2, 'one tab per project')

const settingsMulti = renderToStaticMarkup(
  react.createElement(main.component, { initialInfo: { ...multiInfo, configured: false } }),
)
assert.match(settingsMulti, /站点与工程/, 'site navigation renders')
assert.match(settingsMulti, /新增站点/, 'add-site button renders')
assert.match(settingsMulti, /保存连接/, 'save-site button renders')
assert.match(settingsMulti, /dso-card/, 'settings renders step cards')
assert.match(settingsMulti, /跟踪的工程/, 'tracked-projects card renders')
assert.match(settingsMulti, /安全基础设施/, 'project rows render')
assert.match(settingsMulti, /认证/, 'auth card renders')
assert.match(settingsMulti, /dso-status-dot/, 'auth status line renders')
assert.match(source, /call\('site\/projects', args\)/, 'site-project picker fetches all site projects')
assert.match(source, /call\('track', \{ siteId: site\.id, projects: picked \}\)/, 'multi-select save posts tracked projects')
assert.match(source, /call\('config', \{/, 'site save posts to the config route')
assert.match(source, /call\('remove-site', \{ siteId: site\.id \}\)/, 'site removal posts the site id')
assert.match(source, /call\('active', \{ connectionId \}\)/, 'tab switch posts the project ref')
assert.match(
  source,
  /call\(\s*'aggregate',\s*\{\s*cacheScopes,\s*mine: current\.mine,\s*statuses: current\.statuses,\s*creators: current\.creators,\s*keyword: current\.keyword, includeClosed: current\.includeClosed, \.\.\.toRequestRange\(current\.range\) \},\s*\{ signal: controller\.signal \}/,
  'aggregate mode sends connection scopes and all filters with an abort signal',
)
assert.match(source, /call\('mcp\/start', \{ siteId: site\.id \}\)/, 'MCP authorization posts the site id')
assert.match(source, /call\('key', \{ siteId: site\.id, key:/, 'API key save posts the site id')
assert.match(source, /value: pickTeam/, 'API-key mode lets you type a team id for listing projects')
assert.match(source, /trackedIds/, 'tracked project ids drive the multi-select picker')
assert.ok(!/call\('project',/.test(source), 'manual per-project form is retired')
assert.match(source, /connectionId,/, 'list request carries the project ref')
assert.match(source, /listCacheKey\(connectionId, signature\)/, 'list cache keyed by project ref')
assert.match(source, /detailKey\(connectionId, id, cacheScope\)/, 'detail cache keyed by project ref and account scope')
assert.match(source, /dso-agg-group/, 'aggregate groups render')
assert.match(source, /t\('aggFailed'\)/, 'per-group errors are shown in aggregate mode')

// 回归守卫：客户端请求体必须用宿主认识的 createdFrom / createdTo 键名。
assert.match(source, /createdFrom: bounds\.from/, 'client sends createdFrom to host')
assert.match(source, /createdTo: bounds\.to/, 'client sends createdTo to host')
assert.ok(!/\{\.\.\.\(rangeBounds\(/.test(source), 'do not spread rangeBounds result directly')


// 聚合筛选：范围/创建人/状态、默认自动转全部与主动组合守卫。
for (const label of ['aggOthers', 'aggAll', 'aggCreator', 'anyStatus']) {
  assert.match(source, new RegExp(`${label}:`), `aggregate controls include ${label} translation`)
}
assert.match(source, /const DEFAULT_AGG = { mine: 'assignee', statuses: \[\], creators: \[\]/, 'aggregate starts from assignee with empty multi-select filters')
assert.match(source, /aggExplicitRef\.current = true/, 'clicking a scope chip marks explicit selection')
assert.match(source, /mine: !aggExplicitRef\.current && prev\.mine === 'assignee' && statuses\.length > 0 \? 'all' : prev\.mine/, 'first status change switches default assignee to all')
assert.match(source, /mine: !aggExplicitRef\.current && creators\.length > 0 \? 'all' : prev\.mine/, 'first creator selection switches to all without stacking assignee')
assert.match(source, /'aria-pressed': aggFilters\.mine === value \? 'true' : 'false'/, 'scope chips expose aria-pressed')
assert.match(source, /options: aggregate\.statuses\.map\(\(name\) => \(\{ id: name, name \}\)\)/, 'aggregate status MultiSelect uses top-level statuses')
assert.match(source, /options: aggregate\.creators\.map\(\(creator\) => \(\{ id: creator\.id, name: creator\.name \}\)\)/, 'aggregate creator MultiSelect preserves composite creator ids')

// 聚合并发控制与分组 warning 展示。
assert.match(source, /if \(requestId !== aggRequestRef\.current \|\| controller\.signal\.aborted\) return/, 'stale aggregate response is ignored')
assert.match(source, /aggAbortRef\.current\?\.abort\(\)/, 'new aggregate request aborts the previous one')
assert.match(source, /group\.warnings\?\.length\s*\?\s*h\('div', \{ className: 'dso-error' \}, group\.warnings\.join\(' · '\)\)/, 'aggregate group warnings render')
assert.match(source, /group\.warnings\?\.length[\s\S]{0,240}group\.error[\s\S]{0,260}group\.items\.length === 0/, 'group warnings render before error/item branches and do not block items')

// 单项目缓存：warning 参与缓存和比较，同内容新 warning 不会被吞。
assert.match(source, /const warnings = Array\.isArray\(result\.warnings\) \? result\.warnings : \[\]/, 'list warnings are normalized from response')
assert.match(source, /writeListCache\(connectionId, signature, \{ at: Date\.now\(\), items, owners, modules, warnings,/, 'list cache stores warnings')
assert.match(source, /JSON\.stringify\(cached\.warnings \?\? \[\]\) !== JSON\.stringify\(warnings\)/, 'cache comparison includes warnings')
assert.match(source, /warnings: Array\.isArray\(cached\.warnings\) \? cached\.warnings : \[\]/, 'cache hit restores cached warnings')
assert.match(source, /if \(requestId !== listRequestRef\.current \|\| controller\.signal\.aborted\) return/, 'stale list response is ignored')

console.log('ALL CLIENT CHECKS PASSED')
