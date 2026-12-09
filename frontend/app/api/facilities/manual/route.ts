import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { authErrorToResponse, requirePermission } from "@/lib/auth/guards";
import { withDbWrite } from "@/lib/db";
import { recordAuditLogInline } from "@/lib/auth/audit";
import {
  normalizeAddress,
  normalizeBusinessRegistrationNo,
  normalizeCompanyName,
} from "@/lib/ieps/formatters";
import { extractRegion } from "@scraper/lib/ieps/region";
import { normalizeInput } from "@scraper/lib/facility-quality/rules";
import { markReviewedWrite } from "@/lib/ieps/facility-update";
import { fillFacilityBlanks, findSameNameFacilities } from "@/lib/facilities/same-name";
import {
  normalizeFacilityCompanySize,
  normalizePurchaseContractTypes,
  normalizeServiceCategories,
  type FacilityCompanySize,
  type FacilityServiceCategory,
} from "@/lib/ieps/facility-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface CreateBody {
  corporateRegistrationNo?: string | null;
  companyName: string;
  businessRegistrationNo?: string | null;
  representativeName?: string | null;
  siteAddress?: string | null;
  // 동일 사업자등록번호로 2개 이상의 소재지를 운영하는 사업장의 보조 소재지 목록.
  additionalSiteAddresses?: (string | null | undefined)[] | null;
  phoneNumber?: string | null;
  industryCode?: string | null;
  industryName?: string | null;
  businessCertificateBusinessType?: string | null;
  businessCertificateBusinessItem?: string | null;
  businessCertificateCorporateRegistrationNo?: string | null;
  businessCertificateOcrText?: string | null;
  memo?: string | null;
  aliases?: { alias?: string; aliasType?: string | null; note?: string | null; isPrimary?: boolean }[];
  serviceCategories?: FacilityServiceCategory[];
  /** 계약 유형 중 매입 계약(334) — outsourcing·subscription·lease·management. */
  purchaseContractTypes?: string[];
  companySize?: FacilityCompanySize | null;
  // 사업자등록번호가 같은 사업장(예: 동일 법인의 본사/공장)을 관계 법인으로 묶기 위해
  // 사용자가 중복을 확인한 뒤 그대로 등록하도록 허용하는 플래그.
  allowDuplicateBusinessRegistrationNo?: boolean;
  // 등록 출처 — 모바일 명함 촬영의 간이 등록은 'mobile-quick' 으로 저장해
  // 추후 데스크톱 관리자 화면의 "임시 등록 사업장" 정보 완성 대상으로 식별한다.
  source?: "manual" | "mobile-quick";
  /** 기타 업체·기관 직접 등록(342). 없으면 사업자번호 규칙을 따른다. */
  listing?: "other" | null;
  /**
   * 같은 이름 업체 확인(2026-12-09) — 기타 업체·간이 등록까지 찾아 409 sameNameFacilities 로 돌려준다.
   * 앱·명함 등 옛 화면은 409 를 '이미 있는 사업장'으로 보고 바로 고르므로, 안내를 띄우는 화면만 켠다.
   */
  checkSameName?: boolean;
  /** 안내를 보고 고른 기존 업체 — 새로 만들지 않고 빈 칸만 채운다. */
  continueFacilityId?: string | null;
}

interface DuplicateFacility {
  facilityId: string;
  companyName: string | null;
  businessRegistrationNo: string | null;
  siteAddress: string | null;
  matchType: "businessRegistrationNo" | "companyAddress";
}

function normalizeCompanyKey(name: string | null | undefined): string | null {
  if (!name) return null;
  return name.replace(/\s+/g, "").replace(/[\(\)（）]/g, "").trim().toLowerCase();
}

function normalizeText(value: string | null | undefined): string | null {
  const text = value?.trim();
  return text ? text : null;
}

function normalizeCorporateRegistrationNo(value: string | null | undefined): string | null {
  const digits = String(value ?? "").replace(/\D/g, "");
  if (digits.length !== 13) return normalizeText(value);
  return digits.slice(0, 6) + "-" + digits.slice(6);
}

