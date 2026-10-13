import { test, expect } from "bun:test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { exec } from "../src/process"

test("separate processes atomically reserve the same notice across restarts", async () => {
  const directory = await mkdtemp(join(tmpdir(), "alarm-test-dedupe-"))
  const module = join(import.meta.dir, "../src/dedupe.ts")
  const code = `import { createDedupe } from ${JSON.stringify(module)};
    import { appendFile } from "node:fs/promises";
    await createDedupe(process.argv[1]).run("same-server-event", async () => { await appendFile(process.argv[1] + "/sent.txt", "sent\\n") });`
  try {
    await Promise.all([1, 2, 3, 4].map(() => exec(process.execPath, ["--eval", code, directory])))
    expect(await readFile(join(directory, "sent.txt"), "utf8")).toBe("sent\n")
    await exec(process.execPath, ["--eval", code, directory])
    expect(await readFile(join(directory, "sent.txt"), "utf8")).toBe("sent\n")
  } finally { await rm(directory, { recursive: true, force: true }) }
})
