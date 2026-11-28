/* 青言 · 适老化改造建议评估 —— 前端逻辑（原生 JS，无构建） */

import { speechSupported, createSpeechInput } from './speech.js';

const $ = (sel, root = document) => root.querySelector(sel);

const els = {
  chat: $('#chat'),
  welcome: $('#welcome'),
  composer: $('#composer'),
  input: $('#input'),
  send: $('#sendBtn'),
  sendLabel: $('.send-label', $('#sendBtn')),
  newChat: $('#newChatBtn'),
  textSize: $('#textSizeBtn'),
  status: $('#status'),
  toast: $('#toast'),
  mic: $('#micBtn'),
  recordingBar: $('#recordingBar'),
  recordingTime: $('#recordingTime'),
};

const STORE_KEY = 'qing-yan.chat.v1';
const SIZE_KEY = 'qing-yan.text-size';
const SIZES = ['normal', 'large', 'xlarge'];

let speechControl = null;
let speechBase = '';

const state = {
  history: [],          // 发给模型的上下文 [{role:'user'|'assistant', content}]
  messages: [],         // 页面消息，用于本地恢复
  context: { problem: '', space: '', people: '' },
  streaming: false,
  controller: null,
};

/* ---------------- 工具 ---------------- */

const escapeHtml = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function timeNow() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

let toastTimer = null;
function toast(msg) {
  els.toast.textContent = msg;
  els.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove('show'), 2400);
}

function copyText(text) {
  const done = () => toast('已复制，可以贴到报告里了');
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
  } else fallbackCopy(text, done);
}

function fallbackCopy(text, done) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
    done();
  } catch {
    toast('复制失败，请手动选中文字');
  } finally {
    ta.remove();
  }
}

function scrollToBottom(force = false) {
  if (!force && userScrolledUp) return;
  els.chat.scrollTop = els.chat.scrollHeight;
  syncOverflowState();
}

/** 内容超出时给底部留出输入框高度；不超出时保持垂直居中 */
function syncOverflowState() {
  const overflow = els.chat.scrollHeight > els.chat.clientHeight + 8;
  els.chat.classList.toggle('is-overflowing', overflow);
}

let userScrolledUp = false;
els.chat.addEventListener('scroll', () => {
  const distance = els.chat.scrollHeight - els.chat.scrollTop - els.chat.clientHeight;
  userScrolledUp = distance > 100;
  syncOverflowState();
}, { passive: true });

/* ---------------- 轻量 Markdown ---------------- */

