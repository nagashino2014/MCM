// 개인카드 영수증 스톡 — 저장·조회·결재문서 연동 (블루프린트 accounting-expansion §2, P1)
// 소유 규칙: 영수증은 촬영자 본인 것만 조회·사용한다(owner_user_id 강제 — 별도 권한키 없음).
// 귀속 규약: card_transactions 와 동일 — 표 행의 _receiptId 로 doc_id 마킹/해제, 이중 기입 차단.
// 환급 정산: 급여 합산 금지·별도 이체(사용자 확정) — 이체 실행은 P1 범위 밖(문서 승인 후 수동).

import type { RelatedRef } from "@/lib/approval/expense-purpose";
import { createHash } from "node:crypto";
import { getDb, withDbWrite, rowsToObjects } from "@/lib/db";
import { putContractDocument, deleteContractDocument, sanitizePathSegment } from "@/lib/storage/contract-document-storage";
import { classifyMany, loadCategories, isEcommerceMerchant } from "@/lib/barobill/classify";
import { buildReceiptPdf } from "@/lib/finance/receipt-pdf";
import { isValidCorpNum, lookupStoreByCorpNum } from "@/lib/finance/store-directory";
import type { ReceiptFields } from "@/lib/finance/receipt-parser";

const KST_NOW = () => new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 19).replace("T", " ");

const hashId = (prefix: string, source: string) =>
  `${prefix}-${createHash("sha256").update(source).digest("hex").slice(0, 12)}`;

/** paid_at 이 ISO(YYYY-MM-DD…) 형태인지 — text 컬럼이라 형식이 깨진 값이 들어올 수 있다. */
const PAID_AT_ISO_R = `r.paid_at ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}'`;

/**
 * 조회 기준일. paid_at 이 비었거나 ISO 형태가 아니면 촬영일(created_at)로 대체한다.
 * paid_at 을 그대로 문자열 비교하던 종전 방식은 날짜 미상('' → NULL)·비ISO 표기("26-08-16" 등)를
 * 범위 밖으로 떨어뜨려, 저장된 영수증이 피커에서 영영 보이지 않게 만들었다(2026-08-19 원인 분석).
 */
const BASIS_DATE = `(CASE WHEN ${PAID_AT_ISO_R} THEN substr(r.paid_at, 1, 10) ELSE substr(r.created_at, 1, 10) END)`;

export interface PersonalReceipt {
  receiptId: string;
  ownerUserId: string;
  paidAt: string | null;
  storeName: string | null;
  storeCorpNum: string | null;
  totalAmount: number;
  supplyAmount: number | null;
  taxAmount: number | null;
  cardLast4: string | null;
  approvalNum: string | null;
  items: string[];
  categoryKey: string | null;
  categorySource: string | null;
  imageKey: string;
  pdfKey: string;
  docId: string | null;
  docFormId: string | null;
  /** 귀속 문서 표시용(목록 조인 시에만 채워진다) */
  docTitle: string | null;
  docNo: string | null;
  docStatus: string | null;
  excluded: boolean;
  memo: string | null;
  createdAt: string;
  /** 출처(224) — mobile: 앱 촬영 / manual: 웹 기안 화면 직접 첨부(스캔본) */
  source: "mobile" | "manual";
  /** 직접 첨부의 지불수단(현금·계좌이체 등) */
  payMethod: string | null;
  /** 지출 목적 — 촬영·직접 첨부 때 고른 값(2026-10-16 정해진 목록), 표 행 detail 프리필 */
  purpose: string | null;
  /** 연관 용역/사업장(2026-10-16) — 계약·사업장 ID 와 표시 이름(조인) */
  related: RelatedRef | null;
}

