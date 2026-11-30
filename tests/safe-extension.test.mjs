import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
    mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import safeExtension from "../agent/extensions/safe-extension.ts";

let fixture;
let cwd;
let outside;
before(() => {
    fixture = realpathSync(mkdtempSync(path.join(tmpdir(), "pi-safe-extension-")));
    cwd = path.join(fixture, "app");
    outside = path.join(fixture, "outside");
    for (const dir of [cwd, outside, `${cwd}-backup`, path.join(cwd, "src")]) mkdirSync(dir);
    writeFileSync(path.join(cwd, "src", "index.ts"), "example");
    writeFileSync(path.join(outside, "secret"), "example");
    symlinkSync(outside, path.join(cwd, "external"));
    symlinkSync(path.join(cwd, "src"), path.join(cwd, "internal"));
    symlinkSync(path.join(outside, "secret"), path.join(cwd, "external-file"));
    symlinkSync(path.join(outside, "missing"), path.join(cwd, "dangling-file"));
    symlinkSync(path.join(outside, "missing-dir"), path.join(cwd, "dangling-dir"));
    symlinkSync("loop", path.join(cwd, "loop"));
    symlinkSync(cwd, path.join(fixture, "workspace-link"));
});
after(() => rmSync(fixture, { recursive: true, force: true }));

async function callTool(toolName, input, options = {}) {
    const handlers = new Map();
    safeExtension({ on: (name, handler) => handlers.set(name, handler) });
    const confirmations = [];
    const event = { type: "tool_call", toolCallId: "regression-test", toolName, input: { ...input } };
    const ctx = {
        cwd: options.cwd ?? cwd,
        ui: {
            confirm: async (...args) => { confirmations.push(args); return options.approve ?? false; },
            input: async () => {
                if (options.cancelReason) throw new Error("cancelled");
                return options.reason ?? "";
            },
        },
    };
    const result = await handlers.get("tool_call")(event, ctx);
    return { result, confirmations, event };
}

const unsafeCommands = [
    "find . -delete", "find . -exec touch marker +", "git reset --hard", "git status",
    "node script.js", "node -e 'process.exit()'", "env touch marker",
    "npm run build", "npm install", "npx local-script", "pnpm run build", "yarn build",
    "jest", "tsc", "curl -o marker https://example.invalid/file",
    "sed -i '' 's/old/new/' config.txt", 'awk \'BEGIN {system("touch marker")}\'',
    "sort -o marker input.txt", "uniq input.txt marker", "file -C", "date 010112002026",
    "rg --pre touch pattern", "rg pattern", "jq -f script.jq", "rm -rf marker",
    "pwd & touch marker", "cat <(touch marker)", "cat >(touch marker)",
    "ls | head", "ls || touch marker", "ls && touch marker", "ls; touch marker",
    "pwd\ntouch marker", "pwd\r\ntouch marker", "pwd\n", "pwd\\\n; touch marker",
    "echo $(touch marker)", "echo `touch marker`", "echo ${VALUE}", "echo $VALUE",
    "echo text > marker", "echo text >> marker", "cat < input", "pwd 2>&1",
    "pwd # comment", "echo {a,b}", "ls *", "ls ?", "ls [a-z]", "echo ~",
    "PATH=/tmp ls", "command ls", "'ls", 'ls "unterminated', "l's'", "ls\0",
    "/tmp/untrusted/ls", "./ls", "subdir/ls", "/bin/../tmp/ls", "/usr/local/bin/ls",
    "", "  ", undefined, null, 123,
];
for (const command of unsafeCommands) {
    test(`requires confirmation: ${JSON.stringify(command)}`, async () => {
        const { result, confirmations, event } = await callTool("bash", { command });
        assert.equal(result?.block, true);
        assert.equal(confirmations.length, 1);
        assert.equal(event.input.command, command, "unapproved commands must not be rewritten");
    });
}

for (const command of [
    "ls -la", "pwd", "cat README.md", "head -n 10 README.md", "tail -n 5 README.md",
    "wc -l README.md", "grep -n pattern README.md", "echo 'rm is a command'",
    "cat 'a file.txt'", 'cat "中文 文件.txt"', "ls -- -filename", "\t ls   -la\t",
    "/bin/ls -la", "/usr/bin/wc -l README.md",
]) {
    test(`allows a simple read-only command: ${command}`, async () => {
        const { result, confirmations, event } = await callTool("bash", { command });
        assert.equal(result, undefined);
        assert.equal(confirmations.length, 0);
        assert.match(event.input.command, /^'\/(?:usr\/)?bin\/[a-z]+'/);
    });
}

test("pins the program independently of PATH and preserves quoted arguments", async () => {
    // 只执行此处固定的 echo，用真实 Shell 验证重写后的参数；危险样例从不执行。
    const { event, confirmations } = await callTool("bash", { command: 'echo "a\'b" \'\' "two words"' });
    assert.equal(confirmations.length, 0);
    const output = execFileSync("/bin/bash", ["-c", event.input.command], {
        encoding: "utf8", env: { PATH: path.join(fixture, "untrusted-bin") },
    });
    assert.equal(output, "a'b  two words\n");
});

