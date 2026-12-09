import { rowsToObjects, type PgDatabase } from "@/lib/db";

/*
 * 사업장 병합(app/api/facilities/merge)이 원본 사업장에서 남길 사업장으로 옮기는 참조 목록.
 * 라우트 파일은 핸들러 외의 이름을 내보낼 수 없어 여기 둔다(시험이 391 함수와 대조한다).
 *
 * 멀티 테넌트(MT-4, 390·391): 사업장은 그룹 공유이고 계약·견적 등은 회사 소유다. RLS 뒤 병합은 자기 회사 행만 옮길 수 있으므로,
 *   다른 그룹사 참조가 있으면 병합을 막는다(facilityForeignMergeRefs). 회사 간 이전은 별도 설계(계획서 MT-4 기록).
 */

/**
 * source facility 를 가리키는 참조 중 **중복 걱정 없이 그대로 옮길 수 있는** 것들.
 * (대리키 PK 라 같은 facility 행이 둘 있어도 무방한 테이블)
 * permits 는 승계 이력을 따로 남기므로 라우트 본문에서 별도 처리한다.
 */
export const FACILITY_REF_COLUMNS: Array<{ table: string; column: string }> = [
  // 계약 — counterparty_facility_id 는 ON DELETE RESTRICT 라 재할당하지 않으면 병합이 아예 실패한다.
  { table: "contracts", column: "counterparty_facility_id" },
  { table: "contracts", column: "facility_id" },
  { table: "contract_outsourcing", column: "counterparty_facility_id" },
  { table: "contract_agreements", column: "counterparty_facility_id" },
  // 매입 계약 계약상대 — 외래키(NO ACTION)라 옮기지 않으면 원본 삭제가 실패한다(2026-12-05 목록 누락 보완).
  { table: "purchase_contracts", column: "counterparty_facility_id" },
  { table: "agreement_templates", column: "origin_facility_id" },
  { table: "deliverable_templates", column: "owner_facility_id" },
  { table: "work_plan_items", column: "facility_id" },
  // 사업장 부속 정보 — ON DELETE CASCADE 라 재할당하지 않으면 source 삭제와 함께 사라진다.
  { table: "facility_business_certificates", column: "facility_id" },
  { table: "facility_aliases", column: "facility_id" },
  { table: "facility_manual_products", column: "facility_id" },
  { table: "facility_contact_people", column: "facility_id" },
  { table: "facility_contact_departments", column: "facility_id" },
  { table: "facility_contact_logs", column: "facility_id" },
  // 영업·견적·정보
  { table: "sales_projects", column: "facility_id" },
  { table: "intel_signals", column: "facility_id" },
  { table: "quotation_sites", column: "facility_id" },
  // 재무 — 수금 자동대조 학습/판정과 세금계산서 귀속(FK 는 없지만 논리 참조)
  { table: "bank_remitter_links", column: "facility_id" },
  { table: "recon_matches", column: "matched_facility_id" },
  { table: "tax_invoices", column: "invoicee_facility_id" },
];

/**
 * facility 컬럼이 PK/UNIQUE 의 일부라 그대로 옮기면 중복 충돌이 나는 참조.
 * target 에 같은 키의 행이 이미 있으면 source 행을 버리고(=target 값 우선), 없으면 옮긴다.
 * keys = facility 컬럼과 함께 유일성을 이루는 나머지 컬럼.
 */
export const FACILITY_REF_UNIQUE_GUARDED: Array<{ table: string; column: string; keys: string[] }> = [
  { table: "contract_facilities", column: "facility_id", keys: ["contract_id", "relation_type"] },
  { table: "facility_facility_info", column: "facility_id", keys: [] },
  { table: "facility_order_info", column: "facility_id", keys: [] },
  { table: "facility_annual_reports", column: "facility_id", keys: [] },
  { table: "facility_facility_documents", column: "facility_id", keys: ["doc_type"] },
  { table: "facility_contact_main_numbers", column: "facility_id", keys: [] },
  { table: "facility_group_memberships", column: "facility_id", keys: [] },
  { table: "facility_service_categories", column: "facility_id", keys: ["category"] },
];

type Db = Pick<PgDatabase, "exec">;

/**
 * 주소록 간이 등록 기록(357)을 남길 사업장으로 옮긴다. 외래키가 없어 옮기지 않으면 간이 등록 목록에서 사라지고
 * 담당자의 '간이' 표시를 끝낼 수 없다. 업체 행은 사업장마다 하나라(uq_contact_quick_facility) 겹치는 쪽은 버린다.
 * 옮긴 행 수를 돌려준다.
 */
export async function moveQuickRegistrations(db: Db, targetId: string, sourceIds: string[]): Promise<number> {
  await db.exec(
    `DELETE FROM contact_quick_registrations s
      WHERE s.kind = 'facility' AND s.facility_id = ANY($2::text[])
        AND EXISTS (
          SELECT 1 FROM contact_quick_registrations x
           WHERE x.kind = 'facility'
             AND (x.facility_id = $1 OR (x.facility_id = ANY($2::text[]) AND x.quick_id < s.quick_id))
        )`,
    [targetId, sourceIds]
  );
  return rowsToObjects(
    await db.exec(`UPDATE contact_quick_registrations SET facility_id = $1 WHERE facility_id = ANY($2::text[]) RETURNING quick_id`, [targetId, sourceIds])
  ).length;
}

/**
 * 원본 사업장들을 가리키는 다른 그룹사 행(391 facility_group_merge_refs — 회사 이름·건수만).
 * 함수가 없으면(391 적용 전) 빈 목록 — 트랜잭션 안에서 부르므로 오류 대신 먼저 있는지 본다.
 */
export async function facilityForeignMergeRefs(db: Db, facilityIds: string[]): Promise<Array<{ tenantName: string; count: number }>> {
  const has = rowsToObjects(await db.exec(`SELECT to_regprocedure('facility_group_merge_refs(text[])') IS NOT NULL AS ok`, []))[0];
  if (!has || !(has.ok === true || has.ok === "t")) return [];
  const rows = rowsToObjects(
    await db.exec(
      `SELECT tenant_name, ref_count AS n
         FROM facility_group_merge_refs($1::text[])
        WHERE tenant_id IS DISTINCT FROM current_setting('app.tenant_id', true)`,
      [facilityIds]
    )
  );
  return rows.map((x) => ({ tenantName: String(x.tenant_name ?? ""), count: Number(x.n ?? 0) })).filter((x) => x.count > 0);
}

/** 다른 그룹사 참조가 있을 때 병합을 막는 안내 — 없으면 null. */
export function facilityMergeBlockedMessage(others: Array<{ tenantName: string; count: number }>): string | null {
  if (!others.length) return null;
  const parts = others.map((o) => `${o.tenantName} 자료 ${o.count}건`).join("·");
  return `합칠 사업장을 다른 그룹사도 쓰고 있어 병합할 수 없습니다 — ${parts}. 그 회사 자료는 이 회사에서 옮길 수 없습니다. 관리자에게 문의하세요.`;
}
