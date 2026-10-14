<script setup>
/** 검침월 이동. 월은 주소(/2026-09)에 들어가므로 뒤로가기와 북마크가 됩니다. */
import { computed } from "vue";
import { fmt } from "../util.js";
import { Period, Season } from "../calc.js";

const props = defineProps({
    monthKey: { type: String, required: true },
    period: { type: Object, required: true },
    segments: { type: Array, required: true },
});

const emit = defineEmits(["go"]);

const title = computed(() => Period.label(props.monthKey));
const range = computed(() => {
    const span = `${fmt.date(props.period.start)} ~ ${fmt.date(new Date(props.period.end - 1))}`;
    const seasons = props.segments
        .map((s) => `${Season.label(s.summer)} ${s.days}일`)
        .join(" + ");
    return `${span}  ·  ${seasons}`;
});
</script>

<template>
    <section class="card">
        <div class="nav">
            <button
                class="arrow"
                aria-label="이전 달"
                @click="emit('go', Period.shift(monthKey, -1))"
            >
                ◀
            </button>
            <div class="mid">
                <div class="title">{{ title }}</div>
                <div class="range">{{ range }}</div>
            </div>
            <button
                class="arrow"
                aria-label="다음 달"
                @click="emit('go', Period.shift(monthKey, 1))"
            >
                ▶
            </button>
        </div>
    </section>
</template>
