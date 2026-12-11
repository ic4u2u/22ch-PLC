"use client";

/**
 * 파일명: src/components/dashboard/ThreeBankAssemblyCanvas.tsx
 * 역할: 단일 공유 Three.js WebGLRenderer 기반 3D 통합 가스 공급 유닛
 *  - 상단 자동절체 레귤레이터(좌·우 압력 게이지 바늘 + 중앙 공급방향 셀렉터 다이얼)
 *  - 실린더 A/B 밸브 ↔ 레귤레이터 ↔ 상단 공정 출구를 잇는 3D 스테인리스 배관(TubeGeometry)
 *  - 실제 공급중인 쪽(A 또는 B)의 배관·출구를 따라 흐르는 가스 유체 펄스 애니메이션
 *  - 47L 고압가스 실린더 A/B (잔량 코어 + 상승 기포 + 회전 밸브 + 2D 고시인성 %/A·B 오버레이)
 */

import React, { useEffect, useRef } from "react";
import * as THREE from "three";
import {
  ChannelData,
  DepletionAlarmMode,
  getGasPhysicsMeta,
  isChannelDepleted,
} from "./types";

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
  dialPivot: THREE.Group | null;
  dialMat: THREE.MeshStandardMaterial | null;
  flowBeadsA: THREE.Mesh[];
  flowBeadsB: THREE.Mesh[];
  flowBeadsOut: THREE.Mesh[];
  curveA: THREE.CatmullRomCurve3 | null;
  curveB: THREE.CatmullRomCurve3 | null;
  curveOut: THREE.CatmullRomCurve3 | null;
  instances: Map<number, BankAssemblyInstance>;
  rafId: number | null;
  frameCount: number;
  clock: THREE.Clock;
  animTime: number;
  lastElapsed: number;
  contextLost: boolean;
  contextLostAt: number;
  force2DFallback: boolean;
  blankFrameCount: number;
}

const RENDER_W = 280;
const RENDER_H = 260;

let engine: SharedAssemblyEngine | null = null;
let instanceSeq = 1;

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
    dialPivot: null,
    dialMat: null,
    flowBeadsA: [],
    flowBeadsB: [],
    flowBeadsOut: [],
    curveA: null,
    curveB: null,
    curveOut: null,
    instances: new Map(),
    rafId: null,
    frameCount: 0,
    clock: new THREE.Clock(),
    animTime: 0,
    lastElapsed: 0,
    contextLost: false,
    contextLostAt: 0,
    force2DFallback: true,
    blankFrameCount: 0,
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
    new THREE.CylinderGeometry(0.46, 0.46, 1.48, 28, 1, false),
    outerMat
  );
  bodyMesh.position.y = 0.86;
  group.add(bodyMesh);

  const domeMesh = new THREE.Mesh(
    new THREE.SphereGeometry(0.46, 28, 16, 0, Math.PI * 2, 0, Math.PI / 2),
    outerMat
  );
  domeMesh.position.y = 1.6;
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
    new THREE.CylinderGeometry(0.39, 0.39, 1.0, 24),
    fillMat
  );
  fillMesh.position.y = 0.63;
  group.add(fillMesh);

  // 하단 바닥 링
  const ringMat = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    emissive: 0x38bdf8,
    emissiveIntensity: 0.65,
    roughness: 0.3,
    metalness: 0.5,
  });
  const ringMesh = new THREE.Mesh(
    new THREE.TorusGeometry(0.5, 0.045, 12, 32),
    ringMat
  );
  ringMesh.rotation.x = Math.PI / 2;
  ringMesh.position.y = 0.11;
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
  neckMesh.position.y = 2.09;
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
  valveStem.position.y = 2.24;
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
  wheelMesh.position.y = 2.34;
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
      speed: 0.75 + (i % 3) * 0.35,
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

