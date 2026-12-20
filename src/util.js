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
     * 산출 내역용 — 원 미만이 있으면 언제나 소수 두 자리 (9,075.50원).
     *
     * 계절이 섞인 달은 구간 금액이 877.42 · 9,075.50 처럼 원 미만을 달고 나옵니다.
     * won 으로 반올림해 찍으면 줄을 더한 값이 청구 금액보다 1원 커져서
     * (9,076 + 17,320 … = 56,996, 청구는 56,995) 어디서 틀렸는지 찾게 됩니다.
     *
     * 한 자리로는 모자랐습니다. 2,331.99 가 2,332.0 이 되어 정수처럼 찍히면 같은
     * 일이 납니다 — 7·9월분 1~900 kWh 에서 22건이었습니다. 원 미만이 있는지는
     * 반올림하기 전 값으로 정하고(찌꺼기 1e-6 은 정수로 봅니다), 있으면 두 자리를
     * 다 보여 줍니다. 청구 금액 자체는 언제나 won 으로 찍습니다.
     */
    wonDetail: (n) => {
        const whole = Math.abs(n - Math.round(n)) < 1e-6;
        return (
            (whole
                ? Math.round(n).toLocaleString("ko-KR")
                : n.toLocaleString("ko-KR", {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                  })) + "원"
        );
    },

    kwh: (n) => n.toFixed(1),

    /**
     * 증감 표시 — 늘었으면 +를 붙입니다 (+2.8 / -100.0 / 0.0).
     * 문자열 앞에 '+'를 그냥 붙이면 음수가 "+-100.0" 이 됩니다.
     */
    signed: (n) => (n > 0 ? "+" : "") + n.toFixed(1),

    /*
     * 날짜는 화면 어디서나 "3/15" 한 가지로 씁니다. 시각이 붙으면 "3/15 14:30",
     * 해가 필요하면 "2026/3/15 14:30". 예전에는 같은 화면에 "7/15 ~ 8/14" 와
     * "08-14 23:59" 와 "2026-09-15 07:45" 가 섞여 있었습니다.
     */

    /** 3/15 */
    date: (d) => `${d.getMonth() + 1}/${d.getDate()}`,

    /** 3/15 14:30 */
    dateTime: (v) => {
        const d = new Date(v);
        return `${fmt.date(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    },

    /** 2026/3/15 14:30 */
    stamp: (iso) => {
        if (!iso) return "-";
        const d = new Date(iso);
        return `${d.getFullYear()}/${fmt.dateTime(d)}`;
    },

    /** <input type="date"> 용 — 2026-08-23 */
    dateInput: (d) =>
        `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,

    /** 시각 입력칸용 — 24시간제 14:30 */
    timeInput: (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`,

    /**
     * 경과 시간을 분·시간·일 중 읽기 좋은 단위로 (10분과 3일을 같은 단위로 쓰면 안 읽힙니다).
     * 단위는 찍을 숫자(반올림한 값)로 고릅니다 — 반올림 전 값으로 고르면
     * 59.7분이 "60분", 47.96시간이 "48.0시간" 으로 나옵니다.
     */
    duration: (ms) => {
        const min = Math.round(ms / 60000);
        if (min < 60) return min + "분";
        const h = Math.round((ms / HOUR_MS) * 10) / 10;
        if (h < 48) return h.toFixed(1) + "시간";
        return (ms / DAY_MS).toFixed(1) + "일";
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
 * 숫자 꼴(5309.2 · 5309 · .5)만 통과시키면 둘 다 여기서 걸립니다. 앞부분만
 * 읽지도 않습니다 — 그러면 "5150,2"(쉼표 오타)가 5150, "5,150.2" 가 5 로 경고
 * 없이 저장됩니다.
 */
export function parseReading(text) {
    const s = String(text ?? "").trim();
    const v = /^(\d+\.?\d*|\.\d+)$/.test(s) ? Number(s) : NaN;
    return Number.isFinite(v) ? v : null; // 자릿수가 넘치면 Infinity 가 됩니다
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
