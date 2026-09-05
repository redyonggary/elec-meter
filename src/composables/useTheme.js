/**
 * 화면 밝기 — 시스템 따름(기본) · 밝게 · 어둡게.
 *
 * 시스템만 따라가도 대개 맞지만, 낮에도 어두운 화면이 편할 때가 있고
 * 그 반대도 있어서 손으로 고를 수 있게 둡니다. 고르지 않으면 예전처럼
 * 시스템을 그대로 따릅니다 — 기본값은 "자동" 입니다.
 *
 * 고른 값은 이 기기에만 남깁니다. elec-data.json 은 계량 기록을 담는
 * 곳이지 화면 취향을 담는 곳이 아니고, 맥과 폰의 취향이 다를 수 있습니다.
 *
 * 실제 색은 CSS 가 정합니다. 여기서는 <html> 에 data-theme 만 붙이고,
 * "자동" 일 때는 아예 붙이지 않아 미디어쿼리가 그대로 일하게 둡니다.
 */
import { ref, watch } from "vue";

const KEY = "elecMeterTheme";
const MODES = ["auto", "light", "dark"];

export const THEME_LABEL = { auto: "자동", light: "밝게", dark: "어둡게" };

/** 사파리 사생활 보호 모드처럼 저장소를 막아 둔 곳에서도 앱은 떠야 합니다 */
function readStored() {
    try {
        const v = localStorage.getItem(KEY);
        return MODES.includes(v) ? v : "auto";
    } catch {
        return "auto";
    }
}

const mode = ref(readStored());

function apply(v) {
    const root = document.documentElement;
    if (v === "auto") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", v);
}
apply(mode.value);

watch(mode, (v) => {
    apply(v);
    try {
        localStorage.setItem(KEY, v);
    } catch {
        /* 저장하지 못해도 이번 창에서는 그대로 씁니다 */
    }
});

export function useTheme() {
    /** 자동 → 밝게 → 어둡게 → 자동. 버튼 하나로 셋을 돌립니다. */
    const cycle = () => {
        mode.value = MODES[(MODES.indexOf(mode.value) + 1) % MODES.length];
    };
    return { mode, cycle };
}
