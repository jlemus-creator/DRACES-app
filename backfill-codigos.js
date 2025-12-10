// backfill-codigos.js
const sqlite3 = require("sqlite3");
const path = require("path");
const db = new sqlite3.Database(path.join(__dirname, "draces.db"));

function getMaxCodigo(cb) {
  db.get(
    `SELECT IFNULL(MAX(CAST(codigo AS INTEGER)), 10000) AS maxn
       FROM establecimiento
      WHERE codigo GLOB '[0-9]*'`,
    (err, row) => cb(err, row?.maxn || 10000)
  );
}

db.serialize(() => {
  getMaxCodigo((err, base) => {
    if (err) throw err;

    db.all(
      `SELECT id FROM establecimiento
        WHERE codigo IS NULL OR TRIM(codigo) = ''
        ORDER BY id`,
      (err2, rows) => {
        if (err2) throw err2;

        let next = base;
        const runNext = (i) => {
          if (i >= rows.length) {
            console.log("Listo:", rows.length, "códigos asignados.");
            return db.close();
          }
          next += 1;
          const code = String(next).padStart(5, "0");
          db.run(
            `UPDATE establecimiento SET codigo = ? WHERE id = ?`,
            [code, rows[i].id],
            (err3) => {
              if (err3) throw err3;
              runNext(i + 1);
            }
          );
        };
        runNext(0);
      }
    );
  });
});
