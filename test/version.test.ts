import { test, expect } from "bun:test"
import { minimum, nextMajor, supported } from "../src/version"

test("only the OpenCode releases the plugin was built for are supported", () => {
  expect(supported(minimum)).toBe(true)
  expect(supported("2.6.5")).toBe(true)
  expect(supported("2.10.0")).toBe(true)
  expect(supported("2.6.4-dev.1")).toBe(true)
  expect(supported("2.6.3")).toBe(false)
  expect(supported("2.0.26")).toBe(false)
  expect(supported(nextMajor)).toBe(false)
  expect(supported("4.0.0")).toBe(false)
  expect(supported("unknown")).toBe(false)
  expect(supported("")).toBe(false)
})
