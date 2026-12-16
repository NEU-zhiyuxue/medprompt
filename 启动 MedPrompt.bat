@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

rem 仅启动正式版（资源已嵌入，无需本地服务）
set "EXE=%~dp0src-tauri\target\release\medprompt.exe"
if exist "%EXE%" (
  start "" "%EXE%"
  exit /b 0
)

rem 安装包目录下的 exe（若已用 tauri build 打过 NSIS/便携目录）
for %%P in (
  "%~dp0src-tauri\target\release\bundle\nsis\*.exe"
  "%~dp0src-tauri\target\release\bundle\msi\*.exe"
) do if exist %%~fP (
  start "" "%%~fP"
  exit /b 0
)

where npm >nul 2>nul
if errorlevel 1 (
  echo 尚未编译正式版，且未检测到 npm。
  echo 请先安装 Node.js，然后在本目录执行:
  echo   npm install
  echo   npm run build
  pause
  exit /b 1
)

if not exist "%~dp0node_modules\@tauri-apps\cli" (
  echo 首次运行，正在安装依赖...
  call npm install
  if errorlevel 1 (
    echo 依赖安装失败
    pause
    exit /b 1
  )
)

if not exist "%EXE%" (
  echo 正在编译正式版（首次约需数分钟）...
  call npm run build
  if errorlevel 1 (
    echo 编译失败。也可改用开发模式: npm start
    pause
    exit /b 1
  )
)

if exist "%EXE%" (
  start "" "%EXE%"
  exit /b 0
)

echo 未找到 medprompt.exe，请检查编译输出。
pause
exit /b 1
