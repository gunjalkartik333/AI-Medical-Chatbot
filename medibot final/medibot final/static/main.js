let currentConvId = null;
  let deleteTargetId = null;
  let isStreaming = false;

  // ── Init ──────────────────────────────────────────────────────────────────

  async function init() {
    await loadConversations();
  }

  async function loadConversations() {
    const res = await fetch('/api/conversations');
    const convs = await res.json();
    renderSidebar(convs);
  }

  function renderSidebar(convs) {
    const list = document.getElementById('conv-list');
    if (!convs.length) {
      list.innerHTML = '<div style="color:#475569;font-size:13px;padding:8px 8px;">No recent conversations</div>';
      return;
    }
    list.innerHTML = convs.map(c => `
      <div class="conv-item ${c.id === currentConvId ? 'active' : ''}" onclick="openConversation(${c.id})" data-id="${c.id}">
        <span class="conv-title">${escHtml(c.title)}</span>
        <button class="delete-btn" onclick="openDeleteModal(event, ${c.id})" title="Delete">&#215;</button>
      </div>
    `).join('');
  }

  // ── New Chat ──────────────────────────────────────────────────────────────

  async function newChat() {
    const res = await fetch('/api/conversations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'New Conversation' })
    });
    const conv = await res.json();
    currentConvId = conv.id;
    showChatView(conv.title, []);
    await loadConversations();
    document.getElementById('user-input').focus();
  }

  async function startWithPrompt(prompt) {
    await newChat();
    document.getElementById('user-input').value = prompt;
    sendMessage();
  }

  // ── Open Conversation ─────────────────────────────────────────────────────

  async function openConversation(id) {
    currentConvId = id;
    const res = await fetch(`/api/conversations/${id}`);
    const conv = await res.json();
    showChatView(conv.title, conv.messages);
    await loadConversations();
  }

  function showChatView(title, messages) {
    document.getElementById('empty-state').style.display = 'none';
    const chatView = document.getElementById('chat-view');
    chatView.style.display = 'flex';
    document.getElementById('chat-header').textContent = title;
    const container = document.getElementById('messages');
    container.innerHTML = '';
    messages.forEach(m => appendMessage(m.role, m.content, false));
    scrollBottom();
  }

  // ── Send Message ──────────────────────────────────────────────────────────

  async function sendMessage() {
    if (isStreaming) return;
    const input = document.getElementById('user-input');
    const text = input.value.trim();
    if (!text) return;

    if (!currentConvId) {
      await newChat();
    }

    input.value = '';
    autoResize(input);
    appendMessage('user', text);

    // Update title from first message
    const header = document.getElementById('chat-header');
    if (header.textContent === 'New Conversation') {
      const newTitle = text.length > 40 ? text.slice(0, 40) + '...' : text;
      header.textContent = newTitle;
      await fetch(`/api/conversations/${currentConvId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: newTitle })
      });
      await loadConversations();
    }

    // Typing indicator
    isStreaming = true;
    document.getElementById('send-btn').disabled = true;
    const typingRow = appendTyping();

    try {
      const response = await fetch(`/api/conversations/${currentConvId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: text })
      });

      typingRow.remove();
      const botBubble = appendMessage('bot', '', false);
      const bubbleEl = botBubble.querySelector('.bubble');
      let fullText = '';

      const reader = response.body.getReader();
      const decoder = new TextDecoder();

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = decoder.decode(value);
        const lines = chunk.split('\n');
        for (const line of lines) {
          if (line.startsWith('data: ')) {
            try {
              const data = JSON.parse(line.slice(6));
              if (data.content) {
                fullText += data.content;
                bubbleEl.innerHTML = DOMPurify.sanitize(marked.parse(fullText));
                scrollBottom();
              }
              if (data.done || data.error) {
                if (data.error) bubbleEl.textContent = 'Error: ' + data.error;
              }
            } catch (_) {}
          }
        }
      }
    } catch (err) {
      typingRow.remove();
      appendMessage('bot', 'Sorry, something went wrong. Please try again.');
    }

    isStreaming = false;
    document.getElementById('send-btn').disabled = false;
    await loadConversations();
  }

  // ── DOM Helpers ───────────────────────────────────────────────────────────

  function appendMessage(role, content, doScroll = true) {
    const isBot = role === 'bot' || role === 'assistant';
    const roleClass = isBot ? 'bot' : 'user';

    const container = document.getElementById('messages');
    const row = document.createElement('div');
    row.className = `message-row ${roleClass}`;

    const avatarEl = document.createElement('div');
    avatarEl.className = `avatar ${roleClass}`;
    avatarEl.textContent = isBot ? '⚕' : 'U';

    const bubble = document.createElement('div');
    bubble.className = `bubble ${roleClass}`;

    if (isBot && content) {
      bubble.innerHTML = DOMPurify.sanitize(marked.parse(content));
    } else {
      bubble.textContent = content;
    }

    row.appendChild(avatarEl);
    row.appendChild(bubble);
    container.appendChild(row);
    if (doScroll) scrollBottom();
    return row;
  }

  function appendTyping() {
    const container = document.getElementById('messages');
    const row = document.createElement('div');
    row.className = 'message-row';
    const avatarEl = document.createElement('div');
    avatarEl.className = 'avatar bot';
    avatarEl.textContent = '⚕';
    const indicator = document.createElement('div');
    indicator.className = 'typing-indicator';
    indicator.innerHTML = '<span></span><span></span><span></span>';
    row.appendChild(avatarEl);
    row.appendChild(indicator);
    container.appendChild(row);
    scrollBottom();
    return row;
  }

  function scrollBottom() {
    const m = document.getElementById('messages');
    m.scrollTop = m.scrollHeight;
  }

  function autoResize(el) {
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 120) + 'px';
  }

  function handleKey(e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  }

  function escHtml(str) {
    return str.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  }

  // ── Delete Modal ──────────────────────────────────────────────────────────

  function openDeleteModal(e, id) {
    e.stopPropagation();
    deleteTargetId = id;
    document.getElementById('modal-overlay').classList.add('show');
  }

  function closeModal() {
    document.getElementById('modal-overlay').classList.remove('show');
    deleteTargetId = null;
  }

  async function confirmDelete() {
    if (!deleteTargetId) return;
    await fetch(`/api/conversations/${deleteTargetId}`, { method: 'DELETE' });
    if (currentConvId === deleteTargetId) {
      currentConvId = null;
      document.getElementById('chat-view').style.display = 'none';
      document.getElementById('empty-state').style.display = 'flex';
    }
    closeModal();
    await loadConversations();
  }

  // ── Start ─────────────────────────────────────────────────────────────────
  init();
