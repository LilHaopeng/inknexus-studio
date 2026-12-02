# 墨枢 · InkNexus Studio AI Agent 自动化配置匹配手册 (`AGENT_AUTO_CONFIG.md`)

> 本手册专为接入「墨枢 InkNexus Studio」的外部 AI Agent（如 Codex CLI、AGY / Antigravity、Claude Code、DSH / DeepSeek Harness、WorkBuddy、Qoder CLI、Gemini CLI 或 IDE 内置编程助手）编写。
> 当用户要求你**“帮我连接本地 CLI / API 模型”**或**“帮我配置墨枢模型”**时，请直接按本文档执行全自动探测、实测、生成与校验。

---

## 执行铁律

1. **只写实测存在的路径与模型**：严禁凭猜测编造可执行文件路径、API Base URL、模型 ID 或未登录状态。
2. **优先使用环境变量引用 API Key**：通过 `apiKeyEnv`（例如 `"DEEPSEEK_API_KEY"`）引用系统环境变量；如果必须临时写入 `apiKey` 明文，软件会在首次读取并将其加密写入 `%APPDATA%\InkNexusStudio\secrets.vault` 后自动把配置文件里的 `apiKey` 抹除并替换为 `"apiKeyImported": true`。
3. **兼容中文目录与常见 Windows 环境**：在 PowerShell 中一律先设置 UTF-8 输出编码，避免中文软件目录（例如 `D:\软件\...`）乱码。

---

## Step 1 · Windows 基础环境自检

请在 PowerShell 中先执行 UTF-8 初始化与配置目录确认：

```powershell
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

$AppDataDir = Join-Path $env:APPDATA "InkNexusStudio"
New-Item -ItemType Directory -Force -Path $AppDataDir | Out-Null
Write-Output "ConfigDir=$AppDataDir"
```

如需检查可选 Python 依赖是否就绪（即使本机无 Python，墨枢仍内置纯 TypeScript DOCX/PDF 解析与导出引擎兜底）：

```powershell
py -3 --version 2>$null; if ($LASTEXITCODE -ne 0) { python --version 2>$null }
```

---

## Step 2 · 本地 CLI 全量探测与连通实测

### 2.1 一键扫描注册表 PATH、桌面端新版本目录及运行中进程

```powershell
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

# 读取 User / Machine 最新 PATH（无需重启软件即可感知新装 CLI）
$regPaths = @("HKCU:\Environment", "HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Environment") |
  ForEach-Object { (Get-ItemProperty -Path $_ -Name Path -ErrorAction SilentlyContinue).Path }
$expandedDirs = ($regPaths -join ";").Split(";") | Where-Object { $_.Trim() } | ForEach-Object {
  [Environment]::ExpandEnvironmentVariables($_.Trim().Trim('"'))
} | Select-Object -Unique

# 扫描 Codex 桌面端哈希子目录、AGY、DSH、WorkBuddy、Qoder、Claude、Gemini
$candidates = @(
  "$env:LOCALAPPDATA\agy\bin\agy.exe",
  "$env:LOCALAPPDATA\Programs\WorkBuddy\resources\app.asar.unpacked\cli\dist\codebuddy-lite-wb.mjs",
  "$env:LOCALAPPDATA\Programs\WorkBuddyAIint\resources\app.asar.unpacked\cli\dist\codebuddy-lite-wb.mjs",
  "$env:APPDATA\npm\codex.cmd",
  "$env:APPDATA\npm\claude.cmd",
  "$env:APPDATA\npm\gemini.cmd",
  "$env:APPDATA\npm\qoderclicn.cmd",
  "$env:APPDATA\npm\qodercli.cmd"
)

# Codex Desktop 常见多版本目录：%LOCALAPPDATA%\OpenAI\Codex\bin\<hash>\codex.exe
$codexBinRoot = Join-Path $env:LOCALAPPDATA "OpenAI\Codex\bin"
if (Test-Path $codexBinRoot) {
  Get-ChildItem -Path $codexBinRoot -Recurse -Filter "codex.exe" -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending | ForEach-Object { $candidates += $_.FullName }
}

$candidates | Where-Object { Test-Path $_ } | Select-Object -Unique
```

### 2.2 常见内置 CLI ID、模型探测与无头验证命令

