/**
 * 파일명: server/lib/smart-ai-engine.js
 * 역할:
 *  1) 24채널 4~20mA 센서 자가 진단 (SENSOR_FAULT: 단선 <0, 한계 115% 초과, 0.5초 내 45bar 이상 급락)
 *     · v2.32: 22번 채널(CH-22, 11번 뱅크 B·수소 저장소)만 0.0 bar를 무조건 단선으로 보던 특례를 제거했습니다.
 *       모든 채널이 같은 규칙을 따릅니다 — 0.0 bar는 소진(교체필요/DANGER), 단선은 음수 raw(< 0, PLC 소진비트 동반 시),
 *       115% 초과 스파이크, 45 bar 이상 급락(≤ 5 bar)일 때만 SENSOR_FAULT.
 *  2) 채널별 압력 강하 속도(dP/dt) 및 실시간 잔여 소진 예상 시간 산출
 *  3) 저압(<=45 bar) -> 고압(>=90 bar, +60 bar 이상) 실린더 교체 자동 감지 및 DB 기록
 *  4) 12뱅크 Smart AI 밸브 스위칭 엔진 (0:Auto, 1:Smart AI, 2:Dual, 3:Moni) 및 STANDBY_EMPTY_WARN 감지
 */

const { db, logAudit, setSetting, CHANNEL_COUNT } = require("./db");
const { getPlcBankMetaByUiBank } = require("./plc-address-map");

// 채널별 이전 폴링 상태 저장 (0.5초 주기 비교용, 22채널)
const prevChannelState = Array.from({ length: CHANNEL_COUNT }, () => ({
  rawBar: null,
  calibratedBar: null,
  lastValidBar: 120.0,
  dropRateBarPerSec: 0.05, // 기본 미세 소모율 (bar/sec)
  faultHoldTicks: 0,
  faultReason: null,
}));

// 뱅크별 절체 타이머 상태 저장
const bankSwitchTimers = {};

// 뱅크별 사전예고(예비 실린더 빈 통) 중복 알람 방지 상태 저장
// (bankConfigs는 매 폴링마다 DB에서 새로 파싱되므로 bank 객체가 아닌 별도 맵에 보관)
const bankWarnedStandbyEmpty = {};

// 캐비닛 제어 대상(단독 모드 11개 뱅크 전체 · PLC연동 하단 5개 외부 캐비닛 6~10번 뱅크) 전용
// 시작 뱅크(A 공급중 / B 공급중 / 찾는 중) + 0.2 bar 절체 상태 추적
//  · bank_configs는 매 폴링마다 DB에서 새로 읽으므로 추적 상태는 bank.id 키의 별도 맵에 보관합니다(DB 저장 안 함).
const cabinetTracking = {};
const CABINET_DROP_TRIGGER_BAR = 0.2; // 공급이 아닌 쪽(또는 찾는 중 양쪽) 압력이 기준 대비 0.2 bar 이상 하강 시 전환
const CABINET_STABLE_DELTA_BAR = 0.05; // 공급 측 압력이 '멈췄다'로 보는 직전 틱 대비 변화폭 상한 (±0.1 bar 센서 노이즈 흡수)
const CABINET_DEBOUNCE_TICKS = 3; // 2~3틱(1초 폴링 기준 2~3초) 연속 확인해야 확정 — 단일 틱 노이즈 오절체 방지
const CABINET_START_MODES = ["A", "B", "AUTO_FIND"];

// v2.30: 과충전·센서 한계 위험 판정/이벤트 기록 상태
//  · 과충전: 충전 기준압력(maxBar, % 분모)의 105% 초과 (150 bar → 157.5 bar 초과, 아세틸렌 25 bar → 26.25 bar 초과)
//  · 센서 한계: 뱅크별 압력센서 상한 sensorMaxBar 이상 도달 (상부 1~5번 160.0 bar · 하부 6~11번 206.7 bar)
//    ※ 상부 1~5번 뱅크(센서 상한 160.0 bar)는 과충전 기준 157.5 bar와 여유가 2.5 bar뿐입니다.
const OVERCHARGE_RATIO = 1.05;
// 채널별 직전 틱 위험 상태 (edge-triggered — 위험 상태에 새로 진입할 때만 1회 기록, 정상 복귀 시 삭제/리셋)
const pressureAlertState = {};

/** 과충전·센서 한계 상태 추적 초기화 (채널 지정 없으면 전체) */
function resetPressureAlertTracking(channelId) {
  if (channelId === undefined) {
    Object.keys(pressureAlertState).forEach((k) => delete pressureAlertState[k]);
    return;
  }
  delete pressureAlertState[channelId];
}

/** 과충전 기준 압력(bar) — maxBar의 105% (소수 둘째 자리 반올림: 150→157.5, 25→26.25) */
function getOverchargeThresholdBar(maxBar) {
  const safeMax = Number(maxBar) > 0 ? Number(maxBar) : 150.0;
  return Number((safeMax * OVERCHARGE_RATIO).toFixed(2));
}

/** 채널 0-based 인덱스(0~21) → 화면 뱅크 번호(1~11) */
function getUiBankNumberByChannelIndex(idx) {
  return Math.floor(idx / 2) + 1;
}

