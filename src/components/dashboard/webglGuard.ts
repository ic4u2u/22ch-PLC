"use client";

/**
 * 파일명: src/components/dashboard/webglGuard.ts
 * 역할: 3D(WebGL) 관제 뷰의 자동 복구 판정기 — "3D가 2D로 떨어진 뒤 돌아오지 않는" 문제 방지
 *
 *  · GPU/드라이버가 순간적으로 투명 프레임을 내보내거나(절전 복귀·리사이즈·탭 전환)
 *    컨텍스트를 잃었을 때, 1회 관측만으로 2D 폴백을 확정하지 않는다.
 *  · 연속 N회(기본 3회) 확인 후 3D 렌더러 재생성을 먼저 시도하고,
 *    재생성한 3D도 빈 화면이면 그때만 2D 폴백으로 내려간다.
 *  · 폴백 상태에서도 5초 → 10초 → 20초 → 30초 간격으로 3D 복귀를 계속 재시도해
 *    GPU가 살아나면 자동으로 3D 화면으로 돌아온다.
 *  · 프레임이 2.5초 이상 끊긴 경우(절전 복귀·탭 복귀)는 이전 관측값을 신뢰하지 않고 초기화한다.
 *  · 3D → 2D(사유: init_failed / context_lost / blank_frames)와 2D → 3D(복귀 소요 ms·재시도 횟수)
 *    전환이 일어날 때마다 이력을 남기고 onTransition 콜백으로 알린다(화면 콘솔·localStorage·서버 기록용).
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
  /** 컨텍스트 손실 감지 후 재생성까지 기다리는 시간 (기본 3500ms — 내장 GPU 드라이버 자연 복구 대기) */
  lostRebuildDelayMs?: number;
  /** 폴백 상태에서 3D 복귀를 처음 재시도하는 간격 (기본 5000ms) */
  recoverIntervalMs?: number;
  /** 재시도 간격 상한 (기본 30000ms) */
  maxRecoverIntervalMs?: number;
  /** 이 시간 이상 프레임이 끊기면 절전·탭 복귀로 보고 판정을 초기화 (기본 2500ms) */
  wakeGapMs?: number;
  /** 3D ↔ 2D 전환이 일어날 때마다 호출되는 콜백 (콘솔·localStorage·서버 기록용) */
  onTransition?: (event: TransitionEvent) => void;
}

/** 콜백을 뺀 나머지 옵션은 항상 값이 채워진다 */
type ResolvedGuardOptions = Required<Omit<WebGLGuardOptions, "onTransition">>;

const DEFAULTS: ResolvedGuardOptions = {
  blankConfirmChecks: 3,
  maxRebuildAttempts: 1,
  lostRebuildDelayMs: 3500,
  recoverIntervalMs: 5000,
  maxRecoverIntervalMs: 30000,
  wakeGapMs: 2500,
};

/** 2D 폴백으로 내려간 사유 */
export type FallbackReason = "init_failed" | "context_lost" | "blank_frames";

/** 화면 모드 전환 방향 */
export type TransitionDirection = "3d->2d" | "2d->3d";

/** 전환 유발 출처 (실제 운영 중 발생 vs 수동 진단 테스트) */
export type TransitionSource = "runtime" | "manual_test";

/** 3D ↔ 2D 전환 1건의 기록 */
export interface TransitionEvent {
  /** 전환 방향 (3d->2d 폴백 / 2d->3d 복귀) */
  direction: TransitionDirection;
  /** 전환 시각 (performance.now() 기준 ms) */
  at: number;
  /** 3d->2d 사유. 2d->3d 이면 폴백으로 내려간 사유를 그대로 담는다 */
  reason: FallbackReason;
  /** 2d->3d 복귀에 걸린 시간(ms). 3d->2d 이면 0 */
  durationMs: number;
  /** 이번 복귀 전까지 폴백 상태에서 실패한 3D 재시도 횟수 (3d->2d 이면 0) */
  retryCount: number;
  /** 전환 출처 (runtime: 실제 운전, manual_test: 콘솔 진단 테스트) */
  source?: TransitionSource;
}

