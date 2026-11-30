# DeepSeek 工具插件兼容说明

> 当前正式配对版本：**CodeChat v26.12**。协议能力沿用 v26.11.25；本版本仅同步正式版本标识与发布材料。

Code Chat 自 v26.11.22 起同时保留 EPIP v1，并提供两层 DeepSeek 支持；v26.11.24 将 Agent-2 的内置工具固定为六项，并让三个终端在原生 Function Calling 中独立暴露；v26.11.25 进一步把程序生成的固定模型提示词、原生函数描述和工具状态统一为英文：

1. **DeepSeek Harness 工具插件兼容层**：在本机 Node.js 进程中加载用户明确启用的工具插件。
2. **DeepSeek API 原生 Function Calling**：在「API 设置 → DeepSeek」中开启“启用 DeepSeek 原生工具调用”后，DeepSeek 服务商的 Agent-2 主对话使用 `tools`、`tool_calls` 与 role=`tool` 消息，不再把原生调用转成严格文本协议。该开关默认开启并持久保存。

关闭开关后，DeepSeek 对话仍可使用，Agent-2 回退原严格文本协议；EPIP 仍可经 local bridge 调用，但 Harness 原生工具不注入。其他服务商、普通 Chat、Agent 和 Agent-2 非 DeepSeek 成员始终使用原有逻辑。

## 固定模型输入语言

v26.11.25 中，程序生成的系统提示词、每轮简报、工作文档、上下文标签、工具目录、原生函数与参数描述、工具结果状态及安全审查提示词均使用英文。用户消息、自定义 persona、既有会话、文件内容、插件作者文档和外部工具输出保留原文，不做自动翻译。中文界面和旧中文操作参数的兼容解析不影响这一模型输入合同。

## Harness 插件安装

安装目录：

```text
codechat/data/dsh_plugin/
```

支持两种形态：

- 直接放入 `.js`、`.mjs`、`.cjs`、`.ts`、`.mts` 入口模块；
- 放入一个插件目录，并提供 `dsh-plugin.json` 或 `package.json`，声明 `entry`／`main`。未声明时依次寻找 `index.mjs`、`index.js`、`index.cjs`、`index.ts`、`index.mts`。

需要 Node.js 20 或更高版本，并确保 `node` 在 PATH 中。JavaScript 入口无需转译器。TypeScript 入口要求插件目录或其父级 `node_modules` 中已由用户显式安装 `typescript`；Code Chat 不会自动从 npm 下载依赖。

最小 `dsh-plugin.json`：

```json
{
  "id": "greet_demo",
  "name": "greet-demo",
  "version": "1.0.0",
  "description": "官方 defineTool 问候工具示例",
  "entry": "index.mjs"
}
```

对应 `index.mjs`：

```javascript
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'greet-tool'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'greet',
    description: 'Greet someone by name.',
    parameters: {
      name: { type: 'string', required: true, description: 'The name to greet' }
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }]
    },
    async execute(args) {
      return `Hello, ${args.name}!`
    }
  }))
}
```

在「更多选项 → 插件」中勾选启用后，工具以 `dsh__greet_demo__greet` 形式进入统一目录。函数名带来源命名空间，避免覆盖内置工具或 EPIP。

## 已支持的协议合同

- 命名导出 `apply(ctx)`；
- 默认导出函数或含 `apply` 的对象，以及对应 CommonJS 形式；
- `inject: ['tools']`；
- `ctx.tools.register()`、`get()`、`getAll()`；
- `defineTool` 的参数 DSL 到 JSON Schema 转换；
- 必填参数、类型、数组、对象、enum、const、oneOf 等校验；
- `execute(args, exec)`，包含 `exec.signal`、`callId`、`rootCallId` 等基础执行上下文；
- `output.schema` 校验和 `output.render` 模型内容转换；
- `ctx.effect()` 清理函数；
- 插件目录中的本地依赖解析。

## 明确边界

本版本是**工具插件兼容层**，不是完整 DeepSeek Harness 应用运行时：

- 不支持 `llm`、`session`、文件系统等其他 Cordis 服务注入；遇到 `inject` 中的其他服务会明确加载失败；
- 不运行 Harness Agent／Session、PTC、Plugin Manager、HMR、Web UI 或服务类插件；
- 不解析任意 `cordis.yml` 组合包；
- 不保证任意第三方 Cordis 包都可直接安装运行。

因此，不能把该适配器视为完整 Harness／Cordis 生态的替代品。

## 生命周期与安全边界

- **静态扫描**只读取文件名和 JSON 清单，不启动 Node，不执行插件。
- **启用插件**会启动 Node、导入模块并执行 `apply(ctx)`。
- **刷新**会重新加载所有已启用插件，因此会再次执行它们的 `apply(ctx)`；停用插件不会被导入。
- **停用插件**会清理注册工具并执行已登记的 effect 清理函数。
- 插件使用独立 Node 进程与独立工作区，桥接不向该进程传递 LLM API Key。
- 停止按钮可终止正在执行的 Node 运行时；超时也会终止异常运行时。
- 这是可信本机、单用户、用户明确安装并启用插件的进程级隔离，**不是容器或不可信代码沙箱**。

## 原生 Function Calling 路由

Agent-2 的内置目录固定为六项；用户明确启用的 EPIP／Harness 工具作为额外插件扩展加入，不属于这六项内置工具：

| 来源 | 原生函数 | 执行路径 |
|---|---|---|
| 内置通用终端 | `cmd({code})`、`powershell({code})`、`python({code})` | 分别转为 bridge `terminal` 的对应 shell，复用 SecurityGate、审查、任务号和停止机制 |
| 内置专用工具 | `time({input})`、`write({input})` | 复用原 `ToolImpl.time` 与 `ToolImpl.write` |
| 内置本地桥 | `bridge({tool,params})` | 非终端桥接子工具；简单终端命令应优先使用三个独立终端函数 |
| EPIP 扩展 | `epip_run({id,params})` | 原 `plugin/run`、SecurityGate、审查与独立 Python 子进程 |
| Harness 扩展 | `dsh__插件__工具` | Node 适配运行时中已加载的 `execute` |

严格文本协议使用同一六项内置白名单，终端直达格式为 `[#tool]=cmd|命令`、`[#tool]=powershell|命令` 和多行 `[#tool]=python|代码`。全局 Agent 的 `history query` 等其他工具不受 Agent-2 清单收敛影响。

流式与非流式响应均支持。流式 `delta.tool_calls` 按 index 聚合，拼接函数名和 arguments 分片；工具结果使用原 `tool_call_id` 回传。多个调用会按顺序执行，仍受 Agent-2 单轮最多 12 次工具调用的护栏约束。非法 JSON 参数不会被当作成功调用。
