#!/bin/bash
# 驿站取件系统启动脚本（macOS / Linux）
cd "$(dirname "$0")"

echo "================================================"
echo "  驿站取件系统  启动中..."
echo "================================================"

if [ ! -d "venv" ]; then
    echo "[1/3] 首次运行，正在创建虚拟环境..."
    python3 -m venv venv
fi

source venv/bin/activate

echo "[2/3] 安装依赖..."
pip install -r requirements.txt -q

echo "[3/3] 启动服务  http://127.0.0.1:5000"
echo "  用户端: /user   店员端: /staff   管理端: /admin   大屏: /display"
echo "  账号: admin/admin123  staff/staff123"
echo "================================================"
python app.py
