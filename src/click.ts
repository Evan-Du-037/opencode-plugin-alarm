import { createServer } from "node:http"
import { randomBytes } from "node:crypto"
import { mkdtemp, chmod, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { shellQuote } from "./process"

export async function createClickServer(onClick: (sessionID?: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "opencode-alarm-click-"))
  await chmod(directory, 0o700)
  const socket = join(directory, "click.sock")
  const actions = new Map<string, { sessionID?: string; time: number }>()
  const server = createServer((request, response) => {
    const key = request.url?.slice(1) || ""
    const action = actions.get(key)
    if (request.method !== "POST" || !action || Date.now() - action.time > 86_400_000) {
      response.writeHead(404).end(); return
    }
    actions.delete(key)
    response.writeHead(204).end()
    void onClick(action.sessionID).catch(() => {})
  })
  try {
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(socket, resolve) })
  } catch (error) {
    server.close()
    await rm(directory, { recursive: true, force: true })
    throw error
  }
  return {
    command(sessionID?: string) {
      const key = randomBytes(24).toString("hex")
      actions.set(key, { sessionID, time: Date.now() })
      if (actions.size > 1024) actions.delete(actions.keys().next().value!)
      return `/usr/bin/curl --silent --fail --max-time 3 --unix-socket ${shellQuote(socket)} --request POST http://localhost/${key}`
    },
    async dispose() {
      actions.clear()
      await new Promise<void>(resolve => server.close(() => resolve()))
      await rm(directory, { recursive: true, force: true })
    },
    socket,
  }
}
