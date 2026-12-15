import { withContractTransactionWrite } from "@/lib/finance/contract-link-lock";
import { NextRequest, NextResponse } from "next/server";
import crypto from "node:crypto";
import { authErrorToResponse, requirePermission } from "@/lib/auth/guards";
import { recordAuditLogInline } from "@/lib/auth/audit";
import { requireContractEditOrClaim } from "@/lib/auth/contract-claim";
import { getContractDetail } from "@/lib/ieps/contracts";
import { checkDateFields, dateFieldValue } from "@/lib/contracts/date-field";
import { assertServiceSelection } from "@/lib/contracts/service-categories-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ contractId: string }>;
}

export async function GET(_: NextRequest, ctx: RouteContext) {
  try {
    const { contractId } = await ctx.params;
    await requirePermission("contract.view", { target: { contractId } });
    const detail = await getContractDetail(contractId);
    if (!detail) return NextResponse.json({ error: "not found" }, { status: 404 });
    return NextResponse.json(detail);
  } catch (err) {
    return authErrorToResponse(err);
  }
}

export async function PATCH(req: NextRequest, ctx: RouteContext) {
  try {
    const { contractId } = await ctx.params;
    const body = await req.json();
    // 미배정 계약은 부서장이 수행 부서만 자기 범위 부서로 지정하는 저장에 한해 허용(contract-claim.ts).
    const onlyDept =
      body && typeof body === "object" && Object.keys(body).length === 1 && typeof body.owningDeptId === "string";
    const actor = await requireContractEditOrClaim(contractId, () =>
      onlyDept && body.owningDeptId ? [body.owningDeptId as string] : []
    );
    const before = await getContractDetail(contractId);
    if (!before) return NextResponse.json({ error: "not found" }, { status: 404 });
    // 채우다 만 날짜가 그대로 저장되던 문제 방어(date-field)
    const dateError = checkDateFields({
      계약일자: body.contractDate,
      착수일: body.startedAt,
      종료일: body.endedAt,
      해지일: body.contractTerminatedAt,
      중지일: body.contractSuspendedAt,
      허가일: body.permitIssuedAt,
      "사전협의 통보일자": body.preconsultNotifiedAt,
    });
    if (dateError) return NextResponse.json({ error: dateError }, { status: 400 });
    // 분류는 현재 회사의 사용 중 분류만(이미 저장된 값은 그대로 허용) — 멀티 테넌트 §6-1
    if (body.serviceType !== undefined || body.serviceSubtype !== undefined) {
      const prevSel = {
        type: before.contract.service_type as string | null,
        subtype: before.contract.service_subtype as string | null,
      };
      await assertServiceSelection(
        {
          type: body.serviceType !== undefined ? body.serviceType : prevSel.type,
          subtype: body.serviceSubtype !== undefined ? body.serviceSubtype : prevSel.subtype,
        },
        prevSel
      );
    }

    await withContractTransactionWrite(contractId, null, async (db) => {
      const setClauses: string[] = [];
      const values: unknown[] = [];
      const pushSet = (column: string, value: unknown) => {
        setClauses.push(`${column} = $${values.length + 1}`);
        values.push(value);
      };

      if (body.facilityId !== undefined) pushSet("facility_id", body.facilityId || null);
      if (body.counterpartyFacilityId !== undefined) pushSet("counterparty_facility_id", body.counterpartyFacilityId || null);
      if (body.operatingRelationId !== undefined) pushSet("operating_relation_id", body.operatingRelationId || null);
      if (body.contractTitle !== undefined) {
        const title = String(body.contractTitle ?? "").trim();
        if (!title) throw new Error("계약명은 필수입니다.");
        pushSet("contract_title", title);
      }
      if (body.serviceType !== undefined) pushSet("service_type", body.serviceType || null);
      if (body.serviceSubtype !== undefined) pushSet("service_subtype", body.serviceSubtype || null);
      if (body.contractKind !== undefined) pushSet("contract_kind", body.contractKind || "standard");
      if (body.contractStatus !== undefined) pushSet("contract_status", body.contractStatus || "draft");
      if (body.contractAmount !== undefined) pushSet("contract_amount", toNullableNumber(body.contractAmount));
      if (body.legacyContractNo !== undefined) pushSet("legacy_contract_no", body.legacyContractNo || null);
      if (body.legacyCompanyId !== undefined) pushSet("legacy_company_id", body.legacyCompanyId || null);
      if (body.contractDirection !== undefined) pushSet("contract_direction", body.contractDirection || "sales");
      if (body.industryCategory !== undefined) pushSet("industry_category", body.industryCategory || null);
      if (body.paymentMethod !== undefined) pushSet("payment_method", body.paymentMethod || null);
      if (body.owningDeptId !== undefined) pushSet("owning_dept_id", body.owningDeptId || null);
      if (body.orderingSubjectType !== undefined) pushSet("ordering_subject_type", normalizeOrderingSubjectType(body.orderingSubjectType));
      if (body.contractDate !== undefined) pushSet("contract_date", dateFieldValue(body.contractDate));
      if (body.startedAt !== undefined) pushSet("started_at", dateFieldValue(body.startedAt));
      if (body.endedAt !== undefined) pushSet("ended_at", dateFieldValue(body.endedAt));
      if (body.contractTerminatedAt !== undefined) pushSet("contract_terminated_at", dateFieldValue(body.contractTerminatedAt));
      if (body.contractTerminationReason !== undefined) pushSet("contract_termination_reason", body.contractTerminationReason || null);
      if (body.contractSuspendedAt !== undefined) pushSet("contract_suspended_at", dateFieldValue(body.contractSuspendedAt));
      if (body.contractSuspensionReason !== undefined) pushSet("contract_suspension_reason", body.contractSuspensionReason || null);
      if (body.originalAmount !== undefined) pushSet("original_amount", toNullableNumber(body.originalAmount));
      if (body.currentAmount !== undefined) pushSet("current_amount", toNullableNumber(body.currentAmount));
      if (body.memo !== undefined) pushSet("memo", body.memo || null);
      // 허가 정보 (통합허가 분류 전용 — 025 마이그레이션)
      if (body.permitIssuedAt !== undefined) pushSet("permit_issued_at", dateFieldValue(body.permitIssuedAt));
      if (body.permitNo !== undefined) pushSet("permit_no", body.permitNo || null);
      if (body.permitNote !== undefined) pushSet("permit_note", body.permitNote || null);
      // 대행 실적 보고 항목 (213) — 낙찰률·사전협의 통보일자
      if (body.awardRate !== undefined) pushSet("award_rate", toNullableNumber(body.awardRate));
      if (body.preconsultNotifiedAt !== undefined) pushSet("preconsult_notified_at", dateFieldValue(body.preconsultNotifiedAt));
      if (setClauses.length === 0) return;

      pushSet("updated_at", new Date().toISOString());
      values.push(contractId);
      await db.run(`UPDATE contracts SET ${setClauses.join(", ")} WHERE contract_id = $${values.length}`, values);
      await recordAuditLogInline(db, {
        actorUserId: actor.userId,
        action: "contract_update",
        targetTable: "contracts",
        targetId: contractId,
        before,
        after: body,
      });
    }, { protect: body.contractTitle !== undefined || body.counterpartyFacilityId !== undefined });

    return NextResponse.json(await getContractDetail(contractId));
  } catch (err) {
    return authErrorToResponse(err);
  }
}

