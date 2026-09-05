<script setup>
/**
 * 측정 기록 표. 마지막 줄은 최신이라 강조하고,
 * 지침이 줄어든 줄은 오타를 바로 찾을 수 있게 빨갛게 표시합니다.
 * 단위는 머리글에 한 번만 적어 숫자 열이 자리를 맞춰 읽히도록 합니다.
 */
import { computed, ref, watch } from "vue";
import { fmt } from "../util.js";
import { Period } from "../calc.js";
import { useMeterStore } from "../stores/meter.js";

const props = defineProps({
    monthKey: { type: String, required: true },
    rows: { type: Array, required: true },
});

const store = useMeterStore();

/**
 * 화면에는 최신이 맨 위입니다.
 *
 * 계산은 시간순이어야 합니다 — 직전 기록과의 차이를 내기 때문입니다. 그래서
 * 뒤집는 것은 보여 줄 때뿐입니다. 계량기 앞에서 가장 잦은 일이 "방금 넣은
 * 값이 제대로 들어갔나" 확인하는 것인데, 시간순이면 그것을 보려고 표
 * 끝까지 내려가야 했습니다.
 */
const newestFirst = computed(() => [...props.rows].reverse());

/** 최신 기록 — 뒤집어도 어느 것이 마지막인지 알 수 있게 id 로 짚습니다 */
const latestId = computed(() => props.rows.at(-1)?.id);

/**
 * 한 검침월이 다 차면 기록이 여든 줄쯤 됩니다. 폰에서 여덟 화면이 넘게
 * 늘어져서, 아래 단추까지 가려면 한참 밀어야 했습니다. 최근 것만 펴 두고
 * 나머지는 눌러서 봅니다.
 *
 * 여섯인 것은 요즘 하루에 세 번 — 오전·오후·밤 — 적기 때문입니다.
 * 딱 이틀치라 어제 같은 시간대가 바로 아래 줄에 섭니다. 계량기 앞에서
 * 방금 넣은 값 다음으로 자주 보는 것이 "어제 이맘때보다 많이 썼나" 라서요.
 * 다섯이면 어제 오전이 잘려서, 비교하려면 결국 펴야 합니다.
 */
const SHOWN = 6;
const expanded = ref(false);
const visible = computed(() =>
    expanded.value ? newestFirst.value : newestFirst.value.slice(0, SHOWN),
);
const hiddenCount = computed(() => Math.max(0, props.rows.length - SHOWN));

/**
 * 접힌 자리에 숨은, 지침이 줄어든 줄의 수.
 *
 * 현황 카드가 "아래 표에서 빨갛게 표시된 줄을 확인하라" 고 안내하는데,
 * 잘못 넣은 값은 대개 한참 전 것이라 접힌 자리에 있습니다. 그러면 안내를
 * 보고 표를 봐도 빨간 줄이 하나도 없어 어디를 고치라는 것인지 알 수
 * 없습니다. 그래서 펴는 단추가 "여기 들어 있다" 고 말합니다.
 */
const hiddenBad = computed(
    () =>
        newestFirst.value
            .slice(SHOWN)
            .filter((r) => r.delta != null && r.delta < 0).length,
);

/* 달을 옮기면 다시 접습니다. 그러지 않으면 한 달을 펴 본 것이 다음 달까지
   따라와서, 기록이 적은 달도 괜히 길게 펼쳐집니다. */
watch(
    () => props.monthKey,
    () => {
        expanded.value = false;
    },
);

/** 마감된 달일 때만 앞에 붙는 한 줄. 진행 중인 달은 빈 문자열이라 그냥 지나갑니다. */
function closedNotice() {
    const notice = Period.closedNotice(props.monthKey, new Date());
    return notice ? `${notice}\n\n` : "";
}

/**
 * 진행 중인 달은 묻지 않고 바로 지웁니다 — 잘못 본 값을 지우는 일이 잦아서,
 * 매번 물으면 성가시기만 합니다. 마감된 달은 이야기가 달라 한 번 받습니다.
 */
function removeReading(row) {
    const notice = closedNotice();
    if (
        notice &&
        !confirm(`${notice}${fmt.dateTime(row.t)} 기록을 지울까요?`)
    ) {
        return;
    }
    store.removeReading(props.monthKey, row.id);
}

