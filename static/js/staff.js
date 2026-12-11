// 店员端逻辑（纯前端 + 云数据库）
const ROLE_KEY = 'pickgo_role';
// 用户诉求类型（对应 user.html 的 exType 下拉，覆盖丢件/错件等场景）
const EX_TYPE = {
  not_found: '丢件 / 未找到',
  wrong_item: '错件 / 拿错包裹',
  repeat_pick: '重复取件',
  damaged: '包裹破损',
  other: '其他问题',
};
// 类型标签配色
const EX_TYPE_CLASS = {
  not_found: 'ex-t-notfound',
  wrong_item: 'ex-t-wrong',
  repeat_pick: 'ex-t-repeat',
  damaged: 'ex-t-damaged',
  other: 'ex-t-other',
};

function logout() {
  localStorage.removeItem(ROLE_KEY);
  qs('workBox').classList.add('hidden');
  qs('loginBox').classList.remove('hidden');
  if (qs('staffTopName')) qs('staffTopName').textContent = '';
  if (qs('staffTopBar')) qs('staffTopBar').classList.add('hidden');
}

// 顶部栏（身份 + 退出）只在已登录时显示
function setTopBar(show, name) {
  if (!qs('staffTopBar')) return;
  qs('staffTopBar').classList.toggle('hidden', !show);
  if (qs('staffTopName')) qs('staffTopName').textContent = show ? (name + ' 已登录') : '';
}

// 进入页面：已登录则直达工作台，否则显示登录框
(function bootStaff() {
  const saved = localStorage.getItem(ROLE_KEY);
  if (saved) {
    qs('loginBox').classList.add('hidden');
    qs('workBox').classList.remove('hidden');
    qs('staffName').textContent = saved;
    setTopBar(true, saved);
    loadParcels();
    loadExceptions();
  } else {
    qs('workBox').classList.add('hidden');
    qs('loginBox').classList.remove('hidden');
    setTopBar(false);
  }
})();

// ---- 登录（课程演示：前端密码校验；生产应改用云服务 Auth）----
qs('btnLogin').onclick = function () {
  const username = qs('loginUser').value.trim();
  const password = qs('loginPwd').value;
  let ok = false;
  if (password === ADMIN_PWD) ok = true;
  else if (password === STAFF_PWD) ok = true;
  if (!ok) { showMsg('loginMsg', '密码错误（店员 staff123 / 管理员 admin123）', 'err'); return; }
  localStorage.setItem(ROLE_KEY, username || 'staff');
  qs('loginBox').classList.add('hidden');
  qs('workBox').classList.remove('hidden');
  qs('staffName').textContent = username || '店员';
  setTopBar(true, username || '店员');
  loadParcels();
  loadExceptions();
};

qs('btnLogout').onclick = logout;
if (qs('btnLogoutTop')) qs('btnLogoutTop').onclick = logout;

// ---- 入库登记 ----
qs('btnRegister').onclick = async function () {
  const tracking_no = qs('regTracking').value.trim();
  const recipient_name = qs('regName').value.trim();
  const recipient_phone = qs('regPhone').value.trim();
  if (!recipient_name || !recipient_phone) { showMsg('regMsg', '请填写收件人姓名与手机号', 'err'); return; }
  try {
    if (tracking_no) {
      const { data: exist } = await db.from('parcels').select('id').eq('tracking_no', tracking_no);
      if (exist && exist.length > 0) { showMsg('regMsg', '该运单号已入库，请勿重复登记', 'err'); return; }
    }
    const shelf = await assignShelf();
    const code = await genPickupCode();
    const qr = 'PK-' + randHex(16);
    const { data: created, error } = await db.from('parcels').insert({
      tracking_no: tracking_no || null,
      recipient_name: recipient_name,
      recipient_phone: recipient_phone,
      shelf_no: shelf,
      pickup_code: code,
      qr_token: qr,
      status: 'pending',
    }).select();
    if (error) { showMsg('regMsg', '登记失败：' + error.message, 'err'); return; }
    const p = created[0];
    showMsg('regMsg', '');
    qs('regResult').classList.remove('hidden');
    qs('regCode').textContent = p.pickup_code;
    qs('regShelf').textContent = p.shelf_no;
    qs('regRName').textContent = p.recipient_name;
    qs('regRTracking').textContent = p.tracking_no || '—';
    renderQR('regQr', p.qr_token, 140);
    qs('regTracking').value = ''; qs('regName').value = ''; qs('regPhone').value = '';
    loadParcels();
  } catch (e) { showMsg('regMsg', '登记失败：' + (e.message || e), 'err'); }
};

qs('btnRegAgain').onclick = function () {
  qs('regResult').classList.add('hidden');
  qs('regName').focus();
};

