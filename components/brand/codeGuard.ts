import { CODE_ERRORS_KEY, CODE_RAN_KEY, CODE_RETRY_KEY } from "./codeKeys";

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
 * - Each report also carries what helps to find the cause (all optional for the server, and never more
 *   than its size limit allows):
 *   - errors: the first 3 JavaScript errors and failed promises, each as what it said (at most 120
 *     characters, with email addresses, quoted text and everything after a "?" in an address taken out) and where
 *     (the code file's name, line and column);
 *   - marks: short words for what the page looked like (components/brand/codeReport.ts lists them all):
 *     how far its code got, whether an error page had replaced it, whether Cloudflare had touched it,
 *     and "mixed" when the page's data asks for code files by an address the page never loaded them
 *     under. That last one is what kept most signed-in pages from starting in December 2026
 *     (deploymentIdFor in next.config.ts): no error, every file there, and nothing ever happens.
 *   When Next.js's own bare error page has replaced the page, a second report of kind "error" goes
 *   too, so /admin/health counts it as a page that couldn't load (our own app/global-error.tsx and
 *   app/error.tsx send their own).
 * - The retry marker is the reload's time and a random part ("1734170000000-k3j9x2ab"), and every
 *   report sends it as tab while it is set. It is set by the reload and cleared once the code runs,
 *   so a note that carries the same tab as a retry report means that reload didn't help, whoever
 *   else is on the same page with the same browser.
 * - Once the code runs, components/brand/CodeReady.tsx sets data-code="ready", which hides the note
 *   again, and clears the retry marker.
 * - A form pressed before the code runs is held: the browser would otherwise send it itself, which reloads
 *   the page, loses the press and puts what was typed into the page's address. Only forms that leave the
 *   sending to their code (no action and no method); once it runs, that code has already stopped the event.
 * The note is shown with CSS (html[data-code="stuck"] .ss-code-note), so React's markup is never touched.
 */

/** How long code files may keep downloading (on screen) before the note shows anyway. */
export const SLOW_CODE_MS = 90_000;

// Backslashes as they are, so a pattern reads here the way the browser gets it.
const js = String.raw;

