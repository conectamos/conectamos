import archiver from "archiver";
import { Readable } from "node:stream";
import { InvoicePaymentsError } from "@/lib/invoice-payments";
import { obligationConceptLabel, type MonthlyObligation, type MonthlyObligationCategory } from "@/lib/monthly-obligation-types";

const chunkSize = 64 * 1024;

function safeName(value: string, limit: number) {
  const cleaned = value.normalize("NFC").replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu, "_").trim();
  return [...cleaned].slice(0, limit).join("").replace(/[. ]+$/, "");
}

export function monthlyObligationSupportsZip(
  month: string,
  items: readonly MonthlyObligation[],
  categories: readonly MonthlyObligationCategory[],
  readSupport: (obligationId: string, receiptId: string | null) => Promise<{ bytes: Uint8Array }>,
  signal: AbortSignal,
) {
  const receipts = items.flatMap((item) => [
    ...(item.receipt ? [{ ...item.receipt, id: null }] : []), ...(item.additionalReceipts ?? []),
  ].map((receipt) => ({
    obligationId: item.id,
    receiptId: receipt.id,
    concept: obligationConceptLabel(item, categories),
    filename: receipt.filename,
  })));
  if (!receipts.length) {
    throw new InvoicePaymentsError("No hay soportes PDF para la consulta seleccionada.", 404, "NO_SUPPORTS");
  }
  signal.throwIfAborted();

  const folder = `soportes-pago-${month}`;
  const archive = archiver("zip", { store: true, highWaterMark: chunkSize });
  const inputs = receipts.map(({ obligationId, receiptId, concept, filename }, index) => {
    const input = Readable.from((async function* () {
      const { bytes } = await readSupport(obligationId, receiptId);
      for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
        yield bytes.subarray(offset, offset + chunkSize);
      }
    })(), { objectMode: false, highWaterMark: chunkSize });
    const number = String(index + 1).padStart(3, "0");
    const conceptName = safeName(concept, 48) || "Obligación";
    const receiptName = safeName(filename.replace(/\.pdf$/i, ""), 80) || "Soporte";
    return { input, name: `${folder}/${number} - ${conceptName} - ${receiptName}.pdf` };
  });
  const abort = () => archive.destroy();
  archive.once("close", () => {
    signal.removeEventListener("abort", abort);
    archive.abort();
    for (const { input } of inputs) input.destroy();
  });
  signal.addEventListener("abort", abort, { once: true });
  const body = Readable.toWeb(archive, {
    strategy: { highWaterMark: chunkSize, size: (chunk: Uint8Array) => chunk.byteLength },
  }) as ReadableStream<Uint8Array>;

  archive.append(Buffer.alloc(0), { name: `${folder}/` });
  for (const { input, name } of inputs) {
    input.on("error", (error) => archive.destroy(error));
    archive.append(input, { name });
  }
  void archive.finalize().catch((error: Error) => archive.destroy(error));
  return { body, filename: `${folder}.zip` };
}
