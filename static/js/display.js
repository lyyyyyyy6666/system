// 取件大屏逻辑：每 3 秒轮询一次待取包裹
async function refresh() {
  try {
    const { data } = await db.from('parcels')
      .select('pickup_code, shelf_no, recipient_name')
      .eq('status', 'pending')
      .order('id', { ascending: true })
      .limit(50);
    const grid = qs('pendingGrid');
    grid.innerHTML = '';
    const list = data || [];
    if (list.length === 0) {
      grid.innerHTML = '<div class="card" style="grid-column:1/-1;text-align:center;color:#a9c6e8;">暂无待取包裹</div>';
      return;
    }
    list.forEach(function (p) {
      const div = document.createElement('div');
      div.className = 'card tile';
      div.innerHTML =
        '<div class="code">' + p.pickup_code + '</div>' +
        '<div class="shelf">货架 ' + (p.shelf_no || '—') + ' · ' + maskName(p.recipient_name) + '</div>';
      grid.appendChild(div);
    });
  } catch (e) { /* 忽略瞬时网络抖动 */ }
}

refresh();
setInterval(refresh, 3000);
