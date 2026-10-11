import { exec } from "./process"

export type TerminalTarget = { kind: "vscode" | "terminal"; directory: string; tty?: string; env: NodeJS.ProcessEnv }

export async function captureTerminal(directory: string): Promise<TerminalTarget> {
  const env = { ...process.env }
  const kind = env.TERM_PROGRAM === "vscode" || env.VSCODE_IPC_HOOK_CLI ? "vscode" : "terminal"
  const tty = (await exec("/bin/ps", ["-o", "tty=", "-p", String(process.pid)]).catch(() => "")).trim()
  return { kind, directory, env, tty: tty && tty !== "??" ? `/dev/${tty}` : undefined }
}

export async function activateTerminal(target: TerminalTarget) {
  if (target.kind === "vscode") {
    // Opening this directory lets VS Code reuse its workspace window. Selecting
    // a particular integrated terminal additionally requires a VS Code extension.
    await exec("/usr/bin/open", ["-a", "Visual Studio Code", target.directory])
    return
  }
  const source = `on run argv
    tell application "Terminal"
      activate
      repeat with w in windows
        repeat with t in tabs of w
          if tty of t is (item 1 of argv) then
            set selected tab of w to t
            set index of w to 1
            return
          end if
        end repeat
      end repeat
    end tell
  end run`
  if (target.tty) {
    await exec("/usr/bin/osascript", ["-e", source, "--", target.tty]).catch(() => exec("/usr/bin/open", ["-b", "com.apple.Terminal"]))
  } else await exec("/usr/bin/open", ["-b", "com.apple.Terminal"])
}
