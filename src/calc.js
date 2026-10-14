/**
 * 도메인 계산 — 검침 기간, 계절 분할, 사용량 추정, 요금, 전망, 기록 분석.
 *
 * DOM 도 저장소도 모릅니다. 전부 입력만 보고 답을 내므로 브라우저 없이
 * 그대로 실행해 검증할 수 있습니다. 요금 규칙을 손볼 때는 이 파일과
 * config.js 만 보면 됩니다.
 */
import { CONFIG } from "./config.js";
import { DAY_MS, HOUR_MS, pad } from "./util.js";

/* ============================================================
 * 검침 기간
 *   "2026-09" = 2026년 9월분 = 8/15 00:00 ~ 9/15 00:00
 * ============================================================ */
export const Period = {
    /**
     * 측정 일시가 속하는 검침월 키.
     * 8/20 은 9월분입니다 — 검침일(15일) 이후는 다음 달 청구분이기 때문입니다.
     */
    keyOf(date) {
        let y = date.getFullYear();
        let m = date.getMonth();
        if (date.getDate() >= CONFIG.meterDay) {
            m++;
            if (m > 11) {
                m = 0;
                y++;
            }
        }
        return `${y}-${pad(m + 1)}`;
    },

    /**
     * 키 → { start, end }. end 는 미포함(다음 기간의 시작).
     * 키가 "마감하는 달"을 가리키므로 시작은 한 달 앞(m - 2)입니다.
     */
    of(key) {
        const [y, m] = key.split("-").map(Number);
        return {
            start: new Date(y, m - 2, CONFIG.meterDay, 0, 0, 0),
            end: new Date(y, m - 1, CONFIG.meterDay, 0, 0, 0),
        };
    },

    /** n 개월 앞뒤로 이동한 키 */
    shift(key, n) {
        const [y, m] = key.split("-").map(Number);
        const d = new Date(y, m - 1 + n, 1);
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
    },

    /* "2026년 9월분". 앞의 0 을 떼는 것은 이 말이 표에만 쓰이는 것이 아니라
       "…09월분에 속합니다" 처럼 문장 안에도 들어가기 때문입니다 —
       한국어로 달을 부를 때 0 을 붙이지 않습니다. */
    label(key) {
        const [y, m] = key.split("-");
        return `${y}년 ${Number(m)}월분`;
    },

    /**
     * 검침이 끝난 달인가.
     *
     * 마감된 달을 건드릴 때 한 번 확인을 받는 데 씁니다. 고지서가 이미
     * 나왔거나 나올 참이라, 지금 와서 고치면 실제 청구와 어긋납니다.
     * 다만 마감 직후에 마지막 지침을 채워 넣는 일도 있어 막지는 않습니다.
     */
    isClosed(key, now) {
        return now >= this.of(key).end;
    },

    /**
     * 마감된 달을 건드릴 때 앞에 붙이는 한 줄. 끝나지 않았으면 빈 문자열.
     *
     * 입력·삭제·초기화가 저마다 같은 문장을 지어내고 있었습니다. 한 곳에서
     * 만들지 않으면 언제고 화면마다 다른 말을 하게 됩니다.
     */
    closedNotice(key, now) {
        return this.isClosed(key, now)
            ? `${this.label(key)}은 검침이 끝난 달입니다.`
            : "";
    },
};

/* ============================================================
 * 계절 분할
 *   검침 기간이 하계와 일반에 걸치면 경계에서 잘라 구간으로 나눕니다.
 * ============================================================ */
