"use client";

/**
 * 파일명: src/components/dashboard/ThreeBankAssemblyCanvas.tsx
 * 역할: 단일 공유 Three.js WebGLRenderer 기반 3D 통합 가스 공급 유닛
 *  - 상단 자동절체 레귤레이터(좌·우 압력 게이지 바늘 + 중앙 공급방향 셀렉터 다이얼)
 *  - 실린더 A/B 밸브 ↔ 레귤레이터 ↔ 상단 공정 출구를 잇는 3D 스테인리스 배관(TubeGeometry)
 *  - 실제 공급중인 쪽(A 또는 B)의 배관·출구를 따라 흐르는 가스 유체 펄스 애니메이션
 *  - 47L 고압가스 실린더 A/B (잔량 코어 + 상승 기포 + 회전 밸브 + 2D 고시인성 %/A·B 오버레이)
 *  - 3D → 2D 폴백 / 2D → 3D 복귀 전환을 콘솔·localStorage·감사로그에 기록(현장 진단용)
 */

import React, { useEffect, useRef } from "react";
import * as THREE from "three";
import {
  ChannelData,
  CylinderDisplayTone,
  CylinderOperationStatus,
  DepletionAlarmMode,
  getCylinderDisplayState,
  getCylinderOperationStatus,
  getPressurePercent,
} from "./types";
import { FallbackReason, GuardDirective, TransitionEvent, WebGLViewGuard, isCanvasBlank } from "./webglGuard";

interface BankAssemblyInstance {
  id: number;
  canvas: HTMLCanvasElement;
  gasColor: string;
  pctA: number;
  pctB: number;
  isAOpen: boolean;
  isBOpen: boolean;
  isADanger: boolean;
  isBDanger: boolean;
  isAFault: boolean;
  isBFault: boolean;
  isAWarn: boolean;
  isBWarn: boolean;
  isAEmpty: boolean;
  isBEmpty: boolean;
  opA: CylinderOperationStatus;
  opB: CylinderOperationStatus;
  // 실측 압력 미수신(가상데이터 OFF + PLC 미연결 · 모의 PLC 차단) → 수치·유체 애니메이션 표시 안 함
  aUnavailable: boolean;
  bUnavailable: boolean;
  // 화면 표시 상태 톤(getCylinderDisplayState) — 단독 모드는 압력 기반, PLC연동은 밸브·소진비트 기반
  aTone: CylinderDisplayTone;
  bTone: CylinderDisplayTone;
  // 단독(소진경보 단독) 모드: 밸브·PLC 소진비트를 쓰지 않고 압력만으로 색·게이지를 결정
  standalone: boolean;
}

interface CylinderRig {
  fillMesh: THREE.Mesh;
  fillMat: THREE.MeshStandardMaterial;
  wheelMesh: THREE.Mesh;
  wheelMat: THREE.MeshStandardMaterial;
  ringMesh: THREE.Mesh;
  ringMat: THREE.MeshStandardMaterial;
  particles: THREE.Mesh[];
  particleOffsets: { x: number; z: number; speed: number; phase: number }[];
}

interface SharedAssemblyEngine {
  renderer: THREE.WebGLRenderer | null;
  scene: THREE.Scene | null;
  camera: THREE.PerspectiveCamera | null;
  cylA: CylinderRig | null;
  cylB: CylinderRig | null;
  pipeAMat: THREE.MeshStandardMaterial | null;
  pipeBMat: THREE.MeshStandardMaterial | null;
  pipeOutMat: THREE.MeshStandardMaterial | null;
  needleAPivot: THREE.Group | null;
  needleBPivot: THREE.Group | null;
  needleAMat: THREE.MeshStandardMaterial | null;
  needleBMat: THREE.MeshStandardMaterial | null;
  gaugeRingAMat: THREE.MeshStandardMaterial | null;
  gaugeRingBMat: THREE.MeshStandardMaterial | null;
  dialPivot: THREE.Group | null;
  dialMat: THREE.MeshStandardMaterial | null;
  flowBeadsA: THREE.Mesh[];
  flowBeadsB: THREE.Mesh[];
  flowBeadsOut: THREE.Mesh[];
  curveA: THREE.CatmullRomCurve3 | null;
  curveB: THREE.CatmullRomCurve3 | null;
  curveOut: THREE.CatmullRomCurve3 | null;
  instances: Map<number, BankAssemblyInstance>;
  frameCount: number;
  animTime: number;
  lastTickMs: number;
  contextLost: boolean;
  contextLostAt: number;
}

const RENDER_W = 280;
const RENDER_H = 260;

// 카메라 프레이밍 — 실린더 하단 받침대 원·레귤레이터·출구 배관이 캔버스 안에 잘리지 않고 여유 있게 담기도록 정렬
const CAM_Y = 2.18;
const CAM_Z = 8.55;
const CAM_FOV = 31;
const PX_PER_UNIT = RENDER_H / 2 / (CAM_Z * Math.tan((CAM_FOV * Math.PI) / 360));

/** 월드 좌표(x, y)를 캔버스 픽셀 좌표로 투영 (3D 오버레이·2D 폴백 공통) */
function pxX(x: number): number {
  return RENDER_W / 2 + x * PX_PER_UNIT;
}
function pxY(y: number): number {
  return RENDER_H / 2 - (y - CAM_Y) * PX_PER_UNIT;
}

// 실린더·레귤레이터 기본 치수 (캔버스를 꽉 채우는 비율)
const CYL_X = 1.0; // A/B 실린더 중심 좌우 오프셋
const CYL_R = 0.55; // 실린더 반지름
const CYL_BODY_BOTTOM = 0.12;
const CYL_BODY_HEIGHT = 1.7;
const REG_Y = 3.46;
const REG_W = 3.12;
const REG_H = 0.84;

let engine: SharedAssemblyEngine | null = null;
let instanceSeq = 1;

// ── 3D 자동 복구 판정기 · 렌더 루프 상태 ─────────────────────────────────────
// 일시적인 빈 화면·컨텍스트 손실을 곧바로 2D 폴백으로 확정하지 않고,
// 연속 확인 → 3D 재생성 → 그래도 안 되면 2D 폴백(5초→10초→20초→30초 간격으로 3D 복귀 재시도) 순서로 처리합니다.
const guard = new WebGLViewGuard({ onTransition: recordTransitionLog });
const BLANK_PROBE_INTERVAL_MS = 1000; // 정상 운전 중 1초 1회만 GPU→CPU readback 검사 (장시간 GPU 부하 1/30 경감)
const BLANK_CONFIRM_INTERVAL_MS = 250; // 블랭크 의심 중에는 빠르게 재확인
let lastBlankProbeAt = 0;
const tmpColA = new THREE.Color();
const tmpColB = new THREE.Color();
let rafId: number | null = null;
let scratchCanvas: HTMLCanvasElement | null = null;
let scratchCtx: CanvasRenderingContext2D | null = null;
let previewCanvas: HTMLCanvasElement | null = null;
let previewCtx: CanvasRenderingContext2D | null = null;
let visibilityHooked = false;
let buildFailures = 0; // 3D 렌더러 생성 실패 누적(현장 진단용)
let debugExposed = false; // 현장 진단용 window.__acsc3dBank 노출 여부

// ── 3D ↔ 2D 전환 로그 (현장 진단용) ──────────────────────────────────────────
// 전환이 일어날 때마다 ① 콘솔 ② localStorage(최근 100건) ③ 감사로그 서버(있으면)에 남깁니다.
const TRANSITION_LOG_KEY = "acsc_3d_watchdog_logs";
const TRANSITION_LOG_LIMIT = 100;

interface TransitionLogEntry {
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
}

const REASON_TEXT: Record<FallbackReason, string> = {
  init_failed: "WebGL 초기화 실패",
  context_lost: "WebGL 컨텍스트 손실",
  blank_frames: "렌더 프레임 공백(빈 화면)",
};

let transitionLogs: TransitionLogEntry[] = [];
let transitionLogLoaded = false;

