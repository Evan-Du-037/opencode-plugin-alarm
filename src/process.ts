import { execFile } from "node:child_process"

export function exec(file: string, args: string[], options: { signal?: AbortSignal; timeout?: number; env?: NodeJS.ProcessEnv } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 10_000, maxBuffer: 512 * 1024, ...options }, (error, stdout, stderr) => {
      if (error) reject(new Error(`${file}: ${stderr.trim() || error.message}`))
      else resolve(stdout)
    })
  })
}

export function shellQuote(value: string): string { return "'" + value.replaceAll("'", "'\\''") + "'" }