function clearMonth() {
    if (
        !confirm(
            `${closedNotice()}${Period.label(props.monthKey)} 기록을 모두 지웁니다. 계속할까요?`,
        )
    ) {
        return;
    }
    store.clearMonth(props.monthKey);
}

function clearAll() {
    if (
        !confirm(
            "저장된 모든 달의 기록을 삭제합니다. 되돌릴 수 없습니다. 계속할까요?",
        )
    )
        return;
    store.clearAll();
}
</script>

<template>
    <section class="card">
        <h2>측정 기록</h2>
        <!-- 기록이 없으면 머리글만 남은 표가 자리를 차지합니다. 그때는
             안내 한 줄로 갈음합니다. -->
        <div v-if="rows.length" class="scroll">
            <table class="records">
                <thead>
                    <tr>
                        <th scope="col">일시</th>
                        <th scope="col">07번</th>
                        <th scope="col">누적 사용량 <em>kWh</em></th>
                        <th scope="col">구간 사용량 <em>kWh</em></th>
                        <th scope="col">경과</th>
                        <th scope="col">평균 전력 <em>kW</em></th>
                        <th scope="col">24h 환산 <em>kWh/일</em></th>
                        <th scope="col"><span class="sr">삭제</span></th>
                    </tr>
                </thead>
                <tbody>
                    <tr
                        v-for="r in visible"
                        :key="r.id"
                        :class="{
                            last: r.id === latestId && rows.length > 1,
                            bad: r.delta != null && r.delta < 0,
                        }"
                    >
                        <td>{{ fmt.dateTime(r.t) }}</td>
                        <td>{{ fmt.kwh(r.v) }}</td>
                        <td>{{ r.used == null ? "-" : fmt.kwh(r.used) }}</td>
                        <td>
                            {{ r.delta == null ? "-" : fmt.signed(r.delta) }}
                        </td>
                        <td>
                            {{
                                r.elapsed == null
                                    ? "-"
                                    : fmt.duration(r.elapsed)
                            }}
                        </td>
                        <td>
                            {{ r.power == null ? "-" : r.power.toFixed(3) }}
                        </td>
                        <td>
                            {{ r.perDay == null ? "-" : fmt.kwh(r.perDay) }}
                        </td>
                        <td class="x">
                            <!-- 화면에는 ✕ 하나지만, 소리로 듣는 사람에게는
                                 스물몇 개가 모두 같은 글자로만 들립니다.
                                 어느 기록을 지우는 단추인지 적어 둡니다. -->
                            <button
                                :title="`${fmt.dateTime(r.t)} 기록 삭제`"
                                :aria-label="`${fmt.dateTime(r.t)} · ${fmt.kwh(r.v)} 기록 삭제`"
                                @click="removeReading(r)"
                            >
                                ✕
                            </button>
                        </td>
                    </tr>
                </tbody>
            </table>
        </div>
        <div v-else class="empty">
            기록이 없습니다. 위에서 07번 값을 입력하세요.
        </div>
        <button
            v-if="hiddenCount && !expanded"
            class="more"
            @click="expanded = true"
        >
            이전 기록 {{ hiddenCount }}건 더 보기<span
                v-if="hiddenBad"
                class="bad-hint"
            >
                · 줄어든 기록 {{ hiddenBad }}곳</span
            >
        </button>
        <!-- 숨길 것이 없으면 접을 것도 없습니다 — 눌러도 아무 일이 없는
             단추를 남겨 두지 않습니다 (펴 둔 채로 기록을 지워 SHOWN 아래로
             내려간 때). -->
        <button
            v-else-if="expanded && hiddenCount"
            class="more"
            @click="expanded = false"
        >
            최근 {{ SHOWN }}건만 보기
        </button>
        <div class="actions">
            <!-- 지울 것이 없으면 버튼도 내놓지 않습니다 -->
            <button v-if="rows.length" class="danger" @click="clearMonth">
                이 달 기록 초기화
            </button>
            <button class="danger" @click="clearAll">전체 초기화</button>
        </div>
    </section>
</template>
