/*
 * 전자결재 필드 스키마 정의 — 클라이언트 안전 모듈(DB 의존 없음).
 * 서버 store(lib/approval/forms.ts)와 화면(렌더러·빌더)이 공유한다.
 * ⚠ 여기에 서버 전용 import(db 등)를 추가하지 말 것 — 클라이언트 번들에 pg 가 끌려 들어간다.
 */

export const APPROVAL_FIELD_TYPES = [
  "text",
  "multitext",
  "number",
  "currency",
  "select",
  "radio",
  "checkbox",
  "date",
  "time",
  "time_range",
  "period",
  "user_select",
  "dept_select",
  "company_select",
  "contract_select",
  "contact_select",
  "leave_type",
  "asset_select",
  "table",
  "static",
] as const;
export type ApprovalFieldType = (typeof APPROVAL_FIELD_TYPES)[number];


// 휴가 종류(leave_type) 규정 카탈로그는 DB 관리로 분리되어 lib/approval/leave-types.ts 에 있다
// (규정 변경 대비 — 관리자가 /approval/leave-types 에서 편집). 렌더러·leave.ts 는 그 모듈을 쓴다.

/**
 * time_range 필드 값 — 시작·종료 시각을 각각 HH:MM 으로 나눠 저장한다.
 * (구버전 text 필드의 "18:00 ~ 19:30" 자유 입력은 사람마다 형식이 달라 집계가 불가능했다.)
 */
export interface ApprovalTimeRange {
  start?: string;
  end?: string;
  /**
   * 익일 야간(자정을 넘겨 다음 날까지 이어지는 근무) — 기안자가 근무일 옆 [익일 야간]을 체크했을 때만 true.
   * 체크하지 않았는데 종료가 시작보다 이르면 입력 실수로 본다(2026-10-31: 18:00~12:00 이 18시간으로 계산됐다).
   * 이 표시가 없던 구문서는 예전처럼 자정 넘김으로 해석한다(아래 timeRangeMinutes 의 strict 참고).
   */
  overnight?: boolean;
}

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** 자유 텍스트("18:00~19:30", "1800 ~ 1930" 등)까지 받아 {start,end} 로 정규화. 파싱 실패분은 빈 값. */
export function parseTimeRange(value: unknown): ApprovalTimeRange {
  if (value && typeof value === "object") {
    const v = value as Record<string, unknown>;
    const norm = (x: unknown) => {
      const s = String(x ?? "").trim();
      return HHMM_RE.test(s) ? s : "";
    };
    return { start: norm(v.start), end: norm(v.end), ...(v.overnight === true ? { overnight: true } : {}) };
  }
  const s = String(value ?? "").trim();
  if (!s) return {};
  const m = /(\d{1,2})\s*[:시]?\s*(\d{2})?\s*[~\-–—]\s*(\d{1,2})\s*[:시]?\s*(\d{2})?/.exec(s);
  if (!m) return {};
  const hm = (h: string, mi?: string) => {
    const hh = Number(h);
    const mm = Number(mi ?? "0");
    if (!Number.isFinite(hh) || hh > 23 || mm > 59) return "";
    return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
  };
  return { start: hm(m[1], m[2]), end: hm(m[3], m[4]) };
}

/**
 * 시간 범위의 길이(분) — 종료가 시작보다 이르면 자정을 넘긴 것으로 본다(22:00~01:00 = 180분).
 * strict(기안 입력 화면): 자정 넘김은 [익일 야간] 체크(overnight)가 있을 때만 인정하고, 아니면 null(입력 오류).
 * 같은 시각(시작=종료)도 strict 에서는 null. 서버 집계·구문서 표시는 기본(비 strict)으로 예전 해석을 유지한다.
 */
export function timeRangeMinutes(value: unknown, opts?: { strict?: boolean }): number | null {
  const { start, end, overnight } = parseTimeRange(value);
  if (!start || !end) return null;
  const toMin = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
  const diff = toMin(end) - toMin(start);
  if (diff > 0) return diff;
  if (opts?.strict) return overnight && diff < 0 ? diff + 24 * 60 : null;
  return diff + 24 * 60;
}

