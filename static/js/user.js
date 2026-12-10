// 用户端逻辑
function qs(id) { return document.getElementById(id); }

function showMsg(id, text, type) {
  const el = qs(id);
  if (!text) { el.innerHTML = ''; el.className = 'msg hidden'; return; }
  el.className = 'msg ' + (type || 'info');
  el.textContent = text;
}

function renderQR(elId, token, size) {
  const el = qs(elId);
  el.innerHTML = '';
  if (typeof QRCode !== 'undefined') {
    new QRCode(el, { text: token, width: size || 150, height: size || 150 });
  } else {
    el.innerHTML = '<span class="muted small">二维码组件未加载（可能网络受限），请直接使用身份码/取件码</span>';
  }
}

const ST_TEXT = { pending: '待取', picked: '已取', expired: '滞留', exception: '异常' };

// 记住最近一次绑定/查询用的手机号与身份码，方便「同步」
let lastPhone = '', lastIdentity = '';

// ---- ① 绑定手机号 ----
qs('btnBind').onclick = async function () {
  const phone = qs('bindPhone').value.trim();
  const name = qs('bindName').value.trim();
  const identity = qs('bindIdentity').value.trim();
  if (!phone) { showMsg('bindMsg', '请输入手机号', 'err'); return; }
  try {
    const r = await fetch('/api/account/bind', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: phone, name: name, identity_code: identity })
    });
    const d = await r.json();
    if (!d.ok) { showMsg('bindMsg', d.msg || '绑定失败', 'err'); return; }
    showMsg('bindMsg', d.msg + '（身份码 ' + d.identity_code + '）', 'ok');
    qs('bindResult').classList.remove('hidden');
    qs('identityCode').textContent = d.identity_code;
    renderQR('identityQr', d.identity_qr_token);
    if (d.phones) { qs('boundPhones').textContent = d.phones.join('、'); }
    lastPhone = phone;
    lastIdentity = d.identity_code;
    qs('minePhone').value = phone;
    qs('mineIdentity').value = d.identity_code;
  } catch (e) { showMsg('bindMsg', '网络错误，请稍后再试', 'err'); }
};

// ---- ② 我的包裹（一键查件）----
async function loadMine() {
  const phone = qs('minePhone').value.trim();
  const identity = qs('mineIdentity').value.trim();
  if (!phone || !identity) { showMsg('mineMsg', '请输入手机号和身份码', 'err'); return; }
  showMsg('mineMsg', '查询中…', 'info');
  try {
    const r = await fetch('/api/account/mine?phone=' + encodeURIComponent(phone) +
      '&identity=' + encodeURIComponent(identity));
    const d = await r.json();
    if (!d.ok) { showMsg('mineMsg', d.msg || '查询失败', 'err'); qs('mineList').innerHTML = ''; return; }
    showMsg('mineMsg', '');
    lastPhone = phone; lastIdentity = identity;
    renderMine(d);
  } catch (e) { showMsg('mineMsg', '网络错误', 'err'); }
}

function renderMine(d) {
  const list = qs('mineList');
  const phones = (d.account.phones || []).join('、');
  let html = '<p class="muted small">账号「' + d.account.name + '」 · 绑定手机号：' + phones +
    ' · 身份码 ' + d.account.identity_code + '</p>';
  const parcels = d.parcels || [];
  if (parcels.length === 0) {
    html += '<p class="msg info mt">暂无包裹，可点击右上角「同步我的快递」拉取。</p>';
    list.innerHTML = html;
    return;
  }
  html += '<div style="overflow-x:auto;" class="mt"><table><thead><tr>' +
    '<th>状态</th><th>收件人</th><th>手机号</th><th>货架</th><th>取件码</th><th>入库时间</th>' +
    '</tr></thead><tbody>';
  parcels.forEach(function (p) {
    html += '<tr>' +
      '<td><span class="tag ' + p.status + '">' + (ST_TEXT[p.status] || p.status) + '</span></td>' +
      '<td>' + p.recipient_name + '</td>' +
      '<td class="small muted">' + p.recipient_phone + '</td>' +
      '<td>' + (p.shelf_no || '—') + '</td>' +
      '<td><strong>' + p.pickup_code + '</strong></td>' +
      '<td class="small muted">' + (p.registered_at || '') + '</td>' +
      '</tr>';
  });
  html += '</tbody></table></div>';
  list.innerHTML = html;
}

qs('btnMine').onclick = loadMine;

// ---- 动态取件码（60 秒有效、一次性）----
let tokenTimer = null;

qs('btnPickupToken').onclick = async function () {
  const phone = qs('minePhone').value.trim() || lastPhone;
  const identity = qs('mineIdentity').value.trim() || lastIdentity;
  if (!phone || !identity) { showMsg('mineMsg', '请先查询或绑定，再生成动态取件码', 'err'); return; }
  try {
    const r = await fetch('/api/account/pickup-token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: phone, identity: identity })
    });
    const d = await r.json();
    if (!d.ok) { showMsg('mineMsg', d.msg || '生成失败', 'err'); return; }
    showMsg('mineMsg', '');
    qs('tokenBox').classList.remove('hidden');
    qs('tokenCode').textContent = d.token;
    renderQR('tokenQr', d.token, 160);
    startCountdown(d.ttl || 60);
  } catch (e) { showMsg('mineMsg', '网络错误', 'err'); }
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
    const r = await fetch('/api/account/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: phone, identity: identity })
    });
    const d = await r.json();
    if (!d.ok) { showMsg('mineMsg', d.msg || '同步失败', 'err'); return; }
    showMsg('mineMsg', d.msg + '，正在刷新…', 'ok');
    loadMine();
  } catch (e) { showMsg('mineMsg', '网络错误', 'err'); }
};

// ---- ③ 单件查询 ----
qs('btnQuery').onclick = async function () {
  const phone = qs('phone').value.trim();
  const code = qs('code').value.trim();
  if (!phone || !code) { showMsg('msg', '请输入手机号和取件码', 'err'); return; }
  try {
    const r = await fetch('/api/query?phone=' + encodeURIComponent(phone) + '&code=' + encodeURIComponent(code));
    const d = await r.json();
    if (!d.ok) { showMsg('msg', d.msg || '查询失败', 'err'); qs('result').classList.add('hidden'); return; }
    showMsg('msg', '');
    const p = d.parcel;
    qs('statusTag').textContent = p.status_text;
    qs('statusTag').className = 'tag ' + p.status;
    qs('pickupCode').textContent = p.pickup_code;
    qs('rName').textContent = p.recipient_name;
    qs('rShelf').textContent = p.shelf_no || '—';
    qs('rTracking').textContent = p.tracking_no || '—';
    qs('rTime').textContent = p.registered_at || '—';
    qs('rPicked').textContent = p.picked_at || '—';
    qs('result').classList.remove('hidden');
    renderQR('qrcode', p.qr_token);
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
    const r = await fetch('/api/exceptions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: phone, code: code, type: type, description: desc })
    });
    const d = await r.json();
    showMsg('exMsg', d.msg || '提交失败', d.ok ? 'ok' : 'err');
    if (d.ok) { qs('exDesc').value = ''; }
  } catch (e) { showMsg('exMsg', '网络错误，请稍后再试', 'err'); }
};
