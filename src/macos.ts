import { join } from "node:path"
import { createRegistry } from "./bundles"
import { exec } from "./process"

export type NoticeTarget = { agent?: string }
export type Notify = (title: string, message: string, sound: boolean, signal: AbortSignal, target?: NoticeTarget) => Promise<void>
export function argument(value: string) { return /^[\[({"']/.test(value) ? "\\" + value : value }

export function notificationArgs(title: string, message: string, sound: boolean) {
  const args = ["-title", argument(title), "-message", argument(message)]
  if (sound) args.push("-sound", "default")
  // Never -execute, -activate or -open: a click only dismisses the notification.
  return args
}

type Registry = Pick<ReturnType<typeof createRegistry>, "get" | "dispose">

/**
 * Sends macOS notifications through a per-agent copy of terminal-notifier, so the
 * notification shows that agent's icon. Clicking a notification does nothing beyond
 * dismissing it.
 */
export function createDesktop(
  options: Record<string, unknown>,
  overrides: { run?: typeof exec; registry?: Registry } = {},
) {
  const registry = overrides.registry ?? createRegistry(typeof options.agentsDir === "string" ? options.agentsDir : undefined,
    typeof options.bundleDir === "string" ? options.bundleDir : undefined)
  const run = overrides.run ?? exec
  let stopped = false
  return {
    notify: (async (title, message, sound, signal, target = {}) => {
      if (stopped || signal.aborted) throw new Error("通知插件已卸载")
      const { app } = await registry.get(target.agent)
      if (stopped || signal.aborted) throw new Error("通知插件已卸载")
      await run(join(app, "Contents/MacOS/terminal-notifier"), notificationArgs(title, message, sound), { signal, timeout: 30_000 })
    }) satisfies Notify,
    async dispose() {
      stopped = true
      await registry.dispose()
    },
  }
}
