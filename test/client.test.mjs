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
const ctx = {
  get: () => undefined,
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

// Key 已配置但连接配置缺失时，直接展示设置视图而不是空白报错
const settings = renderToStaticMarkup(
  react.createElement(main.component, {
    initialInfo: {
      configured: true,
      masked: 'abc••••7890',
      baseUrl: '',
      teamId: '',
      projectId: '',
      projectKey: '',
      connectionConfigured: false,
    },
  }),
)
assert.match(settings, /dso-keyform/, 'settings view renders')
assert.match(settings, /dso-settings-head/, 'settings header renders')
assert.match(settings, />设置<\/h3>/, 'settings title renders')
assert.match(settings, /连接配置/, 'connection section renders')
assert.match(settings, /API Key/, 'api key section still renders')
assert.match(settings, /ONES 地址/, 'baseUrl field renders')
assert.match(settings, /团队 ID/, 'teamId field renders')
assert.match(settings, /工程 ID/, 'projectId field renders')
assert.match(settings, /工程标识（可选）/, 'projectKey field renders')
assert.match(settings, /保存连接/, 'save connection button renders')
assert.match(settings, /abc••••7890/, 'masked key still shown')
assert.match(settings, /清除 Key/, 'clear key button still available')
assert.doesNotMatch(settings, /#[0-9a-fA-F]{6}/, 'settings view uses theme tokens only')

// 每个配置项都有独立的右侧圆圈问号与说明，hover / 点击展开由样式和状态共同实现
assert.equal((settings.match(/class="dso-help-btn"/g) ?? []).length, 6, 'one help toggle per settings item')
assert.equal((settings.match(/\?<\/button>/g) ?? []).length, 6, 'each help toggle shows a question mark')
assert.match(settings, /aria-label="说明"/, 'help button has an accessible label')
assert.match(settings, /aria-expanded="false"/, 'help starts collapsed')
assert.match(settings, /ONES 服务地址，例如 https:\/\/ones\.example\.com/, 'baseUrl help text renders')
assert.match(settings, /ONES 团队 ID（UUID）/, 'teamId help text renders')
assert.match(settings, /网页地址（可选）/, 'webUrl field renders')
assert.match(settings, /网页地址，例如 https:\/\/ones\.cn/, 'webUrl help text renders')
assert.match(settings, /ONES 工程 ID（UUID）/, 'projectId help text renders')
assert.match(settings, /网页链接里的工程标识（如 PROJ）/, 'projectKey help text renders')
assert.match(settings, /role="tooltip"/, 'help popup is marked as tooltip')

// 未配置 Key 时连接配置字段预填当前有效值
const prefilled = renderToStaticMarkup(
  react.createElement(main.component, {
    initialInfo: {
      configured: false,
      masked: null,
      baseUrl: 'https://ones.example.com',
      teamId: 'team-test',
      projectId: 'project-test',
      projectKey: 'PROJ',
      connectionConfigured: true,
    },
  }),
)
assert.match(prefilled, /value="https:\/\/ones\.example\.com"/, 'baseUrl prefilled')
assert.match(prefilled, /value="team-test"/, 'teamId prefilled')
assert.match(prefilled, /value="project-test"/, 'projectId prefilled')
assert.match(prefilled, /value="PROJ"/, 'projectKey prefilled')
assert.match(prefilled, /保存并测试/, 'key save button still renders')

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
      baseUrl: '',
      teamId: '',
      projectId: '',
      projectKey: '',
      connectionConfigured: false,
    },
  }),
)
assert.match(enSettings, />Settings<\/h3>/, 'english settings title')
assert.match(enSettings, /Connection/, 'english connection section')
assert.match(enSettings, /ONES URL/, 'english baseUrl label')
assert.match(enSettings, /Team ID/, 'english teamId label')
assert.match(enSettings, /Project ID/, 'english projectId label')
assert.match(enSettings, /Project key \(optional\)/, 'english projectKey label')
assert.match(enSettings, /Save connection/, 'english save button')
assert.match(enSettings, /aria-label="Help"/, 'english help label')

