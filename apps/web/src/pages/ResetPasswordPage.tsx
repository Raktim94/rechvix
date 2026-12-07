import { useState } from "react";
import i18n from "../i18n";
import { Trans, useTranslation } from "react-i18next";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Link, useNavigate } from "@tanstack/react-router";
import styles from "./auth.module.css";
import { Logo } from "../components/Logo";
import { api, ApiError } from "../lib/api-client";

const schema = z
  .object({
    password: z.string().min(12, i18n.t("msgs.resetPasswordPage.useAtLeast12Characters")),
    confirmPassword: z.string().min(1, i18n.t("msgs.resetPasswordPage.confirmYourPassword")),
  })
  .refine((v) => v.password === v.confirmPassword, {
    message: i18n.t("msgs.resetPasswordPage.passwordsDoNotMatch"),
    path: ["confirmPassword"],
  });
type FormValues = z.infer<typeof schema>;

/** Completes the link POST /auth/password-reset/request sent — the token
 * comes in as `?token=`, this screen never sees or needs the email. */
export function ResetPasswordPage({ token }: { token: string | undefined }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [serverError, setServerError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({ resolver: zodResolver(schema) });

  const onSubmit = async (values: FormValues) => {
    setServerError(null);
    try {
      await api.post("/auth/password-reset/complete", {
        token,
        new_password: values.password,
        confirm_password: values.confirmPassword,
      });
      await navigate({ to: "/login" });
    } catch (err) {
      setServerError(err instanceof ApiError ? err.message : i18n.t("msgs.resetPasswordPage.couldNotResetYourPassword"));
    }
  };

  return (
    <main className={styles.page}>
      <div className={styles.card}>
        <div className={styles.wordmark}>
          <Logo />
          rechvix
        </div>
        <h1 className={styles.title}>{t("resetPassword.setANewPassword")}</h1>
        <p className={styles.subtitle}>{t("resetPassword.chooseANewPasswordFor")}</p>

        {!token ? (
          <div className={styles.formError} role="alert">
            <Trans i18nKey="tail.resetTokenMissing" components={{ link: <Link to="/forgot-password" /> }} />
          </div>
        ) : (
          <>
            {serverError ? (
              <div className={styles.formError} role="alert">
                {serverError}
              </div>
            ) : null}
            {/* eslint-disable-next-line @typescript-eslint/no-misused-promises */}
            <form onSubmit={handleSubmit(onSubmit)} noValidate>
              <div className={styles.field}>
                <label htmlFor="password">{t("resetPassword.newPassword")}</label>
                <input id="password" type="password" autoComplete="new-password" {...register("password")} />
                {errors.password ? <p className={styles.error}>{errors.password.message}</p> : null}
              </div>
              <div className={styles.field}>
                <label htmlFor="confirmPassword">{t("resetPassword.confirmPassword")}</label>
                <input id="confirmPassword" type="password" autoComplete="new-password" {...register("confirmPassword")} />
                {errors.confirmPassword ? <p className={styles.error}>{errors.confirmPassword.message}</p> : null}
              </div>
              <button type="submit" className={styles.submit} disabled={isSubmitting}>
                {isSubmitting ? "Saving…" : i18n.t("msgs.resetPasswordPage.resetPassword")}
              </button>
            </form>
          </>
        )}
      </div>
      <p className={styles.brandFooter}>
        Built by{" "}
        <a href="https://www.nodedr.com/" target="_blank" rel="noopener noreferrer">
          {t("resetPassword.nodedrInfotechPrivateLimited")}
        </a>
      </p>
    </main>
  );
}
