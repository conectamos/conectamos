"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import DashboardIcon from "@/app/dashboard/_components/dashboard-icon";
import { obligationsNavigation } from "@/app/dashboard/_components/obligations-navigation";
import { DashboardSidebar, type NavigationItem } from "@/app/dashboard/_components/operations-dashboard";
import {
  MAX_OBLIGATION_RECEIPTS_PER_UPLOAD, MAX_OBLIGATION_RECEIPTS_TOTAL_BYTES,
  obligationConceptLabel, registeredObligationConcepts, type MonthlyObligation, type MonthlyObligationCategory,
} from "@/lib/monthly-obligation-types";
import { formatoPesos } from "@/lib/monthly-reports-view";
import styles from "./workspace.module.css";

const path = "/dashboard/obligaciones";
const supportPath = `${path}?vista=soportes`;
const navigation: NavigationItem[] = [
  { href: "/dashboard", icon: "home", label: "Inicio" },
  { href: "/ventas", icon: "sales", label: "Ventas" },
  { href: "/inventario", icon: "inventory", label: "Inventario" },
  { href: "/prestamos", icon: "loans", label: "Préstamos" },
  { href: "/caja", icon: "cash", label: "Caja" },
  { href: "/dashboard/aprobaciones", icon: "approvals", label: "Aprobaciones" },
  { href: "/dashboard/reportes", icon: "reports", label: "Reportes" },
  { href: "/dashboard/sedes", icon: "settings", label: "Configuración" },
  obligationsNavigation,
];

const monthFormatter = new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", month: "long", year: "numeric" });
const dateFormatter = new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", day: "numeric", month: "short", year: "numeric" });
const monthName = (month: string) => monthFormatter.format(new Date(`${month}-01T12:00:00Z`));
const dateName = (date: string) => dateFormatter.format(new Date(`${date}T12:00:00Z`));
const maxReceiptSize = 5 * 1024 * 1024;
const maxReceiptTotalMB = MAX_OBLIGATION_RECEIPTS_TOTAL_BYTES / (1024 * 1024);
const newConceptOption = "nuevo";
const invalidAmountError = "Escribe un valor positivo en COP, con hasta dos decimales. Por ejemplo, 125.000,50.";

type View = "mensual" | "soportes";
type ObligationFormTarget = { kind: "create" } | { kind: "support" | "edit-amount" | "edit-due-date" | "edit-payment-date"; item: MonthlyObligation };
type ObligationForm = ObligationFormTarget & { requestId: string };
type OpenForm = ObligationForm | { kind: "catalogue"; requestId: string };
type MonthData = { items: MonthlyObligation[]; categories: MonthlyObligationCategory[] };
type MonthlyReport = { month: string } & (MonthData | { error: string });
type ConceptAction = "add" | "rename" | "retire" | "restore";
type WriteIntent = { endpoint: string; request: RequestInit; concept?: { action: ConceptAction; id?: string } };

const isPaid = (item: MonthlyObligation) => Boolean(item.receipt && item.paidOn);
const isOverdue = (item: MonthlyObligation, today: string) => !isPaid(item) && !!item.dueDate && item.dueDate < today;
function supportUrl(id: string, receiptId?: string | null) {
  const base = `/api/obligaciones/${encodeURIComponent(id)}/support`;
  return receiptId ? `${base}?${new URLSearchParams({ receiptId })}` : base;
}
const conceptOptionLabel = (entry: MonthlyObligationCategory) => entry.active ? entry.label : `${entry.label} (retirado)`;
const conceptConfirmation: Record<ConceptAction, string> = {
  add: "se agregó al catálogo.",
  rename: "tiene el nombre actualizado.",
  retire: "se retiró del desplegable.",
  restore: "volvió al desplegable.",
};
const obligationEditorText = {
  create: { title: "Nueva obligación", submit: "Registrar obligación" },
  "edit-amount": { title: "Editar valor de la obligación", submit: "Guardar valor" },
  "edit-due-date": { title: "Editar vencimiento de la obligación", submit: "Guardar vencimiento" },
  "edit-payment-date": { title: "Editar fecha de pago", submit: "Guardar fecha de pago" },
};
const staleObligationEdits = {
  "edit-amount": { code: "STALE_AMOUNT", field: "El valor", review: "el valor actual" },
  "edit-due-date": { code: "STALE_DUE_DATE", field: "El vencimiento", review: "la fecha actual" },
  "edit-payment-date": { code: "STALE_PAYMENT_DATE", field: "La fecha de pago", review: "la fecha actual" },
};

