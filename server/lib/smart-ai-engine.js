/**
 * 파일명: server/lib/smart-ai-engine.js
 * 역할:
 *  1) 24채널 4~20mA 센서 자가 진단 (SENSOR_FAULT: 단선 <0, 한계 115% 초과, 0.5초 내 45bar 이상 급락)
 *  2) 채널별 압력 강하 속도(dP/dt) 및 실시간 잔여 소진 예상 시간 산출
 *  3) 저압(<=45 bar) -> 고압(>=90 bar, +60 bar 이상) 실린더 교체 자동 감지 및 DB 기록
 *  4) 12뱅크 Smart AI 밸브 스위칭 엔진 (0:Auto, 1:Smart AI, 2:Dual, 3:Moni) 및 STANDBY_EMPTY_WARN 감지
 */

const { db, logAudit, setSetting, CHANNEL_COUNT } = require("./db");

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

// 외부 캐비넷 5개 뱅크(A/B 밸브 비트 없음) 전용: 주 실린더 교체압력 이하 시 대기측 기준 압력 추적
const cabinetStandbyRefBar = {};
const CABINET_DROP_TRIGGER_BAR = 0.2; // 대기측 압력 0.2 bar 이상 하강 시 대기중 -> 공급중 전환 (노이즈 방지)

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
      } else if (
        idx === CHANNEL_COUNT - 1 &&
        rawBar === 0 &&
        !(depletionAlarmMode === "PLC_LINKED" && !plcEmptyAlarm)
      ) {
        // 22번 채널(마지막 채널) 4~20mA 단선 급락(0 반환) 유지 구간 (단, PLC 연동 미사용 정상 뱅크 제외)
        isSensorFault = true;
        faultReason = "4~20mA 전류 루프 단선 (0.0 bar 급락)";
      }
    }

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
    // 소진경보 판정: 단독(STANDALONE)=압력 기준(7bar/5bar 이하), PLC 연동(PLC_LINKED)=PLC 소진경보 주소 기준
    //  · 센서 미연결(음수 raw)은 0.0bar처럼 보여도 실제 압력이 아니므로 소진(교체필요) 판정에서 제외합니다.
    const isDepleted = isUnwiredSensor
      ? false
      : depletionAlarmMode === "PLC_LINKED"
      ? plcEmptyAlarm
      : calibratedBar <= minDanger;
    const isUnusedNormalInPlcMode =
      depletionAlarmMode === "PLC_LINKED" &&
      !plcEmptyAlarm &&
      calibratedBar <= minDanger;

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
    } else if (!isUnusedNormalInPlcMode && calibratedBar <= Number(cfg.warnBar || 35.0)) {
      status = "WARN";
    }

    // 잔여 소진 예상 시간(분) 계산 (현재 압력에서 dangerBar까지 남은 시간)
    const usableBar = Math.max(0, calibratedBar - minDanger);
    const effectiveRate = Math.max(0.02, prev.dropRateBarPerSec); // 최소 소모율 보정
    const remainingSec = valveState === 1 ? 0 : Math.round(usableBar / effectiveRate);
    const remainingHours = Math.floor(remainingSec / 3600);
    const remainingMinutes = Math.floor((remainingSec % 3600) / 60);

    const cleanPressure = Math.max(0, calibratedBar);

    return {
      ...cfg,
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
async function evaluateBanksAndSwitch(
  bankConfigs,
  evaluatedChannels,
  writeValveCallback,
  notifyAlertCallback,
  options = {}
) {
  let settingsChanged = false;
  const rawValves = Array.isArray(options.rawValves) ? options.rawValves : null;

  const updatedBanks = [];

  for (const bank of bankConfigs) {
    const chAObj = evaluatedChannels[bank.chA - 1];
    const chBObj = evaluatedChannels[bank.chB - 1];
    if (!chAObj || !chBObj) {
      updatedBanks.push(bank);
      continue;
    }

    const isCabinetBank = Boolean(
      bank.isExternalCabinet || chAObj.isExternalCabinet || chBObj.isExternalCabinet
    );

    let isAActive = bank.activeSide !== "B";
    if (isCabinetBank) {
      // 외부 캐비넷 5개 뱅크: PLC에 A/B 밸브·공급스위치 정보가 없으므로
      // 항상 한쪽만 공급중(0), 반대쪽은 대기중(1)으로 일관되게 표시합니다.
      const valveA = isAActive ? 0 : 1;
      const valveB = isAActive ? 1 : 0;
      chAObj.valveState = valveA;
      chBObj.valveState = valveB;
      if (rawValves) {
        rawValves[chAObj.id - 1] = valveA;
        rawValves[chBObj.id - 1] = valveB;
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
    // (단, 판넬 공급차단(supplySwitch=OFF) 상태이거나 PLC 연동 모드에서 소진경보 주소가 정상인 미사용 뱅크는 제외)
    const isUnusedNormalInPlcMode =
      primaryCh.depletionAlarmMode === "PLC_LINKED" &&
      !primaryCh.plcEmptyAlarm &&
      primaryCh.pressureBar <= switchBar;
    const isPrimaryLowWarn =
      !isPanelIsolated &&
      !primaryFault &&
      !primaryCh.isUnwiredSensor &&
      !standbyCh.isUnwiredSensor &&
      !isUnusedNormalInPlcMode &&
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
    // 외부 캐비넷 5개 뱅크는 PLC 연동/단독 무관하게 압력 하강으로 절체 감지 (미연결 -1.0 bar 채널 제외)
    else if (isCabinetBank) {
      if (bankSwitchTimers[bank.id]) {
        delete bankSwitchTimers[bank.id];
      }
      const standbyFault = standbyCh.status === "SENSOR_FAULT";
      const anyUnwired = Boolean(primaryCh.isUnwiredSensor || standbyCh.isUnwiredSensor);
      if (!anyUnwired && !primaryFault && !standbyFault && primaryCh.pressureBar <= switchBar) {
        const refBar = cabinetStandbyRefBar[bank.id];
        if (refBar === undefined || standbyCh.pressureBar > refBar) {
          cabinetStandbyRefBar[bank.id] = standbyCh.pressureBar;
        } else {
          const standbyDrop = Number((refBar - standbyCh.pressureBar).toFixed(2));
          if (standbyDrop >= CABINET_DROP_TRIGGER_BAR) {
            const oldSide = isAActive ? "A" : "B";
            const newSide = isAActive ? "B" : "A";
            isAActive = !isAActive;
            bank.activeSide = newSide;
            settingsChanged = true;

            const valveA = isAActive ? 0 : 1;
            const valveB = isAActive ? 1 : 0;
            chAObj.valveState = valveA;
            chBObj.valveState = valveB;
            if (rawValves) {
              rawValves[chAObj.id - 1] = valveA;
              rawValves[chBObj.id - 1] = valveB;
            }

            const prevPrimaryBar = primaryCh.pressureBar;
            const prevStandbyBar = standbyCh.pressureBar;
            primaryCh = isAActive ? chAObj : chBObj;
            standbyCh = isAActive ? chBObj : chAObj;
            delete cabinetStandbyRefBar[bank.id];

            const detailMsg = `[캐비넷 자동감지] ${bank.id} (${bank.gasName}) ${oldSide}→${newSide} 공급 전환 (주 ${prevPrimaryBar} bar ≤ 교체기준 ${switchBar} bar · 대기압력 ${refBar}→${prevStandbyBar} bar 하강)`;
            logAudit("SMART-AI", "CABINET_AUTO_SWITCH", bank.id, detailMsg);
            notifyAlertCallback({
              level: "INFO",
              code: "BANK_SWITCHED",
              bankId: bank.id,
              channelId: primaryCh.id,
              message: detailMsg,
            });
          }
        }
      } else {
        delete cabinetStandbyRefBar[bank.id];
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
};
