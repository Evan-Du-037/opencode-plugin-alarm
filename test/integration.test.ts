import { test, expect } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { harness, until, event } from "./harness"
import { setupServer } from "../src/server"
import { setupTui } from "../src/tui"
import { createActivations, createWindows } from "../src/windows"
import { fallback } from "../src/agents"
import { exec } from "../src/process"

// The real server half and the real window half, wired through the fake OpenCode of the
// harness. Only the desktop is replaced: no icon bundle is built and no notification is
// shown, but the click command a notification would carry is the real one.

async function fixture() {
  const h = harness()
  const stateDir = await mkdtemp(join(tmpdir(), "alarm-integration-"))
  ;(h.server as { options: Record<string, unknown> }).options.stateDir = stateDir
  const runtime = { windows: createWindows(), activations: createActivations() }
  const notices: string[][] = []
  const stops = new Map<object, () => Promise<void>>()
  let activations = 0

  const stopServer = await setupServer(h.server, {
    runtime,
    notifier: {
      registry: { get: async () => ({ app: "/stub.app", agent: fallback }), dispose: async () => {} },
      run: async (_file, args) => { notices.push(args); return "" },
    },
  })

  async function open(state: { tabs?: string[]; current?: string } = {}) {
    const w = h.window()
    w.state.tabs = state.tabs ?? []
    w.state.current = state.current
    const stop = await setupTui(w.context, async () => { activations++ })
    stops.set(w, stop)
    await until(() => w.state.presence.length > 0 && w.state.tabs.every(tab => runtime.windows.holds(h.id(w), tab)))
    return w
  }

  type Window = ReturnType<typeof h.window>

  async function close(w: Window) {
    await stops.get(w)!()
    stops.delete(w)
    await until(() => !runtime.windows.holds(h.id(w), "root"))
  }

  // Runs the click command of a notification, as the notification centre would.
  async function click(index: number) {
    const args = notices[index]
    await exec("/bin/sh", ["-c", args[args.indexOf("-execute") + 1]])
  }

  async function dispose() {
    for (const stop of stops.values()) await stop()
    await stopServer()
    await rm(stateDir, { recursive: true, force: true })
  }

  return { h, runtime, notices, open, close, click, dispose, activations: () => activations }
}

test("a main-agent completion notifies once, and a click returns to exactly one of two windows", async () => {
  const f = await fixture()
  try {
    f.h.session("root", undefined, "测试会话")
    f.h.messages("root", "**完成**")
    const a = await f.open({ tabs: ["root"], current: "root" })
    const b = await f.open({ tabs: ["root"] })
    f.h.emit(event("session.execution.succeeded", { sessionID: "root" }))
    await until(() => f.notices.length === 1)
    const sent = f.notices[0].join(" ")
    expect(sent).toContain("回复完成 · 测试会话")
    expect(sent).toContain("完成")
    expect(f.notices[0]).not.toContain("-activate")
    expect(f.notices[0]).not.toContain("-open")

    await f.click(0)
    await until(() => a.state.routes.length + b.state.routes.length === 1)
    await Bun.sleep(50)
    expect(a.state.routes.length + b.state.routes.length).toBe(1)
    expect(f.activations()).toBe(1)
    const winner = a.state.routes.length ? a : b
    expect(winner.state.routes).toEqual(["root"])
    expect(winner.state.focusedTabs).toEqual(["root"])
  } finally { await f.dispose() }
})

test("subagent completion and failure are silent; its permission request still notifies", async () => {
  const f = await fixture()
  try {
    f.h.session("root")
    f.h.session("child", "root")
    f.h.messages("root", "主 agent 完成")
    f.h.messages("child", "子 agent 完成")
    f.h.emit(event("session.execution.succeeded", { sessionID: "child" }))
    f.h.emit(event("session.execution.failed", { sessionID: "child", error: { type: "unknown", message: "子 agent 失败" } }))
    await Bun.sleep(100)
    expect(f.notices).toHaveLength(0)

    f.h.emit(event("permission.asked", { id: "p1", sessionID: "child", action: "shell", resources: ["pwd"] }))
    await until(() => f.notices.length === 1)
    expect(f.notices[0].join(" ")).toContain("需要权限")

    f.h.emit(event("session.execution.succeeded", { sessionID: "root" }))
    await until(() => f.notices.length === 2)
    expect(f.notices[1].join(" ")).toContain("主 agent 完成")
  } finally { await f.dispose() }
})

