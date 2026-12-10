# -*- coding: utf-8 -*-
"""
驿站取件系统 —— Flask 后端（单文件）
================================================
功能：包裹入库登记、货架自动分配、取件码/二维码生成、用户自助查询、
     扫码核销、异常工单、数据看板、微信订阅消息预留接口。
技术栈：Flask + SQLite（零配置）
运行：python app.py  ->  http://127.0.0.1:5000
默认账号：admin / admin123（管理员），staff / staff123（店员）
"""
import os
import sqlite3
import hashlib
import secrets
import uuid
import random
import json
import base64
from datetime import datetime, timedelta
from functools import wraps

from flask import Flask, request, jsonify, render_template, g

app = Flask(__name__)
try:
    app.json.ensure_ascii = False  # 保证 JSON 中文不转义
except Exception:
    app.config['JSON_AS_ASCII'] = False

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(BASE_DIR, 'pickup.db')

# 登录会话（内存态，课程演示够用；服务重启后需重新登录）
SESSIONS = {}

# 包裹状态
STATUS = {
    'pending': '待取',
    'picked': '已取',
    'expired': '滞留',
    'exception': '异常',
}

# 货架配置：3 个分区（A/B/C），各 12 个货架，每个货架容量 50
ZONES = ['A', 'B', 'C']
SHELVES_PER_ZONE = 12
SHELF_CAPACITY = 50


# ------------------------------------------------------------------
# 数据库
# ------------------------------------------------------------------
def get_db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute('PRAGMA foreign_keys = ON')
    return conn


def init_db():
    """建表 + 首次写入种子数据"""
    conn = get_db()
    cur = conn.cursor()
    cur.executescript('''
    CREATE TABLE IF NOT EXISTS staff (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'staff',
        display_name TEXT
    );
    CREATE TABLE IF NOT EXISTS shelves (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        shelf_no TEXT UNIQUE NOT NULL,
        zone TEXT NOT NULL,
        capacity INTEGER DEFAULT 50,
        current INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS parcels (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tracking_no TEXT UNIQUE,
        recipient_name TEXT NOT NULL,
        recipient_phone TEXT NOT NULL,
        shelf_no TEXT,
        pickup_code TEXT UNIQUE NOT NULL,
        qr_token TEXT UNIQUE NOT NULL,
        status TEXT DEFAULT 'pending',
        staff_id INTEGER,
        registered_at TEXT,
        picked_at TEXT,
        expire_at TEXT
    );
    CREATE TABLE IF NOT EXISTS exceptions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        parcel_id INTEGER,
        type TEXT,
        description TEXT,
        status TEXT DEFAULT 'open',
        created_at TEXT,
        resolved_at TEXT
    );
    CREATE TABLE IF NOT EXISTS operations_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        parcel_id INTEGER,
        staff_id INTEGER,
        action TEXT,
        detail TEXT,
        created_at TEXT
    );
    CREATE TABLE IF NOT EXISTS notifications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        parcel_id INTEGER,
        channel TEXT,
        title TEXT,
        content TEXT,
        status TEXT,
        created_at TEXT
    );
    CREATE TABLE IF NOT EXISTS calls (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        parcel_id INTEGER,
        pickup_code TEXT,
        shelf_no TEXT,
        called_at TEXT
    );
    CREATE TABLE IF NOT EXISTS accounts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        identity_code TEXT UNIQUE NOT NULL,
        identity_qr_token TEXT UNIQUE NOT NULL,
        name TEXT,
        created_at TEXT
    );
    CREATE TABLE IF NOT EXISTS account_phones (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id INTEGER NOT NULL,
        phone TEXT UNIQUE NOT NULL,
        name TEXT,
        bound_at TEXT
    );
    CREATE TABLE IF NOT EXISTS pickup_tokens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id INTEGER NOT NULL,
        token TEXT UNIQUE NOT NULL,
        expires_at TEXT NOT NULL,
        used INTEGER DEFAULT 0,
        created_at TEXT
    );
    CREATE TABLE IF NOT EXISTS orders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        platform TEXT DEFAULT 'mock',
        order_no TEXT UNIQUE,
        tracking_no TEXT,
        recipient_phone TEXT NOT NULL,
        recipient_name TEXT NOT NULL,
        status TEXT DEFAULT 'ordered',
        parcel_id INTEGER,
        synced_at TEXT
    );
    ''')
    conn.commit()

    # 种子数据：仅当 staff 表为空时写入
    if cur.execute('SELECT COUNT(*) c FROM staff').fetchone()['c'] == 0:
        seed(conn)
    conn.close()


def seed(conn):
    cur = conn.cursor()
    now = datetime.now()

    # 1) 员工账号（密码用 sha256+盐）
    for uname, pwd, role, disp in [
        ('admin', 'admin123', 'admin', '系统管理员'),
        ('staff', 'staff123', 'staff', '驿站店员小王'),
    ]:
        cur.execute(
            'INSERT INTO staff(username, password_hash, role, display_name) VALUES(?,?,?,?)',
            (uname, hash_pwd(pwd), role, disp),
        )

    # 2) 货架
    for zone in ZONES:
        for i in range(1, SHELVES_PER_ZONE + 1):
            cur.execute(
                'INSERT INTO shelves(shelf_no, zone, capacity, current) VALUES(?,?,?,0)',
                (f'{zone}{i:02d}', zone, SHELF_CAPACITY),
            )

    # 3) 示例包裹（覆盖各状态，便于演示看板与查询）
    demo = [
        # (运单号, 收件人, 手机号, 状态)
        ('SF123456789001', '张伟', '13800000001', 'pending'),
        ('SF123456789002', '李娜', '13800000002', 'pending'),
        ('YT987654321001', '王强', '13800000003', 'pending'),
        ('YT987654321002', '赵敏', '13800000004', 'pending'),
        ('JD111222333001', '刘洋', '13800000005', 'picked'),
        ('JD111222333002', '陈静', '13800000006', 'picked'),
        ('SF555666777001', '周杰', '13800000007', 'expired'),
        ('YT888999000001', '吴昊', '13800000008', 'exception'),
    ]
    for tracking, name, phone, status in demo:
        shelf = assign_shelf_conn(cur)
        code = gen_pickup_code(cur)
        token = gen_qr_token()
        registered = now - timedelta(hours=6)
        picked = now - timedelta(hours=2) if status == 'picked' else None
        expire = now + timedelta(days=3)
        if status == 'expired':
            registered = now - timedelta(days=6)
            expire = now - timedelta(days=2)
        cur.execute(
            'INSERT INTO parcels(tracking_no, recipient_name, recipient_phone, shelf_no, '
            'pickup_code, qr_token, status, staff_id, registered_at, picked_at, expire_at) '
            'VALUES(?,?,?,?,?,?,?,?,?,?,?)',
            (tracking, name, phone, shelf, code, token, status, 2,
             fmt(registered), fmt(picked) if picked else None, fmt(expire)),
        )
        if status == 'exception':
            parcel_id = cur.lastrowid
            cur.execute(
                'INSERT INTO exceptions(parcel_id, type, description, status, created_at) '
                'VALUES(?,?,?,?,?)',
                (parcel_id, 'damaged', '外包装破损，需收件人现场确认', 'open', fmt(now)),
            )

    # 4) 示例绑定账号（演示「多手机号绑定 + 身份码一键查件」）
    #    身份码 888888 对应手机号 13800000002（李娜，名下已有 1 个待取包裹）
    cur.execute(
        'INSERT INTO accounts(identity_code, identity_qr_token, name, created_at) '
        'VALUES(?,?,?,?)',
        ('888888', 'UID-demo0000000000001', '李娜', fmt(now)),
    )
    account_id = cur.lastrowid
    cur.execute(
        'INSERT INTO account_phones(account_id, phone, name, bound_at) VALUES(?,?,?,?)',
        (account_id, '13800000002', '李娜', fmt(now)),
    )

    conn.commit()


