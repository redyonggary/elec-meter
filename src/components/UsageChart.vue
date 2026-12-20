<script setup>
/**
 * 사용량 추이 그래프 — SVG 를 템플릿으로 직접 그립니다.
 *
 * 표의 숫자만으로는 "이대로 가면 누진 단계를 넘는가" 가 보이지 않습니다.
 * 누적 사용량 선 위에 예상 진행과 누진 한도선을 겹쳐 두면,
 * 두 선이 만나는지 여부만으로 판단이 끝납니다.
 *
 * 차트 라이브러리를 쓰지 않습니다. 그려야 할 것이 선 몇 개뿐이라
 * 의존성을 늘릴 이유가 없고, 색도 CSS 변수를 그대로 물려받습니다.
 */
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { fmt, HOUR_MS } from "../util.js";
import { Bill, Season } from "../calc.js";

const props = defineProps({ view: { type: Object, required: true } });

/* viewBox 좌표라서 실제 표시 크기는 CSS 가 정합니다 — 숫자를 픽셀로 읽지 마세요 */
const W = 720;
const GRID_LINES = 4;

/**
 * 폰처럼 좁은 화면인가.
 *
 * viewBox 비율을 그대로 두면 폭이 좁아진 만큼 높이도 함께 줄어듭니다.
 * 폰에서 높이가 110px 남짓이 되어 선이 겹쳐 보이고, 축 글자는 절반으로
 * 줄어 읽을 수 없었습니다. 좁을 때는 세로를 더 주고 글자도 키웁니다.
 *
 * 글자 크기는 CSS 가 정하되 기준은 여기 하나입니다 — 자바스크립트와
 * 미디어쿼리에 각각 폭을 적어 두면 언젠가 서로 어긋납니다.
 */
const NARROW_AT = 640;
const narrow = ref(false);
const syncWidth = () => {
    narrow.value = window.innerWidth < NARROW_AT;
};
onMounted(() => {
    syncWidth();
    window.addEventListener("resize", syncWidth);
});
onBeforeUnmount(() => window.removeEventListener("resize", syncWidth));

/* 글자가 커지는 만큼 축이 앉을 자리도 넓혀 줍니다 */
const H = computed(() => (narrow.value ? 420 : 240));
const PAD = computed(() =>
    narrow.value
        ? { l: 70, r: 22, t: 20, b: 42 }
        : { l: 46, r: 14, t: 12, b: 26 },
);
const PLOT_W = computed(() => W - PAD.value.l - PAD.value.r);
const PLOT_H = computed(() => H.value - PAD.value.t - PAD.value.b);

const chart = computed(() => {
    const { base, readings, period, segments, now, bill, out, ready } =
        props.view;
    if (!ready) return null;

    const rate = out ? out.rate : null;
    /* 한도는 실제선과 같은 자("기준값부터 쓴 양")로 옵니다. 최고 단계이거나
       마감이 코앞이라 넘을 수 없을 때는 비어 있어 선을 긋지 않습니다.
       0 일 수는 있으므로(지금 멈춰도 넘는 상태) 참·거짓이 아니라 null 로 봅니다. */
    const limit = out ? out.limit : null;
    const step = Bill.nextStep(bill);

    const t0 = period.start.getTime();
    const t1 = period.end.getTime();

    /* 실제 기록 — 기간 시작점(사용량 0)에서 출발합니다 */
    const pts = [
        [t0, 0],
        ...readings.map((r) => [new Date(r.t).getTime(), r.v - base]),
    ];
    const last = pts[pts.length - 1];

    /* 이 속도로 계속 갔을 때의 마감 예상 */
    const planEnd =
        rate != null ? [t1, last[1] + (rate * (t1 - last[0])) / HOUR_MS] : null;

    /* 예상선까지 담을 수 있게 세로 범위를 잡습니다. 실제 기록에만 맞추면
       "이대로 가면 어디까지 가는가" 가 화면 밖으로 나가 버립니다. */
    const yMax =
        Math.max(last[1], planEnd ? planEnd[1] : 0, limit || 0) * 1.12 || 1;

    /* 시각·사용량 → 화면 좌표 */
    const pad = PAD.value;
    const plotW = PLOT_W.value;
    const plotH = PLOT_H.value;
    const x = (ms) => pad.l + ((ms - t0) / (t1 - t0)) * plotW;
    const y = (kwh) => pad.t + plotH - (Math.min(kwh, yMax) / yMax) * plotH;
    const path = (ps) =>
        ps
            .map(
                (p, i) =>
                    `${i ? "L" : "M"}${x(p[0]).toFixed(1)} ${y(p[1]).toFixed(1)}`,
            )
            .join(" ");

    return {
        grid: Array.from({ length: GRID_LINES + 1 }, (_, i) => {
            const v = (yMax * i) / GRID_LINES;
            return { y: y(v), label: Math.round(v) };
        }),
        /* 구간마다 이름을 답니다. 예전에는 경계선이 있는 구간에만 달아서
           왼쪽 절반이 무슨 계절인지 알 수 없었습니다. */
        seasons: segments.map((s, i) => ({
            x: x(s.from),
            divider: i > 0,
            label: Season.label(s.summer),
        })),
        /* 라벨은 그 단계로 마칠 수 있는 가장 큰 청구 kWh 입니다. 선의 높이는
           넘기 직전(200.99…)이라 반올림하면 "201 kWh" 가 되는데, 201 kWh 는
           이미 다음 단계입니다. 꼬리말의 상한(200)과도 어긋났습니다.
           계절이 걸친 달은 먼저 오르는 구간을 적습니다 — 9월분은 대표(하계)가
           아니라 일반 구간이 먼저 넘습니다. */
        limit:
            limit != null && step
                ? {
                      y: y(limit),
                      label:
                          (bill.mixed
                              ? `${Season.label(step.summer)} 구간 `
                              : "") +
                          `${step.stage + 1}단계 상한 ${Math.floor(limit)} kWh`,
                  }
                : null,
        nowX: now >= period.start && now <= period.end ? x(now) : null,
        actual: path(pts),
        plan: planEnd ? path([last, planEnd]) : null,
        dots: pts.slice(1).map((p) => ({
            x: x(p[0]),
            y: y(p[1]),
            /* 점만 찍어 두면 어느 점이 언제인지 알 수 없습니다. 값을 함께
               달아 두면 가리켰을 때 브라우저가 그대로 띄워 줍니다. */
            label: `${fmt.dateTime(new Date(p[0]))} · ${fmt.kwh(p[1])} kWh`,
        })),
        startLabel: fmt.date(new Date(t0)),
        endLabel: fmt.date(new Date(t1 - 1)),
        note: planEnd
            ? `실선 실제 · 점선 예상 (${fmt.kwh(rate * 24)} kWh/일)`
            : "실선 실제",
        left: pad.l,
        right: W - pad.r,
        top: pad.t,
        bottom: pad.t + plotH,
        axisY: H.value - 8,
    };
});
</script>

