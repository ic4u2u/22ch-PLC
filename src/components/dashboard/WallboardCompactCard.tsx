"use client";

/**
 * 파일명: src/components/dashboard/WallboardCompactCard.tsx
 * 역할: 대형 벽걸이 TV 전광판 전용 멀티 뷰 카드 모음
 *  1) OneScreenCylinderCard : 1920x1080 1화면에 11뱅크(상단 캐비넷 5칸 + 하단 오토체인지 6칸 = 22실린더)를
 *                             스크롤 없이 한눈에 보여주는 고밀도 A/B 가스통 그래픽 카드
 *  2) MasterAlarmCard       : 경쟁사 2번(벽걸이 가스 마스터 알람) 스타일의 A/B 실린더 + 초대형 PV/SV 전광판 카드
 */

import React from "react";
import ThreeCylinderCanvas from "./ThreeCylinderCanvas";
import {
  ChannelData,
  DepletionAlarmMode,
  LanguageMode,
  PressureUnit,
  formatChannelCode,
  formatChannelPressure,
  formatPressureByUnit,
  clampPercent,
  getBankFacilityMeta,
  getCylinderDisplayState,
  getCylinderOperationStatus,
  getCylinderPressureAlert,
  getDisplayGasName,
  getPressureCardTone,
  getGasPhysicsMeta,
  getPressurePercent,
  getUiText,
  getUnitLabel,
  isChannelDepleted,
  pickActiveSupplyChannel,
} from "./types";

interface CardCommonProps {
  bankNum: number;
  bankId: string;
  chA: ChannelData;
  chB: ChannelData;
  unit: PressureUnit;
  langMode?: LanguageMode;
  warnPressureEnabled?: boolean;
  isUnlocked?: boolean;
  fontScale?: "NORMAL" | "LARGE";
  onToggleValve?: (channelId: number, nextValveState: number) => void;
  onSelectChannel?: (ch: ChannelData) => void;
  onRequestPin?: () => void;
}

function getStandaloneCylinderVisual(ch: ChannelData) {
  const phys = getGasPhysicsMeta(ch.gasCode, ch.pressureBar, ch.maxBar);
  // 잔량 %는 상단 공급압력 %와 같은 단순 압력비(getPressurePercent) 기준 (미연결은 0%)
  const pct =
    ch.pressureUnavailable || ch.isUnwiredSensor ? 0 : getPressurePercent(ch.pressureBar, ch.maxBar);
  const display = getCylinderDisplayState(ch, "STANDALONE");
  const base = {
    pct,
    zFactor: phys.zFactor,
    physicsLabel: phys.physicsLabel,
  };
  switch (display.tone) {
    case "UNUSED":
      return { ...base, top: "#64748b", bottom: "#1e293b", stroke: "#94a3b8", text: "text-slate-300", badge: "미사용" };
    case "MAINTENANCE":
      return { ...base, top: "#c084fc", bottom: "#6b21a8", stroke: "#a855f7", text: "text-purple-300", badge: "점검중" };
    case "WAITING":
      return { ...base, top: "#475569", bottom: "#1e293b", stroke: "#64748b", text: "text-slate-300", badge: "실측대기" };
    case "UNWIRED":
      return { ...base, top: "#64748b", bottom: "#1e293b", stroke: "#94a3b8", text: "text-slate-300", badge: "미연결" };
    case "FAULT":
      return { ...base, top: "#c084fc", bottom: "#6b21a8", stroke: "#a855f7", text: "text-purple-300", badge: "센서점검" };
    case "REPLACE":
      return { ...base, top: "#fb7185", bottom: "#be123c", stroke: "#ef4444", text: "text-rose-300", badge: "교체필요" };
    case "WARN":
      return { ...base, top: "#fbbf24", bottom: "#b45309", stroke: "#f59e0b", text: "text-amber-300", badge: "주의" };
    case "STANDBY":
      return { ...base, top: "#475569", bottom: "#1e293b", stroke: "#64748b", text: "text-slate-300", badge: "대기중" };
    case "SUPPLY":
    case "NORMAL":
    default:
      return { ...base, top: "#38bdf8", bottom: "#0284c7", stroke: "#0ea5e9", text: "text-emerald-300", badge: "공급중" };
  }
}

