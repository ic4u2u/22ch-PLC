"use client";

/**
 * 파일명: src/components/dashboard/SimpleMonitorView.tsx
 * 역할: [✨ 간편모니터링 화면보기] — 와이지원(YG-1) 인천 제2공장 전용 2단 3D 입체 & 가스 고유 컬러 전광판 뷰
 *  - 상단: YG-1 공식 심볼 로고 + 와이지원 | 가스 모니터링 시스템 | 인천 제2공장 + 대형 날짜·시간
 *  - 중앙 2단: 1단(가스캐비닛 5뱅크) + 2단(오토체인지 6뱅크) — 3D 입체 가스통 + 그라데이션 + 고시인성 텍스트
 *  - 하단: 가로 폭에 맞춘 대형 4대 핵심 설비 지표(PLC 통신, 가동 현황, 안전 인터록, 설비 특이사항)
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  BankConfig,
  CabinetStartMode,
  ChannelData,
  CylinderOperationStatus,
  DepletionAlarmMode,
  DiagnosticsData,
  LanguageMode,
  PressureUnit,
  formatChannelPressure,
  formatPressureByUnit,
  getCabinetStartModeLabel,
  getCylinderDisplayState,
  getCylinderOperationStatus,
  getCylinderPressureAlert,
  getDisplayGasName,
  getPressureCardTone,
  getOperationStatusLabel,
  getOperationStatusOptionLabel,
  getPressurePercent,
  getUnitLabel,
  OVERCHARGE_CARD_CLASS,
  pickActiveSupplyChannel,
  resolveCabinetStartMode,
  SENSOR_LIMIT_CARD_CLASS,
  shouldHighlightSupplyPressure,
} from "./types";
import { BankPairItem } from "./GasFilterBar";
import ThreeBankAssemblyCanvas from "./ThreeBankAssemblyCanvas";

export interface CabinetQuickUpdate {
  aStatus?: CylinderOperationStatus;
  bStatus?: CylinderOperationStatus;
  cabinetStartMode?: CabinetStartMode;
}

interface SimpleMonitorViewProps {
  allPairs: BankPairItem[];
  channels: ChannelData[];
  /** 시작 뱅크(A 공급중 / B 공급중 / 찾는 중) 표시·우클릭 메뉴용 뱅크 설정 (단독 모드 전체 11개 뱅크 · PLC연동 하단 5개 외부 캐비닛) */
  banks?: BankConfig[];
  /** 우클릭 빠른 상태 변경 메뉴·모달에서 선택한 값 저장 (PIN 잠금 없이 즉시 적용) */
  onCabinetQuickUpdate?: (
    bankId: string,
    updates: CabinetQuickUpdate,
    detail: string
  ) => void;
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

const CTX_MENU_WIDTH = 268;
const CTX_MENU_HEIGHT = 392;
const OPERATION_OPTIONS: CylinderOperationStatus[] = ["NORMAL", "MAINTENANCE", "UNUSED"];
const CABINET_START_OPTIONS: CabinetStartMode[] = ["A", "B", "AUTO_FIND"];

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

/**
 * A/B 실린더 케익 잔량·상태 표시 스타일
 *  · 표시 문구와 상태 톤은 getCylinderDisplayState()가 모드별로 결정합니다.
 *    - 두 모드 공통: 실제 밸브 상태로 '공급중 / 대기중'을 표시합니다(뽀글이·유체 흐름·공급압력 유지).
 *    - 단독(소진경보 단독): 소진/교체필요 판정만 압력 임계치(7bar/아세틸렌 5bar)와 운영상태로 결정합니다.
 *    - PLC연동: 소진 판정을 PLC 소진경보 비트 OR 실측 압력 교체압력 이하(페일세이프)로 결정합니다.
 *    - 두 모드 모두 미연결(음수 raw)은 '미연결', 점검중/미사용/실측대기/센서이상은 각각 그대로 표시합니다.
 */