export const Season = {
    isSummerMonth(monthIndex) {
        return CONFIG.summerMonths.includes(monthIndex + 1);
    },

    /** 화면에 쓰는 계절 이름. 카드마다 따로 적으면 언젠가 서로 다르게 부릅니다. */
    label(summer) {
        return summer ? "하계" : "일반";
    },

    /**
     * fromYear ~ toYear 해마다 하계가 시작·종료되는 시각들.
     * 검침 기간이 연말을 넘으면(12/15 ~ 1/15) 두 해의 경계가 모두 필요합니다.
     */
    boundaries(fromYear, toYear) {
        const first = Math.min(...CONFIG.summerMonths);
        const last = Math.max(...CONFIG.summerMonths);
        const out = [];
        for (let y = fromYear; y <= toYear; y++) {
            out.push(new Date(y, first - 1, 1, 0, 0, 0)); // 하계 시작
            out.push(new Date(y, last, 1, 0, 0, 0)); // 하계 종료
        }
        return out;
    },

    /**
     * [start, end) 를 계절 경계에서 잘라 구간 배열로.
     * 경계가 없으면 통째로 한 구간이므로 결과는 항상 1개 이상입니다.
     */
    split(start, end) {
        const inner = this.boundaries(start.getFullYear(), end.getFullYear())
            .filter((b) => b > start && b < end)
            .sort((a, b) => a - b);

        const points = [start, ...inner, end];
        const segs = [];
        for (let i = 0; i < points.length - 1; i++) {
            segs.push({
                from: points[i],
                to: points[i + 1],
                summer: this.isSummerMonth(points[i].getMonth()),
                days: (points[i + 1] - points[i]) / DAY_MS,
                kwh: 0,
            });
        }
        return segs;
    },
};

/* ============================================================
 * 사용량 추정
 *   측정 기록 사이는 선형 보간. 마지막 기록 이후는 주어진 속도로 외삽.
 * ============================================================ */
export const Usage = {
    /**
     * "그 시각의 계량기 지침은 얼마였나" 를 답하는 함수를 만듭니다.
     *
     * 기록과 기록 사이는 그 구간을 일정한 속도로 썼다고 보고 선형 보간합니다.
     * 기간 시작점은 전월 지침(base)으로 고정해 두므로 기록이 하나만 있어도 됩니다.
     *
     * @param rate 마지막 기록 이후에 적용할 사용 속도(kW).
     *             null 이면 외삽하지 않고 마지막 값을 유지합니다(현재까지 집계).
     *             값을 주면 마감 시점까지 밀어 봅니다(예측).
     */
    interpolator(base, readings, period, rate = null) {
        const pts = [{ t: period.start.getTime(), v: base }].concat(
            readings.map((r) => ({ t: new Date(r.t).getTime(), v: r.v })),
        );
        const last = pts[pts.length - 1];

        return (ms) => {
            if (ms <= pts[0].t) return pts[0].v;
            if (ms >= last.t) {
                return rate == null
                    ? last.v
                    : last.v + (rate * (ms - last.t)) / HOUR_MS;
            }
            for (let i = 1; i < pts.length; i++) {
                if (ms <= pts[i].t) {
                    const a = pts[i - 1],
                        b = pts[i];
                    return a.v + ((b.v - a.v) * (ms - a.t)) / (b.t - a.t);
                }
            }
            return last.v;
        };
    },

    /**
     * 요금 계산에 쓸, 계절 구간마다 채운 사용량.
     *
     * 한전은 계량기의 정수 지침만 봅니다 — 계량기가 5138.1 을 가리켜도 고지서의
     * "당월 지침" 은 5138 입니다. 청구 kWh 는 floor(당월) − floor(전월) 이고,
     * 소수를 그대로 빼면 5138.1 − 4768.3 = 369.8 → 369 kWh 가 되어 고지서의
     * 370 kWh 와 어긋납니다.
     *
     * 그래서 전월 지침은 여기서 끊고, 당월 지침은 끊지 않은 채 넘깁니다 —
     * 마지막 끊기는 Bill.calc 이 총량에 한 번만 합니다. 당월 쪽까지 미리 끊으면
     * 마감까지 외삽할 때 출발점이 소수만큼 낮아져(5516.3 → 5516) 단계가 오르는
     * 시점을 늦게 잡습니다. 미래의 지침은 실제 값에서 밀어야 맞습니다.
     *
     * 총 사용량을 구간의 "일수 비율" 로 나눕니다. 기록의 실제 시각대로 나누지
     * 않습니다 — 우리 기록이 더 정확한데도 그렇습니다.
     *
     * 한전은 검침을 한 달에 한 번만 하므로 8월 후반에 몰아 썼는지 알 방법이
     * 없고, 그래서 시행세칙 제62조④·제63조① 이 "중간검침을 하지 않고 일수비례로
     * 안분" 하라고 정해 두었습니다. 실측대로 나누면 더운 8월분이 상위 단계로
     * 올라가 고지서보다 비싸집니다 — 2026년 9월분에서 7,470원 차이였습니다.
     *
     * 안분 비율은 검침기간 전체의 일수(예: 하계 17일 / 기타 14일)입니다.
     * 며칠이 지났는지와 무관합니다. 고지서가 그렇게 계산되므로, 달 중간에
     * 보는 "지금까지 기준 요금" 도 같은 비율이어야 마감까지 값이 튀지 않습니다.
     *
     * 끊기 전 값이 필요한 곳은 이 함수를 거치지 않습니다. 측정 기록 표는
     * 지침을 그대로 빼고, 지난달 같은 시점 비교(Analyze.usedAt)는
     * interpolator 를 직접 씁니다.
     */
    segments(base, readings, period, rate = null) {
        const segs = Season.split(period.start, period.end);
        const at = this.interpolator(base, readings, period, rate);
        const total = Math.max(0, at(period.end.getTime()) - Math.floor(base));
        const days = segs.reduce((a, s) => a + s.days, 0);
        for (const s of segs) {
            s.kwh = (total * s.days) / days;
        }
        return segs;
    },
};

