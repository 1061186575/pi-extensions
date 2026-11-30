// 文件路径之一：~/.pi/agent/extensions/safe-extension.ts
import type {
    ExtensionAPI,
    ExtensionContext,
    ToolCallEvent,
    ToolCallEventResult,
} from "@earendil-works/pi-coding-agent";
import { accessSync, constants, lstatSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// 这里只保留参数不会启动其他程序或写文件的基础工具。
// git、rg（--pre / 配置文件）、find、解释器及包管理器均需要确认。
const READ_ONLY_COMMANDS = new Set([
    "ls", "pwd", "cat", "head", "tail", "wc", "grep", "echo", "whoami",
    "df", "du", "stat", "basename", "dirname", "cut", "tr",
]);
const TRUSTED_BIN_DIRS = ["/bin", "/usr/bin"];

// 只接受简单命令。不尝试用字符串拆分解析 Shell；展开、重定向、复合语法
// 以及转义（包括续行）都交给用户确认，即使这些字符位于引号内。
const SHELL_SYNTAX = /[\\$`<>;&|(){}\[\]*?!#~\x00-\x08\x0a-\x1f\x7f-\x9f]/;
const SIMPLE_WORD = /^(?:([A-Za-z0-9_./:@%+,=-]+)|'([^']*)'|"([^"]*)")(?=[ \t]|$)/;

function parseSimpleCommand(command: unknown): string[] | undefined {
    if (typeof command !== "string" || SHELL_SYNTAX.test(command)) return;
    let remaining = command.replace(/^[ \t]+|[ \t]+$/g, "");
    const words: string[] = [];
    while (remaining) {
        const match = SIMPLE_WORD.exec(remaining);
        if (!match) return;
        words.push(match[1] ?? match[2] ?? match[3]);
        remaining = remaining.slice(match[0].length).replace(/^[ \t]+/, "");
    }
    return words.length > 0 ? words : undefined;
}

function trustedExecutable(executable: string): string | undefined {
    // Windows 的工具路径及 Shell 语义不同，保守地全部要求确认。
    if (process.platform === "win32") return;
    const name = path.basename(executable);
    if (!READ_ONLY_COMMANDS.has(name)) return;
    const candidates = TRUSTED_BIN_DIRS.map((dir) => path.join(dir, name));
    // 显式路径必须精确匹配，拒绝 ./ls、/tmp/ls 及含 .. 的路径。
    if (executable !== name && !candidates.includes(executable)) return;
    for (const candidate of executable === name ? candidates : [executable]) {
        try {
            const resolved = realpathSync(candidate);
            const trustedDirs = TRUSTED_BIN_DIRS.map((dir) => realpathSync(dir));
            if (!trustedDirs.includes(path.dirname(resolved))) continue;
            if (!statSync(resolved).isFile()) continue;
            accessSync(resolved, constants.X_OK);
            return resolved;
        } catch {
            // 文件缺失、权限不足或符号链接异常时不自动放行。
        }
    }
}

function safeBashCommand(command: unknown): string | undefined {
    const words = parseSimpleCommand(command);
    if (!words) return;
    const executable = trustedExecutable(words[0]);
    if (!executable) return;
    // 固定实际执行的系统程序，避免 PATH 中的同名程序冒充白名单命令。
    // 每个参数重新做 Shell 引用，保持空参数、空格和引号的原始含义。
    return [executable, ...words.slice(1)]
        .map((word) => `'${word.replaceAll("'", "'\\''")}'`)
        .join(" ");
}

function isInside(root: string, target: string): boolean {
    const relative = path.relative(root, target);
    return relative === "" || (
        relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
    );
}

function resolveToolPath(input: string, cwd: string): string {
    // 与 Pi 文件工具保持一致：Unicode 空格、@ 前缀、~ 和 file://。
    let normalized = input.replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, " ");
    if (normalized.startsWith("@")) normalized = normalized.slice(1);
    if (normalized === "~") normalized = homedir();
    else if (normalized.startsWith("~/")) normalized = path.join(homedir(), normalized.slice(2));
    if (normalized.startsWith("file://")) normalized = fileURLToPath(normalized);
    return path.resolve(cwd, normalized);
}

function realPathForNewFile(target: string): string {
    let ancestor = target;
    const missing: string[] = [];
    while (true) {
        try {
            return path.join(realpathSync(ancestor), ...missing);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
            // realpath 的 ENOENT 也可能来自悬空链接。它不等价于“新文件”。
            // lstat 成功说明该项已存在，必须确认，不能退回父目录放行。
            try {
                lstatSync(ancestor);
            } catch (statError) {
                if ((statError as NodeJS.ErrnoException).code !== "ENOENT") throw statError;
                const parent = path.dirname(ancestor);
                if (parent === ancestor) throw error;
                missing.unshift(path.basename(ancestor));
                ancestor = parent;
                continue;
            }
            throw error;
        }
    }
}

function isWorkspacePath(input: unknown, cwd: string, allowMissing: boolean): boolean {
    if (typeof input !== "string" || input.length === 0 || input.includes("\0")) return false;
    try {
        const root = path.resolve(cwd);
        const target = resolveToolPath(input, root);
        if (!isInside(root, target)) return false;
        // 只有 write 可以创建文件。read/edit 路径不存在时交给确认，避免 Pi
        // 自动尝试 Unicode / 引号名称变体后，实际读到未检查的符号链接。
        const realTarget = allowMissing ? realPathForNewFile(target) : realpathSync(target);
        return isInside(realpathSync(root), realTarget);
    } catch {
        return false;
    }
}

async function confirmCall(
    event: ToolCallEvent,
    ctx: ExtensionContext,
): Promise<ToolCallEventResult | undefined> {
    const message = event.toolName === "bash" ? "bash 命令" : "非工作区文件";
    const ok = await ctx.ui.confirm("", message + ", 确认执行？");
    if (ok) return;

    let reason = "用户阻止工具调用";
    try {
        const extra = await ctx.ui.input("已拒绝执行", "可输入拒绝原因（直接回车跳过）");
        if (extra?.trim()) reason = `用户阻止工具调用, 原因：${extra.trim()}`;
    } catch {
        // 用户取消输入框，使用默认原因。
    }
    return { block: true, reason };
}

export default function (pi: ExtensionAPI) {
    pi.on("session_start", async (_event, ctx) => {
        ctx.ui.notify("自定义安全扩展已加载！", "info");
    });

    pi.on("tool_call", async (event, ctx) => {
        const input = event.input as Record<string, unknown>;
        if (event.toolName === "bash") {
            const command = safeBashCommand(input.command);
            if (command !== undefined) {
                input.command = command;
                return;
            }
            return confirmCall(event, ctx);
        }
        if (!isWorkspacePath(input.path, ctx.cwd, event.toolName === "write")) {
            return confirmCall(event, ctx);
        }
    });
}
