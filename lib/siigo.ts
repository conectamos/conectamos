import { CODIGO_BIEN_IVA19, INICIO_IVA_MOVILES, centavos, esBienIva19, liquidarLinea, motivoPausaLoteInventario, motivoPausaVenta, type LineaFiscal, type ReglaIva, type ValoresVenta } from "@/lib/iva";

type SiigoConfig = {
  apiBaseUrl: string;
  authUrl: string;
  username: string;
  accessKey: string;
  partnerId: string;
  documentId: number;
  sendDocumentNumber: boolean;
  sellerId: number;
  paymentTypeId: number;
  costCenterId: number | null;
  defaultCountryCode: string;
  defaultStateCode: string;
  defaultCityCode: string;
  defaultPostalCode: string | null;
  stampSend: boolean;
  mailSend: boolean;
  paymentDueDays: number;
};

type SiigoAuthConfig = Pick<
  SiigoConfig,
  "apiBaseUrl" | "authUrl" | "username" | "accessKey" | "partnerId"
>;

type SiigoCustomerLookupResponse = {
  pagination?: { total_results?: number };
  results?: Array<{
    id?: string;
    id_type?: string | number | { code?: string | number };
    identification?: string;
    check_digit?: string | number;
    branch_office?: number;
    active?: boolean;
    name?: string | string[];
    commercial_name?: string;
  }>;
};

type SiigoCustomer = NonNullable<SiigoCustomerLookupResponse["results"]>[number];

type SiigoInvoiceLookupResponse = {
  pagination?: {
    page?: number;
    page_size?: number;
    total_results?: number;
  };
  results?: Array<{
    id?: string;
    prefix?: string;
    name?: string;
    number?: number;
    date?: string;
    total?: number;
    document?: {
      id?: number;
      name?: string;
      number?: number;
    };
    stamp?: {
      status?: string;
      cufe?: string;
      cude?: string;
      observations?: string;
      errors?: unknown;
    };
  }>;
};

type SiigoDocumentType = {
  id?: number;
  code?: string;
  consecutive?: number;
  automatic_number?: boolean;
  active?: boolean;
  discount_type?: string;
  decimals?: boolean;
};

type SiigoTax = {
  id?: number;
  name?: string;
  type?: string;
  percentage?: number;
  active?: boolean;
};

export type SiigoInvoiceResponse = {
  id?: string;
  prefix?: string;
  name?: string;
  number?: number;
  date?: string;
  status?: string;
  mail_error?: string;
  public_url?: string;
  total?: number;
  document?: {
    id?: number;
    name?: string;
    number?: number;
  };
  stamp?: {
    status?: string;
    cufe?: string;
    cude?: string;
    observations?: string;
    errors?: unknown;
  };
  metadata?: {
    created?: string;
  };
  [key: string]: unknown;
};

export type SiigoCreditNoteResponse = SiigoInvoiceResponse;

type SiigoSendMailResponse = {
  status?: string;
  observations?: string;
  [key: string]: unknown;
};

export type DocumentoFiscalSiigo = {
  lineas: LineaFiscal[];
  total: number;
  contado?: boolean;
  pagos?: ValoresVenta["pagos"];
  financieras?: ValoresVenta["financieras"];
};

type PagoSiigo = { id: number; value: number; due_date?: string };
export type ControlSiigo = {
  documento: number;
  numero: number | null;
  centro: number | null;
  vendedor: number;
  cliente: string | null;
  pagos: PagoSiigo[];
  descuentos: (number | null)[];
  factura: string | null;
};

export type RegistroSiigoInput = {
  id: number;
  createdAt: Date | string;
  convertidoEn?: Date | string | null;
  ciudad?: string | null;
  puntoVenta?: string | null;
  clienteNombre: string;
  tipoDocumento: string;
  documentoNumero: string;
  correo?: string | null;
  whatsapp?: string | null;
  direccion?: string | null;
  barrio?: string | null;
  plataformaCredito: string;
  financierasDetalle?: unknown;
  creditoAutorizado?: unknown;
  cuotaInicial?: unknown;
  medioPago1Tipo?: string | null;
  medioPago1Valor?: unknown;
  medioPago2Tipo?: string | null;
  medioPago2Valor?: unknown;
  referenciaEquipo?: string | null;
  serialImei?: string | null;
  tipoEquipo?: string | null;
  tipoProducto?: string | null;
  fiscal?: DocumentoFiscalSiigo;
  control?: ControlSiigo | null;
  guardarControl?: (control: ControlSiigo) => Promise<void>;
  guardarNotaObservada?: (notaId: string) => Promise<void>;
  siigoIdempotencyKey?: string;
  siigoObservaciones?: string;
  siigoPaymentDueDays?: unknown;
  sede?: {
    id: number;
    nombre: string;
    codigo?: string | null;
    siigoEnabled: boolean;
    siigoInvoiceDocumentId?: number | null;
    siigoSellerId?: number | null;
    siigoPaymentTypeId?: number | null;
    siigoItemCode?: string | null;
    siigoCostCenterId?: number | null;
    siigoDefaultCountryCode?: string | null;
    siigoDefaultStateCode?: string | null;
    siigoDefaultCityCode?: string | null;
    siigoDefaultPostalCode?: string | null;
    siigoStampSend: boolean;
    siigoMailSend: boolean;
    siigoPaymentDueDays: number;
  } | null;
};

export class SiigoConfigurationError extends Error {
  missing: string[];

  constructor(missing: string[]) {
    super(`Falta configuracion de Siigo: ${missing.join(", ")}`);
    this.name = "SiigoConfigurationError";
    this.missing = missing;
  }
}

export class SiigoApiError extends Error {
  status: number;
  details: unknown;

  constructor(message: string, status: number, details: unknown) {
    super(message);
    this.name = "SiigoApiError";
    this.status = status;
    this.details = details;
  }
}

function stringifyForMatching(value: unknown) {
  if (typeof value === "string") {
    return value;
  }

  try {
    return JSON.stringify(value);
  } catch {
    return String(value || "");
  }
}

export function isSiigoTemporaryUnavailableError(error: unknown) {
  if (!(error instanceof SiigoApiError)) {
    return false;
  }

  if (![502, 503, 504].includes(error.status)) {
    return false;
  }

  const text = `${error.message} ${stringifyForMatching(error.details)}`
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

  return (
    text.includes("document_query_service") ||
    text.includes("temporarily unavailable") ||
    text.includes("unavailable") ||
    text.includes("try in a few minutes")
  );
}

function isSiigoCustomerDataError(error: unknown) {
  if (!(error instanceof SiigoApiError) || error.status !== 400) {
    return false;
  }

  const text = `${error.message} ${stringifyForMatching(error.details)}`
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

  return (
    text.includes("customers_service") ||
    text.includes("data you submitted")
  );
}

export class SiigoValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SiigoValidationError";
  }
}

export class SiigoFacturaObservada extends SiigoValidationError {
  readonly factura: SiigoInvoiceResponse;
  constructor(factura: SiigoInvoiceResponse, mensaje: string) {
    super(mensaje);
    this.factura = factura;
  }
}

let tokenCache:
  | {
      token: string;
      expiresAt: number;
    }
  | null = null;

let taxesCache:
  | {
      taxes: SiigoTax[];
      expiresAt: number;
    }
  | null = null;

function cleanBaseUrl(value: string) {
  return value.replace(/\/+$/, "");
}

function normalizeSiigoApiBaseUrl(value: string) {
  let url = cleanBaseUrl(value);

  if (url.endsWith("/v1/auth")) {
    url = url.slice(0, -"/auth".length);
  } else if (url.endsWith("/auth")) {
    url = url.slice(0, -"/auth".length);
  }

  if (!url.endsWith("/v1")) {
    url = `${url}/v1`;
  }

  return url;
}

function normalizeSiigoAuthUrl(rawBaseUrl: string, apiBaseUrl: string) {
  const explicitAuthUrl = process.env.SIIGO_AUTH_URL?.trim();

  if (explicitAuthUrl) {
    return cleanBaseUrl(explicitAuthUrl);
  }

  const rawUrl = cleanBaseUrl(rawBaseUrl);

  if (rawUrl.endsWith("/v1/auth")) {
    return `${rawUrl.slice(0, -"/v1/auth".length)}/auth`;
  }

  if (rawUrl.endsWith("/auth")) {
    return rawUrl;
  }

  const rootUrl = apiBaseUrl.endsWith("/v1")
    ? apiBaseUrl.slice(0, -"/v1".length)
    : apiBaseUrl;

  return `${rootUrl}/auth`;
}

function readRequiredText(name: string, missing: string[]) {
  const value = process.env[name]?.trim();

  if (!value) {
    missing.push(name);
    return "";
  }

  return value;
}

function toPositiveInt(value: unknown) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

function toNonNegativeInt(value: unknown) {
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 ? number : null;
}

function toNullableText(value: unknown) {
  const text = String(value || "").trim();
  return text || null;
}

function requireSedeNumber(
  value: unknown,
  label: string,
  missing: string[]
) {
  const number = toPositiveInt(value);

  if (number === null) {
    missing.push(label);
    return 0;
  }

  return number;
}

function requireConfigText(value: unknown, label: string, missing: string[]) {
  const text = toNullableText(value);

  if (!text) {
    missing.push(label);
    return "";
  }

  return text;
}

function getSiigoAuthConfig(): SiigoAuthConfig {
  const missing: string[] = [];
  const rawApiBaseUrl =
    process.env.SIIGO_API_BASE_URL?.trim() || "https://api.siigo.com/v1";
  const apiBaseUrl = normalizeSiigoApiBaseUrl(rawApiBaseUrl);
  const username = readRequiredText("SIIGO_USERNAME", missing);
  const accessKey = readRequiredText("SIIGO_ACCESS_KEY", missing);
  const partnerId = readRequiredText("SIIGO_PARTNER_ID", missing);

  if (missing.length > 0) {
    throw new SiigoConfigurationError(missing);
  }

  return {
    apiBaseUrl,
    authUrl: normalizeSiigoAuthUrl(rawApiBaseUrl, apiBaseUrl),
    username,
    accessKey,
    partnerId,
  };
}

function getSiigoConfig(registro: RegistroSiigoInput): SiigoConfig {
  const authConfig = getSiigoAuthConfig();
  const missing: string[] = [];
  const sede = registro.sede;
  const sedeLabel = sede?.nombre ? `sede ${sede.nombre}` : "sede del registro";

  if (!sede?.siigoEnabled) {
    missing.push(`activar Siigo en ${sedeLabel}`);
  }

  const documentId = requireSedeNumber(
    sede?.siigoInvoiceDocumentId,
    `resolucion/documento Siigo de ${sedeLabel}`,
    missing
  );
  const sellerId = requireSedeNumber(
    sede?.siigoSellerId,
    `vendedor Siigo de ${sedeLabel}`,
    missing
  );
  const paymentTypeId = requireSedeNumber(
    sede?.siigoPaymentTypeId,
    `forma de pago Siigo de ${sedeLabel}`,
    missing
  );
  const defaultStateCode = requireConfigText(
    sede?.siigoDefaultStateCode ?? process.env.SIIGO_DEFAULT_STATE_CODE,
    `departamento Siigo de ${sedeLabel}`,
    missing
  );
  const defaultCityCode = requireConfigText(
    sede?.siigoDefaultCityCode ?? process.env.SIIGO_DEFAULT_CITY_CODE,
    `ciudad Siigo de ${sedeLabel}`,
    missing
  );

  if (missing.length > 0) {
    throw new SiigoConfigurationError(missing);
  }

  return {
    ...authConfig,
    documentId,
    sendDocumentNumber: false,
    sellerId,
    paymentTypeId,
    costCenterId:
      toPositiveInt(sede?.siigoCostCenterId) ??
      toPositiveInt(process.env.SIIGO_COST_CENTER_ID),
    defaultCountryCode:
      toNullableText(sede?.siigoDefaultCountryCode) ||
      process.env.SIIGO_DEFAULT_COUNTRY_CODE?.trim() ||
      "CO",
    defaultStateCode,
    defaultCityCode,
    defaultPostalCode:
      toNullableText(sede?.siigoDefaultPostalCode) ||
      process.env.SIIGO_DEFAULT_POSTAL_CODE?.trim() ||
      null,
    stampSend: Boolean(sede?.siigoStampSend),
    mailSend: Boolean(sede?.siigoMailSend),
    paymentDueDays:
      toNonNegativeInt(registro.siigoPaymentDueDays) ??
      toNonNegativeInt(sede?.siigoPaymentDueDays) ??
      0,
  };
}