function getCylinderFillStyle(
  ch: ChannelData,
  gasColor: string,
  depletionAlarmMode: DepletionAlarmMode = "STANDALONE",
  forceUnavailable = false
) {
  const display = getCylinderDisplayState(ch, depletionAlarmMode, {
    unavailable: forceUnavailable,
  });
  // 잔량 %는 상단 공급압력 %와 같은 단순 압력비(getPressurePercent)를 씁니다 — 두 수치가 항상 일치
  const pct =
    display.unavailable || ch.pressureUnavailable
      ? 0
      : getPressurePercent(ch.pressureBar, ch.maxBar);

  switch (display.tone) {
    case "UNUSED":
      return {
        pct,
        top: "#64748b",
        mid: "#334155",
        bottom: "#0f172a",
        stroke: "#64748b",
        label: display.label,
      };
    case "UNWIRED":
      // 센서 미결선(음수 raw) — 임계치 소진도, 센서 고장도 아닌 '미연결' 중립 슬레이트
      return {
        pct: 0,
        top: "#64748b",
        mid: "#475569",
        bottom: "#1e293b",
        stroke: "#94a3b8",
        label: display.label,
      };
    case "MAINTENANCE":
      return {
        pct,
        top: "#c084fc",
        mid: "#9333ea",
        bottom: "#4c1d95",
        stroke: "#c084fc",
        label: display.label,
      };
    case "WAITING":
      // 압력값이 없는 상태(모의 PLC 수신 차단 · 가상데이터 OFF · PLC 미연결) → 중립 회색 '실측대기'
      return {
        pct: 0,
        top: "#475569",
        mid: "#334155",
        bottom: "#1e293b",
        stroke: "#64748b",
        label: display.label,
      };
    case "FAULT":
      return {
        pct,
        top: "#e879f9",
        mid: "#a855f7",
        bottom: "#581c87",
        stroke: "#c084fc",
        label: display.label,
      };
    case "REPLACE":
      // 공급중(밸브 열림)인 채 교체필요(소진)면 붉은 '공급중', 닫힌 예비통이면 '교체필요'(어두운 붉은색)
      return display.isOpen
        ? {
            pct,
            top: "#fda4af",
            mid: "#f43f5e",
            bottom: "#9f1239",
            stroke: "#fb7185",
            label: display.label,
          }
        : {
            pct,
            top: "#fb7185",
            mid: "#e11d48",
            bottom: "#881337",
            stroke: "#f43f5e",
            label: display.label,
          };
    case "WARN":
      return {
        pct,
        top: "#fde68a",
        mid: "#f59e0b",
        bottom: "#92400e",
        stroke: "#fbbf24",
        label: display.label,
      };
    case "STANDBY":
      return {
        pct,
        top: "#94a3b8",
        mid: "#475569",
        bottom: "#1e293b",
        stroke: "#64748b",
        label: display.label,
      };
    case "SUPPLY":
    case "NORMAL":
    default:
      return {
        pct,
        top: gasColor,
        mid: `${gasColor}dd`,
        bottom: `${gasColor}66`,
        stroke: gasColor,
        label: display.label,
      };
  }
}

