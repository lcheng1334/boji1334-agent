import * as vscode from 'vscode';
import { Agent } from './agent';
import { getConfig } from './config';

interface ChatSession {
    id: string;
    title: string;
    createdAt: number;
    messages: { role: string; content: string }[];
}

const MAX_SESSIONS = 20;

let statusBarItem: vscode.StatusBarItem;

export function activate(context: vscode.ExtensionContext) {
    const provider = new ChatViewProvider(context.extensionUri, context);

    context.subscriptions.push(
        vscode.window.registerWebviewViewProvider('boji-agent.chatView', provider, {
            webviewOptions: { retainContextWhenHidden: true }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('boji-agent.newChat', () => provider.startNewChat()),
        vscode.commands.registerCommand('boji-agent.clearHistory', () => provider.clearAllSessions()),
        vscode.commands.registerCommand('boji-agent.focus', () => vscode.commands.executeCommand('boji-agent.chatView.focus')),
        vscode.commands.registerCommand('boji-agent.explainCode', async () => {
            const editor = vscode.window.activeTextEditor;
            if (!editor) { return; }
            const text = editor.document.getText(editor.selection);
            if (!text) { return; }
            const lang = editor.document.languageId;
            await provider.sendFromExternal(`请解释这段 ${lang} 代码的作用，并指出关键细节：\n\n\`\`\`${lang}\n${text}\n\`\`\``);
        }),
        vscode.commands.registerCommand('boji-agent.fixCode', async () => {
            const editor = vscode.window.activeTextEditor;
            if (!editor) { return; }
            const text = editor.document.getText(editor.selection);
            if (!text) { return; }
            const lang = editor.document.languageId;
            const filePath = editor.document.uri.fsPath;
            await provider.sendFromExternal(`请修复这个文件中的问题：${filePath}\n\n\`\`\`${lang}\n${text}\n\`\`\``);
        }),
        vscode.commands.registerCommand('boji-agent.sendToAgent', async () => {
            const editor = vscode.window.activeTextEditor;
            if (!editor) { return; }
            const text = editor.document.getText(editor.selection);
            if (!text) { return; }
            await provider.fillInput(text);
        })
    );

    statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    statusBarItem.command = 'boji-agent.focus';
    updateStatusBar(false);
    statusBarItem.show();
    context.subscriptions.push(statusBarItem);

    provider.onStatusChange = (processing) => updateStatusBar(processing);
}

function updateStatusBar(isProcessing: boolean) {
    const modelShort = getConfig().model.split('/').pop() || getConfig().model;
    statusBarItem.text = isProcessing ? `$(loading~spin) Boji / ${modelShort}` : `$(hubot) Boji / ${modelShort}`;
    statusBarItem.tooltip = isProcessing ? 'Boji 助手正在处理中' : '打开 Boji 助手';
}

class ChatViewProvider implements vscode.WebviewViewProvider {
    private webviewView?: vscode.WebviewView;
    private agent = new Agent();
    private currentSessionId = this.generateId();
    private sessions: ChatSession[];
    private requestSerial = 0;
    public onStatusChange?: (isProcessing: boolean) => void;

    constructor(
        private readonly extensionUri: vscode.Uri,
        private readonly context: vscode.ExtensionContext
    ) {
        this.sessions = this.context.globalState.get<ChatSession[]>('chatSessions', []);
        this.updateAgentSharedMemory();
        this.context.subscriptions.push(
            vscode.workspace.onDidChangeConfiguration((e) => {
                if (e.affectsConfiguration('bojiAgent')) {
                    this.postToWebview({ type: 'config', model: getConfig().model });
                }
            })
        );
    }

    resolveWebviewView(webviewView: vscode.WebviewView) {
        this.webviewView = webviewView;
        webviewView.webview.options = {
            enableScripts: true,
            localResourceRoots: [this.extensionUri],
        };
        webviewView.webview.html = this.getHtml();

        this.postToWebview({ type: 'config', model: getConfig().model });
        this.postToWebview({ type: 'sessions', sessions: this.getSessionList() });
        this.postToWebview({ type: 'memory', sessionCount: this.getMemorySessionCount() });

        webviewView.webview.onDidReceiveMessage(async (message) => {
            switch (message.type) {
                case 'webviewError':
                    void vscode.window.showErrorMessage(`Webview Error: ${message.message}`);
                    console.error(`Webview Error: ${message.message}`);
                    break;
                case 'chat':
                    await this.handleChat(message.text);
                    break;
                case 'cancel':
                    this.handleCancel();
                    break;
                case 'switchModel':
                    await vscode.workspace.getConfiguration('bojiAgent').update('model', message.model, true);
                    this.postToWebview({ type: 'config', model: message.model });
                    break;
                case 'newChat':
                    this.startNewChat();
                    break;
                case 'loadSession':
                    this.loadSession(message.id);
                    break;
                case 'deleteSession':
                    this.deleteSession(message.id);
                    break;
                case 'getSessions':
                    this.postToWebview({ type: 'sessions', sessions: this.getSessionList() });
                    break;
            }
        });
    }

    startNewChat() {
        this.invalidatePendingRequest();
        this.saveCurrentSession();
        this.currentSessionId = this.generateId();
        this.agent = new Agent();
        this.updateAgentSharedMemory();
        this.postToWebview({ type: 'clear' });
        this.postToWebview({ type: 'sessions', sessions: this.getSessionList() });
        this.postToWebview({ type: 'memory', sessionCount: this.getMemorySessionCount() });
    }

    clearAllSessions() {
        this.invalidatePendingRequest();
        this.sessions = [];
        void this.context.globalState.update('chatSessions', this.sessions);
        this.currentSessionId = this.generateId();
        this.agent = new Agent();
        this.updateAgentSharedMemory();
        this.postToWebview({ type: 'clear' });
        this.postToWebview({ type: 'sessions', sessions: [] });
        this.postToWebview({ type: 'memory', sessionCount: 0 });
    }

    async sendFromExternal(text: string) {
        const webview = await this.getReadyWebview();
        if (!webview) {
            void vscode.window.showWarningMessage('暂时无法打开 Boji 助手面板，请稍后重试。');
            return;
        }
        void webview.postMessage({ type: 'externalChat', text });
    }

    async fillInput(text: string) {
        const webview = await this.getReadyWebview();
        if (!webview) {
            void vscode.window.showWarningMessage('暂时无法打开 Boji 助手面板，请稍后重试。');
            return;
        }
        void webview.postMessage({ type: 'fillInput', text });
    }

    private postToWebview(message: unknown): boolean {
        const webview = this.webviewView?.webview;
        if (!webview) { return false; }
        void webview.postMessage(message);
        return true;
    }

    private invalidatePendingRequest() {
        this.requestSerial++;
        this.agent.abort();
        this.onStatusChange?.(false);
    }

    private async getReadyWebview(): Promise<vscode.Webview | undefined> {
        await vscode.commands.executeCommand('boji-agent.chatView.focus');
        if (this.webviewView?.webview) { return this.webviewView.webview; }
        for (let attempt = 0; attempt < 20; attempt++) {
            await new Promise(resolve => setTimeout(resolve, 50));
            if (this.webviewView?.webview) { return this.webviewView.webview; }
        }
        return undefined;
    }

    private generateId(): string {
        return Date.now().toString(36) + Math.random().toString(36).substring(2, 8);
    }

    private getSessionList() {
        return [...this.sessions]
            .sort((a, b) => b.createdAt - a.createdAt)
            .map(session => {
                const previewSource = [...session.messages].reverse().find(message => message.content.trim().length > 0);
                return {
                    id: session.id,
                    title: session.title,
                    createdAt: session.createdAt,
                    active: session.id === this.currentSessionId,
                    preview: previewSource ? previewSource.content.replace(/\s+/g, ' ').slice(0, 96) : '暂无消息',
                    turns: session.messages.filter(message => message.role === 'user').length,
                };
            });
    }

    private trimForMemory(text: string, maxLength: number = 140) {
        const normalized = text.replace(/\s+/g, ' ').trim();
        if (normalized.length <= maxLength) {
            return normalized;
        }
        return normalized.slice(0, maxLength) + '...';
    }

    private buildSharedMemory() {
        const recentSessions = [...this.sessions]
            .filter(session => session.id !== this.currentSessionId && session.messages.length > 0)
            .sort((a, b) => b.createdAt - a.createdAt)
            .slice(0, 4);

        if (recentSessions.length === 0) {
            return '';
        }

        const blocks: string[] = [];
        let remaining = 2200;

        for (const session of recentSessions) {
            const recentMessages = session.messages
                .filter(message => typeof message.content === 'string' && message.content.trim().length > 0)
                .slice(-4)
                .map(message => `${message.role === 'user' ? '用户' : '助手'}: ${this.trimForMemory(message.content)}`);

            const block = [
                `会话标题: ${this.trimForMemory(session.title, 60) || '未命名会话'}`,
                `时间: ${new Date(session.createdAt).toLocaleString()}`,
                ...recentMessages,
            ].join('\n');

            if (block.length > remaining) {
                break;
            }

            blocks.push(block);
            remaining -= block.length + 2;
        }

        return blocks.join('\n\n');
    }

    private getMemorySessionCount() {
        return this.sessions.filter(session => session.id !== this.currentSessionId && session.messages.length > 0).length;
    }

    private updateAgentSharedMemory() {
        this.agent.setSharedMemory('');
    }

    private saveCurrentSession() {
        const messages = this.agent.getSerializableMessages();
        if (messages.length === 0) { return; }
        const firstUser = messages.find(message => message.role === 'user');
        const title = firstUser ? firstUser.content.substring(0, 48).replace(/\n/g, ' ') : '新对话';
        const existingIndex = this.sessions.findIndex(session => session.id === this.currentSessionId);
        const session: ChatSession = {
            id: this.currentSessionId,
            title,
            createdAt: existingIndex >= 0 ? this.sessions[existingIndex].createdAt : Date.now(),
            messages,
        };
        if (existingIndex >= 0) {
            this.sessions[existingIndex] = session;
        } else {
            this.sessions.unshift(session);
        }
        if (this.sessions.length > MAX_SESSIONS) {
            this.sessions = this.sessions.slice(0, MAX_SESSIONS);
        }
        void this.context.globalState.update('chatSessions', this.sessions);
    }

    private loadSession(sessionId: string) {
        const session = this.sessions.find(item => item.id === sessionId);
        if (!session) { return; }
        this.invalidatePendingRequest();
        this.saveCurrentSession();
        this.currentSessionId = session.id;
        this.agent = new Agent();
        this.agent.loadMessages(session.messages);
        this.updateAgentSharedMemory();
        this.postToWebview({ type: 'restoreSession', messages: session.messages });
        this.postToWebview({ type: 'sessions', sessions: this.getSessionList() });
        this.postToWebview({ type: 'memory', sessionCount: this.getMemorySessionCount() });
    }

    private deleteSession(sessionId: string) {
        this.sessions = this.sessions.filter(session => session.id !== sessionId);
        void this.context.globalState.update('chatSessions', this.sessions);
        if (sessionId === this.currentSessionId) {
            this.invalidatePendingRequest();
            this.currentSessionId = this.generateId();
            this.agent = new Agent();
            this.updateAgentSharedMemory();
            this.postToWebview({ type: 'clear' });
        }
        this.updateAgentSharedMemory();
        this.postToWebview({ type: 'sessions', sessions: this.getSessionList() });
        this.postToWebview({ type: 'memory', sessionCount: this.getMemorySessionCount() });
    }

    private async handleChat(text: string) {
        if (!this.webviewView?.webview) { return; }
        const requestId = ++this.requestSerial;
        this.updateAgentSharedMemory();
        this.onStatusChange?.(true);
        this.postToWebview({ type: 'start' });
        await this.agent.chat(text, (event) => {
            if (requestId !== this.requestSerial) { return; }
            this.postToWebview(event);
        });
        if (requestId !== this.requestSerial) { return; }
        this.onStatusChange?.(false);
        this.saveCurrentSession();
        this.updateAgentSharedMemory();
        this.postToWebview({ type: 'sessions', sessions: this.getSessionList() });
        this.postToWebview({ type: 'memory', sessionCount: this.getMemorySessionCount() });
    }

    private handleCancel() {
        this.agent.abort();
    }

    private getHtml(): string {
        const webview = this.webviewView!.webview;
        const nonce = this.getNonce();
        const markedUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'node_modules', 'marked', 'lib', 'marked.umd.js'));
        const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'webview.css'));
        const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'webview.js'));

        return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}' ${webview.cspSource} 'unsafe-eval';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${styleUri}">
