// 계약 단계의 계산서 발행 취소 — 바로빌에서 취소가 확인된 뒤에만 앱 기록을 바꾼다.
// 바로빌로 발행하지 않은(직접 등록한) 계산서는 바로빌에 아무 요청도 보내지 않고 앱 기록만 되돌린다.

import { getDb, rowsToObjects, type PgDatabase } from "@/lib/db";
import { recordAuditLogInline } from "@/lib/auth/audit";
import { assertContractTransactionLinksMutable, withContractTransactionWrite } from "@/lib/finance/contract-link-lock";
import { deleteContractDocument } from "@/lib/storage/contract-document-storage";
import { cancelIssuedTaxInvoice, findTaxInvoiceState, type TaxInvoiceStateResult } from "./tax-invoice";
import {
  coveredStages,
  decideCancelMode,
  isAppOnlyCanceled,
  liveOriginals,
  type InvoiceCancelMode,
  type InvoiceForCancel,
  type StageForCancel,
} from "./invoice-cancel-rules";

const httpError = (message: string, status: number) => Object.assign(new Error(message), { status });

interface LedgerInvoice extends InvoiceForCancel {
  mgtKey: string;
  totalAmount: number;
  invoiceeCorpName: string | null;
  barobillState: number | null;
  ntsSendState: number | null;
}

interface StageRow extends StageForCancel {
  collectedAmount: number;
}

interface CancelContext {
  stage: StageRow;
  stages: StageRow[];
  invoices: LedgerInvoice[];
  originals: LedgerInvoice[];
}

export interface CancelPlanInvoice {
  invoiceId: string;
  writeDate: string;
  totalAmount: number;
  invoiceeCorpName: string | null;
  mode: InvoiceCancelMode;
  ntsSendDt: string | null;
  ntsSendKey: string | null;
  /** 이 계산서가 덮는 단계 — 둘 이상이면 묶음 발행이라 함께 되돌아간다. */
  stageLabels: string[];
  /** 앱에서는 이미 취소 표시된 계산서 — 바로빌에만 취소를 보내고 단계는 건드리지 않는다. */
  appCanceled: boolean;
}

export interface CancelPlan {
  stageLabel: string;
  issuedAt: string | null;
  collectedAmount: number;
  invoices: CancelPlanInvoice[];
  /**
   * 단계가 발행 상태인데 살아 있는 바로빌 계산서가 없을 때 앱 기록만 되돌리는 이유.
   * manual = 바로빌로 발행하지 않고 직접 등록 / closed = 바로빌 계산서는 이미 취소됐거나 수정세금계산서로 상쇄됨.
   * null = 살아 있는 계산서가 있거나 되돌릴 발행 기록이 없음.
   */
  appOnlyReason: "manual" | "closed" | null;
}

async function loadContext(db: PgDatabase, contractId: string, milestoneId: string): Promise<CancelContext> {
  const stages = rowsToObjects(
    await db.exec(
      `SELECT milestone_id, stage_label, amount, invoice_issued, invoice_issued_at, invoice_amount, collected_amount
         FROM contract_payment_milestones WHERE contract_id = $1`,
      [contractId],
    ),
  ).map((r): StageRow => ({
    milestoneId: String(r.milestone_id),
    stageLabel: String(r.stage_label ?? ""),
    amount: r.amount == null ? null : Number(r.amount),
    invoiceIssued: Number(r.invoice_issued ?? 0) === 1,
    invoiceIssuedAt: r.invoice_issued_at ? String(r.invoice_issued_at) : null,
    invoiceAmount: r.invoice_amount == null ? null : Number(r.invoice_amount),
    collectedAmount: Number(r.collected_amount ?? 0),
  }));
  const stage = stages.find((s) => s.milestoneId === milestoneId);
  if (!stage) throw httpError("단계를 찾을 수 없습니다.", 404);
  const invoices = rowsToObjects(
    await db.exec(
      `SELECT invoice_id, mgt_key, milestone_id, write_date, amount_total, total_amount, invoicee_corp_name,
              barobill_state, nts_send_state, modify_code, original_invoice_id, canceled_at
         FROM tax_invoices WHERE contract_id = $1 AND direction = 'sales' ORDER BY created_at`,
      [contractId],
    ),
  ).map((r): LedgerInvoice => ({
    invoiceId: String(r.invoice_id),
    mgtKey: String(r.mgt_key),
    milestoneId: r.milestone_id ? String(r.milestone_id) : null,
    writeDate: String(r.write_date ?? ""),
    amountTotal: Number(r.amount_total ?? 0),
    totalAmount: Number(r.total_amount ?? 0),
    invoiceeCorpName: r.invoicee_corp_name ? String(r.invoicee_corp_name) : null,
    barobillState: r.barobill_state == null ? null : Number(r.barobill_state),
    ntsSendState: r.nts_send_state == null ? null : Number(r.nts_send_state),
    modifyCode: r.modify_code ? String(r.modify_code) : null,
    originalInvoiceId: r.original_invoice_id ? String(r.original_invoice_id) : null,
    canceledAt: r.canceled_at ? String(r.canceled_at) : null,
  }));
  return { stage, stages, invoices, originals: liveOriginals(invoices) };
}

