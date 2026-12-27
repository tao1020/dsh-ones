// node bench/host.mjs 05d867a .   (or either target alone)
// A revision must have the self-contained ESM lib/index.js used in 0.21.0.
// Directory targets use their own lib/index.js and any prebuilt native module.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const script = fileURLToPath(import.meta.url)
const repo = resolve(dirname(script), '..')
const types = ['type-req', 'type-bug', 'type-subtask', 'type-release']
const rows = 250
const baseUrl = 'https://ones.invalid'

function run(target, scenario) {
  const home = mkdtempSync(join(tmpdir(), 'ones-bench-'))
  const env = { HOME: home, DSH_HOME: home, TMPDIR: home, TZ: 'UTC', PATH: '/usr/bin:/bin',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' }
  try {
    let entry, source
    if (target === '.' || target.includes('/') && /^(\.|\/)/.test(target)) {
      source = resolve(target)
      entry = join(source, 'lib/index.js')
    } else {
      const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' })
      source = git('rev-parse', '--verify', '--end-of-options', `${target}^{commit}`).trim()
      entry = join(home, 'host.mjs')
      writeFileSync(entry, git('show', `${source}:lib/index.js`))
    }
    const output = execFileSync(process.execPath, ['--expose-gc', script, '--worker', entry, scenario],
      { cwd: home, env, timeout: 120000, killSignal: 'SIGKILL', encoding: 'utf8' })
    console.log(JSON.stringify({ source, scenario, ...JSON.parse(output) }))
  } finally {
    assert.equal(dirname(home), resolve(tmpdir()))
    rmSync(home, { recursive: true, force: true })
  }
}

function mockOnes(scenario) {
  const envelope = data => JSON.stringify({ result: 'SUCCESS', error_code: '', data })
  const pages = new Map()
  if (scenario === 'list') {
    for (const [index, type] of types.entries()) {
      const data = Array.from({ length: rows }, (_, i) => {
        const n = (rows - i - 1) * types.length + index
        return { type: 'item', item: {
          uuid: `issue-${n}`, display_id: `PROJ-${n}`, title: `离线工作项 ${n}`, created: 1765000000000 + n * 1000,
          field005: { status: 'TODO' }, field004: { assignee: `成员${n % 10}`, ownerUuid: `u${n % 10}` },
          field007: { typeName: type }, field012: { priority: '普通' },
          field054: [{ moduleUuid: `m${n % 5}`, moduleName: `模块${n % 5}` }],
          field037: [{ releaseUuid: 'R1', releaseName: 'demo' }], '2Ws1AFC3': { sizeName: 'M' },
          sizeId: 'size-m', plannedDelivery: '2026-12-23', Gi7UTy9M: [{ cloudPlanName: 'Essential' }], cloudPlanRaw: ['plan-e'],
        } }
      })
      pages.set(type, envelope({ data }))
      if (!index) pages.set('facets', envelope({ data: data.slice(0, 10) }))
    }
  }
  const metadata = new Map([
    ['/openapi/v2/project/issueTypes', envelope({ items: types.map(id => ({ item: { id, name: id } })) })],
    ['/openapi/v2/project/issueStatuses', envelope({ items: [{ item: { id: 'todo', name: 'TODO' } }] })],
    ['/openapi/v2/project/issueFields', envelope({ list: [] })],
  ])
  const counts = { queries: 0, facets: 0, meta: 0, blocked: 0 }
  net.Socket.prototype.connect = net.Server.prototype.listen = () => {
    counts.blocked++
    throw new Error('socket access forbidden')
  }
  globalThis.fetch = async (url, init) => {
    const { origin, pathname } = new URL(url)
    if (origin === baseUrl && init.method === 'GET' && pathname === '/openapi/v2/project/projects') return new Response(envelope([]))
    if (origin === baseUrl && init.method === 'GET' && metadata.has(pathname)) {
      counts.meta++
      return new Response(metadata.get(pathname))
    }
    if (origin === baseUrl && init.method === 'POST' && pathname === '/openapi/v3alpha/onesql/query') {
      const { query } = JSON.parse(init.body)
      const type = query.match(/field007\) = uid\('([^']+)'\)/)?.[1] ?? 'facets'
      if (pages.has(type)) {
        counts[type === 'facets' ? 'facets' : 'queries']++
        return new Response(pages.get(type))
      }
    }
    counts.blocked++
    throw new Error('unexpected mock request')
  }
  return counts
}

