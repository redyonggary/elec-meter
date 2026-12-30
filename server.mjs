#!/usr/bin/env node
/**
 * 전기 사용량 계산기 서버.
 *
 * 컨테이너 안에서 24시간 돕니다. 하는 일은 이것뿐입니다.
 *   * dist/ 로 빌드된 앱을 내보냅니다.
 *   * elec-data.json 읽기·저장은 scripts/data-api.mjs 가 맡습니다.
 *   * http 로 들어온 접속을 https 쪽으로 돌려보냅니다.
 *   * 모르는 이름으로 온 요청은 어디로 가야 하는지 알려 주고 돌려보냅니다.
 *   * 모르는 기기에서 온 요청은 아무 말 없이 연결을 끊습니다.
 *   * 응답마다 잠금 헤더를 붙입니다.
 *
 * TLS 는 이 서버가 쥐지 않습니다.
 *
 *   호스트의 Tailscale 이 443 에서 인증서를 들고 받아 이리로 평문으로
 *   넘겨줍니다. 인증서 발급도 90일 갱신도 그쪽이 알아서 하므로 컨테이너
 *   안에는 키가 아예 없습니다 — 이미지를 다시 만들어도 잃을 것이 없습니다.
 *
 *       tailscale serve --bg --https=443 http://127.0.0.1:4173
 *
 * 누가 접속할 수 있는지는 두 겹으로 정해집니다.
 *
 *   바깥 겹은 도커입니다. 컨테이너 안에서는 0.0.0.0 에 그냥 듣지만, 밖에서
 *   닿으려면 도커가 포트를 내보내 줘야 합니다. compose.yaml 의 ports 에
 *   127.0.0.1 하나만 적혀 있어서, 이 컴퓨터 밖에서 이 문으로 오는 길은
 *   아예 없습니다. 와이파이로도 tailnet 으로도 직접 닿지 못합니다.
 *
 *   안쪽 겹이 이 파일입니다. 위의 443 을 지나온 요청은 전부 127.0.0.1 에서
 *   오는 것처럼 보이므로, 어느 기기였는지는 Tailscale 이 붙여 주는
 *   x-forwarded-for 로만 알 수 있습니다. 그 주소가 .env 의
 *   ALLOW_DEVICES 에 있는지 봅니다.
 *
 * 사용법
 *   docker compose up -d       24시간 실행
 *   docker compose down        멈춤
 *   node server.mjs            도커 없이 직접 (PORT · HOST 환경변수로 조정)
 */
import { createServer } from "node:http";
import { existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";

import {
    clock,
    dataApi,
    DATA_DIR,
    DATA_FILE,
    DATA_PATH,
    ROOT,
} from "./scripts/data-api.mjs";

/* 컨테이너 안에서는 모든 인터페이스에 듣습니다 — 노출은 도커가 정합니다 */
const HOST = process.env.HOST ?? "0.0.0.0";
const PORT = Number(process.env.PORT ?? 4173);
const DIST = join(ROOT, "dist");

/*
 * http 로 직접 들어온 접속을 돌려보낼 곳. 값은 .env 에 있고 compose.yaml 이 넘겨줍니다.
 *
 * 비워 두면 리다이렉트하지 않습니다 — 도커 없이 `node server.mjs` 로 띄우거나
 * 개발 중일 때는 돌려보낼 https 주소가 아예 없기 때문입니다.
 */
const PUBLIC_URL = (process.env.PUBLIC_URL ?? "").replace(/\/+$/, "");

/* 안내 문구를 상황에 맞게 고르기 위해서만 씁니다 */
const inContainer = existsSync("/.dockerenv");

const MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
};

/* ---------------------------------------------------------------- 지키는 것 */

/**
 * 모든 응답에 붙이는 헤더.
 *
 * 이 앱은 밖에서 가져오는 것이 하나도 없습니다 — 폰트도 아이콘도 CDN 도 없이
 * 전부 자기 파일입니다. 그래서 가장 좁게 잠가도 깨질 것이 없습니다.
 * 나중에 무엇을 덧붙이다 실수해도 그때 이 줄들이 대신 막아 줍니다.
 *
 * style-src 에 'unsafe-inline' 이 있는 것은 style 속성(:style 바인딩·SVG)
 * 때문입니다. 스타일 주입은 스크립트 주입과 달리 할 수 있는 일이 적습니다.
 */
const GUARD_HEADERS = {
    "Content-Security-Policy": [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data:", // 파비콘이 data: URI 로 들어 있습니다
        "connect-src 'self'",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'", // 남의 페이지가 덮어씌워 클릭을 가로채지 못하게
    ].join("; "),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
};

