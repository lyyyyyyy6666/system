// 管理端逻辑
function qs(id) { return document.getElementById(id); }
const TOKEN_KEY = 'pickgo_token';

function getToken() { return localStorage.getItem(TOKEN_KEY); }

async function api(path, opts) {
  opts = opts || {};
  opts.headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
  const t = getToken();
  if (t) opts.headers['Authorization'] = 'Bearer ' + t;
  const r = await fetch(path, opts);
  const d = await r.json();
  if (r.status === 401) { logout(); }
  return d;
}

function showMsg(id, text, type) {
  const el = qs(id);
  if (!text) { el.innerHTML = ''; el.className = 'msg hidden'; return; }
  el.className = 'msg ' + (type || 'info');
  el.textContent = text;
}

function logout() {
  localStorage.removeItem(TOKEN_KEY);
  qs('dashBox').classList.add('hidden');
  qs('loginBox').classList.remove('hidden');
}

qs('btnLogin').onclick = async function () {
  const username = qs('loginUser').value.trim();
  const password = qs('loginPwd').value;
  try {
    const r = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: username, password: password })
    });
    const d = await r.json();
    if (!d.ok) { showMsg('loginMsg', d.msg || '登录失败', 'err'); return; }
    if (d.role !== 'admin') { showMsg('loginMsg', '该账号无管理端权限', 'err'); return; }
    localStorage.setItem(TOKEN_KEY, d.token);
    qs('loginBox').classList.add('hidden');
    qs('dashBox').classList.remove('hidden');
    loadDashboard();
  } catch (e) { showMsg('loginMsg', '网络错误', 'err'); }
};

qs('btnLogout').onclick = function () { logout(); };

let hourChart = null;

async function loadDashboard() {
  const d = await api('/api/stats');
  const s = d.stats;
  qs('sTotal').textContent = s.total;
  qs('sPending').textContent = s.pending;
  qs('sPicked').textContent = s.picked;
  qs('sExpired').textContent = s.expired;
  qs('sException').textContent = s.exception;
  qs('sTodayIn').textContent = s.today_in;
  qs('sTodayOut').textContent = s.today_out;

  // 高峰时段柱状图
  const hours = s.hours;
  const labels = [], data = [];
  for (let i = 0; i < 24; i++) { labels.push(i + '时'); data.push(hours[i] || 0); }
  if (hourChart) hourChart.destroy();
  hourChart = new Chart(qs('hourChart'), {
    type: 'bar',
    data: { labels: labels, datasets: [{ label: '入库量', data: data, backgroundColor: '#2f80ed', borderRadius: 3 }] },
    options: {
      responsive: true, plugins: { legend: { display: false } },
      scales: { y: { beginAtZero: true, ticks: { precision: 0 } } }
    }
  });

  // 货架分区占用
  const zoneList = qs('zoneList');
  zoneList.innerHTML = '';
  s.zones.forEach(function (z) {
    const pct = z.capacity ? Math.round(z.used / z.capacity * 100) : 0;
    zoneList.innerHTML +=
      '<div style="margin-bottom:14px;">' +
      '<div class="flex-between small"><span>分区 ' + z.zone + '</span>' +
      '<span class="muted">' + z.used + ' / ' + z.capacity + '</span></div>' +
      '<div style="height:8px;background:#eef4fc;border-radius:4px;margin-top:4px;">' +
      '<div style="height:8px;width:' + pct + '%;background:#2f80ed;border-radius:4px;"></div></div></div>';
  });

  loadNotifications();
  loadOrders();
}

async function loadNotifications() {
  const d = await api('/api/notifications');
  const CH = { in_app: '站内通知', wechat_subscribe: '微信订阅消息(预留)', sms: '短信(预留)' };
  const tbody = qs('notifyTbody');
  tbody.innerHTML = '';
  (d.notifications || []).forEach(function (n) {
    const tr = document.createElement('tr');
    tr.innerHTML =
      '<td>' + (CH[n.channel] || n.channel) + '</td>' +
      '<td>' + (n.title || '') + '</td>' +
      '<td class="small muted">' + (n.content || '') + '</td>' +
      '<td><span class="tag ' + (n.status === 'sent' ? 'picked' : 'expired') + '">' +
      (n.status === 'sent' ? '已发送' : '预留未接入') + '</span></td>' +
      '<td class="small muted">' + (n.created_at || '') + '</td>';
    tbody.appendChild(tr);
  });
}

async function loadOrders() {
  const d = await api('/api/orders');
  const tbody = qs('orderTbody');
  tbody.innerHTML = '';
  (d.orders || []).forEach(function (o) {
    const tr = document.createElement('tr');
    let statusText = o.status;
    if (o.status === 'ordered') statusText = '已下单';
    else if (o.status === 'arrived') statusText = '已入库';
    else if (o.status === 'skipped') statusText = '已跳过(重复)';
    tr.innerHTML =
      '<td>' + (o.platform || '') + '</td>' +
      '<td class="small">' + (o.order_no || '') + '</td>' +
      '<td class="small">' + (o.tracking_no || '') + '</td>' +
      '<td>' + (o.recipient_name || '') + '</td>' +
      '<td class="small muted">' + (o.recipient_phone || '') + '</td>' +
      '<td><span class="tag ' + (o.status === 'arrived' ? 'picked' : o.status === 'skipped' ? 'expired' : 'pending') + '">' +
      statusText + '</span></td>' +
      '<td class="small muted">' + (o.synced_at || '') + '</td>';
    tbody.appendChild(tr);
  });
}

qs('btnSyncOrders').onclick = async function () {
  showMsg('syncMsg', '同步中…', 'info');
  try {
    const d = await api('/api/sync/orders', { method: 'POST', body: '{}' });
    if (d.ok) {
      showMsg('syncMsg', d.msg, 'ok');
    } else {
      showMsg('syncMsg', d.msg || '同步失败', 'err');
    }
    loadOrders();
    loadDashboard();
  } catch (e) { showMsg('syncMsg', '网络错误', 'err'); }
};

(function () {
  if (getToken()) {
    fetch('/api/me', { headers: { 'Authorization': 'Bearer ' + getToken() } })
      .then(r => r.json())
      .then(d => {
        if (d.ok && d.user && d.user.role === 'admin') {
          qs('loginBox').classList.add('hidden');
          qs('dashBox').classList.remove('hidden');
          loadDashboard();
        } else { logout(); }
      })
      .catch(() => logout());
  }
})();
