import { createContext } from "react";
import type { SessionHint } from "./session";

export interface AuthContextValue {
  session: SessionHint | null;
  login: (email: string, password: string, mfaCode?: string) => Promise<void>;
  logout: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);
