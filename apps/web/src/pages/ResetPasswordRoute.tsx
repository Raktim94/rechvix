import { useSearch } from "@tanstack/react-router";
import { ResetPasswordPage } from "./ResetPasswordPage";

export function ResetPasswordRoute() {
  const { token } = useSearch({ from: "/reset-password" });
  return <ResetPasswordPage token={token} />;
}