/** 뱅크에 저장된 시작 뱅크 값(없으면 구 버전 DB 호환: 현재 공급 측 activeSide) */
function resolveCabinetStartMode(bank) {
  const raw = bank ? bank.cabinetStartMode : null;
  if (CABINET_START_MODES.includes(raw)) return raw;
  return bank && bank.activeSide === "B" ? "B" : "A";
}

/** 캐비닛 제어 대상 추적 상태 초기화 (운영자가 시작 뱅크를 다시 선택했을 때 호출) */
function resetCabinetStartTracking(bankId) {
  if (bankId === undefined) {
    Object.keys(cabinetTracking).forEach((k) => delete cabinetTracking[k]);
    return;
  }
  delete cabinetTracking[bankId];
}

function createCabinetTracking(mode) {
  return {
    mode,
    refA: null,
    refB: null,
    prevA: null,
    prevB: null,
    dropTicksA: 0,
    dropTicksB: 0,
    stableTicksA: 0,
    stableTicksB: 0,
  };
}

/** 외부 캐비닛 압력 감지 대상 여부 — 미결선·실측대기·센서고장·점검중·사용안함 실린더는 제외 */
function isCabinetCylinderUsable(ch) {
  if (!ch) return false;
  if (ch.isUnwiredSensor) return false;
  if (ch.pressureUnavailable) return false;
  if (ch.status === "SENSOR_FAULT") return false;
  if (ch.operationStatus === "MAINTENANCE" || ch.operationStatus === "UNUSED") return false;
  return true;
}

/**
 * 24채널 데이터 평가 및 센서 자가 진단 수행
 */
