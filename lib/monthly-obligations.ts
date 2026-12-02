import { createHash, randomUUID } from "node:crypto";
import prisma from "@/lib/prisma";
import { esAdministradorCentral } from "@/lib/access-control";
import { getDateKeyInColombia } from "@/lib/credit-date-utils";
import { InvoicePaymentsError } from "@/lib/invoice-payments";
import { validateInvoiceReceiptFile } from "@/lib/invoice-receipt-files";
import { obligationCategories, type MonthlyObligation, type MonthlyObligationCategory } from "@/lib/monthly-obligation-types";
import { decimalProveedorACentavos } from "@/lib/proveedores-pagos";

type Session = {
  id: number;
  perfilId?: number | null;
  perfilNombre?: string | null;
  nombre?: string | null;
  usuario?: string | null;
  rolNombre?: unknown;
  perfilTipo?: unknown;
};

type ObligationRow = Omit<MonthlyObligation, "amount" | "receipt"> & {
  amountCents: bigint;
  receiptFilename: string | null;
  receiptSize: number | null;
};

type StoredObligation = ObligationRow & {
  createRequestHash: string;
  supportRequestId: string | null;
  supportRequestHash: string | null;
};

type DefaultObligationCategory = (typeof obligationCategories)[number];

export function assertMonthlyObligationsAccess(session: Session | null | undefined): asserts session is Session {
  if (!session) throw new InvoicePaymentsError("No autenticado.", 401, "UNAUTHENTICATED");
  if (!esAdministradorCentral(session) || !Number.isSafeInteger(session.id) || session.id <= 0) {
    throw new InvoicePaymentsError("Solo el administrador central puede gestionar las obligaciones.", 403, "FORBIDDEN");
  }
}

function actorName(session: Session) {
  return session.perfilNombre || session.nombre || session.usuario || `Administrador ${session.id}`;
}

function record(value: unknown, allowed: string[]) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((key) => !allowed.includes(key))) {
    throw new InvoicePaymentsError("La solicitud contiene datos no permitidos.");
  }
  return value as Record<string, unknown>;
}

function conceptName(value: unknown) {
  const name = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  if (!name || name.length > 160 || /[\x00-\x1f\x7f]/.test(name)) {
    throw new InvoicePaymentsError("El nombre del concepto debe tener entre 1 y 160 caracteres.");
  }
  return name;
}

async function categoryWithOverride(entry: DefaultObligationCategory): Promise<MonthlyObligationCategory> {
  const [name] = await prisma.$queryRaw<MonthlyObligationCategory[]>`
    SELECT "id", "label", "version" FROM "MonthlyObligationCategoryName" WHERE "id" = ${entry.id}
  `;
  return name ?? { ...entry, version: 0 };
}

export async function listMonthlyObligationCategories(session: Session | null) {
  assertMonthlyObligationsAccess(session);
  const names = await prisma.$queryRaw<MonthlyObligationCategory[]>`
    SELECT "id", "label", "version" FROM "MonthlyObligationCategoryName"
  `;
  const byId = new Map(names.map((name) => [name.id, name]));
  return obligationCategories.map((entry) => byId.get(entry.id) ?? { ...entry, version: 0 });
}

export async function renameMonthlyObligationCategory(value: unknown, session: Session | null) {
  assertMonthlyObligationsAccess(session);
  const input = record(value, ["id", "label", "version"]);
  const entry = obligationCategories.find((option) => option.id === input.id);
  if (!entry) throw new InvoicePaymentsError("Selecciona un concepto del catálogo.");
  const label = conceptName(input.label);
  const version = input.version;
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 0 || version > 2_147_483_647) {
    throw new InvoicePaymentsError("Actualiza el catálogo antes de guardar el nombre.");
  }

  const current = await categoryWithOverride(entry);
  if (current.label === label) return current;

  if (current.version === version) {
    const [updated] = await prisma.$queryRaw<MonthlyObligationCategory[]>`
      INSERT INTO "MonthlyObligationCategoryName" ("id", "label", "version", "updatedById")
      VALUES (${entry.id}, ${label}, 1, ${session.id})
      ON CONFLICT ("id") DO UPDATE SET
        "label" = EXCLUDED."label", "version" = "MonthlyObligationCategoryName"."version" + 1,
        "updatedById" = EXCLUDED."updatedById", "updatedAt" = NOW()
      WHERE "MonthlyObligationCategoryName"."version" = ${version}
      RETURNING "id", "label", "version"
    `;
    if (updated) return updated;
    const latest = await categoryWithOverride(entry);
    if (latest.label === label) return latest;
  }

  throw new InvoicePaymentsError("El concepto cambió. Actualiza el catálogo y revisa el nombre antes de guardar.", 409, "STALE_VERSION");
}

