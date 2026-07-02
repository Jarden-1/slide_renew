# Slide 操作还原 · 完整融合方案 v3.3

> 基于实际数据验证（`ppt case/` + `新ppt case/`），融合《编辑历程还原》与《前端埋点与Langfuse合并》两套方案，专门针对幻灯片（Slide）通道。
>
> **v3.3 变更**：与前端/后端设计文档交叉对比修正——operation_source 适用范围修正、match_level 新增 orphan、category 去掉 other、交付表新增 4 字段（action_group_id/ai_no_tool_count/repeat_question_count）、精确窗口与并发区域概念区分说明。
>
> **配套文档**：前端展示设计详见 `Slide操作还原_前端设计.md`，后端接口设计详见 `Slide操作还原_后端设计.md`。

---

## 文档定位

本文档解决一个问题：**完整还原用户在幻灯片上的操作历程**。

单看编辑记录只能看到"文档上发生了什么操作"，单看Langfuse只能看到"AI对话说了什么"，单看前端埋点只能看到"用户在界面上点了什么"。三者割裂。本方案将三者融合到同一条时间轴上，还原出：

```
用户打开幻灯片 → 滚动浏览 → 选中内容 → 向AI提问 → AI调用工具修改 → 用户查看修改结果 → 继续编辑 → ...
```

这样一个完整的"**提问前上下文 + 对话过程 + 回复后反应**"的行为历程。

---

## 总览

### 架构：两条流程并行，最后合并

编辑记录还原和前端埋点还原是**两条独立的处理流程**，各自把数据清洗干净、打好标签，最后在"合并输出"阶段汇入同一条时间轴。

```
┌─────────────────────────────────────────────────────────────────────┐
│                         三份数据源                                    │
├──────────────────┬──────────────────────┬───────────────────────────┤
│  编辑记录(文件)    │  Langfuse Traces +    │  前端埋点 CSV             │
│  JSONRevision     │  Observations        │  (20 列, 含操作方uin)     │
└────────┬─────────┴──────────┬──────────┴────────────┬──────────────┘
         │                    │                        │
         ▼                    │                        ▼
┌─────────────────────┐       │         ┌──────────────────────────────┐
│ 流程A：编辑历程还原  │       │         │ 流程B：前端埋点还原          │
│                     │       │         │                              │
│ A1. 读懂机器日志     │       │         │ B1. 粗筛锚点(±15min)         │
│     重放mutation    │       │         │ B2. 粗取埋点(EXISTS并集)     │
│     维护形状树快照   │       │         │ B3. send_click↔trace配对     │
│     记录旧值        │       │         │     (时间戳匹配, ±60s容差)   │
│     (29种mutation)  │       │         │ B4. 建精确窗口               │
│                     │       │         │     [send_click-10min,      │
│ A2. 指纹比对        │◄──────┘         │      model_reply+10min]     │
│     AI工具参数↔     │  工具参数          │ B5. 转译查表(3级降级)       │
│     编辑记录mutation│  传入比对          │     busi_code→中文         │
│     四种结果:       │                  │ B6. 3级归属related_trace_id │
│     ✅已执行/⚠️未生效 │                  │     model_reply→自身时间    │
│     /⚠️被取消        │                  │     send_click→配对的trace  │
│     /❌没调工具     │                  │     →其他时间就近           │
│                     │                  │                              │
│ A3. 按Version排序   │                  │ 注: CSV没有ver11字段,       │
│     版本号即物理时序 │                  │ 全靠时间戳窗口匹配           │
│                     │                  │                              │
│ A4. 预处理三步      │                  │                              │
│     去噪音→补上下文 │                  │                              │
│     →结构化输出     │                  │                              │
│     (含参数↔字段    │                  │                              │
│      路径换算表)    │                  │                              │
└─────────┬───────────┘                                 │
          │                                             │
          ▼                                             ▼
┌─────────────────────────────────────────────────────────────────────┐
│                     合并输出（统一时间轴）                            │
│                                                                     │
│  编辑记录节点 + Langfuse对话节点 + 埋点节点                          │
│  各自独立行，按event_time排序，通过related_trace_id关联             │
│  → behavior_journey_node（节点级交付表）                             │
│  → user_behavior_journey（历程级交付表）                             │
└──────────────────────────────────────┬──────────────────────────────┘
                               │
                               ▼
┌─────────────────────────────────────────────────────────────────────┐
│                     AI语义处理                                       │
│                                                                     │
│  语义聚合：连续操作归为动作组（人工和AI不能合并）                      │
│  翻译成人话：每个动作组写一句人类描述                                 │
│  （完整系统提示词，含输入格式/聚合规则/输出格式/示例）                 │
└──────────────────────────────────────┬──────────────────────────────┘
                               │
                               ▼
┌─────────────────────────────────────────────────────────────────────┐
│                     前端展示                                          │
│                                                                     │
│  ① 时间轴视图：按event_time排序，完整行为回放                        │
│  ② 会话视图：按session_id分组，折叠/展开                             │
│  ③ 对话上下文视图：按related_trace_id分组                            │
│     提问前上下文 + 对话过程 + 回复后反应                             │
└─────────────────────────────────────────────────────────────────────┘
```

### 核心原则

> **AI不参与解析、不参与比对、不参与排序、不参与预处理、不参与归属。** 它只做语义理解和自然语言生成。代码确保给AI的数据是干净的、排好的、带标签的；AI确保输出给前端的是人话。

---

## 第一部分：三份数据源

### 1.1 编辑记录（`300000000$YuzAXwkJtSqz`）

**文件格式**：每行一个JSON对象（NDJSON），UTF-8 编码。

**顶层字段**：

| 字段 | 类型 | 说明 | 示例 |
|------|------|------|------|
| `JSONRevision` | string (JSON) | 核心内容，内部是 `{commands: [{mutations: [...]}]}` 结构 | — |
| `Base64Revision` | string | 二进制增量（base64），本方案不解析 | — |
| `CommitID` | string | 提交ID | `1782716326422` |
| `Version` | int | 版本号（初始化为0，实际编辑从1开始递增） | `0`、`1`、`2`... |
| `Author` | int | 作者用户ID（与 Langfuse userId 同字段） | `144115217704992206` |
| `IsRevert` | bool | 是否是回退操作（本case全false） | `false` |
| `RevertTo` | int | 回退到哪个版本（本case未触发） | — |
| `Time` | int | Unix毫秒时间戳（**UTC**，需换算到北京时间+8h） | `1782528989599` |
| `RevType` | int | 提交类型（本case全为0） | `0` |

**排序依据**：`Version`字段，版本号即物理时序，直接按版本号排，不需要额外逻辑。经实际数据验证（4280行），创建永远在删除之前，修改永远在创建之后。

**初始化记录处理**：
- 编辑记录前 N 行（Version=0 且 Author=0 且 Time=0）是初始化数据，每行创建一个页面及其形状
- 本 case 有 74 行初始化记录，第 0 行包含 852 个 mutation（创建整个文档基础结构）
- 这些记录也需要重放以建立完整的初始快照
- 在还原操作历程时，标记为"初始化"跳过或单独展示

**用户ID对应**（已验证，但方案不依赖）：

> ⚠️ **本方案假设数据接入层已过滤为同一用户、同一文档**，因此**不处理用户关联和文档关联**。以下信息仅作参考。

| 数据源 | 字段 | 示例值 | 类型 |
|--------|------|--------|------|
| 编辑记录 | `Author` | `144115217704992206` | int（10位） |
| Langfuse | `metadata.langfuse.user.id` 或 `userId` | `144115217704992206` | string（数字内容，**与编辑记录 Author 直接相等**） |
| 前端埋点 | `接收方uin` | `144115217723203192` | int（10位，**与编辑记录 Author 同格式**） |

> 编辑记录 Author 与 Langfuse userId **直接相等**（已验证）。前端埋点 CSV 里能用 int 跟它们对上的是 `接收方uin` 字段（文档创建者）。CSV `操作方uin` 是 32 位 hex（如 `08d47b591b3502ed47e8f20c797997ba`），**跟 Author/userId 不同格式，本方案不使用此字段做关联**。

**JSONRevision 内部 mutation type 完整列表（29 种，按出现频次降序）**：

> ⚠️ 本方案 v1 仅列了 7 种，v3 基于真实数据补全到 29 种。所有 mutation 在 `JSONRevision.commands[i].mutations[j]` 下，每个 mutation 都有 `type` 字段 + 一个与 type 同名的小驼峰字段（如 `Type_add_shape` → `addShape`）。

**A 类：页面级操作（5 种）**

| mutation type | 子字段名 | 关键字段 | 说明 |
|---------------|---------|---------|------|
| `Type_add_page` | `addPage` | `pageId`, `index`, `pageType`(`STPageType_slide`), `shapeTreeId`, `slideOptions.layoutId` | 添加页面 |
| `Type_remove_page` | `removePage` | `pageId`, `pageType`, `parentId`, `index` | 删除页面 |
| `Type_move_page` | `movePage` | `pageId`, `pageType`, `srcParentPageId`, `srcIndex`, `destParentPageId`, `destIndex` | 移动页面（调整顺序） |
| `Type_set_page_properties` | `setPageProperties` | `pageId`, `pageType`, `pageProperties`, `slideProperties.layoutId` | 修改页面属性 |
| `Type_set_presentation_properties` | `setPresentationProperties` | `presentationPr`, `defaultTextStyle`, `clrMru` | 设置演示文稿全局属性（初始化用） |

**B 类：形状级操作（7 种）**

| mutation type | 子字段名 | 关键字段 | 说明 |
|---------------|---------|---------|------|
| `Type_add_shape` | `addShape` | `pageId`, `shapeId`, `shapeType`(`SHAPE_TYPE_PICTURE`等), `parentId`, `index` | 添加形状 |
| `Type_remove_shape` | `removeShape` | `pageId`, `shapeId`, `parentId`, `index` | **删除形状**（删除前需快照备份） |
| `Type_set_shape_properties` | `setShapeProperties` | `pageId`, `shapeId`, `shapeDelta.spPr/nvPr/picture/style` | 修改形状属性（最复杂，见 §A1） |
| `Type_transform_shape` | `transformShape` | `pageId`, `shapeId`, `shapeType`, `xfrmDelta.off`/`.ext`, `parentId` | 变换形状（位置/大小） |
| `Type_move_shape` | `moveShape` | `pageId`, `shapeId`, `srcParentId`, `srcIndex`, `destParentId`, `destIndex` | 形状在层级间移动 |
| `Type_group` | `group` | `pageId`, `groupShapeId`, `shapeIds[]`, `isSmartArt`, `parentId`, `index` | 形状分组 |
| `Type_ungroup` | `ungroup` | `pageId`, `groupShapeId`, `shapeIds[]`, `parentId`, `index` | 取消分组 |
| `Type_compute_group_transform` | `computeGroupTransform` | `pageId`, `groupId`, `parentId` | 组变换重算（group 后自动触发） |

