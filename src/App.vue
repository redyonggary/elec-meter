<script setup>
/**
 * 앱 껍데기 — 머리말·꼬리말, 저장 카드, 파일 드롭, 저장 알림.
 * 달마다 바뀌는 내용은 라우터가 갈아 끼웁니다.
 */
import { computed, onMounted, onBeforeUnmount, ref, watch } from "vue";

import { CONFIG } from "./config.js";
import { Season } from "./calc.js";
import { download, monthsSince } from "./util.js";
import { useMeterStore } from "./stores/meter.js";
import StorageCard from "./components/StorageCard.vue";
import ThemeToggle from "./components/ThemeToggle.vue";

const store = useMeterStore();
const fileInput = ref(null);
const dragging = ref(false);
const flashOn = ref(false);
let flashTimer = null;

const t = CONFIG.tiers;

/* 검침일이 1일이면 사용기간은 "1일 ~ 말일" 입니다. 그냥 1을 빼면 "익월 0일" 이 됩니다. */
const lastDay =
    CONFIG.meterDay === 1 ? "말일" : `익월 ${CONFIG.meterDay - 1}일`;
const headNote =
    `정기검침일 매월 ${CONFIG.meterDay}일 · ` +
    `사용기간 ${CONFIG.meterDay}일 ~ ${lastDay} · 주택용 저압`;

/*
 * 제도 설명은 CONFIG 에서 만듭니다 — 단가를 고칠 때 설명이 따라오지 않는 일이 없도록.
 * 이름과 숫자 모양은 요금 상세(고지서 순서)와 맞춥니다. 같은 항목을 이 줄에서만
 * "부가세"·"전력기반기금"·"그 외" 로 부르고 "1600" 처럼 쉼표 없이 찍고 있었습니다.
 */
const won = (v) => v.toLocaleString("ko-KR");
const footNote =
    `${Season.label(true)}(${CONFIG.summerMonths.join("~")}월) 누진 ${t.summer.join("/")} kWh · ` +
    `${Season.label(false)} ${t.normal.join("/")} kWh. ` +
    "검침기간이 두 계절에 걸치면 사용량·기본요금·누진 상한을 모두 일수 비율로 " +
    "나눠 계산하고, 나눈 상한은 정수 kWh 로 반올림합니다. " +
    `단가 — 기본요금 ${CONFIG.baseFee.map(won).join("/")}원, ` +
    `전력량요금 ${CONFIG.unitRate.map((v) => v.toFixed(1)).join("/")}원/kWh, ` +
    `기후환경요금 ${CONFIG.climate}원/kWh, 연료비조정액 ${CONFIG.fuelAdj}원/kWh, ` +
    `부가가치세 ${CONFIG.vatRate * 100}%, 전력산업기반기금 ${CONFIG.fundRate * 100}%.` +
    /* 수신료는 전기요금이 아니라 대신 걷는 몫이라 계산 규칙이 다릅니다.
       면제라 0 원이면 이 설명도 나오지 않습니다. */
    (CONFIG.tvFee
        ? ` TV수신료 ${won(CONFIG.tvFee)}원은 한전이 대신 걷는 몫이라 부가가치세·기금이 붙지 않고 매달 그대로 더해집니다.`
        : "");

/* "2026-09" → "2026년 9월" — 화면에 키를 그대로 내보이지 않습니다 */
const [ratesY, ratesM] = CONFIG.ratesAsOf.split("-").map(Number);
const ratesLabel = `${ratesY}년 ${ratesM}월`;

/**
 * 단가를 언제 확인했는지. 오래되면 눈에 띄게 적어 둡니다.
 * 낡은 단가는 티가 안 나서, 앱이 그럴듯한 금액을 계속 보여 줍니다.
 */
const rates = computed(() => {
    const months = monthsSince(CONFIG.ratesAsOf, new Date());
    if (months == null) return null;
    return {
        stale: months >= CONFIG.ratesStaleMonths,
        text:
            months >= CONFIG.ratesStaleMonths
                ? ` 단가 기준 ${ratesLabel} — ${months}개월 지났습니다. 한전 고지서와 대조해 보세요.`
                : ` 단가 기준 ${ratesLabel}.`,
    };
});

/* 날짜·검침월은 기기 시간대로 따집니다. 한국(UTC+9)이 아니면 기록이 다른
   달로 갈라지고 입력한 시각도 그 시간대로 읽힙니다 — 해외에서 열었을 때. */
const foreignTz = new Date().getTimezoneOffset() !== -540;

