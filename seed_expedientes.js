// backend/seed_expedientes.js
const fetch = require("node-fetch");

const API = "http://localhost:5000";

// === Configura aquí si quieres variar ===
const NUM_ESTABLECIMIENTOS = 5;      // Toma los primeros N establecimientos
const EXPEDIENTES_POR_EST = 2;       // Crea 2 por establecimiento (uno en trámite, uno con licencia)
const DEPARTAMENTO_REQUIERE_SUP = "Guatemala"; // Regla de negocio dada

// Helpers
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function today() {
  return new Date().toISOString().slice(0, 10);
}
function addDays(isoDate, days) {
  const d = new Date(isoDate);
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}
function randomPastDate(maxDaysAgo = 120) {
  const d = new Date();
  d.setDate(d.getDate() - Math.floor(Math.random() * maxDaysAgo) - 1);
  return d.toISOString().slice(0, 10);
}

// Llama a tu listado de establecimientos (paginado en servidor)
async function getEstablecimientos(n) {
  const q = new URLSearchParams({
    page: "0",
    pageSize: String(n),
    sortBy: "id",
    sortDir: "asc",
    search: "",
    dep: "",
    mun: "",
    tipo: "",
  });
  const r = await fetch(`${API}/api/establecimientos?${q.toString()}`);
  if (!r.ok) throw new Error(`Establecimientos: HTTP ${r.status} - ${await r.text()}`);
  const d = await r.json();
  return Array.isArray(d.rows) ? d.rows : [];
}

// Tipos de expediente del catálogo existente
async function getTiposExpediente() {
  const r = await fetch(`${API}/api/tipos_expediente`);
  if (!r.ok) throw new Error(`Tipos expediente: HTTP ${r.status} - ${await r.text()}`);
  const list = await r.json();
  // Intentamos mapear nombres típicos si existen
  const byName = new Map();
  for (const t of list) {
    byName.set(String(t.nombre).trim().toLowerCase(), t.id);
  }
  // Retornamos también el arreglo crudo para elegir “cualquiera” si no están los esperados
  return { list, byName };
}

// Supervisores (por si necesitamos asignar uno)
async function getSupervisores() {
  const r = await fetch(`${API}/api/supervisores`);
  if (!r.ok) throw new Error(`Supervisores: HTTP ${r.status} - ${await r.text()}`);
  const list = await r.json();
  return Array.isArray(list) ? list : [];
}

// Crea un expediente vía tu API
async function crearExpediente(payload) {
  const r = await fetch(`${API}/api/expedientes`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!r.ok) {
    let txt = "";
    try { txt = await r.text(); } catch {}
    throw new Error(`POST /api/expedientes -> HTTP ${r.status}: ${txt}`);
  }
  return r.json();
}

function numeroExpediente(tipoNombre, estId) {
  // Genera un número legible: AP-<idEst>-<aaaammdd>-<hhmmss>
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const ss = String(now.getSeconds()).padStart(2, "0");

  const pref = (tipoNombre || "TRAMITE").trim().toUpperCase().slice(0, 3).replace(/[^A-Z0-9]/g, "");
  return `${pref}-${estId}-${y}${m}${d}-${hh}${mm}${ss}`;
}

async function main() {
  console.log("Sembrando expedientes de ejemplo…");

  // 1) Trae establecimientos
  const establecimientos = await getEstablecimientos(NUM_ESTABLECIMIENTOS);
  if (!establecimientos.length) {
    console.log("No hay establecimientos para asociar. Crea algunos primero.");
    return;
  }
  console.log(`Tomando ${establecimientos.length} establecimientos…`);

  // 2) Catálogo de tipos de expediente
  const { list: tipos, byName: tiposByName } = await getTiposExpediente();
  if (!tipos.length) {
    console.log("No hay tipos de expediente en catálogo. Crea al menos uno en la tabla tipo_expediente.");
    return;
  }

  // Intentamos usar nombres si existen; si no, tomaremos el primero del catálogo
  const tipoAperturaId   = tiposByName.get("apertura")   ?? tipos[0].id;
  const tipoRenovacionId = tiposByName.get("renovación") ?? tiposByName.get("renovacion") ?? tipos[0].id;
  const tipoTrasladoId   = tiposByName.get("traslado")   ?? tipos[0].id;

  // 3) Supervisores (para depto Guatemala, si los hay)
  const supervisores = await getSupervisores();
  const supervisorIdOpcional = supervisores.length ? supervisores[0].id : null;

  let ok = 0, fail = 0;

  for (const est of establecimientos) {
    // Por cada establecimiento creamos 2 expedientes:
    //   - 1 “en trámite” (sin licencia)
    //   - 1 “con licencia” (con fechas y número)

    // Expediente en trámite
    const tipoId1 = tipoAperturaId;
    const fecha1  = randomPastDate(60); // fecha_solicitud en los últimos ~2 meses
    const payload1 = {
      numero_expediente: numeroExpediente("Apertura", est.id),
      fecha_solicitud: fecha1,
      tipo_id: Number(tipoId1),
      establecimiento_id: Number(est.id),
      // si está en Dpto Guatemala y existe supervisor, lo asignamos
      supervisor_id: (est.departamento || "").trim().toLowerCase() === DEPARTAMENTO_REQUIERE_SUP.toLowerCase()
        ? supervisorIdOpcional
        : null,
      // sin licencia aún:
      fecha_emision_licencia: null,
      numero_licencia: null,
      fecha_vencimiento: null,
    };

    try {
      await crearExpediente(payload1);
      ok++;
      console.log(`✔ Expediente en trámite creado para est ${est.id}`);
    } catch (e) {
      fail++;
      console.warn(`✖ Error creando expediente en trámite para est ${est.id}:`, e.message);
    }

    // Expediente con licencia
    const tipoId2 = tipoRenovacionId ?? tipoTrasladoId;
    const fecha2  = randomPastDate(120);
    const fechaEmision = addDays(fecha2, 15);
    const fechaVence   = addDays(fechaEmision, 365);

    const payload2 = {
      numero_expediente: numeroExpediente("Renovación", est.id),
      fecha_solicitud: fecha2,
      tipo_id: Number(tipoId2),
      establecimiento_id: Number(est.id),
      supervisor_id: (est.departamento || "").trim().toLowerCase() === DEPARTAMENTO_REQUIERE_SUP.toLowerCase()
        ? supervisorIdOpcional
        : null,
      fecha_emision_licencia: fechaEmision,
      numero_licencia: `LIC-${String(est.id).padStart(5, "0")}-${new Date().getFullYear()}`,
      fecha_vencimiento: fechaVence,
    };

    try {
      await crearExpediente(payload2);
      ok++;
      console.log(`✔ Expediente con licencia creado para est ${est.id}`);
    } catch (e) {
      fail++;
      console.warn(`✖ Error creando expediente con licencia para est ${est.id}:`, e.message);
    }

    // respirito ligero para no saturar
    await sleep(120);
  }

  console.log(`\nListo. Expedientes creados: OK=${ok}, Errores=${fail}`);
}

main().catch(err => {
  console.error("Fallo en seed_expedientes:", err);
  process.exit(1);
});