async function readJsonSafely(response: Response) {
  const text = await response.text();

  if (!text) {
    return null;
  }

  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function stringifySiigoDetails(details: unknown) {
  if (!details) {
    return "";
  }

  if (typeof details === "string") {
    return details;
  }

  if (typeof details === "object") {
    const detailRecord = details as Record<string, unknown>;
    const errors = detailRecord.Errors;

    if (Array.isArray(errors)) {
      const messages = errors
        .map((item) => {
          if (!item || typeof item !== "object") {
            return "";
          }

          const errorItem = item as Record<string, unknown>;
          const code = String(errorItem.Code || "").trim();
          const message = String(errorItem.Message || "").trim();
          const detail = String(errorItem.Detail || "").trim();

          if (code === "invalid_dian_resolution") {
            return "La resolucion DIAN del documento de esta sede esta vencida o ya agoto el rango autorizado. Renueva la resolucion en Siigo/DIAN o configura otro documento vigente para la sede.";
          }

          return [code, message, detail].filter(Boolean).join(": ");
        })
        .filter(Boolean);

      if (messages.length > 0) {
        return messages.join(" | ");
      }
    }

    const directMessage =
      detailRecord.message ||
      detailRecord.error ||
      detailRecord.detail ||
      detailRecord.title;

    if (directMessage) {
      return String(directMessage);
    }
  }

  try {
    return JSON.stringify(details);
  } catch {
    return String(details);
  }
}

async function authenticate(config: SiigoAuthConfig) {
  if (tokenCache && tokenCache.expiresAt > Date.now()) {
    return tokenCache.token;
  }

  const response = await fetch(config.authUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Partner-Id": config.partnerId,
    },
    body: JSON.stringify({
      username: config.username,
      access_key: config.accessKey,
    }),
  });

  const data = (await readJsonSafely(response)) as
    | {
        access_token?: string;
        expires_in?: number;
        token_type?: string;
      }
    | null;

  if (!response.ok || !data?.access_token) {
    throw new SiigoApiError(
      `Siigo rechazo la autenticacion (${response.status})`,
      response.status,
      data
    );
  }

  const tokenType = data.token_type || "Bearer";
  const expiresIn = Number(data.expires_in || 86400);

  tokenCache = {
    token: `${tokenType} ${data.access_token}`,
    expiresAt: Date.now() + Math.max(expiresIn - 300, 60) * 1000,
  };

  return tokenCache.token;
}

async function siigoFetch<T>(
  config: SiigoAuthConfig,
  path: string,
  init: RequestInit,
  options?: {
    idempotencyKey?: string;
    retryAuth?: boolean;
    rateLimitAttempt?: number;
  }
): Promise<T> {
  const token = await authenticate(config);
  const headers = new Headers(init.headers);

  headers.set("Authorization", token);
  headers.set("Partner-Id", config.partnerId);

  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  if (options?.idempotencyKey) {
    headers.set("Idempotency-Key", options.idempotencyKey);
  }

  const response = await fetch(`${config.apiBaseUrl}${path}`, {
    ...init,
    headers,
  });
  const data = await readJsonSafely(response);

  if (response.status === 401 && options?.retryAuth !== false) {
    tokenCache = null;
    return siigoFetch<T>(config, path, init, {
      ...options,
      retryAuth: false,
    });
  }

  const method = String(init.method || "GET").trim().toUpperCase();
  const rateLimitAttempt = options?.rateLimitAttempt ?? 0;

  if (
    response.status === 429 &&
    method === "GET" &&
    rateLimitAttempt < 5
  ) {
    const retryAfterHeader = Number(response.headers.get("Retry-After"));
    const detailMessage = stringifySiigoDetails(data);
    const detailSeconds = Number(
      detailMessage.match(/(\d+)\s*segundos?/i)?.[1] || 0
    );
    const retryAfterMs = Math.min(
      15_000,
      Math.max(
        Number.isFinite(retryAfterHeader) ? retryAfterHeader * 1000 : 0,
        detailSeconds * 1000,
        3_000 * (rateLimitAttempt + 1)
      )
    );

    await wait(retryAfterMs);
    return siigoFetch<T>(config, path, init, {
      ...options,
      rateLimitAttempt: rateLimitAttempt + 1,
    });
  }

  if (!response.ok) {
    const detailMessage = stringifySiigoDetails(data);
    throw new SiigoApiError(
      detailMessage
        ? `Siigo respondio ${response.status}: ${detailMessage}`
        : `Siigo respondio ${response.status}`,
      response.status,
      data
    );
  }

  return data as T;
}

function toNumber(value: unknown) {
  if (value === null || value === undefined || value === "") {
    return 0;
  }

  const number = Number(String(value).replace(/[^\d.-]/g, ""));
  return Number.isFinite(number) ? number : 0;
}

function roundMoney(value: number) {
  return Math.round(value * 100) / 100;
}

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function documentoFiscal(registro: Pick<RegistroSiigoInput, "fiscal">): DocumentoFiscalSiigo {
  const fiscal = registro.fiscal;
  if (!fiscal?.lineas.length || !(fiscal.total > 0)) {
    throw new SiigoValidationError("Falta el desglose fiscal original del documento.");
  }
  const total = fiscal.lineas.reduce((suma, linea) => suma + Math.round(linea.total * 100), 0);
  if (total !== Math.round(fiscal.total * 100)) {
    throw new SiigoValidationError("El total fiscal no coincide con las líneas de la factura.");
  }
  return fiscal;
}

function claveFiscal(registro: RegistroSiigoInput) {
  const clave = registro.siigoIdempotencyKey ?? "";
  if (!/^[A-Za-z0-9]{1,30}$/.test(clave)) {
    throw new SiigoValidationError("Falta una clave de emisión válida para el documento.");
  }
  return clave;
}

function normalizeIdentification(value: unknown) {
  return String(value || "")
    .replace(/[^\dA-Za-z]/g, "")
    .trim();
}

function getSiigoIdentificationData(tipoDocumento: unknown, value: unknown) {
  const tipo = String(tipoDocumento || "").trim().toUpperCase();
  const raw = String(value || "").trim();

  if (tipo === "NIT") {
    const nitWithDv = raw.match(/^(.+)-([0-9])$/);

    if (nitWithDv) {
      return {
        identification: normalizeIdentification(nitWithDv[1]),
        checkDigit: nitWithDv[2],
      };
    }
  }

  return {
    identification: normalizeIdentification(value),
    checkDigit: "",
  };
}

function resolveSiigoIdType(tipoDocumento: unknown) {
  const tipo = String(tipoDocumento || "").trim().toUpperCase();

  if (tipo === "NIT") {
    return "31";
  }

  if (tipo === "CE") {
    return "22";
  }

  if (tipo === "PPT") {
    return "48";
  }

  return "13";
}

function resolveSiigoPersonType(tipoDocumento: unknown) {
  return String(tipoDocumento || "").trim().toUpperCase() === "NIT"
    ? "Company"
    : "Person";
}

type CompradorSiigo = Pick<RegistroSiigoInput,
  "clienteNombre" | "tipoDocumento" | "documentoNumero" | "plataformaCredito" | "fiscal">;

function claveNombreTercero(nombre: unknown) {
  return normalizeCatalogText(nombre)
    .replace(/\s+(?:S\.?\s*A\.?(?:\s*S\.?)?|LTDA\.?)$/, "")
    .replace(/[^A-Z0-9]/g, "");
}

function verificarNombreComprador(registro: CompradorSiigo, nombre: string) {
  const clave = claveNombreTercero(nombre);
  const financiadores = [registro.plataformaCredito, ...(registro.fiscal?.financieras ?? []).map(f => f.nombre)];
  if (clave && financiadores.some(f => claveNombreTercero(f) === clave)) {
    throw new SiigoValidationError("El comprador final no puede ser la financiera. Revisa los datos del cliente.");
  }
}

export function validarCompradorFinalSiigo(registro: CompradorSiigo) {
  const tipo = String(registro.tipoDocumento ?? "").trim().toUpperCase();
  const { identification } = getSiigoIdentificationData(tipo, registro.documentoNumero);
  if (!["CC", "CE", "PPT", "NIT"].includes(tipo) || !identification || !claveNombreTercero(registro.clienteNombre)) {
    throw new SiigoValidationError("Verifica el nombre, tipo y número de documento del comprador final.");
  }
  verificarNombreComprador(registro, registro.clienteNombre);
}

function splitPersonName(value: unknown) {
  const parts = String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);

  if (parts.length === 0) {
    return ["Cliente", "Conectamos"];
  }

  if (parts.length === 1) {
    return [parts[0].slice(0, 100), "Cliente"];
  }

  const firstName = parts.slice(0, Math.max(1, parts.length - 2)).join(" ");
  const lastName = parts.slice(Math.max(1, parts.length - 2)).join(" ");

  return [firstName.slice(0, 100), lastName.slice(0, 100)];
}

function cleanCustomerText(value: unknown, fallback: string, maxLength: number) {
  const text = String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\w\s#.,-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  return (text || fallback).slice(0, maxLength);
}

function normalizeCustomerEmail(value: unknown) {
  const email = String(value || "").trim().toLowerCase();

  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email.slice(0, 100) : "";
}