/* ============================================================
 * 요금 계산
 * ============================================================ */

/**
 * 부동소수 찌꺼기 정리 — 소수 아홉째 자리에서 반올림합니다.
 *
 * 일수 비율로 나눴다 더하면 정확히 15,240 이어야 할 금액이 15,239.999999999998,
 * 정확히 21 이어야 할 사용량이 21.000000000000004 로 들어옵니다. 그대로 끊거나
 * 견주면 1원을 잃거나 단계가 하나 올라갑니다. 2026년 9월분 일수 비율에서 금액
 * 다섯 군데를, 다른 일수 분할에서 상한 정각의 단계 판정 열일곱 군데를 실제로
 * 찾았습니다. kWh·원 단위에 그보다 가는 끝수가 의미를 가질 일은 없습니다.
 */
const tidy = (v) => Math.round(v * 1e9) / 1e9;

/** 원 미만 절사 — 찌꺼기를 먼저 걷어 내야 1원을 잃지 않습니다. */
const floorWon = (v) => Math.floor(tidy(v));

export const Bill = {
    /** 가장 높은 단계 (0부터 셉니다 — 단계가 셋이면 2) */
    TOP_STAGE: CONFIG.baseFee.length - 1,

    tiersFor(summer) {
        return summer ? CONFIG.tiers.summer : CONFIG.tiers.normal;
    },

    /**
     * 그 구간에 적용할 누진 상한 — 일수 비율로 나눈 뒤 정수 kWh 로 반올림.
     *
     * 요금 계산과 「계절 구분」 표가 함께 씁니다. 각자 식을 두면 곱하는 순서만
     * 달라도(v·d/T 와 v·(d/T)) .5 경계에서 한쪽만 올라가, 기준값을 넣는 순간
     * 표의 상한이 바뀌어 보입니다.
     */
    tiersAt(summer, days, totalDays) {
        return this.tiersFor(summer).map((v) =>
            Math.round((v * days) / totalDays),
        );
    },

    /** 사용량이 속하는 누진 단계 (0·1·2 — 화면에는 +1 해서 1~3단계로 보입니다) */
    stageOf(kwh, tier) {
        if (kwh <= tier[0]) return 0;
        if (kwh <= tier[1]) return 1;
        return 2;
    },

    /**
     * 명세서에 찍을 단계별 내역 [{ stage, qty, rate, amount }].
     * 요금 합계도 이 내역을 더한 뒤 원 미만을 버려 냅니다 — 계산 경로를
     * 하나로 두어, 화면의 산출 줄과 청구액의 차이가 절사 몫뿐이게 합니다.
     */
    energyRows(kwh, tier) {
        const R = CONFIG.unitRate;
        const raw = [];
        if (kwh <= tier[0]) {
            raw.push([1, kwh, R[0]]);
        } else {
            raw.push([1, tier[0], R[0]]);
            if (kwh <= tier[1]) {
                raw.push([2, kwh - tier[0], R[1]]);
            } else {
                raw.push([2, tier[1] - tier[0], R[1]]);
                raw.push([3, kwh - tier[1], R[2]]);
            }
        }
        return raw.map(([stage, qty, rate]) => ({
            stage,
            qty,
            rate,
            amount: qty * rate,
        }));
    },

    /**
     * 구간 배열 → 청구 명세.
     *
     * 검침 기간이 하계와 일반에 걸치면 한전은 기본요금과 누진 상한을
     * 각 계절의 일수 비율로 나눠 적용합니다. 그래서 구간마다 weight 를
     * 곱한 상한으로 따로 계산한 뒤 합칩니다.
     *
     * 나눈 상한은 정수 kWh 로 반올림합니다(Bill.tiersAt). 시행세칙 제62조⑤2가는
     * "조정후의 단계별 요금적용전력량 = 별표1의 단계별 요금적용전력량 ×
     * (일수계산 대상일수 / 월력일수)" 라고만 정하고 끝수는 말하지 않는데,
     * 약관 제7조① 이 "계산단위 미만의 끝수는 계산단위 이하 첫째자리에서
     * 반올림" 하고 사용전력량의 계산단위를 1kWh 로 못박고 있습니다.
     *
     * 20원짜리 차이로 보이지만 생략할 수 없습니다. 2026년 9월분에서
     * 300×17/31 = 164.5161 을 그대로 두면 72,010원, 165 로 반올림하면
     * 한전ON 과 같은 71,990원이 나왔습니다. 계절이 걸치지 않는 달은
     * weight 가 1 이고 상한(300·450·200·400)이 이미 정수라 이 줄이 닿지 않습니다.
     */
    calc(segs) {
        const totalDays = segs.reduce((a, s) => a + s.days, 0);
        const rawTotal = segs.reduce((a, s) => a + s.kwh, 0);
        const kwh = Math.floor(tidy(rawTotal)); // 청구는 정수 kWh 로 끊습니다
        // 구간별 사용량도 같은 비율로 줄여야 구간 합이 청구 kWh 와 맞습니다.
        const scale = rawTotal > 0 ? kwh / rawTotal : 0;

        /* 구간별 금액은 원 미만까지 그대로 더합니다. 절사는 다 더한 뒤 한 번만. */
        let baseRaw = 0;
        let energyRaw = 0;

        const detail = segs.map((s) => {
            const tier = this.tiersAt(s.summer, s.days, totalDays);
            const k = tidy(s.kwh * scale);
            const stage = this.stageOf(k, tier);
            const base = (CONFIG.baseFee[stage] * s.days) / totalDays;
            const rows = this.energyRows(k, tier);

            baseRaw += base;
            energyRaw += rows.reduce((a, r) => a + r.amount, 0);
            /* 구간 금액은 원 미만까지 그대로입니다 — 청구서의 baseFee 와 헷갈리지
               않도록 이름을 달리 둡니다. 전력량은 rows 에 줄마다 있습니다. */
            return { ...s, kwh: k, tier, stage, baseRaw: base, rows };
        });

        /*
         * 고지서의 끝수 처리. 2026년 9월분 상세고지서로 항목마다 확인했습니다.
         *
         *   기본요금·전력량요금  구간을 다 더한 뒤 원 미만 절사
         *   전기요금계          절사된 항목의 정수 합
         *   부가가치세          원 미만 반올림
         *   전력산업기반기금     10원 미만 절사
         *   원단위절사          합계의 10원 미만을 버린 몫 (0 ~ −9)
         *
         * 고지서는 전력량요금 56,995.80 을 56,995 로, 전기요금계를 63,887 로
         * 찍었습니다. 예전에는 소수를 들고 가서 화면에서 반올림했고 그래서 둘 다
         * 1원씩 높게 보였습니다. 이번 달 청구액은 같았지만 부가세·기금의 경계에
         * 걸리는 달이면 총액까지 틀어집니다.
         *
         * 절사를 구간마다 하지 않는 것도 같은 고지서가 알려 줍니다. 기본요금
         * 877.42 + 722.58 을 각각 버리면 1,599 인데 고지서는 1,600 이었습니다.
         */
        const baseFee = floorWon(baseRaw);
        const energyFee = floorWon(energyRaw);
        const climate = kwh * CONFIG.climate;
        const fuelAdj = kwh * CONFIG.fuelAdj;
        const subtotal = baseFee + energyFee + climate + fuelAdj;
        const vat = Math.round(subtotal * CONFIG.vatRate);
        const fund = Math.floor((subtotal * CONFIG.fundRate) / 10) * 10;
        const elecTotal = Math.floor((subtotal + vat + fund) / 10) * 10;
        const truncation = elecTotal - (subtotal + vat + fund);

        /* TV수신료는 전기요금이 아니라 한전이 대신 걷어 주는 몫입니다.
           부가세도 기금도 붙지 않고 절사 대상도 아니라서, 전기요금을
           다 끝낸 뒤에 그대로 더합니다. 순서를 지켜야 고지서와 맞습니다. */
        const tvFee = CONFIG.tvFee;
        const total = elecTotal + tvFee;

        /* 계절이 섞이면 단계가 구간마다 다릅니다.
           화면에는 하나만 보여야 하므로 사용량이 가장 많은 구간을 대표로 씁니다. */
        const main = detail.reduce((a, b) => (a.kwh >= b.kwh ? a : b));

        /*
         * 다음 단계가 시작되는 지침까지 계량기가 더 돌아야 하는 양(kWh).
         *
         * 청구 kWh 가 K 이면 대표 구간에는 K × (구간 일수 / 기간 일수) 가
         * 들어가고, 그것이 상한을 넘는 첫 정수 K 에서 단계가 바뀝니다.
         * 그 K 가 floor(상한 × 기간 일수 / 구간 일수) + 1 입니다. 거기서 지금
         * 총량을 빼면 앞으로 쓸 수 있는 양이 나옵니다 — 끊기 전 값에서 빼므로
         * 계량기 눈금 그대로의 차이입니다.
         *
         * 예전에는 "상한 − 구간 사용량" 이었습니다. 총 10 kWh 를 더 써도 대표
         * 구간에는 일부만 들어가므로 실제보다 적게 말했고(2026년 9월분 39.7 ↔
         * 72.4 kWh), 고친 뒤에도 "상한에 닿는 곳" 까지를 재서 사용량이 상한과
         * 같은 달에 0 이 되었습니다 — 화면은 "1단계" 옆에 "이미 2단계 구간입니다"
         * 를 띄웠습니다. 넘는 첫 kWh 까지를 재면 언제나 0 보다 큽니다.
         *
         * Outlook.project 의 remain 과 같은 값입니다. 그쪽은 Bill.calc 을 이분
         * 탐색해 얻고 이쪽은 곧바로 풉니다 — 두 길이 같은 답을 내는지를
         * test.mjs 가 지킵니다. 화면은 전망이 있으면 remain 을, 없으면(마감된 달)
         * 이 값을 씁니다.
         */
        const headroom =
            main.stage < this.TOP_STAGE
                ? Math.floor((main.tier[main.stage] * totalDays) / main.days) +
                  1 -
                  rawTotal
                : null;

        return {
            kwh,
            rawTotal,
            totalDays,
            detail,
            mixed: detail.length > 1,
            baseFee,
            energyFee,
            climate,
            fuelAdj,
            subtotal,
            vat,
            fund,
            truncation, // 원단위절사 — 10원 미만을 버린 몫 (0 이하)
            elecTotal, // 전기요금만 — TV수신료 앞까지 (고지서의 "당월요금계")
            tvFee,
            total, // 실제 청구금액 (전기요금 + TV수신료)
            stage: main.stage,
            mainSummer: main.summer, // 대표 구간이 어느 계절인지 — 화면 표시에 씁니다
            headroom, // 다음 단계가 시작될 때까지 남은 양 (최고 단계면 null)
        };
    },
};