function toReceipt(r: Record<string, unknown>): PersonalReceipt {
  return {
    receiptId: String(r.receipt_id),
    ownerUserId: String(r.owner_user_id),
    paidAt: r.paid_at ? String(r.paid_at) : null,
    storeName: r.store_name ? String(r.store_name) : null,
    storeCorpNum: r.store_corp_num ? String(r.store_corp_num) : null,
    totalAmount: Number(r.total_amount ?? 0),
    supplyAmount: r.supply_amount == null ? null : Number(r.supply_amount),
    taxAmount: r.tax_amount == null ? null : Number(r.tax_amount),
    cardLast4: r.card_last4 ? String(r.card_last4) : null,
    approvalNum: r.approval_num ? String(r.approval_num) : null,
    items: (r.items_json as string[] | null) ?? [],
    categoryKey: r.category_key ? String(r.category_key) : null,
    categorySource: r.category_source ? String(r.category_source) : null,
    imageKey: r.image_key ? String(r.image_key) : "",
    pdfKey: String(r.pdf_key),
    docId: r.doc_id ? String(r.doc_id) : null,
    docFormId: r.doc_form_id ? String(r.doc_form_id) : null,
    docTitle: r.doc_title ? String(r.doc_title) : null,
    docNo: r.doc_no ? String(r.doc_no) : null,
    docStatus: r.doc_status ? String(r.doc_status) : null,
    excluded: Boolean(Number(r.excluded ?? 0)),
    memo: r.memo ? String(r.memo) : null,
    createdAt: String(r.created_at),
    source: String(r.source ?? "mobile") === "manual" ? "manual" : "mobile",
    payMethod: r.pay_method ? String(r.pay_method) : null,
    purpose: r.purpose ? String(r.purpose) : null,
    related:
      r.related_contract_id || r.related_facility_id
        ? {
            label: String(r.related_contract_title ?? r.related_facility_name ?? ""),
            contractId: r.related_contract_id ? String(r.related_contract_id) : null,
            facilityId: r.related_facility_id ? String(r.related_facility_id) : null,
          }
        : null,
  };
}

/** 영수증 한 건 + 연관 용역/사업장 이름 조인 */
const RECEIPT_JOIN = `LEFT JOIN contracts rc ON rc.contract_id = r.related_contract_id
         LEFT JOIN facilities rf ON rf.facility_id = r.related_facility_id`;
const RECEIPT_JOIN_COLS = "rc.contract_title AS related_contract_title, rf.company_name AS related_facility_name";
const ONE_RECEIPT_SQL = `SELECT r.*, ${RECEIPT_JOIN_COLS} FROM personal_receipts r ${RECEIPT_JOIN} WHERE r.receipt_id = $1`;

/**
 * 직접 첨부 저장(2026-09-15 사용자 요청) — 웹 기안 화면 '직접 첨부' 탭에서 계좌이체 확인증·수기 전표 등의
 * 스캔본(이미지 또는 PDF)을 올리고 내역(상호·사용일·금액·지불수단·지출 목적)을 직접 입력한 건.
 * 이미지는 촬영 건과 같이 정규화 JPEG + 스탬프 PDF 를 만들고, PDF 원본은 그대로 증빙 PDF 로 둔다(image_key 없음).
 * 파싱·중복 감지·자동분류는 하지 않는다(사용자가 내용을 직접 적었으므로).
 */
