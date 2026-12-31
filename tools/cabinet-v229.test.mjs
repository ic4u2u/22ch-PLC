#!/usr/bin/env node
/**
 * 파일명: tools/cabinet-v229.test.mjs
 * 역할: v2.29 회귀 테스트 — 단독 모드 11개 뱅크 전체 적용 + 대기중 실린더 % 아래 현재 압력 표시
 *
 *   실행: node tools/cabinet-v229.test.mjs   (저장소 루트에서, better-sqlite3 불필요 — db 모듈은 스텁 처리)
 *
 *   1) 단독(STANDALONE) 모드: 상부 6개 뱅크(1~5·11번, isExternalCabinet false)까지 11개 뱅크 전체에
 *      시작 뱅크(cabinetStartMode A/B/AUTO_FIND) + 0.2 bar 절체(3틱 디바운스) + 운영상태 제외 규칙 적용.
 *   2) PLC연동(PLC_LINKED) 모드: 상부 6개 뱅크는 기존처럼 실제 PLC 밸브·교체압력 기준으로만 동작하고
 *      (0.2 bar 중간 압력 절체 없음), 하단 5개 외부 캐비닛(6~10번, isExternalCabinet)만 0.2 bar 절체 적용.
 *   3) 대기중 실린더 % 캡슐 아래 현재 압력 문구(getStandbyPressureBadgeText):
 *        · 대기중 실린더만 "50.0" 등 현재 압력 반환 (v2.31 Bar 단위 문구 제거 — PSI/MPa는 단위 유지, % 단위일 때는 bar 숫자)
 *        · 공급중·센서고장·실측대기·미연결·점검중·사용안함·교체필요는 null
 *   4) 소스 회귀: SimpleMonitorView / SystemModals / ThreeBankAssemblyCanvas / ThreeCylinderCanvas /
 *      smart-ai-engine.js / plc-ws-bridge.js 가 같은 적용 범위 규칙을 쓰는지 확인.
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import Module from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const outDir = mkdtempSync(path.join(tmpdir(), "cabinet-v229-test-"));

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
  resetCabinetStartTracking,
  CABINET_DROP_TRIGGER_BAR,
  CABINET_DEBOUNCE_TICKS,
} = engine;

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
    getStandbyPressureBadgeText,
    getCylinderDisplayState,
    APP_UPDATE_STAMP,
  } = types;

  // ── 공통 테스트 헬퍼 ──────────────────────────────────────────────────────
  // 채널 번호 1~22 ↔ 뱅크 번호 1~11 (뱅크 n: chA = 2n-1, chB = 2n)
  // isExternalCabinet: 하단 5개 외부 캐비닛 = 6~10번 뱅크 (bankIdx 5~9)
  const mkChannels = (mode, overrides = {}) =>
    Array.from({ length: 22 }, (_, idx) => {
      const id = idx + 1;
      const bankIdx = Math.floor(idx / 2);
      const side = idx % 2 === 0 ? "A" : "B";
      return {
        id,
        side,
        isExternalCabinet: bankIdx >= 5 && bankIdx <= 9,
        depletionAlarmMode: mode,
        pressureBar: 100.0,
        maxBar: 150.0,
        status: "NORMAL",
        valveState: 1,
        isUnwiredSensor: false,
        pressureUnavailable: false,
        operationStatus: "NORMAL",
        ...(overrides[idx] || {}),
      };
    });

  const mkBank = (over = {}) => ({
    id: "BANK-01",
    bankNumber: 1,
    gasName: "질소(N5)",
    chA: 1,
    chB: 2,
    activeSide: "A",
    mode: 1,
    switchPressureBar: 7.0,
    hysteresisBar: 2.0,
    warnPressureBar: 35.0,
    runTimeSec: 5.0,
    mxFixedSec: 2.5,
    isExternalCabinet: false,
    cabinetStartMode: "A",
    ...over,
  });

  /** 한 틱 실행: 엔진이 돌려준 bank(활성 측·시작 뱅크)·채널·알림·감사로그 반환 */
  const tick = async (bank, chs, opts = {}) => {
    const alerts = [];
    const auditFrom = auditLog.length;
    const updated = await evaluateBanksAndSwitch(
      [bank],
      chs,
      async () => {},
      (a) => alerts.push(a),
      opts
    );
    return { bank: updated[0], alerts, audit: auditLog.slice(auditFrom), chs };
  };

  // ═══════════════════════════════════════════════════════════════════════
  console.log("1) 단독(STANDALONE) 모드 — 상부 6개 뱅크 포함 11개 뱅크 전체 적용");
  // ═══════════════════════════════════════════════════════════════════════
  check("상수: 0.2 bar 절체 기준 · 3틱 디바운스", () => {
    assert.strictEqual(CABINET_DROP_TRIGGER_BAR, 0.2);
    assert.strictEqual(CABINET_DEBOUNCE_TICKS, 3);
  });

  // ── 1-1. 상부 1번 뱅크(질소) STANDALONE · A 공급중 → B 절체 ──────────────
  await (async () => {
    resetCabinetStartTracking();
    const bank = mkBank({ id: "BANK-01", bankNumber: 1, chA: 1, chB: 2, cabinetStartMode: "A", activeSide: "A" });
    const aSeries = [80.0, 79.5, 79.0, 79.0, 79.0, 79.0]; // 중간 압력 79 bar에서 정지
    const bSeries = [100.0, 100.0, 100.0, 99.5, 99.0, 98.5]; // 기준압 100 대비 0.2 bar 이상 하강
    let switchedAtTick = null;
    let last = null;
    for (let i = 0; i < aSeries.length; i += 1) {
      const chs = mkChannels("STANDALONE", {
        0: { pressureBar: aSeries[i], valveState: bank.activeSide === "A" ? 0 : 1 },
        1: { pressureBar: bSeries[i], valveState: bank.activeSide === "B" ? 0 : 1 },
      });
      last = await tick(bank, chs);
      bank.activeSide = last.bank.activeSide;
      bank.cabinetStartMode = last.bank.cabinetStartMode;
      if (last.bank.activeSide === "B" && switchedAtTick === null) switchedAtTick = i + 1;
    }
    check("STANDALONE · 상부 1번 뱅크: A 정지 + B 0.2 bar 하강 3틱 → B 공급중 절체", () => {
      assert.strictEqual(switchedAtTick, 6, `switchedAtTick=${switchedAtTick}`);
      assert.strictEqual(last.bank.activeSide, "B");
      assert.strictEqual(last.bank.cabinetStartMode, "B");
      assert.strictEqual(last.chs[0].valveState, 1);
      assert.strictEqual(last.chs[1].valveState, 0);
    });
    check("STANDALONE · 상부 1번 뱅크 절체 시 감사로그 CABINET_AUTO_SWITCH + BANK_SWITCHED 알림", () => {
      const audit = last.audit.find((a) => a.action === "CABINET_AUTO_SWITCH");
      assert.ok(audit, "CABINET_AUTO_SWITCH 감사로그 없음");
      assert.strictEqual(audit.target, "BANK-01");
      assert.ok(last.alerts.some((a) => a.code === "BANK_SWITCHED"), "BANK_SWITCHED 알림 없음");
    });
  })();

  // ── 1-2. 상부 11번 뱅크(수소저장소) STANDALONE · 찾는 중(AUTO_FIND) ────────
  await (async () => {
    resetCabinetStartTracking();
    const bank = mkBank({
      id: "BANK-11",
      bankNumber: 11,
      gasName: "수소(H2 저장소)",
      chA: 21,
      chB: 22,
      cabinetStartMode: "AUTO_FIND",
      activeSide: "A",
    });
    const aSeries = [100.0, 100.0, 100.0, 100.0, 100.0, 100.0];
    const bSeries = [100.0, 100.0, 99.6, 99.2, 98.8, 98.4];
    let resolvedAt = null;
    let resolvedTick = null;
    let last = null;
    for (let i = 0; i < aSeries.length; i += 1) {
      const chs = mkChannels("STANDALONE", {
        20: { pressureBar: aSeries[i], valveState: 0 },
        21: { pressureBar: bSeries[i], valveState: 1 },
      });
      last = await tick(bank, chs);
      bank.activeSide = last.bank.activeSide;
      bank.cabinetStartMode = last.bank.cabinetStartMode;
      if (last.bank.cabinetStartMode !== "AUTO_FIND" && resolvedAt === null) {
        resolvedAt = i + 1;
        resolvedTick = last;
      }
    }
    check("STANDALONE · 상부 11번 뱅크 찾는 중: B만 0.2 bar 하강 3틱 → B 공급중 확정", () => {
      assert.strictEqual(resolvedAt, 5, `resolvedAt=${resolvedAt}`);
      assert.strictEqual(last.bank.cabinetStartMode, "B");
      assert.strictEqual(last.bank.activeSide, "B");
      assert.strictEqual(last.chs[20].valveState, 1);
      assert.strictEqual(last.chs[21].valveState, 0);
    });
    check("STANDALONE · 상부 11번 뱅크 찾는 중 확정 시 CABINET_START_FOUND 감사로그 + 알림", () => {
      assert.ok(resolvedTick, "확정 틱 없음");
      assert.ok(resolvedTick.audit.some((a) => a.action === "CABINET_START_FOUND"));
      assert.ok(resolvedTick.alerts.some((a) => a.code === "CABINET_START_FOUND"));
    });
  })();

  // ── 1-3. 상부 5번 뱅크 STANDALONE · B 공급중(대칭) ─────────────────────────
  await (async () => {
    resetCabinetStartTracking();
    const bank = mkBank({
      id: "BANK-05",
      bankNumber: 5,
      gasName: "산소(O2)",
      chA: 9,
      chB: 10,
      cabinetStartMode: "B",
      activeSide: "B",
    });
    const aSeries = [120.0, 120.0, 120.0, 119.6, 119.2, 118.8];
    const bSeries = [40.0, 39.5, 39.0, 39.0, 39.0, 39.0];
    let switchedAtTick = null;
    let last = null;
    for (let i = 0; i < aSeries.length; i += 1) {
      const chs = mkChannels("STANDALONE", {
        8: { pressureBar: aSeries[i], valveState: bank.activeSide === "A" ? 0 : 1 },
        9: { pressureBar: bSeries[i], valveState: bank.activeSide === "B" ? 0 : 1 },
      });
      last = await tick(bank, chs);
      bank.activeSide = last.bank.activeSide;
      bank.cabinetStartMode = last.bank.cabinetStartMode;
      if (last.bank.activeSide === "A" && switchedAtTick === null) switchedAtTick = i + 1;
    }
    check("STANDALONE · 상부 5번 뱅크 B 공급중: B 정지 + A 0.2 bar 하강 3틱 → A 공급중 절체(대칭)", () => {
      assert.strictEqual(switchedAtTick, 6, `switchedAtTick=${switchedAtTick}`);
      assert.strictEqual(last.bank.activeSide, "A");
      assert.strictEqual(last.bank.cabinetStartMode, "A");
      assert.strictEqual(last.chs[8].valveState, 0);
      assert.strictEqual(last.chs[9].valveState, 1);
    });
  })();

  // ── 1-4. 상부 2번 뱅크 STANDALONE · 운영상태(사용안함·점검중) 제외 ─────────
  await (async () => {
    resetCabinetStartTracking();
    const bank = mkBank({ id: "BANK-02", bankNumber: 2, chA: 3, chB: 4, cabinetStartMode: "A", activeSide: "A" });
    let last = null;
    for (let i = 0; i < 6; i += 1) {
      const chs = mkChannels("STANDALONE", {
        2: { pressureBar: 80.0, valveState: 0 },
        3: { pressureBar: 100.0 - i * 0.5, valveState: 1, operationStatus: "UNUSED" },
      });
      last = await tick(bank, chs);
    }
    check("STANDALONE · 상부 2번 뱅크 B 사용안함: 하강해도 절체하지 않음", () => {
      assert.strictEqual(last.bank.activeSide, "A");
      assert.strictEqual(last.bank.cabinetStartMode, "A");
    });

    resetCabinetStartTracking();
    const bank2 = mkBank({ id: "BANK-02", bankNumber: 2, chA: 3, chB: 4, cabinetStartMode: "A", activeSide: "A" });
    let last2 = null;
    for (let i = 0; i < 3; i += 1) {
      const chs = mkChannels("STANDALONE", {
        2: { pressureBar: 80.0, valveState: 0, operationStatus: "MAINTENANCE" },
        3: { pressureBar: 100.0, valveState: 1 },
      });
      last2 = await tick(bank2, chs);
    }
    check("STANDALONE · 상부 2번 뱅크 A 점검중: 감시 가능한 B가 공급 측으로 자동 보정", () => {
      assert.strictEqual(last2.bank.activeSide, "B");
      assert.strictEqual(last2.bank.cabinetStartMode, "B");
      assert.strictEqual(last2.chs[2].valveState, 1);
      assert.strictEqual(last2.chs[3].valveState, 0);
    });
  })();

  // ── 1-5. 실제 evaluateChannels 경로(옵션 생략)로 depletionAlarmMode 전파 확인 ─
  await (async () => {
    const cfg = Array.from({ length: 22 }, (_, idx) => ({
      id: idx + 1,
      gasName: `GAS-${idx + 1}`,
      maxBar: 150.0,
      dangerBar: 7.0,
      warnBar: 35.0,
      calibrationOffset: 0,
    }));
    const evalTick = (bank, aBar, bBar, mode) => {
      const raw = Array(22).fill(1000);
      raw[bank.chA - 1] = Math.round(aBar * 10);
      raw[bank.chB - 1] = Math.round(bBar * 10);
      const valves = Array(22).fill(1);
      valves[bank.chA - 1] = bank.activeSide === "A" ? 0 : 1;
      valves[bank.chB - 1] = bank.activeSide === "B" ? 0 : 1;
      return evaluateChannels(raw, valves, cfg, {
        depletionAlarmMode: mode,
        supplySwitches: Array(22).fill(true),
      });
    };
    resetCabinetStartTracking();
    const bank = mkBank({ id: "BANK-04", bankNumber: 4, chA: 7, chB: 8, cabinetStartMode: "A", activeSide: "A" });
    const aSeries = [80.0, 79.5, 79.0, 79.0, 79.0, 79.0];
    const bSeries = [100.0, 100.0, 100.0, 99.5, 99.0, 98.5];
    for (let i = 0; i < aSeries.length; i += 1) {
      const chs = evalTick(bank, aSeries[i], bSeries[i], "STANDALONE");
      assert.strictEqual(chs[6].depletionAlarmMode, "STANDALONE");
      // options 없이도 채널의 depletionAlarmMode(단독)로 캐비닛 제어가 적용되어야 한다
      const r = await tick(bank, chs);
      bank.activeSide = r.bank.activeSide;
      bank.cabinetStartMode = r.bank.cabinetStartMode;
    }
    check("evaluateChannels(STANDALONE) 경유 · 상부 4번 뱅크도 0.2 bar 절체 적용", () => {
      assert.strictEqual(bank.activeSide, "B");
      assert.strictEqual(bank.cabinetStartMode, "B");
    });
  })();

  // ═══════════════════════════════════════════════════════════════════════
  console.log("2) PLC연동(PLC_LINKED) 모드 — 상부 6개 뱅크 기존 유지 · 하단 5개 캐비닛만 적용");
  // ═══════════════════════════════════════════════════════════════════════

  // ── 2-1. 상부 1번 뱅크 PLC_LINKED: 0.2 bar 중간 압력 하강으로 절체 안 됨 ─
  await (async () => {
    resetCabinetStartTracking();
    const bank = mkBank({ id: "BANK-01", bankNumber: 1, chA: 1, chB: 2, cabinetStartMode: "A", activeSide: "A" });
    const aSeries = [80.0, 79.5, 79.0, 79.0, 79.0, 79.0];
    const bSeries = [100.0, 100.0, 100.0, 99.5, 99.0, 98.5];
    let last = null;
    for (let i = 0; i < aSeries.length; i += 1) {
      const chs = mkChannels("PLC_LINKED", {
        0: { pressureBar: aSeries[i], valveState: 0 },
        1: { pressureBar: bSeries[i], valveState: 1 },
      });
      last = await tick(bank, chs);
      bank.activeSide = last.bank.activeSide;
      bank.cabinetStartMode = last.bank.cabinetStartMode;
    }
    check("PLC_LINKED · 상부 1번 뱅크는 0.2 bar 중간 압력 하강으로 자동 절체되지 않음", () => {
      assert.strictEqual(last.bank.activeSide, "A");
      assert.strictEqual(last.chs[0].valveState, 0);
      assert.strictEqual(last.chs[1].valveState, 1);
    });
    check("PLC_LINKED · 상부 1번 뱅크 절체 감사로그(CABINET_AUTO_SWITCH) 없음", () => {
      assert.strictEqual(last.audit.some((a) => a.action === "CABINET_AUTO_SWITCH"), false);
    });
  })();

  // ── 2-2. 상부 뱅크 PLC_LINKED: 실제 PLC 밸브 신호(OPEN=0)를 그대로 따름 ────
  await (async () => {
    resetCabinetStartTracking();
    const bank = mkBank({ id: "BANK-03", bankNumber: 3, chA: 5, chB: 6, cabinetStartMode: "B", activeSide: "A" });
    // PLC 밸브: A 열림(0) · B 닫힘(1) → cabinetStartMode "B"는 무시되고 A 공급 유지
    const chs1 = mkChannels("PLC_LINKED", {
      4: { pressureBar: 100.0, valveState: 0 },
      5: { pressureBar: 100.0, valveState: 1 },
    });
    let r = await tick(bank, chs1);
    check("PLC_LINKED · 상부 3번 뱅크: PLC 밸브 A 열림 → cabinetStartMode와 무관하게 A 공급 유지", () => {
      assert.strictEqual(r.bank.activeSide, "A");
    });
    // PLC 밸브: B가 열림(0)으로 바뀌면 실제 공급 측 B로 자동 보정
    const chs2 = mkChannels("PLC_LINKED", {
      4: { pressureBar: 100.0, valveState: 1 },
      5: { pressureBar: 100.0, valveState: 0 },
    });
    r = await tick(bank, chs2);
    check("PLC_LINKED · 상부 3번 뱅크: PLC 밸브 B 열림 → 실제 공급 측 B로 보정(기존 동작)", () => {
      assert.strictEqual(r.bank.activeSide, "B");
      assert.strictEqual(r.chs[4].valveState, 1);
      assert.strictEqual(r.chs[5].valveState, 0);
    });
  })();

  // ── 2-3. 하단 5개 외부 캐비닛(8번 뱅크) PLC_LINKED: 0.2 bar 절체 유지 ──────
  await (async () => {
    resetCabinetStartTracking();
    const bank = mkBank({
      id: "BANK-08",
      bankNumber: 8,
      gasName: "수소(N5)",
      chA: 15,
      chB: 16,
      isExternalCabinet: true,
      cabinetStartMode: "A",
      activeSide: "A",
    });
    const aSeries = [80.0, 79.5, 79.0, 79.0, 79.0, 79.0];
    const bSeries = [100.0, 100.0, 100.0, 99.5, 99.0, 98.5];
    let switchedAtTick = null;
    let last = null;
    for (let i = 0; i < aSeries.length; i += 1) {
      const chs = mkChannels("PLC_LINKED", {
        14: { pressureBar: aSeries[i], valveState: bank.activeSide === "A" ? 0 : 1 },
        15: { pressureBar: bSeries[i], valveState: bank.activeSide === "B" ? 0 : 1 },
      });
      last = await tick(bank, chs);
      bank.activeSide = last.bank.activeSide;
      bank.cabinetStartMode = last.bank.cabinetStartMode;
      if (last.bank.activeSide === "B" && switchedAtTick === null) switchedAtTick = i + 1;
    }
    check("PLC_LINKED · 하단 8번 외부 캐비닛: 0.2 bar 절체 그대로 동작(6틱)", () => {
      assert.strictEqual(switchedAtTick, 6, `switchedAtTick=${switchedAtTick}`);
      assert.strictEqual(last.bank.activeSide, "B");
      assert.strictEqual(last.bank.cabinetStartMode, "B");
    });
  })();

  // ── 2-4. 9번 외부 캐비닛 PLC_LINKED · 찾는 중(AUTO_FIND) 유지 ──────────────
  await (async () => {
    resetCabinetStartTracking();
    const bank = mkBank({
      id: "BANK-09",
      bankNumber: 9,
      gasName: "혼합(Ar+H2)",
      chA: 17,
      chB: 18,
      isExternalCabinet: true,
      cabinetStartMode: "AUTO_FIND",
      activeSide: "A",
    });
    const aSeries = [100.0, 100.0, 100.0, 100.0, 100.0, 100.0];
    const bSeries = [100.0, 100.0, 99.6, 99.2, 98.8, 98.4];
    let last = null;
    for (let i = 0; i < aSeries.length; i += 1) {
      const chs = mkChannels("PLC_LINKED", {
        16: { pressureBar: aSeries[i], valveState: 0 },
        17: { pressureBar: bSeries[i], valveState: 1 },
      });
      last = await tick(bank, chs);
      bank.activeSide = last.bank.activeSide;
      bank.cabinetStartMode = last.bank.cabinetStartMode;
    }
    check("PLC_LINKED · 9번 외부 캐비닛 찾는 중: B 0.2 bar 하강 → B 공급중 확정", () => {
      assert.strictEqual(last.bank.cabinetStartMode, "B");
      assert.strictEqual(last.bank.activeSide, "B");
    });
  })();

  // ── 2-5. 10번 외부 캐비닛 PLC_LINKED · evaluateChannels 경로(옵션 생략) ────
  await (async () => {
    const cfg = Array.from({ length: 22 }, (_, idx) => ({
      id: idx + 1,
      gasName: `GAS-${idx + 1}`,
      maxBar: 150.0,
      dangerBar: 7.0,
      warnBar: 35.0,
      calibrationOffset: 0,
    }));
    resetCabinetStartTracking();
    const bank = mkBank({
      id: "BANK-10",
      bankNumber: 10,
      gasName: "아세틸렌(C2H2)",
      chA: 19,
      chB: 20,
      isExternalCabinet: true,
      cabinetStartMode: "A",
      activeSide: "A",
    });
    const aSeries = [80.0, 79.5, 79.0, 79.0, 79.0, 79.0];
    const bSeries = [100.0, 100.0, 100.0, 99.5, 99.0, 98.5];
    for (let i = 0; i < aSeries.length; i += 1) {
      const raw = Array(22).fill(1000);
      raw[18] = Math.round(aSeries[i] * 10);
      raw[19] = Math.round(bSeries[i] * 10);
      const valves = Array(22).fill(1);
      valves[18] = bank.activeSide === "A" ? 0 : 1;
      valves[19] = bank.activeSide === "B" ? 0 : 1;
      const chs = evaluateChannels(raw, valves, cfg, {
        depletionAlarmMode: "PLC_LINKED",
        supplySwitches: Array(22).fill(true),
      });
      const r = await tick(bank, chs);
      bank.activeSide = r.bank.activeSide;
      bank.cabinetStartMode = r.bank.cabinetStartMode;
    }
    check("evaluateChannels(PLC_LINKED) 경유 · 하단 10번 외부 캐비닛 0.2 bar 절체", () => {
      assert.strictEqual(bank.activeSide, "B");
      assert.strictEqual(bank.cabinetStartMode, "B");
    });
  })();

  // ═══════════════════════════════════════════════════════════════════════
  console.log("3) 대기중 실린더 % 캡슐 아래 현재 압력 표시 (getStandbyPressureBadgeText)");
  // ═══════════════════════════════════════════════════════════════════════
  const baseCh = (over = {}) => ({
    valveState: 1,
    status: "SHUTOFF",
    pressureBar: 50.0,
    maxBar: 150.0,
    dangerBar: 7.0,
    warnBar: 35.0,
    plcEmptyAlarm: false,
    operationStatus: "NORMAL",
    isExternalCabinet: false,
    pressureUnavailable: false,
    isUnwiredSensor: false,
    ...over,
  });

  check("대기중 실린더(50.0 bar, Bar 단위) → 정수 없는 압력 숫자만 \"50.0\" (v2.31 Bar 문구 제거)", () => {
    const ch = baseCh();
    assert.strictEqual(getCylinderDisplayState(ch, "STANDALONE").label, "대기중");
    assert.strictEqual(getStandbyPressureBadgeText(ch, "STANDALONE", 1), "50.0");
    assert.strictEqual(getStandbyPressureBadgeText(ch, "PLC_LINKED", 1), "50.0");
  });
  check("Bar 단위 문구 없음(숫자만) · 단위 토글 연동: MPa → \"5.00 MPa\" · PSI → \"725 PSI\"", () => {
    const ch = baseCh();
    assert.strictEqual(getStandbyPressureBadgeText(ch, "STANDALONE", 1).includes("Bar"), false);
    assert.strictEqual(getStandbyPressureBadgeText(ch, "STANDALONE", 2), "5.00 MPa");
    assert.strictEqual(getStandbyPressureBadgeText(ch, "STANDALONE", 0), "725 PSI");
  });
  check("% 단위일 때는 %·Bar 문구 없이 bar 숫자만 표시(\"50.0\")", () => {
    const ch = baseCh();
    const t = getStandbyPressureBadgeText(ch, "STANDALONE", 3);
    assert.strictEqual(t, "50.0");
    assert.strictEqual(t.includes("%"), false);
    assert.strictEqual(t.includes("Bar"), false);
  });
  check("공급중 실린더(valveState 0) → null (한 줄 %만 유지)", () => {
    const ch = baseCh({ valveState: 0, status: "NORMAL", pressureBar: 110.0 });
    assert.strictEqual(getCylinderDisplayState(ch, "STANDALONE").label, "공급중");
    assert.strictEqual(getStandbyPressureBadgeText(ch, "STANDALONE", 1), null);
    assert.strictEqual(getStandbyPressureBadgeText(ch, "PLC_LINKED", 1), null);
  });
  check("공급중이면서 주의(WARN)여도 null (공급중 표시 우선)", () => {
    const ch = baseCh({ valveState: 0, status: "WARN", pressureBar: 20.0 });
    assert.strictEqual(getStandbyPressureBadgeText(ch, "STANDALONE", 1), null);
  });
  check("SENSOR_FAULT → null", () => {
    const ch = baseCh({ status: "SENSOR_FAULT" });
    assert.strictEqual(getStandbyPressureBadgeText(ch, "STANDALONE", 1), null);
  });
  check("pressureUnavailable(실측대기) → null · options.unavailable → null", () => {
    assert.strictEqual(getStandbyPressureBadgeText(baseCh({ pressureUnavailable: true }), "STANDALONE", 1), null);
    assert.strictEqual(getStandbyPressureBadgeText(baseCh(), "STANDALONE", 1, { unavailable: true }), null);
  });
  check("isUnwiredSensor(미연결) → null", () => {
    assert.strictEqual(getStandbyPressureBadgeText(baseCh({ isUnwiredSensor: true }), "STANDALONE", 1), null);
  });
  check("점검중(MAINTENANCE)·사용안함(UNUSED) → null", () => {
    assert.strictEqual(getStandbyPressureBadgeText(baseCh({ operationStatus: "MAINTENANCE" }), "STANDALONE", 1), null);
    assert.strictEqual(getStandbyPressureBadgeText(baseCh({ operationStatus: "UNUSED" }), "STANDALONE", 1), null);
  });
  check("대기중이지만 교체필요(압력 <= 교체압력) → null", () => {
    const ch = baseCh({ pressureBar: 3.0, status: "DANGER" });
    assert.strictEqual(getStandbyPressureBadgeText(ch, "STANDALONE", 1), null);
  });
  check("아세틸렌(maxBar 25) 대기 24 bar → \"24.0\" (숫자만), % 단위에서도 \"24.0\"", () => {
    const ch = baseCh({ pressureBar: 24.0, maxBar: 25.0, dangerBar: 5.0 });
    assert.strictEqual(getStandbyPressureBadgeText(ch, "STANDALONE", 1), "24.0");
    assert.strictEqual(getStandbyPressureBadgeText(ch, "STANDALONE", 3), "24.0");
  });

  // ═══════════════════════════════════════════════════════════════════════
  console.log("4) 소스 회귀 — 적용 범위 단일 규칙 · 대기 실린더 압력 표시 배선");
  // ═══════════════════════════════════════════════════════════════════════
  const engineSrc = readSrc("server", "lib", "smart-ai-engine.js");
  const bridgeSrc = readSrc("server", "plc-ws-bridge.js");
  const simpleSrc = readSrc("src", "components", "dashboard", "SimpleMonitorView.tsx");
  const modalSrc = readSrc("src", "components", "dashboard", "SystemModals.tsx");
  const bankCanvasSrc = readSrc("src", "components", "dashboard", "ThreeBankAssemblyCanvas.tsx");
  const cylCanvasSrc = readSrc("src", "components", "dashboard", "ThreeCylinderCanvas.tsx");
  const svgGraphicSrc = readSrc("src", "components", "dashboard", "CylinderSvgGraphic.tsx");
  const typesSrc = readSrc("src", "components", "dashboard", "types.ts");

  check("smart-ai-engine.js: isCabinetBank = STANDALONE || isExternalCabinetBank", () => {
    assert.ok(engineSrc.includes('const isCabinetBank = depletionAlarmMode === "STANDALONE" || isExternalCabinetBank;'));
  });
  check("plc-ws-bridge.js: evaluateBanksAndSwitch에 depletionAlarmMode 전달", () => {
    assert.ok(bridgeSrc.includes("{ rawValves: runtimeState.rawValves, depletionAlarmMode }"));
  });
  check("SimpleMonitorView.tsx: 우클릭·찾는 중 배지가 STANDALONE || isExternalCabinetPair 로 열림", () => {
    assert.ok(simpleSrc.includes('const appliesCabinetControl = depletionAlarmMode === "STANDALONE" || isExternalCabinetPair;'));
    assert.ok(simpleSrc.includes("if (!appliesCabinetControl) return;"));
    assert.ok(simpleSrc.includes("const isSearchingStartBank = appliesCabinetControl && startMode === \"AUTO_FIND\";"));
  });
  check("SystemModals.tsx: 운영상태·시작 뱅크 섹션이 appliesCabinetControl 기준", () => {
    assert.ok(modalSrc.includes("const appliesCabinetControl = isStandalone || isExternalCabinet;"));
    assert.ok(modalSrc.includes("const cabinetStartMode = bank && appliesCabinetControl ? resolveCabinetStartMode(bank) : null;"));
    assert.ok(modalSrc.includes("{appliesCabinetControl && bank && cabinetStartMode && ("));
    assert.ok(modalSrc.includes("단독 모드 · 전체 11개 뱅크"));
  });
  check("ThreeBankAssemblyCanvas.tsx: 대기 실린더 압력 문구를 캡슐 배지 아래 줄에 그림", () => {
    assert.ok(bankCanvasSrc.includes("getStandbyPressureBadgeText(chA, depletionAlarmMode, unit"));
    assert.ok(bankCanvasSrc.includes("inst.aStandbyPressureText"));
    assert.ok(bankCanvasSrc.includes("inst.bStandbyPressureText"));
    assert.ok(bankCanvasSrc.includes("ctx.fillText(subText, cx, capY + 30);"));
  });
  check("ThreeCylinderCanvas.tsx: HTML % 캡슐에 대기 실린더 압력 두 번째 줄 (v2.30: 위줄 압력 · 아래줄 %로 순서 변경)", () => {
    assert.ok(cylCanvasSrc.includes("getStandbyPressureBadgeText(ch, depletionAlarmMode, unit)"));
    assert.ok(cylCanvasSrc.includes("{standbyPressureText ? ("));
  });
  check("CylinderSvgGraphic.tsx · WallboardCompactCard: ThreeCylinderCanvas에 unit 전달", () => {
    assert.ok((svgGraphicSrc.match(/unit=\{unit\}/g) || []).length >= 2);
    assert.ok(svgGraphicSrc.includes("depletionAlarmMode={standalone ? \"STANDALONE\" : \"PLC_LINKED\"}"));
    assert.ok(simpleSrc.includes("unit={unit}\n            dataUnavailable={isWaitingMeasure}") || simpleSrc.includes("unit={unit}"));
  });
  check("types.ts: APP_UPDATE_STAMP v2.31 스탬프 (v2.29 기능 유지 · 대기 압력 표시 함수 존재)", () => {
    // v2.31에서 스탬프가 v2.31로 올라갔으므로 버전 표기만 최신으로 확인합니다.
    assert.ok(APP_UPDATE_STAMP.startsWith("v2.31 · 업데이트: "));
    assert.ok(typesSrc.includes("export function getStandbyPressureBadgeText"));
  });
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

console.log(`\ncabinet v2.29 테스트: 통과 ${passed}건 / 실패 ${failed}건`);
process.exit(failed === 0 ? 0 : 1);
