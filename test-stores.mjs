#!/usr/bin/env node
/**
 * 저장 계층 회귀 테스트 —  npm run test:stores
 *
 * 기록을 잃지 않게 막는 마지막 방어선입니다.
 *   * 창을 두 개 열었을 때 나중 저장이 먼저 것을 지우지 않는가 (409 → 합치기)
 *   * 지운 기록이 합치는 과정에서 되살아나지 않는가 (tombstone)
 *   * 파일과 브라우저 사본이 둘 다 있을 때 한쪽을 잃지 않는가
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
 * 판이 다르면 409 와 함께 지금 내용을 돌려줍니다.
 */
const server = {
    on: true, // 서버가 응답하는가
    corrupt: false, // 파일이 읽을 수 없는 상태인가
    dropNextGet: false, // 다음 GET 한 번만 실패 — 판(HEAD)은 보이는데 내용을 못 받는 순간
    doc: null, // 지금 파일에 든 것
    version: 0,
    puts: 0,
    conflicts: 0,
    set(doc) {
        this.doc = doc ? structuredClone(doc) : null;
        this.version++;
    },
};

globalThis.fetch = async (url, opts = {}) => {
    const method = opts.method || "GET";
    const ok = (body, headers = {}) => ({
        ok: true,
        status: 200,
        headers: { get: (h) => headers[h.toLowerCase()] ?? null },
        json: async () => body,
    });

    if (!server.on) throw new Error("서버 없음");

    if (String(url).includes("__ping"))
        return ok({ app: "elec-meter", save: true });

    if (String(url).includes("elec-data.json")) {
        if (method === "GET" && server.dropNextGet) {
            server.dropNextGet = false;
            throw new Error("내용을 받는 중에 끊김");
        }
        if (method === "GET" || method === "HEAD") {
            /* 깨진 파일은 404 가 아닙니다 — 없는 것과 사고를 갈라 줍니다 */
            if (server.corrupt)
                return {
                    ok: false,
                    status: 500,
                    headers: { get: () => null },
                    json: async () => ({
                        error: "데이터 파일이 깨져 있습니다.",
                        corrupt: true,
                    }),
                };
            if (!server.doc)
                return { ok: false, status: 404, headers: { get: () => null } };
            return ok(server.doc, { etag: `"${server.version}"` });
        }
        if (method === "PUT") {
            server.puts++;
            const sent = (opts.headers?.["If-Match"] || "").replaceAll('"', "");
            if (sent && sent !== String(server.version)) {
                server.conflicts++;
                return {
                    ok: false,
                    status: 409,
                    headers: { get: () => null },
                    json: async () => ({
                        error: "다른 창에서 먼저 저장했습니다.",
                        version: String(server.version),
                        doc: structuredClone(server.doc),
                    }),
                };
            }
            server.set(JSON.parse(opts.body));
            return ok({ ok: true, version: String(server.version) });
        }
    }
    throw new Error("모르는 주소: " + url);
};

/* 흉내를 다 세운 뒤에 불러옵니다 — backends.js 는 불러오는 순간
   window 를 보고 파일 접근 API 를 쓸 수 있는지 정합니다. */
const { createPinia, setActivePinia } = await import("pinia");
const { Persist } = await import("./src/stores/persist.js");
const { useMeterStore } = await import("./src/stores/meter.js");
const { ServerStore } = await import("./src/stores/backends.js");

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
    });
    ServerStore.corrupt = false;
    ServerStore.available = false;
    ServerStore.version = null;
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
const settle = () =>
    new Promise((r) => setTimeout(r, CONFIG.saveDebounceMs + 150));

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

/* ---------------------------------------------------------------- 지운 것 */
group("지운 기록이 되살아나지 않는가");
{
    ls.clear();
    server.set(
        docOf({
            "2026-09": {
                base: 100,
                rec: [rec("a", 20, 110), rec("b", 21, 120)],
            },
        }),
    );
    const store = await freshWindow();
    store.removeReading("2026-09", "a");
    await settle();
    t(
        "지운 것이 파일에서도 빠진다",
        server.doc.months["2026-09"].rec.length,
        1,
    );

    /* 다른 창은 아직 그 기록을 들고 있습니다 — 합칠 때 되살아나면 안 됩니다 */
    server.set(
        docOf({
            "2026-09": {
                base: 100,
                rec: [rec("a", 20, 110), rec("b", 21, 120)],
            },
        }),
    );
    store.addReading(new Date(2026, 7, 23, 12), 140);
    await settle();

    const ids = server.doc.months["2026-09"].rec.map((r) => r.id);
    t("합쳐도 지운 것은 돌아오지 않는다", ids.includes("a"), false);
    t("새로 넣은 것은 들어간다", ids.length, 2);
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

finish();
