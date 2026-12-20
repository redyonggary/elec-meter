#!/usr/bin/env node
/**
 * 저장 계층 회귀 테스트 —  npm run test:stores
 *
 * 기록을 잃지 않게 막는 마지막 방어선입니다.
 *   * 창을 두 개 열었을 때 나중 저장이 먼저 것을 지우지 않는가 (409 → 합치기)
 *   * 지운 기록이 합치는 과정에서 되살아나지 않는가 — 다른 창이든,
 *     다른 기기에 남은 묵은 사본이든 (서버와 마지막으로 맞춘 판과 견주기)
 *   * 파일과 브라우저 사본이 둘 다 있을 때 한쪽을 잃지 않는가
 *   * 백업을 덮어쓰면 그대로 돌아가는가 — 열어 둔 창이 있어도
 *   * 저장이 들어갔는데 응답이 끊겨도 다른 기기가 지운 것을 되살리지 않는가
 *   * 파일이 사라졌다가 묵은 사본으로 다시 만들어져도 기록을 잃지 않는가
 *   * 더 새 앱이 만든 파일을 옛 앱이 덮어쓰지 않는가
 *
 * 여기는 지금까지 브라우저에서 눈으로만 확인했습니다. 눈으로 보는 것은
 * "이번에는 됐다" 는 말밖에 못 하고, 다음에 고칠 때 지켜 주지 않습니다.
 *
 * 브라우저가 있어야 도는 코드라, 브라우저인 척하는 것들을 세워 놓고 부릅니다.
 * 세워 두는 것이 실제와 어긋나면 검사가 거짓말을 하므로, 흉내는 서버가 실제로
 * 하는 일(판 대조 → 409 → 현재 내용 동봉)에 맞춰 두었습니다.
 */
import { runner } from "./scripts/tiny-test.mjs";

const { t, group, finish } = runner();

/* ---------------------------------------------------------------- 흉내 낼 것들 */

/** 브라우저 저장소 */
const ls = new Map();
globalThis.localStorage = {
    getItem: (k) => (ls.has(k) ? ls.get(k) : null),
    setItem: (k, v) => ls.set(k, String(v)),
    removeItem: (k) => ls.delete(k),
};

/* 파일 접근 API 는 없는 환경으로 둡니다 — 서버와 브라우저 저장소만 봅니다 */
globalThis.window = { isSecureContext: true };
globalThis.location = { protocol: "https:" };
globalThis.indexedDB = undefined;
globalThis.alert = () => {};

/**
 * 서버 흉내. 진짜 data-api 와 같은 규칙으로 답합니다 —
 * 판이 다르면 409 와 함께 지금 내용을 돌려주고, 파일이 없는 상태도
 * "none" 이라는 판으로 셉니다.
 *
 * 네트워크가 끊기는 자리도 흉내 냅니다. 저장이 틀어지는 것은 대개 그런
 * 순간이라, 매끄러운 경로만 보면 검사가 늘 통과합니다.
 */
const server = {
    on: true, // 서버가 응답하는가
    corrupt: false, // 파일이 읽을 수 없는 상태인가
    dropNextGet: false, // 다음 GET 한 번만 실패 — 판(HEAD)은 보이는데 내용을 못 받는 순간
    cutNextGetBody: false, // 다음 GET 은 판(ETag)까지 오고 내용을 받다 끊김
    loseNextPutResponse: false, // 다음 PUT 은 파일에 들어가는데 응답이 끊김
    duringPut: null, // PUT 이 오가는 사이 한 번 부를 것 — 그 틈에 입력하는 사람 흉내
    duringGet: null, // GET 이 오가는 사이 한 번 부를 것
    holdPutResponse: null, // 다음 PUT 은 서버가 판단한 뒤 이것이 끝날 때까지 답을 붙잡아 둠
    inFlight: 0, // 지금 오가는 PUT 수
    maxInFlight: 0, // 한꺼번에 오간 PUT 이 가장 많았을 때
    doc: null, // 지금 파일에 든 것
    n: 0,
    puts: 0,
    conflicts: 0,
    get version() {
        return this.doc ? String(this.n) : "none";
    },
    set(doc) {
        this.doc = doc ? structuredClone(doc) : null;
        this.n++;
    },
};

globalThis.fetch = async (url, opts = {}) => {
    const method = opts.method || "GET";
    /* 응답은 매번 새로 풀어 줍니다. 진짜 네트워크가 그렇고, 같은 객체를
       넘기면 앱이 받은 것을 고칠 때 "서버 파일" 까지 함께 바뀌어 버립니다 —
       그러면 저장이 실패해도 파일에 들어간 것처럼 보입니다. */
    const reply = (status, body, headers = {}) => ({
        ok: status >= 200 && status < 300,
        status,
        headers: { get: (h) => headers[h.toLowerCase()] ?? null },
        json: async () => structuredClone(body),
    });

    if (!server.on) throw new Error("서버 없음");

    if (String(url).includes("__ping"))
        return reply(200, { app: "elec-meter", save: true });

    if (String(url).includes("elec-data.json")) {
        if (method === "GET") {
            const during = server.duringGet;
            server.duringGet = null;
            during?.();
            if (server.dropNextGet) {
                server.dropNextGet = false;
                throw new Error("내용을 받는 중에 끊김");
            }
        }
        if (method === "GET" || method === "HEAD") {
            /* 깨진 파일은 404 가 아닙니다 — 없는 것과 사고를 갈라 줍니다 */
            if (server.corrupt)
                return reply(500, {
                    error: "데이터 파일이 깨져 있습니다.",
                    corrupt: true,
                });
            if (!server.doc)
                return reply(404, { error: "데이터 파일이 없습니다." });
            const r = reply(200, server.doc, { etag: `"${server.version}"` });
            if (method === "GET" && server.cutNextGetBody) {
                server.cutNextGetBody = false;
                r.json = async () => {
                    throw new TypeError("내용을 받다 끊김");
                };
            }
            return r;
        }
        if (method === "PUT") {
            server.puts++;
            server.inFlight++;
            server.maxInFlight = Math.max(server.maxInFlight, server.inFlight);
            try {
                const r = putReply(opts);
                const hold = server.holdPutResponse;
                server.holdPutResponse = null;
                await hold?.();
                return r;
            } finally {
                server.inFlight--;
            }
        }
    }
    throw new Error("모르는 주소: " + url);

    /* 서버가 PUT 을 받아 판단한 결과. 답은 holdPutResponse 로 늦출 수 있습니다 —
       409 에 실리는 내용은 판단한 순간의 것입니다. */
    function putReply(opts) {
        const body = opts.body; // 진짜 fetch 처럼 부른 순간의 내용
        const during = server.duringPut;
        server.duringPut = null;
        during?.();
        const sent = (opts.headers?.["If-Match"] || "").replaceAll('"', "");
        if (sent && sent !== server.version) {
            server.conflicts++;
            return reply(409, {
                error: "다른 창에서 먼저 저장했습니다.",
                version: server.version,
                doc: server.doc,
            });
        }
        server.set(JSON.parse(body));
        if (server.loseNextPutResponse) {
            server.loseNextPutResponse = false;
            throw new TypeError("저장은 됐는데 응답이 끊김");
        }
        return reply(200, { ok: true, version: server.version });
    }
};

/* 흉내를 다 세운 뒤에 불러옵니다 — backends.js 는 불러오는 순간
   window 를 보고 파일 접근 API 를 쓸 수 있는지 정합니다. */
const { createPinia, setActivePinia } = await import("pinia");
const { Persist } = await import("./src/stores/persist.js");
const { useMeterStore } = await import("./src/stores/meter.js");
const { ServerStore, FileStore } = await import("./src/stores/backends.js");

const rec = (id, day, v) => ({
    id,
    t: new Date(2026, 7, day, 12).toISOString(),
    v,
});
const docOf = (months) => ({ version: 1, months });

/** 창을 새로 여는 것과 같습니다 — 스토어도 저장 상태도 처음부터 */
async function freshWindow() {
    setActivePinia(createPinia());
    Object.assign(Persist, {
        mode: "memory",
        source: "none",
        needsPermission: false,
        fileFound: false,
        dirty: false,
        lastError: "",
        tooNew: false,
        brokenFile: false,
        synced: null,
        removed: new Set(),
        pending: [],
        _local: null,
        _edits: 0,
        _sending: null,
        _again: false,
    });
    clearTimeout(Persist._timer);
    ServerStore.corrupt = false;
    ServerStore.available = false;
    ServerStore.version = null;
    ServerStore.lineage = undefined;
    ServerStore.writes = [];
    const store = useMeterStore();
    await store.init();
    return store;
}

/**
 * 저장은 잠깐 묶였다가 나갑니다(CONFIG.saveDebounceMs). 그보다 짧게 기다리면
 * 아직 아무것도 나가지 않은 상태를 보고 "안 됐다" 고 잘못 짚습니다.
 * 설정값을 그대로 읽어 여유를 얹습니다 — 나중에 그 값을 바꿔도 따라옵니다.
 */
const { CONFIG } = await import("./src/config.js");
const { DATA_VERSION } = await import("./src/schema.js");
const settle = () =>
    new Promise((r) => setTimeout(r, CONFIG.saveDebounceMs + 150));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const valueIn = (store, v) => store.readings("2026-09").some((r) => r.v === v);
const fileHasValue = (v) =>
    (server.doc?.months["2026-09"]?.rec ?? []).some((r) => r.v === v);

/* ---------------------------------------------------------------- 어디에 저장하나 */
group("저장할 곳 고르기");
{
    ls.clear();
    server.on = true;
    server.set(null);
    const store = await freshWindow();
    t("서버가 있으면 서버에 씁니다", store.status.mode, "server");

    ls.clear();
    server.on = false;
    const store2 = await freshWindow();
    t("서버가 없으면 브라우저 저장소로", store2.status.mode, "local");
    server.on = true;
}

