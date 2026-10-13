import { test, expect } from "bun:test"
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { manage, readConfig, entry } from "../scripts/manage"

function fixture() {
  const home = mkdtempSync(join(tmpdir(), "alarm-test-"))
  const config = join(home, "config")
  mkdirSync(config)
  return { home, config, dispose: () => rmSync(home, { recursive: true, force: true }) }
}

test("install cleans only owned files, preserves JSONC and other plugins, is idempotent, uninstalls", () => {
  const f = fixture()
  try {
    const cli = join(f.config, "cli.json")
    writeFileSync(cli, '{\n  // keep this comment\n  "plugins": ["other-plugin"],\n  "animations": false,\n}\n')
    const plugins = join(f.config, "plugins")
    mkdirSync(join(plugins, "asset/notifiers/build.app"), { recursive: true })
    writeFileSync(join(plugins, "opencode-plugin-alarm.js"), "legacy")
    writeFileSync(join(plugins, "unrelated.ts"), "keep")
    writeFileSync(join(plugins, "asset/other.png"), "keep")
    writeFileSync(join(f.home, ".opencode-alarm-plugin.log"), "legacy log")
    writeFileSync(join(f.config, "opencode.json"), '{"plugins":["opencode-plugin-alarm","other-server"]}')
    manage("install", f.config, f.home)
    const once = readFileSync(cli, "utf8")
    manage("install", f.config, f.home)
    expect(readFileSync(cli, "utf8")).toBe(once)
    expect(once).toContain("keep this comment")
    expect(readConfig(cli).data.animations).toBe(false)
    expect(readConfig(cli).data.plugins).toEqual(["other-plugin", "-opencode.notifications", { package: entry, options: {} }])
    expect(existsSync(join(plugins, "opencode-plugin-alarm.js"))).toBe(false)
    expect(existsSync(join(plugins, "asset/notifiers/build.app"))).toBe(false)
    expect(existsSync(join(f.home, ".opencode-alarm-plugin.log"))).toBe(false)
    expect(existsSync(join(plugins, "asset/other.png"))).toBe(true)
    expect(existsSync(join(plugins, "unrelated.ts"))).toBe(true)
    expect(readConfig(join(f.config, "opencode.json")).data.plugins).toEqual(["other-server", { package: entry, options: {} }])
    manage("uninstall", f.config, f.home)
    expect(readConfig(cli).data.plugins).toEqual(["other-plugin"])
    expect(readConfig(join(f.config, "opencode.json")).data.plugins).toEqual(["other-server"])
  } finally { f.dispose() }
})

test("uninstall preserves pre-existing builtin disable and install keeps custom options", () => {
  const f = fixture()
  try {
    const cli = join(f.config, "cli.json")
    writeFileSync(cli, JSON.stringify({ plugins: ["-opencode.notifications", { package: entry, options: { sound: false } }] }))
    manage("install", f.config, f.home)
    expect(readConfig(join(f.config, "opencode.json")).data.plugins).toContainEqual({ package: entry, options: { sound: false } })
    manage("uninstall", f.config, f.home)
    expect(readConfig(cli).data.plugins).toEqual(["-opencode.notifications"])
  } finally { f.dispose() }
})

test("invalid config is rejected before any old files are removed", () => {
  const f = fixture()
  try {
    mkdirSync(join(f.config, "plugins"))
    const old = join(f.config, "plugins/opencode-plugin-alarm.js")
    writeFileSync(old, "legacy")
    writeFileSync(join(f.config, "cli.json"), "{broken}")
    expect(() => manage("install", f.config, f.home)).toThrow()
    expect(existsSync(old)).toBe(true)
  } finally { f.dispose() }
})
