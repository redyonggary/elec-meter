<script setup>
defineProps({ summer: { type: Boolean, required: true } });
</script>

<template>
    <span class="tag" :class="summer ? 'summer' : 'normal'">{{
        summer ? "하계" : "일반"
    }}</span>
</template>
