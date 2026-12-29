# Code Chat (CodeChat)

**A local-first AI conversation, tool-use and multi-agent orchestration host — packed into one self-contained Windows x64 executable.**

[English](README.md) | [简体中文](README.zh-CN.md)

![Version](https://img.shields.io/badge/version-v27.01-blue)
![Platform](https://img.shields.io/badge/platform-Windows%20x64-0078D6)
![.NET](https://img.shields.io/badge/.NET-8%20self--contained-512BD4)
![Python](https://img.shields.io/badge/Python-3.9--3.13-yellow)
![License](https://img.shields.io/badge/license-MIT-green)

&gt; **Positioning & security notice:** CodeChat is designed for **personal use in a trusted, single-user local environment**. It is **not a container sandbox** — isolation relies on loopback-only HTTP, pass-approval sessions, process-level controls (`SecurityGate` tiers + AI dangerous-command review), and scoped credentials. Do not expose it to the public internet or run untrusted MCP servers / plugins on shared machines.

## ✨ Highlights (v27.01)

- **Single-file host, in-memory core**: One self-contained .NET 8 Windows x64 EXE (~46 MB, no .NET installation needed). Core Python modules are embedded inside `payload.zip` in the EXE, **hash-verified (`manifest.json`) and executed in memory** — core source code is never extracted to disk. An embedded plain-UTF-8 `.t` manual lives in memory and is searchable offline via the `Query tool`.
- **Native MCP client**: Connect external Model Context Protocol servers by pasting standard Claude/Cursor `{"mcpServers": {...}}` JSON. Supports **stdio** local commands and **Streamable HTTP** (JSON & SSE responses, protocol `2025-06-18` with fallback to `2024-11-05`). Tools expose their **original `inputSchema` JSON Schema** in both text protocol and native Function Calling.
- **Two-layer tool control**: Global tool toggles in **More Options → AI Tools** plus **per-session tool selection** for Agent-2 (in the New Session wizard and **Chat Settings → Session Tools**). Agent-2 prompts default to **13 core tools** so models aren't overwhelmed; specialized built-ins and MCP tools are opt-in per session.
- **System background runner & re-login stability**: Agent tasks run on a host-managed System background runner with a primary-runner lease and a single ordered SSE stream. Closing, refreshing or logging back into your browser **does not re-run completed outputs**.
- **Three context-trimming modes**: Mutually exclusive, all off by default — (1) auto rolling summary (`autoSummary`), (2) keep-last-N trim without summary (`trimMode`), and (3) **Token-budget predictive pruning (`tokenMode`)** with a non-linear 8K–2M slider and higher-priority next-round consumption prediction. Original history stays on disk and is recoverable via `history query`.
- **Prefix-cache friendly & batch-capable**: Stable system prompt + conversation history first, volatile state at the tail — measured **~85.5% input cache hit rate** on DeepSeek. Up to 4 independent `&lt;tool_call&gt;` blocks per step are executed sequentially and merged into one `&lt;tool_response&gt;` turn.

## 🧩 Session Modes

| Mode | Description |
|---|---|
| **Group Chat** | Multi-AI discussion or pure user chat; per-member provider, model, persona and role; programmable orchestration DSL (sequential/parallel stages, member visibility, scoreboards and conditional triggers). |
| **Agent** | One lead AI dispatches up to 4 worker AIs, driven by a task hub (`tasklist` long-term checklist, `memo` long-term scratch memory) and playbook guidance. |
| **Agent-2** | One-on-one multi-step agentic loop with up to **12 tool calls per round budget**, independent tool cards, streaming reasoning, and clean `[#reply]=` user-facing answers. |

## 🛠 Tool System

### Default Agent-2 prompt tools (13 built-ins ON)
`cmd`, `powershell`, `python`, `webfetch`, `textfile`, `keymouse`, `screenshot`, `exec_history`, `plugin`, `time`, `history`, `query` (manual search), `inquiry` (ask user).

### Opt-in built-ins (6 built-ins OFF by default in Agent-2)
`tasklist`, `memo`, `vision` (image identify), `write` (write text), `plot` (function plot), `sysinfo` (system info). Still enabled globally and checkable per session whenever needed.

### MCP servers (stdio & Streamable HTTP)
Configure in **More Options → AI Tools → MCP Servers**:

```json
{
  "mcpServers": {
    "local-python": {
      "command": "python",
      "args": ["D:/mcp/my_server.py"],
      "timeout": 60
    },
    "remote-tools": {
      "type": "http",
      "url": "http://127.0.0.1:3000/mcp",
      "headers": { "Authorization": "Bearer YOUR_TOKEN" }
    }
  }
}
```

- Click **Save & Connect MCP** to connect and discover tools; tools appear as `mcp__&lt;server&gt;__&lt;tool&gt;` and can be toggled globally or checked per Agent-2 session.
- Windows `.cmd` / `.bat` / `npx` commands are wrapped automatically; local stdio servers require their runtime (`python`, `npx`, etc.) on your machine's `PATH`.
- On shutdown (`shutdown -p`, `shutdown -s`, resets, exit), CodeChat terminates only its own spawned child processes (core, background runner, owned llama.cpp and stdio MCP children) — external processes are never killed.

### Tool protocols
- **Strict text protocol (default)**: `&lt;tool_call&gt;{"name":"...","arguments":{...}}&lt;/tool_call&gt;` with `&lt;tool_response&gt;` results. Includes automatic tolerance for Qwen / Hermes XML dialects (`&lt;function=...&gt;`, `&lt;function ...&gt;`, `&lt;parameter ...&gt;`) and DeepSeek DSML tags so local models don't fail into retry loops.
- **Native Function Calling (opt-in)**: Enable **启用 DeepSeek 原生工具调用** in API Settings to use OpenAI-compatible `tools` / `tool_calls` for DeepSeek Agent-2 members.

## 🧠 Models & API Keys

- **Built-in providers**: Alibaba Cloud Bailian (DashScope compatible mode), DeepSeek, and local **llama.cpp** (offline GGUF inference with built-in model probing and scheduling), plus OpenAI-compatible Base URLs.
- **`max_tokens` default: 8192** (range 16–65536).
- **API key security**: Keys are saved only through the internal **C63** credential pipeline (encrypted storage bound to the embedded `.t` manual hash). Plaintext keys are never written into `core_config.json` or logs, and **no AI tool can invoke C63**. UI language (`zh`/`en`) and AI reply language are independent settings.

## 🎨 Rendering & Export

- **KaTeX math** (`$...$`, `$$...$$`, `\(...\)`, `\[...\]`, environments and LaTeX blocks), **GFM tables**, and inline **SVG preview & download** (` ```svg ` fenced blocks, including SMIL animations).
- **Export**: Exports the full conversation to `.txt` and downloads via a fetch `Blob` — supports spaces in session names and repeated downloads without 404, and includes tool-call arguments and results.

## 🔐 Security Model

- **Loopback only**: Outer web host and inner Python core (`127.0.0.1`, port 8765–8775 internally) listen on loopback only. Direct unauthenticated requests get 401/empty 404.
- **Pass approval**: First visit lands on a waiting page; approve with `Y` (or deny with `N`) in the host console within 120 seconds. Pass is stored in an HttpOnly Cookie; **one pass = one active client**. Logout only revokes the current pass/UID.
- **SecurityGate T0–T5**: Six terminal security tiers, optional fail-closed AI dangerous-command review, dead-man fuse, and scoped allowed directories (`allowed_dirs`). MCP stdio processes are cleaned up via OS process groups / PID trees on close.

## 🚀 Quick Start

1. Download **`CodeChat-v27.01-Windows-x64.zip`** from the [Releases](../../releases) page and extract it.
2. Double-click **`CodeChat-v27.01-Windows-x64.exe`**. A console window opens and performs environment checks; core modules load in memory.
3. When your browser opens the local waiting page, type **`Y`** in the EXE console to approve access.
4. In sidebar **API 设置 (API Settings)**, fill in your cloud Base URL + API Key, or point llama.cpp to your local model endpoint.
5. Click **＋ 开启新会话** and pick **Group Chat**, **Agent**, or **Agent-2**.

### Host console commands

| Command | Effect |
|---|---|
| `status` / `open` / `start` | Show status / open browser / start a stopped core |
| `shutdown -p` | Stop web host, Python core and owned children, keep console (`start` resumes) |
| `shutdown -s` | Full shutdown and exit EXE (keeps all data) |
| `shutdown -r` | Stop and restart the full flow without leaving console |
| `access` / `access clear` | List pass requests and passes / revoke all passes |
| `reset -c` / `reset -w` | Reset host config (keep data) / reset dependency wizard history |
| `reset -a` / `reset -a -s` | Stop → backup & verify ZIP → delete `codechat` data / **no backup** → delete all data and exit |

## ⚠️ Upgrading to v27.01

- **Re-enter API keys once**: The embedded `.t` manual was updated. Because C63 derives its key from the `.t` hash, previously saved encrypted API keys are invalidated. Re-enter them once in **API Settings** on first launch.
- **Test local models in a new session**: Local models (e.g. Qwen on llama.cpp) can be biased by earlier failed tool calls in old conversation history — test in a **new Agent-2 session**.

## 🧱 Architecture & Source Layout

All runtime data (configs, chats, uploads, plugins, optional dependencies, llama.cpp and models, caches) lives in the `codechat/` folder next to the EXE. Only core code and manuals are memory-resident.

```text
CodeChat.Host.csproj          # .NET 8 single-file build (packs ToolManual.t and payload.zip on build)
Program.cs, CodeChatApplication.cs, ConsoleUi.cs
Hosting/                      # WebHostService (loopback host/proxy/auth), BgAgentService (System runner), AccessPage
Runtime/                      # PythonCoreProcess, PayloadPackage, AccessControlService, LoginCredentialService, DataResetService...
Tools/BuildToolManual.py      # Copies BuildSources/ToolManual.txt -&gt; Payload/ToolManual.t (plain UTF-8)
BuildSources/ToolManual.txt   # Source of the embedded .t manual
PayloadSource/
  manifest.json               # Version, python_modules order and SHA-256 map for embedded files
  core_server.py              # Python bootstrap entry
  src/                        # 00_core.py ... 14_aiork.py (15 modular Python chunks executed in one memory namespace)
  web/                        # Frontend HTML/CSS/JS (tools, agent loops, renderers, settings, i18n)
```

### Build from source

Requires **.NET 8 SDK** and **Python 3.9–3.13**:

```bash
dotnet publish CodeChat.Host.csproj -c Release -r win-x64 --self-contained true -o ./publish
```

&gt; **Developer note:** After editing any file under `PayloadSource/`, update its entry in `PayloadSource/manifest.json` (`sha256` map, and `version` if bumping). The host verifies every embedded file's SHA-256 at startup and refuses mismatched payloads. The MSBuild targets automatically regenerate `ToolManual.t` and re-zip `Payload/payload.zip` before compiling.

## 🔎 Release Checksums (v27.01)

| Artifact | SHA-256 |
|---|---|
| `CodeChat-v27.01-Windows-x64.zip` | `f28567176cc5dd75b067834586b34237fd6fb54e56c2ba3d8d7e778510903de4` |
| `CodeChat-v27.01-Windows-x64.exe` (inside zip) | `1be49d6efdfcc1d30596c9307e333a06862a12291f8835d03a22ba7d5e3fda04` |

Verify in PowerShell:

```powershell
Get-FileHash .\CodeChat-v27.01-Windows-x64.zip -Algorithm SHA256
Get-FileHash .\CodeChat-v27.01-Windows-x64.exe -Algorithm SHA256
```

## 📚 Documentation

- [EPIP标准.md](docs/EPIP标准.md) — EPIP plugin packaging, local execution and service plugin specification
- [安全设置说明.md](docs/安全设置说明.md) — Pass security, SecurityGate tiers and hardening notes (note: pass model & host architecture updated in v27.01)
- [项目介绍.md](docs/项目介绍.md) — Project background and design notes
- Embedded `.t` manual — ask the `Query tool` inside CodeChat for up-to-date v27.01 tool, MCP and context-mode documentation

## 📄 License

[MIT](LICENSE) — Copyright (c) 2026 Code Chat contributors
