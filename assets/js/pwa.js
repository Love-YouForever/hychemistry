/**
 * 统一 PWA 启动：注册站点根目录的 Service Worker（sw.js）。
 * 各页面在 </body> 前引入本脚本即可；重复注册是幂等的。
 */
(function () {
    'use strict';
    if (!('serviceWorker' in navigator)) return;
    window.addEventListener('load', function () {
        navigator.serviceWorker.register('/sw.js').catch(function (err) {
            console.warn('[pwa] service worker 注册失败：', err);
        });
    });
})();
