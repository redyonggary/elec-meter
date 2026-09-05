#!/usr/bin/env node
/**
 * 모듈이 쓰면서 가져오지 않은 이름을 찾습니다.
 *
 * 파일을 쪼갤 때 import 하나를 빠뜨리면 빌드는 통과하고 실행할 때만 터집니다.
 * 실제로 여러 번 걸렸습니다 — persist.js 를 분리하다 CONFIG 를, server.mjs 를
 * 도커용으로 줄이다 ROOT 를 빠뜨려 앱이 시작조차 못 했습니다.
 * 번들러는 이런 것을 잡아 주지 않습니다.
 *
 * 검사할 이름은 프로젝트가 실제로 export 하는 것들에서 스스로 모읍니다.
 * 예전에는 목록을 손으로 적어 두었는데, 새 이름이 생기면 그 이름만
 * 검사에서 빠져 정작 필요할 때 놓쳤습니다.
 */
import { readFileSync, globSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PATTERNS = [
    "src/**/*.js",
    "src/**/*.vue",
    "scripts/*.mjs",
    "server.mjs",
    "test*.mjs", // 검사 파일도 같은 규칙을 따릅니다
];

const files = PATTERNS.flatMap((pattern) => globSync(pattern, { cwd: ROOT }));
const sources = new Map(
    files.map((rel) => [rel, readFileSync(join(ROOT, rel), "utf8")]),
);

/** 이 프로젝트가 모듈 밖으로 내보내는 이름 → 어느 파일이 정의하는지 */
const exported = new Map();
for (const [rel, text] of sources) {
    const re = /^export (?:const|let|function|async function|class) (\w+)/gm;
    for (const m of text.matchAll(re)) exported.set(m[1], rel);
}

/**
 * 파일이 그 이름을 스스로 선언하는가.
 *
 * 같은 이름을 각자 쓰는 일이 흔합니다 — MonthPage 의 `const router = useRouter()`
 * 는 router.js 가 내보내는 router 와 아무 상관이 없습니다. 이런 것을 걸러 내지
 * 않으면 경고가 쏟아져 정작 진짜를 못 보게 됩니다.
 */
function declaresOwn(body, name) {
    return new RegExp(
        `(?:const|let|var|function|class)\\s+${name}\\b|\\b${name}\\s*[,}]?\\s*=[^=]`,
    ).test(body);
}

/**
 * 그 이름이 "값을 가리키는" 자리에 나오는가.
 *
 * `{ DATA_DIR: dir }` 처럼 객체 키로만 쓰인 것은 이 파일이 그 이름을 가져다
 * 쓴 것이 아니라, 우연히 같은 글자를 열쇠로 삼은 것뿐입니다. 그것까지 짚으면
 * 멀쩡한 파일을 고치게 되므로 — 실제로 그래서 검사용 이름을 바꾼 적이 있습니다 —
 * 키로 쓰인 횟수만큼 빼고 셉니다.
 */
function usesAsValue(body, name) {
    const all = body.match(new RegExp(`\\b${name}\\b`, "g")) || [];
    const asKey = body.match(new RegExp(`\\b${name}\\s*:`, "g")) || [];
    return all.length > asKey.length;
}

/**
 * import 줄·따옴표 문자열·주석을 걷어낸 본문 — 여기서 이름이 쓰이면
 * 가져왔어야 합니다.
 *
 * 문자열을 먼저 지웁니다. 주석부터 지우면 "http://…" 의 // 를 주석 시작으로
 * 보고 그 줄 뒤를 잘라 먹습니다.
 *
 * 문자열 안의 글자는 코드가 아닙니다. JSON 을 적어 넣은 검사 파일이
 * `{"pad":"…"}` 하나 때문에 pad 를 안 가져왔다고 짚였습니다. 한 줄 안에서
 * 짝이 맞는 것만 지우므로, 주석에 따옴표가 하나 섞여도 번지지 않습니다.
 *
 * 템플릿 리터럴은 손대지 않습니다 — ${} 안은 진짜 코드입니다.
 */
function bodyOf(text) {
    return text
        .replace(/^import\s[\s\S]*?;$/gm, "")
        .replace(/'(?:[^'\\\n]|\\.)*'/g, "''")
        .replace(/"(?:[^"\\\n]|\\.)*"/g, '""')
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/.*$/gm, "");
}

function importedNames(text) {
    const names = new Set();

    /* 정적 import 와 동적 import 를 함께 봅니다.
       `const { a } = await import("...")` 는 환경변수를 세운 뒤에 불러와야
       하는 곳에서 씁니다 — 이것을 모르면 멀쩡한 파일을 누락이라고 짚습니다. */
    for (const m of text.matchAll(
        /(?:const|let|var)\s*\{([^}]+)\}\s*=\s*await\s+import\(/g,
    )) {
        for (const part of m[1].split(",")) {
            const name = part
                .trim()
                .split(/\s*:\s*/)
                .pop();
            if (name) names.add(name);
        }
    }

    for (const m of text.matchAll(/import\s+\{([^}]+)\}/g)) {
        for (const part of m[1].split(",")) {
            const name = part
                .trim()
                .split(/\s+as\s+/)
                .pop();
            if (name) names.add(name);
        }
    }
    for (const m of text.matchAll(/import\s+(\w+)\s+from/g)) names.add(m[1]);
    return names;
}

let bad = 0;
for (const [rel, text] of sources) {
    const has = importedNames(text);
    const body = bodyOf(text);
    for (const [name, from] of exported) {
        if (from === rel || has.has(name)) continue;
        if (declaresOwn(body, name)) continue;
        if (usesAsValue(body, name)) {
            console.error(
                `  ✗ ${rel} — ${name} 을(를) 쓰면서 import 하지 않았습니다 (${from} 에 있습니다)`,
            );
            bad++;
        }
    }
}

console.log(
    bad === 0
        ? `import 누락 없음 (파일 ${sources.size}개 · 이름 ${exported.size}개 확인)`
        : `\n${bad}건 발견`,
);
process.exit(bad ? 1 : 0);
