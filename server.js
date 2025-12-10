import bcrypt from "bcryptjs";
import express from "express";

import sqlite3 from "sqlite3";
import { open } from "sqlite";


import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import jwt from "jsonwebtoken";   
import multer from "multer";


const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SECRET_KEY = "draces_secret_key";





// Crear carpeta si no existe
const uploadDir = path.join(__dirname, "uploads/supervision");
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, uploadDir);
  },
  filename: function (req, file, cb) {
    const unique = Date.now() + "-" + Math.round(Math.random() * 1e9);
    const ext = path.extname(file.originalname);
    cb(null, unique + ext);
  },
});

export const upload = multer({ storage });



// ====== Ruta del archivo de BD ======
const DB_FILE = path.join(__dirname, "draces.db");
console.log("[DB] File:", DB_FILE, fs.existsSync(DB_FILE) ? "(existe)" : "(NO existe)");

// ====== Conexión SQLite síncrona (API callbacks) ======
const db = new sqlite3.Database(DB_FILE);

// Activa claves foráneas e índices APENAS después de crear `db`
db.serialize(() => {
  db.run("PRAGMA foreign_keys = ON");

  // Limpieza de índices obsoletos (por si existen en la BD)
  db.run(`DROP INDEX IF EXISTS idx_exp_estado`);

  // Índices de establecimiento (se mantienen)
  db.run(`CREATE INDEX IF NOT EXISTS idx_estab_nombre       ON establecimiento(nombre)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_estab_propietario  ON establecimiento(propietario)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_estab_direccion    ON establecimiento(direccion)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_estab_tipo         ON establecimiento(tipo_establecimiento)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_estab_depto        ON establecimiento(departamento_id)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_estab_muni         ON establecimiento(municipio_id)`);

  // Índices de expediente (actualizados al nuevo esquema)
  db.run(`CREATE INDEX IF NOT EXISTS idx_exp_numero         ON expediente(numero_expediente)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_exp_fecha          ON expediente(fecha_solicitud)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_exp_estab          ON expediente(establecimiento_id)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_exp_tipo           ON expediente(tipo_id)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_exp_estado_actual  ON expediente(estado_actual_id)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_exp_requiere       ON expediente(requiere_supervision)`);
});

// ====== App Express ======
const app = express();
app.use(express.json());

// 🔓 CORS manual para permitir peticiones desde cualquier origen (localhost o 192.168.x.x)
app.use((req, res, next) => {
  const origin = req.headers.origin;

  app.use("/uploads", express.static(path.join(__dirname, "uploads")));

  if (origin) {
    // Devolvemos exactamente el origen que nos está llamando
    res.header("Access-Control-Allow-Origin", origin);
    res.header("Vary", "Origin");
  }

  res.header("Access-Control-Allow-Credentials", "true");
  res.header(
    "Access-Control-Allow-Methods",
    "GET,POST,PUT,PATCH,DELETE,OPTIONS"
  );
  res.header(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization"
  );

  // Responder las preflight (OPTIONS) del navegador
  if (req.method === "OPTIONS") {
    return res.sendStatus(200);
  }

  next();
});




function nowGuatemala() {
  const ms = Date.now() - 6 * 60 * 60 * 1000; // UTC-6
  return new Date(ms).toISOString().slice(0, 19).replace("T", " ");
}



const loginHandler = async (req, res) => {
  try {
    const username = (req.body?.username || "").trim();
    const password = (req.body?.password || "").trim();

    if (!username || !password) {
      return res.status(400).json({ error: "Faltan credenciales" });
    }

    const user = await db.get(
      "SELECT * FROM usuario WHERE username = ? COLLATE NOCASE",
      [username]
    );

    if (!user) return res.status(401).json({ error: "Usuario o clave inválidos" });
    if (Number(user.activo) === 0)
      return res.status(403).json({ error: "Usuario inactivo" });

    const stored = String(user.password || "");
    let ok = false;

    if (stored.startsWith("$2")) {
      ok = await bcrypt.compare(password, stored);
    } else {
      ok = password === stored;
    }

    if (!ok) return res.status(401).json({ error: "Usuario o clave inválidos" });

    return res.json({
      token: "fake-token",
      user: { id: user.id, username: user.username, rol: user.rol },
    });
  } catch (e) {
    console.error("Login error:", e);
    return res.status(500).json({ error: "Error interno" });
  }
};



// ====== Helpers promisificados sobre `db` (para await/async si prefieres) ======
const dbAll = (sql, params = []) =>
  new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows)));
  });

const dbGet = (sql, params = []) =>
  new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row)));
  });

const dbRun = (sql, params = []) =>
  new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) reject(err);
      else resolve(this); // this.lastID, this.changes
    });
  });

// ===== Detalle de expediente (expediente + establecimiento + historial) =====
function getDetalleExpediente(expId, cb) {
  (async () => {
    try {
      // 1) Datos del expediente + establecimiento
      const expRow = await dbGet(
        `
        SELECT
          e.id                    AS expediente_id,
          e.numero_expediente,
          e.fecha_solicitud,
          e.tipo_id,
          te.nombre              AS tipo_expediente,
          e.establecimiento_id,
          e.estado_actual_id,
          es.nombre              AS estado_actual,
          e.requiere_supervision,
          e.creado_por,

          est.codigo             AS est_codigo,
          est.codigo_anterior    AS est_codigo_anterior,
          est.nombre             AS est_nombre,
          est.tipo_establecimiento,
          est.propietario,
          est.representante_legal,
          est.profesional_responsable,
          est.direccion,
          est.zona,
          d.nombre               AS departamento,
          m.nombre               AS municipio
        FROM expediente e
        JOIN establecimiento   est ON est.id = e.establecimiento_id
        LEFT JOIN tipo_expediente   te  ON te.id  = e.tipo_id
        LEFT JOIN expediente_estado es  ON es.id  = e.estado_actual_id
        LEFT JOIN departamento      d   ON d.id   = est.departamento_id
        LEFT JOIN municipio         m   ON m.id   = est.municipio_id
        WHERE e.id = ?
        `,
        [expId]
      );

      if (!expRow) {
        cb(null, null);
        return;
      }

      // 2) Historial del expediente
// 2) Historial del expediente
        const hist = await dbAll(
          `
          SELECT
            h.id,
            h.fecha,
            h.observacion,
            h.usuario,
            es.nombre AS estado,

            -- 👇 Enlazamos (si existe) la ÚLTIMA supervisión del expediente
            s.id              AS supervision_id,
            s.numero_supervision
          FROM expediente_historial_new h
          JOIN expediente_estado es ON es.id = h.estado_id
          LEFT JOIN supervisiones s
            ON s.id = (
              SELECT s2.id
              FROM supervisiones s2
              WHERE s2.expediente_id = h.expediente_id
              ORDER BY s2.fecha_supervision DESC, s2.id DESC
              LIMIT 1
            )
          WHERE h.expediente_id = ?
          ORDER BY h.fecha ASC, h.id ASC
          `,
          [expId]
        );


      // 3) Armar objeto de respuesta
      const detalle = {
        expediente: {
          id: expRow.expediente_id,
          numero_expediente: expRow.numero_expediente,
          fecha_solicitud: expRow.fecha_solicitud,
          tipo_id: expRow.tipo_id,
          tipo_expediente: expRow.tipo_expediente,
          estado_actual_id: expRow.estado_actual_id,
          estado_actual: expRow.estado_actual,
          requiere_supervision: !!expRow.requiere_supervision,
          creado_por: expRow.creado_por,
        },
        establecimiento: {
          id: expRow.establecimiento_id,
          codigo: expRow.est_codigo,
          codigo_anterior: expRow.est_codigo_anterior,
          nombre: expRow.est_nombre,
          tipo_establecimiento: expRow.tipo_establecimiento,
          propietario: expRow.propietario,
          representante_legal: expRow.representante_legal,
          profesional_responsable: expRow.profesional_responsable,
          direccion: expRow.direccion,
          zona: expRow.zona,
          departamento: expRow.departamento,
          municipio: expRow.municipio,
        },
        historial: hist,
      };

      cb(null, detalle);
    } catch (e) {
      cb(e);
    }
  })();
}





// ===== JWT AUTH =====
const JWT_SECRET = process.env.JWT_SECRET || "draces-secret-key";
const JWT_EXPIRES_IN = "8h";


function signToken(payload) {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN });
}

function getTokenFromHeader(req) {
  const h = req.headers?.authorization || req.headers?.Authorization;
  if (!h) return null;
  const parts = String(h).split(" ");
  if (parts.length === 2 && /^Bearer$/i.test(parts[0])) return parts[1];
  return null;
}

// ==== MIDDLEWARES DE AUTENTICACIÓN Y ROLES ====

// ==== AUTENTICACIÓN ====

function requireAuth(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: "NO_AUTH" });
  }
  next();
}

// verificación de roles

function requireRole(...rolesPermitidos) {
  const permitidosNorm = rolesPermitidos.map((r) =>
    String(r).toLowerCase()
  );

  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: "NO_AUTH" });
    }

    const rolUser = String(req.user.rol || "").toLowerCase();

    if (!permitidosNorm.includes(rolUser)) {
      return res.status(403).json({ error: "FORBIDDEN" });
    }

    next();
  };
}



// ===============================================
//  JWT Middleware para poblar req.user
// ===============================================
app.use((req, res, next) => {
  const token = getTokenFromHeader(req);

  if (!token) {
    req.user = null;
    return next();
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded; 
    return next();
  } catch (err) {
    console.error("JWT inválido:", err.message);
    req.user = null;
    return next();
  }
});




// ===== LOGIN (único) =====
app.post("/api/auth/login", async (req, res) => {
  try {
    const { username, password } = req.body || {};
    if (!username || !password) {
      return res.status(400).json({ error: "Faltan credenciales" });
    }

    const row = await dbGet(
      `SELECT u.id, u.username, u.password, u.activo, u.rol_id,
              r.nombre AS rol_nombre
       FROM usuario u
       LEFT JOIN roles r ON r.id = u.rol_id
       WHERE u.username = ?`,
      [String(username).trim()]
    );

    if (!row) return res.status(401).json({ error: "Usuario o clave inválidos" });
    if (Number(row.activo) !== 1) return res.status(403).json({ error: "Usuario inactivo" });

    const ok = await bcrypt.compare(password, row.password);
    if (!ok) return res.status(401).json({ error: "Usuario o clave inválidos" });

  const userPayload = {
    id: row.id,
    username: row.username,
    // NUEVO: campos planos para usar siempre rol_id
    rol_id: row.rol_id,
    rol: row.rol_nombre || "",
    // y el objeto anidado por compatibilidad
    role: { id: row.rol_id, name: row.rol_nombre || "" },
  };

    const token = signToken(userPayload);
    return res.json({ token, user: userPayload });
  } catch (e) {
    console.error("Login error:", e);
    return res.status(500).json({ error: "Error interno" });
  }
});


