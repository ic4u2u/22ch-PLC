"use client";

/**
 * 파일명: src/components/dashboard/ThreeCylinderCanvas.tsx
 * 역할: 단일 공유 Three.js WebGLRenderer 기반 3D 47L 고압가스 실린더 + 실시간 가스 공급 애니메이션
 *  - 브라우저 WebGL 컨텍스트 한도(8~16개)를 넘지 않도록 모듈당 단 1개의 WebGLRenderer만 생성
 *  - 공급중인 실린더는 내부에서 가스 입자(파티클)가 아래->위로 솟구쳐 밸브로 공급되는 3D 모션 실행
 *  - 2D <canvas> 미러링 + 2D 고시인성 % 캡슐 오버레이로 4K(3840x2160)에서도 완벽한 선명도 유지
 */

import React, { useEffect, useRef } from "react";
import * as THREE from "three";
import {
  BubbleSpeedMode,
  ChannelData,
  CylinderDisplayTone,
  DepletionAlarmMode,
  PressureUnit,
  clampPercent,
  getCylinderBadgeLayout,
  getCylinderDisplayState,
  getPressurePercent,
  getStandbyPressureBadgeText,
} from "./types";
import { GuardDirective, WebGLViewGuard, isCanvasBlank } from "./webglGuard";
import { createSafeWebGLRenderer, createWatchdogLogger } from "./webglWatchdogHelper";

interface CylinderInstance {
  id: number;
  canvas: HTMLCanvasElement;
  pct: number;
  gasColor: string;
  isOpen: boolean;
  isDanger: boolean;
  isFault: boolean;
  isWarn: boolean;
  isEmptyStandby: boolean;
  /** 단독(소진경보 단독) 모드: 밸브 정보 없이 압력·운영상태 톤으로만 표시 */
  standalone: boolean;
  tone: CylinderDisplayTone;
}

interface SharedEngine {
  renderer: THREE.WebGLRenderer | null;
  scene: THREE.Scene | null;
  camera: THREE.PerspectiveCamera | null;
  fillMesh: THREE.Mesh | null;
  fillMat: THREE.MeshStandardMaterial | null;
  wheelMesh: THREE.Mesh | null;
  wheelMat: THREE.MeshStandardMaterial | null;
  ringMesh: THREE.Mesh | null;
  ringMat: THREE.MeshStandardMaterial | null;
  particles: THREE.Mesh[];
  particleOffsets: { x: number; z: number; speed: number; phase: number }[];
  instances: Map<number, CylinderInstance>;
  frameCount: number;
  bubbleTime: number;
  elapsedSec: number;
  lastTickMs: number;
  speedMultiplier: number;
  contextLost: boolean;
  contextLostAt: number;
}

const RENDER_W = 140;
const RENDER_H = 298;

let engine: SharedEngine | null = null;
let globalBubbleSpeedMultiplier = 1.0;

// ── 3D ↔ 2D 전환 로그 (현장 진단용 · ThreeBankAssemblyCanvas와 동일 규격) ──────
const watchdogLogger = createWatchdogLogger({
  storageKey: "acsc_3d_cylinder_watchdog_logs",
  consoleTag: "3D-Cylinder-Watchdog",
  auditTarget: "CH-01~22",
  labelSuffix: "실린더",
});

// ── 3D 자동 복구 판정기 · 렌더 루프 상태 ─────────────────────────────────────
// 3D가 잠깐 비거나 컨텍스트를 잃었다고 곧바로 2D로 확정하지 않고,
// 연속 확인 → 3D 재생성 → 그래도 안 되면 2D 폴백(5초→10초→20초→30초 간격으로 3D 복귀 재시도) 순서로 처리합니다.
const guard = new WebGLViewGuard({ onTransition: watchdogLogger.recordTransition });
const BLANK_PROBE_INTERVAL_MS = 1000;
const BLANK_CONFIRM_INTERVAL_MS = 250;
let lastBlankProbeAt = 0;
let rafId: number | null = null;
let scratchCanvas: HTMLCanvasElement | null = null;
let scratchCtx: CanvasRenderingContext2D | null = null;
let previewCanvas: HTMLCanvasElement | null = null;
let previewCtx: CanvasRenderingContext2D | null = null;
let visibilityHooked = false;
let totalBuildFailures = 0; // 3D 렌더러 생성 실패 누적(현장 진단용)
let consecutiveBuildFailures = 0; // 최근 복귀 성공 이후 연속 생성 실패 횟수
let lastBuildBlocked = false; // 직전 buildSharedEngine 실패가 브라우저 차단인지 여부
let debugExposed = false; // 현장 진단용 window.__acsc3dCylinder 노출 여부

export function setGlobalBubbleSpeedMode(mode: BubbleSpeedMode) {
  globalBubbleSpeedMultiplier = mode === "SLOW" ? 0.32 : 1.0;
  if (engine) {
    engine.speedMultiplier = globalBubbleSpeedMultiplier;
  }
}

