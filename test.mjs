#!/usr/bin/env node
/**
 * 회귀 테스트 —  npm test
 *
 * 이 파일이 지키려는 것은 "고치다가 조용히 틀어지는 것" 입니다.
 * 요금 계산은 틀려도 그럴듯한 숫자가 나오기 때문에, 화면만 봐서는
 * 잘못된 줄 모릅니다.
 *
 * 언제 돌리나
 *   - config.js 의 단가나 제도를 고친 뒤
 *   - calc.js · util.js · schema.js 를 손댄 뒤
 *
 * 단가를 의도적으로 바꿨다면 아래 "요금 계산" 절의 기대값도 함께 고쳐야
 * 합니다. 그 값들은 예전 실행 결과를 적어 둔 것이라, 그대로 두면
 * 새 단가를 옛 단가와 견주게 됩니다.
 *
 * 검사 대상은 Vue 를 모르는 순수 모듈뿐입니다 — calc.js · util.js · config.js ·
 * schema.js.
 * 화면(*.vue)과 저장(stores/)은 브라우저가 있어야 해서 여기서 다루지 않습니다.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { runner } from "./scripts/tiny-test.mjs";
import { CONFIG } from "./src/config.js";
import {
    DAY_MS,
    HOUR_MS,
    fmt,
    parseReading,
    parseTime,
    toDate,
    toJsonText,
} from "./src/util.js";
import { Period, Season, Usage, Bill, Analyze, Outlook } from "./src/calc.js";
import {
    DATA_VERSION,
    dropRecords,
    emptyDoc,
    migrate,
    mergeDocs,
} from "./src/schema.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const MINUTE = 60000;

const { t, group, finish } = runner();

const billFor = (key, month) => {
    const readings = month.rec
        .slice()
        .sort((a, b) => new Date(a.t) - new Date(b.t));
    return Bill.calc(Usage.segments(month.base, readings, Period.of(key)));
};

/* ---------------------------------------------------------------- 검침 기간 */
group("검침 기간");
t(
    "8/14 23:59 → 그달 분",
    Period.keyOf(new Date(2026, 7, 14, 23, 59)),
    "2026-08",
);
t(
    "8/15 00:00 → 다음 달 분",
    Period.keyOf(new Date(2026, 7, 15, 0, 0)),
    "2026-09",
);
t("12/20 → 이듬해 1월분", Period.keyOf(new Date(2026, 11, 20)), "2027-01");
const p9 = Period.of("2026-09");
t(
    "2026-09 기간은 8/15 ~ 9/15",
    [
        p9.start.getMonth() + 1,
        p9.start.getDate(),
        p9.end.getMonth() + 1,
        p9.end.getDate(),
    ],
    [8, 15, 9, 15],
);
t(
    "앞뒤 이동",
    [Period.shift("2026-01", -1), Period.shift("2026-12", 1)],
    ["2025-12", "2027-01"],
);
t(
    "달 이름에는 앞의 0 을 붙이지 않는다",
    [Period.label("2026-09"), Period.label("2026-12")],
    ["2026년 9월분", "2026년 12월분"],
);

const spanDays = (k) => {
    const p = Period.of(k);
    return (p.end - p.start) / DAY_MS;
};
t(
    "윤년 2월을 지나는 기간",
    [spanDays("2024-03"), spanDays("2025-03")],
    [29, 28],
);

/*
 * 낱개 예로는 잡히지 않는 성질 둘.
 *
 * 검침일과 하계 월은 config 에서 고칠 수 있게 해 두었습니다. 그렇게 고칠 때
 * 어긋나는 것은 예로 적어 둔 몇 날이 아니라 규칙 자체입니다. 그래서 5년치를
 * 하루씩 훑어 규칙을 통째로 확인합니다 — 윤년도 여기에 함께 들어옵니다.
 *
 * 두 성질이 깨지면 각각 이렇게 됩니다. 왕복이 어긋나면 입력한 값이 화면에
 * 보고 있던 달이 아닌 곳으로 사라지고, 일수 합이 어긋나면 누진 상한을
 * 나누는 비율이 틀려 요금이 조용히 빗나갑니다.
 */
{
    const stray = [];
    const uneven = [];
    for (let y = 2024; y <= 2028; y++) {
        for (let m = 1; m <= 12; m++) {
            const key = `${y}-${String(m).padStart(2, "0")}`;
            const period = Period.of(key);
            for (
                let ms = period.start.getTime();
                ms < period.end.getTime();
                ms += DAY_MS
            ) {
                const back = Period.keyOf(new Date(ms));
                if (back !== key)
                    stray.push(`${key}: ${new Date(ms)} → ${back}`);
            }
            const segs = Season.split(period.start, period.end);
            const sum = segs.reduce((a, s) => a + s.days, 0);
            if (sum !== spanDays(key)) uneven.push(`${key}: ${sum}`);
        }
    }
    t("5년치 — 기간 안의 모든 날이 그 기간의 키로 돌아온다", stray, []);
    t("5년치 — 계절 구간의 일수 합이 기간 일수와 같다", uneven, []);
}

/* ---------------------------------------------------------------- 계절 분할 */
group("계절 분할");
t(
    "8월분은 하계 한 구간",
    Season.split(...Object.values(Period.of("2026-08"))).map((s) => [
        s.summer,
        s.days,
    ]),
    [[true, 31]],
);
t(
    "9월분은 하계+일반",
    Season.split(...Object.values(Period.of("2026-09"))).map((s) => [
        s.summer,
        s.days,
    ]),
    [
        [true, 17],
        [false, 14],
    ],
);
t(
    "7월분은 일반+하계",
    Season.split(...Object.values(Period.of("2026-07"))).map((s) => [
        s.summer,
        s.days,
    ]),
    [
        [false, 16],
        [true, 14],
    ],
);

/* ---------------------------------------------------------------- 요금 계산 */
group("요금 계산 (단가를 바꿨다면 기대값도 함께 고치세요)");
const synth = (key) => {
    const [y, m] = key.split("-").map(Number);
    return {
        base: 1000,
        rec: [
            { id: "a", t: new Date(y, m - 2, 20, 9).toISOString(), v: 1120 },
            { id: "b", t: new Date(y, m - 1, 5, 12).toISOString(), v: 1480 },
        ],
    };
};
/* 아래 금액은 TV수신료까지 더한 청구금액입니다 (전기요금 + 2,500원). */
for (const [key, segs, kwh, total] of [
    ["2026-07", 2, 480, 114010],
    ["2026-08", 1, 480, 105530],
    ["2026-09", 2, 480, 112620],
    ["2025-07", 2, 480, 114010],
    ["2025-09", 2, 480, 112620],
]) {
    const b = billFor(key, synth(key));
    t(
        `${key} — 구간 ${segs}개 · ${kwh} kWh · ${total}원`,
        [b.detail.length, b.kwh, b.total],
        [segs, kwh, total],
    );
}

