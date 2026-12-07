import crypto from "node:crypto";
import { getDb, rowsToObjects, withDbWrite, type PgDatabase } from "@/lib/db";
import { listDeptPosts } from "@/lib/org/posts";
import {
  DEPARTMENT_DELETE_BLOCKERS,
  DEPARTMENT_DELETE_CASCADES,
  departmentRefWhere,
  type DepartmentRefSpec,
} from "./department-references";

export interface DepartmentRow {
  deptId: string;
  deptName: string;
  deptKind: string;
  parentDeptId: string | null;
  displayOrder: number;
  accentColor: string | null;
  isActive: boolean;
}

export interface PositionRow {
  positionId: string;
  positionName: string;
  rankOrder: number;
  isActive: boolean;
}

export interface OrganizationEmployeeRow {
  employeeId: string;
  userId: string | null;
  name: string;
  deptId: string | null;
  positionId: string | null;
  positionName: string | null;
  positionRankOrder: number | null;
  email: string | null;
  status: "active" | "inactive";
}

export interface OrganizationSnapshot {
  departments: DepartmentRow[];
  positions: PositionRow[];
  departmentPositions: Array<{ deptId: string; positionId: string; displayOrder: number }>;
  employees: OrganizationEmployeeRow[];
  /** 부서장 보직(300, 겸직 포함) — 조직도 부서 노드 표시용. 300 적용 전이면 빈 배열. */
  deptHeads: Array<{ deptId: string; employeeId: string; name: string; isPrimary: boolean }>;
}

export interface DepartmentInput {
  deptId?: string;
  deptName: string;
  deptKind: string;
  parentDeptId?: string | null;
  displayOrder?: number;
  accentColor?: string | null;
  isActive?: boolean;
  positionIds?: string[];
}

function boolInt(value: unknown): boolean {
  return Number(value ?? 0) === 1 || value === true;
}

function cleanId(prefix: string, value: string): string {
  const base = value
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .toLowerCase();
  return `${prefix}-${base || crypto.randomBytes(4).toString("hex")}`;
}

export async function listOrganizationSnapshot(): Promise<OrganizationSnapshot> {
  const db = await getDb();
  const [departmentsResult, positionsResult, departmentPositionsResult, employeesResult] =
    await Promise.all([
      db.exec(
        "SELECT dept_id, dept_name, dept_kind, parent_dept_id, display_order, accent_color, is_active FROM departments ORDER BY display_order ASC, dept_name ASC"
      ),
      db.exec(
        "SELECT position_id, position_name, rank_order, is_active FROM positions ORDER BY rank_order DESC, position_name ASC"
      ),
      db.exec(
        "SELECT dept_id, position_id, display_order FROM department_positions ORDER BY dept_id ASC, display_order DESC"
      ),
      db.exec(
        `SELECT e.employee_id, e.user_id, e.employee_no, e.name, e.dept_id, e.position_id, p.position_name, p.rank_order,
                e.email, e.status, e.hired_at, e.gender, (e.birth_date IS NOT NULL) AS has_birth_date, e.photo_public_path
           FROM employee_profiles e
           LEFT JOIN positions p ON p.position_id = e.position_id
          ORDER BY p.rank_order DESC NULLS LAST, e.name ASC`
      ),
    ]);
  const heads = (await listDeptPosts()).filter((p) => p.postKind === "head");

  return {
    deptHeads: heads.map((p) => ({ deptId: p.deptId, employeeId: p.employeeId, name: p.employeeName ?? "", isPrimary: p.isPrimary })),
    departments: rowsToObjects(departmentsResult).map((row) => ({
      deptId: String(row.dept_id ?? ""),
      deptName: String(row.dept_name ?? ""),
      deptKind: String(row.dept_kind ?? "division"),
      parentDeptId: row.parent_dept_id != null ? String(row.parent_dept_id) : null,
      displayOrder: Number(row.display_order ?? 100),
      accentColor: row.accent_color != null ? String(row.accent_color) : null,
      isActive: boolInt(row.is_active),
    })),
    positions: rowsToObjects(positionsResult).map((row) => ({
      positionId: String(row.position_id ?? ""),
      positionName: String(row.position_name ?? ""),
      rankOrder: Number(row.rank_order ?? 0),
      isActive: boolInt(row.is_active),
    })),
    departmentPositions: rowsToObjects(departmentPositionsResult).map((row) => ({
      deptId: String(row.dept_id ?? ""),
      positionId: String(row.position_id ?? ""),
      displayOrder: Number(row.display_order ?? 100),
    })),
    employees: rowsToObjects(employeesResult).map((row) => ({
      employeeId: String(row.employee_id ?? ""),
      userId: row.user_id != null ? String(row.user_id) : null,
      employeeNo: row.employee_no != null ? String(row.employee_no) : null,
      name: String(row.name ?? ""),
      deptId: row.dept_id != null ? String(row.dept_id) : null,
      positionId: row.position_id != null ? String(row.position_id) : null,
      positionName: row.position_name != null ? String(row.position_name) : null,
      positionRankOrder: row.rank_order != null ? Number(row.rank_order) : null,
      email: row.email != null ? String(row.email) : null,
      status: (String(row.status ?? "active") as "active" | "inactive"),
      hiredAt: row.hired_at != null ? String(row.hired_at) : null,
      gender: row.gender != null ? (String(row.gender) as "male" | "female") : null,
      hasBirthDate: Boolean(row.has_birth_date),
      photoPath: row.photo_public_path != null ? String(row.photo_public_path) : null,
    })),
  };
}