function requestKey(value: unknown) {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{7,159}$/.test(value)) {
    throw new InvoicePaymentsError("No fue posible identificar este intento de guardado.");
  }
  return value;
}

function monthKey(value: unknown) {
  if (typeof value !== "string" || !/^(?:19\d{2}|20\d{2}|2100)-(?:0[1-9]|1[0-2])$/.test(value)) {
    throw new InvoicePaymentsError("Selecciona un mes válido.");
  }
  return value;
}

function dateKey(value: unknown, label: string) {
  if (typeof value !== "string" || !/^(?:19\d{2}|20\d{2}|2100)-\d{2}-\d{2}$/.test(value)) {
    throw new InvoicePaymentsError(`${label} debe tener formato AAAA-MM-DD.`);
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new InvoicePaymentsError(`${label} no es válida.`);
  }
  return value;
}

export function monthlyObligationId(value: string) {
  if (!/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(value)) {
    throw new InvoicePaymentsError("La obligación no es válida.");
  }
  return value.toLowerCase();
}

async function parseCreation(value: unknown) {
  const input = record(value, ["requestId", "month", "category", "concept", "amount", "dueDate"]);
  const requestId = requestKey(input.requestId);
  const month = monthKey(input.month);
  const category = input.category ?? null;
  const entry = obligationCategories.find((option) => option.id === category);
  if (category !== null && !entry) throw new InvoicePaymentsError("Selecciona un concepto del catálogo.");
  const amountCents = typeof input.amount === "number" ? decimalProveedorACentavos(input.amount) : null;
  if (!amountCents || amountCents <= 0) {
    throw new InvoicePaymentsError("Ingresa un valor positivo de máximo 999.999.999.999,99 con hasta dos decimales.");
  }
  const dueDate = input.dueDate == null ? null : dateKey(input.dueDate, "La fecha de vencimiento");
  const concept = entry ? (await categoryWithOverride(entry)).label : conceptName(input.concept);
  return { requestId, month, category: entry?.id ?? null, concept, amountCents, dueDate };
}

function digest(value: object) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function dto(row: ObligationRow): MonthlyObligation {
  return {
    id: row.id, month: row.month, category: row.category, concept: row.concept,
    amount: Number(row.amountCents) / 100, dueDate: row.dueDate, paidOn: row.paidOn,
    receipt: row.receiptFilename && row.receiptSize !== null ? { filename: row.receiptFilename, size: row.receiptSize } : null,
  };
}

async function findObligation(key: { id: string; requestId?: never } | { id?: never; requestId: string }) {
  const [row] = await prisma.$queryRaw<StoredObligation[]>`
    SELECT "id"::text, "month", "category", "concept", "amountCents",
      TO_CHAR("dueDate", 'YYYY-MM-DD') AS "dueDate", TO_CHAR("paidOn", 'YYYY-MM-DD') AS "paidOn",
      "receiptFilename", "receiptSize", "createRequestHash", "supportRequestId", "supportRequestHash"
    FROM "MonthlyObligation"
    WHERE "id" = ${key.id ?? null}::uuid OR "createRequestId" = ${key.requestId ?? null}
  `;
  return row;
}

export async function listMonthlyObligations(value: string | null, session: Session | null) {
  assertMonthlyObligationsAccess(session);
  const month = monthKey(value ?? getDateKeyInColombia().slice(0, 7));
  const rows = await prisma.$queryRaw<ObligationRow[]>`
    SELECT "id"::text, "month", "category", "concept", "amountCents",
      TO_CHAR("dueDate", 'YYYY-MM-DD') AS "dueDate", TO_CHAR("paidOn", 'YYYY-MM-DD') AS "paidOn",
      "receiptFilename", "receiptSize"
    FROM "MonthlyObligation" WHERE "month" = ${month}
    ORDER BY ("paidOn" IS NOT NULL), "dueDate" NULLS LAST, "concept", "id"
  `;
  return rows.map(dto);
}