function renderInline(text) {
  let html = escapeHtml(text);
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/(^|[\s，。；：！？、)】」])\*([^*\n]+)\*(?=$|[\s，。；：！？、(\[【「"])/g, '$1<em>$2</em>');
  return html;
}

function renderMarkdown(text) {
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  let list = null;

  const flush = () => {
    if (!list) return;
    const ul = document.createElement('ul');
    for (const item of list) {
      const li = document.createElement('li');
      li.innerHTML = renderInline(item);
      ul.appendChild(li);
    }
    blocks.push(ul);
    list = null;
  };

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) { flush(); continue; }
    const bullet = line.match(/^(?:[-*•·]|\d+[.、)])\s+(.*)$/);
    if (bullet) {
      if (!list) list = [];
      list.push(bullet[1]);
      continue;
    }
    flush();
    const p = document.createElement('p');
    if (/^#{1,4}\s+/.test(line)) p.innerHTML = renderInline(line.replace(/^#{1,4}\s+/, ''));
    else p.innerHTML = renderInline(line);
    blocks.push(p);
  }
  flush();
  if (blocks.length === 0) blocks.push(el('p', '', ''));
  return blocks;
}

/* ---------------- 渲染 ---------------- */

function hideWelcome() {
  if (els.welcome && els.welcome.isConnected) els.welcome.remove();
}

function createMsgShell(role, time) {
  const wrap = el('div', `msg msg-${role}`);
  const head = el('div', 'msg-head');
  const avatar = el('div', 'avatar', role === 'bot' ? '青' : '我');
  avatar.setAttribute('aria-hidden', 'true');
  const who = el('span', 'msg-who', role === 'bot' ? '青言' : '学生');
  const stamp = el('span', 'msg-time', time || timeNow());
  head.append(avatar, who, stamp);
  const body = el('div', role === 'user' ? 'bubble-user' : 'body');
  wrap.append(head, body);
  return { wrap, body };
}

function renderUser(text) {
  hideWelcome();
  const { wrap, body } = createMsgShell('user');
  body.textContent = text;
  els.chat.appendChild(wrap);
  scrollToBottom(true);
}

const CARD_META = {
  feasibility: { title: '可行性', cls: 'feasibility', icon: 'check-circle' },
  safety: { title: '安全风险', cls: 'safety', icon: 'alert' },
  compliance: { title: '合规风险', cls: 'compliance', icon: 'shield' },
  consensus: { title: '居民共识', cls: 'consensus', icon: 'users' },
  improvements: { title: '推进建议', cls: 'improvements', icon: 'lightbulb' },
};

const ICONS = {
  'check-circle': '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m8.5 12.2 2.4 2.4 4.6-4.9"/></svg>',
  alert: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.3 3.9 2.5 17.4A1.6 1.6 0 0 0 3.9 20h16.2a1.6 1.6 0 0 0 1.4-2.6L13.7 3.9a1.6 1.6 0 0 0-2.7 0Z"/><path d="M12 9v4.5M12 17h.01"/></svg>',
  shield: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 5 6v6c0 4.4 3 7.8 7 9 4-1.2 7-4.6 7-9V6l-7-3Z"/><path d="m9.3 12 1.9 1.9 3.5-3.8"/></svg>',
  lightbulb: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.6 10.8c.6.5.9 1.2.9 1.9v.3h5.4v-.3c0-.7.3-1.4.9-1.9A6 6 0 0 0 12 3Z"/></svg>',
  users: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 20v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 18.5V20"/><circle cx="10" cy="8" r="3.2"/><path d="M17 4.2a3.2 3.2 0 0 1 0 6M20 20v-1.4a3.4 3.4 0 0 0-2.4-3.2"/></svg>',
  spark: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/></svg>',
};

const asList = (v) => (Array.isArray(v) ? v : [])
  .map((x) => String(x ?? '').trim())
  .filter(Boolean)
  .slice(0, 3);

function clampScore(v) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(1, Math.min(5, n)) : 0;
}

function renderScores(scores) {
  if (!scores || typeof scores !== 'object') return null;
  const defs = [
    ['可行性', 'feasibility'],
    ['安全', 'safety'],
    ['合规', 'compliance'],
    ['居民共识', 'consensus'],
    ['适老性', 'elderly_friendly'],
  ];
  const strip = el('div', 'score-strip');
  strip.setAttribute('aria-label', '评估得分');
  for (const [name, key] of defs) {
    const score = clampScore(scores[key]);
    if (!score) continue;
    const item = el('div', 'score');
    item.dataset.score = String(score);
    item.appendChild(el('span', 'score-name', name));
    const dots = el('span', 'score-dots');
    dots.setAttribute('role', 'img');
    dots.setAttribute('aria-label', `${name} ${score} 分，满分 5 分`);
    for (let i = 1; i <= 5; i++) dots.appendChild(el('i', i <= score ? 'score-dot on' : 'score-dot'));
    item.appendChild(dots);
    strip.appendChild(item);
  }
  return strip.childElementCount ? strip : null;
}

function renderCard(kind, items) {
  const meta = CARD_META[kind];
  const list = asList(items);
  const card = el('section', 'card');
  card.dataset.kind = meta.cls;
  const head = el('h3', 'card-head');
  head.innerHTML = ICONS[meta.icon] || '';
  head.appendChild(document.createTextNode(meta.title));
  card.appendChild(head);

  if (list.length === 0) {
    if (kind === 'safety' || kind === 'compliance') {
      const p = el('p', 'ok');
      p.innerHTML = ICONS['check-circle'];
      p.appendChild(document.createTextNode('暂未发现明显风险'));
      card.appendChild(p);
    } else {
      const p = el('p', 'ok', '暂无');
      card.appendChild(p);
    }
    return card;
  }
  const ul = document.createElement('ul');
  for (const item of list) {
    const li = document.createElement('li');
    li.textContent = item;
    ul.appendChild(li);
  }
  card.appendChild(ul);
  return card;
}

