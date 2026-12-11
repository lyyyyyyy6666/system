// 用户端逻辑（纯前端 + 云数据库）
let lastPhone = '', lastIdentity = '';
let tokenTimer = null;
let pickupMap = null;        // 货架地图实例
let myParcels = [];          // 当前用户名下的包裹（供地图规划用）
let lastAccount = null;      // 当前用户账号（供总览身份码 / 三态统计用）

// 静态站与 Flask 版链接前缀：静态站用 xxx.html，Flask 用 /xxx
// 线上站点需要 sharecode 才能访问，跳转时必须带上，否则 403
function scQuery() {
  var q = location.search || '';
  return q ? q.replace(/^\?/, '&') : '';
}
function mapLink(no) {
  var isStatic = /\.html$/i.test(location.pathname);
  return (isStatic ? 'map.html?shelf=' : '/map?shelf=') + encodeURIComponent(no) + scQuery();
}
function staffLink() {
  var isStatic = /\.html$/i.test(location.pathname);
  var q = location.search || '';
  return (isStatic ? 'staff.html' : '/staff') + q;
}

// ---- 顶部页签：我的 / 快递查询 / 异常反馈（各模块归入对应页签，店员端为登录入口）----
(function bindUserTabs() {
  var links = document.querySelectorAll('[data-tab-link]');
  if (!links.length) return;
  var NAMES = ['mine', 'query', 'feedback'];
  function activate(tab) {
    links.forEach(function (a) {
      a.classList.toggle('active', a.getAttribute('data-tab-link') === tab);
    });
    document.querySelectorAll('.tab-pane').forEach(function (pane) {
      pane.classList.toggle('hidden', pane.getAttribute('data-tab') !== tab);
    });
    // 「异常反馈」页不显示取件总览
    var overview = document.querySelector('.overview-card');
    if (overview) overview.classList.toggle('hidden', tab === 'feedback');
  }
  links.forEach(function (a) {
    a.addEventListener('click', function () { activate(a.getAttribute('data-tab-link')); });
  });
  var init = (location.hash || '').replace('#', '');
  activate(NAMES.indexOf(init) >= 0 ? init : 'mine');
})();

// ---- 首页总览：三类状态 + 身份码 ----
function renderOverview(account, parcels) {
  var list = parcels || [];
  var counts = { transit: 0, proxy: 0, signed: 0 };
  list.forEach(function (p) { counts[parcelPhase(p)]++; });
  if (qs('phaseTransit')) qs('phaseTransit').textContent = counts.transit;
  if (qs('phaseProxy')) qs('phaseProxy').textContent = counts.proxy;
  if (qs('phaseSigned')) qs('phaseSigned').textContent = counts.signed;

  if (account) {
    lastAccount = account;
    if (qs('overviewIdentity')) qs('overviewIdentity').textContent = account.identity_code || '—— —— ——';
    if (qs('overviewIdentityHint')) {
      qs('overviewIdentityHint').textContent = '已绑定手机号：' + ((account.phones || []).join('、') || '—');
    }
    if (account.identity_qr_token) renderQR('overviewQr', account.identity_qr_token);
  }
  window._overviewParcels = list;
}

function showPhaseDetail(phase) {
  var box = qs('phaseDetail');
  if (!box) return;
  var list = (window._overviewParcels || []).filter(function (p) { return parcelPhase(p) === phase; });
  document.querySelectorAll('.phase-item').forEach(function (el) {
    el.classList.toggle('active', el.getAttribute('data-phase') === phase);
  });
  if (!list.length) {
    box.innerHTML = '<p class="muted small">暂无' + (PHASE_TEXT[phase] || '') + '快递</p>';
    box.classList.remove('hidden');
    return;
  }
  var html = '';
  list.forEach(function (p) {
    html += '<div class="pd-row"><div class="pd-main">运单 <b>' + (p.tracking_no || '—') +
      '</b> · 取件码 <b>' + (p.pickup_code || '—') + '</b>' +
      (p.shelf_no ? ' · 货架 ' + p.shelf_no : '') + '</div>' +
      '<span class="tag ' + p.status + '">' + (STATUS_TEXT[p.status] || p.status) + '</span></div>';
  });
  box.innerHTML = html;
  box.classList.remove('hidden');
}

(function bindOverviewEvents() {
  document.querySelectorAll('.phase-item').forEach(function (el) {
    el.addEventListener('click', function () { showPhaseDetail(el.getAttribute('data-phase')); });
  });
  var refresh = qs('btnOverviewRefresh');
  if (refresh) refresh.onclick = function () { if (qs('minePhone') && qs('minePhone').value.trim()) loadMine(); };
})();

