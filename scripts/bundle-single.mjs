#!/usr/bin/env node
/**
 * dist/ → elec-meter.html (단일 파일)
 *
 * CSS 와 JS 를 HTML 안에 밀어 넣어 파일 하나로 만듭니다.
 * 배포·백업용입니다. 더블클릭만으로 열리고 서버 없이도 계산은 다 됩니다.
 * 다만 그때는 elec-data.json 에 직접 쓰지 못하므로, 저장은 브라우저
 * 파일 접근 API 나 브라우저 저장소를 씁니다.
 *
 * 라우터가 해시 방식이라 file:// 에서도 달 이동이 그대로 동작합니다.
 */
import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DIST = join(ROOT, "dist");
const OUT = join(ROOT, "elec-meter.html");

const BANNER =
    "<!-- 자동 생성 파일입니다. 고치지 마세요.\n" +
    "     원본: src/ · 다시 만들기: npm run build -->";

for (const f of ["index.html", "app.js", "app.css"]) {
    if (!existsSync(join(DIST, f))) {
        console.error(
            `오류: dist/${f} 이(가) 없습니다. 먼저 vite build 를 돌려 주세요.`,
        );
        process.exit(1);
    }
}

let html = await readFile(join(DIST, "index.html"), "utf8");
const css = (await readFile(join(DIST, "app.css"), "utf8")).trim();
const js = await readFile(join(DIST, "app.js"), "utf8");

/* 태그 안의 </script> 문자열이 스크립트를 일찍 닫아 버리지 않도록 */
const safeJs = js.replaceAll("</script>", "<\\/script>");

const before = html;
html = html
    .replace(
        /<link[^>]+rel="stylesheet"[^>]*>/,
        () => `<style>\n${css}\n</style>`,
    )
    .replace(
        /<script[^>]*src="[^"]*app\.js"[^>]*><\/script>/,
        () => `<script type="module">\n${safeJs}\n</script>`,
    );

if (html === before) {
    console.error(
        "오류: dist/index.html 에서 CSS · JS 태그를 찾지 못했습니다.",
    );
    process.exit(1);
}

/* doctype 표기는 도구마다 다릅니다 — 손으로 적은 index.html 은 소문자이고
   Vite 도 그대로 둡니다. 대문자로만 찾다가 배너가 조용히 빠져 있었습니다. */
const withBanner = html.replace(/<!doctype html>/i, (m) => `${m}\n${BANNER}`);
if (withBanner === html) {
    console.error("오류: doctype 을 찾지 못해 생성 표시를 붙이지 못했습니다.");
    process.exit(1);
}
await writeFile(OUT, withBanner, "utf8");

console.log(
    `elec-meter.html  ${(Buffer.byteLength(withBanner) / 1024).toFixed(2)} kB`,
);
