-- Las ventas antiguas conservan su perfil y todos sus importes.
-- El administrador sin perfil se vincula a su cuenta real de Usuario.
ALTER TABLE "RegistroVendedorVenta"
  ALTER COLUMN "perfilVendedorId" DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS "usuarioRegistroId" INTEGER;

CREATE INDEX IF NOT EXISTS "RegistroVendedorVenta_usuarioRegistroId_createdAt_idx"
  ON "RegistroVendedorVenta" ("usuarioRegistroId", "createdAt");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = '"RegistroVendedorVenta"'::regclass
      AND conname = 'RegistroVendedorVenta_usuarioRegistroId_fkey'
  ) THEN
    ALTER TABLE "RegistroVendedorVenta"
      ADD CONSTRAINT "RegistroVendedorVenta_usuarioRegistroId_fkey"
      FOREIGN KEY ("usuarioRegistroId") REFERENCES "Usuario" ("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END
$$;
