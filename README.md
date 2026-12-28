# DocGraph

本地单机运行的需求文档可视化分析工具。上传一份需求文档，自动拆出角色、功能、流程、状态、字段、疑点六类要素，生成可交互的流程图、功能结构图和状态图，点任意节点能回到原文那一段。

## 截图

| 文档库 | 工作台 |
| --- | --- |
| <img src="docs/screens/文档库-浅色.png" width="460"> | <img src="docs/screens/工作台-浅色.png" width="460"> |
| 设置 | 深色模式 |
| <img src="docs/screens/设置-浅色.png" width="460"> | <img src="docs/screens/文档库-深色.png" width="460"> |

## 能做什么

- **多格式入库**：txt / md / docx / pdf，按章节切片；扫描版 PDF 直接拒绝，不假装能读。
- **六阶段提取**：角色 → 功能 → 流程 → 状态 → 字段 → 疑点，逐段带证据，提取完再做一致性修复。
- **三类图**：流程图、功能结构图（标准组织结构图样式）、状态图；滚轮以指针为锚点缩放、拖动平移、双击适应。
- **原文溯源**：点节点弹出抽屉，显示命中的切片、章节路径和原文。
- **版本管理**：手工改结构化数据或图源码都生成新版本，不覆盖历史，可随时设为当前。
- **导出**：JSON（含节点→切片映射）、Mermaid 源码、当前视图 PNG。
- **本地优先**：数据和密钥都留在本机，只有待分析的文本切片会发给你自己配置的模型服务。

## 技术栈

Go 1.27 + Gin + SQLite（modernc.org/sqlite，纯 Go 无 cgo） · React 18 + TypeScript + Vite · 前端产物用 `go:embed` 打进单个 exe。

桌面窗口用 Microsoft Edge WebView2（`github.com/jchv/go-webview2` 纯 Go 调 COM，不需要 cgo）；`WebView2Loader.dll` 由 `go-winloader` 从 exe 内存加载，不额外分发 DLL，系统没装运行时则自动回退默认浏览器。

## 下载

不想自己编译就用安装包：**[DocGraph-Setup-1.1.0.exe](https://github.com/qiuqiuhan/DocGraph/releases/latest)**（约 10 MB）

免管理员安装到当前用户目录；首次启动开的是一个原生窗口（内置 WebView2），不是浏览器标签页，关掉窗口即退出程序。安装包只含程序本体、使用说明和一份示例文档，不含任何用户数据；文档、切片与分析结果都在首次运行时生成在程序目录的 `data` 下。

## 快速开始

```powershell
# 1. 前端
cd web
npm install --registry=https://registry.npmmirror.com
npm run build

# 2. 后端（-H windowsgui 去掉控制台窗口，界面走内置 WebView2 窗口）
cd ..
go build -ldflags "-H windowsgui" -o bin\docgraph.exe .\cmd\docgraph

# 3. 运行
.\bin\docgraph.exe
```

双击后直接弹出程序自己的窗口，关掉窗口即退出。`-browser` 改用系统浏览器打开，`-no-browser` 只跑服务不开界面，`-port 8799` 指定端口。

要出安装包：`pwsh -File installer\build.ps1`（前端构建 → 编译 → 生成图标 → Inno Setup 出 `dist\DocGraph-Setup-<版本>.exe`）。

## 配置模型

设置页填三项：Base URL、密钥、模型名。任何提供 `/v1/chat/completions` 的服务都能用，包括自建网关、One-API、vLLM、LM Studio；也可以直接选本机 Ollama。

密钥不出本机：写入时用 Windows DPAPI 加密后存进 SQLite，只有当前 Windows 账户能解密；界面只回显末几位，保存时把掩码原样填回表示不修改；日志里不记录密钥。

## 数据落在哪

全部在 exe 同目录，删除目录即彻底清除：

```
data/docgraph.db      SQLite（WAL）
data/files/           原始文档，按内容哈希命名
data/logs/            运行日志
data/webview2/        界面缓存（可删，启动自动重建）
data/runtime.json     端口与进程信息，退出时删除
```

## 已知限制

- 扫描版 PDF 不做 OCR，直接按「无文本层」拒绝。
- DOCX 不产出页码（页码是渲染期计算的），溯源用章节路径 + 字符偏移。
- 表格被平铺为段落，不还原行列结构。
- 单文件 ≤ 20MB、PDF ≤ 300 页、正文 ≤ 5 万字，超出请按章节拆分。
- 没有系统托盘：内置窗口模式下关窗口即退出；用 `-browser` 模式时进程留在后台，只能去任务管理器结束（再次双击会复用已有实例并打开页面）。
- 节点位置由 Mermaid 自动布局，暂不支持拖拽排版。

## 文档

- [需求规格](docs/00-需求规格-V1.1.md)
- [技术方案](docs/01-技术方案-V1.1.md)