/** KST 기준 "YYYY-MM-DD HH:mm:ss" 시각 문자열 */
function kstTimeStamp(ms: number): string {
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

/** localStorage 에 저장된 전환 로그를 한 번만 읽어온다 */
function loadTransitionLogs(): TransitionLogEntry[] {
  if (transitionLogLoaded) return transitionLogs;
  transitionLogLoaded = true;
  if (typeof window === "undefined") return transitionLogs;
  try {
    const raw = window.localStorage.getItem(TRANSITION_LOG_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (Array.isArray(parsed)) {
      transitionLogs = parsed.filter((e) => e && typeof e === "object").slice(-TRANSITION_LOG_LIMIT);
    }
  } catch {
    // 저장된 로그를 읽지 못하면 빈 목록으로 새로 시작 (3D 표시에는 영향 없음)
  }
  return transitionLogs;
}

function persistTransitionLogs(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(TRANSITION_LOG_KEY, JSON.stringify(transitionLogs));
  } catch {
    // 저장 공간 부족·사생활 보호 모드 등 저장 실패는 무시 (콘솔·서버 기록은 유지)
  }
}

/**
 * 전환 로그를 서버 감사로그(POST /api/audit)로도 보낸다.
 *  · 현장 미니PC(브릿지 서버 4000)에서만 의미가 있으므로 http 로 열린 화면에서만 전송한다.
 *  · Vercel(https)·오프라인·서버 미기동 환경에서는 조용히 실패한다(화면 동작에 영향 없음).
 */
function postTransitionAudit(entry: TransitionLogEntry): void {
  if (typeof window === "undefined") return;
  if (window.location.protocol !== "http:") return;
  const detail =
    entry.direction === "3d->2d"
      ? `3D→2D 폴백 · 사유=${entry.reason}(${entry.reasonText}) · ${entry.ts}`
      : `2D→3D 복귀 · ${(entry.durationMs / 1000).toFixed(1)}초 소요 · 재시도 ${entry.retryCount}회 · ${entry.ts}`;
  try {
    void fetch(`http://${window.location.hostname}:4000/api/audit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actor: "3D-WATCHDOG",
        action_type: entry.direction === "3d->2d" ? "3D_FALLBACK" : "3D_RECOVER",
        target: "BANK-01~11",
        detail,
      }),
    }).catch(() => {
      // 서버 미기동(Vercel·오프라인) — 조용히 무시
    });
  } catch {
    // fetch 자체가 막힌 환경도 조용히 무시
  }
}

/** 판정기의 전환 콜백 — 콘솔·localStorage·감사로그에 남긴다 */
function recordTransitionLog(event: TransitionEvent): void {
  const entry: TransitionLogEntry = {
    ts: kstTimeStamp(Date.now()),
    direction: event.direction,
    reason: event.reason,
    reasonText: REASON_TEXT[event.reason] ?? event.reason,
    durationMs: Math.round(event.durationMs),
    retryCount: event.retryCount,
  };

  loadTransitionLogs();
  transitionLogs.push(entry);
  if (transitionLogs.length > TRANSITION_LOG_LIMIT) {
    transitionLogs = transitionLogs.slice(-TRANSITION_LOG_LIMIT);
  }
  persistTransitionLogs();

  try {
    if (entry.direction === "3d->2d") {
      console.info(
        `[3D-Watchdog] ${entry.ts} 3D → 2D 폴백 · 사유=${entry.reason}(${entry.reasonText})`
      );
    } else {
      console.info(
        `[3D-Watchdog] ${entry.ts} 2D → 3D 복귀 · ${(entry.durationMs / 1000).toFixed(1)}초 · 재시도 ${entry.retryCount}회`
      );
    }
  } catch {
    // 콘솔 출력 실패는 무시
  }

  postTransitionAudit(entry);
}

function create2DFallbackEngine(): SharedAssemblyEngine {
  return {
    renderer: null,
    scene: null,
    camera: null,
    cylA: null,
    cylB: null,
    pipeAMat: null,
    pipeBMat: null,
    pipeOutMat: null,
    needleAPivot: null,
    needleBPivot: null,
    needleAMat: null,
    needleBMat: null,
    gaugeRingAMat: null,
    gaugeRingBMat: null,
    dialPivot: null,
    dialMat: null,
    flowBeadsA: [],
    flowBeadsB: [],
    flowBeadsOut: [],
    curveA: null,
    curveB: null,
    curveOut: null,
    instances: new Map(),
    frameCount: 0,
    animTime: 0,
    lastTickMs: 0,
    contextLost: false,
    contextLostAt: 0,
  };
}

function buildCylinderRig(scene: THREE.Scene, xOffset: number): CylinderRig {
  const group = new THREE.Group();
  group.position.set(xOffset, 0, 0);
  scene.add(group);

  // 반투명 고압 실린더 외피
  const outerMat = new THREE.MeshStandardMaterial({
    color: 0xe2e8f0,
    transparent: true,
    opacity: 0.22,
    roughness: 0.14,
    metalness: 0.38,
    depthWrite: false,
  });

  const bodyMesh = new THREE.Mesh(
    new THREE.CylinderGeometry(CYL_R, CYL_R, CYL_BODY_HEIGHT, 32, 1, false),
    outerMat
  );
  bodyMesh.position.y = CYL_BODY_BOTTOM + CYL_BODY_HEIGHT / 2;
  group.add(bodyMesh);

  const domeMesh = new THREE.Mesh(
    new THREE.SphereGeometry(CYL_R, 32, 18, 0, Math.PI * 2, 0, Math.PI / 2),
    outerMat
  );
  domeMesh.position.y = CYL_BODY_BOTTOM + CYL_BODY_HEIGHT;
  group.add(domeMesh);

  // 내부 가스 잔량 발광 코어
  const fillMat = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    emissive: 0x38bdf8,
    emissiveIntensity: 0.75,
    roughness: 0.25,
    metalness: 0.15,
  });
  const fillMesh = new THREE.Mesh(
    new THREE.CylinderGeometry(CYL_R - 0.07, CYL_R - 0.07, 1.0, 26),
    fillMat
  );
  fillMesh.position.y = CYL_BODY_BOTTOM + 0.02 + 0.5;
  group.add(fillMesh);

  // 하단 원형 받침대 (메탈 베이스 플레이트 + 매끄러운 발광 림 링)
  const baseDisc = new THREE.Mesh(
    new THREE.CylinderGeometry(CYL_R + 0.045, CYL_R + 0.07, 0.045, 48),
    new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      emissive: 0x0f172a,
      emissiveIntensity: 0.35,
      metalness: 0.78,
      roughness: 0.28,
    })
  );
  baseDisc.position.y = CYL_BODY_BOTTOM - 0.022;
  group.add(baseDisc);

  const ringMat = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    emissive: 0x38bdf8,
    emissiveIntensity: 0.6,
    roughness: 0.25,
    metalness: 0.55,
  });
  const ringMesh = new THREE.Mesh(
    new THREE.TorusGeometry(CYL_R + 0.045, 0.026, 20, 64),
    ringMat
  );
  ringMesh.rotation.x = Math.PI / 2;
  ringMesh.position.y = CYL_BODY_BOTTOM - 0.002;
  group.add(ringMesh);

  // 상단 넥 & 황동 밸브 바디
  const neckMesh = new THREE.Mesh(
    new THREE.CylinderGeometry(0.11, 0.15, 0.16, 20),
    new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      metalness: 0.85,
      roughness: 0.22,
    })
  );
  neckMesh.position.y = CYL_BODY_BOTTOM + CYL_BODY_HEIGHT + CYL_R + 0.03; // 용기 어깨 위 넥
  group.add(neckMesh);

  const brassMat = new THREE.MeshStandardMaterial({
    color: 0xf59e0b,
    emissive: 0xb45309,
    emissiveIntensity: 0.2,
    metalness: 0.82,
    roughness: 0.25,
  });
  const valveStem = new THREE.Mesh(
    new THREE.CylinderGeometry(0.06, 0.06, 0.18, 16),
    brassMat
  );
  valveStem.position.y = CYL_BODY_BOTTOM + CYL_BODY_HEIGHT + CYL_R + 0.18;
  group.add(valveStem);

  // 밸브 핸드휠
  const wheelMat = new THREE.MeshStandardMaterial({
    color: 0xfbbf24,
    emissive: 0xd97706,
    emissiveIntensity: 0.25,
    metalness: 0.72,
    roughness: 0.25,
  });
  const wheelMesh = new THREE.Mesh(
    new THREE.TorusGeometry(0.13, 0.028, 10, 20),
    wheelMat
  );
  wheelMesh.rotation.x = Math.PI / 2;
  wheelMesh.position.y = CYL_BODY_BOTTOM + CYL_BODY_HEIGHT + CYL_R + 0.28;
  group.add(wheelMesh);

  // 내부 기포 파티클 (공급 중일 때 상승)
  const particles: THREE.Mesh[] = [];
  const particleOffsets: { x: number; z: number; speed: number; phase: number }[] = [];
  const bubbleGeo = new THREE.SphereGeometry(0.038, 10, 10);
  const bubbleMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.88,
  });

  for (let i = 0; i < 6; i++) {
    const p = new THREE.Mesh(bubbleGeo, bubbleMat);
    const angle = (i / 6) * Math.PI * 2;
    const radius = 0.08 + (i % 3) * 0.07;
    particleOffsets.push({
      x: Math.cos(angle) * radius,
      z: Math.sin(angle) * radius,
      speed: 0.22 + (i % 3) * 0.08,
      phase: i / 6,
    });
    group.add(p);
    particles.push(p);
  }

  return {
    fillMesh,
    fillMat,
    wheelMesh,
    wheelMat,
    ringMesh,
    ringMat,
    particles,
    particleOffsets,
  };
}

/** WebGLRenderer + 씬을 새로 만든다. 실패하면 null (호출부가 2D 폴백으로 내려간다) */
function buildSharedEngine(): SharedAssemblyEngine | null {
  if (typeof window === "undefined") return null;

  try {
    const renderer = new THREE.WebGLRenderer({
      alpha: true,
      antialias: true,
      preserveDrawingBuffer: true,
      powerPreference: "default",
    });
    renderer.setSize(RENDER_W, RENDER_H, false);
    renderer.setPixelRatio(1);
    renderer.setClearColor(0x000000, 0);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(CAM_FOV, RENDER_W / RENDER_H, 0.1, 40);
    camera.position.set(0, CAM_Y, CAM_Z);
    camera.lookAt(0, CAM_Y, 0);

    // 스튜디오 3점 조명
    const ambient = new THREE.AmbientLight(0xdbeafe, 1.25);
    scene.add(ambient);

    const keyLight = new THREE.DirectionalLight(0xffffff, 2.35);
    keyLight.position.set(-3.2, 5.2, 4.8);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 1.35);
    rimLight.position.set(3.8, 3.0, -2.5);
    scene.add(rimLight);

    // 1. 좌(A)·우(B) 실린더 2기 생성
    const cylA = buildCylinderRig(scene, -CYL_X);
    const cylB = buildCylinderRig(scene, CYL_X);

    // 2. 상단 자동절체 레귤레이터 본체 (고시인성 산업용 매니폴드 박스)
    const regGroup = new THREE.Group();
    regGroup.position.set(0, REG_Y, 0);
    scene.add(regGroup);

    const regBodyMat = new THREE.MeshStandardMaterial({
      color: 0x334155,
      emissive: 0x1e293b,
      emissiveIntensity: 0.45,
      metalness: 0.45,
      roughness: 0.35,
    });
    const regBody = new THREE.Mesh(
      new THREE.BoxGeometry(REG_W, REG_H, 0.34),
      regBodyMat
    );
    regGroup.add(regBody);

    // 레귤레이터 후면 메탈 베이스
    const regFrame = new THREE.Mesh(
      new THREE.BoxGeometry(REG_W + 0.1, REG_H + 0.1, 0.22),
      new THREE.MeshStandardMaterial({
        color: 0x64748b,
        emissive: 0x0f172a,
        emissiveIntensity: 0.3,
        metalness: 0.7,
        roughness: 0.25,
      })
    );
    regFrame.position.z = -0.07;
    regGroup.add(regFrame);

    // 레귤레이터 전면 고대비 테두리 림 (네모칸 윤곽 강조)
    const rimMat = new THREE.MeshStandardMaterial({
      color: 0xcbd5e1,
      emissive: 0x38bdf8,
      emissiveIntensity: 0.28,
      metalness: 0.6,
      roughness: 0.25,
    });
    const rimThickness = 0.045;
    const rimZ = 0.175;
    const topRim = new THREE.Mesh(
      new THREE.BoxGeometry(REG_W + 0.04, rimThickness, 0.03),
      rimMat
    );
    topRim.position.set(0, REG_H / 2, rimZ);
    regGroup.add(topRim);

    const bottomRim = new THREE.Mesh(
      new THREE.BoxGeometry(REG_W + 0.04, rimThickness, 0.03),
      rimMat
    );
    bottomRim.position.set(0, -REG_H / 2, rimZ);
    regGroup.add(bottomRim);

    const leftRim = new THREE.Mesh(
      new THREE.BoxGeometry(rimThickness, REG_H + 0.04, 0.03),
      rimMat
    );
    leftRim.position.set(-REG_W / 2, 0, rimZ);
    regGroup.add(leftRim);

    const rightRim = new THREE.Mesh(
      new THREE.BoxGeometry(rimThickness, REG_H + 0.04, 0.03),
      rimMat
    );
    rightRim.position.set(REG_W / 2, 0, rimZ);
    regGroup.add(rightRim);

    // 모서리 고정 볼트 4개 (계기판 박스 디테일)
    const boltGeo = new THREE.CylinderGeometry(0.035, 0.035, 0.03, 12);
    const boltMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      metalness: 0.85,
      roughness: 0.2,
    });
    [
      [-REG_W / 2 + 0.14, REG_H / 2 - 0.12],
      [REG_W / 2 - 0.14, REG_H / 2 - 0.12],
      [-REG_W / 2 + 0.14, -REG_H / 2 + 0.12],
      [REG_W / 2 - 0.14, -REG_H / 2 + 0.12],
    ].forEach(([bx, by]) => {
      const bolt = new THREE.Mesh(boltGeo, boltMat);
      bolt.rotation.x = Math.PI / 2;
      bolt.position.set(bx, by, 0.185);
      regGroup.add(bolt);
    });

    // 좌/우 압력 게이지 생성 헬퍼 (고대비 화이트 다이얼 + 컬러 구간 호 + 눈금)
    const createGauge = (xPos: number) => {
      const g = new THREE.Group();
      g.position.set(xPos, 0.0, 0.21);
      regGroup.add(g);

      // 외곽 상태 발광 링 (공급중 시 초록 발광)
      const ringMat = new THREE.MeshStandardMaterial({
        color: 0x94a3b8,
        emissive: 0x000000,
        emissiveIntensity: 0,
        metalness: 0.65,
        roughness: 0.25,
      });
      const outerRing = new THREE.Mesh(
        new THREE.TorusGeometry(0.325, 0.025, 12, 36),
        ringMat
      );
      g.add(outerRing);

      // 외곽 메탈 베젤
      const bezel = new THREE.Mesh(
        new THREE.TorusGeometry(0.295, 0.035, 12, 36),
        new THREE.MeshStandardMaterial({
          color: 0xe2e8f0,
          emissive: 0x475569,
          emissiveIntensity: 0.2,
          metalness: 0.75,
          roughness: 0.2,
        })
      );
      bezel.position.z = 0.005;
      g.add(bezel);

      // 고대비 밝은 화이트 다이얼 페이스 (조명에 묻히지 않도록 BasicMaterial 사용)
      const face = new THREE.Mesh(
        new THREE.CircleGeometry(0.275, 32),
        new THREE.MeshBasicMaterial({
          color: 0xf8fafc,
        })
      );
      face.position.z = -0.005;
      g.add(face);

      // 저압 경고 구간 호 (0% ~ 30%, 좌측 하단 -> 상단, 빨간색)
      const warnArc = new THREE.Mesh(
        new THREE.RingGeometry(0.185, 0.24, 18, 1, Math.PI * 0.72, Math.PI * 0.46),
        new THREE.MeshBasicMaterial({
          color: 0xef4444,
          side: THREE.DoubleSide,
        })
      );
      warnArc.position.z = 0.004;
      g.add(warnArc);

      // 정상 압력 구간 호 (30% ~ 100%, 에메랄드 초록색)
      const okArc = new THREE.Mesh(
        new THREE.RingGeometry(0.185, 0.24, 24, 1, -Math.PI * 0.18, Math.PI * 0.9),
        new THREE.MeshBasicMaterial({
          color: 0x10b981,
          side: THREE.DoubleSide,
        })
      );
      okArc.position.z = 0.004;
      g.add(okArc);

      // 방사형 눈금 틱 마크 (9개)
      const tickMat = new THREE.MeshBasicMaterial({ color: 0x0f172a });
      for (let i = 0; i <= 8; i++) {
        const deg = -125 + (i / 8) * 250;
        const rad = (-deg * Math.PI) / 180;
        const tickPivot = new THREE.Group();
        tickPivot.rotation.z = rad;
        tickPivot.position.z = 0.008;
        const isMajor = i % 2 === 0;
        const tick = new THREE.Mesh(
          new THREE.BoxGeometry(isMajor ? 0.022 : 0.014, isMajor ? 0.055 : 0.036, 0.005),
          tickMat
        );
        tick.position.y = isMajor ? 0.215 : 0.222;
        tickPivot.add(tick);
        g.add(tickPivot);
      }

      // 회전하는 고대비 바늘 피벗
      const needlePivot = new THREE.Group();
      needlePivot.position.z = 0.02;
      g.add(needlePivot);

      const needleMat = new THREE.MeshStandardMaterial({
        color: 0x0f172a,
        emissive: 0x0f172a,
        emissiveIntensity: 0.25,
      });
      const needle = new THREE.Mesh(
        new THREE.BoxGeometry(0.038, 0.21, 0.016),
        needleMat
      );
      needle.position.y = 0.085;
      needlePivot.add(needle);

      // 중심 캡 (진한 메탈 + 화이트 포인트)
      const cap = new THREE.Mesh(
        new THREE.CylinderGeometry(0.048, 0.048, 0.028, 18),
        new THREE.MeshStandardMaterial({
          color: 0x1e293b,
          metalness: 0.7,
          roughness: 0.25,
        })
      );
      cap.rotation.x = Math.PI / 2;
      cap.position.z = 0.026;
      g.add(cap);

      return { needlePivot, needleMat, ringMat };
    };

    const gaugeA = createGauge(-0.96);
    const gaugeB = createGauge(0.96);

    // 중앙 자동절체 셀렉터 다이얼 (공급 방향 지시 — 고대비 노브)
    const dialGroup = new THREE.Group();
    dialGroup.position.set(0, 0.0, 0.22);
    regGroup.add(dialGroup);

    const dialOuterRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.25, 0.03, 12, 32),
      new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x0284c7,
        emissiveIntensity: 0.45,
        metalness: 0.65,
        roughness: 0.2,
      })
    );
    dialOuterRing.position.z = 0.01;
    dialGroup.add(dialOuterRing);

    const dialOuter = new THREE.Mesh(
      new THREE.CylinderGeometry(0.23, 0.24, 0.07, 28),
      new THREE.MeshStandardMaterial({
        color: 0x0f172a,
        emissive: 0x0c4a6e,
        emissiveIntensity: 0.35,
        metalness: 0.5,
        roughness: 0.3,
      })
    );
    dialOuter.rotation.x = Math.PI / 2;
    dialGroup.add(dialOuter);

    const dialPivot = new THREE.Group();
    dialPivot.position.z = 0.055;
    dialGroup.add(dialPivot);

    const dialMat = new THREE.MeshStandardMaterial({
      color: 0x34d399,
      emissive: 0x10b981,
      emissiveIntensity: 1.0,
    });
    const dialPointer = new THREE.Mesh(
      new THREE.BoxGeometry(0.065, 0.26, 0.035),
      dialMat
    );
    dialPointer.position.y = 0.06;
    dialPivot.add(dialPointer);

    // 3. 3D 스테인리스/네온 배관(Pipe) 경로: 실린더 밸브 -> 레귤레이터 -> 공정 출구
    const valveTopY = CYL_BODY_BOTTOM + CYL_BODY_HEIGHT + CYL_R + 0.18;
    const curveA = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-CYL_X, valveTopY, 0),
      new THREE.Vector3(-(CYL_X + 0.45), valveTopY + 0.1, 0),
      new THREE.Vector3(-(CYL_X + 0.45), REG_Y - 0.42, 0),
      new THREE.Vector3(-0.92, REG_Y - 0.3, 0),
    ]);
    const curveB = new THREE.CatmullRomCurve3([
      new THREE.Vector3(CYL_X, valveTopY, 0),
      new THREE.Vector3(CYL_X + 0.45, valveTopY + 0.1, 0),
      new THREE.Vector3(CYL_X + 0.45, REG_Y - 0.42, 0),
      new THREE.Vector3(0.92, REG_Y - 0.3, 0),
    ]);
    const curveOut = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, REG_Y + REG_H / 2, 0),
      new THREE.Vector3(0, REG_Y + REG_H / 2 + 0.2, 0),
      new THREE.Vector3(0, REG_Y + REG_H / 2 + 0.4, 0),
    ]);

    const pipeAMat = new THREE.MeshStandardMaterial({
      color: 0x64748b,
      emissive: 0x000000,
      emissiveIntensity: 0,
      metalness: 0.78,
      roughness: 0.16,
      transparent: true,
      opacity: 0.92,
      depthWrite: true,
    });
    const pipeBMat = new THREE.MeshStandardMaterial({
      color: 0x64748b,
      emissive: 0x000000,
      emissiveIntensity: 0,
      metalness: 0.78,
      roughness: 0.16,
      transparent: true,
      opacity: 0.92,
      depthWrite: true,
    });
    const pipeOutMat = new THREE.MeshStandardMaterial({
      color: 0x64748b,
      emissive: 0x000000,
      emissiveIntensity: 0,
      metalness: 0.78,
      roughness: 0.16,
      transparent: true,
      opacity: 0.92,
      depthWrite: true,
    });

    scene.add(new THREE.Mesh(new THREE.TubeGeometry(curveA, 28, 0.042, 10, false), pipeAMat));
    scene.add(new THREE.Mesh(new THREE.TubeGeometry(curveB, 28, 0.042, 10, false), pipeBMat));
    scene.add(new THREE.Mesh(new THREE.TubeGeometry(curveOut, 12, 0.048, 12, false), pipeOutMat));

    // 공정 공급 상단 화살표 콘
    const outArrow = new THREE.Mesh(
      new THREE.ConeGeometry(0.1, 0.18, 16),
      pipeOutMat
    );
    outArrow.position.set(0, REG_Y + REG_H / 2 + 0.46, 0);
    scene.add(outArrow);

    // 배관 내부를 따라 흐르는 슬림 유선형 가스 스트림(캡슐)
    const beadGeo = new THREE.CapsuleGeometry(0.02, 0.1, 4, 8);
    const createBeads = (count: number, colorHex: number) => {
      const arr: THREE.Mesh[] = [];
      for (let i = 0; i < count; i++) {
        const m = new THREE.Mesh(
          beadGeo,
          new THREE.MeshBasicMaterial({
            color: colorHex,
            transparent: true,
            opacity: 0.95,
          })
        );
        scene.add(m);
        arr.push(m);
      }
      return arr;
    };

    const flowBeadsA = createBeads(5, 0x34d399);
    const flowBeadsB = createBeads(5, 0x34d399);
    const flowBeadsOut = createBeads(3, 0x38bdf8);

    const nextEngine: SharedAssemblyEngine = {
      renderer,
      scene,
      camera,
      cylA,
      cylB,
      pipeAMat,
      pipeBMat,
      pipeOutMat,
      needleAPivot: gaugeA.needlePivot,
      needleBPivot: gaugeB.needlePivot,
      needleAMat: gaugeA.needleMat,
      needleBMat: gaugeB.needleMat,
      gaugeRingAMat: gaugeA.ringMat,
      gaugeRingBMat: gaugeB.ringMat,
      dialPivot,
      dialMat,
      flowBeadsA,
      flowBeadsB,
      flowBeadsOut,
      curveA,
      curveB,
      curveOut,
      instances: new Map(),
      frameCount: 0,
      animTime: 0,
      lastTickMs: 0,
      contextLost: false,
      contextLostAt: 0,
    };

    renderer.domElement.addEventListener("webglcontextlost", (ev) => {
      ev.preventDefault();
      nextEngine.contextLost = true;
      nextEngine.contextLostAt = performance.now();
    });
    renderer.domElement.addEventListener("webglcontextrestored", () => {
      nextEngine.contextLost = false;
      nextEngine.contextLostAt = 0;
      lastBlankProbeAt = 0;
      guard.onWake(performance.now());
    });

    return nextEngine;
  } catch {
    return null;
  }
}

function getOrCreateSharedEngine(): SharedAssemblyEngine | null {
  if (typeof window === "undefined") return null;
  if (engine) return engine;

  const built = buildSharedEngine();
  if (built) {
    engine = built;
  } else {
    // WebGL 자체를 만들 수 없는 환경 — 2D로 즉시 표시하고 5초 뒤 3D 재시도를 시작
    engine = create2DFallbackEngine();
    guard.startInFallback(performance.now());
  }
  ensureVisibilityHook();
  exposeDebugHandle();
  startRenderLoop();
  return engine;
}

/**
 * 실린더 상태 톤 → 3D 본채·기포 색
 *  · 단독(소진경보 단독): 정상=가스 기본색 / 주의=황색 / 교체필요=경고색 / 점검=보라 / 미사용·실측대기=회색
 *  · PLC연동: 공급중(정상)=가스색 / 공급중(주의)=황색 / 공급중(소진)=경고색 / 대기중=회색 …
 */
function toneColor(tone: CylinderDisplayTone, gasColor: string): string {
  switch (tone) {
    case "UNUSED":
    case "WAITING":
      return "#475569";
    case "MAINTENANCE":
    case "FAULT":
      return "#a855f7";
    case "REPLACE":
      return "#f43f5e";
    case "WARN":
      return "#f59e0b";
    case "STANDBY": // PLC연동 예비대기: 기존처럼 가스색을 담백하게 유지(밸브 닫힘은 링·핸들로 구분)
    case "SUPPLY":
    case "NORMAL":
    default:
      return gasColor || "#38bdf8";
  }
}

/** 단독 모드 게이지 바늘 색 (압력·운영상태 톤) */
function toneNeedleColor(tone: CylinderDisplayTone): string {
  switch (tone) {
    case "UNUSED":
    case "WAITING":
      return "#64748b";
    case "MAINTENANCE":
    case "FAULT":
      return "#a855f7";
    case "REPLACE":
      return "#e11d48";
    case "WARN":
      return "#d97706";
    default:
      return "#059669";
  }
}

function toneNeedleEmissive(tone: CylinderDisplayTone): string {
  if (tone === "MAINTENANCE" || tone === "FAULT") return "#c084fc";
  if (tone === "UNUSED" || tone === "WAITING") return "#1e293b";
  return "#047857";
}

function updateCylinderRig(
  rig: CylinderRig,
  pct: number,
  color: THREE.Color,
  isOpen: boolean,
  isAlert: boolean,
  animTime: number,
  opStatus: CylinderOperationStatus = "NORMAL",
  unavailable = false
) {
  const safePct = Math.max(0.03, Math.min(1, pct / 100));
  const fillHeight = Math.max(0.08, safePct * (CYL_BODY_HEIGHT - 0.06));
  rig.fillMesh.scale.y = fillHeight;
  rig.fillMesh.position.y = CYL_BODY_BOTTOM + 0.02 + fillHeight / 2;

  rig.fillMat.color.copy(color);
  rig.fillMat.emissive.copy(color);
  rig.fillMat.emissiveIntensity = isAlert ? 0.95 : isOpen ? 0.85 : 0.42;

  // 바닥 링: 공급중일 때 선명한 에메랄드/가스색 발광
  if (isAlert) {
    rig.ringMat.color.set("#f43f5e");
    rig.ringMat.emissive.set("#f43f5e");
    rig.ringMat.emissiveIntensity = 0.9;
  } else if (isOpen) {
    rig.ringMat.color.set("#10b981");
    rig.ringMat.emissive.set("#10b981");
    rig.ringMat.emissiveIntensity = 1.0;
  } else if (opStatus === "MAINTENANCE") {
    // 점검중: 실린더 본체(보라)와 바닥 링도 보라로 통일
    rig.ringMat.color.set("#a855f7");
    rig.ringMat.emissive.set("#a855f7");
    rig.ringMat.emissiveIntensity = 0.65;
  } else {
    rig.ringMat.color.set(unavailable || opStatus === "UNUSED" ? "#334155" : "#475569");
    rig.ringMat.emissive.set("#1e293b");
    rig.ringMat.emissiveIntensity = unavailable ? 0.1 : 0.25;
  }

  // 밸브 핸드휠: 공급중이면 천천히 회전
  if (isOpen) {
    rig.wheelMesh.rotation.z = animTime * 2.2;
    rig.wheelMat.color.set("#34d399");
    rig.wheelMat.emissive.set("#10b981");
    rig.wheelMat.emissiveIntensity = 0.6;
  } else {
    rig.wheelMesh.rotation.z = 0;
    rig.wheelMat.color.set("#fbbf24");
    rig.wheelMat.emissive.set("#b45309");
    rig.wheelMat.emissiveIntensity = 0.2;
  }

  // 기포 파티클: 공급중일 때만 아래->위로 상승
  const maxY = CYL_BODY_BOTTOM + CYL_BODY_HEIGHT - 0.06;
  const minY = CYL_BODY_BOTTOM + 0.1;
  rig.particles.forEach((p, idx) => {
    if (!isOpen) {
      p.visible = false;
      return;
    }
    p.visible = true;
    const off = rig.particleOffsets[idx];
    const progress = (animTime * off.speed + off.phase) % 1;
    p.position.set(off.x, minY + progress * (maxY - minY), off.z);
    const scale = 0.75 + Math.sin(progress * Math.PI) * 0.55;
    p.scale.setScalar(scale);
  });
}

const UP_AXIS = new THREE.Vector3(0, 1, 0);

/** 배관·게이지 테두리 색
 *   · PLC연동: 공급중=초록 / 점검중=보라 / 미사용·실측대기·차단=회색 (기존 그대로)
 *   · 단독(soloTone 전달): 정상=가스 기본색 / 주의=황색 / 교체필요=경고색 / 점검=보라 / 미사용·실측대기=회색
 */
function sideLineColor(
  supply: boolean,
  opStatus: CylinderOperationStatus,
  unavailable: boolean,
  soloTone: CylinderDisplayTone | null = null,
  gasColor = "#38bdf8"
): string {
  if (supply) return "#10b981";
  if (soloTone) {
    switch (soloTone) {
      case "MAINTENANCE":
      case "FAULT":
        return "#a855f7";
      case "REPLACE":
        return "#f43f5e";
      case "WARN":
        return "#f59e0b";
      case "UNUSED":
      case "WAITING":
        return "#475569";
      default:
        return gasColor;
    }
  }
  if (opStatus === "MAINTENANCE") return "#a855f7";
  if (opStatus === "UNUSED" || unavailable) return "#475569";
  return "#475569";
}

function applyPipeMaterial(
  mat: THREE.MeshStandardMaterial,
  supply: boolean,
  opStatus: CylinderOperationStatus,
  unavailable: boolean,
  soloTone: CylinderDisplayTone | null = null,
  gasColor = "#38bdf8"
) {
  if (supply) {
    mat.color.set("#10b981");
    mat.emissive.set("#059669");
    mat.emissiveIntensity = 0.45;
    mat.opacity = 0.48;
    mat.depthWrite = false;
    return;
  }
  // 단독 모드: 밸브(공급) 정보 없이 상태 톤으로만 배관 색을 정한다
  if (soloTone) {
    switch (soloTone) {
      case "MAINTENANCE":
      case "FAULT":
        mat.color.set("#a855f7");
        mat.emissive.set("#9333ea");
        mat.emissiveIntensity = 0.4;
        mat.opacity = 0.72;
        mat.depthWrite = false;
        return;
      case "REPLACE":
        mat.color.set("#f43f5e");
        mat.emissive.set("#be123c");
        mat.emissiveIntensity = 0.45;
        mat.opacity = 0.62;
        mat.depthWrite = false;
        return;
      case "WARN":
        mat.color.set("#f59e0b");
        mat.emissive.set("#b45309");
        mat.emissiveIntensity = 0.35;
        mat.opacity = 0.66;
        mat.depthWrite = false;
        return;
      case "UNUSED":
      case "WAITING":
        mat.color.set("#334155");
        mat.emissive.set("#000000");
        mat.emissiveIntensity = 0;
        mat.opacity = 0.92;
        mat.depthWrite = true;
        return;
      default: // NORMAL — 단독 정상 = 가스 기본색
        mat.color.set(gasColor);
        mat.emissive.set(gasColor);
        mat.emissiveIntensity = 0.2;
        mat.opacity = 0.66;
        mat.depthWrite = false;
        return;
    }
  }
  if (opStatus === "MAINTENANCE") {
    // 점검중 라인: 보라색 + 약한 발광으로 '공급중(초록)'과 확실히 구분
    mat.color.set("#a855f7");
    mat.emissive.set("#9333ea");
    mat.emissiveIntensity = 0.4;
    mat.opacity = 0.72;
    mat.depthWrite = false;
  } else if (opStatus === "UNUSED" || unavailable) {
    mat.color.set("#334155");
    mat.emissive.set("#000000");
    mat.emissiveIntensity = 0;
    mat.opacity = 0.92;
    mat.depthWrite = true;
  } else {
    mat.color.set("#475569");
    mat.emissive.set("#000000");
    mat.emissiveIntensity = 0;
    mat.opacity = 0.92;
    mat.depthWrite = true;
  }
}

function updateFlowBeads(
  beads: THREE.Mesh[],
  curve: THREE.CatmullRomCurve3,
  active: boolean,
  colorHex: string,
  animTime: number,
  speed: number
) {
  beads.forEach((bead, idx) => {
    bead.visible = active;
    if (!active) return;
    const t = (animTime * speed + idx / beads.length) % 1;
    const pos = curve.getPointAt(t);
    const tangent = curve.getTangentAt(t).normalize();
    bead.position.copy(pos);
    bead.quaternion.setFromUnitVectors(UP_AXIS, tangent);

    const mat = bead.material as THREE.MeshBasicMaterial;
    mat.color.set(colorHex);
    mat.opacity = 0.18 + Math.sin(t * Math.PI) * 0.78;
  });
}

function drawOverlayHud(
  ctx: CanvasRenderingContext2D,
  inst: BankAssemblyInstance
) {
  const drawCylinderBadge = (
    cx: number,
    badgeY: number,
    text: string,
    isOpen: boolean,
    isAlert: boolean,
    opStatus: CylinderOperationStatus
  ) => {
    // '실측대기'처럼 3글자 이상인 문구도 잘리지 않게 캡슐 폭을 늘립니다.
    const capW = text.length >= 3 ? 78 : text.length === 2 ? 62 : 58;
    const capH = 26;
    const capX = cx - capW / 2;
    const capY = badgeY - capH / 2;

    ctx.save();
    ctx.beginPath();
    ctx.roundRect(capX, capY, capW, capH, 8);
    ctx.fillStyle = opStatus === "NORMAL" ? "rgba(4, 10, 22, 0.82)" : "rgba(10, 14, 24, 0.88)";
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle =
      opStatus === "UNUSED"
        ? "rgba(148, 163, 184, 0.75)"
        : opStatus === "MAINTENANCE"
          ? "rgba(192, 132, 252, 0.95)"
          : isAlert
            ? "rgba(251, 113, 133, 0.95)"
            : isOpen
              ? "rgba(52, 211, 153, 0.9)"
              : "rgba(148, 163, 184, 0.5)";
    ctx.stroke();

    const isText = text.length > 1;
    ctx.font = isText
      ? `900 ${text.length >= 3 ? 14 : 16}px ui-sans-serif, system-ui, 'Malgun Gothic', sans-serif`
      : "900 18px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle =
      opStatus === "UNUSED"
        ? "#cbd5e1"
        : opStatus === "MAINTENANCE"
          ? "#e9d5ff"
          : isAlert
            ? "#fda4af"
            : "#ffffff";
    ctx.fillText(text, cx, capY + capH / 2 + 1);
    ctx.restore();
  };

  const badgeY = pxY(1.35);
  const opText = (op: CylinderOperationStatus, pct: number, unavailable: boolean) =>
    op === "UNUSED"
      ? "미사용"
      : op === "MAINTENANCE"
        ? "점검"
        : unavailable
          ? "실측대기"
          : `${Math.round(pct)}%`;

  drawCylinderBadge(
    pxX(-CYL_X),
    badgeY,
    opText(inst.opA, inst.pctA, inst.aUnavailable),
    inst.isAOpen,
    inst.isADanger || inst.isAFault || inst.isAEmpty,
    inst.opA
  );
  drawCylinderBadge(
    pxX(CYL_X),
    badgeY,
    opText(inst.opB, inst.pctB, inst.bUnavailable),
    inst.isBOpen,
    inst.isBDanger || inst.isBFault || inst.isBEmpty,
    inst.opB
  );
}

function draw2DFallback(
  ctx: CanvasRenderingContext2D,
  inst: BankAssemblyInstance,
  animTime: number
) {
  ctx.clearRect(0, 0, RENDER_W, RENDER_H);

  const valveTopY = CYL_BODY_BOTTOM + CYL_BODY_HEIGHT + CYL_R + 0.1;
  const regTopPx = pxY(REG_Y + REG_H / 2);
  const regBottomPx = pxY(REG_Y - REG_H / 2);
  const regLeftPx = pxX(-REG_W / 2);
  const regRightPx = pxX(REG_W / 2);
  const gaugeY = pxY(REG_Y);

  ctx.save();

  // 상단 레귤레이터 패널 (밝은 스틸 패널 + 고대비 테두리)
  ctx.beginPath();
  ctx.roundRect(regLeftPx, regTopPx, regRightPx - regLeftPx, regBottomPx - regTopPx, 8);
  ctx.fillStyle = "#334155";
  ctx.fill();
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = "#cbd5e1";
  ctx.stroke();

  // 좌우 배관 (실린더 밸브 → 레귤레이터)
  //  · PLC연동: 공급중=초록 / 점검중=보라 / 미사용·실측대기·차단=회색 (기존)
  //  · 단독: 밸브 대신 상태 톤 → 정상=가스 기본색 / 주의=황색 / 교체필요=경고색 / 점검=보라 / 미사용·실측대기=회색
  const drawPipe = (
    xSide: number,
    isOpen: boolean,
    opStatus: CylinderOperationStatus,
    unavailable: boolean,
    soloTone: CylinderDisplayTone | null
  ) => {
    ctx.lineWidth = 5;
    ctx.strokeStyle = sideLineColor(isOpen, opStatus, unavailable, soloTone, inst.gasColor);
    ctx.beginPath();
    ctx.moveTo(pxX(xSide * CYL_X), pxY(valveTopY));
    ctx.lineTo(pxX(xSide * (CYL_X + 0.45)), pxY(valveTopY + 0.1));
    ctx.lineTo(pxX(xSide * (CYL_X + 0.45)), pxY(REG_Y - 0.42));
    ctx.lineTo(pxX(xSide * 0.92), regBottomPx);
    ctx.stroke();
  };
  drawPipe(-1, inst.isAOpen, inst.opA, inst.aUnavailable, inst.standalone ? inst.aTone : null);
  drawPipe(1, inst.isBOpen, inst.opB, inst.bUnavailable, inst.standalone ? inst.bTone : null);

  // 출구 배관 (단독은 유체 흐름 없이 상태 색)
  const soloAnyInService =
    inst.standalone &&
    ((inst.opA === "NORMAL" && !inst.aUnavailable) || (inst.opB === "NORMAL" && !inst.bUnavailable));
  ctx.strokeStyle = inst.standalone
    ? soloAnyInService
      ? inst.gasColor || "#38bdf8"
      : "#475569"
    : inst.isAOpen || inst.isBOpen
      ? "#38bdf8"
      : "#475569";
  ctx.beginPath();
  ctx.moveTo(pxX(0), regTopPx);
  ctx.lineTo(pxX(0), pxY(REG_Y + REG_H / 2 + 0.34));
  ctx.stroke();

  // 게이지 바늘 (고대비 화이트 다이얼 + 컬러 구간 호)
  //  · PLC연동: 비공급(점검·미사용·실측대기·차단)은 0 위치로 복귀 (기존)
  //  · 단독: 밸브 정보가 없으므로 압력값을 그대로 지침에 표시(실측대기만 0)
  const drawGauge = (
    gx: number,
    pct: number,
    active: boolean,
    opStatus: CylinderOperationStatus,
    unavailable: boolean,
    tone: CylinderDisplayTone
  ) => {
    const r = 0.31 * PX_PER_UNIT;
    const rimColor = inst.standalone
      ? tone === "UNUSED" || tone === "WAITING"
        ? "#64748b"
        : tone === "MAINTENANCE" || tone === "FAULT"
          ? "#c084fc"
          : tone === "REPLACE"
            ? "#fb7185"
            : tone === "WARN"
              ? "#fbbf24"
              : inst.gasColor || "#38bdf8"
      : active
        ? "#10b981"
        : opStatus === "MAINTENANCE"
          ? "#c084fc"
          : "#cbd5e1";
    ctx.beginPath();
    ctx.arc(gx, gaugeY, r, 0, Math.PI * 2);
    ctx.fillStyle = "#f8fafc";
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = rimColor;
    ctx.stroke();

    // 저압 빨강 호
    ctx.beginPath();
    ctx.arc(gx, gaugeY, r * 0.72, (-215 * Math.PI) / 180, (-140 * Math.PI) / 180);
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#ef4444";
    ctx.stroke();

    // 정상 초록 호
    ctx.beginPath();
    ctx.arc(gx, gaugeY, r * 0.72, (-140 * Math.PI) / 180, (35 * Math.PI) / 180);
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#10b981";
    ctx.stroke();

    const needlePct = inst.standalone
      ? unavailable
        ? 0
        : pct
      : active
        ? pct
        : 0;
    const angle = (-125 + (needlePct / 100) * 250) * (Math.PI / 180);
    ctx.beginPath();
    ctx.moveTo(gx, gaugeY);
    ctx.lineTo(gx + Math.sin(angle) * 0.23 * PX_PER_UNIT, gaugeY - Math.cos(angle) * 0.23 * PX_PER_UNIT);
    ctx.strokeStyle = inst.standalone
      ? tone === "UNUSED" || tone === "WAITING"
        ? "#64748b"
        : tone === "MAINTENANCE" || tone === "FAULT"
          ? "#a855f7"
          : tone === "REPLACE"
            ? "#e11d48"
            : tone === "WARN"
              ? "#d97706"
              : "#059669"
      : active
        ? "#059669"
        : opStatus === "MAINTENANCE"
          ? "#a855f7"
          : unavailable || opStatus === "UNUSED"
            ? "#64748b"
            : "#dc2626";
    ctx.lineWidth = 2.8;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(gx, gaugeY, 3.5, 0, Math.PI * 2);
    ctx.fillStyle = "#0f172a";
    ctx.fill();
  };

  drawGauge(pxX(-0.96), inst.pctA, inst.isAOpen, inst.opA, inst.aUnavailable, inst.aTone);
  drawGauge(pxX(0.96), inst.pctB, inst.isBOpen, inst.opB, inst.bUnavailable, inst.bTone);

  // 중앙 셀렉터 — 단독 모드에서는 밸브 방향을 모르므로 중립(위쪽) 위치
  ctx.beginPath();
  ctx.arc(pxX(0), gaugeY, 0.24 * PX_PER_UNIT, 0, Math.PI * 2);
  ctx.fillStyle = "#0f172a";
  ctx.fill();
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = "#38bdf8";
  ctx.stroke();
  const dialAngle = inst.standalone
    ? 0
    : inst.isAOpen && !inst.isBOpen
      ? -0.75
      : inst.isBOpen && !inst.isAOpen
        ? 0.75
        : inst.isAOpen && inst.isBOpen
          ? 0
          : Math.PI;
  ctx.beginPath();
  ctx.moveTo(pxX(0), gaugeY);
  ctx.lineTo(pxX(0) + Math.sin(dialAngle) * 0.18 * PX_PER_UNIT, gaugeY - Math.cos(dialAngle) * 0.18 * PX_PER_UNIT);
  ctx.strokeStyle = inst.standalone ? "#64748b" : inst.isAOpen || inst.isBOpen ? "#34d399" : "#64748b";
  ctx.lineWidth = 3.5;
  ctx.stroke();

  // 실린더 2기
  const drawCyl = (
    cx: number,
    pct: number,
    open: boolean,
    alert: boolean,
    opStatus: CylinderOperationStatus,
    unavailable: boolean,
    tone: CylinderDisplayTone
  ) => {
    const w = CYL_R * 2 * PX_PER_UNIT;
    const topPx = pxY(CYL_BODY_BOTTOM + CYL_BODY_HEIGHT);
    const bottomPx = pxY(CYL_BODY_BOTTOM);
    // 단독 모드는 압력 톤 그대로, PLC연동은 기존 색 규칙 그대로
    const col = inst.standalone
      ? toneColor(tone, inst.gasColor)
      : opStatus === "UNUSED"
        ? "#475569"
        : opStatus === "MAINTENANCE"
          ? "#a855f7"
          : unavailable
            ? "#475569"
            : alert
              ? "#f43f5e"
              : inst.gasColor || "#38bdf8";

    ctx.beginPath();
    ctx.roundRect(cx - w / 2, topPx, w, bottomPx - topPx, [Math.min(28, w / 2), Math.min(28, w / 2), 6, 6]);
    ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = inst.standalone
      ? tone === "UNUSED" || tone === "WAITING"
        ? "rgba(148,163,184,0.45)"
        : tone === "MAINTENANCE" || tone === "FAULT"
          ? "#c084fc"
          : tone === "REPLACE"
            ? "#fb7185"
            : tone === "WARN"
              ? "#fbbf24"
              : inst.gasColor || "#38bdf8"
      : opStatus === "UNUSED"
        ? "rgba(148,163,184,0.45)"
        : opStatus === "MAINTENANCE"
          ? "#c084fc"
          : open
            ? "#10b981"
            : "rgba(148,163,184,0.45)";
    ctx.stroke();

    const h = Math.max(8, (pct / 100) * (bottomPx - topPx - 6));
    ctx.beginPath();
    ctx.roundRect(cx - w / 2 + 5, bottomPx - 3 - h, w - 10, h, 5);
    ctx.fillStyle = col;
    ctx.fill();

    // 상승 기포는 공급중(밸브 OPEN)일 때만 — 단독 모드에서는 밸브 정보를 쓰지 않으므로 표시 안 함
    if (open && opStatus === "NORMAL") {
      const p = (animTime * 0.25) % 1;
      ctx.beginPath();
      ctx.arc(cx, bottomPx - 10 - p * (bottomPx - topPx - 20), 3.2, 0, Math.PI * 2);
      ctx.fillStyle = "#ffffff";
      ctx.fill();
    }
  };

  drawCyl(
    pxX(-CYL_X),
    inst.pctA,
    inst.isAOpen,
    inst.isADanger || inst.isAEmpty,
    inst.opA,
    inst.aUnavailable,
    inst.aTone
  );
  drawCyl(
    pxX(CYL_X),
    inst.pctB,
    inst.isBOpen,
    inst.isBDanger || inst.isBEmpty,
    inst.opB,
    inst.bUnavailable,
    inst.bTone
  );
  ctx.restore();

  drawOverlayHud(ctx, inst);
}

/** 프레임 복사용 오프스크린 캔버스 (화면에 반영하기 전에 "빈 화면"인지 먼저 검사) */
function ensureScratch(width: number, height: number): CanvasRenderingContext2D | null {
  if (typeof document === "undefined") return null;
  if (!scratchCanvas) {
    scratchCanvas = document.createElement("canvas");
    scratchCtx = scratchCanvas.getContext("2d", { alpha: true });
  }
  if (!scratchCanvas || !scratchCtx) return null;
  if (scratchCanvas.width !== width || scratchCanvas.height !== height) {
    scratchCanvas.width = width;
    scratchCanvas.height = height;
  }
  return scratchCtx;
}

/** 아주 작은 미리보기 캔버스 (프레임이 비었는지 축소 검사용) */
function ensurePreview(): CanvasRenderingContext2D | null {
  if (typeof document === "undefined") return null;
  if (!previewCanvas) {
    previewCanvas = document.createElement("canvas");
    previewCanvas.width = 32;
    previewCanvas.height = 32;
    previewCtx = previewCanvas.getContext("2d", { alpha: true, willReadFrequently: true });
  }
  return previewCtx;
}

/** WebGL 컨텍스트(또는 렌더러)가 사용할 수 없는 상태인가 */
function isWebGLLost(e: SharedAssemblyEngine): boolean {
  if (!e.renderer || !e.scene || !e.camera || e.contextLost) return true;
  try {
    const gl = e.renderer.getContext();
    return !gl || gl.isContextLost();
  } catch {
    return true;
  }
}

/** 기존 3D 렌더러·씬의 GPU 자원 정리 (이미 손실된 컨텍스트에서의 GL 오류 및 중복 dispose 방지) */
function disposeEngine3D(e: SharedAssemblyEngine | null) {
  if (!e) return;
  let glLost = Boolean(e.contextLost);
  try {
    const gl = e.renderer?.getContext();
    if (!gl || gl.isContextLost()) glLost = true;
  } catch {
    glLost = true;
  }
  if (!glLost) {
    try {
      const geometries = new Set<THREE.BufferGeometry>();
      const materials = new Set<THREE.Material>();
      e.scene?.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.geometry) geometries.add(mesh.geometry);
        const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(material)) {
          material.forEach((m) => {
            if (m) materials.add(m);
          });
        } else if (material) {
          materials.add(material);
        }
      });
      geometries.forEach((g) => g.dispose?.());
      materials.forEach((m) => m.dispose?.());
    } catch {
      // 씬 정리 실패는 무시
    }
    try {
      // forceContextLoss()를 재생성 경로에서 호출하면 Chromium이 "페이지가 컨텍스트 손실을 유발함"으로
      // 집계해 2분 차단을 걸 수 있으므로 renderer.dispose()만 호출한다.
      e.renderer?.dispose();
    } catch {
      // 이미 손실된 컨텍스트의 dispose 오류 무시
    }
  }
  e.renderer = null;
  e.scene = null;
  e.camera = null;
}

/** 3D 렌더러·씬을 새로 만든다. 등록된 뱅크 인스턴스 목록은 그대로 이어받는다 */
function rebuildSharedEngine(): SharedAssemblyEngine | null {
  const prev = engine;
  const savedInstances = prev?.instances ?? new Map<number, BankAssemblyInstance>();
  const savedAnimTime = prev?.animTime ?? 0;

  disposeEngine3D(prev);
  lastBlankProbeAt = 0;

  const rebuilt = buildSharedEngine();
  if (!rebuilt) {
    buildFailures += 1;
    const fallback = create2DFallbackEngine();
    fallback.instances = savedInstances;
    fallback.animTime = savedAnimTime;
    engine = fallback;
    return null;
  }
  rebuilt.instances = savedInstances;
  rebuilt.animTime = savedAnimTime;
  engine = rebuilt;
  return rebuilt;
}

/** 새로 만든 3D가 실제로 화면에 그려지는지 1프레임 검증 */
function verify3DFrame(e: SharedAssemblyEngine | null): boolean {
  if (!e || !e.renderer || !e.scene || !e.camera || !e.cylA || !e.cylB) return false;
  try {
    const gl = e.renderer.getContext();
    if (!gl || gl.isContextLost()) return false;
    e.renderer.render(e.scene, e.camera);
    const sctx = ensureScratch(RENDER_W, RENDER_H);
    if (!sctx) return true; // 검사용 캔버스를 만들 수 없으면 정상으로 간주
    sctx.clearRect(0, 0, RENDER_W, RENDER_H);
    sctx.drawImage(e.renderer.domElement, 0, 0);
    return !isCanvasBlank(scratchCanvas, ensurePreview());
  } catch {
    return false;
  }
}

/**
 * 3D 재생성 시도.
 *  · 일반 경로(3D 표시 중 이상 발생): 성공하면 3D 유지, 실패하면 2D 폴백 진입
 *  · 폴백 상태(주기적 재시도): 성공하면 3D 복귀, 실패하면 다음 재시도 시각만 미룸
 */
function attempt3DRestore(now: number) {
  const wasFallback = guard.mode === "2d";
  const rebuilt = rebuildSharedEngine();
  const ok = verify3DFrame(rebuilt);
  if (wasFallback) guard.onRetryResult(now, ok);
  else guard.onRebuildResult(now, ok);
}

function drawFallbackBoards(e: SharedAssemblyEngine | null) {
  if (!e) return;
  e.instances.forEach((inst) => {
    const ctx = inst.canvas.getContext("2d");
    if (ctx) draw2DFallback(ctx, inst, e.animTime);
  });
}

function startRenderLoop() {
  if (rafId !== null) return;
  rafId = requestAnimationFrame(renderTick);
}

function stopRenderLoop() {
  if (rafId === null) return;
  cancelAnimationFrame(rafId);
  rafId = null;
}

/** 절전 해제·탭 복귀 시 판정 상태를 초기화하고 즉시 재확인 (모듈에 1회만 등록) */
function ensureVisibilityHook() {
  if (visibilityHooked || typeof document === "undefined") return;
  visibilityHooked = true;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    lastBlankProbeAt = 0;
    guard.onWake(performance.now());
    startRenderLoop();
  });
}

function getDebugStatus() {
  return {
    ...guard.snapshot(),
    instances: engine?.instances.size ?? 0,
    hasRenderer: Boolean(engine?.renderer),
    buildFailures,
  };
}

/** 현장 미니PC에서 3D/2D 상태를 바로 확인할 수 있는 진단용 핸들 (읽기 전용 + 수동 복구 시험) */
function exposeDebugHandle() {
  if (debugExposed || typeof window === "undefined") return;
  debugExposed = true;
  (window as unknown as Record<string, unknown>).__acsc3dBank = {
    status: () => getDebugStatus(),
    rebuild: () => {
      attempt3DRestore(performance.now());
      return getDebugStatus();
    },
    loseContext: () => {
      try {
        const gl = engine?.renderer?.getContext();
        if (gl && !gl.isContextLost()) {
          engine?.renderer?.forceContextLoss();
        }
      } catch {
        // 컨텍스트 손실 시뮬레이션 실패는 무시
      }
      return getDebugStatus();
    },
    /** 3D ↔ 2D 전환 로그 (최신순 · localStorage 최근 100건) — 콘솔에서 __acsc3dBank.logs() */
    logs: () => loadTransitionLogs().slice().reverse(),
    /** 저장된 전환 로그 비우기 */
    clearLogs: () => {
      loadTransitionLogs();
      transitionLogs = [];
      persistTransitionLogs();
      return { ok: true, count: 0 };
    },
    /** 판정기 메모리 전환 이력 (최근 20건, 오래된 것 → 최신) */
    transitions: () => guard.transitions().slice(-20),
  };
}

function renderTick() {
  rafId = requestAnimationFrame(renderTick);
  const e = engine;
  if (!e) return;

  const now = performance.now();
  // 절전 복귀·탭 복귀(2.5초 이상 프레임 공백)면 이전 관측값을 버리고 새로 판정한다
  guard.noteTick(now);

  e.frameCount += 1;
  if (e.frameCount % 2 !== 0) return; // 30fps
  if (e.instances.size === 0) return;

  const delta = e.lastTickMs === 0 ? 0 : Math.min(0.1, Math.max(0, (now - e.lastTickMs) / 1000));
  e.lastTickMs = now;
  e.animTime += delta;

  try {
    // 2D 폴백 상태 — 2D로 실시간 표시하면서 5초(→10·20·30초) 간격으로 3D 복귀를 재시도
    if (guard.mode === "2d") {
      drawFallbackBoards(e);
      if (guard.shouldRetry3D(now)) attempt3DRestore(now);
      return;
    }

    // 컨텍스트 손실 — 복구를 기다리는 동안 직전 화면을 그대로 유지한다(빈 화면 깜박임 방지)
    if (isWebGLLost(e)) {
      const directive = guard.observe(now, { blank: true, lost: true });
      if (directive === "rebuild") attempt3DRestore(now);
      return;
    }

    const {
      renderer,
      scene,
      camera,
      cylA,
      cylB,
      pipeAMat,
      pipeBMat,
      pipeOutMat,
      needleAPivot,
      needleBPivot,
      needleAMat,
      needleBMat,
      gaugeRingAMat,
      gaugeRingBMat,
      dialPivot,
      dialMat,
      flowBeadsA,
      flowBeadsB,
      flowBeadsOut,
      curveA,
      curveB,
      curveOut,
    } = e;

    if (
      !renderer ||
      !scene ||
      !camera ||
      !cylA ||
      !cylB ||
      !pipeAMat ||
      !pipeBMat ||
      !pipeOutMat ||
      !needleAPivot ||
      !needleBPivot ||
      !needleAMat ||
      !needleBMat ||
      !gaugeRingAMat ||
      !gaugeRingBMat ||
      !dialPivot ||
      !dialMat ||
      !curveA ||
      !curveB ||
      !curveOut
    ) {
      return;
    }

    // 정상 운전 중에는 1초에 1회만 빈 화면 검사(GPU→CPU readback 1/30 경감), 의심 중에는 250ms 간격으로 재확인
    const probeInterval = guard.blankChecks > 0 ? BLANK_CONFIRM_INTERVAL_MS : BLANK_PROBE_INTERVAL_MS;
    const shouldProbeThisTick = now - lastBlankProbeAt >= probeInterval;
    let probed = false;
    const frameVerdict: { value: GuardDirective } = { value: "draw" };

    e.instances.forEach((inst) => {
      // 실린더 본채 색은 상태 톤으로 결정합니다.
      //  · 단독 모드: 정상=가스 기본색 / 주의=황색 / 교체필요=경고색 / 점검=보라 / 미사용·실측대기=회색 (압력 기준)
      //  · PLC연동: 공급중(정상)=가스색 / 공급중(주의)=황색 / 공급중(소진)·교체필요=경고색 / 대기중=가스색 / 점검=보라 …
      const colA = tmpColA.set(toneColor(inst.aTone, inst.gasColor));
      const colB = tmpColB.set(toneColor(inst.bTone, inst.gasColor));

      // 점검중·미사용·실측대기 실린더는 밸브가 열려 있어도 공급중으로 취급하지 않음
      const aInService = inst.opA === "NORMAL" && !inst.aUnavailable;
      const bInService = inst.opB === "NORMAL" && !inst.bUnavailable;
      const aSupply = inst.isAOpen && aInService;
      const bSupply = inst.isBOpen && bInService;
      // 단독 모드에서는 밸브(공급)·유체 애니메이션 없이 상태 톤만으로 배관·게이지 색을 정한다
      const aSoloTone = inst.standalone ? inst.aTone : null;
      const bSoloTone = inst.standalone ? inst.bTone : null;

      updateCylinderRig(
        cylA,
        inst.pctA,
        colA,
        aSupply,
        aInService && (inst.isADanger || inst.isAFault || inst.isAEmpty),
        e.animTime,
        inst.opA,
        inst.aUnavailable
      );
      updateCylinderRig(
        cylB,
        inst.pctB,
        colB,
        bSupply,
        bInService && (inst.isBDanger || inst.isBFault || inst.isBEmpty),
        e.animTime,
        inst.opB,
        inst.bUnavailable
      );

      // 압력 게이지 바늘 회전 (0% = +125deg, 100% = -125deg)
      //  · PLC연동: 미공급(점검중·미사용·실측대기·차단)은 0 위치로 내림 (기존)
      //  · 단독: 밸브 정보가 없으므로 압력값을 그대로 지시(실측대기만 0)
      const aPctForNeedle = inst.standalone
        ? inst.aUnavailable
          ? 0
          : Math.max(0, Math.min(100, inst.pctA))
        : aSupply
          ? Math.max(0, Math.min(100, inst.pctA))
          : 0;
      const bPctForNeedle = inst.standalone
        ? inst.bUnavailable
          ? 0
          : Math.max(0, Math.min(100, inst.pctB))
        : bSupply
          ? Math.max(0, Math.min(100, inst.pctB))
          : 0;
      const radA = ((125 - (aPctForNeedle / 100) * 250) * Math.PI) / 180;
      const radB = ((125 - (bPctForNeedle / 100) * 250) * Math.PI) / 180;
      needleAPivot.rotation.z = radA;
      needleBPivot.rotation.z = radB;

      const needleColorA = inst.standalone
        ? toneNeedleColor(inst.aTone)
        : aSupply
          ? "#059669"
          : inst.opA === "MAINTENANCE"
            ? "#a855f7"
            : inst.aUnavailable || inst.opA === "UNUSED"
              ? "#64748b"
              : "#dc2626";
      const needleColorB = inst.standalone
        ? toneNeedleColor(inst.bTone)
        : bSupply
          ? "#059669"
          : inst.opB === "MAINTENANCE"
            ? "#a855f7"
            : inst.bUnavailable || inst.opB === "UNUSED"
              ? "#64748b"
              : "#dc2626";
      const needleEmissiveA = inst.standalone
        ? toneNeedleEmissive(inst.aTone)
        : aSupply
          ? "#047857"
          : inst.opA === "MAINTENANCE"
            ? "#c084fc"
            : "#1e293b";
      const needleEmissiveB = inst.standalone
        ? toneNeedleEmissive(inst.bTone)
        : bSupply
          ? "#047857"
          : inst.opB === "MAINTENANCE"
            ? "#c084fc"
            : "#1e293b";

      needleAMat.color.set(needleColorA);
      needleAMat.emissive.set(needleEmissiveA);
      needleAMat.emissiveIntensity = inst.standalone
        ? inst.aTone === "UNUSED" || inst.aTone === "WAITING"
          ? 0.1
          : 0.7
        : aSupply || inst.opA === "MAINTENANCE"
          ? 0.85
          : 0.25;
      needleBMat.color.set(needleColorB);
      needleBMat.emissive.set(needleEmissiveB);
      needleBMat.emissiveIntensity = inst.standalone
        ? inst.bTone === "UNUSED" || inst.bTone === "WAITING"
          ? 0.1
          : 0.7
        : bSupply || inst.opB === "MAINTENANCE"
          ? 0.85
          : 0.25;

      // 게이지 테두리
      //  · PLC연동: 공급중=초록 발광 / 점검중=보라 / 미사용·실측대기=회색 (기존)
      //  · 단독: 정상=가스 기본색 발광 / 주의=황색 / 교체필요=경고색 / 점검=보라 / 미사용·실측대기=회색
      const applyRing = (
        mat: THREE.MeshStandardMaterial,
        tone: CylinderDisplayTone,
        supply: boolean,
        op: CylinderOperationStatus,
        unavailable: boolean
      ) => {
        if (inst.standalone) {
          if (tone === "UNUSED" || tone === "WAITING") {
            mat.color.set("#64748b");
            mat.emissive.set("#000000");
            mat.emissiveIntensity = 0;
          } else if (tone === "MAINTENANCE" || tone === "FAULT") {
            mat.color.set("#c084fc");
            mat.emissive.set("#a855f7");
            mat.emissiveIntensity = 0.65;
          } else if (tone === "REPLACE") {
            mat.color.set("#fb7185");
            mat.emissive.set("#f43f5e");
            mat.emissiveIntensity = 0.7;
          } else if (tone === "WARN") {
            mat.color.set("#fbbf24");
            mat.emissive.set("#f59e0b");
            mat.emissiveIntensity = 0.7;
          } else {
            mat.color.set(inst.gasColor);
            mat.emissive.set(inst.gasColor);
            mat.emissiveIntensity = 0.55;
          }
          return;
        }
        if (supply) {
          mat.color.set("#34d399");
          mat.emissive.set("#10b981");
          mat.emissiveIntensity = 0.85;
        } else if (op === "MAINTENANCE") {
          mat.color.set("#c084fc");
          mat.emissive.set("#a855f7");
          mat.emissiveIntensity = 0.65;
        } else {
          mat.color.set(op === "UNUSED" || unavailable ? "#64748b" : "#94a3b8");
          mat.emissive.set("#000000");
          mat.emissiveIntensity = 0;
        }
      };
      applyRing(gaugeRingAMat, inst.aTone, aSupply, inst.opA, inst.aUnavailable);
      applyRing(gaugeRingBMat, inst.bTone, bSupply, inst.opB, inst.bUnavailable);

      // 중앙 셀렉터 다이얼
      //  · PLC연동: 좌측 A 공급=+42deg, 우측 B 공급=-42deg, 동시=0deg, 차단=180deg (기존)
      //  · 단독: 밸브 방향을 쓰지 않으므로 중립(위쪽) 고정 + 회색
      if (inst.standalone) {
        dialPivot.rotation.z = 0;
        dialMat.color.set("#64748b");
        dialMat.emissive.set("#1e293b");
      } else if (aSupply && !bSupply) {
        dialPivot.rotation.z = (42 * Math.PI) / 180;
        dialMat.color.set("#34d399");
        dialMat.emissive.set("#10b981");
      } else if (bSupply && !aSupply) {
        dialPivot.rotation.z = (-42 * Math.PI) / 180;
        dialMat.color.set("#34d399");
        dialMat.emissive.set("#10b981");
      } else if (aSupply && bSupply) {
        dialPivot.rotation.z = 0;
        dialMat.color.set("#38bdf8");
        dialMat.emissive.set("#0ea5e9");
      } else {
        dialPivot.rotation.z = Math.PI;
        dialMat.color.set("#64748b");
        dialMat.emissive.set("#1e293b");
      }

      // 배관 발광 상태 (공급중인 라인은 반투명 글래스 튜브로 내부 스트림이 투과되어 보임)
      //  · PLC연동: 점검중=보라 / 미사용·실측대기·차단=회색으로 확실히 구분 (기존)
      //  · 단독: 밸브 대신 상태 톤(정상=가스색/주의/교체필요/점검/미사용)으로 색을 정한다
      applyPipeMaterial(pipeAMat, aSupply, inst.opA, inst.aUnavailable, aSoloTone, inst.gasColor);
      applyPipeMaterial(pipeBMat, bSupply, inst.opB, inst.bUnavailable, bSoloTone, inst.gasColor);

      const anySupply = aSupply || bSupply;
      const soloAnyInService =
        inst.standalone &&
        ((inst.opA === "NORMAL" && !inst.aUnavailable) || (inst.opB === "NORMAL" && !inst.bUnavailable));
      if (inst.standalone) {
        if (soloAnyInService) {
          pipeOutMat.color.set(inst.gasColor);
          pipeOutMat.emissive.set(inst.gasColor);
          pipeOutMat.emissiveIntensity = 0.18;
          pipeOutMat.opacity = 0.66;
          pipeOutMat.depthWrite = false;
        } else {
          pipeOutMat.color.set("#475569");
          pipeOutMat.emissive.set("#000000");
          pipeOutMat.emissiveIntensity = 0;
          pipeOutMat.opacity = 0.92;
          pipeOutMat.depthWrite = true;
        }
      } else if (anySupply) {
        pipeOutMat.color.set("#0ea5e9");
        pipeOutMat.emissive.set("#0284c7");
        pipeOutMat.emissiveIntensity = 0.52;
        pipeOutMat.opacity = 0.52;
        pipeOutMat.depthWrite = false;
      } else {
        pipeOutMat.color.set("#475569");
        pipeOutMat.emissive.set("#000000");
        pipeOutMat.emissiveIntensity = 0;
        pipeOutMat.opacity = 0.92;
        pipeOutMat.depthWrite = true;
      }

      // 유체 펄스는 PLC연동 모드의 실제 공급중(밸브 OPEN)에서만 흘립니다.
      updateFlowBeads(flowBeadsA, curveA, aSupply, "#6ee7b7", e.animTime, 0.32);
      updateFlowBeads(flowBeadsB, curveB, bSupply, "#6ee7b7", e.animTime, 0.32);
      updateFlowBeads(flowBeadsOut, curveOut, anySupply, "#7dd3fc", e.animTime, 0.42);

      renderer.render(scene, camera);

      const ctx = inst.canvas.getContext("2d");
      if (!ctx) return;

      // 빈 화면 검사 주기이거나 직전 검사에서 블랭크 의심 중일 때만 오프스크린 readback 검사 수행
      if (!probed && (shouldProbeThisTick || guard.blankChecks > 0)) {
        probed = true;
        const sctx = ensureScratch(RENDER_W, RENDER_H);
        if (sctx) {
          sctx.clearRect(0, 0, RENDER_W, RENDER_H);
          sctx.drawImage(renderer.domElement, 0, 0);
          if (shouldProbeThisTick) {
            lastBlankProbeAt = now;
            frameVerdict.value = guard.observe(now, {
              blank: isCanvasBlank(scratchCanvas, ensurePreview()),
              lost: false,
            });
          } else {
            // 직전 블랭크 의심 중 재확인 주기 전: 화면을 덮어쓰지 않고 유지
            frameVerdict.value = "hold";
          }
          if (frameVerdict.value !== "draw") return; // hold / rebuild / fallback — 직전 화면 유지
          ctx.clearRect(0, 0, RENDER_W, RENDER_H);
          ctx.drawImage(sctx.canvas, 0, 0);
          drawOverlayHud(ctx, inst);
          return;
        }
      }

      if (frameVerdict.value !== "draw") return; // hold / rebuild / fallback — 직전 화면 유지

      ctx.clearRect(0, 0, RENDER_W, RENDER_H);
      ctx.drawImage(renderer.domElement, 0, 0);
      drawOverlayHud(ctx, inst);
    });

    if (frameVerdict.value === "rebuild") attempt3DRestore(now);
    else if (frameVerdict.value === "fallback") drawFallbackBoards(engine);
  } catch {
    // 렌더 도중 예외 1회로 폴백을 확정하지 않고 복구 판정기에 맡긴다 (3회 연속이면 3D 재생성)
    guard.observe(now, { blank: true, lost: false });
  }
}

interface ThreeBankAssemblyCanvasProps {
  chA: ChannelData;
  chB: ChannelData;
  gasColor: string;
  depletionAlarmMode?: DepletionAlarmMode;
  containerClassName?: string;
  /** 실측 압력 미수신(가상데이터 OFF + PLC 미연결) → 수치·유체 흐름 없이 실측대기로 표시 */
  dataUnavailable?: boolean;
}

export default function ThreeBankAssemblyCanvas({
  chA,
  chB,
  gasColor,
  depletionAlarmMode = "STANDALONE",
  containerClassName = "h-full w-full",
  dataUnavailable = false,
}: ThreeBankAssemblyCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const idRef = useRef<number>(instanceSeq++);

  // 소진경보(단독) 운영 상태: 정상운영 / 점검중 / 사용안함
  const opA = getCylinderOperationStatus(chA, depletionAlarmMode);
  const opB = getCylinderOperationStatus(chB, depletionAlarmMode);
  const standalone = depletionAlarmMode === "STANDALONE";

  // 실측값이 없는 상태(가상데이터 OFF + PLC 미연결 · 모의 PLC 차단)에서는 잔량·수치를 신뢰하지 않음
  const aUnavailable = Boolean(dataUnavailable || chA.pressureUnavailable);
  const bUnavailable = Boolean(dataUnavailable || chB.pressureUnavailable);

  // 화면 표시 상태 톤 — 단독은 압력·운영상태만, PLC연동은 밸브·소진비트 포함(기존)
  const displayA = getCylinderDisplayState(chA, depletionAlarmMode, { unavailable: aUnavailable });
  const displayB = getCylinderDisplayState(chB, depletionAlarmMode, { unavailable: bUnavailable });
  const aTone = displayA.tone;
  const bTone = displayB.tone;

  // 잔량 %·게이지 바늘·% 배지는 상단 공급압력 %와 같은 단순 압력비(getPressurePercent)를 써서 항상 일치시킴
  //  · 실측 미수신 → 0 / 그 외 압력이 없거나 단선(raw 음수)이면 0%
  const pctA = aUnavailable ? 0 : getPressurePercent(chA.pressureBar, chA.maxBar);
  const pctB = bUnavailable ? 0 : getPressurePercent(chB.pressureBar, chB.maxBar);

  // 점검중·미사용·실측대기 실린더는 밸브가 열려 있어도 공급중으로 취급하지 않음
  //  · 단독 모드에서는 밸브 정보를 쓰지 않으므로 항상 false → 유체 흐름·밸브 회전 없음
  const isAOpen = displayA.isOpen;
  const isBOpen = displayB.isOpen;

  // 교체필요(소진) 표시 — 단독은 밸브와 무관하게 압력 임계 이하이면 표시
  const isAEmpty = aTone === "REPLACE";
  const isBEmpty = bTone === "REPLACE";

  const latestPayloadRef = useRef<Omit<BankAssemblyInstance, "id" | "canvas">>({
    gasColor,
    pctA,
    pctB,
    isAOpen,
    isBOpen,
    isADanger: chA.status === "DANGER",
    isBDanger: chB.status === "DANGER",
    isAFault: chA.status === "SENSOR_FAULT",
    isBFault: chB.status === "SENSOR_FAULT",
    isAWarn: chA.status === "WARN",
    isBWarn: chB.status === "WARN",
    isAEmpty,
    isBEmpty,
    opA,
    opB,
    aUnavailable,
    bUnavailable,
    aTone,
    bTone,
    standalone,
  });
  latestPayloadRef.current = {
    gasColor,
    pctA,
    pctB,
    isAOpen,
    isBOpen,
    isADanger: chA.status === "DANGER",
    isBDanger: chB.status === "DANGER",
    isAFault: chA.status === "SENSOR_FAULT",
    isBFault: chB.status === "SENSOR_FAULT",
    isAWarn: chA.status === "WARN",
    isBWarn: chB.status === "WARN",
    isAEmpty,
    isBEmpty,
    opA,
    opB,
    aUnavailable,
    bUnavailable,
    aTone,
    bTone,
    standalone,
  };

  // 1) 마운트/언마운트 전용 — 실제 메뉴 이탈/복귀 시에만 등록·해제하여 데이터 갱신 중 폴백 백오프 오동작 방지
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const eng = getOrCreateSharedEngine();
    if (!eng) return;

    const id = idRef.current;
    // 메뉴 이동으로 화면이 없던 동안(0개) → 첫 화면이 다시 등록되는 시점을 감지
    const prevSize = eng.instances.size;
    eng.instances.set(id, {
      id,
      canvas,
      ...latestPayloadRef.current,
    });

    // 메뉴를 나갔다가 돌아오면(0 → 1+) 이전 폴백 타이머를 기다리지 않고 즉시 3D 복귀를 시도한다
    if (prevSize === 0 && eng.instances.size > 0 && guard.mode === "2d") {
      guard.onWake(performance.now());
    }

    startRenderLoop();

    return () => {
      const cur = engine ?? eng;
      cur.instances.delete(id);
      if (cur.instances.size === 0) stopRenderLoop();
    };
  }, []);

  // 2) 압력·상태 값 갱신 전용 — 인스턴스 등록을 해제하지 않고 필드만 제자리 갱신
  useEffect(() => {
    const existing = engine?.instances.get(idRef.current);
    if (!existing) return;
    Object.assign(existing, latestPayloadRef.current);
  }, [
    gasColor,
    pctA,
    pctB,
    isAOpen,
    isBOpen,
    chA.status,
    chB.status,
    isAEmpty,
    isBEmpty,
    opA,
    opB,
    aUnavailable,
    bUnavailable,
    aTone,
    bTone,
    standalone,
  ]);

  return (
    <div
      className={`relative flex items-center justify-center overflow-hidden select-none ${containerClassName}`}
    >
      <canvas
        ref={canvasRef}
        width={RENDER_W}
        height={RENDER_H}
        className="absolute inset-0 m-auto h-full w-full object-contain drop-shadow-[0_6px_16px_rgba(0,0,0,0.65)]"
      />
    </div>
  );
}