const DELETE_REASONS = new Set(["중복 입력 삭제", "계약 무산", "계약 포기"]);
const newDeleteLogId = () => "cdel_" + crypto.randomUUID().replace(/-/g, "").slice(0, 16);
const newTrashId = () => "trash_" + crypto.randomUUID().replace(/-/g, "").slice(0, 16);

export async function DELETE(req: NextRequest, ctx: RouteContext) {
  try {
    const { contractId } = await ctx.params;
    const actor = await requirePermission("contract.delete", { fallbackRoles: ["editor"], target: { contractId } });
    const body = await req.json().catch(() => ({}));
    const deleteReason = String(body?.deleteReason ?? "").trim();
    if (!DELETE_REASONS.has(deleteReason)) {
      return NextResponse.json({ error: "삭제 사유를 선택하세요." }, { status: 400 });
    }
    const before = await getContractDetail(contractId);
    if (!before) return NextResponse.json({ error: "not found" }, { status: 404 });
    const now = new Date().toISOString();
    await withContractTransactionWrite(contractId, null, async (db) => {
      await db.run(
        `INSERT INTO contract_delete_logs
          (delete_log_id, contract_id, contract_title, delete_reason, before_json, created_by, created_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)`,
        [
          newDeleteLogId(),
          contractId,
          String(before.contract.contract_title ?? ""),
          deleteReason,
          JSON.stringify(before),
          actor.userId,
          now,
        ]
      );
      await db.run(
        `INSERT INTO trash_items
          (trash_id, item_type, item_id, item_title, reason, before_json, deleted_by, deleted_at)
         VALUES ($1, 'contract', $2, $3, $4, $5::jsonb, $6, $7)`,
        [
          newTrashId(),
          contractId,
          String(before.contract.contract_title ?? ""),
          deleteReason,
          JSON.stringify(before),
          actor.userId,
          now,
        ]
      );
      await recordAuditLogInline(db, {
        actorUserId: actor.userId,
        action: "contract_delete",
        targetTable: "contracts",
        targetId: contractId,
        before,
        after: { movedToTrash: true, deleteReason },
      });
      await db.run(
        "UPDATE contracts SET deleted_at = $1, deleted_by = $2, delete_reason = $3, updated_at = $1 WHERE contract_id = $4",
        [now, actor.userId, deleteReason, contractId]
      );
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return authErrorToResponse(err);
  }
}

function toNullableNumber(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function normalizeOrderingSubjectType(value: unknown): string | null {
  const text = String(value ?? "").trim();
  return [
    "SITE_DIRECT",
    "PARENT_CORP",
    "CONSIGNED_OPERATOR",
    "EPC",
    "THIRD_PARTY_PARTNER",
    "ETC",
  ].includes(text)
    ? text
    : null;
}
