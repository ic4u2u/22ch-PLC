#!/usr/bin/env node
/**
 * 파일명: tools/cabinet-v231.test.mjs
 * 역할: v2.31 회귀 테스트 — 과충전/센서한계 카드 배경 구분 · 공급압력 숫자 강조 규칙 · 대기 배지 Bar 문구 제거
 *
 *   실행: node tools/cabinet-v231.test.mjs   (저장소 루트에서, better-sqlite3 불필요)
 *
 *   1) 카드 배경 톤(getPressureCardTone): 과충전 → "OVERCHARGE" · 센서한계 → "SENSOR_LIMIT" (센서한계 우선)
 *   2) 카드 배경 클래스: 과충전은 기본 어두운 배경 + 빨간 테두리·링(전체 빨간 배경 아님),
 *      센서한계는 기존 DANGER와 같은 카드 전체 빨간 그라데이션
 *   3) 공급압력 숫자 강조(shouldHighlightSupplyPressure): 기존 DANGER 규칙 유지 +
 *      센서한계 또는 '실제 공급 중인 채널'의 과충전일 때만 (A 공급중·B만 과충전이면 강조 안 함)
 *   4) 대기 실린더 배지 압력 문구: Bar(기본)·% 단위 → 숫자만("148.0"/"50.0"), PSI/MPa는 단위 문구 유지
 *   5) 소스 회귀: SimpleMonitorView / WallboardCompactCard 분기 순서 · v2.31 스탬프 · package.json
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const outDir = mkdtempSync(path.join(tmpdir(), "cabinet-v231-test-"));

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
    getCylinderPressureAlert,
    getPressureCardTone,
    SENSOR_LIMIT_CARD_CLASS,
    OVERCHARGE_CARD_CLASS,
    shouldHighlightSupplyPressure,
    getStandbyPressureBadgeText,
    getCylinderBadgeLayout,
    APP_UPDATE_STAMP,
  } = types;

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

  // ═══════════════════════════════════════════════════════════════════════
  console.log("1) 카드 배경 톤 — 과충전(OVERCHARGE) vs 센서한계(SENSOR_LIMIT)");
  // ═══════════════════════════════════════════════════════════════════════
  const normal = getCylinderPressureAlert(mkCh({ pressureBar: 100.0, status: "NORMAL", valveState: 0 }));
  const overcharge = getCylinderPressureAlert(mkCh({ pressureBar: 158.0 })); // >157.5, <160.0
  const sensorLimit = getCylinderPressureAlert(mkCh({ pressureBar: 160.0 })); // >=160.0

  check("판정 전제: 158.0 bar → 과충전(센서한계 아님) · 160.0 bar → 센서한계", () => {
    assert.strictEqual(overcharge.kind, "OVERCHARGE");
    assert.strictEqual(overcharge.sensorLimit, false);
    assert.strictEqual(sensorLimit.kind, "SENSOR_LIMIT");
    assert.strictEqual(sensorLimit.sensorLimit, true);
  });
  check("getPressureCardTone: 과충전만 있으면 \"OVERCHARGE\" · 센서한계만 있으면 \"SENSOR_LIMIT\"", () => {
    assert.strictEqual(getPressureCardTone([overcharge]), "OVERCHARGE");
    assert.strictEqual(getPressureCardTone([sensorLimit]), "SENSOR_LIMIT");
    assert.strictEqual(getPressureCardTone([normal, overcharge]), "OVERCHARGE");
    assert.strictEqual(getPressureCardTone([overcharge, normal]), "OVERCHARGE");
  });
  check("getPressureCardTone: 과충전과 센서한계가 함께 있으면 센서한계 우선 · 경고 없으면 null", () => {
    assert.strictEqual(getPressureCardTone([overcharge, sensorLimit]), "SENSOR_LIMIT");
    assert.strictEqual(getPressureCardTone([sensorLimit, overcharge]), "SENSOR_LIMIT");
    assert.strictEqual(getPressureCardTone([normal, normal]), null);
    assert.strictEqual(getPressureCardTone([]), null);
  });
  check("하부 6번 뱅크(센서상한 206.7): 160.0 bar → 과충전만(full red 아님) · 206.7 bar → 센서한계", () => {
    const b6Over = getCylinderPressureAlert(mkCh({ bankId: "BANK-06", id: 11, pressureBar: 160.0 }));
    const b6Limit = getCylinderPressureAlert(mkCh({ bankId: "BANK-06", id: 11, pressureBar: 206.7 }));
    assert.strictEqual(getPressureCardTone([b6Over]), "OVERCHARGE");
    assert.strictEqual(getPressureCardTone([b6Limit]), "SENSOR_LIMIT");
  });

  // ═══════════════════════════════════════════════════════════════════════
  console.log("2) 카드 배경 클래스 — 과충전은 어두운 배경 + 빨간 테두리, 센서한계는 전체 빨간 그라데이션");
  // ═══════════════════════════════════════════════════════════════════════
  check("과충전 카드: border-rose-500 + 기본 어두운 배경(변경 없음) + 빨간 링, 전체 빨간 배경 클래스 없음", () => {
    assert.ok(OVERCHARGE_CARD_CLASS.includes("border-rose-500"));
    assert.ok(OVERCHARGE_CARD_CLASS.includes("ring-2 ring-rose-500/70"));
    assert.ok(OVERCHARGE_CARD_CLASS.includes("bg-gradient-to-b from-[#0e203d] via-[#091529] to-[#040a16]"));
    assert.strictEqual(OVERCHARGE_CARD_CLASS.includes("from-rose-950"), false);
    assert.strictEqual(OVERCHARGE_CARD_CLASS.includes("via-rose-950"), false);
    assert.strictEqual(OVERCHARGE_CARD_CLASS.includes("from-red-"), false);
  });
  check("센서한계 카드: 기존 DANGER와 같은 전체 빨간 그라데이션(border-rose-500 · from-rose-950/70 via-slate-900)", () => {
    assert.strictEqual(
      SENSOR_LIMIT_CARD_CLASS,
      "border-rose-500 bg-gradient-to-b from-rose-950/70 via-slate-900 to-slate-950 ring-1 ring-rose-500/70"
    );
    assert.ok(SENSOR_LIMIT_CARD_CLASS.includes("from-rose-950/70 via-slate-900 to-slate-950"));
  });
  check("두 카드 배경 클래스는 서로 다르다 (과충전 ≠ 센서한계)", () => {
    assert.notStrictEqual(OVERCHARGE_CARD_CLASS, SENSOR_LIMIT_CARD_CLASS);
    assert.notStrictEqual(
      OVERCHARGE_CARD_CLASS.replace(/ring-\d+/g, ""),
      SENSOR_LIMIT_CARD_CLASS.replace(/ring-\d+/g, "")
    );
  });

  // ═══════════════════════════════════════════════════════════════════════
  console.log("3) 상단 공급압력 숫자 강조 — 실제 공급 중인 채널 과충전 / 센서한계 / 기존 DANGER");
  // ═══════════════════════════════════════════════════════════════════════
  const base = {
    hasDanger: false,
    activeStatusDanger: false,
    hasSensorLimit: false,
    activeIsSupply: true,
    activeOvercharge: false,
  };
  check("A 공급중(정상)·B만 과충전: 공급 채널은 과충전 아님 → 공급압력 숫자 강조 안 함", () => {
    assert.strictEqual(
      shouldHighlightSupplyPressure({ ...base, activeIsSupply: true, activeOvercharge: false }),
      false
    );
  });
  check("B가 실제 공급중(밸브 OPEN)이면서 과충전 → 공급압력 숫자 강조", () => {
    assert.strictEqual(
      shouldHighlightSupplyPressure({ ...base, activeIsSupply: true, activeOvercharge: true }),
      true
    );
  });
  check("공급중인 채널이 없고(폴백) 대기 실린더만 과충전 → 숫자 강조 안 함", () => {
    assert.strictEqual(
      shouldHighlightSupplyPressure({ ...base, activeIsSupply: false, activeOvercharge: true }),
      false
    );
  });
  check("센서한계(>= sensorMaxBar)는 실제 위험 → 공급압력 숫자 강조", () => {
    assert.strictEqual(
      shouldHighlightSupplyPressure({ ...base, hasSensorLimit: true, activeIsSupply: false }),
      true
    );
  });
  check("기존 DANGER 규칙 유지: hasDanger 또는 표시 채널 DANGER → 강조", () => {
    assert.strictEqual(shouldHighlightSupplyPressure({ ...base, hasDanger: true }), true);
    assert.strictEqual(shouldHighlightSupplyPressure({ ...base, activeStatusDanger: true }), true);
  });
  check("아무 경고 없음 → 강조 안 함", () => {
    assert.strictEqual(shouldHighlightSupplyPressure({ ...base, activeIsSupply: false }), false);
    assert.strictEqual(shouldHighlightSupplyPressure(base), false);
  });

  // ═══════════════════════════════════════════════════════════════════════
  console.log("4) 대기 실린더 배지 압력 문구 — Bar 단위 문구 제거(숫자만) · PSI/MPa 단위 문구 유지");
  // ═══════════════════════════════════════════════════════════════════════
  check("Bar(기본) 대기 148.0 bar → \"148.0\" · 50.0 bar → \"50.0\" (\"Bar\" 없음)", () => {
    const t148 = getStandbyPressureBadgeText(mkCh({ pressureBar: 148.0 }), "STANDALONE", 1);
    const t50 = getStandbyPressureBadgeText(mkCh({ pressureBar: 50.0 }), "STANDALONE", 1);
    assert.strictEqual(t148, "148.0");
    assert.strictEqual(t50, "50.0");
    assert.strictEqual(t148.includes("Bar"), false);
  });
  check("% 단위(3)일 때도 bar 숫자만(\"148.0\") — \"Bar\"·\"%\" 문구 없음", () => {
    const t = getStandbyPressureBadgeText(mkCh({ pressureBar: 148.0 }), "STANDALONE", 3);
    assert.strictEqual(t, "148.0");
    assert.strictEqual(t.includes("Bar"), false);
    assert.strictEqual(t.includes("%"), false);
  });
  check("PSI/MPa 단위는 단위 혼동 방지를 위해 기존처럼 단위 문구 유지", () => {
    const ch = mkCh({ pressureBar: 50.0 });
    assert.strictEqual(getStandbyPressureBadgeText(ch, "STANDALONE", 0), "725 PSI");
    assert.strictEqual(getStandbyPressureBadgeText(ch, "STANDALONE", 2), "5.00 MPa");
  });
  check("배지 배치: 대기중 과충전 158.0 bar → 위줄 \"158.0\" · 아래줄 \"105%\" · 태그 \"과충전\"", () => {
    const layout = getCylinderBadgeLayout(mkCh({ pressureBar: 158.0 }), "STANDALONE", 1, "105%");
    assert.strictEqual(layout.topText, "158.0");
    assert.strictEqual(layout.bottomText, "105%");
    assert.strictEqual(layout.alertLabel, "과충전");
  });
  check("대기중 정상 148.0 bar → 위줄 \"148.0\" · 아래줄 \"99%\" · 경고 없음", () => {
    const layout = getCylinderBadgeLayout(mkCh({ pressureBar: 148.0 }), "STANDALONE", 1, "99%");
    assert.strictEqual(layout.topText, "148.0");
    assert.strictEqual(layout.bottomText, "99%");
    assert.strictEqual(layout.alertLabel, null);
  });

  // ═══════════════════════════════════════════════════════════════════════
  console.log("5) 소스 회귀 — 카드 배경 분기 · 공급압력 강조 · 캡슐 폭 · 버전 스탬프");
  // ═══════════════════════════════════════════════════════════════════════
  const simpleSrc = readSrc("src", "components", "dashboard", "SimpleMonitorView.tsx");
  const wallboardSrc = readSrc("src", "components", "dashboard", "WallboardCompactCard.tsx");
  const bankCanvasSrc = readSrc("src", "components", "dashboard", "ThreeBankAssemblyCanvas.tsx");
  const typesSrc = readSrc("src", "components", "dashboard", "types.ts");

  check("SimpleMonitorView: 과충전은 OVERCHARGE_CARD_CLASS · 센서한계/위험은 SENSOR_LIMIT_CARD_CLASS 로 분기", () => {
    assert.ok(simpleSrc.includes("const pressureCardTone = getPressureCardTone([alertA, alertB]);"));
    assert.ok(simpleSrc.includes('pressureCardTone === "SENSOR_LIMIT" || hasDanger'));
    assert.ok(simpleSrc.includes("? SENSOR_LIMIT_CARD_CLASS"));
    assert.ok(simpleSrc.includes('pressureCardTone === "OVERCHARGE"'));
    assert.ok(simpleSrc.includes("? OVERCHARGE_CARD_CLASS"));
    // v2.30의 카드 전체를 빨갛게 칠하던 압력경고 배경 클래스는 제거됨
    assert.strictEqual(simpleSrc.includes("from-red-950/80 via-rose-950/60"), false);
    assert.strictEqual(simpleSrc.includes("border-red-400 bg-gradient-to-b"), false);
  });
  check("SimpleMonitorView: 분기 순서 = 센서한계/위험 → 과충전 → 센서고장(purple) → 기본 배경", () => {
    const classStart = simpleSrc.indexOf("text-center transition-all hover:brightness-110 ${");
    const classBlock = simpleSrc.slice(classStart, classStart + 900);
    const idxSensor = classBlock.indexOf('pressureCardTone === "SENSOR_LIMIT" || hasDanger');
    const idxOver = classBlock.indexOf('pressureCardTone === "OVERCHARGE"');
    const idxFault = classBlock.indexOf("from-purple-950/60 via-slate-900 to-slate-950");
    assert.ok(idxSensor >= 0 && idxOver > idxSensor && idxFault > idxOver, "분기 순서가 어긋남");
    assert.ok(classBlock.includes("from-[#0e203d] via-[#091529] to-[#040a16]"));
  });
  check("SimpleMonitorView: 기존 센서고장(purple) 분기 문자열은 그대로 유지", () => {
    assert.ok(simpleSrc.includes("border-purple-500 bg-gradient-to-b from-purple-950/60 via-slate-900 to-slate-950"));
  });
  check("SimpleMonitorView: 공급압력 숫자 강조는 shouldHighlightSupplyPressure 로 판정(기존 Boolean(pressureAlertLabel) 제거)", () => {
    assert.ok(simpleSrc.includes("shouldHighlightSupplyPressure({"));
    assert.ok(simpleSrc.includes("activeStatusDanger: activeCh.status === \"DANGER\""));
    assert.ok(simpleSrc.includes("activeIsSupply: activePick.isSupply"));
    assert.ok(simpleSrc.includes("activeOvercharge: activeAlert.overcharge"));
    assert.ok(simpleSrc.includes("const activeAlert = activePick.side === \"A\" ? alertA : alertB;"));
    assert.strictEqual(simpleSrc.includes("activeCh.status === \"DANGER\" || Boolean(pressureAlertLabel)"), false);
  });
  check("WallboardCompactCard: 과충전은 slate 어두운 배경 + 빨간 테두리·링, 센서한계/위험은 전체 빨간 배경", () => {
    assert.ok(wallboardSrc.includes("getPressureCardTone(["));
    assert.ok(wallboardSrc.includes("getCylinderPressureAlert(chA, mode)"));
    assert.ok(wallboardSrc.includes("getCylinderPressureAlert(chB, mode)"));
    assert.ok(wallboardSrc.includes('hasDanger || pressureCardTone === "SENSOR_LIMIT"'));
    assert.ok(wallboardSrc.includes("border-rose-500 bg-gradient-to-b from-rose-950/50 to-slate-950 animate-pulse"));
    assert.ok(wallboardSrc.includes('pressureCardTone === "OVERCHARGE"'));
    assert.ok(wallboardSrc.includes("border-rose-500 bg-slate-900/95 ring-2 ring-rose-500/70"));
    // 기존 DANGER·SENSOR_FAULT 배경 분기 유지
    assert.ok(wallboardSrc.includes("border-purple-500 bg-gradient-to-b from-purple-950/45 to-slate-950"));
    assert.ok(wallboardSrc.includes("hasDanger || hasFault || hasWarn || pressureCardTone"));
  });
  check("ThreeBankAssemblyCanvas: 캡슐 폭(capW)은 짧아진 압력 숫자에 맞춰 줄고 최대 80px 유지", () => {
    assert.ok(
      bankCanvasSrc.includes(
        "Math.min(80, Math.max(58, Math.round(standbyPressureText.length * 9.6) + 16))"
      )
    );
    assert.strictEqual(bankCanvasSrc.includes("Math.max(80, Math.round(standbyPressureText.length * 9.4) + 16)"), false);
  });
  check("types.ts: APP_UPDATE_STAMP v2.32 스탬프 + 카드 배경 헬퍼/상수 export", () => {
    assert.ok(APP_UPDATE_STAMP.startsWith("v2.32 · 업데이트: "));
    assert.ok(APP_UPDATE_STAMP.includes("과충전/센서한계"));
    assert.ok(typesSrc.includes("export function getPressureCardTone"));
    assert.ok(typesSrc.includes("export const SENSOR_LIMIT_CARD_CLASS"));
    assert.ok(typesSrc.includes("export const OVERCHARGE_CARD_CLASS"));
    assert.ok(typesSrc.includes("export function shouldHighlightSupplyPressure"));
    // v2.31 Bar 단위 문구 제거 로직
    assert.ok(typesSrc.includes("if (unit === 1 || unit === 3) return formatPressureByUnit(bar, 1, ch.maxBar);"));
    assert.strictEqual(typesSrc.includes('if (unit === 3) return `${bar.toFixed(1)} Bar`;'), false);
  });
  check("package.json: version 2.32.0 · test 스크립트에 cabinet-v231.test.mjs 포함", () => {
    const pkg = JSON.parse(readSrc("package.json"));
    assert.strictEqual(pkg.version, "2.32.0");
    assert.ok(pkg.scripts.test.includes("node tools/cabinet-v231.test.mjs"));
  });
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

console.log(`\ncabinet v2.31 테스트: 통과 ${passed}건 / 실패 ${failed}건`);
process.exit(failed === 0 ? 0 : 1);
