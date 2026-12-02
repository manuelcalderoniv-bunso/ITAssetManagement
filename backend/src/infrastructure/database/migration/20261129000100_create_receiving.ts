import type { Knex } from "knex";

/**
 * Receiving Management: receiving reports (RR), their items, one row per physical
 * piece (units), saved signatures per user, and the signatures placed on each RR.
 * Safe to run again (IF NOT EXISTS).
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE IF NOT EXISTS receiving_reports (
      id             SERIAL PRIMARY KEY,
      rr_no          VARCHAR(30),
      supplier       VARCHAR(160) NOT NULL,
      company        VARCHAR(160),
      pr_id          INTEGER REFERENCES purchase_requests(id),
      date_received  DATE NOT NULL DEFAULT CURRENT_DATE,
      received_by    VARCHAR(160) NOT NULL,
      status         VARCHAR(14) NOT NULL DEFAULT 'Pending'
                     CHECK (status IN ('Pending', 'Under Review', 'Returned', 'Received')),
      remarks        TEXT,
      return_reason  TEXT,
      created_by     VARCHAR(255),
      updated_by     VARCHAR(255),
      created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
  await knex.raw("CREATE UNIQUE INDEX IF NOT EXISTS ux_receiving_reports_no ON receiving_reports (rr_no)");
  await knex.raw("CREATE INDEX IF NOT EXISTS idx_receiving_reports_status ON receiving_reports (status)");

  await knex.raw(`
    CREATE TABLE IF NOT EXISTS receiving_items (
      id            SERIAL PRIMARY KEY,
      rr_id         INTEGER NOT NULL REFERENCES receiving_reports(id) ON DELETE CASCADE,
      description   VARCHAR(255) NOT NULL,
      asset_type    VARCHAR(60) NOT NULL,
      category      VARCHAR(60),
      manufacturer  VARCHAR(120),
      model         VARCHAR(120),
      qty           INTEGER NOT NULL CHECK (qty BETWEEN 1 AND 1000),
      unit_price    NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (unit_price >= 0),
      tracked       BOOLEAN NOT NULL DEFAULT TRUE,
      department    VARCHAR(120),
      serial_required BOOLEAN NOT NULL DEFAULT TRUE
    )`);
  // For databases that already have the earlier version of this table.
  await knex.raw("ALTER TABLE receiving_items ADD COLUMN IF NOT EXISTS department VARCHAR(120)");
  await knex.raw("ALTER TABLE receiving_items ADD COLUMN IF NOT EXISTS serial_required BOOLEAN NOT NULL DEFAULT TRUE");

  await knex.raw(`
    CREATE TABLE IF NOT EXISTS receiving_units (
      id            SERIAL PRIMARY KEY,
      item_id       INTEGER NOT NULL REFERENCES receiving_items(id) ON DELETE CASCADE,
      serial_number VARCHAR(120),
      asset_tag     VARCHAR(50),
      asset_id      INTEGER REFERENCES assets(id)
    )`);

  await knex.raw(`
    CREATE TABLE IF NOT EXISTS user_signatures (
      user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      image      TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);

  await knex.raw(`
    CREATE TABLE IF NOT EXISTS receiving_signatures (
      id           SERIAL PRIMARY KEY,
      rr_id        INTEGER NOT NULL REFERENCES receiving_reports(id) ON DELETE CASCADE,
      signer_role  VARCHAR(20) NOT NULL CHECK (signer_role IN ('Received by', 'Checked by', 'Approved by')),
      signer_name  VARCHAR(160) NOT NULL,
      signer_email VARCHAR(255) NOT NULL,
      image        TEXT NOT NULL,
      signed_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (rr_id, signer_role)
    )`);

  await knex.raw(`
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'itasset_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON receiving_reports, receiving_items, receiving_units,
          user_signatures, receiving_signatures TO itasset_user;
        GRANT USAGE, SELECT ON SEQUENCE receiving_reports_id_seq, receiving_items_id_seq,
          receiving_units_id_seq, receiving_signatures_id_seq TO itasset_user;
      END IF;
    END $$`);
}

export async function down(knex: Knex): Promise<void> {
  const r = await knex.raw("SELECT count(*)::int AS n FROM receiving_reports");
  if (r.rows[0].n > 0) {
    throw new Error("Cannot roll back: receiving reports exist. Export or remove them first.");
  }
  for (const t of ["receiving_signatures", "user_signatures", "receiving_units", "receiving_items", "receiving_reports"]) {
    await knex.raw(`DROP TABLE IF EXISTS ${t}`);
  }
}
