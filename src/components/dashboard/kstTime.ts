/**
 * 파일명: src/components/dashboard/kstTime.ts
 * 역할: 브릿지/서버가 주는 시각 문자열을 한국 시간(KST, Asia/Seoul) 기준
 *       "YYYY-MM-DD HH:MM:SS" 로 통일해서 표기하는 헬퍼.
 *
 * 배경:
 *  - plc-ws-bridge 의 lastPollAt · serverTime 은 `new Date().toISOString()` 형식(UTC, ...Z)이라
 *    그대로 자르면 화면에 9시간 이른 시각이 표시된다.
 *  - 패킷 로그 timestamp 등은 이미 KST(+9h) 문자열("YYYY-MM-DD HH:MM:SS.sss", 오프셋 없음)이다.
 *  - 그래서 두 경우를 모두 안전하게 처리한다: 오프셋/Z 가 붙은 값은 KST로 변환하고,
 *    오프셋 없는 값은 이미 KST로 기록된 값으로 보고 그대로 사용한다.
 */

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** UTC epoch 기준 Date 를 KST 문자열로 변환 (한국은 1988년 이후 서머타임 없음) */
function formatFromEpoch(date: Date, withMs: boolean): string {
  const kst = new Date(date.getTime() + KST_OFFSET_MS);
  const iso = kst.toISOString(); // YYYY-MM-DDTHH:MM:SS.sssZ
  const base = `${iso.slice(0, 10)} ${iso.slice(11, 19)}`;
  return withMs ? `${base}.${iso.slice(20, 23)}` : base;
}

export interface KstFormatOptions {
  /** true 이면 밀리초(.SSS)까지 표기. 기본값 false */
  withMs?: boolean;
}

/**
 * 시각 문자열을 KST "YYYY-MM-DD HH:MM:SS[.SSS]" 로 변환한다.
 * - "2026-12-13T09:12:34.567Z"      (UTC)          -> "2026-12-13 18:12:34"
 * - "2026-12-13T09:12:34+09:00"     (KST 오프셋)   -> "2026-12-13 09:12:34"
 * - "2026-12-13 18:12:34.567"       (이미 KST)     -> 그대로 (밀리초는 옵션에 따라 자름)
 * - null/빈 값/해석 불가              -> "-" 또는 원문 그대로
 */
export function toKstString(
  value?: string | number | Date | null,
  options: KstFormatOptions = {}
): string {
  const withMs = Boolean(options.withMs);
  if (value === null || value === undefined || value === "") return "-";

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? "-" : formatFromEpoch(value, withMs);
  }

  if (typeof value === "number") {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? String(value) : formatFromEpoch(d, withMs);
  }

  const text = String(value).trim();
  if (!text) return "-";

  // ISO 8601: 날짜 + 시각 (+ 선택적 밀리초) (+ 선택적 Z/오프셋)
  const iso = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/i.exec(
    text
  );
  if (iso) {
    if (!iso[4]) {
      // 오프셋이 없으면 이미 KST로 기록된 값(패킷 로그 등)으로 보고 그대로 사용
      return withMs && iso[3] ? `${iso[1]} ${iso[2]}${iso[3].slice(0, 4)}` : `${iso[1]} ${iso[2]}`;
    }
    const parsed = new Date(text);
    if (Number.isNaN(parsed.getTime())) return text;
    return formatFromEpoch(parsed, withMs);
  }

  // 날짜만 있는 값(YYYY-MM-DD)은 시각 변환 없이 그대로
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;

  // 그 밖의 형식은 파싱 가능하면 KST로, 아니면 원문 유지
  const fallback = new Date(text);
  if (Number.isNaN(fallback.getTime())) return text;
  return formatFromEpoch(fallback, withMs);
}

/** 현재 시각의 KST 문자열 (기본: 밀리초 포함, 패킷 로그 timestamp 형식과 동일) */
export function kstNowString(options: KstFormatOptions = {}): string {
  return formatFromEpoch(new Date(), options.withMs !== false);
}
