/**
 * 파일명: server/lib/plc-address-map.js
 * 역할: 현장 실물 PLC (LS ELECTRIC XGB/XGT) 어드레스 맵 및 화면 1~11번 순서 매핑 테이블
 *
 * [한원케미칼 가스제어/모니터링 판넬 통신주소 20261207 기준]
 * - 제어/감시 대상 6개 (1~5번 + 11번): N2(N5), N2(N35), HE(N5), AR(N5), O2(N5), H2(저장소)
 *   -> 압력(D100~D111), 소진경보(M0000~M001F), 밸브(P160~P16B, ON:열림/OFF:닫힘), 가스공급스위치(M0002~M0020, ON:공급/OFF:차단)
 * - 외부캐비넷 감시전용 5개 (6~10번): CH4(N5), CH4(N35), H2(N5), MIX(AR+H2), C2H2(N5)
 *   -> 압력(D112~D121), 소진경보(M0024~M003D) (밸브/공급스위치 없음)
 *
 * - 뱅크별 압력센서 측정 상한 sensorMaxBar (v2.30):
 *     1~5번 뱅크(상부) 160.0 bar / 6~11번 뱅크(하부 외부 캐비닛 5개 + H2 저장소) 206.7 bar
 *     → 충전 기준압력 maxBar(150 bar · 아세틸렌 25 bar)와 별도로 저장합니다.
 *     ※ 1~5번 뱅크는 과충전 기준(150 bar × 1.05 = 157.5 bar)과 센서 상한(160.0 bar)의 여유가 2.5 bar뿐입니다.
 */

