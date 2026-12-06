import crypto from "node:crypto";
import { getDb, rowsToObjects, withDbWrite, type PgDatabase } from "@/lib/db";
import {
  findInCatalog,
  specialKindOf,
  specialLeaveSubmitError,
  specialLeaveUseAmount,
  specialRemainingDays,
  type SpecialLeaveKind,
} from "@/lib/approval/leave-types";
import { listLeaveTypes } from "@/lib/approval/leave-types-store";
import { computeAccrual, type AccrualBasis } from "@/lib/approval/leave-accrual";
import { countWorkdays, leaveDates, periodEndFromNote } from "@/lib/approval/leave-dates";
import { offDaySet } from "@/lib/hr/holidays";

/*
 * 직원별 휴가 관리(087) — 연차 대장을 날짜별 이력 기반으로 관리(LM-P3).
 * 사용(use) 엔트리는 "날짜 1건 = 1행"(used_on·leave_type_key). 연차·반차뿐 아니라
 * 연차 외 휴가(경조·공가·병가)도 use 로 기록하되, 잔여 차감은 leave_types.deduct 로 판정한다
 * (비차감 항목은 현황 표시·집계용). 부여(grant)/조정(adjust)은 used_on NULL.
 * 잔여 = Σ(grant+adjust) − Σ(use where 차감). 규정 발생연차는 computeAccrual 참고 표시.
 */

export const LEAVE_FORM_ID = "frm-leave-request";
const id = () => "alv-" + crypto.randomUUID().replace(/-/g, "").slice(0, 14);

export interface LeaveEntry {
  entryId: string;
  employeeId: string;
  year: string;
  entryType: string; // grant|use|adjust
  days: number;
  usedOn: string | null; // YYYY-MM-DD (use)
  leaveTypeKey: string | null;
  leaveLabel: string | null; // 카탈로그 라벨(표시용)
  /** 카탈로그 그룹명("경조 · 결혼", "공가" …) — 내 휴가 캘린더 도트 색 판정용. */
  leaveGroup: string | null;
  deduct: "full" | "half" | null;
  docId: string | null;
  source: "groupware" | "excel" | "manual"; // 입력 출처 — 그룹웨어(휴가신청 승인)/엑셀 임포트/수기
  note: string | null;
  createdAt: string;
  /** 사용 행이 실제로 쉬는 날짜(주말·휴무일 제외) — 내 휴가 조회(getMyLeaveOverview)만 채운다(모바일 목록용). */
  dates?: string[];
}

export interface LeaveSummaryRow {
  employeeId: string;
  name: string;
  deptName: string | null;
  positionName: string | null;
  hiredAt: string | null;
  photoPath: string | null;
  granted: number; // grant + adjust
  usedAnnual: number; // 연차 차감분(연차·반차)
  remaining: number;
  otherUsed: number; // 연차 외 휴가 사용일수(현황)
  accrual: number | null; // 규정상 발생연차(참고)
}

export interface LeaveSettings {
  accrualBasis: AccrualBasis;
}

/* ---------- 설정 ---------- */
export async function getLeaveSettings(): Promise<LeaveSettings> {
  const db = await getDb();
  const rows = rowsToObjects(await db.exec(`SELECT accrual_basis FROM leave_settings WHERE id = 'default'`));
  const basis = rows.length && rows[0].accrual_basis === "hire_date" ? "hire_date" : "jan1";
  return { accrualBasis: basis as AccrualBasis };
}

export async function saveLeaveSettings(basis: AccrualBasis): Promise<void> {
  const now = new Date().toISOString();
  await withDbWrite(async (txn) => {
    await txn.run(
      `INSERT INTO leave_settings (id, accrual_basis, updated_at) VALUES ('default', $1, $2)
       ON CONFLICT (tenant_id, id) DO UPDATE SET accrual_basis = EXCLUDED.accrual_basis, updated_at = EXCLUDED.updated_at`,
      [basis === "hire_date" ? "hire_date" : "jan1", now]
    );
  });
}

/* ---------- 승인 훅 ---------- */
/**
 * 휴가신청 최종 승인 시 use 엔트리 적재(actOnDoc 트랜잭션 내부). 연차 외 휴가도 기록하며
 * 잔여 차감은 카탈로그 deduct 로 판정한다. 같은 문서로 이미 적재됐으면 건너뛴다.
 */
