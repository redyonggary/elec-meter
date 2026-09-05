/**
 * 영속성 — elec-data.json 이 원본(single source of truth)입니다.
 *
 * 저장 수단은 backends.js 가 들고 있고, 여기서는 그중 무엇을 언제 쓸지만
 * 정합니다. 어디에 쓸 수 있느냐가 앱을 어떻게 열었느냐에 달려 있어서,
 * 되는 것을 골라 mode 로 기록해 둡니다.
 *
 *   server : 우리 Node 서버가 같은 폴더 파일에 직접 씁니다. (권장)
 *   file   : 브라우저 파일 접근 API 로 사용자가 고른 파일에 씁니다. (Chrome/Edge)
 *   local  : 위 둘 다 안 되면 브라우저 저장소에 임시 보관합니다.
 *
 * 어느 쪽이 되든 브라우저 저장소에는 항상 사본을 남깁니다. 서버가 죽거나
 * 파일 권한이 풀려도 마지막 상태는 살아남아야 하기 때문입니다.
 *
 * 시작할 때 파일과 브라우저 사본이 둘 다 있으면 "최근 것" 을 고르지 않고
 * 합칩니다. 고르면 한쪽 기록이 통째로 사라집니다 — 백업 파일을 손으로
 * 되돌려 놓아도 브라우저 사본이 더 최근이라는 이유로 무시되는 식입니다.
 *
 * 저장 결과는 View 를 직접 부르지 않고 notify 훅으로 알립니다.
 * persist → view → store → persist 로 도는 순환 의존을 만들지 않기 위해서입니다.
 */
import { CONFIG } from "../config.js";
import { migrate, mergeDocs } from "../schema.js";
import {
    ConflictError,
    FileStore,
    LocalStore,
    ServerStore,
} from "./backends.js";

/* ============================================================
 * 조정자
 * ============================================================ */
