-- Request for Quotation tables. Run in pgAdmin (Query Tool on IT_Asset_Management).

-- Safe to run again. Use this ONLY if the Knex migration is not used on this database.

-- Needs the table purchase_requests to exist.

BEGIN;

CREATE TABLE IF NOT EXISTS rfqs (
      id               SERIAL PRIMARY KEY,
      rfq_no           VARCHAR(30),
      pr_id            INTEGER REFERENCES purchase_requests(id),
      title            VARCHAR(255) NOT NULL,
      details          TEXT,
      qty              INTEGER NOT NULL DEFAULT 1 CHECK (qty > 0),
      reply_by         DATE,
      status           VARCHAR(12) NOT NULL DEFAULT 'Draft'
                       CHECK (status IN ('Draft', 'Sent', 'Awarded', 'Cancelled')),
      awarded_quote_id INTEGER,
      cancel_reason    TEXT,
      created_by       VARCHAR(255),
      updated_by       VARCHAR(255),
      created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

CREATE UNIQUE INDEX IF NOT EXISTS ux_rfqs_no ON rfqs (rfq_no);

CREATE INDEX IF NOT EXISTS idx_rfqs_status ON rfqs (status);

CREATE TABLE IF NOT EXISTS rfq_quotes (
      id            SERIAL PRIMARY KEY,
      rfq_id        INTEGER NOT NULL REFERENCES rfqs(id) ON DELETE CASCADE,
      vendor        VARCHAR(160) NOT NULL,
      contact       VARCHAR(160),
      unit_price    NUMERIC(14,2) CHECK (unit_price IS NULL OR unit_price >= 0),
      delivery_days INTEGER CHECK (delivery_days IS NULL OR delivery_days >= 0),
      valid_until   DATE,
      notes         TEXT,
      replied_at    DATE,
      created_by    VARCHAR(255),
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (rfq_id, vendor)
    );

DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'itasset_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON rfqs, rfq_quotes TO itasset_user;
        GRANT USAGE, SELECT ON SEQUENCE rfqs_id_seq, rfq_quotes_id_seq TO itasset_user;
      END IF;
    END $$;

COMMIT;
