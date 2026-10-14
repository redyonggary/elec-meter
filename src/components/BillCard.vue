<script setup>
/**
 * 고지서 형태의 요금 명세.
 *
 * 두 칸으로 나눕니다.
 *   산출 내역  구간·단계마다 어떻게 계산했는지. 원 미만까지 보입니다.
 *   청구 내역  한전 고지서의 "청구내역" 과 같은 줄, 같은 순서, 같은 정수.
 *
 * 나누는 까닭은 원 미만 절사입니다. 고지서는 항목을 정수로 찍으므로
 * 산출 줄을 더한 값(56,995.8)과 청구 줄(56,995)이 다를 수 있습니다.
 * 한 칸에 섞어 두면 어느 쪽이 틀렸는지 알 수 없고, 나눠 두면 위에서
 * 계산하고 아래에서 끊었다는 것이 그대로 보입니다.
 */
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
                value: fmt.wonDetail(s.baseRaw),
            },
            ...s.rows.map((r) => ({
                label: `전력량요금 ${r.stage}단계 (${fmt.kwh(r.qty)} × ${r.rate.toFixed(1)})`,
                value: fmt.wonDetail(r.amount),
            })),
        ],
    }));
});

/* 고지서 "청구내역" 을 위에서부터 그대로 옮깁니다. 줄을 빼거나 순서를
   바꾸면 고지서를 옆에 두고 한 줄씩 대조할 수 없게 됩니다. */
const charges = computed(() => {
    const b = props.bill;
    if (!b) return [];
    return [
        { label: "기본요금", value: fmt.won(b.baseFee) },
        { label: "전력량요금", value: fmt.won(b.energyFee) },
        {
            label: `기후환경요금 (${b.kwh} × ${CONFIG.climate})`,
            value: fmt.won(b.climate),
        },
        {
            label: `연료비조정액 (${b.kwh} × ${CONFIG.fuelAdj})`,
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
        /* 0 원인 달도 줄을 남깁니다 — 달마다 명세 모양이 바뀌면 대조하기 어렵습니다. */
        { label: "원단위절사", value: fmt.won(b.truncation) },
        /* 수신료가 없으면 당월요금계가 곧 청구금액이라 같은 숫자를 두 번 적게 됩니다.
           수신료는 전기요금이 아니라 한전이 대신 걷는 몫이라 그 뒤에 옵니다. */
        ...(b.tvFee
            ? [
                  { label: "당월요금계", value: fmt.won(b.elecTotal) },
                  { label: "TV수신료", value: fmt.won(b.tvFee) },
              ]
            : []),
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
            <h3>산출 내역</h3>
            <template v-for="(s, i) in sections" :key="i">
                <h3 v-if="s.heading" class="sub">
                    <SeasonTag :summer="s.summer" /> {{ s.heading }}
                </h3>
                <div v-for="(l, j) in s.lines" :key="j" class="line">
                    <span>{{ l.label }}</span
                    ><span>{{ l.value }}</span>
                </div>
            </template>
            <h3>청구 내역</h3>
            <div v-for="(l, i) in charges" :key="`c${i}`" class="line">
                <span>{{ l.label }}</span
                ><span>{{ l.value }}</span>
            </div>
            <div class="line total">
                <span>청구금액</span><span>{{ fmt.won(bill.total) }}</span>
            </div>
        </div>
    </section>
</template>
