// 店员端逻辑（纯前端 + 云数据库）
const ROLE_KEY = 'pickgo_role';
const EX_TYPE = { not_found: '未找到', repeat_pick: '重复取件', damaged: '破损', other: '其他' };

function logout() {
  localStorage.removeItem(ROLE_KEY);
  qs('workBox').classList.add('hidden');
  qs('loginBox').classList.remove('hidden');
}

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
  loadParcels();
  loadExceptions();
};

qs('btnLogout').onclick = logout;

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

// ---- 异常工单 ----
async function loadExceptions() {
  const { data } = await db.from('exceptions').select('*').order('id', { ascending: false });
  const tbody = qs('exTbody');
  tbody.innerHTML = '';
  (data || []).forEach(function (ex) {
    const tr = document.createElement('tr');
    let op = '';
    if (ex.status === 'open') {
      op = '<button class="btn sm" onclick="resolveEx(' + ex.id + ')">处理</button>';
    }
    tr.innerHTML =
      '<td class="muted">#' + ex.id + '</td>' +
      '<td>—</td>' +
      '<td>—</td>' +
      '<td>' + (EX_TYPE[ex.type] || ex.type) + '</td>' +
      '<td class="small muted">' + (ex.description || '') + '</td>' +
      '<td><span class="tag ' + (ex.status === 'open' ? 'open' : 'resolved') + '">' +
      (ex.status === 'open' ? '待处理' : '已处理') + '</span></td>' +
      '<td>' + op + '</td>';
    tbody.appendChild(tr);
  });
}

async function resolveEx(id) {
  await db.from('exceptions').update({ status: 'resolved' }).eq('id', id);
  loadExceptions();
  loadParcels();
}

qs('btnRefreshEx').onclick = loadExceptions;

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
