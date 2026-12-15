/**
 * 전자결재 양식 스키마(모바일) — 웹 `frontend/lib/approval/fields.ts` 의 클라이언트 안전 정의를 옮긴 것.
 * ⚠ 웹 스키마가 바뀌면 여기도 같이 바꾼다(필드 타입이 갈라지면 같은 양식이 두 앱에서 다르게 보인다).
 */

export const APPROVAL_FIELD_TYPES = [
  'text',
  'multitext',
  'number',
  'currency',
  'select',
  'radio',
  'checkbox',
  'date',
  'time',
  'time_range',
  'period',
  'user_select',
  'dept_select',
  'company_select',
  'contract_select',
  'contact_select',
  'leave_type',
  'asset_select',
  'table',
  'static',
] as const;
export type ApprovalFieldType = (typeof APPROVAL_FIELD_TYPES)[number];

export interface ApprovalFillRule {
  source: string;
  target: string;
}

/** time_range 필드 값 — 시작·종료 시각을 각각 HH:MM 으로 저장한다(웹과 동일 구조). */
export interface ApprovalTimeRange {
  start?: string;
  end?: string;
  /** 익일 야간 — 체크했을 때만 종료가 시작보다 이른(자정을 넘기는) 시간을 받는다(웹과 동일, 2026-10-31). */
  overnight?: boolean;
}

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** 구버전 자유 텍스트("18:00 ~ 19:30")까지 받아 {start,end} 로 정규화. */
export function parseTimeRange(value: unknown): ApprovalTimeRange {
  if (value && typeof value === 'object') {
    const v = value as Record<string, unknown>;
    const norm = (x: unknown) => {
      const s = String(x ?? '').trim();
      return HHMM_RE.test(s) ? s : '';
    };
    return { start: norm(v.start), end: norm(v.end), ...(v.overnight === true ? { overnight: true } : {}) };
  }
  const s = String(value ?? '').trim();
  if (!s) return {};
  const m = /(\d{1,2})\s*[:시]?\s*(\d{2})?\s*[~\-–—]\s*(\d{1,2})\s*[:시]?\s*(\d{2})?/.exec(s);
  if (!m) return {};
  const hm = (h: string, mi?: string) => {
    const hh = Number(h);
    const mm = Number(mi ?? '0');
    if (!Number.isFinite(hh) || hh > 23 || mm > 59) return '';
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  };
  return { start: hm(m[1], m[2]), end: hm(m[3], m[4]) };
}

/** 시간 범위의 길이(분) — 종료가 시작보다 이르면 자정을 넘긴 근무로 본다. */
export function timeRangeMinutes(value: unknown, opts?: { strict?: boolean }): number | null {
  const { start, end, overnight } = parseTimeRange(value);
  if (!start || !end) return null;
  const toMin = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
  const diff = toMin(end) - toMin(start);
  if (diff > 0) return diff;
  // strict(기안 입력): 자정 넘김은 익일 야간 체크가 있을 때만. 구문서 표시는 예전 해석 유지(웹과 동일).
  if (opts?.strict) return overnight && diff < 0 ? diff + 24 * 60 : null;
  return diff + 24 * 60;
}

/** 기안 입력 오류 — 시작·종료가 다 있는데 strict 계산이 안 되는 경우(익일 야간 미체크로 종료가 이르거나 같음). */
export function timeRangeInvalid(value: unknown): boolean {
  const { start, end } = parseTimeRange(value);
  return !!start && !!end && timeRangeMinutes(value, { strict: true }) == null;
}

/** 표시용 "HH:MM ~ HH:MM". */
export function timeRangeText(value: unknown): string {
  const { start, end, overnight } = parseTimeRange(value);
  if (start && end) return `${start} ~ ${overnight ? '익일 ' : ''}${end}`;
  return start || end || '';
}

export interface ApprovalTableColumn {
  key: string;
  label: string;
  type: string;
  options?: string[];
}

