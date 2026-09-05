/**
 * 앱 시작점.
 *
 * 저장소를 먼저 준비한 뒤 마운트합니다. 빈 화면이 잠깐 보였다가
 * 값이 채워지는 것보다, 준비된 상태로 한 번에 그리는 편이 깔끔합니다.
 * 저장소 준비가 실패해도 화면은 뜹니다 — 최소한 계산기로는 쓸 수 있게.
 */
import { createApp } from "vue";
import { createPinia } from "pinia";

import App from "./App.vue";
import { router } from "./router.js";
import { useMeterStore } from "./stores/meter.js";
import "./assets/app.css";

const app = createApp(App);
app.use(createPinia());
app.use(router);

/* 화면을 그리기 전에 데이터를 준비합니다 */
await useMeterStore().init();
await router.isReady();

app.mount("#app");
