import { createServer, request } from "node:http"
import { randomBytes } from "node:crypto"
import { chmod, mkdtemp, rm } from "node:fs/promises"
import { existsSync } from "node:fs"
import { join, basename, dirname, resolve } from "node:path"
import { tmpdir } from "node:os"

export type Presence = { id: string; socket: string; token: string; roots: string[]; current?: string; focused: boolean }
export type Destination = { sessionID: string; rootID: string }

export function validPresence(value: unknown): value is Presence {
  const p = value as Presence | undefined
  return !!p && /^[0-9a-f]{32}$/.test(p.id) && /^[0-9a-f]{48}$/.test(p.token)
    && typeof p.socket === "string" && basename(p.socket) === "window.sock"
    && /^opencode-alarm-window-[\w-]+$/.test(basename(dirname(p.socket)))
    && resolve(dirname(dirname(p.socket))) === resolve(tmpdir())
    && Array.isArray(p.roots) && p.roots.length <= 256 && p.roots.every(id => typeof id === "string" && id.length <= 256)
    && (p.current === undefined || typeof p.current === "string") && typeof p.focused === "boolean"
}

export async function requestWindow(p: Presence, destination: Destination): Promise<boolean> {
  if (!existsSync(p.socket)) return false
  return new Promise(resolve => {
    const req = request({ socketPath: p.socket, path: "/" + p.token, method: "POST", timeout: 1500 }, res => {
      res.resume()
      resolve(res.statusCode === 204)
    })
    // Once delivery is uncertain, do not activate a second window as well.
    req.on("timeout", () => { resolve(true); req.destroy() })
    req.on("error", (error: NodeJS.ErrnoException) => resolve(!["ECONNREFUSED", "ENOENT"].includes(error.code || "")))
    req.end(JSON.stringify(destination))
  })
}

export function createWindows(send = requestWindow, now = Date.now) {
  const clients = new Map<string, Presence & { updated: number; owner: symbol }>()
  function live() {
    for (const [id, p] of clients) if (now() - p.updated > 15_000) clients.delete(id)
    return [...clients.values()]
  }
  return {
    put(p: Presence, owner: symbol) { clients.set(p.id, { ...p, updated: now(), owner }) },
    forget(id: string) { clients.delete(id) },
    removeOwner(owner: symbol) { for (const [id, p] of clients) if (p.owner === owner) clients.delete(id) },
    focused(sessionID: string) { return live().some(p => p.focused && p.current === sessionID) },
    async activate(destination: Destination) {
      for (const p of live().filter(p => p.roots.includes(destination.rootID))) {
        if (await send(p, destination)) return true
      }
      return false
    },
  }
}

// Location-scoped server plugins share the current server process's window list.
const symbol = Symbol.for("opencode.alarm.windows.v3")
const globals = globalThis as typeof globalThis & { [symbol]?: ReturnType<typeof createWindows> }
export function serverWindows() { return globals[symbol] ??= createWindows() }

export async function createWindowBridge(activate: (destination: Destination) => Promise<boolean>) {
  const directory = await mkdtemp(join(tmpdir(), "opencode-alarm-window-"))
  await chmod(directory, 0o700)
  const socket = join(directory, "window.sock")
  const token = randomBytes(24).toString("hex")
  const id = randomBytes(16).toString("hex")
  const server = createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/" + token) { res.writeHead(404).end(); return }
    let body = ""
    try {
      for await (const chunk of req) {
        body += chunk.toString()
        if (body.length > 4096) { res.writeHead(413).end(); return }
      }
      const input = JSON.parse(body)
      if (typeof input.sessionID !== "string" || typeof input.rootID !== "string") { res.writeHead(400).end(); return }
      const accepted = await activate(input)
      res.writeHead(accepted ? 204 : 410).end()
    } catch { res.writeHead(500).end() }
  })
  try {
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(socket, resolve) })
  } catch (error) {
    await rm(directory, { recursive: true, force: true })
    throw error
  }
  return {
    id, socket, token,
    async dispose() {
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
      await rm(directory, { recursive: true, force: true })
    },
  }
}
