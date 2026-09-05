/**
 * 한 검침월을 화면에 그리는 데 필요한 값 전부를 한곳에서 구합니다.
 *
 * 각 카드가 스토어를 따로 들여다보면 화면의 숫자들이 서로 다른 시점·
 * 다른 근거를 섞어 쓰게 됩니다. 여기서 한 번에 계산해 내려보내면
 * 한 화면 안의 숫자가 어긋날 여지가 구조적으로 없습니다.
 *
 * now 도 인자로 받습니다. 카드마다 new Date() 를 부르면
 * "남은 시간" 과 "경과" 가 미세하게 어긋납니다.
 */
import { computed } from "vue";

import { HOUR_MS } from "../util.js";
import { Period, Season, Usage, Bill, Analyze, Outlook } from "../calc.js";
import { useMeterStore } from "../stores/meter.js";

export function useMonthView(keyRef, nowRef) {
    const store = useMeterStore();

    return computed(() => {
        const key = keyRef.value;
        const now = nowRef.value;

        const month = store.month(key);
        const readings = store.readings(key);
        const period = Period.of(key);
        const segments = Season.split(period.start, period.end);
        const last = readings[readings.length - 1];

        /* 기준값과 기록이 둘 다 있어야 사용량이 정의됩니다 */
        const ready = month.base != null && !!last;

        const used = ready ? last.v - month.base : null;
        const bill = ready
            ? Bill.calc(Usage.segments(month.base, readings, period))
            : null;
        const elapsedH = last ? (new Date(last.t) - period.start) / HOUR_MS : 0;
        const avgPerDay = ready && elapsedH > 0 ? (used / elapsedH) * 24 : null;

        /* 전망은 한 번만 구해 경고·마감 예측·그래프가 나눠 씁니다.
           각자 계산하면 같은 질문에 서로 다른 답을 내놓게 됩니다. */
        const scenarios = ready
            ? Analyze.scenarios(readings, period, used)
            : [];
        const out = ready
            ? Outlook.of(
                  month.base,
                  readings,
                  period,
                  scenarios,
                  used,
                  bill.stage,
                  new Date(last.t),
                  now,
              )
            : null;

        /* 입력칸에 미리 채울 예상 지침을 내는 데 씁니다. 전망과 같은 후보에서
           고르므로 입력칸이 말하는 예상과 아래 카드들의 예상이 갈리지 않습니다.
           마감된 달은 예상할 것이 없으니 비워 둡니다 — 그때 입력칸은
           예전처럼 마지막 지침으로 물러섭니다. */
        const picked = Analyze.pickScenario(scenarios);
        const forecastRate =
            picked && now < period.end && picked[1] > 0 ? picked[1] : null;

        /* 카드가 실제로 보는 것만 내려보냅니다. month 를 통째로 넘기면
           카드마다 필요한 조각을 알아서 꺼내 쓰게 되어, 여기서 한 번에
           계산해 둔 값과 갈라질 길이 생깁니다. */
        return {
            now,
            readings,
            period,
            segments,
            last,
            ready,
            base: month.base,
            used,
            bill,
            avgPerDay,
            out,
            forecastRate,
            periodOpen: now < period.end,
            rows: Analyze.rows(month.base, readings),
            backward: Analyze.backwardCount(month.base, readings),
            history: buildHistory(store, key, now),
        };
    });
}

/**
 * 월별 이력 표와 "지난달 같은 시점 대비" 한 줄.
 *
 * 진행 중인 달을 지난달 총계와 견주면 늘 적게 나와 의미가 없습니다.
 * 그래서 지난달에서 같은 경과 시점의 값을 뽑아 견줍니다.
 */
function buildHistory(store, currentKey, now) {
    const rows = store.monthKeys
        .map((k) => Analyze.summary(k, store.month(k), now))
        .filter(Boolean)
        .map((r) => ({ ...r, current: r.key === currentKey }));

    const current = rows.find((r) => r.current);
    const prevKey = Period.shift(currentKey, -1);
    const prev = rows.find((r) => r.key === prevKey);
    if (!current || current.closed || !prev) return { rows, compare: null };

    const elapsed = Math.min(now, current.period.end) - current.period.start;
    const then = Analyze.usedAt(
        store.month(prevKey).base,
        store.readings(prevKey),
        prev.period,
        prev.period.start.getTime() + elapsed,
    );
    if (then == null || then <= 0) return { rows, compare: null };

    return {
        rows,
        compare: {
            prevKey,
            days: elapsed / 86400000,
            then,
            nowUsed: current.used,
            diffPct: ((current.used - then) / then) * 100,
        },
    };
}