| `id` | CLI | 模型/状态探测命令 | 关键注意事项 |
|---|---|---|---|
| `agy-cli` | Antigravity (`agy.exe`) | `agy.exe models` | 无需 `auto-write` 的场景软件会自动注入 deny `command(*)` 设置；不要强加 `--mode plan` |
| `codex-cli` | OpenAI Codex CLI | 查看 `%USERPROFILE%\.codex\models_cache.json` 或 `config.toml` | 新版桌面端常在 `%LOCALAPPDATA%\OpenAI\Codex\bin\<hash>\codex.exe`，避免旧 npm shim 失效路径 |
| `dsh-cli` | DeepSeek Harness (`dsh.cmd` / `dsh.exe`) | 查看 `%USERPROFILE%\.dsh` 或软件安装目录 `resources\runtime\cli\bin\dsh.cmd` | 安装在中文目录时保持 UTF-8；若本机开了 `socks5://` 代理建议在 `env` 中置空 `ALL_PROXY` 等变量 |
| `claude-cli` | Claude Code | `claude --version` / 检查 `%USERPROFILE%\.claude` | 使用 `cmd.exe /c claude.cmd` 或解包 JS 入口 |
| `gemini-cli` | Gemini CLI | `gemini --version` / 检查 `GEMINI_API_KEY` | 可传 OAuth 或 `GEMINI_API_KEY` |
| `qoder-cn-cli` / `qoder-cli` | Qoder CN / 国际版 | `qoderclicn --list-models` / `qodercli --list-models` | 可通过 `--list-models` 获取实时可用模型 |
| `workbuddy-cn-cli` / `workbuddy-intl-cli` | WorkBuddy (`codebuddy-lite-wb.mjs`) | `node "<path>" --help`（读取 `Currently supported: (...)`） | 国内版需设 `env.CODEBUDDY_INTERNET_ENVIRONMENT = "internal"` |

> 如某 CLI 需单轮快速冒烟测试，可只跑极简文本应答（例如 `Reply OK only.`）并限时 15 秒，确认无 401/未登录报错。

---

## Step 3 · API 供应商自动匹配与探活

如果本机未安装对应 CLI，或用户在环境变量 / 项目配置 / 对话中提供了 API Key / 中转站域名，请对照下表生成 `apiProviders` 数组。

### 3.1 内置 API `presetId` 对照表

| `presetId` | 名称 | 默认 `baseUrl` | 常见环境变量名（推荐填入 `apiKeyEnv`） | 默认模型示例 |
|---|---|---|---|---|
| `api-deepseek` | DeepSeek 官方 | `https://api.deepseek.com/v1` | `DEEPSEEK_API_KEY` | `deepseek-flash`, `deepseek-pro`, `deepseek-reasoner`, `deepseek-chat` |
| `api-openai` | OpenAI | `https://api.openai.com/v1` | `OPENAI_API_KEY` | `gpt-6.2-sol`, `gpt-6.2-astra`, `gpt-6.1-terra` |
| `api-anthropic` | Anthropic Claude | `https://api.anthropic.com/v1` | `ANTHROPIC_API_KEY` | `claude-sonnet-5-5`, `claude-opus-5-5`, `claude-haiku-5-5` |
| `api-google` | Google Gemini API | `https://generativelanguage.googleapis.com/v1beta` | `GEMINI_API_KEY` / `GOOGLE_API_KEY` | `gemini-4-neon`, `gemini-4-carbon`, `gemini-3.8-flash` |
| `api-doubao` | 火山方舟 · 豆包 | `https://ark.cn-beijing.volces.com/api/v3` | `ARK_API_KEY` | `doubao-seed-2.1-pro`, `doubao-seed-2.1-turbo`（可选 `endpointId`） |
| `api-qwen` | 阿里百炼 · 通义千问 | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `DASHSCOPE_API_KEY` | `qwen4-max`, `qwen3.7-plus`, `qwen-plus` |
| `api-kimi` | 月之暗面 · Kimi | `https://api.moonshot.cn/v1` | `MOONSHOT_API_KEY` | `kimi-k3.1-pro`, `kimi-k3` |
| `api-zhipu` | 智谱 GLM | `https://open.bigmodel.cn/api/paas/v4` | `ZHIPUAI_API_KEY` / `GLM_API_KEY` | `glm-5.4`, `glm-5.3` |
| `api-minimax` | MiniMax | `https://api.minimax.chat/v1` | `MINIMAX_API_KEY` | `minimax-m3`, `minimax-m3.1-flash` |
| `api-spark` | 讯飞星火 · 星辰 MaaS | `https://maas-api.cn-huabei-1.xf-yun.com/v2` | `SPARK_API_KEY` | `spark-x2.6`, `spark-x2.5` |
| `api-siliconflow` | 硅基流动 SiliconFlow | `https://api.siliconflow.cn/v1` | `SILICONFLOW_API_KEY` | `deepseek-ai/DeepSeek-V4`, `deepseek-ai/DeepSeek-R1` |
| `api-openrouter` | OpenRouter | `https://openrouter.ai/api/v1` | `OPENROUTER_API_KEY` | `anthropic/claude-sonnet-5.5`, `google/gemini-4-neon` |
| `api-ollama` | 本地 Ollama | `http://localhost:11434/v1` | 无需真实 Key（`apiKey` 填 `"ollama"`） | `qwen3:14b`, `deepseek-r1:14b` |
| `api-custom` | 自定义 OpenAI 兼容端点 | 自定义 `/v1` 地址 | 自定义变量名或一次写入后自动加密清除 | 填中转站或本地网关真实模型 ID |

