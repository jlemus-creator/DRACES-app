// backend/export-errores.js
const fs = require("fs");
const path = require("path");
const xlsx = require("xlsx");

// Carpeta donde el import guardó los JSON de errores
const ERR_DIR = path.join(__dirname, "import");

// Encuentra el JSON de errores más reciente (errores_import_*.json)
function findLatestErrorJson() {
  if (!fs.existsSync(ERR_DIR)) {
    throw new Error(`No existe el directorio: ${ERR_DIR}`);
  }
  const files = fs.readdirSync(ERR_DIR)
    .filter(f => /^errores_import_\d+\.json$/i.test(f))
    .map(f => ({
      name: f,
      mtime: fs.statSync(path.join(ERR_DIR, f)).mtimeMs
    }))
    .sort((a, b) => b.mtime - a.mtime);

  if (!files.length) {
    throw new Error("No se encontró ningún archivo errores_import_*.json");
  }
  return path.join(ERR_DIR, files[0].name);
}

// Normaliza nombres de columnas que pudieran variar en el JSON
function pick(obj, keys) {
  const res = {};
  for (const [targetKey, variants] of Object.entries(keys)) {
    // Busca la primera variante que exista en el objeto
    const found = variants.find(v => obj[v] !== undefined);
    res[targetKey] = found ? obj[found] : "";
  }
  return res;
}

function run() {
  const latestJson = findLatestErrorJson();
  console.log("Usando archivo:", latestJson);

  const raw = fs.readFileSync(latestJson, "utf8");
  let arr = [];
  try {
    arr = JSON.parse(raw);
  } catch (e) {
    throw new Error("El JSON no es válido: " + e.message);
  }

  if (!Array.isArray(arr) || arr.length === 0) {
    throw new Error("El JSON no contiene errores o el arreglo está vacío.");
  }

  // Mapeo flexible de columnas esperadas
  const columnMap = {
    "Código anterior": ["codigo", "Código", "codigo_anterior", "Código anterior"],
    "Nombre": ["Nombre", "nombre", "Nombre del Establecimiento"],
    "Tipo": ["Tipo", "tipo", "Tipo de establecimiento"],
    "Propietario": ["Propietario", "propietario"],
    "Representante": ["Representante", "representante", "representante_legal", "Representante legal"],
    "Responsable": ["Responsable", "responsable", "profesional_responsable", "Profesional responsable"],
    "Dirección": ["Dirección", "direccion"],
    "Zona": ["Zona", "zona"],
    "Departamento": ["Departamento", "departamento"],
    "Municipio": ["Municipio", "municipio"]
  };

  // Construimos filas para Excel con columnas ordenadas + error
  const rowsForXlsx = arr.map(item => {
    const rowRaw = item.row || item.input || item || {};
    const picked = pick(rowRaw, columnMap);
    return {
      ...picked,
      "Motivo del error": item.error || item.message || ""
    };
  });

  // Crea el libro y la hoja
  const wb = xlsx.utils.book_new();
  const ws = xlsx.utils.json_to_sheet(rowsForXlsx, { skipHeader: false });

  // Ajuste de ancho de columnas (opcional)
  const colWidths = Object.keys(rowsForXlsx[0] || {}).map((h) => {
    const maxLen = Math.max(
      h.length,
      ...rowsForXlsx.map(r => (r[h] ? String(r[h]).length : 0))
    );
    return { wch: Math.min(Math.max(maxLen + 2, 12), 50) }; // entre 12 y 50
  });
  ws['!cols'] = colWidths;

  xlsx.utils.book_append_sheet(wb, ws, "Errores import");

  // Nombre de salida
  const outName = `errores_import_${Date.now()}.xlsx`;
  const outPath = path.join(ERR_DIR, outName);
  xlsx.writeFile(wb, outPath);

  console.log("Exportado:", outPath);
}

try {
  run();
} catch (e) {
  console.error("Error exportando errores:", e.message);
  process.exit(1);
}
