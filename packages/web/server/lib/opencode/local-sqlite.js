import { createRequire } from "node:module";
let openConnection;
export function loadLocalSqlite() {
  if (openConnection !== undefined)
    return openConnection;
  const require = createRequire(import.meta.url);
  try {
    const { DatabaseSync } = process.getBuiltinModule?.("node:sqlite") ?? require("node:sqlite");
    new DatabaseSync(":memory:").close();
    return openConnection = (file) => {
      const db = new DatabaseSync(file);
      return {
        all: (sql, params = []) => db.prepare(sql).all(...params),
        run: (sql, params = []) => {
          db.prepare(sql).run(...params);
        },
        close: () => db.close()
      };
    };
  } catch {}
  try {
    const { Database } = require("bun:sqlite");
    new Database(":memory:").close();
    return openConnection = (file) => {
      const db = new Database(file);
      return {
        all: (sql, params = []) => db.query(sql).all(...params),
        run: (sql, params = []) => {
          db.query(sql).run(...params);
        },
        close: () => db.close()
      };
    };
  } catch {
    return openConnection = null;
  }
}
