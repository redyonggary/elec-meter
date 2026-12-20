<script setup>
/**
 * 기준값과 측정값 입력.
 *
 * 시각은 브라우저 로케일과 무관하게 항상 24시간제여야 해서 직접 받습니다.
 * datetime-local 의 오전/오후 표기는 페이지에서 막을 수 없습니다.
 *
 * 지침 칸은 number 가 아니라 text + inputmode="decimal" 입니다.
 * number 는 전체 선택(select)이 안 되고 화살표 스피너가 붙는데,
 * 폰에서는 스피너가 거추장스럽고 키패드도 이쪽이 낫습니다.
 */
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { fmt, parseReading, parseTime, toDate } from "../util.js";
import { Analyze, Period } from "../calc.js";
import { useMeterStore } from "../stores/meter.js";

const props = defineProps({
    monthKey: { type: String, required: true },
    base: { type: Number, default: null },
    /** 이 달의 마지막 지침 — 예상을 낼 수 없을 때 07번 칸에 채웁니다 */
    lastReading: { type: Number, default: null },
    /** 예상 지침을 내는 재료 — 마지막 기록에서 rate 로 밉니다 */
    readings: { type: Array, default: () => [] },
    /** 예측 속도(kW). null 이면 예상하지 않습니다 (마감된 달 · 근거 부족) */
    rate: { type: Number, default: null },
});
const emit = defineEmits(["go"]);

const store = useMeterStore();
const date = ref("");
const time = ref("");
const value = ref("");
const baseInput = ref(props.base);

/**
 * 적어 넣은 날짜가 지금 보고 있는 달이 아닌 다른 달로 가는가.
 *
 * 값이 어느 달에 들어갈지는 화면이 아니라 날짜가 정합니다. 그래서 3월분을
 * 펴 놓고 오늘 값을 넣으면 조용히 이번 달로 들어갑니다. 틀린 동작은 아니지만
 * 말해 주지 않으면 어디로 갔는지 한참 찾게 됩니다.
 */
const goesElsewhere = computed(() => {
    const at = toDate(date.value, time.value);
    if (!at) return null;
    const key = Period.keyOf(at);
    return key === props.monthKey ? null : key;
});

/**
 * 기준값 칸을 펴 둘지.
 *
 * 아직 없으면 펴 두고 있으면 접습니다. 다만 그 판단은 달을 옮길 때만 합니다 —
 * base 를 그대로 바인딩하면 값을 처음 적어 넣는 순간 null 이 아니게 되면서
 * 칸이 스스로 접혀 버립니다. 방금 적은 것을 확인할 새도 없이 사라집니다.
 *
 * 그 뒤로는 사용자가 연 대로 둡니다. toggle 로 되받아 두지 않으면 baseOpen 과
 * 실제 펼침이 어긋나, 손으로 접어 둔 채 달을 옮기면 같은 값(true)을 넣어도
 * 아무 일이 일어나지 않아 칸이 다시 펴지지 않습니다.
 */
const baseOpen = ref(props.base == null);
watch(
    () => props.monthKey,
    () => {
        baseOpen.value = props.base == null;
    },
);

/** 사용자가 칸을 직접 고쳤는지. 고쳤으면 더 이상 덮어쓰지 않습니다. */
const touched = ref(false);

/**
 * 지금 칸에 든 값이 앱이 찍어 준 예상인지.
 *
 * 예전에는 마지막 지침을 채웠기에 실수로 그대로 넣어도 증가량 0 으로 티가
 * 났습니다. 예상값은 그럴듯해서 티가 나지 않으므로, 계량기를 보고 넣은 값과
 * 구분되게 화면에 표시합니다.
 */
const guessed = ref(false);

