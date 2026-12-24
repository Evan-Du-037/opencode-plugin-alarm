import { test, expect } from "bun:test"
import { mkdtemp, writeFile, rm, mkdir } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { readAgents, fallback } from "../src/agents"
import { createRegistry } from "../src/bundles"
import { argument } from "../src/macos"

test("agents are live Markdown data: add, edit color, delete without reinstall", async () => {
  const dir = await mkdtemp(join(tmpdir(), "alarm-agents-"))
  const root = join(dir, "bundles")
  const built: Array<{ name: string; color: string }> = []
  const registry = createRegistry(dir, root, async (agent) => { built.push(agent); return "stub" })
  try {
    await writeFile(join(dir, "assistant.md"), '---\ncolor: "#f55c4b"\nmode: primary\n---\nPrompt')
    expect((await registry.get("assistant")).agent).toEqual({ name: "assistant", letter: "A", color: "#f55c4b" })
    await writeFile(join(dir, "assistant.md"), '---\ncolor: "#123ABC" # comment\n---\nChanged')
    expect((await registry.get("assistant")).agent.color).toBe("#123abc")
    await writeFile(join(dir, "engineer.md"), '---\ncolor: "#4bc5f5"\n---\n')
    expect((await registry.get("engineer")).agent.letter).toBe("E")
    await rm(join(dir, "assistant.md"))
    expect((await registry.get("assistant")).agent).toEqual(fallback)
    expect(built.some(item => item.name === "engineer")).toBe(true)
  } finally { await registry.dispose(); await rm(dir, { recursive: true, force: true }) }
})

test("subagents and disabled files never get an app of their own", async () => {
  const dir = await mkdtemp(join(tmpdir(), "alarm-agents-"))
  const root = join(dir, "bundles")
  const built: Array<{ name: string }> = []
  const registry = createRegistry(dir, root, async (agent) => { built.push(agent); return "stub" })
  try {
    await writeFile(join(dir, "assistant.md"), '---\ncolor: "#f55c4b"\nmode: primary\n---\nPrompt')
    await writeFile(join(dir, "glm.md"), '---\ncolor: "#2a2161"\nmode: subagent\n---\nPrompt')
    await writeFile(join(dir, "README.md"), '---\ndisabled: true\n---\n# Notes')
    expect((await registry.get("assistant")).agent).toEqual({ name: "assistant", letter: "A", color: "#f55c4b" })
    expect((await registry.get("glm")).agent).toEqual(fallback)
    expect((await registry.get("README")).agent).toEqual(fallback)
    expect(built.some(agent => agent.name === "assistant")).toBe(true)
    expect(built.some(agent => agent.name === "glm")).toBe(false)
    expect(built.some(agent => agent.name === "README")).toBe(false)
  } finally { await registry.dispose(); await rm(dir, { recursive: true, force: true }) }
})

test("missing/invalid frontmatter and absent directories have a neutral fallback", async () => {
  const dir = await mkdtemp(join(tmpdir(), "alarm-agents-"))
  try {
    await writeFile(join(dir, "one.md"), "# no frontmatter")
    await writeFile(join(dir, "two.md"), '---\ncolor: "not-a-color"\n---\n')
    await writeFile(join(dir, "three.md"), '---\ncolor: [broken\n---\n')
    await mkdir(join(dir, "team"))
    await writeFile(join(dir, "team/researcher.md"), '---\r\ncolor: "#2a2161"\r\n---\r\n')
    const agents = await readAgents(dir)
    for (const name of ["one", "two", "three"]) expect(agents.get(name)?.color).toBe(fallback.color)
    expect(agents.get("team/researcher")?.letter).toBe("R")
    expect(await readAgents(join(dir, "missing"))).toEqual(new Map())
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test("terminal-notifier arguments escape plist-looking initial characters", () => {
  expect(argument('[hello]')).toBe('\\[hello]')
  expect(argument('hello "world"')).toBe('hello "world"')
})
