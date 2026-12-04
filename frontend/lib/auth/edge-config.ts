/**
 * Edge runtime 호환 Auth.js 설정.
 * - middleware 에서 import. node:crypto / node:fs / sql.js / bcrypt 같은 Node 전용 모듈 사용 금지.
 * - JWT 토큰 검증과 authorized 콜백만 담당.
 * - 실제 자격증명 검증(DB lookup, bcrypt)은 lib/auth/config.ts 의 `auth()` 가 담당.
 * - 권한 요약(perms)은 config.ts(Node) 의 jwt 콜백이 DB 에서 읽어 토큰에 싣고, 여기서는 읽기만 한다.
 */

import type { NextAuthConfig } from "next-auth";
import { NextResponse } from "next/server";
import { hasAnyPerm } from "./perms";
import { ADMIN_AREA_KEYS, requiredPermissionsForPath } from "@/config/menu-permissions";
import { featureOffMarks, featureOfPath, featuresOffOf } from "@/config/tenant-features";

/**
 * users.role — admin | member (마이그 292). admin 은 부트스트랩 플래그(seed.ts 최초 관리자·RBAC_ADMIN_BYPASS)일 뿐
 * 권한 판정에 쓰지 않는다. editor/viewer 는 폐기(role 일원화 2026-10-19).
 */
export type Role = "admin" | "member";
export type UserStatus = "active" | "disabled";

