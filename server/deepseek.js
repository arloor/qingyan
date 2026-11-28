import { SYSTEM_PROMPT, contextMessage } from './prompt.js';

const UPSTREAM_TIMEOUT_MS = 120_000;

/** 把前端历史整理成上游 messages，并注入人格与场景 */
export function buildMessages(history, context) {
  const msgs = [{ role: 'system', content: SYSTEM_PROMPT }];
  const ctx = contextMessage(context);
  if (ctx) msgs.push(ctx);
  for (const m of history) {
    if (m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim()) {
      msgs.push({ role: m.role, content: m.content.slice(0, 4000) });
    }
  }
  return msgs;
}

/**
 * 流式调用 DeepSeek（OpenAI 兼容协议），通过 onText 逐段回调。
 * 返回完整文本；上游错误抛出带 code 的 Error。
 */
export async function streamDeepSeek({ config, messages, onText, signal }) {
  const url = `${config.baseUrl}/chat/completions`;
  const timeout = AbortSignal.timeout(UPSTREAM_TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        messages,
        stream: true,
        temperature: config.temperature,
        max_tokens: config.maxTokens,
        response_format: { type: 'json_object' },
        // deepseek-flash 默认开启思考模式，思考内容会先烧掉 max_tokens，
        // 导致正文为空。课堂需要快，默认显式关闭。
        thinking: { type: config.thinking ? 'enabled' : 'disabled' },
      }),
      signal: combined,
    });
  } catch (err) {
    throw upstreamError(err, '连接不上模型服务，请检查网络或代理设置。');
  }

  if (!res.ok || !res.body) {
    const detail = await res.text().catch(() => '');
    const err = new Error(`模型服务返回 ${res.status}${detail ? `：${detail.slice(0, 300)}` : ''}`);
    err.status = res.status;
    err.code = 'UPSTREAM_ERROR';
    throw err;
  }

  let full = '';
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for await (const chunk of res.body) {
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const piece = parseSseLine(line);
        if (piece === null) continue;
        full += piece;
        onText(piece);
      }
    }
    const tail = parseSseLine(buffer);
    if (tail) {
      full += tail;
      onText(tail);
    }
  } catch (err) {
    if (combined.aborted) {
      const e = new Error(signal?.aborted ? '用户取消了本次回答。' : '模型响应超时，请稍后重试。');
      e.code = 'ABORTED';
      throw e;
    }
    throw upstreamError(err, '读取模型响应时出错。');
  }
  return full;
}

function upstreamError(err, friendly) {
  const e = new Error(friendly);
  e.code = 'NETWORK_ERROR';
  e.cause = err;
  return e;
}

/** 解析一行 SSE，返回增量文本；无内容返回 null */
function parseSseLine(line) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith(':') || !trimmed.startsWith('data:')) return null;
  const payload = trimmed.slice(5).trim();
  if (!payload || payload === '[DONE]') return null;
  try {
    const data = JSON.parse(payload);
    const choice = data.choices?.[0];
    if (!choice) return null;
    if (typeof choice.delta?.content === 'string') return choice.delta.content;
    if (typeof choice.message?.content === 'string' && !choice.delta) return choice.message.content;
    return null;
  } catch {
    return null;
  }
}

/** 从可能带代码块、前后缀的文字中提取 JSON 对象 */
export function extractJson(raw) {
  if (typeof raw !== 'string') return null;
  let text = raw.trim();
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = text.indexOf('{');
  if (start < 0) return null;
  for (let end = text.lastIndexOf('}'); end > start; end = text.lastIndexOf('}', end - 1)) {
    try {
      return JSON.parse(text.slice(start, end + 1));
    } catch {
      /* 继续向前找 */
    }
  }
  return null;
}

/** 开发用：不联网的假回答，逐字流式输出，方便调试前端 */
export async function streamMock({ messages, onText, signal }) {
  const lastUser = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '这条建议';
  const sample = {
    reply: `你的想法我看到了，出发点很好。\n${oneLine(lastUser).slice(0, 22)}——这条在小区里可以做，但要先把业主共识和审批流程走通，别急着动工。`,
    scores: { feasibility: 3, safety: 3, compliance: 2, consensus: 2, elderly_friendly: 4 },
    feasibility: [
      '做法本身成熟，很多小区有类似案例。',
      '要看现场空间是否够用，需实地量测。',
    ],
    safety_risk: [
      '占用通行空间可能影响消防疏散与救护通行。',
      '设施固定不牢或维护不到位，老人使用时会摔倒。',
    ],
    compliance_risk: [
      '涉及共有部分使用，通常需业主共同决定并公示。',
      '可能涉及物业同意与主管部门审批，需提前确认。',
    ],
    consensus: [
      '受影响最大的住户要提前上门沟通，不能只贴通知。',
      '建议先做小范围试点，用效果争取更多居民支持。',
    ],
    improvements: [
      '先和社区、物业确认点位权属与审批路径。',
      '用图示和上门讲解的方式征求老年居民意见。',
      '把建成后的保洁、巡检、维修责任和经费写进方案。',
    ],
  };
  const text = JSON.stringify(sample);
  const gap = Number(process.env.MOCK_DELAY_MS ?? 2);
  for (let i = 0; i < text.length; i += 2) {
    if (signal?.aborted) throw Object.assign(new Error('已取消'), { code: 'ABORTED' });
    onText(text.slice(i, i + 2));
    await new Promise((r) => setTimeout(r, gap));
  }
  return text;
}

function oneLine(text) {
  return String(text).replace(/\s+/g, ' ').trim();
}