function formatBogotaDate(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Bogota",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function addDays(date: Date, days: number) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

function buildInvoiceCustomerPayload(
  registro: RegistroSiigoInput,
  customer: SiigoCustomer
): Record<string, unknown> {
  // La respuesta del tercero puede venir de una consulta, de un alta o de su reintento.
  // En todos los casos la identificación debe constar en la respuesta de Siigo.
  const { identification, checkDigit } = getSiigoIdentificationData(registro.tipoDocumento, registro.documentoNumero);
  const tipo = typeof customer?.id_type === "object" ? customer.id_type?.code : customer?.id_type;
  if (String(customer?.identification ?? "").trim() !== identification ||
      (tipo != null && String(tipo).trim() !== resolveSiigoIdType(registro.tipoDocumento)) ||
      (checkDigit && customer.check_digit != null && String(customer.check_digit) !== checkDigit) ||
      (customer.branch_office != null && Number(customer.branch_office) !== 0) || customer.active === false) {
    throw new SiigoValidationError("El tercero de Siigo no coincide con la identificación, tipo o sucursal del comprador. Requiere conciliación.");
  }
  if (!/^CSTAND\d+N1$/.test(claveFiscal(registro))) {
    verificarNombreComprador(registro, Array.isArray(customer.name) ? customer.name.join(" ") : customer.name ?? "");
    verificarNombreComprador(registro, customer.commercial_name ?? "");
  }
  return { identification, branch_office: 0 };
}

function buildCustomerCreatePayload(
  registro: RegistroSiigoInput,
  config: SiigoConfig,
  options?: { minimal?: boolean }
): Record<string, unknown> {
  const { identification, checkDigit } = getSiigoIdentificationData(
    registro.tipoDocumento,
    registro.documentoNumero
  );
  const personType = resolveSiigoPersonType(registro.tipoDocumento);
  const [firstName, lastName] = splitPersonName(registro.clienteNombre);
  const companyName = cleanCustomerText(
    registro.clienteNombre,
    "Cliente Conectamos",
    100
  );
  const phone = normalizeIdentification(registro.whatsapp).slice(-10);
  const validPhone = /^\d{10}$/.test(phone) ? phone : "";
  const email = normalizeCustomerEmail(registro.correo);
  const address = [registro.direccion, registro.barrio]
    .map((item) => cleanCustomerText(item, "", 120))
    .filter(Boolean)
    .join(" - ");
  const includeContact = !options?.minimal && email;
  const includePhone = !options?.minimal && validPhone;

  return {
    type: "Customer",
    person_type: personType,
    id_type: resolveSiigoIdType(registro.tipoDocumento),
    identification,
    ...(checkDigit ? { check_digit: checkDigit } : {}),
    branch_office: 0,
    name: personType === "Company" ? [companyName] : [firstName, lastName],
    active: true,
    vat_responsible: false,
    fiscal_responsibilities: [
      {
        code: "R-99-PN",
        name: "Not responsible",
      },
    ],
    address: {
      address: (
        options?.minimal
          ? "Direccion no registrada"
          : address || "Direccion no registrada"
      ).slice(0, 256),
      city: {
        country_code: config.defaultCountryCode,
        state_code: config.defaultStateCode,
        city_code: config.defaultCityCode,
      },
      ...(config.defaultPostalCode
        ? { postal_code: config.defaultPostalCode }
        : {}),
    },
    ...(includePhone
      ? {
          phones: [
            {
              indicative: "57",
              number: validPhone,
            },
          ],
        }
      : {}),
    ...(includeContact
      ? {
          contacts: [
            {
              first_name:
                personType === "Company" ? companyName.slice(0, 50) : firstName,
              last_name: personType === "Company" ? "" : lastName,
              email,
              ...(includePhone
                ? {
                    phone: {
                      indicative: "57",
                      number: validPhone,
                    },
                  }
                : {}),
            },
          ],
        }
      : {}),
  };
}

function buildObservations(registro: RegistroSiigoInput, incluirPagos = false) {
  if (String(registro.siigoObservaciones || "").trim()) {
    return String(registro.siigoObservaciones).trim().slice(0, 4000);
  }

  const pagosFinanciados = (incluirPagos ? registro.fiscal?.financieras ?? [] : [])
    .filter(f => f.valorBruto > 0 && f.nombre?.trim())
    .map(f => `${f.nombre} COP ${f.valorBruto.toFixed(2)}`);
  return [
    `Registro CONECTAMOS #${registro.id}`,
    registro.puntoVenta ? `Sede/punto: ${registro.puntoVenta}` : null,
    registro.referenciaEquipo ? `Referencia: ${registro.referenciaEquipo}` : null,
    registro.serialImei ? `IMEI: ${registro.serialImei}` : null,
    pagosFinanciados.length
      ? `Pago por financiera: ${pagosFinanciados.join(", ")}`
      : registro.plataformaCredito ? `Forma comercial: ${registro.plataformaCredito}` : null,
  ]
    .filter(Boolean)
    .join(" | ")
    .slice(0, 4000);
}

async function findCustomerByIdentification(
  config: SiigoConfig,
  identification: string
) {
  const params = new URLSearchParams({
    identification,
    branch_office: "0",
    active: "true",
    type: "Customer",
    page: "1",
    page_size: "100",
  });
  const response = await siigoFetch<SiigoCustomerLookupResponse>(
    config,
    `/customers?${params.toString()}`,
    {
      method: "GET",
    }
  );

  // Siigo puede devolver otras sucursales aunque se consulte la principal.
  // Solo una respuesta realmente vacía autoriza intentar el alta de un tercero.
  const resultados = response.results ?? [];
  if (!resultados.length && !response.pagination?.total_results) return null;
  const principales = resultados.filter(c =>
    String(c?.identification ?? "").trim() === identification && Number(c.branch_office ?? 0) === 0
  );
  if (principales.length !== 1 || (response.pagination?.total_results ?? 0) > resultados.length) {
    throw new SiigoValidationError("Siigo no identificó una única sucursal principal del comprador. Requiere conciliación.");
  }
  return principales[0];
}

async function createCustomer(
  config: SiigoConfig,
  registro: RegistroSiigoInput,
  options?: { minimal?: boolean }
) {
  const payload = buildCustomerCreatePayload(registro, config, options);

  return siigoFetch<SiigoCustomer>(config, "/customers", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

async function ensureCustomerForInvoice(
  config: SiigoConfig,
  registro: RegistroSiigoInput
) {
  const identification = getSiigoIdentificationData(
    registro.tipoDocumento,
    registro.documentoNumero
  ).identification;

  if (!identification) {
    throw new SiigoValidationError("El registro no tiene identificacion valida");
  }

  const existingCustomer = await findCustomerByIdentification(
    config,
    identification
  );

  if (existingCustomer) {
    return existingCustomer;
  }

  try {
    return await createCustomer(config, registro);
  } catch (error) {
    if (error instanceof SiigoApiError && [400, 409].includes(error.status)) {
      const customer = await findCustomerByIdentification(
        config,
        identification
      );

      if (customer) {
        return customer;
      }

      if (isSiigoCustomerDataError(error)) {
        try {
          return await createCustomer(config, registro, {
            minimal: true,
          });
        } catch (fallbackError) {
          const customerAfterFallback = await findCustomerByIdentification(
            config,
            identification
          );

          if (customerAfterFallback) {
            return customerAfterFallback;
          }

          throw fallbackError;
        }
      }
    }

    throw error;
  }
}

function getInvoiceProductType(registro: RegistroSiigoInput) {
  return [...new Set(documentoFiscal(registro).lineas.map((l) => l.regla.categoria))].join(", ");
}

function normalizeCatalogText(value: unknown) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toUpperCase();
}

async function getSiigoTaxes(config: SiigoAuthConfig, renovar = false) {
  if (!renovar && taxesCache && taxesCache.expiresAt > Date.now()) {
    return taxesCache.taxes;
  }

  const response = await siigoFetch<unknown>(config, "/taxes", {
    method: "GET",
  });
  const taxes = extractCatalogItems(response).map((item) => ({
    id: Number(item.id),
    name: String(item.name || ""),
    type: String(item.type || ""),
    percentage: Number(item.percentage),
    active: item.active === true,
  }));

  taxesCache = {
    taxes,
    expiresAt: Date.now() + 10 * 60 * 1000,
  };

  return taxes;
}

async function validarImpuestos(config: SiigoAuthConfig, fiscal: DocumentoFiscalSiigo, renovar = false) {
  const conImpuesto = fiscal.lineas.filter((l) => l.regla.impuestoSiigoId || l.regla.tratamiento === "GRAVADO");
  if (!conImpuesto.length) return;
  const catalogo = await getSiigoTaxes(config, renovar);
  for (const { regla } of conImpuesto) {
    const impuesto = catalogo.find((t) => t.id === regla.impuestoSiigoId);
    const tipo = normalizeCatalogText(impuesto?.type || "");
    if (!impuesto || impuesto.active !== true || impuesto.percentage !== regla.porcentaje ||
        (tipo !== "IVA" && (tipo || !/^IVA\b/.test(normalizeCatalogText(impuesto.name || ""))))) {
      throw new SiigoConfigurationError([`IVA activo de ${regla.porcentaje}% para ${regla.categoria} en Siigo`]);
    }
  }
}

function coincideProducto19(producto: Record<string, unknown>, impuestoId: number | null) {
  const impuestos = toObjectArray(producto.taxes);
  return producto.code === CODIGO_BIEN_IVA19 && producto.active === true &&
    Array.isArray(producto.taxes) && producto.taxes.length === 1 &&
    impuestos.length === 1 && Number(impuestos[0].id) === impuestoId;
}

// Las líneas proceden de la venta aprobada. Nunca sustituir códigos en una
// venta anterior ni extender la regla de equipos a servicios al mismo tipo.
async function validarBienes19(config: SiigoAuthConfig, fiscal: DocumentoFiscalSiigo) {
  const bienes = fiscal.lineas.filter(l => esBienIva19(l.regla));
  if (!bienes.length) return;
  if (bienes.some(l => l.regla.codigoSiigo !== CODIGO_BIEN_IVA19)) {
    throw new SiigoConfigurationError(["regla original incompatible con el producto 001 al 19 %. Revisar la venta sin reclasificarla"]);
  }
  const catalogo = extractCatalogItems(await siigoFetch<unknown>(config, "/products?code=" + CODIGO_BIEN_IVA19, { method: "GET" }));
  if (!bienes.every(l => catalogo.some(p => coincideProducto19(p, l.regla.impuestoSiigoId)))) {
    throw new SiigoConfigurationError(["producto 001 activo con el mismo impuesto de IVA del 19 % que la venta"]);
  }
}

function extractCatalogItems(value: unknown) {
  if (Array.isArray(value)) {
    return value.filter(
      (item): item is Record<string, unknown> =>
        Boolean(item) && typeof item === "object"
    );
  }

  if (!value || typeof value !== "object") {
    return [];
  }

  const record = value as Record<string, unknown>;

  for (const key of ["results", "data", "items"]) {
    if (Array.isArray(record[key])) {
      return record[key].filter(
        (item): item is Record<string, unknown> =>
          Boolean(item) && typeof item === "object"
      );
    }
  }

  return [];
}

type SiigoListResponse<T> = {
  pagination?: {
    page?: number;
    page_size?: number;
    total_results?: number;
  };
  results?: T[];
};

type SiigoReportDocument = SiigoInvoiceResponse & {
  payments?: unknown;
  items?: unknown;
};

type SiigoReportSummary = {
  cantidad: number;
  valor: number;
  aprobadas: number;
  valorAprobado: number;
};

type SiigoProductReportSummary = {
  codigo: string;
  nombre: string;
  cantidad: number;
  valorBruto: number;
  descuento: number;
  subtotal: number;
  impuestoCargo: number;
  impuestoRetencion: number;
  total: number;
};

type SiigoReportDocumentDetail = {
  nombre: string;
  fecha: string | null;
  estado: string;
  factura: string;
  valor: number;
  incluida: boolean;
};

export type SiigoMonthlyReport = {
  desde: string;
  hasta: string;
  facturas: SiigoReportSummary;
  notasCredito: SiigoReportSummary;
  notasCreditoDetalle: SiigoReportDocumentDetail[];
  productos: SiigoProductReportSummary[];
  totalProductos: Omit<SiigoProductReportSummary, "codigo" | "nombre">;
  neto: number;
  netoAprobado: number;
};

export type SiigoApplianceCorrectionReportRow = {
  estadoCorreccion: string;
  fechaFactura: string | null;
  factura: string;
  estadoFactura: string;
  cliente: string;
  identificacion: string;
  descripcion: string;
  cantidad: number;
  subtotal: number;
  iva19: number;
  totalAfectado: number;
  totalFactura: number;
  documentoSiigo: string;
  centroCosto: string;
  notaCredito: string;
  estadoNotaCredito: string;
  fechaNotaCredito: string | null;
  facturaUrl: string;
  notaCreditoUrl: string;
};

export type SiigoApplianceCorrectionReport = {
  desde: string;
  hasta: string;
  facturasRevisadas: number;
  facturasAfectadas: number;
  pendientesCorreccion: number;
  corregidasConNotaCredito: number;
  valorAfectado: number;
  valorPendiente: number;
  registros: SiigoApplianceCorrectionReportRow[];
};

function sumDocumentItems(value: unknown) {
  if (!Array.isArray(value)) {
    return 0;
  }

  return value.reduce((total, item) => {
    if (!item || typeof item !== "object") {
      return total;
    }

    const row = item as Record<string, unknown>;
    const quantity = toNumber(row.quantity) || 1;
    const price = toNumber(row.price);
    const totalValue = toNumber(row.total);

    return total + (totalValue > 0 ? totalValue : quantity * price);
  }, 0);
}

function sumDocumentPayments(value: unknown) {
  if (!Array.isArray(value)) {
    return 0;
  }

  return value.reduce((total, item) => {
    if (!item || typeof item !== "object") {
      return total;
    }

    return total + toNumber((item as Record<string, unknown>).value);
  }, 0);
}

function getReportDocumentTotal(document: SiigoReportDocument) {
  const directTotal = toNumber(document.total);

  if (directTotal > 0) {
    return directTotal;
  }

  const paymentTotal = sumDocumentPayments(document.payments);

  if (paymentTotal > 0) {
    return paymentTotal;
  }

  return sumDocumentItems(document.items);
}

function toObjectArray(value: unknown) {
  return Array.isArray(value)
    ? value.filter(
        (item): item is Record<string, unknown> =>
          Boolean(item) && typeof item === "object"
      )
    : [];
}

function readNestedText(record: Record<string, unknown>, keys: string[]) {
  for (const key of keys) {
    const parts = key.split(".");
    let current: unknown = record;

    for (const part of parts) {
      if (!current || typeof current !== "object") {
        current = null;
        break;
      }

      current = (current as Record<string, unknown>)[part];
    }

    const text = String(current || "").trim();

    if (text) {
      return text;
    }
  }

  return "";
}

function sumPercentageOrValue(
  values: unknown,
  subtotal: number,
  mode: "charge" | "retention"
) {
  return toObjectArray(values).reduce((total, item) => {
    const label = [
      item.name,
      item.description,
      item.type,
      item.tax_type,
      item.category,
    ]
      .map((value) => String(value || "").trim().toUpperCase())
      .join(" ");
    const isRetention =
      label.includes("RET") ||
      label.includes("RETE") ||
      label.includes("RETENCION") ||
      label.includes("RETENCIÓN");

    if (mode === "retention" && !isRetention) {
      return total;
    }

    if (mode === "charge" && isRetention) {
      return total;
    }

    const explicitValue =
      toNumber(item.value) ||
      toNumber(item.amount) ||
      toNumber(item.tax_value) ||
      toNumber(item.total);

    if (explicitValue > 0) {
      return total + explicitValue;
    }

    const percentage =
      toNumber(item.percentage) ||
      toNumber(item.rate) ||
      toNumber(item.percent);

    return percentage > 0 ? total + (subtotal * percentage) / 100 : total;
  }, 0);
}

function getProductLineValues(item: Record<string, unknown>, sign: number) {
  const quantity = toNumber(item.quantity) || 1;
  const price = toNumber(item.price);
  const gross =
    toNumber(item.gross_value) ||
    toNumber(item.gross) ||
    toNumber(item.value) ||
    price * quantity;
  const discount =
    toNumber(item.discount) ||
    toNumber((item.discount as Record<string, unknown> | undefined)?.value);
  const subtotal =
    toNumber(item.subtotal) ||
    toNumber(item.net_value) ||
    Math.max(gross - discount, 0);
  const chargeTax = sumPercentageOrValue(item.taxes, subtotal, "charge");
  const retentionTax =
    sumPercentageOrValue(item.withholdings, subtotal, "retention") +
    sumPercentageOrValue(item.retentions, subtotal, "retention") +
    sumPercentageOrValue(item.taxes, subtotal, "retention");

  return {
    cantidad: quantity * sign,
    valorBruto: gross * sign,
    descuento: discount * sign,
    subtotal: subtotal * sign,
    impuestoCargo: chargeTax * sign,
    impuestoRetencion: retentionTax * sign,
    total: (subtotal + chargeTax - retentionTax) * sign,
  };
}

function summarizeProductsFromDocuments(
  invoices: SiigoReportDocument[],
  creditNotes: SiigoReportDocument[]
) {
  const rows = new Map<string, SiigoProductReportSummary>();

  const addDocuments = (documents: SiigoReportDocument[], sign: number) => {
    for (const document of documents) {
      for (const item of toObjectArray(document.items)) {
        const codigo =
          readNestedText(item, ["code", "item.code", "product.code"]) ||
          "SIN CODIGO";
        const nombre =
          readNestedText(item, [
            "description",
            "name",
            "item.name",
            "product.name",
          ]) || "Producto sin nombre";
        const key = `${codigo}::${nombre}`;
        const current =
          rows.get(key) ||
          ({
            codigo,
            nombre,
            cantidad: 0,
            valorBruto: 0,
            descuento: 0,
            subtotal: 0,
            impuestoCargo: 0,
            impuestoRetencion: 0,
            total: 0,
          } satisfies SiigoProductReportSummary);
        const values = getProductLineValues(item, sign);

        current.cantidad += values.cantidad;
        current.valorBruto += values.valorBruto;
        current.descuento += values.descuento;
        current.subtotal += values.subtotal;
        current.impuestoCargo += values.impuestoCargo;
        current.impuestoRetencion += values.impuestoRetencion;
        current.total += values.total;
        rows.set(key, current);
      }
    }
  };

  addDocuments(invoices, 1);
  addDocuments(creditNotes, -1);

  const productos = Array.from(rows.values()).sort((a, b) =>
    a.codigo.localeCompare(b.codigo, "es")
  );
  const totalProductos = productos.reduce(
    (total, item) => {
      total.cantidad += item.cantidad;
      total.valorBruto += item.valorBruto;
      total.descuento += item.descuento;
      total.subtotal += item.subtotal;
      total.impuestoCargo += item.impuestoCargo;
      total.impuestoRetencion += item.impuestoRetencion;
      total.total += item.total;

      return total;
    },
    {
      cantidad: 0,
      valorBruto: 0,
      descuento: 0,
      subtotal: 0,
      impuestoCargo: 0,
      impuestoRetencion: 0,
      total: 0,
    }
  );

  return {
    productos,
    totalProductos,
  };
}

function normalizeDocumentName(value: unknown) {
  return String(value || "").trim().toUpperCase();
}

function getCreditNoteInvoiceReference(document: SiigoReportDocument) {
  const invoice =
    document.invoice && typeof document.invoice === "object"
      ? (document.invoice as Record<string, unknown>)
      : null;

  return {
    id: String(invoice?.id || "").trim(),
    name: normalizeDocumentName(invoice?.name),
  };
}

function hasReportDocumentStatusMarker(document: SiigoReportDocument) {
  return [
    document.status,
    document.stamp?.status,
    document.stamp?.cufe,
    document.stamp?.cude,
  ].some((item) => Boolean(toNullableText(item)));
}

function shouldIncludeCreditNoteInProductReport(document: SiigoReportDocument) {
  if (!hasReportDocumentStatusMarker(document)) {
    return true;
  }

  return isReportDocumentApproved(document);
}

// Los períodos históricos conservan su criterio de vinculación local.
// Para documentos nuevos la fecha de la nota determina el período del ajuste.
function filterCreditNotesForProductReport(invoices: SiigoReportDocument[], creditNotes: SiigoReportDocument[]) {
  const ids = new Set(invoices.map((factura) => String(factura.id || "").trim()).filter(Boolean));
  const nombres = new Set(invoices.map((factura) => normalizeDocumentName(factura.name)).filter(Boolean));
  return creditNotes.filter((nota) => {
    if (!shouldIncludeCreditNoteInProductReport(nota)) return false;
    if ((getReportDocumentDate(nota) || "") >= INICIO_IVA_MOVILES) return true;
    const ref = getCreditNoteInvoiceReference(nota);
    return (!ref.id && !ref.name) || ids.has(ref.id) || nombres.has(ref.name);
  });
}

function isReportDocumentApproved(document: SiigoReportDocument) {
  const values = [
    document.status,
    document.stamp?.status,
    document.stamp?.cufe,
    document.stamp?.cude,
  ]
    .map((item) => String(item || "").trim().toUpperCase())
    .filter(Boolean);

  return values.some(
    (value) =>
      value.includes("APPROV") ||
      value.includes("ACCEPT") ||
      value.includes("APROB") ||
      value.includes("ACEPT")
  );
}

function summarizeReportDocuments(
  documents: SiigoReportDocument[]
): SiigoReportSummary {
  return documents.reduce<SiigoReportSummary>(
    (summary, document) => {
      const value = getReportDocumentTotal(document);
      const approved = isReportDocumentApproved(document);

      summary.cantidad += 1;
      summary.valor += value;

      if (approved) {
        summary.aprobadas += 1;
        summary.valorAprobado += value;
      }

      return summary;
    },
    {
      cantidad: 0,
      valor: 0,
      aprobadas: 0,
      valorAprobado: 0,
    }
  );
}

function toSiigoReportDateStart(date: string) {
  return `${date}T00:00:00Z`;
}

function toSiigoReportDateEnd(date: string) {
  return `${date}T23:59:59Z`;
}

function extractDateOnly(value: unknown) {
  const text = toNullableText(value);

  if (!text) {
    return null;
  }

  const directMatch = text.match(/^(\d{4})[-/](\d{2})[-/](\d{2})/);

  if (directMatch) {
    return `${directMatch[1]}-${directMatch[2]}-${directMatch[3]}`;
  }

  const parsed = new Date(text);

  if (Number.isNaN(parsed.getTime())) {
    return null;
  }

  return parsed.toISOString().slice(0, 10);
}

function getReportDocumentDate(document: SiigoReportDocument) {
  const metadata =
    document.metadata && typeof document.metadata === "object"
      ? document.metadata
      : {};

  return (
    extractDateOnly(document.date) ||
    extractDateOnly(metadata.created) ||
    extractDateOnly(document.created) ||
    extractDateOnly(document.created_at)
  );
}

function isReportDocumentInRange(
  document: SiigoReportDocument,
  dateStart: string,
  dateEnd: string
) {
  const date = getReportDocumentDate(document);

  return !date || (date >= dateStart && date <= dateEnd);
}

function getReportDocumentLabel(document: SiigoReportDocument) {
  const name = toNullableText(document.name);

  if (name) {
    return name;
  }

  const prefix = toNullableText(document.prefix);
  const number = toNullableText(document.number);

  return [prefix, number].filter(Boolean).join("-") || "Sin numero";
}

function getReportDocumentStatusLabel(document: SiigoReportDocument) {
  return [
    document.status,
    document.stamp?.status,
    document.stamp?.cufe ? "CUFE/CUDE" : null,
  ]
    .map((item) => toNullableText(item))
    .filter(Boolean)
    .join(" / ");
}

function buildCreditNoteReportDetails(
  creditNotes: SiigoReportDocument[],
  includedCreditNotes: SiigoReportDocument[]
) {
  const included = new Set(includedCreditNotes);

  return creditNotes
    .map((creditNote) => {
      const invoiceReference = getCreditNoteInvoiceReference(creditNote);

      return {
        nombre: getReportDocumentLabel(creditNote),
        fecha: getReportDocumentDate(creditNote),
        estado: getReportDocumentStatusLabel(creditNote) || "Sin estado",
        factura: invoiceReference.name || invoiceReference.id || "-",
        valor: getReportDocumentTotal(creditNote),
        incluida: included.has(creditNote),
      };
    })
    .sort((a, b) => b.valor - a.valor);
}

function getReportCustomer(document: SiigoReportDocument) {
  const customer =
    document.customer && typeof document.customer === "object"
      ? (document.customer as Record<string, unknown>)
      : {};
  const rawName = customer.name;
  const name = Array.isArray(rawName)
    ? rawName.map((value) => String(value || "").trim()).filter(Boolean).join(" ")
    : String(
        rawName ||
          customer.commercial_name ||
          customer.identification ||
          ""
      ).trim();

  return {
    name,
    identification: String(customer.identification || "").trim(),
  };
}

function isVat19Tax(
  tax: Record<string, unknown>,
  vat19TaxIds: Set<string>
) {
  const percentage =
    toNumber(tax.percentage) ||
    toNumber(tax.rate) ||
    toNumber(tax.percent);
  const taxId = String(tax.id || "").trim();
  const label = normalizeCatalogText(
    [tax.type, tax.name, tax.description].filter(Boolean).join(" ")
  );

  return (
    Math.abs(percentage - 19) < 0.0001 ||
    (taxId && vat19TaxIds.has(taxId)) ||
    (label.includes("IVA") && percentage === 19)
  );
}

function findInvoiceCreditNote(
  invoice: SiigoReportDocument,
  creditNotes: SiigoReportDocument[]
) {
  const invoiceId = String(invoice.id || "").trim();
  const invoiceName = normalizeDocumentName(getReportDocumentLabel(invoice));
  const matches = creditNotes
    .filter((creditNote) => {
      const reference = getCreditNoteInvoiceReference(creditNote);
      return (
        (invoiceId && reference.id === invoiceId) ||
        (invoiceName && reference.name === invoiceName)
      );
    })
    .sort((left, right) => {
      const approvalDifference =
        Number(isReportDocumentApproved(right)) -
        Number(isReportDocumentApproved(left));

      if (approvalDifference !== 0) {
        return approvalDifference;
      }

      return (
        (getSiigoDocumentCreatedAt(right)?.getTime() || 0) -
        (getSiigoDocumentCreatedAt(left)?.getTime() || 0)
      );
    });

  return matches[0] || null;
}

export async function getSiigoApplianceCorrectionReport(
  dateStart: string,
  dateEnd: string
): Promise<SiigoApplianceCorrectionReport> {
  const config = getSiigoAuthConfig();
  const invoices = await fetchSiigoReportDocuments(
    config,
    "/invoices",
    dateStart,
    dateEnd
  );
  await wait(500);
  const creditNotes = await fetchSiigoReportDocuments(
    config,
    "/credit-notes",
    dateStart,
    dateEnd
  );
  await wait(500);
  const taxes = await getSiigoTaxes(config);
  const vat19TaxIds = new Set(
    taxes
      .filter(
        (tax) =>
          tax.active !== false &&
          Math.abs(Number(tax.percentage) - 19) < 0.0001 &&
          normalizeCatalogText(`${tax.type || ""} ${tax.name || ""}`).includes(
            "IVA"
          )
      )
      .map((tax) => String(tax.id || "").trim())
      .filter(Boolean)
  );
  const registros: SiigoApplianceCorrectionReportRow[] = [];

  for (const invoice of invoices) {
    const affectedItems = toObjectArray(invoice.items).filter((item) => {
      const code = readNestedText(item, [
        "code",
        "item.code",
        "product.code",
      ]);

      return (
        code === "002" &&
        toObjectArray(item.taxes).some((tax) => isVat19Tax(tax, vat19TaxIds))
      );
    });

    if (affectedItems.length === 0) {
      continue;
    }

    const values = affectedItems.reduce<{
      cantidad: number;
      subtotal: number;
      iva19: number;
      totalAfectado: number;
    }>(
      (summary, item) => {
        const itemValues = getProductLineValues(item, 1);
        summary.cantidad += itemValues.cantidad;
        summary.subtotal += itemValues.subtotal;
        summary.iva19 += itemValues.impuestoCargo;
        summary.totalAfectado +=
          itemValues.subtotal + itemValues.impuestoCargo;
        return summary;
      },
      {
        cantidad: 0,
        subtotal: 0,
        iva19: 0,
        totalAfectado: 0,
      }
    );
    const creditNote = findInvoiceCreditNote(invoice, creditNotes);
    const invoiceApproved = isReportDocumentApproved(invoice);
    const creditNoteApproved =
      Boolean(creditNote) && isReportDocumentApproved(creditNote!);
    const customer = getReportCustomer(invoice);

    registros.push({
      estadoCorreccion: creditNoteApproved
        ? "CORREGIDA CON NC"
        : creditNote
          ? "REVISAR ESTADO NC"
          : invoiceApproved
            ? "PENDIENTE NC"
            : "REVISAR FACTURA NO APROBADA",
      fechaFactura: getReportDocumentDate(invoice),
      factura: getReportDocumentLabel(invoice),
      estadoFactura: getReportDocumentStatusLabel(invoice) || "Sin estado",
      cliente: customer.name,
      identificacion: customer.identification,
      descripcion: affectedItems
        .map((item) =>
          readNestedText(item, [
            "description",
            "name",
            "item.name",
            "product.name",
          ])
        )
        .filter(Boolean)
        .join(" | "),
      cantidad: values.cantidad,
      subtotal: roundMoney(values.subtotal),
      iva19: roundMoney(values.iva19),
      totalAfectado: roundMoney(values.totalAfectado),
      totalFactura: roundMoney(getReportDocumentTotal(invoice)),
      documentoSiigo: readNestedText(invoice, [
        "document.name",
        "document.id",
      ]),
      centroCosto: readNestedText(invoice, [
        "cost_center.name",
        "cost_center.id",
        "cost_center",
      ]),
      notaCredito: creditNote ? getReportDocumentLabel(creditNote) : "",
      estadoNotaCredito: creditNote
        ? getReportDocumentStatusLabel(creditNote)
        : "",
      fechaNotaCredito: creditNote
        ? getReportDocumentDate(creditNote)
        : null,
      facturaUrl: String(invoice.public_url || "").trim(),
      notaCreditoUrl: String(creditNote?.public_url || "").trim(),
    });
  }

  registros.sort((left, right) =>
    `${left.fechaFactura || ""} ${left.factura}`.localeCompare(
      `${right.fechaFactura || ""} ${right.factura}`,
      "es"
    )
  );

  const corregidas = registros.filter(
    (registro) => registro.estadoCorreccion === "CORREGIDA CON NC"
  );
  const pendientes = registros.filter(
    (registro) => registro.estadoCorreccion !== "CORREGIDA CON NC"
  );

  return {
    desde: dateStart,
    hasta: dateEnd,
    facturasRevisadas: invoices.length,
    facturasAfectadas: registros.length,
    pendientesCorreccion: pendientes.length,
    corregidasConNotaCredito: corregidas.length,
    valorAfectado: roundMoney(
      registros.reduce((total, registro) => total + registro.totalAfectado, 0)
    ),
    valorPendiente: roundMoney(
      pendientes.reduce((total, registro) => total + registro.totalAfectado, 0)
    ),
    registros,
  };
}

async function fetchSiigoReportDocuments(
  config: SiigoAuthConfig,
  path: "/invoices" | "/credit-notes",
  dateStart: string,
  dateEnd: string,
  estricto = false
) {
  const pageSize = 100;
  const documents: SiigoReportDocument[] = [];
  const dateStartParam = toSiigoReportDateStart(dateStart);
  const dateEndParam = toSiigoReportDateEnd(dateEnd);

  for (let page = 1; page <= 100; page += 1) {
    const params = new URLSearchParams({
      date_start: dateStartParam,
      date_end: dateEndParam,
      page: String(page),
      page_size: String(pageSize),
    });
    const response = await siigoFetch<SiigoListResponse<SiigoReportDocument>>(
      config,
      `${path}?${params.toString()}`,
      {
        method: "GET",
      }
    );
    if (estricto && !Array.isArray(response?.results)) {
      throw new SiigoValidationError("Siigo no devolvió un listado verificable de notas crédito. No se emitirá otra nota.");
    }
    const results = Array.isArray(response?.results) ? response.results : [];

    documents.push(
      ...results.filter((document) =>
        isReportDocumentInRange(document, dateStart, dateEnd)
      )
    );

    const totalResults = Number(response?.pagination?.total_results || 0);

    if (
      results.length < pageSize ||
      (totalResults > 0 && documents.length >= totalResults)
    ) {
      return documents;
    }

    await wait(500);
  }

  if (estricto) throw new SiigoValidationError("No se completó la consulta de notas crédito. Requiere conciliación antes de continuar.");
  return documents;
}

export type SiigoCreditNoteMatch = {
  id: string;
  name: string | null;
  status: string | null;
  url: string | null;
  createdAt: Date | null;
  fecha: string;
  total: number;
  documento: SiigoInvoiceResponse;
};

// Ni el CUFE/CUDE por sí solo ni la fecha de creación en Siigo acreditan
// aceptación de la DIAN o el período fiscal del documento.
export function fechaAceptadaDian(documento: SiigoInvoiceResponse) {
  const fecha = documento.date;
  if (documento.annulled === true || String(documento.stamp?.status).trim().toUpperCase() !== "ACCEPTED" ||
      /REJECT|RECHAZ|ERROR|VOID|CANCEL|ANN?UL|DRAFT|BORRADOR|PENDING|PENDIENTE/i.test(String(documento.status)) ||
      typeof fecha !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(fecha) ||
      !Number.isFinite(Date.parse(fecha)) || new Date(fecha).toISOString().slice(0, 10) !== fecha) return null;
  return fecha;
}

function siigoCreditNoteLookupDate(value: Date | string | null | undefined) {
  const parsed =
    value instanceof Date ? new Date(value) : new Date(String(value || ""));

  if (Number.isNaN(parsed.getTime())) {
    parsed.setTime(Date.now() - 366 * 24 * 60 * 60 * 1000);
  }

  return parsed;
}

function siigoDateOnly(value: Date) {
  return value.toISOString().slice(0, 10);
}

function getSiigoDocumentCreatedAt(document: SiigoReportDocument) {
  const metadata =
    document.metadata && typeof document.metadata === "object"
      ? document.metadata
      : {};
  const raw =
    metadata.created || document.created_at || document.created || document.date;
  const parsed = new Date(String(raw || ""));

  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export async function findSiigoCreditNoteForInvoice(input: {
  creditNoteId?: string | null;
  control?: ControlSiigo | null;
  controlFactura?: ControlSiigo | null;
  invoiceId: string | null;
  invoiceName?: string | null;
  invoiceCreatedAt?: Date | string | null;
  fiscal: DocumentoFiscalSiigo;
}): Promise<SiigoCreditNoteMatch | null> {
  const expectedId = String(input.invoiceId || "").trim();
  const expectedName = normalizeDocumentName(input.invoiceName);

  if (!expectedId) throw new SiigoValidationError("La nota requiere el identificador de la factura original.");

  const start = siigoCreditNoteLookupDate(input.invoiceCreatedAt);
  start.setUTCDate(start.getUTCDate() - 2);
  const end = new Date();
  end.setUTCDate(end.getUTCDate() + 2);
  const creditNotes = await fetchSiigoReportDocuments(
    getSiigoAuthConfig(),
    "/credit-notes",
    siigoDateOnly(start),
    siigoDateOnly(end),
    true
  );
  // Una nota pendiente o incompatible tampoco permite crear una segunda.
  const matches = creditNotes.filter((nota) => {
    const ref = getCreditNoteInvoiceReference(nota);
    return ref.id === expectedId || Boolean(expectedName && ref.name === expectedName);
  });
  const ids = new Set(matches.map(nota => String(nota.id || "").trim()));
  if (ids.has("")) throw new SiigoValidationError("Una nota crédito vinculada no tiene identificador verificable. Requiere conciliación.");
  const observado = String(input.creditNoteId || "").trim();
  if (ids.size > 1 || (observado && [...ids].some(id => id !== observado))) {
    throw new SiigoValidationError("Hay notas crédito con identificadores distintos para esta factura. Requiere conciliación. No se emitirá otra nota.");
  }
  const id = observado || [...ids][0];
  if (!id) return null;
  // El listado puede resumir la respuesta o conservar un estado anterior.
  // El detalle del mismo ID es la fuente verificable para la conciliación.
  const match = await siigoFetch<SiigoCreditNoteResponse>(
    getSiigoAuthConfig(), `/credit-notes/${encodeURIComponent(id)}`, { method: "GET" }
  );
  if (!match || String(match.id || "").trim() !== id) {
    throw new SiigoValidationError("El detalle de la nota crédito no coincide con su identificador. Requiere conciliación.");
  }
  const referencia = getCreditNoteInvoiceReference(match).id;
  if (!referencia || referencia !== expectedId) {
    throw new SiigoValidationError(referencia
      ? "La nota crédito consultada corresponde a otra factura. Requiere conciliación."
      : "La nota crédito consultada no identifica la factura original. Requiere conciliación.");
  }
  const aceptacion = String(match.stamp?.status || "").trim().toUpperCase();
  if (aceptacion !== "ACCEPTED") {
    throw new SiigoValidationError(aceptacion === "REJECTED"
      ? "La DIAN rechazó la nota crédito existente. Corrige ese documento en Siigo. No se emitirá otra nota."
      : "La nota crédito existente está pendiente de aceptación por la DIAN. Se conserva la venta. No se emitirá otra nota.");
  }
  const fecha = fechaAceptadaDian(match);
  if (!fecha) throw new SiigoValidationError("La nota crédito aceptada requiere verificar su fecha de emisión o su estado de anulación. No se emitirá otra nota.");
  validarRespuesta(match, input.fiscal, input.control);
  if (input.controlFactura) validarAnulacion(match, input.controlFactura);

  return {
    id,
    name: getReportDocumentLabel(match),
    status: match.stamp?.status || null,
    url: toNullableText(match.public_url),
    createdAt: getSiigoDocumentCreatedAt(match),
    fecha,
    total: Number(match.total),
    documento: match,
  };
}

export async function getSiigoMonthlyReport(
  dateStart: string,
  dateEnd: string
): Promise<SiigoMonthlyReport> {
  const config = getSiigoAuthConfig();
  const [invoices, creditNotes] = await Promise.all([
    fetchSiigoReportDocuments(config, "/invoices", dateStart, dateEnd),
    fetchSiigoReportDocuments(config, "/credit-notes", dateStart, dateEnd),
  ]);
  const reportCreditNotes = filterCreditNotesForProductReport(invoices, creditNotes);
  const facturas = summarizeReportDocuments(invoices);
  const notasCredito = summarizeReportDocuments(reportCreditNotes);
  const productReport = summarizeProductsFromDocuments(
    invoices,
    reportCreditNotes
  );
  const notasCreditoDetalle = buildCreditNoteReportDetails(
    creditNotes,
    reportCreditNotes
  );

  return {
    desde: dateStart,
    hasta: dateEnd,
    facturas,
    notasCredito,
    notasCreditoDetalle,
    productos: productReport.productos,
    totalProductos: productReport.totalProductos,
    neto: productReport.totalProductos.total || facturas.valor - notasCredito.valor,
    netoAprobado: facturas.valorAprobado - notasCredito.valorAprobado,
  };
}

type TipoDescuentoSiigo = "Value" | "Percentage";

function tiposDeComprobante(respuesta: unknown): SiigoDocumentType[] {
  if (respuesta && typeof respuesta === "object" && "id" in respuesta && toPositiveInt(respuesta.id)) {
    return [respuesta as SiigoDocumentType];
  }
  return extractCatalogItems(respuesta) as SiigoDocumentType[];
}

function consecutivoSiigo(tipo: SiigoDocumentType): number | null {
  if (tipo.automatic_number === true) return null;
  if (tipo.automatic_number !== false) {
    throw new SiigoConfigurationError(["modalidad de numeración del comprobante"]);
  }
  const numero = Number(tipo.consecutive);
  if (Number.isSafeInteger(numero) && numero > 0) return numero;
  throw new SiigoConfigurationError([
    `consecutivo disponible para document.id ${tipo.id}`,
  ]);
}

async function obtenerTipoFactura(config: SiigoConfig, id: number) {
  const response = await siigoFetch<unknown>(
    config,
    "/document-types?type=FV",
    {
      method: "GET",
    }
  );
  const documentType = tiposDeComprobante(response).find(
    (item) => Number(item.id) === id
  );

  if (!documentType || documentType.active === false) {
    throw new SiigoConfigurationError([
      `document.id ${id} no existe en tipos de factura Siigo`,
    ]);
  }

  return documentType;
}

async function getInvoiceDocument(config: SiigoConfig, fiscal: DocumentoFiscalSiigo) {
  const tipo = await obtenerTipoFactura(config, config.documentId);
  return { number: consecutivoSiigo(tipo), tipoDescuento: validarTipoDescuento(fiscal, tipo) };
}

function validarTipoDescuento(fiscal: DocumentoFiscalSiigo, tipo: SiigoDocumentType): TipoDescuentoSiigo {
  const modalidad = tipo.discount_type;
  const conDescuento = fiscal.lineas.filter((linea) => linea.descuento > 0);
  if (conDescuento.length && modalidad !== "Value" && modalidad !== "Percentage") {
    throw new SiigoConfigurationError(["modalidad de descuento por ítem del comprobante Siigo"]);
  }
  if (tipo.decimals === false && fiscal.lineas.some((l) =>
    !Number.isInteger(l.neto) || !Number.isInteger(l.iva) || !Number.isInteger(descuentoSinIva(l)))) {
    throw new SiigoConfigurationError(["comprobante Siigo con decimales para conservar el IVA exacto"]);
  }
  // Comprobar el redondeo antes de cualquier alta de cliente o de documento.
  const tipoDescuento = modalidad === "Percentage" ? "Percentage" : "Value";
  for (const linea of conDescuento) precioConDescuento(linea, tipoDescuento);
  return tipoDescuento;
}

async function resolveCreditNoteDocumentId(
  config: SiigoConfig, fiscal: DocumentoFiscalSiigo, invoice: SiigoInvoiceResponse,
  control?: ControlSiigo | null
) {
  const explicitDocumentId = toPositiveInt(
    process.env.SIIGO_CREDIT_NOTE_DOCUMENT_ID
  );

  const response = await siigoFetch<unknown>(
    config,
    "/document-types?type=NC",
    {
      method: "GET",
    }
  );
  const activeDocuments = tiposDeComprobante(response).filter((item) => {
    const id = Number(item.id);
    return Number.isInteger(id) && id > 0 && item.active !== false &&
      (explicitDocumentId === null || id === explicitDocumentId);
  });

  if (activeDocuments.length === 1) {
    const nota = activeDocuments[0];
    const number = consecutivoSiigo(nota);
    let tipo = nota;
    if (nota.discount_type == null && fiscal.lineas.some((l) => l.descuento > 0)) {
      // Algunos catálogos de NC omiten la modalidad. Preferir el dato validado
      // al facturar, incluso si después cambió la configuración de la sede.
      if (control) {
        const modalidad = control.descuentos.some(p => p != null) ? "Percentage" : "Value";
        if (control.descuentos.length !== fiscal.lineas.length ||
            fiscal.lineas.some((linea, i) => linea.descuento > 0 && modalidad === "Percentage" &&
              precioConDescuento(linea, modalidad).discount !== control.descuentos[i])) {
          throw new SiigoValidationError("El descuento original de la factura requiere conciliación.");
        }
        tipo = { ...nota, discount_type: modalidad };
      } else {
        const originalId = toPositiveInt(invoice.document?.id);
        if (!originalId) throw new SiigoConfigurationError(["tipo de la factura original para el descuento de la nota"]);
        const original = await obtenerTipoFactura(config, originalId);
        tipo = { ...nota, discount_type: original.discount_type, decimals: nota.decimals ?? original.decimals };
      }
    }
    return { id: Number(nota.id), number, tipoDescuento: validarTipoDescuento(fiscal, tipo) };
  }

  throw new SiigoConfigurationError([
    "SIIGO_CREDIT_NOTE_DOCUMENT_ID (document.id de nota credito Siigo)",
  ]);
}

function resolveCreditNoteReason() {
  return (
    toPositiveInt(process.env.SIIGO_CREDIT_NOTE_REASON_ID) ??
    toPositiveInt(process.env.SIIGO_CREDIT_NOTE_REASON) ??
    2
  );
}

function isUuid(value: unknown) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    String(value || "").trim()
  );
}

function normalizeInvoiceLabel(value: unknown) {
  return String(value || "")
    .trim()
    .toUpperCase();
}

function invoiceHasElectronicStamp(invoice: SiigoInvoiceResponse) {
  const stamp = invoice.stamp;
  const cufe = String(stamp?.cufe || "").trim();
  const cude = String(stamp?.cude || "").trim();

  return Boolean(cufe || cude);
}

function describeInvoiceForCreditNote(invoice: SiigoInvoiceResponse) {
  return (
    invoice.name ||
    (invoice.prefix && invoice.number
      ? `${invoice.prefix}-${invoice.number}`
      : null) ||
    (typeof invoice.number === "number" ? String(invoice.number) : null) ||
    invoice.id ||
    "factura Siigo"
  );
}

function describeInvoiceStamp(invoice: SiigoInvoiceResponse) {
  const stamp = invoice.stamp;

  if (!stamp) {
    return "sin informacion DIAN en la consulta de Siigo";
  }

  return [
    stamp.status ? `estado DIAN ${stamp.status}` : "",
    stamp.cufe ? "con CUFE" : "",
    stamp.cude ? "con CUDE" : "",
  ]
    .filter(Boolean)
    .join(", ") || "sin CUFE/CUDE";
}

function assertInvoiceReadyForCreditNote(invoice: SiigoInvoiceResponse) {
  const stamp = invoice.stamp;
  if (fechaAceptadaDian(invoice) && invoiceHasElectronicStamp(invoice)) {
    return;
  }

  const status = String(stamp?.status || "").trim();
  const detail = status ? ` Estado DIAN actual: ${status}.` : "";

  throw new SiigoValidationError(
    `Revisa la fecha, el CUFE/CUDE y la aceptación DIAN de la factura ${describeInvoiceForCreditNote(invoice)} antes de generar una nota crédito.${detail}`
  );
}

function isInvalidDocumentSiigoError(error: unknown): error is SiigoApiError {
  if (!(error instanceof SiigoApiError)) {
    return false;
  }

  const details = error.details;

  if (!details || typeof details !== "object") {
    return false;
  }

  const errors = (details as Record<string, unknown>).Errors;

  return (
    Array.isArray(errors) &&
    errors.some((item) => {
      if (!item || typeof item !== "object") {
        return false;
      }

      return (
        String((item as Record<string, unknown>).Code || "").trim() ===
        "invalid_document"
      );
    })
  );
}

async function fetchInvoiceById(
  config: SiigoAuthConfig,
  invoiceId: string
): Promise<SiigoInvoiceResponse | null> {
  if (!isUuid(invoiceId)) {
    return null;
  }

  try {
    const invoice = await siigoFetch<SiigoInvoiceResponse>(
      config,
      `/invoices/${encodeURIComponent(invoiceId)}`,
      {
        method: "GET",
      }
    );

    return invoice?.id ? invoice : null;
  } catch (error) {
    if (error instanceof SiigoApiError && [400, 404].includes(error.status)) {
      return null;
    }

    throw error;
  }
}

async function findInvoiceByName(
  config: SiigoConfig,
  invoiceName?: string | null
): Promise<SiigoInvoiceResponse | null> {
  const name = String(invoiceName || "").trim();

  if (!name) {
    return null;
  }

  const params = new URLSearchParams({
    name,
    page: "1",
    page_size: "5",
  });
  const response = await siigoFetch<SiigoInvoiceLookupResponse>(
    config,
    `/invoices?${params.toString()}`,
    {
      method: "GET",
    }
  );
  const invoices = response.results || [];
  const exactMatch = invoices.find(
    (invoice) => normalizeInvoiceLabel(invoice.name) === normalizeInvoiceLabel(name)
  );
  const invoice = exactMatch || invoices[0];

  if (!invoice?.id || !isUuid(invoice.id)) {
    return null;
  }

  return (await fetchInvoiceById(config, invoice.id)) || invoice;
}

async function resolveInvoiceForCreditNote(
  config: SiigoConfig,
  invoiceId: string,
  invoiceName?: string | null
) {
  const invoiceFromId = await fetchInvoiceById(config, invoiceId);

  if (invoiceFromId) {
    return invoiceFromId;
  }

  const invoiceFromName = await findInvoiceByName(config, invoiceName);

  if (invoiceFromName) {
    return invoiceFromName;
  }

  if (isUuid(invoiceId)) {
    return {
      id: invoiceId,
      name: invoiceName || undefined,
    } satisfies SiigoInvoiceResponse;
  }

  throw new SiigoValidationError(
    "No se encontro el GUID interno de la factura Siigo para generar la nota credito"
  );
}

// Un renglón por bien o servicio real. Los cobros y desembolsos nunca son ítems.
export function construirItemsSiigo(
  registro: RegistroSiigoInput, nota = false, tipoDescuento: TipoDescuentoSiigo = "Value"
) {
  return documentoFiscal(registro).lineas.map((linea) => {
    const { regla, total, neto, iva, descuento } = linea;
    const { porcentaje, tratamiento, impuestoSiigoId, codigoSiigo } = regla;
    if (!codigoSiigo?.trim() || !linea.descripcion?.trim() || ![total, neto, iva, descuento, porcentaje]
          .every((n) => Number.isFinite(n) && n >= 0) || total <= 0 ||
        (tratamiento === "GRAVADO" ? (!impuestoSiigoId || !porcentaje) : porcentaje !== 0)) {
      throw new SiigoValidationError("Línea sin código, precio o impuesto Siigo válido.");
    }
    const esperado = liquidarLinea(regla, "Control", total);
    if (esperado.neto !== neto || esperado.iva !== iva || esperado.base !== linea.base) {
      throw new SiigoValidationError("La base, el IVA y el precio final no coinciden.");
    }
    const precio = precioConDescuento(linea, tipoDescuento);
    return {
      code: codigoSiigo.trim(),
      description: linea.descripcion.trim().slice(0, 450),
      quantity: 1,
      ...precio,
      ...(tratamiento === "EXCLUIDO" ? { vat_excluded: true } : {}),
      ...(!nota && !descuento && porcentaje > 0 ? { taxed_price: total } : {}),
      taxes: impuestoSiigoId ? [{ id: impuestoSiigoId }] : [],
    };
  });
}

function descuentoSinIva(linea: LineaFiscal) {
  if (!linea.descuento) return 0;
  if (roundMoney(linea.descuento) !== linea.descuento) {
    throw new SiigoValidationError("El descuento requiere pesos con hasta dos decimales.");
  }
  const antes = liquidarLinea(linea.regla, "Control", roundMoney(linea.total + linea.descuento));
  return roundMoney(antes.neto - linea.neto);
}

// El descuento informado es el ahorro final con IVA. Siigo calcula el
// descuento sobre el precio antes de IVA, con hasta seis decimales de precio.
function precioConDescuento(
  linea: LineaFiscal, modalidad: TipoDescuentoSiigo
): { price: number; discount?: number } {
  const factor = 1 + linea.regla.porcentaje / 100;
  const descuento = descuentoSinIva(linea);
  if (!linea.descuento) return { price: Number((linea.total / factor).toFixed(6)) };
  if (descuento <= 0) throw new SiigoValidationError("El descuento sin IVA debe ser positivo.");
  if (modalidad === "Value") {
    return { price: Number((linea.total / factor + descuento).toFixed(6)), discount: descuento };
  }

  // Política local conservadora para el porcentaje por ítem. No sustituir un
  // descuento por otro aproximado ni desplazar la diferencia a los pagos.
  const escala = BigInt(10000);
  const redondear = (n: bigint, d: bigint) => (n + d / BigInt(2)) / d;
  const centimos = (n: number) => BigInt(centavos(n));
  const rebaja = centimos(linea.descuento);
  const bruto = centimos(linea.total) + rebaja;
  const tasa = redondear(rebaja * escala, bruto);
  const tarifa = centimos(linea.regla.porcentaje);
  const precio = redondear(bruto * escala * escala, escala + tarifa);
  const neto = centimos(linea.neto);
  const descuentoNeto = centimos(descuento);
  const final = precio * (escala - tasa);
  if (modalidad !== "Percentage" || tasa <= BigInt(0) || tasa >= escala ||
      redondear(bruto * tasa, escala) !== rebaja ||
      redondear(precio * tasa, escala * escala) !== descuentoNeto ||
      redondear(precio, escala) !== neto + descuentoNeto ||
      redondear(final, escala * escala) !== neto ||
      redondear(final * tarifa, escala * escala * escala) !== centimos(linea.iva)) {
    throw new SiigoValidationError(
      "No es posible expresar el descuento como porcentaje de dos decimales sin cambiar los valores de la venta. Revisa el comprobante en Siigo."
    );
  }
  return { price: Number(precio) / 1000000, discount: Number(tasa) / 100 };
}

// La financiera cubre el crédito del comprador. La sede usa Efectivo
// para esa parte. El banco y la tarjeta de cobros directos son específicos.
type CanalPago = "EFECTIVO" | "TRANSFERENCIA" | "VOUCHER";
type MapaMedios = Partial<Record<Exclude<CanalPago, "EFECTIVO">, number>>;
function mapaMedios(sedeId?: number): MapaMedios {
  const datos = process.env.SIIGO_MEDIOS_VENTA_JSON?.trim();
  if (!datos || !sedeId) return {};
  try {
    const sedes = JSON.parse(datos);
    if (!sedes || typeof sedes !== "object" || Array.isArray(sedes)) throw new Error();
    if (!Object.hasOwn(sedes, sedeId)) return {};
    const mapa = sedes[sedeId];
    if (!mapa || typeof mapa !== "object" || Array.isArray(mapa) ||
        Object.entries(mapa).some(([k,v]) => !["TRANSFERENCIA","VOUCHER"].includes(k) ||
          typeof v !== "number" || !Number.isSafeInteger(v) || v < 1)) throw new Error();
    return mapa;
  } catch {
    throw new SiigoConfigurationError(["mapa de medios de pago válido para la sede"]);
  }
}

async function catalogoPagos(config: SiigoConfig, tipo: "FV" | "NC") {
  return extractCatalogItems(await siigoFetch<unknown>(config, "/payment-types?document_type=" + tipo, {method:"GET"}));
}

function validarMedio(catalogo: Record<string, unknown>[], id: number, credito: boolean, clase: string) {
  const medio = catalogo.find(m => Number(m.id) === id);
  if (!medio || medio.active !== true || medio.due_date !== credito ||
      (clase === "EFECTIVO" && normalizeCatalogText(medio.name) !== "EFECTIVO")) {
    throw new SiigoConfigurationError([
      `medio de pago ${clase} activo ${credito ? "con" : "sin"} vencimiento en el comprobante`,
    ]);
  }
}

// El producto del stand corresponde a telefonía. Otros bienes tienen su regla
// propia. No reemplazar el producto de una línea fiscal ya registrada.
export function validarCodigoLoteSiigo(fiscal: DocumentoFiscalSiigo, codigoSede?: string | null) {
  if (fiscal.lineas.some(({ regla }) =>
    regla.categoria === "TELEFONIA" && esBienIva19(regla) &&
    (codigoSede?.trim() !== CODIGO_BIEN_IVA19 || regla.codigoSiigo !== CODIGO_BIEN_IVA19)
  )) {
    throw new SiigoConfigurationError(["producto 001 en el stand y su regla de telefonía gravada al 19 %. Revisa el lote antes de emitir"]);
  }
}

async function pagosFactura(registro: RegistroSiigoInput, config: SiigoConfig, stand: boolean, fecha: Date) {
  const fiscal = documentoFiscal(registro);
  const catalogo = await catalogoPagos(config, "FV");
  if (stand) {
    const dias = registro.siigoPaymentDueDays ?? registro.sede?.siigoPaymentDueDays;
    if (typeof dias !== "number" || !Number.isSafeInteger(dias) || dias < 0 || dias > 3650) {
      throw new SiigoConfigurationError(["plazo confirmado para el lote de inventario"]);
    }
    validarMedio(catalogo, config.paymentTypeId, dias > 0, "del lote");
    return [{
      id: config.paymentTypeId, value: fiscal.total,
      ...(dias > 0 ? { due_date: formatBogotaDate(addDays(fecha, dias)) } : {}),
    }];
  }
  const canales = new Map<CanalPago, number>();
  const mapa = mapaMedios(registro.sede?.id);
  const sumar = (canal: CanalPago, valor: number) => {
    const importe = centavos(valor);
    if (importe) canales.set(canal, (canales.get(canal) ?? 0) + importe);
  };
  if (!fiscal.financieras?.some(f => f.valorBruto > 0)) {
    throw new SiigoValidationError("Falta el crédito bruto de la financiera.");
  }
  for (const financiera of fiscal.financieras) sumar("EFECTIVO", financiera.valorBruto);
  for (const {tipo,valor} of fiscal.pagos ?? []) {
    if (valor === 0) continue;
    if (tipo !== "EFECTIVO" && tipo !== "TRANSFERENCIA" && tipo !== "VOUCHER")
      throw new SiigoValidationError("Medio de pago sin correspondencia en Siigo.");
    sumar(tipo, valor);
  }
  if ([...canales.values()].reduce((a,b)=>a+b,0) !== centavos(fiscal.total)) {
    throw new SiigoValidationError("Los cobros y créditos originales no concuerdan con la factura financiada.");
  }
  const usados = new Set<number>();
  return [...canales].map(([canal, centimos]): PagoSiigo => {
    const id = canal === "EFECTIVO" ? config.paymentTypeId : mapa[canal];
    if (!id || usados.has(id)) throw new SiigoConfigurationError([`medio específico de ${canal} para esta sede`]);
    usados.add(id);
    validarMedio(catalogo, id, false, canal);
    return { id, value: centimos / 100 };
  });
}

function leerPagos(valor: unknown): PagoSiigo[] {
  const pagos = toObjectArray(valor);
  if (!Array.isArray(valor) || !pagos.length || pagos.length !== valor.length ||
      pagos.some(p => !toPositiveInt(p.id) || p.value == null || !(Number(p.value) > 0) ||
        roundMoney(Number(p.value)) !== Number(p.value) ||
        (p.due_date != null && (typeof p.due_date !== "string" || !/^\d{4}-\d\d-\d\d$/.test(p.due_date))))) {
    throw new SiigoValidationError("El desglose de pagos de Siigo requiere conciliación.");
  }
  return pagos.map(p => ({ id: Number(p.id), value: Number(p.value), ...(p.due_date ? {due_date:String(p.due_date)} : {}) }));
}

function mismosPagos(entrada: unknown, esperados: PagoSiigo[], fechas: boolean) {
  const lista = (pagos: PagoSiigo[]) => pagos.map(p =>
    JSON.stringify([p.id, p.value, fechas ? p.due_date ?? null : null])).sort();
  return JSON.stringify(lista(leerPagos(entrada))) === JSON.stringify(lista(esperados));
}

function comprobarImputacion(doc: SiigoInvoiceResponse, control: ControlSiigo, original: boolean) {
  const cliente = (doc.customer as {identification?:unknown} | undefined)?.identification;
  if ((control.cliente !== null && String(cliente ?? "").trim() !== control.cliente) ||
      (doc.cost_center == null ? null : Number(doc.cost_center)) !== control.centro ||
      Number(doc.seller) !== control.vendedor || !mismosPagos(doc.payments,control.pagos,original)) {
    throw new SiigoValidationError("Comprador, medio, vencimiento, centro o vendedor en Siigo requieren conciliación.");
  }
}

function validarAnulacion(nota: SiigoInvoiceResponse, controlFactura: ControlSiigo) {
  comprobarImputacion(nota, controlFactura, false);
}

function validarRespuesta(documento: SiigoInvoiceResponse, fiscal: DocumentoFiscalSiigo, control?: ControlSiigo | null) {
  if (typeof documento?.id !== "string" || !documento.id.trim() || !getSiigoInvoiceLabel(documento) ||
      Number(documento.total) !== fiscal.total || !Array.isArray(documento.payments) ||
      documento.payments.some((pago) => !pago || pago.value == null ||
        !Number.isFinite(Number(pago.value)) || Number(pago.value) < 0) ||
      roundMoney(sumDocumentPayments(documento.payments)) !== fiscal.total) {
    throw new SiigoValidationError("Siigo devolvió un documento sin identificación o con totales distintos. Requiere conciliación.");
  }
  if (control) {
    comprobarImputacion(documento, control, true);
    if (Number(documento.document?.id) !== control.documento ||
        (control.numero !== null && Number(documento.number) !== control.numero) ||
        (control.factura !== null && (documento.invoice as {id?:string} | undefined)?.id !== control.factura)) {
      throw new SiigoValidationError("El tipo de comprobante, consecutivo o factura de referencia requieren conciliación.");
    }
  }
  const items = toObjectArray(documento.items);
  if (!Array.isArray(documento.items) || documento.items.length !== items.length ||
      !items.length || items.length !== fiscal.lineas.length || items.some((item, i) => {
    const linea = fiscal.lineas[i];
    const taxes = toObjectArray(item.taxes);
    if (item.taxes != null && (!Array.isArray(item.taxes) || item.taxes.length !== taxes.length)) return true;
    const impuesto = taxes[0];
    const porcentaje = control?.descuentos[i];
    const recibido = (item.discount as {percentage?:unknown} | undefined)?.percentage;
    if (porcentaje != null && recibido != null && Number(recibido) !== porcentaje) return true;
    const descuento = typeof item.discount === "object" && item.discount
      ? (item.discount as Record<string, unknown>).value : item.discount;
    if (String(item.code) !== linea.regla.codigoSiigo || Number(item.quantity) !== 1 || item.price == null ||
        Number(item.total) !== linea.total || Number(descuento ?? 0) !== descuentoSinIva(linea) ||
        roundMoney(Number(item.price) - Number(descuento ?? 0)) !== linea.neto) return true;
    if (!linea.regla.impuestoSiigoId) return taxes.length !== 0;
    return taxes.length !== 1 || impuesto.value == null || impuesto.percentage == null ||
      Number(impuesto.id) !== linea.regla.impuestoSiigoId ||
      Number(impuesto.value) !== linea.iva || Number(impuesto.percentage) !== linea.regla.porcentaje ||
      (impuesto.base_value != null && Number(impuesto.base_value) !== linea.base);
  })) {
    throw new SiigoValidationError("Los renglones o impuestos devueltos por Siigo requieren conciliación.");
  }
  return items.reduce((suma, item) => suma + Math.round(Number(toObjectArray(item.taxes)[0]?.value ?? 0) * 100), 0) / 100;
}

export function certificarIvaSiigo(documento: SiigoInvoiceResponse, fiscal: DocumentoFiscalSiigo) {
  const fecha = fechaAceptadaDian(documento);
  if (!fecha || typeof documento.id !== "string" || !documento.id.trim()) {
    throw new SiigoValidationError("Falta identificación, fecha del documento o aceptación DIAN.");
  }
  return { id: documento.id, fecha, iva: validarRespuesta(documento, fiscal) };
}

function buildInvoicePayload(
  registro: RegistroSiigoInput,
  config: SiigoConfig,
  customer: SiigoCustomer,
  documentNumber: number | null,
  tipoDescuento: TipoDescuentoSiigo,
  payments: PagoSiigo[],
  invoiceDate: Date
) {
  const identification = getSiigoIdentificationData(
    registro.tipoDocumento,
    registro.documentoNumero
  ).identification;

  if (!identification) {
    throw new SiigoValidationError("El registro no tiene identificacion valida");
  }

  const items = construirItemsSiigo(registro, false, tipoDescuento);

  return {
    document: {
      id: config.documentId,
    },
    ...(documentNumber ? { number: documentNumber } : {}),
    date: formatBogotaDate(invoiceDate),
    customer: buildInvoiceCustomerPayload(registro, customer),
    ...(config.costCenterId ? { cost_center: config.costCenterId } : {}),
    seller: config.sellerId,
    observations: [
      `Tipo de producto: ${getInvoiceProductType(registro)}`,
      buildObservations(registro, true),
    ]
      .filter(Boolean)
      .join(" | ").slice(0, 4000),
    items,
    payments,
    ...(config.stampSend ? { stamp: { send: true } } : {}),
    ...(config.mailSend ? { mail: { send: true } } : {}),
  };
}

function summarizeInvoicePayloadForError(
  payload: Record<string, unknown>,
  idempotencyKey: string
) {
  const document = payload.document as { id?: unknown } | undefined;
  const customer = payload.customer as
    | { identification?: unknown; branch_office?: unknown }
    | undefined;
  const payments = Array.isArray(payload.payments)
    ? payload.payments
    : [];
  const items = Array.isArray(payload.items) ? payload.items : [];
  const paymentSummary = payments
    .map((item) => {
      if (!item || typeof item !== "object") {
        return "";
      }

      const payment = item as Record<string, unknown>;
      return `${payment.id || "-"}:${payment.value || 0}`;
    })
    .filter(Boolean)
    .join(",");
  const itemSummary = items
    .map((item) => {
      if (!item || typeof item !== "object") {
        return "";
      }

      const row = item as Record<string, unknown>;
      const taxes = Array.isArray(row.taxes)
        ? row.taxes
            .map((tax) =>
              tax && typeof tax === "object"
                ? String((tax as Record<string, unknown>).id || "")
                : ""
            )
            .filter(Boolean)
            .join("+")
        : "";

      return `${row.code || "-"}:${row.price || 0}:taxes${taxes || 0}`;
    })
    .filter(Boolean)
    .join(",");

  return [
    `date ${payload.date || "-"}`,
    `document.id ${document?.id || "-"}`,
    payload.number ? `number ${payload.number}` : "number auto",
    `seller ${payload.seller || "-"}`,
    `payment ${paymentSummary || "-"}`,
    payload.cost_center ? `cost_center ${payload.cost_center}` : "sin cost_center",
    customer?.identification ? "customer informado" : "sin customer",
    `items ${itemSummary || "-"}`,
    payload.stamp ? "stamp si" : "stamp no",
    payload.mail ? "mail si" : "mail no",
    `key ${idempotencyKey}`,
  ].join(" / ");
}

function crearControl(
  payload: { document: {id:number}; number?: number; cost_center?: number; seller:number; payments:PagoSiigo[]; items:{discount?:number}[] },
  modalidad: TipoDescuentoSiigo, cliente: string, factura: string | null
): ControlSiigo {
  return {
    documento: payload.document.id, numero: payload.number ?? null, centro: payload.cost_center ?? null,
    vendedor: payload.seller, cliente, factura, pagos: payload.payments.map(p => ({ ...p })),
    descuentos: payload.items.map(i => modalidad === "Percentage" ? i.discount ?? null : null),
  };
}

// Primer filtro local. La reserva persistente se hace en guardarControl,
// antes del envío y también cuando los procesos están en servidores distintos.
const consecutivosEnCurso = new Set<string>();
async function conConsecutivo<T>(tipo: "FV" | "NC", id: number, numero: number | null, ejecutar: () => Promise<T>) {
  if (numero === null) return ejecutar();
  const clave = [tipo, id, numero].join("/");
  if (consecutivosEnCurso.has(clave))
    throw new SiigoValidationError("El consecutivo manual se está usando en otra operación.");
  consecutivosEnCurso.add(clave);
  try {
    return await ejecutar();
  } finally {
    consecutivosEnCurso.delete(clave);
  }
}

function datosDeFactura(invoice: SiigoInvoiceResponse) {
  const cliente = String((invoice.customer as {identification?:unknown} | undefined)?.identification ?? "").trim();
  const centro = toPositiveInt(invoice.cost_center);
  const vendedor = toPositiveInt(invoice.seller);
  const pagos = leerPagos(invoice.payments);
  if (!centro || !vendedor || !cliente || pagos.filter(p => p.due_date).length > 1) {
    throw new SiigoValidationError("La imputación de la factura original requiere conciliación.");
  }
  return { cliente, centro, vendedor, pagos };
}

function buildCreditNotePayload(
  registro: RegistroSiigoInput,
  config: SiigoConfig,
  invoiceId: string,
  nota: Awaited<ReturnType<typeof resolveCreditNoteDocumentId>>,
  original: ReturnType<typeof datosDeFactura>,
  shouldSendStamp: boolean
) {
  const today = new Date();

  if (!invoiceId) {
    throw new SiigoValidationError(
      "El registro no tiene identificador de factura Siigo para anular"
    );
  }

  if (resolveCreditNoteReason() !== 2 || !shouldSendStamp) {
    throw new SiigoConfigurationError(["motivo de anulación total y envío electrónico de la nota crédito"]);
  }

  const items = construirItemsSiigo(registro, true, nota.tipoDescuento);

  return {
    document: {
      id: nota.id,
    },
    ...(nota.number ? { number: nota.number } : {}),
    date: formatBogotaDate(today),
    invoice: invoiceId,
    reason: 2,
    cost_center: original.centro,
    seller: original.vendedor,
    observations: [
      "Nota crédito total por anulación",
      buildObservations(registro),
    ]
      .filter(Boolean)
      .join(" | ")
      .slice(0, 4000),
    items,
    payments: original.pagos.map(({id, value, due_date}) =>
      ({id, value, ...(due_date ? {due_date: formatBogotaDate(today)} : {})})),
    ...(shouldSendStamp ? { stamp: { send: true } } : {}),
    ...(config.mailSend ? { mail: { send: true } } : {}),
  };
}

async function sendSiigoInvoiceByEmail(
  config: SiigoConfig,
  invoiceId: string,
  email?: string | null
) {
  const mailTo = String(email || "").trim();

  if (!mailTo || !mailTo.includes("@")) {
    throw new SiigoValidationError(
      "La factura fue creada, pero el cliente no tiene un correo valido para enviar desde Siigo"
    );
  }

  const path = `/invoices/${encodeURIComponent(invoiceId)}/mail`;
  const body = JSON.stringify({
    mail_to: mailTo,
  });

  try {
    return await siigoFetch<SiigoSendMailResponse>(config, path, {
      method: "POST",
      body,
    });
  } catch (error) {
    if (!isInvalidDocumentSiigoError(error)) {
      throw error;
    }

    await new Promise((resolve) => setTimeout(resolve, 3000));

    return siigoFetch<SiigoSendMailResponse>(config, path, {
      method: "POST",
      body,
    });
  }
}

export function getSiigoInvoiceLabel(invoice: SiigoInvoiceResponse) {
  return (
    invoice.name ||
    invoice.document?.name ||
    (typeof invoice.number === "number" ? String(invoice.number) : null) ||
    (typeof invoice.document?.number === "number"
      ? String(invoice.document.number)
      : null) ||
    invoice.id ||
    null
  );
}

export const getSiigoCreditNoteLabel = getSiigoInvoiceLabel;

export function getSiigoErrorMessage(error: unknown) {
  if (error instanceof SiigoConfigurationError) {
    return error.message;
  }

  if (error instanceof SiigoApiError) {
    if (isSiigoTemporaryUnavailableError(error)) {
      return "Siigo esta temporalmente no disponible (servicio de documentos). Reintenta en unos minutos.";
    }

    if (isSiigoCustomerDataError(error)) {
      return "Siigo no pudo crear o validar el tercero con los datos del cliente. Se intento con datos minimos; si persiste, revisa identificacion, nombre y ciudad del cliente.";
    }

    return error.message;
  }

  if (error instanceof SiigoValidationError) {
    return error.message;
  }

  if (error instanceof Error) {
    return error.message;
  }

  return "Error desconocido enviando factura a Siigo";
}

export function getSiigoErrorStatus(error: unknown) {
  if (error instanceof SiigoConfigurationError) {
    return 400;
  }

  if (error instanceof SiigoValidationError) {
    return 400;
  }

  if (error instanceof SiigoApiError) {
    return 502;
  }

  return 500;
}

export async function consultarFacturaOriginal(registro: Pick<RegistroSiigoInput, "fiscal" | "control">, id: string) {
  const factura = await fetchInvoiceById(getSiigoAuthConfig(), id);
  if (!factura || factura.id !== id) throw new SiigoValidationError("No se encontró el documento original en Siigo.");
  validarRespuesta(factura, documentoFiscal(registro), registro.control);
  return factura;
}

export async function createSiigoInvoiceForRegistro(
  registro: RegistroSiigoInput
) {
  const config = getSiigoConfig(registro);
  const fiscal = documentoFiscal(registro);
  const idempotencyKey = claveFiscal(registro);
  const stand = /^CSTAND\d+N1$/.test(idempotencyKey);
  const pausa = stand
    ? motivoPausaLoteInventario(fiscal.total)
    : motivoPausaVenta(fiscal, registro.plataformaCredito);
  if (pausa) throw new SiigoValidationError(pausa);
  if (stand) validarCodigoLoteSiigo(fiscal, registro.sede?.siigoItemCode);
  else validarCompradorFinalSiigo(registro);
  if (!config.stampSend) {
    throw new SiigoConfigurationError(["envío electrónico a la DIAN habilitado en la sede para evitar borradores"]);
  }
  construirItemsSiigo(registro);
  await validarImpuestos(config, fiscal);
  const doc = await getInvoiceDocument(config, fiscal);
  await validarBienes19(config, fiscal);
  const fecha = new Date();
  const pagos = await pagosFactura(registro, config, stand, fecha);
  return conConsecutivo("FV", config.documentId, doc.number, async () => {
    const customer = await ensureCustomerForInvoice(config, registro);
    const payload = buildInvoicePayload(registro, config, customer, doc.number, doc.tipoDescuento, pagos, fecha);
    const control = crearControl(payload, doc.tipoDescuento, String(payload.customer.identification), null);
    await registro.guardarControl?.(control);
    return enviarFactura(config, payload, idempotencyKey, fiscal, control);
  });
}

async function enviarFactura(
  config: SiigoConfig, payload: ReturnType<typeof buildInvoicePayload>, idempotencyKey: string,
  fiscal: DocumentoFiscalSiigo, control: ControlSiigo
) {
  let invoice: SiigoInvoiceResponse | null = null;
  let lastError: unknown = null;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      invoice = await siigoFetch<SiigoInvoiceResponse>(
        config,
        "/invoices",
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
        {
          idempotencyKey,
        }
      );
      break;
    } catch (error) {
      lastError = error;

      if (!isSiigoTemporaryUnavailableError(error) || attempt === 2) {
        break;
      }

      await wait(2500 * (attempt + 1));
    }
  }

  if (!invoice) {
    if (lastError instanceof SiigoApiError) {
      const payloadSummary = summarizeInvoicePayloadForError(
        payload,
        idempotencyKey
      );

      throw new SiigoApiError(
        `${lastError.message}. Payload factura: ${payloadSummary}.`,
        lastError.status,
        lastError.details
      );
    }

    throw lastError || new Error("Siigo no retorno factura");
  }

  try {
    validarRespuesta(invoice, fiscal, control);
  } catch (error) {
    if (invoice.id && error instanceof SiigoValidationError) {
      throw new SiigoFacturaObservada(invoice, error.message);
    }
    throw error;
  }

  return invoice;
}

