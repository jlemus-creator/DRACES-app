// importar_lotes.js
// Importa la hoja "establecimientos" de ESTABLECIMIENTOS.xlsx por lotes,
// hace match EXACTO con departamento/municipio (tildes incluidas),
// envía al API y genera 2 CSVs: reporte_no_importados.csv y import_log.csv

const path = require("path");
const fs = require("fs");
const sqlite3 = require("sqlite3");
const xlsx = require("xlsx");
const fetch = require("node-fetch");

// ===== Config =====
const EXCEL_FILE = path.join(__dirname, "ESTABLECIMIENTOS.xlsx");
const SHEET_NAME = "establecimientos";
const DB_FILE = path.join(__dirname, "draces.db");
const API_URL = "http://localhost:5000/api/establecimientos";

// Tamaño de lote y concurrencia (se pueden pasar por CLI)
const BATCH_SIZE = Number(process.argv[2]) || 100;  // filas por lote
const CONCURRENCY = Number(process.argv[3]) || 3;   // lotes en paralelo

// Nombres de columnas esperadas (aceptamos variantes acentuadas y minúsculas/mayúsculas)
const EXPECTED_COLS = {
  codigoAnterior: ["codigo", "código", "codigo anterior", "código anterior"], // tu "codigo" será código anterior
  nombre: ["nombre"],
  direccion: ["direción", "dirección", "direccion"], // aceptamos "direción"
  zona: ["zona"],
  departamento: ["departamento"],
  municipio: ["municipio"],
  tipo: ["tipo"],
};

// === Helpers de encabezado (solo para encontrar la columna correcta) ===
// (Para HEADERS sí hacemos normalización; para VALORES ya NO cambiamos tildes ni mayúsculas.)
const normHeader = (s) =>
  (s ?? "")
    .toString()
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, ""); // quitar tildes SOLO para comparar encabezados

function getValueByAnyHeader(row, headerList) {
  const keys = Object.keys(row);
  const normMap = new Map(keys.map(k => [normHeader(k), k]));
  for (const candidate of headerList) {
    const hit = normMap.get(normHeader(candidate));
    if (hit) return row[hit];
  }
  return undefined;
}

// Para VALORES: NO quitamos tildes ni cambiamos mayúsculas (match exacto)
const normVal = (s) => (s ?? "").toString().trim();

// CSV helpers
function toCsvCell(s) {
  const v = s === null || s === undefined ? "" : String(s);
  if (v.includes('"') || v.includes(",") || v.includes("\n")) {
    return `"${v.replace(/"/g, '""')}"`;
  }
  return v;
}
function writeCsv(filePath, rows) {
  const out = rows.map(r => r.map(toCsvCell).join(",")).join("\n");
  fs.writeFileSync(filePath, out, "utf8");
}

// Divide array en trozos
function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

