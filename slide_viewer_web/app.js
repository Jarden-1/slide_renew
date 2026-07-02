/* ============================================================
 * app.js — UI 渲染 + 交互逻辑
 * ============================================================ */
(function () {
  'use strict';
  var DS = window.SlideDataSource;

  // ── 全局状态 ──
  var state = {
    currentPage: null,      // 当前选中 page_num (1-based)
    filter: 'all',          // all | human | ai | page
    search: '',
    groups: [],             // 当前页的编辑组
    selectedGroup: null,    // 选中组对象
    selectedStepIdx: null,  // 选中步骤索引
    canvasState: 'latest',  // latest | before | after | op_before | op_after
    highlightIds: [],       // 高亮 shape_id
  };

  var el = {};

  // ── 工具函数 ──
  function $(id) { return document.getElementById(id); }
  function h(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function hhmmss(ts) {
    if (!ts) return '--:--:--';
    var m = String(ts).match(/(\d{2}):(\d{2}):(\d{2})/);
    return m ? m[0] : ts;
  }
  function truncate(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n) + '…' : s; }

  // ============================================================
  // 初始化
  // ============================================================
  async function init() {
    el.topbar = $('topbar');
    el.navList = $('nav-list');
    el.navCount = $('nav-count');
    el.pageSearch = $('page-search');
    el.canvasStage = $('canvas-stage');
    el.canvasPageTag = $('canvas-page-tag');
    el.canvasStatePill = $('canvas-state-pill');
    el.groupStats = $('group-stats');
    el.groupList = $('group-list');
    el.groupFilters = $('group-filters');
    el.detailPanel = $('detail-panel');
    el.statusbar = $('statusbar');

    showStatus('正在加载数据…');
    try {
      var r = await DS.load('./data.json');
      hideStatus();
      renderTopbar();
      renderNav();
      renderGroupStats();
      bindEvents();
      // 默认选中第一个有 AI 的页面，否则第一页
      var aiPage = DS.pageNav.find(function (p) { return p.ai_count > 0; });
      var startPage = aiPage ? aiPage.page_num : (DS.pageNav[0] && DS.pageNav[0].page_num) || 1;
      selectPage(startPage);

      // 调试用：?page=13&group=12&step=0&state=before  自动选中页+组+状态，便于截图验证
      try {
        var qs = new URLSearchParams(location.search);
        var p = parseInt(qs.get('page'));
        if (p) selectPage(p);
        var gi = parseInt(qs.get('group'));
        if (!isNaN(gi)) {
          var gs = DS.getGroupsForPage(state.currentPage);
          if (gs[gi]) selectGroup(gs[gi]);
          var si = parseInt(qs.get('step'));
          if (!isNaN(si)) selectStep(si);
        }
        var stParam = qs.get('state');
        if (stParam) setCanvasState(stParam);
      } catch (e) {}
    } catch (e) {
      showStatus('数据加载失败：' + e.message);
      el.topbar.innerHTML = '<div class="topbar-loading">数据加载失败：' + h(e.message) + '</div>';
    }
  }

  function showStatus(msg) { el.statusbar.textContent = msg; el.statusbar.classList.add('show'); }
  function hideStatus() { el.statusbar.classList.remove('show'); }

  // ============================================================
  // 顶部概览栏
  // ============================================================
  function renderTopbar() {
    var s = DS.session;
    var help = s.helpfulness || '中';
    var helpCls = help === '高' ? 'high' : (help === '低' ? 'low' : 'mid');
    el.topbar.innerHTML =
      '<div class="line1">' +
        '<span class="doc-icon">📊</span>' +
        '<span>操作还原</span>' +
        '<span class="sep">·</span>' +
        '<span>' + h(s.file_name) + '</span>' +
        '<span class="sep">·</span>' +
        '<span class="meta">文档ID ' + h(s.file_id) + '</span>' +
        '<span class="sep">·</span>' +
        '<span class="meta">用户ID ' + h(s.user_id) + '</span>' +
      '</div>' +
      '<div class="line2">' +
        '<span class="stat-pill">AI对话 <b>' + s.ai_total + '</b> 轮</span>' +
        '<span class="stat-pill exec">已执行 <b>' + s.ai_executed + '</b></span>' +
        '<span class="stat-pill fail">未生效 <b>' + s.ai_failed + '</b></span>' +
        '<span class="stat-pill cancel">被取消 <b>' + s.ai_canceled + '</b></span>' +
        '<span class="stat-pill">没调工具 <b>' + s.ai_no_tool + '</b></span>' +
        '<span class="stat-pill">执行率 <b>' + s.execution_rate + '%</b></span>' +
        '<span class="stat-pill help ' + helpCls + '">AI帮助度 ' + h(help) + '</span>' +
        '<span class="timerange">' + h(s.time_range_start) + ' ~ ' + h(s.time_range_end) + '</span>' +
      '</div>';
  }

  // ============================================================
  // 左栏页面导航
  // ============================================================
  function renderNav() {
    var pages = DS.pageNav.filter(function (p) {
      if (!state.search) return true;
      return String(p.page_num).indexOf(state.search) === 0 ||
             String(p.page_num).indexOf(state.search) >= 0;
    });
    el.navCount.textContent = '共 ' + DS.pageNav.length + ' 页' +
      (state.search ? '（筛选 ' + pages.length + '）' : '');

    var html = '';
    for (var i = 0; i < pages.length; i++) {
      var p = pages[i];
      var shapes = DS.getLatestShapes(p.page_num);
      var thumb = renderMiniSVG(shapes);
      var tags = '';
      if (p.edit_count > 0) tags += '<span class="tag edit">' + p.edit_count + ' 编辑</span>';
      if (p.ai_count > 0) tags += '<span class="tag ai">' + p.ai_count + ' AI</span>';
      if (DS.movedPages[p.page_num]) tags += '<span class="tag move">↕</span>';
      html +=
        '<div class="nav-item' + (state.currentPage === p.page_num ? ' active' : '') + '" data-page="' + p.page_num + '">' +
          '<div class="nav-thumb">' + thumb + '</div>' +
          '<div class="nav-item-main">' +
            '<div class="nav-item-num">' + p.page_num + '</div>' +
            '<div class="nav-item-tags">' + tags + '</div>' +
          '</div>' +
        '</div>';
    }
    el.navList.innerHTML = html || '<div class="group-list-empty">无匹配页面</div>';
  }

  // 缩略图 mini SVG
  function renderMiniSVG(shapes) {
    if (!shapes || !shapes.length) {
      return '<svg viewBox="0 0 960 540" preserveAspectRatio="none"><rect width="960" height="540" fill="#F3F4F6"/></svg>';
    }
    var body = '<rect width="960" height="540" fill="#FFFFFF"/>';
    for (var i = 0; i < shapes.length && i < 30; i++) {
      var s = shapes[i];
      var x = s.x || 0, y = s.y || 0, w = s.w || 0, hh = s.h || 0;
      if (s.type === 'image') {
        body += '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + hh + '" fill="#E5E7EB"/>';
      } else if (s.fill_color) {
        var op = (s.fill_alpha == null ? 100 : s.fill_alpha) / 100;
        body += '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + hh + '" fill="#' + s.fill_color + '" opacity="' + op + '"/>';
      } else if (s.text) {
        body += '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + hh + '" fill="#EEF2FF"/>';
      }
    }
    return '<svg viewBox="0 0 960 540" preserveAspectRatio="none">' + body + '</svg>';
  }

  // ============================================================
  // 中央画布
  // ============================================================
  function renderCanvas() {
    if (!state.currentPage) {
      el.canvasStage.innerHTML = '<div class="canvas-empty">选择左侧页面查看画布</div>';
      el.canvasPageTag.textContent = '第 — 页';
      el.canvasStatePill.classList.add('hidden');
      return;
    }
    el.canvasPageTag.textContent = '第 ' + state.currentPage + ' 页';

    var shapes = resolveCanvasShapes();
    if (!shapes || !shapes.length) {
      // 该页无快照
      el.canvasStage.classList.add('empty-stage');
      el.canvasStage.innerHTML = '<div class="canvas-empty">该页无形状快照</div>';
    } else {
      el.canvasStage.classList.remove('empty-stage');
      var svg = renderPageSVG(shapes, state.highlightIds);
      el.canvasStage.innerHTML = svg;
    }

    // 状态指示器
    var st = state.canvasState;
    if (st === 'before' || st === 'op_before') {
      el.canvasStatePill.className = 'state-pill before';
      el.canvasStatePill.textContent = '操作前';
      el.canvasStatePill.classList.remove('hidden');
    } else if (st === 'after' || st === 'op_after') {
      el.canvasStatePill.className = 'state-pill after';
      el.canvasStatePill.textContent = '操作后';
      el.canvasStatePill.classList.remove('hidden');
    } else {
      el.canvasStatePill.classList.add('hidden');
    }

    // 控制按钮态
    var hasGroup = !!state.selectedGroup;
    var hasStep = state.selectedStepIdx != null;
    $('btn-before').classList.toggle('active', st === 'before' || st === 'op_before');
    $('btn-after').classList.toggle('active', st === 'after' || st === 'op_after');
    $('btn-before').disabled = !hasGroup;
    $('btn-after').disabled = !hasGroup;
    // 选中步骤时，按钮文字提示"单步"
    $('btn-before').textContent = hasStep ? '⬅ 单步前' : '⬅ 操作前';
    $('btn-after').textContent = hasStep ? '单步后 ➡' : '操作后 ➡';
  }

  // 根据画布状态解析要渲染的 shapes
  function resolveCanvasShapes() {
    var latest = DS.getLatestShapes(state.currentPage);
    if (!state.selectedGroup) return latest;

    var g = state.selectedGroup;
    var steps = DS.expandSteps(g);
    var st = state.canvasState;

    // 复制最新快照
    var base = latest.map(function (s) { return Object.assign({}, s); });
    var byId = {};
    base.forEach(function (s) { byId[s.id] = s; });

    // 收集当前选中步骤涉及的 shape_id 在 before/after 里的位置/大小
    // 这样即使该 shape 在 latest 里已被删除，也能为高亮占位
    var phantomShapes = collectPhantomShapes(steps, st);

    // 单步操作
    if ((st === 'op_before' || st === 'op_after') && state.selectedStepIdx != null) {
      applyStepDelta(byId, steps[state.selectedStepIdx], st === 'op_after');
      mergePhantoms(base, byId, phantomShapes, [state.selectedStepIdx]);
      return base;
    }
    // 组 before：回退所有步骤到第一步之前
    if (st === 'before') {
      for (var i = steps.length - 1; i >= 0; i--) applyStepDelta(byId, steps[i], false);
      mergePhantoms(base, byId, phantomShapes, null);
      return base;
    }
    // 组 after / 默认：套用所有步骤 after
    for (var j = 0; j < steps.length; j++) applyStepDelta(byId, steps[j], true);
    mergePhantoms(base, byId, phantomShapes, null);
    return base;
  }

  // 从步骤的 before/after 里提取"只在某步存在/被删除"的形状位置信息
  function collectPhantomShapes(steps, st) {
    var map = {}; // sid -> {x,y,w,h,type,fill_color,fill_alpha,text,name}
    // 统计该 sid 出现位置的总览
    for (var i = 0; i < steps.length; i++) {
      var step = steps[i];
      var muts = step.kind === 'edit'
        ? ((step.node && step.node.mutations) || [])
        : stepShapeMutations(step); // AI 步骤
      for (var m = 0; m < muts.length; m++) {
        var mt = muts[m];
        var sid = mt.shape_id;
        if (!sid) continue;
        var src = mt.after || mt.before;
        if (!src) continue;
        if (map[sid]) continue;
        var x = pickNum(src, ['x', 'cx'], null);
        var y = pickNum(src, ['y', 'cy'], null);
        var w = pickNum(src, ['w', 'width'], null);
        var h = pickNum(src, ['h', 'height'], null);
        // 编辑/AI 的 src 是 spPr/xfrm 子对象，可能没有 x/y/w/h
        // 编辑 mutation 的 key_params 里更可能有
        var kp = mt.key_params || {};
        if (x == null) x = pickNum(kp, ['x', 'cx'], null);
        if (y == null) y = pickNum(kp, ['y', 'cy'], null);
        if (w == null) w = pickNum(kp, ['w', 'width'], null);
        if (h == null) h = pickNum(kp, ['h', 'height'], null);
        map[sid] = {
          id: sid,
          x: x, y: y, w: w, h: h,
          rotation: src.rotation || kp.rotation || 0,
          type: mt.shape_type || (step.kind === 'ai' ? 'shape' : 'shape'),
          fill_color: src.fill_color || kp.fill_color || '',
          fill_alpha: src.fill_alpha == null ? (kp.fill_alpha == null ? 100 : kp.fill_alpha) : src.fill_alpha,
          text: src.text || kp.text || '',
          name: src.name || kp.name || '',
        };
      }
    }
    return map;
  }

  function pickNum(obj, keys, def) {
    for (var i = 0; i < keys.length; i++) {
      var v = obj[keys[i]];
      if (typeof v === 'number') return v;
    }
    return def;
  }

  // 从 AI 步骤构造类 mutation 项
  function stepShapeMutations(step) {
    if (step.kind !== 'ai') return [];
    var d = step.data || {};
    var ers = d.exec_results || [];
    var out = [];
    for (var i = 0; i < ers.length; i++) {
      var er = ers[i];
      if (!er.sid) continue;
      var params = {};
      try { params = typeof er.params === 'string' ? JSON.parse(er.params) : (er.params || {}); } catch (x) {}
      out.push({
        shape_id: er.sid,
        after: { x:params.x, y:params.y, w:params.w, h:params.h,
                 fill_color:params.fill_color, fill_alpha:params.fill_alpha,
                 text:params.text, rotation:params.rotation },
        before: null
      });
    }
    return out;
  }

  // 把 phantom shapes 合并进 base（如果 byId 里没有就追加，让高亮有目标可定位）
  function mergePhantoms(base, byId, phantoms, onlyStepIdx) {
    if (!phantoms) return;
    var ids = Object.keys(phantoms);
    // 计算现有 base 内的"未占区"，给无坐标的 phantom 找空白区放占位框
    var taken = ids.map(function (sid) { return byId[sid]; }).filter(Boolean).map(function (s) { return { x: s.x || 0, y: s.y || 0, w: s.w || 0, h: s.h || 0 }; });
    var slot = findFreeSlot(taken, 200, 100);
    ids.forEach(function (sid) {
      if (byId[sid]) return;
      var p = phantoms[sid];
      var useX = p.x, useY = p.y, useW = p.w, useH = p.h;
      if (useX == null) { useX = slot.x; slot.x += 10; }
      if (useY == null) { useY = slot.y; }
      if (useW == null) useW = 200;
      if (useH == null) useH = 100;
      var phantom = Object.assign({}, p, {
        _phantom: true,
        _noCoord: p.x == null || p.y == null,
        x: useX, y: useY, w: useW, h: useH,
        fill_color: 'FECACA', // 浅红
        fill_alpha: 30,
      });
      base.push(phantom);
      byId[sid] = phantom;
    });
  }
  function findFreeSlot(taken, w, h) {
    // 简单策略：放在画布右上角空白处
    return { x: 700, y: 60 };
  }

  // 把某步的 before/after 值套到形状上（近似）
  function applyStepDelta(byId, step, useAfter) {
    if (!step) return;
    if (step.kind === 'edit') {
      var muts = (step.node && step.node.mutations) || [];
      for (var m = 0; m < muts.length; m++) {
        var mt = muts[m];
        var sid = mt.shape_id;
        var val = useAfter ? mt.after : mt.before;
        if (!sid || !byId[sid] || !val) continue;
        var s = byId[sid];
        if (val.text != null) s.text = val.text;
        if (val.fill_color != null) s.fill_color = val.fill_color;
        if (val.fill_alpha != null) s.fill_alpha = val.fill_alpha;
        ['x', 'y', 'w', 'h', 'rotation'].forEach(function (k) { if (val[k] != null) s[k] = val[k]; });
      }
    } else if (step.kind === 'ai') {
      var ers = (step.data && step.data.exec_results) || [];
      for (var e = 0; e < ers.length; e++) {
        var er = ers[e];
        if (!er.sid || !byId[er.sid]) continue;
        if (useAfter && er.params) {
          try {
            var pp = typeof er.params === 'string' ? JSON.parse(er.params) : er.params;
            if (pp.fill_color != null) byId[er.sid].fill_color = pp.fill_color;
            if (pp.fill_alpha != null) byId[er.sid].fill_alpha = pp.fill_alpha;
          } catch (x) {}
        }
      }
    }
  }

  // 主画布 SVG 渲染
  function renderPageSVG(shapes, highlightIds) {
    var hlSet = {};
    (highlightIds || []).forEach(function (id) { hlSet[id] = true; });

    var body = '<rect width="960" height="540" fill="#FFFFFF"/>';
    var overlays = '';
    for (var i = 0; i < shapes.length; i++) {
      var s = shapes[i];
      var x = s.x || 0, y = s.y || 0, w = s.w || 0, hh = s.h || 0;
      var rot = s.rotation || 0;
      var cx = x + w / 2, cy = y + hh / 2;
      var tf = rot ? ' transform="rotate(' + rot + ' ' + cx + ' ' + cy + ')"' : '';
      var op = (s.fill_alpha == null ? 100 : s.fill_alpha) / 100;

      var phantom = s._phantom;
      if (phantom) {
        // phantom shape：画淡红虚线占位框 + shape id 标签
        body += '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + hh +
          '" fill="rgba(220,38,38,0.06)" stroke="#DC2626" stroke-width="1.5" stroke-dasharray="6,4" rx="4"' + tf + '/>';
        var tag = '⚠ ' + s.id + (s._noCoord ? '（不在最新快照）' : '');
        body += '<text x="' + (x + 6) + '" y="' + (y + Math.min(hh - 4, 14)) + '" font-size="10" fill="#DC2626" font-family="JetBrains Mono"' + tf + '>' + h(truncate(tag, 36)) + '</text>';
      } else if (s.type === 'image') {
        body += '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + hh + '" fill="#E5E7EB" stroke="#D1D5DB"' + tf + '/>';
        body += '<text x="' + cx + '" y="' + cy + '" text-anchor="middle" dominant-baseline="middle" font-size="20" fill="#9CA3AF">🖼</text>';
      } else if (s.type === 'shape' || s.type === 'group' || s.type === 'table') {
        var fill = s.fill_color ? '#' + s.fill_color : 'none';
        var stroke = s.fill_color ? 'none' : '#D1D5DB';
        body += '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + hh + '" fill="' + fill + '" opacity="' + op + '" stroke="' + stroke + '"' + tf + '/>';
        if (s.text) {
          var tcolor = s.fill_color ? contrastColor(s.fill_color) : '#374151';
          body += '<text x="' + (x + 5) + '" y="' + (y + 16) + '" font-size="13" fill="' + tcolor + '"' + tf + '>' + h(truncate(oneline(s.text), 40)) + '</text>';
        }
      }

      // 高亮脉冲
      if (hlSet[s.id]) {
        overlays += '<rect class="hl-rect" x="' + (x - 3) + '" y="' + (y - 3) + '" width="' + (w + 6) + '" height="' + (hh + 6) +
          '" fill="none" stroke="#DC2626" stroke-width="3" rx="4"' + tf + '><title>' + h(s.name || s.id) + '</title></rect>';
      }
    }
    return '<svg viewBox="0 0 960 540" preserveAspectRatio="xMidYMid meet">' + body + overlays + '</svg>';
  }

  function oneline(s) { return String(s || '').replace(/[\r\n]+/g, ' '); }
  function contrastColor(hex) {
    hex = String(hex).replace('#', '');
    if (hex.length !== 6) return '#111827';
    var r = parseInt(hex.slice(0, 2), 16), g = parseInt(hex.slice(2, 4), 16), b = parseInt(hex.slice(4, 6), 16);
    var lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return lum > 0.6 ? '#111827' : '#FFFFFF';
  }

  // ============================================================
  // 右栏编辑组速览
  // ============================================================
  function renderGroupStats() {
    // 全局统计（所有组）
    var human = 0, ai = 0, move = 0;
    DS.pageNav.forEach(function (p) {
      // 用 timeline 全量统计更准，这里按类型
    });
    // 用 timeline 直接统计
    DS.timeline.forEach(function (it) {
      if (it.type === 'ai') ai++;
      else if (it.type === 'edit') {
        human++;
        var nodes = (it.data && it.data.nodes) || [];
        for (var n = 0; n < nodes.length; n++) {
          var muts = nodes[n].mutations || [];
          for (var m = 0; m < muts.length; m++) {
            if (['Type_move_page', 'Type_add_page', 'Type_remove_page'].indexOf(muts[m].type) >= 0) { move++; }
          }
        }
      }
    });
    el.groupStats.innerHTML =
      '<span class="gstat human">🧑 ' + human + ' 人工</span>' +
      '<span class="gstat ai">🤖 ' + ai + ' AI</span>' +
      '<span class="gstat move">↕ ' + move + ' 页面</span>';
  }

  function renderGroupList() {
    var groups = state.groups.filter(function (g) {
      if (state.filter === 'all') return true;
      if (state.filter === 'human') return g.hasHuman && !g.hasAi;
      if (state.filter === 'ai') return g.hasAi;
      if (state.filter === 'page') return g.hasPage;
      return true;
    });

    if (!groups.length) {
      el.groupList.innerHTML = '<div class="group-list-empty">该页无匹配编辑组</div>';
      return;
    }
    var html = '';
    for (var i = 0; i < groups.length; i++) {
      var g = groups[i];
      var isActive = state.selectedGroup === g;
      var pageTagCls = g.pageIndices.length > 1 ? 'multi' : 'single';
      var pageTag = g.pageIndices.length > 1
        ? '跨' + g.pageIndices.length + '页'
        : '第 ' + (g.pageIndices[0] || state.currentPage) + ' 页';
      var abn = groupAbnormal(g);
      html +=
        '<div class="gcard' + (isActive ? ' active' : '') + '" data-gidx="' + state.groups.indexOf(g) + '">' +
          (abn ? '<span class="gcard-abn">' + abn + '</span>' : '') +
          '<div class="gcard-top">' +
            '<span class="gcard-time">' + hhmmss(g.startTime) + '</span>' +
            '<span class="gcard-icon">' + g.icon + '</span>' +
          '</div>' +
          '<div><span class="gcard-page ' + pageTagCls + '">' + pageTag + '</span></div>' +
          '<div class="gcard-summary">' + g.stepCount + (g.hasAi ? ' AI' : ' 人工') + ' · ' + h(g.summary || '操作') + '</div>' +
        '</div>';
    }
    el.groupList.innerHTML = html;
  }

  function groupAbnormal(g) {
    for (var i = 0; i < g.items.length; i++) {
      var it = g.items[i];
      if (it.type === 'ai' && it.data) {
        if (it.data.status === 'failed') return '⚠️';
        if (it.data.status === 'canceled') return '⚠️';
        if (it.data.status === 'no_tool') return '❌';
        if (it.data.latency > 30) return '⏱️';
      }
    }
    return '';
  }

  // ============================================================
  // 底部详情
  // ============================================================
  function renderDetail() {
    var g = state.selectedGroup;
    if (!g) {
      el.detailPanel.innerHTML =
        '<div class="detail-empty">' +
          '<div class="detail-empty-icon">📋</div>' +
          '<div class="detail-empty-title">请从右侧选择编辑组</div>' +
          '<div class="detail-empty-sub">画布会显示对应状态，下方展开该组的所有细节操作</div>' +
        '</div>';
      return;
    }
    var steps = DS.expandSteps(g);
    var head =
      '<div class="detail-head">' +
        '<div class="detail-head-row">' +
          '<div>' +
            '<div class="detail-head-title">编辑组 ' + hhmmss(g.startTime) + ' ~ ' + hhmmss(g.endTime) +
              ' · 第 ' + (g.pageIndices[0] || state.currentPage) + ' 页</div>' +
            '<div class="detail-head-sub">共 ' + steps.length + ' 步操作</div>' +
          '</div>' +
          '<button class="detail-close" id="detail-close">✕ 收起</button>' +
        '</div>' +
      '</div>' +
      '<div class="detail-statebar">' +
        '<span class="label">画布状态：</span>' +
        '<button class="cbtn" data-cstate="before">⬅ 操作前</button>' +
        '<button class="cbtn" data-cstate="after">操作后 ➡</button>' +
        '<button class="cbtn" data-cstate="latest">↻ 回到最新</button>' +
      '</div>';

    var body = '<div class="detail-body">';
    for (var i = 0; i < steps.length; i++) {
      body += renderStep(steps[i], i);
    }
    body += '</div>';
    el.detailPanel.innerHTML = head + body;
  }

  function renderStep(step, idx) {
    if (step.kind === 'ai') return renderAiStep(step, idx);
    return renderEditStep(step, idx);
  }

  function renderAiStep(step, idx) {
    var d = step.data;
    var active = state.selectedStepIdx === idx;
    var abn = '';
    if (d.status === 'failed') abn = '<span class="step-abn" title="未生效">⚠️</span>';
    else if (d.status === 'canceled') abn = '<span class="step-abn" title="被取消">⚠️</span>';
    else if (d.status === 'no_tool') abn = '<span class="step-abn" title="未调用工具">❌</span>';
    else if (d.latency > 30) abn = '<span class="step-abn" title="耗时过长">⏱️</span>';

    var shapeChip = '';
    var sids = DS.stepShapeIds(step);
    if (sids.length > 1) shapeChip = '<span class="shape-chip">多形状</span>';
    else if (sids.length === 1) shapeChip = '<span class="shape-chip">' + h(sids[0]) + '</span>';

    var head =
      '<div class="step-head" data-step="' + idx + '">' +
        '<span class="step-num ai">' + (idx + 1) + '</span>' +
        '<span class="step-time">' + hhmmss(step.ts) + '</span>' +
        '<span class="step-type-chip ai">AI 执行</span>' +
        shapeChip + abn +
        (d.has_click_evidence ? '<span class="step-abn" title="前端点击已印证">📩</span>' : '') +
        '<span class="step-hint">点击高亮画布</span>' +
      '</div>';

    var body = '<div class="step-body">';
    // 1. 用户提问
    body += '<div class="block q"><div class="block-title">💬 用户提问</div>' +
            '<div class="qtext">' + h(d.question || '（无）') + '</div></div>';
    // 2. AI 执行步骤
    var tcs = d.tool_calls || [];
    if (tcs.length) {
      body += '<div class="block steps"><div class="block-title">⚙️ AI 执行的操作（共 ' + tcs.length + ' 步）' +
              (d.latency ? ' · 工具耗时 ' + d.latency.toFixed(1) + ' 秒' : '') + '</div>';
      for (var t = 0; t < tcs.length; t++) {
        var tc = tcs[t];
        var chips = '';
        var pm = tc.params || {};
        for (var k in pm) {
          if (!pm.hasOwnProperty(k)) continue;
          if (k === 'file_id') continue;
          chips += '<span class="param-chip">' + h(k) + ': ' + h(truncate(String(pm[k]), 24)) + '</span> ';
        }
        body += '<div class="tool-row"><span class="tool-idx">' + (t + 1) + '.</span>' +
                '<span class="tool-name">' + h(DS.toolName(tc.name)) + '</span>' +
                '<span class="tool-time">' + hhmmss(tc.start_time) + '</span></div>' +
                '<div class="tool-row" style="padding-left:16px">' + chips + '</div>';
      }
      body += '</div>';
    }
    // 3. AI 回复
    if (d.ai_reply) {
      var rid = 'reply-' + idx;
      body += '<div class="block reply"><div class="block-title">🤖 AI 回复</div>' +
              '<div class="reply-pre" id="' + rid + '">' + h(truncate(d.ai_reply, 600)) + '</div>' +
              (d.ai_reply.length > 300 ? '<span class="reply-toggle" data-reply="' + rid + '">展开全部 ▾</span>' : '') +
              '</div>';
    }
    // 4. 执行结果
    var ers = d.exec_results || [];
    if (ers.length) {
      body += '<div class="block exec"><div class="block-title">✓ 执行结果（在编辑记录中已确认）</div>';
      for (var e = 0; e < ers.length; e++) {
        var er = ers[e];
        if (er.status === 'matched') {
          body += '<div class="exec-row"><span class="ok">✓</span><span class="exec-diff">' + h(er.diff_desc || er.desc || '已匹配') + '</span></div>';
          if (er.ver) body += '<div class="exec-ver">版本 V' + er.ver + (er.ts ? ' · ' + hhmmss(er.ts) : '') + '</div>';
        } else {
          body += '<div class="exec-row"><span class="warn">⚠️</span><span>未在编辑记录中找到</span></div>';
        }
      }
      body += '</div>';
    } else if (d.status === 'failed') {
      body += '<div class="block exec" style="background:var(--badge-failed-bg)"><div class="exec-row"><span class="warn">⚠️</span><span>AI 未生效：未匹配到编辑记录</span></div></div>';
    } else if (d.status === 'no_tool') {
      body += '<div class="block reply"><div class="exec-row"><span>❌</span><span>AI 仅回复文字，未调用工具</span></div></div>';
    }
    // 5. 关联人工编辑
    var ces = d.concurrent_edits || [];
    if (ces.length) {
      body += '<div class="block concurrent"><div class="block-title">⚡ AI 操作前后 60 秒内的人工编辑（' + ces.length + ' 条）</div>';
      for (var c = 0; c < ces.length; c++) {
        var ce = ces[c];
        var m0 = (ce.mutations && ce.mutations[0]) || {};
        body += '<div class="ce-row"><span class="ce-tag">[人工]</span>' +
                '<span>' + h(ce.relative_time || '') + '</span>' +
                '<span>' + h(m0.desc || '编辑') + '</span>' +
                '<span>' + h(m0.shape_id || '') + '</span>' +
                '<span>V' + (ce.version || '') + '</span></div>';
      }
      body += '</div>';
    }
    body += '</div>';

    return '<div class="step' + (active ? ' active' : '') + '">' + head + body + '</div>';
  }

  function renderEditStep(step, idx) {
    var node = step.node;
    var muts = node.mutations || [];
    var m0 = muts[0] || {};
    var active = state.selectedStepIdx === idx;

    var shapeChip = m0.shape_id ? '<span class="shape-chip">#' + h(m0.shape_id) + '</span>' : '';
    if (muts.length > 1) shapeChip = '<span class="shape-chip">多形状</span>';

    var head =
      '<div class="step-head" data-step="' + idx + '">' +
        '<span class="step-num human">' + (idx + 1) + '</span>' +
        '<span class="step-time">' + hhmmss(step.ts) + '</span>' +
        '<span class="step-type-chip ' + (isPageMut(m0.type) ? 'page' : 'human') + '">' + h(m0.desc || m0.type) + '</span>' +
        shapeChip +
        '<span class="step-hint">点击高亮画布</span>' +
      '</div>';

    var body = '<div class="step-body">' + renderMutation(m0);
    if (muts.length > 1) {
      var eid = 'mut-extra-' + idx;
      body += '<span class="mut-more" data-mutextra="' + eid + '">+' + (muts.length - 1) + ' 处变更 ▾</span>' +
              '<div class="mut-extra hidden" id="' + eid + '">';
      for (var m = 1; m < muts.length; m++) body += renderMutation(muts[m]);
      body += '</div>';
    }
    body += '</div>';

    return '<div class="step' + (active ? ' active' : '') + '">' + head + body + '</div>';
  }

  function isPageMut(t) { return ['Type_move_page', 'Type_add_page', 'Type_remove_page'].indexOf(t) >= 0; }

  function renderMutation(mt) {
    var out = '<div class="mut-desc">' + h(mt.desc || mt.type) + '</div>';

    // 页面操作
    if (mt.type === 'Type_move_page') {
      var kp = mt.key_params || {};
      var src = (kp.srcIndex != null ? kp.srcIndex + 1 : (mt.before && mt.before.srcIndex != null ? mt.before.srcIndex + 1 : '?'));
      var dst = (kp.destIndex != null ? kp.destIndex + 1 : (mt.after && mt.after.destIndex != null ? mt.after.destIndex + 1 : '?'));
      out += '<div class="diff-box new">移动页面顺序：第 ' + src + ' 页 → 第 ' + dst + ' 页</div>';
      return out;
    }
    if (mt.type === 'Type_add_page' || mt.type === 'Type_remove_page') {
      var kp2 = mt.key_params || {};
      out += '<div class="diff-box new">' + (mt.type === 'Type_add_page' ? '添加' : '删除') +
             '页面：第 ' + ((kp2.index != null ? kp2.index + 1 : '?')) + ' 页</div>';
      return out;
    }

    // 文本 diff
    if (mt.before && mt.before.text != null || mt.after && mt.after.text != null) {
      out += '<div class="diff-row">';
      if (mt.before && mt.before.text != null)
        out += '<div class="diff-box old"><span class="diff-label">原</span>' + h(truncate(oneline(mt.before.text), 120)) + '</div>';
      if (mt.after && mt.after.text != null)
        out += '<div class="diff-box new"><span class="diff-label">新</span>' + h(truncate(oneline(mt.after.text), 120)) + '</div>';
      out += '</div>';
      return out;
    }

    // 属性/变换 diff
    var keys = ['fill_color', 'fill_alpha', 'x', 'y', 'w', 'h', 'rotation'];
    var oldChips = '', newChips = '', has = false;
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      var bv = mt.before && mt.before[k], av = mt.after && mt.after[k];
      if (bv == null && av == null) continue;
      has = true;
      if (bv != null) oldChips += '<span class="param-chip">' + k + ': ' + h(bv) + '</span> ';
      if (av != null) newChips += '<span class="param-chip">' + k + ': ' + h(av) + '</span> ';
    }
    if (has) {
      out += '<div class="diff-row">';
      if (oldChips) out += '<div class="diff-box old"><span class="diff-label">原</span>' + oldChips + '</div>';
      if (newChips) out += '<div class="diff-box new"><span class="diff-label">新</span>' + newChips + '</div>';
      out += '</div>';
      return out;
    }

    // key_params 兜底
    if (mt.key_params && Object.keys(mt.key_params).length) {
      var chips = '';
      for (var kk in mt.key_params) {
        if (!mt.key_params.hasOwnProperty(kk)) continue;
        chips += '<span class="param-chip">' + h(kk) + ': ' + h(truncate(oneline(String(mt.key_params[kk])), 30)) + '</span> ';
      }
      out += '<div class="kv-chips">' + chips + '</div>';
    }
    return out;
  }

  // ============================================================
  // 交互动作
  // ============================================================
  function selectPage(pageNum) {
    state.currentPage = pageNum;
    state.selectedGroup = null;
    state.selectedStepIdx = null;
    state.canvasState = 'latest';
    state.highlightIds = [];
    state.groups = DS.getGroupsForPage(pageNum);
    renderNav();
    renderCanvas();
    renderGroupList();
    renderDetail();
    // 滚动左栏到当前页
    var active = el.navList.querySelector('.nav-item.active');
    if (active) active.scrollIntoView({ block: 'nearest' });
  }

  function selectGroup(group) {
    state.selectedGroup = group;
    state.selectedStepIdx = null;
    state.canvasState = 'after';
    state.highlightIds = DS.groupShapeIds(group);
    renderGroupList();
    renderDetail();
    renderCanvas();
  }

  function selectStep(idx) {
    state.selectedStepIdx = idx;
    var steps = DS.expandSteps(state.selectedGroup);
    state.highlightIds = DS.stepShapeIds(steps[idx]);
    state.canvasState = 'op_after';
    renderDetail();
    renderCanvas();
  }

  function setCanvasState(cs) {
    if (cs === 'latest') {
      state.selectedGroup = null;
      state.selectedStepIdx = null;
      state.canvasState = 'latest';
      state.highlightIds = [];
      renderGroupList();
      renderDetail();
    } else if (cs === 'before' || cs === 'after') {
      // 组级 before/after：清除单步选中
      state.canvasState = cs;
      state.selectedStepIdx = null;
      if (state.selectedGroup) state.highlightIds = DS.groupShapeIds(state.selectedGroup);
    } else {
      // op_before / op_after：单步模式
      state.canvasState = cs;
      if (state.selectedStepIdx != null) {
        var steps = DS.expandSteps(state.selectedGroup);
        state.highlightIds = DS.stepShapeIds(steps[state.selectedStepIdx]);
      }
    }
    renderCanvas();
  }

  function navigatePage(dir) {
    var list = DS.pageNav;
    var i = list.findIndex(function (p) { return p.page_num === state.currentPage; });
    if (i < 0) return;
    var ni = i + dir;
    if (ni < 0 || ni >= list.length) return;
    selectPage(list[ni].page_num);
  }

  // ============================================================
  // 事件绑定
  // ============================================================
  function bindEvents() {
    // 左栏页面点击
    el.navList.addEventListener('click', function (e) {
      var item = e.target.closest('.nav-item');
      if (item) selectPage(Number(item.dataset.page));
    });
    // 搜索
    el.pageSearch.addEventListener('input', function (e) {
      state.search = e.target.value.trim();
      renderNav();
    });
    // 右栏筛选
    el.groupFilters.addEventListener('click', function (e) {
      var chip = e.target.closest('.chip');
      if (!chip) return;
      state.filter = chip.dataset.filter;
      el.groupFilters.querySelectorAll('.chip').forEach(function (c) { c.classList.remove('active'); });
      chip.classList.add('active');
      renderGroupList();
    });
    // 右栏组卡片点击
    el.groupList.addEventListener('click', function (e) {
      var card = e.target.closest('.gcard');
      if (!card) return;
      var g = state.groups[Number(card.dataset.gidx)];
      if (g) selectGroup(g);
    });
    // 底部详情事件委托
    el.detailPanel.addEventListener('click', function (e) {
      var close = e.target.closest('#detail-close');
      if (close) { setCanvasState('latest'); return; }
      var cs = e.target.closest('[data-cstate]');
      if (cs) { setCanvasState(cs.dataset.cstate); return; }
      var sh = e.target.closest('.step-head');
      if (sh) { selectStep(Number(sh.dataset.step)); return; }
      var rt = e.target.closest('[data-reply]');
      if (rt) {
        var pre = document.getElementById(rt.dataset.reply);
        pre.classList.toggle('expanded');
        rt.textContent = pre.classList.contains('expanded') ? '收起 ▴' : '展开全部 ▾';
        return;
      }
      var mx = e.target.closest('[data-mutextra]');
      if (mx) {
        var ex = document.getElementById(mx.dataset.mutextra);
        ex.classList.toggle('hidden');
        return;
      }
    });
    // 画布控制按钮
    $('btn-before').addEventListener('click', function () { if (state.selectedGroup) setCanvasState('before'); });
    $('btn-after').addEventListener('click', function () { if (state.selectedGroup) setCanvasState('after'); });
    $('btn-latest').addEventListener('click', function () { setCanvasState('latest'); });
    $('btn-prev').addEventListener('click', function () { navigatePage(-1); });
    $('btn-next').addEventListener('click', function () { navigatePage(1); });
    // 键盘翻页
    document.addEventListener('keydown', function (e) {
      if (e.target.tagName === 'INPUT') return;
      if (e.key === 'ArrowLeft') navigatePage(-1);
      else if (e.key === 'ArrowRight') navigatePage(1);
    });
  }

  // 启动
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
