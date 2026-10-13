import { test, expect } from "bun:test"
import { EventEmitter } from "node:events"
import type { Context } from "@opencode/plugin/tui/context"
import { setupTui } from "../src/tui"
import { requestWindow, type Presence } from "../src/windows"

test("TUI registers windows and requests server tests; it never sends event notifications itself", async () => {
  const renderer = new EventEmitter()
  let presence: Presence | undefined
  let run: (() => Promise<void>) | undefined
  let current: string | undefined = "session-one"
  let activations = 0, tests = 0, forgotten = 0
  const routes: string[] = []
  const context = {
    renderer, options: {}, location: { directory: "/fixture" },
    client: { rpc: () => ({
      presence: async (p: Presence) => { presence = p; return true },
      forget: async () => { forgotten++ },
      test: async () => { tests++ },
    }) },
    data: { session: { root: (id: string) => id } },
    ui: {
      router: { current: () => current ? { type: "session", sessionID: current } : { type: "home" }, navigate: (d: { sessionID: string }) => routes.push(d.sessionID) },
      tabs: { list: () => [], enabled: () => false }, toast: { show() {} },
    },
    keymap: { layer: (f: () => { commands: Array<{ run: () => Promise<void> }> }) => { run = f().commands[0].run } },
  } as unknown as Context
  const stop = await setupTui(context, async () => { activations++ })
  try {
    await Bun.sleep(10)
    expect(presence?.roots).toEqual(["session-one"])
    await run!()
    expect(tests).toBe(1)
    expect(await requestWindow(presence!, { sessionID: "session-one", rootID: "session-one" })).toBe(true)
    await Bun.sleep(20)
    expect(activations).toBe(1)
    expect(routes).toEqual(["session-one"])
    current = undefined
    expect(await requestWindow(presence!, { sessionID: "session-one", rootID: "session-one" })).toBe(false)
    expect(activations).toBe(1)
  } finally { await stop() }
  expect(forgotten).toBe(1)
  expect(renderer.eventNames()).toHaveLength(0)
  expect(await requestWindow(presence!, { sessionID: "session-one", rootID: "session-one" })).toBe(false)
})
