"use client";

/**
 * [파일 4] src/components/Dashboard24.tsx
 * 역할: ACSC 24채널 특수가스 스마트 관제 시스템 올인원 엔터프라이즈 메인 컨테이너
 *  - URL 쿼리 (?view=wallboard) 감지 시 상단 탭을 숨긴 전체화면 대형 전광판 TV 뷰로 즉시 시작
 *  - 일반 접속 (?view=control) 시 상단 제어 바 + 6대 메인 탭 + 하단 3대 이력 테이블 렌더링
 *  - WebSocket(Port 4000) 실시간 0.5초 연동 및 REST API 이력/진단 조회
 */

import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import {
  AlertItem,
  AuditLogItem,
  BankConfig,
  BubbleSpeedMode,
  ChannelData,
  CylinderOperationStatus,
  DepletionAlarmMode,
  DiagnosticsData,
  HistoryLogItem,
  LanguageMode,
  LeakTestLogItem,
  MonthlySummaryItem,
  PressureUnit,
  ReplacementLogItem,
  TowerLampState,
  getBankFacilityMeta,
  playAlarmBeep,
  speakKoreanAlarm,
} from "./dashboard/types";
import { setGlobalBubbleSpeedMode } from "./dashboard/ThreeCylinderCanvas";
import { setGlobalBankBubbleSpeedMode } from "./dashboard/ThreeBankAssemblyCanvas";
import { kstNowString, toKstString } from "./dashboard/kstTime";
import {
  INITIAL_ALERTS,
  INITIAL_AUDIT_LOGS,
  INITIAL_BANKS,
  INITIAL_CHANNELS,
  INITIAL_DIAGNOSTICS,
  INITIAL_HISTORY_LOGS,
  INITIAL_LEAK_LOGS,
  INITIAL_MONTHLY_SUMMARY,
  INITIAL_REPLACEMENTS,
  INITIAL_TOWER_LAMP,
} from "./dashboard/mockPreset";
import HeaderBar from "./dashboard/HeaderBar";
import HardwareGuideModal from "./dashboard/HardwareGuideModal";
import {
  ChannelDetailModal,
  MobileAndFaModal,
  PinAuthModal,
} from "./dashboard/SystemModals";
import ChannelGridTab from "./dashboard/ChannelGridTab";
import BankManifoldTab from "./dashboard/BankManifoldTab";
import LeakTestTab from "./dashboard/LeakTestTab";
import WallboardView from "./dashboard/WallboardView";
import type { CabinetQuickUpdate } from "./dashboard/SimpleMonitorView";
import HistoryReportTab from "./dashboard/HistoryReportTab";
import BottomLogsSection from "./dashboard/BottomLogsSection";
import PlcDumpTab from "./dashboard/PlcDumpTab";
import ControllerSettingsTab from "./dashboard/ControllerSettingsTab";
import type { ControllerParamValues } from "./dashboard/controllerMenuSpec";

type MainTab =
  | "WALLBOARD"
  | "MANIFOLD"
  | "GRID"
  | "CONTROLLER"
  | "LEAK_TEST"
  | "HISTORY_REPORT"
  | "PLC_DUMP"
  | "FIELD_GUIDE";

// ────────────────────────────────────────────────────────────────────────────
// 채널 "설정(Configuration)" 필드 화이트리스트
//  · 사용자가 팝업에서 저장한 값(임계값·영점·운영상태 등)만 localStorage에 보관·병합합니다.
//  · rawBar/pressureBar/status/remainingText 같은 "실시간 측정값"은 저장하지 않습니다.
//    (가스통 리필처럼 측정값을 함께 보내는 명령이 과거 측정값을 되살리는 것을 방지)
// ────────────────────────────────────────────────────────────────────────────
const CHANNEL_SETTING_FIELDS = [
  "maxBar",
  "warnBar",
  "dangerBar",
  "calibrationOffset",
  "operationStatus",
  "gasName",
  "gasEngName",
  "depletionAlarmMode",
  "isExternalCabinet",
  "isUnwiredSensor",
  "supplySwitchOn",
] as const;

function pickChannelSettings(
  updates: Partial<ChannelData> | null | undefined
): Partial<ChannelData> {
  const out: Record<string, unknown> = {};
  if (!updates || typeof updates !== "object") return out as Partial<ChannelData>;
  CHANNEL_SETTING_FIELDS.forEach((key) => {
    if (updates[key] !== undefined) out[key] = updates[key];
  });
  return out as Partial<ChannelData>;
}

/** localStorage에 누적 저장된 사용자 설정(채널별) 읽기 — 설정 필드만 남깁니다. */
function readChannelOverrides(): Record<string, Partial<ChannelData>> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem("acsc_channel_overrides");
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const cleaned: Record<string, Partial<ChannelData>> = {};
    Object.entries(parsed as Record<string, Partial<ChannelData>>).forEach(([id, value]) => {
      const picked = pickChannelSettings(value);
      if (Object.keys(picked).length > 0) cleaned[id] = picked;
    });
    return cleaned;
  } catch {
    return {};
  }
}

/**
 * 서버(INIT_STATE / REALTIME_TICK)에서 내려온 채널에 사용자가 저장한 로컬 설정을 덮어 병합합니다.
 *  → SW 종료·부팅·브릿지 서버 재시작 후 서버 설정이 기본값(150/35/7)으로 내려와도
 *    화면의 최대·교체·예고압력과 점검중/미사용 운영상태가 초기화되지 않습니다.
 *  (단, 브릿지 서버 DB에 실제로 저장되어 내려오는 값이 있으면 로컬 저장값이 우선합니다.
 *   로컬에 아무 설정도 없는 채널은 서버 값을 그대로 사용합니다.)
 */
function mergeChannelOverrides(list: ChannelData[]): ChannelData[] {
  const overrides = readChannelOverrides();
  if (!Object.keys(overrides).length) return list;
  return list.map((ch) => {
    const ov = overrides[String(ch.id)];
    return ov ? { ...ch, ...ov } : ch;
  });
}

