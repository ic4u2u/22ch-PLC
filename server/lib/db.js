/**
 * 파일명: server/lib/db.js
 * 역할: SQLite (logs/acsc_history.db, WAL 모드) 5대 테이블 초기화 및 22채널(11뱅크) 설정/이력 관리 모듈
 *       (현장 도면 반영: 가스캐비넷 5뱅크[10통] + 오토체인지 6뱅크[12통] = 총 11뱅크/22실린더)
 */

const fs = require("fs");
const path = require("path");
const Database = require("better-sqlite3");

const LOGS_DIR = process.env.ACSC_LOGS_DIR
  ? path.resolve(process.env.ACSC_LOGS_DIR)
  : path.join(process.cwd(), "logs");
const BACKUP_DIR = path.join(LOGS_DIR, "backups");
const DB_PATH = path.join(LOGS_DIR, "acsc_history.db");

const CHANNEL_COUNT = 22;
const BANK_COUNT = 11;

if (!fs.existsSync(LOGS_DIR)) fs.mkdirSync(LOGS_DIR, { recursive: true });
if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });

const db = new Database(DB_PATH);
// 고성능 동시 읽기/쓰기를 위한 WAL(Write-Ahead Logging) 모드 활성화
db.pragma("journal_mode = WAL");
db.pragma("synchronous = NORMAL");

// 11뱅크(22채널) 특수가스 실제 현장 구성 프리셋 (가스캐비넷 5CH + 오토체인지 6CH · 새 표준 순서 1~11번)
const GAS_LIST = [
  // 1~5번: 고순도/일반 질소, 헬륨, 아르곤, 산소 (교체압력 기본 7.0 bar)
  {
    name: "질소(N5)",
    engName: "N2(N5)",
    code: "N2(N5)",
    color: "#10b981",
    pinAX: 15,
    pinAY: 78,
    pinBX: 22,
    pinBY: 78,
  },
  {
    name: "질소(N35)",
    engName: "N2(N35)",
    code: "N2(N35)",
    color: "#14b8a6",
    pinAX: 30,
    pinAY: 78,
    pinBX: 37,
    pinBY: 78,
  },
  {
    name: "헬륨(N5)",
    engName: "HE(N5)",
    code: "HE(N5)",
    color: "#06b6d4",
    pinAX: 45,
    pinAY: 78,
    pinBX: 52,
    pinBY: 78,
  },
  {
    name: "아르곤(N5)",
    engName: "AR(N5)",
    code: "AR(N5)",
    color: "#3b82f6",
    pinAX: 60,
    pinAY: 78,
    pinBX: 67,
    pinBY: 78,
  },
  {
    name: "산소(N5)",
    engName: "O2(N5)",
    code: "O2(N5)",
    color: "#6366f1",
    pinAX: 75,
    pinAY: 78,
    pinBX: 82,
    pinBY: 78,
  },
  // 6~10번: 메탄(N5/N35), 수소(n5), 혼합가스(Ar+H2), 아세틸렌(N5)
  {
    name: "메탄(N5)",
    engName: "CH4(N5)",
    code: "CH4(N5)",
    color: "#ef4444",
    pinAX: 27,
    pinAY: 43,
    pinBX: 34,
    pinBY: 43,
  },
  {
    name: "메탄(N35)",
    engName: "CH4(N35)",
    code: "CH4(N35)",
    color: "#f97316",
    pinAX: 41,
    pinAY: 43,
    pinBX: 48,
    pinBY: 43,
  },
  {
    name: "수소(N5)",
    engName: "H2(N5)",
    code: "H2(N5)",
    color: "#eab308",
    pinAX: 55,
    pinAY: 43,
    pinBX: 62,
    pinBY: 43,
  },
  {
    name: "혼합가스(Ar+H2)",
    engName: "MIX(AR+H2)",
    code: "MIX(AR+H2)",
    color: "#84cc16",
    pinAX: 69,
    pinAY: 43,
    pinBX: 76,
    pinBY: 43,
  },
  {
    name: "아세틸렌(N5)",
    engName: "C2H2(N5)",
    code: "C2H2(N5)",
    color: "#ec4899",
    pinAX: 83,
    pinAY: 43,
    pinBX: 90,
    pinBY: 43,
  },
  // 11번: 별도 H2 저장소
  {
    name: "수소(저장소)",
    engName: "H2(저장소)",
    code: "H2(저장소)",
    color: "#a855f7",
    pinAX: 20,
    pinAY: 16,
    pinBX: 30,
    pinBY: 16,
  },
];

