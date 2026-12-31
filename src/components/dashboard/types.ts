/**
 * 파일명: src/components/dashboard/types.ts
 * 역할: [특수가스 스마트 관제 시스템] 11뱅크 · 22실린더(CH-01~22) 공통 타입 정의,
 *       표준 용어 포맷터(BANK-01~11, A/B실린더, CH-01~22, GC-01~05, ACM-01~06),
 *       Qwen3-TTS 기반 인간형 한국어 음성 안내 & 소프트 차임벨, CSV 유틸리티
 */

export type PressureUnit = 0 | 1 | 2 | 3; // 0: PSI, 1: Bar(기본), 2: MPa, 3: %
export type LanguageMode = "KO" | "EN";
export type BubbleSpeedMode = "NORMAL" | "SLOW";
export type DepletionAlarmMode = "STANDALONE" | "PLC_LINKED"; // 단독(7/5bar 이하) | PLC연동(PLC 소진비트 OR 실측 7/5bar 이하 — 페일세이프)
export type CylinderOperationStatus = "NORMAL" | "MAINTENANCE" | "UNUSED"; // 정상운영 | 점검중 | 사용안함
export type CabinetStartMode = "A" | "B" | "AUTO_FIND"; // 시작 뱅크: A 공급중 | B 공급중 | 찾는 중 (단독 모드 전체 11개 뱅크 · PLC연동 하단 5개 외부 캐비닛)

/**
 * 하단 5개 외부 캐비닛(6~10번 뱅크) 시작 뱅크 선택 버튼 표기
 */
export function getCabinetStartModeLabel(mode: CabinetStartMode): string {
  if (mode === "B") return "B 공급중";
  if (mode === "AUTO_FIND") return "찾는 중";
  return "A 공급중";
}

/**
 * 뱅크 설정에 저장된 시작 뱅크 값을 정규화합니다.
 *  · cabinetStartMode가 없으면(구 버전 DB) 현재 공급 측(activeSide)을 그대로 사용해 기존 동작을 보존합니다.
 */
export function resolveCabinetStartMode(bank: {
  cabinetStartMode?: CabinetStartMode;
  activeSide?: "A" | "B";
}): CabinetStartMode {
  const mode = bank.cabinetStartMode;
  if (mode === "A" || mode === "B" || mode === "AUTO_FIND") return mode;
  return bank.activeSide === "B" ? "B" : "A";
}

/**
 * 실린더 운영 상태 한글 표기 (팝업 선택 버튼 및 메인 창 상태 표시 공통)
 */
export function getOperationStatusLabel(status: CylinderOperationStatus): string {
  if (status === "MAINTENANCE") return "점검중";
  if (status === "UNUSED") return "미사용";
  return "정상운영";
}

/**
 * 팝업 선택 버튼용 표기 (사용안함) — 메인 창에는 "미사용"으로 표시됩니다.
 */
export function getOperationStatusOptionLabel(status: CylinderOperationStatus): string {
  if (status === "MAINTENANCE") return "점검중";
  if (status === "UNUSED") return "사용안함";
  return "정상운영";
}

// 상용 버전 정식 출시 전까지 화면 상단에 표시할 최신 버전 및 업데이트 일시 스탬프
// SSR과 클라이언트 번들 간 텍스트 불일치(React #418)를 막기 위해 고정 상수로 관리합니다.
const BUILD_DATE_STAMP = process.env.NEXT_PUBLIC_BUILD_STAMP || "2026-12-31 10:45";

export const APP_UPDATE_STAMP =
  `v2.31 · 업데이트: ${BUILD_DATE_STAMP} (과충전/센서한계 카드 배경 구분 — 과충전은 어두운 배경·빨간 테두리만, 센서한계만 전체 빨간 배경 · 공급압력 숫자 강조 정리)`;

export type FacilityZone = "CABINET" | "AUTO_CHANGE";

/**
 * 표준 PLC 계측 채널 번호 포맷터 (항상 대문자 CH- + 두 자리 숫자: CH-01 ~ CH-22)
 */
export function formatChannelCode(channelId: number): string {
  return `CH-${String(channelId).padStart(2, "0")}`;
}

/**
 * 표준 한글 뱅크 명칭 포맷터 (1번 뱅크 ~ 11번 뱅크)
 */
export function formatBankCode(bankNumber: number): string {
  return `${bankNumber}번 뱅크`;
}

/**
 * 표준 실린더 + 채널 통합 표기 포맷터 (줄바꿈 방지 한 줄용)
 */
export function formatCylinderLabel(
  side: "A" | "B",
  channelId: number,
  short = false
): string {
  const chCode = formatChannelCode(channelId);
  return short ? `${side}실린더 · ${chCode}` : `${side}실린더 [${chCode}]`;
}

export interface ChannelData {
  id: number;
  bankId: string;
  side: "A" | "B";
  name: string;
  gasName: string;
  gasEngName?: string;
  gasCode: string;
  color: string;
  maxBar: number;
  /** 뱅크별 압력센서 측정 상한(bar) — 상부 1~5번 뱅크 160.0 / 하부 6~11번 뱅크 206.7 (v2.30) */
  sensorMaxBar?: number;
  warnBar: number;
  dangerBar: number;
  calibrationOffset: number;
  pinX: number;
  pinY: number;
  rawBar: number;
  pressureBar: number;
  valveState: number; // 0: OPEN, 1: SHUTOFF
  status: "NORMAL" | "WARN" | "DANGER" | "SHUTOFF" | "SENSOR_FAULT";
  faultReason: string | null;
  dropRateBarPerSec: number;
  remainingText: string;
  remainingMinutesTotal: number;
  isExternalCabinet?: boolean;
  plcEmptyAlarm?: boolean;
  depletionAlarmMode?: DepletionAlarmMode;
  operationStatus?: CylinderOperationStatus; // 정상운영/점검중/사용안함 — 단독 모드 전체 + 하단 5개 외부 캐비닛(isExternalCabinet)은 PLC연동에서도 적용
  isUnwiredSensor?: boolean;
  supplySwitchOn?: boolean;
  // 모의 PLC 수신 차단(가상데이터 OFF) 등으로 실측 압력값이 없는 상태 → 화면에 "--.-"로 표시
  pressureUnavailable?: boolean;
}

/**
 * 실린더 운영 상태(점검중·사용안함)를 반환
 * - 단독 모드: 모든 뱅크에서 운영상태를 적용합니다.
 * - PLC 연동 모드: 하단 5개 외부 캐비닛(isExternalCabinet, 6~10번 뱅크)은 단독 모드와 동일하게 운영상태를 적용하고,
 *   그 외 뱅크(1~5·11번)는 기존과 같이 운영상태를 적용하지 않으므로 항상 "NORMAL"로 취급합니다.
 */