/* ============================================================
 * 전망 — 지금 속도가 이어지면 무슨 일이 일어나는가
 *
 * "이 속도로 가면 언제 넘는가" 는 Bill.calc 을 사용 속도 축에서 이분 탐색해
 * 되묻습니다. 요금 규칙이 바뀌어도 이쪽은 손댈 것이 없다는 것이 이 방식의
 * 값어치입니다. 한 번에 수십 회 계산하지만 구간이 두어 개뿐이라 체감되지 않습니다.
 *
 * Bill.calc 의 headroom 은 같은 경계를 곧바로 풀어 냅니다. 두 길이 같은 답을
 * 내는지는 test.mjs 가 지킵니다 — 한쪽이 틀리면 다른 쪽과 갈라집니다.
 *
 * 모든 사용량은 "기준값(전월 지침)부터 계량기가 돈 양" 입니다. 화면의
 * 현재 사용량·그래프 실제선과 같은 자로 재야 한도선과 남은 양이 맞습니다.
 *
 * 층은 셋입니다.
 *   of()              화면이 그대로 쓸 한 벌 (근거·속도까지 포함)
 *   project()         한 속도에 대한 수치 (한도·남은 양·닿는 시각)
 *   maxRateForStage() 탐색의 핵심 — 단계를 지킬 수 있는 최대 속도
 * ============================================================ */