function duplicateFromRow(row: unknown[], matchType: DuplicateFacility["matchType"]): DuplicateFacility {
  return {
    facilityId: String(row[0] ?? ""),
    companyName: row[1] != null ? String(row[1]) : null,
    businessRegistrationNo: row[2] != null ? String(row[2]) : null,
    siteAddress: row[3] != null ? String(row[3]) : null,
    matchType,
  };
}

export async function POST(req: NextRequest) {
  try {
    const actor = await requirePermission("facility.edit", { fallbackRoles: ["editor"] });
    const body = (await req.json()) as CreateBody;
    if (!body?.companyName?.trim()) {
      return NextResponse.json({ error: "상호는 필수입니다." }, { status: 400 });
    }
    const companyName = normalizeCompanyName(body.companyName) ?? body.companyName.trim();
    const normCompany = normalizeCompanyKey(companyName);
    const siteAddress = normalizeInput("site_address", body.siteAddress);
    // 사용자가 직접 입력한 소재지는 시군구동 구분 로직을 적용하지 않고 입력값을 그대로 저장한다.
    // (중복 검증/지역 추출용 normalized_address는 기존대로 포맷된 값을 사용)
    const siteAddressVerbatim = (body.siteAddress ?? "").replace(/\s+/g, " ").trim() || null;
    const businessRegistrationNo = normalizeInput("business_registration_no", body.businessRegistrationNo);
    const normAddress = siteAddress?.replace(/\s+/g, " ").trim() ?? null;
    const additionalSiteAddresses = Array.isArray(body.additionalSiteAddresses)
      ? body.additionalSiteAddresses
          .map((addr) => (addr ?? "").replace(/\s+/g, " ").trim())
          .filter((addr) => !!addr && addr !== siteAddressVerbatim)
      : [];
    const additionalSiteAddressesJson = additionalSiteAddresses.length
      ? JSON.stringify(additionalSiteAddresses)
      : null;
    const region = extractRegion(siteAddress);
    const source = body.source === "mobile-quick" ? "mobile-quick" : "manual";
    const facilityId =
      "facm_" +
      crypto
        .createHash("sha256")
        .update(
          (normCompany ?? "") + "|" + (businessRegistrationNo ?? "") + "|" + Date.now()
        )
        .digest("hex")
        .slice(0, 14);
    const now = new Date().toISOString();

    const created = await withDbWrite(async (db) => {
      await markReviewedWrite(db);
      if (businessRegistrationNo && !body.allowDuplicateBusinessRegistrationNo) {
        const r = await db.exec(
          `SELECT facility_id, company_name, business_registration_no, site_address
             FROM facilities
            WHERE business_registration_no = $1
              AND deleted_at IS NULL
            LIMIT 1`,
          [businessRegistrationNo]
        );
        if (r.length && r[0].values.length) {
          return { duplicate: duplicateFromRow(r[0].values[0], "businessRegistrationNo") };
        }
      }
      const sameName = body.checkSameName || body.continueFacilityId ? await findSameNameFacilities(db, companyName) : [];
      const continueId = body.continueFacilityId ?? null;
      if (continueId && !sameName.some((f) => f.facilityId === continueId && f.continuable)) {
        throw Object.assign(new Error("이어서 등록할 수 없는 업체입니다. 상호를 확인하고 다시 등록하세요."), { status: 409 });
      }
      if (!continueId) {
        // 같은 번호의 별도 사업장으로 확인한 뒤에는 정보가 빈 업체만 다시 알린다.
        const shown = body.allowDuplicateBusinessRegistrationNo ? sameName.filter((f) => f.continuable) : sameName;
        if (shown.length) return { sameName: shown };
      }
      if (!continueId && normCompany && normAddress) {
        const r = await db.exec(
          `SELECT facility_id, company_name, business_registration_no, site_address
             FROM facilities
            WHERE normalized_company_name = $1
              AND normalized_address = $2
              AND deleted_at IS NULL
            LIMIT 1`,
          [normCompany, normAddress]
        );
        if (r.length && r[0].values.length) {
          return { duplicate: duplicateFromRow(r[0].values[0], "companyAddress") };
        }
      }
      if (continueId) {
        const filled = await fillFacilityBlanks(
          db,
          continueId,
          {
            single: {
              business_registration_no: businessRegistrationNo,
              representative_name: normalizeInput("representative_name", body.representativeName),
              phone_number: normalizeInput("phone_number", body.phoneNumber),
              memo: body.memo ?? null,
              company_size: normalizeFacilityCompanySize(body.companySize),
              corporate_registration_no: normalizeInput("corporate_registration_no", body.corporateRegistrationNo),
              business_certificate_business_type: normalizeText(body.businessCertificateBusinessType),
              business_certificate_business_item: normalizeText(body.businessCertificateBusinessItem),
              business_certificate_corporate_registration_no: normalizeCorporateRegistrationNo(body.businessCertificateCorporateRegistrationNo),
              business_certificate_ocr_text: normalizeText(body.businessCertificateOcrText),
            },
            industry: { industry_code: body.industryCode ?? null, industry_name: body.industryName ?? null },
            address: {
              site_address: siteAddressVerbatim,
              normalized_address: normAddress,
              region_sido: region.sido,
              region_sigungu: region.sigungu,
              additional_site_addresses: additionalSiteAddressesJson,
            },
          },
          { keepOther: body.listing === "other", now }
        );
        const services = normalizeServiceCategories(body.serviceCategories);
        for (const category of services) {
          await db.run(
            `INSERT INTO facility_service_categories (facility_id, category, created_at, created_by)
             VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
            [continueId, category, now, actor.userId]
          );
        }
        const purchaseContractTypes = normalizePurchaseContractTypes(body.purchaseContractTypes);
        if (purchaseContractTypes.length) {
          await db.run(
            `UPDATE facilities SET purchase_contract_types = ARRAY(SELECT DISTINCT unnest(purchase_contract_types || $1::text[])) WHERE facility_id = $2`,
            [purchaseContractTypes, continueId]
          );
        }
        for (const alias of body.aliases ?? []) {
          const text = alias.alias?.trim();
          if (!text) continue;
          await db.run(
            `INSERT INTO facility_aliases (facility_id, alias, alias_type, note, is_primary, created_at, updated_at)
             SELECT $1, $2, $3, $4,
                    CASE WHEN $5::int = 1 AND NOT EXISTS (SELECT 1 FROM facility_aliases p WHERE p.facility_id = $1 AND p.is_primary = 1) THEN 1 ELSE 0 END,
                    $6, $6
              WHERE NOT EXISTS (SELECT 1 FROM facility_aliases d WHERE d.facility_id = $1 AND d.alias = $2)`,
            [continueId, text, alias.aliasType?.trim() || null, alias.note?.trim() || null, alias.isPrimary ? 1 : 0, now]
          );
        }
        await recordAuditLogInline(db, {
          actorUserId: actor.userId,
          action: "facility_update",
          targetTable: "facilities",
          targetId: continueId,
          before: filled.before,
          after: { ...filled.after, serviceCategories: services, purchaseContractTypes, continuedFrom: "manual" },
        });
        return { facilityId: continueId, updatedExisting: true, duplicate: null };
      }
      await db.run(
        `INSERT INTO facilities
          (facility_id, company_name, business_registration_no, representative_name, site_address, phone_number,
           industry_code, industry_name, normalized_company_name, normalized_address,
          region_sido, region_sigungu, source, memo, company_size,
          business_certificate_business_type, business_certificate_business_item,
          business_certificate_corporate_registration_no, business_certificate_ocr_text,
          created_at, updated_at, additional_site_addresses, site_address_verbatim, corporate_registration_no)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $22, $13, $14,
          $15, $16, $17, $18, $19, $20, $21, true, $23)`,
        [
          facilityId,
          companyName,
          businessRegistrationNo,
          normalizeInput("representative_name", body.representativeName),
          siteAddressVerbatim,
          normalizeInput("phone_number", body.phoneNumber),
          body.industryCode ?? null,
          body.industryName ?? null,
          normCompany,
          normAddress,
          region.sido,
          region.sigungu,
          body.memo ?? null,
          normalizeFacilityCompanySize(body.companySize),
          normalizeText(body.businessCertificateBusinessType),
          normalizeText(body.businessCertificateBusinessItem),
          normalizeCorporateRegistrationNo(body.businessCertificateCorporateRegistrationNo),
          normalizeText(body.businessCertificateOcrText),
          now,
          now,
          additionalSiteAddressesJson,
          source,
          normalizeInput("corporate_registration_no", body.corporateRegistrationNo),
        ]
      );
      if (body.listing === "other") {
        await db.run("UPDATE facilities SET listing = 'other' WHERE facility_id = $1", [facilityId]);
      }
      const services = normalizeServiceCategories(body.serviceCategories);
      for (const category of services) {
        await db.run(
          `INSERT INTO facility_service_categories
            (facility_id, category, created_at, created_by)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT DO NOTHING`,
          [facilityId, category, now, actor.userId]
        );
      }
      // 계약 유형 중 매입 계약(334) — 고른 값이 있을 때만 쓴다(모바일 간이 등록 등 구 클라이언트는 기본값 '{}').
      const purchaseContractTypes = normalizePurchaseContractTypes(body.purchaseContractTypes);
      if (purchaseContractTypes.length) {
        await db.run("UPDATE facilities SET purchase_contract_types = $1::text[] WHERE facility_id = $2", [
          purchaseContractTypes,
          facilityId,
        ]);
      }
      for (const alias of body.aliases ?? []) {
        const text = alias.alias?.trim();
        if (!text) continue;
        await db.run(
          `INSERT INTO facility_aliases
            (facility_id, alias, alias_type, note, is_primary, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            facilityId,
            text,
            alias.aliasType?.trim() || null,
            alias.note?.trim() || null,
            alias.isPrimary ? 1 : 0,
            now,
            now,
          ]
        );
      }
      await recordAuditLogInline(db, {
        actorUserId: actor.userId,
        action: "facility_manual_create",
        targetTable: "facilities",
        targetId: facilityId,
        after: {
          companyName,
          businessRegistrationNo,
            representativeName: normalizeText(body.representativeName),
          siteAddress: siteAddressVerbatim,
          additionalSiteAddresses,
          source,
          serviceCategories: services,
          purchaseContractTypes,
          companySize: normalizeFacilityCompanySize(body.companySize),
          businessCertificateBusinessType: normalizeText(body.businessCertificateBusinessType),
          businessCertificateBusinessItem: normalizeText(body.businessCertificateBusinessItem),
          businessCertificateCorporateRegistrationNo: normalizeCorporateRegistrationNo(body.businessCertificateCorporateRegistrationNo),
        },
      });
      return { facilityId, updatedExisting: false, duplicate: null };
    });

    if (created.sameName) {
      return NextResponse.json(
        { error: "같은 이름의 업체가 이미 있습니다. 기존 업체를 확인하세요.", sameNameFacilities: created.sameName },
        { status: 409 }
      );
    }
    if (created.duplicate) {
      const message =
        created.duplicate.matchType === "businessRegistrationNo"
          ? "동일 사업자등록번호의 사업장이 이미 존재합니다. 기존 사업장을 확인 후 필요 시 정보를 수정하세요."
          : "동일 상호와 소재지의 사업장이 이미 존재합니다. 사업장 마스터에서 확인 후 병합하세요.";
      return NextResponse.json(
        { error: message, duplicateFacility: created.duplicate },
        { status: 409 }
      );
    }

    return NextResponse.json({
      facilityId: created.facilityId,
      updatedExisting: created.updatedExisting,
    });
  } catch (err) {
    return authErrorToResponse(err);
  }
}
