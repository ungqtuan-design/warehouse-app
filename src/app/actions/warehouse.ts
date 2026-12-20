"use server";

import { LocationCode, Prisma } from "@prisma/client";
import { UserRole } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { FormActionState } from "@/lib/action-state";
import { requireAdmin, requireUser } from "@/lib/auth";
import { hashPassword } from "@/lib/password";
import { parseOutboundDate } from "@/lib/outbound-date";
import { prisma } from "@/lib/prisma";
import {
  OUTBOUND_TRANSACTION_TYPES,
  searchProductRows,
  searchSuppliers,
  type ProductSearchParams,
  type SupplierSearchParams,
} from "@/lib/warehouse-data";

const supplierSchema = z.object({
  name: z.string().trim().min(1),
  contactName: z.string().trim().optional(),
  phone: z.string().trim().optional(),
  email: z.string().trim().email().optional().or(z.literal("")),
  address: z.string().trim().optional(),
  paymentTerms: z.string().trim().optional(),
  deliveryMethod: z.string().trim().optional(),
  pastIssues: z.string().trim().optional(),
  isActive: z.boolean(),
});

const productSchema = z.object({
  name: z.string().trim().min(1),
  sku: z.string().trim().min(1),
  supplierId: z.string().trim().min(1),
  costPrice: z.coerce.number().min(0),
  leadTimeDays: z.coerce.number().int().min(0).max(365),
  isActive: z.boolean(),
});

const updateProductSchema = productSchema.extend({
  productId: z.string().trim().min(1),
});

const userSchema = z.object({
  username: z.string().trim().min(3),
  password: z.string(),
  role: z.nativeEnum(UserRole),
});

const resetPasswordSchema = z.object({
  userId: z.string().trim().min(1),
  password: z.string(),
});

const updateSupplierSchema = supplierSchema.extend({
  supplierId: z.string().trim().min(1),
});

const inboundLineSchema = z.object({
  kind: z.enum(["supplier","hoan","tra"]),
  day: z.string(),
  productId: z.string().trim().min(1),
  quantity: z.coerce.number().int().min(1),
  note: z.string().trim().optional(),
});

const inboundBatchSchema = z.object({
  key: z.string().uuid(),
  lines: z.array(inboundLineSchema).min(1),
});

const outboundLineSchema = z.object({
  productId: z.string().trim().min(1),
  quantity: z.coerce.number().int().min(1),
  warehouse: z.enum([LocationCode.KHO_TONG, LocationCode.KHO_LE]),
  note: z.string().trim().optional(),
});

const outboundBatchSchema = z.object({
  lines: z.array(outboundLineSchema).min(1),
});

const outboundNoteSchema = z.object({
  transactionId: z.string().trim().min(1).max(191),
  // Limit the raw payload as well as the stored note (including whitespace).
  note: z.string().max(500).trim().transform((note) => note || null),
}).strict();

type ProductUpdateInlineState = {
  status: "idle" | "success" | "error";
  message: string;
};

type BasketSubmitState = FormActionState;

function toOptionalValue(value: string | undefined) {
  if (!value) {
    return null;
  }

  return value;
}

export async function createSupplierAction(
  _previousState: FormActionState,
  formData: FormData,
): Promise<FormActionState> {
  await requireUser();

  try {
    const parsed = supplierSchema.parse({
      name: String(formData.get("name") ?? ""),
      contactName: String(formData.get("contactName") ?? ""),
      phone: String(formData.get("phone") ?? ""),
      email: String(formData.get("email") ?? ""),
      address: String(formData.get("address") ?? ""),
      paymentTerms: String(formData.get("paymentTerms") ?? ""),
      deliveryMethod: String(formData.get("deliveryMethod") ?? ""),
      pastIssues: String(formData.get("pastIssues") ?? ""),
      isActive: formData.get("isActive") === "on",
    });

    await prisma.supplier.create({
      data: {
        name: parsed.name,
        contactName: toOptionalValue(parsed.contactName),
        phone: toOptionalValue(parsed.phone),
        email: toOptionalValue(parsed.email),
        address: toOptionalValue(parsed.address),
        paymentTerms: toOptionalValue(parsed.paymentTerms),
        deliveryMethod: toOptionalValue(parsed.deliveryMethod),
        pastIssues: toOptionalValue(parsed.pastIssues),
        isActive: parsed.isActive,
      },
    });
  } catch {
    return {
      status: "error",
      message: "supplier-create-failed",
    };
  }

  revalidatePath("/suppliers");

  return {
    status: "success",
    message: "supplier-created",
  };
}

