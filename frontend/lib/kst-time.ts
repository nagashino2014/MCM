/**
 * 시각 문자열 → 한국 시간(KST) 표시 (12-01 사용자 요청: 메일·결재 시각이 실제보다 9시간 늦게 찍힘)
 *
 * 메일·결재 등은 `new Date().toISOString()`(UTC, 끝이 Z)을 text 열에 저장한다.
 * 이것을 `s.slice(0, 16)` 처럼 잘라 보여 주면 UTC 벽시계가 나와 9시간 늦어지고,
 * 00~09시(KST) 사이 기록은 날짜까지 하루 전으로 보인다.
 * 서버(ECS, TZ=UTC)에서 `getHours()` 로 만든 문구도 같은 이유로 틀린다.
 *
 * - 오프셋이 붙은 시각(Z·+09:00·+0000·+00)은 KST 로 바꾼다.
 * - 오프셋 없는 문자열(이미 KST 벽시계로 저장된 값, 날짜만 있는 값)은 그대로 둔다.
 * 한국은 서머타임이 없어 +9시간 고정으로 계산한다(실행 환경 시간대와 무관).
 */

const KST_OFFSET_MS = 9 * 3600 * 1000;
const HAS_OFFSET = /\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?\s*(?:[zZ]|[+-]\d{2}(?::?\d{2})?)$/;

/** → KST 벽시계 "YYYY-MM-DDTHH:MM:SS"(오프셋 없는 입력은 원문). */
export function toKstWall(s: string | null | undefined): string {
  if (!s) return "";
  const t = String(s).trim();
  if (!HAS_OFFSET.test(t)) return t;
  const iso = t.replace(" ", "T").replace(/\s+/g, "").replace(/([+-]\d{2}):?(\d{2})?$/, (_m, h: string, m?: string) => `${h}:${m ?? "00"}`);
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return t;
  return new Date(ms + KST_OFFSET_MS).toISOString().slice(0, 19);
}

/** → "YYYY-MM-DD HH:MM" (KST). */
export function kstDateTime(s: string | null | undefined): string {
  return toKstWall(s).slice(0, 16).replace("T", " ");
}

/** → "YYYY-MM-DD" (KST). */
export function kstDate(s: string | null | undefined): string {
  return toKstWall(s).slice(0, 10);
}

/** Date → KST 벽시계 각 부분(서버에서 문구를 만들 때). */
export function kstParts(d: Date): { year: number; month: number; day: number; hour: number; minute: number } {
  const k = new Date(d.getTime() + KST_OFFSET_MS);
  return { year: k.getUTCFullYear(), month: k.getUTCMonth() + 1, day: k.getUTCDate(), hour: k.getUTCHours(), minute: k.getUTCMinutes() };
}
