<script setup>
/** 통계 한 칸. 화면 여러 곳에서 같은 모양으로 쓰입니다. */
defineProps({
    label: { type: String, required: true },
    value: { type: [String, Number], required: true },
    unit: { type: String, default: "" },
    highlight: { type: Boolean, default: false },
});
</script>

<template>
    <div class="stat" :class="{ hl: highlight }">
        <div class="k">{{ label }}</div>
        <div class="v">
            <!-- 값이 없을 때(-) 단위를 붙이면 "-kWh" 처럼 읽힙니다 -->
            {{ value }}<small v-if="unit && value !== '-'">{{ unit }}</small>
        </div>
    </div>
</template>
