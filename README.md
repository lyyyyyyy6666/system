# 驿站取件系统

解决「驿站取快递慢」问题的可用系统，覆盖 **查询、登记、取件通知、现场取件** 全流程，
并支持 **手机号绑定（多号）+ 取件身份码 + 跨平台快递聚合 + 新订单自动导入 + 货架地图导航**。

## 一、两套版本说明（重要）

本项目包含**两个可独立运行的版本**，共享同一套业务逻辑：

| 版本 | 技术栈 | 数据存储 | 适用场景 |
|---|---|---|---|
| **A. Flask 完整版** | Flask + SQLite + 服务端渲染 | 本地 `pickup.db` | 本地开发、含快递 API 对接能力 |
| **B. 纯前端云数据库版** | 原生 HTML/JS + WorkBuddy 云数据库 | 云数据库（持久化） | 线上部署、数据不丢失 |

- **版本 A（Flask）**：功能最全，`app.py` 后端支持快递100/快递鸟真实 API 对接（key 藏后端）。
- **版本 B（纯前端）**：数据存 WorkBuddy 云数据库，刷新/重启不丢数据；但快递 API 对接能力受限（key 不能放前端，改用模拟数据源演示）。

## 二、仓库结构

```
system/
├── app.py                    # 版本A：Flask 后端（含快递API适配层、微信订阅预留）
├── templates/                # 版本A：服务端渲染模板（含 map.html）
├── static/                   # 共享：css + js + img
│   ├── css/style.css
│   ├── img/station-map.webp  # 货架地图底图
│   └── js/
│       ├── cloud.js            # 版本B：云数据库初始化 + 公共函数
│       ├── user.js             # 版本B：用户端
│       ├── staff.js            # 版本B：店员端
│       ├── admin.js            # 版本B：管理端
│       ├── display.js          # 版本B：大屏
│       ├── shelfmap.js         # 货架地图核心逻辑（定位/规划路线）
│       └── shelfmap-layout.js  # 货架坐标布局
├── index.html / user.html /  # 版本B：纯前端页面（含 map.html）
│   staff.html / admin.html / display.html / map.html
├── requirements.txt          # 版本A：依赖（flask）
├── start.sh / start.bat      # 版本A：一键启动脚本
├── .gitignore
└── README.md
```

> 说明：`templates/` 与根目录同名 html 分别是 A、B 两版的页面；`static/js/` 下无 `cloud.js` 时由 A 版使用（A 版各 js 走 `fetch('/api')`），加入 `cloud.js` 后为 B 版（走云数据库）。协作者改动时请先确认你改的是哪个版本。

## 三、快速开始

### 版本 A（Flask，本地完整版）

```bash
# macOS / Linux
bash start.sh
# Windows
start.bat
```
访问 http://127.0.0.1:5000 （账号 `admin/admin123`、`staff/staff123`）。

### 版本 B（纯前端 + 云数据库）

```bash
# 起一个静态服务（或直接双击 index.html）
python3 -m http.server 8000
```
浏览器打开 http://localhost:8000 （店员密码 `staff123`、管理员密码 `admin123`）。

### 各端入口

| 端 | 版本A 地址 | 版本B 页面 | 账号 |
|---|---|---|---|
| 用户端 | /user | user.html | 无需登录 |
| 店员端 | /staff | staff.html | staff / staff123 |
| 管理端 | /admin | admin.html | admin / admin123 |
| 取件大屏 | /display | display.html | 无需登录 |
| 货架地图 | /map | map.html | 无需登录 |

### 线上部署

版本 B 已部署到 WorkBuddy 云：
`https://pickup-station-45947.app.workbuddy.host/`（数据持久化）。

## 四、核心功能与演示动线

1. **账号绑定（多手机号）+ 取件身份码**：一个身份码可绑定多个手机号（自己 + 家人）。
2. **跨平台快递聚合**：按收件人手机号统一索引，聚合名下所有平台快递。
3. **取件核销**：取件码 / 包裹二维码 / 身份码 / 动态取件码（60 秒有效、一次性防冒用）。
4. **货架地图 + 多件最优取件路线**：
   - 地图以驿站真实平面图 `static/img/station-map.webp` 为底图，货架编号 1~281 与图上红框逐格对齐。
   - 单件：输入一个货架号点「定位」，从最近的门画一条不穿货架的路线，定位圈精确套住对应红框。
   - 多件：输入多个货架号（逗号/空格分隔）点「规划路线」，或在用户端查到包裹后点「规划我的取件路线」，系统用「最近邻 + 2-opt」排出最省路程的顺序，在图上画带序号的路线，并在右侧列出文字步骤、总路程与预计用时。
   - 深链：`/map?shelf=245` 单件定位；`/map?plan=245,110,301` 多件规划。
   - 寻路把货架框、墙体、柜台外扩为障碍，红线过道与货架间空隙均可通行，路径不会穿越货架；被墙围死的货架会自动吸附到可达过道。
5. **异常工单**：包裹找不到/破损可反馈，店员处理。
6. **数据看板**：总量、待取/已取/滞留/异常、高峰时段、货架占用。
7. **演示账号**：手机号 `13800000002` + 身份码 `888888`（版本 A 预置）。

## 五、分支协作流程（重要）

`main` 是稳定版，**任何改动都先开分支，经 review 后合并**：

```bash
# 1) 同步最新 main
git checkout main && git pull origin main

# 2) 开一个功能分支
git checkout -b feature/你的功能名

# 3) 开发 + 提交 + 推送分支
git add .
git commit -m "描述这次改动"
git push origin feature/你的功能名
```

然后到 GitHub 发起 **Pull Request**（feature 分支 → main），由仓库 owner **review 确认后 Merge**。

- **协作规范**：不要直接 push 到 `main`；一个功能一个分支；PR 描述写清改了什么。
- **协作者环境准备**：`clone` 后按「版本 A 或 B」的启动方式跑起来即可（`pickup.db`、`venv/` 已被 `.gitignore` 排除，各自本地生成）。

## 六、数据与隐私

- 用户查询采用「手机号 + 身份码」双因子，收件人姓名脱敏显示。
- 面单敏感信息（完整姓名、运单号）仅店员端/管理端可见。
- 版本 A 的店员操作写入 `operations_log` 可追溯；版本 B 的云数据库由平台托管。

## 七、后续扩展（预留）

- 快递100/快递鸟真实 API：版本 A 已在 `app.py` 的 `Kuaidi100Adapter` / `KdniaoAdapter` 预留，填 key 即可联调。
- 微信订阅消息：`notify_wechat_subscribe()` 预留。
- 摄像头扫码核销：前端接入 `getUserMedia`。
- 店员/管理员登录：版本 B 目前为前端密码校验，可升级为云服务正式登录。
