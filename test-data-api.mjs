#!/usr/bin/env node
/**
 * 저장 API 회귀 테스트 —  npm run test:api
 *
 * test.mjs 가 브라우저 없이 도는 순수 계산을 지킨다면, 이쪽은 기록이 실제로
 * 어떻게 파일에 앉는지를 지킵니다. 판 대조(ETag) · 형식 검증 · 백업 ·
 * 원자적 교체는 조용히 틀어지면 알아채기 어려운 곳입니다. 손으로 curl 을
 * 쳐 보는 것 말고는 확인할 길이 없었습니다.
 *
 * 진짜 서버를 임의 포트에 띄워 놓고 진짜 HTTP 로 두드립니다. 함수만 부르면
 * 헤더나 상태 코드가 어긋나는 것을 놓칩니다.
 *
 * 기록은 건드리지 않습니다. DATA_DIR 을 임시 폴더로 돌려 두고, 끝나면
 * 통째로 지웁니다 — data-api.mjs 가 불러올 때 이 값을 읽으므로 import 는
 * 환경변수를 세운 뒤에 해야 합니다.
 */
import { createServer } from "node:http";
import {
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    rmSync,
    unlinkSync,
    writeFileSync,
} from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runner } from "./scripts/tiny-test.mjs";

const { t, group, finish } = runner();

const dir = mkdtempSync(join(tmpdir(), "elec-api-"));
process.env.DATA_DIR = dir;

const { dataApi, DATA_PATH, DATA_FILE } =
    await import("./scripts/data-api.mjs");

/* 저장 로그가 검사 출력에 섞이지 않게 잠시 막아 둡니다 */
const realLog = console.log;
const quiet = (fn) => {
    console.log = () => {};
    return Promise.resolve(fn()).finally(() => {
        console.log = realLog;
    });
};

