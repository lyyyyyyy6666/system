// 用户端逻辑（纯前端 + 云数据库）
let lastPhone = '', lastIdentity = '';
let tokenTimer = null;
let pickupMap = null;        // 货架地图实例
let myParcels = [];          // 当前用户名下的包裹（供地图规划用）

// ---- 地图初始化 ----
try {
  if (typeof ShelfMap !== 'undefined' && qs('shelfMap')) {
    pickupMap = ShelfMap.mount('#shelfMap');
  }
} catch (e) { console.warn('货架地图初始化失败：', e); }

// 用「我的待取包裹」规划最优路线
qs('btnMapPlan').onclick = function () {
  if (!pickupMap) return;
  const pend = (myParcels || []).filter(function (p) {
    return p.status === 'pending' && p.shelf_no && ShelfMap.has(String(p.shelf_no));
  });
  if (pend.length === 0) {
    showMsg('mineMsg', '暂无可规划的待取包裹，请先查询「我的包裹」', 'err');
    return;
  }
  if (pend.length === 1) {
    pickupMap.focus(String(pend[0].shelf_no));
    showMsg('mineMsg', '只有 1 件待取，已在地图上定位到 ' + pend[0].shelf_no + ' 号货架', 'ok');
    return;
  }
  const nos = pend.map(function (p) { return String(p.shelf_no); });
  const res = pickupMap.plan(nos);
  if (res) {
    const meters = (res.length / 680 * 38).toFixed(0);
    showMsg('mineMsg', '已规划 ' + res.steps.length + ' 件待取，建议走 ' + res.gate.name +
      ' 门，总路程约 ' + meters + ' 米（路线见下方地图）', 'ok');
    const card = qs('shelfMap');
    if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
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
        const { data: up } = await db.from('accounts').update({ phones: newPhones }).eq('id', account.id).select();
        account = up[0];
        showMsg('bindMsg', '绑定成功，已追加到身份码 ' + account.identity_code, 'ok');
      } else {
        const code = await genIdentityCode();
        const { data: created } = await db.from('accounts').insert({
          identity_code: code, identity_qr_token: 'UID-' + randHex(16),
          name: name || phone, phones: [phone],
        }).select();
        account = created[0];
        showMsg('bindMsg', '绑定成功（身份码 ' + code + '）', 'ok');
      }
    }

    qs('bindResult').classList.remove('hidden');
    qs('identityCode').textContent = account.identity_code;
    renderQR('identityQr', account.identity_qr_token);
    qs('boundPhones').textContent = (account.phones || []).join('、');
    lastPhone = phone; lastIdentity = account.identity_code;
    qs('minePhone').value = phone;
    qs('mineIdentity').value = account.identity_code;
  } catch (e) { showMsg('bindMsg', '操作失败：' + (e.message || e), 'err'); }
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
      '<td>' + (p.shelf_no ? '<a href="map.html?shelf=' + p.shelf_no + '">' + p.shelf_no + '</a>' : '—') + '</td>' +
      '<td><strong>' + p.pickup_code + '</strong></td>' +
      '<td class="small muted">' + (p.registered_at ? new Date(p.registered_at).toLocaleString() : '') + '</td>' +
      '</tr>';
  });
  html += '</tbody></table></div>';

  if (pending.length > 1) {
    html += '<p class="msg info mt">你有 <b>' + pending.length + '</b> 件待取，点「用我的待取包裹规划路线」可算出最省路的取件顺序。</p>';
  }
  list.innerHTML = html;

  // 同步到地图
  if (pickupMap) {
    pickupMap.markParcels(pending.map(function (p) {
      return { shelf_no: String(p.shelf_no), pickup_code: p.pickup_code };
    }));
    // 只有 1 件时自动定位；多件则让用户点按钮规划，避免每次查询都重排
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
