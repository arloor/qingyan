# 部署记录

线上地址：**https://moontell.cn**（由 `ttl.arloor.com` 上的 `proxy.service` 反代到本机 5173 端口）

## 架构

```
浏览器 ──https──> moontell.cn:443 (rust_http_proxy 容器，TLS 终止)
                     │  按 Host 匹配 /etc/location.yaml
                     ▼
                127.0.0.1:5173 (qingyan.service，Node，只监听本机)
                     │
                     ▼
              api.deepseek.com (deepseek-flash，非思考模式)
```

- TLS 证书由服务器上的 acme.sh 维护（`arloor.dev` 证书的 SAN 已包含 `moontell.cn`、`*.moontell.cn`），到期前自动续；代理容器每次重启会重新读取 `/root/.acme.sh/output/`。
- 程序只监听 `127.0.0.1`，不直接暴露公网；对外只有 443。
- 语音输入依赖 HTTPS，线上天然满足。

## 服务器上的文件

| 位置 | 用途 |
| --- | --- |
| `/opt/qingyan` | 程序目录（`server/`、`public/`、`.env`） |
| `/etc/systemd/system/qingyan.service` | 应用服务单元 |
| `/etc/location.yaml` | 反代路由（`moontell.cn` 段） |
| `/etc/ddns/config.toml` | DDNS 域名列表（`moontell.cn` 段） |
| `/usr/local/bin/node` | Node.js 24.13.0（官方 tarball 安装到 `/usr/local/lib/nodejs`） |

## 常用运维命令

```bash
# 服务状态 / 重启 / 日志
systemctl status qingyan
systemctl restart qingyan
journalctl -u qingyan -f

# 改完代码后同步到服务器（在本机项目目录执行）
tar -czf - --exclude=node_modules --exclude=tests --exclude=docs --exclude=certs \
  --exclude=.env server public package.json | ssh root@ttl.arloor.com "tar -xzf - -C /opt/qingyan"
systemctl restart qingyan

# 改反代配置后
systemctl restart proxy

# 改 DDNS 配置后
systemctl restart ddns
journalctl -u ddns --since '2 minutes ago' | grep moontell
```

## 配置要点

`/opt/qingyan/.env`（权限 600，属主 qingyan）：

```
DEEPSEEK_API_KEY=...
DEEPSEEK_BASE_URL=https://api.deepseek.com
DEEPSEEK_MODEL=deepseek-flash
DEEPSEEK_THINKING=false
HOST=127.0.0.1
PORT=5173
TEMPERATURE=0.6
MAX_TOKENS=1600
```

`/etc/location.yaml` 中新增的段（注意 `version: AUTO` 支持 SSE 流式转发）：

```yaml
moontell.cn:
  - location: /
    upstream:
      url_base: http://127.0.0.1:5173/
      version: AUTO
```

`/etc/ddns/config.toml` 中新增的段（每 60 秒把 `moontell.cn` 的 A 记录指向本机公网 IP）：

```toml
[[domains]]
domain = "moontell.cn"
provider = "cloudflare"
```

## 已做的安全收敛

- 专用系统用户 `qingyan` 运行，服务单元带 `NoNewPrivileges`、`PrivateTmp`、`ProtectSystem=full`、`ProtectHome`。
- API Key 只存在服务器 `.env`，浏览器不可见。
- 应用内置按 IP 限流（30 秒 10 次）；若面向公网大量学生开放，建议再在前面加一层鉴权或提高限流阈值。
