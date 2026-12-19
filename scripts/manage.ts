import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync, rmSync, rmdirSync, lstatSync, readdirSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { setupNative, nativeRoot } from "./setup-native"
import { createRegistry, removeOwnedBundles, defaultBundleDir } from "../src/bundles"
import { removeDedupe } from "../src/dedupe"
import { applyEdits, createScanner, modify, parse, parseTree, SyntaxKind, type Node, type ParseError } from "jsonc-parser"

export const entry = pathToFileURL(resolve(import.meta.dir, "..")).href
const disabledBuiltin = "-opencode.notifications"
const agents = ["build", "plan", "explore", "general", "research"]
const formatting = { insertSpaces: true, tabSize: 2, eol: "\n" }
const trivia = new Set<SyntaxKind>([SyntaxKind.Trivia, SyntaxKind.LineBreakTrivia, SyntaxKind.LineCommentTrivia, SyntaxKind.BlockCommentTrivia])

export function readConfig(file: string): { text: string; data: Record<string, unknown> } {
  const text = existsSync(file) ? readFileSync(file, "utf8") : "{}\n"
  const errors: ParseError[] = []
  const data = parse(text, errors, { allowTrailingComma: true })
  if (errors.length || !data || typeof data !== "object" || Array.isArray(data)) throw new Error(`配置无法解析，未修改：${file}`)
  return { text, data }
}

function target(value: unknown): string | undefined {
  if (typeof value === "string") return value
  if (value && typeof value === "object" && "package" in value && typeof value.package === "string") return value.package
}

export function isAlarm(value: unknown): boolean {
  const name = target(value)
  if (!name) return false
  return name === entry || name === "opencode.alarm" || /^opencode-plugin-alarm(?:@[^/]+)?$/.test(name)
    || /(?:^|\/)opencode-plugin-alarm(?:\/?|\.(?:js|ts)|\/(?:src|dist)\/index\.(?:js|ts))$/.test(name)
}

function plugins(data: Record<string, unknown>, key = "plugins"): unknown[] {
  if (data[key] === undefined) return []
  if (!Array.isArray(data[key])) throw new Error(`${key} 必须是数组，未修改配置`)
  return data[key]
}

function entries(data: Record<string, unknown>, key: string): unknown[] | undefined {
  return Array.isArray(data[key]) ? data[key] as unknown[] : undefined
}

function arrayNode(text: string, key: string): Node | undefined {
  const tree = parseTree(text, [], { allowTrailingComma: true })
  const property = tree?.children?.find(child => child.type === "property" && child.children?.[0]?.value === key)
  const value = property?.children?.[1]
  return value?.type === "array" ? value : undefined
}

// The comma that follows the value ending at `from`, skipping comments and whitespace.
function commaAfter(text: string, from: number): number {
  const scanner = createScanner(text, false)
  scanner.setPosition(from)
  for (let token = scanner.scan(); token !== SyntaxKind.EOF; token = scanner.scan()) {
    if (token === SyntaxKind.CommaToken) return scanner.getTokenOffset()
    if (!trivia.has(token)) break
  }
  return -1
}

// [start, end) widened to whole lines when the text sits on lines of its own.
function ownLines(text: string, start: number, end: number) {
  let from = start
  let to = end
  while (from > 0 && (text[from - 1] === " " || text[from - 1] === "\t")) from--
  if (from === 0 || text[from - 1] === "\n") start = from
  while (to < text.length && (text[to] === " " || text[to] === "\t")) to++
  if (text[to] === "\n") end = to + 1
  else if (text[to] === "\r" && text[to + 1] === "\n") end = to + 2
  return { offset: start, length: end - start, content: "" }
}

// Removes one array entry by text range, so comments written next to it survive.
function removeEntry(text: string, key: string, index: number): string {
  const children = arrayNode(text, key)?.children
  const node = children?.[index]
  if (!children || !node) return text
  const start = node.offset
  const end = node.offset + node.length
  if (children[index + 1]) {
    const comma = commaAfter(text, end)
    return applyEdits(text, [ownLines(text, start, comma < 0 ? end : comma + 1)])
  }
  const previous = children[index - 1]
  const comma = previous ? commaAfter(text, previous.offset + previous.length) : -1
  const edits = comma >= 0 ? [{ offset: comma, length: 1, content: "" }] : []
  return applyEdits(text, [...edits, ownLines(text, start, end)])
}

function insertEntry(text: string, key: string, value: unknown): string {
  if (!arrayNode(text, key)) return applyEdits(text, modify(text, [key], [value], { formattingOptions: formatting }))
  return applyEdits(text, modify(text, [key, -1], value, { formattingOptions: formatting, isArrayInsertion: true }))
}

