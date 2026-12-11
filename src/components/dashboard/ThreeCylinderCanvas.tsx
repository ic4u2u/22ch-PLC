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
  DepletionAlarmMode,
  getGasPhysicsMeta,
  isChannelDepleted,
} from "./types";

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
  rafId: number | null;
  frameCount: number;
  clock: THREE.Clock;
  bubbleTime: number;
  lastElapsed: number;
  speedMultiplier: number;
  contextLost: boolean;
  contextLostAt: number;
  force2DFallback: boolean;
  blankFrameCount: number;
}

const RENDER_W = 140;
const RENDER_H = 298;

let engine: SharedEngine | null = null;
let globalBubbleSpeedMultiplier = 1.0;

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
    rafId: null,
    frameCount: 0,
    clock: new THREE.Clock(),
    bubbleTime: 0,
    lastElapsed: 0,
    speedMultiplier: globalBubbleSpeedMultiplier,
    contextLost: false,
    contextLostAt: 0,
    force2DFallback: true,
    blankFrameCount: 0,
  };
}

function getOrCreateSharedEngine(): SharedEngine | null {
  if (typeof window === "undefined") return null;
  if (engine) return engine;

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

    // 공급중 가스 상승 입자 (10개)
    const particles: THREE.Mesh[] = [];
    const particleOffsets: { x: number; z: number; speed: number; phase: number }[] = [];
    const pGeo = new THREE.SphereGeometry(0.055, 8, 8);
    for (let i = 0; i < 10; i++) {
      const pMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.9,
      });
      const pMesh = new THREE.Mesh(pGeo, pMat);
      scene.add(pMesh);
      particles.push(pMesh);
      const angle = (i / 10) * Math.PI * 2;
      const radius = 0.14 + (i % 3) * 0.1;
      particleOffsets.push({
        x: Math.cos(angle) * radius,
        z: Math.sin(angle) * radius,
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
      rafId: null,
      frameCount: 0,
      clock: new THREE.Clock(),
      bubbleTime: 0,
      lastElapsed: 0,
      speedMultiplier: globalBubbleSpeedMultiplier,
      contextLost: false,
      contextLostAt: 0,
      force2DFallback: false,
      blankFrameCount: 0,
    };

    const glCanvas = renderer.domElement;
    glCanvas.addEventListener("webglcontextlost", (e) => {
      e.preventDefault();
      newEngine.contextLost = true;
      newEngine.contextLostAt = Date.now();
    });
    glCanvas.addEventListener("webglcontextrestored", () => {
      newEngine.contextLost = false;
      newEngine.contextLostAt = 0;
      newEngine.force2DFallback = false;
      newEngine.blankFrameCount = 0;
    });

    engine = newEngine;
    return engine;
  } catch {
    engine = create2DFallbackEngine();
    return engine;
  }
}