# ------------------------------------------------------------------
# 工具函数
# ------------------------------------------------------------------
def fmt(dt):
    return dt.strftime('%Y-%m-%d %H:%M:%S')


def hash_pwd(pwd):
    salt = 'pickgo-salt'
    return hashlib.sha256((salt + pwd).encode('utf-8')).hexdigest()


def gen_pickup_code(cur):
    """生成 6 位数字取件码（与身份码跨表保证唯一）"""
    while True:
        code = f'{secrets.randbelow(1000000):06d}'
        if (cur.execute('SELECT 1 FROM parcels WHERE pickup_code=?', (code,)).fetchone() is None
                and cur.execute('SELECT 1 FROM accounts WHERE identity_code=?', (code,)).fetchone() is None):
            return code


def gen_identity_code(cur):
    """生成 6 位数字取件身份码（与取件码跨表保证唯一）"""
    while True:
        code = f'{secrets.randbelow(1000000):06d}'
        if (cur.execute('SELECT 1 FROM accounts WHERE identity_code=?', (code,)).fetchone() is None
                and cur.execute('SELECT 1 FROM parcels WHERE pickup_code=?', (code,)).fetchone() is None):
            return code


def gen_qr_token():
    return 'PK-' + uuid.uuid4().hex[:16]


def gen_identity_qr_token():
    return 'UID-' + uuid.uuid4().hex[:16]


def assign_shelf_conn(cur):
    """货架自动分配：优先选当前占用最少且未满的货架"""
    row = cur.execute(
        'SELECT shelf_no FROM shelves WHERE current < capacity '
        'ORDER BY current ASC, shelf_no ASC LIMIT 1'
    ).fetchone()
    if row is None:
        return None
    cur.execute('UPDATE shelves SET current = current + 1 WHERE shelf_no=?', (row['shelf_no'],))
    return row['shelf_no']


def mask_name(name):
    """收件人姓名脱敏：张伟 -> 张**"""
    if not name:
        return ''
    if len(name) <= 1:
        return name
    return name[0] + '**'


def log(conn, parcel_id, staff_id, action, detail=''):
    conn.execute(
        'INSERT INTO operations_log(parcel_id, staff_id, action, detail, created_at) '
        'VALUES(?,?,?,?,?)',
        (parcel_id, staff_id, action, detail, fmt(datetime.now())),
    )


def row2dict(row):
    return dict(row) if row else None


# ------------------------------------------------------------------
# 通知模块（含微信订阅消息预留接口）
# ------------------------------------------------------------------
def notify_in_app(conn, parcel, shelf_no):
    """站内通知：包裹到站"""
    conn.execute(
        'INSERT INTO notifications(parcel_id, channel, title, content, status, created_at) '
        'VALUES(?,?,?,?,?,?)',
        (parcel['id'], 'in_app', '包裹已到站',
         f'您的包裹已到站，取件码 {parcel["pickup_code"]}，货架 {shelf_no}',
         'sent', fmt(datetime.now())),
    )


def notify_wechat_subscribe(conn, parcel, phone):
    """
    【预留接口】微信订阅消息
    说明：需 1) 小程序/公众号认证主体 2) 订阅消息模板 3) access_token 4) 用户 openid。
    课程项目不真实接入，仅落库标记 skipped，便于后续替换为真实调用。
    """
    conn.execute(
        'INSERT INTO notifications(parcel_id, channel, title, content, status, created_at) '
        'VALUES(?,?,?,?,?,?)',
        (parcel['id'], 'wechat_subscribe', '取件通知',
         f'收件人 {phone} 的包裹已到站（待接入微信订阅消息）',
         'skipped', fmt(datetime.now())),
    )
    # TODO: 此处后续替换为真实微信订阅消息调用：
    #   access_token = get_access_token(appid, secret)
    #   resp = requests.post(f'https://api.weixin.qq.com/cgi-bin/message/subscribe/send',
    #                        params={'access_token': access_token},
    #                        json={'touser': openid, 'template_id': ..., 'data': {...}})


def notify_sms(conn, parcel, phone):
    """【预留接口】短信通知（需短信服务商，同样仅落库标记）"""
    conn.execute(
        'INSERT INTO notifications(parcel_id, channel, title, content, status, created_at) '
        'VALUES(?,?,?,?,?,?)',
        (parcel['id'], 'sms', '取件通知',
         f'收件人 {phone} 的包裹已到站（待接入短信服务商）',
         'skipped', fmt(datetime.now())),
    )


# ------------------------------------------------------------------
# 平台适配层：多个数据源统一产出「包裹登记请求」，可无缝替换真实对接
# ------------------------------------------------------------------
def register_parcel_from_order(conn, order, staff_id=None):
    """把一条订单登记为包裹（自动分配货架 + 取件码），返回包裹 dict；重复单号返回 None"""
    tracking = order.get('tracking_no')
    if tracking:
        exist = conn.execute(
            'SELECT id FROM parcels WHERE tracking_no=?', (tracking,)).fetchone()
        if exist:
            return None
    shelf = assign_shelf_conn(conn)
    if shelf is None:
        return None
    code = gen_pickup_code(conn)
    token = gen_qr_token()
    now = datetime.now()
    cur = conn.cursor()
    cur.execute(
        'INSERT INTO parcels(tracking_no, recipient_name, recipient_phone, shelf_no, '
        'pickup_code, qr_token, status, staff_id, registered_at, expire_at) '
        'VALUES(?,?,?,?,?,?,?,?,?,?)',
        (tracking, order['recipient_name'], order['recipient_phone'], shelf, code, token,
         'pending', staff_id, fmt(now), fmt(now + timedelta(days=3))),
    )
    parcel = row2dict(cur.execute(
        'SELECT * FROM parcels WHERE id=?', (cur.lastrowid,)).fetchone())
    notify_in_app(conn, parcel, shelf)
    notify_wechat_subscribe(conn, parcel, order['recipient_phone'])
    return parcel