function buildStructuredBody(payload, body) {
  body.replaceChildren();
  const reply = el('div', 'reply');
  for (const block of renderMarkdown(payload.reply)) reply.appendChild(block);
  body.appendChild(reply);

  const cards = el('div', 'cards');
  cards.appendChild(renderCard('feasibility', payload.feasibility));
  cards.appendChild(renderCard('safety', payload.safety_risk));
  cards.appendChild(renderCard('compliance', payload.compliance_risk));
  cards.appendChild(renderCard('consensus', payload.consensus));
  const improvements = asList(payload.improvements);
  if (improvements.length) cards.appendChild(renderCard('improvements', improvements));

  // 闲聊/追问类回答没有评估内容时，只显示回复，不铺满「暂无」卡片
  const hasEvaluation = [
    payload.feasibility,
    payload.safety_risk,
    payload.compliance_risk,
    payload.consensus,
    improvements,
  ].some((list) => asList(list).length > 0);

  if (hasEvaluation) {
    const strip = renderScores(payload.scores);
    if (strip) body.appendChild(strip);
    body.appendChild(cards);
  }
}

function normalizePayload(payload, raw) {
  const rawReply = typeof payload?.reply === 'string' ? payload.reply.trim() : '';
  const rawText = typeof raw === 'string' ? raw.trim() : '';
  const reply = rawReply || (rawText.startsWith('{') ? '' : rawText) || '这次我还没想好怎么回答，能再问一次吗？';
  return {
    reply,
    scores: payload?.scores && typeof payload.scores === 'object' ? payload.scores : null,
    feasibility: asList(payload?.feasibility),
    safety_risk: asList(payload?.safety_risk),
    compliance_risk: asList(payload?.compliance_risk),
    consensus: asList(payload?.consensus),
    improvements: asList(payload?.improvements),
  };
}

function plainTextOf(payload, raw) {
  const parts = [String(payload?.reply ?? '').trim()];
  if (!parts[0] && raw) parts[0] = String(raw).trim();
  const push = (title, items) => {
    const list = asList(items);
    if (list.length) parts.push(`\n【${title}】\n${list.map((x) => `· ${x}`).join('\n')}`);
  };
  push('可行性', payload?.feasibility);
  push('安全风险', payload?.safety_risk);
  push('合规风险', payload?.compliance_risk);
  push('居民共识', payload?.consensus);
  push('推进建议', payload?.improvements);
  return parts.filter(Boolean).join('\n');
}

function addActions(body, payload, raw) {
  const actions = el('div', 'msg-actions');
  const copyBtn = el('button', 'action-btn', '复制建议');
  copyBtn.type = 'button';
  copyBtn.addEventListener('click', () => copyText(plainTextOf(payload, raw)));
  const again = el('button', 'action-btn', '再问一句');
  again.type = 'button';
  again.addEventListener('click', () => {
    els.input.focus();
    els.input.setSelectionRange(els.input.value.length, els.input.value.length);
  });
  actions.append(copyBtn, again);
  body.appendChild(actions);
}

/* ---------------- 请求与流式解析 ---------------- */

/**
 * 从流式文本中抽出 "reply" 字段当前可显示的部分（处理未闭合字符串与转义）。
 */
function extractStreamingReply(buffer) {
  const m = /"reply\s*"\s*:\s*"([\s\S]*)$/.exec(buffer);
  if (!m) return '';
  const out = [];
  for (let i = 0; i < m[1].length; i++) {
    const ch = m[1][i];
    if (ch === '\\') {
      const next = m[1][i + 1];
      if (next === undefined) break;
      if (next === 'n') out.push('\n');
      else if (next === 't') out.push('\t');
      else if (next === 'u') {
        const hex = m[1].slice(i + 2, i + 6);
        if (hex.length < 4) break;
        out.push(String.fromCharCode(parseInt(hex, 16)));
        i += 5;
        continue;
      } else out.push(next);
      i += 1;
      continue;
    }
    if (ch === '"') break;
    out.push(ch);
  }
  return out.join('');
}

function parseEnvelope(raw) {
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]);
  } catch {
    return null;
  }
}

/**
 * POST /api/chat（SSE 流）。
 * 返回 { controller, promise }，promise resolve 为 { ok, payload, raw, error }。
 */
