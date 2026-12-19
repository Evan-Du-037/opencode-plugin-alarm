#!/bin/zsh
# End-to-end check against a private OpenCode server: the real server half, the real TUI
# half, a real macOS notification and a simulated click that must return to the session.
#
#   zsh scripts/e2e.sh              full run: shows a desktop notification and clicks it
#   zsh scripts/e2e.sh --no-notify  stop once the TUI window has registered; no notification
#   zsh scripts/e2e.sh --keep       keep the temporary directory (logs, TUI capture)
#
# Environment: E2E_PORT (45999), E2E_RELAY_PORT (45998).
#
# A private server keeps the user's shared background service out of the test. That server
# always requires a password, so the server, `opencode api` and the TUI all get the same
# OPENCODE_SERVER_PASSWORD (Basic auth, user name "opencode"); without it every request is
# answered with 401. The TUI connects through a logging TCP relay, because the server does
# not log successful plugin RPC responses.
#
# Isolation: data, cache, state and the server config live in a temporary directory.
# XDG_CONFIG_HOME is deliberately left alone. The plugin reads its agents from there and
# keeps the per-agent icon bundles in ~/Applications/OpenCode Alarm; with an empty agents
# directory the first notification would delete the existing bundles.
set -u

notify=1
keep=0
for arg in "$@"; do
  case $arg in
    --no-notify) notify=0 ;;
    --keep) keep=1 ;;
    *) echo "未知参数：$arg" >&2; exit 2 ;;
  esac
done

for tool in opencode python3 curl openssl lsof ps; do
  command -v $tool >/dev/null 2>&1 || { echo "缺少 $tool" >&2; exit 1; }
done

here=$(cd "$(dirname "$0")" && pwd) || exit 1
repo=$(cd "$here/.." && pwd) || exit 1
port=${E2E_PORT:-45999}
relay_port=${E2E_RELAY_PORT:-45998}
base=http://127.0.0.1:$port
front=http://127.0.0.1:$relay_port
tmp=${TMPDIR:-/tmp}
tmp=${tmp%/}
for p in $port $relay_port; do
  if lsof -nP -iTCP:$p -sTCP:LISTEN >/dev/null 2>&1; then
    echo "端口 $p 已被占用，可用 E2E_PORT / E2E_RELAY_PORT 更换" >&2
    exit 1
  fi
done

root=$(mktemp -d "$tmp/opencode-alarm-e2e.XXXXXX") || exit 1
server_pid=""; relay_pid=""; tui_pid=""; capture_pid=""; sid=""; fid=""
cleaned=0
cleanup() {
  [ "$cleaned" = 1 ] && return
  cleaned=1
  [ -n "$capture_pid" ] && kill $capture_pid 2>/dev/null
  [ -n "$tui_pid" ] && kill $tui_pid 2>/dev/null
  [ -n "$relay_pid" ] && kill $relay_pid 2>/dev/null
  if [ -n "$sid" ]; then
    [ -n "$fid" ] && opencode api --server $base delete "/api/session/$sid/form/$fid" >/dev/null 2>&1
    opencode api --server $base delete "/api/session/$sid" >/dev/null 2>&1
  fi
  [ -n "$server_pid" ] && kill $server_pid 2>/dev/null
  sleep 0.5
  [ -n "$server_pid" ] && kill -9 $server_pid 2>/dev/null
  if [ "$keep" = 1 ]; then
    echo "临时目录保留在 $root"
  elif [[ $root == */opencode-alarm-e2e.* ]]; then
    rm -rf "$root"
  fi
}
trap cleanup EXIT

wait_for() {  # wait_for <tries> <command...>; 0.25s between tries
  local tries=$1; shift
  local i
  for (( i = 0; i < tries; i++ )); do
    "$@" && return 0
    sleep 0.25
  done
  return 1
}

diagnose() {
  echo "--- 中继日志（最后 15 行）---" >&2
  tail -15 "$root/relay.log" 2>/dev/null >&2
  echo "--- 服务器日志中的插件告警 ---" >&2
  grep -i "\[opencode.alarm\]\|failed to load plugin\|plugin operation failed" "$root/server.log" 2>/dev/null | tail -10 | cut -c1-300 >&2
  echo "--- TUI 输出中的错误提示 ---" >&2
  grep -a -i -o ".\{0,40\}opencode.alarm.\{0,120\}\|.\{0,40\}requires a password.\{0,60\}" "$root/tui.out" 2>/dev/null | head -5 >&2
}

summary() {
  echo
  echo "--- 服务端插件 ---"
  curl -s --max-time 3 "${auth[@]}" --get --data-urlencode "location%5Bdirectory%5D=$repo" "$base/api/plugin" 2>/dev/null | python3 -c '
import sys, json
for plugin in json.load(sys.stdin).get("data", []):
    if plugin.get("id") == "opencode.alarm":
        print("  ", json.dumps(plugin, ensure_ascii=False))'
  echo "--- TUI 经中继发出的请求 ---"
  awk '{ print $2, $3 }' "$root/relay.log" 2>/dev/null | sed -E 's/\?.*//' | sort | uniq -c | sort -rn | head -20
}

# Private server: its own data, cache, state and a config that registers only this plugin.
mkdir -p "$root"/{data,cache,state,config}
cat > "$root/config/opencode.json" <<JSON
{
  "\$schema": "https://opencode.ai/config.json",
  "plugins": [
    { "package": "file://$repo", "options": {} }
  ]
}
JSON
export XDG_DATA_HOME=$root/data XDG_CACHE_HOME=$root/cache XDG_STATE_HOME=$root/state
export OPENCODE_CONFIG_DIR=$root/config
export OPENCODE_SERVER_PASSWORD=$(openssl rand -hex 24)
auth=(-u "opencode:$OPENCODE_SERVER_PASSWORD")

