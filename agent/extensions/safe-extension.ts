import type {
    ExtensionAPI,
    ExtensionContext,
    ToolCallEvent,
    ToolCallEventResult,
} from "@earendil-works/pi-coding-agent";
import path from "node:path";

// 防止常见误操作，不作为 Shell 沙箱：不检查程序来源，也不分析脚本内容。
const DANGEROUS_COMMANDS = new Set([
    "rm", "rmdir", "unlink", "mv", "rename", "shred", "truncate",
    "chown", "chmod",
    "dd", "mkfs", "mkswap", "wipefs", "fdisk", "sfdisk", "parted",
    "shutdown", "reboot", "halt", "poweroff",
]);
const COMMAND_WRAPPERS = new Set(["sudo", "env", "command", "builtin", "exec", "nohup", "xargs"]);
const OPTIONS_WITH_VALUE = new Set([
    "-u", "--user", "-g", "--group", "-h", "--host", "-p", "--prompt",
    "-C", "-c", "-a", "-I", "-n", "-P", "-s", "--chdir", "--unset",
]);

// 保留带引号的参数，避免把 echo 'rm file' 当成删除命令。
// 只识别常见命令边界；动态拼接、变量间接执行和脚本内部行为不在检查范围内。
const SHELL_TOKENS = /(?:[^\s'"`\\;&|()<>]+|'[^']*'|"(?:\\.|[^"\\])*"|`[^`]*`|\\[\s\S])+|\n|[;&|()]|[<>]+/g;

function unquote(word: string): string {
    return word.replace(/'([^']*)'|"((?:\\.|[^"\\])*)"|\\([\s\S])/g,
        (_match, single, double, escaped) => single ?? double?.replace(/\\(["\\$`])/g, "$1") ?? escaped);
}

function skipOptions(words: string[], start: number): number {
    let index = start;
    while (index < words.length) {
        const word = words[index];
        if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) {
            index++;
        } else if (word === "--") {
            return index + 1;
        } else if (word.startsWith("-")) {
            index += OPTIONS_WITH_VALUE.has(word) ? 2 : 1;
        } else {
            break;
        }
    }
    return index;
}

function isDangerousInvocation(words: string[]): boolean {
    let index = skipOptions(words, 0);
    while (COMMAND_WRAPPERS.has(path.basename(words[index] ?? ""))) {
        index = skipOptions(words, index + 1);
    }
    const command = path.basename(words[index] ?? "");
    const args = words.slice(index + 1);
    if (DANGEROUS_COMMANDS.has(command) || command.startsWith("mkfs.")) return true;

    if (command === "find") {
        if (args.includes("-delete")) return true;
        return args.some((arg, index) =>
            ["-exec", "-execdir", "-ok", "-okdir"].includes(arg)
            && isDangerousInvocation(args.slice(index + 1)));
    }

    if (["sh", "bash", "zsh", "dash", "ksh"].includes(command)) {
        const script = args.findIndex((arg) => /^-[a-z]*c[a-z]*$/.test(arg));
        if (script !== -1) return hasDangerousCommand(args[script + 1]);
    }

    if (command === "git") {
        const subcommand = skipOptions(args, 0);
        const flags = args.slice(subcommand + 1);
        switch (args[subcommand]) {
            case "rm":
            case "mv": return !flags.includes("--dry-run") && !flags.includes("-n");
            case "reset": return flags.includes("--hard");
            case "clean": return !flags.some((arg) => arg === "--dry-run" || /^-[^-]*n/.test(arg))
                && flags.some((arg) => arg === "--force" || /^-[^-]*f/.test(arg));
            case "restore": return !flags.some((arg) => arg === "--staged" || /^-[^-]*S/.test(arg))
                || flags.some((arg) => arg === "--worktree" || /^-[^-]*W/.test(arg));
            case "checkout": return flags.includes("--") || flags.includes("-f") || flags.includes("--force");
            case "branch": return flags.includes("-D");
            case "push": return flags.some((arg) =>
                /^--(?:force(?:-with-lease|-if-includes)?|delete|mirror)(?:=|$)/.test(arg)
                || /^-[^-]*[fd]/.test(arg) || arg.startsWith("+") || arg.startsWith(":"));
        }
    }
    return false;
}

function hasDangerousCommand(command: unknown): boolean {
    if (typeof command !== "string") return false;
    const words: string[] = [];
    let comment = false;
    let redirectTarget = false;
    for (const match of command.replace(/\\\r?\n/g, "").matchAll(SHELL_TOKENS)) {
        const token = match[0];
        if (token === "\n") comment = false;
        if (comment) continue;
        if (token.startsWith("#")) {
            comment = true;
            continue;
        }
        // 单引号和转义后的内容是字面量；检查常见的 $(...) 和反引号执行。
        for (const substitution of token.matchAll(/'[^']*'|\\[\s\S]|\$\(([^()]*)\)|`([^`]*)`/g)) {
            const script = substitution[1] ?? substitution[2];
            if (script !== undefined && hasDangerousCommand(script)) return true;
        }
        if (/^[<>]+$/.test(token)) {
            redirectTarget = true;
        } else if (/^[\n;&|()]$/.test(token)) {
            if (isDangerousInvocation(words)) return true;
            words.length = 0;
            redirectTarget = false;
        } else if (redirectTarget) {
            redirectTarget = false;
        } else {
            words.push(unquote(token));
        }
    }
    return isDangerousInvocation(words);
}

function isWorkspacePath(input: unknown, cwd: string): boolean {
    if (typeof input !== "string" || !input || input.includes("\0")) return false;
    const relative = path.relative(path.resolve(cwd), path.resolve(cwd, input));
    return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function confirmCall(
    event: ToolCallEvent,
    ctx: ExtensionContext,
): Promise<ToolCallEventResult | undefined> {
    const input = event.input as Record<string, unknown>;
    const message = event.toolName === "bash"
        ? `可能危险的命令：\n${String(input.command)}`
        : `非工作区文件：\n${String(input.path ?? "")}`;
    if (await ctx.ui.confirm("确认执行？", message)) return;

    let reason = "用户阻止工具调用";
    try {
        const extra = await ctx.ui.input("已拒绝执行", "可输入拒绝原因（直接回车跳过）");
        if (extra?.trim()) reason += `, 原因：${extra.trim()}`;
    } catch {
        // 取消原因输入仍然阻止调用。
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
            if (hasDangerousCommand(input.command)) return confirmCall(event, ctx);
        } else if (["read", "edit", "write"].includes(event.toolName) || "path" in input) {
            if (!isWorkspacePath(input.path, ctx.cwd)) return confirmCall(event, ctx);
        }
    });
}