test("rejects an executable named ls and a symlink to the real ls outside trusted directories", async () => {
    const bin = path.join(fixture, "untrusted-bin");
    mkdirSync(bin);
    const executable = path.join(bin, "ls");
    writeFileSync(executable, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    assert.equal((await callTool("bash", { command: executable })).result?.block, true);
    rmSync(executable);
    symlinkSync("/bin/ls", executable);
    assert.equal((await callTool("bash", { command: executable })).result?.block, true);
});

for (const tool of ["read", "edit", "write"]) {
    test(`${tool}: accepts relative, absolute and normalized workspace paths`, async () => {
        for (const file of [
            "src/index.ts", "./src/index.ts", "src/../src/index.ts", "internal/index.ts",
            path.join(cwd, "src", "index.ts"), `@${path.join(cwd, "src", "index.ts")}`,
            pathToFileURL(path.join(cwd, "src", "index.ts")).href,
        ]) {
            const { result, confirmations } = await callTool(tool, { path: file });
            assert.equal(result, undefined, file);
            assert.equal(confirmations.length, 0, file);
        }
    });

    test(`${tool}: requires confirmation for paths that escape the workspace`, async () => {
        for (const file of [
            `${cwd}-backup/secret`, `${cwd}/../outside/secret`, "../outside/secret",
            path.join(outside, "secret"), "external/secret", "external/new/subdir/file",
            "external-file", "dangling-file", "dangling-dir/new/file", "loop/file",
            "src/index.ts/child", "", undefined, null, 123, "src/\0file",
            `@${outside}/secret`, pathToFileURL(path.join(outside, "secret")).href,
        ]) {
            const { result, confirmations } = await callTool(tool, { path: file });
            assert.equal(result?.block, true, String(file));
            assert.equal(confirmations.length, 1, String(file));
        }
    });
}

test("allows new files through existing workspace ancestors and internal symlinks", async () => {
    for (const file of ["new/subdir/file.txt", "src/new.txt", "internal/new/subdir/file.txt"]) {
        const { result, confirmations } = await callTool("write", { path: file });
        assert.equal(result, undefined, file);
        assert.equal(confirmations.length, 0);
    }
});

test("supports a workspace whose cwd is a symlink", async () => {
    const linkedCwd = path.join(fixture, "workspace-link");
    const allowed = await callTool("write", { path: "new/file.txt" }, { cwd: linkedCwd });
    assert.equal(allowed.result, undefined);
    const rejected = await callTool("write", { path: "external/secret" }, { cwd: linkedCwd });
    assert.equal(rejected.result?.block, true);
});

test("normalizes Unicode spaces before checking symlinks", async () => {
    symlinkSync(outside, path.join(cwd, "with space"));
    const { result } = await callTool("write", { path: "with\u202fspace/new-file" });
    assert.equal(result?.block, true);
});

test("requires confirmation before read/edit can fall back to a different filename", async () => {
    // Pi 的 read 会尝试把直引号替换为弯引号；变体可以是指向工作区外的链接。
    symlinkSync(path.join(outside, "secret"), path.join(cwd, "it’s-a-file"));
    for (const tool of ["read", "edit"]) {
        const { result, confirmations } = await callTool(tool, { path: "it's-a-file" });
        assert.equal(result?.block, true);
        assert.equal(confirmations.length, 1);
    }
});

test("an unavailable workspace requires confirmation", async () => {
    const { result } = await callTool("write", { path: "file.txt" }, { cwd: path.join(fixture, "missing") });
    assert.equal(result?.block, true);
});

test("explicit approval permits an otherwise unsafe command without changing it", async () => {
    const command = "node script.js";
    const { result, confirmations, event } = await callTool("bash", { command }, { approve: true });
    assert.equal(result, undefined);
    assert.equal(confirmations.length, 1);
    assert.equal(event.input.command, command);
});

test("explicit approval permits an outside path", async () => {
    const file = path.join(outside, "secret");
    const { result, confirmations, event } = await callTool("write", { path: file }, { approve: true });
    assert.equal(result, undefined);
    assert.equal(confirmations.length, 1);
    assert.equal(event.input.path, file);
});

test("denial preserves the reason and cancellation still blocks the call", async () => {
    const denied = await callTool("bash", { command: "node script.js" }, { reason: "  不要执行  " });
    assert.deepEqual(denied.result, { block: true, reason: "用户阻止工具调用, 原因：不要执行" });
    const cancelled = await callTool("bash", { command: "node script.js" }, { cancelReason: true });
    assert.deepEqual(cancelled.result, { block: true, reason: "用户阻止工具调用" });
});
