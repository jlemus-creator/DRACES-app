const fs = require("fs");
const path = require("path");
const sqlite3 = require("sqlite3");

const DB = path.resolve(__dirname, "draces.db");
const SQL = path.resolve(__dirname, "migrate_expediente_estados.sql");

const sql = fs.readFileSync(SQL, "utf8");
const db = new sqlite3.Database(DB);

db.exec(sql, (err) => {
  if (err) {
    console.error("Error ejecutando migración:", err.message);
    process.exit(1);
  }
  console.log("Migración aplicada OK.");
  db.close();
});