function evaluateChannels(rawRegisters, valveRegisters, channelConfigs, options = {}) {
  const nowIso = new Date().toISOString().replace("T", " ").slice(0, 19);
  const yearMonth = nowIso.slice(0, 7);
  const emptyAlarms = Array.isArray(options.emptyAlarms) ? options.emptyAlarms : [];
  const supplySwitches = Array.isArray(options.supplySwitches) ? options.supplySwitches : [];
  const depletionAlarmMode =
    options.depletionAlarmMode === "PLC_LINKED" ? "PLC_LINKED" : "STANDALONE";
  const pollIntervalSec =
    Number(options.pollIntervalSec) > 0 ? Number(options.pollIntervalSec) : 1.0;

  return channelConfigs.map((cfg, idx) => {
    const rawVal = Number(rawRegisters[idx] ?? 0);
    const valveState = Number(valveRegisters[idx] ?? 0); // 0: OPEN, 1: SHUTOFF
    const rawBar = Number((rawVal / 10).toFixed(1));
    const offset = Number(cfg.calibrationOffset || 0);
    const calibratedBar = Number((rawBar + offset).toFixed(1));
    const maxBar = Number(cfg.maxBar || 150.0);
    // v2.30: 뱅크별 압력센서 측정 상한 — 하드웨어 매핑(plc-address-map) 우선, 없으면 설정값
    const bankMeta = getPlcBankMetaByUiBank(getUiBankNumberByChannelIndex(idx));
    const sensorMaxBar =
      bankMeta && Number(bankMeta.sensorMaxBar) > 0
        ? Number(bankMeta.sensorMaxBar)
        : Number(cfg.sensorMaxBar) > 0
        ? Number(cfg.sensorMaxBar)
        : getUiBankNumberByChannelIndex(idx) <= 5
        ? 160.0
        : 206.7;
    const overchargeThresholdBar = getOverchargeThresholdBar(maxBar);
    const plcEmptyAlarm = Boolean(emptyAlarms[idx]);
    const supplySwitch = supplySwitches[idx] === undefined ? true : Boolean(supplySwitches[idx]);

    const prev = prevChannelState[idx];
    let isSensorFault = false;
    let faultReason = null;

    // 4~20mA 루프 미결선(음수 raw, 예: -1.0bar) — 현장 미결선 뱅크. 소진경보 모드(단독/PLC연동)와 무관하게 동일하게 판정합니다.
    //  · PLC 소진경보 비트가 켜져 있는데 음수 raw면 단선(센서고장)으로 본다.
    const isUnwiredSensor = rawBar < 0 && !plcEmptyAlarm;

    // 밸브가 열린(0) 상태에서 센서 자가 진단 수행
    if (valveState === 0) {
      const upperLimit = Number((maxBar * 1.15).toFixed(1)); // 115% 한계 (150bar 기준 172.5bar)
      const suddenDrop =
        prev.rawBar !== null && prev.rawBar - rawBar >= 45.0 && rawBar <= 5.0;

      if (rawBar < 0 && !isUnwiredSensor) {
        isSensorFault = true;
        faultReason = "4~20mA 루프 단선 (< 0 bar)";
      } else if (calibratedBar > upperLimit || rawBar > upperLimit) {
        isSensorFault = true;
        faultReason = `측정 한계 115% 초과 스파이크 (${rawBar} bar)`;
      } else if (suddenDrop) {
        isSensorFault = true;
        faultReason = `${pollIntervalSec}초 내 급락 단선 감지 (-${(prev.rawBar - rawBar).toFixed(1)} bar)`;
      }
      // v2.32: 22번 채널 0.0 bar 전용 단선 분기는 제거했습니다. 0.0 bar는 모든 채널과 동일하게
      //        소진(교체필요/DANGER)으로 판정되며, 위의 음수 raw·115% 초과·급락일 때만 SENSOR_FAULT입니다.
    }

    // 폴트 표시 유지(chatter 방지): 실제 폴트가 난 직후 같은 0.0 bar가 이어질 때만 약 2초간 표시를 유지합니다.
    //  · 정상적인 0.0 bar 소진은 애초에 폴트를 발생시키지 않으므로(holdTicks=0) 이 분기에 걸리지 않습니다.
    //  · 유지 틱은 매 틱 감소해 최대 2초 뒤 자동 해제되므로 오래된 폴트가 계속 고정되는 일은 없습니다.
    if (isSensorFault) {
      prev.faultHoldTicks = Math.max(2, Math.round(2 / pollIntervalSec)); // 약 2초간 폴트 표시 유지로 채터링 방지
      prev.faultReason = faultReason;
    } else if (prev.faultHoldTicks > 0 && valveState === 0 && rawBar === 0) {
      isSensorFault = true;
      faultReason = prev.faultReason;
      prev.faultHoldTicks -= 1;
    } else {
      prev.faultHoldTicks = 0;
      prev.faultReason = null;
    }

    // 정상 측정치일 때 압력 강하 속도(dP/dt) 및 실린더 자동 교체 판별
    if (!isSensorFault && valveState === 0) {
      if (prev.lastValidBar !== null) {
        const delta = prev.lastValidBar - calibratedBar;
        // 폴링 간격 강하량 -> 초당 강하 속도(bar/s) 지수이동평균(EMA) 산출
        if (delta > 0 && delta < 30) {
          const instRate = delta / pollIntervalSec;
          prev.dropRateBarPerSec = Number(
            (prev.dropRateBarPerSec * 0.75 + instRate * 0.25).toFixed(3)
          );
        }

        // 실린더 교체 감지: 저압(<= 45 bar)에서 고압(>= 90 bar, 상승폭 +60 bar 이상) 상승 시
        const rise = calibratedBar - prev.lastValidBar;
        if (
          prev.lastValidBar <= 45.0 &&
          calibratedBar >= 90.0 &&
          rise >= 60.0
        ) {
          db.prepare(`
            INSERT INTO cylinder_replacements (timestamp, year_month, channel_id, gas_name, prev_pressure, new_pressure, delta_pressure)
            VALUES (?, ?, ?, ?, ?, ?, ?)
          `).run(
            nowIso,
            yearMonth,
            cfg.id,
            cfg.gasName,
            Number(prev.lastValidBar.toFixed(1)),
            calibratedBar,
            Number(rise.toFixed(1))
          );

          logAudit(
            "AUTO-DETECT",
            "CYLINDER_REPLACE",
            `CH-${String(cfg.id).padStart(2, "0")}`,
            `${cfg.gasName} 실린더 교체 자동 감지 (${prev.lastValidBar.toFixed(1)} bar → ${calibratedBar} bar, +${rise.toFixed(1)} bar)`
          );
        }
      }
      prev.lastValidBar = calibratedBar;
    }

    prev.rawBar = rawBar;
    prev.calibratedBar = calibratedBar;

    const minDanger = Number(cfg.dangerBar || 7.0);
    // 소진경보 판정 (v2.27 페일세이프)
    //  · 센서 미연결(음수 raw)은 0.0bar처럼 보여도 실제 압력이 아니므로 소진(교체필요) 판정에서 제외합니다.
    //  · 실측 압력이 교체압력 이하(7bar/아세틸렌 5bar)이면 STANDALONE/PLC_LINKED 어느 모드에서도 소진(DANGER)입니다.
    //  · PLC_LINKED에서는 PLC 소진경보 비트가 켜져 있으면 압력과 무관하게 소진으로 판정합니다(비트 OR 실측 압력).
    //    → PLC 비트 미설정·매핑 누락·가상 PLC에서 0.0 bar로 내려온 실린더가 '정상'으로 오표시되지 않습니다.
    const isDepleted = isUnwiredSensor
      ? false
      : calibratedBar <= minDanger ||
        (depletionAlarmMode === "PLC_LINKED" && plcEmptyAlarm);

    // 상태 등급 판정 (SENSOR_FAULT 최우선 분리 -> 밸브 오차단 방지)
    let status = "NORMAL";
    if (isSensorFault) {
      status = "SENSOR_FAULT";
    } else if (isUnwiredSensor) {
      // 미결선 센서: 모드와 무관하게 경보(DANGER/SENSOR_FAULT) 아님 — 화면에서는 '미연결'로 표시
      status = valveState === 1 ? "SHUTOFF" : "NORMAL";
    } else if (valveState === 1) {
      status = "SHUTOFF";
    } else if (isDepleted) {
      status = "DANGER";
    } else if (calibratedBar <= Number(cfg.warnBar || 35.0)) {
      status = "WARN";
    }

    // 잔여 소진 예상 시간(분) 계산 (현재 압력에서 dangerBar까지 남은 시간)
    const usableBar = Math.max(0, calibratedBar - minDanger);
    const effectiveRate = Math.max(0.02, prev.dropRateBarPerSec); // 최소 소모율 보정
    const remainingSec = valveState === 1 ? 0 : Math.round(usableBar / effectiveRate);
    const remainingHours = Math.floor(remainingSec / 3600);
    const remainingMinutes = Math.floor((remainingSec % 3600) / 60);

    const cleanPressure = Math.max(0, calibratedBar);

    // v2.30: 과충전(>105%) · 센서 한계(>=sensorMaxBar) 위험 판정
    //  · 미연결(음수 raw), 센서고장, 점검중·사용안함 실린더는 오탐 방지를 위해 판정에서 제외합니다.
    const opStatusRaw =
      cfg.operationStatus === "MAINTENANCE" || cfg.operationStatus === "UNUSED"
        ? cfg.operationStatus
        : "NORMAL";
    const pressureAlertEligible =
      !isUnwiredSensor && !isSensorFault && opStatusRaw === "NORMAL";
    const isOvercharge = pressureAlertEligible && calibratedBar > overchargeThresholdBar;
    const isSensorLimit = pressureAlertEligible && calibratedBar >= sensorMaxBar;
    const pressureAlert = isSensorLimit
      ? "SENSOR_LIMIT"
      : isOvercharge
      ? "OVERCHARGE"
      : null;

    return {
      ...cfg,
      sensorMaxBar,
      overchargeThresholdBar,
      isOvercharge,
      isSensorLimit,
      pressureAlert,
      rawBar,
      // 예비대기(valveState === 1) 실린더도 1차측 압력센서 잔량을 그대로 보존하여 빈 통 여부 및 기밀 상태를 실시간 감시
      pressureBar: cleanPressure,
      valveState, // 0: OPEN, 1: SHUTOFF
      status, // NORMAL | WARN | DANGER | SHUTOFF | SENSOR_FAULT
      plcEmptyAlarm,
      supplySwitch,
      depletionAlarmMode,
      isUnderRange: rawBar < 0,
      isUnwiredSensor,
      faultReason,
      dropRateBarPerSec: prev.dropRateBarPerSec,
      remainingText: isUnwiredSensor
        ? "미사용 · 센서 미연결"
        : valveState === 1
        ? isDepleted
          ? `빈 통 (${cleanPressure}b) · 교체필요`
          : `예비대기 (${cleanPressure}b · 기밀정상)`
        : isSensorFault
        ? "센서 점검 필요"
        : `약 ${remainingHours}시간 ${remainingMinutes}분 남음`,
      remainingMinutesTotal: Math.round(remainingSec / 60),
    };
  });
}