function create2DFallbackEngine(): SharedEngine {
  return {
    renderer: null,
    scene: null,
    camera: null,
    fillMesh: null,
    fillMat: null,
    wheelMesh: null,
    wheelMat: null,
    ringMesh: null,
    ringMat: null,
    particles: [],
    particleOffsets: [],
    instances: new Map(),
    frameCount: 0,
    bubbleTime: 0,
    elapsedSec: 0,
    lastTickMs: 0,
    speedMultiplier: globalBubbleSpeedMultiplier,
    contextLost: false,
    contextLostAt: 0,
  };
}

/** WebGLRenderer + 씬을 새로 만든다. 실패하면 null (호출부가 2D 폴백으로 내려간다) */
function buildSharedEngine(): SharedEngine | null {
  if (typeof window === "undefined") return null;

  try {
    const { renderer, blocked } = createSafeWebGLRenderer(RENDER_W, RENDER_H);
    if (!renderer) {
      lastBuildBlocked = blocked;
      return null;
    }
    lastBuildBlocked = false;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(32, RENDER_W / RENDER_H, 0.1, 30);
    camera.position.set(0, 1.35, 5.15);
    camera.lookAt(0, 1.25, 0);

    // 3D 스튜디오 조명 (원통 좌측 광택 + 우측 입체 음영)
    const ambient = new THREE.AmbientLight(0xcbd5e1, 1.15);
    scene.add(ambient);

    const keyLight = new THREE.DirectionalLight(0xffffff, 2.3);
    keyLight.position.set(-3.2, 4.5, 4.0);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 1.2);
    rimLight.position.set(3.5, 2.5, -2.5);
    scene.add(rimLight);

    // 47L 고압 실린더 외피 (반투명 유리/스틸 + 돔 숄더)
    const outerMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      transparent: true,
      opacity: 0.24,
      roughness: 0.14,
      metalness: 0.35,
      depthWrite: false,
    });
    const bodyMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(0.56, 0.56, 1.75, 28, 1, false),
      outerMat
    );
    bodyMesh.position.y = 1.05;
    scene.add(bodyMesh);

    const domeMesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.56, 28, 16, 0, Math.PI * 2, 0, Math.PI / 2),
      outerMat
    );
    domeMesh.position.y = 1.92;
    scene.add(domeMesh);

    // 내부 가스 잔량 발광 코어
    const fillMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x38bdf8,
      emissiveIntensity: 0.75,
      roughness: 0.25,
      metalness: 0.15,
    });
    const fillMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(0.49, 0.49, 1.7, 24),
      fillMat
    );
    fillMesh.position.y = 1.02;
    scene.add(fillMesh);

    // 황동 밸브 넥 & 스템
    const brassMat = new THREE.MeshStandardMaterial({
      color: 0xfacc15,
      metalness: 0.85,
      roughness: 0.22,
    });
    const stemMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(0.11, 0.14, 0.22, 16),
      new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.8, roughness: 0.25 })
    );
    stemMesh.position.y = 2.48;
    scene.add(stemMesh);

    const brassNeck = new THREE.Mesh(
      new THREE.CylinderGeometry(0.13, 0.13, 0.16, 16),
      brassMat
    );
    brassNeck.position.y = 2.66;
    scene.add(brassNeck);

    // 상단 밸브 핸들 휠 (공급중 회전)
    const wheelMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0ea5e9,
      emissiveIntensity: 0.8,
      metalness: 0.5,
      roughness: 0.25,
    });
    const wheelMesh = new THREE.Mesh(new THREE.TorusGeometry(0.19, 0.045, 10, 22), wheelMat);
    wheelMesh.rotation.x = Math.PI / 2 - 0.15;
    wheelMesh.position.y = 2.79;
    scene.add(wheelMesh);

    // 바닥 3D 상태 링
    const ringMat = new THREE.MeshStandardMaterial({
      color: 0x10b981,
      emissive: 0x10b981,
      emissiveIntensity: 1.4,
    });
    const ringMesh = new THREE.Mesh(new THREE.TorusGeometry(0.64, 0.045, 10, 28), ringMat);
    ringMesh.rotation.x = Math.PI / 2;
    ringMesh.position.y = 0.14;
    scene.add(ringMesh);

    // 공급중 가스 상승 입자 (10개 · 전면부 반구 + 잔량 코어 바깥 배치로 90% 이상에서도 가려지지 않음)
    const particles: THREE.Mesh[] = [];
    const particleOffsets: { x: number; z: number; speed: number; phase: number }[] = [];
    const pGeo = new THREE.SphereGeometry(0.048, 8, 8);
    for (let i = 0; i < 10; i++) {
      const pMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.95,
      });
      const pMesh = new THREE.Mesh(pGeo, pMat);
      scene.add(pMesh);
      particles.push(pMesh);
      // 전면부(-0.42π ~ +0.42π, z > 0)에만 배치해 90%+ 불투명 코어 뒤에 가려지지 않도록 함
      const angle = ((i / 9) - 0.5) * Math.PI * 0.84;
      const radius = 0.515 + (i % 2) * 0.012; // fillMesh(0.49) 바깥 ~ 외피(0.56) 안쪽
      particleOffsets.push({
        x: Math.sin(angle) * radius,
        z: Math.cos(angle) * radius,
        speed: 0.75 + (i % 4) * 0.2,
        phase: i / 10,
      });
    }

    const newEngine: SharedEngine = {
      renderer,
      scene,
      camera,
      fillMesh,
      fillMat,
      wheelMesh,
      wheelMat,
      ringMesh,
      ringMat,
      particles,
      particleOffsets,
      instances: new Map(),
      frameCount: 0,
      bubbleTime: 0,
      elapsedSec: 0,
      lastTickMs: 0,
      speedMultiplier: globalBubbleSpeedMultiplier,
      contextLost: false,
      contextLostAt: 0,
    };

    const glCanvas = renderer.domElement;
    glCanvas.addEventListener("webglcontextlost", (e) => {
      e.preventDefault();
      newEngine.contextLost = true;
      newEngine.contextLostAt = performance.now();
    });
    glCanvas.addEventListener("webglcontextrestored", () => {
      newEngine.contextLost = false;
      newEngine.contextLostAt = 0;
      lastBlankProbeAt = 0;
      guard.onWake(performance.now());
    });

    return newEngine;
  } catch {
    return null;
  }
}