// ---- 店员端门禁：点击「店员端」先验证账密 ----
(function bindStaffGate() {
  var nav = qs('navStaffGate');
  var mask = qs('staffGateMask');
  if (!nav || !mask) return;
  nav.addEventListener('click', function () { mask.classList.remove('hidden'); qs('gatePwd').focus(); });
  var close = function () { mask.classList.add('hidden'); showMsg('gateMsg', ''); };
  qs('gateCancel').onclick = close;
  mask.addEventListener('click', function (e) { if (e.target === mask) close(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !mask.classList.contains('hidden')) close(); });
  qs('gateOk').onclick = function () {
    var user = qs('gateUser').value.trim();
    var pwd = qs('gatePwd').value;
    var ok = false;
    if (typeof STAFF_PWD !== 'undefined' && pwd === STAFF_PWD) ok = true;
    if (typeof ADMIN_PWD !== 'undefined' && pwd === ADMIN_PWD) ok = true;
    if (!ok) { showMsg('gateMsg', '密码错误（店员 staff123 / 管理员 admin123）', 'err'); return; }
    try { localStorage.setItem('pickgo_role', user || 'staff'); } catch (e) {}
    location.href = staffLink();
  };
})();

// ---- 地图初始化 ----
try {
  if (typeof ShelfMap !== 'undefined' && qs('shelfMap')) {
    pickupMap = ShelfMap.mount('#shelfMap');
  }
} catch (e) { console.warn('货架地图初始化失败：', e); }

// 在货架地图上规划「我的待取包裹」最优取件路线
const btnMapPlan = qs('btnMapPlan') || qs('btnMapLocate');
if (btnMapPlan) btnMapPlan.onclick = function () {
  if (!pickupMap) return;
  const pend = (myParcels || []).filter(function (p) {
    return p.status === 'pending' && p.shelf_no && ShelfMap.has(String(p.shelf_no));
  });
  if (pend.length === 0) {
    showMsg('mineMsg', '暂无待取包裹，请先查询「我的包裹」', 'err');
    return;
  }
  const nos = pend.map(function (p) { return String(p.shelf_no); });
  const res = pickupMap.plan(nos);
  if (!res) { showMsg('mineMsg', '路线规划失败，请稍后重试', 'err'); return; }
  showMsg('mineMsg', '已为你规划 ' + res.steps.length + ' 件包裹的最优取件路线，按图上序号依次取件即可', 'ok');
  const card = qs('shelfMap');
  if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
};

// ---- ① 绑定手机号（多号）----
qs('btnBind').onclick = async function () {
  const phone = qs('bindPhone').value.trim();
  const name = qs('bindName').value.trim();
  const identity = qs('bindIdentity').value.trim();
  if (!phone) { showMsg('bindMsg', '请输入手机号', 'err'); return; }
  try {
    const { data: existing } = await db.from('accounts').select('*').contains('phones', [phone]);
    let account = existing && existing.length > 0 ? existing[0] : null;

    if (account) {
      showMsg('bindMsg', '该手机号已绑定（身份码 ' + account.identity_code + '）', 'ok');
    } else {
      if (identity) {
        const { data: accs } = await db.from('accounts').select('*').eq('identity_code', identity);
        if (!accs || accs.length === 0) { showMsg('bindMsg', '身份码不存在，无法追加绑定', 'err'); return; }
        account = accs[0];
        const newPhones = (account.phones || []).concat([phone]);
        const { data: up, error: upErr } = await db.from('accounts')
          .update({ phones: newPhones }).eq('id', account.id).select();
        if (upErr) { showMsg('bindMsg', '追加绑定失败：' + (upErr.message || upErr), 'err'); return; }
        // 少数情况下 update().select() 不回传数据，本地补全即可
        account = (up && up.length) ? up[0] : Object.assign({}, account, { phones: newPhones });
        showMsg('bindMsg', '绑定成功，已追加到身份码 ' + account.identity_code, 'ok');
      } else {
        // 每次重试都重新生成身份码与二维码 token，规避唯一约束冲突
        account = await insertOne('accounts', async function () {
          return {
            identity_code: await genIdentityCode(),
            identity_qr_token: 'UID-' + randHex(16),
            name: name || phone,
            phones: [phone],
          };
        });
        showMsg('bindMsg', '绑定成功（身份码 ' + account.identity_code + '）', 'ok');
      }
    }

    qs('bindResult').classList.remove('hidden');
    qs('identityCode').textContent = account.identity_code;
    renderQR('identityQr', account.identity_qr_token);
    qs('boundPhones').textContent = (account.phones || []).join('、');
    lastPhone = phone; lastIdentity = account.identity_code;
    qs('minePhone').value = phone;
    qs('mineIdentity').value = account.identity_code;

    // 顶部总览：身份码 + 三类状态（绑定后立即拉取该账号包裹）
    renderOverview(account, []);
    loadMine();
  } catch (e) {
    showMsg('bindMsg', '绑定失败：' + (e.message || e), 'err');
  }
};

