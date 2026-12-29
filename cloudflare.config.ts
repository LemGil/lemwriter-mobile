import { defineConfig } from "cf/config";

// Configuración del Worker para @cloudflare/vite-plugin v2.
// Equivale al antiguo wrangler.jsonc (name, compatibility_date,
// observability y assets SPA). Ver: node_modules/@cloudflare/config/README.md
export default defineConfig(() => ({
worker: {
name: "lemwriter-mobile",
compatibilityDate: "2026-08-15",
assets: {
notFoundHandling: "single-page-application",
},
},
}));
