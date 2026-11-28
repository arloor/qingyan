import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { buildMessages, streamDeepSeek, streamMock, extractJson } from './deepseek.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const MAX_BODY_BYTES = 128 * 1024;
const MAX_MESSAGES = 30;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const config = loadConfig();

const requestHandler = async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (req.method === 'POST' && url.pathname === '/api/chat') return await handleChat(req, res);
    if (req.method === 'GET' && url.pathname === '/api/health') {
      return sendJson(res, 200, {
        ok: true,
        model: config.model,
        thinking: config.thinking,
        configured: Boolean(config.apiKey),
        mock: config.mock,
      });
    }
    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, url.pathname);
    sendJson(res, 405, { error: '方法不被支持。' });
  } catch (err) {
    console.error('[server]', err);
    if (!res.headersSent) sendJson(res, 500, { error: '服务内部错误，请稍后重试。' });
    else res.end();
  }
};

let server;
if (config.https) {
  server = https.createServer(
    {
      cert: fs.readFileSync(config.https.certPath),
      key: fs.readFileSync(config.https.keyPath),
    },
    requestHandler,
  );
} else {
  server = http.createServer(requestHandler);
}

async function handleChat(req, res) {
  if (!config.mock && !config.apiKey) {
    return sendJson(res, 503, {
      error: '还没有配置 DeepSeek API Key。请在项目根目录的 .env 里填写 DEEPSEEK_API_KEY 后重启服务。',
    });
  }
  if (!rateLimit(req)) {
    return sendJson(res, 429, { error: '提问有点快，先喝口水，30 秒后再来。' });
  }

  let payload;
  try {
    payload = JSON.parse(await readBody(req, MAX_BODY_BYTES));
  } catch (err) {
    return sendJson(res, err.statusCode || 400, { error: err.message || '请求格式不正确。' });
  }

  const history = Array.isArray(payload.messages) ? payload.messages.slice(-MAX_MESSAGES) : [];
  const hasUser = history.some((m) => m?.role === 'user' && String(m.content || '').trim());
  if (!hasUser) return sendJson(res, 400, { error: '请先输入你的改造建议或问题。' });

  const messages = buildMessages(history, payload.context);

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(': connected\n\n');
  res.write('event: start\ndata: {"ok":true}\n\n');

  const controller = new AbortController();
  let closed = false;
  res.on('close', () => {
    closed = true;
    controller.abort();
  });

  const send = (event, data) => {
    if (closed || res.writableEnded) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  let full = '';
  const onText = (piece) => {
    full += piece;
    send('delta', { text: piece });
  };

  try {
    const runner = config.mock ? streamMock : streamDeepSeek;
    await runner({ config, messages, onText, signal: controller.signal });
    const parsed = extractJson(full);
    if (!parsed) throw Object.assign(new Error('模型返回的内容不是合法 JSON。'), { code: 'BAD_JSON' });
    send('done', { data: parsed });
  } catch (err) {
    if (err.code === 'ABORTED') {
      send('error', { error: '本次回答已中断。', code: 'ABORTED' });
    } else {
      console.error('[chat]', err.cause || err);
      send('error', { error: friendlyError(err), code: err.code || 'UNKNOWN' });
    }
  } finally {
    if (!closed && !res.writableEnded) res.end();
  }
}

function friendlyError(err) {
  if (err.status === 401) return 'API Key 无效或已过期，请检查 .env 里的 DEEPSEEK_API_KEY。';
  if (err.status === 402) return 'DeepSeek 账户余额不足，充值后即可继续对话。';
  if (err.status === 429) return '模型服务繁忙（限流），请稍等片刻再试。';
  if (err.code === 'BAD_JSON') return '这次回答的格式没有整理好，请再问一次。';
  if (err.code === 'NETWORK_ERROR') return err.message;
  return err.message || '模型服务暂时不可用，请稍后重试。';
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('内容太长了，请精简后再发。'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(Buffer.concat(chunks).toString('utf8'));
      } catch (err) {
        reject(Object.assign(new Error('读取请求失败。'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

// 简易限流：每个 IP 30 秒内最多 10 次请求
const buckets = new Map();
function rateLimit(req) {
  const ip = req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const windowMs = 30_000;
  const limit = 10;
  const b = buckets.get(ip);
  if (!b || now - b.start > windowMs) {
    buckets.set(ip, { start: now, count: 1 });
    return true;
  }
  b.count += 1;
  return b.count <= limit;
}
setInterval(() => {
  const now = Date.now();
  for (const [ip, b] of buckets) if (now - b.start > 120_000) buckets.delete(ip);
}, 60_000).unref();

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.resolve(PUBLIC_DIR, '.' + rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep) && file !== PUBLIC_DIR) {
    return sendJson(res, 403, { error: 'forbidden' });
  }
  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) {
      // 单页应用回退
      if (!path.extname(rel)) return serveStatic(req, res, '/index.html');
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('404 Not Found');
    }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
  });
  res.end(text);
}

server.listen(config.port, config.host, () => {
  const shown = config.host === '0.0.0.0' ? '127.0.0.1' : config.host;
  const scheme = config.https ? 'https' : 'http';
  const mode = config.mock ? 'mock（不联网）' : config.apiKey ? `DeepSeek/${config.model}` : '缺少 API Key';
  console.log('');
  console.log('  青言 · 社区适老化改造建议评估 · 已启动');
  console.log(`  地址：${scheme}://${shown}:${config.port}`);
  console.log(`  模式：${mode}`);
  if (config.https) console.log('  HTTPS：已启用（局域网也能用语音输入）');
  if (!config.mock && !config.apiKey) {
    console.log('  提示：复制 .env.example 为 .env，填入 DEEPSEEK_API_KEY 后重启。');
  }
  console.log('');
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    console.log('\n正在关闭服务…');
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  });
}
