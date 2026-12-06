import crypto from "node:crypto";
import { getDb, rowsToObjects, withDbWrite } from "@/lib/db";
import type { DisplayOverride } from "./appendix";
import { EXTRA_EMPLOYMENT_TYPES, type CatalogExtraPerson } from "./people-types";

/*
 * 회사소개서 인물 — 임원진(C13)·기술인력(C14·C15)·자문위원(C15). 블루프린트 §6-2·§6-6.
 * 대상은 사용자관리에 등록된 재직자(employee_profiles, status='active') — 퇴사(inactive) 즉시 초안에서 빠진다.
 * 임원 판정(사용자 확인 10-22) = 직급 서열(positions.rank_order)이 '부장'보다 높으면 임원, 부장 이하는 직원.
 *   부장의 서열은 직급표에서 읽고, 없으면 MANAGER_RANK_FALLBACK. 구획은 사람별로 수동 지정할 수 있다.
 * 고문 등 근로계약 없이 자문(촉탁) 계약을 맺은 임원은 사용자관리에 없으므로 catalog_extra_people 로 직접 입력한다.
 * 노출·사진 기본값(D5 권장값): 임원은 실명·사진 게재(사진 거부 시 제외), 직원 사진은 동의한 사람만.
 */

/** 임원 판정 기준 직급명과 직급표에 없을 때의 서열(현행 직급표의 부장 = 70) */
export const MANAGER_POSITION_NAME = "부장";
export const MANAGER_RANK_FALLBACK = 70;

export interface CatalogPersonMeta {
  displayOverride: DisplayOverride;
  sectionOverride: "exec" | "staff" | null;
  orderNo: number | null;
  roleLabel: string;
  bioShort: string;
  /** 임원진 카드 학력·자격 직접 입력(354) — 비우면 인사 기록(학력·자격증)에서 채운다 */
  eduOverride: string;
  certOverride: string;
  /** null 미확인 · true 동의 · false 거부 */
  photoConsent: boolean | null;
  /** 기술인력(356) — null 자동(등급 보유자 = 인원에 셈, 명단엔 기술인력 구획만) · true 명단에 넣기 · false 기술인력 빼기 */
  techOverride: boolean | null;
  /** 소개서 전용 사진(catalog_assets). null = 인사 사진 사용 */
  photoAssetId: string | null;
}

export interface CatalogPerson {
  employeeId: string;
  name: string;
  deptId: string | null;
  deptName: string;
  positionName: string;
  rankOrder: number | null;
  envGrade: string;
  engGrade: string;
  hiredAt: string;
  /** 인사 사진 공개 경로(employee_profiles.photo_public_path) */
  photoPath: string | null;
  /** 소개서 전용 사진 또는 인사 사진이 있는지 */
  hasPhoto: boolean;
  /** 규칙상 임원인지(수동 지정과 무관) */
  isExecByRule: boolean;
  /** 적용된 구획 — 수동 지정이 규칙보다 우선 */
  section: "exec" | "staff";
  /** 소개서에 싣는지(구획 규칙 + 개별 고정) */
  shown: boolean;
  /** 사진을 싣는지 */
  photoShown: boolean;
  /** 등급 기준 기술인력인지(수동 지정과 무관) */
  isTechnicalByGrade: boolean;
  /** 기술인력 인원(staff.technical)에 드는지 — 수동 지정(356)이 등급보다 우선 */
  isTechnical: boolean;
  /** 기술인력 명단(C15)에 싣는지 — 넣기로 정했거나, 자동이면서 등급 보유·기술인력 구획.
   *  자동인 임원 구획 등급 보유자(예: 총괄본부장·부사장)는 임원진 쪽에 남고 인원에만 센다(사용자 지시 2026-11-12) */
  inTechList: boolean;
  meta: CatalogPersonMeta | null;
}

const s = (v: unknown): string => (v == null ? "" : String(v).trim());

/** 직급 서열이 부장보다 높으면 임원(부장 이하는 직원). 직급이 없으면 직원. */
export function isExecByRule(rankOrder: number | null, managerRank: number = MANAGER_RANK_FALLBACK): boolean {
  return rankOrder != null && rankOrder > managerRank;
}

