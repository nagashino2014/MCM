/*
 * 단축근무신청(frm-reduced-hours, 399) — 법정 근로시간 단축 사유별 요건 검사(순수 함수, 클라이언트 안전).
 * 기안 화면(안내 칩)·서버 사전검토(precheck — 상신 차단/경고)가 같은 규칙을 쓴다.
 * ⚠ apps/mobile/src/lib/approval/reduced-hours.ts 가 같은 규칙의 사본이다(웹이 원본) — 한쪽을 고치면 다른 쪽도 고친다.
 *
 * 법정 요건(2026-12-15 국가법령정보센터 현행 조문으로 확인 — 근로기준법 시행 2026-12-10 법률 제21784호,
 * 남녀고용평등법 시행 2026-11-27 법률 제21700호·시행령 대통령령 제36816호):
 *  - 임신기: 근로기준법 제74조 제7항·제8항 — 임신 후 12주 이내 또는 32주 이후(2025-02-23 시행, 종전 36주),
 *            유산·조산 위험 질환(시행규칙 제12조의3·별표 3)을 진단받으면 임신 전 기간. 1일 2시간 단축
 *            (1일 근로시간 8시간 미만이면 1일 6시간까지), 임금 삭감 금지. 개시 3일 전까지 신청(시행령 제43조의2).
 *  - 육아기: 남녀고용평등과 일·가정 양립 지원에 관한 법률 제19조의2~4 — 만 12세 이하 또는 초등학교 6학년 이하 자녀,
 *            단축 후 주 15~35시간, 1년(+육아휴직 미사용 기간의 2배 가산), 1회 최소 1개월, 개시 30일 전까지 신청(시행령 제15조).
 *  - 가족돌봄 등: 같은 법 제22조의3 — 가족 돌봄·본인 건강·55세 이상 은퇴 준비·학업, 단축 후 주 15~30시간,
 *            1년 이내(학업 외 사유는 합리적 이유가 있으면 2년 범위에서 1회 연장), 개시 30일 전까지 신청(시행령 제16조의7).
 * 법령 판단은 사람이 한다 — 여기서는 명백한 입력 오류만 막고(block) 법정 범위를 벗어나면 경고(warn)만 한다.
 */

import { parseTimeRange, timeRangeMinutes } from "@/lib/approval/fields";

export const REDUCED_HOURS_FORM_ID = "frm-reduced-hours";

/** 사유 선택지 — 399 양식의 rh_reason options 와 글자가 같아야 한다(showWhen 기준값). */
export const RH_REASON = {
  pregnancy: "임신기 근로시간 단축",
  childcare: "육아기 근로시간 단축",
  family: "가족돌봄 등 근로시간 단축",
  other: "기타(회사 승인 단축)",
} as const;

/** 가족돌봄 등 세부 사유 — family_kind options 와 같아야 한다. */
export const RH_FAMILY_KIND = {
  care: "가족 돌봄",
  health: "본인 건강",
  retire: "은퇴 준비(55세 이상)",
  study: "학업",
} as const;

export const RH_HIGH_RISK_OPTION = "고위험 임신(의사 진단)";

/** 법정 범위 상수 — 개정되면 여기와 399 안내문·도움말(approval.draft-reduced-hours)을 함께 고친다. */
export const RH_RULES = {
  pregnancyEarlyWeeks: 12, // 임신 후 12주 이내
  pregnancyLateWeeks: 32, // 임신 32주 이후(2025-02-23 시행, 종전 36주)
  pregnancyCutMinutes: 120, // 1일 2시간
  childcareWeekly: { min: 15, max: 35 },
  childcareMaxChildAge: 12, // 만 12세 이하(또는 초등학교 6학년 이하)
  familyWeekly: { min: 15, max: 30 },
  /** 신청 기한 — 개시 예정일 며칠 전까지(임신기 시행령 제43조의2, 육아기 제15조, 가족돌봄 제16조의7). */
  leadDays: { pregnancy: 3, childcare: 30, family: 30 },
} as const;