/* 바로 Math.floor 하면 부동소수 찌꺼기에 1원을 잃는 자리가 실제로 있습니다.
   127 kWh 는 두 구간 모두 1단계라 정확히 127 × 1단계 단가여야 하는데,
   일수 비율로 나눠 더하면 15,239.999999999998 로 들어옵니다. */
{
    const per = Period.of("2026-09");
    const rs = [
        { id: "f", t: new Date(per.end - 60000).toISOString(), v: 127 },
    ];
    const bf = Bill.calc(Usage.segments(0, rs, per));
    t(
        "부동소수 찌꺼기가 1원을 깎지 않는다 (127 kWh)",
        bf.energyFee,
        // 고지서처럼 원 미만은 버립니다 — 단가에 소수가 있으면 127 × 단가도 소수입니다
        Math.floor(Math.round(127 * CONFIG.unitRate[0] * 1e9) / 1e9),
    );
}

/* 일수 비율로 나눈 사용량은 상한과 정확히 같아야 할 때 21.000000000000004 로
   들어옵니다. 그대로 견주면 1단계가 2단계가 됩니다 — 28일 중 하계 2일인 달
   (검침일을 바꾸면 생깁니다)에서 294.3 kWh 가 그렇습니다. */
{
    const segs = [
        { summer: true, days: 2, kwh: (294.3 * 2) / 28 },
        { summer: false, days: 26, kwh: (294.3 * 26) / 28 },
    ];
    const b = Bill.calc(segs);
    t("(하계 구간 상한은 21 kWh)", b.detail[0].tier[0], 21);
    t("상한 정각의 찌꺼기가 단계를 올리지 않는다", b.detail[0].stage, 0);
}
/* 청구 kWh 도 같은 찌꺼기에 1 을 잃지 않습니다. 지금의 일수 분할로는 생기지
   않는 것을 찾아 확인했지만(28~31일, 6,000 kWh 까지), 받은 구간 합이 정수
   바로 아래로 들어오면 그대로 끊지 않는다는 약속을 지킵니다. */
t(
    "청구 kWh 는 찌꺼기로 1 을 잃지 않는다",
    Bill.calc([{ summer: false, days: 30, kwh: 127 - 1e-12 }]).kwh,
    127,
);

/* 새 달은 기준값만 있고 기록이 없습니다. 이때 사용량이 0 이라 비율을 나눌 수
   없는데, 그대로 나누면 구간 사용량이 NaN 이 되어 요금이 NaN 원으로 나옵니다. */
{
    const empty = Bill.calc(Usage.segments(5000, [], Period.of("2026-11")));
    t(
        "기록이 없는 달 — 0 kWh · 1단계 · 기본요금만",
        [empty.kwh, empty.stage, Number.isFinite(empty.total)],
        [0, 0, true],
    );
    /* 기준값보다 작은 지침(오타)은 사용량을 음수로 만들지 않습니다 */
    const below = Bill.calc(
        Usage.segments(
            5000,
            [{ id: "x", t: new Date(2026, 9, 25).toISOString(), v: 4990 }],
            Period.of("2026-11"),
        ),
    );
    t("기준값보다 작은 지침 — 사용량은 0", below.kwh, 0);
    t("그때 요금은 기록이 없는 달과 같다", below.total, empty.total);
}

/* 개별 금액이 아니라 항목들 사이의 관계를 봅니다.
   단가가 바뀌어도 이 관계는 그대로여야 하므로, 기대값을 고칠 일이 없습니다. */
group("요금 구성 — 단가와 무관하게 성립해야 하는 관계");
const b = billFor("2026-08", synth("2026-08"));
t(
    "전기요금 = 전기요금계 + 부가세 + 기금 (10원 절사)",
    b.elecTotal,
    Math.floor((b.subtotal + b.vat + b.fund) / 10) * 10,
);
/* TV수신료는 전기요금이 아니라 대신 걷어 주는 몫이라, 절사가 끝난 뒤에
   그대로 얹힙니다. 부가세도 기금도 여기에는 붙지 않습니다. */
t("청구금액 = 전기요금 + TV수신료", b.total, b.elecTotal + CONFIG.tvFee);
t("TV수신료는 사용량과 무관하게 고정", b.tvFee, CONFIG.tvFee);
t("원단위절사는 0 ~ −9원", b.truncation <= 0 && b.truncation > -10, true);
/* 고지서는 항목을 정수로 찍고 전기요금계는 그 정수의 합입니다.
   반올림해서 비교하면 56,995.8 과 56,996 이 같다고 나와 버립니다. */
t(
    "기본요금·전력량요금은 원 단위 정수",
    [Number.isInteger(b.baseFee), Number.isInteger(b.energyFee)],
    [true, true],
);
t(
    "전기요금계 = 기본 + 전력량 + 기후환경 + 연료비",
    b.subtotal,
    b.baseFee + b.energyFee + b.climate + b.fuelAdj,
);
t(
    "구간 사용량 합 = 청구 kWh",
    Math.round(b.detail.reduce((a, s) => a + s.kwh, 0)),
    b.kwh,
);
/*
 * 줄마다는 원 미만까지 들고 있다가 다 더한 뒤 한 번 버립니다. 그래서 내역 합은
 * 청구액보다 크거나 같고 1원보다 덜 큽니다 — 다만 부동소수 찌꺼기 때문에
 * 15,240 이 15,239.999999999998 로 들어오는 자리가 있어, 아래쪽은 아주 조금
 * 봐줍니다. 계절이 섞인 달(127 kWh)이 바로 그 자리입니다.
 */
for (const [label, key, kwh] of [
    ["한 계절", "2026-08", 480],
    ["계절이 섞인 달", "2026-09", 127],
    ["계절이 섞인 달", "2026-09", 378],
]) {
    const per = Period.of(key);
    const rs = [
        { id: "r", t: new Date(per.end - 60000).toISOString(), v: kwh },
    ];
    const bb = Bill.calc(Usage.segments(0, rs, per));
    const rows = bb.detail.reduce(
        (a, s) => a + s.rows.reduce((x, r) => x + r.amount, 0),
        0,
    );
    t(
        `${label} ${kwh} kWh — 전력량요금은 내역 합의 원 미만 절사`,
        rows - bb.energyFee > -1e-6 && rows - bb.energyFee < 1,
        true,
    );
}

/* ---------------------------------------------------------------- 실제 고지서 */
/*
 * 한국전력 2026년 8월분 실제 고지서. 이 프로젝트에서 가장 값진 테스트입니다 —
 * 다른 검사들은 "예전 실행 결과와 같은가" 를 보지만, 이것만은 "현실과 맞는가"
 * 를 봅니다.
 *
 * 이 검사가 깨지면 둘 중 하나입니다.
 *   - config.js 의 단가를 잘못 고쳤다
 *   - 한전이 요금을 개정했다 (그러면 아래 값도 새 고지서로 갈아야 합니다)
 *
 * 실제로 이 고지서를 대조하다 전력산업기반기금이 3.2% 가 아니라 2.7% 인 것과,
 * 지침을 정수로 끊지 않아 369 kWh 로 세던 것을 찾았습니다.
 */