/**
 * 전 직원용 조직도(인원 선택 모달·공유 대상 지정) — 부서·직급·이름·메일·사진(주소록 /api/directory 와 같은 범위)만 남기고
 * 사번·입사일·성별·생년월일 보유는 비운다(형태는 OrganizationSnapshot 그대로).
 */
export async function listOrganizationDirectory(): Promise<OrganizationSnapshot> {
  const snapshot = await listOrganizationSnapshot();
  return {
    ...snapshot,
    employees: snapshot.employees.map((e) => ({
      ...e,
      employeeNo: null,
      hiredAt: null,
      gender: null,
      hasBirthDate: false,
    })),
  };
}

export interface DepartmentRefCount {
  key: string;
  label: string;
  unit: string;
  count: number;
  /** 앞쪽 몇 건의 이름(직원·하위 부서 등) */
  names: string[];
  hint: string;
}

export interface DepartmentDeletePreview {
  deptId: string;
  deptName: string;
  /** 삭제를 막는 사유 */
  blockers: DepartmentRefCount[];
  /** 함께 지워지는 부속 설정·이력 */
  cascades: DepartmentRefCount[];
  canDelete: boolean;
}

const DEPT_REF_NAME_LIMIT = 5;

async function countDepartmentRefs(db: PgDatabase, deptId: string, specs: DepartmentRefSpec[]): Promise<DepartmentRefCount[]> {
  // 아직 적용되지 않은 마이그레이션의 표는 참조가 없는 것으로 본다(트랜잭션 안이라 실패를 catch 할 수 없어 미리 거른다).
  const existing = new Set(
    rowsToObjects(
      await db.exec("SELECT t FROM unnest($1::text[]) AS t WHERE to_regclass(t) IS NOT NULL", [[...new Set(specs.map((s) => s.table))]])
    ).map((row) => String(row.t))
  );
  const out: DepartmentRefCount[] = [];
  for (const spec of specs) {
    if (!existing.has(spec.table)) continue;
    const where = departmentRefWhere(spec);
    const count = Number(
      rowsToObjects(await db.exec(`SELECT COUNT(*)::int AS n FROM ${spec.table} t WHERE ${where}`, [deptId]))[0]?.n ?? 0
    );
    if (count === 0) continue;
    const names = spec.nameSql
      ? rowsToObjects(
          await db.exec(`SELECT ${spec.nameSql} AS name FROM ${spec.table} t WHERE ${where} ORDER BY 1 LIMIT ${DEPT_REF_NAME_LIMIT}`, [deptId])
        )
          .map((row) => (row.name != null ? String(row.name) : ""))
          .filter(Boolean)
      : [];
    out.push({ key: spec.key, label: spec.label, unit: spec.unit, count, names, hint: spec.hint });
  }
  return out;
}

async function buildDepartmentDeletePreview(db: PgDatabase, deptId: string, deptName: string): Promise<DepartmentDeletePreview> {
  const blockers = await countDepartmentRefs(db, deptId, DEPARTMENT_DELETE_BLOCKERS);
  const cascades = await countDepartmentRefs(db, deptId, DEPARTMENT_DELETE_CASCADES);
  return { deptId, deptName, blockers, cascades, canDelete: blockers.length === 0 };
}

