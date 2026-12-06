"use client";

// 로그인 회사 선택(멀티 테넌트 MT-5) — 로그인·아이디 찾기·비밀번호 재설정 요청 화면 공용.
// 목록은 공개 API(/api/auth/tenants). 회사가 하나뿐이면 상자를 숨기고 값을 비워 둔다(서버가 기존 회사로 본다).
// 마지막으로 고른 회사를 이 브라우저에 기억해 다음에 기본으로 고른다.

import { useEffect, useState } from "react";
import { CdSelect } from "@/components/cdash/CdField";

type LoginTenant = { tenantId: string; name: string };

const STORAGE_KEY = "mcm.loginTenant";

/** 고를 수 있는 회사 목록과 선택값. 선택값 ""= 회사 값 없이 보냄(회사 하나·목록을 못 읽음). */
export function useLoginTenant() {
  const [tenants, setTenants] = useState<LoginTenant[]>([]);
  const [tenantId, setTenantIdState] = useState("");

  useEffect(() => {
    let alive = true;
    fetch("/api/auth/tenants", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { tenants: [] }))
      .then((d: { tenants?: LoginTenant[] }) => {
        if (!alive) return;
        const list = Array.isArray(d.tenants) ? d.tenants : [];
        setTenants(list);
        if (list.length > 1) {
          let saved = "";
          try {
            saved = window.localStorage.getItem(STORAGE_KEY) ?? "";
          } catch {
            /* 저장소를 못 쓰는 브라우저 — 첫 회사 */
          }
          setTenantIdState(list.some((t) => t.tenantId === saved) ? saved : list[0].tenantId);
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const setTenantId = (value: string) => {
    setTenantIdState(value);
    try {
      window.localStorage.setItem(STORAGE_KEY, value);
    } catch {
      /* 기억하지 못해도 로그인은 된다 */
    }
  };

  return { tenants, tenantId, setTenantId, visible: tenants.length > 1 };
}

/** 회사 선택 상자 — 회사가 둘 이상일 때만 보인다. */
export function LoginTenantField({ state }: { state: ReturnType<typeof useLoginTenant> }) {
  if (!state.visible) return null;
  return (
    <CdSelect label="회사" required value={state.tenantId} onChange={(e) => state.setTenantId(e.target.value)}>
      {state.tenants.map((t) => (
        <option key={t.tenantId} value={t.tenantId}>
          {t.name || t.tenantId}
        </option>
      ))}
    </CdSelect>
  );
}
