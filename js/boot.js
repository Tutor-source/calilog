/* js/boot.js - starts CaliLog once the DOM is ready: CaliApp.boot() (see the header of js/app.js). Loaded last. */
(function () { 'use strict'; if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { window.CaliApp.boot(); }); else window.CaliApp.boot(); })();
