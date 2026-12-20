/**
 * 저장 수단 세 가지.
 *
 * 어디에 쓸 수 있느냐는 앱을 어떻게 열었느냐에 달려 있습니다.
 * 여기서는 각 수단이 "읽고 쓸 줄 아는 것" 만 담고, 무엇을 언제 쓸지는
 * persist.js 가 정합니다.
 *
 *   LocalStore   브라우저 저장소 — 어디서나 되지만 사이트 데이터를 지우면 사라집니다
 *   ServerStore  우리 Node 서버 — 같은 폴더 파일에 직접 씁니다 (권장)
 *   FileStore    브라우저 파일 접근 API — 사용자가 고른 파일에 씁니다 (Chrome/Edge)
 */
import { CONFIG } from "../config.js";
import { toJsonText, uid } from "../util.js";

/* ============================================================
 * IndexedDB — 파일 핸들 보관용 초소형 key-value
 *
 * FileSystemFileHandle 은 문자열로 바꿀 수 없어 localStorage 에
 * 넣을 수 없습니다. 구조화 복제를 지원하는 IndexedDB 가 필요합니다.
 * ============================================================ */
const IDB = {
    open() {
        return new Promise((res, rej) => {
            const r = indexedDB.open("elecMeter", 1);
            r.onupgradeneeded = () => r.result.createObjectStore("kv");
            r.onsuccess = () => res(r.result);
            r.onerror = () => rej(r.error);
        });
    },
    async get(key) {
        try {
            const db = await this.open();
            return await new Promise((res) => {
                const q = db.transaction("kv").objectStore("kv").get(key);
                q.onsuccess = () => res(q.result ?? null);
                q.onerror = () => res(null);
            });
        } catch {
            return null;
        }
    },
    async set(key, val) {
        try {
            const db = await this.open();
            return await new Promise((res) => {
                const q = db
                    .transaction("kv", "readwrite")
                    .objectStore("kv")
                    .put(val, key);
                q.onsuccess = () => res(true);
                q.onerror = () => res(false);
            });
        } catch {
            return false;
        }
    },
};

/* ============================================================
 * 브라우저 저장소 — 어디서나 되는 대신 사이트 데이터를 지우면 사라집니다
 * ============================================================ */
const SYNCED_KEY = CONFIG.storageKey + "__synced";

/**
 * 글자열의 짧은 지문(FNV-1a). 맞춘 판이 어느 사본과 짝인지 알아보는 데만
 * 씁니다 — 보안용이 아닙니다.
 */
function fingerprint(text) {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return `${(h >>> 0).toString(36)}-${text.length}`;
}

function parseOrNull(text) {
    try {
        return text ? JSON.parse(text) : null;
    } catch {
        return null;
    }
}

function getItem(key) {
    try {
        return localStorage.getItem(key);
    } catch {
        return null;
    }
}

