# Excali.ai

**一句话：说一句话，或者贴一张架构图截图，就能得到一张可以继续手改的 Excalidraw 白板 —— 而且它存在你自己的服务器上。**

Excali.ai 是一个自托管的 Excalidraw 工作区（基于 [ExcaliDash](https://github.com/ZimengXiong/ExcaliDash) 二次开发），内置 AI Agent（运行时由 [**@hunanjay/oh-core (OpenHarness)**](https://github.com/hunanjay/openharness) 驱动，成图与布局由官方 [**@excalidraw/cli**](https://github.com/excalidraw/cli) 完成）。

> Why not just use excalidraw.com? 免费版画完就没了、发给别人只能拿到一个只读链接、也没法问 AI。Excali.ai 把这些补上，而且数据在你自己手里。

---

## 你会用它做什么

### 1. AI 驱动，一句话出图

不用拖框、不用连箭头。在画布右侧的 AI 面板里描述你要的东西：

- **"画一个 ReAct Agent 的架构图，包含输入层、核心循环、工具、记忆"** → 自动分层分组、自动正交折线避障、语义配色，出来就是原生可编辑的矢量元素。
- **"把这张架构图变成可编辑的"** → 直接 `Ctrl/Cmd + V` 粘贴截图、拖入图片，或点上传，视觉模型识别分层/节点/连线后重建为可编辑画布。
- **"用 Mermaid 画一个下单时序图"** → 流程图、时序图、ER 图、类图、状态机、思维导图、甘特图全部转成原生矢量元素。
- **"把选中的这块排版整理一下"** → 框选画布上的元素，让 AI 只改这部分（自动重排、扩写、加注释）。
- **"检查一下这张图有没有重叠、箭头穿框"** → 用官方 `excalidraw check` 的真实字体度量规则校验，还能截图做视觉自检。

生成的全部是 **100% 原生 Excalidraw 元素**，AI 交付之后你继续拖动、改字、`Ctrl+Z` 撤销，都跟手画的没区别。

AI 模型用你自己的：支持任意 OpenAI 兼容接口（OpenAI / 千问 / 豆包 / DeepSeek / OpenRouter / 本地 Ollama），API Key 只存在浏览器里，不落服务端数据库。

### 2. 多人实时协作

- 同一张白板多人同时编辑，看到彼此的光标、名字和头像；
- **跟随模式**：一键跟着某个人的视角走；
- **分享链接**：可设置有效期的只读/可编辑分享，不用给对方开账号；
- 所有协作同步都走标准 Excalidraw 版本号与软删除，不会互相覆盖，撤销也不会打架。

### 3. 持久化存储（vs. Excalidraw 免费版）

|            | excalidraw.com 免费版        | Excali.ai                                                                   |
| ---------- | ---------------------------- | --------------------------------------------------------------------------- |
| 画布保存   | 只在本机浏览器，清缓存就没了 | 存进你的数据库（SQLite / PostgreSQL），换设备也能打开                       |
| 组织方式   | 靠文件手动导来导去           | 文件夹分类、标题搜索、缩略图预览                                            |
| 版本历史   | 无                           | 自动快照，可在画布上直接预览并一键恢复                                      |
| 分享给他人 | 只读链接，协作要付费         | 内置实时协作 + 限时分享链接，免费                                           |
| 数据归属   | 在 Excalidraw 公司服务器     | 在你自己的服务器 / 自己的数据库                                             |
| 导出       | `.excalidraw`                | `.excalidraw` + 全工作区备份包，随时搬家                                    |
| 图片存储   | —                            | 本地磁盘、数据库或 S3 兼容对象存储任选                                      |
| 登录       | 邮箱 / Google                | 本地账号 + OIDC SSO（Authentik / Keycloak / Pocket ID / Authelia）+ API Key |

### 4. 一键部署

```bash
git clone https://github.com/hunanjay/Excali.ai.git
cd Excali.ai
docker compose up -d --build
```

打开 <http://localhost:6767> 就能用。不需要配数据库、不需要额外装 Chromium（镜像里已内置渲染引擎），画布数据和 Agent 会话都会落在 Docker 卷里。

首次开启账号认证时，管理员安装码会打印在后端日志里：

```bash
docker logs excalidash-backend-dev | grep "BOOTSTRAP SETUP"
```

其他部署方式（Coolify、Portainer、Kubernetes、Proxmox、Unraid）见 [docs/deploy](docs/deploy)。

---

## 整体架构

```text
浏览器 (React 18 + Excalidraw + 悬浮 AI 面板)
  │  HTTP / SSE (/api/ai/chat) · Socket.IO 实时协作
  ▼
Excali.ai Backend (Node 24 + Express + Prisma SQLite/PG)
  ├── @hunanjay/oh-core (Agent 回合循环 · 流式输出 · 上下文压缩)
  ├── @excalidraw/cli + Chromium (diagram · mermaid · check · render)
  ├── 多模态图片解析 (透传你自己配置的视觉模型 API)
  ├── 共享 SQLite Traces (.openharness/sessions.db) ◄── 控制面板 (:3090)
  └── 可选网关: OH_MCP_URL (:4090) / OH_AGENTS_URL (:4091)
```

---

## 本地二次开发

前端 Vite HMR 跑在 `:6767`，后端和 Agent 跑在 Docker 容器里（挂载 `backend/`，改代码自动重启）：

```bash
# 1. 启动后端开发容器 (:8001) 与控制面板 (:3090)
docker compose -f docker-compose.dev.yml up -d --build

# 2. 安装前端依赖并启动 Vite (:6767)
npm --prefix frontend ci
VITE_DEV_BACKEND_URL=http://localhost:8001 npm --prefix frontend run dev
```

- **画布工作区**：<http://localhost:6767>
- **后端健康检查**：<http://localhost:8001/health>
- **Agent 控制面板**：<http://localhost:3090>（查看每轮 Sessions / Token / Tool Traces）

---

## 常用环境变量

| 变量名                    | 默认值                          | 说明                                   |
| ------------------------- | ------------------------------- | -------------------------------------- |
| `BACKEND_PORT`            | `8001`（dev）                   | 宿主机映射的后端端口                   |
| `OPENHARNESS_PORT`        | `3090`（dev）                   | Agent 控制面板端口                     |
| `EXCALIDRAW_BROWSER_PATH` | `/usr/bin/chromium-browser`     | `@excalidraw/cli` 使用的 Chromium 路径 |
| `OPENHARNESS_DB_PATH`     | `/app/.openharness/sessions.db` | Agent 会话与 Trace SQLite 路径         |
| `OH_MCP_URL`              | 空（未启用）                    | 可选：挂载 `oh-mcp` 外部工具网关       |
| `OH_AGENTS_URL`           | 空（未启用）                    | 可选：挂载 `oh-agents` 子 Agent 网关   |

---

## Agent 内置工具

| 工具名                           | 引擎                                | 作用                                              |
| -------------------------------- | ----------------------------------- | ------------------------------------------------- |
| `create_diagram`                 | `@excalidraw/cli diagram`           | 语义分组/节点/连线自动布局（正交折线 + 自动配色） |
| `render_mermaid`                 | `@excalidraw/cli mermaid`           | Mermaid 全类型转原生矢量元素                      |
| `check_layout`                   | `@excalidraw/cli check`             | 真实字体度量校验（重叠、溢出、箭头穿框、交叉）    |
| `inspect_viewport`               | `@excalidraw/cli render` + 视觉模型 | 渲染截图并做多模态审图                            |
| `parse_diagram_image`            | 视觉模型 + CLI                      | 截图/图片反推可编辑画布                           |
| `get_canvas_summary`             | 后端                                | 读取整张画布的元素摘要                            |
| `read_selected_elements`         | 后端                                | 只读取当前框选的元素                              |
| `upsert_elements`                | 后端                                | 增量创建或修改原生元素                            |
| `delete_elements`                | 后端                                | 软删除元素或清空画布                              |
| `auto_layout` / `group_or_frame` | 后端                                | 自动排版 / 套上分组区域框                         |
| `rename_drawing`                 | 后端                                | 重命名画布标题                                    |

---

## 致谢与协议

基于 [ExcaliDash](https://github.com/ZimengXiong/ExcaliDash) 二次开发，围绕 [Excalidraw](https://github.com/excalidraw/excalidraw)、[@excalidraw/cli](https://github.com/excalidraw/cli) 与 [OpenHarness](https://github.com/hunanjay/openharness) 构建。沿用 **GNU Lesser General Public License v3.0 (LGPL-3.0)**。
