# 波吉 Agent

波吉 Agent 是一个面向中文用户的 VS Code AI 编程助手扩展，采用侧边栏工作台形态，支持对话式代码协作、读取当前工作区上下文、调用文件工具以及执行终端命令。

当前版本优先保证稳定可用，适合作为正式交付版使用。

## 功能特性

- 中文界面，适合直接面向国内客户演示和交付
- 侧边栏对话工作台，支持历史会话切换和新建会话
- 支持文件读取、文件编辑、目录查看、文本搜索和命令执行
- 支持流式输出，并提供“思考中”动态反馈
- 支持从编辑器右键菜单把选中代码发送给助手
- 支持切换多种模型，默认使用 `DeepSeek V3.2`

## 当前说明

- 当前版本的每个会话默认独立处理
- 已保留历史会话列表，方便继续之前的任务
- 暂不主打跨会话记忆，避免在正式交付中引入不稳定行为

## 安装方式

### 方式一：通过 VSIX 安装

1. 在 VS Code 中打开命令面板
2. 执行 `Extensions: Install from VSIX...`
3. 选择打包产物 `boji1334-agent-1.0.0.vsix`

### 方式二：本地开发调试

```bash
npm install
npm run compile
```

然后在 VS Code 中按 `F5` 启动扩展开发宿主窗口。

## 使用方式

1. 在 VS Code 左侧活动栏打开“波吉助手”
2. 在设置中配置：
   - `bojiAgent.apiKey`
   - `bojiAgent.baseUrl`
   - `bojiAgent.model`
3. 在输入框中直接描述任务，或在编辑器中选中代码后使用右键菜单发送给助手

## 常用能力

- 解释代码
- 修复 Bug
- 查看文件和目录
- 搜索文本
- 执行命令并返回结果
- 梳理实现思路和重构建议

## 目录结构

```text
boji1334-agent/
├─ media/        # Webview 前端资源
├─ out/          # TypeScript 编译产物
├─ src/          # 扩展源码
├─ icon.png
├─ package.json
└─ README.md
```

## 开发命令

```bash
npm run compile
npx @vscode/vsce package
```

## 仓库地址

https://github.com/lcheng1334/boji1334-agent