/** 기안 입력 오류 — 시작·종료가 다 있는데 strict 계산이 안 되는 경우(익일 야간 미체크로 종료가 이르거나 같음). */
export function timeRangeInvalid(value: unknown): boolean {
  const { start, end } = parseTimeRange(value);
  return !!start && !!end && timeRangeMinutes(value, { strict: true }) == null;
}

/** 표시용 "HH:MM ~ HH:MM"(한쪽만 있으면 그쪽만). */
export function timeRangeText(value: unknown): string {
  const { start, end, overnight } = parseTimeRange(value);
  if (start && end) return `${start} ~ ${overnight ? "익일 " : ""}${end}`;
  return start || end || "";
}

/** 자동 채움 규칙 — 검색 필드(업체/계약)에서 선택 시 소스 속성 값을 대상 필드에 주입한다. */
export interface ApprovalFillRule {
  /** 소스 속성 key — FILL_SOURCES 카탈로그 참조 */
  source: string;
  /** 값을 주입할 같은 양식 내 필드 key */
  target: string;
}

/** 검색 필드 타입별 자동 채움 소스 카탈로그(빌더 편집 UI·렌더러 공유) */
export const FILL_SOURCES: Partial<Record<ApprovalFieldType, { key: string; label: string }[]>> = {
  company_select: [
    { key: "siteAddress", label: "주소" },
    { key: "representativeName", label: "대표자" },
    { key: "phoneNumber", label: "전화번호" },
    { key: "businessRegistrationNo", label: "사업자번호" },
    { key: "region", label: "지역(시도·시군구)" },
  ],
  contract_select: [
    { key: "counterpartyName", label: "업체명(계약상대)" },
    { key: "serviceType", label: "용역 대분류" },
    { key: "serviceSubtype", label: "용역 세분류" },
    { key: "contractDate", label: "계약일" },
    { key: "contractAmount", label: "계약금액" },
  ],
};

/**
 * 데이터 의미(시맨틱) 태그 — 분석 지표가 필드 key 대신 참조하는 표준 개념.
 * 카탈로그는 semantic_concepts(114) DB 관리(lib/approval/semantic-concepts.ts).
 * 설계: docs/semantic-analytics-wizard-blueprint.md §4-1.
 */
export interface ApprovalFieldSemantic {
  /** 표준 개념 태그 key(예: cost.travel) — semantic_concepts 카탈로그 참조 */
  concept?: string;
  /** cost.* 개념의 세부 분류(자유 텍스트, 예: 여비교통비) */
  costCategory?: string;
}

/** 엔티티 참조 필드는 타입만으로 개념이 자동 부여된다(빌더에서 수동 태깅 불필요). */
export const AUTO_CONCEPT_BY_TYPE: Partial<Record<ApprovalFieldType, string>> = {
  contract_select: "ref.contract",
  company_select: "ref.company",
  user_select: "ref.employee",
  dept_select: "ref.dept",
  asset_select: "ref.asset",
  contact_select: "ref.contact",
  leave_type: "ref.leave_type",
};

/** 필드의 유효 개념 — 명시 태그 우선, 없으면 타입 자동 부여. */
export function resolveFieldConcept(f: { type: ApprovalFieldType; semantic?: ApprovalFieldSemantic }): string | undefined {
  return f.semantic?.concept || AUTO_CONCEPT_BY_TYPE[f.type];
}

