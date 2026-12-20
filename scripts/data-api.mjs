/**
 * 데이터 저장 API — 개발 서버(Vite)와 실행 서버(server.mjs)가 함께 씁니다.
 *
 * 한 벌만 두는 이유는 개발 중 동작과 실제 동작이 갈라지지 않게 하기 위해서입니다.
 * 저장 규칙(검증 → 백업 → 원자적 교체)이 개발 중과 실행 중에 갈리면
 * 개발하다 만든 기록만 형식이 다른 일이 생깁니다.
 *
 *   GET  /elec-data.json  읽기 (현재 판(version)을 ETag 로 함께 줍니다)
 *   HEAD /elec-data.json  판만 확인 (내용은 받지 않습니다)
 *   PUT  /elec-data.json  저장 (판 확인 → 형식 검증 → 백업 → 원자적 교체)
 *   GET  /__ping          저장을 맡는 우리 서버인지 확인
 */
import { createHash } from "node:crypto";
import {
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    unlinkSync,
    writeFileSync,
} from "node:fs";
import { open, readFile, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
export const APP_ID = "elec-meter";
export const DATA_FILE = "elec-data.json";

/*
 * 기록은 폴더 하나에 모아 둡니다.
 *
 * 파일 하나만 바인드 마운트하면 그 위로 rename 을 할 수 없습니다(EBUSY).
 * 저장은 임시 파일에 쓴 뒤 이름을 바꿔 치우는 방식이라, 그러면 아예
 * 저장이 안 됩니다. 폴더를 통째로 마운트하면 그 안에서의 rename 이라 괜찮습니다.
 */
export const DATA_DIR = process.env.DATA_DIR ?? join(ROOT, "data");
export const DATA_PATH = join(DATA_DIR, DATA_FILE);

const BACKUP_DIR = join(DATA_DIR, "backups");
/* 30개면 하루 몇 번 저장하는 집에서 1~3주 치뿐이라, 잃은 것을 늦게 알아채면
   백업에도 없습니다. 파일 하나가 몇 KB 라 넉넉히 둡니다. */
export const BACKUP_KEEP = 500;
const BACKUP_MIN_GAP_MS = 60_000;
const MAX_BODY = 8 * 1024 * 1024;
/* 거절한 뒤에도 남은 본문은 읽어서 버립니다(아래 readBody). 다만 끝없이 보내는
   상대까지 받아 줄 수는 없어, 이 배수를 넘으면 그때는 연결을 끊습니다. */
const DRAIN_LIMIT = MAX_BODY * 4;

let lastBackup = 0;

const pad = (n) => String(n).padStart(2, "0");

/**
 * 로그 맨 앞에 적는 시각. 서버도 같은 것을 씁니다.
 * 날짜까지 적지 않는 것은 `docker compose logs -t` 가 앞에 붙여 주기 때문입니다.
 */
export const clock = () => {
    const t = new Date();
    return `${pad(t.getHours())}:${pad(t.getMinutes())}:${pad(t.getSeconds())}`;
};

/* ---------------------------------------------------------------- 판(version) */

/**
 * 파일 내용에서 판을 뽑습니다.
 *
 * 창을 두 개 열면 각자 문서 전체를 들고 있다가 통째로 덮어씁니다.
 * 저장할 때 "내가 읽었던 판" 을 같이 보내게 하고 서버가 대조하면,
 * 그 사이 누가 먼저 저장했는지 알 수 있습니다.
 *
 * 수정 시각 대신 내용 해시를 쓰는 이유는, 파일을 손으로 되돌려 놓았을 때도
 * 정확히 알아보기 위해서입니다. 몇 MB 짜리라 비용은 무시할 만합니다.
 */
const versionOf = (text) =>
    createHash("sha1").update(text).digest("hex").slice(0, 16);

/*
 * 파일이 없는 상태도 하나의 판입니다.
 *
 * "없음" 을 판으로 세워 두지 않으면, 파일이 사라졌을 때 옛 판을 들고 온
 * 저장이 그냥 통과해 버립니다 — 그 사이 다른 창이 새로 만든 기록을 모르고
 * 지우게 됩니다. 값을 정해 두면 그 경우도 409 로 걸러지고, 앱은 받은 판을
 * 그대로 다시 보내 회복합니다.
 */
const NO_FILE = "none";

async function currentState(target) {
    if (!existsSync(target)) return { version: NO_FILE, text: null };
    const text = await readFile(target, "utf8");
    return { version: versionOf(text), text };
}

/* ---------------------------------------------------------------- 저장 */

/**
 * 저장 직전 내용을 backups/ 로 옮겨 둡니다.
 * 값을 고칠 때마다 저장되므로, 내용이 실제로 바뀌었고 마지막 백업에서
 * 충분히 지났을 때만 남겨야 쓸모 있는 시점들이 보관됩니다.
 */
function backup(target, nextText) {
    if (!existsSync(target)) return;
    let prev;
    try {
        prev = readFileSync(target, "utf8");
    } catch {
        return;
    }
    if (prev === nextText) return;

    const now = Date.now();
    if (lastBackup && now - lastBackup < BACKUP_MIN_GAP_MS) return;
    lastBackup = now;

    try {
        mkdirSync(BACKUP_DIR, { recursive: true });
        const d = new Date();
        /* 날짜와 시각을 같은 순간에서 뽑습니다 — clock() 을 쓰면 자정을
           넘기는 찰나에 날짜는 어제, 시각은 오늘인 이름이 나옵니다. */
        const stamp =
            `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}` +
            `-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
        writeFileSync(join(BACKUP_DIR, `elec-data-${stamp}.json`), prev);

        const olds = readdirSync(BACKUP_DIR)
            .filter((f) => f.startsWith("elec-data-"))
            .sort();
        for (const f of olds.slice(0, -BACKUP_KEEP))
            unlinkSync(join(BACKUP_DIR, f));
    } catch {
        // 백업은 부가 기능 — 실패해도 저장은 진행합니다
    }
}

/**
 * 임시 파일에 다 쓴 뒤 이름을 바꿔 치웁니다.
 * 원본을 직접 열어 쓰면 도중에 죽었을 때 반쪽짜리 JSON 이 남습니다.
 * rename 은 같은 파일시스템 안에서 원자적이라, 어느 순간에 죽든
 * 파일에는 이전 내용이나 새 내용 중 하나만 있습니다.
 */
async function saveAtomic(target, text) {
    /* 저장소를 새로 내려받으면 data/ 가 없습니다 — 기록은 올리지 않으니까요.
       폴더가 없으면 임시 파일부터 ENOENT 로 죽어 첫 저장이 통째로 실패합니다.
       쓰기 직전에 만들어 두면 폴더가 사라진 뒤에도 같은 길로 회복됩니다. */
    mkdirSync(DATA_DIR, { recursive: true });
    backup(target, text);
    /* 프로세스마다 다른 이름 — 개발 서버와 컨테이너가 같은 data/ 에 동시에
       쓰면 한 임시 파일에 겹쳐 써서 깨진 JSON 이 남을 수 있습니다 */
    const tmp = `${target}.${process.pid}.tmp`;
    const fh = await open(tmp, "w");
    try {
        try {
            await fh.writeFile(text, "utf8");
            await fh.sync();
        } finally {
            await fh.close();
        }
        await rename(tmp, target);
    } catch (e) {
        await rm(tmp, { force: true }).catch(() => {}); // 쓰다 만 임시 파일을 남기지 않습니다
        throw e;
    }
}

/**
 * 저장은 한 번에 하나씩 합니다.
 *
 * 판 확인과 쓰기 사이에 다른 저장이 끼면 둘 다 같은 판을 보고 통과하고,
 * 같은 임시 파일에 겹쳐 씁니다. 그러면 한쪽은 200 을 받고도 파일에 남지
 * 않습니다 — 그 창은 자기 기록이 서버에 있다고 믿다가, 다음에 합칠 때
 * "서버에서 지운 것" 으로 읽어 정말로 지웁니다. 검사에서 같은 판으로 두
 * 저장을 겹치면 스무 번에 열네 번꼴로 그렇게 됐습니다.
 */
let saving = Promise.resolve();
function oneAtATime(task) {
    const run = saving.then(task);
    saving = run.catch(() => {});
    return run;
}

/* ---------------------------------------------------------------- 미들웨어 */

const json = (res, code, obj) => {
    const body = JSON.stringify(obj);
    res.writeHead(code, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": Buffer.byteLength(body),
        "Cache-Control": "no-store",
    });
    res.end(body);
};

/**
 * 요청 본문을 문자열로 읽습니다. MAX_BODY 를 넘으면 tooLarge 로 거절합니다.
 *
 * 거절한 뒤에도 남은 본문은 끝까지 읽어서 버립니다. 상대는 그 순간에도 본문을
 * 올리는 중이라, 여기서 멈추거나(pause) 연결을 닫으면 상대의 쓰기가 끊기면서
 * (EPIPE) 413 응답을 받기도 전에 "연결이 끊겼다" 로 끝납니다. 예전에는 멈추고
 * Connection: close 로 닫았는데, 검사에서 두 번에 한 번꼴로 그렇게 죽었습니다.
 * 읽어서 버리면 413 이 제대로 닿고 연결도 다시 쓸 수 있습니다.
 */
function readBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        let over = false;
        req.on("data", (c) => {
            size += c.length;
            if (over) {
                if (size > DRAIN_LIMIT) req.destroy();
                return;
            }
            if (size > MAX_BODY) {
                over = true;
                chunks.length = 0;
                const err = new Error("본문이 너무 큽니다.");
                err.tooLarge = true;
                reject(err);
                return;
            }
            chunks.push(c);
        });
        req.on("end", () => {
            if (!over) resolve(Buffer.concat(chunks).toString("utf8"));
        });
        req.on("error", reject);
    });
}

/**
 * 이 서버가 저장을 맡는 우리 서버인지 알리는 응답.
 *
 * 앱은 save 하나만 봅니다 — 그냥 정적 서버라면 이 경로가 아예 없어서
 * 요청이 실패하고, 그때 앱은 파일 접근 API 나 브라우저 저장소로 물러섭니다.
 * app · file 은 사람이 curl 로 확인할 때 무엇을 만난 것인지 알아보라고 둡니다.
 */
export function pingPayload() {
    return { app: APP_ID, save: true, file: DATA_FILE };
}

/**
 * Node 의 (req, res, next) 미들웨어를 돌려줍니다.
 * Vite 개발 서버와 실행 서버가 같은 함수를 씁니다.
 */
export function dataApi() {
    const target = DATA_PATH;

    return async function handle(req, res, next) {
        const route = (req.url || "").split("?")[0];

        if (route === "/__ping") return json(res, 200, pingPayload());

        /* HEAD 도 받습니다 — 판만 확인하려고 내용을 통째로 내려받을 이유가 없습니다. */
        if (
            (req.method === "GET" || req.method === "HEAD") &&
            route === `/${DATA_FILE}`
        ) {
            const { version, text } = await currentState(target);
            if (text == null)
                return json(res, 404, { error: "데이터 파일이 없습니다." });

            /*
             * 내려주기 전에 읽을 수 있는 JSON 인지 봅니다.
             *
             * 깨진 파일을 그냥 200 으로 내주면 앱은 파싱에 실패하고, 그것을
             * "파일이 없다" 와 똑같이 받아들입니다. 그러고는 빈 문서로 시작해
             * 다음 저장 때 원본을 덮어씁니다 — 실제로 그렇게 됩니다.
             *
             * 없는 것과 깨진 것은 다릅니다. 없는 것은 첫 실행이라 덮어써도
             * 되지만, 깨진 것은 사고라 손대면 안 됩니다. 그 둘을 앱이
             * 가릴 수 있도록 여기서 갈라 줍니다.
             */
            try {
                JSON.parse(text);
            } catch {
                console.log(`  ${clock()}  읽을 수 없는 파일  ${DATA_FILE}`);
                return json(res, 500, {
                    error: "데이터 파일이 깨져 있습니다.",
                    corrupt: true,
                });
            }

            res.writeHead(200, {
                "Content-Type": "application/json; charset=utf-8",
                "Content-Length": Buffer.byteLength(text),
                "Cache-Control": "no-store",
                ETag: `"${version}"`,
            });
            return res.end(req.method === "HEAD" ? undefined : text);
        }

        if (req.method === "PUT") {
            const name = route.split("/").pop();
            if (name !== DATA_FILE) {
                return json(res, 403, { error: `허용되지 않은 파일: ${name}` });
            }
            let text;
            try {
                text = await readBody(req);
                JSON.parse(text); // 깨진 데이터로 원본을 덮어쓰지 않도록 검증
            } catch (e) {
                /* 남은 본문은 readBody 가 계속 읽어 버리므로 연결은 멀쩡합니다 */
                if (e.tooLarge) return json(res, 413, { error: e.message });
                /* 형식이 틀린 것은 다 받고 나서 안 것이라 연결은 멀쩡합니다 */
                return json(res, 400, { error: e.message });
            }

            return oneAtATime(async () => {
                /* 내가 읽었던 판이 아직 그대로인지 확인합니다.
                   다르면 그 사이 다른 창이 저장한 것이므로, 덮어쓰지 않고
                   현재 내용을 돌려줘서 부르는 쪽이 합치도록 합니다. */
                const before = await currentState(target);
                const ifMatch = (req.headers["if-match"] || "").replaceAll(
                    '"',
                    "",
                );
                if (ifMatch && ifMatch !== before.version) {
                    return json(res, 409, {
                        error: "다른 창에서 먼저 저장했습니다.",
                        version: before.version,
                        doc: before.text ? JSON.parse(before.text) : null,
                    });
                }

                try {
                    await saveAtomic(target, text);
                } catch (e) {
                    /* 까닭은 서버 로그에만 남깁니다 — 응답에 실으면 서버 안의
                       실제 경로가 그대로 브라우저까지 나갑니다. __ping 이
                       경로를 감추는 것과 같은 이유입니다. */
                    console.log(
                        `  ${clock()}  저장 실패  ${DATA_FILE}  ${e.message}`,
                    );
                    return json(res, 500, { error: "저장하지 못했습니다." });
                }
                console.log(
                    `  ${clock()}  저장됨  ${DATA_FILE}  ` +
                        `${(Buffer.byteLength(text) / 1024).toFixed(1)} KB`,
                );
                return json(res, 200, {
                    ok: true,
                    bytes: Buffer.byteLength(text),
                    version: versionOf(text),
                });
            });
        }

        return next ? next() : json(res, 404, { error: "없는 경로" });
    };
}