function getCylinderVisual(ch: ChannelData) {
  const mode: DepletionAlarmMode =
    ch.depletionAlarmMode === "PLC_LINKED" ? "PLC_LINKED" : "STANDALONE";
  // 단독(소진경보 단독) 모드: 밸브·PLC 소진비트 없이 압력·운영상태만으로 표시
  if (mode === "STANDALONE") return getStandaloneCylinderVisual(ch);

  const phys = getGasPhysicsMeta(ch.gasCode, ch.pressureBar, ch.maxBar);
  // 잔량 %는 상단 공급압력 %와 같은 단순 압력비(getPressurePercent) 기준 (미연결은 0%)
  const pct =
    ch.pressureUnavailable || ch.isUnwiredSensor ? 0 : getPressurePercent(ch.pressureBar, ch.maxBar);

  // 압력값이 없는 상태(모의 PLC 수신 차단 · 가상데이터 OFF 등) → 회색 '실측대기' 표시
  if (ch.pressureUnavailable) {
    return {
      pct: 0,
      zFactor: phys.zFactor,
      physicsLabel: phys.physicsLabel,
      top: "#475569",
      bottom: "#1e293b",
      stroke: "#64748b",
      text: "text-slate-300",
      badge: "실측대기",
    };
  }

  // 소진경보(단독) 운영 상태: 점검중 / 사용안함 (해당 실린더는 소진·교체 판정 제외)
  const opStatus = getCylinderOperationStatus(
    ch,
    ch.depletionAlarmMode === "PLC_LINKED" ? "PLC_LINKED" : "STANDALONE"
  );
  if (opStatus === "UNUSED") {
    return {
      pct,
      zFactor: phys.zFactor,
      physicsLabel: phys.physicsLabel,
      top: "#64748b",
      bottom: "#1e293b",
      stroke: "#94a3b8",
      text: "text-slate-300",
      badge: "미사용",
    };
  }
  if (opStatus === "MAINTENANCE") {
    return {
      pct,
      zFactor: phys.zFactor,
      physicsLabel: phys.physicsLabel,
      top: "#c084fc",
      bottom: "#6b21a8",
      stroke: "#a855f7",
      text: "text-purple-300",
      badge: "점검중",
    };
  }

  if (ch.isUnwiredSensor) {
    return {
      pct,
      zFactor: phys.zFactor,
      physicsLabel: phys.physicsLabel,
      top: "#64748b",
      bottom: "#1e293b",
      stroke: "#94a3b8",
      text: "text-slate-300",
      badge: "미연결",
    };
  }
  if (ch.status === "SENSOR_FAULT") {
    return {
      pct,
      zFactor: phys.zFactor,
      physicsLabel: phys.physicsLabel,
      top: "#c084fc",
      bottom: "#6b21a8",
      stroke: "#a855f7",
      text: "text-purple-300",
      badge: "센서점검",
    };
  }
  if (ch.valveState === 1 || ch.status === "SHUTOFF") {
    // v2.27 페일세이프: PLC연동에서도 PLC 소진비트 또는 실측 압력이 교체압력 이하이면 교체필요(단독 모드와 동일 톤)
    const isDepleted = isChannelDepleted(ch, mode);
    if (isDepleted) {
      return {
        pct,
        zFactor: phys.zFactor,
        physicsLabel: phys.physicsLabel,
        top: "#fb7185",
        bottom: "#be123c",
        stroke: "#ef4444",
        text: "text-rose-300",
        badge: "교체필요",
      };
    }
    return {
      pct,
      zFactor: phys.zFactor,
      physicsLabel: phys.physicsLabel,
      top: "#475569",
      bottom: "#1e293b",
      stroke: "#64748b",
      text: "text-slate-300",
      badge: "예비대기",
    };
  }
  if (ch.status === "DANGER") {
    return {
      pct,
      zFactor: phys.zFactor,
      physicsLabel: phys.physicsLabel,
      top: "#fb7185",
      bottom: "#be123c",
      stroke: "#f43f5e",
      text: "text-rose-400",
      // PLC 소진비트 경보는 '위험', 실측 압력만으로 소진된 경우는 단독 모드와 같이 '교체필요'
      badge: ch.plcEmptyAlarm ? "위험" : "교체필요",
    };
  }
  if (ch.status === "WARN") {
    return {
      pct,
      zFactor: phys.zFactor,
      physicsLabel: phys.physicsLabel,
      top: "#fbbf24",
      bottom: "#b45309",
      stroke: "#f59e0b",
      text: "text-amber-300",
      badge: "주의",
    };
  }
  return {
    pct,
    zFactor: phys.zFactor,
    physicsLabel: phys.physicsLabel,
    top: "#38bdf8",
    bottom: "#0284c7",
    stroke: "#0ea5e9",
    text: "text-emerald-300",
    badge: "정상",
  };
}

/**
 * 1. [1화면 전체 한눈에 보기용] 고밀도 A/B 가스통 그래픽 카드 (상단 5열 / 하단 6열 최적화)
 */
