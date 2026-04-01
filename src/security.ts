/**
 * 危险命令检测 — 参考 Claude Code bashSecurity.ts（简化版）
 * 检测可能造成破坏的 shell 命令，需要用户确认后才执行
 */

/** 高危命令模式列表 */
const DANGEROUS_PATTERNS: { pattern: RegExp; reason: string }[] = [
    // 文件删除
    { pattern: /\brm\s+-[^\s]*r/i, reason: '递归删除文件' },
    { pattern: /\brm\s+-[^\s]*f/i, reason: '强制删除文件' },
    { pattern: /\bdel\s+\/[sS]/i, reason: '递归删除文件 (Windows)' },
    { pattern: /\brmdir\s+\/[sS]/i, reason: '递归删除目录 (Windows)' },
    { pattern: /\brd\s+\/[sS]/i, reason: '递归删除目录 (Windows)' },

    // 磁盘操作
    { pattern: /\bformat\b/i, reason: '格式化磁盘' },
    { pattern: /\bmkfs\b/i, reason: '创建文件系统' },
    { pattern: /\bdd\s+/i, reason: '底层磁盘写入' },

    // 权限/系统
    { pattern: /\bchmod\s+777\b/, reason: '设置危险权限' },
    { pattern: /\bchown\s+-R\b/, reason: '递归更改文件所有者' },
    { pattern: /\bsudo\b/, reason: '提权执行' },
    { pattern: /\bshutdown\b/, reason: '关机' },
    { pattern: /\breboot\b/, reason: '重启' },

    // 数据库
    { pattern: /\bDROP\s+(TABLE|DATABASE|INDEX)/i, reason: '删除数据库对象' },
    { pattern: /\bTRUNCATE\s+TABLE/i, reason: '清空数据表' },
    { pattern: /\bDELETE\s+FROM\s+\w+\s*;?\s*$/i, reason: '无条件删除数据' },

    // 网络/下载
    { pattern: /\bcurl\s+.*\|\s*(ba)?sh/i, reason: '从网络下载并执行脚本' },
    { pattern: /\bwget\s+.*\|\s*(ba)?sh/i, reason: '从网络下载并执行脚本' },

    // 环境变量/配置
    { pattern: />\s*~\/\.\w+/i, reason: '覆盖用户配置文件' },
    { pattern: />\s*\/etc\//i, reason: '修改系统配置' },

    // Git 危险操作
    { pattern: /\bgit\s+push\s+.*--force/i, reason: 'Git 强制推送' },
    { pattern: /\bgit\s+reset\s+--hard/i, reason: 'Git 硬重置' },
    { pattern: /\bgit\s+clean\s+-[^\s]*f/i, reason: 'Git 强制清理' },

    // npm/包管理器发布
    { pattern: /\bnpm\s+publish\b/i, reason: '发布 npm 包' },
];

export interface SecurityCheckResult {
    isDangerous: boolean;
    reason?: string;
    command: string;
}

/** 检测命令是否危险 */
export function checkCommandSecurity(command: string): SecurityCheckResult {
    for (const { pattern, reason } of DANGEROUS_PATTERNS) {
        if (pattern.test(command)) {
            return { isDangerous: true, reason, command };
        }
    }
    return { isDangerous: false, command };
}
