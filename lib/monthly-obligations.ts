import { createHash, randomUUID } from "node:crypto";
import prisma from "@/lib/prisma";
import { esAdministradorCentral } from "@/lib/access-control";
import { getDateKeyInColombia } from "@/lib/credit-date-utils";
import { InvoicePaymentsError } from "@/lib/invoice-payments";
import { validateInvoiceReceiptFile } from "@/lib/invoice-receipt-files";
import {
  obligationCategories, registeredObligationConcepts, type MonthlyObligation, type MonthlyObligationCategory,
} from "@/lib/monthly-obligation-types";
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

type ObligationRow = Omit<MonthlyObligation, "amount" | "receipt" | "additionalReceipts"> & {
  amountCents: bigint;
  receiptFilename: string | null;
  receiptSize: number | null;
  additionalReceipts: MonthlyObligation["additionalReceipts"] | null;
};

type StoredObligation = ObligationRow & {
  createRequestHash: string;
  supportRequestId: string | null;
  supportRequestHash: string | null;
};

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

function defaultCategory(entry: (typeof obligationCategories)[number]): MonthlyObligationCategory {
  return { ...entry, version: 0, active: true };
}

async function categoryById(id: string): Promise<MonthlyObligationCategory | undefined> {
  const [name] = await prisma.$queryRaw<MonthlyObligationCategory[]>`
    SELECT "id", "label", "version", "active" FROM "MonthlyObligationCategoryName" WHERE "id" = ${id}
  `;
  if (name) return name;
  const entry = obligationCategories.find((option) => option.id === id);
  return entry && defaultCategory(entry);
}

export async function listMonthlyObligationCategories(session: Session | null, db: Pick<typeof prisma, "$queryRaw"> = prisma) {
  assertMonthlyObligationsAccess(session);
  const names = await db.$queryRaw<MonthlyObligationCategory[]>`
    SELECT "id", "label", "version", "active" FROM "MonthlyObligationCategoryName"
    ORDER BY "label", "id"
  `;
  const byId = new Map<string, MonthlyObligationCategory>(
    obligationCategories.map((entry) => [entry.id, defaultCategory(entry)]),
  );
  for (const name of names) byId.set(name.id, name);
  return [...byId.values()];
}

export async function createMonthlyObligationCategory(value: unknown, session: Session | null) {
  assertMonthlyObligationsAccess(session);
  const input = record(value, ["label", "requestId"]);
  const label = conceptName(input.label);
  const requestId = requestKey(input.requestId);
  const [created] = await prisma.$queryRaw<MonthlyObligationCategory[]>`
    INSERT INTO "MonthlyObligationCategoryName" ("id", "label", "version", "updatedById", "createRequestId", "createLabel")
    VALUES (${randomUUID()}, ${label}, 1, ${session.id}, ${requestId}, ${label})
    ON CONFLICT ("createRequestId") DO NOTHING
    RETURNING "id", "label", "version", "active"
  `;
  if (created) return { category: created, replayed: false };

  const [previous] = await prisma.$queryRaw<(MonthlyObligationCategory & { createLabel: string })[]>`
    SELECT "id", "label", "version", "active", "createLabel"
    FROM "MonthlyObligationCategoryName" WHERE "createRequestId" = ${requestId}
  `;
  if (!previous) throw new InvoicePaymentsError("No fue posible verificar el nuevo concepto.", 503, "UNAVAILABLE");
  const { createLabel, ...category } = previous;
  if (createLabel !== label) {
    throw new InvoicePaymentsError("El intento ya se usó para guardar otro concepto.", 409, "IDEMPOTENCY_CONFLICT");
  }
  return { category, replayed: true };
}

