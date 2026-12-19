import { createRegistry } from "../src/bundles"
import { exec } from "../src/process"
import { join } from "node:path"

// Checks only that a notification is displayed with the assistant icon.
// Clicking it has no effect, because no OpenCode window is involved here.
const registry = createRegistry()
try {
  const { app, agent } = await registry.get("assistant")
  await exec(join(app, "Contents/MacOS/terminal-notifier"), ["-title", "OpenCode Alarm · 测试", "-message", `${agent.letter} 字母图标，颜色 ${agent.color}。`, "-sound", "default"], { timeout: 30_000 })
  console.log("已提交 assistant 字母图标测试通知。")
} finally { await registry.dispose() }
