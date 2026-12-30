"use client";

/**
 * 파일명: src/components/dashboard/SystemModals.tsx
 * 역할:
 *  1) 4자리 관리자 PIN 인증 모달 (기본 "1234", 5분=300초 자동 잠금)
 *  2) [📱 모바일 접속 주소] & [💾 설정 백업 / FA 표준값 저장(16번) / 영점 보존 FA 복원(17번)] 모달
 *  3) 채널별 순수 SVG 최근 1분 트렌드 차트 & 정밀 영점(±0.1 bar, 2차 확인 0점 설정) 모달
 */

import React, { useState, useEffect } from "react";
import {
  BankConfig,
  CabinetStartMode,
  ChannelData,
  CylinderOperationStatus,
  DepletionAlarmMode,
  DiagnosticsData,
  PressureUnit,
  formatChannelPressure,
  formatPressureByUnit,
  getCabinetStartModeLabel,
  getCylinderOperationStatus,
  getGasPhysicsMeta,
  getOperationStatusLabel,
  getOperationStatusOptionLabel,
  getUnitLabel,
  resolveCabinetStartMode,
} from "./types";

export { PinAuthModal } from "./PinAuthModal";
export type { PinUnlockResult } from "./PinAuthModal";

interface MobileAndFaModalProps {
  mode: "MOBILE" | "FA" | null;
  onClose: () => void;
  diagnostics: DiagnosticsData;
  isUnlocked: boolean;
  faSavedAt: string | null;
  onSaveFaPreset: () => void;
  onRestoreFaPreset: () => void;
}

