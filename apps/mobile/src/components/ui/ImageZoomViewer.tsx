import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  Text,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { Image, type ImageSource } from 'expo-image';

/** 배율 한계 — 1 이 화면 맞춤이다. */
const MAX_SCALE = 5;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * 그림 한 장 크게 보기(2026-12-15 사용자 요청, 영수증 상세) — 누르면 닫힌다.
 * 두 손가락으로 벌리면 더 키우고, 키운 상태에서는 한 손가락으로 끌어 옮긴다.
 * 새 네이티브 모듈 없이 RN 기본 PanResponder·Animated 만 쓴다 — OTA 로 반영할 수 있게(ChatImageViewer 와 같은 방식).
 */
export function ImageZoomViewer({
  visible,
  source,
  onClose,
}: {
  visible: boolean;
  source: ImageSource | null;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const [stage, setStage] = useState({ w: 0, h: 0 });
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);

  // ── 변환 상태: Animated 값 + 현재값 ref(제스처가 리렌더 없이 읽는다) ──
  const scale = useRef(new Animated.Value(1)).current;
  const tx = useRef(new Animated.Value(0)).current;
  const ty = useRef(new Animated.Value(0)).current;
  const t = useRef({ s: 1, x: 0, y: 0 });
  const nativeDriver = Platform.OS !== 'web';

  const setT = useCallback(
    (s: number, x: number, y: number, animated = false) => {
      const ns = clamp(s, 1, MAX_SCALE);
      // 그림은 무대 크기에 맞춰(contain) 그려지므로, 무대 기준으로 넘친 만큼만 끌 수 있다.
      const mx = (stage.w * (ns - 1)) / 2;
      const my = (stage.h * (ns - 1)) / 2;
      const nx = clamp(x, -mx, mx);
      const ny = clamp(y, -my, my);
      t.current = { s: ns, x: nx, y: ny };
      if (animated) {
        Animated.parallel([
          Animated.timing(scale, { toValue: ns, duration: 150, useNativeDriver: nativeDriver }),
          Animated.timing(tx, { toValue: nx, duration: 150, useNativeDriver: nativeDriver }),
          Animated.timing(ty, { toValue: ny, duration: 150, useNativeDriver: nativeDriver }),
        ]).start();
      } else {
        scale.setValue(ns);
        tx.setValue(nx);
        ty.setValue(ny);
      }
    },
    [stage, scale, tx, ty, nativeDriver]
  );

  // 열 때마다 화면 맞춤으로 시작한다.
  useEffect(() => {
    if (!visible) return;
    setLoaded(false);
    setFailed(false);
    setT(1, 0, 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, source?.uri]);

  // ── 무대 위치(화면 좌표) — 두 손가락 기준점 계산용 ──
  const stageRef = useRef<View>(null);
  const box = useRef({ x: 0, y: 0, w: 0, h: 0 });
  const onStageLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    setStage({ w: width, h: height });
    stageRef.current?.measureInWindow((x, y, w, h) => {
      box.current = { x, y, w, h };
    });
  };

  // PanResponder 는 한 번만 만들므로, 최신 함수는 ref 로 읽는다.
  const live = useRef({ setT, onClose });
  live.current = { setT, onClose };
  const g = useRef({ pinch: false, startDist: 0, startS: 1, startX: 0, startY: 0, cx: 0, cy: 0, baseX: 0, baseY: 0, moved: false, t0: 0 });

  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: () => {
        g.current.pinch = false;
        g.current.moved = false;
        g.current.t0 = Date.now();
        g.current.baseX = t.current.x;
        g.current.baseY = t.current.y;
      },
      onPanResponderMove: (e, gs) => {
        const L = live.current;
        const touches = e.nativeEvent.touches;
        if (touches && touches.length >= 2) {
          const [a, b] = touches;
          const dist = Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY) || 1;
          // 두 손가락 가운데 — 무대 가운데 기준 좌표
          const cx = (a.pageX + b.pageX) / 2 - (box.current.x + box.current.w / 2);
          const cy = (a.pageY + b.pageY) / 2 - (box.current.y + box.current.h / 2);
          if (!g.current.pinch) {
            g.current.pinch = true;
            g.current.startDist = dist;
            g.current.startS = t.current.s;
            g.current.startX = t.current.x;
            g.current.startY = t.current.y;
            g.current.cx = cx;
            g.current.cy = cy;
          }
          g.current.moved = true;
          // 처음 잡은 지점이 손가락 가운데를 따라가도록 — 벌리면서 옮기기까지 함께 처리한다.
          const ns = clamp((g.current.startS * dist) / g.current.startDist, 1, MAX_SCALE);
          const k = ns / g.current.startS;
          L.setT(ns, cx - (g.current.cx - g.current.startX) * k, cy - (g.current.cy - g.current.startY) * k);
          return;
        }
        if (g.current.pinch) {
          // 두 손가락에서 한 손가락으로 — 끌기 기준을 지금 위치로 다시 잡는다(튀지 않게).
          g.current.pinch = false;
          g.current.baseX = t.current.x - gs.dx;
          g.current.baseY = t.current.y - gs.dy;
        }
        if (Math.abs(gs.dx) > 6 || Math.abs(gs.dy) > 6) g.current.moved = true;
        if (t.current.s > 1.01) L.setT(t.current.s, g.current.baseX + gs.dx, g.current.baseY + gs.dy);
      },
      onPanResponderRelease: () => {
        // 움직이지 않은 짧은 터치 = 누르기 → 닫는다(원래 화면으로 돌아감).
        if (!g.current.moved && Date.now() - g.current.t0 < 400) live.current.onClose();
      },
      onPanResponderTerminationRequest: () => false,
    })
  ).current;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View style={{ flex: 1, backgroundColor: 'rgba(12,14,20,0.96)' }}>
        {/* 무대 — 누르면 닫기, 두 손가락 확대, 확대 중 끌기 */}
        <View
          ref={stageRef}
          onLayout={onStageLayout}
          className="flex-1 items-center justify-center overflow-hidden"
          {...pan.panHandlers}
          // 웹: 끌 때 글자 선택·그림 끌어내기가 일어나지 않게.
          style={Platform.OS === 'web' ? ({ cursor: 'zoom-out', userSelect: 'none', touchAction: 'none' } as object) : undefined}>
          {failed ? (
            <Text style={{ color: 'rgba(255,255,255,0.7)', fontSize: 14 }}>그림을 불러오지 못했습니다.</Text>
          ) : (
            <Animated.View
              pointerEvents="none"
              style={{
                width: stage.w,
                height: stage.h,
                transform: [{ translateX: tx }, { translateY: ty }, { scale }],
              }}>
              <Image
                source={source}
                style={{ width: '100%', height: '100%' }}
                contentFit="contain"
                onLoad={() => setLoaded(true)}
                onError={() => setFailed(true)}
              />
            </Animated.View>
          )}
          {!loaded && !failed ? (
            <View pointerEvents="none" style={{ position: 'absolute' }}>
              <ActivityIndicator color="#fff" />
            </View>
          ) : null}
        </View>

        {/* 닫기 — 누르기만으로도 닫히지만, 찾기 쉬운 버튼을 함께 둔다. */}
        <Pressable
          onPress={onClose}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="닫기"
          style={({ pressed }) => ({
            position: 'absolute',
            top: Math.max(insets.top, 10) + 6,
            right: 12,
            width: 40,
            height: 40,
            borderRadius: 10,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: pressed ? 'rgba(255,255,255,0.24)' : 'rgba(0,0,0,0.42)',
          })}>
          <Ionicons name="close" size={24} color="#fff" />
        </Pressable>
        <View
          pointerEvents="none"
          style={{ position: 'absolute', left: 0, right: 0, bottom: Math.max(insets.bottom, 10) + 10, alignItems: 'center' }}>
          {/* 흰 영수증 위에서도 읽히게 어두운 바탕을 깐다. */}
          <View style={{ borderRadius: 10, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: 'rgba(0,0,0,0.55)' }}>
            <Text style={{ color: 'rgba(255,255,255,0.85)', fontSize: 12 }}>
              {Platform.OS === 'web' ? '누르면 닫힙니다' : '누르면 닫힙니다 · 두 손가락으로 벌려 확대'}
            </Text>
          </View>
        </View>
      </View>
    </Modal>
  );
}
