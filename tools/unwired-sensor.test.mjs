#!/usr/bin/env node
/**
 * 파일명: tools/unwired-sensor.test.mjs
 * 역할: v2.26 회귀 테스트 — 서버 채널 평가(server/lib/smart-ai-engine.js)의 센서 미연결(음수 raw) 일관성.
 *
 *   실행: node tools/unwired-sensor.test.mjs   (저장소 루트에서, better-sqlite3 불필요 — db 모듈은 스텁 처리)
 *   기대:
 *     · 음수 raw(예: -10 = -1.0 bar, 4~20mA 루프 개방/현장 미결선)는 소진경보 모드(단독/PLC연동)와 무관하게
 *       isUnwiredSensor=true, SENSOR_FAULT/DANGER 아님 → 화면에서 두 모드 모두 '미연결'로 일관 표시.
 *     · 실제 0.0 bar(raw=0, 밸브 OPEN)는 미연결이 아니라 소진(DANGER)으로 놓치지 않는다.
 *     · PLC 소진경보 비트가 켜져 있는데 음수 raw면 단선(센서고장)으로 본다.
 *     · 급격한 압력 강하/스파이크 같은 실제 센서 고장은 기존대로 SENSOR_FAULT.
 */
import { createRequire } from "node:module";
import Module from "node:module";
import path from "node:path";
import assert from "node:assert";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const require = createRequire(import.meta.url);
const enginePath = path.join(root, "server", "lib", "smart-ai-engine.js");

const fakeDb = {
  db: { prepare: () => ({ run: () => ({}) }) },
  logAudit: () => {},
  setSetting: () => {},
  CHANNEL_COUNT: 22,
};

const origLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === "./db" && parent && parent.filename === enginePath) return fakeDb;
  return origLoad.apply(this, arguments);
};

let evaluateChannels;
let evaluateBanksAndSwitch;
try {
  ({ evaluateChannels, evaluateBanksAndSwitch } = require(enginePath));
} finally {
  Module._load = origLoad;
}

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

const configs = Array.from({ length: 22 }, (_, idx) => ({
  id: idx + 1,
  gasName: `GAS-${idx + 1}`,
  maxBar: idx === 18 || idx === 19 ? 25.0 : 150.0,
  warnBar: idx === 18 || idx === 19 ? 8.0 : 35.0,
  dangerBar: idx === 18 || idx === 19 ? 5.0 : 7.0,
  calibrationOffset: 0,
}));

/** rawRegisters: 22개 압력 워드(실압력×10). 기본 1200 = 120.0bar */
function rawAll(values = {}) {
  const arr = Array(22).fill(1200);
  for (const [i, v] of Object.entries(values)) arr[Number(i)] = v;
  return arr;
}
function valvesAll(openIdx = []) {
  const arr = Array(22).fill(1);
  for (const i of openIdx) arr[i] = 0;
  return arr;
}
const evaluate = (raws, valves, mode, empty = [], switches = []) =>
  evaluateChannels(raws, valves, configs, {
    depletionAlarmMode: mode,
    emptyAlarms: empty,
    supplySwitches: switches,
    pollIntervalSec: 1.0,
  });

