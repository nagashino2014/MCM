"use client";

// 계산서 발행 취소 확인 창 — 열면 바로빌의 지금 상태를 읽어, 누르면 어디로 무엇이 나가는지 보여 준다.
// 버튼을 누르기 전에는 바로빌·국세청·거래처에 아무것도 보내지 않는다.

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { CdModal } from "@/components/cdash/CdModal";
import type { CancelPlan, CancelPlanInvoice, CancelRequest } from "@/lib/barobill/invoice-cancel";

const won = (n: number) => `${Math.round(n).toLocaleString("ko-KR")}원`;

export function InvoiceCancelModal({
  contractId,
  milestoneId,
  invoiceId,
  onClose,
  onDone,
}: {
  contractId: string;
  milestoneId: string;
  /** 지정하면 그 계산서만 보여 준다(재무 발행 이력에서 연 경우). */
  invoiceId?: string;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const url = `/api/contracts/${encodeURIComponent(contractId)}/milestones/${encodeURIComponent(milestoneId)}/invoice-cancel`;
  const [plan, setPlan] = useState<CancelPlan | null>(null);
  const [canSend, setCanSend] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false); // 화면이 다시 그려지기 전의 두 번째 클릭까지 막는다

  const load = useCallback(async () => {
    setPlan(null);
    try {
      const res = await fetch(url, { cache: "no-store" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error ?? "HTTP " + res.status);
      setPlan(body.plan);
      setCanSend(Boolean(body.canSend));
    } catch (err) {
      setError((err as Error).message);
    }
  }, [url]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (request: CancelRequest, message: string) => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error ?? "HTTP " + res.status);
      onDone(message);
    } catch (err) {
      setError((err as Error).message);
      // 상태가 바뀌었을 수 있다 — 지금 상태로 다시 보여 준다.
      await load();
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  const invoices = plan?.invoices.filter((i) => !invoiceId || i.invoiceId === invoiceId) ?? [];
  // 바로빌에 아직 취소할 수 있는 계산서가 남아 있으면 그것부터 처리하게 한다.
  const showAppOnly = Boolean(plan?.appOnlyReason) && !invoiceId && !invoices.some((i) => i.mode === "send_cancel" || i.mode === "sending");
  // 이미 취소가 끝난(되돌릴 단계도 없는) 계산서만 남았거나 재무에서 연 건이 그 사이 처리된 경우.
  const nothing = plan !== null && !invoices.length && !showAppOnly;

  return (
    <CdModal open onClose={busy ? () => {} : onClose} closeOnBackdrop={false} title="계산서 발행 취소" widthClass="max-w-xl">
      <div className="grid gap-3 text-sm cd-text">
        {error && <div role="alert" className="cd-error-text">{error}</div>}
        {!plan && !error && (
          <div className="py-6 text-center cd-text-muted">
            <Loader2 className="w-4 h-4 animate-spin inline mr-1.5" />바로빌에서 계산서 상태를 확인하고 있습니다…
          </div>
        )}
        {plan && plan.collectedAmount > 0 && (
          <p className="cd-hint">이 단계에는 수금 {won(plan.collectedAmount)}이 기록돼 있습니다. 수금 기록은 그대로 남습니다.</p>
        )}
        {invoices.map((inv) => (
          <InvoiceCard key={inv.invoiceId} inv={inv} canSend={canSend} busy={busy} run={run} />
        ))}
        {showAppOnly && (
          <section className="rounded-lg border cd-border-c p-4 grid gap-2">
            <h3 className="font-semibold">{plan!.appOnlyReason === "manual" ? "앱에서 전자발행하지 않은 계산서" : "앱 발행 기록 정리"}</h3>
            <p>
              {plan!.appOnlyReason === "manual"
                ? "직접 등록한 계산서라 앱 기록만 되돌립니다. 홈택스 등 발행한 곳에서는 취소되지 않으니 그곳에서 따로 취소해 주세요."
                : "앱에서 전자발행한 계산서는 이미 취소 처리됐거나 수정세금계산서로 상쇄됐습니다. 남은 앱 기록만 되돌리며 바로빌·국세청에는 아무것도 보내지 않습니다. 홈택스에서 따로 발행해 등록한 계산서라면 그곳에서 취소해 주세요."}
            </p>
            <ResetNote />
            <div className="flex justify-end">
              <button type="button" className="cd-btn cd-btn-primary" disabled={busy} onClick={() => void run({ action: "app_only" }, "앱의 계산서 발행 기록을 되돌렸습니다.")}>
                앱 기록만 되돌리기
              </button>
            </div>
          </section>
        )}
        {nothing && <p className="cd-text-muted">취소할 계산서가 없습니다. 이미 처리됐습니다.</p>}
      </div>
    </CdModal>
  );
}

function ResetNote({ stageLabels = [] }: { stageLabels?: string[] }) {
  return (
    <p className="cd-hint">
      {stageLabels.length > 1 ? `함께 발행한 단계(${stageLabels.join(", ")})가 모두 미발행으로 돌아가고 ` : "단계가 미발행으로 돌아가고 "}
      보관된 계산서 PDF가 삭제됩니다.
    </p>
  );
}

function InvoiceCard({
  inv,
  canSend,
  busy,
  run,
}: {
  inv: CancelPlanInvoice;
  canSend: boolean;
  busy: boolean;
  run: (request: CancelRequest, message: string) => Promise<void>;
}) {
  const cancel = (message: string) => void run({ action: "cancel", invoiceId: inv.invoiceId }, message);
  return (
    <section className="rounded-lg border cd-border-c p-4 grid gap-2" aria-label={`${inv.writeDate} ${won(inv.totalAmount)} 계산서`}>
      <h3 className="font-semibold">
        {inv.invoiceeCorpName ?? "공급받는자 미상"} · {won(inv.totalAmount)}
        <span className="ml-2 text-xs font-normal cd-text-muted">작성일 {inv.writeDate}</span>
      </h3>
      {inv.appCanceled && inv.mode !== "already_canceled" && (
        <p className="cd-error-text">앱에서만 취소 표시됐고 바로빌에는 발행된 채로 남아 있습니다.</p>
      )}

      {inv.mode === "send_cancel" && (
        <>
          <p>아직 국세청에 전송되지 않아 발행을 취소할 수 있습니다.</p>
          <ul className="list-disc pl-5 grid gap-1">
            <li>바로빌에 발행 취소를 보냅니다. 국세청에는 이 계산서가 전송되지 않습니다.</li>
            <li>거래처에는 바로빌이 취소 안내 메일을 보냅니다.</li>
            <li><b>되돌릴 수 없습니다.</b> 필요하면 새로 발행해야 합니다.</li>
          </ul>
          {!inv.appCanceled && <ResetNote stageLabels={inv.stageLabels} />}
          {!canSend && <p className="cd-error-text">계산서 발행 권한이 있는 담당자만 보낼 수 있습니다. 전송 전에 취소하도록 담당 관리자에게 바로 요청해 주세요.</p>}
          <div className="flex justify-end">
            <button type="button" className="cd-btn cd-btn-danger" disabled={busy || !canSend} onClick={() => cancel("바로빌에서 계산서 발행을 취소했습니다.")}>
              {busy ? "취소하는 중…" : "바로빌로 발행 취소 보내기"}
            </button>
          </div>
        </>
      )}

      {inv.mode === "sent" && (
        <>
          <p>이미 국세청에 전송돼 발행을 취소할 수 없습니다. 재무 &gt; 계산서·수금의 <b>수정발행</b>으로 수정세금계산서를 발행해야 합니다.</p>
          {!inv.appCanceled && (
            <>
              <p className="cd-hint">홈택스나 바로빌에서 수정세금계산서를 이미 발행했다면 앱 기록만 맞출 수 있습니다. 이 버튼은 국세청에 아무것도 보내지 않습니다.</p>
              <ResetNote stageLabels={inv.stageLabels} />
              <div className="flex justify-end">
                <button
                  type="button"
                  className="cd-btn cd-btn-ghost"
                  disabled={busy}
                  onClick={() => void run({ action: "handled_outside", invoiceId: inv.invoiceId }, "앱의 계산서 발행 기록을 되돌렸습니다.")}
                >
                  이미 수정 발행함 — 앱 기록만 맞추기
                </button>
              </div>
            </>
          )}
        </>
      )}

      {(inv.mode === "already_canceled" || inv.mode === "not_found") && (
        <>
          <p>{inv.mode === "already_canceled" ? "바로빌에서 이미 취소된 계산서입니다." : "바로빌에 이 계산서가 없습니다."} 앱 기록만 맞추며 바로빌·국세청에는 아무것도 보내지 않습니다.</p>
          {!inv.appCanceled && <ResetNote stageLabels={inv.stageLabels} />}
          <div className="flex justify-end">
            <button type="button" className="cd-btn cd-btn-primary" disabled={busy} onClick={() => cancel("앱의 계산서 발행 기록을 바로빌에 맞췄습니다.")}>
              앱 기록 맞추기
            </button>
          </div>
        </>
      )}

      {inv.mode === "sending" && <p>국세청에 전송 중이라 지금은 처리할 수 없습니다. 전송이 끝난 뒤 다시 확인해 주세요.</p>}
      {inv.mode === "unsupported" && <p>앱에서 취소할 수 없는 상태입니다(전송 실패 등). 바로빌에서 계산서를 확인해 주세요.</p>}
      {inv.mode === "unknown" && <p>바로빌에서 상태를 읽지 못해 처리할 수 없습니다. 잠시 후 창을 다시 열어 주세요.</p>}
    </section>
  );
}