/* ---------------------------------------------------------------- 창 두 개 */
group("창을 두 개 열어도 기록이 사라지지 않는가");
{
    ls.clear();
    server.set(docOf({ "2026-09": { base: 100, rec: [rec("a", 20, 110)] } }));

    const mine = await freshWindow();
    t("서버에 있던 것을 읽어 온다", mine.readings("2026-09").length, 1);

    /* 그 사이 다른 창이 자기 기록을 넣고 저장했습니다 */
    server.set(
        docOf({
            "2026-09": {
                base: 100,
                rec: [rec("a", 20, 110), rec("b", 21, 120)],
            },
        }),
    );

    const before = server.conflicts;
    mine.addReading(new Date(2026, 7, 22, 12), 130); // 내 기록 — 판이 어긋납니다
    await settle();

    t("판이 어긋난 것을 서버가 알아챈다", server.conflicts > before, true);

    const ids = server.doc.months["2026-09"].rec.map((r) => r.id);
    t("다른 창 기록이 살아남는다", ids.includes("b"), true);
    t("내 기록도 들어간다", server.doc.months["2026-09"].rec.length, 3);
}

{
    /* 합쳐 다시 보내는 사이 또 다른 창이 저장했습니다. 거기서 멈추면 가려진
       탭은 다시 시도할 계기가 없어, 그 입력이 그 탭 메모리에만 남습니다 —
       같은 브라우저의 다른 탭이 사본을 덮어쓰고, iOS 가 그 탭을 버리면
       사라집니다. */
    ls.clear();
    const a = rec("a", 20, 110);
    server.set(docOf({ "2026-09": { base: 100, rec: [a] } }));
    const mine = await freshWindow();
    const b = rec("b", 21, 120);
    const c = rec("c", 22, 125);
    server.set(docOf({ "2026-09": { base: 100, rec: [a, b] } }));
    server.duringPut = () => {
        server.duringPut = () =>
            server.set(docOf({ "2026-09": { base: 100, rec: [a, b, c] } }));
    };
    mine.addReading(new Date(2026, 7, 23, 12), 130);
    await settle();
    const got = server.doc.months["2026-09"].rec.map((r) => r.v);
    t("또 부딪쳐도 곧바로 다시 합쳐 저장한다", got, [110, 120, 125, 130]);
    t("저장 안 됨으로 남지 않는다", Persist.dirty, false);
}

{
    /* 넣자마자 "저장 안 됨" 으로 보여야 합니다. 탭을 가릴 때 이 값을 보고
       곧바로 보내는데(App.vue), 저장이 끝날 때에야 옮기면 묶어 두는 사이
       가린 탭은 보내지도 않고 얼려집니다. */
    ls.clear();
    server.set(docOf({ "2026-09": { base: 100, rec: [rec("a", 20, 110)] } }));
    const store = await freshWindow();
    store.addReading(new Date(2026, 7, 23, 12), 130);
    t("넣자마자 저장 안 됨으로 보인다", store.status.dirty, true);
    await settle();
    t("저장이 끝나면 풀린다", store.status.dirty, false);
}
{
    /* 한 창에서 저장 둘이 겹쳐 나가면, 늦게 도착한 409 가 그보다 새 판과
       견줘 합쳐집니다. 그러면 다른 기기가 넣은 것은 "서버에서 지운 것",
       지운 것은 "서버에서 넣은 것" 으로 읽힙니다. 한 창은 한 번에 하나만
       보냅니다. */
    ls.clear();
    const a = rec("a", 20, 110);
    const m1 = rec("m1", 21, 120);
    const m2 = rec("m2", 22, 125);
    server.set(docOf({ "2026-09": { base: 100, rec: [a] } }));
    const store = await freshWindow();
    server.set(docOf({ "2026-09": { base: 100, rec: [a, m1] } })); // Mac
    let release;
    const held = new Promise((r) => (release = r));
    server.holdPutResponse = async () => {
        /* 이 PUT 의 409 가 오가는 사이 Mac 이 a 를 지우고 m2 를 넣음 */
        server.set(docOf({ "2026-09": { base: 100, rec: [m1, m2] } }));
        await held;
    };
    server.maxInFlight = 0;
    store.addReading(new Date(2026, 7, 23, 12), 130);
    await sleep(CONFIG.saveDebounceMs + 50); // 첫 PUT 이 나가 답을 기다림
    store.addReading(new Date(2026, 7, 24, 12), 140);
    await sleep(CONFIG.saveDebounceMs + 50); // 그 사이 두 번째 저장 차례
    release();
    await settle();
    await settle();
    t("한 창은 서버에 한 번에 하나만 보낸다", server.maxInFlight, 1);
    const ids2 = server.doc.months["2026-09"].rec.map((r) => r.id);
    t(
        "늦게 온 409 가 다른 기기가 넣은 것을 지우지 않는다",
        ids2.includes("m2"),
        true,
    );
    t("다른 기기가 지운 것을 되살리지 않는다", ids2.includes("a"), false);
    const vals = server.doc.months["2026-09"].rec.map((r) => r.v);
    t(
        "기다리던 입력도 들어간다",
        [130, 140].every((v) => vals.includes(v)),
        true,
    );
    t("다 보내면 저장 안 됨이 풀린다", Persist.dirty, false);
}

{
    /* 보내는 사이 넣은 것은 그 저장이 끝난 뒤 곧바로 이어 보냅니다 */
    ls.clear();
    server.set(docOf({ "2026-09": { base: 100, rec: [rec("a", 20, 110)] } }));
    const store = await freshWindow();
    let release;
    const held = new Promise((r) => (release = r));
    server.holdPutResponse = () => held;
    store.addReading(new Date(2026, 7, 23, 12), 130);
    await sleep(CONFIG.saveDebounceMs + 50);
    store.addReading(new Date(2026, 7, 24, 12), 140);
    await sleep(CONFIG.saveDebounceMs + 50);
    release();
    await settle();
    t("보내는 사이 넣은 것도 이어서 보낸다", fileHasValue(140), true);
    t("그 뒤 저장 안 됨이 풀린다", Persist.dirty, false);
}

/* ---------------------------------------------------------------- 지운 것 */
/*
 * 합치기는 "서버와 마지막으로 맞춘 판" 과 견줍니다. 그 판에 있던 기록이
 * 한쪽에서 빠졌으면 지운 것이고, 없던 기록이 한쪽에 생겼으면 넣은 것입니다.
 * 그 판을 모르던 때에는 합집합으로 합쳐서, 다른 기기의 묵은 사본이 지운
 * 기록을 되살렸습니다.
 */
const ids = (store, key = "2026-09") => store.readings(key).map((r) => r.id);
const fileIds = (key = "2026-09") =>
    (server.doc.months[key]?.rec ?? []).map((r) => r.id);
const sept = (...recs) => docOf({ "2026-09": { base: 100, rec: recs } });