function sendChat(messages, { onText } = {}) {
  const controller = new AbortController();
  const promise = (async () => {
    let res;
    try {
      res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify({ messages, context: state.context }),
        signal: controller.signal,
      });
    } catch (err) {
      return { ok: false, error: '网络好像断了，检查一下连接再试试。', code: 'NETWORK' };
    }

    if (!res.ok) {
      let msg = `服务返回了 ${res.status}`;
      try {
        const data = await res.json();
        if (data?.error) msg = data.error;
      } catch { /* ignore */ }
      return { ok: false, error: msg, code: 'HTTP_' + res.status };
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let all = '';
    let donePayload = null;
    let streamError = null;

    const handle = (chunk) => {
      let event = 'message';
      let data = '';
      for (const line of chunk.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data += line.slice(5).trim();
      }
      if (!data) return;
      let payload;
      try {
        payload = JSON.parse(data);
      } catch {
        return;
      }
      if (event === 'delta') {
        all += payload.text || '';
        if (onText) onText(all);
      } else if (event === 'done') {
        donePayload = payload.data ?? null;
      } else if (event === 'error') {
        streamError = payload.error || '出错了';
      }
    };

    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buffer.indexOf('\n\n')) >= 0) {
          handle(buffer.slice(0, idx));
          buffer = buffer.slice(idx + 2);
        }
      }
      if (buffer.trim()) handle(buffer);
    } catch (err) {
      if (controller.signal.aborted) return { ok: false, error: '已停止本次回答', code: 'ABORTED', partial: all };
      return { ok: false, error: '读取回答时中断了，请重试。', code: 'NETWORK', partial: all };
    }

    if (streamError) return { ok: false, error: streamError, code: 'STREAM', partial: all, raw: all };
    const payload = donePayload || parseEnvelope(all);
    if (!payload) return { ok: false, error: '这次回答没有整理成有效格式，请再问一次。', code: 'BAD_FORMAT', raw: all };
    return { ok: true, payload, raw: all };
  })();

  return { controller, promise };
}

/* ---------------- 主流程 ---------------- */function setStreamingUI(flag) {
  state.streaming = flag;
  els.send.classList.toggle('is-stop', flag);
  if (els.sendLabel) els.sendLabel.textContent = flag ? '停止' : '发送';
  els.send.setAttribute('aria-label', flag ? '停止生成' : '发送');
}

function autoGrow() {
  els.input.style.height = 'auto';
  els.input.style.height = Math.min(els.input.scrollHeight, 160) + 'px';
}

function appendHistoryFromPayload(payload) {
  // 把结构化结果回灌给模型，让多轮对话保持一致
  const record = {
    reply: payload.reply,
    feasibility: payload.feasibility,
    safety_risk: payload.safety_risk,
    compliance_risk: payload.compliance_risk,
    consensus: payload.consensus,
    improvements: payload.improvements,
  };
  state.history.push({ role: 'assistant', content: JSON.stringify(record) });
  // 控制上下文长度
  if (state.history.length > 20) state.history = state.history.slice(-20);
  pushMessage({ role: 'assistant', payload, time: timeNow() });
  persist();
}

async function ask(text) {
  const content = String(text ?? '').trim();
  if (!content || state.streaming) return;

  hideWelcome();
  state.history.push({ role: 'user', content });
  pushMessage({ role: 'user', text: content, time: timeNow() });
  const userShell = createMsgShell('user');
  userShell.body.textContent = content;
  els.chat.appendChild(userShell.wrap);
  scrollToBottom(true);
  els.input.value = '';
  autoGrow();

  const pending = createMsgShell('bot');
  pending.wrap.classList.add('msg-pending');
  const typing = el('div', 'typing');
  typing.setAttribute('aria-label', '青言正在思考');
  typing.append(el('i'), el('i'), el('i'));
  const status = el('p', 'reply');
  status.style.color = 'var(--muted)';
  status.textContent = '正在看你的建议…';  pending.body.append(typing, status);
  els.chat.appendChild(pending.wrap);
  scrollToBottom(true);

  let rendered = '';
  const onText = (all) => {
    const visible = extractStreamingReply(all);
    if (!visible || visible === rendered) return;
    rendered = visible;
    typing.remove();
    status.remove();
    let replyBox = pending.body.querySelector('.reply-live');
    if (!replyBox) {
      replyBox = el('div', 'reply reply-live');
      pending.body.appendChild(replyBox);
    }
    replyBox.replaceChildren();
    for (const block of renderMarkdown(visible)) replyBox.appendChild(block);
    replyBox.appendChild(el('span', 'cursor'));
    scrollToBottom();
  };

  setStreamingUI(true);
  const { controller, promise } = sendChat(state.history, { onText });
  state.controller = controller;
  const result = await promise;
  state.controller = null;
  setStreamingUI(false);
  pending.wrap.classList.remove('msg-pending');

  if (result.ok) {
    const payload = normalizePayload(result.payload, result.raw);
    buildStructuredBody(payload, pending.body);
    addActions(pending.body, payload, result.raw);
    appendHistoryFromPayload(payload);
  } else {
    if (!pending.body.querySelector('.reply-live')) pending.wrap.remove();
    if (result.code === 'ABORTED') {
      els.input.value = content;
      autoGrow();
      toast('已停止，需要的话可以接着改一改再发');
    } else {
      userShell.wrap.remove();
      undoLastUser(content);
      showError(result.error, content);
    }
  }
  scrollToBottom();
  els.input.focus();
}

