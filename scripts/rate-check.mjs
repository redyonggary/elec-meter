/**
 * 요금 변경 판정 — src/config.js 의 단가를 고친 뒤 돌립니다.
 *
 * 단가를 바꾸면 원 금액을 견주는 검사는 실패하는 게 정상입니다.
 * 그 밖의 실패(kWh·단계·날짜·저장·서버…)는 단가와 무관한 문제입니다.
 * 이 구분을 사람이나 모델의 눈대중에 맡기지 않으려고 목록으로 정해 둡니다.
 *
 *   node scripts/rate-check.mjs
 *
 * 끝 줄이 "판정: 버그 의심 없음" 이면 0, 버그 의심이 있으면 1 로 끝납니다.
 */
import { spawnSync } from "node:child_process";

/* 요금 때문에 실패해도 되는 검사.
   검사 이름이 바뀌면 여기도 함께 고칩니다. */
const RATE_GROUP = "요금 계산 (단가를 바꿨다면 기대값도 함께 고치세요)";
const RATE_CASE = /^\d{4}-\d{2} — 구간 \d+개 · \d+ kWh · \d+원$/;
const BILL_GROUP = "실제 고지서 대조";
const MONEY = [
    "기본요금",
    "전력량요금",
    "기후환경요금",
    "연료비조정액",
    "전기요금계",
    "부가가치세",
    "전력산업기반기금",
    "원단위절사",
    "당월요금계",
    "전기요금",
    "청구금액",
    "TV수신료",
];

const isMoney = (name) =>
    MONEY.some((m) => name === m || name.startsWith(m + " "));

/** 실패 하나가 요금 때문인지. 아니면 이유를 돌려줍니다. */
function rateReason(group, name, got, want) {
    if (group === RATE_GROUP && RATE_CASE.test(name)) {
        // [구간 수, kWh, 금액] 중 금액만 달라야 합니다
        const g = JSON.parse(got),
            w = JSON.parse(want);
        if (g[0] === w[0] && g[1] === w[1]) return null;
        return "구간 수나 kWh 가 달라졌습니다 (금액만 달라야 함)";
    }
    if (group.startsWith(BILL_GROUP) && isMoney(name)) return null;
    return "요금 때문에 실패해도 되는 목록에 없습니다";
}

/** test.mjs 출력에서 실패를 [묶음, 이름, 얻음, 기대] 로 뽑습니다. */
function failures(out) {
    const lines = out.split("\n");
    const found = [];
    let group = "";
    for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        if (l && !l.startsWith(" ") && !l.startsWith("─")) group = l.trim();
        if (l.startsWith("  ✗ ")) {
            const got = (lines[i + 1] || "").replace(/^\s*얻음 /, "");
            const want = (lines[i + 2] || "").replace(/^\s*기대 /, "");
            found.push([group, l.slice(4), got, want]);
        }
    }
    return found;
}

const run = (cmd, args) => {
    const r = spawnSync(cmd, args, { encoding: "utf8" });
    const out = (r.stdout || "") + (r.stderr || "");
    const last = out
        .trim()
        .split("\n")
        .filter((x) => /건 (모두 )?통과/.test(x))
        .pop();
    return {
        ok: r.status === 0,
        out,
        last: last ? last.trim() : "결과 줄 없음 (실행 실패)",
    };
};

const expected = [];
const suspect = [];

// 1) test.mjs — 실패마다 판정
const imp = run("node", ["scripts/check-imports.mjs"]);
if (!imp.ok) suspect.push(`check-imports 실패:\n${imp.out.trim()}`);
const main = run("node", ["test.mjs"]);
console.log(`npm test            ${main.last}`);
const fails = failures(main.out);
for (const [g, n, got, want] of fails) {
    const why = (() => {
        try {
            return rateReason(g, n, got, want);
        } catch {
            return "얻음/기대를 읽지 못했습니다";
        }
    })();
    const line = `[${g}] ${n}: 얻음 ${got} / 기대 ${want}`;
    why ? suspect.push(`${line} — ${why}`) : expected.push(line);
}
// 결과 줄이 없으면 중간에 멈춘 것 — 앞서 찍힌 금액 실패가 있어도 뒤 검사는 돌지 않았습니다
if (!main.ok && !/건 실패$/.test(main.last))
    suspect.push(
        `test.mjs 가 끝까지 돌지 못하고 멈췄습니다:\n${main.out.trim().slice(-800)}`,
    );

// 2) 나머지 검사 — 단가와 무관하므로 실패는 모두 버그 의심
for (const [label, script] of [
    ["npm run test:api", "test:api"],
    ["npm run test:server", "test:server"],
    ["npm run test:stores", "test:stores"],
]) {
    const r = run("npm", ["run", "--silent", script]);
    console.log(`${label.padEnd(20)}${r.last}`);
    if (!r.ok) {
        const names = failures(r.out).map(([g, n]) => `[${g}] ${n}`);
        suspect.push(
            `${label} 실패: ${names.length ? names.join(", ") : r.out.trim().slice(-400)}`,
        );
    }
}

// 금액 실패를 단가 탓으로 돌리려면 src/ 에서 config.js 만 바뀌어 있어야 합니다
// shortcut: 커밋 전 변경과 견줍니다 — 단가를 커밋한 뒤 다시 돌리면 의심으로 나옵니다
const src = spawnSync("git", ["status", "--porcelain", "--", "src"], {
    encoding: "utf8",
})
    .stdout.split("\n")
    .filter(Boolean);
if (
    expected.length &&
    (src.length === 0 || src.some((l) => !l.endsWith("src/config.js")))
)
    suspect.push(
        `금액 실패가 있는데 src/ 변경이 config.js 하나가 아닙니다:\n${src.join("\n") || "(변경 없음)"}`,
    );

console.log(`\n요금 때문에 예상된 실패 ${expected.length}건`);
expected.forEach((x) => console.log(`  - ${x}`));
console.log(`\n요금과 무관한 실패(버그 의심) ${suspect.length}건`);
suspect.forEach((x) => console.log(`  - ${x}`));
console.log(
    suspect.length
        ? `\n판정: 버그 의심 ${suspect.length}건 — config.js 외에는 고치지 말고 주인에게 보고`
        : `\n판정: 버그 의심 없음${expected.length ? " — 금액 검사만 새 단가 때문에 실패" : ""}`,
);
process.exit(suspect.length ? 1 : 0);
