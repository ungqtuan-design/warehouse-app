import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";

export type AccountingParams = Record<string, string | string[] | undefined>;
export type AccountingMode = "outbound" | "inbound" | "returns";
// RETURNS is a report selection, not a database transaction type.
export type AccountingFlow = "CUSTOMER_OUT" | "TRANSFER" | "MANUFACTURER_IN" | "RETURNS";
export type AccountingReturnKind = "all" | "hoan" | "tra";
export type AccountingFilters = {
  mode: AccountingMode;
  flow: AccountingFlow;
  returnKind: AccountingReturnKind;
  from: string;
  to: string;
  daily:boolean;
  saleBasis:boolean;
  detail:boolean;
  sku:string;
  start: Date;
  endExclusive: Date;
};

const DAY_MS = 86_400_000;
// Warehouse accounting uses Vietnam business dates (Asia/Ho_Chi_Minh,
// UTC+07 without DST), independent of the host or browser timezone.
const VIETNAM_OFFSET_MS = 7 * 60 * 60 * 1000;
// Keep sufficient precision for Decimal(14,2) costs multiplied by summed quantities.
const Money = Prisma.Decimal.clone({ precision: 40 });

function calendarDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : null;
}

function vietnamDateString(date: Date) {
  return new Date(date.getTime() + VIETNAM_OFFSET_MS).toISOString().slice(0, 10);
}

export function parseAccountingFilters(params: AccountingParams, now = new Date()):
  | { ok: true; filters: AccountingFilters }
  | { ok: false; error: "accountingInvalidParameters" | "accountingInvalidDate" | "accountingDateOrder" | "accountingDateLimit" } {
  if (Object.values(params).some((value) => value !== undefined && typeof value !== "string")) {
    return { ok: false, error: "accountingInvalidParameters" };
  }
  const mode = params.mode ?? "outbound";
  const flow = params.flow ?? (mode === "returns" ? "RETURNS" : mode === "inbound" ? "MANUFACTURER_IN" : "CUSTOMER_OUT");
  const returnKind = params.returnKind ?? "all";
  if ((mode !== "outbound" && mode !== "inbound" && mode !== "returns") ||
      (flow !== "TRANSFER" && flow !== "CUSTOMER_OUT" && flow !== "MANUFACTURER_IN" && flow !== "RETURNS") ||
      ((mode === "returns") !== (flow === "RETURNS")) ||
      (mode === "outbound" && flow === "MANUFACTURER_IN") ||
      (mode === "inbound" && flow === "CUSTOMER_OUT") ||
      (returnKind !== "all" && returnKind !== "hoan" && returnKind !== "tra") ||
      (mode !== "returns" && params.returnKind !== undefined)) {
    return { ok: false, error: "accountingInvalidParameters" };
  }
  if ((params.view && !["daily","product","detail"].includes(String(params.view))) ||
      (params.basis && !["sale","receipt"].includes(String(params.basis)))) return {ok:false,error:"accountingInvalidParameters"};
  const today = vietnamDateString(now);
  const from = params.from ?? `${today.slice(0, 7)}-01`;
  const to = params.to ?? today;
  if (typeof from !== "string" || typeof to !== "string") return { ok: false, error: "accountingInvalidParameters" };
  const first = calendarDate(from);
  const last = calendarDate(to);
  if (!first || !last) return { ok: false, error: "accountingInvalidDate" };
  const days = (last.getTime() - first.getTime()) / DAY_MS + 1;
  if (days < 1) return { ok: false, error: "accountingDateOrder" };
  if (days > 60) return { ok: false, error: "accountingDateLimit" };

  // first/last represent calendar dates at UTC midnight for validation above.
  // Subtract seven hours to query from Vietnam midnight, including the entire
  // final business date via an exclusive next-day boundary.
  const start = new Date(first.getTime() - VIETNAM_OFFSET_MS);
  const endExclusive = new Date(last.getTime() + DAY_MS - VIETNAM_OFFSET_MS);
  return { ok: true, filters: { mode, flow, returnKind, from, to, start, endExclusive, daily:flow==="CUSTOMER_OUT" && params.view==="daily", detail:mode==="returns" && params.view==="detail", saleBasis:flow==="CUSTOMER_OUT" || (mode==="returns" && params.basis==="sale"), sku:flow==="CUSTOMER_OUT"?String(params.sku??"").trim():"" } };
}