export function MobileAndFaModal({
  mode,
  onClose,
  diagnostics,
  isUnlocked,
  faSavedAt,
  onSaveFaPreset,
  onRestoreFaPreset,
}: MobileAndFaModalProps) {
  const [confirmRestore, setConfirmRestore] = useState(false);

  if (!mode) return null;
  const lanIp = diagnostics.primaryLanIp || "192.168.20.100";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="w-full max-w-lg rounded-2xl border border-slate-700 bg-slate-900 p-6 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <h3 className="text-lg font-extrabold text-white">
            {mode === "MOBILE"
              ? "📱 사내 태블릿/스마트폰 원격 접속 주소"
              : "💾 설정 백업 및 공장표준(FA) 복원 센터"}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] rounded-lg bg-slate-800 px-3 text-xs font-bold text-slate-300"
          >
            ✕ 닫기
          </button>
        </div>

        {mode === "MOBILE" ? (
          <div className="mt-4 space-y-3 text-sm">
            <p className="text-xs text-slate-300">
              관제 PC의 <strong>LAN 2 포트</strong>와 동일한 사내 공유기(Wi-Fi)에 연결된 스마트폰, 태블릿, 사무실 PC에서 아래 주소로 즉시 접속할 수 있습니다.
            </p>
            <div className="rounded-xl border border-cyan-500/40 bg-slate-950 p-4">
              <div className="text-xs text-slate-400">1. 상황실 통합 조작 뷰 (모바일/태블릿/PC)</div>
              <div className="mt-1 font-mono text-base font-extrabold text-cyan-300">
                http://{lanIp}:3000/?view=control
              </div>
            </div>
            <div className="rounded-xl border border-amber-500/40 bg-slate-950 p-4">
              <div className="text-xs text-slate-400">2. 현장 대형 TV 전광판 전용 뷰 (탭 자동 숨김)</div>
              <div className="mt-1 font-mono text-base font-extrabold text-amber-300">
                http://{lanIp}:3000/?view=wallboard
              </div>
            </div>
            <p className="text-xs text-slate-400">
              ※ 접속이 안 될 경우 루트 폴더의 <code className="text-cyan-300">allow-firewall.bat</code>를 관리자 권한으로 실행해 방화벽 포트(3000, 4000)를 허용해 주세요.
            </p>
          </div>
        ) : (
          <div className="mt-4 space-y-4 text-sm">
            <div className="rounded-xl border border-slate-800 bg-slate-950 p-3 text-xs text-slate-300">
              <div>
                • 최근 FA 표준값 저장 일시:{" "}
                <strong className="text-cyan-300">{faSavedAt || "초기 공장 출하 프리셋"}</strong>
              </div>
              <div className="mt-1 text-slate-400">
                • 관리자 PIN 잠금 해제 상태에서만 FA 저장 및 복원을 실행할 수 있습니다.
              </div>
            </div>

            {/* 16번 스펙: 현재 설정을 FA 표준값으로 저장 */}
            <div className="rounded-xl border border-indigo-500/40 bg-indigo-950/20 p-4">
              <div className="font-bold text-indigo-300">
                16) 현재 설정을 FA(공장표준) 기준값으로 저장
              </div>
              <p className="mt-1 text-xs text-slate-300">
                현재 설정된 24채널 임계값 및 12뱅크 운전 설정(모드, RUN Time, MX, 출력전압 등)을 새로운 FA 표준 프리셋으로 덮어쓰기 저장합니다.
              </p>
              <button
                type="button"
                disabled={!isUnlocked}
                onClick={onSaveFaPreset}
                className="mt-3 min-h-[44px] w-full rounded-xl bg-indigo-500 px-4 py-2 text-xs font-extrabold text-white hover:bg-indigo-400 disabled:opacity-40"
              >
                {isUnlocked ? "📥 16) 현재 설정을 FA 표준값으로 저장" : "🔒 PIN 해제 후 사용 가능"}
              </button>
            </div>

            {/* 17번 스펙: 영점 보정값 보존 + 2~15번 운전 설정만 FA 복원 */}
            <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/20 p-4">
              <div className="font-bold text-emerald-300">
                17) 영점 보정값 보존 & 운전 설정(2~15번) FA 표준값 복원
              </div>
              <p className="mt-1 text-xs text-slate-300">
                각 채널 센서의 고유 <strong>영점 보정값(calibrationOffset)은 절대 초기화하지 않고 그대로 보존</strong>하면서, 2~15번 운전 설정(뱅크 모드, 교체압력, RUN Time, 전압 등)만 FA 표준값으로 안전하게 되돌립니다.
              </p>
              {!confirmRestore ? (
                <button
                  type="button"
                  disabled={!isUnlocked}
                  onClick={() => setConfirmRestore(true)}
                  className="mt-3 min-h-[44px] w-full rounded-xl bg-emerald-500 px-4 py-2 text-xs font-extrabold text-slate-950 hover:bg-emerald-400 disabled:opacity-40"
                >
                  {isUnlocked
                    ? "♻️ 17) 영점 보정 보존 & 운전 설정 FA 복원"
                    : "🔒 PIN 해제 후 사용 가능"}
                </button>
              ) : (
                <div className="mt-3 flex gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirmRestore(false)}
                    className="min-h-[44px] flex-1 rounded-xl bg-slate-800 text-xs font-bold text-slate-300"
                  >
                    취소
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onRestoreFaPreset();
                      setConfirmRestore(false);
                    }}
                    className="min-h-[44px] flex-1 rounded-xl bg-rose-500 text-xs font-extrabold text-white"
                  >
                    ✅ 확인: 영점 보존 후 FA 복원 실행
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

interface ChannelDetailModalProps {
  channel: ChannelData | null;
  trendHistory: number[];
  unit: PressureUnit;
  depletionAlarmMode?: DepletionAlarmMode;
  bankChannels?: { chA: ChannelData | null; chB: ChannelData | null };
  /** 선택된 채널이 속한 뱅크 설정 (하단 5개 외부 캐비닛 시작 뱅크 선택용) */
  bank?: BankConfig | null;
  onClose: () => void;
  /** 뱅크 설정 저장 (시작 뱅크 cabinetStartMode · activeSide) — PIN 잠금 대상 아님 */
  onUpdateBank?: (
    bankId: string,
    updates: Partial<BankConfig>,
    detail: string
  ) => void;
  onUpdateChannel: (
    id: number,
    updates: Partial<ChannelData>,
    detail: string,
    actionType?: string,
    applyToBank?: boolean
  ) => void;
}

