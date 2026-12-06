"use client";

// Modernize(cdash) 전역 셸(G1) — 사이드바(반응형 레일) + 탑바(글로벌 액션) + 본문.
// 반응형(§3.0 FHD-first): ≥2xl 사이드바 확장 / lg~2xl 아이콘 레일 / <lg 드로어(햄버거).
// 사이드바 자동 축소(브랜드 우측 토글)를 켜면 폭은 76px 로 고정되고 펼침은 본문 위 오버레이라 본문 가용폭이 늘어난다.
// 본문은 초광폭(울트라와이드)에서 무한정 뻗지 않게 max-w 중앙 정렬(§3.0).
// CdToastProvider 전역 래핑. 뱃지는 여기서 1회 폴링해 사이드바/드로어에 공유.

import { useState } from "react";
import { useCdashTheme } from "@/components/cdash/useCdashTheme";
import { CdToastProvider } from "@/components/cdash/CdToast";
import { CdDrawer } from "@/components/cdash/CdModal";
import { Sidebar } from "@/components/layout/Sidebar";
import { TopBar } from "@/components/layout/TopBar";
import { useNavBadges } from "@/components/layout/useNavBadges";
import { ManualProvider } from "@/components/manual/ManualContext";
import "@/components/cdash/cdash.css";

interface AppShellProps {
  /** 세션의 권한 요약(lib/auth/perms.ts) — 사이드바·탑바에 전달. */
  perms: readonly string[];
  userName: string | null;
  userEmail: string | null;
  /** 현재 회사 이름(멀티 테넌트 MT-5) — 로그인 목록 회사가 둘 이상일 때만 값이 있다. */
  companyName?: string | null;
  children: React.ReactNode;
}

export function AppShell({ perms, userName, userEmail, companyName = null, children }: AppShellProps) {
  const { theme, toggleTheme } = useCdashTheme();
  const badges = useNavBadges({ mailNotify: true });
  const [navDrawerOpen, setNavDrawerOpen] = useState(false);

  return (
    <CdToastProvider>
      <ManualProvider perms={perms}>
      {/* 루트 = 셸 캔버스(2026-10-28 C Frosted Shell: 은은한 그라데이션 + 빛 두 점, cd-shell 에만). 프레임 패딩·gap 16px. */}
      <div className="cdash cd-canvas cd-shell cd-fields-white flex h-dvh p-4 gap-4" data-theme={theme}>
        <a href="#main-content" className="sr-only focus:not-sr-only focus:fixed focus:z-[200] cd-card p-2">본문으로 건너뛰기</a>
        <Sidebar perms={perms} badges={badges} />
        <div className="flex-1 flex flex-col min-w-0 min-h-0 gap-4">
          <TopBar
            userName={userName}
            userEmail={userEmail}
            companyName={companyName}
            perms={perms}
            theme={theme}
            onToggleTheme={toggleTheme}
            onOpenNav={() => setNavDrawerOpen(true)}
            navOpen={navDrawerOpen}
          />
          <main id="main-content" tabIndex={-1} className="flex-1 min-h-0 min-w-0 relative rounded-lg overflow-y-auto">
            {/* 본문 폭 = 브라우저 가용폭 전체(§3.0 개정, 2026-07-27 확정).
                고정 max-w(1760px)는 초광폭에서 우측 대면적 여백·내부 카드 찌그러짐을 유발해 폐지 —
                해상도·창 폭에 따라 각 화면 그리드가 자동 배치된다. */}
            <div className="w-full h-full min-h-0">{children}</div>
          </main>
        </div>
      </div>

      {/* <lg 네비 드로어 — 네비 소실 방지(§3.0) */}
      <CdDrawer open={navDrawerOpen} onClose={() => setNavDrawerOpen(false)} title="메뉴" side="left" widthClass="max-w-[19rem]">
        <div id="mobile-navigation" className="-mx-5 -my-4 h-[calc(100%+2rem)]">
          <Sidebar perms={perms} badges={badges} mode="drawer" onNavigate={() => setNavDrawerOpen(false)} />
        </div>
      </CdDrawer>
      </ManualProvider>
    </CdToastProvider>
  );
}