function getOrCreateSharedEngine(): SharedAssemblyEngine | null {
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
    const camera = new THREE.PerspectiveCamera(31, RENDER_W / RENDER_H, 0.1, 35);
    camera.position.set(0, 2.02, 7.25);
    camera.lookAt(0, 1.92, 0);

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
    const cylA = buildCylinderRig(scene, -0.78);
    const cylB = buildCylinderRig(scene, 0.78);

    // 2. 상단 자동절체 레귤레이터 본체 (y: 3.18)
    const regGroup = new THREE.Group();
    regGroup.position.set(0, 3.18, 0);
    scene.add(regGroup);

    const regBodyMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      metalness: 0.72,
      roughness: 0.28,
    });
    const regBody = new THREE.Mesh(
      new THREE.BoxGeometry(2.12, 0.68, 0.34),
      regBodyMat
    );
    regGroup.add(regBody);

    // 레귤레이터 전면 메탈 프레임 테두리
    const regFrame = new THREE.Mesh(
      new THREE.BoxGeometry(2.18, 0.74, 0.24),
      new THREE.MeshStandardMaterial({
        color: 0x475569,
        metalness: 0.85,
        roughness: 0.22,
      })
    );
    regFrame.position.z = -0.06;
    regGroup.add(regFrame);

    // 좌/우 압력 게이지 생성 헬퍼
    const createGauge = (xPos: number) => {
      const g = new THREE.Group();
      g.position.set(xPos, 0.04, 0.19);
      regGroup.add(g);

      // 외곽 메탈 베젤
      const bezel = new THREE.Mesh(
        new THREE.TorusGeometry(0.24, 0.032, 12, 32),
        new THREE.MeshStandardMaterial({
          color: 0xcbd5e1,
          metalness: 0.88,
          roughness: 0.2,
        })
      );
      g.add(bezel);

      // 다이얼 페이스
      const face = new THREE.Mesh(
        new THREE.CircleGeometry(0.22, 28),
        new THREE.MeshStandardMaterial({
          color: 0x090f1d,
          roughness: 0.4,
          metalness: 0.2,
        })
      );
      face.position.z = -0.01;
      g.add(face);

      // 게이지 눈금 호(Arc)
      const arc = new THREE.Mesh(
        new THREE.RingGeometry(0.155, 0.185, 24, 1, -Math.PI * 0.2, Math.PI * 1.4),
        new THREE.MeshBasicMaterial({
          color: 0x334155,
          side: THREE.DoubleSide,
        })
      );
      arc.position.z = 0.004;
      g.add(arc);

      // 회전하는 바늘 피벗
      const needlePivot = new THREE.Group();
      needlePivot.position.z = 0.018;
      g.add(needlePivot);

      const needleMat = new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x38bdf8,
        emissiveIntensity: 1.0,
      });
      const needle = new THREE.Mesh(
        new THREE.BoxGeometry(0.026, 0.17, 0.014),
        needleMat
      );
      needle.position.y = 0.075;
      needlePivot.add(needle);

      // 중심 캡
      const cap = new THREE.Mesh(
        new THREE.CylinderGeometry(0.032, 0.032, 0.025, 16),
        new THREE.MeshStandardMaterial({
          color: 0xe2e8f0,
          metalness: 0.9,
          roughness: 0.2,
        })
      );
      cap.rotation.x = Math.PI / 2;
      cap.position.z = 0.022;
      g.add(cap);

      return { needlePivot, needleMat };
    };

    const gaugeA = createGauge(-0.62);
    const gaugeB = createGauge(0.62);

    // 중앙 자동절체 셀렉터 다이얼 (공급 방향 지시)
    const dialGroup = new THREE.Group();
    dialGroup.position.set(0, -0.02, 0.2);
    regGroup.add(dialGroup);

    const dialOuter = new THREE.Mesh(
      new THREE.CylinderGeometry(0.22, 0.24, 0.08, 28),
      new THREE.MeshStandardMaterial({
        color: 0x0284c7,
        emissive: 0x0369a1,
        emissiveIntensity: 0.55,
        metalness: 0.65,
        roughness: 0.25,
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
      emissiveIntensity: 1.15,
    });
    const dialPointer = new THREE.Mesh(
      new THREE.BoxGeometry(0.045, 0.22, 0.03),
      dialMat
    );
    dialPointer.position.y = 0.07;
    dialPivot.add(dialPointer);

    // 3. 3D 스테인리스/네온 배관(Pipe) 경로: 실린더 밸브 -> 레귤레이터 -> 공정 출구
    const curveA = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.78, 2.24, 0),
      new THREE.Vector3(-1.14, 2.34, 0),
      new THREE.Vector3(-1.14, 2.74, 0),
      new THREE.Vector3(-0.68, 2.86, 0),
    ]);
    const curveB = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0.78, 2.24, 0),
      new THREE.Vector3(1.14, 2.34, 0),
      new THREE.Vector3(1.14, 2.74, 0),
      new THREE.Vector3(0.68, 2.86, 0),
    ]);
    const curveOut = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 3.52, 0),
      new THREE.Vector3(0, 3.84, 0),
      new THREE.Vector3(0, 4.08, 0),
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
    outArrow.position.set(0, 4.14, 0);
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
      dialPivot,
      dialMat,
      flowBeadsA,
      flowBeadsB,
      flowBeadsOut,
      curveA,
      curveB,
      curveOut,
      instances: new Map(),
      rafId: null,
      frameCount: 0,
      clock: new THREE.Clock(),
      animTime: 0,
      lastElapsed: 0,
      contextLost: false,
      contextLostAt: 0,
      force2DFallback: false,
      blankFrameCount: 0,
    };

    renderer.domElement.addEventListener("webglcontextlost", (ev) => {
      ev.preventDefault();
      nextEngine.contextLost = true;
      nextEngine.contextLostAt = performance.now();
    });
    renderer.domElement.addEventListener("webglcontextrestored", () => {
      nextEngine.contextLost = false;
      nextEngine.blankFrameCount = 0;
    });

    engine = nextEngine;
    startRenderLoop();
    return engine;
  } catch {
    engine = create2DFallbackEngine();
    startRenderLoop();
    return engine;
  }
}