export const Outlook = {
    BISECT: 40,
    TOP_STAGE: Bill.TOP_STAGE,

    /**
     * 이 단계로 기간을 마치기 위해 앞으로 낼 수 있는 최대 속도(kW).
     *
     *   0         지금 멈춰도 이미 넘은 상태
     *   Infinity  남은 시간 안에는 어떤 속도로도 넘지 못함
     *   null      최고 단계라 따질 것이 없음
     */
    maxRateForStage(base, readings, period, stage) {
        if (stage >= this.TOP_STAGE) return null;

        const stageOf = (r) =>
            Bill.calc(Usage.segments(base, readings, period, r)).stage;

        /*
         * 지금 멈춰도 이미 넘은 상태 — 0 을 돌려줍니다.
         *
         * 앱은 여기 stage 로 늘 bill.stage(= stageOf(null))를 넘기고,
         * 외삽 속도 0 은 "마지막 값 유지" 와 같은 결과라 stageOf(0) 도 같은
         * 값이 됩니다. 그래서 이 줄은 앱에서 걸리지 않습니다 — test.mjs 가
         * 그 두 값이 같다는 것을 지킵니다.
         *
         * 그래도 지웁니다가 아니라 남깁니다. 이 함수는 stage 를 인자로 받는
         * 범용 함수이고, 부르는 쪽이 다른 단계를 물어 오면(예: "1단계로
         * 마치려면?") 그때는 참이 됩니다.
         */
        if (stageOf(0) > stage) return 0;

        /*
         * 넘는 지점까지 넓혀 갑니다. 512 kW 로도 못 넘으면 남은 시간이 그만큼
         * 짧은 것입니다(계약전력 3 kW 집이 낼 수 없는 속도). 그때는 null 이 아니라
         * Infinity 를 돌려줍니다 — 예전에는 null 이라 최고 단계와 구분되지
         * 않아서, 매달 14일 23:59 에 마지막 지침을 넣으면 몇 분 동안
         * "가장 높은 2단계입니다" 가 떴습니다.
         */
        let lo = 0;
        let hi = 1;
        while (hi < 1000 && stageOf(hi) <= stage) hi *= 2;
        if (hi >= 1000) return Infinity;

        for (let i = 0; i < this.BISECT; i++) {
            const mid = (lo + hi) / 2;
            if (stageOf(mid) <= stage) lo = mid;
            else hi = mid;
        }
        return lo;
    },

    /**
     * 그 속도로 갈 때 마감까지 기준값부터 쓰게 될 양(kWh). 한도선의 높이가 됩니다.
     *
     * Bill.calc 의 rawTotal 을 그대로 쓰면 안 됩니다. 그쪽은 전월 지침을 끊은
     * 값(5138)에서 재고, 화면은 끊기 전 값(5138.1)에서 잽니다. 그대로 쓰면
     * 한도선이 실제선보다 소수만큼 위에 그려지고 남은 양도 그만큼 부풀었습니다.
     */
    totalAt(base, readings, period, rate) {
        return (
            Usage.interpolator(
                base,
                readings,
                period,
                rate,
            )(period.end.getTime()) - base
        );
    },

    /**
     * 화면에 쓸 전망 한 벌.
     *
     * 예측 근거(basis)와 속도까지 함께 담아, 경고·마감 예측·그래프가
     * 같은 수를 같은 근거로 말하게 합니다. 조립을 화면 쪽에서 하면
     * 일부만 채워진 객체가 만들어질 수 있어 여기서 끝냅니다.
     *
     * 기간이 끝났거나 · 예측할 기록이 모자라면 null.
     * 최고 단계는 null 이 아닙니다 — 지킬 선만 없을 뿐 전망은 여전히
     * 뜻이 있습니다(topStage 로 표시하고 단계에 매인 값만 비웁니다).
     * 그 밖에 부분적으로 채워진 값은 절대 돌려주지 않습니다.
     */
    of(base, readings, period, scenarios, used, stage, from, now) {
        if (now >= period.end) return null;

        const pick = Analyze.pickScenario(scenarios);
        if (!pick) return null;

        const [basis, rate] = pick;
        const projected = this.project(
            base,
            readings,
            period,
            rate,
            used,
            stage,
            from,
        );
        return { ...projected, basis, rate, perDay: rate * 24 };
    },

    /**
     * 이 속도가 이어진다고 볼 때의 전망 — 화면 세 곳(경고·예측·그래프)이
     * 모두 이 하나를 씁니다. 각자 계산하면 같은 질문에 다른 답이 나옵니다.
     *
     *   limit   현재 단계로 마칠 수 있는 최대 사용량 (그래프의 한도선)
     *   remain  거기까지 남은 양
     *   at      그 지점에 닿는 시각 (마감 뒤면 null)
     *   locked  남은 시간 안에는 단계가 바뀔 수 없음 — 이때 위 셋은 비어 있습니다
     *
     * used 는 기준값부터 마지막 기록까지 쓴 양입니다(totalAt 과 같은 자).
     * 기준 시점은 마지막 기록입니다. 화면의 다른 숫자들과 같은 시점을 봐야
     * "현재 사용량" 과 "남은 양" 이 서로 어긋나지 않습니다.
     */
    project(base, readings, period, rate, used, stage, from) {
        const maxRate = this.maxRateForStage(base, readings, period, stage);

        /*
         * 최고 단계에 닿으면 "지킬 선" 은 없어지지만 전망이 없어지지는 않습니다.
         *
         * 예전에는 여기서 통째로 null 을 냈습니다. 그러자 최고 단계에 들어선
         * 순간 그래프의 예상선도, 마감 예측 카드도, 경고도 한꺼번에 사라졌습니다
         * — 요금이 가장 크게 뛴 바로 그때 화면이 가장 조용해졌습니다.
         *
         * 단계에 매인 값(limit·remain·at·perDayAllowed)만 비우고, 단계와
         * 무관한 것(이대로 가면 얼마나 쓰는가)은 그대로 돌려줍니다.
         */
        const top = maxRate == null;
        const locked = maxRate === Infinity;
        const bounded = !top && !locked;
        const limit = bounded
            ? this.totalAt(base, readings, period, maxRate)
            : null;
        const remain = bounded ? limit - used : null;

        let at = null;
        let daysLeft = null;
        if (bounded && remain > 0 && rate > 0) {
            const hours = remain / rate;
            const t = new Date(from.getTime() + hours * HOUR_MS);
            if (t <= period.end) {
                at = t;
                daysLeft = hours / 24;
            }
        } else if (bounded && remain <= 0) {
            daysLeft = 0;
        }
        return {
            topStage: top,
            locked,
            maxRate,
            perDayAllowed: bounded ? maxRate * 24 : null,
            limit,
            remain,
            at,
            daysLeft,
        };
    },
};