/**
 * at 시각 기준으로 07번 칸을 미리 채웁니다. 예상할 수 없으면 마지막 지침으로.
 *
 * 계량기는 앞자리가 거의 그대로라 5309.2 → 5312.4 처럼 뒤만 바뀝니다.
 * 그래서 뭔가 채워 두면 고칠 자릿수가 줄어듭니다. 무엇을 채우느냐가
 * 문제인데, 마지막 지침을 그대로 두면 그동안 쓴 만큼 늘 모자랍니다.
 * 최근 사용 속도로 지금까지 밀어 두면 실제에 훨씬 가깝습니다 — 2026년 10월에
 * 그때까지의 기록 54건으로 되짚어 보니 평균 오차가 8.4 에서 4.2 kWh 로
 * 절반이 되었습니다.
 *
 * 시계를 따라 스스로 바뀌지는 않습니다. 열 때와 「지금 시각」 을 누를 때만
 * 계산합니다 — 값을 넣는 중에 칸의 숫자가 저절로 움직이면 곤란합니다.
 *
 * 포커스할 때 전체를 선택하지는 않습니다 — 그러면 다시 다 쳐야 해서
 * 미리 채운 보람이 없어집니다. 커서는 브라우저가 놓는 대로 둡니다.
 */
function prefill(at) {
    const guess = Analyze.readingAt(props.readings, props.rate, at);
    if (guess == null) {
        value.value =
            props.lastReading == null ? "" : String(props.lastReading);
        guessed.value = false;
        return;
    }
    value.value = guess.toFixed(1);
    /* 마지막 기록과 사실상 같으면(방금 넣었을 때) 예상이라 할 것이 없습니다 */
    guessed.value = Math.abs(guess - props.lastReading) >= 0.05;
}

/** 칸을 고치기 시작하면 그 값은 더 이상 앱의 것이 아닙니다 */
function onEdit() {
    touched.value = true;
    guessed.value = false;
}

/* 앱이 채운 시각. 칸이 아직 이 값이면 사용자는 "지금" 을 뜻합니다 —
   탭을 열어 둔 채 몇 시간 뒤에 넣어도 연 시각으로 기록되지 않게 합니다. */
let stamped = {};
function stampNow() {
    const now = new Date();
    date.value = fmt.dateInput(now);
    time.value = fmt.timeInput(now);
    stamped = { date: date.value, time: time.value };
    return now;
}
const isStamped = () =>
    date.value === stamped.date && time.value === stamped.time;

function setNow() {
    const now = stampNow();
    /* 「지금 시각」 은 다시 시작하겠다는 뜻이므로 고쳐 둔 값도 새로 채웁니다 */
    touched.value = false;
    prefill(now);
}

function onVisible() {
    if (document.visibilityState !== "visible" || !isStamped()) return;
    const now = stampNow();
    if (!touched.value) prefill(now);
}
onMounted(() => {
    setNow();
    document.addEventListener("visibilitychange", onVisible);
});
onUnmounted(() => document.removeEventListener("visibilitychange", onVisible));

/* 기록이 늘거나 달을 옮기면 채운 값도 따라갑니다.
   기준은 칸에 적힌 시각입니다 — 지금 시각으로 잡으면 사용자가 적어 둔
   과거 시각과 어긋난 값이 들어갑니다. */
watch(
    /* getter 를 따로 넘깁니다. () => [a, b] 로 묶으면 매번 새 배열이라
       값이 그대로여도 30초마다 돌아갑니다 (화면 시계가 그만큼 뜁니다). */
    [() => props.lastReading, () => props.rate, () => props.monthKey],
    () => {
        if (touched.value) return;
        prefill(toDate(date.value, time.value) ?? new Date());
    },
);

/* 달이 바뀌거나 「이전 달에서 가져오기」로 값이 들어오면 칸도 따라갑니다 */
watch(
    () => props.base,
    (v) => {
        baseInput.value = v;
    },
);

