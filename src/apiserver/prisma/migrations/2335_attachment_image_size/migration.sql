-- 2335: an image attachment's size in pixels, read from its header when it is uploaded
-- (files/image-size.ts uprightImageSizeOf), so a client can reserve the picture's space before its
-- bytes arrive. Both NULL on every row from before this migration (no backfill, owner decision
-- 2026-12-21), on a file that is no image, and on an image whose header does not state its size.
-- Additive and nullable: no rewrite of the table, no default to fill.
ALTER TABLE "attachment" ADD COLUMN "width" INTEGER;
ALTER TABLE "attachment" ADD COLUMN "height" INTEGER;
