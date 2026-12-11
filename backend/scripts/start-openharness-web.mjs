import fs from "node:fs";
import path from "node:path";
import { SqliteSessionPersistence } from "@hunanjay/oh-core";
import { createHarnessServer } from "@hunanjay/oh-core/web";

const dbPath =
  process.env.OPENHARNESS_DB_PATH?.trim() ||
  path.resolve(process.cwd(), ".openharness", "sessions.db");
const port = Number(process.env.PORT || 3090);
const host = process.env.HOST || "0.0.0.0";

fs.mkdirSync(path.dirname(dbPath), { recursive: true });

const sessionDb = new SqliteSessionPersistence(dbPath);
const server = createHarnessServer(sessionDb);

server.listen(port, host, () => {
  console.log(
    `[OpenHarness] Control Plane listening on http://${host}:${port} (db: ${dbPath})`,
  );
});

const shutdown = () => {
  server.close(() => {
    try {
      sessionDb.close();
    } catch {
      // Ignore close errors on exit.
    }
    process.exit(0);
  });
};

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
