<script setup>
/**
 * 저장 상태 카드.
 *
 * "지금 내 기록이 어디에 남고 있는가" 는 사용자가 가장 불안해하는 부분이라
 * 백엔드마다 상태·안내문·버튼 이름을 다르게 보여 줍니다.
 * 진단 줄은 저장이 안 될 때 원인을 짚기 위한 것입니다.
 *
 * 평소에는 접어 둡니다. 잘 저장되고 있을 때 확인할 일이 없는 내용인데도
 * 맨 위에서 다섯 줄을 차지하고 있어서, 폰으로 열면 매번 스크롤해야 정작
 * 매일 쓰는 입력칸에 닿았습니다. 접어도 상태 한 줄은 그대로 보이고,
 * 손댈 일이 생기면(오류·권한·브라우저에만 저장) 저절로 펴집니다.
 */
import { computed } from "vue";
import { CONFIG } from "../config.js";
import { fmt } from "../util.js";
import { useMeterStore } from "../stores/meter.js";

const store = useMeterStore();
const emit = defineEmits(["export", "import"]);

const saved = computed(() => `마지막 저장 ${fmt.stamp(store.savedAt)}`);

/** 서버가 저장을 맡고 있으면 파일을 따로 고를 이유가 없어 버튼을 숨깁니다 */
const showFileButtons = computed(
    () => store.status.diag.fsa && !store.status.serverSave,
);

/**
 * 펴 둘 만한 상태인가. 서버나 파일에 잘 저장되고 있으면 접어 둡니다.
 * 사용자가 직접 펴고 접은 것은 브라우저가 기억하므로 여기서 관여하지 않습니다.
 */
const needsAttention = computed(() => {
    const s = store.status;
    return (
        !!s.lastError ||
        s.needsPermission ||
        s.mode === "local" ||
        s.mode === "memory"
    );
});

const view = computed(() => {
    const s = store.status;
    if (s.mode === "server") {
        return {
            dot: s.lastError ? "bad" : "ok",
            text: s.lastError
                ? `저장 실패 — ${CONFIG.fileName}`
                : `${CONFIG.fileName} 에 자동 저장 중 (서버)`,
            hint:
                s.lastError ||
                `${saved.value} · 기록을 추가하거나 삭제하면 즉시 파일에 반영됩니다. 따로 하실 일은 없습니다.`,
            button: "데이터 파일 열기",
        };
    }
    if (s.needsPermission) {
        return {
            dot: "warn",
            text: `${s.fileLabel} 에 접근 권한이 필요합니다`,
            hint:
                "아래 「파일 접근 허용」을 누르면 권한 창이 뜹니다. " +
                '창에서 "방문할 때마다 허용"을 고르시면 다음부터는 물어보지 않고 자동으로 불러옵니다. ' +
                '(Chrome 122 이상 · "이번만 허용"을 고르면 매번 다시 눌러야 합니다)',
            button: "파일 접근 허용",
        };
    }
    if (s.mode === "file") {
        return {
            dot: s.lastError ? "bad" : "ok",
            text: s.lastError
                ? `저장 실패 — ${s.fileLabel}`
                : `${s.fileLabel} 에 자동 저장 중`,
            hint:
                s.lastError ||
                `${saved.value} · 기록을 추가하거나 삭제하면 즉시 이 파일에 반영됩니다.`,
            button: "다른 파일 열기",
        };
    }
    if (s.mode === "local") {
        return {
            dot: "warn",
            text: s.fileFound
                ? `${CONFIG.fileName} 을 불러왔습니다 (저장은 브라우저에만)`
                : "브라우저에 임시 저장 중",
            hint:
                `${saved.value} · 서버 없이 열려 있어 파일에 직접 쓸 수 없습니다. ` +
                `start.command 로 실행하시면 ${CONFIG.fileName} 에 자동 저장됩니다. ` +
                `지금 기록을 남기시려면 「사본 내려받기」로 백업해 두세요.`,
            button: "데이터 파일 열기",
        };
    }
    return {
        dot: "bad",
        text: "저장되지 않습니다 (메모리에만 있음)",
        hint: "이 환경에서는 브라우저 저장소를 쓸 수 없습니다. JSON 파일을 열어 주세요.",
        button: "데이터 파일 열기",
    };
});

const diagLine = computed(() => {
    const s = store.status;
    return (
        `환경 — ${s.diag.protocol.replace(":", "")} 로 열림 · ` +
        `${CONFIG.fileName} ${s.fileFound ? "있음" : "없음"} · ` +
        `서버 저장 ${s.serverSave ? "지원" : "미지원"} · 파일 접근 API ${s.diag.fsa ? "지원" : "미지원"}`
    );
});
</script>

<template>
    <details class="card storage-card fold" :open="needsAttention">
        <summary>
            <span class="dot" :class="view.dot"></span>
            <span>{{ view.text }}</span>
        </summary>
        <div class="actions">
            <button v-if="showFileButtons" @click="store.openFile()">
                {{ view.button }}
            </button>
            <button v-if="showFileButtons" @click="store.createFile()">
                새 파일 만들기
            </button>
            <button @click="emit('export')">사본 내려받기</button>
            <button @click="emit('import')">불러오기</button>
        </div>
        <div class="hint">{{ view.hint }}</div>
        <div class="hint diag">{{ diagLine }}</div>
    </details>
</template>
