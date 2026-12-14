-- AlterTable
ALTER TABLE "BusinessSettings" ADD COLUMN     "giftCardsOnline" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "GiftCard" ADD COLUMN     "message" TEXT,
ADD COLUMN     "purchaserEmail" TEXT,
ADD COLUMN     "purchaserName" TEXT,
ADD COLUMN     "recipientName" TEXT,
ADD COLUMN     "refundedCents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "source" TEXT NOT NULL DEFAULT 'issued',
ADD COLUMN     "stripeCheckoutSessionId" TEXT,
ADD COLUMN     "stripePaymentIntentId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "GiftCard_stripeCheckoutSessionId_key" ON "GiftCard"("stripeCheckoutSessionId");

-- CreateIndex
CREATE INDEX "GiftCard_stripePaymentIntentId_idx" ON "GiftCard"("stripePaymentIntentId");