export interface ApprovalTableColumn {
  key: string;
  label: string;
  type: string; // text|date|time(HHMM 자동완성)|select|currency|number|rowno(자동 연번)|people(조직도 복수 선택 — 값은 {employeeId,name,position}[])|dept(부서 선택 — {deptId,name})|position(직급 선택 — {positionId,name})|related(연관 용역/사업장 — 행 메타 _relatedContractId/_relatedFacilityId)|link(URL — 읽기 모드에서 새 탭 링크. ⚠품명 자동 수집은 쿠팡·네이버·G마켓 봇 방어로 폐기, 2026-08-26 사용자 확정)
  options?: string[];
  /** 필수 입력 열 — 값이 있는 행에서 이 열이 비면 상신을 막는다(지출 목적 등). */
  required?: boolean;
  /** 열 도움말 — 헤더의 (?) 에 붙는다. 분류 열의 "어떤 지출이 어디로 가는지" 예시 안내용. */
  hint?: string;
  /** 열 단위 데이터 의미 태그(지출 내역 표의 금액 열 = cost.travel 등) */
  semantic?: ApprovalFieldSemantic;
  /** 기안자 편집 잠금 — 자동 채움 전용 열(지출 표의 분류: 자동 분류 실패 건은 재무 카드 원장에서 분류, 2026-08-26) */
  readonly?: boolean;
  /** 불러온 값 고정(G-8, 화면 전용) — 증빙에서 온 사용일·상호·금액. 값을 그대로 보여 주고 고칠 수 없다 */
  locked?: boolean;
  /** 열 너비(px) — 화면 표·PDF 의 폭 비중. 없으면 자동(2026-10-16 사용일시·금액 열 축소) */
  width?: number;
  /** select 선택지별 도움말 — 그 값을 고르면 칸에 (?) 가 붙는다(기타 출장 경비·기타 수수료 예시) */
  optionHints?: Record<string, string>;
  /** 조건부 필수 — 같은 행의 key 열 값이 values 중 하나면 이 열을 반드시 채운다(연관 용역/사업장) */
  requiredWhen?: { key: string; values: string[] };
}

/** 양식 필드 정의 — row(같은 행 배치)·span(행 내 폭 비중 1~3)으로 레이아웃까지 표현 */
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
  /** table 전용 */
  tableColumns?: ApprovalTableColumn[];
  minRows?: number;
  /** table 전용·화면 전용(G-8) — 행은 불러오기로만 만든다: 행 추가·빈 행 없음, 규칙 위반 행은 사유를 표시 */
  importOnly?: { emptyText: string; rowIssue?: (row: Record<string, unknown>) => string | null };
  /** table 에서 합계를 자동 계산할 컬럼 key(currency/number) */
  sumColumn?: string;
  /** table 전용 — 행마다 대상 직원 메타(_employeeId)가 붙는 표(인사·급여 자동 생성 표). 관계 맵·지표가 행을 직원에 귀속 */
  rowRef?: "employee";
  /** user_select 전용 — 복수 인원 선택 허용(동행자 등) */
  multiple?: boolean;
  /** company_select/contract_select 전용 — 선택 시 다른 필드 자동 채움 규칙 */
  fillMap?: ApprovalFillRule[];
  /** asset_select 전용 — 선택지로 보여줄 자산 종류(reservable_assets.kind). 미지정 시 전체 */
  assetKind?: string;
  /** period 전용 — 단일 날짜만 입력(to=from 저장). 초과근무 신청처럼 1일 1건인 양식용 */
  singleDay?: boolean;
  /** 데이터 의미 태그 — fillMap(입력 편의)과 별개로 분석 집계의 근거가 된다 */
  semantic?: ApprovalFieldSemantic;
  /**
   * 조건부 표시(2026-12-15 단축근무신청) — 같은 양식의 key 필드 값이 values 중 하나일 때만 보이고 검사한다.
   * 기준 필드가 숨겨져 있으면 이 필드도 숨는다(사유 → 세부 사유 → 관계처럼 이어지는 칸).
   * 숨은 필드는 기안·상세·PDF 에 나오지 않고 필수 검사에서도 빠진다.
   */
  showWhen?: ApprovalShowWhen;
}

export interface ApprovalShowWhen {
  key: string;
  values: string[];
}

/** 필드가 지금 값에서 보이는가 — showWhen 이 없으면 항상 보인다. 기준 필드가 숨으면 함께 숨는다. */
export function isFieldVisible(
  f: { key: string; showWhen?: ApprovalShowWhen },
  fields: { key: string; showWhen?: ApprovalShowWhen }[],
  values: Record<string, unknown>,
  depth = 0,
): boolean {
  const cond = f.showWhen;
  if (!cond) return true;
  if (depth > 8) return false; // 순환 정의 방어
  const src = fields.find((x) => x.key === cond.key);
  if (!src || !isFieldVisible(src, fields, values, depth + 1)) return false;
  const v = values[cond.key];
  const picked = Array.isArray(v) ? v.map(String) : [String(v ?? "")];
  return picked.some((p) => cond.values.includes(p));
}

