import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import { dataApi } from "./scripts/data-api.mjs";

/**
 * 개발 서버에도 데이터 저장 API 를 붙입니다.
 * 그래야 `npm run dev` 로 고치는 동안에도 실제 elec-data.json 에 기록되고,
 * 개발용과 실행용이 서로 다른 저장 경로를 쓰는 일이 없습니다.
 */
const dataApiPlugin = {
    name: "elec-meter-data-api",
    configureServer(server) {
        const handle = dataApi();
        server.middlewares.use((req, res, next) => {
            handle(req, res, next);
        });
    },
};

export default defineConfig({
    plugins: [vue(), dataApiPlugin],
    server: {
        host: "127.0.0.1", // 내 컴퓨터에서만
        port: 5173,
        strictPort: false,
    },
    build: {
        outDir: "dist",
        // 단일 파일로 묶기 쉽도록 코드 분할과 해시를 끕니다
        assetsInlineLimit: 0,
        rollupOptions: {
            output: {
                inlineDynamicImports: true,
                entryFileNames: "app.js",
                assetFileNames: "app[extname]",
            },
        },
    },
});