// Quién soy (verifica token)
app.get("/api/me", requireAuth, (req, res) => {
  res.json({ user: req.user });
});






  // ====== Semilla de estados en expediente_estado (sin 'codigo') ======
(async () => {
  try {
    // Crea tabla si no existe (id, nombre UNIQUE, es_final)
    await dbRun(`
      CREATE TABLE IF NOT EXISTS expediente_estado (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        nombre TEXT UNIQUE NOT NULL,
        es_final INTEGER DEFAULT 0
      )
    `);

    // Inserta si faltan (idempotente por UNIQUE(nombre))
const base = [
  { nombre: "PENDIENTE_REVISAR",   es_final: 0 },
  { nombre: "SUBSANACION_1",       es_final: 0 },
  { nombre: "SUBSANACION_2",       es_final: 0 },
  { nombre: "RECHAZADO_UAA",       es_final: 1 },
  { nombre: "APROBADO_UAA",        es_final: 1 },
  { nombre: "PENDIENTE_SUPERVISAR", es_final: 0 },
  { nombre: "APRUEBA_SUPERVISION", es_final: 0 },
  { nombre: "RECHAZADO_UVMC",      es_final: 1 },
  { nombre: "LICENCIA",            es_final: 1 },
];

    for (const e of base) {
      await dbRun(
        `INSERT OR IGNORE INTO expediente_estado (nombre, es_final) VALUES (?, ?)`,
        [e.nombre, e.es_final]
      );
    }
    console.log("✓ Estados base verificados en expediente_estado");
  } catch (err) {
    console.error("Error sembrando expediente_estado:", err);
  }
})();


async function getEstadoId(nombre) {
  const row = await dbGet(`SELECT id FROM expediente_estado WHERE nombre = ?`, [nombre]);
  if (!row) throw new Error(`Estado no existe: ${codigo}`);
  return row.id;
}



// --- Helpers de normalización ---
function toNull(v) {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s === "" || s === "—" ? null : s;
}

// ====== Conexión SQLite con `open` (API Promises) para usos puntuales ======
let dbPromise = null;
async function getDb() {
  if (!dbPromise) {
    dbPromise = open({
      filename: DB_FILE,
      driver: sqlite3.Database,
    });
  }
  return dbPromise;
}

async function openDb() {
  return getDb();
}

// Limpieza de restos de 'establecimiento_old' (tabla, triggers, vistas)
async function cleanupOldArtifacts() {
  try {
    // Elimina triggers que la referencien
    const trigs = await dbAll(
      "SELECT name FROM sqlite_master WHERE type='trigger' AND sql LIKE '%establecimiento_old%'"
    );
    for (const t of trigs) {
      await dbRun(`DROP TRIGGER IF EXISTS "${t.name}"`);
    }

    // Elimina vistas que la referencien
    const views = await dbAll(
      "SELECT name FROM sqlite_master WHERE type='view' AND sql LIKE '%establecimiento_old%'"
    );
    for (const v of views) {
      await dbRun(`DROP VIEW IF EXISTS "${v.name}"`);
    }

    // Elimina la tabla si existe
    await dbRun(`DROP TABLE IF EXISTS establecimiento_old`);
    console.log("✓ Limpieza: eliminado 'establecimiento_old' y referencias.");
  } catch (e) {
    console.error("Error limpiando 'establecimiento_old':", e);
  }
}
cleanupOldArtifacts();


async function ensureExpedienteSchema() {
  const cols = await dbAll(`PRAGMA table_info(expediente)`);
  if (!cols.some(c => c.name === 'creado_por')) {
    await dbRun(`ALTER TABLE expediente ADD COLUMN creado_por TEXT`);
    await dbRun(`UPDATE expediente SET creado_por = COALESCE(creado_por, 'sistema')`);
    console.log("✔ expediente.creado_por agregado");
  }
  await dbRun(`CREATE UNIQUE INDEX IF NOT EXISTS ux_expediente_numero ON expediente(numero_expediente)`);
  console.log("✔ UNIQUE(numero_expediente) asegurado");
}
ensureExpedienteSchema().catch(console.error);

async function ensureSupervisionesSchema() {
  try {
    await dbRun(`
      CREATE UNIQUE INDEX IF NOT EXISTS ux_supervisiones_numero
      ON supervisiones(numero_supervision)
    `);
    console.log("✔ UNIQUE(supervisiones.numero_supervision) asegurado");
  } catch (e) {
    console.error("Error asegurando schema supervisiones:", e);
  }
}

ensureSupervisionesSchema().catch(console.error);






// Endpoints de debug (usan getDb)
app.get("/api/_debug/tables", async (req, res) => {
  try {
    const pdb = await getDb();
    const rows = await pdb.all(`SELECT name FROM sqlite_master WHERE type='table' ORDER BY name`);
    res.json(rows);
  } catch (e) {
    console.error("DEBUG /tables:", e);
    res.status(500).send(e.message || "Error debug tables");
  }
});

app.get("/api/_debug/columns", async (req, res) => {
  try {
    const { table } = req.query;
    if (!table) return res.status(400).send("falta ?table=");
    const pdb = await getDb();
    const rows = await pdb.all(`PRAGMA table_info(${table})`);
    res.json(rows);
  } catch (e) {
    console.error("DEBUG /columns:", e);
    res.status(500).send(e.message || "Error debug columns");
  }
});

// ---------- Rutas raíz ----------
app.get("/", (_req, res) => res.send("Hola Ministerio"));




// ---------- USUARIOS ----------

/* Listar usuarios (paginado + búsqueda) */
app.get("/api/usuarios", async (req, res) => {
  try {
    const { page = 0, pageSize = 50, sortBy = "username", sortDir = "asc", search = "" } = req.query;
    const p = Math.max(0, parseInt(page, 10) || 0);
    const s = Math.min(200, Math.max(10, parseInt(pageSize, 10) || 50));
    const byMap = { username: "u.username", rol: "u.rol", activo: "u.activo", creado_en: "u.creado_en" };
    const by  = byMap[sortBy] || "u.username";
    const dir = String(sortDir).toLowerCase() === "desc" ? "DESC" : "ASC";

    const where = [];
    const params = [];
    if (search?.trim()) {
      const like = `%${search.trim()}%`;
      where.push("(u.username LIKE ? OR u.rol LIKE ?)");
      params.push(like, like);
    }
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

    const totalRow = await dbGet(`SELECT COUNT(*) AS total FROM usuario u ${whereSql}`, params);
    const rows = await dbAll(
      `SELECT u.id, u.username, u.rol, u.activo, u.creado_en
       FROM usuario u
       ${whereSql}
       ORDER BY ${by} ${dir}
       LIMIT ? OFFSET ?`,
      [...params, s, p * s]
    );
    res.json({ rows, total: totalRow?.total || 0, page: p, pageSize: s });
  } catch (e) {
    console.error(e);
    res.status(500).send("Error listando usuarios");
  }
});

/* Crear usuario (sin vínculo a analista) */
/* Crear usuario (con rol_id ligado a tabla roles) */
app.post("/api/usuarios", async (req, res) => {
  try {
    let { username, password, rol = "analista", activo = 1 } = req.body;

    username = String(username || "").trim();
    password = String(password || "").trim();
    rol      = String(rol || "analista").trim().toLowerCase();

    if (!username || !password) {
      return res.status(400).send("Usuario y clave requeridos");
    }

    // Buscar id del rol en tabla roles
    const roleRow = await dbGet(
      `SELECT id, nombre FROM roles WHERE LOWER(nombre) = LOWER(?)`,
      [rol]
    );
    if (!roleRow) {
      return res.status(400).send(`Rol no válido: ${rol}`);
    }

    const hash = await bcrypt.hash(password, 10);

    // Guardar tanto rol (texto) como rol_id
    await dbRun(
      `INSERT INTO usuario (username, password, rol, rol_id, activo)
       VALUES (?, ?, ?, ?, ?)`,
      [username, hash, roleRow.nombre, roleRow.id, Number(!!activo)]
    );

    const rec = await dbGet(
      `SELECT id, username, rol, activo, creado_en
         FROM usuario
        WHERE username = ?`,
      [username]
    );
    res.json(rec);
  } catch (e) {
    console.error(e);
    if (String(e).includes("UNIQUE")) {
      return res.status(409).send("Usuario ya existe");
    }
    res.status(500).send("Error creando usuario");
  }
});

/* Actualizar usuario (rol/activo, y clave opcional) */
app.put("/api/usuarios/:id", async (req, res) => {
  try {
    const { id } = req.params;
    let { rol, activo, password } = req.body;

    if (password?.trim()) {
      const hash = await bcrypt.hash(password.trim(), 10);
      await dbRun(`UPDATE usuario SET password=? WHERE id=?`, [hash, id]);
    }

    if (rol != null) {
      rol = String(rol).trim().toLowerCase();

      // Buscar id del rol en tabla roles
      const roleRow = await dbGet(
        `SELECT id, nombre FROM roles WHERE LOWER(nombre) = LOWER(?)`,
        [rol]
      );
      if (!roleRow) {
        return res.status(400).send(`Rol no válido: ${rol}`);
      }

      await dbRun(
        `UPDATE usuario SET rol = ?, rol_id = ? WHERE id = ?`,
        [roleRow.nombre, roleRow.id, id]
      );
    }

    if (activo != null) {
      await dbRun(
        `UPDATE usuario SET activo=? WHERE id=?`,
        [Number(!!activo), id]
      );
    }

    const rec = await dbGet(
      `SELECT id, username, rol, activo, creado_en
         FROM usuario
        WHERE id=?`,
      [id]
    );
    res.json(rec);
  } catch (e) {
    console.error(e);
    res.status(500).send("Error actualizando usuario");
  }
});