export const Persist = {
    mode: "memory", // 'server' | 'file' | 'local' | 'memory'
    source: "none", // 처음 불러온 곳: 'file' | 'folder' | 'local' | 'none'
    needsPermission: false, // 파일 권한 재요청이 필요한 상태
    fileFound: false, // 같은 폴더에 데이터 파일이 있었는지
    dirty: false, // 파일에 미반영된 변경이 있는지
    lastError: "",

    /**
     * 쓰려는 파일이 더 새 앱이 만든 것이면 true — 저장을 아예 하지 않습니다.
     *
     * 검사 대상은 "불러온 사본" 이 아니라 "쓸 파일" 이어야 합니다.
     * 브라우저 사본이 더 최근이라 그쪽을 화면에 띄우더라도,
     * 덮어쓸 대상은 여전히 그 파일이기 때문입니다.
     */
    tooNew: false,

    /**
     * 쓸 파일이 읽을 수 없는 상태인가 — 저장을 막는 또 하나의 이유입니다.
     *
     * 없는 것과 깨진 것은 다릅니다. 없으면 첫 실행이라 빈 문서로 시작해도
     * 되지만, 깨진 것은 사고입니다. 그런데 앱이 보기에는 둘 다 "못 읽었다"
     * 로 같아서, 빈 화면으로 시작해 다음 저장 때 원본을 덮어썼습니다.
     * 서버가 그 둘을 갈라 주므로(500 · corrupt) 여기서 받아 저장을 멈춥니다.
     *
     * 백업에서 되돌리는 법은 README 의 "백업에서 되돌리기" 에 있습니다.
     */
    brokenFile: false,

    /** 저장 결과 알림. 스토어가 시작할 때 연결합니다. */
    notify: () => {},

    /**
     * 충돌 해결. 서버가 들고 있던 문서를 받아 합친 결과를 돌려주면
     * 그것으로 다시 저장합니다. 합치는 규칙은 스토어가 정합니다 —
     * 무엇을 지웠는지는 화면 쪽만 알기 때문입니다.
     */
    onConflict: null,

    _timer: null,

    get serverSave() {
        return ServerStore.available;
    },
    get fileLabel() {
        return FileStore.label;
    },

    /* ---------- 시작 시 불러오기 ----------
       연결해 둔 파일이 있으면 그쪽이 사용자가 명시적으로 고른 곳이므로 우선합니다.
       없으면 같은 폴더의 JSON 과 브라우저 저장소 중 savedAt 이 최신인 쪽을 씁니다.
       (서버로 열었다 껐다 하는 사이에 어느 쪽이 앞설지 정해져 있지 않습니다) */
    async init() {
        const perm = await FileStore.restore();
        if (perm === "granted") {
            try {
                const data = await FileStore.read();
                if (data) {
                    this.mode = "file";
                    this.source = "file";
                    return data;
                }
            } catch {
                this.lastError = "파일을 읽지 못했습니다.";
            }
        } else if (perm === "prompt") {
            this.needsPermission = true; // 권한 재요청은 사용자 클릭이 있어야 가능
            return null;
        }

        await ServerStore.ping();
        this.mode = ServerStore.available
            ? "server"
            : LocalStore.probe()
              ? "local"
              : "memory";

        /* 더 새 형식이면 후보에서 빼고, 파일이 그렇다면 저장 자체를 막습니다. */
        const folderRaw = await ServerStore.read();
        const localRaw = LocalStore.read();
        this.fileFound = !!folderRaw;
        this.tooNew = migrate(folderRaw).tooNew;
        this.brokenFile = ServerStore.corrupt;

        const folder = this.tooNew ? null : folderRaw;
        const local = migrate(localRaw).tooNew ? null : localRaw;

        return this.adopt(folder, local);
    },

    /**
     * 파일과 브라우저 사본을 하나로 정리합니다.
     *
     * 둘 다 있으면 합칩니다. 기록은 id 기준 합집합이라 어느 쪽에만 있던 것도
     * 살아남습니다. 기준값처럼 하나만 가질 수 있는 값은 최근에 저장된 쪽을
     * 따릅니다. 합친 결과가 파일과 다르면 곧바로 파일에도 반영합니다 —
     * 안 그러면 브라우저에만 있던 기록이 계속 파일 밖에 남습니다.
     */
    adopt(folder, local) {
        const hasFolder = !!folder?.months;
        const hasLocal = !!local?.months;

        if (!hasFolder && !hasLocal) {
            this.source = "none";
            /* 파일이 깨진 때도 손대지 않습니다 — 브라우저 사본이 복구
               재료로 남아 있을 수 있는데, 빈 것으로 덮으면 그마저 잃습니다. */
            if (!this.tooNew && !this.brokenFile) {
                LocalStore.write({ months: {} });
            }
            return null;
        }
        if (!hasFolder || !hasLocal) {
            const only = hasFolder ? folder : local;
            this.source = hasFolder ? "folder" : "local";
            LocalStore.write(only);
            return only;
        }

        const localNewer =
            new Date(local.savedAt || 0) > new Date(folder.savedAt || 0);
        const merged = localNewer
            ? mergeDocs(local, folder)
            : mergeDocs(folder, local);
        merged.savedAt = localNewer ? local.savedAt : folder.savedAt;

        const changed =
            JSON.stringify(merged.months) !== JSON.stringify(folder.months);
        this.source = changed ? "merged" : "folder";
        LocalStore.write(merged);
        if (changed) this.save(merged); // 브라우저에만 있던 기록을 파일로
        return merged;
    },

    /** 서버가 들고 있는 판이 내가 아는 것과 다른지 — 다른 창이 저장했다는 뜻입니다. */
    async serverChanged() {
        if (!ServerStore.available || !ServerStore.version) return false;
        const now = await ServerStore.peekVersion();
        return now != null && now !== ServerStore.version;
    },

    /** 현재 쓰고 있는 백엔드에서 다시 읽어옵니다. 권한을 새로 받은 직후 등. */
    async reload() {
        try {
            if (FileStore.handle) return await FileStore.read();
            if (ServerStore.available) return await ServerStore.read();
            return LocalStore.read();
        } catch {
            return null;
        }
    },

    /* ---------- 저장: 모든 변경마다 호출됨 ---------- */
    save(data) {
        /* 더 새 앱이 만든 파일은 손대지 않습니다 — 모르는 필드를 지우게 됩니다.
           읽을 수 없는 파일도 마찬가지입니다 — 덮어쓰면 되돌릴 것이 없어집니다. */
        if (this.tooNew || this.brokenFile) return;

        data.savedAt = new Date().toISOString();
        LocalStore.write(data); // 어떤 경우에도 사본은 남깁니다
        this.dirty = true;

        /* 값을 연달아 고칠 때 매번 파일을 쓰지 않도록 잠깐 묶습니다.
           탭이 가려지면 App.vue 가 flushNow 로 이 대기를 끊습니다. */
        clearTimeout(this._timer);
        this._timer = setTimeout(
            () => this._flush(data),
            CONFIG.saveDebounceMs,
        );
    },

    async _flush(data) {
        if (FileStore.handle) {
            await this._attempt(
                () => FileStore.write(data),
                "파일에 저장됨",
                "파일에 저장하지 못했습니다. 파일이 이동·삭제되었는지 확인하세요.",
            );
        } else if (ServerStore.available) {
            await this._attempt(
                () => ServerStore.write(data),
                `${CONFIG.fileName} 저장됨`,
                "서버에 저장하지 못했습니다. 서버가 꺼졌는지 확인하세요.",
            );
        } else {
            if (this.source === "none") this.source = "local";
            this.notify("브라우저에만 저장됨", false);
        }
    },

    async _attempt(write, okMsg, failMsg) {
        try {
            await write();
            this.lastError = "";
            this.dirty = false;
            this.notify(okMsg, false);
        } catch (e) {
            if (e instanceof ConflictError && this.onConflict) {
                return this._resolveConflict(e, okMsg, failMsg);
            }
            this.lastError = failMsg;
            this.notify(failMsg, true);
        }
    },

    /**
     * 다른 창이 먼저 저장한 경우 — 덮어쓰지 않고 합쳐서 다시 씁니다.
     * 한 번만 다시 시도합니다. 그래도 어긋나면 사람이 개입할 일이라
     * 브라우저 사본을 남기고 알립니다.
     */
    async _resolveConflict(conflict, okMsg, failMsg) {
        ServerStore.version = conflict.version;
        const merged = await this.onConflict(conflict.doc);
        if (!merged) {
            this.lastError = conflict.message;
            this.notify(conflict.message, true);
            return;
        }
        try {
            await ServerStore.write(merged);
            this.lastError = "";
            this.dirty = false;
            this.notify("다른 창의 기록과 합쳐 저장했습니다", false);
        } catch {
            this.lastError =
                "다른 창과 동시에 저장되어 반영하지 못했습니다. 새로고침해 주세요.";
            this.notify(this.lastError, true);
        }
    },

    /** 디바운스를 건너뛰고 즉시 반영합니다. 탭이 가려질 때 씁니다. */
    async flushNow(data) {
        clearTimeout(this._timer);
        await this._flush(data);
    },

    /* ---------- 파일 연결 ---------- */
    async openFile() {
        if (!FileStore.supported) {
            this.unsupportedAlert();
            return null;
        }
        try {
            const handle = await FileStore.pick();
            if (!handle) {
                alert("쓰기 권한이 없어 자동 저장을 할 수 없습니다.");
                return null;
            }
            this._becomeFile();
            return await FileStore.read();
        } catch {
            return null;
        }
    },

    async createFile(data) {
        if (!FileStore.supported) {
            this.unsupportedAlert();
            return false;
        }
        try {
            await FileStore.createNew();
            this._becomeFile();
            await FileStore.write(data);
            return true;
        } catch {
            return false;
        }
    },

    /**
     * 권한 재요청. 반드시 클릭 같은 사용자 동작 안에서 불러야 브라우저가 허용합니다.
     * Chrome 122+ 에서는 "방문할 때마다 허용" 을 고르면 다음부터 묻지 않습니다.
     */
    async regrant() {
        try {
            if (!(await FileStore.regrant())) return false;
            this._becomeFile();
            return true;
        } catch {
            return false;
        }
    },

    _becomeFile() {
        this.mode = "file";
        this.source = "file";
        this.needsPermission = false;
        this.lastError = "";
    },

    /* ---------- 진단 ----------
       저장이 안 될 때 원인을 좁히려고 화면 아래에 적어 두는 값들입니다.
       화면과 아래 알림이 실제로 읽는 것만 담습니다. */
    diag() {
        return {
            protocol: location.protocol,
            secure: window.isSecureContext,
            fsa: FileStore.supported,
        };
    },

    unsupportedAlert() {
        const d = this.diag();
        alert(
            "이 환경에서는 파일 자동 저장을 쓸 수 없습니다.\n\n" +
                `주소 방식: ${d.protocol}\n보안 컨텍스트: ${d.secure ? "예" : "아니오"}\n\n` +
                (d.protocol === "file:"
                    ? "HTML 을 더블클릭해서 열면(file://) 브라우저가 파일 접근을 막습니다.\n" +
                      "start.command 를 더블클릭해서 실행하시면 자동으로 저장됩니다."
                    : "Chrome 또는 Edge 최신 버전에서 열어 주세요."),
        );
    },

    /** 창을 닫기 직전 마지막 사본. 비동기 저장을 기다릴 수 없는 시점이라 동기로 씁니다. */
    keepLocalCopy(data) {
        if (this.tooNew || this.brokenFile) return;
        LocalStore.write(data);
    },
};
