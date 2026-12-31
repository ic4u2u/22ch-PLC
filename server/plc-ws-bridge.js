/**
 * [파일 3] server/plc-ws-bridge.js
 * 역할: 중앙 브릿지 서버 (Modbus TCP / LS XGT 듀얼 프로토콜 1초(기본) 폴링 + WebSocket + REST API)
 * 포트: 4000 (HTTP REST API & WebSocket 공유, CORS 전면 허용)
 */

const http = require("http");
const fs = require("fs");
const os = require("os");
const url = require("url");
const { loadEnvFiles } = require("./lib/load-env");

// .env.local / .env 환경변수 자동 로드 (배치 파일에서 직접 전달한 값이 최우선)
loadEnvFiles();
const { WebSocketServer } = require("ws");
const ModbusRTU = require("modbus-serial");
const { LsXgtClient } = require("./ls-xgt-client");
const {
  mapDWordsToUiPressures,
  mapPlcBitsToUiStates,
  getPlcMetaByUiChannel,
  getPlcBankMetaByUiBank,
} = require("./lib/plc-address-map");
const { usbTowerLamp } = require("./usb-tower-lamp");
const { db, DB_PATH, CHANNEL_COUNT, getSetting, setSetting, logAudit } = require("./lib/db");
const {
  extractClientIp,
  authenticatePin,
  verifyAdminToken,
  revokeAdminToken,
  changeAdminPin,
  isUsingDefaultPin,
  isValidChannelId,
} = require("./lib/security");
const { evaluateChannels, evaluateBanksAndSwitch, resetCabinetStartTracking } = require("./lib/smart-ai-engine");
const { executeSafeValveSwitch } = require("./lib/safety-interlock");
const {
  recordChannelSnapshot,
  sendTelegramAlert,
  startMaintenanceScheduler,
} = require("./lib/backup-logger");

const BRIDGE_PORT = Number(process.env.BRIDGE_PORT || 4000);
const PLC_PROTOCOL = (process.env.PLC_PROTOCOL || "MODBUS").toUpperCase(); // "MODBUS" | "XGT"
const PLC_XGT_ADDR_MODE = (process.env.PLC_XGT_ADDR_MODE || "FIELD_MAP").toUpperCase(); // "FIELD_MAP"(D100/M/P16) | "LEGACY_MW"(%MW100)
const PLC_PRESSURE_SCALE = Number(process.env.PLC_PRESSURE_SCALE || 10); // 10: 1500=150.0bar | 1: 150=150bar
const PLC_IP = process.env.PLC_IP || "127.0.0.1";
const PLC_MODBUS_PORT = Number(process.env.PLC_MODBUS_PORT || 8502);
const PLC_XGT_PORT = Number(process.env.PLC_XGT_PORT || 2004);
// PLC 폴링 주기 (기본: 1000ms = 1초, 미니PC 부하 경감; 기존 500ms 대비 2배 완화)
const PLC_POLL_INTERVAL_MS = Math.max(250, Number(process.env.PLC_POLL_INTERVAL_MS || 1000));
const PLC_POLL_INTERVAL_SEC = PLC_POLL_INTERVAL_MS / 1000;
const SNAPSHOT_EVERY_TICKS = Math.max(1, Math.round(5000 / PLC_POLL_INTERVAL_MS));

// [모의 PLC 판별] 127.0.0.1(특히 Modbus 127.0.0.1:8502 = mock-plc.js)은 실물 현장 PLC가 아닌 PC 로컬 시뮬레이터입니다.
//  - 모의 PLC일 때만 화면의 '가상데이터 ON/OFF' 스위치가 폴링·수신을 제어합니다.
//  - 실물 PLC(예: 192.168.20.2)일 때는 이 값이 항상 false이므로 가상데이터 스위치와 무관하게 100% 정상 수신됩니다.
const isMockPlcTarget = PLC_IP === "127.0.0.1";
const MOCK_BLOCKED_ERROR = "가상 데이터 OFF (모의 PLC 수신 차단 · 실측대기)";

// 통신 상태 및 최신 런타임 캐시 (22채널 / 11뱅크)
const runtimeState = {
  plcConnected: false,
  protocol: PLC_PROTOCOL,
  plcIp: PLC_IP,
  plcPort: PLC_PROTOCOL === "XGT" ? PLC_XGT_PORT : PLC_MODBUS_PORT,
  latencyMs: 0,
  lastPollAt: null,
  lastRxAt: null,
  rxPacketCount: 0,
  lastError: null,
  rawPressures: Array(CHANNEL_COUNT).fill(1200),
  rawValves: Array.from({ length: CHANNEL_COUNT }, (_, i) => (i % 2 === 0 ? 0 : 1)),
  emptyAlarms: Array(CHANNEL_COUNT).fill(false),
  supplySwitches: Array(CHANNEL_COUNT).fill(true),
  channels: [],
  banks: [],
  recentAlerts: [],
  packetLogs: [],
  dumpWaitingRx: false,
  pollingPaused: false,
  // 모의 PLC(127.0.0.1) 전용: 프론트 화면의 '가상데이터' 스위치 상태를 브릿지가 함께 보관(SET_VIRTUAL_DATA로 제어)
  //  · 기본값 false → 새로고침/재부팅 직후에는 모의 PLC 데이터를 받지 않고 실측 대기 상태를 유지합니다.
  //  · 실물 PLC에서는 이 값이 무시됩니다(폴링·수신 항상 정상).
  virtualDataEnabled: false,
};

// 드라이버 인스턴스 준비
const modbusClient = new ModbusRTU();
modbusClient.setTimeout(1200);
const xgtClient = new LsXgtClient({ host: PLC_IP, port: PLC_XGT_PORT });

async function ensurePlcConnected() {
  if (PLC_PROTOCOL === "XGT") {
    await xgtClient.connect();
    return;
  }
  if (!modbusClient.isOpen) {
    await modbusClient.connectTCP(PLC_IP, { port: PLC_MODBUS_PORT });
    modbusClient.setID(1);
  }
}

let modbusTxSeq = 0;

function toHexSpaced(buf) {
  return buf.toString("hex").toUpperCase().replace(/(.{2})/g, "$1 ").trim();
}

function pushPacketLog(entry) {
  const first = runtimeState.packetLogs[0];
  if (first && first.rxBytes === 0 && !first.error && first.txHex === entry.txHex) {
    runtimeState.packetLogs = [entry, ...runtimeState.packetLogs.slice(1)].slice(0, 30);
    return;
  }
  runtimeState.packetLogs = [entry, ...runtimeState.packetLogs].slice(0, 30);
}