const RETURN_NOTES = { hoan: "hàng hoàn", tra: "hàng trả" } as const;
const ADJUSTMENT_NOTE = "nhập điều chỉnh";
// Match String.trim() whitespace, including non-breaking spaces pasted from Excel.
const NOTE_WHITESPACE = " \t\n\r\f\v\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";
type InboundAggregate = { day:string; received:string; original:string|null; productId: string; quantity: bigint; hoanQuantity: bigint; traQuantity: bigint };

async function getClassifiedInbound(filters: AccountingFilters) {
  const supplierOnly = filters.flow === "MANUFACTURER_IN";
  const returnNotes = filters.returnKind === "all" ? Object.values(RETURN_NOTES) : [RETURN_NOTES[filters.returnKind]];
  const noteFilter = supplierOnly
    ? Prisma.sql`"normalizedNote" NOT IN (${Prisma.join([...Object.values(RETURN_NOTES), ADJUSTMENT_NOTE])})`
    : Prisma.sql`"normalizedNote" IN (${Prisma.join(returnNotes)})`;

  // Classification and aggregation stay in Postgres. Only exact labels after
  // trimming whitespace and lowercasing match; other free text is not guessed.
  const dates = filters.saleBasis ? Prisma.sql`(
      (t."originalSaleDate" IS NULL AND t."createdAt" >= ${filters.start} AND t."createdAt" < ${filters.endExclusive})
      OR t."originalSaleDate" BETWEEN ${filters.from}::date AND ${filters.to}::date)`
    : Prisma.sql`t."createdAt" >= ${filters.start} AND t."createdAt" < ${filters.endExclusive}`;
  const extra = filters.daily ? Prisma.sql`, COALESCE(original,received) AS day`
    : filters.detail ? Prisma.sql`, received,original` : Prisma.empty;
  const group = filters.daily ? Prisma.sql`, COALESCE(original,received)`
    : filters.detail ? Prisma.sql`, received,original,"normalizedNote",id` : Prisma.empty;
  return prisma.$queryRaw<InboundAggregate[]>(Prisma.sql`
    WITH classified AS (
      SELECT t."productId", t.quantity,
        t.id,(t."createdAt"+interval '7 hours')::date::text AS received,t."originalSaleDate"::text AS original,
        CASE t."inboundType" WHEN 'hoan' THEN ${RETURN_NOTES.hoan} WHEN 'tra' THEN ${RETURN_NOTES.tra}
          WHEN 'supplier' THEN '' ELSE lower(btrim(COALESCE(t.note, ''), ${NOTE_WHITESPACE})) END AS "normalizedNote"
      FROM "InventoryTransaction" t
      JOIN "Location" destination ON destination.id = t."destinationLocationId"
      WHERE t.type = 'MANUFACTURER_IN' AND destination.code = 'KHO_TONG'
        AND ${dates}
        ${supplierOnly ? Prisma.sql`AND t."sourceLocationId" IS NULL` : Prisma.empty}
    )
    SELECT "productId" ${extra}, SUM(quantity) AS quantity,
      COALESCE(SUM(quantity) FILTER (WHERE "normalizedNote" = ${RETURN_NOTES.hoan}), 0) AS "hoanQuantity",
      COALESCE(SUM(quantity) FILTER (WHERE "normalizedNote" = ${RETURN_NOTES.tra}), 0) AS "traQuantity"
    FROM classified
    WHERE ${noteFilter}
    GROUP BY "productId" ${group}
  `);
}

async function dailySales(filters:AccountingFilters){
  return prisma.$queryRaw<{productId:string;day:string;quantity:bigint}[]>(Prisma.sql`
    SELECT t."productId", COALESCE(t."outboundDate",(t."createdAt"+interval '7 hours')::date)::text AS day,
      sum(t.quantity) AS quantity
    FROM "InventoryTransaction" t JOIN "Location" l ON l.id=t."sourceLocationId"
    WHERE t.type='CUSTOMER_OUT' AND l.code='KHO_LE' AND t."destinationLocationId" IS NULL
      AND COALESCE(t."outboundDate",(t."createdAt"+interval '7 hours')::date) BETWEEN ${filters.from}::date AND ${filters.to}::date
    GROUP BY 1,2`);
}

