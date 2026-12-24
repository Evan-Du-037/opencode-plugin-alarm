# OpenCode Alarm

**English** | [简体中文](README.zh-CN.md)

A notification plugin for OpenCode v2 running locally on macOS, tested with **2.0.26**. It sends notifications when replies finish, permissions are requested, forms need answers, or execution fails. Each agent's uppercase initial and color come directly from its Markdown file.

## Multiple windows and background sessions

The plugin has two entry points:

- The **server entry point** runs inside OpenCode's existing background server process. It receives events and sends system notifications centrally.
- The **TUI entry point** loads in each terminal client. It only registers open sessions and handles navigation; it does not send event notifications itself.

No separate notification daemon, LaunchAgent, or VS Code extension is installed. `terminal-notifier` remains a short-lived helper invoked when sending notifications.

| Scenario | Behavior |
| --- | --- |
| No window has the session open | A notification is still sent. Clicking it only dismisses it; no application or window opens. |
| One window has the session open | Clicking the notification switches to the session in that client and activates its terminal window. |
| Multiple windows have the same session open | Only one notification is sent. Clicking it selects one available window. |
| The window or session tab closes after the notification is sent | The plugin checks again when clicked and tries another matching window. If none remains, it takes no action. |
| Any foreground window is displaying the session | Completion notifications are suppressed by default. Permission requests, questions, and errors still trigger notifications. |

For **Terminal**, the plugin finds the matching window or tab by TTY. macOS may ask for permission to control Terminal on first use. If the target cannot be found, no other window is activated. For **VS Code**, the plugin uses the launch directory to bring the workspace forward. Navigation is at the window level; exact selection among multiple VS Code windows for the same directory or multiple integrated terminal tabs is not guaranteed.

Windows register every two seconds, and records expire after 15 seconds without an update. At click time, the plugin also asks the client to confirm that the session is still open. Window callbacks use private Unix sockets protected by random tokens. Notification arguments never include unconditional `-activate` or `-open` actions.

The server deduplicates notifications by completion message ID, permission request ID, or form ID. Atomic file creation allows only one sender across duplicate plugin instances and multiple processes. Records are retained for seven days to prevent resends after reloads. Only hashed filenames are stored, never message text. Distinct messages with identical text can still produce separate notifications.

## Installation and upgrades

Requires macOS, Bun, and the Swift compiler included in Xcode Command Line Tools. The first installation downloads terminal-notifier.

```sh
npm ci
./install.sh
opencode reload
```

Then **close and reopen every existing OpenCode TUI window**. Older TUI instances may still send notifications themselves; reopening all of them completes the migration.

The installer registers the server entry point in `~/.config/opencode/opencode.json(c)` and disables the built-in `opencode.notifications` plugin in `cli.json`. The CLI loads the TUI half of every plugin its server loads, so it keeps no entry of its own; an older CLI entry is removed and its notification options are migrated to the server entry. It changes only plugin-related entries, preserves other settings and comments, and creates a `.before-opencode-alarm` backup before the first modification.

Installation also removes legacy v1 JavaScript, fixed images, notifier files, and old logs. The plugin loads its code directly from this project directory, so keep the directory in place.

The server component must run on the Mac that displays the notifications. This version targets a local shared server; a plugin running on a remote server cannot control local notifications. With `--standalone`, the private server and notification plugin stop when the client exits.

## Dynamic agent icons

The plugin reads `~/.config/opencode/agents/**/*.md`, or the corresponding directory under `XDG_CONFIG_HOME/opencode/agents`. For example, `assistant.md`:

```markdown
---
color: "#f55c4b"
---
Your agent prompt…
```

Notifications display a red **A**. The filename determines the agent name and uppercase initial; the six-digit hexadecimal `color` determines the letter color. No manually prepared images or fixed agent list are needed. Directory changes trigger a refresh, and files are also reread before each notification. Adding or removing agents and changing colors require no reinstall or restart. A missing color falls back to gray; an agent without a matching Markdown file uses a gray **O**.

macOS uses the sending application's icon on the left side of a notification. The plugin therefore generates a lightweight `.app` for each agent whose frontmatter is not `mode: subagent` — files marked `disabled: true` are skipped as well, just as OpenCode skips them — under `~/Applications/OpenCode Alarm/`, and removes the corresponding application when an agent is deleted. Subagents get no app of their own: their completion never notifies, and their permission requests notify with the fallback gray **O**. These applications are not persistent services and do not appear in the Dock. macOS may require notification permission once for each agent when it first sends a notification.

## Configuration

Notification options belong in the **server plugin entry in `opencode.json(c)`**:

```json
{
  "package": "file:///path/to/opencode-plugin-alarm",
  "options": {
    "completionWhen": "blurred",
    "sound": true,
    "previewLength": 120
  }
}
```

| Option | Default | Description |
| --- | --- | --- |
| `completionWhen` | `"blurred"` | Notify on completion when no foreground window displays the session. Use `"always"` to always notify. |
| `sound` | `true` | Play a notification sound. |
| `previewLength` | `120` | Message preview length, from 20 to 240. |
| `agentsDir` | Automatically detected | Absolute path to the agent Markdown directory. |
| `bundleDir` | `~/Applications/OpenCode Alarm` | Absolute path for generated notification applications. |
| `stateDir` | `~/.cache/opencode-alarm` | Deduplication record directory; respects `XDG_CACHE_HOME`. Multiple server instances should share this directory. |

The former client-side `scope` and `backend` options are no longer used: all event notifications come from the local server. Run `opencode reload` after changing plugin configuration. Agent Markdown changes require no reload. If the server reloads or exits, click callbacks for older notifications may no longer work; clicking then only dismisses the notification.

## Validation and removal

```sh
npm run typecheck
npm test
npm run audit
npm run test:notification
```

The last command checks only system notification display and the assistant icon; clicking it has no additional effect. Automated tests cover competition between processes, distinct messages with identical text, notifications without windows, selecting one of multiple windows, windows closing after delivery, focus handling, permission deduplication, dynamic agent files, and configuration migration.

Close all TUI clients before uninstalling, then run:

```sh
npm run uninstall:plugin
opencode reload
```

Uninstallation removes both plugin registrations, generated applications, deduplication records, and the project's `.native/` cache. It restores the built-in notification plugin's previous disabled state without replacing unrelated configuration from backups. Source code and `node_modules` remain.

Temporary installation and test files are cleaned up. `.native/`, `~/Applications/OpenCode Alarm/`, and the deduplication cache are files used during normal operation.

## API references

- [OpenCode server plugin event subscriptions](https://opencode.ai/v2/docs/build/plugins/#events)
- [Server and TUI plugin RPC](https://opencode.ai/v2/docs/build/plugins/rpc/)
- [CLI plugin API](https://opencode.ai/v2/docs/build/plugins/cli/)
- [terminal-notifier 3.1.0](https://github.com/julienXX/terminal-notifier/releases/tag/3.1.0)

MIT
