# Slide 操作还原 · 前端设计文档

> **版本**：v3.0  
> **日期**：2026-07-02  
> **配套**：《Slide操作还原_完整方案 v3.1》《Slide操作还原_后端设计 v1.1》  
> **状态**：基于真实数据验证，可进入开发

---

## 一、项目概述

### 1.1 产品目标

将用户在 Slide（在线 PPT 编辑器）中的全部操作（人工编辑 + AI 对话）还原为可视化时间线，帮助产品和分析人员理解"用户做了什么、AI 帮到了什么程度"。

### 1.2 核心设计理念

- **页面优先**：以 PPT 页面为导航主轴，而非线性时间轴
- **画布联动**：选中操作组 → 中央画布实时渲染对应页面状态
- **折叠概要 + 选中展开**：右栏列出编辑组概要，点击后底部展开步骤详情

### 1.3 数据来源

| 输入文件 | 格式 | 内容 | 真实数据量 |
|---------|------|------|-----------|
| 编辑日志 | NDJSON | 每次 commit 的 mutation 列表 | 4280 行 / 4279 commands / 20381 mutations |
| Langfuse traces | JSON | AI 对话全链路（input/output/observations） | 10 条 trace |
| 前端埋点 | CSV | 用户在 UI 上的点击/操作行为 | 5000 行 / 96 种事件类型 |

处理后输出为标准 `data.json`（~11MB），由后端 `process.js` 生成，前端通过 API 消费。

---

## 二、技术栈

### 2.1 前端

| 类别 | 选型 | 说明 |
|------|------|------|
| 框架 | **无框架**，纯原生 HTML + CSS + JS | 零构建、零依赖，直接由 Node 服务器提供静态文件 |
| 模块化 | IIFE 模式 + `window` 挂载 | `data-source.js` → `window.SlideDataSource`，`app.js` 消费 |
| 渲染方式 | `innerHTML` 字符串拼接 | 非 Virtual DOM，每次状态变化重渲染对应区域 |
| 样式 | 单一 CSS 文件 + CSS 变量 | Light 主题，Swiss International Style |
| 字体 | Google Fonts：Inter（正文）+ JetBrains Mono（代码/时间戳） | 通过 `<link>` 加载 |
| 图标 | 内联 SVG（Feather/Lucide 风格 stroke 图标） | 14 个图标字典 |
| 画布渲染 | 纯 SVG（无第三方库） | 根据 shape 数组生成 `<rect>` / `<text>` / `<image>` |
| 交互 | 事件委托 + IntersectionObserver | 翻页键盘 ← →、搜索即时筛选 |

### 2.2 后端

| 类别 | 选型 | 说明 |
|------|------|------|
| 运行时 | Node.js 22.22.2（ESM） | `"type": "module"` |
| HTTP | 原生 `http` 模块 | 无 Express/Fastify，零依赖 |
| 端口 | 3001 | 同时提供 API + 静态文件服务 |
| 数据处理 | `process.js`（866 行） | 读取 3 个原始文件 → mutation replay → 指纹比对 → 聚类 → 输出 data.json |
| Mutation 翻译 | `mutation-translator.js`（373 行） | 29 种 mutation 类型的中文翻译 + 字段解析 |

### 2.3 目录结构

```
slide_viewer_restored/
├── backend/
│   ├── package.json              # ESM, dependencies: {}
│   ├── server.js                 # 330 行 — HTTP API + 静态文件
│   ├── process.js                # 866 行 — 数据处理管道（CLI 入口）
│   ├── process-runner.js         # 353 行 — 模块化处理（供 server.js 动态调用）
│   ├── mutation-translator.js    # 373 行 — 29 种 mutation 翻译
│   └── data/
│       ├── raw/
│       │   ├── edit_log.ndjson   # 原始编辑日志
│       │   ├── langfuse.json     # 原始 AI trace
│       │   └── tracking.csv      # 原始前端埋点
│       └── processed/
│           └── data.json         # ~11MB 处理后数据
├── frontend/
│   ├── index.html                # 27 行 — 入口
│   ├── styles.css                # 全部样式
│   ├── app.js                    # UI 渲染 + 交互逻辑
│   ├── js/
│   │   └── data-source.js        # 数据加载 / 标准化 / 查询
│   └── data.json                 # 静态数据备份（API 不可用时回退）
└── 启动Slide还原.bat             # 启动脚本
```

### 2.4 启动方式

```bash
# 方式 1：bat 脚本
双击 启动Slide还原.bat

# 方式 2：手动
cd backend
node server.js
# 访问 http://localhost:3001
```

---

## 三、数据接口

