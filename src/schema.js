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
 *      기록마다 고유 id 가 있으니 id 기준으로 합칠 수 있습니다.
 */

/** 현재 자료 구조 버전. 형태를 바꿀 때만 올립니다. */
export const DATA_VERSION = 1;

export const emptyDoc = () => ({ version: DATA_VERSION, months: {} });

/** 더 새 앱이 만든 파일을 만났을 때 알리는 말. 저장하는 곳마다 같은 말을 씁니다. */
export const TOO_NEW_MESSAGE =
    "더 새 버전의 앱이 만든 파일입니다. 덮어쓰지 않습니다.";

/**
 * 기준값도 기록도 없는 달. 저장할 때 걷어 내고(meter.js 의 prune) 합칠 때도
 * 남기지 않습니다(mergeDocs). 두 곳이 같은 판정을 써야 한쪽만 빈 달을 남기는
 * 일이 없습니다 — 예전에는 같은 식이 두 파일에 따로 적혀 있었습니다.
 */
export const isBlank = (m) => m.base == null && (!m.rec || m.rec.length === 0);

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
 * 내 문서와 상대 문서를 합칩니다.
 *
 * synced 는 둘이 갈라지기 전 마지막으로 같았던 문서 — 서버와 마지막으로
 * 맞춘 판입니다. 그것과 견주면 양쪽에서 무엇을 했는지 알 수 있습니다.
 *
 *   그 판에 있던 기록이 한쪽에서 빠졌다  → 그쪽에서 지운 것 → 뺍니다
 *   그 판에 없던 기록이 한쪽에 생겼다    → 그쪽에서 넣은 것 → 남깁니다
 *
 * 그래서 양쪽에서 넣은 것은 모두 남고, 어느 쪽에서 지운 것도 되살아나지
 * 않습니다. 예전에는 지운 것을 그 창의 메모리에만 들고 있어서, 다른 기기에
 * 남은 묵은 사본과 합치면 지운 기록이 돌아왔습니다.
 *
 * 견주는 것은 달마다입니다. 기록이 다른 달로 옮겨졌으면(손으로 고친 파일)
 * 옛 달에서는 빠진 것, 새 달에서는 생긴 것으로 읽혀 새 달에만 남습니다.
 *
 * 그 판을 모르면(null) 기록은 합집합입니다 — 무엇을 지웠는지 알 길이 없을
 * 때는 잃는 것보다 되살아나는 편이 낫습니다.
 *
 * 기준값도 같은 식입니다. 그 판에서 바꾼 쪽을 따르고, 둘 다 바꿨으면 내
 * 쪽이 이깁니다 — 방금 입력한 값이 사용자의 의도에 가깝기 때문입니다.
 * 그 판을 모르면 아는 쪽을 따릅니다. 비어 있는 것을 "비웠다" 로 읽으면
 * 상대가 적어 둔 값을 지웁니다.
 */
export function mergeDocs(mine, theirs, synced = null) {
    const myMonths = mine?.months ?? {};
    const theirMonths = theirs?.months ?? {};
    const before = synced?.months ?? null;
    const months = {};

    for (const key of new Set([
        ...Object.keys(myMonths),
        ...Object.keys(theirMonths),
    ])) {
        const a = myMonths[key];
        const b = theirMonths[key];
        const inMine = new Set((a?.rec ?? []).map((r) => r.id));
        const inTheirs = new Set((b?.rec ?? []).map((r) => r.id));
        const known = new Set((before?.[key]?.rec ?? []).map((r) => r.id));

        const byId = new Map();
        for (const r of b?.rec ?? []) byId.set(r.id, r);
        for (const r of a?.rec ?? []) byId.set(r.id, r); // 같은 id 면 내 것을 씁니다

        /* 한쪽에만 있는데 그 판에 있던 것 — 다른 쪽이 지운 것입니다 */
        const rec = [...byId.values()]
            .filter(
                (r) =>
                    (inMine.has(r.id) && inTheirs.has(r.id)) ||
                    !known.has(r.id),
            )
            .sort((x, y) => new Date(x.t) - new Date(y.t));

        const myBase = a?.base ?? null;
        const theirBase = b?.base ?? null;
        const base = before
            ? myBase !== (before[key]?.base ?? null)
                ? myBase
                : theirBase
            : (myBase ?? theirBase);

        const merged = { base, rec };
        if (!isBlank(merged)) months[key] = merged;
    }

    return { version: DATA_VERSION, months };
}

/**
 * 문서에서 주어진 id 의 기록을 뺍니다. 비게 된 달은 남기지 않습니다.
 * 이 기기에서 지웠지만 서버가 받았는지 아직 모르는 기록을, 합친 결과에서
 * 한 번 더 걸러 낼 때 씁니다(persist.js 의 removed).
 */
export function dropRecords(doc, ids) {
    if (!ids?.size) return doc;
    for (const [key, m] of Object.entries(doc.months)) {
        m.rec = m.rec.filter((r) => !ids.has(r.id));
        if (isBlank(m)) delete doc.months[key];
    }
    return doc;
}
