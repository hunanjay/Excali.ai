# Excali.ai

**Excali.ai** 是一个内置 AI Agent 的自托管 Excalidraw 协作白板工作区（基于 [ExcaliDash](https://github.com/ZimengXiong/ExcaliDash) 二次开发），由 [**@hunanjay/oh-core (OpenHarness)**](https://github.com/hunanjay/openharness) 驱动 Agent 运行时，并深度集成官方 [**@excalidraw/cli**](https://github.com/excalidraw/cli) 渲染与布局引擎。

在保留持久化存储、文件夹分类、实时协作、版本历史与 OIDC SSO 的基础上，你可以在画布旁直接通过自然语言或**粘贴架构图截图**，生成、修改、自动排版并校验 **100% 原生可编辑的 Excalidraw 矢量元素**。

---

## 核心特性

### 1. 内置画布 AI Agent（OpenHarness + `@excalidraw/cli`）
- **官方级语义成图（`create_diagram`）**：基于官方 `@excalidraw/cli diagram`，自动完成分层分组、正交折线避障布线、语义配色与真实字体尺寸测算。
- **全类型 Mermaid 矢量转换（`render_mermaid`）**：基于 `@excalidraw/cli mermaid`（内置 `@excalidraw/mermaid-to-excalidraw@3.6`），支持流程图、时序图、ER 图、类图、状态机、思维导图、甘特图与时间线，全部转为原生可编辑矢量图形。
- **架构图图片反推可编辑画布**：支持在 AI 面板中**点击上传、`Ctrl/Cmd + V` 粘贴截图、或直接拖拽图片**，通过多模态视觉模型解析图中的分层、节点与连线，一键还原为可编辑矢量画布。
- **官方布局校验与视觉自检**：内置 `check_layout`（官方 `excalidraw check` 15+ 条真实字体与穿框检测规则）与 `inspect_viewport`（渲染截图视觉审图）。
- **实时协作感知与局部编辑**：
  - 框选画布局部元素即可定向美化或扩写（`read_selected_elements`）；
  - 输入架构描述时自动为画布命名（`rename_drawing`）；
  - 全链路采用 Excalidraw 标准软删除与版本号递增，多人协作实时同步、原生支持 `Ctrl+Z` 撤销。

### 2. 隐私优先的 BYOK 模型配置
- **支持任意 OpenAI 兼容协议**：支持 OpenAI 协议（兼容千问 Qwen / 豆包 Doubao / 中转站）、DeepSeek、OpenRouter、本地 Ollama。
- **4 预设独立分槽存储**：不同预设的 `Base URL`、`Model`、`API Key` 与「深度思考模式」开关各自独立存储，切换厂商互不串用。
- **纯浏览器存储，服务端零落盘 Key**：支持 **临时存储（`sessionStorage`，关闭标签页自动销毁）** 与 **本地记住（`localStorage`）** 两种模式，API Key 仅在单次请求内存中透传，绝不写入服务器数据库或日志。

### 3. OpenHarness 可观测性与生态扩展
- **按画布自动恢复会话**：每个画布自动绑定独立对话会话，刷新页面或切换画布自动还原历史对话与工具执行轨迹。
- **OpenHarness 控制面板（`:3090`）**：开发编排内置 Web 控制面板，共享 SQLite 轨迹库，可实时查看每轮 Agent 的 Sessions、Token 与 Tool Traces。
- **可选外接网关**：通过 `OH_MCP_URL` / `OH_AGENTS_URL` 环境变量即可热插拔接入 [`@hunanjay/oh-mcp`](https://github.com/hunanjay/oh-mcp)（外部 MCP 工具）和 [`@hunanjay/oh-agents`](https://github.com/hunanjay/oh-agents)（隔离 Subagent 编排）。

---

## 整体架构

```text
浏览器 (React 18 + Excalidraw + Stitch 风格悬浮 AI 面板)
  │  HTTP / SSE (/api/ai/chat) · Socket.IO 实时协作
  ▼
Excali.ai Backend (Node 24 + Express + Prisma SQLite/PG)
  ├── @hunanjay/oh-core (OpenHarness Turn Loop · 流式输出 · 上下文压缩)
  ├── @excalidraw/cli + Chromium (diagram · mermaid · check · render)
  ├── 多模态图片解析 (透传用户浏览器配置的视觉模型 API)
  ├── 共享 SQLite Traces (.openharness/sessions.db) ◄── OpenHarness 控制面板 (:3090)
  └── 可选网关: OH_MCP_URL (:4090) / OH_AGENTS_URL (:4091)
```

---

## 快速启动

### 方式一：本地二次开发模式（推荐）
前端使用 Vite HMR（`:6767`），后端与 OpenHarness 控制面板运行在 Docker 容器内（挂载宿主机 `backend/` 代码自动热重载）：

```bash
# 1. 启动后端开发容器 (:8001) 与 OpenHarness 控制面板 (:3090)
docker compose -f docker-compose.dev.yml up -d --build

# 2. 安装前端依赖并启动 Vite 开发服务器 (:6767)
npm --prefix frontend ci
VITE_DEV_BACKEND_URL=http://localhost:8001 npm --prefix frontend run dev
```

启动后访问：
- **Excali.ai 画布工作区**：<http://localhost:6767>
- **后端健康检查**：<http://localhost:8001/health>
- **OpenHarness 控制面板**：<http://localhost:3090>

> 首次开启账号认证时，管理员一次性安装码（One-time setup code）会打印在后端日志中，可通过以下命令查看：
> ```bash
> docker logs excalidash-backend-dev | grep "BOOTSTRAP SETUP"
> ```

---

### 方式二：Docker Compose 一键部署（生产构建）

```bash
docker compose up -d --build
```

打开 <http://localhost:6767> 即可使用。生产后端镜像已内置 Chromium 与 `@excalidraw/cli`，并自动持久化 `backend-data`（画布数据库）和 `openharness-data`（Agent 会话与 Trace）。

---

## 常用环境变量

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `BACKEND_PORT` | `8001`（dev） | 宿主机映射的后端端口 |
| `OPENHARNESS_PORT` | `3090`（dev） | OpenHarness 控制面板端口 |
| `EXCALIDRAW_BROWSER_PATH` | `/usr/bin/chromium-browser` | `@excalidraw/cli` 使用的 Chromium 路径 |
| `OPENHARNESS_DB_PATH` | `/app/.openharness/sessions.db` | OpenHarness 共享会话与 Trace SQLite 路径 |
| `OH_MCP_URL` | 空（未启用） | 可选：挂载 `oh-mcp` 网关地址（如 `http://host.docker.internal:4090`） |
| `OH_AGENTS_URL` | 空（未启用） | 可选：挂载 `oh-agents` 子 Agent 网关地址（如 `http://host.docker.internal:4091`） |

---

## Agent 内置工具一览

| 工具名 | 引擎 / 来源 | 作用 |
| --- | --- | --- |
| `create_diagram` | `@excalidraw/cli diagram` | 语义分组/节点/连线自动布局架构图（正交折线 + 自动配色） |
| `render_mermaid` | `@excalidraw/cli mermaid` | 流程图、时序图、ER 图、类图、状态机、思维导图、甘特图转原生矢量 |
| `check_layout` | `@excalidraw/cli check` | 真实字体度量布局校验（重叠、溢出、箭头穿框、交叉） |
| `inspect_viewport` | `@excalidraw/cli render` + 视觉模型 | 渲染画布截图并进行多模态视觉审图 |
| `parse_diagram_image` | 多模态视觉模型 + CLI | 解析用户上传/粘贴的架构图图片并重建可编辑矢量画布 |
| `get_canvas_summary` | Excali.ai 后端 | 读取当前画布全部元素摘要 |
| `read_selected_elements` | Excali.ai 后端 | 仅读取用户在画布上当前框选的元素 |
| `upsert_elements` | Excali.ai 后端 | 增量创建或修改原生 Excalidraw 元素 |
| `delete_elements` | Excali.ai 后端 | 软删除指定元素或清空画布（支持多人协作同步） |
| `auto_layout` / `group_or_frame` | Excali.ai 后端 | 对已有原生元素执行自动排版或套上分组区域框 |
| `rename_drawing` | Excali.ai 后端 | 主动或按指令重命名当前画布标题 |

---

## 致谢与协议

本项目基于 [ExcaliDash](https://github.com/ZimengXiong/ExcaliDash) 进行二次开发，围绕 [Excalidraw](https://github.com/excalidraw/excalidraw)、[@excalidraw/cli](https://github.com/excalidraw/cli) 与 [OpenHarness](https://github.com/hunanjay/openharness) 构建。沿用 **GNU Lesser General Public License v3.0 (LGPL-3.0)** 开源协议。
