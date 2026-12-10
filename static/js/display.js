// 取件大屏逻辑：每 3 秒轮询一次叫号板
function qs(id) { return document.getElementById(id); }

async function refresh() {
  try {
    const r = await fetch('/api/callboard');
    const d = await r.json();
    if (!d.ok) return;

    // 最近叫号
    if (d.calls && d.calls.length > 0) {
      const last = d.calls[0];
      qs('callNow').textContent = last.pickup_code + '  ·  货架 ' + last.shelf_no;
    } else {
      qs('callNow').textContent = '等待叫号';
    }

    // 待取包裹网格
    const grid = qs('pendingGrid');
    grid.innerHTML = '';
    (d.pending || []).forEach(function (p) {
      const div = document.createElement('div');
      div.className = 'card tile';
      div.innerHTML =
        '<div class="code">' + p.pickup_code + '</div>' +
        '<div class="shelf">货架 ' + (p.shelf_no || '—') + ' · ' + p.name + '</div>';
      grid.appendChild(div);
    });
    if ((d.pending || []).length === 0) {
      grid.innerHTML = '<div class="card" style="grid-column:1/-1;text-align:center;color:#a9c6e8;">暂无待取包裹</div>';
    }
  } catch (e) { /* 忽略瞬时网络抖动 */ }
}

refresh();
setInterval(refresh, 3000);
