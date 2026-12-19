import type { Context } from "@opencode/plugin/promise/plugin"
import { Alarm, protocol } from "./rpc"
import { createAlarm } from "./alarm"
import { createDesktop } from "./macos"
import { createDedupe } from "./dedupe"
import { sharedRuntime, validPresence, type Runtime } from "./windows"
import { supported, unsupportedMessage } from "./version"
import { warn } from "./log"

// Only these events can start a notification; the server filters out everything else.
const triggers = ["session.execution.succeeded", "session.execution.failed", "permission.asked", "form.created"] as const

// `runtime` and `notifier` exist so tests can run the real plugin without touching the
// shared window list or the desktop.
export type ServerOverrides = {
  runtime?: Runtime
  notifier?: Parameters<typeof createDesktop>[2]
}

export async function setupServer(ctx: Context, overrides: ServerOverrides = {}) {
  if (process.platform !== "darwin") throw new Error("OpenCode Alarm 服务端插件需要运行在本机 macOS 上")
  if (!supported(ctx.app.version)) warn(unsupportedMessage(ctx.app.version))

  const controller = new AbortController()
  const runtime = overrides.runtime ?? sharedRuntime()
  const owner = Symbol()
  const pending = new Set<Promise<unknown>>()
  const getSession = (sessionID: string) => ctx.session.get({ sessionID }, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(3000)]) })

  const rpc = await ctx.rpc.register(Alarm, {
    info: async () => ({ protocol }),
    presence: async input => {
      if (!validPresence(input)) return false
      runtime.windows.put(input, owner)
      return true
    },
    claim: async input => {
      const { requestID, id } = input as { requestID?: unknown; id?: unknown }
      if (typeof requestID !== "string" || typeof id !== "string") return false
      return runtime.activations.claim(requestID, id, runtime.windows.holds)
    },
    forget: async input => {
      const { id } = input as { id?: unknown }
      if (typeof id === "string") runtime.windows.forget(id)
      return null
    },
  })

  // A notification was clicked. Find the session's root tab and offer it to every window;
  // the first one that still holds it takes the click, the others stay where they are.
  async function activate(sessionID?: string) {
    if (!sessionID || controller.signal.aborted) return
    let rootID = sessionID
    let session = await getSession(rootID).catch(() => undefined)
    if (!session) return
    const visited = new Set<string>()
    while (session?.parentID && !visited.has(session.parentID)) {
      rootID = session.parentID
      visited.add(rootID)
      session = await getSession(rootID).catch(() => undefined)
    }
    const request = runtime.activations.open(rootID)
    try {
      await rpc.events.emit("activate", { requestID: request.requestID, sessionID, rootID })
    } catch (error) {
      request.cancel()
      warn("激活事件发送失败:", error)
      return
    }
    await request.claimed
  }

  let desktop: ReturnType<typeof createDesktop>
  try {
    desktop = createDesktop(ctx.options, activate, overrides.notifier)
  } catch (error) {
    await rpc.dispose()
    throw error
  }

  const alarm = createAlarm(ctx.options, {
    session: getSession,
    messages: sessionID => ctx.session.context({ sessionID }, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]) }),
    focused: id => runtime.windows.focused(id),
    dedupe: createDedupe(typeof ctx.options.stateDir === "string" ? ctx.options.stateDir : undefined),
    notify: desktop.notify,
    signal: controller.signal,
  })

  const loop = (async () => {
    try {
      for await (const event of ctx.event.subscribe({ types: [...triggers], signal: controller.signal })) {
        if (controller.signal.aborted) break
        const task = alarm.event(event).catch(error => {
          if (!controller.signal.aborted) warn("通知失败:", error)
        }).finally(() => pending.delete(task))
        pending.add(task)
      }
    } catch (error) {
      if (!controller.signal.aborted) warn("事件订阅中断:", error)
    }
  })()

  return async () => {
    controller.abort()
    runtime.windows.removeOwner(owner)
    await rpc.dispose()
    await loop
    await Promise.allSettled(pending)
    await desktop.dispose()
  }
}
