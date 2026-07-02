# Slide 操作还原 · 后端设计文档 v1

> 配套《Slide操作还原_完整方案 v3.3》+《Slide操作还原_前端设计 v1》。
>
> 主方案定义**做什么**（数据清洗、指纹比对、合并输出），本文档定义**怎么落地**：接口规范、处理流程实现、数据库设计、部署方式。
>
> 本文不绑定具体编程语言，伪代码用 Python 风格（因项目已有 Python 启动脚本），但接口契约为语言无关的 RESTful + JSON。

---

## 一、系统架构

### 1.1 模块划分

```
┌─────────────────────────────────────────────────────────────┐
│                      后端服务                                 │
│                                                               │
│  ┌─────────────┐  ┌──────────────┐  ┌──────────────────────┐  │
│  │ 数据接入层   │  │  数据处理层    │  │   AI 语义处理层       │  │
│  │              │  │              │  │                      │  │
│  │ - 文件上传   │  │ - 流程A:     │  │ - 语义聚合           │  │
│  │ - 格式校验   │  │   编辑记录还原│  │ - 自然语言翻译       │  │
│  │ - 数据预检   │  │ - 流程B:     │  │ - 重复提问检测       │  │
│  │              │  │   埋点还原    │  │                      │  │
│  │              │  │ - 合并输出    │  │                      │  │
│  └──────┬───────┘  └──────┬───────┘  └──────────┬───────────┘  │
│         │                 │                      │              │
│         ▼                 ▼                      ▼              │
│  ┌──────────────────────────────────────────────────────────┐  │
│  │                    数据存储层                              │  │
│  │                                                          │  │
│  │  behavior_journey_node (节点级)                           │  │
│  │  user_behavior_journey   (历程级)                         │  │
│  └──────────────────────────────────────────────────────────┘  │
│                          │                                     │
│         ┌────────────────┼────────────────┐                    │
│         ▼                ▼                ▼                    │
│  ┌──────────────┐ ┌──────────────┐ ┌──────────────┐           │
│  │  查询 API     │ │  搜索 API    │ │  导出 API    │           │
│  │  (已实现)     │ │  (后续)      │ │  (后续)      │           │
│  └──────────────┘ └──────────────┘ └──────────────┘           │
│                                                               │
└──────────────────────────────────────────────────────────────┘
```

### 1.2 处理流水线

完整处理流程分 6 个阶段，每个阶段对应一个内部模块：

| 阶段 | 输入 | 输出 | 对应方案章节 |
|------|------|------|-------------|
| ① 数据接入 | 三份原始文件 | 校验通过的文件引用 | §二 |
| ② 流程A | 编辑记录文件 | 结构化编辑操作清单 + 虚拟快照 | 主方案 §2 |
| ③ 流程B | CSV + Langfuse JSON | 配对后的埋点节点列表 | 主方案 §3 |
| ④ 合并输出 | 流程A结果 + 流程B结果 + Langfuse | behavior_journey_node 行 | 主方案 §4 |
| ⑤ AI语义处理 | 操作清单 | 动作组列表 + repeat_count | 主方案 §5 |
| ⑥ 持久化 | 上述所有结果 | 两张交付表写入 | §四 |

### 1.3 核心原则（继承自主方案）

> **AI 不参与解析、不参与比对、不参与排序、不参与预处理、不参与归属。** 它只做语义理解和自然语言生成。代码确保给 AI 的数据是干净的、排好的、带标签的；AI 确保输出给前端的是人话。

---

## 二、数据接入层

### 2.1 输入数据规范

三份数据源，每份有明确的格式要求：

#### 2.1.1 编辑记录文件

| 项 | 规范 |
|----|------|
| 格式 | NDJSON（每行一个 JSON 对象），UTF-8 无 BOM |
| 文件名 | `{系统账号}$ {短file_id}`，如 `300000000$YuzAXwkJtSqz` |
| 行数 | 不固定（本 case 4280 行，含 74 行初始化） |
| 编码 | UTF-8 |
| 顶层字段 | `JSONRevision`(string), `Base64Revision`(string), `CommitID`(string), `Version`(int), `Author`(int), `IsRevert`(bool), `RevertTo`(int), `Time`(int Unix ms UTC), `RevType`(int) |
| 校验项 | ① Version 必须连续递增 ② Time > 0（初始化行除外）③ JSONRevision 可正常 JSON parse ④ commands 数组非空 |

#### 2.1.2 Langfuse Trace 数据

| 项 | 规范 |
|----|------|
| 格式 | JSON 对象，顶层 `traces` 数组 |
| 每条 trace | `id`, `timestamp`(ISO 8601 UTC), `input`(object), `output`(object), `observations`(array), `metadata` |
| 每个 observation | `id`, `type`(SPAN/TOOL/GENERATION/EVENT), `parentObservationId`, `input`, `output`, `startTime`, `endTime`, `metadata` |
| 校验项 | ① traces 数组非空 ② 每个 trace 有 id ③ observations 里 type=TOOL 的有 input.toolName 和 input.params ④ metadata.attributes 存在 |

#### 2.1.3 前端埋点 CSV

| 项 | 规范 |
|----|------|
| 格式 | CSV，UTF-8 **BOM**，首行表头 |
| 列数 | 20 列（详见主方案 §1.3） |
| 关键列 | `事件发生时间`(北京UTC+8), `业务类型`, `接收方uin`(int), `文档名称` |
| 编码 | UTF-8 BOM |
| 校验项 | ① 列数 = 20 ② 事件发生时间可解析 ③ 业务类型非空 |

### 2.2 接入接口

#### POST `/api/v1/journey/ingest`

上传三份数据源，触发处理流水线。

**请求格式**：`multipart/form-data`

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `edit_log` | file | 是 | 编辑记录 NDJSON 文件 |
| `langfuse` | file | 是 | Langfuse trace JSON 文件 |
| `tracking` | file | 是 | 前端埋点 CSV 文件 |
| `file_id` | string | 是 | 短 file_id（如 `YuzAXwkJtSqz`），从编辑记录文件名提取或手动指定 |
| `file_name` | string | 否 | 文档显示名（如 `旅游攻略.pptx`） |
| `uid` | string | 否 | 用户ID（如不传，从编辑记录 Author 提取） |

**响应**（200 OK）：

```json
{
  "journey_id": "144115217704992206_YuzAXwkJtSqz",
  "status": "processing",
  "task_id": "task_abc123",
  "estimated_duration_seconds": 30,
  "stats": {
    "edit_log_lines": 4280,
    "langfuse_traces": 10,
    "tracking_rows": 5000
  }
}
```

**错误响应**（422）：