/** 지금 값에서 보이는 필드만. */
export function visibleFields<T extends { key: string; showWhen?: ApprovalShowWhen }>(fields: T[], values: Record<string, unknown>): T[] {
  return fields.filter((f) => isFieldVisible(f, fields, values));
}

function parseSemantic(value: unknown): ApprovalFieldSemantic | undefined {
  if (!value || typeof value !== "object") return undefined;
  const v = value as Record<string, unknown>;
  const concept = v.concept != null ? String(v.concept).trim() : "";
  const costCategory = v.costCategory != null ? String(v.costCategory).trim() : "";
  if (!concept && !costCategory) return undefined;
  return {
    concept: concept || undefined,
    costCategory: costCategory || undefined,
  };
}

export function parseFields(value: unknown): ApprovalFieldDef[] {
  try {
    const v = typeof value === "string" ? JSON.parse(value) : value;
    if (!Array.isArray(v)) return [];
    return v
      .filter((f) => f && typeof f === "object")
      .map((f: Record<string, unknown>) => ({
        key: String(f.key ?? ""),
        label: String(f.label ?? ""),
        type: (APPROVAL_FIELD_TYPES as readonly string[]).includes(String(f.type))
          ? (String(f.type) as ApprovalFieldType)
          : "text",
        required: f.required === true,
        options: Array.isArray(f.options) ? f.options.map(String) : undefined,
        placeholder: f.placeholder != null ? String(f.placeholder) : undefined,
        content: f.content != null ? String(f.content) : undefined,
        row: Number(f.row ?? 1),
        span: f.span != null ? Number(f.span) : undefined,
        tableColumns: Array.isArray(f.tableColumns)
          ? (f.tableColumns as Record<string, unknown>[]).map((c) => ({
              key: String(c.key ?? ""),
              label: String(c.label ?? ""),
              type: String(c.type ?? "text"),
              options: Array.isArray(c.options) ? c.options.map(String) : undefined,
              required: c.required === true,
              hint: c.hint != null ? String(c.hint) : undefined,
              semantic: parseSemantic(c.semantic),
              readonly: c.readonly === true,
              width: c.width != null && Number(c.width) > 0 ? Number(c.width) : undefined,
              optionHints:
                c.optionHints && typeof c.optionHints === "object"
                  ? Object.fromEntries(
                      Object.entries(c.optionHints as Record<string, unknown>).map(([k, v]) => [k, String(v ?? "")])
                    )
                  : undefined,
              requiredWhen:
                c.requiredWhen && typeof c.requiredWhen === "object" && Array.isArray((c.requiredWhen as { values?: unknown }).values)
                  ? {
                      key: String((c.requiredWhen as { key?: unknown }).key ?? ""),
                      values: ((c.requiredWhen as { values: unknown[] }).values).map(String),
                    }
                  : undefined,
            }))
          : undefined,
        minRows: f.minRows != null ? Number(f.minRows) : undefined,
        sumColumn: f.sumColumn != null ? String(f.sumColumn) : undefined,
        rowRef: f.rowRef === "employee" ? ("employee" as const) : undefined,
        multiple: f.multiple === true,
        assetKind: f.assetKind != null ? String(f.assetKind) : undefined,
        singleDay: f.singleDay === true || undefined,
        fillMap: Array.isArray(f.fillMap)
          ? (f.fillMap as Record<string, unknown>[])
              .filter((r) => r && typeof r === "object")
              .map((r) => ({ source: String(r.source ?? ""), target: String(r.target ?? "") }))
              .filter((r) => r.source && r.target)
          : undefined,
        semantic: parseSemantic(f.semantic),
        showWhen:
          f.showWhen && typeof f.showWhen === "object" && Array.isArray((f.showWhen as { values?: unknown }).values)
            ? {
                key: String((f.showWhen as { key?: unknown }).key ?? ""),
                values: ((f.showWhen as { values: unknown[] }).values).map(String),
              }
            : undefined,
      }))
      .filter((f) => f.key);
  } catch {
    return [];
  }
}

/** 표 행에 붙는 내부 메타 키(귀속 참조) — 행이 비었는지 판정할 때는 값으로 세지 않는다.
 *  _related* = 연관 용역/사업장 열(related)의 계약·사업장 ID(표시 문자열은 열 값, 2026-10-16).
 *  _employeeId = rowRef: "employee" 표의 행 대상 직원(인사·급여 자동 생성 표, 2026-10-21). */
