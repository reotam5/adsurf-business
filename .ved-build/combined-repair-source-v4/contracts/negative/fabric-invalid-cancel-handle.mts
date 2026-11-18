import type { DOMWindow } from 'jsdom';
declare const window:DOMWindow;
window.cancelAnimationFrame('invalid');