function commitBase() {
    if (!allowClosed(props.monthKey, "기준값을 바꿀까요?")) {
        baseInput.value = props.base; // 그만두었으면 칸도 되돌려 놓습니다
        return;
    }
    /* 비워 두면 지우겠다는 뜻입니다. 그 밖에 읽을 수 없는 것은 되돌립니다 —
       예전에는 오타 하나로 기준값이 조용히 지워졌습니다. */
    const text = String(baseInput.value ?? "").trim();
    if (!text) {
        store.setBase(props.monthKey, null);
        return;
    }
    const v = parseReading(text);
    if (v == null) {
        alert("04번 값은 0 이상의 숫자로 적어 주세요. (예: 5138.1)");
        baseInput.value = props.base;
        return;
    }
    store.setBase(props.monthKey, v);
}

/** 시각칸을 벗어나면 "1430" 같은 입력을 "14:30" 으로 정리해서 보여 줍니다 */
function normalizeTime() {
    const t = parseTime(time.value);
    if (t) time.value = t;
}

/**
 * 마감된 달을 건드릴 때만 한 번 묻습니다. 진행 중인 달은 그냥 지나갑니다.
 * 되돌리지 못하게 막는 것이 아니라, 지금 무엇을 하는지 알리는 것입니다.
 */
function allowClosed(key, question) {
    const notice = Period.closedNotice(key, new Date());
    if (!notice) return true;
    return confirm(`${notice}\n\n${question}`);
}

/**
 * 기록하기 전에 되짚어 볼 것들을 모아 한 번만 묻습니다.
 *
 * 사유마다 따로 물으면 팝업이 연달아 떠서 읽지 않고 넘기게 됩니다.
 * 어느 것도 막지는 않습니다 — 둘 다 실제로 그럴 수 있는 일입니다.
 * 마감된 달이라도 마지막 지침을 나중에 채워 넣는 일이 있고,
 * 지침이 줄어드는 것도 계량기 교체나 자릿수 넘침이면 맞는 값입니다.
 *
 * 어느 달인지는 화면이 아니라 적어 넣은 날짜가 정합니다 — 마감된 달을 보며
 * 오늘 값을 넣으면 이번 달로 들어가고, 그 반대도 마찬가지입니다.
 */
function confirmAdd(at, v) {
    const key = Period.keyOf(at);
    const reasons = [];

    const closed = Period.closedNotice(key, new Date());
    if (closed) reasons.push(closed);

    const prev = store.readingBefore(key, at);
    const floor = prev ? prev.v : store.month(key).base;
    if (floor != null && v < floor) {
        const what = prev
            ? `직전 기록(${fmt.dateTime(prev.t)} · ${fmt.kwh(prev.v)})`
            : `기준값(${fmt.kwh(floor)})`;
        reasons.push(
            `입력하신 ${fmt.kwh(v)} 이(가) ${what}보다 작습니다.\n` +
                "계량기는 거꾸로 돌지 않으니 07번 값을 잘못 보신 게 아닌지 확인해 주세요.",
        );
    }

    if (!reasons.length) return true;
    return confirm(reasons.join("\n\n") + "\n\n그래도 이대로 기록할까요?");
}

function add() {
    /* 화면이 내내 보였으면(데스크톱) 다시 보일 일이 없습니다 — 넣는 순간에 맞춥니다 */
    if (isStamped()) stampNow();
    const at = toDate(date.value, time.value);
    const v = parseReading(value.value);

    if (!at) {
        alert(
            "측정 일시를 확인하세요. 시각은 24시간제로 적습니다. (예: 14:30)",
        );
        return;
    }
    if (v == null) {
        alert("07번 값을 0 이상의 숫자로 적어 주세요. (예: 5150.2)");
        return;
    }
    if (!confirmAdd(at, v)) return;

    const key = store.addReading(at, v);
    touched.value = false; // 다음 입력은 앱이 다시 채웁니다
    emit("go", key);
}

/**
 * 이전 달 마지막 지침을 이번 달 기준값으로 옮겨 적습니다.
 * 검침이 끝나면 전월 끝 지침이 곧 이번 달 시작점이라 손으로 옮길 필요가 없습니다.
 */