/** 이 단계를 덮는 살아 있는 계산서 — 묶음 발행의 대표가 아닌 단계에서 열어도 찾는다. */
function invoicesOfStage(ctx: CancelContext): Array<{ invoice: LedgerInvoice; stages: StageForCancel[] }> {
  return ctx.originals
    .map((invoice) => ({ invoice, stages: coveredStages(invoice, ctx.stages, ctx.originals) }))
    .filter((entry) => entry.stages.some((s) => s.milestoneId === ctx.stage.milestoneId));
}

/** 앱에서만 취소 표시된 이 단계의 계산서 — 되돌릴 단계가 없다(단계는 이미 미발행이거나 다시 발행됐다). */
function appOnlyCanceledOfStage(ctx: CancelContext): Array<{ invoice: LedgerInvoice; stages: StageForCancel[] }> {
  return ctx.invoices
    .filter((i) => i.milestoneId === ctx.stage.milestoneId && !i.modifyCode && isAppOnlyCanceled(i))
    .map((invoice) => ({ invoice, stages: [] }));
}

/** 바로빌의 지금 상태 — 조회 실패는 undefined, 문서 없음은 null. */
async function readLive(mgtKey: string): Promise<TaxInvoiceStateResult | null | undefined> {
  try {
    return await findTaxInvoiceState(mgtKey);
  } catch (err) {
    console.warn("[invoice-cancel] 바로빌 상태 조회 실패:", mgtKey, (err as Error).message);
    return undefined;
  }
}

/** 창을 열 때 보여 줄 내용 — 바로빌 상태를 읽기만 하고 아무것도 바꾸지 않는다. */
export async function buildCancelPlan(contractId: string, milestoneId: string): Promise<CancelPlan> {
  const ctx = await loadContext(await getDb(), contractId, milestoneId);
  const live = invoicesOfStage(ctx);
  const invoices = await Promise.all(
    [...appOnlyCanceledOfStage(ctx), ...live].map(async ({ invoice, stages }): Promise<CancelPlanInvoice> => {
      const state = await readLive(invoice.mgtKey);
      return {
        invoiceId: invoice.invoiceId,
        writeDate: invoice.writeDate,
        totalAmount: invoice.totalAmount,
        invoiceeCorpName: invoice.invoiceeCorpName,
        mode: decideCancelMode(state),
        ntsSendDt: state?.ntsSendDt ?? null,
        ntsSendKey: state?.ntsSendKey ?? null,
        stageLabels: stages.map((s) => s.stageLabel),
        appCanceled: Boolean(invoice.canceledAt),
      };
    }),
  );
  return {
    stageLabel: ctx.stage.stageLabel,
    issuedAt: ctx.stage.invoiceIssuedAt,
    collectedAmount: ctx.stage.collectedAmount,
    invoices,
    appOnlyReason:
      live.length || !(ctx.stage.invoiceIssued || ctx.stage.invoiceIssuedAt)
        ? null
        : ctx.invoices.some((i) => i.milestoneId === milestoneId && !i.modifyCode)
          ? "closed"
          : "manual",
  };
}

export interface CancelResult {
  /** 바로빌에 취소를 보내 성공했는지(false 면 앱 기록만 정리). */
  sentToBarobill: boolean;
  /** 미발행으로 되돌린 단계 수 — 같은 단계에 다른 계산서가 살아 있으면 0. */
  resetStages: number;
  removedInvoiceDocuments: number;
}