function resolveColor(
  isDanger: boolean,
  isFault: boolean,
  isWarn: boolean,
  isEmpty: boolean,
  gasColor: string
) {
  if (isDanger || isEmpty) return new THREE.Color("#f43f5e");
  if (isFault) return new THREE.Color("#a855f7");
  if (isWarn) return new THREE.Color("#f59e0b");
  return new THREE.Color(gasColor || "#38bdf8");
}

function updateCylinderRig(
  rig: CylinderRig,
  pct: number,
  color: THREE.Color,
  isOpen: boolean,
  isAlert: boolean,
  animTime: number
) {
  const safePct = Math.max(0.03, Math.min(1, pct / 100));
  const fillHeight = Math.max(0.06, safePct * 1.44);
  rig.fillMesh.scale.y = fillHeight;
  rig.fillMesh.position.y = 0.13 + fillHeight / 2;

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
  } else {
    rig.ringMat.color.set("#475569");
    rig.ringMat.emissive.set("#1e293b");
    rig.ringMat.emissiveIntensity = 0.25;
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
  const maxY = 1.92;
  const minY = 0.22;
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
    pct: number,
    isOpen: boolean,
    isAlert: boolean
  ) => {
    // 1. 실린더 내부 % 캡슐 (y ~ 152)
    const capW = 54;
    const capH = 24;
    const capX = cx - capW / 2;
    const capY = 148;

    ctx.save();
    ctx.beginPath();
    ctx.roundRect(capX, capY, capW, capH, 7);
    ctx.fillStyle = "rgba(4, 10, 22, 0.82)";
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = isAlert
      ? "rgba(251, 113, 133, 0.9)"
      : isOpen
        ? "rgba(52, 211, 153, 0.9)"
        : "rgba(148, 163, 184, 0.45)";
    ctx.stroke();

    ctx.font = "900 13px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = isAlert ? "#fda4af" : "#ffffff";
    ctx.fillText(`${Math.round(pct)}%`, cx, capY + capH / 2 + 0.5);
    ctx.restore();
  };

  drawCylinderBadge(
    94,
    inst.pctA,
    inst.isAOpen,
    inst.isADanger || inst.isAFault || inst.isAEmpty
  );
  drawCylinderBadge(
    186,
    inst.pctB,
    inst.isBOpen,
    inst.isBDanger || inst.isBFault || inst.isBEmpty
  );

  // 3. 상단 공정공급 텍스트 라벨
  if (inst.isAOpen || inst.isBOpen) {
    ctx.save();
    ctx.font = "900 10px ui-sans-serif, system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#6ee7b7";
    ctx.fillText("공정공급", 152, 16);
    ctx.restore();
  }
}