function dailyTotals(products:{id:string;costPrice:Prisma.Decimal}[], sales:Awaited<ReturnType<typeof dailySales>>, inbound:InboundAggregate[]){
  const costs=new Map(products.map(p=>[p.id,new Money(p.costPrice.toString())]));
  const days=new Map<string,{gross:number;hoan:number;tra:number;grossValue:Prisma.Decimal;hoanValue:Prisma.Decimal;traValue:Prisma.Decimal}>();
  function add(day:string,id:string,kind:"gross"|"hoan"|"tra",quantity:number){
    const cost=costs.get(id);
    if(!cost)return;
    const row=days.get(day)??{gross:0,hoan:0,tra:0,grossValue:new Money(0),hoanValue:new Money(0),traValue:new Money(0)};
    row[kind]+=quantity;
    const key=`${kind}Value` as const;
    row[key]=row[key].add(cost.mul(quantity));
    days.set(day,row);
  }
  for(const sale of sales)add(sale.day,sale.productId,"gross",Number(sale.quantity));
  for(const r of inbound){
    add(r.day,r.productId,"hoan",Number(r.hoanQuantity));
    add(r.day,r.productId,"tra",Number(r.traQuantity));
  }
  return [...days].sort(([a],[b])=>a.localeCompare(b)).map(([day,r])=>({
    "Ngày xuất":day,"SL xuất":r.gross,"SL hoàn":r.hoan,"SL trả":r.tra,"SL ròng":r.gross-r.hoan-r.tra,
    "Giá trị xuất":r.grossValue.toFixed(2),"Giảm hoàn":r.hoanValue.toFixed(2),"Giảm trả":r.traValue.toFixed(2),
    "Giá vốn ròng":r.grossValue.sub(r.hoanValue).sub(r.traValue).toFixed(2)
  }));
}