/**
 * 12뱅크 Smart AI 밸브 스위칭 엔진 (미팅 스펙 0902_0910 반영)
 * @param {Array} bankConfigs 12뱅크 설정 배열
 * @param {Array} evaluatedChannels 24채널 실시간 상태 배열
 * @param {Function} writeValveCallback (chIndex0to23, value0or1, reason) => Promise<void>
 * @param {Function} notifyAlertCallback (alertObj) => void
 */
/**
 * v2.30: 과충전(OVERCHARGE)·센서 한계(SENSOR_LIMIT) 위험 이벤트 — 상태 진입(edge-triggered) 시 1회만 기록
 *  · 매 틱(1초 폴링)마다 같은 경보가 도배되지 않도록 직전 틱 상태와 비교해 새로 진입할 때만 감사로그·알림을 냅니다.
 *  · 정상 압력으로 복귀하면 추적 상태를 삭제해 다음 진입 때 다시 경보합니다.
 *  · 채널의 isOvercharge / isSensorLimit 는 evaluateChannels()가 미연결·센서고장·점검중·사용안함을 제외하고 계산합니다.
 */
function evaluatePressureAlerts(evaluatedChannels, notifyAlertCallback) {
  if (!Array.isArray(evaluatedChannels)) return;
  for (const ch of evaluatedChannels) {
    if (!ch || ch.id === undefined) continue;
    const isOver = ch.isOvercharge === true;
    const isLimit = ch.isSensorLimit === true;
    const prev = pressureAlertState[ch.id] || { overcharge: false, sensorLimit: false };
    const chCode = `CH-${String(ch.id).padStart(2, "0")}`;
    const gasLabel = ch.gasName || ch.gasCode || "";
    const pressureText = Number(ch.pressureBar || 0).toFixed(1);

    if (isOver && !prev.overcharge) {
      const threshold =
        ch.overchargeThresholdBar !== undefined
          ? ch.overchargeThresholdBar
          : getOverchargeThresholdBar(ch.maxBar);
      const msg = `🚨 [과충전] ${chCode} ${gasLabel} 압력 ${pressureText} bar — 과충전 기준 ${threshold} bar(충전 기준압력 ${Number(ch.maxBar || 150)} bar의 105%) 초과`;
      logAudit("SMART-AI", "OVERCHARGE", chCode, msg);
      if (typeof notifyAlertCallback === "function") {
        notifyAlertCallback({
          level: "DANGER",
          code: "OVERCHARGE",
          channelId: ch.id,
          message: msg,
        });
      }
    }
    if (isLimit && !prev.sensorLimit) {
      const sensorMax = Number(ch.sensorMaxBar) > 0 ? Number(ch.sensorMaxBar) : 160.0;
      const msg = `🚨 [센서한계] ${chCode} ${gasLabel} 압력 ${pressureText} bar — 압력센서 상한 ${sensorMax} bar 이상 도달 (측정 범위 초과 위험)`;
      logAudit("SMART-AI", "SENSOR_LIMIT", chCode, msg);
      if (typeof notifyAlertCallback === "function") {
        notifyAlertCallback({
          level: "DANGER",
          code: "SENSOR_LIMIT",
          channelId: ch.id,
          message: msg,
        });
      }
    }

    if (!isOver && !isLimit) {
      // 정상 압력 복귀 → 리셋 (다음 과충전·센서한계 진입 시 다시 경보)
      delete pressureAlertState[ch.id];
    } else {
      pressureAlertState[ch.id] = { overcharge: isOver, sensorLimit: isLimit };
    }
  }
}