<template>
    <section v-if="chart" class="card">
        <h2>
            사용량 추이 <em>{{ chart.note }}</em>
        </h2>
        <div class="chart">
            <svg
                :viewBox="`0 0 ${W} ${H}`"
                :class="{ narrow }"
                role="img"
                aria-label="검침 기간 누적 사용량 추이"
            >
                <!-- 가로 눈금과 kWh 눈금값 -->
                <template v-for="(g, i) in chart.grid" :key="`g${i}`">
                    <line
                        class="grid"
                        :x1="chart.left"
                        :y1="g.y"
                        :x2="chart.right"
                        :y2="g.y"
                    />
                    <text
                        class="axis"
                        :x="chart.left - 6"
                        :y="g.y + 3"
                        text-anchor="end"
                    >
                        {{ g.label }}
                    </text>
                </template>

                <!-- 계절이 바뀌는 지점 -->
                <template v-for="(s, i) in chart.seasons" :key="`s${i}`">
                    <line
                        v-if="s.divider"
                        class="season"
                        :x1="s.x"
                        :y1="chart.top"
                        :x2="s.x"
                        :y2="chart.bottom"
                    />
                    <text class="axis" :x="s.x + 4" :y="chart.top + 10">
                        {{ s.label }}
                    </text>
                </template>

                <!-- 누진 한도선 — 이 위로 올라가면 다음 단계입니다 -->
                <template v-if="chart.limit">
                    <line
                        class="limit"
                        :x1="chart.left"
                        :y1="chart.limit.y"
                        :x2="chart.right"
                        :y2="chart.limit.y"
                    />
                    <text
                        class="limit-tx"
                        :x="chart.right"
                        :y="chart.limit.y - 4"
                        text-anchor="end"
                    >
                        {{ chart.limit.label }}
                    </text>
                </template>

                <line
                    v-if="chart.nowX != null"
                    class="nowline"
                    :x1="chart.nowX"
                    :y1="chart.top"
                    :x2="chart.nowX"
                    :y2="chart.bottom"
                />

                <!-- 예상 → 실제 순서로 그려야 실제 선이 위에 옵니다 -->
                <path v-if="chart.plan" class="plan" :d="chart.plan" />
                <path class="actual" :d="chart.actual" />
                <circle
                    v-for="(d, i) in chart.dots"
                    :key="`d${i}`"
                    class="dot"
                    :cx="d.x"
                    :cy="d.y"
                    r="2.5"
                >
                    <title>{{ d.label }}</title>
                </circle>

                <!-- 가로축 — 기간의 처음과 끝 -->
                <text class="axis" :x="chart.left" :y="chart.axisY">
                    {{ chart.startLabel }}
                </text>
                <text
                    class="axis"
                    :x="chart.right"
                    :y="chart.axisY"
                    text-anchor="end"
                >
                    {{ chart.endLabel }}
                </text>
            </svg>
        </div>
    </section>
</template>
