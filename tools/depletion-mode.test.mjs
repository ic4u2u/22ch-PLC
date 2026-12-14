#!/usr/bin/env node
/**
 * 파일명: tools/depletion-mode.test.mjs
 * 역할: 소진경보 모드별 상태 표시 규칙(src/components/dashboard/types.ts) 회귀 테스트
 *
 *   실행: node tools/depletion-mode.test.mjs   (저장소 루트에서)
 *   현장 요구(박정호 님, 와이지원 인천2공장):
 *     "단독이면 22뱅크 압력 값만 참조하고 소진 정보, 밸브 open/close 무시 바람"
 *   → 단독(STANDALONE)에서는 (1) PLC 소진경보 비트, (2) 밸브 open/close, (3) 공급 스위치 비트를
 *     표시 판정에 쓰지 않고, 압력값과 사용자가 지정한 운영상태만 쓴다.
 *   → PLC연동(PLC_LINKED)은 기존 동작(밸브 + PLC 소진경보 비트) 그대로여야 한다.
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const outDir = mkdtempSync(path.join(tmpdir(), "depletion-mode-test-"));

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
  const { getCylinderDisplayState, isChannelDepleted } = require(
    path.join(outDir, "types.js")
  );

  /** 테스트용 채널 기본값 (O2, 교체압력 7bar, 예고압력 35bar) */
  const baseCh = (over = {}) => ({
    valveState: 1,
    status: "NORMAL",
    pressureBar: 69,
    dangerBar: 7,
    warnBar: 35,
    plcEmptyAlarm: false,
    operationStatus: "NORMAL",
    pressureUnavailable: false,
    ...over,
  });
  const state = (over, mode = "STANDALONE", options = {}) =>
    getCylinderDisplayState(baseCh(over), mode, options);

  console.log("단독(STANDALONE) — 압력값만 참조");
  check("밸브 OPEN + 압력 정상 → '정상'(공급중 아님)", () => {
    const s = state({ valveState: 0, pressureBar: 69 });
    assert.strictEqual(s.label, "정상");
    assert.strictEqual(s.tone, "NORMAL");
    assert.strictEqual(s.isOpen, false);
  });
  check("밸브 CLOSE + 압력 정상 → '정상'", () => {
    const s = state({ valveState: 1, pressureBar: 69 });
    assert.strictEqual(s.label, "정상");
  });
  check("밸브 OPEN + 압력 7bar 이하 → '교체필요'", () => {
    const s = state({ valveState: 0, pressureBar: 5, status: "DANGER" });
    assert.strictEqual(s.label, "교체필요");
    assert.strictEqual(s.tone, "REPLACE");
    assert.strictEqual(s.isOpen, false);
  });
  check("밸브 CLOSE + 압력 7bar 이하 → '교체필요'(밸브와 무관)", () => {
    const s = state({ valveState: 1, pressureBar: 5, status: "SHUTOFF" });
    assert.strictEqual(s.label, "교체필요");
  });
  check("PLC 소진경보 비트 ON 이어도 압력 정상이면 '정상'", () => {
    const s = state({ valveState: 0, pressureBar: 69, plcEmptyAlarm: true });
    assert.strictEqual(s.label, "정상");
    assert.strictEqual(s.depleted, false);
  });
  check("예고압력(35bar) 이하 → '주의'", () => {
    const s = state({ pressureBar: 20, status: "WARN" });
    assert.strictEqual(s.label, "주의");
    assert.strictEqual(s.tone, "WARN");
  });
  check("점검중 → '점검중'(압력 소진보다 우선)", () => {
    const s = state({ pressureBar: 5, operationStatus: "MAINTENANCE" });
    assert.strictEqual(s.label, "점검중");
    assert.strictEqual(s.tone, "MAINTENANCE");
    assert.strictEqual(s.inService, false);
  });
  check("사용안함 → '미사용'", () => {
    const s = state({ pressureBar: 5, operationStatus: "UNUSED" });
    assert.strictEqual(s.label, "미사용");
    assert.strictEqual(s.tone, "UNUSED");
  });
  check("실측 미수신 → '실측대기'", () => {
    const s = state({ pressureUnavailable: true });
    assert.strictEqual(s.label, "실측대기");
    assert.strictEqual(s.tone, "WAITING");
    const s2 = getCylinderDisplayState(baseCh(), "STANDALONE", { unavailable: true });
    assert.strictEqual(s2.label, "실측대기");
  });
  check("센서 이상 → '점검'", () => {
    const s = state({ status: "SENSOR_FAULT" });
    assert.strictEqual(s.label, "점검");
    assert.strictEqual(s.tone, "FAULT");
  });

  console.log("PLC연동(PLC_LINKED) — 기존 동작 유지");
  check("밸브 OPEN + 압력 정상 → '공급중'(isOpen true)", () => {
    const s = state({ valveState: 0, pressureBar: 69 }, "PLC_LINKED");
    assert.strictEqual(s.label, "공급중");
    assert.strictEqual(s.isOpen, true);
    assert.strictEqual(s.tone, "SUPPLY");
  });
  check("밸브 CLOSE + 압력 5bar + PLC 소진비트 OFF → '대기중'(압력 소진 무시)", () => {
    const s = state(
      { valveState: 1, pressureBar: 5, status: "SHUTOFF", plcEmptyAlarm: false },
      "PLC_LINKED"
    );
    assert.strictEqual(s.label, "대기중");
    assert.strictEqual(s.tone, "STANDBY");
  });
  check("밸브 CLOSE + PLC 소진비트 ON → '교체필요'", () => {
    const s = state(
      { valveState: 1, pressureBar: 69, status: "SHUTOFF", plcEmptyAlarm: true },
      "PLC_LINKED"
    );
    assert.strictEqual(s.label, "교체필요");
    assert.strictEqual(s.tone, "REPLACE");
  });
  check("밸브 OPEN + PLC 소진비트 ON → 문구 '공급중', 톤 REPLACE(경고색)", () => {
    const s = state(
      { valveState: 0, pressureBar: 69, plcEmptyAlarm: true },
      "PLC_LINKED"
    );
    assert.strictEqual(s.label, "공급중");
    assert.strictEqual(s.tone, "REPLACE");
    assert.strictEqual(s.isOpen, true);
  });
  check("PLC연동에서는 운영상태(점검중/사용안함)를 적용하지 않음", () => {
    const s = state(
      { valveState: 0, operationStatus: "MAINTENANCE" },
      "PLC_LINKED"
    );
    assert.strictEqual(s.inService, true);
    assert.notStrictEqual(s.tone, "MAINTENANCE");
  });

  console.log("소진 판정 헬퍼(isChannelDepleted)");
  check("단독: 압력 임계 이하만 소진", () => {
    assert.strictEqual(isChannelDepleted(baseCh({ pressureBar: 7 }), "STANDALONE"), true);
    assert.strictEqual(isChannelDepleted(baseCh({ pressureBar: 7.1 }), "STANDALONE"), false);
  });
  check("단독: PLC 소진비트는 무시", () => {
    assert.strictEqual(
      isChannelDepleted(baseCh({ pressureBar: 69, plcEmptyAlarm: true }), "STANDALONE"),
      false
    );
  });
  check("PLC연동: PLC 소진비트만 본다", () => {
    assert.strictEqual(
      isChannelDepleted(baseCh({ pressureBar: 5, plcEmptyAlarm: false }), "PLC_LINKED"),
      false
    );
    assert.strictEqual(
      isChannelDepleted(baseCh({ pressureBar: 120, plcEmptyAlarm: true }), "PLC_LINKED"),
      true
    );
  });
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

console.log(`\n소진경보 모드 표시 규칙 테스트: 통과 ${passed}건 / 실패 ${failed}건`);
process.exit(failed === 0 ? 0 : 1);
