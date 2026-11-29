"use client";

import type { ButtonHTMLAttributes, KeyboardEvent } from "react";
import DashboardIcon, { type DashboardIconName } from "../_components/dashboard-icon";
import styles from "./crm.module.css";

export function Button({ variant = "primary", className = "", type = "button", ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "ghost" }) {
  return <button {...props} type={type} className={`${styles.button} ${variant === "primary" ? styles.primary : variant === "ghost" ? styles.ghost : ""} ${className}`} />;
}

export function submitCrmPhotoOnEnter(event: KeyboardEvent<HTMLTextAreaElement>) {
  if (event.key !== "Enter" || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  if (!event.repeat) event.currentTarget.form?.requestSubmit();
}
type IconProps = { size?: number; className?: string; "aria-hidden"?: boolean | "true" | "false" };
function icon(name: DashboardIconName) {
  return function Icon({ size = 20, className = "" }: IconProps) { return <span className={`${styles.icon} ${className}`} style={{ width: size, height: size }} aria-hidden="true"><DashboardIcon name={name} className="h-full w-full" /></span>; };
}
export const Download = icon("download");
export const ImageIcon = icon("catalog");
export const RefreshCw = icon("refresh");
export const X = icon("close");
export const ZoomIn = icon("search");
export const ZoomOut = icon("search");
export const Trash2 = icon("close");
export const Square = icon("close");
export const Smile = icon("user");
export function Mic({ size = 20 }: IconProps) { return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="2" width="6" height="13" rx="3" /><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-4 0h8" /></svg>; }