export async function recordLeaveUsageOnApproval(txn: PgDatabase, docId: string): Promise<void> {
  const rows = rowsToObjects(
    await txn.exec(`SELECT d.form_id, d.drafter_employee_id, d.doc_no, d.field_values FROM approval_docs d WHERE d.doc_id = $1`, [docId])
  );
  if (!rows.length || String(rows[0].form_id) !== LEAVE_FORM_ID) return;
  const employeeId = rows[0].drafter_employee_id != null ? String(rows[0].drafter_employee_id) : null;
  if (!employeeId) return;

  let values: Record<string, unknown> = {};
  try {
    const v = typeof rows[0].field_values === "string" ? JSON.parse(rows[0].field_values) : rows[0].field_values;
    if (v && typeof v === "object") values = v as Record<string, unknown>;
  } catch {
    return;
  }
  const catalog = await listLeaveTypes();
  const item = findInCatalog(catalog, values.leave_type);
  if (!item) return;

  const dup = rowsToObjects(await txn.exec(`SELECT 1 FROM annual_leave_ledger WHERE doc_id = $1 AND entry_type = 'use'`, [docId]));
  if (dup.length) return;

  const period = (values.leave_period ?? {}) as { from?: string; to?: string };
  const from = String(period.from ?? "");
  const to = String(period.to ?? from);
  let days: number;
  if (item.deduct === "half") days = 0.5;
  else {
    const manual = Number(String(values.use_days ?? "").replace(/[^\d.]/g, ""));
    if (manual > 0) days = manual;
    else if (item.days != null) days = item.days;
    else if (from && to) {
      // 사용일수가 비어 온 구문서 대비 — 근무일(주말·휴무일 제외) 기준(2026-10-30, 기안 화면과 같은 기준).
      const off = await offDaySet([Number(from.slice(0, 4)), Number(to.slice(0, 4))]).catch(() => new Set<string>());
      days = Math.max(1, countWorkdays(from, to, off));
    }
    else days = 1;
  }
  const year = (from || new Date().toISOString()).slice(0, 4);
  const note = `${item.label} ${from}${to && to !== from ? `~${to}` : ""}${rows[0].doc_no ? ` (${rows[0].doc_no})` : ""}`;
  const now = new Date().toISOString();
  await txn.run(
    `INSERT INTO annual_leave_ledger (entry_id, employee_id, year, entry_type, days, used_on, leave_type_key, doc_id, note, created_by, created_at)
     VALUES ($1, $2, $3, 'use', $4, $5, $6, $7, $8, NULL, $9)`,
    [id(), employeeId, year, days, from || null, item.key, docId, note, now]
  );
  // 특별휴가(363) — 연차 대장에는 '연차 외 사용'으로 남기고(사용 내역·캘린더), 잔여 차감은 특별휴가 원장에 적재한다.
  const kind = specialKindOf(item.key);
  if (kind && (await specialLedgerReady(txn))) {
    const dupSpecial = rowsToObjects(await txn.exec(`SELECT 1 FROM special_leave_ledger WHERE doc_id = $1 AND entry_type = 'use'`, [docId]));
    if (!dupSpecial.length) {
      const use = specialLeaveUseAmount(kind, days);
      await txn.run(
        `INSERT INTO special_leave_ledger (entry_id, employee_id, kind, entry_type, days, unit, effective_on, doc_id, note, created_at)
         VALUES ($1, $2, $3, 'use', $4, $5, $6, $7, $8, $9)`,
        [slvId(), employeeId, kind, use.amount, use.unit, from || null, docId, `휴가신청 승인 — ${note}`, now]
      );
    }
  }
}

/** 특별휴가 원장(133) 존재 여부 — 미적용 환경에서 결재 트랜잭션이 SQL 오류로 통째 롤백되지 않게 먼저 본다. */
async function specialLedgerReady(db: PgDatabase): Promise<boolean> {
  const r = rowsToObjects(await db.exec(`SELECT to_regclass('special_leave_ledger') IS NOT NULL AS ok`));
  return r[0]?.ok === true || r[0]?.ok === "t";
}

/**
 * 휴가 문서의 사용 적재 회수(관리자 결재 취소·값 수정·문서 삭제 공용) — 연차 대장 use 와
 * 특별휴가 원장 use(363) 를 doc_id 로 함께 지운다. 반환: 연차 대장에서 지운 행 수.
 */
