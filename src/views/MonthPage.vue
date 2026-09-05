<script setup>
/**
 * 한 검침월 화면.
 *
 * 필요한 값은 useMonthView 가 한 번에 계산해 내려보냅니다.
 * 카드들이 스토어를 각자 들여다보면 화면의 숫자가 서로 다른 시점을
 * 섞어 쓰게 되므로, 여기서 받은 view 하나만 넘깁니다.
 */
import { onBeforeUnmount, ref, toRef } from "vue";
import { useRouter } from "vue-router";

import { CONFIG } from "../config.js";
import { useMonthView } from "../composables/useMonthView.js";

import MonthNav from "../components/MonthNav.vue";
import ReadingForm from "../components/ReadingForm.vue";
import StatusCard from "../components/StatusCard.vue";
import UsageChart from "../components/UsageChart.vue";
import SeasonCard from "../components/SeasonCard.vue";
import ForecastCard from "../components/ForecastCard.vue";
import HistoryCard from "../components/HistoryCard.vue";
import BillCard from "../components/BillCard.vue";
import RecordTable from "../components/RecordTable.vue";

const props = defineProps({ monthKey: { type: String, required: true } });
const router = useRouter();

/**
 * 시계 하나를 화면 전체가 나눠 씁니다.
 * 카드마다 new Date() 를 부르면 "남은 시간" 과 "경과" 가 미세하게 어긋납니다.
 * 창을 오래 열어 두는 앱이라 주기적으로 갱신해 "마감까지" 가 멈춰 있지 않게 합니다.
 */
const now = ref(new Date());
const tick = setInterval(() => {
    now.value = new Date();
}, CONFIG.clockTickMs);
onBeforeUnmount(() => clearInterval(tick));

const view = useMonthView(toRef(props, "monthKey"), now);

const go = (key) => router.push({ name: "month", params: { monthKey: key } });
</script>

<template>
    <MonthNav
        :month-key="monthKey"
        :period="view.period"
        :segments="view.segments"
        @go="go"
    />
    <ReadingForm
        :month-key="monthKey"
        :base="view.base"
        :last-reading="view.last?.v ?? null"
        :readings="view.readings"
        :rate="view.forecastRate"
        @go="go"
    />
    <StatusCard :view="view" />
    <UsageChart :view="view" />
    <SeasonCard :view="view" />
    <ForecastCard :view="view" />
    <HistoryCard :history="view.history" @go="go" />
    <BillCard :bill="view.bill" />
    <RecordTable :month-key="monthKey" :rows="view.rows" />
</template>
