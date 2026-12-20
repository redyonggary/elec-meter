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
 * 합칠 때는 서버와 마지막으로 맞춘 판(synced)과 견줍니다. 그 판을 사본과
 * 함께 남겨 두기 때문에, 다른 기기의 묵은 사본도 지운 기록을 되살리지
 * 않습니다. 서버가 받았는지 아직 모르는 삭제(removed)도 같이 남깁니다.
 *
 * 같은 브라우저의 탭들은 사본 하나를 나눠 씁니다. 그래서 사본을 쓰기 전에
 * 다른 탭이 그 사이 남긴 것을 먼저 합칩니다(_absorb) — 덮어쓰면 서버에
 * 가기 전인 그 탭의 변경이 사라집니다.
 *
 * 저장 결과는 View 를 직접 부르지 않고 notify 훅으로 알립니다.
 * persist → view → store → persist 로 도는 순환 의존을 만들지 않기 위해서입니다.
 */
import { CONFIG } from "../config.js";
import {
    TOO_NEW_MESSAGE,
    dropRecords,
    emptyDoc,
    isBlank,
    migrate,
    mergeDocs,
} from "../schema.js";
import {
    ConflictError,
    FileStore,
    LocalStore,
    NO_FILE,
    ServerStore,
} from "./backends.js";
import { uid } from "../util.js";

/**
 * 깊은 복사. 화면(Pinia)이 들고 있는 객체는 프록시가 섞여 있어
 * structuredClone 이 거절하므로 JSON 으로 왕복합니다.
 */
const copyOf = (doc) => JSON.parse(JSON.stringify(doc));

function parseOrNull(text) {
    try {
        return text ? JSON.parse(text) : null;
    } catch {
        return null;
    }
}

/**
 * 두 문서의 기록과 기준값이 같은지 견줄 글자열. 기록 순서와 빈 달은
 * 따지지 않습니다 — 합친 결과는 시각 순으로 늘어서고 빈 달이 빠지므로,
 * 그것까지 견주면 바뀐 것이 없는데도 바뀐 것으로 읽습니다.
 */
/** 문서에 든 기록 id 모두 */
const idsOf = (doc) =>
    new Set(
        Object.values(doc?.months ?? {}).flatMap((m) =>
            (m.rec ?? []).map((r) => r.id),
        ),
    );

const shapeOf = (doc) =>
    JSON.stringify(
        Object.entries(doc?.months ?? {})
            .filter(([, m]) => !isBlank(m))
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([k, m]) => [
                k,
                m.base ?? null,
                (m.rec ?? [])
                    .map((r) => [r.id, r.t, r.v])
                    .sort(([a], [b]) => (a < b ? -1 : 1)),
            ]),
    );

/**
 * 들어갔는지 모르는 저장을 몇 개까지 따로 들고 있을지. 서버에 닿지 않는
 * 동안에는 저장마다 하나씩 늘어나므로 끝을 둡니다.
 */
const KEEP_PENDING = 5;

/**
 * 넘치면 끝에서 둘째 것을 그 앞 것에 접어 넣습니다 — 표식은 남기고 문서는
 * 앞 것을 씁니다. 버리면 그것이 정말 들어간 저장이었을 때 알아볼 길이
 * 없습니다. 뒤 문서와 견주면 그 사이 넣은 것을 "서버에서 지운 것" 으로
 * 읽지만, 앞 문서와 견주면 기껏해야 지운 것이 한 번 돌아옵니다.
 * 앞쪽은 그대로 둡니다 — 응답이 끊긴 저장은 대개 끊기기 직전의 것이고,
 * 그 뒤에 쌓인 것은 서버에 닿지 못한 것들입니다.
 */
function keepFew(list) {
    while (list.length > KEEP_PENDING) {
        const [older, newer] = list.slice(-3, -1);
        older.also = [...marksOf(older).slice(1), ...marksOf(newer)];
        list.splice(-2, 1);
    }
    return list;
}

/** 들어갔는지 모르는 저장 하나가 품은 표식 — 접어 넣은 것까지 */
const marksOf = (p) => [p.mark, ...(p.also ?? [])];