/** 3D 재생성 시도 결과 (boolean 또는 상세 객체) */
export type RebuildOutcome = boolean | { ok: boolean; blocked?: boolean };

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
  /** 2D 폴백으로 내려간 시각(3D 표시 중이면 null) */
  fallbackSince: number | null;
  /** 현재(또는 마지막) 폴백 사유 */
  fallbackReason: FallbackReason | null;
  /** 기록된 전환 건수 (최근 100건 유지) */
  transitions: number;
  /** 컨텍스트 손실 감지 후 대기 경과 시간(ms, 대기 중 아니면 0) */
  lostWaitMs: number;
  /** 2D 폴백 상태에서 다음 3D 복귀 재시도까지 남은 시간(ms, 3D 모드면 0) */
  nextRetryInMs: number;
  /** 브라우저(Chromium) WebGL 차단 정책이 의심되는 상태인가 */
  blockedSuspected: boolean;
}

export class WebGLViewGuard {
  readonly options: ResolvedGuardOptions;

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

  /** 최근 전환 이력 (오래된 것 → 최신, 최대 100건) */
  readonly transitionHistory: TransitionEvent[] = [];

  private lostAt: number | null = null;
  private retryCount = 0;
  private nextRetryAt = 0;
  private lastTickAt = 0;
  private fallbackSince: number | null = null;
  private fallbackReason: FallbackReason | null = null;
  /** 이번 이상 상황의 사유 (폴백 진입 시 기록) */
  private problemReason: FallbackReason = "blank_frames";
  private problemSource: TransitionSource = "runtime";
  private blockedSuspected = false;
  private readonly onTransition?: (event: TransitionEvent) => void;

  constructor(options: WebGLGuardOptions = {}) {
    const { onTransition, ...rest } = options;
    this.options = { ...DEFAULTS, ...rest };
    this.onTransition = onTransition;
  }

  /** 다음 전환(또는 현재 진행 중인 손실/폴백)의 출처를 수동 테스트로 태깅 */
  markNextSource(source: TransitionSource): void {
    this.problemSource = source;
  }

  /** 기록된 전환 이력 사본 (현장 진단·콘솔 조회용) */
  transitions(): TransitionEvent[] {
    return this.transitionHistory.slice();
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
    const was3D = this.mode !== "2d";
    this.mode = "2d";
    this.blankChecks = 0;
    this.lostAt = null;
    this.rebuildAttempts = 0;
    this.retryCount = 0;
    this.fallbackSince = now;
    this.fallbackReason = "init_failed";
    this.nextRetryAt = now + this.options.recoverIntervalMs;
    this.fallbacks += 1;
    this.lastDirective = "fallback";
    if (was3D) {
      this.emitTransition({
        direction: "3d->2d",
        at: now,
        reason: "init_failed",
        durationMs: 0,
        retryCount: 0,
        source: this.problemSource,
      });
    }
  }

  /** 프레임 관측값을 반영해 이번 프레임에 할 동작을 돌려준다 */
  observe(now: number, sample: FrameSample): GuardDirective {
    let directive: GuardDirective;

    if (sample.lost) {
      this.problemReason = "context_lost";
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
        this.problemReason = "blank_frames";
        this.blankChecks += 1;
        directive =
          this.blankChecks >= this.options.blankConfirmChecks
            ? this.requestRebuild(now)
            : "hold";
      }
    } else {
      // 정상 프레임 — 모든 카운터 초기화, 폴백 중이었다면 3D 복귀
      directive = this.markHealthy(now);
    }

