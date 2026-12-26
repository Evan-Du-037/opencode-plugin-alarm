import { Rpc } from "@opencode/plugin/rpc"

// One package, two halves. The server entry implements this contract and the TUI entry
// calls it, so both must be upgraded together. Bump `protocol` whenever they stop
// understanding each other: a TUI half refuses to register against a different one.
export const protocol = 3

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
    // "I am a window. This is the session I show, and whether I am focused."
    presence: {
      input: object({
        id,
        current: id,
        focused: { type: "boolean" },
      }, ["id", "focused"]),
      output: { type: "boolean" },
    },
    // "I am closing. Drop my registration now instead of waiting for it to expire."
    forget: {
      input: object({ id }, ["id"]),
      output: { type: "null" },
    },
  },
  events: {},
})
