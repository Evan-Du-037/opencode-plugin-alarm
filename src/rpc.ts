import { Rpc } from "@opencode/plugin/rpc"

// One package, two halves. The server entry implements this contract and the TUI entry
// calls it, so both must be upgraded together. Bump `protocol` whenever they stop
// understanding each other: a TUI half refuses to register against a different one.
export const protocol = 2

const id = { type: "string" } as const
const object = <Properties extends Record<string, unknown>>(properties: Properties, required: (keyof Properties)[]) => ({
  type: "object" as const,
  additionalProperties: false as const,
  properties,
  required,
})

export const Alarm = Rpc.define({
  id: "opencode.alarm",
  methods: {
    // "Which protocol do you speak?" Lets a window detect a stale server half.
    info: {
      input: { type: "object", additionalProperties: false },
      output: object({ protocol: { type: "number" } }, ["protocol"]),
    },
    // "I am a window. These are the root sessions I have open, the one I show, and whether I am focused."
    presence: {
      input: object({
        id,
        roots: { type: "array", items: id, maxItems: 256 },
        current: id,
        focused: { type: "boolean" },
      }, ["id", "roots", "focused"]),
      output: { type: "boolean" },
    },
    // "I still hold the session of activation request X. May I take the click?" The first valid claim wins.
    claim: {
      input: object({ requestID: id, id }, ["requestID", "id"]),
      output: { type: "boolean" },
    },
    // "I am closing. Drop my registration now instead of waiting for it to expire."
    forget: {
      input: object({ id }, ["id"]),
      output: { type: "null" },
    },
  },
  events: {
    // Server -> every window: the notification for this session was clicked.
    activate: {
      schema: object({ requestID: id, sessionID: id, rootID: id }, ["requestID", "sessionID", "rootID"]),
    },
  },
})
