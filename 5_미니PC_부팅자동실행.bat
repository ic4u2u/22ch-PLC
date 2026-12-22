@echo off
chcp 65001 > nul
title [ACSC 22CH] 미니PC 부팅 자동 실행 (실물 PLC 연결)
cd /d "%~dp0"

:: 1. 부팅 직후 유선 LAN 및 윈도우 서비스 안정화 대기 (5초)
timeout /t 5 /nobreak >nul

:: 2. Node.js 경로 확인 (포터블 Node 우선)
set "NODE_EXE="
if exist "%~dp0portable-node\node.exe" (
  set "NODE_EXE=%~dp0portable-node\node.exe"
  set "PATH=%~dp0portable-node;%PATH%"
) else (
  where node >nul 2>nul
  if not errorlevel 1 set "NODE_EXE=node"
)

if "%NODE_EXE%"=="" (
  echo [오류] Node.js가 없고 portable-node\node.exe 도 없습니다.
  pause
  exit /b 1
)

:: 3. .env.local에서 PLC 설정 읽기 (없으면 기본값 사용)
set "ENV_PLC_IP="
set "ENV_PLC_PROTOCOL="
set "ENV_PLC_XGT_PORT="
set "ENV_PLC_MODBUS_PORT="
set "ENV_PLC_POLL_INTERVAL_MS="
if exist "%~dp0.env.local" (
  for /f "usebackq tokens=1,* delims==" %%a in ("%~dp0.env.local") do (
    if "%%a"=="PLC_IP" set "ENV_PLC_IP=%%b"
    if "%%a"=="PLC_PROTOCOL" set "ENV_PLC_PROTOCOL=%%b"
    if "%%a"=="PLC_XGT_PORT" set "ENV_PLC_XGT_PORT=%%b"
    if "%%a"=="PLC_MODBUS_PORT" set "ENV_PLC_MODBUS_PORT=%%b"
    if "%%a"=="PLC_POLL_INTERVAL_MS" set "ENV_PLC_POLL_INTERVAL_MS=%%b"
  )
)
if "%ENV_PLC_IP%"=="" set "ENV_PLC_IP=192.168.20.2"
if "%ENV_PLC_PROTOCOL%"=="" set "ENV_PLC_PROTOCOL=XGT"
if "%ENV_PLC_XGT_PORT%"=="" set "ENV_PLC_XGT_PORT=2004"
if "%ENV_PLC_MODBUS_PORT%"=="" set "ENV_PLC_MODBUS_PORT=502"
if "%ENV_PLC_POLL_INTERVAL_MS%"=="" set "ENV_PLC_POLL_INTERVAL_MS=1000"

set "PLC_IP=%ENV_PLC_IP%"
set "PLC_PROTOCOL=XGT"
set "PLC_XGT_PORT=%ENV_PLC_XGT_PORT%"
set "PLC_POLL_INTERVAL_MS=%ENV_PLC_POLL_INTERVAL_MS%"

:: 4. 기존에 떠 있던 동일 서버 프로세스 정리 (재실행 충돌 방지)
taskkill /FI "WINDOWTITLE eq ACSC-LIVE-*" /T /F >nul 2>nul
timeout /t 1 /nobreak >nul

:: 5. PLC 브릿지(4000) & 웹 서버(3000) 최소화 백그라운드 실행
start "ACSC-LIVE-BRIDGE" /min "%NODE_EXE%" "%~dp0server\plc-ws-bridge.js"
if exist "%~dp0.next\BUILD_ID" (
  start "ACSC-LIVE-WEB" /min "%NODE_EXE%" "%~dp0node_modules\next\dist\bin\next" start -H 0.0.0.0 -p 3000
) else (
  start "ACSC-LIVE-WEB" /min "%NODE_EXE%" "%~dp0node_modules\next\dist\bin\next" dev -H 0.0.0.0 -p 3000
)

:: 6. 웹 서버 준비 대기 후 전체화면(키오스크) + 경보음 자동재생으로 실행
:: (상단 브라우저 탭·주소창 및 하단 윈도우 작업표시줄 숨김, 종료는 Alt+F4)
:: (--ignore-gpu-blocklist 는 일부 미니PC 내장 그래픽에서 검은 화면 프리징을 유발할 수 있어 제외)
timeout /t 8 /nobreak >nul

set "BROWSER_EXE="
if exist "C:\Program Files\Google\Chrome\Application\chrome.exe" (
  set "BROWSER_EXE=C:\Program Files\Google\Chrome\Application\chrome.exe"
) else if exist "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" (
  set "BROWSER_EXE=C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
) else if exist "C:\Program Files\Microsoft\Edge\Application\msedge.exe" (
  set "BROWSER_EXE=C:\Program Files\Microsoft\Edge\Application\msedge.exe"
)

if "%BROWSER_EXE%"=="" (
  start "" "http://localhost:3000"
) else (
  start "" "%BROWSER_EXE%" --new-window --kiosk --edge-kiosk-type=fullscreen "http://localhost:3000" --autoplay-policy=no-user-gesture-required --no-first-run --no-default-browser-check --disable-session-crashed-bubble --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --user-data-dir="%TEMP%\acsc_kiosk_main"
)

exit /b 0
