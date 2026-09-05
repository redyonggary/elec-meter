/**
 * 아주 작은 검사 도구 — 검사 파일 네 벌이 함께 씁니다.
 *
 * 검사 틀을 따로 들이지 않는 이유는 이 프로젝트가 실행에 필요한 의존성을
 * 하나도 두지 않기 때문입니다. 필요한 것은 "맞나 틀리나" 와 "몇 건 통과"
 * 뿐이고, 그 정도는 서른 줄이면 됩니다.
 *
 * 모두 같은 도구를 쓰므로 출력 모양도 저절로 같아집니다.
 */
/**
 * 견주기용 문자열.
 *
 * 깊은 비교가 필요해 JSON 으로 맞추는데, JSON 에는 NaN 도 무한대도 없어서
 * 그냥 stringify 하면 셋 다 "null" 이 됩니다. 그러면 null 을 기대하는 검사가
 * NaN 이 나와도 통과합니다 — 이 앱은 "값을 낼 수 없음" 을 null 로 알리는
 * 곳이 많아서, 계산이 NaN 으로 무너져도 아무도 모르게 됩니다.
 * 그래서 그 셋만 눈에 보이는 이름으로 바꿔 둡니다.
 */
const show = (v) =>
    JSON.stringify(v, (_, x) =>
        typeof x === "number" && !Number.isFinite(x) ? `«${x}»` : x,
    );

export function runner() {
    let pass = 0;
    let fail = 0;

    /** 값 하나를 견줍니다. */
    function t(label, got, want) {
        const ok = show(got) === show(want);
        ok ? pass++ : fail++;
        console.log(`  ${ok ? "✓" : "✗"} ${label}`);
        if (!ok)
            console.log(`      얻음 ${show(got)}\n      기대 ${show(want)}`);
    }

    function group(name) {
        console.log(`\n${name}`);
    }

    /** 마지막에 한 번 부릅니다. 실패가 있으면 0 이 아닌 값으로 끝냅니다. */
    function finish() {
        console.log(`\n${"─".repeat(46)}`);
        console.log(
            fail === 0
                ? `  ${pass}건 모두 통과`
                : `  ${pass}건 통과 · ${fail}건 실패`,
        );
        process.exit(fail ? 1 : 0);
    }

    return { t, group, finish };
}