class PlatformAdapter:
    """数据源适配层基类：统一产出订单/包裹登记请求"""
    name = 'base'

    def fetch_new_orders(self):
        """拉取新订单（按订单维度）"""
        raise NotImplementedError

    def fetch_parcels_by_phone(self, phone):
        """按手机号聚合拉取该号码下所有平台的在途快递（跨平台统一索引）"""
        raise NotImplementedError


class TaobaoAdapter(PlatformAdapter):
    """
    【预留】淘宝 / 菜鸟真实对接适配器（需企业资质 + 应用审核 + 用户授权）。
    fetch_new_orders(): 调用淘宝开放平台订单/物流接口拉取新订单。
    fetch_parcels_by_phone(): 按手机号拉取各平台快递（实际多由第三方快递数据服务
                             如快递100/快递鸟提供「按手机号查物流」能力）。
    read_identity_code(): 读取用户淘宝取件身份码（菜鸟私有凭证，需授权）。
    """
    name = 'taobao'

    def fetch_new_orders(self):
        # TODO: 真实接入淘宝开放平台
        #   orders = taobao_api.fetch_orders(access_token, since=last_sync)
        #   return [{'tracking_no': o.tracking, 'recipient_phone': o.phone,
        #            'recipient_name': o.name, 'order_no': o.order_no}]
        raise NotImplementedError('淘宝开放平台对接待资质，当前请使用模拟订单源')

    def fetch_parcels_by_phone(self, phone):
        # TODO: 真实接入第三方快递数据服务（快递100 / 快递鸟）
        #   items = kdniao_api.query_by_phone(phone)
        #   return [{'tracking_no': i.tracking, 'recipient_phone': phone,
        #            'recipient_name': i.name, 'platform': i.platform}]
        raise NotImplementedError('第三方快递数据服务需付费 key，当前请使用模拟数据源')

    def read_identity_code(self, phone):
        # TODO: 读取用户淘宝 / 菜鸟取件身份码
        raise NotImplementedError('菜鸟身份码为私有凭证，需授权后接入')


class MockOrderAdapter(PlatformAdapter):
    """模拟数据源：演示「新订单自动导入」与「手机号聚合同步」"""
    name = 'mock'

    # 内置「固定」演示订单，便于演示与已绑定手机号联动（13800000002 为示例绑定账号）
    _builtin = [
        {'order_no': 'TB-DEMO-0001', 'tracking_no': 'ZT7788990001',
         'recipient_name': '李娜', 'recipient_phone': '13800000002'},
        {'order_no': 'TB-DEMO-0002', 'tracking_no': 'ZT7788990002',
         'recipient_name': '王强', 'recipient_phone': '13800000003'},
        {'order_no': 'TB-DEMO-0003', 'tracking_no': 'ZT7788990003',
         'recipient_name': '赵敏', 'recipient_phone': '13800000004'},
    ]
    _names = ['陈晨', '杨柳', '高原', '林静', '孙浩', '唐悦']
    _seq = 0

    # 跨平台快递池：键=收件人手机号，值=该号码下各平台的在途快递
    _phone_parcels = {
        '13800000002': [
            {'tracking_no': 'JD-2026120801', 'platform': '京东', 'recipient_name': '李娜'},
            {'tracking_no': 'PDD-2026120801', 'platform': '拼多多', 'recipient_name': '李娜'},
            {'tracking_no': 'DY-2026120801', 'platform': '抖音', 'recipient_name': '李娜'},
        ],
        '13800000003': [
            {'tracking_no': 'JD-2026120802', 'platform': '京东', 'recipient_name': '王强'},
        ],
    }

    def fetch_new_orders(self):
        """返回「尚未导入」的新订单；首次含内置演示订单，之后每次追加随机新单"""
        orders = []
        for o in self._builtin:
            if not order_exists(o['order_no']):
                orders.append(dict(o, platform='mock'))
        for _ in range(random.randint(1, 2)):
            self._seq += 1
            orders.append({
                'order_no': 'TB-RND-' + uuid.uuid4().hex[:8],
                'tracking_no': 'YT%d%04d' % (random.randint(100000, 999999), self._seq),
                'recipient_name': random.choice(self._names),
                'recipient_phone': '139%08d' % self._seq,
                'platform': 'mock',
            })
        return orders

    def fetch_parcels_by_phone(self, phone):
        """按手机号返回该号码下各平台在途快递（固定池，重复同步由单号查重保证幂等）"""
        items = self._phone_parcels.get(phone, [])
        return [dict(i, recipient_phone=phone) for i in items]


def order_exists(order_no):
    conn = get_db()
    row = conn.execute('SELECT 1 FROM orders WHERE order_no=?', (order_no,)).fetchone()
    conn.close()
    return row is not None


# ------------------------------------------------------------------
# 真实物流数据源适配器（快递100 / 快递鸟）
# 说明：需注册对应平台开发者账号获取 key，填入环境变量后自动启用；
#       未配置 key 时系统自动降级到 MockOrderAdapter。
# ------------------------------------------------------------------
KUAIDI100_KEY = os.environ.get('KUAIDI100_KEY', '')
KUAIDI100_CUSTOMER = os.environ.get('KUAIDI100_CUSTOMER', '')
KDNIAO_EBUSINESS_ID = os.environ.get('KDNIAO_EBUSINESS_ID', '')
KDNIAO_APP_KEY = os.environ.get('KDNIAO_APP_KEY', '')


def _http_post(url, data, headers=None):
    """标准库 POST（form 编码），避免引入第三方依赖"""
    import urllib.request
    import urllib.parse
    body = urllib.parse.urlencode(data).encode('utf-8')
    req = urllib.request.Request(url, data=body, headers=headers or {})
    with urllib.request.urlopen(req, timeout=10) as resp:
        return json.loads(resp.read().decode('utf-8'))


class Kuaidi100Adapter(PlatformAdapter):
    """
    快递100 适配器：按运单号查轨迹（需 key + customer）。
    手机号维度查询需企业版「我的快递」接口，真实接入时在 fetch_parcels_by_phone 中补充。
    """
    name = 'kuaidi100'

    def __init__(self, key, customer):
        self.key = key
        self.customer = customer

    def query_tracking(self, com, num):
        param = json.dumps({'com': com, 'num': num}, ensure_ascii=False)
        sign = hashlib.md5((param + self.key + self.customer).encode('utf-8')).hexdigest().upper()
        return _http_post('https://poll.kuaidi100.com/poll/query.do',
                          {'customer': self.customer, 'sign': sign, 'param': param})

    def fetch_parcels_by_phone(self, phone):
        # TODO: 快递100「我的快递」企业版，按手机号拉取在途运单
        return []


