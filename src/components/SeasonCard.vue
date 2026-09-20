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
           아직이면(기준값 미입력) 일수 비율만으로 미리 계산해 보여 줍니다.
           미리 계산할 때도 Bill.calc 과 같이 정수로 반올림해야, 기준값을
           넣는 순간 표의 숫자가 바뀌는 일이 없습니다. */
        tier: (bill
            ? s.tier
            : Bill.tiersFor(s.summer).map((v) =>
                  Math.round((v * s.days) / totalDays),
              )
        ).join(" / "),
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
            검침기간이 두 계절에 걸쳐 있습니다. 한전은 한 달에 한 번만
            검침하므로 어느 계절에 얼마를 썼는지 알지 못하고,
            사용량·기본요금·누진 상한을 모두 계절 일수 비율로 나눠 계산합니다.
            나눈 상한은 정수 kWh 로 반올림합니다. 아래 사용량이 실제로 그때 쓴
            양과 다른 것은 그 때문입니다.
        </div>
    </section>
</template>
