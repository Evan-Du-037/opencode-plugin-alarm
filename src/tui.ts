import type { Context } from "@opencode/plugin/tui/context"
import { Alarm } from "./rpc"
import { captureTerminal, activateTerminal } from "./activate"
import { createWindowBridge, type Destination } from "./windows"

// TUI clients only register reachable windows. They never send event notifications.
export async function setupTui(context: Context, activate = activateTerminal) {
  const controller = new AbortController()
  const terminal = captureTerminal(process.cwd())
  const api = context.client.rpc(Alarm)
  const location = context.location ?? context.data.location.default()
  let focused = false
  let stopped = false
  let heartbeat: Promise<void> | undefined
  function snapshot() {
    const route = context.ui.router.current()
    const current = route.type === "session" ? route.sessionID : undefined
    const roots = new Set(context.ui.tabs.list().map(tab => tab.sessionID))
    if (current) roots.add(context.data.session.root(current))
    return { roots: [...roots].slice(0, 256), current, focused }
  }
  function report(error: unknown) {
    if (stopped) return
    context.ui.toast.show({ title: "OpenCode 通知插件", message: error instanceof Error ? error.message.slice(0, 220) : "请重新安装插件并重载 OpenCode 服务端配置。", variant: "warning" })
  }
  const bridge = await createWindowBridge(async ({ sessionID, rootID }: Destination) => {
    // The window may have closed this tab since its last heartbeat.
    if (stopped || !snapshot().roots.includes(rootID)) return false
    if (context.ui.tabs.enabled()) context.ui.tabs.focus(rootID)
    context.ui.router.navigate({ type: "session", sessionID })
    // Acknowledge selection immediately; never wait for macOS automation permissions.
    void terminal.then(activate).catch(report)
    return true
  })
  function publish() {
    if (stopped) return Promise.resolve()
    return heartbeat ??= (async () => {
      const accepted = await api.presence({ id: bridge.id, socket: bridge.socket, token: bridge.token, ...snapshot() },
        { location, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(3000)]) })
      if (!accepted) throw new Error("窗口登记失败：此插件需要连接本机 macOS OpenCode 服务器")
    })().finally(() => { heartbeat = undefined })
  }
  const onFocus = () => { focused = true; void publish().catch(() => {}) }
  const onBlur = () => { focused = false; void publish().catch(() => {}) }
  context.renderer.on("focus", onFocus)
  context.renderer.on("blur", onBlur)
  const timer = setInterval(() => { void publish().catch(() => {}) }, 2000)
  timer.unref()
  void publish().catch(() => {})
  context.keymap.layer(() => ({ mode: "global", commands: [{
    id: "opencode.alarm.test", title: "测试系统通知", group: "OpenCode Alarm", palette: true,
    slash: { name: "alarm-test" },
    run: async () => {
      try {
        await publish()
        await api.test({ sessionID: snapshot().current }, { location, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(35_000)]) })
        context.ui.toast.show({ title: "通知已发送", message: "点击返回一个仍打开此会话的窗口；没有窗口则仅关闭通知。", variant: "success" })
      } catch (error) { report(error) }
    },
  }] }))
  return async () => {
    stopped = true
    clearInterval(timer)
    controller.abort()
    context.renderer.off("focus", onFocus)
    context.renderer.off("blur", onBlur)
    await heartbeat?.catch(() => {})
    await api.forget(bridge.id, { location, signal: AbortSignal.timeout(1000) }).catch(() => {})
    await bridge.dispose()
  }
}