/** 기술인력 판정 — 통합허가 대행업(env) 또는 엔지니어링(eng) 등급이 있는 직원. */
export function isTechnicalStaff(envGrade: string, engGrade: string): boolean {
  return Boolean(envGrade.trim() || engGrade.trim());
}

/** 기술인력 명단·인원(staff.technical) 등급 기준 — 통합허가 대행업 기술인력 등급(고급·일반)이 있는 재직자 */
export const TECHNICAL_ENV_GRADES = ["고급인력", "일반인력"];
export function isTechnicalByGrade(envGrade: string): boolean {
  return TECHNICAL_ENV_GRADES.includes(envGrade.trim());
}

/*
 * 다른 회사로 옮긴 사람(멀티 테넌트 §6-2, 396 catalog_retained_people) — 소속 이동 도구가 이동 시점의 인사 스냅숏을 남기면
 * 재직자와 똑같이 싣는다(노출·구획·순서는 이 회사에 남은 인물 노출 설정을 그대로 쓴다). 396 미적용이면 재직자만.
 */
const PEOPLE_SELECT = `SELECT x.employee_id, x.name, x.dept_id, x.dept_name, x.position_name, x.rank_order,
              x.env_grade, x.eng_grade, x.hired_at, x.photo_public_path,
              (m.employee_id IS NOT NULL) AS has_meta,
              m.display_override, m.section_override, m.order_no, m.role_label, m.bio_short, m.edu_override, m.cert_override, m.photo_consent, m.photo_asset_id, m.tech_override,
              (SELECT MAX(rank_order) FROM positions WHERE position_name = $1) AS manager_rank
         FROM (
           SELECT e.employee_id, e.name, e.dept_id, d.dept_name, p.position_name, p.rank_order,
                  COALESCE(e.env_grade, '') AS env_grade, COALESCE(e.eng_grade, '') AS eng_grade,
                  COALESCE(e.hired_at, '') AS hired_at, e.photo_public_path
             FROM employee_profiles e
             LEFT JOIN departments d ON d.dept_id = e.dept_id
             LEFT JOIN positions p ON p.position_id = e.position_id
            WHERE COALESCE(e.status, 'active') = 'active'
           /*RETAINED*/
         ) x
         LEFT JOIN catalog_people_meta m ON m.employee_id = x.employee_id
        ORDER BY m.order_no ASC NULLS LAST, x.rank_order DESC NULLS LAST, x.hired_at ASC NULLS LAST, x.name ASC`;
const RETAINED_UNION = `UNION ALL
           SELECT r.employee_id, r.name, NULL, r.dept_name, r.position_name, r.rank_order,
                  COALESCE(r.env_grade, ''), COALESCE(r.eng_grade, ''), COALESCE(r.hired_at, ''), r.photo_public_path
             FROM catalog_retained_people r
            WHERE r.status = 'active' AND NOT EXISTS (SELECT 1 FROM employee_profiles e2 WHERE e2.employee_id = r.employee_id)`;

/** 표가 없으면(마이그레이션 전) 42P01 — 그 경우만 대체 경로로 간다. */
export const isMissingRelation = (err: unknown): boolean => (err as { code?: string })?.code === "42P01";