export async function sendSiigoInvoiceEmailForRegistro(
  registro: RegistroSiigoInput & { siigoInvoiceId?: string | null }
) {
  const config = getSiigoConfig(registro);
  const invoiceId = String(registro.siigoInvoiceId || "").trim();

  if (!invoiceId) {
    throw new SiigoValidationError(
      "El registro no tiene identificador de factura Siigo para reenviar correo"
    );
  }

  return sendSiigoInvoiceByEmail(config, invoiceId, registro.correo);
}

export async function createSiigoCreditNoteForRegistro(
  registro: RegistroSiigoInput,
  invoiceId: string,
  invoiceName?: string | null
) {
  const config = getSiigoConfig(registro);
  const fiscal = documentoFiscal(registro);
  const idempotencyKey = claveFiscal(registro);
  await validarImpuestos(config, fiscal);
  const invoice = await resolveInvoiceForCreditNote(
    config,
    invoiceId,
    invoiceName
  );
  const resolvedInvoiceId = String(invoice.id || "").trim();

  assertInvoiceReadyForCreditNote(invoice);
  validarRespuesta(invoice, fiscal, registro.control);

  if (resolvedInvoiceId !== invoiceId || Number(invoice.total) !== fiscal.total) {
    throw new SiigoValidationError("La factura consultada difiere del documento original.");
  }
  const original = datosDeFactura(invoice);
  const doc = await resolveCreditNoteDocumentId(config, fiscal, invoice, registro.control);
  const medios = await catalogoPagos(config, "NC");
  for (const pago of original.pagos) validarMedio(medios, pago.id, Boolean(pago.due_date), "de la factura original");
  const payload = buildCreditNotePayload(
    registro,
    config,
    resolvedInvoiceId,
    doc,
    original,
    config.stampSend || invoiceHasElectronicStamp(invoice)
  );
  const control = crearControl(payload, doc.tipoDescuento, original.cliente, resolvedInvoiceId);
  return conConsecutivo("NC", doc.id, doc.number, async () => {
    await registro.guardarControl?.(control);
    return enviarNota(config, payload, idempotencyKey, fiscal, control, invoice, registro.guardarNotaObservada);
  });
}

