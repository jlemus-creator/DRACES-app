// seed_guatemala_json.js
// Inserta TODOS los departamentos y municipios de Guatemala en draces.db
// desde JSONs públicos. Tolera distintos formatos de JSON.

// Fuentes candidatas (se prueban en orden):
// - Gist con departamentos/municipios en JSON
// - Repositorios de GitHub con estructura similar
//
// Citas (referencias):
// 1) Gist: "Objeto Json Departamentos y Municipios de Guatemala" (Guatemala.json)
// 2) Repo GitHub: "guatemala-lugares-json" (incluye departamentos y municipios)
//
// Si deseas usar una URL propia, ejecuta:
//   URL_JSON=... node seed_guatemala_json.js

const path = require("path");
const sqlite3 = require("sqlite3").verbose();
const fetch = require("node-fetch");

const DB_PATH = path.join(__dirname, "draces.db");

// Puedes añadir/quitar URLs; el script probará cada una hasta que una funcione.
const CANDIDATE_URLS = [
  // Gist (lista conocida)
  // (Si falla, abre el Gist y usa el enlace "Raw" directo)
  "https://gist.githubusercontent.com/anonymous/b1ed99f5cda0b4fe2b9053ebc31854e3/raw/Guatemala.json",

  // Repos GitHub que suelen incluir { departamento, municipios: [] }
  // Ajusta el path si cambia el nombre del archivo en el repo:
  "https://raw.githubusercontent.com/Neymar1Ramoz/guatemala-lugares-json/main/departamentos_municipios.json",
];

function runSql(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) return reject(err);
      resolve(this);
    });
  });
}
function getSql(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, function (err, row) {
      if (err) return reject(err);
      resolve(row);
    });
  });
}

function norm(s) {
  return (s ?? "")
    .toString()
    .replace(/\u00A0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// --- Normalizadores de estructuras conocidas ---
// Queremos terminar con: [{ departamento: "Guatemala", municipios: ["Guatemala", "Mixco", ...] }, ...]

function normalizeData(json) {
  // 1) Si viene como array de objetos: [{departamento|nombre|name, municipios|cities|municipios:[]}, ...]
  if (Array.isArray(json)) {
    const out = [];
    for (const item of json) {
      const dep =
        norm(item.departamento) || norm(item.nombre) || norm(item.name);
      const munArr =
        item.municipios || item.cities || item.muns || item.localidades || item.municipalities;
      if (!dep || !Array.isArray(munArr)) continue;
      const municipios = munArr.map((m) => norm(m)).filter(Boolean);
      if (municipios.length) out.push({ departamento: dep, municipios });
    }
    if (out.length) return out;
  }

  // 2) Si viene como objeto: { "Guatemala": ["Guatemala","Mixco",...], "Alta Verapaz": [...] }
  if (json && typeof json === "object") {
    const out = [];
    for (const [k, v] of Object.entries(json)) {
      const dep = norm(k);
      if (!dep || !Array.isArray(v)) continue;
      const municipios = v.map((m) => norm(m)).filter(Boolean);
      if (municipios.length) out.push({ departamento: dep, municipios });
    }
    if (out.length) return out;
  }

  throw new Error("Formato JSON no reconocido");
}

async function fetchFirstWorkingJson() {
  const override = process.env.URL_JSON;
  const urls = override ? [override] : CANDIDATE_URLS;

  let lastErr;
  for (const url of urls) {
    try {
      const res = await fetch(url, { timeout: 20000 });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const normalized = normalizeData(data);
      return { url, data: normalized };
    } catch (e) {
      lastErr = e;
      // prueba el siguiente
    }
  }
  throw new Error(
    `No se pudo obtener/normalizar JSON desde las fuentes candidatas. Último error: ${lastErr?.message}`
  );
}

(async () => {
  const db = new sqlite3.Database(DB_PATH);
  await runSql(db, "PRAGMA foreign_keys = ON");

  console.log("Buscando JSON de departamentos y municipios…");
  const { url, data } = await fetchFirstWorkingJson();
  console.log(`Fuente usada: ${url}`);
  console.log(`Departamentos detectados: ${data.length}`);

  let depNuevos = 0;
  let muniNuevos = 0;

  for (const { departamento, municipios } of data) {
    // Inserta/obtiene departamento
    let rowDep = await getSql(
      db,
      "SELECT id FROM departamento WHERE nombre = ?",
      [departamento]
    );
    if (!rowDep) {
      await runSql(db, "INSERT INTO departamento (nombre) VALUES (?)", [
        departamento,
      ]);
      depNuevos++;
      rowDep = await getSql(
        db,
        "SELECT id FROM departamento WHERE nombre = ?",
        [departamento]
      );
    }
    const depId = rowDep.id;

    // Inserta municipios condicionando por (nombre, departamento_id)
    for (const m of municipios) {
      const nombre = norm(m);
      if (!nombre) continue;
      const rowM = await getSql(
        db,
        "SELECT id FROM municipio WHERE nombre = ? AND departamento_id = ?",
        [nombre, depId]
      );
      if (!rowM) {
        await runSql(
          db,
          "INSERT INTO municipio (nombre, departamento_id) VALUES (?, ?)",
          [nombre, depId]
        );
        muniNuevos++;
      }
    }
  }

  const totalDep = await getSql(db, "SELECT COUNT(*) c FROM departamento");
  const totalMun = await getSql(db, "SELECT COUNT(*) c FROM municipio");

  console.log(`Listo. Departamentos nuevos: ${depNuevos}. Municipios nuevos: ${muniNuevos}.`);
  console.log(`Totales en BD -> departamentos: ${totalDep.c}, municipios: ${totalMun.c}`);

  db.close();
})().catch((e) => {
  console.error("ERROR:", e.message);
  process.exit(1);
});