</head>
<body>
<div class="shell">
  <header class="header-strip panel">
    <div class="header-main">
        <div class="brand">
        <div class="brand-mark">B</div>
        <div class="brand-copy">
          <strong id="sessionHeadline">新对话</strong>
          <span id="sessionMeta">让 Boji 帮你查看代码、运行命令和整理结果。</span>
        </div>
      </div>
      <div class="header-actions">
        <button class="toolbar-btn" id="historyBtn" title="打开历史会话">历史会话</button>
        <button class="toolbar-btn accent" id="newChatBtn" title="开始新会话">新建</button>
      </div>
    </div>
    <div class="header-status">
      <span class="status-chip" id="statusBadge">空闲</span>
      <span class="toolbar-chip" id="threadBadge">1 个活跃智能体</span>
      <span class="toolbar-chip" id="tokenDisplay">暂无 Token</span>
    </div>
  </header>

  <main class="workspace panel">
    <div id="messages"></div>
    <div class="drawer-backdrop" id="drawerBackdrop">
      <aside class="session-drawer" id="sessionsPanel" aria-label="历史会话">
        <div class="drawer-header">
          <div>
            <strong>历史会话</strong>
            <span>继续之前的任务，或切换到新的工作主题。</span>
          </div>
          <div class="drawer-actions">
            <button class="toolbar-btn" id="newChatBtnPanel" title="开始新会话">新建</button>
            <button class="toolbar-btn" id="closeSessions" title="关闭会话列表">关闭</button>
          </div>
        </div>
        <div class="drawer-list" id="sessionsList"></div>
      </aside>
    </div>
  </main>

  <footer class="composer panel">
    <textarea id="input" rows="1" placeholder="描述你希望智能体处理的任务、Bug 或改动..."></textarea>
    <div class="composer-row">
      <div class="composer-controls">
        <select id="modelSelect">
          <option value="deepseek-ai/DeepSeek-V3.2">DeepSeek V3.2</option>
          <option value="anthropic/claude-sonnet-4-20250514">Claude Sonnet 4 (20250514)</option>
          <option value="google/gemini-2.5-pro-preview-03-25">Gemini 2.5 Pro (03-25)</option>
          <option value="openai/gpt-4.1-2025-04-14">GPT-4.1 (20250414)</option>
          <option value="deepseek-ai/DeepSeek-R1-0528">DeepSeek R1 (0528) / Reasoning</option>
          <option value="openai/gpt-4.1-mini-2025-04-14">GPT-4.1 Mini (20250414)</option>
        </select>
        <div class="composer-hint">Enter 发送 | Shift+Enter 换行</div>
      </div>
      <button id="sendBtn" data-mode="send">发送</button>
    </div>
  </footer>
</div>
<script nonce="${nonce}" src="${markedUri}"></script>
<script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
    }

    private getNonce() {
        let text = '';
        const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
        for (let i = 0; i < 32; i++) {
            text += possible.charAt(Math.floor(Math.random() * possible.length));
        }
        return text;
    }
}

export function deactivate() { }
