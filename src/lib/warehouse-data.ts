import { Prisma, TransactionType } from "@prisma/client";

import { prisma } from "@/lib/prisma";

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
export const LIST_PAGE_SIZE = 50;
export const OUTBOUND_TRANSACTION_TYPES = [TransactionType.TRANSFER, TransactionType.CUSTOMER_OUT];

type DashboardRiskLevel = "red" | "yellow" | "normal";

function getLocationName(code: "KHO_TONG" | "KHO_LE") {
  return code === "KHO_TONG" ? "Kho Tổng" : "Kho Lẻ";
}

function getRiskLevel(totalQty: number, outbound7d: number, outbound30d: number, leadTimeDays: number): DashboardRiskLevel {
  const demandPressure = outbound7d > 0 || outbound30d >= 10;
  const longLead = leadTimeDays >= 21;

  if (totalQty <= 10 || (demandPressure && totalQty <= 20) || (longLead && totalQty <= 30)) {
    return "red";
  }

  if (totalQty <= 25 || outbound30d >= 5 || leadTimeDays >= 14) {
    return "yellow";
  }

  return "normal";
}

export async function getSuppliers() {
  return prisma.supplier.findMany({
    orderBy: [{ isActive: "desc" }, { name: "asc" }],
  });
}

const productListSelect = {
  id: true,
  sku: true,
  name: true,
  costPrice: true,
  leadTimeDays: true,
  supplierId: true,
  status: true,
  supplier: { select: { name: true } },
  inventoryBalances: { select: { quantity: true, location: { select: { code: true } } } },
} satisfies Prisma.ProductSelect;

function mapProductRow<T extends Prisma.ProductGetPayload<{ select: typeof productListSelect }>>(
  product: T,
  outbound7d: number,
  outbound30d: number,
) {
  const khoTongQty = product.inventoryBalances.find((balance) => balance.location.code === "KHO_TONG")?.quantity ?? 0;
  const khoLeQty = product.inventoryBalances.find((balance) => balance.location.code === "KHO_LE")?.quantity ?? 0;

  return {
    id: product.id,
    sku: product.sku,
    name: product.name,
    costPrice: Number(product.costPrice),
    leadTimeDays: product.leadTimeDays,
    supplierId: product.supplierId,
    supplierName: product.supplier.name,
    status: product.status,
    khoTongQty,
    khoLeQty,
    totalQty: khoTongQty + khoLeQty,
    outbound7d,
    outbound30d,
  };
}

// Aggregate in Postgres: return at most one small row per product, never
// individual transactions or image data. Parameters remain bound by Prisma.
async function getOutboundStats(productIds: string[]) {
  if (productIds.length === 0) return new Map<string, { outbound7d: number; outbound30d: number }>();
  const since30d = new Date(Date.now() - THIRTY_DAYS_MS);
  const since7d = new Date(Date.now() - SEVEN_DAYS_MS);
  const stats = await prisma.$queryRaw<{ productId: string; outbound7d: bigint; outbound30d: bigint }[]>(Prisma.sql`
    SELECT "productId",
      COALESCE(SUM(quantity) FILTER (WHERE "createdAt" >= ${since7d}), 0) AS "outbound7d",
      COALESCE(SUM(quantity), 0) AS "outbound30d"
    FROM "InventoryTransaction"
    WHERE type = 'CUSTOMER_OUT' AND "createdAt" >= ${since30d}
      AND "productId" IN (${Prisma.join(productIds)})
    GROUP BY "productId"
  `);
  return new Map(stats.map((row) => [row.productId, {
    outbound7d: Number(row.outbound7d), outbound30d: Number(row.outbound30d),
  }]));
}

// Same rows, without the product photo. Use this for anything that doesn't
// display images (dashboard, inventory page, CSV exports) so those requests
// don't drag every product's photo across the network for nothing.
export async function getProductInventoryRows() {
  const products = await prisma.product.findMany({
    select: productListSelect,
    orderBy: [{ name: "asc" }],
  });
  const stats = await getOutboundStats(products.map((product) => product.id));

  return products.map((product) => {
    const { outbound7d, outbound30d } = stats.get(product.id) ?? { outbound7d: 0, outbound30d: 0 };

    return mapProductRow(product, outbound7d, outbound30d);
  });
}

export type ProductSearchParams = {
  query?: string;
  supplierId?: string;
  warehouse?: "ALL" | "KHO_TONG" | "KHO_LE";
  includeInactive?: boolean;
  skip?: number;
  take?: number;
};

export async function getProductCount() {
  return prisma.product.count();
}