export async function saveManualReceipt(params: {
  ownerUserId: string;
  ownerLabel: string;
  storeName: string;
  paidAt: string | null; // YYYY-MM-DD
  totalAmount: number;
  payMethod: string | null;
  purpose: string | null;
  relatedContractId?: string | null;
  relatedFacilityId?: string | null;
  file: { buffer: Buffer; isPdf: boolean; originalName: string };
}): Promise<PersonalReceipt> {
  const now = KST_NOW();
  const receiptId = hashId("rcp", `${params.ownerUserId}:${now}:${Math.random()}`);
  const ym = now.slice(0, 7).replace("-", "");
  const nameSeg = sanitizePathSegment(params.storeName || "증빙").slice(0, 40) || "증빙";
  const base = `receipts/${ym}/${receiptId.slice(4)}_증빙_${nameSeg}`;
  const pdfKey = `${base}.pdf`;
  let imageKey: string | null = null;

  if (params.file.isPdf) {
    await putContractDocument(pdfKey, params.file.buffer, "application/pdf");
  } else {
    imageKey = `${base}.jpg`;
    const pdf = await buildReceiptPdf(params.file.buffer, {
      storeName: params.storeName,
      paidAt: params.paidAt,
      totalAmount: params.totalAmount,
      capturedBy: params.ownerLabel,
      capturedAt: now,
    });
    await putContractDocument(imageKey, params.file.buffer, "image/jpeg");
    await putContractDocument(pdfKey, pdf, "application/pdf");
  }

  await withDbWrite(async (db) => {
    await db.run(
      `INSERT INTO personal_receipts
         (receipt_id, owner_user_id, paid_at, store_name, total_amount, items_json,
          image_key, pdf_key, excluded, memo, created_at, source, pay_method, purpose,
          related_contract_id, related_facility_id)
       VALUES ($1, $2, NULLIF($3,''), NULLIF($4,''), $5, '[]'::jsonb,
               $6, $7, 0, NULLIF($8,''), $9, 'manual', NULLIF($10,''), NULLIF($11,''),
               NULLIF($12,''), NULLIF($13,''))`,
      [
        receiptId, params.ownerUserId, params.paidAt ?? "", params.storeName, params.totalAmount,
        imageKey, pdfKey, `원본 파일: ${params.file.originalName}`, now, params.payMethod ?? "", params.purpose ?? "",
        params.relatedContractId ?? "", params.relatedFacilityId ?? "",
      ],
    );
  });
  const db = await getDb();
  const rows = rowsToObjects(await db.exec(ONE_RECEIPT_SQL, [receiptId]));
  return toReceipt(rows[0]);
}

/** 기준일과 그 전후 하루 — 중복 감지의 "±1일" 비교용(문자열 목록). */
function neighborDates(ymd: string): string[] {
  const base = new Date(`${ymd}T00:00:00Z`);
  if (Number.isNaN(base.getTime())) return [ymd];
  return [-1, 0, 1].map((n) => new Date(base.getTime() + n * 86400000).toISOString().slice(0, 10));
}

/** 저장 전 소프트 중복 감지 — 승인번호 일치 또는 (거래일 ±1일 & 금액 일치). 차단 아님(지류 재발행 허용). */
export async function findDuplicateReceipts(
  ownerUserId: string,
  fields: { approvalNum: string | null; paidAt: string | null; totalAmount: number | null },
): Promise<PersonalReceipt[]> {
  const db = await getDb();
  const conds: string[] = [];
  const params: unknown[] = [ownerUserId];
  if (fields.approvalNum) {
    params.push(fields.approvalNum);
    conds.push(`approval_num = $${params.length}`);
  }
  if (fields.paidAt && fields.totalAmount != null) {
    // 거래일 ±1일은 문자열 목록 비교로 판정한다 — paid_at 은 text 라 ::date 캐스트를 쓰면
    // "2026-02-30" 같은 실재하지 않는 날짜 한 건에 쿼리 전체가 예외로 죽는다(실측).
    params.push(fields.totalAmount, neighborDates(fields.paidAt.slice(0, 10)));
    conds.push(`(total_amount = $${params.length - 1} AND substr(paid_at,1,10) = ANY($${params.length}::text[]))`);
  }
  if (!conds.length) return [];
  const rows = rowsToObjects(
    await db.exec(
      `SELECT * FROM personal_receipts WHERE owner_user_id = $1 AND excluded = 0 AND (${conds.join(" OR ")}) LIMIT 5`,
      params,
    ),
  );
  return rows.map(toReceipt);
}

