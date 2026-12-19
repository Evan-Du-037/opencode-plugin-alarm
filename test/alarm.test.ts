import { test, expect } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { OpenCodeEvent, SessionInfo, SessionMessageInfo } from "@opencode/client"
import { createAlarm, plainText } from "../src/alarm"
import { createDedupe } from "../src/dedupe"

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "alarm-events-"))
  const notices: Array<{ title: string; message: string; agent?: string }> = []
  const state = { focused: false, messageID: "message-1", fail: false }
  const controller = new AbortController()
  function instance(options = {}) {
    return createAlarm(options, {
      signal: controller.signal, dedupe: createDedupe(directory), focused: () => state.focused,
      session: async id => ({ id, title: "测试会话", agent: "assistant", parentID: id === "child" ? "a" : undefined }) as SessionInfo,
      messages: async () => [{ id: state.messageID, type: "assistant", agent: "assistant", content: [{ type: "reasoning", text: "不可展示" }, { type: "text", text: "**完成** [结果](https://example.com)" }] }] as SessionMessageInfo[],
      notify: async (title, message, _sound, _signal, target) => {
        if (state.fail) throw new Error("notification failed")
        notices.push({ title, message, agent: target?.agent })
      },
    })
  }
  let seq = 0
  function event(type: string, data: unknown, id = `event-${++seq}`) { return { type, data, id } as OpenCodeEvent }
  const done = (sessionID = "a") => event("session.execution.succeeded", { sessionID })
  return { directory, notices, state, instance, event, done, controller, dispose: () => rm(directory, { recursive: true, force: true }) }
}

test("two server plugin instances seeing the same completion send exactly one notification", async () => {
  const f = await fixture()
  try {
    const event = f.done()
    await Promise.all([f.instance().event(event), f.instance().event(event)])
    expect(f.notices).toEqual([{ title: "回复完成 · 测试会话", message: "完成 结果", agent: "assistant" }])
    // A reloaded plugin and a different completion event for the same message also dedupe.
    await f.instance().event(f.done())
    expect(f.notices).toHaveLength(1)
    f.state.messageID = "message-2"
    await f.instance().event(f.done())
    expect(f.notices).toHaveLength(2) // Identical text in a real new reply is not suppressed.
  } finally { await f.dispose() }
})

test("a completion without any TUI is still notified by the server", async () => {
  const f = await fixture()
  try { await f.instance().event(f.done()); expect(f.notices).toHaveLength(1) }
  finally { await f.dispose() }
})

test("focus suppresses only completion and marks it handled across instances", async () => {
  const f = await fixture()
  try {
    f.state.focused = true
    await f.instance().event(f.done())
    await f.instance().event(f.event("permission.asked", { id: "p1", sessionID: "a", action: "shell", resources: ["pwd"] }))
    expect(f.notices).toHaveLength(1)
    f.state.focused = false
    await f.instance().event(f.done())
    expect(f.notices).toHaveLength(1)
    f.state.messageID = "message-2"
    await f.instance().event(f.done())
    expect(f.notices).toHaveLength(2)
  } finally { await f.dispose() }
})

test("permission requests dedupe by request ID but distinct requests are preserved", async () => {
  const f = await fixture()
  try {
    const permission = (id: string) => f.event("permission.asked", { id, sessionID: "a", action: "shell", resources: ["pwd"] })
    await Promise.all([f.instance().event(permission("p1")), f.instance().event(permission("p1"))])
    await f.instance().event(permission("p2"))
    expect(f.notices).toHaveLength(2)
  } finally { await f.dispose() }
})

test("only the main agent's completion and failure notify; a subagent's permission request still does", async () => {
  const f = await fixture()
  try {
    const alarm = f.instance()
    await alarm.event(f.done("child"))
    await alarm.event(f.event("session.execution.failed", { sessionID: "child", error: { type: "unknown", message: "失败" } }))
    expect(f.notices).toHaveLength(0)
    await alarm.event(f.event("permission.asked", { id: "p1", sessionID: "child", action: "shell", resources: [] }))
    expect(f.notices).toHaveLength(1)
    expect(f.notices[0].title).toContain("需要权限")
    await alarm.event(f.done("a"))
    await alarm.event(f.event("session.execution.failed", { sessionID: "a", error: { type: "unknown", message: "失败" } }))
    expect(f.notices).toHaveLength(3)
    expect(f.notices[1].title).toContain("回复完成")
    expect(f.notices[2].title).toContain("执行出错")
  } finally { await f.dispose() }
})

test("interruptions are silent; failures and global forms notify and dedupe", async () => {
  const f = await fixture()
  try {
    const alarm = f.instance()
    await alarm.event(f.event("session.execution.interrupted", { sessionID: "a" }))
    const error = f.event("session.execution.failed", { sessionID: "a", error: { type: "unknown", message: "失败" } })
    await alarm.event(error); await alarm.event(error)
    const form = f.event("form.created", { form: { id: "f1", sessionID: "global", title: "选择方案" } })
    await alarm.event(form); await alarm.event(form)
    expect(f.notices).toHaveLength(2)
  } finally { await f.dispose() }
})

test("failed sends release their claim; unloading prevents new sends", async () => {
  const f = await fixture()
  try {
    f.state.fail = true
    await expect(f.instance().event(f.done())).rejects.toThrow("notification failed")
    f.state.fail = false
    await f.instance().event(f.done())
    expect(f.notices).toHaveLength(1)
    f.controller.abort()
    f.state.messageID = "message-2"
    await f.instance().event(f.done())
    expect(f.notices).toHaveLength(1)
  } finally { await f.dispose() }
})

test("preview handles unicode and terminal control bytes", () => {
  expect(plainText("\x1b[31m**结果**\n😀😀😀", 5)).toBe("结果 😀😀…")
})
