BEGIN;

ALTER TABLE catalog.product_media ADD COLUMN IF NOT EXISTS original_filename text;
ALTER TABLE catalog.product_media ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE catalog.product_media ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE UNIQUE INDEX IF NOT EXISTS product_media_id_store_unique ON catalog.product_media (id, store_id);
CREATE INDEX IF NOT EXISTS product_media_product_position ON catalog.product_media (store_id, product_id, position, id);

DROP TRIGGER IF EXISTS product_media_updated_at ON catalog.product_media;
CREATE TRIGGER product_media_updated_at BEFORE UPDATE ON catalog.product_media
FOR EACH ROW EXECUTE FUNCTION core.set_updated_at();

CREATE TABLE IF NOT EXISTS catalog.product_media_renditions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL,
  media_id uuid NOT NULL,
  rendition text NOT NULL CHECK (rendition IN ('original', 'thumbnail', 'full')),
  storage_provider text NOT NULL DEFAULT 's3' CHECK (storage_provider = 's3'),
  bucket text NOT NULL,
  object_key text NOT NULL,
  mime_type text NOT NULL,
  width integer NOT NULL CHECK (width > 0),
  height integer NOT NULL CHECK (height > 0),
  byte_size bigint NOT NULL CHECK (byte_size > 0),
  checksum_sha256 char(64) NOT NULL CHECK (checksum_sha256 ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (media_id, store_id) REFERENCES catalog.product_media(id, store_id) ON DELETE CASCADE,
  UNIQUE (media_id, rendition),
  UNIQUE (bucket, object_key)
);
CREATE INDEX IF NOT EXISTS product_media_renditions_store_media ON catalog.product_media_renditions (store_id, media_id);

INSERT INTO core.schema_migrations(version, name)
VALUES ('002', 'S3 product image renditions')
ON CONFLICT (version) DO NOTHING;

COMMIT;
