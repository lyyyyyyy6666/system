// 店员端逻辑
function qs(id) { return document.getElementById(id); }
const TOKEN_KEY = 'pickgo_token';
const EX_TYPE = { not_found: '未找到', repeat_pick: '重复取件', damaged: '破损', other: '其他' };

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

function renderQR(elId, token) {
  const el = qs(elId);
  el.innerHTML = '';
  if (typeof QRCode !== 'undefined') {
    new QRCode(el, { text: token, width: 140, height: 140 });
  } else {
    el.innerHTML = '<span class="muted small">二维码组件未加载</span>';
  }
}

function logout() {
  localStorage.removeItem(TOKEN_KEY);
  qs('workBox').classList.add('hidden');
  qs('loginBox').classList.remove('hidden');
}

// ---- 登录 ----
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
    if (d.role !== 'staff' && d.role !== 'admin') {
      showMsg('loginMsg', '该账号无店员端权限', 'err'); return;
    }
    localStorage.setItem(TOKEN_KEY, d.token);
    enterWorkbench(d);
  } catch (e) { showMsg('loginMsg', '网络错误', 'err'); }
};

qs('btnLogout').onclick = function () { logout(); };

function enterWorkbench(d) {
  qs('loginBox').classList.add('hidden');
  qs('workBox').classList.remove('hidden');
  qs('staffName').textContent = d.display_name;
  loadParcels();
  loadExceptions();
}

// ---- 入库登记 ----
qs('btnRegister').onclick = async function () {
  const tracking_no = qs('regTracking').value.trim();
  const recipient_name = qs('regName').value.trim();
  const recipient_phone = qs('regPhone').value.trim();
  if (!recipient_name || !recipient_phone) {
    showMsg('regMsg', '请填写收件人姓名与手机号', 'err'); return;
  }
  try {
    const d = await api('/api/parcels', {
      method: 'POST',
      body: JSON.stringify({
        tracking_no: tracking_no, recipient_name: recipient_name,
        recipient_phone: recipient_phone
      })
    });
    if (!d.ok) { showMsg('regMsg', d.msg || '登记失败', 'err'); return; }
    showMsg('regMsg', '');
    const p = d.parcel;
    qs('regResult').classList.remove('hidden');
    qs('regCode').textContent = p.pickup_code;
    qs('regShelf').textContent = p.shelf_no;
    qs('regRName').textContent = p.recipient_name;
    qs('regRTracking').textContent = p.tracking_no || '—';
    renderQR('regQr', p.qr_token);
    qs('regTracking').value = ''; qs('regName').value = ''; qs('regPhone').value = '';
    loadParcels();
  } catch (e) { showMsg('regMsg', '网络错误', 'err'); }
};

qs('btnRegAgain').onclick = function () {
  qs('regResult').classList.add('hidden');
  qs('regName').focus();
};

// ---- 核销 ----
async function doPickup() {
  const code = qs('pickCode').value.trim();
  if (!code) { showMsg('pickMsg', '请输入取件码或扫描二维码', 'err'); return; }
  try {
    const d = await api('/api/parcels/pickup', {
      method: 'POST', body: JSON.stringify({ code: code })
    });
    if (d.ok) {
      if (d.count && d.count > 1) {
        showMsg('pickMsg', '✓ 身份码核销 ' + d.count + ' 个包裹：' + d.recipient_name, 'ok');
      } else {
        showMsg('pickMsg', '✓ 核销成功：' + d.recipient_name +
          (d.shelf_no ? '（货架 ' + d.shelf_no + '）' : ''), 'ok');
      }
    } else {
      showMsg('pickMsg', d.msg || '核销失败', 'err');
    }
    qs('pickCode').value = '';
    qs('pickCode').focus();
    loadParcels();
  } catch (e) { showMsg('pickMsg', '网络错误', 'err'); }
}
qs('btnPickup').onclick = doPickup;
qs('pickCode').onkeydown = function (e) { if (e.key === 'Enter') doPickup(); };