async function enviarNota(
  config: SiigoConfig, payload: ReturnType<typeof buildCreditNotePayload>, idempotencyKey: string,
  fiscal: DocumentoFiscalSiigo, control: ControlSiigo, invoice: SiigoInvoiceResponse,
  guardarNotaObservada?: (notaId: string) => Promise<void>
) {
  const resolvedInvoiceId = payload.invoice;
  const creditNoteDocumentId = payload.document.id;
  try {
    const nota = await siigoFetch<SiigoCreditNoteResponse>(
      config,
      "/credit-notes",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
      {
        idempotencyKey,
      }
    );
    const notaId = String(nota?.id || "").trim();
    if (notaId) await guardarNotaObservada?.(notaId);
    validarRespuesta(nota, fiscal, control);
    const vinculada = nota.invoice as { id?: string } | undefined;
    if (vinculada?.id !== resolvedInvoiceId) {
      throw new SiigoValidationError("La nota crédito no corresponde a la factura solicitada.");
    }
    return nota;
  } catch (error) {
    if (isInvalidDocumentSiigoError(error)) {
      throw new SiigoApiError(
        `${getSiigoErrorMessage(error)}. Factura enviada a la nota credito: ${describeInvoiceForCreditNote(invoice)} / invoice.id ${resolvedInvoiceId} / ${describeInvoiceStamp(invoice)}. Nota credito document.id ${creditNoteDocumentId}. Verifica en Siigo que la factura ya este enviada/aceptada por la DIAN y que el tipo de Nota Credito tenga la misma marcacion electronica que la factura.`,
        error.status,
        error.details
      );
    }

    throw error;
  }
}