export async function updateMonthlyObligationCategory(value: unknown, session: Session | null) {
  assertMonthlyObligationsAccess(session);
  const input = record(value, ["id", "label", "version", "active"]);
  const changeLabel = Object.hasOwn(input, "label");
  const changeActive = Object.hasOwn(input, "active");
  if (changeLabel === changeActive || (changeActive && typeof input.active !== "boolean")) {
    throw new InvoicePaymentsError("Indica el nombre nuevo o el estado del concepto.");
  }
  if (typeof input.id !== "string" || !input.id || input.id.length > 160) {
    throw new InvoicePaymentsError("Selecciona un concepto del catálogo.");
  }
  const label = changeLabel ? conceptName(input.label) : null;
  const active = typeof input.active === "boolean" ? input.active : null;
  const version = input.version;
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 0 || version > 2_147_483_647) {
    throw new InvoicePaymentsError("Actualiza el catálogo antes de guardar el nombre.");
  }

  const current = await categoryById(input.id);
  if (!current) throw new InvoicePaymentsError("Selecciona un concepto del catálogo.");
  const matches = (category: MonthlyObligationCategory) => label === null ? category.active === active : category.label === label;
  if (matches(current)) return current;

  if (current.version === version) {
    const [updated] = await prisma.$queryRaw<MonthlyObligationCategory[]>`
      INSERT INTO "MonthlyObligationCategoryName" ("id", "label", "version", "active", "updatedById")
      VALUES (${current.id}, ${label ?? current.label}, 1, ${active ?? current.active}, ${session.id})
      ON CONFLICT ("id") DO UPDATE SET
        "label" = EXCLUDED."label", "version" = "MonthlyObligationCategoryName"."version" + 1,
        "active" = EXCLUDED."active", "updatedById" = EXCLUDED."updatedById", "updatedAt" = NOW()
      WHERE "MonthlyObligationCategoryName"."version" = ${version}
      RETURNING "id", "label", "version", "active"
    `;
    if (updated) return updated;
    const latest = await categoryById(current.id);
    if (latest && matches(latest)) return latest;
  }

  throw new InvoicePaymentsError("El concepto cambió. Actualiza el catálogo y revisa los cambios antes de guardar.", 409, "STALE_VERSION");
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

function paymentDateKey(value: unknown) {
  const paidOn = dateKey(value, "La fecha de pago");
  if (paidOn > getDateKeyInColombia()) throw new InvoicePaymentsError("La fecha de pago no puede ser posterior a hoy.");
  return paidOn;
}

export function monthlyObligationId(value: string) {
  if (!/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(value)) {
    throw new InvoicePaymentsError("La obligación no es válida.");
  }
  return value.toLowerCase();
}

function obligationAmountCents(value: unknown) {
  const amountCents = typeof value === "number" ? decimalProveedorACentavos(value) : null;
  if (!amountCents || amountCents <= 0) {
    throw new InvoicePaymentsError("Ingresa un valor positivo de máximo 999.999.999.999,99 con hasta dos decimales.");
  }
  return amountCents;
}

async function parseCreation(value: unknown) {
  const input = record(value, ["requestId", "month", "category", "concept", "amount", "dueDate"]);
  const requestId = requestKey(input.requestId);
  const month = monthKey(input.month);
  const category = input.category ?? null;
  if (category !== null && (typeof category !== "string" || !category || category.length > 160)) {
    throw new InvoicePaymentsError("Selecciona un concepto del catálogo.");
  }
  const amountCents = obligationAmountCents(input.amount);
  const dueDate = input.dueDate == null ? null : dateKey(input.dueDate, "La fecha de vencimiento");
  const entry = category === null ? null : await categoryById(category);
  if (category !== null && !entry) throw new InvoicePaymentsError("Selecciona un concepto del catálogo.");
  const concept = entry?.label ?? conceptName(input.concept);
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
    ...(row.additionalReceipts?.length ? { additionalReceipts: row.additionalReceipts } : {}),
  };
}

async function findObligation(
  key: { id: string; requestId?: never } | { id?: never; requestId: string },
  db: Pick<typeof prisma, "$queryRaw"> = prisma,
) {
  const [row] = await db.$queryRaw<StoredObligation[]>`
    SELECT "id"::text, "month", "category", "concept", "amountCents",
      TO_CHAR("dueDate", 'YYYY-MM-DD') AS "dueDate", TO_CHAR("paidOn", 'YYYY-MM-DD') AS "paidOn",
      "receiptFilename", "receiptSize", "createRequestHash", "supportRequestId", "supportRequestHash",
      (SELECT json_agg(json_build_object('id', r."id", 'filename', r."filename", 'size', r."size")
        ORDER BY r."createdAt", r."position", r."id")
        FROM "MonthlyObligationAdditionalReceipt" r WHERE r."obligationId" = "MonthlyObligation"."id") AS "additionalReceipts"
    FROM "MonthlyObligation"
    WHERE "id" = ${key.id ?? null}::uuid OR "createRequestId" = ${key.requestId ?? null}
  `;
  return row;
}

