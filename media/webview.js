const vscode = acquireVsCodeApi();

const messagesEl = document.getElementById('messages');
const inputEl = document.getElementById('input');
const sendBtn = document.getElementById('sendBtn');
const modelSelect = document.getElementById('modelSelect');
const tokenDisplay = document.getElementById('tokenDisplay');
const statusBadge = document.getElementById('statusBadge');
const threadBadge = document.getElementById('threadBadge');
const sessionHeadline = document.getElementById('sessionHeadline');
const sessionMeta = document.getElementById('sessionMeta');
const drawerBackdrop = document.getElementById('drawerBackdrop');
const sessionsPanel = document.getElementById('sessionsPanel');
const sessionsList = document.getElementById('sessionsList');

const DEFAULT_META = '让 Boji 帮你查看代码、运行命令和整理结果。';

const QUICK_PROMPTS = [
  {
    label: '修复问题',
    detail: '复现问题、定位根因并完成修复。',
    prompt: '请先复现当前问题，定位根因，再完成修复，并说明验证步骤。'
  },
  {
    label: '代码评审',
    detail: '优先检查 Bug、回归风险和缺失测试。',
    prompt: '请像代码评审一样检查当前实现，优先指出 Bug、回归风险和缺失测试。'
  },
  {
    label: '解释代码',
    detail: '快速梳理这段代码的职责和关键细节。',
    prompt: '请解释当前代码的作用、关键流程和需要注意的边界条件。'
  },
  {
    label: '优化界面',
    detail: '不改行为，提升层级、留白和交互细节。',
    prompt: '请在不改变现有行为的前提下，优化界面层级、间距和交互细节。'
  }
];

const state = {
  isProcessing: false,
  currentRun: null,
  currentAiContent: ''
};

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function resizeInput() {
  inputEl.style.height = 'auto';
  inputEl.style.height = Math.min(Math.max(inputEl.scrollHeight, 56), 140) + 'px';
}

function scrollToBottom() {
  requestAnimationFrame(() => {
    messagesEl.scrollTop = messagesEl.scrollHeight;
  });
}

function renderMarkdown(markdown) {
  if (!markdown) {
    return '';
  }

  if (typeof marked !== 'undefined' && marked.parse) {
    try {
      return marked.parse(markdown);
    } catch (error) {}
  }

  return escapeHtml(markdown).replace(/\n/g, '<br>');
}

function setStatus(mode, text) {
  statusBadge.className = 'status-chip' + (mode ? ' ' + mode : '');
  statusBadge.textContent = text;
}

function setComposerMode(mode) {
  sendBtn.dataset.mode = mode;
  sendBtn.textContent = mode === 'stop' ? '停止' : '发送';
}

function setHeadline(text) {
  sessionHeadline.textContent = text || '新对话';
}

function setSessionMeta(text) {
  sessionMeta.textContent = text || DEFAULT_META;
}

function setThreadBadge(text) {
  threadBadge.textContent = text;
}

function updateUsage(usage) {
  if (!usage) {
    tokenDisplay.textContent = '暂无 Token';
    return;
  }

  tokenDisplay.textContent =
    '输入 ' + Number(usage.input || 0).toLocaleString() +
    ' / 输出 ' + Number(usage.output || 0).toLocaleString();
}

function openDrawer(open) {
  drawerBackdrop.classList.toggle('open', !!open);
}

function formatTime(value) {
  return new Date(value || Date.now()).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit'
  });
}