class KdniaoAdapter(PlatformAdapter):
    """
    快递鸟适配器：即时查询（需 EBusinessID + AppKey）。
    手机号维度查询需企业实名认证后的「我的快递」接口。
    """
    name = 'kdniao'

    def __init__(self, ebid, app_key):
        self.ebid = ebid
        self.app_key = app_key

    def query_tracking(self, shipper_code, logistic_code):
        request_data = json.dumps({'ShipperCode': shipper_code, 'LogisticCode': logistic_code},
                                  ensure_ascii=False)
        data_sign = base64.b64encode(
            hashlib.md5((request_data + self.app_key).encode('utf-8')).digest()).decode('utf-8')
        return _http_post('https://api.kdniao.com/Ebusiness/EbusinessOrderHandle.aspx', {
            'EBusinessID': self.ebid,
            'RequestType': '1002',
            'RequestData': request_data,
            'DataSign': data_sign,
            'DataType': '2',
        })

    def fetch_parcels_by_phone(self, phone):
        # TODO: 快递鸟「我的快递」手机号查询接口需企业实名，接口码与参数按官方文档接入
        return []


def get_adapter():
    """按配置返回真实物流适配器；未配置 key 时降级到模拟数据源"""
    if KUAIDI100_KEY and KUAIDI100_CUSTOMER:
        return Kuaidi100Adapter(KUAIDI100_KEY, KUAIDI100_CUSTOMER)
    if KDNIAO_EBUSINESS_ID and KDNIAO_APP_KEY:
        return KdniaoAdapter(KDNIAO_EBUSINESS_ID, KDNIAO_APP_KEY)
    return MockOrderAdapter()


# ------------------------------------------------------------------
# 认证
# ------------------------------------------------------------------
def require_auth(roles=None):
    """鉴权装饰器：校验 Bearer token，且角色在 roles 内（None 表示任意已登录用户）"""
    def decorator(fn):
        @wraps(fn)
        def wrapper(*args, **kwargs):
            auth = request.headers.get('Authorization', '')
            token = auth[7:] if auth.startswith('Bearer ') else ''
            sess = SESSIONS.get(token)
            if not sess:
                return jsonify({'ok': False, 'msg': '未登录或登录已过期'}), 401
            if roles and sess['role'] not in roles:
                return jsonify({'ok': False, 'msg': '无权限执行此操作'}), 403
            g.sess = sess
            return fn(*args, **kwargs)
        return wrapper
    return decorator


# ------------------------------------------------------------------
# 页面路由
# ------------------------------------------------------------------
@app.route('/')
def page_index():
    return render_template('index.html')


@app.route('/user')
def page_user():
    return render_template('user.html')


@app.route('/staff')
def page_staff():
    return render_template('staff.html')


@app.route('/admin')
def page_admin():
    return render_template('admin.html')


@app.route('/display')
def page_display():
    return render_template('display.html')


@app.route('/map')
def page_map():
    return render_template('map.html')


# ------------------------------------------------------------------
# API：认证
# ------------------------------------------------------------------
@app.route('/api/login', methods=['POST'])
def api_login():
    data = request.get_json(force=True, silent=True) or {}
    username = (data.get('username') or '').strip()
    password = data.get('password') or ''
    conn = get_db()
    row = conn.execute(
        'SELECT * FROM staff WHERE username=?', (username,)
    ).fetchone()
    conn.close()
    if row is None or row['password_hash'] != hash_pwd(password):
        return jsonify({'ok': False, 'msg': '账号或密码错误'}), 401
    token = secrets.token_hex(16)
    SESSIONS[token] = {
        'staff_id': row['id'],
        'username': row['username'],
        'role': row['role'],
        'display_name': row['display_name'] or row['username'],
    }
    return jsonify({'ok': True, 'token': token, 'role': row['role'],
                    'display_name': row['display_name'] or row['username']})


@app.route('/api/logout', methods=['POST'])
@require_auth()
def api_logout():
    auth = request.headers.get('Authorization', '')
    token = auth[7:] if auth.startswith('Bearer ') else ''
    SESSIONS.pop(token, None)
    return jsonify({'ok': True})


@app.route('/api/me')
@require_auth()
def api_me():
    return jsonify({'ok': True, 'user': g.sess})


# ------------------------------------------------------------------
# API：入库登记
# ------------------------------------------------------------------
@app.route('/api/parcels', methods=['POST'])
@require_auth(['staff', 'admin'])
def api_register():
    data = request.get_json(force=True, silent=True) or {}
    tracking_no = (data.get('tracking_no') or '').strip()
    name = (data.get('recipient_name') or '').strip()
    phone = (data.get('recipient_phone') or '').strip()
    if not name or not phone:
        return jsonify({'ok': False, 'msg': '收件人姓名与手机号不能为空'}), 400
    if not phone.isdigit() or len(phone) != 11:
        return jsonify({'ok': False, 'msg': '请输入正确的 11 位手机号'}), 400

    conn = get_db()
    # 运单号去重
    if tracking_no:
        exist = conn.execute(
            'SELECT id FROM parcels WHERE tracking_no=?', (tracking_no,)
        ).fetchone()
        if exist:
            conn.close()
            return jsonify({'ok': False, 'msg': '该运单号已入库，请勿重复登记'}), 409

    shelf = assign_shelf_conn(conn)
    if shelf is None:
        conn.close()
        return jsonify({'ok': False, 'msg': '货架已满，请先扩容或清理滞留包裹'}), 409

    code = gen_pickup_code(conn)
    token = gen_qr_token()
    now = datetime.now()
    cur = conn.cursor()
    cur.execute(
        'INSERT INTO parcels(tracking_no, recipient_name, recipient_phone, shelf_no, '
        'pickup_code, qr_token, status, staff_id, registered_at, expire_at) '
        'VALUES(?,?,?,?,?,?,?,?,?,?)',
        (tracking_no or None, name, phone, shelf, code, token, 'pending',
         g.sess['staff_id'], fmt(now), fmt(now + timedelta(days=3))),
    )
    parcel_id = cur.lastrowid
    parcel = row2dict(cur.execute(
        'SELECT * FROM parcels WHERE id=?', (parcel_id,)).fetchone())
    log(conn, parcel_id, g.sess['staff_id'], 'register',
        f'入库 {name}，货架 {shelf}，取件码 {code}')
    notify_in_app(conn, parcel, shelf)
    notify_wechat_subscribe(conn, parcel, phone)   # 预留微信订阅消息
    conn.commit()
    conn.close()

    return jsonify({'ok': True, 'parcel': {
        'id': parcel['id'], 'tracking_no': parcel['tracking_no'],
        'recipient_name': parcel['recipient_name'],
        'recipient_phone': parcel['recipient_phone'],
        'shelf_no': shelf, 'pickup_code': code, 'qr_token': token,
        'status': 'pending', 'registered_at': parcel['registered_at'],
    }})


