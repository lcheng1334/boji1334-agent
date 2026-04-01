import OpenAI from 'openai';
import { getConfig, SYSTEM_PROMPT } from './config';
import { TOOL_DEFINITIONS, executeTool } from './tools';
import { getEditorContext, formatContextForPrompt } from './context';

const MAX_TURNS = 30;

export interface ToolCallInfo {
    name: string;
    args: Record<string, any>;
    result?: string;
}

export interface AgentEvent {
    type: 'text' | 'thinking' | 'tool_call' | 'tool_result' | 'done' | 'error' | 'usage';
    content?: string;
    toolCall?: ToolCallInfo;
    usage?: { input: number; output: number };
}

type EventCallback = (event: AgentEvent) => void;

export class Agent {
    private messages: OpenAI.Chat.ChatCompletionMessageParam[] = [];
    private totalInput = 0;
    private totalOutput = 0;
    private abortController: AbortController | null = null;
    private sharedMemory = '';

    constructor() {
        this.reset();
    }

    reset() {
        this.messages = [{ role: 'system', content: SYSTEM_PROMPT }];
        this.totalInput = 0;
        this.totalOutput = 0;
        this.abortController = null;
    }

    getUsage() {
        return { input: this.totalInput, output: this.totalOutput };
    }

    setSharedMemory(memory: string) {
        this.sharedMemory = memory.trim();
    }

    /** 中断当前正在进行的请求 */
    abort() {
        if (this.abortController) {
            this.abortController.abort();
            this.abortController = null;
        }
    }

    /** 导出可序列化的消息历史(仅 user + assistant 文本) */
    getSerializableMessages(): { role: string; content: string }[] {
        return this.messages
            .filter(m => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content)
            .map(m => ({ role: m.role, content: m.content as string }));
    }

    /** 从存储中恢复消息历史 */
    loadMessages(saved: { role: string; content: string }[]) {
        this.reset();
        for (const msg of saved) {
            this.messages.push({
                role: msg.role as 'user' | 'assistant',
                content: msg.content,
            });
        }
    }

    /**
     * 截断消息到第 N 条用户消息（0-indexed），删除该消息及之后的所有消息。
     * 用于"编辑消息"功能：删除旧消息后重新发送。
     */
    truncateAtUserMessage(userMsgIndex: number) {
        // 找到 messages 中第 userMsgIndex 条 user 消息的位置
        let count = 0;
        for (let i = 0; i < this.messages.length; i++) {
            if (this.messages[i].role === 'user') {
                if (count === userMsgIndex) {
                    // 截断：只保留此位置之前的消息
                    this.messages = this.messages.slice(0, i);
                    return;
                }
                count++;
            }
        }
    }