function showWelcome() {
  messagesEl.innerHTML =
    '<section class="empty-state">' +
      '<div class="welcome-card">' +
        '<div class="welcome-top">' +
          '<span class="welcome-tag">Boji 助手</span>' +
          '<span class="welcome-note">侧栏里的轻量工作台</span>' +
        '</div>' +
        '<h2>把任务直接交给智能体</h2>' +
        '<p>可以提问、修 Bug、让它读取文件或执行命令，尽量把空间留给真正有用的上下文和结果。</p>' +
      '</div>' +
      '<div class="prompt-grid">' +
        QUICK_PROMPTS.map((item) => (
          '<button class="prompt-card" data-prompt="' + escapeHtml(item.prompt) + '">' +
            '<strong>' + escapeHtml(item.label) + '</strong>' +
            '<span>' + escapeHtml(item.detail) + '</span>' +
          '</button>'
        )).join('') +
      '</div>' +
    '</section>';

  messagesEl.querySelectorAll('[data-prompt]').forEach((button) => {
    button.addEventListener('click', () => {
      inputEl.value = button.getAttribute('data-prompt') || '';
      resizeInput();
      inputEl.focus();
    });
  });

  setHeadline('新对话');
  setSessionMeta(DEFAULT_META);
  setThreadBadge('1 个活跃智能体');
}

function ensureThreadStarted() {
  const emptyState = messagesEl.querySelector('.empty-state');
  if (emptyState) {
    emptyState.remove();
  }
}

function stopProcessing() {
  state.isProcessing = false;
  setStatus('', '空闲');
  setComposerMode('send');
  setThreadBadge('1 个活跃智能体');
  if (sessionHeadline.textContent === '新对话') {
    setSessionMeta(DEFAULT_META);
  } else {
    setSessionMeta('当前会话已就绪，继续提问或切换历史会话。');
  }
  inputEl.focus();
}

function finalizeRun(text, mode) {
  if (!state.currentRun) {
    return;
  }

  state.currentRun.state.className = 'message-state' + (mode ? ' ' + mode : '');
  state.currentRun.state.textContent = text;
}

function resetResponse() {
  state.currentRun = null;
  state.currentAiContent = '';
}

function buildWaitingMarkup(title, detail) {
  return (
    '<div class="waiting-shell">' +
      '<div class="waiting-icon" aria-hidden="true"></div>' +
      '<div class="waiting-content">' +
        '<div class="waiting-title-row">' +
          '<strong class="waiting-label">' + escapeHtml(title) + '</strong>' +
          '<div class="thinking-dots" aria-hidden="true"><span></span><span></span><span></span></div>' +
        '</div>' +
        '<span class="waiting-detail">' + escapeHtml(detail) + '</span>' +
        '<div class="waiting-track" aria-hidden="true"><span></span></div>' +
      '</div>' +
    '</div>'
  );
}

function setWaitingState(run, title, detail) {
  if (!run || state.currentAiContent.trim()) {
    return;
  }

  run.response.classList.remove('error');
  run.response.classList.add('waiting');
  run.response.innerHTML = buildWaitingMarkup(title, detail);
}

function addUserMessage(text) {
  ensureThreadStarted();

  const wrapper = document.createElement('div');
  wrapper.className = 'message user';
  wrapper.innerHTML =
    '<div class="message-head">' +
      '<div class="message-role">' +
        '<div class="avatar user">你</div>' +
        '<div>' +
          '<strong>你</strong>' +
          '<span>任务输入 · ' + escapeHtml(formatTime()) + '</span>' +
        '</div>' +
      '</div>' +
    '</div>' +
    '<div class="message-bubble user-bubble"></div>';

  wrapper.querySelector('.user-bubble').textContent = text;
  messagesEl.appendChild(wrapper);
  setHeadline(text.slice(0, 36) || '当前任务');
  setSessionMeta('Boji 会结合当前工作区继续处理这项任务。');
  scrollToBottom();
}

function createAgentRun() {
  ensureThreadStarted();

  const wrapper = document.createElement('div');
  wrapper.className = 'message';
  wrapper.innerHTML =
    '<div class="message-head">' +
      '<div class="message-role">' +
        '<div class="avatar agent">B</div>' +
        '<div>' +
          '<strong>Boji 助手</strong>' +
          '<span>执行流 · ' + escapeHtml(getSelectedModelLabel()) + '</span>' +
        '</div>' +
      '</div>' +
      '<div class="message-state running">思考中</div>' +
    '</div>' +
    '<div class="activity-stream"></div>' +
    '<div class="message-bubble agent-bubble waiting"></div>';

  messagesEl.appendChild(wrapper);

  const response = wrapper.querySelector('.agent-bubble');
  response.innerHTML = buildWaitingMarkup('正在思考', '正在分析需求并准备输出结果');

  return {
    root: wrapper,
    activity: wrapper.querySelector('.activity-stream'),
    response,
    state: wrapper.querySelector('.message-state'),
    thinking: null,
    lastTool: null
  };
}