export function OneScreenCylinderCard({
  bankNum,
  bankId,
  chA,
  chB,
  unit,
  langMode = "KO",
  warnPressureEnabled = true,
  isUnlocked = false,
  fontScale = "NORMAL",
  onToggleValve,
  onSelectChannel,
  onRequestPin,
}: CardCommonProps) {
  const unitLabel = getUnitLabel(unit);
  const uiText = getUiText(langMode);
  const displayGasName = getDisplayGasName(chA, langMode);
  const meta = getBankFacilityMeta(bankNum);
  const isCabinet = meta.zone === "CABINET";

  const visA = getCylinderVisual(chA);
  const visB = getCylinderVisual(chB);
  const mode: DepletionAlarmMode =
    (chA.depletionAlarmMode ?? "STANDALONE") === "PLC_LINKED" ? "PLC_LINKED" : "STANDALONE";
  // 두 모드 공통: 실제 밸브 OPEN(공급중) 실린더를 표시합니다.
  const dispA = getCylinderDisplayState(chA, mode);
  const dispB = getCylinderDisplayState(chB, mode);
  const isAOpen = dispA.isOpen;
  const isBOpen = dispB.isOpen;
  // 공급압력 표시 기준: 실제 공급중 실린더(없으면 사용 가능한 대기 실린더) — 두 모드 동일해 모드 토글 시 숫자 점프 없음
  const activePick = pickActiveSupplyChannel(chA, chB, mode);
  const preferredIsA = activePick.side === "A";

  const hasDanger = chA.status === "DANGER" || chB.status === "DANGER";
  const hasFault =
    chA.status === "SENSOR_FAULT" || chB.status === "SENSOR_FAULT";
  const hasWarn = chA.status === "WARN" || chB.status === "WARN";
  // v2.31: 과충전(>105%)·센서 한계(>=sensorMaxBar) 카드 배경 구분 —
  //  과충전은 기본 어두운 배경(slate) + 빨간 테두리·링만, 센서한계만 카드 전체 빨간 배경 유지
  const pressureCardTone = getPressureCardTone([
    getCylinderPressureAlert(chA, mode),
    getCylinderPressureAlert(chB, mode),
  ]);

  // v2.30: 숫자 %는 100% 초과 표시하되 게이지 바늘 각도는 0~100%로 클램프
  const angleA = -120 + (clampPercent(visA.pct) / 100) * 240;
  const angleB = -120 + (clampPercent(visB.pct) / 100) * 240;

  return (
    <div
      className={`h-full flex flex-col justify-between rounded-2xl border-2 p-2.5 transition-all shadow-md ${
        hasDanger || pressureCardTone === "SENSOR_LIMIT"
          ? "border-rose-500 bg-gradient-to-b from-rose-950/50 to-slate-950 animate-pulse"
          : pressureCardTone === "OVERCHARGE"
          ? "border-rose-500 bg-slate-900/95 ring-2 ring-rose-500/70"
          : hasFault
          ? "border-purple-500 bg-gradient-to-b from-purple-950/45 to-slate-950"
          : hasWarn
          ? "border-amber-500/80 bg-gradient-to-b from-amber-950/30 to-slate-950"
          : "bg-slate-900/95"
      }`}
      style={{
        borderColor:
          hasDanger || hasFault || hasWarn || pressureCardTone ? undefined : chA.color || "#0ea5e9",
        borderTopWidth: "5px",
      }}
    >
      {/* 상단 2단 헤더: [1행] 뱅크명 + A/B 공급 배지 / [2행] 가스명 전체 표기 (가려짐·겹침 제로) */}
      <div
        className="space-y-1 border-b-2 border-dashed pb-1.5"
        style={{ borderBottomColor: `${chA.color || "#0ea5e9"}66` }}
      >
        <div className="flex items-center justify-between gap-1">
          <span
            className="shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-black text-white whitespace-nowrap"
            style={{ backgroundColor: chA.color || "#0284c7" }}
          >
            {meta.bankCode}
          </span>
          <span
            className={`shrink-0 inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-black whitespace-nowrap ${
              isAOpen
                ? "bg-gradient-to-r from-amber-400 to-yellow-300 text-slate-950 shadow-[0_0_12px_rgba(251,191,36,0.65)] ring-1 ring-amber-200"
                : isBOpen
                  ? "bg-gradient-to-r from-cyan-400 to-emerald-400 text-slate-950 shadow-[0_0_12px_rgba(52,211,153,0.65)] ring-1 ring-cyan-200"
                  : "border border-slate-600 bg-slate-800/90 text-slate-300"
            }`}
          >
            {isAOpen || isBOpen ? (
              <span className="relative flex h-2 w-2">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-slate-950 opacity-75" />
                <span className="relative inline-flex rounded-full h-2 w-2 bg-slate-950" />
              </span>
            ) : null}
            {isAOpen ? "◀ A공급" : isBOpen ? "B공급 ▶" : "공급 없음"}
          </span>
        </div>
        <div
          className="text-xs sm:text-[13px] font-black text-white tracking-tight break-keep leading-tight"
          title={displayGasName}
        >
          {displayGasName}
        </div>
      </div>

      {/* 중단: [좌 A실린더 현재압력/공급중] + [중앙 자동절체기 & A/B 실린더 SVG] + [우 B실린더 현재압력/공급중] */}
      <div className="mt-1.5 grid grid-cols-12 items-center gap-1">
        {/* 좌측 A실린더 [CH-홀수] 요약 */}
        <div
          className={`col-span-4 min-w-0 overflow-hidden flex flex-col justify-between rounded-xl border-2 p-1.5 transition-all ${
            isAOpen
              ? "border-emerald-400 bg-emerald-950/35 shadow-[0_0_14px_rgba(16,185,129,0.3)] ring-1 ring-emerald-400/70"
              : "border-slate-800 bg-slate-950/80 opacity-75"
          }`}
        >
          <div className="flex items-center justify-between gap-1">
            <span
              className={`rounded px-1.5 py-0.5 text-[9px] font-black whitespace-nowrap ${
                isAOpen ? "bg-amber-400 text-slate-950" : "bg-slate-800 text-slate-300"
              }`}
            >
              A실린더
            </span>
            {isAOpen && (
              <span className="relative flex h-2 w-2 shrink-0" title="현재 공급중">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-300 opacity-90" />
                <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-400" />
              </span>
            )}
          </div>
          <div
            onClick={() => onSelectChannel?.(chA)}
            className="my-1 cursor-pointer overflow-hidden text-right font-mono"
          >
            <div className="mb-0.5 flex items-center justify-between gap-1">
              <span className="font-mono text-[9px] font-bold text-sky-300 whitespace-nowrap">
                {formatChannelCode(chA.id)}
              </span>
              <span className="text-[9px] font-black text-cyan-400 whitespace-nowrap">
                현재압력
              </span>
            </div>
            {chA.status === "SENSOR_FAULT" ? (
              <div className="text-xs font-black text-purple-300 whitespace-nowrap">센서점검</div>
            ) : (
              <div
                className={`${
                  fontScale === "LARGE"
                    ? "text-base sm:text-lg"
                    : "text-sm sm:text-base"
                } font-black tabular-nums leading-none tracking-tighter whitespace-nowrap ${visA.text}`}
              >
                {formatChannelPressure(chA, unit)}
              </div>
            )}
            <div className="mt-0.5 flex items-center justify-between text-[8px] text-rose-300/90 whitespace-nowrap">
              <span>{uiText.switchPressure}</span>
              <span>{formatPressureByUnit(chA.dangerBar, unit, chA.maxBar)}</span>
            </div>
            {warnPressureEnabled && (
              <div className="flex items-center justify-between text-[8px] text-amber-300/90 whitespace-nowrap">
                <span>{uiText.warnPressure}</span>
                <span>{formatPressureByUnit(chA.warnBar, unit, chA.maxBar)}</span>
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              if (!isUnlocked) return onRequestPin?.();
              // 단독 모드에서는 표시용 isAOpen이 항상 false이므로,
              // 실제 밸브 상태(chA.valveState)를 기준으로 반전 명령을 보냅니다.
              onToggleValve?.(chA.id, chA.valveState === 0 ? 1 : 0);
            }}
            className={`w-full rounded py-1 text-[9.5px] font-black transition-all whitespace-nowrap ${
              isAOpen
                ? "bg-sky-500 text-slate-950 hover:bg-rose-500 hover:text-white"
                : "border border-slate-600 bg-slate-800/90 text-slate-300 hover:bg-emerald-500 hover:text-slate-950"
            }`}
          >
            {isAOpen ? uiText.supplying : uiText.standby}
          </button>
        </div>

        {/* 중앙 A/B Three.js 3D 가스통 + 레귤레이터 + 공급 애니메이션 */}
        <div
          onClick={() => onSelectChannel?.(chA)}
          className="col-span-4 flex flex-col items-center justify-between cursor-pointer"
        >
          <svg
            viewBox="0 0 140 50"
            className="w-full max-h-[42px] shrink-0"
            xmlns="http://www.w3.org/2000/svg"
          >
            <rect
              x="20"
              y="6"
              width="100"
              height="30"
              rx="5"
              fill="#1e293b"
              stroke="#475569"
              strokeWidth="1.5"
            />
            <circle cx="38" cy="21" r="8.5" fill="#0f172a" stroke="#94a3b8" strokeWidth="1.2" />
            <line
              x1="38"
              y1="21"
              x2={38 + 5.5 * Math.sin((angleA * Math.PI) / 180)}
              y2={21 - 5.5 * Math.cos((angleA * Math.PI) / 180)}
              stroke={visA.top}
              strokeWidth="1.8"
            />
            <circle cx="102" cy="21" r="8.5" fill="#0f172a" stroke="#94a3b8" strokeWidth="1.2" />
            <line
              x1="102"
              y1="21"
              x2={102 + 5.5 * Math.sin((angleB * Math.PI) / 180)}
              y2={21 - 5.5 * Math.cos((angleB * Math.PI) / 180)}
              stroke={visB.top}
              strokeWidth="1.8"
            />
            <circle cx="70" cy="21" r="7.5" fill="#0284c7" stroke="#bae6fd" strokeWidth="1.2" />
            <path
              d="M 35 49 C 18 44, 50 40, 54 36"
              fill="none"
              stroke={isAOpen ? visA.top : "#475569"}
              strokeWidth={isAOpen ? "2.5" : "1.5"}
              strokeDasharray={isAOpen ? "none" : "2,2"}
            />
            <path
              d="M 105 49 C 122 44, 90 40, 86 36"
              fill="none"
              stroke={isBOpen ? visB.top : "#475569"}
              strokeWidth={isBOpen ? "2.5" : "1.5"}
              strokeDasharray={isBOpen ? "none" : "2,2"}
            />
          </svg>

          <div className="my-0.5 flex w-full items-center justify-center gap-1">
            <ThreeCylinderCanvas
              ch={chA}
              gasColor={chA.color || "#0ea5e9"}
              depletionAlarmMode={mode}
              unit={unit}
              containerClassName="w-[34px] sm:w-[38px]"
              badgeClassName="px-1 py-0 text-[8.5px]"
            />
            <ThreeCylinderCanvas
              ch={chB}
              gasColor={chA.color || "#0ea5e9"}
              depletionAlarmMode={mode}
              unit={unit}
              containerClassName="w-[34px] sm:w-[38px]"
              badgeClassName="px-1 py-0 text-[8.5px]"
            />
          </div>

          <div className="flex w-full items-center justify-around px-1">
            <span className="rounded bg-yellow-400 px-1.5 py-0 text-[9px] font-black text-slate-950">
              A
            </span>
            <span
              className={`h-2.5 w-2.5 rounded-full border border-white ${
                hasDanger || hasFault ? "bg-rose-500 animate-pulse" : "bg-emerald-500"
              }`}
            />
            <span className="rounded bg-yellow-400 px-1.5 py-0 text-[9px] font-black text-slate-950">
              B
            </span>
          </div>
        </div>

        {/* 우측 B실린더 [CH-짝수] 요약 */}
        <div
          className={`col-span-4 min-w-0 overflow-hidden flex flex-col justify-between rounded-xl border-2 p-1.5 transition-all ${
            isBOpen
              ? "border-emerald-400 bg-emerald-950/35 shadow-[0_0_14px_rgba(16,185,129,0.3)] ring-1 ring-emerald-400/70"
              : "border-slate-800 bg-slate-950/80 opacity-75"
          }`}
        >
          <div className="flex items-center justify-between gap-1">
            <span
              className={`rounded px-1.5 py-0.5 text-[9px] font-black whitespace-nowrap ${
                isBOpen ? "bg-cyan-400 text-slate-950" : "bg-slate-800 text-slate-300"
              }`}
            >
              B실린더
            </span>
            {isBOpen && (
              <span className="relative flex h-2 w-2 shrink-0" title="현재 공급중">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-300 opacity-90" />
                <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-400" />
              </span>
            )}
          </div>
          <div
            onClick={() => onSelectChannel?.(chB)}
            className="my-1 cursor-pointer overflow-hidden text-right font-mono"
          >
            <div className="mb-0.5 flex items-center justify-between gap-1">
              <span className="font-mono text-[9px] font-bold text-sky-300 whitespace-nowrap">
                {formatChannelCode(chB.id)}
              </span>
              <span className="text-[9px] font-black text-cyan-400 whitespace-nowrap">
                현재압력
              </span>
            </div>
            {chB.status === "SENSOR_FAULT" ? (
              <div className="text-xs font-black text-purple-300 whitespace-nowrap">센서점검</div>
            ) : (
              <div
                className={`${
                  fontScale === "LARGE"
                    ? "text-base sm:text-lg"
                    : "text-sm sm:text-base"
                } font-black tabular-nums leading-none tracking-tighter whitespace-nowrap ${visB.text}`}
              >
                {formatChannelPressure(chB, unit)}
              </div>
            )}
            <div className="mt-0.5 flex items-center justify-between text-[8px] text-rose-300/90 whitespace-nowrap">
              <span>{uiText.switchPressure}</span>
              <span>{formatPressureByUnit(chB.dangerBar, unit, chB.maxBar)}</span>
            </div>
            {warnPressureEnabled && (
              <div className="flex items-center justify-between text-[8px] text-amber-300/90 whitespace-nowrap">
                <span>{uiText.warnPressure}</span>
                <span>{formatPressureByUnit(chB.warnBar, unit, chB.maxBar)}</span>
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              if (!isUnlocked) return onRequestPin?.();
              // 단독 모드에서는 표시용 isBOpen이 항상 false이므로, 실제 밸브 상태 기준으로 반전
              onToggleValve?.(chB.id, chB.valveState === 0 ? 1 : 0);
            }}
            className={`w-full rounded py-1 text-[9.5px] font-black transition-all whitespace-nowrap ${
              isBOpen
                ? "bg-sky-500 text-slate-950 hover:bg-rose-500 hover:text-white"
                : "border border-slate-600 bg-slate-800/90 text-slate-300 hover:bg-emerald-500 hover:text-slate-950"
            }`}
          >
            {isBOpen ? uiText.supplying : uiText.standby}
          </button>
        </div>
      </div>

      {/* 하단: A/B실린더 잔여 사용시간 요약 (2열 분리로 텍스트 겹침 및 말줄임표 방지) */}
      <div className="mt-1.5 grid grid-cols-2 gap-1 text-[9.5px] text-slate-300 px-0.5 font-mono">
        <span className="rounded bg-slate-950/90 px-1 py-0.5 text-center whitespace-nowrap">{chA.remainingText}</span>
        <span className="rounded bg-slate-950/90 px-1 py-0.5 text-center whitespace-nowrap">{chB.remainingText}</span>
      </div>
    </div>
  );
}