export async function deleteLeaveUsageForDoc(txn: PgDatabase, docId: string): Promise<number> {
  const del = rowsToObjects(
    await txn.exec(`DELETE FROM annual_leave_ledger WHERE doc_id = $1 AND entry_type = 'use' RETURNING entry_id`, [docId])
  );
  if (await specialLedgerReady(txn)) {
    await txn.run(`DELETE FROM special_leave_ledger WHERE doc_id = $1 AND entry_type = 'use'`, [docId]);
  }
  return del.length;
}

/**
 * 휴가신청 상신 검증(363) — 특별휴가 종류면 기안자 본인 잔여(결재 중인 다른 같은 종류 신청분 제외)를
 * 넘지 않는지 본다. 기안 화면이 선택지를 숨겨도 API 직접 호출·모바일 구버전으로 들어올 수 있어 서버에서 막는다.
 * 반환: 거부 안내 문구, 통과면 null.
 */
export async function checkSpecialLeaveOnSubmit(
  txn: PgDatabase,
  params: { docId: string; drafterUserId: string; fieldValues: Record<string, unknown> }
): Promise<string | null> {
  const raw = String(params.fieldValues.leave_type ?? "").trim();
  if (!raw) return null;
  const catalog = await listLeaveTypes();
  const item = findInCatalog(catalog, raw);
  const kind = item ? specialKindOf(item.key) : null;
  if (!item || !kind) return null;
  const useDays = Number(String(params.fieldValues.use_days ?? "").replace(/[^\d.]/g, "")) || 0;
  if (!(await specialLedgerReady(txn))) return `${item.label}을(를) 아직 신청할 수 없습니다 — 특별휴가 원장이 준비되지 않았습니다.`;
  const balances = await specialBalancesForUser(txn, params.drafterUserId);
  const remainingDays = specialRemainingDays(balances, kind);
  const keys = catalog.filter((c) => specialKindOf(c.key) === kind).map((c) => c.key);
  const pendingRows = rowsToObjects(
    await txn.exec(
      `SELECT COALESCE(SUM(NULLIF(regexp_replace(COALESCE(field_values->>'use_days', ''), '[^0-9.]', '', 'g'), '')::numeric), 0) AS d
         FROM approval_docs
        WHERE drafter_user_id = $1 AND form_id = $2 AND status = 'in_progress' AND doc_id <> $3
          AND field_values->>'leave_type' = ANY($4::text[])`,
      [params.drafterUserId, LEAVE_FORM_ID, params.docId, keys.length ? keys : [item.key]]
    )
  );
  const pendingDays = Number(pendingRows[0]?.d ?? 0);
  return specialLeaveSubmitError({ label: item.label, useDays, remainingDays, pendingDays });
}

/* ---------- 집계 ---------- */
/** 연도별 직원 집계 — 재직자 전체. 연차 차감/연차 외/규정 발생연차·사진 포함. */
export async function listLeaveSummary(year: string): Promise<LeaveSummaryRow[]> {
  const db = await getDb();
  const rows = rowsToObjects(
    await db.exec(
      `SELECT e.employee_id, e.name, e.hired_at, e.photo_public_path, d.dept_name, p.position_name,
              COALESCE(SUM(CASE WHEN l.entry_type IN ('grant','adjust') THEN l.days END), 0) AS granted,
              COALESCE(SUM(CASE WHEN l.entry_type = 'use' AND (lt.deduct IS NOT NULL OR l.leave_type_key IS NULL) THEN l.days END), 0) AS used_annual,
              COALESCE(SUM(CASE WHEN l.entry_type = 'use' AND l.leave_type_key IS NOT NULL AND lt.deduct IS NULL THEN l.days END), 0) AS used_other
         FROM employee_profiles e
         LEFT JOIN departments d ON d.dept_id = e.dept_id
         LEFT JOIN positions p ON p.position_id = e.position_id
         LEFT JOIN annual_leave_ledger l ON l.employee_id = e.employee_id AND l.year = $1
         LEFT JOIN leave_types lt ON lt.key = l.leave_type_key
        WHERE e.status = 'active'
        GROUP BY e.employee_id, e.name, e.hired_at, e.photo_public_path, d.dept_name, p.position_name, p.rank_order
        ORDER BY p.rank_order DESC NULLS LAST, e.hired_at ASC NULLS LAST, e.name`,
      [year]
    )
  );
  const { accrualBasis } = await getLeaveSettings();
  return rows.map((r) => {
    const granted = Number(r.granted ?? 0);
    const usedAnnual = Number(r.used_annual ?? 0);
    const hiredAt = r.hired_at != null ? String(r.hired_at) : null;
    return {
      employeeId: String(r.employee_id ?? ""),
      name: String(r.name ?? ""),
      deptName: r.dept_name != null ? String(r.dept_name) : null,
      positionName: r.position_name != null ? String(r.position_name) : null,
      hiredAt,
      photoPath: r.photo_public_path != null ? String(r.photo_public_path) : null,
      granted,
      usedAnnual,
      remaining: Math.round((granted - usedAnnual) * 100) / 100,
      otherUsed: Number(r.used_other ?? 0),
      accrual: computeAccrual(hiredAt, year, accrualBasis),
    };
  });
}

