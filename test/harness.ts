import { EventEmitter } from "node:events"
import type { Context as ServerContext } from "@opencode/plugin/promise/plugin"
import type { Context as TuiContext } from "@opencode/plugin/tui/context"
import type { OpenCodeEvent, SessionInfo, SessionMessageInfo } from "@opencode/client"

// A stand-in for one OpenCode server and any number of terminal windows connected to it.
// The server half of the plugin registers its RPC handlers here, and the window halves
// call them and receive the plugin's events, exactly as the real client does.

type Listener = (event: { type: string; data: unknown }) => void

export async function until(condition: () => boolean, timeout = 2000) {
  const start = Date.now()
  while (!condition()) {
    if (Date.now() - start > timeout) throw new Error("等待条件超时")
    await Bun.sleep(5)
  }
}

export function harness() {
  const sessions = new Map<string, SessionInfo>()
  const messages = new Map<string, SessionMessageInfo[]>()
  const listeners = new Set<Listener>()
  const queue: OpenCodeEvent[] = []
  const subscribed: string[][] = []
  let wake: (() => void) | undefined
  let handlers: Record<string, (input: unknown) => Promise<unknown>> | undefined

  const server = {
    app: { name: "opencode", version: "2.6.4", channel: "latest" },
    location: { directory: "/fixture", project: { id: "project", directory: "/fixture", canonical: "/fixture" } },
    options: {} as Record<string, unknown>,
    rpc: {
      register: async (_definition: unknown, registered: Record<string, (input: unknown) => Promise<unknown>>) => {
        handlers = registered
        return {
          dispose: async () => { handlers = undefined },
          events: {
            emit: async (name: string, data: unknown) => {
              for (const listener of [...listeners]) listener({ type: `rpc.opencode.alarm.${name}`, data })
            },
          },
        }
      },
    },
    event: {
      subscribe: ({ types, signal }: { types?: readonly string[]; signal?: AbortSignal } = {}) => {
        if (types) subscribed.push([...types])
        return {
          async *[Symbol.asyncIterator]() {
            while (!signal?.aborted) {
              const next = queue.shift()
              if (next) { yield next; continue }
              await new Promise<void>(resolve => {
                wake = resolve
                signal?.addEventListener("abort", () => resolve(), { once: true })
              })
              wake = undefined
            }
          },
        }
      },
    },
    session: {
      get: async ({ sessionID }: { sessionID: string }) => {
        const session = sessions.get(sessionID)
        if (!session) throw new Error(`session not found: ${sessionID}`)
        return session
      },
      context: async ({ sessionID }: { sessionID: string }) => messages.get(sessionID) ?? [],
    },
  } as unknown as ServerContext

  // Mirrors the server's dispatch: no registration and unknown methods surface as the
  // same rpc.* errors the real client throws.
  async function call(method: string, input: unknown, options?: { signal?: AbortSignal }) {
    if (!handlers) throw { type: "rpc.unavailable", message: "RPC is unavailable: opencode.alarm" }
    const handler = handlers[method]
    if (!handler) throw { type: "rpc.method_not_found", message: `Unknown RPC method: opencode.alarm.${method}` }
    if (options?.signal?.aborted) throw new DOMException("The operation was aborted.", "AbortError")
    return await handler(input)
  }

  function window(directory = "/fixture") {
    const state = {
      current: undefined as string | undefined,
      tabs: [] as string[],
      tabsEnabled: true,
      roots: new Map<string, string>(),
      toasts: [] as Array<{ title?: string; message: string; variant?: string }>,
      routes: [] as string[],
      focusedTabs: [] as string[],
      presence: [] as Array<Record<string, unknown>>,
      forgotten: 0,
    }
    const renderer = new EventEmitter()
    const context = {
      app: { version: "2.6.4", channel: "latest" },
      options: {},
      location: { directory },
      renderer,
      client: {
        rpc: () => ({
          info: (input: unknown, options?: { signal?: AbortSignal }) => call("info", input, options),
          presence: async (input: Record<string, unknown>, options?: { signal?: AbortSignal }) => {
            state.presence.push(input)
            return call("presence", input, options)
          },
          claim: (input: unknown, options?: { signal?: AbortSignal }) => call("claim", input, options),
          forget: async (input: unknown, options?: { signal?: AbortSignal }) => {
            state.forgotten++
            return call("forget", input, options)
          },
          events: {
            subscribe: (name: string, options?: { signal?: AbortSignal }) => ({
              async *[Symbol.asyncIterator]() {
                const pending: Array<{ type: string; data: unknown }> = []
                let next: (() => void) | undefined
                const listener: Listener = event => {
                  if (event.type !== `rpc.opencode.alarm.${name}`) return
                  pending.push(event)
                  next?.()
                }
                listeners.add(listener)
                try {
                  while (!options?.signal?.aborted) {
                    const event = pending.shift()
                    if (event) { yield event; continue }
                    await new Promise<void>(resolve => {
                      next = resolve
                      options?.signal?.addEventListener("abort", () => resolve(), { once: true })
                    })
                    next = undefined
                  }
                } finally { listeners.delete(listener) }
              },
            }),
          },
        }),
      },
      data: {
        session: { root: (sessionID: string) => state.roots.get(sessionID) ?? sessionID },
        location: { default: () => ({ directory }) },
      },
      ui: {
        router: {
          current: () => state.current ? { type: "session", sessionID: state.current } : { type: "home" },
          navigate: (destination: { sessionID: string }) => { state.current = destination.sessionID; state.routes.push(destination.sessionID) },
        },
        tabs: {
          enabled: () => state.tabsEnabled,
          list: () => state.tabs.map(sessionID => ({ sessionID, active: false, busy: false, attention: false })),
          focus: (sessionID: string) => { state.focusedTabs.push(sessionID); return true },
        },
        toast: { show: (toast: { title?: string; message: string; variant?: string }) => { state.toasts.push(toast) } },
      },
    } as unknown as TuiContext
    return { context, state, renderer }
  }

  return {
    server,
    window,
    subscribed,
    /** The id of the last presence record a window sent. */
    id: (w: { state: { presence: Array<Record<string, unknown>> } }) => w.state.presence.at(-1)!.id as string,
    session(id: string, parentID?: string, title = id) {
      sessions.set(id, { id, parentID, title, agent: "assistant" } as SessionInfo)
    },
    messages(id: string, text: string, messageID = "message-1") {
      messages.set(id, [{ id: messageID, type: "assistant", agent: "assistant", content: [{ type: "text", text }] }] as SessionMessageInfo[])
    },
    /** Queue a server event for the plugin's subscription. */
    emit(event: OpenCodeEvent) {
      queue.push(event)
      wake?.()
    },
    /** Pretend a different server half is registered, for example one speaking another protocol. */
    serve(registered: Record<string, (input: unknown) => Promise<unknown>>) {
      handlers = registered
    },
    registered: () => !!handlers,
  }
}

let sequence = 0
export function event(type: string, data: unknown): OpenCodeEvent {
  return { id: `event-${++sequence}`, type, data } as OpenCodeEvent
}
