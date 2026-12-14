#!/usr/bin/env node
/**
 * 파일명: tools/webgl-guard.test.mjs
 * 역할: 3D 자동 복구 판정기(src/components/dashboard/webglGuard.ts) 회귀 테스트
 *
 *   실행: node tools/webgl-guard.test.mjs   (저장소 루트에서)
 *   - webglGuard.ts 를 tsc 로 임시 폴더에 컴파일한 뒤, 3D/2D 전환 규칙을 검증한다.
 *   - "빈 화면 1회로 2D 폴백 확정" 되지 않는지, 폴백 후 10초 간격 3D 복귀가 되는지,
 *     절전 복귀 시 카운터가 초기화되는지를 확인한다.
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

  test("3D 재생성 실패 → 2D 폴백, 10초 뒤 재시도 예약", () => {
    const g = new WebGLViewGuard();
    g.observe(1000, blank);
    g.observe(1500, blank);
    g.observe(2000, blank);
    assert.strictEqual(g.onRebuildResult(2100, false), "fallback");
    assert.strictEqual(g.mode, "2d");
    assert.strictEqual(g.shouldRetry3D(12099), false);
    assert.strictEqual(g.shouldRetry3D(12100), true);
  });

  test("폴백 중 재시도 성공 → 3D 자동 복귀", () => {
    const g = new WebGLViewGuard();
    g.observe(1000, blank);
    g.observe(1500, blank);
    g.observe(2000, blank);
    g.onRebuildResult(2100, false);
    assert.strictEqual(g.onRetryResult(12100, true), "draw");
    assert.strictEqual(g.mode, "3d");
    assert.strictEqual(g.recoveries, 1);
    assert.strictEqual(g.shouldRetry3D(99999), false);
  });

  test("폴백 재시도 실패 간격 10→20→40→60초(상한)", () => {
    const g = new WebGLViewGuard();
    g.observe(1000, blank);
    g.observe(1500, blank);
    g.observe(2000, blank);
    g.onRebuildResult(2100, false); // 다음 12100
    g.onRetryResult(12100, false); // +20초
    assert.strictEqual(g.shouldRetry3D(32099), false);
    assert.strictEqual(g.shouldRetry3D(32100), true);
    g.onRetryResult(32100, false); // +40초
    g.onRetryResult(72100, false); // +60초
    assert.strictEqual(g.shouldRetry3D(132100), true);
  });

  test("컨텍스트 손실은 1.2초 대기 후 재생성, 그 전에는 화면 유지", () => {
    const g = new WebGLViewGuard();
    assert.strictEqual(g.observe(1000, lost), "hold");
    assert.strictEqual(g.observe(1800, lost), "hold");
    assert.strictEqual(g.observe(2200, lost), "rebuild");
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

  test("초기 WebGL 생성 실패 → 2D로 시작, 10초 뒤 재시도", () => {
    const g = new WebGLViewGuard();
    g.startInFallback(2000);
    assert.strictEqual(g.mode, "2d");
    assert.strictEqual(g.shouldRetry3D(11999), false);
    assert.strictEqual(g.onRetryResult(12000, true), "draw");
    assert.strictEqual(g.mode, "3d");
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

  console.log(`webglGuard 테스트: 통과 ${passed}건 / 실패 ${failed.length}건`);
  if (failed.length) {
    for (const f of failed) console.error("  ✗ " + f);
    process.exitCode = 1;
  }
} finally {
  rmSync(outDir, { recursive: true, force: true });
}
