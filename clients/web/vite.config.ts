import tailwind from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/**
 * The client is served from `/app/` by `anvil ui`, so every file it asks for lives there. The build
 * lands in `apps/ui/client`, which the server serves on its own; in development Vite serves the same
 * paths and sends `/api` on to a running `anvil ui`.
 */
export default defineConfig({
	base: "/app/",
	plugins: [react(), tailwind()],
	build: { outDir: "../../apps/ui/client", emptyOutDir: true },
	server: {
		proxy: {
			"/api": {
				target: "http://127.0.0.1:8788",
				changeOrigin: true,
				// The server refuses requests from another origin (CSRF guard). The dev page lives on
				// Vite's port, so the proxy drops the browser's Origin header and the call reads as local.
				configure(proxy) {
					proxy.on("proxyReq", (request) => {
						request.removeHeader("origin");
					});
				},
			},
		},
	},
});
