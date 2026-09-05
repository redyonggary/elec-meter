<script setup>
/** 계절이 섞인 달에만 보이는 안분 내역. 한 계절이면 보여 줄 것이 없습니다. */
import { computed } from "vue";
import { fmt } from "../util.js";
import { Bill } from "../calc.js";
import SeasonTag from "./SeasonTag.vue";

const props = defineProps({ view: { type: Object, required: true } });

const show = computed(() => props.view.segments.length > 1);

const rows = computed(() => {
    const { segments, bill } = props.view;
    const totalDays = segments.reduce((a, s) => a + s.days, 0);
    const list = bill ? bill.detail : segments;

    return list.map((s) => ({
        summer: s.summer,
        span: `${fmt.date(s.from)} ~ ${fmt.date(new Date(s.to - 1))}`,
        days: s.days,
        kwh: bill ? `${fmt.kwh(s.kwh)} kWh` : "-",
        /* 요금 계산이 됐으면 거기서 쓴 상한을 그대로 보여 주고,
           아직이면(기준값 미입력) 일수 비율만으로 미리 계산해 보여 줍니다. */
        tier: (bill
            ? s.tier
            : Bill.tiersFor(s.summer).map((v) => (v * s.days) / totalDays)
        )
            .map((v) => v.toFixed(0))
            .join(" / "),
    }));
});
</script>

<template>
    <section v-if="show" class="card">
        <h2>계절 구분 <em>하계 / 일반</em></h2>
        <div class="scroll">
            <table>
                <thead>
                    <tr>
                        <th scope="col">구분</th>
                        <th scope="col">기간</th>
                        <th scope="col">일수</th>
                        <th scope="col">사용량</th>
                        <th scope="col">누진 상한 (일할)</th>
                    </tr>
                </thead>
                <tbody>
                    <tr v-for="(r, i) in rows" :key="i">
                        <td><SeasonTag :summer="r.summer" /></td>
                        <td>{{ r.span }}</td>
                        <td>{{ r.days }}일</td>
                        <td>{{ r.kwh }}</td>
                        <td>{{ r.tier }} kWh</td>
                    </tr>
                </tbody>
            </table>
        </div>
        <div class="box info">
            검침기간이 두 계절에 걸쳐 있습니다. 사용량은 측정 기록으로 시점을
            나누고, 기본요금과 누진 상한은 각 계절 일수 비율로 안분했습니다.
            경계일 전후에 기록을 남기면 구분이 더 정확해집니다.
        </div>
    </section>
</template>
