<script setup>
/** 마감 예측 — 이 속도로 계속 쓰면 어떻게 되는지, 그리고 단계를 지키려면 얼마까지. */
import { computed } from "vue";
import { fmt } from "../util.js";
import { Usage, Bill } from "../calc.js";
import StatCard from "./StatCard.vue";

const props = defineProps({ view: { type: Object, required: true } });

/* 끝난 기간은 예측할 것이 없습니다. 같은 숫자를 세 번 늘어놓는 대신 확정된 값을 보여 줍니다. */
const closed = computed(() => !props.view.periodOpen);

/* 후보는 useMonthView 가 구해 둔 것을 씁니다 — 경고·그래프와 같은 후보여야
   이 칸의 예상과 위의 경고가 서로 다른 속도를 말하지 않습니다.
   kWh 는 요금을 낸 그 kWh(청구 kWh, 정수로 끊은 값)를 보여 줍니다. 끊기 전 값을
   반올림해 찍으면 "250 kWh · 47,120원" 인데 47,120원은 249 kWh 의 요금이었습니다. */
const scenarios = computed(() => {
    const { base, readings, period, scenarios: list } = props.view;
    if (closed.value) return [];
    return list.map(([name, kw]) => {
        const b = Bill.calc(Usage.segments(base, readings, period, kw));
        return {
            label: `${name} 기준 (${fmt.kwh(kw * 24)} kWh/일)`,
            value: String(b.kwh),
            unit: `kWh · ${fmt.won(b.total)}`,
        };
    });
});

/* 마지막 날은 "끝 시각의 1ms 전" 으로 구합니다. 끝 날짜에서 1을 빼면
   검침일이 1일일 때 "10/0" 이 됩니다. 기간을 적는 다른 카드도 같은 식입니다. */
const deadline = computed(() => {
    const { period, now } = props.view;
    return (
        `마감까지 ${fmt.duration(Math.max(0, period.end - now))} 남음 ` +
        `(${fmt.date(new Date(period.end - 1))} 24:00 기준)`
    );
});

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
    /* 마감이 코앞이라 어떤 속도로도 다음 단계에 닿지 못할 때. 마지막 지침을
       14일 밤에 넣으면 늘 이 상태로 몇 분을 지납니다. */
    if (out.locked) {
        return {
            hard: false,
            text: `남은 시간 안에는 ${bill.stage + 1}단계를 넘지 않습니다.`,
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
                <!-- 후보가 비는 것은 모든 기록이 기간 시작 정각(15일 00:00)에 있을 때뿐입니다
                     — 기록이 하나여도 "기간 평균" 은 나옵니다. -->
                <div v-if="!scenarios.length" class="empty">
                    기간이 시작된 뒤의 기록이 있어야 예측됩니다.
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
