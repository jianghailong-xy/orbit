-- Lock-safe nullable locale columns for server 'system' language resolution
-- (docs/design/language-switching.md): ClientVersion, DeviceToken, and EmailOutbox.
ALTER TABLE "client_version" ADD COLUMN "locale" TEXT;
ALTER TABLE "device_token" ADD COLUMN "locale" TEXT;
ALTER TABLE "email_outbox" ADD COLUMN "locale" TEXT;