export async function createMonthlyObligation(value: unknown, session: Session | null) {
  assertMonthlyObligationsAccess(session);
  const { requestId, ...data } = await parseCreation(value);
  const requestHash = digest(data);
  const [created] = await prisma.$queryRaw<{ id: string }[]>`
    INSERT INTO "MonthlyObligation" (
      "id", "month", "category", "concept", "amountCents", "dueDate",
      "createRequestId", "createRequestHash", "createdById", "createdByProfileId", "createdBy"
    ) VALUES (
      ${randomUUID()}::uuid, ${data.month}, ${data.category}, ${data.concept}, ${BigInt(data.amountCents)}, ${data.dueDate}::date,
      ${requestId}, ${requestHash}, ${session.id}, ${session.perfilId ?? null}, ${actorName(session)}
    ) ON CONFLICT ("createRequestId") DO NOTHING RETURNING "id"::text
  `;
  const stored = await findObligation({ requestId });
  if (!stored) throw new InvoicePaymentsError("No fue posible verificar el registro.", 503, "UNAVAILABLE");
  // A replay of an existing catalog obligation keeps the name it saved originally.
  const replayHash = data.category ? digest({ ...data, concept: stored.concept }) : requestHash;
  if (stored.createRequestHash !== replayHash) {
    throw new InvoicePaymentsError("El intento ya se usó para guardar otra obligación.", 409, "IDEMPOTENCY_CONFLICT");
  }
  return { item: dto(stored), replayed: !created };
}

function uniqueConflict(error: unknown) {
  if (!error || typeof error !== "object" || !("code" in error)) return false;
  if (error.code === "23505" || error.code === "P2002") return true;
  return error.code === "P2010" && "meta" in error && !!error.meta && typeof error.meta === "object"
    && "code" in error.meta && error.meta.code === "23505";
}

export async function attachMonthlyObligationSupport(idValue: string, payload: unknown, file: unknown, session: Session | null) {
  assertMonthlyObligationsAccess(session);
  const id = monthlyObligationId(idValue);
  const data = record(payload, ["requestId", "paidOn"]);
  const requestId = requestKey(data.requestId);
  const paidOn = dateKey(data.paidOn, "La fecha de pago");
  if (paidOn > getDateKeyInColombia()) throw new InvoicePaymentsError("La fecha de pago no puede ser posterior a hoy.");
  const receipt = validateInvoiceReceiptFile(file);
  const requestHash = digest({ id, paidOn, filename: receipt.name, sha256: receipt.sha256 });
  let attached: { id: string } | undefined;
  try {
    [attached] = await prisma.$queryRaw<{ id: string }[]>`
      UPDATE "MonthlyObligation" SET "paidOn" = ${paidOn}::date,
        "supportRequestId" = ${requestId}, "supportRequestHash" = ${requestHash},
        "receiptFilename" = ${receipt.name}, "receiptSize" = ${receipt.size}, "receiptSha256" = ${receipt.sha256},
        "receiptBytes" = ${new Uint8Array(receipt.bytes)}, "paidById" = ${session.id},
        "paidByProfileId" = ${session.perfilId ?? null}, "paidBy" = ${actorName(session)}, "paidRecordedAt" = NOW()
      WHERE "id" = ${id}::uuid AND "paidOn" IS NULL
      RETURNING "id"::text
    `;
  } catch (error) {
    if (!uniqueConflict(error)) throw error;
    throw new InvoicePaymentsError("El intento ya se usó para guardar otro soporte.", 409, "IDEMPOTENCY_CONFLICT");
  }
  const stored = await findObligation({ id });
  if (!stored) throw new InvoicePaymentsError("No se encontró la obligación.", 404, "NOT_FOUND");
  if (stored.supportRequestId !== requestId) {
    throw new InvoicePaymentsError("La obligación ya tiene un soporte registrado.", 409, "RECEIPT_EXISTS");
  }
  if (stored.supportRequestHash !== requestHash) {
    throw new InvoicePaymentsError("El intento ya se usó con datos de pago diferentes.", 409, "IDEMPOTENCY_CONFLICT");
  }
  return { item: dto(stored), replayed: !attached };
}

export async function readMonthlyObligationSupport(idValue: string, session: Session | null) {
  assertMonthlyObligationsAccess(session);
  const id = monthlyObligationId(idValue);
  const [file] = await prisma.$queryRaw<{
    name: string | null; size: number | null; sha256: string | null; bytes: Uint8Array | null;
  }[]>`
    SELECT "receiptFilename" AS "name", "receiptSize" AS "size", "receiptSha256" AS "sha256", "receiptBytes" AS "bytes"
    FROM "MonthlyObligation" WHERE "id" = ${id}::uuid
  `;
  if (!file?.bytes) throw new InvoicePaymentsError("No se encontró el soporte de pago.", 404, "RECEIPT_NOT_FOUND");
  return validateInvoiceReceiptFile(file);
}
