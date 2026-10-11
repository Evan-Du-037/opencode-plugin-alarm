import { test, expect } from "bun:test"
import { request } from "node:http"
import { existsSync } from "node:fs"
import { createClickServer } from "../src/click"

function post(socketPath: string, path: string, method = "POST") {
  return new Promise<number>((resolve, reject) => {
    const req = request({ socketPath, path, method }, response => { response.resume(); resolve(response.statusCode!) })
    req.on("error", reject); req.end()
  })
}

test("clicks route to exactly one session through a private one-use socket token", async () => {
  const clicked: Array<string | undefined> = []
  const server = await createClickServer(async id => { clicked.push(id) })
  try {
    const command = server.command("session-one")
    const path = "/" + command.split("http://localhost/")[1]
    expect(await post(server.socket, "/wrong")).toBe(404)
    expect(await post(server.socket, path, "GET")).toBe(404)
    expect(await post(server.socket, path)).toBe(204)
    expect(clicked).toEqual(["session-one"])
    expect(await post(server.socket, path)).toBe(404)
  } finally { await server.dispose() }
  expect(existsSync(server.socket)).toBe(false)
})