**C 类：文本操作（2 种）**

| mutation type | 子字段名 | 关键字段 | 说明 |
|---------------|---------|---------|------|
| `Type_set_text_data` | `setTextData` | `pageId`, `shapeId`, `text`(可含`\u000b`换行符), `textProperties` | 修改文本内容 |
| `Type_set_text_body_properties` | `setTextBodyProperties` | `pageId`, `shapeId`, `textBodyProperties` | 修改文本体属性（边距/对齐/3D等） |

**D 类：表格操作（6 种）**

| mutation type | 子字段名 | 关键字段 | 说明 |
|---------------|---------|---------|------|
| `Type_set_table_cell_properties` | `setTableCellProperties` | `pageId`, `shapeId`, `range.{rowSpan,colSpan}`, `tableCellProperties` | 改表格单元格属性 |
| `Type_set_table_col_widths` | `setTableColWidths` | `pageId`, `shapeId`, `widths[].{index,width}` | 改列宽 |
| `Type_set_table_row_heights` | `setTableRowHeights` | `pageId`, `shapeId`, `heights[].{index,height}` | 改行高 |
| `Type_merge_table_cells` | `mergeTableCells` | `pageId`, `shapeId`, `range.{startColIndex,rowSpan,colSpan}` | 合并单元格 |
| `Type_insert_table_row` | `insertTableRow` | `pageId`, `shapeId`, `index`, `count` | 插入行 |
| `Type_insert_table_col` | `insertTableCol` | `pageId`, `shapeId`, `index`, `count` | 插入列 |

**E 类：动画操作（3 种）**

| mutation type | 子字段名 | 关键字段 | 说明 |
|---------------|---------|---------|------|
| `Type_add_animation` | `addAnimation` | `pageId`, `shapeId`, `triggerId`, `seqType` | 添加动画 |
| `Type_remove_animation` | `removeAnimation` | `pageId`, `shapeId`, `triggerId`, `seqType` | 移除动画 |
| `Type_set_animation_properties` | `setAnimationProperties` | `pageId`, `shapeId`, `triggerId`, `seqType`, `timeNode` | 改动画属性 |

**F 类：资源/扩展操作（4 种）**

| mutation type | 子字段名 | 关键字段 | 说明 |
|---------------|---------|---------|------|
| `Type_update_resource_map` | `updateResourceMap` | `id`(`rel:xxx`), `resourceType`(`ResourceType_image`), `imageDescriptor.{src,type,width,height}` | 注册图片资源（含 URL） |
| `Type_set_data_extension` | `setDataExtension` | `targetType`(`TARGET_TYPE_PAGE`), `pageId`/`targetId`, `key`(`beautifyInfo`), `value` | 设置扩展数据（如美化信息） |
| `Type_add_theme` | `addTheme` | — | 添加主题 |
| `Type_set_slide_size` / `Type_set_notes_size` | `setSlideSize` / `setNotesSize` | size | 设置幻灯片/备注尺寸（仅初始化） |

**还原范围声明**：
- ✅ **A/B/C 类**：必须处理（页面增删移 + 形状增删改 + 文本修改是用户行为核心）
- ⚠️ **D 类（表格）**：建议处理（本 case 占 mutation 总数约 16%，含 `Type_set_table_cell_properties` 等高频操作）
- ⚠️ **E 类（动画）**：可暂缓（占比低，复杂度高）
- ⚠️ **F 类（资源/扩展）**：F1 资源图必须处理（图片加载），F2 扩展数据可暂缓

### 1.2 Langfuse Traces / Observations

**文件格式**：JSON 对象，顶层 `traces` 数组，每条 trace 含 `observations` 数组。

**observation 嵌套结构**（已验证）：

> ⚠️ observation 是**树状嵌套**，不是平铺。每条 trace 有一个**隐含根**（不在 observations 列表里），所有顶层 observation 的 `parentObservationId` 指向这个隐含根。

```
trace (隐含根, parentObservationId 不在 observations 里)
└── SPAN /api/v6/agentgateway/chat (1 条，name 固定)
    ├── TOOL tool:DeferExecuteTool (0~2 条，AI 工具调用)
    ├── GENERATION llm_usage (大模型调用记录)
    └── EVENT end_turn (偶尔出现, 表示对话轮次结束)
```

**经验证**：所有 TOOL 的 `parentObservationId` 都指向 SPAN（10 条 trace 全部验证通过）。**取数时只需过滤 `type == 'TOOL'` 即可拿到所有 AI 工具调用**，不用考虑 parent 层级。

**observation type 含义**：

| observation type | 说明 | 是否参与还原 |
|------------------|------|-------------|
| `SPAN` | 整体请求（一次AI对话） | 仅取其 status（success / context_canceled）和时间 |
| `TOOL` | AI工具调用 | ✅ 核心数据，用于指纹比对 |
| `GENERATION` | LLM调用记录 | ❌ 不参与 |
| `EVENT` | 事件（如 end_turn） | ❌ 不参与 |

**trace.input 结构**（已验证）：

> ⚠️ trace.input 不是纯文本，是结构化对象。

```json
{
  "thread_id": "2071959321279442944",     // 会话ID
  "channel": "slide",                     // 通道
  "message_count": 39,                    // 历史消息数
  "last_message_role": "user",            // 最后一条消息角色
  "last_text": "帮我调第53页文字的行间距"  // ⭐ 用户真实指令
}
```

**用户指令解析规则**：
- 取 `trace.input.last_text` 作为用户指令
- 若包含 `<selection_payload>{...}</selection_payload>` 标签，提取标签内 JSON 作为"用户当前选中的内容"附加上下文。示例：
  ```
  <selection_payload>{"text":"Slide 42 · [Picture]"}</selection_payload>
  帮我抠图，第42页穿蓝色衣服的小男孩
  ```
- 解析后剥离 XML 标签，得到纯净的用户指令文本

**trace.output 结构**：

```json
{
  "text": "好的，我来调整...",     // AI 回复文本（可能很长）
  "used_tokens": 746147,          // 总 token
  "input_tokens": 746147,         // 输入 token
  "output_tokens": 2203,          // 输出 token
  "model_id": "glm-5.1",          // 模型ID
  "context_size": 200000          // 上下文窗口大小
}
```

**Slide 工具列表**（真实数据验证）：

| 工具名 | 中文名称 | 功能 |
|--------|----------|------|
| `mcp__slide-mcp__slide_get_page_info` | 获取页面信息 | 获取指定页面所有形状和动画（**只读**，不参与指纹比对） |
| `mcp__slide-mcp__slide_set_shape_properties` | 设置形状属性 | 修改填充、边框、透明度、字体等 |
| `mcp__slide-mcp__slide_get_info` | 获取文档信息 | 获取文档全局信息（只读） |

**TOOL input 子字段**（DeferExecuteTool 包装）：

```json
{
  "toolName": "mcp__slide-mcp__slide_set_shape_properties",
  "params": {
    "file_id": "YuzAXwkJtSqz",
    "page_index": 52,              // 注意：AI 用 page_index（页码序号），编辑记录用 pageId
    "shape_id": "f48db3cd",       // 形状ID（与编辑记录 shapeId 同字段）
    "fill_alpha": 20              // 透明度 0~100
  }
}
```

**TOOL output 子字段**：

```json
[
  {"text": "{\"trace_id\":\"eeb2f2913c0315753722f31d2cbd972f\"}", "type": "text"}
]
```
> ⚠️ TOOL output 是 JSON 数组，需二次 JSON 解码 `text` 字段才能拿到工具内部 trace_id（**这是工具自己的 trace，跟外层 Langfuse trace_id 不是一回事**）。判断工具成功/失败以 `agentgateway.tool_status` 为准。

**metadata.attributes 关键字段**：

| 字段 | 说明 | 取值 |
|------|------|------|
| `langfuse.session.id` | 会话ID | `2071959321279442944` |
| `langfuse.user.id` | 用户ID（= 编辑记录 Author） | `144115217704992206` |
| `agentgateway.channel` | 通道 | `slide` |
| `langfuse.trace.tags` | 标签 | `["slide"]` |
| `agentgateway.tool_status` | 工具状态 | `completed` / `error` |
| `agentgateway.status` | **请求状态（在 SPAN 上）** | `success` / `context_canceled` |
| `agentgateway.model_id` | 模型ID | `glm-5.1` |

### 1.3 前端埋点数据（CSV）

**文件格式**：CSV，UTF-8 BOM，每行一条埋点事件。

**完整字段列表（20 列）**：

| 序号 | 字段名 | 说明 | 示例值 |
|------|--------|------|--------|
| 1 | `事件发生时间` | **北京时间 UTC+8**，格式 `YYYY-MM-DD HH:MM:SS:MMM` | `2026-06-30 22:10:23:000` |
| 2 | `业务` | 业务标识 | `doc_ai` / `doc_ppt` / `doc_core` / `ppt_performance` 等 |
| 3 | `模块` | 模块标识 | `task_chat` / `heart_beat` / `title` / `page_render` 等 |
| 4 | `行为` | 行为标识 | `model_reply` / `send_click` / `modify` / `report` 等 |
| 5 | `业务类型` | **完整事件码**（业务-模块-行为拼接） | `doc_ai-task_chat-model_reply` |
| 6 | `文档名称` | 文档file_id（128位hex） | `93e07445ce8bcbb9...` |
| 7 | `文档类型` | 类型编号 | `4`（幻灯片） |
| 8 | `source1` | 来源 | `5` |
| 9 | `终端类型` | 终端 | `mac` / `pc` |
| 10 | `操作系统` | OS | `macos` / `windows` |
| 11 | `应用版本` | 版本号 | — |
| 12 | `存放调用耗时` | 调用耗时(ms) | — |
| 13 | `operation_desc` | 操作描述 | `AI对话` / 完整事件码 |
| 14 | `文档访问权限` | 权限 | `2` |
| 15 | `登录类型` | 登录方式 | `2` / `4` |
| 16 | `上报是否为创建者本人` | 0/1 | `0` |
| 17 | `操作方uin` | **当前操作者（32位hex）** | `08d47b591b3502ed47e8f20c797997ba` |
| 18 | `接收方uin` | **文档创建者uin（int，= 编辑记录 Author 同格式）** | `144115217723203192` |
| 19 | `前端扩展字段` | JSON | `{"channel":null,"domain":"toc",...}` |
| 20 | `后端扩展字段` | JSON | 通常为空 |

