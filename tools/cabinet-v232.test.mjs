#!/usr/bin/env node
/**
 * 파일명: tools/cabinet-v232.test.mjs
 * 역할: v2.32 회귀 테스트 — CH22(11번 뱅크 B · 수소 저장소) 0.0 bar 단선 특례 제거,
 *       모든 채널과 동일한 규칙(0.0 bar = 소진/교체필요, 음수 raw·115% 초과·급락만 SENSOR_FAULT) 확인
 *
 *   실행: node tools/cabinet-v232.test.mjs   (저장소 루트에서, better-sqlite3 불필요 — db 모듈은 스텁 처리)
 *
 *   1) CH22 정상 0.0 bar 소진: 밸브 OPEN/CLOSE · 단독/PLC연동 · PLC 소진비트 ON/OFF 모두 SENSOR_FAULT 아님
 *      (OPEN → DANGER, CLOSE → SHUTOFF + '빈 통 (0b) · 교체필요', CH21 등 다른 채널과 동일)
 *   2) CH22 진짜 센서 고장은 그대로 SENSOR_FAULT:
 *        · raw < 0 + plcEmptyAlarm (PLC 소진비트 ON)
 *        · 115% 초과 스파이크 (> 172.5 bar)
 *        · 45 bar 이상 급락 (≤ 5.0 bar) — 이후 0.0 bar가 이어지면 약 2초 유지 뒤 교체필요로 복귀(고정 아님)
 *   3) 다른 채널(CH01·CH21)도 동일 규칙으로 동작 (특례 없음 확인)
 *   4) 소스 회귀: CH22 전용 0 bar 분기 제거 · mock-plc.js 문서화 · v2.32 스탬프 · package.json
 *   5) 화면 표시 규칙(types.ts): CH22 0.0 bar → 공급중/REPLACE · 교체필요/REPLACE, 센서고장만 점검/FAULT
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import Module from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const outDir = mkdtempSync(path.join(tmpdir(), "cabinet-v232-test-"));
const readSrc = (...parts) => readFileSync(path.join(root, ...parts), "utf8");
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

const CH21 = 20; // CH-21 (11번 뱅크 A)
const CH22 = 21; // CH-22 (11번 뱅크 B · 수소 저장소) — 마지막 채널

const configs = Array.from({ length: 22 }, (_, idx) => ({
  id: idx + 1,
  gasName: idx === CH21 || idx === CH22 ? "H2(저장소)" : `GAS-${idx + 1}`,
  gasCode: idx === CH21 || idx === CH22 ? "H2(저장소)" : `GAS-${idx + 1}`,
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
function tick(raws, openIdx, mode = "STANDALONE", emptyIdx = []) {
  const empty = Array(22).fill(false);
  for (const i of emptyIdx) empty[i] = true;
  return evaluateChannels(raws, valvesAll(openIdx), configs, {
    depletionAlarmMode: mode,
    emptyAlarms: empty,
    supplySwitches: Array(22).fill(true),
    pollIntervalSec: 1.0,
  });
}
/** 지정 채널들을 완만하게(45 bar 미만 낙하) 내려 급락 단선으로 잡히지 않게 소진 상태를 만든다 */
function rampDown(idxs, values, mode = "STANDALONE", emptyIdx = []) {
  let chs = null;
  for (const v of values) {
    const vals = {};
    for (const i of idxs) vals[i] = v;
    chs = tick(rawAll(vals), idxs, mode, emptyIdx);
  }
  return chs;
}

