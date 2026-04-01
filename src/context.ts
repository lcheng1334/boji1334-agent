import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';

/**
 * 上下文收集器 — 参考 Claude Code context.ts
 * 自动收集当前编辑器状态、工作区信息，注入到 AI 的系统提示中
 */

export interface EditorContext {
    /** 当前打开的文件路径 */
    activeFile?: string;
    /** 当前文件语言 */
    language?: string;
    /** 用户选中的代码文本 */
    selectedText?: string;
    /** 选中代码的行范围 */
    selectionRange?: string;
    /** 工作区根目录 */
    workspaceRoot?: string;
    /** 目录树摘要 */
    directoryTree?: string;
    /** 操作系统 */
    os: string;
    /** 当前日期 */
    date: string;
}

/** 获取当前编辑器上下文 */
export function getEditorContext(): EditorContext {
    const ctx: EditorContext = {
        os: `${process.platform} (${process.arch})`,
        date: new Date().toLocaleDateString('zh-CN', {
            year: 'numeric', month: 'long', day: 'numeric',
            weekday: 'long', hour: '2-digit', minute: '2-digit',
        }),
    };

    // 工作区根目录
    const workspaceFolders = vscode.workspace.workspaceFolders;
    if (workspaceFolders && workspaceFolders.length > 0) {
        ctx.workspaceRoot = workspaceFolders[0].uri.fsPath;
    }

    // 当前活动编辑器
    const editor = vscode.window.activeTextEditor;
    if (editor) {
        ctx.activeFile = editor.document.uri.fsPath;
        ctx.language = editor.document.languageId;

        // 选中的文本
        const selection = editor.selection;
        if (!selection.isEmpty) {
            ctx.selectedText = editor.document.getText(selection);
            ctx.selectionRange = `L${selection.start.line + 1}-L${selection.end.line + 1}`;
        }
    }

    // 目录树摘要 (限制深度和条目数)
    if (ctx.workspaceRoot) {
        try {
            ctx.directoryTree = buildDirectoryTree(ctx.workspaceRoot, 3, 50);
        } catch {
            // 忽略
        }
    }

    return ctx;
}

/** 构建目录树 (限制深度和条目数) */
function buildDirectoryTree(dir: string, maxDepth: number, maxEntries: number): string {
    const lines: string[] = [];
    const IGNORE = new Set([
        'node_modules', '.git', '.next', '__pycache__', '.vscode',
        'dist', 'out', 'build', '.cache', 'coverage', '.DS_Store',
    ]);

    function walk(currentDir: string, prefix: string, depth: number) {
        if (depth > maxDepth || lines.length >= maxEntries) { return; }

        let entries: fs.Dirent[];
        try {
            entries = fs.readdirSync(currentDir, { withFileTypes: true });
        } catch { return; }

        // 排序：目录在前，文件在后
        entries.sort((a, b) => {
            if (a.isDirectory() && !b.isDirectory()) { return -1; }
            if (!a.isDirectory() && b.isDirectory()) { return 1; }
            return a.name.localeCompare(b.name);
        });

        for (const entry of entries) {
            if (lines.length >= maxEntries) {
                lines.push(`${prefix}... (更多文件省略)`);
                return;
            }
            if (IGNORE.has(entry.name)) { continue; }

            const isDir = entry.isDirectory();
            lines.push(`${prefix}${isDir ? '📁' : '📄'} ${entry.name}`);

            if (isDir) {
                walk(path.join(currentDir, entry.name), prefix + '  ', depth + 1);
            }
        }
    }

    walk(dir, '', 0);
    return lines.join('\n');
}

/** 将上下文格式化为注入系统提示的文本 */
export function formatContextForPrompt(ctx: EditorContext): string {
    const parts: string[] = [];

    parts.push(`[环境信息]`);
    parts.push(`操作系统: ${ctx.os}`);
    parts.push(`当前时间: ${ctx.date}`);

    if (ctx.workspaceRoot) {
        parts.push(`工作区: ${ctx.workspaceRoot}`);
    }

    if (ctx.activeFile) {
        parts.push(`\n[当前文件]`);
        parts.push(`路径: ${ctx.activeFile}`);
        if (ctx.language) {
            parts.push(`语言: ${ctx.language}`);
        }
    }

    if (ctx.selectedText) {
        parts.push(`\n[用户选中的代码] (${ctx.selectionRange})`);
        const truncated = ctx.selectedText.length > 2000
            ? ctx.selectedText.substring(0, 2000) + '\n... (已截断)'
            : ctx.selectedText;
        parts.push('```');
        parts.push(truncated);
        parts.push('```');
    }

    if (ctx.directoryTree) {
        parts.push(`\n[工作区目录结构]`);
        parts.push(ctx.directoryTree);
    }

    return parts.join('\n');
}