function buildModbusReadDump(startAddr, count, words) {
  modbusTxSeq = (modbusTxSeq + 1) & 0xffff;
  const tx = Buffer.alloc(12);
  tx.writeUInt16BE(modbusTxSeq, 0);
  tx.writeUInt16BE(0x0000, 2);
  tx.writeUInt16BE(6, 4);
  tx.writeUInt8(1, 6);
  tx.writeUInt8(0x03, 7);
  tx.writeUInt16BE(startAddr, 8);
  tx.writeUInt16BE(count, 10);

  const byteCount = words.length * 2;
  const rx = Buffer.alloc(9 + byteCount);
  rx.writeUInt16BE(modbusTxSeq, 0);
  rx.writeUInt16BE(0x0000, 2);
  rx.writeUInt16BE(3 + byteCount, 4);
  rx.writeUInt8(1, 6);
  rx.writeUInt8(0x03, 7);
  rx.writeUInt8(byteCount, 8);
  for (let i = 0; i < words.length; i++) {
    rx.writeUInt16BE(words[i] & 0xffff, 9 + i * 2);
  }

  return {
    timestamp: new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().replace("T", " ").slice(0, 23),
    protocol: "MODBUS",
    op: `FC03 HoldingReg ${startAddr}~${startAddr + count - 1} (${count}W)`,
    txHex: toHexSpaced(tx),
    txBytes: tx.length,
    rxHex: toHexSpaced(rx),
    rxBytes: rx.length,
    error: null,
  };
}

async function readPlcRegisters({ onTx = null, includeValves = true } = {}) {
  const startNs = process.hrtime.bigint();
  await ensurePlcConnected();

  if (PLC_PROTOCOL === "XGT") {
    if (PLC_XGT_ADDR_MODE === "FIELD_MAP") {
      // [정호 현장 어드레스 맵] D100~D121 (압력 22W), %MW0~%MW3 (소진경보/공급스위치), %PW16 (P160~P16B 밸브)
      const dWords = await xgtClient.readDWords(100, CHANNEL_COUNT, onTx);
      const pressurePkt = xgtClient.lastPacket ? { ...xgtClient.lastPacket } : null;
      if (!pressurePkt || !pressurePkt.rxBytes || !Array.isArray(dWords) || dWords.length < CHANNEL_COUNT) {
        throw new Error("XGT PLC RX 데이터 미수신 또는 응답 길이 부족");
      }
      const pressures = mapDWordsToUiPressures(dWords, PLC_PRESSURE_SCALE);

      let valves = [...runtimeState.rawValves];
      let emptyAlarms = Array(CHANNEL_COUNT).fill(false);
      let supplySwitches = Array(CHANNEL_COUNT).fill(true);

      if (includeValves) {
        const mWords = await xgtClient.readMWords(0, 4);
        const p16Word = await xgtClient.readPWord(16);
        const mapped = mapPlcBitsToUiStates(mWords, p16Word, runtimeState.rawValves);
        valves = mapped.valves;
        emptyAlarms = mapped.emptyAlarms;
        supplySwitches = mapped.supplySwitches;
      }

      const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1e6;
      if (pressurePkt) pushPacketLog(pressurePkt);
      return {
        pressures,
        valves,
        emptyAlarms,
        supplySwitches,
        rxBytes: pressurePkt.rxBytes,
        latencyMs: Number(elapsedMs.toFixed(2)),
      };
    }

    // [레거시 호환] %MW100~%MW121 (22워드 압력), 필요 시 %MW200~%MW221 (22워드 밸브)
    const pressures = await xgtClient.readWords(100, CHANNEL_COUNT, onTx);
    const pressurePkt = xgtClient.lastPacket ? { ...xgtClient.lastPacket } : null;
    if (!pressurePkt || !pressurePkt.rxBytes || !Array.isArray(pressures) || pressures.length < CHANNEL_COUNT) {
      throw new Error("XGT PLC RX 데이터 미수신 또는 응답 길이 부족");
    }
    const valves = includeValves
      ? await xgtClient.readWords(200, CHANNEL_COUNT)
      : [...runtimeState.rawValves];
    const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1e6;
    if (pressurePkt) pushPacketLog(pressurePkt);
    return { pressures, valves, rxBytes: pressurePkt.rxBytes, latencyMs: Number(elapsedMs.toFixed(2)) };
  } else {
    // Modbus Holding Register Offset 0~21 (22채널 압력), 필요 시 Offset 100~121 (22채널 밸브)
    if (typeof onTx === "function") {
      const txPreview = buildModbusReadDump(0, CHANNEL_COUNT, []);
      onTx({
        ...txPreview,
        rxHex: "",
        rxBytes: 0,
      });
    }
    const pRes = await modbusClient.readHoldingRegisters(0, CHANNEL_COUNT);
    if (!pRes || !Array.isArray(pRes.data) || pRes.data.length < CHANNEL_COUNT) {
      throw new Error("Modbus PLC RX 데이터 미수신 또는 레지스터 길이 부족");
    }
    const vRes = includeValves
      ? await modbusClient.readHoldingRegisters(100, CHANNEL_COUNT)
      : { data: [...runtimeState.rawValves] };
    const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1e6;
    const dumpEntry = buildModbusReadDump(0, CHANNEL_COUNT, pRes.data);
    pushPacketLog(dumpEntry);
    return {
      pressures: pRes.data,
      valves: vRes.data,
      rxBytes: dumpEntry.rxBytes,
      latencyMs: Number(elapsedMs.toFixed(2)),
    };
  }
}

async function writePlcValve(channelIndex0to23, value0or1, reason = "원격 제어") {
  const cleanVal = value0or1 ? 1 : 0;
  try {
    await ensurePlcConnected();
    if (PLC_PROTOCOL === "XGT") {
      if (PLC_XGT_ADDR_MODE === "FIELD_MAP") {
        const meta = getPlcMetaByUiChannel(channelIndex0to23);
        if (!meta || meta.isExternalCabinet || meta.valveBit === null) {
          console.log(
            `[BRIDGE] CH-${String(channelIndex0to23 + 1).padStart(2, "0")}은 외부캐비넷 감시 전용 라인이므로 PLC 밸브 출력을 쓰지 않습니다.`
          );
          runtimeState.rawValves[channelIndex0to23] = cleanVal;
          return;
        }
        // 정호님 PLC 규격: P16x ON(1)=열림(OPEN=0), OFF(0)=닫힘(SHUTOFF=1)
        const bitIndex = 16 * 16 + meta.valveBit;
        const plcBitVal = cleanVal === 0 ? 1 : 0;
        await xgtClient.writeSingleBit(`%PX${bitIndex}`, plcBitVal);
      } else {
        await xgtClient.writeSingleWord(200 + channelIndex0to23, cleanVal);
      }
    } else {
      await modbusClient.writeRegister(100 + channelIndex0to23, cleanVal);
    }
    runtimeState.rawValves[channelIndex0to23] = cleanVal;
  } catch (err) {
    console.warn(`[BRIDGE] PLC 밸브 쓰기 실패 (${reason}):`, err.message);
    runtimeState.rawValves[channelIndex0to23] = cleanVal;
  }
}