/** 촬영 확정 저장 — 이미지(JPEG)·증빙 PDF 스토리지 적재 + 자동분류 프리셋 + INSERT. */
export async function saveReceipt(params: {
  ownerUserId: string;
  ownerLabel: string; // PDF 스탬프 표시용(이메일 등)
  fields: ReceiptFields; // 사용자 확인·수정을 거친 값
  parsed: unknown; // LLM 파싱 원본(감사용, null 가능)
  image: Buffer; // 정규화된 JPEG
  memo?: string | null;
  /** 지출 목적·연관 용역/사업장(2026-10-16) — 모바일 촬영 때 고른 값 */
  purpose?: string | null;
  relatedContractId?: string | null;
  relatedFacilityId?: string | null;
}): Promise<PersonalReceipt> {
  const now = KST_NOW();
  const receiptId = hashId("rcp", `${params.ownerUserId}:${now}:${Math.random()}`);
  const ym = now.slice(0, 7).replace("-", "");
  const nameSeg = sanitizePathSegment(params.fields.storeName ?? "영수증").slice(0, 40) || "영수증";
  const base = `receipts/${ym}/${receiptId.slice(4)}_영수증_${nameSeg}`;
  const imageKey = `${base}.jpg`;
  const pdfKey = `${base}.pdf`;

  const pdf = await buildReceiptPdf(params.image, {
    storeName: params.fields.storeName,
    paidAt: params.fields.paidAt,
    totalAmount: params.fields.totalAmount,
    capturedBy: params.ownerLabel,
    capturedAt: now,
  });
  await putContractDocument(imageKey, params.image, "image/jpeg");
  await putContractDocument(pdfKey, pdf, "application/pdf");

  // 사업자번호가 유효하면 내부 실데이터에서 상호·업태를 끌어온다 — 상호가 비어 있으면 채우고,
  // 업태는 자동분류의 업태 규칙 단계를 태우는 입력이 된다(법인카드 매입건과 같은 품질로 분류된다).
  const known = isValidCorpNum(params.fields.storeCorpNum) ? await lookupStoreByCorpNum(params.fields.storeCorpNum) : null;
  if (!params.fields.storeName && known?.storeName) params.fields.storeName = known.storeName;

  // 자동분류 프리셋 — 법인카드와 동일 4단 파이프라인.
  const [cls] = await classifyMany([
    { storeCorpNum: params.fields.storeCorpNum, storeBizType: known?.bizType ?? null, storeName: params.fields.storeName },
  ]);

  await withDbWrite(async (db) => {
    await db.run(
      `INSERT INTO personal_receipts
         (receipt_id, owner_user_id, paid_at, store_name, store_corp_num,
          total_amount, supply_amount, tax_amount, card_last4, approval_num,
          items_json, parsed_json, category_key, category_source,
          image_key, pdf_key, excluded, memo, created_at,
          purpose, related_contract_id, related_facility_id)
       VALUES ($1, $2, NULLIF($3,''), NULLIF($4,''), NULLIF($5,''),
               $6, $7, $8, NULLIF($9,''), NULLIF($10,''),
               $11::jsonb, $12::jsonb, $13, $14,
               $15, $16, 0, NULLIF($17,''), $18,
               NULLIF($19,''), NULLIF($20,''), NULLIF($21,''))`,
      [
        receiptId,
        params.ownerUserId,
        params.fields.paidAt ?? "",
        params.fields.storeName ?? "",
        params.fields.storeCorpNum ?? "",
        params.fields.totalAmount ?? 0,
        params.fields.supplyAmount,
        params.fields.taxAmount,
        params.fields.cardLast4 ?? "",
        params.fields.approvalNum ?? "",
        JSON.stringify(params.fields.items ?? []),
        params.parsed == null ? null : JSON.stringify(params.parsed),
        cls?.categoryKey ?? null,
        cls?.source ?? null,
        imageKey,
        pdfKey,
        params.memo ?? "",
        now,
        params.purpose ?? "",
        params.relatedContractId ?? "",
        params.relatedFacilityId ?? "",
      ],
    );
  });

  const db = await getDb();
  const rows = rowsToObjects(await db.exec(ONE_RECEIPT_SQL, [receiptId]));
  return toReceipt(rows[0]);
}

/** 목록 범위 — 기안 피커는 unused, 모바일 보관함은 탭별로 골라 쓴다. */
export type ReceiptScope = "unused" | "used" | "excluded" | "all";

