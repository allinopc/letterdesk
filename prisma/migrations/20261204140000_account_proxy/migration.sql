-- Optional per-account SMTP proxy; existing accounts retain direct connections.
ALTER TABLE "Account" ADD COLUMN "proxyConfig" TEXT;