### 3.2 API 探活方式（可选）

对于 OpenAI 兼容或 Ollama 端点，可优先读取 `GET <baseUrl>/models` 获取真实模型 ID 并核验连通性；仅在环境变量或用户明确提供凭证时写入。

---

## Step 4 · 写入 `%APPDATA%\InkNexusStudio\custom-agents.json`

将以下完整 JSON（按本机实测结果裁剪，仅保留实际可用的项）写入 `%APPDATA%\InkNexusStudio\custom-agents.json`（UTF-8 无 BOM）：

```json
{
  "agents": [
    {
      "id": "codex-cli",
      "name": "Codex CLI",
      "kind": "cli",
      "executablePath": "C:\\Path\\To\\codex.exe",
      "models": ["gpt-5.4", "gpt-5.3-codex"],
      "supportedReasoning": ["low", "medium", "high", "xhigh"],
      "enabled": true
    },
    {
      "id": "dsh-cli",
      "name": "DSH (DeepSeek Harness)",
      "kind": "cli",
      "executablePath": "D:\\Path\\To\\DeepSeek Harness\\resources\\runtime\\cli\\bin\\dsh.cmd",
      "models": ["DeepSeek-V4.1-Flash", "DeepSeek-V4.1"],
      "supportedReasoning": ["off", "low", "medium", "high"],
      "env": {
        "ALL_PROXY": "",
        "HTTP_PROXY": "",
        "HTTPS_PROXY": ""
      },
      "enabled": true
    }
  ],
  "apiProviders": [
    {
      "presetId": "api-deepseek",
      "baseUrl": "https://api.deepseek.com/v1",
      "apiKeyEnv": "DEEPSEEK_API_KEY",
      "models": ["deepseek-flash", "deepseek-pro", "deepseek-chat", "deepseek-reasoner"],
      "enabled": true
    },
    {
      "presetId": "api-custom",
      "baseUrl": "https://your-gateway.example.com/v1",
      "apiKey": "<your-api-key>",
      "models": ["your-model-id"],
      "supportedReasoning": ["off", "low", "medium", "high"],
      "contextWindowTokens": 128000,
      "enabled": true
    }
  ],
  "defaultSelection": {
    "backendId": "codex-cli",
    "model": "gpt-5.4",
    "reasoning": "high",
    "force": false
  }
}
```

### 字段要点

- `agents[].executablePath`：必须是真实存在的 `.exe` / `.cmd` / `.bat` / `.mjs` 绝对路径。
- `apiProviders[].apiKeyEnv`：推荐填写系统环境变量名（如 `DEEPSEEK_API_KEY`），墨枢会在启动或刷新时实时读取用户/系统环境变量并加密写入 `secrets.vault`，不在配置中留明文。
- `apiProviders[].apiKey`：仅当用户直接把密钥交给你且未设环境变量时使用；墨枢在首次加载并加密入库后，会自动删除 JSON 中的 `apiKey` 字段并标记 `"apiKeyImported": true`。
- `defaultSelection`：可选。仅在用户尚未选定默认模型时（或显式设 `"force": true` 时）自动把默认引擎切换到该项。

### 写入后自检脚本

```powershell
$cfgFile = Join-Path $env:APPDATA "InkNexusStudio\custom-agents.json"
$json = Get-Content -LiteralPath $cfgFile -Raw -Encoding UTF8 | ConvertFrom-Json
foreach ($a in $json.agents) {
  if ($a.enabled -ne $false) {
    $ok = Test-Path -LiteralPath $a.executablePath
    Write-Output ("CLI {0}: exists={1} path={2}" -f $a.id, $ok, $a.executablePath)
  }
}
Write-Output ("API entries configured: {0}" -f @($json.apiProviders).Count)
```

---

## Step 5 · 触发软件即时生效

告知用户回到 **墨枢 InkNexus Studio**，执行以下任一操作即可立即生效（无需重装）：

- 在 **「设置 → 本地 Agent CLI」** 点击 **「重新探测本机 CLI」**（会自动同步 CLI 与 `apiProviders`）；
- 或切到 **「设置 → API 供应商」** 页面自动刷新。
