import tailwind from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/**
 * The client is served from `/app/` by `anvil ui --assets`, so every file it asks for lives there.
 * In development the same paths are served by Vite, which sends `/api` on to a running `anvil ui`.
 */
export default defineConfig({
	base: "/app/",
	plugins: [react(), tailwind()],
	build: { outDir: "dist", emptyOutDir: true },
	server: { proxy: { "/api": { target: "http://127.0.0.1:8788", changeOrigin: true } } },
});