function undoLastUser(content) {
  for (let i = state.history.length - 1; i >= 0; i--) {
    if (state.history[i].role === 'user' && state.history[i].content === content) {
      state.history.splice(i, 1);
      break;
    }
  }
  for (let i = state.messages.length - 1; i >= 0; i--) {
    if (state.messages[i].role === 'user' && state.messages[i].text === content) {
      state.messages.splice(i, 1);
      break;
    }
  }
}

function showError(message, retryText) {
  const { wrap, body } = createMsgShell('bot');
  wrap.classList.add('msg-error');
  const title = el('div', 'error-title');
  title.innerHTML = ICONS.alert;
  title.appendChild(document.createTextNode('这次没回答上'));
  const p = el('p', '', message);
  body.append(title, p);
  if (retryText) {
    const actions = el('div', 'msg-actions');
    const retry = el('button', 'action-btn', '重新发送');
    retry.type = 'button';
    retry.addEventListener('click', () => {
      wrap.remove();
      ask(retryText);
    });
    actions.appendChild(retry);
    body.appendChild(actions);
  }
  els.chat.appendChild(wrap);
  scrollToBottom(true);
}

/* ---------------- 本地缓存 ---------------- */

function pushMessage(msg) {
  state.messages.push(msg);
}

function persist() {
  // 只保留结构信息，避免流式中间态
  const slim = state.messages.map((m) => ({
    role: m.role,
    text: m.text,
    payload: m.payload,
    time: m.time,
  }));
  try {
    sessionStorage.setItem(STORE_KEY, JSON.stringify({ messages: slim, context: state.context }));
  } catch { /* 容量或隐私模式限制，忽略 */ }
}

function restore() {
  let saved = null;
  try {
    saved = JSON.parse(sessionStorage.getItem(STORE_KEY) || 'null');
  } catch { saved = null; }
  if (!saved || !Array.isArray(saved.messages) || saved.messages.length === 0) return false;

  state.context = saved.context && typeof saved.context === 'object' ? saved.context : state.context;
  hideWelcome();
  els.welcome = null;
  for (const m of saved.messages) {
    if (m.role === 'user' && m.text) {
      renderUser(m.text);
      state.messages.push({ role: 'user', text: m.text, time: m.time });
      state.history.push({ role: 'user', content: m.text });
    } else if (m.role === 'assistant' && m.payload) {
      const { wrap, body } = createMsgShell('bot', m.time);
      buildStructuredBody(m.payload, body);
      addActions(body, m.payload, '');
      els.chat.appendChild(wrap);
      state.messages.push({ role: 'assistant', payload: m.payload, time: m.time });
      state.history.push({ role: 'assistant', content: JSON.stringify(m.payload) });
    }
  }
  syncChipUI();
  scrollToBottom(true);
  return true;
}

/* ---------------- 交互事件 ---------------- */

const CONTEXT_DEFS = {
  problem: {
    label: '问题类型',
    container: '#problemChips',
    options: [
      '养犬卫生',
      '休憩健身设施',
      '上下楼不便',
      '楼道堆物',
      '其他',
    ],
  },
  space: {
    label: '空间位置',
    container: '#spaceChips',
    options: ['楼道楼梯', '单元门厅', '楼栋间空地', '中心广场', '小区绿地', '小区道路'],
  },
  people: {
    label: '主要人群',
    container: '#peopleChips',
    options: [
      ['高龄、行动不便老人', '高龄行动不便老人'],
      ['视力听力下降老人', '视力听力下降老人'],
      ['带娃家庭', '带娃家庭'],
      ['养犬居民', '养犬居民'],
      ['全体居民', '全体居民'],
    ],
  },
};