function createDefaultChannelConfigs() {
  return Array.from({ length: CHANNEL_COUNT }, (_, idx) => {
    const chId = idx + 1;
    const bankIdx = Math.floor(idx / 2);
    const side = idx % 2 === 0 ? "A" : "B";
    const gas = GAS_LIST[bankIdx];
    const isAcetylene = bankIdx === 9; // 10번 뱅크(CH-19, CH-20): C2H2 아세틸렌 용해가스 안전 규격(만충 25bar, 교체 5bar)
    return {
      id: chId,
      bankId: `BANK-${String(bankIdx + 1).padStart(2, "0")}`,
      side,
      name: `CH-${String(chId).padStart(2, "0")} [${side}]`,
      gasName: gas.name,
      gasEngName: gas.engName,
      gasCode: gas.code,
      color: gas.color,
      maxBar: isAcetylene ? 25.0 : 150.0,
      // v2.30: 뱅크별 압력센서 측정 상한 — 상부 1~5번 160.0 bar / 하부 6~11번 206.7 bar
      sensorMaxBar: bankIdx >= 0 && bankIdx <= 4 ? 160.0 : 206.7,
      warnBar: isAcetylene ? 8.0 : 35.0,
      dangerBar: isAcetylene ? 5.0 : 7.0,
      calibrationOffset: 0.0,
      pinX: side === "A" ? gas.pinAX : gas.pinBX,
      pinY: side === "A" ? gas.pinAY : gas.pinBY,
      operationStatus: "NORMAL", // 소진경보(단독) 모드의 실린더 운영 상태: 정상운영
    };
  });
}

function createDefaultBankConfigs() {
  return Array.from({ length: BANK_COUNT }, (_, idx) => {
    const bankNum = idx + 1;
    const gas = GAS_LIST[idx];
    const isAcetylene = idx === 9; // 10번 뱅크: 아세틸렌 용해가스 전용 안전 임계치 (교체압력 5.0 bar)
    return {
      id: `BANK-${String(bankNum).padStart(2, "0")}`,
      bankNumber: bankNum,
      gasName: gas.name,
      gasEngName: gas.engName,
      gasCode: gas.code,
      chA: idx * 2 + 1,
      chB: idx * 2 + 2,
      activeSide: "A", // 현재 주 공급 실린더 ("A" 또는 "B")
      mode: 1, // 0: Auto, 1: Smart AI (기본), 2: Dual, 3: Moni
      switchPressureBar: isAcetylene ? 5.0 : 7.0, // 교체(절체) 기준 압력 (일반 7.0 bar / 아세틸렌 5.0 bar)
      hysteresisBar: isAcetylene ? 1.0 : 2.0, // Standby 유효 판정 히스테리시스 (bar)
      warnPressureBar: isAcetylene ? 8.0 : 35.0, // 예고(주의) 기준 압력 (bar)
      runTimeSec: 5.0, // RUN Time (4.0 ~ 6.0s, 0.1단위)
      mxFixedSec: 2.5, // Auto 모드 고정 지연시간 MX (초)
      computedAiN: 1.8, // Smart AI 실시간 산출 지연시간 N (초)
      outputVoltage: 13.5, // 밸브 구동 출력전압 (12.0 ~ 15.0V, 0.1단위)
      cabinetStartMode: "A", // 하단 5개 외부 캐비닛(6~10번) 시작 뱅크: "A" A 공급중 | "B" B 공급중 | "AUTO_FIND" 찾는 중
    };
  });
}