> ⚠️ **重要修正（v3）**：v1 文档声称"ver5/9/10/11 字段存放 traceId/sessionid/query 等关联键"，**真实数据中这些字段完全不存在**。CSV 仅有以上 20 列，前端扩展字段 JSON 也不含 ver 字段。

**关键埋点事件**（已基于真实数据验证存在）：

| 业务类型 | 出现次数 | 说明 |
|----------|---------|------|
| `doc_ai-task_chat-send_click` | 8 | 用户发送AI对话（**无 query 文本**） |
| `doc_ai-task_chat-model_reply` | 9 | AI回复完成（**无 traceId，无耗时ms**） |
| `doc_ppt-pc_obj-clk_edit` | 293 | 点击编辑对象 |
| `doc_ppt-pc_obj-clk-img` | 281 | 点击图片对象 |
| `doc_ppt-pc_edit_format-pop_up` | 248 | 编辑格式弹窗 |
| `doc_core-heart_beat-report` | 228 | 心跳上报 |
| `ppt_performance-page_render-caton_info` | 2423 | **性能卡顿埋点（应过滤）** |

> ⚠️ **过滤规则**：CSV 5000 行中 2423 行是 `ppt_performance-page_render-caton_info`（卡顿性能埋点），与用户行为无关，**必须过滤**。建议过滤 `业务=ppt_performance` 整个业务。

**待补埋点事件**（v1 文档提及但 v3 数据中未发现，**确认不补埋点**）：

| 业务类型 | 说明 | 处理方式 |
|----------|------|---------|
| `doc_ai-version-switch_preview` | 切换版本预览 | ❌ CSV 中不存在，**本方案不追踪版本切换行为** |
| `doc_ai-version-rollback_click` | 回退版本 | ❌ CSV 中不存在，**只能从编辑记录 `IsRevert=true` 识别回退**（本 case 未触发） |

---

## 第二部分：流程A — 编辑历程还原

### A1. 读懂机器日志（重放mutation，维护虚拟快照）

**目标**：从第一行开始，逐条重放所有编辑操作，维护一个"当前幻灯片长什么样"的虚拟快照。

**Slide 虚拟快照结构**（页面树 + 形状树）：

> ⚠️ **page_index ↔ pageId 映射是动态的**——必须按 Version 顺序重放维护，每次遇到 `Type_add_page`/`Type_remove_page`/`Type_move_page` 都要更新映射。AI 用 `page_index`（页码序号），编辑记录用 `pageId`，**不能从初始化记录静态读取映射**，因为后续增删移操作会改变 index 顺序。验证：trace 9 AI 调用 `page_index=12, shape_id=f48db3cd`，重放到 V1984 时 `page_index=12 → pageId=b9610041`，与编辑记录 V1984 的 `pageId=b9610041` 完全匹配。

```
slideSnapshot = {
    "pageId_to_index": {                  # pageId ↔ page_index 双向映射
        "838af6f6": 0,
        "57b0a518": 1,
        ...
    },
    "page_index_to_id": {
        0: "838af6f6",
        1: "57b0a518",
        ...
    },
    "pages": {
        "838af6f6": {                      # pageId
            "layoutId": "000092",
            "shapes": {
                "b9a1b90d": {              # shapeId
                    "type": "picture",     # SHAPE_TYPE_PICTURE 等
                    "name": "Picture 1",   # 形状名称
                    "parentId": "7f21803d",
                    "index": 0,
                    "text": "",
                    "textProperties": {},
                    # 形状属性（spPr 提炼后的扁平结构）
                    "prstGeom": "STShapeType_rect",
                    "fill_type": "solid",
                    "fill_color": "222328",
                    "fill_alpha": 100,       # 0~100 百分比
                    "border_color": "5C5C5C",
                    "border_width_pt": 1,
                    "border_dash": "solid",
                    "font_name": "微软雅黑",
                    "font_size": 16,
                    "font_color": "FFFFFF",
                    # 位置和尺寸
                    "bounds": {"x": 552.79, "y": 79.43, "w": 327.14, "h": 381.13},
                    # 图片资源
                    "image_embed": "rel:01ugsw6g",
                    "image_url": "",        # 来自 update_resource_map
                }
            }
        }
    },
    "resource_map": {                       # 资源ID → URL
        "rel:01ugsw6g": "https://docimg2.docs.qq.com/image/..."
    },
    "format_changes": [],                   # 修改属性时的旧值记录
    "deleted_shapes": []                    # 删除形状前的快照
}
```

**重放逻辑（含记录旧值）**：

每个 mutation 对快照做一件事。**修改属性前先记下旧属性，删除形状前先记下形状信息**——这样才能做修改前后对比。

```
A 类：页面级
─────────────────────────────────────────────
Type_add_page:  ⭐ 会改变 page_index → pageId 映射
    1. 在 pageId_to_index / page_index_to_id 添加映射
       (插入到 index 位置，原有 index >= 此值的页面 index 全部 +1)
    2. 在 pages[pageId] 下创建空 shapes 字典

Type_remove_page:  ⭐ 会改变 page_index → pageId 映射
    1. 记下 pages[pageId] 完整快照到 deleted_shapes
    2. 从 pageId_to_index / page_index_to_id 删除
       (后续 index > 此值的页面 index 全部 -1)
    3. 删除 pages[pageId]

Type_move_page:  ⭐ 会改变 page_index → pageId 映射
    1. 更新 pageId_to_index / page_index_to_id 映射
       (从 srcIndex 移到 destIndex，中间页面 index 顺移)
    2. （pages[pageId] 内容不变）

Type_set_page_properties:
    1. 更新 pages[pageId].layoutId 等属性

B 类：形状级
─────────────────────────────────────────────
Type_add_shape:
    1. 在 pages[pageId].shapes 下挂新叶子
    2. 填入 type, parentId, index, shapeType 等初始属性

Type_remove_shape:  ⭐ 删除操作，必须先备份
    1. 先记下 pages[pageId].shapes[shapeId] 完整内容到 deleted_shapes
    2. 从 pages[pageId].shapes 删除该 shapeId

Type_set_shape_properties:  ⭐ 最复杂，见下文「shapeDelta 解析」
    1. 先看一眼当前 shape 属性
    2. 把旧属性记进 format_changes: {page, shape, field, old, new}
    3. 解析 shapeDelta，按字段路径更新新属性

Type_transform_shape:
    1. 先记下旧 bounds
    2. 更新 xfrmDelta.off(x/y) 和 ext(cx/cy)
       ⚠️ 单位是 EMU（English Metric Unit），1 EMU = 1/914400 英寸
       通常 cx/cy 数值很大（如 9144000 = 10英寸）

Type_move_shape:
    1. 更新 shape 的 parentId 和 index
    2. shape 内容不变

Type_group:
    1. 在 pages[pageId].shapes 下添加 groupShapeId 作为新形状
    2. groupShape.type = "group", shapeIds = [...]
    3. 子形状的 parentId 改为 groupShapeId

Type_ungroup:
    1. 解除 groupShapeId 的 parentId 关系
    2. 删除 groupShapeId
    3. 子形状 parentId 改回 group 的 parentId

C 类：文本
─────────────────────────────────────────────
Type_set_text_data:
    1. 先记下旧 text
    2. 更新为新 text（可能含 \u000b 垂直换行符，等价于 \n）
    3. 更新 textProperties

Type_set_text_body_properties:
    1. 更新 textBodyProperties（边距 lIns/tIns/rIns/bIns、对齐 anchor 等）

D 类：表格（如启用）
─────────────────────────────────────────────
Type_set_table_cell_properties:
    1. 在 shape 上维护 table 结构 {rows, cols, cells}
    2. 按 range 更新单元格属性

（其他表格 mutation 类似，维护 shape.table 结构）

E 类：动画（如启用）
─────────────────────────────────────────────
Type_add_animation / Type_remove_animation / Type_set_animation_properties:
    1. 在 pages[pageId].shapes[shapeId].animations 上维护动画列表

F 类：资源
─────────────────────────────────────────────
Type_update_resource_map:  ⭐ 必须处理
    1. 在 resource_map[id] = imageDescriptor
    2. 这样后续 shape.image_embed 可以查到 URL
```

**shapeDelta 解析规则（Type_set_shape_properties 核心）**：

> ⚠️ shapeDelta 是嵌套极深的对象，字段名带 `_i`/`_list_op` 后缀有特殊语义。

**特殊后缀语义**：

| 后缀 | 含义 | 处理方式 |
|------|------|---------|
| `_i` | **remove 标记** | `xxx_i: true` → 该属性被移除（从快照删除） |
| `_list_op` | **数组操作类型** | `xxx_list_op: {opType: "Set"}` → 数组整体替换 |

**shapeDelta 字段路径 → 快照字段映射**：

| shapeDelta 路径 | 快照字段 | 单位换算 |
|----------------|---------|---------|
| `spPr.solidFill.egColorChoice.srgbClr.val` | `fill_color` | 直接字符串（如 "5C5C5C"） |
| `spPr.solidFill.egColorChoice.srgbClr.egColorTransform[i].alpha.val` | `fill_alpha` | **val/1000 = 百分比**（100000→100%） |
| `spPr.solidFill.egColorChoice.schemeClr.val` | `fill_color_scheme` | "STSchemeColorVal_accent1" 等 |
| `spPr.ln.w` | `border_width_pt` | EMU/12700 = pt（12700 EMU = 1pt） |
| `spPr.ln.egLineFillProperties.solidFill.egColorChoice.srgbClr.val` | `border_color` | 直接字符串 |
| `spPr.prstGeom.prst` | `prstGeom` | "STShapeType_rect" 等 |
| `nvPr.name` | `name` | 直接字符串（如 "Picture 1"） |
| `picture.blipFill.blip.alphaModFix[0].amt` | `image_alpha`（图片专用） | amt/1000 = 百分比（**注意：amt 是不透明度，不是透明度**） |
| `picture.blipFill.blip.embed` | `image_embed` | "rel:xxx"，查 resource_map |
| `style.fillRef.idx` | `style_fillRef_idx` | int |

**清洗后的输出**：走完重放，代码手上有了两套干净的数据：