async function evaluateBanksAndSwitch(
  bankConfigs,
  evaluatedChannels,
  writeValveCallback,
  notifyAlertCallback,
  options = {}
) {
  let settingsChanged = false;
  const rawValves = Array.isArray(options.rawValves) ? options.rawValves : null;

  // v2.30: 과충전·센서 한계 위험 이벤트 (엣지트리거)
  evaluatePressureAlerts(evaluatedChannels, notifyAlertCallback);

  const updatedBanks = [];

  for (const bank of bankConfigs) {
    const chAObj = evaluatedChannels[bank.chA - 1];
    const chBObj = evaluatedChannels[bank.chB - 1];
    if (!chAObj || !chBObj) {
      updatedBanks.push(bank);
      continue;
    }

    // v2.29: 적용 범위 단일 규칙 — 단독(STANDALONE) 모드에서는 11개 뱅크 전체,
    //        PLC연동(PLC_LINKED) 모드에서는 하단 5개 외부 캐비닛(6~10번 뱅크, isExternalCabinet)만
    //        시작 뱅크(cabinetStartMode) + 0.2 bar 절체 + 운영상태 제외 규칙을 적용합니다.
    //        PLC연동의 상부 6개 뱅크(1~5·11번)는 기존처럼 실제 PLC 밸브·공급스위치 신호를 따릅니다.
    const isExternalCabinetBank = Boolean(
      bank.isExternalCabinet || chAObj.isExternalCabinet || chBObj.isExternalCabinet
    );
    const depletionAlarmMode =
      options.depletionAlarmMode === "PLC_LINKED" || options.depletionAlarmMode === "STANDALONE"
        ? options.depletionAlarmMode
        : chAObj.depletionAlarmMode === "PLC_LINKED" || chBObj.depletionAlarmMode === "PLC_LINKED"
        ? "PLC_LINKED"
        : "STANDALONE";
    const isCabinetBank = depletionAlarmMode === "STANDALONE" || isExternalCabinetBank;

    let isAActive = bank.activeSide !== "B";
    if (isCabinetBank) {
      // 캐비닛 제어 대상(단독 모드 11개 뱅크 전체 · PLC연동 하단 5개 외부 캐비닛):
      //  · 항상 한쪽만 공급중(0), 반대쪽은 대기중(1)으로 일관되게 표시합니다.
      //  · 시작 뱅크(A 공급중 / B 공급중 / 찾는 중)와 0.2 bar 절체 판정도 여기서 함께 수행합니다.(v2.28)
      if (bankSwitchTimers[bank.id]) {
        delete bankSwitchTimers[bank.id];
      }
      const debounceTicks = Math.max(1, Number(options.cabinetDebounceTicks) || CABINET_DEBOUNCE_TICKS);
      const cabinetSwitchBar = Number(bank.switchPressureBar ?? 7.0);
      const configuredMode = resolveCabinetStartMode(bank);
      let tracking = cabinetTracking[bank.id];
      if (!tracking || tracking.mode !== configuredMode) {
        tracking = createCabinetTracking(configuredMode);
        cabinetTracking[bank.id] = tracking;
      }

      const usableA = isCabinetCylinderUsable(chAObj);
      const usableB = isCabinetCylinderUsable(chBObj);

      // 공급 측을 적용하고 A/B 밸브 상태(0: 공급중, 1: 대기중)를 맞춥니다.
      const setSide = (side) => {
        isAActive = side === "A";
        chAObj.valveState = isAActive ? 0 : 1;
        chBObj.valveState = isAActive ? 1 : 0;
        if (rawValves) {
          rawValves[chAObj.id - 1] = chAObj.valveState;
          rawValves[chBObj.id - 1] = chBObj.valveState;
        }
      };

      if (!usableA && !usableB) {
        // 양쪽 모두 점검중·사용안함·센서고장·미결선 → 절체 판정 없이 현재 공급 측 표시만 유지
        setSide(isAActive ? "A" : "B");
      } else if (usableA !== usableB) {
        // 한쪽만 감시 가능(다른 쪽은 점검중·사용안함·센서고장·미결선) → 감시 가능한 실린더가 공급 측
        const onlySide = usableA ? "A" : "B";
        const oldSide = isAActive ? "A" : "B";
        setSide(onlySide);
        let changed = false;
        if (bank.activeSide !== onlySide) {
          bank.activeSide = onlySide;
          changed = true;
        }
        if (bank.cabinetStartMode !== onlySide) {
          // 찾는 중이거나 반대쪽으로 지정돼 있었어도 감시 가능한 쪽을 공급중으로 확정
          bank.cabinetStartMode = onlySide;
          changed = true;
        }
        if (changed) settingsChanged = true;
        if (oldSide !== onlySide) {
          const detailMsg = `[캐비넷 공급측 자동 보정] ${bank.id} (${bank.gasName}) ${oldSide}→${onlySide} 공급 전환 — 반대쪽 실린더가 점검중·사용안함·미결선 상태`;
          logAudit("SMART-AI", "CABINET_AUTO_SWITCH", bank.id, detailMsg);
          notifyAlertCallback({
            level: "INFO",
            code: "BANK_SWITCHED",
            bankId: bank.id,
            channelId: (usableA ? chAObj : chBObj).id,
            message: detailMsg,
          });
        }
        cabinetTracking[bank.id] = createCabinetTracking(onlySide);
      } else {
        // 양쪽 모두 감시 가능 — 시작 뱅크별 0.2 bar 절체 상태 머신
        const mode = configuredMode;
        if (mode === "A" || mode === "B") {
          if ((isAActive ? "A" : "B") !== mode) {
            // 운영자가 시작 뱅크를 명시적으로 선택(또는 이전 저장값과 불일치) → 즉시 그 측을 공급 측으로
            setSide(mode);
            bank.activeSide = mode;
            settingsChanged = true;
          }
        }

        const pA = Number(chAObj.pressureBar || 0);
        const pB = Number(chBObj.pressureBar || 0);
        // 1) 기준압(고점) — A/B 각각 독립적으로 지금까지의 최고 압력을 추적
        if (tracking.refA === null || pA > tracking.refA) tracking.refA = pA;
        if (tracking.refB === null || pB > tracking.refB) tracking.refB = pB;
        const dropA = Number((tracking.refA - pA).toFixed(2));
        const dropB = Number((tracking.refB - pB).toFixed(2));
        // 2) 기준압 대비 0.2 bar 이상 하강이 연속된 틱 카운터
        tracking.dropTicksA = dropA >= CABINET_DROP_TRIGGER_BAR ? tracking.dropTicksA + 1 : 0;
        tracking.dropTicksB = dropB >= CABINET_DROP_TRIGGER_BAR ? tracking.dropTicksB + 1 : 0;
        // 3) 직전 틱 대비 변화폭 |Δ| <= 0.05 bar → '압력이 멈췄다' 연속 틱 카운터
        tracking.stableTicksA =
          tracking.prevA !== null && Math.abs(tracking.prevA - pA) <= CABINET_STABLE_DELTA_BAR
            ? tracking.stableTicksA + 1
            : 0;
        tracking.stableTicksB =
          tracking.prevB !== null && Math.abs(tracking.prevB - pB) <= CABINET_STABLE_DELTA_BAR
            ? tracking.stableTicksB + 1
            : 0;
        tracking.prevA = pA;
        tracking.prevB = pB;

        const aDropping = tracking.dropTicksA >= debounceTicks;
        const bDropping = tracking.dropTicksB >= debounceTicks;
        const aStable = tracking.stableTicksA >= debounceTicks;
        const bStable = tracking.stableTicksB >= debounceTicks;

        const doSwitch = (newSide, reason) => {
          const oldSide = isAActive ? "A" : "B";
          setSide(newSide);
          bank.activeSide = newSide;
          bank.cabinetStartMode = newSide;
          settingsChanged = true;
          cabinetTracking[bank.id] = createCabinetTracking(newSide); // 새 공급 측 기준으로 추적 재시작
          const newPrimary = newSide === "A" ? chAObj : chBObj;
          const detailMsg = `[캐비넷 자동감지] ${bank.id} (${bank.gasName}) ${oldSide}→${newSide} 공급 전환 (${reason})`;
          logAudit("SMART-AI", "CABINET_AUTO_SWITCH", bank.id, detailMsg);
          notifyAlertCallback({
            level: "INFO",
            code: "BANK_SWITCHED",
            bankId: bank.id,
            channelId: newPrimary.id,
            message: detailMsg,
          });
        };

        if (mode === "AUTO_FIND") {
          // 찾는 중: 고점 대비 먼저 0.2 bar 이상 하강한 쪽을 공급중으로 확정 (동시면 하강폭이 큰 쪽)
          if (aDropping || bDropping) {
            const winner = aDropping && bDropping ? (dropA >= dropB ? "A" : "B") : aDropping ? "A" : "B";
            const oldSide = isAActive ? "A" : "B";
            setSide(winner);
            bank.activeSide = winner;
            bank.cabinetStartMode = winner;
            settingsChanged = true;
            cabinetTracking[bank.id] = createCabinetTracking(winner);
            const newPrimary = winner === "A" ? chAObj : chBObj;
            const detailMsg = `[캐비넷 시작뱅크 확정] ${bank.id} (${bank.gasName}) 찾는 중 → ${winner} 공급중 (기준압 대비 A -${dropA} bar · B -${dropB} bar, ${debounceTicks}틱 연속 확인 · 이전 표시 ${oldSide})`;
            logAudit("SMART-AI", "CABINET_START_FOUND", bank.id, detailMsg);
            notifyAlertCallback({
              level: "INFO",
              code: "CABINET_START_FOUND",
              bankId: bank.id,
              channelId: newPrimary.id,
              message: detailMsg,
            });
          }
        } else if (mode === "A") {
          // A 공급중: A 압력이 멈추고(또는 A <= 교체기준 응급 폴백) B가 0.2 bar 이상 하강 → B 공급중으로 절체
          const emergency = pA <= cabinetSwitchBar && bDropping;
          if (bDropping && (aStable || emergency)) {
            doSwitch(
              "B",
              aStable
                ? `A 공급측 정지(${tracking.stableTicksA}틱) + B 기준압 대비 -${dropB} bar 하강`
                : `A ${pA} bar ≤ 교체기준 ${cabinetSwitchBar} bar + B 기준압 대비 -${dropB} bar 하강`
            );
          }
        } else if (mode === "B") {
          // B 공급중: B 압력이 멈추고(또는 B <= 교체기준 응급 폴백) A가 0.2 bar 이상 하강 → A 공급중으로 절체
          const emergency = pB <= cabinetSwitchBar && aDropping;
          if (aDropping && (bStable || emergency)) {
            doSwitch(
              "A",
              bStable
                ? `B 공급측 정지(${tracking.stableTicksB}틱) + A 기준압 대비 -${dropA} bar 하강`
                : `B ${pB} bar ≤ 교체기준 ${cabinetSwitchBar} bar + A 기준압 대비 -${dropA} bar 하강`
            );
          }
        }
        // 절체 후에도 공급 측 밸브 상태(0: 공급중, 1: 대기중)를 현재 공급 측으로 일관되게 표시
        setSide(isAActive ? "A" : "B");
      }
    } else {
      // 실제 PLC 밸브 상태(0=OPEN, 1=SHUTOFF)와 DB activeSide 불일치 시 실제 공급중인 쪽으로 자동 보정
      // (모의 PLC 재시작·수동 밸브 전환·타이밍 경합으로 DB activeSide가 어긋나면 0% 공급중 고착 발생 방지)
      const aOpen = chAObj.valveState === 0;
      const bOpen = chBObj.valveState === 0;
      if (aOpen && !bOpen && !isAActive) {
        isAActive = true;
        bank.activeSide = "A";
        settingsChanged = true;
      } else if (bOpen && !aOpen && isAActive) {
        isAActive = false;
        bank.activeSide = "B";
        settingsChanged = true;
      }
    }
    let primaryCh = isAActive ? chAObj : chBObj;
    let standbyCh = isAActive ? chBObj : chAObj;

    // 1. 주 공급 실린더 압력 강하 속도(dP/dt) 기반 최적 지연시간 computedAiN 산출
    // 범위: 0.5초 ~ (runTimeSec - 0.5초), 0.1초 단위
    const rt = Math.min(6.0, Math.max(4.0, Number(bank.runTimeSec || 5.0)));
    const maxAiN = Number((rt - 0.5).toFixed(1));
    const minAiN = 0.5;
    // 강하 속도가 빠를수록 지연시간 N을 짧게 산출
    const dropRate = Number(primaryCh.dropRateBarPerSec || 0.05);
    const rawAiN = rt - 0.5 - Math.min(rt - 1.2, dropRate * 1.4);
    const computedAiN = Number(
      Math.max(minAiN, Math.min(maxAiN, rawAiN)).toFixed(1)
    );
    bank.computedAiN = computedAiN;

    const switchBar = Number(bank.switchPressureBar ?? 7.0);
    const hysteresisBar = Number(bank.hysteresisBar ?? 2.0);
    const standbyReadyMinBar = switchBar + hysteresisBar; // 교체압력 + Hysteresis
    const warnBar = Number(bank.warnPressureBar ?? 35.0);

    // 센서 고장(SENSOR_FAULT)인 경우에는 밸브 오차단 및 오절체 방지!
    const primaryFault = primaryCh.status === "SENSOR_FAULT";
    const standbyReady =
      standbyCh.status !== "SENSOR_FAULT" &&
      !standbyCh.isUnwiredSensor &&
      standbyCh.pressureBar >= standbyReadyMinBar;

    const isPanelIsolated =
      !isCabinetBank && chAObj.supplySwitch === false && chBObj.supplySwitch === false;

    // 2. 사전 예고 알람 감지 (STANDBY_EMPTY_WARN):
    // 주 실린더 잔량이 주의 기준 이하인데 예비(Standby) 실린더마저 비어 있으면 경보 발생
    // (단, 판넬 공급차단(supplySwitch=OFF) 상태이거나 미결선(음수 raw) 센서 채널은 제외)
    //  · v2.27 페일세이프: PLC연동 모드에서 '소진비트 OFF + 저압 = 미사용 정상'으로 예고 경보를 숨기지 않습니다.
    //  · v2.28: 외부 캐비닛의 점검중·사용안함 실린더는 교체/예고 알람 대상에서 제외합니다.
    //  · v2.29: 단독 모드에서는 11개 뱅크 전체에 동일 규칙을 적용합니다.
    const standbyOutOfService =
      isCabinetBank && (standbyCh.operationStatus === "MAINTENANCE" || standbyCh.operationStatus === "UNUSED");
    const isPrimaryLowWarn =
      !isPanelIsolated &&
      !primaryFault &&
      !standbyOutOfService &&
      !primaryCh.isUnwiredSensor &&
      !standbyCh.isUnwiredSensor &&
      primaryCh.pressureBar <= warnBar;
    const standbyEmptyWarn = isPrimaryLowWarn && !standbyReady;

    if (standbyEmptyWarn && !bankWarnedStandbyEmpty[bank.id]) {
      bankWarnedStandbyEmpty[bank.id] = true;
      notifyAlertCallback({
        level: "WARN",
        code: "STANDBY_EMPTY_WARN",
        bankId: bank.id,
        channelId: standbyCh.id,
        message: `[사전예고] ${bank.id} (${bank.gasName}) 주 실린더 잔량 주의(${primaryCh.pressureBar} bar) 상태이나 예비(${standbyCh.side}) 실린더가 비어 있습니다! (${standbyCh.pressureBar} bar < 기준 ${standbyReadyMinBar} bar)`,
      });
    } else if (!standbyEmptyWarn) {
      bankWarnedStandbyEmpty[bank.id] = false;
    }

    // 3. 운전 모드별 밸브 제어
    // 판넬 물리 공급스위치 OFF(예: O2(N5) M001A=0) 상태에서는 오조작·오절체 방지를 위해 자동 밸브 제어 중단
    if (isPanelIsolated) {
      if (bankSwitchTimers[bank.id]) {
        delete bankSwitchTimers[bank.id];
      }
    }
    // 캐비닛 제어 대상(단독 모드 11개 뱅크 전체 · PLC연동 하단 5개 외부 캐비닛)은 위(밸브 표시 단계)에서 시작 뱅크·0.2 bar 절체 판정까지 끝냈습니다.
    else if (isCabinetBank) {
      if (bankSwitchTimers[bank.id]) {
        delete bankSwitchTimers[bank.id];
      }
    }
    // mode === 2 (Dual 모드): A/B 양쪽 밸브 동시 Open
    else if (Number(bank.mode) === 2) {
      if (chAObj.valveState !== 0) {
        await writeValveCallback(chAObj.id - 1, 0, `${bank.id} Dual 모드 동시 개방`);
      }
      if (chBObj.valveState !== 0) {
        await writeValveCallback(chBObj.id - 1, 0, `${bank.id} Dual 모드 동시 개방`);
      }
    }
    // mode === 3 (Moni 모드): 모니터링 전용 (제어 안 함)
    else if (Number(bank.mode) === 3) {
      if (bankSwitchTimers[bank.id]) {
        delete bankSwitchTimers[bank.id];
      }
    }
    // mode === 0 (Auto 모드) 또는 mode === 1 (Smart AI 모드)
    else if (Number(bank.mode) === 0 || Number(bank.mode) === 1) {
      const needSwitch =
        !primaryFault &&
        !primaryCh.isUnwiredSensor &&
        primaryCh.pressureBar <= switchBar &&
        standbyReady;

      if (needSwitch) {
        const delaySec =
          Number(bank.mode) === 0
            ? Number(bank.mxFixedSec || 2.5)
            : computedAiN;

        if (!bankSwitchTimers[bank.id]) {
          bankSwitchTimers[bank.id] = {
            startedAt: Date.now(),
            delayMs: delaySec * 1000,
            targetSide: isAActive ? "B" : "A",
          };
        } else {
          const elapsed = Date.now() - bankSwitchTimers[bank.id].startedAt;
          if (elapsed >= bankSwitchTimers[bank.id].delayMs) {
            // Make-Before-Break: 예비 밸브 먼저 Open(0) -> 350ms 오버랩 유지 -> 기존 주 밸브 Shutoff(1) 자동 실행
            const modeLabel = Number(bank.mode) === 1 ? `Smart AI (N=${computedAiN}s)` : `Auto (MX=${delaySec}s)`;
            await writeValveCallback(
              standbyCh.id - 1,
              0,
              `${bank.id} ${modeLabel} 예비(${standbyCh.side}) 밸브 먼저 OPEN`
            );
            await new Promise((r) => setTimeout(r, 350));
            await writeValveCallback(
              primaryCh.id - 1,
              1,
              `${bank.id} ${modeLabel} 주(${primaryCh.side}) 밸브 안전 SHUTOFF`
            );

            const oldSide = bank.activeSide;
            const newSide = isAActive ? "B" : "A";
            bank.activeSide = newSide;
            settingsChanged = true;
            delete bankSwitchTimers[bank.id];

            const detailMsg = `${bank.id} (${bank.gasName}) ${oldSide}→${newSide} 자동 절체 완료 [${modeLabel}, 절체압력 ${primaryCh.pressureBar} bar, 예비압력 ${standbyCh.pressureBar} bar]`;
            logAudit("SMART-AI", "AUTO_SWITCH", bank.id, detailMsg);
            notifyAlertCallback({
              level: "INFO",
              code: "BANK_SWITCHED",
              bankId: bank.id,
              channelId: standbyCh.id,
              message: detailMsg,
            });
          }
        }
      } else {
        delete bankSwitchTimers[bank.id];
      }
    }

    updatedBanks.push({
      ...bank,
      standbyEmptyWarn,
      standbyReady,
      switchingRemainingSec: bankSwitchTimers[bank.id]
        ? Number(
            Math.max(
              0,
              (bankSwitchTimers[bank.id].delayMs -
                (Date.now() - bankSwitchTimers[bank.id].startedAt)) /
                1000
            ).toFixed(1)
          )
        : null,
    });
  }

  if (settingsChanged) {
    // 영구 설정에는 런타임 상태 필드를 제외하고 저장
    const cleanBanks = updatedBanks.map(
      ({ standbyEmptyWarn, standbyReady, switchingRemainingSec, _warnedStandbyEmpty, ...rest }) => rest
    );
    setSetting("bank_configs", cleanBanks);
  }

  return updatedBanks;
}

module.exports = {
  evaluateChannels,
  evaluateBanksAndSwitch,
  resetCabinetStartTracking,
  resetPressureAlertTracking,
  getOverchargeThresholdBar,
  OVERCHARGE_RATIO,
  CABINET_DROP_TRIGGER_BAR,
  CABINET_STABLE_DELTA_BAR,
  CABINET_DEBOUNCE_TICKS,
};