export const CODE_GUARD_SCRIPT = [
  js`(function(){var d=document.documentElement,k="${CODE_RETRY_KEY}",t0=Date.now(),failed=[],errors=window["${CODE_ERRORS_KEY}"]=[],hidden=0,hiddenAt=document.hidden?t0:0,loadedOn=-1,reported=false;`,
  js`function ready(){return d.getAttribute("data-code")==="ready"}`,
  js`function ours(s){return /\/_next\/static\//.test(s||"")}`,
  js`function short(s){return String(s).replace(location.origin,"").split("?")[0].slice(0,80)}`,
  js`document.addEventListener("visibilitychange",function(){if(document.hidden){if(!hiddenAt)hiddenAt=Date.now()}else if(hiddenAt){hidden+=Date.now()-hiddenAt;hiddenAt=0}});`,
  js`function onScreen(){return Date.now()-t0-hidden-(hiddenAt?Date.now()-hiddenAt:0)}`,
  js`function arrived(s){try{return performance.getEntriesByName(s).length>0}catch(x){return true}}`,
  js`function pending(){var out=[],ss=document.querySelectorAll("script[src]");for(var i=0;i<ss.length;i++){var s=ss[i].src;if(ours(s)&&!ss[i].noModule&&failed.indexOf(s)<0&&!arrived(s))out.push(s)}return out}`,
  js`function build(){var ss=document.querySelectorAll("script[src]");for(var i=0;i<ss.length;i++){var m=/[?&]dpl=([A-Za-z0-9]{1,64})(?:&|$)/.exec(ss[i].src);if(m&&ours(ss[i].src))return m[1]}return ""}`,
  js`function tab(){try{var v=sessionStorage.getItem(k)||"";return /^[0-9A-Za-z-]{1,40}$/.test(v)?v:""}catch(x){return ""}}`,
  // What an error said, fit to send: no email addresses, nothing from the first double quote to the last (or to the end, when that one was never closed: it can be a page's words), no queries, plain characters.
  js`function tidy(s,n){return String(s).replace(/[^\s@"'()<>]+@[^\s@"'()<>]+/g,"[email]").replace(/^([^"]*)"(?:[^"]*"[^"]*")*[^"]*$/,"$1[text]").replace(/"[^]*"/,"[text]").replace(/\?[^\s'()]+/g,"").replace(/\\/g,"/").replace(/[^ -~]/g," ").slice(0,n)}`,
  // Where: one of our code files by its name alone, the page itself, or the start of someone else's address.
  js`function where(f,l,c){f=String(f||"").split(/[?#]/)[0];if(!f)return "";var n=f===location.origin+location.pathname?"page":f.indexOf(location.origin)===0?f.split("/").pop():f;return tidy(n,40)+(l?":"+l+(c?":"+c:""):"")}`,
  js`function caught(what,at){if(errors.length>=3)return;what=tidy(what,120);for(var i=0;i<errors.length;i++)if(errors[i].what===what)return;errors.push({what:what,at:at})}`,
  js`function marks(){var out=[],h=document.documentElement,q=function(s){return document.querySelector(s)},has=function(o){for(var x in o)if(x.indexOf("__react")===0)return true;return false},i;`,
  js`out.push("start:"+(!window.next?"none":document.body&&has(document.body)?"drawn":has(document)?"react":"next"));`,
  js`if(nextError())out.push("next-error");if(q("[data-testid=global-error]"))out.push("global-error");if(q("[data-testid^=error-]"))out.push("error-page");`,
  js`if(window["${CODE_RAN_KEY}"])out.push("ran-before");if(!h.getAttribute("data-theme"))out.push("no-theme");if(!h.lang)out.push("no-lang");`,
  js`if(q('.__cf_email__,a[href*="/cdn-cgi/l/email-protection"]'))out.push("cf:email");if(q('script[type$="-text/javascript"],script[src*="rocket-loader"]'))out.push("cf:rocket");`,
  js`var ss=document.querySelectorAll("script"),plain={},dpl={},text="",data=0,cf=[],r=[];try{r=performance.getEntriesByType("resource")}catch(x){}for(i=0;i<r.length;i++)if(r[i].name.indexOf(location.origin+"/cdn-cgi/")===0)cf.push(r[i].name);`,
  js`for(i=0;i<ss.length;i++){var s=ss[i].getAttribute("src");if(!s){var c=ss[i].textContent||"";if(c.indexOf("__next_f")>=0){data++;text+=c}}else if(s.indexOf("/cdn-cgi/")===0)cf.push(s);else if(ours(s)){if(s.indexOf("?")<0)plain[s]=1;else dpl[s.split("?")[0]]=1}}`,
  js`for(i=0;i<cf.length&&i<3;i++){var f="cf:script:"+short(cf[i]).split("/").pop().replace(/[^\w.-]/g,"").slice(0,40);if(out.indexOf(f)<0)out.push(f)}`,
  // The page's data asks for a file by its plain address, and the page loaded it only as "?dpl=...".
  js`var want=text.match(/\/_next\/static\/[^"\\?\s]+\.js(?=\\?")/g)||[],mixed=[];for(i=0;i<want.length;i++)if(dpl[want[i]]&&!plain[want[i]]&&mixed.indexOf(want[i])<0)mixed.push(want[i]);`,
  js`out.push("page-data:"+data);if(mixed.length)out.push("mixed:"+mixed.length+":"+mixed[0].split("/").pop().replace(/[^\w.~-]/g,"").slice(0,40));return out}`,
  // Next.js's own last-resort page ("This page couldn't load", with no brand and no way to report itself).
  js`function nextError(){return document.documentElement.id==="__next_error__"}`,
  js`function beacon(o){if(navigator.sendBeacon)navigator.sendBeacon("/api/client-report",new Blob([JSON.stringify(o)],{type:"application/json"}))}`,
  js`function send(kind,why){try{var nav=performance.getEntriesByType("navigation")[0],c=navigator.connection,m=[];try{m=marks()}catch(x){}`,
  js`beacon({kind:kind,why:why,path:location.pathname.slice(0,200),ms:Date.now()-t0,hiddenMs:hidden,readyState:document.readyState,pending:pending().slice(0,10).map(short),failed:failed.slice(0,10).map(short),nav:nav?nav.type:"",conn:c&&c.effectiveType?String(c.effectiveType):"",pageBuild:build(),tab:tab(),errors:errors.slice(0,3),marks:m,ua:navigator.userAgent.slice(0,250)});`,
  js`if(kind==="stuck"&&nextError())beacon({kind:"error",digest:"",path:location.pathname.slice(0,200),pageBuild:build()})}catch(x){}}`,
  js`function report(why){if(reported)return;reported=true;send("stuck",why)}`,
  js`function stuck(why){if(ready())return;d.setAttribute("data-code","stuck");var b=document.getElementById("ss-code-reload");if(b)b.onclick=function(){location.reload()};report(why)}`,
  js`function check(){if(ready())return;if(document.hidden){setTimeout(check,2000);return}if(pending().length){if(onScreen()<${SLOW_CODE_MS}){setTimeout(check,3000);return}return stuck("slow")}var on=onScreen();if(!((loadedOn>=0&&on-loadedOn>=8000)||on>=25000)){setTimeout(check,1000);return}stuck(failed.length?"failed":"not-running")}`,
  js`window.addEventListener("error",function(e){var t=e.target;if(!t||!t.tagName){caught(e.message||"Error",where(e.filename,e.lineno,e.colno));return}if(t.tagName!=="SCRIPT"||!ours(t.src)||ready())return;failed.push(t.src);try{var last=parseInt(sessionStorage.getItem(k)||"0",10)||0;if(Date.now()-last>30000){sessionStorage.setItem(k,Date.now()+"-"+Math.random().toString(36).slice(2,10));reported=true;send("retry","failed");location.reload();return}}catch(x){}stuck("failed")},true);`,
  js`window.addEventListener("unhandledrejection",function(e){try{var r=e.reason,m=/(https?:[^\s()]+?):(\d+):(\d+)/.exec((r&&r.stack)||"");caught("Promise: "+(r&&r.message?(r.name||"Error")+": "+r.message:r),m?where(m[1],m[2],m[3]):"")}catch(x){}});`,
  js`window.addEventListener("submit",function(e){var f=e.target;if(!e.defaultPrevented&&f&&f.getAttribute&&f.getAttribute("action")===null&&f.getAttribute("method")===null)e.preventDefault()});`,
  js`window.addEventListener("load",function(){loadedOn=onScreen();setTimeout(check,8000)});setTimeout(check,25000)})();`,
].join("");