# ------------------------------------------------------------------
# API：用户自助查询（公开，双因子：手机号 + 取件码）
# ------------------------------------------------------------------
@app.route('/api/query', methods=['GET'])
def api_query():
    phone = (request.args.get('phone') or '').strip()
    code = (request.args.get('code') or '').strip()
    if not phone or not code:
        return jsonify({'ok': False, 'msg': '请输入手机号和取件码'}), 400

    conn = get_db()
    parcel = conn.execute(
        'SELECT * FROM parcels WHERE recipient_phone=? AND pickup_code=?',
        (phone, code),
    ).fetchone()
    if parcel is None:
        conn.close()
        return jsonify({'ok': False, 'msg': '未查询到包裹，请核对手机号与取件码'}), 404

    conn.execute(
        'INSERT INTO operations_log(parcel_id, staff_id, action, detail, created_at) '
        'VALUES(?,?,?,?,?)',
        (parcel['id'], None, 'query', '用户自助查询', fmt(datetime.now())),
    )
    conn.commit()
    conn.close()

    return jsonify({'ok': True, 'parcel': {
        'id': parcel['id'], 'tracking_no': parcel['tracking_no'],
        'recipient_name': mask_name(parcel['recipient_name']),
        'shelf_no': parcel['shelf_no'], 'pickup_code': parcel['pickup_code'],
        'qr_token': parcel['qr_token'], 'status': parcel['status'],
        'status_text': STATUS.get(parcel['status'], parcel['status']),
        'registered_at': parcel['registered_at'],
        'picked_at': parcel['picked_at'],
    }})


# ------------------------------------------------------------------
# API：核销取件（支持取件码 / 包裹二维码 / 取件身份码）
# ------------------------------------------------------------------
def _pickup_one(conn, parcel):
    if parcel['status'] == 'picked':
        conn.close()
        return jsonify({'ok': False, 'msg': '该包裹已取件，请勿重复核销'}), 409
    if parcel['status'] == 'exception':
        conn.close()
        return jsonify({'ok': False, 'msg': '该包裹处于异常状态，请先在异常处理中解决'}), 409
    now = fmt(datetime.now())
    conn.execute('UPDATE parcels SET status=?, picked_at=? WHERE id=?',
                 ('picked', now, parcel['id']))
    if parcel['shelf_no']:
        conn.execute('UPDATE shelves SET current = MAX(0, current - 1) WHERE shelf_no=?',
                     (parcel['shelf_no'],))
    log(conn, parcel['id'], g.sess['staff_id'], 'pickup',
        f'核销取件 {parcel["recipient_name"]}')
    conn.commit()
    conn.close()
    return jsonify({'ok': True, 'msg': '核销成功',
                    'recipient_name': mask_name(parcel['recipient_name']),
                    'shelf_no': parcel['shelf_no']})


def _pickup_by_identity(conn, account):
    """取件身份码：批量核销该账号所有绑定手机号名下的待取包裹"""
    phones = [r['phone'] for r in conn.execute(
        'SELECT phone FROM account_phones WHERE account_id=?', (account['id'],)).fetchall()]
    if not phones:
        conn.close()
        return jsonify({'ok': False, 'msg': '该账号未绑定手机号'}), 404
    placeholders = ','.join('?' * len(phones))
    rows = conn.execute(
        f"SELECT * FROM parcels WHERE recipient_phone IN ({placeholders}) AND status='pending' "
        "ORDER BY id ASC", phones).fetchall()
    if not rows:
        conn.close()
        return jsonify({'ok': False, 'msg': '该账号名下当前没有待取包裹'}), 404
    now = fmt(datetime.now())
    codes = []
    for p in rows:
        conn.execute('UPDATE parcels SET status=?, picked_at=? WHERE id=?',
                     ('picked', now, p['id']))
        if p['shelf_no']:
            conn.execute('UPDATE shelves SET current = MAX(0, current - 1) WHERE shelf_no=?',
                         (p['shelf_no'],))
        codes.append(p['pickup_code'])
        log(conn, p['id'], g.sess['staff_id'], 'pickup',
            f'身份码核销 {p["recipient_name"]}')
    conn.commit()
    conn.close()
    return jsonify({'ok': True, 'msg': f'已核销 {len(rows)} 个包裹',
                    'recipient_name': mask_name(account['name'] or phones[0]),
                    'count': len(rows), 'pickup_codes': codes})


def _pickup_by_dynamic_token(conn, token):
    """动态取件码（60 秒有效、一次性）：校验后批量核销该账号名下待取包裹"""
    row = conn.execute(
        'SELECT * FROM pickup_tokens WHERE token=?', (token,)).fetchone()
    if row is None:
        conn.close()
        return jsonify({'ok': False, 'msg': '动态取件码无效'}), 404
    if row['used']:
        conn.close()
        return jsonify({'ok': False, 'msg': '动态取件码已使用，请刷新后重试'}), 409
    if row['expires_at'] < fmt(datetime.now()):
        conn.close()
        return jsonify({'ok': False, 'msg': '动态取件码已过期，请刷新'}), 409
    conn.execute('UPDATE pickup_tokens SET used=1 WHERE id=?', (row['id'],))
    conn.commit()  # 先提交 used 标记，保证一次性（防重放）
    account = conn.execute(
        'SELECT * FROM accounts WHERE id=?', (row['account_id'],)).fetchone()
    if account is None:
        conn.close()
        return jsonify({'ok': False, 'msg': '账号不存在'}), 404
    return _pickup_by_identity(conn, account)


@app.route('/api/parcels/pickup', methods=['POST'])
@require_auth(['staff', 'admin'])
def api_pickup():
    data = request.get_json(force=True, silent=True) or {}
    code = (data.get('code') or '').strip()
    if not code:
        return jsonify({'ok': False, 'msg': '请输入取件码或扫描二维码'}), 400

    conn = get_db()
    # 1) 先按单件凭证查（取件码 / 包裹二维码 token）
    parcel = conn.execute(
        'SELECT * FROM parcels WHERE pickup_code=? OR qr_token=?',
        (code, code)).fetchone()
    if parcel is not None:
        return _pickup_one(conn, parcel)

    # 2) 再按「取件身份码」查（账号长期凭证 → 批量核销该账号名下待取包裹）
    account = conn.execute(
        'SELECT * FROM accounts WHERE identity_code=? OR identity_qr_token=?',
        (code, code)).fetchone()
    if account is not None:
        return _pickup_by_identity(conn, account)

    # 3) 再按「动态取件码」查（60 秒有效、一次性，防冒用）
    return _pickup_by_dynamic_token(conn, code)