function renderContext() {
  for (const [key, def] of Object.entries(CONTEXT_DEFS)) {
    const container = $(def.container);
    if (!container) continue;
    container.replaceChildren();
    for (const option of def.options) {
      const [label, value] = Array.isArray(option) ? option : [option, option];
      const chip = el('button', 'chip', label);
      chip.type = 'button';
      chip.dataset.value = value;
      chip.setAttribute('aria-pressed', String(state.context[key] === value));
      container.appendChild(chip);
    }
  }
  syncContextSummary();
}

function syncContextSummary() {
  const summary = $('#contextSummary');
  if (!summary) return;
  const parts = [state.context.problem, state.context.space, state.context.people].filter(Boolean);
  summary.textContent = parts.length ? parts.join(' · ') : '未选择（选填，可让判断更准）';
}

function bindContext() {
  for (const [key, def] of Object.entries(CONTEXT_DEFS)) {
    const container = $(def.container);
    if (!container) continue;
    container.addEventListener('click', (event) => {
      const chip = event.target.closest('.chip');
      if (!chip) return;
      const value = chip.dataset.value;
      state.context[key] = state.context[key] === value ? '' : value;
      for (const item of container.querySelectorAll('.chip')) {
        item.setAttribute('aria-pressed', String(item.dataset.value === state.context[key]));
      }
      syncContextSummary();
      persist();
    });
  }

  const toggle = $('#contextToggle');
  const panel = $('#contextPanel');
  const isMobile = window.matchMedia('(max-width: 720px)').matches;
  setPanelOpen(!isMobile);

  function setPanelOpen(open) {
    panel.dataset.open = String(open);
    toggle.setAttribute('aria-expanded', String(open));
    const text = $('#contextToggleText');
    if (text) text.textContent = open ? '收起' : '选择';
  }

  toggle.addEventListener('click', () => setPanelOpen(panel.dataset.open !== 'true'));
}

function syncChipUI() {
  renderContext();
}
function bindExamples() {
  // 事件委托绑在对话区上：点「+」新建对话后欢迎页是克隆出来的新节点，
  // 直接绑 #examples 会失效（旧 bug：新建对话后点示例没反应）。
  els.chat.addEventListener('click', (event) => {
    const btn = event.target.closest('.example');
    if (!btn || state.streaming) return;
    const text = btn.querySelector('span:last-child')?.textContent?.trim();
    if (!text) return;
    els.input.value = text;
    autoGrow();
    ask(text);
  });
}

function applyTextSize(size) {
  const safe = SIZES.includes(size) ? size : 'normal';
  document.documentElement.dataset.textSize = safe;
  const labels = { normal: '标准', large: '大', xlarge: '特大' };
  if (els.textSize) {
    els.textSize.setAttribute('aria-label', `调整字号，当前为${labels[safe]}`);
    els.textSize.title = `字号：${labels[safe]}（点击切换）`;
  }
  try { localStorage.setItem(SIZE_KEY, safe); } catch { /* ignore */ }
}

function bindTextSize() {
  let current = 'normal';
  try { current = localStorage.getItem(SIZE_KEY) || 'normal'; } catch { current = 'normal'; }
  applyTextSize(current);
  els.textSize.addEventListener('click', () => {
    const idx = SIZES.indexOf(document.documentElement.dataset.textSize || 'normal');
    const next = SIZES[(idx + 1) % SIZES.length];
    applyTextSize(next);
    toast(`字号已切换为「${{ normal: '标准', large: '大', xlarge: '特大' }[next]}」`);
  });
}

/* ---------------- 语音输入 ---------------- */