const handle = dataApi();
const srv = createServer((req, res) =>
    handle(req, res, () => res.writeHead(404).end()),
);
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${srv.address().port}`;

const url = `${base}/${DATA_FILE}`;
const put = (body, headers = {}) =>
    quiet(() =>
        fetch(url, {
            method: "PUT",
            headers: { "Content-Type": "application/json", ...headers },
            body: typeof body === "string" ? body : JSON.stringify(body),
        }),
    );
const doc = (v) => ({
    version: 1,
    months: { "2026-01": { base: v, rec: [] } },
});
const backups = () => {
    const d = join(dir, "backups");
    return existsSync(d) ? readdirSync(d) : [];
};

/* ---------------------------------------------------------------- 읽기 */
group("읽기 — 아직 아무것도 없을 때");
{
    const r = await fetch(url);
    t("파일이 없으면 404", r.status, 404);
    /* 없는 것과 깨진 것을 앱이 갈라 봅니다 — 없으면 빈 문서로 시작해도 되지만
       깨진 것은 손대면 안 됩니다. 404 에 corrupt 가 섞이면 그 구분이 무너집니다. */
    t("없는 것은 깨진 것이 아니다", "corrupt" in (await r.json()), false);
    t("HEAD 도 404", (await fetch(url, { method: "HEAD" })).status, 404);
}

/* ---------------------------------------------------------------- 저장과 판 */
group("저장과 판(ETag)");
let version1;
{
    const r = await put(doc(1));
    const body = await r.json();
    version1 = body.version;
    t("첫 저장은 200", r.status, 200);
    t("저장이 판을 돌려준다", typeof body.version, "string");

    const g = await fetch(url);
    t(
        "GET 의 ETag 가 저장이 준 판과 같다",
        (g.headers.get("etag") || "").replaceAll('"', ""),
        version1,
    );

    const h = await fetch(url, { method: "HEAD" });
    t("HEAD 도 200", h.status, 200);
    t("HEAD 는 본문을 주지 않는다", await h.text(), "");
    t(
        "HEAD 도 판을 준다",
        (h.headers.get("etag") || "").replaceAll('"', ""),
        version1,
    );

    /* 내용이 그대로면 판도 그대로여야 합니다 — 시각이 아니라 내용으로 냅니다 */
    const again = await put(doc(1));
    t("같은 내용이면 판이 그대로", (await again.json()).version, version1);
}

/* ---------------------------------------------------------------- 충돌 */
group("충돌 — 다른 창이 먼저 저장했을 때");
{
    /* 헤더 값은 ASCII 만 담을 수 있어 판 이름도 영문으로 짓습니다 */
    const r = await put(doc(2), { "If-Match": '"staleversion"' });
    const body = await r.json();
    t("옛 판으로 저장하면 409", r.status, 409);
    t("409 가 현재 판을 알려 준다", typeof body.version, "string");
    t("409 가 현재 내용을 함께 준다 (합칠 수 있도록)", !!body.doc, true);
    t(
        "거절당한 저장은 파일을 바꾸지 않는다",
        JSON.parse(readFileSync(DATA_PATH, "utf8")).months["2026-01"].base,
        1,
    );

    const ok = await put(doc(2), { "If-Match": `"${version1}"` });
    t("맞는 판이면 저장된다", ok.status, 200);
}

/* ---------------------------------------------------------------- 거절 */
group("거절 — 잘못된 요청은 원본을 건드리지 않는다");
{
    const broken = await put("{이건 JSON 이 아닙니다");
    t("형식이 틀리면 400", broken.status, 400);
    t(
        "형식이 틀려도 원본 그대로",
        JSON.parse(readFileSync(DATA_PATH, "utf8")).months["2026-01"].base,
        2,
    );

    /* 소켓을 끊어 버리면 이 응답이 상대에게 닿지 못합니다 */
    /* 자리를 채우는 이름은 프로젝트가 내보내는 이름과 겹치지 않게 고릅니다 —
       import 검사가 "쓰면서 가져오지 않았다" 고 잘못 짚습니다. */
    const huge = await put({
        version: 1,
        months: {},
        filler: "x".repeat(9 * 1024 * 1024),
    });
    t("8MB 를 넘으면 413", huge.status, 413);
    t("413 도 이유를 함께 준다", !!(await huge.json()).error, true);

    const other = await quiet(() =>
        fetch(`${base}/secret.json`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: "{}",
        }),
    );
    t("다른 파일 이름은 403", other.status, 403);
}

/* ---------------------------------------------------------------- 백업 */
group("백업 — 쓸모 있는 시점만 남긴다");
{
    const before = backups().length;
    await put(doc(3));
    await put(doc(4));
    await put(doc(5));
    t(
        "값을 연달아 고쳐도 백업은 1분에 하나",
        backups().length - before <= 1,
        true,
    );

    const n = backups().length;
    await put(doc(5));
    t("내용이 같으면 백업하지 않는다", backups().length, n);
}

/*
 * 백업 규칙은 하나가 틀려도 위 검사가 통과합니다 — 앞 그룹에서 이미 백업이
 * 하나 생겨 1분 제한이 걸려 있고, 같은 초의 백업은 같은 이름이라 덮어씁니다.
 * 그래서 새 폴더와 새 모듈(1분 제한이 아직 없는)로 따로 봅니다. 백업은
 * 손상이나 잘못된 덮어쓰기에서 되돌아갈 유일한 길입니다.
 */
group("백업 — 남기는 규칙");
{
    const dir2 = mkdtempSync(join(tmpdir(), "elec-api-backup-"));
    process.env.DATA_DIR = dir2;
    const { dataApi: dataApi2, BACKUP_KEEP } =
        await import("./scripts/data-api.mjs?backup");
    process.env.DATA_DIR = dir;
    const h2 = dataApi2();
    const s2 = createServer((req, res) =>
        h2(req, res, () => res.writeHead(404).end()),
    );
    await new Promise((r) => s2.listen(0, "127.0.0.1", r));
    const put2 = (body) =>
        quiet(() =>
            fetch(`http://127.0.0.1:${s2.address().port}/${DATA_FILE}`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body),
            }),
        );
    const bdir = join(dir2, "backups");
    const listed = () => readdirSync(bdir).sort();

    /* 이미 꽉 찬 백업 폴더 — 이름이 곧 시각이라 앞의 것이 가장 오래된 것 */
    mkdirSync(bdir, { recursive: true });
    const old = Array.from(
        { length: BACKUP_KEEP },
        (_, i) => `elec-data-20000101-${String(i).padStart(6, "0")}.json`,
    );
    for (const f of old) writeFileSync(join(bdir, f), "{}");
    const original = JSON.stringify(doc(10));
    writeFileSync(join(dir2, DATA_FILE), original);

    await put2(JSON.parse(original));
    t("내용이 같은 저장은 백업하지 않는다", listed(), old);

    await put2(doc(11));
    const after = listed();
    t("넘친 만큼 가장 오래된 것부터 지운다", after.length, BACKUP_KEEP);
    t("가장 오래된 하나가 지워진다", after.includes(old[0]), false);
    const fresh = after.filter((f) => !old.includes(f));
    t("새 백업이 하나 남는다", fresh.length, 1);
    t(
        "백업은 덮어쓰기 직전 내용이다",
        readFileSync(join(bdir, fresh[0]), "utf8"),
        original,
    );

    await put2(doc(12));
    t("1분 안의 다음 저장은 백업하지 않는다", listed(), after);
    t(
        "그래서 첫 백업이 그대로 남는다",
        readFileSync(join(bdir, fresh[0]), "utf8"),
        original,
    );

    await new Promise((r) => s2.close(r));
    rmSync(dir2, { recursive: true, force: true });
}

