const fetch = require("node-fetch");
const rows = require("./payload.json");

const BASE = process.env.API_URL || "http://127.0.0.1:5000"; // ← usa 127.0.0.1

(async () => {
  for (const row of rows) {
    try {
      const r = await fetch(`${BASE}/api/establecimientos`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(row),
      });

      if (!r.ok) {
        const txt = await r.text().catch(() => "");
        console.error("FALLÓ:", r.status, r.statusText, txt);
        continue;
      }

      const data = await r.json();
      console.log("Insertado:", data);
    } catch (err) {
      console.error("Error:", err);
    }
  }
})();