function departmentNotFound(): Error {
  return Object.assign(new Error("이미 삭제되었거나 없는 부서입니다."), { status: 404 });
}

/** 부서 삭제 미리보기 — 막는 사유와 함께 지워지는 것. 실행은 deleteDepartment 가 같은 규칙으로 다시 확인한다. */
export async function previewDepartmentDelete(deptId: string): Promise<DepartmentDeletePreview> {
  const db = await getDb();
  const row = rowsToObjects(await db.exec("SELECT dept_name FROM departments WHERE dept_id = $1", [deptId]))[0];
  if (!row) throw departmentNotFound();
  return buildDepartmentDeletePreview(db, deptId, String(row.dept_name ?? ""));
}

/**
 * 비어 있는 부서만 삭제한다. 부서 행을 먼저 잠근다 — 부서를 FK 로 가리키는 쓰기는 이 행의 공유 잠금을 잡으므로,
 * 진행 중인 쓰기는 끝난 뒤 건수에 잡히고 확인과 삭제 사이에 새 참조가 끼어들지 못한다.
 */
export async function deleteDepartment(deptId: string): Promise<DepartmentDeletePreview> {
  return withDbWrite(async (db) => {
    const row = rowsToObjects(await db.exec("SELECT dept_name FROM departments WHERE dept_id = $1 FOR UPDATE", [deptId]))[0];
    if (!row) throw departmentNotFound();
    const deptName = String(row.dept_name ?? "");
    const preview = await buildDepartmentDeletePreview(db, deptId, deptName);
    if (!preview.canDelete) {
      const summary = preview.blockers.map((item) => `${item.label} ${item.count}${item.unit}`).join(", ");
      throw Object.assign(new Error(`삭제할 수 없습니다 — ${summary}`), { status: 409 });
    }
    // 인사 이력은 FK 가 비어도 부서 이름이 글자로 남아야 한다 — 이름 없이 저장된 옛 행을 채운다.
    await db.run("UPDATE employee_hr_events SET from_dept_name = $2 WHERE from_dept_id = $1 AND from_dept_name IS NULL", [deptId, deptName]);
    await db.run("UPDATE employee_hr_events SET to_dept_name = $2 WHERE to_dept_id = $1 AND to_dept_name IS NULL", [deptId, deptName]);
    await db.run("DELETE FROM departments WHERE dept_id = $1", [deptId]);
    return preview;
  });
}

export async function saveDepartment(input: DepartmentInput): Promise<DepartmentRow> {
  const deptName = input.deptName.trim();
  if (!deptName) throw new Error("부서명이 필요합니다.");
  const deptId = input.deptId?.trim() || cleanId("dept", deptName);
  const now = new Date().toISOString();
  const saved = await withDbWrite(async (db) => {
    await db.run(
      `INSERT INTO departments (dept_id, dept_name, dept_kind, parent_dept_id, display_order, accent_color, is_active, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)
       ON CONFLICT (dept_id) DO UPDATE SET
         dept_name = EXCLUDED.dept_name,
         dept_kind = EXCLUDED.dept_kind,
         parent_dept_id = EXCLUDED.parent_dept_id,
         display_order = EXCLUDED.display_order,
         accent_color = EXCLUDED.accent_color,
         is_active = EXCLUDED.is_active,
         updated_at = EXCLUDED.updated_at`,
      [
        deptId,
        deptName,
        input.deptKind || "division",
        input.parentDeptId || null,
        input.displayOrder ?? 100,
        input.accentColor || null,
        input.isActive === false ? 0 : 1,
        now,
      ]
    );

    if (input.positionIds) {
      await db.run("DELETE FROM department_positions WHERE dept_id = $1", [deptId]);
      for (const [index, positionId] of input.positionIds.entries()) {
        await db.run(
          "INSERT INTO department_positions (dept_id, position_id, display_order) VALUES ($1, $2, $3) ON CONFLICT (dept_id, position_id) DO UPDATE SET display_order = EXCLUDED.display_order",
          [deptId, positionId, 1000 - index]
        );
      }
    }

    return {
      deptId,
      deptName,
      deptKind: input.deptKind || "division",
      parentDeptId: input.parentDeptId || null,
      displayOrder: input.displayOrder ?? 100,
      accentColor: input.accentColor || null,
      isActive: input.isActive !== false,
    } satisfies DepartmentRow;
  });
  return saved;
}

