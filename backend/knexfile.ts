import type { Knex } from "knex";
import dotenv from "dotenv";

dotenv.config();

const migrations = {
  directory: "./src/infrastructure/database/migration",
  extension: "ts",
};

const appDatabase: Knex.Config = {
  client: "pg",
  connection: {
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT ?? 5432),
    database: process.env.DB_NAME,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
  },
  pool: { min: 2, max: 10 },
  migrations,
};

const config: { [key: string]: Knex.Config } = {
  development: appDatabase,
  production: appDatabase,

  // Used by `npm test` (vitest sets NODE_ENV=test). The integration tests TRUNCATE tables,
  // so they must run against a separate database, never the development one.
  test: {
    client: "pg",
    connection: {
      host: process.env.TEST_DB_HOST ?? process.env.DB_HOST,
      port: Number(process.env.TEST_DB_PORT ?? process.env.DB_PORT ?? 5432),
      database: process.env.TEST_DB_NAME,
      user: process.env.TEST_DB_USER ?? process.env.DB_USER,
      password: process.env.TEST_DB_PASSWORD ?? process.env.DB_PASSWORD,
    },
    pool: { min: 1, max: 5 },
    migrations,
  },
};

export default config;