/** 직원별 엔트리 내역(연도) — 사용일·휴가 종류 라벨 포함, 사용일 순 정렬. */
export async function listLeaveEntries(employeeId: string, year: string): Promise<LeaveEntry[]> {
  const db = await getDb();
  const rows = rowsToObjects(
    await db.exec(
      `SELECT l.*, lt.label AS type_label, lt.deduct AS type_deduct, lt.group_name AS type_group
         FROM annual_leave_ledger l
         LEFT JOIN leave_types lt ON lt.key = l.leave_type_key
        WHERE l.employee_id = $1 AND l.year = $2
        ORDER BY (l.entry_type = 'use') DESC, l.used_on NULLS FIRST, l.created_at`,
      [employeeId, year]
    )
  );
  return rows.map((r) => {
    const docId = r.doc_id != null ? String(r.doc_id) : null;
    const note = r.note != null ? String(r.note) : null;
    const source: LeaveEntry["source"] = docId ? "groupware" : note && note.includes("엑셀") ? "excel" : "manual";
    return {
      entryId: String(r.entry_id ?? ""),
      employeeId: String(r.employee_id ?? ""),
      year: String(r.year ?? ""),
      entryType: String(r.entry_type ?? ""),
      days: Number(r.days ?? 0),
      usedOn: r.used_on != null ? String(r.used_on) : null,
      leaveTypeKey: r.leave_type_key != null ? String(r.leave_type_key) : null,
      leaveLabel: r.type_label != null ? String(r.type_label) : r.leave_type_key != null ? String(r.leave_type_key) : null,
      leaveGroup: r.type_group != null ? String(r.type_group) : null,
      deduct: r.type_deduct === "full" || r.type_deduct === "half" ? r.type_deduct : null,
      docId,
      source,
      note,
      createdAt: String(r.created_at ?? ""),
    };
  });
}

/* ---------- 차트 집계(LM-P4) ---------- */
export interface LeaveCharts {
  year: string;
  monthlyUsed: number[]; // 1~12월 연차 사용일수(전사 합계)
  monthlyRate: number[]; // 1~12월 누적 소진율(%) = 누적 사용 ÷ 총 부여
  yearlyOther: { year: string; days: number }[]; // 연도별 연차 외 휴가 사용일수
}

/** 전사 휴가 차트 데이터 — 월별 연차 사용·월별 소진율·연도별 연차 외. */
export async function getLeaveCharts(year: string): Promise<LeaveCharts> {
  const db = await getDb();
  // 월별 연차 사용(차감분)
  const mu = rowsToObjects(
    await db.exec(
      `SELECT substr(l.used_on, 6, 2) AS mm, COALESCE(SUM(l.days), 0) AS d
         FROM annual_leave_ledger l LEFT JOIN leave_types lt ON lt.key = l.leave_type_key
        WHERE l.year = $1 AND l.entry_type = 'use' AND l.used_on IS NOT NULL
          AND (lt.deduct IS NOT NULL OR l.leave_type_key IS NULL)
        GROUP BY mm`,
      [year]
    )
  );
  const monthlyUsed = Array(12).fill(0) as number[];
  for (const r of mu) {
    const m = Number(r.mm);
    if (m >= 1 && m <= 12) monthlyUsed[m - 1] = Number(r.d ?? 0);
  }
  // 총 부여(소진율 분모)
  const g = rowsToObjects(
    await db.exec(`SELECT COALESCE(SUM(days), 0) AS g FROM annual_leave_ledger WHERE year = $1 AND entry_type IN ('grant','adjust')`, [year])
  );
  const totalGrant = Number(g[0]?.g ?? 0);
  const monthlyRate: number[] = [];
  let cum = 0;
  for (let i = 0; i < 12; i++) {
    cum += monthlyUsed[i];
    monthlyRate.push(totalGrant > 0 ? Math.round((cum / totalGrant) * 1000) / 10 : 0);
  }
  // 연도별 연차 외 휴가
  const yo = rowsToObjects(
    await db.exec(
      `SELECT l.year AS y, COALESCE(SUM(l.days), 0) AS d
         FROM annual_leave_ledger l JOIN leave_types lt ON lt.key = l.leave_type_key
        WHERE l.entry_type = 'use' AND l.leave_type_key IS NOT NULL AND lt.deduct IS NULL
        GROUP BY l.year ORDER BY l.year`,
      []
    )
  );
  return { year, monthlyUsed, monthlyRate, yearlyOther: yo.map((r) => ({ year: String(r.y ?? ""), days: Number(r.d ?? 0) })) };
}