console.log("센서 미연결(음수 raw = -1.0bar) — 단독 vs PLC연동 일관성");
check("밸브 OPEN · 음수 raw: 두 모드 모두 isUnwiredSensor=true, SENSOR_FAULT/DANGER 아님", () => {
  const raw = rawAll({ 12: -10, 13: -10 }); // CH-13(A), CH-14(B)
  const valves = valvesAll([12]); // CH-13 밸브 OPEN
  for (const mode of ["STANDALONE", "PLC_LINKED"]) {
    const chs = evaluate(raw, valves, mode);
    const a = chs[12];
    const b = chs[13];
    assert.strictEqual(a.isUnwiredSensor, true, `${mode} A isUnwiredSensor`);
    assert.strictEqual(b.isUnwiredSensor, true, `${mode} B isUnwiredSensor`);
    assert.notStrictEqual(a.status, "SENSOR_FAULT", `${mode} A status`);
    assert.notStrictEqual(a.status, "DANGER", `${mode} A status`);
    assert.strictEqual(a.status, "NORMAL");
    assert.strictEqual(b.status, "SHUTOFF");
    assert.strictEqual(a.pressureBar, 0);
    assert.strictEqual(a.remainingText, "미사용 · 센서 미연결");
  }
  // 단독/PLC연동 결과가 동일해야 한다
  const solo = evaluate(raw, valves, "STANDALONE");
  const plc = evaluate(raw, valves, "PLC_LINKED");
  assert.strictEqual(solo[12].status, plc[12].status);
  assert.strictEqual(solo[13].status, plc[13].status);
});
check("밸브 CLOSE · 음수 raw: 두 모드 모두 isUnwiredSensor=true, SHUTOFF", () => {
  const raw = rawAll({ 13: -10 });
  const valves = valvesAll([]);
  for (const mode of ["STANDALONE", "PLC_LINKED"]) {
    const ch = evaluate(raw, valves, mode)[13];
    assert.strictEqual(ch.isUnwiredSensor, true);
    assert.strictEqual(ch.status, "SHUTOFF");
  }
});
check("음수 raw + PLC 소진경보 비트 ON → 미연결이 아니라 센서고장(단선)으로 본다", () => {
  const raw = rawAll({ 12: -10 });
  const valves = valvesAll([12]);
  const empty = Array(22).fill(false);
  empty[12] = true;
  for (const mode of ["PLC_LINKED", "STANDALONE"]) {
    const ch = evaluate(raw, valves, mode, empty)[12];
    assert.strictEqual(ch.isUnwiredSensor, false);
    assert.strictEqual(ch.status, "SENSOR_FAULT");
  }
});

console.log("실제 0.0 bar / 센서 고장은 놓치지 않음");
check("밸브 OPEN · raw 0 (실제 0.0bar) → 미연결 아님, 단독은 DANGER(교체필요)", () => {
  // 급락 단선 감지(1초 내 45bar 이상 급락 + 5bar 이하)와 구분하기 위해 60 → 10 → 0bar로 완만하게 내려온 상태를 만든다
  evaluate(rawAll({ 2: 600 }), valvesAll([2]), "STANDALONE");
  evaluate(rawAll({ 2: 100 }), valvesAll([2]), "STANDALONE");
  evaluate(rawAll({ 2: 10 }), valvesAll([2]), "STANDALONE");
  const raw = rawAll({ 2: 0 });
  const valves = valvesAll([2]);
  const solo = evaluate(raw, valves, "STANDALONE")[2];
  assert.strictEqual(solo.isUnwiredSensor, false);
  assert.strictEqual(solo.status, "DANGER");
  assert.strictEqual(solo.pressureBar, 0);
  const plc = evaluate(raw, valves, "PLC_LINKED")[2];
  assert.strictEqual(plc.isUnwiredSensor, false);
  assert.strictEqual(plc.status, "NORMAL"); // PLC 소진비트 OFF → 기존 PLC연동 동작 유지
});
check("밸브 OPEN · 115% 초과 스파이크(195.0bar) → 두 모드 모두 SENSOR_FAULT", () => {
  const raw = rawAll({ 4: 1950 });
  const valves = valvesAll([4]);
  for (const mode of ["STANDALONE", "PLC_LINKED"]) {
    assert.strictEqual(evaluate(raw, valves, mode)[4].status, "SENSOR_FAULT");
  }
});

console.log("뱅크 절체 엔진 — 미연결 뱅크 오알람/오절체 방지");
const bankWithUnwired = {
  id: "BANK-07",
  bankNumber: 7,
  gasName: "GAS-13",
  activeSide: "A",
  mode: 1,
  switchPressureBar: 7.0,
  hysteresisBar: 2.0,
  warnPressureBar: 35.0,
  runTimeSec: 5.0,
  mxFixedSec: 2.5,
  isExternalCabinet: false,
  chA: 13,
  chB: 14,
};
{
  const raw = rawAll({ 12: -10, 13: -10 });
  const valves = valvesAll([12]);
  const chs = evaluate(raw, valves, "STANDALONE");
  const origWarn = console.warn;
  let warned = false;
  console.warn = () => {};
  try {
    await evaluateBanksAndSwitch([bankWithUnwired], chs, async () => {}, () => {
      warned = true;
    });
  } finally {
    console.warn = origWarn;
  }
  check("미연결 뱅크(음수 raw) — 단독에서도 사전예고(STANDBY_EMPTY_WARN) 경보 없음", () => {
    assert.strictEqual(warned, false);
  });
}

console.log(`\n센서 미연결 채널 평가 테스트: 통과 ${passed}건 / 실패 ${failed}건`);
process.exit(failed === 0 ? 0 : 1);
