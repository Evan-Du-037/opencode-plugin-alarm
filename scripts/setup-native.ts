import { mkdir, readFile, writeFile, rm, cp, mkdtemp } from "node:fs/promises"
import { existsSync } from "node:fs"
import { createHash } from "node:crypto"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"
import { exec } from "../src/process"

export const nativeRoot = resolve(import.meta.dir, "../.native")
const version = "3.1.0"
const digest = "e969d4ae20287da1ba55495ae31dcedd8e9069deb8ce4eed24f6561a5fc3e4d5"

export async function setupNative() {
  if (process.platform !== "darwin") throw new Error("此插件的可点击 agent 通知需要 macOS")
  await mkdir(nativeRoot, { recursive: true })
  const installed = join(nativeRoot, "terminal-notifier.app")
  const stamp = join(nativeRoot, "version")
  if (!existsSync(installed) || (await readFile(stamp, "utf8").catch(() => "")) !== version) {
    const temporary = await mkdtemp(join(tmpdir(), "opencode-alarm-download-"))
    try {
      const response = await fetch(`https://github.com/julienXX/terminal-notifier/releases/download/${version}/terminal-notifier-${version}.zip`, { signal: AbortSignal.timeout(60_000) })
      if (!response.ok) throw new Error(`下载通知器失败：${response.status}`)
      const bytes = Buffer.from(await response.arrayBuffer())
      if (createHash("sha256").update(bytes).digest("hex") !== digest) throw new Error("通知器校验失败，未安装")
      const archive = join(temporary, "notifier.zip")
      await writeFile(archive, bytes)
      await exec("/usr/bin/ditto", ["-x", "-k", archive, temporary])
      await rm(installed, { force: true, recursive: true })
      await cp(join(temporary, "terminal-notifier.app"), installed, { recursive: true })
      await cp(join(temporary, "README.markdown"), join(nativeRoot, "terminal-notifier-LICENSE-and-README.md"))
      await writeFile(stamp, version)
    } finally { await rm(temporary, { recursive: true, force: true }) }
  }
  const source = resolve(import.meta.dir, "../native/LetterIcon.swift")
  const hash = createHash("sha256").update(await readFile(source)).digest("hex")
  const compilerStamp = join(nativeRoot, "icon-version")
  if (!existsSync(join(nativeRoot, "letter-icon")) || (await readFile(compilerStamp, "utf8").catch(() => "")) !== hash) {
    const moduleCache = await mkdtemp(join(tmpdir(), "opencode-alarm-swift-"))
    try {
      await exec("/usr/bin/swiftc", ["-O", "-module-cache-path", moduleCache, source, "-o", join(nativeRoot, "letter-icon")], { timeout: 60_000 })
      await writeFile(compilerStamp, hash)
    } finally { await rm(moduleCache, { recursive: true, force: true }) }
  }
}

if (import.meta.main) await setupNative()