| 数据 | 内容 |
|------|------|
| 数据A — 编辑操作清单 | 每个版本做了什么操作（版本/页码/形状/操作类型/内容/旧值→新值） |
| 数据B — 虚拟快照 | `{pageId → {shapeId → {属性}}}` + `format_changes` + `deleted_shapes` + `resource_map` |

### A2. 指纹比对（人机判定）

**核心逻辑**：拿AI工具调用的参数，去编辑操作清单里找匹配的操作。对上了就是AI干的，对不上就是人干的。

> ⚠️ **AI调用工具返回success ≠ AI真正执行了。** 工具返回success只是API层面没报错，但文档可能因为版本冲突、权限问题等原因实际没被修改。**唯一的标准：编辑记录里有没有对应的操作。**

**AI 参数 ↔ 编辑记录字段换算**：

| AI 参数（TOOL input.params） | 编辑记录字段路径 | 换算公式 |
|----------------------------|----------------|---------|
| `page_index` | `pageId` | 查 `page_index_to_id` 映射 |
| `shape_id` | `shapeId` | 直接相等（字符串） |
| `fill_alpha`（0~100） | `shapeDelta.spPr.solidFill.egColorChoice.srgbClr.egColorTransform[i].alpha.val`（千分位） | `val = (100 - fill_alpha) * 1000` |
| `fill_color`（如 "5C5C5C"） | `spPr.solidFill.egColorChoice.srgbClr.val` | 直接相等 |
| `border_color` | `spPr.ln.egLineFillProperties.solidFill.egColorChoice.srgbClr.val` | 直接相等 |

> ⚠️ **fill_alpha 换算**：AI 参数 `fill_alpha=20`（20%透明度） → 编辑记录 `alpha.val = (100-20) * 1000 = 80000`。**注意语义反**：AI 的 fill_alpha 是"透明度"（20=20%透明），编辑记录的 alpha 是"不透明度"（80000=80%不透明）。

**指纹比对算法**：

```
对每个 trace 的每个 TOOL 调用：
  1. 只处理 toolName = slide_set_shape_properties（只读工具 slide_get_page_info 不参与）
  2. 提取 AI 参数：page_index, shape_id, fill_alpha, fill_color 等
  3. page_index → pageId（查 trace.timestamp 时间点的 page_index_to_id 映射）
     ⚠️ 必须用 trace 时间点的映射状态，不是当前状态
  4. 在该 trace 的时间窗口内（[trace.timestamp, trace.timestamp + latency + 60s]）
     找编辑记录中：
       - pageId 匹配
       - shapeId 匹配
       - mutation type = Type_set_shape_properties
       - shapeDelta 里有对应字段（fill_alpha/fill_color 等）的修改
       - 修改后的值 = AI 参数换算后的值（如 fill_alpha=70 → alpha.val=30000）
  5. 找到匹配 → 标记为 ✅ AI·已执行
  6. 没找到 → 标记为 ⚠️ AI·未生效
```

**真实数据验证**（trace 9 ↔ V1984）：

| 维度 | AI 工具调用 | 编辑记录 V1984 | 匹配 |
|------|------------|---------------|------|
| shape_id | `f48db3cd` | `shapeId=f48db3cd` | ✅ 直接相等 |
| page_index→pageId | `page_index=12` | `pageId=b9610041` | ✅ 动态映射匹配（V1984 时 index=12 → b9610041） |
| fill_alpha | `fill_alpha=70` | `alpha.val=30000` | ✅ 换算 `(100-70)*1000=30000` 完全匹配 |
| 时间窗口 | trace.ts=14:10:38 | V1984 Time=14:10:48 | ✅ +10s（在 60s 容差内） |

**四种结果**：

| 结果 | 判断标准 | 标签 |
|------|---------|------|
| ✅ AI真正执行了 | AI工具调用声称的操作，在编辑记录里找到了匹配（pageId+shapeId+属性匹配） | `AI·已执行` |
| ⚠️ AI调用成功但未生效 | AI有工具调用记录且 `agentgateway.tool_status=completed`，但编辑记录里找不到匹配 | `AI·未生效` |
| ⚠️ AI被取消 | trace 的 SPAN observation `agentgateway.status=context_canceled`，且没有 TOOL observation | `AI·被取消` |
| ❌ AI没调工具 | observations里只有 SPAN + GENERATION，没有 TOOL；或 trace.output 显示 AI 拒绝（如"超出了我的能力范围"） | 不参与比对，但仍记录在对话节点 |

> **v1 错误修正**：v1 文档说"AI调用工具返回success但未生效"，但示例里 AI 调用4 是返回了 error 被判为未生效，自相矛盾。v3 明确：**未生效的判定标准是"编辑记录里找不到匹配"**，跟 tool_status 是 completed 还是 error 无关。tool_status=error 只是辅助信息。

**真实数据示例**：

```
trace 9 (timestamp: 2026-06-30T14:10:38 UTC):
  AI工具调用1: slide_set_shape_properties(page_index=12, shape_id=f48db3cd, fill_alpha=70)
    → 重放到 V1984 时 page_index=12 → pageId=b9610041
    → 在 [14:10:38, 14:10:38 + latency + 60s] 内找编辑记录
    → V1984 (Time=14:10:48, +10s): pageId=b9610041, shapeId=f48db3cd, alpha.val=30000
    → 换算验证: (100-70)*1000 = 30000 ✅
    → 找到 → ✅ AI·已执行

  AI工具调用2: slide_get_page_info(page_index=12)
    → 只读操作，不参与指纹比对

  → 最终：trace 9 标记为 ✅ AI·已执行 (修改 f48db3cd 透明度至 70%)
```

### A3. 按 Version 排序

**核心原则**：版本号即物理时序，直接按 Version 字段排，不需要任何额外逻辑。

经实际数据验证，版本号从头到尾走下来：创建永远在删除之前，修改永远在创建之后。

### A4. 代码预处理（三步）

排序之后的操作清单还不能直接喂AI，需要代码做三步预处理。

#### 第一步：去噪音 — 翻译字段

把每条 mutation 的技术格式翻译成一行的结构化事实描述，扔掉所有技术字段名。

**Slide 的 mutation 翻译表**（含 v3 新增的 22 种）：

| 原始 mutation | 翻译后 |
|---------------|--------|
| `Type_add_page(pageId="d6e92b62", index=2)` | `新增页面 | 第3页 | d6e92b62` |
| `Type_remove_page(pageId="d6e92b62")` | `删除页面 | 第3页 | d6e92b62` |
| `Type_move_page(srcIndex=2, destIndex=3)` | `移动页面 | 第3页→第4页 | d6e92b62` |
| `Type_add_shape(pageId="838af6f6", shapeId="b9a1b90d", shapeType="SHAPE_TYPE_PICTURE")` | `第3页 | 添加形状 | b9a1b90d | 图片` |
| `Type_remove_shape(pageId="00000b", shapeId="000214")` | `第3页 | 删除形状 | 000214 | [原形状类型]` |
| `Type_set_shape_properties(pageId="9badb669", shapeId="48fd6ee6", fill_alpha: 100→20)` | `第3页 | 修改属性 | 48fd6ee6 | 透明度 0→20%` |
| `Type_set_text_data(pageId="6df1082a", shapeId="69280d7e", text="武汉三日游攻略")` | `第1页 | 修改文字 | 69280d7e | "武汉三日游攻略"` |
| `Type_transform_shape(pageId="6df1082a", shapeId="69280d7e", ext: cx=1643380)` | `第1页 | 调整大小 | 69280d7e | 宽度→1.79英寸` |
| `Type_move_shape(srcParentId=X, destParentId=Y)` | `第N页 | 移动形状层级 | shapeId` |
| `Type_group(pageId="1c06e778", groupShapeId="2ba1eb1", shapeIds=["5b8a2b96", "df490c0b"])` | `第N页 | 形状分组 | 新组2ba1eb1 含2个子形状` |
| `Type_ungroup(pageId="1c125a6c", groupShapeId="51632e13", shapeIds=[3个])` | `第N页 | 取消分组 | 51632e13 含3个子形状` |
| `Type_set_table_cell_properties(pageId, shapeId, range)` | `第N页 | 改表格单元格 | shapeId | [行X, 列Y]` |
| `Type_merge_table_cells(range={startColIndex:9, rowSpan:6})` | `第N页 | 合并单元格 | shapeId | 起(行,列9) 跨6行1列` |
| `Type_add_animation(pageId, shapeId, triggerId)` | `第N页 | 添加动画 | shapeId` |

每条事实只保留核心信息：**在哪页、哪个形状、做了什么、内容是什么**。

#### 第二步：补上下文 — 挂附加信息

| 操作来源 | 补充信息 |
|----------|---------|
| 人工 | 操作者（来自mutation的Author字段，需查用户表换算成姓名） |
| AI·已执行 | 用户指令（来自 trace.input.last_text，剥离 `<selection_payload>`）、AI动作链（来自 observations 的 TOOL 调用序列）、执行状态 ✅、Trace ID |
| AI·未生效 | 用户指令、AI动作链、执行状态 ⚠️、Trace ID |
| AI·被取消 | 用户指令、执行状态 ⚠️ 被取消、Trace ID（无动作链） |
| AI·没调工具 | 用户指令、AI回复文本（来自 trace.output.text）、Trace ID |

#### 第三步：结构化输出 — 统一格式

代码不做合并、不概括、不注记——原样输出每一条原子事实。

**格式模板**：

```
[序号] | [来源] | [版本] | slide | [操作类型] | [页码] | [形状ID] | [内容]
       | [补充信息: 用户指令 / AI动作链 / 执行状态]
```

**幻灯片通道输出示例**（基于真实数据）：

```
V1  | 人工 | V6 | slide | 修改形状文字 | 第0页 | 0001b3 | "7月3日（周五）宣讲..."
V2  | 人工 | V10 | slide | 添加形状 | 第3页 | 5a40c176 | 图片
V3  | 人工 | V12 | slide | 移动页面 | 第3页→第4页 | 91eb78a

V4  | AI·已执行 | 2026-06-30T22:14:30 | slide | 修改形状属性
     | 用户指令: 全change to twenty percent transparentChange to 20% transparent.
     | AI动作链: slide_set_shape_properties(page_index=12, shape_id=f48db3cd, fill_alpha=20)
     | 执行状态: ✅ 已执行 (alpha.val: ?→80000)

V5  | AI·被取消 | 2026-06-30T22:11:13 | slide | (无操作)
     | 用户指令: change
     | 执行状态: ⚠️ 被取消 (用户中断)

V6  | AI·没调工具 | 2026-07-01T10:35:42 | slide | (AI拒绝操作)
     | 用户指令: <selection_payload>{"text":"Slide 42 · [Picture]"}</selection_payload>\n帮我抠图，第42页穿蓝色衣服的小男孩
     | AI回复: 我理解您想对第42页穿蓝色衣服的小男孩进行抠图...但这个操作超出了我的能力范围...
     | 执行状态: ❌ AI拒绝
```