// 回归守卫：列表请求必须转发多选负责人（曾经漏传 owners，导致筛选看起来没生效）
const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
assert.match(source, /owners: current\.owners/, 'list request forwards the owners array')
assert.doesNotMatch(source, /^\s*owner: current\.owner,/m, 'no stale single-owner field in the list payload')

// 回归守卫：列表缓存必须按筛选条件分桶，并且内容没变时不重绘（否则每次打开面板都会闪一下）
assert.match(source, /LIST_CACHE_KEY/, 'list cache key present')
assert.match(source, /function filterSignature/, 'cache keyed by filters')
assert.match(source, /cached\.signature !== nextSignature/, 'skips re-render when the fresh result matches the cache')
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


// 多连接与聚合视图：切换器/聚合按钮渲染、列表请求携带 connectionId、缓存按连接分桶
const multiInfo = {
  configured: true,
  masked: 'abc••••7890',
  baseUrl: 'https://sz.ones.cn',
  teamId: 'L2Lt9J6g',
  projectId: 'QJv9kdXfXdJAEwwr',
  projectKey: 'DM',
  connectionConfigured: true,
  activeId: 'default',
  connections: [
    { id: 'default', label: '平凯云', baseUrl: 'https://sz.ones.cn', teamId: 'L2Lt9J6g', projectId: 'QJv9kdXfXdJAEwwr', configured: true },
    { id: 'conn-b', label: '自建 ONES', baseUrl: 'https://ones.pingcap.net', teamId: 'tb', projectId: 'pb', configured: true },
  ],
}
const multiPanel = renderToStaticMarkup(react.createElement(main.component, { initialInfo: multiInfo }))
assert.match(multiPanel, /聚合/, 'aggregate mode toggle renders')
assert.match(multiPanel, /平凯云/, 'first connection appears in switcher')
assert.match(multiPanel, /自建 ONES/, 'second connection appears in switcher')
assert.match(multiPanel, /dso-conn-chip/, 'connection chips use the switcher style')
assert.equal((multiPanel.match(/dso-conn-chip/g) ?? []).length >= 2, true, 'one chip per connection')

const settingsMulti = renderToStaticMarkup(
  react.createElement(main.component, { initialInfo: { ...multiInfo, configured: false, connectionConfigured: false } }),
)
assert.match(settingsMulti, /连接列表/, 'connection list section renders in settings')
assert.match(settingsMulti, /新增连接/, 'add-connection button renders')
assert.match(settingsMulti, /设为当前/, 'non-active connection offers activation')
assert.match(settingsMulti, /删除连接/, 'removable connections show a delete action')
assert.match(source, /conn\.id !== 'default'/, 'default connection is protected from removal')
assert.match(source, /call\('active', \{ connectionId: id \}\)/, 'activation posts connectionId')
assert.match(source, /call\('remove', \{ connectionId: id \}\)/, 'removal posts connectionId')
assert.match(source, /call\('aggregate', \{ mine: aggMine \}\)/, 'aggregate mode calls the aggregate route')
assert.match(source, /connectionId,/, 'list request carries connectionId')
assert.match(source, /listCacheKey\(connectionId, signature\)/, 'list cache keyed by connection id')
assert.match(source, /detailKey\(connectionId, id\)/, 'detail cache keyed by connection id')
assert.match(source, /dso-agg-group/, 'aggregate groups render')
assert.match(source, /t\('aggFailed'\)/, 'per-connection errors are shown in aggregate mode')

console.log('ALL CLIENT CHECKS PASSED')

// 回归守卫：客户端请求体必须用宿主认识的 createdFrom / createdTo 键名。
assert.match(source, /createdFrom: bounds\.from/, 'client sends createdFrom to host')
assert.match(source, /createdTo: bounds\.to/, 'client sends createdTo to host')
assert.ok(!/\{\.\.\.\(rangeBounds\(/.test(source), 'do not spread rangeBounds result directly')
