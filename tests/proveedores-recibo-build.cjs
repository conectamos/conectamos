/* eslint-disable @typescript-eslint/no-require-imports -- Loads Next's actual CommonJS build output. */
// Run after next build. Exercises the deployed bundle with synthetic data only.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { builtinModules } = require("node:module");

async function main() {
  const buildDir = path.resolve(".next");
  const route = "server/app/api/proveedores/[id]/abonos/[abonoId]/recibo/route.js";
  const routeFile = path.join(buildDir, route);
  const source = fs.readFileSync(routeFile, "utf8");
  const turbopackRuntimeFile = path.join(buildDir, "server/chunks/[turbopack]_runtime.js");
  let loadGenerator;

  if (fs.existsSync(turbopackRuntimeFile) && /R\.c\("/.test(source)) {
    const runtime = require(turbopackRuntimeFile)(route);
    let generatorId;
    // Load only registered chunks, not the route/session/database handler.
    for (const [, chunk] of source.matchAll(/R\.c\("([^"]+)"\)/g)) {
      runtime.c(chunk);
      const modules = require(path.join(buildDir, chunk));
      for (let i = 1; i < modules.length; i++) {
        if (
          typeof modules[i] === "function" &&
          modules[i].toString().includes('"generarReciboAbonoProveedorPdf"') &&
          modules[i].toString().includes("RECIBO DE ABONO")
        ) {
          generatorId = modules[i - 1];
        }
      }
    }
    assert.notEqual(generatorId, undefined, "Receipt generator must exist in the built route");
    loadGenerator = () => runtime.m(generatorId).exports.generarReciboAbonoProveedorPdf;
  } else {
    const runtimeFile = path.join(buildDir, "server/webpack-runtime.js");
    assert.ok(fs.existsSync(runtimeFile), "A supported Next build runtime must exist");
    let bundle;
    let dependencies;
    const captureRuntime = {
      C(value) { assert.equal(bundle, undefined, "Only one route bundle may be registered"); bundle = value; },
      // Capture dependency chunks without invoking the route entry callback.
      X(_result, chunkIds) { dependencies = chunkIds; return {}; },
    };
    vm.runInNewContext(source, {
      module: { exports: {} },
      Buffer,
      process: { cwd: () => process.cwd() },
      require(id) {
        if (path.resolve(path.dirname(routeFile), id) === runtimeFile) return captureRuntime;
        // The receipt factory needs Node primitives. Session, Next and database
        // package imports remain forbidden, even if a future dependency changes.
        assert.ok(builtinModules.includes(id) || id.startsWith("node:") && builtinModules.includes(id.slice(5)),
          "Receipt factory must not import an application or database package: " + id);
        return require(id);
      },
    }, { filename: routeFile, timeout: 1000 });
    assert.ok(bundle && bundle.modules, "Webpack route factories must be captured without running its entry");
    assert.equal(bundle.runtime, undefined, "Route registration must not run an additional bootstrap");
    assert.ok(Array.isArray(dependencies) && dependencies.length > 0 && dependencies.every(Number.isSafeInteger),
      "Webpack dependency chunk IDs must be captured");
    const candidates = Object.entries(bundle.modules).filter(([, factory]) =>
      typeof factory === "function" && factory.toString().includes("RECIBO DE ABONO"));
    assert.equal(candidates.length, 1, "Receipt generator must exist uniquely in the built route");
    const generatorId = candidates[0][0];
    const runtime = require(runtimeFile);
    runtime.C(bundle);
    loadGenerator = () => runtime.X(0, dependencies, () => {
      const functions = Object.values(runtime(generatorId)).filter(value => typeof value === "function");
      assert.equal(functions.length, 1, "The receipt module must export one generator");
      return functions[0];
    });
  }

  const trace = JSON.parse(fs.readFileSync(routeFile + ".nft.json", "utf8"));
  for (const asset of [
    "public/pdf-fonts/LiberationSans-Regular.ttf",
    "public/pdf-fonts/LiberationSans-Bold.ttf",
    "public/branding/conectamos-logo.png",
  ]) {
    assert.ok(trace.files.some((file) => file.replaceAll("\\", "/").endsWith(asset)),
      "Receipt trace must include " + asset);
    assert.ok(fs.existsSync(path.resolve(asset)), "Receipt asset must be available: " + asset);
  }

  const originalExists = fs.existsSync;
  const originalRead = fs.readFileSync;
  let afmAttempts = 0;
  const bundledFontReads = new Set();
  fs.existsSync = function (file) {
    if (/\.ttf$/i.test(String(file)) && !/[/\\]LiberationSans-(Regular|Bold)\.ttf$/.test(String(file))) return false;
    return originalExists.apply(this, arguments);
  };
  fs.readFileSync = function (file) {
    if (/\.afm$/i.test(String(file))) {
      afmAttempts++;
      throw Object.assign(new Error("AFM unavailable in production"), { code: "ENOENT" });
    }
    if (/[/\\]LiberationSans-(Regular|Bold)\.ttf$/.test(String(file))) bundledFontReads.add(String(file));
    return originalRead.apply(this, arguments);
  };
  try {
    const generarReciboAbonoProveedorPdf = loadGenerator();
    assert.equal(typeof generarReciboAbonoProveedorPdf, "function", "The built receipt generator must be callable");
    const pdf = await generarReciboAbonoProveedorPdf({
      aliado: "ALIADO DE PRUEBA",
      aprobadoEn: new Date("2026-09-09T17:00:00Z"),
      aprobadoPorNombre: "Prueba automatizada",
      facturaId: 999999,
      fechaVencimiento: "2026-09-10",
      id: 999999,
      numeroFactura: "PRUEBA-SIN-REGISTRO",
      observacion: "Documento de prueba. No registra ni modifica pagos.",
      referencia: "PRUEBA PDF",
      saldoAnterior: "100000",
      saldoPosterior: "60000",
      valor: "40000",
      valorFactura: "100000",
    });
    assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
    assert.match(pdf.subarray(-100).toString(), /%%EOF/);
    assert.ok(pdf.includes(Buffer.from("/FontFile2")), "TTF must be embedded");
    assert.equal(afmAttempts, 0, "Must never request default PDFKit fonts");
    assert.equal(bundledFontReads.size, 2, "Must use both deployed Liberation Sans fonts");
    console.log(JSON.stringify({
      ok: true,
      artifact: "production-bundle",
      bytes: pdf.length,
      afmAttempts,
      bundledFontReads: bundledFontReads.size,
      databaseAccess: false,
    }));
  } finally {
    fs.existsSync = originalExists;
    fs.readFileSync = originalRead;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