    this.lastDirective = directive;
    return directive;
  }

  /** 폴백 상태에서 3D 복귀를 재시도할 시점인가 */
  shouldRetry3D(now: number): boolean {
    return this.mode === "2d" && now >= this.nextRetryAt;
  }

  /** 3D 재생성 시도 결과 (일반 경로) */
  onRebuildResult(now: number, outcome: RebuildOutcome): GuardDirective {
    const ok = typeof outcome === "boolean" ? outcome : outcome.ok;
    const blocked = typeof outcome === "boolean" ? false : Boolean(outcome.blocked);
    if (ok) {
      const directive = this.markHealthy(now);
      this.lastDirective = directive;
      return directive;
    }
    if (blocked) this.blockedSuspected = true;
    const directive = this.enterFallback(now, blocked);
    this.lastDirective = directive;
    return directive;
  }

  /** 3D 재생성 시도 결과 (폴백 상태에서의 주기적 재시도) */
  onRetryResult(now: number, outcome: RebuildOutcome): GuardDirective {
    const ok = typeof outcome === "boolean" ? outcome : outcome.ok;
    const blocked = typeof outcome === "boolean" ? false : Boolean(outcome.blocked);
    if (ok) {
      const directive = this.markHealthy(now);
      this.lastDirective = directive;
      return directive;
    }
    if (blocked) this.blockedSuspected = true;
    this.retryCount += 1;
    const wait = this.blockedSuspected
      ? this.options.maxRecoverIntervalMs
      : Math.min(
          this.options.maxRecoverIntervalMs,
          this.options.recoverIntervalMs * Math.pow(2, Math.min(this.retryCount, 3))
        );
    this.nextRetryAt = now + wait;
    this.lastDirective = "fallback";
    return "fallback";
  }

  snapshot(now: number = typeof performance !== "undefined" ? performance.now() : 0): GuardSnapshot {
    const lostWaitMs =
      this.mode === "3d" && this.lostAt !== null ? Math.max(0, Math.round(now - this.lostAt)) : 0;
    const nextRetryInMs =
      this.mode === "2d" && this.nextRetryAt > 0 ? Math.max(0, Math.round(this.nextRetryAt - now)) : 0;
    return {
      mode: this.mode,
      blankChecks: this.blankChecks,
      rebuildAttempts: this.rebuildAttempts,
      fallbacks: this.fallbacks,
      recoveries: this.recoveries,
      retryCount: this.retryCount,
      lastDirective: this.lastDirective,
      fallbackSince: this.fallbackSince,
      fallbackReason: this.fallbackReason,
      transitions: this.transitionHistory.length,
      lostWaitMs,
      nextRetryInMs,
      blockedSuspected: this.blockedSuspected,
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

  private enterFallback(now: number, blocked = false): GuardDirective {
    const was3D = this.mode !== "2d";
    const reason = this.problemReason;
    const source = this.problemSource;
    this.mode = "2d";
    this.blankChecks = 0;
    this.lostAt = null;
    this.rebuildAttempts = 0;
    this.retryCount = 0;
    this.fallbackSince = now;
    this.fallbackReason = reason;
    if (blocked) this.blockedSuspected = true;
    this.nextRetryAt =
      now + (this.blockedSuspected ? this.options.maxRecoverIntervalMs : this.options.recoverIntervalMs);
    this.fallbacks += 1;
    if (was3D) {
      this.emitTransition({
        direction: "3d->2d",
        at: now,
        reason,
        durationMs: 0,
        retryCount: 0,
        source,
      });
    }
    return "fallback";
  }

  private markHealthy(now: number): GuardDirective {
    const wasFallback = this.mode === "2d";
    const since = this.fallbackSince;
    const reason = this.fallbackReason ?? this.problemReason;
    const source = this.problemSource;
    const failedRetries = this.retryCount;
    this.mode = "3d";
    this.blankChecks = 0;
    this.lostAt = null;
    this.rebuildAttempts = 0;
    this.retryCount = 0;
    this.nextRetryAt = 0;
    this.fallbackSince = null;
    this.blockedSuspected = false;
    this.problemSource = "runtime";
    if (wasFallback) {
      this.recoveries += 1;
      this.emitTransition({
        direction: "2d->3d",
        at: now,
        reason,
        durationMs: since === null ? 0 : Math.max(0, now - since),
        retryCount: failedRetries,
        source,
      });
    }
    return "draw";
  }

  /** 전환 이력을 남기고 콜백으로 알린다 (콜백 예외는 판정에 영향을 주지 않는다) */
  private emitTransition(event: TransitionEvent): void {
    this.transitionHistory.push(event);
    if (this.transitionHistory.length > 100) {
      this.transitionHistory.splice(0, this.transitionHistory.length - 100);
    }
    try {
      this.onTransition?.(event);
    } catch {
      // 기록 실패가 3D 복구 판정을 막지 않도록 무시
    }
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