### 3.1 API 列表

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/v1/journey/data` | 返回处理后的完整 data.json |
| GET | `/api/v1/journey/status` | 返回数据处理状态 |
| POST | `/api/v1/journey/ingest` | 上传原始文件并实时处理 |

前端数据加载策略（`data-source.js` 的 `load()` 函数）：

```
传入 URL → fetch(url) → 失败回退 fetch('/api/v1/journey/data') → 失败回退 fetch('./data.json')
```

### 3.2 data.json 顶层结构

```json
{
  "session": { ... },     // 会话级统计
  "page_nav": [ ... ],    // 页面导航（75 个元素）
  "timeline": [ ... ]     // 时间线（155 个元素：145 edit + 10 ai）
}
```

### 3.3 session 字段

| 字段 | 类型 | 示例值 | 说明 |
|------|------|--------|------|
| `session_id` | string | `"2071959321279442944"` | 会话 ID |
| `file_name` | string | `"旅游攻略.pptx"` | 文档名 |
| `file_id` | string | `"YuzAXwkJtSqz"` | 短文档 ID |
| `user_id` | string | `"144115217704992206"` | 用户 ID |
| `doc_id` | string | `"300000000"` | 文档 ID |
| `ai_total` | number | `10` | AI 对话总轮数 |
| `ai_executed` | number | `6` | 已执行（指纹匹配成功） |
| `ai_failed` | number | `2` | 未生效（未匹配到编辑记录） |
| `ai_canceled` | number | `0` | 被取消 |
| `ai_no_tool` | number | `2` | 没调工具（仅文字回复） |
| `execution_rate` | number | `60` | 执行率（百分比） |
| `cancel_rate` | number | `0` | 取消率（百分比） |
| `helpfulness` | string | `"中"` | AI 帮助度等级 |
| `total_edit_records` | number | `4206` | 编辑记录总数 |
| `total_edit_clusters` | number | `145` | 编辑聚类数 |
| `time_range_start` | string | `"2026-06-30 22:10:06"` | 操作起始时间 |
| `time_range_end` | string | `"2026-07-01 12:18:30"` | 操作结束时间 |

### 3.4 page_nav 元素结构

```json
{
  "page_index": 0,
  "page_num": 1,
  "has_ai": false,
  "has_edit": true,
  "ai_count": 0,
  "edit_count": 1056
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| `page_index` | number | 0-based 页面索引 |
| `page_num` | number | 1-based 页码（= page_index + 1） |
| `has_ai` | boolean | 该页是否有 AI 操作 |
| `has_edit` | boolean | 该页是否有人工编辑 |
| `ai_count` | number | AI 操作次数 |
| `edit_count` | number | 人工编辑次数 |

### 3.5 timeline 元素结构

timeline 数组按时间排序，混合 `edit` 和 `ai` 两种类型。

#### 3.5.1 公共字段

| 字段 | 类型 | 说明 |
|------|------|------|
| `type` | `"edit"` \| `"ai"` | 操作类型 |
| `timestamp` | string | 格式 `"2026-06-30 22:10:06"` |
| `timestamp_ms` | number | 毫秒时间戳 |
| `data` | object | 类型特定数据（见下） |

#### 3.5.2 edit 类型 data 字段

```json
{
  "nodes": [ ... ],          // 该聚类内的所有编辑节点
  "node_count": 26,           // 节点数
  "mutation_count": 124,      // mutation 总数
  "shape_count": 45,          // 涉及形状数
  "page_indices": [1, 2, 3],  // 涉及页面
  "page_snapshots": {         // 按页码存储的形状快照
    "1": { "shapes": [...], "shape_count": 15 },
    "3": { "shapes": [...], "shape_count": 12 }
  },
  "click_events": [ ... ],   // 匹配的前端埋点事件
  "summary": "修改形状属性(26次)、调整位置/尺寸(26次)...",
  "in_ai_window": false,      // 是否在 AI 操作 ±60s 窗口内
  "start_time": "2026-06-27 10:55:10",
  "end_time": "2026-06-27 10:58:22"
}
```

#### 3.5.3 edit node 结构

```json
{
  "version": 1,
  "author": 144115217723203200,
  "timestamp": "2026-06-27 10:55:10",
  "timestamp_ms": 1782528910503,
  "page_indices": [1],
  "primary_page": 1,
  "mutations": [
    {
      "type": "Type_set_text_data",
      "desc": "修改文字内容",
      "shape_id": "0001b3",
      "page_id": "000003",
      "page_index": 1,
      "key_params": { "text": "新的文字内容..." },
      "before": { "text": "旧的文字内容..." },
      "after": { "text": "新的文字内容..." }
    }
  ],
  "mutation_count": 1,
  "source": "edit"
}
```

| mutation.type | desc | key_params | before/after |
|--------------|------|------------|-------------|
| `Type_set_text_data` | 修改文字内容 | `{text}` | `{text}` |
| `Type_set_shape_properties` | 修改形状属性 | `{fill_color, fill_alpha, ...}` | `{fill_color, fill_alpha, ...}` |
| `Type_transform_shape` | 调整位置/尺寸 | `{x, y, w, h, rotation}` | `{x, y, w, h, rotation}` |
| `Type_add_shape` | 添加形状 | `{shapeType, index}` | 无 before |
| `Type_remove_shape` | 删除形状 | 无 | 无 after |
| `Type_add_page` | 添加页面 | `{index}` | 无 before |
| `Type_remove_page` | 删除页面 | `{index}` | 无 after |
| `Type_move_page` | 移动页面顺序 | `{pageId, srcIndex, destIndex}` | `{srcIndex}` / `{destIndex}` |
| `Type_group` | 组合形状 | `{shapeIds}` | 无 |
| `Type_ungroup` | 取消组合 | `{shapeIds}` | 无 |
| `Type_add_animation` | 添加动画 | `{animType}` | 无 |
| `Type_insert_table_row` | 插入表格行 | `{row, col}` | 无 |

> 完整 29 种 mutation 类型见后端 `mutation-translator.js`

#### 3.5.4 ai 类型 data 字段

```json
{
  "id": "be464efd37d1998a4bdb9adf046d885f",
  "timestamp": "2026-06-30 22:10:38",
  "timestamp_ms": 1782828638673,
  "latency": 21.328,
  "question": "第13页长方形紫色块",
  "ai_reply": "I need to first understand...",
  "tool_calls": [
    {
      "name": "mcp__slide-mcp__slide_get_page_info",
      "params": { "file_id": "YuzAXwkJtSqz", "page_index": 12 },
      "start_time": "2026-06-30 22:10:38",
      "start_ts": 1782828638673
    },
    {
      "name": "mcp__slide-mcp__slide_set_shape_properties",
      "params": {
        "file_id": "YuzAXwkJtSqz",
        "fill_alpha": 70,
        "page_index": 12,
        "shape_id": "f48db3cd"
      },
      "start_time": "2026-06-30 22:10:47",
      "start_ts": 1782828647012
    }
  ],
  "status": "executed",
  "session_id": "2071959321279442944",
  "has_click_evidence": true,
  "matched_clicks": 1,
  "matched_replies": [],
  "exec_results": [
    {
      "status": "matched",
      "sid": "f48db3cd",
      "desc": "修改形状属性",
      "params": "{\"fill_color\":\"7f52f7\",\"fill_alpha\":70}",
      "diff_desc": "fill_color → 7f52f7, fill_alpha → 70",
      "ver": 1984,
      "ts": "2026-06-30 22:10:48",
      "page_index": 12
    }
  ]
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| `id` | string | trace ID（hex） |
| `latency` | number | 总耗时（秒） |
| `question` | string | 用户提问原文 |
| `ai_reply` | string | AI 回复原文 |
| `tool_calls` | array | 工具调用列表 |
| `tool_calls[].name` | string | 工具名（如 `mcp__slide-mcp__slide_set_shape_properties`） |
| `tool_calls[].params` | object | 工具参数 |
| `tool_calls[].start_time` | string | 调用时间 |
| `status` | string | `"executed"` / `"failed"` / `"canceled"` / `"no_tool"` |
| `has_click_evidence` | boolean | 是否有前端埋点印证 |
| `matched_clicks` | number | 匹配到的点击事件数 |
| `exec_results` | array | 指纹比对结果 |
| `exec_results[].status` | string | `"matched"` / `"unmatched"` |
| `exec_results[].sid` | string | 匹配到的 shape ID |
| `exec_results[].diff_desc` | string | 变更描述 |
| `exec_results[].ver` | number | 匹配到的 Version 号 |

#### 3.5.6 ai 类型 concurrent_edits 字段

```json
{
  "concurrent_edits": [
    {
      "version": 1985,
      "timestamp": "2026-06-30 22:10:54",
      "timestamp_ms": 1782828654000,
      "page_indices": [12],
      "primary_page": 12,
      "mutations": [ ... ],
      "mutation_count": 2,
      "source": "edit",
      "relative_time": "+6s"
    }
  ]
}
```

#### 3.5.7 page_snapshots 结构

```json
{
  "1": {
    "shapes": [
      {
        "id": "0001aa",
        "type": "image",
        "x": 0,
        "y": 0,
        "w": 960,
        "h": 540,
        "fill_color": "",
        "fill_alpha": 100,
        "text": "",
        "name": "Picture 1",
        "rotation": 0
      },
      {
        "id": "0001b3",
        "type": "shape",
        "x": 95,
        "y": 51,
        "w": 640,
        "h": 22,
        "fill_color": "7F5EF7",
        "fill_alpha": 100,
        "text": "标题文字内容...",
        "name": "Text Box 40",
        "rotation": 0
      }
    ],
    "shape_count": 15
  }
}
```

| shape 字段 | 类型 | 说明 |
|-----------|------|------|
| `id` | string | 形状 ID（hex） |
| `type` | string | `"image"` / `"shape"` / `"group"` / `"table"` |
| `x` | number | X 坐标（px，坐标系 960×540） |
| `y` | number | Y 坐标（px） |
| `w` | number | 宽度（px） |
| `h` | number | 高度（px） |
| `fill_color` | string | 填充色（hex 无 #，如 `"7F5EF7"`，空串=透明） |
| `fill_alpha` | number | 不透明度（0-100，100=完全不透明） |
| `text` | string | 文本内容（图片为空） |
| `name` | string | 形状名（如 `"Picture 1"` / `"Text Box 40"`） |
| `rotation` | number | 旋转角度（度） |

---

## 四、整体布局

### 4.1 布局结构

四块式三栏布局，从左到右依次为：页面导航 / 画布+详情 / 编辑组速览。

```
┌──────────────────────────────────────────────────────────────────────────┐
│  顶部会话概览栏（固定 60px）                                                    │
│  📊 操作还原 · 旅游攻略.pptx · 文档ID: YuzAXwkJtSqz · 用户ID: 144115217704992206  │
│  AI对话 10 轮 · 已执行 6 · 未生效 2 · 被取消 0 · 没调工具 2 · AI帮助度: 中       │
├────────────┬───────────────────────────────────┬────────────────────────┤
│            │                                   │                        │
│  左栏       │  画布区域（16:9，最大高度 280px）    │  右栏                   │
│  页面导航    │  ┌───────────────────────────┐  │  编辑组速览              │
│  （220px）  │  │  🎨 画布  [第 6 页]         │  │  ┌──────────────────┐  │
│            │  │  [⬅ 操作前] [操作后 ➡] [↻]  │  │  │ 12:00 🧑 2步    │  │
│  搜索框     │  │  ◀ ▶                       │  │  │ 12:05 🤖 1步    │  │
│  ─────────  │  │                           │  │  │ 12:10 🧑 3步    │  │
│  [▣] 1     │  │     [SVG 渲染的 PPT 页面]   │  │  │ ...             │  │
│  [▣] 2 ●  │  │     红色脉冲边框高亮         │  │  └──────────────────┘  │
│  [▣] 3 ↕  │  │                           │  │                        │
│  [▣] 4     │  └───────────────────────────┘  │  统计:                  │
│  [▣] 5     │  ┌───────────────────────────┐  │  [🧑 5] [🤖 2] [↕ 1]  │
│  ...       │  │ 选中编辑组详情               │  │                        │
│            │  │ （默认空状态，选中组后展开）   │  │  筛选:                 │
│  共 75 页  │  │  ① 步骤1 详情               │  │  [全部][人工][AI][页面] │
│            │  │  ② 步骤2 详情               │  │                        │
│            │  │  ...                        │  │                        │
│            │  └───────────────────────────┘  │                        │
├────────────┴───────────────────────────────────┴────────────────────────┤
│  底部状态栏（可选，显示加载状态 / 错误信息）                                    │
└──────────────────────────────────────────────────────────────────────────┘
```

### 4.2 尺寸规格

| 区域 | 宽度 | 高度 | 定位 |
|------|------|------|------|
| 顶部会话概览栏 | 100% | 60px | `position: fixed; top: 0; z-index: 100` |
| 左栏页面导航 | 220px | `calc(100vh - 60px)` | `position: fixed; left: 0; top: 60px` |
| 中间内容区 | `calc(100% - 220px - 280px)` | `calc(100vh - 60px)` | `margin: 60px 56px 0 232px` |
| 右栏编辑组速览 | 280px | `calc(100vh - 60px)` | `position: fixed; right: 0; top: 60px` |
| 画布 | 100%（中间区宽度） | 最大 280px | 16:9 比例 |
| 底部详情 | 100%（中间区宽度） | `flex: 1`（剩余空间） | 可滚动 |

### 4.3 区域职责

| 区域 | 作用 | 数据来源 |
|------|------|---------|
| 顶部会话概览栏 | 一眼看懂"这次用户用得好不好" | `data.session` |
| 左侧页面导航 | 按页快速定位，标识 AI/人工操作密度 | `data.page_nav[]` |
| 中间画布 | 受选中编辑组控制，操作前/后状态切换，高亮涉及形状 | `timeline[].data.page_snapshots` |
| 中间底部详情 | 只展示当前选中编辑组内的所有步骤 | 选中组的 `nodes[]` 或 AI `data` |
| 右侧编辑组速览 | 当前页所有编辑组的折叠概要（按 90s 聚类） | 当前页的 `timeline` 过滤结果 |

---

## 五、样式规范

### 5.1 CSS 变量

```css
:root {
  /* 品牌色 */
  --ai-blue: #2563EB;            /* AI 操作主色 */
  --ai-blue-light: #DBEAFE;      /* AI 浅色边框 */
  --ai-blue-bg: #EFF6FF;         /* AI 背景色 */
  --edit-orange: #EA580C;        /* 人工编辑主色 */
  --edit-orange-light: #FED7AA;  /* 编辑浅色边框 */
  --edit-orange-bg: #FFF7ED;     /* 编辑背景色 */
  --success-green: #16A34A;      /* 成功 */
  --warn-amber: #D97706;         /* 警告 */
  --error-red: #DC2626;          /* 错误 */

  /* 基础色 */
  --background: #F5F6F8;         /* 页面背景 */
  --foreground: #111827;          /* 主文字 */
  --card: #FFFFFF;               /* 卡片背景 */
  --muted: #F3F4F6;              /* 弱化背景 */
  --muted-foreground: #6B7280;   /* 次要文字 */
  --border: #E5E7EB;             /* 边框 */
  --primary: #2563EB;            /* 主色 */
  --primary-foreground: #FFFFFF;
  --destructive: #DC2626;

  /* 状态徽章色 */
  --badge-executed-bg: #F0FDF4;
  --badge-executed-fg: #15803D;
  --badge-canceled-bg: #FEF2F2;
  --badge-canceled-fg: #B91C1C;
  --badge-failed-bg: #FFFBEB;
  --badge-failed-fg: #B45309;
}
```

### 5.2 字体

| 用途 | font-family | 说明 |
|------|-------------|------|
| 正文 | `'Inter', -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif` | Google Fonts 加载 |
| 代码/时间戳 | `'JetBrains Mono', 'Fira Code', 'Consolas', monospace` | Google Fonts 加载 |

### 5.3 颜色使用规则

| 元素 | 颜色 | 场景 |
|------|------|------|
| AI 操作左边框 / 图标 | `--ai-blue` (#2563EB) | AI 卡片、AI 步骤编号 |
| AI 操作背景 | `--ai-blue-bg` (#EFF6FF) | AI 卡片背景 |
| 人工操作左边框 / 图标 | `--edit-orange` (#EA580C) | 人工卡片、人工步骤编号 |
| 人工操作背景 | `--edit-orange-bg` (#FFF7ED) | 人工卡片背景 |
| 画布高亮 | `--error-red` (#DC2626) | 红色脉冲边框 |
| 成功状态 | `--success-green` (#16A34A) | "操作后"指示器 |
| 警告状态 | `--warn-amber` (#D97706) | 未生效标记 |
| 选中态（左栏页面） | `--ai-blue` (#2563EB) | 蓝色背景 + 边框 |
| 选中态（右栏编辑组） | `--edit-orange` (#EA580C) | 橙色边框 + 浅橙背景 |
| Hover（右栏编辑组） | `--ai-blue` (#2563EB) | 蓝色边框 + 浅蓝背景 |

### 5.4 画布坐标系

- 画布逻辑尺寸：960 × 540（16:9）
- shape 坐标单位：px，基于 960×540 坐标系
- 渲染时按实际画布尺寸等比缩放：`scale = canvasWidth / 960`

---

## 六、组件设计

### 6.1 顶部会话概览栏

#### 布局

```
┌────────────────────────────────────────────────────────────────────────┐
│ 📊 操作还原 · 旅游攻略.pptx · 文档ID: YuzAXwkJtSqz · 用户ID: ...        │
│ AI对话 10 轮 · 已执行 6 · 未生效 2 · 被取消 0 · 没调工具 2 · AI帮助度: 中 │
└────────────────────────────────────────────────────────────────────────┘
```

#### 数据映射

| UI 元素 | 数据字段 | 示例 |
|---------|---------|------|
| 文档名 | `session.file_name` | `旅游攻略.pptx` |
| 文档ID | `session.file_id` | `YuzAXwkJtSqz` |
| 用户ID | `session.user_id` | `144115217704992206` |
| AI对话轮数 | `session.ai_total` | `10` |
| 已执行 | `session.ai_executed` | `6` |
| 未生效 | `session.ai_failed` | `2` |
| 被取消 | `session.ai_canceled` | `0` |
| 没调工具 | `session.ai_no_tool` | `2` |
| AI帮助度 | `session.helpfulness` | `中` |
| 时间范围 | `session.time_range_start` ~ `time_range_end` | `2026-06-30 22:10:06 ~ 2026-07-01 12:18:30` |

#### AI 帮助度评分规则

| 等级 | 条件（任一满足即降级） |
|------|---------------------|
| 高 | 执行率 > 80% 且 重复提问率 < 10% 且 被取消率 = 0 |
| 中 | 执行率 50%-80% 或 重复提问率 10%-30% 或 被取消 ≥ 1 次 |
| 低 | 执行率 < 50% 或 重复提问率 > 30% 或 被取消 ≥ 2 次 |

> **不做"是否采纳"判断**。只看 AI 侧的执行结果。

---

### 6.2 左侧页面导航栏

#### 布局

```
┌──────────────────────┐
│ 🔍 搜索页码...        │  ← 即时筛选
├──────────────────────┤
│ 共 75 页              │
├──────────────────────┤
│ ┌──┐ 1   [1056 编辑] │  ← page_index=0
│ │SVG│                │
│ └──┘                 │
│ ┌──┐ 2   [2 AI]     │  ← 有 AI 操作（蓝色 ●）
│ │SVG│                │
│ └──┘                 │
│ ┌──┐ 3   [↕]         │  ← 被移动过（橙色 ↕）
│ │SVG│                │
│ └──┘                 │
│ ...                  │
└──────────────────────┘
```

#### 缩略图渲染

- 每页渲染一个 mini SVG（宽 ~40px，高 ~22px）
- 从 `page_snapshots` 取该页最新 shapes 数据
- shape `type=image` → 灰色矩形 + 图片图标
- shape `type=shape` 且有 `fill_color` → 对应颜色矩形
- shape `type=shape` 且有 `text` → 缩略文本框

#### 页面统计标签

| 标签 | 条件 | 样式 |
|------|------|------|
| `N 编辑` | `page_nav[i].edit_count > 0` | 橙色 chip |
| `N AI` | `page_nav[i].ai_count > 0` | 蓝色 chip |
| `↕` | 该页发生过 `Type_move_page` | 橙色角标 |

#### 页面换序

真实数据中 `Type_move_page` 的结构（共 68 条）：

```json
{
  "type": "Type_move_page",
  "movePage": {
    "pageId": "91eb78a",
    "srcParentPageId": "000092",
    "srcIndex": 2,
    "destParentPageId": "000092",
    "destIndex": 3
  }
}
```

- 移动是**插入式**（从 srcIndex 移除，插入到 destIndex，其他页面自动位移）
- 支持多次连续移动（Version 27 一条 line 包含 2 个 move_page）
- 后端按 Version 顺序应用所有 movePage，输出最终页面顺序
- 前端按最终顺序展示，被移动过的页面带 ↕ 角标

#### 交互

| 操作 | 效果 |
|------|------|
| 点击页面 | 画布 + 右栏速览 + 底部详情全部联动到该页 |
| 输入搜索框 | 按页码即时过滤页面列表 |
| 键盘 ← → | 切换到上/下一页 |

---

### 6.3 中央画布

#### 状态机

| 状态 | 触发条件 | 画布内容 | 状态指示器 |
|------|---------|---------|-----------|
| `latest` | 无选中编辑组 | 当前页最新 shapes 快照 | 无 |
| `after` | 选中编辑组（默认） | 该组最后一步操作后的 shapes | 绿色"操作后"胶囊 |
| `before` | 选中组 + 点"操作前" | 该组第一步操作前的 shapes | 红色"操作前"胶囊 |
| `op_before` | 选中具体操作 + "操作前" | 该操作前的 shapes | 红色"操作前"胶囊 |
| `op_after` | 选中具体操作 + "操作后" | 该操作后的 shapes | 绿色"操作后"胶囊 |

#### 布局

```
🎨 画布  [第 6 页]  [⬅ 操作前] [操作后 ➡] [↻ 回到最新]  ◀ ▶
┌──────────────────────────────────────────────────────────┐
│                                                          │
│              [SVG 渲染的 PPT 页面]                        │
│              （960×540 坐标系，等比缩放）                   │
│                                                          │
│    红色脉冲边框（选中操作时，高亮所有涉及的 shapeId）       │
│                                                          │
└──────────────────────────────────────────────────────────┘
```

#### SVG 渲染规则

```javascript
function renderPageSVG(shapes, canvasWidth) {
  const scale = canvasWidth / 960;
  let svg = `<svg viewBox="0 0 960 540" ...>`;
  
  for (const shape of shapes) {
    const { x, y, w, h, rotation, fill_color, fill_alpha, type, text, name } = shape;
    const opacity = fill_alpha / 100;
    const fillHex = fill_color ? '#' + fill_color : 'transparent';
    
    if (type === 'image') {
      // 灰色矩形 + 图片图标
      svg += `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#E5E7EB" .../>`;
    } else if (type === 'shape' || type === 'group') {
      // 填充色矩形
      svg += `<rect x="${x}" y="${y}" width="${w}" height="${h}" 
               fill="${fillHex}" opacity="${opacity}" 
               transform="rotate(${rotation} ${x+w/2} ${y+h/2})" .../>`;
      // 如果有文字，叠加文本
      if (text) {
        svg += `<text x="${x+4}" y="${y+16}" ...>${escapeHtml(text)}</text>`;
      }
    }
  }
  
  svg += `</svg>`;
  return svg;
}
```

#### 形状高亮

- 遍历选中操作组内所有 mutation 的 `shape_id`
- 在画布上对每个匹配的 shape 叠加红色脉冲 `<rect>` 边框
- 动画：`@keyframes pulse { 0%,100%{opacity:0.6} 50%{opacity:1} }`
- **支持多形状同时高亮**（一个操作组内多个 mutation 涉及不同 shapeId）
- **不显示形状 ID 标签**（hex 格式对用户无意义，用 hover tooltip）

#### 数据来源

| 状态 | 数据来源 |
|------|---------|
| 当前页最新 | `page_snapshots[page_num].shapes`（最后一个涉及该页的聚类） |
| 选中组 before | 该组第一个 node 的 before 状态（通过 mutation replay 重建） |
| 选中组 after | 该组最后一个 node 的 after 状态 |
| 单步操作 before/after | 该 mutation 的 `before` / `after` 字段 |

---

### 6.4 右侧编辑组速览

#### 布局

```
┌────────────────────────────────────┐
│ 统计: [🧑 5 人工] [🤖 2 AI] [↕ 1]│
├────────────────────────────────────┤
│ 筛选: [全部] [🧑 人工] [🤖 AI] [↕]│
├────────────────────────────────────┤
│ ┌────────────────────────────────┐ │
│ │ 12:00:00                  🧑  │ │  ← 人工编辑组
│ │ 第 6 页                       │ │
│ │ 1 人工 · 修改文字, 调整位置     │ │
│ └────────────────────────────────┘ │
│ ┌────────────────────────────────┐ │
│ │ 12:05:00                  🤖  │ │  ← AI 操作组
│ │ 第 6 页                       │ │
│ │ 1 AI · 设置形状属性            │ │
│ └────────────────────────────────┘ │
│ ...                                │
└────────────────────────────────────┘
```

#### 编辑组聚类

- 聚类间隔：**90 秒**
- 同一页面内，时间间隔 <90s 的操作归为同一组
- AI 操作单独成组（不与人工混合）
- AI 操作 ±60s 内的人工编辑标记为"关联人工编辑"

#### 速览卡片字段

| 元素 | 数据来源 | 说明 |
|------|---------|------|
| 时间 | 组内首/末操作 `timestamp` | 格式 `HH:MM:SS` |
| 图标 | 组类型 | 🧑 人工 / 🤖 AI / ↕ 页面操作 |
| 页码 tag | `page_indices[0]` | 橙色单页 / 蓝色"跨N页" |
| 统计 chips | `summary` 字段解析 | 如"修改文字(3), 调整位置(2)" |
| 选中态 | — | 橙色边框 + 浅橙背景 |
| Hover | — | 蓝色边框 + 浅蓝背景 |

#### 筛选逻辑

四选一 chip（默认"全部"），组内只要包含某种类型就算（OR）：

| Chip | 匹配条件 |
|------|---------|
| 全部 | 所有组 |
| 🧑 人工 | 组内含 `source=edit` 的 node |
| 🤖 AI | 组内含 `type=ai` 的 timeline 项 |
| ↕ 页面 | 组内含 `Type_move_page` / `Type_add_page` / `Type_remove_page` |

---

### 6.5 底部选中编辑组详情

#### 空状态

```
┌──────────────────────────────────────────────────────────┐
│                                                          │
│        📋 请从右侧选择编辑组                               │
│        画布会显示对应状态，下方展开该组的所有细节操作         │
│                                                          │
└──────────────────────────────────────────────────────────┘
```

#### 选中组后的布局

```
┌──────────────────────────────────────────────────────────┐
│ 编辑组 14:23:10 ~ 14:25:32 · 第 6 页              [✕ 收起]│
│ 共 3 步操作                                               │
├──────────────────────────────────────────────────────────┤
│ 状态: [⬅ 操作前] [操作后 ➡] [↻ 回到最新]                 │
├──────────────────────────────────────────────────────────┤
│                                                          │
│ ① 14:23:10 [AI 执行] [多形状]        点击高亮画布          │
│ ┌──────────────────────────────────────────────────────┐ │
│ │ 💬 用户提问                                          │ │
│ │   "第13页长方形紫色块"                                │ │
│ ├──────────────────────────────────────────────────────┤ │
│ │ ⚙️ AI 执行的操作 (共 2 步) · 工具耗时 8.3 秒          │ │
│ │   1. 读取页面信息  14:23:11                           │ │
│ │      [page_index: 12]                                │ │
│ │   2. 设置形状属性  14:23:15                           │ │
│ │      [fill_alpha: 70] [page_index: 12]               │ │
│ │      [shape_id: f48db3cd]                            │ │
│ ├──────────────────────────────────────────────────────┤ │
│ │ 🤖 AI 回复                                           │ │
│ │   {"page_index":12,"shape_count":13,"shapes":[...]}  │ │
│ ├──────────────────────────────────────────────────────┤ │
│ │ ✓ 执行结果 (在编辑记录中已确认)                       │ │
│ │   ✓ fill_color → 7f52f7                              │ │
│ │   ✓ fill_alpha → 70                                  │ │
│ │   版本 V1984 · 完成时间 14:23:48                      │ │
│ ├──────────────────────────────────────────────────────┤ │
│ │ ⚡ AI 操作前后 60 秒内的人工编辑 (2 条)                │ │
│ │   [人工] +6s  修改形状属性  f48db3cd  V1985           │ │
│ │   [人工] +15s 调整位置/尺寸 f48db3cd  V1986           │ │
│ └──────────────────────────────────────────────────────┘ │
│                                                          │
│ ② 14:24:30 [修改文字内容] [#0001b3]      点击高亮画布    │
│ ┌──────────────────────────────────────────────────────┐ │
│ │ 修改了文字内容                                        │ │
│ │ [原] 产品PPT大纲 Think（惠州 中山）                   │ │
│ │ [新] 产品PPT大纲 Think                               │ │
│ └──────────────────────────────────────────────────────┘ │
│                                                          │
│ ③ 14:25:32 [移动页面顺序] [↕]             点击高亮画布    │
│ ┌──────────────────────────────────────────────────────┐ │
│ │ 移动页面顺序：第 5 页 → 第 3 页                        │ │
│ └──────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────┘
```

#### 步骤头部

每步操作头部包含：

| 元素 | 说明 |
|------|------|
| 圆形编号 ①②③ | 蓝色=AI / 橙色=人工 |
| 时间 | `HH:MM:SS` |
| 操作类型 chip | `[AI 执行]` / `[修改文字内容]` / `[调整位置/尺寸]` / `[移动页面顺序]` |
| 形状 ID | `[f48db3cd]` / `[多形状]` / `[#0001b3]` |
| 异常标记 | ⚠️ 橙色(未生效) / ⚠️ 灰色(被取消) / 🔵 蓝色(重复提问) |
| "点击高亮画布" | 文字提示，点击后画布高亮该操作涉及的形状 |

#### AI 操作步骤详情

五个区块，从上到下：

| 区块 | 背景色 | 内容 | 数据来源 |
|------|--------|------|---------|
| 💬 用户提问 | `--ai-blue-bg` (#EFF6FF) | `data.question` 原文 | `ai.question` |
| ⚙️ AI 执行步骤 | `--ai-blue-light` (#DBEAFE) | 编号 + 工具中文名 + 参数 chips + 时间 | `ai.tool_calls[]` |
| 🤖 AI 回复 | `--muted` (#F3F4F6) | 截断 JSON 预览（最多 5 行） | `ai.ai_reply` |
| ✓ 执行结果 | `--badge-executed-bg` (#F0FDF4) | shape ID + 变更描述 + Version 号 | `ai.exec_results[]` |
| ⚡ 关联人工编辑 | `--edit-orange-bg` (#FFF7ED) | `[人工] +Ns 描述 shapeId Version` | `ai.concurrent_edits[]` |

**工具名中文映射**（来自 `data-source.js` 的 `TOOL_DICT`）：

| 工具名 | 中文名 |
|--------|--------|
| `mcp__slide-mcp__slide_get_page_info` | 读取页面信息 |
| `mcp__slide-mcp__slide_set_shape_properties` | 设置形状属性 |
| `mcp__slide-mcp__slide_get_info` | 获取文档信息 |
| `mcp__slide-mcp__slide_transform_shape` | 变换形状 |
| `mcp__slide-mcp__slide_set_text_data` | 设置文字数据 |
| `mcp__slide-mcp__slide_add_shape` | 添加形状 |

**执行结果显示规则**：

| 状态 | 样式 | 文案 |
|------|------|------|
| `matched` | 绿色 + ✓ | shape ID + `diff_desc` + Version |
| `unmatched` | 橙色 + ⚠️ | "未在编辑记录中找到" |
| `canceled` | 灰色 + ⚠️ | "用户取消/超时" |
| `no_tool` | 灰色 + ❌ | "AI仅回复文字，未调用工具" |

#### 人工编辑步骤详情

| 元素 | 内容 | 数据来源 |
|------|------|---------|
| 描述行 | mutation 中文描述 | `mutation.desc` |
| before/after 对比 | 红框旧值 → 绿框新值 | `mutation.before` / `mutation.after` |
| key_params | 参数 chips | `mutation.key_params` |

#### 页面操作步骤详情

| mutation.type | 描述行 | 详情 |
|--------------|--------|------|
| `Type_move_page` | "移动页面顺序：第 X 页 → 第 Y 页" | `srcIndex → destIndex` |
| `Type_add_page` | "添加页面：第 X 页" | `index` |
| `Type_remove_page` | "删除页面：第 X 页" | `index` |

#### 多 mutation 操作

如果一个 node 包含多个 mutation：
- 主卡片显示第 1 个 mutation 的描述 + before/after
- 下方折叠 `+(N-1) 处变更`，点击展开全部

#### 交互

| 操作 | 效果 |
|------|------|
| 点击步骤头 | 画布聚焦该操作 + 步骤头高亮 |
| 点击"⬅ 操作前" | 画布切到该组第一步的 before 状态 |
| 点击"操作后 ➡" | 画布切到最后一步的 after 状态 |
| 点击"↻ 回到最新" | 画布回到该页最新状态 |
| 点击"✕ 收起" | 取消选中编辑组，回到空状态 |
| 点击 AI 步骤的参数 chip | 展开完整参数 JSON |

---

## 七、异常标记规则

| 异常类型 | 标识 | 触发条件 | 叠加位置 |
|---------|------|---------|---------|
| AI 未生效 | ⚠️ 橙色 | `exec_results[].status = "unmatched"` | 步骤头右侧 + 速览卡片右上角 |
| AI 被取消 | ⚠️ 灰色 | `status = "canceled"` | 同上 |
| 重复提问 | 🔵 蓝色 | 同 session 内语义重复 | AI 步骤头 |
| 孤儿回复 | 📩 灰色 | CSV `model_reply` 未配对到 trace | 仅在速览卡片显示 |
| 执行耗时过长 | ⏱️ | `latency > 30s` | AI 步骤头 |

---

## 八、交互细节

### 8.1 展开/折叠

| 元素 | 默认状态 | 交互 |
|------|---------|------|
| 右栏速览卡片 | 折叠（仅概要） | 点击选中，不展开 |
| 底部详情 | 空状态 | 选中组时展开，取消时回到空状态 |
| 多 mutation 折叠 | 折叠 | 点击"+(N-1) 处变更"展开 |
| AI 回复 JSON | 截断 5 行 | 点击展开全部 |

### 8.2 翻页

| 操作 | 效果 |
|------|------|
| 画布右上角 ◀ ▶ | 切换到上/下一页（按当前视觉顺序） |
| 键盘 ← → | 同上 |
| 点击左栏页面 | 跳转到该页 |

### 8.3 搜索

- 左栏顶部搜索框
- 按页码即时筛选（输入"3"→ 显示第 3, 13, 23, 30-39... 页）
- 不做关键词/类型搜索（后端职责）

### 8.4 点击数据印证

当 AI 步骤的 `has_click_evidence = true` 时：

- 步骤头右上角显示 `📩 前端点击已印证` 标记
- `matched_clicks` > 0 时额外显示点击次数

### 8.5 数据加载

```javascript
// data-source.js load() 策略
async load(url) {
  // 1. 尝试传入的 URL
  // 2. 回退到 /api/v1/journey/data
  // 3. 回退到 ./data.json
  // 每步 try/catch，失败继续下一步
}
```

---

## 九、数据字段映射汇总

| 前端区域 | 数据路径 | 字段 | 用途 |
|---------|---------|------|------|
| 顶部概览 | `session.*` | `file_name`, `file_id`, `user_id`, `ai_total`... | 文档名/ID/用户ID/AI统计/帮助度 |
| 左栏页面列表 | `page_nav[]` | `page_index`, `page_num`, `has_ai`, `has_edit`, `ai_count`, `edit_count` | 页面数、统计标签 |
| 左栏缩略图 | `timeline[].data.page_snapshots[page].shapes[]` | `x, y, w, h, type, fill_color, fill_alpha, text` | SVG 渲染 |
| 左栏 ↕ 标记 | `timeline[].data.nodes[].mutations[].type` | `= "Type_move_page"` | 页面被移动过 |
| 画布 | `page_snapshots[page].shapes[]` | 同上 | 操作前/后状态渲染 |
| 画布高亮 | `nodes[].mutations[].shape_id` | shape ID | 红色脉冲边框定位 |
| 右栏组概要 | `timeline[]` 过滤当前页 | `timestamp`, `type`, `data.summary` | 时间、图标、统计 chips |
| 底部 AI 详情 | `timeline[type=ai].data` | `question`, `tool_calls[]`, `ai_reply`, `exec_results[]`, `concurrent_edits[]` | 五区块结构 |
| 底部人工详情 | `nodes[]` | `version`, `timestamp`, `mutations[]`, `source` | 步骤详情 |
| 执行结果 | `exec_results[]` | `status`, `sid`, `diff_desc`, `ver`, `ts` | 旧值→新值 + 版本号 |
| 关联人工编辑 | `concurrent_edits[]` | `relative_time`, `mutations[].desc`, `mutations[].shape_id`, `version` | ±60s 印证 |

---

## 十、附录

### 10.1 真实数据统计

| 指标 | 值 |
|------|-----|
| 文档名 | 旅游攻略.pptx |
| 总页数 | 75 |
| 有 AI 操作的页数 | 2（第 13 页、第 53 页） |
| 有编辑的页数 | 75 |
| 编辑记录总数 | 4206 |
| 编辑聚类数 | 145 |
| AI 对话总轮数 | 10 |
| AI 已执行 | 6 |
| AI 未生效 | 2 |
| AI 没调工具 | 2 |
| 执行率 | 60% |
| AI 帮助度 | 中 |
| 操作时间范围 | 2026-06-27 10:52 ~ 2026-07-01 12:18 |
| mutation 类型数 | 29 |
| Type_move_page 总数 | 68 |

### 10.2 29 种 Mutation 类型

```
Type_add_animation          Type_remove_animation
Type_add_page               Type_remove_page
Type_add_shape              Type_remove_shape
Type_add_theme              Type_set_animation_properties
Type_compute_group_transform Type_set_data_extension
Type_group                  Type_set_notes_size
Type_insert_table_col       Type_set_page_properties
Type_insert_table_row       Type_set_presentation_properties
Type_merge_table_cells      Type_set_shape_properties
Type_move_page              Type_set_slide_size
Type_move_shape             Type_set_table_cell_properties
Type_set_data_extension    Type_set_table_col_widths
Type_set_notes_size         Type_set_table_row_heights
Type_set_page_properties    Type_set_text_body_properties
Type_set_presentation_properties  Type_set_text_data
Type_set_shape_properties   Type_transform_shape
Type_set_slide_size         Type_ungroup
Type_set_table_cell_properties  Type_update_resource_map
```

### 10.3 版本记录

| 版本 | 日期 | 变更 |
|------|------|------|
| v1 | 2026-06 | 三栏布局、时间线卡片流、三种卡片类型、AI 动作链全显示、并发窗口 ±60s |
| v2 | 2026-07-01 | 页面优先布局、画布联动、编辑组聚合、AI 完整结构、页面换序、模式切换 |
| v2.1 | 2026-07-02 | 基于真实数据验证 9 项对齐问题；删除顶部模式切换按钮；确认数据结构 |
| v3.0 | 2026-07-02 | 改造为标准前端设计文档；补充技术栈、API 接口、数据字段映射、样式规范、组件设计 |
