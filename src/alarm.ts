import type { OpenCodeEvent, SessionInfo, SessionMessageInfo } from "@opencode/client"
import type { Notify } from "./macos"
import type { createDedupe } from "./dedupe"

// A table row split into trimmed cells. Escaped pipes stay inside their cell, and the
// empty ends left by the outer pipes are dropped.
function cells(line: string): string[] {
  const parts = line.trim().split(/(?<!\\)\|/)
  if (parts.length > 1 && parts[0].trim() === "") parts.shift()
  if (parts.length > 1 && parts[parts.length - 1].trim() === "") parts.pop()
  return parts.map(cell => cell.trim().replace(/\\\|/g, "|"))
}

// Only a delimiter row made of pipes, dashes and colons, so a horizontal rule or a line
// that merely mentions a pipe is never mistaken for a table.
function divider(line: string): boolean {
  return line.includes("|") && line.includes("-") && /^[\s:|-]+$/.test(line)
}

/**
 * Rewrites every markdown table as one line of "："-joined pairs, groups separated by " · ".
 * A notification has no room for pipes and dashes, and a single line keeps a table
 * readable where the raw source would not be.
 *
 * A two-column table is already a list of pairs, so every row, headers included, becomes
 * one pair: "项目：结果 · 构建：通过". A wider table would be unreadable that way, so each
 * cell is paired with its own header instead: "左：a；中：b；右：c".
 */
function flattenTables(text: string): string {
  const lines = text.split("\n")
  const out: string[] = []
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].includes("|") || !divider(lines[i + 1] ?? "")) { out.push(lines[i]); continue }
    const headers = cells(lines[i])
    const rows: string[][] = []
    while (i + 2 + rows.length < lines.length) {
      const line = lines[i + 2 + rows.length]
      if (!line.includes("|") || line.trim() === "") break
      rows.push(cells(line))
    }
    i += rows.length + 1
    const pairs = [headers, ...rows].every(row => row.length === 2)
    const groups = (pairs ? [headers, ...rows].map(row => row.filter(Boolean).join("：")) : rows.map(row => row
      .map((value, index) => value === "" ? "" : headers[index] ? `${headers[index]}：${value}` : value)
      .filter(Boolean).join("；")))
      .filter(Boolean)
    // A wider table without body rows carries no pairs to show.
    out.push(groups.length ? groups.join(" · ") : "[表格]")
  }
  return out.join("\n")
}

export function plainText(text: string, limit = 120): string {
  const clean = flattenTables(text
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/```[\s\S]*?```/g, "[代码]"))
    .replace(/!?(\[([^\]]+)\])\([^)]+\)/g, "$2")
    .replace(/[*`_~#]/g, "")
    .replace(/[\x00-\x1f\x7f-\x9f]/g, " ")
    .replace(/\s+/g, " ").trim()
  const chars = Array.from(clean)
  return chars.length > limit ? chars.slice(0, limit).join("") + "…" : clean
}

export type AlarmOptions = { completionWhen: "blurred" | "always"; sound: boolean; previewLength: number }
export function options(input: Record<string, unknown>): AlarmOptions {
  return {
    completionWhen: input.completionWhen === "always" ? "always" : "blurred",
    sound: input.sound !== false,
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
  async function send(kind: keyof typeof labels, sessionID: string | undefined, body: string, key: string, extra: { agent?: string; title?: string; label?: string } = {}) {
    const session = sessionID ? await deps.session(sessionID) : undefined
    if (deps.signal.aborted) return
    // Only the main agent's own completion or failure is worth a popup. A subagent
    // finishing is noise: its result is already on its way back to the main agent.
    // Permission requests and questions from a subagent still notify, because they block.
    if ((kind === "done" || kind === "error") && session?.parentID) return
    await deps.dedupe.run(key, async () => {
      if (deps.signal.aborted) throw new Error("通知插件已卸载")
      if (kind === "done" && config.completionWhen === "blurred" && sessionID && deps.focused(sessionID)) return
      await deps.notify(plainText(`${extra.label || labels[kind]} · ${extra.title || session?.title || "OpenCode"}`, 80),
        plainText(body, config.previewLength), config.sound, deps.signal, { agent: extra.agent || session?.agent })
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
          // The preview is the opening of the final text segment only. Joining every segment
          // would show the start of the earliest one, which is stale progress chatter.
          const body = last?.content.findLast(part => part.type === "text")?.text
          // Stable message identity also covers repeated completion events after reload.
          await send("done", id, body || "AI 回复完成", `done:${id}:${last?.id || event.id}`, { agent: last?.agent })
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
          const sessionID = form.sessionID === "global" ? undefined : form.sessionID
          // The question tool asks through a form titled "Questions": every field carries one
          // question in its description and the choices in its options. The preview shows the
          // first question only and never the choices, and the title says when there are more.
          if (form.metadata?.kind === "question") {
            const first = form.fields.find(field => field.description?.trim())?.description
            await send("question", sessionID, first || "请回到 OpenCode 回答问题", `form:${form.id}`,
              { label: form.fields.length > 1 ? "提出多个问题" : "提出问题" })
            break
          }
          await send("question", sessionID, form.title || "请回到 OpenCode 回答问题", `form:${form.id}`, { title: form.title })
        }
      }
    },
  }
}
