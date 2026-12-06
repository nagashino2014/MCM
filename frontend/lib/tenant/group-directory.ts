/**
 * 그룹사 직원 목록 — 멀티 테넌트 §3-3·§3-4(389 group_member_directory()).
 *
 * 직원 표(employee_profiles)는 회사 소유라 RLS 로 다른 그룹사 직원이 보이지 않는다. 영업건처럼 그룹 공유 표(sales_*)에
 * 다른 그룹사 직원이 담당·참여자로 걸려 있으면 이름이 비고, 담당자 선택 조직도에서도 고를 수 없다.
 * 이 모듈은 389 의 소유자 권한 함수로 **같은 그룹 다른 회사 직원의 이름·회사·부서명·직급만** 읽는다(연락처·사번 등은 없음).
 */

import { getDb, rowsToObjects, type PgDatabase } from "@/lib/db";
import type { OrganizationSnapshot } from "@/lib/admin/organization";

export interface GroupMember {
  userId: string | null;
  employeeId: string;
  name: string;
  tenantId: string;
  tenantName: string;
  deptName: string | null;
  positionName: string | null;
  rankOrder: number | null;
}

/** 389 미적용(함수 없음)·권한 없음이면 빈 목록 — 화면은 그룹사 묶음 없이 지금처럼 동작한다. */
export async function listOtherGroupMembers(db?: PgDatabase): Promise<GroupMember[]> {
  try {
    const handle = db ?? (await getDb());
    const rows = rowsToObjects(
      await handle.exec(
        `SELECT user_id, employee_id, name, tenant_id, tenant_name, dept_name, position_name, rank_order
           FROM group_member_directory()
          WHERE is_active AND tenant_id IS DISTINCT FROM current_setting('app.tenant_id', true)`
      )
    );
    return rows.map((r) => ({
      userId: r.user_id == null ? null : String(r.user_id),
      employeeId: String(r.employee_id ?? ""),
      name: String(r.name ?? ""),
      tenantId: String(r.tenant_id ?? ""),
      tenantName: String(r.tenant_name ?? ""),
      deptName: r.dept_name == null ? null : String(r.dept_name),
      positionName: r.position_name == null ? null : String(r.position_name),
      rankOrder: r.rank_order == null ? null : Number(r.rank_order),
    }));
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code !== "42883" && code !== "42501") console.error("[group-directory] 조회 실패", err);
    return [];
  }
}

export const GROUP_COMPANIES_DEPT_ID = "group-companies";
export const groupCompanyDeptId = (tenantId: string) => `group:${tenantId}`;

/**
 * 조직도 아래에 "그룹사" 묶음을 붙인다 — 회사마다 하위 묶음 하나(부서명은 직원 줄의 직급 앞에 표시).
 * 다른 그룹사 직원이 없으면 그대로 돌려준다(KESI 단독일 때 화면 변화 없음).
 */
export function appendGroupCompanies(snapshot: OrganizationSnapshot, members: GroupMember[]): OrganizationSnapshot {
  const usable = members.filter((m) => m.employeeId && m.name && m.tenantId);
  if (!usable.length) return snapshot;
  const companies = new Map<string, string>();
  for (const m of usable) if (!companies.has(m.tenantId)) companies.set(m.tenantId, m.tenantName || m.tenantId);
  const maxOrder = snapshot.departments.reduce((acc, d) => Math.max(acc, d.displayOrder ?? 0), 0);
  const departments = [
    ...snapshot.departments,
    {
      deptId: GROUP_COMPANIES_DEPT_ID,
      deptName: "그룹사",
      deptKind: "division",
      parentDeptId: null,
      displayOrder: maxOrder + 1000,
      accentColor: null,
      isActive: true,
    },
    ...[...companies].map(([tenantId, tenantName], i) => ({
      deptId: groupCompanyDeptId(tenantId),
      deptName: tenantName,
      deptKind: "division",
      parentDeptId: GROUP_COMPANIES_DEPT_ID,
      displayOrder: i + 1,
      accentColor: null,
      isActive: true,
    })),
  ];
  const employees = [
    ...snapshot.employees,
    ...usable.map((m) => ({
      employeeId: m.employeeId,
      userId: null,
      name: m.name,
      deptId: groupCompanyDeptId(m.tenantId),
      positionId: null,
      positionName: [m.deptName, m.positionName].filter(Boolean).join(" ") || null,
      positionRankOrder: m.rankOrder,
      email: null,
      status: "active" as const,
    })),
  ];
  return { ...snapshot, departments, employees };
}

/**
 * 같은 그룹의 다른 활성 회사 — 회사마다 따로 해야 하는 동기화(영업 담당자 권한 등)를 돌릴 때 쓴다.
 * tenants 는 전역 표(RLS 없음)다.
 */
export async function otherGroupTenantIds(db?: PgDatabase): Promise<string[]> {
  const handle = db ?? (await getDb());
  const rows = rowsToObjects(
    await handle.exec(
      `SELECT tenant_id FROM tenants
        WHERE status = 'active' AND group_id = current_setting('app.group_id', true)
          AND tenant_id IS DISTINCT FROM current_setting('app.tenant_id', true)
        ORDER BY sort_order, tenant_id`
    )
  );
  return rows.map((r) => String(r.tenant_id));
}
