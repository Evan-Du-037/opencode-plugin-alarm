# OpenCode Alarm

适用于 OpenCode v2 的 macOS 通知插件，已在 OpenCode **2.0.26** 上验证加载。模型回复完成、请求权限、提出表单问题或执行失败时发送通知。

## 安装

需要 macOS、Bun，以及 Xcode Command Line Tools 中的 Swift 编译器。首次安装需要下载 terminal-notifier。

```sh
npm ci
./install.sh
```

安装脚本会下载并校验 terminal-notifier 3.1.0，编译字母图标生成器，然后在 `~/.config/opencode/cli.json` 注册本项目目录。保留其他插件和设置，并禁用内置 `opencode.notifications`，避免双重通知。原始 CLI 配置备份为 `cli.json.before-opencode-alarm`。

安装同时清理旧版 alarm 的入口、固定 PNG、agent 通知器、旧 terminal-notifier 和 `~/.opencode-alarm-plugin.log`。新版本直接使用本项目代码，请保留项目目录；不再复制 JS 到旧 `plugins/` 目录。

重新启动 OpenCode，在聊天中输入 `/alarm-test`。看到通知后点击，检查回跳。每个 agent 首次发送通知时，macOS 可能要求允许该 agent 的通知；如果首次未发出，允许后再测试一次。

## 动态 agent 图标

从 `~/.config/opencode/agents/**/*.md` 读取 agent；设置了 `XDG_CONFIG_HOME` 时遵循该目录。文件名决定 agent 名称和大写首字母，YAML frontmatter 的 `color` 决定字母颜色。例如 `assistant.md`：

```markdown
---
color: "#f55c4b"
---
你的 agent 提示词……
```

该 agent 显示红色 **A**。不需要手工准备图片，也没有固定 agent 清单。插件监听目录变化，每次发通知前还会重新读取目录，因此新增、删除、改名、修改颜色不需要改代码、重装插件或重启 OpenCode。删除 agent 后，其生成的通知应用也会清理。

颜色支持六位十六进制 `#RRGGBB`；缺少或无效时使用灰色。找不到对应 Markdown 的内置 agent 使用灰色 **O**。嵌套目录按相对路径匹配 agent 名称。

macOS 通知左侧是发送应用的图标，因此插件自动生成每个 agent 对应的轻量 `.app`。它们存放在 `~/Applications/OpenCode Alarm/`，不出现在 Dock 中，不是常驻后台服务。不同 agent 可能需要各自允许一次通知权限。

## 点击通知

通知中保存对应聊天的一次性回调。点击后，仍在运行的 OpenCode 客户端切换到该聊天，并激活原终端应用。

- **macOS Terminal**：按启动 OpenCode 的 TTY 查找并选择窗口及标签页。首次可能需要允许控制 Terminal；拒绝时退回只激活 Terminal。
- **VS Code**：打开启动目录以唤回对应工作区窗口。仅使用 OpenCode 插件不能保证选中多个内置终端中的具体标签页。

OpenCode 已退出时，旧通知不能恢复其进程。回调仅使用本机私有 Unix socket，不监听 TCP 端口；不写聊天历史日志。

## 配置

在 `cli.json` 中修改安装器创建的条目：

```json
{
  "package": "file:///你的项目路径/opencode-plugin-alarm",
  "options": {
    "completionWhen": "blurred",
    "scope": "tabs",
    "subagents": true,
    "sound": true,
    "previewLength": 120
  }
}
```

| 选项 | 默认值 | 含义 |
| --- | --- | --- |
| `completionWhen` | `"blurred"` | 终端失去焦点后才提醒回复完成；`"always"` 总是提醒。终端未报告焦点时仍提醒。 |
| `scope` | `"tabs"` | 仅提醒此客户端当前聊天、打开的标签页及其子会话；`"all"` 接收所有可见会话事件，多个客户端可能重复通知。 |
| `subagents` | `true` | 是否提醒子 agent 的完成和失败；权限请求仍提醒。 |
| `sound` | `true` | 通知声音。 |
| `previewLength` | `120` | 正文预览长度，范围 20–240。 |
| `agentsDir` | 自动发现 | 覆盖 agent Markdown 目录的绝对路径。 |
| `bundleDir` | `~/Applications/OpenCode Alarm` | 自动生成通知应用的绝对路径。 |
| `backend` | `"macos"` | `"terminal"` 改用 OpenCode 的终端通知协议，仅适用于支持该协议的终端，不提供本插件的图标和点击回调。 |

权限、问题和失败提醒不受焦点限制。通知按事件去重，不使用全局时间防抖，避免不同聊天或 agent 的通知互相吞掉。更改插件配置后需重新打开 OpenCode；修改 agent 文件不需要。

## 检查与卸载

```sh
npm run typecheck
npm test
npm run audit
npm run test:notification
```

最后一条仅验证系统通知及 assistant 图标；完整回跳请在真实 OpenCode 聊天中运行 `/alarm-test`。自动化测试覆盖 v2 事件、去重、焦点、子会话、动态 agent 文件、一次性回调及配置迁移。窗口/标签页实际回跳仍需在使用的终端中验收。

卸载前退出运行中的 OpenCode，然后执行：

```sh
npm run uninstall:plugin
```

卸载移除插件注册、自动生成的通知应用和项目 `.native/` 缓存，并恢复安装前内置通知是否禁用的状态。其他配置保留，不用整份备份覆盖。仓库源代码和 `node_modules` 保留，方便重新安装。

安装所用的下载、Swift 编译缓存及测试目录会自动清理。`.native/` 和 `~/Applications/OpenCode Alarm/` 是正常运行所需文件，不是遗留临时文件。

## 实现依据

- [OpenCode v2 CLI 插件接口](https://opencode.ai/v2/docs/build/plugins/cli/)
- [terminal-notifier 3.1.0](https://github.com/julienXX/terminal-notifier/releases/tag/3.1.0)

MIT
