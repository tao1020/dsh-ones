// This is the DSH / React adapter. Rust owns the state, actions and view tree.
window.__ModuleLoader__.load({
  id: 'dsh-ones',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const css = /*__CSS__*/
    const encoder = new TextEncoder()
    const decoder = new TextDecoder()
    let compiled
    function decodeModule(text) {
      if (Uint8Array.fromBase64) return Uint8Array.fromBase64(text)
      const raw = atob(text)
      const out = new Uint8Array(raw.length)
      for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i)
      return out
    }
    function instance() {
      // Avoid allocating Wasm memory in profiles that never open this panel.
      compiled ??= new WebAssembly.Module(decodeModule(/*__WASM__*/))
      let snapshot
      const bytes = (ptr, len) => new Uint8Array(api.memory.buffer, ptr, len)
      const read = (ptr, len) => decoder.decode(bytes(ptr, len))
      const { exports: api } = new WebAssembly.Instance(compiled, { browser: {
        clock: Date.now,
        local_day(ms) {
          const d = new Date(ms)
          return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate()
        },
        midnight(day, offset) {
          return new Date(Math.floor(day / 10000), Math.floor(day / 100) % 100 - 1, day % 100 + offset).getTime()
        },
        storage_len(ptr, len) {
          try {
            const value = window.localStorage?.getItem(read(ptr, len))
            snapshot = value && value.length <= 8388608 ? encoder.encode(value) : null
            if (snapshot?.length > 8388608) snapshot = null
            return snapshot?.length ?? 0
          } catch { return 0 } // storage disabled
        },
        storage_read(ptr, len) { bytes(ptr, len).set(snapshot); snapshot = null },
        storage_write(ptr, len, data, size) {
          try { window.localStorage?.setItem(read(ptr, len), read(data, size)) } catch { /* quota: keep live view */ }
        },
      } })
      return (action, payload = {}) => {
        const input = encoder.encode(JSON.stringify([action, payload]))
        bytes(api.reserve(input.length), input.length).set(input)
        return JSON.parse(read(api.dispatch(), api.size()))
      }
    }

    async function call(name, body, signal) {
      const url = new URL('api/dsh-ones/' + name, document.baseURI)
      const response = await fetch(url.href, { method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal })
      const data = await response.json()
      if (!response.ok) throw Object.assign(new Error(data?.error || 'HTTP ' + response.status), { status: response.status })
      return data
    }

    async function copy(text) {
      try { await navigator.clipboard.writeText(text); return true } catch { /* legacy browsers / blocked permission */ }
      const active = document.activeElement
      const input = document.createElement('textarea')
      try {
        input.value = text
        input.style.cssText = 'position:fixed;left:-9999px'
        document.body.appendChild(input)
        input.select()
        return document.execCommand('copy') === true
      } catch { return false } finally { input.remove(); active?.focus() }
    }

    function eventData(event) {
      const { type, target, key, shiftKey, repeat, nativeEvent, clientX: x, clientY: y } = event
      const rect = type === 'click' ? event.currentTarget.getBoundingClientRect() : null
      return { type, key, shiftKey, repeat, isComposing: nativeEvent.isComposing || nativeEvent.keyCode === 229,
        x, y, width: window.innerWidth, height: window.innerHeight, left: rect?.left, top: rect?.top, bottom: rect?.bottom,
        tagName: target.tagName, src: target.src, value: target.value, checked: target.checked }
    }
    function containFocus(event) {
      const dialog = event.currentTarget
      const controls = dialog.querySelectorAll('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href]')
      const first = controls[0], last = controls[controls.length - 1]
      if (!first || event.target === dialog || event.target === (event.shiftKey ? first : last)) {
        event.preventDefault()
        ;((event.shiftKey ? last : first) ?? dialog).focus()
      }
    }
    // Bind event descriptors, never evaluate code received from the server.
    function render(node, controller, root = false) {
      if (!Array.isArray(node)) return typeof node === 'object' ? null : node
      const [tag, props, children] = node
      if (tag === 'rows') return h(Rows, { ...props, controller })
      const attrs = { ...props }
      if (root) attrs.ref = controller.root
      if (attrs.href && !/^https?:\/\//i.test(attrs.href)) delete attrs.href
      for (const name in attrs) {
        if (!name.startsWith('on')) continue
        const action = attrs[name]
        attrs[name] = event => {
          if (name === 'onKeyDown') {
            if (action[0] === 'detail.key' && event.key === 'Tab') return containFocus(event)
            if (!['Escape', 'Enter', ' '].includes(event.key)) return
          }
          if (name === 'onSubmit') event.preventDefault()
          controller.send(action, eventData(event), event)
        }
      }
      return h(tag === 'fragment' ? React.Fragment : tag, attrs, ...children.map(c => render(c, controller)))
    }
    // A page is independent of the drawer, filters, progress and notification state.
    const Page = React.memo(function Page({ controller, group, start, revision }) {
      return controller.invoke(['rows', group, start, revision]).map(row => render(row, controller))
    })
    const Rows = React.memo(function Rows({ controller, revision, group, length, step, label }) {
      const [limit, setLimit] = React.useState(step)
      const more = React.useRef(null)
      React.useEffect(() => {
        if (!more.current || !window.IntersectionObserver) return
        const observer = new window.IntersectionObserver(entries => {
          if (entries.some(e => e.isIntersecting)) setLimit(limit + step)
        }, { rootMargin: '300px' })
        observer.observe(more.current)
        return () => observer.disconnect()
      }, [limit, length, step])
      const pages = []
      for (let start = 0; start < Math.min(limit, length); start += step) {
        pages.push(h(Page, { key: start, controller, group, start, revision }))
      }
      if (limit < length) pages.push(h('button', { ref: more, type: 'button', key: 'more', className: 'dso-btn',
        onClick: () => setLimit(limit + step) }, label))
      return pages
    })

    function createController(initialInfo, english, update) {
      const invoke = instance()
      const root = React.createRef()
      const jobs = new Map(), remembered = new Map()
      let state = invoke(['init'], { initialInfo, english })
      let disposed = false, focus
      function abort(slot) {
        const job = jobs.get(slot)
        if (job) { clearTimeout(job.timer); job.abort(); jobs.delete(slot) }
      }
      function schedule(effect) {
        const { slot, delay, name, body, then } = effect
        abort(slot)
        const job = new AbortController()
        jobs.set(slot, job)
        const run = async () => {
          let payload = {}
          if (effect.op === 'call') {
            try { payload.data = await call(name, body, job.signal) }
            catch (err) { payload = { error: err.message, status: err.status } }
          }
          if (jobs.get(slot) !== job || disposed) return
          jobs.delete(slot)
          send(then, payload)
        }
        if (delay) job.timer = setTimeout(run, delay)
        else void run()
      }
      function send(action, payload, event) {
        if (disposed) return
        state = invoke(action, payload)
        update()
        const effects = state.effects
        delete state.effects
        for (const fx of effects) {
          switch (fx.op) {
            case 'abort': abort(fx.slot); break
            case 'call': case 'timer': schedule(fx); break
            case 'confirm': if (window.confirm(fx.text)) send(fx.then); break
            case 'prevent': event?.preventDefault(); break
            case 'stop': event?.stopPropagation(); event?.preventDefault(); break
            case 'open': if (/^https?:\/\//i.test(fx.url)) window.open(fx.url, '_blank', 'noopener,noreferrer'); break
            case 'copy': void copy(fx.text).then(ok => send(fx.then, { ok })); break
            case 'remember': remembered.set(fx.id, event?.currentTarget || document.activeElement); break
            case 'focus': focus = () => root.current?.querySelector(fx.selector)?.focus(); break
            case 'restore': focus = () => { remembered.get(fx.id)?.focus(); remembered.delete(fx.id) }; break
          }
        }
      }
      function mount() {
        disposed = false
        const refresh = () => { if (state.settings && document.visibilityState !== 'hidden') send(['settings.focus']) }
        const escape = event => { if (state.menu && event.key === 'Escape') send(['menu', 'close']) }
        window.addEventListener('focus', refresh)
        window.addEventListener('keydown', escape)
        document.addEventListener('visibilitychange', refresh)
        send(['mount'])
        return () => {
          disposed = true
          for (const slot of jobs.keys()) abort(slot)
          window.removeEventListener('focus', refresh)
          window.removeEventListener('keydown', escape)
          document.removeEventListener('visibilitychange', refresh)
          remembered.clear()
        }
      }
      return { invoke, send, root, mount, view: () => state.view, commit() { const fn = focus; focus = null; fn?.() } }
    }

    function Panel({ initialInfo, english }) {
      const [, update] = React.useReducer(x => x + 1, 0)
      const [controller] = React.useState(() => createController(initialInfo, english, update))
      React.useEffect(controller.mount, [controller])
      React.useEffect(controller.commit)
      return h(React.Fragment, null, h('style', null, css), render(controller.view(), controller, true))
    }

    function OnesIcon() {
      return h(
        'svg',
        { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': 'true' },
        h('rect', { x: 3.2, y: 4.2, width: 17.6, height: 15.6, rx: 4.2, stroke: 'currentColor', strokeWidth: 1.7 }),
        h('path', { d: 'M7.6 9.4h5.2M7.6 12.4h8.8M7.6 15.4h6', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' }),
        h('circle', { cx: 17.4, cy: 9.4, r: 1.5, fill: 'currentColor' }),
      )
    }

    function source(english) {
      const name = 'ONES 工作项'
      let invoke
      function request(op, data) { invoke ??= instance(); return invoke(['mention', op], { ...data, english }) }
      function parse(ref) {
        const result = request('parse', { item: JSON.parse(ref) })
        if (result.error) throw new Error(result.error)
        return result
      }
      return {
        trigger: '@', name, order: 40,
        async candidates(_, { query, quoted, signal }) {
          if (quoted || signal.aborted) return []
          const body = request('query', { query })
          if (!body) return []
          await new Promise(resolve => setTimeout(resolve, 200))
          if (signal.aborted) return []
          try {
            const { items } = await call('reference/search', body, AbortSignal.any([signal, AbortSignal.timeout(8000)]))
            if (signal.aborted) return []
            return request('rows', { ...body, items }).map(({ index, ...row }) =>
              index == null ? row : { ...row, value: JSON.stringify(items[index]) })
          } catch { return signal.aborted ? [] : request('rows', { failed: true }) }
        },
        onPick({ candidate: { name: label, value: ref } }) {
          if (ref) return { insert: { source: name, ref, label, clipboardText: parse(ref).url } }
        },
        codec: {
          clipboardText: ref => parse(ref).url,
          async serialize(ref, signal) { signal.throwIfAborted(); return parse(ref).text },
        },
      }
    }

    function apply(ctx) {
      const locale = ctx.get?.('locale')
      const english = /^en/i.test(locale?.getLocale?.() ?? locale?.locale ?? navigator.language)
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist', id: 'dsh-ones', order: 31, label: () => 'ONES',
      }, OnesIcon))
      ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'dsh-ones' }, props => h(Panel, { ...props, english })))
      ctx.inject?.(['inputTriggers'], scope => {
        const triggers = scope.inputTriggers ?? scope.get?.('inputTriggers')
        if (triggers?.registerSource) scope.effect(() => triggers.registerSource(source(english)), 'dsh-ones: @ work items')
      })
    }
    return { apply, inject: ['slots'] }
  },
})