// ---- 包裹列表 ----
async function loadParcels() {
  const status = qs('filterStatus').value;
  const keyword = qs('filterKeyword').value.trim();
  const q = new URLSearchParams();
  if (status) q.set('status', status);
  if (keyword) q.set('keyword', keyword);
  const d = await api('/api/parcels?' + q.toString());
  const tbody = qs('parcelTbody');
  tbody.innerHTML = '';
  (d.parcels || []).forEach(function (p) {
    const tr = document.createElement('tr');
    let op = '';
    if (p.status === 'pending') {
      op = '<button class="btn ghost sm" onclick="callParcel(' + p.id + ')">叫号</button>';
    }
    tr.innerHTML =
      '<td><strong>' + p.pickup_code + '</strong></td>' +
      '<td>' + p.recipient_name + '</td>' +
      '<td class="small muted">' + p.recipient_phone + '</td>' +
      '<td>' + (p.shelf_no || '—') + '</td>' +
      '<td><span class="tag ' + p.status + '">' + p.status_text + '</span></td>' +
      '<td class="small muted">' + (p.registered_at || '') + '</td>' +
      '<td>' + op + '</td>';
    tbody.appendChild(tr);
  });
}

async function callParcel(id) {
  const d = await api('/api/call', { method: 'POST', body: JSON.stringify({ parcel_id: id }) });
  if (d.ok) { alert('已叫号：取件码 ' + d.pickup_code + '（货架 ' + d.shelf_no + '）'); }
}

qs('btnFilter').onclick = loadParcels;
qs('filterStatus').onchange = loadParcels;

// ---- 异常工单 ----
async function loadExceptions() {
  const d = await api('/api/exceptions');
  const tbody = qs('exTbody');
  tbody.innerHTML = '';
  (d.exceptions || []).forEach(function (ex) {
    const tr = document.createElement('tr');
    let op = '';
    if (ex.status === 'open') {
      op = '<button class="btn sm" onclick="resolveEx(' + ex.id + ')">处理</button>';
    }
    tr.innerHTML =
      '<td class="muted">#' + ex.id + '</td>' +
      '<td>' + (ex.pickup_code || '—') + '</td>' +
      '<td>' + (ex.recipient_name || '—') + '</td>' +
      '<td>' + (EX_TYPE[ex.type] || ex.type) + '</td>' +
      '<td class="small muted">' + (ex.description || '') + '</td>' +
      '<td><span class="tag ' + ex.status + '">' + (ex.status === 'open' ? '待处理' : '已处理') + '</span></td>' +
      '<td>' + op + '</td>';
    tbody.appendChild(tr);
  });
}

async function resolveEx(id) {
  const d = await api('/api/exceptions/' + id + '/resolve', { method: 'POST', body: '{}' });
  if (d.ok) { loadExceptions(); loadParcels(); }
}

qs('btnRefreshEx').onclick = loadExceptions;

// ---- 同步淘宝订单（模拟自动导入）----
qs('btnSyncOrders').onclick = async function () {
  showMsg('syncMsg', '同步中…', 'info');
  try {
    const d = await api('/api/sync/orders', { method: 'POST', body: '{}' });
    if (d.ok) {
      showMsg('syncMsg', d.msg, 'ok');
    } else {
      showMsg('syncMsg', d.msg || '同步失败', 'err');
    }
    loadParcels();
  } catch (e) { showMsg('syncMsg', '网络错误', 'err'); }
};

// 自动登录态检查
(function () {
  if (getToken()) {
    fetch('/api/me', { headers: { 'Authorization': 'Bearer ' + getToken() } })
      .then(r => r.json())
      .then(d => {
        if (d.ok && d.user) {
          enterWorkbench({ display_name: d.user.display_name });
        } else {
          logout();
        }
      })
      .catch(() => logout());
  }
})();
