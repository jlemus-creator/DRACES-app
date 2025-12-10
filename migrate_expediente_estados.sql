-- Catálogo de estados (si no existe)
CREATE TABLE IF NOT EXISTS estado_expediente (
  id       INTEGER PRIMARY KEY,
  codigo   TEXT UNIQUE NOT NULL,
  nombre   TEXT NOT NULL,
  es_final INTEGER NOT NULL DEFAULT 0
);

INSERT OR IGNORE INTO estado_expediente (codigo, nombre, es_final) VALUES
 ('PEND_REV','Pendiente de revisión',0),
 ('REVISION','En revisión',0),
 ('SUBS1','Subsanación 1',0),
 ('SUBS2','Subsanación 2',0),
 ('RECHAZ','Rechazado',1),
 ('APROB','Aprobado',1);

-- Historial de estados
CREATE TABLE IF NOT EXISTS expediente_historial (
  id            INTEGER PRIMARY KEY,
  expediente_id INTEGER NOT NULL,
  estado_id     INTEGER NOT NULL,
  fecha_cambio  TEXT NOT NULL DEFAULT (datetime('now')),
  usuario       TEXT,
  observacion   TEXT,
  FOREIGN KEY (expediente_id) REFERENCES expediente(id),
  FOREIGN KEY (estado_id)     REFERENCES estado_expediente(id)
);

-- Asegura columnas en expediente
ALTER TABLE expediente ADD COLUMN estado_actual_id INTEGER;
ALTER TABLE expediente ADD COLUMN requiere_supervision INTEGER NOT NULL DEFAULT 0;

-- Rellena estado_actual_id con PEND_REV donde esté NULL
UPDATE expediente
SET estado_actual_id = (
  SELECT id FROM estado_expediente WHERE codigo='PEND_REV'
)
WHERE estado_actual_id IS NULL;
