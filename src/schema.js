/**
 * 데이터 파일의 형식과 합치기 규칙.
 *
 * Vue 도 브라우저도 모르는 순수 함수라 테스트로 고정해 둘 수 있습니다.
 * 저장 관련해서 조용히 틀어지기 쉬운 두 곳을 여기서 막습니다.
 *
 *   1. 형식 버전 — 파일에 version 을 적어 둡니다. 없으면 나중에 자료 구조를
 *      바꿨을 때 옛 파일인지 알아볼 방법이 없고, 더 새 앱이 만든 파일을
 *      옛 앱이 덮어써 버릴 수도 있습니다.
 *
 *   2. 합치기 — 창을 두 개 열면 각자 문서 전체를 들고 있다가 통째로
 *      덮어씁니다. 그대로 두면 나중에 저장한 쪽이 상대의 기록을 지웁니다.
 *      기록마다 고유 id 가 있으니 합집합으로 합칠 수 있습니다.
 */

/** 현재 자료 구조 버전. 형태를 바꿀 때만 올립니다. */
export const DATA_VERSION = 1;

export const emptyDoc = () => ({ version: DATA_VERSION, months: {} });

/**
 * 기준값도 기록도 없는 달. 저장할 때 걷어 내고(meter.js 의 prune) 합칠 때도
 * 남기지 않습니다(mergeDocs). 두 곳이 같은 판정을 써야 한쪽만 빈 달을 남기는
 * 일이 없습니다 — 예전에는 같은 식이 두 파일에 따로 적혀 있었습니다.
 */
export const isBlank = (m) => m.base == null && (!m.rec || m.rec.length === 0);

/** 삭제 기록을 담는 그릇. 합칠 때 되살아나지 않도록 씁니다. */
export const emptyTombstones = () => ({
    records: new Set(),
    months: new Set(),
});

/**
 * 읽어온 문서를 현재 형식으로 맞춥니다.
 *
 * @returns {{ doc, tooNew }}
 *   tooNew 가 true 면 더 새 앱이 만든 파일입니다. 이 경우 doc 은 null 이고,
 *   덮어쓰지 말아야 합니다 — 모르는 필드를 지워 버리게 됩니다.
 */
export function migrate(raw) {
    if (
        !raw ||
        typeof raw !== "object" ||
        !raw.months ||
        typeof raw.months !== "object"
    ) {
        return { doc: emptyDoc(), tooNew: false };
    }

    /* version 이 없던 시절 파일도 지금과 형태가 같습니다 — 1 로 봅니다. */
    const from = Number.isInteger(raw.version) ? raw.version : 1;
    if (from > DATA_VERSION) return { doc: null, tooNew: true };

    /* 형식이 바뀌면 여기에 단계별 변환을 넣습니다:
       if (from < 2) { ...1 → 2... } */

    return { doc: { ...raw, version: DATA_VERSION }, tooNew: false };
}

/**
 * 내 문서와 서버 문서를 합칩니다.
 *
 * 기록은 id 기준 합집합입니다 — 양쪽에서 하나씩 넣었어도 둘 다 남습니다.
 * 지운 것은 tombstones 로 알려 줘야 합니다. 그러지 않으면 상대 사본에
 * 남아 있던 것이 되살아납니다.
 *
 * 기준값은 내 쪽이 이깁니다. 내가 그 달을 건드렸다면 방금 입력한 값이
 * 서버에 있는 옛 값보다 사용자의 의도에 가깝기 때문입니다.
 */
export function mergeDocs(mine, theirs, tombstones = emptyTombstones()) {
    const gone = tombstones.records ?? new Set();
    const goneMonths = tombstones.months ?? new Set();

    const myMonths = mine?.months ?? {};
    const theirMonths = theirs?.months ?? {};
    const months = {};

    for (const key of new Set([
        ...Object.keys(myMonths),
        ...Object.keys(theirMonths),
    ])) {
        if (goneMonths.has(key) && !(key in myMonths)) continue;

        const a = myMonths[key];
        const b = theirMonths[key];

        const byId = new Map();
        for (const r of b?.rec ?? []) byId.set(r.id, r);
        for (const r of a?.rec ?? []) byId.set(r.id, r); // 같은 id 면 내 것을 씁니다

        const rec = [...byId.values()]
            .filter((r) => !gone.has(r.id))
            .sort((x, y) => new Date(x.t) - new Date(y.t));

        const base = a ? a.base : b.base;
        const merged = { base: base ?? null, rec };
        if (!isBlank(merged)) months[key] = merged;
    }

    return { version: DATA_VERSION, months };
}
