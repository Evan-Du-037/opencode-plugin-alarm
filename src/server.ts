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
  notifier?: Parameters<typeof createDesktop>[1]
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
    forget: async input => {
      const { id } = input as { id?: unknown }
      if (typeof id === "string") runtime.windows.forget(id)
      return null
    },
  })

  // Notifications carry no click action: a click only dismisses them, so nothing here
  // looks up windows or sessions afterwards.
  let desktop: ReturnType<typeof createDesktop>
  try {
    desktop = createDesktop(ctx.options, overrides.notifier)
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