// ---- 核销 ----
async function pickupByIdentity(account) {
  const phones = account.phones || [];
  const { data: pendings } = await db.from('parcels').select('*')
    .in('recipient_phone', phones).eq('status', 'pending');
  if (!pendings || pendings.length === 0) { throw new Error('该账号名下当前没有待取包裹'); }
  const now = new Date().toISOString();
  for (const p of pendings) {
    await db.from('parcels').update({ status: 'picked', picked_at: now }).eq('id', p.id);
  }
  return { type: 'identity', name: maskName(account.name || phones[0]), count: pendings.length };
}

async function doPickup() {
  const code = qs('pickCode').value.trim();
  if (!code) { showMsg('pickMsg', '请输入取件码或扫描二维码', 'err'); return; }
  try {
    // 1) 单件凭证（取件码 / 包裹二维码）
    const { data: parcels } = await db.from('parcels').select('*')
      .or('pickup_code.eq.' + code + ',qr_token.eq.' + code);
    if (parcels && parcels.length > 0) {
      const p = parcels[0];
      if (p.status === 'picked') { showMsg('pickMsg', '该包裹已取件，请勿重复核销', 'err'); return; }
      if (p.status === 'exception') { showMsg('pickMsg', '该包裹处于异常状态，请先处理异常', 'err'); return; }
      await db.from('parcels').update({ status: 'picked', picked_at: new Date().toISOString() }).eq('id', p.id);
      showMsg('pickMsg', '✓ 核销成功：' + maskName(p.recipient_name) + '（货架 ' + p.shelf_no + '）', 'ok');
      qs('pickCode').value = ''; qs('pickCode').focus();
      loadParcels();
      return;
    }
    // 2) 身份码（批量核销）
    const { data: accs } = await db.from('accounts').select('*')
      .or('identity_code.eq.' + code + ',identity_qr_token.eq.' + code);
    if (accs && accs.length > 0) {
      const r = await pickupByIdentity(accs[0]);
      showMsg('pickMsg', '✓ 身份码核销 ' + r.count + ' 个包裹：' + r.name, 'ok');
      qs('pickCode').value = ''; qs('pickCode').focus();
      loadParcels();
      return;
    }
    // 3) 动态取件码
    const { data: tokens } = await db.from('pickup_tokens').select('*').eq('token', code);
    if (tokens && tokens.length > 0) {
      const t = tokens[0];
      if (t.used) { showMsg('pickMsg', '动态取件码已使用，请刷新后重试', 'err'); return; }
      if (new Date(t.expires_at) < new Date()) { showMsg('pickMsg', '动态取件码已过期，请刷新', 'err'); return; }
      await db.from('pickup_tokens').update({ used: true }).eq('id', t.id);
      const { data: accs2 } = await db.from('accounts').select('*').eq('id', t.account_id);
      if (accs2 && accs2.length > 0) {
        const r = await pickupByIdentity(accs2[0]);
        showMsg('pickMsg', '✓ 动态码核销 ' + r.count + ' 个包裹：' + r.name, 'ok');
      } else {
        showMsg('pickMsg', '动态取件码对应的账号不存在', 'err');
      }
      qs('pickCode').value = ''; qs('pickCode').focus();
      loadParcels();
      return;
    }
    showMsg('pickMsg', '取件码/身份码无效，请核对', 'err');
  } catch (e) { showMsg('pickMsg', '核销失败：' + (e.message || e), 'err'); }
}
qs('btnPickup').onclick = doPickup;
qs('pickCode').onkeydown = function (e) { if (e.key === 'Enter') doPickup(); };

// ---- 包裹列表 ----
async function loadParcels() {
  const status = qs('filterStatus').value;
  const keyword = qs('filterKeyword').value.trim();
  let q = db.from('parcels').select('*').order('id', { ascending: false }).limit(200);
  if (status) q = q.eq('status', status);
  if (keyword) {
    q = q.or('recipient_name.ilike.%' + keyword + '%,recipient_phone.ilike.%' + keyword +
      '%,pickup_code.ilike.%' + keyword + '%,tracking_no.ilike.%' + keyword +
      '%,shelf_no.ilike.%' + keyword + '%');
  }
  const { data } = await q;
  const tbody = qs('parcelTbody');
  tbody.innerHTML = '';
  (data || []).forEach(function (p) {
    const tr = document.createElement('tr');
    tr.innerHTML =
      '<td><strong>' + p.pickup_code + '</strong></td>' +
      '<td>' + p.recipient_name + '</td>' +
      '<td class="small muted">' + p.recipient_phone + '</td>' +
      '<td>' + (p.shelf_no || '—') + '</td>' +
      '<td><span class="tag ' + p.status + '">' + (STATUS_TEXT[p.status] || p.status) + '</span></td>' +
      '<td class="small muted">' + (p.registered_at ? new Date(p.registered_at).toLocaleString() : '') + '</td>' +
      '<td></td>';
    tbody.appendChild(tr);
  });
}

qs('btnFilter').onclick = loadParcels;
qs('filterStatus').onchange = loadParcels;

// ---- 用户诉求消息（待处理 / 已处理）----
let exCache = [];