/* ============================================================
 * 분석 — 기록 표 · 월별 요약 · 예측 속도와 그 속도로 낸 예상 지침
 * ============================================================ */
export const Analyze = {
    /**
     * 기록마다 직전 대비 증가량·경과 시간·평균 전력을 덧붙입니다.
     * 첫 기록은 앞선 기록이 없어 증가량 관련 값이 비어 있습니다.
     *
     * backward 는 "지침이 줄어든 줄" 입니다. 첫 기록은 기준값과 견줍니다 —
     * 기준값보다 작은 첫 기록도 틀린 값이기 때문입니다. 예전에는 경고는
     * 기준값과 견주고 표의 빨간 줄은 증가량으로만 칠해서, "빨갛게 표시된
     * 줄을 확인하라" 는데 빨간 줄이 없는 일이 있었습니다.
     */
    rows(base, readings) {
        return readings.map((r, i) => {
            const before = i === 0 ? base : readings[i - 1].v;
            const row = {
                ...r,
                used: base == null ? null : r.v - base,
                backward: before != null && r.v < before,
            };
            if (i === 0) return row;

            const prev = readings[i - 1];
            const ms = new Date(r.t) - new Date(prev.t);
            const h = ms / HOUR_MS;

            row.delta = r.v - prev.v;
            row.elapsed = ms;
            row.power = h > 0 ? row.delta / h : null; // kW
            row.perDay = h > 0 ? (row.delta / h) * 24 : null; // kWh/일
            return row;
        });
    },

    /**
     * 지침이 줄어든 지점의 개수. 계량기는 되돌아가지 않으므로
     * 하나라도 있으면 입력이 잘못됐다는 뜻입니다. 판정은 rows 의 것을 셉니다.
     */
    backwardCount(base, readings) {
        return this.rows(base, readings).filter((r) => r.backward).length;
    },

    /** 기간 시작부터 ms 시점까지 쓴 양(kWh). 지난달 같은 시점과 견줄 때 씁니다. */
    usedAt(base, readings, period, ms) {
        if (base == null) return null;
        return Math.max(
            0,
            Usage.interpolator(base, readings, period)(ms) - base,
        );
    },

    /**
     * 한 달치 요약 — 월별 이력 표와, 지금 보는 달의 현황이 함께 씁니다.
     * readings 는 시각 순으로 정렬된 것을 받습니다(스토어가 그렇게 줍니다).
     * 기준값이나 기록이 없으면 null — 사용량이 정의되지 않습니다.
     * closed 는 검침이 끝난 달인지 (진행 중이면 값이 더 늘어납니다).
     */
    summary(key, base, readings, now) {
        const period = Period.of(key);
        const last = readings[readings.length - 1];
        if (base == null || !last) return null;

        const bill = Bill.calc(Usage.segments(base, readings, period));
        const used = last.v - base;
        const hours = Math.max(0, (new Date(last.t) - period.start) / HOUR_MS);

        return {
            key,
            period,
            bill,
            used,
            perDay: hours > 0 ? (used / hours) * 24 : null,
            closed: Period.isClosed(key, now),
        };
    },

    /**
     * 마감 예측에 쓸 사용 속도 후보 [이름, kW].
     * 기간 전체 평균과 최근 추세를 함께 보여 주면
     * "요즘 많이 썼다" 같은 변화를 사용자가 스스로 판단할 수 있습니다.
     */
    scenarios(readings, period, used) {
        const last = readings[readings.length - 1];
        if (!last) return [];

        const out = [];
        const elapsedH = (new Date(last.t) - period.start) / HOUR_MS;
        if (elapsedH > 0) out.push(["기간 평균", used / elapsedH]);

        /** n 개 전 기록부터 마지막까지의 평균 속도. 기록이 모자라면 null. */
        const rateBack = (n) => {
            const prev = readings[readings.length - 1 - n];
            if (!prev) return null;
            const h = (new Date(last.t) - new Date(prev.t)) / HOUR_MS;
            return h > 0 ? (last.v - prev.v) / h : null;
        };

        for (const [name, n] of [
            ["최근 구간", 1],
            ["최근 3구간", 3],
        ]) {
            const r = rateBack(n);
            if (r != null) out.push([name, r]);
        }
        return out;
    },

    /**
     * 후보 중 실제로 쓸 속도 하나 → [이름, kW]. 없으면 null.
     *
     * 마감 예측·경고·그래프가 이 하나를 나눠 쓰고, 입력칸에 미리 채우는
     * 예상 지침도 같은 것을 씁니다. 각자 고르게 두면 화면이 같은 질문에
     * 서로 다른 답을 하게 됩니다.
     */
    pickScenario(scenarios) {
        return (
            scenarios.find(([name]) => name === CONFIG.forecastBasis) ||
            scenarios[0] ||
            null
        );
    },

    /**
     * 그 시각의 예상 지침(kWh). 마지막 기록에서 주어진 속도로 민 값입니다.
     *
     * 계량기를 보러 가기 전에 입력칸을 미리 채워 두는 데 씁니다. 마지막 값을
     * 그대로 두는 것보다 실제에 가까워서 고칠 자릿수가 줄어듭니다.
     *
     * 근거가 없으면 null 을 돌려줍니다 — 부르는 쪽이 마지막 값으로 물러섭니다.
     * 어설픈 값을 만들어 내느니 예전 방식이 낫습니다.
     */
    readingAt(readings, rate, at) {
        const last = readings[readings.length - 1];
        if (!last || rate == null || !(rate >= 0)) return null;

        const h = (at - new Date(last.t)) / HOUR_MS;
        if (h <= 0) return last.v; // 지난 시각이면 밀어 볼 것이 없습니다
        return last.v + rate * h;
    },
};