/**
 * 문 앞에서 돌려보내는 화면. 이름을 못 알아봤을 때(421) 씁니다.
 *
 * 모르는 기기는 화면 없이 연결을 끊지만, 이쪽은 화면을 줍니다. 여기 걸릴
 * 사람은 거의, 주소를 바꿔 놓고 PUBLIC_URL 을 고치지 않은 나 자신입니다.
 *
 * no-store 가 중요합니다. 주소를 고쳐 넣고 다시 띄웠는데 브라우저가 들고
 * 있던 거절 화면을 그대로 보여 주면, 고친 것이 안 먹은 줄 알고 엉뚱한 데를
 * 뒤지게 됩니다.
 *
 * 받은 값을 화면에 되비추지 않습니다 — 남이 적어 보낸 것을 그대로 내보내는
 * 버릇은 들이지 않는 편이 낫습니다. 대신 어디로 가야 하는지 적습니다.
 */
function refuseName(res) {
    res.writeHead(421, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
    });
    res.end(
        "이 주소로는 열 수 없습니다.\n" +
            (PUBLIC_URL ? `접속 주소는 ${PUBLIC_URL} 입니다.\n` : ""),
    );
}

/* ---------------------------------------------------------------- 아는 이름만 */

/**
 * 아는 이름으로 온 요청만 받습니다.
 *
 * 브라우저의 "같은 사이트끼리만" 규칙은 주소창에 적힌 이름으로 판단합니다.
 * 그래서 남의 도메인을 이 서버 주소로 바꿔치기하면(DNS 리바인딩) 그 페이지가
 * 같은 출처 행세를 하며 기록을 읽고 덮어쓸 수 있습니다. 실제로 Host 를 남의
 * 이름으로 적어도 저장이 됐습니다.
 *
 * 이름이 IP 면 그대로 받습니다. 리바인딩은 공격자의 "도메인 이름"이 있어야
 * 성립하고, IP 로 직접 부르는 요청은 애초에 다른 출처라 브라우저가 막습니다.
 * 그래서 검사할 것은 도메인 이름뿐입니다.
 */
const PUBLIC_HOST = PUBLIC_URL ? new URL(PUBLIC_URL).hostname : "";
const IP_LIKE = /^(\d{1,3}\.){3}\d{1,3}$|^\[[0-9a-fA-F:]+\]$/;

function hostAllowed(req) {
    const raw = (req.headers.host || "").toLowerCase();

    /* IPv6 는 [::1]:4173 처럼 대괄호 안에 콜론이 있습니다. 첫 콜론에서 자르면
       "[" 만 남아 멀쩡한 주소가 거절됩니다. */
    const host = raw.startsWith("[")
        ? raw.slice(0, raw.indexOf("]") + 1)
        : raw.split(":")[0];

    if (!host) return false;
    if (IP_LIKE.test(host)) return true; // 리바인딩에 쓸 수 없는 이름
    if (host === "localhost") return true;
    return host === PUBLIC_HOST;
}

/* ---------------------------------------------------------------- 아는 기기만 */

/**
 * 들여보낼 기기들의 Tailscale 주소. 값은 .env 에 있고 compose.yaml 이 넘겨줍니다.
 *
 * tailnet 에 있는 기기는 이미 전부 내 계정 것이라, 이 목록이 막는 것은
 * 남이 아니라 "안 쓰기로 한 내 기기" 입니다. 시험 삼아 붙여 본 아이패드나
 * 오래 꺼져 있는 윈도우가 그렇습니다 — 그중 하나를 잃어버렸을 때
 * 기록까지 함께 열리지는 않게 합니다.
 *
 * 기기당 주소가 IPv4·IPv6 둘이라 둘 다 적습니다. 지금은 MagicDNS 가
 * AAAA 를 주지 않아 IPv4 로만 들어오지만, 그것이 바뀌는 날 이유를 모른 채
 * 막히는 편보다 두 줄 더 적어 두는 편이 낫습니다.
 */
const ALLOW_DEVICES = (process.env.ALLOW_DEVICES ?? "")
    .toLowerCase()
    .split(/[\s,]+/)
    .filter(Boolean);