export const LocalStore = {
    read: () => parseOrNull(getItem(CONFIG.storageKey)),

    /**
     * 사본과, 그 사본과 짝인 "서버와 맞춘 기억" 을 함께 읽습니다.
     *
     *   text     사본 글자 그대로 — 같은 브라우저의 다른 탭이 그 뒤에 바꿨는지
     *            견줄 때 씁니다(persist.js 의 _seen)
     *   synced   서버와 마지막으로 맞춘 판
     *   removed  서버가 받았는지 아직 모르는 삭제
     *   pending  보냈는데 들어갔는지 모르는 저장
     *
     * 기억에는 짝인 사본의 지문이 붙어 있습니다. 사본이 그 뒤에 기억 없이
     * 바뀌었으면 — 이것을 모르는 옛 앱이 썼거나, 쓰다 실패했으면 — 짝이
     * 아니므로 버립니다. 판을 모르면 합집합으로 합치니 잃는 것은 없습니다.
     * 짝이 아닌 판을 쓰면 남이 넣은 기록을 "이 기기에서 지운 것" 으로 읽어
     * 정말로 지웁니다.
     */
    readPair() {
        const text = getItem(CONFIG.storageKey);
        const entry = parseOrNull(getItem(SYNCED_KEY));
        const paired = !!text && entry?.of === fingerprint(text);
        const list = (v) => (paired && Array.isArray(v) ? v : []);
        return {
            text,
            copy: parseOrNull(text),
            synced: paired ? (entry.doc ?? null) : null,
            removed: list(entry?.removed),
            pending: list(entry?.pending),
        };
    },

    /**
     * 사본과 서버와 맞춘 기억을 짝지어 씁니다. 기억에 사본의 지문을 붙여
     * 두므로, 기억을 쓰다 실패해도 다음에 읽을 때 짝이 아닌 것으로
     * 걸러집니다.
     *
     * 쓴 사본을 글자 그대로 돌려줍니다. 쓰지 못했으면 null 입니다.
     */
    write(data, { synced = null, removed = [], pending = [] } = {}) {
        const text = JSON.stringify(data);
        try {
            localStorage.setItem(CONFIG.storageKey, text);
        } catch {
            return null;
        }
        try {
            if (synced || removed.length || pending.length) {
                const entry = {
                    of: fingerprint(text),
                    doc: synced,
                    removed,
                    pending,
                };
                localStorage.setItem(SYNCED_KEY, JSON.stringify(entry));
            } else {
                localStorage.removeItem(SYNCED_KEY);
            }
        } catch {
            /* 지문이 어긋난 채 남으므로 다음에 읽을 때 버려집니다 */
        }
        return text;
    },
    /**
     * 쓸 수 있는지만 확인합니다.
     * 실제 데이터 키로 시험하면 실패했을 때 데이터가 날아갈 수 있어 별도 키를 씁니다.
     */
    probe() {
        try {
            const k = CONFIG.storageKey + "__probe";
            localStorage.setItem(k, "1");
            localStorage.removeItem(k);
            return true;
        } catch {
            return false;
        }
    },
};

/* ============================================================
 * 우리 Node 서버 — 같은 폴더 파일에 직접 씁니다
 * ============================================================ */
/** data-api 가 "파일이 없다" 를 부르는 판. 없는 것도 확인한 상태입니다. */
export const NO_FILE = "none";

/**
 * 판을 모를 때 보내는 값. 서버의 어떤 판과도 같지 않아 반드시 409 가 되고,
 * 그 응답에 실려 오는 지금 내용과 합치게 됩니다.
 */
const UNKNOWN = "unknown";

/**
 * 서버 파일이 들고 다니는 최근 저장 표식 수. 응답이 끊긴 기기가 다시 닿기
 * 전에 다른 기기가 이보다 많이 저장하면, 그 저장은 들어갔는지 모르는
 * 것으로 남습니다 — 그때는 예전처럼 맞춘 판과 견줍니다.
 */
const KEEP_WRITES = 20;

/**
 * 저장 응답을 기다리는 한도. 한 창은 한 번에 하나만 보내므로(persist.js),
 * 끝내 답이 없는 요청이 그 창의 다음 저장을 모두 막지 않도록 끊습니다.
 * 끊긴 저장은 응답이 끊긴 것과 같이 다룹니다.
 */
const SAVE_TIMEOUT_MS = 15000;

/** 서버가 "그 사이 다른 창이 저장했다" 고 알려올 때 던집니다. */
export class ConflictError extends Error {
    constructor(payload) {
        super(payload.error || "다른 창에서 먼저 저장했습니다.");
        this.name = "ConflictError";
        this.version = payload.version;
        this.doc = payload.doc;
    }
}

