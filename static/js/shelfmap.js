/*!
 * ShelfMap —— 驿站货架地图 + 多件取件最优路线（原生 SVG，零依赖）
 * =============================================================================
 *  依赖：static/js/shelfmap-layout.js（平面图几何与货架位置，README 说明如何替换）
 *
 *  用法
 *    var map = ShelfMap.mount('#shelfMap');
 *    map.focus('245');                       // 单件定位：高亮 + 从最近的门画路线
 *    map.plan(['245', '110', '301']);        // 多件：最近邻 + 2-opt 求最优顺序，画带序号的流程图
 *    map.markParcels([{ shelf_no:'245', pickup_code:'123456' }]);
 *    map.clear();
 *
 *  路线说明：平面图上标红的区域（中间三角走廊、货架之间的过道、右侧竖向通道）
 *  都是可走行的。本组件把整片场地离散成 6px 网格，货架/墙体/柜台为障碍，
 *  其余均为通道，因此画出来的折线天然沿过道行走，不会穿货架。
 */
(function (global) {
  'use strict';

  var L = global.ShelfLayout;
  if (!L) {
    console.error('[ShelfMap] 缺少 shelfmap-layout.js，请先引入布局文件');
    return;
  }

  var W = L.W, H = L.H;

  /* ============================ 1. 由布局生成格子 ============================ */

  var CELLS = [];      // { no, x, y, w, h, desc }
  var BY_NO = {};

  function addCell(no, x, y, w, h, desc, ang) {
    if (no == null || no === '') return;
    if (!isFinite(x) || !isFinite(y)) {          // 布局数据错了就别塞进来，免得整图崩掉
      console.warn('[ShelfMap] 货架 ' + no + ' 坐标无效，已跳过', x, y);
      return;
    }
    var key = String(no);
    if (BY_NO[key]) return;              // 同号只取第一处，避免重叠
    var c = { no: key, x: x, y: y, w: w, h: h, desc: desc, ang: ang || 0 };
    CELLS.push(c);
    BY_NO[key] = c;
  }

  /* --- 顶部标签区：逐格实测坐标表（一格一坐标，不再按列推算）--- */
  (L.TOP_BOXES || []).forEach(function (b) {
    addCell(b[0], b[1], b[2], b[3], b[4], '顶部标签格');
  });

  /* --- 左墙竖排 265~262 --- */
  (L.LEFT_WALL_BOX || []).forEach(function (b) {
    addCell(b[0], b[1], b[2], b[3], b[4], '西墙贴边竖排');
  });

  /* --- 西侧横排 261~257 --- */
  (L.WEST_ROW_BOX || []).forEach(function (b) {
    addCell(b[0], b[1], b[2], b[3], b[4], '西侧横排');
  });

  /* --- 右上 164~160 竖列 + 165 单格 --- */
  (L.EAST_TOP_BOX || []).forEach(function (b) {
    addCell(b[0], b[1], b[2], b[3], b[4], '东墙内侧上段竖排');
  });
  if (L.G165_BOX) addCell(165, L.G165_BOX[0], L.G165_BOX[1], L.G165_BOX[2], L.G165_BOX[3], '大件区左侧单格');

  /* --- 中部网格：左侧单列 + 右侧双号列 --- */
  (L.MID_LEFTS || []).forEach(function (col) {
    col.nos.forEach(function (no, i) {
      var y = col.ys ? col.ys[i] : L.MID_Y0 + i * L.MID_DY;
      addCell(no, col.x, y, col.w || L.CELL_W, col.h || L.CELL_H,
        '中部通道左列 · 上起第 ' + (i + 1) + ' 格');
    });
  });
  if (L.MID_LONE) {
    L.MID_LONE.nos.forEach(function (no, i) {
      addCell(no, L.MID_LONE.x, L.MID_LONE.y0 + i * L.MID_LONE.dy, L.MID_LONE.w || L.CELL_W, L.MID_LONE.h || L.CELL_H,
        '中部通道左列 · 上起第 ' + (i + 1) + ' 格');
    });
  }
  (L.MID_PAIRS || []).forEach(function (col, gi) {
    col.pairs.forEach(function (r, i) {
      var y = (L.MID_YS && L.MID_YS[i] != null) ? L.MID_YS[i] : L.MID_Y0 + i * L.MID_DY;
      var cw = col.pairW || L.CELL_W;
      var ch = (col.h || L.CELL_H);
      var lx = (col.lx && col.lx[0] != null) ? col.lx[0] : col.x;
      var rx = (col.lx && col.lx[1] != null) ? col.lx[1] : col.x + cw;
      var d = '中部第 ' + (gi + 1) + ' 列 · 上起第 ' + (i + 1) + ' 格';
      if (r[0] != null) addCell(r[0], lx, y, cw, ch, d + ' 左');
      if (r[1] != null) addCell(r[1], rx, y, cw, ch, d + ' 右');
    });
  });
  (L.MID_LAST || []).forEach(function (m) {
    addCell(m.no, m.x, m.y, L.CELL_W, 26.0, '中部最下一排单格');
  });
  (L.MID_L132 || []).forEach(function (b) {
    addCell(b[0], b[1], b[2], 16.4, 30.0, '中部 128 列左列下段');
  });

  (L.PILLAR_MARK || []).forEach(function (m) {
    addCell(m.no, m.x, m.y, m.w, m.h, '中部加粗红框单格');
  });

  /* --- 中部下段 --- */
  (L.LOW_COLS || []).forEach(function (blk, gi) {
    var y0 = blk.y0 != null ? blk.y0 : L.LOW_Y0;
    var dy = blk.dy || L.LOW_DY;
    blk.rows.forEach(function (r, i) {
      if (!r) return;
      var y = (blk.ys && blk.ys[i] != null) ? blk.ys[i] : y0 + i * dy;
      var cw = blk.pairW || L.CELL_W;
      var lx = (blk.lx && blk.lx[0] != null) ? blk.lx[0] : blk.x;
      var rx = (blk.lx && blk.lx[1] != null) ? blk.lx[1] : blk.x + cw;
      var d = '中部下方第 ' + (gi + 1) + ' 列 · 上起第 ' + (i + 1) + ' 格';
      if (r[0] != null) addCell(r[0], lx, y, cw, L.CELL_H, d + ' 左');
      if (r[1] != null) addCell(r[1], rx, y, cw, L.CELL_H, d + ' 右');
    });
    (blk.then || []).forEach(function (t, i) {
      var d2 = '中部下方第 ' + (gi + 1) + ' 列 · 下起第 ' + (i + 1) + ' 格';
      if (t.pair[0] != null) addCell(t.pair[0], blk.x, t.y, L.CELL_W, L.CELL_H, d2 + ' 左');
      if (t.pair[1] != null) addCell(t.pair[1], blk.x + L.CELL_W, t.y, L.CELL_W, L.CELL_H, d2 + ' 右');
    });
  });
  if (L.D37) addCell(L.D37.no, L.D37.x, L.D37.y, L.D37.w, L.D37.h, '斜排道路内侧单格');

  /* --- 顶部大框 266~281（逐格实测） --- */
  (L.TOP_HEAD_BOX || []).forEach(function (b) {
    addCell(b[0], b[1], b[2], b[3], b[4], '顶部大框');
  });

  /* --- 东墙内侧竖排 --- */
  L.PILLAR_A_NOS.forEach(function (no, i) {
    addCell(no, L.PILLAR_A_X, L.PILLAR_A_Y0 + i * L.PILLAR_A_DY, L.PILLAR_A_W, L.PILLAR_A_H, '东墙内侧上排');
  });
  L.PILLAR_B_NOS.forEach(function (no, i) {
    var y = L.PILLAR_B_Y ? L.PILLAR_B_Y[i] : L.PILLAR_B_Y0 + i * L.PILLAR_B_DY;
    addCell(no, L.PILLAR_B_X, y, L.PILLAR_B_W || L.PILLAR_W, L.PILLAR_B_H || 22,
      "东墙内侧下排");
  });
  (L.STAIR_BOX || []).forEach(function (b) {
    addCell(b[0], b[1], b[2], b[3], b[4], "柜台区右侧竖排");
  });
  L.MISC.forEach(function (m) {
    if (m.no === '500') return;           // 500 大件区不在 grid 里占格，只做背景标注
    addCell(m.no, m.x, m.y, m.w, m.h, m.desc);
  });
  (L.BOTTOM_EXTRA || []).forEach(function (no, i) {
    addCell(no, L.BOTTOM_X0 + i * L.BOTTOM_DX, L.BOTTOM_Y + 22, L.BOTTOM_W, L.BOTTOM_H, "西侧横排 · 下排");
  });
  L.DIAG_NOS.forEach(function (no, i) {
    addCell(no, L.DIAG_START.x + i * L.DIAG_DX, L.DIAG_START.y + i * L.DIAG_DY,
      L.DIAG_W, L.DIAG_H, '斜墙内侧斜排', L.DIAG_ANG);
  });
  L.DIAG2_NOS.forEach(function (no, i) {
    addCell(no, L.DIAG2_START.x + i * L.DIAG2_DX, L.DIAG2_START.y + i * L.DIAG2_DY,
      L.DIAG2_W, L.DIAG2_H, '底斜墙斜排', L.DIAG2_ANG);
  });

  /* ============================ 2. 寻路网格 ============================ */

  var GRID = 2;
  var COLS = Math.ceil(W / GRID), ROWS = Math.ceil(H / GRID);
  /* 行人半径：寻路时把障碍向外扩这么多，保证路线走在过道正中、不贴边 */
  var BODY_R = 1.8;

  function inPoly(x, y, poly) {
    var inside = false;
    for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      var xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
      if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  }

  function dist(ax, ay, bx, by) { var dx = ax - bx, dy = ay - by; return Math.sqrt(dx * dx + dy * dy); }

  var _grid = null;
  var _mainMask = null;   // 主连通分量：保证每个取件点都能从某个门走到

  function buildGrid() {
    if (_grid) return _grid;
    var g = new Uint8Array(COLS * ROWS);   // 1 = 障碍

    // 1) 场地外 = 障碍（三个门洞放行）
    for (var r = 0; r < ROWS; r++) {
      for (var c = 0; c < COLS; c++) {
        var px = c * GRID + GRID / 2, py = r * GRID + GRID / 2;
        var blocked = !inPoly(px, py, L.OUTER);
        if (blocked) {
          for (var gi = 0; gi < L.GATES.length; gi++) {
            if (dist(px, py, L.GATES[gi].x, L.GATES[gi].y) < 18) { blocked = false; break; }
          }
        }
        if (blocked) g[r * COLS + c] = 1;
      }
    }

    // 2) 内部楼板（墙体）= 障碍
    L.FLOORS.forEach(function (poly) {
      for (var r = 0; r < ROWS; r++) {
        for (var c = 0; c < COLS; c++) {
          if (g[r * COLS + c]) continue;
          if (inPoly(c * GRID + GRID / 2, r * GRID + GRID / 2, poly)) g[r * COLS + c] = 1;
        }
      }
    });

    // 3) 货架格 = 障碍（外扩行人半径，保证路线不压格子、不穿格）
    var nBox = 0;
    if (L.BOXES && L.BOXES.length) {
      /* 用自动识别出的 274 个真实红框作为障碍 —— 这是「路线穿货架」的根治办法：
         只要框在，任何路径都不可能从格子内部穿过，只能走框与框之间的过道 */
      L.BOXES.forEach(function (b) {
        markRect(g, b[0] - BODY_R, b[1] - BODY_R, b[2] + BODY_R * 2, b[3] + BODY_R * 2);
        nBox++;
      });
    }
    CELLS.forEach(function (cell) {
      markRect(g, cell.x - BODY_R, cell.y - BODY_R, cell.w + BODY_R * 2, cell.h + BODY_R * 2);
    });

    // 4) 验件台 / 刻蚀机 / 打印区 = 障碍
    markRect(g, L.DESK.x, L.DESK.y, L.DESK.w, L.DESK.h);
    markRect(g, L.MACHINE.x - L.MACHINE.r, L.MACHINE.y - L.MACHINE.r, L.MACHINE.r * 2, L.MACHINE.r * 2);
    markRect(g, L.PRINTER.x - 4, L.PRINTER.y - 4, L.PRINTER.w + 8, L.PRINTER.h + 8);

    _grid = g;
    _mainMask = computeMain(g);
    return g;
  }

  function markRect(g, x, y, w, h) {
    var c0 = Math.floor(x / GRID), c1 = Math.ceil((x + w) / GRID);
    var r0 = Math.floor(y / GRID), r1 = Math.ceil((y + h) / GRID);
    for (var r = Math.max(0, r0); r <= Math.min(ROWS - 1, r1); r++) {
      for (var c = Math.max(0, c0); c <= Math.min(COLS - 1, c1); c++) g[r * COLS + c] = 1;
    }
  }

  function isFree(g, c, r) {
    return c >= 0 && c < COLS && r >= 0 && r < ROWS && !g[r * COLS + c];
  }

  function nearestFree(g, x, y) {
    var c0 = Math.round(x / GRID), r0 = Math.round(y / GRID);
    if (isFree(g, c0, r0)) return [c0, r0];
    for (var rad = 1; rad < 24; rad++) {
      for (var dr = -rad; dr <= rad; dr++) {
        for (var dc = -rad; dc <= rad; dc++) {
          if (Math.abs(dr) !== rad && Math.abs(dc) !== rad) continue;
          if (isFree(g, c0 + dc, r0 + dr)) return [c0 + dc, r0 + dr];
        }
      }
    }
    return [c0, r0];
  }

  /* 主连通分量：以各门为种子做 4 邻接 BFS，取可达格最多的一片作为「主场地」。
     取件点必须落在这里，否则会落在被墙/框围死的孤岛，导致整条路线规划不出来。 */
  function computeMain(g) {
    var best = null, bestN = 0;
    var D4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    L.GATES.forEach(function (gt) {
      var k = nearestFree(g, gt.x, gt.y);
      var i = k[1] * COLS + k[0];
      if (g[i]) return;
      var mask = new Uint8Array(COLS * ROWS);
      var q = [i], n = 0;
      mask[i] = 1;
      while (q.length) {
        var cur = q.pop(); n++;
        var r = (cur / COLS) | 0, c = cur % COLS;
        for (var d = 0; d < 4; d++) {
          var nc = c + D4[d][0], nr = r + D4[d][1];
          if (nc < 0 || nc >= COLS || nr < 0 || nr >= ROWS) continue;
          var ni = nr * COLS + nc;
          if (!g[ni] && !mask[ni]) { mask[ni] = 1; q.push(ni); }
        }
      }
      if (n > bestN) { bestN = n; best = mask; }
    });
    return best || new Uint8Array(COLS * ROWS);
  }

  /* 把取件点吸附到主场地里的自由格：先就近找，找不到再向外螺旋搜 */
  function mainFree(g, x, y) {
    var k = nearestFree(g, x, y);
    var i = k[1] * COLS + k[0];
    if (_mainMask && _mainMask[i]) return k;
    var c0 = Math.round(x / GRID), r0 = Math.round(y / GRID);
    for (var rad = 1; rad < 120; rad++) {
      for (var dr = -rad; dr <= rad; dr++) {
        for (var dc = -rad; dc <= rad; dc++) {
          if (Math.abs(dr) !== rad && Math.abs(dc) !== rad) continue;
          var c = c0 + dc, r = r0 + dr;
          if (c < 0 || c >= COLS || r < 0 || r >= ROWS) continue;
          var idx = r * COLS + c;
          if (!g[idx] && _mainMask && _mainMask[idx]) return [c, r];
        }
      }
    }
    return k;
  }

  var DIRS = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
              [1, 1, 1.414], [1, -1, 1.414], [-1, 1, 1.414], [-1, -1, 1.414]];

  // Dijkstra（8 邻接，斜走代价 √2），返回 prev 数组与距离
  function search(g, start) {
    var N = COLS * ROWS;
    var distArr = new Float32Array(N).fill(Infinity);
    var prev = new Int32Array(N).fill(-1);
    var done = new Uint8Array(N);
    var s = start[1] * COLS + start[0];
    distArr[s] = 0;

    // 简易二叉堆
    var heap = [[0, s]];
    function push(d, i) {
      heap.push([d, i]);
      var k = heap.length - 1;
      while (k > 0) {
        var p = (k - 1) >> 1;
        if (heap[p][0] <= heap[k][0]) break;
        var t = heap[p]; heap[p] = heap[k]; heap[k] = t; k = p;
      }
    }
    function pop() {
      var top = heap[0], last = heap.pop();
      if (heap.length) {
        heap[0] = last;
        var k = 0;
        for (;;) {
          var l = k * 2 + 1, r = l + 1, m = k;
          if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
          if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
          if (m === k) break;
          var t = heap[k]; heap[k] = heap[m]; heap[m] = t; k = m;
        }
      }
      return top;
    }

    while (heap.length) {
      var cur = pop();
      var cd = cur[0], ci = cur[1];
      if (done[ci]) continue;
      done[ci] = 1;
      var cr = (ci / COLS) | 0, cc = ci % COLS;
      for (var d = 0; d < DIRS.length; d++) {
        var nc = cc + DIRS[d][0], nr = cr + DIRS[d][1];
        if (!isFree(g, nc, nr)) continue;
        // 斜走时不允许切角
        if (DIRS[d][0] && DIRS[d][1]) {
          if (!isFree(g, cc + DIRS[d][0], cr) || !isFree(g, cc, cr + DIRS[d][1])) continue;
        }
        var ni = nr * COLS + nc;
        var nd = cd + DIRS[d][2];
        if (nd < distArr[ni]) { distArr[ni] = nd; prev[ni] = ci; push(nd, ni); }
      }
    }
    return { prev: prev, dist: distArr };
  }

  function tracePath(tree, to) {
    var idx = to[1] * COLS + to[0];
    if (!isFinite(tree.dist[idx])) return [];
    var pts = [];
    while (idx >= 0) {
      pts.push([(idx % COLS) * GRID + GRID / 2, ((idx / COLS) | 0) * GRID + GRID / 2]);
      idx = tree.prev[idx];
    }
    return pts.reverse();
  }

  /* 取件点：站在货架「正前方」的过道里，而不是格子中间
   * 4 个方向各探一步，选「离框最近且真的是空地」的那个点；
   * 这样高亮圈会落在过道上，和图上红框不会错位。 */
  function pickupPoint(cell, g) {
    var cx = cell.x + cell.w / 2, cy = cell.y + cell.h / 2;
    var pad = 7;                       // 站在框外 7px
    var cands = [
      [cx, cell.y + cell.h + pad],     // 下
      [cx, cell.y - pad],              // 上
      [cell.x + cell.w + pad, cy],     // 右
      [cell.x - pad, cy]               // 左
    ];
    for (var i = 0; i < cands.length; i++) {
      var k = mainFree(g, cands[i][0], cands[i][1]);
      var px = k[0] * GRID + GRID / 2, py = k[1] * GRID + GRID / 2;
      // 必须真的靠近目标框，否则说明这个方向被墙/别的框堵死
      if (dist(px, py, cx, cy) < Math.max(cell.w, cell.h) + pad * 3) return [px, py];
    }
    var kk = mainFree(g, cx, cy + cell.h + pad);
    return [kk[0] * GRID + GRID / 2, kk[1] * GRID + GRID / 2];
  }

  function simplify(pts) {
    if (pts.length < 3) return pts;
    var out = [pts[0]];
    for (var i = 1; i < pts.length - 1; i++) {
      var a = pts[i - 1], b = pts[i], c = pts[i + 1];
      var cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      if (Math.abs(cross) > 0.9) out.push(b);
    }
    out.push(pts[pts.length - 1]);
    return out;
  }

  function pathLen(pts) {
    var s = 0;
    for (var i = 1; i < pts.length; i++) s += dist(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]);
    return s;
  }

  /* ============================ 3. 路线规划 ============================ */

  // 计算 a→b 的最短路径（带缓存）
  function makeRouter(g) {
    var trees = {};   // startIndex -> {prev,dist}
    function treeOf(pt) {
      var k = nearestFree(g, pt[0], pt[1]);
      var key = k[1] * COLS + k[0];
      if (!trees[key]) trees[key] = search(g, k);
      return trees[key];
    }
    return function route(a, b) {
      var ka = nearestFree(g, a[0], a[1]), kb = nearestFree(g, b[0], b[1]);
      var t = treeOf(a);
      var pts = tracePath(t, kb);
      if (!pts.length) return { pts: [], len: Infinity };
      pts[0] = a;
      pts[pts.length - 1] = b;
      return { pts: simplify(pts), len: pathLen(pts) };
    };
  }

  // 最近邻 + 2-opt
  function orderTargets(start, pts, cost) {
    var n = pts.length;
    if (n <= 1) return pts.map(function (_, i) { return i; });
    var left = [], order = [], cur = start;
    for (var i = 0; i < n; i++) left.push(i);
    while (left.length) {
      var bi = 0, bd = Infinity;
      for (var j = 0; j < left.length; j++) {
        var d = cost(cur, pts[left[j]]);
        if (d < bd) { bd = d; bi = j; }
      }
      var idx = left.splice(bi, 1)[0];
      order.push(idx);
      cur = pts[idx];
    }
    // 2-opt
    function total(o) {
      var s = cost(start, pts[o[0]]);
      for (var k = 1; k < o.length; k++) s += cost(pts[o[k - 1]], pts[o[k]]);
      return s;
    }
    var best = total(order), improved = true, guard = 0;
    while (improved && guard++ < 80) {
      improved = false;
      for (var a = 0; a < order.length - 1; a++) {
        for (var b = a + 1; b < order.length; b++) {
          var cand = order.slice(0, a).concat(order.slice(a, b + 1).reverse(), order.slice(b + 1));
          var t = total(cand);
          if (t < best - 0.5) { order = cand; best = t; improved = true; }
        }
      }
    }
    return order;
  }

  /* 完整规划：从最近的门进站，走完所有货架 */
  function plan(nos) {
    var g = buildGrid();
    var route = makeRouter(g);

    var items = [];
    nos.forEach(function (n) {
      var k = String(n);
      if (BY_NO[k]) items.push(BY_NO[k]);
    });
    if (!items.length) return null;

    var pts = items.map(function (c) { return pickupPoint(c, g); });
    // 选择离所有目标最"省"的门：取到各点路径和最小者
    var bestGate = L.GATES[0], bestSum = Infinity;
    var routerSingle = [];
    L.GATES.forEach(function (gate) {
      var sum = 0;
      for (var i = 0; i < pts.length; i++) sum += route([gate.x, gate.y], pts[i]).len;
      routerSingle.push(sum);
      if (sum < bestSum) { bestSum = sum; bestGate = gate; }
    });
    var start = [bestGate.x, bestGate.y];

    var order = orderTargets(start, pts, function (a, b) { return route(a, b).len; });

    var full = [], total = 0, cur = start, steps = [];
    for (var i = 0; i < order.length; i++) {
      var seg = route(cur, pts[order[i]]);
      if (!isFinite(seg.len)) continue;
      total += seg.len;
      full = full.concat(i === 0 ? seg.pts : seg.pts.slice(1));
      steps.push({
        order: steps.length + 1,          // 第几站（1 起）
        item: items[order[i]],            // 该站对应的货架格子
        at: pts[order[i]],
        dist: seg.len
      });
      cur = pts[order[i]];
    }

    return {
      gate: bestGate,
      path: simplify(full),
      length: total,
      steps: steps,
      items: steps.map(function (s) { return s.item; })
    };
  }

  /* ============================ 4. 绘制 ============================ */

  var PALETTE = [
    { fill: '#f2f8ff', stroke: '#d3e2f2', text: '#8496aa', label: '空闲' },
    { fill: '#dceeff', stroke: '#a9cef2', text: '#2f80ed', label: '少量' },
    { fill: '#c3ddff', stroke: '#7fb2ea', text: '#1b6fd0', label: '过半' },
    { fill: '#ffe4c2', stroke: '#efb067', text: '#b26a00', label: '接近满' },
    { fill: '#ffd0d0', stroke: '#eb5757', text: '#b63b3b', label: '已满' }
  ];

  function tone(cur, cap) {
    if (!cap) return 0;
    var r = cur / cap;
    if (r <= 0.001) return 0;
    if (r < 0.5) return 1;
    if (r < 0.85) return 2;
    if (r < 1) return 3;
    return 4;
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function pl(pts) { return pts.map(function (p) { return p[0].toFixed(1) + ',' + p[1].toFixed(1); }).join(' '); }

  function roundPath(pts, r) {
    if (pts.length < 2) return '';
    if (pts.length === 2) return 'M' + pts[0][0].toFixed(1) + ',' + pts[0][1].toFixed(1) + ' L' + pts[1][0].toFixed(1) + ',' + pts[1][1].toFixed(1);
    var d = 'M' + pts[0][0].toFixed(1) + ',' + pts[0][1].toFixed(1);
    for (var i = 1; i < pts.length - 1; i++) {
      var p0 = pts[i - 1], p1 = pts[i], p2 = pts[i + 1];
      var l1 = dist(p0[0], p0[1], p1[0], p1[1]) || 1, l2 = dist(p1[0], p1[1], p2[0], p2[1]) || 1;
      var rr = Math.min(r, l1 / 2, l2 / 2);
      var ax = p1[0] - (p1[0] - p0[0]) / l1 * rr, ay = p1[1] - (p1[1] - p0[1]) / l1 * rr;
      var bx = p1[0] + (p2[0] - p1[0]) / l2 * rr, by = p1[1] + (p2[1] - p1[1]) / l2 * rr;
      d += ' L' + ax.toFixed(1) + ',' + ay.toFixed(1) +
           ' Q' + p1[0].toFixed(1) + ',' + p1[1].toFixed(1) + ' ' + bx.toFixed(1) + ',' + by.toFixed(1);
    }
    var last = pts[pts.length - 1];
    return d + ' L' + last[0].toFixed(1) + ',' + last[1].toFixed(1);
  }

  /* ============================ 5. 组件 ============================ */

  function ShelfMap(el, options) {
    this.el = el;
    this.opts = options || {};
    this.used = {};
    this.active = null;
    this.result = null;      // 当前路线（单件或规划）
    this.parcels = [];
    this.timer = null;
    this.scale = 38;         // 平面图宽约 38 米，用于换算米数
  }

  ShelfMap.prototype.init = function () {
    var self = this;
    this.el.classList.add('sm-root');
    this.el.innerHTML =
      '<div class="sm-toolbar">' +
        '<div class="sm-search">' +
          '<input class="sm-input sm-locate-input" placeholder="单件定位：245 / 110 / 301" maxlength="8">' +
          '<button class="btn sm sm-locate" type="button">定位</button>' +
          '<span class="sm-search-sep"></span>' +
          '<input class="sm-input sm-plan-input" placeholder="多件规划：245,110,301">' +
          '<button class="btn sm sm-plan" type="button">规划路线</button>' +
        '</div>' +
        '<div class="sm-legend">' +
          PALETTE.map(function (p) {
            return '<span class="sm-lg"><i style="background:' + p.fill + ';border-color:' + p.stroke + '"></i>' + p.label + '</span>';
          }).join('') +
        '</div>' +
      '</div>' +
      '<div class="sm-body">' +
        '<div class="sm-canvas"></div>' +
        '<aside class="sm-panel"></aside>' +
      '</div>';

    this.canvas = this.el.querySelector('.sm-canvas');
    this.panel = this.el.querySelector('.sm-panel');
    this.input = this.el.querySelector('.sm-locate-input');
    this.planInput = this.el.querySelector('.sm-plan-input');

    this.el.querySelector('.sm-locate').addEventListener('click', function () {
      var v = self.input.value.trim();
      if (v) self.focus(v);
    });
    this.input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') self.el.querySelector('.sm-locate').click();
    });

    /* 多件最优路线规划：支持逗号 / 中文逗号 / 顿号 / 空格分隔 */
    function parseNos(v) {
      return String(v || '').split(/[,，、\s]+/).map(function (s) { return s.trim(); })
        .filter(function (s) { return !!s && !!BY_NO[s]; });
    }
    this.el.querySelector('.sm-plan').addEventListener('click', function () {
      var nos = parseNos(self.planInput.value);
      if (!nos.length) { self.planInput.focus(); return; }
      self.planInput.value = nos.join(',');
      self.planRoute(nos);
    });
    this.planInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') self.el.querySelector('.sm-plan').click();
    });

    this.render();
    this.loadUsage();

    if (this.opts.refreshMs) {
      this.timer = setInterval(function () { self.loadUsage(); }, this.opts.refreshMs);
    }
  };

  /* 占用数据：优先 options.loader；否则查 parcels 表（status=pending） */
  ShelfMap.prototype.loadUsage = function () {
    var self = this;
    var loader = this.opts.loader;
    var p;
    if (loader) {
      p = Promise.resolve(loader());
    } else if (typeof db !== 'undefined' && db && db.from) {
      p = db.from('parcels').select('shelf_no,status').eq('status', 'pending').then(function (r) {
        var cnt = {};
        (r.data || []).forEach(function (it) {
          if (it.shelf_no) cnt[String(it.shelf_no)] = (cnt[String(it.shelf_no)] || 0) + 1;
        });
        return cnt;
      });
    } else {
      p = Promise.resolve({});
    }
    p.then(function (cnt) {
      self.used = cnt || {};
      self.render();
      if (typeof self.opts.onReady === 'function') self.opts.onReady(self);
    }).catch(function () {
      self.used = {};
      self.render();
      if (typeof self.opts.onReady === 'function') self.opts.onReady(self);
    });
  };

  /* ---------- 绘制主图 ----------
   * 底图模式（默认）：直接用官方平面图 static/img/station-map.webp 做背景，
   *   在其上叠加「占用热力 / 定位高亮 / 路线」等交互图层，地图结构与图完全一致、一像素不改。
   * 矢量模式：LAYOUT.BASE_IMAGE 为空时的回退画法（纯 SVG 重建）。
   */
  var BASE_IMAGE = L.BASE_IMAGE || '';
  var BASE_ASPECT = L.BASE_ASPECT || 1.28;

  /* 底图铺满 viewBox（底图宽高比 1256:1610 与 680:850 略有出入，直接拉伸对齐） */

  function fmt(n) { return Number(n).toFixed(1); }

  /* 底图模式下画一个货架：只做描边 + 角标，不遮住底图上的红框和编号 */
  function cellOverlay(c, opt) {
    var x = fmt(c.x), y = fmt(c.y), w = fmt(c.w), h = fmt(c.h);
    var s = '';
    if (opt.fill) s += '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="2" fill="' + opt.fill + '" fill-opacity="' + opt.op + '" stroke="none"/>';
    if (opt.stroke) s += '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="2" fill="none" stroke="' + opt.stroke + '" stroke-width="' + opt.sw + '"/>';
    return s;
  }

  /* 找一个编号对应的「精确框」（自动识别/匹配来的），没有就退回按键坐标 */
  var BOXM = null;
  function boxOf(no) {
    return (L.BOXMAP && L.BOXMAP[no]) ? L.BOXMAP[no] : null;
  }

  ShelfMap.prototype.render = function () {
    var self = this;
    var out = [];
    var TONE_FILL = ['', 'rgba(47,128,237,.16)', 'rgba(47,128,237,.30)', 'rgba(242,153,74,.34)', 'rgba(235,87,87,.38)'];
    var TONE_STROKE = ['', '#a9cef2', '#7fb2ea', '#efb067', '#eb5757'];

    out.push('<svg class="sm-svg" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid meet" role="img" aria-label="驿站货架平面图">');
    out.push('<defs>' +
      '<marker id="smArrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto">' +
        '<path d="M0,0 L10,5 L0,10 z" fill="#f2994a"/></marker>' +
      '<marker id="smArrowBlue" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto">' +
        '<path d="M0,0 L10,5 L0,10 z" fill="#2f80ed"/></marker>' +
      '</defs>');

    if (BASE_IMAGE) {
      /* ===== 底图模式：原图铺满，交互图层叠在上面 ===== */
      out.push('<image href="' + BASE_IMAGE + '" x="0" y="0" width="' + W + '" height="' + H +
        '" preserveAspectRatio="none" style="pointer-events:none"/>');
    } else {
      /* ===== 矢量回退 ===== */
      out.push('<defs><linearGradient id="smFloor" x1="0" y1="0" x2="0" y2="1">' +
        '<stop offset="0%" stop-color="#ffffff"/><stop offset="100%" stop-color="#f7fbff"/></linearGradient></defs>');
      out.push('<rect x="0" y="0" width="' + W + '" height="' + H + '" fill="#eef3f9"/>');
      out.push('<polygon points="' + pl(L.OUTER) + '" fill="url(#smFloor)"/>');
      out.push('<polygon points="' + pl(L.OUTER) + '" fill="none" stroke="#dbe6f2" stroke-width="1"/>');
      L.FLOORS.forEach(function (poly) {
        out.push('<polygon points="' + pl(poly) + '" fill="#94a1b5" stroke="#78869c" stroke-width="1.5"/>');
      });
      out.push('<polygon points="' + pl(L.OUTER) + '" fill="none" stroke="#7d8ba1" stroke-width="13" stroke-linejoin="round"/>');
      out.push('<polygon points="' + pl(L.OUTER) + '" fill="none" stroke="#6d7b90" stroke-width="2" stroke-linejoin="round" opacity="0.35"/>');
      (L.TOP_HEAD_BOX || []).forEach(function (b) {
        out.push('<rect x="' + b[1] + '" y="' + b[2] + '" width="' + b[3] + '" height="' + b[4] + '" rx="2" fill="#f4f7fb" stroke="#e0e8f2"/>' +
          '<text x="' + (b[1] + b[3] / 2) + '" y="' + (b[2] + b[4] / 2 + 3.5) + '" text-anchor="middle" font-size="9.5" fill="#6b7a90" pointer-events="none">' + b[0] + '</text>');
      });
      out.push('<rect x="632" y="196" width="38" height="104" rx="3" fill="#eaf3ff" stroke="#c2d8f2"/>' +
        '<text x="651" y="190" text-anchor="middle" font-size="9" fill="#8b98ad" pointer-events="none">500 大件</text>');
      out.push('<rect x="' + L.DESK.x + '" y="' + L.DESK.y + '" width="' + L.DESK.w + '" height="' + L.DESK.h +
        '" rx="3" fill="#c3c9d4" stroke="#98a1b0"/>' +
        '<text x="' + (L.DESK.x + L.DESK.w / 2) + '" y="' + (L.DESK.y - 5) + '" text-anchor="middle" font-size="9" fill="#8b98ad" pointer-events="none">验件台</text>');
      out.push('<g><rect x="' + (L.MACHINE.x - 22) + '" y="' + (L.MACHINE.y - 22) + '" width="44" height="44" fill="#9aa6b8"/>' +
        '<rect x="' + (L.MACHINE.x - 13) + '" y="' + (L.MACHINE.y - 13) + '" width="26" height="26" fill="#f2d94e" stroke="#c9a800" stroke-width="1.5"/>' +
        '<rect x="' + (L.MACHINE.x - 6) + '" y="' + (L.MACHINE.y - 6) + '" width="12" height="12" fill="none" stroke="#8a7400" stroke-width="1.5"/>' +
        '<text x="' + (L.MACHINE.x + 28) + '" y="' + (L.MACHINE.y + 3) + '" font-size="8.5" fill="#8b98ad" pointer-events="none">刻蚀机</text></g>');
      out.push('<g transform="rotate(-45 ' + (L.PRINTER.x + 18) + ' ' + (L.PRINTER.y + 9) + ')">' +
        '<rect x="' + L.PRINTER.x + '" y="' + L.PRINTER.y + '" width="' + L.PRINTER.w + '" height="' + L.PRINTER.h + '" fill="#c3c9d4" stroke="#98a1b0"/>' +
        '<text x="' + (L.PRINTER.x + 18) + '" y="' + (L.PRINTER.y + 13) + '" text-anchor="middle" font-size="7.5" fill="#5b6879" pointer-events="none">打印</text></g>');
      L.GATES.forEach(function (gate) {
        out.push('<g transform="rotate(' + gate.ang + ' ' + gate.x + ' ' + gate.y + ')">' +
          '<rect x="' + (gate.x - 11) + '" y="' + (gate.y - 11) + '" width="22" height="22" rx="2" fill="#fff" stroke="#cfdae8"/>' +
          '<path d="M' + (gate.x - 6) + ',' + (gate.y - 6) + ' L' + gate.x + ',' + (gate.y + 6) + ' L' + (gate.x + 6) + ',' + (gate.y - 6) + ' z" fill="#27ae60"/>' +
          '</g>' +
          '<text x="' + (gate.x + (gate.ang === 0 ? 18 : 0)) + '" y="' + (gate.y + (gate.ang === 0 ? 4 : 24)) + '" text-anchor="middle" font-size="9" fill="#27ae60" pointer-events="none">' + gate.name + ' 门</text>');
      });
      out.push('<text x="' + (W - 10) + '" y="' + (H - 12) + '" text-anchor="end" font-size="10" fill="#b3c0d2" pointer-events="none">↑ 北</text>');
      /* 左侧贴边 262~265 在底图上已有，这里补画 */
      ['265', '264', '263', '262'].forEach(function (no) {
        var c = BY_NO[no];
        if (!c) return;
        var p = PALETTE[tone(self.used[no] || 0, 50)];
        out.push('<g class="sm-cell" data-shelf="' + no + '" tabindex="0" role="button">' +
          '<rect x="' + c.x + '" y="' + c.y + '" width="' + c.w + '" height="' + c.h + '" rx="2" fill="' + p.fill + '" stroke="' + p.stroke + '"/>' +
          '<text x="' + (c.x + c.w / 2) + '" y="' + (c.y + c.h / 2 + 3) + '" text-anchor="middle" font-size="7" fill="' + p.text + '" pointer-events="none">' + no + '</text></g>');
      });
    }

    /* ---------- 货架格子（两种模式都画，底图模式下只叠淡淡的热力色） ---------- */
    var stepIdx = {};
    if (this.result && this.result.steps) {
      this.result.steps.forEach(function (s, i) { stepIdx[s.item.no] = i + 1; });
    }

    CELLS.forEach(function (c) {
      var cur = self.used[c.no] || 0;
      var t = tone(cur, 50);
      var isActive = self.active === c.no;
      var planStep = stepIdx[c.no];
      var fs = c.w >= 22 ? 7.4 : (c.w >= 13 ? 6.2 : 5.4);

      if (BASE_IMAGE) {
        /* 底图模式：底色区块轻描，编号沿用底图自带的，不重复写字 */
        var ov = { fill: '', op: 0, stroke: '', sw: 0 };
        if (planStep) { ov.fill = 'rgba(255,159,67,.42)'; ov.op = 1; ov.stroke = '#e8891f'; ov.sw = 1.4; }
        else if (isActive) { ov.fill = 'rgba(47,128,237,.45)'; ov.op = 1; ov.stroke = '#1b6fd0'; ov.sw = 1.6; }
        else if (t > 0) { ov.fill = TONE_FILL[t]; ov.op = 1; ov.stroke = TONE_STROKE[t]; ov.sw = 0.9; }
        out.push('<g class="sm-cell' + (isActive ? ' is-active' : '') + (planStep ? ' is-plan' : '') +
          '" data-shelf="' + esc(c.no) + '" tabindex="0" role="button" aria-label="货架 ' + esc(c.no) + '">' +
          '<rect x="' + fmt(c.x) + '" y="' + fmt(c.y) + '" width="' + fmt(c.w) + '" height="' + fmt(c.h) +
          '" fill="transparent" stroke="none"/>' + cellOverlay(c, ov) + '</g>');
        return;
      }

      var p = PALETTE[t];
      var fill = isActive ? '#2f80ed' : (planStep ? '#ff9f43' : p.fill);
      var stroke = isActive ? '#1b6fd0' : (planStep ? '#e8891f' : p.stroke);
      var txt = (isActive || planStep) ? '#fff' : p.text;

      out.push('<g class="sm-cell' + (isActive ? ' is-active' : '') + (planStep ? ' is-plan' : '') +
        '" data-shelf="' + esc(c.no) + '" tabindex="0" role="button" aria-label="货架 ' + esc(c.no) + '">' +
        '<rect x="' + fmt(c.x) + '" y="' + fmt(c.y) + '" width="' + fmt(c.w) + '" height="' + fmt(c.h) +
        '" rx="1.8" fill="' + fill + '" stroke="' + stroke + '" stroke-width="0.9"/>' +
        '<text x="' + fmt(c.x + c.w / 2) + '" y="' + fmt(c.y + c.h / 2 + fs * 0.36) +
        '" text-anchor="middle" font-size="' + fs + '" fill="' + txt + '" pointer-events="none">' + esc(c.no) + '</text>' +
        '</g>');
    });

    /* ---------- 路线 ---------- */
    if (this.result) {
      var r = this.result;
      out.push('<path d="' + roundPath(r.path, 12) + '" fill="none" stroke="#f2994a" stroke-width="3.2" ' +
        'stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="9 7" opacity="0.95" marker-end="url(#smArrow)"/>');
      out.push('<circle cx="' + r.gate.x + '" cy="' + r.gate.y + '" r="5" fill="#27ae60" stroke="#fff" stroke-width="2"/>');
      r.steps.forEach(function (s, i) {
        var pt = s.at;
        out.push('<g class="sm-step">' +
          '<circle cx="' + fmt(pt[0]) + '" cy="' + fmt(pt[1]) + '" r="10" fill="#f2994a" stroke="#fff" stroke-width="2.2"/>' +
          '<text x="' + fmt(pt[0]) + '" y="' + fmt(pt[1] + 3.6) + '" text-anchor="middle" font-size="10" font-weight="700" fill="#fff" pointer-events="none">' + (i + 1) + '</text></g>');
      });
    }

    /* ---------- 精确定位环：用实测框画，保证圈住的正是那个格子 ---------- */
    if (BASE_IMAGE) {
      var mark = null;
      if (this.active) mark = BY_NO[this.active];
      if (mark) {
        var bb = boxOf(mark.no) || [mark.x, mark.y, mark.w, mark.h];
        out.push('<g class="sm-focus-ring" style="pointer-events:none">' +
          '<rect x="' + fmt(bb[0] - 2.5) + '" y="' + fmt(bb[1] - 2.5) + '" width="' + fmt(bb[2] + 5) +
          '" height="' + fmt(bb[3] + 5) + '" rx="3" fill="none" stroke="#1b6fd0" stroke-width="2.2"/>' +
          '<rect x="' + fmt(bb[0] - 2.5) + '" y="' + fmt(bb[1] - 2.5) + '" width="' + fmt(bb[2] + 5) +
          '" height="' + fmt(bb[3] + 5) + '" rx="3" fill="none" stroke="#1b6fd0" stroke-width="1" opacity="0.5">' +
          '<animate attributeName="opacity" values="0.5;0.05;0.5" dur="1.6s" repeatCount="indefinite"/></rect></g>');
      }
      if (this.result && this.result.steps.length) {
        this.result.steps.forEach(function (s) {
          var mm = boxOf(s.item.no);
          var bb2 = mm || [s.item.x, s.item.y, s.item.w, s.item.h];
          out.push('<rect x="' + fmt(bb2[0] - 2) + '" y="' + fmt(bb2[1] - 2) + '" width="' + fmt(bb2[2] + 4) +
            '" height="' + fmt(bb2[3] + 4) + '" rx="3" fill="none" stroke="#e8891f" stroke-width="1.8" style="pointer-events:none"/>');
        });
      }
    }

    out.push('</svg>');
    this.canvas.innerHTML = out.join('');

    Array.prototype.forEach.call(this.canvas.querySelectorAll('.sm-cell'), function (g2) {
      g2.addEventListener('click', function () { self.focus(g2.getAttribute('data-shelf')); });
      g2.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); self.focus(g2.getAttribute('data-shelf')); }
      });
    });

    this.renderPanel();
  };

  /* ---------- 右侧面板 ---------- */
  ShelfMap.prototype.renderPanel = function () {
    var self = this;
    var html = '';
    var r = this.result;

    if (r && r.steps.length) {
      var meters = (r.length / W * this.scale);
      var walkMin = meters / 1.1 / 60;
      html += '<div class="sm-ptitle">取件路线 · ' + r.steps.length + ' 件' +
        (r.steps.length > 1 ? '<span class="sm-badge-opt">已优化顺序</span>' : '') + '</div>';
      html += '<div class="sm-metrics">' +
        '<div><b>' + meters.toFixed(0) + '</b><span>米（总路程）</span></div>' +
        '<div><b>' + Math.max(1, Math.round(walkMin * 10) / 10) + '</b><span>分钟（步行）</span></div>' +
        '<div><b>' + esc(r.gate.name) + '</b><span>建议入口</span></div>' +
        '</div>';
      html += '<ol class="sm-steps">';
      r.steps.forEach(function (s, i) {
        var c = s.item;
        var u = self.used[c.no] || 0;
        html += '<li class="sm-stepitem" data-shelf="' + esc(c.no) + '">' +
          '<span class="sm-num">' + (i + 1) + '</span>' +
          '<span class="sm-nobox"><b>' + esc(c.no) + ' 号货架</b><em>' + esc(c.desc) + '</em></span>' +
          '<span class="sm-nocnt">' + (u ? u + ' 件·待取' : '空闲') + '</span>' +
          '</li>';
      });
      html += '</ol>';
      if (r.steps.length > 1) {
        html += '<p class="sm-tip">顺序由「最近邻 + 2-opt」算出：先从 ' + esc(r.gate.name) + ' 门进站，' +
          '再按编号依次取件，总路程比默认顺序更短。</p>';
      }
    } else if (this.active && BY_NO[this.active]) {
      var c = BY_NO[this.active], cur = this.used[c.no] || 0;
      var p = PALETTE[tone(cur, 50)];
      html += '<div class="sm-ptitle">货架 <b>' + esc(c.no) + '</b> 号</div>';
      html += '<p class="sm-pmeta">' + esc(c.desc) + '</p>';
      html += '<div class="sm-bar"><i style="width:' + Math.min(100, cur / 50 * 100) + '%;background:' + p.stroke + '"></i></div>';
      html += '<p class="sm-pmeta">已占用 <b>' + cur + '</b> / 容量 50 · ' + p.label + '</p>';
    } else {
      var usedN = 0;
      CELLS.forEach(function (x) { if (self.used[x.no]) usedN++; });
      html += '<div class="sm-ptitle">货架总览</div>';
      html += '<div class="sm-metrics">' +
        '<div><b>' + CELLS.length + '</b><span>货架位</span></div>' +
        '<div><b>' + usedN + '</b><span>有包裹</span></div>' +
        '<div><b>' + (CELLS.length - usedN) + '</b><span>空闲</span></div></div>';
      html += '<p class="sm-tip">点货架看占用；输入货架号可定位。红色虚线可通行区（中间三角走廊、货架间过道、右侧竖向通道）。</p>';
    }

    // 我的包裹
    var pend = (this.parcels || []).filter(function (x) { return x.shelf_no && BY_NO[String(x.shelf_no)]; });
    if (pend.length) {
      html += '<div class="sm-mine"><div class="sm-ptitle">我的包裹</div><div class="sm-chips">';
      pend.forEach(function (x) {
        html += '<button class="sm-chip" data-shelf="' + esc(x.shelf_no) + '" type="button">' +
          esc(x.shelf_no) + (x.pickup_code ? ' · ' + esc(x.pickup_code) : '') + '</button>';
      });
      html += '</div></div>';
    }

    this.panel.innerHTML = html;
    Array.prototype.forEach.call(this.panel.querySelectorAll('[data-shelf]'), function (el) {
      el.addEventListener('click', function () { self.focus(el.getAttribute('data-shelf')); });
    });
  };

  /* ---------- 对外方法 ---------- */
  ShelfMap.prototype.focus = function (no) {
    var k = String(no).trim();
    if (!BY_NO[k]) { this.result = null; this.active = null; this.render(); return false; }
    this.active = k;
    if (this.input) this.input.value = k;
    var g = buildGrid();
    var route = makeRouter(g);
    var pt = pickupPoint(BY_NO[k], g);
    // 选最近的门
    var gate = L.GATES[0], bd = Infinity;
    L.GATES.forEach(function (gt) {
      var d = route([gt.x, gt.y], pt).len;
      if (d < bd) { bd = d; gate = gt; }
    });
    var seg = route([gate.x, gate.y], pt);
    this.result = isFinite(seg.len) ? {
      gate: gate, path: seg.pts, length: seg.len,
      steps: [{ index: 0, at: pt, item: BY_NO[k] }]
    } : null;
    this.render();
    return true;
  };

  ShelfMap.prototype.planRoute = function (nos) {
    var res = plan(nos);
    this.result = res;
    this.active = null;
    this.render();
    return res;
  };

  ShelfMap.prototype.markParcels = function (list) {
    this.parcels = (list || []).slice();
    this.renderPanel();
  };

  ShelfMap.prototype.clear = function () {
    this.active = null; this.result = null;
    this.render();
  };

  ShelfMap.prototype.reload = function () { this.loadUsage(); };

  /* ============================ 6. 导出 ============================ */

  global.ShelfMap = {
    mount: function (sel, options) {
      var el = typeof sel === 'string' ? document.querySelector(sel) : sel;
      if (!el) return null;
      var m = new ShelfMap(el, options);
      m.init();
      return {
        focus: function (n) { return m.focus(n); },
        plan: function (nos) { return m.planRoute(nos); },
        markParcels: function (l) { m.markParcels(l); },
        clear: function () { m.clear(); },
        reload: function () { m.reload(); },
        core: m
      };
    },
    has: function (no) { return !!BY_NO[String(no).trim()]; },
    cellCount: function () { return CELLS.length; },
    cells: function () { return CELLS.slice(); },
    cell: function (no) { return BY_NO[String(no).trim()] || null; },
    plan: plan
  };
})(window);
