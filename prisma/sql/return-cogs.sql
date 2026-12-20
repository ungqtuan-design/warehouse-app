ALTER TABLE "InventoryTransaction"
 ADD COLUMN "inboundType" text,
 ADD COLUMN "originalSaleDate" date,
 ADD COLUMN "receiptKey" text,
 ADD CONSTRAINT receipt_kind CHECK (
   ("inboundType" IS NULL AND "originalSaleDate" IS NULL AND "receiptKey" IS NULL)
   OR ("inboundType" IS NOT NULL AND type='MANUFACTURER_IN' AND "receiptKey" IS NOT NULL AND
     (("inboundType"='supplier' AND "originalSaleDate" IS NULL)
     OR ("inboundType" IN ('hoan','tra') AND "originalSaleDate" IS NOT NULL)))
 );
CREATE UNIQUE INDEX "InventoryTransaction_receiptKey_key" ON "InventoryTransaction" ("receiptKey");
CREATE INDEX "InventoryTransaction_productId_originalSaleDate_idx" ON "InventoryTransaction" ("productId","originalSaleDate");
CREATE TABLE "ReturnEdit" (
 id text PRIMARY KEY, "transactionId" text NOT NULL REFERENCES "InventoryTransaction"(id),
 "userId" text NOT NULL REFERENCES "User"(id), "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "oldDate" date NOT NULL, "newDate" date NOT NULL, "oldKind" text NOT NULL, "newKind" text NOT NULL, reason text NOT NULL
);