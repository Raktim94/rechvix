import * as LocalAuthentication from "expo-local-authentication";
import * as SecureStore from "expo-secure-store";

/** Fingerprint (or device PIN/pattern) sign-in. The email and password live in the phone's hardware-backed store and can only be read after
 *  the person passes the device lock, so an expired session renews with one touch instead of retyping. Nothing leaves the phone. */
const KEY = "rechvix.quicklogin";
const FLAG = "rechvix.quicklogin.on"; // readable without a prompt, so the screen knows whether to offer the button
const PROMPT = "Sign in to Rechvix";

export async function canUseQuickLogin(): Promise<boolean> {
  try {
    return (await LocalAuthentication.hasHardwareAsync()) && (await LocalAuthentication.isEnrolledAsync());
  } catch {
    return false;
  }
}

export async function hasQuickLogin(): Promise<boolean> {
  try { return (await SecureStore.getItemAsync(FLAG)) === "1"; } catch { return false; }
}

export async function saveQuickLogin(email: string, password: string): Promise<boolean> {
  try {
    await SecureStore.setItemAsync(KEY, JSON.stringify({ email, password }), { requireAuthentication: true, authenticationPrompt: PROMPT });
    await SecureStore.setItemAsync(FLAG, "1");
    return true;
  } catch {
    return false;
  }
}

/** Prompts for the fingerprint. Null if cancelled, failed, or the phone's fingerprints changed since saving (Android then invalidates the key). */
export async function readQuickLogin(): Promise<{ email: string; password: string } | null> {
  try {
    const raw = await SecureStore.getItemAsync(KEY, { requireAuthentication: true, authenticationPrompt: PROMPT });
    if (!raw) return null;
    const v = JSON.parse(raw) as { email?: string; password?: string };
    return v.email && v.password ? { email: v.email, password: v.password } : null;
  } catch {
    return null;
  }
}

export async function clearQuickLogin(): Promise<void> {
  try { await SecureStore.deleteItemAsync(KEY); } catch { /* nothing stored */ }
  try { await SecureStore.deleteItemAsync(FLAG); } catch { /* nothing stored */ }
}
