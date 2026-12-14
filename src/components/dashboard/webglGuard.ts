"use client";

/**
 * 파일명: src/components/dashboard/webglGuard.ts
 * 역할: 3D(WebGL) 관제 뷰의 자동 복구 판정기 — "3D가 2D로 떨어진 뒤 돌아오지 않는" 문제 방지
 *
 *  · GPU/드라이버가 순간적으로 투명 프레임을 내보내거나(절전 복귀·리사이즈·탭 전환)
 *    컨텍스트를 잃었을 때, 1회 관측만으로 2D 폴백을 확정하지 않는다.
 *  · 연속 N회(기본 3회) 확인 후 3D 렌더러 재생성을 먼저 시도하고,
 *    재생성한 3D도 빈 화면이면 그때만 2D 폴백으로 내려간다.
 *  · 폴백 상태에서도 10초 → 20초 → 40초 → 60초 간격으로 3D 복귀를 계속 재시도해
 *    GPU가 살아나면 자동으로 3D 화면으로 돌아온다.
 *  · 프레임이 2.5초 이상 끊긴 경우(절전 복귀·탭 복귀)는 이전 관측값을 신뢰하지 않고 초기화한다.
 *
 * DOM·Three.js에 의존하지 않는 순수 판정 로직이므로 단위 테스트로 검증한다
 * (tools/webgl-guard.test.mjs).
 */

export type WebGLViewMode = "3d" | "2d";

/** 판정기가 화면 쪽에 지시하는 동작 */
export type GuardDirective =
  | "draw" // 3D 정상 — 이번 프레임을 화면에 반영
  | "hold" // 아직 확정 전 — 직전 화면 유지(빈 화면 깜박임 방지)
  | "rebuild" // 3D 렌더러(WebGLRenderer·씬) 재생성 필요
  | "fallback"; // 2D 폴백 표시

export interface WebGLGuardOptions {
  /** 투명(블랭크) 프레임이 몇 번 연속 관측되어야 확정할지 (기본 3) */
  blankConfirmChecks?: number;
  /** 2D 폴백으로 내려가기 전에 3D 렌더러 재생성을 시도할 횟수 (기본 1) */
  maxRebuildAttempts?: number;
  /** 컨텍스트 손실 감지 후 재생성까지 기다리는 시간 (기본 1200ms) */
  lostRebuildDelayMs?: number;
  /** 폴백 상태에서 3D 복귀를 처음 재시도하는 간격 (기본 10000ms) */
  recoverIntervalMs?: number;
  /** 재시도 간격 상한 (기본 60000ms) */
  maxRecoverIntervalMs?: number;
  /** 이 시간 이상 프레임이 끊기면 절전·탭 복귀로 보고 판정을 초기화 (기본 2500ms) */
  wakeGapMs?: number;
}

const DEFAULTS: Required<WebGLGuardOptions> = {
  blankConfirmChecks: 3,
  maxRebuildAttempts: 1,
  lostRebuildDelayMs: 1200,
  recoverIntervalMs: 10000,
  maxRecoverIntervalMs: 60000,
  wakeGapMs: 2500,
};

/** 한 프레임의 상태 관측값 */
export interface FrameSample {
  /** 화면에 그릴 내용이 전부 투명(알파 0)인가 */
  blank: boolean;
  /** WebGL 컨텍스트가 손실되었는가 */
  lost: boolean;
}

export interface GuardSnapshot {
  mode: WebGLViewMode;
  blankChecks: number;
  rebuildAttempts: number;
  fallbacks: number;
  recoveries: number;
  retryCount: number;
  lastDirective: GuardDirective;
}

export class WebGLViewGuard {
  readonly options: Required<WebGLGuardOptions>;

  /** 현재 화면 표시 모드 (3d | 2d) */
  mode: WebGLViewMode = "3d";
  /** 연속 블랭크 관측 횟수 */
  blankChecks = 0;
  /** 이번 이상 상황에서 시도한 3D 재생성 횟수 */
  rebuildAttempts = 0;
  /** 2D 폴백으로 내려간 누적 횟수 (현장 진단용) */
  fallbacks = 0;
  /** 3D로 복귀한 누적 횟수 (현장 진단용) */
  recoveries = 0;
  lastDirective: GuardDirective = "draw";

  private lostAt: number | null = null;
  private retryCount = 0;
  private nextRetryAt = 0;
  private lastTickAt = 0;

  constructor(options: WebGLGuardOptions = {}) {
    this.options = { ...DEFAULTS, ...options };
  }

  /** 프레임마다 호출. 절전·탭 복귀(긴 프레임 공백)를 감지하면 true */
  noteTick(now: number): boolean {
    const gap = this.lastTickAt === 0 ? 0 : now - this.lastTickAt;
    this.lastTickAt = now;
    if (gap <= this.options.wakeGapMs) return false;
    this.onWake(now);
    return true;
  }

  /** 화면 복귀(절전 해제·탭 복귀) — 이전 관측값을 버리고 즉시 재확인한다 */
  onWake(now: number): void {
    this.blankChecks = 0;
    this.lostAt = null;
    this.rebuildAttempts = 0;
    if (this.mode === "2d") this.nextRetryAt = now;
  }