export async function listCatalogPeople(): Promise<CatalogPerson[]> {
  const db = await getDb();
  let raw;
  try {
    raw = await db.exec(PEOPLE_SELECT.replace("/*RETAINED*/", RETAINED_UNION), [MANAGER_POSITION_NAME]);
  } catch (err) {
    if (!isMissingRelation(err)) throw err; // 396 전
    raw = await db.exec(PEOPLE_SELECT.replace("/*RETAINED*/", ""), [MANAGER_POSITION_NAME]);
  }
  const rows = rowsToObjects(raw);
  return rows.map((r) => {
    const deptId = r.dept_id != null ? String(r.dept_id) : null;
    const rankOrder = r.rank_order != null ? Number(r.rank_order) : null;
    const meta: CatalogPersonMeta | null = r.has_meta
      ? {
          displayOverride: (s(r.display_override) === "always" || s(r.display_override) === "never"
            ? s(r.display_override)
            : "auto") as DisplayOverride,
          sectionOverride: s(r.section_override) === "exec" ? "exec" : s(r.section_override) === "staff" ? "staff" : null,
          orderNo: r.order_no != null ? Number(r.order_no) : null,
          roleLabel: s(r.role_label),
          bioShort: s(r.bio_short),
          eduOverride: s(r.edu_override),
          certOverride: s(r.cert_override),
          photoConsent: r.photo_consent == null ? null : Number(r.photo_consent) === 1,
          photoAssetId: r.photo_asset_id != null ? String(r.photo_asset_id) : null,
          techOverride: r.tech_override == null ? null : Number(r.tech_override) === 1,
        }
      : null;
    const managerRank = r.manager_rank != null ? Number(r.manager_rank) : MANAGER_RANK_FALLBACK;
    const execRule = isExecByRule(rankOrder, managerRank);
    const section: "exec" | "staff" = meta?.sectionOverride ?? (execRule ? "exec" : "staff");
    const envGrade = s(r.env_grade);
    const engGrade = s(r.eng_grade);
    const override = meta?.displayOverride ?? "auto";
    // 직원 자동 게재 — 등급 보유, 또는 기술인력 명단 넣기·빼기(356)를 정했으면 그것을 따른다
    const autoShown = section === "exec" ? true : meta?.techOverride ?? isTechnicalStaff(envGrade, engGrade);
    const shown = override === "always" ? true : override === "never" ? false : autoShown;
    const photoPath = s(r.photo_public_path) || null;
    const hasPhoto = Boolean(meta?.photoAssetId || photoPath);
    const consent = meta?.photoConsent ?? null;
    const photoShown = shown && hasPhoto && (section === "exec" ? consent !== false : consent === true);
    const techByGrade = isTechnicalByGrade(envGrade);
    return {
      employeeId: s(r.employee_id),
      name: s(r.name),
      deptId,
      deptName: s(r.dept_name),
      positionName: s(r.position_name),
      rankOrder,
      envGrade,
      engGrade,
      hiredAt: s(r.hired_at),
      photoPath,
      hasPhoto,
      isExecByRule: execRule,
      section,
      shown,
      photoShown,
      isTechnicalByGrade: techByGrade,
      isTechnical: meta?.techOverride ?? techByGrade,
      inTechList: meta?.techOverride ?? (techByGrade && section === "staff"),
      meta,
    };
  });
}

export interface PersonMetaPatch {
  displayOverride?: DisplayOverride;
  sectionOverride?: "exec" | "staff" | null;
  orderNo?: number | null;
  roleLabel?: string;
  bioShort?: string;
  eduOverride?: string;
  certOverride?: string;
  photoConsent?: boolean | null;
  /** 소개서 전용 사진(catalog_assets id). null = 지우고 인사 사진 사용 */
  photoAssetId?: string | null;
  /** 기술인력 — null 자동 · true 명단에 넣기 · false 기술인력 빼기(356) */
  techOverride?: boolean | null;
}

