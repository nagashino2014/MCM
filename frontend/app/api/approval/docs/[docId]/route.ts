import { NextRequest, NextResponse } from "next/server";
import { authErrorToResponse, requirePermission } from "@/lib/auth/guards";
import { hasPermission } from "@/lib/auth/rbac";
import { recordAuditLog } from "@/lib/auth/audit";
import { canWithdrawSteps, deleteDoc, getDoc, markWatcherRead } from "@/lib/approval/docs";
import { unlinkDocCards } from "@/lib/barobill/classify";
import { unlinkDocReceipts } from "@/lib/finance/receipts";
import { resolveDocAccess } from "@/lib/approval/access";
import { CANCELABLE_FORM_IDS, getOpenCancelRequest } from "@/lib/approval/cancel";
import { adminControlsReady, getDocAdminInfo } from "@/lib/approval/admin-controls";
import { canFinalApprove, docDeptId } from "@/lib/approval/final-rules";
import { getDb } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET: 문서 상세 — 제출 당시 양식 버전 fields + 결재선 진행 상태 포함
export async function GET(_req: NextRequest, { params }: { params: Promise<{ docId: string }> }) {
  try {
    const ctx = await requirePermission("approval.view");
    const { docId } = await params;
    const doc = await getDoc(docId);
    if (!doc) return NextResponse.json({ error: "문서를 찾을 수 없습니다." }, { status: 404 });
    // 접근 범위 판정은 첨부 미리보기와 공용(lib/approval/access.ts).
    const { allowed, isWatcher, isManager, canSeeWatchers } = await resolveDocAccess(doc, ctx.userId);
    if (!allowed) {
      return NextResponse.json({ error: "이 문서를 열람할 권한이 없습니다." }, { status: 403 });
    }
    if (isWatcher) await markWatcherRead(docId, ctx.userId);
    // 대결 중인 단계는 원결재자도 처리 가능(D-4, 부재 설정에서 끈 경우 제외) — 서버 actOnDoc 판정과 동일.
    const myStep =
      doc.steps.find((s) => s.assigneeUserId === ctx.userId && s.status === "pending") ??
      doc.steps.find((s) => s.delegatedFrom === ctx.userId && s.selfActAllowed && s.status === "pending");
    // 전결 버튼(DA-3) — 내 승인 단계(대결 아님) + 뒤에 남은 결재자 + 전결 규칙 충족. 서버 actOnDoc 판정과 동일.
    let canFinal = false;
    if (
      myStep &&
      myStep.stepType === "approve" &&
      !(myStep.assigneeUserId === ctx.userId && myStep.delegatedFrom) &&
      doc.steps.some((s) => s.stepId !== myStep.stepId && (s.status === "waiting" || s.status === "pending"))
    ) {
      const db = await getDb();
      const meta = await docDeptId(db, docId);
      canFinal = !!meta && (await canFinalApprove(db, { formId: meta.formId, deptId: meta.deptId, actorUserId: ctx.userId }));
    }
    // 반려 요청(취소 요청, 124) — 배지 표시·버튼 노출 판정용.
    const cancelRequest = await getOpenCancelRequest(docId);
    const cancelable = (CANCELABLE_FORM_IDS as readonly string[]).includes(doc.formId);
    const canRequestCancel =
      cancelable && doc.drafterUserId === ctx.userId && ["in_progress", "approved"].includes(doc.status) && !cancelRequest;
    // 요청 마감(결재 운영) — 승인 완료 문서이거나 지금 내 차례인 문서의 요청만(서버 closeCancelRequest 판정과 동일).
    const canCloseRequest = isManager && !!cancelRequest && (doc.status === "approved" || (doc.status === "in_progress" && !!myStep));
    // 결재 취소·값 수정(관리자, 346) — 반려 요청이 없어도 모든 승인 문서. 346 적용 전에는 사유를 기록할 곳이 없어 숨긴다
    // (346 은 next 배포 앞에 적용한다).
    const adminReady = isManager && doc.status === "approved" && (await adminControlsReady());
    const canCancel = adminReady;
    const canAdminEdit = adminReady;
    // 취소 기록·관리자 수정 이력 — 문서를 열람할 수 있는 사람 모두에게 보인다(투명성)
    const { cancelInfo, edits: adminEdits } = await getDocAdminInfo(docId);
    // 이어 작성·재기안 — 본인 기안의 작성중/반려 문서(saveDoc·submitDoc 의 허용 범위와 동일).
    const isOwnEditable = doc.drafterUserId === ctx.userId && ["draft", "rejected"].includes(doc.status);
    const canEdit = isOwnEditable;
    // 문서 삭제 — 관리자는 승인 완료 포함 전 상태(테스트·오기안 정리),
    // 기안자는 아직 결재가 걸려 있지 않은 본인 문서(작성중·반려)만.
    const canDelete = isManager || isOwnEditable;
    // 상신 취소(직원 요청 31) — 본인 기안이 결재 중이고 아직 아무도 승인·반려하지 않았을 때(서버 withdrawDoc 판정과 동일).
    const canWithdraw = doc.drafterUserId === ctx.userId && doc.status === "in_progress" && canWithdrawSteps(doc.steps);
    return NextResponse.json({
      doc: {
        ...doc,
        // 참조·열람자 목록(직원 요청 21) — 문서함 공개·부서장 열람으로만 여는 사람에게는 비워 보낸다
        watchers: canSeeWatchers ? doc.watchers : [],
        myStepId: myStep?.stepId ?? null,
        canFinal,
        cancelRequest,
        canRequestCancel,
        canCloseRequest,
        canCancel,
        canAdminEdit,
        cancelInfo,
        adminEdits,
        canEdit,
        canDelete,
        canWithdraw,
      },
    });
  } catch (err) {
    return authErrorToResponse(err);
  }
}