export async function getWarehouseAccountingReport(params: AccountingParams, now = new Date()) {
  // Validate at the data boundary, including direct calls outside the page.
  const parsed = parseAccountingFilters(params, now);
  if (!parsed.ok) return parsed;
  const { filters } = parsed;
  const isNet = filters.flow === "CUSTOMER_OUT";
  const isReturns = filters.flow === "RETURNS";
  const outboundFlow = filters.flow === "TRANSFER" || isNet;
  const routeWhere: Prisma.InventoryTransactionWhereInput = isNet
    ? { sourceLocation: { code: "KHO_LE" }, destinationLocationId: null }
    : { sourceLocation: { code: "KHO_TONG" }, destinationLocation: { code: "KHO_LE" } };
  const [grouped, inbound, undatedTransactionCount,sales] = await Promise.all([
    filters.flow === "TRANSFER" || (isNet && !filters.daily) ? prisma.inventoryTransaction.groupBy({
      by: ["productId"],
      where: {
        type: isNet ? "CUSTOMER_OUT" : "TRANSFER",
        OR: [
          { outboundDate: { gte: new Date(`${filters.from}T00:00:00.000Z`), lte: new Date(`${filters.to}T00:00:00.000Z`) } },
          // Legacy dates are not inferred/backfilled. Keep the old figures visible,
          // explicitly provisional, using the previous Vietnam entry-day boundaries.
          { outboundDate: null, createdAt: { gte: filters.start, lt: filters.endExclusive } },
        ],
        ...routeWhere,
      },
      _sum: { quantity: true },
    }) : [],
    filters.flow === "TRANSFER" ? [] : getClassifiedInbound(filters),
    // Whole-flow count also warns when an older business day has no matching entry.
    outboundFlow ? prisma.inventoryTransaction.count({
      where: { type: isNet ? "CUSTOMER_OUT" : "TRANSFER", outboundDate: null, ...routeWhere },
    }) : 0,
    filters.daily ? dailySales(filters) : [],
  ]);
  const quantities = new Map(filters.flow === "MANUFACTURER_IN"
    ? inbound.map((row) => [row.productId, Number(row.quantity)])
    : grouped.map((row) => [row.productId, row._sum.quantity ?? 0]));
  for(const sale of sales) quantities.set(sale.productId,(quantities.get(sale.productId)??0)+Number(sale.quantity));
  const returns = new Map<string,{hoan:number;tra:number}>();
  for(const r of isNet||isReturns?inbound:[]){
    const value=returns.get(r.productId)??{hoan:0,tra:0};
    value.hoan+=Number(r.hoanQuantity);
    value.tra+=Number(r.traQuantity);
    returns.set(r.productId,value);
  }
  const productIds = [...new Set([...quantities.keys(), ...returns.keys()])].filter((id) =>
    !isNet || (quantities.get(id) ?? 0) > 0 || (returns.get(id)?.hoan ?? 0) + (returns.get(id)?.tra ?? 0) > 0);
  const products = productIds.length === 0 ? [] : await prisma.product.findMany({
    where: { id: { in: productIds }, ...(filters.sku?{sku:{equals:filters.sku,mode:"insensitive" as const}}:{}) },
    select: { id: true, sku: true, name: true, costPrice: true },
    orderBy: [{ sku: "asc" }],
  });
  let totalQuantity = 0;
  let totalValue = new Money(0);
  let totalGrossQuantity = 0;
  let totalReturnQuantity = 0;
  let totalGrossValue = new Money(0);
  let totalReturnValue = new Money(0);
  const rows = products.map((product) => {
    const grossQuantity = isNet ? quantities.get(product.id) ?? 0 : 0;
    const hoanQuantity = returns.get(product.id)?.hoan ?? 0;
    const traQuantity = returns.get(product.id)?.tra ?? 0;
    const returnQuantity = hoanQuantity + traQuantity;
    const netQuantity = grossQuantity - returnQuantity;
    const quantity = isNet ? netQuantity : isReturns ? returnQuantity : quantities.get(product.id) ?? 0;
    const cost = new Money(product.costPrice.toString());
    const grossValue = cost.mul(grossQuantity);
    const returnValue = cost.mul(returnQuantity);
    const netValue = grossValue.sub(returnValue);
    const value = isNet ? netValue : isReturns ? returnValue : cost.mul(quantity);
    totalQuantity += quantity;
    totalValue = totalValue.add(value);
    totalGrossQuantity += grossQuantity;
    totalReturnQuantity += returnQuantity;
    totalGrossValue = totalGrossValue.add(grossValue);
    totalReturnValue = totalReturnValue.add(returnValue);
    return { id: product.id, sku: product.sku, name: product.name, quantity,
      costPrice: cost.toFixed(2), value: value.toFixed(2),
      hoanValue:cost.mul(hoanQuantity).toFixed(2),traValue:cost.mul(traQuantity).toFixed(2),
      grossQuantity, hoanQuantity, traQuantity, returnQuantity, netQuantity,
      grossValue: grossValue.toFixed(2), returnValue: returnValue.toFixed(2), netValue: netValue.toFixed(2) };
  });
  const byId=new Map(products.map(p=>[p.id,p]));
  const details=filters.detail ? inbound.map(r=>{
    const p=byId.get(r.productId)!;
    return {"Ngày nhập":r.received,"Ngày xuất gốc":r.original??"Chưa có",SKU:p.sku,"Sản phẩm":p.name,
      "Loại":Number(r.hoanQuantity)?"Hàng hoàn":"Hàng trả","Số lượng":Number(r.quantity),
      "Giá vốn hiện tại":p.costPrice.toFixed(2),"Giá trị giảm trừ":new Money(p.costPrice.toString()).mul(Number(r.quantity)).toFixed(2)};
  }).sort((a,b)=>b["Ngày nhập"].localeCompare(a["Ngày nhập"])) : [];
  const breakdown = filters.daily ? dailyTotals(products,sales,inbound) : details;
  const breakdownHeaders=filters.daily?["Ngày xuất","SL xuất","SL hoàn","SL trả","SL ròng","Giá trị xuất","Giảm hoàn","Giảm trả","Giá vốn ròng"]
    :["Ngày nhập","Ngày xuất gốc","SKU","Sản phẩm","Loại","Số lượng","Giá vốn hiện tại","Giá trị giảm trừ"];
  const totalHoanQuantity=rows.reduce((n,r)=>n+r.hoanQuantity,0);
  const hoanAmount=rows.reduce((n,r)=>n.add(r.hoanValue),new Money(0));
  return { ok: true as const, filters, rows, breakdown,breakdownHeaders,totalHoanQuantity,totalHoanValue:hoanAmount.toFixed(2),
    totalTraQuantity:totalReturnQuantity-totalHoanQuantity,totalTraValue:totalReturnValue.sub(hoanAmount).toFixed(2), undatedTransactionCount, totalQuantity, totalValue: totalValue.toFixed(2),
    totalGrossQuantity, totalReturnQuantity, totalNetQuantity: totalGrossQuantity - totalReturnQuantity,
    totalGrossValue: totalGrossValue.toFixed(2), totalReturnValue: totalReturnValue.toFixed(2),
    totalNetValue: totalGrossValue.sub(totalReturnValue).toFixed(2) };
}