```json
{
  "error": "VALIDATION_ERROR",
  "details": [
    {"field": "edit_log", "message": "Version 序列不连续：V6 后跳到 V8"},
    {"field": "tracking", "message": "CSV 列数 18 ≠ 20"}
  ]
}
```

### 2.3 数据预检规则

接入层在提交处理前做以下校验，任一失败即返回 422：

| 校验项 | 规则 | 失败处理 |
|--------|------|---------|
| 编辑记录 Version 连续性 | Version 从 0 开始递增，允许跳号但不允许逆序 | 422 |
| 编辑记录 JSONRevision 可解析 | 每行 JSON parse 成功 | 422，标注第几行失败 |
| Langfuse trace 完整性 | 每个 trace 有 id + timestamp + observations | 422 |
| CSV 列数 | 必须 20 列 | 422 |
| CSV 时间格式 | `YYYY-MM-DD HH:MM:SS:MMM` 可解析 | 422，标注第几行 |
| 三份数据时间范围重叠 | 编辑记录时间范围与 Langfuse 时间范围至少部分重叠 | 警告（允许通过，但标记 `data_quality: partial_overlap`） |
| 同一文档 | 编辑记录文件名 file_id == 传入 file_id | 422 |
| 同一用户 | 编辑记录 Author == Langfuse userId | 警告（允许通过，标记 `data_quality: user_mismatch`） |

---

## 三、处理流程实现

### 3.1 流程A：编辑历程还原

#### 3.1.1 模块输入/输出

**输入**：编辑记录 NDJSON 文件 + Langfuse trace 数据（用于指纹比对）

**输出**：

```python
# 结构化编辑操作清单
edit_operations = [
    {
        "version": 1,
        "time": 1782528989599,        # UTC ms
        "author": 144115217704992206,
        "page_index": 0,               # 从 pageId 反查
        "page_id": "838af6f6",
        "shape_id": "b9a1b90d",         # 无形状操作时为 null
        "mutation_type": "Type_add_shape",
        "operation_desc": "第1页 | 添加形状 | b9a1b90d | 图片",
        "format_change": {              # 仅 set 类操作有
            "field": "fill_alpha",
            "old_value": 100,
            "new_value": 70
        },
        "is_init": false                # 初始化行标记
    },
    ...
]

# 虚拟快照（最终状态 + 历史记录）
slide_snapshot = {
    "page_id_to_index": {...},
    "page_index_to_id": {...},
    "pages": {
        "page_id": {
            "shapes": {
                "shape_id": {
                    "type": "...",
                    "fill_color": "...",
                    "fill_alpha": ...,
                    "text": "...",
                    "bounds": {...},
                    ...
                }
            }
        }
    },
    "resource_map": {...},
    "format_changes": [...],
    "deleted_shapes": [...]
}
```

#### 3.1.2 重放算法（A1）

```
函数 replay_edit_log(edit_log, langfuse_traces):

  # 1. 初始化虚拟快照
  snapshot = {pages: {}, page_id_to_index: {}, page_index_to_id: {}, resource_map: {}, format_changes: [], deleted_shapes: []}
  operations = []

  # 2. 按 Version 排序（已保证物理时序）
  edit_log.sort(by="version")

  # 3. 逐行重放
  for record in edit_log:
    version = record.Version
    time = record.Time
    author = record.Author
    is_init = (version == 0 and author == 0 and time == 0)
    mutations = parse_json(record.JSONRevision).commands[0].mutations

    # 每个 Version 生成一条操作记录（一个 Version 可能含多个 mutation）
    version_operations = []

    for mutation in mutations:
      switch mutation.type:
        case "Type_add_page":
          # 更新 page_index 映射
          page_id = mutation.addPage.pageId
          index = mutation.addPage.index
          insert_to_mapping(snapshot, page_id, index)
          snapshot.pages[page_id] = {shapes: {}, layoutId: mutation.addPage.slideOptions.layoutId}

        case "Type_remove_page":
          page_id = mutation.removePage.pageId
          snapshot.deleted_pages.append(snapshot.pages[page_id])  # 备份
          remove_from_mapping(snapshot, page_id)
          del snapshot.pages[page_id]

        case "Type_move_page":
          page_id = mutation.movePage.pageId
          old_index = snapshot.page_id_to_index[page_id]
          new_index = mutation.movePage.destIndex
          update_mapping(snapshot, page_id, old_index, new_index)

        case "Type_add_shape":
          page_id = mutation.addShape.pageId
          shape_id = mutation.addShape.shapeId
          snapshot.pages[page_id].shapes[shape_id] = {
            type: mutation.addShape.shapeType,
            parentId: mutation.addShape.parentId,
            index: mutation.addShape.index
          }

        case "Type_remove_shape":
          page_id = mutation.removeShape.pageId
          shape_id = mutation.removeShape.shapeId
          snapshot.deleted_shapes.append({
            page_id, shape_id, snapshot: snapshot.pages[page_id].shapes[shape_id]
          })
          del snapshot.pages[page_id].shapes[shape_id]

        case "Type_set_shape_properties":
          page_id = mutation.setShapeProperties.pageId
          shape_id = mutation.setShapeProperties.shapeId
          shape = snapshot.pages[page_id].shapes[shape_id]

          # 记录旧值
          old_values = extract_current_properties(shape, mutation.setShapeProperties.shapeDelta)

          # 解析 shapeDelta，更新属性
          apply_shape_delta(shape, mutation.setShapeProperties.shapeDelta)

          # 记录 format_change
          for field, (old, new) in old_values.items():
            snapshot.format_changes.append({
              version, time, page_id, shape_id, field, old_value: old, new_value: new
            })

        case "Type_set_text_data":
          page_id = mutation.setTextData.pageId
          shape_id = mutation.setTextData.shapeId
          shape = snapshot.pages[page_id].shapes[shape_id]

          old_text = shape.get("text", "")
          shape.text = mutation.setTextData.text
          shape.textProperties = mutation.setTextData.textProperties

          snapshot.format_changes.append({
            version, time, page_id, shape_id, field: "text", old_value: old_text, new_value: shape.text
          })

        case "Type_transform_shape":
          # 更新 bounds，记录旧值
          ...

        case "Type_update_resource_map":
          resource_id = mutation.updateResourceMap.id
          snapshot.resource_map[resource_id] = mutation.updateResourceMap.imageDescriptor

        # ... 其他 mutation type 同理

      # 收集每个 mutation 的描述
      version_operations.append({
        mutation_type: mutation.type,
        page_id: page_id,
        shape_id: shape_id,
        operation_desc: translate_mutation(mutation, snapshot),
        format_change: extract_format_change(mutation, snapshot)
      })

    # 4. 一个 Version 生成一条操作记录（聚合该 Version 的所有 mutation）
    operations.append({
      version, time, author, is_init,
      page_index: snapshot.page_id_to_index.get(page_id),
      mutations: version_operations,  # 该 Version 的所有 mutation
      operation_desc: summarize_version(version_operations),  # 聚合描述
    })

  # 5. 返回
  return operations, snapshot
```

