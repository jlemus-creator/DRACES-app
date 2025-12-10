const sqlite3 = require("sqlite3").verbose();
const path = require("path");

const DB_PATH = path.join(__dirname, "draces.db");
const db = new sqlite3.Database(DB_PATH);

function nextCode(n) {
  return "EST" + String(n).padStart(6, "0");
}

db.serialize(() => {
  // Arrancamos desde el máximo usado, si hubiera
  const maxSql = `
    SELECT COALESCE(MAX(CAST(SUBSTR(codigo_nuevo,4) AS INTEGER)), 0) AS maxnum
    FROM establecimiento
    WHERE codigo_nuevo LIKE 'EST%';
  `;
  db.get(maxSql, [], (err, row) => {
    if (err) { console.error(err); process.exit(1); }
    let counter = row.maxnum;

    // Tomamos todas las filas sin codigo_nuevo (en orden estable para reproducibilidad)
    db.all(`SELECT id FROM establecimiento WHERE codigo_nuevo IS NULL ORDER BY id ASC`, [], (e, rows) => {
      if (e) { console.error(e); process.exit(1); }
      db.run("BEGIN");
      (function loop(i) {
        if (i >= rows.length) {
          db.run("COMMIT", (cerr) => {
            if (cerr) console.error(cerr);
            console.log(`Listo. Asignados ${rows.length} códigos nuevos.`);
            db.close();
          });
          return;
        }
        counter += 1;
        const code = nextCode(counter);
        db.run(`UPDATE establecimiento SET codigo_nuevo = ? WHERE id = ?`, [code, rows[i].id], (uerr) => {
          if (uerr) { console.error(uerr); db.run("ROLLBACK"); db.close(); return; }
          loop(i + 1);
        });
      })(0);
    });
  });
});