type SedeRevision = Pick<NonNullable<RegistroSiigoInput["sede"]>, "nombre" | "codigo" | "siigoEnabled" |
  "id" | "siigoCostCenterId" | "siigoPaymentDueDays" |
  "siigoStampSend" | "siigoInvoiceDocumentId" | "siigoSellerId" | "siigoPaymentTypeId">;

// Consulta solicitada por administración. Lee catálogos sin tocar terceros,
// consecutivos, ventas, facturas ni el estado del interruptor de emisión.
export async function verificarReglaSiigo(regla: Omit<ReglaIva, "id">, sedes: SedeRevision[]) {
  const config = getSiigoAuthConfig();
  const alertas: string[] = [];
  const muestra = liquidarLinea({ ...regla, id: 0 }, "Simulación de tarifa", 1700000);
  try {
    await validarImpuestos(config, { total: muestra.total, lineas: [muestra] }, true);
  } catch (error) {
    if (!(error instanceof SiigoConfigurationError)) throw error;
    alertas.push("No se encontró el ID del impuesto activo con el tipo y porcentaje indicados.");
  }
  const consultar = async (ruta: string) =>
    extractCatalogItems(await siigoFetch<unknown>(config, ruta, { method: "GET" }));
  const [productos, documentos, pagos, usuarios, centros] = await Promise.all([
    consultar("/products?code=" + encodeURIComponent(regla.codigoSiigo)),
    consultar("/document-types?type=FV"), consultar("/payment-types?document_type=FV"),
    consultar("/users"), consultar("/cost-centers"),
  ]);
  if (!productos.some(p => p.code === regla.codigoSiigo && p.active === true))
    alertas.push("No se encontró un producto o servicio activo con ese código exacto.");
  else if (esBienIva19(regla) && !productos.some(p => coincideProducto19(p, regla.impuestoSiigoId)))
    alertas.push("El producto 001 debe tener únicamente el impuesto de IVA del 19 % seleccionado.");
  if (!sedes.length) alertas.push("No hay sedes activas de venta para verificar.");
  const normalizar = (v?: string | null) => String(v || "").trim().toUpperCase();
  const online = sedes.find(s => normalizar(s.nombre) === "ONLINE" || normalizar(s.codigo) === "ONLINE");
  const asignaciones = sedes.map(sede => {
    const stand = normalizar(sede.nombre).startsWith("STAND ") || normalizar(sede.codigo).startsWith("STAND-");
    return { sede, emisor: stand ? online : sede };
  });
  // Los stands que usan ONLINE representan un único emisor para este control.
  const emisoresPorCentro = new Map<number, Map<number, string>>();
  for (const { emisor } of asignaciones) {
    if (!emisor?.siigoEnabled || !emisor.siigoCostCenterId) continue;
    const centro = emisor.siigoCostCenterId;
    const emisores = emisoresPorCentro.get(centro) ?? new Map<number, string>();
    emisores.set(emisor.id, emisor.nombre);
    emisoresPorCentro.set(centro, emisores);
  }
  const resultados = asignaciones.map(({ sede, emisor }) => {
    const avisos: string[] = [];
    if (!emisor) avisos.push("Falta la sede ONLINE");
    else {
      if (!emisor.siigoEnabled) avisos.push("Integración sin habilitar");
      if (!emisor.siigoStampSend) avisos.push("Envío electrónico sin habilitar");
      if (!usuarios.some(u => Number(u.id) === emisor.siigoSellerId && u.active === true))
        avisos.push("Verificar vendedor activo");
      if (!centros.some(c => Number(c.id) === emisor.siigoCostCenterId && c.active === true))
        avisos.push("Verificar centro de costo activo");
      if (emisor.siigoEnabled && emisor.siigoCostCenterId) {
        const emisores = emisoresPorCentro.get(emisor.siigoCostCenterId);
        if (emisores && emisores.size > 1) {
          const otros = [...emisores].filter(([id]) => id !== emisor.id).map(([, nombre]) => nombre);
          avisos.push(`Centro de costo ${emisor.siigoCostCenterId} compartido con ${otros.join(", ")}. Confirma la asignación.`);
        }
      }
      const comprobante = documentos.find(d => Number(d.id) === emisor.siigoInvoiceDocumentId);
      if (!comprobante || comprobante.active === false) avisos.push("Revisar comprobante de factura");
      else {
        if (comprobante.decimals === false) avisos.push("Comprobante sin decimales");
        if (!["Value","Percentage"].includes(String(comprobante.discount_type))) avisos.push("Verificar modalidad de descuentos");
        if (comprobante.automatic_number !== true &&
            (comprobante.automatic_number !== false || !toPositiveInt(comprobante.consecutive)))
          avisos.push("Verificar numeración y consecutivo disponible");
        const centro = comprobante.cost_center_default ?? (typeof comprobante.cost_center === "number" ? comprobante.cost_center : null);
        if (centro && Number(centro) !== emisor.siigoCostCenterId) avisos.push("El centro de costo difiere del predeterminado");
      }
      try {
        validarMedio(pagos, Number(emisor.siigoPaymentTypeId), false, "EFECTIVO");
        if (emisor.siigoPaymentDueDays > 0) avisos.push("El pago en Efectivo se envía sin vencimiento aunque la sede tenga plazo");
        const medios = mapaMedios(emisor.id);
        const ids = new Set([emisor.siigoPaymentTypeId]);
        for (const [canal, id] of Object.entries(medios)) {
          if (ids.has(id)) throw new SiigoConfigurationError(["medios de pago distintos"]);
          ids.add(id);
          validarMedio(pagos, id, false, canal);
        }
      } catch (error) {
        if (!(error instanceof SiigoConfigurationError)) throw error;
        avisos.push("Revisar medio de pago Efectivo y medios directos sin vencimiento");
      }
    }
    return { sede: sede.nombre, emisor: emisor?.nombre ?? null, avisos };
  });
  return {
    alertas, sedes: resultados,
    ejemplo: { neto: muestra.neto, base: muestra.base, iva: muestra.iva, total: muestra.total },
  };
}

export async function getSiigoSetupCatalogs() {
  const config = getSiigoAuthConfig();

  const [
    documentTypes,
    creditNoteDocumentTypes,
    users,
    paymentTypes,
    products,
    costCenters,
  ] = await Promise.all([
    siigoFetch<unknown>(config, "/document-types?type=FV", {
      method: "GET",
    }),
    siigoFetch<unknown>(config, "/document-types?type=NC", {
      method: "GET",
    }),
    siigoFetch<unknown>(config, "/users", {
      method: "GET",
    }),
    siigoFetch<unknown>(config, "/payment-types?document_type=FV", {
      method: "GET",
    }),
    siigoFetch<unknown>(config, "/products?page=1&page_size=100", {
      method: "GET",
    }),
    siigoFetch<unknown>(config, "/cost-centers", {
      method: "GET",
    }),
  ]);

  return {
    documentTypes,
    creditNoteDocumentTypes,
    users,
    paymentTypes,
    products,
    costCenters,
  };
}