async function loadExceptions() {
  const { data } = await db.from('exceptions').select('*').order('id', { ascending: false });
  const list = data || [];

  // 关联包裹信息（取件码 / 收件人 / 手机 / 货架）
  const ids = list.map(function (e) { return e.parcel_id; }).filter(Boolean);
  const parcelMap = {};
  if (ids.length) {
    const { data: ps } = await db.from('parcels').select('*').in('id', ids);
    (ps || []).forEach(function (p) { parcelMap[p.id] = p; });
  }
  exCache = list.map(function (e) { return { ex: e, p: parcelMap[e.parcel_id] || null }; });

  const open = exCache.filter(function (r) { return r.ex.status === 'open'; });
  const resolved = exCache.filter(function (r) { return r.ex.status !== 'open'; });

  qs('cntOpen').textContent = open.length;
  qs('cntResolved').textContent = resolved.length;

  renderExList('exOpenList', open, true);
  renderExList('exResolvedList', resolved, false);
}

function exTime(v) {
  if (!v) return '';
  try { return new Date(v).toLocaleString(); } catch (e) { return v; }
}

function renderExList(elId, rows, canResolve) {
  const box = qs(elId);
  if (!box) return;
  if (!rows.length) {
    box.innerHTML = '<p class="muted small">' +
      (canResolve ? '暂无待处理诉求，一切正常 ✓' : '暂无已处理记录') + '</p>';
    return;
  }
  let html = '';
  rows.forEach(function (r) {
    const ex = r.ex, p = r.p;
    const typeText = EX_TYPE[ex.type] || ex.type || '其他';
    const typeClass = EX_TYPE_CLASS[ex.type] || 'ex-t-other';
    html += '<div class="ex-item' + (canResolve ? ' is-open' : '') + '">' +
      '<div class="ex-head">' +
        '<span class="ex-type ' + typeClass + '">' + typeText + '</span>' +
        '<span class="ex-id muted small">诉求 #' + ex.id + '</span>' +
        (ex.created_at ? '<span class="ex-time muted small">' + exTime(ex.created_at) + '</span>' : '') +
      '</div>' +
      '<div class="ex-desc">' + (ex.description ? escapeHtml(ex.description) : '<span class="muted">（用户未填写描述）</span>') + '</div>' +
      '<div class="ex-meta">' +
        (p ? ('<span>收件人 <b>' + escapeHtml(p.recipient_name || '—') + '</b></span>' +
              '<span>手机 <b>' + (p.recipient_phone || '—') + '</b></span>' +
              '<span>货架 <b>' + (p.shelf_no || '—') + '</b></span>' +
              '<span>取件码 <b>' + (p.pickup_code || '—') + '</b></span>')
           : '<span class="muted">关联包裹已不存在</span>') +
      '</div>' +
      (canResolve
        ? '<div class="ex-ops"><button class="btn sm" onclick="resolveEx(' + ex.id + ')">标记已处理</button></div>'
        : '<div class="ex-ops"><span class="tag resolved">已处理</span>' +
          '<button class="btn ghost sm" onclick="reopenEx(' + ex.id + ')">重新打开</button></div>') +
      '</div>';
  });
  box.innerHTML = html;
}

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

async function resolveEx(id) {
  await db.from('exceptions').update({ status: 'resolved' }).eq('id', id);
  // 诉求处理完毕，包裹恢复为待取
  const row = exCache.filter(function (r) { return r.ex.id === id; })[0];
  if (row && row.ex.parcel_id) {
    await db.from('parcels').update({ status: 'pending' }).eq('id', row.ex.parcel_id);
  }
  loadExceptions();
  loadParcels();
}

async function reopenEx(id) {
  await db.from('exceptions').update({ status: 'open' }).eq('id', id);
  const row = exCache.filter(function (r) { return r.ex.id === id; })[0];
  if (row && row.ex.parcel_id) {
    await db.from('parcels').update({ status: 'exception' }).eq('id', row.ex.parcel_id);
  }
  loadExceptions();
  loadParcels();
}

qs('btnRefreshEx').onclick = loadExceptions;

// Tab 切换
(function bindExTabs() {
  const btns = document.querySelectorAll('.tab-btn');
  btns.forEach(function (b) {
    b.addEventListener('click', function () {
      btns.forEach(function (x) { x.classList.remove('active'); });
      b.classList.add('active');
      const tab = b.getAttribute('data-tab');
      qs('exOpenWrap').classList.toggle('hidden', tab !== 'open');
      qs('exResolvedWrap').classList.toggle('hidden', tab !== 'resolved');
    });
  });
})();

// ---- 同步订单（模拟自动导入）----
qs('btnSyncOrders').onclick = async function () {
  showMsg('syncMsg', '同步中…', 'info');
  try {
    let total = 0;
    for (const phone of Object.keys(MOCK_PARCELS)) {
      total += await syncByPhone(phone);
    }
    showMsg('syncMsg', '同步完成，新增 ' + total + ' 个包裹', 'ok');
    loadParcels();
  } catch (e) { showMsg('syncMsg', '同步失败：' + (e.message || e), 'err'); }
};