/**
 * 이 요청을 보낸 기기의 주소. 프록시를 거치지 않았으면 null 입니다.
 *
 * 주소는 Tailscale 이 x-forwarded-for 에 적어 줍니다. 이 헤더는 원래
 * 누구든 지어낼 수 있는 글자지만, 여기서는 믿어도 됩니다 — 실제로 재 보니
 * Tailscale 은 상대가 적어 보낸 값을 이어 붙이지 않고 통째로 덮어씁니다.
 * 아이패드에서 폰 주소를 적어 보내도 도착한 값은 아이패드 주소였습니다.
 *
 * 그래도 맨 뒤를 읽습니다. 앞에 프록시가 하나 더 끼는 구성으로 바뀌면
 * 그때는 뒤쪽이 우리에게 가까운 쪽이라, 여기를 다시 손보지 않아도 됩니다.
 *
 * 들여보낼지 판단할 때도 로그에 적을 때도 이 값을 씁니다. 둘이 갈라지면
 * 같은 기기가 헤더 모양만 다르게 왔을 때 다른 기기로 세어집니다.
 */
function deviceOf(req) {
    const seen = req.headers["x-forwarded-for"];
    if (!seen) return null;
    return String(seen).toLowerCase().split(",").pop().trim();
}

/**
 * 들여보낼 기기인가. deviceOf 가 뽑아 준 주소를 받습니다 — 판단과 로그가
 * 같은 값을 보게 하려고 req 가 아니라 주소를 받습니다.
 *
 * 두 경우는 그냥 통과시킵니다.
 *   * 목록이 비어 있을 때 — 개발 중이거나 도커 없이 띄운 것입니다.
 *     도커로 띄울 때는 비어 있으면 compose.yaml 이 먼저 멈춥니다.
 *   * 주소가 없을 때(null) — 프록시를 거치지 않았다는 뜻이고, ports 에
 *     127.0.0.1 만 있으므로 이 컴퓨터 안에서 온 것뿐입니다.
 *     도커의 healthcheck 가 여기로 들어옵니다.
 */
function deviceAllowed(from) {
    if (!ALLOW_DEVICES.length) return true;
    return from == null || ALLOW_DEVICES.includes(from);
}

/**
 * 돌려보낸 기기를 로그에 적되, 같은 기기가 잇달아 두드리면 한 번만 적습니다.
 *
 * 화면으로는 아무것도 알려 주지 않으므로, 누가 왜 못 들어왔는지 남는 곳은
 * 여기뿐입니다. 폰이 갑자기 안 열릴 때 가장 먼저 볼 곳이기도 합니다.
 *
 * 그래도 줄 수는 줄여야 합니다. 브라우저는 화면 하나에 html·js·css 를 따로
 * 부르고, 실패하면 다시 시도합니다 — 아이패드에 열어 둔 탭 하나가 40초에
 * 일곱 줄을 남겼습니다. 그대로 두면 정작 봐야 할 저장 기록이 묻힙니다.
 * 다만 한참 만에 다시 두드린 것은 새 소식이므로, 시간이 지나면 다시 적습니다.
 */
const REFUSAL_GAP_MS = 60_000;
let lastRefusal = { from: "", at: 0 };

function noteRefusal(from) {
    const now = Date.now();
    if (from === lastRefusal.from && now - lastRefusal.at < REFUSAL_GAP_MS) {
        return;
    }
    lastRefusal = { from, at: now };
    console.log(`  ${clock()}  들여보내지 않음  ${from}`);
}

/* ---------------------------------------------------------------- https 로 */

/**
 * 이 요청이 https 를 거쳐 왔는가.
 *
 * Tailscale 이 443 에서 TLS 를 풀고 넘겨줄 때 이 헤더를 붙입니다. 없으면
 * 사용자가 http 주소로 직접 들어온 것입니다 — 옛 북마크를 눌렀을 때 등.
 *
 * 서버가 스스로 판단할 방법은 없습니다. 프록시가 넘겨주는 요청도 이 서버
 * 입장에서는 평문 http 라서, 그것까지 돌려보내면 무한히 맴돕니다.
 */
const cameOverHttps = (req) => req.headers["x-forwarded-proto"] === "https";

function redirectToHttps(req, res) {
    /* 301 이 아니라 302 입니다. 301 은 브라우저가 영구히 기억해서, 나중에
       이 구성을 되돌려도 http 주소가 계속 https 로 튑니다 — 그때는 캐시를
       손으로 지워야 합니다. 개인 도구에서 그 번거로움이 속도 이득보다 큽니다. */
    res.writeHead(302, {
        Location: PUBLIC_URL + (req.url || "/"),
        "Cache-Control": "no-store",
    });
    res.end();
}

/* ---------------------------------------------------------------- 정적 파일 */

/**
 * dist/ 밖으로 나가는 경로는 거절합니다.
 * 데이터 파일은 여기로 오지 않습니다 — 판(ETag)을 함께 줘야 해서 API 가 맡습니다.
 */
