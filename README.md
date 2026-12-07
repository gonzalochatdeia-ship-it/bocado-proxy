# bocado-proxy

Servidor de análisis de comida para la app **Bocado**. Recibe una foto (POST JSON
`{image, mime, names}` con header `x-app-token`) y devuelve el JSON nutricional.

- **Proveedor principal:** Google Gemini (tier gratis)
- **Respaldo:** Groq (tier gratis)
- **Último respaldo:** Anthropic Claude (solo si `ANTHROPIC_API_KEY` está definida)
- **Sin dependencias:** Node 18+ puro (`node server/proxy.mjs`).

## Variables de entorno

| Variable | Obligatoria | Descripción |
|---|---|---|
| `GEMINI_API_KEY` | Sí* | Key de Google AI Studio (aistudio.google.com) |
| `GROQ_API_KEY` | No | Key de Groq (console.groq.com), respaldo |
| `ANTHROPIC_API_KEY` | No | Key de Anthropic, último respaldo |
| `APP_TOKEN` | Sí | Secreto que debe coincidir con `TOKEN` en `www/config.js` de la app |
| `PORT` | No | Puerto (por defecto 8787; Render lo asigna solo) |
| `GEMINI_MODEL` | No | Por defecto `gemini-3.5-flash-lite` |
| `GROQ_MODEL` | No | Por defecto `qwen/qwen3.8-27b` |
| `ALLOW_ORIGIN` | No | CORS (por defecto `*`) |

\* Al menos una de las tres keys debe existir.

## Despliegue

Tiene `render.yaml` → en Render: **New + → Blueprint** → seleccionar este repo.