async function main() {
  // 1) Validaciones
  if (!fs.existsSync(EXCEL_FILE)) {
    console.error("No se encontró el Excel:", EXCEL_FILE);
    process.exit(1);
  }
  if (!fs.existsSync(DB_FILE)) {
    console.error("No se encontró draces.db:", DB_FILE);
    process.exit(1);
  }

  // 2) Cargar mapas de departamento y municipio desde BD (match exacto)
  const db = new sqlite3.Database(DB_FILE);
  const all = (sql, params = []) =>
    new Promise((resolve, reject) => {
      db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows)));
    });

  const deptRows = await all(`SELECT id, nombre FROM departamento`);
  const deptMap = new Map(deptRows.map(d => [normVal(d.nombre), d.id])); // "Quiché" → id

  const muniRows = await all(`SELECT id, nombre, departamento_id FROM municipio`);
  const muniMap = new Map(); // key = "Depto||Muni" exactos
  for (const m of muniRows) {
    const dName = deptRows.find(d => d.id === m.departamento_id)?.nombre || "";
    muniMap.set(normVal(dName) + "||" + normVal(m.nombre), m.id);
  }

  // 3) Leer Excel
  const wb = xlsx.readFile(EXCEL_FILE);
  const sh = wb.Sheets[SHEET_NAME];
  if (!sh) {
    console.error(`No existe la hoja "${SHEET_NAME}"`);
    process.exit(1);
  }
  const data = xlsx.utils.sheet_to_json(sh, { defval: "" });
  if (!data.length) {
    console.error("La hoja está vacía.");
    process.exit(1);
  }

  console.log(`[IMPORT] Filas a procesar: ${data.length}`);
  const chunks = chunk(data, BATCH_SIZE);
  console.log(`[IMPORT] Lotes: ${chunks.length} (tamaño ${BATCH_SIZE}) | Concurrencia: ${CONCURRENCY}`);

  const okLog = [["fila_excel", "nombre", "codigo_generado", "id_api"]];
  const failLog = [["fila_excel", "nombre", "departamento", "municipio", "tipo", "razon"]];

  // 4) Ejecutar lotes, con concurrencia controlada
  let processed = 0;

  async function processBatch(rows, batchIndex, startRowIdx) {
    for (let i = 0; i < rows.length; i++) {
      const raw = rows[i];
      const excelRowNumber = startRowIdx + i + 2; // 2 por encabezado + base 1

      // Leer valores por encabezado (aceptando variantes en el header)
      const codigoAnterior = normVal(getValueByAnyHeader(raw, EXPECTED_COLS.codigoAnterior)) || null;
      const nombre = normVal(getValueByAnyHeader(raw, EXPECTED_COLS.nombre));
      const direccion = normVal(getValueByAnyHeader(raw, EXPECTED_COLS.direccion));
      const zona = normVal(getValueByAnyHeader(raw, EXPECTED_COLS.zona));
      const depName = normVal(getValueByAnyHeader(raw, EXPECTED_COLS.departamento));
      const munName = normVal(getValueByAnyHeader(raw, EXPECTED_COLS.municipio));
      const tipo = normVal(getValueByAnyHeader(raw, EXPECTED_COLS.tipo));

      // Validaciones mínimas
      if (!nombre || !direccion || !depName || !munName || !tipo) {
        failLog.push([excelRowNumber, nombre, depName, munName, tipo, "Faltan campos requeridos"]);
        continue;
      }

      // Resolver IDs exactos
      const depId = deptMap.get(depName);
      if (!depId) {
        failLog.push([excelRowNumber, nombre, depName, munName, tipo, "Departamento no existe en BD (match exacto)"]);
        continue;
      }
      const muniId = muniMap.get(depName + "||" + munName);
      if (!muniId) {
        failLog.push([excelRowNumber, nombre, depName, munName, tipo, "Municipio no existe en BD para ese departamento (match exacto)"]);
        continue;
      }

      // Payload. NO enviamos 'codigo' para que el server lo autogenere.
      const payload = {
        codigo_anterior: codigoAnterior,
        nombre,
        tipo_establecimiento: tipo,
        propietario: "—",
        representante_legal: "",
        profesional_responsable: "",
        direccion,
        zona,
        departamento_id: depId,
        municipio_id: muniId,
      };

      try {
        const res = await fetch(API_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          const txt = await res.text();
          failLog.push([excelRowNumber, nombre, depName, munName, tipo, `API ${res.status}: ${txt}`]);
          continue;
        }
        const json = await res.json();
        okLog.push([excelRowNumber, nombre, json?.codigo || "", json?.id || ""]);
      } catch (err) {
        failLog.push([excelRowNumber, nombre, depName, munName, tipo, `Fetch error: ${err.message}`]);
      }
    }

    processed += rows.length;
    console.log(`[Lote ${batchIndex + 1}/${chunks.length}] Procesadas ${processed}/${data.length}`);
  }

  // Ejecutar con “pool” de CONCURRENCY
  let active = 0;
  let nextIdx = 0;
  const proms = [];

  async function scheduleNext() {
    if (nextIdx >= chunks.length) return;
    const idx = nextIdx++;
    active++;
    const startRow = idx * BATCH_SIZE;
    try {
      await processBatch(chunks[idx], idx, startRow);
    } finally {
      active--;
      await scheduleNext(); // lanzar el siguiente si hay
    }
  }

  // Arrancar N workers
  for (let k = 0; k < Math.min(CONCURRENCY, chunks.length); k++) {
    proms.push(scheduleNext());
  }
  await Promise.all(proms);

  db.close();

  // 5) Escribir reportes
  const failPath = path.join(__dirname, "reporte_no_importados.csv");
  const okPath = path.join(__dirname, "import_log.csv");
  writeCsv(failPath, failLog);
  writeCsv(okPath, okLog);

  console.log("\n== RESUMEN ==");
  console.log("Importados OK:", okLog.length - 1);
  console.log("Saltados/Error:", failLog.length - 1);
  console.log("Reporte no importados:", failPath);
  console.log("Log importados:", okPath);
}

main().catch((e) => {
  console.error("Fallo general:", e);
  process.exit(1);
});
