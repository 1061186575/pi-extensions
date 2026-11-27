// 文件路径：~/.pi/agent/extensions/my-extension.ts
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { readFileSync, writeFileSync, appendFileSync } from "fs";
import path from "path";

export default function (pi: ExtensionAPI) {
    // 在会话启动时触发
    pi.on("session_start", async (_event, ctx) => {
        ctx.ui.notify("自定义安全扩展已加载！", "info");
    });

    // 拦截危险命令
    pi.on("tool_call", async (event, ctx) => {
        /*
        event {
          type: 'tool_call',
          toolName: 'read',
          toolCallId: 'call_00_KHI2Nv6veFzmunYKCA9k0053',
          input: { path: '/Users/ke/test/aaa.txt' }
        }
        event {
          "type": "tool_call",
          "toolName": "bash",
          "toolCallId": "call_00_ipfbiQrOIHsOgPE3jazL7858",
          "input": {
            "command": "curl -s -m 15 http://test.com/ 2>&1",
            "timeout": 25
          }
        }
         */
        /*
        ctx {
          ui: [Getter],
          mode: [Getter],
          hasUI: [Getter],
          cwd: [Getter],
          sessionManager: [Getter],
          modelRegistry: [Getter],
          model: [Getter],
          ...
         */
        /*
        ctx.ui {
          select: [Function: select],
          confirm: [Function: confirm],
          input: [Function: input],
          notify: [Function: notify],
          onTerminalInput: [Function: onTerminalInput],
         */

        // bash 命令：安全命令直接放行，其余需要确认
        if (event.toolName === "bash") {
            if (isSafeBashCommand(event?.input?.command)) {
                return;
            }
            return confirmCall(event);
        }

        // 路径不在 cwd 下需要确认
        if (!event?.input?.path?.startsWith(ctx.cwd)) {
            return confirmCall(event);
        }

        // 安全命令白名单（只允许这些只读/查询类命令，且不允许重定向、管道到危险程序等）
        function isSafeBashCommand(command?: string): boolean {
            if (!command || typeof command !== "string") return false;
            // 出现会写文件或执行不可控内容的结构时一律确认
            const dangerousPatterns = [
                /[^2]?>\s*\S/, // 输出重定向（允许 2>&1 之外的重定向仍视为危险，简单起见全部拦截）
                />>/,
                /`/,
                /\$\(/,
                /\beval\b/,
                /\bxargs\b/,
                /\bsudo\b/,
                /\brm\b/,
                /\bmv\b/,
                /\bcp\b/,
                /\bdd\b/,
                /\bkill\b/,
                /\bchmod\b/,
                /\bchown\b/,
                /\bnpm\s+(i|install|uninstall|publish)\b/,
            ];
            if (dangerousPatterns.some((re) => re.test(command))) return false;

            const safeCommands = new Set([
                "ls", "ll", "la", "pwd", "cd", "cat", "head", "tail", "wc",
                "grep", "rg", "find", "which", "echo", "date", "whoami", "env",
                "curl", "df", "du", "stat", "file", "basename", "dirname",
                "sort", "uniq", "cut", "tr", "sed", "awk", "jq",
                "git", "node", "npm", "npx", "pnpm", "yarn", "jest", "tsc",
            ]);

            // 按管道/分号/&&/|| 拆分，逐个校验首命令名
            const segments = command
                .split(/\|\||&&|\||;|\n/)
                .map((s) => s.trim())
                .filter(Boolean);
            if (segments.length === 0) return false;

            return segments.every((segment) => {
                const firstToken = segment.split(/\s+/)[0];
                const name = firstToken.replace(/^.*\//, ""); // 允许 /bin/ls 这类
                return safeCommands.has(name);
            });
        }

        async function confirmCall(event) {
            // let msg = `请求工具调用：`
            let msg = ``
            if (event.toolName === "bash") {
                // msg += `${event.toolName} ${event.input.command}`
                msg += 'bash 命令'
            } else {
                // msg += `${event.toolName} ${event.input.path}`
                msg += '非工作区文件'
            }
            const ok = await ctx.ui.confirm('', msg + ", 确认执行？");
            if (ok) return;

            // 拒绝后可以让用户输入原因（跳过后返回默认提示）
            let reason = "用户阻止工具调用";
            try {
                const extra = await ctx.ui.input(
                    "已拒绝执行",
                    "可输入拒绝原因（直接回车跳过）",
                );
                if (extra && extra.trim()) {
                    reason = `用户阻止工具调用, 原因：${extra.trim()}`;
                }
            } catch {
                // 用户取消输入框，使用默认原因
            }
            return { block: true, reason };
        }
    });
}