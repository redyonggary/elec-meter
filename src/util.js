/**
 * 공용 유틸 — 시간 단위, 표시 형식, 24시간제 파싱.
 * 요금 규칙 같은 도메인 지식은 두지 않습니다. 여기가 의존성 맨 아래층이라
 * 도메인이 섞이면 calc.js 와 규칙이 두 군데로 갈라집니다.
 */

export const DAY_MS = 86400000;
export const HOUR_MS = 3600000;

export const pad = (n) => String(n).padStart(2, "0");

/**
 * 기록 식별자. 삭제 대상을 짚는 데만 씁니다.
 * 시간 기반이라 정렬해도 입력 순서가 대체로 보존됩니다.
 */
export const uid = () =>
    Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

export const fmt = {
    won: (n) => Math.round(n).toLocaleString("ko-KR") + "원",

    /**
     * 산출 내역용 — 원 미만이 있으면 소수 첫째 자리까지 (9,075.5원).
     *
     * 계절이 섞인 달은 구간 금액이 877.42 · 9,075.50 처럼 원 미만을 달고 나옵니다.
     * won 으로 반올림해 찍으면 줄을 더한 값이 고지서 금액보다 1원 커져서
     * (877 + 723 은 맞지만 9,076 + 17,320 … 은 56,996) 어디서 틀렸는지
     * 찾게 됩니다. 소수를 보여 주면 56,995.8 이 56,995 로 절사되는 것이
     * 그대로 보입니다. 청구 금액 자체는 언제나 won 으로 찍습니다.
     */
    wonDetail: (n) => {
        const v = Math.round(n * 10) / 10;
        return (
            v.toLocaleString("ko-KR", {
                minimumFractionDigits: Number.isInteger(v) ? 0 : 1,
                maximumFractionDigits: 1,
            }) + "원"
        );
    },

    kwh: (n) => n.toFixed(1),

    /**
     * 증감 표시 — 늘었으면 +를 붙입니다 (+2.8 / -100.0 / 0.0).
     * 문자열 앞에 '+'를 그냥 붙이면 음수가 "+-100.0" 이 됩니다.
     */
    signed: (n) => (n > 0 ? "+" : "") + n.toFixed(1),

    /** 3/15 */
    date: (d) => `${d.getMonth() + 1}/${d.getDate()}`,

    /** 03-15 14:30 */
    dateTime: (v) => {
        const d = new Date(v);
        return (
            `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
            `${pad(d.getHours())}:${pad(d.getMinutes())}`
        );
    },

    /** 2026-03-15 14:30 */
    stamp: (iso) => {
        if (!iso) return "-";
        const d = new Date(iso);
        return (
            `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
            `${pad(d.getHours())}:${pad(d.getMinutes())}`
        );
    },

    /** <input type="date"> 용 — 2026-08-23 */
    dateInput: (d) =>
        `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,

    /** 시각 입력칸용 — 24시간제 14:30 */
    timeInput: (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`,

    /** 경과 시간을 분·시간·일 중 읽기 좋은 단위로 (10분과 3일을 같은 단위로 쓰면 안 읽힙니다) */
    duration: (ms) => {
        const h = ms / HOUR_MS;
        if (h < 1) return Math.round(ms / 60000) + "분";
        if (h < 48) return h.toFixed(1) + "시간";
        return (h / 24).toFixed(1) + "일";
    },
};

/**
 * 사용자가 친 시각을 24시간제 "HH:MM" 으로 정규화합니다.
 * 형식이 아니면 null. 브라우저 로케일과 무관하게 항상 24시간제입니다.
 *
 *   "14:30" "14.30" "1430" "930" → 14:30 / 09:30
 *   "14" "9"                     → 14:00 / 09:00
 */
export function parseTime(text) {
    const s = String(text ?? "").trim();
    if (!s) return null;

    const m =
        s.match(/^(\d{1,2})\s*[:.]\s*(\d{1,2})$/) || // 14:30 · 9.5
        s.match(/^(\d{1,2})(\d{2})$/) || // 1430 · 930
        s.match(/^(\d{1,2})$/); // 14
    if (!m) return null;

    const h = Number(m[1]);
    const min = m[2] === undefined ? 0 : Number(m[2]);
    if (h > 23 || min > 59) return null;
    return `${pad(h)}:${pad(min)}`;
}

/**
 * 칸에 적힌 것을 계량기 지침으로 읽습니다. 지침이 될 수 없으면 null.
 *
 * parseFloat 에 NaN 검사만 붙이면 두 가지가 새어 들어옵니다.
 *
 *   "Infinity" · "1e400"  NaN 이 아니라 그대로 통과합니다. 그런데 JSON 에는
 *                         무한대가 없어서 저장하는 순간 null 로 바뀝니다 —
 *                         기록이 파일 안에서 소리 없이 망가지고, 되읽으면
 *                         사용량이 음수가 됩니다. 되돌릴 방법도 없습니다.
 *   "-5309.2"             계량기는 음수를 가리키지 않습니다.
 *
 * 유한한 0 이상만 통과시키면 둘 다 여기서 걸립니다.
 */
export function parseReading(text) {
    const v = parseFloat(text);
    return Number.isFinite(v) && v >= 0 ? v : null;
}

/** 날짜칸("2026-08-23")과 시각칸을 합쳐 Date 로. 둘 중 하나라도 비면 null. */
export function toDate(dateText, timeText) {
    const time = parseTime(timeText);
    if (!dateText || !time) return null;
    const [y, mo, d] = dateText.split("-").map(Number);
    const [h, mi] = time.split(":").map(Number);
    if (!y || !mo || !d) return null;
    return new Date(y, mo - 1, d, h, mi, 0, 0);
}

/**
 * 저장·내보내기 공통 직렬화.
 * 들여쓰기 4칸, 끝에 개행 하나 — 저장 경로마다 형식이 갈리면
 * 같은 데이터인데도 파일 전체가 바뀐 것처럼 보입니다.
 */
export const toJsonText = (data) => JSON.stringify(data, null, 4) + "\n";

/** 'YYYY-MM' 부터 기준 시각까지 지난 개월 수. 형식이 아니면 null. */
export function monthsSince(yyyymm, now = new Date()) {
    const m = /^(\d{4})-(\d{2})$/.exec(String(yyyymm ?? "").trim());
    if (!m) return null;
    return (
        (now.getFullYear() - Number(m[1])) * 12 +
        (now.getMonth() + 1 - Number(m[2]))
    );
}

/** 텍스트를 파일로 내려받기 */
export function download(text, name, type = "application/json") {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
