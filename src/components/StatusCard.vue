<script setup>
/** 현황 — 요약 네 칸, 기준 시점, 그리고 놓치면 안 되는 경고들. */
import { computed } from "vue";
import { CONFIG } from "../config.js";
import { fmt } from "../util.js";
import { Season } from "../calc.js";
import StatCard from "./StatCard.vue";

const props = defineProps({ view: { type: Object, required: true } });

const mixed = computed(() => props.view.segments.length > 1);

const usedText = computed(() => {
    const { used, bill, periodOpen } = props.view;
    if (used == null) return "-";
    return periodOpen ? fmt.kwh(used) : String(bill.kwh);
});

/**
 * 계절이 섞이면 단계가 구간마다 다릅니다. 화면에는 하나만 보여야 하므로
 * 사용량이 가장 많은 구간을 씁니다 — 그게 어느 계절인지 밝혀 둡니다.
 * "주구간" 이라고만 적으면 무엇을 가리키는지 알 수 없습니다.
 */
const stage = computed(() => {
    const bill = props.view.bill;
    if (!bill) return "-";
    const where = mixed.value ? ` · ${Season.label(bill.mainSummer)} 기준` : "";
    return `${bill.stage + 1}단계${where}`;
});

/**
 * 며칠 만에 열었을 때 지금 이 순간의 값으로 오해하기 쉬워서 기준을 적어 둡니다.
 * 기간이 아직 열려 있고 기록이 오래됐을 때만 경과 시간까지 덧붙입니다.
 */
const basis = computed(() => {
    const { last, now, periodOpen } = props.view;
    if (!last) return "";
    const ago = now - new Date(last.t);
    const tail =
        periodOpen && ago >= CONFIG.staleAfterMs
            ? ` · 그 뒤로 ${fmt.duration(ago)} 지났습니다`
            : "";
    return `마지막 기록 ${fmt.dateTime(last.t)} 시점 기준${tail}`;
});

/**
 * "언제 넘고, 넘으면 얼마가 되는가".
 * 남은 양만 알려 주면 지금 속도로 며칠인지 사용자가 다시 계산해야 합니다.
 */
const tierEta = computed(() => {
    const { bill, out } = props.view;
    if (!out || !out.at) return "";
    const from = CONFIG.unitRate[bill.stage];
    const to = CONFIG.unitRate[bill.stage + 1];
    return (
        ` 지금 속도(${out.basis} 기준 ${fmt.kwh(out.perDay)} kWh/일)면 ` +
        `${fmt.dateTime(out.at)}쯤 ${bill.stage + 2}단계에 들어갑니다 ` +
        `— 이후 kWh당 ${from.toFixed(1)}원 → ${to.toFixed(1)}원.`
    );
});

const alerts = computed(() => {
    const { base, bill, out, backward } = props.view;
    const list = [];

    if (base == null) list.push("04번 기준값을 입력해야 사용량이 계산됩니다.");

    /* 계량기는 되돌아가지 않으므로 이건 거의 확실히 오타입니다.
       그냥 두면 사용량과 요금이 통째로 틀어지므로 눈에 띄게 알립니다. */
    if (backward > 0) {
        list.push(
            `지침이 줄어든 기록이 ${backward}곳 있습니다. ` +
                "아래 표에서 빨갛게 표시된 줄의 07번 값을 확인해 주세요.",
        );
    }

    /* 최고 단계에 들어서면 "다음 단계까지" 라는 말이 성립하지 않습니다.
       그렇다고 조용히 있으면, 요금이 가장 크게 뛴 순간에 화면이 가장
       조용해집니다 — 무슨 일이 있었는지를 대신 적습니다. 아래 남은 양
       경고와는 함께 나올 수 없습니다(그때 remain 은 null 입니다). */
    if (bill && out?.topStage) {
        list.push(
            `가장 높은 ${bill.stage + 1}단계입니다 — ` +
                `이후 사용분은 kWh당 ${CONFIG.unitRate[bill.stage].toFixed(1)}원입니다.`,
        );
    }

    /* 남은 양은 전망에서 가져옵니다. bill.headroom 은 마감된 달처럼 전망이
       없을 때 쓰는 같은 값입니다(두 길로 구해 같은지 test.mjs 가 봅니다).

       속도를 알면 "며칠 안에 닿는가" 로만 판단합니다. 이 속도로는 마감 전에
       닿지 않는데 남은 kWh 가 작다는 이유로 경고하면, 하루 0.2 kWh 쓰는 달에
       "16 kWh 남았습니다" 가 뜹니다. kWh 로 보는 것은 속도를 모를 때뿐입니다. */
    const room = out ? out.remain : bill && bill.headroom;
    const near = out
        ? out.daysLeft != null && out.daysLeft <= CONFIG.headroomWarnDays
        : room != null && room <= CONFIG.headroomWarnKwh;
    if (bill && room != null && near) {
        list.push(
            room <= 0
                ? `이미 ${bill.stage + 2}단계 구간입니다.`
                : `다음 누진 단계까지 ${fmt.kwh(room)} kWh 남았습니다.${tierEta.value}`,
        );
    }
    return list;
});
</script>

<template>
    <section class="card">
        <h2>현황</h2>
        <div class="stats">
            <!-- 마감된 달은 고지서와 같은 청구 kWh(정수로 끊은 값)를 보여 줍니다.
                 같은 화면의 「마감 예측」·「요금 상세」·월별 이력이 모두 그 값이라,
                 여기만 끊기 전 지침 차(369.8)를 두면 한 화면에 사용량이 둘이 됩니다.
                 진행 중인 달은 끊기 전 값이 더 정확한 진행 상황입니다. -->
            <StatCard
                :label="view.periodOpen ? '현재 사용량' : '사용량'"
                :value="usedText"
                unit="kWh"
                highlight
            />
            <StatCard
                label="일평균"
                :value="view.avgPerDay == null ? '-' : fmt.kwh(view.avgPerDay)"
                unit="kWh/일"
            />
            <StatCard
                :label="view.periodOpen ? '현재까지 요금' : '청구금액'"
                :value="view.bill ? fmt.won(view.bill.total) : '-'"
            />
            <StatCard label="누진 단계" :value="stage" />
        </div>
        <div v-if="basis" class="hint">{{ basis }}</div>
        <div v-for="(text, i) in alerts" :key="i" class="box warn">
            {{ text }}
        </div>
    </section>
</template>