---

## 第三部分：流程B — 前端埋点还原

### 数据前提

> ⚠️ 本方案假设：**每次拿到的 CSV + Langfuse + 编辑记录数据，已经限定为同一用户、同一文档**（数据接入层已过滤）。因此本流程**不处理用户关联和文档关联**，只处理"把 CSV 里的埋点按 AI 对话轮次分组"。

### 核心难点

| 难点 | 说明 |
|------|------|
| **时区不一致** | Langfuse是UTC，前端埋点是北京时间UTC+8 |
| **时间不对齐** | 前端上报时间有延迟，客户端时间可能被用户调整 |
| **无精确关联键** | ⚠️ **CSV 没有 ver11（traceId）字段**，只能靠时间戳窗口匹配 |

### 匹配策略（v3：纯时间戳匹配，三步走）

> ⚠️ **v3 关键修正**：v1 文档的 B1-B6 章节基于"ver11=traceId 精确匹配"，但真实数据 CSV 没有这个字段。v3 简化为三步走：

```
步骤1: CSV 内部过滤 → 取出 send_click + model_reply 事件
步骤2: 三方配对（send_click ↔ model_reply ↔ Langfuse trace）
步骤3: 建精确窗口 + 转译 + 归属其他埋点
```

### B1. CSV 内部过滤

**过滤规则**：
1. 忽略性能/心跳埋点（见 §1.3 忽略列表）
2. 取出所有 `业务类型 = doc_ai-task_chat-send_click` 和 `doc_ai-task_chat-model_reply` 事件
3. 按时间排序

**真实数据示例**（本 case）：过滤后剩 17 条事件（8 send_click + 9 model_reply），按时间排序。

### B2. 三方配对（send_click ↔ model_reply ↔ Langfuse trace）

**配对规则**：

```
Step 1: CSV 内部配对 send_click → model_reply
  按时间排序后，对每个 send_click：
    找之后 5 分钟内的第一个 model_reply
    delta = model_reply.time - send_click.time
    若 0 < delta < 300s，配对成功
    否则 send_click 未配对（异常：AI 没回复或回复丢失）

Step 2: 配对结果 → Langfuse trace 匹配
  Langfuse trace.timestamp（UTC）→ 转北京时间（+8h）
  对每对 (send_click_time, model_reply_time)：
    找 Langfuse trace.timestamp 最接近 send_click_time 的那条
    delta = trace.timestamp_BJ - send_click_time
    若 |delta| < 60s（容差），匹配成功
    否则视为未匹配（异常）

Step 3: 处理未配对的 model_reply（孤儿回复）
  真实数据中 model_reply 可能比 send_click 多（如本 case 9:8）
  未配对的 model_reply 单独成"孤儿回复节点"：
    - 尝试与最近的 Langfuse trace 匹配（时间戳 ±60s 容差）
    - 匹配成功 → 建窗口 [trace.timestamp - 5min, model_reply.time + 10min]
    - 匹配失败 → 标记为"无关联 AI 回复"，不进入对话上下文视图
```

**真实数据验证**（本 case）：

| send_click (北京) | model_reply (北京) | delta | Langfuse trace (北京) | trace-send delta |
|-------------------|-------------------|-------|----------------------|------------------|
| 22:10:33 | 22:10:55 | 22s | 22:10:38 | -5s ✅ |
| 22:11:03 | 22:11:06 | 3s | 22:11:13 | -1s ✅（孤儿被吸收） |
| 22:11:13 | 22:11:17 | 4s | 22:11:13 | -1s ✅ |
| 22:11:51 | 22:12:03 | 12s | 22:11:55 | -5s ✅ |
| 22:12:14 | 22:12:24 | 10s | 22:12:18 | -5s ✅ |
| 22:12:38 | 22:12:50 | 12s | 22:12:42 | -5s ✅ |
| 22:14:01 | 22:14:13 | 12s | 22:14:06 | -6s ✅ |
| 22:14:26 | 22:14:37 | 11s | 22:14:30 | -5s ✅ |

> **结论**：8 对配对成功，中位数 trace-send delta = -5 秒（trace.timestamp 通常比 send_click 早 1-6 秒，合理：用户点击→前端发请求→后端记录 trace.timestamp）。1 个 model_reply（22:10:23 那条）是孤儿回复，单独处理。

### B3. 建精确窗口 + 转译 + 归属

**精确窗口**（用于 B3 归属，决定埋点事件归属哪轮对话）：

```
最终窗口: [send_click - 10min, model_reply + 10min]
  - send_click ≈ trace.time（用户发问时间 ≈ Langfuse请求时间）
  - model_reply = trace.time + AI处理耗时（通常 3~22s）

精确窗口的产品含义：
  [send_click - 10min] ─── 提问前操作（上下文：用户在提问前做了什么）
         │
    send_click ──────── 用户发问
         │
    model_reply ─────── AI回复完成（对话过程）
         │
  [model_reply + 10min] ── 回复后操作（反应：用户得到回复后做了什么）
```

> ⚠️ **精确窗口 ≠ 并发区域窗口**。这是两个不同的概念：
> - **精确窗口**（本节，±10min）：用于 B3 归属，决定某条埋点事件属于哪轮 AI 对话。范围大（10分钟），因为要捕捉完整的"提问前上下文 + 回复后反应"。
> - **并发区域窗口**（前端 §4.4.3，±60s）：用于前端展示，标识"AI 操作前后 60 秒内的人工编辑"，强调并发关系。范围小（60秒），因为只关心跟 AI 操作"几乎同时"发生的人工编辑。
> - 两者不冲突：精确窗口是数据归属逻辑，并发区域是前端展示逻辑。

**窗口重叠处理**：两轮对话间隔很短时，精确窗口会重叠。

处理原则：**捞一次，归属一轮**

| 层级 | 处理方式 |
|------|---------|
| 取数去重 | 用 EXISTS 取窗口并集，同一条埋点只取一次，不重复产生节点 |
| 归属唯一 | 重叠区内的事件，`related_trace_id` 归属到时间最近的 model_reply 对应的 trace |

**转译查表**（3级降级）：

> ⚠️ v1 文档的 ver5_type 判断在 v3 中不适用（CSV 没有 ver5 字段）。v3 简化为基于 busi_code 翻译。

| 优先级 | 条件 | 结果 | match_level | 看板标记 |
|--------|------|------|-------------|----------|
| 1 | `busi_code` 精确命中 | 返回完整翻译 | `exact` | 🟢 |
| 2 | `busi_code` 未命中 | **直接忽略该埋点**，不纳入行为历程 | — | — |

**核心 busi_code 翻译表**（需持续维护）：

| busi_code | 中文行为 | category |
|-----------|---------|----------|
| `doc_ai-task_chat-send_click` | 发送AI对话消息 | ai_chat |
| `doc_ai-task_chat-model_reply` | AI回复完成 | ai_chat |
| `doc_ai-sidebar-close_click` | 关闭AI侧边栏 | ai_chat |
| `doc_ppt-pc_obj-clk_edit` | 点击编辑对象 | object_edit |
| `doc_ppt-pc_obj-clk-img` | 点击图片对象 | object_edit |
| `doc_ppt-pc_edit_format-pop_up` | 弹出格式编辑面板 | format_edit |
| `doc_ppt-pc_edit_format-pic_pop_up` | 弹出图片格式面板 | format_edit |
| `doc_ppt-pc_edit_format-shape_pop_up` | 弹出形状格式面板 | format_edit |
| `doc_ppt-pc_edit_format-font_size` | 修改字号 | format_edit |
| `doc_ppt-pc_edit_format-font_bold` | 切换加粗 | format_edit |
| `doc_ppt-pc_obj-img_move` | 移动图片 | object_edit |
| `doc_ppt-pc_obj-img_size` | 调整图片大小 | object_edit |
| `doc_ppt-pc_obj-img_cut` | 裁剪图片 | object_edit |
| `doc_ppt-pc_obj-shape_move` | 移动形状 | object_edit |
| `doc_ppt-pc_obj-edit_size` | 调整形状大小 | object_edit |
| `doc_ppt-pc_obj-reduce` | 缩小对象 | object_edit |
| `doc_ppt-copy_paste-common_copy` | 复制 | object_edit |
| `doc_ppt-paste_special-shape_exposure` | 形状特殊粘贴曝光 | object_edit |
| `doc_ppt-master-view` | 进入母版视图 | page_op |
| `doc_ppt-text_format-bold` | 文本加粗 | text_edit |
| `doc_ppt-text_format-colour` | 修改文本颜色 | text_edit |
| `doc_ppt-text_format-size` | 修改字号 | text_edit |
| `doc_ppt-toolbar-fill_color` | 修改填充颜色 | format_edit |
| `doc_ppt-toolbar-font_color` | 修改字体颜色 | format_edit |
| `doc_ppt-toolbar-undo` | 撤销 | object_edit |
| `doc_ppt-toolbar-insert-pictures` | 插入图片 | object_edit |
| `doc_ppt-insert_slide_entry-click` | 点击插入幻灯片入口 | page_op |
| `doc_ppt_ai-page_beauty-veiw` | 查看AI美化页面 | ai_chat |
| `doc_menubar-title-modify` | 修改标题 | text_edit |
| `doc_editor-detailpage_toolbar-click` | 点击工具栏 | navigation |
| `quality_slide-player-player_switch` | 切换播放器 | navigation |

**category 分类规则**（按 busi_code 前缀映射）：

| 前缀模式 | category | 含义 |
|---------|----------|------|
| `doc_ai-task_chat-*` / `doc_ai-sidebar-*` / `doc_ppt_ai-*` | `ai_chat` | AI对话行为 |
| `doc_ppt-pc_obj-*` / `doc_ppt-copy_paste-*` | `object_edit` | 对象操作（点击/移动/缩放/复制） |
| `doc_ppt-pc_edit_format-*` / `doc_ppt-toolbar-*-color` / `doc_ppt-toolbar-fill_*` | `format_edit` | 格式编辑 |
| `doc_ppt-text_format-*` / `doc_menubar-title-*` | `text_edit` | 文本格式 |
| `doc_ppt-master-*` / `doc_ppt-insert_slide_*` | `page_op` | 页面级操作 |
| `doc_editor-*` / `quality_slide-*` | `navigation` | 导航/播放 |

