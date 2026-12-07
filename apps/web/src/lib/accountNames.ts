import type { TFunction } from "i18next";
import i18n from "../i18n";

/** The chart of accounts is seeded in English. Show the seeded name in the user's language, but never
 * override a name the user has typed: only a name that still equals the English seed is translated. */
export function accountLabel(t: TFunction, code: string, name: string): string {
  const key = `coa.${code}`;
  const seed = i18n.getFixedT("en")(key, { defaultValue: "" }) as string;
  return seed && seed === name ? (t(key) as string) : name;
}

export function accountTypeLabel(t: TFunction, type: string): string {
  return t(`coa.type.${type}`, { defaultValue: type }) as string;
}