function draw2DFallback(
  ctx: CanvasRenderingContext2D,
  inst: BankAssemblyInstance,
  animTime: number
) {
  ctx.clearRect(0, 0, RENDER_W, RENDER_H);

  // 상단 레귤레이터 패널
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(72, 34, 136, 44, 8);
  ctx.fillStyle = "#1e293b";
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = "#475569";
  ctx.stroke();

  // 좌우 배관
  ctx.lineWidth = 4;
  ctx.strokeStyle = inst.isAOpen ? "#10b981" : "#475569";
  ctx.beginPath();
  ctx.moveTo(94, 110);
  ctx.lineTo(72, 102);
  ctx.lineTo(72, 78);
  ctx.lineTo(98, 78);
  ctx.stroke();

  ctx.strokeStyle = inst.isBOpen ? "#10b981" : "#475569";
  ctx.beginPath();
  ctx.moveTo(186, 110);
  ctx.lineTo(208, 102);
  ctx.lineTo(208, 78);
  ctx.lineTo(182, 78);
  ctx.stroke();

  // 출구 배관
  ctx.strokeStyle = inst.isAOpen || inst.isBOpen ? "#38bdf8" : "#475569";
  ctx.beginPath();
  ctx.moveTo(140, 34);
  ctx.lineTo(140, 10);
  ctx.stroke();

  // 게이지 바늘
  const drawGauge = (gx: number, pct: number, active: boolean) => {
    ctx.beginPath();
    ctx.arc(gx, 56, 14, 0, Math.PI * 2);
    ctx.fillStyle = "#090f1d";
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = active ? "#34d399" : "#94a3b8";
    ctx.stroke();

    const angle = (-125 + (pct / 100) * 250) * (Math.PI / 180);
    ctx.beginPath();
    ctx.moveTo(gx, 56);
    ctx.lineTo(gx + Math.sin(angle) * 10, 56 - Math.cos(angle) * 10);
    ctx.strokeStyle = active ? "#34d399" : "#38bdf8";
    ctx.stroke();
  };

  drawGauge(100, inst.pctA, inst.isAOpen);
  drawGauge(180, inst.pctB, inst.isBOpen);

  // 중앙 셀렉터
  ctx.beginPath();
  ctx.arc(140, 56, 12, 0, Math.PI * 2);
  ctx.fillStyle = "#0284c7";
  ctx.fill();
  const dialAngle = inst.isAOpen && !inst.isBOpen ? -0.75 : inst.isBOpen && !inst.isAOpen ? 0.75 : 0;
  ctx.beginPath();
  ctx.moveTo(140, 56);
  ctx.lineTo(140 + Math.sin(dialAngle) * 10, 56 - Math.cos(dialAngle) * 10);
  ctx.strokeStyle = "#34d399";
  ctx.lineWidth = 3;
  ctx.stroke();

  // 실린더 2기
  const drawCyl = (cx: number, pct: number, open: boolean, alert: boolean) => {
    const col = alert ? "#f43f5e" : inst.gasColor || "#38bdf8";
    ctx.beginPath();
    ctx.roundRect(cx - 26, 114, 52, 114, [24, 24, 6, 6]);
    ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = open ? "#10b981" : "rgba(148,163,184,0.45)";
    ctx.stroke();

    const h = Math.max(8, (pct / 100) * 96);
    ctx.beginPath();
    ctx.roundRect(cx - 21, 224 - h, 42, h, 4);
    ctx.fillStyle = col;
    ctx.fill();

    if (open) {
      const p = (animTime * 0.8) % 1;
      ctx.beginPath();
      ctx.arc(cx, 215 - p * 85, 3, 0, Math.PI * 2);
      ctx.fillStyle = "#ffffff";
      ctx.fill();
    }
  };

  drawCyl(94, inst.pctA, inst.isAOpen, inst.isADanger || inst.isAEmpty);
  drawCyl(186, inst.pctB, inst.isBOpen, inst.isBDanger || inst.isBEmpty);
  ctx.restore();

  drawOverlayHud(ctx, inst);
}

