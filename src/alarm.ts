import type { OpenCodeEvent, SessionInfo, SessionMessageInfo } from "@opencode/client"
import type { Notify } from "./macos"
import type { createDedupe } from "./dedupe"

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

export type AlarmOptions = { completionWhen: "blurred" | "always"; sound: boolean; subagents: boolean; previewLength: number }
export function options(input: Record<string, unknown>): AlarmOptions {
  return {
    completionWhen: input.completionWhen === "always" ? "always" : "blurred",
    sound: input.sound !== false, subagents: input.subagents !== false,
    previewLength: typeof input.previewLength === "number" && Number.isFinite(input.previewLength)
      ? Math.max(20, Math.min(240, Math.floor(input.previewLength))) : 120,
  }
}

type Dependencies = {
  session: (id: string) => Promise<SessionInfo | undefined>
  messages: (id: string) => Promise<SessionMessageInfo[]>
  focused: (id: string) => boolean
  dedupe: ReturnType<typeof createDedupe>
  notify: Notify
  signal: AbortSignal
}

export function createAlarm(input: Record<string, unknown>, deps: Dependencies) {
  const config = options(input)
  const labels = { done: "回复完成", permission: "需要权限", question: "需要你的输入", error: "执行出错" }
  async function send(kind: keyof typeof labels, sessionID: string | undefined, body: string, key: string, agent?: string, title?: string) {
    const session = sessionID ? await deps.session(sessionID) : undefined
    if (deps.signal.aborted) return
    if ((kind === "done" || kind === "error") && session?.parentID && !config.subagents) return
    await deps.dedupe.run(key, async () => {
      if (deps.signal.aborted) throw new Error("通知插件已卸载")
      if (kind === "done" && config.completionWhen === "blurred" && sessionID && deps.focused(sessionID)) return
      await deps.notify(plainText(`${labels[kind]} · ${title || session?.title || "OpenCode"}`, 80),
        plainText(body, config.previewLength), config.sound, deps.signal, { sessionID, agent: agent || session?.agent })
    })
  }
  return {
    async event(event: OpenCodeEvent) {
      if (deps.signal.aborted) return
      switch (event.type) {
        case "session.execution.succeeded": {
          const id = event.data.sessionID
          const messages = await deps.messages(id)
          const last = messages.findLast(message => message.type === "assistant")
          const body = last?.content.filter(part => part.type === "text").map(part => part.text).join(" ")
          // Stable message identity also covers repeated completion events after reload.
          await send("done", id, body || "AI 回复完成", `done:${id}:${last?.id || event.id}`, last?.agent)
          break
        }
        case "session.execution.failed":
          await send("error", event.data.sessionID, event.data.error.message || "本轮执行失败", `error:${event.id}`)
          break
        case "permission.asked": {
          const data = event.data
          const detail = typeof data.metadata?.command === "string" ? data.metadata.command : data.resources.join(", ")
          await send("permission", data.sessionID, detail ? `${data.action}: ${detail}` : `请求授权：${data.action}`, `permission:${data.sessionID}:${data.id}`)
          break
        }
        case "form.created": {
          const form = event.data.form
          await send("question", form.sessionID === "global" ? undefined : form.sessionID,
            form.title || "请回到 OpenCode 回答问题", `form:${form.id}`, undefined, form.title)
        }
      }
    },
    async test(sessionID?: string) {
      const session = sessionID ? await deps.session(sessionID) : undefined
      await deps.notify("OpenCode Alarm", "点击返回一个仍打开此会话的窗口；没有窗口则仅关闭通知。", config.sound, deps.signal,
        { sessionID, agent: session?.agent || "assistant" })
    },
  }
}