group("실제 고지서 대조 — 2026년 08월분");
{
    const 고지서 = {
        기본요금: 1600,
        전력량요금: 51022,
        기후환경요금: 3330,
        연료비조정액: 1850,
        전기요금계: 57802,
        부가가치세: 5780,
        전력기금: 1560,
        전기요금: 65140,
        TV수신료: 2500,
        청구금액: 67640,
    };

    /* 고지서에 적힌 지침 그대로 — 계량기는 5138.1 을 가리켰지만
       한전이 본 것은 정수 5138 입니다. */
    const month = {
        base: 4768.3,
        rec: [
            {
                id: "aug",
                t: new Date(2026, 7, 14, 23, 59).toISOString(),
                v: 5138.1,
            },
        ],
    };
    const b = billFor("2026-08", month);

    t("당월 사용량 370 kWh", b.kwh, 370);
    t("기본요금", b.baseFee, 고지서.기본요금);
    t("전력량요금", b.energyFee, 고지서.전력량요금);
    t("기후환경요금", b.climate, 고지서.기후환경요금);
    t("연료비조정액", b.fuelAdj, 고지서.연료비조정액);
    t("전기요금계", b.subtotal, 고지서.전기요금계);
    t("부가가치세", b.vat, 고지서.부가가치세);
    t("전력산업기반기금", b.fund, 고지서.전력기금);
    t("전기요금", b.elecTotal, 고지서.전기요금);
    t("TV수신료", b.tvFee, 고지서.TV수신료);
    t("청구금액", b.total, 고지서.청구금액);
}

/*
 * 한국전력 2026년 9월분. 검침 기간이 하계(~8/31)와 기타계절에 걸친 첫 달이라,
 * 8월분이 건드리지 못한 계절 안분을 처음으로 실제 금액과 대조합니다.
 *
 * 아래 값은 전부 상세고지서의 "청구내역" 그대로입니다 (2026-10 도착).
 * 처음에는 한전ON 의 총액 74,490원만 보고 맞췄고, 항목은 조문대로 계산해
 * 56,996 · 63,888 로 적어 두었습니다. 고지서는 56,995 · 63,887 이었습니다 —
 * 그 자리에서 Math.round 로 비교하고 있어서 1원 차이가 통과했습니다.
 *
 * 이 고지서로 세 가지를 고쳤습니다.
 *   - 구간 사용량을 기록의 실제 시각대로 나누던 것 → 일수비례 안분
 *     (시행세칙 제62조④·제63조① — 한전은 중간검침을 하지 않습니다)  7,470원
 *   - 안분한 누진 상한을 소수 그대로 쓰던 것 → 정수 kWh 로 반올림
 *     (약관 제7조① — 계산단위 1kWh 미만은 첫째자리에서 반올림)         20원
 *   - 요금 항목을 원 미만까지 들고 가던 것 → 구간 합을 낸 뒤 원 미만 절사
 *     (고지서의 56,995 · 63,887 · 원단위절사 −6)                         1원
 */
group("실제 고지서 대조 — 2026년 09월분 (계절 걸침)");
{
    const 고지서 = {
        기본요금: 1600,
        전력량요금: 56995,
        기후환경요금: 3402,
        연료비조정액: 1890,
        전기요금계: 63887,
        부가가치세: 6389,
        전력기금: 1720,
        원단위절사: -6,
        당월요금계: 71990,
        TV수신료: 2500,
        청구금액: 74490, // 고지서에는 따로 없고 한전ON 요금조회와 같습니다
    };

    const month = {
        base: 5138.1,
        rec: [
            {
                id: "sep",
                t: new Date(2026, 8, 14, 23, 59).toISOString(),
                v: 5516.3,
            },
        ],
    };
    const b = billFor("2026-09", month);
    const [하계, 기타] = b.detail;

    t("당월 사용량 378 kWh", b.kwh, 378);
    t("구간이 둘로 갈린다", b.detail.length, 2);
    t("하계 17일 · 기타계절 14일", [하계.days, 기타.days], [17, 14]);
    t(
        "사용량을 일수비례로 안분한다",
        [+하계.kwh.toFixed(4), +기타.kwh.toFixed(4)],
        [207.2903, 170.7097],
    );
    /* 안분한 상한을 반올림하지 않으면 164.5161·246.7742 · 90.3226·180.6452 가
       되어 전기요금이 72,010원으로 20원 높아집니다. */
    t("하계 상한을 정수로 반올림", 하계.tier, [165, 247]);
    t("기타계절 상한을 정수로 반올림", 기타.tier, [90, 181]);
    t("두 구간 모두 2단계", [하계.stage, 기타.stage], [1, 1]);

    /* 기본요금을 구간마다 버리면 877 + 722 = 1,599 가 됩니다. 고지서는 1,600 —
       구간 합을 먼저 내고 버린다는 뜻입니다. */
    t("기본요금 — 구간마다 절사하지 않는다", b.baseFee, 고지서.기본요금);
    t("전력량요금 — 56,995.8 을 원 미만 절사", b.energyFee, 고지서.전력량요금);
    t("기후환경요금", b.climate, 고지서.기후환경요금);
    t("연료비조정액", b.fuelAdj, 고지서.연료비조정액);
    t("전기요금계", b.subtotal, 고지서.전기요금계);
    t("부가가치세", b.vat, 고지서.부가가치세);
    t("전력산업기반기금", b.fund, 고지서.전력기금);
    t("원단위절사", b.truncation, 고지서.원단위절사);
    t("당월요금계", b.elecTotal, 고지서.당월요금계);
    t("TV수신료", b.tvFee, 고지서.TV수신료);
    t("청구금액 — 한전ON 과 일치", b.total, 고지서.청구금액);
}

/* 계절이 걸치지 않는 달은 상한 반올림이 닿지 않아야 합니다.
   가중치가 1 이고 상한(300·450·200·400)이 이미 정수이기 때문입니다.
   닿는다면 weight 계산이 1 을 벗어났다는 뜻입니다. */
group("계절이 걸치지 않는 달 — 상한이 원래 값 그대로");
for (const [key, tier] of [
    ["2026-08", [300, 450]],
    ["2026-11", [200, 400]],
]) {
    const b = billFor(key, {
        base: 1000,
        rec: [
            {
                id: "x",
                t: Period.of(key).start.toISOString(),
                v: 1300,
            },
        ],
    });
    t(`${Period.label(key)} 상한 ${tier.join("/")}`, b.detail[0].tier, tier);
}

/* ---------------------------------------------------------------- 실제 데이터 */
/* 합성 데이터만 보면 실제 기록의 생김새(월 경계에 손으로 넣은 값 등)를
   놓칩니다. 파일이 없거나 그 달이 비어 있으면 조용히 건너뜁니다 —
   저장소를 새로 내려받으면 data/ 가 아예 없습니다(기록은 올리지 않으니까요). */