export async function savePosition(input: {
  positionId?: string;
  positionName: string;
  rankOrder?: number;
  isActive?: boolean;
  defaultTemplateId?: string | null;
}): Promise<PositionRow> {
  const positionName = input.positionName.trim();
  if (!positionName) throw new Error("직급명이 필요합니다.");
  // 새 직급 ID 는 이름과 무관한 임의 값 — position_id 는 회사 구분 없는 기본키라, 영문 이름("CEO" 등)에서 만든 ID 가
  // 다른 회사 직급과 겹치면 ON CONFLICT 가 남의 회사 행을 가리킨다(멀티 테넌트). 한글 이름은 원래도 임의 값이었다.
  const positionId = input.positionId?.trim() || `pos-${crypto.randomBytes(4).toString("hex")}`;
  const defaultTemplateId = input.defaultTemplateId?.trim() || null;
  const now = new Date().toISOString();
  await withDbWrite(async (db) => {
    await db.run(
      `INSERT INTO positions (position_id, position_name, rank_order, is_active, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $5)
       ON CONFLICT (position_id) DO UPDATE SET
         position_name = EXCLUDED.position_name,
         rank_order = EXCLUDED.rank_order,
         is_active = EXCLUDED.is_active,
         updated_at = EXCLUDED.updated_at`,
      [positionId, positionName, input.rankOrder ?? 10, input.isActive === false ? 0 : 1, now]
    );
    // 직급의 기본 권한 템플릿 매핑을 함께 생성한다. 이 매핑(position_default_templates)이
    // 계정 발급 시 '직급 기본 권한 자동 부여'의 소스이므로, 누락되면 해당 직급 인원이
    // 발급받아도 권한 템플릿을 0개 부여받는다(부사장 직급 사례). scope 는 템플릿 grant 기본값을 따르도록 NULL.
    if (defaultTemplateId) {
      await db.run(
        `INSERT INTO position_default_templates (position_id, template_id, scope_kind_default, scope_dept_default)
         VALUES ($1, $2, NULL, NULL)
         ON CONFLICT (position_id, template_id) DO NOTHING`,
        [positionId, defaultTemplateId]
      );
    }
  });
  return {
    positionId,
    positionName,
    rankOrder: input.rankOrder ?? 10,
    isActive: input.isActive !== false,
  };
}

/**
 * 직급 삭제 — 그 직급을 쓰는 직원·계정·인사 이력이 있으면 막는다(외래키가 ON DELETE SET NULL 이라 지우면 직원 직급이
 * 조용히 비고 승진 이력의 직급이 사라진다). 부서의 '사용 가능 직급' 연결과 기본 권한 템플릿은 함께 지워진다.
 */
export async function deletePosition(positionId: string): Promise<void> {
  if (!positionId) throw new Error("positionId가 필요합니다.");
  await withDbWrite(async (db) => {
    const usage = await positionPeopleUsage(db, positionId);
    if (usage.total > 0) {
      throw Object.assign(
        new Error(
          `이 직급을 쓰는 직원 ${usage.employees}명·계정 ${usage.users}개·인사 이력 ${usage.hrEvents}건이 있어 삭제할 수 없습니다. ` +
            "직원의 직급을 먼저 바꾸거나, 이름을 고쳐 계속 쓰세요."
        ),
        { status: 409 }
      );
    }
    await db.run("DELETE FROM positions WHERE position_id = $1", [positionId]);
  });
}

async function positionPeopleUsage(db: PgDatabase, positionId: string) {
  const rows = rowsToObjects(
    await db.exec(
      `SELECT (SELECT COUNT(*) FROM employee_profiles WHERE position_id = $1) AS employees,
              (SELECT COUNT(*) FROM users WHERE position_id = $1) AS users,
              (SELECT COUNT(*) FROM employee_hr_events WHERE position_id = $1) AS hr_events`,
      [positionId]
    )
  );
  const employees = Number(rows[0]?.employees ?? 0);
  const users = Number(rows[0]?.users ?? 0);
  const hrEvents = Number(rows[0]?.hr_events ?? 0);
  return { employees, users, hrEvents, total: employees + users + hrEvents };
}

