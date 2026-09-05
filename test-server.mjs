#!/usr/bin/env node
/**
 * 서버 회귀 테스트 —  npm run test:server
 *
 * server.mjs 가 맡은 네 가지를 지킵니다.
 *   * 아는 이름으로 온 요청만 받는가 (DNS 리바인딩 방어)
 *   * 들여보내기로 한 기기에서 온 요청만 받는가
 *   * http 로 들어오면 https 로 돌려보내는가
 *   * 앱 파일을 판(ETag)과 잠금 헤더와 함께 내주는가
 *
 * 지금까지 손으로 curl 을 쳐서 확인하던 것들입니다. 실제로 주소에 "%" 한
 * 글자만 넣어도 서버가 통째로 멈추던 것을 여기서 잡았습니다.
 *
 * 진짜 서버를 자식 프로세스로 띄웁니다 — server.mjs 는 불러오는 것만으로
 * 포트를 열고 배너를 찍으므로, 안에서 부르면 검사 쪽이 지저분해집니다.
 * 기록은 임시 폴더로 돌려 두어 건드리지 않습니다.
 *
 * 기기 확인은 환경변수로 켜지므로 서버를 두 벌 띄웁니다. 한 벌은 목록 없이
 * (지금까지의 모든 검사), 한 벌은 목록을 주고 그 검사만 합니다.
 */
import { spawn } from "node:child_process";
import { request as httpRequest } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runner } from "./scripts/tiny-test.mjs";

const { t, group, finish } = runner();

const HOST_NAME = "elec-test.example";
const PUBLIC_URL = `https://${HOST_NAME}`;
const dir = mkdtempSync(join(tmpdir(), "elec-srv-"));

/**
 * fetch 가 아니라 node:http 로 보냅니다.
 *
 * 이 검사의 핵심이 Host 인데 fetch 는 그것을 못 바꾸게 막습니다(금지된 헤더).
 * 그대로 두면 남의 이름을 댄 요청이 실은 제 이름으로 가서, 막혔는지 아닌지
 * 확인하지 못한 채 통과합니다.
 */
const send = (port, path, headers = {}) =>
    new Promise((resolve, reject) => {
        const req = httpRequest(
            { host: "127.0.0.1", port, path, method: "GET", headers },
            (res) => {
                let body = "";
                res.on("data", (c) => (body += c));
                res.on("end", () =>
                    resolve({
                        status: res.statusCode,
                        headers: res.headers,
                        body,
                    }),
                );
            },
        );
        req.on("error", reject);
        req.end();
    });

