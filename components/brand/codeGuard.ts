/**
 * Heals a page whose code never started. Each deploy renames the page's code files, so a page loaded
 * while a deploy switches over (or kept open across one) can ask for files that no longer exist: it
 * shows, but its buttons wait for code that never comes (they stay greyed out, components/useReady.ts).
 *
 * - A code file that fails to load reloads the page, at most once every 30 seconds, so a real outage
 *   never loops (the same rule as STYLE_GUARD_SCRIPT for a missing stylesheet).
 * - If the code still hasn't started (it failed again, or it loaded but never ran), <html> gets
 *   data-code="stuck", which shows the note in app/layout.tsx with a Reload button: 8 seconds after
 *   the page finished loading, or 25 seconds after it started on a network so slow it never finishes.
 * - Once the code runs, components/brand/CodeReady.tsx sets data-code="ready", which hides the note
 *   again, and clears the retry marker.
 * The note is shown with CSS (html[data-code="stuck"] .ss-code-note), so React's markup is never touched.
 */
export const CODE_RETRY_KEY = "ss-code-retry";

export const CODE_GUARD_SCRIPT = `(function(){var d=document.documentElement,k="${CODE_RETRY_KEY}";function ready(){return d.getAttribute("data-code")==="ready"}function stuck(){if(ready())return;d.setAttribute("data-code","stuck");var b=document.getElementById("ss-code-reload");if(b)b.onclick=function(){location.reload()}}window.addEventListener("error",function(e){var t=e.target;if(!t||t.tagName!=="SCRIPT"||!/\\/_next\\/static\\//.test(t.src||"")||ready())return;try{var last=Number(sessionStorage.getItem(k)||0);if(Date.now()-last>30000){sessionStorage.setItem(k,String(Date.now()));location.reload();return}}catch(x){}stuck()},true);window.addEventListener("load",function(){setTimeout(stuck,8000)});setTimeout(stuck,25000)})();`;
