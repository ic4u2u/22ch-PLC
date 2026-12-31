#!/usr/bin/env node
/**
 * 파일명: tools/cabinet-v228.test.mjs
 * 역할: v2.28 회귀 테스트 — 하단 5개 외부 캐비닛(6~10번 뱅크, isExternalCabinet) 전용 규칙
 *
 *   실행: node tools/cabinet-v228.test.mjs   (저장소 루트에서, better-sqlite3 불필요 — db 모듈은 스텁 처리)
 *
 *   1) 운영상태(점검중·사용안함): 하단 5개 외부 캐비닛은 단독(STANDALONE)·PLC연동(PLC_LINKED) 두 모드 모두에서
 *      적용되고, 상부 뱅크(1~5·11번)는 PLC연동에서 기존처럼 운영상태를 적용하지 않는다(항상 NORMAL).
 *   2) 시작 뱅크(cabinetStartMode) + 0.2 bar 절체 상태 머신(server/lib/smart-ai-engine.js):
 *        · A 공급중: A 압력이 멈추고 B가 기준압 대비 0.2 bar 이상 하강(2~3틱 디바운스) → B 공급중으로 절체(중간 압력에서도 동작)
 *        · B 공급중: 대칭(B 멈춤 + A 0.2 bar 하강 → A 공급중)
 *        · 찾는 중(AUTO_FIND): 고점 대비 먼저 0.2 bar 하강한 쪽을 공급중으로 확정(동시면 하강폭이 큰 쪽)
 *        · 단일 틱 노이즈(±0.1 bar)·0.2 bar 미만 하강으로는 절체되지 않음
 *        · 미결선·센서고장·점검중·사용안함 실린더는 감지·절체 대상에서 제외
 *   3) 대기 실린더 표시: 현재 압력 그대로(50.0 bar), % 분모는 뱅크 만충압력(maxBar) 고정(50/150 = 33%, 100% 아님)
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import Module from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const outDir = mkdtempSync(path.join(tmpdir(), "cabinet-v228-test-"));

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

// ── 서버 엔진 로드 (db 모듈 스텁) ────────────────────────────────────────────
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
    getCylinderOperationStatus,
    isCylinderInService,
    isChannelDepleted,
    getCylinderDisplayState,
    pickActiveSupplyChannel,
    getPressurePercent,
    formatChannelPressure,
    formatPressureByUnit,
    resolveCabinetStartMode,
    getCabinetStartModeLabel,
  } = types;

  // ═══════════════════════════════════════════════════════════════════════
  console.log("1) 운영상태 — 하단 5개 외부 캐비닛은 단독·PLC연동 모두 적용");
  // ═══════════════════════════════════════════════════════════════════════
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
  const cabinetCh = (over = {}) => baseCh({ isExternalCabinet: true, ...over });
  const upperCh = (over = {}) => baseCh({ isExternalCabinet: false, ...over });

  check("외부 캐비닛(6~10번) MAINTENANCE → 단독·PLC연동 모두 MAINTENANCE", () => {
    for (const mode of ["STANDALONE", "PLC_LINKED"]) {
      assert.strictEqual(getCylinderOperationStatus(cabinetCh({ operationStatus: "MAINTENANCE" }), mode), "MAINTENANCE", mode);
      assert.strictEqual(getCylinderOperationStatus(cabinetCh({ operationStatus: "UNUSED" }), mode), "UNUSED", mode);
      assert.strictEqual(isCylinderInService(cabinetCh({ operationStatus: "UNUSED" }), mode), false, mode);
    }
  });
  check("상부 뱅크(1~5·11번)는 PLC연동에서 기존대로 운영상태 미적용(NORMAL)", () => {
    const ch = upperCh({ operationStatus: "MAINTENANCE" });
    assert.strictEqual(getCylinderOperationStatus(ch, "PLC_LINKED"), "NORMAL");
    assert.strictEqual(getCylinderOperationStatus(ch, "STANDALONE"), "MAINTENANCE");
    assert.strictEqual(isCylinderInService(ch, "PLC_LINKED"), true);
  });
  check("외부 캐비닛 점검중 → PLC연동에서도 '점검중' 표시(isOpen false, inService false)", () => {
    const s = getCylinderDisplayState(
      cabinetCh({ valveState: 0, pressureBar: 0, status: "DANGER", operationStatus: "MAINTENANCE" }),
      "PLC_LINKED"
    );
    assert.strictEqual(s.label, "점검중");
    assert.strictEqual(s.tone, "MAINTENANCE");
    assert.strictEqual(s.isOpen, false);
    assert.strictEqual(s.inService, false);
    assert.strictEqual(s.depleted, false);
  });
  check("외부 캐비닛 사용안함 → PLC연동에서도 '미사용' 표시", () => {
    const s = getCylinderDisplayState(
      cabinetCh({ valveState: 0, pressureBar: 0, status: "DANGER", operationStatus: "UNUSED" }),
      "PLC_LINKED"
    );
    assert.strictEqual(s.label, "미사용");
    assert.strictEqual(s.tone, "UNUSED");
    assert.strictEqual(s.isOpen, false);
  });
  check("외부 캐비닛 점검중·사용안함은 PLC연동 소진 판정(PLC 비트·저압)에서 제외", () => {
    for (const op of ["MAINTENANCE", "UNUSED"]) {
      assert.strictEqual(
        isChannelDepleted(
          cabinetCh({ pressureBar: 0, plcEmptyAlarm: true, operationStatus: op }),
          "PLC_LINKED"
        ),
        false,
        op
      );
      const s = getCylinderDisplayState(
        cabinetCh({ valveState: 1, pressureBar: 0, plcEmptyAlarm: true, operationStatus: op }),
        "PLC_LINKED"
      );
      assert.strictEqual(s.depleted, false, op);
    }
  });
  check("상부 뱅크는 PLC연동에서 점검중이어도 기존대로 소진 판정에 포함(변경 없음)", () => {
    assert.strictEqual(
      isChannelDepleted(upperCh({ pressureBar: 3, operationStatus: "MAINTENANCE" }), "PLC_LINKED"),
      true
    );
  });
  check("외부 캐비닛 점검중 실린더는 공급압력 선택(pickActiveSupplyChannel)에서 제외 → 반대쪽 대기통 폴백", () => {
    const chA = cabinetCh({ valveState: 0, pressureBar: 20, operationStatus: "MAINTENANCE" });
    const chB = cabinetCh({ valveState: 1, pressureBar: 50, operationStatus: "NORMAL" });
    for (const mode of ["STANDALONE", "PLC_LINKED"]) {
      const pick = pickActiveSupplyChannel(chA, chB, mode);
      assert.strictEqual(pick.side, "B", mode);
      assert.strictEqual(pick.channel.pressureBar, 50, mode);
      assert.strictEqual(pick.isSupply, false, mode);
      assert.strictEqual(pick.displayA.inService, false, mode);
    }
  });

  // ═══════════════════════════════════════════════════════════════════════
  console.log("2) 시작 뱅크(cabinetStartMode) + 0.2 bar 절체 상태 머신");
  // ═══════════════════════════════════════════════════════════════════════
  check("상수: 절체 하강 기준 0.2 bar · 디바운스 2~3틱", () => {
    assert.strictEqual(CABINET_DROP_TRIGGER_BAR, 0.2);
    assert.ok(CABINET_DEBOUNCE_TICKS >= 2 && CABINET_DEBOUNCE_TICKS <= 3, String(CABINET_DEBOUNCE_TICKS));
  });
  check("resolveCabinetStartMode — 값이 없으면(구 DB) 현재 공급 측(activeSide) 보존", () => {
    assert.strictEqual(resolveCabinetStartMode({ activeSide: "B" }), "B");
    assert.strictEqual(resolveCabinetStartMode({ activeSide: "A" }), "A");
    assert.strictEqual(resolveCabinetStartMode({ cabinetStartMode: "AUTO_FIND", activeSide: "A" }), "AUTO_FIND");
    assert.strictEqual(getCabinetStartModeLabel("AUTO_FIND"), "찾는 중");
    assert.strictEqual(getCabinetStartModeLabel("A"), "A 공급중");
    assert.strictEqual(getCabinetStartModeLabel("B"), "B 공급중");
  });

  // 테스트용 뱅크: 외부 캐비닛 8번 뱅크(CH-15=A, CH-16=B)
  const mkChannels = (overrides = {}) =>
    Array.from({ length: 22 }, (_, idx) => {
      const id = idx + 1;
      const bankIdx = Math.floor(idx / 2);
      const side = idx % 2 === 0 ? "A" : "B";
      return {
        id,
        side,
        isExternalCabinet: bankIdx >= 5 && bankIdx <= 9,
        pressureBar: 100.0,
        status: "NORMAL",
        valveState: 1,
        isUnwiredSensor: false,
        pressureUnavailable: false,
        operationStatus: "NORMAL",
        ...(overrides[idx] || {}),
      };
    });
  const mkBank = (over = {}) => ({
    id: "BANK-08",
    bankNumber: 8,
    gasName: "수소(N5)",
    chA: 15,
    chB: 16,
    activeSide: "A",
    mode: 1,
    switchPressureBar: 7.0,
    hysteresisBar: 2.0,
    warnPressureBar: 35.0,
    runTimeSec: 5.0,
    mxFixedSec: 2.5,
    isExternalCabinet: true,
    cabinetStartMode: "A",
    ...over,
  });

  /** 한 틱 실행: bank/channels 를 갱신하고 엔진이 돌려준 bank 를 반환 */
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

  // ── 2-1. A 공급중: A 정지 + B 0.2 bar 하강(중간 압력) → B 공급중 절체 ──────
  await (async () => {
    resetCabinetStartTracking();
    const bank = mkBank({ cabinetStartMode: "A", activeSide: "A" });
    const aSeries = [80.0, 79.5, 79.0, 79.0, 79.0, 79.0]; // 3틱 하강 후 정지(중간 압력 79 bar — 교체기준 7 bar 훨씬 위)
    const bSeries = [100.0, 100.0, 100.0, 99.5, 99.0, 98.5]; // A가 멈춘 뒤부터 기준압(100) 대비 0.2 bar 이상 하강
    let switchedAtTick = null;
    let last = null;
    for (let i = 0; i < aSeries.length; i += 1) {
      const chs = mkChannels({
        14: { pressureBar: aSeries[i], valveState: i === 0 ? 0 : bank.activeSide === "A" ? 0 : 1 },
        15: { pressureBar: bSeries[i], valveState: bank.activeSide === "B" ? 0 : 1 },
      });
      last = await tick(bank, chs);
      // 엔진이 돌려준 bank(활성 측)로 다음 틱을 이어간다
      bank.activeSide = last.bank.activeSide;
      bank.cabinetStartMode = last.bank.cabinetStartMode;
      if (last.bank.activeSide === "B" && switchedAtTick === null) switchedAtTick = i + 1;
    }
    check("A 공급중(중간 압력 79 bar): A 정지 + B 0.2 bar 하강 3틱 → B 공급중으로 절체", () => {
      assert.strictEqual(switchedAtTick, 6, `switchedAtTick=${switchedAtTick}`);
      assert.strictEqual(last.bank.activeSide, "B");
      assert.strictEqual(last.bank.cabinetStartMode, "B");
    });
    check("절체 틱: 밸브 상태 A=대기(1)·B=공급(0) 로 갱신", () => {
      assert.strictEqual(last.chs[14].valveState, 1);
      assert.strictEqual(last.chs[15].valveState, 0);
    });
    check("절체 전(5틱): 아직 A 공급중 유지 — 디바운스 동작", () => {
      assert.notStrictEqual(switchedAtTick, 5);
    });
    check("절체 시 감사로그 CABINET_AUTO_SWITCH + BANK_SWITCHED 알림", () => {
      const audit = last.audit.find((a) => a.action === "CABINET_AUTO_SWITCH");
      assert.ok(audit, "CABINET_AUTO_SWITCH 감사로그 없음");
      assert.strictEqual(audit.target, "BANK-08");
      assert.ok(last.alerts.some((a) => a.code === "BANK_SWITCHED"), "BANK_SWITCHED 알림 없음");
    });
  })();

  // ── 2-2. B 공급중: 대칭(B 정지 + A 0.2 bar 하강 → A 공급중) ─────────────────
  await (async () => {
    resetCabinetStartTracking();
    const bank = mkBank({ cabinetStartMode: "B", activeSide: "B" });
    const aSeries = [120.0, 120.0, 120.0, 119.6, 119.2, 118.8];
    const bSeries = [40.0, 39.5, 39.0, 39.0, 39.0, 39.0];
    let switchedAtTick = null;
    let last = null;
    for (let i = 0; i < aSeries.length; i += 1) {
      const chs = mkChannels({
        14: { pressureBar: aSeries[i], valveState: bank.activeSide === "A" ? 0 : 1 },
        15: { pressureBar: bSeries[i], valveState: bank.activeSide === "B" ? 0 : 1 },
      });
      last = await tick(bank, chs);
      bank.activeSide = last.bank.activeSide;
      bank.cabinetStartMode = last.bank.cabinetStartMode;
      if (last.bank.activeSide === "A" && switchedAtTick === null) switchedAtTick = i + 1;
    }
    check("B 공급중: B 정지 + A 0.2 bar 하강 3틱 → A 공급중으로 절체(대칭)", () => {
      assert.strictEqual(switchedAtTick, 6, `switchedAtTick=${switchedAtTick}`);
      assert.strictEqual(last.bank.activeSide, "A");
      assert.strictEqual(last.bank.cabinetStartMode, "A");
      assert.strictEqual(last.chs[14].valveState, 0);
      assert.strictEqual(last.chs[15].valveState, 1);
    });
  })();

  // ── 2-3. 찾는 중(AUTO_FIND): 먼저 0.2 bar 하강한 쪽을 공급중으로 확정 ─────────
  await (async () => {
    resetCabinetStartTracking();
    const bank = mkBank({ cabinetStartMode: "AUTO_FIND", activeSide: "A" });
    // 1~2틱 양쪽 정지(기준압 100/100) → 3틱째부터 B만 하강
    const aSeries = [100.0, 100.0, 100.0, 100.0, 100.0, 100.0];
    const bSeries = [100.0, 100.0, 99.6, 99.2, 98.8, 98.4];
    let resolvedAt = null;
    let resolvedTick = null;
    let last = null;
    for (let i = 0; i < aSeries.length; i += 1) {
      const chs = mkChannels({
        14: { pressureBar: aSeries[i], valveState: 0 },
        15: { pressureBar: bSeries[i], valveState: 1 },
      });
      last = await tick(bank, chs);
      bank.activeSide = last.bank.activeSide;
      bank.cabinetStartMode = last.bank.cabinetStartMode;
      if (last.bank.cabinetStartMode !== "AUTO_FIND" && resolvedAt === null) {
        resolvedAt = i + 1;
        resolvedTick = last;
      }
    }
    check("찾는 중: B만 기준압 대비 0.2 bar 하강 3틱 → B 공급중으로 확정", () => {
      assert.strictEqual(resolvedAt, 5, `resolvedAt=${resolvedAt}`);
      assert.strictEqual(last.bank.cabinetStartMode, "B");
      assert.strictEqual(last.bank.activeSide, "B");
      assert.strictEqual(last.chs[14].valveState, 1);
      assert.strictEqual(last.chs[15].valveState, 0);
    });
    check("찾는 중 확정 시 감사로그 CABINET_START_FOUND + 알림", () => {
      assert.ok(resolvedTick, "확정 틱 없음");
      assert.ok(
        resolvedTick.audit.some((a) => a.action === "CABINET_START_FOUND"),
        "CABINET_START_FOUND 감사로그 없음"
      );
      assert.ok(
        resolvedTick.alerts.some((a) => a.code === "CABINET_START_FOUND"),
        "CABINET_START_FOUND 알림 없음"
      );
    });
  })();

  // ── 2-4. 찾는 중: 양쪽 동시 하강 → 하강폭이 큰 쪽 선택 ───────────────────────
  await (async () => {
    resetCabinetStartTracking();
    const bank = mkBank({ cabinetStartMode: "AUTO_FIND", activeSide: "A" });
    // A: 0.5 bar/틱 하강 (3틱 뒤 -1.5), B: 0.3 bar/틱 하강 (3틱 뒤 -0.9)
    const aSeries = [100.0, 99.5, 99.0, 98.5];
    const bSeries = [100.0, 99.7, 99.4, 99.1];
    let last = null;
    for (let i = 0; i < aSeries.length; i += 1) {
      const chs = mkChannels({ 14: { pressureBar: aSeries[i] }, 15: { pressureBar: bSeries[i] } });
      last = await tick(bank, chs);
    }
    check("찾는 중: 양쪽 동시 0.2 bar 하강 → 하강폭이 큰 A를 공급중으로 확정", () => {
      assert.strictEqual(last.bank.cabinetStartMode, "A");
      assert.strictEqual(last.bank.activeSide, "A");
      assert.strictEqual(last.chs[14].valveState, 0);
      assert.strictEqual(last.chs[15].valveState, 1);
    });
  })();

  // ── 2-5. 노이즈 디바운스: 단일 틱 0.2 bar 딥은 절체하지 않음 ─────────────────
  await (async () => {
    resetCabinetStartTracking();
    const bank = mkBank({ cabinetStartMode: "A", activeSide: "A" });
    // A는 계속 정지(80.0 고정) — B가 한 틱만 99.7로 튀었다가 원복, 뒤에 2틱만 연속 하강
    const bSeries = [100.0, 99.7, 100.0, 99.8, 99.8, 100.0, 99.9, 99.8];
    let switched = false;
    let last = null;
    for (let i = 0; i < bSeries.length; i += 1) {
      const chs = mkChannels({
        14: { pressureBar: 80.0, valveState: 0 },
        15: { pressureBar: bSeries[i], valveState: 1 },
      });
      last = await tick(bank, chs);
      if (last.bank.activeSide !== "A") switched = true;
    }
    check("단일 틱 0.2 bar 딥·2틱 연속 하강(0.2 bar 미만 포함)으로는 절체되지 않음", () => {
      assert.strictEqual(switched, false);
      assert.strictEqual(last.bank.activeSide, "A");
      assert.strictEqual(last.bank.cabinetStartMode, "A");
    });
  })();

  // ── 2-6. 0.2 bar 미만 하강은 절체 트리거 아님 ────────────────────────────────
  await (async () => {
    resetCabinetStartTracking();
    const bank = mkBank({ cabinetStartMode: "A", activeSide: "A" });
    let last = null;
    for (let i = 0; i < 6; i += 1) {
      const chs = mkChannels({
        14: { pressureBar: 80.0, valveState: 0 },
        15: { pressureBar: 100.0 - (i >= 1 ? 0.1 : 0), valveState: 1 }, // 최대 하강 0.1 bar (< 0.2)
      });
      last = await tick(bank, chs);
    }
    check("B 하강이 0.1 bar(< 0.2 bar) 뿐이면 A 정지 상태여도 절체 안 함", () => {
      assert.strictEqual(last.bank.activeSide, "A");
      assert.strictEqual(last.bank.cabinetStartMode, "A");
    });
  })();

  // ── 2-7. 운영상태 제외: 사용안함·점검중·미결선 실린더는 감지 대상 아님 ───────
  await (async () => {
    resetCabinetStartTracking();
    const bank = mkBank({ cabinetStartMode: "A", activeSide: "A" });
    let last = null;
    for (let i = 0; i < 6; i += 1) {
      const chs = mkChannels({
        14: { pressureBar: 80.0, valveState: 0 },
        15: { pressureBar: 100.0 - i * 0.5, valveState: 1, operationStatus: "UNUSED" }, // 사용안함 B가 하강해도
      });
      last = await tick(bank, chs);
    }
    check("B 사용안함(UNUSED): 하강해도 절체하지 않음(운영상태 제외)", () => {
      assert.strictEqual(last.bank.activeSide, "A");
      assert.strictEqual(last.bank.cabinetStartMode, "A");
    });

    resetCabinetStartTracking();
    const bank2 = mkBank({ cabinetStartMode: "A", activeSide: "A" });
    let last2 = null;
    for (let i = 0; i < 6; i += 1) {
      const chs = mkChannels({
        14: { pressureBar: 80.0, valveState: 0 },
        15: { pressureBar: 100.0 - i * 0.5, valveState: 1, isUnwiredSensor: true }, // 미결선 B
      });
      last2 = await tick(bank2, chs);
    }
    check("B 미결선(음수 raw): 하강해도 절체하지 않음", () => {
      assert.strictEqual(last2.bank.activeSide, "A");
      assert.strictEqual(last2.bank.cabinetStartMode, "A");
    });

    resetCabinetStartTracking();
    const bank3 = mkBank({ cabinetStartMode: "A", activeSide: "A" });
    let last3 = null;
    for (let i = 0; i < 3; i += 1) {
      const chs = mkChannels({
        14: { pressureBar: 80.0, valveState: 0, operationStatus: "MAINTENANCE" }, // 공급 측 A가 점검중
        15: { pressureBar: 100.0, valveState: 1 },
      });
      last3 = await tick(bank3, chs);
    }
    check("A 점검중(MAINTENANCE): 감시 가능한 B가 공급 측으로 자동 보정", () => {
      assert.strictEqual(last3.bank.activeSide, "B");
      assert.strictEqual(last3.bank.cabinetStartMode, "B");
      assert.strictEqual(last3.chs[14].valveState, 1);
      assert.strictEqual(last3.chs[15].valveState, 0);
    });
  })();

  // ── 2-7b. 점검중·사용안함 예비 실린더는 사전예고(STANDBY_EMPTY_WARN) 알람 대상 제외 ──
  await (async () => {
    resetCabinetStartTracking();
    const mkWarnBank = (id, bankNumber) =>
      mkBank({ id, bankNumber, chA: bankNumber * 2 - 1, chB: bankNumber * 2, cabinetStartMode: "A", activeSide: "A" });
    // 9번 뱅크(CH-17=A, CH-18=B): 주 A 저압(5 bar ≤ 예고 35 bar) + 예비 B 비어 있음(3 bar) + B 사용안함
    const bank9 = mkWarnBank("BANK-09", 9);
    const chs9 = mkChannels({
      16: { pressureBar: 5.0, valveState: 0 },
      17: { pressureBar: 3.0, valveState: 1, operationStatus: "UNUSED" },
    });
    let res9 = null;
    let warn9 = false;
    for (let i = 0; i < 3; i += 1) {
      res9 = await tick(bank9, chs9);
      if (res9.alerts.some((a) => a.code === "STANDBY_EMPTY_WARN")) warn9 = true;
    }
    check("외부 캐비닛 예비 실린더가 사용안함(UNUSED) → STANDBY_EMPTY_WARN 알람 없음", () => {
      assert.strictEqual(warn9, false);
    });
    // 10번 뱅크(CH-19=A, CH-20=B): 같은 조건이지만 예비 B가 정상운영 → 알람 발생(첫 틱 1회)
    const bank10 = mkBank({ ...mkWarnBank("BANK-10", 10), switchPressureBar: 5.0, hysteresisBar: 1.0, warnPressureBar: 8.0 });
    const chs10 = mkChannels({
      18: { pressureBar: 5.0, valveState: 0 },
      19: { pressureBar: 3.0, valveState: 1, operationStatus: "NORMAL" },
    });
    let warn10 = false;
    for (let i = 0; i < 3; i += 1) {
      const r = await tick(bank10, chs10);
      if (r.alerts.some((a) => a.code === "STANDBY_EMPTY_WARN")) warn10 = true;
    }
    check("같은 조건에서 예비 실린더가 정상운영 → STANDBY_EMPTY_WARN 알람 발생(기존 동작 유지)", () => {
      assert.strictEqual(warn10, true);
    });
  })();

  // ── 2-8. 상부 뱅크(비캐비닛) PLC연동 절체 로직은 건드리지 않음 ───────────────
  //  · v2.29부터 단독(STANDALONE) 모드에서는 상부 뱅크도 캐비닛 제어(0.2 bar 절체)를 적용하므로,
  //    여기서는 PLC연동(PLC_LINKED) 모드에서 기존처럼 실제 밸브·교체압력 기준으로만 동작하는지 확인합니다.
  await (async () => {
    const upperBank = mkBank({ id: "BANK-03", bankNumber: 3, chA: 5, chB: 6, isExternalCabinet: false, cabinetStartMode: undefined });
    const chs = mkChannels({
      4: { pressureBar: 100.0, valveState: 0, isExternalCabinet: false, depletionAlarmMode: "PLC_LINKED" },
      5: { pressureBar: 100.0, valveState: 1, isExternalCabinet: false, depletionAlarmMode: "PLC_LINKED" },
    });
    // 고압(100 bar) 상태에서 B가 하강해도 상부 뱅크 Auto/Smart AI 절체는 기존처럼 교체압력(7 bar) 이하에서만
    let last = null;
    for (let i = 0; i < 5; i += 1) {
      chs[5].pressureBar = 100.0 - i * 0.5;
      last = await tick(upperBank, chs, { depletionAlarmMode: "PLC_LINKED" });
    }
    check("상부 3번 뱅크는 PLC연동에서 중간 압력 자동 절체 없음(기존 동작 유지)", () => {
      assert.strictEqual(last.bank.activeSide, "A");
    });
  })();

  // ═══════════════════════════════════════════════════════════════════════
  console.log("3) 대기 실린더 표시 — 현재 압력 그대로 + % 분모 maxBar 고정");
  // ═══════════════════════════════════════════════════════════════════════
  check("대기 실린더(대기중) 표시 상태는 압력값을 기준압으로 바꾸지 않음(50.0 bar 그대로)", () => {
    const standby = cabinetCh({ valveState: 1, pressureBar: 50.0, maxBar: 150, status: "SHUTOFF" });
    const s = getCylinderDisplayState(standby, "STANDALONE");
    assert.strictEqual(s.label, "대기중");
    assert.strictEqual(standby.pressureBar, 50.0);
    assert.strictEqual(formatChannelPressure(standby, 1), "50.0");
    const s2 = getCylinderDisplayState(standby, "PLC_LINKED");
    assert.strictEqual(s2.label, "대기중");
    assert.strictEqual(formatChannelPressure(standby, 1), "50.0");
  });
  check("% 분모는 maxBar 고정: 50/150 = 33% (A/B 큰 값 기준 100% 아님)", () => {
    assert.strictEqual(getPressurePercent(50, 150), 33);
    assert.strictEqual(formatChannelPressure(cabinetCh({ pressureBar: 50, maxBar: 150 }), 3), "33");
    assert.strictEqual(formatPressureByUnit(50, 3, 150), "33");
    // 공급 A=120 bar, 대기 B=110 bar 여도 B의 %는 maxBar(150) 기준 73% — 공급압(120) 기준 92%가 아니다
    assert.strictEqual(getPressurePercent(110, 150), 73);
    assert.notStrictEqual(getPressurePercent(110, 150), 92);
  });
  check("아세틸렌(maxBar 25): 대기 24 bar → 96%, 50 bar면 200% (v2.30 100% 상한 해제)", () => {
    assert.strictEqual(getPressurePercent(24, 25), 96);
    assert.strictEqual(getPressurePercent(50, 25), 200);
  });
  check("대기 실린더 %는 상단 공급압력 % 변환(formatChannelPressure)과 같은 getPressurePercent 사용", () => {
    for (const [p, max] of [
      [50, 150],
      [110, 150],
      [24, 25],
      [107, 107],
      [0, 150],
    ]) {
      assert.strictEqual(
        String(getPressurePercent(p, max)),
        formatChannelPressure(cabinetCh({ pressureBar: p, maxBar: max }), 3)
      );
    }
  });
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

console.log(`\n하단 5개 캐비닛 v2.28 테스트: 통과 ${passed}건 / 실패 ${failed}건`);
process.exit(failed === 0 ? 0 : 1);