# ------------------------------------------------------------------
# API：包裹列表（店员/管理端）
# ------------------------------------------------------------------
@app.route('/api/parcels', methods=['GET'])
@require_auth(['staff', 'admin'])
def api_parcels_list():
    status = request.args.get('status') or ''
    keyword = (request.args.get('keyword') or '').strip()
    sql = 'SELECT * FROM parcels WHERE 1=1'
    args = []
    if status:
        sql += ' AND status=?'
        args.append(status)
    if keyword:
        sql += (' AND (recipient_name LIKE ? OR recipient_phone LIKE ? '
                'OR pickup_code LIKE ? OR tracking_no LIKE ? OR shelf_no LIKE ?)')
        like = f'%{keyword}%'
        args += [like] * 5
    sql += ' ORDER BY id DESC LIMIT 200'
    conn = get_db()
    rows = conn.execute(sql, args).fetchall()
    conn.close()
    parcels = []
    for r in rows:
        parcels.append({
            'id': r['id'], 'tracking_no': r['tracking_no'],
            'recipient_name': r['recipient_name'],
            'recipient_phone': r['recipient_phone'],
            'shelf_no': r['shelf_no'], 'pickup_code': r['pickup_code'],
            'status': r['status'], 'status_text': STATUS.get(r['status'], r['status']),
            'registered_at': r['registered_at'], 'picked_at': r['picked_at'],
        })
    return jsonify({'ok': True, 'parcels': parcels})


# ------------------------------------------------------------------
# API：异常工单
# ------------------------------------------------------------------
@app.route('/api/exceptions', methods=['POST'])
def api_create_exception():
    """用户反馈异常（公开，需手机号+取件码匹配）"""
    data = request.get_json(force=True, silent=True) or {}
    phone = (data.get('phone') or '').strip()
    code = (data.get('code') or '').strip()
    etype = (data.get('type') or 'other').strip()
    desc = (data.get('description') or '').strip()
    if not phone or not code:
        return jsonify({'ok': False, 'msg': '请填写手机号与取件码'}), 400

    conn = get_db()
    parcel = conn.execute(
        'SELECT * FROM parcels WHERE recipient_phone=? AND pickup_code=?',
        (phone, code),
    ).fetchone()
    if parcel is None:
        conn.close()
        return jsonify({'ok': False, 'msg': '包裹不存在，请核对手机号与取件码'}), 404

    cur = conn.cursor()
    cur.execute(
        'INSERT INTO exceptions(parcel_id, type, description, status, created_at) '
        'VALUES(?,?,?,?,?)',
        (parcel['id'], etype, desc, 'open', fmt(datetime.now())),
    )
    conn.execute('UPDATE parcels SET status=? WHERE id=?', ('exception', parcel['id']))
    log(conn, parcel['id'], None, 'exception', f'用户反馈异常：{etype}')
    conn.commit()
    conn.close()
    return jsonify({'ok': True, 'msg': '异常已提交，工作人员会尽快处理'})


@app.route('/api/exceptions', methods=['GET'])
@require_auth(['staff', 'admin'])
def api_exceptions_list():
    conn = get_db()
    rows = conn.execute(
        'SELECT e.*, p.recipient_name, p.recipient_phone, p.shelf_no, p.pickup_code '
        'FROM exceptions e LEFT JOIN parcels p ON e.parcel_id=p.id '
        'ORDER BY (e.status="open") DESC, e.id DESC'
    ).fetchall()
    conn.close()
    return jsonify({'ok': True, 'exceptions': [dict(r) for r in rows]})


@app.route('/api/exceptions/<int:eid>/resolve', methods=['POST'])
@require_auth(['staff', 'admin'])
def api_resolve_exception(eid):
    conn = get_db()
    ex = conn.execute('SELECT * FROM exceptions WHERE id=?', (eid,)).fetchone()
    if ex is None:
        conn.close()
        return jsonify({'ok': False, 'msg': '工单不存在'}), 404
    conn.execute(
        'UPDATE exceptions SET status=?, resolved_at=? WHERE id=?',
        ('resolved', fmt(datetime.now()), eid),
    )
    log(conn, ex['parcel_id'], g.sess['staff_id'], 'resolve_exception', f'解决工单 #{eid}')
    conn.commit()
    conn.close()
    return jsonify({'ok': True, 'msg': '工单已处理'})


# ------------------------------------------------------------------
# API：数据看板 / 货架 / 叫号 / 通知
# ------------------------------------------------------------------
@app.route('/api/stats', methods=['GET'])
@require_auth(['staff', 'admin'])
def api_stats():
    conn = get_db()
    total = conn.execute('SELECT COUNT(*) c FROM parcels').fetchone()['c']
    pending = conn.execute(
        "SELECT COUNT(*) c FROM parcels WHERE status='pending'").fetchone()['c']
    picked = conn.execute(
        "SELECT COUNT(*) c FROM parcels WHERE status='picked'").fetchone()['c']
    expired = conn.execute(
        "SELECT COUNT(*) c FROM parcels WHERE status='expired'").fetchone()['c']
    exception = conn.execute(
        "SELECT COUNT(*) c FROM parcels WHERE status='exception'").fetchone()['c']

    # 今日入库 / 出库
    today = datetime.now().strftime('%Y-%m-%d')
    today_in = conn.execute(
        "SELECT COUNT(*) c FROM parcels WHERE registered_at LIKE ?",
        (today + '%',)).fetchone()['c']
    today_out = conn.execute(
        "SELECT COUNT(*) c FROM parcels WHERE picked_at LIKE ?",
        (today + '%',)).fetchone()['c']

    # 按小时分布（今日入库高峰）
    hour_rows = conn.execute(
        "SELECT substr(registered_at,12,2) h, COUNT(*) c FROM parcels "
        "WHERE registered_at LIKE ? GROUP BY h ORDER BY h",
        (today + '%',)).fetchall()
    hours = {str(i): 0 for i in range(24)}
    for r in hour_rows:
        hours[r['h']] = r['c']

    # 货架占用
    shelf_rows = conn.execute(
        'SELECT zone, COUNT(*) cnt, SUM(current) used, SUM(capacity) cap '
        'FROM shelves GROUP BY zone ORDER BY zone').fetchall()
    zones = [{'zone': r['zone'], 'shelves': r['cnt'],
              'used': r['used'], 'capacity': r['cap']} for r in shelf_rows]

    # 待取包裹数（用于大屏）
    conn.close()
    return jsonify({'ok': True, 'stats': {
        'total': total, 'pending': pending, 'picked': picked,
        'expired': expired, 'exception': exception,
        'today_in': today_in, 'today_out': today_out,
        'hours': hours, 'zones': zones,
    }})