> ⚠️ 未命中上述规则的 busi_code **直接忽略**（不纳入行为历程，不产生节点），因此不存在 `other` 分类。与后端 §3.2.2 B1 过滤逻辑一致。

**忽略列表**（性能/心跳埋点，不纳入行为历程）：

| busi_code | 原因 |
|-----------|------|
| `ppt_performance-page_render-caton_info` | 卡顿性能埋点（占 48% 数据量） |
| `doc_core-heart_beat-report` | 心跳上报 |
| `ppt_performance-*` | 性能埋点 |
| `quality_slide-pc_play-anim_*` | 播放性能 |

**3级归属（related_trace_id）**：

> 回答"每个事件属于哪轮AI对话"，按**可靠性**分3级：

| 优先级 | 事件类型 | 归属方式 | 可靠性 |
|--------|---------|----------|--------|
| 1 | `model_reply` | 自身已与 trace 配对（B2 步骤） | 高（时间戳匹配 ±60s） |
| 2 | `send_click` | 自身已与 trace 配对（B2 步骤） | 高（时间戳匹配 ±60s） |
| 3 | 其他事件（滚动/点击等） | 时间就近最近的 model_reply 对应的 trace_id | 中（启发式） |

**重叠区事件归属示例**：

| 事件 | 时间 | 距reply1(14:33) | 距reply2(14:36) | 归属 |
|------|------|-----------------|-----------------|------|
| 滚动文档 | 14:28 | 5min | 8min | 对话1 |
| send_click1 | 14:32 | — | — | 对话1（B2配对） |
| model_reply1 | 14:33 | 0 | 3min | 对话1（B2配对） |
| 切换版本 | 14:34 | 1min | 2min | 对话1（时间就近） |
| send_click2 | 14:35 | — | — | 对话2（B2配对） |
| model_reply2 | 14:36 | 3min | 0 | 对话2（B2配对） |
| 查看结果 | 14:40 | 7min | 4min | 对话2（时间就近） |

> **关键**：4个锚点事件（2个send_click + 2个model_reply）通过 B2 步骤已和 trace 配对，是高可靠归属。只有中间的普通操作事件靠时间就近，会有一些模糊，但这是可接受的。

---

## 第四部分：合并输出（统一时间轴）

### 4.1 时区统一

将三类数据统一到UTC毫秒时间戳：

| 数据源 | 时间字段 | 原始时区 | 转换方式 |
|--------|----------|----------|----------|
| 编辑记录 | `Time` | UTC | 直接使用（已是Unix ms） |
| Langfuse | `timestamp` / `startTime` / `endTime` | UTC | ISO 8601 → Unix ms |
| 前端埋点 | `事件发生时间` | **UTC+8** | 减8小时 → UTC ms（解析 `YYYY-MM-DD HH:MM:SS:MMM` 格式） |

### 4.2 来源标签体系

区分两个维度：**谁干的**（操作来源）和**数据从哪来的**（数据源）。

**操作来源**（针对编辑记录）：

| 标签 | 说明 | 判定依据 |
|------|------|----------|
| `人工` | 人工操作 | 编辑记录未匹配到AI工具调用 |
| `AI·已执行` | AI真正执行了 | 编辑记录指纹比对匹配到AI工具调用 |
| `AI·未生效` | AI调用了但没生效 | AI有工具调用且 `tool_status=completed`，但编辑记录里找不到匹配 |
| `AI·被取消` | AI请求被中断 | trace SPAN `agentgateway.status=context_canceled` |
| `AI·没调工具` | AI未调用工具 | observations 里没有 TOOL，或 AI 在 output 中拒绝 |

**数据源**（针对节点类型）：

| 标签 | 说明 |
|------|------|
| `edit` | 编辑记录节点 |
| `langfuse` | Langfuse AI对话节点 |
| `tracking` | 前端埋点节点 |

### 4.3 合并输出

**时间顺序重要规则**（v3 修正）：

> ⚠️ 编辑记录 `Time` 是**文档 commit 时间**（mutation 应用到文档的时刻），**比 AI trace.timestamp 晚 16~42 秒**（AI 处理 + 工具调用 + 文档版本提交延迟）。**不是**比 trace.timestamp 早！

埋点节点 + Langfuse节点 + 编辑记录节点各自独立行，按时间排序，通过 `related_trace_id` 关联：

```
[前端] 22:10:33  发送对话消息                              related: trace-1 (B2配对)
[LF]   22:10:38  AI对话第2轮                              trace: 1
                  input: "第13页长方形紫色块"
                  output: "好的，我来调整..."
[编辑] 22:11:14  第13页形状f48db3cd 修改属性              来源: AI·已执行  trace: 1
                  fill_alpha: 0→20%
[前端] 22:10:55  AI回复完成                               trace: 1 (B2配对)
[前端] 22:11:03  发送对话消息                              related: trace-2 (B2配对)
```

> **关键**：埋点节点和 langfuse 节点各自独立，不把对话内容回填到埋点节点。通过 `related_trace_id` 关联：前端把同 trace 的 send_click + model_reply + langfuse 三行合并为一个"AI对话块"渲染。

### 4.4 交付表结构

#### behavior_journey_node（节点级，最细粒度）

| 字段名 | 类型 | 说明 |
|---|---|---|
| node_id | string | 节点ID（UUID） |
| journey_id | string | 归属历程ID（格式：`{uin}_{file_id}`，下划线连接） |
| uin | string | 文档创建者uin（来自 CSV 接收方uin / 编辑记录 Author） |
| uid | string | 用户唯一id（= Langfuse userId，int 字符串化） |
| event_time | bigint | 事件时间戳(ms, UTC) |
| source | string | `edit` / `langfuse` / `tracking` |
| operation_source | string | `人工` / `AI·已执行` / `AI·未生效` / `AI·被取消` / `AI·没调工具`（编辑记录节点 + langfuse 节点都有值，埋点节点为空） |
| busi_code | string | 事件识别码（仅埋点节点有值） |
| behavior | string | 中文行为描述(转译) |
| category | string | 行为分类（`ai_chat` / `object_edit` / `format_edit` / `text_edit` / `page_op` / `navigation`，6 类，未命中的忽略不产生节点） |
| match_level | string | 翻译匹配级别(`exact` / `ignored` / `orphan`，`orphan` = 孤儿回复未配对到 trace) |
| trace_id | string | 自身trace_id（langfuse 节点 + 已配对的 send_click/model_reply 节点都有值） |
| session_id | string | AI对话会话id（**所有 related_trace_id 不为空的事件都继承对应 trace 的 session_id**） |
| related_trace_id | string | **归属的AI对话trace_id**（所有事件都有值，无关联时为空） |
| file_id | string | 文档id（短ID，如 `YuzAXwkJtSqz`） |
| file_type_cn | string | 文档类型中文（`幻灯片`） |
| ai_input | text | AI对话输入（仅langfuse节点） |
| ai_output | text | AI对话输出（仅langfuse节点） |
| tool_chain | json | **AI动作链**（仅langfuse节点）：`[{tool_name, params}]`，params只含关键参数（排除file_id，保留page_index/fill_alpha/text/color等）。前端动作链展示用 |
| page_index | int | **操作涉及的页码索引**（AI节点从TOOL的page_index提取，人工节点从mutation的pageId反查）。左侧页面导航栏用 |
| repeat_count | int | **重复提问次数**（同一 session_id 内连续提问语义相似的次数，后端做文本相似度判定，阈值待调优，建议 0.85）。v3.1 原"3秒"定义已废弃，改为语义判定 |
| action_group_id | string | **AI语义聚合的动作组ID**（UUID，AI 语义处理阶段回填，供前端按动作组展示） |

#### user_behavior_journey（历程级）

| 字段名 | 类型 | 说明 |
|---|---|---|
| journey_id | string | 历程ID(`{uin}_{file_id}`) |
| uin | string | 文档创建者uin |
| uid | string | 用户唯一id |
| file_id | string | 文档id |
| file_name | string | 文档名称 |
| session_count | int | 涉及的AI session数 |
| ai_interaction_count | int | AI交互总轮数（trace数） |
| node_count | int | 总节点数 |
| tracking_count | int | 埋点节点数 |
| langfuse_count | int | AI对话节点数 |
| edit_count | int | 编辑记录节点数 |
| ai_executed_count | int | AI已执行操作数 |
| ai_failed_count | int | AI未生效操作数 |
| ai_canceled_count | int | AI被取消次数 |
| ai_no_tool_count | int | AI没调工具次数（后端新增字段） |
| repeat_question_count | int | 重复提问总次数（后端新增字段，供前端 AI帮助度评分用） |
| translation_coverage | float | 翻译覆盖率(0~1) |
| session_list | json | 所有session的id+起止时间+轮数（`[{session_id, start_time, end_time, trace_count}]`） |

---

## 第五部分：AI语义处理

> 代码已经把操作排好序、打好标签、去掉噪音、补完上下文，输出了一份结构化的操作清单。接下来轮到AI做它擅长的事。

### 5.1 AI做什么

| 环节 | 做什么 | 输出 |
|------|--------|------|
| 语义聚合 | 判断哪些操作属于同一件事，把它们归到一个动作组 | 动作组列表 |
| 翻译成人话 | 给每个动作组写一句人类看得懂的描述 | 简洁的自然语言 |
| **重复提问检测** | 对同一 session 内连续的 `ai_input` 做语义相似度判定，标记用户反复问同一问题的次数 | `repeat_count` 字段 |

> **重复提问判定标准**：语义相同（非仅文本完全一致）。例如"把透明度改成70%"和"70% transparent"视为重复。具体相似度阈值待后端调优，前端只消费 `repeat_count` 结果。详见前端设计文档 §5.2。

### 5.2 完整系统提示词