function startRenderLoop() {
  if (!engine || engine.rafId !== null) return;

  const tick = () => {
    if (!engine) return;
    engine.rafId = requestAnimationFrame(tick);

    engine.frameCount += 1;
    if (engine.frameCount % 2 !== 0) return;

    const elapsed = engine.clock.getElapsedTime();
    const delta = Math.min(0.1, Math.max(0, elapsed - engine.lastElapsed));
    engine.lastElapsed = elapsed;
    engine.animTime += delta;

    if (engine.instances.size === 0) return;

    if (
      engine.contextLost &&
      performance.now() - engine.contextLostAt > 3000
    ) {
      engine.force2DFallback = true;
    }

    const canUseWebGL =
      !engine.force2DFallback &&
      !engine.contextLost &&
      engine.renderer !== null &&
      engine.scene !== null &&
      engine.camera !== null &&
      engine.cylA !== null &&
      engine.cylB !== null;

    if (!canUseWebGL) {
      engine.instances.forEach((inst) => {
        const ctx = inst.canvas.getContext("2d");
        if (ctx) draw2DFallback(ctx, inst, engine!.animTime);
      });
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
      dialPivot,
      dialMat,
      flowBeadsA,
      flowBeadsB,
      flowBeadsOut,
      curveA,
      curveB,
      curveOut,
    } = engine;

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
      !dialPivot ||
      !dialMat ||
      !curveA ||
      !curveB ||
      !curveOut
    ) {
      return;
    }

    let checkedHealth = false;
    engine.instances.forEach((inst) => {
      if (engine!.force2DFallback) {
        const ctx = inst.canvas.getContext("2d");
        if (ctx) draw2DFallback(ctx, inst, engine!.animTime);
        return;
      }

      const colA = resolveColor(
        inst.isADanger,
        inst.isAFault,
        inst.isAWarn,
        inst.isAEmpty,
        inst.gasColor
      );
      const colB = resolveColor(
        inst.isBDanger,
        inst.isBFault,
        inst.isBWarn,
        inst.isBEmpty,
        inst.gasColor
      );

      updateCylinderRig(
        cylA,
        inst.pctA,
        colA,
        inst.isAOpen,
        inst.isADanger || inst.isAFault || inst.isAEmpty,
        engine!.animTime
      );
      updateCylinderRig(
        cylB,
        inst.pctB,
        colB,
        inst.isBOpen,
        inst.isBDanger || inst.isBFault || inst.isBEmpty,
        engine!.animTime
      );

      // 압력 게이지 바늘 회전 (0% = +125deg, 100% = -125deg)
      const radA = ((125 - (Math.max(0, Math.min(100, inst.pctA)) / 100) * 250) * Math.PI) / 180;
      const radB = ((125 - (Math.max(0, Math.min(100, inst.pctB)) / 100) * 250) * Math.PI) / 180;
      needleAPivot.rotation.z = radA;
      needleBPivot.rotation.z = radB;

      needleAMat.color.set(inst.isAOpen ? "#34d399" : "#38bdf8");
      needleAMat.emissive.set(inst.isAOpen ? "#10b981" : "#0284c7");
      needleBMat.color.set(inst.isBOpen ? "#34d399" : "#38bdf8");
      needleBMat.emissive.set(inst.isBOpen ? "#10b981" : "#0284c7");

      // 중앙 셀렉터 다이얼 방향 (좌측 A 공급=+42deg, 우측 B 공급=-42deg, 동시=0deg, 차단=180deg)
      if (inst.isAOpen && !inst.isBOpen) {
        dialPivot.rotation.z = (42 * Math.PI) / 180;
        dialMat.color.set("#34d399");
        dialMat.emissive.set("#10b981");
      } else if (inst.isBOpen && !inst.isAOpen) {
        dialPivot.rotation.z = (-42 * Math.PI) / 180;
        dialMat.color.set("#34d399");
        dialMat.emissive.set("#10b981");
      } else if (inst.isAOpen && inst.isBOpen) {
        dialPivot.rotation.z = 0;
        dialMat.color.set("#38bdf8");
        dialMat.emissive.set("#0ea5e9");
      } else {
        dialPivot.rotation.z = Math.PI;
        dialMat.color.set("#64748b");
        dialMat.emissive.set("#1e293b");
      }

      // 배관 발광 상태 (공급중인 라인은 반투명 글래스 튜브로 내부 스트림이 투과되어 보임)
      if (inst.isAOpen) {
        pipeAMat.color.set("#10b981");
        pipeAMat.emissive.set("#059669");
        pipeAMat.emissiveIntensity = 0.45;
        pipeAMat.opacity = 0.48;
        pipeAMat.depthWrite = false;
      } else {
        pipeAMat.color.set("#475569");
        pipeAMat.emissive.set("#000000");
        pipeAMat.emissiveIntensity = 0;
        pipeAMat.opacity = 0.92;
        pipeAMat.depthWrite = true;
      }

      if (inst.isBOpen) {
        pipeBMat.color.set("#10b981");
        pipeBMat.emissive.set("#059669");
        pipeBMat.emissiveIntensity = 0.45;
        pipeBMat.opacity = 0.48;
        pipeBMat.depthWrite = false;
      } else {
        pipeBMat.color.set("#475569");
        pipeBMat.emissive.set("#000000");
        pipeBMat.emissiveIntensity = 0;
        pipeBMat.opacity = 0.92;
        pipeBMat.depthWrite = true;
      }

      const anySupply = inst.isAOpen || inst.isBOpen;
      if (anySupply) {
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

      updateFlowBeads(flowBeadsA, curveA, inst.isAOpen, "#6ee7b7", engine!.animTime, 0.85);
      updateFlowBeads(flowBeadsB, curveB, inst.isBOpen, "#6ee7b7", engine!.animTime, 0.85);
      updateFlowBeads(flowBeadsOut, curveOut, anySupply, "#7dd3fc", engine!.animTime, 1.15);

      renderer.render(scene, camera);

      const ctx = inst.canvas.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, RENDER_W, RENDER_H);
      ctx.drawImage(renderer.domElement, 0, 0);

      // 장시간 구동·절전 복귀 후 WebGL 투명 출력 상시 감지 (매 30프레임마다 2D 오버레이 전 픽셀 검사)
      if (!checkedHealth && engine!.frameCount % 30 === 0) {
        checkedHealth = true;
        try {
          const alpha = ctx.getImageData(94, 182, 1, 1).data[3];
          if (alpha === 0) {
            engine!.blankFrameCount += 1;
            if (engine!.blankFrameCount >= 3) {
              engine!.force2DFallback = true;
              draw2DFallback(ctx, inst, engine!.animTime);
              return;
            }
          } else {
            engine!.blankFrameCount = 0;
          }
        } catch {
          // getImageData 예외 시 무시
        }
      }

      drawOverlayHud(ctx, inst);
    });
  };

  engine.rafId = requestAnimationFrame(tick);
}

