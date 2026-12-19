import { randomBytes } from "node:crypto"

// What a terminal window reports about itself while it is open.
export type Presence = { id: string; roots: string[]; current?: string; focused: boolean }

export function validPresence(value: unknown): value is Presence {
  const p = value as Presence | undefined
  return !!p && typeof p === "object"
    && typeof p.id === "string" && /^[0-9a-f]{32}$/.test(p.id)
    && Array.isArray(p.roots) && p.roots.length <= 256
    && p.roots.every(root => typeof root === "string" && root.length <= 256)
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
    /** Is a focused window showing this exact session? */
    focused(sessionID: string) { return live().some(client => client.focused && client.current === sessionID) },
    /** Does this window currently have the root session open? */
    holds(id: string, rootID: string) { return live().some(client => client.id === id && client.roots.includes(rootID)) },
  }
}

export type Activation = { requestID: string; claimed: Promise<string | undefined>; cancel: () => void }

/**
 * One clicked notification. Every window that holds the session may claim it; the first
 * valid claim wins and the rest are told no, so exactly one window reacts.
 */
export function createActivations(timeout = 1500) {
  const pending = new Map<string, { rootID: string; settle: (id: string | undefined) => void; timer: ReturnType<typeof setTimeout> }>()
  return {
    open(rootID: string): Activation {
      const requestID = randomBytes(16).toString("hex")
      let settle: (id: string | undefined) => void = () => {}
      const claimed = new Promise<string | undefined>(resolve => { settle = resolve })
      const timer = setTimeout(() => { pending.delete(requestID); settle(undefined) }, timeout)
      pending.set(requestID, { rootID, settle, timer })
      const cancel = () => {
        if (!pending.delete(requestID)) return
        clearTimeout(timer)
        settle(undefined)
      }
      return { requestID, claimed, cancel }
    },
    claim(requestID: string, id: string, holds: (id: string, rootID: string) => boolean): boolean {
      const request = pending.get(requestID)
      if (!request || !holds(id, request.rootID)) return false
      pending.delete(requestID)
      clearTimeout(request.timer)
      request.settle(id)
      return true
    },
  }
}

export type Runtime = { windows: ReturnType<typeof createWindows>; activations: ReturnType<typeof createActivations> }

// OpenCode loads one server plugin instance per location. They share this state so a
// window registered in one location can answer a click that another location handled.
const key = Symbol.for("opencode.alarm.runtime.v4")
const globals = globalThis as typeof globalThis & { [key]?: Runtime }
export function sharedRuntime(): Runtime {
  return globals[key] ??= { windows: createWindows(), activations: createActivations() }
}
