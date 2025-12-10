// migrate_sample.js
const fs = require("fs");
const path = require("path");
const sqlite3 = require("sqlite3");
const xlsx = require("xlsx");

const DB_PATH = path.join(__dirname, "draces.db");
const EXCEL_PATH = path.join(__dirname, "ESTABLECIMIENTOS_AL_28_DE_AGOSTO_2025_SIRES.xlsx"); // <-- pon aquí el nombre real del archivo

// ============ utilidades =============
const rmAccents = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const norm = (s) =>
  (s ?? "")
    .toString()
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[^\w\s]/g, "");

function cleanTipo(raw) {
  if (!raw) return "";
  const str = String(raw).trim();
  // Si viene "ABC - Centro de Cuidado Infantil" → quédate con la parte larga
  const parts = str.split("-");
  if (parts.length >= 2) {
    const trimmed = parts.map((p) => p.trim()).filter(Boolean);
    // devuelve la parte más larga
    return trimmed.sort((a, b) => b.length - a.length)[0];
  }
  return str;
}

// ============ consultas auxiliares =============
function run(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) return reject(err);
      resolve(this); // this.lastID, this.changes
    });
  });
}
function get(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, function (err, row) {
      if (err) return reject(err);
      resolve(row);
    });
  });
}
function all(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, function (err, rows) {
      if (err) return reject(err);
      resolve(rows);
    });
  });
}

// Resuelve id de departamento por nombre (case/acento-insensible)
async function getDepartamentoId(db, nombre) {
  if (!nombre) return null;
  const n = norm(rmAccents(nombre));
  const row = await get(
    db,
    `SELECT id, nombre FROM departamento`,
    []
  );
  // Haremos una única consulta adicional: traemos todos y comparamos en app
  const rows = await all(db, `SELECT id, nombre FROM departamento`, []);
  for (const r of rows) {
    if (norm(rmAccents(r.nombre)) === n) return r.id;
  }
  return null;
}

// Resuelve id de municipio por nombre y departamento_id
async function getMunicipioId(db, depId, nombre) {
  if (!depId || !nombre) return null;
  const n = norm(rmAccents(nombre));
  const rows = await all(
    db,
    `SELECT id, nombre FROM municipio WHERE departamento_id = ?`,
    [depId]
  );
  for (const r of rows) {
    if (norm(rmAccents(r.nombre)) === n) return r.id;
  }
  return null;
}

// Busca establecimiento similar (misma dep/mun/tipo y dirección muy parecida)
async function findEstablecimientoExistente(db, { depId, munId, tipo, direccion }) {
  const dirNorm = norm(rmAccents(direccion));
  const rows = await all(
    db,
    `SELECT id, direccion FROM establecimiento
     WHERE departamento_id = ? AND municipio_id = ? AND lower(tipo_establecimiento)=lower(?)`,
    [depId, munId, tipo]
  );
  for (const r of rows) {
    const dn = norm(rmAccents(r.direccion || ""));
    if (dn === dirNorm) return r.id; // match exacto de dirección normalizada
  }
  return null;
}

// Inserta establecimiento y devuelve id
async function upsertEstablecimiento(db, registro) {
  const depId = await getDepartamentoId(db, registro.departamento);
  const munId = depId ? await getMunicipioId(db, depId, registro.municipio) : null;

  if (!depId || !munId) {
    return { skipped: true, reason: "Depto/Muni no reconocido", dep: registro.departamento, mun: registro.municipio };
  }

  const tipo = cleanTipo(registro.tipo || "");
  const existenteId = await findEstablecimientoExistente(db, {
    depId,
    munId,
    tipo,
    direccion: registro.direccion || "",
  });

  if (existenteId) {
    return { id: existenteId, created: false };
  }

  const sql = `
    INSERT INTO establecimiento
      (codigo, codigo_anterior, nombre, tipo_establecimiento, propietario,
       representante_legal, profesional_responsable, direccion, zona,
       departamento_id, municipio_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;
  const params = [
    null,                               // código (si tu next-code es server-side, déjalo null)
    registro.codigo_anterior || null,   // código anterior
    registro.nombre || null,
    tipo || null,
    registro.propietario || null,       // si no tienes, deja null
    null,                               // representante_legal demo (lo puedes mapear desde Excel si lo tuvieras)
    null,                               // profesional_responsable demo
    registro.direccion || null,
    null,                               // zona demo
    depId,
    munId,
  ];
  const r = await run(db, sql, params);
  return { id: r.lastID, created: true };
}

// Crea un expediente de ejemplo para ese establecimiento (si no existe alguno con mismo numero_expediente)
async function crearExpedienteDemo(db, establecimiento_id, numeroExp) {
  // Si mandas numeroExp null, generaremos uno simple
  const num = numeroExp || `EXP-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  // Evita duplicar el mismo número si corres varias veces
  const ya = await get(db, `SELECT id FROM expediente WHERE numero_expediente = ?`, [num]);
  if (ya) return ya.id;

  // tipo_expediente: toma cualquiera (id mínimo)
  const te = await get(db, `SELECT id FROM tipo_expediente ORDER BY id LIMIT 1`, []);
  const tipo_id = te ? te.id : 1;

  const sql = `
    INSERT INTO expediente
      (numero_expediente, fecha_solicitud, tipo_id, establecimiento_id,
       fecha_emision_licencia, numero_licencia, fecha_vencimiento, supervisor_id)
    VALUES (?, date('now'), ?, ?, NULL, NULL, NULL, NULL)
  `;
  const r = await run(db, sql, [num, tipo_id, establecimiento_id]);
  return r.lastID;
}

(async () => {
  if (!fs.existsSync(EXCEL_PATH)) {
    console.error("No encuentro el Excel en:", EXCEL_PATH);
    process.exit(1);
  }

  const db = new sqlite3.Database(DB_PATH);
  await run(db, "PRAGMA foreign_keys = ON");

  const wb = xlsx.readFile(EXCEL_PATH, { cellDates: false });
  const ws = wb.Sheets["Establecimientos"]; // <-- nombre de hoja exacto
  if (!ws) {
    console.error('La hoja "Establecimientos" no existe.');
    process.exit(1);
  }

  const rows = xlsx.utils.sheet_to_json(ws, { defval: "" });

  // Mapea nombres de columnas a los que usamos aquí
  // Nombre, Dirección, Código, Departamento, Municipio, Tipo
  const sampleSize = 100; // <-- AJUSTA AQUÍ cuántos quieres migrar
  let ok = 0, skip = 0, created = 0, linked = 0;

  for (const r of rows.slice(0, sampleSize)) {
    const registro = {
      nombre: r["Nombre"] || "",
      direccion: r["Dirección"] || "",
      codigo_anterior: r["Código"] || "",
      departamento: r["Departamento"] || "",
      municipio: r["Municipio"] || "",
      tipo: r["Tipo"] || "",
      propietario: r["Propietario"] || "", // si tu Excel no trae, quita esta línea
    };

    try {
      const est = await upsertEstablecimiento(db, registro);
      if (est.skipped) {
        skip++;
        continue;
      }
      if (est.created) created++;

      // Crea expediente demo vinculado al establecimiento
      const expId = await crearExpedienteDemo(db, est.id, null);
      if (expId) linked++;

      ok++;
    } catch (e) {
      console.error("Error con registro:", registro.nombre, e.message);
      skip++;
    }
  }

  console.log(`Listo. Procesados: ${ok}, Creados: ${created}, Vinculados expediente: ${linked}, Saltados: ${skip}`);
  db.close();
})();