group("실제 데이터");
let data = { months: {} };
try {
    data = JSON.parse(
        readFileSync(join(HERE, "data", CONFIG.fileName), "utf8"),
    );
} catch {
    console.log("  (data/ 에 기록이 없어 실제 데이터 검사를 건너뜁니다)");
}
const aug = data.months["2026-08"];
if (aug) {
    const rec = aug.rec.slice().sort((a, b) => new Date(a.t) - new Date(b.t));
    t(
        "2026-08월분 사용량 369.8 kWh",
        +(rec[rec.length - 1].v - aug.base).toFixed(1),
        369.8,
    );
    /* 소수 지침(5138.1 − 4768.3 = 369.8)이 아니라 정수 지침으로 셉니다 —
       고지서의 "당월 사용량 370" 과 같아야 합니다. */
    t(
        "2026-08월분 청구 370 kWh (고지서와 동일)",
        billFor("2026-08", aug).kwh,
        370,
    );
    t("지침 역행 없음", Analyze.backwardCount(aug.base, rec), 0);
}

/* 경고는 "빨갛게 표시된 줄을 확인하라" 고 합니다. 그 줄이 표에 있어야 합니다.
   예전에는 경고만 첫 기록을 기준값과 견주고, 표는 증가량으로만 칠해서
   기준값보다 작은 첫 기록이 경고에만 잡히고 표에는 빨간 줄이 없었습니다. */
group("기록 표 — 지침이 줄어든 줄");
{
    const rs = [
        { id: "a", t: new Date(2026, 9, 1).toISOString(), v: 990 },
        { id: "b", t: new Date(2026, 9, 2).toISOString(), v: 1010 },
        { id: "c", t: new Date(2026, 9, 3).toISOString(), v: 1005 },
    ];
    t(
        "첫 기록은 기준값과, 나머지는 직전 기록과 견준다",
        Analyze.rows(1000, rs).map((r) => r.backward),
        [true, false, true],
    );
    t(
        "기준값이 없으면 첫 기록은 견줄 것이 없다",
        Analyze.rows(null, rs)[0].backward,
        false,
    );
}

/* ---------------------------------------------------------------- 전망 */
group("전망 — 누진 진입 시점 · 허용 속도");
/* 구간 단계의 합 — 계절이 걸친 달은 어느 구간이든 넘으면 단가가 오릅니다 */
const levelOf = (bill) => bill.detail.reduce((a, d) => a + d.stage, 0);

const period = Period.of("2026-09");
const base = 100;
const readings = [
    { id: "x", t: new Date(2026, 7, 20, 12).toISOString(), v: 200 },
];
const stage0 = Bill.calc(Usage.segments(base, readings, period)).stage;
t("현재 단계 1단계", stage0, 0);

const proj = Outlook.project(
    base,
    readings,
    period,
    1.0,
    100,
    stage0,
    new Date(2026, 7, 20, 12),
);
t("한도는 현재 사용량보다 크다", proj.limit > 100, true);
t(
    "빠른 속도면 마감 전에 닿는다",
    proj.at !== null && proj.at <= period.end,
    true,
);
t(
    "허용 속도로 가면 단계 유지",
    Bill.calc(Usage.segments(base, readings, period, proj.maxRate)).stage,
    stage0,
);
t(
    "허용 속도보다 빠르면 단가 상승",
    levelOf(
        Bill.calc(Usage.segments(base, readings, period, proj.maxRate * 1.05)),
    ) > levelOf(Bill.calc(Usage.segments(base, readings, period))),
    true,
);
/* 한도선은 "여기까지는 이 단계" 라는 선입니다. 그 높이까지 쓰고 마감하면
   단계가 그대로이고, 조금이라도 넘기면 올라가야 합니다. */
{
    const endAt = (v) => [
        { id: "e", t: new Date(period.end - 60000).toISOString(), v },
    ];
    t(
        "한도선까지 쓰고 마감하면 단계 유지",
        Bill.calc(Usage.segments(base, endAt(base + proj.limit), period)).stage,
        stage0,
    );
    t(
        "한도선을 0.01 kWh 넘기면 단가 상승",
        levelOf(
            Bill.calc(
                Usage.segments(base, endAt(base + proj.limit + 0.01), period),
            ),
        ) > 0,
        true,
    );
}

/*
 * "다음 단계까지 남은 양" 은 그만큼 더 쓰면 단가가 오르고, 그 직전에는 그대로인
 * 양입니다. 사용자의 기준값은 늘 소수(4768.3 · 5138.1 · 5516.3)라 그 표에
 * 소수를 넣어 둡니다 — 예전에는 소수 기준값에서 1 kWh 가까이 어긋났습니다.
 */
for (const [label, key, b0, v, days] of [
    ["계절이 섞인 달 · 1단계", "2026-09", 5138.1, 5290, [2026, 7, 25, 12]],
    ["계절이 섞인 달 · 2단계", "2026-09", 5138.1, 5460, [2026, 7, 25, 12]],
    ["한 계절 · 정수 기준값", "2026-08", 1000, 1150, [2026, 6, 20, 9]],
    ["한 계절 · 소수 기준값", "2026-08", 1000.9, 1150, [2026, 6, 20, 9]],
    ["일반 계절 · 소수 기준값", "2026-11", 1000.8, 1100.1, [2026, 9, 20, 9]],
]) {
    const per = Period.of(key);
    const rs = [{ id: "h", t: new Date(...days).toISOString(), v }];
    const bill = Bill.calc(Usage.segments(b0, rs, per));
    const pj = Outlook.project(
        b0,
        rs,
        per,
        1.0,
        v - b0,
        bill.stage,
        new Date(...days),
    );
    const levelWith = (extra) =>
        levelOf(
            Bill.calc(
                Usage.segments(
                    b0,
                    [{ id: "h", t: rs[0].t, v: v + extra }],
                    per,
                ),
            ),
        );
    t(
        `${label} — 남은 양만큼 더 쓰면 단가가 오르고, 0.01 덜 쓰면 그대로`,
        [levelWith(pj.remain + 1e-6), levelWith(pj.remain - 0.01)],
        [levelOf(bill) + 1, levelOf(bill)],
    );
}

/* 9월분(여름 17일 · 일반 14일)은 일반 구간이 먼저 넘습니다. 대표 구간(여름)만
   보던 때는 200 kWh 에서 요금이 뛰는데도 "101 kWh 남았습니다" 라고 했습니다. */
{
    const per = Period.of("2026-09");
    const at = new Date(2026, 7, 25, 12);
    const rs = [{ id: "s", t: at.toISOString(), v: 199 }];
    const bill = Bill.calc(Usage.segments(0, rs, per));
    const pj = Outlook.project(0, rs, per, 1.0, 199, bill.stage, at);
    t("9월분 199 kWh — 다음 단가까지 1 kWh", +pj.remain.toFixed(6), 1);
    t("(여름 구간은 아직 1단계)", bill.stage, 0);
    const step = Bill.nextStep(bill);
    t("먼저 오르는 것은 일반 구간이다", [step.summer, step.stage], [false, 0]);
    t("그 구간이 오르는 청구 kWh 가 전망의 한도와 맞는다", step.at, 199 + 1);
}

/* 사용량이 상한과 정확히 같으면 아직 그 단계입니다(200 kWh 는 1단계 요금).
   예전에는 여기서 남은 양이 0 이 되어 "1단계" 옆으로 "이미 2단계 구간입니다"
   가 함께 떴습니다. */
