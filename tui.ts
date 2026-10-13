import { Plugin } from "@opencode/plugin/tui"
import { setupTui } from "./src/tui"
export default Plugin.define({ id: "opencode.alarm", setup: setupTui })
