-- Nullable diagnostics preserve historical rows without fabricating SMTP evidence.
ALTER TABLE "SendRecord" ADD COLUMN "deliveryChannel" TEXT;
ALTER TABLE "SendRecord" ADD COLUMN "smtpCode" TEXT;
ALTER TABLE "SendRecord" ADD COLUMN "smtpResponseCode" INTEGER;
ALTER TABLE "SendRecord" ADD COLUMN "smtpPhase" TEXT;
ALTER TABLE "SendRecord" ADD COLUMN "smtpResponse" TEXT;
ALTER TABLE "SendRecord" ADD COLUMN "smtpMessageId" TEXT;
