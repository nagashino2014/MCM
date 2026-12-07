import { NextRequest, NextResponse } from "next/server";
import { authErrorToResponse, requirePermission } from "@/lib/auth/guards";
import { hasPermission } from "@/lib/auth/rbac";
import { recordAuditLog } from "@/lib/auth/audit";
import { countApprovalBox, countCancelRequestBox, countWatchedBox, listCancelRequestBox, listMyDocs, listInbox, listActedDocs, listRefCandidates, listWatchedBox, saveDoc, submitDoc, type ApprovalLineStepInput, type ApprovalWatcherInput } from "@/lib/approval/docs";
import { syncDocCardLinks } from "@/lib/barobill/classify";
import { syncDocReceiptLinks } from "@/lib/finance/receipts";
import { syncDocShopReceiptLinks } from "@/lib/receipts/shop-receipt-store";
import { syncCardExpenseTags } from "@/lib/finance/expense-card-tags";
import { assertExpenseRowSources } from "@/lib/approval/expense-sources-check";
import { resolveFixedLine } from "@/lib/approval/fixed-line";
import { describeFixedLine, sameLineAssignees } from "@/lib/approval/fixed-line-rules";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET: 결재함 목록 — box=draft|in_progress|completed(기안함) / pending|upcoming(결재함) / acted(결재한 문서) / watched(참조·열람) / cancel-requests(반려 요청, 결재 운영 전용)
//   limit(기본 30, 최대 100)·offset 으로 페이지를 나누고, total 에 박스 전체 건수를 함께 준다.
export async function GET(req: NextRequest) {
  try {
    const ctx = await requirePermission("approval.view");
    const sp = req.nextUrl.searchParams;
    const box = String(sp.get("box") ?? "pending");
    const limit = Math.min(Math.max(Number(sp.get("limit") ?? "30") || 30, 1), 100);
    const offset = Math.max(Number(sp.get("offset") ?? "0") || 0, 0);
    if (box === "pending" || box === "upcoming") {
      const [docs, total] = await Promise.all([listInbox(ctx.userId, box, limit, offset), countApprovalBox(ctx.userId, box)]);
      return NextResponse.json({ docs, total });
    }
    if (box === "acted") {
      const [docs, total] = await Promise.all([listActedDocs(ctx.userId, limit, offset), countApprovalBox(ctx.userId, box)]);
      return NextResponse.json({ docs, total });
    }
    if (box === "draft" || box === "in_progress" || box === "completed") {
      const [docs, total] = await Promise.all([listMyDocs(ctx.userId, box, limit, offset), countApprovalBox(ctx.userId, box)]);
      return NextResponse.json({ docs, total });
    }
    // 내가 참조·열람 대상인 문서(2026-11-20) — unread 는 안 읽은 건수(좌측 뱃지)
    if (box === "watched") {
      const [docs, count] = await Promise.all([listWatchedBox(ctx.userId, limit, offset), countWatchedBox(ctx.userId)]);
      return NextResponse.json({ docs, total: count.total, unread: count.unread });
    }
    // 관리자가 받은 반려 요청(2026-12-07) — 결재 운영 권한만. open 은 처리할 건수(좌측 뱃지)
    if (box === "cancel-requests") {
      await requirePermission("approval.manage");
      const [docs, count] = await Promise.all([listCancelRequestBox(ctx.userId, limit, offset), countCancelRequestBox(ctx.userId)]);
      return NextResponse.json({ docs, total: count.total, open: count.open });
    }
    // 선행 문서 후보(127) — 내가 기안한 특정 양식 문서(보고서 기안 화면의 연결 모달용)
    if (box === "ref-candidates") {
      const formId = String(req.nextUrl.searchParams.get("formId") ?? "");
      if (!formId) return NextResponse.json({ error: "formId 가 필요합니다." }, { status: 400 });
      return NextResponse.json({ docs: await listRefCandidates(ctx.userId, formId) });
    }
    return NextResponse.json({ error: "box 파라미터가 올바르지 않습니다." }, { status: 400 });
  } catch (err) {
    return authErrorToResponse(err);
  }
}

interface PostBody {
  action?: "save" | "submit";
  docId?: string | null;
  formId?: string;
  title?: string;
  urgent?: boolean;
  fieldValues?: Record<string, unknown>;
  line?: ApprovalLineStepInput[];
  watchers?: ApprovalWatcherInput[];
  refDocId?: string | null;
  /** 공문번호 수동 지정(관리자 전용) — 빈 문자열이면 자동 채번으로 되돌린다. */
  manualDocNo?: string | null;
}