export const ServerStore = {
    available: false,

    /* 마지막으로 읽거나 쓴 판. 저장할 때 함께 보내 그 사이 바뀌지 않았는지 확인합니다. */
    version: null,

    /**
     * 서버 파일의 계보. 파일을 새로 만들 때만 새로 정하고, 그 뒤 저장은
     * 같은 값을 이어 받습니다. 백업을 되돌려 놓아도 같은 계보입니다.
     *
     * 파일이 사라졌다가 어느 기기의 묵은 사본으로 다시 만들어지면 계보가
     * 바뀝니다. 다른 기기는 그것으로 "내가 맞춰 본 그 파일이 아니다" 를
     * 알아보고 맞춘 판 없이 합칩니다 — 그 판과 견주면 다시 만든 쪽 사본에
     * 없던 기록을 모두 "서버에서 지운 것" 으로 읽어 정말로 지웁니다.
     * 이 값이 없던 때 만든 파일은 계보가 없는 채로 이어집니다.
     */
    lineage: undefined,

    /**
     * 서버 파일에 적힌 최근 저장의 표식들(오래된 것부터). 저장할 때마다
     * 표식 하나를 붙여 보내고, 서버 파일은 최근 KEEP_WRITES 개를 들고
     * 다닙니다. 계보처럼 파일을 새로 만들면 비웁니다.
     *
     * 저장이 들어갔는데 응답이 끊기면 그 기기는 그 저장이 들어갔는지
     * 모릅니다. 나중에 받은 파일에 그 표식이 있으면 들어간 것입니다
     * (persist.js 의 pending).
     */
    writes: [],

    /** 서버 파일의 지금 모습을 받아 둡니다 — 판, 계보, 최근 저장 표식. */
    learn(version, doc) {
        this.version = version;
        this.lineage = doc?.lineage;
        this.writes = Array.isArray(doc?.writes) ? doc.writes : [];
    },

    /** 우리 서버가 응답하는지 확인 — 그냥 정적 서버라면 이 경로가 없습니다. */
    async ping() {
        try {
            const res = await fetch(CONFIG.pingPath, { cache: "no-store" });
            if (!res.ok) return false;
            const info = await res.json();
            this.available = !!info.save;
            return this.available;
        } catch {
            return false;
        }
    },

    /**
     * 읽어 봤더니 파일이 깨져 있었는가.
     *
     * 없는 것과 깨진 것은 다릅니다. 없으면 첫 실행이라 빈 문서로 시작해도
     * 되지만, 깨진 것은 사고라 손대면 안 됩니다 — 그대로 저장하면 원본을
     * 덮어씁니다. 서버가 그 둘을 갈라 주므로 여기서 받아 둡니다.
     */
    corrupt: false,

    /** 같은 폴더의 데이터 파일 읽기. file:// 로 열면 브라우저가 막으므로 null 이 납니다. */
    async read() {
        this.corrupt = false;
        try {
            const res = await fetch("./" + CONFIG.fileName, {
                cache: "no-store",
            });
            if (!res.ok) {
                /* 없다는 것을 확인했으면 그것도 판입니다. 판을 비워 두면 다음
                   저장이 확인 없이 나가, 그 사이 다른 기기가 만든 파일을
                   덮어씁니다. */
                if (res.status === 404) this.learn(NO_FILE, null);
                /* 서버가 "깨졌다" 고 알려 준 것인지 봅니다. 그 밖의 실패
                   (404 · 서버 없음)는 지금까지처럼 그냥 없는 것으로 칩니다. */
                this.corrupt = await res
                    .json()
                    .then((info) => !!info?.corrupt)
                    .catch(() => false);
                return null;
            }
            const etag =
                (res.headers.get("ETag") || "").replaceAll('"', "") || null;
            const data = await res.json();
            /* 판은 내용을 다 받은 뒤에 바꿉니다. 먼저 바꾸면 내용을 받다
               끊겼을 때 판만 앞서, 다음 저장이 받지 못한 새 내용을 409 없이
               덮어씁니다. */
            this.learn(etag, data);
            return data && data.months ? data : null;
        } catch {
            return null;
        }
    },

    /** 서버가 들고 있는 판만 확인합니다 (내용은 받지 않습니다). */
    async peekVersion() {
        try {
            const res = await fetch("./" + CONFIG.fileName, {
                method: "HEAD",
                cache: "no-store",
            });
            if (!res.ok) return null;
            return (res.headers.get("ETag") || "").replaceAll('"', "") || null;
        } catch {
            return null;
        }
    },

    /**
     * 저장합니다. 보내는 문서(data)에 서버 파일의 계보와 이 저장의 표식
     * (mark)을 적어 넣으므로, 부르는 쪽은 자기만 쓰는 사본을 넘겨야 합니다.
     */
    async write(data, mark = uid()) {
        /* 파일을 새로 만드는 저장이면 새 계보를 엽니다. 표식은 파일이 없다고
           알았을 때(learn) 이미 비웠습니다. */
        const lineage = this.version === NO_FILE ? uid() : this.lineage;
        if (lineage) data.lineage = lineage;
        else delete data.lineage;
        data.writes = [...this.writes, mark].slice(-KEEP_WRITES);

        /* 판은 늘 함께 보냅니다. 판 없이 보내면 서버가 묻지 않고 덮어써서,
           시작할 때 파일을 못 읽은 창이 묵은 사본으로 남의 기록을 지웁니다.
           판을 모르면 UNKNOWN 을 보내 409 를 받고, 지금 내용과 합칩니다. */
        const headers = {
            "Content-Type": "application/json",
            "If-Match": `"${this.version ?? UNKNOWN}"`,
        };

        const res = await fetch("./" + CONFIG.fileName, {
            method: "PUT",
            headers,
            body: toJsonText(data),
            signal: AbortSignal.timeout?.(SAVE_TIMEOUT_MS),
        });

        if (res.status === 409) throw new ConflictError(await res.json());
        if (!res.ok) throw new Error("HTTP " + res.status);

        const body = await res.json().catch(() => ({}));
        if (body.version) this.version = body.version;
        this.lineage = lineage;
        this.writes = data.writes;
    },
};

