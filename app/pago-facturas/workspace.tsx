"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import DashboardIcon from "@/app/dashboard/_components/dashboard-icon";
import { DashboardSidebar, type NavigationItem } from "@/app/dashboard/_components/operations-dashboard";
import { obligationsNavigation } from "@/app/dashboard/_components/obligations-navigation";
import { formatoPesos } from "@/lib/monthly-reports-view";
import { triggerLiveRefresh } from "@/lib/use-live-refresh";
import type { InvoiceDetail, InvoiceItem, InvoicePage, InvoicePageSize, InvoicePayment, InvoicePaymentAllocation, InvoiceProvider, InvoiceProviderOption, InvoiceReport } from "./types";
import InvoiceReminderStatus from "./reminder-status";
import styles from "./pago-facturas.module.css";

const navigation: NavigationItem[] = [
  { href: "/dashboard", icon: "home", label: "Inicio" },
  { href: "/ventas", icon: "sales", label: "Ventas" },
  { href: "/inventario", icon: "inventory", label: "Inventario" },
  { href: "/prestamos", icon: "loans", label: "Préstamos" },
  { href: "/caja", icon: "cash", label: "Caja" },
  obligationsNavigation,
  { href: "/dashboard/reportes", icon: "reports", label: "Reportes" },
  { href: "/dashboard/sedes", icon: "settings", label: "Configuración" },
];
const invoiceTabs = [
  { id: "pending", label: "Pendientes" },
  { id: "paid", label: "Pagadas" },
  { id: "deleted", label: "Eliminadas" },
] as const;
type InvoiceTab = (typeof invoiceTabs)[number]["id"];