// 마이그레이션 SQL 순번 실행 및 22채널(11뱅크) 자동 마이그레이션/시딩
function initDatabase() {
  const migrationsDir = path.join(process.cwd(), "db", "migrations");
  if (fs.existsSync(migrationsDir)) {
    const sqlFiles = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith(".sql"))
      .sort();
    for (const file of sqlFiles) {
      const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
      db.exec(sql);
    }
  }

  const defaultChannels = createDefaultChannelConfigs();
  const defaultBanks = createDefaultBankConfigs();

  const getSettingStmt = db.prepare(
    "SELECT value FROM system_settings WHERE key = ? AND is_deleted = 0"
  );
  const upsertSettingStmt = db.prepare(`
    INSERT INTO system_settings (key, value, updated_at, is_deleted)
    VALUES (?, ?, datetime('now', 'localtime'), 0)
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updated_at = datetime('now', 'localtime'),
      is_deleted = 0
  `);

  const existingChRow = getSettingStmt.get("channel_configs");
  let needResetTo22 = !existingChRow;
  if (existingChRow) {
    try {
      const parsed = JSON.parse(existingChRow.value);
      // 22채널이 아니거나 이전 임시 가스명(SiH4 등)으로 되어 있으면 현장 도면 가스명으로 자동 업데이트
      if (
        !Array.isArray(parsed) ||
        parsed.length !== CHANNEL_COUNT ||
        (parsed[0] && parsed[0].gasCode === "H2")
      ) {
        needResetTo22 = true;
      }
    } catch {
      needResetTo22 = true;
    }
  }

  if (needResetTo22) {
    upsertSettingStmt.run("channel_configs", JSON.stringify(defaultChannels));
    upsertSettingStmt.run("bank_configs", JSON.stringify(defaultBanks));
    upsertSettingStmt.run(
      "fa_preset",
      JSON.stringify({
        savedAt: new Date().toISOString(),
        channelConfigs: defaultChannels,
        bankConfigs: defaultBanks,
      })
    );
  } else {
    if (!getSettingStmt.get("bank_configs")) {
      upsertSettingStmt.run("bank_configs", JSON.stringify(defaultBanks));
    }
    if (!getSettingStmt.get("fa_preset")) {
      upsertSettingStmt.run(
        "fa_preset",
        JSON.stringify({
          savedAt: new Date().toISOString(),
          channelConfigs: defaultChannels,
          bankConfigs: defaultBanks,
        })
      );
    }

    // [안전 보정 마이그레이션] 구 순서(1번!=N2(N5)) 또는 아세틸렌(10번 뱅크) 임계치 미적용 시 새 표준 순서 및 교체압력(7bar/아세틸렌 5bar)으로 자동 보정 (영점 보정값 보존)
    //  ★ 임계치 자동 덮어쓰기는 "최초 1회"만 실행합니다. (acetylene_threshold_migrated_v1 플래그)
    //    기존에는 매 시작 시 savedChs[18].maxBar > 30 이면 CH-19/20을 25/8/5로 강제 덮어써,
    //    사용자가 저장한 임계값(예: 25 → 90)이 SW 재시작 때 25로 원복되는 문제가 있었습니다.
    const thresholdMigrationDone = Boolean(
      getSettingStmt.get("acetylene_threshold_migrated_v1")
    );
    try {
      const savedChs = JSON.parse(getSettingStmt.get("channel_configs").value);
      const isLegacyOrder =
        Array.isArray(savedChs) &&
        savedChs.length === CHANNEL_COUNT &&
        (savedChs[0]?.gasCode !== "N2(N5)" || !savedChs[0]?.gasEngName);
      if (isLegacyOrder) {
        const migratedChs = defaultChannels.map((defCh, idx) => ({
          ...defCh,
          calibrationOffset: Number(savedChs[idx]?.calibrationOffset || 0.0),
        }));
        upsertSettingStmt.run("channel_configs", JSON.stringify(migratedChs));
      } else if (
        !thresholdMigrationDone &&
        Array.isArray(savedChs) &&
        savedChs[18] &&
        Number(savedChs[18].maxBar) > 30 &&
        // 구 버전의 일반 고압가스 기본값(150/35/7)이 아세틸렌 뱅크에 그대로 남아 있는 경우에만 보정
        // (사용자가 직접 입력해 저장한 임계값은 건드리지 않음)
        Number(savedChs[18].dangerBar) >= 7 &&
        Number(savedChs[18].warnBar) >= 30
      ) {
        const patchedChs = savedChs.map((ch) =>
          ch.id === 19 || ch.id === 20
            ? { ...ch, maxBar: 25.0, warnBar: 8.0, dangerBar: 5.0 }
            : ch
        );
        upsertSettingStmt.run("channel_configs", JSON.stringify(patchedChs));
      }
      const savedBksRow = getSettingStmt.get("bank_configs");
      if (savedBksRow) {
        const savedBks = JSON.parse(savedBksRow.value);
        const isLegacyBankOrder =
          Array.isArray(savedBks) &&
          savedBks.length === BANK_COUNT &&
          (savedBks[0]?.gasCode !== "N2(N5)" || !savedBks[0]?.gasEngName);
        if (isLegacyBankOrder) {
          const migratedBks = defaultBanks.map((defBk, idx) => ({
            ...defBk,
            mode: savedBks[idx]?.mode ?? defBk.mode,
            activeSide: savedBks[idx]?.activeSide ?? defBk.activeSide,
          }));
          upsertSettingStmt.run("bank_configs", JSON.stringify(migratedBks));
        } else if (
          !thresholdMigrationDone &&
          Array.isArray(savedBks) &&
          savedBks[9] &&
          Number(savedBks[9].switchPressureBar) > 10 &&
          // 구 버전 일반 기본값(교체 7bar/예고 35bar)이 남아 있는 경우에만 보정
          Number(savedBks[9].warnPressureBar) >= 20
        ) {
          const patchedBks = savedBks.map((bk) =>
            bk.bankNumber === 10
              ? { ...bk, switchPressureBar: 5.0, hysteresisBar: 1.0, warnPressureBar: 8.0 }
              : bk
          );
          upsertSettingStmt.run("bank_configs", JSON.stringify(patchedBks));
        }
      }
    } catch {}
  }

  // [v2.30 마이그레이션] 기존 채널 설정에 뱅크별 압력센서 상한(sensorMaxBar)이 없거나 값이 다르면 채워 넣습니다.
  //  · 상부 1~5번 뱅크 160.0 bar / 하부 6~11번 뱅크 206.7 bar (plc-address-map.js 와 동일한 하드웨어 상한)
  try {
    const chRow = getSettingStmt.get("channel_configs");
    if (chRow) {
      const parsedChs = JSON.parse(chRow.value);
      if (Array.isArray(parsedChs) && parsedChs.length === CHANNEL_COUNT) {
        let changed = false;
        const patched = parsedChs.map((ch, idx) => {
          const expected = idx < 10 ? 160.0 : 206.7; // idx 0~9 = 1~5번 뱅크, idx 10~21 = 6~11번 뱅크
          if (Number(ch.sensorMaxBar) !== expected) {
            changed = true;
            return { ...ch, sensorMaxBar: expected };
          }
          return ch;
        });
        if (changed) upsertSettingStmt.run("channel_configs", JSON.stringify(patched));
      }
    }
  } catch {}

  // 최초 1회 마이그레이션 완료 표시 (이후 사용자가 저장한 임계값은 재시작해도 그대로 유지)
  if (!getSettingStmt.get("acetylene_threshold_migrated_v1")) {
    upsertSettingStmt.run(
      "acetylene_threshold_migrated_v1",
      JSON.stringify({ migratedAt: new Date().toISOString() })
    );
  }

  if (!getSettingStmt.get("floorplan_bg")) {
    upsertSettingStmt.run("floorplan_bg", JSON.stringify({ dataUrl: "" }));
  }
  // 주의: 관리자 PIN은 평문 저장을 금지하며 server/lib/security.js에서 단방향 해시(admin_pin_hash)로 안전 초기화합니다.

  // 초기 목업(Mock) 이력 데이터 시딩 (빈 화면 방지 및 즉시 시연 지원)
  const auditCount = db.prepare("SELECT COUNT(*) as cnt FROM audit_logs").get().cnt;
  if (auditCount === 0) {
    const now = new Date();
    const ym = now.toISOString().slice(0, 7);
    const ts = now.toISOString().replace("T", " ").slice(0, 19);

    const insertAudit = db.prepare(`
      INSERT INTO audit_logs (timestamp, actor, action_type, target, detail)
      VALUES (?, ?, ?, ?, ?)
    `);
    insertAudit.run(ts, "SYSTEM", "BOOT", "ACSC-SERVER", "ACSC 22채널 스마트 관제 브릿지 서버 및 SQLite WAL 엔진 기동 완료");
    insertAudit.run(ts, "SMART-AI", "MODE_INIT", "BANK-01~11", "11뱅크(가스캐비넷 5CH + 오토체인지 6CH) Smart AI 스위칭 엔진 활성화");

    const insertRep = db.prepare(`
      INSERT INTO cylinder_replacements (timestamp, year_month, channel_id, gas_name, prev_pressure, new_pressure, delta_pressure)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    insertRep.run(ts, ym, 1, "P-CH4 [CH4(N5)] 고순도메탄", 7.2, 149.8, 142.6);
    insertRep.run(ts, ym, 11, "P-N2 [N2(N5)] 고순도질소", 9.5, 148.0, 138.5);

    const insertLeak = db.prepare(`
      INSERT INTO leak_test_logs (timestamp, channel_id, gas_name, duration_sec, start_pressure, end_pressure, delta_pressure, threshold_bar, result, inspector)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertLeak.run(ts, 1, "P-CH4 [CH4(N5)] 고순도메탄", 60, 120.0, 119.9, 0.1, 0.2, "PASS", "ADMIN");
  }
}