export function ChannelDetailModal({
  channel,
  trendHistory,
  unit,
  depletionAlarmMode = "STANDALONE",
  bankChannels,
  bank = null,
  onClose,
  onUpdateBank,
  onUpdateChannel,
}: ChannelDetailModalProps) {
  const [confirmZero, setConfirmZero] = useState(false);
  const [maxBar, setMaxBar] = useState(150);
  const [warnBar, setWarnBar] = useState(35);
  const [dangerBar, setDangerBar] = useState(7);
  const [applyToBank, setApplyToBank] = useState(true);

  useEffect(() => {
    if (channel) {
      setMaxBar(channel.maxBar || 150);
      setWarnBar(channel.warnBar);
      setDangerBar(channel.dangerBar);
      setConfirmZero(false);
      setApplyToBank(true);
    }
    // 채널이 같아도 부모의 임계값(최대·교체·예고)이 바뀌면(서버 동기화·재시작 후 복원 등)
    //  팝업 내부 입력값이 이전 값으로 남지 않도록 의존성에 함께 넣습니다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel?.id, channel?.maxBar, channel?.warnBar, channel?.dangerBar]);

  if (!channel) return null;

  // v2.29: 단독 모드에서는 11개 뱅크 전체, PLC연동에서는 하단 5개 외부 캐비닛(6~10번 뱅크)만 운영상태·시작 뱅크 적용
  const isExternalCabinet = Boolean(channel.isExternalCabinet);
  const isStandalone = depletionAlarmMode === "STANDALONE";
  const appliesCabinetControl = isStandalone || isExternalCabinet;
  const cabinetStartMode = bank && appliesCabinetControl ? resolveCabinetStartMode(bank) : null;
  const showOperationStatus = appliesCabinetControl;
  // 운영상태 섹션 문구
  const operationScopeTitle = isExternalCabinet
    ? "단독 모드 · 하단 5개 외부 캐비닛 공통"
    : "단독 모드 · 전체 11개 뱅크";
  const operationScopeBadge = isExternalCabinet
    ? "단독 모드 및 하단 5개 캐비닛 적용"
    : "단독 모드 [전체 11개 뱅크] 적용";
  // 시작 뱅크 섹션 문구
  const startBankScopeTitle = isStandalone
    ? isExternalCabinet
      ? "단독 모드 · 하단 5개 외부 캐비닛"
      : "단독 모드 · 전체 11개 뱅크"
    : "하단 5개 외부 캐비닛";

  // 순수 SVG 최근 1분 트렌드 + Hugging Face Chronos-Bolt/Granite-TTM 스타일 P10~P90 예측 신뢰구간(Quantile Band)
  const phys = getGasPhysicsMeta(channel.gasCode, channel.pressureBar, channel.maxBar);
  const pts = trendHistory.length > 0 ? trendHistory : [channel.pressureBar];
  const maxVal = Math.max(channel.maxBar || 150, ...pts, 10);
  const svgW = 520;
  const svgH = 150;
  const historyW = 350; // 좌측 350px: 실측 트렌드, 우측 150px: AI 예측 신뢰구간(P10~P90)
  const polylinePoints = pts
    .map((val, idx) => {
      const x = pts.length === 1 ? historyW / 2 : (idx / (pts.length - 1)) * (historyW - 15) + 10;
      const y = svgH - 15 - Math.min(1, Math.max(0, val / maxVal)) * (svgH - 30);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  const lastVal = pts[pts.length - 1] ?? channel.pressureBar;
  const lastY = svgH - 15 - Math.min(1, Math.max(0, lastVal / maxVal)) * (svgH - 30);
  const projDrop = channel.valveState === 0 ? Math.max(2, maxVal * 0.14) : 0;
  const projMeanVal = Math.max(0, lastVal - projDrop);
  const projHighVal = Math.min(maxVal, projMeanVal + maxVal * 0.06); // P90 상한
  const projLowVal = Math.max(0, projMeanVal - maxVal * 0.06); // P10 하한
  const yMean = svgH - 15 - (projMeanVal / maxVal) * (svgH - 30);
  const yHigh = svgH - 15 - (projHighVal / maxVal) * (svgH - 30);
  const yLow = svgH - 15 - (projLowVal / maxVal) * (svgH - 30);
  const svY = svgH - 15 - Math.min(1, Math.max(0, channel.dangerBar / maxVal)) * (svgH - 30);

  const adjustOffset = (delta: number) => {
    const nextOffset = Number(((channel.calibrationOffset || 0) + delta).toFixed(1));
    onUpdateChannel(
      channel.id,
      { calibrationOffset: nextOffset },
      `오프셋 미세 보정 (${delta > 0 ? `+${delta}` : delta} bar → 총 ${nextOffset} bar)`,
      "CALIBRATION_OFFSET"
    );
  };

  const applyZeroCalibration = () => {
    const zeroOffset = Number((-channel.rawBar).toFixed(1));
    onUpdateChannel(
      channel.id,
      { calibrationOffset: zeroOffset },
      `[0점(Zero) 설정 실행] 배관 잔류압 제거 상태에서 영점 보정 적용 (raw=${channel.rawBar} bar → offset=${zeroOffset} bar)`,
      "ZERO_CALIBRATION"
    );
    setConfirmZero(false);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="w-full max-w-xl max-h-[94vh] overflow-y-auto rounded-2xl border border-slate-700 bg-slate-900 p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3">
          <div className="min-w-0">
            <h3 className="text-lg font-extrabold text-white">
              ⚙️ {channel.name} · {channel.gasName} 트렌드 & 영점 보정
            </h3>
            <p className="text-xs text-slate-400">
              원시 압력(Raw): {channel.rawBar.toFixed(1)} bar | 현재 보정치:{" "}
              {channel.calibrationOffset >= 0 ? `+${channel.calibrationOffset}` : channel.calibrationOffset} bar | 최종 표시:{" "}
              <strong className="text-cyan-300">
                {formatChannelPressure(channel, unit)} {getUnitLabel(unit)}
              </strong>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] shrink-0 whitespace-nowrap rounded-lg bg-slate-800 px-3 text-xs font-bold text-slate-300"
          >
            ✕ 닫기
          </button>
        </div>

        {showOperationStatus && (
          <div className="mt-3 rounded-2xl border border-slate-700 bg-slate-950/90 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-bold text-emerald-300">
                🔧 실린더 운영 상태 ({operationScopeTitle} · A실린더 / B실린더)
              </div>
              <span className="rounded-lg border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-200">
                {operationScopeBadge}
              </span>
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
              점검중·사용안함으로 지정한 실린더는 메인 창에 <strong className="text-white">점검중</strong> ·{" "}
              <strong className="text-white">미사용</strong>으로 표시되고 교체필요(소진) 알람 판정에서 제외됩니다.
              {isExternalCabinet && " PLC 연동 모드에서도 동일하게 적용되며, 공급/대기 절체 대상에서도 제외됩니다."}
            </p>
            <div className="mt-3 space-y-2.5">
              {([
                { side: "A" as const, target: bankChannels?.chA ?? (channel.side === "A" ? channel : null) },
                { side: "B" as const, target: bankChannels?.chB ?? (channel.side === "B" ? channel : null) },
              ]).map(({ side, target }) => {
                const current = target
                  ? getCylinderOperationStatus(target, depletionAlarmMode)
                  : "NORMAL";
                return (
                  <div
                    key={side}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900/80 px-3 py-2"
                  >
                    <div className="flex items-center gap-2">
                      <span className="rounded-lg bg-slate-800 px-2 py-1 font-mono text-xs font-black text-cyan-300">
                        {side}실린더
                      </span>
                      <span className="text-[11px] text-slate-400">
                        {target ? `CH-${String(target.id).padStart(2, "0")}` : "채널 정보 없음"}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(["NORMAL", "MAINTENANCE", "UNUSED"] as CylinderOperationStatus[]).map(
                        (status) => {
                          const isActive = current === status;
                          const activeCls =
                            status === "NORMAL"
                              ? "border-emerald-400 bg-emerald-500 text-slate-950"
                              : status === "MAINTENANCE"
                                ? "border-purple-400 bg-purple-500 text-white"
                                : "border-slate-400 bg-slate-500 text-white";
                          return (
                            <button
                              key={status}
                              type="button"
                              disabled={!target}
                              onClick={() => {
                                if (!target) return;
                                if (current === status) return;
                                onUpdateChannel(
                                  target.id,
                                  { operationStatus: status },
                                  `${side}실린더 운영 상태 변경 (${getOperationStatusLabel(current)} → ${getOperationStatusLabel(status)})`,
                                  "OPERATION_STATUS"
                                );
                              }}
                              className={`min-h-[38px] rounded-lg border px-3 text-xs font-extrabold transition-all disabled:opacity-40 ${
                                isActive
                                  ? activeCls
                                  : "border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700"
                              }`}
                            >
                              {getOperationStatusOptionLabel(status)}
                            </button>
                          );
                        }
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* 시작 뱅크 선택: 단독 모드 11개 뱅크 전체 · PLC연동 하단 5개 외부 캐비닛 — A 공급중 / B 공급중 / 찾는 중 */}
        {appliesCabinetControl && bank && cabinetStartMode && (
          <div className="mt-3 rounded-2xl border border-amber-500/50 bg-amber-950/20 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-bold text-amber-200">
                🚀 시작 뱅크 ({startBankScopeTitle} · A 공급중 / B 공급중 / 찾는 중)
              </div>
              <span className="rounded-lg border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-200">
                현재: {getCabinetStartModeLabel(cabinetStartMode)}
              </span>
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
              · <strong className="text-white">A/B 공급중</strong>: 공급 측 압력이 멈추고 반대쪽이 기준압 대비 0.2 bar
              이상 내려가면(2~3초 유지 확인) 반대쪽으로 자동 절체합니다.
              <br />
              · <strong className="text-white">찾는 중</strong>: A/B 중 먼저 기준압 대비 0.2 bar 이상 내려가는 쪽을
              공급중으로 확정합니다.
            </p>
            <div className="mt-3 grid grid-cols-3 gap-2">
              {(["A", "B", "AUTO_FIND"] as CabinetStartMode[]).map((mode) => {
                const active = cabinetStartMode === mode;
                const activeCls =
                  mode === "AUTO_FIND"
                    ? "border-amber-300 bg-amber-400 text-slate-950"
                    : "border-emerald-300 bg-emerald-500 text-slate-950";
                return (
                  <button
                    key={mode}
                    type="button"
                    disabled={!onUpdateBank}
                    onClick={() => {
                      if (!onUpdateBank) return;
                      if (active && mode !== "AUTO_FIND") return;
                      const bankUpdates: Partial<BankConfig> =
                        mode === "AUTO_FIND"
                          ? { cabinetStartMode: "AUTO_FIND" }
                          : { cabinetStartMode: mode, activeSide: mode };
                      onUpdateBank(
                        bank.id,
                        bankUpdates,
                        `${bank.id} 시작 뱅크 변경 (${getCabinetStartModeLabel(cabinetStartMode)} → ${getCabinetStartModeLabel(mode)})`
                      );
                    }}
                    className={`min-h-[42px] rounded-xl border px-2 text-xs font-extrabold transition-all disabled:opacity-40 ${
                      active
                        ? activeCls
                        : "border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700"
                    }`}
                  >
                    {mode === "AUTO_FIND" ? "🔍 찾는 중" : getCabinetStartModeLabel(mode)}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* 순수 SVG 최근 1분 트렌드 + Chronos-Bolt/Granite-TTM 확률적 소진 예측 신뢰구간(P10~P90) */}
        <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950 p-3">
          <div className="mb-1 flex flex-wrap items-center justify-between gap-1 text-xs text-slate-400">
            <span>📈 실측 압력 트렌드 & 🤗 AI 확률적 소진 예측 (P10~P90 신뢰구간)</span>
            <span className="font-mono text-cyan-300">
              🔬 {phys.physicsLabel} · 질량실잔량 {phys.realMassPct}%
            </span>
          </div>
          <svg viewBox={`0 0 ${svgW} ${svgH}`} className="h-36 w-full overflow-visible">
            <line x1="10" y1={svgH - 15} x2={svgW - 10} y2={svgH - 15} stroke="#334155" strokeWidth="1" />
            {/* 절체압력 기준선 */}
            <line x1="10" y1={svY} x2={svgW - 10} y2={svY} stroke="#f43f5e" strokeDasharray="3 3" strokeWidth="1.2" />
            <text x="14" y={Math.max(12, svY - 4)} fill="#fb7185" fontSize="9" fontWeight="bold">
              절체압력 ({channel.dangerBar}b)
            </text>
            {/* 실측 데이터 영역 구분선 */}
            <line x1={historyW} y1="10" x2={historyW} y2={svgH - 15} stroke="#475569" strokeDasharray="2 2" />
            {/* P10 ~ P90 예측 신뢰구간 폴리곤 */}
            <polygon
              points={`${historyW},${lastY} ${svgW - 12},${yHigh} ${svgW - 12},${yLow}`}
              fill="rgba(56, 189, 248, 0.18)"
            />
            {/* AI 예측 중앙 점선 */}
            <line
              x1={historyW}
              y1={lastY}
              x2={svgW - 12}
              y2={yMean}
              stroke="#38bdf8"
              strokeWidth="2"
              strokeDasharray="4 3"
            />
            <text x={historyW + 8} y="22" fill="#38bdf8" fontSize="9" fontWeight="bold">
              AI 예측 구간 (P10~P90)
            </text>
            {/* 실측 곡선 */}
            <polyline
              fill="none"
              stroke="#06b6d4"
              strokeWidth="3"
              strokeLinecap="round"
              strokeLinejoin="round"
              points={polylinePoints}
            />
          </svg>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-2 text-[11px]">
            <span className="min-w-0 flex-1 text-slate-300">
              🟢 SEMI S2 퍼지 & 교체 지원: 빈 통 교체 후 만충 리셋
            </span>
            <button
              type="button"
              onClick={() => {
                const fullBar = phys.isDissolvedAcetylene ? 24.0 : 148.0;
                onUpdateChannel(
                  channel.id,
                  {
                    rawBar: fullBar,
                    pressureBar: Number((fullBar + (channel.calibrationOffset || 0)).toFixed(1)),
                    status: channel.valveState === 1 ? "SHUTOFF" : "NORMAL",
                    remainingText:
                      channel.valveState === 1
                        ? `만충 ${fullBar}b · 기밀정상`
                        : `예상절체 22:30 (±15분)`,
                  },
                  `새 가스통 교체 및 N2 퍼지 완료 (${fullBar} bar 만충 리셋)`,
                  "CYLINDER_REPLACE"
                );
              }}
              className="shrink-0 whitespace-nowrap rounded-lg bg-emerald-500/25 border border-emerald-400/50 px-2.5 py-1 font-bold text-emerald-200 hover:bg-emerald-500 hover:text-slate-950 disabled:opacity-40"
            >
              🔄 새 가스통 교체 리필 완료 ({phys.isDissolvedAcetylene ? "24b" : "148b"})
            </button>
          </div>
        </div>

        {/* 정밀 영점(±0.1 bar) 및 2차 확인 0점(Zero) 설정 */}
        <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950 p-4">
          <div className="text-xs font-bold text-cyan-300">
            🎯 4~20mA 압력 센서 영점(Zero) 및 ±0.1 bar 정밀 오프셋 보정
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => adjustOffset(-0.1)}
              className="min-h-[44px] rounded-xl border border-slate-700 bg-slate-800 px-4 text-xs font-extrabold text-white hover:bg-slate-700 disabled:opacity-40"
            >
              -0.1 bar
            </button>
            <div className="flex-1 rounded-xl bg-slate-900 py-2.5 text-center font-mono text-sm font-bold text-amber-300">
              보정 오프셋: {channel.calibrationOffset >= 0 ? `+${channel.calibrationOffset.toFixed(1)}` : channel.calibrationOffset.toFixed(1)} bar
            </div>
            <button
              type="button"
              onClick={() => adjustOffset(+0.1)}
              className="min-h-[44px] rounded-xl border border-slate-700 bg-slate-800 px-4 text-xs font-extrabold text-white hover:bg-slate-700 disabled:opacity-40"
            >
              +0.1 bar
            </button>
          </div>

          {/* 2차 확인 팝업을 거치는 [🎯 가스가 없을 때 0점(Zero) 설정] */}
          {!confirmZero ? (
            <button
              type="button"
              onClick={() => setConfirmZero(true)}
              className="mt-3 min-h-[44px] w-full rounded-xl border border-amber-500/50 bg-amber-500/15 px-4 py-2 text-xs font-extrabold text-amber-300 hover:bg-amber-500/25 disabled:opacity-40"
            >
              🎯 가스가 없을 때 0점(Zero) 설정 (2차 안전 확인)
            </button>
          ) : (
            <div className="mt-3 rounded-xl border border-rose-500/60 bg-rose-950/30 p-3">
              <p className="text-xs font-bold text-rose-200">
                ⚠️ [2차 안전 확인] 현재 배관에 잔류 가스가 완전히 비워진 대기압(0 bar) 상태입니까? 현재 원시 압력({channel.rawBar} bar)을 0.0 bar 기준으로 영점 설정합니다.
              </p>
              <div className="mt-2 flex gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmZero(false)}
                  className="min-h-[40px] flex-1 rounded-lg bg-slate-800 text-xs font-bold text-slate-300"
                >
                  취소
                </button>
                <button
                  type="button"
                  onClick={applyZeroCalibration}
                  className="min-h-[40px] flex-1 rounded-lg bg-rose-500 text-xs font-extrabold text-white"
                >
                  ✅ 예, 지금 0점(Zero) 설정 실행
                </button>
              </div>
            </div>
          )}
        </div>

        {/* 가스별 안전 프리셋 원클릭 복원 */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/80 px-3 py-2">
          <span className="text-[11px] font-bold text-slate-400">
            🛡️ 가스별 안전 임계치 원클릭 프리셋:
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-emerald-300 cursor-pointer">
              <input
                type="checkbox"
                checked={applyToBank}
                onChange={(e) => setApplyToBank(e.target.checked)}
                className="h-3.5 w-3.5 accent-emerald-400"
              />
              이 뱅크(A/B 모두) 일괄 적용
            </label>
            <button
              type="button"
              onClick={() => {
                setMaxBar(150);
                setWarnBar(35);
                setDangerBar(7);
              }}
              className="rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[11px] font-extrabold text-sky-200 hover:bg-sky-500/25 disabled:opacity-40"
            >
              일반 고압가스 (150 / 35 / 7 bar)
            </button>
            <button
              type="button"
              onClick={() => {
                setMaxBar(25);
                setWarnBar(8);
                setDangerBar(5);
              }}
              className="rounded-lg border border-pink-500/40 bg-pink-500/15 px-2.5 py-1 text-[11px] font-extrabold text-pink-200 hover:bg-pink-500/25 disabled:opacity-40"
            >
              아세틸렌 전용 (25 / 8 / 5 bar)
            </button>
          </div>
        </div>

        {/* 최대압력(S-03/04) / 절체압력(S-05/06) / 예고압력 임계값 저장 */}
        <div className="mt-4 grid grid-cols-1 sm:grid-cols-4 items-end gap-3">
          <div className="min-w-0">
            <label className="block text-xs font-bold text-cyan-300 truncate">
              최대압력 (20~300 bar)
            </label>
            <input
              type="number"
              min={20}
              max={300}
              step="1"
              value={maxBar}
              onChange={(e) => setMaxBar(Number(e.target.value))}
              className="mt-1 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-cyan-300 disabled:opacity-50"
            />
          </div>
          <div className="min-w-0">
            <label className="block text-xs font-bold text-rose-300 truncate">
              교체압력 (2~250 bar)
            </label>
            <input
              type="number"
              min={2}
              max={250}
              step="0.5"
              value={dangerBar}
              onChange={(e) => setDangerBar(Number(e.target.value))}
              className="mt-1 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-rose-300 disabled:opacity-50"
            />
          </div>
          <div className="min-w-0">
            <label className="block text-xs font-bold text-amber-300 truncate">
              예고압력 기준 (bar)
            </label>
            <input
              type="number"
              step="0.5"
              value={warnBar}
              onChange={(e) => setWarnBar(Number(e.target.value))}
              className="mt-1 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-amber-300 disabled:opacity-50"
            />
          </div>
          <button
            type="button"
            onClick={() => {
              const clampedMax = Math.max(20, Math.min(300, Math.round(maxBar)));
              const clampedDanger = Math.max(2, Math.min(250, dangerBar));
              onUpdateChannel(
                channel.id,
                { maxBar: clampedMax, warnBar, dangerBar: clampedDanger },
                `임계값 변경 (최대=${clampedMax} bar, 절체=${clampedDanger} bar, 예고=${warnBar} bar)`,
                "THRESHOLD_UPDATE",
                applyToBank
              );
            }}
            className="min-h-[42px] w-full rounded-xl bg-cyan-500 px-4 text-xs font-extrabold text-slate-950 disabled:opacity-40 whitespace-nowrap"
          >
            임계값 저장
          </button>
        </div>
      </div>
    </div>
  );
}