export default function SimpleMonitorView({
  allPairs,
  channels,
  banks = [],
  onCabinetQuickUpdate,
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

  // 우클릭 빠른 상태 변경 메뉴 — 단독 모드에서는 11개 뱅크 전체, PLC연동에서는 하단 5개 외부 캐비닛(6~10번)에서 열림
  //  · 잠금 장치(PIN) 없이 즉시 열림
  const [ctxMenu, setCtxMenu] = useState<{ bankId: string; x: number; y: number } | null>(null);
  const ctxMenuRef = useRef<HTMLDivElement | null>(null);
  const ctxPair = ctxMenu ? allPairs.find((p) => p.bankId === ctxMenu.bankId) || null : null;
  const ctxBank = ctxMenu ? banks.find((b) => b.id === ctxMenu.bankId) || null : null;

  const openCtxMenu = useCallback((e: React.MouseEvent, bankId: string) => {
    e.preventDefault();
    e.stopPropagation();
    const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
    const vh = typeof window !== "undefined" ? window.innerHeight : 800;
    const x = Math.max(8, Math.min(e.clientX, vw - CTX_MENU_WIDTH - 8));
    const y = Math.max(8, Math.min(e.clientY, vh - CTX_MENU_HEIGHT - 8));
    setCtxMenu({ bankId, x, y });
  }, []);

  useEffect(() => {
    if (!ctxMenu) return;
    const onPointerDown = (e: MouseEvent | TouchEvent) => {
      if (ctxMenuRef.current && e.target instanceof Node && ctxMenuRef.current.contains(e.target)) return;
      setCtxMenu(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCtxMenu(null);
    };
    const close = () => setCtxMenu(null);
    window.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("touchstart", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("touchstart", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [ctxMenu]);

  const handleCtxOperation = (side: "A" | "B", status: CylinderOperationStatus) => {
    if (!ctxMenu || !ctxPair) return;
    const ch = side === "A" ? ctxPair.chA : ctxPair.chB;
    const cur = getCylinderOperationStatus(ch, depletionAlarmMode);
    setCtxMenu(null);
    if (cur === status) return;
    onCabinetQuickUpdate?.(
      ctxPair.bankId,
      side === "A" ? { aStatus: status } : { bStatus: status },
      `${ctxPair.bankId} ${side}실린더 운영 상태 변경 (${getOperationStatusLabel(cur)} → ${getOperationStatusLabel(status)})`
    );
  };

  const handleCtxStartMode = (mode: CabinetStartMode) => {
    if (!ctxMenu || !ctxPair || !ctxBank) return;
    const cur = resolveCabinetStartMode(ctxBank);
    setCtxMenu(null);
    // '찾는 중'은 같은 값을 다시 골라도 기준압 추적을 초기화하고 다시 찾기 시작
    if (cur === mode && mode !== "AUTO_FIND") return;
    onCabinetQuickUpdate?.(
      ctxPair.bankId,
      { cabinetStartMode: mode },
      `${ctxPair.bankId} 시작 뱅크 변경 (${getCabinetStartModeLabel(cur)} → ${getCabinetStartModeLabel(mode)})`
    );
  };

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

  // 전체 가동 현황 집계 — 두 모드 공통으로 실제 공급중(밸브 OPEN)·대기중을 셉니다(미연결·실측대기·점검중·미사용 제외).
  const displayStates = isWaitingMeasure
    ? []
    : channels.map((c) => getCylinderDisplayState(c, depletionAlarmMode));
  const supplyCount = displayStates.filter((st) => st.isOpen).length;
  const standbyCount = displayStates.filter((st) => st.label === "대기중").length;
  const replaceCount = displayStates.filter((st) => st.tone === "REPLACE").length;
  const attentionChannels = isWaitingMeasure
    ? []
    : channels.filter((c) => {
        const st = getCylinderDisplayState(c, depletionAlarmMode);
        if (st.unavailable || !st.inService) return false;
        // 교체필요·센서점검은 두 모드 공통, 주의(예고압력)는 압력만 보는 단독 모드에서 포함
        if (st.tone === "REPLACE" || st.tone === "FAULT") return true;
        // v2.30: 과충전(>105%)·센서 한계(>=sensorMaxBar) 도 특이사항으로 집계
        if (getCylinderPressureAlert(c, depletionAlarmMode).label) return true;
        if (depletionAlarmMode === "STANDALONE") return st.tone === "WARN";
        return c.status === "DANGER"; // PLC연동: 기존 기준 유지
      });

  const renderGasCard = (pair: BankPairItem) => {
    const { chA, chB } = pair;
    const gasColor = chA.color || "#0ea5e9";
    // 하단 5개 외부 캐비닛(6~10번 뱅크, isExternalCabinet) — 우클릭 빠른 설정·시작 뱅크 대상
    const isExternalCabinetPair = Boolean(chA.isExternalCabinet || chB.isExternalCabinet);
    // v2.29: 단독 모드에서는 11개 뱅크 전체, PLC연동 모드에서는 하단 5개 외부 캐비닛만 적용
    const appliesCabinetControl = depletionAlarmMode === "STANDALONE" || isExternalCabinetPair;
    const bankInfo = banks.find((b) => b.bankNumber === pair.bankNum);
    const startMode = bankInfo ? resolveCabinetStartMode(bankInfo) : null;
    const isSearchingStartBank = appliesCabinetControl && startMode === "AUTO_FIND";
    const aUnavailable = isWaitingMeasure || Boolean(chA.pressureUnavailable);
    const bUnavailable = isWaitingMeasure || Boolean(chB.pressureUnavailable);
    const displayA = getCylinderDisplayState(chA, depletionAlarmMode, {
      unavailable: aUnavailable,
    });
    const displayB = getCylinderDisplayState(chB, depletionAlarmMode, {
      unavailable: bUnavailable,
    });
    const aInService = displayA.inService;
    const bInService = displayB.inService;
    // v2.30: 과충전(>105%)·센서 한계(>=sensorMaxBar) 위험 — 미연결·실측불가·점검중·사용안함은 제외
    const alertA = getCylinderPressureAlert(chA, depletionAlarmMode, { unavailable: aUnavailable });
    const alertB = getCylinderPressureAlert(chB, depletionAlarmMode, { unavailable: bUnavailable });
    // 점검중·미사용·미연결·실측대기 실린더는 밸브가 열려 있어도 공급중으로 표시하지 않습니다(두 모드 공통).
    const isAOpen = displayA.isOpen;
    const isBOpen = displayB.isOpen;
    // 공급압력 표시 채널 — 두 모드 공통: 실제 공급중(밸브 OPEN)인 실린더의 압력
    //  · 예전 단독 모드의 'A/B 중 큰 값' 표시를 없앴습니다 → 모드를 토글해도 공급압력 숫자가 점프하지 않습니다.
    //  · 공급중인 실린더가 없을 때만 안전 폴백(사용 가능한 대기 실린더), 둘 다 불가하면 A
    const activePick = pickActiveSupplyChannel(chA, chB, depletionAlarmMode, {
      aUnavailable,
      bUnavailable,
    });
    const activeCh = activePick.channel;
    const activeUnwired = Boolean(activeCh.isUnwiredSensor) && !isWaitingMeasure;
    const activeUnavailable =
      aUnavailable && bUnavailable ? true : Boolean(activeCh.pressureUnavailable) || isWaitingMeasure;

    const aStyle = getCylinderFillStyle(chA, gasColor, depletionAlarmMode, aUnavailable);
    const bStyle = getCylinderFillStyle(chB, gasColor, depletionAlarmMode, bUnavailable);

    // 점검중·사용안함 실린더는 교체필요(소진) 알람 대상에서 제외
    const aOutOfService = !aInService;
    const bOutOfService = !bInService;
    const aOpLabel = aOutOfService ? aStyle.label : "";
    const bOpLabel = bOutOfService ? bStyle.label : "";

    const isAAlert =
      !aOutOfService &&
      !aUnavailable &&
      (displayA.tone === "REPLACE" ||
        displayA.tone === "FAULT" ||
        displayA.tone === "WARN" ||
        Boolean(alertA.label));
    const isBAlert =
      !bOutOfService &&
      !bUnavailable &&
      (displayB.tone === "REPLACE" ||
        displayB.tone === "FAULT" ||
        displayB.tone === "WARN" ||
        Boolean(alertB.label));

    // 단독 모드에서는 밸브가 열려 있어도 압력 기준 '교체필요'로 표시하므로 위험(DANGER) 표기를 쓰지 않습니다.
    // · v2.27 페일세이프: PLC연동에서도 PLC 소진비트가 원인이 아닌 '실측 압력 교체압력 이하' 소진은
    //   단독 모드와 동일하게 '교체필요'로 표시합니다(PLC 소진비트 ON은 기존대로 '위험').
    const isPlcBitDanger = (ch: ChannelData, unavailable: boolean, outOfService: boolean) =>
      !unavailable && !outOfService && ch.status === "DANGER" && Boolean(ch.plcEmptyAlarm);
    const hasDanger =
      depletionAlarmMode === "PLC_LINKED" &&
      (isPlcBitDanger(chA, aUnavailable, aOutOfService) ||
        isPlcBitDanger(chB, bUnavailable, bOutOfService));
    const hasFault = displayA.tone === "FAULT" || displayB.tone === "FAULT";
    // 교체필요(소진)는 두 모드 모두 공급중(밸브 OPEN) 실린더에서도 표시합니다.
    const hasReplace =
      (!aUnavailable && !aOutOfService && displayA.tone === "REPLACE") ||
      (!bUnavailable && !bOutOfService && displayB.tone === "REPLACE");
    const hasWarn =
      warnPressureEnabled &&
      ((!aUnavailable && !aOutOfService && chA.status === "WARN") ||
        (!bUnavailable && !bOutOfService && chB.status === "WARN"));
    // v2.30: 과충전·센서한계 (센서한계가 과충전보다 우선 표시)
    const hasSensorLimit = alertA.sensorLimit || alertB.sensorLimit;
    const hasOvercharge = alertA.overcharge || alertB.overcharge;
    const pressureAlertLabel = hasSensorLimit ? "센서한계" : hasOvercharge ? "과충전" : null;
    // v2.31: 과충전은 어두운 배경 + 빨간 테두리만, 센서한계만 카드 전체 빨간 그라데이션
    const pressureCardTone = getPressureCardTone([alertA, alertB]);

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
    const rawShortCode = (getDisplayGasName(chA, "EN") || chA.gasCode || "").trim();
    const baseShortCode = rawShortCode.replace(/\s*\([^)]*\)\s*$/, "").trim();
    const gasShortCode =
      baseShortCode.toUpperCase() === "MIX"
        ? "Mix"
        : baseShortCode.toUpperCase() === "AR"
          ? "Ar"
          : baseShortCode.toUpperCase() === "HE"
            ? "He"
            : baseShortCode;
    const gasKoreanName = getDisplayGasName(chA, langMode).replace(/\(n5\)/g, "(N5)");

    const replaceSideLabel =
      isAAlert && isBAlert ? "좌·우(A/B)" : isAAlert ? "좌측 A" : isBAlert ? "우측 B" : "";

    const isBankUnwired = Boolean(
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
      : pressureAlertLabel
      ? {
          label: `🚨 ${pressureAlertLabel} (${
            alertA.label && alertB.label
              ? "좌·우(A/B)"
              : alertA.label
              ? "좌측 A"
              : "우측 B"
          })`,
          cls: "border-rose-300 bg-gradient-to-b from-red-600/80 to-rose-950 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.35)] animate-pulse",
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
          // 센서 미결선(음수 raw) — 모드와 무관하게 '0.0 Bar 정상'도 '점검'도 아닌 '미연결'로 명확히 표시
          label: "🔌 센서 미연결 (미사용)",
          cls: "border-slate-500/70 bg-gradient-to-b from-slate-700/60 to-slate-950 text-slate-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]",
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
      label === "미사용" || label === "미연결"
        ? "border border-slate-500/70 bg-gradient-to-b from-slate-700/90 to-slate-950 text-slate-300"
        : label === "점검중" || label === "점검"
        ? "border border-purple-400/80 bg-gradient-to-b from-purple-500 to-purple-950 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.25)]"
        : label === "실측대기"
        ? "border border-amber-400/60 bg-gradient-to-b from-amber-500/25 to-slate-950 text-amber-200"
        : isOpen
        ? "bg-gradient-to-b from-emerald-400 to-emerald-600 text-slate-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.5),0_3px_10px_rgba(16,185,129,0.5)]"
        : label === "교체필요"
        ? "border border-rose-400/70 bg-gradient-to-b from-rose-600 to-rose-950 text-white"
        : label === "주의"
        ? "border border-amber-400/80 bg-gradient-to-b from-amber-500/35 to-slate-950 text-amber-100"
        : label === "정상"
        ? "border border-emerald-400/70 bg-gradient-to-b from-emerald-600/35 to-slate-950 text-emerald-200"
        : "border border-slate-600/80 bg-gradient-to-b from-slate-800 to-slate-950 text-slate-200";

    // v2.31: 공급압력 숫자 강조 — 기존 DANGER 규칙 유지 + 센서한계 또는 실제 공급 중인 채널이 과충전일 때만
    //  (A 공급중·B만 과충전이면 정상 공급 중인 A의 숫자는 강조하지 않음)
    const activeAlert = activePick.side === "A" ? alertA : alertB;
    const activeIsDangerTone =
      !isWaitingMeasure &&
      activeOpStatus === "NORMAL" &&
      !activeUnavailable &&
      !activeUnwired &&
      shouldHighlightSupplyPressure({
        hasDanger,
        activeStatusDanger: activeCh.status === "DANGER",
        hasSensorLimit,
        activeIsSupply: activePick.isSupply,
        activeOvercharge: activeAlert.overcharge,
      });
    const activePressureText =
      activeOpStatus === "UNUSED"
        ? "미사용"
        : activeOpStatus === "MAINTENANCE"
        ? "점검"
        : activeUnwired
        ? "미연결"
        : activeUnavailable
        ? "--.-"
        : activeCh.status === "SENSOR_FAULT"
        ? "점검"
        : formatChannelPressure(activeCh, unit);
    const activeUnitHidden =
      activeOpStatus !== "NORMAL" ||
      activeUnavailable ||
      activeUnwired ||
      activeCh.status === "SENSOR_FAULT";

    return (
      <div
        key={pair.bankId}
        onClick={() => onSelectChannel?.(activeCh)}
        onContextMenu={(e) => {
          if (!appliesCabinetControl) return;
          openCtxMenu(e, pair.bankId);
        }}
        title={
          appliesCabinetControl
            ? `우클릭: A/B 정상운영·점검중·사용안함 · 시작 뱅크(공급중/찾는 중) 빠른 설정${depletionAlarmMode === "STANDALONE" ? " (단독 모드 전체 11개 뱅크)" : " (하단 5개 외부 캐비닛)"}`
            : undefined
        }
        className={`h-full min-w-0 cursor-pointer flex flex-col rounded-2xl border-2 px-[clamp(0.35rem,0.55vw,0.9rem)] pt-[clamp(0.3rem,0.45vh,0.7rem)] pb-[clamp(0.35rem,0.55vh,0.8rem)] text-center transition-all hover:brightness-110 ${
          pressureCardTone === "SENSOR_LIMIT" || hasDanger
            ? SENSOR_LIMIT_CARD_CLASS
            : pressureCardTone === "OVERCHARGE"
            ? OVERCHARGE_CARD_CLASS
            : hasFault
            ? "border-purple-500 bg-gradient-to-b from-purple-950/60 via-slate-900 to-slate-950"
            : "bg-gradient-to-b from-[#0e203d] via-[#091529] to-[#040a16]"
        }`}
        style={{
          borderColor: pressureCardTone || hasDanger || hasFault ? undefined : `${gasColor}dd`,
          borderTopWidth: "6px",
          boxShadow:
            pressureCardTone === "OVERCHARGE"
              ? "0 0 0 2px rgba(244,63,94,0.75), 0 10px 25px rgba(0,0,0,0.6)"
              : hasDanger || hasFault || pressureCardTone === "SENSOR_LIMIT"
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
            {isSearchingStartBank ? (
              <span className="justify-self-end whitespace-nowrap rounded-md border border-amber-400/80 bg-amber-500/25 px-[clamp(0.22rem,0.35vw,0.55rem)] py-[clamp(0.04rem,0.08vw,0.18rem)] text-[clamp(0.5rem,0.62vw,1.05rem)] font-black text-amber-100 animate-pulse">
                🔍 찾는 중
              </span>
            ) : (
              <span aria-hidden="true" />
            )}
          </div>

          <div className="grid grid-cols-[1fr_auto_1fr] items-baseline gap-1 min-w-0">
            <span className="justify-self-start text-[clamp(0.62rem,0.72vw,1.25rem)] font-extrabold text-slate-300 whitespace-nowrap">
              공급압력
            </span>
            <span
              className="justify-self-center font-mono text-[clamp(1.2rem,1.72vw,3.2rem)] font-black tabular-nums leading-none whitespace-nowrap drop-shadow-[0_2px_6px_rgba(0,0,0,0.85)]"
              style={{ color: activeIsDangerTone ? "#fda4af" : "#ffffff" }}
            >
              {activePressureText}
              <span
                className="ml-0.5 text-[clamp(0.7rem,0.88vw,1.55rem)] font-black"
                style={{ color: activeIsDangerTone ? "#fb7185" : gasColor }}
              >
                {activeUnitHidden ? "" : unitLabel}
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
            unit={unit}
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
                `(공급 ${supplyCount} · 대기 ${standbyCount}${
                  replaceCount > 0 ? ` · 교체필요 ${replaceCount}` : ""
                })`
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
                ? depletionAlarmMode === "PLC_LINKED"
                  ? `교체·점검·과충전 ${attentionChannels.length}건 (클릭)`
                  : `교체·주의·점검·과충전 ${attentionChannels.length}건 (클릭)`
                : isWaitingMeasure
                ? "실측대기 (측정값 없음)"
                : "전 뱅크 이상 없음"}
            </div>
          </div>
        </div>
      </footer>

      {/* 우클릭 빠른 상태 변경 메뉴 — 잠금 장치(PIN) 없이 즉시 열림 (단독 모드 11개 뱅크 전체 · PLC연동 하단 5개 외부 캐비닛) */}
      {ctxMenu && ctxPair && (
        <div
          ref={ctxMenuRef}
          role="menu"
          onContextMenu={(e) => e.preventDefault()}
          style={{ left: ctxMenu.x, top: ctxMenu.y, width: CTX_MENU_WIDTH }}
          className="fixed z-[90] rounded-2xl border border-cyan-400/70 bg-slate-950/98 p-3 text-left shadow-[0_18px_50px_rgba(0,0,0,0.8)] ring-1 ring-black/60 backdrop-blur"
        >
          <div className="flex items-center justify-between gap-2 border-b border-slate-700/80 pb-2">
            <div className="min-w-0">
              <div className="truncate text-[13px] font-black text-cyan-200">
                🗄️ {ctxPair.bankNum}번 뱅크 · {ctxPair.chA.gasName}
              </div>
              <div className="text-[10px] font-bold text-slate-400">
                {ctxPair.bankId} ·{" "}
                {depletionAlarmMode === "STANDALONE"
                  ? "단독 모드 전체 11개 뱅크 빠른 설정"
                  : "하단 5개 외부 캐비닛 빠른 설정"}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setCtxMenu(null)}
              className="shrink-0 rounded-md bg-slate-800 px-2 py-1 text-[10px] font-bold text-slate-300 hover:bg-slate-700"
            >
              ✕
            </button>
          </div>

          {(["A", "B"] as const).map((side) => {
            const ch = side === "A" ? ctxPair.chA : ctxPair.chB;
            const cur = getCylinderOperationStatus(ch, depletionAlarmMode);
            return (
              <div key={side} className="mt-2">
                <div className="mb-1 flex items-center gap-1.5 text-[11px] font-bold text-slate-300">
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-black ${
                      side === "A"
                        ? "bg-cyan-500/25 text-cyan-200"
                        : "bg-indigo-500/25 text-indigo-200"
                    }`}
                  >
                    {side} 실린더
                  </span>
                  <span className="font-mono text-[10px] text-slate-400">
                    CH-{String(ch.id).padStart(2, "0")}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1">
                  {OPERATION_OPTIONS.map((status) => {
                    const active = cur === status;
                    const activeCls =
                      status === "NORMAL"
                        ? "border-emerald-300 bg-emerald-500 text-slate-950"
                        : status === "MAINTENANCE"
                        ? "border-purple-300 bg-purple-500 text-white"
                        : "border-slate-300 bg-slate-500 text-white";
                    return (
                      <button
                        key={status}
                        type="button"
                        role="menuitem"
                        onClick={() => handleCtxOperation(side, status)}
                        className={`min-h-[34px] rounded-lg border px-1.5 text-[11px] font-extrabold transition-all ${
                          active
                            ? activeCls
                            : "border-slate-700 bg-slate-800/90 text-slate-200 hover:bg-slate-700"
                        }`}
                      >
                        {getOperationStatusOptionLabel(status)}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}

          <div className="mt-3 border-t border-slate-700/80 pt-2">
            <div className="mb-1 text-[11px] font-bold text-amber-200">
              🚀 시작 뱅크 (0.2 bar 절체 기준)
            </div>
            <div className="grid grid-cols-3 gap-1">
              {CABINET_START_OPTIONS.map((mode) => {
                const curMode = ctxBank ? resolveCabinetStartMode(ctxBank) : "A";
                const active = curMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    role="menuitem"
                    onClick={() => handleCtxStartMode(mode)}
                    className={`min-h-[34px] rounded-lg border px-1 text-[11px] font-extrabold transition-all ${
                      active
                        ? "border-amber-300 bg-amber-400 text-slate-950"
                        : "border-slate-700 bg-slate-800/90 text-slate-200 hover:bg-slate-700"
                    }`}
                  >
                    {mode === "AUTO_FIND" ? "🔍 찾는 중" : getCabinetStartModeLabel(mode)}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="mt-2 text-[10px] leading-snug text-slate-400">
            선택 즉시 적용 · 관리자 PIN 잠금 없이 동작합니다.
          </div>
        </div>
      )}
    </div>
  );
}