function startProcessing() {
  state.isProcessing = true;
  state.currentAiContent = '';
  state.currentRun = createAgentRun();
  setStatus('running', '思考中');
  setComposerMode('stop');
  setThreadBadge('1 个智能体运行中');
  setSessionMeta('正在分析当前任务，完成后会把结果显示在下方。');
  scrollToBottom();
}

function createThinkingCard() {
  const card = document.createElement('div');
  card.className = 'activity-card thinking-card';
  card.innerHTML =
    '<div class="activity-top">' +
      '<button class="thinking-toggle" type="button">' +
        '<div>' +
          '<div class="activity-label">思考过程</div>' +
          '<div class="activity-title">实时推理片段</div>' +
        '</div>' +
      '</button>' +
      '<div class="message-state">实时</div>' +
    '</div>' +
    '<div class="activity-body"></div>';

  card.querySelector('.thinking-toggle').addEventListener('click', () => {
    card.classList.toggle('open');
  });

  return card;
}

function summarizeTool(toolCall) {
  if (!toolCall) {
    return '工具活动';
  }

  if (toolCall.name === 'bash') {
    return toolCall.args && toolCall.args.command || 'Shell 命令';
  }

  if (toolCall.name === 'grep_search') {
    return (toolCall.args && toolCall.args.pattern || 'Search') +
      ' / ' +
      (toolCall.args && toolCall.args.path || '工作区');
  }

  return toolCall.args && toolCall.args.path ||
    toolCall.args && toolCall.args.file_path ||
    toolCall.args && toolCall.args.name ||
    '工作区操作';
}

function createToolCard(toolCall) {
  const card = document.createElement('div');
  card.className = 'activity-card';
  card.innerHTML =
    '<div class="activity-top">' +
      '<div>' +
        '<div class="activity-label">工具调用</div>' +
        '<div class="activity-title">' + escapeHtml(toolCall && toolCall.name || 'tool') + '</div>' +
      '</div>' +
      '<div class="message-state">工具</div>' +
    '</div>' +
    '<div class="activity-body">' + escapeHtml(summarizeTool(toolCall)) + '</div>';

  return card;
}

function renderSessionsList(sessions) {
  if (!sessions || sessions.length === 0) {
    sessionsList.innerHTML =
      '<div class="session-empty">' +
        '<strong>还没有历史会话</strong>' +
        '<span>开始一个任务后，这里会自动记录下来，方便你稍后继续。</span>' +
      '</div>';
    return;
  }

  sessionsList.innerHTML = sessions.map((session) => {
    const time = new Date(session.createdAt).toLocaleDateString([], {
      month: 'short',
      day: 'numeric'
    }) + ' ' + new Date(session.createdAt).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit'
    });

    const turns = `${session.turns || 0} 轮对话`;

    return (
      '<div class="thread-card' + (session.active ? ' active' : '') + '" data-id="' + escapeHtml(session.id) + '">' +
        '<div class="thread-card-top">' +
          '<div class="thread-card-title">' + escapeHtml(session.title || '未命名会话') + '</div>' +
          '<button class="thread-delete" data-delete="' + escapeHtml(session.id) + '" title="删除会话">×</button>' +
        '</div>' +
        '<div class="thread-card-preview">' + escapeHtml(session.preview || '暂无预览') + '</div>' +
        '<div class="thread-card-bottom">' +
          '<div class="thread-card-meta">' + escapeHtml(turns) + '</div>' +
          '<div class="thread-card-meta">' + escapeHtml(time) + '</div>' +
        '</div>' +
      '</div>'
    );
  }).join('');

  sessionsList.querySelectorAll('.thread-card').forEach((card) => {
    card.addEventListener('click', (event) => {
      const target = event.target;
      if (target && target.closest && target.closest('[data-delete]')) {
        return;
      }

      vscode.postMessage({ type: 'loadSession', id: card.dataset.id });
      openDrawer(false);
    });
  });

  sessionsList.querySelectorAll('[data-delete]').forEach((button) => {
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      vscode.postMessage({ type: 'deleteSession', id: button.getAttribute('data-delete') });
    });
  });
}