@app.route('/api/shelves', methods=['GET'])
@require_auth(['staff', 'admin'])
def api_shelves():
    conn = get_db()
    rows = conn.execute(
        'SELECT shelf_no, zone, capacity, current FROM shelves ORDER BY shelf_no').fetchall()
    conn.close()
    return jsonify({'ok': True, 'shelves': [dict(r) for r in rows]})


@app.route('/api/call', methods=['POST'])
@require_auth(['staff', 'admin'])
def api_call():
    """叫号：通知用户到取件台取件"""
    data = request.get_json(force=True, silent=True) or {}
    parcel_id = data.get('parcel_id')
    conn = get_db()
    parcel = conn.execute(
        'SELECT * FROM parcels WHERE id=?', (parcel_id,)).fetchone()
    if parcel is None:
        conn.close()
        return jsonify({'ok': False, 'msg': '包裹不存在'}), 404
    conn.execute(
        'INSERT INTO calls(parcel_id, pickup_code, shelf_no, called_at) VALUES(?,?,?,?)',
        (parcel['id'], parcel['pickup_code'], parcel['shelf_no'], fmt(datetime.now())),
    )
    log(conn, parcel['id'], g.sess['staff_id'], 'call',
        f'叫号 {parcel["pickup_code"]}')
    conn.commit()
    conn.close()
    return jsonify({'ok': True, 'msg': '已叫号',
                    'pickup_code': parcel['pickup_code'], 'shelf_no': parcel['shelf_no']})


@app.route('/api/callboard', methods=['GET'])
def api_callboard():
    """取件大屏：待取包裹 + 最近叫号（公开，供现场大屏轮询）"""
    conn = get_db()
    pending = conn.execute(
        "SELECT id, pickup_code, shelf_no, recipient_name FROM parcels "
        "WHERE status='pending' ORDER BY registered_at ASC LIMIT 50").fetchall()
    calls = conn.execute(
        'SELECT pickup_code, shelf_no, called_at FROM calls '
        'ORDER BY id DESC LIMIT 10').fetchall()
    conn.close()
    return jsonify({'ok': True,
                    'pending': [{'pickup_code': r['pickup_code'],
                                 'shelf_no': r['shelf_no'],
                                 'name': mask_name(r['recipient_name'])} for r in pending],
                    'calls': [dict(r) for r in calls]})


@app.route('/api/notifications', methods=['GET'])
@require_auth(['staff', 'admin'])
def api_notifications():
    conn = get_db()
    rows = conn.execute(
        'SELECT n.*, p.pickup_code, p.recipient_name FROM notifications n '
        'LEFT JOIN parcels p ON n.parcel_id=p.id ORDER BY n.id DESC LIMIT 100'
    ).fetchall()
    conn.close()
    return jsonify({'ok': True, 'notifications': [dict(r) for r in rows]})


# ------------------------------------------------------------------
# API：账号绑定（多手机号）+ 取件身份码
# ------------------------------------------------------------------
@app.route('/api/account/bind', methods=['POST'])
def api_account_bind():
    """
    绑定手机号到账号：
    - 手机号已绑定 → 返回已有账号身份码
    - 传入 identity_code 且账号存在 → 把手机号追加绑定到该账号（多号）
    - 否则 → 新建账号 + 生成身份码 + 绑定手机号
    """
    data = request.get_json(force=True, silent=True) or {}
    phone = (data.get('phone') or '').strip()
    name = (data.get('name') or '').strip()
    identity = (data.get('identity_code') or '').strip()
    if not phone.isdigit() or len(phone) != 11:
        return jsonify({'ok': False, 'msg': '请输入正确的 11 位手机号'}), 400

    conn = get_db()
    existing = conn.execute(
        'SELECT ap.*, a.identity_code, a.identity_qr_token FROM account_phones ap '
        'JOIN accounts a ON a.id=ap.account_id WHERE ap.phone=?', (phone,)).fetchone()
    if existing:
        conn.close()
        return jsonify({'ok': True, 'already': True, 'msg': '该手机号已绑定',
                        'identity_code': existing['identity_code'],
                        'identity_qr_token': existing['identity_qr_token']})

    account = None
    if identity:
        account = conn.execute(
            'SELECT * FROM accounts WHERE identity_code=? OR identity_qr_token=?',
            (identity, identity)).fetchone()
        if account is None:
            conn.close()
            return jsonify({'ok': False, 'msg': '身份码不存在，无法追加绑定'}), 404

    if account is None:
        icode = gen_identity_code(conn)
        itoken = gen_identity_qr_token()
        cur = conn.cursor()
        cur.execute(
            'INSERT INTO accounts(identity_code, identity_qr_token, name, created_at) '
            'VALUES(?,?,?,?)', (icode, itoken, name or phone, fmt(datetime.now())))
        account = row2dict(cur.execute(
            'SELECT * FROM accounts WHERE id=?', (cur.lastrowid,)).fetchone())

    conn.execute(
        'INSERT INTO account_phones(account_id, phone, name, bound_at) VALUES(?,?,?,?)',
        (account['id'], phone, name, fmt(datetime.now())))
    conn.commit()
    phones = [r['phone'] for r in conn.execute(
        'SELECT phone FROM account_phones WHERE account_id=? ORDER BY id',
        (account['id'],)).fetchall()]
    conn.close()
    return jsonify({'ok': True, 'msg': '绑定成功',
                    'identity_code': account['identity_code'],
                    'identity_qr_token': account['identity_qr_token'],
                    'phones': phones})


@app.route('/api/account/mine', methods=['GET'])
def api_account_mine():
    """用「任一绑定手机号 + 身份码」查账号名下所有包裹（一键查件）"""
    phone = (request.args.get('phone') or '').strip()
    identity = (request.args.get('identity') or '').strip()
    if not phone or not identity:
        return jsonify({'ok': False, 'msg': '请输入手机号和身份码'}), 400
    conn = get_db()
    account = conn.execute(
        'SELECT a.* FROM accounts a JOIN account_phones ap ON ap.account_id=a.id '
        'WHERE ap.phone=? AND (a.identity_code=? OR a.identity_qr_token=?)',
        (phone, identity, identity)).fetchone()
    if account is None:
        conn.close()
        return jsonify({'ok': False, 'msg': '手机号与身份码不匹配，请核对'}), 404
    phones = [r['phone'] for r in conn.execute(
        'SELECT phone FROM account_phones WHERE account_id=? ORDER BY id',
        (account['id'],)).fetchall()]
    placeholders = ','.join('?' * len(phones))
    parcels = conn.execute(
        f'SELECT * FROM parcels WHERE recipient_phone IN ({placeholders}) ORDER BY id DESC',
        phones).fetchall()
    conn.close()
    return jsonify({'ok': True, 'account': {
        'identity_code': account['identity_code'],
        'identity_qr_token': account['identity_qr_token'],
        'name': account['name'], 'phones': phones,
    }, 'parcels': [{
        'id': p['id'], 'tracking_no': p['tracking_no'],
        'recipient_name': mask_name(p['recipient_name']),
        'recipient_phone': p['recipient_phone'],
        'shelf_no': p['shelf_no'], 'pickup_code': p['pickup_code'],
        'qr_token': p['qr_token'], 'status': p['status'],
        'status_text': STATUS.get(p['status'], p['status']),
        'registered_at': p['registered_at'], 'picked_at': p['picked_at'],
    } for p in parcels]})