export async function savePersonMeta(employeeId: string, patch: PersonMetaPatch, actorUserId: string | null): Promise<void> {
  const id = s(employeeId);
  if (!id) throw Object.assign(new Error("employeeId 가 필요합니다."), { status: 400 });
  const now = new Date().toISOString();
  const sets: string[] = [];
  const params: unknown[] = [id, now, actorUserId];
  const push = (col: string, val: unknown) => {
    params.push(val);
    sets.push(`${col} = $${params.length}`);
  };
  if (patch.displayOverride !== undefined) {
    push("display_override", patch.displayOverride === "always" || patch.displayOverride === "never" ? patch.displayOverride : "auto");
  }
  if (patch.sectionOverride !== undefined) push("section_override", patch.sectionOverride === "exec" || patch.sectionOverride === "staff" ? patch.sectionOverride : null);
  if (patch.orderNo !== undefined) push("order_no", patch.orderNo == null || !Number.isFinite(Number(patch.orderNo)) ? null : Math.round(Number(patch.orderNo)));
  if (patch.roleLabel !== undefined) push("role_label", s(patch.roleLabel).slice(0, 100) || null);
  if (patch.bioShort !== undefined) push("bio_short", s(patch.bioShort).slice(0, 1000) || null);
  if (patch.eduOverride !== undefined) push("edu_override", s(patch.eduOverride).slice(0, 200) || null);
  if (patch.certOverride !== undefined) push("cert_override", s(patch.certOverride).slice(0, 300) || null);
  if (patch.photoConsent !== undefined) push("photo_consent", patch.photoConsent == null ? null : patch.photoConsent ? 1 : 0);
  if (patch.techOverride !== undefined) push("tech_override", patch.techOverride == null ? null : patch.techOverride ? 1 : 0);
  if (patch.photoAssetId !== undefined) {
    // 없는 자산 id 는 연결하지 않는다
    params.push(s(patch.photoAssetId) || null);
    sets.push(`photo_asset_id = (SELECT asset_id FROM catalog_assets WHERE asset_id = $${params.length})`);
  }
  // 다른 회사로 옮긴 사람(396 스냅숏)도 노출 설정을 만들 수 있다 — 396 전이면 재직자만.
  const hasRetained = rowsToObjects(
    await (await getDb()).exec(`SELECT to_regclass('catalog_retained_people') IS NOT NULL AS ok`)
  )[0]?.ok === true;
  await withDbWrite(async (txn) => {
    await txn.run(
      `INSERT INTO catalog_people_meta (employee_id, updated_by, updated_at)
       SELECT employee_id, $3, $2 FROM employee_profiles WHERE employee_id = $1
       ${hasRetained ? "UNION SELECT employee_id, $3, $2 FROM catalog_retained_people WHERE employee_id = $1 AND status = 'active'" : ""}
       ON CONFLICT (employee_id) DO NOTHING`,
      params.slice(0, 3)
    );
    if (sets.length > 0) {
      await txn.run(
        `UPDATE catalog_people_meta SET ${sets.join(", ")}, updated_by = $3, updated_at = $2 WHERE employee_id = $1`,
        params
      );
    }
  });
}

// ─────────────────────────────── 직접 입력 임원(촉탁) ───────────────────────────────

export { EXTRA_EMPLOYMENT_TYPES } from "./people-types";
export type { CatalogExtraPerson } from "./people-types";

function mapExtra(r: Record<string, unknown>): CatalogExtraPerson {
  const t = s(r.employment_type);
  return {
    personId: s(r.person_id),
    name: s(r.name),
    roleLabel: s(r.role_label),
    employmentType: ((EXTRA_EMPLOYMENT_TYPES as readonly string[]).includes(t) ? t : "촉탁") as CatalogExtraPerson["employmentType"],
    bioShort: s(r.bio_short),
    career: s(r.career),
    edu: s(r.edu),
    cert: s(r.cert),
    photoAssetId: r.photo_asset_id != null ? String(r.photo_asset_id) : null,
    photoConsent: r.photo_consent == null ? null : Number(r.photo_consent) === 1,
    orderNo: r.order_no != null ? Number(r.order_no) : null,
    isPublic: Number(r.is_public ?? 1) === 1,
    countInTotal: Number(r.count_in_total ?? 1) === 1,
  };
}

export async function listExtraPeople(): Promise<CatalogExtraPerson[]> {
  const db = await getDb();
  const rows = rowsToObjects(await db.exec("SELECT * FROM catalog_extra_people ORDER BY order_no ASC NULLS LAST, name ASC"));
  return rows.map(mapExtra);
}

