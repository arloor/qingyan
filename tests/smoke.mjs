// 冒烟测试：验证服务启动与 /api/chat 的流式返回。
// 用法：node tests/smoke.mjs [http://127.0.0.1:5173]
import { resolveBaseUrl } from './base-url.mjs';

const BASE = await resolveBaseUrl();

// 本地自签名证书：让 fetch 接受（仅用于本机测试）
if (BASE.startsWith('https://')) process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

const health = await fetch(`${BASE}/api/health`).then((r) => r.json()).catch((e) => {
  console.error('✗ 健康检查失败：', e.message);
  process.exit(1);
});
console.log('✓ 健康检查：', JSON.stringify(health));
if (!health.configured && !health.mock) {
  console.warn('! 服务没有配置 API Key，聊天接口会返回 503（这是预期的提示）。');
}

const res = await fetch(`${BASE}/api/chat`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    messages: [{
      role: 'user',
      content: '在楼道口和绿化带放宠物便袋箱，再配合物业巡查，能不能解决粪便问题？',
    }],
    context: { problem: '养犬卫生', space: '单元门厅', people: '全体居民' },
  }),
});

if (!res.ok) {
  console.error('✗ 聊天接口返回', res.status, await res.text());
  process.exit(1);
}

const text = await res.text();
const events = [...text.matchAll(/^event: (\w+)/gm)].map((m) => m[1]);
const counts = events.reduce((acc, name) => ({ ...acc, [name]: (acc[name] || 0) + 1 }), {});
console.log('✓ SSE 事件统计：', JSON.stringify(counts));

const doneLine = text.split('\n').find((l) => l.startsWith('data:') && l.includes('"feasibility"'));
if (!doneLine) {
  console.error('✗ 没有收到 done 结构化结果');
  process.exit(1);
}
const payload = JSON.parse(doneLine.slice(5)).data;
console.log('✓ done 字段：', Object.keys(payload).join(', '));
console.log('  reply:', String(payload.reply || '').slice(0, 60));

const missing = ['reply', 'feasibility', 'safety_risk', 'compliance_risk', 'consensus'].filter((k) => !(k in payload));
if (missing.length) {
  console.error('✗ 缺少字段：', missing.join(', '));
  process.exit(1);
}
const replyLen = [...String(payload.reply)].length;
console.log(`✓ reply 字数：${replyLen}${replyLen > 150 ? '（超出 150 字要求）' : ''}`);
console.log('\n全部通过。');