async function lockObligation(id: string, tx: Pick<typeof prisma, "$queryRaw">) {
  await tx.$queryRaw`SELECT "id" FROM "MonthlyObligation" WHERE "id" = ${id}::uuid FOR UPDATE`;
  const stored = await findObligation({ id }, tx);
  if (!stored) throw new InvoicePaymentsError("No se encontró la obligación.", 404, "NOT_FOUND");
  return stored;
}

export async function listMonthlyObligations(value: string | null, session: Session | null) {
  assertMonthlyObligationsAccess(session);
  const month = monthKey(value ?? getDateKeyInColombia().slice(0, 7));
  const rows = await prisma.$queryRaw<ObligationRow[]>`
    SELECT "id"::text, "month", "category", "concept", "amountCents",
      TO_CHAR("dueDate", 'YYYY-MM-DD') AS "dueDate", TO_CHAR("paidOn", 'YYYY-MM-DD') AS "paidOn",
      "receiptFilename", "receiptSize",
      (SELECT json_agg(json_build_object('id', r."id", 'filename', r."filename", 'size', r."size")
        ORDER BY r."createdAt", r."position", r."id")
        FROM "MonthlyObligationAdditionalReceipt" r WHERE r."obligationId" = "MonthlyObligation"."id") AS "additionalReceipts"
    FROM "MonthlyObligation" WHERE "month" = ${month}
    ORDER BY ("paidOn" IS NOT NULL), "dueDate" NULLS LAST, "concept", "id"
  `;
  return rows.map(dto);
}

export async function createMonthlyObligation(value: unknown, session: Session | null) {
  assertMonthlyObligationsAccess(session);
  const { requestId, ...data } = await parseCreation(value);
  const requestHash = digest(data);
  return prisma.$transaction(async (tx) => {
    // Different requests can refer to the same concept by ID or by name.
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`conectamos:obligaciones:${data.month}`}, 0))`;
    let stored = await findObligation({ requestId }, tx);
    let created = false;
    if (!stored) {
      const items = await tx.$queryRaw<Pick<MonthlyObligation, "category" | "concept">[]>`
        SELECT "category", "concept" FROM "MonthlyObligation" WHERE "month" = ${data.month}
      `;
      const categories = await listMonthlyObligationCategories(session, tx);
      const isRegistered = registeredObligationConcepts(items, categories);
      if (isRegistered(data.category, data.concept)) {
        throw new InvoicePaymentsError("Este concepto ya está registrado en el mes seleccionado.", 409, "DUPLICATE_OBLIGATION");
      }

      const [inserted] = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO "MonthlyObligation" (
          "id", "month", "category", "concept", "amountCents", "dueDate",
          "createRequestId", "createRequestHash", "createdById", "createdByProfileId", "createdBy"
        )
        SELECT
          ${randomUUID()}::uuid, ${data.month}, ${data.category}, ${data.concept}, ${BigInt(data.amountCents)}, ${data.dueDate}::date,
          ${requestId}, ${requestHash}, ${session.id}, ${session.perfilId ?? null}, ${actorName(session)}
        WHERE COALESCE((
          SELECT "active" FROM "MonthlyObligationCategoryName" WHERE "id" = ${data.category}
        ), TRUE)
        ON CONFLICT ("createRequestId") DO NOTHING RETURNING "id"::text
      `;
      created = Boolean(inserted);
      stored = await findObligation({ requestId }, tx);
      if (!stored) {
        if (data.category) {
          throw new InvoicePaymentsError("El concepto está retirado del catálogo. Selecciona otro concepto.", 409, "CATEGORY_INACTIVE");
        }
        throw new InvoicePaymentsError("No fue posible verificar el registro.", 503, "UNAVAILABLE");
      }
    }

    // A replay of an existing catalog obligation keeps the name it saved originally.
    const replayHash = data.category ? digest({ ...data, concept: stored.concept }) : requestHash;
    if (stored.createRequestHash !== replayHash) {
      throw new InvoicePaymentsError("El intento ya se usó para guardar otra obligación.", 409, "IDEMPOTENCY_CONFLICT");
    }
    return { item: dto(stored), replayed: !created };
  }, { isolationLevel: "ReadCommitted", timeout: 15_000 });
}

