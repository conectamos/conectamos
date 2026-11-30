"use client";

import { useSyncExternalStore } from "react";
import styles from "./thread-watermark.module.css";

const bogotaDate = new Intl.DateTimeFormat("es-CO", {
  timeZone: "America/Bogota",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
});
function subscribeToDate(update: () => void) {
  const interval = window.setInterval(update, 60_000);
  document.addEventListener("visibilitychange", update);
  window.addEventListener("pageshow", update);
  return () => {
    window.clearInterval(interval);
    document.removeEventListener("visibilitychange", update);
    window.removeEventListener("pageshow", update);
  };
}

const inactive = () => () => {};
const today = () => bogotaDate.format(new Date());
const serverDate = () => "";

export default function ThreadWatermark({ profileName, active }: { profileName: string; active: boolean }) {
  const date = useSyncExternalStore(active ? subscribeToDate : inactive, today, serverDate);
  if (!date) return null;

  return <p className={styles.watermark}>
    <span className={styles.profile}>{profileName}</span>
    <span aria-hidden="true">·</span>
    <span className={styles.date}>{date}</span>
  </p>;
}