// POST: 기안 저장(draft) / 상신(저장 후 채번·결재 시작)
export async function POST(req: NextRequest) {
  try {
    const ctx = await requirePermission("approval.view");
    const body = (await req.json().catch(() => ({}))) as PostBody;
    if (!body.formId) return NextResponse.json({ error: "formId 가 필요합니다." }, { status: 400 });
    // 문서번호 직접 지정은 관리자(approval.manage)만 — 그룹웨어 전사 런칭 전 사외 공문번호와
    // 어긋난 번호를 맞추기 위한 예외 수단이다(일반 사용자는 종전대로 자동 채번).
    if (body.manualDocNo !== undefined && !(await hasPermission(ctx.userId, "approval.manage"))) {
      return NextResponse.json({ error: "문서번호를 직접 지정할 권한이 없습니다." }, { status: 403 });
    }
    // 고정 결재선(335) — 상신 요청의 결재선이 양식 규칙과 다르면 거부한다. 빈 결재선은 저장 시 서버가 채운다
    // (결재선 잠금을 아직 모르는 모바일 앱 호환). 해석 실패(부서장 공석 등)는 저장 후 submitDoc 이 이유와 함께 막는다.
    if (body.action === "submit" && Array.isArray(body.line) && body.line.length) {
      const fixed = await resolveFixedLine({ formId: body.formId, drafterUserId: ctx.userId, fieldValues: body.fieldValues ?? {} });
      if (fixed.enforced && fixed.ok && !sameLineAssignees(body.line, fixed.steps)) {
        return NextResponse.json(
          { error: `이 양식의 결재선은 규칙으로 정해집니다. 화면을 새로 고친 뒤 다시 상신하세요 — 정해진 결재선: ${describeFixedLine(fixed.steps)}` },
          { status: 400 }
        );
      }
    }
    // 지출 표 행 출처(G-8) — 직접 입력 행·다른 문서에 쓰인 증빙·원본과 다른 금액을 저장 전에 거부한다.
    await assertExpenseRowSources({
      docId: body.docId ?? null,
      formId: body.formId,
      fieldValues: body.fieldValues ?? {},
      drafterUserId: ctx.userId,
    });
    const docId = await saveDoc({
      docId: body.docId ?? null,
      formId: body.formId,
      title: String(body.title ?? ""),
      urgent: body.urgent === true,
      fieldValues: body.fieldValues ?? {},
      line: Array.isArray(body.line) ? body.line : [],
      watchers: Array.isArray(body.watchers) ? body.watchers : [],
      refDocId: body.refDocId ?? null,
      manualDocNo: body.manualDocNo,
      actorUserId: ctx.userId,
    });
    // 법인카드 사용건 연동(P1) — 표 행의 _cardTxnId 를 doc_id 로 귀속/해제 + 분류 학습.
    // 지출결의서·출장보고서 외 양식은 카드 참조가 없어 no-op. 실패해도 문서 저장은 유지(비핵심 파생).
    try {
      await syncDocCardLinks(docId, body.formId, body.fieldValues ?? {});
    } catch (err) {
      console.error("[approval/docs] 카드 사용건 연동 실패:", err);
    }
    // 개인카드 영수증 연동(accounting-expansion P1) — _receiptId 귀속/해제, 기안자 본인 영수증만.
    try {
      await syncDocReceiptLinks(docId, body.formId, body.fieldValues ?? {}, ctx.userId);
    } catch (err) {
      console.error("[approval/docs] 영수증 연동 실패:", err);
    }
    // 법인카드 건의 지출 목적·연관 용역/사업장(2026-10-16) — 회계 원장과 분리된 태그 표에 남긴다.
    try {
      await syncCardExpenseTags(body.fieldValues ?? {}, ctx.userId);
    } catch (err) {
      console.error("[approval/docs] 카드 지출 목적 기록 실패:", err);
    }
    // 쇼핑몰 전표 연동(224) — _shopReceiptId 귀속/해제.
    try {
      await syncDocShopReceiptLinks(docId, body.fieldValues ?? {});
    } catch (err) {
      console.error("[approval/docs] 쇼핑몰 전표 연동 실패:", err);
    }
    let docNo: string | null = null;
    if (body.action === "submit") {
      const res = await submitDoc(docId, ctx.userId);
      docNo = res.docNo;
      await recordAuditLog({
        actorUserId: ctx.userId,
        action: "approval_doc_submit",
        targetTable: "approval_docs",
        targetId: docId,
        after: { docNo, formId: body.formId },
      });
    }
    return NextResponse.json({ docId, docNo });
  } catch (err) {
    return authErrorToResponse(err);
  }
}
