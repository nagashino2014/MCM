import { ShellBackground } from '@/theme/ShellBackground';
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';

import { Button, Input, SegmentedTabs } from '@/components/ui';
import { getAutoLogin, getLastIdentifier, useAuth } from '@/lib/auth-context';
import { useLoginTenants } from '@/lib/login-tenants';
import { IS_WEB_RAIL } from '@/lib/platform';
import { useTheme } from '@/theme/useTheme';
import { ChangePasswordSheet } from '@/components/account/ChangePasswordSheet';

// 데스크탑 위젯·PC 웹에서 양식이 창 폭만큼 늘어나지 않게 휴대폰(390 − 좌우 여백 48) 폭으로 가운데에 둔다(2026-11-06 사용자 요청).
const WEB_FORM_STYLE = IS_WEB_RAIL ? ({ width: '100%', maxWidth: 342, alignSelf: 'center' } as const) : undefined;

// 로그인 화면 — 사번/아이디 + 비밀번호. 성공 시 루트 게이트가 (tabs)로 이동시킨다.
// 회사 선택(멀티 테넌트 MT-5): 로그인 목록 회사가 둘 이상이면 맨 위에 회사 탭 — 하나면 숨김.
export default function LoginScreen() {
  const { login } = useAuth();
  const { c } = useTheme();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 자동 로그인(기본 ON) — OFF 면 앱을 다시 켤 때 저장된 토큰을 버리고 이 화면으로 온다. */
  const [autoLogin, setAuto] = useState(true);
  const [pwOpen, setPwOpen] = useState(false);
  const tenant = useLoginTenants();

  // 지난 로그인 아이디·자동 로그인 설정 복원(비밀번호는 저장하지 않는다).
  useEffect(() => {
    void getLastIdentifier().then((v) => v && setIdentifier(v));
    void getAutoLogin().then(setAuto);
  }, []);

  const onSubmit = async () => {
    if (!identifier.trim() || !password) {
      setError('아이디와 비밀번호를 입력하세요.');
      return;
    }
    setLoading(true);
    setError(null);
    const r = await login(identifier.trim(), password, { autoLogin, tenantId: tenant.tenantId || undefined });
    setLoading(false);
    if (!r.ok) setError(r.error ?? '로그인에 실패했습니다.');
  };

  return (
    <SafeAreaView className="flex-1 bg-transparent">
      <ShellBackground />
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        className="flex-1 justify-center px-6">
        <View className="mb-10 items-center">
          <View style={{ backgroundColor: c.primaryFill, borderColor: c.primaryFillEdge, borderWidth: 1 }} className="mb-3 h-14 w-14 items-center justify-center rounded-lg">
            <Text className="text-[22px] font-semibold text-white">M</Text>
          </View>
          <Text className="text-[24px] font-semibold tracking-tight text-cd-text">MCM</Text>
          <Text className="mt-1 text-[14px] text-cd-muted">한국환경안전연구원 그룹웨어</Text>
        </View>

        <View className="gap-3" style={WEB_FORM_STYLE}>
          {tenant.visible ? (
            <View className="gap-1.5">
              <Text className="text-[13px] font-semibold text-cd-text">회사</Text>
              <SegmentedTabs
                items={tenant.tenants.map((t) => ({ key: t.tenantId, label: t.name || t.tenantId }))}
                value={tenant.tenantId}
                onChange={tenant.setTenantId}
                flat
                bare
              />
            </View>
          ) : null}
          <Input
            placeholder="사번 또는 아이디"
            autoCapitalize="none"
            autoCorrect={false}
            value={identifier}
            onChangeText={setIdentifier}
            editable={!loading}
          />
          <Input
            placeholder="비밀번호"
            secureTextEntry
            value={password}
            onChangeText={setPassword}
            onSubmitEditing={onSubmit}
            editable={!loading}
          />
          {error ? <Text className="text-[13px] text-cd-error">{error}</Text> : null}

          <View className="flex-row items-center justify-between pt-0.5">
            <Pressable
              onPress={() => setAuto((v) => !v)}
              hitSlop={6}
              className="flex-row items-center gap-2 active:opacity-70">
              <Ionicons
                name={autoLogin ? 'checkbox' : 'square-outline'}
                size={20}
                color={autoLogin ? c.primary : c.faint}
              />
              <Text className="text-[14px] text-cd-text">자동 로그인</Text>
            </Pressable>
            <Pressable onPress={() => setPwOpen(true)} hitSlop={6} accessibilityRole="button" className="active:opacity-70">
              <Text className="text-[13px] font-medium text-cd-primary">비밀번호 변경</Text>
            </Pressable>
          </View>

          <View className="mt-2">
            <Button label="로그인" onPress={onSubmit} loading={loading} full />
          </View>
        </View>
      </KeyboardAvoidingView>

      {/* 로그인 전에도 바꿀 수 있게 아이디·현재 비밀번호를 함께 받는다(로그인 후 변경). */}
      <ChangePasswordSheet
        visible={pwOpen}
        preLogin
        defaultIdentifier={identifier}
        tenantId={tenant.tenantId || undefined}
        onClose={() => setPwOpen(false)}
      />
    </SafeAreaView>
  );
}