> ⚠️ **历史快照查找**：指纹比对需要查"trace 时间点的 page_index→pageId 映射"。重放过程中需要维护一个**版本化的映射历史**（`versioned_page_mapping`），记录每个 Version 变更后的映射快照。查 `lookup_page_id_at_time` 时，根据 trace.timestamp 找到对应 Version 的映射状态。
>
> 实现方式：在重放循环里，每次遇到 `Type_add_page`/`Type_remove_page`/`Type_move_page` 时，把当前映射复制一份到 `versioned_page_mapping[version] = {timestamp: time, mapping: deep_copy(snapshot.page_id_to_index)}`。查找时按时间二分定位。

#### 3.1.3 shapeDelta 解析器

```
函数 apply_shape_delta(shape, shapeDelta):

  for key, value in flatten(shapeDelta):  # 拍平嵌套路径
    if key.endswith("_i") and value == true:
      # remove 标记：从 shape 删除该属性
      field = key[:-2]
      del shape[field]

    elif key.endswith("_list_op"):
      # 数组操作：opType="Set" 表示整体替换
      field = key[:-len("_list_op")]
      if value.opType == "Set":
        shape[field] = get_array_value(shapeDelta, field)

    else:
      # 普通赋值，按字段路径映射更新
      mapped_field = FIELD_PATH_MAP[key]  # 查映射表
      if mapped_field == "fill_alpha":
        shape.fill_alpha = value / 1000         # 千分位 → 百分比
      elif mapped_field == "border_width_pt":
        shape.border_width_pt = value / 12700   # EMU → pt
      elif mapped_field == "font_size":
        shape.font_size = value / 100            # 千分位 → pt
      else:
        shape[mapped_field] = value
```

**字段路径映射表**（`FIELD_PATH_MAP`，详见主方案 §A1）：

| shapeDelta 路径 | 快照字段 | 换算 |
|----------------|---------|------|
| `spPr.solidFill.egColorChoice.srgbClr.val` | `fill_color` | 直接字符串 |
| `spPr.solidFill.egColorChoice.srgbClr.egColorTransform[i].alpha.val` | `fill_alpha` | val / 1000 |
| `spPr.ln.w` | `border_width_pt` | val / 12700 |
| `spPr.prstGeom.prst` | `prstGeom` | 直接字符串 |
| `nvPr.name` | `name` | 直接字符串 |
| `textProperties[].paragraphProperties.defRPr.latin.typeface` | `font_name` | 直接字符串 |
| `textProperties[].paragraphProperties.defRPr.ea.typeface` | `font_name_cn` | 直接字符串 |
| `textProperties[].paragraphProperties.defRPr.sz` | `font_size` | val / 100 |
| `textProperties[].runProperties[].latin.typeface` | `font_name` | 直接字符串（运行级） |
| `textProperties[].runProperties[].sz` | `font_size` | val / 100（运行级） |

#### 3.1.4 指纹比对算法（A2）

```
函数 fingerprint_match(edit_operations, langfuse_traces, snapshot):

  for trace in langfuse_traces:
    # 提取 trace 的 TOOL 调用
    tools = [obs for obs in trace.observations if obs.type == "TOOL"]

    if len(tools) == 0:
      # 没调工具
      trace.result = "AI·没调工具"
      continue

    # 检查是否被取消
    span = find observation where type == "SPAN"
    if span.metadata.attributes.agentgateway.status == "context_canceled":
      trace.result = "AI·被取消"
      continue

    # 对每个写入类工具做指纹比对
    all_matched = True
    matched_operations = []

    for tool in tools:
      tool_name = tool.input.toolName
      params = tool.input.params

      # 只读工具跳过
      if tool_name in READONLY_TOOLS:
        continue

      # 提取 AI 参数
      ai_page_index = params.get("page_index")
      ai_shape_id = params.get("shape_id")
      ai_fill_alpha = params.get("fill_alpha")
      ai_fill_color = params.get("fill_color")

      # page_index → pageId（用 trace 时间点的映射状态）
      # ⚠️ 必须用 trace.timestamp 时的快照状态，不是最终状态
      page_id = lookup_page_id_at_time(snapshot, ai_page_index, trace.timestamp)

      # 时间窗口：[trace.timestamp, trace.timestamp + latency + 60s]
      window_start = trace.timestamp
      window_end = trace.timestamp + trace.latency + 60000  # 60s 容差

      # 在编辑记录中查找匹配
      matched = find_matching_operation(
        edit_operations,
        page_id=page_id,
        shape_id=ai_shape_id,
        mutation_type="Type_set_shape_properties",
        time_range=(window_start, window_end),
        field_checks={
          "fill_alpha": (100 - ai_fill_alpha) * 1000 if ai_fill_alpha else None,  # 换算
          "fill_color": ai_fill_color
        }
      )

      if matched:
        matched_operations.append(matched)
      else:
        all_matched = False

    # 判定结果
    if all_matched and len(matched_operations) > 0:
      trace.result = "AI·已执行"
      trace.matched_operations = matched_operations
    else:
      trace.result = "AI·未生效"

  return traces_with_results
```

**AI 参数 → 编辑记录字段换算**：

| AI 参数 | 编辑记录字段 | 换算公式 |
|---------|------------|---------|
| `page_index` | `pageId` | 查 trace 时间点的 `page_index_to_id` 映射 |
| `shape_id` | `shapeId` | 直接相等 |
| `fill_alpha` (0-100) | `alpha.val` (千分位) | `val = (100 - fill_alpha) * 1000` |
| `fill_color` | `srgbClr.val` | 直接相等 |
| `border_color` | `spPr.ln....srgbClr.val` | 直接相等 |

#### 3.1.5 预处理三步（A4）

| 步骤 | 做什么 | 输出 |
|------|--------|------|
| 去噪音 | 把 mutation 技术格式翻译成一行结构化描述 | `operation_desc` 字段 |
| 补上下文 | 挂上用户指令/AI动作链/执行状态 | 补充字段 |
| 结构化输出 | 统一格式：`[序号] \| [来源] \| [版本] \| slide \| [操作类型] \| [页码] \| [形状ID] \| [内容]` | 完整操作清单 |

