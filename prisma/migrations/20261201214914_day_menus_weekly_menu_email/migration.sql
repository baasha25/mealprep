-- AlterTable
ALTER TABLE "BusinessSettings" ADD COLUMN     "newMenuDay" TEXT NOT NULL DEFAULT 'Tue',
ADD COLUMN     "notifyNewMenu" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Meal" ADD COLUMN     "deliveryDays" TEXT[] DEFAULT ARRAY[]::TEXT[];