export type CancelRequest =
  /** 바로빌 발행분 취소 — 전송 전이면 취소를 보내고, 이미 취소·부재면 앱 기록만 맞춘다. */
  | { action: "cancel"; invoiceId: string }
  /** 국세청 전송분을 홈택스·바로빌에서 직접 수정 발행으로 처리한 경우 — 앱 기록만 맞춘다. */
  | { action: "handled_outside"; invoiceId: string }
  /** 바로빌로 발행하지 않은 단계 — 앱 기록만 되돌린다. */
  | { action: "app_only" };

export async function cancelStageInvoice(
  contractId: string,
  milestoneId: string,
  request: CancelRequest,
  actor: { userId: string; canSend: boolean },
): Promise<CancelResult> {
  const db = await getDb();
  const ctx = await loadContext(db, contractId, milestoneId);
  const live = invoicesOfStage(ctx);

  if (request.action === "app_only") {
    if (live.length) throw httpError("바로빌로 발행한 계산서가 있는 단계입니다. 창을 다시 열어 확인해 주세요.", 409);
    if (!ctx.stage.invoiceIssued && !ctx.stage.invoiceIssuedAt) throw httpError("이 단계에는 계산서 발행 기록이 없습니다.", 400);
    return applyCancel(contractId, { invoice: null, stageIds: [milestoneId], live: null, sent: false, handledOutside: false, actorUserId: actor.userId });
  }

  const target = [...live, ...appOnlyCanceledOfStage(ctx)].find((t) => t.invoice.invoiceId === request.invoiceId);
  if (!target) throw httpError("취소할 계산서를 찾을 수 없습니다. 이미 처리됐을 수 있으니 창을 다시 열어 확인해 주세요.", 409);
  const stageIds = target.stages.map((s) => s.milestoneId);
  // 앱 기록을 바꿀 수 없는 단계라면 바로빌에 보내기 전에 멈춘다(보낸 뒤에는 되돌릴 수 없다).
  for (const id of stageIds.length ? stageIds : [milestoneId]) await assertContractTransactionLinksMutable(db, contractId, id);

  const state = await readLive(target.invoice.mgtKey);
  const mode = decideCancelMode(state);
  const base = { invoice: target.invoice, stageIds, actorUserId: actor.userId };

  if (request.action === "handled_outside") {
    if (mode !== "sent") throw httpError("계산서 상태가 바뀌었습니다. 창을 다시 열어 확인해 주세요.", 409);
    return applyCancel(contractId, { ...base, live: state ?? null, sent: false, handledOutside: true });
  }

  switch (mode) {
    case "already_canceled":
    case "not_found":
      return applyCancel(contractId, { ...base, live: state ?? null, sent: false, handledOutside: false });
    case "send_cancel": {
      if (!actor.canSend) throw httpError("발행 취소를 보내려면 계산서 발행 권한이 필요합니다. 계산서 담당 관리자에게 요청해 주세요.", 403);
      const canceled = await cancelIssuedTaxInvoice(target.invoice.mgtKey, "발행 취소");
      try {
        return await applyCancel(contractId, { ...base, live: canceled, sent: true, handledOutside: false });
      } catch (err) {
        console.error("[invoice-cancel] 바로빌 취소 뒤 앱 기록 정리 실패:", target.invoice.invoiceId, err);
        throw httpError(
          `바로빌에서는 취소됐지만 앱 기록을 정리하지 못했습니다. 다시 누르면 앱 기록만 맞춥니다. (${(err as Error).message})`,
          500,
        );
      }
    }
    case "sent":
      throw httpError("이미 국세청에 전송된 계산서라 발행을 취소할 수 없습니다. 수정세금계산서로 처리해야 합니다.", 409);
    case "sending":
      throw httpError("국세청에 전송 중인 계산서입니다. 전송이 끝난 뒤 다시 확인해 주세요.", 409);
    case "unknown":
      throw httpError("바로빌에서 계산서 상태를 읽지 못했습니다. 아무것도 바꾸지 않았습니다. 잠시 후 다시 시도해 주세요.", 502);
    default:
      throw httpError("앱에서 취소할 수 없는 상태입니다. 바로빌에서 계산서 상태를 확인해 주세요.", 409);
  }
}

/**
 * 앱 기록 되돌리기 — 발행 원장에 취소 표시, 단계는 미발행으로, 단계의 계산서 PDF 삭제. 수금 기록은 그대로 둔다.
 * 같은 단계에 살아 있는 다른 계산서가 있으면(취소 후 재발행 등) 단계와 PDF 는 건드리지 않는다.
 */