// Server-side search + pagination: only the requested page of rows (and
// never the product photo) crosses the wire to Neon, instead of the whole
// catalog on every keystroke or page load.
export async function searchProductRows(params: ProductSearchParams) {
  const {
    query = "",
    supplierId,
    warehouse = "ALL",
    includeInactive = false,
    skip = 0,
    take = LIST_PAGE_SIZE,
  } = params;

  const trimmedQuery = query.trim();

  const where: Prisma.ProductWhereInput = {
    ...(includeInactive ? {} : { status: "ACTIVE" }),
    ...(supplierId && supplierId !== "ALL" ? { supplierId } : {}),
    ...(trimmedQuery
      ? {
          OR: [
            { name: { contains: trimmedQuery, mode: "insensitive" } },
            { sku: { contains: trimmedQuery, mode: "insensitive" } },
          ],
        }
      : {}),
    ...(warehouse !== "ALL"
      ? {
          inventoryBalances: {
            some: {
              quantity: { gt: 0 },
              location: { code: warehouse },
            },
          },
        }
      : {}),
  };

  const [products, total] = await Promise.all([
    prisma.product.findMany({
      where,
      select: productListSelect,
      orderBy: [{ name: "asc" }, { id: "asc" }],
      skip,
      take,
    }),
    prisma.product.count({ where }),
  ]);

  const stats = await getOutboundStats(products.map((product) => product.id));
  const rows = products.map((product) => {
    const { outbound7d, outbound30d } = stats.get(product.id) ?? { outbound7d: 0, outbound30d: 0 };

    return mapProductRow(product, outbound7d, outbound30d);
  });

  return { rows, total, hasMore: skip + rows.length < total };
}

export type SupplierSearchParams = {
  query?: string;
  includeInactive?: boolean;
  skip?: number;
  take?: number;
};

export async function getSupplierCount() {
  return prisma.supplier.count();
}

export async function searchSuppliers(params: SupplierSearchParams) {
  const { query = "", includeInactive = false, skip = 0, take = LIST_PAGE_SIZE } = params;
  const trimmedQuery = query.trim();

  const where: Prisma.SupplierWhereInput = {
    ...(includeInactive ? {} : { isActive: true }),
    ...(trimmedQuery
      ? {
          OR: [
            { name: { contains: trimmedQuery, mode: "insensitive" } },
            { contactName: { contains: trimmedQuery, mode: "insensitive" } },
            { email: { contains: trimmedQuery, mode: "insensitive" } },
            { address: { contains: trimmedQuery, mode: "insensitive" } },
          ],
        }
      : {}),
  };

  const [rows, total] = await Promise.all([
    prisma.supplier.findMany({
      where,
      orderBy: [{ isActive: "desc" }, { name: "asc" }],
      skip,
      take,
    }),
    prisma.supplier.count({ where }),
  ]);

  return { rows, total, hasMore: skip + rows.length < total };
}

export async function getDashboardData() {
  const [products, inboundCount30d, customerOrders30d] = await Promise.all([
    getProductInventoryRows(),
    prisma.inventoryTransaction.count({
      where: {
        type: TransactionType.MANUFACTURER_IN,
        createdAt: {
          gte: new Date(Date.now() - THIRTY_DAYS_MS),
        },
      },
    }),
    prisma.inventoryTransaction.count({
      where: {
        type: TransactionType.CUSTOMER_OUT,
        createdAt: {
          gte: new Date(Date.now() - THIRTY_DAYS_MS),
        },
      },
    }),
  ]);

  const watchRows = products
    .map((product) => {
      const riskLevel = getRiskLevel(product.totalQty, product.outbound7d, product.outbound30d, product.leadTimeDays);

      return {
        ...product,
        riskLevel,
      };
    })
    .sort((left, right) => {
      if (left.riskLevel !== right.riskLevel) {
        const weight = { red: 0, yellow: 1, normal: 2 };

        return weight[left.riskLevel] - weight[right.riskLevel];
      }

      if (left.totalQty !== right.totalQty) {
        return left.totalQty - right.totalQty;
      }

      if (left.outbound30d !== right.outbound30d) {
        return right.outbound30d - left.outbound30d;
      }

      return right.leadTimeDays - left.leadTimeDays;
    });

  const totalStockUnits = products.reduce((sum, product) => sum + product.totalQty, 0);
  const lowStockCount = watchRows.filter((row) => row.riskLevel !== "normal").length;

  return {
    metrics: {
      totalProducts: products.length,
      totalStockUnits,
      lowStockCount,
      inboundCount30d,
      customerOrders30d,
    },
    watchRows,
  };
}