export async function createProductAction(
  _previousState: FormActionState,
  formData: FormData,
): Promise<FormActionState> {
  await requireUser();

  try {
    const parsed = productSchema.parse({
      name: String(formData.get("name") ?? ""),
      sku: String(formData.get("sku") ?? ""),
      supplierId: String(formData.get("supplierId") ?? ""),
      costPrice: formData.get("costPrice") ?? "0",
      leadTimeDays: formData.get("leadTimeDays") ?? "0",
      isActive: formData.get("isActive") === "on",
    });

    await prisma.product.create({
      select: { id: true },
      data: {
        sku: parsed.sku,
        name: parsed.name,
        supplierId: parsed.supplierId,
        costPrice: parsed.costPrice,
        leadTimeDays: parsed.leadTimeDays,
        status: parsed.isActive ? "ACTIVE" : "INACTIVE",
      },
    });
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002" &&
      (error.meta?.target as string[] | undefined)?.includes("sku")
    ) {
      return {
        status: "error",
        message: "product-sku-taken",
      };
    }

    return {
      status: "error",
      message: "product-create-failed",
    };
  }

  revalidatePath("/products");

  return {
    status: "success",
    message: "product-created",
  };
}

export async function searchProductsAction(params: ProductSearchParams) {
  await requireUser();

  return searchProductRows(params);
}

export async function searchSuppliersAction(params: SupplierSearchParams) {
  await requireUser();

  return searchSuppliers(params);
}

export async function updateProductInlineAction(
  _previousState: ProductUpdateInlineState,
  formData: FormData,
): Promise<ProductUpdateInlineState> {
  await requireUser();

  try {
    const parsed = updateProductSchema.parse({
      productId: String(formData.get("productId") ?? ""),
      name: String(formData.get("name") ?? ""),
      sku: String(formData.get("sku") ?? ""),
      supplierId: String(formData.get("supplierId") ?? ""),
      costPrice: formData.get("costPrice") ?? "0",
      leadTimeDays: formData.get("leadTimeDays") ?? "0",
      isActive: formData.get("isActive") === "on",
    });

    await prisma.product.update({
      select: { id: true },
      where: {
        id: parsed.productId,
      },
      data: {
        name: parsed.name,
        sku: parsed.sku,
        supplierId: parsed.supplierId,
        costPrice: parsed.costPrice,
        leadTimeDays: parsed.leadTimeDays,
        status: parsed.isActive ? "ACTIVE" : "INACTIVE",
      },
    });
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002" &&
      (error.meta?.target as string[] | undefined)?.includes("sku")
    ) {
      return {
        status: "error" as const,
        message: "product-sku-taken",
      };
    }

    return {
      status: "error" as const,
      message: "Unable to update product.",
    };
  }

  revalidatePath("/products");

  return {
    status: "success" as const,
    message: "Product updated successfully.",
  };
}

