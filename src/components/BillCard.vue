<script setup>
/** 고지서 형태의 요금 명세. 계절이 섞이면 구간별로 나눠 찍습니다. */
import { computed } from "vue";
import { CONFIG } from "../config.js";
import { fmt } from "../util.js";
import SeasonTag from "./SeasonTag.vue";

const props = defineProps({ bill: { type: Object, default: null } });

const sections = computed(() => {
    const b = props.bill;
    if (!b) return [];
    return b.detail.map((s) => ({
        summer: s.summer,
        heading: b.mixed ? `${s.days}일 · ${fmt.kwh(s.kwh)} kWh` : null,
        lines: [
            {
                label: `기본요금 (${s.stage + 1}단계${b.mixed ? ` × ${s.days}/${b.totalDays}일` : ""})`,
                value: fmt.won(s.baseFee),
            },
            ...s.rows.map((r) => ({
                label: `전력량요금 ${r.stage}단계 (${fmt.kwh(r.qty)} × ${r.rate.toFixed(1)})`,
                value: fmt.won(r.amount),
            })),
        ],
    }));
});

const common = computed(() => {
    const b = props.bill;
    if (!b) return [];
    return [
        {
            label: `기후환경요금 (${b.kwh} × ${CONFIG.climate})`,
            value: fmt.won(b.climate),
        },
        {
            label: `연료비조정요금 (${b.kwh} × ${CONFIG.fuelAdj})`,
            value: fmt.won(b.fuelAdj),
        },
        { label: "전기요금계", value: fmt.won(b.subtotal) },
        {
            label: `부가가치세 (${CONFIG.vatRate * 100}%)`,
            value: fmt.won(b.vat),
        },
        {
            label: `전력산업기반기금 (${CONFIG.fundRate * 100}%)`,
            value: fmt.won(b.fund),
        },
        /* 전기요금이 아니라 한전이 대신 걷는 몫이라 부가세·기금 뒤에 옵니다.
           면제라 0 원이면 줄 자체를 내지 않습니다. */
        ...(b.tvFee ? [{ label: "TV수신료", value: fmt.won(b.tvFee) }] : []),
    ];
});
</script>

<template>
    <!-- 계산할 것이 없으면 "-" 한 글자를 위해 카드를 세워 둘 이유가 없습니다 -->
    <section v-if="bill" class="card">
        <h2>
            요금 상세 <em>· {{ bill.kwh }} kWh 기준</em>
        </h2>
        <div class="bill">
            <template v-for="(s, i) in sections" :key="i">
                <h3 v-if="s.heading">
                    <SeasonTag :summer="s.summer" /> {{ s.heading }}
                </h3>
                <div v-for="(l, j) in s.lines" :key="j" class="line">
                    <span>{{ l.label }}</span
                    ><span>{{ l.value }}</span>
                </div>
            </template>
            <h3 v-if="bill.mixed">공통</h3>
            <div v-for="(l, i) in common" :key="`c${i}`" class="line">
                <span>{{ l.label }}</span
                ><span>{{ l.value }}</span>
            </div>
            <div class="line total">
                <span>청구금액</span><span>{{ fmt.won(bill.total) }}</span>
            </div>
        </div>
    </section>
</template>
