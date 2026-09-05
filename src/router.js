/**
 * 검침월이 주소가 됩니다 — /2026-09
 *
 * SPA 로 옮기면서 얻은 것 중 하나입니다. 특정 달을 북마크하거나
 * 뒤로가기로 되돌아갈 수 있고, 새로고침해도 보던 달이 유지됩니다.
 */
import { createRouter, createWebHashHistory } from "vue-router";

import { Period } from "./calc.js";
import MonthPage from "./views/MonthPage.vue";

/** 2026-09 형태만 받습니다. 아니면 이번 달로 돌려보냅니다. */
const VALID_KEY = /^\d{4}-(0[1-9]|1[0-2])$/;

export const router = createRouter({
    /*
     * 해시 방식을 씁니다. 정적 파일만으로도 돌아가야 하고
     * (단일 파일 사본을 file:// 로 열 수도 있습니다),
     * 서버가 모든 경로를 index.html 로 되돌릴 필요도 없어집니다.
     */
    history: createWebHashHistory(),
    routes: [
        {
            path: "/:monthKey",
            name: "month",
            component: MonthPage,
            props: true,
            beforeEnter(to) {
                if (!VALID_KEY.test(to.params.monthKey)) {
                    return {
                        name: "month",
                        params: { monthKey: Period.keyOf(new Date()) },
                    };
                }
                return true;
            },
        },
        {
            path: "/:pathMatch(.*)*",
            redirect: () => ({
                name: "month",
                params: { monthKey: Period.keyOf(new Date()) },
            }),
        },
    ],
});