@app.route('/api/account/sync', methods=['POST'])
def api_account_sync():
    """按手机号同步该号码下所有平台快递（模拟；真实需第三方快递数据 API）"""
    data = request.get_json(force=True, silent=True) or {}
    phone = (data.get('phone') or '').strip()
    identity = (data.get('identity') or '').strip()
    if not phone or not identity:
        return jsonify({'ok': False, 'msg': '请输入手机号和身份码'}), 400
    conn = get_db()
    account = conn.execute(
        'SELECT a.* FROM accounts a JOIN account_phones ap ON ap.account_id=a.id '
        'WHERE ap.phone=? AND (a.identity_code=? OR a.identity_qr_token=?)',
        (phone, identity, identity)).fetchone()
    if account is None:
        conn.close()
        return jsonify({'ok': False, 'msg': '手机号与身份码不匹配'}), 404

    phones = [r['phone'] for r in conn.execute(
        'SELECT phone FROM account_phones WHERE account_id=?', (account['id'],)).fetchall()]
    adapter = get_adapter()
    created = 0
    detail = []
    for ph in phones:
        for item in adapter.fetch_parcels_by_phone(ph):
            parcel = register_parcel_from_order(conn, {
                'tracking_no': item.get('tracking_no'),
                'recipient_name': item.get('recipient_name', account['name'] or ph),
                'recipient_phone': ph,
            })
            if parcel:
                created += 1
                detail.append({'tracking_no': item.get('tracking_no'),
                               'platform': item.get('platform', '快递'),
                               'pickup_code': parcel['pickup_code'],
                               'shelf_no': parcel['shelf_no']})
    conn.commit()
    conn.close()
    return jsonify({'ok': True, 'msg': f'同步完成，新增 {created} 个包裹',
                    'imported': created, 'detail': detail})


@app.route('/api/account/pickup-token', methods=['POST'])
def api_account_pickup_token():
    """生成动态取件码（60 秒有效、一次性），取件时出示防冒用"""
    data = request.get_json(force=True, silent=True) or {}
    phone = (data.get('phone') or '').strip()
    identity = (data.get('identity') or '').strip()
    if not phone or not identity:
        return jsonify({'ok': False, 'msg': '请输入手机号和身份码'}), 400
    conn = get_db()
    account = conn.execute(
        'SELECT a.* FROM accounts a JOIN account_phones ap ON ap.account_id=a.id '
        'WHERE ap.phone=? AND (a.identity_code=? OR a.identity_qr_token=?)',
        (phone, identity, identity)).fetchone()
    if account is None:
        conn.close()
        return jsonify({'ok': False, 'msg': '手机号与身份码不匹配'}), 404
    token = 'PT-' + uuid.uuid4().hex
    ttl = 60  # 秒
    expires = fmt(datetime.now() + timedelta(seconds=ttl))
    conn.execute(
        'INSERT INTO pickup_tokens(account_id, token, expires_at, used, created_at) '
        'VALUES(?,?,?,0,?)',
        (account['id'], token, expires, fmt(datetime.now())))
    conn.commit()
    conn.close()
    return jsonify({'ok': True, 'token': token, 'ttl': ttl, 'expires_at': expires,
                    'msg': f'动态取件码已生成，{ttl} 秒内有效'})


# ------------------------------------------------------------------
# API：订单自动导入（模拟新订单流）
# ------------------------------------------------------------------
@app.route('/api/sync/orders', methods=['POST'])
@require_auth(['staff', 'admin'])
def api_sync_orders():
    """店员/管理员触发：模拟「新订单自动导入」（淘宝真实对接待资质）"""
    adapter = get_adapter()
    new_orders = adapter.fetch_new_orders()
    conn = get_db()
    created = 0
    imported = []
    for o in new_orders:
        conn.execute(
            'INSERT INTO orders(platform, order_no, tracking_no, recipient_phone, '
            'recipient_name, status, synced_at) VALUES(?,?,?,?,?,?,?)',
            (o.get('platform', 'mock'), o['order_no'], o.get('tracking_no'),
             o['recipient_phone'], o['recipient_name'], 'ordered', fmt(datetime.now())))
        parcel = register_parcel_from_order(conn, {
            'tracking_no': o.get('tracking_no'),
            'recipient_name': o['recipient_name'],
            'recipient_phone': o['recipient_phone'],
        }, staff_id=g.sess['staff_id'])
        if parcel:
            created += 1
            conn.execute('UPDATE orders SET status=?, parcel_id=? WHERE order_no=?',
                         ('arrived', parcel['id'], o['order_no']))
            imported.append({'recipient_name': o['recipient_name'],
                             'pickup_code': parcel['pickup_code'],
                             'shelf_no': parcel['shelf_no']})
        else:
            conn.execute('UPDATE orders SET status=? WHERE order_no=?',
                         ('skipped', o['order_no']))
    conn.commit()
    conn.close()
    return jsonify({'ok': True, 'msg': f'同步完成，新增 {created} 个包裹',
                    'imported': created, 'detail': imported})


@app.route('/api/orders', methods=['GET'])
@require_auth(['staff', 'admin'])
def api_orders_list():
    conn = get_db()
    rows = conn.execute('SELECT * FROM orders ORDER BY id DESC LIMIT 200').fetchall()
    conn.close()
    return jsonify({'ok': True, 'orders': [dict(r) for r in rows]})


# ------------------------------------------------------------------
@app.route('/api/health')
def api_health():
    return jsonify({'ok': True, 'msg': '驿站取件系统运行中'})


if __name__ == '__main__':
    init_db()
    port = int(os.environ.get('PORT', '5000'))
    print('=' * 60)
    print(f'  驿站取件系统已启动  http://127.0.0.1:{port}')
    print('  用户端: /user    店员端: /staff   管理端: /admin')
    print('  取件大屏: /display')
    print('  账号: admin/admin123   staff/staff123')
    print('=' * 60)
    # 云端部署需监听 PORT 环境变量并绑定 0.0.0.0（本地默认 5000）
    app.run(host='0.0.0.0', port=port, debug=False)