interface ThreeBankAssemblyCanvasProps {
  chA: ChannelData;
  chB: ChannelData;
  gasColor: string;
  depletionAlarmMode?: DepletionAlarmMode;
  containerClassName?: string;
}

export default function ThreeBankAssemblyCanvas({
  chA,
  chB,
  gasColor,
  depletionAlarmMode = "STANDALONE",
  containerClassName = "h-full w-full",
}: ThreeBankAssemblyCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const idRef = useRef<number>(instanceSeq++);

  const metaA = getGasPhysicsMeta(chA.gasCode, chA.pressureBar, chA.maxBar);
  const metaB = getGasPhysicsMeta(chB.gasCode, chB.pressureBar, chB.maxBar);

  const pctA =
    chA.status === "SENSOR_FAULT"
      ? 100
      : Math.max(0, Math.min(100, metaA.realMassPct));
  const pctB =
    chB.status === "SENSOR_FAULT"
      ? 100
      : Math.max(0, Math.min(100, metaB.realMassPct));

  const isAOpen = chA.valveState === 0;
  const isBOpen = chB.valveState === 0;

  const isAEmpty =
    !isAOpen && isChannelDepleted(chA, depletionAlarmMode);
  const isBEmpty =
    !isBOpen && isChannelDepleted(chB, depletionAlarmMode);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const eng = getOrCreateSharedEngine();
    if (!eng) return;

    const id = idRef.current;
    eng.instances.set(id, {
      id,
      canvas,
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
    });

    return () => {
      eng.instances.delete(id);
    };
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
  ]);

  return (
    <div
      className={`relative flex items-center justify-center select-none ${containerClassName}`}
    >
      <canvas
        ref={canvasRef}
        width={RENDER_W}
        height={RENDER_H}
        className="h-full w-full max-h-full max-w-full object-contain drop-shadow-[0_6px_16px_rgba(0,0,0,0.65)]"
      />
    </div>
  );
}
