import { Plugin } from "@opencode/plugin"
import { setupServer } from "./server"
export default Plugin.define({ id: "opencode.alarm", setup: setupServer })
