#!/bin/bash
#
# 전기 사용량 계산기 — 끄기. 더블클릭해서 씁니다.
#
# 평소에는 끌 일이 없습니다. 계량기가 집 밖에 있어 폰으로 넣는 길이 중요한데
# 끄면 그 길이 함께 막히고, restart 정책 때문에 맥을 다시 켜도 저절로
# 올라오지 않습니다. 뭔가 이상해서 껐다 켤 때 쓰는 것입니다.
#
# 그래서 start.command 와 달리 확인을 한 번 받습니다 — 나란히 놓인 두 파일
# 중에 잘못 누르는 일이 있기 때문입니다.
#
# 직접 다루려면
#   docker compose down       끄기 (npm run down 과 같습니다)
#   docker compose up -d      켜기
#
# 처음 한 번만 실행 권한이 필요합니다:  chmod +x stop.command

set -u
cd "$(dirname "$0")" || exit 1

# 더블클릭으로 열린 창은 스크립트가 끝나면 닫힙니다. 읽을 틈을 줍니다.
pause() {
    echo
    read -r -p "엔터를 누르면 닫힙니다..." _
}

die() {
    echo
    echo "오류: $1"
    pause
    exit 1
}

# 끌 것이 없는 것은 잘못이 아니라 그냥 그런 상태입니다 — 오류로 다루지 않습니다.
finish() {
    echo
    echo "$1"
    pause
    exit 0
}

# .env 가 없으면 docker compose 가 아무것도 못 읽어, 켜져 있어도 "꺼져 있다" 고
# 잘못 말하게 됩니다.
[ -f .env ] && . ./.env
[ -n "${PUBLIC_URL:-}" ] && [ -n "${ALLOW_DEVICES:-}" ] ||
    die ".env 가 없거나 비어 있습니다. .env.example 을 .env 로 복사해 채워 주세요. ALLOW_DEVICES 는 따옴표로 감싸야 합니다."

command -v docker >/dev/null 2>&1 ||
    die "docker 를 찾을 수 없습니다. Docker Desktop 을 설치해 주세요."

# 도커가 꺼져 있으면 앱도 이미 꺼진 것입니다. 확인하자고 도커를 켤 일은 아닙니다.
docker info >/dev/null 2>&1 ||
    finish "Docker Desktop 이 꺼져 있습니다. 앱도 함께 꺼져 있습니다."

# -a 를 주지 않으면 돌고 있는 것만 나옵니다 (멈춘 컨테이너는 세지 않습니다).
if [ -z "$(docker compose ps -q elec-meter 2>/dev/null)" ]; then
    finish "이미 꺼져 있습니다."
fi

echo "앱을 끄면 폰·아이패드에서도 접속할 수 없습니다."
echo "맥을 다시 켜도 저절로 올라오지 않습니다 — start.command 로 켜 주세요."
echo
read -r -p "끌까요? [y/N] " answer
case "$answer" in
    [yY] | [yY][eE][sS]) ;;
    *) finish "그대로 둡니다." ;;
esac

echo
echo "앱을 끄는 중…"
docker compose down || die "컨테이너를 멈추지 못했습니다."

echo
echo "껐습니다."
echo "  $PUBLIC_URL 은 이제 연결되지 않습니다."
echo "  다시 켜려면 start.command 를 더블클릭하세요."
pause