const FALLBACK_BUBBLES = Array.from({ length: 10 }, (_, i) => ({
  xNorm: ((i * 37) % 100) / 100 - 0.5, // -0.5 ~ +0.5
  speed: 0.75 + (i % 4) * 0.2,
  phase: i / 10,
  radius: 2.2 + (i % 3) * 1.1,
}));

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
  const pctRatio = Math.max(0.05, Math.min(1, inst.pct / 100));

  const fillColor = inst.isFault
    ? "#c084fc"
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

  // 공급중(OPEN)일 때 2D 뽀글이(상승 기포) 애니메이션
  if (inst.isOpen) {
    for (let i = 0; i < FALLBACK_BUBBLES.length; i++) {
      const b = FALLBACK_BUBBLES[i];
      const prog = (bt * b.speed + b.phase + inst.id * 0.13) % 1;
      const y = bodyBottom - 8 - prog * (bodyH + 34);
      const converge = prog > 0.7 ? 1 - (prog - 0.7) / 0.3 : 1;
      const x = cx + b.xNorm * (bodyW - 20) * converge;
      const alpha = Math.sin(prog * Math.PI) * 0.92;
      const r = b.radius * (0.7 + 0.45 * Math.sin(prog * Math.PI));
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255, 255, 255, ${alpha.toFixed(3)})`;
      ctx.fill();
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

function recoverEngineIfLost(): SharedEngine | null {
  if (!engine) return getOrCreateSharedEngine();
  if (!engine.renderer || engine.force2DFallback) return engine;

  const gl = engine.renderer.getContext?.();
  const isLost = engine.contextLost || (gl ? gl.isContextLost() : false);
  if (!isLost) return engine;

  // 컨텍스트 손실 후 2.5초 이상 복구되지 않으면 새 WebGLRenderer로 강제 재구축
  if (engine.contextLostAt === 0) {
    engine.contextLostAt = Date.now();
  }
  if (Date.now() - engine.contextLostAt < 2500) {
    return engine;
  }

  const savedInstances = engine.instances;
  try {
    if (engine.rafId !== null) {
      cancelAnimationFrame(engine.rafId);
      engine.rafId = null;
    }
    engine.renderer.dispose();
  } catch {
    // 이미 손실된 컨텍스트 dispose 오류 무시
  }
  engine = null;
  const rebuilt = getOrCreateSharedEngine();
  if (rebuilt) {
    for (const [id, inst] of savedInstances.entries()) {
      rebuilt.instances.set(id, inst);
    }
  }
  return rebuilt;
}

function renderSharedLoop() {
  const activeEngine = recoverEngineIfLost();
  if (!activeEngine) return;

  try {
    activeEngine.frameCount += 1;

    // 30fps 페이스로 렌더링해 22개 3D 실린더를 4K 환경에서도 매우 부드럽고 가볍게 유지
    if (activeEngine.frameCount % 2 === 0 && activeEngine.instances.size > 0) {
      const t = activeEngine.clock.getElapsedTime();
      const dt = Math.max(0, Math.min(0.1, t - activeEngine.lastElapsed));
      activeEngine.lastElapsed = t;
      activeEngine.bubbleTime += dt * activeEngine.speedMultiplier;
      const bt = activeEngine.bubbleTime;

      const gl = activeEngine.renderer?.getContext?.();
      const isLost =
        !activeEngine.renderer ||
        !activeEngine.scene ||
        !activeEngine.camera ||
        !activeEngine.fillMesh ||
        !activeEngine.fillMat ||
        !activeEngine.wheelMesh ||
        !activeEngine.wheelMat ||
        !activeEngine.ringMat ||
        activeEngine.force2DFallback ||
        activeEngine.contextLost ||
        (gl ? gl.isContextLost() : false);

      if (isLost) {
        for (const inst of activeEngine.instances.values()) {
          const ctx = inst.canvas.getContext("2d");
          if (ctx) draw2DFallbackCylinder(ctx, inst, bt);
        }
        return;
      }

      let checkedFirstFrame = false;

      for (const inst of activeEngine.instances.values()) {
        const ctx = inst.canvas.getContext("2d");
        if (!ctx) continue;

        const pctRatio = Math.max(0.05, Math.min(1, inst.pct / 100));
        activeEngine.fillMesh!.scale.y = pctRatio;
        activeEngine.fillMesh!.position.y = 0.18 + (1.7 * pctRatio) / 2;

        if (inst.isFault) {
          activeEngine.fillMat!.color.set("#c084fc");
          activeEngine.fillMat!.emissive.set("#9333ea");
          activeEngine.fillMat!.emissiveIntensity = 0.8 + 0.4 * Math.sin(t * 6);
          activeEngine.ringMat!.color.set("#a855f7");
          activeEngine.ringMat!.emissive.set("#a855f7");
          activeEngine.ringMat!.emissiveIntensity = 1.4;
        } else if (!inst.isOpen) {
          const col = inst.isEmptyStandby ? "#fb7185" : "#475569";
          const em = inst.isEmptyStandby ? "#be123c" : "#1e293b";
          activeEngine.fillMat!.color.set(col);
          activeEngine.fillMat!.emissive.set(em);
          activeEngine.fillMat!.emissiveIntensity = inst.isEmptyStandby ? 0.55 : 0.15;
          activeEngine.ringMat!.color.set(inst.isEmptyStandby ? "#f43f5e" : "#334155");
          activeEngine.ringMat!.emissive.set(inst.isEmptyStandby ? "#f43f5e" : "#0f172a");
          activeEngine.ringMat!.emissiveIntensity = inst.isEmptyStandby ? 1.0 : 0.05;
        } else if (inst.isDanger) {
          activeEngine.fillMat!.color.set("#fb7185");
          activeEngine.fillMat!.emissive.set("#e11d48");
          activeEngine.fillMat!.emissiveIntensity = 0.85 + 0.5 * Math.abs(Math.sin(t * 7));
          activeEngine.ringMat!.color.set("#f43f5e");
          activeEngine.ringMat!.emissive.set("#f43f5e");
          activeEngine.ringMat!.emissiveIntensity = 1.8;
        } else if (inst.isWarn) {
          activeEngine.fillMat!.color.set("#fbbf24");
          activeEngine.fillMat!.emissive.set("#d97706");
          activeEngine.fillMat!.emissiveIntensity = 0.85;
          activeEngine.ringMat!.color.set("#f59e0b");
          activeEngine.ringMat!.emissive.set("#f59e0b");
          activeEngine.ringMat!.emissiveIntensity = 1.4;
        } else {
          activeEngine.fillMat!.color.set(inst.gasColor);
          activeEngine.fillMat!.emissive.set(inst.gasColor);
          activeEngine.fillMat!.emissiveIntensity = 0.78 + 0.18 * Math.sin(t * 3 + inst.id);
          activeEngine.ringMat!.color.set("#10b981");
          activeEngine.ringMat!.emissive.set("#10b981");
          activeEngine.ringMat!.emissiveIntensity = 1.4 + 0.5 * Math.sin(t * 4 + inst.id);
        }

        // 밸브 핸들 휠: 공급중일 때 밝은 네온 + 미세 회전
        if (inst.isOpen) {
          activeEngine.wheelMat!.color.set("#38bdf8");
          activeEngine.wheelMat!.emissive.set("#0ea5e9");
          activeEngine.wheelMat!.emissiveIntensity = 0.9;
          activeEngine.wheelMesh!.rotation.z = bt * 1.6 + inst.id;
        } else {
          activeEngine.wheelMat!.color.set("#64748b");
          activeEngine.wheelMat!.emissive.set("#0f172a");
          activeEngine.wheelMat!.emissiveIntensity = 0.1;
          activeEngine.wheelMesh!.rotation.z = 0;
        }

        // 공급중일 때만 실린더 내부에서 밸브 출구로 실제 가스가 솟구쳐 올라가는 입자 애니메이션
        activeEngine.particles.forEach((p, idx) => {
          if (!inst.isOpen) {
            p.visible = false;
            return;
          }
          p.visible = true;
          const cfg = activeEngine.particleOffsets[idx];
          const prog = (bt * cfg.speed + cfg.phase + inst.id * 0.13) % 1;
          // 아래(0.25)에서 시작해 밸브 출구(2.85)까지 상승하며 중앙으로 수렴
          const y = 0.25 + prog * 2.55;
          const converge = prog > 0.7 ? 1 - (prog - 0.7) / 0.3 : 1;
          p.position.set(cfg.x * converge, y, cfg.z * converge);
          const scale = 0.65 + 0.5 * Math.sin(prog * Math.PI);
          p.scale.setScalar(scale);
          (p.material as THREE.MeshBasicMaterial).color.set("#ffffff");
          (p.material as THREE.MeshBasicMaterial).opacity = Math.sin(prog * Math.PI) * 0.92;
        });

        activeEngine.renderer!.render(activeEngine.scene!, activeEngine.camera!);
        ctx.clearRect(0, 0, RENDER_W, RENDER_H);
        ctx.drawImage(activeEngine.renderer!.domElement, 0, 0, RENDER_W, RENDER_H);

        // 장시간 구동·절전 복귀 후 WebGL이 투명 픽셀만 출력하는 드라이버/GPU 버그 상시 감지 (매 30프레임마다 점검)
        if (!checkedFirstFrame && activeEngine.frameCount % 30 === 0) {
          checkedFirstFrame = true;
          try {
            const alpha = ctx.getImageData(
              Math.floor(RENDER_W / 2),
              Math.floor(RENDER_H * 0.55),
              1,
              1
            ).data[3];
            if (alpha === 0) {
              activeEngine.blankFrameCount += 1;
              if (activeEngine.blankFrameCount >= 3) {
                activeEngine.force2DFallback = true;
                draw2DFallbackCylinder(ctx, inst, bt);
              }
            } else {
              activeEngine.blankFrameCount = 0;
            }
          } catch {
            // getImageData 보안/컨텍스트 예외 시 무시
          }
        }
      }
    }
  } catch {
    if (engine) {
      engine.force2DFallback = true;
    }
  } finally {
    if (engine && engine.instances.size > 0) {
      engine.rafId = requestAnimationFrame(renderSharedLoop);
    } else if (engine) {
      engine.rafId = null;
    }
  }
}

interface ThreeCylinderCanvasProps {
  ch: ChannelData;
  gasColor: string;
  depletionAlarmMode?: DepletionAlarmMode;
  containerClassName?: string;
  badgeClassName?: string;
}

export default function ThreeCylinderCanvas({
  ch,
  gasColor,
  depletionAlarmMode = "STANDALONE",
  containerClassName = "h-[clamp(76px,15.5vh,270px)] w-auto",
  badgeClassName = "px-1.5 py-0.5 text-[clamp(0.68rem,0.8vw,1.35rem)]",
}: ThreeCylinderCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const phys = getGasPhysicsMeta(ch.gasCode, ch.pressureBar, ch.maxBar);
  const pct = phys.realMassPct;

  useEffect(() => {
    const canvas = canvasRef.current;
    const eng = getOrCreateSharedEngine();
    if (!canvas) return;

    const inst: CylinderInstance = {
      id: ch.id,
      canvas,
      pct,
      gasColor,
      isOpen: ch.valveState === 0,
      isDanger: ch.status === "DANGER",
      isFault: ch.status === "SENSOR_FAULT",
      isWarn: ch.status === "WARN",
      isEmptyStandby: ch.valveState === 1 && isChannelDepleted(ch, depletionAlarmMode),
    };

    if (!eng) {
      // WebGL 초기화 자체가 실패한 저사양 환경에서도 2D 실린더 즉시 표시
      const ctx = canvas.getContext("2d");
      if (ctx) draw2DFallbackCylinder(ctx, inst);
      return;
    }

    eng.instances.set(ch.id, inst);
    if (eng.rafId === null) {
      eng.rafId = requestAnimationFrame(renderSharedLoop);
    }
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
  ]);

  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        const eng = recoverEngineIfLost();
        if (eng && eng.rafId === null && eng.instances.size > 0) {
          eng.rafId = requestAnimationFrame(renderSharedLoop);
        }
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
      if (!engine) return;
      engine.instances.delete(ch.id);
      if (engine.instances.size === 0 && engine.rafId !== null) {
        cancelAnimationFrame(engine.rafId);
        engine.rafId = null;
      }
    };
  }, [ch.id]);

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
      {/* 고시인성 2D 잔량 % 캡슐 뱃지 (4K에서도 100% 선명) */}
      <span
        className={`pointer-events-none absolute top-[54%] left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-md border border-white/30 bg-slate-950/80 font-mono font-black text-white shadow ${badgeClassName}`}
      >
        {pct}%
      </span>
    </div>
  );
}
