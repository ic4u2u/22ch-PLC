"use client";

/**
 * 파일명: src/components/dashboard/WallboardView.tsx
 * 역할: [탭 4 & ?view=wallboard 전용 뷰] 📺 대형 벽걸이 TV 스마트 멀티뷰 전광판
 *  - 첫 화면 기본값(ONE_SCREEN): 1920x1080 모니터 한 화면에 상단 [가스캐비넷 5칸(5열)] + 하단 [오토체인지 6칸(6열)]
 *    총 11뱅크(22개 가스통) 전체가 스크롤 없이 한눈에 들어오도록 최적 배치!
 *  - 5대 모니터 뷰 모드 지원 + ⚙️ 전광판 맞춤 설정(뷰모드/롤링주기/글자배율/테마/단위/전체화면) 및 localStorage 자동 저장
 */

import React, { useState, useEffect } from "react";
import {
  APP_UPDATE_STAMP,
  BankConfig,
  ChannelData,
  DepletionAlarmMode,
  DiagnosticsData,
  LanguageMode,
  PressureUnit,
  formatChannelPressure,
  formatPressureByUnit,
  getBankFacilityMeta,
  getUnitLabel,
  playAlarmBeep,
  speakKoreanAlarm,
} from "./types";
import CylinderPairCard from "./CylinderSvgGraphic";
import FloorplanTab from "./FloorplanTab";
import GasFilterBar from "./GasFilterBar";
import SimpleMonitorView, { CabinetQuickUpdate } from "./SimpleMonitorView";
import TvSafetyHudCard from "./TvSafetyHudCard";
import {
  MasterAlarmCard,
  OneScreenCylinderCard,
} from "./WallboardCompactCard";

export type WallboardMode =
  | "LARGE_CYLINDER"
  | "SIMPLE_MONITOR"
  | "ONE_SCREEN"
  | "FLOORPLAN"
  | "SPOTLIGHT_SPLIT"
  | "PANORAMA_11"
  | "MASTER_ALARM"
  | "AUTO_ROLLING";

type ThemeStyle = "NEON_DARK" | "OLED_BLACK" | "INDUSTRIAL_STEEL";

interface WallboardViewProps {
  channels: ChannelData[];
  /** 뱅크 설정 (하단 5개 외부 캐비닛 시작 뱅크 표시·우클릭 빠른 설정용) */
  banks?: BankConfig[];
  /** 하단 5개 외부 캐비닛 우클릭 빠른 상태 변경 (PIN 잠금 없이 저장·브로드캐스트) */
  onCabinetQuickUpdate?: (
    bankId: string,
    updates: CabinetQuickUpdate,
    detail: string
  ) => void;
  unit: PressureUnit;
  onChangeUnit?: (u: PressureUnit) => void;
  langMode?: LanguageMode;
  warnPressureEnabled?: boolean;
  depletionAlarmMode?: DepletionAlarmMode;
  diagnostics: DiagnosticsData;
  isStandaloneWallboard: boolean;
  isUnlocked?: boolean;
  floorplanBg?: string;
  onSyncFloorplan?: (payload: {
    floorplan_bg?: string;
    channel_configs?: ChannelData[];
    detail: string;
  }) => void;
  onToggleValve?: (channelId: number, nextValveState: number) => void;
  onSelectChannel?: (ch: ChannelData) => void;
  onRequestPin?: () => void;
  onRequestPinForBasicView?: (onSuccess: () => void) => void;
  onExitWallboard?: () => void;
  virtualDataEnabled?: boolean;
  onToggleVirtualData?: () => void;
}

