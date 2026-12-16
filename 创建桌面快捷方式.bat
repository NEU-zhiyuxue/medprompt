@echo off
chcp 65001 >nul
setlocal
set "TARGET=%~dp0启动 MedPrompt.bat"
set "DESKTOP=%USERPROFILE%\Desktop"
set "LNK=%DESKTOP%\MedPrompt.lnk"
set "ICON=%~dp0src-tauri\icons\icon.ico"

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ws = New-Object -ComObject WScript.Shell; $s = $ws.CreateShortcut('%LNK%'); $s.TargetPath = '%TARGET%'; $s.WorkingDirectory = '%~dp0'; $s.WindowStyle = 1; $s.Description = 'MedPrompt 提词器'; if (Test-Path '%ICON%') { $s.IconLocation = '%ICON%' }; $s.Save()"

if exist "%LNK%" (
  echo 已创建桌面快捷方式: %LNK%
) else (
  echo 创建失败，请检查权限后重试。
  pause
  exit /b 1
)
timeout /t 2 >nul
