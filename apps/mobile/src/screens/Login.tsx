import React, { useEffect, useRef, useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, Switch, View } from "react-native";
import { canUseQuickLogin, hasQuickLogin, readQuickLogin, saveQuickLogin } from "../lib/quickLogin";
import { useApp } from "../state/app";
import { radius, space, usePalette } from "../theme";
import { Button, Field, Header, Icon, Screen } from "../ui/kit";
import { T } from "../ui/text";

export function Login() {
  const { login, email: saved, server, counts, sessionExpired, cancelLinking, linking, disconnect } = useApp();
  const c = usePalette();
  const [email, setEmail] = useState(saved ?? "");
  const [password, setPassword] = useState("");
  const [mfa, setMfa] = useState("");
  const [needMfa, setNeedMfa] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [canFinger, setCanFinger] = useState(false);
  const [hasFinger, setHasFinger] = useState(false);
  const [remember, setRemember] = useState(true);
  const tried = useRef(false);
  const waiting = counts.pending + counts.syncing + counts.failed;

  async function attempt(mail: string, pass: string) {
    setBusy(true); setErr(null);
    const r = await login(mail, pass, mfa);
    setBusy(false);
    if (r === "MFA_REQUIRED") { setNeedMfa(true); setErr("Enter the 6-digit code from your authenticator app."); return; }
    if (r) { setErr(r); return; }
    // Signed in. Keep the login behind the fingerprint if the person wants it (and the phone has one).
    if (canFinger && remember) await saveQuickLogin(mail.trim(), pass);
  }

  async function go() {
    if (!email.trim() || !password) { setErr("Enter your email and password."); return; }
    await attempt(email, password);
  }

  async function withFingerprint() {
    const saved = await readQuickLogin();
    if (!saved) { setErr("Fingerprint sign-in didn't work. Type your password instead."); return; }
    setEmail(saved.email); setPassword(saved.password);
    await attempt(saved.email, saved.password);
  }

  useEffect(() => {
    void (async () => {
      setCanFinger(await canUseQuickLogin());
      const saved = await hasQuickLogin();
      setHasFinger(saved);
      // An ended session offers the fingerprint straight away, once.
      if (saved && !tried.current) { tried.current = true; void withFingerprint(); }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Screen>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
          <Header title="Sign in" onBack={linking ? cancelLinking : undefined} sub={server ? server.replace(/^https?:\/\//, "") : undefined} />
          <View style={{ padding: space.lg, gap: space.lg }}>
            {sessionExpired && waiting > 0 ? (
              <View style={{ flexDirection: "row", gap: 10, padding: 14, borderRadius: radius.lg, backgroundColor: c.warningSoft }}>
                <Icon name="time-outline" size={22} color={c.warning} />
                <T v="small" style={{ flex: 1 }}>Your session ended. {waiting} sale{waiting === 1 ? " is" : "s are"} safe on this phone and will sync as soon as you sign in.</T>
              </View>
            ) : null}
            <Field label="Email" value={email} onChangeText={setEmail} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" textContentType="username" autoComplete="email" />
            <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry textContentType="password" autoComplete="password" returnKeyType="go" onSubmitEditing={go} />
            {needMfa ? <Field label="Authenticator code" value={mfa} onChangeText={setMfa} keyboardType="number-pad" maxLength={6} /> : null}
            {canFinger && !hasFinger ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 12, minHeight: 48 }}>
                <Switch value={remember} onValueChange={setRemember} accessibilityLabel="Use fingerprint next time" />
                <T v="body" style={{ flex: 1 }}>Use fingerprint next time</T>
              </View>
            ) : null}
            {err ? <T v="small" color={c.negative}>{err}</T> : null}
            {hasFinger ? <Button title="Sign in with fingerprint" onPress={() => void withFingerprint()} busy={busy} icon="finger-print-outline" /> : null}
            <Button title="Sign in and sync" onPress={go} busy={busy} icon="sync-outline" kind={hasFinger ? "quiet" : undefined} />
            {sessionExpired ? <Button title="Work without the server" kind="quiet" onPress={() => void disconnect()} /> : null}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}