```
你是一个编辑历程分析师。你的任务是将用户与 AI 协作编辑文档的原始操作记录，
整理成人类易读的编辑历程摘要。

## 你的输入

一份结构化操作清单。每一行描述一次操作。

人工操作的格式：
[序号] | 人工 | [版本] | slide | [操作类型] | [页码] | [形状ID] | [内容]

AI操作的格式：
[序号] | AI·已执行 | [时间] | slide | [操作类型]
     | 用户指令: [用户当时说了什么]
     | AI动作链: [AI实际调了哪些工具、做了什么。可能含多个工具，包括"先改后读"模式]
     | 执行状态: [✅ 已执行 / ⚠️ 未生效 / ⚠️ 被取消]

AI未生效操作的格式：
[序号] | AI·未生效 | [时间] | slide | [操作类型]
     | 用户指令: [用户当时说了什么]
     | AI动作链: [AI实际调了哪些工具、做了什么]
     | 执行状态: ⚠️ 未生效 ([原因])

AI被取消的格式：
[序号] | AI·被取消 | [时间] | slide | (无操作)
     | 用户指令: [用户当时说了什么]
     | 执行状态: ⚠️ 被取消 ([用户中断 / 超时 / 限额])

AI没调工具的格式：
[序号] | AI·没调工具 | [时间] | slide | (AI回复内容)
     | 用户指令: [用户当时说了什么]
     | AI回复: [AI说了什么]
     | 执行状态: ❌ AI拒绝操作

## 你的任务

1. 将操作聚合为语义动作组。连续、逻辑相关、属于同一意图的操作归为一组。
2. 为每个动作组写一句简洁的自然语言描述，说清楚谁做了什么、结果是什么。
   描述长度不做硬性限制，以说清楚为准，但要避免啰嗦。

## 聚合规则

1. 按照操作清单的原始顺序，不要重新排序。
2. 人工操作和 AI 操作不能合并到同一组。
3. 同一组内的操作应具有相同的意图。例如：
   - 连续修改同一形状的属性（改颜色、改透明度、改字体） → 合并为"调整格式"
   - AI 响应一次用户指令所做的所有工具调用 → 合并为一组
   - 人工连续修改文字 → 合并为"输入文字"
4. 如果一个操作的状态是 ⚠️ 未生效 或 ⚠️ 被取消，在描述中体现。
5. 如果一组操作中包含明显的试错过程（如AI调用失败→重试成功），
   在描述中用「（包含失败重试）」标注，不要逐条展开描述试错细节。
6. 本方案针对幻灯片（slide）通道，无需考虑 doc/sheet 通道。

## 输出格式

你需要输出一份动作组列表。每个动作组一行，格式如下：

[组序号] [来源标签] [描述]

其中：
- 来源标签：{用户} 或 {AI}
- 描述：一句简洁的自然语言，主谓宾完整，像一条新闻标题

不需要输出操作清单原文。
不需要解释你的聚合理由。
不需要输出任何其他内容。

## 输出示例

以下是一份输入和期望输出的对照，供你参考风格。

示例输入：
[1] | 人工 | V6 | slide | 修改形状文字 | 第0页 | 0001b3 | "7月3日（周五）宣讲..."
[2] | 人工 | V10 | slide | 添加形状 | 第3页 | 5a40c176 | 图片
[3] | AI·已执行 | 2026-06-30T22:14:30 | slide | 修改形状属性
     | 用户指令: 全change to twenty percent transparentChange to 20% transparent.
     | AI动作链: slide_set_shape_properties(page_index=12, shape_id=f48db3cd, fill_alpha=20)
     | 执行状态: ✅ 已执行
[4] | AI·已执行 | 2026-06-30T22:10:38 | slide | 修改形状属性
     | 用户指令: 第13页长方形紫色块
     | AI动作链: slide_set_shape_properties(page_index=12, shape_id=f48db3cd, fill_alpha=70) → slide_get_page_info(page_index=12)
     | 执行状态: ✅ 已执行 (含"先改后读"模式：改完后AI又读取了一次页面信息确认结果)
[5] | AI·被取消 | 2026-06-30T22:11:13 | slide | (无操作)
     | 用户指令: change
     | 执行状态: ⚠️ 被取消 (用户中断)
[6] | AI·没调工具 | 2026-07-01T10:35:42 | slide | (AI拒绝操作)
     | 用户指令: 帮我抠图，第42页穿蓝色衣服的小男孩
     | AI回复: 我理解您想对第42页穿蓝色衣服的小男孩进行抠图...但这个操作超出了我的能力范围...
     | 执行状态: ❌ AI拒绝操作

期望输出：
1 {用户} 编辑了封面文字内容，并在第3页添加了图片
2 {AI} 根据用户指令将第13页形状的透明度调整为20%
3 {AI} 用户发起的对话被取消（用户中断）
4 {AI} 用户请求对第42页穿蓝色衣服的小男孩抠图，AI因能力范围拒绝操作
```

**用户消息由代码动态拼入操作清单**：

```
以下是本次编辑会话的操作记录。请将其聚合为语义动作组。

{操作清单}
```

### 5.3 聚合输出示例（幻灯片通道）

```
1 {AI} 根据用户连续指令调整了多个形状的透明度（20%→25%→30%→80%→75%）
2 {AI} 用户请求对第42页穿蓝色衣服的小男孩抠图，AI因能力范围拒绝操作
3 {AI} 根据用户指令调整了第53页文字的行间距
```

### 5.4 翻译成人话的原则

**好的描述**：主谓宾完整，像一条新闻标题。说清楚谁做了什么，结果是什么。

**不好的描述**：
- "用户操作了幻灯片"（太笼统）
- "执行了V5的Type_set_shape_properties"（太技术化）

**三种来源的固定句式**：

| 来源 | 句式模板 |
|------|---------|
| 用户操作 | `{用户} [动作] [内容描述]` |
| AI操作（已执行） | `{AI} [根据指令] [做了什么] [结果]` |
| AI操作（未生效） | `{AI} 尝试 [做什么] 但未生效` |
| AI操作（被取消） | `{AI} 用户发起的对话被取消（[原因]）` |
| AI操作（没调工具） | `{AI} 用户请求 [做什么]，AI因 [原因] 拒绝操作` |

---

## 第六部分：前端展示

> **前端展示已独立成文档**：详见 `Slide操作还原_前端设计.md`。
>
> 本方案只负责**数据层**：清洗、合并、打标签、输出 `behavior_journey_node` 表。前端如何渲染卡片、布局侧栏、展示AI动作链等，均由前端设计文档定义。
>
> 本部分仅说明数据层为前端提供的支撑。

### 6.1 前端数据依赖

前端从 `behavior_journey_node` 读取以下核心字段渲染：

| 前端区域 | 依赖字段 | 数据层职责 |
|---------|---------|-----------|
| 时间线卡片排序 | `event_time` | 必须按 UTC ms 填充 |
| 卡片类型判断 | `source` / `operation_source` | 必须完整标注 5 种来源 |
| 人工卡片摘要 | `behavior` / `category` | 转译覆盖率达 78%+，未命中的标 `match_level=ignored` |
| AI卡片输入输出 | `ai_input` / `ai_output` | 从 trace.input.last_text 和 trace.output.text 提取 |
| **AI动作链** | `tool_chain`（新增字段） | 从 trace observations 提取 TOOL 列表，只保留关键参数 |
| 执行结果 | `operation_source` | 指纹比对 4 种结果 |
| 并发区域归属 | `related_trace_id` | 所有事件必须填充 |
| 页面导航 | `page_index`（新增字段） | AI节点从TOOL提取，人工节点从mutation反查 |
| 重复提问标记 | `repeat_count` | 后端做语义相似度判定 |
| 会话归组 | `session_id` | 从配对的 trace 继承 |

### 6.2 前端不依赖本方案的部分

以下由前端设计文档单独定义，本方案不约束：

- 卡片视觉样式（颜色、图标、布局）
- 展开/折叠交互逻辑
- AI帮助度评分计算（前端读 `user_behavior_journey` 自行算）
- 搜索功能（后端 API 职责，后续单独设计）
- "是否采纳"判断（**明确不做**，无法从行为数据准确推断）

---

## 第七部分：数据关联关系总图

```
┌─────────────────────────────────────────────────────────────────────┐
│                        完整行为历程                                  │
│                                                                     │
│  时间轴: event_time (统一为UTC ms)                                   │
│                                                                     │
│  ┌─── 编辑记录 ───┐  ┌── Langfuse ──┐  ┌── 前端埋点 ──┐           │
│  │                 │  │               │  │               │           │
│  │  Time(ms)      │  │  timestamp    │  │  事件发生时间  │           │
│  │  Author(int) ────── userId(int) ────── 接收方uin(int)│           │
│  │  = 同一字段    │  │  = 同一字段    │  │  = 同一字段    │           │
│  │                 │  │               │  │               │           │
│  │  mutation ─────│──│  TOOL.input ──│  │  (无 ver11)  │           │
│  │  (pageId,       │  │  (page_index, │  │  send_click   │           │
│  │   shapeId)      │  │   shape_id)   │  │  model_reply  │           │
│  │                 │  │               │  │               │           │
│  │  指纹比对 ◄─────┘  │  session.id   │  │  (无 sessionid)│          │
│  │  四种结果:       │  │               │  │               │           │
│  │  ✅已执行        │  │  status:      │  │  ↑             │           │
│  │  ⚠️未生效        │  │  success/     │  │  时间戳窗口    │           │
│  │  ⚠️被取消        │  │  canceled     │  │  匹配 trace    │           │
│  │  ❌没调工具      │  │               │  │  (±60s 容差)  │           │
│  └─────────────────┘  └───────────────┘  └───────────────┘           │
│         │                    │                   │                   │
│         └────────────────────┼───────────────────┘                   │
│                              ▼                                       │
│                    related_trace_id                                  │
│                    (标记属于哪轮对话)                                  │
│                                                                     │
│  操作来源: 人工 / AI·已执行 / AI·未生效 / AI·被取消 / AI·没调工具    │
│  数据源: edit / langfuse / tracking                                 │
└─────────────────────────────────────────────────────────────────────┘
```

---

## 附录：file_id 三种形态关系

> ⚠️ 本方案假设数据接入层已按同一文档过滤，**不依赖 file_id 做文档关联**。以下信息仅作参考。

| 形态 | 出现位置 | 示例 | 关系 |
|------|---------|------|------|
| **短 file_id** | Langfuse TOOL 调用 `params.file_id` | `YuzAXwkJtSqz` | 基础ID |
| **全 file_id** | 编辑记录文件名 | `300000000$YuzAXwkJtSqz` | `300000000$` 前缀（系统账号） + 短file_id |
| **长 file_id** | CSV 文档名称 | `93e07445ce8b...`（128位hex） | 跟短 file_id 的换算关系未明，**本方案不使用** |

**当前方案**：所有数据已限定为同一文档，无需做 file_id 关联。Langfuse 的 `params.file_id` 直接作为 `file_id` 字段写入交付表。

---

## 附录：核心字段映射表（Slide部分）

### 编辑记录字段

