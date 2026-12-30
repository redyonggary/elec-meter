#!/bin/bash
#
# 전기 사용량 계산기 — 더블클릭해서 여세요.
#
# 앱은 도커 컨테이너로 24시간 돌고 있습니다. 이 파일은 그것을 "시작"하는
# 것이 아니라, 꺼져 있으면 켜고 브라우저를 열어 주는 역할입니다.
#
# 직접 다루려면
#   docker compose up -d      켜기 (다시 부팅해도 자동으로 올라옵니다)
#   docker compose down       끄기
#   docker compose logs -f    저장 로그 보기
#
# 처음 한 번만 실행 권한이 필요합니다:  chmod +x start.command

set -u
cd "$(dirname "$0")" || exit 1

# 접속 주소. 맥에서도 폰에서도 이것 하나입니다 — 인증서가 도메인에만
# 발급되므로 127.0.0.1 로는 https 를 쓸 수 없습니다. 값은 .env 에 있습니다.
[ -f .env ] && . ./.env
URL="${PUBLIC_URL:-}"

# 컨테이너가 준비됐는지 확인할 때 쓰는 곳. 리다이렉트되지 않는 경로라야
# 합니다 — 앱 화면은 http 로 두드리면 302 를 돌려줍니다.
PROBE="http://127.0.0.1:4173/__ping"

die() {
    echo
    echo "오류: $1"
    echo
    read -r -p "엔터를 누르면 닫힙니다..." _
    exit 1
}

[ -n "$URL" ] ||
    die ".env 에 PUBLIC_URL 이 없습니다. .env.example 을 .env 로 복사해 채워 주세요."

command -v docker >/dev/null 2>&1 ||
    die "docker 를 찾을 수 없습니다. Docker Desktop 을 설치해 주세요."

docker info >/dev/null 2>&1 ||
    die "Docker Desktop 이 실행되고 있지 않습니다. 먼저 켜 주세요."

# TLS 는 Tailscale 이 맡습니다. 꺼져 있으면 앱이 https 로만 열리므로 닿을 길이
# 없습니다 — 도커가 멀쩡해도 그렇습니다.
command -v tailscale >/dev/null 2>&1 ||
    die "tailscale 을 찾을 수 없습니다. Tailscale 을 설치해 주세요."

tailscale status >/dev/null 2>&1 ||
    die "Tailscale 이 실행되고 있지 않습니다. 앱이 https 로만 열리므로 먼저 켜 주세요."

# 443 에서 받아 컨테이너로 넘기는 설정. 한 번 걸어 두면 재부팅해도 남지만,
# 없으면 https 주소가 열리지 않으므로 매번 확인합니다.
if ! tailscale serve status 2>/dev/null | grep -q "127.0.0.1:4173"; then
    echo "Tailscale 에 https 를 여는 중…"
    tailscale serve --bg --https=443 http://127.0.0.1:4173 >/dev/null 2>&1 ||
        die "tailscale serve 설정에 실패했습니다."
fi

# 이미 떠 있으면 그대로 두고, 아니면 띄웁니다. 소스가 바뀌었으면 다시 빌드합니다.
if [ -z "$(docker compose ps -q elec-meter 2>/dev/null)" ]; then
    echo "앱을 켜는 중…"
    docker compose up -d --build || die "컨테이너를 띄우지 못했습니다."
else
    echo "이미 실행 중입니다."
fi

# 응답할 때까지 잠깐 기다립니다 — 켠 직후에는 아직 준비 중일 수 있습니다.
for _ in $(seq 1 20); do
    curl -sf -m 1 -o /dev/null "$PROBE" && break
    sleep 0.5
done

open "$URL"
echo "  $URL"
