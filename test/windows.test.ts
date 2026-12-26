import { test, expect } from "bun:test"
import { createWindows, validPresence, type Presence } from "../src/windows"
import { notificationArgs } from "../src/macos"

const presence = (id: string): Presence => ({ id, current: "child", focused: false })

test("presence is accepted only in the documented shape", () => {
  const id = "a".repeat(32)
  expect(validPresence(presence(id))).toBe(true)
  expect(validPresence({ ...presence(id), current: undefined })).toBe(true)
  expect(validPresence({ ...presence(id), focused: "yes" })).toBe(false)
  expect(validPresence({ ...presence(id), id: "short" })).toBe(false)
  expect(validPresence({ ...presence(id), current: 1 })).toBe(false)
  expect(validPresence(undefined)).toBe(false)
  expect(validPresence(null)).toBe(false)
})

test("windows expire without a heartbeat, and focus and ownership follow the window", () => {
  let now = 0
  const windows = createWindows(() => now)
  const first = Symbol(), second = Symbol()
  windows.put({ ...presence("one"), focused: true }, first)
  windows.put(presence("two"), second)
  expect(windows.has("one")).toBe(true)
  expect(windows.focused("child")).toBe(true)
  expect(windows.focused("other")).toBe(false)

  windows.removeOwner(first)
  expect(windows.has("one")).toBe(false)
  expect(windows.focused("child")).toBe(false)

  now = 15_001
  expect(windows.has("two")).toBe(false)
  windows.put(presence("two"), second)
  expect(windows.has("two")).toBe(true)
  windows.forget("two")
  expect(windows.has("two")).toBe(false)
})

test("notification arguments never execute, activate or open anything", () => {
  const args = notificationArgs("title", "message", true)
  expect(args).toEqual(["-title", "title", "-message", "message", "-sound", "default"])
  expect(args).not.toContain("-execute")
  expect(args).not.toContain("-activate")
  expect(args).not.toContain("-open")
  expect(notificationArgs("title", "message", false)).not.toContain("-sound")
})
