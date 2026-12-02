import knex from "knex";
import config from "../../../knexfile";

const environment = process.env.NODE_ENV ?? "development";

const settings = config[environment];
if (!settings) {
  throw new Error(`No database configuration for NODE_ENV="${environment}".`);
}

// The integration tests empty tables, so they may only touch a dedicated test database.
if (environment === "test") {
  const testDb = process.env.TEST_DB_NAME;
  if (!testDb || testDb === process.env.DB_NAME) {
    throw new Error("Set TEST_DB_NAME to a separate database (not DB_NAME) before running the integration tests.");
  }
}

export const db = knex(settings);