for (const [key, kwh, days] of [
    ["2026-11", 200, [2026, 9, 20, 9]],
    ["2026-08", 300, [2026, 6, 20, 9]],
    ["2026-08", 450, [2026, 6, 20, 9]],
]) {
    const per = Period.of(key);
    const at = new Date(...days);
    const rs = [{ id: "c", t: at.toISOString(), v: kwh }];
    const bill = Bill.calc(Usage.segments(0, rs, per));
    const pj = Outlook.project(0, rs, per, 1.0, kwh, bill.stage, at);
    t(
        `${Period.label(key)} ${kwh} kWh — 상한 정각이어도 남은 양은 1 kWh`,
        +pj.remain.toFixed(6),
        1,
    );
}

/*
 * 마감 몇 분 전에는 512 kW 로도 다음 단계에 닿지 못합니다. 그건 "최고 단계" 가
 * 아니라 "이번 기간에는 넘을 수 없음" 입니다. 예전에는 둘 다 null 이라 매달
 * 14일 23:59 에 마지막 지침을 넣으면 몇 분 동안 "가장 높은 2단계입니다 —
 * 이후 사용분은 kWh당 214.6원" 이 떴습니다(3단계가 있는데도).
 */
{
    const per = Period.of("2026-09");
    const rs = [
        { id: "z", t: new Date(2026, 8, 14, 23, 59).toISOString(), v: 5516.3 },
    ];
    const bill = Bill.calc(Usage.segments(5138.1, rs, per));
    const late = Outlook.project(
        5138.1,
        rs,
        per,
        0.2,
        5516.3 - 5138.1,
        bill.stage,
        new Date(rs[0].t),
    );
    t(
        "마감 직전 — 최고 단계가 아니면 그렇게 말하지 않는다",
        late.topStage,
        false,
    );
    t("마감 직전 — 이번 기간에는 못 넘는다고 표시한다", late.locked, true);
    t(
        "마감 직전 — 지킬 선이 비어 있다",
        [late.limit, late.remain, late.perDayAllowed, late.at],
        [null, null, null, null],
    );
}

t(
    "아주 느리면 마감까지 안 닿는다",
    Outlook.project(
        base,
        readings,
        period,
        0.0001,
        100,
        stage0,
        new Date(2026, 7, 20, 12),
    ).at,
    null,
);
/*
 * 최고 단계는 "전망 없음" 이 아닙니다.
 *
 * 예전에는 여기서 통째로 null 을 냈습니다. 그러자 최고 단계에 들어선
 * 순간 그래프의 예상선도, 마감 예측 카드도, 경고도 한꺼번에 사라졌습니다 —
 * 요금이 가장 크게 뛴 그때 화면이 가장 조용해졌습니다. 실제로 겪었습니다.
 *
 * 지킬 선(limit·remain·at·perDayAllowed)만 비우고, 단계와 무관한
 * "이대로 가면 얼마나 쓰는가" 는 그대로 남깁니다.
 */
{
    const top = Outlook.project(
        base,
        readings,
        period,
        1.0,
        100,
        2,
        new Date(2026, 7, 20, 12),
    );
    t("최고 단계여도 전망은 돌려준다", top !== null, true);
    t("최고 단계라고 표시한다", top.topStage, true);
    t("최고 단계는 '못 넘음' 과 다르다", top.locked, false);
    t("지킬 선은 없다 — 한도", top.limit, null);
    t("지킬 선은 없다 — 남은 양", top.remain, null);
    t("지킬 선은 없다 — 닿는 시각", top.at, null);
    t("지킬 선은 없다 — 하루 허용량", top.perDayAllowed, null);
    t("아래 단계에서는 topStage 가 서지 않는다", proj.topStage, false);
}

/*
 * 외삽 속도 0 은 "마지막 값 유지" 와 같은 결과여야 합니다.
 *
 * 이 등식이 maxRateForStage 의 "지금 멈춰도 넘었다" 분기를 앱에서
 * 닿지 않게 만듭니다 — 앱은 늘 현재 단계를 물어보기 때문입니다.
 * 등식이 깨지면 그 분기가 살아나므로, 지워 두지 않고 여기서 지킵니다.
 */
for (const [label, key, b0, rows] of [
    ["한 계절", "2026-11", 1000, [1150, 1215]],
    ["계절 걸침", "2026-09", 5138.1, [5257.8, 5388.1]],
    ["많이 쓴 달", "2026-11", 1000, [1500, 1900]],
]) {
    const per = Period.of(key);
    const rs = rows.map((v, i) => ({
        id: String(i),
        t: new Date(2026, per.start.getMonth(), 20 + i * 5, 12).toISOString(),
        v,
    }));
    const keep = Bill.calc(Usage.segments(b0, rs, per));
    const zero = Bill.calc(Usage.segments(b0, rs, per, 0));
    t(`속도 0 은 값 유지와 같다 — ${label}`, zero.stage, keep.stage);
    t(`속도 0 은 총량도 같다 — ${label}`, zero.rawTotal, keep.rawTotal);
}

const over = Outlook.project(
    100,
    [{ id: "y", t: new Date(2026, 7, 20).toISOString(), v: 900 }],
    period,
    1.0,
    800,
    0,
    new Date(2026, 7, 20),
);
t("이미 넘었으면 허용 속도 0", over.maxRate, 0);
t("이미 넘었으면 남은 양 0 (더 쓸 수 없음)", over.remain, 0);
t("남은 양은 음수가 되지 않는다", proj.remain >= 0 && over.remain >= 0, true);

t(
    "닿는 시각이 있으면 남은 날도 있다",
    proj.at !== null && proj.daysLeft > 0,
    true,
);
t(
    "남은 날 × 속도 = 남은 양",
    +(proj.daysLeft * 24 * 1.0).toFixed(4),
    +proj.remain.toFixed(4),
);
t(
    "마감까지 안 닿으면 남은 날 없음",
    Outlook.project(
        base,
        readings,
        period,
        0.0001,
        100,
        stage0,
        new Date(2026, 7, 20, 12),
    ).daysLeft,
    null,
);

/* 예전에 화면 쪽에서 { ...project(), basis, perDay } 로 조립하다가,
   project() 가 null 을 돌려주는 경우(최고 단계)에 basis 만 있는 객체가
   만들어져 마감 예측이 undefined 를 계산하다 멈춘 적이 있습니다.
   조립을 Outlook 안으로 옮긴 뒤로는 "완전하거나 null" 만 나옵니다. */
group("전망 조립 — 화면이 반쪽짜리 값을 받지 않는가");
const scen = Analyze.scenarios(readings, period, 100);
const before = new Date(2026, 7, 21);
const full = Outlook.of(
    base,
    readings,
    period,
    scen,
    100,
    stage0,
    new Date(2026, 7, 20, 12),
    before,
);
t("전망 한 벌이 나온다", full !== null, true);
t(
    "필요한 값이 모두 있다",
    [
        "topStage",
        "locked",
        "maxRate",
        "perDayAllowed",
        "limit",
        "remain",
        "at",
        "daysLeft",
        "basis",
        "rate",
        "perDay",
    ].every((k) => k in full),
    true,
);
t("기록이 하나면 쓸 수 있는 것으로 대체", full.basis, "기간 평균");