export function getCylinderOperationStatus(
  ch: Pick<ChannelData, "operationStatus" | "isExternalCabinet">,
  mode: DepletionAlarmMode = "STANDALONE"
): CylinderOperationStatus {
  if (mode !== "STANDALONE" && !ch.isExternalCabinet) return "NORMAL";
  const status = ch.operationStatus;
  return status === "MAINTENANCE" || status === "UNUSED" ? status : "NORMAL";
}

/**
 * 점검중·사용안함 실린더는 소진/교체필요 알람 판정과 공급/대기 전환에서 제외
 */
export function isCylinderInService(
  ch: Pick<ChannelData, "operationStatus" | "isExternalCabinet">,
  mode: DepletionAlarmMode = "STANDALONE"
): boolean {
  return getCylinderOperationStatus(ch, mode) === "NORMAL";
}

/**
 * 소진경보(교체필요) 판정 공통 헬퍼 (v2.27 페일세이프)
 * - 두 모드 공통: 점검중·사용안함 실린더(단독 모드)와 센서 미연결(음수 raw, isUnwiredSensor),
 *   실측 미수신(pressureUnavailable)은 소진 판정에서 제외
 * - STANDALONE(단독): 실측 압력이 교체압력(7bar, 아세틸렌 5bar) 이하이면 소진
 * - PLC_LINKED(PLC 연동): PLC 소진경보 비트(M0000~M003D) OR 실측 압력이 교체압력 이하이면 소진
 *     → PLC 비트가 꺼져 있어도(미설정·매핑 누락·가상 PLC) 0.0 bar·저압 실린더를 '정상'으로 오표시하지 않습니다.
 */
export function isChannelDepleted(
  ch: Pick<
    ChannelData,
    | "pressureBar"
    | "dangerBar"
    | "plcEmptyAlarm"
    | "operationStatus"
    | "isExternalCabinet"
    | "isUnwiredSensor"
    | "pressureUnavailable"
  >,
  mode: DepletionAlarmMode = "STANDALONE"
): boolean {
  if (ch.isUnwiredSensor) return false;
  if (ch.pressureUnavailable) return false;
  // 점검중·사용안함 실린더는 소진/교체필요 판정에서 제외
  //  · 단독 모드: 모든 뱅크 / PLC연동: 하단 5개 외부 캐비닛(isExternalCabinet)만 적용
  if (!isCylinderInService(ch, mode)) {
    return false;
  }
  if (mode === "PLC_LINKED") {
    return Boolean(ch.plcEmptyAlarm) || ch.pressureBar <= (ch.dangerBar || 7);
  }
  return ch.pressureBar <= (ch.dangerBar || 7);
}

/**
 * 화면 상태 표시용 실린더 톤(색·표시 계열)
 *  - SUPPLY      : PLC연동 모드, 밸브 OPEN(공급중)
 *  - STANDBY     : PLC연동 모드, 밸브 CLOSE(예비대기)
 *  - NORMAL      : 단독 모드, 압력 정상
 *  - WARN        : 예고(주의)압력 이하 — 압력 기준
 *  - REPLACE     : 소진(교체필요) — 단독은 압력 임계 이하, PLC연동은 PLC 소진경보 비트 OR 압력 임계 이하
 *  - MAINTENANCE : 사용자가 지정한 '점검중'
 *  - UNUSED      : 사용자가 지정한 '사용안함(미사용)'
 *  - WAITING     : 실측 압력 미수신(가상데이터 OFF · 모의 PLC 차단 · PLC 미연결)
 *  - UNWIRED     : 센서 미연결(4~20mA 루프 음수 raw, 현장 미결선 뱅크) — 모드와 무관하게 동일 표시
 *  - FAULT       : 압력센서 이상
 */
export type CylinderDisplayTone =
  | "SUPPLY"
  | "STANDBY"
  | "NORMAL"
  | "WARN"
  | "REPLACE"
  | "MAINTENANCE"
  | "UNUSED"
  | "WAITING"
  | "UNWIRED"
  | "FAULT";

export interface CylinderDisplayState {
  /** 화면에 그대로 쓰는 상태 문구 */
  label: string;
  tone: CylinderDisplayTone;
  /** 밸브 OPEN(공급중) — 두 모드 모두 실제 공급 실린더를 표시한다(점검중·미사용·미연결·실측대기·센서이상은 false) */
  isOpen: boolean;
  /** 소진(교체필요) 판정 */
  depleted: boolean;
  /** 정상운영 대상인가(점검중·사용안함 아님) */
  inService: boolean;
  /** 실측 압력 미수신 */
  unavailable: boolean;
}

/**
 * 모드별 실린더 화면 표시 상태 계산 (간편 모니터링 · 3D 뷰 · 전광판 카드 공통)
 *
 *  · 공통 원칙 (v2.26): '소진경보 [단독]'과 '[PLC 연동]'은 소진(교체필요) 판정 소스의 차이일 뿐,
 *    가스 공급·대기(valveState)와 뽀글이(기포)·배관 유체 흐름·공급압력은 두 모드 모두 동일하게 유지합니다.
 *      → 밸브 OPEN(0) 실린더는 어느 모드에서든 '공급중'(isOpen=true), CLOSE(1)는 '대기중'.
 *  · 단독(STANDALONE) 모드: 소진(교체필요) 판정만 압력 임계치(7bar/아세틸렌 5bar)와
 *      사용자가 지정한 운영상태(정상운영/점검중/사용안함)로 결정합니다(PLC 소진경보 비트는 무시).
 *  · PLC연동(PLC_LINKED) 모드: 소진 판정은 PLC 소진경보 비트(M0000~M003D) OR 실측 압력이 교체압력 이하
 *    (페일세이프, v2.27)입니다. PLC 비트가 꺼져 있어도 0.0 bar·저압 실린더를 '정상'으로 숨기지 않습니다.
 *  · 센서 미연결(isUnwiredSensor, 음수 raw)은 두 모드 모두 '미연결'로 표시하고 소진·공급 판정에서 제외합니다.
 */
