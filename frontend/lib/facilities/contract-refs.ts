import { rowsToObjects, type PgDatabase } from "@/lib/db";

/*
 * 사업장을 쓰는 살아 있는 계약(사용자 지시 2026-11-18) — 사업장 삭제 전에 확인한다.
 * 예전에는 삭제가 계약 참조를 보지 않아, 중복 사업장을 지우면서 그 사업장을 계약상대로 쓰던 계약 20건이
 * 지워진 사업장을 가리키게 됐다(372 로 재연결). 중복 사업장은 삭제 대신 [중복 병합](api/facilities/merge — 계약 참조를 옮긴다)으로 합친다.
 *   매출 계약: 계약상대(counterparty_facility_id)·대상사업장(facility_id)·통합허가 대상사업장(contract_facilities)
 *   매입 계약: 계약상대(purchase_contracts.counterparty_facility_id)
 * 멀티 테넌트(MT-3, 389): 사업장은 그룹 공유이고 계약은 회사 소유다. 이 회사 계약은 이름까지 보여 주고, 다른 그룹사 계약은
 *   소유자 권한 함수 facility_group_references 로 회사 이름·건수만 센다(MT-4 RLS 뒤에도 다른 회사 계약을 놓치지 않게).
 */

export interface FacilityContractRefs {
  sales: number;
  purchase: number;
  /** 앞의 몇 건 계약명(안내용) — 이 회사 계약만 */
  titles: string[];
  /** 같은 사업장을 쓰는 다른 그룹사 계약(회사 이름·건수만, 389) */
  otherTenants?: Array<{ tenantName: string; count: number }>;
}

type Db = Pick<PgDatabase, "exec">;

export async function facilityContractRefs(db: Db, facilityId: string): Promise<FacilityContractRefs> {
  const rows = rowsToObjects(
    await db.exec(
      `WITH sales AS (
         SELECT c.contract_id, c.contract_title, COALESCE(NULLIF(c.contract_date, ''), c.created_at) AS d
           FROM contracts c
          WHERE c.deleted_at IS NULL AND c.tenant_id = current_setting('app.tenant_id', true)
            AND (c.counterparty_facility_id = $1 OR c.facility_id = $1
                 OR EXISTS (SELECT 1 FROM contract_facilities cf WHERE cf.contract_id = c.contract_id AND cf.facility_id = $1))
       ), purchase AS (
         SELECT p.purchase_contract_id, p.contract_title, COALESCE(p.contract_date, '') AS d
           FROM purchase_contracts p
          WHERE p.deleted_at IS NULL AND p.tenant_id = current_setting('app.tenant_id', true)
            AND p.counterparty_facility_id = $1
       )
       SELECT (SELECT COUNT(*) FROM sales) AS sales_n,
              (SELECT COUNT(*) FROM purchase) AS purchase_n,
              (SELECT string_agg(t, E'\\n') FROM (
                 SELECT contract_title AS t FROM (SELECT contract_title, d FROM sales UNION ALL SELECT contract_title, d FROM purchase) u
                  ORDER BY d DESC NULLS LAST LIMIT 3) x) AS titles`,
      [facilityId]
    )
  );
  const r = rows[0] ?? {};
  return {
    sales: Number(r.sales_n ?? 0),
    purchase: Number(r.purchase_n ?? 0),
    titles: String(r.titles ?? "").split("\n").map((t) => t.trim()).filter(Boolean),
    otherTenants: await otherTenantRefs(db, facilityId),
  };
}

/**
 * 다른 그룹사 계약 건수(389 facility_group_references). 함수가 없으면(389 적용 전) 빈 목록 —
 * 트랜잭션 안에서 부르므로 오류로 확인하지 않고 먼저 있는지 본다(오류는 트랜잭션을 깨뜨린다).
 */
async function otherTenantRefs(db: Db, facilityId: string): Promise<Array<{ tenantName: string; count: number }>> {
  const has = rowsToObjects(await db.exec(`SELECT to_regprocedure('facility_group_references(text)') IS NOT NULL AS ok`, []))[0];
  if (!has || !(has.ok === true || has.ok === "t")) return [];
  const rows = rowsToObjects(
    await db.exec(
      `SELECT tenant_name, sales_count + purchase_count AS n
         FROM facility_group_references($1)
        WHERE tenant_id IS DISTINCT FROM current_setting('app.tenant_id', true)`,
      [facilityId]
    )
  );
  return rows.map((x) => ({ tenantName: String(x.tenant_name ?? ""), count: Number(x.n ?? 0) })).filter((x) => x.count > 0);
}

/** 삭제를 막을 때 보여 줄 안내 — 계약이 없으면 null. 다른 그룹사 계약은 회사 이름·건수만(계약 이름은 그 회사만 본다). */
export function facilityDeleteBlockedMessage(refs: FacilityContractRefs): string | null {
  const others = refs.otherTenants ?? [];
  const total = refs.sales + refs.purchase;
  if (total === 0 && !others.length) return null;
  const parts = [
    refs.sales ? `매출 계약 ${refs.sales}건` : "",
    refs.purchase ? `매입 계약 ${refs.purchase}건` : "",
    ...others.map((o) => `${o.tenantName} 계약 ${o.count}건`),
  ]
    .filter(Boolean)
    .join("·");
  const sample = refs.titles.length ? ` (예: ${refs.titles.join(", ")}${total > refs.titles.length ? " 등" : ""})` : "";
  return `이 사업장을 쓰는 계약이 있어 지울 수 없습니다 — ${parts}${sample}. 중복 사업장이면 [중복 병합]으로 남길 사업장에 합치세요(계약이 함께 옮겨집니다).`;
}
