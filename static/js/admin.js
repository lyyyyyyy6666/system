// 管理端逻辑（纯前端 + 云数据库）
const ROLE_KEY = 'pickgo_role';

function logout() {
  localStorage.removeItem(ROLE_KEY);
  qs('dashBox').classList.add('hidden');
  qs('loginBox').classList.remove('hidden');
}

qs('btnLogin').onclick = function () {
  const username = qs('loginUser').value.trim();
  const password = qs('loginPwd').value;
  if (password !== ADMIN_PWD) { showMsg('loginMsg', '管理员密码错误（admin123）', 'err'); return; }
  localStorage.setItem(ROLE_KEY, username || 'admin');
  qs('loginBox').classList.add('hidden');
  qs('dashBox').classList.remove('hidden');
  loadDashboard();
};

qs('btnLogout').onclick = logout;

let hourChart = null;

async function loadDashboard() {
  const cnt = async function (q) {
    const { count } = await q.select('id', { count: 'exact', head: true });
    return count || 0;
  };
  qs('sTotal').textContent = await cnt(db.from('parcels'));
  qs('sPending').textContent = await cnt(db.from('parcels').eq('status', 'pending'));
  qs('sPicked').textContent = await cnt(db.from('parcels').eq('status', 'picked'));
  qs('sExpired').textContent = await cnt(db.from('parcels').eq('status', 'expired'));
  qs('sException').textContent = await cnt(db.from('parcels').eq('status', 'exception'));

  const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);
  const iso = todayStart.toISOString();
  qs('sTodayIn').textContent = await cnt(db.from('parcels').gte('registered_at', iso));
  qs('sTodayOut').textContent = await cnt(db.from('parcels').gte('picked_at', iso));

  // 高峰时段（今日入库按小时）
  const { data: todayParcels } = await db.from('parcels').select('registered_at').gte('registered_at', iso);
  const hours = {};
  for (let i = 0; i < 24; i++) hours[i] = 0;
  (todayParcels || []).forEach(function (p) {
    const h = new Date(p.registered_at).getHours();
    hours[h] = (hours[h] || 0) + 1;
  });
  const labels = [], data = [];
  for (let i = 0; i < 24; i++) { labels.push(i + '时'); data.push(hours[i] || 0); }
  if (hourChart) hourChart.destroy();
  hourChart = new Chart(qs('hourChart'), {
    type: 'bar',
    data: { labels: labels, datasets: [{ label: '入库量', data: data, backgroundColor: '#2f80ed', borderRadius: 3 }] },
    options: { responsive: true, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, ticks: { precision: 0 } } } }
  });

  // 货架占用（分区）
  const { data: pendings } = await db.from('parcels').select('shelf_no').eq('status', 'pending');
  const zones = { A: { used: 0, capacity: 600 }, B: { used: 0, capacity: 600 }, C: { used: 0, capacity: 600 } };
  (pendings || []).forEach(function (p) {
    const z = (p.shelf_no || '')[0];
    if (zones[z]) zones[z].used++;
  });
  const zoneList = qs('zoneList');
  zoneList.innerHTML = '';
  ['A', 'B', 'C'].forEach(function (z) {
    const pct = Math.round(zones[z].used / zones[z].capacity * 100);
    zoneList.innerHTML +=
      '<div style="margin-bottom:14px;">' +
      '<div class="flex-between small"><span>分区 ' + z + '</span>' +
      '<span class="muted">' + zones[z].used + ' / ' + zones[z].capacity + '</span></div>' +
      '<div style="height:8px;background:#eef4fc;border-radius:4px;margin-top:4px;">' +
      '<div style="height:8px;width:' + pct + '%;background:#2f80ed;border-radius:4px;"></div></div></div>';
  });
}

// ---- 同步订单（模拟自动导入）----
qs('btnSyncOrders').onclick = async function () {
  showMsg('syncMsg', '同步中…', 'info');
  try {
    let total = 0;
    for (const phone of Object.keys(MOCK_PARCELS)) {
      total += await syncByPhone(phone);
    }
    showMsg('syncMsg', '同步完成，新增 ' + total + ' 个包裹', 'ok');
    loadDashboard();
  } catch (e) { showMsg('syncMsg', '同步失败：' + (e.message || e), 'err'); }
};
