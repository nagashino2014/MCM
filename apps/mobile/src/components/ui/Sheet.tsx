import { type ReactNode } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ThemeVarsScope } from "@/theme/ThemeProvider";
import { useTheme } from "@/theme/useTheme";

import { IconButton } from "./Button";

/**
 * 바텀 시트 — RN Modal 기반(의존성 0). 확인·선택·짧은 입력에 쓴다.
 * 불투명 카드 면(글라스 없음) + 위 모서리 반경 10, 제목 16/600, 뒤는 overlay 막. 스크림 탭으로 닫히며, 키보드가 올라오면 시트가 밀려 올라간다.
 */
export function Sheet({
  visible,
  onClose,
  title,
  children,
  footer,
  fillHeight,
}: {
  visible: boolean;
  onClose: () => void;
  title?: string;
  children: ReactNode;
  footer?: ReactNode;
  /**
   * 시트 높이를 화면 대비 비율로 **고정**한다(예: 0.7). 내용이 짧아도 같은 높이가 되고,
   * 본문이 남은 공간을 채우므로(내부 스크롤) footer 버튼이 절대 잘리지 않는다.
   * ⚠ 생략하면 기존처럼 내용 크기 + 최대 85% 다.
   */
  fillHeight?: number;
}) {
  const { c } = useTheme();
  // 상한을 % 가 아니라 px 로 잡는다 — 부모(KeyboardAvoidingView)가 높이 auto 라
  // 퍼센트 maxHeight 는 기기·상황에 따라 해석되지 않아 내용이 시트 밖으로 새어나갔다(09-11 실측 제보).
  const { height: winH } = useWindowDimensions();
  const maxH = Math.round(winH * 0.85);
  const fixedH = fillHeight ? Math.round(winH * fillHeight) : undefined;
  // 아래 여백 = 기기 하단 안전 영역(안드로이드 내비게이션 바·iOS 홈 표시줄) + 12, 최소 24 — ActionBar 와 같은 규칙.
  // 안드로이드 Modal 은 edge-to-edge 로 그려져 고정 24 만 두면 footer 버튼이 내비게이션 바에 가려졌다(2026-12-15 직원 요청, 영수증 상세).
  const insets = useSafeAreaInsets();
  const padBottom = Math.max(24, insets.bottom + 12);
  // 안드로이드도 키보드만큼 띄운다 — edge-to-edge 에서는 창이 키보드만큼 줄지 않아 behavior 를 비워 두면
  // 키보드가 시트 아래쪽 입력란(메모 등)을 덮었다(2026-12-15 직원 요청, 대화방·메일 작성 11-27 수정과 같은 원인).
  // 안드로이드는 시트를 통째로 밀어 올리지 않고 줄인다(shrink) — 제목·버튼이 화면 위로 밀려 나가지 않고,
  // 본문 ScrollView 가 줄어들면 포커스된 입력란이 보이도록 안드로이드 ScrollView 가 스스로 스크롤한다.
  // iOS 는 기존 동작(통째로 밀어 올림) 그대로, 웹(위젯·PWA)은 브라우저가 처리하므로 끈다.
  const android = Platform.OS === "android";
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      {/* Modal 은 별도 뷰 계층이라 루트의 토큰 주입이 닿지 않을 수 있다 → 여기서 다시 주입. */}
      <ThemeVarsScope>
        {/* 딤은 뒤 화면이 겹쳐 보이지 않게 진하게(사용자 피드백 2026-08-09 — 40% 는 뒤 메뉴가 비쳐 불편). */}
        <View className="flex-1 justify-end" style={{ backgroundColor: c.overlay }}>
          <Pressable className="flex-1" onPress={onClose} accessibilityLabel="닫기" />
          <KeyboardAvoidingView
            behavior={Platform.OS === "web" ? undefined : "padding"}
            style={android ? { flexShrink: 1 } : undefined}>
            {/* 본체 배경은 hex 로 명시 — 토큰 변수 미해석 상황에서도 반투명해지지 않게 방어. */}
            <View
              className="rounded-t-lg border-t"
              style={{
                backgroundColor: c.card,
                borderColor: c.cardBorder,
                maxHeight: maxH,
                height: fixedH,
                paddingBottom: padBottom,
                flexShrink: android ? 1 : undefined,
              }}>
              <View className="flex-row items-center gap-2 border-b border-cd-border py-2 pl-4 pr-1">
                <Text className="flex-1 text-[16px] font-semibold text-cd-text">{title ?? ""}</Text>
                <IconButton icon="close" onPress={onClose} />
              </View>
              {/* ⚠ shrink 필수 — RN flexShrink 기본 0 이라, 내용이 max-h 를 넘으면 줄어들지 않고
                  시트 밖으로 그려져 하단이 잘린다(휴가 종류 목록 실측 2026-08-10). shrink 를 주면
                  내부 ScrollView 가 남은 높이 안에서 스크롤한다. */}
              {/* overflow-hidden — 내용이 max-h 를 넘어도 footer 와 겹치지 않게 잘라낸다(넘치는 시트는
                  자체 ScrollView 로 감싼다 — 영업 일정 등록 겹침 실측 2026-08-20). */}
              {/* fillHeight 를 쓰면 본문이 남은 공간을 그대로 채운다(flex-1) — 내용이 길어도
                  footer 를 밀어내지 못하므로 버튼이 잘리지 않는다. */}
              <View className={`overflow-hidden px-4 py-4 ${fixedH ? "flex-1" : "shrink"}`}>{children}</View>
              {footer ? (
                <View className="flex-row gap-2 border-t border-cd-border px-4 pt-3">{footer}</View>
              ) : null}
            </View>
          </KeyboardAvoidingView>
        </View>
      </ThemeVarsScope>
    </Modal>
  );
}
