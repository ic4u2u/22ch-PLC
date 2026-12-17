"use client";

/**
 * 파일명: src/components/dashboard/webglWatchdogHelper.ts
 * 역할: 3D(WebGL) 관제 뷰(뱅크·실린더) 공용 워치독 헬퍼
 *  - WebGLRenderer 생성 전 사전 컨텍스트 프로브로 Three.js 중복 콘솔 에러 방지 및 브라우저 차단 감지
 *  - 3D ↔ 2D 전환 로그(콘솔 · localStorage · 감사로그)와 테스트 출처(runtime/manual_test) 구분 기록
 */

import * as THREE from "three";
import { FallbackReason, TransitionEvent, TransitionSource } from "./webglGuard";

export interface TransitionLogEntry {
  /** 기록 시각 (KST "YYYY-MM-DD HH:mm:ss") */
  ts: string;
  /** 전환 방향 (3d->2d | 2d->3d) */
  direction: string;
  /** 사유 코드 (init_failed | context_lost | blank_frames) */
  reason: string;
  /** 사유 한글 설명 */
  reasonText: string;
  /** 2D → 3D 복귀 소요 시간 (ms, 3d->2d 는 0) */
  durationMs: number;
  /** 복귀 전까지 실패한 3D 재시도 횟수 */
  retryCount: number;
  /** 전환 출처 (runtime: 실제 운전, manual_test: 수동 진단 테스트) */
  source: TransitionSource;
}

const REASON_TEXT: Record<FallbackReason, string> = {
  init_failed: "WebGL 초기화 실패",
  context_lost: "WebGL 컨텍스트 손실",
  blank_frames: "렌더 프레임 공백(빈 화면)",
};

const TRANSITION_LOG_LIMIT = 100;

export interface SafeRendererResult {
  renderer: THREE.WebGLRenderer | null;
  /** 브라우저(Chromium)가 WebGL 생성을 차단했거나 컨텍스트를 내주지 않은 경우 true */
  blocked: boolean;
}

/**
 * Three.js WebGLRenderer를 안전하게 생성한다.
 *  - 먼저 canvas.getContext("webgl2" | "webgl")로 생성 가능 여부를 직접 확인해,
 *    Chromium 2분 차단 상태에서 Three.js가 매 재시도마다 2~3줄씩 콘솔 에러를 뿜는 현상을 방지한다.
 *  - 확보한 gl 컨텍스트를 그대로 THREE.WebGLRenderer에 넘겨 불필요한 임시 컨텍스트 낭비를 막는다.
 */
export function createSafeWebGLRenderer(width: number, height: number): SafeRendererResult {
  if (typeof document === "undefined") {
    return { renderer: null, blocked: false };
  }

  const attrs: WebGLContextAttributes = {
    alpha: true,
    antialias: true,
    preserveDrawingBuffer: true,
    powerPreference: "default",
  };

  try {
    const canvas = document.createElement("canvas");
    const gl =
      (canvas.getContext("webgl2", attrs) as WebGL2RenderingContext | null) ||
      (canvas.getContext("webgl", attrs) as WebGLRenderingContext | null);

    if (!gl || gl.isContextLost()) {
      return { renderer: null, blocked: true };
    }

    const renderer = new THREE.WebGLRenderer({
      canvas,
      context: gl as WebGLRenderingContext,
      alpha: true,
      antialias: true,
      preserveDrawingBuffer: true,
      powerPreference: "default",
    });
    renderer.setSize(width, height, false);
    renderer.setPixelRatio(1);
    renderer.setClearColor(0x000000, 0);
    return { renderer, blocked: false };
  } catch {
    return { renderer: null, blocked: true };
  }
}

