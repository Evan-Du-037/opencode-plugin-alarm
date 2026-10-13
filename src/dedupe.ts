import { mkdir, open, rm, readdir, stat, rmdir } from "node:fs/promises"
import { createHash } from "node:crypto"
import { join } from "node:path"
import { homedir } from "node:os"

export const defaultStateDir = join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "opencode-alarm")
export async function removeDedupe(directory = defaultStateDir) {
  const root = join(directory, "sent")
  for (const name of await readdir(root).catch(() => [])) {
    if (/^[0-9a-f]{64}$/.test(name)) await rm(join(root, name), { force: true })
  }
  await rmdir(root).catch(() => {})
  await rmdir(directory).catch(() => {})
}
export function createDedupe(directory = defaultStateDir) {
  const root = join(directory, "sent")
  let cleanupAt = 0
  return {
    async run(key: string, send: () => Promise<void>): Promise<boolean> {
      await mkdir(root, { recursive: true, mode: 0o700 })
      if (Date.now() > cleanupAt) {
        cleanupAt = Date.now() + 3_600_000
        for (const name of await readdir(root)) {
          if (!/^[0-9a-f]{64}$/.test(name)) continue
          const path = join(root, name)
          const info = await stat(path).catch(() => undefined)
          if (info && Date.now() - info.mtimeMs > 7 * 86_400_000) await rm(path, { force: true })
        }
      }
      const path = join(root, createHash("sha256").update(key).digest("hex"))
      try { const file = await open(path, "wx", 0o600); await file.close() }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") return false; throw error }
      // Reserve before sending: even separate plugin instances/processes cannot both win.
      try { await send(); return true }
      catch (error) { await rm(path, { force: true }); throw error }
    },
  }
}