const count = (value: number) => value.toLocaleString("es-CO");
const dateLabel = (value: string) => new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", day: "2-digit", month: "short", year: "numeric" }).format(new Date(`${value}T12:00:00Z`));
const monthLabel = (value: string) => new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", month: "long", year: "numeric" }).format(new Date(`${value}-01T12:00:00Z`));
const timeLabel = (value: string) => new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
const paidStatusLabel = (invoice: InvoiceItem) => (invoice.creditAmount ?? 0) > 0 && invoice.paidAmount === 0 ? "Liquidada con nota crédito" : "Pagada";
function moneyInput(value: string) {
  const compact = value.trim().replace(/[\s$]/g, "");
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/.test(compact)) return null;
  const amount = Number(compact.replace(/\./g, "").replace(",", "."));
  return Number.isFinite(amount) && amount > 0 && amount <= 999_999_999_999.99 ? amount : null;
}
function validDate(value: string) {
  if (!/^(?:19\d{2}|20\d{2}|2100)-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
async function readJson<T>(response: Response): Promise<T> {
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "No fue posible consultar las facturas.");
  return body as T;
}
class SaveError extends Error {
  constructor(message: string, public uncertain = false, public code = "") { super(message); }
}
type MutationIntent = { url: string; method: "POST" | "PATCH" | "DELETE"; body: Record<string, unknown>; receipt?: File };
async function mutateRecord(intent: MutationIntent) {
  let response: Response;
  let body: FormData | string = JSON.stringify(intent.body);
  if (intent.receipt) { body = new FormData(); body.append("payload", JSON.stringify(intent.body)); body.append("receipt", intent.receipt); }
  try { response = await fetch(intent.url, { method: intent.method, ...(intent.receipt ? {} : { headers: { "Content-Type": "application/json" } }), body }); }
  catch { throw new SaveError("No se pudo confirmar la respuesta. Reintenta el mismo registro para verificarlo sin duplicarlo.", true); }
  let result: { error?: string; code?: string; invoice?: InvoiceItem | InvoiceDetail; provider?: InvoiceProvider };
  try { result = await response.json(); }
  catch { throw new SaveError("La respuesta no pudo confirmarse. Reintenta el mismo registro.", true); }
  if (!response.ok) throw new SaveError(result.error || "No fue posible guardar. Intenta de nuevo.", response.status >= 500, result.code);
  if (intent.url.includes("/providers")) {
    if (!result.provider?.id || !result.provider.name) throw new SaveError("No fue posible confirmar el proveedor guardado. Reintenta el mismo registro.", true);
  } else if (!result.invoice?.id || !Number.isFinite(result.invoice.balance)) throw new SaveError("No fue posible confirmar los datos guardados. Reintenta el mismo registro.", true);
  if (intent.url.endsWith("/receipt")) {
    const paymentId = intent.url.split("/").at(-2);
    const invoice = result.invoice as InvoiceDetail | undefined;
    const receipt = Array.isArray(invoice?.payments) ? invoice.payments.find((payment) => String(payment.id) === paymentId)?.receipt : null;
    if (!receipt?.id || typeof receipt.filename !== "string" || !Number.isFinite(receipt.size) || receipt.size <= 0) throw new SaveError("No fue posible confirmar el comprobante guardado. Reintenta el mismo registro.", true);
  }
  triggerLiveRefresh("invoice-payments");
  return result;
}

function InvoiceDue({ invoice }: { invoice: InvoiceItem }) {
  const status = invoice.status === "PAGADA" ? "PAGADA" : invoice.dueStatus;
  const label = status === "VENCIDA" ? "Vencida" : status === "HOY" ? "Vence hoy" : status === "PROXIMA" ? "Próxima a vencer" : null;
  return <div className={styles.dueLine}><span>{invoice.dueDate ? `Vencimiento: ${dateLabel(invoice.dueDate)}` : "Vencimiento sin registrar"}</span>{label && <span className={`${styles.dueBadge} ${status === "VENCIDA" ? styles.overdueBadge : styles.upcomingBadge}`}>{label}</span>}</div>;
}

function SavedReceipt({ filename, href, label }: { filename: string; href: string; label: string }) {
  return <div className={styles.savedReceipt}>
    <span>{filename}</span>
    <a href={href} target="_blank" rel="noopener noreferrer" aria-label={label}>
      Descargar PDF<DashboardIcon name="arrow" className="h-4 w-4" />
    </a>
  </div>;
}

function SavedPaymentReceipt({ invoiceId, payment }: { invoiceId: number; payment: InvoicePayment }) {
  if (!payment.receipt) return null;
  return <SavedReceipt filename={payment.receipt.filename} href={`/api/pago-facturas/${invoiceId}/payments/${payment.id}/receipt`}
    label={`Descargar comprobante PDF del pago ${payment.id}`} />;
}

function InvoicePaymentHistory({ invoice, onAttach, onEdit }: {
  invoice: InvoiceDetail;
  onAttach?: (payment: InvoicePayment) => void;
  onEdit?: (payment: InvoicePayment) => void;
}) {
  return <section className={styles.paymentHistory} aria-label="Pagos de la factura">
    {invoice.payments.length ? <ol>{invoice.payments.map((payment) => (
      <li key={payment.id}>
        <div><time dateTime={payment.date}>{dateLabel(payment.date)}</time><strong>{formatoPesos(payment.amount)}</strong></div>
        {payment.reference && <p>{payment.reference}</p>}
        <small>Registrado por {payment.createdBy} · {timeLabel(payment.createdAt)}</small>
        <SavedPaymentReceipt invoiceId={invoice.id} payment={payment} />
        {(onEdit || (!payment.receipt && onAttach)) && <div className={styles.paymentHistoryActions}>
          {onEdit && <button type="button" className={styles.secondaryButton} onClick={() => onEdit(payment)} aria-label={`Editar abono del ${dateLabel(payment.date)} por ${formatoPesos(payment.amount)} (pago ${payment.id})`}>Editar abono</button>}
          {!payment.receipt && onAttach && <button type="button" className={styles.attachReceiptButton} onClick={() => onAttach(payment)} aria-label={`Adjuntar PDF al pago ${payment.id}`}>Adjuntar PDF</button>}
        </div>}
      </li>
    ))}</ol> : <p className={styles.emptyHistory}>Esta factura todavía no tiene pagos registrados.</p>}
  </section>;
}

function ReceiptInput({ file, error, disabled, required = false, forCreditNote = false, onChange }: {
  file: File | null; error: string; disabled: boolean; required?: boolean; forCreditNote?: boolean; onChange: (file: File | null) => void;
}) {
  const label = forCreditNote ? "PDF de la nota crédito (opcional)" : required ? "Comprobante PDF" : "Comprobante PDF (opcional)";
  const association = forCreditNote ? "esta nota crédito" : "este pago";
  return <div className={styles.receiptInput}>
    <label>
      {label}
      <input type="file" accept=".pdf,application/pdf" disabled={disabled} autoFocus={required}
        onChange={(event) => {
          const selected = event.currentTarget.files?.[0];
          if (selected) onChange(selected);
          event.currentTarget.value = "";
        }}
        aria-describedby={error ? "receipt-help receipt-error" : "receipt-help"} aria-invalid={Boolean(error)} />
    </label>
    <p id="receipt-help">{`Solo PDF, máximo 5 MB. Queda asociado a ${association}.`}</p>
    {file && <div className={styles.selectedReceipt}>
      <strong>{file.name}</strong>
      <span>{(file.size / 1024).toLocaleString("es-CO", { maximumFractionDigits: 1 })} KB</span>
    </div>}
    {(file || error) && <button type="button" className={styles.attachReceiptButton} disabled={disabled} onClick={() => onChange(null)}>Quitar archivo</button>}
    {error && <p id="receipt-error" className={styles.receiptError} role="alert">{error}</p>}
  </div>;
}

function InvoiceCreditNoteHistory({ invoice }: { invoice: InvoiceDetail }) {
  const notes = invoice.creditNotes ?? [];
  if (!notes.length) return null;
  return <section aria-label="Historial de notas crédito">
    <h3 className={styles.historyTitle}>Notas crédito ({count(notes.length)})</h3>
    <div className={styles.paymentHistory}>
      <ol>{notes.map((note) => <li key={note.id}>
        <div><span>Nota crédito {note.number} · <time dateTime={note.date}>{dateLabel(note.date)}</time></span><strong>{formatoPesos(note.amount)}</strong></div>
        {note.reason && <p>{note.reason}</p>}
        <small>Registrada por {note.createdBy} · {timeLabel(note.createdAt)}</small>
        {note.receipt && <SavedReceipt filename={note.receipt.filename}
          href={`/api/pago-facturas/${invoice.id}/credit-notes/${note.id}/receipt`}
          label={`Descargar PDF de la nota crédito ${note.number}`} />}
      </li>)}</ol>
    </div>
  </section>;
}

function InvoiceTable({ tab, page, loading, failed, onPage, onDetail, onRestore }: {
  tab: InvoiceTab; page?: InvoicePage | null; loading: boolean; failed: boolean;
  onPage: (page: number) => void;
  onDetail: (invoice: InvoiceItem, trigger: HTMLButtonElement) => void;
  onRestore: (invoice: InvoiceItem, trigger: HTMLButtonElement) => void;
}) {
  const pending = tab === "pending";
  const paid = tab === "paid";
  const group = invoiceTabs.find((item) => item.id === tab)!.label.toLowerCase();
  const dateHeading = pending ? "Vencimiento" : paid ? "Fecha de cierre" : "Fecha de factura";
  const amountHeading = pending ? "Saldo pendiente" : "Valor factura";

  return <section className={styles.column} aria-label={`Facturas ${group}`} aria-busy={loading}>
    {loading ? <div className={styles.empty} role="status"><DashboardIcon name="refresh" /><p>Cargando facturas…</p></div>
      : failed && !page ? <div className={styles.empty}><p>No fue posible cargar las facturas.</p></div>
      : page?.items.length ? <table className={styles.invoiceTable} role="table">
        <caption className={styles.srOnly}>Facturas {group}</caption>
        <thead role="rowgroup">
          <tr role="row">
            <th role="columnheader" scope="col">Proveedor / factura</th>
            <th role="columnheader" scope="col">{dateHeading}</th>
            <th role="columnheader" scope="col">{amountHeading}</th>
            <th role="columnheader" scope="col">Estado</th>
            <th role="columnheader" scope="col"><span className={styles.srOnly}>Acciones</span></th>
          </tr>
        </thead>
        <tbody role="rowgroup">{page.items.map((invoice) => {
          const date = pending ? invoice.dueDate : paid ? invoice.paidDate : invoice.date;
          const creditAmount = invoice.creditAmount ?? 0;
          const overdue = pending && invoice.dueStatus === "VENCIDA";
          const upcoming = pending && (invoice.dueStatus === "HOY" || invoice.dueStatus === "PROXIMA");
          const status = paid ? paidStatusLabel(invoice) : !pending ? "Eliminada" : overdue ? "Vencida"
            : invoice.dueStatus === "HOY" ? "Vence hoy" : upcoming ? "Próxima a vencer" : "Pendiente";
          const tone = paid ? styles.badgePaid : overdue ? styles.overdueBadge : upcoming ? styles.upcomingBadge : styles.badgePending;
          return <tr className={styles.invoice} key={invoice.id} role="row">
            <td className={styles.rowIdentity} role="cell">
              <strong>{invoice.provider}</strong><span className={styles.invoiceNumber}>Factura {invoice.number}</span>
            </td>
            <td role="cell"><span className={styles.cellLabel} aria-hidden="true">{dateHeading}</span>{date ? <time dateTime={date}>{dateLabel(date)}</time> : pending ? "Sin vencimiento" : "No disponible"}</td>
            <td className={styles.rowAmount} role="cell">
              <span className={styles.cellLabel} aria-hidden="true">{amountHeading}</span>
              <strong className={pending ? styles.pendingBalance : undefined}>{formatoPesos(pending ? invoice.balance : invoice.amount)}</strong>
              {paid && creditAmount > 0 && <span className={styles.rowCredit}>Notas crédito {formatoPesos(creditAmount)}</span>}
            </td>
            <td role="cell"><span className={`${styles.badge} ${tone}`}>{status}</span></td>
            <td className={styles.rowActions} role="cell">
              <button type="button" className={styles.detailButton} aria-label={`Ver detalle de factura ${invoice.number}`} onClick={(event) => onDetail(invoice, event.currentTarget)}>
                Ver detalle<DashboardIcon name="arrow" className="h-4 w-4" />
              </button>
              {tab === "deleted" && <button type="button" className={styles.secondaryButton} aria-label={`Restaurar factura ${invoice.number}`} onClick={(event) => onRestore(invoice, event.currentTarget)}>Restaurar</button>}
            </td>
          </tr>;
        })}</tbody>
      </table>
      : <div className={styles.empty}>
        <DashboardIcon name={paid ? "approvals" : "document"} />
        <strong>Sin facturas {group}</strong>
        <p>No hay resultados para los filtros consultados.</p>
      </div>}
    {page && page.pages > 1 && <footer className={styles.pagination}>
      <span>{count(page.total)} facturas · {page.pageSize} por página</span>
      <nav aria-label={`Páginas de facturas ${group}`}>
        <button type="button" aria-label={`Página anterior de ${group}`} disabled={loading || page.page <= 1} onClick={() => onPage(page.page - 1)}><DashboardIcon name="chevron" className="h-4 w-4 rotate-90" /></button>
        <span>Página {page.page} de {page.pages}</span>
        <button type="button" aria-label={`Página siguiente de ${group}`} disabled={loading || page.page >= page.pages} onClick={() => onPage(page.page + 1)}><DashboardIcon name="chevron" className="h-4 w-4 -rotate-90" /></button>
      </nav>
    </footer>}
  </section>;
}

type InvoiceDraft = { number: string; providerId: string; date: string; dueDate: string; amount: string };
type PaymentDraft = { date: string; mode: "partial" | "full"; amount: string; reference: string };
type PaymentAllocationDraft = { invoice: InvoiceItem; amount: string; unavailable?: boolean };
type AllocationQuery = { search: string; page: number };
type AllocationSearchResult = { query: AllocationQuery; page: InvoicePage; error?: never } | { query: AllocationQuery; page?: never; error: string };
type CreditNoteDraft = { number: string; date: string; amount: string; reason: string };
type InvoiceModalKind = "payment" | "credit" | "history" | "edit" | "delete" | "restore";
type Modal = { kind: "create" | "providers" } | { kind: InvoiceModalKind; invoice: InvoiceItem };

function allocationError({ invoice, amount, unavailable }: PaymentAllocationDraft) {
  if (unavailable) return "No se pudo confirmar el saldo. Actualiza las facturas o quita esta factura del pago.";
  if (invoice.deletedAt || invoice.status !== "PENDIENTE" || invoice.balance <= 0) return "La factura ya no está pendiente. Quítala del pago.";
  const parsed = moneyInput(amount);
  if (parsed === null || Math.round(parsed * 100) > Math.round(invoice.balance * 100)) return "Ingresa un importe mayor que cero y hasta el saldo pendiente.";
  return "";
}

function formattedPaymentTotal(amounts: number[]) {
  const hundred = BigInt(100);
  const cents = amounts.reduce((total, amount) => total + BigInt(Math.round(amount * 100)), BigInt(0));
  const remainder = cents % hundred;
  return `$ ${(cents / hundred).toLocaleString("es-CO")}${remainder ? `,${String(remainder).padStart(2, "0")}` : ""}`;
}

export default function InvoicePaymentsWorkspace({ today, userName }: { today: string; userName: string }) {
  const [activeTab, setActiveTab] = useState<InvoiceTab>("pending");
  const [filters, setFilters] = useState({ month: today.slice(0, 7), search: "", providerId: "" });
  const [applied, setApplied] = useState(filters);
  const [providerOptions, setProviderOptions] = useState<InvoiceProviderOption[]>([]);
  const [pageSize, setPageSize] = useState<InvoicePageSize>(20);
  const [pendingPage, setPendingPage] = useState(1);
  const [paidPage, setPaidPage] = useState(1);
  const [report, setReport] = useState<InvoiceReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [reload, setReload] = useState(0);
  const [notice, setNotice] = useState("");
  const [modal, setModal] = useState<Modal | null>(null);
  const [invoiceDraft, setInvoiceDraft] = useState<InvoiceDraft>({ number: "", providerId: "", date: today, dueDate: "", amount: "" });
  const [confirmedDelete, setConfirmedDelete] = useState(false);
  const [deletedPage, setDeletedPage] = useState(1);
  const [deletedReport, setDeletedReport] = useState<InvoicePage | null>(null);
  const [deletedLoading, setDeletedLoading] = useState(true);
  const [deletedError, setDeletedError] = useState("");
  const [providers, setProviders] = useState<InvoiceProvider[]>([]);
  const [providerLoading, setProviderLoading] = useState(false);
  const [providerError, setProviderError] = useState("");
  const [providerReload, setProviderReload] = useState(0);
  const [providerDraft, setProviderDraft] = useState({ name: "", mode: "create" as "create" | "edit" | "delete", provider: null as InvoiceProvider | null });
  const [paymentDraft, setPaymentDraft] = useState<PaymentDraft>({ date: today, mode: "full", amount: "", reference: "" });
  const [paymentAllocations, setPaymentAllocations] = useState<PaymentAllocationDraft[]>([]);
  const [allocationSearch, setAllocationSearch] = useState("");
  const [allocationQuery, setAllocationQuery] = useState<AllocationQuery | null>(null);
  const [allocationResult, setAllocationResult] = useState<AllocationSearchResult | null>(null);
  const [allocationsRefreshing, setAllocationsRefreshing] = useState(false);
  const [allocationNeedsReview, setAllocationNeedsReview] = useState(false);
  const [creditDraft, setCreditDraft] = useState<CreditNoteDraft>({ date: today, number: "", amount: "", reason: "" });
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [receiptError, setReceiptError] = useState("");
  const [attachmentPaymentId, setAttachmentPaymentId] = useState<number | string | null>(null);
  const [editingPaymentId, setEditingPaymentId] = useState<number | string | null>(null);
  const [historyNotice, setHistoryNotice] = useState("");
  const [detail, setDetail] = useState<InvoiceDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [detailReload, setDetailReload] = useState(0);
  const [saving, setSaving] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [formError, setFormError] = useState("");
  const [formCode, setFormCode] = useState("");
  const requestId = useRef("");
  const savedIntent = useRef<MutationIntent | null>(null);
  const submitLock = useRef(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pageTitleRef = useRef<HTMLHeadingElement>(null);
  const dialogTitleRef = useRef<HTMLHeadingElement>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const modalKind = modal?.kind;
  const modalOpen = Boolean(modal);
  const modalInvoiceId = modal && "invoice" in modal ? modal.invoice.id : null;
  const attachingReceipt = modalKind === "history" && attachmentPaymentId !== null;
  const editingPayment = modalKind === "history" && editingPaymentId !== null;
  const paymentToEdit = editingPayment ? detail?.payments.find((payment) => payment.id === editingPaymentId) : undefined;
  const detailCreditAmount = detail?.creditAmount ?? 0;
  // The stored balance has already deducted the notes. Add back only the payment being edited.
  const editablePaymentMaxCents = detail && paymentToEdit
    ? Math.round(detail.balance * 100) + Math.round(paymentToEdit.amount * 100)
    : 0;
  const locked = saving || uncertain || allocationsRefreshing;
  const reviewingAllocations = modalKind === "payment" && paymentAllocations.length > 0;
  const allocationSearchActive = modalKind === "payment" && Boolean(receiptFile) && allocationQuery !== null;
  const pendingAllocationResult = allocationResult?.query === allocationQuery ? allocationResult : null;
  const allocationPage = pendingAllocationResult?.page;
  const availableAllocationInvoices = allocationPage?.items.filter((invoice) =>
    invoice.id !== modalInvoiceId && invoice.status === "PENDIENTE" && invoice.balance > 0 && !invoice.deletedAt,
  ) ?? [];
  const allocationMonth = today.slice(0, 7);
  const paymentEditConflict = formCode === "STALE_VERSION" || formCode === "INVOICE_DELETED";
  const query = new URLSearchParams({
    month: applied.month, search: applied.search, pendingPage: String(pendingPage), paidPage: String(paidPage),
    providerId: applied.providerId, pageSize: String(pageSize),
  }).toString();
  const filterByMonth = activeTab !== "pending";
  const unapplied = (filterByMonth && filters.month !== applied.month) || filters.search.trim() !== applied.search || filters.providerId !== applied.providerId;
  const deletedQuery = new URLSearchParams({
    deleted: "1", month: applied.month, search: applied.search, page: String(deletedPage),
    providerId: applied.providerId, pageSize: String(pageSize),
  }).toString();
  const needsProviders = modalKind === "create" || modalKind === "edit" || modalKind === "providers";

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/pago-facturas?${query}`, { cache: "no-store", signal: controller.signal })
      .then(readJson<InvoiceReport>).then((value) => { if (!controller.signal.aborted) { setReport(value); if (value.providerOptions) setProviderOptions(value.providerOptions); setLoadError(""); } })
      .catch((error) => { if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : "No fue posible cargar las facturas."); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [query, reload]);

  useEffect(() => {
    if (!allocationSearchActive || !allocationQuery) return;
    const controller = new AbortController();
    const params = new URLSearchParams({
      month: allocationMonth, search: allocationQuery.search, pendingPage: String(allocationQuery.page), pageSize: "20",
    });
    fetch(`/api/pago-facturas?${params}`, { cache: "no-store", signal: controller.signal })
      .then(readJson<InvoiceReport>)
      .then(({ pending }) => {
        if (!controller.signal.aborted) setAllocationResult({ query: allocationQuery, page: pending });
      })
      .catch((error) => {
        if (!controller.signal.aborted) setAllocationResult({ query: allocationQuery, error: error instanceof Error ? error.message : "No fue posible buscar las facturas." });
      });
    return () => controller.abort();
  }, [allocationSearchActive, allocationMonth, allocationQuery]);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/pago-facturas?${deletedQuery}`, { cache: "no-store", signal: controller.signal })
      .then(readJson<InvoicePage>).then((value) => { if (!controller.signal.aborted) { setDeletedReport(value); setDeletedError(""); } })
      .catch((error) => { if (!controller.signal.aborted) setDeletedError(error instanceof Error ? error.message : "No fue posible consultar las facturas eliminadas."); })
      .finally(() => { if (!controller.signal.aborted) setDeletedLoading(false); });
    return () => controller.abort();
  }, [deletedQuery, reload]);

  useEffect(() => {
    if (!needsProviders) return;
    const controller = new AbortController();
    fetch("/api/pago-facturas/providers", { cache: "no-store", signal: controller.signal })
      .then(readJson<{ items: InvoiceProvider[] }>).then((value) => { if (!controller.signal.aborted) { setProviders(value.items); setProviderError(""); } })
      .catch((error) => { if (!controller.signal.aborted) setProviderError(error instanceof Error ? error.message : "No fue posible consultar los proveedores."); })
      .finally(() => { if (!controller.signal.aborted) setProviderLoading(false); });
    return () => controller.abort();
  }, [needsProviders, providerReload]);

  useEffect(() => {
    if (!modalOpen) return;
    const dialog = dialogRef.current;
    dialog?.showModal();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { dialog?.close(); document.body.style.overflow = overflow; };
  }, [modalOpen]);

  useEffect(() => {
    if (!modalKind) return;
    if (dialogRef.current) dialogRef.current.scrollTop = 0;
    dialogTitleRef.current?.focus({ preventScroll: true });
  }, [modalKind, attachingReceipt, editingPayment]);

  useEffect(() => {
    if (!modalInvoiceId) return;
    const controller = new AbortController();
    fetch(`/api/pago-facturas/${modalInvoiceId}`, { cache: "no-store", signal: controller.signal })
      .then(readJson<{ invoice: InvoiceDetail }>).then((value) => { if (!controller.signal.aborted) { setDetail(value.invoice); setDetailError(""); if (modalKind === "edit") setInvoiceDraft({ number: value.invoice.number, providerId: value.invoice.providerId ? String(value.invoice.providerId) : "legacy", date: value.invoice.date, dueDate: value.invoice.dueDate || "", amount: value.invoice.amount.toLocaleString("es-CO", { maximumFractionDigits: 2 }) }); } })
      .catch((error) => { if (!controller.signal.aborted) setDetailError(error instanceof Error ? error.message : "No fue posible consultar la factura."); })
      .finally(() => { if (!controller.signal.aborted) setDetailLoading(false); });
    return () => controller.abort();
  }, [modalInvoiceId, modalKind, detailReload]);

  function refreshReport() {
    setLoading(true); setLoadError("");
    setDeletedLoading(true); setDeletedError("");
    setReload((value) => value + 1);
  }
  function applyFilters(event: FormEvent) {
    event.preventDefault();
    const month = filterByMonth ? filters.month : applied.month;
    if (!/^(?:19\d{2}|20\d{2}|2100)-(?:0[1-9]|1[0-2])$/.test(month)) return;
    setApplied({ month, search: filters.search.trim(), providerId: filters.providerId });
    setPendingPage(1); setPaidPage(1); setDeletedPage(1); setDeletedReport(null); setReport(null); setNotice(""); refreshReport();
  }
  function changePage(kind: InvoiceTab, page: number) {
    if (kind === "deleted") {
      setDeletedPage(page); setDeletedLoading(true); setDeletedError("");
      return;
    }
    if (kind === "pending") setPendingPage(page); else setPaidPage(page);
    setLoading(true); setLoadError("");
  }
  function changePageSize(size: InvoicePageSize) {
    if (size === pageSize) return;
    setPageSize(size);
    setPendingPage(1); setPaidPage(1); setDeletedPage(1);
    setReport(null); setDeletedReport(null);
    refreshReport();
  }
  function tabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex: number;
    switch (event.key) {
      case "ArrowLeft": nextIndex = (index + invoiceTabs.length - 1) % invoiceTabs.length; break;
      case "ArrowRight": nextIndex = (index + 1) % invoiceTabs.length; break;
      case "Home": nextIndex = 0; break;
      case "End": nextIndex = invoiceTabs.length - 1; break;
      default: return;
    }
    event.preventDefault();
    const tab = invoiceTabs[nextIndex].id;
    setActiveTab(tab);
    event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(`#invoice-tab-${tab}`)?.focus();
  }
  function resetIntent() { requestId.current = crypto.randomUUID(); savedIntent.current = null; setFormError(""); setFormCode(""); }
  function openCreate(trigger: HTMLButtonElement) {
    triggerRef.current = trigger; resetIntent(); setUncertain(false);
    setInvoiceDraft({ number: "", providerId: "", date: today, dueDate: "", amount: "" });
    setProviderLoading(true); setProviderError("");
    setModal({ kind: "create" });
  }
  function openInvoice(kind: InvoiceModalKind, invoice: InvoiceItem, trigger?: HTMLButtonElement) {
    if (locked) return;
    if (trigger) triggerRef.current = trigger;
    resetIntent(); setUncertain(false); setDetail(null); setDetailError(""); setDetailLoading(true);
    setReceiptFile(null); setReceiptError(""); setAttachmentPaymentId(null); setEditingPaymentId(null); setHistoryNotice("");
    setPaymentAllocations([]); setAllocationSearch(""); setAllocationQuery(null); setAllocationResult(null); setAllocationNeedsReview(false);
    setConfirmedDelete(false); if (kind === "edit") { setProviderLoading(true); setProviderError(""); }
    if (kind === "credit") setCreditDraft({ date: today, number: "", amount: "", reason: "" });
    setPaymentDraft({ date: today, mode: "full", amount: "", reference: "" }); setModal({ kind, invoice });
  }
  function openProviders(trigger: HTMLButtonElement) { triggerRef.current = trigger; resetIntent(); setNotice(""); setUncertain(false); setConfirmedDelete(false); setProviderDraft({ name: "", mode: "create", provider: null }); setProviderLoading(true); setProviderError(""); setModal({ kind: "providers" }); }
  function selectProviderAction(mode: "create" | "edit" | "delete", provider: InvoiceProvider | null = null) { if (locked) return; resetIntent(); setConfirmedDelete(false); setProviderDraft({ mode, provider, name: provider?.name || "" }); }
  function refreshProviders() { if (locked) return; resetIntent(); setConfirmedDelete(false); setProviderDraft({ mode: "create", provider: null, name: "" }); setProviderLoading(true); setProviderError(""); setProviderReload((value) => value + 1); }
  function closeModal() {
    if (locked) return;
    dialogRef.current?.close(); setModal(null); restoreFocus();
  }
  function restoreFocus() { if (triggerRef.current?.isConnected) triggerRef.current.focus({ preventScroll: true }); else pageTitleRef.current?.focus({ preventScroll: true }); }
  function refreshInvoice() {
    if (locked) return;
    resetIntent(); setConfirmedDelete(false); setDetailLoading(true); setDetailError(""); setDetail(null); setDetailReload((value) => value + 1);
    if (reviewingAllocations) {
      setAllocationsRefreshing(true);
      if (allocationQuery) setAllocationQuery({ ...allocationQuery });
      void Promise.allSettled(paymentAllocations.map(({ invoice }) =>
        fetch(`/api/pago-facturas/${invoice.id}`, { cache: "no-store" }).then(readJson<{ invoice: InvoiceDetail }>),
      )).then((results) => {
        setPaymentAllocations(paymentAllocations.map((draft, index) => {
          const result = results[index];
          return result.status === "fulfilled" && result.value.invoice?.id === draft.invoice.id
            ? { invoice: result.value.invoice, amount: draft.amount }
            : { ...draft, unavailable: true };
        }));
        setAllocationNeedsReview(false);
      }).finally(() => setAllocationsRefreshing(false));
    }
  }
  function updateInvoice(patch: Partial<InvoiceDraft>) { if (!locked) { resetIntent(); setInvoiceDraft((value) => ({ ...value, ...patch })); } }
  function updatePayment(patch: Partial<PaymentDraft>) { if (!locked) { resetIntent(); setPaymentDraft((value) => ({ ...value, ...patch })); } }
  function updateCredit(patch: Partial<CreditNoteDraft>) { if (!locked) { resetIntent(); setCreditDraft((value) => ({ ...value, ...patch })); } }
  function updateReceipt(file: File | null) {
    if (locked) return;
    resetIntent(); setReceiptError("");
    if (file && (!/\.pdf$/i.test(file.name) || (file.type && file.type !== "application/pdf"))) { setReceiptError("Selecciona un archivo PDF."); return; }
    if (file && (file.size === 0 || file.size > 5 * 1024 * 1024)) { setReceiptError("El PDF debe tener contenido y no superar 5 MB."); return; }
    setReceiptFile(file);
    if (!file) setAllocationQuery(null);
  }
  function addPaymentAllocation(invoice: InvoiceItem) {
    if (locked || !receiptFile || invoice.id === modalInvoiceId || invoice.status !== "PENDIENTE" || invoice.balance <= 0 || invoice.deletedAt) return;
    resetIntent();
    setPaymentAllocations((items) => items.some((item) => item.invoice.id === invoice.id) ? items
      : [...items, { invoice, amount: invoice.balance.toLocaleString("es-CO", { maximumFractionDigits: 2 }) }]);
  }
  function updatePaymentAllocation(invoiceId: number, amount: string | null) {
    if (locked) return;
    resetIntent();
    setPaymentAllocations((items) => amount === null
      ? items.filter((item) => item.invoice.id !== invoiceId)
      : items.map((item) => item.invoice.id === invoiceId ? { ...item, amount } : item));
  }
  function beginAttachment(payment: InvoicePayment) { if (locked || payment.receipt) return; resetIntent(); setAttachmentPaymentId(payment.id); setReceiptFile(null); setReceiptError(""); setHistoryNotice(""); }
  function beginPaymentEdit(payment: InvoicePayment) {
    if (locked || !detail || detail.deletedAt) return;
    resetIntent();
    setHistoryNotice("");
    setPaymentDraft({
      date: payment.date,
      mode: "partial",
      amount: payment.amount.toLocaleString("es-CO", { maximumFractionDigits: 2 }),
      reference: payment.reference ?? "",
    });
    setEditingPaymentId(payment.id);
  }
  function backToHistory() { if (locked) return; resetIntent(); setAttachmentPaymentId(null); setEditingPaymentId(null); setReceiptFile(null); setReceiptError(""); }

  async function submitForm(event: FormEvent) {
    event.preventDefault();
    if (!modal || (modal.kind === "history" && !attachingReceipt && !editingPayment) || saving || allocationsRefreshing || submitLock.current) return;
    let intent = uncertain ? savedIntent.current : null;
    if (!intent) {
      if (editingPayment) {
        if (!detail || detailLoading || detailError || detail.deletedAt || !paymentToEdit || paymentEditConflict) return;
        if (!validDate(paymentDraft.date)) { setFormError("Selecciona una fecha de pago válida."); return; }
        const amount = moneyInput(paymentDraft.amount);
        if (amount === null || Math.round(amount * 100) > editablePaymentMaxCents) {
          setFormError(`El valor corregido del abono debe ser mayor que cero y no superar ${formatoPesos(editablePaymentMaxCents / 100)}.`);
          return;
        }
        intent = {
          url: `/api/pago-facturas/${detail.id}/payments/${paymentToEdit.id}`,
          method: "PATCH",
          body: { requestId: requestId.current, version: detail.version, date: paymentDraft.date, amount, reference: paymentDraft.reference.trim() || null },
        };
      } else if (attachingReceipt) {
        if (!detail || detailLoading || detailError) return;
        const payment = detail.payments.find((item) => item.id === attachmentPaymentId);
        if (!payment || payment.receipt) { setFormError("Este pago no está disponible para adjuntar un comprobante. Actualiza el historial."); return; }
        if (receiptError) return;
        if (!receiptFile) { setReceiptError("Selecciona el PDF del comprobante."); return; }
        intent = { url: `/api/pago-facturas/${detail.id}/payments/${payment.id}/receipt`, method: "POST", body: { requestId: requestId.current }, receipt: receiptFile };
      } else if (modal.kind === "providers") {
        if (providerLoading || providerError) return;
        if (providerDraft.mode === "delete" && !confirmedDelete) { setFormError("Confirma la eliminación del proveedor."); return; }
        if (providerDraft.mode !== "delete" && !providerDraft.name.trim()) { setFormError("Indica el nombre del proveedor."); return; }
        const existing = providerDraft.provider;
        intent = { url: `/api/pago-facturas/providers${existing ? `/${existing.id}` : ""}`, method: providerDraft.mode === "delete" ? "DELETE" : existing ? "PATCH" : "POST", body: { requestId: requestId.current, ...(existing ? { version: existing.version } : {}), ...(providerDraft.mode === "delete" ? {} : { name: providerDraft.name.trim() }) } };
      } else if (modal.kind === "create" || modal.kind === "edit") {
        if (providerLoading || providerError || (modal.kind === "edit" && (!detail || detailLoading || detailError || detail.deletedAt))) return;
        const amount = moneyInput(invoiceDraft.amount);
        const selectedProvider = providers.find((item) => item.active && String(item.id) === invoiceDraft.providerId);
        const retainedProvider = modal.kind === "edit" && detail && invoiceDraft.providerId === (detail.providerId ? String(detail.providerId) : "legacy");
        if (!invoiceDraft.number.trim() || (!selectedProvider && !retainedProvider)) { setFormError("Indica el número de factura y el proveedor."); return; }
        if (!validDate(invoiceDraft.date)) { setFormError("Selecciona una fecha de factura válida."); return; }
        if (invoiceDraft.dueDate && (!validDate(invoiceDraft.dueDate) || invoiceDraft.dueDate < invoiceDraft.date)) { setFormError("El vencimiento debe ser una fecha válida igual o posterior a la fecha de la factura."); return; }
        if (amount === null) { setFormError("Escribe un valor mayor que cero, con máximo dos decimales. Ejemplo: 1.250.000,50."); return; }
        if (modal.kind === "edit" && detail) {
          const appliedCents = Math.round(detail.paidAmount * 100) + Math.round(detailCreditAmount * 100);
          if (Math.round(amount * 100) < appliedCents) {
            setFormError(detailCreditAmount > 0 ? `El valor de la factura no puede ser menor que los ${formatoPesos(appliedCents / 100)} aplicados entre abonos y notas crédito.` : `El valor de la factura no puede ser menor que los ${formatoPesos(detail.paidAmount)} ya abonados.`);
            return;
          }
        }
        const providerBody = invoiceDraft.providerId === "legacy" ? { provider: detail?.provider } : { providerId: Number(invoiceDraft.providerId) };
        intent = { url: modal.kind === "edit" ? `/api/pago-facturas/${detail!.id}` : "/api/pago-facturas", method: modal.kind === "edit" ? "PATCH" : "POST", body: { requestId: requestId.current, ...(modal.kind === "edit" ? { version: detail!.version } : {}), number: invoiceDraft.number.trim(), ...providerBody, date: invoiceDraft.date, dueDate: invoiceDraft.dueDate || null, amount } };
      } else if (modal.kind === "credit") {
        if (creditFieldsUnavailable || !detail || receiptError) return;
        const number = creditDraft.number.trim();
        const amount = moneyInput(creditDraft.amount);
        if (!number) { setFormError("Indica el número de la nota crédito."); return; }
        if (!validDate(creditDraft.date)) { setFormError("Selecciona una fecha válida para la nota crédito."); return; }
        if (amount === null || Math.round(amount * 100) > Math.round(detail.balance * 100)) {
          setFormError(`El valor de la nota crédito debe ser mayor que cero y no superar el saldo de ${formatoPesos(detail.balance)}.`);
          return;
        }
        const reason = creditDraft.reason.trim();
        intent = { url: `/api/pago-facturas/${detail.id}/credit-notes`, method: "POST", body: {
          requestId: requestId.current, version: detail.version, date: creditDraft.date, number, amount, ...(reason ? { reason } : {}),
        }, ...(receiptFile ? { receipt: receiptFile } : {}) };
      } else if (modal.kind === "payment") {
        if (!detail || detailLoading || detailError || detail.balance <= 0 || detail.deletedAt) return;
        if (receiptError) return;
        if (!validDate(paymentDraft.date)) { setFormError("Selecciona una fecha de pago válida."); return; }
        const amount = moneyInput(paymentDraft.amount);
        if (paymentDraft.mode === "partial" && (amount === null || Math.round(amount * 100) > Math.round(detail.balance * 100))) { setFormError(`El abono debe ser mayor que cero y no superar el saldo de ${formatoPesos(detail.balance)}.`); return; }
        const allocations: InvoicePaymentAllocation[] = [];
        if (paymentAllocations.length) {
          if (!receiptFile) { setFormError("Adjunta el PDF del pago para aplicar el mismo comprobante a varias facturas."); return; }
          if (allocationNeedsReview) { setFormError("Actualiza las facturas y revisa los saldos antes de registrar el pago."); return; }
          for (const draft of paymentAllocations) {
            const error = allocationError(draft);
            if (error) { setFormError(`Factura ${draft.invoice.number} · ${error}`); return; }
            allocations.push({ invoiceId: draft.invoice.id, version: draft.invoice.version, amount: moneyInput(draft.amount)! });
          }
        }
        intent = { url: `/api/pago-facturas/${detail.id}/payments`, method: "POST", body: {
          requestId: requestId.current, version: detail.version, date: paymentDraft.date, mode: paymentDraft.mode,
          ...(paymentDraft.mode === "partial" ? { amount } : {}), reference: paymentDraft.reference.trim() || null,
          ...(allocations.length ? { allocations } : {}),
        }, ...(receiptFile ? { receipt: receiptFile } : {}) };
      } else {
        if (!detail || detailLoading || detailError) return;
        if (modal.kind === "delete" && !confirmedDelete) { setFormError("Confirma la eliminación de la factura."); return; }
        intent = { url: `/api/pago-facturas/${detail.id}${modal.kind === "restore" ? "/restore" : ""}`, method: modal.kind === "delete" ? "DELETE" : "POST", body: { requestId: requestId.current, version: detail.version } };
      }
      savedIntent.current = intent;
    }
    submitLock.current = true;
    setSaving(true); setFormError(""); setFormCode("");
    try {
      const result = await mutateRecord(intent);
      setUncertain(false); savedIntent.current = null;
      if (modal.kind === "providers") {
        setProviderOptions((items) => [...items.filter((item) => item.id !== result.provider!.id), result.provider!].sort((a, b) => a.name.localeCompare(b.name, "es-CO")));
        setNotice(`Proveedor ${result.provider!.name} ${providerDraft.mode === "delete" ? "eliminado del catálogo activo" : "guardado"}.`);
        setProviderDraft({ mode: "create", name: "", provider: null }); setConfirmedDelete(false); resetIntent(); setProviderLoading(true); setProviderReload((value) => value + 1); return;
      }
      const invoice = result.invoice!;
      if (editingPayment) {
        setModal({ kind: "history", invoice });
        setEditingPaymentId(null);
        setHistoryNotice(`Abono actualizado. Saldo pendiente ${formatoPesos(invoice.balance)}.`);
        resetIntent();
        setDetail(null); setDetailError(""); setDetailLoading(true);
        setDetailReload((value) => value + 1);
        refreshReport();
        return;
      }
      if (attachingReceipt) { setDetail(invoice as InvoiceDetail); setAttachmentPaymentId(null); setReceiptFile(null); setReceiptError(""); setHistoryNotice("Comprobante PDF guardado."); resetIntent(); return; }
      if (modal.kind === "credit") {
        if (invoice.status === "PAGADA" && invoice.paidDate) {
          const month = invoice.paidDate.slice(0, 7);
          setActiveTab("paid");
          setFilters((value) => ({ ...value, month }));
          setApplied((value) => ({ ...value, month }));
          setPaidPage(1);
          setNotice(`Nota crédito ${intent.body.number} registrada. La factura ${invoice.number} quedó en Pagadas de ${monthLabel(month)}.`);
        } else {
          setNotice(`Nota crédito ${intent.body.number} registrada en la factura ${invoice.number}. Saldo ${formatoPesos(invoice.balance)}.`);
        }
        dialogRef.current?.close(); setModal(null); pageTitleRef.current?.focus({ preventScroll: true }); refreshReport(); return;
      }
      if (modal.kind === "payment" && Array.isArray(intent.body.allocations)) {
        setNotice(`Pago registrado en ${count(intent.body.allocations.length + 1)} facturas con el mismo comprobante.`);
        dialogRef.current?.close(); setModal(null); pageTitleRef.current?.focus({ preventScroll: true }); refreshReport(); return;
      }
      const legacyPaymentDates = [...(detail?.payments.map(payment => payment.date) || []), ...(modal.kind === "payment" && typeof intent.body.date === "string" ? [intent.body.date] : [])].filter(validDate).sort();
      const paidDate = invoice.paidDate === undefined ? detail?.paidDate || legacyPaymentDates.at(-1) || null : invoice.paidDate;
      const paidLocation = paidDate ? `Disponible en pagadas de ${monthLabel(paidDate.slice(0, 7))}.` : "La fecha de pago está pendiente de confirmar.";
      setNotice(modal.kind === "create" ? `Factura ${invoice.number} registrada con fecha ${dateLabel(invoice.date)}.` : modal.kind === "edit" ? `Factura ${invoice.number} actualizada. Sus pagos se conservan.${invoice.status === "PAGADA" ? ` ${paidLocation}` : ""}` : modal.kind === "delete" ? `Factura ${invoice.number} eliminada del reporte. Puedes restaurarla en Facturas eliminadas.` : modal.kind === "restore" ? `Factura ${invoice.number} restaurada${invoice.status === "PAGADA" ? `. ${paidLocation}` : " en pendientes."}` : invoice.status === "PAGADA" ? `Factura pagada: ${invoice.number}. ${paidLocation}` : `Abono registrado: ${invoice.number} · saldo ${formatoPesos(invoice.balance)}.`);
      dialogRef.current?.close(); setModal(null); pageTitleRef.current?.focus({ preventScroll: true }); refreshReport();
    } catch (error) {
      setUncertain(error instanceof SaveError && error.uncertain);
      setFormCode(error instanceof SaveError ? error.code : "");
      setFormError(error instanceof Error ? error.message : "No fue posible guardar el registro.");
      if (reviewingAllocations && error instanceof SaveError
        && ["STALE_VERSION", "INVOICE_DELETED", "ALREADY_PAID", "OVERPAYMENT", "NOT_FOUND"].includes(error.code)) setAllocationNeedsReview(true);
    } finally { submitLock.current = false; setSaving(false); }
  }

  const modalInvoice = detail || (modal && "invoice" in modal ? modal.invoice : null);
  const modalCreditAmount = modalInvoice?.creditAmount ?? 0;
  const partialAmount = moneyInput(paymentDraft.amount);
  const creditAmount = moneyInput(creditDraft.amount);
  const projectedBalance = detail ? paymentDraft.mode === "full" ? 0 : partialAmount === null ? null : (Math.round(detail.balance * 100) - Math.round(partialAmount * 100)) / 100 : null;
  const primaryPaymentAmount = detail && projectedBalance !== null && projectedBalance >= 0
    ? paymentDraft.mode === "full" ? detail.balance : partialAmount
    : null;
  const groupPaymentTotal = reviewingAllocations && !allocationNeedsReview && primaryPaymentAmount !== null
    && primaryPaymentAmount > 0 && paymentAllocations.every((draft) => !allocationError(draft))
    ? formattedPaymentTotal([primaryPaymentAmount, ...paymentAllocations.map((draft) => moneyInput(draft.amount)!)])
    : "—";
  const balanceAfterCredit = detail && creditAmount !== null ? (Math.round(detail.balance * 100) - Math.round(creditAmount * 100)) / 100 : null;
  const heading = editingPayment ? "Editar abono" : attachingReceipt ? "Adjuntar comprobante PDF" : modal?.kind === "create" ? "Nueva factura" : modal?.kind === "payment" ? "Registrar pago" : modal?.kind === "credit" ? "Registrar nota crédito" : modal?.kind === "edit" ? "Editar factura" : modal?.kind === "delete" ? "Eliminar factura" : modal?.kind === "restore" ? "Restaurar factura" : modal?.kind === "providers" ? "Gestionar proveedores" : "Detalle de factura";
  const invoiceFieldsLocked = locked || providerLoading || Boolean(providerError) || (modal?.kind === "edit" && (detailLoading || Boolean(detailError) || !detail));
  const freshDetailUnavailable = detailLoading || Boolean(detailError) || !detail;
  const creditFieldsUnavailable = freshDetailUnavailable || !detail || detail.balance <= 0 || Boolean(detail.deletedAt) || paymentEditConflict;
  const paymentEditFieldsLocked = locked || freshDetailUnavailable || !paymentToEdit || Boolean(detail?.deletedAt) || paymentEditConflict;
  const editedBalance = partialAmount === null ? null : (editablePaymentMaxCents - Math.round(partialAmount * 100)) / 100;
  const historySubform = attachingReceipt || editingPayment;
  const submitLabel = uncertain ? editingPayment ? "Reintentar edición" : modal?.kind === "payment" ? "Reintentar pago" : "Reintentar registro" : editingPayment ? "Guardar cambios" : attachingReceipt ? "Guardar comprobante" : modal?.kind === "create" ? "Registrar factura" : modal?.kind === "edit" ? "Guardar cambios" : modal?.kind === "delete" ? "Eliminar factura" : modal?.kind === "restore" ? "Restaurar factura" : modal?.kind === "credit" ? "Registrar nota crédito" : modal?.kind === "providers" ? providerDraft.mode === "delete" ? "Eliminar proveedor" : providerDraft.mode === "edit" ? "Guardar proveedor" : "Crear proveedor" : "Registrar pago";
  const attachmentPayment = detail?.payments.find((payment) => payment.id === attachmentPaymentId);

  const activePage = activeTab === "deleted" ? deletedReport : report?.[activeTab];
  const activeLoading = activeTab === "deleted" ? deletedLoading : loading;
  const activeError = activeTab === "deleted" ? deletedError : loadError;
  const tabTotals = { pending: report?.pending.total, paid: report?.paid.total, deleted: deletedReport?.total };
  const paidPeriod = monthLabel(report?.paidMonth || applied.month);
  const summary = report?.summary;
  const reportCreditAmount = summary?.creditAmount ?? 0;

  return <div className={styles.shell}>
    <DashboardSidebar includeCierre={true} activeHref="/pago-facturas" coverageLabel="Administración central" items={navigation} />
    <div className={styles.workspace}><main className={styles.main}>
      <header className={styles.header}>
        <div>
          <nav className={styles.breadcrumb} aria-label="Ruta de navegación">
            <Link href="/dashboard">Inicio</Link><DashboardIcon name="chevron" className="h-3 w-3 -rotate-90" /><span aria-current="page">Pago de facturas</span>
          </nav>
          <h1 ref={pageTitleRef} tabIndex={-1}>Pago de facturas</h1>
          <p>Control de facturas, abonos y pagos.</p>
        </div>
        <div className={styles.headerActions}>
          <span className={styles.identity}><DashboardIcon name="user" />{userName}</span>
          <button type="button" className={styles.secondaryButton} onClick={(event) => openProviders(event.currentTarget)}>Gestionar proveedores</button>
          <button type="button" className={styles.primaryButton} onClick={(event) => openCreate(event.currentTarget)}><DashboardIcon name="plus" />Nueva factura</button>
        </div>
      </header>

      {loadError && <div className={styles.error} role="alert">
        <p>{loadError}{report && " Se conservan los últimos datos consultados."}</p>
        <button type="button" className={styles.secondaryButton} onClick={refreshReport} disabled={loading}>Reintentar</button>
      </div>}
      <section className={`${styles.metrics} ${reportCreditAmount > 0 ? styles.metricsWithCredits : ""}`} aria-label="Resumen de facturas consultadas" aria-busy={loading}>
        <article>
          <span className={styles.metricIcon}><DashboardIcon name="document" /></span>
          <div><h3>Total facturas</h3><strong>{summary ? formatoPesos(summary.totalAmount) : "—"}</strong><p>Pendientes de todos los meses y pagadas en {paidPeriod}</p></div>
        </article>
        <article>
          <span className={`${styles.metricIcon} ${styles.paidIcon}`}><DashboardIcon name="check" /></span>
          <div><h3>Abonado</h3><strong>{summary ? formatoPesos(summary.paidAmount) : "—"}</strong><p>De pendientes de todos los meses y pagadas en {paidPeriod}</p></div>
        </article>
        {reportCreditAmount > 0 && <article>
          <span className={styles.metricIcon}><DashboardIcon name="document" /></span>
          <div><h3>Notas crédito</h3><strong>{formatoPesos(reportCreditAmount)}</strong><p>De pendientes de todos los meses y pagadas en {paidPeriod}</p></div>
        </article>}
        <article className={styles.mainMetric}>
          <span className={styles.metricIcon}><DashboardIcon name="clock" /></span>
          <div><h3>Saldo pendiente</h3><strong>{summary ? formatoPesos(summary.balance) : "—"}</strong><p>Pendientes de todos los meses</p></div>
        </article>
      </section>
      <div className={styles.tabs} role="tablist" aria-label="Estado de facturas">
        {invoiceTabs.map(({ id, label }, index) => (
          <button key={id} type="button" role="tab" id={`invoice-tab-${id}`} aria-controls="invoice-results"
            aria-selected={activeTab === id} tabIndex={activeTab === id ? 0 : -1}
            onClick={() => setActiveTab(id)} onKeyDown={(event) => tabKeyDown(event, index)}>
            {label}<span className={styles.countBadge}>{tabTotals[id] === undefined ? "—" : count(tabTotals[id])}</span>
          </button>
        ))}
      </div>
      <div className={styles.tabPanel} role="tabpanel" id="invoice-results" aria-labelledby={`invoice-tab-${activeTab}`}>
        <form className={styles.filters} onSubmit={applyFilters}>
          {filterByMonth && <label>
            {activeTab === "paid" ? "Mes de pago" : "Mes de factura"}
            <input type="month" value={filters.month} min="1900-01" max="2100-12" required onChange={(event) => setFilters((value) => ({ ...value, month: event.target.value }))} />
          </label>}
          <label>Proveedor
            <select value={filters.providerId} disabled={loading && !providerOptions.length} onChange={(event) => setFilters((value) => ({ ...value, providerId: event.target.value }))}>
              <option value="">Todos los proveedores</option>
              {filters.providerId && !providerOptions.some((provider) => String(provider.id) === filters.providerId) && <option value={filters.providerId}>Proveedor seleccionado (#{filters.providerId})</option>}
              {providerOptions.map((provider) => <option key={provider.id} value={String(provider.id)}>{provider.name}{provider.active ? "" : " (inactivo)"}</option>)}
            </select>
          </label>
          <label className={styles.search}>Buscar factura o proveedor
            <span className={styles.filterInput}>
              <DashboardIcon name="search" />
              <input type="search" value={filters.search} maxLength={160} placeholder="Número de factura o proveedor" onChange={(event) => setFilters((value) => ({ ...value, search: event.target.value }))} />
            </span>
          </label>
          <label className={styles.pageSize}>Registros por página
            <select value={pageSize} onChange={(event) => changePageSize(event.target.value === "50" ? 50 : 20)}>
              <option value={20}>20</option>
              <option value={50}>50</option>
            </select>
          </label>
          <button type="submit" className={styles.secondaryButton} disabled={loading}>Consultar</button>
          <p className={styles.filterNote}>
            {activeTab === "pending" ? "Pendientes de todos los meses." : activeTab === "paid" ? `Pagadas por fecha de cierre en ${paidPeriod}.` : `Eliminadas por fecha de factura en ${monthLabel(applied.month)}.`}
            {unapplied && <span>Filtros sin aplicar · pulsa Consultar.</span>}
          </p>
        </form>

        {notice && <p className={styles.notice} role="status">{notice}</p>}
        {activeTab === "pending" && summary && typeof summary.overdueCount === "number" && typeof summary.dueSoonCount === "number" &&
          <div className={styles.dueSummary} aria-label="Resumen de vencimientos">
            <span className={styles.overdueSummary}><strong>{count(summary.overdueCount)}</strong> {summary.overdueCount === 1 ? "vencida" : "vencidas"}</span>
            <span><strong>{count(summary.dueSoonCount)}</strong> {summary.dueSoonCount === 1 ? "vence" : "vencen"} hoy o en los próximos 7 días</span>
          </div>}
        {activeTab === "paid" && Boolean(summary?.undatedPaidCount) && <p className={styles.help} role="status">{count(summary!.undatedPaidCount!)} factura(s) pagada(s) sin fecha de pago confirmada. Verifica su historial para incluirlas en el mes correspondiente.</p>}
        {activeTab === "deleted" && deletedError && <div className={styles.error} role="alert">
          <p>{deletedError}{deletedReport && " Se conservan los últimos datos consultados."}</p>
          <button type="button" className={styles.secondaryButton} onClick={refreshReport} disabled={deletedLoading}>Reintentar consulta de eliminadas</button>
        </div>}
        <InvoiceTable tab={activeTab} page={activePage?.pageSize === pageSize ? activePage : undefined} loading={activeLoading} failed={Boolean(activeError)}
          onPage={(page) => changePage(activeTab, page)}
          onDetail={(invoice, trigger) => openInvoice("history", invoice, trigger)}
          onRestore={(invoice, trigger) => openInvoice("restore", invoice, trigger)} />
      </div>
      <InvoiceReminderStatus />
    </main></div>

    {modal && <dialog ref={dialogRef} className={styles.dialog} aria-labelledby="invoice-dialog-title" aria-describedby="invoice-dialog-context" onCancel={(event) => { event.preventDefault(); closeModal(); }} onClose={() => { setModal(null); restoreFocus(); }}>
      <header className={styles.dialogHeader}><div><p>Pago de facturas</p><h2 id="invoice-dialog-title" ref={dialogTitleRef} tabIndex={-1}>{heading}</h2><span id="invoice-dialog-context">{modal.kind === "create" ? "Registra la factura con su fecha real" : modal.kind === "providers" ? "Catálogo de proveedores para tus facturas" : `${modalInvoice?.provider} · Factura ${modalInvoice?.number}`}</span></div><button type="button" className={styles.closeButton} disabled={locked} aria-label="Cerrar ventana" onClick={closeModal}><DashboardIcon name="close" /></button></header>
      {"invoice" in modal && <>
        <dl className={`${styles.detailAmounts} ${modalCreditAmount > 0 ? styles.detailAmountsWithCredits : ""}`}>
          <div><dt>Valor factura</dt><dd>{formatoPesos(modalInvoice?.amount ?? 0)}</dd></div>
          <div><dt>Abonado</dt><dd>{formatoPesos(modalInvoice?.paidAmount ?? 0)}</dd></div>
          {modalCreditAmount > 0 && <div><dt>Notas crédito</dt><dd>{formatoPesos(modalCreditAmount)}</dd></div>}
          <div><dt>Saldo</dt><dd>{formatoPesos(modalInvoice?.balance ?? 0)}</dd></div>
        </dl>
        {detailLoading && <p role="status" className={styles.help}>Consultando el estado actual de la factura…</p>}
        {detailError && <div className={styles.error} role="alert"><p>{detailError}</p><button type="button" className={styles.secondaryButton} onClick={refreshInvoice} disabled={locked}>Reintentar consulta</button></div>}
        {detail?.deletedAt && modal.kind !== "restore" && <p className={styles.help}>Esta factura está eliminada del reporte. Se conserva su historial.</p>}
      </>}
      {needsProviders && <>{providerLoading && <p role="status" className={styles.help}>Consultando proveedores…</p>}{providerError && <div className={styles.error} role="alert"><p>{providerError}</p><button type="button" className={styles.secondaryButton} onClick={refreshProviders} disabled={locked}>Reintentar proveedores</button></div>}</>}
      {modal.kind === "history" && !historySubform ? <>
        {!freshDetailUnavailable && detail && <>
          <div className={styles.invoiceDetailMeta}>
            <p>Fecha de la factura: <strong>{dateLabel(detail.date)}</strong></p>
            {detail.status === "PAGADA" && <p>{detailCreditAmount > 0 ? "Fecha de cierre:" : "Fecha de pago completo:"} <strong>{detail.paidDate ? dateLabel(detail.paidDate) : "No disponible"}</strong></p>}
            <InvoiceDue invoice={detail} />
            <span className={`${styles.badge} ${detail.status === "PAGADA" ? styles.badgePaid : styles.badgePending}`}>{detail.status === "PAGADA" ? paidStatusLabel(detail) : detail.paidAmount > 0 ? "Abono parcial" : "Pendiente"}</span>
          </div>
          <div className={styles.detailActions}>
            {detail.deletedAt ? <button type="button" className={styles.secondaryButton} onClick={() => openInvoice("restore", detail)}>Restaurar factura</button> : <>
              {detail.balance > 0 && <button type="button" className={styles.primaryButton} onClick={() => openInvoice("payment", detail)}>Abonar / pagar</button>}
              {detail.balance > 0 && <button type="button" className={styles.secondaryButton} onClick={() => openInvoice("credit", detail)}>Agregar nota crédito</button>}
              <button type="button" className={styles.secondaryButton} aria-label={`Editar factura ${detail.number}`} onClick={() => openInvoice("edit", detail)}>Editar</button>
              <button type="button" className={styles.dangerButton} aria-label={`Eliminar factura ${detail.number}`} onClick={() => openInvoice("delete", detail)}>Eliminar</button>
            </>}
          </div>
          <h3 className={styles.historyTitle}>Historial de pagos ({count(detail.paymentCount)})</h3>
          {historyNotice && <p className={styles.catalogNotice} role="status">{historyNotice}</p>}
          <InvoicePaymentHistory invoice={detail} onAttach={beginAttachment} onEdit={detail.deletedAt ? undefined : beginPaymentEdit} />
          <InvoiceCreditNoteHistory invoice={detail} />
        </>}
        <footer className={styles.dialogFooter}><button type="button" className={styles.secondaryButton} onClick={closeModal}>Cerrar</button></footer>
      </> : <form onSubmit={submitForm} noValidate>
        {editingPayment ? <div className={styles.paymentForm}>
          <div className={styles.formGrid}>
            <label>Fecha del pago<input type="date" value={paymentDraft.date} min="1900-01-01" max="2100-12-31" disabled={paymentEditFieldsLocked} onChange={(event) => updatePayment({ date: event.target.value })} /></label>
            <label>Valor del abono (COP)<input type="text" inputMode="decimal" value={paymentDraft.amount} disabled={paymentEditFieldsLocked} onChange={(event) => updatePayment({ amount: event.target.value })} /></label>
            <label className={styles.fullField}>Referencia o comprobante (opcional)<input value={paymentDraft.reference} maxLength={200} disabled={paymentEditFieldsLocked} onChange={(event) => updatePayment({ reference: event.target.value })} /></label>
          </div>
          {detail && paymentToEdit && <div className={styles.attachmentContext}>
            <p>Pago del {dateLabel(paymentToEdit.date)} · <strong>{formatoPesos(paymentToEdit.amount)}</strong></p>
            {paymentToEdit.reference && <p>Referencia registrada: {paymentToEdit.reference}</p>}
            <SavedPaymentReceipt invoiceId={detail.id} payment={paymentToEdit} />
          </div>}
          {!freshDetailUnavailable && !paymentToEdit && <p className={styles.help}>Este abono ya no está disponible. Vuelve al historial para revisar los pagos.</p>}
          <div className={styles.balancePreview}><span>Saldo después del cambio</span><strong>{freshDetailUnavailable || paymentEditConflict || editedBalance === null || editedBalance < 0 ? "—" : formatoPesos(editedBalance)}</strong></div>
        </div> : attachingReceipt ? <><div className={styles.attachmentContext}>{attachmentPayment && <p>Pago del {dateLabel(attachmentPayment.date)} · <strong>{formatoPesos(attachmentPayment.amount)}</strong></p>}<p>{attachmentPayment?.receipt ? "Este pago ya tiene un comprobante guardado. Vuelve al historial para descargarlo." : "El comprobante quedará asociado a este pago. Una vez guardado, se conserva sin reemplazarlo."}</p></div><ReceiptInput file={receiptFile} error={receiptError} disabled={locked || freshDetailUnavailable || Boolean(attachmentPayment?.receipt)} required onChange={updateReceipt} /></> : modal.kind === "create" || modal.kind === "edit" ? <>
          <div className={styles.formGrid}>
            <label className={styles.fullField}>Proveedor<select value={invoiceDraft.providerId} disabled={invoiceFieldsLocked} onChange={(event) => updateInvoice({ providerId: event.target.value })} autoFocus><option value="">Selecciona un proveedor</option>{modal.kind === "edit" && detail && <option value={detail.providerId ? String(detail.providerId) : "legacy"}>{detail.provider}{!providers.some((provider) => provider.id === detail.providerId && provider.active) ? " (actual · fuera del catálogo activo)" : " (actual)"}</option>}{providers.filter((provider) => provider.active && !(modal.kind === "edit" && provider.id === detail?.providerId)).map((provider) => <option key={provider.id} value={String(provider.id)}>{provider.name}</option>)}</select></label>
            {!providerLoading && !providerError && !providers.some((provider) => provider.active) && <p className={styles.fullField}>Agrega un proveedor desde Gestionar proveedores antes de registrar una factura.</p>}
            <label>Número de factura<input value={invoiceDraft.number} maxLength={160} disabled={invoiceFieldsLocked} onChange={(event) => updateInvoice({ number: event.target.value })} /></label>
            <label>Fecha de la factura<input type="date" value={invoiceDraft.date} min="1900-01-01" max="2100-12-31" disabled={invoiceFieldsLocked} onChange={(event) => updateInvoice({ date: event.target.value })} /></label>
            <label>Vencimiento (opcional)<input type="date" value={invoiceDraft.dueDate} min={invoiceDraft.date || "1900-01-01"} max="2100-12-31" disabled={invoiceFieldsLocked} onChange={(event) => updateInvoice({ dueDate: event.target.value })} /></label>
            <label>Valor de la factura (COP)<input type="text" inputMode="decimal" value={invoiceDraft.amount} placeholder="Ej. 1.250.000" disabled={invoiceFieldsLocked} onChange={(event) => updateInvoice({ amount: event.target.value })} /></label>
          </div>{modal.kind === "edit" && <p className={styles.help}>{detailCreditAmount > 0 ? "El valor mínimo es la suma de los abonos y las notas crédito aplicadas. Se conserva el historial de la factura." : "Los pagos registrados se conservan. El valor no puede ser menor que lo abonado. La fecha de la factura se conserva por separado del mes de pago."}</p>}
        </> : modal.kind === "providers" ? <>
          {notice && <p className={styles.catalogNotice} role="status">{notice}</p>}
          <section className={styles.providerCatalog} aria-label="Proveedores activos">{!providerLoading && !providerError && (providers.some((provider) => provider.active) ? <ul>{providers.filter((provider) => provider.active).map((provider) => <li key={provider.id}><strong>{provider.name}</strong><div><button type="button" disabled={locked} aria-label={`Editar proveedor ${provider.name}`} onClick={() => selectProviderAction("edit", provider)}>Editar</button><button type="button" className={styles.deleteLink} disabled={locked} aria-label={`Eliminar proveedor ${provider.name}`} onClick={() => selectProviderAction("delete", provider)}>Eliminar</button></div></li>)}</ul> : <p>No hay proveedores activos. Registra el primero.</p>)}</section>
          {providerDraft.mode === "delete" ? <div className={styles.confirmation}><h3>Eliminar {providerDraft.provider?.name}</h3><p>Dejará de estar disponible para nuevas facturas. Las facturas y pagos existentes conservan su proveedor.</p><label><input type="checkbox" checked={confirmedDelete} disabled={locked || providerLoading} onChange={(event) => { resetIntent(); setConfirmedDelete(event.target.checked); }} />Confirmo eliminar este proveedor</label></div> : <div className={styles.formGrid}><label className={styles.fullField}>Nombre del proveedor<input value={providerDraft.name} maxLength={160} disabled={locked || providerLoading || Boolean(providerError)} onChange={(event) => { if (!locked) { resetIntent(); setProviderDraft((value) => ({ ...value, name: event.target.value })); } }} placeholder="Nombre o razón social" autoFocus /></label></div>}
          {providerDraft.mode !== "create" && <div className={styles.catalogReset}><button type="button" className={styles.secondaryButton} disabled={locked} onClick={() => selectProviderAction("create")}>Cancelar selección / nuevo proveedor</button></div>}
        </> : modal.kind === "delete" || modal.kind === "restore" ? <>
          <div className={styles.confirmation}><h3>{modal.kind === "delete" ? "Retirar esta factura del reporte" : "Volver a incluir esta factura"}</h3><p>{modal.kind === "delete" ? "Se retirará de los totales y de las columnas del mes. Sus pagos se conservan y podrás restaurarla en Facturas eliminadas." : "La factura volverá a pendientes o al mes de su pago completo, con todos sus pagos y el saldo actual."}</p>{detail && !freshDetailUnavailable && <p><strong>{count(detail.paymentCount)} pagos registrados</strong> · {formatoPesos(detail.paidAmount)} abonados.</p>}{modal.kind === "delete" && <label><input type="checkbox" checked={confirmedDelete} disabled={locked || freshDetailUnavailable} onChange={(event) => { resetIntent(); setConfirmedDelete(event.target.checked); }} />Confirmo eliminar esta factura del reporte</label>}</div>
          {!freshDetailUnavailable && detail && <><InvoicePaymentHistory invoice={detail} /><InvoiceCreditNoteHistory invoice={detail} /></>}
        </> : modal.kind === "credit" ? <>
          <div className={styles.formGrid}>
            <label>Número de nota crédito<input value={creditDraft.number} maxLength={160} disabled={locked || creditFieldsUnavailable} onChange={(event) => updateCredit({ number: event.target.value })} autoFocus /></label>
            <label>Fecha de la nota crédito<input type="date" value={creditDraft.date} min="1900-01-01" max="2100-12-31" disabled={locked || creditFieldsUnavailable} onChange={(event) => updateCredit({ date: event.target.value })} /></label>
            <label>Valor de la nota crédito (COP)<input type="text" inputMode="decimal" value={creditDraft.amount} disabled={locked || creditFieldsUnavailable} onChange={(event) => updateCredit({ amount: event.target.value })} /></label>
            <label className={styles.fullField}>Motivo (opcional)<input value={creditDraft.reason} maxLength={500} disabled={locked || creditFieldsUnavailable} onChange={(event) => updateCredit({ reason: event.target.value })} /></label>
          </div>
          <ReceiptInput file={receiptFile} error={receiptError} disabled={locked || creditFieldsUnavailable} forCreditNote onChange={updateReceipt} />
          <div className={styles.balancePreview}><span>Saldo después de la nota crédito</span><strong>{creditFieldsUnavailable || balanceAfterCredit === null || balanceAfterCredit < 0 ? "—" : formatoPesos(balanceAfterCredit)}</strong></div>
          {!freshDetailUnavailable && detail?.balance === 0 && <p className={styles.help}>Esta factura ya está en Pagadas.</p>}
        </> : <div className={styles.paymentForm}>
          <fieldset className={styles.paymentMode} disabled={locked || freshDetailUnavailable || Boolean(detail?.deletedAt)}><legend>Tipo de pago</legend><label><input type="radio" name="payment-mode" checked={paymentDraft.mode === "full"} onChange={() => updatePayment({ mode: "full" })} />Pagar saldo completo</label><label><input type="radio" name="payment-mode" checked={paymentDraft.mode === "partial"} onChange={() => updatePayment({ mode: "partial" })} />Abono parcial</label></fieldset>
          <div className={styles.formGrid}><label>Fecha del pago<input type="date" value={paymentDraft.date} min="1900-01-01" max="2100-12-31" disabled={locked || freshDetailUnavailable || Boolean(detail?.deletedAt)} onChange={(event) => updatePayment({ date: event.target.value })} autoFocus /></label>{paymentDraft.mode === "partial" ? <label>Valor del abono (COP)<input type="text" inputMode="decimal" value={paymentDraft.amount} placeholder="Valor a registrar" disabled={locked || freshDetailUnavailable || Boolean(detail?.deletedAt)} onChange={(event) => updatePayment({ amount: event.target.value })} /></label> : <div className={styles.fullPayment}><span>Valor del pago</span><strong>{detailLoading || !detail ? "—" : formatoPesos(detail.balance)}</strong></div>}<label className={styles.fullField}>Referencia o comprobante (opcional)<input value={paymentDraft.reference} maxLength={200} disabled={locked || freshDetailUnavailable || Boolean(detail?.deletedAt)} onChange={(event) => updatePayment({ reference: event.target.value })} placeholder="Número de transferencia o comprobante" /></label></div>
          <ReceiptInput file={receiptFile} error={receiptError} disabled={locked || freshDetailUnavailable || Boolean(detail?.deletedAt)} onChange={updateReceipt} />
          {(receiptFile || reviewingAllocations) && <section className={styles.paymentAllocations} aria-label="Otras facturas del pago">
            <div className={styles.allocationHeader}>
              <h3>Otras facturas del pago</h3>
              <button type="button" className={styles.secondaryButton} aria-expanded={allocationSearchActive}
                aria-controls={allocationSearchActive ? "invoice-allocation-search" : undefined}
                disabled={locked || freshDetailUnavailable || !receiptFile || Boolean(detail?.deletedAt)}
                onClick={() => setAllocationQuery(allocationSearchActive ? null : { search: allocationSearch.trim(), page: 1 })}>
                {allocationSearchActive ? "Ocultar búsqueda" : "Añadir otras facturas"}
              </button>
            </div>
            {reviewingAllocations && !receiptFile && <p className={styles.allocationError} role="status">Adjunta un PDF para pagar las facturas seleccionadas con el mismo comprobante.</p>}
            {allocationSearchActive && allocationQuery && <div id="invoice-allocation-search" className={styles.allocationSearchPanel}>
              <div className={styles.allocationSearch}>
                <label>Buscar otra factura
                  <input type="search" value={allocationSearch} maxLength={160} placeholder="Número de factura o proveedor" disabled={locked}
                    onChange={(event) => setAllocationSearch(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        setAllocationQuery({ search: allocationSearch.trim(), page: 1 });
                      }
                    }} />
                </label>
                <button type="button" className={styles.secondaryButton} disabled={locked}
                  onClick={() => setAllocationQuery({ search: allocationSearch.trim(), page: 1 })}>Buscar</button>
              </div>
              {!pendingAllocationResult && <p role="status">Buscando facturas pendientes…</p>}
              {pendingAllocationResult?.error && <p className={styles.allocationError} role="alert">{pendingAllocationResult.error}</p>}
              {allocationPage && <>
                <ul className={styles.allocationList} aria-label="Facturas encontradas">
                  {availableAllocationInvoices.map((invoice) => {
                    const included = paymentAllocations.some((entry) => entry.invoice.id === invoice.id);
                    return <li key={invoice.id}>
                      <div className={styles.allocationInvoice}><strong>Factura {invoice.number}</strong><span>{invoice.provider}</span></div>
                      <span className={styles.allocationBalance}>Saldo {formatoPesos(invoice.balance)}</span>
                      <button type="button" className={styles.secondaryButton} disabled={locked || included}
                        aria-label={included ? undefined : `Añadir factura ${invoice.number} de ${invoice.provider}`}
                        onClick={() => addPaymentAllocation(invoice)}>{included ? "Incluida" : "Añadir"}</button>
                    </li>;
                  })}
                </ul>
                {!availableAllocationInvoices.length && <p role="status">No hay otras facturas pendientes en esta página.</p>}
                {allocationPage.pages > 1 && <nav className={styles.allocationPages} aria-label="Páginas de facturas para el pago">
                  <button type="button" className={styles.secondaryButton} disabled={locked || allocationPage.page <= 1}
                    onClick={() => setAllocationQuery({ ...allocationQuery, page: allocationPage.page - 1 })}>Anterior</button>
                  <span>Página {allocationPage.page} de {allocationPage.pages}</span>
                  <button type="button" className={styles.secondaryButton} disabled={locked || allocationPage.page >= allocationPage.pages}
                    onClick={() => setAllocationQuery({ ...allocationQuery, page: allocationPage.page + 1 })}>Siguiente</button>
                </nav>}
              </>}
            </div>}
            {reviewingAllocations && <>
              <ul className={styles.allocationList} aria-label="Otras facturas seleccionadas">
                {paymentAllocations.map((draft) => {
                  const { invoice, amount } = draft;
                  const issue = allocationError(draft);
                  return <li key={invoice.id}>
                    <div className={styles.allocationInvoice}><strong>Factura {invoice.number}</strong><span>{invoice.provider}</span><span>Saldo {formatoPesos(invoice.balance)}</span></div>
                    <label>Valor a aplicar (COP)
                      <input inputMode="decimal" value={amount} disabled={locked} aria-invalid={Boolean(issue)}
                        aria-label={`Valor para factura ${invoice.number} de ${invoice.provider} (COP)`}
                        aria-describedby={issue ? `allocation-error-${invoice.id}` : undefined}
                        onChange={(event) => updatePaymentAllocation(invoice.id, event.target.value)} />
                    </label>
                    <button type="button" className={styles.secondaryButton} disabled={locked}
                      aria-label={`Quitar factura ${invoice.number} de ${invoice.provider} del pago`}
                      onClick={() => updatePaymentAllocation(invoice.id, null)}>Quitar</button>
                    {issue && <p className={styles.allocationError} id={`allocation-error-${invoice.id}`}>{issue}</p>}
                  </li>;
                })}
              </ul>
              {(allocationNeedsReview || paymentAllocations.some((draft) => draft.unavailable)) && <button type="button"
                className={styles.secondaryButton} disabled={locked} onClick={refreshInvoice}>Actualizar facturas y revisar</button>}
              {allocationsRefreshing && <p role="status">Actualizando los saldos de las facturas…</p>}
            </>}
          </section>}
          <div className={styles.balancePreview}><span>{reviewingAllocations ? "Saldo de la factura principal después del pago" : "Saldo después del pago"}</span><strong>{detailLoading || projectedBalance === null || projectedBalance < 0 ? "—" : formatoPesos(projectedBalance)}</strong></div>
          {reviewingAllocations && <div className={styles.balancePreview}><span>Total del pago · {count(paymentAllocations.length + 1)} facturas</span><strong>{groupPaymentTotal}</strong></div>}
          <p className={styles.help}>Este registro no realiza una transferencia bancaria.</p>{!detailLoading && detail?.balance === 0 && <p className={styles.help}>La factura ya está pagada.</p>}
        </div>}
        {formError && <div className={styles.formError} role="alert"><p>{formError}</p>{((formCode === "STALE_VERSION" && !reviewingAllocations) || attachingReceipt || (editingPayment && paymentEditConflict)) && modal.kind !== "create" && <button type="button" className={styles.secondaryButton} onClick={modal.kind === "providers" ? refreshProviders : refreshInvoice} disabled={locked}>{modal.kind === "providers" ? "Actualizar proveedores y revisar" : "Actualizar factura y revisar"}</button>}</div>}
        {uncertain && <p className={styles.help}>Los datos se conservan para reintentar exactamente el mismo registro.</p>}
        <footer className={styles.dialogFooter}>
          <button type="button" className={styles.secondaryButton} disabled={locked} onClick={historySubform ? backToHistory : closeModal}>{historySubform ? "Volver al historial" : modal.kind === "providers" ? "Cerrar" : "Cancelar"}</button>
          <button type="submit" className={styles.primaryButton} disabled={saving || allocationsRefreshing || (!uncertain && (modal.kind === "create" || modal.kind === "edit" ? invoiceFieldsLocked || (modal.kind === "edit" && Boolean(detail?.deletedAt)) : modal.kind === "providers" ? providerLoading || Boolean(providerError) || (providerDraft.mode === "delete" && !confirmedDelete) : editingPayment ? paymentEditFieldsLocked : modal.kind === "credit" ? creditFieldsUnavailable : freshDetailUnavailable || (attachingReceipt && (!attachmentPayment || Boolean(attachmentPayment.receipt))) || (modal.kind === "payment" && (!detail || detail.balance <= 0 || Boolean(detail.deletedAt) || (reviewingAllocations && allocationNeedsReview))) || (modal.kind === "delete" && (!confirmedDelete || Boolean(detail?.deletedAt))) || (modal.kind === "restore" && !detail?.deletedAt)))}>{saving ? "Guardando…" : submitLabel}</button>
        </footer>
      </form>}
    </dialog>}
  </div>;
}