| 字段 | 说明 | 用于还原 |
|------|------|----------|
| `Version` | 版本号 | 排序（版本号即物理时序） |
| `Time` | Unix毫秒时间戳（UTC） | 时间轴定位 |
| `Author` | 作者用户ID（int） | 区分用户（= Langfuse userId） |
| `JSONRevision` | 核心内容 | 重放mutation |
| `IsRevert` / `RevertTo` | 回退信息 | 标注回退操作（本case未触发） |
| `CommitID` | 提交ID | 唯一标识 |

### mutation 字段（29 种，详见 §1.1）

### Shape 属性（虚拟快照维护字段）

| 字段 | 来源 | 说明 |
|------|------|------|
| `type` | addShape.shapeType | 形状类型 |
| `name` | shapeDelta.nvPr.name | 形状名称（如"Picture 1"） |
| `bounds.x/y/w/h` | transformShape.xfrmDelta.off/ext | 位置和尺寸（EMU） |
| `fill_type` | shapeDelta.spPr.solidFill/noFill | 填充类型 |
| `fill_color` | spPr.solidFill.egColorChoice.srgbClr.val | 填充颜色（hex） |
| `fill_alpha` | spPr.solidFill.egColorChoice.srgbClr.egColorTransform[i].alpha.val / 1000 | 填充透明度（0~100） |
| `border_color` | spPr.ln.egLineFillProperties.solidFill.egColorChoice.srgbClr.val | 边框颜色 |
| `border_width_pt` | spPr.ln.w / 12700 | 边框宽度（pt） |
| `font_name` | `textProperties[].paragraphProperties.defRPr.latin.typeface` 或 `textProperties[].runProperties[].latin.typeface` | 字体名称（西文 latin / 中文 ea，**已验证 V26 真实数据**：latin="Calibri"，ea="汉仪君黑-55W"） |
| `font_size` | `textProperties[].paragraphProperties.defRPr.sz` 或 `textProperties[].runProperties[].sz` | 字号（**千分位**：1800=18pt，3600=36pt，**已验证**） |
| `font_color` | `textProperties[].runProperties[].solidFill.egColorChoice.srgbClr.val` | 字体颜色 |
| `parent_id` | addShape.parentId | 父形状ID |
| `image_embed` | shapeDelta.picture.blipFill.blip.embed | 图片资源ID（查 resource_map） |

### Langfuse 字段

| 字段 | 说明 | 用于还原 |
|------|------|----------|
| `id`（trace） | trace ID | 唯一标识，related_trace_id |
| `timestamp` | trace 开始时间 | 时间轴定位 |
| `input.last_text` | 用户真实指令 | 补充上下文（用户指令） |
| `output.text` | AI回复文本 | 补充上下文（AI回复） |
| `sessionId` | 会话ID | 归组（视图②） |
| `userId` | 用户ID（= 编辑记录 Author） | 关联 |
| `latency` | 处理耗时（秒） | 时间窗口计算 |
| `observations[].type` | SPAN/TOOL/GENERATION/EVENT | 区分类型（仅TOOL参与比对） |
| `observations[].input.toolName` | 工具名 | 指纹比对 |
| `observations[].input.params` | 工具参数 | 指纹比对 |
| `observations[].metadata.attributes.agentgateway.status` | 请求状态（SPAN 上） | 判断被取消 |
| `observations[].metadata.attributes.agentgateway.tool_status` | 工具状态（TOOL 上） | 辅助判断 |

### 前端埋点字段

| 字段 | 说明 | 用于还原 |
|------|------|----------|
| `事件发生时间` | 事件时间（UTC+8，格式 `YYYY-MM-DD HH:MM:SS:MMM`） | 时间轴定位（需转UTC） |
| `业务类型` | 完整事件码 | 转译查表 |
| `操作方uin` | 当前操作者（32位hex） | 元数据（无法直接对应 Author） |
| `接收方uin` | 文档创建者uin（int，= 编辑记录 Author） | 用户关联 |

### 枚举值速查

**observation类型**：

| 值 | 是否参与还原 |
|----|-------------|
| `SPAN` | 仅取status（success / context_canceled）和时间 |
| `TOOL` | ✅ 核心数据 |
| `GENERATION` | ❌ 不参与 |
| `EVENT` | ❌ 不参与 |

**工具执行状态（agentgateway.tool_status）**：

| 值 | 含义 |
|----|------|
| `completed` | 已完成（API层面成功，不代表文档真改了） |
| `error` | 执行出错 |

**请求状态（agentgateway.status）**：

| 值 | 含义 |
|----|------|
| `success` | 成功 |
| `context_canceled` | 取消/超时/用户中断 |

**shapeType 枚举**：

| 值 | 含义 |
|----|------|
| `SHAPE_TYPE_PICTURE` | 图片 |
| `SHAPE_TYPE_TEXT` | 文本框 |
| `SHAPE_TYPE_TABLE` | 表格 |
| `SHAPE_TYPE_CHART` | 图表 |
| `SHAPE_TYPE_SHAPE` | 自选图形 |

**prstGeom 枚举（部分）**：

| 值 | 含义 |
|----|------|
| `STShapeType_rect` | 矩形 |
| `STShapeType_parallelogram` | 平行四边形 |
| `STShapeType_roundRect` | 圆角矩形 |
| `STShapeType_ellipse` | 椭圆 |

---

## 版本变更

| 版本 | 变更 |
|------|------|
| v1 | 初版：三源融合五阶段框架，但简化了原始文档的关键细节 |
| v2 | 修正：补回指纹比对三种结果、预处理三步、AI完整提示词、3级降级、两张交付表、虚拟快照记录旧值、粗筛两步走、时区处理、来源标签体系、阶段划分 |
| **v3** | **基于真实数据（`新ppt case/`）全面修正：**<br>① 补全 29 种 mutation type（v1 仅 7 种），按 6 大类分组<br>② 补全 shapeDelta 字段路径映射表（含 `_i`/`_list_op` 后缀语义）<br>③ 补 AI 参数 ↔ 编辑记录字段换算表（含 fill_alpha 千分位换算，已验证 fill_alpha=70→alpha.val=30000）<br>④ 放弃 ver11 精确匹配（CSV 无此字段），改纯时间戳窗口匹配（±30s 容差）<br>⑤ 补 observation 嵌套结构（trace 是隐含根）<br>⑥ 补 trace.input 结构（`last_text` 是用户指令，含 `<selection_payload>` 标签）<br>⑦ 修正时间关系（编辑记录 Time 比 trace.timestamp 晚 16~42s）<br>⑧ 补"AI·被取消"第四种结果（`agentgateway.status=context_canceled`）<br>⑨ 补全 CSV 20 列字段（v1 仅 9 列）<br>⑩ 补用户ID映射（Author=userId=接收方uin，操作方uin是hex无法对应）<br>⑪ 补 file_id 三种形态关系<br>⑫ 补 busi_code 翻译表（30+ 条）和忽略列表（性能/心跳埋点）<br>⑬ 修正 5.2 提示词：去掉"doc/sheet/slide 三通道统一处理"（本方案仅 slide）<br>⑭ 补 5.2 提示词：增加 AI·被取消 / AI·没调工具 两种格式<br>⑮ **强调 page_index→pageId 映射是动态的**，必须按 Version 顺序重放维护（已验证 V1984 时 page_index=12→pageId=b9610041）<br>⑯ 补指纹比对真实数据验证表（trace 9 ↔ V1984 全字段匹配） |
| **v3.1** | **第二轮检查修正（8 项）：**<br>⑰ 重写流程B 为三步走（B1过滤→B2三方配对→B3建窗口+转译+归属），去掉冗余的"粗筛-精筛"两步<br>⑱ 修正 trace_id/session_id 字段定义（配对成功的 send_click/model_reply 也有值，session_id 由配对的 trace 继承）<br>⑲ **修正 font_name/font_size 字段路径**（v3 是猜的，v3.1 用 V26 真实数据验证：在 `Type_set_text_data.textProperties` 里，不在 `set_shape_properties.shapeDelta` 里；字号是千分位 1800=18pt）<br>⑳ 补 category 分类规则表（按 busi_code 前缀映射，7 类）<br>㉑ 补"孤儿 model_reply"处理规则（未配对的回复单独成节点，尝试与最近 trace 匹配）<br>㉒ repeat_count 阈值标注"待调优"（3 秒是初始猜测，未验证）<br>㉓ 补"先改后读"连续工具调用示例（trace 9：set_shape_properties → get_page_info）<br>㉔ **明确数据前提**：数据接入层已过滤为同一用户同一文档，不处理用户关联和文档关联；不补埋点（版本切换/回退行为不追踪） |
| **v3.2** | **与前端设计文档对齐修正（5 项）：**<br>㉕ **并发窗口容差 ±30s → ±60s**（用户明确纠正：1分钟不是30秒），涉及总览图/B2配对/B3归属/孤儿回复/关联总图共5处<br>㉖ **repeat_count 重定义**：从"同一 busi_code 3秒内连续出现"改为"同一 session 内连续提问语义相似次数"（后端做文本相似度判定）<br>㉗ **交付表新增2字段**：`tool_chain`（AI动作链JSON，只含关键参数）+ `page_index`（操作页码，供前端左侧栏导航）<br>㉘ **第六部分前端展示整段重写**：指向独立的《Slide操作还原_前端设计.md》，本方案只保留数据层职责说明<br>㉙ **§5.1 补"重复提问检测"环节**：AI语义处理需对连续提问做语义相似度判定，写入 repeat_count |
| **v3.3** | **与前端/后端设计文档交叉对比修正（9 项）：**<br>㉚ **operation_source 适用范围修正**：从"仅编辑记录有值"改为"编辑记录 + langfuse 节点都有值，埋点节点为空"<br>㉛ **match_level 新增 orphan**：孤儿回复未配对到 trace 时标记为 `orphan`<br>㉜ **category 去掉 other**：未命中 busi_code 直接忽略不产生节点，不存在 `other` 分类（6类）<br>㉝ **交付表新增 action_group_id**：AI语义聚合的动作组ID（UUID）<br>㉞ **user_behavior_journey 新增 ai_no_tool_count**：AI没调工具次数<br>㉟ **user_behavior_journey 新增 repeat_question_count**：重复提问总次数<br>㊱ **精确窗口与并发区域概念区分**：精确窗口（±10min，B3归属用）≠ 并发区域窗口（±60s，前端展示用），两者不冲突<br>㊲ **孤儿回复窗口补全**：`[trace.timestamp - 5min, model_reply.time + 10min]`<br>㊳ **repeat_count 阈值标注建议值**：0.85 为建议值非确定值 |