function obligationEditConflict() {
  return new InvoicePaymentsError("Este intento ya se usó para guardar otra corrección.", 409, "IDEMPOTENCY_CONFLICT");
}

export async function editMonthlyObligationAmount(idValue: string, payload: unknown, session: Session | null) {
  assertMonthlyObligationsAccess(session);
  const id = monthlyObligationId(idValue);
  const input = record(payload, ["requestId", "amount", "expectedAmount"]);
  const requestId = requestKey(input.requestId);
  const amountCents = obligationAmountCents(input.amount);
  const expectedAmountCents = obligationAmountCents(input.expectedAmount);
  const requestHash = digest({ id, amountCents, expectedAmountCents });

  return prisma.$transaction(async (tx) => {
    const stored = await lockObligation(id, tx);

    const [previous] = await tx.$queryRaw<{ requestHash: string }[]>`
      SELECT "requestHash" FROM "MonthlyObligationAmountEdit" WHERE "requestId" = ${requestId}
    `;
    if (previous) {
      if (previous.requestHash !== requestHash) throw obligationEditConflict();
      return dto(stored);
    }
    if (Number(stored.amountCents) !== expectedAmountCents) {
      throw new InvoicePaymentsError("El valor de la obligación cambió. Revisa el importe actual antes de guardar.", 409, "STALE_AMOUNT");
    }

    const [inserted] = await tx.$queryRaw<{ requestId: string }[]>`
      INSERT INTO "MonthlyObligationAmountEdit" (
        "requestId", "requestHash", "obligationId", "previousAmountCents", "amountCents",
        "createdById", "createdByProfileId", "createdBy"
      ) VALUES (
        ${requestId}, ${requestHash}, ${id}::uuid, ${BigInt(expectedAmountCents)}, ${BigInt(amountCents)},
        ${session.id}, ${session.perfilId ?? null}, ${actorName(session)}
      )
      ON CONFLICT ("requestId") DO NOTHING RETURNING "requestId"
    `;
    if (!inserted) throw obligationEditConflict();

    const [updated] = await tx.$queryRaw<{ amountCents: bigint }[]>`
      UPDATE "MonthlyObligation" SET "amountCents" = ${BigInt(amountCents)}
      WHERE "id" = ${id}::uuid RETURNING "amountCents"
    `;
    return dto({ ...stored, amountCents: updated.amountCents });
  }, { isolationLevel: "ReadCommitted", timeout: 15_000 });
}

export async function editMonthlyObligationDueDate(idValue: string, payload: unknown, session: Session | null) {
  assertMonthlyObligationsAccess(session);
  const id = monthlyObligationId(idValue);
  const input = record(payload, ["requestId", "dueDate", "expectedDueDate"]);
  const requestId = requestKey(input.requestId);
  const dueDate = input.dueDate === null ? null : dateKey(input.dueDate, "La fecha de vencimiento");
  const expectedDueDate = input.expectedDueDate === null ? null : dateKey(input.expectedDueDate, "La fecha de vencimiento actual");
  const requestHash = digest({ id, dueDate, expectedDueDate });

  return prisma.$transaction(async (tx) => {
    const stored = await lockObligation(id, tx);

    const [previous] = await tx.$queryRaw<{ requestHash: string }[]>`
      SELECT "requestHash" FROM "MonthlyObligationDueDateEdit" WHERE "requestId" = ${requestId}
    `;
    if (previous) {
      if (previous.requestHash !== requestHash) throw obligationEditConflict();
      return dto(stored);
    }
    if (stored.dueDate !== expectedDueDate) {
      throw new InvoicePaymentsError("El vencimiento cambió. Revisa la fecha actual antes de guardar.", 409, "STALE_DUE_DATE");
    }

    const [inserted] = await tx.$queryRaw<{ requestId: string }[]>`
      INSERT INTO "MonthlyObligationDueDateEdit" (
        "requestId", "requestHash", "obligationId", "previousDueDate", "dueDate",
        "createdById", "createdByProfileId", "createdBy"
      ) VALUES (
        ${requestId}, ${requestHash}, ${id}::uuid, ${stored.dueDate}::date, ${dueDate}::date,
        ${session.id}, ${session.perfilId ?? null}, ${actorName(session)}
      )
      ON CONFLICT ("requestId") DO NOTHING RETURNING "requestId"
    `;
    if (!inserted) throw obligationEditConflict();

    const [updated] = await tx.$queryRaw<{ dueDate: string | null }[]>`
      UPDATE "MonthlyObligation" SET "dueDate" = ${dueDate}::date
      WHERE "id" = ${id}::uuid RETURNING TO_CHAR("dueDate", 'YYYY-MM-DD') AS "dueDate"
    `;
    return dto({ ...stored, dueDate: updated.dueDate });
  }, { isolationLevel: "ReadCommitted", timeout: 15_000 });
}

