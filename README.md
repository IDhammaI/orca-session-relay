# 会话续航 · Session Relay

一个使用 Orca 原生侧栏的本机聊天恢复插件。网络断开、请求超时或短暂限流后，在**原会话**发送「继续」，或只显示提醒。不会指定新模型，不会新建、重开或接管另一个会话。

**Windows · Orca ≥ 1.4.308 · MIT**　[安装](#安装与切换) · [权限](#权限和边界) · [开发](#本地验证) · [English](#english)

| 动态 | 会话 | 记录 |
| --- | --- | --- |
| 处理提醒、查看进度、最近活动与策略 | 搜索本机聊天，用开关调整监测范围 | 按恢复过程分组，筛选结果、展开时间线 |

首次安装默认暂停。面板跟随 Orca 的主题与字体，无需浏览器或额外构建步骤。

## 选择监测范围

先打开插件面板的「会话」页，选择范围、设置名单，最后再打开「会话监测」。范围设置在本机的各个工作区之间共享。

- **全部监测，排除指定会话**（默认）：包含本机新建的聊天。关掉会话右侧的开关即可排除，点「已暂停」查看名单，重新打开可取消排除。
- **仅监测所选会话**：打开会话右侧的开关即可选入，点「已选」查看名单，关闭开关即可移出。新聊天不会自动加入。空名单不监测任何会话，既不自动发送也不提醒。
- 两份名单分别保存，按会话 ID 匹配，**只使用当前模式对应的名单**。同一聊天可以在两份名单中，切换时另一份名单不生效。关闭总开关会停止所有监测，但保留名单。
- 切换范围会取消所有等待中的重试。排除或移出单个会话只取消该会话的等待项。移出监测范围的任务转入记录。加入或重新纳入只处理之后的新中断，不补发旧任务。已经交给 Orca 的请求无法撤回。
- 「会话」最多列出最近 300 个可识别的本机聊天，以及当前名单中未列出的会话。每份名单最多 300 个，搜索覆盖所有已读取的页，可输入标题、项目、助手或会话 ID。未列出项按 ID 末尾区分。列表范围不限制默认模式下的监测范围。

## 设置与动态

侧栏右上角「设置」和 Orca「设置 → 插件 → 会话续航」都可调整六项：会话监测、监测范围、中断处理方式、重试上限、重试间隔、桌面通知。侧栏修改自动保存，点「管理名单」进入会话页。首页开关与设置同步。侧栏在开启监测、从仅提醒切回自动重试或开启期间切换范围前会要求确认；从 Orca 的通用设置页直接改动会立即生效。如果另一个窗口更改了设置或名单，旧确认会被拒绝，请按最新内容重新确认。

- **自动重试**：只在原聊天发送固定文本「继续」，不传模型参数，不启动或重开会话。除用户主动停止、等待人工确认和额度不足外，任何报错都会重试。默认最多 3 次，等待 5、15、30 秒（逐次延长模式第 5 次及之后每次等待 2 分钟）；支持在 1～999 次间自定义重试上限，或设为无限重试（0）。每次重试都需要明确的新失败轮次，仅会话更新时间变化不会触发下一次重试。成功即结束，达到上限或遇到不可重试错误后只提醒。也可改为固定间隔。
- **仅提醒**：不自动发送消息。关闭桌面通知后仍可在「动态」查看。上限和间隔保留，切回自动重试后生效。
- **动态**：标签只统计需人工处理的提醒。可以取消等待中的重试，或忽略本次提醒（不表示问题已解决）。「会话详情」显示标题、项目、助手和 ID，可暂停该会话监测或将它移出所选名单。不会打开或恢复聊天。「已接收」不代表任务完成。最多 96 个当前任务，队列满时不再为其他会话排队。最近活动显示已结束的恢复，当前任务不会重复出现。
- **记录**：最近 80 条事件按恢复过程归组。可筛选结果、搜索中间步骤的原因，展开查看事件顺序。计数是尝试次数，不是成功次数。旧记录按会话和状态推断，早期事件被清理时可能只显示部分过程。清空针对点击时已有的全部事件（包括筛选范围外的事件），不影响当前任务、两份名单或防重复记录。
- 暂停监测、更改范围或重试策略会取消等待中的重试。单独调整桌面通知或关闭侧栏不会中止监测。发前再次读取设置；若错过计划时间超过 30 秒，不补发。

### 回执与超时

后台最多同时执行 4 个本机 CLI 任务，同一聊天串行核对。只有会话位置和最新记录都明确为 `done` 且末项为可重试错误，才考虑发送。没有可信的新失败轮次时只提醒或忽略重复事件。

- 收到有效请求号后，若仍未收到终态，插件用 `agent wait` 只读核对原请求，最多 4 次。只有 `done` 且 `outcome=success` 表示该请求成功；原会话的明确成功事件也会结束跟踪。
- 15 分钟仍无法确认进度会结束跟踪并释放位置，不会取消原聊天，也不会因此补发。需人工处理的项目保留 6 小时，之后归档到最近记录。重试次数和去重信息独立于记录，最多保留 512 个会话的故障标记。

## 安装与切换

在运行 Orca 的 Windows 电脑上执行。使用本机 Orca CLI；从 Orca 启动的 PowerShell 会提供 `ORCA_CLI_COMMAND`，普通终端可使用已安装的 `orca` 命令。下方 GitHub 命令安装公开版 v1.1.1；试用 v1.3.0 请按照「本地安装」操作。

```powershell
& $env:ORCA_CLI_COMMAND plugin install IDhammaI/orca-session-relay@v1.1.1 --environment local --json
```

1. 首次安装会返回 `approval_required`，此时尚未安装。阅读[权限和边界](#权限和边界)，核对发布者、版本、来源和授权清单。信任该版本后才执行 Orca 返回的带审批指纹的命令。文件改变需重新核对。
2. 在右侧栏打开「会话续航」，选择监测范围。先停用 Agent Auto-Recover 等同类工具，再开启「会话监测」。旧版的“仅提醒”可能只控制重试耗尽后的行为，不能替代停用。
3. 本插件不会迁移其他插件的设置、队列或历史。回退时先暂停本插件，再恢复原来的工具，无需重开聊天。

**本地安装：** 也可以解压发布包，进入包含 `orca-plugin.json` 的目录，执行以下命令。文件夹安装使用 `local.session-relay`，GitHub 安装使用仓库所有者作为发布者。两种来源的设置和名单不共享，切勿同时开启监测。已使用本地版时，用同一来源就地更新以保留设置。

```powershell
& $env:ORCA_CLI_COMMAND plugin inspect . --json
& $env:ORCA_CLI_COMMAND plugin install (Get-Location).Path --environment local --json
& $env:ORCA_CLI_COMMAND plugin open local.session-relay --panel session-relay --environment local --json
```

## 权限和边界

这是 `trusted-worker` 插件。独立 Node.js 进程有当前用户对电脑的访问权限，权限列表不是操作系统沙箱。声明 `agent:read` 接收状态、`settings:own` 管理自身设置、`storage:own` 保存本地状态、`notifications:show` 显示通知。没有终端控制、创建或恢复会话的宿主权限。

后台通过本机 Orca CLI 的 `agent list/show/read --limit 1/send/wait`（其中读取命令只取最后一项）核对会话并按策略发送。只使用本机环境。列表回包可能含消息摘要，状态检查可能读到最后一项正文，仅在内存中处理。存储仅保留会话标识、标题、助手、项目、分类、状态、计数、时间和两份名单中的本机会话 ID，标题可能包含敏感内容。请求号和用于对比错误帧的摘要仅保留在内存中。通知不含标题或原始报错，插件不向其他服务上传数据。重试会继续原任务，可能产生模型费用或触发原任务后续操作。

除用户主动停止、等待人工确认和账号或中转站额度不足外，其他报错都在重试上限内自动重试，包括网络断连、服务繁忙、普通限流、超时，以及登录、权限、请求校验和未知错误；原因只用于展示。即使代理将带错误帧的结束轮次标为 `success`，插件也会按末条记录核对是否需要重试；末条非错误帧的正常完成会直接结束恢复。终端、远端、无法唯一定位的聊天均不发送。依赖 Orca 状态事件，不轮询旧历史。发前重新检查目标、状态和设置，失败或回执未知时不盲目重发。重启不重放旧任务，未完成项会转为人工核对或归档。已被其他工具更换的模型不由本插件还原或锁定。

## 本地验证

在插件根目录运行 `orca plugin types . --json`、`orca plugin validate . --json`、`orca plugin check . --json`、`orca plugin test . --json`。组件场景见 `src/panel.check.ts`，交互和后台测试使用模拟会话，不向真实聊天发送消息。本版使用 Orca 1.4.308、Node.js 26.15.1 和 TypeScript 6.0.3 验证。生成本机类型后，可运行 `tsc -p .` 检查类型。

如需单独查看白名单场景，在 Orca 窗口隐藏或最小化时运行以下命令。该命令使用模拟数据，不安装或启用插件。

```powershell
& $env:ORCA_CLI_COMMAND plugin shot . --scenario selected --panel session-relay --theme dark --width 360 --out selected.png --json
```

## English

Session Relay is a Windows sidebar plugin for local Orca chats. It uses Orca's native controls and theme. Monitoring is **off by default**. Install with the pinned command above, review the exact source and access requested by Orca, disable any other recovery tools, then open **会话续航**. Choose all local chats with exclusions, or an explicit allowlist. An empty allowlist covers no chats.

This is a **trusted Node.js worker**, running with your user account's access to the machine. It reads local agent status and uses the local Orca CLI to check the last entry. In retry mode, any error except a user stop, a pending confirmation, or insufficient quota/credits can send **继续** (“continue”) to that same chat. Each retry needs a new failure, with waits of 5, 15 and 30 seconds by default (capping at 2 minutes per retry from the 5th attempt in backoff mode). Retry limits can be customized from 1 to 999 or set to unlimited (`0`). No model override or new session is requested. Continuing a task can trigger further actions and model charges. Choose **仅提醒** for notifications only. Chat titles and recovery metadata are stored locally; message bodies are not saved by this plugin.

## License

[MIT](LICENSE) · Copyright © 2026 IDhammaI
