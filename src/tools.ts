import * as vscode from 'vscode';
import * as cp from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { checkCommandSecurity } from './security';

// ============================================================
// 工具定义（给模型看的 JSON Schema）
// ============================================================

export const TOOL_DEFINITIONS = [
    {
        type: 'function' as const,
        function: {
            name: 'bash',
            description: '执行 Shell 命令（Windows 上为 PowerShell）。用于运行脚本、安装依赖、执行测试等。',
            parameters: {
                type: 'object',
                properties: {
                    command: { type: 'string', description: '要执行的命令' }
                },
                required: ['command']
            }
        }
    },
    {
        type: 'function' as const,
        function: {
            name: 'read_file',
            description: '读取文件内容。支持读取指定行范围。',
            parameters: {
                type: 'object',
                properties: {
                    path: { type: 'string', description: '文件的绝对路径或相对路径' },
                    start_line: { type: 'integer', description: '起始行号（从 1 开始，可选）' },
                    end_line: { type: 'integer', description: '结束行号（包含，可选）' }
                },
                required: ['path']
            }
        }
    },
    {
        type: 'function' as const,
        function: {
            name: 'write_file',
            description: '创建或覆盖文件。会自动创建不存在的目录。',
            parameters: {
                type: 'object',
                properties: {
                    path: { type: 'string', description: '文件路径' },
                    content: { type: 'string', description: '要写入的完整文件内容' }
                },
                required: ['path', 'content']
            }
        }
    },
    {
        type: 'function' as const,
        function: {
            name: 'edit_file',
            description: '精确编辑文件中的指定文本。用 old_string 定位要替换的内容，用 new_string 替换。比 write_file 更安全，因为不会覆盖整个文件。创建新文件时 old_string 留空。',
            parameters: {
                type: 'object',
                properties: {
                    file_path: { type: 'string', description: '文件路径' },
                    old_string: { type: 'string', description: '要被替换的原始文本（必须精确匹配）。创建新文件时留空字符串。' },
                    new_string: { type: 'string', description: '替换后的新文本' }
                },
                required: ['file_path', 'old_string', 'new_string']
            }
        }
    },
    {
        type: 'function' as const,
        function: {
            name: 'list_dir',
            description: '列出目录下的文件和子目录。返回树形结构，限制显示深度和条目数。',
            parameters: {
                type: 'object',
                properties: {
                    path: { type: 'string', description: '目录路径' },
                    max_depth: { type: 'integer', description: '最大递归深度（默认 3）' }
                },
                required: ['path']
            }
        }
    },
    {
        type: 'function' as const,
        function: {
            name: 'grep_search',
            description: '在文件或目录中搜索文本。返回匹配的文件名和行内容。',
            parameters: {
                type: 'object',
                properties: {
                    pattern: { type: 'string', description: '要搜索的文本' },
                    path: { type: 'string', description: '要搜索的文件或目录路径' }
                },
                required: ['pattern', 'path']
            }
        }
    }
];

// ============================================================
// 工具执行函数
// ============================================================

function getCwd(): string {
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || process.cwd();
}

function resolvePath(filePath: string): string {
    return path.isAbsolute(filePath) ? filePath : path.join(getCwd(), filePath);
}