// PLC D100~D121 기준 11개 뱅크 물리 정의 (순서 고정: 0~10)
const PLC_BANK_MAP = [
  // 0~5번: 제어/감시 대상 (밸브 P160~P16B + 가스공급스위치 M0002~M0020)
  {
    gasCode: "N2(N5)",
    uiBankNumber: 1, // 화면 1번 뱅크 (질소 N5)
    sensorMaxBar: 160.0, // 상부 1~5번 뱅크 센서 상한(과충전 157.5 bar와 여유 2.5 bar)
    isExternalCabinet: false,
    dAddrA: 100,
    dAddrB: 101,
    alarmBitA: 0x0000, // M0000
    alarmBitB: 0x0001, // M0001
    valveBitA: 0x00,   // P160 (bit 0 in %PW16)
    valveBitB: 0x01,   // P161 (bit 1 in %PW16)
    supplySwitchBit: 0x0002, // M0002
    supplySwitchAddr: "M0002",
  },
  {
    gasCode: "N2(N35)",
    uiBankNumber: 2, // 화면 2번 뱅크 (질소 N35)
    sensorMaxBar: 160.0, // 상부 1~5번 뱅크 센서 상한(과충전 157.5 bar와 여유 2.5 bar)
    isExternalCabinet: false,
    dAddrA: 102,
    dAddrB: 103,
    alarmBitA: 0x0006, // M0006
    alarmBitB: 0x0007, // M0007
    valveBitA: 0x02,   // P162
    valveBitB: 0x03,   // P163
    supplySwitchBit: 0x0008, // M0008
    supplySwitchAddr: "M0008",
  },
  {
    gasCode: "HE(N5)",
    uiBankNumber: 3, // 화면 3번 뱅크 (헬륨 N5)
    sensorMaxBar: 160.0, // 상부 1~5번 뱅크 센서 상한(과충전 157.5 bar와 여유 2.5 bar)
    isExternalCabinet: false,
    dAddrA: 104,
    dAddrB: 105,
    alarmBitA: 0x000c, // M000C
    alarmBitB: 0x000d, // M000D
    valveBitA: 0x04,   // P164
    valveBitB: 0x05,   // P165
    supplySwitchBit: 0x000e, // M000E
    supplySwitchAddr: "M000E",
  },
  {
    gasCode: "AR(N5)",
    uiBankNumber: 4, // 화면 4번 뱅크 (아르곤 N5)
    sensorMaxBar: 160.0, // 상부 1~5번 뱅크 센서 상한(과충전 157.5 bar와 여유 2.5 bar)
    isExternalCabinet: false,
    dAddrA: 106,
    dAddrB: 107,
    alarmBitA: 0x0012, // M0012
    alarmBitB: 0x0013, // M0013
    valveBitA: 0x06,   // P166
    valveBitB: 0x07,   // P167
    supplySwitchBit: 0x0014, // M0014
    supplySwitchAddr: "M0014",
  },
  {
    gasCode: "O2(N5)",
    uiBankNumber: 5, // 화면 5번 뱅크 (산소 N5)
    sensorMaxBar: 160.0, // 상부 1~5번 뱅크 센서 상한(과충전 157.5 bar와 여유 2.5 bar)
    isExternalCabinet: false,
    dAddrA: 108,
    dAddrB: 109,
    alarmBitA: 0x0018, // M0018
    alarmBitB: 0x0019, // M0019
    valveBitA: 0x08,   // P168
    valveBitB: 0x09,   // P169
    supplySwitchBit: 0x001a, // M001A
    supplySwitchAddr: "M001A",
  },
  {
    gasCode: "H2(저장소)",
    uiBankNumber: 11, // 화면 11번 뱅크 (수소 저장소)
    sensorMaxBar: 206.7, // 하부 6~11번 뱅크 센서 상한
    isExternalCabinet: false,
    dAddrA: 110,
    dAddrB: 111,
    alarmBitA: 0x001e, // M001E
    alarmBitB: 0x001f, // M001F
    valveBitA: 0x0a,   // P16A
    valveBitB: 0x0b,   // P16B
    supplySwitchBit: 0x0020, // M0020
    supplySwitchAddr: "M0020",
  },
  // 6~10번: 외부캐비넷 (감시 전용 - 밸브/공급스위치 없음)
  {
    gasCode: "CH4(N5)",
    uiBankNumber: 6, // 화면 6번 뱅크 (메탄 N5)
    sensorMaxBar: 206.7, // 하부 6~11번 뱅크 센서 상한
    isExternalCabinet: true,
    dAddrA: 112,
    dAddrB: 113,
    alarmBitA: 0x0024, // M0024
    alarmBitB: 0x0025, // M0025
    valveBitA: null,
    valveBitB: null,
    supplySwitchBit: null,
    supplySwitchAddr: null,
  },
  {
    gasCode: "CH4(N35)",
    uiBankNumber: 7, // 화면 7번 뱅크 (메탄 N35)
    sensorMaxBar: 206.7, // 하부 6~11번 뱅크 센서 상한
    isExternalCabinet: true,
    dAddrA: 114,
    dAddrB: 115,
    alarmBitA: 0x002a, // M002A
    alarmBitB: 0x002b, // M002B
    valveBitA: null,
    valveBitB: null,
    supplySwitchBit: null,
    supplySwitchAddr: null,
  },
  {
    gasCode: "H2(N5)",
    uiBankNumber: 8, // 화면 8번 뱅크 (수소 N5)
    sensorMaxBar: 206.7, // 하부 6~11번 뱅크 센서 상한
    isExternalCabinet: true,
    dAddrA: 116,
    dAddrB: 117,
    alarmBitA: 0x0030, // M0030
    alarmBitB: 0x0031, // M0031
    valveBitA: null,
    valveBitB: null,
    supplySwitchBit: null,
    supplySwitchAddr: null,
  },
  {
    gasCode: "MIX(AR+H2)",
    uiBankNumber: 9, // 화면 9번 뱅크 (혼합가스 Ar+H2)
    sensorMaxBar: 206.7, // 하부 6~11번 뱅크 센서 상한
    isExternalCabinet: true,
    dAddrA: 118,
    dAddrB: 119,
    alarmBitA: 0x0036, // M0036
    alarmBitB: 0x0037, // M0037
    valveBitA: null,
    valveBitB: null,
    supplySwitchBit: null,
    supplySwitchAddr: null,
  },
  {
    gasCode: "C2H2(N5)",
    uiBankNumber: 10, // 화면 10번 뱅크 (아세틸렌 N5)
    sensorMaxBar: 206.7, // 하부 6~11번 뱅크 센서 상한
    isExternalCabinet: true,
    dAddrA: 120,
    dAddrB: 121,
    alarmBitA: 0x003c, // M003C
    alarmBitB: 0x003d, // M003D
    valveBitA: null,
    valveBitB: null,
    supplySwitchBit: null,
    supplySwitchAddr: null,
  },
];

// UI 채널 인덱스(0~21) -> PLC 매핑 빠른 조회 배열
const UI_CHANNEL_MAP = new Array(22);
// UI 뱅크 번호(1~11) -> PLC 뱅크 메타 빠른 조회 맵
const UI_BANK_MAP = new Map();

