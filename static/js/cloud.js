// 云服务初始化 + 公共工具函数（所有页面共用）
const cloud = WorkBuddyCloud.createWorkBuddyCloud({
  endpoint: 'https://pickup-station-45947.app.workbuddy.host',
  oauthRelayBaseUrl: 'https://www.workbuddy.cn/v2/as/genie-baas/oauth',
  publishableKey: 'wbpk_BtS209Z0yn4E8NoIJaKabp_BVcnI6rPz69K9xxr7idE9lH5vUa8o9PD',
});

const db = cloud.database;

// 线上站点需要 sharecode 才能访问。页面上所有站内 .html 链接统一补上该参数，
// 否则跳转后会 403（看不到新页面）。
(function patchInternalLinks() {
  var search = location.search || '';
  if (!search) return;
  function fix() {
    var as = document.querySelectorAll('a[href]');
    for (var i = 0; i < as.length; i++) {
      var a = as[i];
      var href = a.getAttribute('href');
      if (!href) continue;
      // 只处理站内 .html 链接，跳过外链、锚点、javascript: 和已带参数的
      if (/^(https?:)?\/\//i.test(href)) continue;
      if (/^(#|javascript:|mailto:)/i.test(href)) continue;
      if (!/\.html(\?|#|$)/i.test(href)) continue;
      if (/[?&]sharecode=/.test(href)) continue;
      a.setAttribute('href', href + (href.indexOf('?') >= 0 ? '&' : '?') + search.replace(/^\?/, ''));
    }
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', fix);
  } else {
    fix();
  }
})();

const STATUS_TEXT = { pending: '待取', picked: '已取', expired: '滞留', exception: '异常' };

// 用户端三类快递状态：在途 / 代取件 / 已签收（供总览卡片使用）
// - 已签收：picked / signed
// - 代取件：显式标记 proxy_name 或 proxy=true 的包裹
// - 在途：其余未签收的包裹（待取 / 滞留 / 异常等在站流转中的件）
const PHASE_TEXT = { transit: '在途', proxy: '代取件', signed: '已签收' };
function parcelPhase(p) {
  if (!p) return 'transit';
  if (p.status === 'picked' || p.status === 'signed') return 'signed';
  if (p.proxy_name || p.proxy === true || p.pickup_type === 'proxy') return 'proxy';
  return 'transit';
}

// 管理密码（课程演示用简化方案；生产应改用云服务 Auth）
const ADMIN_PWD = 'admin123';
const STAFF_PWD = 'staff123';

function qs(id) { return document.getElementById(id); }

function maskName(name) {
  if (!name) return '';
  return name.length <= 1 ? name : name[0] + '**';
}

function randHex(n) {
  const chars = 'abcdef0123456789';
  let s = '';
  for (let i = 0; i < n; i++) s += chars[Math.floor(Math.random() * 16)];
  return s;
}

// 安全插入：返回写入后的完整行。
// 云库的 insert().select() 在唯一约束冲突等情况下 data 为 null（且不会自动重试），
// 直接取 data[0] 会抛 “null is not an object”。这里统一处理：重试 + 明确报错。
//   table   表名
//   build   每次尝试都重新生成一行（用于刷新唯一字段，如 token / 码）
//   retries 失败重试次数
async function insertOne(table, build, retries) {
  const max = (retries == null ? 3 : retries);
  let lastErr = null;
  for (let i = 0; i < max; i++) {
    const row = typeof build === 'function' ? await build(i) : build;
    const { data, error } = await db.from(table).insert(row).select();
    if (!error && data && data.length) return data[0];
    lastErr = error || { message: '写入未返回数据' };
    // 非唯一冲突（如字段缺失、权限问题）重试也没用，直接抛出
    const code = String(lastErr.code || '');
    const msg = String(lastErr.message || '');
    const isDup = code.indexOf('23505') >= 0 || /duplicate key|unique constraint/i.test(msg);
    if (!isDup) break;
  }
  const e = new Error((lastErr && lastErr.message) || '写入失败');
  e.code = lastErr && lastErr.code;
  throw e;
}

// 生成 6 位取件码（跨表查重）
async function genPickupCode() {
  for (;;) {
    const code = String(Math.floor(Math.random() * 1000000)).padStart(6, '0');
    const { data } = await db.from('parcels').select('id').eq('pickup_code', code);
    const { data: acc } = await db.from('accounts').select('id').eq('identity_code', code);
    if ((!data || data.length === 0) && (!acc || acc.length === 0)) return code;
  }
}

// 生成 6 位身份码（跨表查重）
async function genIdentityCode() {
  for (;;) {
    const code = String(Math.floor(Math.random() * 1000000)).padStart(6, '0');
    const { data } = await db.from('accounts').select('id').eq('identity_code', code);
    const { data: p } = await db.from('parcels').select('id').eq('pickup_code', code);
    if ((!data || data.length === 0) && (!p || p.length === 0)) return code;
  }
}

// 货架分配：在 1~281 号中选「待取包裹最少」的货架
// 货架号与驿站平面图一一对应（见 static/js/shelfmap-layout.js），
// 这样用户查到的货架号能直接在地图上定位。
const SHELF_MIN = 1;
const SHELF_MAX = 281;

async function assignShelf() {
  const { data } = await db.from('parcels').select('shelf_no').eq('status', 'pending');
  const used = {};
  (data || []).forEach(function (r) { if (r.shelf_no) used[r.shelf_no] = (used[r.shelf_no] || 0) + 1; });
  let best = String(SHELF_MIN), bestCount = Infinity;
  for (let i = SHELF_MIN; i <= SHELF_MAX; i++) {
    const shelf = String(i);
    const c = used[shelf] || 0;
    if (c < bestCount) { bestCount = c; best = shelf; }
  }
  return best;
}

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
    el.innerHTML = '<span class="muted small">二维码组件未加载（网络受限），请使用取件码</span>';
  }
}

// 模拟订单源：给某个手机号「同步」一批各平台快递
// shelf_no 可显式指定（演示「多件最优路线」时把包裹分散到驿站不同区域）；
// 不指定则按「待取最少」自动分配。status 缺省为 pending。
const DEMO_PHONE = '13800000001';
const MOCK_PARCELS = {
  [DEMO_PHONE]: [
    { tracking_no: 'SF-2026121001', platform: '顺丰', recipient_name: '张伟', shelf_no: '245' },
    { tracking_no: 'JD-2026121002', platform: '京东', recipient_name: '张伟', shelf_no: '8' },
    { tracking_no: 'ZT-2026121003', platform: '中通', recipient_name: '张伟', shelf_no: '137' },
    { tracking_no: 'YT-2026121004', platform: '圆通', recipient_name: '张伟', shelf_no: '197' },
    { tracking_no: 'YD-2026121005', platform: '韵达', recipient_name: '张伟', shelf_no: '301' },
    { tracking_no: 'PDD-2026121006', platform: '拼多多', recipient_name: '张伟', shelf_no: '64', status: 'picked' },
  ],
  '13800000002': [
    { tracking_no: 'JD-2026120801', platform: '京东', recipient_name: '李娜' },
    { tracking_no: 'PDD-2026120801', platform: '拼多多', recipient_name: '李娜' },
    { tracking_no: 'DY-2026120801', platform: '抖音', recipient_name: '李娜' },
  ],
  '13800000003': [
    { tracking_no: 'JD-2026120802', platform: '京东', recipient_name: '王强' },
  ],
};

async function syncByPhone(phone, name) {
  const items = MOCK_PARCELS[phone] || [];
  let created = 0;
  for (const it of items) {
    const { data: exist } = await db.from('parcels').select('id').eq('tracking_no', it.tracking_no);
    if (exist && exist.length > 0) continue;
    // 显式指定货架优先；否则自动分配
    const shelf = it.shelf_no ? String(it.shelf_no) : await assignShelf();
    const code = await genPickupCode();
    const row = {
      tracking_no: it.tracking_no,
      recipient_name: it.recipient_name || name || phone,
      recipient_phone: phone,
      shelf_no: shelf,
      pickup_code: code,
      qr_token: 'PK-' + randHex(16),
      status: it.status || 'pending',
    };
    if (row.status === 'picked') row.picked_at = new Date().toISOString();
    const { error } = await db.from('parcels').insert(row);
    if (!error) created++;
  }
  return created;
}
