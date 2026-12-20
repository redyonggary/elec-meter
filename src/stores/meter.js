/**
 * 계량 데이터 스토어.
 *
 * 데이터의 원본은 elec-data.json 이고, 여기서는 그것을 반응형으로 들고 있다가
 * 바뀔 때마다 persist 에 넘깁니다. 조회(month·readings)는 데이터를 만들지
 * 않습니다 — 달을 넘겨보기만 해도 빈 달이 파일에 쌓이던 문제 때문에
 * 읽기와 쓰기를 나눠 두었습니다.
 *
 * 형태: { months: { "2026-09": { base, rec: [{id,t,v}] } }, savedAt }
 */
import { defineStore } from "pinia";
import { computed, reactive, ref } from "vue";

import { uid, toJsonText } from "../util.js";
import { Period } from "../calc.js";
import {
    TOO_NEW_MESSAGE,
    dropRecords,
    emptyDoc,
    isBlank,
    migrate,
    mergeDocs,
} from "../schema.js";
import { Persist } from "./persist.js";

/** 없는 달을 조회했을 때 돌려줄 자리표시자 */
const BLANK = Object.freeze({ base: null, rec: Object.freeze([]) });

export const useMeterStore = defineStore("meter", () => {
    const data = reactive({ ...emptyDoc(), savedAt: null });

    /** 더 새 앱이 만든 파일이면 읽기만 하고 쓰지 않습니다. */
    const readOnly = ref(false);

    /* 저장 상태 — 화면의 "데이터 저장" 카드가 이 값들을 봅니다.
       Persist 는 순수 모듈이라 반응형이 아니므로, 알림이 올 때마다 옮겨 담습니다. */
    const status = reactive({
        mode: "memory",
        source: "none",
        needsPermission: false,
        fileFound: false,
        fileLabel: "",
        serverSave: false,
        lastError: "",
        dirty: false,
        diag: { protocol: "", secure: false, fsa: false },
    });

    /**
     * 저장 결과 알림.
     * 같은 문구가 연달아 올 수 있어 at(시각)을 함께 둡니다 — 화면은 이 값이
     * 바뀌는 것을 보고 알림을 다시 띄웁니다.
     */
    const flash = ref({ text: "", error: false, at: 0 });

    /** Persist 의 현재 상태를 반응형 쪽으로 옮겨 담습니다. 저장 결과가 올 때마다 부릅니다. */
    function syncStatus() {
        status.mode = Persist.mode;
        status.source = Persist.source;
        status.needsPermission = Persist.needsPermission;
        status.fileFound = Persist.fileFound;
        status.fileLabel = Persist.fileLabel;
        status.serverSave = Persist.serverSave;
        status.lastError = Persist.lastError;
        status.dirty = Persist.dirty;
        status.diag = Persist.diag();
    }

    /* ---------- 조회 (부작용 없음) ---------- */

    const month = (key) => data.months[key] || BLANK;
    const hasMonth = (key) => !!data.months[key];

    const readings = (key) =>
        month(key)
            .rec.slice()
            .sort((a, b) => new Date(a.t) - new Date(b.t));

    const monthKeys = computed(() => Object.keys(data.months).sort());
    const savedAt = computed(() => data.savedAt);

    /** at 시각 바로 앞의 기록. 없으면 null. 입력값 검사에 씁니다. */
    function readingBefore(key, at) {
        const ms = at.getTime();
        const prior = readings(key).filter(
            (r) => new Date(r.t).getTime() <= ms,
        );
        return prior.length ? prior[prior.length - 1] : null;
    }

    /* ---------- 변경 ---------- */

    /** 쓰기 직전에만 부릅니다. 조회 경로에서 부르면 빈 달이 생깁니다. */
    function ensure(key) {
        if (!data.months[key]) data.months[key] = { base: null, rec: [] };
        return data.months[key];
    }

    /**
     * 기준값도 기록도 없는 달은 저장하지 않습니다.
     * 예전에 쌓인 빈 달도 다음 저장 때 함께 정리됩니다.
     */
    function prune() {
        for (const [key, m] of Object.entries(data.months)) {
            if (isBlank(m)) delete data.months[key];
        }
    }

    /**
     * Persist 가 savedAt 을 찍으므로, 같은 값을 화면에도 되돌려 놓습니다.
     * 각자 시각을 찍으면 "마지막 저장" 표시와 파일 내용이 미세하게 어긋납니다.
     */
    function save() {
        if (readOnly.value) return;
        prune();
        const snapshot = plain();
        Persist.save(snapshot);
        data.savedAt = snapshot.savedAt;
        /* 저장이 끝나기를 기다리지 않고 바로 옮겨 둡니다. 탭을 가릴 때 이
           값을 보고 곧바로 보내는데(App.vue), 늦게 옮기면 묶어 두는 동안
           가린 탭은 보내지도 않고 얼려집니다. */
        status.dirty = Persist.dirty;
    }

    /** Pinia 의 프록시를 벗긴 순수 객체 — 그대로 직렬화해 파일에 씁니다. */
    const plain = () => JSON.parse(JSON.stringify(data));

    function addReading(date, value) {
        const key = Period.keyOf(date);
        ensure(key).rec.push({ id: uid(), t: date.toISOString(), v: value });
        save();
        return key;
    }

    function removeReading(key, id) {
        const m = data.months[key];
        if (!m) return;
        m.rec = m.rec.filter((r) => r.id !== id);
        Persist.noteRemoved([id]); // 서버가 받기 전까지 합칠 때마다 걸러 냅니다
        save();
    }

    function setBase(key, value) {
        if (value == null && !hasMonth(key)) return; // 없던 달을 만들지 않음
        ensure(key).base = value;
        save();
    }

    function clearMonth(key) {
        Persist.noteRemoved((data.months[key]?.rec ?? []).map((r) => r.id));
        delete data.months[key];
        save();
    }

    function clearAll() {
        for (const k of Object.keys(data.months)) {
            Persist.noteRemoved(data.months[k].rec.map((r) => r.id));
            delete data.months[k];
        }
        save();
    }

    /**
     * 저장 없이 적재. 읽어온 것은 반드시 migrate 를 거칩니다 —
     * 더 새 앱이 만든 파일을 옛 앱이 덮어쓰면 모르는 필드가 사라집니다.
     */
    function load(loaded) {
        const { doc, tooNew } = migrate(loaded);
        readOnly.value = tooNew;
        if (tooNew) {
            flash.value = {
                text: TOO_NEW_MESSAGE,
                error: true,
                at: Date.now(),
            };
            return;
        }
        for (const k of Object.keys(data.months)) delete data.months[k];
        /* 받은 문서와 객체를 나눠 갖지 않도록 복사해서 올립니다. 나눠 가지면
           화면에서 고친 것이 저장 계층이 기억하는 "서버에 있는 것" 까지
           바꿔, 서버에 간 적 없는 입력을 간 것으로 칩니다. */
        Object.assign(data.months, JSON.parse(JSON.stringify(doc.months)));
        data.version = doc.version;
        data.savedAt = doc.savedAt ?? null;
        prune();
    }

    /**
     * 불러온 데이터로 통째 교체 (저장도 함께).
     *
     * 불러온 것은 사용자가 고른 것이라 그대로 따릅니다. 이 기기가 지웠던
     * 기록이 들어 있어도 거르지 않고, 맞춘 판도 버립니다 — 이 창이 다른
     * 기기의 변경을 아직 못 따라잡았으면, 그 판과 견줘 불러온 기록을
     * "서버에서 지운 것" 으로 읽습니다. 판을 모르면 합집합으로 합칩니다.
     *
     * 더 새 앱이 만든 파일은 불러오지 않습니다. 불러오면 화면이 읽기 전용이
     * 되어, 그 뒤 입력이 화면에만 남고 저장되지 않습니다.
     */
    function replace(loaded) {
        const refuse = (text) => {
            flash.value = { text, error: true, at: Date.now() };
        };
        /* migrate 는 months 가 없는 것을 빈 문서로 바꿉니다. 엉뚱한 JSON 하나로
           모든 기기의 기록이 지워집니다. */
        if (!loaded?.months || typeof loaded.months !== "object") {
            return refuse("기록 파일이 아니라 불러오지 않았습니다.");
        }
        if (migrate(loaded).tooNew) {
            return refuse(
                "더 새 버전의 앱이 만든 파일이라 불러오지 않았습니다.",
            );
        }
        /* 저장이 막힌 창에서 불러오면 화면만 바뀌고 그 뒤 입력이 모두 버려집니다 */
        if (Persist.tooNew || Persist.brokenFile) {
            return refuse(
                "지금은 저장할 수 없어 불러오지 않았습니다. 백업은 서버의 data 폴더에서 되돌려 주세요.",
            );
        }
        Persist.forget();
        load(loaded);
        save();
    }

    const toJSON = () => toJsonText(plain());

    /* ---------- 시작 ---------- */

    async function init() {
        /* 다른 탭에서 넣은 것을 합친 뒤 곧 저장되면 "저장됨" 이 그 알림을
           덮어씁니다 — 그 저장이 끝날 때 합쳤다는 것도 함께 알립니다. */
        let fromTab = false;
        Persist.notify = (text, error) => {
            if (fromTab && !error)
                text = "다른 탭에서 넣은 것과 합쳐 저장했습니다";
            fromTab = false;
            flash.value = { text, error, at: Date.now() };
            syncStatus();
        };

        /**
         * 다른 창이 먼저 저장했을 때 — 덮어쓰지 않고 합칩니다.
         * 무엇을 지웠고 넣었는지는 서버와 마지막으로 맞춘 판과 견주어 가립니다.
         * 합친 것은 화면에도 올려야 해서 이 일은 여기서 합니다.
         */
        Persist.onConflict = (theirDoc) => {
            const { doc: theirs, tooNew } = migrate(theirDoc);
            /* 그 사이 더 새 앱이 파일을 썼습니다. 합쳐서 쓰면 모르는 필드를
               지우게 되니 여기서 멈춥니다. */
            if (tooNew) {
                readOnly.value = true;
                Persist.tooNew = true;
                return null;
            }
            /* 견줄 판은 그 파일과 맞춘 것이어야 합니다(Persist.baseFor) */
            const merged = dropRecords(
                mergeDocs(plain(), theirs, Persist.baseFor(theirDoc)),
                Persist.removed,
            );
            load(merged);
            return { ...merged, savedAt: new Date().toISOString() };
        };

        /**
         * 같은 브라우저의 다른 탭이 남긴 변경을 합쳤을 때 — 화면에도
         * 올립니다. 합친 것은 아직 서버에 가지 않았으니 "저장 안 됨" 입니다.
         */
        Persist.onForeign = (doc) => {
            load(doc);
            status.dirty = Persist.dirty;
            fromTab = true;
            flash.value = {
                text: "다른 탭에서 넣은 것과 합쳤습니다",
                error: false,
                at: Date.now(),
            };
        };

        let loaded = null;
        try {
            loaded = await Persist.init();
            /* 쓸 파일에 손대면 안 되는 두 경우. 화면은 뜨되 저장은 하지
               않습니다 — 덮어쓰고 나면 되돌릴 것이 없어집니다. */
            if (Persist.tooNew || Persist.brokenFile) {
                readOnly.value = true;
                flash.value = {
                    text: Persist.brokenFile
                        ? "데이터 파일을 읽을 수 없습니다. 덮어쓰지 않으니 백업에서 되돌려 주세요."
                        : TOO_NEW_MESSAGE,
                    error: true,
                    at: Date.now(),
                };
                syncStatus();
                return;
            }
        } catch (e) {
            console.error("저장소를 준비하지 못했습니다.", e);
            flash.value = {
                text: "저장소를 준비하지 못했습니다",
                error: true,
                at: Date.now(),
            };
        }
        load(loaded);
        syncStatus();
    }

    /* 파일 연결 관련 — 화면 버튼이 부릅니다 */
    async function openFile() {
        if (Persist.needsPermission) {
            const fresh = (await Persist.regrant()) && (await Persist.reload());
            if (fresh) {
                load(fresh); // 못 읽었으면 보던 것을 그대로 둡니다
                flash.value = {
                    text: "파일에서 불러옴",
                    error: false,
                    at: Date.now(),
                };
            }
        } else {
            const loaded = await Persist.openFile();
            if (loaded) {
                load(loaded);
                flash.value = {
                    text: "파일에 연결됨",
                    error: false,
                    at: Date.now(),
                };
            }
        }
        syncStatus();
    }

    async function createFile() {
        if (await Persist.createFile(plain())) {
            flash.value = {
                text: "새 파일에 저장됨",
                error: false,
                at: Date.now(),
            };
        }
        syncStatus();
    }

    /**
     * 다른 창이 저장한 것을 따라잡습니다.
     * 이 창에 아직 못 보낸 변경이 있으면 건드리지 않습니다 —
     * 그건 저장할 때 합치기로 해결됩니다.
     *
     * 먼저 같은 브라우저의 다른 탭이 사본에 남긴 것을 합칩니다. 그 탭이
     * 서버에 닿기 전에 닫혔으면 그 변경은 사본에만 있습니다.
     *
     * 판은 바뀌었는데 내용을 받다 끊기면 아무것도 하지 않습니다. 못 받은 것을
     * 적재하면 빈 문서가 되어, 보던 기록이 화면에서 통째로 사라집니다.
     * 다음에 창이 다시 보일 때 또 시도하면 됩니다.
     */
    async function refreshIfStale() {
        if (readOnly.value) return false;
        Persist.catchUp();
        if (Persist.dirty) return false;
        if (!(await Persist.serverChanged())) return false;
        const fresh = await Persist.reload();
        if (!fresh) return false;
        load(fresh);
        /* 더 새 앱이 쓴 파일이었습니다. load 가 읽기 전용으로 바꾸고 그
           까닭을 띄웠으니 덮지 않습니다 — 덮으면 그 뒤 입력이 저장되지
           않는다는 것을 알 길이 없습니다. */
        if (readOnly.value) return true;
        flash.value = {
            text: "다른 창의 변경을 불러왔습니다",
            error: false,
            at: Date.now(),
        };
        return true;
    }

    const flushNow = () => Persist.flushNow(plain());
    const keepLocalCopy = () => Persist.keepLocalCopy(plain());

    /* 화면이 실제로 부르는 것만 내놓습니다. data · load · plain 처럼 안에서만
       쓰는 것을 함께 내놓으면, 스토어를 거치지 않고 문서를 직접 주무르는 길이
       생겨 저장·합치기 규칙을 건너뛰게 됩니다. */
    return {
        status,
        flash,
        monthKeys,
        savedAt,
        refreshIfStale,
        month,
        readings,
        readingBefore,
        addReading,
        removeReading,
        setBase,
        clearMonth,
        clearAll,
        replace,
        toJSON,
        init,
        openFile,
        createFile,
        flushNow,
        keepLocalCopy,
    };
});
