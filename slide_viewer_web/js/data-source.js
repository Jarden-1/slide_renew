/* ============================================================
 * data-source.js — 数据加载 / 标准化 / 查询
 * IIFE 模式，挂载到 window.SlideDataSource
 * ============================================================ */
(function (global) {
  'use strict';

  // 工具名 → 中文
  var TOOL_DICT = {
    'mcp__slide-mcp__slide_get_page_info': '读取页面信息',
    'mcp__slide-mcp__slide_set_shape_properties': '设置形状属性',
    'mcp__slide-mcp__slide_get_info': '获取文档信息',
    'mcp__slide-mcp__slide_transform_shape': '变换形状',
    'mcp__slide-mcp__slide_set_text_data': '设置文字数据',
    'mcp__slide-mcp__slide_add_shape': '添加形状',
    'mcp__slide-mcp__slide_remove_shape': '删除形状',
    'mcp__slide-mcp__slide_move_page': '移动页面',
  };

  var CLUSTER_GAP_MS = 90 * 1000; // 90s 聚类间隔

  function toolName(raw) {
    if (TOOL_DICT[raw]) return TOOL_DICT[raw];
    // 兜底：去前缀
    var m = String(raw || '').replace(/^mcp__slide-mcp__slide_/, '').replace(/_/g, ' ');
    return m || raw;
  }

  var DataSource = {
    raw: null,
    session: null,
    pageNav: [],
    timeline: [],
    // page_num(1-based) -> 该页涉及的 timeline 项
    pageIndex: {},
    // page_num -> 该页最新 shapes 快照
    pageLatestShapes: {},
    // 被移动过的 page_num 集合
    movedPages: {},

    /**
     * 数据加载策略：传入 URL → /api/v1/journey/data → ./data.json
     */
    load: async function (url) {
      var candidates = [];
      if (url) candidates.push(url);
      candidates.push('/api/v1/journey/data');
      candidates.push('./data.json');

      var lastErr = null;
      for (var i = 0; i < candidates.length; i++) {
        try {
          var res = await fetch(candidates[i]);
          if (!res.ok) throw new Error('HTTP ' + res.status);
          var json = await res.json();
          this._ingest(json);
          return { source: candidates[i], ok: true };
        } catch (e) {
          lastErr = e;
        }
      }
      throw lastErr || new Error('无法加载数据');
    },

    _ingest: function (json) {
      this.raw = json;
      this.session = json.session || {};
      this.pageNav = json.page_nav || [];
      this.timeline = (json.timeline || []).slice();
      // 时间排序
      this.timeline.sort(function (a, b) {
        return (a.timestamp_ms || 0) - (b.timestamp_ms || 0);
      });
      this._buildIndex();
    },

    _buildIndex: function () {
      var idx = {}, latest = {}, moved = {};
      var tl = this.timeline;

      for (var i = 0; i < tl.length; i++) {
        var item = tl[i];
        var pages = this._itemPages(item);
        for (var p = 0; p < pages.length; p++) {
          var pn = pages[p];
          (idx[pn] = idx[pn] || []).push(item);
        }
        // 收集快照（edit 项带 page_snapshots）
        if (item.type === 'edit' && item.data && item.data.page_snapshots) {
          var snaps = item.data.page_snapshots;
          for (var key in snaps) {
            if (!snaps.hasOwnProperty(key)) continue;
            // page_snapshots 的 key 是 page_num(1-based)
            latest[key] = snaps[key].shapes || [];
          }
        }
        // 移动页面标记
        if (item.type === 'edit' && item.data && item.data.nodes) {
          var nodes = item.data.nodes;
          for (var n = 0; n < nodes.length; n++) {
            var muts = nodes[n].mutations || [];
            for (var m = 0; m < muts.length; m++) {
              if (muts[m].type === 'Type_move_page') {
                var mp = muts[m].key_params || muts[m].before || {};
                if (typeof muts[m].page_index === 'number') moved[muts[m].page_index + 1] = true;
                if (mp.srcIndex != null) moved[mp.srcIndex + 1] = true;
                if (mp.destIndex != null) moved[mp.destIndex + 1] = true;
              }
            }
          }
        }
      }
      this.pageIndex = idx;
      this.pageLatestShapes = latest;
      this.movedPages = moved;
    },

    // 一个 timeline 项涉及的 page_num 列表（1-based）
    _itemPages: function (item) {
      var set = {};
      if (item.type === 'edit' && item.data) {
        var pis = item.data.page_indices || [];
        for (var i = 0; i < pis.length; i++) set[pis[i] + 1] = true;
      } else if (item.type === 'ai' && item.data) {
        // AI 项从 tool_calls / exec_results 提取 page_index
        var tcs = item.data.tool_calls || [];
        for (var t = 0; t < tcs.length; t++) {
          var pi = tcs[t].params && tcs[t].params.page_index;
          if (typeof pi === 'number') set[pi + 1] = true;
        }
        var ers = item.data.exec_results || [];
        for (var e = 0; e < ers.length; e++) {
          if (typeof ers[e].page_index === 'number') set[ers[e].page_index + 1] = true;
        }
      }
      return Object.keys(set).map(Number).sort(function (a, b) { return a - b; });
    },

    // 该页的最新 shapes 快照（1-based page_num）
    getLatestShapes: function (pageNum) {
      return this.pageLatestShapes[String(pageNum)] || this.pageLatestShapes[pageNum] || [];
    },

    // 获取该页所有编辑组（按 90s 聚类），返回卡片模型数组
    getGroupsForPage: function (pageNum) {
      var items = (this.pageIndex[pageNum] || []).slice();
      items.sort(function (a, b) { return (a.timestamp_ms || 0) - (b.timestamp_ms || 0); });

      var groups = [];
      var cur = null;

      for (var i = 0; i < items.length; i++) {
        var it = items[i];
        // AI 单独成组
        if (it.type === 'ai') {
          if (cur) { groups.push(cur); cur = null; }
          groups.push(this._mkGroup([it], pageNum));
          continue;
        }
        // edit：与上一 edit 组 <90s 合并
        if (cur && cur._lastType === 'edit' &&
            (it.timestamp_ms - cur._lastMs) < CLUSTER_GAP_MS) {
          cur.items.push(it);
          cur._lastMs = it.timestamp_ms;
          this._recalcGroup(cur, pageNum);
        } else {
          if (cur) groups.push(cur);
          cur = this._mkGroup([it], pageNum);
        }
      }
      if (cur) groups.push(cur);
      return groups;
    },

    _mkGroup: function (items, pageNum) {
      var g = { items: items, pageNum: pageNum, _lastType: items[items.length - 1].type,
                _lastMs: items[items.length - 1].timestamp_ms };
      this._recalcGroup(g, pageNum);
      return g;
    },

    _recalcGroup: function (g, pageNum) {
      var items = g.items;
      var first = items[0], last = items[items.length - 1];
      g.startTs = first.timestamp_ms;
      g.endTs = last.timestamp_ms;
      g.startTime = first.timestamp;
      g.endTime = last.timestamp;

      var hasAi = false, hasHuman = false, hasPage = false;
      var summaryCount = {};
      var stepCount = 0;

      for (var i = 0; i < items.length; i++) {
        var it = items[i];
        if (it.type === 'ai') {
          hasAi = true; stepCount += 1;
          if (it.data && it.data.tool_calls) {
            for (var t = 0; t < it.data.tool_calls.length; t++) {
              var cn = toolName(it.data.tool_calls[t].name);
              summaryCount[cn] = (summaryCount[cn] || 0) + 1;
            }
          }
        } else if (it.type === 'edit' && it.data && it.data.nodes) {
          for (var n = 0; n < it.data.nodes.length; n++) {
            var muts = it.data.nodes[n].mutations || [];
            stepCount += 1;
            for (var m = 0; m < muts.length; m++) {
              var mt = muts[m];
              if (mt.source === 'edit' || true) hasHuman = true;
              if (mt.type === 'Type_move_page' || mt.type === 'Type_add_page' || mt.type === 'Type_remove_page') hasPage = true;
              var d = mt.desc || mt.type;
              summaryCount[d] = (summaryCount[d] || 0) + 1;
            }
          }
        }
      }
      g.type = hasAi ? 'ai' : 'edit';
      g.hasAi = hasAi; g.hasHuman = hasHuman; g.hasPage = hasPage;
      g.stepCount = stepCount;

      // 生成 summary 字符串
      var parts = [];
      for (var k in summaryCount) {
        if (summaryCount.hasOwnProperty(k)) parts.push(k + '(' + summaryCount[k] + ')');
      }
      g.summary = parts.slice(0, 4).join('、');
      g.icon = hasAi ? '🤖' : (hasPage ? '↕' : '🧑');
      g.pageIndices = this._groupPages(items);
    },

    _groupPages: function (items) {
      var set = {};
      for (var i = 0; i < items.length; i++) {
        var ps = this._itemPages(items[i]);
        for (var j = 0; j < ps.length; j++) set[ps[j]] = true;
      }
      return Object.keys(set).map(Number).sort(function (a, b) { return a - b; });
    },

    // 展开某组内所有"步骤"（AI 项本身 = 1步；edit 项每个 node = 1步）
    expandSteps: function (group) {
      var steps = [];
      var items = group.items;
      for (var i = 0; i < items.length; i++) {
        var it = items[i];
        if (it.type === 'ai') {
          steps.push({ kind: 'ai', ts: it.timestamp, tsMs: it.timestamp_ms, data: it.data });
        } else if (it.type === 'edit' && it.data && it.data.nodes) {
          for (var n = 0; n < it.data.nodes.length; n++) {
            var node = it.data.nodes[n];
            steps.push({ kind: 'edit', ts: node.timestamp, tsMs: node.timestamp_ms, node: node });
          }
        }
      }
      steps.sort(function (a, b) { return (a.tsMs || 0) - (b.tsMs || 0); });
      return steps;
    },

    // 收集一组涉及的所有 shape_id（用于高亮）
    groupShapeIds: function (group) {
      var set = {};
      var steps = this.expandSteps(group);
      for (var i = 0; i < steps.length; i++) {
        var ids = this.stepShapeIds(steps[i]);
        for (var j = 0; j < ids.length; j++) set[ids[j]] = true;
      }
      return Object.keys(set);
    },

    stepShapeIds: function (step) {
      var set = {};
      if (step.kind === 'ai') {
        var ers = (step.data && step.data.exec_results) || [];
        for (var e = 0; e < ers.length; e++) if (ers[e].sid) set[ers[e].sid] = true;
        var tcs = (step.data && step.data.tool_calls) || [];
        for (var t = 0; t < tcs.length; t++) {
          var sid = tcs[t].params && tcs[t].params.shape_id;
          if (sid) set[sid] = true;
        }
      } else if (step.kind === 'edit') {
        var muts = (step.node && step.node.mutations) || [];
        for (var m = 0; m < muts.length; m++) if (muts[m].shape_id) set[muts[m].shape_id] = true;
      }
      return Object.keys(set);
    },

    toolName: toolName,
  };

  global.SlideDataSource = DataSource;
})(window);
