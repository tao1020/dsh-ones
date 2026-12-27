// DSH owns route registration, the credential store and OAuth loopback sockets.
// The native engine owns the protocol, validation, persistence and network I/O.
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { isDeepStrictEqual } from 'node:util'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const { Engine } = createRequire(import.meta.url)(`./ones-${process.platform}-${process.arch}.node`)
const routes = ['status', 'config', 'project', 'site/projects', 'track', 'remove-project', 'remove-site',
  'active', 'key', 'mcp/start', 'mcp/logout', 'meta', 'list', 'reference/search', 'aggregate', 'detail',
  'fields', 'transition', 'comment', 'image']
const prompt = [
  'ONES 工作项评估字段（dsh-ones）：',
  '- 接到新的 ONES 需求，评估完成后必须把结论回写到该工作项：Size（2Ws1AFC3，单选，必填）、计划交付日期（HCdVb4NJ，日期），以及 CloudPlan（Gi7UTy9M，多选，必填）。',
  '- 评估时必须先看该工作项的 CloudPlan 字段写明了哪些实例类型（例如 Starter / Essential / Premium，以字段实际选项为准）：里面写了哪些类型，本次就只支持哪些类型的实例；没写的类型不用支持，也不要顺带实现。',
  '- 可用 ONES 面板详情里的「评估字段」保存，或用 ONES MCP 的 update_issue / 面板同款 API Key 接口更新；改完回读确认。未写明的字段先不要编造。',
].join('\n')

const json = (value, status = 200) => ({ status, data: Buffer.from(JSON.stringify(value ?? null)), contentType: 'application/json; charset=utf-8' })
const error = (message, status = 0) => ({ status, data: Buffer.from(message), contentType: 'text/plain' })

export const inject = ['webServer', 'credentials']
export function apply(ctx, config) {
  return register(ctx, config)
}

// Tests supply a transport explicitly; neither configuration nor request bodies can select it.
export function register(ctx, config, transport) {
  const home = process.env.DSH_HOME?.trim() || '~/.dsh'
  const directory = home === '~' ? homedir() : /^~[\\/]/.test(home) ? join(homedir(), home.slice(2)) : resolve(home)
  const engine = new Engine(directory, config ?? {}, Boolean(transport))
  const listeners = new Map()
  let disposed = false
  function close(uri) {
    const entry = listeners.get(uri)
    if (!entry) return
    listeners.delete(uri)
    clearTimeout(entry.timer)
    entry.server.close()
  }
  async function listen() {
    if (listeners.size >= 8) throw new Error('Too many pending callbacks')
    let uri
    const server = createServer({ requestTimeout: 15000 }, async (req, res) => {
      const pending = listeners.get(uri)?.pending
      let url
      try { url = new URL(req.url, uri) } catch { res.writeHead(400).end(); return }
      if (req.method !== 'GET' || url.origin !== new URL(uri).origin || url.pathname !== '/callback' || !pending || url.searchParams.get('state') !== pending.state) {
        res.writeHead(400).end()
        return
      }
      close(uri)
      try {
        const result = await engine.dispatch('mcp/callback', json({ url: url.href, pending }).data, bridge)
        const value = JSON.parse(result.data)
        res.writeHead(result.status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
        res.end(result.status === 200 ? value : value.error)
      } catch { res.writeHead(500).end('授权未完成') }
    })
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
    if (disposed) { server.close(); throw new Error('Disposed') }
    server.unref()
    uri = `http://127.0.0.1:${server.address().port}/callback`
    listeners.set(uri, { server, timer: setTimeout(() => close(uri), 600000).unref() })
    return uri
  }
  async function bridge({ op, args }) {
    if (disposed) return error('ONES 插件已卸载', 503)
    try {
      switch (op) {
        case 'read': return json(await ctx.credentials.readRecord(args.key))
        case 'store': {
          if (args.record == null) await ctx.credentials.deleteRecord(args.key)
          else {
            let changed = false
            await ctx.credentials.modifyRecord(args.key, current => {
              if ('expected' in args && !isDeepStrictEqual(current, args.expected)) { changed = true; return current }
              return args.record
            })
            if (changed) return error('授权已更改，请重新打开面板', 409)
          }
          return json(null)
        }
        case 'listen': return json(await listen())
        case 'revoke':
          for (const [uri, entry] of listeners) if (entry.pending?.siteId === args.siteId) close(uri)
          return json(null)
        case 'authorize': listeners.get(args.redirectUri).pending = args.pending; return json(null)
        case 'close': close(args.redirectUri); return json(null)
        case 'http': {
          const res = await transport(args.url, { method: args.method, headers: args.headers, body: args.body ?? undefined })
          return { status: res.status, contentType: res.headers.get('content-type') ?? '', data: Buffer.from(await res.arrayBuffer()) }
        }
        default: return error('不支持的宿主操作')
      }
    } catch { return error('宿主操作失败：' + op) }
  }
  async function handle(name, req) {
    let raw
    if (name === 'image') {
      if (!['GET', 'HEAD'].includes(req.method)) return json({ error: 'method not allowed' }, 405)
      const q = new URL(req.url, 'http://localhost').searchParams
      raw = json({ issue: q.get('issue'), id: q.get('id'), connectionId: q.get('conn') ?? undefined, cacheScope: q.get('scope') ?? undefined }).data
    } else {
      if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405)
      const chunks = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        if (size > 1024 * 1024) return json({ error: '请求体过大' }, 413)
        chunks.push(chunk)
      }
      raw = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks)
    }
    return engine.dispatch(name, raw, bridge)
  }
  ctx.effect(() => {
    const disposers = routes.map(name => ctx.get('webServer').register({
      kind: 'exact', path: '/api/dsh-ones/' + name,
      async handler(req, res) {
        const reply = await handle(name, req).catch(() => json({ error: 'ONES 请求处理失败' }, 500))
        if (res.writableEnded || res.destroyed) return
        res.statusCode = reply.status
        res.setHeader('content-type', reply.contentType)
        res.setHeader('x-content-type-options', 'nosniff')
        res.setHeader('cache-control', name === 'image' && reply.status === 200 ? 'private, max-age=300' : 'no-store')
        res.setHeader('content-length', String(reply.data.length))
        res.end(req.method === 'HEAD' ? undefined : reply.data)
      },
    }))
    return () => {
      disposed = true
      engine.close()
      for (const uri of listeners.keys()) close(uri)
      for (const dispose of disposers) dispose()
    }
  })
  const systemPrompt = ctx.get('systemPrompt')
  if (systemPrompt?.section) ctx.effect(() => systemPrompt.section({
    name: 'dsh-ones:assess-fields', order: 500, text: prompt,
    retirement: 'The dsh-ones ONES assessment field instructions no longer apply.',
  }))
}