/**
 * 내 영수증 목록. 기본은 미제외 전체(scope='all'), 기안 피커는 scope='unused'.
 * 귀속 문서(approval_docs)를 조인해 "어느 결의서에 실렸는지"를 함께 준다(모바일 보관함 표시용).
 */
export async function listMyReceipts(params: {
  ownerUserId: string;
  scope?: ReceiptScope;
  from?: string;
  to?: string;
  limit?: number;
  /** 출처 필터(224) — 기안 피커의 '모바일앱 첨부'/'직접 첨부' 탭 */
  source?: "mobile" | "manual";
}): Promise<PersonalReceipt[]> {
  const db = await getDb();
  const scope = params.scope ?? "all";
  const conds = ["r.owner_user_id = $1"];
  const sqlParams: unknown[] = [params.ownerUserId];
  conds.push(scope === "excluded" ? "r.excluded = 1" : "r.excluded = 0");
  if (scope === "unused") conds.push("r.doc_id IS NULL");
  if (scope === "used") conds.push("r.doc_id IS NOT NULL");
  if (params.source) {
    sqlParams.push(params.source);
    conds.push(`COALESCE(r.source, 'mobile') = $${sqlParams.length}`);
  }
  if (params.from) {
    sqlParams.push(params.from);
    conds.push(`${BASIS_DATE} >= $${sqlParams.length}`);
  }
  if (params.to) {
    sqlParams.push(params.to);
    conds.push(`${BASIS_DATE} <= $${sqlParams.length}`);
  }
  const limit = Math.min(Math.max(Number(params.limit ?? 100) || 100, 1), 200);
  const rows = rowsToObjects(
    await db.exec(
      `SELECT r.*, d.title AS doc_title, d.doc_no AS doc_no, d.status AS doc_status, ${RECEIPT_JOIN_COLS}
         FROM personal_receipts r
         LEFT JOIN approval_docs d ON d.doc_id = r.doc_id
         ${RECEIPT_JOIN}
        WHERE ${conds.join(" AND ")}
        ORDER BY ${BASIS_DATE} DESC, r.created_at DESC LIMIT ${limit}`,
      sqlParams,
    ),
  );
  return rows.map(toReceipt);
}

export async function getReceipt(receiptId: string): Promise<PersonalReceipt | null> {
  const db = await getDb();
  const rows = rowsToObjects(await db.exec(ONE_RECEIPT_SQL, [receiptId]));
  return rows.length ? toReceipt(rows[0]) : null;
}