export function getCylinderDisplayState(
  ch: Pick<
    ChannelData,
    | "valveState"
    | "status"
    | "pressureBar"
    | "dangerBar"
    | "warnBar"
    | "plcEmptyAlarm"
    | "operationStatus"
    | "isExternalCabinet"
    | "pressureUnavailable"
    | "isUnwiredSensor"
  >,
  mode: DepletionAlarmMode = "STANDALONE",
  options: { unavailable?: boolean } = {}
): CylinderDisplayState {
  const unavailable = Boolean(options.unavailable || ch.pressureUnavailable);
  const op = getCylinderOperationStatus(ch, mode);
  const inService = op === "NORMAL";
  const unwired = inService && !unavailable && Boolean(ch.isUnwiredSensor);
  // 점검중·사용안함·실측대기·미연결 실린더는 소진 판정 대상에서 제외
  const depleted = inService && !unavailable && !unwired && isChannelDepleted(ch, mode);
  const base = { depleted, inService, unavailable };

  // 1) 사용자가 지정한 운영상태가 최우선 (실측 미수신 중에도 유지)
  if (op === "UNUSED") {
    return { ...base, depleted: false, label: "미사용", tone: "UNUSED", isOpen: false };
  }
  if (op === "MAINTENANCE") {
    return { ...base, depleted: false, label: "점검중", tone: "MAINTENANCE", isOpen: false };
  }
  // 2) 실측 압력 미수신 → 실측대기
  if (unavailable) {
    return { ...base, label: "실측대기", tone: "WAITING", isOpen: false };
  }
  // 3) 센서 미연결(음수 raw, 4~20mA 루프 개방) → 모드 무관하게 '미연결'
  if (unwired) {
    return { ...base, depleted: false, label: "미연결", tone: "UNWIRED", isOpen: false };
  }
  // 4) 압력센서 이상
  if (ch.status === "SENSOR_FAULT") {
    return { ...base, label: "점검", tone: "FAULT", isOpen: false };
  }

  // 5) 공급/대기 — 두 모드 공통으로 실제 밸브 상태를 그대로 표시 (뽀글이·유체 흐름·공급압력 유지)
  const isOpen = ch.valveState === 0;
  if (isOpen) {
    return {
      ...base,
      label: "공급중",
      tone: depleted || ch.status === "DANGER" ? "REPLACE" : ch.status === "WARN" ? "WARN" : "SUPPLY",
      isOpen: true,
    };
  }
  if (depleted) {
    return { ...base, label: "교체필요", tone: "REPLACE", isOpen: false };
  }
  return { ...base, label: "대기중", tone: "STANDBY", isOpen: false };
}

/**
 * 상단 '공급압력'에 표시할 현재 공급(밸브 OPEN) 실린더를 고른다 — 두 모드 공통(같은 값 → 모드 토글 시 점프 없음).
 *  1) 공급중(isOpen)이며 운영·실측 가능한 실린더 우선 (둘 다 열려 있으면 A 우선 — 기존 동작 유지)
 *  2) 공급중인 실린더가 없을 때만 안전 폴백: 사용 가능한 대기 실린더(A → B), 둘 다 불가하면 A
 */
export function pickActiveSupplyChannel<
  T extends Pick<
    ChannelData,
    | "valveState"
    | "status"
    | "pressureBar"
    | "dangerBar"
    | "warnBar"
    | "plcEmptyAlarm"
    | "operationStatus"
    | "isExternalCabinet"
    | "pressureUnavailable"
    | "isUnwiredSensor"
  >
>(
  chA: T,
  chB: T,
  mode: DepletionAlarmMode = "STANDALONE",
  options: { aUnavailable?: boolean; bUnavailable?: boolean } = {}
): {
  channel: T;
  side: "A" | "B";
  /** 실제 공급중(밸브 OPEN) 실린더인지 — false면 폴백 */
  isSupply: boolean;
  /** 공급중 실린더가 없어 사용 가능한 대기 실린더로 폴백했는지 */
  isFallback: boolean;
  displayA: CylinderDisplayState;
  displayB: CylinderDisplayState;
} {
  const displayA = getCylinderDisplayState(chA, mode, { unavailable: options.aUnavailable });
  const displayB = getCylinderDisplayState(chB, mode, { unavailable: options.bUnavailable });
  const aSupply = displayA.isOpen && displayA.inService && !displayA.unavailable;
  const bSupply = displayB.isOpen && displayB.inService && !displayB.unavailable;
  if (aSupply) {
    return { channel: chA, side: "A", isSupply: true, isFallback: false, displayA, displayB };
  }
  if (bSupply) {
    return { channel: chB, side: "B", isSupply: true, isFallback: false, displayA, displayB };
  }
  const aUsable = displayA.inService && !displayA.unavailable;
  const bUsable = displayB.inService && !displayB.unavailable;
  if (bUsable && !aUsable) {
    return { channel: chB, side: "B", isSupply: false, isFallback: true, displayA, displayB };
  }
  return { channel: chA, side: "A", isSupply: false, isFallback: true, displayA, displayB };
}

export interface BankConfig {
  id: string;
  bankNumber: number;
  gasName: string;
  gasEngName?: string;
  gasCode: string;
  chA: number;
  chB: number;
  activeSide: "A" | "B";
  mode: 0 | 1 | 2 | 3; // 0: Auto, 1: Smart AI, 2: Dual, 3: Moni
  switchPressureBar: number;
  hysteresisBar: number;
  warnPressureBar: number;
  runTimeSec: number; // 4.0 ~ 6.0s
  mxFixedSec: number; // Auto 모드 고정 지연시간
  computedAiN: number; // Smart AI 산출 지연시간
  outputVoltage: number; // 12.0 ~ 15.0V
  standbyEmptyWarn?: boolean;
  standbyReady?: boolean;
  switchingRemainingSec?: number | null;
  isExternalCabinet?: boolean;
  supplySwitchOn?: boolean;
  plcSupplySwitchAddr?: string | null;
  /** 시작 뱅크 선택: A 공급중 | B 공급중 | 찾는 중 (단독 모드 전체 11개 뱅크 · PLC연동 하단 5개 외부 캐비닛) */
  cabinetStartMode?: CabinetStartMode;
}

/**
 * 한/영 전환 모드에 따라 표준 가스 표시명 반환
 */
export function getDisplayGasName(
  item: { gasName: string; gasEngName?: string; gasCode?: string },
  lang: LanguageMode = "KO"
): string {
  if (lang === "EN") {
    return item.gasEngName || item.gasCode || item.gasName;
  }
  return item.gasName;
}

/**
 * 한/영 전환 모드에 따라 공통 UI 상태/배지 텍스트 반환
 */
export function getUiText(lang: LanguageMode = "KO") {
  if (lang === "EN") {
    return {
      supplying: "SUPPLY",
      standby: "STANDBY",
      curPressure: "PV",
      switchPressure: "SWITCH",
      warnPressure: "WARN",
      normalSupply: "✅ NORMAL",
      warnLow: "⚠️ LOW WARN",
      dangerLow: "🚨 SWITCHING",
      sensorFault: "⚡ FAULT",
      readyReplace: "🟢 REPLACE",
      airtightOk: "🛡️ STANDBY",
      emptyStandbyWarn: "⚠️ STANDBY EMPTY",
      standbyReady: "✅ STANDBY OK",
      manifoldNormal: "🔄 MANIFOLD OK",
      processSupply: "PROCESS",
    };
  }
  return {
    supplying: "공급중",
    standby: "예비대기",
    curPressure: "현재압력",
    switchPressure: "절체압력",
    warnPressure: "예고압력",
    normalSupply: "✅ 정상공급",
    warnLow: "⚠️ 교체주의",
    dangerLow: "🚨 위험저압",
    sensorFault: "⚡ 센서점검",
    readyReplace: "🟢 교체가능",
    airtightOk: "🛡️ 기밀정상",
    emptyStandbyWarn: "⚠️ 예비 실린더 교체요망",
    standbyReady: "✅ 예비대기 완료",
    manifoldNormal: "🔄 매니폴드 정상",
    processSupply: "공정공급",
  };
}