async function applyCancel(
  contractId: string,
  input: {
    invoice: LedgerInvoice | null;
    stageIds: string[];
    live: TaxInvoiceStateResult | null;
    sent: boolean;
    handledOutside: boolean;
    actorUserId: string;
  },
): Promise<CancelResult> {
  const { invoice, live } = input;
  const removedKeys: string[] = [];
  let resetStages = 0;
  await withContractTransactionWrite(contractId, input.stageIds[0] ?? invoice?.milestoneId, async (db) => {
    const now = new Date().toISOString();
    if (invoice) {
      const current = rowsToObjects(await db.exec(`SELECT canceled_at FROM tax_invoices WHERE invoice_id = $1 FOR UPDATE`, [invoice.invoiceId]));
      // 동시에 눌러 다른 요청이 먼저 끝냈다 — 그 사이 다시 발행했을 수 있는 단계를 또 비우지 않는다.
      if (!invoice.canceledAt && current[0]?.canceled_at) return;
      await db.run(
        `UPDATE tax_invoices
            SET canceled_at = COALESCE(canceled_at, $2), updated_at = $2,
                barobill_state = COALESCE($3, barobill_state), nts_send_state = COALESCE($4, nts_send_state),
                nts_send_key = COALESCE($5, nts_send_key), nts_send_dt = COALESCE($6, nts_send_dt)
          WHERE invoice_id = $1`,
        [invoice.invoiceId, now, live?.barobillState ?? null, live?.ntsSendState ?? null, live?.ntsSendKey ?? null, live?.ntsSendDt ?? null],
      );
    }
    for (const stageId of input.stageIds) {
      if (stageId !== input.stageIds[0]) await assertContractTransactionLinksMutable(db, contractId, stageId);
      const after = await loadContext(db, contractId, stageId);
      const remaining = invoicesOfStage(after).length;
      const before = after.stage;
      if (!remaining) {
        const docs = rowsToObjects(
          await db.exec(
            `SELECT document_id, storage_key FROM contract_documents
              WHERE contract_id = $1 AND milestone_id = $2 AND document_type = 'tax_invoice'`,
            [contractId, stageId],
          ),
        );
        removedKeys.push(...docs.map((d) => String(d.storage_key ?? "")).filter(Boolean));
        await db.run(`DELETE FROM contract_invoices WHERE contract_id = $1 AND milestone_id = $2`, [contractId, stageId]);
        for (const d of docs) {
          await db.run(`DELETE FROM contract_invoices WHERE document_id = $1`, [String(d.document_id)]);
          await db.run(`DELETE FROM contract_documents WHERE document_id = $1`, [String(d.document_id)]);
        }
        await db.run(
          `UPDATE contract_payment_milestones
              SET invoice_issued = 0, invoice_issued_at = NULL, invoice_amount = NULL, updated_at = $3
            WHERE milestone_id = $1 AND contract_id = $2`,
          [stageId, contractId, now],
        );
        resetStages += 1;
      }
      await recordAuditLogInline(db, {
        actorUserId: input.actorUserId,
        action: "contract_payment_update",
        targetTable: "contract_payment_milestones",
        targetId: stageId,
        before: { contractId, stageLabel: before.stageLabel, invoiceIssuedAt: before.invoiceIssuedAt, invoiceAmount: before.invoiceAmount },
        after: {
          invoiceCanceled: !remaining,
          sentToBarobill: input.sent,
          handledOutside: input.handledOutside,
          canceledTaxInvoiceIds: invoice ? [invoice.invoiceId] : [],
          remainingTaxInvoices: remaining,
        },
      });
    }
    if (invoice) {
      await recordAuditLogInline(db, {
        actorUserId: input.actorUserId,
        action: "tax_invoice_cancel",
        targetTable: "tax_invoices",
        targetId: invoice.invoiceId,
        after: {
          sentToBarobill: input.sent,
          handledOutside: input.handledOutside,
          barobillState: live?.barobillState ?? null,
          ntsSendState: live?.ntsSendState ?? null,
          totalAmount: invoice.totalAmount,
        },
      });
    }
  });
  // 스토리지 정리는 트랜잭션 밖에서 — 실패해도 DB 정합에는 영향이 없다(고아 객체만 남음).
  for (const key of removedKeys) {
    await deleteContractDocument(key).catch((err) => console.warn("[invoice-cancel] 계산서 파일 삭제 실패:", key, (err as Error).message));
  }
  return { sentToBarobill: input.sent, resetStages, removedInvoiceDocuments: removedKeys.length };
}
