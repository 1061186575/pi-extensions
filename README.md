# Pi Agent Extensions

[Pi Agent](https://pi.dev/) 是一种面向开发者的极简 `AI Agent` 框架，`Extensions` 可以扩展和定制 `Pi Agent` 的功能。


## [safe-extension.ts](agent/extensions/safe-extension.ts)

> 防止 Agent 执行危险命令

一个**工具安全调用**的扩展，挂在 pi 的 `tool_call` 生命周期事件上，在工具真正执行前决定「直接放行」还是「请用户确认」。基础只读操作（`ls`、`cat`、`head` 等）自动放行，其他命令要求人工确认。

### 当前行为

#### 1. 启动提示

在 `session_start` 时通过 `ctx.ui.notify()` 提示「自定义安全扩展已加载！」，用于确认扩展已生效。

#### 2. bash 命令：安全命令免确认

`safeBashCommand(command)` 只自动放行可明确识别的简单命令：

- 基础工具白名单：`ls pwd cat head tail wc grep echo whoami df du stat basename dirname cut tr`。
- 支持普通参数、单引号和双引号参数；保留空参数和参数内的空格。
- 管道、`;`、`&`、`&&`、`||`、换行、重定向、命令替换、进程替换、变量展开、通配符、注释和反斜杠转义均要求确认。即使特殊字符位于引号内，也保守地要求确认。
- 自动放行时，将程序固定为 `/bin` 或 `/usr/bin` 中经过真实路径检查的系统可执行文件，并重新引用参数，避免 `PATH` 中的同名程序冒充。
- 显式可执行路径必须精确匹配上述系统目录下的白名单程序；`/tmp/ls`、`./ls` 及其他目录中的同名符号链接均要求确认。

`git`（包括 `git status`）、`rg`（支持预处理器及配置文件）、`find`、`curl`、`sed`、`awk`、解释器、包管理器和构建工具统一要求确认。系统程序不存在或无法验证时也要求确认。Windows 下暂不自动放行 Bash 命令。

#### 3. 文件工具：只允许工作区内路径

非 bash 工具（`read` / `edit` / `write` 等）的 `input.path` 会先解析为绝对路径，再检查目录归属和真实路径。相对路径、`@` 前缀、`~`、`file://` 和 Pi 的 Unicode 空格规范化均会处理。

- 同名前缀目录、`..` 越界以及指向工作区外的符号链接要求确认。
- `write` 创建新文件时检查最近的已有父目录；悬空链接、链接循环及其他无法验证的路径要求确认。
- `read` / `edit` 的目标必须已存在，避免 Pi 自动尝试其他文件名变体后访问未检查的路径。
- 工作区本身可以是符号链接；工作区内部指向内部文件的链接可以正常使用。

此处的目录约束作用于文件工具。Bash 中已允许的只读工具仍可以读取工作区外的文件；扩展不提供操作系统级文件隔离，也无法消除检查后文件或链接被并发替换的竞态。

#### 4. 确认流程与「拒绝原因」

`confirmCall(event)`：

1. 弹出确认框：`bash 命令, 确认执行？` 或 `非工作区文件, 确认执行？`
2. 用户同意 → 返回 `undefined`，工具正常执行
3. 用户拒绝 → 弹出输入框「已拒绝执行 / 可输入拒绝原因（直接回车跳过）」
   - 填写了原因 → `{ block: true, reason: "用户阻止工具调用, 原因：xxx" }`
   - 直接回车或按 Esc 取消 → `{ block: true, reason: "用户阻止工具调用" }`

把原因回传给模型，模型就能据此调整方案，而不是只收到一句笼统的拒绝提示。

### 回归测试

使用 Node.js 22.19+ 的内置测试运行器，无需安装测试依赖：

```bash
npm test
```

测试文件：[`tests/safe-extension.test.mjs`](tests/safe-extension.test.mjs)。测试通过模拟 `tool_call` 和确认框验证命令策略，通过临时目录及真实符号链接验证路径边界；危险命令样例不会实际执行。

| 操作 | 结果 |
| --- | --- |
| `ls -la`、`cat 'a file.txt'` | 使用可信系统程序执行，无确认 |
| `pwd && ls`、`pwd & touch marker`、`cat <(touch marker)` | 要求确认 |
| `find . -delete`、`git reset --hard`、`node script.js` | 要求确认 |
| `/tmp/untrusted/ls` | 要求确认 |
| 工作区内相对路径、内部链接、`write` 创建新文件 | 无确认 |
| 同名前缀目录、`..` 越界、外部链接、悬空链接 | 要求确认 |


## [webstorm-theme.json](agent/themes/webstorm-theme.json)

> 一个像 WebStorm 的定制主题

交互模式下输入 /settings，在主题选项中直接切换：

```bash
/settings

  ...
  TUI mode                          regular
  Fullscreen exit output            transcript
  Fullscreen scrollbar              auto
  Fullscreen copy on select         true
→ Theme                             webstorm-theme
```