export async function editMonthlyObligationPaymentDate(idValue: string, payload: unknown, session: Session | null) {
  assertMonthlyObligationsAccess(session);
  const id = monthlyObligationId(idValue);
  const input = record(payload, ["requestId", "paidOn", "expectedPaidOn"]);
  const requestId = requestKey(input.requestId);
  const paidOn = paymentDateKey(input.paidOn);
  const expectedPaidOn = dateKey(input.expectedPaidOn, "La fecha de pago actual");
  const requestHash = digest({ id, paidOn, expectedPaidOn });

  return prisma.$transaction(async (tx) => {
    const stored = await lockObligation(id, tx);
    if (!stored.paidOn) {
      throw new InvoicePaymentsError("Registra el pago de la obligación antes de corregir su fecha.", 409, "PAYMENT_REQUIRED");
    }

    const [previous] = await tx.$queryRaw<{ requestHash: string }[]>`
      SELECT "requestHash" FROM "MonthlyObligationPaymentDateEdit" WHERE "requestId" = ${requestId}
    `;
    if (previous) {
      if (previous.requestHash !== requestHash) throw obligationEditConflict();
      return dto(stored);
    }
    if (stored.paidOn !== expectedPaidOn) {
      throw new InvoicePaymentsError("La fecha de pago cambió. Revisa la fecha actual antes de guardar.", 409, "STALE_PAYMENT_DATE");
    }

    const [inserted] = await tx.$queryRaw<{ requestId: string }[]>`
      INSERT INTO "MonthlyObligationPaymentDateEdit" (
        "requestId", "requestHash", "obligationId", "previousPaidOn", "paidOn",
        "createdById", "createdByProfileId", "createdBy"
      ) VALUES (
        ${requestId}, ${requestHash}, ${id}::uuid, ${stored.paidOn}::date, ${paidOn}::date,
        ${session.id}, ${session.perfilId ?? null}, ${actorName(session)}
      )
      ON CONFLICT ("requestId") DO NOTHING RETURNING "requestId"
    `;
    if (!inserted) throw obligationEditConflict();

    const [updated] = await tx.$queryRaw<{ paidOn: string }[]>`
      UPDATE "MonthlyObligation" SET "paidOn" = ${paidOn}::date
      WHERE "id" = ${id}::uuid RETURNING TO_CHAR("paidOn", 'YYYY-MM-DD') AS "paidOn"
    `;
    return dto({ ...stored, paidOn: updated.paidOn });
  }, { isolationLevel: "ReadCommitted", timeout: 15_000 });
}

function uniqueConflict(error: unknown) {
  if (!error || typeof error !== "object" || !("code" in error)) return false;
  if (error.code === "23505" || error.code === "P2002") return true;
  return error.code === "P2010" && "meta" in error && !!error.meta && typeof error.meta === "object"
    && "code" in error.meta && error.meta.code === "23505";
}

