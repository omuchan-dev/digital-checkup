/* 判定（judge/*.js）をページに結びつける ES module。
   app.js（通常の script）は DC.ready を待ってから DC.build / DC.wgTargets / DC.wgFind / DC.parseSearch を使う。
   ここには DOM も通信も無い（通信は app.js）。 */
import { build } from './judge/build.js';
import { readSoftware } from './judge/software.js';
import { targets, findCandidates, parseSearch } from './judge/wgsearch.js';

var DC = window.DC = window.DC || {};
DC.build = build;
DC.wgTargets = function (data, facts) { return targets(data.items, readSoftware(facts)); };
DC.wgFind = function (tg, cache) { return { results: findCandidates(tg, cache) }; };
DC.parseSearch = parseSearch;
if (DC._ready) DC._ready();