  /** WebGL 초기화 자체가 실패한 경우 등, 처음부터 2D로 표시해야 할 때 */
  startInFallback(now: number): void {
    this.mode = "2d";
    this.blankChecks = 0;
    this.lostAt = null;
    this.rebuildAttempts = 0;
    this.retryCount = 0;
    this.nextRetryAt = now + this.options.recoverIntervalMs;
    this.fallbacks += 1;
    this.lastDirective = "fallback";
  }

  /** 프레임 관측값을 반영해 이번 프레임에 할 동작을 돌려준다 */
  observe(now: number, sample: FrameSample): GuardDirective {
    let directive: GuardDirective;

    if (sample.lost) {
      this.blankChecks = 0;
      if (this.lostAt === null) this.lostAt = now;
      if (this.mode === "2d") {
        // 폴백 중에는 컨텍스트 손실이 정상 상태 — 2D 표시 유지(복귀 재시도는 shouldRetry3D)
        directive = "fallback";
      } else if (now - this.lostAt >= this.options.lostRebuildDelayMs) {
        directive = this.requestRebuild(now);
      } else {
        // 잠깐의 컨텍스트 손실은 복구될 수 있으므로 화면을 비우지 않고 유지
        directive = "hold";
      }
    } else if (sample.blank) {
      this.lostAt = null;
      if (this.mode === "2d") {
        directive = "fallback";
      } else {
        this.blankChecks += 1;
        directive =
          this.blankChecks >= this.options.blankConfirmChecks
            ? this.requestRebuild(now)
            : "hold";
      }
    } else {
      // 정상 프레임 — 모든 카운터 초기화, 폴백 중이었다면 3D 복귀
      directive = this.markHealthy();
    }

    this.lastDirective = directive;
    return directive;
  }

  /** 폴백 상태에서 3D 복귀를 재시도할 시점인가 */
  shouldRetry3D(now: number): boolean {
    return this.mode === "2d" && now >= this.nextRetryAt;
  }

  /** 3D 재생성 시도 결과 (일반 경로) */
  onRebuildResult(now: number, ok: boolean): GuardDirective {
    if (ok) {
      const directive = this.markHealthy();
      this.lastDirective = directive;
      return directive;
    }
    const directive = this.enterFallback(now);
    this.lastDirective = directive;
    return directive;
  }

  /** 3D 재생성 시도 결과 (폴백 상태에서의 주기적 재시도) */
  onRetryResult(now: number, ok: boolean): GuardDirective {
    if (ok) {
      const directive = this.markHealthy();
      this.lastDirective = directive;
      return directive;
    }
    this.retryCount += 1;
    const wait = Math.min(
      this.options.maxRecoverIntervalMs,
      this.options.recoverIntervalMs * Math.pow(2, Math.min(this.retryCount, 3))
    );
    this.nextRetryAt = now + wait;
    this.lastDirective = "fallback";
    return "fallback";
  }

  snapshot(): GuardSnapshot {
    return {
      mode: this.mode,
      blankChecks: this.blankChecks,
      rebuildAttempts: this.rebuildAttempts,
      fallbacks: this.fallbacks,
      recoveries: this.recoveries,
      retryCount: this.retryCount,
      lastDirective: this.lastDirective,
    };
  }

  private requestRebuild(now: number): GuardDirective {
    if (this.rebuildAttempts >= this.options.maxRebuildAttempts) {
      return this.enterFallback(now);
    }
    this.rebuildAttempts += 1;
    this.blankChecks = 0;
    return "rebuild";
  }

  private enterFallback(now: number): GuardDirective {
    this.mode = "2d";
    this.blankChecks = 0;
    this.lostAt = null;
    this.rebuildAttempts = 0;
    this.retryCount = 0;
    this.nextRetryAt = now + this.options.recoverIntervalMs;
    this.fallbacks += 1;
    return "fallback";
  }

  private markHealthy(): GuardDirective {
    const wasFallback = this.mode === "2d";
    this.mode = "3d";
    this.blankChecks = 0;
    this.lostAt = null;
    this.rebuildAttempts = 0;
    this.retryCount = 0;
    this.nextRetryAt = 0;
    if (wasFallback) this.recoveries += 1;
    return "draw";
  }
}

/**
 * 화면에 그릴 결과가 사실상 비어 있는지(아무것도 그려지지 않아 전부 투명) 검사한다.
 * 원본(스크래치)을 아주 작은 미리보기 캔버스로 축소해 알파를 읽으므로,
 * 모델 위치·크기가 바뀌어도 오탐/미탐 없이 "출력 없음"만 정확히 잡아낸다.
 * 읽기에 실패하면 보수적으로 정상(false)으로 본다.
 */
export function isCanvasBlank(
  source: HTMLCanvasElement | null,
  preview: CanvasRenderingContext2D | null
): boolean {
  if (!source || !preview) return false;
  try {
    const w = preview.canvas.width;
    const h = preview.canvas.height;
    preview.clearRect(0, 0, w, h);
    preview.drawImage(source, 0, 0, w, h);
    const data = preview.getImageData(0, 0, w, h).data;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] !== 0) return false;
    }
    return true;
  } catch {
    return false;
  }
}