/* ---------------------------------------------------------------- 저장 알림 */

const flash = computed(() => store.flash);

/**
 * 알림은 잠깐 떴다 사라집니다. 오류는 읽을 시간을 더 줍니다.
 * 같은 문구가 연달아 올 수도 있어 텍스트가 아니라 시각(at)을 지켜봅니다.
 */
watch(
    () => store.flash.at,
    () => {
        if (!store.flash.text) return;
        flashOn.value = true;
        clearTimeout(flashTimer);
        flashTimer = setTimeout(
            () => {
                flashOn.value = false;
            },
            store.flash.error ? 4000 : 1400,
        );
    },
);

/* ---------------------------------------------------------------- 불러오기 */

/** .json 과 예전에 쓰던 .js (window.ELEC_DATA = {...};) 형식을 둘 다 받습니다. */
function parseData(text) {
    const s = text.trim();
    if (s.startsWith("{")) return JSON.parse(s);
    const m = s.match(/=\s*(\{[\s\S]*\})\s*;?\s*$/);
    if (m) return JSON.parse(m[1]);
    throw new Error("지원하지 않는 형식");
}

function readAsText(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
        try {
            store.replace(parseData(reader.result)); // 저장까지 함께 — 연결된 파일에도 즉시 반영됩니다
        } catch {
            alert("파일을 읽을 수 없습니다.");
        }
    };
    reader.readAsText(file);
}

const onPick = (e) => {
    readAsText(e.target.files[0]);
    e.target.value = "";
};
const onDrop = (e) => {
    dragging.value = false;
    readAsText(e.dataTransfer?.files?.[0]);
};

/* ---------------------------------------------------------------- 수명 */

/**
 * 탭이 가려지면 밀린 저장을 곧바로 반영합니다 — 창을 닫는 순간에는 시간이 없습니다.
 * 반대로 다시 보이면 그 사이 다른 창이 저장한 것을 따라잡습니다.
 * 이렇게 해 두면 창을 두 개 열어도 대부분 충돌 자체가 나지 않습니다.
 */
function onVisibility() {
    if (document.hidden) {
        if (store.status.dirty) store.flushNow();
    } else {
        store.refreshIfStale();
    }
}

/** 창을 닫을 때 사본을 남기고, 아직 파일에 못 간 변경이 있으면 확인을 받습니다. */
function onBeforeUnload(e) {
    store.keepLocalCopy();
    if (store.status.dirty && store.status.mode !== "file") {
        e.preventDefault();
        e.returnValue = "";
    }
}

const onFocus = () => store.refreshIfStale();

onMounted(() => {
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);
    window.addEventListener("beforeunload", onBeforeUnload);
});

onBeforeUnmount(() => {
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("focus", onFocus);
    window.removeEventListener("beforeunload", onBeforeUnload);
    clearTimeout(flashTimer);
});
</script>

<template>
    <div
        v-show="dragging"
        id="drop"
        @dragover.prevent
        @drop.prevent="onDrop"
        @dragleave="dragging = false"
    >
        JSON 데이터 파일을 놓으면 불러옵니다
    </div>

    <div
        id="flash"
        :class="{ on: flashOn, err: flash.error }"
        role="status"
        aria-live="polite"
    >
        {{ flash.text }}
    </div>

    <div class="wrap" @dragenter.prevent="dragging = true" @dragover.prevent>
        <header>
            <div class="titlebar">
                <h1>전기 사용량 기록 · 계산기</h1>
                <ThemeToggle />
            </div>
            <div class="note">{{ headNote }}</div>
            <div v-if="foreignTz" class="note stale" role="alert">
                이 기기의 시간대가 한국이 아닙니다. 날짜와 검침월이 그 시간대로
                계산되니, 기록은 한국 시간대로 맞춘 뒤 넣어 주세요.
            </div>
        </header>

        <!-- 머리말·꼬리말과 본문을 갈라 둡니다. 소리로 듣는 사람은 이 표시로
             안내를 건너뛰고 바로 내용으로 갈 수 있습니다. -->
        <main>
            <StorageCard
                @export="download(store.toJSON(), CONFIG.fileName)"
                @import="fileInput.click()"
            />
            <input
                ref="fileInput"
                type="file"
                accept=".json,.js"
                hidden
                @change="onPick"
            />

            <RouterView />
        </main>

        <footer class="note">
            {{ footNote
            }}<span v-if="rates" :class="{ stale: rates.stale }">{{
                rates.text
            }}</span>
        </footer>
    </div>
</template>
