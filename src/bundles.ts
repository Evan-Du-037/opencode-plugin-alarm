import { readFile, writeFile, mkdir, cp, rm, readdir, rename, mkdtemp, stat, rmdir } from "node:fs/promises"
import { existsSync, watch } from "node:fs"
import { createHash } from "node:crypto"
import { join, resolve } from "node:path"
import { homedir } from "node:os"
import { readAgents, fallback, type Agent } from "./agents"
import { exec } from "./process"

const nativeRoot = resolve(import.meta.dir, "../.native")
const register = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
export const defaultAgentDir = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "opencode/agents")
export const defaultBundleDir = join(homedir(), "Applications/OpenCode Alarm")
const idFor = (name: string) => "agent-" + createHash("sha256").update(name).digest("hex").slice(0, 16)
const xml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;")

async function removeBundle(root: string, name: string) {
  const app = join(root, name)
  if (!/^agent-[0-9a-f]{16}\.app$/.test(name) || !existsSync(join(app, "Contents/Resources/agent.json"))) return
  await exec(register, ["-u", app]).catch(() => {})
  await rm(app, { recursive: true, force: true })
  await rm(join(root, name.replace(/\.app$/, ".registered")), { force: true })
}

export async function removeOwnedBundles(root = defaultBundleDir) {
  for (const name of await readdir(root).catch(() => [])) await removeBundle(root, name)
  // Keep a directory containing anything not owned by this plugin.
  await rmdir(root).catch(() => {})
}

async function buildBundle(agent: Agent, root: string): Promise<string> {
  const id = idFor(agent.name)
  const destination = join(root, id + ".app")
  const registered = join(root, id + ".registered")
  const fingerprint = JSON.stringify({ ...agent, version: "3.1.0", renderer: 2 })
  if (existsSync(registered) && (await readFile(join(destination, "Contents/Resources/agent.json"), "utf8").catch(() => "")) === fingerprint) return destination
  if (!existsSync(join(nativeRoot, "letter-icon"))) throw new Error("通知组件未安装，请运行 ./install.sh")
  await mkdir(root, { recursive: true })
  const staging = await mkdtemp(join(root, ".prepare-"))
  const app = join(staging, "notifier.app")
  try {
    await cp(join(nativeRoot, "terminal-notifier.app"), app, { recursive: true })
    await exec(join(nativeRoot, "letter-icon"), [agent.letter, agent.color, join(app, "Contents/Resources/Agent.icns")])
    const plist = `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>local.opencode.alarm.${id}</string>
<key>CFBundleName</key><string>OpenCode ${xml(agent.name)}</string>
<key>CFBundleDisplayName</key><string>OpenCode ${xml(agent.name)}</string>
<key>CFBundleExecutable</key><string>terminal-notifier</string>
<key>CFBundleIconFile</key><string>Agent</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>3.1.0</string>
<key>CFBundleShortVersionString</key><string>3.1.0</string>
<key>LSUIElement</key><true/><key>NSPrincipalClass</key><string>NSApplication</string>
<key>LSMinimumSystemVersion</key><string>10.14</string>
</dict></plist>`
    await writeFile(join(app, "Contents/Info.plist"), plist)
    await writeFile(join(app, "Contents/Resources/agent.json"), fingerprint)
    await exec("/usr/bin/codesign", ["--force", "--deep", "--sign", "-", app])
    await rm(destination, { force: true, recursive: true })
    await rename(app, destination)
    await exec(register, ["-f", destination])
    await writeFile(registered, fingerprint)
    return destination
  } finally { await rm(staging, { force: true, recursive: true }) }
}

export async function makeBundle(agent: Agent, root: string): Promise<string> {
  await mkdir(root, { recursive: true })
  const lock = join(root, `.${idFor(agent.name)}.lock`)
  const deadline = Date.now() + 30_000
  while (true) {
    try { await mkdir(lock); break } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
      const info = await stat(lock).catch(() => undefined)
      if (info && Date.now() - info.mtimeMs > 60_000) { await rm(lock, { recursive: true, force: true }); continue }
      if (Date.now() > deadline) throw new Error("通知图标正在被另一个客户端更新，请稍后重试")
      await new Promise(resolve => setTimeout(resolve, 50))
    }
  }
  try { return await buildBundle(agent, root) }
  finally { await rm(lock, { recursive: true, force: true }) }
}

export function createRegistry(directory = defaultAgentDir, root = defaultBundleDir, build = makeBundle) {
  let agents = new Map<string, Agent>()
  let serial = Promise.resolve()
  let closed = false
  let watcher: ReturnType<typeof watch> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  function refresh() {
    serial = serial.catch(() => {}).then(async () => {
      if (closed) return
      agents = await readAgents(directory)
      const current = [fallback, ...agents.values()]
      for (const agent of current) { if (closed) return; await build(agent, root) }
      const allowed = new Set(current.map(agent => idFor(agent.name) + ".app"))
      for (const name of await readdir(root).catch(() => [])) {
        if (/^agent-[0-9a-f]{16}\.app$/.test(name) && !allowed.has(name)) {
          await removeBundle(root, name)
        }
      }
    })
    return serial
  }
  try {
    watcher = watch(directory, { recursive: true }, () => {
      clearTimeout(timer)
      timer = setTimeout(() => { void refresh().catch(() => {}) }, 200)
    })
  } catch { /* Missing directory: each notification still reads it again. */ }
  return {
    refresh,
    async get(name?: string) {
      // Read on every send too, so missed watcher events cannot leave stale colors/agents.
      await refresh()
      const agent = (name && agents.get(name)) || fallback
      return { agent, app: join(root, idFor(agent.name) + ".app") }
    },
    async dispose() { closed = true; clearTimeout(timer); watcher?.close(); await serial.catch(() => {}) },
  }
}