/**
 * 2. [마스터 알람 벽걸이 모니터 스타일] 초대형 현재압력 / 절체압력 / 예고압력 + A/B 실린더 계기판 카드
 *    (모든 용어를 순수 한글 단일 단어로 통일하고 줄바꿈 없이 한 줄에 표시)
 */
export function MasterAlarmCard({
  bankNum,
  bankId,
  chA,
  chB,
  unit,
  langMode = "KO",
  warnPressureEnabled = true,
  isUnlocked = false,
  onToggleValve,
  onSelectChannel,
  onRequestPin,
}: CardCommonProps) {
  const unitLabel = getUnitLabel(unit);
  const uiText = getUiText(langMode);
  const displayGasName = getDisplayGasName(chA, langMode);
  const meta = getBankFacilityMeta(bankNum);
  const visA = getCylinderVisual(chA);
  const visB = getCylinderVisual(chB);
  // 두 모드 공통: 실제 밸브 OPEN(공급중) 실린더를 표시합니다.
  const mode: DepletionAlarmMode =
    (chA.depletionAlarmMode ?? "STANDALONE") === "PLC_LINKED" ? "PLC_LINKED" : "STANDALONE";
  const dispA = getCylinderDisplayState(chA, mode);
  const dispB = getCylinderDisplayState(chB, mode);
  const isAOpen = dispA.isOpen;
  const isBOpen = dispB.isOpen;
  // 현재압력 표시: 실제 공급중 실린더(없으면 사용 가능한 대기 실린더) — 두 모드 동일
  const activePick = pickActiveSupplyChannel(chA, chB, mode);
  const preferredIsA = activePick.side === "A";
  const preferredCh = activePick.channel;
  const preferredPct = preferredIsA ? visA.pct : visB.pct;

  return (
    <div
      className="rounded-2xl border-2 bg-slate-900/95 p-3 shadow-xl"
      style={{
        borderColor: chA.color || "#0ea5e9",
        borderTopWidth: "6px",
      }}
    >
      {/* 상단: [뱅크 명칭] + [가스명] + [A/B공급 하이라이트] (줄바꿈 없이 한 줄) */}
      <div
        className="flex items-center justify-between gap-1.5 border-b-2 border-dashed pb-2 text-xs font-bold overflow-hidden"
        style={{ borderBottomColor: `${chA.color || "#0ea5e9"}66` }}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className="shrink-0 rounded px-2 py-0.5 text-[11px] font-black text-white whitespace-nowrap"
            style={{ backgroundColor: chA.color || "#0284c7" }}
          >
            {meta.bankCode}
          </span>
          <span className="text-sm font-extrabold text-white whitespace-nowrap">
            {displayGasName}
          </span>
        </div>
        <span
          className={`shrink-0 inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs sm:text-sm font-black whitespace-nowrap ${
            isAOpen
              ? "bg-gradient-to-r from-amber-400 to-yellow-300 text-slate-950 shadow-[0_0_14px_rgba(251,191,36,0.65)] ring-2 ring-amber-200"
              : isBOpen
                ? "bg-gradient-to-r from-cyan-400 to-emerald-400 text-slate-950 shadow-[0_0_14px_rgba(52,211,153,0.65)] ring-2 ring-cyan-200"
                : "border border-slate-600 bg-slate-800/90 text-slate-300"
          }`}
        >
          {isAOpen || isBOpen ? (
            <span className="relative flex h-2.5 w-2.5">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-slate-950 opacity-75" />
              <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-slate-950" />
            </span>
          ) : null}
          {isAOpen ? "◀ A공급" : isBOpen ? "B공급 ▶" : "공급 없음"}
        </span>
      </div>

      {/* 본문: 좌측 A실린더/B실린더 그래픽 & 우측 초대형 현재압력/절체압력/예고압력 디지털 패널 */}
      <div className="mt-2.5 grid grid-cols-12 gap-2.5 items-stretch">
        {/* 좌측: A실린더 [CH-홀수] / B실린더 [CH-짝수] 그래픽 박스 */}
        <div className="col-span-7 rounded-xl border border-slate-700/90 bg-slate-950 p-2.5 flex flex-col justify-between">
          <div className="flex items-center justify-between text-[11px] font-black text-slate-200 border-b border-slate-800/80 pb-1">
            <span className="inline-flex items-center gap-1 text-sky-300 whitespace-nowrap">
              A실린더 <code className="text-[10px] text-amber-300">[{formatChannelCode(chA.id)}]</code>
              {isAOpen && (
                <span className="relative flex h-2.5 w-2.5">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-300 opacity-90" />
                  <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-400" />
                </span>
              )}
            </span>
            <span className="inline-flex items-center gap-1 text-teal-300 whitespace-nowrap">
              B실린더 <code className="text-[10px] text-amber-300">[{formatChannelCode(chB.id)}]</code>
              {isBOpen && (
                <span className="relative flex h-2.5 w-2.5">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-300 opacity-90" />
                  <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-400" />
                </span>
              )}
            </span>
          </div>

          {/* 중앙: [좌측 A실린더 수치] — [중앙 A/B 실린더] — [우측 B실린더 수치] (3단 분리) */}
          <div className="my-2 flex items-center justify-between gap-1.5 px-0.5">
            {/* A실린더 압력 숫자 (좌측 정렬 & 활성 공급 시 네온 블링크 테두리) */}
            <div
              onClick={() => onSelectChannel?.(chA)}
              className={`flex-1 min-w-0 cursor-pointer rounded-lg border-2 px-2 py-1.5 text-left font-mono transition-all ${
                isAOpen
                  ? "border-emerald-400 bg-emerald-950/35 shadow-[0_0_14px_rgba(16,185,129,0.3)] ring-1 ring-emerald-400/70"
                  : "border-slate-800/90 bg-slate-900/70 opacity-75"
              }`}
            >
              <div className="text-[9px] font-bold text-slate-300 whitespace-nowrap">
                A실린더 · {formatChannelCode(chA.id)}
              </div>
              <div
                className={`text-lg sm:text-xl font-black tabular-nums leading-tight tracking-tighter whitespace-nowrap ${
                  isAOpen ? "text-white" : "text-slate-400"
                }`}
              >
                {formatChannelPressure(chA, unit)}
              </div>
              <div className="text-[10px] font-bold text-cyan-400 whitespace-nowrap">
                {unitLabel} ({visA.pct}%)
              </div>
            </div>

            {/* 중앙 쌍둥이 미니 가스통 물높이 */}
            <div className="shrink-0 flex flex-col items-center px-1">
              <div className="h-1.5 w-10 rounded-t bg-slate-600 mb-0.5" />
              <div className="flex items-center gap-1.5">
                {[
                  { id: `maA-${bankId}`, vis: visA, open: isAOpen, label: "A" },
                  { id: `maB-${bankId}`, vis: visB, open: isBOpen, label: "B" },
                ].map((item) => (
                  <div
                    key={item.id}
                    className={`relative h-16 w-6 overflow-hidden rounded-t-lg rounded-b border-2 bg-slate-900 ${
                      item.open
                        ? "border-sky-400 shadow-sm shadow-sky-500/30"
                        : "border-slate-600 opacity-80"
                    }`}
                  >
                    <div
                      className="absolute bottom-0 left-0 right-0 transition-all duration-300"
                      style={{
                        height: `${clampPercent(item.vis.pct)}%`,
                        background: `linear-gradient(180deg, ${item.vis.top}, ${item.vis.bottom})`,
                      }}
                    />
                    <span className="absolute inset-0 flex items-center justify-center font-mono text-[9px] font-black text-white drop-shadow">
                      {item.label}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* B실린더 압력 숫자 (우측 정렬 & 활성 공급 시 네온 블링크 테두리) */}
            <div
              onClick={() => onSelectChannel?.(chB)}
              className={`flex-1 min-w-0 cursor-pointer rounded-lg border-2 px-2 py-1.5 text-right font-mono transition-all ${
                isBOpen
                  ? "border-emerald-400 bg-emerald-950/35 shadow-[0_0_14px_rgba(16,185,129,0.3)] ring-1 ring-emerald-400/70"
                  : "border-slate-800/90 bg-slate-900/70 opacity-75"
              }`}
            >
              <div className="text-[9px] font-bold text-slate-300 whitespace-nowrap">
                B실린더 · {formatChannelCode(chB.id)}
              </div>
              <div
                className={`text-lg sm:text-xl font-black tabular-nums leading-tight tracking-tighter whitespace-nowrap ${
                  isBOpen ? "text-white" : "text-slate-400"
                }`}
              >
                {formatChannelPressure(chB, unit)}
              </div>
              <div className="text-[10px] font-bold text-cyan-400 whitespace-nowrap">
                {unitLabel} ({visB.pct}%)
              </div>
            </div>
          </div>

          {/* 하단 공급중 / 예비대기 대형 버튼 & 상태 텍스트 (말줄임표 없이 전체 표시) */}
          <div className="grid grid-cols-2 gap-2">
            <div>
              <button
                type="button"
                onClick={() => {
                  if (!isUnlocked) return onRequestPin?.();
                  // 단독 모드에서는 표시용 isAOpen이 항상 false이므로 실제 밸브 상태 기준으로 반전
                  onToggleValve?.(chA.id, chA.valveState === 0 ? 1 : 0);
                }}
                className={`w-full rounded-lg py-1.5 text-xs font-black transition-all whitespace-nowrap ${
                  isAOpen
                    ? "bg-sky-500 text-white shadow"
                    : "border border-slate-600 bg-slate-900 text-slate-400"
                }`}
              >
                {isAOpen ? "공급중" : "예비대기"}
              </button>
              <div className="mt-1.5 rounded bg-slate-900/90 px-1.5 py-0.5 text-center text-[10px] font-bold text-slate-300 font-mono whitespace-nowrap">
                {chA.remainingText}
              </div>
            </div>

            <div>
              <button
                type="button"
                onClick={() => {
                  if (!isUnlocked) return onRequestPin?.();
                  onToggleValve?.(chB.id, chB.valveState === 0 ? 1 : 0);
                }}
                className={`w-full rounded-lg py-1.5 text-xs font-black transition-all whitespace-nowrap ${
                  isBOpen
                    ? "bg-sky-500 text-white shadow"
                    : "border border-slate-600 bg-slate-900 text-slate-400"
                }`}
              >
                {isBOpen ? "공급중" : "예비대기"}
              </button>
              <div className="mt-1.5 rounded bg-slate-900/90 px-1.5 py-0.5 text-center text-[10px] font-bold text-slate-300 font-mono whitespace-nowrap">
                {chB.remainingText}
              </div>
            </div>
          </div>
        </div>

        {/* 우측: 초대형 현재압력 / 가로 잔량 바 / 절체압력 / 예고압력 계기판 (5칸) */}
        <div className="col-span-5 rounded-xl border border-slate-700/90 bg-slate-950 p-2.5 flex flex-col justify-between">
          <div className="flex items-baseline justify-between gap-1">
            <div className="shrink-0">
              <div className="text-sm font-black text-cyan-300 whitespace-nowrap">현재압력</div>
              <div className="text-[10px] text-slate-400 whitespace-nowrap">
                공급중 ({preferredIsA ? "A실린더" : "B실린더"})
              </div>
            </div>
            <div className="font-mono tabular-nums text-2xl sm:text-3xl font-black tracking-tight text-white whitespace-nowrap">
              {formatChannelPressure(preferredCh, unit)}
              <span className="ml-1 text-[11px] text-slate-400">{unitLabel}</span>
            </div>
          </div>

          {/* 가로형 파란색/청록색 잔량 게이지 바 */}
          <div className="my-1.5">
            <div className="relative h-5 w-full overflow-hidden rounded-lg bg-slate-800">
              <div
                className="h-full bg-gradient-to-r from-sky-500 to-cyan-400 transition-all duration-300"
                style={{ width: `${clampPercent(preferredPct)}%` }}
              />
              <span className="absolute inset-0 flex items-center justify-center font-mono text-xs font-black text-amber-300 drop-shadow whitespace-nowrap">
                실잔량 {preferredPct}%
              </span>
            </div>
          </div>

          {/* 하단: 절체압력 & 예고압력 2줄 분리 표기 (줄바꿈 없음) */}
          <div className="border-t border-slate-800 pt-1.5 space-y-1">
            <div className="flex items-baseline justify-between gap-1">
              <span className="text-xs font-black text-rose-300 whitespace-nowrap">절체압력</span>
              <span className="font-mono tabular-nums text-lg sm:text-xl font-black text-rose-300 whitespace-nowrap">
                {formatPressureByUnit(chA.dangerBar, unit, chA.maxBar)}
                <span className="ml-1 text-[10px] text-slate-400">{unitLabel}</span>
              </span>
            </div>
            <div className="flex items-baseline justify-between gap-1">
              <span className="text-xs font-black text-amber-300 whitespace-nowrap">예고압력</span>
              <span className="font-mono tabular-nums text-base sm:text-lg font-black text-amber-300 whitespace-nowrap">
                {formatPressureByUnit(chA.warnBar, unit, chA.maxBar)}
                <span className="ml-1 text-[10px] text-slate-400">{unitLabel}</span>
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
