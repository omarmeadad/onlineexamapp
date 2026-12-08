/** Small reconnecting WebSocket client for /api/live. */
export type LiveMessage = { type: string; [k: string]: any }

export function openLive(query: Record<string, string>, onMessage: (m: LiveMessage) => void) {
  let ws: WebSocket | null = null
  let closed = false
  let retry = 1000
  const queue: string[] = []

  const connect = () => {
    const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/live?${new URLSearchParams(query)}`
    ws = new WebSocket(url)
    ws.onopen = () => {
      retry = 1000
      while (queue.length) ws!.send(queue.shift()!)
    }
    ws.onmessage = (e) => {
      try {
        onMessage(JSON.parse(e.data))
      } catch {
        /* ignore malformed */
      }
    }
    ws.onclose = () => {
      if (closed) return
      onMessage({ type: "disconnected" })
      setTimeout(connect, retry)
      retry = Math.min(retry * 2, 10_000)
    }
  }
  connect()

  return {
    send(msg: LiveMessage) {
      const data = JSON.stringify(msg)
      if (ws?.readyState === WebSocket.OPEN) ws.send(data)
      else queue.push(data)
    },
    close() {
      closed = true
      ws?.close()
    },
  }
}

export type Live = ReturnType<typeof openLive>