function renderStoredMessages(messages) {
  messagesEl.innerHTML = '';

  if (!messages || messages.length === 0) {
    showWelcome();
    return;
  }

  messages.forEach((message) => {
    if (message.role === 'user') {
      addUserMessage(message.content);
      return;
    }

    if (message.role === 'assistant') {
      const run = createAgentRun();
      run.state.className = 'message-state';
      run.state.textContent = '已完成';
      run.response.classList.remove('waiting');
      run.response.innerHTML = renderMarkdown(message.content);
      state.currentRun = null;
    }
  });

  const lastUser = messages.slice().reverse().find((message) => message.role === 'user' && message.content);
  if (lastUser) {
    setHeadline(lastUser.content.slice(0, 36));
    setSessionMeta('继续沿用这段会话的上下文。');
  }

  scrollToBottom();
}

function getSelectedModelLabel() {
  const selected = modelSelect.options[modelSelect.selectedIndex];
  return selected ? selected.textContent : modelSelect.value;
}

function handleSend() {
  if (state.isProcessing) {
    vscode.postMessage({ type: 'cancel' });
    setStatus('review', '正在停止');
    setSessionMeta('正在停止当前执行，请稍候。');
    return;
  }

  const text = inputEl.value.trim();
  if (!text) {
    return;
  }

  addUserMessage(text);
  inputEl.value = '';
  resizeInput();
  startProcessing();
  vscode.postMessage({ type: 'chat', text });
}

document.getElementById('historyBtn').addEventListener('click', () => {
  const opening = !drawerBackdrop.classList.contains('open');
  openDrawer(opening);
  if (opening) {
    vscode.postMessage({ type: 'getSessions' });
  }
});

document.getElementById('closeSessions').addEventListener('click', () => {
  openDrawer(false);
});

document.getElementById('newChatBtn').addEventListener('click', () => {
  vscode.postMessage({ type: 'newChat' });
});

document.getElementById('newChatBtnPanel').addEventListener('click', () => {
  vscode.postMessage({ type: 'newChat' });
  openDrawer(false);
});

drawerBackdrop.addEventListener('click', (event) => {
  if (event.target === drawerBackdrop) {
    openDrawer(false);
  }
});

sessionsPanel.addEventListener('click', (event) => {
  event.stopPropagation();
});

modelSelect.addEventListener('change', () => {
  vscode.postMessage({ type: 'switchModel', model: modelSelect.value });
});

sendBtn.addEventListener('click', handleSend);

inputEl.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    handleSend();
  }
});

inputEl.addEventListener('input', resizeInput);

window.addEventListener('error', (event) => {
  vscode.postMessage({
    type: 'webviewError',
    message: event.message + ' at ' + event.filename + ':' + event.lineno
  });
});

window.addEventListener('unhandledrejection', (event) => {
  vscode.postMessage({
    type: 'webviewError',
    message: String(event.reason)
  });
});