/**
 * a 가 b 보다 나중의 서버 모습인지. 둘 다 서버에 있던 판이라, 파일이 들고
 * 다니는 최근 저장 표식(writes)으로 견줍니다 — b 의 마지막 표식이 a 에 있고
 * a 에 그 뒤 것이 더 있으면 나중 것입니다. 알 수 없으면 false 입니다.
 */
function newerThan(a, b) {
    const aw = Array.isArray(a?.writes) ? a.writes : [];
    if (!a?.months || !aw.length) return false;
    if (!b) return true;
    if (a.lineage !== b.lineage) return false;
    const bw = Array.isArray(b.writes) ? b.writes : [];
    if (!bw.length) return true;
    const last = bw.at(-1);
    return aw.includes(last) && aw.at(-1) !== last;
}

/** 다른 창과 부딪쳤을 때 합쳐 다시 보내는 횟수 */
const CONFLICT_TRIES = 4;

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
     * 그것으로 다시 저장합니다. 합치는 일은 스토어가 합니다 — 화면이
     * 들고 있는 지금 상태와 합쳐서 화면에도 올려야 하기 때문입니다.
     */
    onConflict: null,

    /**
     * 서버와 마지막으로 맞춘 문서. 합칠 때 양쪽에서 무엇을 지웠고 무엇을
     * 넣었는지 가려 주는 기준입니다(schema.js 의 mergeDocs).
     *
     * 서버에서 읽거나 서버에 쓰고 나면 바뀝니다. 창을 닫아도 남아야 해서
     * 브라우저 사본과 짝지어 저장합니다 — 다음에 열 때, 그 사본이 서버와
     * 갈라진 뒤 무엇을 했는지 알아야 하기 때문입니다.
     */
    synced: null,

    /**
     * 이 기기에서 지웠는데 서버가 받았는지 아직 모르는 기록의 id.
     * 합친 결과에서 한 번 더 걸러 냅니다.
     *
     * 대개는 맞춘 판과 견주는 것으로 충분하지만, 저장은 들어갔는데 응답이
     * 끊긴 경우에는 판이 한 발 늦습니다. 그 기록을 지우면 판은 그것을
     * 모르니 "상대가 넣은 것" 으로 읽어 되살립니다. 창이 그 사이 닫혀도
     * 남도록 사본과 함께 저장합니다.
     *
     * 서버가 그 삭제를 받은 것을 확인하면 비웁니다. 계속 들고 있으면 나중에
     * 백업에서 되돌린 기록까지 다시 지웁니다.
     */
    removed: new Set(),

    /**
     * 보냈는데 들어갔는지 모르는 저장 {mark, doc} — 응답이 끊긴 것들입니다.
     *
     * 들어갔는데 응답을 못 받으면 맞춘 판이 한 발 늦습니다. 그 사이 다른
     * 기기가 그 저장으로 들어간 기록을 지우면, 판은 그 기록을 모르니
     * "이 기기가 넣은 것" 으로 읽어 되살립니다. 기준값도 다른 기기가 고친
     * 것을 되돌립니다. 그래서 보내기 전에 적어 두었다가, 나중에 받은 파일에
     * 그 표식(mark)이 있으면 그때 보낸 문서를 판 대신 견줍니다.
     *
     * 응답 전에 창이 죽어도 남도록 사본과 함께 저장합니다. 서버가 받은 것을
     * 확인하거나, 그 저장 뒤의 파일과 다시 맞추면 지웁니다.
     */
    pending: [],

    /** 이 창이 마지막으로 남긴 브라우저 사본. 맞춘 판과 짝지어 다시 쓸 때 씁니다. */
    _local: null,

    /**
     * 이 창이 마지막으로 쓰거나 읽은 브라우저 사본, 글자 그대로.
     *
     * 사본을 쓰려는데 지금 사본이 이것과 다르면 그 사이 같은 브라우저의
     * 다른 탭이 쓴 것입니다. 그 탭과 이 창이 마지막으로 같은 것을 본
     * 지점이라, 합칠 때 견주는 판이 됩니다(_absorb).
     */
    _seen: null,

    /** 다른 탭이 남긴 것을 합쳤을 때 화면에 올립니다. 스토어가 시작할 때 연결합니다. */
    onForeign: () => {},

    /**
     * save 가 불린 횟수. 저장이 끝났을 때 그 사이 새 입력이 있었는지 봅니다 —
     * 있었으면 아직 "저장 안 됨" 입니다. 그것을 "저장됨" 으로 두면 창이 다시
     * 보일 때 따라잡기가 그 입력을 덮어씁니다.
     */
    _edits: 0,

    _timer: null,

    /** 서버로 보내고 있는 저장. 한 창은 한 번에 하나만 보냅니다(_flush). */
    _sending: null,

    /** 보내는 사이 또 저장할 것이 생겼는지 */
    _again: false,

    get serverSave() {
        return ServerStore.available;
    },
    get fileLabel() {
        return FileStore.label;
    },

    /* ---------- 시작 시 불러오기 ----------
       연결해 둔 파일이 있으면 그쪽이 사용자가 명시적으로 고른 곳이므로 우선합니다.
       없으면 같은 폴더의 JSON 과 브라우저 사본을 합칩니다(adopt) — 어느 한쪽을
       고르면 다른 쪽에만 있던 기록이 사라집니다. */
    async init() {
        const perm = await FileStore.restore();
        if (perm === "granted") {
            try {
                const data = await FileStore.read();
                if (data) {
                    this.mode = "file";
                    this.source = "file";
                    this._recall(LocalStore.readPair());
                    return this._fromFile(data);
                }
            } catch {
                this.lastError = "파일을 읽지 못해 연결을 풀었습니다.";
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

        /* 사본과 맞춘 판은 서버에 묻기 전에 한 번에 읽습니다. 따로 읽으면 그
           사이 다른 탭이 사본을 바꿔 짝이 어긋납니다. 받은 뒤에 읽어도
           어긋납니다 — 받는 사이 다른 탭이 저장하면 맞춘 판이 받은 파일보다
           새것이 되어, 그 사이 들어간 기록을 "서버에서 지운 것" 으로 읽습니다.
           그 사이 다른 탭이 사본에 남긴 것은 사본을 쓸 때 합칩니다(_absorb). */
        const pair = LocalStore.readPair();
        this._recall(pair);
        const localRaw = pair.copy;

        /* 더 새 형식이면 후보에서 빼고, 파일이 그렇다면 저장 자체를 막습니다. */
        const folderRaw = await ServerStore.read();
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
     * 둘 다 있으면 서버와 마지막으로 맞춘 판과 견주어 합칩니다. 이 기기에서
     * 넣은 것은 살리고, 다른 기기에서 지운 것은 되살리지 않습니다. 둘 다
     * 바꾼 기준값은 최근에 저장된 쪽을 따릅니다. 합친 결과가 파일과 다르면
     * 곧바로 파일에도 반영합니다 — 안 그러면 브라우저에만 있던 기록이 계속
     * 파일 밖에 남습니다.
     */
    /** 사본과 함께 남겨 둔 "서버와 맞춘 기억" 을 되살립니다. */
    _recall({ text, synced, removed, pending }) {
        this._seen = text;
        this.synced = synced;
        this.removed = new Set(removed);
        this.pending = pending;
    },

    /**
     * 사용자가 고른 파일로 통째 바꿀 때 — 서버와 맞춘 기억을 버립니다.
     * 불러온 것을 그대로 따르고, 다른 기기와는 합집합으로 합칩니다.
     */
    forget() {
        this.synced = null;
        this.removed.clear();
        this.pending = [];
    },

    /**
     * 이 기기에서 지운 기록을 적어 둡니다(removed). 파일 연결로 쓸 때는
     * 합치지 않으니 적지 않습니다 — 적으면 비울 때가 없어 끝없이 쌓입니다.
     */
    noteRemoved(ids) {
        if (this.mode === "file") return;
        for (const id of ids) this.removed.add(id);
    },

    adopt(folder, local) {
        const hasFolder = !!folder?.months;
        const hasLocal = !!local?.months;

        if (!hasFolder && !hasLocal) {
            this.source = "none";
            /* 파일이 깨진 때도 손대지 않습니다 — 브라우저 사본이 복구
               재료로 남아 있을 수 있는데, 빈 것으로 덮으면 그마저 잃습니다. */
            if (this.tooNew || this.brokenFile) return null;
            const kept = this._remember(emptyDoc(), null);
            return Object.keys(kept.months).length ? kept : null;
        }
        /* 서버에 닿지 않았거나 파일이 없습니다. 맞춘 판은 그대로 둡니다 —
           서버와 다시 맞춰 본 것이 아닙니다. */
        if (!hasFolder) {
            this.source = "local";
            /* 쓸 파일에 손대면 안 되는 창은 화면만 띄우고 사본도 쓰지 않습니다.
               서버에 묻기 전에 읽은 사본이라, 그 사이 다른 탭이 남긴 것을 덮어씁니다. */
            if (this.tooNew || this.brokenFile) {
                this._local = local;
                return local;
            }
            return this._remember(local);
        }
        if (!hasLocal) {
            this.source = "folder";
            return this._remember(folder, folder);
        }

        const base = this.baseFor(folder);
        const localNewer =
            new Date(local.savedAt || 0) > new Date(folder.savedAt || 0);
        const merged = dropRecords(
            localNewer
                ? mergeDocs(local, folder, base)
                : mergeDocs(folder, local, base),
            this.removed,
        );
        merged.savedAt = localNewer ? local.savedAt : folder.savedAt;

        const changed =
            JSON.stringify(merged.months) !== JSON.stringify(folder.months);
        this.source = changed ? "merged" : "folder";
        if (!changed) this.removed.clear(); // 서버에 이미 반영돼 있습니다
        const kept = this._remember(merged, folder); // 서버에는 아직 folder 가 있습니다
        if (changed) this.save(kept); // 브라우저에만 있던 기록을 파일로
        return kept;
    },

    /**
     * 브라우저 사본을 남깁니다. 서버와 새로 맞췄으면 그 판도 함께 바꿉니다.
     *
     * 사본과 맞춘 판은 언제나 같이 씁니다(LocalStore.write 참고). 판만 앞서
     * 나가면 판에 있고 사본에 없는 기록을 "이 기기에서 지운 것" 으로 읽어,
     * 남이 넣은 기록을 지웁니다. 판은 복사해 둡니다 — 화면에 올린 문서를
     * 그대로 들고 있으면 사용자가 고칠 때 판까지 함께 바뀝니다.
     *
     * 그 사이 같은 브라우저의 다른 탭이 사본을 바꿨으면 먼저 합칩니다
     * (_absorb). 실제로 남긴 문서를 돌려줍니다 — 화면에 올릴 것은 그것입니다.
     */
    _remember(local, synced = this.synced) {
        if (synced !== this.synced) {
            this.synced = synced ? copyOf(synced) : null;
            /* 새 판은 그 전에 보낸 저장이 다 끝난 뒤의 서버 모습입니다(한
               창은 한 번에 하나만 보냅니다). 들어간 것은 그 안에 있고,
               나머지는 판이 바뀌어 이제 들어갈 수 없습니다. 남겨 두면 자리만
               차지해, 정말 들어간 저장을 밀어냅니다. */
            this.pending = [];
        }
        const kept = this._absorb(local);
        this._local = kept;
        const text = LocalStore.write(kept, {
            synced: this.synced,
            removed: [...this.removed],
            pending: this.pending,
        });
        if (text != null) this._seen = text;
        return kept;
    },

    /**
     * 같은 브라우저의 다른 탭이 그 사이 사본을 바꿨으면, 그것을 이 창의
     * 문서에 합쳐 돌려줍니다. 바뀐 것이 없으면 받은 그대로 돌려줍니다.
     *
     * 탭들은 사본 하나를 나눠 씁니다. 그냥 덮어쓰면 서버에 가기 전인 그
     * 탭의 변경이 사본에서 사라지고, 그 탭이 그 뒤 닫히거나 버려지면
     * 어디에도 남지 않습니다. 그래서 이 창이 마지막으로 보았던 사본(_seen)과
     * 견주어 합칩니다. 서버와 합칠 때와 같은 규칙입니다(mergeDocs) — 그 탭이
     * 넣은 것은 남고, 지운 것은 되살아나지 않습니다. 탭마다 쓰기 전에 이렇게
     * 합치므로 사본에는 모든 탭의 변경이 쌓입니다.
     *
     * 그 탭이 서버가 받았는지 모르는 삭제(removed)도 넘겨받습니다. 합친 것은 이 창에서 새로 입력한 것과 같아서, 화면에 올리고
     * 서버에도 보냅니다 — 그 탭이 서버에 닿기 전에 닫혀도 이 창을 타고 갑니다.
     */
    _absorb(local) {
        /* 파일 연결로 쓸 때는 합치지 않습니다 — 그 파일이 곧 원본입니다(noteRemoved 참고) */
        if (this.mode === "file" || this.tooNew || this.brokenFile)
            return local;
        const cur = LocalStore.readPair();
        if (cur.text == null || cur.text === this._seen) return local;
        /* 더 새 앱의 탭이 쓴 사본은 합치지 않습니다 — 모르는 필드를 지웁니다.
           시작할 때 그런 사본을 건너뛰는 것과 같습니다(init). */
        if (!cur.copy?.months || migrate(cur.copy).tooNew) return local;

        /* 그 탭의 "들어갔는지 모르는 저장"(pending)은 넘겨받지 않습니다. 그
           문서는 그 탭이 보낸 것이라 이 창과 견줄 판으로 맞지 않고, 함께 들면
           목록이 늘 넘쳐 이 창의 것이 엉뚱한 문서에 접혀 들어갑니다. */
        /* 그 탭의 삭제는 넘겨받되, 그 탭이 되살린 것(불러오기 · 백업)은 이 창의
           삭제 목록에서도 뺍니다. 안 빼면 되살린 기록을 이 창이 다시 지웁니다. */
        const base = parseOrNull(this._seen);
        const inBase = idsOf(base);
        const theirs = idsOf(cur.copy);
        for (const id of cur.removed) if (!theirs.has(id)) this.removed.add(id);
        for (const id of theirs) if (!inBase.has(id)) this.removed.delete(id);

        /* 그 탭이 서버와 더 나중에 맞췄으면 그 판을 넘겨받습니다. 합친 사본에는
           그 탭이 서버에서 받아 온 것이 들어 있는데, 이 창의 묵은 판과 짝지어
           남기면 다음에 열 때 그 사이 다른 기기가 지운 것을 "이 브라우저가
           넣은 것" 으로 읽어 되살립니다. 그 판은 합친 사본의 조상이라 견줄
           판으로 맞습니다. 판이 바뀌었으니 들어갔는지 모르는 저장도 비웁니다
           — 이 창이 보낸 것이 들어갔다면 그 판 안에 있습니다. 보내는 중에는
           넘겨받지 않습니다. 늦게 온 409 의 파일이 그 판보다 앞설 수 있습니다. */
        if (!this._sending && newerThan(cur.synced, this.synced)) {
            this.synced = copyOf(cur.synced);
            this.pending = [];
        }

        const merged = dropRecords(
            mergeDocs(local, cur.copy, base),
            this.removed,
        );
        if (shapeOf(merged) === shapeOf(local)) return local;

        const kept = { ...local, months: merged.months };
        this._edits++;
        this.dirty = true;
        this.onForeign(kept);
        clearTimeout(this._timer);
        this._timer = setTimeout(
            () => this._flush(this._local),
            CONFIG.saveDebounceMs,
        );
        return kept;
    },

    /**
     * 같은 브라우저의 다른 탭이 사본에 남긴 것을 지금 합칩니다. 창이 다시
     * 보일 때 부릅니다 — 그 탭이 서버에 닿기 전에 닫혔으면, 이 창이 무언가를
     * 저장할 때까지 그 변경이 서버로 가지 않고 화면에도 보이지 않습니다.
     */
    catchUp() {
        if (this.mode === "file" || this.tooNew || this.brokenFile) return;
        if (!this._local) return;
        if (LocalStore.readPair().text === this._seen) return;
        this._remember(this._local);
    },

    /**
     * 서버 문서와 합칠 때 견줄 판. 그 파일과 맞춘 판이어야 쓸모가 있습니다.
     *
     * 응답을 못 받은 저장이 그 파일에 들어가 있으면 그때 보낸 문서가 맞춘
     * 판보다 가깝습니다(pending).
     *
     * 파일이 사라졌다가 다른 기기의 묵은 사본으로 다시 만들어졌으면 계보가
     * 다릅니다(backends.js 의 lineage). 그때 맞춘 판과 견주면 그 사본에 없던
     * 기록을 모두 "서버에서 지운 것" 으로 읽으니, 판 없이 합집합으로 합칩니다.
     * 파일이 없어서 받은 409 (doc 이 null)도 견줄 것이 없습니다.
     */
    baseFor(serverDoc) {
        if (!serverDoc?.months) return null;
        const marks = Array.isArray(serverDoc.writes) ? serverDoc.writes : [];
        const landed = this.pending.filter((p) =>
            marksOf(p).some((m) => marks.includes(m)),
        );
        if (landed.length) return landed.at(-1).doc;
        if (!this.synced) return null;
        return this.synced.lineage === serverDoc.lineage ? this.synced : null;
    },

    /** 서버가 들고 있는 판이 내가 아는 것과 다른지 — 다른 창이 저장했다는 뜻입니다. */
    async serverChanged() {
        if (!ServerStore.available) return false;
        /* 판을 모르면 — 시작할 때 파일을 못 읽은 창 — 다시 읽어 봐야 압니다 */
        if (!ServerStore.version) return true;
        const now = await ServerStore.peekVersion();
        return now != null && now !== ServerStore.version;
    },

    /** 현재 쓰고 있는 백엔드에서 다시 읽어옵니다. 권한을 새로 받은 직후 등. */
    async reload() {
        try {
            if (FileStore.handle) {
                const data = await FileStore.read().catch((e) => {
                    this.needsPermission = false; // 연결이 풀렸으니 다시 물을 것도 없습니다
                    this.lastError = "파일을 읽지 못해 연결을 풀었습니다.";
                    throw e;
                });
                this._becomeFile(); // 권한을 다시 받은 뒤라면 여기서야 파일 모드입니다
                return this._fromFile(data);
            }
            if (ServerStore.available) {
                const before = ServerStore.version;
                const fresh = await ServerStore.read();
                /* 받는 사이 이 창에서 입력했으면 받은 것을 버립니다. 올리면 그
                   입력이 화면에서 사라지고, 기다리던 저장이 새 판을 달고 나가
                   받은 내용을 409 없이 덮어씁니다. 판을 되돌려 두면 그 저장이
                   409 를 받아 제대로 합칩니다. */
                if (this.dirty) {
                    ServerStore.version = before;
                    return null;
                }
                if (!fresh) return null;
                if (migrate(fresh).tooNew) {
                    this.tooNew = true; // 화면은 스토어가 읽기 전용으로 바꿉니다
                    return fresh;
                }
                /* 이 창이 서버와 맞춰 본 적이 없으면 — 시작할 때 못 읽었거나
                   파일이 없었으면 — 화면은 브라우저 사본입니다. 받은 것으로
                   갈아 끼우면 사본에만 있던 입력과 삭제를 잃으니 합칩니다.
                   파일이 사라졌다가 다른 기기의 묵은 사본으로 다시 만들어진
                   때(견줄 판이 없을 때)도 같습니다 — 그 사본에 없던 이 창의
                   기록이 마지막 사본에서까지 사라집니다. */
                if (
                    before == null ||
                    before === NO_FILE ||
                    !this.baseFor(fresh)
                ) {
                    return this.adopt(fresh, this._local);
                }
                /* 받은 것이 곧 서버의 지금 모습입니다. 사본도 함께 따라잡아야
                   짝이 맞습니다 — 판만 앞서면 다음에 열 때 사본에 없는 기록을
                   지운 것으로 읽습니다. */
                return this._remember(fresh, fresh);
            }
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
        this._remember(data); // 어떤 경우에도 사본은 남깁니다
        this.dirty = true;
        this._edits++;

        /* 값을 연달아 고칠 때 매번 파일을 쓰지 않도록 잠깐 묶습니다.
           탭이 가려지면 App.vue 가 flushNow 로 이 대기를 끊습니다. */
        /* 나갈 때는 그때 남긴 사본을 보냅니다. 그 사이 다른 탭이 남긴 것을
           합쳤으면(_absorb) 그것까지 들어 있습니다. */
        clearTimeout(this._timer);
        this._timer = setTimeout(
            () => this._flush(this._local),
            CONFIG.saveDebounceMs,
        );
    },

    async _flush(data) {
        /* save 가 막는 두 경우입니다. 그 전에 걸어 둔 대기나 탭을 가릴 때의
           flushNow 로 여기 바로 들어와도 쓰지 않습니다. */
        if (this.tooNew || this.brokenFile) return;
        if (FileStore.handle) {
            await this._attempt(
                () => FileStore.write(data),
                "파일에 저장됨",
                "파일에 저장하지 못했습니다. 파일이 이동·삭제되었는지 확인하세요.",
            );
        } else if (ServerStore.available) {
            /* 한 창은 서버에 한 번에 하나만 보냅니다. 둘이 겹쳐 나가면 늦게
               도착한 409 가 그보다 새 판과 견줘 합쳐져, 다른 기기가 넣은
               것을 지우고 지운 것을 되살립니다. 보내는 사이 생긴 변경은
               끝난 뒤 가장 최근 사본으로 한 번 더 보냅니다. */
            if (this._sending) {
                this._again = true;
                return this._sending;
            }
            this._sending = this._flushToServer(data);
            try {
                await this._sending;
            } finally {
                this._sending = null;
            }
            if (this._again) {
                this._again = false;
                if (this.dirty && this._local) await this._flush(this._local);
            }
        } else {
            if (this.source === "none") this.source = "local";
            this.notify("브라우저에만 저장됨", false);
        }
    },

    async _flushToServer(data) {
        /* 보낸 그대로를 떠 둡니다. 맞춘 판은 서버에 간 것이어야 해서,
           응답을 기다리는 사이 바뀐 것이 끼어들면 안 됩니다. */
        const sent = copyOf(data);
        const edits = this._edits;
        await this._attempt(
            async () => {
                await this._send(sent);
                /* 그 사이 새 입력이 없었으면 이 창의 삭제는 모두 서버에 갔습니다 */
                if (this._edits === edits) this.removed.clear();
                this._remember(this._local ?? sent, sent); // 이제 서버에 있는 것
            },
            `${CONFIG.fileName} 저장됨`,
            "서버에 저장하지 못했습니다. 서버가 꺼졌는지 확인하세요.",
        );
    },

    async _attempt(write, okMsg, failMsg) {
        const edits = this._edits;
        try {
            await write();
            this.lastError = "";
            this.dirty = this._edits !== edits; // 기다리는 사이 새 입력이 있었으면 아직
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
     *
     * 다시 보내는 사이 또 부딪치면 곧바로 몇 번 더 합칩니다. 가려진 탭은
     * 다시 시도할 계기가 없어서, 여기서 멈추면 그 입력은 그 탭 메모리에만
     * 남습니다 — 같은 브라우저의 다른 탭이 사본을 덮어쓰고, iOS 가 그 탭을
     * 버리면 사라집니다. 그래도 어긋나면 브라우저 사본을 남기고 알립니다.
     */
    async _resolveConflict(conflict, okMsg, failMsg, tries = 1) {
        ServerStore.learn(conflict.version, conflict.doc);
        const merged = await this.onConflict(conflict.doc);
        if (!merged) {
            /* 그 사이 더 새 앱이 파일을 썼으면 스토어가 tooNew 를 세웁니다.
               걸어 둔 대기도 거둡니다 — 나가면 그 파일을 덮어씁니다. */
            clearTimeout(this._timer);
            this.lastError = this.tooNew ? TOO_NEW_MESSAGE : conflict.message;
            this.notify(this.lastError, true);
            return;
        }

        /* 서버에는 지금 상대 문서가 있습니다. 파일이 없어서 받은 409 면
           doc 이 null 이라 판도 비웁니다 — 견줄 것이 없습니다. 같은 브라우저의
           다른 탭이 남긴 것도 이때 합쳐져 함께 나갑니다. */
        const kept = this._remember(merged, conflict.doc);

        /* 기다리던 저장이 있다면 합치기 전에 찍은 사본입니다. 그대로 나가면
           방금 합친 것을 덮어써, 상대가 지운 것은 살리고 넣은 것은 지웁니다.
           합친 것에 그 변경이 이미 들어 있으니 버립니다. */
        clearTimeout(this._timer);
        const edits = this._edits;
        const sent = copyOf(kept);
        try {
            await this._send(sent);
            if (this._edits === edits) this.removed.clear();
            this._remember(this._local, sent);
            /* 받은 뒤 사본을 남기면서 다른 탭의 것을 합쳤을 수도 있습니다 */
            const settled = this._edits === edits;
            this.lastError = "";
            this.dirty = !settled;
            this.notify("다른 창의 기록과 합쳐 저장했습니다", false);
        } catch (e) {
            if (!(e instanceof ConflictError)) {
                this.lastError = failMsg;
            } else if (tries < CONFLICT_TRIES) {
                return this._resolveConflict(e, okMsg, failMsg, tries + 1);
            } else {
                this.lastError =
                    "다른 창과 동시에 저장되어 반영하지 못했습니다. 새로고침해 주세요.";
            }
            this.notify(this.lastError, true);
        }
    },

    /**
     * 서버에 보냅니다. 들어갔는데 응답이 끊길 때를 대비해 보내기 전에
     * pending 에 적어 둡니다 — 요청 중에 창이 죽으면 그 뒤에 적을 틈이
     * 없습니다. 실패하면 들어갔는지 모르니 그대로 둡니다. 들어갔거나
     * 409 를 받으면 부르는 쪽이 곧 서버와 다시 맞추고(_remember), 그때
     * 비워집니다.
     */
    async _send(sent) {
        const mark = uid();
        this.pending = keepFew([...this.pending, { mark, doc: copyOf(sent) }]);
        this._remember(this._local ?? sent);
        await ServerStore.write(sent, mark);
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
        const before = FileStore.handle; // 못 읽으면 쓰던 파일로 돌아갑니다
        try {
            const handle = await FileStore.pick();
            if (!handle) {
                alert("쓰기 권한이 없어 자동 저장을 할 수 없습니다.");
                return null;
            }
        } catch {
            return null; // 고르다 그만둠
        }
        try {
            const data = await FileStore.read(); // 읽은 뒤에야 파일 모드로
            this._becomeFile();
            return this._fromFile(data);
        } catch {
            if (before) await FileStore.attach(before).catch(() => {});
            alert("이 파일은 JSON 으로 읽을 수 없어 연결하지 않았습니다.");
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
            this._fromFile(data);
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
            return await FileStore.regrant(); // 파일 모드는 읽은 뒤에(reload)
        } catch {
            return false;
        }
    },

    /**
     * 파일에서 불러온 것을 이 창이 들고 있는 문서로 삼습니다. 화면에 파일을
     * 올리면서 이것을 그대로 두면, 묵은 문서가 나중에 저장되어 고른 파일을
     * 덮어씁니다.
     */
    _fromFile(data) {
        if (data) this._local = copyOf(data);
        return data;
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
        this._remember(data);
    },
};
