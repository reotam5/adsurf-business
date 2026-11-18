import {VirtualConsole} from 'jsdom';
new VirtualConsole().forwardTo(globalThis.console);