function formatElapsed(seconds) {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function setRecordingUI(state) {
  const listening = state === 'listening';
  els.mic?.setAttribute('aria-pressed', String(listening));
  els.mic?.setAttribute('aria-label', listening ? '停止录音' : '语音输入');
  if (els.recordingBar) els.recordingBar.hidden = !listening;
  if (listening && els.recordingTime) els.recordingTime.textContent = '0:00';
  if (els.mic) els.mic.title = listening ? '点一下结束说话' : '语音输入（说话自动转成文字）';
  if (listening) els.input.focus();
}

function initSpeech() {
  if (!speechSupported()) {
    if (els.mic) els.mic.hidden = true;
    return;
  }
  speechControl = createSpeechInput({
    onText(text) {
      els.input.value = `${speechBase}${text}`;
      autoGrow();
    },
    onFinal(text) {
      els.input.value = `${speechBase}${text}`;
      autoGrow();
      els.input.focus();
      els.input.setSelectionRange(els.input.value.length, els.input.value.length);
      if (text.trim()) toast('已转成文字，确认后再点发送');
      else if (!speechBase.trim()) toast('这次没听到内容，再试一次吧');
    },
    onError(msg) {
      toast(msg);
    },
    onStateChange: setRecordingUI,
    onTick(seconds) {
      if (els.recordingTime) els.recordingTime.textContent = formatElapsed(seconds);
    },
  });

  els.mic.addEventListener('click', () => {
    if (speechControl.active) {
      speechControl.stop();
      return;
    }
    speechBase = els.input.value;
    speechControl.start();
  });
}

function bindComposer() {
  els.input.addEventListener('input', autoGrow);
  els.input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      els.composer.requestSubmit();
    }
  });
  els.composer.addEventListener('submit', (event) => {
    event.preventDefault();
    if (state.streaming) {
      state.controller?.abort();
      return;
    }
    if (speechControl?.active) speechControl.stop();
    const text = els.input.value;
    if (!text.trim()) {
      els.input.focus();
      return;
    }
    ask(text);
  });
  els.send.addEventListener('click', (event) => {
    if (state.streaming) {
      event.preventDefault();
      state.controller?.abort();
    }
  });
  els.newChat.addEventListener('click', () => {
    if (state.streaming) state.controller?.abort();
    if (speechControl?.active) speechControl.stop();
    speechBase = '';
    state.history = [];
    state.messages = [];
    state.context = { problem: '', space: '', people: '' };
    sessionStorage.removeItem(STORE_KEY);
    els.chat.replaceChildren();
    els.chat.appendChild(buildWelcome());
    els.welcome = $('#welcome');
    syncChipUI();
    els.input.value = '';
    autoGrow();
    els.input.focus();
    toast('已开始新对话');
  });
}

function buildWelcome() {
  if (!welcomeTemplate) {
    welcomeTemplate = document.createElement('div');
    welcomeTemplate.className = 'welcome';
    welcomeTemplate.textContent = '欢迎回来，把新的改造建议说给我听吧。';
  }
  return welcomeTemplate.cloneNode(true);
}

let welcomeTemplate = null;

/* ---------------- 连接状态 ---------------- */

async function checkHealth() {
  try {
    const res = await fetch('/api/health', { cache: 'no-store' });
    const data = await res.json();
    const dot = els.status;
    dot.dataset.state = data.configured || data.mock ? 'online' : 'unconfigured';
    $('.status-text', dot).textContent = data.configured || data.mock
      ? (data.mock ? '示例模式' : '已连接')
      : '待配置 Key';
  } catch {
    els.status.dataset.state = 'offline';
    $('.status-text', els.status).textContent = '服务未启动';
  }
}

/* ---------------- 启动 ---------------- */

function init() {
  if (els.welcome) welcomeTemplate = els.welcome.cloneNode(true);
  bindTextSize();
  renderContext();
  bindContext();
  bindComposer();
  bindExamples();
  initSpeech();
  restore();
  autoGrow();
  watchComposerHeight();
  els.input.focus();
  checkHealth();
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state.streaming) state.controller?.abort();
  });
}

/** 让对话区底部留出输入框的高度，避免最后一张卡片被遮住 */
function watchComposerHeight() {
  const set = () => {
    const wrap = document.querySelector('.composer-wrap');
    if (!wrap) return;
    document.documentElement.style.setProperty('--composer-h', `${wrap.offsetHeight}px`);
    syncOverflowState();
  };
  set();
  if ('ResizeObserver' in window && document.querySelector('.composer-wrap')) {
    new ResizeObserver(set).observe(document.querySelector('.composer-wrap'));
  }
  window.addEventListener('resize', set);
  if ('ResizeObserver' in window) new ResizeObserver(syncOverflowState).observe(els.chat);
}

init();
