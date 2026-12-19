import { join } from "node:path"
import { createRegistry } from "./bundles"
import { createClickServer } from "./click"
import { exec } from "./process"

export type NoticeTarget = { sessionID?: string; agent?: string }
export type Notify = (title: string, message: string, sound: boolean, signal: AbortSignal, target?: NoticeTarget) => Promise<void>
export function argument(value: string) { return /^[\[({"']/.test(value) ? "\\" + value : value }

export function notificationArgs(title: string, message: string, sound: boolean, command?: string) {
  const args = ["-title", argument(title), "-message", argument(message)]
  if (command) args.push("-execute", command)
  if (sound) args.push("-sound", "default")
  // Never -activate or -open: only a live TUI can decide to activate its window.
  return args
}

type Registry = Pick<ReturnType<typeof createRegistry>, "get" | "dispose">

/**
 * Sends macOS notifications through a per-agent copy of terminal-notifier, so the
 * notification shows that agent's icon. A click runs a one-use command that calls back
 * into `onClick` over a private Unix socket.
 */
export function createDesktop(
  options: Record<string, unknown>,
  onClick: (sessionID?: string) => Promise<void>,
  overrides: { run?: typeof exec; registry?: Registry } = {},
) {
  const registry = overrides.registry ?? createRegistry(typeof options.agentsDir === "string" ? options.agentsDir : undefined,
    typeof options.bundleDir === "string" ? options.bundleDir : undefined)
  const run = overrides.run ?? exec
  let stopped = false
  let clicks: ReturnType<typeof createClickServer> | undefined
  return {
    notify: (async (title, message, sound, signal, target = {}) => {
      if (stopped || signal.aborted) throw new Error("通知插件已卸载")
      clicks ??= createClickServer(async id => { if (!stopped) await onClick(id) })
      const [{ app }, click] = await Promise.all([registry.get(target.agent), clicks])
      if (stopped || signal.aborted) throw new Error("通知插件已卸载")
      await run(join(app, "Contents/MacOS/terminal-notifier"),
        notificationArgs(title, message, sound, target.sessionID ? click.command(target.sessionID) : undefined), { signal, timeout: 30_000 })
    }) satisfies Notify,
    async dispose() {
      stopped = true
      await registry.dispose()
      if (clicks) await (await clicks).dispose()
    },
  }
}