group("지운 기록이 되살아나지 않는가");
{
    ls.clear();
    server.set(sept(rec("a", 20, 110), rec("b", 21, 120)));
    const store = await freshWindow();
    store.removeReading("2026-09", "a");
    await settle();
    t("지운 것이 파일에서도 빠진다", fileIds(), ["b"]);
}
{
    /* 이 기기의 브라우저 사본에는 a 가 남아 있는데, 다른 기기에서 a 를
       지웠습니다. 이 기기에서 앱을 다시 열어도 a 가 돌아오면 안 됩니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110), rec("b", 21, 120)));
    await freshWindow();
    server.set(sept(rec("b", 21, 120))); // 다른 기기가 a 를 지움
    const again = await freshWindow();
    await settle(); // 다시 열 때 합친 것을 파일에 쓰는 데도 잠깐 걸립니다
    t("다른 기기에서 지운 것이 다시 열어도 돌아오지 않는다", ids(again), ["b"]);
    t("파일에도 돌아가지 않는다", fileIds(), ["b"]);
}
{
    /* 창을 열어 둔 채 다른 창이 a 를 지웠고, 이 창은 아직 그걸 모르고
       새 기록을 넣습니다. 서버가 409 를 돌려주면 합쳐서 다시 씁니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110), rec("b", 21, 120)));
    const store = await freshWindow();
    server.set(sept(rec("b", 21, 120))); // 다른 창이 a 를 지움
    store.addReading(new Date(2026, 7, 23, 12), 140);
    await settle();
    t(
        "다른 창이 지운 것이 내 저장으로 돌아가지 않는다",
        fileIds().includes("a"),
        false,
    );
    t("내가 넣은 것은 들어간다", fileIds().length, 2);
    t("화면에서도 빠진다", ids(store).includes("a"), false);
}
{
    /* 합치는 요청이 오가는 사이에 하나를 더 넣으면, 그 입력은 합치기 전
       사본으로 저장 대기에 걸립니다. 그대로 나가면 합친 것을 덮어써
       상대가 지운 것은 살리고 넣은 것은 지웁니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110), rec("b", 21, 120)));
    const store = await freshWindow();
    server.set(sept(rec("b", 21, 120), rec("d", 22, 130))); // 다른 창: a 지움, d 넣음
    server.duringPut = () => store.addReading(new Date(2026, 7, 24, 12), 150);
    store.addReading(new Date(2026, 7, 23, 12), 140);
    await settle();
    await settle();
    t(
        "합치는 사이 넣어도 지운 것이 돌아오지 않는다",
        fileIds().includes("a"),
        false,
    );
    t(
        "합치는 사이 넣어도 상대가 넣은 것이 남는다",
        fileIds().includes("d"),
        true,
    );
    t("그 사이 넣은 것도 들어간다", fileIds().length, 4);
}
{
    /* 서버에 닿지 않는 동안 지운 것 — 다시 닿았을 때 서버 쪽 사본으로
       되살아나면 안 됩니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110), rec("b", 21, 120)));
    const store = await freshWindow();
    server.on = false;
    store.removeReading("2026-09", "a");
    await settle();
    server.on = true;
    const again = await freshWindow();
    await settle(); // 다시 열 때 합친 것을 파일에 쓰는 데도 잠깐 걸립니다
    t("서버가 없을 때 지운 것도 돌아오지 않는다", ids(again), ["b"]);
    t("다시 닿으면 파일에서도 빠진다", fileIds(), ["b"]);
}

/* ---------------------------------------------------------------- 넣은 것 */
group("어디서 넣었든 넣은 기록은 남는가");
{
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    const store = await freshWindow();
    server.on = false;
    store.addReading(new Date(2026, 7, 23, 12), 140);
    await settle();
    server.on = true;
    server.set(sept(rec("a", 20, 110), rec("b", 21, 120))); // 그 사이 다른 기기가 b 를 넣음
    const again = await freshWindow();
    await settle(); // 다시 열 때 합친 것을 파일에 쓰는 데도 잠깐 걸립니다
    t(
        "서버가 없을 때 넣은 것과 다른 기기가 넣은 것이 모두 남는다",
        ids(again).length,
        3,
    );
    t("파일에도 모두 들어간다", fileIds().length, 3);
}
{
    /* 따라잡은 뒤에는 브라우저 사본도 따라잡아야 합니다. 맞춘 판만 앞서고
       사본이 뒤처지면, 다음에 열 때 사본에 없는 것을 "이 기기에서 지운 것"
       으로 읽어 다른 창이 넣은 기록을 지웁니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    const store = await freshWindow();
    server.set(sept(rec("a", 20, 110), rec("b", 21, 120))); // 다른 창이 b 를 넣음
    await store.refreshIfStale();
    const again = await freshWindow();
    await settle(); // 다시 열 때 합친 것을 파일에 쓰는 데도 잠깐 걸립니다
    t("따라잡은 뒤 다시 열어도 다른 창이 넣은 것이 남는다", ids(again), [
        "a",
        "b",
    ]);
    t("파일에서도 빠지지 않는다", fileIds(), ["a", "b"]);
}
{
    /* 맞춘 판을 남기기 전의 앱이 쓴 사본 — 무엇을 지웠는지 알 길이 없으니
       예전처럼 모두 살립니다. 잃는 것보다 되살아나는 편이 낫습니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    ls.set(
        CONFIG.storageKey,
        JSON.stringify(sept(rec("a", 20, 110), rec("z", 25, 160))),
    );
    const again = await freshWindow();
    await settle(); // 다시 열 때 합친 것을 파일에 쓰는 데도 잠깐 걸립니다
    t("맞춘 판이 없는 옛 사본은 예전처럼 모두 살린다", ids(again), ["a", "z"]);
}

/* ---------------------------------------------------------------- 되돌리기 */
group("백업을 덮어쓰면 그대로 돌아가는가");
{
    ls.clear();
    server.set(sept(rec("a", 20, 110), rec("b", 21, 120)));
    const store = await freshWindow();
    store.removeReading("2026-09", "a");
    store.addReading(new Date(2026, 7, 23, 12), 140);
    await settle();
    server.set(sept(rec("a", 20, 110), rec("b", 21, 120))); // 백업을 원본 자리에 덮어씀
    const again = await freshWindow();
    await settle(); // 다시 열 때 합친 것을 파일에 쓰는 데도 잠깐 걸립니다
    t("지웠던 기록이 돌아온다", ids(again).includes("a"), true);
    t("되돌린 시점 뒤에 넣은 기록은 빠진다", ids(again), ["a", "b"]);
    t("파일도 백업 그대로", fileIds(), ["a", "b"]);
}
{
    /* 되돌릴 때 열어 둔 창이 있고, 그 창에서 무언가를 넣었습니다.
       되돌린 것은 지키고 새로 넣은 것만 얹어야 합니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    const store = await freshWindow();
    store.addReading(new Date(2026, 7, 23, 12), 140); // 되돌릴 대상
    await settle();
    server.set(sept(rec("a", 20, 110))); // 백업을 덮어씀
    store.addReading(new Date(2026, 7, 24, 12), 150); // 열린 창에서 새로 넣음
    await settle();
    t("열린 창이 저장해도 되돌린 것이 유지된다", fileIds().length, 2);
    t(
        "열린 창에서 새로 넣은 것은 남는다",
        server.doc.months["2026-09"].rec.some((r) => r.v === 150),
        true,
    );
}

{
    /* 열어 둔 창에서 지운 기록을 백업으로 되돌렸습니다. 그 창은 지운 것이
       서버에 들어간 것을 이미 확인했으니, 나중에 저장하면서 되돌린 기록을
       다시 지우면 안 됩니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110), rec("d", 21, 120)));
    const store = await freshWindow();
    store.removeReading("2026-09", "d");
    await settle();
    server.set(sept(rec("a", 20, 110), rec("d", 21, 120))); // 백업을 덮어씀
    store.addReading(new Date(2026, 7, 24, 12), 150); // 열린 창에서 새로 넣음
    await settle();
    t(
        "열린 창이 지웠던 기록도 되돌린 대로 남는다",
        fileIds().includes("d"),
        true,
    );
}
{
    /* 전체 초기화를 되돌린 경우 — 되돌린 기록 전부입니다 */
    ls.clear();
    server.set(sept(rec("a", 20, 110), rec("d", 21, 120)));
    const store = await freshWindow();
    store.clearAll();
    await settle();
    server.set(sept(rec("a", 20, 110), rec("d", 21, 120))); // 백업을 덮어씀
    store.addReading(new Date(2026, 7, 24, 12), 150);
    await settle();
    t("전체 초기화도 되돌린 대로 남는다", fileIds().length, 3);
}
{
    /* 지운 것이 합쳐 저장하는 길(409)로 들어간 경우도 같습니다 */
    ls.clear();
    server.set(sept(rec("a", 20, 110), rec("d", 21, 120)));
    const store = await freshWindow();
    server.set(sept(rec("a", 20, 110), rec("d", 21, 120), rec("q", 22, 130))); // 다른 기기가 q
    store.removeReading("2026-09", "d");
    await settle();
    server.set(sept(rec("a", 20, 110), rec("d", 21, 120))); // 백업을 덮어씀
    store.addReading(new Date(2026, 7, 24, 12), 150);
    await settle();
    t(
        "합쳐 저장한 삭제도 되돌린 뒤 다시 지우지 않는다",
        fileIds().includes("d"),
        true,
    );
}

/* ---------------------------------------------------------------- 끊김·겹침 */
/*
 * 맞춘 판과 견주는 합치기는 그 판이 맞을 때만 옳습니다. 판이 서버보다 앞서
 * 나가면 서버에 없는 것을 "서버에서 지운 것" 으로 읽어 지우고, 판을 모른 채
 * 저장하면 서버를 덮어씁니다. 그런 일은 네트워크가 끊기거나 입력이 요청과
 * 겹치는 순간에 일어나서, 그 순간들을 하나씩 세워 봅니다.
 */

group("끊기거나 겹쳐도 기록을 잃지 않는가");
{
    /* 파일이 옮겨지거나 지워지면 서버는 "파일이 없다" 는 판으로 409 를
       줍니다. 받은 내용이 없는 것을 "서버가 다 지웠다" 로 읽으면 안 됩니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110), rec("b", 21, 120), rec("c", 22, 130)));
    const store = await freshWindow();
    server.set(null);
    store.addReading(new Date(2026, 7, 24, 12), 150);
    await settle();
    t(
        "파일이 사라진 뒤 저장해도 보던 기록을 지우지 않는다",
        fileIds().length,
        4,
    );
    t("화면에서도 그대로", ids(store).length, 4);
}
{
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    const store = await freshWindow();
    server.set({ version: 99, months: { "2026-09": { base: 1, rec: [] } } });
    store.addReading(new Date(2026, 7, 24, 12), 150);
    await settle();
    t(
        "그 사이 더 새 앱이 쓴 파일은 합쳐서 덮어쓰지 않는다",
        server.doc.version,
        99,
    );
    t("왜 멈췄는지 알린다", store.flash.text.includes("더 새 버전"), true);

    const puts = server.puts;
    await store.flushNow(); // 탭을 가릴 때 App.vue 가 부릅니다
    t("그 뒤 탭을 가려도 덮어쓰지 않는다", server.doc.version, 99);
    t("저장을 시도조차 하지 않는다", server.puts, puts);
}
{
    /* 부딪치는 요청이 오가는 사이 넣은 입력이 저장 대기에 걸려 있습니다 */
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    const store = await freshWindow();
    server.set({ version: 99, months: { "2026-09": { base: 1, rec: [] } } });
    server.duringPut = () => store.addReading(new Date(2026, 7, 25, 12), 160);
    store.addReading(new Date(2026, 7, 24, 12), 150);
    await settle();
    await settle();
    t("그 사이 걸어 둔 저장도 덮어쓰지 않는다", server.doc.version, 99);
}
{
    /* 합친 것을 보내는 사이 하나를 더 넣고, 그 입력이 나가기 전에 창이
       죽습니다. 그 입력은 서버에 간 적이 없으니 맞춘 판에 들어가면 안
       됩니다 — 들어가면 다음에 열 때 "서버에서 지운 것" 이 됩니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    const store = await freshWindow();
    server.set(sept(rec("a", 20, 110), rec("b", 21, 120))); // 다른 기기가 b
    server.duringPut = () => {
        server.duringPut = () =>
            store.addReading(new Date(2026, 7, 24, 12), 150);
    };
    store.addReading(new Date(2026, 7, 23, 12), 140);
    await sleep(CONFIG.saveDebounceMs + 50);
    t(
        "합치는 사이 넣은 것은 서버에 간 것으로 치지 않는다",
        JSON.stringify(Persist.synced).includes("150"),
        false,
    );
    clearTimeout(Persist._timer); // 그 입력이 나가기 전에 창이 죽음
    const again = await freshWindow();
    await settle();
    t("다시 열면 그 입력이 살아남는다", valueIn(again, 150), true);
    t("파일에도 들어간다", fileHasValue(150), true);
}
{
    /* 다시 열 때 합친 것을 파일에 쓰는 사이 입력하고, 그 입력이 나가기 전에
       창이 죽습니다. 합친 것은 화면에 올린 것이기도 해서, 객체를 나눠 가지면
       그 입력이 "서버에 간 것" 으로 맞춘 판에 섞여 듭니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    const store = await freshWindow();
    server.on = false;
    store.addReading(new Date(2026, 7, 23, 12), 140); // 서버가 없을 때 넣음
    await settle();
    server.on = true;
    const again = await freshWindow(); // 합친 것을 곧 파일에 씁니다
    server.duringPut = () => again.addReading(new Date(2026, 7, 24, 12), 150);
    await sleep(CONFIG.saveDebounceMs + 50);
    t(
        "다시 열며 합치는 사이 넣은 것도 서버에 간 것으로 치지 않는다",
        JSON.stringify(Persist.synced).includes("150"),
        false,
    );
    clearTimeout(Persist._timer); // 그 입력이 나가기 전에 창이 죽음
    const third = await freshWindow();
    await settle();
    t("그 입력이 살아남는다", valueIn(third, 150), true);
}
{
    /* 저장은 파일에 들어갔는데 응답이 끊겼습니다. 이 창은 그 기록이 서버에
       있는 줄 모릅니다. 그 뒤 그 기록을 지우면 지운 것이어야 합니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    const store = await freshWindow();
    server.loseNextPutResponse = true;
    const key = store.addReading(new Date(2026, 7, 23, 12), 140);
    await settle();
    const r = store.readings(key).find((x) => x.v === 140).id;
    t("(응답만 끊겼고 파일에는 들어갔다)", fileIds().includes(r), true);
    store.removeReading(key, r);
    await settle();
    t(
        "응답이 끊긴 뒤 지운 기록이 되살아나지 않는다",
        fileIds().includes(r),
        false,
    );
    t("화면에서도 빠진다", ids(store).includes(r), false);
}
{
    /* 다른 창의 변경을 따라잡는 사이에 입력했습니다. 받은 것을 그대로 올리면
       그 입력이 화면에서 사라지고, 사본과 맞춘 판의 짝도 어긋납니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    const store = await freshWindow();
    server.set(sept(rec("a", 20, 110), rec("b", 21, 120))); // 다른 창이 b
    server.duringGet = () => store.addReading(new Date(2026, 7, 24, 12), 150);
    t(
        "따라잡는 사이 입력하면 받은 것을 버린다",
        await store.refreshIfStale(),
        false,
    );
    await settle();
    t("그 입력이 화면에 남는다", valueIn(store, 150), true);
    t("파일에는 다른 창 것과 그 입력이 모두", fileIds().length, 3);
    const again = await freshWindow();
    await settle();
    t("다시 열어도 모두 남는다", ids(again).length, 3);
}
{
    /* 첫 저장이 오가는 사이 하나를 더 넣었습니다. 첫 저장이 끝났다고
       "저장됨" 으로 두면, 창이 다시 보일 때 따라잡기가 그 입력을 덮습니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    const store = await freshWindow();
    server.duringPut = () => store.addReading(new Date(2026, 7, 24, 12), 150);
    store.addReading(new Date(2026, 7, 23, 12), 140);
    await sleep(CONFIG.saveDebounceMs + 50);
    t(
        "먼저 것이 저장돼도 나중 것이 남았으면 '저장 안 됨'",
        Persist.dirty,
        true,
    );
    await settle();
    t("나중 것까지 나가면 '저장됨'", Persist.dirty, false);
    t("둘 다 파일에", fileIds().length, 3);
}
{
    /* 시작할 때 서버는 응답했는데 파일 내용을 못 받았습니다. 판을 모르는 채
       저장하면 서버를 묵은 사본으로 덮어씁니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110), rec("d", 21, 120)));
    await freshWindow(); // 이 기기 사본: a, d
    server.set(sept(rec("a", 20, 110), rec("x", 22, 130))); // 다른 기기: d 지우고 x 넣음
    server.dropNextGet = true;
    const store = await freshWindow();
    store.addReading(new Date(2026, 7, 24, 12), 150);
    await settle();
    t(
        "시작할 때 못 읽었어도 다른 기기가 지운 것을 되살리지 않는다",
        fileIds().includes("d"),
        false,
    );
    t("다른 기기가 넣은 것을 지우지 않는다", fileIds().includes("x"), true);
    t("내 입력도 들어간다", fileHasValue(150), true);
}
{
    /* 시작할 때 못 읽은 창은 판을 모릅니다. 다시 보일 때 읽어 봐야 합니다 —
       판이 없다고 "바뀐 것 없음" 으로 치면 묵은 사본을 계속 보여 줍니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110), rec("d", 21, 120)));
    await freshWindow();
    server.set(sept(rec("a", 20, 110), rec("x", 22, 130)));
    server.dropNextGet = true;
    const store = await freshWindow();
    t("(시작할 때는 묵은 사본으로 뜬다)", ids(store), ["a", "d"]);
    t("다시 보이면 따라잡는다", await store.refreshIfStale(), true);
    t("다른 기기의 지금 모습", ids(store), ["a", "x"]);
}
{
    /* 판(ETag)은 왔는데 내용을 받다 끊겼습니다. 판만 앞서 나가면 다음 저장이
       받지 못한 새 내용을 409 없이 덮어씁니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110), rec("d", 21, 120)));
    const store = await freshWindow();
    server.set(sept(rec("a", 20, 110), rec("x", 22, 130)));
    server.cutNextGetBody = true;
    t(
        "내용을 받다 끊기면 따라잡지 못한 것으로",
        await store.refreshIfStale(),
        false,
    );
    store.addReading(new Date(2026, 7, 24, 12), 150);
    await settle();
    t(
        "판만 앞서지 않는다 — 지운 것이 돌아오지 않는다",
        fileIds().includes("d"),
        false,
    );
    t("판만 앞서지 않는다 — 넣은 것이 남는다", fileIds().includes("x"), true);
}

{
    /* 넣은 것이 파일에 들어갔는데 응답이 끊겼고, 서버에 닿지 않는 동안
       그것을 지운 뒤 창을 닫았습니다. 맞춘 판은 그 기록을 모르니 다음에
       열 때 "서버에서 넣은 것" 으로 읽습니다. 지운 것을 사본과 함께
       남겨 두어야 다시 열어도 돌아오지 않습니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    const store = await freshWindow();
    server.loseNextPutResponse = true;
    store.addReading(new Date(2026, 7, 23, 12), 140); // 잘못 넣은 값
    await settle();
    server.on = false;
    const typo = store.readings("2026-09").find((r) => r.v === 140).id;
    store.removeReading("2026-09", typo);
    await settle();
    server.on = true;
    const again = await freshWindow(); // 창을 닫았다가 다시 엶
    await settle();
    t(
        "응답이 끊긴 뒤 지우고 닫아도 돌아오지 않는다",
        valueIn(again, 140),
        false,
    );
    t("파일에서도 빠진다", fileHasValue(140), false);
    t("서버가 받은 뒤에는 지운 목록을 비운다", Persist.removed.size, 0);
}
{
    /* 지운 것이 파일에 들어갔는데 응답이 끊기고 창이 닫혔습니다. 다시 열어
       서버가 이미 그렇게 되어 있으면 지운 목록을 비웁니다 — 들고 있으면
       나중에 백업에서 되돌린 기록을 다시 지웁니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110), rec("d", 21, 120)));
    const store = await freshWindow();
    server.loseNextPutResponse = true;
    store.removeReading("2026-09", "d");
    await settle();
    const again = await freshWindow();
    await settle();
    t("(다시 열면 서버에 이미 반영돼 있다)", fileIds(), ["a"]);
    server.set(sept(rec("a", 20, 110), rec("d", 21, 120))); // 백업을 덮어씀
    again.addReading(new Date(2026, 7, 24, 12), 150);
    await settle();
    t("그 뒤 되돌린 기록을 다시 지우지 않는다", fileIds().includes("d"), true);
}
{
    /* 시작할 때 파일을 못 읽은 창은 브라우저 사본으로 뜹니다. 다시 보일 때
       받은 것으로 갈아 끼우면 사본에만 있던 입력이 사라집니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    const first = await freshWindow();
    server.on = false;
    first.addReading(new Date(2026, 7, 23, 12), 140); // 서버가 없을 때 넣음
    await settle();
    server.on = true;
    server.dropNextGet = true;
    const store = await freshWindow();
    t("(시작할 때는 사본으로 뜬다)", valueIn(store, 140), true);
    t("다시 보이면 따라잡는다", await store.refreshIfStale(), true);
    t("사본에만 있던 입력을 잃지 않는다", valueIn(store, 140), true);
    await settle();
    t("파일에도 들어간다", fileHasValue(140), true);
}
{
    /* 같은 경우에 사본에서 지운 것 — 받은 것으로 갈아 끼우면 돌아옵니다 */
    ls.clear();
    server.set(sept(rec("a", 20, 110), rec("d", 21, 120)));
    const first = await freshWindow();
    server.on = false;
    first.removeReading("2026-09", "d");
    await settle();
    server.on = true;
    server.dropNextGet = true;
    const store = await freshWindow();
    await store.refreshIfStale();
    await settle();
    t("사본에서 지운 것이 따라잡을 때 돌아오지 않는다", ids(store), ["a"]);
    t("파일에서도 빠진다", fileIds(), ["a"]);
}

/*
 * 저장이 파일에 들어갔는데 응답이 끊기면 맞춘 판이 한 발 늦습니다. 그 사이
 * 다른 기기가 그 저장으로 들어간 기록을 지우거나 고치면, 판은 그것을 모르니
 * "이 기기가 넣은(고친) 것" 으로 읽어 되살렸습니다. 저장마다 표식을 붙이고
 * 보내기 전에 적어 두어, 나중에 받은 파일에서 들어간 것을 알아봅니다.
 */

/** 다른 기기가 지금 파일을 받아 고쳐 저장한 것 — 표식을 이어 붙입니다 */
function otherDeviceSaves(edit) {
    const doc = structuredClone(server.doc);
    edit(doc.months["2026-09"]);
    doc.writes = [...(doc.writes ?? []), `다른 기기 ${server.n}`];
    server.set(doc);
}
const without = (v) => (m) => {
    m.rec = m.rec.filter((r) => r.v !== v);
};

{
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    const store = await freshWindow();
    server.loseNextPutResponse = true;
    store.addReading(new Date(2026, 7, 23, 12), 140);
    await settle();
    otherDeviceSaves(without(140));
    const again = await freshWindow(); // 창을 닫았다가 다시 엶
    await settle();
    t(
        "응답이 끊긴 입력을 다른 기기가 지우면, 다시 열어도 돌아오지 않는다",
        valueIn(again, 140),
        false,
    );
    t("파일에서도 빠진 채", fileHasValue(140), false);
}
{
    /* 같은 일이 창을 연 채로 — 다음 저장이 409 로 합칠 때 */
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    const store = await freshWindow();
    server.loseNextPutResponse = true;
    store.addReading(new Date(2026, 7, 23, 12), 140);
    await settle();
    otherDeviceSaves(without(140));
    store.addReading(new Date(2026, 7, 24, 12), 150);
    await settle();
    t("열린 채 다음 저장에서도 돌아오지 않는다", fileHasValue(140), false);
    t("화면에서도 빠진다", valueIn(store, 140), false);
    t("새 입력은 들어간다", fileHasValue(150), true);
}
{
    /* 기준값도 같습니다 — 다른 기기가 나중에 고친 값을 되돌렸습니다 */
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    const store = await freshWindow();
    server.loseNextPutResponse = true;
    store.setBase("2026-09", 102);
    await settle();
    otherDeviceSaves((m) => {
        m.base = 104;
    });
    store.addReading(new Date(2026, 7, 24, 12), 150);
    await settle();
    t(
        "다른 기기가 나중에 고친 기준값을 되돌리지 않는다",
        server.doc.months["2026-09"].base,
        104,
    );
}
{
    /* 보내는 중에 창이 죽으면(iOS 가 가려진 탭을 버림) 응답을 받은 뒤에
       적을 틈이 없습니다. 보내기 전에 적어 두어야 합니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    const store = await freshWindow();
    let atDeath = null;
    server.duringPut = () => {
        atDeath = new Map(ls); // 그 순간 브라우저 저장소에 남은 것
    };
    store.addReading(new Date(2026, 7, 23, 12), 140);
    await settle();
    ls.clear();
    for (const [k, v] of atDeath) ls.set(k, v);
    otherDeviceSaves(without(140));
    const again = await freshWindow();
    await settle();
    t("보내는 중에 창이 죽어도 돌아오지 않는다", valueIn(again, 140), false);
}
{
    /* 서버가 꺼진 동안의 저장도 들어갔는지 모르는 것으로 남습니다. 끝없이
       쌓이지 않게 하되, 들어갔을 법한 맨 앞 것은 버리지 않습니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    const store = await freshWindow();
    server.loseNextPutResponse = true;
    store.addReading(new Date(2026, 7, 23, 12), 140);
    await settle();
    const first = Persist.pending[0]?.mark;
    t("(응답이 끊긴 저장을 적어 둔다)", typeof first, "string");
    server.on = false;
    for (let i = 0; i < 6; i++) {
        store.addReading(new Date(2026, 7, 24, 12 + i), 150 + i);
        await store.flushNow();
    }
    t("서버가 꺼진 동안에도 끝없이 쌓이지 않는다", Persist.pending.length, 5);
    t("들어갔을 법한 맨 앞 것은 남긴다", Persist.pending[0]?.mark, first);
    server.on = true;
    otherDeviceSaves(without(140));
    store.addReading(new Date(2026, 7, 25, 12), 160);
    await settle();
    t("그래도 다른 기기가 지운 것을 되살리지 않는다", fileHasValue(140), false);
    t("꺼진 동안 넣은 것은 들어간다", fileHasValue(155), true);
    t("서버가 받으면 적어 둔 것을 비운다", Persist.pending.length, 0);
}
{
    /* 서버에 닿지 못한 저장이 들어갔는지 모르는 것으로 남아 있으면, 그 뒤
       정말 들어간 저장을 밀어냈습니다. 서버와 다시 맞추면 비웁니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    const first = await freshWindow();
    server.on = false;
    first.addReading(new Date(2026, 7, 21, 12), 999); // 잘못 넣고
    await first.flushNow();
    first.removeReading(
        "2026-09",
        first.readings("2026-09").find((r) => r.v === 999).id,
    ); // 지움 — 둘 다 서버에 닿지 못함
    await first.flushNow();
    server.on = true;
    const store = await freshWindow(); // 집에 와서 다시 엶
    await settle();
    t("다시 맞추면 닿지 못한 저장을 비운다", Persist.pending.length, 0);
    server.loseNextPutResponse = true;
    store.addReading(new Date(2026, 7, 23, 12), 140);
    await settle();
    server.on = false;
    for (let i = 0; i < 4; i++) {
        store.addReading(new Date(2026, 7, 24, 12 + i), 150 + i);
        await store.flushNow();
    }
    otherDeviceSaves((m) => {
        m.rec = m.rec.filter((r) => r.v !== 140);
        m.base = 104;
    });
    server.on = true;
    store.addReading(new Date(2026, 7, 25, 12), 160);
    await settle();
    t(
        "닿지 못한 저장이 들어간 저장을 밀어내지 않는다",
        fileHasValue(140),
        false,
    );
    t(
        "다른 기기가 고친 기준값도 지킨다",
        server.doc.months["2026-09"].base,
        104,
    );
}
{
    /* 서버와 다시 맞추지 못한 채 같은 일이 이어집니다 — 닿지 못한 저장,
       들어갔는데 응답이 끊긴 저장, 다시 닿지 못한 저장 여럿. 넘쳐도 들어간
       저장의 표식은 버리지 않습니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    const store = await freshWindow();
    server.on = false;
    store.addReading(new Date(2026, 7, 21, 12), 115);
    await store.flushNow();
    server.on = true;
    server.loseNextPutResponse = true;
    store.addReading(new Date(2026, 7, 23, 12), 140);
    await store.flushNow();
    server.on = false;
    for (let i = 0; i < 6; i++) {
        store.addReading(new Date(2026, 7, 24, 12 + i), 150 + i);
        await store.flushNow();
    }
    t("넘쳐도 다섯 개를 넘지 않는다", Persist.pending.length, 5);
    otherDeviceSaves((m) => {
        m.rec = m.rec.filter((r) => r.v !== 140);
        m.base = 104;
    });
    server.on = true;
    store.addReading(new Date(2026, 7, 25, 12), 160);
    await settle();
    t("넘쳐도 들어간 저장을 알아본다", fileHasValue(140), false);
    t(
        "다른 기기가 고친 기준값도 지킨다",
        server.doc.months["2026-09"].base,
        104,
    );
    t(
        "닿지 못했던 입력은 모두 들어간다",
        [115, 150, 155, 160].every(fileHasValue),
        true,
    );
}
{
    /* 넘쳐서 접어 넣을 때는 앞 문서를 남깁니다. 뒤 문서와 견주면 그 문서에만
       있던 입력을 "서버에서 지운 것" 으로 읽어 잃습니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    const store = await freshWindow();
    const send = async (v, hour) => {
        store.addReading(new Date(2026, 7, 24, hour), v);
        await store.flushNow();
    };
    server.on = false;
    for (let i = 0; i < 3; i++) await send(111 + i, 1 + i); // 닿지 못함
    server.on = true;
    server.loseNextPutResponse = true;
    await send(140, 5); // 들어갔는데 응답이 끊김
    server.on = false;
    await send(150, 6);
    await send(151, 7); // 넘쳐서 접어 넣음
    otherDeviceSaves((m) => {
        m.base = 104;
    });
    server.on = true;
    store.addReading(new Date(2026, 7, 25, 12), 160);
    await settle();
    t(
        "접어 넣어도 닿지 못한 입력을 잃지 않는다",
        [150, 151, 160].every(fileHasValue),
        true,
    );
    t(
        "다른 기기가 고친 기준값을 지킨다",
        server.doc.months["2026-09"].base,
        104,
    );
}
{
    /* 들어간 저장이 앞 것에 접혀 들어가도 그 표식으로 알아봅니다 */
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    const store = await freshWindow();
    const send = async (v, hour) => {
        store.addReading(new Date(2026, 7, 24, hour), v);
        await store.flushNow();
    };
    server.on = false;
    for (let i = 0; i < 4; i++) await send(115 + i, 1 + i); // 닿지 못함
    server.on = true;
    server.loseNextPutResponse = true;
    await send(140, 6); // 들어갔는데 응답이 끊김 — 115 도 함께 들어감
    server.on = false;
    await send(150, 7); // 넘쳐서 바로 앞 저장이 접혀 들어감
    otherDeviceSaves(without(115));
    server.on = true;
    store.addReading(new Date(2026, 7, 25, 12), 160);
    await settle();
    t(
        "접혀 들어간 표식으로도 들어간 저장을 알아본다",
        fileHasValue(115),
        false,
    );
    t("나머지 입력은 들어간다", [116, 140, 150, 160].every(fileHasValue), true);
}
{
    /* 응답이 끊긴 저장 뒤에 서버와 다시 맞췄으면 그 저장은 더 볼 까닭이
       없습니다. 계속 들고 있으면 그보다 새 판 대신 그것과 견줘, 그 사이
       다른 기기가 넣었다가 지운 기록을 되살립니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    const store = await freshWindow();
    server.loseNextPutResponse = true;
    store.addReading(new Date(2026, 7, 23, 12), 140);
    await settle();
    otherDeviceSaves((m) => m.rec.push(rec("y", 22, 130)));
    server.duringPut = () => {
        /* 이번 저장은 409 로 합치고, 합친 것을 다시 보내다 끊깁니다 */
        server.duringPut = () => {
            throw new TypeError("다시 보내다 끊김");
        };
    };
    store.addReading(new Date(2026, 7, 24, 12), 150);
    await settle();
    t(
        "다시 보내다 끊기면 서버에 못 썼다고 알린다",
        Persist.lastError.includes("서버에 저장하지 못했습니다"),
        true,
    );
    t(
        "서버와 다시 맞추면 그 전 저장은 남기지 않는다",
        Persist.pending.length,
        1,
    );
    otherDeviceSaves((m) => {
        m.rec = m.rec.filter((r) => r.id !== "y");
    });
    const again = await freshWindow();
    await settle();
    t(
        "그 사이 다른 기기가 넣었다가 지운 것을 되살리지 않는다",
        ids(again).includes("y"),
        false,
    );
    t("내 입력은 들어간다", fileHasValue(150), true);
}
{
    ls.clear();
    const old = Array.from({ length: 25 }, (_, i) => `w${i}`);
    server.set({ ...sept(rec("a", 20, 110)), writes: old });
    const store = await freshWindow();
    store.addReading(new Date(2026, 7, 24, 12), 150);
    await settle();
    t("파일은 최근 표식 스무 개만 들고 다닌다", server.doc.writes?.length, 20);
    t("앞의 표식을 잇는다", server.doc.writes?.slice(0, 19), old.slice(-19));

    server.set(null);
    store.addReading(new Date(2026, 7, 25, 12), 160);
    await settle();
    t("파일을 다시 만들면 표식도 새로 센다", server.doc.writes?.length, 1);
}

/* ---------------------------------------------------------------- 다시 만든 파일 */
/*
 * 파일이 사라지면 어느 기기든 제 사본으로 파일을 다시 만듭니다. 그 사본이
 * 묵었으면 다른 기기의 맞춘 판에 있던 기록이 빠져 있습니다. 그것을 "서버에서
 * 지운 것" 으로 읽으면 그 기록은 마지막 사본에서까지 사라집니다.
 * 파일을 새로 만들 때마다 계보를 새로 열어, 다른 파일과 견주지 않게 합니다.
 */
group("파일이 사라졌다 다시 만들어져도 기록을 잃지 않는가");
{
    ls.clear();
    server.set(null);
    const store = await freshWindow();
    store.addReading(new Date(2026, 7, 20, 12), 110);
    await settle();
    const lineage = server.doc.lineage;
    t("파일을 새로 만들 때 계보를 연다", typeof lineage, "string");
    store.addReading(new Date(2026, 7, 21, 12), 120);
    await settle();
    t("그 뒤 저장은 같은 계보를 잇는다", server.doc.lineage, lineage);
    t("저장마다 표식이 쌓인다", server.doc.writes?.length, 2);
}
{
    /* 열어 둔 창이 있는 동안 파일이 사라지고, 다른 기기가 묵은 사본으로
       다시 만들었습니다. 그 뒤 이 창이 저장하면 409 로 그 파일을 받습니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110), rec("b", 21, 120), rec("c", 22, 130)));
    const store = await freshWindow();
    server.set(null);
    server.set({
        ...sept(rec("a", 20, 110), rec("b", 21, 120), rec("p", 23, 140)),
        lineage: "다른 기기",
    });
    store.addReading(new Date(2026, 7, 24, 12), 150);
    await settle();
    t(
        "다시 만든 파일에 없던 기록을 지우지 않는다",
        fileIds().includes("c"),
        true,
    );
    t("다시 만든 쪽이 넣은 것도 남는다", fileIds().includes("p"), true);
    t("화면에도 남는다", ids(store).includes("c"), true);
    t("합쳐 저장해도 그 파일의 계보를 잇는다", server.doc.lineage, "다른 기기");
}
{
    /* 같은 일이 창을 닫아 둔 사이에 일어났습니다 */
    ls.clear();
    server.set(sept(rec("a", 20, 110), rec("b", 21, 120), rec("c", 22, 130)));
    await freshWindow();
    server.set(null);
    server.set({
        ...sept(rec("a", 20, 110), rec("b", 21, 120), rec("p", 23, 140)),
        lineage: "다른 기기",
    });
    const again = await freshWindow();
    await settle();
    t("다시 열어도 지우지 않는다", ids(again), ["a", "b", "c", "p"]);
    t("파일에도 돌려놓는다", fileIds(), ["a", "b", "c", "p"]);
}
{
    /* 파일이 없을 때 연 창이 사본으로 떠 있는 사이 다른 기기가 파일을
       만들었습니다. 다시 보일 때 그 파일로 갈아 끼우면 사본을 잃습니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110), rec("b", 21, 120), rec("c", 22, 130)));
    await freshWindow();
    server.set(null);
    const store = await freshWindow();
    server.set({ ...sept(rec("p", 23, 140)), lineage: "다른 기기" });
    t("다시 보이면 따라잡는다", await store.refreshIfStale(), true);
    t("사본과 새 파일을 합친다", ids(store), ["a", "b", "c", "p"]);
}
{
    /* 서버와 맞춘 채 쉬던 창. 그 사이 파일이 사라지고 다른 기기가 묵은
       사본으로 다시 만들었습니다. 다시 보일 때 그 파일로 갈아 끼우면 이
       창에만 있던 기록이 마지막 사본에서까지 사라집니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110), rec("b", 21, 120), rec("c", 22, 130)));
    const store = await freshWindow();
    server.set(null);
    server.set({
        ...sept(rec("a", 20, 110), rec("b", 21, 120), rec("p", 23, 140)),
        lineage: "다른 기기",
    });
    t("다시 보이면 따라잡는다", await store.refreshIfStale(), true);
    t("이 창에만 있던 기록을 지우지 않는다", ids(store), ["a", "b", "c", "p"]);
    await settle();
    t("파일에도 돌려놓는다", fileIds(), ["a", "b", "c", "p"]);
}
{
    /* 계보가 있는 파일도 백업으로 되돌리면 예전처럼 따릅니다 —
       백업도 같은 계보입니다. */
    ls.clear();
    server.set(null);
    const store = await freshWindow();
    store.addReading(new Date(2026, 7, 20, 12), 110);
    await settle();
    const backup = structuredClone(server.doc);
    store.addReading(new Date(2026, 7, 21, 12), 120);
    await settle();
    server.set(backup); // 백업을 덮어씀
    const again = await freshWindow();
    await settle();
    t("되돌린 시점 뒤에 넣은 기록은 빠진다", valueIn(again, 120), false);
    t("파일도 백업 그대로", fileHasValue(120), false);
}

group("옛 앱과 불러오기");
{
    /* 업데이트 날 같은 브라우저에 옛 앱 탭이 남아 있으면, 그 탭은 맞춘 판을
       모른 채 사본만 제 것으로 덮어씁니다. 짝이 아닌 판은 버려야 합니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110), rec("b", 21, 120)));
    const store = await freshWindow();
    store.addReading(new Date(2026, 7, 24, 12), 150);
    await settle();
    ls.set(
        CONFIG.storageKey,
        JSON.stringify(sept(rec("a", 20, 110), rec("b", 21, 120))),
    );
    const again = await freshWindow();
    await settle();
    t(
        "옛 앱이 사본만 바꿔 놓아도 새로 넣은 기록을 지우지 않는다",
        valueIn(again, 150),
        true,
    );
    t("파일에도 남는다", fileHasValue(150), true);
}
{
    /* 불러오기는 응답이 끊긴 저장의 기억도 버립니다. 그것과 견주면 불러온
       기록 가운데 그 뒤 다른 기기가 지운 것을 다시 지웁니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110), rec("r", 21, 120)));
    const store = await freshWindow();
    server.loseNextPutResponse = true;
    store.addReading(new Date(2026, 7, 23, 12), 140);
    await settle();
    otherDeviceSaves(without(120));
    store.replace(sept(rec("a", 20, 110), rec("r", 21, 120)));
    await settle();
    t(
        "응답이 끊긴 저장이 있어도 불러온 기록은 남는다",
        fileIds().includes("r"),
        true,
    );
}
{
    /* 다른 기기가 r 을 지웠는데 이 창은 아직 모릅니다. 사용자가 r 이 든
       파일을 불러왔으면 그것이 사용자의 뜻입니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110), rec("r", 21, 120)));
    const store = await freshWindow();
    server.set(sept(rec("a", 20, 110)));
    store.replace(sept(rec("a", 20, 110), rec("r", 21, 120)));
    await settle();
    t(
        "불러온 기록은 다른 기기가 지웠던 것이라도 남는다",
        fileIds().includes("r"),
        true,
    );
}
{
    /* 이 창에서 지운 기록이 든 파일을 다시 불러오는 것 — 되돌리려는 것입니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110), rec("r", 21, 120)));
    const store = await freshWindow();
    store.removeReading("2026-09", "r");
    await settle();
    server.set(sept(rec("a", 20, 110), rec("q", 22, 130))); // 다른 기기가 q 를 넣음
    store.replace(sept(rec("a", 20, 110), rec("r", 21, 120)));
    await settle();
    t(
        "이 창에서 지웠던 기록도 불러오면 돌아온다",
        fileIds().includes("r"),
        true,
    );
}

/* ---------------------------------------------------------------- 더 새 파일 */
group("더 새 앱이 만든 파일은 덮어쓰지 않는가");
{
    ls.clear();
    server.set({ version: 99, months: { "2026-09": { base: 1, rec: [] } } });
    const store = await freshWindow();
    t(
        "왜 못 쓰는지 화면에 알린다",
        store.flash.text.includes("더 새 버전"),
        true,
    );

    const puts = server.puts;
    store.addReading(new Date(2026, 7, 24, 12), 150);
    await settle();
    t("저장을 시도조차 하지 않는다", server.puts, puts);
    t("파일의 형식 번호가 그대로", server.doc.version, 99);
}
{
    /* 더 새 앱이 만든 파일을 불러오면 화면이 읽기 전용이 되어, 그 뒤 입력이
       화면에만 남고 저장되지 않았습니다. 불러오기를 거절합니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    const store = await freshWindow();
    store.replace({ version: 99, months: { "2026-09": { base: 1, rec: [] } } });
    t(
        "더 새 앱의 파일은 불러오지 않는다",
        store.flash.text.includes("불러오지 않았습니다"),
        true,
    );
    t("보던 기록은 그대로", ids(store), ["a"]);
    store.addReading(new Date(2026, 7, 24, 12), 150);
    await settle();
    t("그 뒤 입력도 저장된다", fileHasValue(150), true);
}

{
    /* 열어 둔 사이 더 새 앱이 파일을 썼습니다. 다시 보일 때 읽기 전용이
       되는데, 그 까닭을 "불러왔습니다" 로 덮으면 그 뒤 입력이 저장되지
       않는다는 것을 알 길이 없습니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    const store = await freshWindow();
    server.set({ version: 99, months: { "2026-09": { base: 1, rec: [] } } });
    await store.refreshIfStale();
    t(
        "다시 보일 때 받은 파일이 더 새 것이면 그렇다고 알린다",
        store.flash.text.includes("더 새 버전"),
        true,
    );
    t("오류로 알린다", store.flash.error, true);
}

/* ------------------------------------------------------------ 파일 연결 */
group("파일 연결로 쓸 때");
{
    /* 파일 연결로 쓸 때는 합치지 않으니 지운 것을 적어 두지 않습니다 —
       적으면 비울 때가 없어 저장할 때마다 쌓입니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110), rec("b", 21, 120)));
    const store = await freshWindow();
    Persist._becomeFile(); // 파일을 연결한 창
    store.removeReading("2026-09", "a");
    clearTimeout(Persist._timer);
    t("지운 것을 쌓아 두지 않는다", Persist.removed.size, 0);
}

/* ------------------------------------------------------------ 깨진 파일 */
group("읽을 수 없는 파일을 덮어쓰지 않는가");
{
    /*
     * 없는 것과 깨진 것은 다릅니다. 없으면 첫 실행이라 빈 문서로 시작해도
     * 되지만, 깨진 것은 사고입니다. 둘을 같이 다루던 때에는 앱이 빈 화면으로
     * 시작해 다음 저장 때 원본을 덮어썼습니다 — 백업이 없었다면 그걸로
     * 끝이었습니다.
     */
    ls.clear();
    server.set(null);
    server.corrupt = true;
    const store = await freshWindow();

    t("덮어쓰지 않기로 정한다", Persist.brokenFile, true);
    t(
        "왜 못 쓰는지 화면에 알린다",
        store.flash.text.includes("읽을 수 없습니다"),
        true,
    );
    t("되돌리라고 알려 준다", store.flash.text.includes("백업"), true);

    const puts = server.puts;
    store.addReading(new Date(2026, 7, 26, 12), 170);
    await settle();
    t("저장을 시도조차 하지 않는다", server.puts, puts);

    /* 브라우저 사본이 복구 재료로 남아 있을 수 있습니다.
       빈 것으로 덮어쓰면 그마저 잃습니다. */
    t("브라우저 사본을 빈 것으로 덮지 않는다", ls.size, 0);

    server.corrupt = false;
}

/* ------------------------------------------------------------ 따라잡기 실패 */
group("다시 읽다 실패해도 화면을 비우지 않는가");
{
    /*
     * 창이 다시 보이면 다른 창이 저장한 것을 따라잡습니다. 판은 HEAD 로 확인하고
     * 내용은 GET 으로 받는데, 그 사이에 끊기면(폰에서 탭으로 돌아오는 순간)
     * 다시 읽기가 null 을 줍니다. 예전에는 그걸 그대로 적재해 화면이 빈 문서가
     * 되었습니다 — 파일은 무사했지만 보던 기록이 통째로 사라져 보였습니다.
     */
    ls.clear();
    server.set(docOf({ "2026-08": { base: 100, rec: [rec("a", 20, 150)] } }));
    const store = await freshWindow();

    server.set(
        docOf({
            "2026-08": {
                base: 100,
                rec: [rec("a", 20, 150), rec("b", 21, 160)],
            },
        }),
    ); // 다른 창이 저장
    server.dropNextGet = true;
    t("따라잡지 못했다고 돌려준다", await store.refreshIfStale(), false);
    t(
        "보던 기록이 그대로 남는다",
        store.readings("2026-08").map((r) => r.id),
        ["a"],
    );
    t("다음에 다시 보이면 그때 따라잡는다", await store.refreshIfStale(), true);
    t(
        "따라잡은 기록",
        store.readings("2026-08").map((r) => r.id),
        ["a", "b"],
    );
}

/* ---------------------------------------------------------------- 빈 달 */
group("빈 달은 파일에 쌓이지 않는가");
{
    ls.clear();
    server.set(docOf({}));
    const store = await freshWindow();
    store.month("2027-05"); // 그냥 넘겨보기만 합니다
    store.readings("2027-05");
    store.addReading(new Date(2026, 7, 25, 12), 160);
    await settle();
    t(
        "본 것만으로는 달이 생기지 않는다",
        "2027-05" in server.doc.months,
        false,
    );
}

/* ---------------------------------------------------------------- 불러오기 */
group("엉뚱한 파일을 불러와도 기록을 지우지 않는가");
{
    ls.clear();
    server.set(sept(rec("a", 20, 110), rec("b", 21, 120)));
    const store = await freshWindow();
    const puts = server.puts;
    store.replace({ name: "elec-meter", version: "3.0.0" }); // package.json 같은 것
    store.replace({});
    await settle();
    t("기록 파일이 아니면 화면 기록이 그대로다", ids(store), ["a", "b"]);
    t("서버에 아무것도 보내지 않는다", server.puts, puts);
    t("기록 파일이 아니라고 알린다", store.flash.error, true);
}
{
    /* 서버 파일이 깨져 읽기 전용인 창에 백업을 끌어 놓으면 화면만 바뀌고
       그 뒤 입력은 어디에도 저장되지 않습니다 */
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    server.corrupt = true;
    const store = await freshWindow();
    store.replace(sept(rec("a", 20, 110), rec("b", 21, 120)));
    t("저장할 수 없는 창은 불러오지 않는다", ids(store).includes("b"), false);
    t("그 까닭을 알린다", store.flash.error, true);
    server.corrupt = false;
}

/* ---------------------------------------------------------------- 연결 파일 */
group("읽지 못한 파일을 저장할 곳으로 삼지 않는가");
{
    /* 고른 파일이 JSON 이 아니면(손으로 고치다 쉼표 하나) 그 파일에 다음
       입력을 덮어써 손으로 넣은 것이 사라졌습니다 */
    let written = null;
    const broken = {
        name: "elec-data.json",
        getFile: async () => ({ text: async () => '{"months": {,}' }),
        createWritable: async () => ({
            write: async (x) => (written = x),
            close: async () => {},
        }),
    };
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    const store = await freshWindow();
    const supported = FileStore.supported;
    const pick = FileStore.pick;
    FileStore.supported = true;
    FileStore.pick = async () => {
        await FileStore.attach(broken);
        return broken;
    };
    try {
        await store.openFile();
        t("읽지 못한 파일은 연결하지 않는다", FileStore.handle, null);
        store.addReading(new Date(2026, 7, 24, 12), 140);
        await settle();
        t("그 파일에 쓰지 않는다", written, null);
        t("입력은 쓰던 곳(서버)으로 간다", fileHasValue(140), true);
    } finally {
        FileStore.supported = supported;
        FileStore.pick = pick;
        FileStore.handle = null;
    }
}

/* ---------------------------------------------------------------- 같은 브라우저 탭 둘 */
group("같은 브라우저에 탭을 둘 열어도 기록을 잃지 않는가");
/* 같은 브라우저의 탭들은 브라우저 저장소와 서버를 함께 씁니다. 모듈을 한 벌 더
   띄워 둘째 탭으로 씁니다 — 저장 계층의 상태는 모듈마다 따로라 진짜 탭과
   같습니다. 탭이 쓸 사본을 덮어쓰면, 서버에 가기 전인 다른 탭의 변경이 그
   탭이 닫힌 뒤 어디에도 남지 않습니다. */
const { mkdtempSync, cpSync, symlinkSync, rmSync } = await import("node:fs");
const { tmpdir } = await import("node:os");
const { join } = await import("node:path");
const { pathToFileURL, fileURLToPath } = await import("node:url");
const tabDir = mkdtempSync(join(tmpdir(), "elec-meter-tab-"));
cpSync(fileURLToPath(new URL("./src", import.meta.url)), join(tabDir, "src"), {
    recursive: true,
});
symlinkSync(
    fileURLToPath(new URL("./node_modules", import.meta.url)),
    join(tabDir, "node_modules"),
);
const tabModule = (path) =>
    import(pathToFileURL(join(tabDir, "src", path)).href);
const tab2 = {
    Persist: (await tabModule("stores/persist.js")).Persist,
    ServerStore: (await tabModule("stores/backends.js")).ServerStore,
    useMeterStore: (await tabModule("stores/meter.js")).useMeterStore,
};
rmSync(tabDir, { recursive: true, force: true }); // 불러온 뒤에는 필요 없습니다

/** 둘째 탭을 새로 엽니다 — freshWindow 와 같은 일을 둘째 모듈에 합니다 */
async function openTab2() {
    clearTimeout(tab2.Persist._timer);
    Object.assign(tab2.Persist, {
        mode: "memory",
        source: "none",
        needsPermission: false,
        fileFound: false,
        dirty: false,
        lastError: "",
        tooNew: false,
        brokenFile: false,
        synced: null,
        removed: new Set(),
        pending: [],
        _local: null,
        _seen: null,
        _edits: 0,
        _sending: null,
        _again: false,
    });
    Object.assign(tab2.ServerStore, {
        corrupt: false,
        available: false,
        version: null,
        lineage: undefined,
        writes: [],
    });
    setActivePinia(createPinia());
    const store = tab2.useMeterStore();
    await store.init();
    return store;
}

/** 탭을 닫습니다. 버려지는 탭은 사본도 남기지 못합니다(kill). */
function closeTab(store, persist, { kill = false } = {}) {
    if (!kill) store.keepLocalCopy();
    clearTimeout(persist._timer);
}

{
    /* 서버가 꺼진 동안 두 탭에서 넣고 한 탭을 닫았습니다. 남은 탭이 사본을
       제 것으로 덮어쓰면 닫힌 탭의 입력은 사라집니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    const a = await freshWindow();
    const b = await openTab2();
    server.on = false;
    a.addReading(new Date(2026, 7, 23, 12), 130);
    await settle();
    b.addReading(new Date(2026, 7, 24, 12), 140);
    await settle();
    t("다른 탭에서 넣은 것이 이 탭 화면에도 올라온다", valueIn(b, 130), true);
    closeTab(a, Persist);
    b.addReading(new Date(2026, 7, 25, 12), 150);
    await settle();
    server.on = true;
    await b.flushNow();
    await settle();
    t(
        "서버가 꺼진 동안 두 탭에서 넣은 것이 모두 서버에 간다",
        [110, 130, 140, 150].map(fileHasValue),
        [true, true, true, true],
    );
}
{
    /* 한 탭이 지운 것을 서버에 보내기 전에 버려졌습니다. 다른 탭이 사본을
       덮어쓰면 그 삭제가 사라져 기록이 되살아납니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110), rec("b", 21, 120)));
    const a = await freshWindow();
    const b = await openTab2();
    server.on = false;
    b.removeReading("2026-09", "b");
    await settle();
    closeTab(b, tab2.Persist, { kill: true });
    a.addReading(new Date(2026, 7, 23, 12), 130);
    await settle();
    t(
        "버려진 탭이 지운 것이 이 탭 화면에서도 빠진다",
        ids(a).includes("b"),
        false,
    );
    server.on = true;
    await a.flushNow();
    await settle();
    t("그 삭제가 이 탭을 타고 서버로 간다", fileIds(), [
        "a",
        ids(a).find((id) => id !== "a"),
    ]);
    t("이 탭이 넣은 것도 들어간다", fileHasValue(130), true);
}
{
    /* 버려진 탭의 입력은 사본에만 있습니다. 남은 탭이 아무것도 저장하지
       않으면 서버로 가지 않으니, 다시 보일 때 사본을 살펴 합칩니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    const a = await freshWindow();
    const b = await openTab2();
    server.on = false;
    b.addReading(new Date(2026, 7, 24, 12), 140);
    await settle();
    closeTab(b, tab2.Persist, { kill: true });
    server.on = true;
    await a.refreshIfStale();
    t("다시 보일 때 다른 탭이 남긴 것을 합친다", valueIn(a, 140), true);
    t("합친 것은 저장 안 됨으로 보인다", a.status.dirty, true);
    await settle();
    t("그리고 서버로 보낸다", fileHasValue(140), true);
    t("보내고 나면 저장 안 됨이 풀린다", a.status.dirty, false);
}
{
    /* 다른 탭이 사본을 바꾸지 않았으면 합칠 것도, 다시 보낼 것도 없습니다 */
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    const a = await freshWindow();
    const puts = server.puts;
    await a.refreshIfStale();
    await settle();
    t("다른 탭이 없으면 아무것도 보내지 않는다", server.puts, puts);
    t("저장 안 됨으로 바뀌지 않는다", a.status.dirty, false);
}

{
    /* 한 탭에서 지운 기록을 다른 탭이 백업에서 되살렸습니다. 지운 탭은 아직
       서버가 받았는지 모르는 삭제로 들고 있어서, 그대로 합치면 되살린 것을
       다시 지웁니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110), rec("b", 21, 120)));
    server.on = false; // 서버 없이 브라우저에만 저장하는 때 — 삭제가 비워지지 않습니다
    ls.set(
        CONFIG.storageKey,
        JSON.stringify(sept(rec("a", 20, 110), rec("b", 21, 120))),
    );
    const a = await freshWindow();
    const b = await openTab2();
    a.removeReading("2026-09", "b");
    await settle();
    await b.refreshIfStale();
    t("(다른 탭의 삭제가 넘어온다)", ids(b), ["a"]);
    b.replace(sept(rec("a", 20, 110), rec("b", 21, 120)));
    await settle();
    await a.refreshIfStale();
    await b.refreshIfStale();
    await settle();
    t(
        "다른 탭이 백업에서 되살린 기록을 다시 지우지 않는다",
        [ids(a), ids(b)],
        [
            ["a", "b"],
            ["a", "b"],
        ],
    );
    closeTab(a, Persist);
    closeTab(b, tab2.Persist);
    server.on = true;
}
{
    /* 새 탭이 서버에 묻는 사이 다른 탭이 입력했는데, 받아 보니 파일을 읽을 수
       없습니다. 새 탭은 읽기 전용이 되는데, 묻기 전에 읽어 둔 사본을 다시
       쓰면 그 입력을 덮어씁니다 — 다른 탭은 그것을 지운 것으로 읽습니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    const b = await openTab2();
    server.on = false;
    server.duringGet = () => {
        b.addReading(new Date(2026, 7, 24, 12), 142);
        server.corrupt = true;
    };
    server.on = true;
    const a = await freshWindow();
    t("(새 탭은 읽기 전용이 된다)", Persist.brokenFile, true);
    server.corrupt = false;
    server.on = false;
    await b.refreshIfStale();
    t("읽기 전용 탭이 다른 탭의 입력을 덮어쓰지 않는다", valueIn(b, 142), true);
    closeTab(a, Persist, { kill: true });
    closeTab(b, tab2.Persist);
    server.on = true;
}

group("같은 브라우저 탭 — 넘겨받는 판과 건너뛰는 사본");
{
    /* 다른 탭이 서버에서 받아 온 기록(z)을 합쳤으면, 그 탭이 맞춘 판도
       넘겨받아야 합니다. 이 탭의 옛 판(z 없음)과 짝지어 두면, 그 뒤 다른
       기기가 z 를 지웠을 때 다시 열면서 z 를 "이 브라우저가 넣은 것" 으로
       읽어 되살립니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    const a = await freshWindow();
    const b = await openTab2();
    otherDeviceSaves((m) => m.rec.push(rec("z", 22, 125)));
    await b.refreshIfStale(); // b 는 서버에서 z 를 받아 사본과 판에 남깁니다
    server.on = false;
    a.addReading(new Date(2026, 7, 24, 12), 140); // a 는 z 를 합치지만 보내지 못합니다
    await settle();
    t("(a 가 다른 탭이 받아 온 z 를 합쳤다)", ids(a).includes("z"), true);
    closeTab(a, Persist);
    closeTab(b, tab2.Persist, { kill: true });
    server.on = true;
    otherDeviceSaves(without(125));
    const again = await freshWindow();
    await settle();
    t("다른 기기가 지운 z 가 돌아오지 않는다", ids(again).includes("z"), false);
    t("서버에도 돌아가지 않는다", fileHasValue(125), false);
    t("a 가 넣은 것은 들어간다", fileHasValue(140), true);
}
{
    /* 보내는 사이 다른 탭이 더 나중 판을 남겨도 넘겨받지 않습니다. 늦게 온
       409 의 파일이 그 판보다 앞설 수 있어, 그 판과 견주면 409 사이에 들어간
       기록을 "지운 것" 으로 읽습니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    const a = await freshWindow();
    const b = await openTab2();
    const before = Persist.synced;
    let release;
    server.holdPutResponse = () => new Promise((r) => (release = r));
    a.addReading(new Date(2026, 7, 24, 12), 140);
    await sleep(CONFIG.saveDebounceMs + 50); // a 의 PUT 이 붙잡혀 있습니다
    otherDeviceSaves((m) => m.rec.push(rec("z", 22, 125)));
    await b.refreshIfStale(); // b 는 a 의 사본을 합치고
    await settle(); // 서버와 맞춰 더 나중 판을 사본에 남깁니다
    t("(b 는 서버와 맞췄다)", tab2.Persist.dirty, false);
    a.addReading(new Date(2026, 7, 25, 12), 150); // a 가 그 사본을 합칩니다
    t("보내는 중에는 다른 탭의 판을 넘겨받지 않는다", Persist.synced, before);
    release();
    await settle();
    await settle();
    t("끝나면 모두 들어간다", [110, 125, 140, 150].every(fileHasValue), true);
    closeTab(a, Persist);
    closeTab(b, tab2.Persist);
}
{
    /* 다른 탭이 같은 기록으로 사본만 다시 썼으면 합칠 것이 없습니다.
       그런데도 합쳤다고 하면 있지도 않은 "다른 탭의 입력" 을 알립니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    const a = await freshWindow();
    const cur = JSON.parse(ls.get(CONFIG.storageKey));
    ls.set(
        CONFIG.storageKey,
        JSON.stringify({ ...cur, savedAt: "2000-01-01T00:00:00.000Z" }),
    );
    a.addReading(new Date(2026, 7, 24, 12), 140);
    await settle();
    t(
        "기록이 같으면 다른 탭과 합쳤다고 하지 않는다",
        /다른 탭/.test(a.flash.text),
        false,
    );
}
{
    /* 더 새 앱의 탭이 쓴 사본은 합치지 않습니다 — 이 앱이 모르는 필드를
       지운 채 다시 씁니다. 시작할 때 그런 사본을 건너뛰는 것과 같습니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    const a = await freshWindow();
    const newer = sept(rec("a", 20, 110), rec("n", 22, 999));
    newer.version = DATA_VERSION + 1;
    ls.set(CONFIG.storageKey, JSON.stringify(newer));
    a.addReading(new Date(2026, 7, 24, 12), 140);
    await settle();
    t("더 새 앱이 쓴 사본은 합치지 않는다", valueIn(a, 999), false);
    t("서버에도 가지 않는다", fileHasValue(999), false);
}

{
    /* 들어갔는지 모르는 저장이 여럿이고 모두 들어갔으면, 견줄 판은 가장 나중
       것입니다. 앞의 것과 견주면 나중 저장에 넣은 w(150)를 그 뒤 다른 기기가
       지워도 "이 기기가 넣은 것" 으로 읽어 되살립니다. 지금은 409 가 목록을
       비워 둘이 쌓이기 어렵지만, 목록은 여럿을 들도록 되어 있습니다. */
    ls.clear();
    server.set(sept(rec("a", 20, 110)));
    const store = await freshWindow();
    const p1 = sept(rec("a", 20, 110), rec("p", 23, 140));
    const p2 = sept(rec("a", 20, 110), rec("p", 23, 140), rec("w", 24, 150));
    server.on = false;
    store.replace(p2); // 이 기기가 가진 것은 나중 저장과 같습니다
    Persist.pending = [
        { mark: "m1", doc: p1 },
        { mark: "m2", doc: p2 },
    ];
    store.addReading(new Date(2026, 7, 25, 12), 160); // 그 목록째 사본에 남깁니다
    await settle();
    closeTab(store, Persist);
    /* 두 저장 모두 들어갔고, 그 뒤 다른 기기가 w 를 지웠습니다 */
    server.set({
        ...sept(rec("a", 20, 110), rec("p", 23, 140)),
        writes: ["m1", "m2", "다른 기기"],
    });
    server.on = true;
    const again = await freshWindow();
    await settle();
    t("여럿 들어갔으면 가장 나중 저장과 견준다", fileHasValue(150), false);
    t("화면에서도 빠진다", valueIn(again, 150), false);
}

finish();
