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
assert.equal(enRegs[0].definition.label(), 'ONES')

// 回归守卫：列表请求必须转发多选负责人（曾经漏传 owners，导致筛选看起来没生效）
const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
assert.match(source, /owners: current\.owners/, 'list request forwards the owners array')
assert.doesNotMatch(source, /^\s*owner: current\.owner,/m, 'no stale single-owner field in the list payload')

// 回归守卫：列表缓存必须按筛选条件分桶，并且内容没变时不重绘（否则每次打开面板都会闪一下）
assert.match(source, /LIST_CACHE_KEY/, 'list cache key present')
assert.match(source, /function filterSignature/, 'cache keyed by filters')
assert.match(source, /cached\.signature !== nextSignature/, 'skips re-render when the fresh result matches the cache')
assert.match(source, /function clearListCache/, 'cache can be invalidated after a status change')

console.log('ALL CLIENT CHECKS PASSED')

// 回归守卫：客户端请求体必须用宿主认识的 createdFrom / createdTo 键名。
assert.match(source, /createdFrom: bounds\.from/, 'client sends createdFrom to host')
assert.match(source, /createdTo: bounds\.to/, 'client sends createdTo to host')
assert.ok(!/\{\.\.\.\(rangeBounds\(/.test(source), 'do not spread rangeBounds result directly')
