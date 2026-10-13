import type { Context } from "@opencode/plugin/promise/plugin"
import { Alarm } from "./rpc"
import { createAlarm } from "./alarm"
import { createDesktop } from "./macos"
import { createDedupe } from "./dedupe"
import { serverWindows, validPresence } from "./windows"

export async function setupServer(ctx: Context) {
  if (process.platform !== "darwin") throw new Error("OpenCode Alarm 服务端插件需要运行在本机 macOS 上")
  const controller = new AbortController()
  const windows = serverWindows()
  const owner = Symbol()
  const pending = new Set<Promise<unknown>>()
  const getSession = (sessionID: string) => ctx.session.get({ sessionID }, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(3000)]) })
  const desktop = createDesktop(ctx.options, async sessionID => {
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
    await windows.activate({ sessionID, rootID })
  })
  const alarm = createAlarm(ctx.options, {
    session: getSession,
    messages: sessionID => ctx.session.context({ sessionID }, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]) }),
    focused: id => windows.focused(id),
    dedupe: createDedupe(typeof ctx.options.stateDir === "string" ? ctx.options.stateDir : undefined),
    notify: desktop.notify,
    signal: controller.signal,
  })
  let rpc: { dispose: () => Promise<void> }
  try {
    rpc = await ctx.rpc.register(Alarm, {
      presence: async input => {
        if (!validPresence(input)) return false
        windows.put(input, owner)
        return true
      },
      forget: async input => { if (typeof input === "string") windows.forget(input); return null },
      test: async input => {
        const sessionID = (input as { sessionID?: string } | undefined)?.sessionID
        await alarm.test(sessionID)
        return null
      },
    })
  } catch (error) { await desktop.dispose(); throw error }
  const loop = (async () => {
    try {
      for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
        if (controller.signal.aborted) break
        if (!["session.execution.succeeded", "session.execution.failed", "permission.asked", "form.created"].includes(event.type)) continue
        const task = alarm.event(event).catch(error => {
          if (!controller.signal.aborted) console.warn("[opencode.alarm] 通知失败:", error instanceof Error ? error.message.slice(0, 300) : "unknown error")
        }).finally(() => pending.delete(task))
        pending.add(task)
      }
    } catch (error) {
      if (!controller.signal.aborted) console.warn("[opencode.alarm] 事件订阅中断:", error instanceof Error ? error.message.slice(0, 300) : "unknown error")
    }
  })()
  return async () => {
    controller.abort()
    windows.removeOwner(owner)
    await rpc.dispose()
    await loop
    await Promise.allSettled(pending)
    await desktop.dispose()
  }
}
