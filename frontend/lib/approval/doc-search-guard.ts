import { requirePermission, requireSession, type AuthContext } from "@/lib/auth/guards";
import { hasPermission } from "@/lib/auth/rbac";

/**
 * 문서 상세 조회 권한 — 결재 운영(approval.manage) 또는 전 문서 열람(approval.read_all).
 * canManage = 열람자 추가·일괄 삭제 버튼 표시용(각 API 가 따로 다시 막는다).
 */
export async function requireDocSearch(): Promise<AuthContext & { canManage: boolean }> {
  const ctx = await requireSession();
  if (await hasPermission(ctx.userId, "approval.manage")) return { ...ctx, canManage: true };
  return { ...(await requirePermission("approval.read_all")), canManage: false };
}
