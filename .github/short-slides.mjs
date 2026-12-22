// Makes the app's page play what is published with short slides, on this emulator only: the page's
// own requests are answered with a changed copy, so nothing is published.
const [page] = await (await fetch('http://localhost:9222/json')).json()
const socket = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((resolve) => (socket.onopen = resolve))
const expression = process.argv[2] === 'reload' ? 'setTimeout(() => location.reload(), 100)' : `(() => {
  const real = window.fetch
  window.fetch = async (...args) => {
    const response = await real(...args)
    if (!String(args[0]?.url ?? args[0]).includes('/tv_screen')) return response
    const change = (row) => {
      if (row.updated_at) row.updated_at = 'short'
      if (row.config) {
        const on = row.config.posters.filter((p) => p.enabled)
        row.config.settings = { ...row.config.settings, seconds: 5, showNights: false }
        row.config.cover = null
        row.config.posters = [...on.filter((p) => p.kind === 'video').map((p) => ({ ...p, seconds: 9, from: null })),
          ...on.filter((p) => p.kind !== 'video').slice(0, 2)]
      }
      return row
    }
    const body = await response.json()
    return new Response(JSON.stringify(Array.isArray(body) ? body.map(change) : change(body)), { status: response.status, headers: { 'content-type': 'application/json' } })
  }
  return 'ok'
})()`
socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression } }))
console.log(await new Promise((resolve) => (socket.onmessage = (event) => resolve(event.data))))
socket.close()
