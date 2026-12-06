-- Nullable diagnostics preserve historical rows without fabricating SMTP evidence.
ALTER TABLE "SendRecord" ADD COLUMN "deliveryChannel" TEXT,
ADD COLUMN "smtpCode" TEXT,
ADD COLUMN "smtpResponseCode" INTEGER,
ADD COLUMN "smtpPhase" TEXT,
ADD COLUMN "smtpResponse" TEXT,
ADD COLUMN "smtpMessageId" TEXT;