test("a focused window showing the session suppresses completion but not permission", async () => {
  const f = await fixture()
  try {
    f.h.session("root")
    f.h.messages("root", "第一轮")
    const a = await f.open({ tabs: ["root"], current: "root" })
    a.renderer.emit("focus")
    await until(() => f.runtime.windows.focused("root"))

    f.h.emit(event("session.execution.succeeded", { sessionID: "root" }))
    f.h.emit(event("permission.asked", { id: "p1", sessionID: "root", action: "shell", resources: [] }))
    await until(() => f.notices.length === 1)
    await Bun.sleep(50)
    expect(f.notices).toHaveLength(1)
    expect(f.notices[0].join(" ")).toContain("需要权限")

    a.renderer.emit("blur")
    await until(() => !f.runtime.windows.focused("root"))
    f.h.messages("root", "第二轮", "message-2")
    f.h.emit(event("session.execution.succeeded", { sessionID: "root" }))
    await until(() => f.notices.length === 2)
    expect(f.notices[1].join(" ")).toContain("第二轮")
  } finally { await f.dispose() }
})

test("a click goes to a window that still holds the session, and to none when every window closed", async () => {
  const f = await fixture()
  try {
    f.h.session("root")
    f.h.messages("root", "第一轮")
    const a = await f.open({ tabs: ["root"], current: "root" })
    const b = await f.open({ tabs: ["root"] })

    await f.close(a)
    f.h.emit(event("session.execution.succeeded", { sessionID: "root" }))
    await until(() => f.notices.length === 1)
    await f.click(0)
    await until(() => b.state.routes.length === 1)
    expect(a.state.routes).toEqual([])
    expect(f.activations()).toBe(1)

    await f.close(b)
    f.h.messages("root", "第二轮", "message-2")
    f.h.emit(event("session.execution.succeeded", { sessionID: "root" }))
    await until(() => f.notices.length === 2)
    await f.click(1)
    await Bun.sleep(100)
    expect(f.activations()).toBe(1)
  } finally { await f.dispose() }
})

test("a window that starts before the server half is ready registers as soon as it is", async () => {
  const h = harness()
  const stateDir = await mkdtemp(join(tmpdir(), "alarm-integration-"))
  ;(h.server as { options: Record<string, unknown> }).options.stateDir = stateDir
  const runtime = { windows: createWindows(), activations: createActivations() }
  const w = h.window()
  w.state.tabs = ["root"]
  const stop = await setupTui(w.context, async () => {})
  await Bun.sleep(50)
  expect(h.registered()).toBe(false)
  const stopServer = await setupServer(h.server, {
    runtime,
    notifier: {
      registry: { get: async () => ({ app: "/stub.app", agent: fallback }), dispose: async () => {} },
      run: async () => "",
    },
  })
  try {
    await until(() => w.state.presence.length > 0 && runtime.windows.holds(h.id(w), "root"))
    expect(w.state.toasts).toEqual([])
  } finally {
    await stop()
    await stopServer()
    await rm(stateDir, { recursive: true, force: true })
  }
})

test("a window refuses a server half that speaks another protocol", async () => {
  const h = harness()
  const w = h.window()
  h.serve({ info: async () => ({ protocol: 99 }) })
  const stop = await setupTui(w.context, async () => {})
  await until(() => w.state.toasts.length === 1)
  await Bun.sleep(20)
  expect(w.state.toasts[0].message).toContain("版本不一致")
  expect(w.state.presence).toHaveLength(0)
  await stop()
  expect(w.state.forgotten).toBe(0)
})

test("a rejected registration is reported instead of failing silently", async () => {
  const h = harness()
  const w = h.window()
  h.serve({
    info: async () => ({ protocol: 2 }),
    presence: async () => { throw { type: "rpc.invalid_input", message: "Invalid RPC input" } },
  })
  const stop = await setupTui(w.context, async () => {})
  try {
    await until(() => w.state.toasts.length === 1)
    expect(w.state.toasts[0].message).toContain("rpc.invalid_input")
    expect(w.state.toasts[0].variant).toBe("warning")
  } finally { await stop() }
})
