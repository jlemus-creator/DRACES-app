// seed_guatemala.js
// Inserta TODOS los departamentos y municipios de Guatemala en draces.db
// Fuente: Wikipedia "Anexo:Municipios de Guatemala"

const path = require("path");
const sqlite3 = require("sqlite3").verbose();
const fetch = require("node-fetch");
const cheerio = require("cheerio");

// ---- Config ----
const DB_PATH = path.join(__dirname, "draces.db");
const WIKI_URL = "https://es.wikipedia.org/wiki/Anexo:Municipios_de_Guatemala";

// Lista canónica de 22 departamentos para validar encabezados encontrados
const DEPARTAMENTOS_22 = new Set([
  "Alta Verapaz","Baja Verapaz","Chimaltenango","Chiquimula","El Progreso","Escuintla",
  "Guatemala","Huehuetenango","Izabal","Jalapa","Jutiapa","Petén","Quetzaltenango",
  "Quiché","Retalhuleu","Sacatepéquez","San Marcos","Santa Rosa","Sololá",
  "Suchitepéquez","Totonicapán","Zacapa"
]);

function norm(txt) {
  return (txt || "")
    .replace(/\s+/g, " ")
    .replace(/\u00A0/g, " ")  // NBSP
    .trim();
}

async function scrapeDeptosMunicipios() {
  const res = await fetch(WIKI_URL);
  if (!res.ok) throw new Error(`No se pudo descargar Wikipedia (${res.status})`);
  const html = await res.text();
  const $ = cheerio.load(html);

  // Wikipedia suele tener h2/h3 con span.mw-headline para cada departamento
  // y debajo listas <ul><li>Municipio</li>...
  const result = []; // [{departamento, municipios: []}]
  $("h2 .mw-headline, h3 .mw-headline").each((_, el) => {
    const depName = norm($(el).text());
    if (!DEPARTAMENTOS_22.has(depName)) return;

    // tomamos el siguiente UL relevante (ignorando tablas/ref)
    let ul = $(el).parent().next();
    // avanzar hasta encontrar un <ul>
    while (ul.length && ul[0].tagName !== "ul") {
      // si llegamos a otro encabezado, nos detenemos
      if (/^h[23]$/i.test(ul[0].tagName)) { ul = null; break; }
      ul = ul.next();
    }
    if (!ul || !ul.length) return;

    const municipios = [];
    ul.find("li").each((__, li) => {
      // el texto del li suele ser "Nombre" (a veces con enlaces)
      const name = norm($(li).text());
      if (name) {
        // corta casos con notas (entre paréntesis) si las hubiera
        const limpio = name.replace(/\s*\(.*?\)\s*$/, "").trim();
        if (limpio) municipios.push(limpio);
      }
    });

    if (municipios.length) {
      result.push({ departamento: depName, municipios });
    }
  });

  if (!result.length) {
    throw new Error("No se encontraron departamentos/municipios. La estructura de Wikipedia pudo cambiar.");
  }
  return result;
}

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
function allSql(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, function (err, rows) {
      if (err) return reject(err);
      resolve(rows);
    });
  });
}

(async () => {
  const db = new sqlite3.Database(DB_PATH);
  await runSql(db, "PRAGMA foreign_keys = ON");

  // 1) Scrapea
  console.log("Descargando y analizando Wikipedia…");
  const data = await scrapeDeptosMunicipios();
  console.log(`Encontrados ${data.length} departamentos.`);

  // 2) Inserta departamentos si no existen
  //    (usa nombre UNIQUE según tu schema)
  let depInsertados = 0, muniInsertados = 0;

  for (const { departamento, municipios } of data) {
    // Inserta/obtiene departamento
    let depRow = await getSql(db, "SELECT id FROM departamento WHERE nombre = ?", [departamento]);
    if (!depRow) {
      await runSql(db, "INSERT INTO departamento (nombre) VALUES (?)", [departamento]);
      depInsertados++;
      depRow = await getSql(db, "SELECT id FROM departamento WHERE nombre = ?", [departamento]);
    }
    const depId = depRow.id;

    // 3) Inserta municipios (evitando duplicados por (nombre, departamento_id))
    for (const muni of municipios) {
      const exists = await getSql(
        db,
        "SELECT id FROM municipio WHERE nombre = ? AND departamento_id = ?",
        [muni, depId]
      );
      if (!exists) {
        await runSql(
          db,
          "INSERT INTO municipio (nombre, departamento_id) VALUES (?, ?)",
          [muni, depId]
        );
        muniInsertados++;
      }
    }
  }

  // Reporte
  const totalDep = await getSql(db, "SELECT COUNT(*) as c FROM departamento");
  const totalMuni = await getSql(db, "SELECT COUNT(*) as c FROM municipio");
  console.log(`Listo. Departamentos nuevos: ${depInsertados}. Municipios nuevos: ${muniInsertados}.`);
  console.log(`Totales en BD -> departamentos: ${totalDep.c}, municipios: ${totalMuni.c}`);

  db.close();
})().catch((e) => {
  console.error("ERROR:", e.message);
  process.exit(1);
});
