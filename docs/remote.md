# 遠端模式

把同一套工具架在主機上，用 HTTP 提供，手機和 claude.ai 網頁版也能連。網址是 `/mcp`，採無狀態的 Streamable HTTP（每個請求各自處理，不保留 session）。

## 本機試跑

產生密鑰並記下來，連線時要用：

```bash
export MCP_AUTH_TOKEN=$(openssl rand -hex 32)
```

```bash
echo $MCP_AUTH_TOKEN
```

```bash
npm run build && npm run start:http
```

服務會在 `http://0.0.0.0:8787/mcp` 等待連線。

## 連線

密鑰可放在 `Authorization: Bearer <密鑰>` 標頭，或客戶端不能自訂標頭時放在網址 `?key=<密鑰>`。網址裡的密鑰可能留在代理或客戶端紀錄裡，能用標頭就用標頭。

常用分館用網址參數設定，每個人可以不同：

```
https://你的主機/mcp?key=<密鑰>&ntpc_branches=板橋,總館&nlpi_branches=黎明
```

## 環境變數

| 變數 | 說明 |
| --- | --- |
| `MCP_AUTH_TOKEN` | 連線密鑰，至少 16 個字元。對外開放時必填；沒設定時只接受本機連線 |
| `PORT` | 埠號，預設 8787 |
| `HOST` | 監聽位址。有密鑰時預設 `0.0.0.0`，沒有時預設 `127.0.0.1` |
| `MCP_RATE_LIMIT_PER_CLIENT` | 每個來源 IP 每分鐘最多幾次工具呼叫，預設 30 |
| `MCP_RATE_LIMIT_GLOBAL` | 全站每分鐘最多幾次工具呼叫，預設 120 |
| `MCP_CLIENT_IP_HEADER` | 代理提供的來源 IP 標頭，例如 Fly.io 的 `fly-client-ip`，設定時優先使用 |
| `MCP_TRUST_PROXY` | 設 `1` 時從 `X-Forwarded-For` 最右邊一段取來源 IP，只在反向代理後面才開 |
| `NTPC_PREFERRED_BRANCHES`、`NLPI_PREFERRED_BRANCHES` | 網址沒帶分館參數時的預設常用分館 |

## 行為

- 所有連線共用館方連線、快取和排隊，人多時館方主機的流量不會跟著倍增。
- 只有工具呼叫計入限流，超過時回 HTTP 429 和 `Retry-After`。
- `/healthz` 不需密鑰，給部署平台做健康檢查。
- 不提供 GET 串流和 session，GET `/mcp` 回 405。
- 只有一組共用密鑰，適合自己和少數人使用。要開放給很多人，建議另外加上 OAuth 或 Cloudflare Access。

## 部署到 Fly.io（東京）

專案附有 `Dockerfile` 和 `fly.toml`。先安裝 [flyctl](https://fly.io/docs/flyctl/install/) 並登入：

```bash
fly auth login
```

把 `fly.toml` 裡的 `app` 改成你自己的名稱（Fly.io 上不能重複），再建立 app：

```bash
fly apps create 你的app名稱
```

產生密鑰並先存進密碼管理器，Fly 的 secrets 設定後就看不到原文：

```bash
openssl rand -hex 32
```

```bash
fly secrets set MCP_AUTH_TOKEN=剛才產生的密鑰
```

部署。限流計數存在記憶體裡，所以只開一台機器：

```bash
fly deploy --ha=false
```

確認服務正常：

```bash
curl https://你的app名稱.fly.dev/healthz
```

連線網址是 `https://你的app名稱.fly.dev/mcp`。沒人用時會自動停機，閒置後第一個請求會慢幾秒；要一直開著，把 `fly.toml` 的 `min_machines_running` 改成 `1`。
