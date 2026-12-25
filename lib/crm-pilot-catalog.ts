import "server-only";
import prisma from "@/lib/prisma";
import { CrmError, crmText } from "./crm-core";
import type { CrmDb } from "./crm-storage";

const MAX_CATALOG_RESULTS=10;
type CatalogRow={brand:string;reference:string;commercialValue:number;updatedAt:Date|string;matchKind:number};
export type PilotCatalogItem={brand:string;reference:string;commercialValue:number;updatedAt:string};
export type PilotCatalogResult={items:PilotCatalogItem[];alternatives:boolean};

export function normalizePilotCatalogQuery(raw:unknown):string{
  const query=crmText(raw,70).normalize("NFD").replace(/[\u0300-\u036f]/g,"").toUpperCase()
    .replace(/[^A-Z0-9]+/g," ").trim().replace(/\s+/g," ");
  if(!query||query.length<2||/\d{8,}/.test(query)||query.split(" ").length>10)
    throw new CrmError("Consulta de referencia comercial inválida.",400,"PILOT_CATALOG_QUERY");
  return query;
}

/** Existing administration-maintained list. SELECT only; do not invoke its DDL initializer. */
export async function readPilotCatalog(rawQuery:unknown,db:CrmDb=prisma):Promise<PilotCatalogResult>{
  const query=normalizePilotCatalogQuery(rawQuery);
  const rows=await db.$queryRawUnsafe<CatalogRow[]>(`WITH prices AS (
    SELECT "id", "marca" AS brand, "referencia" AS reference, "precio" AS "commercialValue", "updatedAt",
      trim(regexp_replace(translate(upper("marca"),'ÁÉÍÓÚÜÑ','AEIOUUN'),'[^A-Z0-9]+',' ','g')) AS brand_key,
      trim(regexp_replace(translate(upper("referencia"),'ÁÉÍÓÚÜÑ','AEIOUUN'),'[^A-Z0-9]+',' ','g')) AS ref_key
    FROM "ListaPrecio" WHERE "precio">0 AND "precio"<100000000 AND trim("marca")<>'' AND trim("referencia")<>''
  ), matches AS (
    SELECT *, CASE WHEN ref_key=$1 OR brand_key||' '||ref_key=$1
      OR ($1 LIKE 'IPHONE %' AND brand_key IN ('APPLE','IPHONE') AND ref_key=substring($1 from 8))
      OR ($1 LIKE 'APPLE %' AND brand_key IN ('APPLE','IPHONE') AND ref_key=substring($1 from 7)) THEN 0 ELSE 1 END AS "matchKind"
    FROM prices WHERE ref_key=$1 OR brand_key||' '||ref_key=$1 OR brand_key=$1
      OR ($1 LIKE 'IPHONE %' AND brand_key IN ('APPLE','IPHONE') AND ref_key=substring($1 from 8))
      OR ($1 LIKE 'APPLE %' AND brand_key IN ('APPLE','IPHONE') AND ref_key=substring($1 from 7))
      OR ($1 IN ('APPLE','IPHONE') AND (brand_key IN ('APPLE','IPHONE') OR ref_key LIKE 'IPHONE %'))
      OR ($1='REDMI' AND (brand_key='REDMI' OR ref_key LIKE 'REDMI %'))
      OR ($1='XIAOMI' AND (brand_key IN ('XIAOMI','REDMI') OR ref_key LIKE 'REDMI %'))
      OR ($1='ANDROID' AND brand_key IN ('SAMSUNG','MOTOROLA','XIAOMI','REDMI','HONOR','HUAWEI','OPPO','REALME','VIVO','TECNO','INFINIX','POCO'))
  ), best AS (SELECT min("matchKind") AS kind FROM matches),
  unambiguous AS (
    SELECT brand_key,ref_key FROM matches JOIN best ON "matchKind"=kind
    GROUP BY brand_key,ref_key HAVING count(DISTINCT "commercialValue")=1
  ), deduplicated AS (
    SELECT DISTINCT ON (m.brand_key,m.ref_key) m.brand,m.reference,m."commercialValue",m."updatedAt",m."matchKind"
    FROM matches m JOIN best ON m."matchKind"=best.kind JOIN unambiguous u ON m.brand_key=u.brand_key AND m.ref_key=u.ref_key
    ORDER BY m.brand_key,m.ref_key,m."updatedAt" DESC,m."id" DESC
  ) SELECT brand,reference,"commercialValue","updatedAt","matchKind" FROM deduplicated
    ORDER BY "commercialValue" ASC,reference ASC,brand ASC LIMIT $2`,query,MAX_CATALOG_RESULTS);
  const items=rows.flatMap(row=>{
    const value=Number(row.commercialValue),updatedAt=new Date(row.updatedAt);
    if(!Number.isSafeInteger(value)||value<=0||!Number.isFinite(updatedAt.getTime()))return [];
    return [{brand:row.brand,reference:row.reference,commercialValue:value,updatedAt:updatedAt.toISOString()}];
  });
  return {items,alternatives:rows.some(row=>row.matchKind===1)};
}