/** 서버 한 벌을 띄우고, 그 서버에 말을 거는 도구들을 돌려줍니다. */
async function start(port, extraEnv = {}) {
    const child = spawn(process.execPath, ["server.mjs"], {
        env: {
            ...process.env,
            PORT: String(port),
            HOST: "127.0.0.1",
            DATA_DIR: dir,
            PUBLIC_URL,
            ...extraEnv,
        },
        stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    let stdout = "";
    child.stderr.on("data", (c) => (stderr += c));
    child.stdout.on("data", (c) => (stdout += c));

    const get = (path, headers) => send(port, path, headers);
    /* 프록시를 지나온 것처럼 — 이 헤더가 있어야 리다이렉트를 건너뜁니다 */
    const viaHttps = (path, headers = {}) =>
        get(path, { "X-Forwarded-Proto": "https", ...headers });

    for (let i = 0; i < 60; i++) {
        try {
            if ((await get("/__ping")).status === 200) {
                return { child, port, get, viaHttps, out: () => stdout };
            }
        } catch {
            /* 아직 안 떴습니다 */
        }
        await new Promise((r) => setTimeout(r, 100));
    }
    console.error(`서버가 뜨지 않았습니다 (:${port}).\n` + stderr);
    process.exit(1);
}

const open = await start(4179);
const { get, viaHttps } = open;

/* ---------------------------------------------------------------- 이름 확인 */
group("아는 이름으로 온 요청만");
{
    const bad = await get("/", { Host: "evil.example" });
    t("모르는 이름은 421", bad.status, 421);
    t(
        "421 이 어디로 가야 하는지 알려 준다",
        bad.body.includes(PUBLIC_URL),
        true,
    );
    t("거절 화면은 담아 두지 않는다", bad.headers["cache-control"], "no-store");
    t(
        "IP 는 리바인딩에 쓸 수 없어 그대로 받는다",
        (await get("/")).status,
        302,
    );
    t(
        "정해 둔 이름은 받는다",
        (await viaHttps("/", { Host: HOST_NAME })).status,
        200,
    );
    t(
        "localhost 도 받는다",
        (await viaHttps("/", { Host: "localhost" })).status,
        200,
    );
}

/* ---------------------------------------------------------------- https 로 */
group("http 로 들어오면 https 로");
{
    const r = await get("/");
    t("평문이면 302", r.status, 302);
    t("돌려보낼 곳을 알려 준다", r.headers.location, `${PUBLIC_URL}/`);

    const withPath = await get("/app.css");
    t("경로도 함께 옮긴다", withPath.headers.location, `${PUBLIC_URL}/app.css`);

    t("프록시를 지나온 것은 그대로 준다", (await viaHttps("/")).status, 200);
    t(
        "데이터 API 는 돌려보내지 않는다 (healthcheck 가 두드립니다)",
        (await get("/__ping")).status,
        200,
    );
}

/* ---------------------------------------------------------------- 앱 파일 */
group("앱 파일 — 판과 잠금 헤더");
{
    const r = await viaHttps("/app.js");
    const etag = r.headers.etag;
    t("앱 파일을 내준다", r.status, 200);
    t("판을 함께 준다", !!etag, true);
    t(
        "같은 판이면 304 (내용을 다시 보내지 않는다)",
        (await viaHttps("/app.js", { "If-None-Match": etag })).status,
        304,
    );
    t(
        "판이 다르면 200 으로 새로 준다",
        (await viaHttps("/app.js", { "If-None-Match": '"stale"' })).status,
        200,
    );

    for (const h of [
        "content-security-policy",
        "x-content-type-options",
        "referrer-policy",
    ]) {
        t(`잠금 헤더 — ${h}`, !!r.headers[h], true);
    }
    t(
        "프레임 안에 못 들어간다",
        (r.headers["content-security-policy"] || "").includes(
            "frame-ancestors 'none'",
        ),
        true,
    );
}

/* ---------------------------------------------------------------- 못된 주소 */
group("못된 주소 — 서버는 살아남는다");
{
    t(
        "dist 밖을 노려도 앱 화면으로 (유출 없음)",
        (await viaHttps("/../server.mjs")).status,
        200,
    );
    t(
        "없는 경로는 앱이 처리한다 (SPA)",
        (await viaHttps("/2026-09/no-such-page")).status,
        200,
    );

    /* 여기서 던지면 서버가 통째로 멈춥니다 — 실제로 그랬습니다 */
    for (const path of ["/%", "/%zz", "/%E0%A4%A"]) {
        const r = await viaHttps(path);
        t(`깨진 인코딩 ${path} 도 응답한다`, r.status < 500, true);
    }
    t("그 뒤에도 서버가 살아 있다", (await get("/__ping")).status, 200);
}

/* ---------------------------------------------------------------- 배너 */
group("띄울 때 찍는 안내");
{
    const stdout = open.out();
    t("접속 주소를 알려 준다", stdout.includes(PUBLIC_URL), true);
    /* DATA_DIR 을 옮겨 두고도 늘 "data/" 라고 찍으면 배너가 거짓말이 됩니다 */
    t("기록이 실제로 어디 있는지 적는다", stdout.includes(dir), true);
    /* 잠겨 있는 줄 알았는데 아닌 상황이 제일 나쁩니다 */
    t(
        "가리지 않을 때는 그렇다고 적는다",
        stdout.includes("가리지 않습니다"),
        true,
    );
}

open.child.kill("SIGTERM");

/* ---------------------------------------------------------------- 기기 확인 */
const PHONE = "100.64.0.2";
const PHONE6 = "fd7a:115c:a1e0::2";
const PAD = "100.64.0.3";

const gated = await start(4180, { ALLOW_DEVICES: `${PHONE} ${PHONE6}` });

group("들여보내기로 한 기기만");
{
    const from = (ip) =>
        gated.viaHttps("/", { "X-Forwarded-For": ip, Host: HOST_NAME });

    /* 끊긴 연결은 응답이 아니라 오류로 옵니다. 서버가 죽어서 나는 오류와
       구분하려고, 검사 끝에 서버가 멀쩡한지 다시 확인합니다. */
    const closed = (ip) =>
        from(ip).then(
            () => false,
            () => true,
        );

    t("목록에 있는 기기는 받는다", (await from(PHONE)).status, 200);
    t("같은 기기의 IPv6 주소도 받는다", (await from(PHONE6)).status, 200);
    /* 주소를 대문자로 적어 두거나 받았을 때 엉뚱하게 막히지 않도록 */
    t(
        "IPv6 는 대소문자를 가리지 않는다",
        (await from(PHONE6.toUpperCase())).status,
        200,
    );

    /* 화면을 그려 주지 않고 연결을 끊습니다 — 막혔다는 사실조차 알려 주지
       않으려는 것이라, 여기서는 상태 코드가 아니라 "끊겼는가" 를 봅니다. */
    t("목록에 없는 기기는 연결이 끊긴다", await closed(PAD), true);

    /*
     * Tailscale 은 상대가 적어 보낸 값을 이어 붙이지 않고 덮어씁니다 —
     * 실제로 재 봤습니다. 그래도 앞에 프록시가 하나 더 끼는 구성으로 바뀔
     * 때를 대비해 맨 뒤(우리에게 가까운 쪽)를 읽습니다.
     */
    t(
        "여러 개가 오면 맨 뒤를 본다",
        (await from(`${PAD}, ${PHONE}`)).status,
        200,
    );
    t(
        "앞에 아는 주소를 적어 넣어도 소용없다",
        await closed(`${PHONE}, ${PAD}`),
        true,
    );

    /* 프록시를 거치지 않았다는 뜻 — ports 에 127.0.0.1 만 있으므로
       이 컴퓨터 안입니다. 도커의 healthcheck 가 여기로 들어옵니다. */
    /*
     * 막힌 기기의 앱이 저장을 시도하면 본문을 보내는 도중에 끊깁니다.
     * 끊긴 요청을 아무도 받아 주지 않으면 Node 는 프로세스를 끝냅니다 —
     * 24시간 도는 서버에서는 그것이 곧 앱이 멈추는 일입니다.
     */
    const midBody = await new Promise((resolve) => {
        const req = httpRequest(
            {
                host: "127.0.0.1",
                port: gated.port,
                path: "/elec-data.json",
                method: "PUT",
                headers: {
                    "X-Forwarded-For": PAD,
                    "X-Forwarded-Proto": "https",
                    Host: HOST_NAME,
                    "Content-Type": "application/json",
                },
            },
            () => resolve("답이 왔다"),
        );
        req.on("error", () => resolve("끊겼다"));
        req.write('{"version":1,"months":{},"pad":"' + "x".repeat(300000));
    });
    t("본문을 보내는 중에 끊어도 된다", midBody, "끊겼다");

    t(
        "헤더가 없으면 통과한다 (healthcheck)",
        (await gated.viaHttps("/", { Host: HOST_NAME })).status,
        200,
    );
    t(
        "healthcheck 가 실제로 통과한다",
        (await gated.get("/__ping")).status,
        200,
    );

    t(
        "켜져 있으면 배너에 몇 개인지 적는다",
        gated.out().includes("적어 둔 주소 2개만"),
        true,
    );

    /*
     * 브라우저는 화면 하나에 html·js·css 를 따로 부르고 실패하면 다시
     * 시도합니다. 아이패드에 열어 둔 탭 하나가 40초에 일곱 줄을 남겼습니다 —
     * 그대로 두면 정작 봐야 할 저장 기록이 묻힙니다.
     */
    await new Promise((r) => setTimeout(r, 150));
    const refusals = gated
        .out()
        .split("\n")
        .filter((l) => l.includes("들여보내지 않음"));
    t("같은 기기가 잇달아 두드려도 한 줄만 남는다", refusals.length, 1);
    t("어느 기기였는지는 적는다", refusals[0]?.includes(PAD), true);
}

gated.child.kill("SIGTERM");
rmSync(dir, { recursive: true, force: true });
finish();
