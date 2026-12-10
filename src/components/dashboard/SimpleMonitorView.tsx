"use client";

/**
 * 파일명: src/components/dashboard/SimpleMonitorView.tsx
 * 역할: [✨ 간편모니터링 화면보기] — 와이지원(YG-1) 인천 제2공장 전용 2단 3D 입체 & 가스 고유 컬러 전광판 뷰
 *  - 상단: YG-1 공식 심볼 로고 + 와이지원 | 가스 모니터링 시스템 | 인천 제2공장 + 대형 날짜·시간
 *  - 중앙 2단: 1단(가스캐비닛 5뱅크) + 2단(오토체인지 6뱅크) — 3D 입체 가스통 + 그라데이션 + 고시인성 텍스트
 *  - 하단: 가로 폭에 맞춘 대형 4대 핵심 설비 지표(PLC 통신, 가동 현황, 안전 인터록, 설비 특이사항)
 */

import React, { useEffect, useState } from "react";
import {
  ChannelData,
  DepletionAlarmMode,
  DiagnosticsData,
  LanguageMode,
  PressureUnit,
  formatPressureByUnit,
  getDisplayGasName,
  getGasPhysicsMeta,
  getUnitLabel,
  isChannelDepleted,
} from "./types";
import { BankPairItem } from "./GasFilterBar";
import ThreeCylinderCanvas from "./ThreeCylinderCanvas";

interface SimpleMonitorViewProps {
  allPairs: BankPairItem[];
  channels: ChannelData[];
  diagnostics: DiagnosticsData;
  unit: PressureUnit;
  langMode?: LanguageMode;
  warnPressureEnabled?: boolean;
  depletionAlarmMode?: DepletionAlarmMode;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  onExitSimpleView: () => void;
  onSelectChannel?: (ch: ChannelData) => void;
}

/**
 * 와이지원(YG-1) 공식 로고 (YG 심볼 + YG-1 CO., LTD. 워드마크)
 */
function YgOneLogo() {
  return (
    <div className="flex items-center justify-center rounded-xl bg-white/95 px-[clamp(0.65rem,0.85vw,1.5rem)] py-[clamp(0.3rem,0.38vw,0.65rem)] shadow-[0_2px_14px_rgba(237,28,36,0.35)] ring-1 ring-[#ed1c24]/30 shrink-0">
      <img
        src="/images/yg1-logo.png"
        alt="YG-1 CO., LTD. 로고"
        className="h-[clamp(22px,1.6vw,42px)] w-auto max-w-none object-contain select-none"
        draggable={false}
      />
    </div>
  );
}

function getCylinderFillStyle(
  ch: ChannelData,
  gasColor: string,
  depletionAlarmMode: DepletionAlarmMode = "STANDALONE"
) {
  const phys = getGasPhysicsMeta(ch.gasCode, ch.pressureBar, ch.maxBar);
  const pct = phys.realMassPct;
  const isOpen = ch.valveState === 0;
  const isDepleted = isChannelDepleted(ch, depletionAlarmMode);
  const isUnusedNormalInPlcMode =
    depletionAlarmMode === "PLC_LINKED" &&
    !ch.plcEmptyAlarm &&
    ch.pressureBar <= (ch.dangerBar || 7);

  if (ch.status === "SENSOR_FAULT") {
    return {
      pct,
      top: "#e879f9",
      mid: "#a855f7",
      bottom: "#581c87",
      stroke: "#c084fc",
      label: "점검",
    };
  }
  if (!isOpen) {
    return {
      pct,
      top: isDepleted ? "#fb7185" : "#94a3b8",
      mid: isDepleted ? "#e11d48" : "#475569",
      bottom: isDepleted ? "#881337" : "#1e293b",
      stroke: isDepleted ? "#f43f5e" : "#64748b",
      label: isDepleted ? "교체필요" : "대기중",
    };
  }
  if (ch.status === "DANGER" || isDepleted) {
    return {
      pct,
      top: "#fda4af",
      mid: "#f43f5e",
      bottom: "#9f1239",
      stroke: "#fb7185",
      label: "공급중",
    };
  }
  if (ch.status === "WARN" && !isUnusedNormalInPlcMode) {
    return {
      pct,
      top: "#fde68a",
      mid: "#f59e0b",
      bottom: "#92400e",
      stroke: "#fbbf24",
      label: "공급중",
    };
  }
  return {
    pct,
    top: gasColor,
    mid: `${gasColor}dd`,
    bottom: `${gasColor}66`,
    stroke: gasColor,
    label: "공급중",
  };
}

