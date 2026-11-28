// 测试辅助：自动识别本地服务是 http 还是 https（本机可能启用了自签名证书）。
// 优先级：命令行参数 > BASE_URL 环境变量 > 自动探测 127.0.0.1:5173。
export async function resolveBaseUrl(argv = process.argv) {
  const explicit = argv[2] || process.env.BASE_URL;
  if (explicit) return explicit;

  const urls = ['http://127.0.0.1:5173', 'https://127.0.0.1:5173'];
  for (const url of urls) {
    if (url.startsWith('https://')) process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
    try {
      const res = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(3000) });
      if (res.ok) return url;
    } catch {
      /* 换下一个 */
    }
  }
  return urls[0];
}