async function writePlcSupplySwitch(uiBankNumber, nextOn) {
  const bankMeta = getPlcBankMetaByUiBank(uiBankNumber);
  if (!bankMeta || bankMeta.isExternalCabinet || bankMeta.supplySwitchBit === null) {
    throw new Error(`BANK-${String(uiBankNumber).padStart(2, "0")}은 외부캐비넷 감시 전용이므로 가스공급스위치가 없습니다.`);
  }
  const bitVal = nextOn ? 1 : 0;
  await ensurePlcConnected();
  if (PLC_PROTOCOL === "XGT") {
    if (PLC_XGT_ADDR_MODE === "FIELD_MAP") {
      await xgtClient.writeSingleBit(`%MX${bankMeta.supplySwitchBit}`, bitVal);
    } else {
      await xgtClient.writeSingleWord(300 + (uiBankNumber - 1), bitVal);
    }
  }
  const idxA = (uiBankNumber - 1) * 2;
  const idxB = idxA + 1;
  runtimeState.supplySwitches[idxA] = Boolean(nextOn);
  runtimeState.supplySwitches[idxB] = Boolean(nextOn);
  return bankMeta;
}

function enrichChannelsWithPlcMeta(channels) {
  return channels.map((ch, idx) => {
    const meta = getPlcMetaByUiChannel(idx);
    return {
      ...ch,
      // v2.30: 뱅크별 압력센서 상한(sensorMaxBar) — PLC 어드레스 맵(1~5번 160.0 / 6~11번 206.7)을 화면·서버 공통 기준으로 전달
      sensorMaxBar:
        meta && Number(meta.sensorMaxBar) > 0
          ? Number(meta.sensorMaxBar)
          : Number(ch.sensorMaxBar) > 0
          ? Number(ch.sensorMaxBar)
          : undefined,
      isExternalCabinet: meta ? Boolean(meta.isExternalCabinet) : false,
      plcEmptyAlarm: Boolean(runtimeState.emptyAlarms[idx]),
      supplySwitchOn:
        meta && !meta.isExternalCabinet
          ? Boolean(runtimeState.supplySwitches[idx] ?? true)
          : undefined,
    };
  });
}

function enrichBanksWithPlcMeta(banks) {
  return banks.map((b, idx) => {
    const bankNum = b.bankNumber || idx + 1;
    const bankMeta = getPlcBankMetaByUiBank(bankNum);
    const chAIdx = (bankNum - 1) * 2;
    return {
      ...b,
      isExternalCabinet: bankMeta ? Boolean(bankMeta.isExternalCabinet) : false,
      supplySwitchOn:
        bankMeta && !bankMeta.isExternalCabinet
          ? Boolean(runtimeState.supplySwitches[chAIdx] ?? true)
          : undefined,
      plcSupplySwitchAddr: bankMeta?.supplySwitchAddr || null,
    };
  });
}

/**
 * [모의 PLC 수신 차단] 127.0.0.1 모의 PLC + 가상데이터 OFF 상태의 런타임을 깨끗하게 초기화합니다.
 *  - 압력/밸브 버퍼 비우기, 패킷 로그 클리어, 통신 오류 문구를 '실측대기'로 표시
 *  - 실물 PLC 폴링 경로에는 절대 영향을 주지 않습니다.
 */
function applyMockBlockedState() {
  runtimeState.plcConnected = false;
  runtimeState.latencyMs = 0;
  runtimeState.lastPollAt = null;
  runtimeState.lastRxAt = null;
  runtimeState.rawPressures = [];
  runtimeState.rawValves = [];
  runtimeState.emptyAlarms = Array(CHANNEL_COUNT).fill(false);
  runtimeState.supplySwitches = Array(CHANNEL_COUNT).fill(true);
  runtimeState.packetLogs = [];
  runtimeState.dumpWaitingRx = false;
  runtimeState.lastError = MOCK_BLOCKED_ERROR;
  if (consecutivePollFailures !== 0) consecutivePollFailures = 0;
  commLostAlerted = false;
}

/** 모의 PLC 수신 차단 · 실물 PLC 통신 두절 시 화면에 내려줄 "실측대기" 채널 상태 생성 (압력값 없음) */
function buildMockBlockedChannels(
  channelConfigs,
  remainingLabel = "가상데이터 OFF · 실측대기"
) {
  const depletionAlarmMode = getSetting("depletion_alarm_mode", "STANDALONE");
  return (channelConfigs || []).map((cfg) => ({
    ...cfg,
    rawBar: 0,
    pressureBar: 0,
    valveState: 1,
    status: "SHUTOFF",
    plcEmptyAlarm: false,
    depletionAlarmMode,
    isUnwiredSensor: false,
    faultReason: null,
    dropRateBarPerSec: 0,
    remainingText: remainingLabel,
    remainingMinutesTotal: 0,
    // 화면에서 "0.0 bar" 대신 "--.-"로 표시하도록 알리는 플래그
    pressureUnavailable: true,
  }));
}

function getNetworkDiagnostics() {
  const nets = os.networkInterfaces();
  const ipv4List = [];
  for (const name of Object.keys(nets)) {
    for (const netInfo of nets[name] || []) {
      if (netInfo.family === "IPv4" && !netInfo.internal) {
        ipv4List.push({ interface: name, address: netInfo.address, netmask: netInfo.netmask });
      }
    }
  }
  let dbSizeBytes = 0;
  try {
    if (fs.existsSync(DB_PATH)) dbSizeBytes = fs.statSync(DB_PATH).size;
  } catch {}

  return {
    serverTime: new Date().toISOString(),
    lanInterfaces: ipv4List,
    primaryLanIp: ipv4List[0]?.address || "127.0.0.1",
    plcConnected: runtimeState.plcConnected,
    plcRxActive: Boolean(runtimeState.plcConnected && runtimeState.lastRxAt),
    isMockPlc: isMockPlcTarget,
    virtualDataEnabled: runtimeState.virtualDataEnabled,
    mockPlcBlocked: isMockPlcTarget && !runtimeState.virtualDataEnabled,
    protocol: runtimeState.protocol,
    plcIp: runtimeState.plcIp,
    plcPort: runtimeState.plcPort,
    latencyMs: runtimeState.latencyMs,
    lastPollAt: runtimeState.lastPollAt,
    lastRxAt: runtimeState.lastRxAt,
    rxPacketCount: runtimeState.rxPacketCount,
    lastError: runtimeState.lastError,
    dbSizeBytes,
    dbSizeKB: Number((dbSizeBytes / 1024).toFixed(1)),
    dbSizeMB: Number((dbSizeBytes / (1024 * 1024)).toFixed(2)),
  };
}

function pushAlert(alertObj) {
  const item = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString().replace("T", " ").slice(0, 19),
    ...alertObj,
  };
  runtimeState.recentAlerts = [item, ...runtimeState.recentAlerts].slice(0, 100);
  sendTelegramAlert(item.message);
  broadcast({ type: "ALERT", payload: item });
}

function readJsonBody(req, maxBytes = 16384) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > maxBytes) {
        reject(new Error("요청 본문 크기 초과"));
        req.destroy();
      }
    });
    req.on("end", () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("잘못된 JSON 형식"));
      }
    });
    req.on("error", reject);
  });
}