/** 직급 관리 화면(/admin/users/positions)의 한 줄. */
export interface PositionAdminRow extends PositionRow {
  /** 계정 발급 때 자동 부여되는 권한 템플릿(대개 하나). */
  defaultTemplateIds: string[];
  /** 이 직급을 '사용 가능 직급'으로 켠 부서 수. */
  deptCount: number;
  /** 이 직급인 재직 직원 수. */
  activeEmployees: number;
  /** 삭제를 막는 참조(직원 전체·계정·인사 이력) 합계 — 0 이어야 삭제할 수 있다. */
  peopleRefs: number;
}

export async function listPositionsForAdmin(): Promise<PositionAdminRow[]> {
  const db = await getDb();
  const rows = rowsToObjects(
    await db.exec(
      `SELECT p.position_id, p.position_name, p.rank_order, p.is_active,
              COALESCE((SELECT array_agg(t.template_id ORDER BY t.template_id) FROM position_default_templates t
                         WHERE t.position_id = p.position_id), '{}') AS template_ids,
              (SELECT COUNT(*) FROM department_positions dp WHERE dp.position_id = p.position_id) AS dept_count,
              (SELECT COUNT(*) FROM employee_profiles e WHERE e.position_id = p.position_id AND e.status = 'active') AS active_employees,
              (SELECT COUNT(*) FROM employee_profiles e WHERE e.position_id = p.position_id)
                + (SELECT COUNT(*) FROM users u WHERE u.position_id = p.position_id)
                + (SELECT COUNT(*) FROM employee_hr_events h WHERE h.position_id = p.position_id) AS people_refs
         FROM positions p
        ORDER BY p.rank_order DESC, p.position_name ASC`
    )
  );
  return rows.map((row) => ({
    positionId: String(row.position_id ?? ""),
    positionName: String(row.position_name ?? ""),
    rankOrder: Number(row.rank_order ?? 0),
    isActive: boolInt(row.is_active),
    defaultTemplateIds: Array.isArray(row.template_ids) ? row.template_ids.map(String) : [],
    deptCount: Number(row.dept_count ?? 0),
    activeEmployees: Number(row.active_employees ?? 0),
    peopleRefs: Number(row.people_refs ?? 0),
  }));
}

/**
 * 직급 수정(직급 관리 화면) — 이름·순위와 기본 권한 템플릿을 바꾼다. 이미 발급된 계정의 권한은 바뀌지 않는다
 * (기본 권한은 계정 발급 때 한 번 부여). defaultTemplateId 가 빈 값이면 기본 권한을 없앤다.
 */
export async function updatePositionAdmin(input: {
  positionId: string;
  positionName: string;
  rankOrder: number;
  defaultTemplateId?: string | null;
}): Promise<void> {
  const positionId = String(input.positionId ?? "").trim();
  const positionName = String(input.positionName ?? "").trim();
  const rankOrder = Number(input.rankOrder);
  if (!positionId) throw Object.assign(new Error("positionId가 필요합니다."), { status: 400 });
  if (!positionName) throw Object.assign(new Error("직급명을 입력하세요."), { status: 400 });
  if (!Number.isInteger(rankOrder) || rankOrder < 1 || rankOrder > 999) {
    throw Object.assign(new Error("순위는 1~999 사이 정수로 입력하세요."), { status: 400 });
  }
  const templateId = input.defaultTemplateId?.trim() || null;
  try {
    await withDbWrite(async (db) => {
      const updated = rowsToObjects(
        await db.exec(
          `UPDATE positions SET position_name = $2, rank_order = $3, updated_at = $4 WHERE position_id = $1 RETURNING position_id`,
          [positionId, positionName, rankOrder, new Date().toISOString()]
        )
      );
      if (!updated.length) throw Object.assign(new Error("직급을 찾을 수 없습니다."), { status: 404 });
      await db.run(
        `DELETE FROM position_default_templates WHERE position_id = $1 AND template_id IS DISTINCT FROM $2`,
        [positionId, templateId]
      );
      if (templateId) {
        await db.run(
          `INSERT INTO position_default_templates (position_id, template_id, scope_kind_default, scope_dept_default)
           VALUES ($1, $2, NULL, NULL)
           ON CONFLICT (position_id, template_id) DO NOTHING`,
          [positionId, templateId]
        );
      }
    });
  } catch (err) {
    if ((err as { code?: string })?.code === "23505") {
      throw Object.assign(new Error(`'${positionName}' 직급이 이미 있습니다.`), { status: 409 });
    }
    throw err;
  }
}