export async function saveExtraPerson(input: Partial<CatalogExtraPerson> & { name: string }, actorUserId: string | null): Promise<string> {
  const name = s(input.name);
  if (!name) throw Object.assign(new Error("이름을 입력하세요."), { status: 400 });
  const personId = s(input.personId) || "cxp_" + crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  const type = (EXTRA_EMPLOYMENT_TYPES as readonly string[]).includes(s(input.employmentType)) ? s(input.employmentType) : "촉탁";
  const orderNo = input.orderNo == null || !Number.isFinite(Number(input.orderNo)) ? null : Math.round(Number(input.orderNo));
  const now = new Date().toISOString();
  await withDbWrite(async (txn) => {
    await txn.run(
      `INSERT INTO catalog_extra_people
         (person_id, name, role_label, employment_type, bio_short, career, photo_asset_id, order_no, is_public, count_in_total,
          created_at, created_by, updated_at, updated_by, edu, cert, photo_consent)
       VALUES ($1, $2, $3, $4, $5, $6, (SELECT asset_id FROM catalog_assets WHERE asset_id = $7), $8, $9, $10, $11, $12, $11, $12, $13, $14, $15)
       ON CONFLICT (person_id) DO UPDATE SET
         name = EXCLUDED.name, role_label = EXCLUDED.role_label, employment_type = EXCLUDED.employment_type,
         bio_short = EXCLUDED.bio_short, career = EXCLUDED.career, photo_asset_id = EXCLUDED.photo_asset_id,
         edu = EXCLUDED.edu, cert = EXCLUDED.cert, photo_consent = EXCLUDED.photo_consent,
         order_no = EXCLUDED.order_no, is_public = EXCLUDED.is_public, count_in_total = EXCLUDED.count_in_total,
         updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by`,
      [
        personId,
        name.slice(0, 50),
        s(input.roleLabel).slice(0, 100) || null,
        type,
        s(input.bioShort).slice(0, 1000) || null,
        s(input.career).slice(0, 4000) || null,
        s(input.photoAssetId) || null,
        orderNo,
        input.isPublic === false ? 0 : 1,
        input.countInTotal === false ? 0 : 1,
        now,
        actorUserId,
        s(input.edu).slice(0, 200) || null,
        s(input.cert).slice(0, 300) || null,
        input.photoConsent == null ? null : input.photoConsent ? 1 : 0,
      ]
    );
  });
  return personId;
}

export async function deleteExtraPerson(personId: string): Promise<void> {
  await withDbWrite(async (txn) => {
    await txn.run("DELETE FROM catalog_extra_people WHERE person_id = $1", [s(personId)]);
  });
}

// ─────────────────────────────── 자문위원 ───────────────────────────────

export interface CatalogAdvisor {
  advisorId: string;
  name: string;
  field: string;
  org: string;
  title: string;
  career: string;
  orderNo: number;
  isPublic: boolean;
}

function mapAdvisor(r: Record<string, unknown>): CatalogAdvisor {
  return {
    advisorId: s(r.advisor_id),
    name: s(r.name),
    field: s(r.field),
    org: s(r.org),
    title: s(r.title),
    career: s(r.career),
    orderNo: Number(r.order_no ?? 0),
    isPublic: Number(r.is_public ?? 1) === 1,
  };
}

export async function listAdvisors(): Promise<CatalogAdvisor[]> {
  const db = await getDb();
  const rows = rowsToObjects(await db.exec("SELECT * FROM catalog_advisors ORDER BY order_no ASC, name ASC"));
  return rows.map(mapAdvisor);
}

export async function saveAdvisor(
  input: Partial<CatalogAdvisor> & { name: string },
  actorUserId: string | null
): Promise<CatalogAdvisor> {
  const name = s(input.name);
  if (!name) throw Object.assign(new Error("자문위원 이름을 입력하세요."), { status: 400 });
  const advisorId = s(input.advisorId) || "cad_" + crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  const now = new Date().toISOString();
  await withDbWrite(async (txn) => {
    await txn.run(
      `INSERT INTO catalog_advisors (advisor_id, name, field, org, title, career, order_no, is_public, created_at, updated_at, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9, $10)
       ON CONFLICT (advisor_id) DO UPDATE SET
         name = EXCLUDED.name, field = EXCLUDED.field, org = EXCLUDED.org, title = EXCLUDED.title,
         career = EXCLUDED.career, order_no = EXCLUDED.order_no, is_public = EXCLUDED.is_public,
         updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by`,
      [
        advisorId,
        name.slice(0, 50),
        s(input.field).slice(0, 100) || null,
        s(input.org).slice(0, 200) || null,
        s(input.title).slice(0, 100) || null,
        s(input.career).slice(0, 2000) || null,
        Number.isFinite(Number(input.orderNo)) ? Math.round(Number(input.orderNo)) : 0,
        input.isPublic === false ? 0 : 1,
        now,
        actorUserId,
      ]
    );
  });
  return (await listAdvisors()).find((a) => a.advisorId === advisorId)!;
}

export async function deleteAdvisor(advisorId: string): Promise<void> {
  await withDbWrite(async (txn) => {
    await txn.run("DELETE FROM catalog_advisors WHERE advisor_id = $1", [s(advisorId)]);
  });
}
