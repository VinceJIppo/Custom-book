/**
 * Daytime and Bedtime (BRAND.md section 5).
 * - Daytime by default; Bedtime from 7pm to 6am local time unless the reader chose one.
 * - The reader's choice is saved in localStorage "ss-theme".
 * - ?theme=bedtime or ?theme=daytime forces a theme for previews (not saved).
 * The script runs in <head> before first paint, so the page never flashes the wrong theme.
 */
export const THEME_KEY = "ss-theme";

export const THEME_SCRIPT = `(function(){try{var d=document.documentElement,t=null;try{var q=new URLSearchParams(location.search).get("theme");if(q==="bedtime"||q==="daytime")t=q}catch(e){}if(!t){try{t=localStorage.getItem("${THEME_KEY}")}catch(e){}}if(t!=="bedtime"&&t!=="daytime"){var h=new Date().getHours();t=h>=19||h<6?"bedtime":"daytime"}d.setAttribute("data-theme",t)}catch(e){}})();`;

/** The same choice the head script makes, for the browser after load. */
export function preferredTheme(): "bedtime" | "daytime" {
  try {
    const q = new URLSearchParams(location.search).get("theme");
    if (q === "bedtime" || q === "daytime") return q;
  } catch {}
  try {
    const t = localStorage.getItem(THEME_KEY);
    if (t === "bedtime" || t === "daytime") return t;
  } catch {}
  const h = new Date().getHours();
  return h >= 19 || h < 6 ? "bedtime" : "daytime";
}

/**
 * Heals a page that arrived without its stylesheet. Each deploy renames the stylesheet, so a page
 * loaded while a deploy switches over can ask for one that no longer exists and show up unstyled.
 * If the brand tokens are missing once the page has loaded, reload it, at most once every 30
 * seconds (so a real outage never loops). It clears its marker once styles are present again.
 */
export const STYLE_GUARD_SCRIPT = `(function(){var k="ss-style-retry";window.addEventListener("load",function(){try{if(getComputedStyle(document.documentElement).getPropertyValue("--paper").trim()){sessionStorage.removeItem(k);return}var last=Number(sessionStorage.getItem(k)||0);if(Date.now()-last>30000){sessionStorage.setItem(k,String(Date.now()));location.reload()}}catch(e){}})})();`;
