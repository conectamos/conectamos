import prisma from "@/lib/prisma";

let ensureSchemaPromise: Promise<void> | null = null;

async function runEnsureVendorProfilesSchema() {
  await prisma.$executeRawUnsafe(`
    DO $$
    BEGIN
      CREATE TYPE "TipoPerfilVendedor" AS ENUM (
        'ADMINISTRADOR',
        'AUDITOR',
        'BODEGA',
        'FACTURADOR',
        'SUPERVISOR_TIENDA',
        'VENDEDOR',
        'APOYO_OPERATIVO'
      );
    EXCEPTION
      WHEN duplicate_object THEN NULL;
    END
    $$;
  `);

  await prisma.$executeRawUnsafe(`
    ALTER TYPE "TipoPerfilVendedor" ADD VALUE IF NOT EXISTS 'AUDITOR';
  `);

  await prisma.$executeRawUnsafe(`
    ALTER TYPE "TipoPerfilVendedor" ADD VALUE IF NOT EXISTS 'BODEGA';
  `);

  await prisma.$executeRawUnsafe(`
    INSERT INTO "Rol" ("nombre", "descripcion", "createdAt", "updatedAt")
    VALUES ('BODEGA', 'Gestion exclusiva de la bodega principal', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    ON CONFLICT ("nombre") DO NOTHING;
  `);

  await prisma.$executeRawUnsafe(`
    ALTER TYPE "TipoPerfilVendedor" ADD VALUE IF NOT EXISTS 'VENDEDOR';
  `);

  await prisma.$executeRawUnsafe(`
    ALTER TYPE "TipoPerfilVendedor" ADD VALUE IF NOT EXISTS 'APOYO_OPERATIVO';
  `);

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "PerfilVendedor" (
      "id" SERIAL NOT NULL,
      "nombre" TEXT NOT NULL,
      "documento" TEXT,
      "telefono" TEXT,
      "correo" TEXT,
      "avatarKey" TEXT,
      "pinHash" TEXT NOT NULL,
      "activo" BOOLEAN NOT NULL DEFAULT true,
      "tipo" "TipoPerfilVendedor" NOT NULL DEFAULT 'SUPERVISOR_TIENDA',
      "debeCambiarPin" BOOLEAN NOT NULL DEFAULT true,
      "activeSessionKey" TEXT,
      "activeSessionLastSeenAt" TIMESTAMP(3),
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "PerfilVendedor_pkey" PRIMARY KEY ("id")
    );
  `);

  await prisma.$executeRawUnsafe(`
    ALTER TABLE "PerfilVendedor"
      ADD COLUMN IF NOT EXISTS "avatarKey" TEXT,
      ADD COLUMN IF NOT EXISTS "activeSessionKey" TEXT,
      ADD COLUMN IF NOT EXISTS "activeSessionLastSeenAt" TIMESTAMP(3);
  `);

  await prisma.$executeRawUnsafe(`
    ALTER TABLE "PerfilVendedor"
      ADD COLUMN IF NOT EXISTS "eliminadoEn" TIMESTAMP(3),
      ADD COLUMN IF NOT EXISTS "eliminadoPor" TEXT;
  `);

  await prisma.$executeRawUnsafe(`
    ALTER TABLE "Sede"
      ADD COLUMN IF NOT EXISTS "eliminadoEn" TIMESTAMP(3),
      ADD COLUMN IF NOT EXISTS "eliminadoPor" TEXT;
  `);

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "PerfilVendedorSede" (
      "id" SERIAL NOT NULL,
      "perfilVendedorId" INTEGER NOT NULL,
      "sedeId" INTEGER NOT NULL,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "PerfilVendedorSede_pkey" PRIMARY KEY ("id")
    );
  `);

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "RegistroVendedorVenta" (
      "id" SERIAL NOT NULL,
      "perfilVendedorId" INTEGER NOT NULL,
      "sedeId" INTEGER NOT NULL,
      "ciudad" TEXT,
      "puntoVenta" TEXT,
      "clienteNombre" TEXT NOT NULL,
      "tipoDocumento" TEXT NOT NULL,
      "documentoNumero" TEXT NOT NULL,
      "plataformaCredito" TEXT NOT NULL,
      "financierasDetalle" JSONB,
      "aceptaDeclaracionIntermediacion" BOOLEAN NOT NULL DEFAULT false,
      "aceptaPoliticaGarantia" BOOLEAN NOT NULL DEFAULT false,
      "aceptaCondicionesCredito" BOOLEAN NOT NULL DEFAULT false,
      "dobleCredito" BOOLEAN NOT NULL DEFAULT false,
      "observacion" TEXT,
      "referenciaEquipo" TEXT,
      "almacenamiento" TEXT,
      "color" TEXT,
      "serialImei" TEXT,
      "tipoEquipo" TEXT,
      "tipoProducto" TEXT NOT NULL DEFAULT 'TELEFONIA',
      "creditoAutorizado" DECIMAL(12,2),
      "cuotaInicial" DECIMAL(12,2),
      "valorCuota" DECIMAL(12,2),
      "numeroCuotas" INTEGER,
      "frecuenciaCuota" TEXT,
      "correo" TEXT,
      "whatsapp" TEXT,
      "fechaNacimiento" TIMESTAMP(3),
      "fechaExpedicion" TIMESTAMP(3),
      "direccion" TEXT,
      "barrio" TEXT,
      "referenciaContacto" TEXT,
      "referenciaFamiliar1Nombre" TEXT,
      "referenciaFamiliar1Telefono" TEXT,
      "referenciaFamiliar2Nombre" TEXT,
      "referenciaFamiliar2Telefono" TEXT,
      "telefono" TEXT,
      "simCardRegistro1" TEXT,
      "simCardRegistro2" TEXT,
      "medioPago1Tipo" TEXT,
      "medioPago1Valor" DECIMAL(12,2),
      "medioPago2Tipo" TEXT,
      "medioPago2Valor" DECIMAL(12,2),
      "asesorNombre" TEXT,
      "jaladorNombre" TEXT,
      "cerradorNombre" TEXT,
      "numeroFactura" TEXT,
      "estadoFacturacion" TEXT NOT NULL DEFAULT 'PENDIENTE',
      "siigoInvoiceId" TEXT,
      "siigoInvoiceName" TEXT,
      "siigoInvoiceStatus" TEXT,
      "siigoInvoiceUrl" TEXT,
      "siigoInvoiceError" TEXT,
      "siigoInvoiceCreatedAt" TIMESTAMP(3),
      "siigoInvoiceAttempt" INTEGER NOT NULL DEFAULT 0,
      "siigoOmitidaPorPausa" BOOLEAN NOT NULL DEFAULT false,
      "siigoCreditNoteId" TEXT,
      "siigoCreditNoteName" TEXT,
      "siigoCreditNoteStatus" TEXT,
      "siigoCreditNoteUrl" TEXT,
      "siigoCreditNoteError" TEXT,
      "siigoCreditNoteCreatedAt" TIMESTAMP(3),
      "estadoVentaRegistro" TEXT NOT NULL DEFAULT 'PENDIENTE',
      "ventaIdRelacionada" INTEGER,
      "convertidoEn" TIMESTAMP(3),
      "convertidoPor" TEXT,
      "eliminadoEn" TIMESTAMP(3),
      "eliminadoPor" TEXT,
      "firmaClienteDataUrl" TEXT,
      "fotoEntregaDataUrl" TEXT,
      "facturaFotoDataUrl" TEXT,
      "cedulaFrenteDataUrl" TEXT,
      "cedulaReversoDataUrl" TEXT,
      "clienteSinCedulaFisica" BOOLEAN NOT NULL DEFAULT false,
      "confirmacionCliente" BOOLEAN NOT NULL DEFAULT false,
      "bolsaGananciaHabilitada" BOOLEAN NOT NULL DEFAULT false,
      "bolsaGananciaValor" DECIMAL(12,2),
      "bolsaGananciaEstado" TEXT,
      "bolsaGananciaEvaluadaEn" TIMESTAMP(3),
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "RegistroVendedorVenta_pkey" PRIMARY KEY ("id")
    );
  `);

  await prisma.$executeRawUnsafe(`
    ALTER TABLE "RegistroVendedorVenta"
      ALTER COLUMN "perfilVendedorId" DROP NOT NULL,
      ADD COLUMN IF NOT EXISTS "usuarioRegistroId" INTEGER,
      ADD COLUMN IF NOT EXISTS "financierasDetalle" JSONB,
      ADD COLUMN IF NOT EXISTS "referenciaFamiliar1Nombre" TEXT,
      ADD COLUMN IF NOT EXISTS "referenciaFamiliar1Telefono" TEXT,
      ADD COLUMN IF NOT EXISTS "referenciaFamiliar2Nombre" TEXT,
      ADD COLUMN IF NOT EXISTS "referenciaFamiliar2Telefono" TEXT,
      ADD COLUMN IF NOT EXISTS "jaladorNombre" TEXT,
      ADD COLUMN IF NOT EXISTS "numeroFactura" TEXT,
      ADD COLUMN IF NOT EXISTS "estadoFacturacion" TEXT NOT NULL DEFAULT 'PENDIENTE',
      ADD COLUMN IF NOT EXISTS "siigoInvoiceId" TEXT,
      ADD COLUMN IF NOT EXISTS "siigoInvoiceName" TEXT,
      ADD COLUMN IF NOT EXISTS "siigoInvoiceStatus" TEXT,
      ADD COLUMN IF NOT EXISTS "siigoInvoiceUrl" TEXT,
      ADD COLUMN IF NOT EXISTS "siigoInvoiceError" TEXT,
      ADD COLUMN IF NOT EXISTS "siigoInvoiceCreatedAt" TIMESTAMP(3),
      ADD COLUMN IF NOT EXISTS "siigoInvoiceAttempt" INTEGER NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS "siigoOmitidaPorPausa" BOOLEAN NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS "siigoCreditNoteId" TEXT,
      ADD COLUMN IF NOT EXISTS "siigoCreditNoteName" TEXT,
      ADD COLUMN IF NOT EXISTS "siigoCreditNoteStatus" TEXT,
      ADD COLUMN IF NOT EXISTS "siigoCreditNoteUrl" TEXT,
      ADD COLUMN IF NOT EXISTS "siigoCreditNoteError" TEXT,
      ADD COLUMN IF NOT EXISTS "siigoCreditNoteCreatedAt" TIMESTAMP(3),
      ADD COLUMN IF NOT EXISTS "estadoVentaRegistro" TEXT NOT NULL DEFAULT 'PENDIENTE',
      ADD COLUMN IF NOT EXISTS "ventaIdRelacionada" INTEGER,
      ADD COLUMN IF NOT EXISTS "convertidoEn" TIMESTAMP(3),
      ADD COLUMN IF NOT EXISTS "convertidoPor" TEXT,
      ADD COLUMN IF NOT EXISTS "eliminadoEn" TIMESTAMP(3),
      ADD COLUMN IF NOT EXISTS "eliminadoPor" TEXT,
      ADD COLUMN IF NOT EXISTS "firmaClienteDataUrl" TEXT,
      ADD COLUMN IF NOT EXISTS "fotoEntregaDataUrl" TEXT,
      ADD COLUMN IF NOT EXISTS "facturaFotoDataUrl" TEXT,
      ADD COLUMN IF NOT EXISTS "cedulaFrenteDataUrl" TEXT,
      ADD COLUMN IF NOT EXISTS "cedulaReversoDataUrl" TEXT,
      ADD COLUMN IF NOT EXISTS "clienteSinCedulaFisica" BOOLEAN NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS "tipoProducto" TEXT NOT NULL DEFAULT 'TELEFONIA',
      ADD COLUMN IF NOT EXISTS "bolsaGananciaHabilitada" BOOLEAN NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS "bolsaGananciaValor" DECIMAL(12,2),
      ADD COLUMN IF NOT EXISTS "bolsaGananciaEstado" TEXT,
      ADD COLUMN IF NOT EXISTS "bolsaGananciaEvaluadaEn" TIMESTAMP(3);
  `);

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "RevisionInconsistenciaCredito" (
      "id" SERIAL NOT NULL,
      "registroId" INTEGER NOT NULL,
      "proveedor" TEXT NOT NULL,
      "revisadoPor" TEXT NOT NULL,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "RevisionInconsistenciaCredito_pkey" PRIMARY KEY ("id"),
      CONSTRAINT "RevisionInconsistenciaCredito_registroId_proveedor_key"
        UNIQUE ("registroId", "proveedor")
    );
  `);

  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS "RevisionInconsistenciaCredito_createdAt_idx"
    ON "RevisionInconsistenciaCredito"("createdAt");
  `);

  await prisma.$executeRawUnsafe(`
    ALTER TABLE "Inventario"
      ADD COLUMN IF NOT EXISTS "tipoProducto" TEXT NOT NULL DEFAULT 'TELEFONIA';
  `);

  await prisma.$executeRawUnsafe(`
    ALTER TABLE "InventarioPrincipal"
      ADD COLUMN IF NOT EXISTS "tipoProducto" TEXT NOT NULL DEFAULT 'TELEFONIA';
  `);

  await prisma.$executeRawUnsafe(`
    ALTER TABLE "InventarioSede"
      ADD COLUMN IF NOT EXISTS "tipoProducto" TEXT NOT NULL DEFAULT 'TELEFONIA';
  `);

  await prisma.$executeRawUnsafe(`
    ALTER TABLE "Sede"
      ADD COLUMN IF NOT EXISTS "facturacionNombre" TEXT,
      ADD COLUMN IF NOT EXISTS "facturacionTipoDocumento" TEXT,
      ADD COLUMN IF NOT EXISTS "facturacionDocumento" TEXT,
      ADD COLUMN IF NOT EXISTS "facturacionCorreo" TEXT,
      ADD COLUMN IF NOT EXISTS "facturacionTelefono" TEXT,
      ADD COLUMN IF NOT EXISTS "facturacionDireccion" TEXT,
      ADD COLUMN IF NOT EXISTS "siigoEnabled" BOOLEAN NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS "siigoInvoiceDocumentId" INTEGER,
      ADD COLUMN IF NOT EXISTS "siigoSellerId" INTEGER,
      ADD COLUMN IF NOT EXISTS "siigoPaymentTypeId" INTEGER,
      ADD COLUMN IF NOT EXISTS "siigoItemCode" TEXT,
      ADD COLUMN IF NOT EXISTS "siigoCostCenterId" INTEGER,
      ADD COLUMN IF NOT EXISTS "siigoDefaultCountryCode" TEXT,
      ADD COLUMN IF NOT EXISTS "siigoDefaultStateCode" TEXT,
      ADD COLUMN IF NOT EXISTS "siigoDefaultCityCode" TEXT,
      ADD COLUMN IF NOT EXISTS "siigoDefaultPostalCode" TEXT,
      ADD COLUMN IF NOT EXISTS "siigoStampSend" BOOLEAN NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS "siigoMailSend" BOOLEAN NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS "siigoPaymentDueDays" INTEGER NOT NULL DEFAULT 0;
  `);

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "FacturaInventarioStand" (
      "id" SERIAL NOT NULL,
      "sedeId" INTEGER NOT NULL,
      "estado" TEXT NOT NULL DEFAULT 'PROCESANDO',
      "total" DECIMAL(14,2) NOT NULL,
      "cantidad" INTEGER NOT NULL,
      "diasVencimiento" INTEGER NOT NULL DEFAULT 0,
      "creadoPor" TEXT NOT NULL,
      "siigoInvoiceId" TEXT,
      "siigoInvoiceName" TEXT,
      "siigoInvoiceStatus" TEXT,
      "siigoInvoiceUrl" TEXT,
      "siigoInvoiceError" TEXT,
      "siigoInvoiceCreatedAt" TIMESTAMP(3),
      "siigoInvoiceAttempt" INTEGER NOT NULL DEFAULT 0,
      "siigoCreditNoteId" TEXT,
      "siigoCreditNoteName" TEXT,
      "siigoCreditNoteStatus" TEXT,
      "siigoCreditNoteUrl" TEXT,
      "siigoCreditNoteCreatedAt" TIMESTAMP(3),
      "itemsAnulados" JSONB,
      "itemsLiberadosAt" TIMESTAMP(3),
      "itemsLiberadosPor" TEXT,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "FacturaInventarioStand_pkey" PRIMARY KEY ("id")
    );
  `);

  await prisma.$executeRawUnsafe(`
    ALTER TABLE "FacturaInventarioStand"
      ADD COLUMN IF NOT EXISTS "diasVencimiento" INTEGER NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS "siigoCreditNoteId" TEXT,
      ADD COLUMN IF NOT EXISTS "siigoCreditNoteName" TEXT,
      ADD COLUMN IF NOT EXISTS "siigoCreditNoteStatus" TEXT,
      ADD COLUMN IF NOT EXISTS "siigoCreditNoteUrl" TEXT,
      ADD COLUMN IF NOT EXISTS "siigoCreditNoteCreatedAt" TIMESTAMP(3),
      ADD COLUMN IF NOT EXISTS "itemsAnulados" JSONB,
      ADD COLUMN IF NOT EXISTS "itemsLiberadosAt" TIMESTAMP(3),
      ADD COLUMN IF NOT EXISTS "itemsLiberadosPor" TEXT;
  `);

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "FacturaInventarioStandItem" (
      "id" SERIAL NOT NULL,
      "facturaId" INTEGER NOT NULL,
      "inventarioSedeId" INTEGER,
      "imei" TEXT NOT NULL,
      "referencia" TEXT NOT NULL,
      "tipoProducto" TEXT NOT NULL DEFAULT 'TELEFONIA',
      "color" TEXT,
      "costo" DECIMAL(12,2) NOT NULL,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "FacturaInventarioStandItem_pkey" PRIMARY KEY ("id")
    );
  `);

  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS "FacturaInventarioStand_sedeId_createdAt_idx"
    ON "FacturaInventarioStand"("sedeId", "createdAt");
  `);

  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS "FacturaInventarioStand_estado_idx"
    ON "FacturaInventarioStand"("estado");
  `);

  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS "FacturaInventarioStand_siigoInvoiceId_idx"
    ON "FacturaInventarioStand"("siigoInvoiceId");
  `);

  await prisma.$executeRawUnsafe(`
    CREATE UNIQUE INDEX IF NOT EXISTS "FacturaInventarioStandItem_inventarioSedeId_key"
    ON "FacturaInventarioStandItem"("inventarioSedeId");
  `);

  await prisma.$executeRawUnsafe(`
    CREATE UNIQUE INDEX IF NOT EXISTS "FacturaInventarioStandItem_imei_key"
    ON "FacturaInventarioStandItem"("imei");
  `);

  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS "FacturaInventarioStandItem_facturaId_idx"
    ON "FacturaInventarioStandItem"("facturaId");
  `);

  await prisma.$executeRawUnsafe(`
    DO $$
    BEGIN
      CREATE INDEX "RegistroVendedorVenta_siigoInvoiceId_idx"
      ON "RegistroVendedorVenta"("siigoInvoiceId");
    EXCEPTION
      WHEN duplicate_table THEN NULL;
      WHEN duplicate_object THEN NULL;
    END
    $$;
  `);

  await prisma.$executeRawUnsafe(`
    DO $$
    BEGIN
      CREATE UNIQUE INDEX "PerfilVendedor_documento_key"
      ON "PerfilVendedor"("documento");
    EXCEPTION
      WHEN duplicate_table THEN NULL;
      WHEN duplicate_object THEN NULL;
    END
    $$;
  `);

  await prisma.$executeRawUnsafe(`
    DO $$
    BEGIN
      CREATE UNIQUE INDEX "PerfilVendedor_correo_key"
      ON "PerfilVendedor"("correo");
    EXCEPTION
      WHEN duplicate_table THEN NULL;
      WHEN duplicate_object THEN NULL;
    END
    $$;
  `);

  await prisma.$executeRawUnsafe(`
    DO $$
    BEGIN
      CREATE UNIQUE INDEX "PerfilVendedorSede_perfilVendedorId_sedeId_key"
      ON "PerfilVendedorSede"("perfilVendedorId", "sedeId");
    EXCEPTION
      WHEN duplicate_table THEN NULL;
      WHEN duplicate_object THEN NULL;
    END
    $$;
  `);

  await prisma.$executeRawUnsafe(`
    DO $$
    BEGIN
      CREATE INDEX "PerfilVendedorSede_sedeId_idx"
      ON "PerfilVendedorSede"("sedeId");
    EXCEPTION
      WHEN duplicate_table THEN NULL;
      WHEN duplicate_object THEN NULL;
    END
    $$;
  `);

  await prisma.$executeRawUnsafe(`
    DO $$
    BEGIN
      CREATE INDEX "RegistroVendedorVenta_perfilVendedorId_createdAt_idx"
      ON "RegistroVendedorVenta"("perfilVendedorId", "createdAt");
    EXCEPTION
      WHEN duplicate_table THEN NULL;
      WHEN duplicate_object THEN NULL;
    END
    $$;
  `);

  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS "RegistroVendedorVenta_usuarioRegistroId_createdAt_idx"
    ON "RegistroVendedorVenta"("usuarioRegistroId", "createdAt");
  `);

  await prisma.$executeRawUnsafe(`
    DO $$
    BEGIN
      CREATE INDEX "RegistroVendedorVenta_sedeId_createdAt_idx"
      ON "RegistroVendedorVenta"("sedeId", "createdAt");
    EXCEPTION
      WHEN duplicate_table THEN NULL;
      WHEN duplicate_object THEN NULL;
    END
    $$;
  `);

  await prisma.$executeRawUnsafe(`
    DO $$
    BEGIN
      CREATE INDEX "RegistroVendedorVenta_documentoNumero_serialImei_eliminadoEn_idx"
      ON "RegistroVendedorVenta"("documentoNumero", "serialImei", "eliminadoEn");
    EXCEPTION
      WHEN duplicate_table THEN NULL;
      WHEN duplicate_object THEN NULL;
    END
    $$;
  `);

  await prisma.$executeRawUnsafe(`
    DO $$
    BEGIN
      CREATE INDEX "RegistroVendedorVenta_serialImei_estadoVentaRegistro_createdAt_idx"
      ON "RegistroVendedorVenta"("serialImei", "estadoVentaRegistro", "createdAt");
    EXCEPTION
      WHEN duplicate_table THEN NULL;
      WHEN duplicate_object THEN NULL;
    END
    $$;
  `);

  await prisma.$executeRawUnsafe(`
    DO $$
    BEGIN
      CREATE INDEX "RegistroVendedorVenta_ventaIdRelacionada_idx"
      ON "RegistroVendedorVenta"("ventaIdRelacionada");
    EXCEPTION
      WHEN duplicate_table THEN NULL;
      WHEN duplicate_object THEN NULL;
    END
    $$;
  `);

  await prisma.$executeRawUnsafe(`
    DO $$
    BEGIN
      CREATE INDEX "RegistroVendedorVenta_siigoCreditNoteId_idx"
      ON "RegistroVendedorVenta"("siigoCreditNoteId");
    EXCEPTION
      WHEN duplicate_table THEN NULL;
      WHEN duplicate_object THEN NULL;
    END
    $$;
  `);

  await prisma.$executeRawUnsafe(`
    DO $$
    BEGIN
      ALTER TABLE "PerfilVendedorSede"
        ADD CONSTRAINT "PerfilVendedorSede_perfilVendedorId_fkey"
        FOREIGN KEY ("perfilVendedorId")
        REFERENCES "PerfilVendedor"("id")
        ON DELETE CASCADE
        ON UPDATE CASCADE;
    EXCEPTION
      WHEN duplicate_object THEN NULL;
    END
    $$;
  `);

  await prisma.$executeRawUnsafe(`
    DO $$
    BEGIN
      ALTER TABLE "PerfilVendedorSede"
        ADD CONSTRAINT "PerfilVendedorSede_sedeId_fkey"
        FOREIGN KEY ("sedeId")
        REFERENCES "Sede"("id")
        ON DELETE CASCADE
        ON UPDATE CASCADE;
    EXCEPTION
      WHEN duplicate_object THEN NULL;
    END
    $$;
  `);

  await prisma.$executeRawUnsafe(`
    DO $$
    BEGIN
      ALTER TABLE "RegistroVendedorVenta"
        ADD CONSTRAINT "RegistroVendedorVenta_perfilVendedorId_fkey"
        FOREIGN KEY ("perfilVendedorId")
        REFERENCES "PerfilVendedor"("id")
        ON DELETE CASCADE
        ON UPDATE CASCADE;
    EXCEPTION
      WHEN duplicate_object THEN NULL;
    END
    $$;
  `);

  await prisma.$executeRawUnsafe(`
    DO $$
    BEGIN
      ALTER TABLE "RegistroVendedorVenta"
        ADD CONSTRAINT "RegistroVendedorVenta_usuarioRegistroId_fkey"
        FOREIGN KEY ("usuarioRegistroId") REFERENCES "Usuario"("id")
        ON DELETE SET NULL ON UPDATE CASCADE;
    EXCEPTION
      WHEN duplicate_object THEN NULL;
    END
    $$;
  `);

  await prisma.$executeRawUnsafe(`
    DO $$
    BEGIN
      ALTER TABLE "RegistroVendedorVenta"
        ADD CONSTRAINT "RegistroVendedorVenta_sedeId_fkey"
        FOREIGN KEY ("sedeId")
        REFERENCES "Sede"("id")
        ON DELETE CASCADE
        ON UPDATE CASCADE;
    EXCEPTION
      WHEN duplicate_object THEN NULL;
    END
    $$;
  `);

  await prisma.$executeRawUnsafe(`
    DO $$
    BEGIN
      ALTER TABLE "RevisionInconsistenciaCredito"
        ADD CONSTRAINT "RevisionInconsistenciaCredito_registroId_fkey"
        FOREIGN KEY ("registroId")
        REFERENCES "RegistroVendedorVenta"("id")
        ON DELETE CASCADE
        ON UPDATE CASCADE;
    EXCEPTION
      WHEN duplicate_object THEN NULL;
    END
    $$;
  `);

  await prisma.$executeRawUnsafe(`
    DO $$
    BEGIN
      ALTER TABLE "FacturaInventarioStand"
        ADD CONSTRAINT "FacturaInventarioStand_sedeId_fkey"
        FOREIGN KEY ("sedeId")
        REFERENCES "Sede"("id")
        ON DELETE RESTRICT
        ON UPDATE CASCADE;
    EXCEPTION
      WHEN duplicate_object THEN NULL;
    END
    $$;
  `);

  await prisma.$executeRawUnsafe(`
    DO $$
    BEGIN
      ALTER TABLE "FacturaInventarioStandItem"
        ADD CONSTRAINT "FacturaInventarioStandItem_facturaId_fkey"
        FOREIGN KEY ("facturaId")
        REFERENCES "FacturaInventarioStand"("id")
        ON DELETE CASCADE
        ON UPDATE CASCADE;
    EXCEPTION
      WHEN duplicate_object THEN NULL;
    END
    $$;
  `);

  await prisma.$executeRawUnsafe(`
    DO $$
    BEGIN
      ALTER TABLE "FacturaInventarioStandItem"
        ADD CONSTRAINT "FacturaInventarioStandItem_inventarioSedeId_fkey"
        FOREIGN KEY ("inventarioSedeId")
        REFERENCES "InventarioSede"("id")
        ON DELETE SET NULL
        ON UPDATE CASCADE;
    EXCEPTION
      WHEN duplicate_object THEN NULL;
    END
    $$;
  `);
}

export async function ensureVendorProfilesSchema() {
  if (!ensureSchemaPromise) {
    ensureSchemaPromise = runEnsureVendorProfilesSchema().catch((error) => {
      ensureSchemaPromise = null;
      throw error;
    });
  }

  await ensureSchemaPromise;
}