**翻译表**（详见主方案 §A4 第一步，共 29 种 mutation 的翻译规则）。

### 3.2 流程B：前端埋点还原

#### 3.2.1 模块输入/输出

**输入**：CSV 文件 + Langfuse trace 数据

**输出**：

```python
tracking_nodes = [
    {
        "event_time": 1782528989599,     # UTC ms
        "busi_code": "doc_ai-task_chat-send_click",
        "behavior": "发送AI对话消息",
        "category": "ai_chat",
        "match_level": "exact",
        "trace_id": "trace-xxx",         # B2配对结果
        "session_id": "2071959321279442944",  # 从配对的 trace 继承
        "related_trace_id": "trace-xxx"  # = trace_id（自身就是锚点）
    },
    ...
]
```

#### 3.2.2 B1: CSV 过滤

```
函数 filter_csv(csv_rows):
  # 1. 过滤性能/心跳埋点
  filtered = []
  for row in csv_rows:
    if row.busi_code in IGNORE_LIST:
      continue
    # 2. 翻译
    translation = BUSI_CODE_MAP.get(row.busi_code)
    if not translation:
      continue  # 未命中的忽略

    row.behavior = translation.behavior
    row.category = translation.category
    row.match_level = "exact"
    filtered.append(row)

  return filtered
```

**忽略列表**：

```
IGNORE_LIST = [
  "ppt_performance-page_render-caton_info",
  "doc_core-heart_beat-report",
  # 通配
  "ppt_performance-*",
  "quality_slide-pc_play-anim_*"
]
```

**翻译表**（`BUSI_CODE_MAP`，详见主方案 §B3，30+ 条映射）。

#### 3.2.3 B2: 三方配对

```
函数 pair_triple(csv_events, langfuse_traces):
  # Step 1: CSV 内部配对 send_click → model_reply
  send_clicks = [e for e in csv_events if e.behavior == "send_click"]
  model_replies = [e for e in csv_events if e.behavior == "model_reply"]

  pairs = []
  used_replies = set()

  for send in send_clicks:
    for reply in model_replies:
      if reply.id in used_replies:
        continue
      delta = reply.event_time - send.event_time
      if 0 < delta < 300000:  # 5 分钟内
        pairs.append({send, reply, trace: None})
        used_replies.add(reply.id)
        break

  # Step 2: 配对结果 → Langfuse trace
  for pair in pairs:
    send_time_bj = pair.send.event_time  # 已转 UTC
    best_trace = None
    best_delta = float('inf')

    for trace in langfuse_traces:
      trace_time = parse_iso(trace.timestamp)  # UTC
      delta = abs(trace_time - send_time_bj)
      if delta < best_delta:
        best_delta = delta
        best_trace = trace

    if best_delta < 60000:  # ±60s 容差
      pair.trace = best_trace
      pair.send.trace_id = best_trace.id
      pair.send.related_trace_id = best_trace.id
      pair.send.session_id = best_trace.session_id
      pair.reply.trace_id = best_trace.id
      pair.reply.related_trace_id = best_trace.id
      pair.reply.session_id = best_trace.session_id

  # Step 3: 孤儿 model_reply 处理
  orphan_replies = [r for r in model_replies if r.id not in used_replies]
  for orphan in orphan_replies:
    # 尝试与最近 trace 匹配
    best_trace = None
    best_delta = float('inf')
    for trace in langfuse_traces:
      delta = abs(parse_iso(trace.timestamp) - orphan.event_time)
      if delta < best_delta:
        best_delta = delta
        best_trace = trace

    if best_delta < 60000:  # ±60s 匹配成功
      orphan.trace_id = best_trace.id
      orphan.related_trace_id = best_trace.id
      orphan.session_id = best_trace.session_id
      # 匹配成功 → 建孤儿窗口 [trace.timestamp - 5min, model_reply.time + 10min]
      orphan.orphan_window = (parse_iso(best_trace.timestamp) - 300000, orphan.event_time + 600000)
    else:
      orphan.match_level = "orphan"  # 匹配失败，标记为无关联

  return pairs, orphan_replies
```

> ⚠️ **孤儿窗口**：匹配成功的孤儿 model_reply 建独立窗口 `[trace.timestamp - 5min, model_reply.time + 10min]`（与主方案 §B2 Step 3 一致），用于归属该孤儿回复附近的埋点事件。

#### 3.2.4 B3: 建精确窗口 + 归属

```
函数 assign_related_trace(all_events, pairs):
  # 为每个配对建精确窗口
  for pair in pairs:
    window_start = pair.send.event_time - 600000    # send_click - 10min
    window_end = pair.reply.event_time + 600000     # model_reply + 10min
    pair.window = (window_start, window_end)

  # 处理窗口重叠：捞一次，归属一轮
  for event in all_events:
    if event.related_trace_id:  # 已是锚点事件
      continue

    # 找最近的窗口
    best_trace_id = None
    best_distance = float('inf')
    for pair in pairs:
      if pair.window[0] <= event.event_time <= pair.window[1]:
        # 在窗口内，算到 model_reply 的距离
        distance = abs(event.event_time - pair.reply.event_time)
        if distance < best_distance:
          best_distance = distance
          best_trace_id = pair.trace.id

    event.related_trace_id = best_trace_id  # 可能为 null
    if best_trace_id:
      event.session_id = pair.trace.session_id
```

### 3.3 合并输出

#### 3.3.1 时区统一

所有时间统一为 **UTC 毫秒时间戳**：

| 数据源 | 原始时区 | 转换 |
|--------|---------|------|
| 编辑记录 `Time` | UTC | 直接使用 |
| Langfuse `timestamp` | UTC (ISO 8601) | `parse_iso() → ms` |
| CSV `事件发生时间` | UTC+8 | 减 8 小时 → ms |

#### 3.3.2 合并算法