/* ---------- 이력 CRUD ---------- */
/** 사용(use) 엔트리 추가/수정(admin) — 날짜별 이력. entryId 있으면 수정. */
export async function upsertUsageEntry(params: {
  entryId: string | null;
  employeeId: string;
  usedOn: string; // YYYY-MM-DD
  leaveTypeKey: string;
  days: number;
  note?: string | null;
  actorUserId: string;
}): Promise<void> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(params.usedOn)) throw new Error("사용일(YYYY-MM-DD)이 올바르지 않습니다.");
  if (!params.leaveTypeKey.trim()) throw new Error("휴가 종류가 필요합니다.");
  if (!isFinite(params.days) || params.days <= 0) throw new Error("일수가 올바르지 않습니다.");
  const year = params.usedOn.slice(0, 4);
  const now = new Date().toISOString();
  await withDbWrite(async (txn) => {
    if (params.entryId) {
      await txn.run(
        `UPDATE annual_leave_ledger SET used_on = $2, leave_type_key = $3, days = $4, year = $5, note = $6
          WHERE entry_id = $1 AND entry_type = 'use'`,
        [params.entryId, params.usedOn, params.leaveTypeKey, params.days, year, params.note ?? null]
      );
    } else {
      await txn.run(
        `INSERT INTO annual_leave_ledger (entry_id, employee_id, year, entry_type, days, used_on, leave_type_key, doc_id, note, created_by, created_at)
         VALUES ($1, $2, $3, 'use', $4, $5, $6, NULL, $7, $8, $9)`,
        [id(), params.employeeId, year, params.days, params.usedOn, params.leaveTypeKey, params.note ?? null, params.actorUserId, now]
      );
    }
  });
}

/** 부여/조정 엔트리 추가(admin) — grant 양수, adjust ± 허용. */
export async function addLeaveEntries(params: {
  entries: { employeeId: string; year: string; entryType: "grant" | "adjust"; days: number; note?: string | null }[];
  actorUserId: string;
}): Promise<number> {
  const valid = params.entries.filter(
    (e) => e.employeeId && /^\d{4}$/.test(e.year) && ["grant", "adjust"].includes(e.entryType) && isFinite(e.days) && e.days !== 0
  );
  if (!valid.length) return 0;
  const now = new Date().toISOString();
  await withDbWrite(async (txn) => {
    for (const e of valid) {
      await txn.run(
        `INSERT INTO annual_leave_ledger (entry_id, employee_id, year, entry_type, days, doc_id, note, created_by, created_at)
         VALUES ($1, $2, $3, $4, $5, NULL, $6, $7, $8)`,
        [id(), e.employeeId, e.year, e.entryType, e.days, e.note ?? null, params.actorUserId, now]
      );
    }
  });
  return valid.length;
}

/** 엔트리 삭제(admin) */
export async function deleteLeaveEntry(entryId: string): Promise<void> {
  await withDbWrite(async (txn) => {
    await txn.run(`DELETE FROM annual_leave_ledger WHERE entry_id = $1`, [entryId]);
  });
}

/** 특별휴가 잔여(홈 카드) — kind·unit 별 Σ(grant+adjust) − Σ(use). 소멸일 지난 부여분은 제외.
 *  unit: 'day'(장기근속 등) | 'hour'(초과근무 대체 — 근태 대조 자동 산정, 134). */
export interface SpecialLeaveRemaining {
  kind: SpecialLeaveKind;
  label: string;
  remaining: number;
  unit: "day" | "hour";
}

