"use client";

import { useSession } from "next-auth/react";
import { Layers } from "lucide-react";
import { hasAnyPerm, permsOf } from "@/lib/auth/perms";
import { AccessDenied } from "@/components/auth/AccessDenied";
import PositionAdminTable from "@/components/admin/users/PositionAdminTable";
import { ToastProvider, useToast } from "@/components/ui/Toast";
import { CdPageHeader } from "@/components/cdash/CdPageHeader";
import { useCdashTheme } from "@/components/cdash/useCdashTheme";
import "@/components/cdash/cdash.css";

/** 직급 관리(2026-12-07) — 회사 직급의 이름·순위·기본 권한 템플릿 추가·수정·삭제. API 와 같은 org.edit. */
const POSITION_ADMIN_KEYS = ["org.edit"];

export default function PositionAdminPage() {
  return (
    <ToastProvider>
      <Inner />
    </ToastProvider>
  );
}

function Inner() {
  const { theme } = useCdashTheme();
  const { data: session, status: sessionStatus } = useSession();
  // useToast() 의 객체는 알림마다 새로 만들어진다 — 안정된 show 만 넘긴다.
  const { show: showToast } = useToast();

  if (sessionStatus === "loading") {
    return <div className="p-8 cd-text-faint text-sm">세션 확인 중…</div>;
  }
  if (!hasAnyPerm(permsOf(session?.user), POSITION_ADMIN_KEYS)) {
    return <AccessDenied requiredKeys={POSITION_ADMIN_KEYS} />;
  }

  return (
    <div
      className="cdash cd-fields-white flex flex-col gap-5 p-4 md:p-5 rounded-3xl min-h-full xl:h-[calc(100vh-120px)]"
      data-theme={theme}
    >
      <CdPageHeader
        icon={<Layers className="w-5 h-5" />}
        eyebrow="시스템"
        title="직급 관리"
        help="회사의 직급 이름·순위·기본 권한 템플릿을 추가하고 고칩니다. 부서마다 쓸 직급은 사용자 등록의 부서 편집에서 켭니다."
      />
      <PositionAdminTable toast={showToast} />
    </div>
  );
}