/**
 * Turns the array at `key` from `current` into `next`, which must be `current` with some
 * entries dropped and new ones appended. Entries are removed and added one by one instead
 * of rewriting the array, so comments inside it stay where they were.
 */
export function updateEntries(text: string, key: string, current: unknown[], next: unknown[]): string {
  const drop: number[] = []
  let kept = 0
  current.forEach((value, index) => {
    if (kept < next.length && JSON.stringify(value) === JSON.stringify(next[kept])) kept++
    else drop.push(index)
  })
  let updated = text
  for (const index of drop.reverse()) updated = removeEntry(updated, key, index)
  for (const value of next.slice(kept)) updated = insertEntry(updated, key, value)
  return updated
}

// True when nothing but an empty plugin list would remain, so a file this installer
// created can be removed again instead of being left behind.
function emptyConfig(text: string): boolean {
  const data = parse(text) as Record<string, unknown> | undefined
  if (!data || typeof data !== "object" || Array.isArray(data)) return false
  return Object.entries(data).every(([key, value]) => key === "plugins" && Array.isArray(value) && value.length === 0)
}

function writeAtomic(file: string, text: string) {
  mkdirSync(dirname(file), { recursive: true })
  const temporary = `${file}.alarm-${process.pid}.tmp`
  try {
    writeFileSync(temporary, text, { mode: 0o600 })
    renameSync(temporary, file)
  } finally { rmSync(temporary, { force: true }) }
}

export function legacyFiles(configDir: string, home: string): string[] {
  const result: string[] = []
  for (const dir of [join(configDir, "plugins"), join(configDir, "plugin"), join(home, ".opencode/plugins"), join(home, ".opencode/plugin")]) {
    result.push(join(dir, "opencode-plugin-alarm.js"), join(dir, "opencode-plugin-alarm.ts"))
    // The README also documented alarm.js. Only remove it when its content matches our old plugin.
    const alias = join(dir, "alarm.js")
    if (existsSync(alias) && readFileSync(alias, "utf8").includes(".opencode-alarm-plugin.log")) result.push(alias)
    for (const agent of agents) result.push(join(dir, `asset/${agent}.png`), join(dir, `asset/notifiers/${agent}.app`))
    result.push(join(dir, "bin/terminal-notifier.app"))
  }
  result.push(join(home, ".opencode-alarm-plugin.log"))
  return result.filter(path => existsSync(path))
}

function removeLegacy(configDir: string, home: string) {
  for (const file of legacyFiles(configDir, home)) {
    rmSync(file, { recursive: lstatSync(file).isDirectory(), force: true })
    console.log(`删除旧文件：${file}`)
  }
  for (const base of [join(configDir, "plugins"), join(configDir, "plugin"), join(home, ".opencode/plugins"), join(home, ".opencode/plugin")]) {
    for (const dir of [join(base, "asset/notifiers"), join(base, "asset"), join(base, "bin")]) {
      // Only remove empty directories; unrelated plugins/assets remain intact.
      try {
        if (readdirSync(dir).every(name => name === ".DS_Store")) {
          rmSync(join(dir, ".DS_Store"), { force: true })
          rmdirSync(dir)
        }
      } catch { /* non-empty or absent */ }
    }
  }
}

