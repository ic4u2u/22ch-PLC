#!/usr/bin/env node
/**
 * 파일명: tools/pressure-percent.test.mjs
 * 역할: '공급압력 %'와 실린더 잔량 % 일치 회귀 테스트 (src/components/dashboard/types.ts)
 *
 *   실행: node tools/pressure-percent.test.mjs   (저장소 루트에서)
 *   현장 요구(박정호 님, 와이지원 인천2공장):
 *     "아세틸렌 공급압력은 17%인데 공급중 A실린더는 9%, 둘 같아야 하는 것 아닌가?"
 *     (최대압력 130 · 교체압력 2 · 예고압력 8 설정)
 *   → 상단 공급압력(formatChannelPressure)과 실린더 잔량(getPressurePercent)이
 *     모든 가스·모든 최대압력 설정에서 같은 값이어야 하고,
 *     Z-Factor 질량 보정값(realMassPct)은 어떤 최대압력에서도 NaN/Infinity가 되면 안 된다.
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const outDir = mkdtempSync(path.join(tmpdir(), "pressure-percent-test-"));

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
  const {
    formatChannelPressure,
    formatPressureByUnit,
    getPressurePercent,
    getPressureGraphicPercent,
    getGasPhysicsMeta,
  } = require(path.join(outDir, "types.js"));

  const ch = (over = {}) => ({
    pressureBar: 22.1,
    maxBar: 130,
    pressureUnavailable: false,
    ...over,
  });

  console.log("제보 조건 — 아세틸렌(C2H2) 22.1bar · 최대압력 130bar");
  check("상단 공급압력 % = 17", () => {
    assert.strictEqual(formatChannelPressure(ch({}), 3), "17");
  });
  check("실린더 잔량 % = 17 (상단과 일치)", () => {
    assert.strictEqual(getPressurePercent(22.1, 130), 17);
  });
  check("두 값이 문자열/숫자까지 동일", () => {
    assert.strictEqual(String(getPressurePercent(22.1, 130)), formatChannelPressure(ch({}), 3));
  });
  check("Z-Factor 질량실잔량도 17 (NaN 아님)", () => {
    const meta = getGasPhysicsMeta("C2H2", 22.1, 130);
    assert.strictEqual(meta.realMassPct, 17);
  });

  console.log("모든 가스·최대압력에서 상단 %와 실린더 % 일치");
  const gases = ["C2H2", "CH4", "P-CH4", "H2", "G-H2", "HE", "N2", "P-N2", "AR", "O2", "MIX"];
  const maxBars = [10, 25, 100, 130, 150, 200, 250, 300];
  const pressures = [0, 0.4, 2, 8, 22.1, 69, 120, 149.9, 130, 250, 300];
  for (const gas of gases) {
    check(`${gas} — 최대압력 ${maxBars.join("/")}bar 전 구간 일치`, () => {
      for (const maxBar of maxBars) {
        for (const pressureBar of pressures) {
          const top = formatChannelPressure(ch({ pressureBar, maxBar }), 3);
          const cyl = String(getPressurePercent(pressureBar, maxBar));
          assert.strictEqual(cyl, top, `${gas} ${pressureBar}/${maxBar} → ${top} vs ${cyl}`);
        }
      }
    });
  }

  console.log("경계값 — NaN/Infinity/음수 없음");
  check("최대압력 250·300bar에서도 질량실잔량이 0~100 정수", () => {
    for (const gas of gases) {
      for (const maxBar of [250, 300, 1000]) {
        for (const pressureBar of [0, 22.1, 130, 250, 300]) {
          const meta = getGasPhysicsMeta(gas, pressureBar, maxBar);
          assert.ok(
            Number.isFinite(meta.realMassPct) && meta.realMassPct >= 0 && meta.realMassPct <= 100,
            `${gas} ${pressureBar}/${maxBar} → ${meta.realMassPct}`
          );
          assert.ok(Number.isFinite(meta.zFactor), `${gas} ${pressureBar}/${maxBar} Z=${meta.zFactor}`);
        }
      }
    }
  });
  check("단선 raw 음수(-1.0bar) → 0%", () => {
    assert.strictEqual(getPressurePercent(-1, 130), 0);
    assert.strictEqual(formatChannelPressure(ch({ pressureBar: -1 }), 3), "0");
  });
  check("최대압력 0/NaN → 150bar 기준(기존과 동일)", () => {
    assert.strictEqual(getPressurePercent(75, 0), 50);
    assert.strictEqual(getPressurePercent(75, Number.NaN), 50);
    assert.strictEqual(formatPressureByUnit(75, 3, 0), "50");
  });
  // v2.30: 숫자 %의 100% 상한을 해제(과충전 압력이면 100% 초과 표시), 그래픽 전용 퍼센트는 0~100%로 클램프
  check("최대압력 초과 압력 → 100% 상한 해제(200/130 = 154%) · 그래픽 클램프는 100", () => {
    assert.strictEqual(getPressurePercent(200, 130), 154);
    assert.strictEqual(formatChannelPressure(ch({ pressureBar: 200, maxBar: 130 }), 3), "154");
    assert.strictEqual(getPressureGraphicPercent(200, 130), 100);
  });
  check("실측 미수신 → '--.-' (숫자 아님)", () => {
    assert.strictEqual(formatChannelPressure(ch({ pressureUnavailable: true }), 3), "--.-");
  });
  check("반올림 규칙 통일 (17.5 → 18)", () => {
    assert.strictEqual(getPressurePercent(17.5, 100), 18);
    assert.strictEqual(formatPressureByUnit(17.5, 3, 100), "18");
  });
} finally {
  rmSync(outDir, { recursive: true, force: true });
  console.log(`\n압력 % 일치 테스트: ${passed} 통과 / ${failed} 실패`);
  if (failed > 0) process.exitCode = 1;
}
