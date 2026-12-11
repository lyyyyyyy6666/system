// 智能推荐取件时间看板
// 模拟驿站实时人流 + 基于历史规律的人流曲线，动态推荐等待最短的取件时段。
// 数据为演示用假数据，但波动、推荐、拥挤度分级全部实时计算，看起来像真实看板。
(function () {
  'use strict';

  var root = document.getElementById('ptChart');
  if (!root) return;

  // ---------- 1. 基础人流曲线（每 30 分钟一个槽，8:00 - 22:00）----------
  // 数值 0-100 表示该时段拥挤度；依据「早高峰 / 午休 / 下午空闲 / 下班高峰」规律设计
  var OPEN_H = 8, CLOSE_H = 22;
  var BASE = [
    38, 58, 46, 34,   // 8:00 8:30 9:00 9:30
    27, 22, 31, 49,   // 10:00 10:30 11:00 11:30
    63, 57, 41, 28,   // 12:00 12:30 13:00 13:30
    20, 18, 23, 27,   // 14:00 14:30 15:00 15:30
    36, 47, 59, 71,   // 16:00 16:30 17:00 17:30
    83, 89, 79, 63,   // 18:00 18:30 19:00 19:30
    49, 39, 30, 21    // 20:00 20:30 21:00 21:30
  ];
  var SLOT_MIN = 30;
  var PEOPLE_MAX = 20;   // 满负荷约 20 人同时在场
  var SERVICE_PER_MIN = 2.6; // 每分钟约服务 2.6 人 → 用于估算等待时长

  // ---------- 2. 工具 ----------
  function pad(n) { return n < 10 ? '0' + n : '' + n; }

  function slotLabel(i) {
    var total = OPEN_H * 60 + i * SLOT_MIN;
    return pad(Math.floor(total / 60)) + ':' + pad(total % 60);
  }

  function nowMinutes() {
    var d = new Date();
    return d.getHours() * 60 + d.getMinutes();
  }

  // 当前所在槽下标（0 ~ BASE.length-1），超出营业时间则夹紧
  function currentSlot() {
    var m = nowMinutes() - OPEN_H * 60;
    var idx = Math.floor(m / SLOT_MIN);
    if (idx < 0) return 0;
    if (idx >= BASE.length) return BASE.length - 1;
    return idx;
  }

  function crowdLevel(v) {
    if (v < 30) return { cls: 'idle', text: '空闲' };
    if (v < 55) return { cls: 'mid', text: '适中' };
    if (v < 75) return { cls: 'busy', text: '较忙' };
    return { cls: 'hot', text: '拥挤' };
  }

  // 拥挤度 → 在场人数（加一点随机波动，让数字看起来是实时的）
  function crowdToPeople(v, jitter) {
    var base = v / 100 * PEOPLE_MAX;
    var n = Math.round(base + (jitter || 0));
    return Math.max(0, Math.min(PEOPLE_MAX + 6, n));
  }

  // 人数 → 预计等待分钟（排队模型简化）
  function peopleToWait(people) {
    if (people <= 2) return 0;
    return Math.max(1, Math.ceil((people - 2) / SERVICE_PER_MIN));
  }

  // ---------- 3. 实时波动状态 ----------
  // 每个槽有自己的「瞬时偏移」，随时间缓慢漂移，模拟真实人流起伏
  var drift = BASE.map(function () { return 0; });
  var lastDrift = 0;

  function tickDrift() {
    // 平滑随机游走：整体偏移 + 每个槽独立小幅扰动
    lastDrift = lastDrift * 0.7 + (Math.random() - 0.5) * 10;
    for (var i = 0; i < drift.length; i++) {
      drift[i] = drift[i] * 0.8 + (Math.random() - 0.5) * 8;
    }
  }

  function liveCrowd(i) {
    var v = BASE[i] + drift[i] + lastDrift * 0.5;
    return Math.max(3, Math.min(100, v));
  }

  // ---------- 4. 推荐算法 ----------
  // 在「未来 3 小时内」滑动 90 分钟窗口，取平均拥挤度最低者
  function recommend() {
    var cur = currentSlot();
    // 推荐窗口从「下一个未开始的时段」起步，避免推荐已经过去的时间
    var start = cur + 1;
    var end = Math.min(BASE.length, cur + 6); // 未来 3 小时（6 个槽）
    if (start >= end) {
      start = Math.max(0, BASE.length - 3);
      end = BASE.length;
    }
    // 窗口长度自适应：临近闭站时段不足 3 槽时缩短，保证一定有可用区间
    var win = Math.min(3, end - start);
    if (win < 1) { win = 1; }
    var best = null;
    for (var s = start; s + win <= end; s++) {
      var sum = 0;
      for (var k = 0; k < win; k++) sum += liveCrowd(s + k);
      var avg = sum / win;
      if (!best || avg < best.avg) best = { start: s, end: s + win, avg: avg };
    }
    if (!best) {
      var tail = Math.max(0, BASE.length - 1);
      best = { start: tail, end: BASE.length, avg: liveCrowd(tail) };
    }
    return best;
  }

  // ---------- 5. 渲染 ----------
  var bars = [];   // 复用 DOM，避免每次重建导致动画抖动
  var recBadge = null;  // 推荐标注（浮在推荐区间上方）

  function buildChart() {
    root.innerHTML = '';
    bars = [];
    recBadge = null;
    var n = BASE.length;

    // 推荐标注：绝对定位在图表内的浮层，随推荐区间移动
    recBadge = document.createElement('div');
    recBadge.className = 'pt-rec-badge';
    recBadge.innerHTML = '<b>推荐</b><i></i>';
    root.appendChild(recBadge);

    for (var i = 0; i < n; i++) {
      var col = document.createElement('div');
      col.className = 'pt-bar-col';
      col.setAttribute('data-i', i);

      var bar = document.createElement('div');
      bar.className = 'pt-bar';

      var fill = document.createElement('i');
      bar.appendChild(fill);

      var tip = document.createElement('span');
      tip.className = 'pt-bar-tip';

      col.appendChild(bar);
      col.appendChild(tip);
      root.appendChild(col);
      bars.push({ col: col, fill: fill, tip: tip });

      // 每小时（每 2 个槽）显示一次时间刻度
      if (i % 2 === 0) {
        var lab = document.createElement('span');
        lab.className = 'pt-bar-label';
        lab.textContent = slotLabel(i);
        col.appendChild(lab);
      }
    }
  }

  // 统一求解「推荐状态」：图表高亮、气泡标注、顶部文字全部从这里取数，保证永不打架
  function solvedState(rec) {
    var cur = currentSlot();
    var curV = liveCrowd(cur);
    var jitter = (Math.random() - 0.5) * 2.4;
    var people = crowdToPeople(curV, jitter);

    // 若「现在」就明显空闲，直接把当前时段作为推荐
    var useNow = curV < 32 && cur < BASE.length;
    var start, end, avg, recPeople;
    if (useNow) {
      start = cur;
      end = Math.min(cur + 1, BASE.length);
      avg = curV;
      recPeople = people;          // 与右侧「当前人数」保持同一个数字
    } else {
      start = rec.start;
      end = rec.end;
      avg = rec.avg;
      recPeople = crowdToPeople(avg, 0);
    }
    return {
      cur: cur, curV: curV, people: people, wait: peopleToWait(people),
      useNow: useNow, start: start, end: end, avg: avg,
      recPeople: recPeople, recWait: peopleToWait(recPeople)
    };
  }

  // 把推荐标注移到推荐区间正中上方
  function placeBadge(start, end) {
    if (!recBadge || !bars.length) return;
    var s = Math.max(0, Math.min(start, bars.length - 1));
    var e = Math.max(s + 1, Math.min(end, bars.length));
    var colW = 100 / bars.length;
    var center = (s + e) / 2 * colW;  // 区间中心百分比
    recBadge.style.left = center + '%';

    // 标注高度贴着该区间最高柱子的顶上
    var peak = 0;
    for (var i = s; i < e; i++) peak = Math.max(peak, liveCrowd(i));
    recBadge.style.bottom = Math.max(6, Math.round(peak) + 10) + '%';
    recBadge.classList.add('show');
  }

  function paintChart(rec, st) {
    var cur = st.cur;
    var hl = st;
    for (var i = 0; i < bars.length; i++) {
      var v = liveCrowd(i);
      var lv = crowdLevel(v);
      var b = bars[i];
      b.fill.style.height = Math.max(4, Math.round(v)) + '%';
      b.fill.className = 'lv-' + lv.cls;
      b.tip.textContent = slotLabel(i) + ' · ' + lv.text + ' ' + Math.round(v) + '%';

      var isRec = i >= hl.start && i < hl.end;
      b.col.classList.toggle('is-rec', isRec);
      b.col.classList.toggle('is-now', i === cur);
      // 推荐区间首尾做视觉收边
      b.col.classList.toggle('is-rec-start', isRec && i === hl.start);
      b.col.classList.toggle('is-rec-end', isRec && i === hl.end - 1);
    }
    placeBadge(hl.start, hl.end);
  }

  function paintHero(rec, st) {
    var cur = st.cur;
    var curV = st.curV;
    var useNow = st.useNow;

    var s = slotLabel(st.start);
    var e = st.end < BASE.length ? slotLabel(st.end) : (CLOSE_H + ':00');
    var avg = st.avg;
    var recWait = st.recWait;
    qsText('ptBestTime', s + ' - ' + e);

    var lvRec = crowdLevel(avg);
    qsText('ptBestSub', (useNow ? '现在' : lvRec.text) + ' · 预计等待约 ' + (recWait === 0 ? '无需排队' : recWait + ' 分钟'));

    // 当前人流（带瞬时波动，每轮都略有变化）
    var people = st.people;
    var wait = st.wait;
    var peopleEl = document.getElementById('ptNowPeople');
    if (peopleEl) {
      var prev = parseInt(peopleEl.textContent, 10);
      peopleEl.textContent = people;
      if (prev !== people) {
        peopleEl.classList.remove('pt-bump');
        void peopleEl.offsetWidth;
        peopleEl.classList.add('pt-bump');
      }
    }
    qsText('ptNowWait', '预计等待 ' + (wait === 0 ? '无需排队' : wait + ' 分钟'));

    var lvNow = crowdLevel(curV);
    var tag = document.getElementById('ptCrowdTag');
    if (tag) {
      tag.textContent = lvNow.text;
      tag.className = 'pt-crowd-tag ' + lvNow.cls;
    }

    // 智能建议文案（与推荐时段保持一致）
    var tip = '';
    if (useNow) {
      tip = '现在驿站人很少（' + lvNow.text + '），建议<b>立即前往</b>取件，基本无需排队。';
    } else if (avg < curV - 12) {
      var save = Math.max(1, wait - recWait);
      tip = '当前' + lvNow.text + '，建议在 <b>' + s + '</b> 之后前往，可少等约 <b>' + save + ' 分钟</b>。';
    } else {
      tip = '当前人流平稳，<b>' + s + ' - ' + e + '</b> 相对空闲，可按自己的时间安排。';
    }
    var tipEl = document.getElementById('ptTip');
    if (tipEl) tipEl.innerHTML = tip;

    var upd = document.getElementById('ptUpdated');
    if (upd) {
      var d = new Date();
      upd.textContent = '更新于 ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
    }
  }

  function qsText(id, text) {
    var el = document.getElementById(id);
    if (el) el.textContent = text;
  }

  // ---------- 6. 主循环 ----------
  var rec = null;

  function fullRefresh() {
    tickDrift();
    rec = recommend();
    var st = solvedState(rec);
    paintChart(rec, st);
    paintHero(rec, st);
  }

  function quickPulse() {
    // 高频刷新：图表高亮、气泡标注、顶部文字共用同一份状态，避免彼此不一致
    if (!rec) { fullRefresh(); return; }
    var st = solvedState(rec);
    paintChart(rec, st);
    paintHero(rec, st);
  }

  buildChart();
  fullRefresh();

  // 每 2.5 秒刷新实时数字；每 30 秒重新计算推荐与整张图表
  setInterval(function () {
    tickDrift();
    quickPulse();
  }, 2500);

  setInterval(function () {
    tickDrift();
    rec = recommend();
    var st = solvedState(rec);
    paintChart(rec, st);
    paintHero(rec, st);
  }, 30000);

  // 页面重新可见时立即刷新（切回标签页不会停留在旧数据）
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) fullRefresh();
  });
})();
