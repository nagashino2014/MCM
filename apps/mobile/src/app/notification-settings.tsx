import { useCallback, useEffect, useState } from 'react';
import { Platform, Switch, Text, View } from 'react-native';

import { Button, EmptyState, ListRow, Screen, SectionTitle, SkeletonList, useToast } from '@/components/ui';
import { apiJson } from '@/lib/api';
import { IS_IN_WIDGET } from '@/lib/platform';
import { registerForPush, type PushRegisterStage } from '@/lib/push';
import { postToShell, shellSupports } from '@/lib/use-widget-bridge';
import { useTheme } from '@/theme/useTheme';

interface PrefEvent {
  key: string;
  label: string;
  description: string;
  enabled: boolean;
}
interface Prefs {
  events: PrefEvent[];
  quiet: { enabled: boolean; from: string; to: string };
  deviceCount: number;
}

const STAGE_LABEL: Record<PushRegisterStage, string> = {
  permission: '권한 확인',
  channel: '알림 채널',
  token: '기기 토큰 발급',
  server: '서버 등록',
};

// 알림 설정 — 이벤트별 수신 토글 + 방해금지. 서버 /api/mobile/push/prefs 와 1:1.
export default function NotificationsScreen() {
  const { c } = useTheme();
  const toast = useToast();
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const [loading, setLoading] = useState(true);
  const [enabling, setEnabling] = useState(false);

  const load = useCallback(async () => {
    try {
      setPrefs(await apiJson<Prefs>('/api/mobile/push/prefs'));
    } catch (e) {
      toast.show((e as Error).message, 'error');
    } finally {
      setLoading(false);
    }
    // toast 는 매 렌더 새 객체 — 의존성에서 제외
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // PC 위젯 시험 알림(셸 1.6.1~) — 셸이 hello 의 caps 로 'test-toast' 를 밝히면 버튼을 보이고, 결과를 회신받아 토스트로 알린다.
  const [testCap, setTestCap] = useState(() => shellSupports('test-toast'));
  const [testing, setTesting] = useState(false);
  useEffect(() => {
    if (!IS_IN_WIDGET) return;
    const onMessage = (e: MessageEvent) => {
      if (e.source !== window.parent || !e.data) return;
      const d = e.data as { type?: string; caps?: unknown; ok?: boolean; error?: string };
      if (d.type === 'mcm:widget-hello') {
        setTestCap(Array.isArray(d.caps) && d.caps.includes('test-toast'));
      } else if (d.type === 'mcm:test-toast-result') {
        setTesting(false);
        if (d.ok) toast.show('시험 알림을 보냈습니다. 화면 오른쪽 아래를 확인해 주세요.', 'success');
        else toast.show(`시험 알림을 띄우지 못했습니다: ${d.error || '알 수 없는 오류'}`, 'error');
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
    // toast 는 매 렌더 새 객체 — 의존성에서 제외
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const sendTestToast = () => {
    if (!postToShell({ type: 'mcm:test-toast' })) {
      toast.show('위젯과 연결되지 않았습니다. 위젯을 다시 열어 주세요.', 'error');
      return;
    }
    setTesting(true);
    // 셸이 회신하지 못하는 경우(오류로 멈춤 등)에도 버튼이 계속 돌지 않게 한다.
    setTimeout(() => setTesting(false), 8000);
  };

  /** 낙관적 갱신 후 저장(실패하면 서버 응답으로 되돌린다). */
  const save = async (next: Prefs, body: Record<string, unknown>) => {
    setPrefs(next);
    try {
      setPrefs(
        await apiJson<Prefs>('/api/mobile/push/prefs', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
      );
    } catch (e) {
      toast.show((e as Error).message, 'error');
      void load();
    }
  };

  const toggleEvent = (key: string, enabled: boolean) => {
    if (!prefs) return;
    void save(
      { ...prefs, events: prefs.events.map((e) => (e.key === key ? { ...e, enabled } : e)) },
      { events: [{ key, enabled }] }
    );
  };

  const toggleQuiet = (enabled: boolean) => {
    if (!prefs) return;
    void save({ ...prefs, quiet: { ...prefs.quiet, enabled } }, { quiet: { ...prefs.quiet, enabled } });
  };

  const enableDevice = async () => {
    setEnabling(true);
    const r = await registerForPush(true);
    setEnabling(false);
    if (r.ok) {
      toast.show('이 기기에서 알림을 받습니다.', 'success');
      void load();
    } else if (r.reason === 'denied') {
      toast.show('기기 설정 > 알림에서 MCM 알림을 허용해 주세요.', 'error');
    } else if (r.reason === 'unsupported') {
      toast.show('실제 기기에서만 푸시를 받을 수 있습니다.', 'error');
    } else {
      // 어느 단계에서 실패했는지 그대로 보여 준다(문의 시 화면만으로 원인 구분).
      toast.show(`알림 등록에 실패했습니다(${STAGE_LABEL[r.stage]}): ${r.message}`, 'error');
    }
  };

  if (loading) {
    return (
      <Screen>
        <SkeletonList count={4} />
      </Screen>
    );
  }
  if (!prefs) {
    return (
      <Screen>
        <EmptyState icon="notifications-off-outline" title="설정을 불러오지 못했습니다" />
      </Screen>
    );
  }

  /** 이벤트별 수신 스위치 + 방해금지 — 휴대폰 푸시 설정이라 웹에서도 같은 내용을 제목만 바꿔 보여 준다. */
  const renderPrefs = (eventsTitle: string) => (
    <>
      <SectionTitle>{eventsTitle}</SectionTitle>
      {prefs.events.map((e) => (
        <ListRow
          key={e.key}
          title={e.label}
          subtitle={e.description}
          right={
            <Switch
              value={e.enabled}
              onValueChange={(v) => toggleEvent(e.key, v)}
              trackColor={{ true: c.primary, false: c.border }}
            />
          }
        />
      ))}

      <SectionTitle>방해금지</SectionTitle>
      <ListRow
        icon="moon-outline"
        title="야간 알림 끄기"
        subtitle={`${prefs.quiet.from} ~ ${prefs.quiet.to} 사이에는 보내지 않습니다`}
        right={
          <Switch
            value={prefs.quiet.enabled}
            onValueChange={toggleQuiet}
            trackColor={{ true: c.primary, false: c.border }}
          />
        }
      />

      <Text className="px-4 py-6 text-[11px] leading-4 text-cd-faint">
        긴급 결재도 방해금지 시간에는 발송되지 않습니다. 중요한 알림을 놓치지 않으려면 해제해 두세요.
      </Text>
    </>
  );

  // 웹(PC 위젯·브라우저)은 휴대폰 푸시를 등록할 수 없다 — [켜기] 대신 PC 알림 위치와 휴대폰 상태만 안내한다(2026-12-01).
  // 위젯에서 [켜기]를 누르면 Tauri 알림 플러그인이 권한 요청을 가로채 ACL 로 거부했다.
  if (Platform.OS === 'web') {
    return (
      <Screen scroll padded={false}>
        <View className="gap-2 p-4">
          <View className="flex-row items-center gap-2 rounded-card border border-cd-border bg-cd-card p-4">
            <View className="flex-1 gap-1">
              <Text className="text-[15px] font-bold text-cd-text">
                {IS_IN_WIDGET ? 'PC 알림은 Windows 설정에서 켜고 끕니다' : '이 화면에서는 알림을 켤 수 없습니다'}
              </Text>
              <Text className="text-[12px] text-cd-faint">
                {IS_IN_WIDGET
                  ? 'Windows 설정 > 시스템 > 알림 > MCM'
                  : '휴대폰 앱이나 PC 위젯에서 알림을 받습니다'}
              </Text>
              {IS_IN_WIDGET && !testCap ? (
                <Text className="text-[12px] text-cd-faint">
                  설정 목록에 MCM 이 없으면 웹 홈 오른쪽 위 ‘PC 앱 설치’에서 최신 위젯을 다시 설치해 주세요.
                </Text>
              ) : null}
            </View>
            {IS_IN_WIDGET && testCap ? (
              <Button label="시험 알림 보내기" size="sm" variant="soft" onPress={sendTestToast} loading={testing} />
            ) : null}
          </View>
          <View className="gap-1 rounded-card border border-cd-border bg-cd-card p-4">
            <Text className="text-[15px] font-bold text-cd-text">
              {prefs.deviceCount > 0 ? '휴대폰 알림 받는 중' : '휴대폰 알림이 꺼져 있습니다'}
            </Text>
            <Text className="text-[12px] text-cd-faint">
              {prefs.deviceCount > 0
                ? `등록된 휴대폰 ${prefs.deviceCount}대`
                : '휴대폰 앱의 알림 설정에서 켜 주세요'}
            </Text>
          </View>
        </View>
        {renderPrefs('휴대폰으로 받을 알림')}
      </Screen>
    );
  }

  return (
    <Screen scroll padded={false}>
      <View className="gap-2 p-4">
        <View className="flex-row items-center gap-2 rounded-card border border-cd-border bg-cd-card p-4">
          <View className="flex-1">
            <Text className="text-[15px] font-bold text-cd-text">
              {prefs.deviceCount > 0 ? '알림 받는 중' : '알림이 꺼져 있습니다'}
            </Text>
            <Text className="text-[12px] text-cd-faint">
              {prefs.deviceCount > 0
                ? `등록된 기기 ${prefs.deviceCount}대`
                : '이 기기에서 알림을 받으려면 켜 주세요'}
            </Text>
          </View>
          {prefs.deviceCount > 0 ? null : (
            <Button label="켜기" size="sm" onPress={enableDevice} loading={enabling} />
          )}
        </View>
      </View>
      {renderPrefs('받을 알림')}
    </Screen>
  );
}