function resolveFile(urlPath) {
    let clean;
    try {
        clean = decodeURIComponent(urlPath.split("?")[0]);
    } catch {
        /* "%" 나 "%zz" 처럼 깨진 인코딩입니다. 앱이 만들어 내는 주소는 아니고,
           여기서 던지면 요청 하나 때문에 서버가 통째로 멈춥니다. */
        return null;
    }
    const rel = normalize(clean).replace(/^(\.\.[/\\])+/, "");
    const full = join(DIST, rel);
    if (!full.startsWith(DIST + sep) && full !== DIST) return null;
    if (existsSync(full) && statSync(full).isFile()) return full;
    return join(DIST, "index.html"); // SPA — 없는 경로는 앱이 처리합니다
}

async function serveStatic(req, res) {
    const file = resolveFile(req.url || "/");
    if (!file) {
        res.writeHead(404).end();
        return;
    }
    try {
        const st = statSync(file);

        /*
         * 판(ETag)을 함께 줍니다.
         *
         * no-cache 는 "쓰기 전에 물어보라" 는 뜻이지 "받아 오라" 가 아닙니다.
         * 견줄 판이 없으면 브라우저는 물어볼 말이 없어서 그냥 들고 있던 것을
         * 씁니다 — 고쳐서 배포해도 폰에는 옛 화면이 그대로 떴습니다.
         *
         * 빌드할 때만 바뀌는 파일들이라 크기와 수정 시각이면 충분합니다.
         * 내용이 그대로면 304 로 끝나서 오히려 가볍습니다.
         */
        const etag = `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
        if (req.headers["if-none-match"] === etag) {
            res.writeHead(304, { ETag: etag, "Cache-Control": "no-cache" });
            return res.end();
        }

        const body = await readFile(file);
        res.writeHead(200, {
            "Content-Type": MIME[extname(file)] || "application/octet-stream",
            "Content-Length": body.length,
            "Cache-Control": "no-cache",
            ETag: etag,
        });
        res.end(req.method === "HEAD" ? undefined : body);
    } catch {
        res.writeHead(404).end();
    }
}

/* ---------------------------------------------------------------- 실행 */

function banner() {
    const size = existsSync(DATA_PATH)
        ? `${(statSync(DATA_PATH).size / 1024).toFixed(1)} KB`
        : null;
    const bar = "─".repeat(46);
    console.log(bar);
    console.log(" 전기 사용량 계산기");
    /* 서버가 붙어 있는 주소와 사람이 실제로 여는 주소는 다릅니다 — 컨테이너
       안의 0.0.0.0 으로는 아무도 접속하지 않습니다. 어떻게 다른지가 세 경우
       모두 달라서 나눠 적습니다. 엉뚱한 주소를 알려 주면, 안 열릴 때 원인을
       엉뚱한 데서 찾게 됩니다. */
    console.log(` 서버    ${HOST}:${PORT}`);
    if (PUBLIC_URL) {
        console.log(` 접속    ${PUBLIC_URL} — TLS 는 Tailscale 이 맡습니다`);
        console.log("         http 로 들어오면 이 주소로 돌려보냅니다");
    } else if (inContainer) {
        console.log(
            "         밖으로 나가는 길은 compose.yaml 의 ports 가 정합니다",
        );
    } else {
        console.log(` 접속    http://127.0.0.1:${PORT}`);
    }
    /* 목록이 비어 있으면 아무도 막지 않습니다 — 잠겨 있는 줄 알았는데 아닌
       상황이 제일 나쁘므로, 켜져 있을 때만 적지 말고 꺼져 있을 때도 적습니다. */
    console.log(
        ALLOW_DEVICES.length
            ? ` 기기    적어 둔 주소 ${ALLOW_DEVICES.length}개만 들여보냅니다`
            : " 기기    가리지 않습니다 — ALLOW_DEVICES 가 비었습니다",
    );
    /* 기본 자리면 짧게, 옮겨 두었으면 그 자리를 그대로 적습니다 —
       DATA_DIR 을 바꿔 놓고도 늘 "data/" 라고 찍으면 배너가 거짓말을 합니다. */
    const where = DATA_DIR === join(ROOT, "data") ? "data" : DATA_DIR;
    console.log(
        ` 데이터  ${where}/${DATA_FILE}${size ? ` (${size})` : ""}` +
            ` · 백업 ${where}/backups/`,
    );
    /* 첫 실행에는 파일이 없습니다. 크기 자리에 "없음" 이라고만 적으면 무언가
       잘못된 줄 알기 쉽고, 설명까지 한 줄에 넣으면 DATA_DIR 이 긴 경우 줄이
       접혀 읽히지 않습니다 — 접속 줄과 같은 방식으로 아래에 답니다. */
    if (!size) {
        console.log("         아직 없습니다 — 첫 기록을 넣으면 만들어집니다");
    }
    console.log(bar);
    console.log();
}