cd "$repo" || exit 1
opencode serve --port $port --print-logs > "$root/server.log" 2>&1 &
server_pid=$!

ready() { curl -sf --max-time 2 "${auth[@]}" "$base/api/info" >/dev/null 2>&1 }
wait_for 160 ready || { echo "私有服务器 40 秒内没有就绪" >&2; tail -5 "$root/server.log" >&2; exit 1; }
echo "私有服务器已就绪：$base"

# The TUI half is loaded from the server's plugin list, so wait until the server half is
# active there before the window starts; otherwise the first reconciliation sees nothing.
plugin_ready() {
  curl -sf --max-time 3 "${auth[@]}" --get --data-urlencode "location%5Bdirectory%5D=$repo" "$base/api/plugin" 2>/dev/null | python3 -c '
import sys, json
plugins = json.load(sys.stdin).get("data", [])
ok = any(p.get("id") == "opencode.alarm"
         and p.get("state", {}).get("status") == "active"
         and p.get("features", {}).get("tui")
         for p in plugins)
sys.exit(0 if ok else 1)'
}
wait_for 160 plugin_ready || { echo "服务端插件 40 秒内没有激活" >&2; diagnose; exit 1; }
echo "服务端插件已激活（opencode.alarm，active，tui）"

: > "$root/relay.log"
python3 "$here/e2e-relay.py" $relay_port $port "$root/relay.log" > "$root/relay.err" 2>&1 &
relay_pid=$!
front_ready() { curl -sf --max-time 2 "${auth[@]}" "$front/api/info" >/dev/null 2>&1 }
wait_for 40 front_ready || { echo "中继没有就绪" >&2; cat "$root/relay.err" >&2; exit 1; }

payload=$(python3 -c 'import json, sys; print(json.dumps({"title": "E2E 通知跳转测试", "location": {"directory": sys.argv[1]}}))' "$repo")
sid=$(opencode api --server $base post /api/session --data "$payload" 2>/dev/null | python3 -c 'import sys, json; print(json.load(sys.stdin)["data"]["id"])' 2>/dev/null)
[ -n "$sid" ] || { echo "创建会话失败" >&2; exit 1; }
echo "会话：$sid"

python3 "$here/e2e-pty.py" "$repo" 60 "$root/tui.out" --server $front --session $sid &
tui_pid=$!
presence() { grep -q "POST /api/rpc/opencode.alarm/presence" "$root/relay.log" 2>/dev/null }
wait_for 120 presence || { echo "TUI 窗口 30 秒内没有登记 presence" >&2; diagnose; exit 1; }
echo "TUI 窗口已登记 presence"

if [ "$notify" = 0 ]; then
  summary
  echo
  echo "已停在通知之前（--no-notify）：窗口登记正常，未发送通知。"
  exit 0
fi

# A notification is short-lived, so record the command lines of terminal-notifier while the
# form is created. The click command carries the socket of the click server that this
# private server opened, which is how it is told apart from the user's other notifications.
: > "$root/capture.txt"
clicks_before=$(ls -d "$tmp"/opencode-alarm-click-* 2>/dev/null | sort)
(
  for (( i = 0; i < 800; i++ )); do
    ps -axo args= | grep "[t]erminal-notifier" >> "$root/capture.txt"
    sleep 0.01
  done
) &
capture_pid=$!
sleep 0.3

form=$(opencode api --server $base post "/api/session/$sid/form" --data '{"title":"E2E 测试表单","fields":[{"key":"answer","type":"string","title":"请输入"}]}' 2>/dev/null)
fid=$(print -r -- "$form" | python3 -c 'import sys, json; print(json.load(sys.stdin)["data"]["id"])' 2>/dev/null)
[ -n "$fid" ] || { echo "创建表单失败：$form" >&2; exit 1; }
echo "表单：$fid"

command=""
for (( i = 0; i < 120; i++ )); do
  clicks_after=$(ls -d "$tmp"/opencode-alarm-click-* 2>/dev/null | sort)
  while IFS= read -r dir; do
    [ -n "$dir" ] || continue
    candidate=$(grep -F -- "$dir" "$root/capture.txt" 2>/dev/null | grep -o "/usr/bin/curl .*http://localhost/[0-9a-f]\{48\}" | tail -1)
    [ -n "$candidate" ] && { command=$candidate; break; }
  done < <(comm -13 <(printf '%s\n' "$clicks_before") <(printf '%s\n' "$clicks_after"))
  [ -n "$command" ] && break
  sleep 0.25
done
kill $capture_pid 2>/dev/null; capture_pid=""
if [ -z "$command" ]; then
  echo "30 秒内没有捕获到通知的 click 命令" >&2
  diagnose
  exit 1
fi
echo "click 命令：$command"

# Run the click command exactly as the notification centre would.
sh -c "$command"
click_status=$?

claim() { grep -q "POST /api/rpc/opencode.alarm/claim" "$root/relay.log" 2>/dev/null }
wait_for 40 claim
claims=$(grep -c "POST /api/rpc/opencode.alarm/claim" "$root/relay.log" 2>/dev/null)
claims=${claims:-0}

summary
echo
echo "--- 结果 ---"
echo "presence 登记：成功"
echo "click 退出码：$click_status"
echo "claim 次数：$claims（应为 1）"
if [ "$click_status" = 0 ] && [ "$claims" = 1 ]; then
  echo "E2E 通过：通知已发送，点击被唯一一个窗口接管。"
  exit 0
fi
echo "E2E 失败" >&2
diagnose
exit 1