export interface ApprovalFieldDef {
  key: string;
  label: string;
  type: ApprovalFieldType;
  required?: boolean;
  options?: string[];
  placeholder?: string;
  /** static 안내문 본문 */
  content?: string;
  row: number;
  span?: number;
  tableColumns?: ApprovalTableColumn[];
  minRows?: number;
  sumColumn?: string;
  /** user_select 복수 선택 */
  multiple?: boolean;
  fillMap?: ApprovalFillRule[];
  /** asset_select 자산 종류 필터 */
  assetKind?: string;
  /** period 단일 날짜 입력(to=from 저장) — 초과근무 신청처럼 1일 1건인 양식 */
  singleDay?: boolean;
  /** 조건부 표시 — key 필드 값이 values 중 하나일 때만 보인다(웹과 동일, 2026-12-15 단축근무신청). */
  showWhen?: ApprovalShowWhen;
}

export interface ApprovalShowWhen {
  key: string;
  values: string[];
}

/** 필드가 지금 값에서 보이는가 — 기준 필드가 숨으면 함께 숨는다(웹 isFieldVisible 과 동일). */
export function isFieldVisible(
  f: { key: string; showWhen?: ApprovalShowWhen },
  fields: { key: string; showWhen?: ApprovalShowWhen }[],
  values: Record<string, unknown>,
  depth = 0,
): boolean {
  const cond = f.showWhen;
  if (!cond || !Array.isArray(cond.values)) return true;
  if (depth > 8) return false;
  const src = fields.find((x) => x.key === cond.key);
  if (!src || !isFieldVisible(src, fields, values, depth + 1)) return false;
  const v = values[cond.key];
  const picked = Array.isArray(v) ? v.map(String) : [String(v ?? '')];
  return picked.some((p) => cond.values.includes(p));
}

/** 지금 값에서 보이는 필드만. */
export function visibleFields<T extends { key: string; showWhen?: ApprovalShowWhen }>(fields: T[], values: Record<string, unknown>): T[] {
  return fields.filter((f) => isFieldVisible(f, fields, values));
}

export interface ApprovalForm {
  formId: string;
  folderId: string | null;
  name: string;
  description: string | null;
  fields: ApprovalFieldDef[];
  /** 관리자가 양식별로 지정하는 모바일 기안 허용 플래그(approval_forms.mobile_allowed). */
  mobileAllowed: boolean;
  useYn: boolean;
  sortOrder: number;
}

/** 양식 목록 응답의 요약 항목(fields 포함 — 모바일 상신 가능 판정에 필요). */
export interface ApprovalFormSummary extends ApprovalForm {}

export interface LineStep {
  stepType: 'agree' | 'approve';
  assigneeUserId: string;
  assigneeName?: string | null;
  assigneePosition?: string | null;
}

export interface LinePreset {
  presetId: string;
  name: string;
  steps: LineStep[];
}

/**
 * 모바일에서 상신할 수 있는 양식인가.
 *
 * ① 서버 플래그 `mobileAllowed` — 공문·견적서처럼 전용 작성 화면이 있는 양식은 이미 0 으로 시드돼 있다.
 * ② `table` 필드가 있는 양식(지출결의·출장보고서 등) — 행·열 편집은 모바일에서 열화되므로
 *    승인·참조만 하고 상신은 웹에서 한다(2026-08-06 사용자 확정).
 *
 * ⚠ 양식 ID 를 하드코딩하지 않는다 — 관리자가 빌더에서 양식을 바꾸면 어긋난다.
 */
export function draftableOnMobile(form: Pick<ApprovalForm, 'mobileAllowed' | 'fields'>): boolean {
  if (!form.mobileAllowed) return false;
  return !(form.fields ?? []).some((f) => f.type === 'table');
}

/** 상신을 막는 이유(선택 화면 안내문). */
export function undraftableReason(form: Pick<ApprovalForm, 'mobileAllowed' | 'fields'>): string | null {
  if (!form.mobileAllowed) return '웹 전용 양식입니다';
  if ((form.fields ?? []).some((f) => f.type === 'table')) return '표 입력이 있어 웹에서 작성합니다';
  return null;
}

/** 자주 쓰는 양식 — 선택 화면 상단 고정(2026-08-06 사용자 확정). */
export const PINNED_FORM_IDS = ['frm-biz-trip-request', 'frm-leave-request', 'frm-overtime-request'];