// Format exact decimal strings, without converting money to floating point.
export function formatAccountingMoney(value: string) {
  const sign = value.startsWith("-") ? "-" : "";
  const [whole, fraction = ""] = (sign ? value.slice(1) : value).split(".");
  const decimals = fraction.replace(/0+$/, "");
  return `${sign}${BigInt(whole).toLocaleString("vi-VN")}${decimals ? `,${decimals}` : ""} ₫`;
}

type InventoryValuationStock = {
  id: string;
  sku: string;
  name: string;
  costPrice: Prisma.Decimal | null;
  mainQty: bigint;
  retailQty: bigint;
};

// A single statement gives both warehouses and current costs one consistent
// snapshot. Include inactive products and offsetting negative balances as well.
export async function getCurrentInventoryValuation(now = new Date()) {
  const stock = await prisma.$queryRaw<InventoryValuationStock[]>(Prisma.sql`
    SELECT p.id, p.sku, p.name, p."costPrice",
      COALESCE(SUM(b.quantity) FILTER (WHERE l.code = 'KHO_TONG'), 0) AS "mainQty",
      COALESCE(SUM(b.quantity) FILTER (WHERE l.code = 'KHO_LE'), 0) AS "retailQty"
    FROM "InventoryBalance" b
    JOIN "Product" p ON p.id = b."productId"
    JOIN "Location" l ON l.id = b."locationId"
    WHERE l.code IN ('KHO_TONG', 'KHO_LE')
    GROUP BY p.id, p.sku, p.name, p."costPrice"
    HAVING SUM(b.quantity) <> 0 OR MIN(b.quantity) < 0
    ORDER BY p.sku ASC
  `);
  let mainQty = 0;
  let retailQty = 0;
  let mainValue = new Money(0);
  let retailValue = new Money(0);
  let missingCostSkus = 0;
  const rows = stock.map((product) => {
    const main = Number(product.mainQty);
    const retail = Number(product.retailQty);
    const totalQty = main + retail;
    const cost = new Money(product.costPrice?.toString() ?? "0");
    const mainAmount = cost.mul(main);
    const retailAmount = cost.mul(retail);
    mainQty += main;
    retailQty += retail;
    mainValue = mainValue.add(mainAmount);
    retailValue = retailValue.add(retailAmount);
    if (totalQty !== 0 && cost.isZero()) missingCostSkus++;
    return { id: product.id, sku: product.sku, name: product.name,
      mainQty: main, retailQty: retail, totalQty, costPrice: cost.toFixed(2),
      mainValue: mainAmount.toFixed(2), retailValue: retailAmount.toFixed(2),
      totalValue: mainAmount.add(retailAmount).toFixed(2) };
  });
  return { snapshotAt: now.toISOString(), snapshotDate: vietnamDateString(now), rows,
    mainQty, retailQty, totalQty: mainQty + retailQty, missingCostSkus,
    mainValue: mainValue.toFixed(2), retailValue: retailValue.toFixed(2),
    totalValue: mainValue.add(retailValue).toFixed(2) };
}

export function formatInventorySnapshotTime(snapshotAt: string) {
  const vietnam = new Date(new Date(snapshotAt).getTime() + VIETNAM_OFFSET_MS).toISOString();
  return `${vietnam.slice(8, 10)}/${vietnam.slice(5, 7)}/${vietnam.slice(0, 4)} ${vietnam.slice(11, 16)}`;
}
