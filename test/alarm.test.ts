import { test, expect } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { OpenCodeEvent, SessionInfo, SessionMessageInfo } from "@opencode/client"
import { createAlarm, plainText } from "../src/alarm"
import { createDedupe } from "../src/dedupe"

type AssistantContent = Extract<SessionMessageInfo, { type: "assistant" }>["content"]

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "alarm-events-"))
  const notices: Array<{ title: string; message: string; agent?: string }> = []
  const state = {
    focused: false, messageID: "message-1", fail: false,
    content: [
      { type: "reasoning", text: "不可展示" },
      { type: "text", text: "**完成** [结果](https://example.com)" },
    ] as AssistantContent,
  }
  const controller = new AbortController()
  function instance(options = {}) {
    return createAlarm(options, {
      signal: controller.signal, dedupe: createDedupe(directory), focused: () => state.focused,
      session: async id => ({ id, title: "测试会话", agent: "assistant", parentID: id === "child" ? "a" : undefined }) as SessionInfo,
      messages: async () => [{ id: state.messageID, type: "assistant", agent: "assistant", content: state.content }] as SessionMessageInfo[],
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

test("a markdown table becomes one line of pairs", () => {
  // Two columns are already pairs, so every row, headers included, becomes one pair.
  expect(plainText("| 项目 | 结果 |\n| --- | --- |\n| 构建 | 通过 |\n| 测试 | 30 pass |"))
    .toBe("项目：结果 · 构建：通过 · 测试：30 pass")
  // A wider table pairs each cell with its own header instead.
  expect(plainText("左 | 中 | 右\n:--- | :---: | ---:\na | b | c")).toBe("左：a；中：b；右：c")
  // Cell markup is still cleaned up, and an escaped pipe stays inside its cell.
  expect(plainText("| 名称 | 说明 |\n| --- | --- |\n| **插件** | 见 [文档](https://example.com)，写法 a\\|b |"))
    .toBe("名称：说明 · 插件：见 文档，写法 a|b")
  // Truncation still counts from the start of the rewritten line.
  expect(plainText("| 项目 | 结果 |\n| --- | --- |\n| 构建 | 通过 |", 10)).toBe("项目：结果 · 构建…")
})

test("only a real table is rewritten", () => {
  // Pipes in prose and a horizontal rule are not a table.
  expect(plainText("用 a | b 表示\n\n---\n\n后面继续")).toBe("用 a | b 表示 --- 后面继续")
  // A table inside a code block stays a code block.
  expect(plainText("```\n| a | b |\n| --- | --- |\n| 1 | 2 |\n```")).toBe("[代码]")
  // A wide table without body rows has nothing to pair.
  expect(plainText("| a | b | c |\n| --- | --- | --- |")).toBe("[表格]")
})

test("the preview opens the last text segment instead of the joined output", async () => {
  const f = await fixture()
  try {
    const tail = "最后一段的正文" + "很长".repeat(20)
    f.state.content = [
      { type: "text", text: "我先看一下代码" },
      { type: "reasoning", text: "不可展示" },
      { type: "text", text: "**完成** [结果](https://example.com)" },
      { type: "text", text: tail },
    ]
    await f.instance().event(f.done())
    // Every earlier segment is dropped, so the preview starts at the final answer.
    expect(f.notices[0].message).toBe(plainText(tail, 120))
    // Truncation also counts from the final segment, never from the earliest one.
    f.state.messageID = "message-2"
    await f.instance({ previewLength: 20 }).event(f.done())
    expect(f.notices[1].message).toBe(plainText(tail, 20))
    expect(f.notices[1].message.startsWith("最后一段")).toBe(true)
  } finally { await f.dispose() }
})

test("a question from the question tool previews the first question without its choices", async () => {
  const f = await fixture()
  try {
    const alarm = f.instance()
    const field = (key: string, question: string) => ({
      key, title: "通知测试", description: question, type: "string" as const,
      options: [{ value: "看到了", label: "看到了" }, { value: "没看到", label: "没看到" }],
    })
    const asked = (id: string, fields: ReturnType<typeof field>[]) => f.event("form.created", {
      form: { id, sessionID: "a", title: "Questions", metadata: { kind: "question" }, fields },
    })

    await alarm.event(asked("f1", [field("q0", "你收到通知了吗？")]))
    expect(f.notices[0]).toEqual({ title: "提出问题 · 测试会话", message: "你收到通知了吗？", agent: "assistant" })

    // More than one question: the title says so, the preview still shows only the first one.
    await alarm.event(asked("f2", [field("q0", "**第一个**问题"), field("q1", "第二个问题")]))
    expect(f.notices[1]).toEqual({ title: "提出多个问题 · 测试会话", message: "第一个问题", agent: "assistant" })
    expect(f.notices[1].message).not.toContain("看到了")

    // Any other form keeps its own title and body.
    await alarm.event(f.event("form.created", { form: { id: "f3", sessionID: "a", title: "选择方案", fields: [field("q0", "不该出现")] } }))
    expect(f.notices[2]).toEqual({ title: "需要你的输入 · 选择方案", message: "选择方案", agent: "assistant" })
  } finally { await f.dispose() }
})