/* ---------------------------------------------------------------- 원자적 저장 */
group("원자적 저장");
{
    t(
        "임시 파일이 남지 않는다",
        readdirSync(dir).filter((f) => f.endsWith(".tmp")),
        [],
    );
    t(
        "파일은 항상 온전한 JSON 이다",
        typeof JSON.parse(readFileSync(DATA_PATH, "utf8")),
        "object",
    );
}

/* ------------------------------------------------------------ 깨진 파일 */
group("읽기 — 파일이 깨져 있을 때");
{
    /*
     * 없는 것과 깨진 것은 다릅니다. 없으면 첫 실행이라 빈 문서로 시작해도
     * 되지만, 깨진 것은 사고입니다. 둘을 같이 다루면 앱이 빈 화면으로
     * 시작해 다음 저장 때 원본을 덮어씁니다 — 실제로 그렇게 됐습니다.
     */
    const good = readFileSync(DATA_PATH, "utf8");
    writeFileSync(DATA_PATH, good.slice(0, Math.floor(good.length / 2)));

    const r = await fetch(url);
    /* 검사가 회귀했을 때 이 줄이 던지면 스위트가 통째로 죽어서, 무엇이
       틀렸는지 대신 스택이 찍힙니다. 안전하게 읽고 아래에서 짚습니다. */
    const info = await r.json().catch(() => ({}));
    t("깨진 파일은 200 으로 내주지 않는다", r.status, 500);
    t("깨졌다고 분명히 알린다", info.corrupt, true);
    t("404 와 구분된다 (없는 것이 아니라 사고)", r.status === 404, false);

    /* 저장까지 막지는 않습니다 — 백업에서 되돌린 것을 다시 쓸 수 있어야
       하고, 덮어쓰지 않는 판단은 앱(Persist.brokenFile)이 합니다. */
    t("고쳐 쓰는 길은 막지 않는다", (await put(doc(999))).status, 200);

    writeFileSync(DATA_PATH, good);
    t("되돌려 놓으면 다시 읽힌다", (await fetch(url)).status, 200);
}

/* ---------------------------------------------------------------- 우리 서버인지 */
group("__ping — 저장을 맡는 서버인지 알리는 응답");
{
    const info = await (await fetch(`${base}/__ping`)).json();
    t("save 가 true", info.save, true);
    t("어떤 파일을 맡는지 알려 준다", info.file, DATA_FILE);
    t("서버 경로를 흘리지 않는다", "root" in info, false);
    t("PID 를 흘리지 않는다", "pid" in info, false);
}

/* ---------------------------------------------------------------- 사라진 뒤 */
/*
 * 판 확인과 쓰기 사이에 다른 저장이 끼면, 둘 다 같은 판을 보고 통과합니다.
 * 그러면 한쪽은 200 을 받고도 파일에 남지 않습니다 — 그 창은 자기 기록이
 * 서버에 있다고 믿고, 다음에 합칠 때 "서버에서 지운 것" 으로 읽어 지웁니다.
 * 폰과 맥이 거의 같은 순간에 저장하면 일어나는 일이라, 여러 번 겹쳐 봅니다.
 */
