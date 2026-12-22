#!/usr/bin/env node
/**
 * 파일명: tools/depletion-mode.test.mjs
 * 역할: 소진경보 모드별 상태 표시 규칙(src/components/dashboard/types.ts) 회귀 테스트
 *
 *   실행: node tools/depletion-mode.test.mjs   (저장소 루트에서)
 *   v2.27 원칙 (페일세이프):
 *     - '소진경보 [단독]'은 실측 압력 임계(7bar/아세틸렌 5bar)와 운영상태 기준.
 *     - '소진경보 [PLC 연동]'은 PLC 소진경보 비트(M0000~M003D) OR 실측 압력이 교체압력 이하이면 소진.
 *       (PLC 비트가 꺼져 있어도 0.0 bar·저압 실린더를 '정상'으로 오표시하지 않는다.)
 *     - 공급/대기(밸브 OPEN/CLOSE)와 뽀글이·유체 흐름·공급압력은 두 모드 모두 동일하게 유지한다.
 *     - 센서 미연결(음수 raw, isUnwiredSensor)은 두 모드 모두 '미연결'로 표시하고 소진 판정에서 제외.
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
    isUnwiredSensor: false,
    ...over,
  });
  const state = (over, mode = "STANDALONE", options = {}) =>
    getCylinderDisplayState(baseCh(over), mode, options);

  console.log("단독(STANDALONE) — 공급/대기 유지 + 소진 판정만 압력 기준");
  check("밸브 OPEN + 압력 정상 → '공급중' (isOpen true, tone SUPPLY)", () => {
    const s = state({ valveState: 0, pressureBar: 69 });
    assert.strictEqual(s.label, "공급중");
    assert.strictEqual(s.tone, "SUPPLY");
    assert.strictEqual(s.isOpen, true);
  });
  check("밸브 CLOSE + 압력 정상 → '대기중' (isOpen false, tone STANDBY)", () => {
    const s = state({ valveState: 1, pressureBar: 69 });
    assert.strictEqual(s.label, "대기중");
    assert.strictEqual(s.tone, "STANDBY");
    assert.strictEqual(s.isOpen, false);
  });
  check("밸브 OPEN + 압력 5bar → '공급중' + tone REPLACE (뽀글이·흐름 유지, 교체필요 판정)", () => {
    const s = state({ valveState: 0, pressureBar: 5, status: "DANGER" });
    assert.strictEqual(s.label, "공급중");
    assert.strictEqual(s.tone, "REPLACE");
    assert.strictEqual(s.isOpen, true);
    assert.strictEqual(s.depleted, true);
  });
  check("밸브 CLOSE + 압력 5bar → '교체필요' (tone REPLACE)", () => {
    const s = state({ valveState: 1, pressureBar: 5, status: "SHUTOFF" });
    assert.strictEqual(s.label, "교체필요");
    assert.strictEqual(s.tone, "REPLACE");
    assert.strictEqual(s.isOpen, false);
  });
  check("PLC 소진경보 비트 ON 이어도 압력 정상이면 단독은 공급중·depleted false", () => {
    const s = state({ valveState: 0, pressureBar: 69, plcEmptyAlarm: true });
    assert.strictEqual(s.label, "공급중");
    assert.strictEqual(s.depleted, false);
    assert.strictEqual(s.isOpen, true);
  });
  check("예고압력(35bar) 이하 공급중 → '공급중' + tone WARN", () => {
    const s = state({ valveState: 0, pressureBar: 20, status: "WARN" });
    assert.strictEqual(s.label, "공급중");
    assert.strictEqual(s.tone, "WARN");
    assert.strictEqual(s.isOpen, true);
  });
  check("예고압력 이하 대기중 → '대기중' (PLC연동 대기중과 동일)", () => {
    const s = state({ valveState: 1, pressureBar: 20, status: "WARN" });
    assert.strictEqual(s.label, "대기중");
    assert.strictEqual(s.tone, "STANDBY");
  });
  check("점검중 → '점검중'(압력 소진보다 우선, isOpen false)", () => {
    const s = state({ valveState: 0, pressureBar: 5, operationStatus: "MAINTENANCE" });
    assert.strictEqual(s.label, "점검중");
    assert.strictEqual(s.tone, "MAINTENANCE");
    assert.strictEqual(s.inService, false);
    assert.strictEqual(s.isOpen, false);
  });
  check("사용안함 → '미사용' (isOpen false)", () => {
    const s = state({ valveState: 0, pressureBar: 5, operationStatus: "UNUSED" });
    assert.strictEqual(s.label, "미사용");
    assert.strictEqual(s.tone, "UNUSED");
    assert.strictEqual(s.isOpen, false);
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
  check("센서 미연결(음수 raw) → '미연결' (SENSOR_FAULT 상태여도 소진·점검 아님)", () => {
    const s = state({
      valveState: 0,
      pressureBar: 0,
      status: "SENSOR_FAULT",
      isUnwiredSensor: true,
    });
    assert.strictEqual(s.label, "미연결");
    assert.strictEqual(s.tone, "UNWIRED");
    assert.strictEqual(s.depleted, false);
    assert.strictEqual(s.isOpen, false);
  });

  console.log("PLC연동(PLC_LINKED) — 소진 판정 = PLC 소진비트 OR 실측 교체압력 이하 (v2.27 페일세이프)");
  check("밸브 OPEN + 압력 정상 → '공급중'(isOpen true)", () => {
    const s = state({ valveState: 0, pressureBar: 69 }, "PLC_LINKED");
    assert.strictEqual(s.label, "공급중");
    assert.strictEqual(s.isOpen, true);
    assert.strictEqual(s.tone, "SUPPLY");
  });
  check("밸브 CLOSE + 압력 5bar + PLC 소진비트 OFF → '교체필요'(페일세이프: 압력 기준 소진)", () => {
    const s = state(
      { valveState: 1, pressureBar: 5, status: "SHUTOFF", plcEmptyAlarm: false },
      "PLC_LINKED"
    );
    assert.strictEqual(s.label, "교체필요");
    assert.strictEqual(s.tone, "REPLACE");
    assert.strictEqual(s.depleted, true);
  });
  check("밸브 OPEN + 압력 5bar + PLC 소진비트 OFF → '공급중' + tone REPLACE(단독 모드와 동일)", () => {
    const s = state(
      { valveState: 0, pressureBar: 5, status: "DANGER", plcEmptyAlarm: false },
      "PLC_LINKED"
    );
    assert.strictEqual(s.label, "공급중");
    assert.strictEqual(s.tone, "REPLACE");
    assert.strictEqual(s.depleted, true);
    assert.strictEqual(s.isOpen, true);
  });
  check("밸브 CLOSE + PLC 소진비트 ON + 정상 압력(50bar) → '교체필요'", () => {
    const s = state(
      { valveState: 1, pressureBar: 50, status: "SHUTOFF", plcEmptyAlarm: true },
      "PLC_LINKED"
    );
    assert.strictEqual(s.label, "교체필요");
    assert.strictEqual(s.tone, "REPLACE");
    assert.strictEqual(s.depleted, true);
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
  check("센서 미연결(음수 raw)은 PLC연동에서도 '미연결' (0.0 Bar 정상 표시 안 함)", () => {
    const s = state(
      { valveState: 0, pressureBar: 0, status: "NORMAL", isUnwiredSensor: true },
      "PLC_LINKED"
    );
    assert.strictEqual(s.label, "미연결");
    assert.strictEqual(s.tone, "UNWIRED");
    assert.strictEqual(s.isOpen, false);
    assert.strictEqual(s.depleted, false);
  });

  console.log("소진 판정 헬퍼(isChannelDepleted)");
  check("단독: 압력 임계 이하만 소진", () => {
    assert.strictEqual(isChannelDepleted(baseCh({ pressureBar: 7 }), "STANDALONE"), true);
    assert.strictEqual(isChannelDepleted(baseCh({ pressureBar: 7.1 }), "STANDALONE"), false);
  });
  check("단독: 아세틸렌 교체기준 5bar", () => {
    assert.strictEqual(
      isChannelDepleted(baseCh({ pressureBar: 5, dangerBar: 5 }), "STANDALONE"),
      true
    );
    assert.strictEqual(
      isChannelDepleted(baseCh({ pressureBar: 5.1, dangerBar: 5 }), "STANDALONE"),
      false
    );
  });
  check("단독: PLC 소진비트는 무시", () => {
    assert.strictEqual(
      isChannelDepleted(baseCh({ pressureBar: 69, plcEmptyAlarm: true }), "STANDALONE"),
      false
    );
  });
  check("PLC연동: PLC 소진비트 OR 실측 압력 임계 이하 (페일세이프)", () => {
    assert.strictEqual(
      isChannelDepleted(baseCh({ pressureBar: 7, plcEmptyAlarm: false }), "PLC_LINKED"),
      true
    );
    assert.strictEqual(
      isChannelDepleted(baseCh({ pressureBar: 7.1, plcEmptyAlarm: false }), "PLC_LINKED"),
      false
    );
    assert.strictEqual(
      isChannelDepleted(baseCh({ pressureBar: 50, plcEmptyAlarm: true }), "PLC_LINKED"),
      true
    );
    assert.strictEqual(
      isChannelDepleted(baseCh({ pressureBar: 50, plcEmptyAlarm: false }), "PLC_LINKED"),
      false
    );
    assert.strictEqual(
      isChannelDepleted(baseCh({ pressureBar: 120, plcEmptyAlarm: true }), "PLC_LINKED"),
      true
    );
  });
  check("PLC연동: 아세틸렌 교체기준 5bar — 실측 5bar 이하는 소진, 5.1bar는 정상", () => {
    assert.strictEqual(
      isChannelDepleted(
        baseCh({ pressureBar: 5, dangerBar: 5, plcEmptyAlarm: false }),
        "PLC_LINKED"
      ),
      true
    );
    assert.strictEqual(
      isChannelDepleted(
        baseCh({ pressureBar: 5.1, dangerBar: 5, plcEmptyAlarm: false }),
        "PLC_LINKED"
      ),
      false
    );
  });
  check("실측 미수신(pressureUnavailable)은 두 모드 모두 소진 아님", () => {
    for (const mode of ["STANDALONE", "PLC_LINKED"]) {
      assert.strictEqual(
        isChannelDepleted(baseCh({ pressureBar: 0, pressureUnavailable: true }), mode),
        false,
        mode
      );
    }
  });
  check("센서 미연결(음수 raw)은 두 모드 모두 소진 아님", () => {
    assert.strictEqual(
      isChannelDepleted(baseCh({ pressureBar: 0, isUnwiredSensor: true }), "STANDALONE"),
      false
    );
    assert.strictEqual(
      isChannelDepleted(
        baseCh({ pressureBar: 0, isUnwiredSensor: true, plcEmptyAlarm: true }),
        "PLC_LINKED"
      ),
      false
    );
  });

  console.log("회귀(v2.27) — 외부 캐비넷 5뱅크 0.0 Bar: 단독·PLC연동 동일 표시(정상 오표시 금지)");
  const cabinetBanks = [
    { name: "메탄(N5)", dangerBar: 7 },
    { name: "메탄(N35)", dangerBar: 7 },
    { name: "수소(N5)", dangerBar: 7 },
    { name: "혼합가스(Ar+H2)", dangerBar: 7 },
    { name: "아세틸렌(N5)", dangerBar: 5 },
  ];
  cabinetBanks.forEach(({ name, dangerBar }) => {
    check(`${name}: A(공급중, 0.0 Bar, plcEmptyAlarm=false) — 두 모드 모두 '공급중' + REPLACE`, () => {
      for (const mode of ["STANDALONE", "PLC_LINKED"]) {
        const s = state(
          { valveState: 0, pressureBar: 0, dangerBar, status: "DANGER", plcEmptyAlarm: false },
          mode
        );
        assert.strictEqual(s.label, "공급중", mode);
        assert.strictEqual(s.tone, "REPLACE", mode);
        assert.strictEqual(s.depleted, true, mode);
        assert.strictEqual(s.isOpen, true, mode);
      }
    });
    check(`${name}: B(대기중, 0.0 Bar, plcEmptyAlarm=false) — 두 모드 모두 '교체필요' + REPLACE`, () => {
      for (const mode of ["STANDALONE", "PLC_LINKED"]) {
        const s = state(
          { valveState: 1, pressureBar: 0, dangerBar, status: "SHUTOFF", plcEmptyAlarm: false },
          mode
        );
        assert.strictEqual(s.label, "교체필요", mode);
        assert.strictEqual(s.tone, "REPLACE", mode);
        assert.strictEqual(s.depleted, true, mode);
        assert.strictEqual(s.isOpen, false, mode);
      }
    });
  });
  check("PLC연동: PLC 소진비트 ON + 음수 raw(isUnwiredSensor=false, status SENSOR_FAULT) → '점검'/FAULT", () => {
    const s = state(
      {
        valveState: 0,
        pressureBar: 0,
        status: "SENSOR_FAULT",
        plcEmptyAlarm: true,
        isUnwiredSensor: false,
      },
      "PLC_LINKED"
    );
    assert.strictEqual(s.label, "점검");
    assert.strictEqual(s.tone, "FAULT");
  });
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

console.log(`\n소진경보 모드 표시 규칙 테스트: 통과 ${passed}건 / 실패 ${failed}건`);
process.exit(failed === 0 ? 0 : 1);