```
函数 merge_output(edit_operations, tracking_nodes, langfuse_traces, fingerprint_results):
  nodes = []

  # 1. 编辑记录 → 节点
  for op in edit_operations:
    if op.is_init:
      continue  # 跳过初始化

    # 判断 operation_source：该编辑操作是否被某个 trace 的指纹比对匹配上
    matched_trace = find_trace_by_matched_operation(fingerprint_results, op.version)
    if matched_trace:
      operation_source = matched_trace.result  # AI·已执行 / AI·未生效
      trace_id = matched_trace.id
      session_id = matched_trace.session_id
    else:
      operation_source = "人工"
      trace_id = None
      session_id = None

    node = {
      node_id: generate_uuid(),
      journey_id: f"{op.author}_{file_id}",
      uin: str(op.author),   # 文档创建者uin
      uid: str(op.author),   # 用户唯一id（本方案数据已按同一用户过滤，uin == uid）
      event_time: op.time,
      source: "edit",
      operation_source: operation_source,
      behavior: op.operation_desc,
      category: map_category(op.mutation_type),
      match_level: "exact",
      trace_id: trace_id,
      session_id: session_id,
      related_trace_id: trace_id,  # = trace_id
      file_id: file_id,
      file_type_cn: "幻灯片",
      page_index: op.page_index,
      tool_chain: null,  # 编辑记录节点无
      ai_input: null,
      ai_output: null,
      repeat_count: 0   # 后续 AI 语义处理填充
    }
    nodes.append(node)

  # 2. Langfuse trace → 节点
  for trace in langfuse_traces:
    # 生成 AI 对话的行为描述（根据操作类型）
    behavior_desc = generate_ai_behavior_desc(trace)

    node = {
      node_id: generate_uuid(),
      journey_id: f"{trace.userId}_{trace.file_id}",
      source: "langfuse",
      operation_source: trace.result,  # 指纹比对结果：AI·已执行 / AI·未生效 / AI·被取消 / AI·没调工具
      event_time: parse_iso(trace.timestamp),
      behavior: behavior_desc,
      category: "ai_chat",
      trace_id: trace.id,
      session_id: trace.session_id,
      related_trace_id: trace.id,  # 自身
      file_id: trace.file_id,      # 补上 file_id
      file_type_cn: "幻灯片",
      ai_input: extract_last_text(trace.input),  # 剥离 <selection_payload>
      ai_output: trace.output.text,
      tool_chain: extract_tool_chain(trace),  # 提取 TOOL 列表，只保留关键参数
      page_index: extract_page_index(trace),  # 从 TOOL params 提取
      uin: str(trace.userId),
      uid: str(trace.userId),
    }
    nodes.append(node)

  # 3. 前端埋点 → 节点
  for tracking in tracking_nodes:
    node = {
      node_id: generate_uuid(),
      source: "tracking",
      event_time: tracking.event_time,
      behavior: tracking.behavior,
      category: tracking.category,
      busi_code: tracking.busi_code,
      match_level: tracking.match_level,
      trace_id: tracking.trace_id,
      session_id: tracking.session_id,
      related_trace_id: tracking.related_trace_id,
      operation_source: null,  # 埋点节点无 operation_source
      file_id: file_id,
      uin: str(receiving_uin),  # CSV 接收方uin
      uid: str(receiving_uin),
    }
    nodes.append(node)

  # 4. 按 event_time 排序
  nodes.sort(by="event_time")

  # 5. 填充 related_trace_id（对没有 trace 的编辑记录节点，查时间就近）
  for node in nodes:
    if not node.related_trace_id:
      node.related_trace_id = find_nearest_trace(node.event_time, langfuse_traces)

  return nodes
```

**`generate_ai_behavior_desc(trace)` 函数**：根据 trace 的操作类型生成行为描述

```
函数 generate_ai_behavior_desc(trace):
  if trace.result == "AI·没调工具":
    return "AI对话（未调用工具）"
  elif trace.result == "AI·被取消":
    return "AI对话（被取消）"
  elif trace.result == "AI·已执行":
    # 根据 tool_chain 生成描述
    tools = extract_tool_chain(trace)
    if tools contains "slide_set_shape_properties":
      return "AI对话·修改形状属性"
    elif tools contains "slide_set_text_data":
      return "AI对话·修改文本"
    else:
      return "AI对话·已执行"
  elif trace.result == "AI·未生效":
    return "AI对话·未生效"
  else:
    return "AI对话"
```

#### 3.3.3 tool_chain 提取

```
函数 extract_tool_chain(trace):
  tools = [obs for obs in trace.observations if obs.type == "TOOL"]
  chain = []
  for tool in tools:
    params = tool.input.params
    # 过滤掉非关键参数
    filtered_params = {}
    for key, value in params.items():
      if key in KEY_PARAM_WHITELIST:
        filtered_params[key] = value
      # file_id 被排除

    chain.append({
      tool_name: tool.input.toolName,
      params: filtered_params
    })
  return chain
```

**关键参数白名单**（`KEY_PARAM_WHITELIST`）：

```python
KEY_PARAM_WHITELIST = {
    "page_index",      # 页码
    "shape_id",        # 形状ID（动作链里显示，但执行结果区也显示）
    "fill_alpha",      # 透明度
    "fill_color",      # 填充颜色
    "border_color",    # 边框颜色
    "border_width",    # 边框宽度
    "text",            # 文本内容
    "content",         # 文本内容（变体）
    "color",           # 颜色
    "font_name",       # 字体名
    "font_size",       # 字号
    "font_color",      # 字体颜色
    # file_id 被排除
}
```

### 3.4 AI 语义处理

#### 3.4.1 语义聚合接口

**POST `/api/v1/journey/{journey_id}/semantic`**

触发 AI 对操作清单做语义聚合和翻译。

**请求**：

```json
{
  "model": "glm-5.1",
  "max_tokens": 4096
}
```

**响应**：

```json
{
  "status": "completed",
  "action_groups": [
    {
      "group_id": "g1",
      "source": "用户",
      "description": "编辑了封面文字内容，并在第3页添加了图片",
      "node_ids": ["node-uuid-1", "node-uuid-2", "node-uuid-3"]
    },
    {
      "group_id": "g2",
      "source": "AI",
      "description": "根据用户指令将第13页形状的透明度调整为70%",
      "node_ids": ["node-uuid-4", "node-uuid-5"]
    }
  ],
  "repeat_questions": [
    {
      "trace_id": "trace-xxx",
      "repeat_count": 2,
      "similar_to": "trace-yyy"
    }
  ]
}
```

#### 3.4.2 系统提示词

详见主方案 §5.2 完整系统提示词（含输入格式、聚合规则、输出格式、示例）。

**关键聚合规则**：
1. 按操作清单原始顺序，不重新排序
2. 人工操作和 AI 操作不能合并到同一组
3. 同一组内操作应具有相同意图
4. 未生效/被取消的状态要在描述中体现
5. 试错过程标注「（包含失败重试）」，不逐条展开

#### 3.4.3 重复提问检测