export interface TowerLampState {
  connected: boolean;
  portPath: string;
  mode: "NORMAL" | "WARNING" | "CRITICAL" | "TEST";
  red: "OFF" | "ON" | "BLINK";
  yellow: "OFF" | "ON" | "BLINK";
  green: "OFF" | "ON" | "BLINK";
  buzzer: "OFF" | "ON";
  buzzerMuted: boolean;
  testing: boolean;
  updatedAt?: string;
}

export interface DiagnosticsData {
  serverTime: string;
  lanInterfaces: { interface: string; address: string; netmask: string }[];
  primaryLanIp: string;
  plcConnected: boolean;
  plcRxActive?: boolean;
  isMockPlc?: boolean;
  virtualDataEnabled?: boolean;
  mockPlcBlocked?: boolean;
  protocol: string;
  plcIp: string;
  plcPort: number;
  latencyMs: number;
  lastPollAt: string | null;
  lastRxAt?: string | null;
  rxPacketCount?: number;
  lastError: string | null;
  dbSizeBytes: number;
  dbSizeKB: number;
  dbSizeMB: number;
}

export interface AlertItem {
  id: string;
  timestamp: string;
  level: "DANGER" | "WARN" | "INFO" | "FAULT";
  code: string;
  bankId?: string;
  channelId?: number;
  message: string;
}

export interface AuditLogItem {
  id: number;
  timestamp: string;
  actor: string;
  action_type: string;
  target: string;
  detail: string;
}

export interface ReplacementLogItem {
  id: number;
  timestamp: string;
  year_month: string;
  channel_id: number;
  gas_name: string;
  prev_pressure: number;
  new_pressure: number;
  delta_pressure: number;
}

export interface MonthlySummaryItem {
  year_month: string;
  gas_name: string;
  replace_count: number;
  total_consumed_bar: number;
}

export interface LeakTestLogItem {
  id?: number;
  timestamp: string;
  channel_id: number;
  gas_name: string;
  duration_sec: number;
  start_pressure: number;
  end_pressure: number;
  delta_pressure: number;
  threshold_bar: number;
  result: "PASS" | "FAIL";
  inspector: string;
}

export interface HistoryLogItem {
  id: number;
  timestamp: string;
  pressures_json: string;
  valves_json: string;
}

/**
 * 뱅크 번호(1~11)로 [가스캐비닛 1~5호] vs [오토체인지 1~6호] 순수 한글 표준 설비 메타데이터 반환
 */
export function getBankFacilityMeta(bankNumber: number) {
  const bankCode = `${bankNumber}번 뱅크`;
  if (bankNumber <= 5) {
    const unitCode = `캐비닛 ${bankNumber}호`;
    const unitName = `가스캐비닛 ${bankNumber}호`;
    return {
      bankCode,
      zone: "CABINET" as FacilityZone,
      zoneName: "제1구역: 가스캐비닛 구역",
      zoneLabel: "가스캐비닛",
      unitCode,
      unitName,
      facilityBadge: `🗄️ ${unitName}`,
      shortBadge: `🗄️ 캐비닛 ${bankNumber}호`,
      subLocation: "제1구역: 가스캐비닛실",
      purityType:
        bankNumber === 2
          ? "일반순도 (99.95%)"
          : bankNumber === 4
          ? "혼합가스 (Ar+H2)"
          : "초고순도 (99.999%)",
    };
  }
  const autoNum = bankNumber - 5;
  const unitCode = `오토 ${autoNum}호`;
  const unitName = `오토체인지 ${autoNum}호`;
  return {
    bankCode,
    zone: "AUTO_CHANGE" as FacilityZone,
    zoneName:
      bankNumber === 11
        ? "제3구역: 수소저장소 구역"
        : "제2구역: 오토체인지 구역",
    zoneLabel: "오토체인지",
    unitCode,
    unitName,
    facilityBadge:
      bankNumber === 11 ? `🏠 수소저장소 (6호)` : `🔄 ${unitName}`,
    shortBadge:
      bankNumber === 11 ? `🏠 수소저장소` : `🔄 오토 ${autoNum}호`,
    subLocation:
      bankNumber === 11
        ? "제3구역: 독립 수소저장소"
        : "제2구역: 벽면 오토체인지실",
    purityType:
      bankNumber === 7 || bankNumber === 11
        ? "일반순도 (99.95%)"
        : "초고순도 (99.999%)",
  };
}

/**
 * 압력 백분율(%) — 상단 '공급압력'과 실린더 잔량 표시가 함께 쓰는 단일 기준
 *  · 단순 압력비: (현재압력 / 최대압력) × 100 (정수)
 *  · v2.30: 숫자 %의 100% 상한을 해제합니다 — 과충전 압력은 100%를 넘겨 표시합니다.
 *      예) 157.5/150 → 105, 160/150 → 107, 165/150 → 110
 *  · 음수 압력(단선·미연결 raw)은 0%로 눌러 표시하고, 최대압력이 0/음수/NaN이면 150bar 기준으로 계산합니다.
 *  · 3D 실린더 수위·2D 폴백 수위·게이지 바늘·진행 바 등 그래픽 영역은 반드시 clampPercent()(0~100)를
 *    거쳐야 화면이 넘치지 않습니다. (getPressureGraphicPercent 참고)
 */
export function getPressurePercent(pressureBar: number, maxBar = 150.0): number {
  const safeBar = Math.max(0, Number(pressureBar || 0));
  const safeMax = Number(maxBar) > 0 ? Number(maxBar) : 150.0;
  return Math.round(Math.max(0, (safeBar / safeMax) * 100));
}

/** 그래픽(수위·바늘·진행 바) 전용 0~100% 클램프 — 숫자 %는 100%를 넘을 수 있지만 그래픽은 넘치면 안 됩니다 (v2.30) */
export function clampPercent(pct: number): number {
  const n = Number(pct);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, n));
}

/** 그래픽 전용 압력 백분율 (0~100로 클램프) — 3D/2D 실린더 수위·게이지 바늘·진행 바에 사용 */
export function getPressureGraphicPercent(pressureBar: number, maxBar = 150.0): number {
  return clampPercent(getPressurePercent(pressureBar, maxBar));
}

/**
 * 10번 스펙: FND 4단위 원클릭 변환기 (0: PSI, 1: Bar, 2: MPa, 3: %)
 *  · % 단위는 실린더 잔량 표시와 같은 getPressurePercent()를 사용합니다(반올림 규칙 통일).
 */