/* 기록이 둘 이상이면 config 가 정한 기준을 씁니다 */
const two = [
    { id: "a", t: new Date(2026, 7, 18, 12).toISOString(), v: 160 },
    { id: "b", t: new Date(2026, 7, 20, 12).toISOString(), v: 200 },
];
const pair = Outlook.of(
    base,
    two,
    period,
    Analyze.scenarios(two, period, 100),
    100,
    stage0,
    new Date(2026, 7, 20, 12),
    before,
);
t("근거는 config 가 정한 기준", pair.basis, CONFIG.forecastBasis);

/* 반쪽짜리 객체가 새어 나가면 화면이 undefined 를 계산하다 멈춥니다 */
t(
    "최고 단계여도 속도는 알려 준다 (예상선이 사라지지 않게)",
    Outlook.of(
        base,
        readings,
        period,
        scen,
        100,
        2,
        new Date(2026, 7, 20, 12),
        before,
    )?.rate > 0,
    true,
);
t(
    "기간이 끝났으면 null",
    Outlook.of(
        base,
        readings,
        period,
        scen,
        100,
        stage0,
        new Date(2026, 7, 20, 12),
        period.end,
    ),
    null,
);
t(
    "예측할 기록이 없으면 null",
    Outlook.of(
        base,
        readings,
        period,
        [],
        100,
        stage0,
        new Date(2026, 7, 20, 12),
        before,
    ),
    null,
);

/* 「월별 이력」 의 "지난달 같은 시점" 비교가 씁니다 */
group("월별 이력 — 지난달 같은 시점 사용량");
t(
    "시작 시점은 0",
    Analyze.usedAt(base, readings, period, period.start.getTime()),
    0,
);
t(
    "기록 시점은 100",
    Analyze.usedAt(base, readings, period, new Date(2026, 7, 20, 12).getTime()),
    100,
);
t(
    "기준값 없으면 null",
    Analyze.usedAt(null, readings, period, Date.now()),
    null,
);

/* ---------------------------------------------------------------- 표시 형식 */
group("표시 형식");
t("signed 양수", fmt.signed(2.8), "+2.8");
t("signed 음수", fmt.signed(-100), "-100.0");
t("signed 0", fmt.signed(0), "0.0");
t("won", fmt.won(21800), "21,800원");
/* 산출 내역은 원 미만을 보여 줘야 줄을 더한 값이 절사 전 금액과 맞습니다. */
t(
    "wonDetail — 원 미만이 있으면 두 자리",
    [
        fmt.wonDetail(9075.5032),
        fmt.wonDetail(17320.2968),
        fmt.wonDetail(877.4194),
        fmt.wonDetail(0.04),
    ],
    ["9,075.50원", "17,320.30원", "877.42원", "0.04원"],
);
/* 한 자리로 반올림하면 정수처럼 찍혀 산출 줄의 합이 청구액보다 1원 커지던 값들 */
t(
    "wonDetail — 정수에 가까워도 원 미만이면 소수를 보인다",
    [fmt.wonDetail(2331.9866666666653), fmt.wonDetail(1599.97)],
    ["2,331.99원", "1,599.97원"],
);
t(
    "wonDetail — 정수와 부동소수 찌꺼기는 소수점 없이",
    [fmt.wonDetail(19800), fmt.wonDetail(15239.999999999998)],
    ["19,800원", "15,240원"],
);
t(
    "duration 분/시간/일",
    [
        fmt.duration(30 * MINUTE),
        fmt.duration(3.7 * HOUR_MS),
        fmt.duration(7.7 * DAY_MS),
    ],
    ["30분", "3.7시간", "7.7일"],
);
/* 단위를 반올림 전 값으로 고르면 경계 바로 아래가 다음 단위의 값으로 찍힙니다 */
t(
    "duration 경계 — 60분·48.0시간이 아니라 1.0시간·2.0일",
    [fmt.duration(59.7 * MINUTE), fmt.duration(47.96 * HOUR_MS)],
    ["1.0시간", "2.0일"],
);
/* 입력을 로컬 시각으로 만들어야 어느 시간대에서 돌려도 같은 답이 나옵니다.
   예전에는 UTC 문자열을 넣고 KST 결과를 기대해서 TZ=UTC 에서 깨졌습니다. */
t(
    "dateTime — 24시간제, 날짜는 3/15 꼴",
    fmt.dateTime(new Date(2026, 7, 23, 20, 54)),
    "8/23 20:54",
);
t(
    "stamp — 해가 붙어도 같은 꼴",
    fmt.stamp(new Date(2026, 8, 15, 7, 45).toISOString()),
    "2026/9/15 07:45",
);
t("JSON 4칸 + 끝 개행", toJsonText({ a: 1 }), '{\n    "a": 1\n}\n');

/* 브라우저 로케일에 따라 datetime-local 이 오전/오후로 나오는 것을
   페이지에서 막을 수 없어, 시각만 직접 받습니다. 관대하게 받되
   애매한 것은 거절해야 잘못 기록되지 않습니다. */
group("24시간제 시각 입력");
for (const [input, want] of [
    ["14:30", "14:30"],
    ["14.30", "14:30"],
    ["1430", "14:30"],
    ["930", "09:30"],
    ["0930", "09:30"],
    ["9:5", "09:05"],
    ["14", "14:00"],
    ["0", "00:00"],
    ["23:59", "23:59"],
    ["  7:05 ", "07:05"],
    ["24:00", null],
    ["23:60", null],
    ["abc", null],
    ["", null],
    ["12:345", null],
    ["1:2:3", null],
    ["오후 2:30", null],
]) {
    t(`parseTime(${JSON.stringify(input)})`, parseTime(input), want);
}
const d = toDate("2026-08-23", "1430");
t(
    "toDate",
    [d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()],
    [2026, 7, 23, 14, 30],
);
t("toDate 날짜 없음", toDate("", "1430"), null);
t("toDate 잘못된 시각", toDate("2026-08-23", "25:00"), null);

/*
 * 지침 칸.
 *
 * 여기서 막지 못하면 파일까지 갑니다. 특히 무한대는 JSON 에 실을 수 없어
 * 저장할 때 null 로 바뀌고, 그 뒤로는 사용량이 음수가 된 채 되돌릴 수도
 * 없습니다 — NaN 만 걸러서는 잡히지 않는 값이라 따로 지켜 둡니다.
 */
