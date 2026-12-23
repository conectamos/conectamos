export type InvoiceItem = {
  id: number;
  number: string;
  provider: string;
  providerId?: number | null;
  date: string;
  paidDate?: string | null;
  dueDate?: string | null;
  dueStatus?: "SIN_FECHA" | "AL_DIA" | "PROXIMA" | "HOY" | "VENCIDA" | "PAGADA";
  deletedAt?: string | null;
  deletedBy?: string | null;
  amount: number;
  paidAmount: number;
  creditAmount?: number;
  balance: number;
  status: "PENDIENTE" | "PAGADA";
  paymentCount: number;
  version: number;
};

export type InvoiceProvider = { id: number; name: string; version: number; active: boolean };
export type InvoiceProviderOption = Pick<InvoiceProvider, "id" | "name" | "active">;

export type InvoicePayment = {
  id: number | string;
  date: string;
  amount: number;
  reference: string | null;
  createdBy: string;
  createdAt: string;
  receipt?: { id: string; filename: string; size: number } | null;
};

export type InvoiceCreditNote = {
  id: number;
  number: string;
  date: string;
  amount: number;
  reason: string | null;
  createdBy: string;
  createdAt: string;
  receipt?: { id: string; filename: string; size: number } | null;
};

export type InvoicePaymentAllocation = { invoiceId: number; version: number; amount: number };

export type InvoiceDetail = InvoiceItem & { payments: InvoicePayment[]; creditNotes?: InvoiceCreditNote[] };

export type InvoicePageSize = 20 | 50;

export type InvoicePage = {
  items: InvoiceItem[];
  page: number;
  pageSize: 10 | InvoicePageSize;
  total: number;
  pages: number;
  providerOptions?: InvoiceProviderOption[];
};

export type InvoiceReport = {
  month: string;
  pendingScope: "ALL_MONTHS";
  paidMonth: string;
  today: string;
  providerOptions?: InvoiceProviderOption[];
  summary: {
    invoiceCount: number;
    totalAmount: number;
    paidAmount: number;
    creditAmount?: number;
    balance: number;
    pendingCount: number;
    paidCount: number;
    overdueCount?: number;
    dueSoonCount?: number;
    undatedPaidCount?: number;
  };
  pending: InvoicePage;
  paid: InvoicePage;
};
