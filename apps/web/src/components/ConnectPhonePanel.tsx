import QRCode from "qrcode";
import { useTranslation } from "react-i18next";
import { useEffect, useState } from "react";
import layout from "../pages/DashboardPage.module.css";
import ui from "./ui.module.css";

const isLoopback = (h: string) => h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]";

/** Shows this server's address as a QR code so the phone app can connect by scanning it. Generated in the browser; nothing is sent anywhere. */
export function ConnectPhonePanel() {
  const { t } = useTranslation();
  const origin = window.location.origin;
  const loopback = isLoopback(window.location.hostname);
  const [png, setPng] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    QRCode.toDataURL(origin, { margin: 2, width: 240, errorCorrectionLevel: "M" }).then((u) => { if (live) setPng(u); }, () => { if (live) setPng(null); });
    return () => { live = false; };
  }, [origin]);

  return (
    <section className={layout.panel} aria-labelledby="connect-phone-heading">
      <h2 id="connect-phone-heading">{t("connectPhone.connectAPhone")}</h2>
      <p className={ui.muted}>
        {t("connectPhone.inTheRechvixPhoneApp")}
      </p>
      {loopback ? (
        <p role="alert">
          You opened Rechvix as {window.location.host}, which a phone can't reach. Open it from this computer using its network address (for example 192.168.1.20:8090) and this code will work.
        </p>
      ) : null}
      {png ? <img src={png} width={240} height={240} alt={`QR code for ${origin}`} style={{ background: "#fff", borderRadius: 8 }} /> : null}
      <p className={ui.muted}>
        Address: <code>{origin}</code>
      </p>
    </section>
  );
}