if (!existsSync(join(DIST, "index.html"))) {
    /* 고치는 방법이 다릅니다 — 컨테이너 안에는 소스도 npm 도 없습니다 */
    console.error(
        inContainer
            ? "오류: dist/ 가 없습니다. 이미지를 다시 만들어 주세요: docker compose up -d --build"
            : "오류: dist/ 가 없습니다. 먼저 빌드해 주세요: npm run build",
    );
    process.exit(1);
}

const handleData = dataApi();

/**
 * 요청 하나가 잘못돼도 서버 전체가 멈추지 않게 감쌉니다.
 *
 * 처리 중에 던져진 것을 아무도 받지 않으면 Node 는 프로세스를 끝냅니다.
 * 24시간 도는 서버에서는 그것이 곧 앱이 멈추는 일이라, 마지막 그물을
 * 쳐 둡니다. 실제로 주소에 "%" 한 글자만 있어도 죽었습니다.
 */
async function safely(res, work) {
    try {
        await work();
    } catch (e) {
        console.error("요청을 처리하지 못했습니다.", e);
        if (!res.headersSent) {
            res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
            res.end("처리하지 못했습니다.\n");
        } else {
            res.end();
        }
    }
}

const server = createServer((req, res) => {
    /* 응답마다 적지 않고 여기서 한 번 세웁니다. 뒤에서 writeHead 로 무엇을
       더 얹든 함께 나가므로, 새 응답 경로를 만들다 빠뜨릴 일이 없습니다.
       데이터 API 의 응답도 이 뒤에서 만들어집니다. */
    for (const [name, value] of Object.entries(GUARD_HEADERS)) {
        res.setHeader(name, value);
    }

    /* 무엇을 하기 전에 누구를 찾아왔는지부터 봅니다.
       421 은 "그 이름은 이 서버가 맡은 이름이 아니다" 라는 뜻입니다. */
    if (!hostAllowed(req)) {
        refuseName(res);
        return;
    }

    /*
     * 다음은 어느 기기에서 왔는지.
     *
     * 여기서는 화면을 그려 주지 않고 연결을 그냥 끊습니다. 거절 문구를
     * 돌려주면 "막혔다" 는 사실과 함께 "여기 무언가 돌고 있다" 는 것까지
     * 알려 주게 되는데, 안 쓰기로 한 기기에 그럴 이유가 없습니다.
     *
     * 대신 폰을 다시 깔아 주소가 바뀌면 폰도 이렇게 조용히 닫힙니다 —
     * 화면만 봐서는 서버가 죽은 것과 구분되지 않습니다. 그때 볼 곳은
     * 아래 로그입니다: docker compose logs | grep 들여보내지
     */
    const from = deviceOf(req);
    if (!deviceAllowed(from)) {
        noteRefusal(from);
        /* 본문을 보내는 중이었어도 그냥 끊습니다 — 받다 만 것을 마저 읽어
           줄 이유가 없습니다. 끊긴 요청은 Node 가 알아서 접습니다. */
        req.socket.destroy();
        return;
    }

    /*
     * 데이터 API 가 먼저입니다 — 그쪽 경로는 리다이렉트하지 않습니다.
     *
     * 도커의 healthcheck 가 컨테이너 안에서 http 로 /__ping 을 두드리는데,
     * 그것까지 돌려보내면 302 를 받고 앱이 죽은 줄 압니다. 앱이 쓰는 저장
     * 요청은 어차피 https 로 들어온 화면에서 나가므로 걸릴 일이 없습니다.
     */
    safely(res, () =>
        handleData(req, res, () => {
            if (PUBLIC_URL && !cameOverHttps(req)) {
                return redirectToHttps(req, res);
            }
            return serveStatic(req, res);
        }),
    );
});

server.listen(PORT, HOST, banner);

/**
 * 컨테이너를 멈출 때 도커가 SIGTERM 을 보냅니다.
 * 받아서 정리하지 않으면 10초를 기다렸다 강제로 죽습니다 — 저장 중이었다면
 * 그 틈에 끊길 수 있습니다.
 */
for (const signal of ["SIGTERM", "SIGINT"]) {
    process.on(signal, () => {
        console.log("\n종료합니다.");
        server.close(() => process.exit(0));
        setTimeout(() => process.exit(0), 2000).unref();
    });
}