export default function WallboardView({
  channels,
  banks = [],
  onCabinetQuickUpdate,
  unit,
  onChangeUnit,
  langMode = "KO",
  warnPressureEnabled = true,
  depletionAlarmMode = "STANDALONE",
  diagnostics,
  isStandaloneWallboard,
  isUnlocked = false,
  floorplanBg = "",
  onSyncFloorplan,
  onToggleValve,
  onSelectChannel,
  onRequestPin,
  onRequestPinForBasicView,
  onExitWallboard,
  virtualDataEnabled = false,
  onToggleVirtualData,
}: WallboardViewProps) {
  // PC 부팅 후 최초 실행 시 초기 화면은 항상 간편모니터링(SIMPLE_MONITOR) 고정
  const [viewMode, setViewMode] = useState<WallboardMode>("SIMPLE_MONITOR");
  const [selectedBankNums, setSelectedBankNums] = useState<number[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [rollingSec, setRollingSec] = useState<number>(8);
  const [rollingPaused, setRollingPaused] = useState<boolean>(false);
  const [rollingPage, setRollingPage] = useState<"CABINET" | "AUTO_CHANGE">(
    "CABINET"
  );
  const [fontScale, setFontScale] = useState<"NORMAL" | "LARGE">("NORMAL");
  const [themeStyle, setThemeStyle] = useState<ThemeStyle>("NEON_DARK");
  const [clockText, setClockText] = useState<string>("");
  // 초기 SW 시작 시 전체화면(간편모니터링)을 첫 화면으로 즉시 표시
  const [isFullscreen, setIsFullscreen] = useState<boolean>(true);

  const unitLabel = getUnitLabel(unit);

  // 저장된 모니터 설정 불러오기 (초기 화면은 항상 SIMPLE_MONITOR 고정이므로 뷰모드는 복원하지 않음)
  useEffect(() => {
    try {
      const savedBanks = localStorage.getItem("acsc_wb_selected_banks");
      if (savedBanks) {
        const parsed = JSON.parse(savedBanks);
        if (Array.isArray(parsed)) setSelectedBankNums(parsed);
      }
      const savedTheme = localStorage.getItem("acsc_wb_theme") as ThemeStyle;
      if (savedTheme) setThemeStyle(savedTheme);
      const savedScale = localStorage.getItem("acsc_wb_scale") as
        | "NORMAL"
        | "LARGE";
      if (savedScale) setFontScale(savedScale);
    } catch {}
  }, []);

  const updateMode = (m: WallboardMode) => {
    setViewMode(m);
    try {
      localStorage.setItem("acsc_wb_mode_v2", m);
    } catch {}
  };

  const updateSelectedBanks = (next: number[]) => {
    setSelectedBankNums(next);
    try {
      localStorage.setItem("acsc_wb_selected_banks", JSON.stringify(next));
    } catch {}
  };

  // 실시간 디지털 시계
  useEffect(() => {
    const updateClock = () => {
      const now = new Date();
      setClockText(
        now.toLocaleTimeString("ko-KR", {
          hour12: false,
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        })
      );
    };
    updateClock();
    const t = setInterval(updateClock, 1000);
    return () => clearInterval(t);
  }, []);

  // AUTO_ROLLING 모드일 때 구역 자동 전환 타이머
  useEffect(() => {
    if (viewMode !== "AUTO_ROLLING" || rollingPaused) return;
    const timer = setInterval(() => {
      setRollingPage((prev) =>
        prev === "CABINET" ? "AUTO_CHANGE" : "CABINET"
      );
    }, rollingSec * 1000);
    return () => clearInterval(timer);
  }, [viewMode, rollingSec, rollingPaused]);

  const cabinetChannels = channels.filter((c) => c.id <= 10);
  const autoChangeChannels = channels.filter((c) => c.id >= 11);

  const buildBankPairs = (list: ChannelData[]) => {
    const pairs: {
      bankNum: number;
      bankId: string;
      chA: ChannelData;
      chB: ChannelData;
    }[] = [];
    for (let i = 0; i < list.length; i += 2) {
      const chA = list[i];
      const chB = list[i + 1];
      if (chA && chB) {
        pairs.push({
          bankNum: Math.ceil(chA.id / 2),
          bankId: chA.bankId,
          chA,
          chB,
        });
      }
    }
    return pairs;
  };

  const cabinetPairs = buildBankPairs(cabinetChannels);
  const autoChangePairs = buildBankPairs(autoChangeChannels);
  const allPairs = [...cabinetPairs, ...autoChangePairs];
  const filteredPairs =
    selectedBankNums.length === 0
      ? allPairs
      : allPairs.filter((p) => selectedBankNums.includes(p.bankNum));

  const spotlightChannels = channels.filter(
    (c) =>
      c.status === "DANGER" ||
      c.status === "SENSOR_FAULT" ||
      c.status === "WARN"
  );

  // 브라우저 전체화면(Fullscreen API) 및 ESC 키 동기화
  useEffect(() => {
    if (typeof document === "undefined") return;
    const handleFsChange = () => {
      if (!document.fullscreenElement) {
        setIsFullscreen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setIsFullscreen(false);
      }
    };
    document.addEventListener("fullscreenchange", handleFsChange);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("fullscreenchange", handleFsChange);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  const toggleFullscreen = () => {
    if (typeof document === "undefined") return;
    const next = !isFullscreen;
    setIsFullscreen(next);
    if (next) {
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen?.().catch(() => {});
      }
    } else if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    }
  };

  const themeBg =
    themeStyle === "OLED_BLACK"
      ? "bg-black border-slate-900"
      : themeStyle === "INDUSTRIAL_STEEL"
      ? "bg-slate-900 border-slate-700"
      : "bg-slate-950 border-slate-800";

  return (
    <div
      className={`${
        isFullscreen
          ? "fixed inset-0 z-50 w-screen h-screen overflow-y-auto rounded-none border-0 p-3.5 sm:p-5 flex flex-col gap-3"
          : "min-h-[88vh] rounded-3xl border p-3 sm:p-4 shadow-2xl space-y-3"
      } ${themeBg}`}
    >
      {/* =====================================================================
          간편모니터링 전용 뷰일 때는 상단 일반 컨트롤 바를 숨기고 전용 전광판만 100% 표시
         ===================================================================== */}
      {viewMode === "SIMPLE_MONITOR" ? (
        <SimpleMonitorView
          allPairs={allPairs}
          channels={channels}
          banks={banks}
          onCabinetQuickUpdate={onCabinetQuickUpdate}
          diagnostics={diagnostics}
          unit={unit}
          langMode={langMode}
          warnPressureEnabled={warnPressureEnabled}
          depletionAlarmMode={depletionAlarmMode}
          isFullscreen={isFullscreen}
          onToggleFullscreen={toggleFullscreen}
          onExitSimpleView={() => {
            if (isUnlocked) {
              updateMode("LARGE_CYLINDER");
              return;
            }
            if (onRequestPinForBasicView) {
              onRequestPinForBasicView(() => updateMode("LARGE_CYLINDER"));
            } else {
              updateMode("LARGE_CYLINDER");
            }
          }}
          onSelectChannel={onSelectChannel}
          virtualDataEnabled={virtualDataEnabled}
          onToggleVirtualData={onToggleVirtualData}
        />
      ) : (
        <>
      {/* =====================================================================
          상단 슬림 컨트롤 & 뷰 모드 선택 바 (2원화 모니터링 전용 핵심 뷰)
         ===================================================================== */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-800 bg-slate-900/95 px-3.5 py-2.5">
        {/* 좌측: 모니터 타이틀 + 경보 요약 배지 */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-lg bg-cyan-500 px-2.5 py-1 text-xs font-black text-slate-950">
            📺 모니터링 관제
          </span>
          <h2 className="text-sm sm:text-base font-black text-white break-keep">
            특수가스 스마트 모니터링 (11뱅크 · 22실린더)
          </h2>
          <span className="rounded-md bg-amber-400/20 border border-amber-400/50 px-2 py-0.5 font-mono text-[10px] font-extrabold text-amber-300">
            🕒 {APP_UPDATE_STAMP}
          </span>
          {!diagnostics.plcConnected ? (
            <span className="rounded-lg bg-cyan-500/20 border border-cyan-400/50 px-2.5 py-0.5 text-xs font-extrabold text-cyan-300 animate-pulse">
              ⏳ 초기화 중 (PLC 연결 대기)
            </span>
          ) : spotlightChannels.length > 0 ? (
            <span className="rounded-lg bg-rose-500/25 border border-rose-500/50 px-2.5 py-0.5 text-xs font-extrabold text-rose-300 animate-pulse">
              🚨 경보/점검 {spotlightChannels.length}건
            </span>
          ) : (
            <span className="rounded-lg bg-emerald-500/20 border border-emerald-500/40 px-2.5 py-0.5 text-xs font-bold text-emerald-300">
              ✅ 11뱅크 · 22실린더 전체 정상
            </span>
          )}
        </div>

        {/* 중앙: 모니터링 핵심 뷰 (대형 실린더뷰 기본 + 간편모니터링 + 공장 도면 뷰) */}
        <div className="flex flex-wrap items-center gap-1 rounded-xl border border-slate-800 bg-slate-950 p-1">
          {[
            { id: "LARGE_CYLINDER", label: "🛢️ 대형 실린더뷰" },
            { id: "SIMPLE_MONITOR", label: "✨ 간편모니터링" },
            { id: "FLOORPLAN", label: "🗺️ 공장 도면 뷰" },
            { id: "ONE_SCREEN", label: "🖥️ 1화면 전체 (16:9)" },
            { id: "SPOTLIGHT_SPLIT", label: "🚨 경보 집중뷰" },
          ].map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => updateMode(m.id as WallboardMode)}
              className={`rounded-lg px-2.5 py-1 text-xs font-extrabold transition-all ${
                viewMode === m.id
                  ? "bg-gradient-to-r from-cyan-500 to-blue-600 text-white shadow"
                  : "text-slate-400 hover:bg-slate-800 hover:text-white"
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>

        {/* 우측: 음성브리핑 + 전체화면 + ⚙️ 모니터 설정 + 대시보드 복귀 */}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="hidden xl:inline-block font-mono text-xs font-black text-cyan-300 mr-1">
            🕒 {clockText}
          </span>
          <button
            type="button"
            onClick={() => {
              playAlarmBeep("DANGER");
              speakKoreanAlarm(
                `상황실 전광판 음성 브리핑입니다. 현재 가스캐비넷 열 통, 오토체인지 열두 통 중 경보 및 점검 대상은 총 ${spotlightChannels.length}건 입니다.`
              );
            }}
            className="rounded-xl border border-emerald-500/50 bg-emerald-950/50 px-2.5 py-1.5 text-xs font-extrabold text-emerald-200 hover:bg-emerald-500 hover:text-slate-950"
          >
            🎙️ AI 브리핑
          </button>
          <button
            type="button"
            onClick={toggleFullscreen}
            title="상단 제어판을 숨기고 모니터 전체 화면에 꽉 차게 표시 (ESC로 종료)"
            className={`rounded-xl border px-3 py-1.5 text-xs font-black transition-all ${
              isFullscreen
                ? "border-rose-400 bg-rose-500 text-white shadow-[0_0_12px_rgba(244,63,94,0.6)] hover:bg-rose-600"
                : "border-cyan-400 bg-gradient-to-r from-cyan-500 to-blue-600 text-white shadow-[0_0_12px_rgba(6,182,212,0.45)] hover:brightness-110"
            }`}
          >
            {isFullscreen ? "✕ 전체화면 종료" : "🖥️ 전체화면"}
          </button>
          <button
            type="button"
            onClick={() => setSettingsOpen((prev) => !prev)}
            className={`rounded-xl border px-3 py-1.5 text-xs font-extrabold transition-all ${
              settingsOpen
                ? "border-amber-400 bg-amber-400 text-slate-950"
                : "border-cyan-500/50 bg-cyan-950/40 text-cyan-200 hover:bg-cyan-500 hover:text-slate-950"
            }`}
          >
            ⚙️ 뷰 설정
          </button>
          {isStandaloneWallboard && onExitWallboard && (
            <button
              type="button"
              onClick={() => {
                if (!isUnlocked) {
                  onRequestPin?.();
                  return;
                }
                onExitWallboard();
              }}
              title="관리자 PIN 인증 후에만 제어판으로 전환할 수 있습니다"
              className="min-h-[36px] rounded-xl border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-bold text-slate-300 hover:bg-slate-700"
            >
              {isUnlocked ? "🎛️ 제어판" : "🔒 제어판(PIN)"}
            </button>
          )}
        </div>
      </div>

      {/* =====================================================================
          ⚙️ 전광판 모니터 맞춤 설정 드로어 (클릭 시 열림)
         ===================================================================== */}
      {settingsOpen && (
        <div className="grid grid-cols-1 gap-3 rounded-2xl border-2 border-cyan-500/50 bg-slate-900/95 p-4 md:grid-cols-4 shadow-2xl">
          {/* 1. 추가 모니터 레이아웃 모드 전환 */}
          <div className="rounded-xl border border-slate-800 bg-slate-950 p-3">
            <div className="text-xs font-black text-cyan-300 mb-2">
              1️⃣ 확장 레이아웃 모드
            </div>
            <div className="flex flex-wrap gap-1.5">
              {[
                { id: "PANORAMA_11", label: "🎞️ 11뱅크 파노라마(1줄)" },
                { id: "MASTER_ALARM", label: "🎛️ 마스터 알람뷰" },
                { id: "AUTO_ROLLING", label: "🔄 구역 자동롤링" },
              ].map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => updateMode(m.id as WallboardMode)}
                  className={`rounded-lg px-2.5 py-1 text-xs font-bold transition-all ${
                    viewMode === m.id
                      ? "bg-cyan-500 text-slate-950"
                      : "bg-slate-800 text-slate-300 hover:bg-slate-700"
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          {/* 2. 자동 순환(롤링) 주기 및 숫자 크기 설정 */}
          <div className="rounded-xl border border-slate-800 bg-slate-950 p-3">
            <div className="text-xs font-black text-cyan-300 mb-2">
              2️⃣ 자동 롤링 주기 & 숫자 배율
            </div>
            <div className="flex items-center gap-1.5 mb-2">
              <span className="text-xs text-slate-400">롤링 간격:</span>
              {[5, 8, 15].map((sec) => (
                <button
                  key={sec}
                  type="button"
                  onClick={() => setRollingSec(sec)}
                  className={`rounded px-2 py-1 text-xs font-bold ${
                    rollingSec === sec
                      ? "bg-cyan-500 text-slate-950"
                      : "bg-slate-800 text-slate-300"
                  }`}
                >
                  {sec}초
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1.5">
              <span className="text-xs text-slate-400">압력 숫자:</span>
              {[
                { id: "NORMAL", label: "표준" },
                { id: "LARGE", label: "초대형 강조" },
              ].map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => {
                    const next = s.id as "NORMAL" | "LARGE";
                    setFontScale(next);
                    try {
                      localStorage.setItem("acsc_wb_scale", next);
                    } catch {}
                  }}
                  className={`rounded px-2.5 py-1 text-xs font-bold ${
                    fontScale === s.id
                      ? "bg-amber-400 text-slate-950"
                      : "bg-slate-800 text-slate-300"
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>

          {/* 3. 전광판 배경 대비 테마 */}
          <div className="rounded-xl border border-slate-800 bg-slate-950 p-3">
            <div className="text-xs font-black text-cyan-300 mb-2">
              3️⃣ 모니터 배경 대비 테마
            </div>
            <div className="grid grid-cols-1 gap-1.5">
              {[
                { id: "NEON_DARK", label: "🌌 다크 네온 (기본 표준)" },
                { id: "OLED_BLACK", label: "⬛ OLED 순수 블랙 (빛반사 최소화)" },
                { id: "INDUSTRIAL_STEEL", label: "🔩 인더스트리얼 스틸 그레이" },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    const next = t.id as ThemeStyle;
                    setThemeStyle(next);
                    try {
                      localStorage.setItem("acsc_wb_theme", next);
                    } catch {}
                  }}
                  className={`rounded-lg px-2.5 py-1.5 text-left text-xs font-bold ${
                    themeStyle === t.id
                      ? "bg-cyan-500 text-slate-950"
                      : "bg-slate-800 text-slate-300"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          {/* 4. 압력 표시 단위 즉시 변환 */}
          <div className="rounded-xl border border-slate-800 bg-slate-950 p-3">
            <div className="text-xs font-black text-cyan-300 mb-2">
              4️⃣ 전광판 압력 표시 단위
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {[
                { u: 1 as PressureUnit, label: "Bar (기본)" },
                { u: 0 as PressureUnit, label: "PSI (×14.5)" },
                { u: 2 as PressureUnit, label: "MPa (×0.1)" },
                { u: 3 as PressureUnit, label: "% (잔량율)" },
              ].map((item) => (
                <button
                  key={item.u}
                  type="button"
                  onClick={() => onChangeUnit?.(item.u)}
                  className={`rounded-lg py-1.5 font-mono text-xs font-black ${
                    unit === item.u
                      ? "bg-emerald-400 text-slate-950"
                      : "bg-slate-800 text-slate-300"
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          🎯 스마트 가스 선택 필터 바 (대형 실린더뷰 / 마스터 알람뷰에서 원하는 가스만 선택 모니터링)
         ===================================================================== */}
      {(viewMode === "LARGE_CYLINDER" || viewMode === "MASTER_ALARM") && (
        <GasFilterBar
          allPairs={allPairs}
          selectedBankNums={selectedBankNums}
          onChangeSelectedBanks={updateSelectedBanks}
          onJumpToSpotlight={() => updateMode("SPOTLIGHT_SPLIT")}
        />
      )}

      {/* =====================================================================
          [모드 1 : ONE_SCREEN (16:9 2단 꽉 찬 화면)]
          상단 5칸(가스캐비닛) + 하단 6칸(오토체인지) = 11뱅크·22실린더 전체 한눈에 배치!
         ===================================================================== */}
      {viewMode === "ONE_SCREEN" && (
        <div className={isFullscreen ? "flex-1 min-h-0 flex flex-col gap-2.5" : "space-y-3"}>
          {/* 상단 1열: 🗄️ 제1구역: 가스캐비닛 5뱅크 (1~5번 뱅크 · 10실린더) — 5열 가로 한 줄 배치 */}
          <section
            className={`rounded-2xl border border-sky-500/40 bg-sky-950/10 p-2.5 ${
              isFullscreen ? "flex-1 min-h-0 flex flex-col justify-between" : ""
            }`}
          >
            <div className="mb-2 flex flex-wrap items-center justify-between gap-1.5 px-1">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <span className="rounded-lg bg-sky-500 px-2.5 py-0.5 text-xs font-black text-slate-950 break-keep">
                  🗄️ 제1구역: 가스캐비닛 5뱅크 (1~5호 · 10실린더)
                </span>
                <span className="text-xs font-bold text-sky-200 break-keep">
                  1번 ~ 5번 뱅크 (고순도메탄 · 일반메탄 · 고순도수소 · 혼합가스 · 아세틸렌)
                </span>
              </div>
              <span className="font-mono text-xs font-bold text-sky-400 shrink-0">
                CH-01 ~ CH-10 (5뱅크)
              </span>
            </div>
            <div
              className={`grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 ${
                isFullscreen ? "flex-1 min-h-0" : ""
              }`}
            >
              {cabinetPairs.map((pair) => (
                <OneScreenCylinderCard
                  key={pair.bankId}
                  bankNum={pair.bankNum}
                  bankId={pair.bankId}
                  chA={pair.chA}
                  chB={pair.chB}
                  unit={unit}
                  fontScale={fontScale}
                  isUnlocked={isUnlocked}
                  onToggleValve={onToggleValve}
                  onSelectChannel={onSelectChannel}
                  onRequestPin={onRequestPin}
                />
              ))}
            </div>
          </section>

          {/* 하단 2열: 🔄 제2·3구역: 오토체인지 6뱅크 (6~11번 뱅크 · 12실린더) — 6열 가로 한 줄 배치 */}
          <section
            className={`rounded-2xl border border-emerald-500/40 bg-emerald-950/10 p-2.5 ${
              isFullscreen ? "flex-1 min-h-0 flex flex-col justify-between" : ""
            }`}
          >
            <div className="mb-2 flex flex-wrap items-center justify-between gap-1.5 px-1">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <span className="rounded-lg bg-emerald-500 px-2.5 py-0.5 text-xs font-black text-slate-950 break-keep">
                  🔄 제2·3구역: 오토체인지 6뱅크 (1~6호 · 12실린더)
                </span>
                <span className="text-xs font-bold text-emerald-200 break-keep">
                  6번 ~ 11번 뱅크 (고순도질소 · 일반질소 · 고순도헬륨 · 고순도아르곤 · 고순도산소 · 일반수소)
                </span>
              </div>
              <span className="font-mono text-xs font-bold text-emerald-400 shrink-0">
                CH-11 ~ CH-22 (6뱅크)
              </span>
            </div>
            <div
              className={`grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 ${
                isFullscreen ? "flex-1 min-h-0" : ""
              }`}
            >
              {autoChangePairs.map((pair) => (
                <OneScreenCylinderCard
                  key={pair.bankId}
                  bankNum={pair.bankNum}
                  bankId={pair.bankId}
                  chA={pair.chA}
                  chB={pair.chB}
                  unit={unit}
                  fontScale={fontScale}
                  isUnlocked={isUnlocked}
                  onToggleValve={onToggleValve}
                  onSelectChannel={onSelectChannel}
                  onRequestPin={onRequestPin}
                />
              ))}
            </div>
          </section>
        </div>
      )}

      {/* =====================================================================
          [모드 1-B : PANORAMA_11] 울트라와이드/와이드 모니터용 11뱅크 일렬 파노라마 뷰
         ===================================================================== */}
      {viewMode === "PANORAMA_11" && (
        <section
          className={`rounded-2xl border border-cyan-500/40 bg-slate-900/60 p-2.5 ${
            isFullscreen ? "flex-1 min-h-0 flex flex-col justify-between" : ""
          }`}
        >
          <div className="mb-2 flex flex-wrap items-center justify-between gap-1.5 px-1">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <span className="rounded-lg bg-cyan-500 px-2.5 py-0.5 text-xs font-black text-slate-950 break-keep">
                🎞️ 11뱅크 일렬 파노라마 뷰 (CH-01 ~ CH-22)
              </span>
              <span className="text-xs font-bold text-cyan-200 break-keep">
                전 구역 1~11번 뱅크 한 줄 비교 모드 (울트라와이드·고해상도 최적화)
              </span>
            </div>
            <span className="font-mono text-xs font-bold text-cyan-400 shrink-0">
              11 BANKS · 22 CYLINDERS
            </span>
          </div>
          <div
            className={`grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6 2xl:grid-cols-11 ${
              isFullscreen ? "flex-1 min-h-0" : ""
            }`}
          >
            {allPairs.map((pair) => (
              <OneScreenCylinderCard
                key={pair.bankId}
                bankNum={pair.bankNum}
                bankId={pair.bankId}
                chA={pair.chA}
                chB={pair.chB}
                unit={unit}
                langMode={langMode}
                warnPressureEnabled={warnPressureEnabled}
                fontScale={fontScale}
                isUnlocked={isUnlocked}
                onToggleValve={onToggleValve}
                onSelectChannel={onSelectChannel}
                onRequestPin={onRequestPin}
              />
            ))}
          </div>
        </section>
      )}

      {/* =====================================================================
          [모드 2 : MASTER_ALARM] 경쟁사 2번 벽걸이 유틸리티 가스 마스터 알람 스타일
         ===================================================================== */}
      {viewMode === "MASTER_ALARM" && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {allPairs.map((pair) => (
            <MasterAlarmCard
              key={pair.bankId}
              bankNum={pair.bankNum}
              bankId={pair.bankId}
              chA={pair.chA}
              chB={pair.chB}
              unit={unit}
              langMode={langMode}
              warnPressureEnabled={warnPressureEnabled}
              isUnlocked={isUnlocked}
              onToggleValve={onToggleValve}
              onSelectChannel={onSelectChannel}
              onRequestPin={onRequestPin}
            />
          ))}
        </div>
      )}

      {/* =====================================================================
          [모드 3 : LARGE_CYLINDER (v2.1 기본 뷰)] 대형 자동절체기 + 피그테일 호스 + A/B 가스통 상세 뷰
          - 4K UHD TV(4열 × 3줄 = 12칸) 자동 최적화: 11뱅크 + 12번째 칸 '종합 안전 HUD 카드'
         ===================================================================== */}
      {viewMode === "LARGE_CYLINDER" && (
        <div
          className={`grid gap-3.5 ${
            filteredPairs.length === 1
              ? "grid-cols-1 max-w-3xl mx-auto w-full"
              : filteredPairs.length === 2
              ? "grid-cols-1 lg:grid-cols-2"
              : filteredPairs.length <= 4
              ? "grid-cols-1 md:grid-cols-2"
              : isFullscreen
              ? "grid-cols-1 md:grid-cols-2 xl:grid-cols-4 flex-1 min-h-0"
              : "grid-cols-1 lg:grid-cols-2 2xl:grid-cols-4"
          }`}
        >
          {filteredPairs.map((pair) => (
            <CylinderPairCard
              key={pair.bankId}
              bankNum={pair.bankNum}
              bankId={pair.bankId}
              chA={pair.chA}
              chB={pair.chB}
              unit={unit}
              langMode={langMode}
              warnPressureEnabled={warnPressureEnabled}
              isUnlocked={isUnlocked}
              onToggleValve={(chId, next) => onToggleValve?.(chId, next)}
              onSelectChannel={(ch) => onSelectChannel?.(ch)}
              onRequestPin={() => onRequestPin?.()}
            />
          ))}
          {/* 전체 11뱅크 표시 시 12번째 칸을 '실시간 종합 안전 HUD 카드'로 채워 4×3 완벽 균형 */}
          {filteredPairs.length === allPairs.length && (
            <TvSafetyHudCard
              channels={channels}
              diagnostics={diagnostics}
              unit={unit}
              clockText={clockText}
              onSelectChannel={(ch) => onSelectChannel?.(ch)}
              onJumpToSpotlight={() => updateMode("SPOTLIGHT_SPLIT")}
            />
          )}
        </div>
      )}

      {/* =====================================================================
          [모드 3-B : FLOORPLAN] 공장 도면 뷰 (모니터링 시스템 내부 통합)
         ===================================================================== */}
      {viewMode === "FLOORPLAN" && (
        <FloorplanTab
          channels={channels}
          unit={unit}
          floorplanBg={floorplanBg}
          isUnlocked={isUnlocked}
          onSelectChannel={(ch) => onSelectChannel?.(ch)}
          onRequestPin={() => onRequestPin?.()}
          onSyncFloorplan={(payload) => onSyncFloorplan?.(payload)}
        />
      )}

      {/* =====================================================================
          [모드 4 : AUTO_ROLLING] 구역 자동 순환(롤링) 슬라이드쇼 뷰 (캐비넷 5CH ↔ 오토체인지 6CH)
         ===================================================================== */}
      {viewMode === "AUTO_ROLLING" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-cyan-500/40 bg-cyan-950/25 px-4 py-2.5">
            <div className="flex items-center gap-3">
              <span className="rounded-lg bg-cyan-400 px-2.5 py-1 text-xs font-black text-slate-950">
                🔄 자동 순환 모드 ({rollingSec}초 주기)
              </span>
              <span className="text-sm font-extrabold text-white whitespace-nowrap">
                현재 표시 중:{" "}
                {rollingPage === "CABINET"
                  ? "1페이지 — 🗄️ 제1구역: 가스캐비닛 5뱅크 (1~5번 뱅크 · 10실린더)"
                  : "2페이지 — 🔄 제2·3구역: 오토체인지 6뱅크 (6~11번 뱅크 · 12실린더)"}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setRollingPage("CABINET")}
                className={`rounded-lg px-3 py-1 text-xs font-black ${
                  rollingPage === "CABINET"
                    ? "bg-sky-500 text-slate-950"
                    : "bg-slate-800 text-slate-300"
                }`}
              >
                제1구역: 가스캐비닛 (5뱅크)
              </button>
              <button
                type="button"
                onClick={() => setRollingPage("AUTO_CHANGE")}
                className={`rounded-lg px-3 py-1 text-xs font-black ${
                  rollingPage === "AUTO_CHANGE"
                    ? "bg-emerald-500 text-slate-950"
                    : "bg-slate-800 text-slate-300"
                }`}
              >
                제2·3구역: 오토체인지 (6뱅크)
              </button>
              <button
                type="button"
                onClick={() => setRollingPaused((p) => !p)}
                className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1 text-xs font-bold text-amber-300"
              >
                {rollingPaused ? "▶️ 순환 재생" : "⏸️ 순환 일시정지"}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 xl:grid-cols-3">
            {(rollingPage === "CABINET" ? cabinetPairs : autoChangePairs).map(
              (pair) => (
                <CylinderPairCard
                  key={pair.bankId}
                  bankNum={pair.bankNum}
                  bankId={pair.bankId}
                  chA={pair.chA}
                  chB={pair.chB}
                  unit={unit}
                  langMode={langMode}
                  warnPressureEnabled={warnPressureEnabled}
                  isUnlocked={isUnlocked}
                  onToggleValve={(chId, next) => onToggleValve?.(chId, next)}
                  onSelectChannel={(ch) => onSelectChannel?.(ch)}
                  onRequestPin={() => onRequestPin?.()}
                />
              )
            )}
          </div>
        </div>
      )}

      {/* =====================================================================
          [모드 5 : SPOTLIGHT_SPLIT] 상단 11뱅크 고정 그리드 + 하단 위험/경보 집중 스포트라이트
         ===================================================================== */}
      {viewMode === "SPOTLIGHT_SPLIT" && (
        <div className={isFullscreen ? "flex-1 min-h-0 flex flex-col gap-2.5" : "space-y-3"}>
          {/* 상단: 전체 11뱅크 고정 배치 (경보 건수 변동에도 카드 위치가 절대 흔들리지 않음) */}
          <div
            className={`grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6 ${
              isFullscreen ? "flex-1 min-h-0" : ""
            }`}
          >
            {allPairs.map((pair) => (
              <OneScreenCylinderCard
                key={pair.bankId}
                bankNum={pair.bankNum}
                bankId={pair.bankId}
                chA={pair.chA}
                chB={pair.chB}
                unit={unit}
                langMode={langMode}
                warnPressureEnabled={warnPressureEnabled}
                fontScale={fontScale}
                isUnlocked={isUnlocked}
                onToggleValve={onToggleValve}
                onSelectChannel={onSelectChannel}
                onRequestPin={onRequestPin}
              />
            ))}
          </div>

          {/* 하단: 위험 저압 / 센서 고장 집중 스포트라이트 (0건일 때는 슬림 1줄 정상 배너) */}
          {!diagnostics.plcConnected ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-cyan-500/40 bg-cyan-950/25 px-4 py-2.5">
              <span className="text-xs sm:text-sm font-black text-cyan-300 break-keep">
                ⏳ 11개 뱅크 초기화 중 — PLC 통신 연결 및 실시간 데이터 수신 대기 중입니다.
              </span>
              <span className="font-mono text-xs font-bold text-cyan-400/90">
                PLC INITIALIZING...
              </span>
            </div>
          ) : spotlightChannels.length === 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-emerald-500/40 bg-emerald-950/25 px-4 py-2.5">
              <span className="text-xs sm:text-sm font-black text-emerald-300 break-keep">
                ✅ 전 뱅크 정상 가동 중 — 위험 저압 · 4~20mA 센서 고장 집중 스포트라이트 (0건)
              </span>
              <span className="font-mono text-xs font-bold text-emerald-400/90">
                ALL 22 CHANNELS NORMAL
              </span>
            </div>
          ) : (
            <div className="rounded-2xl border-2 border-rose-500/80 bg-gradient-to-r from-rose-950/50 via-slate-900 to-purple-950/50 p-3">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs sm:text-sm font-black text-rose-300 break-keep">
                  🚨 위험 저압 / 4~20mA 센서 고장 집중 스포트라이트 ({spotlightChannels.length}건)
                </span>
                <span className="text-[11px] font-bold text-slate-300 break-keep">
                  카드 클릭 시 해당 실린더 상세 트렌드 &amp; 조치 창 열기
                </span>
              </div>
              <div className="grid max-h-[220px] grid-cols-1 gap-2.5 overflow-y-auto pr-1 md:grid-cols-3">
                {spotlightChannels.map((ch) => {
                  const bankNum = Math.ceil(ch.id / 2);
                  const meta = getBankFacilityMeta(bankNum);
                  return (
                    <div
                      key={ch.id}
                      onClick={() => onSelectChannel?.(ch)}
                      className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-rose-400/60 bg-slate-950/90 p-3 hover:bg-rose-950/40 transition-colors"
                    >
                      <div className="min-w-0">
                        <span className="inline-block rounded bg-rose-500/20 px-2 py-0.5 text-[11px] font-black text-rose-300 break-keep">
                          {meta.bankCode} · {meta.shortBadge} · {ch.side}실린더
                        </span>
                        <div className="mt-1 text-sm sm:text-base font-black text-white break-keep">
                          {ch.gasName} [{ch.side}실린더 · CH-{String(ch.id).padStart(2, "0")}]
                        </div>
                        <div className="text-xs text-slate-400 break-keep">
                          {ch.faultReason || ch.remainingText}
                        </div>
                      </div>
                      <div className="shrink-0 font-mono text-xl sm:text-2xl font-black text-rose-400 whitespace-nowrap">
                        {ch.status === "SENSOR_FAULT"
                          ? "센서점검"
                          : `${formatChannelPressure(ch, unit)} ${unitLabel}`}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
        </>
      )}
    </div>
  );
}