// ---- ② 我的包裹（一键查件）----
async function loadMine() {
  const phone = qs('minePhone').value.trim();
  const identity = qs('mineIdentity').value.trim();
  if (!phone || !identity) { showMsg('mineMsg', '请输入手机号和身份码', 'err'); return; }
  showMsg('mineMsg', '查询中…', 'info');
  try {
    const { data: accs, error } = await db.from('accounts').select('*')
      .eq('identity_code', identity).contains('phones', [phone]);
    if (error || !accs || accs.length === 0) {
      showMsg('mineMsg', '手机号与身份码不匹配，请核对', 'err');
      qs('mineList').innerHTML = '';
      return;
    }
    const account = accs[0];
    const phones = account.phones || [];
    const { data: parcels } = await db.from('parcels').select('*')
      .in('recipient_phone', phones).order('id', { ascending: false });
    showMsg('mineMsg', '');
    lastPhone = phone; lastIdentity = identity;
    renderMine(account, parcels || []);
  } catch (e) { showMsg('mineMsg', '查询失败：' + (e.message || e), 'err'); }
}

function renderMine(account, parcels) {
  const list = qs('mineList');
  const phones = (account.phones || []).join('、');
  myParcels = parcels || [];

  // 顶部总览：三类状态数量 + 身份码
  renderOverview(account, myParcels);

  let html = '<p class="muted small">账号「' + account.name + '」 · 绑定手机号：' + phones +
    ' · 身份码 ' + account.identity_code + '</p>';
  if (parcels.length === 0) {
    html += '<p class="msg info mt">暂无包裹，可点击右上角「同步我的快递」拉取。</p>';
    list.innerHTML = html;
    if (pickupMap) pickupMap.markParcels([]);
    return;
  }
  const pending = parcels.filter(function (p) { return p.status === 'pending' && p.shelf_no; });
  html += '<div style="overflow-x:auto;" class="mt"><table><thead><tr>' +
    '<th>状态</th><th>收件人</th><th>手机号</th><th>货架</th><th>取件码</th><th>入库时间</th>' +
    '</tr></thead><tbody>';
  parcels.forEach(function (p) {
    html += '<tr>' +
      '<td><span class="tag ' + p.status + '">' + (STATUS_TEXT[p.status] || p.status) + '</span></td>' +
      '<td>' + maskName(p.recipient_name) + '</td>' +
      '<td class="small muted">' + p.recipient_phone + '</td>' +
      '<td>' + (p.shelf_no ? '<a href="' + mapLink(p.shelf_no) + '">' + p.shelf_no + '</a>' : '—') + '</td>' +
      '<td><strong>' + p.pickup_code + '</strong></td>' +
      '<td class="small muted">' + (p.registered_at ? new Date(p.registered_at).toLocaleString() : '') + '</td>' +
      '</tr>';
  });
  html += '</tbody></table></div>';

  if (pending.length > 1) {
    html += '<p class="msg info mt">你有 <b>' + pending.length + '</b> 件待取，点下方「在地图上找我的包裹」可把这些货架一次性标在地图上。</p>';
  }
  list.innerHTML = html;

  // 同步到地图
  if (pickupMap) {
    pickupMap.markParcels(pending.map(function (p) {
      return { shelf_no: String(p.shelf_no), pickup_code: p.pickup_code };
    }));
    // 只有 1 件时自动定位；多件则等用户点按钮规划最优路线，避免每次查询都跳动
    if (pending.length === 1) pickupMap.focus(String(pending[0].shelf_no));
  }
}

qs('btnMine').onclick = loadMine;

// ---- 动态取件码（60 秒有效、一次性）----
qs('btnPickupToken').onclick = async function () {
  const phone = qs('minePhone').value.trim() || lastPhone;
  const identity = qs('mineIdentity').value.trim() || lastIdentity;
  if (!phone || !identity) { showMsg('mineMsg', '请先查询或绑定，再生成动态取件码', 'err'); return; }
  try {
    const { data: accs } = await db.from('accounts').select('*')
      .eq('identity_code', identity).contains('phones', [phone]);
    if (!accs || accs.length === 0) { showMsg('mineMsg', '手机号与身份码不匹配', 'err'); return; }
    const account = accs[0];
    const token = 'PT-' + randHex(16);
    const expires = new Date(Date.now() + 60000).toISOString();
    await db.from('pickup_tokens').insert({ account_id: account.id, token, expires_at: expires, used: false });
    showMsg('mineMsg', '');
    qs('tokenBox').classList.remove('hidden');
    qs('tokenCode').textContent = token;
    renderQR('tokenQr', token, 160);
    startCountdown(60);
  } catch (e) { showMsg('mineMsg', '生成失败：' + (e.message || e), 'err'); }
};

