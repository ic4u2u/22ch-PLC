"use client";

/**
 * 파일명: src/components/dashboard/BankManifoldTab.tsx
 * 역할: [탭 2] 🔀 11뱅크 A/B 매니폴드 뷰 (가스캐비넷 5CH / 오토체인지 6CH 구역 분리 UI/UX)
 *  - 1) 가스캐비넷 5CH (모두 A/B 구성 · 10개 실린더: BANK-01 ~ BANK-05)
 *  - 2) 오토체인지 6CH (모두 A/B 구성 · 12개 실린더: BANK-06 ~ BANK-11)
 *  - 좌우 A/B 실린더 + 중앙 POU 공급 화살표 + 0:Auto / 1:Smart AI / 2:Dual / 3:Moni 4모드 제어
 */

import React, { useState } from "react";
import {
  BankConfig,
  ChannelData,
  LanguageMode,
  PressureUnit,
  formatPressureByUnit,
  getBankFacilityMeta,
  getDisplayGasName,
  getUnitLabel,
} from "./types";

interface BankManifoldTabProps {
  banks: BankConfig[];
  channels: ChannelData[];
  unit: PressureUnit;
  langMode?: LanguageMode;
  warnPressureEnabled?: boolean;
  isUnlocked: boolean;
  onUpdateBank: (
    bankId: string,
    updates: Partial<BankConfig>,
    detail: string
  ) => void;
  onToggleValve?: (channelId: number, nextValveState: number) => void;
  onToggleSupplySwitch?: (bankNumber: number, nextOn: boolean) => void;
  onRequestPin: () => void;
}

const MODE_LABELS: { mode: 0 | 1 | 2 | 3; label: string }[] = [
  { mode: 0, label: "자동절체" },
  { mode: 1, label: "지능형절체" },
  { mode: 2, label: "동시공급" },
  { mode: 3, label: "감시전용" },
];