/* Borrar usuario */
app.delete("/api/usuarios/:id", async (req, res) => {
  try {
    const { id } = req.params;
    await dbRun(`DELETE FROM usuario WHERE id=?`, [id]);
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).send("Error eliminando usuario");
  }
});

// ---------- EXPEDIENTES ----------
// LISTAR EXPEDIENTES (con analista y requiere_supervision calculado)
app.get("/api/expedientes", requireAuth, async (req, res) => {
  try {
      const {
        page = 0, pageSize = 50,
        sortBy = "fecha_solicitud", sortDir = "desc",
        search = "", estado = "", requiere = "", tipo = "",
        asignados: asignadosRaw = "",
      } = req.query;

    const asignados = String(asignadosRaw || "").toLowerCase();
    const rolName = String(req.user?.rol || req.user?.role?.name || "").toLowerCase();
    const pageN = Math.max(0, parseInt(page, 10) || 0);
    const sizeN = Math.min(200, Math.max(10, parseInt(pageSize, 10) || 50));
    const limit  = Number(sizeN);
    const offset = Number(pageN) * Number(sizeN);

const sortMap = {
  numero_expediente: "e.numero_expediente",
  fecha_solicitud:   "e.fecha_solicitud",
  tipo:              "te.nombre",
  establecimiento:   "est.nombre",
  estado:            "es.nombre",
  analista:          "e.creado_por",
  est_codigo:        "est.codigo_anterior",       // (anterior)
  est_tipo:          "est.tipo_establecimiento",
  codigo:            "est.codigo",                // 👈 NUEVO (código nuevo)
  codigo_establecimiento: "est.codigo"           // 👈 alias alternativo por si lo usas en el front
};


    const by  = sortMap[sortBy] || "e.fecha_solicitud";
    const dir = String(sortDir).toLowerCase() === "asc" ? "ASC" : "DESC";

    const where = [];
    const params = [];

if ((search || "").trim()) {
  const s = `%${search}%`;

  where.push(`(
    e.numero_expediente LIKE ? OR              -- Nº expediente
    est.codigo LIKE ? OR                       -- código nuevo
    est.codigo_anterior LIKE ? OR              -- código anterior
    LOWER(est.nombre) LIKE LOWER(?) OR         -- nombre establecimiento
    LOWER(te.nombre)  LIKE LOWER(?) OR         -- tipo de expediente
    LOWER(es.nombre)  LIKE LOWER(?) OR         -- estado
    LOWER(e.creado_por) LIKE LOWER(?) OR       -- valor crudo creado_por
    LOWER(COALESCE(u.username, '')) LIKE LOWER(?) OR   -- analista (usuario)
    LOWER(COALESCE(sup.username, '')) LIKE LOWER(?)    -- supervisor asignado
  )`);

  params.push(s, s, s, s, s, s, s, s, s);
}


    if ((estado || "").trim()) {
      where.push(`LOWER(es.nombre) LIKE LOWER(?)`);
      params.push(`%${estado}%`);
    }

    if ((tipo || "").trim()) {
      const tipoNum = Number(tipo);
      if (Number.isFinite(tipoNum) && String(tipo).trim() !== "") {
        where.push(`te.id = ?`);
        params.push(tipoNum);
      } else {
        where.push(`LOWER(te.nombre) LIKE LOWER(?)`);
        params.push(`%${tipo}%`);
      }
    }

    // requiere_supervision: TRUE si depto == 'GUATEMALA' (ignorando espacios/mayúsculas)
    if (requiere === "0" || requiere === "1") {
      where.push(`CASE WHEN UPPER(TRIM(d.nombre)) = 'GUATEMALA' THEN 1 ELSE 0 END = ?`);
      params.push(Number(requiere));
    }

        // Si el usuario es SUPERVISOR y usa el parámetro "asignados":
    //  - asignados = "pendientes" o "1"  -> solo PENDIENTE_SUPERVISAR
    //  - asignados = "todos"             -> todos los estados asignados
    if (
      asignados &&                         // hay algún valor
      req.user &&
      String(req.user.rol || "").toLowerCase() === "supervisor"
    ) {
      // siempre filtra por supervisor logueado
      where.push("e.supervisor_id = ?");
      params.push(req.user.id);

      // si pide solo pendientes, filtramos también por estado
      if (asignados === "pendientes" || asignados === "1") {
        where.push("es.nombre = 'PENDIENTE_SUPERVISAR'");
      }
      // si asignados = "todos" -> no agregamos filtro de estado
    }

        // --- requiere_supervision (Guatemala) ---
    if (requiere === "0" || requiere === "1") {
      where.push(`CASE WHEN UPPER(TRIM(d.nombre)) = 'GUATEMALA' THEN 1 ELSE 0 END = ?`);
      params.push(Number(requiere));
    }

    // --- filtros especiales para SUPERVISOR (asignados) ---
    if (
      asignados &&
      req.user &&
      String(req.user.rol || "").toLowerCase() === "supervisor"
    ) {
      where.push("e.supervisor_id = ?");
      params.push(req.user.id);

      if (asignados === "pendientes" || asignados === "1") {
        where.push("es.nombre = 'PENDIENTE_SUPERVISAR'");
      }
    }

    // 🔒 NUEVO: cuando el Coordinador_UVMC ve expedientes que requieren supervisión
    //           sólo mostramos los que YA están en flujo de supervisión
    //           (es decir, ya pasaron por APROBADO_UAA).
    if (requiere === "1" && rolName.includes("coordinador_uvmc","Supervisor")) {
      where.push(`
        es.nombre IN (
          'PENDIENTE_SUPERVISAR',
          'APRUEBA_SUPERVISION',
          'EN_PLAZO_UVMC',
          'EN_REVISION_UVMC',
          'RECHAZADO_UVMC',
          'LICENCIA'
        )
      `);
    }

    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

    const totalRow = await dbGet(
      `SELECT COUNT(*) AS total
       FROM expediente e
       LEFT JOIN establecimiento   est ON est.id = e.establecimiento_id
       LEFT JOIN tipo_expediente   te  ON te.id  = e.tipo_id
       LEFT JOIN expediente_estado es  ON es.id  = e.estado_actual_id
       LEFT JOIN departamento      d   ON d.id   = est.departamento_id
       ${whereSql}`,
      params
    );
    const total = totalRow?.total || 0;

    const rows = await dbAll(
      `SELECT
         e.id,
         e.numero_expediente,
         DATE(e.fecha_solicitud)                          AS fecha_solicitud,
         te.nombre                                        AS tipo,
         est.nombre                                       AS establecimiento,

         COALESCE(est.codigo_anterior, '')                AS est_codigo,
         COALESCE(est.codigo, '')                         AS codigo,
         COALESCE(est.tipo_establecimiento, '')           AS est_tipo,
         COALESCE(est.direccion, '')                      AS direccion,
         COALESCE(est.zona, '')                           AS zona,
         COALESCE(est.propietario, '')                    AS propietario,
         COALESCE(m.nombre, '')                           AS municipio,
         COALESCE(d.nombre, '')                           AS departamento,
         COALESCE(sup.username, '')                       AS supervisor,

         ultAprob.fecha_aprobado                          AS fecha_aprobado,
         CASE
           WHEN ultAprob.fecha_aprobado IS NULL THEN NULL
           ELSE CAST(julianday('now') - julianday(ultAprob.fecha_aprobado) AS INTEGER)
         END                                              AS dias_desde_aprobado,

         es.nombre                                        AS estado,
         COALESCE(u.username, e.creado_por)               AS analista,
         CASE
           WHEN UPPER(TRIM(d.nombre)) = 'GUATEMALA' THEN 1
           ELSE 0
         END                                              AS requiere_supervision
       FROM expediente e
       LEFT JOIN establecimiento   est ON est.id = e.establecimiento_id
       LEFT JOIN tipo_expediente   te  ON te.id  = e.tipo_id
       LEFT JOIN expediente_estado es  ON es.id  = e.estado_actual_id
       LEFT JOIN departamento      d   ON d.id   = est.departamento_id
       LEFT JOIN municipio         m   ON m.id   = est.municipio_id
       LEFT JOIN usuario           sup ON sup.id = e.supervisor_id
       LEFT JOIN usuario u
              ON  (CAST(e.creado_por AS INTEGER) = u.id
                   OR e.creado_por = u.username)
       LEFT JOIN (
         SELECT
           eh.expediente_id,
           MAX(eh.fecha) AS fecha_aprobado
         FROM expediente_historial_new eh
         JOIN expediente_estado es2
           ON es2.id = eh.estado_id
         WHERE es2.nombre = 'APROBADO_UAA'
         GROUP BY eh.expediente_id
       ) AS ultAprob
         ON ultAprob.expediente_id = e.id
       ${whereSql}
       ORDER BY ${by} ${dir}
       LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );



    res.json({ rows, total, page: pageN, pageSize: sizeN });
  } catch (e) {
    console.error("GET /api/expedientes error:", e);
    res.status(500).json({ error: "Error listando expedientes", detalle: String(e) });
  }
});

// ============================================================
//  RESUMEN: expedientes pendientes de supervisión para el SUPERVISOR
// ============================================================
app.get("/api/expedientes/pendientes-supervisor", requireAuth, async (req, res) => {
  try {
    const roleName = String(req.user?.rol || req.user?.role?.name || "").toLowerCase();

    // Si no es supervisor, devolvemos 0
    if (!roleName.includes("supervisor")) {
      return res.json({ total: 0 });
    }

    const db = await openDb();

    const row = await db.get(
      `
        SELECT COUNT(*) AS total
        FROM expediente e
        JOIN expediente_estado es ON es.id = e.estado_actual_id
        WHERE es.nombre = 'PENDIENTE_SUPERVISAR'
          AND e.supervisor_id = ?
      `,
      [req.user.id]  // id del usuario logueado (supervisor)
    );

    res.json({ total: row?.total || 0 });
  } catch (err) {
    console.error("GET /api/expedientes/pendientes-supervisor error:", err);
    res.status(500).json({ error: "Error obteniendo pendientes del supervisor" });
  }
});


// ============================================================
//  RESUMEN: expedientes del analista pendientes de revisar
// ============================================================
app.get("/api/expedientes/pendientes-analista", requireAuth, async (req, res) => {
  try {
    // Si NO es analista, devolvemos 0 y ya
    const roleName = String(req.user?.rol || req.user?.role?.name || "").toLowerCase();
    if (!roleName.includes("analista")) {
      return res.json({ total: 0 });
    }

    const db = await openDb();

    const row = await db.get(
      `
        SELECT COUNT(*) AS total
        FROM expediente e
        JOIN expediente_estado es ON es.id = e.estado_actual_id
        WHERE es.nombre = 'PENDIENTE_REVISAR'
          AND LOWER(e.creado_por) = LOWER(?)
      `,
      [req.user.username]
    );

    res.json({ total: row?.total || 0 });
  } catch (err) {
    console.error("GET /api/expedientes/pendientes-analista error:", err);
    res.status(500).json({ error: "Error obteniendo pendientes del analista" });
  }
});


app.get("/api/expedientes/:id", (req, res) => {
  const id = Number(req.params.id);
  getDetalleExpediente(id, (err, data) => {
    if (err) return res.status(500).json({ error: err.message });
    if (!data) return res.status(404).json({ error: "No encontrado" });
    res.json(data);
  });
});

app.put(
  "/api/expedientes/:id/asignar",
  requireAuth,
  requireRole("Coordinador_UVMC", "admin"),
  async (req, res) => {
    const expId = Number(req.params.id);
    const { supervisor_id, cambiarEstado } = req.body || {};

    try {
      if (!expId || !supervisor_id) {
        return res.status(400).json({
          error: "Datos incompletos",
          detalle: "Faltan expediente_id o supervisor_id",
        });
      }

      const expEstado = await dbGet(
        `SELECT ee.nombre AS estado
           FROM expediente e
           LEFT JOIN expediente_estado ee ON ee.id = e.estado_actual_id
          WHERE e.id = ?`,
        [expId]
      );

      const estadoActual = String(expEstado?.estado || "").toUpperCase();
      if (estadoActual === "APRUEBA_SUPERVISION") {
        return res.status(400).json({
          error: "No permitido",
          detalle:
            "No se puede cambiar el supervisor de un expediente que ya fue supervisado.",
        });
      }      

      // 1) Verificar expediente
      const exp = await dbGet(
        `SELECT e.id, e.numero_expediente, e.estado_actual_id,
                e.requiere_supervision,
                est.id AS establecimiento_id,
                d.nombre AS departamento
           FROM expediente e
           JOIN establecimiento est ON est.id = e.establecimiento_id
           LEFT JOIN departamento d ON d.id = est.departamento_id
          WHERE e.id = ?`,
        [expId]
      );

      if (!exp) {
        return res.status(404).json({
          error: "No encontrado",
          detalle: "El expediente no existe",
        });
      }

      // 2) Verificar supervisor (tabla usuario + rol Supervisor)
      const sup = await dbGet(
        `SELECT u.id, u.username,
                COALESCE(r.nombre, u.rol) AS rol
           FROM usuario u
           LEFT JOIN roles r ON r.id = u.rol_id
          WHERE u.id = ?`,
        [supervisor_id]
      );

      if (!sup) {
        return res.status(400).json({
          error: "Supervisor inválido",
          detalle: "El supervisor no existe",
        });
      }

      const rolSup = String(sup.rol || "").toLowerCase();
      if (rolSup !== "supervisor") {
        return res.status(400).json({
          error: "Rol incorrecto",
          detalle: "El usuario seleccionado no tiene rol Supervisor",
        });
      }

      // 3) Estado PENDIENTE_SUPERVISAR (solo si se pide cambiar)
      let nuevoEstadoId = null;
      if (cambiarEstado) {
        const estPend = await dbGet(
          `SELECT id
             FROM expediente_estado
            WHERE nombre = 'PENDIENTE_SUPERVISAR'
            LIMIT 1`
        );
        if (!estPend) {
          return res.status(500).json({
            error: "Estado faltante",
            detalle:
              "No existe el estado 'PENDIENTE_SUPERVISAR' en expediente_estado",
          });
        }
        nuevoEstadoId = estPend.id;
      }

      const usuarioAccion = req.user?.username || "sistema";

      // 4) Transacción
      await dbRun("BEGIN");

      // 4.1) Guardar supervisor asignado + estado (si aplica)
      if (nuevoEstadoId) {
        await dbRun(
          `UPDATE expediente
              SET supervisor_id = ?,
                  estado_actual_id = ?
            WHERE id = ?`,
          [sup.id, nuevoEstadoId, expId]
        );
      } else {
        await dbRun(
          `UPDATE expediente
              SET supervisor_id = ?
            WHERE id = ?`,
          [sup.id, expId]
        );
      }

      // 4.2) Historial
      const estadoHistorialId = nuevoEstadoId || exp.estado_actual_id;
      await dbRun(
        `INSERT INTO expediente_historial_new
           (expediente_id, estado_id, observacion, usuario, fecha)
         VALUES (?, ?, ?, ?, datetime('now','localtime'))`,
        [
          expId,
          estadoHistorialId,
          `Supervisor asignado: ${sup.username}`,
          usuarioAccion,
        ]
      );

      await dbRun("COMMIT");

      // 5) Respuesta
      return res.json({
        ok: true,
        expediente_id: expId,
        numero_expediente: exp.numero_expediente,
        supervisor: sup.username,
        estado: nuevoEstadoId ? "PENDIENTE_SUPERVISAR" : undefined,
      });
    } catch (e) {
      try {
        await dbRun("ROLLBACK");
      } catch {}
      console.error("PUT /api/expedientes/:id/asignar error:", e);
      return res.status(500).json({
        error: "Error asignando supervisor",
        detalle: String(e),
      });
    }
  }
);



// =======================================
// CREAR EXPEDIENTE (digital / físico)
// =======================================
app.post(
  "/api/expedientes",
  requireAuth,
  requireRole("analista", "admin","Coordinador_UAA"),
  async (req, res) => {
 const {
      numero_expediente,     // opcional, para compatibilidad
      fecha_solicitud,
      tipo_id,
      establecimiento_id,
      procedencia,           // "digital" | "fisico"
      numero_digital,        // para procedencia = "digital"
      anio,                  // para procedencia = "fisico"

      // 🔹 cambios propuestos de MODIFICACIÓN
      mod_nombre,
      mod_representante_legal,
      mod_profesional_responsable,

      // 🔹 cambios propuestos de TRASLADO
      tras_direccion,
      tras_zona,
      tras_departamento_id,
      tras_municipio_id,
    } = req.body || {};

    try {
      // 1) Normalizar datos básicos
      const fecha  = String(fecha_solicitud || "").slice(0, 10); // YYYY-MM-DD
      const tipoId = Number(tipo_id);
      const estId  = Number(establecimiento_id);

      if (!fecha || !tipoId || !estId) {
        return res.status(400).json({
          error: "Datos incompletos",
          detalle: "Faltan fecha_solicitud, tipo_id o establecimiento_id.",
        });
      }

      const creadoPor =
        req.user?.username || String(req.user?.id || "") || "sistema";

      // procedencia normalizada
      const origen =
        (procedencia || "").toLowerCase() === "digital"
          ? "digital"
          : (procedencia || "").toLowerCase() === "fisico"
          ? "fisico"
          : "";

      // 2) Resolver número final del expediente
      let numeroFinal = String(numero_expediente || "").trim();

      // 2.1) Sistema digital: DRACES-[numero_digital]
      if (!numeroFinal && origen === "digital") {
        const nd = String(numero_digital || "").trim();
        if (!nd) {
          return res.status(400).json({
            error: "Datos incompletos",
            detalle:
              "Falta el número generado por el sistema digital para la procedencia 'digital'.",
          });
        }
        numeroFinal = nd.toUpperCase().startsWith("DRACES-")
          ? nd
          : `DRACES-${nd}`;
      }

      // 2.2) Expediente físico: [correlativo]-[año]
      if (!numeroFinal && origen === "fisico") {
        const anioInt = Number(anio) || new Date().getFullYear();

        // Último correlativo físico del año (que NO sea DRACES-)
        const row = await dbGet(
          `
          SELECT numero_expediente
            FROM expediente
           WHERE numero_expediente LIKE '%-' || ?
             AND numero_expediente NOT LIKE 'DRACES-%'
           ORDER BY
             CAST(substr(
                    numero_expediente,
                    1,
                    instr(numero_expediente, '-') - 1
                  ) AS INTEGER) DESC
           LIMIT 1
        `,
          [anioInt]
        );

        let correlativo = 1;
        if (row?.numero_expediente) {
          const pref = row.numero_expediente.split("-")[0];
          const n = parseInt(pref, 10);
          if (!Number.isNaN(n)) correlativo = n + 1;
        }

        numeroFinal = `${correlativo}-${anioInt}`;
      }

      // 2.3) Si aún no hay número → error
      if (!numeroFinal) {
        return res.status(400).json({
          error: "Datos incompletos",
          detalle:
            "Falta el número de expediente o la información suficiente para generarlo.",
        });
      }

      // 3) Determinar si requiere supervisión (Depto. Guatemala)
      const estRow = await dbGet(
        `SELECT d.nombre AS departamento
           FROM establecimiento est
           LEFT JOIN departamento d ON d.id = est.departamento_id
          WHERE est.id = ?`,
        [estId]
      );

      const requiere_supervision =
        estRow &&
        estRow.departamento &&
        estRow.departamento.toUpperCase().trim() === "GUATEMALA"
          ? 1
          : 0;

      // 4) Estado inicial PENDIENTE_REVISAR
      const estado = await dbGet(
        `SELECT id FROM expediente_estado WHERE nombre = ?`,
        ["PENDIENTE_REVISAR"]
      );

      if (!estado) {
        return res.status(500).json({
          error:
            "No existe el estado PENDIENTE_REVISAR en la tabla expediente_estado.",
        });
      }

      // 5) Insert en expediente + historial
      await dbRun("BEGIN");

      const r = await dbRun(
        `INSERT INTO expediente
           (numero_expediente,
            fecha_solicitud,
            tipo_id,
            establecimiento_id,
            estado_actual_id,
            requiere_supervision,
            creado_por,
            supervisor_id,
            mod_nombre,
            mod_representante_legal,
            mod_profesional_responsable,
            tras_direccion,
            tras_zona,
            tras_departamento_id,
            tras_municipio_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
        [
          numeroFinal,
          fecha,
          tipoId,
          estId,
          estado.id,
          requiere_supervision,
          creadoPor,

          // cambios de MODIFICACIÓN (pueden venir null)
          mod_nombre || null,
          mod_representante_legal || null,
          mod_profesional_responsable || null,

          // cambios de TRASLADO (pueden venir null)
          tras_direccion || null,
          tras_zona || null,
          tras_departamento_id || null,
          tras_municipio_id || null,
        ]
      );

      const expedienteId = r.lastID;
      const fechaHist   = nowGuatemala(); // "YYYY-MM-DD HH:MM:SS"

      await dbRun(
        `INSERT INTO expediente_historial_new
           (expediente_id, estado_id, fecha, observacion, usuario)
         VALUES (?, ?, ?, ?, ?)`,
        [
          expedienteId,
          estado.id,
          fechaHist,
          "CREACION",
          creadoPor,
        ]
      );

      await dbRun("COMMIT");

      const creado = await dbGet(
        `SELECT * FROM expediente WHERE id = ?`,
        [expedienteId]
      );

      return res.status(201).json(creado);
    } catch (e) {
      try {
        await dbRun("ROLLBACK");
      } catch (_) {}

      console.error("Error creando expediente:", e);

      // 🟢 Mensaje bonito cuando el número de expediente está duplicado
      if (e && e.code === "SQLITE_CONSTRAINT") {
        const msg = String(e.message || "");

        // cubrimos tanto el índice como el nombre de la columna
        if (
          msg.includes("ux_expediente_numero") ||
          msg.includes("expediente.numero_expediente") ||
          msg.includes("numero_expediente")
        ) {
          return res.status(400).json({
            error:
              "Ya existe un expediente con este número.",
          });
        }
      }

      // cualquier otro error cae aquí
      return res.status(500).json({
        error: "Error creando expediente en el servidor.",
      });
    }


  }
);

(async () => {
  try {
    const ucount = await dbGet("SELECT COUNT(*) AS n FROM usuario");
    console.log("➡ Usuarios en DB:", ucount?.n);
  } catch (e) {
    console.error("No pude contar usuarios:", e);
  }
})();




// Tipos de expediente (catálogo simple)
app.get("/api/tipos-expediente", async (_req, res) => {
  try {
    const rows = await dbAll(`SELECT id, nombre FROM tipo_expediente ORDER BY id`);
    res.json(rows);
  } catch (e) {
    console.error("GET /api/tipos-expediente", e);
    res.status(500).json({ error: "Error listando tipos de expediente" });
  }
});

// ---------- SUPERVISORES ----------

// Listar
app.get("/api/supervisores", (_req, res) => {
  db.all(`SELECT id, codigo, nombre FROM supervisor ORDER BY nombre`, [], (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});

// Generar código automático tipo SUP0001, SUP0002, ...
function generarCodigoSupervisor(cb) {
  const sql = `SELECT COALESCE(MAX(CAST(SUBSTR(codigo, 4) AS INTEGER)), 0) + 1 AS nextnum FROM supervisor`;
  db.get(sql, [], (err, row) => {
    if (err) return cb(err);
    const n = row.nextnum;
    const codigo = "SUP" + String(n).padStart(4, "0");
    cb(null, codigo);
  });
}

// Crear (solo nombre; código lo genera el servidor)
app.post("/api/supervisores", (req, res) => {
  const { nombre } = req.body;
  if (!nombre || !nombre.trim()) {
    return res.status(400).json({ error: "nombre requerido" });
  }
  generarCodigoSupervisor((e, codigo) => {
    if (e) return res.status(500).json({ error: e.message });
    db.run(`INSERT INTO supervisor (codigo, nombre) VALUES (?, ?)`, [codigo, nombre.trim()], function (err2) {
      if (err2) return res.status(500).json({ error: err2.message });
      res.json({ id: this.lastID, codigo, nombre: nombre.trim() });
    });
  });
});

// Editar nombre
app.put("/api/supervisores/:id", (req, res) => {
  const id = Number(req.params.id);
  const { nombre } = req.body;
  if (!nombre || !nombre.trim()) {
    return res.status(400).json({ error: "nombre requerido" });
  }
  db.run(`UPDATE supervisor SET nombre = ? WHERE id = ?`, [nombre.trim(), id], function (err) {
    if (err) return res.status(500).json({ error: err.message });
    if (this.changes === 0) return res.status(404).json({ error: "No encontrado" });
    db.get(`SELECT id, codigo, nombre FROM supervisor WHERE id = ?`, [id], (e2, row) => {
      if (e2) return res.status(500).json({ error: e2.message });
      res.json(row);
    });
  });
});

// Borrar (si no está en uso)
app.delete("/api/supervisores/:id", (req, res) => {
  const id = Number(req.params.id);
  const checkSql = `
    SELECT
      (SELECT COUNT(*) FROM expediente  WHERE supervisor_id = ?) AS usados_en_expediente,
      (SELECT COUNT(*) FROM supervision WHERE supervisor_id = ?) AS usados_en_supervision
  `;
  db.get(checkSql, [id, id], (err, row) => {
    if (err) return res.status(500).json({ error: err.message });

    if ((row.usados_en_expediente || 0) > 0 || (row.usados_en_supervision || 0) > 0) {
      return res.status(409).json({
        error: "No se puede borrar: supervisor está en uso",
        detalle: row
      });
    }

    db.run(`DELETE FROM supervisor WHERE id = ?`, [id], function (e2) {
      if (e2) return res.status(500).json({ error: e2.message });
      if (this.changes === 0) return res.status(404).json({ error: "No encontrado" });
      res.json({ ok: true });
    });
  });
});

// ---------- ESTABLECIMIENTOS (ajustado a tu schema) ----------


// utils
function norm(v) { return v === undefined || v === null ? null : String(v).trim() || null; }




function getNextCodigo(db) {
  return new Promise((resolve, reject) => {
    db.get(
      `SELECT MAX(CAST(codigo AS INTEGER)) AS last FROM establecimiento`,
      (err, row) => {
        if (err) return reject(err);
        const last = row?.last;
        const next = last ? (parseInt(last, 10) + 1) : 10001;
        resolve(String(next));
      }
    );
  });
}

// Resolver departamento_id / municipio_id (acepta id o nombre)
function resolverDepartamentoMunicipio({ departamento, departamento_id, municipio, municipio_id }, cb) {
  // si ya traen ambos IDs, validamos que el municipio pertenezca al departamento
  if (departamento_id && municipio_id) {
    return db.get(
      `SELECT 1
       FROM municipio
       WHERE id = ? AND departamento_id = ?`,
      [municipio_id, departamento_id],
      (e, r) => {
        if (e) return cb(e);
        if (!r) return cb(new Error("Municipio no pertenece al departamento"));
        cb(null, { departamento_id: Number(departamento_id), municipio_id: Number(municipio_id) });
      }
    );
  }

  // si viene nombre de departamento → buscar id
  const buscarDepto = (next) => {
    if (departamento_id) return next(null, Number(departamento_id));
    if (!departamento) return next(new Error("Departamento requerido (id o nombre)"));
    db.get(`SELECT id FROM departamento WHERE nombre = ?`, [departamento.trim()], (e, row) => {
      if (e) return next(e);
      if (!row) return next(new Error("Departamento no válido"));
      next(null, row.id);
    });
  };

  const buscarMuni = (depId, next) => {
    if (municipio_id) {
      return db.get(
        `SELECT id FROM municipio WHERE id = ? AND departamento_id = ?`,
        [municipio_id, depId],
        (e, row) => {
          if (e) return next(e);
          if (!row) return next(new Error("Municipio no válido para ese departamento"));
          next(null, depId, Number(municipio_id));
        }
      );
    }
    if (!municipio) return next(new Error("Municipio requerido (id o nombre)"));
    db.get(
      `SELECT id FROM municipio WHERE nombre = ? AND departamento_id = ?`,
      [municipio.trim(), depId],
      (e, row) => {
        if (e) return next(e);
        if (!row) return next(new Error("Municipio no válido para ese departamento"));
        next(null, depId, row.id);
      }
    );
  };

  buscarDepto((e1, depId) => {
    if (e1) return cb(e1);
    buscarMuni(depId, (e2, depId2, munId) => {
      if (e2) return cb(e2);
      cb(null, { departamento_id: depId2, municipio_id: munId });
    });
  });
}

// Lista de departamentos
app.get("/api/departamentos", (_req, res) => {
  db.all(`SELECT id, nombre FROM departamento ORDER BY nombre`, [], (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});

// Municipios por departamento
app.get("/api/municipios", (req, res) => {
  const depId = Number(req.query.departamento_id);
  if (!depId) return res.status(400).json({ error: "departamento_id requerido" });
  db.all(
    `SELECT id, nombre FROM municipio WHERE departamento_id = ? ORDER BY nombre`,
    [depId],
    (err, rows) => {
      if (err) return res.status(500).json({ error: err.message });
      res.json(rows);
    }
  );
});


// Busca por frase completa y por todas las palabras (AND), case-insensitive
function addTokenizedLike(where, params, column, value) {
  const v = String(value || "").trim();
  if (!v) return;

  const tokens = v.split(/\s+/).filter(Boolean);

  const parts = [];
  const p = [];

  // 1) Frase completa: "%dental dent%"
  parts.push(`(${column} LIKE ? COLLATE NOCASE)`);
  p.push(`%${v}%`);

  // 2) Todas las palabras (AND): "%dental%" AND "%dent%"
  if (tokens.length) {
    const tokenParts = tokens.map(() => `(${column} LIKE ? COLLATE NOCASE)`);
    parts.push(`(${tokenParts.join(" AND ")})`);
    for (const t of tokens) p.push(`%${t}%`);
  }

  // (frase) OR (todas las palabras)
  where.push(`(${parts.join(" OR ")})`);
  params.push(...p);
}


// ---- EXPEDIENTES DE UN ESTABLECIMIENTO (con tipo y fecha formateada) ----
app.get("/api/establecimientos/:id/expedientes", requireAuth, async (req, res) => {
  const estId = Number(req.params.id || 0);
  if (!estId) return res.status(400).json({ error: "ID inválido" });

const rows = await dbAll(
  `
  SELECT
    e.id,
    e.numero_expediente,
    te.nombre AS tipo,
    es.nombre AS estado,
    -- si encuentra usuario, usa u.username; si no, usa lo que haya en creado_por; y si nada, "sistema"
    COALESCE(u.username, e.creado_por, 'sistema') AS analista_asignado,
    e.fecha_solicitud
  FROM expediente e
  JOIN tipo_expediente   te ON te.id = e.tipo_id
  JOIN expediente_estado es ON es.id = e.estado_actual_id
  LEFT JOIN usuario u
         ON (CAST(e.creado_por AS INTEGER) = u.id)
         OR (LOWER(e.creado_por) = LOWER(u.username))
  WHERE e.establecimiento_id = ?
  ORDER BY e.fecha_solicitud DESC, e.id DESC
  `,
  [estId]
);

  res.json(rows);
});



// ============================================================
//  LISTADO DE ESTABLECIMIENTOS (con paginación y filtros)
// ============================================================
app.get("/api/establecimientos", requireAuth, async (req, res) => {
  try {
    const db = await openDb();

    // --- Paginación ---
    const page = Math.max(parseInt(req.query.page || "1", 10), 1);
    const pageSize = Math.max(parseInt(req.query.pageSize || "100", 10), 1);
    const offset = (page - 1) * pageSize;

    // --- Filtros (los que ya usas en el front) ---
const texto = (req.query.texto || req.query.search || "").trim();

const nombre     = (req.query.nombre || "").trim();
const direccion  = (req.query.direccion || "").trim();
const propietario = (req.query.propietario || "").trim();

// acepta "departamentoId" o "dep"
const departamentoId = (
  req.query.departamentoId || req.query.dep || ""
).trim();

// acepta "municipioId" o "mun"
const municipioId = (
  req.query.municipioId || req.query.mun || ""
).trim();

// NUEVO: filtro por zona
const zona = (req.query.zona || "").trim();

const whereParts = [];
const params = [];

// 🔍 Filtro texto libre
if (texto) {
  whereParts.push(`
    (
      est.nombre LIKE ?
      OR est.codigo LIKE ?
      OR COALESCE(est.codigo_anterior, '') LIKE ?
      OR COALESCE(est.propietario, '') LIKE ?
      OR COALESCE(est.direccion, '') LIKE ?
    )
  `);
  const like = `%${texto}%`;
  params.push(like, like, like, like, like);
}

if (nombre) {
  whereParts.push("est.nombre LIKE ?");
  params.push(`%${nombre}%`);
}

if (direccion) {
  whereParts.push("est.direccion LIKE ?");
  params.push(`%${direccion}%`);
}

if (propietario) {
  whereParts.push("est.propietario LIKE ?");
  params.push(`%${propietario}%`);
}

// 🟦 NUEVO: filtro por zona (lo tratamos como texto)
if (zona) {
  whereParts.push("CAST(est.zona AS TEXT) LIKE ?");
  params.push(`%${zona}%`);
}

if (departamentoId) {
  whereParts.push("est.departamento_id = ?");
  params.push(departamentoId);
}

if (municipioId) {
  whereParts.push("est.municipio_id = ?");
  params.push(municipioId);
}

const whereSql = whereParts.length ? `WHERE ${whereParts.join(" AND ")}` : "";

    // ---------- TOTAL PARA PAGINACIÓN ----------
    const countRow = await db.get(
      `
        SELECT COUNT(*) AS total
        FROM establecimiento est
        LEFT JOIN departamento d ON d.id = est.departamento_id
        LEFT JOIN municipio   m ON m.id = est.municipio_id
        ${whereSql}
      `,
      params
    );

    const total = countRow?.total || 0;

    // ---------- FILAS ----------
    const rows = await db.all(
      `
        SELECT
          est.id,
          COALESCE(est.codigo_anterior, '')       AS codigo_anterior,
          COALESCE(est.codigo, '')                AS codigo,
          est.nombre                               AS nombre,
          COALESCE(est.propietario, '')           AS propietario,
          COALESCE(est.direccion, '')             AS direccion,
          COALESCE(est.zona, '')                  AS zona,
          COALESCE(est.tipo_establecimiento, '')  AS tipo,          -- << para la columna "Tipo"
          COALESCE(d.nombre, '')                  AS departamento,
          COALESCE(m.nombre, '')                  AS municipio
        FROM establecimiento est
        LEFT JOIN departamento d ON d.id = est.departamento_id
        LEFT JOIN municipio   m ON m.id = est.municipio_id
        ${whereSql}
        ORDER BY est.nombre COLLATE NOCASE
        LIMIT ? OFFSET ?
      `,
      [...params, pageSize, offset]
    );

    res.json({
      rows,
      total,
      page,
      pageSize,
    });
  } catch (err) {
    console.error("GET /api/establecimientos error:", err);
    res.status(500).json({ error: "Error listando establecimientos" });
  }
});




// ---- TIPOS DE ESTABLECIMIENTO ----

// GET: lista de tipos de establecimiento
app.get("/api/tipo_establecimiento", async (req, res) => {
try {
    const rows = await dbAll(
      `SELECT id, nombre FROM tipo_establecimiento ORDER BY nombre ASC`
    );
    res.json(rows);
  } catch (e) {
    console.error("GET /api/tipo_establecimiento error:", e.message, e.stack);
    res.status(500).send(`Error consultando tipos: ${e.message}`);
  }
});

// Endpoint para pedir el próximo código
app.get("/api/establecimientos/next-code", async (req, res) => {
  try {
    const next = await getNextCodigo(db);
    res.json({ codigo: next });
  } catch (e) {
    console.error("Error al generar código:", e);
    res.status(500).json({ error: "No se pudo generar el código" });
  }
});



// CREAR
app.post("/api/establecimientos",  requireAuth, requireRole("analista", "admin"), async (req, res) => {
  try {
    // Deja log en consola para depurar
    console.log("POST /api/establecimientos BODY:", req.body);

  
// ----- Normalización y alias seguros para los códigos -----
const rawCodigo     = req.body.codigo; // lo que venga en 'codigo' (puede estar vacío)
let codigo_anterior = req.body.codigo_anterior
  ?? req.body.codigoAnterior
  ?? req.body["Código"]
  ?? req.body.Codigo
  ?? req.body.codigo_prev
  ?? null;

// Campos principales
const nombre                  = req.body.nombre;
const tipo_establecimiento    = req.body.tipo_establecimiento;
const propietario             = req.body.propietario;
const representante_legal     = req.body.representante_legal ?? null;
const profesional_responsable = req.body.profesional_responsable ?? null;
const direccion               = req.body.direccion;
const zona                    = req.body.zona ?? null;
const departamento_id         = Number(req.body.departamento_id);
const municipio_id            = Number(req.body.municipio_id);

// 1) Si metieron por error el "código anterior" en 'codigo' y no vino 'codigo_anterior', corrígelo
if (!codigo_anterior && rawCodigo && String(rawCodigo).trim() !== "") {
  codigo_anterior = rawCodigo;
}

// 2) Genera 'codigo' (el nuevo correlativo) siempre que no venga uno válido
let codigo = (rawCodigo && String(rawCodigo).trim() !== "" && codigo_anterior !== rawCodigo)
  ? String(rawCodigo).trim() // si de verdad quieres permitir sobreescribir (raro), lo conservas
  : null;

if (!codigo || String(codigo).trim() === "") {
  const next = await getNextCodigo(db); // <-- ya existente arriba
  codigo = next;
}

// 3) Normaliza vacíos a NULL
const params = [
  toNull(codigo),                   // nuevo correlativo
  toNull(codigo_anterior),          // “Código” del Excel
  nombre,                           // requerido
  toNull(tipo_establecimiento),
  toNull(propietario),
  toNull(representante_legal),
  toNull(profesional_responsable),
  direccion,                        // requerido
  toNull(zona),
  departamento_id,
  municipio_id
];

// (opcional) logs para depurar lo que realmente se insertará
console.log("Insert params (codigo, codigo_anterior, nombre, ...):", params.slice(0, 3));

    const sql = `
      INSERT INTO establecimiento
      (codigo, codigo_anterior, nombre, tipo_establecimiento,
       propietario, representante_legal, profesional_responsable, direccion, zona,
       departamento_id, municipio_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)
    `;

    db.run(sql, params, function (err) {
      if (err) {
        // Devuelve detalle del error para saber por qué falló
        console.error("INSERT establecimiento error:", err);
        return res.status(400).json({
          error: "No se pudo crear",
          detail: err.message,
          code: err.code || null
        });
      }

      // Devuelve el registro insertado con nombres de dpto/muni
      db.get(
        `SELECT
           e.id, e.codigo, e.codigo_anterior, e.nombre,
           e.tipo_establecimiento AS tipo, e.propietario, e.representante_legal,
           e.profesional_responsable, e.direccion, e.zona,
           d.nombre AS departamento, m.nombre AS municipio,
           e.departamento_id, e.municipio_id
         FROM establecimiento e
         JOIN departamento d ON d.id = e.departamento_id
         JOIN municipio    m ON m.id = e.municipio_id
         WHERE e.id = ?`,
        [this.lastID],
        (err2, row) => {
          if (err2) {
            console.error("SELECT post-insert error:", err2);
            return res.json({ ok: true, id: this.lastID, codigo }); // fallback mínimo
          }
          res.json(row);
        }
      );
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Error en el servidor" });
  }
});



// EDITAR
// EDITAR
app.put("/api/establecimientos/:id", requireAuth, requireRole("analista", "admin"), async (req, res) => {
  const id = req.params.id;

  const {
    codigo,
    codigo_anterior,
    nombre,
    tipo_establecimiento,
    propietario,
    representante_legal,
    profesional_responsable,
    direccion,
    zona,
    departamento_id,
    municipio_id
  } = req.body;

  const sql = `
    UPDATE establecimiento
       SET codigo = ?,
           codigo_anterior = ?,
           nombre = ?,
           tipo_establecimiento = ?,
           propietario = ?
           , representante_legal = ?
           , profesional_responsable = ?
           , direccion = ?
           , zona = ?
           , departamento_id = ?
           , municipio_id = ?
     WHERE id = ?
  `;

  const params = [
    toNull(codigo),
    toNull(codigo_anterior),
    nombre,
    toNull(tipo_establecimiento),
    toNull(propietario),
    toNull(representante_legal),
    toNull(profesional_responsable),
    direccion,
    toNull(zona),
    Number(departamento_id),
    Number(municipio_id),
    id
  ];

  db.run(sql, params, function (err) {
    if (err) {
      console.error("UPDATE establecimiento error:", err);
      return res.status(400).json({
        error: "No se pudo actualizar",
        detail: err.message,
        code: err.code || null
      });
    }
    if (this.changes === 0) return res.status(404).json({ error: "No encontrado" });
    res.json({ ok: true });
  });
});


// BORRAR (bloquea si tiene expedientes)
app.delete("/api/establecimientos/:id", (req, res) => {
  const id = Number(req.params.id);
  db.get(`SELECT COUNT(*) AS c FROM expediente WHERE establecimiento_id = ?`, [id], (err, row) => {
    if (err) return res.status(500).json({ error: err.message });
    if ((row?.c || 0) > 0) {
      return res.status(409).json({ error: "No se puede borrar: tiene expedientes asociados" });
    }
    db.run(`DELETE FROM establecimiento WHERE id = ?`, [id], function (e2) {
      if (e2) return res.status(500).json({ error: e2.message });
      if (this.changes === 0) return res.status(404).json({ error: "No encontrado" });
      res.json({ ok: true });
    });
  });
});




// ---- DETALLE DE UN ESTABLECIMIENTO (poner DESPUÉS de /options y /:id/expedientes) ----
app.get("/api/establecimientos/:id", (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: "id inválido" });
  }

  const sql = `
    SELECT 
      e.*,
      d.nombre AS departamento,
      m.nombre AS municipio
    FROM establecimiento e
    LEFT JOIN departamento d ON d.id = e.departamento_id
    LEFT JOIN municipio    m ON m.id = e.municipio_id
    WHERE e.id = ?
  `;

  db.get(sql, [id], (err, row) => {
    if (err) {
      console.error("GET /api/establecimientos/:id error:", err);
      return res.status(500).send("Error consultando establecimiento");
    }
    if (!row) return res.status(404).json({ error: "No encontrado" });
    res.json(row);
  });
});

// ---- Tipos de expediente (para el <select>) ----
app.get("/api/tipos_expediente", (_req, res) => {
  db.all(`SELECT id, nombre FROM tipo_expediente ORDER BY id`, [], (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});

// ---- Establecimientos (opciones para <select>) ----
app.get("/api/establecimientos/options", (req, res) => {
  db.all(
    `SELECT id, nombre, codigo, codigo_anterior
       FROM establecimiento
      ORDER BY nombre`,
    [],
    (err, rows) => {
      if (err) return res.status(500).json([]);
      res.json(rows);
    }
  );
});


// 3) Cambio de estado de expediente

app.patch("/api/expedientes/:id/estado", requireAuth, async (req, res) => {
  // Solo analistas y admin pueden cambiar estado
  if (
    !req.user ||
    !["analista", "admin"].includes(String(req.user.rol || "").toLowerCase())
  ) {
    return res.status(403).json({ error: "No autorizado" });
  }

  const expedienteId = Number(req.params.id);
  const { estado: nombreEstado, comentario } = req.body || {};

  if (!expedienteId || !nombreEstado) {
    return res.status(400).json({ error: "Faltan parámetros (id o estado)." });
  }

  try {
    // 1) Buscar el estado solicitado
    const estadoSolicitado = await dbGet(
      "SELECT id, nombre FROM expediente_estado WHERE nombre = ?",
      [nombreEstado]
    );

    if (!estadoSolicitado) {
      return res.status(400).json({ error: "Estado solicitado inválido." });
    }

    // 2) Obtener información del expediente (especialmente el departamento)
    const exp = await dbGet(
      `SELECT
         e.id,
         e.estado_actual_id,
         e.establecimiento_id,
         e.mod_nombre,
         e.mod_representante_legal,
         e.mod_profesional_responsable,
         e.tras_direccion,
         e.tras_zona,
         e.tras_departamento_id,
         e.tras_municipio_id,
         d.nombre AS departamento
       FROM expediente e
       LEFT JOIN establecimiento est ON est.id = e.establecimiento_id
       LEFT JOIN departamento d      ON d.id  = est.departamento_id
       WHERE e.id = ?`,
      [expedienteId]
    );


    if (!exp) {
      return res.status(404).json({ error: "Expediente no encontrado." });
    }

    const deptoEsGuatemala =
      exp.departamento &&
      exp.departamento.trim().toUpperCase() === "GUATEMALA";

    let nuevoEstadoId = estadoSolicitado.id;
    let estadoPendienteSup = null;

    // 3) Regla especial: APROBADO_UAA + Guatemala -> PENDIENTE_SUPERVISAR
    if (nombreEstado === "APROBADO_UAA" && deptoEsGuatemala) {
      estadoPendienteSup = await dbGet(
        "SELECT id FROM expediente_estado WHERE nombre = 'PENDIENTE_SUPERVISAR'"
      );

      if (estadoPendienteSup) {
        nuevoEstadoId = estadoPendienteSup.id;
      }
    }

    const ahora = nowGuatemala(); // "YYYY-MM-DD HH:MM:SS"

    await dbRun("BEGIN");

    // 4) Actualizar el estado actual del expediente (sin actualizado_en)
    await dbRun(
      `UPDATE expediente
         SET estado_actual_id = ?
       WHERE id = ?`,
      [nuevoEstadoId, expedienteId]
    );

    const usuarioTexto = req.user?.username || "sistema";

    // 5) Registrar SIEMPRE en el historial el estado que eligió el analista
    await dbRun(
      `INSERT INTO expediente_historial_new
         (expediente_id, estado_id, observacion, usuario, fecha)
       VALUES (?, ?, ?, ?, ?)`,
      [
        expedienteId,
        estadoSolicitado.id,
        comentario || null,
        usuarioTexto,
        ahora,
      ]
    );

    // 6) Si además hicimos el salto automático a PENDIENTE_SUPERVISAR, dejar constancia
    if (
      estadoPendienteSup &&
      estadoPendienteSup.id !== estadoSolicitado.id
    ) {
      await dbRun(
        `INSERT INTO expediente_historial_new
           (expediente_id, estado_id, observacion, usuario, fecha)
         VALUES (?, ?, ?, ?, ?)`,
        [
          expedienteId,
          estadoPendienteSup.id,
          "Cambio automático a PENDIENTE_SUPERVISAR (expediente de Guatemala)",
          usuarioTexto,
          ahora,
        ]
      );
    }

    // 7) Si UAA aprueba el expediente, aplicar cambios de MODIFICACION / TRASLADO al establecimiento
    if (nombreEstado === "APROBADO_UAA" && exp && exp.establecimiento_id) {
      // MODIFICACION
      if (
        exp.mod_nombre ||
        exp.mod_representante_legal ||
        exp.mod_profesional_responsable
      ) {
        await dbRun(
          `
          UPDATE establecimiento
             SET nombre = COALESCE(?, nombre),
                 representante_legal = COALESCE(?, representante_legal),
                 profesional_responsable = COALESCE(?, profesional_responsable)
           WHERE id = ?
          `,
          [
            exp.mod_nombre || null,
            exp.mod_representante_legal || null,
            exp.mod_profesional_responsable || null,
            exp.establecimiento_id,
          ]
        );
      }

      // TRASLADO
      if (
        exp.tras_direccion ||
        exp.tras_zona ||
        exp.tras_departamento_id ||
        exp.tras_municipio_id
      ) {
        await dbRun(
          `
          UPDATE establecimiento
             SET direccion       = COALESCE(?, direccion),
                 zona            = COALESCE(?, zona),
                 departamento_id = COALESCE(?, departamento_id),
                 municipio_id    = COALESCE(?, municipio_id)
           WHERE id = ?
          `,
          [
            exp.tras_direccion || null,
            exp.tras_zona || null,
            exp.tras_departamento_id || null,
            exp.tras_municipio_id || null,
            exp.establecimiento_id,
          ]
        );
      }
    }

    await dbRun("COMMIT");



   return res.json({
      ok: true,
      estado_id: nuevoEstadoId,
      estado: nombreEstado, // lo que seleccionó el analista
    });
  } catch (err) {
    console.error("Error PATCH /api/expedientes/:id/estado:", err);
    try {
      await dbRun("ROLLBACK");
    } catch (_) {}
    return res
      .status(500)
      .json({ error: "Error interno cambiando el estado del expediente." });
  }
});

// ==========================
// LICENCIAS
// ==========================

// Crear una licencia (al aprobar expediente)
app.post("/api/licencias", async (req, res) => {
  try {
    const { numero_licencia, fecha_emision, fecha_vencimiento, expediente_id, establecimiento_id } = req.body;

    if (!numero_licencia || !fecha_emision || !fecha_vencimiento || !expediente_id || !establecimiento_id) {
      return res.status(400).send("Todos los campos son requeridos.");
    }

    const r = await dbRun(
      `INSERT INTO licencia (numero_licencia, fecha_emision, fecha_vencimiento, expediente_id, establecimiento_id)
       VALUES (?, ?, ?, ?, ?)`,
      [numero_licencia, fecha_emision, fecha_vencimiento, expediente_id, establecimiento_id]
    );

    res.json({ ok: true, id: r.lastID });
  } catch (e) {
    console.error("POST /api/licencias:", e);
    res.status(500).send("Error creando licencia");
  }
});

// Listar licencias (para tu panel)
app.get("/api/licencias", async (req, res) => {
  try {
    const rows = await dbAll(
      `SELECT l.*, e.numero_expediente, est.nombre AS establecimiento
         FROM licencia l
         JOIN expediente e ON e.id = l.expediente_id
         JOIN establecimiento est ON est.id = l.establecimiento_id
        ORDER BY l.fecha_emision DESC`
    );
    res.json(rows);
  } catch (e) {
    console.error(e);
    res.status(500).send("Error obteniendo licencias");
  }
});


// ===============================================
// SUBIR FOTOS DE SUPERVISIÓN (real file upload)
// ===============================================
app.post(
  "/api/supervisiones/upload_fotos",
  requireAuth,
  requireRole("supervisor", "admin"),
  (req, res, next) => {
    upload.array("fotos", 100)(req, res, function (err) {
      if (err && err.code === "LIMIT_UNEXPECTED_FILE") {
        return res
          .status(400)
          .json({ error: "Has enviado demasiadas fotos para esta supervisión." });
      }
      if (err) return next(err);
      next();
    });
  },
  async (req, res) => {
    const files = req.files || [];
    const result = files.map((f) => ({
      filename: f.filename,
      filepath: "/uploads/supervision/" + f.filename,
    }));
    res.json({ ok: true, fotos: result });
  }
);

// =======================================================
//  LISTADO DE SUPERVISIONES (grid principal)
// =======================================================
app.get("/api/supervisiones", requireAuth, async (req, res) => {
  try {
    const page = Math.max(parseInt(req.query.page || "0", 10), 0);
    const pageSize = Math.min(200, Math.max(10, parseInt(req.query.pageSize || "50", 10)));
    const offset = page * pageSize;

    const search = (req.query.search || req.query.texto || "").trim();

    const where = [];
    const params = [];

    if (search) {
      const like = `%${search}%`;
      where.push(`
        (
          s.numero_supervision   LIKE ?
          OR e.numero_expediente LIKE ?
          OR est.nombre          LIKE ?
          OR COALESCE(s.usuario,'') LIKE ?
        )
      `);
      params.push(like, like, like, like);
    }

    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

    // Total para paginación
    const totalRow = await dbGet(
      `
      SELECT COUNT(*) AS total
      FROM supervisiones s
      JOIN expediente      e   ON e.id  = s.expediente_id
      JOIN establecimiento est ON est.id = e.establecimiento_id
      LEFT JOIN departamento d ON d.id  = est.departamento_id
      LEFT JOIN municipio   m  ON m.id  = est.municipio_id
      ${whereSql}
      `,
      params
    );

    const total = totalRow?.total || 0;

    // Filas
    const rows = await dbAll(
      `
      SELECT
        s.id,
        s.numero_supervision,
        s.fecha_supervision,
        s.hora_inicio,
        s.resultado,
        s.plazo,
        s.usuario AS supervisor,
        e.numero_expediente,
        est.nombre AS establecimiento,
        COALESCE(d.nombre, '') AS departamento,
        COALESCE(m.nombre, '') AS municipio
      FROM supervisiones s
      JOIN expediente      e   ON e.id  = s.expediente_id
      JOIN establecimiento est ON est.id = e.establecimiento_id
      LEFT JOIN departamento d ON d.id  = est.departamento_id
      LEFT JOIN municipio   m  ON m.id  = est.municipio_id
      ${whereSql}
      ORDER BY s.fecha_supervision DESC, s.id DESC
      LIMIT ? OFFSET ?
      `,
      [...params, pageSize, offset]
    );

    res.json({ rows, total, page, pageSize });
  } catch (e) {
    console.error("GET /api/supervisiones error:", e);
    res.status(500).json({ error: "Error listando supervisiones" });
  }
});

// =======================================================
//  DETALLE DE UNA SUPERVISIÓN (encabezado + condiciones + fotos)
// =======================================================
app.get("/api/supervisiones/:id", requireAuth, async (req, res) => {
  try {
    const id = Number(req.params.id || 0);
    if (!id) {
      return res.status(400).json({ error: "id inválido" });
    }

    // Encabezado + datos del expediente / establecimiento
    const supervision = await dbGet(
      `
      SELECT
        s.id,
        s.expediente_id,
        s.numero_supervision,
        s.fecha_supervision,
        s.hora_inicio,
        s.se_realiza,
        s.atendio_nombre,
        s.atendio_puesto,
        s.resultado,
        s.plazo,
        s.usuario AS supervisor,
        s.fecha_registro,

        e.numero_expediente,
        es.nombre AS estado_expediente,

        est.nombre              AS establecimiento,
        est.tipo_establecimiento,
        est.direccion,
        est.zona,
        COALESCE(d.nombre, '')  AS departamento,
        COALESCE(m.nombre, '')  AS municipio
      FROM supervisiones s
      JOIN expediente          e   ON e.id  = s.expediente_id
      JOIN establecimiento     est ON est.id = e.establecimiento_id
      LEFT JOIN expediente_estado es ON es.id = e.estado_actual_id
      LEFT JOIN departamento   d   ON d.id  = est.departamento_id
      LEFT JOIN municipio      m   ON m.id  = est.municipio_id
      WHERE s.id = ?
      `,
      [id]
    );

    if (!supervision) {
      return res.status(404).json({ error: "Supervisión no encontrada" });
    }

    // Detalle de condiciones
    const condiciones = await dbAll(
      `
      SELECT
        condicion,
        cumple,
        detalle
      FROM supervision_detalle
      WHERE supervision_id = ?
      ORDER BY CAST(condicion AS INTEGER)
      `,
      [id]
    );

    // Fotos
    const fotos = await dbAll(
      `
      SELECT
        filename,
        filepath
      FROM supervision_fotos
      WHERE supervision_id = ?
      ORDER BY id
      `,
      [id]
    );

    res.json({ supervision, condiciones, fotos });
  } catch (e) {
    console.error("GET /api/supervisiones/:id error:", e);
    res.status(500).json({ error: "Error obteniendo supervisión" });
  }
});




// =======================================================
//  GUARDAR SUPERVISIÓN COMPLETA (encabezado + detalle + fotos)
// =======================================================
app.post("/api/supervisiones", requireAuth, requireRole("supervisor", "admin"), async (req, res) => {
  try {
    const {
      expediente_id,
      numero_supervision,
      fecha_supervision,
      hora_inicio,
      se_realiza,
      atendio_nombre,
      atendio_puesto,
      resultado,
      plazo,
      condiciones,
      fotos
    } = req.body || {};

    // ----------- VALIDACIONES -----------
    if (!expediente_id) return res.status(400).json({ error: "Falta expediente_id" });
    if (!numero_supervision) return res.status(400).json({ error: "Falta número de supervisión" });
    if (!fecha_supervision) return res.status(400).json({ error: "Falta fecha de supervisión" });
    if (!hora_inicio) return res.status(400).json({ error: "Falta hora de inicio" });

    if (!Array.isArray(condiciones) || condiciones.length === 0) {
      return res.status(400).json({ error: "Faltan condiciones" });
    }

    const supervisor_id = req.user?.id;

    // ----------- INICIAR TRANSACCIÓN -----------
    await dbRun("BEGIN");

    // 1) INSERT encabezado
        const r = await dbRun(
          `
          INSERT INTO supervisiones
          (expediente_id, numero_supervision, fecha_supervision,
          hora_inicio, se_realiza, atendio_nombre, atendio_puesto,
          resultado, plazo, usuario)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `,
          [
            expediente_id,
            numero_supervision,
            fecha_supervision,
            hora_inicio,
            Number(se_realiza),
            atendio_nombre || null,
            atendio_puesto || null,
            resultado,
            plazo || null,
            req.user.username        // 👈 nuevo
          ]
        );

    const supervision_id = r.lastID;

    // 2) INSERT detalle de condiciones
    for (const c of condiciones) {
      await dbRun(
        `
        INSERT INTO supervision_detalle
        (supervision_id, condicion, cumple, detalle)
        VALUES (?, ?, ?, ?)
        `,
        [
          supervision_id,
          c.condicion,
          c.cumple,
          c.detalle || null,
        ]
      );
    }

    // 3) INSERT fotos (si vienen)
    if (Array.isArray(fotos)) {
      for (const f of fotos) {
        await dbRun(
          `
          INSERT INTO supervision_fotos
          (supervision_id, filename, filepath)
          VALUES (?, ?, ?)
          `,
          [supervision_id, f.filename, f.filepath]
        );
      }
    }

    // 4) ACTUALIZAR ESTADO DEL EXPEDIENTE
    let nuevoEstado = "";

    if (resultado === "APROBADA") {
      nuevoEstado = "APRUEBA_SUPERVISION";
    } else if (resultado === "NO_APROBADA" && plazo) {
      nuevoEstado = "EN_PLAZO_UVMC";
    } else if (resultado === "NO_APROBADA" && !plazo) {
      nuevoEstado = "EN_REVISION_UVMC";
    }

    if (nuevoEstado) {
      const estRow = await dbGet(
        "SELECT id FROM expediente_estado WHERE nombre = ?",
        [nuevoEstado]
      );

      if (!estRow) {
        throw new Error("No existe el estado: " + nuevoEstado);
      }

      await dbRun(
        `UPDATE expediente SET estado_actual_id = ? WHERE id = ?`,
        [estRow.id, expediente_id]
      );

      await dbRun(
        `
        INSERT INTO expediente_historial_new
        (expediente_id, estado_id, observacion, usuario, fecha)
        VALUES (?, ?, ?, ?, datetime('now','localtime'))
        `,
        [
          expediente_id,
          estRow.id,
          `Resultado supervisión: ${resultado}` + (plazo ? ` (Plazo ${plazo} días)` : ""),
          req.user.username,
        ]
      );
    }

    // ----------- CONFIRMAR TRANSACCIÓN -----------
    await dbRun("COMMIT");

    return res.json({
      ok: true,
      supervision_id,
      nuevo_estado: nuevoEstado,
    });

  } catch (e) {
    try { await dbRun("ROLLBACK"); } catch {}

    console.error("POST /api/supervisiones ERROR:", e);

    // 🟢 Mensaje amigable si se repite el número de constancia
    if (e && e.code === "SQLITE_CONSTRAINT") {
      const msg = String(e.message || "");

      if (
        msg.includes("ux_supervisiones_numero") ||
        msg.includes("supervisiones(numero_supervision)")
      ) {
        return res.status(400).json({
          error:
            "Este número de constancia ya existe. Ingrese un número diferente.",
        });
      }
    }

    return res.status(500).json({
      error: "Error guardando supervisión",
      detalle: String(e),
    });
  }
});




// ---------- Arrancar servidor ----------
const PORT =  process.env.PORT || 5000;
app.listen(PORT, "0.0.0.0", () => {
  console.log(`Servidor corriendo en http://localhost:${PORT}`);
});
