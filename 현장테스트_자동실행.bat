@echo off
chcp 65001 > nul
setlocal enabledelayedexpansion
title ACSC 22채널 특수가스 관제 시스템 - 현장테스트 원클릭 실행기
cd /d "%~dp0"

:: 1. 포터블 Node.js 우선 탐색 (Node.js 미설치 PC에서도 100% 무설치 실행)
set "NODE_EXE="
if exist "%~dp0portable-node\node.exe" (
  set "NODE_EXE=%~dp0portable-node\node.exe"
  set "PATH=%~dp0portable-node;%PATH%"
) else (
  where node >nul 2>nul
  if not errorlevel 1 (
    set "NODE_EXE=node"
  )
)

if "%NODE_EXE%"=="" (
  echo [오류] 실행 가능한 Node.js를 찾을 수 없습니다!
  echo 압축이 제대로 풀렸는지 portable-node\node.exe 존재 여부를 확인해 주세요.
  pause
  exit /b 1
)

if not exist "%~dp0node_modules\next\dist\bin\next" (
  echo [오류] node_modules 폴더가 누락되었습니다!
  echo 압축 파일 전체를 한 폴더에 완전히 풀어주세요.
  pause
  exit /b 1
)

:: 2. 필수 데이터/로그 폴더 자동 준비
if not exist "%~dp0db" mkdir "%~dp0db" 2>nul
if not exist "%~dp0logs" mkdir "%~dp0logs" 2>nul
if not exist "%~dp0.env.local" (
  if exist "%~dp0.env.example" (
    copy /y "%~dp0.env.example" "%~dp0.env.local" >nul 2>nul
  )
)

:MENU
cls
set "SEL="
set "PROTO_SEL="
set "INPUT_IP="
echo =====================================================================
echo   [ACSC 22채널 특수가스 관제 시스템] 현장테스트 자동 실행기
echo   ※ 인터넷 연결 X / Node.js 설치 X 환경에서도 바로 동작합니다.
echo =====================================================================
echo.
echo   실행할 테스트 모드를 선택해 주세요:
echo.
echo   [1] 가상 PLC 시뮬레이션 테스트 (장비 없이 혼자 바로 테스트 - 권장)
echo   [2] 현장 실물 PLC 직접 연결    (XGT TCP 2004 / Modbus TCP 502)
echo   [3] XGT 이더넷 통신 테스터     (PLC 핑/패킷 단독 검증용, 포트 3100)
echo   [4] Windows 방화벽 포트 허용   (3000, 4000, 502, 2004, 8502 개방)
echo   [0] 종료
echo.
echo =====================================================================
set /p SEL=번호 입력 (기본값 1, 그냥 엔터 시 시뮬레이션 시작): 
set "SEL=%SEL: =%"
if "%SEL%"=="" set "SEL=1"

if "%SEL%"=="0" exit /b 0
if "%SEL%"=="4" goto :FIREWALL
if "%SEL%"=="3" goto :XGT_TESTER
if "%SEL%"=="2" goto :LIVE_PLC
if "%SEL%"=="1" goto :SIM_PLC
goto :MENU

:FIREWALL
echo.
echo [방화벽 허용] 관리자 권한 요청 창이 뜨면 [예]를 눌러주세요...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath '%~dp0allow-firewall.bat' -Verb RunAs -Wait"
goto :MENU

:XGT_TESTER
echo.
echo =====================================================================
echo   [XGT 이더넷 통신 테스터] 실행 중...
echo   웹 주소: http://localhost:3100 (잠시 후 자동으로 열립니다)
echo   ※ 종료하려면 이 창에서 아무 키나 누르세요.
echo =====================================================================
start "ACSC-TEST-XGT" /min "%NODE_EXE%" "%~dp0tools\xgt-ethernet-tester\client-web.js"
timeout /t 2 /nobreak >nul
start "" "http://localhost:3100"
pause
taskkill /FI "WINDOWTITLE eq ACSC-TEST-*" /T /F >nul 2>nul
goto :MENU

:SIM_PLC
set "PLC_PROTOCOL=MODBUS"
set "PLC_IP=127.0.0.1"
set "PLC_MODBUS_PORT=8502"
echo.
echo =====================================================================
echo   [1. 가상 PLC 시뮬레이션 모드] 시작 중...
echo   - 가상 PLC(8502) + 브릿지(4000) + 웹 관제(3000) 자동 기동
echo   - 약 4초 후 브라우저에서 http://localhost:3000 이 열립니다.
echo   ※ 테스트를 끝내려면 이 창에서 아무 키나 누르세요.
echo =====================================================================
echo.
start "ACSC-TEST-MOCK" /min "%NODE_EXE%" "%~dp0server\mock-plc.js"
start "ACSC-TEST-BRIDGE" /min "%NODE_EXE%" "%~dp0server\plc-ws-bridge.js"
goto :START_WEB

