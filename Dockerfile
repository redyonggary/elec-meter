# 빌드와 실행을 나눕니다. 실행 이미지에는 소스도 빌드 도구도 넣지 않습니다.
FROM node:22-alpine AS build
WORKDIR /app

# 의존성만 먼저 넣어 캐시를 살립니다 — 소스만 고치면 npm ci 를 건너뜁니다.
COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build

# ────────────────────────────────────────────────
FROM node:22-alpine
WORKDIR /app

# 저장 로그와 backups/ 파일명이 UTC 로 찍히지 않도록.
# alpine 에는 시간대 정보가 없어서, TZ 만 넣으면 그대로 UTC 로 남습니다.
RUN apk add --no-cache tzdata
ENV TZ=Asia/Seoul

# 실행에 필요한 것만 옮깁니다. node_modules 는 없어도 됩니다 —
# 서버가 쓰는 것은 전부 Node 기본 모듈입니다.
COPY --from=build /app/dist ./dist
COPY server.mjs ./
COPY scripts/data-api.mjs ./scripts/

# 기록은 compose.yaml 이 호스트의 data/ 폴더를 여기 얹어 줍니다.
# 파일 하나만 마운트하면 원자적 저장(rename)이 EBUSY 로 막혀서 폴더째 얹습니다.
#
# VOLUME 은 일부러 선언하지 않습니다. 그러면 마운트를 깜빡하고 띄웠을 때
# 익명 볼륨이 조용히 생겨 기록이 그쪽에 쌓입니다 — 호스트의 data/ 를 열어 봐도
# 비어 있어서 어디로 갔는지 찾기 어렵습니다. 선언이 없으면 컨테이너 안에
# 남았다가 사라지므로, 마운트를 빠뜨린 것이 곧바로 드러납니다.
ENV DATA_DIR=/app/data

EXPOSE 4173
CMD ["node", "server.mjs"]
