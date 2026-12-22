#!/usr/bin/env node
/**
 * 파일명: tools/standalone-supply.test.mjs
 * 역할: v2.26 회귀 테스트 — 단독/PLC연동 모드에서 '공급압력' 선택과 공급/대기 표시가 같아야 한다.
 *
 *   실행: node tools/standalone-supply.test.mjs   (저장소 루트에서)
 *   재현 증상(박정호 님, v2.25): 단독으로 바꾸면 상단 공급압력이 공급중 실린더(84.9 Bar)가 아니라
 *   A/B 중 큰 값(Math.max, 120.2 Bar)으로 점프하고, 공급/대기 표시와 뽀글이가 사라졌다.
 *   → pickActiveSupplyChannel()이 두 모드 모두 '실제 공급중(밸브 OPEN)' 실린더를 고르고,
 *     공급중 실린더가 없을 때만 사용 가능한 대기 실린더로 폴백하는지 검증한다.
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const outDir = mkdtempSync(path.join(tmpdir(), "standalone-supply-test-"));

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

  const require = createRequire(import.meta.url);
  const { getCylinderDisplayState, pickActiveSupplyChannel } = require(
    path.join(outDir, "types.js")
  );

  const baseCh = (over = {}) => ({
    valveState: 1,
    status: "NORMAL",
    pressureBar: 69,
    dangerBar: 7,
    warnBar: 35,
    plcEmptyAlarm: false,
    operationStatus: "NORMAL",
    pressureUnavailable: false,
    isUnwiredSensor: false,
    ...over,
  });

  console.log("공급압력 선택 — 모드 토글 시 점프 없음 (재현 증상)");
  check("A 공급중 84.9bar · B 대기 120.2bar → 단독·PLC연동 모두 A(84.9) 선택", () => {
    const chA = baseCh({ valveState: 0, pressureBar: 84.9 });
    const chB = baseCh({ valveState: 1, pressureBar: 120.2 });
    const solo = pickActiveSupplyChannel(chA, chB, "STANDALONE");
    const plc = pickActiveSupplyChannel(chA, chB, "PLC_LINKED");
    assert.strictEqual(solo.side, "A");
    assert.strictEqual(plc.side, "A");
    assert.strictEqual(solo.channel.pressureBar, 84.9);
    assert.strictEqual(plc.channel.pressureBar, 84.9);
    assert.strictEqual(solo.isSupply, true);
    assert.strictEqual(plc.isSupply, true);
  });
  check("B 공급중 40.8bar · A 대기 118.8bar → 단독·PLC연동 모두 B(40.8) 선택", () => {
    const chA = baseCh({ valveState: 1, pressureBar: 118.8 });
    const chB = baseCh({ valveState: 0, pressureBar: 40.8 });
    const solo = pickActiveSupplyChannel(chA, chB, "STANDALONE");
    const plc = pickActiveSupplyChannel(chA, chB, "PLC_LINKED");
    assert.strictEqual(solo.side, "B");
    assert.strictEqual(plc.side, "B");
    assert.strictEqual(solo.channel.pressureBar, 40.8);
    assert.strictEqual(plc.channel.pressureBar, 40.8);
  });
  check("질소(N5)·질소(N35)·헬륨(N5)·아르곤(N5) 4뱅크 — 두 모드 선택 실린더·압력 완전 일치", () => {
    const cases = [
      [84.9, 120.2, 0, "A"],
      [84.2, 112.9, 0, "A"],
      [118.8, 40.8, 1, "B"],
      [118.4, 55.4, 1, "B"],
    ];
    for (const [pA, pB, openSide, expectSide] of cases) {
      const chA = baseCh({ valveState: openSide === 0 ? 0 : 1, pressureBar: pA });
      const chB = baseCh({ valveState: openSide === 1 ? 0 : 1, pressureBar: pB });
      const solo = pickActiveSupplyChannel(chA, chB, "STANDALONE");
      const plc = pickActiveSupplyChannel(chA, chB, "PLC_LINKED");
      assert.strictEqual(solo.side, expectSide);
      assert.strictEqual(plc.side, expectSide);
      assert.strictEqual(solo.channel.pressureBar, plc.channel.pressureBar);
    }
  });
  check("양쪽 밸브 모두 닫힘 → 안전 폴백(사용 가능한 A), isFallback true · 두 모드 동일", () => {
    const chA = baseCh({ valveState: 1, pressureBar: 90 });
    const chB = baseCh({ valveState: 1, pressureBar: 140 });
    const solo = pickActiveSupplyChannel(chA, chB, "STANDALONE");
    const plc = pickActiveSupplyChannel(chA, chB, "PLC_LINKED");
    assert.strictEqual(solo.side, "A");
    assert.strictEqual(plc.side, "A");
    assert.strictEqual(solo.isFallback, true);
    assert.strictEqual(solo.isSupply, false);
    assert.strictEqual(plc.isFallback, true);
    assert.strictEqual(solo.channel.pressureBar, plc.channel.pressureBar);
  });
  check("공급중 A가 점검중(단독)이면 B 대기로 폴백", () => {
    const chA = baseCh({ valveState: 0, pressureBar: 84.9, operationStatus: "MAINTENANCE" });
    const chB = baseCh({ valveState: 1, pressureBar: 120.2 });
    const solo = pickActiveSupplyChannel(chA, chB, "STANDALONE");
    assert.strictEqual(solo.side, "B");
    assert.strictEqual(solo.isSupply, false);
    assert.strictEqual(solo.displayA.isOpen, false);
  });
  check("공급중 A가 미사용(단독)이면 B로 폴백", () => {
    const chA = baseCh({ valveState: 0, pressureBar: 84.9, operationStatus: "UNUSED" });
    const chB = baseCh({ valveState: 0, pressureBar: 120.2 });
    const solo = pickActiveSupplyChannel(chA, chB, "STANDALONE");
    assert.strictEqual(solo.side, "B");
    assert.strictEqual(solo.isSupply, true);
  });
  check("A가 실측 미수신이면 B 공급중 선택", () => {
    const chA = baseCh({ valveState: 0, pressureBar: 84.9, pressureUnavailable: true });
    const chB = baseCh({ valveState: 0, pressureBar: 120.2 });
    const solo = pickActiveSupplyChannel(chA, chB, "STANDALONE");
    assert.strictEqual(solo.side, "B");
    assert.strictEqual(solo.isSupply, true);
  });
  check("A·B 모두 실측 미수신 → A 폴백, unavailable 표시", () => {
    const chA = baseCh({ valveState: 0, pressureUnavailable: true });
    const chB = baseCh({ valveState: 1, pressureUnavailable: true });
    const solo = pickActiveSupplyChannel(chA, chB, "STANDALONE");
    assert.strictEqual(solo.side, "A");
    assert.strictEqual(solo.displayA.unavailable, true);
  });
  check("A가 미연결(음수 raw)이면 공급중이어도 선택하지 않고 B 공급중 선택", () => {
    const chA = baseCh({ valveState: 0, pressureBar: 0, isUnwiredSensor: true });
    const chB = baseCh({ valveState: 0, pressureBar: 120.2 });
    const solo = pickActiveSupplyChannel(chA, chB, "STANDALONE");
    assert.strictEqual(solo.side, "B");
    assert.strictEqual(solo.isSupply, true);
  });
  check("A·B 모두 미연결이면 A 폴백 — tone UNWIRED(미연결)", () => {
    const chA = baseCh({ valveState: 0, pressureBar: 0, isUnwiredSensor: true });
    const chB = baseCh({ valveState: 1, pressureBar: 0, isUnwiredSensor: true });
    for (const mode of ["STANDALONE", "PLC_LINKED"]) {
      const pick = pickActiveSupplyChannel(chA, chB, mode);
      assert.strictEqual(pick.side, "A");
      assert.strictEqual(pick.displayA.tone, "UNWIRED");
      assert.strictEqual(pick.displayB.tone, "UNWIRED");
    }
  });
  check("아세틸렌 5bar 공급중 → 단독 REPLACE(교체필요) + isOpen true 유지", () => {
    const chA = baseCh({ valveState: 0, pressureBar: 5, dangerBar: 5, status: "DANGER" });
    const chB = baseCh({ valveState: 1, pressureBar: 24 });
    const solo = pickActiveSupplyChannel(chA, chB, "STANDALONE");
    assert.strictEqual(solo.side, "A");
    assert.strictEqual(solo.isSupply, true);
    assert.strictEqual(solo.displayA.tone, "REPLACE");
    assert.strictEqual(solo.displayA.label, "공급중");
  });

  console.log("getCylinderDisplayState — 두 모드 공급/대기 일치");
  check("밸브 상태가 같으면 단독·PLC연동 모두 같은 isOpen/label(가압 정상 구간)", () => {
    for (const valveState of [0, 1]) {
      const ch = baseCh({ valveState, pressureBar: 84.9 });
      const solo = getCylinderDisplayState(ch, "STANDALONE");
      const plc = getCylinderDisplayState(ch, "PLC_LINKED");
      assert.strictEqual(solo.isOpen, plc.isOpen);
      assert.strictEqual(solo.label, plc.label);
    }
  });
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

console.log(`\n단독/PLC연동 공급압력·공급/대기 일치 테스트: 통과 ${passed}건 / 실패 ${failed}건`);
process.exit(failed === 0 ? 0 : 1);