```
函数 detect_repeat_questions(langfuse_traces):
  # 按 session_id 分组
  sessions = group_by(traces, "session_id")

  repeat_results = []
  for session_id, session_traces in sessions.items():
    # 按 timestamp 排序
    session_traces.sort(by="timestamp")

    for i in range(1, len(session_traces)):
      current_text = extract_last_text(session_traces[i].input)
      prev_text = extract_last_text(session_traces[i-1].input)

      # 只与上一条比较，不回溯更早的
      similarity = calculate_similarity(current_text, prev_text)

      if similarity > SIMILARITY_THRESHOLD:  # 阈值待调优，建议 0.85（非确定值）
        # 与上一条语义相似 = 重复提问
        session_traces[i].repeat_count = session_traces[i-1].repeat_count + 1
        # 记录重复关系
        repeat_results.append({
          trace_id: session_traces[i].id,
          repeat_count: session_traces[i].repeat_count,
          similar_to: session_traces[i-1].id
        })
      else:
        session_traces[i].repeat_count = 0

  return repeat_results
```

**相似度算法**：建议用以下任一（待调优）：
- **Jaccard 相似度**：分词后交集/并集，适合中文短文本
- **Sentence Embedding + Cosine**：用句向量模型编码后算余弦相似度，适合语义匹配
- **编辑距离（Levenshtein）**：适合检测文本微调

> 阈值建议从 0.85 开始调优。过低会误报（"改成70%"和"改成25%"可能被判重复），过高会漏报。

---

## 四、数据存储

### 4.1 数据库选型

| 选项 | 优势 | 劣势 | 推荐 |
|------|------|------|------|
| PostgreSQL | JSON 字段原生支持、成熟 | 需要独立部署 | ✅ 推荐 |
| SQLite | 零部署、单文件 | 并发写入受限 | 适合开发期 |
| MySQL | 运维成熟 | JSON 查询不如 PG | 可选 |

以下 DDL 以 PostgreSQL 风格编写。

### 4.2 DDL：behavior_journey_node

```sql
CREATE TABLE behavior_journey_node (
    node_id              VARCHAR(36)   PRIMARY KEY,  -- UUID
    journey_id           VARCHAR(128)  NOT NULL,      -- {uin}_{file_id}
    uin                  VARCHAR(20)   NOT NULL,      -- 文档创建者uin
    uid                  VARCHAR(20)   NOT NULL,      -- 用户唯一id
    event_time           BIGINT        NOT NULL,      -- UTC ms
    source               VARCHAR(16)   NOT NULL,      -- edit / langfuse / tracking
    operation_source     VARCHAR(32),                  -- 人工 / AI·已执行 / AI·未生效 / AI·被取消 / AI·没调工具
    busi_code            VARCHAR(128),                 -- 事件识别码（仅埋点节点）
    behavior             TEXT,                         -- 中文行为描述
    category             VARCHAR(32),                  -- ai_chat / object_edit / format_edit / text_edit / page_op / navigation（6类，未命中忽略）
    match_level          VARCHAR(16),                  -- exact / ignored / orphan
    trace_id             VARCHAR(128),                 -- 自身 trace_id
    session_id           VARCHAR(128),                 -- AI 对话会话id
    related_trace_id     VARCHAR(128),                 -- 归属的 AI 对话 trace_id
    file_id              VARCHAR(32)   NOT NULL,       -- 短 file_id
    file_type_cn         VARCHAR(16)   DEFAULT '幻灯片',
    ai_input             TEXT,                         -- AI 对话输入（仅 langfuse 节点）
    ai_output            TEXT,                         -- AI 对话输出（仅 langfuse 节点）
    tool_chain           JSONB,                        -- AI 动作链 [{tool_name, params}]
    page_index           INTEGER,                      -- 操作页码索引
    repeat_count         INTEGER       DEFAULT 0,      -- 重复提问次数
    action_group_id      VARCHAR(36),                  -- AI 语义聚合的动作组ID
    created_at           TIMESTAMPTZ   DEFAULT NOW()
);
```

### 4.3 DDL：user_behavior_journey

```sql
CREATE TABLE user_behavior_journey (
    journey_id              VARCHAR(128)  PRIMARY KEY,  -- {uin}_{file_id}
    uin                     VARCHAR(20)   NOT NULL,
    uid                     VARCHAR(20)   NOT NULL,
    file_id                 VARCHAR(32)   NOT NULL,
    file_name               VARCHAR(256),
    session_count           INTEGER       DEFAULT 0,
    ai_interaction_count   INTEGER       DEFAULT 0,
    node_count              INTEGER       DEFAULT 0,
    tracking_count          INTEGER       DEFAULT 0,
    langfuse_count          INTEGER       DEFAULT 0,
    edit_count              INTEGER       DEFAULT 0,
    ai_executed_count       INTEGER       DEFAULT 0,
    ai_failed_count         INTEGER       DEFAULT 0,
    ai_canceled_count       INTEGER       DEFAULT 0,
    ai_no_tool_count        INTEGER       DEFAULT 0,   -- 没调工具次数
    repeat_question_count   INTEGER       DEFAULT 0,   -- 重复提问总次数
    translation_coverage    FLOAT         DEFAULT 0,
    session_list            JSONB,                       -- [{session_id, start_time, end_time, trace_count}]
    created_at              TIMESTAMPTZ   DEFAULT NOW()
);
```

### 4.4 索引建议

```sql
-- behavior_journey_node 索引
CREATE INDEX idx_node_journey_time ON behavior_journey_node (journey_id, event_time);
CREATE INDEX idx_node_trace ON behavior_journey_node (related_trace_id) WHERE related_trace_id IS NOT NULL;
CREATE INDEX idx_node_session ON behavior_journey_node (session_id) WHERE session_id IS NOT NULL;
CREATE INDEX idx_node_source ON behavior_journey_node (journey_id, source);
CREATE INDEX idx_node_page ON behavior_journey_node (journey_id, page_index) WHERE page_index IS NOT NULL;
CREATE INDEX idx_node_operation ON behavior_journey_node (journey_id, operation_source) WHERE operation_source IS NOT NULL;
CREATE INDEX idx_node_group ON behavior_journey_node (action_group_id) WHERE action_group_id IS NOT NULL;

-- user_behavior_journey 索引
CREATE INDEX idx_journey_uid ON user_behavior_journey (uid);
CREATE INDEX idx_journey_file ON user_behavior_journey (file_id);
```

### 4.5 历程级统计生成

在所有节点写入完成后，触发历程级统计的生成：