group("지침 값 읽기 — 계량기에 있을 수 없는 값은 막는다");
for (const [input, want] of [
    ["5309.2", 5309.2],
    ["5309", 5309],
    ["  5309.2  ", 5309.2],
    [".5", 0.5],
    ["0", 0],
    ["5309.2.1", null], // 앞부분만 읽으면 오타가 다른 값으로 저장됩니다
    ["5150,2", null], // 맥 키보드에서 . 옆의 , 오타 — 예전엔 5150
    ["5,150.2", null], // 예전엔 5
    ["5309.", 5309],
    ["", null],
    ["abc", null],
    ["-5309.2", null], // 계량기는 거꾸로 가지 않습니다
    ["-0.1", null],
    ["Infinity", null], // 저장하면 null 이 되어 기록이 망가집니다
    ["-Infinity", null],
    ["1e400", null], // 넘쳐서 Infinity 가 됩니다
    ["1" + "0".repeat(400), null], // 자릿수만으로도 Infinity 가 됩니다
    [null, null],
    [undefined, null],
]) {
    t(`parseReading(${JSON.stringify(input)})`, parseReading(input), want);
}
t(
    "통과한 값은 JSON 을 왕복해도 그대로다",
    JSON.parse(JSON.stringify({ v: parseReading("5309.2") })).v,
    5309.2,
);

/* ---------------------------------------------------------------- 형식 버전 */
/* 파일에 version 이 없으면 나중에 자료 구조를 바꿨을 때 옛 파일을 알아볼 수
   없고, 더 새 앱이 만든 파일을 옛 앱이 덮어써 모르는 필드를 지워 버립니다. */
group("형식 버전");
t("빈 문서에 현재 버전", emptyDoc().version, DATA_VERSION);
t(
    "version 없던 파일도 받아들임",
    migrate({ months: {} }).doc.version,
    DATA_VERSION,
);
t(
    "내용은 그대로 보존",
    migrate({ months: { "2026-09": { base: 5, rec: [] } } }).doc.months[
        "2026-09"
    ].base,
    5,
);
t(
    "모르는 필드도 지우지 않음",
    migrate({ version: 1, months: {}, savedAt: "x", 메모: "y" }).doc.메모,
    "y",
);
t(
    "더 새 버전이면 doc 은 null (덮어쓰면 안 됨)",
    migrate({ version: DATA_VERSION + 1, months: {} }).doc,
    null,
);
t(
    "더 새 버전이면 tooNew",
    migrate({ version: DATA_VERSION + 1, months: {} }).tooNew,
    true,
);
t("망가진 입력은 빈 문서", migrate(null).doc.months, {});
t("months 가 없으면 빈 문서", migrate({ version: 1 }).doc.months, {});

/* ---------------------------------------------------------------- 합치기 */
/* 창을 두 개 열면 각자 문서 전체를 들고 있다가 통째로 덮어씁니다.
   합치지 않으면 나중에 저장한 쪽이 상대의 기록을 조용히 지웁니다. */
group("합치기 — 창을 두 개 열어도 기록이 사라지지 않는가");

const rec = (id, day, v) => ({
    id,
    t: new Date(2026, 7, day, 12).toISOString(),
    v,
});
const doc = (months) => ({ version: DATA_VERSION, months });

const mineDoc = doc({
    "2026-09": { base: 100, rec: [rec("a", 20, 150), rec("나", 22, 200)] },
});
const theirsDoc = doc({
    "2026-09": { base: 100, rec: [rec("a", 20, 150), rec("다", 23, 260)] },
});

const both = mergeDocs(mineDoc, theirsDoc);
t(
    "양쪽 기록이 모두 남는다",
    both.months["2026-09"].rec.map((r) => r.id),
    ["a", "나", "다"],
);
t(
    "겹치는 id 는 하나만",
    both.months["2026-09"].rec.filter((r) => r.id === "a").length,
    1,
);
t(
    "시간순으로 정렬",
    both.months["2026-09"].rec.map((r) => r.v),
    [150, 200, 260],
);
t("합친 문서도 현재 버전", both.version, DATA_VERSION);

/* 서버와 마지막으로 맞춘 판(synced)과 견줍니다. 그 판에 있던 것이 한쪽에서
   빠졌으면 지운 것, 없던 것이 한쪽에 생겼으면 넣은 것입니다. */
const synced = doc({
    "2026-09": { base: 100, rec: [rec("a", 20, 150), rec("다", 23, 260)] },
});
const septDoc = (base, ...recs) => doc({ "2026-09": { base, rec: recs } });
const idsOf = (d) => d.months["2026-09"].rec.map((r) => r.id);

t(
    "상대가 지운 기록은 내 쪽에 남아 있어도 뺀다",
    idsOf(
        mergeDocs(
            septDoc(100, rec("a", 20, 150), rec("다", 23, 260)),
            septDoc(100, rec("a", 20, 150)),
            synced,
        ),
    ),
    ["a"],
);
t(
    "내가 지운 기록은 상대 쪽에 남아 있어도 뺀다",
    idsOf(
        mergeDocs(
            septDoc(100, rec("a", 20, 150)),
            septDoc(100, rec("a", 20, 150), rec("다", 23, 260)),
            synced,
        ),
    ),
    ["a"],
);
t(
    "양쪽에서 새로 넣은 것은 모두 남는다",
    idsOf(
        mergeDocs(
            septDoc(
                100,
                rec("a", 20, 150),
                rec("나", 22, 200),
                rec("다", 23, 260),
            ),
            septDoc(
                100,
                rec("a", 20, 150),
                rec("다", 23, 260),
                rec("라", 24, 300),
            ),
            synced,
        ),
    ),
    ["a", "나", "다", "라"],
);
t(
    "내가 아무것도 안 했으면 상대 것 그대로",
    mergeDocs(synced, septDoc(120, rec("다", 23, 260)), synced).months,
    septDoc(120, rec("다", 23, 260)).months,
);

/* 문서의 최상위 키(version·months)만 보면 달이 되살아나도 통과합니다.
   달 목록 자체가 비어 있는지를 봅니다. */
const augDoc = doc({ "2026-08": { base: 1, rec: [rec("z", 1, 2)] } });
t(
    "내가 비운 달은 되살아나지 않는다",
    mergeDocs(doc({}), augDoc, augDoc).months,
    {},
);
t(
    "내가 비운 달에 상대가 새로 넣은 기록은 남는다",
    mergeDocs(
        doc({}),
        doc({ "2026-08": { base: 1, rec: [rec("z", 1, 2), rec("y", 2, 3)] } }),
        augDoc,
    ).months,
    { "2026-08": { base: null, rec: [rec("y", 2, 3)] } },
);
t(
    "상대가 바꾼 기준값은 내가 안 건드렸으면 따른다",
    mergeDocs(septDoc(100), septDoc(120, rec("a", 20, 150)), synced).months[
        "2026-09"
    ].base,
    120,
);
t(
    "둘 다 바꿨으면 내 기준값",
    mergeDocs(septDoc(777), septDoc(120, rec("a", 20, 150)), synced).months[
        "2026-09"
    ].base,
    777,
);