/* ============================================================
 * 브라우저 파일 접근 API — 사용자가 고른 파일에 씁니다
 * ============================================================ */
export const FileStore = {
    handle: null,
    supported:
        typeof window !== "undefined" &&
        typeof window.showSaveFilePicker === "function",

    get label() {
        return this.handle ? this.handle.name : "";
    },

    /**
     * 이전에 연결해 둔 핸들을 되살립니다. → 'granted' | 'prompt' | null
     * 'prompt' 는 핸들은 있지만 권한이 풀린 상태로, 사용자가 한 번 클릭해야
     * 다시 물어볼 수 있습니다(브라우저가 사용자 동작을 요구합니다).
     */
    async restore() {
        if (!this.supported) return null;
        try {
            const handle = await IDB.get("fileHandle");
            if (!handle) return null;
            this.handle = handle;
            const perm = await handle.queryPermission?.({ mode: "readwrite" });
            return perm === "granted" ? "granted" : "prompt";
        } catch {
            return null;
        }
    },

    async attach(handle) {
        this.handle = handle;
        await IDB.set("fileHandle", handle);
    },

    async read() {
        if (!this.handle) return null;
        try {
            const txt = await (await this.handle.getFile()).text();
            return txt.trim() ? JSON.parse(txt) : { months: {} };
        } catch (e) {
            /* 읽지 못한 파일을 저장할 곳으로 두면 다음 입력이 그 파일을 덮어씁니다.
               연결도 풀어 둡니다 — 남겨 두면 열 때마다 권한만 다시 묻습니다. */
            this.handle = null;
            IDB.set("fileHandle", null).catch(() => {});
            throw e;
        }
    },

    async write(data) {
        if (!this.handle) throw new Error("연결된 파일이 없습니다.");
        const w = await this.handle.createWritable();
        await w.write(toJsonText(data));
        await w.close();
    },

    /** 기존 파일 선택. 고르기만 하면 읽기 권한뿐이라 쓰기 권한을 따로 받습니다. */
    async pick() {
        const [handle] = await window.showOpenFilePicker({
            multiple: false,
            types: [
                {
                    description: "JSON",
                    accept: { "application/json": [".json"] },
                },
            ],
        });
        const perm = await handle.requestPermission({ mode: "readwrite" });
        if (perm !== "granted") return null;
        await this.attach(handle);
        return handle;
    },

    async createNew() {
        const handle = await window.showSaveFilePicker({
            suggestedName: CONFIG.fileName,
            types: [
                {
                    description: "JSON",
                    accept: { "application/json": [".json"] },
                },
            ],
        });
        await this.attach(handle);
        return handle;
    },

    async regrant() {
        if (!this.handle) return false;
        const p = await this.handle.requestPermission({ mode: "readwrite" });
        return p === "granted";
    },
};
