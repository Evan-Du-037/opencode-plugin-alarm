import { test, expect } from "bun:test"
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parse } from "jsonc-parser"
import { manage, readConfig, entry, updateEntries } from "../scripts/manage"

function fixture() {
  const home = mkdtempSync(join(tmpdir(), "alarm-manage-"))
  const config = join(home, "config")
  mkdirSync(config)
  return { home, config, dispose: () => rmSync(home, { recursive: true, force: true }) }
}

test("install registers on the server only, cleans only owned files, preserves JSONC, is idempotent, uninstalls", () => {
  const f = fixture()
  try {
    const cli = join(f.config, "cli.json")
    const server = join(f.config, "opencode.json")
    writeFileSync(cli, '{\n  // keep this comment\n  "plugins": ["other-plugin"],\n  "animations": false,\n}\n')
    const plugins = join(f.config, "plugins")
    mkdirSync(join(plugins, "asset/notifiers/build.app"), { recursive: true })
    writeFileSync(join(plugins, "opencode-plugin-alarm.js"), "legacy")
    writeFileSync(join(plugins, "unrelated.ts"), "keep")
    writeFileSync(join(plugins, "asset/other.png"), "keep")
    writeFileSync(join(f.home, ".opencode-alarm-plugin.log"), "legacy log")
    writeFileSync(server, '{"plugins":["opencode-plugin-alarm","other-server"]}')
    manage("install", f.config, f.home)
    const once = readFileSync(cli, "utf8")
    manage("install", f.config, f.home)
    expect(readFileSync(cli, "utf8")).toBe(once)
    expect(once).toContain("keep this comment")
    expect(readConfig(cli).data.animations).toBe(false)
    // The CLI needs no entry of its own; it only keeps the built-in notifier disabled.
    expect(readConfig(cli).data.plugins).toEqual(["other-plugin", "-opencode.notifications"])
    expect(existsSync(join(plugins, "opencode-plugin-alarm.js"))).toBe(false)
    expect(existsSync(join(plugins, "asset/notifiers/build.app"))).toBe(false)
    expect(existsSync(join(f.home, ".opencode-alarm-plugin.log"))).toBe(false)
    expect(existsSync(join(plugins, "asset/other.png"))).toBe(true)
    expect(existsSync(join(plugins, "unrelated.ts"))).toBe(true)
    expect(readConfig(server).data.plugins).toEqual(["other-server", { package: entry, options: {} }])
    manage("uninstall", f.config, f.home)
    expect(readConfig(cli).data.plugins).toEqual(["other-plugin"])
    expect(readConfig(server).data.plugins).toEqual(["other-server"])
  } finally { f.dispose() }
})

test("an older CLI entry is migrated to the server entry with its options, and a pre-existing disable survives", () => {
  const f = fixture()
  try {
    const cli = join(f.config, "cli.json")
    const server = join(f.config, "opencode.json")
    writeFileSync(cli, JSON.stringify({ plugins: ["-opencode.notifications", { package: entry, options: { sound: false } }] }))
    manage("install", f.config, f.home)
    expect(readConfig(server).data.plugins).toEqual([{ package: entry, options: { sound: false } }])
    expect(readConfig(cli).data.plugins).toEqual(["-opencode.notifications"])
    manage("uninstall", f.config, f.home)
    expect(readConfig(cli).data.plugins).toEqual(["-opencode.notifications"])
    // The installer created the server config, so uninstalling removes it again.
    expect(existsSync(server)).toBe(false)
  } finally { f.dispose() }
})

test("a server config without plugins is left untouched when nothing is installed", () => {
  const f = fixture()
  try {
    const cli = join(f.config, "cli.json")
    const server = join(f.config, "opencode.json")
    const text = '{\n  // nothing to do here\n  "model": "x"\n}\n'
    writeFileSync(cli, '{}\n')
    writeFileSync(server, text)
    manage("uninstall", f.config, f.home)
    expect(readFileSync(server, "utf8")).toBe(text)
    expect(readFileSync(cli, "utf8")).toBe("{}\n")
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

test("comments inside the plugins array survive install and uninstall", () => {
  const f = fixture()
  try {
    const cli = join(f.config, "cli.json")
    const server = join(f.config, "opencode.json")
    writeFileSync(cli, `{\n  "plugins": [\n    "-opencode.notifications",\n    // "-opencode.prompt.footer",\n    { "package": "${entry}", "options": {} }\n  ]\n}\n`)
    writeFileSync(server, `{\n  "plugins": [\n    "other-server",\n    // keep this note\n    "second-server",\n    { "package": "${entry}", "options": {} }\n  ]\n}\n`)
    manage("install", f.config, f.home)
    expect(readFileSync(cli, "utf8")).toContain('// "-opencode.prompt.footer",')
    expect(readFileSync(server, "utf8")).toContain("// keep this note")
    expect(readConfig(cli).data.plugins).toEqual(["-opencode.notifications"])
    expect(readConfig(server).data.plugins).toEqual(["other-server", "second-server", { package: entry, options: {} }])
    manage("uninstall", f.config, f.home)
    expect(readFileSync(cli, "utf8")).toContain('// "-opencode.prompt.footer",')
    expect(readFileSync(server, "utf8")).toContain("// keep this note")
    expect(readConfig(server).data.plugins).toEqual(["other-server", "second-server"])
  } finally { f.dispose() }
})

test("array entries are removed and appended without rewriting the array", () => {
  const values = (text: string) => parse(text, [], { allowTrailingComma: true }).plugins
  const block = `{\n  "plugins": [\n    "a", // on a\n    // before b\n    "b",\n    // before c\n    { "package": "c" },\n    // before d\n    { "package": "d" }\n  ]\n}\n`
  const all = ["a", "b", { package: "c" }, { package: "d" }]

  const middle = updateEntries(block, "plugins", all, ["a", { package: "c" }])
  expect(values(middle)).toEqual(["a", { package: "c" }])
  for (const note of ["// on a", "// before b", "// before c", "// before d"]) expect(middle).toContain(note)

  const none = updateEntries(block, "plugins", all, [])
  expect(values(none)).toEqual([])
  for (const note of ["// on a", "// before b", "// before c", "// before d"]) expect(none).toContain(note)

  const single = '{ "plugins": ["a", "b", "c"] // tail\n}\n'
  expect(values(updateEntries(single, "plugins", ["a", "b", "c"], ["a", "c"]))).toEqual(["a", "c"])
  expect(values(updateEntries(single, "plugins", ["a", "b", "c"], ["a", "b"]))).toEqual(["a", "b"])
  expect(values(updateEntries(single, "plugins", ["a", "b", "c"], ["b", "c"]))).toEqual(["b", "c"])
  expect(updateEntries(single, "plugins", ["a", "b", "c"], ["b", "c"])).toContain("// tail")
  expect(values(updateEntries('{ "plugins": ["a"] }\n', "plugins", ["a"], []))).toEqual([])

  const empty = '{\n  "plugins": [\n    // nothing yet\n  ]\n}\n'
  expect(values(updateEntries(empty, "plugins", [], ["x"]))).toEqual(["x"])
  expect(updateEntries(empty, "plugins", [], ["x"])).toContain("// nothing yet")
  expect(updateEntries(empty, "plugins", [], [])).toBe(empty)
  expect(values(updateEntries("{}\n", "plugins", [], ["x"]))).toEqual(["x"])
  expect(updateEntries("{}\n", "plugins", [], [])).toBe("{}\n")
})
