// 계산서 발행 취소 — 판정 규칙(순수 함수). 화면·라우트·시험이 같은 기준을 쓴다.
// 근거: 바로빌 개발자센터 "세금계산서를 잘못 발급한 경우"(국세청 전송 전에만 ISSUE_CANCEL),
//       테스트베드 실측 2026-12-31(전송 전 취소 → 5031, 전송 후 취소 → -21007).

import type { TaxInvoiceStateResult } from "./tax-invoice";

/**
 * send_cancel      국세청 전송 전 — 바로빌에 발행 취소를 보낸다
 * sent             국세청 전송 완료 — 취소 불가, 수정세금계산서가 필요하다
 * sending          전송 중 — 결과가 나올 때까지 기다린다
 * already_canceled 바로빌에서 이미 취소됨 — 앱 기록만 맞춘다
 * not_found        바로빌에 문서가 없음 — 앱 기록만 맞춘다
 * unsupported      앱이 처리하지 않는 상태(전송 실패·임시저장 등) — 바로빌에서 확인한다
 * unknown          상태를 읽지 못함 — 아무것도 하지 않는다
 */
export type InvoiceCancelMode =
  | "send_cancel"
  | "sent"
  | "sending"
  | "already_canceled"
  | "not_found"
  | "unsupported"
  | "unknown";

/** live: undefined = 조회 실패, null = 바로빌에 문서 없음. */
export function decideCancelMode(live: Pick<TaxInvoiceStateResult, "barobillState" | "ntsSendState"> | null | undefined): InvoiceCancelMode {
  if (live === undefined) return "unknown";
  if (live === null) return "not_found";
  if (live.barobillState === 5031) return "already_canceled";
  if (live.barobillState !== 3014) return "unsupported";
  if (live.ntsSendState === 1) return "send_cancel";
  if (live.ntsSendState === 2 || live.ntsSendState === 3) return "sending";
  if (live.ntsSendState === 4) return "sent";
  return "unsupported";
}

export interface StageForCancel {
  milestoneId: string;
  stageLabel: string;
  amount: number | null;
  invoiceIssued: boolean;
  invoiceIssuedAt: string | null;
  invoiceAmount: number | null;
}

export interface InvoiceForCancel {
  invoiceId: string;
  milestoneId: string | null;
  writeDate: string;
  amountTotal: number;
  modifyCode: string | null;
  originalInvoiceId: string | null;
  canceledAt: string | null;
}

/** 아직 살아 있는 원본 — 취소 표시도, 전액을 상쇄하는 수정분도 없는 발행분. */
export function liveOriginals<T extends InvoiceForCancel>(invoices: T[]): T[] {
  const offsets = new Map<string, number>();
  for (const inv of invoices) {
    if (inv.canceledAt || !inv.modifyCode || !inv.originalInvoiceId) continue;
    offsets.set(inv.originalInvoiceId, (offsets.get(inv.originalInvoiceId) ?? 0) + inv.amountTotal);
  }
  return invoices.filter((inv) => {
    if (inv.canceledAt || inv.modifyCode) return false;
    const offset = offsets.get(inv.invoiceId);
    return offset === undefined || Math.round(inv.amountTotal + offset) > 0;
  });
}

/**
 * 앱에서만 취소 표시된 발행분 — 바로빌에서 취소(5031)가 확인되지 않아 국세청에 살아 있을 수 있다.
 * 2026-12-31 이전의 [계산서 발행 취소]는 앱 기록만 바꿨다.
 */
export function isAppOnlyCanceled(inv: { canceledAt: string | null; barobillState: number | null; ntsSendState: number | null }): boolean {
  return Boolean(inv.canceledAt) && inv.barobillState === 3014 && (inv.ntsSendState ?? 1) < 4;
}

/**
 * 계산서 한 장이 덮는 단계 — 묶음 발행은 대표 단계만 원장에 남으므로 금액으로 나머지를 찾는다.
 * 같은 발행일로 발행 처리됐고 자기 계산서가 없는 단계들의 합이 계산서 공급가액과 정확히 맞을 때만 묶음으로 본다.
 */
export function coveredStages(invoice: InvoiceForCancel, stages: StageForCancel[], originals: InvoiceForCancel[]): StageForCancel[] {
  const own = stages.find((s) => s.milestoneId === invoice.milestoneId);
  if (!own) return [];
  const amountOf = (s: StageForCancel) => Math.round(s.invoiceAmount ?? s.amount ?? 0);
  const total = Math.round(invoice.amountTotal);
  if (amountOf(own) >= total) return [own];
  const withOwnInvoice = new Set(originals.map((o) => o.milestoneId));
  const day = (value: string | null) => String(value ?? "").slice(0, 10);
  const others = stages.filter(
    (s) => s !== own && s.invoiceIssued && day(s.invoiceIssuedAt) === day(invoice.writeDate) && !withOwnInvoice.has(s.milestoneId),
  );
  const sum = others.reduce((acc, s) => acc + amountOf(s), amountOf(own));
  return others.length && sum === total ? [own, ...others] : [own];
}