export function manage(action: string, configDir: string, home = homedir()) {
  if (!["audit", "install", "uninstall"].includes(action)) throw new Error("用法：bun scripts/manage.ts audit|install|uninstall [--config-dir PATH]")
  const cli = join(configDir, "cli.json")
  const cliBackup = `${cli}.before-opencode-alarm`
  const serverFile = existsSync(join(configDir, "opencode.jsonc")) ? join(configDir, "opencode.jsonc") : join(configDir, "opencode.json")
  const serverFiles = [...new Set([serverFile, join(configDir, "opencode.json"), join(configDir, "opencode.jsonc"), join(home, ".opencode/opencode.json"), join(home, ".opencode/opencode.jsonc")])]

  // Parse every affected file before deleting or changing anything. Keep original formatting/comments.
  const original = readConfig(cli)
  const current = plugins(original.data)
  const servers = serverFiles.filter(existsSync).map(file => ({ file, ...readConfig(file) }))
  const legacy = legacyFiles(configDir, home)
  const previous = [...servers.flatMap(server => plugins(server.data)), ...current].find(isAlarm)
  const oldOptions = previous && typeof previous === "object" && "options" in previous ? previous.options : {}

  if (action === "audit") {
    console.log(JSON.stringify({
      cli, server: serverFile, entry,
      serverInstalled: servers.flatMap(server => plugins(server.data).filter(isAlarm).map(value => ({ file: server.file, value }))),
      cliInstalled: current.filter(isAlarm),
      builtinDisabled: current.includes(disabledBuiltin),
      legacy,
    }, null, 2))
    return
  }

  // The server registration is the only one needed: the CLI loads the TUI half of every
  // plugin its server loads. Options from an older CLI entry are migrated to the server entry.
  const serverEdits: Array<{ file: string; text: string }> = []
  for (const server of servers) {
    const canonical = server.file === serverFile
    const registered = plugins(server.data).filter(isAlarm)
    // Already registered with this exact package: leave the entry, its options and its position untouched.
    if (canonical && action === "install" && registered.length === 1 && target(registered[0]) === entry) continue
    let updated = server.text
    for (const key of ["plugin", "plugins"]) {
      const values = entries(server.data, key)
      if (values) updated = updateEntries(updated, key, values, values.filter(value => !isAlarm(value)))
    }
    if (canonical && action === "install") {
      const existing = registered.find(value => typeof value === "object" && value !== null && "options" in value) as { options?: unknown } | undefined
      updated = insertEntry(updated, "plugins", { package: entry, options: existing?.options ?? oldOptions })
    }
    if (updated !== server.text) serverEdits.push({ file: server.file, text: updated })
  }
  if (action === "install" && !existsSync(serverFile)) serverEdits.push({ file: serverFile, text: insertEntry("{}\n", "plugins", { package: entry, options: oldOptions }) })

  // The CLI keeps no entry of its own; it only keeps the built-in notifier disabled.
  let next = current.filter(value => !isAlarm(value))
  if (action === "install") {
    if (!next.includes(disabledBuiltin)) next.push(disabledBuiltin)
  } else if (existsSync(cliBackup)) {
    const before = plugins(readConfig(cliBackup).data)
    if (!before.includes(disabledBuiltin)) next = next.filter(value => value !== disabledBuiltin)
  }
  const output = updateEntries(original.text, "plugins", current, next)

  if (action === "install" && !existsSync(cliBackup)) writeAtomic(cliBackup, original.text)
  if (output !== original.text) writeAtomic(cli, output)
  for (const edit of serverEdits) {
    const backup = `${edit.file}.before-opencode-alarm`
    if (action === "uninstall" && !existsSync(backup) && emptyConfig(edit.text)) { rmSync(edit.file, { force: true }); continue }
    if (action === "install" && existsSync(edit.file) && !existsSync(backup)) writeAtomic(backup, readFileSync(edit.file, "utf8"))
    writeAtomic(edit.file, edit.text)
  }
  removeLegacy(configDir, home)
  if (action === "uninstall") {
    rmSync(cliBackup, { force: true })
    for (const file of serverFiles) rmSync(`${file}.before-opencode-alarm`, { force: true })
  }
  console.log(action === "install" ? `已注册 ${entry}\n服务端会自动重新加载插件；请重新打开所有 OpenCode 终端窗口。` : "已卸载通知插件；其他配置保留。")
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const flag = args.indexOf("--config-dir")
  if (flag >= 0 && !args[flag + 1]) throw new Error("--config-dir 缺少路径")
  const configDir = flag >= 0 ? resolve(args[flag + 1]) : join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "opencode")
  const canonical = existsSync(join(configDir, "opencode.jsonc")) ? "opencode.jsonc" : "opencode.json"
  const previous = plugins(readConfig(join(configDir, canonical)).data).find(isAlarm)
    || plugins(readConfig(join(configDir, "cli.json")).data).find(isAlarm)
  const previousOptions = previous && typeof previous === "object" && "options" in previous ? previous.options as Record<string, unknown> : {}
  const agentDir = typeof previousOptions.agentsDir === "string" ? previousOptions.agentsDir : join(configDir, "agents")
  const bundleDir = typeof previousOptions.bundleDir === "string" ? previousOptions.bundleDir : flag >= 0 ? join(configDir, "alarm-apps") : defaultBundleDir
  if (args[0] === "install") {
    await setupNative()
    const registry = createRegistry(agentDir, bundleDir)
    try { await registry.refresh() } finally { await registry.dispose() }
  }
  // Keep test installations inside their explicit temporary directory.
  manage(args[0] || "audit", configDir, flag >= 0 ? configDir : homedir())
  if (args[0] === "uninstall") {
    await removeOwnedBundles(bundleDir)
    if (typeof previousOptions.stateDir === "string") await removeDedupe(previousOptions.stateDir)
    else if (flag < 0) await removeDedupe()
    if (flag < 0) rmSync(nativeRoot, { recursive: true, force: true })
  }
}
