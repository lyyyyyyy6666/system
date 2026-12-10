@echo off
chcp 65001 >nul
title 驿站取件系统
cd /d "%~dp0"

echo ================================================
echo   驿站取件系统  启动中...
echo ================================================

if not exist venv (
    echo [1/3] 首次运行，正在创建虚拟环境...
    python -m venv venv
)

call venv\Scripts\activate.bat

echo [2/3] 安装依赖...
pip install -r requirements.txt -q

echo [3/3] 启动服务  http://127.0.0.1:5000
echo.
echo   用户端: http://127.0.0.1:5000/user
echo   店员端: http://127.0.0.1:5000/staff
echo   管理端: http://127.0.0.1:5000/admin
echo   大  屏: http://127.0.0.1:5000/display
echo.
echo   账号: admin/admin123  staff/staff123
echo ================================================
python app.py

pause