/* 그 판을 모르면(그 판을 남기기 전의 앱이 쓴 사본) 예전 규칙 그대로입니다. */
t(
    "내 기준값이 이긴다",
    mergeDocs(
        doc({ "2026-09": { base: 777, rec: [] } }),
        doc({ "2026-09": { base: 100, rec: [rec("a", 20, 150)] } }),
    ).months["2026-09"].base,
    777,
);
t(
    "내가 모르는 달은 상대 것을 그대로",
    mergeDocs(doc({}), doc({ "2026-08": { base: 42, rec: [] } })).months[
        "2026-08"
    ].base,
    42,
);
t(
    "내 기준값이 비어 있으면 상대가 적어 둔 값을 지우지 않는다",
    mergeDocs(
        doc({ "2026-09": { base: null, rec: [rec("a", 20, 150)] } }),
        doc({ "2026-09": { base: 100, rec: [] } }),
    ).months["2026-09"].base,
    100,
);
t(
    "양쪽 다 비어 있으면 그 달은 남기지 않는다",
    mergeDocs(doc({ "2026-09": { base: null, rec: [] } }), doc({})).months,
    {},
);
t(
    "한쪽이 빈 문서여도 안전",
    mergeDocs(null, theirsDoc).months["2026-09"].rec.length,
    2,
);

/* 견주는 것은 달마다입니다. 판 전체에서 아는 id 를 모으면, 다른 달로 옮긴
   기록이 옛 달에서도 새 달에서도 "지운 것" 이 되어 양쪽에서 사라집니다. */
{
    const moved = rec("x", 20, 150);
    const before = doc({ "2026-09": { base: 100, rec: [moved] } });
    const merged = mergeDocs(
        doc({
            "2026-09": { base: 100, rec: [] },
            "2026-10": { base: 200, rec: [moved] },
        }),
        before,
        before,
    );
    t("다른 달로 옮긴 기록은 옮긴 달에 남는다", merged.months["2026-10"].rec, [
        moved,
    ]);
    t("옛 달에서는 빠진다", merged.months["2026-09"].rec, []);
}

/* 합친 뒤 이 기기에서 지운 것을 한 번 더 걸러 냅니다 */
{
    const d = doc({
        "2026-08": { base: null, rec: [rec("z", 1, 2)] },
        "2026-09": { base: 100, rec: [rec("a", 20, 150), rec("b", 21, 160)] },
    });
    const out = dropRecords(d, new Set(["z", "a"]));
    t("걸러 낸 기록이 빠진다", idsOf(out), ["b"]);
    t("비게 된 달은 남기지 않는다", "2026-08" in out.months, false);
    t("거를 것이 없으면 그대로", dropRecords(theirsDoc, new Set()), theirsDoc);
}

/* ------------------------------------------------------------ 마감된 달 판정 */
group("마감된 달 — 건드릴 때 확인을 받는 기준");
{
    /* 2026-08 검침월 = 7/15 00:00 ~ 8/15 00:00 */
    const key = "2026-08";
    t(
        "마감 시각 하루 뒤면 끝난 달",
        Period.isClosed(key, new Date(2026, 7, 16, 0, 0)),
        true,
    );
    t(
        "마감 직전은 아직 진행 중",
        Period.isClosed(key, new Date(2026, 7, 14, 23, 59)),
        false,
    );
    /* 경계는 end 를 포함합니다 — end 는 다음 기간의 시작이라 그 순간 이미 넘어간 것입니다 */
    t(
        "마감 시각 정각이면 끝난 것",
        Period.isClosed(key, new Date(2026, 7, 15, 0, 0)),
        true,
    );
    t(
        "다음 달은 같은 시점에 아직 진행 중",
        Period.isClosed("2026-09", new Date(2026, 7, 26, 12, 0)),
        false,
    );

    /* 화면이 아니라 적어 넣은 날짜가 달을 정합니다. 마감된 달을 보며 오늘 값을
       넣으면 이번 달로 들어가므로, 그때는 확인이 뜨지 않아야 합니다. */
    t(
        "8/26 에 적은 값은 진행 중인 달로 간다",
        Period.isClosed(
            Period.keyOf(new Date(2026, 7, 26)),
            new Date(2026, 7, 26),
        ),
        false,
    );
    t(
        "8/10 에 적은 값은 마감된 달로 간다",
        Period.isClosed(
            Period.keyOf(new Date(2026, 7, 10)),
            new Date(2026, 7, 26),
        ),
        true,
    );

    /* 안내 문구는 한 곳에서 만듭니다 — 입력·삭제·초기화가 저마다 지어내면
       언제고 화면마다 다른 말을 하게 됩니다. */
    t(
        "마감된 달이면 안내 한 줄",
        Period.closedNotice(key, new Date(2026, 7, 26)),
        "2026년 8월분은 검침이 끝난 달입니다.",
    );
    t(
        "진행 중이면 빈 문자열 (붙일 것이 없음)",
        Period.closedNotice("2026-09", new Date(2026, 7, 26)),
        "",
    );
}

/* ------------------------------------------------ 입력칸에 미리 채우는 예상 지침 */
group("예상 지침 — 입력칸에 미리 채우는 값");

{
    const t0 = new Date(2026, 7, 20, 12, 0);
    const recs = [
        { id: "a", t: new Date(2026, 7, 20, 0, 0).toISOString(), v: 100 },
        { id: "b", t: t0.toISOString(), v: 112 }, // 12시간에 12 kWh = 1 kW
    ];

    t(
        "속도만큼 밀어 준다",
        Analyze.readingAt(recs, 1, new Date(2026, 7, 20, 18, 0)),
        118, // 112 + 1kW × 6시간
    );
    t("마지막 기록 시각이면 그대로", Analyze.readingAt(recs, 1, t0), 112);
    t(
        "지난 시각이면 밀지 않는다",
        Analyze.readingAt(recs, 1, new Date(2026, 7, 20, 6, 0)),
        112,
    );

    /* 근거가 없으면 값을 지어내지 않고 물러섭니다 — 부르는 쪽이 마지막 지침을 씁니다 */
    t("속도를 모르면 null", Analyze.readingAt(recs, null, t0), null);
    t("기록이 없으면 null", Analyze.readingAt([], 1, t0), null);

    /* 고른 속도가 화면 곳곳에서 같아야 입력칸과 마감 예측이 어긋나지 않습니다 */
    const scen = [
        ["기간 평균", 0.5],
        [CONFIG.forecastBasis, 0.8],
    ];
    t("설정한 근거를 고른다", Analyze.pickScenario(scen)[1], 0.8);
    t(
        "그 근거가 없으면 첫 후보",
        Analyze.pickScenario([["기간 평균", 0.5]])[1],
        0.5,
    );
    t("후보가 없으면 null", Analyze.pickScenario([]), null);

    /* 실제 기록으로 — 마지막 기록 뒤 시점의 예상은 그 값보다 커야 합니다 */
    const sep = data.months["2026-09"];
    if (sep && sep.rec.length) {
        const sepRec = sep.rec
            .slice()
            .sort((a, b) => new Date(a.t) - new Date(b.t));
        const sepLast = sepRec[sepRec.length - 1];
        const sepPeriod = Period.of("2026-09");
        const picked = Analyze.pickScenario(
            Analyze.scenarios(sepRec, sepPeriod, sepLast.v - sep.base),
        );
        const later = new Date(new Date(sepLast.t).getTime() + 6 * HOUR_MS);
        t(
            "실제 데이터 — 6시간 뒤 예상은 마지막 지침보다 크다",
            Analyze.readingAt(sepRec, picked[1], later) > sepLast.v,
            true,
        );
    }
}

/* ---------------------------------------------------------------- 결과 */
finish();
