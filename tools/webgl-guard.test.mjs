#!/usr/bin/env node
/**
 * 파일명: tools/webgl-guard.test.mjs
 * 역할: 3D 자동 복구 판정기(src/components/dashboard/webglGuard.ts) 회귀 테스트
 *
 *   실행: node tools/webgl-guard.test.mjs   (저장소 루트에서)
 *   - webglGuard.ts 를 tsc 로 임시 폴더에 컴파일한 뒤, 3D/2D 전환 규칙을 검증한다.
 *   - "빈 화면 1회로 2D 폴백 확정" 되지 않는지, 폴백 후 5초 간격 3D 복귀가 되는지,
 *     절전 복귀 시 카운터가 초기화되는지, 3D↔2D 전환 로그가 남는지를 확인한다.
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const outDir = mkdtempSync(path.join(tmpdir(), "webgl-guard-test-"));

try {
  execFileSync(
    process.execPath,
    [
      path.join(root, "node_modules", "typescript", "bin", "tsc"),
      path.join(root, "src", "components", "dashboard", "webglGuard.ts"),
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
  const { WebGLViewGuard, isCanvasBlank } = require(path.join(outDir, "webglGuard.js"));

  let passed = 0;
  const failed = [];
  const test = (name, fn) => {
    try {
      fn();
      passed += 1;
    } catch (e) {
      failed.push(`${name}: ${e.message}`);
    }
  };

  const blank = { blank: true, lost: false };
  const ok = { blank: false, lost: false };
  const lost = { blank: true, lost: true };

  test("블랭크 1·2회는 화면 유지(hold), 3회째 3D 재생성", () => {
    const g = new WebGLViewGuard();
    assert.strictEqual(g.observe(1000, blank), "hold");
    assert.strictEqual(g.observe(1500, blank), "hold");
    assert.strictEqual(g.observe(2000, blank), "rebuild");
    assert.strictEqual(g.mode, "3d");
  });

  test("블랭크 사이 정상 프레임 → 카운터 초기화 (일시적 블랭크 오탐 방지)", () => {
    const g = new WebGLViewGuard();
    g.observe(1000, blank);
    g.observe(1200, blank);
    assert.strictEqual(g.observe(1400, ok), "draw");
    assert.strictEqual(g.blankChecks, 0);
    assert.strictEqual(g.observe(1600, blank), "hold");
  });

  test("3D 재생성 성공 → 3D 유지", () => {
    const g = new WebGLViewGuard();
    g.observe(1000, blank);
    g.observe(1500, blank);
    assert.strictEqual(g.observe(2000, blank), "rebuild");
    assert.strictEqual(g.onRebuildResult(2100, true), "draw");
    assert.strictEqual(g.mode, "3d");
  });

  test("3D 재생성 실패 → 2D 폴백, 5초 뒤 재시도 예약", () => {
    const g = new WebGLViewGuard();
    g.observe(1000, blank);
    g.observe(1500, blank);
    g.observe(2000, blank);
    assert.strictEqual(g.onRebuildResult(2100, false), "fallback");
    assert.strictEqual(g.mode, "2d");
    assert.strictEqual(g.shouldRetry3D(7099), false);
    assert.strictEqual(g.shouldRetry3D(7100), true);
  });

  test("폴백 중 재시도 성공 → 3D 자동 복귀", () => {
    const g = new WebGLViewGuard();
    g.observe(1000, blank);
    g.observe(1500, blank);
    g.observe(2000, blank);
    g.onRebuildResult(2100, false);
    assert.strictEqual(g.onRetryResult(7100, true), "draw");
    assert.strictEqual(g.mode, "3d");
    assert.strictEqual(g.recoveries, 1);
    assert.strictEqual(g.shouldRetry3D(99999), false);
  });

  test("폴백 재시도 실패 간격 5→10→20→30초(상한)", () => {
    const g = new WebGLViewGuard();
    g.observe(1000, blank);
    g.observe(1500, blank);
    g.observe(2000, blank);
    g.onRebuildResult(2100, false); // 다음 7100
    g.onRetryResult(7100, false); // +10초 → 17100
    assert.strictEqual(g.shouldRetry3D(17099), false);
    assert.strictEqual(g.shouldRetry3D(17100), true);
    g.onRetryResult(17100, false); // +20초 → 37100
    assert.strictEqual(g.shouldRetry3D(37099), false);
    assert.strictEqual(g.shouldRetry3D(37100), true);
    g.onRetryResult(37100, false); // +30초(상한) → 67100
    assert.strictEqual(g.shouldRetry3D(67100), true);
    g.onRetryResult(67100, false); // 상한 유지 → 97100
    assert.strictEqual(g.shouldRetry3D(97099), false);
    assert.strictEqual(g.shouldRetry3D(97100), true);
  });

  test("컨텍스트 손실은 3.5초 대기 후 재생성, 그 전에는 화면 유지", () => {
    const g = new WebGLViewGuard();
    assert.strictEqual(g.observe(1000, lost), "hold");
    assert.strictEqual(g.observe(3500, lost), "hold");
    assert.strictEqual(g.observe(4499, lost), "hold");
    assert.strictEqual(g.observe(4500, lost), "rebuild");
  });

  test("컨텍스트 손실이 3.5초 안에 자연 복구되면 재생성 없이 3D 유지", () => {
    const g = new WebGLViewGuard();
    assert.strictEqual(g.observe(1000, lost), "hold");
    assert.strictEqual(g.observe(3000, lost), "hold");
    assert.strictEqual(g.observe(3600, ok), "draw");
    assert.strictEqual(g.mode, "3d");
    assert.strictEqual(g.rebuildAttempts, 0);
    assert.strictEqual(g.transitions().length, 0);
  });

  test("폴백 중 컨텍스트 손실은 2D 표시 유지", () => {
    const g = new WebGLViewGuard();
    g.startInFallback(1000);
    assert.strictEqual(g.observe(1100, lost), "fallback");
    assert.strictEqual(g.observe(1200, blank), "fallback");
  });

  test("프레임 공백 2.5초 초과(절전 복귀) → 판정 초기화", () => {
    const g = new WebGLViewGuard();
    g.noteTick(1000);
    g.observe(1100, blank);
    g.observe(1200, blank);
    g.noteTick(1300);
    assert.strictEqual(g.noteTick(6000), true);
    assert.strictEqual(g.blankChecks, 0);
  });

  test("폴백 중 절전 복귀 → 즉시 3D 재시도", () => {
    const g = new WebGLViewGuard();
    g.startInFallback(1000);
    g.noteTick(5000);
    g.noteTick(9000);
    assert.strictEqual(g.shouldRetry3D(9000), true);
  });

  test("초기 WebGL 생성 실패 → 2D로 시작, 5초 뒤 재시도", () => {
    const g = new WebGLViewGuard();
    g.startInFallback(2000);
    assert.strictEqual(g.mode, "2d");
    assert.strictEqual(g.shouldRetry3D(6999), false);
    assert.strictEqual(g.onRetryResult(7000, true), "draw");
    assert.strictEqual(g.mode, "3d");
  });

  // ── v2.20: 3D↔2D 전환 로그 ────────────────────────────────────────────────
  test("전환 로그: 초기화 실패(init_failed) 3d→2d 1건 기록", () => {
    const g = new WebGLViewGuard();
    g.startInFallback(1000);
    const logs = g.transitions();
    assert.strictEqual(logs.length, 1);
    assert.strictEqual(logs[0].direction, "3d->2d");
    assert.strictEqual(logs[0].reason, "init_failed");
    assert.strictEqual(logs[0].at, 1000);
    assert.strictEqual(logs[0].durationMs, 0);
    assert.strictEqual(g.snapshot().fallbackReason, "init_failed");
  });

  test("전환 로그: 빈 화면(blank_frames) 폴백 + 복귀 소요·재시도 횟수 기록", () => {
    const g = new WebGLViewGuard();
    g.observe(1000, blank);
    g.observe(1500, blank);
    g.observe(2000, blank);
    g.onRebuildResult(2100, false); // 2d 진입 (2100)
    g.onRetryResult(7100, false); // 재시도 1회 실패 → 17100
    g.onRetryResult(17100, true); // 3d 복귀
    const logs = g.transitions();
    assert.strictEqual(logs.length, 2);
    assert.deepStrictEqual(
      logs.map((e) => [e.direction, e.reason]),
      [
        ["3d->2d", "blank_frames"],
        ["2d->3d", "blank_frames"],
      ]
    );
    assert.strictEqual(logs[1].durationMs, 17100 - 2100);
    assert.strictEqual(logs[1].retryCount, 1);
    assert.strictEqual(g.snapshot().fallbackSince, null);
  });

  test("전환 로그: 컨텍스트 손실(context_lost) 사유 기록", () => {
    const g = new WebGLViewGuard();
    g.observe(1000, lost);
    g.observe(4500, lost);
    assert.strictEqual(g.onRebuildResult(4600, false), "fallback");
    const logs = g.transitions();
    assert.strictEqual(logs[0].reason, "context_lost");
    assert.strictEqual(g.snapshot().fallbackReason, "context_lost");
  });

  test("전환 로그: onTransition 콜백이 전환 2건을 받는다", () => {
    const seen = [];
    const g = new WebGLViewGuard({ onTransition: (e) => seen.push(`${e.direction}:${e.reason}`) });
    g.startInFallback(1000);
    g.onRetryResult(6000, true);
    assert.deepStrictEqual(seen, ["3d->2d:init_failed", "2d->3d:init_failed"]);
  });

  test("전환 로그: 폴백 중 절전 복귀는 전환으로 기록하지 않는다", () => {
    const g = new WebGLViewGuard();
    g.startInFallback(1000);
    g.onWake(3000);
    g.noteTick(5000);
    g.noteTick(9000);
    assert.strictEqual(g.transitions().length, 1);
    assert.strictEqual(g.shouldRetry3D(9000), true);
  });

  test("전환 로그: 콜백이 예외를 내도 판정은 계속된다", () => {
    const g = new WebGLViewGuard({
      onTransition: () => {
        throw new Error("log fail");
      },
    });
    g.startInFallback(1000);
    assert.strictEqual(g.mode, "2d");
    assert.strictEqual(g.onRetryResult(6000, true), "draw");
    assert.strictEqual(g.transitions().length, 2);
  });

  test("전환 로그: 최근 100건까지만 유지", () => {
    const g = new WebGLViewGuard();
    for (let i = 0; i < 60; i++) {
      const t = i * 10000;
      g.startInFallback(t);
      g.onRetryResult(t + 5000, true);
    }
    assert.strictEqual(g.transitions().length, 100);
    assert.strictEqual(g.transitions()[99].direction, "2d->3d");
  });

  const previewOf = (bytes, throwOnRead) => ({
    canvas: { width: 4, height: 4 },
    clearRect() {},
    drawImage() {},
    getImageData() {
      if (throwOnRead) throw new Error("security");
      return { data: bytes };
    },
  });

  test("알파가 모두 0이면 블랭크", () => {
    assert.strictEqual(isCanvasBlank({}, previewOf(new Uint8Array(64), false)), true);
  });

  test("알파가 하나라도 있으면 정상", () => {
    const alpha = new Uint8Array(64);
    alpha[3] = 7;
    assert.strictEqual(isCanvasBlank({}, previewOf(alpha, false)), false);
  });

  test("읽기 실패는 보수적으로 정상 처리", () => {
    assert.strictEqual(isCanvasBlank({}, previewOf(null, true)), false);
    assert.strictEqual(isCanvasBlank(null, null), false);
  });

  test("차단 감지형 백오프: blocked=true 이면 30초 상한 간격으로 바로 대기", () => {
    const g = new WebGLViewGuard();
    g.observe(1000, lost);
    g.observe(4500, lost);
    assert.strictEqual(g.onRebuildResult(4600, { ok: false, blocked: true }), "fallback");
    const snap1 = g.snapshot(4600);
    assert.strictEqual(snap1.blockedSuspected, true);
    assert.strictEqual(snap1.nextRetryInMs, 30000);
    assert.strictEqual(g.shouldRetry3D(34599), false);
    assert.strictEqual(g.shouldRetry3D(34600), true);
    g.onRetryResult(34600, { ok: false, blocked: true });
    assert.strictEqual(g.snapshot(34600).nextRetryInMs, 30000);
    assert.strictEqual(g.onRetryResult(64600, { ok: true }), "draw");
    assert.strictEqual(g.snapshot(64600).blockedSuspected, false);
  });

  test("스냅샷 진단: lostWaitMs 및 수동 테스트 출처(manual_test) 태깅·초기화", () => {
    const g = new WebGLViewGuard();
    g.markNextSource("manual_test");
    assert.strictEqual(g.observe(1000, lost), "hold");
    assert.strictEqual(g.snapshot(2500).lostWaitMs, 1500);
    assert.strictEqual(g.observe(4500, lost), "rebuild");
    assert.strictEqual(g.onRebuildResult(4600, false), "fallback");
    assert.strictEqual(g.onRetryResult(9600, true), "draw");
    const logs = g.transitions();
    assert.strictEqual(logs[0].source, "manual_test");
    assert.strictEqual(logs[1].source, "manual_test");
    // 복귀 후 다음 실제 운전 장애는 runtime으로 초기화되어야 함
    g.startInFallback(20000);
    assert.strictEqual(g.transitions()[2].source, "runtime");
  });

  console.log(`webglGuard 테스트: 통과 ${passed}건 / 실패 ${failed.length}건`);
  if (failed.length) {
    for (const f of failed) console.error("  ✗ " + f);
    process.exitCode = 1;
  }
} finally {
  rmSync(outDir, { recursive: true, force: true });
}
