// Synthetic React + jsdom benchmark. No DSH server, ONES endpoint, or saved data.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { runInThisContext } from 'node:vm'
import { setTimeout as wait } from 'node:timers/promises'

if (!process.argv[2]) {
  for (const target of ['05d867a', '.']) {
    execFileSync(process.execPath, ['--expose-gc', fileURLToPath(import.meta.url), target], { stdio: 'inherit', timeout: 60000 })
  }
} else {
  const require = createRequire(process.env.DSH_TEST_MODULES ? `${process.env.DSH_TEST_MODULES}/package.json` : import.meta.url)
  const { JSDOM, VirtualConsole } = require('jsdom')
  const virtualConsole = new VirtualConsole()
  virtualConsole.on('jsdomError', e => { if (!/css/i.test(e.type)) throw e })
  const { window } = new JSDOM('<main></main>', { url: 'https://bench.invalid/', virtualConsole })
  globalThis.window = window
  globalThis.document = window.document
  Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const React = require('react')
  const act = React.act ?? require('react-dom/test-utils').act
  const root = require('react-dom/client').createRoot(document.querySelector('main'))
  let Panel
  window.__ModuleLoader__ = { load(definition) {
    definition.factory(() => React).apply({ slots: {
      inject: (_, callback) => callback(),
      register: ({ name }, component) => { if (name === 'main') Panel = component },
    } })
  } }
  const target = process.argv[2]
  assert.ok(['05d867a', '.'].includes(target))
  const source = target === '.' ? readFileSync('lib/client.js', 'utf8') : execFileSync('git', ['show', '05d867a:lib/client.js'], { encoding: 'utf8' })
  const project = { ref: 'site:first', label: 'Test', configured: true, cacheScope: 'offline' }
  const info = { configured: true, baseUrl: 'https://bench.invalid', teamId: 'team', projectId: 'project',
    activeId: project.ref, connections: [project], sites: [{ id: 'site', projects: [project] }] }
  const data = JSON.stringify({ items: Array.from({ length: 1000 }, (_, i) => ({ id: 'issue-' + i, key: 'TEST-' + i,
    title: '离线工作项 ' + i, createdAt: 1765000000000 - 1000 * i, statusName: 'TODO', typeName: '需求', priorityName: '普通',
    moduleNames: ['管理'], ownerName: `成员${i % 10}`, releaseNames: ['demo'], sizeName: 'M', plannedDelivery: '2026-12-23',
    cloudPlanNames: ['Essential'], url: 'https://bench.invalid/item/' + i })), owners: [], modules: [], warnings: [] })
  let resolveList
  globalThis.fetch = async url => {
    const { origin, pathname } = new URL(url)
    assert.equal(origin, 'https://bench.invalid')
    if (pathname.endsWith('/status')) return Response.json(info)
    if (pathname.endsWith('/meta')) return Response.json({ types: [], statusesByType: {} })
    assert.ok(pathname.endsWith('/list'))
    return new Promise(resolve => { resolveList = resolve })
  }
  const ms = t => +(performance.now() - t).toFixed(2)
  const mib = n => +(n / 1048576).toFixed(2)
  global.gc()
  const before = process.memoryUsage().rss
  const start = performance.now()
  runInThisContext(source, { filename: 'client.js' })
  await act(async () => root.render(React.createElement(Panel)))
  const mount = ms(start)
  await act(async () => wait(260))
  const display = performance.now()
  await act(async () => resolveList(new Response(data)))
  const firstRows = ms(display)
  const rowCount = document.querySelectorAll('.dso-row').length
  const firstKey = () => document.querySelector('.dso-row .dso-key').textContent
  assert.equal(firstKey(), 'TEST-0')
  const samples = []
  const sort = document.querySelector('option[value="oldest"]').closest('select')
  for (let i = 0; i < 7; i++) {
    const then = performance.now()
    await act(async () => {
      sort.value = i % 2 ? 'newest' : 'oldest'
      sort.dispatchEvent(new window.Event('change', { bubbles: true }))
    })
    samples.push(ms(then))
    assert.equal(firstKey(), i % 2 ? 'TEST-0' : 'TEST-999')
  }
  global.gc()
  console.log(JSON.stringify({ target, items: 1000, rowCount, ms: { mount, firstRows, sortMedian: samples.sort((a,b) => a-b)[3] },
    MiB: { initialRSS: mib(before), afterGcRSS: mib(process.memoryUsage().rss), processPeakRSS: mib(process.resourceUsage().maxRSS * 1024) } }))
  await act(async () => root.unmount())
  window.close()
}