    async chat(userInput: string, onEvent: EventCallback) {
        // 动态更新 system prompt 中的上下文信息
        const ctx = getEditorContext();
        const contextStr = formatContextForPrompt(ctx);
        const systemParts = [SYSTEM_PROMPT, contextStr];
        if (this.sharedMemory) {
            systemParts.push(
                '跨会话记忆（来自之前会话的摘要，可能不完整；如果重要，请向用户确认）：\n' + this.sharedMemory
            );
        }
        this.messages[0] = {
            role: 'system',
            content: systemParts.join('\n\n'),
        };

        this.messages.push({ role: 'user', content: userInput });

        const config = getConfig();

        if (!config.apiKey) {
            onEvent({ type: 'error', content: '请先在设置中配置 API Key：文件 → 首选项 → 设置 → 搜索 "bojiAgent"' });
            return;
        }

        const client = new OpenAI({
            apiKey: config.apiKey,
            baseURL: config.baseUrl,
        });

        this.abortController = new AbortController();

        for (let turn = 0; turn < MAX_TURNS; turn++) {
            try {
                // 调用 API（流式）
                const stream = await client.chat.completions.create({
                    model: config.model,
                    messages: this.messages,
                    tools: TOOL_DEFINITIONS,
                    tool_choice: 'auto',
                    stream: true,
                }, {
                    signal: this.abortController.signal,
                });

                let fullContent = '';
                let thinkingContent = '';
                let toolCalls: Map<number, { id: string; name: string; arguments: string }> = new Map();

                for await (const chunk of stream) {
                    // 检查是否被取消
                    if (this.abortController?.signal.aborted) {
                        throw new DOMException('Aborted', 'AbortError');
                    }

                    const delta = chunk.choices[0]?.delta;

                    // 思考过程 (DeepSeek R1)
                    if ((delta as any)?.reasoning_content) {
                        thinkingContent += (delta as any).reasoning_content;
                        onEvent({ type: 'thinking', content: (delta as any).reasoning_content });
                    }

                    // 文本内容
                    if (delta?.content) {
                        fullContent += delta.content;
                        onEvent({ type: 'text', content: delta.content });
                    }

                    // 工具调用
                    if (delta?.tool_calls) {
                        for (const tc of delta.tool_calls) {
                            const idx = tc.index;
                            if (!toolCalls.has(idx)) {
                                toolCalls.set(idx, { id: tc.id || '', name: tc.function?.name || '', arguments: '' });
                            }
                            const existing = toolCalls.get(idx)!;
                            if (tc.id) { existing.id = tc.id; }
                            if (tc.function?.name) { existing.name = tc.function.name; }
                            if (tc.function?.arguments) { existing.arguments += tc.function.arguments; }
                        }
                    }

                    // 统计 token
                    if (chunk.usage) {
                        this.totalInput += chunk.usage.prompt_tokens;
                        this.totalOutput += chunk.usage.completion_tokens;
                        onEvent({ type: 'usage', usage: { input: this.totalInput, output: this.totalOutput } });
                    }
                }

                // 构建助手消息
                const hasAssistantContent = fullContent.length > 0;
                const hasToolCalls = toolCalls.size > 0;

                if (!hasAssistantContent && !hasToolCalls) {
                    this.abortController = null;
                    onEvent({ type: 'error', content: '模型本轮没有返回有效内容，请重试。' });
                    return;
                }

                const assistantMsg: OpenAI.Chat.ChatCompletionAssistantMessageParam = {
                    role: 'assistant',
                    content: hasAssistantContent ? fullContent : null,
                };

                if (hasToolCalls) {
                    assistantMsg.tool_calls = Array.from(toolCalls.values()).map(tc => ({
                        id: tc.id,
                        type: 'function' as const,
                        function: { name: tc.name, arguments: tc.arguments }
                    }));
                }

                this.messages.push(assistantMsg);

                // 如果有工具调用 → 执行并继续循环
                if (hasToolCalls) {
                    for (const [, tc] of toolCalls) {
                        let args: Record<string, any> = {};
                        try { args = JSON.parse(tc.arguments); } catch { }

                        const toolInfo: ToolCallInfo = { name: tc.name, args };
                        onEvent({ type: 'tool_call', toolCall: toolInfo });

                        // 检查取消
                        if (this.abortController?.signal.aborted) {
                            throw new DOMException('Aborted', 'AbortError');
                        }

                        // 执行工具
                        const result = await executeTool(tc.name, args);
                        toolInfo.result = result;
                        onEvent({ type: 'tool_result', toolCall: toolInfo });

                        // 回传工具结果
                        this.messages.push({
                            role: 'tool',
                            tool_call_id: tc.id,
                            content: result,
                        });
                    }
                    continue; // 继续循环
                }

                // 没有工具调用 → 完成
                this.abortController = null;
                onEvent({ type: 'done' });
                return;

            } catch (error: any) {
                this.abortController = null;
                if (error.name === 'AbortError') {
                    // 用户主动取消，保留已有内容
                    onEvent({ type: 'done' });
                    return;
                }
                onEvent({ type: 'error', content: `API 错误: ${error.message}` });
                return;
            }
        }

        this.abortController = null;
        onEvent({ type: 'error', content: '⚠ 达到最大轮数限制' });
    }
}