export async function attachMonthlyObligationSupport(idValue: string, payload: unknown, files: readonly unknown[], session: Session | null) {
  assertMonthlyObligationsAccess(session);
  const id = monthlyObligationId(idValue);
  const data = record(payload, ["requestId", "paidOn"]);
  const requestId = requestKey(data.requestId);
  const paidOn = data.paidOn === null ? null : paymentDateKey(data.paidOn);
  const [first, ...remaining] = files.map(validateInvoiceReceiptFile);
  if (!first) throw new InvoicePaymentsError("Selecciona al menos un comprobante PDF.");
  const receipts = [first, ...remaining];
  const requestHash = paidOn && remaining.length === 0
    ? digest({ id, paidOn, filename: first.name, sha256: first.sha256 })
    : digest({ id, paidOn, receipts: receipts.map(({ name, sha256 }) => ({ name, sha256 })) });

  try {
    return await prisma.$transaction(async (tx) => {
      const stored = await lockObligation(id, tx);

      const [previous] = await tx.$queryRaw<{ requestHash: string }[]>`
        SELECT "requestHash" FROM "MonthlyObligationAdditionalReceipt"
        WHERE "obligationId" = ${id}::uuid AND "requestId" = ${requestId} LIMIT 1
      `;
      const replayHash = stored.supportRequestId === requestId ? stored.supportRequestHash : previous?.requestHash;
      if (replayHash) {
        if (replayHash !== requestHash) {
          throw new InvoicePaymentsError("El intento ya se usó con datos de pago diferentes.", 409, "IDEMPOTENCY_CONFLICT");
        }
        return { item: dto(stored), replayed: true };
      }
      if (paidOn && stored.paidOn) {
        throw new InvoicePaymentsError("La obligación ya está pagada. Actualiza el mes para agregar más soportes.", 409, "RECEIPT_EXISTS");
      }
      if (!paidOn && !stored.paidOn) {
        throw new InvoicePaymentsError("Registra primero la fecha y el soporte de pago de esta obligación.", 409, "PAYMENT_REQUIRED");
      }

      const author = actorName(session);
      if (paidOn) {
        await tx.$queryRaw`
          UPDATE "MonthlyObligation" SET "paidOn" = ${paidOn}::date,
            "supportRequestId" = ${requestId}, "supportRequestHash" = ${requestHash},
            "receiptFilename" = ${first.name}, "receiptSize" = ${first.size}, "receiptSha256" = ${first.sha256},
            "receiptBytes" = ${first.bytes}, "paidById" = ${session.id},
            "paidByProfileId" = ${session.perfilId ?? null}, "paidBy" = ${author}, "paidRecordedAt" = NOW()
          WHERE "id" = ${id}::uuid RETURNING "id"::text
        `;
      }

      const additional = paidOn ? remaining : receipts;
      for (const [index, receipt] of additional.entries()) {
        await tx.$queryRaw`
          INSERT INTO "MonthlyObligationAdditionalReceipt" (
            "id", "obligationId", "requestId", "requestHash", "position", "filename", "size", "sha256", "bytes",
            "createdById", "createdByProfileId", "createdBy"
          ) VALUES (
            ${randomUUID()}::uuid, ${id}::uuid, ${requestId}, ${requestHash}, ${index + 1}, ${receipt.name},
            ${receipt.size}, ${receipt.sha256}, ${receipt.bytes}, ${session.id}, ${session.perfilId ?? null}, ${author}
          ) RETURNING "id"::text
        `;
      }
      const saved = await findObligation({ id }, tx);
      if (!saved) throw new InvoicePaymentsError("No fue posible verificar los soportes.", 503, "UNAVAILABLE");
      return { item: dto(saved), replayed: false };
    }, { timeout: 15_000 });
  } catch (error) {
    if (!uniqueConflict(error)) throw error;
    throw new InvoicePaymentsError("El intento ya se usó para guardar otro soporte.", 409, "IDEMPOTENCY_CONFLICT");
  }
}

export async function readMonthlyObligationSupport(idValue: string, session: Session | null, receiptId: string | null = null) {
  assertMonthlyObligationsAccess(session);
  const id = monthlyObligationId(idValue);
  if (receiptId !== null && !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(receiptId)) {
    throw new InvoicePaymentsError("El identificador del soporte no es válido.");
  }
  type StoredReceipt = {
    name: string | null; size: number | null; sha256: string | null; bytes: Uint8Array | null;
  };
  const [file] = receiptId === null
    ? await prisma.$queryRaw<StoredReceipt[]>`
        SELECT "receiptFilename" AS "name", "receiptSize" AS "size", "receiptSha256" AS "sha256", "receiptBytes" AS "bytes"
        FROM "MonthlyObligation" WHERE "id" = ${id}::uuid
      `
    : await prisma.$queryRaw<StoredReceipt[]>`
        SELECT "filename" AS "name", "size", "sha256", "bytes" FROM "MonthlyObligationAdditionalReceipt"
        WHERE "obligationId" = ${id}::uuid AND "id" = ${receiptId}::uuid
      `;
  if (!file?.bytes) throw new InvoicePaymentsError("No se encontró el soporte de pago.", 404, "RECEIPT_NOT_FOUND");
  return validateInvoiceReceiptFile(file);
}
