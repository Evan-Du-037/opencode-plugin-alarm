# OpenCode Alarm

[English](README.md) | **简体中文**

适用于本机 macOS / OpenCode v2 的通知插件，已在 **2.0.26** 验证。回复完成、权限请求、表单问题和执行失败会触发通知。agent 的大写首字母和颜色直接来自 Markdown。

## 多窗口与后台会话

同一个插件包含两个入口：

- **服务端入口**运行在 OpenCode 已有的后台服务器进程中，统一接收事件、发送系统通知。
- **TUI 入口**随每个终端客户端加载，只登记当前打开的会话和处理跳转，不再独立发送事件通知。

不额外安装通知守护进程、LaunchAgent 或 VS Code 扩展。`terminal-notifier` 仍是发送通知时调用的短暂辅助程序。

| 场景 | 行为 |
| --- | --- |
| 会话没有被任何窗口打开 | 仍提醒；点击只关闭通知，不启动应用或新窗口。 |
| 一个窗口打开会话 | 点击切回这个客户端中的会话，并激活其终端窗口。 |
| 多个窗口打开同一会话 | 只发送一条通知；点击选择其中一个仍可用的窗口。 |
| 发出通知后窗口已关闭或会话标签已关闭 | 点击时重新检查，尝试其他匹配窗口；没有则不做任何操作。 |
| 任一窗口正在前台显示该会话 | 默认不发送完成通知；权限、问题和错误仍提醒。 |

**Terminal** 按 TTY 查找对应窗口/标签页；首次可能需要系统允许控制 Terminal。找不到目标时不激活其他窗口。**VS Code** 通过启动目录唤回工作区，保持窗口级跳转；不保证多个同目录 VS Code 窗口或多个内置终端标签页之间的精确定位。

窗口每两秒登记一次，超过 15 秒未更新的记录失效；点击还会向客户端确认该会话仍打开。窗口回调使用受随机令牌保护的私有 Unix socket。通知参数不再附带无条件的 `-activate` 或 `-open`。

服务端按完成消息 ID、权限请求 ID、表单 ID 去重。原子文件创建保证重复插件实例和多个进程之间也只有一个发送者，记录保留七天，避免重载后重发。记录只保存哈希文件名，不保存正文。不同消息即使文字相同，也可正常分别通知。

## 安装与升级

需要 macOS、Bun，以及 Xcode Command Line Tools 中的 Swift 编译器。首次安装需要下载 terminal-notifier。

```sh
npm ci
./install.sh
opencode reload
```

随后**退出并重新打开所有已有 OpenCode TUI 窗口**。升级前的旧 TUI 实例仍可能自行发送通知，全部重开才能完整切换到新机制。

安装器在 `~/.config/opencode/opencode.json(c)` 注册服务端入口，并在 `cli.json` 禁用内置 `opencode.notifications`。CLI 会加载服务端所加载插件的 TUI 半边，因此不再保留自己的条目；旧版 CLI 条目会被移除，其中的通知选项迁移到服务端条目。配置只改插件相关条目，保留其他设置和注释，首次修改前保留 `.before-opencode-alarm` 备份。

安装还会清理 v1 的旧 JS、固定图片、通知器和旧日志。代码直接从项目目录加载，请保留该目录。

服务端部分必须运行在发送通知的这台 Mac 上。本版本针对本机共享服务器；连接远程服务器时不能用远端插件控制本机通知。`--standalone` 的私有服务器随客户端退出时，通知插件也随它退出。

## 动态 agent 图标

读取 `~/.config/opencode/agents/**/*.md`，或 `XDG_CONFIG_HOME/opencode/agents`。例如 `assistant.md`：

```markdown
---
color: "#f55c4b"
---
你的 agent 提示词……
```

通知显示红色 **A**。文件名决定 agent 名称和大写首字母，六位十六进制 `color` 决定字母颜色。不需要手工准备图片，也没有固定 agent 清单。目录变化会触发刷新，每次发送前也会重新读取；增删 agent、修改颜色不需要重装或重启。缺少颜色时为灰色，找不到 Markdown 的 agent 显示灰色 **O**。

macOS 通知左侧使用发送应用的图标，因此插件自动在 `~/Applications/OpenCode Alarm/` 生成各主 agent（frontmatter 不是 `mode: subagent` 的文件；`disabled: true` 的文件同样跳过，与 OpenCode 行为一致）的轻量 `.app`，删除 agent 时清理对应应用。子 agent 不单独生成应用：其完成本就不提醒，权限请求用兜底的灰色 **O**。这些应用不是常驻服务，不出现在 Dock。不同 agent 首次发通知时可能需要各自允许一次系统通知权限。

## 配置

通知选项现在写在 **`opencode.json(c)` 的服务端插件条目**中：

```json
{
  "package": "file:///你的项目路径/opencode-plugin-alarm",
  "options": {
    "completionWhen": "blurred",
    "sound": true,
    "previewLength": 120
  }
}
```

| 选项 | 默认值 | 含义 |
| --- | --- | --- |
| `completionWhen` | `"blurred"` | 没有前台窗口显示此会话时提醒完成；`"always"` 总是提醒。 |
| `sound` | `true` | 通知声音。 |
| `previewLength` | `120` | 正文预览长度，范围 20–240。 |
| `agentsDir` | 自动发现 | agent Markdown 目录绝对路径。 |
| `bundleDir` | `~/Applications/OpenCode Alarm` | 生成通知应用的绝对路径。 |
| `stateDir` | `~/.cache/opencode-alarm` | 去重记录目录，遵循 `XDG_CACHE_HOME`。多个服务器实例应共享此目录。 |

不再使用窗口端的 `scope`、`backend`：事件通知统一由本机服务端发送。改插件配置后执行 `opencode reload`；改 agent Markdown 无需重载。重载服务端或其退出后，旧通知的点击回调可能已失效，此时只关闭通知。

## 验证与卸载

```sh
npm run typecheck
npm test
npm run audit
npm run test:notification
```

最后一条仅验证系统显示及 assistant 图标，点击没有额外行为。自动化测试覆盖多进程竞争、同内容不同消息、无窗口通知、多个窗口选一、发送后关闭窗口、焦点、权限去重、动态 agent 文件和配置迁移。

卸载前关闭各个 TUI，然后执行：

```sh
npm run uninstall:plugin
opencode reload
```

卸载删除两端注册、生成应用、去重记录和项目 `.native/` 缓存，恢复安装前内置通知是否禁用的状态。其他配置不被备份整体覆盖。源代码和 `node_modules` 保留。

安装、测试的临时文件会清理。`.native/`、`~/Applications/OpenCode Alarm/` 和去重缓存是正常运行所需的文件。

## 接口依据

- [OpenCode 服务端插件事件订阅](https://opencode.ai/v2/docs/build/plugins/#events)
- [服务端与 TUI 的插件 RPC](https://opencode.ai/v2/docs/build/plugins/rpc/)
- [CLI 插件接口](https://opencode.ai/v2/docs/build/plugins/cli/)
- [terminal-notifier 3.1.0](https://github.com/julienXX/terminal-notifier/releases/tag/3.1.0)

MIT
