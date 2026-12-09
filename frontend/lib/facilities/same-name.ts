import { rowsToObjects, type PgDatabase } from "@/lib/db";
import { companyKey } from "@scraper/lib/contact-import/rules";
import { FACILITY_OTHER_SQL } from "@/lib/ieps/queries";
import type { SameNameFacility } from "@/lib/facilities/listing-label";

/*
 * 같은 이름 업체 확인(2026-12-09 ㈜네오 중복 등록) — 사업장 마스터에 숨겨진 기타 업체·간이 등록까지 본다.
 * 간이 등록은 사업자번호·소재지가 비어 있어 번호·상호+소재지 중복 검사로는 잡히지 않는다.
 */

type Db = Pick<PgDatabase, "exec" | "run">;

/**
 * 법인격·띄어쓰기만 다른 같은 이름의 살아 있는 사업장.
 * normalized_company_name 은 '효성화학주용연2공장'처럼 법인격 글자가 남아 LIKE 로 거르면 놓치므로 이름을 전부 읽어 비교한다.
 */
export async function findSameNameFacilities(db: Db, companyName: string): Promise<SameNameFacility[]> {
  const key = companyKey(companyName);
  if (!key) return [];
  const names = rowsToObjects(await db.exec(`SELECT facility_id, company_name FROM facilities WHERE deleted_at IS NULL`));
  const ids = names.filter((r) => companyKey(String(r.company_name ?? "")) === key).map((r) => String(r.facility_id));
  if (!ids.length) return [];
  const rows = rowsToObjects(
    await db.exec(
      `SELECT f.facility_id, f.company_name, f.site_address, f.region_sido, f.region_sigungu, f.source,
              COALESCE(NULLIF(TRIM(f.business_registration_no), ''), NULLIF(TRIM(f.site_business_registration_no), '')) AS brn,
              ${FACILITY_OTHER_SQL} AS is_other,
              EXISTS (SELECT 1 FROM permits p WHERE p.facility_id = f.facility_id) AS has_permit
         FROM facilities f
        WHERE f.facility_id = ANY($1::text[])
        ORDER BY f.created_at`,
      [ids]
    )
  );
  return rows.map((r) => {
    const brn = r.brn != null ? String(r.brn) : null;
    return {
      facilityId: String(r.facility_id),
      companyName: String(r.company_name ?? ""),
      businessRegistrationNo: brn,
      siteAddress: r.site_address != null ? String(r.site_address) : null,
      region: [r.region_sido, r.region_sigungu].filter(Boolean).join(" ") || null,
      source: r.source != null ? String(r.source) : "ieps",
      isOther: r.is_other === true,
      // 번호가 있거나 허가 자료가 있으면 이미 확인된 별개 사업장일 수 있어 입력값을 섞지 않는다.
      continuable: !brn && r.has_permit !== true,
    };
  });
}

/** 이어서 등록할 때 채우는 값 — 열 이름 그대로. */
export interface ContinueValues {
  single: Partial<
    Record<
      | "business_registration_no" | "representative_name" | "phone_number" | "memo" | "company_size" | "corporate_registration_no"
      | "business_certificate_business_type" | "business_certificate_business_item"
      | "business_certificate_corporate_registration_no" | "business_certificate_ocr_text",
      string | null
    >
  >;
  industry: { industry_code: string | null; industry_name: string | null };
  address: {
    site_address: string | null;
    normalized_address: string | null;
    region_sido: string | null;
    region_sigungu: string | null;
    additional_site_addresses: string | null;
  };
}

/**
 * 기존 업체에 이어서 등록 — 빈 칸만 채우고 이미 적힌 값은 바꾸지 않는다.
 * 간이 등록이던 곳은 수동 등록으로 바뀌고, 기타 업체 등록이 아니면 사업장 마스터로 올라온다.
 */
export async function fillFacilityBlanks(
  db: Db,
  facilityId: string,
  values: ContinueValues,
  opts: { keepOther: boolean; now: string }
): Promise<{ before: Record<string, unknown>; after: Record<string, unknown> }> {
  const row = rowsToObjects(await db.exec(`SELECT * FROM facilities WHERE facility_id = $1 AND deleted_at IS NULL FOR UPDATE`, [facilityId]))[0];
  if (!row) throw Object.assign(new Error("이어서 등록할 업체를 찾을 수 없습니다. 다시 확인하세요."), { status: 404 });
  const blank = (v: unknown) => v == null || String(v).trim() === "";
  const after: Record<string, unknown> = {};
  for (const [column, value] of Object.entries(values.single)) {
    if (!blank(value) && blank(row[column])) after[column] = value;
  }
  // 업종 코드·이름, 소재지·지역은 서로 맞아야 하므로 묶음으로 채운다.
  const { industry, address } = values;
  if ((!blank(industry.industry_code) || !blank(industry.industry_name)) && blank(row.industry_code) && blank(row.industry_name)) Object.assign(after, industry);
  if (!blank(address.site_address) && blank(row.site_address)) Object.assign(after, address, { site_address_verbatim: true });
  if (row.source === "quick-register" || row.source === "mobile-quick") after.source = "manual";
  if (!opts.keepOther && row.listing === "other") after.listing = null;
  const entries = Object.entries(after);
  const sets = [...entries.map(([column], i) => `${column} = $${i + 3}`), "updated_at = $2"].join(", ");
  await db.run(`UPDATE facilities SET ${sets} WHERE facility_id = $1`, [facilityId, opts.now, ...entries.map(([, value]) => value)] as any[]);
  return { before: Object.fromEntries(entries.map(([column]) => [column, row[column] ?? null])), after };
}