export const edgeAuthConfig: NextAuthConfig = {
  // maxAge = "로그인 유지" 체크 시 상한(30일). 미체크 세션은 config.ts jwt 콜백이 12시간에 강제 만료(G-L).
  session: { strategy: "jwt", maxAge: 60 * 60 * 24 * 30 },
  trustHost: true,
  pages: {
    signIn: "/login",
  },
  providers: [],
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        const u = user as { id?: string; role?: Role; status?: UserStatus; mustChangePassword?: boolean };
        if (u.id) (token as Record<string, unknown>).userId = u.id;
        if (u.role) (token as Record<string, unknown>).role = u.role;
        if (u.status) (token as Record<string, unknown>).status = u.status;
        (token as Record<string, unknown>).mustChangePassword = u.mustChangePassword === true;
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user && token) {
        const t = token as Record<string, unknown>;
        (session.user as { id?: string }).id = (t.userId as string) ?? "";
        (session.user as { role?: Role }).role = (t.role as Role) ?? "member";
        (session.user as { status?: UserStatus }).status =
          (t.status as UserStatus) ?? "active";
        (session.user as { mustChangePassword?: boolean }).mustChangePassword =
          t.mustChangePassword === true;
        // 권한 요약(lib/auth/perms.ts) — 메뉴 노출·화면 게이트가 읽는다(permsOf 가 [] 로 정규화).
        // 구 토큰(배포 전 발급)은 undefined 로 **그대로 둔다** — authorized 의 1차 차단 유예가 이 값으로 구 토큰을 구분한다(R-2).
        // 회사가 끈 기능(384, jwt 의 foff)은 "!feature:<키>" 표식으로 함께 싣는다 — 메뉴·매뉴얼·미들웨어가 같은 목록을 본다.
        (session.user as { perms?: string[] }).perms = Array.isArray(t.perms)
          ? [...(t.perms as string[]), ...featureOffMarks(Array.isArray(t.foff) ? (t.foff as string[]) : [])]
          : undefined;
        // 로그인한 회사(멀티 테넌트 MT-2) — Node 쪽 jwt 콜백이 채운다. DB 판정은 lib/tenant/request-tenant.ts 가 토큰에서 직접 읽는다.
        (session.user as { tenantId?: string }).tenantId = typeof t.tenantId === "string" ? t.tenantId : undefined;
      }
      return session;
    },
    authorized({ auth: session, request }) {
      const { nextUrl } = request;
      const path = nextUrl.pathname;

      if (
        path === "/login" ||
        path.startsWith("/login/") || // 아이디/비밀번호 찾기·재설정(G-L)
        path.startsWith("/api/auth/") ||
        path.startsWith("/api/mobile/auth/") || // 모바일 로그인/refresh — 세션 없이 접근
        path === "/api/mail/track" || // 수신 확인 픽셀(G2-10) — 외부 수신자가 호출
        path.startsWith("/api/mail/large/") || // 메일 대용량 첨부 다운로드(261) — 외부 수신자, 무작위 토큰
        path === "/api/health" ||
        path === "/manifest.webmanifest" || // PWA manifest 는 설치 시 비인증 fetch
        path === "/m-app" ||
        path.startsWith("/m-app/") || // 모바일 앱 웹 데모(Expo 정적 번들) — 정적 파일만 공개, 데이터는 API 인증이 가드
        path === "/pc-notify-bridge.html" || // 데스크탑 위젯 알림 브리지(정적 파일, 2026-11-12) — 데이터는 Bearer API 가 가드
        path === "/m-demo.html" || // 폰 프레임 시연 래퍼 페이지
        path.startsWith("/m-demo-video/") || // 시연 래퍼가 재생하는 촬영 시연 영상(명함·영수증)
        path === "/privacy.html" || // 개인정보처리방침 — 스토어 심사·직원이 비인증 열람
        path === "/googlef3a19fec3271c24d.html" || // Search Console 소유권 확인 — 구글 크롤러가 비인증 접근(삭제 금지)
        path.startsWith("/_next/") ||
        path.startsWith("/static/")
      ) {
        return true;
      }

      // 모바일 네이티브 앱: Authorization: Bearer <accessToken> 요청.
      // 실제 토큰 검증은 각 API 라우트의 requireSession(Node) 이 수행한다.
      // edge 미들웨어는 토큰 존재만 확인해 통과시키고(쿠키 세션이 없어 아래서 막히지 않도록),
      // 무효/만료 토큰은 라우트가 401 로 처리한다. (page 리다이렉트 로직과 무관한 API 전용)
      const authz = request.headers.get("authorization");
      if (authz && authz.toLowerCase().startsWith("bearer ")) {
        return true;
      }

      // 세션 만료 시 API 요청은 401 JSON 으로 응답한다. false(로그인 307 리다이렉트)를 그대로 두면
      // 업로드 같은 multipart POST 가 /login 페이지로 재전송되어 "Failed to find Server Action"
      // 텍스트가 내려오고, 클라이언트 fetch 의 res.json() 이 "is not valid JSON" 으로 깨진다.
      // 401 JSON 이면 각 화면의 기존 오류 처리(alert(data.error))가 만료 안내를 그대로 보여준다.
      // 페이지 요청은 false(next-auth 기본 리다이렉트) 대신 직접 로그인 화면으로 보낸다 —
      // 기본 리다이렉트는 callbackUrl 에 nextUrl.href(ECS 뒤에서는 http://localhost:3000/…)를 넣는다(F-03, 2026-10-19 실측).
      // origin 은 프록시가 전달한 host(x-forwarded-host/proto) 기준, callbackUrl 은 같은 origin 의 경로만 넘긴다.
      const forwardedHost = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
      const forwardedProto = request.headers.get("x-forwarded-proto") ?? nextUrl.protocol.replace(":", "");
      const publicOrigin = forwardedHost ? `${forwardedProto}://${forwardedHost}` : nextUrl.origin;
      const sessionExpired = () => {
        if (path.startsWith("/api/")) {
          return NextResponse.json(
            { error: "로그인이 만료되었습니다. 페이지를 새로고침해 다시 로그인해 주세요." },
            { status: 401 }
          );
        }
        const login = new URL("/login", publicOrigin);
        login.searchParams.set("callbackUrl", path + nextUrl.search);
        return NextResponse.redirect(login);
      };
      if (!session?.user) return sessionExpired();
      const user = session.user as { status?: UserStatus; mustChangePassword?: boolean; perms?: string[] };
      if (user.status && user.status !== "active") return sessionExpired();

      // 초기 비밀번호 강제 변경: 변경 전까지 변경 화면/그 API 외 모든 경로를 변경 화면으로 보낸다.
      const onChangeFlow =
        path === "/account/change-password" || path === "/api/account/change-password";
      if (user.mustChangePassword && !onChangeFlow) {
        return NextResponse.redirect(new URL("/account/change-password", nextUrl));
      }

      // 모바일 UA 가 루트로 진입하면 모바일 전용 화면(/m)으로.
      // "데스크톱 버전으로 보기"가 심는 mcm-prefer-desktop 쿠키가 있으면 미적용.
      if (path === "/") {
        const ua = request.headers.get("user-agent") ?? "";
        const preferDesktop = request.cookies.get("mcm-prefer-desktop")?.value === "1";
        if (/iPhone|iPod|Android.*Mobile/i.test(ua) && !preferDesktop) {
          return NextResponse.redirect(new URL("/m", nextUrl));
        }
      }

      // ⚠ 미들웨어는 edge runtime 이라 DB(권한 템플릿)를 조회할 수 없다.
      //   로그인 시 JWT 에 실은 권한 요약(perms, lib/auth/perms.ts)으로 1차 차단만 하고,
      //   실제 권한 판정은 각 API 라우트의 requirePermission 이 한다(role 일원화 WP5, 2026-10-19).
      //   perms 가 없는 토큰(배포 전 발급)은 1차 차단을 건너뛰고 라우트·화면 판정에 맡긴다 —
      //   전 직원 일제 차단을 피하기 위한 유예. config.ts 가 다음 Node 요청에서 채운다.
      const perms = Array.isArray(user.perms) ? user.perms : null;
      // 회사가 끈 기능(384)의 화면·API — 권한과 무관하게 막는다(관리 영역 판정보다 먼저).
      const offFeature = perms ? featureOfPath(path) : null;
      if (offFeature && featuresOffOf(perms).includes(offFeature)) {
        if (path.startsWith("/api/")) {
          return NextResponse.json({ error: "이 회사에서 사용하지 않는 기능입니다." }, { status: 403 });
        }
        const url = new URL("/forbidden", nextUrl);
        url.searchParams.set("from", path);
        url.searchParams.set("feature", offFeature);
        return NextResponse.rewrite(url);
      }
      if (perms) {
        // 직원 증명사진 조회는 아바타로 전 화면에서 쓰여 관리 키 없이도 열어야 한다(라우트가 인증만 확인).
        //   업로드(POST)는 그대로 관리 영역 차단 + 라우트의 staffing.edit 판정을 받는다.
        if (request.method === "GET" && /^\/api\/admin\/employees\/[^/]+\/photo$/.test(path)) {
          return true;
        }
        if (path.startsWith("/api/admin")) {
          return hasAnyPerm(perms, ADMIN_AREA_KEYS)
            ? true
            : NextResponse.json({ error: "이 작업을 수행할 권한이 없습니다." }, { status: 403 });
        }
        if (!path.startsWith("/api/")) {
          // 메뉴 권한키 표(config/menu-permissions.ts)와 같은 기준 — 메뉴에 없는 화면은 URL 로도 열리지 않는다.
          const required = requiredPermissionsForPath(path);
          if (required && !hasAnyPerm(perms, required)) {
            const url = new URL("/forbidden", nextUrl);
            url.searchParams.set("from", path);
            url.searchParams.set("keys", required.join(","));
            return NextResponse.rewrite(url);
          }
        }
      }

      return true;
    },
  },
};