export async function createUserAction(
  _previousState: FormActionState,
  formData: FormData,
): Promise<FormActionState> {
  await requireAdmin();

  let parsed: z.infer<typeof userSchema>;

  try {
    parsed = userSchema.parse({
      username: String(formData.get("username") ?? "").toLowerCase(),
      password: String(formData.get("password") ?? ""),
      role: formData.get("role") === UserRole.ADMIN ? UserRole.ADMIN : UserRole.OPERATION,
    });
  } catch {
    return {
      status: "error",
      message: "user-create-failed",
    };
  }

  const existingUser = await prisma.user.findUnique({
    where: {
      username: parsed.username,
    },
    select: {
      id: true,
    },
  });

  if (existingUser) {
    return {
      status: "error",
      message: "username-taken",
    };
  }

  try {
    await prisma.user.create({
      data: {
        username: parsed.username,
        passwordHash: hashPassword(parsed.password),
        role: parsed.role,
      },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return {
        status: "error",
        message: "username-taken",
      };
    }

    return {
      status: "error",
      message: "user-create-failed",
    };
  }

  revalidatePath("/manage-users");

  return {
    status: "success",
    message: "user-created",
  };
}

export async function updateSupplierAction(
  _previousState: FormActionState,
  formData: FormData,
): Promise<FormActionState> {
  await requireUser();

  try {
    const parsed = updateSupplierSchema.parse({
      supplierId: String(formData.get("supplierId") ?? ""),
      name: String(formData.get("name") ?? ""),
      contactName: String(formData.get("contactName") ?? ""),
      phone: String(formData.get("phone") ?? ""),
      email: String(formData.get("email") ?? ""),
      address: String(formData.get("address") ?? ""),
      paymentTerms: String(formData.get("paymentTerms") ?? ""),
      deliveryMethod: String(formData.get("deliveryMethod") ?? ""),
      pastIssues: String(formData.get("pastIssues") ?? ""),
      isActive: formData.get("isActive") === "on",
    });

    await prisma.supplier.update({
      where: {
        id: parsed.supplierId,
      },
      data: {
        name: parsed.name,
        contactName: toOptionalValue(parsed.contactName),
        phone: toOptionalValue(parsed.phone),
        email: toOptionalValue(parsed.email),
        address: toOptionalValue(parsed.address),
        paymentTerms: toOptionalValue(parsed.paymentTerms),
        deliveryMethod: toOptionalValue(parsed.deliveryMethod),
        pastIssues: toOptionalValue(parsed.pastIssues),
        isActive: parsed.isActive,
      },
    });
  } catch {
    return {
      status: "error",
      message: "supplier-update-failed",
    };
  }

  revalidatePath("/suppliers");

  return {
    status: "success",
    message: "supplier-updated",
  };
}

class ReceiptError extends Error {}

async function capacity(tx: Prisma.TransactionClient, productId: string, date: Date, exclude?: string) {
  const start = new Date(date.getTime() - 7 * 3600000);
  const sold = await tx.inventoryTransaction.aggregate({
    where: { productId, type: "CUSTOMER_OUT", sourceLocation: { code: "KHO_LE" }, destinationLocationId: null,
      OR: [{ outboundDate: date }, { outboundDate: null, createdAt: { gte: start, lt: new Date(+start + 86400000) } }] },
    _sum: { quantity: true },
  });
  const returned = await tx.inventoryTransaction.groupBy({
    by: ["inboundType"], where: { productId, originalSaleDate: date, ...(exclude ? { id: { not: exclude } } : {}) },
    _sum: { quantity: true },
  });
  const gross = sold._sum.quantity ?? 0;
  const hoan = returned.find(r => r.inboundType === "hoan")?._sum.quantity ?? 0;
  const tra = returned.find(r => r.inboundType === "tra")?._sum.quantity ?? 0;
  const legacy = await tx.inventoryTransaction.count({where: {type:"MANUFACTURER_IN", inboundType:null, createdAt:{gte:start}}});
  return { gross, hoan, tra, available: gross - hoan - tra, legacy: legacy > 0 };
}

export async function lookupReturns(productId: string, day: string) {
  await requireUser();
  const date = parseOutboundDate(day);
  if (!date || typeof productId !== "string" || !productId) return null;
  return capacity(prisma, productId, date);
}

// Serialize all receipt and correction checks for a SKU. Under READ COMMITTED
// the next query sees the previous holder's committed receipt.
async function lockProduct(tx: Prisma.TransactionClient, id: string) {
  const [product] = await tx.$queryRaw<{sku:string}[]>(Prisma.sql`SELECT sku FROM "Product" WHERE id=${id} FOR UPDATE`);
  if (!product) throw new ReceiptError("Không tìm thấy sản phẩm.");
  return product.sku;
}

async function checkLimit(tx: Prisma.TransactionClient, id: string, sku: string, date: Date, qty: number, exclude?: string) {
  const result = await capacity(tx, id, date, exclude);
  if (qty > result.available) throw new ReceiptError(
    sku + " ngày " + date.toISOString().slice(0,10) + " đã xuất " + result.gross +
    ", đã hoàn/trả " + (result.hoan+result.tra) + ", còn được nhập " + result.available + ".");
}

export async function correctReturn(_: FormActionState, form: FormData): Promise<FormActionState> {
  const admin = await requireAdmin();
  const date = parseOutboundDate(form.get("day"));
  const kind = form.get("kind");
  const reason = String(form.get("reason") ?? "").trim();
  if (!date || (kind !== "hoan" && kind !== "tra") || !reason)
    return {status:"error", message:"Kiểm tra loại, ngày xuất và lý do sửa."};
  try {
    await prisma.$transaction(async tx => {
      const id = String(form.get("id"));
      const row = await tx.inventoryTransaction.findUnique({where:{id}});
      if (!row?.originalSaleDate || row.type !== "MANUFACTURER_IN" || !row.inboundType)
        throw new ReceiptError("Chỉ được sửa phiếu hoàn/trả mới.");
      const sku = await lockProduct(tx,row.productId);
      if(row.inboundType !== form.get("previousKind") || row.originalSaleDate.toISOString().slice(0,10) !== form.get("previousDay"))
        throw new ReceiptError("Phiếu đã thay đổi. Vui lòng tải lại.");
      await checkLimit(tx,row.productId,sku,date,row.quantity,id);
      const changed = await tx.inventoryTransaction.updateMany({
        where:{id, inboundType:String(form.get("previousKind")), originalSaleDate:parseOutboundDate(form.get("previousDay"))},
        data:{inboundType:kind,originalSaleDate:date}
      });
      if (!changed.count) throw new ReceiptError("Phiếu đã thay đổi. Vui lòng tải lại.");
      await tx.returnEdit.create({data:{transactionId:id,userId:admin.id,reason,
        oldDate:row.originalSaleDate,newDate:date,oldKind:row.inboundType,newKind:kind}});
    });
  } catch (err) {
    return {status:"error",message:err instanceof ReceiptError ? err.message : "Không thể lưu thay đổi."};
  }
  revalidatePath("/inbound");
  revalidatePath("/warehouse-accounting");
  return {status:"success",message:"Đã cập nhật đối soát."};
}

export async function createInboundBatchAction(
  _previousState: FormActionState,
  formData: FormData,
): Promise<FormActionState> {
  const user = await requireUser();

  let rawLines: unknown = [];

  try {
    rawLines = JSON.parse(String(formData.get("linesJson") ?? "[]"));
  } catch {
    return {
      status: "error",
      message: "invalid-lines",
    };
  }

  let parsed: z.infer<typeof inboundBatchSchema>;

  try {
    parsed = inboundBatchSchema.parse({
      key: formData.get("batchKey"),
      lines: rawLines,
    });
  } catch {
    return {
      status: "error",
      message: "invalid-lines",
    };
  }

  const khoTong = await prisma.location.findUnique({
    where: {
      code: LocationCode.KHO_TONG,
    },
    select: {
      id: true,
    },
  });

  if (!khoTong) {
    return {
      status: "error",
      message: "missing-kho-tong",
    };
  }

  try {
    await prisma.$transaction(async (tx) => {
      const skus = new Map<string,string>();
      for (const id of [...new Set(parsed.lines.map(line=>line.productId))].sort())
        skus.set(id,await lockProduct(tx,id));
      for (const [index,line] of parsed.lines.entries()) {
        const originalSaleDate = parseOutboundDate(line.day);
        if (line.kind === "supplier" ? line.day !== "" : !originalSaleDate)
          throw new ReceiptError("Ngày xuất gốc không hợp lệ.");
        if (originalSaleDate) await checkLimit(tx,line.productId,skus.get(line.productId)!,originalSaleDate,line.quantity);
        const note = toOptionalValue(line.note);

        await tx.inventoryTransaction.create({
          data: {
            type: "MANUFACTURER_IN", inboundType:line.kind, originalSaleDate, receiptKey:parsed.key+"-"+index,
            productId: line.productId,
            quantity: line.quantity,
            note,
            destinationLocationId: khoTong.id,
            createdById: user.id,
          },
        });

        await tx.inventoryBalance.upsert({
          where: {
            productId_locationId: {
              productId: line.productId,
              locationId: khoTong.id,
            },
          },
          update: {
            quantity: {
              increment: line.quantity,
            },
          },
          create: {
            productId: line.productId,
            locationId: khoTong.id,
            quantity: line.quantity,
          },
        });
      }
    }, {timeout:30000});
  } catch (err) {
    return {
      status: "error",
      message: err instanceof ReceiptError ? err.message : "Không thể nhập. Kiểm tra phiếu trùng và tải lại lịch sử.",
    };
  }

  revalidatePath("/inbound");
  revalidatePath("/warehouse-accounting");
  revalidatePath("/inventory");
  revalidatePath("/");

  return {
    status: "success",
    message: "inbound-created",
  };
}

export async function submitBasketAction(
  _previousState: BasketSubmitState,
  formData: FormData,
): Promise<BasketSubmitState> {
  const user = await requireUser();

  let rawLines: unknown = [];

  try {
    rawLines = JSON.parse(String(formData.get("linesJson") ?? "[]"));
  } catch {
    return {
      status: "error",
      message: "Invalid basket payload.",
    };
  }

  // Missing/duplicate dates (including an old open tab) must not silently become today.
  const outboundDate = formData.getAll("outboundDate").length === 1
    ? parseOutboundDate(formData.get("outboundDate")) : null;
  if (!outboundDate) return { status: "error", message: "outbound-date-invalid" };

  let parsed: z.infer<typeof outboundBatchSchema>;

  try {
    parsed = outboundBatchSchema.parse({
      lines: rawLines,
    });
  } catch {
    return {
      status: "error",
      message: "Please complete basket information.",
    };
  }

  const locations = await prisma.location.findMany({
    where: {
      code: {
        in: [LocationCode.KHO_TONG, LocationCode.KHO_LE],
      },
    },
    select: {
      id: true,
      code: true,
    },
  });

  const locationMap = new Map(locations.map((location) => [location.code, location.id]));

  if (!locationMap.has(LocationCode.KHO_TONG) || !locationMap.has(LocationCode.KHO_LE)) {
    return {
      status: "error",
      message: "Warehouse locations are not initialized.",
    };
  }

  try {
    await prisma.$transaction(async (tx) => {
      for (const line of parsed.lines) {
        const locationId = locationMap.get(line.warehouse);
        const khoLeLocationId = locationMap.get(LocationCode.KHO_LE);

        if (!locationId || !khoLeLocationId) {
          throw new Error("missing-location");
        }

        const balance = await tx.inventoryBalance.findUnique({
          where: {
            productId_locationId: {
              productId: line.productId,
              locationId,
            },
          },
          select: {
            quantity: true,
          },
        });

        if (!balance || balance.quantity < line.quantity) {
          throw new Error("insufficient-stock");
        }

        await tx.inventoryBalance.update({
          where: {
            productId_locationId: {
              productId: line.productId,
              locationId,
            },
          },
          data: {
            quantity: {
              decrement: line.quantity,
            },
          },
        });

        await tx.inventoryTransaction.create({
          data: {
            type: line.warehouse === LocationCode.KHO_TONG ? "TRANSFER" : "CUSTOMER_OUT",
            outboundDate,
            productId: line.productId,
            quantity: line.quantity,
            note: toOptionalValue(line.note),
            sourceLocationId: locationId,
            ...(line.warehouse === LocationCode.KHO_TONG ? { destinationLocationId: khoLeLocationId } : {}),
            createdById: user.id,
          },
        });

        if (line.warehouse === LocationCode.KHO_TONG) {
          await tx.inventoryBalance.upsert({
            where: {
              productId_locationId: {
                productId: line.productId,
                locationId: khoLeLocationId,
              },
            },
            update: {
              quantity: {
                increment: line.quantity,
              },
            },
            create: {
              productId: line.productId,
              locationId: khoLeLocationId,
              quantity: line.quantity,
            },
          });
        }
      }
    });
  } catch (error) {
    if (error instanceof Error && error.message === "insufficient-stock") {
      return {
        status: "error",
        message: "One or more basket items exceed available stock.",
      };
    }

    return {
      status: "error",
      message: "Unable to submit basket.",
    };
  }

  revalidatePath("/basket");
  revalidatePath("/warehouse-accounting");
  revalidatePath("/inventory");
  revalidatePath("/products");
  revalidatePath("/");

  return {
    status: "success",
    message: "Basket submitted successfully.",
  };
}

export async function updateOutboundNoteAction(input: {
  transactionId: string;
  note: string;
}): Promise<FormActionState & { note?: string | null }> {
  await requireUser();

  const parsed = outboundNoteSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: "outbound-note-invalid" };
  }

  try {
    const transaction = await prisma.inventoryTransaction.findFirst({
      where: { id: parsed.data.transactionId, type: { in: OUTBOUND_TRANSACTION_TYPES } },
      select: { id: true },
    });
    if (!transaction) {
      return { status: "error", message: "outbound-note-unavailable" };
    }

    // Repeat the type guard in the write so a concurrent change cannot widen access.
    const result = await prisma.inventoryTransaction.updateMany({
      where: { id: transaction.id, type: { in: OUTBOUND_TRANSACTION_TYPES } },
      data: { note: parsed.data.note },
    });
    if (result.count !== 1) {
      return { status: "error", message: "outbound-note-unavailable" };
    }
  } catch {
    return { status: "error", message: "outbound-note-failed" };
  }

  revalidatePath("/basket");
  return { status: "success", message: "outbound-note-saved", note: parsed.data.note };
}

export async function resetUserPasswordAction(
  _previousState: FormActionState,
  formData: FormData,
): Promise<FormActionState> {
  await requireAdmin();

  try {
    const parsed = resetPasswordSchema.parse({
      userId: String(formData.get("userId") ?? ""),
      password: String(formData.get("password") ?? ""),
    });

    await prisma.user.update({
      where: {
        id: parsed.userId,
      },
      data: {
        passwordHash: hashPassword(parsed.password),
        sessions: {
          deleteMany: {},
        },
      },
    });
  } catch {
    return {
      status: "error",
      message: "password-reset-failed",
    };
  }

  revalidatePath("/manage-users");

  return {
    status: "success",
    message: "password-reset",
  };
}