/** 필드 수정(본인·미귀속만) / excluded·memo 는 귀속 여부와 무관하게 본인이 수정 가능. */
export async function updateReceipt(
  receiptId: string,
  ownerUserId: string,
  patch: {
    paidAt?: string | null;
    storeName?: string | null;
    storeCorpNum?: string | null;
    totalAmount?: number;
    excluded?: boolean;
    memo?: string | null;
    /** 지출 목적·연관 용역/사업장(2026-10-16) — memo 처럼 귀속 여부와 무관하게 본인이 고칠 수 있다(결의서에 실린 뒤엔 결의서 저장 값이 덮는다) */
    purpose?: string | null;
    related?: { contractId: string | null; facilityId: string | null } | null;
  },
): Promise<void> {
  const existing = await getReceipt(receiptId);
  if (!existing || existing.ownerUserId !== ownerUserId) {
    throw Object.assign(new Error("영수증을 찾을 수 없습니다."), { status: 404 });
  }
  const fieldPatch =
    patch.paidAt !== undefined ||
    patch.storeName !== undefined ||
    patch.storeCorpNum !== undefined ||
    patch.totalAmount !== undefined;
  if (fieldPatch && existing.docId) {
    throw Object.assign(new Error("결의서에 사용된 영수증은 내용을 수정할 수 없습니다."), { status: 400 });
  }
  const now = KST_NOW();
  await withDbWrite(async (db) => {
    await db.run(
      `UPDATE personal_receipts SET
         paid_at = CASE WHEN $3 THEN NULLIF($4,'') ELSE paid_at END,
         store_name = CASE WHEN $5 THEN NULLIF($6,'') ELSE store_name END,
         store_corp_num = CASE WHEN $11 THEN NULLIF($12,'') ELSE store_corp_num END,
         total_amount = COALESCE($7, total_amount),
         excluded = COALESCE($8, excluded),
         memo = CASE WHEN $9 THEN NULLIF($10,'') ELSE memo END,
         purpose = CASE WHEN $13 THEN NULLIF($14,'') ELSE purpose END,
         related_contract_id = CASE WHEN $15 THEN NULLIF($16,'') ELSE related_contract_id END,
         related_facility_id = CASE WHEN $15 THEN NULLIF($17,'') ELSE related_facility_id END,
         updated_at = $2
       WHERE receipt_id = $1`,
      [
        receiptId,
        now,
        patch.paidAt !== undefined,
        patch.paidAt ?? "",
        patch.storeName !== undefined,
        patch.storeName ?? "",
        patch.totalAmount ?? null,
        patch.excluded === undefined ? null : patch.excluded ? 1 : 0,
        patch.memo !== undefined,
        patch.memo ?? "",
        patch.storeCorpNum !== undefined,
        patch.storeCorpNum ?? "",
        patch.purpose !== undefined,
        patch.purpose ?? "",
        patch.related !== undefined,
        patch.related?.contractId ?? "",
        patch.related?.facilityId ?? "",
      ],
    );
  });
}

/** 삭제(본인·미귀속만) — 스토리지 정리는 best-effort. */
export async function deleteReceipt(receiptId: string, ownerUserId: string): Promise<void> {
  const existing = await getReceipt(receiptId);
  if (!existing || existing.ownerUserId !== ownerUserId) {
    throw Object.assign(new Error("영수증을 찾을 수 없습니다."), { status: 404 });
  }
  if (existing.docId) {
    throw Object.assign(new Error("결의서에 사용된 영수증은 삭제할 수 없습니다. 문서에서 먼저 제거하세요."), { status: 400 });
  }
  await withDbWrite(async (db) => {
    await db.run(`DELETE FROM personal_receipts WHERE receipt_id = $1`, [receiptId]);
  });
  if (existing.imageKey) await deleteContractDocument(existing.imageKey);
  await deleteContractDocument(existing.pdfKey);
}

// ─────────────────────────────────────────────
// 결재문서 ↔ 영수증 연동 — classify.ts 의 _cardTxnId 규약과 동일한 형제 구현(_receiptId).
// ─────────────────────────────────────────────

/** field_values 안의 모든 표(행 배열)에서 { _receiptId, category } 를 수집한다. */
export function collectReceiptRefs(fieldValues: Record<string, unknown>): Array<{
  receiptId: string;
  categoryOption: string | null;
  purpose: string | null;
  relatedContractId: string | null;
  relatedFacilityId: string | null;
}> {
  const out: ReturnType<typeof collectReceiptRefs> = [];
  for (const value of Object.values(fieldValues)) {
    if (!Array.isArray(value)) continue;
    for (const row of value) {
      if (!row || typeof row !== "object") continue;
      const receiptId = (row as Record<string, unknown>)._receiptId;
      if (typeof receiptId === "string" && receiptId) {
        const r = row as Record<string, unknown>;
        const category = r.category;
        const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
        out.push({
          receiptId,
          categoryOption: typeof category === "string" && category ? category : null,
          // 지출 목적·연관 용역/사업장(2026-10-16) — 결의서 표에서 고친 값을 영수증에도 남긴다
          purpose: str(r.detail),
          relatedContractId: str(r._relatedContractId),
          relatedFacilityId: str(r._relatedFacilityId),
        });
      }
    }
  }
  return out;
}