function startCountdown(ttl) {
  if (tokenTimer) clearInterval(tokenTimer);
  let remain = ttl;
  const el = qs('tokenCountdown');
  function tick() {
    el.textContent = '剩余有效时间：' + remain + ' 秒（过期后需重新生成）';
    if (remain <= 0) {
      clearInterval(tokenTimer);
      qs('tokenCode').textContent = '已失效';
      qs('tokenQr').innerHTML = '<span class="muted small">取件码已失效，请重新生成</span>';
      el.textContent = '取件码已失效';
    }
    remain--;
  }
  tick();
  tokenTimer = setInterval(tick, 1000);
}

// ---- 同步我的快递 ----
qs('btnSync').onclick = async function () {
  const phone = qs('minePhone').value.trim() || lastPhone;
  const identity = qs('mineIdentity').value.trim() || lastIdentity;
  if (!phone || !identity) { showMsg('mineMsg', '请先查询或绑定，再同步', 'err'); return; }
  showMsg('mineMsg', '同步中…', 'info');
  try {
    const { data: accs } = await db.from('accounts').select('*')
      .eq('identity_code', identity).contains('phones', [phone]);
    if (!accs || accs.length === 0) { showMsg('mineMsg', '手机号与身份码不匹配', 'err'); return; }
    const account = accs[0];
    let total = 0;
    for (const ph of (account.phones || [])) {
      total += await syncByPhone(ph, account.name);
    }
    showMsg('mineMsg', '同步完成，新增 ' + total + ' 个包裹，正在刷新…', 'ok');
    loadMine();
  } catch (e) { showMsg('mineMsg', '同步失败：' + (e.message || e), 'err'); }
};

// ---- ③ 单件查询 ----
qs('btnQuery').onclick = async function () {
  const phone = qs('phone').value.trim();
  const code = qs('code').value.trim();
  if (!phone || !code) { showMsg('msg', '请输入手机号和取件码', 'err'); return; }
  try {
    const { data, error } = await db.from('parcels').select('*')
      .eq('recipient_phone', phone).eq('pickup_code', code);
    if (error || !data || data.length === 0) {
      showMsg('msg', '未查询到包裹，请核对手机号与取件码', 'err');
      qs('result').classList.add('hidden');
      return;
    }
    const p = data[0];
    showMsg('msg', '');
    qs('statusTag').textContent = STATUS_TEXT[p.status] || p.status;
    qs('statusTag').className = 'tag ' + p.status;
    qs('pickupCode').textContent = p.pickup_code;
    qs('rName').textContent = maskName(p.recipient_name);
    qs('rShelf').textContent = p.shelf_no || '—';
    qs('rTracking').textContent = p.tracking_no || '—';
    qs('rTime').textContent = p.registered_at ? new Date(p.registered_at).toLocaleString() : '—';
    qs('rPicked').textContent = p.picked_at ? new Date(p.picked_at).toLocaleString() : '—';
    qs('result').classList.remove('hidden');
    renderQR('qrcode', p.qr_token);
    // 地图定位到该包裹所在货架
    if (pickupMap && p.shelf_no && ShelfMap.has(String(p.shelf_no))) {
      pickupMap.markParcels([{ shelf_no: String(p.shelf_no), pickup_code: p.pickup_code }]);
      pickupMap.focus(String(p.shelf_no));
    }
  } catch (e) { showMsg('msg', '网络错误，请稍后再试', 'err'); }
};

// ---- ④ 异常反馈 ----
qs('btnEx').onclick = async function () {
  const phone = qs('exPhone').value.trim();
  const code = qs('exCode').value.trim();
  const type = qs('exType').value;
  const desc = qs('exDesc').value.trim();
  if (!phone || !code) { showMsg('exMsg', '请填写手机号和取件码', 'err'); return; }
  try {
    const { data: parcels } = await db.from('parcels').select('id')
      .eq('recipient_phone', phone).eq('pickup_code', code);
    if (!parcels || parcels.length === 0) { showMsg('exMsg', '包裹不存在，请核对手机号与取件码', 'err'); return; }
    const parcelId = parcels[0].id;
    await db.from('exceptions').insert({ parcel_id: parcelId, type: type, description: desc, status: 'open' });
    await db.from('parcels').update({ status: 'exception' }).eq('id', parcelId);
    showMsg('exMsg', '异常已提交，工作人员会尽快处理', 'ok');
    qs('exDesc').value = '';
  } catch (e) { showMsg('exMsg', '提交失败：' + (e.message || e), 'err'); }
};
