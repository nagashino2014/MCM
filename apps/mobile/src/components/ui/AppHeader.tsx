import { useEffect, type ReactNode } from "react";
import { BackHandler, Platform, Pressable, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { usePathname, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { backFallbackFor } from "@/lib/back-fallback";
import { useTheme } from "@/theme/useTheme";

/**
 * 화면 상단 헤더 — **홈·전체 메뉴를 뺀 모든 화면이 같은 모양**(2026-11-04 사용자 결정, 명함 촬영 화면의 형식으로 통일).
 * 카드 면 + 아래 hairline, 왼쪽 뒤로가기(남색 셰브론 24, 40×40), 제목 16/600, 부제 12 ink-muted, 오른쪽 슬롯.
 *
 * 상단 안전영역(상태 바 뒤)도 **흰색**으로 채운다(11-04 사용자 결정 — 화면마다 회색/흰색이 섞여 보였다):
 *  - `safe="extend"`(기본): SafeAreaView(edges top) 안에서 쓰일 때 — 음수 마진으로 안전영역까지 올라가 흰색으로 덮는다.
 *  - `safe="pad"`: 안전영역을 아직 아무도 처리하지 않은 곳(네비게이터 헤더·edges 없는 루트) — 위 패딩으로 채운다.
 *  - `safe="none"`: 안전영역과 무관한 곳.
 *
 * 뒤로가기(`onBack` 없음): 돌아갈 화면이 있으면 router.back(), **없으면 그 기능의 목록으로**(lib/back-fallback).
 * 알림으로 상세를 바로 연 경우(콜드 스타트 푸시·PC 위젯 알림 클릭) 스택에 그 화면뿐이라 back 이 아무 일도 안 하던 문제(2026-12-05).
 * 안드로이드 하드웨어 뒤로가기도 같은 경우에만 가로채 같은 곳으로 보낸다(기록이 있으면 기본 동작).
 */
export function AppHeader({
  title,
  subtitle,
  back,
  onBack,
  right,
  safe = "extend",
}: {
  title: string;
  subtitle?: string;
  back?: boolean;
  onBack?: () => void;
  right?: ReactNode;
  safe?: "extend" | "pad" | "none";
}) {
  const { c } = useTheme();
  const router = useRouter();
  const pathname = usePathname();
  const insets = useSafeAreaInsets();
  const top = safe === "none" ? 0 : insets.top;

  const ownBack = !!back && !onBack;
  const goBack = () => {
    if (onBack) return onBack();
    if (router.canGoBack()) router.back();
    else router.replace(backFallbackFor(pathname));
  };

  // 하드웨어 뒤로가기 — 돌아갈 기록이 없을 때만 가로챈다(있으면 false 를 돌려 기본 동작에 맡긴다).
  useEffect(() => {
    if (!ownBack || Platform.OS !== "android") return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (router.canGoBack()) return false;
      router.replace(backFallbackFor(pathname));
      return true;
    });
    return () => sub.remove();
  }, [ownBack, router, pathname]);
  return (
    <View
      style={{ paddingTop: top + 8, marginTop: safe === "extend" ? -top : 0 }}
      className="flex-row items-center gap-1 border-b border-cd-border bg-cd-card px-2 pb-2">
      {back ? (
        <Pressable
          onPress={goBack}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel="뒤로"
          className="h-10 w-10 items-center justify-center rounded-lg active:bg-cd-surface">
          <Ionicons name="chevron-back" size={24} color={c.primary} />
        </Pressable>
      ) : (
        <View className="w-2" />
      )}
      <View className="flex-1" style={{ minWidth: 0 }}>
        <Text numberOfLines={1} className="text-[16px] font-semibold text-cd-text">
          {title}
        </Text>
        {subtitle ? (
          <Text numberOfLines={1} className="text-[12px] text-cd-muted">
            {subtitle}
          </Text>
        ) : null}
      </View>
      {right ? <View className="flex-row items-center gap-1 pr-1">{right}</View> : null}
    </View>
  );
}

/** react-navigation(native-stack·bottom-tabs)의 `header` 옵션에 넘기는 것 중 쓰는 것만 — 타입 패키지를 직접 의존하지 않는다. */
export interface NavHeaderProps {
  navigation: { canGoBack: () => boolean; goBack: () => void };
  route: { name: string };
  options: {
    title?: string;
    headerTitle?: string | ((p: unknown) => ReactNode);
    headerRight?: (p: { tintColor?: string; canGoBack: boolean }) => ReactNode;
  };
  /** native-stack 이 넘기는 이전 화면 정보 — 있으면 뒤로가기를 보인다. */
  back?: unknown;
  /** 루트 스택의 상세 화면 — 돌아갈 화면이 없어도 뒤로가기를 보이고 그 기능의 목록으로 보낸다(2026-12-05). 탭 화면은 쓰지 않는다. */
  alwaysBack?: boolean;
}

/** 네비게이터가 그리는 헤더(`_layout` 의 `header` 옵션) — 안전영역을 스스로 채우는 AppHeader. */
export function NavHeader({ navigation, route, options, back, alwaysBack }: NavHeaderProps) {
  const { c } = useTheme();
  const title = typeof options.headerTitle === "string" ? options.headerTitle : options.title ?? route.name;
  const canBack = !!back || navigation.canGoBack();
  return (
    <AppHeader
      safe="pad"
      title={title}
      back={canBack || !!alwaysBack}
      // 기록이 없으면 onBack 을 비워 AppHeader 의 대체 동작(그 기능의 목록)을 쓴다.
      onBack={canBack ? () => navigation.goBack() : undefined}
      right={options.headerRight ? options.headerRight({ tintColor: c.text, canGoBack: canBack }) : undefined}
    />
  );
}