export default function Dashboard24() {
  const [activeTab, setActiveTab] = useState<MainTab>("WALLBOARD");
  const [isStandaloneWallboard, setIsStandaloneWallboard] = useState(false);

  // 10번 스펙: FND 4단위 원클릭 변환기 (기본 1: Bar)
  const [unit, setUnit] = useState<PressureUnit>(1);
  // 한글/영문 두벌 전환, 실린더 뽀글이 속도(보통/느리게), 예고압력 On/Off(+2h 자동복귀), 교체 30분 전 사전알림
  const [langMode, setLangMode] = useState<LanguageMode>("KO");
  const [bubbleSpeed, setBubbleSpeed] = useState<BubbleSpeedMode>("NORMAL");
  const [warnPressureEnabled, setWarnPressureEnabled] = useState(true);
  const [warnAutoRestoreAt, setWarnAutoRestoreAt] = useState<number | null>(null);
  const [warnAutoRestoreRemainSec, setWarnAutoRestoreRemainSec] = useState<number | null>(null);
  const [preSwitchAlertEnabled, setPreSwitchAlertEnabled] = useState(true);
  const [depletionAlarmMode, setDepletionAlarmMode] =
    useState<DepletionAlarmMode>("STANDALONE");
  const warnEnabledRef = useRef(true);
  const preSwitchAlertRef = useRef(true);
  const preSwitchNotifiedRef = useRef<Record<string, boolean>>({});

  // 서버 서명 토큰 기반 관리자 잠금 상태 (해제 시 300초 카운트다운, 해제 시 관제시스템/기본뷰 선택 가능)
  const authTokenRef = useRef<string>("");
  const pendingPinActionRef = useRef<(() => void) | null>(null);
  const [isDefaultPin, setIsDefaultPin] = useState(false);
  const [isUnlocked, setIsUnlocked] = useState(false);
  const [unlockRemainSec, setUnlockRemainSec] = useState(0);
  const [pinModalOpen, setPinModalOpen] = useState(false);
  const [pinModalTab, setPinModalTab] = useState<"UNLOCK" | "CHANGE">("UNLOCK");

  // 한국어 TTS 음성안내 토글 상태
  const [ttsEnabled, setTtsEnabled] = useState(true);
  const lastSpokenRef = useRef<number>(0);

  // 모달 상태
  const [hardwareModalOpen, setHardwareModalOpen] = useState(false);
  const [mobileOrFaModal, setMobileOrFaModal] = useState<"MOBILE" | "FA" | null>(
    null
  );
  const [selectedChannelId, setSelectedChannelId] = useState<number | null>(
    null
  );
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // 실시간 데이터 및 설정 상태
  const [channels, setChannels] = useState<ChannelData[]>(INITIAL_CHANNELS);
  const [banks, setBanks] = useState<BankConfig[]>(INITIAL_BANKS);
  const [diagnostics, setDiagnostics] =
    useState<DiagnosticsData>(INITIAL_DIAGNOSTICS);
  const [towerLamp, setTowerLamp] = useState<TowerLampState>(INITIAL_TOWER_LAMP);
  const [floorplanBg, setFloorplanBg] = useState<string>("");
  const [faSavedAt, setFaSavedAt] = useState<string | null>(null);

  // 채널별 최근 1분(120포인트, 0.5초 주기) 트렌드 버퍼
  const trendMapRef = useRef<Record<number, number[]>>({});

  // 하단 3대 로그 & 성적서 & 타임머신 이력 (초기 시연 프리셋 탑재)
  const [alerts, setAlerts] = useState<AlertItem[]>(INITIAL_ALERTS);
  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>(INITIAL_AUDIT_LOGS);
  const [replacements, setReplacements] =
    useState<ReplacementLogItem[]>(INITIAL_REPLACEMENTS);
  const [monthlySummary, setMonthlySummary] = useState<MonthlySummaryItem[]>(
    INITIAL_MONTHLY_SUMMARY
  );
  const [leakLogs, setLeakLogs] = useState<LeakTestLogItem[]>(INITIAL_LEAK_LOGS);
  const [historyLogs, setHistoryLogs] =
    useState<HistoryLogItem[]>(INITIAL_HISTORY_LOGS);
  const [wsConnected, setWsConnected] = useState(false);
  // 처음 실행/부팅/재시작 시 가상 데이터는 무조건 OFF로 초기화
  const [virtualDataEnabled, setVirtualDataEnabled] = useState(false);
  const [isHttpsDemo, setIsHttpsDemo] = useState(false);
  useEffect(() => {
    setIsHttpsDemo(window.location.protocol === "https:");
  }, []);
  const [controllerConfigs, setControllerConfigs] = useState<
    Record<string, ControllerParamValues>
  >({});

  const wsRef = useRef<WebSocket | null>(null);
  // WebSocket 재접속(onopen) 시점에도 최신 가상데이터 스위치 값을 보낼 수 있도록 ref로 보관
  const virtualDataRef = useRef(virtualDataEnabled);
  useEffect(() => {
    virtualDataRef.current = virtualDataEnabled;
  }, [virtualDataEnabled]);

  // [표시용 채널] 가상데이터 OFF + PLC 미연결(실측대기)일 때 브릿지·클라이언트에 남아 있는
  //  옛 압력값(120.0 bar · 80% · 공급중)을 화면에 그대로 그리지 않도록 표시용 데이터만 '실측대기'로 정규화합니다.
  //  · 원본 channels state와 설정/제어 저장값은 그대로 유지해 점검중·미사용·임계값 설정에는 영향이 없습니다.
  const dataLinkActive = Boolean(diagnostics.plcConnected || virtualDataEnabled);
  const displayChannels = useMemo(
    () =>
      dataLinkActive
        ? channels
        : channels.map((c) => ({
            ...c,
            rawBar: 0,
            pressureBar: 0,
            valveState: 1,
            status: "SHUTOFF" as ChannelData["status"],
            faultReason: null,
            remainingText:
              c.remainingText && c.remainingText.includes("실측대기")
                ? c.remainingText
                : "가상데이터 OFF · 실측대기",
            pressureUnavailable: true,
          })),
    [channels, dataLinkActive]
  );

  // [설정 자기복구] 로컬(localStorage)에 저장된 사용자 설정이 서버 DB 값과 다를 때
  //  서버 DB(channel_configs)에도 1회 반영합니다. (브릿지 재시작·임시 세션 DB에서도 설정 유지)
  const pushedOverridesRef = useRef<Record<string, string>>({});
  const pushLocalOverridesToServer = useCallback(
    (serverList: ChannelData[]) => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== 1) return;
      const overrides = readChannelOverrides();
      if (!Object.keys(overrides).length) return;
      serverList.forEach((srv) => {
        const ov = overrides[String(srv.id)];
        if (!ov) return;
        const diff: Record<string, unknown> = {};
        (Object.keys(ov) as (keyof ChannelData)[]).forEach((key) => {
          if (ov[key] !== srv[key]) diff[key as string] = ov[key];
        });
        if (Object.keys(diff).length === 0) return;
        const fingerprint = JSON.stringify(diff);
        if (pushedOverridesRef.current[String(srv.id)] === fingerprint) return;
        pushedOverridesRef.current[String(srv.id)] = fingerprint;
        try {
          ws.send(
            JSON.stringify({
              type: "UPDATE_CHANNEL_CONFIG",
              payload: {
                id: srv.id,
                updates: diff,
                detail: "로컬 저장 설정 자동 복구(서버 DB 동기화)",
                actionType: "SETTINGS_RESTORE",
                actor: "ADMIN",
              },
            })
          );
        } catch {}
      });
    },
    []
  );

  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = setTimeout(() => {
      setToastMsg(null);
      toastTimerRef.current = null;
    }, 4000);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    warnEnabledRef.current = warnPressureEnabled;
  }, [warnPressureEnabled]);

  useEffect(() => {
    preSwitchAlertRef.current = preSwitchAlertEnabled;
  }, [preSwitchAlertEnabled]);

  useEffect(() => {
    setGlobalBubbleSpeedMode(bubbleSpeed);
    setGlobalBankBubbleSpeedMode(bubbleSpeed);
  }, [bubbleSpeed]);

  useEffect(() => {
    if (warnAutoRestoreAt === null) {
      setWarnAutoRestoreRemainSec(null);
      return;
    }
    const timer = setInterval(() => {
      const remain = Math.max(0, Math.ceil((warnAutoRestoreAt - Date.now()) / 1000));
      setWarnAutoRestoreRemainSec(remain);
      if (remain <= 0) {
        setWarnPressureEnabled(true);
        setWarnAutoRestoreAt(null);
        setWarnAutoRestoreRemainSec(null);
        try {
          window.localStorage.setItem("acsc_warn_enabled", "true");
        } catch {}
        showToast("🔔 2시간 임시 해제 만료: 예고압력 감시가 자동으로 다시 켜졌습니다.");
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [warnAutoRestoreAt, showToast]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const savedLang = window.localStorage.getItem("acsc_lang_mode");
      if (savedLang === "EN" || savedLang === "KO") setLangMode(savedLang);
      const savedBubble = window.localStorage.getItem("acsc_bubble_speed");
      if (savedBubble === "SLOW" || savedBubble === "NORMAL") setBubbleSpeed(savedBubble);
      const savedWarn = window.localStorage.getItem("acsc_warn_enabled");
      if (savedWarn === "false") setWarnPressureEnabled(false);
      const savedPreAlert = window.localStorage.getItem("acsc_preswitch_alert");
      if (savedPreAlert === "false") setPreSwitchAlertEnabled(false);
      const savedDepletionMode = window.localStorage.getItem("acsc_depletion_alarm_mode");
      if (savedDepletionMode === "PLC_LINKED" || savedDepletionMode === "STANDALONE") {
        setDepletionAlarmMode(savedDepletionMode);
      }
      const savedCtrl = window.localStorage.getItem("acsc_controller_configs");
      if (savedCtrl) {
        const parsed = JSON.parse(savedCtrl);
        if (parsed && typeof parsed === "object") {
          setControllerConfigs(parsed);
        }
      }
      // 처음 실행/부팅/새로고침 시에는 이전에 ON을 켰더라도 무조건 가상 데이터 OFF로 초기화
      try {
        window.localStorage.setItem("acsc_virtual_data_enabled", "false");
      } catch {}
      const savedOverrides = readChannelOverrides();
      setVirtualDataEnabled(false);
      setChannels((prev) =>
        prev.map((c) => ({
          ...c,
          ...(savedOverrides[String(c.id)] || {}),
          rawBar: 0,
          pressureBar: 0,
          status: "SHUTOFF",
          faultReason: null,
          remainingText: "가상데이터 OFF · 실측대기",
          pressureUnavailable: true,
        }))
      );
    } catch {}
  }, []);

  const handleToggleVirtualData = useCallback(() => {
    setVirtualDataEnabled((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem("acsc_virtual_data_enabled", String(next));
      } catch {}
      // 브릿지(WebSocket) 연결 중이면 서버 런타임과 동기화:
      //  · 모의 PLC(127.0.0.1): OFF → 모의 PLC 수신 차단 / ON → 즉시 수신 재개
      //  · 실물 PLC: 스위치 상태만 전달하고 실물 PLC 폴링·수신은 계속 정상 동작
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        try {
          wsRef.current.send(
            JSON.stringify({ type: "SET_VIRTUAL_DATA", payload: { enabled: next } })
          );
        } catch {}
      }
      if (!next) {
        trendMapRef.current = {};
        if (!wsConnected) {
          setChannels((curr) =>
            curr.map((c) => ({
              ...c,
              rawBar: 0,
              pressureBar: 0,
              status: "SHUTOFF",
              faultReason: null,
              remainingText: "가상데이터 OFF · 실측대기",
              pressureUnavailable: true,
            }))
          );
        }
        showToast("🚫 가상 데이터 OFF — 이제 가상 수치 없이 실제 PLC 수신만 대기합니다.");
      } else {
        if (!wsConnected) {
          setChannels((curr) =>
            curr.map((c) => {
              const init = INITIAL_CHANNELS.find((ic) => ic.id === c.id);
              if (!init) return c;
              return {
                ...c,
                rawBar: init.rawBar,
                pressureBar: init.pressureBar,
                valveState: init.valveState,
                status: init.status,
                faultReason: init.faultReason,
                remainingText: init.remainingText,
                pressureUnavailable: false,
              };
            })
          );
        }
        showToast("🧪 가상 데이터 ON — 데모 시뮬레이션 모드가 켜졌습니다.");
      }
      return next;
    });
  }, [wsConnected, showToast]);

  // URL 쿼리 (?view=wallboard) 감지하여 2번 모니터 대형 전광판 뷰 자동 전환
  useEffect(() => {
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      if (params.get("view") === "wallboard") {
        setIsStandaloneWallboard(true);
        setActiveTab("WALLBOARD");
      }
    }
  }, []);

  // PIN 잠금 해제 후 5분(300초) 카운트다운 타이머
  useEffect(() => {
    if (!isUnlocked) return;
    const timer = setInterval(() => {
      setUnlockRemainSec((prev) => {
        if (prev <= 1) {
          authTokenRef.current = "";
          setIsUnlocked(false);
          showToast("🔒 5분 경과로 관리자 세션이 만료되어 자동 잠금되었습니다.");
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [isUnlocked, showToast]);

  // REST API로 SQLite 이력 데이터 조회 (로컬/사내망 HTTP 환경에서만 포트 4000 호출)
  const fetchAllLogs = useCallback(async () => {
    if (typeof window === "undefined") return;
    if (
      window.location.protocol === "https:" ||
      window.location.hostname.endsWith(".vercel.app")
    ) {
      return;
    }
    const baseUrl = `http://${window.location.hostname}:4000`;
    try {
      const [audRes, repRes, leakRes, histRes] = await Promise.all([
        fetch(`${baseUrl}/api/audit`),
        fetch(`${baseUrl}/api/replacements`),
        fetch(`${baseUrl}/api/leak-tests`),
        fetch(`${baseUrl}/api/history?limit=180`),
      ]);
      if (audRes.ok) setAuditLogs((await audRes.json()).logs || []);
      if (repRes.ok) {
        const repData = await repRes.json();
        setReplacements(repData.logs || []);
        setMonthlySummary(repData.monthlySummary || []);
      }
      if (leakRes.ok) setLeakLogs((await leakRes.json()).logs || []);
      if (histRes.ok) setHistoryLogs((await histRes.json()).logs || []);
    } catch {
      // 브릿지 서버 미기동 상태에서도 프론트엔드가 멈추지 않도록 안전 처리
    }
  }, []);

  // WebSocket 연결 및 실시간 0.5초 패킷 수신 (HTTPS 클라우드 환경에서는 Mixed Content 예외 없이 시뮬레이터로 자동 전환)
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (
      window.location.protocol === "https:" ||
      window.location.hostname.endsWith(".vercel.app")
    ) {
      setWsConnected(false);
      setDiagnostics((prev) => ({
        ...prev,
        plcConnected: false,
        plcRxActive: false,
      }));
      return;
    }

    fetchAllLogs();
    const logRefreshInterval = setInterval(fetchAllLogs, 6000);

    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let isDisposed = false;
    let isPageHidden = false;

    const clearReconnectTimer = () => {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const closeWsCleanly = (reason: string) => {
      const target = ws;
      ws = null;
      if (wsRef.current === target) {
        wsRef.current = null;
      }
      if (
        target &&
        (target.readyState === WebSocket.OPEN ||
          target.readyState === WebSocket.CONNECTING)
      ) {
        try {
          target.close(1000, reason);
        } catch {}
      }
    };

    const connectWs = () => {
      if (isDisposed || isPageHidden) return;
      if (
        ws &&
        (ws.readyState === WebSocket.OPEN ||
          ws.readyState === WebSocket.CONNECTING)
      ) {
        return;
      }
      try {
        const wsHost = window.location.hostname || "localhost";
        const socket = new WebSocket(`ws://${wsHost}:4000`);
        ws = socket;
        wsRef.current = socket;

        socket.onopen = () => {
          if (isDisposed || isPageHidden || ws !== socket) {
            try {
              socket.close(1000, "stale");
            } catch {}
            return;
          }
          setWsConnected(true);
          // 접속 직후 현재 가상데이터 스위치 상태를 브릿지로 전송해 동기화
          //  · 새로고침/초기 접속은 항상 OFF → 모의 PLC(127.0.0.1:8502) 수신 차단 상태로 시작
          try {
            socket.send(
              JSON.stringify({
                type: "SET_VIRTUAL_DATA",
                payload: { enabled: virtualDataRef.current },
              })
            );
          } catch {}
        };

        socket.onmessage = (event) => {
          try {
            const msg = JSON.parse(event.data);
            if (msg.type === "INIT_STATE") {
              const p = msg.payload;
              if (p.diagnostics) setDiagnostics(p.diagnostics);
              if (p.towerLamp) setTowerLamp(p.towerLamp);
              if (p.channels?.length) {
                setChannels(mergeChannelOverrides(p.channels as ChannelData[]));
                // 로컬에 저장된 사용자 설정이 서버 DB 값과 다르면 1회 서버 DB에도 반영(자기 복구)
                pushLocalOverridesToServer(p.channels as ChannelData[]);
              }
              if (p.banks?.length) setBanks(p.banks);
              if (p.recentAlerts) setAlerts(p.recentAlerts);
              if (p.settings?.floorplan_bg?.dataUrl !== undefined) {
                setFloorplanBg(p.settings.floorplan_bg.dataUrl);
              }
              if (p.settings?.fa_preset?.savedAt) {
                setFaSavedAt(toKstString(p.settings.fa_preset.savedAt));
              }
              if (p.settings?.isDefaultPin !== undefined) {
                setIsDefaultPin(Boolean(p.settings.isDefaultPin));
              }
              if (p.settings?.controller_configs && typeof p.settings.controller_configs === "object") {
                setControllerConfigs(p.settings.controller_configs);
              }
              if (p.settings?.depletion_alarm_mode) {
                const mode: DepletionAlarmMode =
                  p.settings.depletion_alarm_mode === "PLC_LINKED"
                    ? "PLC_LINKED"
                    : "STANDALONE";
                setDepletionAlarmMode(mode);
                try {
                  window.localStorage.setItem("acsc_depletion_alarm_mode", mode);
                } catch {}
              }
            } else if (msg.type === "VIRTUAL_DATA_SYNC") {
              // 다른 화면(관리자 ↔ 전광판)에서 바뀐 가상데이터 스위치 상태를 그대로 동기화
              if (typeof msg.payload?.enabled === "boolean") {
                virtualDataRef.current = msg.payload.enabled;
                setVirtualDataEnabled(msg.payload.enabled);
              }
            } else if (msg.type === "AUTH_ERROR") {
              authTokenRef.current = "";
              setIsUnlocked(false);
              setUnlockRemainSec(0);
              showToast(msg.payload?.message || "⛔ 관리자 인증이 만료되었습니다. 다시 PIN을 입력해 주세요.");
              fetchAllLogs();
            } else if (msg.type === "SAFETY_INTERLOCK") {
              playAlarmBeep("DANGER");
              showToast(msg.payload?.message || "⛔ 안전 인터록에 의해 밸브 조작이 차단되었습니다.");
              fetchAllLogs();
            } else if (msg.type === "VALVE_SWITCH_OK") {
              showToast(msg.payload?.message || "✅ 무중단 안전 절체가 완료되었습니다.");
              fetchAllLogs();
            } else if (msg.type === "SUPPLY_SWITCH_OK") {
              showToast(msg.payload?.message || "✅ 가스공급스위치 제어가 완료되었습니다.");
              fetchAllLogs();
            } else if (msg.type === "REALTIME_TICK") {
              const { diagnostics: diag, towerLamp: lamp, channels: chs, banks: bks } = msg.payload;
              if (diag) setDiagnostics(diag);
              if (lamp) setTowerLamp(lamp);
              if (bks?.length) setBanks(bks);
              if (chs?.length) {
                const normalizedChs = mergeChannelOverrides(
                  chs.map((c: ChannelData) =>
                    !warnEnabledRef.current && c.status === "WARN"
                      ? { ...c, status: "NORMAL" as const }
                      : c
                  )
                );
                setChannels(normalizedChs);
                // 교체압력 도달 30분 전 사전 알림 (Smart AI 감압 속도 기반)
                if (preSwitchAlertRef.current) {
                  normalizedChs.forEach((c: ChannelData) => {
                    const notifyKey = `${c.bankId}_${c.side}`;
                    if (
                      c.valveState === 0 &&
                      c.status !== "DANGER" &&
                      c.status !== "SENSOR_FAULT" &&
                      c.remainingMinutesTotal > 0 &&
                      c.remainingMinutesTotal <= 30 &&
                      !preSwitchNotifiedRef.current[notifyKey]
                    ) {
                      preSwitchNotifiedRef.current[notifyKey] = true;
                      showToast(
                        `⏳ [교체 30분 전 사전알림] ${c.gasName} (${c.side}실린더) 약 ${c.remainingMinutesTotal}분 후 교체압력(${c.dangerBar} bar) 도달 예상!`
                      );
                    } else if (c.remainingMinutesTotal > 35) {
                      preSwitchNotifiedRef.current[notifyKey] = false;
                    }
                  });
                }
                // 1분 트렌드 버퍼 업데이트 (최대 120개 포인트 = 60초)
                normalizedChs.forEach((c: ChannelData) => {
                  const arr = trendMapRef.current[c.id] || [];
                  arr.push(c.pressureBar);
                  if (arr.length > 120) arr.shift();
                  trendMapRef.current[c.id] = arr;
                });
              }
            } else if (msg.type === "TOWER_LAMP_SYNC") {
              if (msg.payload) setTowerLamp(msg.payload);
            } else if (msg.type === "ALERT") {
              const alertItem: AlertItem = msg.payload;
              setAlerts((prev) => [alertItem, ...prev].slice(0, 100));
              showToast(alertItem.message);
            } else if (msg.type === "SETTINGS_SYNC") {
              if (msg.payload.floorplan_bg?.dataUrl !== undefined) {
                setFloorplanBg(msg.payload.floorplan_bg.dataUrl);
              }
              if (msg.payload.fa_preset?.savedAt) {
                setFaSavedAt(
                  toKstString(msg.payload.fa_preset.savedAt)
                );
              }
              if (msg.payload.controller_configs && typeof msg.payload.controller_configs === "object") {
                setControllerConfigs(msg.payload.controller_configs);
              }
              if (msg.payload.depletion_alarm_mode) {
                const mode: DepletionAlarmMode =
                  msg.payload.depletion_alarm_mode === "PLC_LINKED"
                    ? "PLC_LINKED"
                    : "STANDALONE";
                setDepletionAlarmMode(mode);
                try {
                  window.localStorage.setItem("acsc_depletion_alarm_mode", mode);
                } catch {}
              }
              fetchAllLogs();
            } else if (msg.type === "LEAK_TEST_SAVED") {
              fetchAllLogs();
            }
          } catch {}
        };

        socket.onerror = () => {
          if (ws !== socket) return;
          setWsConnected(false);
          setDiagnostics((prev) => ({
            ...prev,
            plcConnected: false,
            plcRxActive: false,
          }));
        };

        socket.onclose = () => {
          if (ws === socket) {
            ws = null;
            if (wsRef.current === socket) wsRef.current = null;
          }
          setWsConnected(false);
          setDiagnostics((prev) => ({
            ...prev,
            plcConnected: false,
            plcRxActive: false,
          }));
          if (!isDisposed && !isPageHidden) {
            clearReconnectTimer();
            reconnectTimer = setTimeout(connectWs, 2500);
          }
        };
      } catch {
        setWsConnected(false);
        setDiagnostics((prev) => ({
          ...prev,
          plcConnected: false,
          plcRxActive: false,
        }));
      }
    };

    // 브라우저 BFCache(Back-Forward Cache) 진입 전 WebSocket을 정상 종료해
    // "WebSocket connection to 'ws://localhost:4000/' failed: Page entered Back-Forward Cache." 오류를 방지
    const handlePageHide = () => {
      isPageHidden = true;
      clearReconnectTimer();
      closeWsCleanly("pagehide");
    };

    // BFCache에서 복귀하거나 페이지가 다시 표시될 때 즉시 재연결
    const handlePageShow = () => {
      if (!isPageHidden && ws && ws.readyState === WebSocket.OPEN) return;
      isPageHidden = false;
      clearReconnectTimer();
      connectWs();
    };

    window.addEventListener("pagehide", handlePageHide);
    window.addEventListener("pageshow", handlePageShow);

    connectWs();

    return () => {
      isDisposed = true;
      window.removeEventListener("pagehide", handlePageHide);
      window.removeEventListener("pageshow", handlePageShow);
      clearInterval(logRefreshInterval);
      clearReconnectTimer();
      closeWsCleanly("unmount");
    };
  }, [fetchAllLogs, showToast, pushLocalOverridesToServer]);

  // Vercel 클라우드 배포 시(로컬 브릿지 서버 미연결 시) 실제 현장과 동일한 A ⇄ B 오토체인지(자동절체) 컨트롤러 시뮬레이터 구동
  useEffect(() => {
    if (wsConnected || !virtualDataEnabled) return;
    let demoTick = 0;
    const simTimer = setInterval(() => {
      demoTick += 1;
      setChannels((prev) => {
        const next = prev.map((c) => ({ ...c }));

        // 11개 뱅크(A/B 2통씩 짝지어) 순회하며 "열린 통(OPEN)만 소모 -> SV 이하 도달 시 반대통으로 자동 토글" 수행
        for (let bIdx = 0; bIdx < 11; bIdx++) {
          const idxA = bIdx * 2;
          const idxB = bIdx * 2 + 1;
          const chA = next[idxA];
          const chB = next[idxB];
          if (!chA || !chB) continue;

          // 만약 두 통 다 열려있거나 두 통 다 닫혀있다면 기본 A=OPEN, B=CLOSE로 정규화
          if (chA.valveState === chB.valveState) {
            chA.valveState = 0;
            chB.valveState = 1;
          }

          const openCh = chA.valveState === 0 ? chA : chB;
          const closeCh = chA.valveState === 0 ? chB : chA;
          const isAcetylene = bIdx === 9; // 10번 뱅크: C2H2(N5) 아세틸렌 만충 25bar 규격 (교체압력 5bar)
          const fullRefillBar = isAcetylene ? 24.0 : 148.0;
          const emptyThreshold = openCh.dangerBar * 1.35;

          // 1) 현재 OPEN(주공급) 통만 가스 압력 소모
          const drop =
            bIdx === 0 ? 1.4 : bIdx === 1 ? 0.7 : isAcetylene ? 0.04 : 0.15;
          const nextOpenRaw = Number(Math.max(0, openCh.rawBar - drop).toFixed(1));
          const nextOpenCal = Number(
            Math.max(0, nextOpenRaw + (openCh.calibrationOffset || 0)).toFixed(1)
          );
          openCh.rawBar = nextOpenRaw;
          openCh.pressureBar = nextOpenCal;

          // 2) 현재 CLOSE(예비대기) 통은 압력을 그대로 유지하되, 만약 방금 다 써서 절체된 빈 통이면 N2 퍼지 후 12초 뒤 새 가스통으로 자동 교체 리필
          if (closeCh.rawBar <= emptyThreshold && demoTick % 12 === 0) {
            closeCh.rawBar = fullRefillBar;
            closeCh.pressureBar = Number(
              (fullRefillBar + (closeCh.calibrationOffset || 0)).toFixed(1)
            );
            closeCh.remainingText = `만충 ${fullRefillBar}b · 기밀정상`;
          } else {
            closeCh.pressureBar = Number(
              Math.max(0, closeCh.rawBar + (closeCh.calibrationOffset || 0)).toFixed(1)
            );
            closeCh.remainingText =
              closeCh.pressureBar <= emptyThreshold
                ? "퍼지완료 · 안전교체"
                : `만충 ${closeCh.pressureBar}b · 기밀정상`;
          }
          closeCh.status = "SHUTOFF";
          closeCh.faultReason = null;

          // 3) [핵심] OPEN된 통이 설정 기준압력(SV = dangerBar) 이하로 떨어지면 콘트롤러가 자동으로 A ⇄ B 토글(절체)!
          if (
            nextOpenCal <= openCh.dangerBar &&
            closeCh.pressureBar > openCh.dangerBar * 2.0
          ) {
            const fromSide = openCh.side;
            const toSide = closeCh.side;

            // 다 쓴 통은 CLOSE(차단)로 토글 & SEMI S2 퍼지 완료 표시
            openCh.valveState = 1;
            openCh.status = "SHUTOFF";
            openCh.remainingText = `퍼지완료 · 안전교체`;

            // 대기 중이던 만충 예비통을 OPEN(주공급)으로 즉시 토글!
            closeCh.valveState = 0;
            closeCh.status = "NORMAL";
            closeCh.remainingText = `절체예상 22:30`;

            setBanks((prevBanks) =>
              prevBanks.map((b, i) =>
                i === bIdx ? { ...b, activeSide: toSide } : b
              )
            );

            showToast(
              `🔄 [오토체인지 자동절체] ${openCh.gasName}: ${fromSide}실린더(${nextOpenCal}bar 저압) 예비대기 ➔ ${toSide}실린더(${closeCh.pressureBar}bar) 공급중 자동절체 완료!`
            );
          } else {
            // 아직 절체압력 이상이면 정상/주의 상태 판정 (예고압력 OFF 시 WARN 억제)
            openCh.status =
              nextOpenCal <= openCh.dangerBar
                ? "DANGER"
                : warnEnabledRef.current && nextOpenCal <= openCh.warnBar
                ? "WARN"
                : "NORMAL";
            openCh.faultReason = null;
            openCh.remainingText =
              openCh.status === "WARN"
                ? `절체임박 17:20`
                : `절체예상 21:45`;
          }

          // 트렌드 버퍼 적재 (데모 모드에서도 정상 가동 상태 유지)
          [chA, chB].forEach((c) => {
            const arr = trendMapRef.current[c.id] || [];
            arr.push(c.pressureBar);
            if (arr.length > 120) arr.shift();
            trendMapRef.current[c.id] = arr;
          });
        }

        return next;
      });
    }, 1000);
    return () => clearInterval(simTimer);
  }, [wsConnected, virtualDataEnabled, showToast]);

  // 클라우드 데모 모드일 때 22채널 상태에 맞춰 USB 3색 타워램프 상태 자동 동기화
  useEffect(() => {
    if (wsConnected) return;
    setTowerLamp((prev) => {
      if (prev.testing) return prev;
      const hasCritical = channels.some((c) => c.status === "DANGER");
      const hasWarnOrFault = channels.some(
        (c) => c.status === "WARN" || c.status === "SENSOR_FAULT"
      );
      const nextMuted = hasCritical ? prev.buzzerMuted : false;
      if (hasCritical) {
        return {
          ...prev,
          mode: "CRITICAL",
          red: "BLINK",
          yellow: hasWarnOrFault ? "BLINK" : "OFF",
          green: "OFF",
          buzzer: nextMuted ? "OFF" : "ON",
          buzzerMuted: nextMuted,
        };
      }
      if (hasWarnOrFault) {
        return {
          ...prev,
          mode: "WARNING",
          red: "OFF",
          yellow: "BLINK",
          green: "OFF",
          buzzer: "OFF",
          buzzerMuted: false,
        };
      }
      return {
        ...prev,
        mode: "NORMAL",
        red: "OFF",
        yellow: "OFF",
        green: "ON",
        buzzer: "OFF",
        buzzerMuted: false,
      };
    });
  }, [channels, wsConnected]);

  // 위험(DANGER) 및 센서고장(SENSOR_FAULT) 감지 시 Qwen3-TTS 인간형 한국어 아나운서 음성 방송 + 소프트 차임벨
  useEffect(() => {
    if (!ttsEnabled) return;
    const now = Date.now();
    // 과도한 반복 방송 방지를 위해 15초 간격 쿨다운 적용
    if (now - lastSpokenRef.current < 15000) return;

    const dangerCh = channels.find((c) => c.status === "DANGER");
    const faultCh = channels.find((c) => c.status === "SENSOR_FAULT");

    if (dangerCh) {
      lastSpokenRef.current = now;
      const bankNum = Math.ceil(dangerCh.id / 2);
      const meta = getBankFacilityMeta(bankNum);
      playAlarmBeep("DANGER");
      speakKoreanAlarm(
        `상황실 긴급 안내 말씀 드립니다. ${meta.zoneLabel} ${bankNum <= 5 ? bankNum : bankNum - 5}번, ${dangerCh.gasName} ${dangerCh.side}통의 압력이 ${dangerCh.pressureBar} 바 로 위험 기준 이하입니다. 예비 실린더 절체 상태를 확인해 주시기 바랍니다.`
      );
    } else if (faultCh) {
      lastSpokenRef.current = now;
      const bankNum = Math.ceil(faultCh.id / 2);
      const meta = getBankFacilityMeta(bankNum);
      playAlarmBeep("FAULT");
      speakKoreanAlarm(
        `상황실 안내 말씀 드립니다. ${meta.zoneLabel} ${bankNum <= 5 ? bankNum : bankNum - 5}번, ${faultCh.gasName} ${faultCh.side}통 압력 센서 신호 이상이 감지되어 밸브 오차단 방지 모드가 작동 중입니다.`
      );
    }
  }, [channels, ttsEnabled]);

  const sendWsCommand = (type: string, payload: Record<string, unknown>) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type,
          payload,
          authToken: authTokenRef.current,
        })
      );
      return;
    }
    // Vercel 클라우드 시연 모드일 때 로컬 이력(감사로그/성적서/FA복원)에 즉시 반영
    const ts = kstNowString({ withMs: false });
    if (type === "SAVE_LEAK_TEST") {
      setLeakLogs((prev) => [
        {
          id: Date.now(),
          timestamp: ts,
          channel_id: Number(payload.channelId || 1),
          gas_name: String(payload.gasName || "특수가스"),
          duration_sec: Number(payload.durationSec || 30),
          start_pressure: Number(payload.startPressure || 120),
          end_pressure: Number(payload.endPressure || 120),
          delta_pressure: Number(payload.deltaPressure || 0),
          threshold_bar: Number(payload.thresholdBar || 0.2),
          result: (payload.result as "PASS" | "FAIL") || "PASS",
          inspector: String(payload.inspector || "ADMIN"),
        },
        ...prev,
      ]);
    } else if (type === "RESTORE_FA_PRESET") {
      // 17번: 영점 보정값(calibrationOffset)은 보존하고 운전 설정만 FA 표준값으로 복원
      setChannels((prev) =>
        INITIAL_CHANNELS.map((faCh, idx) => ({
          ...faCh,
          calibrationOffset: prev[idx]?.calibrationOffset ?? 0.0,
        }))
      );
      setBanks(INITIAL_BANKS);
    } else if (type === "SAVE_FA_PRESET") {
      setFaSavedAt(ts);
    }
    setAuditLogs((prev) => [
      {
        id: Date.now(),
        timestamp: ts,
        actor: String(payload.actor || "ADMIN"),
        action_type: type,
        target: String(payload.target || payload.id || `CH-${payload.channelId || "ALL"}`),
        detail: String(payload.detail || payload.reason || `${type} 실행 완료`),
      },
      ...prev,
    ]);
  };

  const dangerCount = displayChannels.filter((c) => c.status === "DANGER").length;
  const faultCount = displayChannels.filter((c) => c.status === "SENSOR_FAULT").length;
  // 모의 PLC(127.0.0.1:8502) 연결 중인지 — 실제 현장 PLC(192.168.20.2)와 혼동하지 않도록 표기에 사용
  const isMockPlc = Boolean(diagnostics.isMockPlc) || diagnostics.plcIp === "127.0.0.1";
  // 모의 PLC이면서 가상데이터 OFF → 모의 PLC 수신이 차단된 '실측대기' 상태
  const isMockBlocked = isMockPlc && !virtualDataEnabled;
  // 현장 실행(실물 PLC 연결 또는 로컬 HTTP 브릿지 대기) 시에는 상단 헤더의 '가상데이터 ON/OFF' 버튼을 숨겨
  // 현장 작업자 혼동 및 오조작을 방지합니다. (모의 PLC 127.0.0.1 또는 HTTPS 클라우드 데모에서만 상단 노출)
  const showHeaderVirtualToggle =
    (wsConnected && isMockPlc) || (!wsConnected && isHttpsDemo);
  const selectedChannel =
    channels.find((c) => c.id === selectedChannelId) || null;

  // 선택된 채널이 속한 뱅크의 A/B 실린더 (팝업의 실린더 운영 상태 선택용)
  const selectedBank = selectedChannel
    ? banks.find((b) => b.id === selectedChannel.bankId) || null
    : null;
  const selectedBankChannels = {
    chA: selectedBank ? channels.find((c) => c.id === selectedBank.chA) || null : null,
    chB: selectedBank ? channels.find((c) => c.id === selectedBank.chB) || null : null,
  };

  // 하단 5개 외부 캐비닛(6~10번 뱅크) 우클릭 빠른 상태 변경 · 시작 뱅크 선택 저장 핸들러
  //  · 관리자 PIN 잠금 없이 즉시 화면 반영 + localStorage/DB 저장 + WebSocket 브로드캐스트
  const handleCabinetQuickUpdate = useCallback(
    (bankId: string, updates: CabinetQuickUpdate, detail: string) => {
      const bank = banks.find((b) => b.id === bankId);
      if (!bank) return;

      const channelUpdates: Array<[number, CylinderOperationStatus]> = [];
      if (updates.aStatus) channelUpdates.push([bank.chA, updates.aStatus]);
      if (updates.bStatus) channelUpdates.push([bank.chB, updates.bStatus]);

      if (channelUpdates.length > 0) {
        // ChannelDetailModal과 동일하게 localStorage 설정 오버라이드에도 누적 저장
        try {
          const map = readChannelOverrides();
          channelUpdates.forEach(([chId, status]) => {
            map[String(chId)] = { ...(map[String(chId)] || {}), operationStatus: status };
          });
          window.localStorage.setItem("acsc_channel_overrides", JSON.stringify(map));
        } catch {}
        setChannels((prev) =>
          prev.map((c) => {
            const hit = channelUpdates.find(([chId]) => chId === c.id);
            return hit ? { ...c, operationStatus: hit[1] } : c;
          })
        );
        channelUpdates.forEach(([chId, status]) => {
          sendWsCommand("UPDATE_CHANNEL_CONFIG", {
            id: chId,
            updates: { operationStatus: status },
            detail,
            actionType: "OPERATION_STATUS",
            actor: "ADMIN",
          });
        });
      }

      if (updates.cabinetStartMode) {
        const mode = updates.cabinetStartMode;
        const bankUpdates: Partial<BankConfig> =
          mode === "AUTO_FIND"
            ? { cabinetStartMode: "AUTO_FIND" }
            : { cabinetStartMode: mode, activeSide: mode };
        setBanks((prev) =>
          prev.map((b) => (b.id === bankId ? { ...b, ...bankUpdates } : b))
        );
        sendWsCommand("UPDATE_BANK_CONFIG", {
          id: bankId,
          updates: bankUpdates,
          detail,
          actor: "ADMIN",
        });
      }
      showToast(`✅ ${detail}`);
    },
    [banks, showToast]
  );

  // 가스공급스위치(M0002~M0020) 원격 ON(공급) / OFF(차단) 제어 핸들러
  const handleToggleSupplySwitch = (bankNumber: number, nextOn: boolean) => {
    if (wsConnected) {
      sendWsCommand("SET_SUPPLY_SWITCH", {
        bankNumber,
        on: nextOn,
      });
      return;
    }
    setBanks((prev) =>
      prev.map((b) =>
        b.bankNumber === bankNumber ? { ...b, supplySwitchOn: nextOn } : b
      )
    );
    showToast(
      `🧪 BANK-${String(bankNumber).padStart(2, "0")} 가스공급스위치 → ${
        nextOn ? "ON (공급)" : "OFF (차단)"
      } (데모 시뮬레이션)`
    );
  };

  // 안전 인터록 기반 A ⇄ B 무중단 순차 절체(Make-Before-Break) 밸브 제어 핸들러
  const handleToggleValve = (channelId: number, nextValveState: number) => {
    const bankIdx = Math.floor((channelId - 1) / 2);
    const pairChAId = bankIdx * 2 + 1;
    const pairChBId = bankIdx * 2 + 2;
    const targetVal = nextValveState ? 1 : 0;
    const nextOpenId =
      targetVal === 0 ? channelId : channelId === pairChAId ? pairChBId : pairChAId;
    const companionId = nextOpenId === pairChAId ? pairChBId : pairChAId;

    // 로컬 브릿지 연결 시: 서버의 안전 인터록(빈통 차단 & Make-Before-Break 순차 제어)으로 위임하여 실제 PLC와 100% 일치 보장
    if (wsConnected) {
      sendWsCommand("SET_VALVE", {
        channelId,
        valveState: targetVal,
        reason: "관리자 수동 A⇄B 무중단 절체 요청",
      });
      return;
    }

    // 클라우드 단독 시연 모드일 때의 클라이언트 안전 인터록 검증
    const nextOpenCh = channels.find((c) => c.id === nextOpenId);
    if (nextOpenCh) {
      if (nextOpenCh.status === "SENSOR_FAULT") {
        playAlarmBeep("DANGER");
        showToast(
          `⛔ [안전 인터록 작동] ${nextOpenCh.name} 센서 이상 감지 상태에서는 절체가 차단됩니다!`
        );
        return;
      }
      if (nextOpenCh.pressureBar <= nextOpenCh.dangerBar) {
        playAlarmBeep("DANGER");
        showToast(
          `⛔ [안전 인터록 작동] 전환 대상 ${nextOpenCh.name} 잔량(${nextOpenCh.pressureBar} bar)이 위험 기준 이하인 빈 통이어서 절체를 차단했습니다!`
        );
        return;
      }
    }

    const newActiveSide: "A" | "B" = nextOpenId === pairChAId ? "A" : "B";
    setChannels((prev) =>
      prev.map((c) => {
        if (c.id === nextOpenId) {
          return {
            ...c,
            valveState: 0,
            status: "NORMAL",
            remainingText: "절체예상 21:45",
          };
        }
        if (c.id === companionId) {
          return {
            ...c,
            valveState: 1,
            status: "SHUTOFF",
            remainingText: `예비대기 (${c.pressureBar}b · 기밀정상)`,
          };
        }
        return c;
      })
    );

    setBanks((prev) =>
      prev.map((b, idx) =>
        idx === bankIdx ? { ...b, activeSide: newActiveSide } : b
      )
    );

    showToast(
      `✅ BANK-${String(bankIdx + 1).padStart(2, "0")} 무중단 안전절체 완료: ${newActiveSide}통 [OPEN 공급중] ⇄ ${
        newActiveSide === "A" ? "B" : "A"
      }통 [CLOSE 예비대기]`
    );
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 pb-12">
      {/* 🚫 모의 PLC 수신 차단(가상데이터 OFF) 안내 배너 — 통신 두절 경보와 구분 */}
      {wsConnected && isMockBlocked && (
        <div className="no-print sticky top-0 z-50 flex flex-wrap items-center justify-between gap-2 border-b-2 border-amber-400/70 bg-amber-900/80 px-4 py-2.5 text-xs sm:text-sm font-black text-amber-100 shadow-2xl">
          <div className="flex items-center gap-2">
            <span className="rounded bg-amber-400 px-2 py-0.5 text-xs font-black text-slate-950">
              모의 PLC
            </span>
            <span>
              🚫 모의 PLC({diagnostics.plcIp}:{diagnostics.plcPort}) 수신 차단 중 — 가상데이터 OFF · 실측대기. 상단{" "}
              <span className="text-amber-200 underline">가상데이터 ON</span>을 누르면 즉시 모의 PLC 데이터 수신이 재개됩니다.
            </span>
          </div>
          <span className="font-mono text-xs text-amber-200">MOCK RX BLOCKED</span>
        </div>
      )}

      {/* 🚨 [Fail-Safe] 현장 PLC 통신 두절 긴급 전면 배너 (관리자 화면 & 대형 전광판 공통 즉시 표시) */}
      {wsConnected && !diagnostics.plcConnected && !isMockBlocked && (
        <div className="no-print sticky top-0 z-50 flex flex-wrap items-center justify-between gap-2 border-b-2 border-rose-400 bg-rose-700 px-4 py-2.5 text-xs sm:text-sm font-black text-white shadow-2xl animate-pulse">
          <div className="flex items-center gap-2">
            <span className="rounded bg-white px-2 py-0.5 text-xs font-black text-rose-700">
              FAIL-SAFE 작동중
            </span>
            <span>
              🚨 [긴급] 현장 PLC 제어반({diagnostics.plcIp}:{diagnostics.plcPort}) 이더넷 통신 두절! 현재 압력값 갱신 및 원격 밸브 제어가 안전 잠금되었습니다. 제어반 전원 및 차폐 랜선을 즉시 점검하세요!
            </span>
          </div>
          {diagnostics.lastError && (
            <span className="font-mono text-xs text-rose-200">
              원인: {diagnostics.lastError}
            </span>
          )}
        </div>
      )}

      {/* 토스트 알림 팝업 (깜빡임 없는 고정 표시 · 사전예고/오류 색상 구분) */}
      {toastMsg && (
        <div
          role="alert"
          className={`no-print fixed bottom-5 right-5 z-50 max-w-md rounded-2xl border px-4 py-3 text-xs font-extrabold shadow-2xl ${
            toastMsg.includes("[사전예고]")
              ? "border-amber-400/80 bg-amber-950/95 text-amber-100"
              : toastMsg.startsWith("🚨") || toastMsg.startsWith("⛔")
                ? "border-rose-400/80 bg-rose-950/95 text-rose-100"
                : "border-cyan-400/60 bg-slate-900/95 text-cyan-200"
          }`}
        >
          {toastMsg}
        </div>
      )}

      {/* ?view=wallboard 전용 전체화면 모드일 때는 상단 헤더와 탭을 숨기고 전광판 뷰만 렌더링 */}
      {isStandaloneWallboard ? (
        <main className="w-full p-2 sm:p-3">
          <WallboardView
            channels={displayChannels}
            unit={unit}
            onChangeUnit={setUnit}
            langMode={langMode}
            warnPressureEnabled={warnPressureEnabled}
            depletionAlarmMode={depletionAlarmMode}
            diagnostics={diagnostics}
            isStandaloneWallboard={true}
            isUnlocked={isUnlocked}
            floorplanBg={floorplanBg}
            virtualDataEnabled={virtualDataEnabled}
            onToggleVirtualData={
              showHeaderVirtualToggle ? handleToggleVirtualData : undefined
            }
            onSyncFloorplan={(payload) => {
              if (payload.floorplan_bg !== undefined) {
                setFloorplanBg(payload.floorplan_bg);
              }
              if (payload.channel_configs) {
                setChannels(payload.channel_configs);
              }
              sendWsCommand("UPDATE_FLOORPLAN", payload);
            }}
            onSelectChannel={(ch) => setSelectedChannelId(ch.id)}
            onRequestPin={() => {
              pendingPinActionRef.current = null;
              setPinModalTab("UNLOCK");
              setPinModalOpen(true);
            }}
            onRequestPinForBasicView={(onSuccess) => {
              pendingPinActionRef.current = onSuccess;
              setPinModalTab("UNLOCK");
              setPinModalOpen(true);
            }}
            onToggleValve={handleToggleValve}
            onExitWallboard={() => setIsStandaloneWallboard(false)}
          />
        </main>
      ) : (
        <>
          {/* 1. 상단 헤더 제어 바 */}
          <HeaderBar
            unit={unit}
            onChangeUnit={setUnit}
            langMode={langMode}
            onToggleLangMode={() => {
              setLangMode((prev) => {
                const next: LanguageMode = prev === "KO" ? "EN" : "KO";
                try {
                  window.localStorage.setItem("acsc_lang_mode", next);
                } catch {}
                showToast(
                  next === "EN"
                    ? "🌐 영문 표기 모드로 전환되었습니다 (N2, HE, AR, O2, CH4...)"
                    : "🌐 한글 표기 모드로 전환되었습니다 (질소, 헬륨, 아르곤, 산소...)"
                );
                return next;
              });
            }}
            bubbleSpeed={bubbleSpeed}
            onToggleBubbleSpeed={() => {
              setBubbleSpeed((prev) => {
                const next: BubbleSpeedMode = prev === "NORMAL" ? "SLOW" : "NORMAL";
                try {
                  window.localStorage.setItem("acsc_bubble_speed", next);
                } catch {}
                showToast(
                  next === "SLOW"
                    ? "🫧 실린더 뽀글이 속도가 [느리게]로 변경되었습니다."
                    : "🫧 실린더 뽀글이 속도가 [보통(기본)]으로 변경되었습니다."
                );
                return next;
              });
            }}
            warnPressureEnabled={warnPressureEnabled}
            warnAutoRestoreRemainSec={warnAutoRestoreRemainSec}
            onToggleWarnPressure={(autoRestore2h) => {
              if (autoRestore2h) {
                setWarnPressureEnabled(false);
                const restoreAt = Date.now() + 2 * 60 * 60 * 1000;
                setWarnAutoRestoreAt(restoreAt);
                setWarnAutoRestoreRemainSec(2 * 60 * 60);
                try {
                  window.localStorage.setItem("acsc_warn_enabled", "false");
                } catch {}
                showToast("⏱️ 예고압력 감시가 2시간 동안 꺼졌습니다. (2시간 후 자동 ON 복귀)");
                return;
              }
              setWarnPressureEnabled((prev) => {
                const next = !prev;
                if (next) {
                  setWarnAutoRestoreAt(null);
                  setWarnAutoRestoreRemainSec(null);
                }
                try {
                  window.localStorage.setItem("acsc_warn_enabled", String(next));
                } catch {}
                if (!next) {
                  setChannels((curr) =>
                    curr.map((c) =>
                      c.status === "WARN" ? { ...c, status: "NORMAL" } : c
                    )
                  );
                }
                showToast(
                  next
                    ? "🔔 예고압력 감시가 켜졌습니다."
                    : "⚠️ 예고압력 감시가 꺼졌습니다. (교체 위험 알람은 유지)"
                );
                return next;
              });
            }}
            preSwitchAlertEnabled={preSwitchAlertEnabled}
            onTogglePreSwitchAlert={() => {
              setPreSwitchAlertEnabled((prev) => {
                const next = !prev;
                try {
                  window.localStorage.setItem("acsc_preswitch_alert", String(next));
                } catch {}
                showToast(
                  next
                    ? "⏳ 교체압력 도달 30분 전 사전 알림이 켜졌습니다."
                    : "⏳ 교체압력 도달 30분 전 사전 알림이 꺼졌습니다."
                );
                return next;
              });
            }}
            depletionAlarmMode={depletionAlarmMode}
            onChangeDepletionAlarmMode={(nextMode) => {
              setDepletionAlarmMode(nextMode);
              try {
                window.localStorage.setItem("acsc_depletion_alarm_mode", nextMode);
              } catch {}
              if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
                wsRef.current.send(
                  JSON.stringify({
                    type: "SET_DEPLETION_ALARM_MODE",
                    payload: { mode: nextMode },
                  })
                );
              }
              showToast(
                nextMode === "PLC_LINKED"
                  ? "🔗 소진경보 [PLC 연동] — 공급·대기·뽀글이는 그대로, 소진(교체필요) 판정은 PLC 소진비트 OR 실측 교체압력 이하(페일세이프)입니다."
                  : "🚨 소진경보 [단독] — 공급·대기·뽀글이는 그대로, 소진(교체필요) 판정만 압력 7bar(아세틸렌 5bar) 이하 기준입니다."
              );
            }}
            isUnlocked={isUnlocked}
            unlockRemainSec={unlockRemainSec}
            onClickPinToggle={() => {
              if (isUnlocked) {
                const tok = authTokenRef.current;
                authTokenRef.current = "";
                setIsUnlocked(false);
                setUnlockRemainSec(0);
                if (wsConnected && tok && typeof window !== "undefined") {
                  fetch(`http://${window.location.hostname || "localhost"}:4000/api/auth/logout`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ token: tok }),
                  }).catch(() => {});
                  setTimeout(fetchAllLogs, 300);
                }
                showToast("🔒 관리자 잠금이 활성화되었으며 서버 세션이 즉시 폐기되었습니다.");
              } else {
                pendingPinActionRef.current = null;
                setPinModalTab("UNLOCK");
                setPinModalOpen(true);
              }
            }}
            onOpenPinChange={() => {
              pendingPinActionRef.current = null;
              setPinModalTab("CHANGE");
              setPinModalOpen(true);
            }}
            ttsEnabled={ttsEnabled}
            onToggleTts={() => {
              const next = !ttsEnabled;
              setTtsEnabled(next);
              if (next) {
                playAlarmBeep("FAULT");
                speakKoreanAlarm(
                  "상황실 안내 말씀 드립니다. 큐웬 쓰리 자연스러운 한국어 AI 음성 경보 방송이 활성화되었습니다."
                );
              }
            }}
            onTestVoice={() => {
              playAlarmBeep("DANGER");
              const warnList = channels.filter(
                (c) => c.status === "WARN" || c.status === "DANGER"
              );
              speakKoreanAlarm(
                `상황실 일일 교대 종합 브리핑입니다. 현재 가스캐비넷 다섯 개 라인과 오토체인지 여섯 개 라인 중, 열한 개 예비 대기통의 미세 기밀 상태는 모두 정상이며, 아세틸렌 용해가스 압력도 안전 범위입니다. 현재 압력 주의 채널은 총 ${warnList.length}건 이며, 설정 압력 도달 시 예비 실린더로 무중단 자동 토글됩니다.`
              );
              showToast("🎙️ Qwen3-TTS 교대 근무자용 AI 종합 음성 브리핑 방송 중...");
            }}
            diagnostics={diagnostics}
            towerLamp={towerLamp}
            onMuteTowerBuzzer={() => {
              setTowerLamp((prev) => ({
                ...prev,
                buzzerMuted: true,
                buzzer: "OFF",
              }));
              sendWsCommand("TOWER_LAMP_MUTE_BUZZER", {
                mute: true,
                actor: "ADMIN",
                target: "USB_TOWER_LAMP",
                detail: "경광등 적색 점멸 유지 & 내장 부저만 음소거(OFF) 처리",
              });
              showToast("🔕 USB 타워램프 부저만 음소거(OFF) 처리되었습니다. (적색 점멸 유지)");
            }}
            onTestTowerLamp={() => {
              playAlarmBeep("DANGER");
              setTowerLamp((prev) => ({
                ...prev,
                testing: true,
                mode: "TEST",
                red: "ON",
                yellow: "ON",
                green: "ON",
                buzzer: "ON",
              }));
              sendWsCommand("TOWER_LAMP_TEST", {
                actor: "ADMIN",
                target: "USB_TOWER_LAMP",
                detail: "USB 3색 타워램프(적+황+녹+부저) 3초 전체 점등 테스트 실행",
              });
              showToast("⚡ USB 3색 타워램프(적+황+녹+부저) 3초 전체 점등 테스트 중...");
              setTimeout(() => {
                setTowerLamp((prev) => ({ ...prev, testing: false }));
              }, 3000);
            }}
            onOpenHardwareModal={() => setHardwareModalOpen(true)}
            onOpenMobileModal={() => setMobileOrFaModal("MOBILE")}
            onOpenFaModal={() => setMobileOrFaModal("FA")}
            dangerCount={dangerCount}
            faultCount={faultCount}
            wsConnected={wsConnected}
            virtualDataEnabled={virtualDataEnabled}
            onToggleVirtualData={
              showHeaderVirtualToggle ? handleToggleVirtualData : undefined
            }
          />

          <main className="mx-auto max-w-[2560px] px-4 pt-4">
            {/* 2. 2원화 최상위 시스템 전환 네비게이션 (📺 모니터링 시스템 | 🎛️ 관제(제어·시험) 시스템) */}
            <nav className="no-print mb-4 space-y-2 rounded-2xl border border-slate-800 bg-slate-900/90 p-2">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setActiveTab("WALLBOARD")}
                  className={`min-h-[46px] flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm sm:text-base font-black transition-all ${
                    activeTab === "WALLBOARD"
                      ? "bg-gradient-to-r from-cyan-500 to-blue-600 text-white shadow-lg shadow-cyan-500/25 ring-1 ring-cyan-300/60"
                      : "border border-slate-800 bg-slate-950 text-slate-300 hover:bg-slate-800"
                  }`}
                >
                  <span>📺 모니터링 시스템</span>
                  <span className="hidden md:inline rounded-md bg-black/25 px-2 py-0.5 text-[11px] font-bold">
                    대형 실린더뷰 · 공장 도면 · 전체화면
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (!isUnlocked) {
                      pendingPinActionRef.current = () => {
                        setActiveTab("MANIFOLD");
                      };
                      setPinModalTab("UNLOCK");
                      setPinModalOpen(true);
                      return;
                    }
                    if (activeTab === "WALLBOARD") setActiveTab("MANIFOLD");
                  }}
                  title={
                    isUnlocked
                      ? "관제(제어·시험) 시스템으로 전환"
                      : "관리자 PIN 잠금 해제 시 선택 가능합니다"
                  }
                  className={`min-h-[46px] flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm sm:text-base font-black transition-all ${
                    activeTab !== "WALLBOARD"
                      ? "bg-gradient-to-r from-amber-500 to-orange-600 text-slate-950 shadow-lg shadow-amber-500/25 ring-1 ring-amber-200/70"
                      : "border border-slate-800 bg-slate-950 text-slate-300 hover:bg-slate-800"
                  }`}
                >
                  <span>{isUnlocked ? "🎛️ 관제(제어·시험) 시스템" : "🔒 관제(제어·시험) 시스템"}</span>
                  <span className="hidden md:inline rounded-md bg-black/20 px-2 py-0.5 text-[11px] font-bold">
                    자동절체 제어 · 상세 그리드 · 기밀시험 · 이력
                  </span>
                </button>
              </div>

              {/* 관제(제어·시험) 시스템 선택 시에만 하위 4대 제어/시험 탭 노출 */}
              {activeTab !== "WALLBOARD" && (
                <div className="flex flex-wrap gap-2 border-t border-slate-800 pt-2">
                  {[
                    { id: "MANIFOLD", label: "🔀 A/B 자동절체 제어" },
                    { id: "GRID", label: "🟢 22실린더 상세 그리드" },
                    { id: "CONTROLLER", label: "🎛️ HW-2601A 컨트롤러 설정" },
                    { id: "LEAK_TEST", label: "🧪 기밀/누출 시험" },
                    { id: "HISTORY_REPORT", label: "⏪ 과거 이력 & 📄 PDF 보고서" },
                    { id: "PLC_DUMP", label: "📡 TX/RX 덤프 & 22워드" },
                    { id: "FIELD_GUIDE", label: "📖 현장 PLC 테스트 & S/W 다운로드" },
                  ].map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setActiveTab(t.id as MainTab)}
                      className={`min-h-[42px] flex-1 min-w-[150px] rounded-xl px-4 py-2 text-xs sm:text-sm font-extrabold transition-all ${
                        activeTab === t.id
                          ? "bg-amber-400 text-slate-950 shadow"
                          : "bg-slate-950 text-slate-300 hover:bg-slate-800"
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              )}
            </nav>

            {/* 3. 선택된 메인 탭 렌더링 */}
            {activeTab === "GRID" && (
              <ChannelGridTab
                channels={displayChannels}
                unit={unit}
                langMode={langMode}
                warnPressureEnabled={warnPressureEnabled}
                isUnlocked={isUnlocked}
                onSelectChannel={(ch) => setSelectedChannelId(ch.id)}
                onRequestPin={() => {
                  pendingPinActionRef.current = null;
                  setPinModalTab("UNLOCK");
                  setPinModalOpen(true);
                }}
                onToggleValve={handleToggleValve}
              />
            )}

            {activeTab === "MANIFOLD" && (
              <BankManifoldTab
                banks={banks}
                channels={channels}
                unit={unit}
                langMode={langMode}
                warnPressureEnabled={warnPressureEnabled}
                isUnlocked={isUnlocked}
                onRequestPin={() => setPinModalOpen(true)}
                onToggleValve={handleToggleValve}
                onToggleSupplySwitch={handleToggleSupplySwitch}
                onUpdateBank={(bankId, updates, detail) => {
                  setBanks((prev) =>
                    prev.map((b) => (b.id === bankId ? { ...b, ...updates } : b))
                  );
                  if (updates.switchPressureBar !== undefined) {
                    const targetBank = banks.find((b) => b.id === bankId);
                    if (targetBank) {
                      const nextDanger = Number(updates.switchPressureBar);
                      setChannels((prev) =>
                        prev.map((c) =>
                          c.id === targetBank.chA || c.id === targetBank.chB
                            ? { ...c, dangerBar: nextDanger }
                            : c
                        )
                      );
                      sendWsCommand("UPDATE_CHANNEL_CONFIG", {
                        id: targetBank.chA,
                        updates: { dangerBar: nextDanger },
                        detail: `${bankId} A실린더 교체압력 동기화 (${nextDanger} bar)`,
                      });
                      sendWsCommand("UPDATE_CHANNEL_CONFIG", {
                        id: targetBank.chB,
                        updates: { dangerBar: nextDanger },
                        detail: `${bankId} B실린더 교체압력 동기화 (${nextDanger} bar)`,
                      });
                    }
                  }
                  sendWsCommand("UPDATE_BANK_CONFIG", {
                    id: bankId,
                    updates,
                    detail,
                    actor: "ADMIN",
                  });
                  showToast(`✅ ${detail}`);
                }}
              />
            )}

            {activeTab === "CONTROLLER" && (
              <ControllerSettingsTab
                banks={banks}
                channels={channels}
                unit={unit}
                isUnlocked={isUnlocked}
                controllerConfigs={controllerConfigs}
                onChangeUnit={(u) => setUnit(u)}
                onRequestPin={() => setPinModalOpen(true)}
                onUpdateControllerConfig={(
                  bankId,
                  nextParams,
                  changedCode,
                  changedValue,
                  applyAllBanks
                ) => {
                  const targetBankIds = applyAllBanks
                    ? banks.map((b) => b.id)
                    : [bankId];

                  setControllerConfigs((prev) => {
                    const nextMap = { ...prev };
                    targetBankIds.forEach((id) => {
                      nextMap[id] = { ...(prev[id] || {}), [changedCode]: changedValue };
                      if (!applyAllBanks && id === bankId) {
                        nextMap[id] = nextParams;
                      }
                    });
                    try {
                      window.localStorage.setItem(
                        "acsc_controller_configs",
                        JSON.stringify(nextMap)
                      );
                    } catch {}
                    return nextMap;
                  });

                  // S-03~S-14 핵심 운전 파라미터를 앱의 채널 및 뱅크 상태에 즉시 반영
                  const targetBanks = banks.filter((b) =>
                    targetBankIds.includes(b.id)
                  );
                  targetBanks.forEach((tb) => {
                    if (changedCode === "S-03") {
                      const maxVal = Number(changedValue);
                      setChannels((prev) =>
                        prev.map((c) =>
                          c.id === tb.chA ? { ...c, maxBar: maxVal } : c
                        )
                      );
                      sendWsCommand("UPDATE_CHANNEL_CONFIG", {
                        id: tb.chA,
                        updates: { maxBar: maxVal },
                        detail: `[HW-2601A ${changedCode}] A 압력 최대값 변경 (${maxVal} bar)`,
                        actionType: "CONTROLLER_S03",
                      });
                    } else if (changedCode === "S-04") {
                      const maxVal = Number(changedValue);
                      setChannels((prev) =>
                        prev.map((c) =>
                          c.id === tb.chB ? { ...c, maxBar: maxVal } : c
                        )
                      );
                      sendWsCommand("UPDATE_CHANNEL_CONFIG", {
                        id: tb.chB,
                        updates: { maxBar: maxVal },
                        detail: `[HW-2601A ${changedCode}] B 압력 최대값 변경 (${maxVal} bar)`,
                        actionType: "CONTROLLER_S04",
                      });
                    } else if (changedCode === "S-05") {
                      const chgVal = Number(changedValue);
                      setChannels((prev) =>
                        prev.map((c) =>
                          c.id === tb.chA ? { ...c, dangerBar: chgVal } : c
                        )
                      );
                      setBanks((prev) =>
                        prev.map((b) =>
                          b.id === tb.id ? { ...b, switchPressureBar: chgVal } : b
                        )
                      );
                      sendWsCommand("UPDATE_CHANNEL_CONFIG", {
                        id: tb.chA,
                        updates: { dangerBar: chgVal },
                        detail: `[HW-2601A ${changedCode}] A 교체 압력값 변경 (${chgVal} bar)`,
                        actionType: "CONTROLLER_S05",
                      });
                    } else if (changedCode === "S-06") {
                      const chgVal = Number(changedValue);
                      setChannels((prev) =>
                        prev.map((c) =>
                          c.id === tb.chB ? { ...c, dangerBar: chgVal } : c
                        )
                      );
                      sendWsCommand("UPDATE_CHANNEL_CONFIG", {
                        id: tb.chB,
                        updates: { dangerBar: chgVal },
                        detail: `[HW-2601A ${changedCode}] B 교체 압력값 변경 (${chgVal} bar)`,
                        actionType: "CONTROLLER_S06",
                      });
                    } else if (changedCode === "S-07") {
                      const rdyVal = Number(changedValue);
                      setBanks((prev) =>
                        prev.map((b) =>
                          b.id === tb.id ? { ...b, hysteresisBar: rdyVal } : b
                        )
                      );
                      sendWsCommand("UPDATE_BANK_CONFIG", {
                        id: tb.id,
                        updates: { hysteresisBar: rdyVal },
                        detail: `[HW-2601A ${changedCode}] Ready 압력값 변경 (${rdyVal} bar)`,
                      });
                    } else if (changedCode === "S-11") {
                      const modeVal = Number(changedValue) as 0 | 1 | 2 | 3;
                      setBanks((prev) =>
                        prev.map((b) =>
                          b.id === tb.id ? { ...b, mode: modeVal } : b
                        )
                      );
                      sendWsCommand("UPDATE_BANK_CONFIG", {
                        id: tb.id,
                        updates: { mode: modeVal },
                        detail: `[HW-2601A ${changedCode}] 체인지오버 모드 변경 (${modeVal})`,
                      });
                    } else if (changedCode === "S-13" || changedCode === "S-14") {
                      const secVal = Number(changedValue);
                      setBanks((prev) =>
                        prev.map((b) =>
                          b.id === tb.id ? { ...b, runTimeSec: secVal } : b
                        )
                      );
                      sendWsCommand("UPDATE_BANK_CONFIG", {
                        id: tb.id,
                        updates: { runTimeSec: secVal },
                        detail: `[HW-2601A ${changedCode}] 밸브 동작 시간 변경 (${secVal}초)`,
                      });
                    }
                  });

                  sendWsCommand("UPDATE_CONTROLLER_CONFIG", {
                    bankIds: targetBankIds,
                    changedCode,
                    changedValue,
                    params: nextParams,
                    detail: `${
                      applyAllBanks ? "전체 11뱅크" : bankId
                    } HW-2601A [${changedCode}] 설정 변경 → ${changedValue}`,
                  });

                  showToast(
                    `🎛️ ${
                      applyAllBanks ? "전체 11뱅크" : bankId
                    } [${changedCode}] 설정이 ${changedValue}(으)로 적용되었습니다.`
                  );
                }}
              />
            )}

            {activeTab === "LEAK_TEST" && (
              <LeakTestTab
                channels={channels}
                leakLogs={leakLogs}
                onSaveLeakTest={(record) => {
                  sendWsCommand("SAVE_LEAK_TEST", record);
                  showToast(
                    `📜 CH-${String(record.channelId).padStart(
                      2,
                      "0"
                    )} 기밀 시험 성적서(${record.result}) 영구 저장 완료`
                  );
                  setTimeout(fetchAllLogs, 500);
                }}
              />
            )}

            {activeTab === "WALLBOARD" && (
              <WallboardView
                channels={displayChannels}
                banks={banks}
                onCabinetQuickUpdate={handleCabinetQuickUpdate}
                unit={unit}
                onChangeUnit={setUnit}
                langMode={langMode}
                warnPressureEnabled={warnPressureEnabled}
                depletionAlarmMode={depletionAlarmMode}
                diagnostics={diagnostics}
                isStandaloneWallboard={false}
                isUnlocked={isUnlocked}
                floorplanBg={floorplanBg}
                virtualDataEnabled={virtualDataEnabled}
                onToggleVirtualData={
                  showHeaderVirtualToggle ? handleToggleVirtualData : undefined
                }
                onSyncFloorplan={(payload) => {
                  if (payload.floorplan_bg !== undefined) {
                    setFloorplanBg(payload.floorplan_bg);
                  }
                  if (payload.channel_configs) {
                    setChannels(payload.channel_configs);
                  }
                  sendWsCommand("UPDATE_FLOORPLAN", payload);
                }}
                onSelectChannel={(ch) => setSelectedChannelId(ch.id)}
                onRequestPin={() => {
                  pendingPinActionRef.current = null;
                  setPinModalTab("UNLOCK");
                  setPinModalOpen(true);
                }}
                onRequestPinForBasicView={(onSuccess) => {
                  pendingPinActionRef.current = onSuccess;
                  setPinModalTab("UNLOCK");
                  setPinModalOpen(true);
                }}
                onToggleValve={handleToggleValve}
              />
            )}

            {activeTab === "HISTORY_REPORT" && (
              <HistoryReportTab
                channels={channels}
                historyLogs={historyLogs}
                monthlySummary={monthlySummary}
                leakLogs={leakLogs}
                onRefreshHistory={fetchAllLogs}
              />
            )}

            {activeTab === "PLC_DUMP" && (
              <PlcDumpTab
                channels={channels}
                wsConnected={wsConnected}
                virtualDataEnabled={virtualDataEnabled}
                onToggleVirtualData={handleToggleVirtualData}
              />
            )}

            {activeTab === "FIELD_GUIDE" && (
              <section className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/90 p-4 sm:p-5">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
                  <div>
                    <h2 className="text-base sm:text-lg font-extrabold text-cyan-300">
                      📖 현장 PLC 테스트 가이드 &amp; S/W 원클릭 다운로드
                    </h2>
                    <p className="mt-1 text-xs text-slate-400">
                      미니PC·노트북 현장 시운전 매뉴얼, 1분 XGT 통신 테스터 가이드, 전체 S/W ZIP 패키지를 바로 열거나 내려받을 수 있습니다.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <a
                      href="/controller-manual.html"
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex min-h-[38px] items-center rounded-xl bg-amber-400 px-3.5 py-2 text-xs font-extrabold text-slate-950 hover:bg-amber-300 transition-all"
                    >
                      🎛️ HW-2601A 컨트롤러 &amp; 앱 사용자 설명서
                    </a>
                    <a
                      href="https://github.com/ic4u2u/22ch-PLC/archive/refs/heads/main.zip"
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex min-h-[38px] items-center rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-extrabold text-slate-950 hover:bg-emerald-400 transition-all"
                    >
                      📦 전체 S/W (ZIP) 다운로드
                    </a>
                    <a
                      href="/field-test-guide.html"
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex min-h-[38px] items-center rounded-xl border border-cyan-500/50 bg-cyan-500/15 px-3.5 py-2 text-xs font-extrabold text-cyan-200 hover:bg-cyan-500/25 transition-all"
                    >
                      📄 통합 테스트 가이드 새 창
                    </a>
                    <a
                      href="/minipc-field-guide.html"
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex min-h-[38px] items-center rounded-xl border border-amber-500/50 bg-amber-500/15 px-3.5 py-2 text-xs font-extrabold text-amber-200 hover:bg-amber-500/25 transition-all"
                    >
                      🖥️ 미니PC 현장 완벽가이드
                    </a>
                    <a
                      href="/xgt-laptop-guide.html"
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex min-h-[38px] items-center rounded-xl border border-purple-500/50 bg-purple-500/15 px-3.5 py-2 text-xs font-extrabold text-purple-200 hover:bg-purple-500/25 transition-all"
                    >
                      💻 노트북 XGT 초간단 가이드
                    </a>
                  </div>
                </div>

                <div className="overflow-hidden rounded-xl border border-slate-800 bg-white">
                  <iframe
                    src="/field-test-guide.html"
                    title="현장 PLC 테스트 완벽 가이드"
                    className="h-[720px] w-full border-0"
                  />
                </div>
              </section>
            )}

            {/* 4. 하단 3대 이력 테이블 & 엑셀(CSV, UTF-8 BOM) 원클릭 다운로드 */}
            <BottomLogsSection
              alerts={alerts}
              replacements={replacements}
              monthlySummary={monthlySummary}
              auditLogs={auditLogs}
              onRefreshAllLogs={fetchAllLogs}
            />
          </main>
        </>
      )}

      {/* 모달 1: [📡 통신진단 & 하드웨어 가이드] (2 LAN, HDMI+DP, XBL-EMTA LED 진단표) */}
      <HardwareGuideModal
        open={hardwareModalOpen}
        onClose={() => setHardwareModalOpen(false)}
        diagnostics={diagnostics}
      />

      {/* 모달 2: 서버 검증 기반 관리자 PIN 인증 및 비밀번호 변경 */}
      <PinAuthModal
        open={pinModalOpen}
        initialTab={pinModalTab}
        wsConnected={wsConnected}
        isDefaultPin={isDefaultPin}
        onClose={() => {
          pendingPinActionRef.current = null;
          setPinModalOpen(false);
        }}
        onSuccessUnlock={({ token, expiresInSec, isDefaultPin: defFlag }) => {
          authTokenRef.current = token;
          setIsDefaultPin(defFlag);
          setIsUnlocked(true);
          setUnlockRemainSec(expiresInSec);
          setTimeout(fetchAllLogs, 300);
          if (pendingPinActionRef.current) {
            const cb = pendingPinActionRef.current;
            pendingPinActionRef.current = null;
            cb();
          }
          showToast("🔓 서버 관리자 인증 완료! 5분(300초) 동안 보안 세션이 활성화됩니다.");
        }}
        onPinChanged={({ token, expiresInSec, isDefaultPin: defFlag }) => {
          authTokenRef.current = token;
          setIsDefaultPin(defFlag);
          setIsUnlocked(true);
          setUnlockRemainSec(expiresInSec);
          setTimeout(fetchAllLogs, 300);
          showToast("🔑 새 관리자 PIN 번호가 단방향 암호화 저장되었습니다!");
        }}
      />

      {/* 모달 3: 모바일 접속 주소 & FA 표준값 저장(16번)/복원(17번) */}
      <MobileAndFaModal
        mode={mobileOrFaModal}
        onClose={() => setMobileOrFaModal(null)}
        diagnostics={diagnostics}
        isUnlocked={isUnlocked}
        faSavedAt={faSavedAt}
        onSaveFaPreset={() => {
          sendWsCommand("SAVE_FA_PRESET", {});
          showToast("💾 16) 현재 운전 및 채널 설정을 FA 표준값으로 저장했습니다.");
        }}
        onRestoreFaPreset={() => {
          try {
            window.localStorage.removeItem("acsc_channel_overrides");
          } catch {}
          sendWsCommand("RESTORE_FA_PRESET", {});
          showToast(
            "♻️ 17) 영점 보정값(calibrationOffset)은 보존하고 운전 설정만 FA 표준값으로 복원했습니다."
          );
        }}
      />

      {/* 모달 4: 채널 SVG 1분 트렌드 차트 & ±0.1bar / 2차 확인 0점 설정 */}
      <ChannelDetailModal
        channel={selectedChannel}
        bank={selectedBank}
        trendHistory={
          selectedChannel ? trendMapRef.current[selectedChannel.id] || [] : []
        }
        unit={unit}
        depletionAlarmMode={depletionAlarmMode}
        bankChannels={selectedBankChannels}
        onClose={() => setSelectedChannelId(null)}
        onUpdateBank={(bankId, updates, detail) => {
          setBanks((prev) =>
            prev.map((b) => (b.id === bankId ? { ...b, ...updates } : b))
          );
          sendWsCommand("UPDATE_BANK_CONFIG", {
            id: bankId,
            updates,
            detail,
            actor: "ADMIN",
          });
          showToast(`✅ ${detail}`);
        }}
        onUpdateChannel={(id, updates, detail, actionType, applyToBank) => {
          const persistChannelOverrides = (ids: number[]) => {
            // 실시간 측정값(rawBar/status 등)은 저장하지 않고 설정 필드만 누적 저장합니다.
            const settingUpdates = pickChannelSettings(updates);
            if (Object.keys(settingUpdates).length === 0) return;
            try {
              const map = readChannelOverrides();
              ids.forEach((chId) => {
                map[String(chId)] = { ...(map[String(chId)] || {}), ...settingUpdates };
              });
              window.localStorage.setItem("acsc_channel_overrides", JSON.stringify(map));
            } catch {}
          };

          const targetCh = channels.find((c) => c.id === id);
          if (applyToBank && targetCh) {
            const bankId = targetCh.bankId;
            const bankChIds = channels
              .filter((c) => c.bankId === bankId)
              .map((c) => c.id);
            persistChannelOverrides(bankChIds);
            setChannels((prev) =>
              prev.map((c) => (c.bankId === bankId ? { ...c, ...updates } : c))
            );
            const bankTarget = banks.find((b) => b.id === bankId);
            if (bankTarget) {
              const bankUpdates: Partial<BankConfig> = {};
              if (updates.dangerBar !== undefined) bankUpdates.switchPressureBar = updates.dangerBar;
              if (updates.warnBar !== undefined) bankUpdates.warnPressureBar = updates.warnBar;
              if (Object.keys(bankUpdates).length > 0) {
                setBanks((prev) =>
                  prev.map((b) => (b.id === bankId ? { ...b, ...bankUpdates } : b))
                );
                sendWsCommand("UPDATE_BANK_CONFIG", {
                  id: bankId,
                  updates: bankUpdates,
                  detail: `[뱅크 일괄 적용] ${detail}`,
                  actor: "ADMIN",
                });
              }
              [bankTarget.chA, bankTarget.chB].forEach((chId) => {
                sendWsCommand("UPDATE_CHANNEL_CONFIG", {
                  id: chId,
                  updates,
                  detail: `[뱅크 일괄 적용] ${detail}`,
                  actionType,
                  actor: "ADMIN",
                });
              });
            }
            showToast(`🎯 ${bankId} (A/B 모두) ${detail}`);
            return;
          }

          persistChannelOverrides([id]);
          setChannels((prev) =>
            prev.map((c) => (c.id === id ? { ...c, ...updates } : c))
          );
          sendWsCommand("UPDATE_CHANNEL_CONFIG", {
            id,
            updates,
            detail,
            actionType,
            actor: "ADMIN",
          });
          showToast(`🎯 CH-${String(id).padStart(2, "0")} ${detail}`);
        }}
      />
    </div>
  );
}
