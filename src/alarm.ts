import type { Context, AttentionSoundName } from "@opencode/plugin/tui/context"
import { createDesktop, type Notify, type NoticeTarget } from "./macos"

type Kind = "done" | "permission" | "question" | "error"
type Options = {
  backend: "macos" | "terminal"
  completionWhen: "blurred" | "always"
  scope: "tabs" | "all"
  sound: boolean
  subagents: boolean
  previewLength: number
}

export function options(input: Record<string, unknown>): Options {
  return {
    backend: input.backend === "terminal" || process.platform !== "darwin" ? "terminal" : "macos",
    completionWhen: input.completionWhen === "always" ? "always" : "blurred",
    scope: input.scope === "all" ? "all" : "tabs",
    sound: input.sound !== false,
    subagents: input.subagents !== false,
    previewLength: typeof input.previewLength === "number" && Number.isFinite(input.previewLength)
      ? Math.max(20, Math.min(240, Math.floor(input.previewLength))) : 120,
  }
}

export function plainText(text: string, limit = 120): string {
  const clean = text
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/```[\s\S]*?```/g, "[代码]")
    .replace(/!?(\[([^\]]+)\])\([^)]+\)/g, "$2")
    .replace(/[*`_~#]/g, "")
    .replace(/[\x00-\x1f\x7f-\x9f]/g, " ")
    .replace(/\s+/g, " ").trim()
  const chars = Array.from(clean)
  return chars.length > limit ? chars.slice(0, limit).join("") + "…" : clean
}

// Bound state even for a terminal left open for weeks.
function remember(set: Set<string>, key: string): boolean {
  if (set.has(key)) return false
  set.add(key)
  if (set.size > 2048) set.delete(set.values().next().value!)
  return true
}

export function setupAlarm(context: Context, mac?: Notify) {
  const config = options(context.options)
  const desktop = mac ? { notify: mac, dispose: async () => {} } : createDesktop(context)
  const controller = new AbortController()
  const seen = new Set<string>()
  const terminal = new Set<string>()
  let focused: boolean | undefined
  let warned = false
  const onFocus = () => { focused = true }
  const onBlur = () => { focused = false }
  context.renderer.on("focus", onFocus)
  context.renderer.on("blur", onBlur)

  function report(error?: unknown) {
    if (controller.signal.aborted || warned) return
    warned = true
    context.ui.toast.show({ title: "OpenCode 通知未发送", message: error instanceof Error ? error.message.slice(0, 300) : "请运行 /alarm-test 检查通知组件。", variant: "warning" })
  }

  async function send(kind: Kind, title: string, message: string, test = false, target?: NoticeTarget) {
    if (controller.signal.aborted) return
    const when = kind === "done" && !test ? config.completionWhen : "always"
    // Unknown focus must not silently lose the alert.
    if (when === "blurred" && focused === true) return
    try {
      if (config.backend === "macos") {
        await desktop.notify(plainText(title, 80), plainText(message, config.previewLength), config.sound, controller.signal, target)
      } else {
        const result = await context.attention.notify({
          title: plainText(title, 80), message: plainText(message, config.previewLength),
          notification: { when: "always" },
          sound: config.sound ? { name: kind satisfies AttentionSoundName, when: "always" } : false,
        })
        if (!result.notification) { report(); return false }
      }
      return true
    } catch (error) { report(error); return false }
  }

  async function sessionInfo(sessionID: string) {
    const cached = context.data.session.get(sessionID)
    if (cached) return cached
    try {
      const response = await context.client.session.get({ sessionID }, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(3000)]),
      })
      return response
    } catch { return undefined }
  }

  async function notifySession(kind: Kind, sessionID: string | undefined, message: string, title?: string, agent?: string) {
    const session = sessionID ? await sessionInfo(sessionID) : undefined
    if (controller.signal.aborted) return
    if ((kind === "done" || kind === "error") && session?.parentID && !config.subagents) return
    if (sessionID && sessionID !== "global" && config.scope === "tabs") {
      const route = context.ui.router.current()
      const roots = new Set(context.ui.tabs.list().map(tab => tab.sessionID))
      if (route.type === "session") roots.add(context.data.session.root(route.sessionID))
      let root = sessionID
      let current = session
      const visited = new Set<string>()
      while (current?.parentID && !visited.has(current.parentID)) {
        root = current.parentID
        visited.add(root)
        current = await sessionInfo(root)
      }
      if (!roots.has(root)) return
    }
    if (controller.signal.aborted) return
    const labels: Record<Kind, string> = { done: "回复完成", permission: "需要权限", question: "需要你的输入", error: "执行出错" }
    const name = title || session?.title || "OpenCode"
    await send(kind, `${labels[kind]} · ${name}`, message, false, { sessionID: sessionID === "global" ? undefined : sessionID, agent: agent || session?.agent })
  }

  function dispatch(kind: Kind, sessionID: string | undefined, message: string, title?: string, agent?: string) {
    void notifySession(kind, sessionID, message, title, agent).catch(report)
  }

  const off = [
    context.data.on("session.execution.started", event => { terminal.delete(event.data.sessionID) }),
    context.data.on("session.execution.succeeded", event => {
      const id = event.data.sessionID
      if (!remember(seen, event.id) || !remember(terminal, id)) return
      const messages = context.data.session.message.list(id)
      const last = messages.findLast(message => message.type === "assistant")
      const text = last?.content.filter(part => part.type === "text").map(part => part.text).join(" ")
      dispatch("done", id, text || "AI 回复完成", undefined, last?.agent)
    }),
    context.data.on("session.execution.failed", event => {
      if (!remember(seen, event.id) || !remember(terminal, event.data.sessionID)) return
      dispatch("error", event.data.sessionID, event.data.error.message || "本轮执行失败")
      context.ui.toast.show({ sessionID: event.data.sessionID, title: "执行出错", message: event.data.error.message, variant: "error" })
    }),
    context.data.on("session.execution.interrupted", event => { remember(terminal, event.data.sessionID) }),
    context.data.on("permission.asked", event => {
      const data = event.data
      if (!remember(seen, `permission:${data.sessionID}:${data.id}`)) return
      const command = data.metadata?.command
      const detail = typeof command === "string" ? command : data.resources.join(", ")
      dispatch("permission", data.sessionID, detail ? `${data.action}: ${detail}` : `请求授权：${data.action}`)
    }),
    context.data.on("form.created", event => {
      const form = event.data.form
      if (!remember(seen, `form:${form.id}`)) return
      dispatch("question", form.sessionID, form.title || "请回到 OpenCode 回答问题", form.title)
    }),
  ]

  context.keymap.layer(() => ({ mode: "global", commands: [{
    id: "opencode.alarm.test", title: "测试系统通知", group: "OpenCode Alarm", palette: true,
    slash: { name: "alarm-test" },
    run: async () => {
      warned = false
      const route = context.ui.router.current()
      const sessionID = route.type === "session" ? route.sessionID : undefined
      const agent = sessionID ? context.data.session.get(sessionID)?.agent : "assistant"
      const sent = await send("permission", "OpenCode Alarm", "点击这条通知，返回当前 OpenCode 聊天。", true, { sessionID, agent })
      if (sent) context.ui.toast.show({ title: "通知已发送", message: "请点击系统通知验证回跳。", variant: "success" })
    },
  }] }))

  return () => {
    controller.abort()
    off.forEach(stop => stop())
    context.renderer.off("focus", onFocus)
    context.renderer.off("blur", onBlur)
    seen.clear()
    terminal.clear()
    return desktop.dispose()
  }
}
