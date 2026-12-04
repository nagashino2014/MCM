"use client";

/**
 * 화면용 회사 표기 — 멀티 테넌트 MT-2. KESI(또는 회사 표시가 없는 옛 세션)는 상수를 바로 돌려주고 조회하지 않는다.
 * 다른 회사는 GET /api/company/brand 를 한 번 받아 기억하며, 받기 전에는 null.
 */

import { useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { KESI_BRAND, KESI_TENANT_ID, type CompanyBrand } from "./brand-shared";

let pending: Promise<CompanyBrand | null> | null = null;
let loadedFor: string | null = null;

function fetchBrand(tenantId: string): Promise<CompanyBrand | null> {
  if (!pending || loadedFor !== tenantId) {
    loadedFor = tenantId;
    pending = fetch("/api/company/brand", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<CompanyBrand>) : null))
      .catch(() => null);
  }
  return pending;
}

export function useCompanyBrand(): CompanyBrand | null {
  const { data: session, status } = useSession();
  // 세션을 읽는 중이면 회사를 모른다 — (app) 레이아웃은 서버 세션을 넘겨 주므로 보통 첫 렌더부터 안다.
  const tenantId = status === "loading" ? null : ((session?.user as { tenantId?: string } | undefined)?.tenantId ?? KESI_TENANT_ID);
  const isKesi = tenantId === KESI_TENANT_ID;
  const [brand, setBrand] = useState<CompanyBrand | null>(isKesi ? KESI_BRAND : null);
  useEffect(() => {
    if (isKesi) {
      setBrand(KESI_BRAND);
      return;
    }
    if (!tenantId) return;
    let alive = true;
    void fetchBrand(tenantId).then((b) => {
      if (alive && b?.tenantId === tenantId) setBrand(b);
    });
    return () => {
      alive = false;
    };
  }, [tenantId, isKesi]);
  return brand;
}
