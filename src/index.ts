import { Plugin } from "@opencode/plugin/tui"
import { setupAlarm } from "./alarm"

export default Plugin.define({ id: "opencode.alarm", setup: setupAlarm })
