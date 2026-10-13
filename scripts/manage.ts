import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync, rmSync, rmdirSync, lstatSync, readdirSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { setupNative, nativeRoot } from "./setup-native"
import { createRegistry, removeOwnedBundles, defaultBundleDir } from "../src/bundles"
import { removeDedupe } from "../src/dedupe"
import { applyEdits, modify, parse, type ParseError } from "jsonc-parser"

export const entry = pathToFileURL(resolve(import.meta.dir, "..")).href
const disabledBuiltin = "-opencode.notifications"
const agents = ["build", "plan", "explore", "general", "research"]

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

export function updatePlugins(text: string, values: unknown[], key = "plugins"): string {
  return applyEdits(text, modify(text, [key], values, { formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" } }))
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
  const backup = `${cli}.before-opencode-alarm`
  const { text, data } = readConfig(cli)
  const current = plugins(data)
  const legacy = legacyFiles(configDir, home)
  const serverFiles = [...new Set([join(configDir, "opencode.json"), join(configDir, "opencode.jsonc"), join(home, ".opencode/opencode.json"), join(home, ".opencode/opencode.jsonc")])]
  const serverFile = existsSync(join(configDir, "opencode.jsonc")) ? join(configDir, "opencode.jsonc") : join(configDir, "opencode.json")
  const previous = current.find(isAlarm)
  const oldOptions = previous && typeof previous === "object" && "options" in previous ? previous.options : {}
  if (action === "audit") {
    console.log(JSON.stringify({ cli, entry, installed: current.filter(isAlarm), serverInstalled: serverFiles.filter(existsSync).flatMap(file => plugins(readConfig(file).data).filter(isAlarm).map(value => ({ file, value }))), builtinDisabled: current.includes(disabledBuiltin), legacy }, null, 2))
    return
  }

  // Parse every affected config before deleting anything. Keep original formatting/comments.
  const serverEdits: Array<{ file: string; text: string }> = []
  for (const file of serverFiles) {
    if (!existsSync(file) && !(action === "install" && file === serverFile)) continue
    const original = readConfig(file)
    let updated = original.text
    for (const key of ["plugin", "plugins"]) {
      const values = plugins(original.data, key)
      if (values.some(isAlarm)) updated = updatePlugins(updated, values.filter(value => !isAlarm(value)), key)
    }
    if (action === "install" && file === serverFile) {
      const existing = plugins(original.data).find(isAlarm)
      const options = existing && typeof existing === "object" && "options" in existing ? existing.options : oldOptions
      updated = updatePlugins(updated, [...plugins(original.data).filter(value => !isAlarm(value)), { package: entry, options }])
    }
    if (updated !== original.text) serverEdits.push({ file, text: updated })
  }

  let next = current.filter(value => !isAlarm(value))
  if (action === "install") {
    if (!existsSync(backup)) writeAtomic(backup, text)
    if (!next.includes(disabledBuiltin)) next.push(disabledBuiltin)
    next.push({ package: entry, options: {} })
  } else if (existsSync(backup)) {
    const before = plugins(readConfig(backup).data)
    if (!before.includes(disabledBuiltin)) next = next.filter(value => value !== disabledBuiltin)
  }
  const output = updatePlugins(text, next)
  if (output !== text) writeAtomic(cli, output)
  for (const edit of serverEdits) {
    if (action === "install" && existsSync(edit.file) && !existsSync(`${edit.file}.before-opencode-alarm`))
      writeAtomic(`${edit.file}.before-opencode-alarm`, readFileSync(edit.file, "utf8"))
    writeAtomic(edit.file, edit.text)
  }
  removeLegacy(configDir, home)
  if (action === "uninstall") {
    rmSync(backup, { force: true })
    for (const file of serverFiles) rmSync(`${file}.before-opencode-alarm`, { force: true })
  }
  console.log(action === "install" ? `已注册 ${entry}\n运行 opencode reload 载入服务端插件，再重新打开 OpenCode 终端并运行 /alarm-test。` : "已卸载通知插件；其他配置保留。")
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