function receiptSelectionError(files: File[]) {
  if (!files.length) return "Selecciona al menos un comprobante PDF.";
  if (files.length > MAX_OBLIGATION_RECEIPTS_PER_UPLOAD) {
    return `Puedes adjuntar hasta ${MAX_OBLIGATION_RECEIPTS_PER_UPLOAD} comprobantes por guardado.`;
  }
  const invalid = files.find((file) =>
    !/\.pdf$/i.test(file.name) || (file.type && file.type !== "application/pdf") || !file.size || file.size > maxReceiptSize,
  );
  if (invalid) return `«${invalid.name}» debe ser un PDF con contenido y pesar máximo 5 MB.`;
  if (files.reduce((total, file) => total + file.size, 0) > MAX_OBLIGATION_RECEIPTS_TOTAL_BYTES) {
    return `La suma de los archivos debe pesar máximo ${maxReceiptTotalMB} MB por guardado.`;
  }
  return "";
}

function parseAmount(value: string) {
  const text = value.trim().replace(/[\s$]/g, "");
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/.test(text)) return null;
  const amount = Number(text.replace(/\./g, "").replace(",", "."));
  return Number.isFinite(amount) && amount > 0 && amount <= 999_999_999_999.99 ? amount : null;
}

async function readResponse<T>(response: Response, fallback: string): Promise<T> {
  const data = await response.json().catch(() => null);
  if (response.ok && data) return data as T;
  throw new Error(response.status === 401 ? "Tu sesión terminó. Vuelve a iniciar sesión." : data?.error || fallback);
}

async function readMonth(month: string, signal?: AbortSignal): Promise<MonthData> {
  const query = new URLSearchParams({ month });
  const response = await fetch(`/api/obligaciones?${query}`, { cache: "no-store", signal });
  const data = await readResponse<MonthData>(response, "No pudimos consultar las obligaciones.");
  if (!Array.isArray(data.items) || !Array.isArray(data.categories)) {
    throw new Error("La respuesta no incluyó las obligaciones y conceptos del mes.");
  }
  return data;
}

function ObligationRow({ item, concept, today, busy, onOpenForm }: {
  item: MonthlyObligation;
  concept: string;
  today: string;
  busy: boolean;
  onOpenForm: (target: ObligationFormTarget, opener: HTMLButtonElement) => void;
}) {
  const paid = isPaid(item);
  const overdue = isOverdue(item, today);
  const [showReceipts, setShowReceipts] = useState(false);
  const receipts = [...(item.receipt ? [{ ...item.receipt, id: null }] : []), ...(item.additionalReceipts ?? [])];
  const receiptListId = `obligation-receipts-${item.id}`;
  return (
    <li className={styles.row}>
      <div className={styles.rowTitle}>
        <span className={styles.rowIcon}><DashboardIcon name={paid ? "check" : "document"} /></span>
        <h3>{concept}</h3>
      </div>
      <dl className={styles.rowFacts}>
        <div><dt>Valor</dt><dd className={styles.money}>{formatoPesos(item.amount)}</dd></div>
        <div><dt>Vencimiento</dt><dd>{item.dueDate ? <time dateTime={item.dueDate}>{dateName(item.dueDate)}</time> : "Sin fecha"}</dd></div>
        <div><dt>Fecha de pago</dt><dd>{item.paidOn ? <time dateTime={item.paidOn}>{dateName(item.paidOn)}</time> : "Sin registrar"}</dd></div>
      </dl>
      <div className={styles.rowActions}>
        <span className={`${styles.badge} ${paid ? styles.paid : overdue ? styles.overdue : styles.pending}`}>
          {paid ? "Pagada" : overdue ? "Vencida" : "Pendiente"}
        </span>
        {receipts.length > 0 && (
          <button type="button" className={styles.secondary} aria-expanded={showReceipts} aria-controls={receiptListId} onClick={() => setShowReceipts((value) => !value)}>
            <DashboardIcon name="document" />{showReceipts ? "Ocultar soportes" : `Ver soportes (${receipts.length})`}
          </button>
        )}
        <button type="button" className={styles.secondary} disabled={busy} onClick={(event) => onOpenForm({ kind: "edit-amount", item }, event.currentTarget)}
          aria-label={`Editar valor de ${concept}`}>
          Editar valor
        </button>
        <button type="button" className={styles.secondary} disabled={busy} onClick={(event) => onOpenForm({ kind: "edit-due-date", item }, event.currentTarget)}
          aria-label={`Editar vencimiento de ${concept}`}>
          Editar vencimiento
        </button>
        {paid && <button type="button" className={styles.secondary} disabled={busy} onClick={(event) => onOpenForm({ kind: "edit-payment-date", item }, event.currentTarget)}
          aria-label={`Editar fecha de pago de ${concept}`}>
          Editar fecha de pago
        </button>}
        <button type="button" className={styles.secondary} disabled={busy} onClick={(event) => onOpenForm({ kind: "support", item }, event.currentTarget)}
          aria-label={`${paid ? "Agregar soportes" : "Adjuntar soportes"} para ${concept}`}>
          <DashboardIcon name="document-add" />{paid ? "Agregar soportes" : "Adjuntar soportes"}
        </button>
      </div>
      {receipts.length > 0 && <ul id={receiptListId} className={styles.receiptList} aria-label={`Soportes de ${concept}`} hidden={!showReceipts}>
        {receipts.map((receipt) => <li key={receipt.id ?? "original"}>
          <span>{receipt.filename}</span>
          <a className={styles.secondary} href={supportUrl(item.id, receipt.id)} aria-label={`Descargar PDF ${receipt.filename}`}>
            <DashboardIcon name="download" />Descargar PDF
          </a>
        </li>)}
      </ul>}
    </li>
  );
}

