<script setup>
/** 마감 예측 — 이 속도로 계속 쓰면 어떻게 되는지, 그리고 단계를 지키려면 얼마까지. */
import { computed } from "vue";
import { fmt } from "../util.js";
import { Usage, Bill, Analyze } from "../calc.js";
import StatCard from "./StatCard.vue";

const props = defineProps({ view: { type: Object, required: true } });

const remain = computed(() =>
    Math.max(0, props.view.period.end - props.view.now),
);

/* 끝난 기간은 예측할 것이 없습니다. 같은 숫자를 세 번 늘어놓는 대신 확정된 값을 보여 줍니다. */
const closed = computed(() => remain.value <= 0);

const scenarios = computed(() => {
    const { base, readings, period, used, ready } = props.view;
    if (!ready || closed.value) return [];
    return Analyze.scenarios(readings, period, used).map(([name, kw]) => {
        const b = Bill.calc(Usage.segments(base, readings, period, kw));
        return {
            label: `${name} 기준 (${fmt.kwh(kw * 24)} kWh/일)`,
            value: b.rawTotal.toFixed(0),
            unit: `kWh · ${fmt.won(b.total)}`,
        };
    });
});

const deadline = computed(
    () =>
        `마감까지 ${fmt.duration(remain.value)} 남음 ` +
        `(${props.view.period.end.getMonth() + 1}/${props.view.period.end.getDate() - 1} 24:00 기준)`,
);

/**
 * "지금 단계로 마치려면 하루 얼마까지" — 남은 여유를 행동으로 바꿔 줍니다.
 *
 * 현재 일평균보다 빡빡하면 그 사실도 함께 적습니다. 숫자만 주면
 * 지킬 만한 수치인지 사용자가 다시 견줘 봐야 합니다.
 */
const allowance = computed(() => {
    const { bill, out, avgPerDay } = props.view;
    if (!bill || !out) return null;

    /* 최고 단계에서는 지켜야 할 하루 사용량이 없습니다 — 아껴도 단계가
       내려가지 않습니다. 그래도 아무 말 없이 비워 두지는 않습니다.
       이 카드가 조용해진 이유가 곧 알아야 할 사실이기 때문입니다. */
    if (out.topStage) {
        return {
            hard: true,
            text: `이미 ${bill.stage + 1}단계입니다. 더 오를 단계가 없어 지켜야 할 하루 사용량도 없습니다.`,
        };
    }
    /* 지금 멈춰도 넘는 상태. 앱에서 stage 로 늘 현재 단계를 넘기므로
       실제로는 걸리지 않지만, 걸렸을 때 "하루 0 kWh 이하여야 합니다" 라는
       엉뚱한 문장이 나가지 않도록 남겨 둡니다. */
    if (out.maxRate === 0) {
        return {
            hard: true,
            text: `지금 멈춰도 ${bill.stage + 1}단계를 넘습니다.`,
        };
    }
    /* 남은 일수는 바로 윗줄에서 이미 말했으므로 되풀이하지 않습니다.
       현재 속도를 나란히 붙여야 지킬 만한 수치인지 바로 판단됩니다. */
    const pace =
        avgPerDay != null ? ` — 지금은 ${fmt.kwh(avgPerDay)} kWh/일.` : ".";
    return {
        hard: avgPerDay != null && out.perDayAllowed < avgPerDay,
        text:
            `${bill.stage + 1}단계로 마치려면 남은 기간 ` +
            `하루 ${fmt.kwh(out.perDayAllowed)} kWh 이하여야 합니다${pace}`,
    };
});
</script>

<template>
    <!-- 기준값도 기록도 없으면 예측할 것이 없습니다. 빈 칸을 남겨 두는 대신
         카드째 물러납니다 — 무엇을 해야 하는지는 「현황」 이 알려 줍니다. -->
    <section v-if="view.ready" class="card">
        <h2>마감 예측</h2>

        <template v-if="closed">
            <div class="stats">
                <StatCard
                    label="확정 사용량"
                    :value="String(view.bill.kwh)"
                    unit="kWh"
                    highlight
                />
                <StatCard label="청구금액" :value="fmt.won(view.bill.total)" />
            </div>
            <div class="hint">
                검침이 끝난 기간입니다. 위 값이 확정치입니다.
            </div>
        </template>

        <template v-else>
            <!-- 칸마다 "508 kWh · 122,480원" 처럼 긴 값이 들어갑니다.
                 좁은 화면에서 두 칸으로 나뉘면 숫자와 단위가 세 줄로 갈라져서,
                 여기만 칸의 최소 폭을 넓게 잡아 한 줄씩 내려가게 합니다. -->
            <div class="stats roomy">
                <StatCard
                    v-for="(s, i) in scenarios"
                    :key="i"
                    :label="s.label"
                    :value="s.value"
                    :unit="s.unit"
                />
                <div v-if="!scenarios.length" class="empty">
                    기록이 2개 이상이어야 예측됩니다.
                </div>
            </div>
            <div class="hint">
                {{ deadline }}
                <template v-if="allowance">
                    <br />
                    <span :class="{ stale: allowance.hard }">{{
                        allowance.text
                    }}</span>
                </template>
            </div>
        </template>
    </section>
</template>
