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
  formatChannelPressure,
  formatPressureByUnit,
  getCylinderOperationStatus,
  getDisplayGasName,
  getGasPhysicsMeta,
  getOperationStatusLabel,
  getUnitLabel,
  isChannelDepleted,
} from "./types";
import { BankPairItem } from "./GasFilterBar";
import ThreeBankAssemblyCanvas from "./ThreeBankAssemblyCanvas";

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
  virtualDataEnabled?: boolean;
  onToggleVirtualData?: () => void;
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
  depletionAlarmMode: DepletionAlarmMode = "STANDALONE",
  forceUnavailable = false
) {
  const phys = getGasPhysicsMeta(ch.gasCode, ch.pressureBar, ch.maxBar);
  const isOpen = ch.valveState === 0;
  const isDepleted = isChannelDepleted(ch, depletionAlarmMode);
  const isUnusedNormalInPlcMode =
    depletionAlarmMode === "PLC_LINKED" &&
    !ch.plcEmptyAlarm &&
    ch.pressureBar <= (ch.dangerBar || 7);

  const pressureUnavailable = Boolean(forceUnavailable || ch.pressureUnavailable);
  const pct = pressureUnavailable ? 0 : phys.realMassPct;

  // 소진경보(단독) 모드의 사용자 지정 운영 상태는 실측 미수신 중에도 우선 표시
  const opStatus = getCylinderOperationStatus(ch, depletionAlarmMode);
  if (opStatus === "UNUSED") {
    return {
      pct,
      top: "#64748b",
      mid: "#334155",
      bottom: "#0f172a",
      stroke: "#64748b",
      label: "미사용",
    };
  }
  if (opStatus === "MAINTENANCE") {
    return {
      pct,
      top: "#c084fc",
      mid: "#9333ea",
      bottom: "#4c1d95",
      stroke: "#c084fc",
      label: "점검중",
    };
  }

  // 압력값이 없는 상태(모의 PLC 수신 차단 · 가상데이터 OFF · PLC 미연결) → 중립 회색 '실측대기'
  if (pressureUnavailable) {
    return {
      pct: 0,
      top: "#475569",
      mid: "#334155",
      bottom: "#1e293b",
      stroke: "#64748b",
      label: "실측대기",
    };
  }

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
  virtualDataEnabled = false,
  onToggleVirtualData,
}: SimpleMonitorViewProps) {
  const [dateTimeText, setDateTimeText] = useState("");
  const unitLabel = getUnitLabel(unit);

  // 실측 데이터가 실제로 들어오는 상태인지(실물 PLC 수신 중 또는 가상데이터 ON).
  //  · 가상데이터 OFF + PLC 미연결이면 브릿지·클라이언트에 남은 옛 압력값이 있어도 '실측대기'로 표시합니다.
  const dataLinkActive = Boolean(diagnostics.plcConnected || virtualDataEnabled);
  const isWaitingMeasure = !dataLinkActive;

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

  const supplyCount = isWaitingMeasure
    ? 0
    : channels.filter(
        (c) =>
          c.valveState === 0 &&
          !c.pressureUnavailable &&
          getCylinderOperationStatus(c, depletionAlarmMode) === "NORMAL"
      ).length;
  const standbyCount = isWaitingMeasure
    ? 0
    : channels.filter(
        (c) =>
          c.valveState === 1 &&
          !c.pressureUnavailable &&
          getCylinderOperationStatus(c, depletionAlarmMode) === "NORMAL"
      ).length;
  const attentionChannels = isWaitingMeasure
    ? []
    : channels.filter(
        (c) =>
          !c.pressureUnavailable &&
          getCylinderOperationStatus(c, depletionAlarmMode) === "NORMAL" &&
          (c.status === "DANGER" ||
            c.status === "SENSOR_FAULT" ||
            (c.valveState === 1 && isChannelDepleted(c, depletionAlarmMode)))
      );

  const renderGasCard = (pair: BankPairItem) => {
    const { chA, chB } = pair;
    const gasColor = chA.color || "#0ea5e9";
    const aUnavailable = isWaitingMeasure || Boolean(chA.pressureUnavailable);
    const bUnavailable = isWaitingMeasure || Boolean(chB.pressureUnavailable);
    const aInService = getCylinderOperationStatus(chA, depletionAlarmMode) === "NORMAL";
    const bInService = getCylinderOperationStatus(chB, depletionAlarmMode) === "NORMAL";
    // 점검중·미사용·실측대기 실린더는 밸브가 열려 있어도 공급중으로 표시하지 않습니다.
    const isAOpen = chA.valveState === 0 && aInService && !aUnavailable;
    const isBOpen = chB.valveState === 0 && bInService && !bUnavailable;
    // 공급압력 표시 채널: 실제 공급중인 실린더 우선 (점검중·미사용·실측대기 실린더는 후순위)
    const activeCh =
      isAOpen && !aUnavailable
        ? chA
        : isBOpen && !bUnavailable
        ? chB
        : aInService && !aUnavailable
        ? chA
        : bInService && !bUnavailable
        ? chB
        : chA;
    const activeUnavailable =
      aUnavailable && bUnavailable ? true : Boolean(activeCh.pressureUnavailable) || isWaitingMeasure;

    const aStyle = getCylinderFillStyle(chA, gasColor, depletionAlarmMode, aUnavailable);
    const bStyle = getCylinderFillStyle(chB, gasColor, depletionAlarmMode, bUnavailable);

    // 점검중·사용안함 실린더는 교체필요(소진) 알람 대상에서 제외
    const aOutOfService =
      getCylinderOperationStatus(chA, depletionAlarmMode) !== "NORMAL";
    const bOutOfService =
      getCylinderOperationStatus(chB, depletionAlarmMode) !== "NORMAL";
    const aOpLabel = aOutOfService ? aStyle.label : "";
    const bOpLabel = bOutOfService ? bStyle.label : "";

    const isAAlert =
      !aOutOfService &&
      !aUnavailable &&
      (chA.status === "DANGER" ||
        chA.status === "WARN" ||
        chA.status === "SENSOR_FAULT" ||
        aStyle.label === "교체필요");
    const isBAlert =
      !bOutOfService &&
      !bUnavailable &&
      (chB.status === "DANGER" ||
        chB.status === "WARN" ||
        chB.status === "SENSOR_FAULT" ||
        bStyle.label === "교체필요");

    const hasDanger =
      (!aUnavailable && !aOutOfService && chA.status === "DANGER") ||
      (!bUnavailable && !bOutOfService && chB.status === "DANGER");
    const hasFault =
      (!aUnavailable && !aOutOfService && chA.status === "SENSOR_FAULT") ||
      (!bUnavailable && !bOutOfService && chB.status === "SENSOR_FAULT");
    const hasReplace =
      (!aUnavailable && aStyle.label === "교체필요") ||
      (!bUnavailable && bStyle.label === "교체필요");
    const hasWarn =
      warnPressureEnabled &&
      ((!aUnavailable && !aOutOfService && chA.status === "WARN") ||
        (!bUnavailable && !bOutOfService && chB.status === "WARN"));

    // A/B 둘 다 점검중·사용안함이면 뱅크 상태를 [점검중 / 미사용]으로 표시
    const bothOutOfService = aOutOfService && bOutOfService;
    const bankOutOfServiceLabel =
      aOpLabel === bOpLabel ? aOpLabel : `${aOpLabel}·${bOpLabel}`;
    const outOfServiceSuffix = bothOutOfService
      ? ""
      : aOutOfService
      ? ` (A ${aOpLabel})`
      : bOutOfService
      ? ` (B ${bOpLabel})`
      : "";

    const activeOpStatus = getCylinderOperationStatus(activeCh, depletionAlarmMode);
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
      // PLC연동 모드에서만 PLC 가스공급스위치 비트로 '공급차단' 표시
      //  · 단독 모드에서는 PLC 비트와 무관하게 압력·밸브 상태 기준으로 판정한다
      depletionAlarmMode === "PLC_LINKED" &&
        diagnostics.plcConnected &&
        !chA.isExternalCabinet &&
        chA.supplySwitchOn === false
    );

    const mockBlockedHere = Boolean(
      (chA.pressureUnavailable || chB.pressureUnavailable) && !isWaitingMeasure
    );
    const statusBadge = mockBlockedHere
      ? {
          label: diagnostics.isMockPlc
            ? "🚫 가상데이터 OFF · 모의 PLC 차단"
            : "🚫 가상데이터 OFF · 실측대기",
          cls: "border-amber-400/70 bg-gradient-to-b from-amber-500/25 to-slate-900/85 text-amber-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.2)]",
        }
      : isWaitingMeasure
      ? {
          label: "⏳ 실측대기 (PLC 미연결)",
          cls: "border-amber-400/70 bg-gradient-to-b from-amber-500/25 to-slate-950 text-amber-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.2)]",
        }
      : !diagnostics.plcConnected
      ? {
          label: "🧪 시뮬레이션 모드",
          cls: "border-sky-400/70 bg-gradient-to-b from-sky-500/30 to-slate-900/85 text-sky-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.25)]",
        }
      : bothOutOfService
      ? {
          label: `⏸️ ${bankOutOfServiceLabel}`,
          cls: "border-slate-500/70 bg-gradient-to-b from-slate-700/60 to-slate-950 text-slate-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]",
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
          label: "⏸️ 공급차단",
          cls: "border-sky-400/60 bg-gradient-to-b from-sky-500/25 to-slate-900/85 text-sky-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.2)]",
        }
      : {
          label: `✅ 정상${outOfServiceSuffix}`,
          cls: "border-emerald-400/70 bg-gradient-to-b from-emerald-500/30 to-emerald-950/80 text-emerald-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.25)]",
        };

    const pillCls = (label: string, isOpen: boolean) =>
      label === "미사용"
        ? "border border-slate-500/70 bg-gradient-to-b from-slate-700/90 to-slate-950 text-slate-300"
        : label === "점검중" || label === "점검"
        ? "border border-purple-400/80 bg-gradient-to-b from-purple-500 to-purple-950 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.25)]"
        : label === "실측대기"
        ? "border border-amber-400/60 bg-gradient-to-b from-amber-500/25 to-slate-950 text-amber-200"
        : isOpen
        ? "bg-gradient-to-b from-emerald-400 to-emerald-600 text-slate-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.5),0_3px_10px_rgba(16,185,129,0.5)]"
        : label === "교체필요"
        ? "border border-rose-400/70 bg-gradient-to-b from-rose-600 to-rose-950 text-white"
        : "border border-slate-600/80 bg-gradient-to-b from-slate-800 to-slate-950 text-slate-200";

    return (
      <div
        key={pair.bankId}
        onClick={() => onSelectChannel?.(activeCh)}
        className={`h-full min-w-0 cursor-pointer flex flex-col rounded-2xl border-2 px-[clamp(0.35rem,0.55vw,0.9rem)] pt-[clamp(0.3rem,0.45vh,0.7rem)] pb-[clamp(0.35rem,0.55vh,0.8rem)] text-center transition-all hover:brightness-110 ${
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
          className="shrink-0 space-y-0.5 border-b border-dashed pb-[clamp(0.2rem,0.35vh,0.55rem)]"
          style={{ borderBottomColor: `${gasColor}66` }}
        >
          <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-1 min-w-0">
            <span
              className="justify-self-start whitespace-nowrap rounded-md px-[clamp(0.35rem,0.5vw,0.85rem)] py-[clamp(0.08rem,0.15vw,0.3rem)] font-mono text-[clamp(0.62rem,0.75vw,1.3rem)] font-black text-slate-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.45),0_2px_6px_rgba(0,0,0,0.4)]"
              style={{ backgroundColor: gasColor }}
            >
              {gasShortCode || chA.gasCode}
            </span>
            <span className="min-w-0 max-w-full justify-self-center text-center text-[clamp(0.92rem,1.12vw,2.05rem)] font-black leading-tight text-white tracking-tight drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)] whitespace-normal break-words xl:whitespace-nowrap">
              {gasKoreanName}
            </span>
            <span aria-hidden="true" />
          </div>

          <div className="grid grid-cols-[1fr_auto_1fr] items-baseline gap-1 min-w-0">
            <span className="justify-self-start text-[clamp(0.62rem,0.72vw,1.25rem)] font-extrabold text-slate-300 whitespace-nowrap">
              공급압력
            </span>
            <span
              className="justify-self-center font-mono text-[clamp(1.2rem,1.72vw,3.2rem)] font-black tabular-nums leading-none whitespace-nowrap drop-shadow-[0_2px_6px_rgba(0,0,0,0.85)]"
              style={{ color: hasDanger ? "#fda4af" : "#ffffff" }}
            >
              {activeOpStatus === "UNUSED"
                ? "미사용"
                : activeOpStatus === "MAINTENANCE"
                ? "점검"
                : activeUnavailable
                ? "--.-"
                : activeCh.status === "SENSOR_FAULT"
                ? "점검"
                : formatChannelPressure(activeCh, unit)}
              <span
                className="ml-0.5 text-[clamp(0.7rem,0.88vw,1.55rem)] font-black"
                style={{ color: hasDanger ? "#fb7185" : gasColor }}
              >
                {activeOpStatus !== "NORMAL" || activeUnavailable || activeCh.status === "SENSOR_FAULT"
                  ? ""
                  : unitLabel}
              </span>
            </span>
            <span aria-hidden="true" />
          </div>
        </div>

        {/* 중앙: 3D 통합 가스 공급 유닛 (상단 레귤레이터·게이지 + 연결 배관·유체 흐름 + A/B 입체 실린더) — 카드 여백 없이 꽉 채움
            · 모바일(lg 미만): 세로 '2줄 고정'이 없으므로 최소 높이를 확보해 실린더가 0px로 찌그러지지 않게 함
            · PC(lg 이상): 기존처럼 flex-1 + min-h-0 으로 2줄 카드 높이에 꽉 맞춤 */}
        <div className="relative flex flex-1 items-center justify-center min-h-[210px] sm:min-h-[230px] lg:min-h-0 py-[clamp(0.1rem,0.2vh,0.35rem)]">
          {isAAlert && (
            <div className="pointer-events-none absolute left-0 top-1/2 z-10 flex -translate-y-1/2 flex-col items-center justify-center rounded-lg border border-rose-400/90 bg-rose-950/90 px-[clamp(0.25rem,0.32vw,0.55rem)] py-[clamp(0.18rem,0.26vw,0.45rem)] text-white shadow-[0_0_14px_rgba(244,63,94,0.65)] animate-pulse whitespace-nowrap">
              <span className="text-[clamp(0.55rem,0.6vw,1rem)] font-black leading-none">
                좌측
              </span>
              <span className="mt-0.5 font-mono text-[clamp(0.75rem,0.85vw,1.45rem)] font-black text-amber-300 leading-none">
                A
              </span>
            </div>
          )}
          <ThreeBankAssemblyCanvas
            chA={chA}
            chB={chB}
            gasColor={gasColor}
            depletionAlarmMode={depletionAlarmMode}
            dataUnavailable={isWaitingMeasure}
            containerClassName="h-full w-full"
          />
          {isBAlert && (
            <div className="pointer-events-none absolute right-0 top-1/2 z-10 flex -translate-y-1/2 flex-col items-center justify-center rounded-lg border border-rose-400/90 bg-rose-950/90 px-[clamp(0.25rem,0.32vw,0.55rem)] py-[clamp(0.18rem,0.26vw,0.45rem)] text-white shadow-[0_0_14px_rgba(244,63,94,0.65)] animate-pulse whitespace-nowrap">
              <span className="text-[clamp(0.55rem,0.6vw,1rem)] font-black leading-none">
                우측
              </span>
              <span className="mt-0.5 font-mono text-[clamp(0.75rem,0.85vw,1.45rem)] font-black text-amber-300 leading-none">
                B
              </span>
            </div>
          )}
        </div>

        {/* 하단: 3D 그라데이션 공급중 / 대기중 / 점검중 / 미사용 알약 + 종합 상태 */}
        <div className="shrink-0 space-y-[clamp(0.18rem,0.3vh,0.45rem)]">
          <div className="grid grid-cols-2 gap-[clamp(0.2rem,0.35vw,0.5rem)]">
            <span
              className={`flex items-center justify-center gap-1 rounded-xl py-[clamp(0.28rem,0.44vh,0.7rem)] text-[clamp(0.78rem,0.95vw,1.7rem)] font-black leading-none whitespace-nowrap transition-all ${pillCls(
                aStyle.label,
                isAOpen
              )}`}
            >
              <span className="font-mono text-[0.82em] opacity-80">A</span>
              {aStyle.label}
            </span>
            <span
              className={`flex items-center justify-center gap-1 rounded-xl py-[clamp(0.28rem,0.44vh,0.7rem)] text-[clamp(0.78rem,0.95vw,1.7rem)] font-black leading-none whitespace-nowrap transition-all ${pillCls(
                bStyle.label,
                isBOpen
              )}`}
            >
              <span className="font-mono text-[0.82em] opacity-80">B</span>
              {bStyle.label}
            </span>
          </div>
          <div
            className={`rounded-xl border py-[clamp(0.26rem,0.42vh,0.68rem)] text-[clamp(0.8rem,0.98vw,1.75rem)] font-black leading-tight whitespace-nowrap ${statusBadge.cls}`}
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
          {diagnostics.isMockPlc && (
            <span className="rounded-xl border border-amber-400/60 bg-amber-400/15 px-[clamp(0.5rem,0.6vw,1rem)] py-[clamp(0.15rem,0.22vw,0.4rem)] text-[clamp(0.68rem,0.75vw,1.25rem)] font-black text-amber-300">
              (모의 PLC · {diagnostics.plcIp || "127.0.0.1"})
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onToggleVirtualData && (
            <button
              type="button"
              onClick={onToggleVirtualData}
              title="가상 시뮬레이션 데이터 출력 여부를 전환합니다 (초기값 OFF)"
              className={`rounded-xl border px-3 py-1.5 text-[clamp(0.72rem,0.82vw,1.35rem)] font-extrabold transition-all ${
                virtualDataEnabled
                  ? "border-amber-400/70 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30"
                  : "border-slate-600 bg-slate-800 text-slate-200 hover:bg-slate-700"
              }`}
            >
              {virtualDataEnabled ? "🧪 가상데이터 ON (끄기)" : "🚫 가상데이터 OFF (실측대기)"}
            </button>
          )}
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

      {/* 2. 중앙 2단 3D 가스 모니터링 그리드 (1단: 가스캐비닛 5종 / 2단: 오토체인지 6종)
          · PC(1024px 이상): flex-1 + 2줄 고정(기존 유지)  · 모바일·태블릿: 카드가 세로로 쌓이며 스크롤되도록 높이를 내용에 맡김 */}
      <div className="grid gap-[clamp(0.4rem,0.75vh,0.9rem)] lg:flex-1 lg:min-h-0 lg:grid-rows-2">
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
                diagnostics.mockPlcBlocked
                  ? "text-amber-300"
                  : diagnostics.plcConnected
                    ? "text-emerald-300"
                    : "text-rose-400"
              }`}
            >
              {diagnostics.mockPlcBlocked
                ? `🚫 모의 PLC 차단 · 가상데이터 OFF (${diagnostics.plcIp || "127.0.0.1"})`
                : diagnostics.plcConnected
                ? `정상 연결 (${String(diagnostics.protocol || "MODBUS").split(" ")[0]} · ${Math.round(Number(diagnostics.latencyMs || 0))}ms)${diagnostics.isMockPlc ? " · 모의 PLC" : ""}`
                : diagnostics.isMockPlc
                  ? `모의 PLC 연결 대기 (${diagnostics.plcIp || "127.0.0.1"})`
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
              {allPairs.length}종 가스{" "}
              {isWaitingMeasure ? (
                <span className="text-amber-300">· 실측대기</span>
              ) : (
                `(공급 ${supplyCount} · 대기 ${standbyCount})`
              )}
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
                : isWaitingMeasure
                ? "실측대기 (측정값 없음)"
                : "전 뱅크 이상 없음"}
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
