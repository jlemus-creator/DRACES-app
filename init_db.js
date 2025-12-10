const fs = require("fs");
const path = require("path");
const sqlite3 = require("sqlite3").verbose();

const DB_FILE = path.join(__dirname, "draces.db");
const SCHEMA_FILE = path.join(__dirname, "schema_draces.sql");

// Leer el schema .sql
const schema = fs.readFileSync(SCHEMA_FILE, "utf-8");

// Si quieres empezar limpio cada vez, descomenta la siguiente línea:
// if (fs.existsSync(DB_FILE)) fs.unlinkSync(DB_FILE);

const db = new sqlite3.Database(DB_FILE);

db.serialize(() => {
  console.log("Aplicando esquema…");
  db.exec(schema, (err) => {
    if (err) {
      console.error("❌ Error aplicando esquema:", err.message);
    } else {
      console.log("✅ Esquema aplicado OK. BD lista en:", DB_FILE);
    }
    db.close();
  });
});
