// Plugin output stays short and never carries message bodies, tokens or session content.

export function describe(error: unknown): string {
  if (error instanceof Error) return error.message.slice(0, 300)
  if (error && typeof error === "object" && "message" in error) {
    const type = "type" in error && typeof error.type === "string" ? `${error.type}: ` : ""
    return `${type}${String(error.message).slice(0, 300)}`
  }
  return String(error).slice(0, 300)
}

export function warn(message: string, error?: unknown) {
  console.warn(`[opencode.alarm] ${message}${error === undefined ? "" : ` ${describe(error)}`}`)
}
