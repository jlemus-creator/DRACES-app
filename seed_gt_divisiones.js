// seed_gt_divisiones.js
// Inserta todos los departamentos y municipios de Guatemala en SQLite a partir de un JSON público.

const sqlite3 = require("sqlite3").verbose();
const https = require("https");
const path = require("path");

const DB_PATH = path.join(__dirname, "draces.db");
const db = new sqlite3.Database(DB_PATH);

// Fuente (JSON): mapa { "DEPARTAMENTO": [ { municipio: "NOMBRE", zonas:[...] }, ... ], ... }
const RAW_URL = "https://gist.githubusercontent.com/fernandomonterroso/8eefed38c4a1455969669691503fc9e1/raw/ea0e82b7ef6e59754ba3cfc800c3bf4bb30b8178/guatemala%2520departamentos%2520y%2520zonas.json";

// Helpers de formato
function toTitleCase(str) {
  return String(str)
    .toLowerCase()
    .replace(/\S+/g, (w) => w.charAt(0).toUpperCase() + w.slice(1));
}

function fetchJSON(url) {
  return new Promise((resolve, reject) => {
    https
      .get(url, (res) => {
        if (res.statusCode !== 200) {
          reject(new Error(`HTTP ${res.statusCode}`));
          return;
        }
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => {
          try {
            const json = JSON.parse(data);
            resolve(json);
          } catch (e) {
            reject(e);
          }
        });
      })
      .on("error", reject);
  });
}

async function main() {
  console.log("Descargando JSON de departamentos y municipios…");
  const raw = await fetchJSON(RAW_URL); // Objeto con claves = nombre de departamento (MAYÚS)

  // Asegurar FKs
  await run(`PRAGMA foreign_keys = ON`);

  // Insertar departamentos y municipios (evitando duplicados)
  await run("BEGIN");

  try {
    // Recorre cada departamento del objeto
    for (const depKey of Object.keys(raw)) {
      const depName = toTitleCase(depKey); // "ALTA VERAPAZ" => "Alta Verapaz"

      // Inserta departamento si no existe
      const depRow = await get(
        `SELECT id FROM departamento WHERE nombre = ?`,
        [depName]
      );
      let depId = depRow?.id;
      if (!depId) {
        const result = await run(
          `INSERT INTO departamento (nombre) VALUES (?)`,
          [depName]
        );
        depId = result.lastID;
      }

      // Municipios del departamento
      const list = Array.isArray(raw[depKey]) ? raw[depKey] : [];
      for (const item of list) {
        const muniName = toTitleCase(item.municipio || item.MUNICIPIO || item.name || "");
        if (!muniName) continue;

        const muniRow = await get(
          `SELECT id FROM municipio WHERE nombre = ? AND departamento_id = ?`,
          [muniName, depId]
        );
        if (!muniRow) {
          await run(
            `INSERT INTO municipio (nombre, departamento_id) VALUES (?, ?)`,
            [muniName, depId]
          );
        }
      }
    }

    await run("COMMIT");
    console.log("✅ Carga completa. Departamentos y municipios insertados/actualizados.");
  } catch (e) {
    await run("ROLLBACK");
    console.error("❌ Error en el seed:", e.message);
    process.exit(1);
  } finally {
    db.close();
  }
}

// Promisify helpers
function run(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) reject(err);
      else resolve(this);
    });
  });
}
function get(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, function (err, row) {
      if (err) reject(err);
      else resolve(row);
    });
  });
}

main();
