// Use the public plugin entry point: only DSH services and the upstream server are fake.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { apply } from '../lib/index.js'

test('native ONES transport over loopback', { timeout: 10000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-ones-transport-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const routes = new Map()
  const disposers = []
  function unload() {
    for (const dispose of disposers.splice(0)) dispose()
  }
  const calls = []
  const limit = 16 * 1024 * 1024
  const server = createServer((req, res) => {
    calls.push([req.method, req.url, req.headers.authorization])
    res.setHeader('content-type', 'application/json')
    switch (req.url) {
      case '/openapi/v2/project/projects?teamID=redirect':
        return res.writeHead(302, { location: '/must-not-follow' }).end()
      case '/openapi/v2/project/projects?teamID=declared':
        // No body: the client must reject on Content-Length alone.
        res.writeHead(200, { 'content-length': limit + 1 })
        return res.flushHeaders()
      case '/openapi/v2/project/projects?teamID=chunked':
        res.writeHead(200, { 'transfer-encoding': 'chunked' })
        res.write(Buffer.alloc(limit, ' '))
        return res.end('0')
      case '/openapi/v2/project/projects?teamID=pending':
        return res.write('{') // Keep the response open until the plugin unloads.
    }
    res.end(JSON.stringify({ data: [{ id: 'local', name: '回环项目' }] }))
  })
  t.after(async () => {
    unload()
    server.close()
    server.closeAllConnections()
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await rm(home, { recursive: true, force: true })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const baseUrl = `http://127.0.0.1:${server.address().port}`
  const webServer = {
    register({ path, handler }) {
      routes.set(path, handler)
      return () => routes.delete(path)
    },
  }
  apply({
    effect(fn) { disposers.push(fn()) },
    get(name) { if (name === 'webServer') return webServer },
    credentials: {
      async readRecord(key) {
        if (key === 'ones/api-key') return { kind: 'api-key', key: 'loopback-only' }
      },
    },
  }, { baseUrl, teamId: 'read', projectId: 'local', proxy: '' })

  async function projects(teamId) {
    const req = Readable.from([Buffer.from(JSON.stringify({ siteId: 'default', teamId }))])
    req.method = 'POST'
    const res = { setHeader() {}, end(data) { this.body = JSON.parse(data) } }
    await routes.get('/api/dsh-ones/site/projects')(req, res)
    return { status: res.statusCode, body: res.body }
  }

  const result = await projects('read')
  assert.equal(result.status, 200)
  assert.equal(result.body.projects[0].name, '回环项目')
  assert.deepEqual(calls, [['GET', '/openapi/v2/project/projects?teamID=read', 'Bearer loopback-only']])

  assert.equal((await projects('redirect')).status, 302)
  assert.equal(calls.length, 2, 'redirect target must not receive a request')

  for (const team of ['declared', 'chunked']) {
    assert.deepEqual(await projects(team), { status: 413, body: { error: '响应过大' } }, team)
  }

  const received = once(server, 'request', { signal: t.signal })
  const pending = projects('pending')
  const [req, res] = await received
  assert.equal(req.url, '/openapi/v2/project/projects?teamID=pending')
  const disconnected = once(res, 'close', { signal: t.signal })
  unload()
  assert.equal(routes.size, 0)
  assert.deepEqual(await pending, { status: 503, body: { error: 'ONES 插件已卸载' } })
  await disconnected
  assert.equal(res.writableEnded, false, 'client disconnected before the server ended its response')
})
