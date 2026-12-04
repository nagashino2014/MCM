// 권한 없음 안내 페이지(role 일원화 WP5).
// 미들웨어(lib/auth/edge-config.ts)가 메뉴 권한키 표(config/menu-permissions.ts)로 JWT 권한 요약을 판정해
// 미보유 경로를 이 페이지로 rewrite 한다(주소창 경로는 유지). 직접 열면 요청 경로 없이 안내만 보인다.

import { AccessDenied } from "@/components/auth/AccessDenied";
import { TENANT_FEATURES } from "@/config/tenant-features";

export const dynamic = "force-dynamic";

export default async function ForbiddenPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; keys?: string; feature?: string }>;
}) {
  const sp = await searchParams;
  const keys = (sp.keys ?? "").split(",").map((k) => k.trim()).filter(Boolean);
  const from = sp.from && sp.from.startsWith("/") ? sp.from : null;
  // 회사가 끈 기능(384) — 미들웨어가 feature 를 붙여 보낸다. 권한 부여로는 열리지 않는다.
  const feature = TENANT_FEATURES.find((f) => f.key === sp.feature);
  if (feature) {
    return <AccessDenied path={from} message={`이 회사에서 사용하지 않는 기능입니다(${feature.label}). 기능을 켜려면 관리자에게 요청하세요.`} />;
  }
  return <AccessDenied requiredKeys={keys} path={from} />;
}