export function formatPressureByUnit(
  barValue: number,
  unit: PressureUnit,
  maxBar = 150.0
): string {
  const safeBar = Number(barValue || 0);
  if (unit === 0) {
    return (safeBar * 14.5).toFixed(0);
  }
  if (unit === 1) {
    return safeBar.toFixed(1);
  }
  if (unit === 2) {
    return (safeBar * 0.1).toFixed(2);
  }
  return String(getPressurePercent(safeBar, maxBar));
}

/**
 * 채널 압력 표시 전용 포맷터
 * - 서버(브릿지)가 pressureUnavailable(모의 PLC 수신 차단·가상데이터 OFF 등)을 알리면 "--.-"로 표시합니다.
 * - 실측값이 있으면 단위 변환 포맷을 그대로 사용합니다.
 */
export function formatChannelPressure(
  ch: Pick<ChannelData, "pressureBar" | "maxBar" | "pressureUnavailable">,
  unit: PressureUnit,
  maxBar?: number
): string {
  if (ch.pressureUnavailable) return "--.-";
  return formatPressureByUnit(ch.pressureBar, unit, maxBar ?? ch.maxBar);
}

/**
 * 대기중(예비) 실린더 캡슐 배지의 윗줄에 표시할 현재 압력 문구 (v2.29 추가 · v2.30 위줄로 이동 · v2.31 Bar 단위 문구 제거)
 *  · 대기중(label "대기중") 실린더만 해당 — 공급중·점검중·사용안함·센서고장·실측대기·미연결·교체필요는 null
 *  · v2.31: Bar 단위(기본값)와 % 단위일 때의 bar fallback은 단위 문구 없이 숫자만 반환합니다.
 *      예) Bar → "148.0" · "50.0"   (% 단위일 때는 %가 두 번 겹치지 않도록 bar 숫자만 표시)
 *  · PSI / MPa 단위로 토글한 경우에만 단위 혼동 방지를 위해 "725 PSI" / "5.00 MPa"처럼 단위 문구를 유지합니다.
 *  · v2.30 배지 순서: 위줄 = 이 압력 문구, 아래줄 = "{pct}%" (getCylinderBadgeLayout 참고)
 */
export function getStandbyPressureBadgeText(
  ch: Pick<
    ChannelData,
    | "valveState"
    | "status"
    | "pressureBar"
    | "maxBar"
    | "dangerBar"
    | "warnBar"
    | "plcEmptyAlarm"
    | "operationStatus"
    | "isExternalCabinet"
    | "pressureUnavailable"
    | "isUnwiredSensor"
  >,
  mode: DepletionAlarmMode = "STANDALONE",
  unit: PressureUnit = 1,
  options: { unavailable?: boolean } = {}
): string | null {
  const unavailable = Boolean(options.unavailable || ch.pressureUnavailable);
  if (unavailable) return null;
  if (ch.isUnwiredSensor || ch.status === "SENSOR_FAULT") return null;
  const display = getCylinderDisplayState(ch, mode, { unavailable });
  if (display.label !== "대기중" || display.isOpen) return null;
  const bar = Number(ch.pressureBar || 0);
  // v2.31: Bar(기본값)·% 단위 fallback은 "Bar" 문구 없이 숫자만 표시 — PSI/MPa만 단위 문구 유지
  if (unit === 1 || unit === 3) return formatPressureByUnit(bar, 1, ch.maxBar);
  return `${formatPressureByUnit(bar, unit, ch.maxBar)} ${getUnitLabel(unit)}`;
}

/** 과충전 판정 배율 — 충전 기준압력(maxBar)의 105% 초과 (v2.30) */
export const OVERCHARGE_RATIO = 1.05;
/** 상부 1~5번 뱅크(N2/HE/AR/O2) 압력센서 측정 상한(bar) — 과충전 기준 157.5 bar와 여유 2.5 bar뿐 */
export const SENSOR_MAX_BAR_TOP_BANKS = 160.0;
/** 하부 6~11번 뱅크(외부 캐비닛 5개 + H2 저장소) 압력센서 측정 상한(bar) */
export const SENSOR_MAX_BAR_BOTTOM_BANKS = 206.7;

/** 뱅크 번호(1~11)별 기본 압력센서 상한(bar) — 1~5번 160.0 / 6~11번 206.7 */
export function getSensorMaxBarByBankNumber(bankNumber: number): number {
  const n = Number(bankNumber);
  return n >= 1 && n <= 5 ? SENSOR_MAX_BAR_TOP_BANKS : SENSOR_MAX_BAR_BOTTOM_BANKS;
}

/** 채널의 뱅크 번호(1~11) 추정 — bankId("BANK-07") 우선, 없으면 채널 id(1~22)로 계산 */
export function getChannelBankNumber(ch: { bankId?: string; id?: number }): number {
  const fromBankId = Number(String(ch.bankId || "").replace(/\D/g, ""));
  if (Number.isFinite(fromBankId) && fromBankId >= 1 && fromBankId <= 11) return fromBankId;
  const id = Number(ch.id);
  if (Number.isFinite(id) && id >= 1) return Math.min(11, Math.floor((id - 1) / 2) + 1);
  return 0;
}

/** 채널의 압력센서 상한(bar) — 채널에 저장된 sensorMaxBar 우선, 없으면 뱅크 번호 기본값(1~5번 160.0 / 6~11번 206.7) */
export function getChannelSensorMaxBar(
  ch: Pick<ChannelData, "sensorMaxBar" | "bankId" | "id">
): number {
  const explicit = Number(ch.sensorMaxBar);
  if (Number.isFinite(explicit) && explicit > 0) return explicit;
  const bankNumber = getChannelBankNumber(ch);
  if (bankNumber >= 1) return getSensorMaxBarByBankNumber(bankNumber);
  return SENSOR_MAX_BAR_BOTTOM_BANKS;
}

/** 과충전 기준 압력(bar) — maxBar × 1.05 (소수 둘째 자리 반올림: 150 → 157.5, 25 → 26.25) */
export function getOverchargeThresholdBar(maxBar = 150.0): number {
  const safeMax = Number(maxBar) > 0 ? Number(maxBar) : 150.0;
  return Number((safeMax * OVERCHARGE_RATIO).toFixed(2));
}

export type PressureAlertKind = "OVERCHARGE" | "SENSOR_LIMIT";

export interface CylinderPressureAlert {
  /** 가장 심각한 위험 종류 (센서한계 > 과충전) */
  kind: PressureAlertKind | null;
  /** 빨간 경고 태그 문구 — "과충전" | "센서한계" | null */
  label: "과충전" | "센서한계" | null;
  overcharge: boolean;
  sensorLimit: boolean;
  overchargeThresholdBar: number;
  sensorMaxBar: number;
}