// DELETE: 문서 완전 삭제.
// - 결재 운영 권한(approval.manage): 승인 완료 포함 전 상태(테스트 문서 정리). 연차 차감 이력도 함께 제거(잔여 복원).
// - 기안자 본인: 아직 결재선을 타지 않은 작성중·반려 문서만(오기안 정리·재기안 포기).
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ docId: string }> }) {
  try {
    const actor = await requirePermission("approval.view");
    const { docId } = await params;
    const isManager = await hasPermission(actor.userId, "approval.manage");
    if (!isManager) {
      const doc = await getDoc(docId);
      if (!doc) return NextResponse.json({ error: "문서를 찾을 수 없습니다." }, { status: 404 });
      if (doc.drafterUserId !== actor.userId) {
        return NextResponse.json({ error: "본인이 기안한 문서만 삭제할 수 있습니다." }, { status: 403 });
      }
      if (!["draft", "rejected"].includes(doc.status)) {
        return NextResponse.json(
          { error: "결재가 진행 중이거나 완료된 문서는 삭제할 수 없습니다. 반려 요청으로 처리하세요." },
          { status: 400 }
        );
      }
    }
    const removed = await deleteDoc(docId);
    // 법인카드 사용건 귀속 해제(P1) — 삭제된 문서에 묶인 매입건을 다시 선택 가능 상태로.
    try {
      await unlinkDocCards(docId);
    } catch (err) {
      console.error("[approval/docs] 카드 사용건 해제 실패:", err);
    }
    // 개인카드 영수증 귀속 해제(accounting-expansion P1).
    try {
      await unlinkDocReceipts(docId);
    } catch (err) {
      console.error("[approval/docs] 영수증 해제 실패:", err);
    }
    await recordAuditLog({
      actorUserId: actor.userId,
      action: "approval_doc_delete",
      targetTable: "approval_docs",
      targetId: docId,
      after: { docNo: removed.docNo, title: removed.title },
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return authErrorToResponse(err);
  }
}
