# Pi Agent Extensions

[Pi Agent](https://pi.dev/) 是一种面向开发者的极简 `AI Agent` 框架，`Extensions` 可以扩展和定制 `Pi Agent` 的功能。


## [safe-extension.ts](agent/extensions/safe-extension.ts)

> 防止 Agent 意外执行危险操作。

- **命令检查**：删除、移动、磁盘破坏及危险 Git 操作等要求确认，其他命令直接放行；不校验程序来源，不改写命令。
- **文件路径**：按 `ctx.cwd` 判断路径归属，工作目录内直接放行，目录外要求确认；不检查文件是否存在或解析符号链接。
- **确认流程**：同意后执行，拒绝后可填写原因并反馈给 Agent。

扩展用于防范常见误操作，不是完整的 Shell 沙箱，不分析脚本内部行为。

### 测试

```bash
node --experimental-strip-types --test tests/safe-extension.test.mjs
```

使用 Node.js 22.19+，通过模拟工具调用验证命令检查、路径归属和确认流程，不执行危险命令，也不创建测试文件。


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