export type RhLevel = "block" | "warn";
export interface RhIssue {
  level: RhLevel;
  message: string;
}

const DAY = 24 * 3600 * 1000;
const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;

function isoDate(v: unknown): string | null {
  const s = String(v ?? "").trim();
  return ISO_RE.test(s) ? s : null;
}
function utc(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}
function periodOf(v: unknown): { from: string | null; to: string | null } {
  const o = v && typeof v === "object" ? (v as { from?: unknown; to?: unknown }) : {};
  return { from: isoDate(o.from), to: isoDate(o.to) };
}
function num(v: unknown): number | null {
  const s = String(v ?? "").replace(/[^\d.]/g, "");
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** 만 나이(기준일 시점). */
export function ageOn(birthIso: string, onIso: string): number {
  const [by, bm, bd] = birthIso.split("-").map(Number);
  const [y, m, d] = onIso.split("-").map(Number);
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}

/**
 * 초등학교 6학년 이하인가 — 만 6세가 된 해의 다음 해 3월 입학 기준으로 6학년이 끝나는 날(입학+6년 2월 말)까지.
 * 출생연도 Y → 입학 Y+7년 3월 → 6학년 종료 Y+13년 2월 말.
 */
export function inElementaryOrYounger(birthIso: string, onIso: string): boolean {
  const by = Number(birthIso.slice(0, 4));
  return utc(onIso) < Date.UTC(by + 13, 2, 1);
}

/** 출산 예정일 기준 임신 경과 일수(예정일 = 280일). */
export function gestationDays(dueIso: string, onIso: string): number {
  return 280 - Math.round((utc(dueIso) - utc(onIso)) / DAY);
}
export function weeksText(days: number): string {
  if (days < 0) return "임신 전";
  return `${Math.floor(days / 7)}주 ${days % 7}일`;
}

/** 기간 길이 "N개월 D일"(종료일 포함). 다우오피스 양식의 "N개월" 칸을 대신한다. */
export function periodLengthText(fromIso: string, toIso: string): string {
  const [fy, fm, fd] = fromIso.split("-").map(Number);
  const end = utc(toIso) + DAY; // 종료일 포함
  let months = 0;
  while (Date.UTC(fy, fm - 1 + months + 1, fd) <= end) months++;
  const days = Math.round((end - Date.UTC(fy, fm - 1 + months, fd)) / DAY);
  if (months === 0) return `${days}일`;
  return days ? `${months}개월 ${days}일` : `${months}개월`;
}
function monthsBetween(fromIso: string, toIso: string): number {
  const [fy, fm, fd] = fromIso.split("-").map(Number);
  const end = utc(toIso) + DAY;
  let months = 0;
  while (Date.UTC(fy, fm - 1 + months + 1, fd) <= end) months++;
  return months;
}

/** 기안 화면 요약 — "기간 3개월 · 1일 2시간 단축" 등. 값이 부족하면 빈 배열. */
export function reducedHoursSummary(values: Record<string, unknown>): string[] {
  const out: string[] = [];
  const p = periodOf(values.rh_period);
  if (p.from && p.to && utc(p.to) >= utc(p.from)) out.push(`단축 기간 ${periodLengthText(p.from, p.to)}`);
  const before = timeRangeMinutes(values.hours_before, { strict: true });
  const after = timeRangeMinutes(values.hours_after, { strict: true });
  if (before != null && after != null && before > after) {
    const cut = before - after;
    out.push(`1일 ${cut % 60 ? `${Math.floor(cut / 60)}시간 ${cut % 60}분` : `${cut / 60}시간`} 단축`);
  }
  const reason = String(values.rh_reason ?? "");
  const due = isoDate(values.due_date);
  if (reason === RH_REASON.pregnancy && due && p.from && p.to) {
    out.push(`임신 ${weeksText(gestationDays(due, p.from))} ~ ${weeksText(gestationDays(due, p.to))}`);
  }
  return out;
}

/**
 * 사유별 요건 검사 — block = 상신 불가(명백한 입력 오류), warn = 법정 범위 밖(확인 후 상신 가능).
 * checkEvidence: 증빙 첨부(field_values.file_attachments) 누락 경고 — 저장된 문서를 보는 서버 사전검토만 켠다
 * (기안 화면은 첨부를 따로 들고 있어 입력 중에 경고가 늘 떠 있게 된다).
 * today(YYYY-MM-DD, KST): 주면 법정 신청 기한(개시 며칠 전)을 넘겼는지 안내한다.
 */
export function reducedHoursIssues(
  values: Record<string, unknown>,
  opts?: { checkEvidence?: boolean; today?: string },
): RhIssue[] {
  const issues: RhIssue[] = [];
  const reason = String(values.rh_reason ?? "");
  const p = periodOf(values.rh_period);
  const hasPeriod = !!(p.from && p.to);
  if (hasPeriod && utc(p.to!) < utc(p.from!)) issues.push({ level: "block", message: "단축 기간의 종료일이 시작일보다 빠릅니다." });
  const periodOk = hasPeriod && utc(p.to!) >= utc(p.from!);

  const before = timeRangeMinutes(values.hours_before, { strict: true });
  const after = timeRangeMinutes(values.hours_after, { strict: true });
  const bothHours = parseTimeRange(values.hours_before).start && parseTimeRange(values.hours_after).start;
  if (bothHours && before != null && after != null && after >= before) {
    issues.push({ level: "block", message: "단축 후 근무시간이 기존 근무시간보다 짧아야 합니다." });
  }
  const cut = before != null && after != null && before > after ? before - after : null;

  const weekly = num(values.weekly_hours_after);
  const weeklyRange = (r: { min: number; max: number }, law: string) => {
    if (weekly == null) return;
    if (weekly < r.min || weekly > r.max) {
      issues.push({ level: "warn", message: `${law}은 단축 후 주 ${r.min}~${r.max}시간이어야 합니다(입력 ${weekly}시간).` });
    }
  };

  if (reason === RH_REASON.pregnancy) {
    if (cut != null && cut > RH_RULES.pregnancyCutMinutes) {
      issues.push({ level: "warn", message: "임신기 근로시간 단축은 1일 2시간입니다. 2시간을 넘는 단축은 회사와 따로 합의한 것으로 봅니다." });
    }
    const due = isoDate(values.due_date);
    const confirmed = isoDate(values.pregnancy_confirmed_on);
    if (confirmed && due && utc(confirmed) > utc(due)) issues.push({ level: "block", message: "임신 확인일이 출산 예정일보다 늦습니다." });
    if (due && p.to && utc(p.to) > utc(due)) {
      issues.push({ level: "warn", message: "단축 기간이 출산 예정일을 넘습니다. 출산 뒤에는 출산전후휴가로 이어집니다." });
    }
    const highRisk = Array.isArray(values.high_risk) && values.high_risk.map(String).includes(RH_HIGH_RISK_OPTION);
    if (due && periodOk && !highRisk) {
      const s = gestationDays(due, p.from!);
      const e = gestationDays(due, p.to!);
      const early = RH_RULES.pregnancyEarlyWeeks * 7;
      const late = RH_RULES.pregnancyLateWeeks * 7;
      const within = e <= early || s >= late;
      if (!within) {
        issues.push({
          level: "warn",
          message: `신청 기간(임신 ${weeksText(s)} ~ ${weeksText(e)})에 임신 12주 이내·32주 이후가 아닌 기간이 있습니다. 고위험 임신이면 [고위험 임신]을 체크하세요.`,
        });
      }
    }
  } else if (reason === RH_REASON.childcare) {
    const birth = isoDate(values.child_birth);
    if (birth && p.from) {
      if (utc(birth) > utc(p.from)) {
        // 출생 전 신청은 법정 육아기 단축이 아니다
        issues.push({ level: "block", message: "자녀 생년월일이 단축 시작일보다 늦습니다." });
      } else if (ageOn(birth, p.from) > RH_RULES.childcareMaxChildAge && !inElementaryOrYounger(birth, p.from)) {
        issues.push({ level: "warn", message: "육아기 근로시간 단축은 만 12세 이하 또는 초등학교 6학년 이하 자녀가 대상입니다." });
      }
    }
    weeklyRange(RH_RULES.childcareWeekly, "육아기 근로시간 단축");
    if (periodOk && monthsBetween(p.from!, p.to!) < 1) {
      issues.push({ level: "warn", message: "육아기 근로시간 단축은 한 번에 1개월 이상 써야 합니다." });
    }
    if (periodOk && utc(p.to!) >= utc(addYears(p.from!, 1))) {
      issues.push({ level: "warn", message: "1년을 넘는 기간은 육아휴직을 쓰지 않은 기간만큼(2배) 늘어난 부분입니다. 인사 담당자가 남은 기간을 확인합니다." });
    }
  } else if (reason === RH_REASON.family) {
    weeklyRange(RH_RULES.familyWeekly, "가족돌봄 등 근로시간 단축");
    if (periodOk && utc(p.to!) >= utc(addYears(p.from!, 1))) {
      issues.push({
        level: "warn",
        message:
          String(values.family_kind ?? "") === RH_FAMILY_KIND.study
            ? "학업 사유의 근로시간 단축은 1년 이내이며 연장할 수 없습니다."
            : "가족돌봄 등 근로시간 단축은 1년 이내이며, 합리적 이유가 있을 때만 2년 범위에서 한 번 연장할 수 있습니다.",
      });
    }
  } else if (reason === RH_REASON.other) {
    if (!hasText(values.detail)) issues.push({ level: "block", message: "기타 사유는 상세 내용에 단축 사유를 적어 주세요." });
  }

  // 법정 신청 기한 — 늦어도 신청은 받는다(사업주가 개시일을 정하거나 합의로 허용). 안내만 한다.
  const lead =
    reason === RH_REASON.pregnancy ? RH_RULES.leadDays.pregnancy
    : reason === RH_REASON.childcare ? RH_RULES.leadDays.childcare
    : reason === RH_REASON.family ? RH_RULES.leadDays.family
    : null;
  const today = opts?.today && ISO_RE.test(opts.today) ? opts.today : null;
  if (lead != null && today && p.from && Math.round((utc(p.from) - utc(today)) / DAY) < lead) {
    issues.push({ level: "warn", message: `${reason}은 시작일 ${lead}일 전까지 신청하는 것이 원칙입니다. 늦은 신청은 회사가 시작일을 조정할 수 있습니다.` });
  }

  // 법정 사유는 증빙이 필요하다(55세 이상 은퇴 준비는 나이로 확인하므로 제외).
  const needsEvidence =
    reason === RH_REASON.pregnancy ||
    reason === RH_REASON.childcare ||
    (reason === RH_REASON.family && String(values.family_kind ?? "") !== RH_FAMILY_KIND.retire);
  const attached = Array.isArray(values.file_attachments) && values.file_attachments.length > 0;
  if (opts?.checkEvidence && needsEvidence && !attached) {
    issues.push({ level: "warn", message: "증빙 서류가 첨부되지 않았습니다. 기안 화면의 첨부서류에 올려 주세요(사유별 서류는 양식의 근거 안내 참고)." });
  }
  return issues;
}

function addYears(iso: string, n: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y + n, m - 1, d));
  return dt.toISOString().slice(0, 10);
}

/** 본문 편집기(multitext) 값에 글자가 있는가 — HTML 태그·공백만 있으면 빈 값. */
function hasText(v: unknown): boolean {
  return String(v ?? "").replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").trim() !== "";
}
