// What a terminal window reports about itself while it is open.
export type Presence = { id: string; current?: string; focused: boolean }

export function validPresence(value: unknown): value is Presence {
  const p = value as Presence | undefined
  return !!p && typeof p === "object"
    && typeof p.id === "string" && /^[0-9a-f]{32}$/.test(p.id)
    && (p.current === undefined || typeof p.current === "string")
    && typeof p.focused === "boolean"
}

// A window that has not reported for this long is treated as closed.
const lease = 15_000

/** The server's view of every open window. Windows renew their entry with a heartbeat. */
export function createWindows(now = Date.now) {
  const clients = new Map<string, Presence & { updated: number; owner: symbol }>()
  function live() {
    for (const [id, client] of clients) if (now() - client.updated > lease) clients.delete(id)
    return [...clients.values()]
  }
  return {
    put(presence: Presence, owner: symbol) { clients.set(presence.id, { ...presence, updated: now(), owner }) },
    forget(id: string) { clients.delete(id) },
    removeOwner(owner: symbol) { for (const [id, client] of clients) if (client.owner === owner) clients.delete(id) },
    /** Is this window still registered? */
    has(id: string) { return live().some(client => client.id === id) },
    /** Is a focused window showing this exact session? */
    focused(sessionID: string) { return live().some(client => client.focused && client.current === sessionID) },
  }
}

export type Runtime = { windows: ReturnType<typeof createWindows> }

// OpenCode loads one server plugin instance per location. They share this state so a
// window registered in one location still counts when another location decides to notify.
const key = Symbol.for("opencode.alarm.runtime.v5")
const globals = globalThis as typeof globalThis & { [key]?: Runtime }
export function sharedRuntime(): Runtime {
  return globals[key] ??= { windows: createWindows() }
}