/**
 * 문서 저장/상신 시 호출 — 이 문서의 영수증 연결을 현재 field_values 기준으로 동기화한다.
 * 표에 남은 건 doc_id 마킹 + 분류 확정 + 학습(card_merchant_links — 사업자번호 있는 건만),
 * 표에서 빠진 건 doc_id 해제. 소유자 검증: 기안자(actor) 본인 영수증만 귀속시킨다.
 */
export async function syncDocReceiptLinks(
  docId: string,
  formId: string,
  fieldValues: Record<string, unknown>,
  actorUserId: string,
): Promise<void> {
  const refs = collectReceiptRefs(fieldValues);
  const categories = await loadCategories();
  const optionToKey = new Map<string, string>();
  for (const cat of categories) {
    const option = cat.formOptionMap[formId];
    if (option) optionToKey.set(option, cat.categoryKey);
    optionToKey.set(cat.label, cat.categoryKey);
  }

  const now = KST_NOW();
  await withDbWrite(async (db) => {
    const keepIds = refs.map((r) => r.receiptId);
    await db.run(
      keepIds.length
        ? `UPDATE personal_receipts SET doc_id = NULL, doc_form_id = NULL, updated_at = $2
            WHERE doc_id = $1 AND NOT (receipt_id = ANY($3::text[]))`
        : `UPDATE personal_receipts SET doc_id = NULL, doc_form_id = NULL, updated_at = $2 WHERE doc_id = $1`,
      keepIds.length ? [docId, now, keepIds] : [docId, now],
    );

    for (const ref of refs) {
      const categoryKey = ref.categoryOption ? optionToKey.get(ref.categoryOption) ?? null : null;
      await db.run(
        `UPDATE personal_receipts
            SET doc_id = $2, doc_form_id = $3,
                category_key = COALESCE($4, category_key),
                category_source = CASE WHEN $4 IS NOT NULL THEN 'manual' ELSE category_source END,
                purpose = COALESCE($7, purpose),
                related_contract_id = CASE WHEN $8 IS NOT NULL OR $9 IS NOT NULL THEN $8 ELSE related_contract_id END,
                related_facility_id = CASE WHEN $8 IS NOT NULL OR $9 IS NOT NULL THEN $9 ELSE related_facility_id END,
                updated_at = $5
          WHERE receipt_id = $1 AND owner_user_id = $6 AND (doc_id IS NULL OR doc_id = $2)`, // 1회 연결(G-8): 다른 문서의 영수증을 빼앗지 않는다
        [ref.receiptId, docId, formId, categoryKey, now, actorUserId, ref.purpose, ref.relatedContractId, ref.relatedFacilityId],
      );
      if (categoryKey) {
        const rows = rowsToObjects(
          await db.exec(`SELECT store_corp_num, store_name FROM personal_receipts WHERE receipt_id = $1`, [ref.receiptId]),
        );
        const corpNum = rows[0]?.store_corp_num ? String(rows[0].store_corp_num) : null;
        const storeName = rows[0]?.store_name ? String(rows[0].store_name) : null;
        if (corpNum && !isEcommerceMerchant(storeName)) {
          await db.run(
            `INSERT INTO card_merchant_links (store_corp_num, category_key, store_name_snapshot, confirm_count, last_confirmed_at, created_at)
             VALUES ($1, $2, $3, 1, $4, $4)
             ON CONFLICT (tenant_id, store_corp_num) DO UPDATE SET
               category_key = EXCLUDED.category_key,
               store_name_snapshot = EXCLUDED.store_name_snapshot,
               confirm_count = card_merchant_links.confirm_count + 1,
               last_confirmed_at = EXCLUDED.last_confirmed_at`,
            [corpNum, categoryKey, storeName, now],
          );
        }
      }
    }
  });
}

/** 문서 삭제 시 — 연결된 영수증 전부 해제. */
export async function unlinkDocReceipts(docId: string): Promise<void> {
  const now = KST_NOW();
  await withDbWrite(async (db) => {
    await db.run(`UPDATE personal_receipts SET doc_id = NULL, doc_form_id = NULL, updated_at = $2 WHERE doc_id = $1`, [docId, now]);
  });
}