export async function getInboundRows() {
  const transactions = await prisma.inventoryTransaction.findMany({
    where: {
      type: TransactionType.MANUFACTURER_IN,
    },
    select: {
      id: true,
      inboundType:true, originalSaleDate:true, quantity: true,
      note: true,
      createdAt: true,
      product: { select: { name: true, supplier: { select: { name: true } } } },
    },
    orderBy: [{ createdAt: "desc" }],

  });

  return transactions.map((transaction) => ({
    id: transaction.id,
    kind:transaction.inboundType,day:transaction.originalSaleDate?.toISOString().slice(0,10), product: transaction.product.name,
    supplier: transaction.product.supplier.name,
    quantity: transaction.quantity,
    note: transaction.note ?? "-",
    createdAt: transaction.createdAt.toISOString(),
  }));
}

export async function getInboundProductOptions() {
  const products = await prisma.product.findMany({
    where: {
      status: "ACTIVE",
    },
    select: {
      id: true,
      sku: true,
      name: true,
      supplier: { select: { name: true } },
    },
    orderBy: [{ name: "asc" }],
  });

  return products.map((product) => ({
    id: product.id,
    sku: product.sku,
    name: product.name,
    supplierName: product.supplier.name,
  }));
}

export async function getBasketRows() {
  const transactions = await prisma.inventoryTransaction.findMany({
    where: {
      type: { in: OUTBOUND_TRANSACTION_TYPES },
    },
    select: {
      id: true,
      quantity: true,
      note: true,
      createdAt: true,
      outboundDate: true,
      product: { select: { sku: true, name: true } },
      sourceLocation: { select: { name: true } },
    },
    orderBy: [{ createdAt: "desc" }],
    take: 20,
  });

  return transactions.map((transaction) => ({
    id: transaction.id,
    sku: transaction.product.sku,
    product: transaction.product.name,
    source: transaction.sourceLocation?.name ?? "Kho Lẻ",
    quantity: transaction.quantity,
    note: transaction.note,
    outboundDate: transaction.outboundDate?.toISOString().slice(0, 10) ?? null,
    createdAt: transaction.createdAt.toISOString(),
  }));
}

export async function getSupplierExportRows() {
  const suppliers = await getSuppliers();

  return suppliers.map((supplier) => ({
    supplier_name: supplier.name,
    contact_name: supplier.contactName ?? "",
    email: supplier.email ?? "",
    phone: supplier.phone ?? "",
    address: supplier.address ?? "",
    payment_terms: supplier.paymentTerms ?? "",
    delivery_method: supplier.deliveryMethod ?? "",
    past_issues: supplier.pastIssues ?? "",
    status: supplier.isActive ? "ACTIVE" : "INACTIVE",
  }));
}

export async function getStockExportRows() {
  const products = await getProductInventoryRows();

  return products.map((product) => ({
    sku: product.sku,
    product_name: product.name,
    supplier_name: product.supplierName,
    kho_tong: product.khoTongQty,
    kho_le: product.khoLeQty,
    total_stock: product.totalQty,
    lead_time_days: product.leadTimeDays,
    status: product.status,
  }));
}

export async function getOrderExportRows() {
  const transactions = await prisma.inventoryTransaction.findMany({
    select: {
      createdAt: true,
      outboundDate: true,
      type: true,
      quantity: true,
      referenceNo: true,
      note: true,
      product: { select: { sku: true, name: true, supplier: { select: { name: true } } } },
      sourceLocation: { select: { name: true } },
      destinationLocation: { select: { name: true } },
    },
    orderBy: [{ createdAt: "desc" }],
  });

  return transactions.map((transaction) => ({
    created_at: transaction.createdAt.toISOString(),
    outbound_date: transaction.outboundDate?.toISOString().slice(0, 10) ?? "",
    type: transaction.type,
    sku: transaction.product.sku,
    product_name: transaction.product.name,
    supplier_name: transaction.product.supplier.name,
    quantity: transaction.quantity,
    source_location: transaction.sourceLocation?.name ?? "",
    destination_location: transaction.destinationLocation?.name ?? "",
    reference_no: transaction.referenceNo ?? "",
    note: transaction.note ?? "",
  }));
}

export async function getInventoryExportRows() {
  const { watchRows } = await getDashboardData();

  return watchRows.map((row) => ({
    sku: row.sku,
    product_name: row.name,
    supplier_name: row.supplierName,
    kho_tong: row.khoTongQty,
    kho_le: row.khoLeQty,
    total_stock: row.totalQty,
    outbound_7d: row.outbound7d,
    outbound_30d: row.outbound30d,
    lead_time_days: row.leadTimeDays,
    risk_level: row.riskLevel.toUpperCase(),
    kho_tong_name: getLocationName("KHO_TONG"),
    kho_le_name: getLocationName("KHO_LE"),
  }));
}

export async function getSupplierOptions() {
  return prisma.supplier.findMany({
    select: { id: true, name: true },
    orderBy: [{ isActive: "desc" }, { name: "asc" }],
  });
}
