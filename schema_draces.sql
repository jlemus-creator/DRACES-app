PRAGMA foreign_keys = ON;

/* ===========================
   Catálogos base
   =========================== */

CREATE TABLE supervisor (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  codigo   TEXT UNIQUE NOT NULL,
  nombre   TEXT NOT NULL
);

CREATE TABLE departamento (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre  TEXT UNIQUE NOT NULL
);

CREATE TABLE municipio (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre           TEXT NOT NULL,
  departamento_id  INTEGER NOT NULL REFERENCES departamento(id)
);

CREATE INDEX idx_mun_dep ON municipio(departamento_id);

CREATE TABLE tipo_expediente (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre  TEXT UNIQUE NOT NULL   -- 'Apertura', 'Renovación', 'Modificación', 'Traslado'
);

/* ===========================
   Establecimientos
   =========================== */

CREATE TABLE establecimiento (
  id                        INTEGER PRIMARY KEY AUTOINCREMENT,
  codigo                    INTEGER UNIQUE NOT NULL,     -- código histórico (continúa secuencia antigua)
  nombre                    TEXT NOT NULL,
  tipo_establecimiento      TEXT NOT NULL,
  propietario               TEXT,
  representante_legal       TEXT,
  profesional_responsable   TEXT,
  direccion                 TEXT,
  zona                      TEXT,
  departamento_id           INTEGER NOT NULL REFERENCES departamento(id),
  municipio_id              INTEGER NOT NULL REFERENCES municipio(id)
);

CREATE INDEX idx_est_dep ON establecimiento(departamento_id);
CREATE INDEX idx_est_mun ON establecimiento(municipio_id);

/* ===========================
   Expedientes
   =========================== */

CREATE TABLE expediente (
  id                      INTEGER PRIMARY KEY AUTOINCREMENT,
  numero_expediente       TEXT UNIQUE NOT NULL,                -- histórico
  fecha_solicitud         TEXT NOT NULL,                       -- YYYY-MM-DD
  tipo_id                 INTEGER NOT NULL REFERENCES tipo_expediente(id),
  establecimiento_id      INTEGER NOT NULL REFERENCES establecimiento(id),
  fecha_emision_licencia  TEXT,                                -- YYYY-MM-DD (nullable)
  numero_licencia         TEXT UNIQUE,                         -- (agrega UNIQUE si lo necesitas)
  fecha_vencimiento       TEXT,                                -- YYYY-MM-DD (nullable)
  supervisor_id           INTEGER REFERENCES supervisor(id)     -- asignado actual (nullable)
);

CREATE INDEX idx_exp_num  ON expediente(numero_expediente);
CREATE INDEX idx_exp_est  ON expediente(establecimiento_id);
CREATE INDEX idx_exp_sup  ON expediente(supervisor_id);
CREATE INDEX idx_exp_tipo ON expediente(tipo_id);

/* ===========================
   Supervisiones e Evidencias
   =========================== */

CREATE TABLE supervision (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  expediente_id  INTEGER NOT NULL REFERENCES expediente(id) ON DELETE CASCADE,
  supervisor_id  INTEGER NOT NULL REFERENCES supervisor(id),
  fecha          TEXT NOT NULL,        -- YYYY-MM-DD
  resultado      TEXT NOT NULL,        -- "Cumple", "No cumple", etc.
  observaciones  TEXT
);

CREATE INDEX idx_sup_exp   ON supervision(expediente_id);
CREATE INDEX idx_sup_sup   ON supervision(supervisor_id);
CREATE INDEX idx_sup_fecha ON supervision(fecha);

CREATE TABLE evidencia (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  supervision_id  INTEGER NOT NULL REFERENCES supervision(id) ON DELETE CASCADE,
  archivo         TEXT NOT NULL,       -- ruta/filename del archivo físico
  descripcion     TEXT
);

CREATE INDEX idx_evi_sup ON evidencia(supervision_id);

/* ===========================
   Semillas mínimas (opcional)
   =========================== */

INSERT INTO supervisor (codigo, nombre) VALUES
('SUP001','Juan Pérez'),
('SUP002','María López');

INSERT INTO departamento (nombre) VALUES
('Guatemala'), ('Sacatepéquez');

INSERT INTO municipio (nombre, departamento_id) VALUES
('Ciudad de Guatemala', 1), ('Mixco', 1), ('Antigua Guatemala', 2);

INSERT INTO tipo_expediente (nombre) VALUES
('Apertura'), ('Renovación'), ('Modificación'), ('Traslado');

INSERT INTO establecimiento
(codigo, nombre, tipo_establecimiento, propietario, representante_legal, profesional_responsable, direccion, zona, departamento_id, municipio_id)
VALUES
(10001, 'Clínica Buen Vivir', 'Clínica', 'Carlos Gómez', 'María López', 'Dr. Juan Pérez',
 'Av. Reforma 123', 'Zona 10', 1, 1);

INSERT INTO expediente
(numero_expediente, fecha_solicitud, tipo_id, establecimiento_id, fecha_emision_licencia, numero_licencia, fecha_vencimiento, supervisor_id)
VALUES
('EXP-2025-000123', '2025-08-18', 1, 1, '2025-09-01', 'LIC-2025-000045', '2027-09-01', 1);

INSERT INTO supervision
(expediente_id, supervisor_id, fecha, resultado, observaciones)
VALUES
(1, 1, '2025-08-18', 'No cumple', 'Falta bitácora de mantenimiento');

INSERT INTO evidencia
(supervision_id, archivo, descripcion)
VALUES
(1, '\\\\servidor-draces\\Evidencias\\EXP-2025-000123\\2025-08-18_101530_01.jpg', 'Equipo sin calibración');