const SPECIAL_LEAVE_LABEL: Record<string, string> = {
  longevity: "장기근속휴가",
  overtime_comp: "초과근무 대체휴가",
};

export interface SpecialLeaveEntry {
  entryId: string;
  employeeId: string;
  kind: "longevity" | "overtime_comp";
  kindLabel: string;
  entryType: "grant" | "use" | "adjust";
  days: number;
  unit: "day" | "hour";
  effectiveOn: string | null;
  expiresOn: string | null;
  note: string | null;
  /** manual(수기) | auto_overtime(근태 대조 자동 산정 — 삭제·수정 대신 재산정으로 갱신된다) */
  source: string;
  createdAt: string;
}

const slvId = () => "slv-" + crypto.randomUUID().replace(/-/g, "").slice(0, 14);

/** 전 직원 특별휴가 잔여(관리 화면 배지) — employeeId → kind·unit별 잔여(>0만). */
export async function listSpecialLeaveRemainingAll(): Promise<Record<string, SpecialLeaveRemaining[]>> {
  const db = await getDb();
  const today = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
  const rows = rowsToObjects(
    await db.exec(
      `SELECT employee_id, kind, unit,
              COALESCE(SUM(CASE WHEN entry_type IN ('grant','adjust')
                                 AND (expires_on IS NULL OR expires_on >= $1) THEN days END), 0)
            - COALESCE(SUM(CASE WHEN entry_type = 'use' THEN days END), 0) AS remaining
         FROM special_leave_ledger
        GROUP BY employee_id, kind, unit`,
      [today]
    )
  );
  const out: Record<string, SpecialLeaveRemaining[]> = {};
  for (const r of rows) {
    const remaining = Math.round(Number(r.remaining ?? 0) * 100) / 100;
    if (remaining <= 0) continue;
    const employeeId = String(r.employee_id);
    (out[employeeId] ??= []).push({
      kind: String(r.kind) as SpecialLeaveRemaining["kind"],
      label: SPECIAL_LEAVE_LABEL[String(r.kind)] ?? String(r.kind),
      remaining,
      unit: String(r.unit) === "hour" ? "hour" : "day",
    });
  }
  return out;
}

/** 직원의 특별휴가 이력(관리 화면 펼침) — 최근 입력 순. */
export async function listSpecialLeaveEntries(employeeId: string): Promise<SpecialLeaveEntry[]> {
  const db = await getDb();
  const rows = rowsToObjects(
    await db.exec(
      `SELECT * FROM special_leave_ledger WHERE employee_id = $1
        ORDER BY COALESCE(effective_on, created_at) DESC, created_at DESC`,
      [employeeId]
    )
  );
  return rows.map((r) => ({
    entryId: String(r.entry_id),
    employeeId: String(r.employee_id),
    kind: String(r.kind) as SpecialLeaveEntry["kind"],
    kindLabel: SPECIAL_LEAVE_LABEL[String(r.kind)] ?? String(r.kind),
    entryType: String(r.entry_type) as SpecialLeaveEntry["entryType"],
    days: Number(r.days ?? 0),
    unit: String(r.unit) === "hour" ? "hour" : "day",
    effectiveOn: r.effective_on != null ? String(r.effective_on) : null,
    expiresOn: r.expires_on != null ? String(r.expires_on) : null,
    note: r.note != null ? String(r.note) : null,
    source: r.source != null ? String(r.source) : "manual",
    createdAt: String(r.created_at ?? ""),
  }));
}

