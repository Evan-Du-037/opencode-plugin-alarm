import type { Context } from "@opencode/plugin/tui/context"
import { join } from "node:path"
import { createRegistry } from "./bundles"
import { createClickServer } from "./click"
import { captureTerminal, activateTerminal } from "./activate"
import { exec } from "./process"

export type NoticeTarget = { sessionID?: string; agent?: string }
export type Notify = (title: string, message: string, sound: boolean, signal: AbortSignal, target?: NoticeTarget) => Promise<void>

// NSUserDefaults parses certain leading characters as plist syntax unless escaped.
export function argument(value: string) { return /^[\[({"']/.test(value) ? "\\" + value : value }

export function createDesktop(context: Context): { notify: Notify; dispose: () => Promise<void> } {
  const registry = createRegistry(context.options.agentsDir, context.options.bundleDir)
  let stopped = false
  const terminal = captureTerminal(process.cwd())
  let clicks: ReturnType<typeof createClickServer> | undefined
  function callback() {
    return clicks ??= createClickServer(async sessionID => {
      if (stopped) return
      try {
        if (sessionID) {
          const root = context.data.session.root(sessionID)
          if (context.ui.tabs.enabled()) context.ui.tabs.focus(root)
          context.ui.router.navigate({ type: "session", sessionID })
        }
        await activateTerminal(await terminal)
      } catch (error) {
        context.ui.toast.show({ title: "通知回跳未完成", message: error instanceof Error ? error.message.slice(0, 300) : "请手动返回终端。", variant: "warning" })
      }
    })
  }
  return {
    async notify(title, message, sound, signal, target = {}) {
      if (stopped || signal.aborted) return
      const [{ app }, click, origin] = await Promise.all([registry.get(target.agent), callback(), terminal])
      if (stopped || signal.aborted) return
      const args = ["-title", argument(title), "-message", argument(message),
        "-execute", click.command(target.sessionID),
        "-activate", origin.kind === "vscode" ? "com.microsoft.VSCode" : "com.apple.Terminal"]
      if (sound) args.push("-sound", "default")
      await exec(join(app, "Contents/MacOS/terminal-notifier"), args, { signal, timeout: 30_000 })
    },
    async dispose() {
      stopped = true
      await registry.dispose()
      if (clicks) await (await clicks).dispose()
    },
  }
}