// HTTP REST API 서버 (Port 4000, 사내망 CORS 허용 및 인증 API 탑재)
const server = http.createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    return res.end();
  }

  const clientIp = extractClientIp(req);
  const parsedUrl = url.parse(req.url, true);
  const pathname = parsedUrl.pathname;

  const sendJson = (status, data) => {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(data));
  };

  if (req.method === "POST" && pathname === "/api/auth/verify-pin") {
    try {
      const body = await readJsonBody(req);
      const result = authenticatePin(body.pin, clientIp);
      return sendJson(result.ok ? 200 : result.locked ? 429 : 401, result);
    } catch (err) {
      return sendJson(400, { ok: false, message: err.message });
    }
  }

  if (req.method === "POST" && pathname === "/api/auth/change-pin") {
    try {
      const body = await readJsonBody(req);
      const result = changeAdminPin(body.currentPin, body.newPin, clientIp);
      return sendJson(result.ok ? 200 : 400, result);
    } catch (err) {
      return sendJson(400, { ok: false, message: err.message });
    }
  }

  if (req.method === "POST" && pathname === "/api/auth/logout") {
    try {
      const body = await readJsonBody(req);
      revokeAdminToken(body.token);
      logAudit(`ADMIN (${clientIp})`, "PIN_LOCK", "AUTH", "관리자 수동 잠금 (세션 즉시 만료)");
      return sendJson(200, { ok: true });
    } catch {
      return sendJson(200, { ok: true });
    }
  }

  if (req.method === "GET" && pathname === "/api/diagnostics") {
    return sendJson(200, getNetworkDiagnostics());
  }

  if (req.method === "GET" && pathname === "/api/plc-dump") {
    return sendJson(200, {
      plcConnected: runtimeState.plcConnected,
      isMockPlc: isMockPlcTarget,
      virtualDataEnabled: runtimeState.virtualDataEnabled,
      mockPlcBlocked: isMockPlcTarget && !runtimeState.virtualDataEnabled,
      protocol: runtimeState.protocol,
      plcIp: runtimeState.plcIp,
      plcPort: runtimeState.plcPort,
      latencyMs: runtimeState.latencyMs,
      lastPollAt: runtimeState.lastPollAt,
      lastError: runtimeState.lastError,
      rawPressures:
        runtimeState.dumpWaitingRx || !runtimeState.plcConnected
          ? []
          : runtimeState.rawPressures,
      rawValves:
        runtimeState.dumpWaitingRx || !runtimeState.plcConnected
          ? []
          : runtimeState.rawValves,
      packetLogs: runtimeState.packetLogs,
      dumpWaitingRx: runtimeState.dumpWaitingRx,
      pollingPaused: runtimeState.pollingPaused,
    });
  }

  if (req.method === "POST" && pathname === "/api/plc-polling-pause") {
    try {
      const body = await readJsonBody(req);
      runtimeState.pollingPaused = Boolean(body.paused);
      console.log(
        runtimeState.pollingPaused
          ? `⏸️ [BRIDGE] ${PLC_POLL_INTERVAL_SEC}초(${PLC_POLL_INTERVAL_MS}ms) PLC 자동 폴링 일시정지됨 (단발 TX 요청만 허용)`
          : `▶️ [BRIDGE] ${PLC_POLL_INTERVAL_SEC}초(${PLC_POLL_INTERVAL_MS}ms) PLC 자동 폴링 재개됨`
      );
      return sendJson(200, {
        ok: true,
        pollingPaused: runtimeState.pollingPaused,
      });
    } catch (err) {
      return sendJson(400, { ok: false, message: err.message });
    }
  }

  if (req.method === "POST" && (pathname === "/api/plc-poll-once" || pathname === "/api/plc-dump/tx-once")) {
    // [모의 PLC 수신 차단] 127.0.0.1 모의 PLC인데 가상데이터가 OFF이면
    //  단발 TX 요청이라도 모의 PLC RX를 받지 않고 차단 안내를 돌려줍니다(리듬/일관성 유지).
    if (isMockPlcTarget && !runtimeState.virtualDataEnabled) {
      applyMockBlockedState();
      return sendJson(200, {
        ok: false,
        blocked: true,
        mockPlcBlocked: true,
        isMockPlc: true,
        virtualDataEnabled: false,
        plcConnected: false,
        protocol: runtimeState.protocol,
        plcIp: runtimeState.plcIp,
        plcPort: runtimeState.plcPort,
        latencyMs: 0,
        lastPollAt: null,
        lastError: MOCK_BLOCKED_ERROR,
        rawPressures: [],
        rawValves: [],
        packetLogs: [],
        dumpWaitingRx: false,
      });
    }
    // 1) 기존 버퍼 값 모두 클리어
    runtimeState.dumpWaitingRx = true;
    runtimeState.packetLogs = [];
    runtimeState.lastError = null;
    runtimeState.lastPollAt = null;
    try {
      // 2) TX 송신 시 TX 버퍼 먼저 기록 -> 3) PLC RX 수신 시 값 채움 (압력 22워드 %MB200 1회만 요청)
      const { pressures, valves, latencyMs } = await readPlcRegisters({
        includeValves: false,
        onTx: (txEntry) => {
          runtimeState.packetLogs = [txEntry];
        },
      });
      runtimeState.dumpWaitingRx = false;
      runtimeState.plcConnected = true;
      runtimeState.latencyMs = latencyMs;
      const nowIso = new Date().toISOString();
      runtimeState.lastPollAt = nowIso;
      runtimeState.lastRxAt = nowIso;
      runtimeState.rxPacketCount += 1;
      runtimeState.lastError = null;
      runtimeState.rawPressures = pressures;
      runtimeState.rawValves = valves;
      return sendJson(200, {
        ok: true,
        plcConnected: true,
        protocol: runtimeState.protocol,
        plcIp: runtimeState.plcIp,
        plcPort: runtimeState.plcPort,
        latencyMs,
        lastPollAt: runtimeState.lastPollAt,
        lastError: null,
        rawPressures: pressures,
        rawValves: valves,
        packetLogs: runtimeState.packetLogs,
        dumpWaitingRx: false,
      });
    } catch (err) {
      runtimeState.dumpWaitingRx = false;
      runtimeState.plcConnected = false;
      runtimeState.lastError = err.message;
      if (PLC_PROTOCOL === "XGT" && xgtClient.lastPacket) {
        pushPacketLog({ ...xgtClient.lastPacket, error: err.message });
      }
      return sendJson(502, {
        ok: false,
        plcConnected: false,
        protocol: runtimeState.protocol,
        plcIp: runtimeState.plcIp,
        plcPort: runtimeState.plcPort,
        latencyMs: runtimeState.latencyMs,
        lastPollAt: runtimeState.lastPollAt,
        lastError: err.message,
        rawPressures: [],
        rawValves: [],
        packetLogs: runtimeState.packetLogs,
        dumpWaitingRx: false,
      });
    }
  }

  if (req.method === "GET" && pathname === "/api/settings") {
    return sendJson(200, {
      channel_configs: getSetting("channel_configs", []),
      bank_configs: getSetting("bank_configs", []),
      fa_preset: getSetting("fa_preset", null),
      floorplan_bg: getSetting("floorplan_bg", { dataUrl: "" }),
      depletion_alarm_mode: getSetting("depletion_alarm_mode", "STANDALONE"),
      isDefaultPin: isUsingDefaultPin(),
    });
  }

  if (req.method === "GET" && pathname === "/api/history") {
    const limit = Math.min(500, Number(parsedUrl.query.limit || 180));
    const rows = db
      .prepare(
        "SELECT id, timestamp, pressures_json, valves_json FROM channel_logs WHERE is_deleted = 0 ORDER BY id DESC LIMIT ?"
      )
      .all(limit)
      .reverse();
    return sendJson(200, { logs: rows });
  }

  if (req.method === "GET" && pathname === "/api/audit") {
    const limit = Math.min(300, Number(parsedUrl.query.limit || 100));
    const rows = db
      .prepare(
        "SELECT id, timestamp, actor, action_type, target, detail FROM audit_logs WHERE is_deleted = 0 ORDER BY id DESC LIMIT ?"
      )
      .all(limit);
    return sendJson(200, { logs: rows });
  }

  // 화면의 3D↔2D 전환 워치독 로그 수신 (브라우저 → 감사로그) — 앱 안 「로그」 탭에서 확인 가능
  //  · 화면이 보내는 값은 action_type 화이트리스트로 제한하고 길이를 잘라 저장한다.
  if (req.method === "POST" && pathname === "/api/audit") {
    try {
      const body = await readJsonBody(req);
      const requested = String(body.action_type || "");
      const actionType = ["3D_FALLBACK", "3D_RECOVER"].includes(requested)
        ? requested
        : "3D_WATCHDOG";
      logAudit(
        "3D-WATCHDOG",
        actionType,
        String(body.target || "BANK-01~11").slice(0, 40),
        String(body.detail || "").slice(0, 300)
      );
      return sendJson(200, { ok: true });
    } catch (err) {
      return sendJson(400, { ok: false, message: err.message });
    }
  }

  if (req.method === "GET" && pathname === "/api/replacements") {
    const logs = db
      .prepare(
        "SELECT * FROM cylinder_replacements WHERE is_deleted = 0 ORDER BY id DESC LIMIT 100"
      )
      .all();
    const monthlySummary = db
      .prepare(`
        SELECT year_month, gas_name, COUNT(*) as replace_count, ROUND(SUM(delta_pressure), 1) as total_consumed_bar
        FROM cylinder_replacements
        WHERE is_deleted = 0
        GROUP BY year_month, gas_name
        ORDER BY year_month DESC, replace_count DESC
      `)
      .all();
    return sendJson(200, { logs, monthlySummary });
  }

  if (req.method === "GET" && pathname === "/api/leak-tests") {
    const logs = db
      .prepare("SELECT * FROM leak_test_logs WHERE is_deleted = 0 ORDER BY id DESC LIMIT 100")
      .all();
    return sendJson(200, { logs });
  }

  return sendJson(404, { error: "Not Found" });
});