initDatabase();

function getSetting(key, fallback = null) {
  const row = db
    .prepare("SELECT value FROM system_settings WHERE key = ? AND is_deleted = 0")
    .get(key);
  if (!row) return fallback;
  try {
    return JSON.parse(row.value);
  } catch {
    return row.value;
  }
}

function setSetting(key, valueObj) {
  const payload = typeof valueObj === "string" ? valueObj : JSON.stringify(valueObj);
  db.prepare(`
    INSERT INTO system_settings (key, value, updated_at, is_deleted)
    VALUES (?, ?, datetime('now', 'localtime'), 0)
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updated_at = datetime('now', 'localtime'),
      is_deleted = 0
  `).run(key, payload);
}

function logAudit(actor, actionType, target, detail) {
  const ts = new Date().toISOString().replace("T", " ").slice(0, 19);
  db.prepare(`
    INSERT INTO audit_logs (timestamp, actor, action_type, target, detail)
    VALUES (?, ?, ?, ?, ?)
  `).run(ts, actor, actionType, detail ? target : "SYSTEM", detail || "");
}

module.exports = {
  db,
  DB_PATH,
  LOGS_DIR,
  BACKUP_DIR,
  CHANNEL_COUNT,
  BANK_COUNT,
  getSetting,
  setSetting,
  logAudit,
  createDefaultChannelConfigs,
  createDefaultBankConfigs,
};