export default function SimpleMonitorView({
  allPairs,
  channels,
  diagnostics,
  unit,
  langMode = "KO",
  warnPressureEnabled = true,
  depletionAlarmMode = "STANDALONE",
  isFullscreen,
  onToggleFullscreen,
  onExitSimpleView,
  onSelectChannel,
}: SimpleMonitorViewProps) {
  const [dateTimeText, setDateTimeText] = useState("");
  const unitLabel = getUnitLabel(unit);

  useEffect(() => {
    const update = () => {
      const now = new Date();
      const days = ["일", "월", "화", "수", "목", "금", "토"];
      const yyyy = now.getFullYear();
      const mm = String(now.getMonth() + 1).padStart(2, "0");
      const dd = String(now.getDate()).padStart(2, "0");
      const day = days[now.getDay()];
      const hh = String(now.getHours()).padStart(2, "0");
      const mi = String(now.getMinutes()).padStart(2, "0");
      const ss = String(now.getSeconds()).padStart(2, "0");
      setDateTimeText(`${yyyy}-${mm}-${dd} (${day}) ${hh}:${mi}:${ss}`);
    };
    update();
    const t = setInterval(update, 1000);
    return () => clearInterval(t);
  }, []);

  const cabinetPairs = allPairs.filter((p) => p.bankNum <= 5);
  const autoPairs = allPairs.filter((p) => p.bankNum >= 6);

  const supplyCount = channels.filter((c) => c.valveState === 0).length;
  const standbyCount = channels.filter((c) => c.valveState === 1).length;
  const attentionChannels = channels.filter(
    (c) =>
      c.status === "DANGER" ||
      c.status === "SENSOR_FAULT" ||
      (c.valveState === 1 && isChannelDepleted(c, depletionAlarmMode))
  );

  const renderGasCard = (pair: BankPairItem) => {
    const { chA, chB } = pair;
    const gasColor = chA.color || "#0ea5e9";
    const activeCh = chA.valveState === 0 ? chA : chB.valveState === 0 ? chB : chA;
    const isAOpen = chA.valveState === 0;
    const isBOpen = chB.valveState === 0;

    const aStyle = getCylinderFillStyle(chA, gasColor, depletionAlarmMode);
    const bStyle = getCylinderFillStyle(chB, gasColor, depletionAlarmMode);

    const isAAlert =
      chA.status === "DANGER" ||
      chA.status === "WARN" ||
      chA.status === "SENSOR_FAULT" ||
      aStyle.label === "교체필요";
    const isBAlert =
      chB.status === "DANGER" ||
      chB.status === "WARN" ||
      chB.status === "SENSOR_FAULT" ||
      bStyle.label === "교체필요";

    const hasDanger = chA.status === "DANGER" || chB.status === "DANGER";
    const hasFault = chA.status === "SENSOR_FAULT" || chB.status === "SENSOR_FAULT";
    const hasReplace = aStyle.label === "교체필요" || bStyle.label === "교체필요";
    const hasWarn = warnPressureEnabled && (chA.status === "WARN" || chB.status === "WARN");

    const gasShortCode = getDisplayGasName(chA, "EN");
    const gasKoreanName = getDisplayGasName(chA, langMode);

    const replaceSideLabel =
      isAAlert && isBAlert ? "좌·우(A/B)" : isAAlert ? "좌측 A" : isBAlert ? "우측 B" : "";

    const isBankUnwired = Boolean(
      depletionAlarmMode === "PLC_LINKED" &&
        (chA.isUnwiredSensor || chB.isUnwiredSensor) &&
        !chA.plcEmptyAlarm &&
        !chB.plcEmptyAlarm
    );
    const isSupplyOff = Boolean(
      diagnostics.plcConnected &&
        !chA.isExternalCabinet &&
        chA.supplySwitchOn === false
    );

    const statusBadge = !diagnostics.plcConnected
      ? {
          label: "⏳ 초기화 중",
          cls: "border-cyan-400/70 bg-gradient-to-b from-cyan-500/30 to-slate-900/85 text-cyan-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.25)] animate-pulse",
        }
      : hasDanger
      ? {
          label: `🚨 위험 (${replaceSideLabel})`,
          cls: "border-rose-400/90 bg-gradient-to-b from-rose-500/40 to-rose-900/70 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.3)] animate-pulse",
        }
      : hasFault
      ? {
          label: `⚡ 점검 (${replaceSideLabel})`,
          cls: "border-purple-400/90 bg-gradient-to-b from-purple-500/40 to-purple-900/70 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.3)]",
        }
      : hasReplace
      ? {
          label: `⚠️ ${replaceSideLabel} 교체필요`,
          cls: "border-rose-400/85 bg-gradient-to-b from-rose-600/45 to-rose-950/85 text-rose-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.25)] animate-pulse",
        }
      : hasWarn
      ? {
          label: `⚠️ 주의 (${replaceSideLabel})`,
          cls: "border-amber-400/90 bg-gradient-to-b from-amber-500/35 to-amber-900/70 text-amber-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.3)]",
        }
      : isBankUnwired
      ? {
          label: "✅ 정상 (미사용)",
          cls: "border-emerald-400/60 bg-gradient-to-b from-emerald-500/20 to-slate-900/85 text-emerald-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.2)]",
        }
      : isSupplyOff
      ? {
          label: "⏸️ 공급차단 (정상)",
          cls: "border-sky-400/60 bg-gradient-to-b from-sky-500/25 to-slate-900/85 text-sky-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.2)]",
        }
      : {
          label: "✅ 정상",
          cls: "border-emerald-400/70 bg-gradient-to-b from-emerald-500/30 to-emerald-950/80 text-emerald-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.25)]",
        };

    return (
      <div
        key={pair.bankId}
        onClick={() => onSelectChannel?.(activeCh)}
        className={`h-full min-w-0 cursor-pointer flex flex-col justify-between rounded-2xl border-2 p-[clamp(0.45rem,0.7vw,1.2rem)] text-center transition-all hover:brightness-110 ${
          hasDanger
            ? "border-rose-500 bg-gradient-to-b from-rose-950/70 via-slate-900 to-slate-950 ring-1 ring-rose-500/70"
            : hasFault
            ? "border-purple-500 bg-gradient-to-b from-purple-950/60 via-slate-900 to-slate-950"
            : "bg-gradient-to-b from-[#0e203d] via-[#091529] to-[#040a16]"
        }`}
        style={{
          borderColor: hasDanger || hasFault ? undefined : `${gasColor}dd`,
          borderTopWidth: "6px",
          boxShadow:
            hasDanger || hasFault
              ? "0 10px 25px rgba(0,0,0,0.6)"
              : `inset 0 1px 0 rgba(255,255,255,0.14), 0 8px 24px ${gasColor}28, 0 10px 20px rgba(0,0,0,0.55)`,
        }}
      >
        {/* 상단: 영문코드(좌측) + 한글 가스명(가로 중앙) / 공급압력 텍스트(좌측) + 수치(가로 중앙) */}
        <div
          className="space-y-1 border-b border-dashed pb-[clamp(0.3rem,0.5vh,0.8rem)]"
          style={{ borderBottomColor: `${gasColor}66` }}
        >
          <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-1 min-w-0">
            <span
              className="justify-self-start whitespace-nowrap rounded-md px-[clamp(0.35rem,0.5vw,0.9rem)] py-[clamp(0.1rem,0.18vw,0.35rem)] font-mono text-[clamp(0.6rem,0.72vw,1.25rem)] font-black text-slate-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.45),0_2px_6px_rgba(0,0,0,0.4)]"
              style={{ backgroundColor: gasColor }}
            >
              {gasShortCode || chA.gasCode}
            </span>
            <span className="justify-self-center text-center text-[clamp(0.85rem,1.05vw,1.95rem)] font-black text-white tracking-tight drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)] whitespace-nowrap">
              {gasKoreanName}
            </span>
            <span aria-hidden="true" />
          </div>

          <div className="pt-0.5 grid grid-cols-[1fr_auto_1fr] items-baseline gap-1 min-w-0">
            <span className="justify-self-start text-[clamp(0.65rem,0.75vw,1.35rem)] font-extrabold text-slate-200 whitespace-nowrap">
              공급압력
            </span>
            <span
              className="justify-self-center font-mono text-[clamp(1.1rem,1.55vw,2.9rem)] font-black tabular-nums leading-none whitespace-nowrap drop-shadow-[0_2px_6px_rgba(0,0,0,0.85)]"
              style={{ color: hasDanger ? "#fda4af" : "#ffffff" }}
            >
              {activeCh.status === "SENSOR_FAULT"
                ? "점검"
                : formatPressureByUnit(activeCh.pressureBar, unit, activeCh.maxBar)}
              <span
                className="ml-0.5 text-[clamp(0.68rem,0.85vw,1.5rem)] font-black"
                style={{ color: hasDanger ? "#fb7185" : gasColor }}
              >
                {activeCh.status === "SENSOR_FAULT" ? "" : unitLabel}
              </span>
            </span>
            <span aria-hidden="true" />
          </div>
        </div>

        {/* 중앙: 3D 입체 실린더 2기 + 알람 시 모서리 플로팅 '좌측 A' / '우측 B' 배지 (실린더 밀림·글자 꺾임 제로) */}
        <div className="relative my-1 flex flex-1 items-center justify-center gap-[clamp(0.5rem,1.1vw,2rem)] min-h-0">
          {isAAlert && (
            <div className="pointer-events-none absolute left-0 top-1/2 -translate-y-1/2 z-10 flex flex-col items-center justify-center rounded-xl border border-rose-400/90 bg-rose-950/90 px-[clamp(0.3rem,0.4vw,0.7rem)] py-[clamp(0.25rem,0.35vw,0.6rem)] text-white shadow-[0_0_14px_rgba(244,63,94,0.65)] animate-pulse whitespace-nowrap">
              <span className="text-[clamp(0.6rem,0.68vw,1.15rem)] font-black leading-none">
                좌측
              </span>
              <span className="font-mono text-[clamp(0.8rem,0.95vw,1.6rem)] font-black text-amber-300 leading-none mt-0.5">
                A
              </span>
            </div>
          )}
          <ThreeCylinderCanvas
            ch={chA}
            gasColor={gasColor}
            depletionAlarmMode={depletionAlarmMode}
            containerClassName="h-[clamp(62px,13.5vh,250px)] w-auto"
          />
          <ThreeCylinderCanvas
            ch={chB}
            gasColor={gasColor}
            depletionAlarmMode={depletionAlarmMode}
            containerClassName="h-[clamp(62px,13.5vh,250px)] w-auto"
          />
          {isBAlert && (
            <div className="pointer-events-none absolute right-0 top-1/2 -translate-y-1/2 z-10 flex flex-col items-center justify-center rounded-xl border border-rose-400/90 bg-rose-950/90 px-[clamp(0.3rem,0.4vw,0.7rem)] py-[clamp(0.25rem,0.35vw,0.6rem)] text-white shadow-[0_0_14px_rgba(244,63,94,0.65)] animate-pulse whitespace-nowrap">
              <span className="text-[clamp(0.6rem,0.68vw,1.15rem)] font-black leading-none">
                우측
              </span>
              <span className="font-mono text-[clamp(0.8rem,0.95vw,1.6rem)] font-black text-amber-300 leading-none mt-0.5">
                B
              </span>
            </div>
          )}
        </div>

        {/* 하단: 3D 그라데이션 공급중 / 대기중 알약 + 종합 상태 */}
        <div className="space-y-[clamp(0.22rem,0.35vh,0.55rem)] shrink-0">
          <div className="grid grid-cols-2 gap-1.5">
            <span
              className={`rounded-xl py-[clamp(0.24rem,0.38vh,0.65rem)] text-[clamp(0.68rem,0.82vw,1.4rem)] font-black whitespace-nowrap transition-all ${
                aStyle.label === "점검"
                  ? "border border-purple-400/70 bg-gradient-to-b from-purple-600 to-purple-950 text-white"
                  : isAOpen
                  ? "bg-gradient-to-b from-emerald-400 to-emerald-600 text-slate-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.5),0_3px_10px_rgba(16,185,129,0.5)]"
                  : aStyle.label === "교체필요"
                  ? "border border-rose-400/70 bg-gradient-to-b from-rose-700 to-rose-950 text-white"
                  : "border border-slate-600/80 bg-gradient-to-b from-slate-800 to-slate-950 text-slate-200"
              }`}
            >
              {aStyle.label}
            </span>
            <span
              className={`rounded-xl py-[clamp(0.24rem,0.38vh,0.65rem)] text-[clamp(0.68rem,0.82vw,1.4rem)] font-black whitespace-nowrap transition-all ${
                bStyle.label === "점검"
                  ? "border border-purple-400/70 bg-gradient-to-b from-purple-600 to-purple-950 text-white"
                  : isBOpen
                  ? "bg-gradient-to-b from-emerald-400 to-emerald-600 text-slate-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.5),0_3px_10px_rgba(16,185,129,0.5)]"
                  : bStyle.label === "교체필요"
                  ? "border border-rose-400/70 bg-gradient-to-b from-rose-700 to-rose-950 text-white"
                  : "border border-slate-600/80 bg-gradient-to-b from-slate-800 to-slate-950 text-slate-200"
              }`}
            >
              {bStyle.label}
            </span>
          </div>
          <div
            className={`rounded-xl border py-[clamp(0.25rem,0.38vh,0.65rem)] text-[clamp(0.7rem,0.85vw,1.45rem)] font-black whitespace-nowrap ${statusBadge.cls}`}
          >
            {statusBadge.label}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div
      className={`flex flex-col justify-between gap-[clamp(0.4rem,0.75vh,0.9rem)] rounded-2xl border border-cyan-500/45 bg-gradient-to-b from-[#05152e] via-[#071c3d] to-[#020814] p-[clamp(0.45rem,0.85vw,1.35rem)] shadow-[0_0_50px_rgba(6,182,212,0.16)] ${
        isFullscreen ? "min-h-full lg:h-full lg:overflow-hidden" : "min-h-[82vh]"
      }`}
    >
      {/* 1. 상단 전용 헤더: YG-1 CO., LTD. 공식 로고 | 가스 모니터링 시스템 | 인천 제2공장 + 대형 날짜·시간 */}
      <header className="flex flex-wrap items-center justify-between gap-2.5 shrink-0 rounded-2xl border border-cyan-400/35 bg-gradient-to-r from-slate-950/95 via-[#071836]/95 to-slate-950/95 px-4 sm:px-6 py-[clamp(0.4rem,0.6vh,1.1rem)] shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_6px_20px_rgba(0,0,0,0.45)]">
        <div className="flex flex-wrap items-center gap-2.5 sm:gap-4">
          <YgOneLogo />
          <span className="hidden sm:inline-block h-[clamp(1.1rem,1.35vw,2.3rem)] w-0.5 rounded-full bg-gradient-to-b from-cyan-400 to-blue-600" />
          <span className="text-[clamp(1rem,1.2vw,2.2rem)] font-black tracking-tight bg-gradient-to-r from-cyan-300 via-sky-200 to-white bg-clip-text text-transparent">
            가스 모니터링 시스템
          </span>
          <span className="hidden md:inline-block h-5 w-px bg-slate-700" />
          <span className="rounded-xl border border-cyan-400/45 bg-gradient-to-b from-cyan-500/25 to-blue-900/40 px-[clamp(0.65rem,0.85vw,1.5rem)] py-[clamp(0.2rem,0.28vw,0.5rem)] text-[clamp(0.8rem,0.95vw,1.7rem)] font-black text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.2)]">
            인천 제2공장
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-2 rounded-xl border border-cyan-400/40 bg-slate-950/90 px-3 py-1 font-mono text-[clamp(0.8rem,0.95vw,1.7rem)] font-black text-white shadow-inner">
            <span className="text-cyan-300">📅</span>
            <span className="tabular-nums">{dateTimeText || "----"}</span>
          </div>
          <button
            type="button"
            onClick={onToggleFullscreen}
            className="rounded-xl border border-cyan-400/60 bg-gradient-to-b from-cyan-500 to-blue-600 px-3 py-1.5 text-[clamp(0.72rem,0.82vw,1.35rem)] font-black text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.35),0_4px_12px_rgba(6,182,212,0.35)] hover:brightness-110 transition-all"
          >
            {isFullscreen ? "✕ 종료" : "⛶ 전체화면"}
          </button>
          <button
            type="button"
            onClick={onExitSimpleView}
            className="rounded-xl border border-slate-600 bg-gradient-to-b from-slate-800 to-slate-900 px-3 py-1.5 text-[clamp(0.72rem,0.82vw,1.35rem)] font-extrabold text-slate-100 hover:bg-slate-700 transition-all"
          >
            ↩ 기본뷰
          </button>
        </div>
      </header>

      {/* 2. 중앙 2단 3D 가스 모니터링 그리드 (1단: 가스캐비닛 5종 / 2단: 오토체인지 6종 — 1024px 이상에서 2줄 고정) */}
      <div className="grid flex-1 min-h-0 gap-[clamp(0.4rem,0.75vh,0.9rem)] lg:grid-rows-2">
        <div className="grid min-h-0 grid-cols-1 gap-[clamp(0.4rem,0.7vw,1.1rem)] sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5">
          {cabinetPairs.map(renderGasCard)}
        </div>

        <div className="grid min-h-0 grid-cols-1 gap-[clamp(0.4rem,0.7vw,1.1rem)] sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-6">
          {autoPairs.map(renderGasCard)}
        </div>
      </div>

      {/* 3. 하단 4가지 핵심 설비 요약 (4칸 동일 높이 1줄 고정 + 4K 유체 폰트) */}
      <footer className="grid grid-cols-1 gap-[clamp(0.4rem,0.7vw,1.1rem)] sm:grid-cols-2 lg:grid-cols-4 shrink-0">
        <div className="flex items-center gap-3 rounded-2xl border border-cyan-400/35 bg-gradient-to-b from-slate-900/95 to-slate-950 px-3.5 sm:px-4 py-[clamp(0.38rem,0.55vh,0.95rem)] shadow-[inset_0_1px_0_rgba(255,255,255,0.1)]">
          <span className="text-[clamp(1.25rem,1.5vw,2.4rem)] shrink-0">📡</span>
          <div className="min-w-0">
            <div className="text-[clamp(0.68rem,0.72vw,1.15rem)] font-bold text-slate-300">
              PLC 통신 상태
            </div>
            <div
              className={`truncate text-[clamp(0.76rem,0.9vw,1.55rem)] font-black leading-tight ${
                diagnostics.plcConnected ? "text-emerald-300" : "text-rose-400"
              }`}
            >
              {diagnostics.plcConnected
                ? `정상 연결 (${String(diagnostics.protocol || "MODBUS").split(" ")[0]} · ${Math.round(Number(diagnostics.latencyMs || 0))}ms)`
                : "통신 재연결 대기중"}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3 rounded-2xl border border-cyan-400/35 bg-gradient-to-b from-slate-900/95 to-slate-950 px-3.5 sm:px-4 py-[clamp(0.38rem,0.55vh,0.95rem)] shadow-[inset_0_1px_0_rgba(255,255,255,0.1)]">
          <span className="text-[clamp(1.25rem,1.5vw,2.4rem)] shrink-0">🟢</span>
          <div className="min-w-0">
            <div className="text-[clamp(0.68rem,0.72vw,1.15rem)] font-bold text-slate-300">
              전체 가동 현황
            </div>
            <div className="truncate text-[clamp(0.76rem,0.9vw,1.55rem)] font-black text-white leading-tight">
              {allPairs.length}종 가스 (공급 {supplyCount} · 대기 {standbyCount})
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3 rounded-2xl border border-cyan-400/35 bg-gradient-to-b from-slate-900/95 to-slate-950 px-3.5 sm:px-4 py-[clamp(0.38rem,0.55vh,0.95rem)] shadow-[inset_0_1px_0_rgba(255,255,255,0.1)]">
          <span className="text-[clamp(1.25rem,1.5vw,2.4rem)] shrink-0">🛡️</span>
          <div className="min-w-0">
            <div className="text-[clamp(0.68rem,0.72vw,1.15rem)] font-bold text-slate-300">
              무중단 자동절체 인터록
            </div>
            <div className="truncate text-[clamp(0.76rem,0.9vw,1.55rem)] font-black text-cyan-300 leading-tight">
              {diagnostics.plcConnected ? "정상 감시중 (350ms)" : "조작 안전 잠금중"}
            </div>
          </div>
        </div>

        <div
          onClick={() => {
            if (attentionChannels[0]) onSelectChannel?.(attentionChannels[0]);
          }}
          className={`flex items-center gap-3 rounded-2xl border px-3.5 sm:px-4 py-[clamp(0.38rem,0.55vh,0.95rem)] shadow-[inset_0_1px_0_rgba(255,255,255,0.1)] ${
            attentionChannels.length > 0
              ? "cursor-pointer border-rose-500/80 bg-gradient-to-b from-rose-950/70 to-slate-950 hover:brightness-110"
              : "border-cyan-400/35 bg-gradient-to-b from-slate-900/95 to-slate-950"
          }`}
        >
          <span className="text-[clamp(1.25rem,1.5vw,2.4rem)] shrink-0">
            {attentionChannels.length > 0 ? "🚨" : "✅"}
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[clamp(0.68rem,0.72vw,1.15rem)] font-bold text-slate-300">
              <span>설비 특이사항</span>
              <span
                className={`rounded px-1.5 py-0.5 text-[clamp(0.55rem,0.58vw,0.9rem)] font-extrabold ${
                  depletionAlarmMode === "PLC_LINKED"
                    ? "bg-emerald-500/20 text-emerald-300 border border-emerald-400/40"
                    : "bg-amber-500/20 text-amber-300 border border-amber-400/40"
                }`}
              >
                {depletionAlarmMode === "PLC_LINKED" ? "PLC연동" : "단독"}
              </span>
            </div>
            <div
              className={`truncate text-[clamp(0.76rem,0.9vw,1.55rem)] font-black leading-tight ${
                attentionChannels.length > 0 ? "text-rose-300" : "text-emerald-300"
              }`}
            >
              {attentionChannels.length > 0
                ? `교체·점검 ${attentionChannels.length}건 (클릭)`
                : "전 뱅크 이상 없음"}
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
