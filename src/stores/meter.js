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
    emptyDoc,
    emptyTombstones,
    isBlank,
    migrate,
    mergeDocs,
} from "../schema.js";
import { Persist } from "./persist.js";

/** 없는 달을 조회했을 때 돌려줄 자리표시자 */
const BLANK = Object.freeze({ base: null, rec: Object.freeze([]) });

export const useMeterStore = defineStore("meter", () => {
    const data = reactive({ ...emptyDoc(), savedAt: null });

    /**
     * 이 창에서 지운 것들. 다른 창과 합칠 때 되살아나지 않도록 씁니다.
     * 새로고침하면 사라져도 됩니다 — 그때는 이미 파일에 반영된 뒤입니다.
     */
    const tombs = emptyTombstones();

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
        tombs.records.add(id);
        save();
    }

    function setBase(key, value) {
        if (value == null && !hasMonth(key)) return; // 없던 달을 만들지 않음
        ensure(key).base = value;
        save();
    }

    function clearMonth(key) {
        for (const r of data.months[key]?.rec ?? []) tombs.records.add(r.id);
        tombs.months.add(key);
        delete data.months[key];
        save();
    }

    function clearAll() {
        for (const k of Object.keys(data.months)) {
            for (const r of data.months[k].rec) tombs.records.add(r.id);
            tombs.months.add(k);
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
                text: "더 새 버전의 앱이 만든 파일입니다. 덮어쓰지 않습니다.",
                error: true,
                at: Date.now(),
            };
            return;
        }
        for (const k of Object.keys(data.months)) delete data.months[k];
        Object.assign(data.months, doc.months);
        data.version = doc.version;
        data.savedAt = doc.savedAt ?? null;
        prune();
    }

    /** 불러온 데이터로 통째 교체 (저장도 함께) */
    function replace(loaded) {
        load(loaded);
        save();
    }

    const toJSON = () => toJsonText(plain());

    /* ---------- 시작 ---------- */

    async function init() {
        Persist.notify = (text, error) => {
            flash.value = { text, error, at: Date.now() };
            syncStatus();
        };

        /**
         * 다른 창이 먼저 저장했을 때 — 덮어쓰지 않고 합칩니다.
         * 무엇을 지웠는지는 이 창만 알기 때문에 합치는 일은 여기서 합니다.
         */
        Persist.onConflict = (theirDoc) => {
            const merged = mergeDocs(plain(), migrate(theirDoc).doc, tombs);
            load(merged);
            return { ...merged, savedAt: new Date().toISOString() };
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
                        : "더 새 버전의 앱이 만든 파일입니다. 덮어쓰지 않습니다.",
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
     * 판은 바뀌었는데 내용을 받다 끊기면 아무것도 하지 않습니다. 못 받은 것을
     * 적재하면 빈 문서가 되어, 보던 기록이 화면에서 통째로 사라집니다.
     * 다음에 창이 다시 보일 때 또 시도하면 됩니다.
     */
    async function refreshIfStale() {
        if (Persist.dirty || readOnly.value) return false;
        if (!(await Persist.serverChanged())) return false;
        const fresh = await Persist.reload();
        if (!fresh) return false;
        load(fresh);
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