export default function ObligationsWorkspace({ today, view, initialMonth }: { today: string; view: View; initialMonth: string }) {
  const [month, setMonth] = useState(initialMonth);
  const [monthInput, setMonthInput] = useState(initialMonth);
  const [monthError, setMonthError] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [report, setReport] = useState<MonthlyReport | null>(null);
  const [form, setForm] = useState<OpenForm | null>(null);
  const [category, setCategory] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [dateDraft, setDateDraft] = useState("");
  const [selectedReceipts, setSelectedReceipts] = useState<File[]>([]);
  const [saving, setSaving] = useState(false);
  const [pendingIntent, setPendingIntent] = useState<WriteIntent | null>(null);
  const [notice, setNotice] = useState("");
  const [formError, setFormError] = useState("");
  const writeLock = useRef(false);
  const pageHeading = useRef<HTMLHeadingElement>(null);
  const formHeading = useRef<HTMLHeadingElement>(null);
  const dueDateInput = useRef<HTMLInputElement>(null);
  const receiptPicker = useRef<HTMLInputElement>(null);
  const receiptPickerButton = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const supports = view === "soportes";
  const locked = saving || pendingIntent !== null;

  useEffect(() => {
    const abort = new AbortController();
    async function load() {
      try {
        const data = await readMonth(month, abort.signal);
        if (!abort.signal.aborted) setReport({ month, ...data });
      } catch (error) {
        if (!abort.signal.aborted) setReport({ month, error: error instanceof Error ? error.message : "No pudimos consultar las obligaciones." });
      }
    }
    void load();
    return () => abort.abort();
  }, [month, refresh]);

  useEffect(() => {
    if (form) formHeading.current?.focus();
  }, [form]);

  const current = report?.month === month ? report : null;
  const reportReady = current && "items" in current ? current : null;
  const items = reportReady?.items ?? [];
  const categories = reportReady?.categories ?? [];
  const isRegistered = registeredObligationConcepts(items, categories);
  const availableCategories = categories.filter((entry) => entry.active && !isRegistered(entry.id, entry.label));
  const historicalCategories = new Set(items.map((item) => item.category));
  const filterCategories = categories.filter((entry) => entry.active || historicalCategories.has(entry.id));
  const selectedFilter = categoryFilter === "otro" || filterCategories.some((entry) => entry.id === categoryFilter) ? categoryFilter : "";
  const selectedConcept = categories.find((entry) => entry.id === category);
  const addingConcept = category === newConceptOption;
  const visible = supports && selectedFilter
    ? items.filter((item) => item.category === (selectedFilter === "otro" ? null : selectedFilter))
    : items;
  const hasVisibleSupports = supports && visible.some((item) => item.receipt || item.additionalReceipts?.length);
  const paymentDateUnavailable = form?.kind === "edit-payment-date"
    && !items.some((item) => item.id === form.item.id && isPaid(item));
  const paid = items.filter(isPaid);
  const overdue = items.filter((item) => isOverdue(item, today)).length;
  const paidTotal = paid.reduce((sum, item) => sum + Math.round(item.amount * 100), 0) / 100;
  const pendingTotal = items.reduce((sum, item) => isPaid(item) ? sum : sum + Math.round(item.amount * 100), 0) / 100;
  const monthText = monthName(month);

  function openForm(target: ObligationFormTarget, trigger: HTMLButtonElement) {
    if (form || writeLock.current) return;
    opener.current = trigger;
    setNotice("");
    setFormError("");
    setCategory("");
    if (target.kind === "edit-due-date") setDateDraft(target.item.dueDate ?? "");
    if (target.kind === "edit-payment-date") setDateDraft(target.item.paidOn ?? "");
    setForm({ ...target, requestId: crypto.randomUUID() });
  }

  function openConceptEditor(trigger: HTMLButtonElement) {
    if (form || writeLock.current || !reportReady) return;
    opener.current = trigger;
    setCategory("");
    setNewLabel("");
    setNotice("");
    setFormError("");
    setForm({ kind: "catalogue", requestId: crypto.randomUUID() });
  }

  function selectConcept(id: string) {
    setCategory(id);
    setNewLabel(categories.find((entry) => entry.id === id)?.label ?? "");
    setFormError("");
  }

  function closeForm() {
    setForm(null);
    setSelectedReceipts([]);
    setFormError("");
    setPendingIntent(null);
    requestAnimationFrame(() => {
      const button = opener.current;
      if (button?.isConnected && !button.disabled) button.focus();
      else pageHeading.current?.focus();
    });
  }

  function consultMonth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (form || writeLock.current) return;
    if (!/^(?:19\d{2}|20\d{2}|2100)-(?:0[1-9]|1[0-2])$/.test(monthInput)) {
      setMonthError("Selecciona un mes válido entre 1900 y 2100.");
      return;
    }
    setMonthError("");
    setNotice("");
    setReport(null);
    setMonth(monthInput);
    setRefresh((value) => value + 1);
  }

  function selectReceipts(input: HTMLInputElement) {
    const files = Array.from(input.files ?? []);
    input.value = "";
    if (!files.length) return;
    const selected = [...selectedReceipts, ...files];
    const error = receiptSelectionError(selected);
    setFormError(error);
    if (!error) setSelectedReceipts(selected);
  }

  function prepareWrite(form: ObligationForm, values: FormData): WriteIntent | null {
    let request: RequestInit;
    let endpoint = "/api/obligaciones";
    if (form.kind === "create") {
      const concept = String(values.get("concept") || "").trim();
      const amount = parseAmount(String(values.get("amount") || ""));
      if (category !== "otro" && !availableCategories.some((entry) => entry.id === category)) {
        setFormError("Selecciona un concepto.");
        return null;
      }
      if (category === "otro" && !concept) {
        setFormError("Escribe el nombre de la obligación.");
        return null;
      }
      if (category === "otro" && isRegistered(null, concept)) {
        setFormError("Este concepto ya está registrado en el mes seleccionado.");
        return null;
      }
      if (amount === null) {
        setFormError(invalidAmountError);
        return null;
      }
      request = {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestId: form.requestId, month, category: category === "otro" ? null : category,
          concept: category === "otro" ? concept : "", amount, dueDate: values.get("dueDate") || null,
        }),
      };
    } else if (form.kind === "edit-amount") {
      const amount = parseAmount(String(values.get("amount") || ""));
      if (amount === null) {
        setFormError(invalidAmountError);
        return null;
      }
      endpoint = `/api/obligaciones/${encodeURIComponent(form.item.id)}`;
      request = {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId: form.requestId, amount, expectedAmount: form.item.amount }),
      };
    } else if (form.kind === "edit-due-date") {
      endpoint = `/api/obligaciones/${encodeURIComponent(form.item.id)}/due-date`;
      request = {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId: form.requestId, dueDate: values.get("dueDate") || null, expectedDueDate: form.item.dueDate }),
      };
    } else if (form.kind === "edit-payment-date") {
      endpoint = `/api/obligaciones/${encodeURIComponent(form.item.id)}/payment-date`;
      request = {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId: form.requestId, paidOn: values.get("paidOn"), expectedPaidOn: form.item.paidOn }),
      };
    } else {
      const error = receiptSelectionError(selectedReceipts);
      if (error) {
        setFormError(error);
        return null;
      }
      const body = new FormData();
      body.set("payload", JSON.stringify({ requestId: form.requestId, paidOn: isPaid(form.item) ? null : values.get("paidOn") }));
      for (const receipt of selectedReceipts) body.append("receipt", receipt);
      endpoint = supportUrl(form.item.id);
      request = { method: "POST", body };
    }
    return { endpoint, request };
  }

  async function saveForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form || form.kind === "catalogue" || writeLock.current) return;
    const intent = pendingIntent ?? prepareWrite(form, new FormData(event.currentTarget));
    if (!intent) return;
    writeLock.current = true;
    setSaving(true);
    setFormError("");
    let response: Response | undefined;
    try {
      response = await fetch(intent.endpoint, intent.request);
      if (response.status === 409) {
        const error = await response.clone().json().catch(() => null);
        const duplicate = error?.code === "DUPLICATE_OBLIGATION";
        if (form.kind === "create" && (duplicate || error?.code === "CATEGORY_INACTIVE")) {
          const data = await readMonth(month).catch(() => null);
          if (data) setReport({ month, ...data });
          if (category !== "otro") setCategory("");
          setPendingIntent(null);
          setFormError(duplicate
            ? "Este concepto ya está registrado en el mes seleccionado."
            : "Ese concepto fue retirado. Selecciona otro para registrar la obligación.");
          return;
        }
        if (form.kind === "support" && error?.code === "RECEIPT_EXISTS") {
          const data = await readMonth(month).catch(() => null);
          const updated = data?.items.find((item) => item.id === form.item.id);
          if (data && updated && isPaid(updated)) {
            setReport({ month, ...data });
            setPendingIntent(null);
            setForm({ ...form, item: updated, requestId: crypto.randomUUID() });
            setFormError("La obligación se pagó mientras la consultabas. Puedes guardar los PDF seleccionados como soportes adicionales.");
            return;
          }
        }
        if (form.kind !== "create" && form.kind !== "support") {
          const stale = staleObligationEdits[form.kind];
          const paymentRequired = form.kind === "edit-payment-date" && error?.code === "PAYMENT_REQUIRED";
          if (error?.code === stale.code || paymentRequired) {
            setPendingIntent(null);
            const data = await readMonth(month).catch(() => null);
            const updated = data?.items.find((item) => item.id === form.item.id);
            if (data) setReport({ month, ...data });
            if (paymentRequired || (form.kind === "edit-payment-date" && updated && !isPaid(updated))) {
              setFormError("La obligación debe estar pagada para editar su fecha de pago.");
            } else if (updated) {
              setForm({ ...form, item: updated, requestId: crypto.randomUUID() });
              setFormError(`${stale.field} cambió mientras editabas. Revisa ${stale.review} antes de volver a guardar.`);
            } else {
              setFormError(`${stale.field} cambió. Cancela y consulta el mes para revisar ${stale.review}.`);
            }
            return;
          }
        }
      }
      const { item } = await readResponse<{ item: MonthlyObligation }>(response, "No pudimos guardar el registro. Intenta de nuevo.");
      if (!item || item.month !== month || (form.kind !== "create" && item.id !== form.item.id)
        || ((form.kind === "support" || form.kind === "edit-payment-date") && !isPaid(item))) {
        throw new Error("La respuesta no confirmó el registro.");
      }
      setReport((previous) => {
        if (!previous || previous.month !== month || !("items" in previous)) return previous;
        const existing = previous.items;
        const items = existing.some((entry) => entry.id === item.id)
          ? existing.map((entry) => entry.id === item.id ? item : entry)
          : [item, ...existing];
        return { ...previous, items };
      });
      if (form.kind === "create") setNotice("Obligación registrada.");
      else if (form.kind === "edit-amount") setNotice("Valor de la obligación actualizado.");
      else if (form.kind === "edit-due-date") setNotice(item.dueDate ? "Vencimiento de la obligación actualizado." : "Vencimiento de la obligación eliminado.");
      else if (form.kind === "edit-payment-date") setNotice("Fecha de pago actualizada.");
      else {
        const saved = selectedReceipts.length === 1 ? "Soporte guardado." : `${selectedReceipts.length} soportes guardados.`;
        setNotice(isPaid(form.item) ? saved : `${saved} La obligación quedó pagada.`);
      }
      closeForm();
    } catch (error) {
      // If the response was lost, the server may already have committed the write.
      const ambiguous = !response || response.ok || response.status === 408 || response.status >= 500 || pendingIntent !== null;
      if (ambiguous) {
        setPendingIntent(intent);
        setFormError(response?.status === 401
          ? "Tu sesión terminó. Inicia sesión en otra pestaña y reintenta el guardado."
          : "No pudimos confirmar el guardado. Reintenta la misma operación para recuperar el resultado.");
      } else {
        setFormError(error instanceof Error ? error.message : "No pudimos guardar el registro.");
      }
    } finally {
      writeLock.current = false;
      setSaving(false);
    }
  }

  function prepareConceptWrite(requestId: string, change: "label" | "availability"): WriteIntent | null {
    const label = newLabel.normalize("NFC").trim().replace(/\s+/g, " ");
    if (change === "label" && (!label || label.length > 160)) {
      setFormError("Escribe un nombre de 1 a 160 caracteres.");
      return null;
    }
    const endpoint = "/api/obligaciones/conceptos";
    const headers = { "Content-Type": "application/json" };
    if (addingConcept && change === "label") {
      return { endpoint, request: { method: "POST", headers, body: JSON.stringify({ label, requestId }) }, concept: { action: "add" } };
    }
    if (!selectedConcept) {
      setFormError("Selecciona un concepto.");
      return null;
    }
    const { id, version, active } = selectedConcept;
    const changes = change === "label" ? { label } : { active: !active };
    const action = change === "label" ? "rename" : active ? "retire" : "restore";
    return { endpoint, request: { method: "PATCH", headers, body: JSON.stringify({ id, version, ...changes }) }, concept: { id, action } };
  }

  async function saveConcept(change: "label" | "availability") {
    if (form?.kind !== "catalogue" || writeLock.current) return;
    const intent = pendingIntent ?? prepareConceptWrite(form.requestId, change);
    if (!intent?.concept) return;
    const { id, action } = intent.concept;
    writeLock.current = true;
    setSaving(true);
    setFormError("");
    let response: Response | undefined;
    try {
      response = await fetch(intent.endpoint, intent.request);
      if (response.status === 409) {
        const error = await response.clone().json().catch(() => null);
        if (error?.code === "STALE_VERSION") {
          setPendingIntent(null);
          const data = await readMonth(month);
          setReport({ month, ...data });
          setFormError("El concepto cambió mientras lo editabas. Revisa su nombre y estado antes de volver a guardar.");
          return;
        }
      }
      const { category: updated } = await readResponse<{ category: MonthlyObligationCategory }>(response, "No pudimos guardar el concepto. Intenta de nuevo.");
      if (!updated || !updated.id || (id && updated.id !== id)) throw new Error("La respuesta no confirmó el cambio.");
      setReport((previous) => {
        if (!previous || !("items" in previous) || previous.month !== month) return previous;
        const existing = previous.categories;
        const categories = existing.some((entry) => entry.id === updated.id)
          ? existing.map((entry) => entry.id === updated.id ? updated : entry)
          : [...existing, updated];
        return { ...previous, categories };
      });
      setNotice(`«${updated.label}» ${conceptConfirmation[action]}`);
      closeForm();
    } catch (error) {
      const ambiguous = !response || response.ok || response.status === 408 || response.status >= 500;
      if (ambiguous || (pendingIntent && response?.status === 401)) {
        setPendingIntent(intent);
        setFormError(response?.status === 401
          ? "Tu sesión terminó. Inicia sesión en otra pestaña y reintenta el guardado."
          : "No pudimos confirmar el cambio. Reintenta el mismo guardado.");
      } else {
        setPendingIntent(null);
        setFormError(error instanceof Error ? error.message : "No pudimos guardar el concepto.");
      }
    } finally {
      writeLock.current = false;
      setSaving(false);
    }
  }

  const tabs = [
    { label: "Obligaciones del mes", href: `${path}?mes=${month}`, active: !supports },
    { label: "Soporte de pagos", href: `${supportPath}&mes=${month}`, active: supports },
  ];

  return (
    <div className={styles.shell}>
      <DashboardSidebar activeHref={supports ? supportPath : path} items={navigation} includeCierre coverageLabel="Administración central" />
      <main className={styles.main}>
        <header className={styles.header}>
          <div>
            <nav className={styles.breadcrumb} aria-label="Ruta de navegación">
              <Link href="/dashboard">Inicio</Link><DashboardIcon name="chevron" /><span aria-current="page">Obligaciones</span>
            </nav>
            <h1 tabIndex={-1} ref={pageHeading}>Obligaciones</h1>
            <p>{supports ? "Consulta los soportes de pago por mes y concepto." : "Organiza los pagos de cada mes y registra sus soportes."}</p>
          </div>
          <Link className={styles.secondary} href="/pago-facturas" aria-disabled={locked || undefined}
            onClick={(event) => { if (writeLock.current || locked) event.preventDefault(); }}><DashboardIcon name="document" />Pago de proveedores</Link>
        </header>

        <nav className={styles.tabs} aria-label="Vistas de obligaciones">
          {tabs.map((tab) => <Link key={tab.label} href={tab.href} aria-current={tab.active ? "page" : undefined}
            aria-disabled={locked || undefined} onClick={(event) => { if (writeLock.current || locked) event.preventDefault(); }}>{tab.label}</Link>)}
        </nav>

        <section className={styles.panel} aria-labelledby="obligations-list-heading" aria-busy={!current}>
          <div className={styles.panelHeader}>
            <div><h2 id="obligations-list-heading">{supports ? "Soporte de pagos" : "Obligaciones del mes"}</h2><p className={styles.period}>{monthText}</p></div>
            <div className={styles.panelActions}>
              <button type="button" className={styles.secondary} onClick={(event) => openConceptEditor(event.currentTarget)} disabled={!reportReady || !!form} aria-expanded={form?.kind === "catalogue"}>
                Editar conceptos
              </button>
              {!supports && <button type="button" className={styles.primary} onClick={(event) => openForm({ kind: "create" }, event.currentTarget)} disabled={!reportReady || !!form}>
                <DashboardIcon name="plus" />Nueva obligación
              </button>}
            </div>
          </div>

          <div className={styles.toolbar}>
            <form className={styles.monthForm} onSubmit={consultMonth}>
              <label>Mes de la obligación<input type="month" required min="1900-01" max="2100-12" value={monthInput} onChange={(event) => setMonthInput(event.target.value)} disabled={!!form} /></label>
              <button className={styles.secondary} disabled={!!form} type="submit">Consultar</button>
            </form>
            {supports && <>
              <label className={styles.conceptFilter}>Concepto<select value={selectedFilter} onChange={(event) => setCategoryFilter(event.target.value)} disabled={!reportReady || !!form}>
                <option value="">Todos los conceptos</option>
                {filterCategories.map((entry) => <option key={entry.id} value={entry.id}>{conceptOptionLabel(entry)}</option>)}
                <option value="otro">Otros conceptos</option>
              </select></label>
              <form className={styles.supportsDownload} action="/api/obligaciones/supports" method="get">
                <input type="hidden" name="month" value={month} />
                {selectedFilter && <input type="hidden" name="category" value={selectedFilter} />}
                <button type="submit" className={styles.secondary} disabled={!reportReady || !!form || !hasVisibleSupports}>
                  <DashboardIcon name="download" />Descargar todos los PDF (ZIP)
                </button>
              </form>
            </>}
          </div>
          {monthError && <p className={styles.error} role="alert">{monthError}</p>}

          {!supports && reportReady && <dl className={styles.metrics}>
            <div><dt>Saldo pendiente</dt><dd className={styles.money}>{formatoPesos(pendingTotal)}</dd></div>
            <div><dt>Valor pagado</dt><dd className={styles.money}>{formatoPesos(paidTotal)}</dd></div>
            <div><dt>Obligaciones vencidas</dt><dd>{overdue.toLocaleString("es-CO")}</dd></div>
          </dl>}

          {form?.kind === "catalogue" && <form className={styles.editor} aria-labelledby="obligation-catalogue-title" onSubmit={(event) => { event.preventDefault(); void saveConcept("label"); }}>
            <div className={styles.editorHeader}>
              <h3 id="obligation-catalogue-title" ref={formHeading} tabIndex={-1}>{addingConcept ? "Agregar concepto" : "Editar conceptos"}</h3>
              <button type="button" className={styles.secondary} disabled={locked} onClick={() => selectConcept(addingConcept ? "" : newConceptOption)}>
                {!addingConcept && <DashboardIcon name="plus" />}{addingConcept ? "Editar un concepto existente" : "Agregar concepto"}
              </button>
            </div>
            {!addingConcept && <p>Los nombres nuevos se muestran también en las obligaciones registradas. Al retirar un concepto del desplegable, sus pagos y comprobantes siguen en el historial.</p>}
            <fieldset disabled={locked}>
              {!addingConcept && <label>Concepto actual<select value={category} onChange={(event) => selectConcept(event.target.value)} required>
                <option value="">Selecciona un concepto</option>
                {categories.map((entry) => <option key={entry.id} value={entry.id}>{conceptOptionLabel(entry)}</option>)}
              </select></label>}
              <label>{addingConcept ? "Nombre del concepto" : "Nuevo nombre"}<input value={newLabel} onChange={(event) => setNewLabel(event.target.value)} maxLength={160} required disabled={!category} /></label>
            </fieldset>
            {formError && <p className={styles.error} role="alert">{formError}</p>}
            <div className={styles.formActions}>
              {selectedConcept && <button type="button" className={styles.secondary} onClick={() => void saveConcept("availability")} disabled={locked}>
                {selectedConcept.active ? "Retirar del desplegable" : "Restaurar en el desplegable"}
              </button>}
              <button type="button" className={styles.secondary} onClick={closeForm} disabled={locked}>Cancelar</button>
              <button type="submit" className={styles.primary} disabled={saving || (!pendingIntent && (!category || !newLabel.trim()))}>
                {saving ? "Guardando…" : pendingIntent ? "Reintentar guardado" : addingConcept ? "Guardar concepto" : "Guardar nombre"}
              </button>
            </div>
          </form>}

          {form && form.kind !== "catalogue" && <form className={styles.editor} aria-labelledby="obligation-form-title" onSubmit={saveForm}>
            <h3 id="obligation-form-title" ref={formHeading} tabIndex={-1}>
              {form.kind === "support"
                ? isPaid(form.item) ? "Agregar soportes de pago" : "Adjuntar soportes de pago"
                : obligationEditorText[form.kind].title}
            </h3>
            {form.kind === "edit-payment-date" ? <p>
              {obligationConceptLabel(form.item, categories)} · Fecha de pago actual{" "}
              {form.item.paidOn && <strong><time dateTime={form.item.paidOn}>{dateName(form.item.paidOn)}</time></strong>}
            </p> : form.kind === "edit-due-date" ? <p>
              {obligationConceptLabel(form.item, categories)} · Vencimiento actual{" "}
              <strong>{form.item.dueDate ? <time dateTime={form.item.dueDate}>{dateName(form.item.dueDate)}</time> : "Sin fecha"}</strong>
            </p> : form.kind === "edit-amount" ? <p>
              {obligationConceptLabel(form.item, categories)} · Valor actual <strong>{formatoPesos(form.item.amount)}</strong>
            </p> : form.kind === "create" ? <p>Registra el valor previsto para {monthText}.</p> : <p>
              {obligationConceptLabel(form.item, categories)} · {formatoPesos(form.item.amount)}. {form.item.paidOn
                ? <>Pagada el <time dateTime={form.item.paidOn}>{dateName(form.item.paidOn)}</time>.</>
                : "Al guardar los comprobantes, la obligación quedará pagada."}
            </p>}
            <fieldset disabled={locked}>
              {form.kind === "edit-payment-date" ? <label className={styles.singleField}>
                Nueva fecha de pago
                <input name="paidOn" type="date" min="1900-01-01" max={today}
                  value={dateDraft} onChange={(event) => setDateDraft(event.target.value)} required disabled={paymentDateUnavailable} />
              </label> : form.kind === "edit-due-date" ? <div className={styles.singleField}>
                <label>
                  Nueva fecha de vencimiento
                  <input ref={dueDateInput} name="dueDate" type="date" min="1900-01-01" max="2100-12-31"
                    value={dateDraft} onChange={(event) => setDateDraft(event.target.value)} />
                </label>
                <button type="button" className={styles.secondary} disabled={!dateDraft} onClick={() => {
                  setDateDraft("");
                  dueDateInput.current?.focus();
                }}>Quitar fecha</button>
              </div> : form.kind === "edit-amount" ? <label className={styles.singleField}>
                Nuevo valor en COP
                <input name="amount" inputMode="decimal" defaultValue={form.item.amount.toLocaleString("es-CO", { maximumFractionDigits: 2 })} required />
              </label> : form.kind === "create" ? <>
                <label>Concepto<select name="category" value={category} onChange={(event) => setCategory(event.target.value)} required>
                  <option value="">Selecciona un concepto</option>
                  {availableCategories.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
                  <option value="otro">Otro concepto</option>
                </select></label>
                {category === "otro" && <label>Nombre de la obligación<input name="concept" maxLength={160} required /></label>}
                <label>Valor en COP<input name="amount" inputMode="decimal" placeholder="125.000,50" required /></label>
                <label>Vencimiento (opcional)<input name="dueDate" type="date" min="1900-01-01" max="2100-12-31" /></label>
              </> : <>
                {!isPaid(form.item) && <label>Fecha de pago<input name="paidOn" type="date" defaultValue={today} min="1900-01-01" max={today} required /></label>}
                <div className={styles.uploadField}>
                  <span>Comprobantes PDF</span>
                  <input ref={receiptPicker} type="file" accept=".pdf,application/pdf" multiple hidden onChange={(event) => selectReceipts(event.currentTarget)} />
                  <button ref={receiptPickerButton} type="button" className={styles.secondary} aria-describedby="obligations-file-info" onClick={() => receiptPicker.current?.click()}>
                    <DashboardIcon name="document-add" />{selectedReceipts.length ? "Añadir más PDF" : "Seleccionar PDF"}
                  </button>
                  <small id="obligations-file-info">Hasta {MAX_OBLIGATION_RECEIPTS_PER_UPLOAD} PDF por guardado. Máximo 5 MB por archivo y {maxReceiptTotalMB} MB en total.</small>
                </div>
              </>}
            </fieldset>
            {form.kind === "support" && selectedReceipts.length > 0 && <ul className={styles.receiptList} aria-label="Comprobantes seleccionados">
              {selectedReceipts.map((file, index) => <li key={`${file.name}-${index}`}>
                <span>{file.name}</span>
                <button type="button" className={styles.secondary} disabled={locked} aria-label={`Quitar ${file.name} de la selección`} onClick={() => {
                  setSelectedReceipts((selected) => selected.filter((_, position) => position !== index));
                  setFormError("");
                  receiptPickerButton.current?.focus();
                }}>Quitar</button>
              </li>)}
            </ul>}
            {formError && <p className={styles.error} role="alert">{formError}</p>}
            <div className={styles.formActions}>
              <button type="button" className={styles.secondary} onClick={closeForm} disabled={locked}>Cancelar</button>
              <button type="submit" className={styles.primary} disabled={saving || paymentDateUnavailable || (form.kind === "support" && !selectedReceipts.length)}>
                {saving ? "Guardando…" : pendingIntent ? "Reintentar guardado" : form.kind === "support" ? "Guardar soportes" : obligationEditorText[form.kind].submit}
              </button>
            </div>
          </form>}

          {notice && <p className={styles.success} role="status">{notice}</p>}
          {!current && <p className={styles.empty} role="status">Consultando obligaciones…</p>}
          {current && "error" in current && <div className={styles.error} role="alert"><p>{current.error}</p><button type="button" className={styles.secondary} onClick={() => { setReport(null); setRefresh((value) => value + 1); }}>Reintentar</button></div>}
          {reportReady && (visible.length ? (
            <ul className={styles.entries}>
              {visible.map((item) => <ObligationRow key={item.id} item={item} concept={obligationConceptLabel(item, categories)} today={today} busy={!!form} onOpenForm={openForm} />)}
            </ul>
          ) : <div className={styles.empty}><DashboardIcon name={supports ? "document-search" : "calendar"} />
            <p>{supports && selectedFilter ? "No hay obligaciones para este concepto en el mes seleccionado." : "Todavía no hay obligaciones registradas para este mes."}</p>
            {supports && <Link href={`${path}?mes=${month}`}>Ir a obligaciones del mes</Link>}
          </div>)}
        </section>
      </main>
    </div>
  );
}
