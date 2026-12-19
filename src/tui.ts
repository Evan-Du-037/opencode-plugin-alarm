import { randomBytes } from "node:crypto"
import type { Context } from "@opencode/plugin/tui/context"
import { Alarm, protocol } from "./rpc"
import { captureTerminal, activateTerminal } from "./activate"
import { supported, unsupportedMessage } from "./version"
import { describe, warn } from "./log"

const heartbeat = 2_000
// A request that never settles must not block the heartbeat forever.
const stale = 10_000

export async function setupTui(context: Context, activate = activateTerminal) {
  const controller = new AbortController()
  const terminal = captureTerminal(process.cwd())
  const api = context.client.rpc(Alarm)
  // The RPC query only takes a directory; the host's location object carries more than that.
  const location = context.location ? { directory: context.location.directory } : context.data.location.default()
  const id = randomBytes(16).toString("hex")
  const reported = new Set<string>()
  let focused = false
  let stopped = false
  let registered = false
  let busySince = 0
  let timer: ReturnType<typeof setInterval> | undefined

  function pause(ms: number) {
    return new Promise<void>(resolve => {
      const pending = setTimeout(resolve, ms)
      controller.signal.addEventListener("abort", () => { clearTimeout(pending); resolve() }, { once: true })
    })
  }

  // Show a problem once per distinct message: a toast for the user, a line for the log.
  function report(error: unknown) {
    const message = describe(error)
    if (stopped || reported.has(message)) return
    reported.add(message)
    warn(message)
    context.ui.toast.show({ title: "OpenCode 通知插件", message: message.slice(0, 220), variant: "warning" })
  }

  // The server half may still be loading, the location may be shutting down, or the
  // connection may be down. None of that is worth interrupting the user.
  function transient(error: unknown): boolean {
    if (error instanceof TypeError) return true
    if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) return true
    return (error as { type?: unknown } | null)?.type === "rpc.unavailable"
  }

  function snapshot() {
    const route = context.ui.router.current()
    const current = route.type === "session" ? route.sessionID : undefined
    const roots = new Set(context.ui.tabs.list().map(tab => tab.sessionID))
    if (current) {
      // A child session (a subagent) is shown inside its root session's tab.
      let root: unknown
      try { root = context.data.session.root(current) } catch { root = undefined }
      roots.add(typeof root === "string" ? root : current)
    }
    return { roots: [...roots].slice(0, 256), current, focused }
  }

  async function publish() {
    if (stopped) return
    const accepted = await api.presence({ id, ...snapshot() }, { location, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(3000)]) })
    if (!accepted) throw new Error("窗口登记被拒绝：此插件需要连接本机 macOS OpenCode 服务器")
  }

  function beat() {
    if (stopped || (busySince && Date.now() - busySince < stale)) return
    busySince = Date.now()
    void publish()
      .catch(error => { if (!transient(error)) report(error) })
      .finally(() => { busySince = 0 })
  }

  // Confirm the server half speaks this protocol before registering anything.
  async function handshake(): Promise<boolean> {
    for (let attempt = 0; !stopped; attempt++) {
      try {
        const info = await api.info({}, { location, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(3000)]) })
        const remote = (info as { protocol?: unknown } | null)?.protocol
        if (remote !== protocol) throw new Error(`服务端插件与终端插件版本不一致（服务端协议 ${String(remote)}，终端协议 ${protocol}），请重新打开所有 OpenCode 窗口`)
        return true
      } catch (error) {
        if (!transient(error)) { report(error); return false }
        if (attempt >= 10) { report(new Error("服务端通知插件 10 秒内没有响应，请确认 OpenCode 服务端已加载它")); return false }
        await pause(1000)
      }
    }
    return false
  }

  // A clicked notification is broadcast to every window. Each one checks whether it holds
  // the session and asks the server to let it take the click; only the first claim wins.
  async function take(request: { requestID: string; sessionID: string; rootID: string }) {
    if (stopped || !snapshot().roots.includes(request.rootID)) return
    const won = await api.claim({ requestID: request.requestID, id }, { location, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(2000)]) })
    if (!won || stopped) return
    if (context.ui.tabs.enabled()) context.ui.tabs.focus(request.rootID)
    context.ui.router.navigate({ type: "session", sessionID: request.sessionID })
    // Acknowledge immediately; never wait for macOS automation permissions.
    void terminal.then(activate).catch(report)
  }

  async function listen() {
    while (!stopped) {
      try {
        for await (const event of api.events.subscribe("activate", { signal: controller.signal })) {
          const data = event.data as Record<string, unknown> | undefined
          if (typeof data?.requestID !== "string" || typeof data.sessionID !== "string" || typeof data.rootID !== "string") continue
          void take({ requestID: data.requestID, sessionID: data.sessionID, rootID: data.rootID })
            .catch(error => { if (!transient(error)) report(error) })
        }
      } catch (error) {
        if (!stopped && !transient(error)) report(error)
      }
      // The shared event stream ended (server restart or reconnect). Subscribe again.
      await pause(1000)
    }
  }

  const onFocus = () => { focused = true; beat() }
  const onBlur = () => { focused = false; beat() }

  // Startup never blocks the window: the handshake may have to wait for the server half.
  void (async () => {
    if (!supported(context.app.version)) report(unsupportedMessage(context.app.version))
    if (!(await handshake()) || stopped) return
    registered = true
    context.renderer.on("focus", onFocus)
    context.renderer.on("blur", onBlur)
    timer = setInterval(beat, heartbeat)
    timer.unref()
    void listen()
    beat()
  })()

  return async () => {
    stopped = true
    clearInterval(timer)
    controller.abort()
    context.renderer.off("focus", onFocus)
    context.renderer.off("blur", onBlur)
    if (registered) await api.forget({ id }, { location, signal: AbortSignal.timeout(1000) }).catch(() => {})
  }
}