for (const bank of PLC_BANK_MAP) {
  UI_BANK_MAP.set(bank.uiBankNumber, bank);
  const uiIdxA = (bank.uiBankNumber - 1) * 2;
  const uiIdxB = uiIdxA + 1;
  UI_CHANNEL_MAP[uiIdxA] = {
    uiChannelId: uiIdxA + 1,
    uiBankNumber: bank.uiBankNumber,
    side: "A",
    gasCode: bank.gasCode,
    sensorMaxBar: bank.sensorMaxBar,
    isExternalCabinet: bank.isExternalCabinet,
    dAddr: bank.dAddrA,
    dOffset: bank.dAddrA - 100,
    alarmBit: bank.alarmBitA,
    valveBit: bank.valveBitA,
    supplySwitchBit: bank.supplySwitchBit,
    supplySwitchAddr: bank.supplySwitchAddr,
  };
  UI_CHANNEL_MAP[uiIdxB] = {
    uiChannelId: uiIdxB + 1,
    uiBankNumber: bank.uiBankNumber,
    side: "B",
    gasCode: bank.gasCode,
    sensorMaxBar: bank.sensorMaxBar,
    isExternalCabinet: bank.isExternalCabinet,
    dAddr: bank.dAddrB,
    dOffset: bank.dAddrB - 100,
    alarmBit: bank.alarmBitB,
    valveBit: bank.valveBitB,
    supplySwitchBit: bank.supplySwitchBit,
    supplySwitchAddr: bank.supplySwitchAddr,
  };
}

/**
 * %MW0~%MW3 (4워드) 배열에서 특정 16진수 비트(예: 0x001E)의 ON(true)/OFF(false) 상태 추출
 */
function readBitFromWords(words, bitOffsetHex) {
  if (bitOffsetHex === null || bitOffsetHex === undefined) return false;
  const wordIdx = Math.floor(bitOffsetHex / 16);
  const bitPos = bitOffsetHex % 16;
  const wordVal = Number(words[wordIdx] || 0);
  return ((wordVal >> bitPos) & 1) === 1;
}

/**
 * PLC D100~D121 (22워드) -> 화면 UI 순서(CH-01~22) 압력 배열로 재배치
 * (주의: scaleFactor=1이면 *10 하여 기존 rawPressures*0.1 규격과 호환)
 */
function mapDWordsToUiPressures(dWords, pressureScale = 10) {
  const factor = pressureScale === 1 ? 10 : 1;
  return UI_CHANNEL_MAP.map((m) => {
    const raw = Number(dWords[m.dOffset] ?? 0);
    return Math.round(raw * factor);
  });
}

/**
 * %MW0~%MW3 + %PW16 -> 화면 UI 순서(CH-01~22) 소진경보, 밸브상태(0:OPEN, 1:SHUTOFF), 공급스위치 추출
 */
function mapPlcBitsToUiStates(mWords0to3, p16Word, prevValves = []) {
  const emptyAlarms = new Array(22).fill(false);
  const valves = new Array(22).fill(0);
  const supplySwitches = new Array(22).fill(true);

  for (let i = 0; i < 22; i++) {
    const m = UI_CHANNEL_MAP[i];
    emptyAlarms[i] = readBitFromWords(mWords0to3, m.alarmBit);
    if (m.supplySwitchBit !== null) {
      supplySwitches[i] = readBitFromWords(mWords0to3, m.supplySwitchBit);
    }
    if (m.valveBit !== null && p16Word !== null && p16Word !== undefined) {
      // PLC 규격: P16x ON(1)=열림(OPEN=0), OFF(0)=닫힘(SHUTOFF=1)
      const isPlcValveOn = ((Number(p16Word) >> m.valveBit) & 1) === 1;
      valves[i] = isPlcValveOn ? 0 : 1;
    } else {
      valves[i] = prevValves[i] !== undefined ? prevValves[i] : i % 2 === 0 ? 0 : 1;
    }
  }
  return { emptyAlarms, valves, supplySwitches };
}

function getPlcMetaByUiChannel(uiChannelIndex0to21) {
  return UI_CHANNEL_MAP[uiChannelIndex0to21] || null;
}

function getPlcBankMetaByUiBank(uiBankNumber1to11) {
  return UI_BANK_MAP.get(Number(uiBankNumber1to11)) || null;
}

// 뱅크별 압력센서 측정 상한 기본값 (v2.30)
const SENSOR_MAX_BAR_TOP_BANKS = 160.0; // 상부 1~5번 뱅크 (N2/HE/AR/O2)
const SENSOR_MAX_BAR_BOTTOM_BANKS = 206.7; // 하부 6~11번 뱅크 (외부 캐비닛 5개 + H2 저장소)

function getDefaultSensorMaxBarByBankNumber(uiBankNumber1to11) {
  const n = Number(uiBankNumber1to11);
  return n >= 1 && n <= 5 ? SENSOR_MAX_BAR_TOP_BANKS : SENSOR_MAX_BAR_BOTTOM_BANKS;
}

module.exports = {
  PLC_BANK_MAP,
  UI_CHANNEL_MAP,
  mapDWordsToUiPressures,
  mapPlcBitsToUiStates,
  getPlcMetaByUiChannel,
  getPlcBankMetaByUiBank,
  SENSOR_MAX_BAR_TOP_BANKS,
  SENSOR_MAX_BAR_BOTTOM_BANKS,
  getDefaultSensorMaxBarByBankNumber,
};
