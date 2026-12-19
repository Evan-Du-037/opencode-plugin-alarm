import { test, expect } from "bun:test"
import { createActivations, createWindows, validPresence, type Presence } from "../src/windows"
import { notificationArgs } from "../src/macos"

const presence = (id: string): Presence => ({ id, roots: ["parent"], current: "child", focused: false })

test("presence is accepted only in the documented shape", () => {
  const id = "a".repeat(32)
  expect(validPresence(presence(id))).toBe(true)
  expect(validPresence({ ...presence(id), current: undefined })).toBe(true)
  expect(validPresence({ ...presence(id), focused: "yes" })).toBe(false)
  expect(validPresence({ ...presence(id), id: "short" })).toBe(false)
  expect(validPresence({ ...presence(id), roots: [1] })).toBe(false)
  expect(validPresence({ ...presence(id), roots: "parent" })).toBe(false)
  expect(validPresence(undefined)).toBe(false)
  expect(validPresence(null)).toBe(false)
})

test("windows expire without a heartbeat, and focus and ownership follow the window", () => {
  let now = 0
  const windows = createWindows(() => now)
  const first = Symbol(), second = Symbol()
  windows.put({ ...presence("one"), focused: true }, first)
  windows.put(presence("two"), second)
  expect(windows.focused("child")).toBe(true)
  expect(windows.focused("other")).toBe(false)
  expect(windows.holds("one", "parent")).toBe(true)
  expect(windows.holds("two", "parent")).toBe(true)
  expect(windows.holds("two", "missing")).toBe(false)
  expect(windows.holds("missing", "parent")).toBe(false)

  windows.removeOwner(first)
  expect(windows.focused("child")).toBe(false)
  expect(windows.holds("one", "parent")).toBe(false)

  now = 15_001
  expect(windows.holds("two", "parent")).toBe(false)
  windows.put(presence("two"), second)
  expect(windows.holds("two", "parent")).toBe(true)
  windows.forget("two")
  expect(windows.holds("two", "parent")).toBe(false)
})

test("the first window that holds the session wins a click; nobody else can take it", async () => {
  const activations = createActivations(50)
  const holds = (id: string) => id === "one" || id === "two"
  const request = activations.open("parent")
  expect(activations.claim(request.requestID, "three", holds)).toBe(false)
  expect(activations.claim("unknown", "one", holds)).toBe(false)
  expect(activations.claim(request.requestID, "two", holds)).toBe(true)
  expect(activations.claim(request.requestID, "one", holds)).toBe(false)
  expect(await request.claimed).toBe("two")
})

test("a click nobody claims times out, and a cancelled click resolves at once", async () => {
  const activations = createActivations(20)
  const request = activations.open("parent")
  expect(await request.claimed).toBeUndefined()
  expect(activations.claim(request.requestID, "one", () => true)).toBe(false)
  const cancelled = activations.open("parent")
  cancelled.cancel()
  expect(await cancelled.claimed).toBeUndefined()
})

test("notification arguments never unconditionally activate or open an application", () => {
  const args = notificationArgs("title", "message", true, "callback")
  expect(args).not.toContain("-activate")
  expect(args).not.toContain("-open")
  expect(notificationArgs("title", "message", false)).not.toContain("-execute")
})