/** 특별휴가 부여/사용/조정 추가(admin 수기). days 는 양수(unit='hour' 면 시간 수) — 차감은 entry_type='use'. */
export async function addSpecialLeaveEntry(params: {
  employeeId: string;
  kind: "longevity" | "overtime_comp";
  entryType: "grant" | "use" | "adjust";
  days: number;
  unit?: "day" | "hour";
  effectiveOn?: string | null;
  expiresOn?: string | null;
  note?: string | null;
}): Promise<string> {
  const entryId = slvId();
  const now = new Date().toISOString();
  await withDbWrite(async (txn) => {
    await txn.run(
      `INSERT INTO special_leave_ledger (entry_id, employee_id, kind, entry_type, days, unit, effective_on, expires_on, note, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [entryId, params.employeeId, params.kind, params.entryType, params.days, params.unit === "hour" ? "hour" : "day", params.effectiveOn ?? null, params.expiresOn ?? null, params.note ?? null, now]
    );
  });
  return entryId;
}

export async function deleteSpecialLeaveEntry(entryId: string): Promise<void> {
  await withDbWrite(async (txn) => {
    await txn.run(`DELETE FROM special_leave_ledger WHERE entry_id = $1`, [entryId]);
  });
}

export async function getMySpecialLeaveRemaining(userId: string): Promise<SpecialLeaveRemaining[]> {
  return specialBalancesForUser(await getDb(), userId);
}

/** 사용자(users.user_id) 본인의 특별휴가 잔여 — kind·unit별 잔여(>0만). 상신 검증은 트랜잭션 안에서 부른다. */
async function specialBalancesForUser(db: PgDatabase, userId: string): Promise<SpecialLeaveRemaining[]> {
  const today = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
  const rows = rowsToObjects(
    await db.exec(
      `SELECT s.kind, s.unit,
              COALESCE(SUM(CASE WHEN s.entry_type IN ('grant','adjust')
                                 AND (s.expires_on IS NULL OR s.expires_on >= $2) THEN s.days END), 0)
            - COALESCE(SUM(CASE WHEN s.entry_type = 'use' THEN s.days END), 0) AS remaining
         FROM users u
         JOIN special_leave_ledger s ON s.employee_id = u.employee_id
        WHERE u.user_id = $1
        GROUP BY s.kind, s.unit`,
      [userId, today]
    )
  );
  return rows
    .map((r) => ({
      kind: String(r.kind) as SpecialLeaveRemaining["kind"],
      label: SPECIAL_LEAVE_LABEL[String(r.kind)] ?? String(r.kind),
      remaining: Math.round(Number(r.remaining ?? 0) * 100) / 100,
      unit: (String(r.unit) === "hour" ? "hour" : "day") as "day" | "hour",
    }))
    .filter((r) => r.remaining > 0);
}

/** 본인 잔여 연차(기안 화면 배지용) — 차감분만 used. */
export async function getMyLeaveRemaining(userId: string, year: string): Promise<{ granted: number; used: number; remaining: number } | null> {
  const db = await getDb();
  const rows = rowsToObjects(
    await db.exec(
      `SELECT COALESCE(SUM(CASE WHEN l.entry_type IN ('grant','adjust') THEN l.days END), 0) AS granted,
              COALESCE(SUM(CASE WHEN l.entry_type = 'use' AND (lt.deduct IS NOT NULL OR l.leave_type_key IS NULL) THEN l.days END), 0) AS used
         FROM users u
         JOIN annual_leave_ledger l ON l.employee_id = u.employee_id AND l.year = $2
         LEFT JOIN leave_types lt ON lt.key = l.leave_type_key
        WHERE u.user_id = $1`,
      [userId, year]
    )
  );
  if (!rows.length) return null;
  const granted = Number(rows[0].granted ?? 0);
  const used = Number(rows[0].used ?? 0);
  if (granted === 0 && used === 0) return null;
  return { granted, used, remaining: Math.round((granted - used) * 100) / 100 };
}

/** 직원별 잔여 연차(연차수당 신청서 자동 채움, 2026-10-21) — getMyLeaveRemaining 과 같은 산식을 직원 ID 로 */
export async function getEmployeeLeaveRemaining(employeeId: string, year: string): Promise<{ granted: number; used: number; remaining: number } | null> {
  const db = await getDb();
  const rows = rowsToObjects(
    await db.exec(
      `SELECT COALESCE(SUM(CASE WHEN l.entry_type IN ('grant','adjust') THEN l.days END), 0) AS granted,
              COALESCE(SUM(CASE WHEN l.entry_type = 'use' AND (lt.deduct IS NOT NULL OR l.leave_type_key IS NULL) THEN l.days END), 0) AS used
         FROM annual_leave_ledger l
         LEFT JOIN leave_types lt ON lt.key = l.leave_type_key
        WHERE l.employee_id = $1 AND l.year = $2`,
      [employeeId, year]
    )
  );
  const granted = Number(rows[0]?.granted ?? 0);
  const used = Number(rows[0]?.used ?? 0);
  if (granted === 0 && used === 0) return null;
  return { granted, used, remaining: Math.round((granted - used) * 100) / 100 };
}

/* ---------- 내 휴가(본인 스코프 — /approval/my-leave) ---------- */

export interface MyLeaveOverview {
  year: string;
  employeeId: string | null;
  hiredAt: string | null;
  accrualBasis: AccrualBasis;
  /** 이번 연도 연차 발생일 — jan1 이면 1/1, hire_date 면 입사일의 해당 연도 도래일. */
  accrualDate: string | null;
  /** 규정상 발생 연차(근속 기준 참고값). */
  accrual: number | null;
  granted: number;
  usedAnnual: number;
  remaining: number;
  otherUsed: number;
  entries: LeaveEntry[];
  special: { remaining: SpecialLeaveRemaining[]; entries: SpecialLeaveEntry[] };
  /** 기록이 있는 연도 목록(연도 탐색용, 최신순). */
  years: string[];
}

/**
 * 본인 휴가 현황 — 관리자용 listLeaveSummary/listLeaveEntries 와 같은 집계 규칙을
 * users.user_id → employee_id 스코프로 좁혀서 쓴다(본인 것 외에는 조회 불가).
 */
/** 사용 행마다 실제 쉬는 날짜를 붙인다 — 대장은 시작일 1행이라 복수일 휴가가 시작일만 보였다(2026-10-30). */
async function withLeaveDates(entries: LeaveEntry[], year: string): Promise<LeaveEntry[]> {
  const y = Number(year) || new Date().getFullYear();
  const off = await offDaySet([y, y + 1]).catch(() => new Set<string>());
  return entries.map((e) =>
    e.entryType === "use" && e.usedOn
      ? { ...e, dates: leaveDates({ from: e.usedOn, to: periodEndFromNote(e.note), days: e.days }, off) }
      : e,
  );
}

export async function getMyLeaveOverview(userId: string, year: string): Promise<MyLeaveOverview> {
  const db = await getDb();
  const empRows = rowsToObjects(
    await db.exec(
      `SELECT u.employee_id, e.hired_at FROM users u
         LEFT JOIN employee_profiles e ON e.employee_id = u.employee_id
        WHERE u.user_id = $1`,
      [userId]
    )
  );
  const employeeId = empRows[0]?.employee_id != null ? String(empRows[0].employee_id) : null;
  const hiredAt = empRows[0]?.hired_at != null ? String(empRows[0].hired_at) : null;
  const { accrualBasis } = await getLeaveSettings();

  if (!employeeId) {
    return {
      year, employeeId: null, hiredAt: null, accrualBasis, accrualDate: null, accrual: null,
      granted: 0, usedAnnual: 0, remaining: 0, otherUsed: 0,
      entries: [], special: { remaining: [], entries: [] }, years: [],
    };
  }

  const [entries, specialEntries, specialRemaining, yearRows] = await Promise.all([
    listLeaveEntries(employeeId, year),
    listSpecialLeaveEntries(employeeId),
    getMySpecialLeaveRemaining(userId),
    db.exec(`SELECT DISTINCT year FROM annual_leave_ledger WHERE employee_id = $1 ORDER BY year DESC`, [employeeId]),
  ]);

  const granted = entries.filter((e) => e.entryType === "grant" || e.entryType === "adjust").reduce((a, e) => a + e.days, 0);
  const usedAnnual = entries
    .filter((e) => e.entryType === "use" && (e.deduct !== null || e.leaveTypeKey === null))
    .reduce((a, e) => a + e.days, 0);
  const otherUsed = entries
    .filter((e) => e.entryType === "use" && e.leaveTypeKey !== null && e.deduct === null)
    .reduce((a, e) => a + e.days, 0);

  // 연차 발생일 — 회계연도(jan1)면 해당 연도 1/1, 입사일 기준이면 입사 월·일의 해당 연도 도래일.
  let accrualDate: string | null = null;
  if (accrualBasis === "jan1") accrualDate = `${year}-01-01`;
  else if (hiredAt && /^\d{4}-\d{2}-\d{2}/.test(hiredAt)) accrualDate = `${year}-${hiredAt.slice(5, 10)}`;

  return {
    year,
    employeeId,
    hiredAt,
    accrualBasis,
    accrualDate,
    accrual: computeAccrual(hiredAt, year, accrualBasis),
    granted: Math.round(granted * 100) / 100,
    usedAnnual: Math.round(usedAnnual * 100) / 100,
    remaining: Math.round((granted - usedAnnual) * 100) / 100,
    otherUsed: Math.round(otherUsed * 100) / 100,
    entries: await withLeaveDates(entries, year),
    special: { remaining: specialRemaining, entries: specialEntries },
    years: rowsToObjects(yearRows).map((r) => String(r.year)),
  };
}