export default function BankManifoldTab({
  banks,
  channels,
  unit,
  langMode = "KO",
  warnPressureEnabled = true,
  isUnlocked,
  onUpdateBank,
  onToggleValve,
  onToggleSupplySwitch,
  onRequestPin,
}: BankManifoldTabProps) {
  const [zoneFilter, setZoneFilter] = useState<"ALL" | "CABINET" | "AUTO_CHANGE">(
    "ALL"
  );
  const [manualModalOpen, setManualModalOpen] = useState(false);
  const [manualTab, setManualTab] = useState<"RAW" | "GUIDE">("RAW");
  const [rawManualText, setRawManualText] = useState<string>("");
  const unitLabel = getUnitLabel(unit);

  const openManualModal = async () => {
    setManualModalOpen(true);
    if (!rawManualText) {
      try {
        const res = await fetch("/manual.txt");
        if (res.ok) {
          setRawManualText(await res.text());
        }
      } catch {}
    }
  };

  const cabinetBanks = banks.filter((b) => b.bankNumber <= 5);
  const autoChangeBanks = banks.filter((b) => b.bankNumber >= 6);

  const handleParamAdjust = (
    bank: BankConfig,
    field: "runTimeSec" | "mxFixedSec" | "outputVoltage" | "switchPressureBar",
    delta: number,
    min: number,
    max: number,
    label: string
  ) => {
    if (!isUnlocked) {
      onRequestPin();
      return;
    }
    const cur = Number(bank[field] || 0);
    const next = Number(Math.max(min, Math.min(max, cur + delta)).toFixed(1));
    onUpdateBank(
      bank.id,
      { [field]: next },
      `${bank.id} ${label} 변경 (${cur.toFixed(1)} → ${next.toFixed(1)})`
    );
  };

  const renderBankCard = (bank: BankConfig) => {
    const chA = channels[bank.chA - 1];
    const chB = channels[bank.chB - 1];
    const isAActive = bank.activeSide !== "B";
    const isDual = bank.mode === 2;
    const meta = getBankFacilityMeta(bank.bankNumber);
    const isCabinet = meta.zone === "CABINET";
    const isExternalCabinet =
      bank.isExternalCabinet ?? (bank.bankNumber >= 6 && bank.bankNumber <= 10);
    const isSupplyOn = bank.supplySwitchOn ?? true;
    const hasPlcEmptyAlarm = Boolean(chA?.plcEmptyAlarm || chB?.plcEmptyAlarm);

    return (
      <div
        key={bank.id}
        className={`rounded-2xl border p-4 transition-all ${
          bank.standbyEmptyWarn
            ? "border-amber-400 bg-amber-950/20 shadow-lg shadow-amber-500/10"
            : isCabinet
            ? "border-sky-500/35 bg-slate-900/95"
            : "border-emerald-500/35 bg-slate-900/95"
        }`}
      >
        {/* 상단: 뱅크명, 가스 종류, 예비통 상태 (구역 타이틀과 중복되는 호기명 배지 생략) */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-md bg-cyan-500/20 border border-cyan-400/50 px-2.5 py-0.5 text-xs font-black text-cyan-200 whitespace-nowrap">
              {meta.bankCode}
            </span>
            <span className="text-sm font-extrabold text-white whitespace-nowrap">
              {getDisplayGasName(bank, langMode)}
            </span>
            {isExternalCabinet && (
              <span className="rounded-md bg-slate-800 border border-slate-600 px-2 py-0.5 text-[10px] font-bold text-slate-300 whitespace-nowrap">
                👁️ 외부캐비넷 감시전용
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {hasPlcEmptyAlarm && (
              <span className="rounded-lg border border-rose-500 bg-rose-500/25 px-2 py-0.5 text-[11px] font-extrabold text-rose-200 animate-pulse whitespace-nowrap">
                🚨 PLC 소진경보
              </span>
            )}
            {bank.standbyEmptyWarn ? (
              <span className="rounded-lg border border-amber-400 bg-amber-500/25 px-2 py-0.5 text-[11px] font-extrabold text-amber-200 animate-pulse whitespace-nowrap">
                ⚠️ 예비 실린더 교체요망
              </span>
            ) : (
              <span className="rounded-lg bg-emerald-500/15 px-2 py-0.5 text-[11px] font-bold text-emerald-300 whitespace-nowrap">
                {bank.standbyReady ? "✅ 예비대기 완료" : "🔄 매니폴드 정상"}
              </span>
            )}
          </div>
        </div>

        {/* 좌우 A/B 실린더 + 중앙 공정공급 화살표 다이어그램 */}
        <div className="mt-3 grid grid-cols-3 items-center gap-2 rounded-xl border border-slate-800 bg-slate-950 p-3">
          {/* 좌측 A실린더 [CH-홀수] */}
          <div
            className={`rounded-xl border p-2.5 text-center ${
              isAActive || isDual
                ? "border-emerald-500/60 bg-emerald-950/25"
                : "border-slate-800 bg-slate-900/60"
            }`}
          >
            <div className="text-[11px] font-extrabold text-blue-200 whitespace-nowrap">
              A실린더 [CH-{String(bank.chA).padStart(2, "0")}]
            </div>
            <div className="mt-1 font-mono tabular-nums text-lg font-black text-white whitespace-nowrap">
              {chA ? formatPressureByUnit(chA.pressureBar, unit, chA.maxBar) : "0"}{" "}
              <span className="text-[10px] text-cyan-400">{unitLabel}</span>
            </div>
            <div className="mt-1 text-[10px] font-bold text-emerald-300 whitespace-nowrap">
              {isDual
                ? "🟢 동시공급"
                : isAActive
                ? "🟢 공급중"
                : "⚪ 예비대기"}
            </div>
          </div>

          {/* 중앙 공정공급 화살표 */}
          <div className="flex flex-col items-center justify-center text-center">
            <div className="rounded-lg border border-cyan-500/40 bg-cyan-950/40 px-2.5 py-1 text-[11px] font-black text-cyan-300 whitespace-nowrap">
              ⬆️ 공정공급 배관
            </div>
            <div className="mt-1.5 font-mono text-sm font-black text-emerald-400 whitespace-nowrap">
              {isDual
                ? "A ➔ 공정 ⬅ B"
                : isAActive
                ? "A ━━━▶ 공정"
                : "공정 ◀━━━ B"}
            </div>
            {bank.switchingRemainingSec !== null &&
              bank.switchingRemainingSec !== undefined && (
                <div className="mt-1 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-300 animate-pulse whitespace-nowrap">
                  절체 지연 {bank.switchingRemainingSec}초
                </div>
              )}
            {isExternalCabinet ? (
              <span className="mt-2 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] font-bold text-slate-400 whitespace-nowrap">
                👁️ 감시전용 (제어불가)
              </span>
            ) : (
              <div className="mt-2 flex flex-col gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    if (!isUnlocked) return onRequestPin();
                    const nextSide = isAActive ? "B" : "A";
                    const nextOpenChId = nextSide === "A" ? bank.chA : bank.chB;
                    if (onToggleValve) {
                      onToggleValve(nextOpenChId, 0);
                    } else {
                      onUpdateBank(
                        bank.id,
                        { activeSide: nextSide },
                        `${meta.bankCode} 수동 공급 실린더 전환 (${bank.activeSide}실린더 → ${nextSide}실린더)`
                      );
                    }
                  }}
                  className="rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 text-[10px] font-bold text-slate-200 hover:bg-slate-700 whitespace-nowrap"
                >
                  🔄 A/B 수동 절체
                </button>
                {onToggleSupplySwitch && (
                  <button
                    type="button"
                    onClick={() => {
                      if (!isUnlocked) return onRequestPin();
                      onToggleSupplySwitch(bank.bankNumber, !isSupplyOn);
                    }}
                    title={`PLC 가스공급스위치(${bank.plcSupplySwitchAddr || "M"}) ON:공급 / OFF:차단`}
                    className={`rounded-lg border px-2 py-1 text-[10px] font-extrabold transition-all whitespace-nowrap ${
                      isSupplyOn
                        ? "border-emerald-500/60 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30"
                        : "border-rose-500/60 bg-rose-500/20 text-rose-200 hover:bg-rose-500/30"
                    }`}
                  >
                    {isSupplyOn ? "🟢 가스공급 ON" : "🔴 공급차단 OFF"}
                  </button>
                )}
              </div>
            )}
          </div>

          {/* 우측 B실린더 [CH-짝수] */}
          <div
            className={`rounded-xl border p-2.5 text-center ${
              !isAActive || isDual
                ? "border-emerald-500/60 bg-emerald-950/25"
                : "border-slate-800 bg-slate-900/60"
            }`}
          >
            <div className="text-[11px] font-extrabold text-teal-200 whitespace-nowrap">
              B실린더 [CH-{String(bank.chB).padStart(2, "0")}]
            </div>
            <div className="mt-1 font-mono tabular-nums text-lg font-black text-white whitespace-nowrap">
              {chB ? formatPressureByUnit(chB.pressureBar, unit, chB.maxBar) : "0"}{" "}
              <span className="text-[10px] text-cyan-400">{unitLabel}</span>
            </div>
            <div className="mt-1 text-[10px] font-bold text-amber-300 whitespace-nowrap">
              {isDual
                ? "🟢 동시공급"
                : !isAActive
                ? "🟢 공급중"
                : "⚪ 예비대기"}
            </div>
          </div>
        </div>

        {/* 4대 운전 모드 선택 */}
        <div className="mt-3 grid grid-cols-4 gap-1.5">
          {MODE_LABELS.map((m) => (
            <button
              key={m.mode}
              type="button"
              onClick={() => {
                if (!isUnlocked) return onRequestPin();
                onUpdateBank(
                  bank.id,
                  { mode: m.mode },
                  `${bank.id} 운전 모드 변경 → ${m.label}`
                );
              }}
              className={`min-h-[38px] rounded-xl text-xs font-extrabold transition-all ${
                bank.mode === m.mode
                  ? "bg-cyan-500 text-slate-950 shadow"
                  : "bg-slate-800 text-slate-300 hover:bg-slate-700"
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>

        {/* 0.1 단위 정밀 파라미터 조절 */}
        <div className="mt-3 space-y-2 rounded-xl border border-slate-800 bg-slate-950/80 p-3 text-xs">
          <div className="flex items-center justify-between">
            <span className="text-slate-400 whitespace-nowrap">⏱️ 절체유지시간 (4.0~8.0초)</span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  handleParamAdjust(bank, "runTimeSec", -0.1, 4.0, 8.0, "절체유지시간")
                }
                className="h-7 w-8 rounded bg-slate-800 font-bold hover:bg-slate-700"
              >
                -0.1
              </button>
              <span className="w-14 text-center font-mono font-bold text-cyan-300">
                {Number(bank.runTimeSec).toFixed(1)}초
              </span>
              <button
                type="button"
                onClick={() =>
                  handleParamAdjust(bank, "runTimeSec", +0.1, 4.0, 8.0, "절체유지시간")
                }
                className="h-7 w-8 rounded bg-slate-800 font-bold hover:bg-slate-700"
              >
                +0.1
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between">
            <span className="text-slate-400 whitespace-nowrap">
              🧠 {bank.mode === 1 ? "지능형절체 산출시간" : "자동절체 지연시간"}
            </span>
            {bank.mode === 1 ? (
              <span className="rounded bg-emerald-500/20 px-2 py-0.5 font-mono font-extrabold text-emerald-300 whitespace-nowrap">
                {Number(bank.computedAiN || 1.8).toFixed(1)}초 (실시간 감압률 산출)
              </span>
            ) : (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    handleParamAdjust(
                      bank,
                      "mxFixedSec",
                      -0.1,
                      0.5,
                      Number((bank.runTimeSec - 0.5).toFixed(1)),
                      "지연시간"
                    )
                  }
                  className="h-7 w-8 rounded bg-slate-800 font-bold hover:bg-slate-700"
                >
                  -0.1
                </button>
                <span className="w-14 text-center font-mono font-bold text-amber-300">
                  {Number(bank.mxFixedSec).toFixed(1)}초
                </span>
                <button
                  type="button"
                  onClick={() =>
                    handleParamAdjust(
                      bank,
                      "mxFixedSec",
                      +0.1,
                      0.5,
                      Number((bank.runTimeSec - 0.5).toFixed(1)),
                      "지연시간"
                    )
                  }
                  className="h-7 w-8 rounded bg-slate-800 font-bold hover:bg-slate-700"
                >
                  +0.1
                </button>
              </div>
            )}
          </div>

          <div className="flex items-center justify-between">
            <span className="text-rose-300 font-bold">
              🎯 개별 교체압력 ({bank.gasCode?.includes("C2H2") ? "기본 5.0b" : "기본 7.0b"})
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  handleParamAdjust(
                    bank,
                    "switchPressureBar",
                    -0.5,
                    2.0,
                    50.0,
                    "교체압력"
                  )
                }
                className="h-7 w-9 rounded bg-slate-800 font-bold hover:bg-slate-700"
              >
                -0.5
              </button>
              <span className="w-16 text-center font-mono font-black text-amber-300">
                {Number(bank.switchPressureBar ?? 7.0).toFixed(1)}b
              </span>
              <button
                type="button"
                onClick={() =>
                  handleParamAdjust(
                    bank,
                    "switchPressureBar",
                    +0.5,
                    2.0,
                    50.0,
                    "교체압력"
                  )
                }
                className="h-7 w-9 rounded bg-slate-800 font-bold hover:bg-slate-700"
              >
                +0.5
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between">
            <span className="text-slate-400">⚡ 출력전압 (12.0~15.0V)</span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  handleParamAdjust(bank, "outputVoltage", -0.1, 12.0, 15.0, "출력전압")
                }
                className="h-7 w-8 rounded bg-slate-800 font-bold hover:bg-slate-700"
              >
                -0.1
              </button>
              <span className="w-14 text-center font-mono font-bold text-indigo-300">
                {Number(bank.outputVoltage).toFixed(1)}V
              </span>
              <button
                type="button"
                onClick={() =>
                  handleParamAdjust(bank, "outputVoltage", +0.1, 12.0, 15.0, "출력전압")
                }
                className="h-7 w-8 rounded bg-slate-800 font-bold hover:bg-slate-700"
              >
                +0.1
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-5">
      {/* 상단 구역 선택 필터 바 */}
      <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-slate-800 bg-slate-900/90 p-2.5">
        <button
          type="button"
          onClick={() => setZoneFilter("ALL")}
          className={`min-h-[40px] rounded-xl px-4 py-1.5 text-xs sm:text-sm font-extrabold transition-all whitespace-nowrap ${
            zoneFilter === "ALL"
              ? "bg-cyan-500 text-slate-950 shadow"
              : "bg-slate-800 text-slate-300 hover:bg-slate-700"
          }`}
        >
          📊 전체 11뱅크 (22실린더)
        </button>
        <button
          type="button"
          onClick={() => setZoneFilter("CABINET")}
          className={`min-h-[40px] rounded-xl px-4 py-1.5 text-xs sm:text-sm font-extrabold transition-all whitespace-nowrap ${
            zoneFilter === "CABINET"
              ? "bg-sky-500 text-slate-950 shadow"
              : "bg-slate-800 text-sky-300 hover:bg-slate-700"
          }`}
        >
          🗄️ 제1구역: 가스캐비닛 5뱅크 (1~5번 뱅크 · 10실린더)
        </button>
        <button
          type="button"
          onClick={() => setZoneFilter("AUTO_CHANGE")}
          className={`min-h-[40px] rounded-xl px-4 py-1.5 text-xs sm:text-sm font-extrabold transition-all whitespace-nowrap ${
            zoneFilter === "AUTO_CHANGE"
              ? "bg-emerald-500 text-slate-950 shadow"
              : "bg-slate-800 text-emerald-300 hover:bg-slate-700"
          }`}
        >
          🔄 제2·3구역: 오토체인지 6뱅크 (6~11번 뱅크 · 12실린더)
        </button>

        {/* 우측: 오프라인 매뉴얼 파일 보기 버튼 */}
        <button
          type="button"
          onClick={openManualModal}
          className="ml-auto min-h-[40px] rounded-xl border border-amber-400/60 bg-amber-400 px-4 py-1.5 text-xs sm:text-sm font-black text-slate-950 shadow hover:bg-amber-300 transition-all whitespace-nowrap"
        >
          📘 매뉴얼 파일
        </button>
      </div>

      {/* 제1구역: 가스캐비닛 5뱅크 (10실린더) */}
      {(zoneFilter === "ALL" || zoneFilter === "CABINET") && (
        <section className="rounded-3xl border-2 border-sky-500/40 bg-sky-950/10 p-4 sm:p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-sky-500/30 pb-2.5">
            <span className="text-sm sm:text-base font-extrabold text-sky-300 whitespace-nowrap">
              🗄️ 제1구역: 가스캐비닛 5뱅크 (1~5호 · 10실린더 : 고순도메탄, 일반메탄, 고순도수소, 혼합가스, 아세틸렌)
            </span>
            <span className="font-mono text-xs text-slate-400 whitespace-nowrap">
              1번 ~ 5번 뱅크 (CH-01 ~ CH-10)
            </span>
          </div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {cabinetBanks.map(renderBankCard)}
          </div>
        </section>
      )}

      {/* 제2·3구역: 오토체인지 6뱅크 (12실린더) */}
      {(zoneFilter === "ALL" || zoneFilter === "AUTO_CHANGE") && (
        <section className="rounded-3xl border-2 border-emerald-500/40 bg-emerald-950/10 p-4 sm:p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-emerald-500/30 pb-2.5">
            <span className="text-sm sm:text-base font-extrabold text-emerald-300 whitespace-nowrap">
              🔄 제2·3구역: 오토체인지 6뱅크 (1~6호 · 12실린더 : 고순도질소, 일반질소, 고순도헬륨, 고순도아르곤, 고순도산소, 일반수소)
            </span>
            <span className="font-mono text-xs text-slate-400 whitespace-nowrap">
              6번 ~ 11번 뱅크 (CH-11 ~ CH-22)
            </span>
          </div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {autoChangeBanks.map(renderBankCard)}
          </div>
        </section>
      )}

      {/* 오프라인 매뉴얼 파일 뷰어 모달 (인터넷 없이 로컬에서 즉시 열람) */}
      {manualModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
          <div className="flex max-h-[90vh] w-full max-w-4xl flex-col rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 p-4">
              <div>
                <h3 className="text-base sm:text-lg font-black text-amber-300">
                  📘 HW-2601A 컨트롤러 매뉴얼 파일 (오프라인 로컬 뷰어)
                </h3>
                <p className="text-xs text-slate-400">
                  인터넷 연결 없이도 매뉴얼.txt 원문과 통합 사용자 설명서를 바로 확인할 수 있습니다.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setManualTab("RAW")}
                  className={`min-h-[36px] rounded-lg px-3 text-xs font-extrabold ${
                    manualTab === "RAW"
                      ? "bg-cyan-500 text-slate-950"
                      : "bg-slate-800 text-slate-300 hover:bg-slate-700"
                  }`}
                >
                  📄 매뉴얼.txt 원문
                </button>
                <button
                  type="button"
                  onClick={() => setManualTab("GUIDE")}
                  className={`min-h-[36px] rounded-lg px-3 text-xs font-extrabold ${
                    manualTab === "GUIDE"
                      ? "bg-amber-400 text-slate-950"
                      : "bg-slate-800 text-slate-300 hover:bg-slate-700"
                  }`}
                >
                  🎛️ 그림·표 통합 설명서
                </button>
                <button
                  type="button"
                  onClick={() => setManualModalOpen(false)}
                  className="min-h-[36px] rounded-lg bg-slate-800 px-3 text-xs font-bold text-slate-200 hover:bg-slate-700"
                >
                  ✕ 닫기
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-4">
              {manualTab === "RAW" ? (
                <pre className="whitespace-pre-wrap rounded-xl border border-slate-800 bg-slate-950 p-4 font-mono text-xs sm:text-sm leading-relaxed text-slate-200">
                  {rawManualText || "매뉴얼 파일을 불러오는 중..."}
                </pre>
              ) : (
                <iframe
                  src="/controller-manual.html"
                  title="HW-2601A 통합 사용자 설명서"
                  className="h-[68vh] w-full rounded-xl border border-slate-800 bg-slate-950"
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