const TABLE_META_KEYS = new Set(["_cardTxnId", "_receiptId", "_shopReceiptId", "_relatedContractId", "_relatedFacilityId", "_employeeId"]);

function cellFilled(v: unknown): boolean {
  if (Array.isArray(v)) return v.length > 0;
  return String(v ?? "").trim() !== "";
}

/**
 * 표 필수 열(required) 미입력 목록 — "표 이름 3행: 지출 목적" 형태의 안내 문자열.
 * 값이 하나도 없는 행은 아직 안 쓴 행이므로 건너뛴다(최소 행 수만큼 빈 행이 늘 존재한다).
 * 법인카드·영수증에서 불러온 행도 예외가 아니다 — 지출 목적은 사용자가 직접 적어야 한다.
 */
export function missingTableRequirements(
  fields: ApprovalFieldDef[],
  values: Record<string, unknown>,
): string[] {
  const out: string[] = [];
  for (const f of fields) {
    if (f.type !== "table") continue;
    const cols = (f.tableColumns ?? []).filter((c) => (c.required || c.requiredWhen) && c.type !== "rowno");
    if (!cols.length) continue;
    const rows = Array.isArray(values[f.key]) ? (values[f.key] as unknown[]) : [];
    rows.forEach((row, i) => {
      if (!row || typeof row !== "object") return;
      const entries = Object.entries(row as Record<string, unknown>);
      if (!entries.some(([k, v]) => !TABLE_META_KEYS.has(k) && cellFilled(v))) return;
      for (const c of cols) {
        const r = row as Record<string, unknown>;
        // 조건부 필수 — 기준 열 값이 목록에 있을 때만(지출 목적이 출장·초과근무·인쇄비면 연관 용역/사업장)
        if (!c.required && c.requiredWhen && !c.requiredWhen.values.includes(String(r[c.requiredWhen.key] ?? "").trim())) continue;
        if (!cellFilled(r[c.key])) out.push(`${f.label} ${i + 1}행: ${c.label}`);
      }
    });
  }
  return out;
}

/** 필드 key 중복·누락 검사 — 저장 전 검증(구조화 저장의 무결성 핵심). */
export function validateFields(fields: ApprovalFieldDef[]): string | null {
  const seen = new Set<string>();
  for (const f of fields) {
    if (!f.key.trim()) return "필드 키가 비어 있습니다.";
    if (!/^[a-z][a-z0-9_]*$/.test(f.key)) return `필드 키는 영문 소문자·숫자·_ 만 가능합니다: ${f.key}`;
    if (seen.has(f.key)) return `필드 키가 중복됩니다: ${f.key}`;
    seen.add(f.key);
    if (!f.label.trim() && f.type !== "static") return `라벨이 비어 있습니다: ${f.key}`;
    if (f.type === "table") {
      if (!f.tableColumns?.length) return `표 필드에 하위 열이 없습니다: ${f.key}`;
      const colSeen = new Set<string>();
      for (const c of f.tableColumns) {
        if (!c.key.trim() || !/^[a-z][a-z0-9_]*$/.test(c.key)) return `표 하위 열 키가 올바르지 않습니다: ${f.key}.${c.key}`;
        if (colSeen.has(c.key)) return `표 하위 열 키가 중복됩니다: ${f.key}.${c.key}`;
        colSeen.add(c.key);
      }
      if (f.sumColumn && !f.tableColumns.some((c) => c.key === f.sumColumn))
        return `합계 열이 하위 열에 없습니다: ${f.key}.${f.sumColumn}`;
    }
    if (["select", "radio", "checkbox"].includes(f.type) && !f.options?.length)
      return `선택 옵션이 비어 있습니다: ${f.key}`;
  }
  // 조건부 표시는 같은 양식의 다른 필드를 기준으로 해야 한다(기준 필드를 지우면 이 칸이 영영 안 보인다).
  for (const f of fields) {
    if (!f.showWhen) continue;
    if (f.showWhen.key === f.key || !seen.has(f.showWhen.key)) return `조건부 표시 기준 필드가 없습니다: ${f.key} → ${f.showWhen.key}`;
  }
  return null;
}