/**
 * 과충전·센서 한계 위험 판정 (v2.30)
 *  · 과충전: 현재 압력 > maxBar × 1.05 (150 bar → 157.5 bar 초과, 아세틸렌 25 bar → 26.25 bar 초과)
 *  · 센서 한계: 현재 압력 >= sensorMaxBar (상부 1~5번 160.0 bar · 하부 6~11번 206.7 bar)
 *    ※ 상부 1~5번 뱅크는 과충전 기준 157.5 bar와 센서 상한 160.0 bar의 여유가 2.5 bar뿐입니다.
 *  · 미연결(isUnwiredSensor)·실측불가(pressureUnavailable·options.unavailable)·센서고장(SENSOR_FAULT)·
 *    점검중·사용안함 실린더는 오탐 방지를 위해 판정하지 않습니다 (서버 smart-ai-engine의 판정 규칙과 동일).
 */
export function getCylinderPressureAlert(
  ch: Pick<
    ChannelData,
    | "valveState"
    | "status"
    | "pressureBar"
    | "maxBar"
    | "dangerBar"
    | "warnBar"
    | "plcEmptyAlarm"
    | "operationStatus"
    | "isExternalCabinet"
    | "pressureUnavailable"
    | "isUnwiredSensor"
    | "sensorMaxBar"
    | "bankId"
    | "id"
  >,
  _mode: DepletionAlarmMode = "STANDALONE",
  options: { unavailable?: boolean } = {}
): CylinderPressureAlert {
  const overchargeThresholdBar = getOverchargeThresholdBar(ch.maxBar);
  const sensorMaxBar = getChannelSensorMaxBar(ch);
  const inactive: CylinderPressureAlert = {
    kind: null,
    label: null,
    overcharge: false,
    sensorLimit: false,
    overchargeThresholdBar,
    sensorMaxBar,
  };
  const unavailable = Boolean(options.unavailable || ch.pressureUnavailable);
  if (unavailable) return inactive;
  if (ch.isUnwiredSensor) return inactive;
  if (ch.status === "SENSOR_FAULT") return inactive;
  if (ch.operationStatus === "MAINTENANCE" || ch.operationStatus === "UNUSED") return inactive;
  const bar = Number(ch.pressureBar || 0);
  const overcharge = bar > overchargeThresholdBar;
  const sensorLimit = bar >= sensorMaxBar;
  const kind: PressureAlertKind | null = sensorLimit
    ? "SENSOR_LIMIT"
    : overcharge
    ? "OVERCHARGE"
    : null;
  return {
    kind,
    label: kind === "SENSOR_LIMIT" ? "센서한계" : kind === "OVERCHARGE" ? "과충전" : null,
    overcharge,
    sensorLimit,
    overchargeThresholdBar,
    sensorMaxBar,
  };
}

export interface CylinderBadgeLayout {
  /** 잔량 % 숫자 (100% 상한 없음 — 과충전이면 105% 등) */
  pct: number;
  /** 대기중 실린더일 때 윗줄에 올 현재 압력 문구 (아니면 null) */
  standbyPressureText: string | null;
  /** 캡슐 배지 윗줄(주 텍스트) */
  topText: string;
  /** 캡슐 배지 아래줄(보조 텍스트) — 대기중일 때만 "{pct}%", 그 외 null */
  bottomText: string | null;
  /** 빨간 경고 태그 문구 ("과충전" | "센서한계" | null) */
  alertLabel: "과충전" | "센서한계" | null;
  alertKind: PressureAlertKind | null;
  overcharge: boolean;
  sensorLimit: boolean;
}

/**
 * 실린더 캡슐 배지 배치 (v2.30)
 *  · 대기중(예비) 실린더: 위줄 = 현재 압력(선택 단위, % 단위일 땐 bar) · 아래줄 = "{pct}%"
 *  · 그 외(공급중·점검중·미사용·실측대기 등): 기존처럼 한 줄(displayText) 유지
 *  · 과충전(>105%)·센서 한계(>=sensorMaxBar)면 alertLabel("과충전"/"센서한계")을 빨간 태그로 함께 표시합니다.
 */
export function getCylinderBadgeLayout(
  ch: Pick<
    ChannelData,
    | "valveState"
    | "status"
    | "pressureBar"
    | "maxBar"
    | "dangerBar"
    | "warnBar"
    | "plcEmptyAlarm"
    | "operationStatus"
    | "isExternalCabinet"
    | "pressureUnavailable"
    | "isUnwiredSensor"
    | "sensorMaxBar"
    | "bankId"
    | "id"
  >,
  mode: DepletionAlarmMode,
  unit: PressureUnit,
  displayText: string,
  options: { unavailable?: boolean } = {}
): CylinderBadgeLayout {
  const pct = options.unavailable || ch.pressureUnavailable || ch.isUnwiredSensor
    ? 0
    : getPressurePercent(ch.pressureBar, ch.maxBar);
  const standbyPressureText = getStandbyPressureBadgeText(ch, mode, unit, options);
  const alert = getCylinderPressureAlert(ch, mode, options);
  const topText = standbyPressureText ?? displayText;
  const bottomText = standbyPressureText ? displayText : null;
  return {
    pct,
    standbyPressureText,
    topText,
    bottomText,
    alertLabel: alert.label,
    alertKind: alert.kind,
    overcharge: alert.overcharge,
    sensorLimit: alert.sensorLimit,
  };
}

/**
 * 실린더 카드 배경 톤 (v2.31)
 *  · "SENSOR_LIMIT": 센서한계(>= sensorMaxBar) — 실제 위험이므로 카드 전체 빨간 그라데이션
 *  · "OVERCHARGE": 과충전(>105%) — 카드 전체를 붉게 물들이지 않고 기본 어두운 배경 + 빨간 테두리·링만 강조
 *  · null: 해당 없음 (기존 DANGER / SENSOR_FAULT / REPLACE 분기를 그대로 사용)
 */
export type PressureCardTone = "SENSOR_LIMIT" | "OVERCHARGE" | null;

/** A/B 실린더의 과충전·센서한계 경고를 카드 배경 톤으로 합칩니다 — 센서한계가 과충전보다 우선 (v2.31) */
export function getPressureCardTone(
  alerts: Array<Pick<CylinderPressureAlert, "sensorLimit" | "overcharge">>
): PressureCardTone {
  if (alerts.some((a) => a.sensorLimit)) return "SENSOR_LIMIT";
  if (alerts.some((a) => a.overcharge)) return "OVERCHARGE";
  return null;
}

/** 센서한계 카드 배경 — 실제 위험이므로 기존 위험(DANGER)과 같은 카드 전체 빨간 그라데이션 유지 (v2.31) */
export const SENSOR_LIMIT_CARD_CLASS =
  "border-rose-500 bg-gradient-to-b from-rose-950/70 via-slate-900 to-slate-950 ring-1 ring-rose-500/70";