```sql
-- 先生成 session_list 子查询
WITH session_agg AS (
  SELECT
    journey_id,
    session_id,
    MIN(event_time) AS start_time,
    MAX(event_time) AS end_time,
    COUNT(DISTINCT trace_id) AS trace_count
  FROM behavior_journey_node
  WHERE journey_id = $1 AND session_id IS NOT NULL
  GROUP BY journey_id, session_id
),
session_list AS (
  SELECT
    journey_id,
    jsonb_agg(jsonb_build_object(
      'session_id', session_id,
      'start_time', start_time,
      'end_time', end_time,
      'trace_count', trace_count
    )) AS session_list_json
  FROM session_agg
  GROUP BY journey_id
)

-- 主统计
INSERT INTO user_behavior_journey
SELECT
  n.journey_id,
  MAX(n.uin) AS uin,
  MAX(n.uid) AS uid,
  MAX(n.file_id) AS file_id,
  MAX(n.file_id) AS file_name,  -- file_name 从外部传入或单独维护
  COUNT(DISTINCT n.session_id) AS session_count,
  COUNT(DISTINCT n.trace_id) FILTER (WHERE n.source = 'langfuse') AS ai_interaction_count,
  COUNT(*) AS node_count,
  COUNT(*) FILTER (WHERE n.source = 'tracking') AS tracking_count,
  COUNT(*) FILTER (WHERE n.source = 'langfuse') AS langfuse_count,
  COUNT(*) FILTER (WHERE n.source = 'edit') AS edit_count,
  COUNT(*) FILTER (WHERE n.operation_source = 'AI·已执行') AS ai_executed_count,
  COUNT(*) FILTER (WHERE n.operation_source = 'AI·未生效') AS ai_failed_count,
  COUNT(*) FILTER (WHERE n.operation_source = 'AI·被取消') AS ai_canceled_count,
  COUNT(*) FILTER (WHERE n.operation_source = 'AI·没调工具') AS ai_no_tool_count,
  SUM(n.repeat_count) AS repeat_question_count,
  AVG(CASE WHEN n.match_level = 'exact' THEN 1.0 ELSE 0.0 END) AS translation_coverage,
  COALESCE(s.session_list_json, '[]'::jsonb) AS session_list
FROM behavior_journey_node n
LEFT JOIN session_list s ON s.journey_id = n.journey_id
WHERE n.journey_id = $1
GROUP BY n.journey_id;
```

---

## 五、查询 API

### 5.1 获取历程概览

**GET `/api/v1/journey/{journey_id}`**

返回历程级信息。

**响应**：

```json
{
  "journey_id": "144115217704992206_YuzAXwkJtSqz",
  "uin": "144115217704992206",
  "uid": "144115217704992206",
  "file_id": "YuzAXwkJtSqz",
  "file_name": "旅游攻略.pptx",
  "session_count": 1,
  "ai_interaction_count": 10,
  "node_count": 1352,
  "tracking_count": 480,
  "langfuse_count": 10,
  "edit_count": 862,
  "ai_executed_count": 6,
  "ai_failed_count": 2,
  "ai_canceled_count": 1,
  "ai_no_tool_count": 1,
  "repeat_question_count": 2,
  "translation_coverage": 0.785,
  "session_list": [
    {
      "session_id": "2071959321279442944",
      "start_time": 1782528989599,
      "end_time": 1782530400000,
      "trace_count": 10
    }
  ],
  "helpfulness": {
    "execution_rate": 0.75,      // 6/(6+2)
    "repeat_rate": 0.2,          // 2/10
    "cancel_rate": 0.1,          // 1/10
    "no_tool_rate": 0.1,         // 1/10
    "rating": "中等"
  }
}
```

**AI 帮助度评分计算**（后端查询时实时算，不持久化）：

```
execution_rate = ai_executed_count / (ai_executed_count + ai_failed_count)
repeat_rate = repeat_question_count / ai_interaction_count
cancel_rate = ai_canceled_count / ai_interaction_count
no_tool_rate = ai_no_tool_count / ai_interaction_count

# 评级规则（详见前端设计文档 §2.2）
if execution_rate > 0.8 and repeat_rate < 0.1 and cancel_rate == 0:
    rating = "高"
elif execution_rate < 0.5 or repeat_rate > 0.3 or ai_canceled_count >= 2:
    rating = "低"
else:
    rating = "中等"
```

### 5.2 获取节点列表（时间线）

**GET `/api/v1/journey/{journey_id}/nodes`**

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `source` | string | 否 | 过滤数据源：`edit` / `langfuse` / `tracking` |
| `operation_source` | string | 否 | 过滤操作来源：`人工` / `AI·已执行` / `AI·未生效` / `AI·被取消` / `AI·没调工具` |
| `page_index` | int | 否 | 过滤页码 |
| `session_id` | string | 否 | 过滤会话 |
| `trace_id` | string | 否 | 过滤某轮对话 |
| `start_time` | int | 否 | 时间范围起始（UTC ms） |
| `end_time` | int | 否 | 时间范围结束（UTC ms） |
| `category` | string | 否 | 过滤行为分类 |
| `limit` | int | 否 | 分页大小（默认 100，最大 1000） |
| `offset` | int | 否 | 分页偏移 |

**响应**：

```json
{
  "journey_id": "144115217704992206_YuzAXwkJtSqz",
  "total": 1352,
  "limit": 100,
  "offset": 0,
  "nodes": [
    {
      "node_id": "uuid-xxx",
      "event_time": 1782528989599,
      "source": "edit",
      "operation_source": "人工",
      "behavior": "第1页 | 修改文字 | 69280d7e | \"武汉\"",
      "category": "text_edit",
      "page_index": 0,
      "related_trace_id": null,
      "trace_id": null,
      "session_id": null,
      "repeat_count": 0,
      "action_group_id": "g1"
    },
    {
      "node_id": "uuid-yyy",
      "event_time": 1782529058000,
      "source": "langfuse",
      "operation_source": "AI·已执行",
      "behavior": "AI对话",
      "category": "ai_chat",
      "ai_input": "把第13页长方形改成70%透明度",
      "ai_output": "好的，我来调整...",
      "tool_chain": [
        {
          "tool_name": "slide_set_shape_properties",
          "params": {"page_index": 12, "shape_id": "f48db3cd", "fill_alpha": 70}
        },
        {
          "tool_name": "slide_get_page_info",
          "params": {"page_index": 12}
        }
      ],
      "page_index": 12,
      "trace_id": "trace-xxx",
      "session_id": "2071959321279442944",
      "related_trace_id": "trace-xxx",
      "repeat_count": 0
    }
  ]
}
```

### 5.3 获取页面导航信息

**GET `/api/v1/journey/{journey_id}/pages`**

返回每页的操作统计，供前端左侧栏使用。

**响应**：

```json
{
  "journey_id": "144115217704992206_YuzAXwkJtSqz",
  "total_pages": 53,
  "pages": [
    {
      "page_index": 0,
      "edit_count": 12,
      "ai_count": 0,
      "has_ai": false
    },
    {
      "page_index": 12,
      "edit_count": 3,
      "ai_count": 6,
      "has_ai": true
    }
  ]
}
```

