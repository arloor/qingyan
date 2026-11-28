import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const DEFAULT_BASE_URL = 'https://api.deepseek.com';

/** 解析形如 KEY=VALUE 的 .env 文件（支持引号与 # 注释） */
export function parseEnvFile(text) {
  const out = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

export function loadDotEnv(file = path.join(ROOT, '.env')) {
  if (!fs.existsSync(file)) return {};
  try {
    return parseEnvFile(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    console.warn(`[config] 读取 .env 失败：${err.message}`);
    return {};
  }
}

const allowedBaseUrl = (raw) => {
  let url;
  try {
    url = new URL(raw || DEFAULT_BASE_URL);
  } catch {
    return DEFAULT_BASE_URL;
  }
  if (!/^https?:$/.test(url.protocol)) return DEFAULT_BASE_URL;
  return url.origin + url.pathname.replace(/\/+$/, '');
};

export function loadConfig({ argv = process.argv, env = process.env } = {}) {
  const fromFile = loadDotEnv();
  const pick = (name, fallback) => env[name] ?? fromFile[name] ?? fallback;
  const certPath = pick('HTTPS_CERT', '');
  const keyPath = pick('HTTPS_KEY', '');

  return {
    port: Number(pick('PORT', 5173)) || 5173,
    host: pick('HOST', '127.0.0.1'),
    apiKey: (pick('DEEPSEEK_API_KEY', '') || '').trim(),
    baseUrl: allowedBaseUrl(pick('DEEPSEEK_BASE_URL', DEFAULT_BASE_URL)),
    // 当前官方模型名：deepseek-flash（DeepSeek-V4.1-Flash）/ deepseek-v4-pro
    model: pick('DEEPSEEK_MODEL', 'deepseek-flash'),
    thinking: String(pick('DEEPSEEK_THINKING', 'false')).toLowerCase() === 'true',
    temperature: Number(pick('TEMPERATURE', 0.6)) || 0.6,
    maxTokens: Number(pick('MAX_TOKENS', 1600)) || 1600,
    mock: argv.includes('--mock'),
    // 同时提供证书和私钥才启用 HTTPS（语音输入在局域网需要它）
    https: Boolean(certPath && keyPath)
      ? {
          certPath: path.resolve(ROOT, certPath),
          keyPath: path.resolve(ROOT, keyPath),
        }
      : null,
  };
}
