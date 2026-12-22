"use client";

/**
 * 파일명: src/components/dashboard/HeaderBar.tsx
 * 역할: 상단 헤더 제어 바
 *  - 🚨 실시간 USB 3색 경광등(타워램프) 상태 위젯 (적/황/녹 LED 애니메이션, [🔕 경광등 부저만 끄기], [⚡ 경광등 테스트])
 *  - FND 4단위 원클릭 변환기 (0:PSI, 1:Bar, 2:MPa, 3:%)
 *  - 유지보수자 4자리 PIN 잠금 (1234, 해제 시 5분=300초 카운트다운 후 자동 잠금)
 *  - 한국어 TTS 음성안내 토글 (Web Speech API + Web Audio API 비프음)
 *  - [📡 RJ-45(XBL-EMTA) 통신진단 & 하드웨어 결선 가이드] 버튼
 *  - [📱 모바일 접속 주소] & [💾 FA 표준값 저장/복원(영점 보존)] 버튼
 */

import React from "react";
import {
  APP_UPDATE_STAMP,
  BubbleSpeedMode,
  DepletionAlarmMode,
  DiagnosticsData,
  LanguageMode,
  PressureUnit,
  TowerLampState,
} from "./types";

interface HeaderBarProps {
  unit: PressureUnit;
  onChangeUnit: (u: PressureUnit) => void;
  langMode?: LanguageMode;
  onToggleLangMode?: () => void;
  bubbleSpeed?: BubbleSpeedMode;
  onToggleBubbleSpeed?: () => void;
  warnPressureEnabled?: boolean;
  warnAutoRestoreRemainSec?: number | null;
  onToggleWarnPressure?: (autoRestore2h?: boolean) => void;
  preSwitchAlertEnabled?: boolean;
  onTogglePreSwitchAlert?: () => void;
  depletionAlarmMode?: DepletionAlarmMode;
  onChangeDepletionAlarmMode?: (mode: DepletionAlarmMode) => void;
  isUnlocked: boolean;
  unlockRemainSec: number;
  onClickPinToggle: () => void;
  onOpenPinChange?: () => void;
  ttsEnabled: boolean;
  onToggleTts: () => void;
  onTestVoice?: () => void;
  diagnostics: DiagnosticsData;
  towerLamp: TowerLampState;
  onMuteTowerBuzzer: () => void;
  onTestTowerLamp: () => void;
  onOpenHardwareModal: () => void;
  onOpenMobileModal: () => void;
  onOpenFaModal: () => void;
  dangerCount: number;
  faultCount: number;
  wsConnected?: boolean;
  virtualDataEnabled?: boolean;
  onToggleVirtualData?: () => void;
}

const UNIT_OPTIONS: { code: PressureUnit; label: string; desc: string }[] = [
  { code: 0, label: "0: PSI", desc: "×14.5" },
  { code: 1, label: "1: Bar", desc: "기본" },
  { code: 2, label: "2: MPa", desc: "×0.1" },
  { code: 3, label: "3: %", desc: "잔량%" },
];