function getOrCreateSharedEngine(): SharedEngine | null {
  if (typeof window === "undefined") return null;
  if (engine) return engine;

  const built = buildSharedEngine();
  if (built) {
    engine = built;
  } else {
    // WebGL 자체를 만들 수 없는 환경 — 2D로 즉시 표시하고 10초 뒤 3D 재시도를 시작
    engine = create2DFallbackEngine();
    guard.startInFallback(performance.now());
  }
  ensureVisibilityHook();
  exposeDebugHandle();
  startRenderLoop();
  return engine;
}

const FALLBACK_BUBBLES = Array.from({ length: 10 }, (_, i) => ({
  xNorm: ((i * 37) % 100) / 100 - 0.5, // -0.5 ~ +0.5
  speed: 0.75 + (i % 4) * 0.2,
  phase: i / 10,
  radius: 2.2 + (i % 3) * 1.1,
}));

/** 상태 톤 → 실린더/링 색 (2D 폴백·보조용) */
function toneCylinderColors(tone: CylinderDisplayTone, gasColor: string) {
  switch (tone) {
    case "UNUSED":
    case "WAITING":
    case "UNWIRED":
      return { fill: "#475569", emissive: "#1e293b", ring: "#334155", glow: 0.15 };
    case "MAINTENANCE":
    case "FAULT":
      return { fill: "#c084fc", emissive: "#9333ea", ring: "#a855f7", glow: 0.9 };
    case "REPLACE":
      return { fill: "#fb7185", emissive: "#be123c", ring: "#f43f5e", glow: 0.7 };
    case "WARN":
      return { fill: "#fbbf24", emissive: "#d97706", ring: "#f59e0b", glow: 0.85 };
    case "STANDBY":
      return { fill: "#475569", emissive: "#1e293b", ring: "#334155", glow: 0.15 };
    default:
      return { fill: gasColor, emissive: gasColor, ring: gasColor, glow: 0.7 };
  }
}

