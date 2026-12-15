/**
 * 계약 수정 가드 + 미배정 계약 지정 예외.
 *
 * 부서장(tpl-dept-lead)은 345 로 매출 계약 전체를 열람하지만 contract.edit 는 self_dept 다. 계약 부서 범위는
 * owning_dept_id 또는 부서원 참여로 정해지므로, 수행 부서·수행인력이 모두 비어 있는 계약(스테이징 kesi 1,285건 중
 * 866건, 2026-12-15 실측)은 어느 부서에도 속하지 않아 공정표/수행인력 모달의 저장이 전부 403 이었다.
 *
 * 예외는 "미배정 계약을 자기 범위 부서의 계약으로 지정하는 저장"뿐이다 — 수행 부서만 바꾸는 PATCH, 수행인력 저장.
 * 다른 항목 수정·다른 부서로의 지정·이미 다른 부서에 속한 계약은 종전대로 contract.edit 범위를 따른다.
 */
import { getDb, rowsToObjects } from "@/lib/db";
import { AuthError, requirePermission, requireSession, type AuthContext } from "./guards";
import { canClaimUnassignedContract, checkPermission, loadUserAccess } from "./rbac";

/** 수행 부서(owning_dept_id)도 수행인력(service_participants)도 없는 계약인가. */
export async function isUnassignedContract(contractId: string): Promise<boolean> {
  const db = await getDb();
  const rows = rowsToObjects(
    await db.exec(
      `SELECT 1
         FROM contracts c
        WHERE c.contract_id = $1
          AND c.owning_dept_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM service_participants sp WHERE sp.contract_id = c.contract_id)`,
      [contractId]
    )
  );
  return rows.length > 0;
}

/** 직원들의 주 소속 부서 — 계약 부서 범위(부서원 참여)와 같은 기준(employee_profiles.dept_id). */
export async function primaryDeptIdsOf(employeeIds: readonly string[]): Promise<string[]> {
  const ids = [...new Set(employeeIds.filter(Boolean))];
  if (ids.length === 0) return [];
  const db = await getDb();
  const rows = rowsToObjects(
    await db.exec(
      `SELECT DISTINCT dept_id FROM employee_profiles WHERE employee_id = ANY($1) AND dept_id IS NOT NULL`,
      [ids]
    )
  );
  return rows.map((r) => String(r.dept_id));
}

/**
 * contract.edit(target 계약) 또는 미배정 계약 지정 예외로 통과시킨다.
 * claimDeptIds = 저장 뒤 계약이 속할 부서. 비어 있으면 예외를 적용하지 않는다.
 */
export async function requireContractEditOrClaim(
  contractId: string,
  claimDeptIds: () => Promise<readonly string[]> | readonly string[]
): Promise<AuthContext> {
  // 비상 호환 모드(RBAC_ENFORCE=false)는 종전 가드 그대로(관리자만).
  if (process.env.RBAC_ENFORCE === "false") {
    return requirePermission("contract.edit", { target: { contractId } });
  }
  const ctx = await requireSession();
  const access = await loadUserAccess(ctx.userId);
  if (checkPermission(access, "contract.edit", { contractId })) return ctx;
  const depts = await claimDeptIds();
  if (depts.length > 0 && canClaimUnassignedContract(access, depts) && (await isUnassignedContract(contractId))) {
    return ctx;
  }
  throw new AuthError("이 작업을 수행할 권한이 없습니다.", 403);
}