function carry() {
    const prevKey = Period.shift(props.monthKey, -1);
    const prev = store.readings(prevKey);
    if (!prev.length) {
        alert(`이전 달(${Period.label(prevKey)}) 기록이 없습니다.`);
        return;
    }
    if (!allowClosed(props.monthKey, "기준값을 이전 달 값으로 바꿀까요?")) {
        return;
    }
    store.setBase(props.monthKey, prev[prev.length - 1].v);
}
</script>

<template>
    <section class="card">
        <h2>입력</h2>
        <!-- 기준값은 달마다 한 번만 넣으면 됩니다. 매일 쓰는 것은 07번 뿐인데
             이 줄이 늘 펼쳐져 있어 입력칸까지 가는 길이 길었습니다.
             아직 넣지 않았으면 펴 두고, 넣은 뒤에는 접어 값만 보여 줍니다. -->
        <details
            class="baseline fold"
            :open="baseOpen"
            @toggle="baseOpen = $event.target.open"
        >
            <summary>
                04번 · 전월 누적 지침
                <b v-if="base != null">{{ fmt.kwh(base) }}</b>
                <em v-else>아직 없음</em>
            </summary>
            <div class="row">
                <div class="field">
                    <label for="inBase">기준값 (전월 마지막 지침)</label>
                    <input
                        id="inBase"
                        v-model="baseInput"
                        type="text"
                        inputmode="decimal"
                        autocomplete="off"
                        placeholder="예: 5138.1"
                        @change="commitBase"
                    />
                </div>
                <button @click="carry">이전 달에서 가져오기</button>
            </div>
        </details>
        <div class="row">
            <div class="field">
                <label for="inDate">측정 일시 <em>시각은 24시간제</em></label>
                <div class="datetime">
                    <input id="inDate" v-model="date" type="date" />
                    <input
                        v-model="time"
                        class="time"
                        type="text"
                        placeholder="14:30"
                        inputmode="numeric"
                        maxlength="5"
                        autocomplete="off"
                        aria-label="측정 시각 (24시간제)"
                        @blur="normalizeTime"
                        @keydown.enter="add"
                    />
                    <!-- 날짜·시각을 바꾸는 버튼이라 그 옆에 둡니다. 지침칸 아래에
                         있으면 무엇에 대한 버튼인지 눈으로 이어지지 않습니다. -->
                    <button title="지금 시각으로" @click="setNow">지금</button>
                </div>
            </div>
            <div class="field">
                <label for="inValue">
                    07번 · 현재 누적 지침 <em v-if="guessed">· 예상</em>
                </label>
                <input
                    id="inValue"
                    v-model="value"
                    :class="{ guess: guessed }"
                    type="text"
                    inputmode="decimal"
                    autocomplete="off"
                    placeholder="예: 5150.2"
                    @input="onEdit"
                    @keydown.enter="add"
                />
            </div>
            <button class="primary" @click="add">기록 추가</button>
        </div>
        <div v-if="goesElsewhere" class="hint elsewhere">
            <!-- 태그와 조사 사이에 줄바꿈이 들어가면 "09월분 에" 처럼
                 빈칸이 생깁니다. 붙여 씁니다. -->
            적어 넣은 날짜가 <b>{{ Period.label(goesElsewhere) }}</b
            >에 속합니다 — 지금 보고 있는 달이 아니라 그쪽으로 들어갑니다.
        </div>
        <div class="hint">
            <template v-if="guessed"
                >흐린 숫자는 최근 사용 속도로 낸 예상값입니다 — 계량기를 보고
                고쳐 주세요. </template
            >07번 값만 넣으면 사용량 · 요금 · 예측이 자동 계산됩니다. 날짜가
            검침일 이후면 다음 달로 자동 분류됩니다.
        </div>
    </section>
</template>
