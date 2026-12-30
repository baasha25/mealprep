-- AlterTable
ALTER TABLE "BusinessSettings" ADD COLUMN     "firstOrderDiscountBps" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "planDiscountBps" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "firstOrderDiscountCents" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Plan" ADD COLUMN     "listPerMealPriceCents" INTEGER;

-- AlterTable
ALTER TABLE "Subscription" ADD COLUMN     "firstOrderDiscountCents" INTEGER NOT NULL DEFAULT 0;
