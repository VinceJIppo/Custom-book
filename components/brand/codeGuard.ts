/**
 * Heals a page whose code never started. Each deploy renames the page's code files, so a page loaded
 * while a deploy switches over (or kept open across one) can ask for files that no longer exist: it
 * shows, but its buttons wait for code that never comes (they stay greyed out, components/useReady.ts).
 *
 * - A code file that fails to load reloads the page, at most once every 30 seconds, so a real outage
 *   never loops (the same rule as STYLE_GUARD_SCRIPT for a missing stylesheet).
 * - If the code still hasn't started, <html> gets data-code="stuck", which shows the note in
 *   app/layout.tsx with a Reload button:
 *   - when every code file has arrived (or failed) and the code still isn't running 8 seconds after
 *     the page finished loading, or 25 seconds after it started;
 *   - while code files are still downloading on a slow connection, only after 90 seconds of the page
 *     being on screen (a big picture can hold a phone's connection for a while; that isn't broken).
 *   Time the page spends in the background (another app or tab) never counts, for any of these.
 *   Next's "nomodule" fallback script is never downloaded by today's browsers, so it never counts as missing.
 *   Whether a file has arrived is read from the browser's own record of downloads (Resource Timing),
 *   which also covers files that finished before this script ran (Next's own come first in <head>).
 * - Small reports go to /api/client-report (sent with sendBeacon, so they survive a reload): kind
 *   "stuck" when the note shows, and kind "retry" just before the automatic reload. Each says why, the
 *   page's path, timings, which code files were missing or failed, the browser, and pageBuild: the
 *   build the page's code files belong to (the ?dpl= value Next.js adds to its /_next/static script
 *   addresses, from deploymentId in next.config.ts; empty without one). The server saves them with
 *   its own build, so /admin/health can tell a deploy switchover (the builds differ) from a restart
 *   of the website or a slow connection. No names or content. A page that reloads itself sends only
 *   the retry report: another of its code files failing in the moment before it goes away can still
 *   flash the note, but that isn't reported as a note shown.
 * - The retry marker is the reload's time and a random part ("1734170000000-k3j9x2ab"), and every
 *   report sends it as tab while it is set. It is set by the reload and cleared once the code runs,
 *   so a note that carries the same tab as a retry report means that reload didn't help, whoever
 *   else is on the same page with the same browser.
 * - Once the code runs, components/brand/CodeReady.tsx sets data-code="ready", which hides the note
 *   again, and clears the retry marker.
 * The note is shown with CSS (html[data-code="stuck"] .ss-code-note), so React's markup is never touched.
 */
export const CODE_RETRY_KEY = "ss-code-retry";

/** How long code files may keep downloading (on screen) before the note shows anyway. */
export const SLOW_CODE_MS = 90_000;

export const CODE_GUARD_SCRIPT = `(function(){var d=document.documentElement,k="${CODE_RETRY_KEY}",t0=Date.now(),failed=[],hidden=0,hiddenAt=document.hidden?t0:0,loadedOn=-1,reported=false;function ready(){return d.getAttribute("data-code")==="ready"}function ours(s){return /\\/_next\\/static\\//.test(s||"")}function short(s){return String(s).replace(location.origin,"").split("?")[0].slice(0,120)}document.addEventListener("visibilitychange",function(){if(document.hidden){if(!hiddenAt)hiddenAt=Date.now()}else if(hiddenAt){hidden+=Date.now()-hiddenAt;hiddenAt=0}});function onScreen(){return Date.now()-t0-hidden-(hiddenAt?Date.now()-hiddenAt:0)}function arrived(s){try{return performance.getEntriesByName(s).length>0}catch(x){return true}}function pending(){var out=[],ss=document.querySelectorAll("script[src]");for(var i=0;i<ss.length;i++){var s=ss[i].src;if(ours(s)&&!ss[i].noModule&&failed.indexOf(s)<0&&!arrived(s))out.push(s)}return out}function build(){var ss=document.querySelectorAll("script[src]");for(var i=0;i<ss.length;i++){var m=/[?&]dpl=([A-Za-z0-9]{1,64})(?:&|$)/.exec(ss[i].src);if(m&&ours(ss[i].src))return m[1]}return ""}function tab(){try{var v=sessionStorage.getItem(k)||"";return /^[0-9A-Za-z-]{1,40}$/.test(v)?v:""}catch(x){return ""}}function send(kind,why){try{var nav=performance.getEntriesByType("navigation")[0],c=navigator.connection;var body=JSON.stringify({kind:kind,why:why,path:location.pathname.slice(0,200),ms:Date.now()-t0,hiddenMs:hidden,readyState:document.readyState,pending:pending().slice(0,10).map(short),failed:failed.slice(0,10).map(short),nav:nav?nav.type:"",conn:c&&c.effectiveType?String(c.effectiveType):"",pageBuild:build(),tab:tab(),ua:navigator.userAgent.slice(0,250)});if(navigator.sendBeacon)navigator.sendBeacon("/api/client-report",new Blob([body],{type:"application/json"}))}catch(x){}}function report(why){if(reported)return;reported=true;send("stuck",why)}function stuck(why){if(ready())return;d.setAttribute("data-code","stuck");var b=document.getElementById("ss-code-reload");if(b)b.onclick=function(){location.reload()};report(why)}function check(){if(ready())return;if(document.hidden){setTimeout(check,2000);return}if(pending().length){if(onScreen()<${SLOW_CODE_MS}){setTimeout(check,3000);return}return stuck("slow")}var on=onScreen();if(!((loadedOn>=0&&on-loadedOn>=8000)||on>=25000)){setTimeout(check,1000);return}stuck(failed.length?"failed":"not-running")}window.addEventListener("error",function(e){var t=e.target;if(!t||t.tagName!=="SCRIPT"||!ours(t.src)||ready())return;failed.push(t.src);try{var last=parseInt(sessionStorage.getItem(k)||"0",10)||0;if(Date.now()-last>30000){sessionStorage.setItem(k,Date.now()+"-"+Math.random().toString(36).slice(2,10));reported=true;send("retry","failed");location.reload();return}}catch(x){}stuck("failed")},true);window.addEventListener("load",function(){loadedOn=onScreen();setTimeout(check,8000)});setTimeout(check,25000)})();`;
