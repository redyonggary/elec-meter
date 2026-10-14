<script setup>
import { Season } from "../calc.js";

defineProps({ summer: { type: Boolean, required: true } });
</script>

<template>
    <span class="tag" :class="summer ? 'summer' : 'normal'">{{
        Season.label(summer)
    }}</span>
</template>
