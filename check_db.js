const sqlite3 = require("sqlite3").verbose();
const db = new sqlite3.Database("./draces.db");

db.serialize(() => {
  db.all("SELECT COUNT(*) AS c FROM expediente", (err, rows) => {
    if (err) return console.error(err);
    console.log("Expedientes:", rows[0].c);
  });
  db.all("SELECT COUNT(*) AS c FROM supervisor", (err, rows) => {
    if (err) return console.error(err);
    console.log("Supervisores:", rows[0].c);
  });
});

db.close();