// Same in-memory services and POST protocol as test/host.test.mjs; no test side effects.
async function host(entry) {
  const routes = new Map(), store = new Map()
  const { register, apply } = await import(pathToFileURL(entry))
  await (register ?? apply)({
    effect(fn) { fn() },
    get(name) {
      if (name === 'webServer') return { register(route) { routes.set(route.path, route); return () => {} } }
      if (name === 'systemPrompt') return { section: () => () => {} }
    },
    credentials: {
      async readRecord(key) { return store.get(key) },
      async modifyRecord(key, mutate) {
        const next = await mutate(store.get(key))
        store.set(key, next)
        return next
      },
      async deleteRecord(key) { store.delete(key) },
    },
  }, { baseUrl, teamId: 'team-test', projectId: 'project-test', projectKey: 'PROJ', issueTypeIds: types }, globalThis.fetch)
  async function post(name, body) {
    const payload = Buffer.from(JSON.stringify(body))
    const req = { method: 'POST', headers: { host: '127.0.0.1:55163' }, async *[Symbol.asyncIterator]() { yield payload } }
    const res = { setHeader() {}, end(chunk) { this.body = chunk; this.writableEnded = true } }
    await routes.get('/api/dsh-ones/' + name).handler(req, res)
    assert.equal(res.statusCode, 200, String(res.body).slice(0, 160))
    return res.body
  }
  await post('key', { key: 'offline-only' })
  return post
}

async function measure(entry, scenario) {
  const counts = mockOnes(scenario)
  const post = await host(entry)
  const list = scenario === 'list'
  const body = list ? { includeClosed: false } : {}
  const warmup = list ? 15 : 100, iterations = list ? 100 : 1000
  const samples = new Float64Array(iterations)
  function check(raw) {
    const result = JSON.parse(raw)
    if (list) {
      assert.deepEqual(result.warnings, [])
      assert.equal(result.items.length, types.length * rows)
      for (let i = 0; i < result.items.length; i++) assert.equal(result.items[i].id, `issue-${result.items.length - i - 1}`)
      assert.deepEqual(result.items[0].cloudPlanNames, ['Essential'])
      assert.ok(result.owners.length && result.modules.length)
    } else {
      assert.equal(result.types.length, types.length)
      for (const type of types) assert.equal(result.statusesByType[type][0].name, 'TODO')
    }
  }
  for (let i = 0; i < warmup; i++) check(await post(scenario, body))
  assert.equal(counts.blocked, 0)
  assert.equal(list ? counts.facets : counts.meta, list ? 1 : types.length + 2)
  const before = { ...counts }
  global.gc()
  const baseline = process.memoryUsage()
  let rss = baseline.rss, heap = baseline.heapUsed
  for (let i = 0; i < iterations; i++) {
    const start = performance.now()
    const raw = await post(scenario, body)
    samples[i] = performance.now() - start
    const usage = process.memoryUsage()
    rss = Math.max(rss, usage.rss)
    heap = Math.max(heap, usage.heapUsed)
    if (!i || i === iterations - 1) check(raw)
  }
  assert.deepEqual(counts, { ...before, queries: before.queries + (list ? iterations * types.length : 0) })
  samples.sort()
  const mib = bytes => +(bytes / 1048576).toFixed(2)
  return { node: process.version, platform: `${process.platform}-${process.arch}`, warmup, iterations,
    items: list ? types.length * rows : 0, mockRequests: counts.queries - before.queries,
    ms: { p50: samples[Math.ceil(iterations * .5) - 1], p95: samples[Math.ceil(iterations * .95) - 1] },
    MiB: { baselineRSS: mib(baseline.rss), sampledPeakRSS: mib(rss), processPeakRSS: mib(process.resourceUsage().maxRSS * 1024),
      baselineHeapUsed: mib(baseline.heapUsed), sampledPeakHeapUsed: mib(heap) } }
}

const args = process.argv.slice(2)
if (args[0] === '--worker') {
  assert.ok(process.env.DSH_HOME === process.env.HOME && realpathSync(process.env.HOME) === process.cwd())
  console.log(JSON.stringify(await measure(args[1], args[2])))
} else {
  for (const target of args.length ? args : ['05d867a']) {
    for (const scenario of ['list', 'meta']) run(target, scenario)
  }
}
