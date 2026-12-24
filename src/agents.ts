import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { parse } from "yaml"

export type Agent = { name: string; letter: string; color: string }
export const fallback: Agent = { name: "OpenCode", letter: "O", color: "#555b66" }

export async function readAgents(directory: string): Promise<Map<string, Agent>> {
  const result = new Map<string, Agent>()
  async function scan(folder: string, prefix = "") {
    const entries = await readdir(folder, { withFileTypes: true }).catch(error => {
      if (error.code === "ENOENT") return []
      throw error
    })
    for (const file of entries) {
      const name = prefix + file.name
      if (file.isDirectory()) { await scan(join(folder, file.name), name + "/"); continue }
      if (!file.name.endsWith(".md")) continue
      const agentName = name.slice(0, -3)
      try {
        const markdown = await readFile(join(folder, file.name), "utf8")
        const yaml = markdown.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1]
        const metadata = yaml ? parse(yaml) : {}
        // Subagents never get a notification app: their completion is silent
        // (see alarm.ts) and their permission requests fall back to the gray O.
        // `disabled: true` marks non-agent files that OpenCode itself skips (e.g. a directory README).
        if (metadata?.disabled === true || metadata?.mode === "subagent") continue
        const raw = metadata?.color
        const color = typeof raw === "string" && /^#[0-9a-f]{6}$/i.test(raw) ? raw.toLowerCase() : fallback.color
        result.set(agentName, { name: agentName, letter: Array.from(file.name)[0].toUpperCase(), color })
      } catch {
        // A half-written/deleted Markdown file must not break notifications.
        result.set(agentName, { name: agentName, letter: Array.from(file.name)[0].toUpperCase(), color: fallback.color })
      }
    }
  }
  await scan(directory)
  return result
}
