import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { PGlite } from "@electric-sql/pglite";

const root=path.resolve(import.meta.dirname,"..");
const jiti=createJiti(import.meta.url,{alias:{"@":root,"server-only":path.join(root,"node_modules/next/dist/compiled/server-only/empty.js")}});
const {readPilotCatalog,normalizePilotCatalogQuery}=await jiti.import("../lib/crm-pilot-catalog.ts");

test("catalog accepts bounded normalized commercial references only",()=>{
  assert.equal(normalizePilotCatalogQuery("  iPhoné 13  "),"IPHONE 13");
  assert.throws(()=>normalizePilotCatalogQuery(""));
  assert.throws(()=>normalizePilotCatalogQuery("3001234567"));
  assert.throws(()=>normalizePilotCatalogQuery("a".repeat(71)));
});

test("catalog reads exact administratively listed prices, bounded brand alternatives and never commissions or ambiguous prices",async t=>{
  const db=new PGlite();t.after(()=>db.close());
  await db.exec(`CREATE TABLE "ListaPrecio"("id" SERIAL PRIMARY KEY,"marca" TEXT,"referencia" TEXT,"precio" DOUBLE PRECISION,
    "comisionVendedor" DOUBLE PRECISION,"updatedAt" TIMESTAMP(3));
    INSERT INTO "ListaPrecio"("marca","referencia","precio","comisionVendedor","updatedAt") VALUES
      ('Apple','iPhone 13',1350000,12345,'2026-12-01'),('APPLE','IPHONE 13',1350000,9999,'2026-12-02'),
      ('Apple','iPhone 13 Pro',1850000,20000,'2026-12-02'),('iPhone','14',2000000,30000,'2026-12-02'),
      ('Xiaomi','Redmi Note 12',600000,12000,'2026-12-02'),('REDMI','Note 13',700000,8000,'2026-12-02'),
      ('Samsung','Galaxy A15',490000,7000,'2026-12-02'),('Samsung','Galaxy A15',520000,8000,'2026-12-02'),
      ('Xiaomi','Poco X7',1200000,10000,'2026-12-02'),('Xiaomi','Redmi Broken',0,10000,'2026-12-02');`);
  for(let i=1;i<=12;i++)await db.query(`INSERT INTO "ListaPrecio"("marca","referencia","precio","comisionVendedor","updatedAt") VALUES('Xiaomi',$1,$2,1,'2026-12-02')`,[`Redmi ${i} Test`,720000+i]);
  const queries=[],adapter={$queryRawUnsafe:async(sql,...params)=>{queries.push(sql);return (await db.query(sql,params)).rows;}};
  const exact=await readPilotCatalog("iPhone 13",adapter);
  assert.equal(exact.alternatives,false);assert.equal(exact.items.length,1);
  assert.equal(exact.items[0].commercialValue,1350000);assert.match(exact.items[0].updatedAt,/^2026-12-02T/);
  assert.deepEqual(Object.keys(exact.items[0]).sort(),["brand","commercialValue","reference","updatedAt"]);
  const alias=await readPilotCatalog("iPhone 14",adapter);assert.equal(alias.items[0].commercialValue,2000000);
  const generic=await readPilotCatalog("Redmi",adapter);
  assert.equal(generic.alternatives,true);assert.equal(generic.items.length,10);
  assert.ok(generic.items.every(item=>item.commercialValue>0&&(/redmi/i.test(item.brand)||/redmi/i.test(item.reference))));
  assert.deepEqual((await readPilotCatalog("Galaxy A15",adapter)).items,[]);
  assert.deepEqual((await readPilotCatalog("Moto inexistente",adapter)).items,[]);
  const count=(await db.query(`SELECT count(*)::integer AS n FROM "ListaPrecio"`)).rows[0].n;
  assert.equal(count,22);assert.ok(queries.every(sql=>!sql.includes("comisionVendedor")&&/^WITH prices AS/.test(sql)));
});