/** 과충전 카드 배경 — 기본 어두운 배경 유지 + 빨간 테두리(border-rose-500)·링만 강조, 카드 전체를 붉게 물들이지 않음 (v2.31) */
export const OVERCHARGE_CARD_CLASS =
  "border-rose-500 bg-gradient-to-b from-[#0e203d] via-[#091529] to-[#040a16] ring-2 ring-rose-500/70";

/**
 * 상단 '공급압력' 숫자 강조 여부 (v2.31)
 *  · 기존 규칙 유지: PLC 소진 위험(DANGER) 또는 표시 채널 자체가 DANGER
 *  · 센서한계(>= sensorMaxBar)는 카드가 전체 빨간 경고이므로 숫자도 강조
 *  · 과충전은 '실제로 공급 중인(밸브 OPEN) 채널'이 과충전일 때만 강조
 *      예) A 공급중(정상)·B 대기중 과충전이면 정상 공급 중인 A의 숫자는 빨갛게 하지 않습니다.
 */
export function shouldHighlightSupplyPressure(input: {
  hasDanger: boolean;
  activeStatusDanger: boolean;
  hasSensorLimit: boolean;
  activeIsSupply: boolean;
  activeOvercharge: boolean;
}): boolean {
  if (input.hasDanger || input.activeStatusDanger || input.hasSensorLimit) return true;
  return Boolean(input.activeIsSupply && input.activeOvercharge);
}

export function getUnitLabel(unit: PressureUnit): string {
  switch (unit) {
    case 0:
      return "PSI";
    case 1:
      return "Bar";
    case 2:
      return "MPa";
    case 3:
      return "%";
  }
}

/**
 * [학술 논문 반영] 열역학 압축인자(Z-Factor, Peng-Robinson 상태방정식 근사) 기반 실제 가스 질량 잔량(%) 및 물리 특성 반환
 *  - 메탄(CH4): 150bar에서 Z ≈ 0.82 (과압축 기체 -> 실제 질량 잔량은 단순 압력비보다 높음)
 *  - 수소(H2)·헬륨(He): 150bar에서 Z ≈ 1.09 (비압축성 반발 -> 초반 압력 하강이 빠름)
 *  - 아세틸렌(C2H2): 다공성 물질 내 아세톤 용해 충전 (만충 25.0 bar, 절체 SV 2.5 bar)
 *
 * ※ 화면의 실린더 잔량 %·게이지·% 배지는 이 함수의 realMassPct가 아니라
 *    상단 '공급압력 %'와 동일한 getPressurePercent()(단순 압력비)를 사용합니다.
 *    이 함수의 realMassPct(질량실잔량)는 상세 모달(SystemModals)의 '질량실잔량' 표시에만 씁니다.
 */
export function getGasPhysicsMeta(gasCode: string, pressureBar: number, maxBar = 150.0) {
  const p = Math.max(0, Number(pressureBar || 0));
  const pMax = Math.max(10, Number(maxBar || 150));
  const code = (gasCode || "").toUpperCase();

  let zAtP = 1.0;
  let zAtMax = 1.0;
  let physicsLabel = "압축가스 (Z≈1.00)";

  if (code.includes("C2H2")) {
    // 아세톤 용해 아세틸렌 (25bar 만충 기준)
    //  · 만충 기준을 넘는 압력(예: 최대압력 130bar 설정)에서 Z가 0.9 아래로 폭주해
    //    질량비가 0 나누기/NaN이 되지 않도록 25bar에서 클램프합니다.
    zAtP = Math.max(0.85, 1 - 0.004 * Math.min(p, 25));
    zAtMax = Math.max(0.85, 1 - 0.004 * Math.min(pMax, 25));
    physicsLabel = "아세톤 용해충전 (Max 25b · Z보정)";
  } else if (code.includes("CH4")) {
    // 메탄: 150bar에서 Z ≈ 0.82
    zAtP = Math.max(0.78, 1 - 0.0012 * p);
    zAtMax = Math.max(0.78, 1 - 0.0012 * pMax);
    physicsLabel = `과압축 기체 (Z=${zAtP.toFixed(2)})`;
  } else if (code.includes("H2") || code.includes("HE")) {
    // 수소·헬륨: 150bar에서 Z ≈ 1.09
    zAtP = 1 + 0.0006 * p;
    zAtMax = 1 + 0.0006 * pMax;
    physicsLabel = `양(+)압축 기체 (Z=${zAtP.toFixed(2)})`;
  } else {
    zAtP = 1 - 0.0001 * p;
    zAtMax = 1 - 0.0001 * pMax;
    physicsLabel = `표준 압축기체 (Z=${zAtP.toFixed(2)})`;
  }

  // 실제 질량 비율 m/m_max = (P / Z(P)) / (P_max / Z(P_max))
  const denominator = pMax / zAtMax;
  const realMassRatio =
    p <= 0 || !Number.isFinite(denominator) || denominator <= 0 ? 0 : (p / zAtP) / denominator;
  const realMassPct = Number.isFinite(realMassRatio)
    ? Math.max(0, Math.min(100, Math.round(realMassRatio * 100)))
    : 0;

  return {
    realMassPct,
    zFactor: Number(zAtP.toFixed(2)),
    physicsLabel,
    isDissolvedAcetylene: code.includes("C2H2"),
  };
}

/**
 * 고급 관제실 소프트 차임벨 (귀에 거슬리는 전자 톱니파 대신 부드러운 2단 화음 차임벨)
 */
export function playAlarmBeep(type: "DANGER" | "FAULT" = "DANGER") {
  if (typeof window === "undefined") return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const notes = type === "DANGER" ? [587.33, 880.0] : [523.25, 659.25];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + idx * 0.16);
      gain.gain.setValueAtTime(0.001, now + idx * 0.16);
      gain.gain.linearRampToValueAtTime(0.12, now + idx * 0.16 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0008, now + idx * 0.16 + 0.38);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.16);
      osc.stop(now + idx * 0.16 + 0.4);
    });
  } catch {
    // 브라우저 오디오 자동재생 정책 차단 시 무시
  }
}