function escapeForPowerShellDoubleQuotedString(value: string): string {
    return value
        .replace(/`/g, '``')
        .replace(/\$/g, '`$')
        .replace(/"/g, '`"');
}

function escapeForBashDoubleQuotedString(value: string): string {
    return value.replace(/(["\\$`])/g, '\\$1');
}

export function executeBash(command: string): Promise<string> {
    // 安全检查
    const secCheck = checkCommandSecurity(command);
    if (secCheck.isDangerous) {
        return new Promise(async (resolve) => {
            const choice = await vscode.window.showWarningMessage(
                `⚠️ 检测到危险命令: ${secCheck.reason}\n\n命令: ${command}`,
                { modal: true },
                '允许执行', '拒绝'
            );
            if (choice !== '允许执行') {
                resolve(`[已拒绝] 用户拒绝执行危险命令: ${secCheck.reason}`);
                return;
            }
            // 用户允许后执行
            const result = await doExecuteBash(command);
            resolve(result);
        });
    }

    return doExecuteBash(command);
}

function doExecuteBash(command: string): Promise<string> {
    return new Promise((resolve) => {
        const cwd = getCwd();
        const isWin = process.platform === 'win32';
        cp.exec(command, {
            cwd,
            timeout: 60000,
            shell: isWin ? 'powershell.exe' : '/bin/bash',
        }, (error, stdout, stderr) => {
            let output = '';
            if (stdout) { output += stdout; }
            if (stderr) { output += `\n[STDERR]\n${stderr}`; }
            if (error && error.code) { output += `\n[退出码: ${error.code}]`; }
            resolve(output.trim() || '(无输出)');
        });
    });
}

export function executeReadFile(filePath: string, startLine?: number, endLine?: number): string {
    try {
        const absPath = resolvePath(filePath);
        const content = fs.readFileSync(absPath, 'utf-8');
        const lines = content.split('\n');
        const total = lines.length;

        if (startLine !== undefined && endLine !== undefined) {
            const start = Math.max(0, startLine - 1);
            const end = Math.min(total, endLine);
            const selected = lines.slice(start, end);
            return `文件: ${absPath} (第 ${startLine}-${endLine} 行，共 ${total} 行)\n${selected.join('\n')}`;
        }

        // 大文件截断
        if (content.length > 50000) {
            return `文件: ${absPath} (${total} 行, 文件较大仅显示前 500 行)\n${lines.slice(0, 500).join('\n')}\n... (已截断, 共 ${total} 行)`;
        }

        return `文件: ${absPath} (${total} 行)\n${content}`;
    } catch (e: any) {
        if (e.code === 'ENOENT') { return `[错误] 文件不存在: ${filePath}`; }
        return `[错误] ${e.message}`;
    }
}

export function executeWriteFile(filePath: string, content: string): string {
    try {
        const absPath = resolvePath(filePath);
        fs.mkdirSync(path.dirname(absPath), { recursive: true });
        fs.writeFileSync(absPath, content, 'utf-8');
        const lines = content.split('\n').length;
        return `✅ 已写入文件: ${absPath} (${lines} 行)`;
    } catch (e: any) {
        return `[错误] ${e.message}`;
    }
}

/** 精确编辑文件 — 参考 Claude Code FileEditTool */
export function executeEditFile(filePath: string, oldString: string, newString: string): string {
    try {
        const absPath = resolvePath(filePath);

        // 新文件创建
        if (oldString === '') {
            if (fs.existsSync(absPath)) {
                const existing = fs.readFileSync(absPath, 'utf-8');
                if (existing.trim() !== '') {
                    return `[错误] 文件已存在且不为空: ${absPath}。请使用 old_string 指定要替换的内容。`;
                }
            }
            fs.mkdirSync(path.dirname(absPath), { recursive: true });
            fs.writeFileSync(absPath, newString, 'utf-8');
            const lines = newString.split('\n').length;
            return `✅ 已创建文件: ${absPath} (${lines} 行)`;
        }

        // 读取文件
        if (!fs.existsSync(absPath)) {
            return `[错误] 文件不存在: ${absPath}`;
        }
        const content = fs.readFileSync(absPath, 'utf-8');

        // 检查 old_string 是否存在
        if (!content.includes(oldString)) {
            return `[错误] 未找到要替换的文本。请确保 old_string 精确匹配文件中的内容。`;
        }

        // 检查唯一性
        const count = content.split(oldString).length - 1;
        if (count > 1) {
            return `[错误] 找到 ${count} 处匹配。请提供更多上下文以唯一定位要替换的内容。`;
        }

        // 执行替换
        const updated = content.replace(oldString, newString);
        fs.writeFileSync(absPath, updated, 'utf-8');

        const addedLines = newString.split('\n').length - oldString.split('\n').length;
        return `✅ 已编辑文件: ${absPath} (${addedLines >= 0 ? '+' : ''}${addedLines} 行)`;
    } catch (e: any) {
        return `[错误] ${e.message}`;
    }
}

/** 列出目录结构 */
export function executeListDir(dirPath: string, maxDepth: number = 3): string {
    try {
        const absPath = resolvePath(dirPath);

        if (!fs.existsSync(absPath)) {
            return `[错误] 目录不存在: ${absPath}`;
        }

        const IGNORE = new Set([
            'node_modules', '.git', '.next', '__pycache__', '.vscode',
            'dist', 'out', 'build', '.cache', 'coverage', '.DS_Store',
        ]);

        const lines: string[] = [`📁 ${absPath}`];
        const MAX_ENTRIES = 200;

        function walk(dir: string, prefix: string, depth: number) {
            if (depth > maxDepth || lines.length >= MAX_ENTRIES) { return; }

            let entries: fs.Dirent[];
            try {
                entries = fs.readdirSync(dir, { withFileTypes: true });
            } catch { return; }

            entries.sort((a, b) => {
                if (a.isDirectory() && !b.isDirectory()) { return -1; }
                if (!a.isDirectory() && b.isDirectory()) { return 1; }
                return a.name.localeCompare(b.name);
            });

            for (let i = 0; i < entries.length; i++) {
                if (lines.length >= MAX_ENTRIES) {
                    lines.push(`${prefix}... (超过 ${MAX_ENTRIES} 条，已截断)`);
                    return;
                }
                const entry = entries[i];
                if (IGNORE.has(entry.name)) { continue; }

                const isLast = i === entries.length - 1;
                const connector = isLast ? '└── ' : '├── ';
                const isDir = entry.isDirectory();
                lines.push(`${prefix}${connector}${entry.name}${isDir ? '/' : ''}`);

                if (isDir) {
                    const childPrefix = prefix + (isLast ? '    ' : '│   ');
                    walk(path.join(dir, entry.name), childPrefix, depth + 1);
                }
            }
        }

        walk(absPath, '', 0);
        return lines.join('\n');
    } catch (e: any) {
        return `[错误] ${e.message}`;
    }
}

export function executeGrepSearch(pattern: string, searchPath: string): Promise<string> {
    return new Promise((resolve) => {
        const absPath = resolvePath(searchPath);
        const isWin = process.platform === 'win32';

        let cmd: string;
        if (isWin) {
            const escapedPath = escapeForPowerShellDoubleQuotedString(absPath);
            const escapedPattern = escapeForPowerShellDoubleQuotedString(pattern);
            cmd = `Get-ChildItem -LiteralPath "${escapedPath}" -Recurse -File -ErrorAction SilentlyContinue | Select-String -Pattern "${escapedPattern}" -ErrorAction SilentlyContinue | Select-Object -First 30`;
        } else {
            const escapedPath = escapeForBashDoubleQuotedString(absPath);
            const escapedPattern = escapeForBashDoubleQuotedString(pattern);
            cmd = `grep -rn -- "${escapedPattern}" "${escapedPath}" 2>/dev/null | head -30`;
        }

        cp.exec(cmd, {
            timeout: 30000,
            shell: isWin ? 'powershell.exe' : '/bin/bash',
        }, (error, stdout, stderr) => {
            if (error && !stdout?.trim() && stderr?.trim()) {
                resolve(`[错误] ${stderr.trim()}`);
                return;
            }
            if (!stdout?.trim()) {
                resolve(`未找到匹配: '${pattern}'`);
                return;
            }
            const lines = stdout.trim().split('\n');
            let result = lines.slice(0, 30).join('\n');
            if (lines.length > 30) { result += `\n... (还有 ${lines.length - 30} 个结果)`; }
            resolve(result);
        });
    });
}

// ============================================================
// 工具路由
// ============================================================

const MAX_OUTPUT = 8000;

export async function executeTool(name: string, args: Record<string, any>): Promise<string> {
    let result: string;

    switch (name) {
        case 'bash':
            result = await executeBash(args.command);
            break;
        case 'read_file':
            result = executeReadFile(args.path, args.start_line, args.end_line);
            break;
        case 'write_file':
            result = executeWriteFile(args.path, args.content);
            break;
        case 'edit_file':
            result = executeEditFile(args.file_path, args.old_string, args.new_string);
            break;
        case 'list_dir':
            result = executeListDir(args.path, args.max_depth);
            break;
        case 'grep_search':
            result = await executeGrepSearch(args.pattern, args.path);
            break;
        default:
            result = `[错误] 未知工具: ${name}`;
    }

    if (result.length > MAX_OUTPUT) {
        result = result.substring(0, MAX_OUTPUT) + `\n... (输出被截断)`;
    }
    return result;
}
