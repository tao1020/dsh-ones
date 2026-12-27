// Throwaway harness: loads the browser half as the client loader would, then
// checks slot registration and a server render of the panel.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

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

console.log('ALL CLIENT CHECKS PASSED')
