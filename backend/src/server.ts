import "dotenv/config";
import fs from "fs";
import http from "http";
import https from "https";
import { checkServerConfig, readServerConfig } from "./infrastructure/config/env";

// Refuse to start with unsafe settings before anything else is loaded.
checkServerConfig();
const config = readServerConfig();

// eslint-disable-next-line @typescript-eslint/no-require-imports
const app = require("./presentation/app").default;

const server = config.tlsCertFile && config.tlsKeyFile
  ? https.createServer({ cert: fs.readFileSync(config.tlsCertFile), key: fs.readFileSync(config.tlsKeyFile) }, app)
  : http.createServer(app);

server.listen(config.port, config.host, () => {
  const scheme = config.tlsCertFile ? "https" : "http";
  console.log(`Server running on ${scheme}://${config.host}:${config.port} (${config.isProduction ? "production" : "development"})`);
});
