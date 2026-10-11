import { test, expect } from "bun:test"
import { EventEmitter } from "node:events"
import type { Context } from "@opencode/plugin/tui/context"
import type { OpenCodeEvent, SessionInfo } from "@opencode/client"
import { setupAlarm, plainText } from "../src/alarm"

function harness(options = {}, fail = false) {
  const emitter = new EventEmitter()
  const renderer = new EventEmitter()
  const notices: Array<{ title: string; message: string }> = []
  const toasts: unknown[] = []
  const sessions = new Map<string, Partial<SessionInfo>>([
    ["a", { id: "a", title: "测试会话" }], ["b", { id: "b", title: "其他会话" }],
    ["child", { id: "child", title: "子任务", parentID: "a" }],
  ])
  let command: () => Promise<void>
  const context = {
    options, renderer,
    client: { session: { get: async ({ sessionID }: { sessionID: string }) => sessions.get(sessionID) } },
    data: {
      on: (name: string, fn: (event: OpenCodeEvent) => void) => { emitter.on(name, fn); return () => emitter.off(name, fn) },
      session: {
        get: (id: string) => sessions.get(id), root: (id: string) => sessions.get(id)?.parentID || id,
        message: { list: () => [{ type: "assistant", content: [{ type: "reasoning", text: "不可展示的思考" }, { type: "text", text: "**完成** [结果](https://example.com)" }] }] },
      },
    },
    ui: { router: { current: () => ({ type: "session", sessionID: "a" }) }, tabs: { list: () => [] }, toast: { show: (value: unknown) => toasts.push(value) } },
    keymap: { layer: (factory: () => { commands: Array<{ run: () => Promise<void> }> }) => { command = factory().commands[0].run } },
    attention: { notify: async (n: { title: string; message: string }) => { notices.push(n); return { notification: true } } },
  } as unknown as Context
  const dispose = setupAlarm(context, async (title, message) => { if (fail) throw new Error("notification failed"); notices.push({ title, message }) })
  let sequence = 0
  async function emit(type: OpenCodeEvent["type"], data: unknown, id = String(++sequence)) {
    emitter.emit(type, { type, data, id, created: Date.now() })
    await new Promise(resolve => setTimeout(resolve, 0))
  }
  const permission = (id: string, sessionID = "a") => emit("permission.asked", { id, sessionID, action: "shell", resources: ["pwd"], metadata: {} })
  return { emit, permission, notices, toasts, sessions, renderer, emitter, dispose, command: () => command() }
}

test("v2 completion renders text, never reasoning; duplicate terminal events notify once", async () => {
  const h = harness()
  await h.emit("session.execution.succeeded", { sessionID: "a" }, "same-event")
  await h.emit("session.execution.succeeded", { sessionID: "a" }, "same-event")
  await h.emit("session.execution.succeeded", { sessionID: "a" })
  expect(h.notices).toEqual([{ title: "回复完成 · 测试会话", message: "完成 结果" }])
  await h.emit("session.execution.started", { sessionID: "a" })
  await h.emit("session.execution.succeeded", { sessionID: "a" })
  expect(h.notices).toHaveLength(2)
  h.dispose()
})

test("permissions are immediate, independently deduped, and never suppressed by completion", async () => {
  const h = harness()
  await h.emit("session.execution.succeeded", { sessionID: "a" })
  await h.permission("p1")
  await h.permission("p1")
  await h.permission("p2")
  expect(h.notices).toHaveLength(3)
  expect(h.notices[1].message).toBe("shell: pwd")
  h.dispose()
})

test("focus suppresses only completion; unknown focus does not lose notifications", async () => {
  const h = harness()
  h.renderer.emit("focus")
  await h.emit("session.execution.succeeded", { sessionID: "a" })
  await h.permission("p")
  expect(h.notices).toHaveLength(1)
  h.renderer.emit("blur")
  await h.emit("session.execution.started", { sessionID: "a" })
  await h.emit("session.execution.succeeded", { sessionID: "a" })
  expect(h.notices).toHaveLength(2)
  h.dispose()
})

test("child completions and unrelated windows are quiet; child permissions still notify", async () => {
  const h = harness({ subagents: false })
  await h.emit("session.execution.succeeded", { sessionID: "child" })
  await h.emit("session.execution.succeeded", { sessionID: "b" })
  await h.permission("p", "child")
  expect(h.notices).toHaveLength(1)
  expect(h.notices[0].title).toContain("需要权限")
  h.dispose()
})

test("interruption does not claim success; failures do not produce a second completion", async () => {
  const h = harness()
  await h.emit("session.execution.interrupted", { sessionID: "a" })
  await h.emit("session.execution.succeeded", { sessionID: "a" })
  expect(h.notices).toHaveLength(0)
  await h.emit("session.execution.started", { sessionID: "a" })
  await h.emit("session.execution.failed", { sessionID: "a", error: { message: "测试错误" } })
  await h.emit("session.execution.succeeded", { sessionID: "a" })
  expect(h.notices).toEqual([{ title: "执行出错 · 测试会话", message: "测试错误" }])
  h.dispose()
})

test("forms including global forms notify once", async () => {
  const h = harness()
  const form = { id: "f1", sessionID: "a", title: "选择方案", fields: [] }
  await h.emit("form.created", { form })
  await h.emit("form.created", { form })
  await h.emit("form.created", { form: { ...form, id: "f2", sessionID: "global" } })
  expect(h.notices).toHaveLength(2)
  h.dispose()
})

test("notification failure is contained and cleanup removes all listeners", async () => {
  const h = harness({}, true)
  await h.permission("p1")
  await h.permission("p2")
  expect(h.toasts).toHaveLength(1)
  h.dispose()
  expect(h.emitter.eventNames()).toHaveLength(0)
  expect(h.renderer.eventNames()).toHaveLength(0)
  await h.permission("p3")
  expect(h.notices).toHaveLength(0)
})

test("terminal backend and test command work while focused", async () => {
  const h = harness({ backend: "terminal" })
  h.renderer.emit("focus")
  await h.command()
  expect(h.notices[0].title).toBe("OpenCode Alarm")
  h.dispose()
})

test("in-flight lookup cannot notify after unload", async () => {
  const h = harness({ scope: "all" })
  const pending = h.permission("p1", "unknown")
  h.dispose()
  await pending
  expect(h.notices).toHaveLength(0)
})

test("preview handles unicode and terminal control bytes", () => {
  expect(plainText("\x1b[31m**结果**\n😀😀😀", 5)).toBe("结果 😀😀…")
})
