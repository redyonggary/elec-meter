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
import { toJsonText } from "../util.js";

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
export const LocalStore = {
    read() {
        try {
            const raw = localStorage.getItem(CONFIG.storageKey);
            return raw ? JSON.parse(raw) : null;
        } catch {
            return null;
        }
    },
    write(data) {
        try {
            localStorage.setItem(CONFIG.storageKey, JSON.stringify(data));
            return true;
        } catch {
            return false;
        }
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
                /* 서버가 "깨졌다" 고 알려 준 것인지 봅니다. 그 밖의 실패
                   (404 · 서버 없음)는 지금까지처럼 그냥 없는 것으로 칩니다. */
                this.corrupt = await res
                    .json()
                    .then((info) => !!info?.corrupt)
                    .catch(() => false);
                return null;
            }
            this.version =
                (res.headers.get("ETag") || "").replaceAll('"', "") || null;
            const data = await res.json();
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

    async write(data) {
        const headers = { "Content-Type": "application/json" };
        if (this.version) headers["If-Match"] = `"${this.version}"`;

        const res = await fetch("./" + CONFIG.fileName, {
            method: "PUT",
            headers,
            body: toJsonText(data),
        });

        if (res.status === 409) throw new ConflictError(await res.json());
        if (!res.ok) throw new Error("HTTP " + res.status);

        const body = await res.json().catch(() => ({}));
        if (body.version) this.version = body.version;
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
        const txt = await (await this.handle.getFile()).text();
        return txt.trim() ? JSON.parse(txt) : { months: {} };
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