function draw2DFallbackCylinder(
  ctx: CanvasRenderingContext2D,
  inst: CylinderInstance,
  bt = 0
) {
  ctx.clearRect(0, 0, RENDER_W, RENDER_H);
  const cx = RENDER_W / 2;
  const bodyX = 28;
  const bodyW = RENDER_W - 56;
  const bodyTop = 88;
  const bodyBottom = 258;
  const bodyH = bodyBottom - bodyTop;
  // v2.30: 2D 폴백 수위는 0~100%로 클램프 (숫자 %만 100% 초과 표시)
  const pctRatio = Math.max(0.05, clampPercent(inst.pct) / 100);

  const fillColor = inst.isFault
    ? "#c084fc"
    : inst.tone === "UNWIRED"
    ? "#64748b"
    : !inst.isOpen
    ? inst.isEmptyStandby
      ? "#fb7185"
      : "#475569"
    : inst.isDanger
    ? "#fb7185"
    : inst.isWarn
    ? "#fbbf24"
    : inst.gasColor;

  const ringColor = inst.isFault
    ? "#a855f7"
    : inst.tone === "UNWIRED"
    ? "#334155"
    : !inst.isOpen
    ? inst.isEmptyStandby
      ? "#f43f5e"
      : "#334155"
    : inst.isDanger
    ? "#f43f5e"
    : inst.isWarn
    ? "#f59e0b"
    : "#10b981";

  // 바닥 상태 링
  ctx.save();
  ctx.strokeStyle = ringColor;
  ctx.lineWidth = 6;
  ctx.shadowColor = ringColor;
  ctx.shadowBlur = inst.isOpen ? 10 : 0;
  ctx.beginPath();
  ctx.ellipse(cx, 268, 52, 11, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.shadowBlur = 0;

  // 실린더 외피 (반투명 유리/스틸 + 입체 클리핑)
  ctx.beginPath();
  ctx.arc(cx, bodyTop, bodyW / 2, Math.PI, 0);
  ctx.lineTo(bodyX + bodyW, bodyBottom);
  ctx.lineTo(bodyX, bodyBottom);
  ctx.closePath();

  const outerGrad = ctx.createLinearGradient(bodyX, 0, bodyX + bodyW, 0);
  outerGrad.addColorStop(0, "rgba(255, 255, 255, 0.28)");
  outerGrad.addColorStop(0.25, "rgba(226, 232, 240, 0.14)");
  outerGrad.addColorStop(0.8, "rgba(15, 23, 42, 0.35)");
  outerGrad.addColorStop(1, "rgba(226, 232, 240, 0.22)");
  ctx.fillStyle = outerGrad;
  ctx.fill();

  // 내부 가스 잔량 (실린더 윤곽 안쪽에만 그려지도록 클리핑)
  ctx.save();
  ctx.clip();
  const fillH = Math.max(10, bodyH * pctRatio);
  const fillTopY = bodyBottom - fillH - 2;
  const fillGrad = ctx.createLinearGradient(bodyX, 0, bodyX + bodyW, 0);
  fillGrad.addColorStop(0, fillColor);
  fillGrad.addColorStop(0.35, fillColor);
  fillGrad.addColorStop(1, "rgba(15, 23, 42, 0.55)");
  ctx.globalAlpha = 0.88;
  ctx.fillStyle = fillGrad;
  ctx.fillRect(bodyX + 4, fillTopY, bodyW - 8, fillH + 4);
  ctx.globalAlpha = 1;

  // 공급중(OPEN)일 때 2D 뽀글이(상승 기포) 애니메이션 — 가스 목(돔 상단)까지 선명하게 상승
  if (inst.isOpen) {
    const domeR = bodyW / 2;
    const travelH = bodyH + domeR - 12; // bodyBottom - 8 -> bodyTop - domeR + 4 (가스 목 바로 아래)
    for (let i = 0; i < FALLBACK_BUBBLES.length; i++) {
      const b = FALLBACK_BUBBLES[i];
      const prog = (bt * b.speed + b.phase + inst.id * 0.13) % 1;
      const y = bodyBottom - 8 - prog * travelH;
      const converge =
        y < bodyTop
          ? Math.max(0.16, Math.sqrt(Math.max(0, 1 - Math.pow((bodyTop - y) / domeR, 2))))
          : 1;
      const x = cx + b.xNorm * (bodyW - 18) * converge;
      const fade = prog < 0.08 ? prog / 0.08 : prog > 0.88 ? (1 - prog) / 0.12 : 1;
      const alpha = fade * 0.95;
      const r = b.radius * (0.8 + 0.35 * Math.sin(prog * Math.PI));
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255, 255, 255, ${alpha.toFixed(3)})`;
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = `rgba(15, 23, 42, ${(alpha * 0.45).toFixed(3)})`;
      ctx.stroke();
    }
  }

  // 좌측 입체 광택 하이라이트 라인
  ctx.fillStyle = "rgba(255, 255, 255, 0.22)";
  ctx.fillRect(bodyX + 8, bodyTop - 24, 8, bodyH + 24);
  ctx.restore();

  // 실린더 외곽선
  ctx.strokeStyle = "rgba(226, 232, 240, 0.52)";
  ctx.lineWidth = 2;
  ctx.stroke();

  // 상단 밸브 스템 & 황동 넥
  ctx.fillStyle = "#94a3b8";
  ctx.fillRect(cx - 7, 46, 14, 14);
  ctx.fillStyle = "#facc15";
  ctx.fillRect(cx - 9, 36, 18, 12);

  // 상단 밸브 핸들 휠 (공급중 회전 연출)
  ctx.strokeStyle = inst.isOpen ? "#38bdf8" : "#64748b";
  ctx.lineWidth = 5;
  const wheelRx = inst.isOpen ? 10 + 8 * Math.abs(Math.cos(bt * 1.6 + inst.id)) : 18;
  ctx.beginPath();
  ctx.ellipse(cx, 28, wheelRx, 6, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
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
function isWebGLLost(e: SharedEngine): boolean {
  if (!e.renderer || !e.scene || !e.camera || e.contextLost) return true;
  try {
    const gl = e.renderer.getContext();
    return !gl || gl.isContextLost();
  } catch {
    return true;
  }
}

/** 기존 3D 렌더러·씬의 GPU 자원 정리 (이미 손실된 컨텍스트에서의 GL 오류 및 중복 dispose 방지) */
function disposeEngine3D(e: SharedEngine | null) {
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
      // 재생성 시 forceContextLoss()를 호출하면 Chromium이 2분 차단을 걸 수 있으므로 dispose()만 호출
      e.renderer?.dispose();
    } catch {
      // 이미 손실된 컨텍스트의 dispose 오류 무시
    }
  }
  e.renderer = null;
  e.scene = null;
  e.camera = null;
}

/** 3D 렌더러·씬을 새로 만든다. 등록된 실린더 인스턴스 목록은 그대로 이어받는다 */
function rebuildSharedEngine(): SharedEngine | null {
  const prev = engine;
  const savedInstances = prev?.instances ?? new Map<number, CylinderInstance>();
  const savedSpeed = prev?.speedMultiplier ?? globalBubbleSpeedMultiplier;
  const savedBubbleTime = prev?.bubbleTime ?? 0;
  const savedElapsedSec = prev?.elapsedSec ?? 0;

  disposeEngine3D(prev);
  lastBlankProbeAt = 0;

  const rebuilt = buildSharedEngine();
  if (!rebuilt) {
    totalBuildFailures += 1;
    consecutiveBuildFailures += 1;
    const fallback = create2DFallbackEngine();
    fallback.instances = savedInstances;
    fallback.speedMultiplier = savedSpeed;
    fallback.bubbleTime = savedBubbleTime;
    fallback.elapsedSec = savedElapsedSec;
    engine = fallback;
    return null;
  }
  rebuilt.instances = savedInstances;
  rebuilt.speedMultiplier = savedSpeed;
  rebuilt.bubbleTime = savedBubbleTime;
  rebuilt.elapsedSec = savedElapsedSec;
  engine = rebuilt;
  return rebuilt;
}

/** 새로 만든 3D가 실제로 화면에 그려지는지 1프레임 검증 */
function verify3DFrame(e: SharedEngine | null): boolean {
  if (!e || !e.renderer || !e.scene || !e.camera) return false;
  try {
    const gl = e.renderer.getContext();
    if (!gl || gl.isContextLost()) return false;
    e.renderer.render(e.scene, e.camera);
    const sctx = ensureScratch(RENDER_W, RENDER_H);
    if (!sctx) return true; // 검사용 캔버스를 만들 수 없으면 정상으로 간주
    sctx.clearRect(0, 0, RENDER_W, RENDER_H);
    sctx.drawImage(e.renderer.domElement, 0, 0, RENDER_W, RENDER_H);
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
  if (ok) {
    consecutiveBuildFailures = 0;
    lastBuildBlocked = false;
  }
  const outcome = { ok, blocked: !ok && lastBuildBlocked };
  if (wasFallback) guard.onRetryResult(now, outcome);
  else guard.onRebuildResult(now, outcome);
}

function drawFallbackCylinders(e: SharedEngine | null, bt: number) {
  if (!e) return;
  e.instances.forEach((inst) => {
    const ctx = inst.canvas.getContext("2d");
    if (ctx) draw2DFallbackCylinder(ctx, inst, bt);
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
    buildFailures: totalBuildFailures,
    totalBuildFailures,
    consecutiveBuildFailures,
  };
}

/** 현장 미니PC에서 3D/2D 상태를 바로 확인할 수 있는 진단용 핸들 (읽기 전용 + 수동 복구 시험) */
function exposeDebugHandle() {
  if (debugExposed || typeof window === "undefined") return;
  debugExposed = true;
  (window as unknown as Record<string, unknown>).__acsc3dCylinder = {
    status: () => getDebugStatus(),
    rebuild: () => {
      guard.markNextSource("manual_test");
      attempt3DRestore(performance.now());
      return getDebugStatus();
    },
    /** Chromium 2분 차단을 유발하지 않고 3.5초 대기→2D 폴백→5초 복귀 워치독만 빠르게 검증 */
    simulateLoss: () => {
      const now = performance.now();
      guard.markNextSource("manual_test");
      if (engine) {
        disposeEngine3D(engine);
        engine.contextLost = true;
        engine.contextLostAt = now;
      }
      guard.observe(now, { blank: true, lost: true });
      return getDebugStatus();
    },
    /** 실제 브라우저 WebGL 컨텍스트 손실 유발 (주의: Chromium 정책으로 약 2분간 WebGL 생성 차단됨) */
    loseContext: () => {
      const now = performance.now();
      guard.markNextSource("manual_test");
      try {
        console.info(
          "[3D-Cylinder-Watchdog] [테스트] forceContextLoss() 호출 — Chromium 정책으로 약 120초간 WebGL 생성이 차단될 수 있습니다. 빠른 워치독 검증은 __acsc3dCylinder.simulateLoss()를 사용하세요."
        );
        const gl = engine?.renderer?.getContext();
        if (gl && !gl.isContextLost()) {
          engine?.renderer?.forceContextLoss();
        }
        if (engine) {
          engine.contextLost = true;
          engine.contextLostAt = now;
        }
        guard.observe(now, { blank: true, lost: true });
      } catch {
        // 컨텍스트 손실 시뮬레이션 실패는 무시
      }
      return getDebugStatus();
    },
    logs: () => watchdogLogger.loadLogs().slice().reverse(),
    clearLogs: () => watchdogLogger.clearLogs(),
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

  // 30fps 페이스로 렌더링해 22개 3D 실린더를 4K 환경에서도 매우 부드럽고 가볍게 유지
  if (e.frameCount % 2 !== 0) return;
  if (e.instances.size === 0) return;

  const dt = e.lastTickMs === 0 ? 0 : Math.max(0, Math.min(0.1, (now - e.lastTickMs) / 1000));
  e.lastTickMs = now;
  e.elapsedSec += dt;
  const t = e.elapsedSec;
  e.bubbleTime += dt * e.speedMultiplier;
  const bt = e.bubbleTime;

  try {
    // 2D 폴백 상태 — 2D 실린더로 실시간 표시하면서 5초→10·20·30초 간격으로 3D 복귀를 재시도
    if (guard.mode === "2d") {
      drawFallbackCylinders(e, bt);
      if (guard.shouldRetry3D(now)) attempt3DRestore(now);
      return;
    }

    // 컨텍스트 손실 — 복구를 기다리는 동안 직전 화면을 그대로 유지한다(빈 화면 깜박임 방지)
    if (isWebGLLost(e)) {
      const directive = guard.observe(now, { blank: true, lost: true });
      if (directive === "rebuild") attempt3DRestore(now);
      return;
    }

    const { renderer, scene, camera, fillMesh, fillMat, wheelMesh, wheelMat, ringMat } = e;
    if (!renderer || !scene || !camera || !fillMesh || !fillMat || !wheelMesh || !wheelMat || !ringMat) {
      return;
    }

    // 정상 운전 중에는 1초에 1회만 빈 화면 검사(GPU→CPU readback 1/30 경감), 의심 중에는 250ms 간격으로 재확인
    const probeInterval = guard.blankChecks > 0 ? BLANK_CONFIRM_INTERVAL_MS : BLANK_PROBE_INTERVAL_MS;
    const shouldProbeThisTick = now - lastBlankProbeAt >= probeInterval;
    let probed = false;
    let verdict: GuardDirective = "draw";

    for (const inst of e.instances.values()) {
      const ctx = inst.canvas.getContext("2d");
      if (!ctx) continue;

      // v2.30: 3D 실린더 수위는 0~100%로 클램프 (과충전 105% 등에도 화면이 넘치지 않음)
      const pctRatio = Math.max(0.05, clampPercent(inst.pct) / 100);
      fillMesh.scale.y = pctRatio;
      fillMesh.position.y = 0.18 + (1.7 * pctRatio) / 2;

      if (inst.isFault) {
        fillMat.color.set("#c084fc");
        fillMat.emissive.set("#9333ea");
        fillMat.emissiveIntensity = 0.8 + 0.4 * Math.sin(t * 6);
        ringMat.color.set("#a855f7");
        ringMat.emissive.set("#a855f7");
        ringMat.emissiveIntensity = 1.4;
      } else if (!inst.isOpen) {
        const col = inst.isEmptyStandby ? "#fb7185" : "#475569";
        const em = inst.isEmptyStandby ? "#be123c" : "#1e293b";
        fillMat.color.set(col);
        fillMat.emissive.set(em);
        fillMat.emissiveIntensity = inst.isEmptyStandby ? 0.55 : 0.15;
        ringMat.color.set(inst.isEmptyStandby ? "#f43f5e" : "#334155");
        ringMat.emissive.set(inst.isEmptyStandby ? "#f43f5e" : "#0f172a");
        ringMat.emissiveIntensity = inst.isEmptyStandby ? 1.0 : 0.05;
      } else if (inst.isDanger) {
        fillMat.color.set("#fb7185");
        fillMat.emissive.set("#e11d48");
        fillMat.emissiveIntensity = 0.85 + 0.5 * Math.abs(Math.sin(t * 7));
        ringMat.color.set("#f43f5e");
        ringMat.emissive.set("#f43f5e");
        ringMat.emissiveIntensity = 1.8;
      } else if (inst.isWarn) {
        fillMat.color.set("#fbbf24");
        fillMat.emissive.set("#d97706");
        fillMat.emissiveIntensity = 0.85;
        ringMat.color.set("#f59e0b");
        ringMat.emissive.set("#f59e0b");
        ringMat.emissiveIntensity = 1.4;
      } else {
        fillMat.color.set(inst.gasColor);
        fillMat.emissive.set(inst.gasColor);
        fillMat.emissiveIntensity = 0.78 + 0.18 * Math.sin(t * 3 + inst.id);
        ringMat.color.set("#10b981");
        ringMat.emissive.set("#10b981");
        ringMat.emissiveIntensity = 1.4 + 0.5 * Math.sin(t * 4 + inst.id);
      }

      // 밸브 핸들 휠: 공급중일 때 밝은 네온 + 미세 회전
      if (inst.isOpen) {
        wheelMat.color.set("#38bdf8");
        wheelMat.emissive.set("#0ea5e9");
        wheelMat.emissiveIntensity = 0.9;
        wheelMesh.rotation.z = bt * 1.6 + inst.id;
      } else {
        wheelMat.color.set("#64748b");
        wheelMat.emissive.set("#0f172a");
        wheelMat.emissiveIntensity = 0.1;
        wheelMesh.rotation.z = 0;
      }

      // 공급중일 때만 실린더 내부에서 가스 목(y=2.45)까지 돔 곡면을 따라 상승
      const domeBaseY = 1.92;
      const domeR = 0.56;
      e.particles.forEach((p, idx) => {
        if (!inst.isOpen) {
          p.visible = false;
          return;
        }
        p.visible = true;
        const cfg = e.particleOffsets[idx];
        const prog = (bt * cfg.speed + cfg.phase + inst.id * 0.13) % 1;
        // 아래(0.25)에서 시작해 가스 목(2.45)까지 상승하며 돔 곡면을 따라 중앙으로 수렴
        const y = 0.25 + prog * 2.20;
        const converge =
          y > domeBaseY
            ? Math.max(0.16, Math.sqrt(Math.max(0, 1 - Math.pow((y - domeBaseY) / domeR, 2))))
            : 1;
        p.position.set(cfg.x * converge, y, cfg.z * converge);
        const scale = 0.78 + 0.42 * Math.sin(prog * Math.PI);
        p.scale.setScalar(scale);
        const fade = prog < 0.08 ? prog / 0.08 : prog > 0.88 ? (1 - prog) / 0.12 : 1;
        (p.material as THREE.MeshBasicMaterial).color.set("#ffffff");
        (p.material as THREE.MeshBasicMaterial).opacity = fade * 0.95;
      });

      renderer.render(scene, camera);

      // 빈 화면 검사 주기이거나 직전 검사에서 블랭크 의심 중일 때만 오프스크린 readback 검사 수행
      if (!probed && (shouldProbeThisTick || guard.blankChecks > 0)) {
        probed = true;
        const sctx = ensureScratch(RENDER_W, RENDER_H);
        if (sctx) {
          sctx.clearRect(0, 0, RENDER_W, RENDER_H);
          sctx.drawImage(renderer.domElement, 0, 0, RENDER_W, RENDER_H);
          if (shouldProbeThisTick) {
            lastBlankProbeAt = now;
            verdict = guard.observe(now, {
              blank: isCanvasBlank(scratchCanvas, ensurePreview()),
              lost: false,
            });
          } else {
            verdict = "hold";
          }
          if (verdict !== "draw") continue; // hold / rebuild / fallback — 직전 화면 유지
          ctx.clearRect(0, 0, RENDER_W, RENDER_H);
          ctx.drawImage(sctx.canvas, 0, 0, RENDER_W, RENDER_H);
          continue;
        }
      }

      if (verdict !== "draw") continue; // hold / rebuild / fallback — 직전 화면 유지

      ctx.clearRect(0, 0, RENDER_W, RENDER_H);
      ctx.drawImage(renderer.domElement, 0, 0, RENDER_W, RENDER_H);
    }

    if (verdict === "rebuild") attempt3DRestore(now);
    else if (verdict === "fallback") drawFallbackCylinders(engine, bt);
  } catch {
    // 렌더 도중 예외 1회로 폴백을 확정하지 않고 복구 판정기에 맡긴다 (3회 연속이면 3D 재생성)
    guard.observe(now, { blank: true, lost: false });
  }
}

interface ThreeCylinderCanvasProps {
  ch: ChannelData;
  gasColor: string;
  depletionAlarmMode?: DepletionAlarmMode;
  /** 압력 단위 토글 (대기중 실린더 % 캡슐 아래 현재 압력 표시용, v2.29) */
  unit?: PressureUnit;
  containerClassName?: string;
  badgeClassName?: string;
}

export default function ThreeCylinderCanvas({
  ch,
  gasColor,
  depletionAlarmMode = "STANDALONE",
  unit = 1,
  containerClassName = "h-[clamp(76px,15.5vh,270px)] w-auto",
  badgeClassName = "px-1.5 py-0.5 text-[clamp(0.68rem,0.8vw,1.35rem)]",
}: ThreeCylinderCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  // 잔량 %는 상단 공급압력 %와 같은 단순 압력비(getPressurePercent) 기준 (미연결은 0%)
  const display = getCylinderDisplayState(ch, depletionAlarmMode);
  const pct =
    ch.pressureUnavailable || ch.isUnwiredSensor ? 0 : getPressurePercent(ch.pressureBar, ch.maxBar);
  // v2.29: 대기중 실린더는 % 캡슐 아래에 현재 압력을 한 줄 더 표시 (공급중·점검·미사용·고장·미연결은 null)
  const standbyPressureText = getStandbyPressureBadgeText(ch, depletionAlarmMode, unit);
  // v2.30: 배지 순서 — 대기중이면 윗줄 현재 압력 · 아래줄 {pct}%, 그 외 한 줄. 과충전/센서한계 빨간 경고 태그
  const badgeLayout = getCylinderBadgeLayout(ch, depletionAlarmMode, unit, `${pct}%`);
  const pressureAlertLabel = badgeLayout.alertLabel;

  const latestPayloadRef = useRef<Omit<CylinderInstance, "id" | "canvas">>({
    pct,
    gasColor,
    isOpen: display.isOpen,
    isDanger: ch.status === "DANGER",
    isFault: ch.status === "SENSOR_FAULT",
    isWarn: ch.status === "WARN",
    isEmptyStandby: display.tone === "REPLACE",
    standalone: depletionAlarmMode === "STANDALONE",
    tone: display.tone,
  });
  latestPayloadRef.current = {
    pct,
    gasColor,
    // 단독 모드에서는 밸브 정보를 쓰지 않으므로 공급 모션(휠 회전·기포)도 표시하지 않습니다.
    isOpen: display.isOpen,
    isDanger: ch.status === "DANGER",
    isFault: ch.status === "SENSOR_FAULT",
    isWarn: ch.status === "WARN",
    isEmptyStandby: display.tone === "REPLACE",
    standalone: depletionAlarmMode === "STANDALONE",
    tone: display.tone,
  };

  // 1) 마운트/언마운트 전용 — 실제 메뉴 이탈/복귀 시에만 등록·해제
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const eng = getOrCreateSharedEngine();
    const inst: CylinderInstance = {
      id: ch.id,
      canvas,
      ...latestPayloadRef.current,
    };

    if (!eng) {
      // WebGL 초기화 자체가 실패한 저사양 환경에서도 2D 실린더 즉시 표시
      const ctx = canvas.getContext("2d");
      if (ctx) draw2DFallbackCylinder(ctx, inst);
      return;
    }

    const prevSize = eng.instances.size;
    eng.instances.set(ch.id, inst);

    // 메뉴를 나갔다가 돌아오면(0 → 1+) 이전 폴백 타이머를 기다리지 않고 즉시 3D 복귀를 시도한다
    if (prevSize === 0 && eng.instances.size > 0 && guard.mode === "2d") {
      guard.onWake(performance.now());
    }

    startRenderLoop();

    return () => {
      const cur = engine ?? eng;
      cur.instances.delete(ch.id);
      if (cur.instances.size === 0) stopRenderLoop();
    };
  }, [ch.id]);

  // 2) 압력·상태 값 갱신 전용 — 등록 목록을 지우지 않고 제자리 갱신
  useEffect(() => {
    const existing = engine?.instances.get(ch.id);
    if (!existing) return;
    Object.assign(existing, latestPayloadRef.current);
  }, [
    ch.id,
    ch.valveState,
    ch.status,
    ch.pressureBar,
    ch.dangerBar,
    ch.plcEmptyAlarm,
    depletionAlarmMode,
    pct,
    gasColor,
    display.isOpen,
    display.tone,
  ]);

  return (
    <div
      className={`relative aspect-[60/128] flex items-center justify-center shrink-0 ${containerClassName}`}
    >
      <canvas
        ref={canvasRef}
        width={RENDER_W}
        height={RENDER_H}
        className="h-full w-full drop-shadow-[0_8px_14px_rgba(0,0,0,0.75)]"
      />
      {/* v2.30: 과충전(>105%)·센서한계(>=sensorMaxBar) 빨간 경고 태그 — % 캡슐·실린더 그래픽과 겹치지 않게 위쪽에 분리 표시 */}
      {pressureAlertLabel && (
        <span className="pointer-events-none absolute top-[36%] left-1/2 z-10 -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded-md border border-rose-200/90 bg-red-600/95 px-1.5 py-0.5 text-[clamp(0.55rem,0.66vw,1.05rem)] font-black leading-none text-white shadow-[0_0_10px_rgba(220,38,38,0.75)] animate-pulse">
          {pressureAlertLabel}
        </span>
      )}
      {/* 고시인성 2D 잔량 % 캡슐 뱃지 (4K에서도 100% 선명) — v2.29: 대기중 실린더는 압력 한 줄 추가 → v2.30: 위줄 현재 압력 · 아래줄 {pct}% 로 순서 변경 */}
      <span
        className={`pointer-events-none absolute top-[54%] left-1/2 -translate-x-1/2 -translate-y-1/2 flex flex-col items-center justify-center whitespace-nowrap rounded-md border ${
          pressureAlertLabel ? "border-rose-300/90 bg-rose-950/90" : "border-white/30 bg-slate-950/80"
        } font-mono font-black text-white shadow ${badgeClassName}`}
      >
        {standbyPressureText ? (
          <>
            <span
              className={`text-[0.86em] leading-none ${pressureAlertLabel ? "text-rose-100" : "text-white"}`}
            >
              {standbyPressureText}
            </span>
            <span
              className={`mt-[2px] text-[0.66em] font-bold leading-none tracking-tight ${
                pressureAlertLabel ? "text-rose-300" : "text-cyan-200"
              }`}
            >
              {pct}%
            </span>
          </>
        ) : (
          <span className={`leading-none ${pressureAlertLabel ? "text-rose-100" : "text-white"}`}>
            {pct}%
          </span>
        )}
      </span>
    </div>
  );
}
