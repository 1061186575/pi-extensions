# Pi Agent Extensions

[Pi Agent](https://pi.dev/) 是一种面向开发者的极简 `AI Agent` 框架，`Extensions` 可以扩展和定制 `Pi Agent` 的功能。


## [safe-extension.ts](agent/extensions/safe-extension.ts)

> 防止 Agent 执行危险命令

一个**工具安全调用**的扩展，挂在 pi 的 `tool_call` 生命周期事件上，在工具真正执行前决定「直接放行」还是「请用户确认」。目的是让日常只读操作（`ls`、`curl`、`git status` 等）不再打断流程，同时对可能破坏数据的操作强制人工确认。

### 当前行为

#### 1. 启动提示

在 `session_start` 时通过 `ctx.ui.notify()` 提示「自定义安全扩展已加载！」，用于确认扩展已生效。

#### 2. bash 命令：安全命令免确认

`isSafeBashCommand(command)` 判断逻辑：

**第一步：危险特征拦截（命中即需要确认）**

- 输出重定向 `>`, `>>`（`2>&1` 也会被拦，出于简单起见）
- 命令替换 `` `...` ``、`$(...)`
- `eval`、`xargs`
- `sudo`、`rm`、`mv`、`cp`、`dd`、`kill`、`chmod`、`chown`
- `npm i / install / uninstall / publish`

**第二步：命令白名单**

- 只读/查询类：`ls ll la pwd cd cat head tail wc grep rg find which echo date whoami env curl df du stat file basename dirname sort uniq cut tr sed awk jq`
- 运行时/构建类：`node npm npx pnpm yarn jest tsc`

**第三步：复合命令逐段校验**

按 `|`、`||`、`&&`、`;`、换行拆分命令，**每一段**的首命令都必须在白名单内才整体放行。例如 `pwd && echo "---" && ls | head -5` 会逐段检查 `pwd`、`echo`、`ls`、`head`。

命令名允许带路径（`/bin/ls` 会取 basename 后比对）。

> 注意：当前 `git`、`node`、`npm`、`sed`、`awk` 都在白名单中，意味着 `node -e`、`npm run xxx`、`git commit` 这类会绕过确认，属于已知的宽松点。

#### 3. 文件工具：只允许工作区内路径

非 bash 工具（`read` / `edit` / `write` 等）如果 `input.path` 不在 `ctx.cwd` 之下，需要用户确认。

#### 4. 确认流程与「拒绝原因」

`confirmCall(event)`：

1. 弹出确认框：`bash 命令, 确认执行？` 或 `非工作区文件, 确认执行？`
2. 用户同意 → 返回 `undefined`，工具正常执行
3. 用户拒绝 → 弹出输入框「已拒绝执行 / 可输入拒绝原因（直接回车跳过）」
   - 填写了原因 → `{ block: true, reason: "用户阻止工具调用。用户说明的原因：xxx" }`
   - 直接回车或按 Esc 取消 → `{ block: true, reason: "用户阻止工具调用" }`

把原因回传给模型，模型就能据此调整方案，而不是只收到一句笼统的拒绝提示。

### 测试验证记录

| 命令                                   | 结果 |
|--------------------------------------| --- |
| `ls -la`                             | 直接执行，无确认 |
| `pwd && echo "---" && ls \| head -5` | 逐段白名单全过，直接执行 |
| `node bin/index.js -h`               | 直接执行，无确认 |
| `rm -rf /tmp/xxx`                    | 弹出确认框 → 拒绝 → 弹出原因输入框 |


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
