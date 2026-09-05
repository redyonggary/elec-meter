<script setup>
/**
 * 화면 밝기 — 자동 · 밝게 · 어둡게를 버튼 하나로 돌립니다.
 *
 * 아이콘은 직접 그립니다. 이모지는 기기마다 다른 그림이 나오고 색도
 * 제멋대로라 이 화면과 어긋납니다. currentColor 로 그리면 밝기를 바꿀 때
 * 아이콘 색도 함께 따라옵니다.
 *
 * 그림만 있으면 무엇을 하는 버튼인지 눈으로 알 수 없으므로, 지금 상태와
 * 누르면 어떻게 되는지를 aria-label 과 title 에 적어 둡니다.
 */
import { useTheme, THEME_LABEL } from "../composables/useTheme.js";

const { mode, cycle } = useTheme();
</script>

<template>
    <button
        class="theme"
        :title="`화면 밝기 — 지금은 ${THEME_LABEL[mode]}. 눌러서 바꿉니다.`"
        :aria-label="`화면 밝기 — 지금은 ${THEME_LABEL[mode]}. 눌러서 바꿉니다.`"
        @click="cycle"
    >
        <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
        >
            <!-- 자동 — 반은 밝고 반은 어두운 원. 시스템에 맡긴다는 뜻입니다. -->
            <template v-if="mode === 'auto'">
                <circle cx="12" cy="12" r="8.4" />
                <path
                    d="M12 3.6a8.4 8.4 0 0 0 0 16.8z"
                    fill="currentColor"
                    stroke="none"
                />
            </template>

            <!-- 밝게 — 해 -->
            <template v-else-if="mode === 'light'">
                <circle cx="12" cy="12" r="4.2" />
                <path
                    d="M12 2.4v2.3M12 19.3v2.3M21.6 12h-2.3M4.7 12H2.4
                       M18.8 5.2l-1.6 1.6M6.8 17.2l-1.6 1.6
                       M18.8 18.8l-1.6-1.6M6.8 6.8L5.2 5.2"
                />
            </template>

            <!-- 어둡게 — 초승달 -->
            <template v-else>
                <path
                    d="M20.2 14.6A8.6 8.6 0 1 1 9.4 3.8a6.9 6.9 0 0 0 10.8 10.8z"
                />
            </template>
        </svg>
    </button>
</template>