export default function HeaderBar({
  unit,
  onChangeUnit,
  langMode = "KO",
  onToggleLangMode,
  bubbleSpeed = "NORMAL",
  onToggleBubbleSpeed,
  warnPressureEnabled = true,
  warnAutoRestoreRemainSec = null,
  onToggleWarnPressure,
  preSwitchAlertEnabled = true,
  onTogglePreSwitchAlert,
  depletionAlarmMode = "STANDALONE",
  onChangeDepletionAlarmMode,
  isUnlocked,
  unlockRemainSec,
  onClickPinToggle,
  onOpenPinChange,
  ttsEnabled,
  onToggleTts,
  onTestVoice,
  diagnostics,
  towerLamp,
  onMuteTowerBuzzer,
  onTestTowerLamp,
  onOpenHardwareModal,
  onOpenMobileModal,
  onOpenFaModal,
  dangerCount,
  faultCount,
  wsConnected = false,
  virtualDataEnabled = false,
  onToggleVirtualData,
}: HeaderBarProps) {
  const formatRemain = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
  };

  return (
    <header className="no-print sticky top-0 z-30 border-b border-slate-800 bg-slate-950/95 backdrop-blur px-4 py-3">
      <div className="mx-auto flex max-w-[2560px] flex-wrap items-center justify-between gap-3">
        {/* 좌측: 시스템 로고 및 PLC 실시간 연결 배지 */}
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-11 shrink-0 px-3 items-center justify-center rounded-xl bg-gradient-to-br from-cyan-500 to-blue-600 font-black text-white shadow-lg shadow-cyan-500/20 tracking-tight text-sm">
            🛡️ GAS
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-base sm:text-lg font-extrabold tracking-tight text-white whitespace-nowrap">
                특수가스 스마트 관제 시스템
              </h1>
              <span className="inline-flex items-center rounded-md bg-cyan-500/15 px-2 py-0.5 font-mono text-[11px] font-black text-cyan-300 border border-cyan-500/40 whitespace-nowrap">
                11뱅크 · 22실린더 (CH-01~22)
              </span>
              {/* 모바일에서 이 버전 스탬프(≈660px)가 한 줄로 늘어나 페이지 전체 가로 넘침을 만들던 문제 → 좁은 화면에서는 줄바꿈 허용 */}
              <span className="inline-flex max-w-full items-center rounded-md bg-amber-400/20 px-2 py-0.5 text-left font-mono text-[11px] font-extrabold text-amber-300 border border-amber-400/50 break-keep lg:whitespace-nowrap">
                🕒 {APP_UPDATE_STAMP}
              </span>
              <span className="hidden 2xl:inline-flex items-center rounded-md bg-slate-800 px-2 py-0.5 text-xs font-semibold text-cyan-300 border border-slate-700 whitespace-nowrap">
                가스캐비닛 5뱅크(1~5호) · 오토체인지 6뱅크(1~6호)
              </span>
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-400">
              {(() => {
                // 브릿지 연결 여부(wsConnected)가 아닌 실제 PLC RX 데이터 수신 여부를 기준으로 표시등 결정
                const isPlcRxConnected = Boolean(
                  wsConnected &&
                    diagnostics.plcConnected &&
                    diagnostics.plcRxActive !== false
                );
                // 모의 PLC(127.0.0.1) 여부 — 실제 현장 PLC(192.168.20.2)와 혼동 방지 표기
                const isMockPlc = Boolean(diagnostics.isMockPlc) || diagnostics.plcIp === "127.0.0.1";
                const isMockBlocked = isMockPlc && !virtualDataEnabled;
                return (
                  <>
                  <span className="inline-flex items-center gap-1.5 font-medium whitespace-nowrap">
                    <span
                      className={`h-2.5 w-2.5 rounded-full ${
                        isPlcRxConnected
                          ? "bg-emerald-400 animate-pulse"
                          : isMockBlocked
                            ? "bg-amber-400"
                            : "bg-rose-500"
                      }`}
                    />
                    {isPlcRxConnected
                      ? `PLC RX 수신 중 (${diagnostics.protocol} ${diagnostics.plcIp}:${diagnostics.plcPort} · ${diagnostics.latencyMs}ms)${isMockPlc ? " · 모의 PLC" : ""}`
                      : isMockBlocked
                        ? `🚫 모의 PLC 수신 차단 · 가상데이터 OFF (${diagnostics.plcIp}:${diagnostics.plcPort})`
                        : `PLC RX 미수신 · 연결 대기 (${diagnostics.plcIp}:${diagnostics.plcPort})`}
                  </span>
                  {isMockPlc && (
                    <span className="inline-flex items-center rounded border border-amber-400/60 bg-amber-400/15 px-1.5 py-0.5 font-mono text-[10px] font-black text-amber-300 whitespace-nowrap">
                      (모의 PLC · 127.0.0.1)
                    </span>
                  )}
                  </>
                );
              })()}
              {onToggleVirtualData && (
                <button
                  type="button"
                  onClick={onToggleVirtualData}
                  title="가상 시뮬레이션 데이터 출력 여부를 전환합니다 (초기값 OFF)"
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-extrabold transition-all whitespace-nowrap ${
                    virtualDataEnabled
                      ? "border-amber-400/50 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25"
                      : "border-slate-600 bg-slate-800 text-slate-300 hover:bg-slate-700"
                  }`}
                >
                  {virtualDataEnabled ? "🧪 가상데이터 ON (끄기)" : "🚫 가상데이터 OFF (실측대기)"}
                </button>
              )}
              {dangerCount > 0 && (
                <span className="rounded bg-rose-500/20 border border-rose-500/50 px-2 py-0.5 text-rose-300 font-bold animate-pulse whitespace-nowrap">
                  🚨 위험 {dangerCount}채널
                </span>
              )}
              {faultCount > 0 && (
                <span className="rounded bg-purple-500/20 border border-purple-500/50 px-2 py-0.5 text-purple-300 font-bold whitespace-nowrap">
                  ⚡ 센서점검 {faultCount}채널
                </span>
              )}
            </div>
          </div>
        </div>

        {/* 우측: USB 3색 타워램프 위젯 & 글로벌 컨트롤 버튼 그룹 */}
        <div className="flex flex-wrap items-center gap-2">
          {/* 🚨 실시간 USB 3색 경광등(타워램프) 상태 위젯 */}
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 shadow-inner">
            <div className="flex items-center gap-1.5 pr-1">
              <span className="text-[11px] font-extrabold text-slate-300">
                🚨 USB 경광등
              </span>
              {/* 적색(Red) LED */}
              <span
                title={`적색(Red): ${towerLamp.red}`}
                className={`h-4 w-4 rounded-full border transition-all ${
                  towerLamp.red === "ON"
                    ? "border-rose-300 bg-rose-500 shadow-[0_0_10px_#f43f5e]"
                    : towerLamp.red === "BLINK"
                    ? "border-rose-300 bg-rose-500 shadow-[0_0_12px_#f43f5e] animate-ping"
                    : "border-slate-700 bg-rose-950/40 opacity-35"
                }`}
              />
              {/* 황색(Yellow) LED */}
              <span
                title={`황색(Yellow): ${towerLamp.yellow}`}
                className={`h-4 w-4 rounded-full border transition-all ${
                  towerLamp.yellow === "ON"
                    ? "border-amber-200 bg-amber-400 shadow-[0_0_10px_#fbbf24]"
                    : towerLamp.yellow === "BLINK"
                    ? "border-amber-200 bg-amber-400 shadow-[0_0_12px_#fbbf24] animate-pulse"
                    : "border-slate-700 bg-amber-950/40 opacity-35"
                }`}
              />
              {/* 녹색(Green) LED */}
              <span
                title={`녹색(Green): ${towerLamp.green}`}
                className={`h-4 w-4 rounded-full border transition-all ${
                  towerLamp.green !== "OFF"
                    ? "border-emerald-200 bg-emerald-400 shadow-[0_0_10px_#34d399]"
                    : "border-slate-700 bg-emerald-950/40 opacity-35"
                }`}
              />
              <span
                className={`ml-1 rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                  towerLamp.buzzer === "ON"
                    ? "bg-rose-500/30 text-rose-200 animate-pulse"
                    : "bg-slate-800 text-slate-400"
                }`}
              >
                {towerLamp.testing
                  ? "전체점등 TEST"
                  : towerLamp.buzzer === "ON"
                  ? "🔊 부저 ON"
                  : towerLamp.buzzerMuted
                  ? "🔕 부저음소거"
                  : "부저 OFF"}
              </span>
            </div>

            <button
              type="button"
              onClick={onMuteTowerBuzzer}
              className="min-h-[34px] rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-extrabold text-amber-200 hover:bg-amber-500/25 transition-all"
            >
              🔕 경광등 부저만 끄기
            </button>
            <button
              type="button"
              onClick={onTestTowerLamp}
              className="min-h-[34px] rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-extrabold text-cyan-200 hover:bg-cyan-500/25 transition-all"
            >
              ⚡ 경광등 테스트
            </button>
          </div>

          {/* 1. FND 4단위 원클릭 변환기 (10번 스펙) */}
          <div
            className="flex items-center rounded-xl border border-slate-700 bg-slate-900 p-1"
            title="10번 스펙: FND 4단위 원클릭 변환기"
          >
            {UNIT_OPTIONS.map((opt) => (
              <button
                key={opt.code}
                type="button"
                onClick={() => onChangeUnit(opt.code)}
                className={`min-h-[36px] px-2.5 py-1 rounded-lg text-xs font-bold transition-all ${
                  unit === opt.code
                    ? "bg-cyan-500 text-slate-950 shadow"
                    : "text-slate-300 hover:bg-slate-800"
                }`}
              >
                <div>{opt.label}</div>
                <div className="text-[10px] opacity-80">{opt.desc}</div>
              </button>
            ))}
          </div>

          {/* 1.5 한/영 전환 · 뽀글이 속도 · 예고압력 On/Off · 30분전 사전알림 */}
          <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 p-1">
            {onToggleLangMode && (
              <button
                type="button"
                onClick={onToggleLangMode}
                title="뱅크 가스명 및 상태 배지 한글/영문 전환"
                className={`min-h-[36px] rounded-lg px-2.5 py-1 text-xs font-extrabold transition-all whitespace-nowrap ${
                  langMode === "EN"
                    ? "bg-indigo-500 text-white shadow"
                    : "bg-slate-800 text-cyan-200 hover:bg-slate-700"
                }`}
              >
                {langMode === "KO" ? "🌐 한글 / ENG" : "🌐 ENG / 한글"}
              </button>
            )}
            {onToggleBubbleSpeed && (
              <button
                type="button"
                onClick={onToggleBubbleSpeed}
                title="실린더 내부 가스 뽀글이 상승 속도 선택 (보통 / 느리게)"
                className={`min-h-[36px] rounded-lg px-2.5 py-1 text-xs font-extrabold transition-all whitespace-nowrap ${
                  bubbleSpeed === "SLOW"
                    ? "bg-teal-500/25 border border-teal-400/60 text-teal-200"
                    : "bg-slate-800 text-slate-200 hover:bg-slate-700"
                }`}
              >
                {bubbleSpeed === "NORMAL" ? "🫧 뽀글이: 보통" : "🫧 뽀글이: 느리게"}
              </button>
            )}
            {onToggleWarnPressure && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onToggleWarnPressure(false)}
                  title="예고(주의) 압력 알람 및 표시 On/Off (절체 위험 알람은 항상 유지)"
                  className={`min-h-[36px] rounded-lg px-2.5 py-1 text-xs font-extrabold transition-all whitespace-nowrap ${
                    warnPressureEnabled
                      ? "bg-amber-500/20 border border-amber-400/50 text-amber-200 hover:bg-amber-500/30"
                      : "bg-rose-500/25 border border-rose-400 text-rose-200 animate-pulse"
                  }`}
                >
                  {warnPressureEnabled
                    ? "🔔 예고압력 ON"
                    : `⚠️ 예고압력 감시 꺼짐${
                        warnAutoRestoreRemainSec !== null
                          ? ` (${formatRemain(warnAutoRestoreRemainSec)} 후 자동복귀)`
                          : ""
                      }`}
                </button>
                {warnPressureEnabled && (
                  <button
                    type="button"
                    onClick={() => onToggleWarnPressure(true)}
                    title="2시간 동안만 예고압력을 끄고 이후 자동으로 다시 켭니다"
                    className="min-h-[36px] rounded-lg border border-slate-700 bg-slate-800/80 px-2 py-1 text-[11px] font-bold text-slate-300 hover:border-amber-400/50 hover:text-amber-200 transition-all whitespace-nowrap"
                  >
                    ⏱️ 2h 임시OFF
                  </button>
                )}
              </div>
            )}
            {onTogglePreSwitchAlert && (
              <button
                type="button"
                onClick={onTogglePreSwitchAlert}
                title="Smart AI 감압속도 기반 교체압력 도달 30분 전 사전 알림"
                className={`min-h-[36px] rounded-lg px-2.5 py-1 text-xs font-extrabold transition-all whitespace-nowrap ${
                  preSwitchAlertEnabled
                    ? "bg-sky-500/20 border border-sky-400/50 text-sky-200"
                    : "bg-slate-800 text-slate-400 hover:bg-slate-700"
                }`}
              >
                {preSwitchAlertEnabled ? "⏳ 30분전 알림 ON" : "⏳ 30분전 알림 OFF"}
              </button>
            )}
            {onChangeDepletionAlarmMode && (
              <div
                className="flex items-center rounded-lg border border-slate-700 bg-slate-900/90 p-0.5"
                title="소진경보 선택: 단독(실측 압력 7bar/5bar 이하 교체 표시) / PLC 연동(PLC 소진비트 OR 실측 교체압력 이하 — 페일세이프). 공급·대기·뽀글이·공급압력은 두 모드 모두 동일하게 표시됩니다."
              >
                <span className="px-2 text-[11px] font-bold text-slate-400 whitespace-nowrap">
                  소진경보
                </span>
                <button
                  type="button"
                  onClick={() => onChangeDepletionAlarmMode("STANDALONE")}
                  className={`min-h-[30px] rounded-md px-2 py-1 text-[11px] font-extrabold transition-all whitespace-nowrap ${
                    depletionAlarmMode === "STANDALONE"
                      ? "bg-amber-500/25 border border-amber-400/60 text-amber-200"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  단독
                </button>
                <button
                  type="button"
                  onClick={() => onChangeDepletionAlarmMode("PLC_LINKED")}
                  className={`min-h-[30px] rounded-md px-2 py-1 text-[11px] font-extrabold transition-all whitespace-nowrap ${
                    depletionAlarmMode === "PLC_LINKED"
                      ? "bg-emerald-500/25 border border-emerald-400/60 text-emerald-200"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  PLC연동
                </button>
              </div>
            )}
          </div>

          {/* 2. 유지보수자 PIN 잠금 & PIN 변경 버튼 */}
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onClickPinToggle}
              className={`min-h-[44px] flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-bold border transition-all ${
                isUnlocked
                  ? "border-amber-400/60 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30"
                  : "border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800"
              }`}
            >
              <span>{isUnlocked ? "🔓 관리자 해제됨" : "🔒 관리자 PIN 잠금"}</span>
              {isUnlocked && (
                <span className="rounded bg-amber-400/20 px-1.5 py-0.5 font-mono text-amber-300">
                  {formatRemain(unlockRemainSec)}
                </span>
              )}
            </button>
            {onOpenPinChange && (
              <button
                type="button"
                onClick={onOpenPinChange}
                title="관리자 PIN 비밀번호 변경"
                className="min-h-[44px] rounded-xl border border-slate-700 bg-slate-900 px-2.5 py-2 text-xs font-bold text-slate-300 hover:border-amber-400/50 hover:text-amber-200 transition-all"
              >
                🔑 PIN변경
              </button>
            )}
          </div>

          {/* 3. Qwen3-TTS 인간형 한국어 음성안내 토글 & 즉시 들어보기 */}
          <div className="flex items-center gap-1 rounded-xl border border-slate-700 bg-slate-900 p-1">
            <button
              type="button"
              onClick={onToggleTts}
              className={`min-h-[36px] flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-bold transition-all ${
                ttsEnabled
                  ? "bg-emerald-500/25 text-emerald-200 border border-emerald-500/50"
                  : "text-slate-400 hover:bg-slate-800"
              }`}
            >
              <span>
                {ttsEnabled ? "🔊 Qwen3-TTS 음성 켜짐" : "🔇 AI 음성 꺼짐"}
              </span>
            </button>
            {onTestVoice && (
              <button
                type="button"
                onClick={onTestVoice}
                title="자연스러운 인간형 한국어 경보 음성을 즉시 테스트합니다"
                className="min-h-[36px] rounded-lg border border-purple-500/40 bg-purple-500/20 px-2.5 py-1 text-xs font-extrabold text-purple-200 hover:bg-purple-500/30 transition-all"
              >
                🎙️ AI 음성 들어보기
              </button>
            )}
          </div>

          {/* 4. [📡 RJ-45(XBL-EMTA) 통신진단 & 하드웨어 결선 가이드] 버튼 */}
          <button
            type="button"
            onClick={onOpenHardwareModal}
            className="min-h-[42px] flex items-center gap-1.5 rounded-xl border border-cyan-500/50 bg-cyan-500/15 px-3 py-2 text-xs font-bold text-cyan-200 hover:bg-cyan-500/25 transition-all"
          >
            <span>📡 RJ-45(XBL-EMTA) 통신진단 & 결선 가이드</span>
          </button>

          {/* 5. [📱 모바일 접속 주소] */}
          <button
            type="button"
            onClick={onOpenMobileModal}
            className="min-h-[42px] flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-bold text-slate-200 hover:bg-slate-800 transition-all"
          >
            <span>📱 모바일 접속</span>
          </button>

          {/* 6. [💾 FA 표준값 저장/복원(영점 보존)] */}
          <button
            type="button"
            onClick={onOpenFaModal}
            className="min-h-[42px] flex items-center gap-1.5 rounded-xl border border-indigo-500/50 bg-indigo-500/15 px-3 py-2 text-xs font-bold text-indigo-200 hover:bg-indigo-500/25 transition-all"
          >
            <span>💾 FA 표준값 저장/복원</span>
          </button>
        </div>
      </div>
    </header>
  );
}
