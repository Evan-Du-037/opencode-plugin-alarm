import { randomBytes } from "node:crypto"
import type { Context } from "@opencode/plugin/tui/context"
import { Alarm, protocol } from "./rpc"
import { supported, unsupportedMessage } from "./version"
import { describe, warn } from "./log"

const heartbeat = 2_000
// A request that never settles must not block the heartbeat forever.
const stale = 10_000

export async function setupTui(context: Context) {
  const controller = new AbortController()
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
    return { current, focused }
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
