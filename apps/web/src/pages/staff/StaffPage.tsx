import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import i18n from "../../i18n";
import { useTranslation } from "react-i18next";
import { useState } from "react";
import ui from "../../components/ui.module.css";
import { api, ApiError } from "../../lib/api-client";
import { toLocalIsoDate } from "../../lib/calendarGrid";
import layout from "../DashboardPage.module.css";

interface StaffMember {
  ID: string;
  Name: string;
  Phone: string;
  RoleTitle: string;
  IsActive: boolean;
}

interface AttendanceRecord {
  StaffMemberID: string;
  AttendanceDate: string;
  Status: "PRESENT" | "ABSENT" | "LEAVE";
}

const SUMMARY_WINDOW_DAYS = 30;

export function StaffPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [roleTitle, setRoleTitle] = useState("");

  const staff = useQuery({
    queryKey: ["staff-members"],
    queryFn: () => api.getListField<StaffMember>("/staff/members", "staff_members"),
  });

  const today = new Date();
  const from = toLocalIsoDate(new Date(today.getFullYear(), today.getMonth(), today.getDate() - SUMMARY_WINDOW_DAYS));
  const to = toLocalIsoDate(today);
  const attendance = useQuery({
    queryKey: ["staff-attendance", from, to],
    queryFn: () => api.getListField<AttendanceRecord>(`/staff/attendance?from=${from}&to=${to}`, "attendance"),
  });

  const create = useMutation({
    mutationFn: () => api.post("/staff/members", { name, phone, role_title: roleTitle }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["staff-members"] });
      setName("");
      setPhone("");
      setRoleTitle("");
    },
  });

  const attendanceCountsByStaff = new Map<string, { present: number; absent: number; leave: number }>();
  for (const a of attendance.data ?? []) {
    const counts = attendanceCountsByStaff.get(a.StaffMemberID) ?? { present: 0, absent: 0, leave: 0 };
    if (a.Status === "PRESENT") counts.present++;
    else if (a.Status === "ABSENT") counts.absent++;
    else counts.leave++;
    attendanceCountsByStaff.set(a.StaffMemberID, counts);
  }

  return (
    <div className={layout.page}>
      <div className={layout.heading}>
        <div>
          <h1>{t("staff.staff")}</h1>
          <p className={layout.subtitle}>Who works here, and their attendance over the last {SUMMARY_WINDOW_DAYS} days.</p>
        </div>
      </div>

      <div className={layout.panel}>
        <h2>{t("staff.addAStaffMember")}</h2>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) create.mutate();
          }}
        >
          <div className={ui.formGrid}>
            <div className={ui.field}>
              <label htmlFor="staff-name">{t("staff.name")}</label>
              <input id="staff-name" className={ui.input} value={name} onChange={(e) => setName(e.target.value)} required />
            </div>
            <div className={ui.field}>
              <label htmlFor="staff-phone">{t("staff.phone")}</label>
              <input id="staff-phone" className={ui.input} value={phone} onChange={(e) => setPhone(e.target.value)} />
            </div>
            <div className={ui.field}>
              <label htmlFor="staff-role">{t("staff.role")}</label>
              <input id="staff-role" className={ui.input} value={roleTitle} onChange={(e) => setRoleTitle(e.target.value)} placeholder={t("staff.eGHelperDelivery")} />
            </div>
          </div>
          <div className={ui.formActions} style={{ marginTop: 16 }}>
            <button type="submit" className={ui.btnPrimary} disabled={!name.trim() || create.isPending}>
              {create.isPending ? "Adding…" : i18n.t("msgs.staffPage.addStaffMember")}
            </button>
          </div>
          {create.isError ? (
            <p role="alert" style={{ color: "var(--color-negative)", marginTop: 8 }}>
              {create.error instanceof ApiError ? create.error.message : i18n.t("msgs.staffPage.couldNotAddThisStaff")}
            </p>
          ) : null}
        </form>
      </div>

      <div className={layout.panel}>
        <h2>{t("staff.staffSummary")}</h2>
        {staff.isPending ? (
          <div className={layout.skeleton} style={{ height: 160 }} aria-hidden="true" />
        ) : (staff.data ?? []).length === 0 ? (
          <p className={layout.emptyState}>{t("staff.noStaffMembersYet")}</p>
        ) : (
          <div className={ui.tableScroll} tabIndex={0}>
            <table className={ui.table}>
              <thead>
                <tr>
                  <th scope="col">{t("staff.name")}</th>
                  <th scope="col">{t("staff.role")}</th>
                  <th scope="col">{t("staff.phone")}</th>
                  <th scope="col">{t("staff.present")}</th>
                  <th scope="col">{t("staff.absent")}</th>
                  <th scope="col">{t("staff.leave")}</th>
                </tr>
              </thead>
              <tbody>
                {(staff.data ?? []).map((m) => {
                  const counts = attendanceCountsByStaff.get(m.ID) ?? { present: 0, absent: 0, leave: 0 };
                  return (
                    <tr key={m.ID}>
                      <td>{m.Name}</td>
                      <td>{m.RoleTitle || "—"}</td>
                      <td>{m.Phone || "—"}</td>
                      <td className="num">{counts.present}</td>
                      <td className="num">{counts.absent}</td>
                      <td className="num">{counts.leave}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
