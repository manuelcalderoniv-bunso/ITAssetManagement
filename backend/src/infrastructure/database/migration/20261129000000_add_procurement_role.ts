import type { Knex } from "knex";

/**
 * Adds the "Procurement" role to the users.role CHECK constraint.
 * Existing roles are kept exactly as they are. Safe to run again.
 */
const EXISTING_ROLES = ["Super Admin", "IT Manager", "IT Administrator", "IT Support", "Viewer"];
const ALL_ROLES = [...EXISTING_ROLES, "Procurement"];

const asSqlList = (roles: string[]): string => roles.map((r) => `'${r}'`).join(", ");

async function replaceRoleCheck(knex: Knex, roles: string[]): Promise<void> {
  await knex.raw("ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check");
  await knex.raw(`ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN (${asSqlList(roles)}))`);
}

export async function up(knex: Knex): Promise<void> {
  await replaceRoleCheck(knex, ALL_ROLES);
}

export async function down(knex: Knex): Promise<void> {
  const result = await knex.raw("SELECT count(*)::int AS n FROM users WHERE role = 'Procurement'");
  if (result.rows[0].n > 0) {
    throw new Error("Cannot roll back: users with the Procurement role exist. Reassign them first.");
  }
  await replaceRoleCheck(knex, EXISTING_ROLES);
}