/** KST 기준 "YYYY-MM-DD HH:mm:ss" 시각 문자열 */
export function kstTimeStamp(ms: number): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(ms));
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}:${get("second")}`;
}

export interface WatchdogLoggerOptions {
  storageKey: string;
  consoleTag: string;
  auditTarget: string;
  labelSuffix?: string;
}

export function createWatchdogLogger(options: WatchdogLoggerOptions) {
  let transitionLogs: TransitionLogEntry[] = [];
  let transitionLogLoaded = false;

  const loadLogs = (): TransitionLogEntry[] => {
    if (transitionLogLoaded) return transitionLogs;
    transitionLogLoaded = true;
    if (typeof window === "undefined") return transitionLogs;
    try {
      const raw = window.localStorage.getItem(options.storageKey);
      const parsed = raw ? JSON.parse(raw) : null;
      if (Array.isArray(parsed)) {
        transitionLogs = parsed
          .filter((e) => e && typeof e === "object")
          .slice(-TRANSITION_LOG_LIMIT);
      }
    } catch {
      // 저장된 로그를 읽지 못하면 빈 목록으로 새로 시작 (3D 표시에는 영향 없음)
    }
    return transitionLogs;
  };

  const persistLogs = (): void => {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(options.storageKey, JSON.stringify(transitionLogs));
    } catch {
      // 저장 공간 부족·사생활 보호 모드 등 저장 실패는 무시
    }
  };

  const postAudit = (entry: TransitionLogEntry): void => {
    if (typeof window === "undefined") return;
    if (window.location.protocol !== "http:") return;
    const testPrefix = entry.source === "manual_test" ? "[테스트] " : "";
    const targetLabel = options.labelSuffix ? `(${options.labelSuffix})` : "";
    const detail =
      entry.direction === "3d->2d"
        ? `${testPrefix}3D→2D 폴백${targetLabel} · 사유=${entry.reason}(${entry.reasonText}) · ${entry.ts}`
        : `${testPrefix}2D→3D 복귀${targetLabel} · ${(entry.durationMs / 1000).toFixed(1)}초 소요 · 재시도 ${entry.retryCount}회 · ${entry.ts}`;
    try {
      void fetch(`http://${window.location.hostname}:4000/api/audit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          actor: "3D-WATCHDOG",
          action_type: entry.direction === "3d->2d" ? "3D_FALLBACK" : "3D_RECOVER",
          target: options.auditTarget,
          detail,
        }),
      }).catch(() => {
        // 서버 미기동(Vercel·오프라인) — 조용히 무시
      });
    } catch {
      // fetch 자체가 막힌 환경도 조용히 무시
    }
  };

  const recordTransition = (event: TransitionEvent): void => {
    const source: TransitionSource = event.source ?? "runtime";
    const entry: TransitionLogEntry = {
      ts: kstTimeStamp(Date.now()),
      direction: event.direction,
      reason: event.reason,
      reasonText: REASON_TEXT[event.reason] ?? event.reason,
      durationMs: Math.round(event.durationMs),
      retryCount: event.retryCount,
      source,
    };

    loadLogs();
    transitionLogs.push(entry);
    if (transitionLogs.length > TRANSITION_LOG_LIMIT) {
      transitionLogs = transitionLogs.slice(-TRANSITION_LOG_LIMIT);
    }
    persistLogs();

    const testTag = source === "manual_test" ? "[테스트] " : "";
    try {
      if (entry.direction === "3d->2d") {
        console.info(
          `[${options.consoleTag}] ${testTag}${entry.ts} 3D → 2D 폴백 · 사유=${entry.reason}(${entry.reasonText})`
        );
      } else {
        console.info(
          `[${options.consoleTag}] ${testTag}${entry.ts} 2D → 3D 복귀 · ${(entry.durationMs / 1000).toFixed(1)}초 · 재시도 ${entry.retryCount}회`
        );
      }
    } catch {
      // 콘솔 출력 실패는 무시
    }

    postAudit(entry);
  };

  const clearLogs = () => {
    loadLogs();
    transitionLogs = [];
    persistLogs();
    return { ok: true, count: 0 };
  };

  return {
    loadLogs,
    clearLogs,
    recordTransition,
  };
}
