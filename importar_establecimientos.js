// backend/importar_establecimientos.js
const path = require("path");
const fs = require("fs");
const xlsx = require("xlsx");
const fetch = require("node-fetch");

const API = "http://localhost:5000";

// === Configura aquí ===
const EXCEL_PATH = path.join(__dirname, "import", "ESTABLECIMIENTOS.xlsx"); // tu archivo
const SHEET_NAME = "establecimientos";
const BATCH_SIZE = 500; // puedes usar 500–1000; ajusta según tu equipo

// Columnas del Excel (nombres exactos en tu hoja):
// codigo (código anterior), nombre, tipo, propietario, Representante, Responsable, Dirección, zona, departamento, municipio
const COLS = {
  codigoAnterior: "codigo",             // "Código" en tu hoja → lo mandaremos como codigo_anterior
  nombre: "Nombre",
  tipo: "Tipo",
  propietario: "Propietario",
  representante_legal: "Representante",
  profesional_responsable: "Responsable",
  direccion: "Dirección",
  zona: "zona",
  departamento: "Departamento",
  municipio: "Municipio",
};

// helpers
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function toNull(v) {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s === "" || s === "—" ? null : s;
}

async function getDepartamentos() {
  const r = await fetch(`${API}/api/departamentos`);
  if (!r.ok) throw new Error(`Departamentos: ${r.status}`);
  const list = await r.json();
  // nombre exacto → id (tu DB ya está con tildes exactas)
  const map = new Map();
  for (const d of list) map.set(String(d.nombre).trim(), Number(d.id));
  return map;
}

async function getMunicipiosByDep(depId) {
  const r = await fetch(`${API}/api/municipios?departamento_id=${depId}`);
  if (!r.ok) throw new Error(`Municipios dep ${depId}: ${r.status}`);
  const list = await r.json();
  const map = new Map();
  for (const m of list) map.set(String(m.nombre).trim(), Number(m.id));
  return map;
}

async function postEstablecimiento(row, depId, munId) {
  const payload = {
    codigo: "", // ← fuerza a que el backend genere el correlativo
    codigo_anterior: toNull(row[COLS.codigoAnterior]),
    nombre: String(row[COLS.nombre] || "").trim(),
    tipo_establecimiento: toNull(row[COLS.tipo]), // ya viene limpio (con tildes correctas)
    propietario: toNull(row[COLS.propietario]),
    representante_legal: toNull(row[COLS.representante_legal]),
    profesional_responsable: toNull(row[COLS.profesional_responsable]),
    direccion: String(row[COLS.direccion] || "").trim(),
    zona: toNull(row[COLS.zona]),
    departamento_id: depId,
    municipio_id: munId,
  };

  const r = await fetch(`${API}/api/establecimientos`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  if (!r.ok) {
    let detail = "";
    try { detail = await r.text(); } catch {}
    throw new Error(`API ${r.status}: ${detail}`);
  }
  return r.json();
}

async function main() {
  // 1) lee excel
  if (!fs.existsSync(EXCEL_PATH)) {
    console.error("No se encontró el archivo:", EXCEL_PATH);
    process.exit(1);
  }
  const wb = xlsx.readFile(EXCEL_PATH);
  const ws = wb.Sheets[SHEET_NAME];
  if (!ws) {
    console.error(`No existe la hoja '${SHEET_NAME}'`);
    process.exit(1);
  }
  const rows = xlsx.utils.sheet_to_json(ws, { defval: "" });
  console.log(`Filas en hoja '${SHEET_NAME}':`, rows.length);

  // 2) mapas de depto → id
  const depMap = await getDepartamentos();

  // Precache de municipios por dep
  const muniCache = new Map(); // depId -> Map(nombre -> id)

  // 3) barrer en lotes
  const errors = [];
  let okCount = 0;

  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    const chunk = rows.slice(i, i + BATCH_SIZE);
    console.log(`Procesando filas ${i + 1}..${i + chunk.length}`);

    for (const row of chunk) {
      try {
        // Validaciones mínimas
        const nombre = String(row[COLS.nombre] || "").trim();
        const direccion = String(row[COLS.direccion] || "").trim();
        const depNom = String(row[COLS.departamento] || "").trim();
        const munNom = String(row[COLS.municipio] || "").trim();
        const tipo   = String(row[COLS.tipo] || "").trim();

        if (!nombre || !direccion || !depNom || !munNom || !tipo) {
          throw new Error("Fila incompleta (requiere: Nombre, Dirección, Departamento, Municipio, Tipo)");
        }

        // depto → id
        const depId = depMap.get(depNom);
        if (!depId) throw new Error(`Departamento no coincide: '${depNom}'`);

        // municipios del depto (cache)
        let muniMap = muniCache.get(depId);
        if (!muniMap) {
          muniMap = await getMunicipiosByDep(depId);
          muniCache.set(depId, muniMap);
        }
        const munId = muniMap.get(munNom);
        if (!munId) throw new Error(`Municipio no coincide (depto ${depNom}): '${munNom}'`);

        // POST
        await postEstablecimiento(row, depId, munId);
        okCount++;
      } catch (e) {
        errors.push({ row, error: e.message });
      }
    }

    // respirito para no saturar
    await sleep(300);
  }

  console.log(`\nImport finalizado. OK: ${okCount}, Errores: ${errors.length}`);
  if (errors.length) {
    const out = path.join(__dirname, "import", `errores_import_${Date.now()}.json`);
    fs.writeFileSync(out, JSON.stringify(errors, null, 2));
    console.log("Archivo de errores:", out);
  }
}

main().catch((e) => {
  console.error("Fallo importador:", e);
  process.exit(1);
});