:LIVE_PLC
set "ENV_PLC_IP="
set "ENV_PLC_PROTOCOL="
set "ENV_PLC_XGT_PORT="
set "ENV_PLC_MODBUS_PORT="
if exist "%~dp0.env.local" (
  for /f "usebackq tokens=1,* delims==" %%a in ("%~dp0.env.local") do (
    if "%%a"=="PLC_IP" set "ENV_PLC_IP=%%b"
    if "%%a"=="PLC_PROTOCOL" set "ENV_PLC_PROTOCOL=%%b"
    if "%%a"=="PLC_XGT_PORT" set "ENV_PLC_XGT_PORT=%%b"
    if "%%a"=="PLC_MODBUS_PORT" set "ENV_PLC_MODBUS_PORT=%%b"
  )
)
if "%ENV_PLC_XGT_PORT%"=="" set "ENV_PLC_XGT_PORT=2004"
if "%ENV_PLC_MODBUS_PORT%"=="" set "ENV_PLC_MODBUS_PORT=502"
echo.
echo 1) PLC 통신 프로토콜을 선택하세요:
echo    [1] LS XGT 전용 프로토콜 (TCP 포트 %ENV_PLC_XGT_PORT% - 현장 기본)
echo    [2] Modbus TCP 프로토콜  (TCP 포트 %ENV_PLC_MODBUS_PORT%)
set /p PROTO_SEL=번호 입력 (그냥 엔터 시 .env.local 또는 XGT): 
if "%PROTO_SEL%"=="2" (
  set "PLC_PROTOCOL=MODBUS"
  set "PLC_MODBUS_PORT=%ENV_PLC_MODBUS_PORT%"
  set "SHOW_PORT=%ENV_PLC_MODBUS_PORT%"
) else if "%PROTO_SEL%"=="1" (
  set "PLC_PROTOCOL=XGT"
  set "PLC_XGT_PORT=%ENV_PLC_XGT_PORT%"
  set "SHOW_PORT=%ENV_PLC_XGT_PORT%"
) else if /i "%ENV_PLC_PROTOCOL%"=="MODBUS" (
  set "PLC_PROTOCOL=MODBUS"
  set "PLC_MODBUS_PORT=%ENV_PLC_MODBUS_PORT%"
  set "SHOW_PORT=%ENV_PLC_MODBUS_PORT%"
) else (
  set "PLC_PROTOCOL=XGT"
  set "PLC_XGT_PORT=%ENV_PLC_XGT_PORT%"
  set "SHOW_PORT=%ENV_PLC_XGT_PORT%"
)
echo.
set "DEFAULT_IP=192.168.1.10"
if not "%ENV_PLC_IP%"=="" set "DEFAULT_IP=%ENV_PLC_IP%"
set /p INPUT_IP=2) 현장 PLC IP 입력 (기본값 %DEFAULT_IP%, 그냥 엔터 가능): 
if "%INPUT_IP%"=="" (
  set "PLC_IP=%DEFAULT_IP%"
) else (
  set "PLC_IP=%INPUT_IP%"
)
echo.
echo =====================================================================
echo   [2. 현장 실물 PLC 연결 모드] 시작 중...
echo   - 연결 대상 : %PLC_IP%:%SHOW_PORT% (%PLC_PROTOCOL%)
echo   - 웹 화면   : http://localhost:3000 (약 4초 후 자동 열림)
echo   ※ 방화벽 팝업이 뜨면 반드시 [액세스 허용]을 눌러주세요.
echo   ※ 테스트를 끝내려면 이 창에서 아무 키나 누르세요.
echo =====================================================================
echo.
start "ACSC-TEST-BRIDGE" /min "%NODE_EXE%" "%~dp0server\plc-ws-bridge.js"

:START_WEB
if exist "%~dp0.next\BUILD_ID" (
  start "ACSC-TEST-WEB" /min "%NODE_EXE%" "%~dp0node_modules\next\dist\bin\next" start -H 0.0.0.0 -p 3000
) else (
  start "ACSC-TEST-WEB" /min "%NODE_EXE%" "%~dp0node_modules\next\dist\bin\next" dev -H 0.0.0.0 -p 3000
)

timeout /t 4 /nobreak >nul
start "" "http://localhost:3000"

echo [실행 중] 테스트가 끝나면 아무 키나 눌러 안전하게 종료하세요...
pause >nul
echo.
echo [정리 중] 실행 중인 테스트 서버를 모두 종료합니다...
taskkill /FI "WINDOWTITLE eq ACSC-TEST-*" /T /F >nul 2>nul
echo [완료] 정상 종료되었습니다.
timeout /t 2 /nobreak >nul
goto :MENU
