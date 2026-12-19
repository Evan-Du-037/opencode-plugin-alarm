// The OpenCode releases this plugin is built and tested against. The RPC contract and the
// TUI context changed inside the 2.x line, so an older 2.x is not supported.
export const minimum = "2.6.4"
export const nextMajor = "3.0.0"

function parts(version: string): number[] | undefined {
  const match = /^\s*(\d+)\.(\d+)\.(\d+)/.exec(version)
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined
}

function compare(a: number[], b: number[]): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1
  return 0
}

export function supported(version: string): boolean {
  const current = parts(version)
  const low = parts(minimum)!
  const high = parts(nextMajor)!
  return !!current && compare(current, low) >= 0 && compare(current, high) < 0
}

export function unsupportedMessage(version: string): string {
  return `本插件针对 OpenCode ${minimum} 至 ${nextMajor} 之前的版本开发和测试，当前为 ${version}，可能无法正常工作。`
}
