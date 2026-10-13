import { Rpc } from "@opencode/plugin/rpc"

// A single package has a server entry and a TUI entry. No extra daemon.
export const Alarm = Rpc.define({
  id: "opencode.alarm",
  events: {},
  methods: {
    presence: {
      input: {
        type: "object", additionalProperties: false,
        properties: {
          id: { type: "string" }, socket: { type: "string" }, token: { type: "string" },
          roots: { type: "array", items: { type: "string" }, maxItems: 256 },
          current: { type: "string" }, focused: { type: "boolean" },
        },
        required: ["id", "socket", "token", "roots", "focused"],
      },
      output: { type: "boolean" },
    },
    forget: { input: { type: "string" }, output: { type: "null" } },
    test: { input: { type: "object", properties: { sessionID: { type: "string" } }, additionalProperties: false }, output: { type: "null" } },
  },
})