// WebSocket 서버 (HTTP Port 4000 공유)
const wss = new WebSocketServer({ server });

function broadcast(messageObj) {
  const data = JSON.stringify(messageObj);
  for (const client of wss.clients) {
    if (client.readyState === 1) client.send(data);
  }
}

wss.on("connection", (ws, req) => {
  const clientIp = extractClientIp(req);

  // 최초 접속 시 현재 전체 상태 및 설정 즉시 전송 (주의: 비밀번호 원본 절대 전송 금지!)
  ws.send(
    JSON.stringify({
      type: "INIT_STATE",
      payload: {
        diagnostics: getNetworkDiagnostics(),
        isMockPlc: isMockPlcTarget,
        virtualDataEnabled: runtimeState.virtualDataEnabled,
        mockPlcBlocked: isMockPlcTarget && !runtimeState.virtualDataEnabled,
        towerLamp: usbTowerLamp.getState(),
        channels: runtimeState.channels,
        banks: runtimeState.banks,
        recentAlerts: runtimeState.recentAlerts,
        settings: {
          channel_configs: getSetting("channel_configs", []),
          bank_configs: getSetting("bank_configs", []),
          fa_preset: getSetting("fa_preset", null),
          floorplan_bg: getSetting("floorplan_bg", { dataUrl: "" }),
          controller_configs: getSetting("controller_configs", {}),
          depletion_alarm_mode: getSetting("depletion_alarm_mode", "STANDALONE"),
          isDefaultPin: isUsingDefaultPin(),
        },
      },
    })
  );

  // 관리자 세션 토큰 필수 검증 명령 목록
  // 관리자 PIN 잠금이 필요한 위험·설비 제어 명령만 보호합니다.
  // ※ UPDATE_CHANNEL_CONFIG / UPDATE_BANK_CONFIG(임계값·영점 보정·뱅크 설정 저장)는
  //    화면 조회 중 상시 수정할 수 있어야 하므로 PIN 잠금 대상에서 제외했습니다. (SQLite 설정 저장만 수행)
  const PROTECTED_COMMANDS = new Set([
    "SET_VALVE",
    "SET_SUPPLY_SWITCH",
    "UPDATE_CONTROLLER_CONFIG",
    "SAVE_FA_PRESET",
    "RESTORE_FA_PRESET",
    "UPDATE_FLOORPLAN",
    "SAVE_LEAK_TEST",
    "TOWER_LAMP_TEST",
  ]);

  ws.on("message", async (rawMsg) => {
    try {
      const strMsg = rawMsg.toString();
      if (strMsg.length > 2 * 1024 * 1024) return; // 비정상 대용량 패킷 방어
      const msg = JSON.parse(strMsg);
      const { type, payload = {}, authToken } = msg;
      const actorTag = `ADMIN (${clientIp})`;

      if (PROTECTED_COMMANDS.has(type)) {
        const tokenCheck = verifyAdminToken(authToken || payload.authToken);
        if (!tokenCheck.valid) {
          logAudit(
            `GUEST (${clientIp})`,
            "UNAUTHORIZED_BLOCK",
            type,
            "인증 토큰 없음 또는 만료된 상태에서 제어 명령 시도 차단됨"
          );
          if (ws.readyState === 1) {
            ws.send(
              JSON.stringify({
                type: "AUTH_ERROR",
                payload: {
                  message: "⛔ 관리자 인증 세션이 없거나 만료되었습니다. PIN 잠금을 다시 해제해 주세요.",
                },
              })
            );
          }
          return;
        }
      }

      if (type === "SET_VIRTUAL_DATA") {
        // 화면의 '가상데이터 ON/OFF' 스위치를 브릿지 런타임과 동기화합니다.
        //  · 모의 PLC(127.0.0.1): OFF → 폴링·수신 차단 / ON → 즉시 모의 PLC 수신 재개
        //  · 실물 PLC: 가상데이터 플래그만 기록하고 실제 PLC 폴링·수신은 항상 정상 유지
        const nextEnabled = Boolean(payload.enabled);
        runtimeState.virtualDataEnabled = nextEnabled;
        if (isMockPlcTarget && !nextEnabled) {
          applyMockBlockedState();
          runtimeState.channels = enrichChannelsWithPlcMeta(
            buildMockBlockedChannels(getSetting("channel_configs", []))
          );
        }
        logAudit(
          actorTag,
          "VIRTUAL_DATA_TOGGLE",
          isMockPlcTarget ? "MOCK_PLC(127.0.0.1)" : "PLCFIELD",
          isMockPlcTarget
            ? nextEnabled
              ? "가상데이터 ON — 모의 PLC 수신 재개"
              : "가상데이터 OFF — 모의 PLC 수신 차단"
            : `가상데이터 스위치 ${nextEnabled ? "ON" : "OFF"} (실물 PLC 폴링은 계속 정상 동작)`
        );
        console.log(
          isMockPlcTarget
            ? nextEnabled
              ? "🧪 [BRIDGE] 가상데이터 ON — 모의 PLC(127.0.0.1:8502) 수신 재개"
              : "🚫 [BRIDGE] 가상데이터 OFF — 모의 PLC(127.0.0.1:8502) 수신 차단 (실측대기)"
            : `🧪 [BRIDGE] 가상데이터 스위치 ${nextEnabled ? "ON" : "OFF"} (실물 PLC 폴링 영향 없음)`
        );
        broadcast({
          type: "VIRTUAL_DATA_SYNC",
          payload: {
            enabled: nextEnabled,
            isMockPlc: isMockPlcTarget,
            mockPlcBlocked: isMockPlcTarget && !nextEnabled,
          },
        });
        broadcast({
          type: "REALTIME_TICK",
          payload: {
            diagnostics: getNetworkDiagnostics(),
            towerLamp: usbTowerLamp.getState(),
            channels: runtimeState.channels,
            banks: runtimeState.banks,
          },
        });
      } else if (type === "SET_VALVE") {
        const chId = Number(payload.channelId);
        if (!isValidChannelId(chId)) {
          logAudit(actorTag, "INVALID_PARAM", `CH-${payload.channelId}`, "유효하지 않은 채널 번호 요청 차단");
          return;
        }
        const switchRes = await executeSafeValveSwitch({
          channelId: chId,
          requestedValveState: payload.valveState,
          forceEmergency: Boolean(payload.forceEmergency),
          runtimeState,
          writePlcValve,
          actorTag,
          pushAlert,
        });
        if (!switchRes.ok) {
          if (ws.readyState === 1) {
            ws.send(
              JSON.stringify({
                type: "SAFETY_INTERLOCK",
                payload: { message: switchRes.message },
              })
            );
          }
          return;
        }
        broadcast({
          type: "VALVE_SWITCH_OK",
          payload: switchRes,
        });
      } else if (type === "SET_SUPPLY_SWITCH") {
        const bankNum = Number(payload.bankNumber);
        const nextOn = Boolean(payload.on);
        if (!Number.isInteger(bankNum) || bankNum < 1 || bankNum > 11) return;
        if (!runtimeState.plcConnected) {
          if (ws.readyState === 1) {
            ws.send(
              JSON.stringify({
                type: "SAFETY_INTERLOCK",
                payload: {
                  ok: false,
                  message: "🚨 현장 PLC 통신이 연결되지 않아 가스공급스위치를 제어할 수 없습니다.",
                },
              })
            );
          }
          return;
        }
        try {
          const bankMeta = await writePlcSupplySwitch(bankNum, nextOn);
          const bankId = `BANK-${String(bankNum).padStart(2, "0")}`;
          const msgText = `${bankId} (${bankMeta.gasCode}) 가스공급스위치(${bankMeta.supplySwitchAddr}) → ${nextOn ? "ON (공급)" : "OFF (차단)"} 제어 완료`;
          logAudit(actorTag, "SUPPLY_SWITCH_CONTROL", bankId, msgText);
          broadcast({
            type: "SUPPLY_SWITCH_OK",
            payload: { ok: true, bankId, bankNumber: bankNum, on: nextOn, message: `✅ ${msgText}` },
          });
        } catch (err) {
          if (ws.readyState === 1) {
            ws.send(
              JSON.stringify({
                type: "SAFETY_INTERLOCK",
                payload: { ok: false, message: `⛔ 가스공급스위치 제어 실패: ${err.message}` },
              })
            );
          }
        }
      } else if (type === "UPDATE_CHANNEL_CONFIG") {
        const chId = Number(payload.id);
        if (!isValidChannelId(chId)) return;
        const configs = getSetting("channel_configs", []);
        const updated = configs.map((c) =>
          c.id === chId ? { ...c, ...payload.updates } : c
        );
        setSetting("channel_configs", updated);
        logAudit(
          actorTag,
          payload.actionType || "CHANNEL_CONFIG",
          `CH-${String(chId).padStart(2, "0")}`,
          payload.detail || `채널 설정/영점보정 업데이트: ${JSON.stringify(payload.updates)}`
        );
        broadcast({ type: "SETTINGS_SYNC", payload: { channel_configs: updated } });
      } else if (type === "UPDATE_BANK_CONFIG") {
        const banks = getSetting("bank_configs", []);
        const updated = banks.map((b) =>
          b.id === payload.id ? { ...b, ...payload.updates } : b
        );
        setSetting("bank_configs", updated);
        // 시작 뱅크를 다시 선택하면 기준압·디바운스 추적을 초기화 (단독 모드 11개 뱅크 전체 · PLC연동 하단 5개)
        // (같은 값을 다시 골라 '찾는 중'을 재시작하는 경우도 포함)
        if (payload.updates && payload.updates.cabinetStartMode !== undefined) {
          resetCabinetStartTracking(payload.id);
        }
        logAudit(
          actorTag,
          "BANK_CONFIG",
          String(payload.id || "BANK"),
          payload.detail || `뱅크 설정 변경: ${JSON.stringify(payload.updates)}`
        );
        broadcast({ type: "SETTINGS_SYNC", payload: { bank_configs: updated } });
      } else if (type === "UPDATE_CONTROLLER_CONFIG") {
        const curMap = getSetting("controller_configs", {});
        const nextMap = { ...(curMap && typeof curMap === "object" ? curMap : {}) };
        const bankIds = Array.isArray(payload.bankIds) ? payload.bankIds : [];
        const changedCode = payload.changedCode;
        const changedValue = payload.changedValue;
        bankIds.forEach((bId) => {
          if (bankIds.length === 1 && payload.params && typeof payload.params === "object") {
            nextMap[bId] = payload.params;
          } else if (changedCode) {
            nextMap[bId] = {
              ...(nextMap[bId] || {}),
              [changedCode]: changedValue,
            };
          }
        });
        setSetting("controller_configs", nextMap);
        logAudit(
          actorTag,
          "CONTROLLER_CONFIG",
          bankIds.join(",") || "HW-2601A",
          payload.detail || `HW-2601A 컨트롤러 설정 변경 (${changedCode}=${changedValue})`
        );
        broadcast({ type: "SETTINGS_SYNC", payload: { controller_configs: nextMap } });
      } else if (type === "SAVE_FA_PRESET") {
        // 16) 현재 설정을 FA 표준값으로 저장
        const faObj = {
          savedAt: new Date().toISOString(),
          channelConfigs: getSetting("channel_configs", []),
          bankConfigs: getSetting("bank_configs", []),
        };
        setSetting("fa_preset", faObj);
        logAudit(actorTag, "FA_PRESET_SAVE", "ALL_CHANNELS_BANKS", "16) 현재 운전 및 채널 설정을 공장표준(FA)으로 저장");
        broadcast({ type: "SETTINGS_SYNC", payload: { fa_preset: faObj } });
      } else if (type === "RESTORE_FA_PRESET") {
        // 17) 영점 보정값(calibrationOffset)은 보존하면서 2~15번 운전 설정만 FA 표준값으로 복원
        const faPreset = getSetting("fa_preset", null);
        if (faPreset && faPreset.channelConfigs && faPreset.bankConfigs) {
          const currentChannels = getSetting("channel_configs", []);
          const restoredChannels = faPreset.channelConfigs.map((faCh, idx) => ({
            ...faCh,
            // 기존 각 채널의 정밀 영점 보정값(calibrationOffset)은 철저히 보존!
            calibrationOffset: Number(currentChannels[idx]?.calibrationOffset ?? 0.0),
          }));
          setSetting("channel_configs", restoredChannels);
          setSetting("bank_configs", faPreset.bankConfigs);
          logAudit(
            actorTag,
            "FA_PRESET_RESTORE",
            "ALL_CHANNELS_BANKS",
            "17) 영점 보정값(calibrationOffset) 보존 & 2~15번 운전 설정 FA 표준값 복원 완료"
          );
          broadcast({
            type: "SETTINGS_SYNC",
            payload: {
              channel_configs: restoredChannels,
              bank_configs: faPreset.bankConfigs,
            },
          });
        }
      } else if (type === "UPDATE_FLOORPLAN") {
        if (payload.floorplan_bg !== undefined) {
          setSetting("floorplan_bg", { dataUrl: payload.floorplan_bg });
        }
        if (payload.channel_configs) {
          setSetting("channel_configs", payload.channel_configs);
        }
        logAudit(actorTag, "FLOORPLAN_SYNC", "MAP", payload.detail || "공장 도면 핀 위치/배경 업데이트");
        broadcast({
          type: "SETTINGS_SYNC",
          payload: {
            floorplan_bg: getSetting("floorplan_bg", { dataUrl: "" }),
            channel_configs: getSetting("channel_configs", []),
          },
        });
      } else if (type === "SET_DEPLETION_ALARM_MODE") {
        const nextMode = payload.mode === "PLC_LINKED" ? "PLC_LINKED" : "STANDALONE";
        setSetting("depletion_alarm_mode", nextMode);
        logAudit(
          actorTag,
          "DEPLETION_MODE_CHANGE",
          "SYSTEM",
          `소진경보 판정 모드 변경 → ${
            nextMode === "PLC_LINKED"
              ? "PLC 연동 (PLC 소진비트 OR 실측 교체압력 이하 — 페일세이프)"
              : "단독 (7bar / 5bar 이하 압력 기준)"
          }`
        );
        broadcast({
          type: "SETTINGS_SYNC",
          payload: {
            depletion_alarm_mode: nextMode,
          },
        });
      } else if (type === "SAVE_LEAK_TEST") {
        const chId = Number(payload.channelId);
        if (!isValidChannelId(chId)) return;
        const ts = new Date().toISOString().replace("T", " ").slice(0, 19);
        db.prepare(`
          INSERT INTO leak_test_logs (timestamp, channel_id, gas_name, duration_sec, start_pressure, end_pressure, delta_pressure, threshold_bar, result, inspector)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          ts,
          chId,
          payload.gasName,
          payload.durationSec,
          payload.startPressure,
          payload.endPressure,
          payload.deltaPressure,
          payload.thresholdBar ?? 0.2,
          payload.result,
          actorTag
        );
        logAudit(
          actorTag,
          "LEAK_TEST",
          `CH-${String(chId).padStart(2, "0")}`,
          `기밀 시험(${payload.durationSec}s) 판정: ${payload.result} (ΔP=${payload.deltaPressure} bar)`
        );
        broadcast({ type: "LEAK_TEST_SAVED", payload: { timestamp: ts, ...payload } });
      } else if (type === "TOWER_LAMP_MUTE_BUZZER") {
        const res = usbTowerLamp.muteBuzzer(
          payload?.mute !== undefined ? Boolean(payload.mute) : true
        );
        logAudit(
          `OPERATOR (${clientIp})`,
          "TOWER_LAMP_MUTE",
          "USB_TOWER_LAMP",
          "경광등 적색 점멸 유지 & 내장 부저만 음소거(OFF) 처리"
        );
        broadcast({ type: "TOWER_LAMP_SYNC", payload: res.state });
      } else if (type === "TOWER_LAMP_TEST") {
        const testState = usbTowerLamp.triggerTest(() => {
          const restored = usbTowerLamp.updateFromChannels(runtimeState.channels);
          broadcast({ type: "TOWER_LAMP_SYNC", payload: restored.state });
        });
        logAudit(
          actorTag,
          "TOWER_LAMP_TEST",
          "USB_TOWER_LAMP",
          "USB 3색 타워램프(적+황+녹+부저) 3초 전체 점등 테스트 실행"
        );
        broadcast({ type: "TOWER_LAMP_SYNC", payload: testState });
      } else if (type === "AUDIT_EVENT") {
        logAudit(
          `CLIENT (${clientIp})`,
          payload.actionType || "AUTH",
          payload.target || "SYSTEM",
          payload.detail || "클라이언트 이벤트"
        );
      }
    } catch (err) {
      console.error("[WS] 메시지 처리 오류:", err.message);
    }
  });
});

// PLC 폴링 루프 (기본 1초 주기) 및 Fail-Safe 통신 감시 / 5초 주기 히스토리 로깅
let pollTick = 0;
let consecutivePollFailures = 0;
let commLostAlerted = false;

async function runPlcPollCycle() {
  try {
    const { pressures, valves, emptyAlarms, supplySwitches, latencyMs } = await readPlcRegisters();
    const wasLost = commLostAlerted;
    consecutivePollFailures = 0;
    commLostAlerted = false;
    runtimeState.plcConnected = true;
    runtimeState.latencyMs = latencyMs;
    const nowIso = new Date().toISOString();
    runtimeState.lastPollAt = nowIso;
    runtimeState.lastRxAt = nowIso;
    runtimeState.rxPacketCount += 1;
    runtimeState.lastError = null;
    runtimeState.rawPressures = pressures;
    runtimeState.rawValves = valves;
    if (Array.isArray(emptyAlarms)) runtimeState.emptyAlarms = emptyAlarms;
    if (Array.isArray(supplySwitches)) runtimeState.supplySwitches = supplySwitches;

    if (wasLost) {
      logAudit("SYSTEM", "PLC_COMM_RESTORED", "PLC-LAN", "현장 PLC 제어반 이더넷 통신 정상 복구됨");
      pushAlert({
        level: "INFO",
        code: "PLC_COMM_RESTORED",
        message: "✅ [통신 복구 완료] 현장 PLC 제어반과의 실시간 통신이 정상 복구되었습니다.",
      });
    }
  } catch (err) {
    consecutivePollFailures += 1;
    runtimeState.lastError = err.message;
    // 3회 연속 폴링 실패 시(기본 1초 주기 기준 약 3초) 통신 두절(Fail-Safe) 판정 -> 가짜 정상 표시 차단
    if (consecutivePollFailures >= 3) {
      runtimeState.plcConnected = false;
      // [가짜 정상 금지] 통신 두절 중에는 마지막 성공 수신값을 계속 유지하지 않고 비웁니다.
      //  (남겨두면 화면에 120.0 bar·공급중이 그대로 표시되는 원인이 됩니다)
      runtimeState.rawPressures = [];
      runtimeState.rawValves = [];
      runtimeState.emptyAlarms = Array(CHANNEL_COUNT).fill(false);
      if (!commLostAlerted) {
        commLostAlerted = true;
        const lostMsg = `🚨 [긴급 통신 두절] 현장 PLC(${PLC_IP}:${runtimeState.plcPort}) 응답 없음! 제어반 전원 및 차폐 랜선을 즉시 점검하세요.`;
        logAudit("SYSTEM", "PLC_COMM_LOST", "PLC-LAN", `${lostMsg} (${err.message})`);
        pushAlert({
          level: "DANGER",
          code: "PLC_COMM_LOST",
          message: lostMsg,
        });
      }
    }
  }
}

let isPollCycleRunning = false;

setInterval(async () => {
  if (runtimeState.pollingPaused || isPollCycleRunning) return;
  isPollCycleRunning = true;
  try {
    pollTick += 1;

    // [모의 PLC 수신 차단] 127.0.0.1 모의 PLC이면서 화면의 '가상데이터'가 OFF이면 폴링·수신을 완전 차단합니다.
    //  ※ 이 분기는 isMockPlcTarget === true 일 때만 동작하므로, 실물 PLC(192.168.20.2 등)는
    //    virtualDataEnabled 값과 무관하게 아래 정상 폴링 경로(runPlcPollCycle)를 100% 그대로 탑니다.
    const mockBlocked = isMockPlcTarget && !runtimeState.virtualDataEnabled;
    if (mockBlocked) {
      applyMockBlockedState();
    } else {
      await runPlcPollCycle();
    }

    const channelConfigs = getSetting("channel_configs", []);
    const bankConfigs = getSetting("bank_configs", []);
    const depletionAlarmMode = getSetting("depletion_alarm_mode", "STANDALONE");

    // [실측대기] 모의 PLC 차단이거나 실물 PLC 통신이 두절(3회 연속 실패)된 상태에서는
    //  마지막 수신값을 재사용하지 않고 압력 없는 '실측대기' 채널을 내려보냅니다.
    const measurementWaiting = mockBlocked || !runtimeState.plcConnected;

    const evaluatedChannels = measurementWaiting
      ? enrichChannelsWithPlcMeta(
          buildMockBlockedChannels(
            channelConfigs,
            mockBlocked ? "가상데이터 OFF · 실측대기" : "PLC 통신 두절 · 실측대기"
          )
        )
      : enrichChannelsWithPlcMeta(
          evaluateChannels(
            runtimeState.rawPressures,
            runtimeState.rawValves,
            channelConfigs,
            {
              emptyAlarms: runtimeState.emptyAlarms,
              supplySwitches: runtimeState.supplySwitches,
              depletionAlarmMode,
              pollIntervalSec: PLC_POLL_INTERVAL_SEC,
            }
          )
        );

    // [Fail-Safe] PLC 통신이 살아 있을 때만 자동 절체 엔진 구동 (통신 끊김 중 오절체 원천 차단)
    const evaluatedBanks = enrichBanksWithPlcMeta(
      runtimeState.plcConnected
        ? await evaluateBanksAndSwitch(
            bankConfigs,
            evaluatedChannels,
            writePlcValve,
            pushAlert,
            { rawValves: runtimeState.rawValves, depletionAlarmMode }
          )
        : bankConfigs
    );

    runtimeState.channels = evaluatedChannels;
    runtimeState.banks = evaluatedBanks;

    // 통신 두절 상태면 가짜 정상(녹색) 대신 강제 경보(DANGER) 모드로 USB 타워램프 구동
    //  (단, 모의 PLC 수신 차단 상태는 작업자가 의도적으로 끈 '실측대기' 상태이므로 경보 없이 대기 등으로 표시)
    const lampRes = mockBlocked
      ? usbTowerLamp.updateFromChannels([{ status: "SHUTOFF" }])
      : runtimeState.plcConnected
        ? usbTowerLamp.updateFromChannels(evaluatedChannels)
        : usbTowerLamp.updateFromChannels([{ status: "DANGER" }]);
    if (lampRes.changed) {
      broadcast({ type: "TOWER_LAMP_SYNC", payload: lampRes.state });
    }

    // 폴링 주기(기본 1초)마다 전 클라이언트에 실시간 브로드캐스트
    broadcast({
      type: "REALTIME_TICK",
      payload: {
        diagnostics: getNetworkDiagnostics(),
        towerLamp: lampRes.state,
        channels: evaluatedChannels,
        banks: evaluatedBanks,
      },
    });

    // [Fail-Safe] PLC 통신이 정상일 때만 약 5초(기본 1초 주기 기준 5틱)마다 실제 측정치를 SQLite + CSV에 기록 (가짜 데이터 오염 방지)
    if (runtimeState.plcConnected && pollTick % SNAPSHOT_EVERY_TICKS === 0) {
      recordChannelSnapshot(evaluatedChannels);
    }
  } finally {
    isPollCycleRunning = false;
  }
}, PLC_POLL_INTERVAL_MS);

startMaintenanceScheduler();

server.listen(BRIDGE_PORT, "0.0.0.0", () => {
  console.log("==================================================================");
  console.log(`🌐 [ACSC 중앙 브릿지 서버] HTTP REST & WebSocket 가동 완료 (Port: ${BRIDGE_PORT})`);
  console.log(`🔌 PLC 프로토콜: ${PLC_PROTOCOL} (${PLC_IP}:${runtimeState.plcPort}) · 폴링 주기: ${PLC_POLL_INTERVAL_SEC}초(${PLC_POLL_INTERVAL_MS}ms)`);
  console.log(`💾 SQLite WAL DB: ${DB_PATH}`);
  console.log("==================================================================");
});
