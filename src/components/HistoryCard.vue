<script setup>
/**
 * 월별 이력. 달을 하나씩 넘겨 보지 않아도 흐름이 보이도록 모아 둡니다.
 * 진행 중인 달은 아직 늘어날 값이라 "진행 중" 으로 구분해 둡니다 —
 * 마감된 달과 나란히 놓으면 적게 쓴 것처럼 읽히기 때문입니다.
 */
import { computed } from "vue";
import { fmt } from "../util.js";
import { Period } from "../calc.js";

const props = defineProps({ history: { type: Object, required: true } });
const emit = defineEmits(["go"]);

/** 한 달뿐이면 견줄 것이 없습니다 */
const show = computed(() => props.history.rows.length >= 2);

/* 방향은 찍을 숫자(반올림한 %)로 정합니다. 반올림 전 값으로 정하면
   0.3% 차이가 "0% 많습니다" 로 나옵니다. */
const compareText = computed(() => {
    const c = props.history.compare;
    if (!c) return "";
    const pct = Math.round(c.diffPct);
    const tail =
        pct === 0
            ? "비슷합니다."
            : `${Math.abs(pct)}% ${pct > 0 ? "많습니다" : "적습니다"}.`;
    return (
        `${Period.label(c.prevKey)} 같은 시점(${c.days.toFixed(1)}일차)에는 ` +
        `${fmt.kwh(c.then)} kWh 였습니다 — 지금 ${fmt.kwh(c.nowUsed)} kWh 로 ${tail}`
    );
});
</script>

<template>
    <section v-if="show" class="card">
        <h2>월별 이력</h2>
        <div class="scroll">
            <table class="history">
                <thead>
                    <tr>
                        <th scope="col">월분</th>
                        <th scope="col">사용량 <em>kWh</em></th>
                        <th scope="col">요금</th>
                        <th scope="col">단계</th>
                        <th scope="col">일평균 <em>kWh/일</em></th>
                        <th scope="col">상태</th>
                    </tr>
                </thead>
                <tbody>
                    <tr
                        v-for="r in history.rows"
                        :key="r.key"
                        :class="{ last: r.current }"
                    >
                        <td>
                            <button class="linkish" @click="emit('go', r.key)">
                                {{ Period.label(r.key) }}
                            </button>
                        </td>
                        <!-- 옆 칸의 요금을 낸 그 kWh 입니다(고지서의 "당월 사용량").
                             끊기 전 지침 차(369.8)를 두면 370 kWh 요금 옆에 369.8 이 섭니다. -->
                        <td>{{ r.bill.kwh }}</td>
                        <td>{{ fmt.won(r.bill.total) }}</td>
                        <td>{{ r.bill.stage + 1 }}단계</td>
                        <td>
                            {{ r.perDay == null ? "-" : fmt.kwh(r.perDay) }}
                        </td>
                        <td>{{ r.closed ? "마감" : "진행 중" }}</td>
                    </tr>
                </tbody>
            </table>
        </div>
        <div v-if="compareText" class="hint">{{ compareText }}</div>
    </section>
</template>
