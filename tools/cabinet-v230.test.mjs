#!/usr/bin/env node
/**
 * 파일명: tools/cabinet-v230.test.mjs
 * 역할: v2.30 회귀 테스트 — 대기 실린더 배지 순서(압력 위 · % 아래) · 숫자 % 100% 상한 해제 ·
 *       뱅크별 sensorMaxBar(1~5번 160.0 / 6~11번 206.7) · 과충전(>105%)/센서 한계(>=sensorMaxBar)
 *       경고 판정 · 서버 이벤트(OVERCHARGE / SENSOR_LIMIT) edge-trigger 기록과 복귀 리셋
 *
 *   실행: node tools/cabinet-v230.test.mjs   (저장소 루트에서, better-sqlite3 불필요 — db 모듈은 스텁 처리)
 *
 *   1) getPressurePercent: 100% 상한 해제(157.5/150→105, 160/150→107, 165/150→110), 음수 → 0%
 *      그래픽 전용 clampPercent/getPressureGraphicPercent → 0~100
 *   2) sensorMaxBar 매핑: plc-address-map(1~5번 160.0 / 6~11번 206.7), types 헬퍼, mockPreset, db, 브릿지
 *   3) 과충전 임계: 150 bar → 157.5 아님 / 157.6 과충전, 25 bar(아세틸렌) → 26.25 아님 / 26.3 과충전
 *   4) 센서 한계 임계: 160.0 이상(상부) / 206.7 이상(하부) → 센서한계
 *   5) 오탐 방지: 미연결·실측불가·점검중·사용안함·센서고장은 판정 제외(클라이언트·서버 공통)
 *   6) 서버 이벤트 edge-trigger: 상태 진입 1회만 기록(도배 방지), 정상 복귀 후 재진입 시 재경보
 *   7) 배지 배치: 대기중은 위줄 현재 압력 · 아래줄 {pct}%, 그 외 단일 줄 유지 + 빨간 경고 태그
 *   8) 소스 회귀: 버전 스탬프 v2.30 · 그래픽 클램프 · 배지 순서 · 이벤트 배선
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import Module from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const outDir = mkdtempSync(path.join(tmpdir(), "cabinet-v230-test-"));

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`  ✗ ${name}\n      ${err.message}`);
  }
}
const readSrc = (...parts) => readFileSync(path.join(root, ...parts), "utf8");
const require = createRequire(import.meta.url);

// ── 서버 모듈: smart-ai-engine.js (db 모듈은 스텁 처리) ─────────────────────
const enginePath = path.join(root, "server", "lib", "smart-ai-engine.js");
const auditLog = [];
const settingsLog = [];
const fakeDb = {
  db: { prepare: () => ({ run: () => ({}) }) },
  logAudit: (actor, action, target, detail) => auditLog.push({ actor, action, target, detail }),
  setSetting: (key, value) => settingsLog.push({ key, value }),
  CHANNEL_COUNT: 22,
};
const origLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === "./db" && parent && parent.filename === enginePath) return fakeDb;
  return origLoad.apply(this, arguments);
};
let engine;
try {
  engine = require(enginePath);
} finally {
  Module._load = origLoad;
}
const {
  evaluateChannels,
  evaluateBanksAndSwitch,
  resetPressureAlertTracking,
  getOverchargeThresholdBar,
  OVERCHARGE_RATIO,
} = engine;

const addressMap = require(path.join(root, "server", "lib", "plc-address-map.js"));

try {
  execFileSync(
    process.execPath,
    [
      path.join(root, "node_modules", "typescript", "bin", "tsc"),
      path.join(root, "src", "components", "dashboard", "types.ts"),
      "--outDir",
      outDir,
      "--module",
      "commonjs",
      "--target",
      "es2020",
      "--skipLibCheck",
    ],
    { stdio: "pipe" }
  );

  const types = require(path.join(outDir, "types.js"));
  const {
    getPressurePercent,
    clampPercent,
    getPressureGraphicPercent,
    getOverchargeThresholdBar: clientOverchargeThreshold,
    getCylinderPressureAlert,
    getCylinderBadgeLayout,
    getSensorMaxBarByBankNumber,
    getChannelSensorMaxBar,
    getStandbyPressureBadgeText,
    APP_UPDATE_STAMP,
    OVERCHARGE_RATIO: CLIENT_OVERCHARGE_RATIO,
    SENSOR_MAX_BAR_TOP_BANKS,
    SENSOR_MAX_BAR_BOTTOM_BANKS,
  } = types;

  // ═══════════════════════════════════════════════════════════════════════
  console.log("1) 숫자 % 100% 상한 해제 · 그래픽 클램프 0~100");
  // ═══════════════════════════════════════════════════════════════════════
  check("getPressurePercent: 157.5/150 → 105 · 160/150 → 107 · 165/150 → 110", () => {
    assert.strictEqual(getPressurePercent(157.5, 150), 105);
    assert.strictEqual(getPressurePercent(160, 150), 107);
    assert.strictEqual(getPressurePercent(165, 150), 110);
  });
  check("getPressurePercent: 100% 이하 기존 동작 유지(0 → 0, 75/150 → 50, 150/150 → 100)", () => {
    assert.strictEqual(getPressurePercent(0, 150), 0);
    assert.strictEqual(getPressurePercent(75, 150), 50);
    assert.strictEqual(getPressurePercent(150, 150), 100);
    assert.strictEqual(getPressurePercent(50, 150), 33);
  });
  check("getPressurePercent: 음수 압력(단선·미연결 raw) → 0%", () => {
    assert.strictEqual(getPressurePercent(-1, 150), 0);
    assert.strictEqual(getPressurePercent(-250, 25), 0);
  });
  check("그래픽 전용 clampPercent: 105 → 100 · 110 → 100 · -5 → 0 · NaN → 0", () => {
    assert.strictEqual(clampPercent(105), 100);
    assert.strictEqual(clampPercent(110), 100);
    assert.strictEqual(clampPercent(-5), 0);
    assert.strictEqual(clampPercent(Number.NaN), 0);
    assert.strictEqual(clampPercent(57), 57);
  });
  check("getPressureGraphicPercent: 160/150 → 100(클램프) · 75/150 → 50", () => {
    assert.strictEqual(getPressureGraphicPercent(160, 150), 100);
    assert.strictEqual(getPressureGraphicPercent(165, 150), 100);
    assert.strictEqual(getPressureGraphicPercent(75, 150), 50);
    assert.strictEqual(getPressureGraphicPercent(-3, 150), 0);
  });
  check("types.ts getPressurePercent 소스에 Math.min(100, ...) 상한이 제거됨", () => {
    const src = readSrc("src", "components", "dashboard", "types.ts");
    const fnBody = src.slice(src.indexOf("export function getPressurePercent"), src.indexOf("export function clampPercent"));
    assert.ok(fnBody.includes("Math.max(0, (safeBar / safeMax) * 100)"));
    assert.strictEqual(fnBody.includes("Math.min(100"), false);
  });

  // ═══════════════════════════════════════════════════════════════════════
  console.log("2) 뱅크별 sensorMaxBar 분리 저장 (1~5번 160.0 · 6~11번 206.7)");
  // ═══════════════════════════════════════════════════════════════════════
  check("plc-address-map: PLC_BANK_MAP uiBankNumber 1~5 → 160.0 · 6~11 → 206.7", () => {
    assert.strictEqual(addressMap.PLC_BANK_MAP.length, 11);
    for (const bank of addressMap.PLC_BANK_MAP) {
      const expected = bank.uiBankNumber >= 1 && bank.uiBankNumber <= 5 ? 160.0 : 206.7;
      assert.strictEqual(
        bank.sensorMaxBar,
        expected,
        `uiBankNumber ${bank.uiBankNumber} (${bank.gasCode}) sensorMaxBar=${bank.sensorMaxBar}`
      );
    }
  });
  check("plc-address-map: 화면 1~5번(N2 N5/N35·HE·AR·O2) 160.0 · 6~11번(외부 캐비닛 5 + H2 저장소) 206.7", () => {
    const uiByNumber = new Map(addressMap.PLC_BANK_MAP.map((b) => [b.uiBankNumber, b]));
    for (const n of [1, 2, 3, 4, 5]) {
      assert.strictEqual(uiByNumber.get(n).sensorMaxBar, 160.0, `uiBank ${n}`);
    }
    for (const n of [6, 7, 8, 9, 10, 11]) {
      assert.strictEqual(uiByNumber.get(n).sensorMaxBar, 206.7, `uiBank ${n}`);
    }
    assert.strictEqual(addressMap.getPlcBankMetaByUiBank(11).gasCode, "H2(저장소)");
    assert.strictEqual(addressMap.getPlcBankMetaByUiBank(11).sensorMaxBar, 206.7);
  });
  check("plc-address-map: UI_CHANNEL_MAP 22채널 모두 sensorMaxBar 보유 (CH-01~10 160.0 / CH-11~22 206.7)", () => {
    assert.strictEqual(addressMap.UI_CHANNEL_MAP.length, 22);
    addressMap.UI_CHANNEL_MAP.forEach((m, idx) => {
      const expected = idx < 10 ? 160.0 : 206.7;
      assert.strictEqual(m.sensorMaxBar, expected, `idx ${idx}`);
    });
  });
  check("types: getSensorMaxBarByBankNumber(1~5)=160.0 · (6~11)=206.7 · 상수값 일치", () => {
    assert.strictEqual(SENSOR_MAX_BAR_TOP_BANKS, 160.0);
    assert.strictEqual(SENSOR_MAX_BAR_BOTTOM_BANKS, 206.7);
    for (const n of [1, 2, 3, 4, 5]) assert.strictEqual(getSensorMaxBarByBankNumber(n), 160.0);
    for (const n of [6, 7, 8, 9, 10, 11]) assert.strictEqual(getSensorMaxBarByBankNumber(n), 206.7);
  });
  check("types: getChannelSensorMaxBar — 저장값 우선, 없으면 bankId/채널 id로 1~5번 160.0 · 6~11번 206.7", () => {
    assert.strictEqual(getChannelSensorMaxBar({ bankId: "BANK-01", id: 1 }), 160.0);
    assert.strictEqual(getChannelSensorMaxBar({ bankId: "BANK-05", id: 10 }), 160.0);
    assert.strictEqual(getChannelSensorMaxBar({ bankId: "BANK-06", id: 11 }), 206.7);
    assert.strictEqual(getChannelSensorMaxBar({ bankId: "BANK-11", id: 22 }), 206.7);
    // bankId 없이 채널 id만 있어도 계산
    assert.strictEqual(getChannelSensorMaxBar({ id: 2 }), 160.0);
    assert.strictEqual(getChannelSensorMaxBar({ id: 12 }), 206.7);
    // 채널에 저장된 값이 있으면 그 값 사용
    assert.strictEqual(getChannelSensorMaxBar({ bankId: "BANK-01", id: 1, sensorMaxBar: 175.0 }), 175.0);
  });
  check("mockPreset.ts: INITIAL_CHANNELS 에 sensorMaxBar 저장 (1~5번 160.0 / 6~11번 206.7)", () => {
    const src = readSrc("src", "components", "dashboard", "mockPreset.ts");
    assert.ok(src.includes("const sensorMaxBar = bankIdx >= 0 && bankIdx <= 4 ? 160.0 : 206.7;"));
    assert.ok(src.includes("    sensorMaxBar,\n"));
  });
  check("server/lib/db.js: 기본 채널 설정에 sensorMaxBar + 기존 DB 백필 마이그레이션", () => {
    const src = readSrc("server", "lib", "db.js");
    assert.ok(src.includes("sensorMaxBar: bankIdx >= 0 && bankIdx <= 4 ? 160.0 : 206.7,"));
    assert.ok(src.includes("const expected = idx < 10 ? 160.0 : 206.7;"));
    assert.ok(src.includes('upsertSettingStmt.run("channel_configs", JSON.stringify(patched));'));
  });
  check("plc-ws-bridge.js: enrichChannelsWithPlcMeta 가 어드레스맵 sensorMaxBar 를 채널 상태에 전달", () => {
    const bridgeSrc = readSrc("server", "plc-ws-bridge.js");
    assert.ok(bridgeSrc.includes("sensorMaxBar:\n        meta && Number(meta.sensorMaxBar) > 0"));
    assert.ok(bridgeSrc.includes("Number(meta.sensorMaxBar)"));
  });
  check("smart-ai-engine.js evaluateChannels: 채널 결과에 sensorMaxBar·isOvercharge·isSensorLimit 포함", () => {
    const engineSrc = readSrc("server", "lib", "smart-ai-engine.js");
    assert.ok(engineSrc.includes("const bankMeta = getPlcBankMetaByUiBank(getUiBankNumberByChannelIndex(idx));"));
    assert.ok(engineSrc.includes("sensorMaxBar,"));
    assert.ok(engineSrc.includes("isOvercharge,"));
    assert.ok(engineSrc.includes("isSensorLimit,"));
  });

  // ═══════════════════════════════════════════════════════════════════════
  console.log("3) 과충전 임계 (>105%) — 150 bar 157.5 아님 / 157.6 과충전 · 25 bar 26.25 아님 / 26.3 과충전");
  // ═══════════════════════════════════════════════════════════════════════
  const mkCh = (over = {}) => ({
    valveState: 1,
    status: "SHUTOFF",
    pressureBar: 100.0,
    maxBar: 150.0,
    dangerBar: 7.0,
    warnBar: 35.0,
    plcEmptyAlarm: false,
    operationStatus: "NORMAL",
    isExternalCabinet: false,
    pressureUnavailable: false,
    isUnwiredSensor: false,
    bankId: "BANK-01",
    id: 1,
    ...over,
  });

  check("임계 계산: OVERCHARGE_RATIO=1.05 · 150 → 157.5 · 25 → 26.25 (서버·클라이언트 동일)", () => {
    assert.strictEqual(OVERCHARGE_RATIO, 1.05);
    assert.strictEqual(CLIENT_OVERCHARGE_RATIO, 1.05);
    assert.strictEqual(getOverchargeThresholdBar(150), 157.5);
    assert.strictEqual(getOverchargeThresholdBar(25), 26.25);
    assert.strictEqual(clientOverchargeThreshold(150), 157.5);
    assert.strictEqual(clientOverchargeThreshold(25), 26.25);
  });
  check("150 bar 기준: 157.5 → 과충전 아님 · 157.6 → 과충전", () => {
    const at = getCylinderPressureAlert(mkCh({ pressureBar: 157.5 }));
    assert.strictEqual(at.overcharge, false);
    assert.strictEqual(at.label, null);
    const over = getCylinderPressureAlert(mkCh({ pressureBar: 157.6 }));
    assert.strictEqual(over.overcharge, true);
    assert.strictEqual(over.kind, "OVERCHARGE");
    assert.strictEqual(over.label, "과충전");
    assert.strictEqual(over.sensorLimit, false);
  });
  check("25 bar 아세틸렌(10번 뱅크): 26.25 → 과충전 아님 · 26.3 → 과충전(센서한계 아님)", () => {
    const acetylene = { maxBar: 25.0, dangerBar: 5.0, warnBar: 8.0, bankId: "BANK-10", id: 19 };
    const at = getCylinderPressureAlert(mkCh({ ...acetylene, pressureBar: 26.25 }));
    assert.strictEqual(at.overcharge, false);
    assert.strictEqual(at.label, null);
    const over = getCylinderPressureAlert(mkCh({ ...acetylene, pressureBar: 26.3 }));
    assert.strictEqual(over.overcharge, true);
    assert.strictEqual(over.sensorLimit, false);
    assert.strictEqual(over.label, "과충전");
  });
  check("서버 evaluateChannels: 150 bar 뱅크 raw 1575(157.5) 과충전 아님 · raw 1576(157.6) 과충전", () => {
    const cfg = Array.from({ length: 22 }, (_, idx) => ({
      id: idx + 1,
      gasName: `GAS-${idx + 1}`,
      maxBar: 150.0,
      dangerBar: 7.0,
      warnBar: 35.0,
      calibrationOffset: 0,
      operationStatus: "NORMAL",
    }));
    const rawAt = Array(22).fill(1000);
    rawAt[0] = 1575; // CH-01 (1번 뱅크, 160 bar 센서) 대기중
    const chsAt = evaluateChannels(rawAt, Array(22).fill(1), cfg, { depletionAlarmMode: "STANDALONE" });
    assert.strictEqual(chsAt[0].sensorMaxBar, 160.0);
    assert.strictEqual(chsAt[0].overchargeThresholdBar, 157.5);
    assert.strictEqual(chsAt[0].isOvercharge, false);
    assert.strictEqual(chsAt[0].isSensorLimit, false);
    const rawOver = Array(22).fill(1000);
    rawOver[0] = 1576;
    const chsOver = evaluateChannels(rawOver, Array(22).fill(1), cfg, { depletionAlarmMode: "STANDALONE" });
    assert.strictEqual(chsOver[0].isOvercharge, true);
    assert.strictEqual(chsOver[0].isSensorLimit, false);
    assert.strictEqual(chsOver[0].pressureAlert, "OVERCHARGE");
  });
  check("서버 evaluateChannels: 10번 뱅크(아세틸렌 maxBar 25, 새 maxBar 설정) raw 263(26.3) → 과충전", () => {
    const cfg = Array.from({ length: 22 }, (_, idx) => ({
      id: idx + 1,
      gasName: `GAS-${idx + 1}`,
      maxBar: idx === 18 || idx === 19 ? 25.0 : 150.0,
      dangerBar: 5.0,
      warnBar: 8.0,
      calibrationOffset: 0,
      operationStatus: "NORMAL",
    }));
    const raw = Array(22).fill(1000);
    raw[18] = 263; // CH-19 26.3 bar (대기중)
    const chs = evaluateChannels(raw, Array(22).fill(1), cfg, { depletionAlarmMode: "STANDALONE" });
    assert.strictEqual(chs[18].sensorMaxBar, 206.7);
    assert.strictEqual(chs[18].overchargeThresholdBar, 26.25);
    assert.strictEqual(chs[18].isOvercharge, true);
    assert.strictEqual(chs[18].isSensorLimit, false);
    assert.strictEqual(chs[18].pressureAlert, "OVERCHARGE");
    // 26.2 → 아님
    raw[18] = 262;
    const chs2 = evaluateChannels(raw, Array(22).fill(1), cfg, { depletionAlarmMode: "STANDALONE" });
    assert.strictEqual(chs2[18].isOvercharge, false);
    assert.strictEqual(chs2[18].pressureAlert, null);
  });

  // ═══════════════════════════════════════════════════════════════════════
  console.log("4) 센서 한계 임계 (>= sensorMaxBar) — 상부 160.0 · 하부 206.7");
  // ═══════════════════════════════════════════════════════════════════════
  check("상부 1번 뱅크(센서 160.0): 159.9 → 센서한계 아님 · 160.0 → 센서한계(+과충전 동시)", () => {
    const below = getCylinderPressureAlert(mkCh({ pressureBar: 159.9, bankId: "BANK-01", id: 1 }));
    assert.strictEqual(below.sensorLimit, false);
    assert.strictEqual(below.kind, "OVERCHARGE"); // 159.9 > 157.5
    const at = getCylinderPressureAlert(mkCh({ pressureBar: 160.0, bankId: "BANK-01", id: 1 }));
    assert.strictEqual(at.sensorLimit, true);
    assert.strictEqual(at.overcharge, true);
    assert.strictEqual(at.kind, "SENSOR_LIMIT");
    assert.strictEqual(at.label, "센서한계");
    assert.strictEqual(at.sensorMaxBar, 160.0);
  });
  check("상부 5번 뱅크(160.0): 160.0 → 센서한계 · 하부 6번 뱅크(206.7): 206.6 → 아님 · 206.7 → 센서한계", () => {
    const top5 = getCylinderPressureAlert(mkCh({ pressureBar: 160.0, bankId: "BANK-05", id: 9 }));
    assert.strictEqual(top5.sensorLimit, true);
    const b6below = getCylinderPressureAlert(mkCh({ pressureBar: 206.6, bankId: "BANK-06", id: 11 }));
    assert.strictEqual(b6below.sensorLimit, false);
    assert.strictEqual(b6below.kind, "OVERCHARGE");
    const b6at = getCylinderPressureAlert(mkCh({ pressureBar: 206.7, bankId: "BANK-06", id: 11 }));
    assert.strictEqual(b6at.sensorLimit, true);
    assert.strictEqual(b6at.label, "센서한계");
    assert.strictEqual(b6at.sensorMaxBar, 206.7);
  });
  check("상부 11번 뱅크(H2 저장소)도 하부와 같이 206.7 센서 상한", () => {
    const b11 = getCylinderPressureAlert(mkCh({ pressureBar: 206.7, bankId: "BANK-11", id: 21 }));
    assert.strictEqual(b11.sensorMaxBar, 206.7);
    assert.strictEqual(b11.sensorLimit, true);
  });
  check("서버 evaluateChannels: 1번 뱅크 raw 1600(160.0) → isSensorLimit, 206.7은 하부(6번 뱅크)만", () => {
    const cfg = Array.from({ length: 22 }, (_, idx) => ({
      id: idx + 1,
      gasName: `GAS-${idx + 1}`,
      maxBar: 150.0,
      dangerBar: 7.0,
      warnBar: 35.0,
      calibrationOffset: 0,
      operationStatus: "NORMAL",
    }));
    const raw = Array(22).fill(1000);
    raw[0] = 1600; // CH-01 (1번 뱅크) 160.0
    raw[10] = 1600; // CH-11 (6번 뱅크) 160.0 → 160 < 206.7 이므로 센서한계 아님
    const chs = evaluateChannels(raw, Array(22).fill(1), cfg, { depletionAlarmMode: "STANDALONE" });
    assert.strictEqual(chs[0].isSensorLimit, true);
    assert.strictEqual(chs[0].pressureAlert, "SENSOR_LIMIT");
    assert.strictEqual(chs[10].sensorMaxBar, 206.7);
    assert.strictEqual(chs[10].isOvercharge, true);
    assert.strictEqual(chs[10].isSensorLimit, false);
  });
  check("주석/문구에 1~5번 160 bar 센서와 과충전 157.5 bar의 여유 2.5 bar 명시", () => {
    const engineSrc = readSrc("server", "lib", "smart-ai-engine.js");
    const mapSrc = readSrc("server", "lib", "plc-address-map.js");
    const typesSrc = readSrc("src", "components", "dashboard", "types.ts");
    assert.ok(engineSrc.includes("여유가 2.5 bar뿐"));
    assert.ok(mapSrc.includes("여유 2.5 bar"));
    assert.ok(typesSrc.includes("여유가 2.5 bar뿐"));
  });

  // ═══════════════════════════════════════════════════════════════════════
  console.log("5) 오탐 방지 — 미연결·실측불가·점검중·사용안함·센서고장 제외");
  // ═══════════════════════════════════════════════════════════════════════
  check("클라이언트: pressureUnavailable·options.unavailable → 판정 없음 (160 bar여도)", () => {
    const ch = mkCh({ pressureBar: 200.0, pressureUnavailable: true });
    assert.strictEqual(getCylinderPressureAlert(ch).label, null);
    assert.strictEqual(getCylinderPressureAlert(mkCh({ pressureBar: 200.0 }), "STANDALONE", { unavailable: true }).label, null);
  });
  check("클라이언트: isUnwiredSensor → 판정 없음", () => {
    const ch = mkCh({ pressureBar: 200.0, isUnwiredSensor: true });
    assert.strictEqual(getCylinderPressureAlert(ch).label, null);
  });
  check("클라이언트: 점검중(MAINTENANCE)·사용안함(UNUSED) → 판정 없음", () => {
    assert.strictEqual(getCylinderPressureAlert(mkCh({ pressureBar: 200.0, operationStatus: "MAINTENANCE" })).label, null);
    assert.strictEqual(getCylinderPressureAlert(mkCh({ pressureBar: 200.0, operationStatus: "UNUSED" })).label, null);
  });
  check("클라이언트: SENSOR_FAULT → 판정 없음", () => {
    assert.strictEqual(getCylinderPressureAlert(mkCh({ pressureBar: 200.0, status: "SENSOR_FAULT" })).label, null);
  });
  check("서버 evaluateChannels: 미결선(raw 음수) → isOvercharge/isSensorLimit 모두 false", () => {
    const cfg = Array.from({ length: 22 }, (_, idx) => ({
      id: idx + 1,
      gasName: `GAS-${idx + 1}`,
      maxBar: 150.0,
      dangerBar: 7.0,
      warnBar: 35.0,
      calibrationOffset: 0,
      operationStatus: "NORMAL",
    }));
    const raw = Array(22).fill(1000);
    raw[0] = -10; // CH-01 미결선(-1.0 bar)
    const chs = evaluateChannels(raw, Array(22).fill(1), cfg, { depletionAlarmMode: "STANDALONE" });
    assert.strictEqual(chs[0].isUnwiredSensor, true);
    assert.strictEqual(chs[0].isOvercharge, false);
    assert.strictEqual(chs[0].isSensorLimit, false);
    assert.strictEqual(chs[0].pressureAlert, null);
  });
  check("서버 evaluateChannels: 점검중·사용안함 채널은 160 bar여도 과충전/센서한계 아님", () => {
    const cfg = Array.from({ length: 22 }, (_, idx) => ({
      id: idx + 1,
      gasName: `GAS-${idx + 1}`,
      maxBar: 150.0,
      dangerBar: 7.0,
      warnBar: 35.0,
      calibrationOffset: 0,
      operationStatus: idx === 0 ? "MAINTENANCE" : idx === 2 ? "UNUSED" : "NORMAL",
    }));
    const raw = Array(22).fill(1000);
    raw[0] = 1600; // CH-01 점검중
    raw[2] = 1600; // CH-03 사용안함
    const chs = evaluateChannels(raw, Array(22).fill(1), cfg, { depletionAlarmMode: "STANDALONE" });
    assert.strictEqual(chs[0].isOvercharge, false);
    assert.strictEqual(chs[0].isSensorLimit, false);
    assert.strictEqual(chs[2].isOvercharge, false);
    assert.strictEqual(chs[2].isSensorLimit, false);
  });

  // ═══════════════════════════════════════════════════════════════════════
  console.log("6) 서버 이벤트 edge-trigger — 진입 1회 기록 · 복귀 리셋 후 재진입 시 재경보");
  // ═══════════════════════════════════════════════════════════════════════
  const cfg150 = Array.from({ length: 22 }, (_, idx) => ({
    id: idx + 1,
    gasName: `GAS-${idx + 1}`,
    maxBar: 150.0,
    dangerBar: 7.0,
    warnBar: 35.0,
    calibrationOffset: 0,
    operationStatus: "NORMAL",
  }));
  const mkBankBase = () => ({
    id: "BANK-01",
    bankNumber: 1,
    gasName: "질소(N5)",
    chA: 1,
    chB: 2,
    activeSide: "A",
    mode: 3, // Moni — 밸브 자동 제어 없음 (경보 판정만 확인)
    switchPressureBar: 7.0,
    hysteresisBar: 2.0,
    warnPressureBar: 35.0,
    runTimeSec: 5.0,
    mxFixedSec: 2.5,
    cabinetStartMode: "A",
  });
  const runTick = async (chs, alerts) => {
    const auditFrom = auditLog.length;
    const updated = await evaluateBanksAndSwitch(
      [mkBankBase()],
      chs,
      async () => {},
      (a) => alerts.push(a),
      { depletionAlarmMode: "STANDALONE" }
    );
    return { audit: auditLog.slice(auditFrom), updated };
  };
  const chsWithPressure = (barA, barB = 100.0) => {
    const raw = Array(22).fill(1000);
    raw[0] = Math.round(barA * 10);
    raw[1] = Math.round(barB * 10);
    const valves = Array(22).fill(1);
    return evaluateChannels(raw, valves, cfg150, { depletionAlarmMode: "STANDALONE" });
  };

  await (async () => {
    resetPressureAlertTracking();
    // 1틱: 과충전 진입 (158.0 > 157.5, < 160)
    let alerts = [];
    let r = await runTick(chsWithPressure(158.0), alerts);
    const overAlerts1 = alerts.filter((a) => a.code === "OVERCHARGE");
    check("과충전 첫 진입 틱: OVERCHARGE 경보 1회 + 감사로그 OVERCHARGE 1회", () => {
      assert.strictEqual(overAlerts1.length, 1, `OVERCHARGE alerts=${overAlerts1.length}`);
      assert.strictEqual(overAlerts1[0].level, "DANGER");
      assert.strictEqual(overAlerts1[0].channelId, 1);
      assert.ok(overAlerts1[0].message.includes("과충전"));
      assert.strictEqual(r.audit.filter((a) => a.action === "OVERCHARGE").length, 1);
      assert.strictEqual(alerts.filter((a) => a.code === "SENSOR_LIMIT").length, 0);
    });
    // 2~4틱: 같은 압력 유지 → 도배 없음
    let repeatOver = 0;
    for (let i = 0; i < 3; i += 1) {
      alerts = [];
      r = await runTick(chsWithPressure(158.0), alerts);
      repeatOver += alerts.filter((a) => a.code === "OVERCHARGE").length;
      repeatOver += r.audit.filter((a) => a.action === "OVERCHARGE").length;
    }
    check("같은 과충전 상태 3틱 반복: 추가 OVERCHARGE 경보·감사로그 0건 (도배 방지)", () => {
      assert.strictEqual(repeatOver, 0);
    });
    // 센서 한계 진입 (160.0) → SENSOR_LIMIT 1회, OVERCHARGE 는 이미 기록된 상태라 추가 없음
    alerts = [];
    r = await runTick(chsWithPressure(160.0), alerts);
    check("160.0 도달(센서한계 진입): SENSOR_LIMIT 1회 · OVERCHARGE 중복 없음", () => {
      assert.strictEqual(alerts.filter((a) => a.code === "SENSOR_LIMIT").length, 1);
      assert.strictEqual(alerts.find((a) => a.code === "SENSOR_LIMIT").channelId, 1);
      assert.ok(alerts.find((a) => a.code === "SENSOR_LIMIT").message.includes("센서 상한 160"));
      assert.strictEqual(alerts.filter((a) => a.code === "OVERCHARGE").length, 0);
      assert.strictEqual(r.audit.filter((a) => a.action === "SENSOR_LIMIT").length, 1);
    });
    // 정상 복귀 (100 bar) → 리셋
    alerts = [];
    r = await runTick(chsWithPressure(100.0), alerts);
    check("정상 압력(100 bar) 복귀 틱: 경보 없음 · 추적 상태 리셋", () => {
      assert.strictEqual(alerts.filter((a) => a.code === "OVERCHARGE" || a.code === "SENSOR_LIMIT").length, 0);
      assert.strictEqual(r.audit.filter((a) => a.action === "OVERCHARGE" || a.action === "SENSOR_LIMIT").length, 0);
    });
    // 다시 진입 → 재경보
    alerts = [];
    r = await runTick(chsWithPressure(158.0), alerts);
    check("정상 복귀 뒤 과충전 재진입: OVERCHARGE 다시 1회 발생", () => {
      assert.strictEqual(alerts.filter((a) => a.code === "OVERCHARGE").length, 1);
      assert.strictEqual(r.audit.filter((a) => a.action === "OVERCHARGE").length, 1);
    });
    // 160.0 으로 바로 진입하면 OVERCHARGE·SENSOR_LIMIT 모두 1회
    resetPressureAlertTracking();
    alerts = [];
    r = await runTick(chsWithPressure(160.0), alerts);
    check("160.0 bar 로 첫 진입: OVERCHARGE 1회 + SENSOR_LIMIT 1회 동시 발생", () => {
      assert.strictEqual(alerts.filter((a) => a.code === "OVERCHARGE").length, 1);
      assert.strictEqual(alerts.filter((a) => a.code === "SENSOR_LIMIT").length, 1);
    });
    // 미결선 채널은 어떤 이벤트도 없음
    resetPressureAlertTracking();
    const rawUnwired = Array(22).fill(1000);
    rawUnwired[0] = -10;
    const chsUnwired = evaluateChannels(rawUnwired, Array(22).fill(1), cfg150, { depletionAlarmMode: "STANDALONE" });
    alerts = [];
    r = await runTick(chsUnwired, alerts);
    check("미결선 채널(-1.0 bar): OVERCHARGE·SENSOR_LIMIT 이벤트 0건 (오탐 방지)", () => {
      assert.strictEqual(alerts.filter((a) => a.code === "OVERCHARGE" || a.code === "SENSOR_LIMIT").length, 0);
      assert.strictEqual(r.audit.filter((a) => a.action === "OVERCHARGE" || a.action === "SENSOR_LIMIT").length, 0);
    });
    resetPressureAlertTracking();
  })();

  // ═══════════════════════════════════════════════════════════════════════
  console.log("7) 대기 실린더 배지 순서 — 위줄 현재 압력 · 아래줄 {pct}% + 과충전/센서한계 빨간 태그");
  // ═══════════════════════════════════════════════════════════════════════
  check("대기중(50.0 bar, Bar 단위): 위줄 '50.0'(v2.31 Bar 문구 제거) · 아래줄 '33%' · 경고 없음", () => {
    const ch = mkCh({ valveState: 1, status: "SHUTOFF", pressureBar: 50.0 });
    assert.strictEqual(getStandbyPressureBadgeText(ch, "STANDALONE", 1), "50.0");
    const layout = getCylinderBadgeLayout(ch, "STANDALONE", 1, "33%");
    assert.strictEqual(layout.topText, "50.0");
    assert.strictEqual(layout.bottomText, "33%");
    assert.strictEqual(layout.pct, 33);
    assert.strictEqual(layout.alertLabel, null);
    assert.strictEqual(layout.overcharge, false);
  });
  check("대기중 % 단위: 위줄은 bar 숫자만('50.0') · 아래줄 '33%' (%·Bar 중복 없음)", () => {
    const ch = mkCh({ valveState: 1, status: "SHUTOFF", pressureBar: 50.0 });
    const layout = getCylinderBadgeLayout(ch, "STANDALONE", 3, "33%");
    assert.strictEqual(layout.topText, "50.0");
    assert.strictEqual(layout.bottomText, "33%");
  });
  check("대기중 단위 토글(MPa/PSI): 위줄 '5.00 MPa'/'725 PSI' · 아래줄 '33%'", () => {
    const ch = mkCh({ valveState: 1, status: "SHUTOFF", pressureBar: 50.0 });
    const mpa = getCylinderBadgeLayout(ch, "STANDALONE", 2, "33%");
    const psi = getCylinderBadgeLayout(ch, "STANDALONE", 0, "33%");
    assert.strictEqual(mpa.topText, "5.00 MPa");
    assert.strictEqual(psi.topText, "725 PSI");
    assert.strictEqual(mpa.bottomText, "33%");
    assert.strictEqual(psi.bottomText, "33%");
  });
  check("공급중(단일 줄 유지): 위줄 '80%' · 아래줄 없음 · 경고 없음", () => {
    const ch = mkCh({ valveState: 0, status: "NORMAL", pressureBar: 120.0 });
    const layout = getCylinderBadgeLayout(ch, "STANDALONE", 1, "80%");
    assert.strictEqual(layout.topText, "80%");
    assert.strictEqual(layout.bottomText, null);
    assert.strictEqual(layout.standbyPressureText, null);
    assert.strictEqual(layout.alertLabel, null);
  });
  check("공급중 과충전(158.0 bar): 단일 줄 '105%' 유지 + 빨간 태그 '과충전'", () => {
    const ch = mkCh({ valveState: 0, status: "NORMAL", pressureBar: 158.0 });
    const layout = getCylinderBadgeLayout(ch, "STANDALONE", 1, "105%");
    assert.strictEqual(layout.topText, "105%");
    assert.strictEqual(layout.bottomText, null);
    assert.strictEqual(layout.pct, 105);
    assert.strictEqual(layout.alertLabel, "과충전");
    assert.strictEqual(layout.alertKind, "OVERCHARGE");
  });
  check("대기중 과충전(158.0 bar): 위줄 '158.0' · 아래줄 '105%' + 빨간 태그 '과충전'", () => {
    const ch = mkCh({ valveState: 1, status: "SHUTOFF", pressureBar: 158.0 });
    const layout = getCylinderBadgeLayout(ch, "STANDALONE", 1, "105%");
    assert.strictEqual(layout.topText, "158.0");
    assert.strictEqual(layout.bottomText, "105%");
    assert.strictEqual(layout.pct, 105);
    assert.strictEqual(layout.alertLabel, "과충전");
  });
  check("대기중 센서한계(160.0 bar): 위줄 '160.0' · 아래줄 '107%' + 빨간 태그 '센서한계'", () => {
    const ch = mkCh({ valveState: 1, status: "SHUTOFF", pressureBar: 160.0 });
    const layout = getCylinderBadgeLayout(ch, "STANDALONE", 1, "107%");
    assert.strictEqual(layout.topText, "160.0");
    assert.strictEqual(layout.bottomText, "107%");
    assert.strictEqual(layout.pct, 107);
    assert.strictEqual(layout.alertLabel, "센서한계");
    assert.strictEqual(layout.sensorLimit, true);
    assert.strictEqual(layout.overcharge, true);
  });
  check("실측대기·미연결·점검중은 대기 압력 문구 없이 기존 단일 줄 유지 + 경고 없음", () => {
    const waiting = getCylinderBadgeLayout(
      mkCh({ valveState: 1, pressureUnavailable: true, pressureBar: 200.0 }),
      "STANDALONE",
      1,
      "실측대기"
    );
    assert.strictEqual(waiting.topText, "실측대기");
    assert.strictEqual(waiting.bottomText, null);
    assert.strictEqual(waiting.alertLabel, null);
    const maint = getCylinderBadgeLayout(
      mkCh({ valveState: 1, operationStatus: "MAINTENANCE", pressureBar: 200.0 }),
      "STANDALONE",
      1,
      "점검"
    );
    assert.strictEqual(maint.topText, "점검");
    assert.strictEqual(maint.bottomText, null);
    assert.strictEqual(maint.alertLabel, null);
  });

  // ═══════════════════════════════════════════════════════════════════════
  console.log("8) 소스 회귀 — 버전 스탬프 · 그래픽 클램프 · 배지 순서 · 이벤트 배선");
  // ═══════════════════════════════════════════════════════════════════════
  const typesSrc = readSrc("src", "components", "dashboard", "types.ts");
  const bankCanvasSrc = readSrc("src", "components", "dashboard", "ThreeBankAssemblyCanvas.tsx");
  const cylCanvasSrc = readSrc("src", "components", "dashboard", "ThreeCylinderCanvas.tsx");
  const svgGraphicSrc = readSrc("src", "components", "dashboard", "CylinderSvgGraphic.tsx");
  const wallboardSrc = readSrc("src", "components", "dashboard", "WallboardCompactCard.tsx");
  const floorplanSrc = readSrc("src", "components", "dashboard", "FloorplanTab.tsx");
  const simpleSrc = readSrc("src", "components", "dashboard", "SimpleMonitorView.tsx");
  const engineSrc = readSrc("server", "lib", "smart-ai-engine.js");

  check("types.ts: APP_UPDATE_STAMP v2.31 스탬프(v2.30 경고 기능 유지) + 헬퍼 export", () => {
    assert.ok(APP_UPDATE_STAMP.startsWith("v2.31 · 업데이트: "));
    assert.ok(APP_UPDATE_STAMP.includes("과충전/센서한계"));
    assert.ok(typesSrc.includes("export function getCylinderPressureAlert"));
    assert.ok(typesSrc.includes("export function getCylinderBadgeLayout"));
    assert.ok(typesSrc.includes("sensorMaxBar?: number;"));
  });
  check("package.json: version 2.31.0 · test 스크립트에 cabinet-v230.test.mjs 포함", () => {
    const pkg = JSON.parse(readSrc("package.json"));
    assert.strictEqual(pkg.version, "2.31.0");
    assert.ok(pkg.scripts.test.includes("node tools/cabinet-v230.test.mjs"));
  });
  check("ThreeBankAssemblyCanvas.tsx: 위줄 = 대기 압력(standbyPressureText) · 아래줄 = %(subText) 순서", () => {
    const fnStart = bankCanvasSrc.indexOf("const drawCylinderBadge = (");
    const fnEnd = bankCanvasSrc.indexOf("const badgeY = pxY(1.35);");
    const fnBody = bankCanvasSrc.slice(fnStart, fnEnd);
    const topLineIdx = fnBody.indexOf("ctx.fillText(standbyPressureText, cx, capY + 14);");
    const bottomLineIdx = fnBody.indexOf("ctx.fillText(subText, cx, capY + 30);");
    assert.ok(topLineIdx > 0, "위줄 압력 그리기 없음");
    assert.ok(bottomLineIdx > topLineIdx, "아래줄 %가 위줄 압력보다 뒤에 그려져야 함");
    // 과충전/센서한계 빨간 태그
    assert.ok(fnBody.includes("ctx.fillText(alertLabel, cx, tagY + tagH / 2 + 0.5);"));
    assert.ok(fnBody.includes('ctx.fillStyle = "rgba(220, 38, 38, 0.96)";'));
    assert.ok(fnBody.includes("const tagY = capY - tagH - 5;"));
  });
  check("ThreeBankAssemblyCanvas.tsx: 배지 계산에 getCylinderBadgeLayout + 경고 라벨 전달", () => {
    assert.ok(bankCanvasSrc.includes("getCylinderBadgeLayout(chA, depletionAlarmMode, unit, aBadgeDisplayText"));
    assert.ok(bankCanvasSrc.includes("inst.aPressureAlertLabel"));
    assert.ok(bankCanvasSrc.includes("inst.bPressureAlertLabel"));
  });
  check("ThreeBankAssemblyCanvas.tsx: 3D/2D 그래픽(수위·바늘)은 clampPercent 로 0~100 클램프", () => {
    assert.ok(bankCanvasSrc.includes("const safePct = Math.max(0.03, clampPercent(pct) / 100);"));
    assert.ok(bankCanvasSrc.includes("const needlePct = active ? clampPercent(pct) : 0;"));
    assert.ok(bankCanvasSrc.includes("(clampPercent(pct) / 100) * (bottomPx - topPx - 6)"));
    assert.ok(bankCanvasSrc.includes("aSupply ? clampPercent(inst.pctA) : 0"));
    assert.ok(bankCanvasSrc.includes("bSupply ? clampPercent(inst.pctB) : 0"));
  });
  check("ThreeCylinderCanvas.tsx: HTML 배지 위줄 압력 · 아래줄 {pct}% + 빨간 경고 태그 + 수위 clamp", () => {
    const idxStandby = cylCanvasSrc.indexOf("{standbyPressureText ? (");
    const block = cylCanvasSrc.slice(idxStandby, idxStandby + 900);
    const topIdx = block.indexOf("{standbyPressureText}");
    const bottomIdx = block.indexOf("{pct}%");
    assert.ok(idxStandby > 0);
    assert.ok(topIdx > 0 && bottomIdx > topIdx, "위줄 압력 → 아래줄 % 순서");
    assert.ok(cylCanvasSrc.includes("{pressureAlertLabel && ("));
    assert.ok(cylCanvasSrc.includes("bg-red-600/95"));
    assert.ok(cylCanvasSrc.includes("const pctRatio = Math.max(0.05, clampPercent(inst.pct) / 100);"));
    assert.ok(cylCanvasSrc.includes("getCylinderBadgeLayout(ch, depletionAlarmMode, unit, `${pct}%`)"));
  });
  check("CylinderSvgGraphic.tsx: 게이지 바늘 각도 clampPercent · 숫자 % 는 그대로 표시", () => {
    assert.ok(svgGraphicSrc.includes("const angleA = -120 + (clampPercent(pctA) / 100) * 240;"));
    assert.ok(svgGraphicSrc.includes("const angleB = -120 + (clampPercent(pctB) / 100) * 240;"));
    assert.ok(svgGraphicSrc.includes("{pctA}%"));
    assert.ok(svgGraphicSrc.includes("{pctB}%"));
  });
  check("WallboardCompactCard.tsx: 바늘 각도·잔량 바높이·진행 바 너비 clampPercent", () => {
    assert.ok(wallboardSrc.includes("const angleA = -120 + (clampPercent(visA.pct) / 100) * 240;"));
    assert.ok(wallboardSrc.includes("height: `${clampPercent(item.vis.pct)}%`"));
    assert.ok(wallboardSrc.includes("style={{ width: `${clampPercent(preferredPct)}%` }}"));
    assert.ok(wallboardSrc.includes("({visA.pct}%)"));
  });
  check("FloorplanTab.tsx: 잔량 게이지 바 너비 clampPercent · % 숫자 그대로", () => {
    assert.ok(floorplanSrc.includes("style={{ width: `${clampPercent(pct)}%` }}"));
    assert.ok(floorplanSrc.includes("{pct}%"));
  });
  check("SimpleMonitorView.tsx: 과충전/센서한계 은행 상태 배지·특이사항·측면 경고 반영", () => {
    assert.ok(simpleSrc.includes("const alertA = getCylinderPressureAlert(chA, depletionAlarmMode, { unavailable: aUnavailable });"));
    assert.ok(simpleSrc.includes("const pressureAlertLabel = hasSensorLimit ? \"센서한계\" : hasOvercharge ? \"과충전\" : null;"));
    assert.ok(simpleSrc.includes("label: `🚨 ${pressureAlertLabel}"));
    assert.ok(simpleSrc.includes("if (getCylinderPressureAlert(c, depletionAlarmMode).label) return true;"));
  });
  check("smart-ai-engine.js: OVERCHARGE/SENSOR_LIMIT edge-trigger + 복귀 리셋 + export", () => {
    assert.ok(engineSrc.includes("const OVERCHARGE_RATIO = 1.05;"));
    assert.ok(engineSrc.includes("function evaluatePressureAlerts(evaluatedChannels, notifyAlertCallback) {"));
    assert.ok(engineSrc.includes('logAudit("SMART-AI", "OVERCHARGE", chCode, msg);'));
    assert.ok(engineSrc.includes('logAudit("SMART-AI", "SENSOR_LIMIT", chCode, msg);'));
    assert.ok(engineSrc.includes('code: "OVERCHARGE"'));
    assert.ok(engineSrc.includes('code: "SENSOR_LIMIT"'));
    assert.ok(engineSrc.includes("delete pressureAlertState[ch.id];"));
    assert.ok(engineSrc.includes("evaluatePressureAlerts(evaluatedChannels, notifyAlertCallback);"));
  });
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

console.log(`\ncabinet v2.30 테스트: 통과 ${passed}건 / 실패 ${failed}건`);
process.exit(failed === 0 ? 0 : 1);