group("동시에 — 같은 판으로 두 저장이 겹칠 때");
{
    let notOneEach = 0;
    let winnerLost = 0;
    for (let i = 0; i < 20; i++) {
        const head = (
            (await fetch(url, { method: "HEAD" })).headers.get("etag") || ""
        ).replaceAll('"', "");
        const send = (v) =>
            fetch(url, {
                method: "PUT",
                headers: {
                    "Content-Type": "application/json",
                    "If-Match": `"${head}"`,
                },
                body: JSON.stringify(doc(v)),
            });
        const [a, b] = await quiet(() =>
            Promise.all([send(100 + i), send(200 + i)]),
        );
        if ([a.status, b.status].sort().join() !== "200,409") notOneEach++;
        const winner = a.status === 200 ? 100 + i : 200 + i;
        const onDisk = JSON.parse(readFileSync(DATA_PATH, "utf8")).months[
            "2026-01"
        ].base;
        if (onDisk !== winner) winnerLost++;
    }
    t("하나는 200, 다른 하나는 409 (20번 겹쳐 봄)", notOneEach, 0);
    t("통과한 쪽의 내용이 파일에 남는다", winnerLost, 0);
}

/*
 * 파일이나 폴더가 없어진 채로 저장하면 어떻게 되는가.
 *
 * 둘 다 실제로 일어납니다. 저장소를 새로 내려받으면 data/ 가 없고(기록은
 * 올리지 않으니까요), 백업에서 되돌리다 파일을 지워 놓기도 합니다.
 *
 * 지켜야 할 것이 두 가지입니다. 폴더가 없다고 첫 저장이 죽으면 안 되고,
 * 반대로 파일이 사라졌다고 아무 확인 없이 새로 써도 안 됩니다 — 그 사이
 * 다른 창이 넣은 기록을 지우게 됩니다. 그래서 "없음" 도 하나의 판입니다.
 *
 * 파일과 폴더를 실제로 지우므로 이 그룹은 맨 뒤에 둡니다.
 */
group("사라진 뒤 — 파일도 폴더도 없을 때");
{
    const known = (
        (await fetch(url, { method: "HEAD" })).headers.get("etag") || ""
    ).replaceAll('"', "");
    unlinkSync(DATA_PATH);

    const gone = await put(doc(7), { "If-Match": `"${known}"` });
    const body = await gone.json();
    t("파일이 사라지면 옛 판으로 저장할 수 없다", gone.status, 409);
    t("'없음' 도 판으로 알려 준다", body.version, "none");
    t("합칠 상대가 없으므로 doc 은 null", body.doc, null);

    const retry = await put(doc(7), { "If-Match": '"none"' });
    t("알려 준 판으로 다시 시도하면 저장된다", retry.status, 200);
    t(
        "내용이 실제로 들어갔다",
        JSON.parse(readFileSync(DATA_PATH, "utf8")).months["2026-01"].base,
        7,
    );

    /* 임시 파일 자리를 폴더로 막아 저장을 실패시킵니다 */
    mkdirSync(`${DATA_PATH}.${process.pid}.tmp`, { recursive: true });
    const failed = await put(doc(8));
    t("저장하지 못하면 500", failed.status, 500);
    t(
        "실패해도 서버 안의 경로를 흘리지 않는다",
        (await failed.json()).error.includes("/"),
        false,
    );
    rmSync(`${DATA_PATH}.${process.pid}.tmp`, { recursive: true, force: true });

    /* 폴더째 없는 경우 — 새로 내려받은 저장소가 이 상태입니다 */
    rmSync(dir, { recursive: true, force: true });
    const fresh = await put(doc(9));
    t("폴더가 없어도 첫 저장이 된다", fresh.status, 200);
    t("파일이 생겼다", existsSync(DATA_PATH), true);
    t("되돌릴 이전이 없으니 백업도 없다", backups().length, 0);
}

srv.close();
rmSync(dir, { recursive: true, force: true });
finish();