window.addEventListener('message', (event) => {
  const msg = event.data || {};

  switch (msg.type) {
    case 'start':
      setStatus('running', '处理中');
      setThreadBadge('1 个智能体运行中');
      setSessionMeta('正在执行当前任务，请稍候。');
      break;

    case 'text':
      if (!state.currentRun) {
        state.currentRun = createAgentRun();
      }
      state.currentAiContent += msg.content || '';
      state.currentRun.state.textContent = '处理中';
      setStatus('running', '处理中');
      state.currentRun.response.classList.remove('waiting');
      state.currentRun.response.innerHTML = renderMarkdown(state.currentAiContent);
      scrollToBottom();
      break;

    case 'thinking':
      if (!state.currentRun) {
        state.currentRun = createAgentRun();
      }
      if (!state.currentRun.thinking) {
        state.currentRun.thinking = createThinkingCard();
        state.currentRun.activity.appendChild(state.currentRun.thinking);
      }
      state.currentRun.thinking.querySelector('.activity-body').textContent += msg.content || '';
      scrollToBottom();
      break;

    case 'tool_call':
      if (!state.currentRun) {
        state.currentRun = createAgentRun();
      }
      state.currentRun.state.textContent = '处理中';
      setStatus('running', '处理中');
      state.currentRun.lastTool = createToolCard(msg.toolCall);
      state.currentRun.activity.appendChild(state.currentRun.lastTool);
      if (!state.currentAiContent.trim()) {
        setWaitingState(
          state.currentRun,
          '正在调用工具',
          (msg.toolCall && msg.toolCall.name ? `${msg.toolCall.name} 已启动` : '工具已启动') + '，正在读取结果并整理回复'
        );
      }
      scrollToBottom();
      break;

    case 'tool_result':
      if (!state.currentRun || !state.currentRun.lastTool || !msg.toolCall || !msg.toolCall.result) {
        break;
      }
      const result = document.createElement('div');
      result.className = 'tool-result';
      result.textContent = String(msg.toolCall.result).slice(0, 800);
      state.currentRun.lastTool.appendChild(result);
      if (!state.currentAiContent.trim()) {
        setWaitingState(
          state.currentRun,
          '正在整理结果',
          (msg.toolCall && msg.toolCall.name ? `${msg.toolCall.name} 已完成` : '工具已返回') + '，正在生成最终回复'
        );
      }
      scrollToBottom();
      break;

    case 'done':
      if (state.currentRun && (!state.currentAiContent || !state.currentAiContent.trim())) {
        state.currentRun.response.classList.remove('waiting');
        state.currentRun.response.innerHTML = '<div class="tool-placeholder">本次执行结束，但没有产生最终文本回复。</div>';
      }
      finalizeRun('已完成', '');
      stopProcessing();
      resetResponse();
      break;

    case 'error':
      if (!state.currentRun) {
        state.currentRun = createAgentRun();
      }
      state.currentRun.response.classList.remove('waiting');
      state.currentRun.response.classList.add('error');
      state.currentRun.response.innerHTML =
        '<div><strong>执行失败</strong></div>' +
        '<div style="margin-top:8px;color:var(--danger)">' + escapeHtml(msg.content) + '</div>';
      finalizeRun('错误', 'error');
      setStatus('error', '需要处理');
      setComposerMode('send');
      setThreadBadge('1 个活跃智能体');
      setSessionMeta('本次执行出错了，你可以修改问题后继续发送。');
      state.isProcessing = false;
      inputEl.focus();
      resetResponse();
      break;

    case 'usage':
      if (msg.usage) {
        updateUsage(msg.usage);
      }
      break;

    case 'config':
      if (msg.model) {
        modelSelect.value = msg.model;
      }
      break;

    case 'sessions':
      renderSessionsList(msg.sessions);
      break;

    case 'restoreSession':
      renderStoredMessages(msg.messages);
      stopProcessing();
      resetResponse();
      updateUsage();
      openDrawer(false);
      break;

    case 'clear':
      showWelcome();
      stopProcessing();
      resetResponse();
      updateUsage();
      openDrawer(false);
      break;

    case 'externalChat':
      if (state.isProcessing) {
        inputEl.value = msg.text || '';
        resizeInput();
        inputEl.focus();
        break;
      }
      addUserMessage(msg.text || '');
      startProcessing();
      vscode.postMessage({ type: 'chat', text: msg.text || '' });
      break;

    case 'fillInput':
      inputEl.value = msg.text || '';
      resizeInput();
      inputEl.focus();
      break;

    case 'memory':
      break;
  }
});

showWelcome();
updateUsage();
resizeInput();
inputEl.focus();
