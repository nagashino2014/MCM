import { useEffect, useState } from "react";

import { API_BASE_URL } from "./config";
import { kvGet } from "./kv";

/**
 * 로그인 회사(멀티 테넌트 MT-5) — 웹 로그인과 같은 공개 목록(/api/auth/tenants).
 * 회사가 둘 이상일 때만 로그인 화면에 선택을 보인다. 하나면 회사 값 없이 보내고 서버가 기존 회사로 본다.
 */
export interface LoginTenant {
  tenantId: string;
  name: string;
}

export const LAST_TENANT_KEY = "auth.lastTenant";

export function useLoginTenants() {
  const [tenants, setTenants] = useState<LoginTenant[]>([]);
  const [tenantId, setTenantId] = useState("");

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const res = await fetch(`${API_BASE_URL}/api/auth/tenants`);
        const d = (res.ok ? await res.json() : { tenants: [] }) as { tenants?: LoginTenant[] };
        const list = Array.isArray(d.tenants) ? d.tenants : [];
        if (!alive) return;
        setTenants(list);
        if (list.length > 1) {
          const saved = (await kvGet<string>(LAST_TENANT_KEY))?.value ?? "";
          if (alive) setTenantId(list.some((t) => t.tenantId === saved) ? saved : list[0].tenantId);
        }
      } catch {
        /* 목록을 못 읽으면 회사 값 없이 로그인(기존 회사) */
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  return { tenants, tenantId, setTenantId, visible: tenants.length > 1 };
}
