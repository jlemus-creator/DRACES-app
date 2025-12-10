// seed5.js
const fetch = (...args) => import('node-fetch').then(({default: f}) => f(...args));

const API = 'http://localhost:5000/api/establecimientos';

// Ajusta estos IDs con los reales que obtuviste del backend:
const DEP_ID = 1;  // p.ej. Guatemala
const MUN_ID = 1;  // p.ej. Ciudad de Guatemala

const datos = [
  {
    codigo: "", // vacío => se autogenera
    codigo_anterior: "A005",
    nombre: "Centro de Cuidado Infantil Mi Futuro",
    tipo_establecimiento: "Centro de Cuidado Infantil",
    propietario: "Fundación Mi Futuro",
    representante_legal: "",
    profesional_responsable: "",
    direccion: "Barrio La Esperanza, 2a calle",
    zona: "5",
    departamento_id: DEP_ID,
    municipio_id: MUN_ID,
  },
  {
    codigo: "",
    codigo_anterior: "A001",
    nombre: "Centro de Salud Las Flores",
    tipo_establecimiento: "Centro de Salud",
    propietario: "—",
    representante_legal: "",
    profesional_responsable: "",
    direccion: "Colonia Las Flores, zona 3",
    zona: "3",
    departamento_id: DEP_ID,
    municipio_id: MUN_ID,
  },
  {
    codigo: "",
    codigo_anterior: "A002",
    nombre: "Clínica Dental San Juan",
    tipo_establecimiento: "Clínica Dental",
    propietario: "Juan Pérez",
    representante_legal: "",
    profesional_responsable: "",
    direccion: "6a Avenida 10-45 zona 7",
    zona: "7",
    departamento_id: DEP_ID,
    municipio_id: MUN_ID,
  },
  {
    codigo: "",
    codigo_anterior: "A003",
    nombre: "Farmacia El Buen Precio",
    tipo_establecimiento: "Farmacia",
    propietario: "Farmacias Unidas S.A.",
    representante_legal: "",
    profesional_responsable: "",
    direccion: "Boulevard Principal 23-10 zona 1",
    zona: "1",
    departamento_id: DEP_ID,
    municipio_id: MUN_ID,
  },
  {
    codigo: "",
    codigo_anterior: "A004",
    nombre: "Hospital General San José",
    tipo_establecimiento: "Hospital",
    propietario: "Ministerio de Salud",
    representante_legal: "",
    profesional_responsable: "",
    direccion: "Km 15 Carretera al Pacífico",
    zona: "",
    departamento_id: DEP_ID,
    municipio_id: MUN_ID,
  },
];

(async () => {
  for (const row of datos) {
    const r = await fetch(API, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(row),
    });
    if (!r.ok) {
      const txt = await r.text();
      console.error('❌ Error:', r.status, txt);
    } else {
      const json = await r.json();
      console.log('✅ Creado:', json);
    }
  }
})();