**SQL 实现**：

```sql
SELECT
  page_index,
  COUNT(*) FILTER (WHERE source = 'edit') AS edit_count,
  COUNT(*) FILTER (WHERE source = 'langfuse' AND operation_source LIKE 'AI%') AS ai_count,
  BOOL_OR(source = 'langfuse') AS has_ai
FROM behavior_journey_node
WHERE journey_id = $1 AND page_index IS NOT NULL
GROUP BY page_index
ORDER BY page_index;
```

### 5.4 获取动作组列表

**GET `/api/v1/journey/{journey_id}/groups`**

返回 AI 语义聚合后的动作组。

**响应**：

```json
{
  "journey_id": "144115217704992206_YuzAXwkJtSqz",
  "groups": [
    {
      "group_id": "g1",
      "source": "用户",
      "description": "编辑了封面文字内容，并在第3页添加了图片",
      "node_count": 12,
      "time_range": [1782528989599, 1782529200000]
    },
    {
      "group_id": "g2",
      "source": "AI",
      "description": "根据用户指令将第13页形状的透明度调整为70%",
      "node_count": 3,
      "time_range": [1782529058000, 1782529100000]
    }
  ]
}
```

### 5.5 处理状态查询

**GET `/api/v1/journey/{journey_id}/status`**

| 状态 | 说明 |
|------|------|
| `processing` | 处理中 |
| `completed` | 处理完成 |
| `failed` | 处理失败 |
| `partial` | 部分完成（如 AI 语义处理失败但数据已写入） |

**响应**：

```json
{
  "journey_id": "144115217704992206_YuzAXwkJtSqz",
  "status": "completed",
  "progress": {
    "ingest": "completed",
    "process_a": "completed",
    "process_b": "completed",
    "merge": "completed",
    "semantic": "completed"
  },
  "errors": [],
  "started_at": "2026-07-01T14:00:00Z",
  "completed_at": "2026-07-01T14:00:32Z",
  "duration_seconds": 32
}
```

### 5.6 错误码

| HTTP | error code | 说明 |
|------|-----------|------|
| 400 | `INVALID_JOURNEY_ID` | journey_id 格式错误 |
| 404 | `JOURNEY_NOT_FOUND` | 历程不存在 |
| 404 | `JOURNEY_NOT_READY` | 历程还在处理中 |
| 422 | `VALIDATION_ERROR` | 数据校验失败 |
| 500 | `PROCESSING_ERROR` | 处理过程中出错 |
| 500 | `AI_SERVICE_ERROR` | AI 语义处理失败 |

**错误响应格式**：

```json
{
  "error": "JOURNEY_NOT_FOUND",
  "message": "Journey 144115217704992206_YuzAXwkJtSqz not found",
  "journey_id": "144115217704992206_YuzAXwkJtSqz"
}
```

---

## 六、部署

### 6.1 组件

| 组件 | 说明 | 端口 |
|------|------|------|
| API 服务 | RESTful API，处理请求路由 | 8000 |
| 数据库 | PostgreSQL / SQLite | 5432 / 文件 |
| AI 服务 | 调用 LLM 做语义聚合 | 外部 API |

### 6.2 环境配置

```env
# 数据库
DB_URL=postgresql://user:pass@localhost:5432/slide_journey
# 或 SQLite（开发期）
DB_URL=sqlite:///./slide_journey.db

# AI 服务
AI_API_URL=https://api.example.com/v1/chat/completions
AI_API_KEY=xxx
AI_MODEL=glm-5.1
AI_MAX_TOKENS=4096

# 重复提问检测
SIMILARITY_THRESHOLD=0.85
SIMILARITY_ALGORITHM=jaccard  # jaccard / embedding / levenshtein

# 处理参数
FINGERPRINT_WINDOW_SECONDS=60
PAIRING_WINDOW_SECONDS=60
CONCURRENT_WINDOW_SECONDS=60
CLUSTER_INTERVAL_SECONDS=60
```

### 6.3 启动

已有 `启动Slide还原.bat` 脚本，启动流程：

1. 检查端口 8000 是否已占用
2. 空闲 → 启动 API 服务 → 轮询就绪 → 打开浏览器
3. 已占用 → 直接打开浏览器 `http://127.0.0.1:8000/`

---

## 七、待确认项

| 项 | 说明 | 影响 |
|----|------|------|
| 重复提问相似度阈值 | 0.85 是建议值，需用真实数据调优 | repeat_count 准确性 |
| 相似度算法选型 | Jaccard / Embedding / Levenshtein 待评估 | 重复检测效果 |
| 动作组聚类间隔 | 1 分钟断组，需验证是否合适 | 人工卡片粒度 |
| AI 聚类超时 | LLM 调用超时处理策略 | 语义处理稳定性 |
| 数据库选型 | PostgreSQL 还是 SQLite 待定 | 部署方式 |
| 搜索 API | 后续单独设计 | 搜索功能暂不实现 |
| 导出 API | 导出为 CSV / JSON | 暂不实现 |
| 并发写入 | 多个 journey 同时处理时的并发控制 | 性能 |
| 数据清理策略 | 历程数据保留多久 | 存储 |

---

## 版本记录

| 版本 | 变更 |
|------|------|
| v1 | 初版：系统架构、数据接入规范、流程A/B实现伪代码、合并输出算法、AI语义处理接口、数据库DDL+索引、查询API（5个端点）、部署配置 |
| **v1.1** | **自查修正（11 项）：**<br>① 修复重放算法：一个 Version 含多个 mutation，聚合为一条操作记录而非多条<br>② 补 `lookup_page_id_at_time` 实现说明：维护 versioned_page_mapping 历史映射<br>③ 修复合并算法 `operation_source` 重复赋值<br>④ 补 `determine_operation_source` 逻辑：编辑记录节点如何从指纹比对结果取 operation_source<br>⑤ 修复 langfuse 节点 behavior 描述：从写死 "AI对话" 改为 `generate_ai_behavior_desc()` 根据操作类型生成<br>⑥ 补 langfuse 节点缺失的 file_id 字段<br>⑦ 修复重复提问检测：只与上一条比较，不回溯更早的<br>⑧ 修复 SQL 子查询 `outer_query.journey_id` 语法错误，改用 CTE<br>⑨ 补 uin/uid 说明：本方案数据已按同一用户过滤，两者相等<br>⑩ 补 helpfulness.rating 计算逻辑（后端实时算，不持久化）<br>⑪ `ai_no_tool_count` 字段在 user_behavior_journey 表新增（主方案未定义，后端补充） |
