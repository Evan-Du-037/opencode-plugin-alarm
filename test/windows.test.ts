import { test, expect } from "bun:test"
import { createWindowBridge, createWindows, requestWindow, validPresence, type Presence } from "../src/windows"
import { createClickServer } from "../src/click"
import { notificationArgs } from "../src/macos"
import { exec } from "../src/process"

const destination = { sessionID: "child", rootID: "parent" }
const presence = (id: string): Presence => ({ id, socket: "stub", token: "stub", roots: ["parent"], current: "child", focused: false })

test("zero windows is a no-op; two matching windows activate exactly one", async () => {
  const calls: string[] = []
  const windows = createWindows(async p => { calls.push(p.id); return true })
  expect(await windows.activate(destination)).toBe(false)
  expect(calls).toHaveLength(0)
  windows.put(presence("one"), Symbol()); windows.put(presence("two"), Symbol())
  expect(await windows.activate(destination)).toBe(true)
  expect(calls).toEqual(["one"])
})

test("closed or expired windows are skipped; unrelated sessions never get activated", async () => {
  let now = 0
  const calls: string[] = []
  const windows = createWindows(async p => { calls.push(p.id); return p.id === "two" }, () => now)
  windows.put(presence("one"), Symbol()); windows.put(presence("two"), Symbol())
  expect(await windows.activate(destination)).toBe(true)
  expect(calls).toEqual(["one", "two"])
  expect(await windows.activate({ sessionID: "other", rootID: "other" })).toBe(false)
  now = 15_001
  expect(await windows.activate(destination)).toBe(false)
})

test("focus and ownership are shared across location-scoped plugin instances", () => {
  const windows = createWindows()
  const first = Symbol(), second = Symbol()
  windows.put({ ...presence("one"), focused: true }, first)
  windows.put(presence("two"), second)
  expect(windows.focused("child")).toBe(true)
  windows.removeOwner(first)
  expect(windows.focused("child")).toBe(false)
  windows.forget("two")
})

test("actual click resolves windows at click time, and a closed tab does nothing", async () => {
  const activated: string[] = []
  let open = true
  const bridge = await createWindowBridge(async input => {
    if (!open) return false
    activated.push(input.sessionID)
    return true
  })
  const p = { ...bridge, roots: ["parent"], current: "child", focused: false }
  const windows = createWindows()
  const clicks = await createClickServer(async sessionID => { await windows.activate({ sessionID: sessionID!, rootID: "parent" }) })
  try {
    expect(validPresence(p)).toBe(true)
    windows.put(p, Symbol())
    await exec("/bin/sh", ["-c", clicks.command("child")])
    await Bun.sleep(20)
    expect(activated).toEqual(["child"])
    const beforeClosing = clicks.command("child")
    open = false
    await exec("/bin/sh", ["-c", beforeClosing])
    await Bun.sleep(20)
    expect(activated).toEqual(["child"])
    windows.forget(p.id)
    await exec("/bin/sh", ["-c", clicks.command("child")])
    await Bun.sleep(20)
    expect(activated).toEqual(["child"])
    expect(await requestWindow({ ...p, token: "wrong" }, destination)).toBe(false)
  } finally { await clicks.dispose(); await bridge.dispose() }
})

test("notification command never unconditionally activates or opens an application", () => {
  const args = notificationArgs("title", "message", true, "callback")
  expect(args).not.toContain("-activate")
  expect(args).not.toContain("-open")
  expect(notificationArgs("title", "message", false)).not.toContain("-execute")
})