// 화학식 및 영문 기호를 실제 방송실 아나운서가 발음하듯 자연스러운 한국어 문장으로 변환
export function humanizeKoreanSpeech(raw: string): string {
  return raw
    .replace(/P-CH4\s*\[CH4\(N5\)\]/gi, "고순도 메탄")
    .replace(/G-CH4\s*\[CH4\(N35\)\]/gi, "일반 메탄")
    .replace(/P-H2\s*\[H2\(N5\)\]/gi, "고순도 수소")
    .replace(/G-H2\s*\[H2\(N35\)\]/gi, "일반 수소")
    .replace(/MIX\(Ar\+H2\)/gi, "아르곤 수소 혼합가스")
    .replace(/C2H2\s*\[C2H2\(N5\)\]/gi, "고순도 아세틸렌")
    .replace(/P-N2\s*\[N2\(N5\)\]/gi, "고순도 질소")
    .replace(/G-N2\s*\[N2\(N35\)\]/gi, "일반 질소")
    .replace(/He\s*\[He\(N5\)\]/gi, "고순도 헬륨")
    .replace(/Ar\s*\[Ar\(N5\)\]/gi, "고순도 아르곤")
    .replace(/O2\s*\[O2\(N5\)\]/gi, "고순도 산소")
    .replace(/P-CH4/gi, "고순도 메탄")
    .replace(/G-CH4/gi, "일반 메탄")
    .replace(/P-H2/gi, "고순도 수소")
    .replace(/G-H2/gi, "일반 수소")
    .replace(/P-N2/gi, "고순도 질소")
    .replace(/G-N2/gi, "일반 질소")
    .replace(/C2H2/gi, "아세틸렌")
    .replace(/A실린더/g, "에이 실린더")
    .replace(/B실린더/g, "비 실린더")
    .replace(/1차측/g, "일차측")
    .replace(/2차측/g, "이차측")
    .replace(/CH-(\d+)/gi, "$1번 채널")
    .replace(/BANK-(\d+)/gi, "$1번 뱅크")
    .replace(/SENSOR_FAULT/gi, "센서 신호 이상")
    .replace(/4~20mA/gi, "사 에서 이십 밀리암페어")
    .replace(/(\d+)\.(\d+)\s*bar/gi, "$1점 $2 바")
    .replace(/(\d+)\s*bar/gi, "$1 바")
    .replace(/\.\s+/g, ", ");
}

let activeTtsAudio: HTMLAudioElement | null = null;
let activeTtsObjectUrl: string | null = null;
let activeTtsSeq = 0;
let serverTtsCooldownUntil = 0;
const SERVER_TTS_COOLDOWN_MS = 5 * 60 * 1000;

function cleanupActiveTtsAudio() {
  if (activeTtsAudio) {
    try {
      activeTtsAudio.pause();
    } catch {
      // 무시
    }
    activeTtsAudio = null;
  }
  if (activeTtsObjectUrl) {
    try {
      URL.revokeObjectURL(activeTtsObjectUrl);
    } catch {
      // 무시
    }
    activeTtsObjectUrl = null;
  }
}

/**
 * Qwen3-TTS Instruct(Sohee) / 한국어 신경망 아나운서 (`/api/tts`) 기반 음성 방송
 * (폐쇄망 오프라인·외부망 차단 시 쿨다운 적용으로 0초 지연 로컬 Natural Neural Voice 자동 폴백)
 */
export function speakKoreanAlarm(
  text: string,
  voice: "Sohee" | "Cherry" | "Ethan" = "Sohee"
) {
  if (typeof window === "undefined") return;
  const cleanText = humanizeKoreanSpeech(text);
  const seq = ++activeTtsSeq;

  try {
    cleanupActiveTtsAudio();
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }

    // 오프라인이거나 직전 서버 TTS 실패 쿨다운 중이면 0ms로 즉시 로컬 한국어 음성 재생
    if (
      (typeof navigator !== "undefined" && navigator.onLine === false) ||
      Date.now() < serverTtsCooldownUntil
    ) {
      speakLocalNaturalKorean(cleanText);
      return;
    }

    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? window.setTimeout(() => controller.abort(), 4500) : null;

    void fetch(`/api/tts?text=${encodeURIComponent(cleanText)}&voice=${voice}`, {
      signal: controller?.signal,
    })
      .then(async (res) => {
        if (timer !== null) window.clearTimeout(timer);
        if (seq !== activeTtsSeq) return;
        const contentType = res.headers.get("content-type") || "";
        if (!res.ok || !contentType.startsWith("audio/")) {
          // 서버가 폐쇄망 폴백(JSON) 또는 오류 응답 → 5분간 서버 재시도 생략 후 즉시 로컬 음성 재생
          serverTtsCooldownUntil = Date.now() + SERVER_TTS_COOLDOWN_MS;
          speakLocalNaturalKorean(cleanText);
          return;
        }
        const blob = await res.blob();
        if (seq !== activeTtsSeq) return;
        const objectUrl = URL.createObjectURL(blob);
        const audio = new Audio(objectUrl);
        audio.playbackRate = 1.0;
        activeTtsAudio = audio;
        activeTtsObjectUrl = objectUrl;

        const release = () => {
          if (activeTtsObjectUrl === objectUrl) {
            cleanupActiveTtsAudio();
          } else {
            try {
              URL.revokeObjectURL(objectUrl);
            } catch {
              // 무시
            }
          }
        };
        audio.addEventListener("ended", release, { once: true });
        audio.addEventListener("error", release, { once: true });

        audio.play().catch(() => {
          release();
          if (seq === activeTtsSeq) speakLocalNaturalKorean(cleanText);
        });
      })
      .catch(() => {
        if (timer !== null) window.clearTimeout(timer);
        if (seq !== activeTtsSeq) return;
        serverTtsCooldownUntil = Date.now() + SERVER_TTS_COOLDOWN_MS;
        speakLocalNaturalKorean(cleanText);
      });
  } catch {
    speakLocalNaturalKorean(cleanText);
  }
}

function speakLocalNaturalKorean(cleanText: string) {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(cleanText);
    utter.lang = "ko-KR";

    // Edge/Chrome에 내장된 Microsoft SunHi Online (Natural) 또는 Google 한국어 신경망 음성을 최우선 선택
    const voices = window.speechSynthesis.getVoices();
    const naturalKoVoice =
      voices.find(
        (v) =>
          v.lang.includes("ko") &&
          (v.name.includes("Natural") ||
            v.name.includes("SunHi") ||
            v.name.includes("InJoon") ||
            v.name.includes("Google"))
      ) || voices.find((v) => v.lang.includes("ko"));

    if (naturalKoVoice) {
      utter.voice = naturalKoVoice;
    }
    utter.rate = 0.98;
    utter.pitch = 1.02;
    window.speechSynthesis.speak(utter);
  } catch {
    // 무시
  }
}

/**
 * 엑셀 한글 깨짐 방지 UTF-8 BOM CSV 다운로드 유틸리티
 */
export function downloadUtf8BomCsv(
  filename: string,
  headers: string[],
  rows: (string | number)[][]
) {
  const escapeCell = (val: string | number) => {
    const s = String(val ?? "");
    if (s.includes(",") || s.includes('"') || s.includes("\n")) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };
  const csvBody = [
    headers.map(escapeCell).join(","),
    ...rows.map((r) => r.map(escapeCell).join(",")),
  ].join("\r\n");

  const blob = new Blob(["\uFEFF" + csvBody], {
    type: "text/csv;charset=utf-8;",
  });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.setAttribute("download", filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}