try {
  // ═══════════════════════════════════════════════════════════════════════
  console.log("1) CH22 정상 0.0 bar 소진 — 다른 뱅크와 동일 (SENSOR_FAULT 아님)");
  // ═══════════════════════════════════════════════════════════════════════
  // 120 → 60 → 30 → 10 → 2 → 0 bar: 매 틱 낙하 45 bar 미만이라 급락 단선에 걸리지 않는 정상 소진
  rampDown([CH21, CH22], [1200, 600, 300, 100, 20], "STANDALONE");
  let chs = tick(rawAll({ 20: 0, 21: 0 }), [CH21, CH22], "STANDALONE");
  const soloOpen22 = chs[CH22];
  const soloOpen21 = chs[CH21];

  check("CH22 밸브 OPEN · 0.0 bar 완만한 소진(단독) → DANGER, SENSOR_FAULT 아님 · faultReason 없음", () => {
    assert.strictEqual(soloOpen22.isSensorFault, undefined);
    assert.notStrictEqual(soloOpen22.status, "SENSOR_FAULT");
    assert.strictEqual(soloOpen22.status, "DANGER");
    assert.strictEqual(soloOpen22.isUnwiredSensor, false);
    assert.strictEqual(soloOpen22.pressureBar, 0);
    assert.strictEqual(soloOpen22.faultReason, null);
  });
  check("CH22 0.0 bar 결과는 CH21(같은 뱅크 A)과 완전히 동일", () => {
    assert.strictEqual(soloOpen22.status, soloOpen21.status);
    assert.strictEqual(soloOpen22.pressureBar, soloOpen21.pressureBar);
    assert.strictEqual(soloOpen22.faultReason, soloOpen21.faultReason);
    assert.strictEqual(soloOpen22.isUnwiredSensor, soloOpen21.isUnwiredSensor);
  });

  // 밸브 CLOSE(대기) · 0.0 bar
  for (const mode of ["STANDALONE", "PLC_LINKED"]) {
    const closed = tick(rawAll({ 20: 0, 21: 0 }), [], mode)[CH22];
    check(`CH22 밸브 CLOSE · 0.0 bar (${mode}) → SHUTOFF + '빈 통 (0b) · 교체필요', SENSOR_FAULT 아님`, () => {
      assert.strictEqual(closed.status, "SHUTOFF");
      assert.strictEqual(closed.faultReason, null);
      assert.strictEqual(closed.remainingText, "빈 통 (0b) · 교체필요");
      assert.strictEqual(closed.isUnwiredSensor, false);
    });
  }

  // 밸브 OPEN · PLC연동 · PLC 소진비트 OFF/ON
  {
    const plcOff = tick(rawAll({ 20: 0, 21: 0 }), [CH21, CH22], "PLC_LINKED")[CH22];
    check("CH22 밸브 OPEN · 0.0 bar · PLC연동 · 소진비트 OFF → DANGER(교체필요), SENSOR_FAULT 아님", () => {
      assert.strictEqual(plcOff.plcEmptyAlarm, false);
      assert.strictEqual(plcOff.status, "DANGER");
      assert.strictEqual(plcOff.faultReason, null);
    });
    const plcOn = tick(rawAll({ 20: 0, 21: 0 }), [CH21, CH22], "PLC_LINKED", [CH22])[CH22];
    check("CH22 밸브 OPEN · 0.0 bar · PLC연동 · 소진비트 ON → DANGER, SENSOR_FAULT 아님", () => {
      assert.strictEqual(plcOn.plcEmptyAlarm, true);
      assert.strictEqual(plcOn.status, "DANGER");
      assert.strictEqual(plcOn.faultReason, null);
      assert.strictEqual(plcOn.isUnwiredSensor, false);
    });
    const soloOn = tick(rawAll({ 20: 0, 21: 0 }), [CH21, CH22], "STANDALONE", [CH22])[CH22];
    check("CH22 밸브 OPEN · 0.0 bar · 단독 · 소진비트 ON → DANGER, SENSOR_FAULT 아님", () => {
      assert.strictEqual(soloOn.status, "DANGER");
      assert.strictEqual(soloOn.faultReason, null);
    });
  }

  // 정지 상태 0.0 bar가 여러 틱 이어져도 고정 폴트 없음
  {
    const statuses = [];
    for (let i = 0; i < 6; i += 1) {
      statuses.push(tick(rawAll({ 21: 0 }), [CH22], "STANDALONE")[CH22].status);
    }
    check("CH22 0.0 bar 6틱 연속 유지 → 매 틱 DANGER (SENSOR_FAULT로 고정되지 않음)", () => {
      assert.deepStrictEqual(statuses, Array(6).fill("DANGER"));
    });
  }

  // ═══════════════════════════════════════════════════════════════════════
  console.log("2) CH22 진짜 센서 고장은 그대로 SENSOR_FAULT");
  // ═══════════════════════════════════════════════════════════════════════
  // 2-1) 음수 raw + PLC 소진비트 ON (4~20mA 단선)
  tick(rawAll({ 21: 1200 }), [CH22], "PLC_LINKED");
  {
    const negPlc = tick(rawAll({ 21: -10 }), [CH22], "PLC_LINKED", [CH22])[CH22];
    check("CH22 raw -1.0 bar + PLC 소진비트 ON (PLC연동) → isUnwiredSensor false · SENSOR_FAULT", () => {
      assert.strictEqual(negPlc.isUnwiredSensor, false);
      assert.strictEqual(negPlc.status, "SENSOR_FAULT");
      assert.ok(String(negPlc.faultReason).includes("< 0 bar"), `faultReason=${negPlc.faultReason}`);
      assert.strictEqual(negPlc.pressureBar, 0);
    });
    const negSolo = tick(rawAll({ 21: -10 }), [CH22], "STANDALONE", [CH22])[CH22];
    check("CH22 raw -1.0 bar + 소진비트 ON (단독) → SENSOR_FAULT", () => {
      assert.strictEqual(negSolo.status, "SENSOR_FAULT");
      assert.ok(String(negSolo.faultReason).includes("< 0 bar"));
    });
  }
  // 정상 압력 복귀 → 폴트 해제
  {
    const back = tick(rawAll({ 21: 1200 }), [CH22], "PLC_LINKED")[CH22];
    check("CH22 음수 raw 폴트 후 정상 120.0 bar 복귀 → NORMAL · faultReason 해제", () => {
      assert.strictEqual(back.status, "NORMAL");
      assert.strictEqual(back.faultReason, null);
    });
  }
  // 2-2) 음수 raw + 소진비트 OFF → 미연결(다른 채널과 동일 규칙, SENSOR_FAULT 아님)
  {
    tick(rawAll({ 21: -10 }), [CH22], "STANDALONE");
    const unwired22 = tick(rawAll({ 21: -10 }), [CH22], "STANDALONE")[CH22];
    tick(rawAll({ 20: -10 }), [CH21], "STANDALONE");
    const unwired21 = tick(rawAll({ 20: -10 }), [CH21], "STANDALONE")[CH21];
    check("CH22 raw -1.0 bar + 소진비트 OFF 안정 상태 → 미연결(NORMAL), CH21과 동일", () => {
      assert.strictEqual(unwired22.isUnwiredSensor, true);
      assert.strictEqual(unwired22.status, "NORMAL");
      assert.notStrictEqual(unwired22.status, "SENSOR_FAULT");
      assert.strictEqual(unwired22.status, unwired21.status);
      assert.strictEqual(unwired22.isUnwiredSensor, unwired21.isUnwiredSensor);
    });
  }
  // 2-3) 115% 초과 스파이크
  tick(rawAll({ 21: 1200 }), [CH22], "STANDALONE");
  {
    const spike = tick(rawAll({ 21: 1950 }), [CH22], "STANDALONE")[CH22];
    check("CH22 195.0 bar 스파이크(> 150×1.15=172.5) → SENSOR_FAULT · 115% 초과 사유", () => {
      assert.strictEqual(spike.status, "SENSOR_FAULT");
      assert.ok(String(spike.faultReason).includes("115%"), `faultReason=${spike.faultReason}`);
    });
    const edgeOk = tick(rawAll({ 21: 1725 }), [CH22], "STANDALONE")[CH22];
    check("CH22 172.5 bar 경계(115% 이하) → SENSOR_FAULT 아님", () => {
      assert.notStrictEqual(edgeOk.status, "SENSOR_FAULT");
    });
    const edgeOver = tick(rawAll({ 21: 1726 }), [CH22], "STANDALONE")[CH22];
    check("CH22 172.6 bar(115% 초과) → SENSOR_FAULT", () => {
      assert.strictEqual(edgeOver.status, "SENSOR_FAULT");
      assert.ok(String(edgeOver.faultReason).includes("115%"));
    });
    tick(rawAll({ 21: 1200 }), [CH22], "STANDALONE");
  }
  // 2-4) 45 bar 이상 급락 (≤ 5.0 bar) → SENSOR_FAULT, 이후 0.0 bar 지속 시 교체필요로 복귀(고정 아님)
  {
    tick(rawAll({ 21: 1000 }), [CH22], "STANDALONE"); // 100.0 bar
    const drop = tick(rawAll({ 21: 0 }), [CH22], "STANDALONE")[CH22];
    check("CH22 100.0 → 0.0 bar 급락(-100 bar, ≤5 bar) → SENSOR_FAULT · 급락 사유", () => {
      assert.strictEqual(drop.status, "SENSOR_FAULT");
      assert.ok(String(drop.faultReason).includes("급락"), `faultReason=${drop.faultReason}`);
      assert.ok(String(drop.faultReason).includes("100.0"));
    });
    const seq = [];
    for (let i = 0; i < 5; i += 1) {
      seq.push(tick(rawAll({ 21: 0 }), [CH22], "STANDALONE")[CH22].status);
    }
    check("CH22 급락 후 0.0 bar 지속 → 최대 2틱 유지 뒤 DANGER 복귀 (폴트 고정 없음)", () => {
      assert.ok(seq.filter((s) => s === "SENSOR_FAULT").length <= 2, `seq=${seq.join(",")}`);
      assert.strictEqual(seq[seq.length - 1], "DANGER", `seq=${seq.join(",")}`);
      assert.ok(seq.slice(2).every((s) => s === "DANGER"), `seq=${seq.join(",")}`);
    });
    const after = [];
    for (let i = 0; i < 3; i += 1) {
      after.push(tick(rawAll({ 21: 0 }), [CH22], "STANDALONE")[CH22].status);
    }
    check("CH22 급락 표시 해제 뒤에도 0.0 bar는 계속 DANGER (재고장 없음)", () => {
      assert.deepStrictEqual(after, Array(3).fill("DANGER"));
    });
  }
  // 2-5) 급락 조건 경계 — 낙하 45 bar 미만이거나 결과가 5 bar 초과면 SENSOR_FAULT 아님
  {
    tick(rawAll({ 21: 1200 }), [CH22], "STANDALONE");
    const bigDropHighResult = tick(rawAll({ 21: 500 }), [CH22], "STANDALONE")[CH22]; // -70 bar지만 50 bar
    check("CH22 120.0 → 50.0 bar (-70 bar, 결과 5 bar 초과) → 급락 단선 아님", () => {
      assert.notStrictEqual(bigDropHighResult.status, "SENSOR_FAULT");
    });
    tick(rawAll({ 21: 400 }), [CH22], "STANDALONE"); // 40.0 bar
    const smallDrop = tick(rawAll({ 21: 0 }), [CH22], "STANDALONE")[CH22]; // -40 bar
    check("CH22 40.0 → 0.0 bar (-40 bar, 45 bar 미만) → 급락 단선 아님 · DANGER", () => {
      assert.notStrictEqual(smallDrop.status, "SENSOR_FAULT");
      assert.strictEqual(smallDrop.status, "DANGER");
    });
  }

  // ═══════════════════════════════════════════════════════════════════════
  console.log("3) 다른 채널(CH01·CH21)도 같은 규칙 — 특례 없음");
  // ═══════════════════════════════════════════════════════════════════════
  for (const idx of [0, CH21, CH22]) {
    const label = `CH-${String(idx + 1).padStart(2, "0")}`;
    tick(rawAll({ [idx]: 1200 }), [idx], "STANDALONE");
    const sp = tick(rawAll({ [idx]: 1950 }), [idx], "STANDALONE")[idx];
    tick(rawAll({ [idx]: 1200 }), [idx], "STANDALONE");
    const sg = tick(rawAll({ [idx]: -10 }), [idx], "PLC_LINKED", [idx])[idx];
    tick(rawAll({ [idx]: 1200 }), [idx], "STANDALONE");
    tick(rawAll({ [idx]: 1000 }), [idx], "STANDALONE");
    const dr = tick(rawAll({ [idx]: 0 }), [idx], "STANDALONE")[idx];
    tick(rawAll({ [idx]: 1200 }), [idx], "STANDALONE");
    check(`${label}: 스파이크·음수 raw(소진비트 ON)·급락 모두 SENSOR_FAULT (CH22와 동일 규칙)`, () => {
      assert.strictEqual(sp.status, "SENSOR_FAULT");
      assert.strictEqual(sg.status, "SENSOR_FAULT");
      assert.strictEqual(dr.status, "SENSOR_FAULT");
    });
  }

  // ═══════════════════════════════════════════════════════════════════════
  console.log("4) 소스 회귀 — CH22 전용 분기 제거 · mock-plc 문서화 · v2.32 스탬프 · package.json");
  // ═══════════════════════════════════════════════════════════════════════
  const engineSrc = readSrc("server", "lib", "smart-ai-engine.js");
  const mockSrc = readSrc("server", "mock-plc.js");
  const typesSrc = readSrc("src", "components", "dashboard", "types.ts");
  const pkg = JSON.parse(readSrc("package.json"));

  check("smart-ai-engine.js: CH22 전용 `idx === CHANNEL_COUNT - 1 && rawBar === 0` 분기 제거됨", () => {
    assert.strictEqual(engineSrc.includes("idx === CHANNEL_COUNT - 1"), false);
    assert.strictEqual(engineSrc.includes("4~20mA 전류 루프 단선 (0.0 bar 급락)"), false);
    assert.ok(engineSrc.includes("v2.32: 22번 채널 0.0 bar 전용 단선 분기는 제거"));
  });
  check("smart-ai-engine.js: faultHoldTicks는 실제 폴트 직후 0.0 bar에만 최대 2초 유지(감소·해제 로직 유지)", () => {
    assert.ok(engineSrc.includes("prev.faultHoldTicks = Math.max(2, Math.round(2 / pollIntervalSec));"));
    assert.ok(engineSrc.includes("} else if (prev.faultHoldTicks > 0 && valveState === 0 && rawBar === 0) {"));
    assert.ok(engineSrc.includes("prev.faultHoldTicks -= 1;"));
    assert.ok(engineSrc.includes("prev.faultHoldTicks = 0;"));
  });
  check("mock-plc.js: faultMode22 WIRE_BREAK는 0(0.0 bar) 반환 유지 + v2.32 의미 주석", () => {
    assert.ok(mockSrc.includes('if (faultMode22 === "WIRE_BREAK") return 0;'));
    assert.ok(mockSrc.includes('if (faultMode22 === "NOISE_SPIKE") return 1950;'));
    assert.ok(mockSrc.includes("v2.32: 0.0 bar는 더 이상 그 자체로 단선이 아닙니다"));
  });
  check("package.json: version 2.32.0 · test 스크립트에 cabinet-v232.test.mjs 포함", () => {
    assert.strictEqual(pkg.version, "2.32.0");
    assert.ok(pkg.scripts.test.includes("node tools/cabinet-v232.test.mjs"));
    assert.ok(pkg.scripts.test.includes("node tools/cabinet-v231.test.mjs"));
  });
  check("types.ts: APP_UPDATE_STAMP v2.32 스탬프 (22번 채널 통일 문구 · 기존 과충전/센서한계 문구 유지)", () => {
    assert.ok(typesSrc.includes('`v2.32 · 업데이트: ${BUILD_DATE_STAMP} (22번 채널 0.0 bar 단선 오판 제거'));
    assert.ok(typesSrc.includes("과충전/센서한계"));
    assert.ok(typesSrc.includes('|| "2027-01-02 12:00"'));
  });

  // ═══════════════════════════════════════════════════════════════════════
  console.log("5) 화면 표시 규칙(types.ts) — CH22 0.0 bar 교체필요 · 센서고장만 점검");
  // ═══════════════════════════════════════════════════════════════════════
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
  const { getCylinderDisplayState, APP_UPDATE_STAMP } = types;

  check("types.ts APP_UPDATE_STAMP 실제 값이 v2.32로 시작", () => {
    assert.ok(APP_UPDATE_STAMP.startsWith("v2.32 · 업데이트: "));
    assert.ok(APP_UPDATE_STAMP.includes("22번 채널"));
  });

  // 실제 evaluateChannels 결과를 화면 표시 함수에 그대로 넣어 확인
  rampDown([CH22], [1200, 600, 300, 100, 20], "STANDALONE");
  const dispOpen = getCylinderDisplayState(
    tick(rawAll({ 21: 0 }), [CH22], "STANDALONE")[CH22],
    "STANDALONE"
  );
  check("CH22 0.0 bar 공급중(OPEN) → 화면 '공급중' + tone REPLACE (점검/FAULT 아님)", () => {
    assert.strictEqual(dispOpen.label, "공급중");
    assert.strictEqual(dispOpen.tone, "REPLACE");
    assert.strictEqual(dispOpen.isOpen, true);
    assert.strictEqual(dispOpen.depleted, true);
  });
  const dispClosedCh = tick(rawAll({ 21: 0 }), [], "PLC_LINKED")[CH22];
  const dispClosed = getCylinderDisplayState(dispClosedCh, "PLC_LINKED");
  check("CH22 0.0 bar 대기(CLOSE) → 화면 '교체필요' + tone REPLACE", () => {
    assert.strictEqual(dispClosedCh.status, "SHUTOFF");
    assert.strictEqual(dispClosed.label, "교체필요");
    assert.strictEqual(dispClosed.tone, "REPLACE");
    assert.strictEqual(dispClosed.isOpen, false);
  });
  tick(rawAll({ 21: 1200 }), [CH22], "STANDALONE");
  const dispFaultCh = tick(rawAll({ 21: 1950 }), [CH22], "STANDALONE")[CH22];
  const dispFault = getCylinderDisplayState(dispFaultCh, "STANDALONE");
  check("CH22 진짜 센서고장(스파이크) → 화면 '점검' + tone FAULT", () => {
    assert.strictEqual(dispFaultCh.status, "SENSOR_FAULT");
    assert.strictEqual(dispFault.label, "점검");
    assert.strictEqual(dispFault.tone, "FAULT");
  });
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

console.log(`\ncabinet v2.32 테스트: 통과 ${passed}건 / 실패 ${failed}건`);
process.exit(failed === 0 ? 0 : 1);
