// popups.js
// Copyright © 2026 avenged110.
// SPDX-License-Identifier: GPL-3.0-only
/*
 * WebStyle — popup blocking, isolated-world content script. Requires content/config.js.
 *
 * Closes newsletter, coupon and similar popups that open by themselves, and unfreezes pages left unscrollable by
 * a popup that's gone (including one hidden by another blocker). Three questions decide about each popup:
 *
 *   1. Did the visitor open it? A popup that follows a click on a button or link is left alone.
 *   2. Is there anything important in it? Sign-in, verification codes, CAPTCHAs, payment, cart, age, region and
 *      subscription prompts are left alone, whatever else they say. So are cookie notices that hold the page back;
 *      ones that are merely in the way are hidden, without answering them.
 *   3. Is it marketing? Judged by its wording, an email field, and known popup vendors. A popup that isn't
 *      clearly marketing is closed only if it's a small, simple dialog with a close button that showed up right
 *      after the page loaded, before the visitor did anything, or just as the mouse was leaving the window.
 *
 * When in doubt it does nothing. A popup is closed with its own close button where possible: the site then
 * unfreezes the page and remembers the choice by itself. Hiding the popup is the fallback.
 *
 * Popups are found by hit-testing a few points on screen, so the cost doesn't grow with the size of the page.
 * Only the top page looks for popups. Embedded frames only answer the top page's questions about a popup whose
 * contents come from another site (relayed by the service worker, so no page can ask or listen in).
 */
(() => {
  "use strict";

  if (window.__webstylePopups) return;
  window.__webstylePopups = true;

  const CONFIG = globalThis.WS_CONFIG;

  // -------------------------------------------------------------------------------------------
  // Wording
  // -------------------------------------------------------------------------------------------
  /** Marketing phrases, 3 points for the first and 1 for each further one. Text is lowercase with plain apostrophes. */
  const MARKETING = [
    /\bnewsletters?\b/,
    /\b(\d{1,2}|up to \d{1,2}) ?% (off|discount|savings)\b/,
    /[$£€] ?\d+(\.\d\d)? off\b/,
    /\boff (your|the|a) (first|next|entire|whole|1st)?\s*(order|purchase)\b/,
    /\b(coupon|promo code|discount code|voucher code|welcome (offer|gift|discount))\b/,
    /\bjoin (our|the|my) [\w' ]{0,30}?(list|club|community|family|insiders?|crew|squad|vip)\b/,
    /\bsubscribe (to|now|for|today|and|&)\b/,
    /\bsign(ing)? ?up (now |today )?(for|to|and|&) (our |the |my |get |receive |hear |be |save |start |unlock )?/,
    /\b(unlock|claim|reveal|get|grab) (my |your |an? |the )?(exclusive |special |free |mystery |secret |\d+ ?% )*(offers?|discounts?|savings|deals?|coupons?|gift|code)\b/,
    /\b(exclusive|special|limited[- ]time|insider|member) (offers?|deals?|access|discounts?|savings|perks|content|updates)\b/,
    /\bspin (to win|the wheel)\b/,
    /\b(be the first|first) to (know|hear|shop)\b/,
    /\b(stay|keep) (in the (know|loop)|up[- ]to[- ]date|updated|informed|connected|in touch)\b/,
    /\b(never|don'?t) miss (a|an|out|any|our|the)\b/,
    /\b(the )?latest (news|deals|offers|updates|stories|trends|arrivals|drops)\b/,
    /\b(in|to|into) your inbox\b/,
    /\b(before you go|wait!|leaving so soon|don'?t go( yet)?)(?=\W|$)/,
    /\b(enter|chance) to win\b|\bgiveaway\b|\bsweepstakes\b/,
    /\bfree shipping (on|when|for|with)\b/,
    /\bsave (up to |an extra )?([$£€] ?\d+|\d+ ?%)/,
    /\b(make|give) (a|your) ([\w-]+ )?(donation|gift)\b|\bdonate (now|today)\b|\bfundraiser\b/,
    /\bearly access\b/,
    /\b(join|sign up|subscribe|save) (&|and) (save|get|enjoy|receive)\b/,
    /\btext (alerts|messages? (offers|deals)|me)\b|\brecurring (automated )?(marketing|promotional)\b|\bmsg (&|and) data rates\b/,
    /\b(allow|enable|turn on|receive|get|send you) (push |browser |desktop |web |breaking news )*notifications\b/,
    /\b(get|download|try|open|use|install) (our|the) (free |mobile |new )?app\b|\bbetter (in|on) (our|the) app\b/,
    /\b(quick|short|brief|\d[- ]minute|\d[- ]question) survey\b|\btake (our|a|this) [\w ]{0,20}survey\b|\bhow likely are you to recommend\b/,
  ];

  /** Someone declining a pitch. One point, two when it's the guilt-trip kind. */
  const DECLINE = /\b(no,? ?thanks?|no thank you|not now|not today|maybe later|not interested|decline offer|remind me later)\b/;
  const GUILT = /\bno,? (thanks,? )?i('| a)?(ll|d|m| don'?t| prefer| hate| like| will| would)\b|\bi don'?t (want|like|need) (to )?(save|sav|discount|free|\d|money|deal|offer)/;

  /** Wording that means "leave this one alone", whatever else it says. */
  const IMPORTANT = [
    // Accounts and security
    /\b(sign|log)(ging)? ?in\b/,
    /\b(continue|sign up|join|connect) with (google|apple|facebook|microsoft|amazon|x|twitter|github|sso|email|phone|a passkey)\b/,
    /\b(create|open|register|activate|link|delete|close) (an? |your |my |a free |a new |this )?account\b|\balready (have an account|registered|a member)\b/,
    /\b(forgot|reset|new|current|change|enter) (your |my |a )?(password|passcode|pin)\b|\bpasskey\b/,
    /\b(verification|security|confirmation|one[- ]time|authentication|access) code\b|\btwo[- ]factor\b|\b2fa\b|\bverify (your|you'?re|that|it'?s)\b/,
    /\b(session|you'?(re|ve)?( have)?( been)?) (will |is |has |about to )*(expired?|expiring|time out|timed out|logged out|signed out|inactive)\b/,
    /\bare you (still there|a robot|human)\b|\bnot a robot\b|\bunsaved (changes|work)\b|\b(discard|save) (your )?(changes|draft)\b|\bcan'?t be undone\b/,
    // Age gates
    /\bare you (at least |over |of legal |above )?(\d\d|age|legal)\b|\bage (verification|check|gate|restricted)\b|\b(verify|confirm|enter) your (age|date of birth|birth ?da(y|te))\b/,
    /\bdate of birth\b|\blegal (drinking|smoking|purchase) age\b|\b(i am|i'?m|must be|you are|under|over) (at least |over |under )?(18|19|21)\b(?! ?%)/,
    /\b(shipping|delivery) address\b/,
    // Shopping and payment
    /\b(your|my|shopping|view|added to( your)?) (cart|bag|basket)\b|(?<!\bat )\bcheckout\b|\bsub-?total\b|\border (summary|total|number|status)\b|\badd to (cart|bag|basket)\b|\bcard number\b|\bbilling\b/,
    // Subscriptions to the site itself
    /\b(continue|keep|finish) reading\b|\bfree (articles?|stories)\b|\barticle limit\b|\bsubscribers? only\b|\balready an? subscriber\b|\b(unlimited|full|digital) (digital )?access\b/,
    /[$£€] ?\d+(\.\d\d)? ?(\/|per|a|every) ?(week|wk|month|mo|year|yr|\d)\b|\bcancel any ?time\b/,
    // Notices
    /\b(terms( of (service|use))?|privacy policy|policies) (have|has|are|is|was|were) (changed|updated|changing|being updated)\b|\bwe'?(ve| have) updated our (terms|privacy)\b/,
    /\b(product )?recall\b|\b(scheduled |under )?maintenance\b|\boutage\b|\bemergency\b|\bservice (alert|disruption|interruption)\b|\bbrowser (is )?(not supported|out ?dated|no longer)\b/,
  ];

  /** The same for cookies and privacy choices (not the fine print every signup form has), unless it's a harmless notice. */
  const COOKIES = [
    /\b(use|uses|using) (of )?([\w-]+ ){0,4}cookies\b|\b(accept|allow|reject|decline|manage|essential|necessary|optional) (all |only |non-essential )?cookies\b/,
    /^.{0,40}\bcookies?\b/,
    /\bcookie (settings|preferences|consent|notice|choices)\b|\b(privacy|consent|tracking) (choices|preferences|settings)\b|\bdo not sell\b|\bmanage (consent|preferences|options)\b/,
  ];
  /** Wording that leaves no doubt it's a cookie notice, rather than something about baking. */
  const COOKIE_NOTICE =
    /\b(we|site|website|page|store|shop|partners|service|app)\b.{0,80}\b(uses?|using|stores?|sets?|collects?|employs?|places?)\b.{0,80}\bcookies?\b|\bcookies?\b.{0,60}\b(help us|allow us|enable us|are (used|necessary|required)|to (ensure|improve|enhance|give|provide|personali[sz]e|analy[sz]e|offer|make))\b|\b(accept|allow|reject|decline|deny|manage|essential|necessary|optional|use of|usage of) (all |only |non-essential |our |the )?cookies\b|\bcookies?[- ](policy|settings|preferences|consent|notice|choices|statement|declaration|disclosure|disclaimer)\b/;

  /** The same for region, language and store prompts, but only without a contact form: signup forms have country pickers too. */
  const REGION = [
    /\b(choose|select|change|confirm|set|pick|update) (your |a |the )?(preferred )?(country|region|language|location|store|currency|delivery|zip|postal|size|city|state)\b/,
    /\b(shipping|ship|deliver(ing)?|delivery) to:?(?=\W|$)|\b(looks like|it seems|we (think|noticed|see)) you'?re? (are )?(in|visiting|from|browsing|located)\b|\bshop(ping)? in (the )?(u\.?s|u\.?k|united|eu\b|europe|canada|australia|your (country|region))/,
  ];

  /** Popup services, as they name themselves in ids, classes and addresses. */
  const VENDOR =
    /klaviyo|kl-private|attentive|attn\.tv|privy[-_.]|justuno|wisepops|wisp-|optinmonster|opmnstr|omapi|\bom-(campaign|holder|element)|optimonk|sumome|\bsumo-|listrak|ltk(popup|modal)|bounce(x|exchange)|\bbx-(campaign|creative|slab|step)|wunderkind|postscript\.io|ps-popup|omnisend|soundest|sleeknote|hellobar|digioh|lightboxcdn|poptin|getsitecontrol|mailmunch|convertflow|\bcf-overlay|popupsmart|popupally|mailchimp|mc-?modal|mc-banner|dojoxmodal|mailerlite|ml-popup|convertbox|unbounce|ub-emb|icegram|hustle-(popup|slidein)|bloom_popup|onesignal|pushowl|webpush|pushengage|ouibounce|smartbanner|yotpo-(sms|popup)|recart|\btada-|spin-?wheel|wheelio|foresee|qsi(intercept|popover|sitein)|medallia|kampyle|usabilla/i;
  const POPUP_NAME =
    /newsletter|news-?letter|(e-?mail|sms)[-_]?(signup|sign-up|capture|popup|pop-up|modal|optin|opt-in|subscribe)|exit-?intent|(promo|coupon|discount|offer|subscribe|subscription|marketing|welcome)[-_]?(popup|pop-up|modal|overlay|dialog|lightbox)|(popup|modal|overlay|lightbox)[-_]?(promo|coupon|discount|offer|subscribe|newsletter|signup|marketing|email)/i;
  /** Services whose dialogs are never touched: consent managers, sign-in, payment, age checks and support chat. */
  const PROTECTED_NAME =
    /onetrust|optanon|cookiebot|cybotcookie|didomi|usercentrics|truste[-_]|trustarc|qc-cmp|quantcast|sp_message|sourcepoint|iubenda|\bosano|cookieyes|\bcky-|termly|\bketch-|(cookie|consent|gdpr|ccpa)[-_]?(banner|notice|law|bar|manager|modal|popup|dialog|overlay)|perimeterx|px-block|datadome|accounts\.google\.com|appleid|firebaseui|auth0|okta|shop-?pay|js\.stripe|braintree|paypal|adyen|klarna|age-?(gate|verif|check)|agegate|intercom|zendesk|drift-|livechat|web-?messenger/i;

  /** Signup forms often carry one of these too, so it only protects a popup that isn't plainly marketing. */
  const CAPTCHA_NAME = /captcha|turnstile|challenges\.cloudflare|arkose|funcaptcha/i;

  /** (Not a bare "Decline" or "Cancel": those can answer a question, such as an invitation.) */
  const CLOSE_LABEL =
    /^(x|×|✕|✖|✗|✘|⨯|╳|close|dismiss|no,? ?thanks?( you)?\b.{0,60}|no thank you\b.{0,60}|not now|not today|not interested|maybe later|later|remind me later|skip|no,? (thanks,? )?i\b.{0,70}|i'?ll pass.{0,30}|i don'?t want.{0,50}|decline offer|(close|dismiss|hide) (this )?(the )?(dialog|modal|pop-?up|window|form|message|banner|overlay|offer|newsletter|button|ad|icon)\b.{0,30}|continue (shopping|browsing|to (the |our )?(site|website|store|shop))\b.{0,20})[\s.!→>×x]*$/i;
  const CLOSE_EXACT = /^(x|×|✕|✖|✗|✘|⨯|╳|close|dismiss)$|^(close|dismiss) (this )?(the )?(dialog|modal|pop-?up|window|form|message)$/i;
  const CLOSE_NAME = /(^|[\s_-])(close|dismiss|closer)([\s_-]|$)|close-?_?(btn|button|icon|modal|popup|x|link)|(btn|button|icon|modal|popup|dialog|lightbox|overlay)-?_?close|(Close|Dismiss)(Button|Btn|Icon)|(modal|popup|dialog|button|btn)(Close|Dismiss)/;
  const CLOSE_CANDIDATES =
    'button,[role="button"],a,input[type="button"],input[type="image"],[aria-label],[title],[data-dismiss],[data-bs-dismiss],[class*="close" i],[id*="close" i],[class*="dismiss" i]';

  const CONTROLS =
    'a[href],button,[role="button"],[role="link"],[role="menuitem"],[role="tab"],[role="option"],input,select,textarea,label,summary,[onclick],[aria-haspopup],[aria-controls],[data-toggle],[data-bs-toggle],[contenteditable=""],[contenteditable="true"]';
  /** Pressing one of these may open a dialog only after a trip to the server. */
  const SLOW_OPENERS = /subscri|sign ?(up|in)|log ?in|newsletter|offer|coupon|discount|deal|promo|reward|join|account|regist|survey|feedback|app\b|notif|\d ?%/i;

  /** Answering a cookie notice and the like: doesn't ask for a popup either. */
  const CONSENTS = /^(yes,? )?(i )?(accept|agree|allow|reject|decline|deny|refuse|ok(ay)?|got it|understood)\b/i;

  const clip = (s, n) => (s.length > n ? s.slice(0, n) : s);
  const tidy = (s) => String(s || "").replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, " ").trim();

  // -------------------------------------------------------------------------------------------
  // Reading what's in a popup
  // -------------------------------------------------------------------------------------------
  const HOSTS = new Set([
    "article", "aside", "blockquote", "body", "div", "footer", "h1", "h2", "h3", "h4", "h5", "h6",
    "header", "main", "nav", "p", "section", "span",
  ]);
  const SKIP = new Set(["script", "style", "noscript", "template", "link", "meta", "head"]);
  const MAX_NODES = 1500;
  const MAX_TEXT = 6000;

  function shadowOf(el) {
    if (!HOSTS.has(el.localName) && !el.localName.includes("-")) return null;
    try {
      return chrome.dom.openOrClosedShadowRoot(el);
    } catch (e) {
      return el.shadowRoot || null;
    }
  }

  const shown = (el) => {
    try {
      return el.checkVisibility({ visibilityProperty: true });
    } catch (e) {
      return true;
    }
  };

  const nameOf = (el) =>
    `${el.id || ""} ${el.getAttribute("class") || ""} ${el.getAttribute("data-testid") || ""} ${el.getAttribute("name") || ""}`;

  function labelOf(el) {
    return tidy(el.getAttribute("aria-label") || (el.localName === "input" ? el.value || el.alt : clip(el.textContent || "", 200)) || el.getAttribute("title"));
  }

  /** Everything the decision needs to know about the visible contents of `root`, shadow roots and same-site frames included. */
  function read(root) {
    const facts = {
      text: "", names: "", email: 0, phone: 0, fields: 0, choices: 0, secret: false, links: 0, buttons: 0,
      nodes: 0, media: 0, frames: [], closers: [], editable: false,
    };
    const parts = [];
    let length = 0;
    const say = (s) => {
      if (s && length < MAX_TEXT) {
        parts.push(s);
        length += s.length + 1;
      }
    };
    const visit = (node, closable) => {
      if (facts.nodes > MAX_NODES) return;
      if (node.nodeType === 3) return say(node.nodeValue.trim());
      if (node.nodeType === 1) {
        const el = node;
        const tag = el.localName;
        if (SKIP.has(tag)) return;
        // An invisible box can still have visible children; display: contents has no box of its own.
        let quiet = false;
        if (el !== root && !shown(el)) {
          const { display } = getComputedStyle(el);
          if (display === "none" || !el.childElementCount) return;
          quiet = display !== "contents";
        }
        facts.nodes++;
        if (facts.names.length < 5000) facts.names += " " + clip(nameOf(el), 200);
        say(el.getAttribute("aria-label"));
        if (tag === "input" || tag === "textarea" || tag === "select") readField(el, facts, say);
        else if (tag === "img") say(el.alt);
        else if (tag === "a" && el.hasAttribute("href")) facts.links++;
        else if (tag === "button" || el.getAttribute("role") === "button") facts.buttons++;
        if (el.isContentEditable) facts.editable = true;
        if (tag === "video" || tag === "audio" || tag === "canvas") facts.media++;
        if (closable) {
          const score = el.matches(CLOSE_CANDIDATES) ? closeScore(el) : plainCloseScore(el);
          if (score) facts.closers.push({ el, score, order: facts.closers.length });
        }
        if (tag === "iframe") {
          facts.names += " " + clip(el.src || "", 200) + " " + (el.title || "");
          let doc = null;
          try {
            doc = el.contentDocument;
          } catch (e) {}
          if (doc && doc.body) {
            for (const c of doc.body.childNodes) visit(c, closable);
          } else {
            facts.frames.push(el);
          }
          return;
        }
        const shadow = shadowOf(el);
        if (shadow) for (const c of shadow.childNodes) visit(c, closable);
        if (quiet) {
          for (const c of el.children) visit(c, closable);
          return;
        }
      }
      for (const c of node.childNodes) visit(c, closable);
    };
    visit(root, true);
    facts.text = tidy(parts.join(" ")).toLowerCase();
    return facts;
  }

  function readField(el, facts, say) {
    const type = el.localName === "input" ? (el.type || "text").toLowerCase() : el.localName;
    if (type === "hidden") return;
    if (type === "button" || type === "submit" || type === "image") {
      facts.buttons++;
      return say(el.value || el.alt);
    }
    const auto = (el.getAttribute("autocomplete") || "").toLowerCase();
    const hint = `${nameOf(el)} ${el.placeholder || ""} ${el.getAttribute("aria-label") || ""}`.toLowerCase();
    say(el.placeholder);
    if (type === "password" || /one-time-code|password|\bcc-/.test(auto) || el.maxLength === 1 || /\b(otp|cvv|cvc)\b/.test(hint)) facts.secret = true;
    if (type === "select" || type === "radio" || type === "checkbox") facts.choices++;
    else if (type === "email" || /\be-?mail/.test(hint)) facts.email++;
    else if (type === "tel" || /\b(phone|mobile)\b/.test(hint)) facts.phone++;
    else facts.fields++;
  }

  /** How sure we are that pressing `el` closes the popup (0: not a close button). */
  function closeScore(el) {
    if (el.disabled || el.getAttribute("aria-disabled") === "true") return 0;
    if (el.localName === "a") {
      const href = el.getAttribute("href");
      if (href && !/^\s*(#|javascript:)/i.test(href)) return 0; // goes somewhere
    }
    const label = labelOf(el);
    const clickable = el.matches('button,[role="button"],a,input,[data-dismiss],[data-bs-dismiss]');
    if (label) {
      if (label.length > 90 || !CLOSE_LABEL.test(label)) return 0;
      return CLOSE_EXACT.test(label) ? (clickable ? 10 : 8) : clickable ? 7 : 3;
    }
    if (!CLOSE_NAME.test(nameOf(el)) && !el.matches("[data-dismiss],[data-bs-dismiss]")) return 0;
    // Named only by its class or id: never one that would submit a form, nor a page-sized "click outside" area.
    if (el.localName === "button" && el.form && el.type === "submit") return 0;
    const r = el.getBoundingClientRect();
    if (r.width * r.height > 40000) return 0;
    return clickable ? 6 : 4;
  }

  /** The same for plain text that acts as a button ("No thanks", "×"). */
  function plainCloseScore(el) {
    if (el.childElementCount || el.textContent.length > 70) return 0;
    const text = tidy(el.textContent);
    return CLOSE_EXACT.test(text) || (DECLINE.test(text.toLowerCase()) && CLOSE_LABEL.test(text)) ? 5 : 0;
  }

  function bestCloser(facts) {
    return facts.closers.sort((a, b) => b.score - a.score || a.order - b.order)[0] || null;
  }

  function press(el) {
    if (typeof el.click === "function") return el.click();
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, composed: true }));
  }

  // -------------------------------------------------------------------------------------------
  // Judging it
  // -------------------------------------------------------------------------------------------
  function score(facts) {
    const { text, names } = facts;
    const hits = MARKETING.reduce((n, re) => n + re.test(text), 0);
    let points = hits ? 3 + Math.min(2, hits - 1) : 0;
    if (facts.email) points += 2;
    if (facts.phone) points += 1;
    if (GUILT.test(text)) points += 2;
    else if (DECLINE.test(text)) points += 1;
    if (POPUP_NAME.test(names)) points += 2;
    if (VENDOR.test(names)) points += 4;
    return points;
  }

  function important(facts) {
    if (CAPTCHA_NAME.test(facts.names) && score(facts) < 5) return true;
    if (!facts.email && !facts.phone && REGION.some((re) => re.test(facts.text))) return true;
    return facts.secret || PROTECTED_NAME.test(facts.names) || [...IMPORTANT, ...COOKIES].some((re) => re.test(facts.text));
  }

  /** A cookie notice and nothing else: no form, nothing important besides, no signup pitch. */
  function onlyCookies(f) {
    if (!COOKIE_NOTICE.test(f.text) || f.text.length > 1800 || f.nodes > 400 || f.links > 12) return false;
    if (f.secret || f.email || f.phone || f.fields || f.media || f.editable) return false;
    return !IMPORTANT.some((re) => re.test(f.text));
  }

  /** Reason enough to leave a popup alone that isn't clearly marketing. */
  const PRIVACY = /\bcookies?\b|\bconsent\b|\bpersonal (data|information)\b/;

  const summarize = (facts) => ({
    points: score(facts),
    important: important(facts),
    cookies: onlyCookies(facts),
    closable: facts.closers.length > 0,
    length: facts.text.length,
    simple: isSimple(facts) && !PRIVACY.test(facts.text),
    modest: isModest(facts) && !PRIVACY.test(facts.text),
  });

  /** A small notice: little text, few controls, nothing to fill in but perhaps an email address. */
  const isSimple = (f) =>
    f.text.length <= 600 && f.nodes <= 150 && f.links + f.buttons <= 6 && !f.fields && !f.choices && !f.media && !f.editable && f.email + f.phone <= 1;
  /** A pitch with a few things to click, but still nothing to fill in. */
  const isModest = (f) =>
    f.text.length <= 1500 && f.nodes <= 300 && f.links + f.buttons <= 16 && !f.fields && !f.choices && !f.media && !f.editable && f.email + f.phone <= 1;

  // ===========================================================================================
  // Embedded frames: answer the top page, and that's all
  // ===========================================================================================
  if (!CONFIG.isTop) {
    if (window.parent !== window.top) return;
    /** This frame's position among the top page's frames (readable across sites). */
    const myIndex = () => {
      for (let i = 0; i < window.parent.length; i++) if (window.parent[i] === window) return i;
      return -1;
    };
    try {
      chrome.runtime.onMessage.addListener((msg, sender, reply) => {
        if (!msg || msg.type !== "popup-frame" || msg.index !== myIndex() || !document.body) return;
        const facts = read(document.body);
        if (msg.op === "close") {
          const closer = bestCloser(facts);
          if (closer) press(closer.el);
          reply({ pressed: !!closer });
        } else {
          reply(summarize(facts));
        }
      });
    } catch (e) {}
    return;
  }

  // ===========================================================================================
  // The top page
  // ===========================================================================================
  const FIRST_30S_GAP = 150; // ms between looks while the page is new…
  const LATER_GAP = 500; // …and after that
  const EARLY_MS = 15000; // "right after the page loaded"
  const INTERRUPTS_AFTER_MS = 4000; // by now the page itself has settled, so a dialog is an interruption
  const OPENED_BY_CLICK_MS = 1500; // a popup this soon after a click on a control was asked for
  const OPENED_SLOWLY_MS = 5000; // …or this soon after a click on "Sign in", "Subscribe", and so on
  const CLOSE_CHECKS_MS = [350, 900]; // when to see whether pressing the close button worked
  const MARKETING_POINTS = 4;

  let active = false;
  let started = 0; // when the document was ready and on screen
  let everActed = false; // the visitor has clicked or typed something
  let lastPress = { time: -1e9, slow: false, target: null };
  let lastClosedAt = -1e9;
  let lastSettledAt = -1e9; // when a site last finished closing a popup itself

  const now = () => performance.now();

  const typable = (el) => el instanceof Element && (el.isContentEditable || el.matches("input,textarea,select"));

  function onPress(e) {
    if (!e.isTrusted) return;
    if (e.type === "keydown" && !(e.key === "Enter" || (e.key || "").length === 1)) return;
    if (e.type === "keydown" && (e.metaKey || e.ctrlKey)) return;
    everActed = true;
    // Typing doesn't open popups; Enter does, and Space on a button.
    if (e.type === "keydown" && e.key !== "Enter" && !(e.key === " " && !typable(e.target))) return;
    const target = (e.composedPath && e.composedPath()[0]) || e.target;
    let control = null;
    for (const n of e.composedPath ? e.composedPath() : [e.target]) {
      if (n instanceof Element && n.matches(CONTROLS)) {
        control = n;
        break;
      }
    }
    let pointer = false;
    if (!control && e.type !== "keydown" && target instanceof Element) {
      try {
        pointer = getComputedStyle(target).cursor === "pointer";
      } catch (err) {}
    }
    if (!control && !pointer) {
      // A click on plain page content doesn't ask for anything, but one inside a popup means it's in use.
      lastPress = { ...lastPress, target };
      return;
    }
    const label = control ? clip(labelOf(control), 80) + " " + clip(nameOf(control), 80) : clip(target.textContent || "", 80);
    const slow = SLOW_OPENERS.test(label);
    if (control && !slow && asksForNothing(control)) lastPress = { ...lastPress, target };
    else lastPress = { time: now(), slow, target, label };
  }

  /** Dismissing something, giving consent, or going to another page: a popup that follows wasn't asked for. */
  function asksForNothing(control) {
    const label = labelOf(control);
    if (label ? CLOSE_LABEL.test(label) || CONSENTS.test(label) : CLOSE_NAME.test(nameOf(control))) return true;
    return control.localName === "a" && !!control.pathname && (control.origin !== location.origin || control.pathname !== location.pathname);
  }
  for (const type of ["pointerdown", "click", "keydown"]) window.addEventListener(type, onPress, { capture: true, passive: true });

  let lastLeft = -1e9; // when the mouse last left through the top of the window
  document.addEventListener("mouseout", (e) => {
    if (e.relatedTarget || e.clientY > 0) return;
    lastLeft = now();
    look(100);
  }, { capture: true, passive: true });

  /** "Wait, don't go!": it appeared just as the visitor was heading for the tabs or the address bar. */
  const onLeaving = (time) => time >= lastLeft && time - lastLeft < 2500;

  /** Whether the visitor has just pressed something like "Cookie settings". */
  const askedForCookies = (time) => time - lastPress.time < OPENED_SLOWLY_MS && /cookie|privacy|consent|do not sell/i.test(lastPress.label || "");

  /** Whether something that appeared at `time` was opened by the visitor. */
  function askedFor(time) {
    const age = time - lastPress.time;
    return age < (lastPress.slow ? OPENED_SLOWLY_MS : OPENED_BY_CLICK_MS);
  }

  // -------------------------------------------------------------------------------------------
  // Finding layers: whatever is laid over the page right now
  // -------------------------------------------------------------------------------------------
  const DIALOG = 'dialog[open],[role="dialog"],[role="alertdialog"],[aria-modal="true"]';
  const GRID = [
    [0.5, 0.5], [0.25, 0.3], [0.75, 0.3], [0.25, 0.7], [0.75, 0.7], [0.5, 0.15], [0.5, 0.88],
    [0.06, 0.9], [0.94, 0.9], [0.06, 0.12], [0.94, 0.12], [0.5, 0.975], [0.5, 0.025],
  ];

  const layers = new Map(); // element → what we know about it, for as long as it stays on screen
  const furniture = new WeakMap(); // fixed parts of the page itself (headers, sidebars) → share of the window
  const closed = new Map(); // element we've dealt with → { undo }
  const pressedBefore = new Map(); // description → times its close button was pressed

  function parentOf(n) {
    const p = n.parentNode;
    if (!p) return null;
    return p.nodeType === 11 ? p.host || null : p.nodeType === 1 ? p : null;
  }

  function topLayer(el) {
    try {
      return el.matches(":modal,:popover-open");
    } catch (e) {
      return false;
    }
  }

  /**
   * The overlay elements `node` sits in, outermost first. An overlay with no size of its own is only a holder (many
   * popup services use one): what counts is the first thing inside it that does have a size.
   */
  function overlaysAround(node, cache) {
    const out = [];
    let held = false;
    const trail = [];
    let known = null;
    for (let n = node; n && n !== document.body && n !== document.documentElement; n = parentOf(n)) {
      if (cache.has(n)) {
        known = cache.get(n);
        held = known.held;
        break;
      }
      trail.push(n);
    }
    if (known) out.push(...known.out);
    for (let i = trail.length - 1; i >= 0; i--) {
      const n = trail[i];
      const cs = getComputedStyle(n);
      let over = cs.position === "fixed" || topLayer(n);
      if (!over && cs.position === "absolute") {
        const z = +cs.zIndex || 0;
        over = z >= 1000 || (z >= 10 && (n.matches(DIALOG) || covers(n)));
      }
      if ((over && !(+cs.zIndex < 0)) || held) {
        const r = n.getBoundingClientRect();
        held = r.width < 10 || r.height < 10;
        if (!held) out.push(n);
      }
      cache.set(n, { out: out.slice(), held });
    }
    return out;
  }

  const area = (r) => Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
  /** Share of the window an element's box takes up. */
  const share = (el) => area(el.getBoundingClientRect()) / (innerWidth * innerHeight || 1);
  const covers = (el) => share(el) >= 0.9;

  /** What's really at a point when it falls on a shadow host: the innermost element, closed shadow roots included. */
  function inside(node, x, y) {
    for (let i = 0; i < 8; i++) {
      const root = shadowOf(node);
      if (!root) break;
      const inner = root.elementsFromPoint(x, y).find((n) => n.getRootNode() === root);
      if (!inner) break;
      node = inner;
    }
    return node;
  }

  let dialogs = null; // everything that called itself a dialog the last time the page changed
  let pageChanged = true;
  const beneath = new Map(); // point → what was under the topmost element there, while the page hasn't changed

  /** What's over the page at a few points on screen, plus anything that calls itself a dialog. */
  function findLayers() {
    const cache = new Map();
    const found = new Map(); // element → its overlays, outermost first
    const add = (node) => {
      const chain = overlaysAround(node, cache);
      for (const el of chain) if (!found.has(el)) found.set(el, chain);
      return chain.length > 0;
    };
    const isPage = (n) => !n || n === document.body || n === document.documentElement;
    for (const spot of GRID) {
      const [x, y] = [innerWidth * spot[0], innerHeight * spot[1]];
      // Nearly always, the topmost element is part of the page itself, and that's that. Listing everything at a
      // point is a lot slower.
      const top = document.elementFromPoint(x, y);
      if (isPage(top) || !add(inside(top, x, y))) continue;
      let below = beneath.get(spot);
      if (pageChanged || !below || below.top !== top) {
        beneath.set(spot, (below = { top, stack: document.elementsFromPoint(x, y).slice(1, 14) }));
      }
      for (const n of below.stack) if (isPage(n) || !add(inside(n, x, y))) break; // reached the page itself
    }
    if (pageChanged || !dialogs) dialogs = [...document.querySelectorAll(DIALOG)];
    pageChanged = false;
    for (const el of dialogs) {
      if (!found.has(el) && shown(el) && share(el) > 0.02) {
        if (!add(el)) found.set(el, [el]);
        else if (!found.has(el)) found.set(el, [...overlaysAround(el, cache), el]);
      }
    }
    for (const el of closed.keys()) found.delete(el);
    return found;
  }

  /** Whether `el` is a fixed part of the page. One that grows (a header opening a full-screen menu) stops being one. */
  function isFurniture(el) {
    if (!furniture.has(el)) return false;
    if (share(el) < furniture.get(el) + 0.2) return true;
    furniture.delete(el);
    return false;
  }

  function transparent(el) {
    for (let n = el, i = 0; n && i < 4; n = parentOf(n), i++) if (+getComputedStyle(n).opacity < 0.05) return true;
    return false;
  }

  // -------------------------------------------------------------------------------------------
  // Deciding
  // -------------------------------------------------------------------------------------------
  const remote = new WeakMap(); // embedded frame → { summary, tries, at }

  /** Asks an embedded frame from another site what it contains; the answer triggers another look. */
  function askFrame(frame) {
    const known = remote.get(frame) || { summary: null, tries: 0, at: -1e9 };
    remote.set(frame, known);
    if ((known.summary && known.summary.length > 20) || known.tries >= 8 || now() - known.at < 400) return known.summary;
    known.tries++;
    known.at = now();
    askIndex(frame, "describe").then((summary) => {
      if (summary) known.summary = summary;
      look(known.summary && known.summary.length > 20 ? 0 : 450);
    });
    return known.summary;
  }

  async function askIndex(frame, op) {
    let index = -1;
    for (let i = 0; i < window.length; i++) if (window[i] === frame.contentWindow) index = i;
    if (index < 0) return null;
    try {
      return await chrome.runtime.sendMessage({ type: "popup-frame", op, index });
    } catch (e) {
      return null;
    }
  }

  /**
   * A cookie notice that's merely in the way: the page scrolls and can be used around it. One that covers the
   * middle or most of the page, dims it or locks it wants an answer first, so it's left alone.
   */
  function harmlessCookies(el, info, freeze) {
    if (freeze || askedForCookies(info.since) || el === document.body) return false;
    const box = el.getBoundingClientRect();
    if (box.width < 160 || box.height < 24) return false;
    const frames = el.localName === "iframe" ? [el] : [...el.querySelectorAll("iframe")];
    // (Cheap checks first: every fixed part of a page passes through here once.)
    if (!frames.length && !shadowOf(el) && !/cookie/i.test(el.textContent)) {
      if (![...el.querySelectorAll("*")].some(shadowOf)) return false;
    }
    let taken = 0;
    for (const [fx, fy] of GRID) {
      if (!contains(el, document.elementFromPoint(innerWidth * fx, innerHeight * fy))) continue;
      if (fx === 0.5 && fy === 0.5) return false;
      taken++;
    }
    if (taken > 6) return false;
    // Behind a dimmed cover of its own? (A see-through holder doesn't catch the pointer.)
    const middle = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
    for (let n = middle; n && n !== document.body; n = parentOf(n)) if (layers.has(n) && covers(n)) return false;
    const facts = read(el);
    info.facts = facts;
    if (onlyCookies(facts)) return true;
    if (facts.text.length > 40) return false;
    return facts.frames.some((frame) => share(frame) > 0.01 && (askFrame(frame) || {}).cookies);
  }

  /** "close", "leave", or "wait" (it hasn't finished loading). */
  function judge(el, info, freeze) {
    if (askedFor(info.since) || (lastPress.target && contains(el, lastPress.target))) return "leave";
    const box = el.getBoundingClientRect();
    if (box.width < 180 || box.height < 100) return "leave"; // buttons, tabs, toasts
    if (box.width >= innerWidth * 0.8 && box.height <= 140) return "leave"; // bars along an edge

    const facts = read(el);
    info.facts = facts;
    if (facts.nodes > MAX_NODES || facts.text.length >= MAX_TEXT) return "leave"; // it's the page
    const own = summarize(facts);
    let { points } = own;
    let isImportant = own.important;
    let closable = own.closable;
    let simple = own.simple;
    let modest = own.modest;
    let length = own.length;
    for (const frame of facts.frames) {
      const s = share(frame) > 0.03 && askFrame(frame);
      if (!s) continue;
      points += s.points;
      isImportant = isImportant || s.important;
      closable = closable || s.closable;
      simple = simple && s.simple;
      modest = modest && s.modest;
      length += s.length;
    }
    if (isImportant) return "leave";

    const dialog = el.matches(DIALOG) || topLayer(el) || !!el.querySelector(DIALOG);
    if (el.matches('[role="alertdialog"]') && points < MARKETING_POINTS) return "leave";
    if (!dialog && (facts.links > 12 || el.matches("header,nav,footer,main,[role=banner],[role=navigation],[role=contentinfo]"))) return "leave";
    const modal = dialog || covers(el) || freeze || info.backdrop;
    if (length < 12 && !facts.email && now() - info.since < 1500) return "wait"; // (some are nothing but a picture)
    const leaving = onLeaving(info.since);
    if (leaving) points += 2;

    if (points >= MARKETING_POINTS) return modal || closable ? "close" : "leave";

    // Not clearly marketing: only a simple dialog that opened by itself right after the page loaded, or on leaving it.
    // One that interrupts a page that was already in use can be a little bigger: a dialog that belongs to the
    // address (a task card, a photo) opens with the page, not seconds later.
    const age = info.since - started;
    const early = !everActed && age < EARLY_MS;
    const interrupts = !everActed && age > INTERRUPTS_AFTER_MS && age < 60000 && info.calm > 2500;
    if (modal && closable && ((simple && (early || leaving)) || (modest && interrupts)) && !bigPicture(el)) return "close";
    return "leave";
  }

  /** A photo viewer rather than a notice (whose pictures link somewhere). */
  function bigPicture(el) {
    for (const img of el.querySelectorAll("img,picture,svg")) if (share(img) > 0.35 && !img.closest("a[href]")) return true;
    return false;
  }

  function contains(el, node) {
    for (let n = node; n; n = parentOf(n)) if (n === el) return true;
    return false;
  }

  /** A dimmed cover with nothing on it: what's left when only the dialog itself is gone. */
  function emptyCover(el) {
    if (!covers(el) || el.querySelector("img,svg,video,canvas,iframe,input,button,a,picture,object")) return false;
    if ((el.textContent || "").trim().length > 2 || shadowOf(el)) return false;
    return el.querySelectorAll("*").length <= 5;
  }

  // -------------------------------------------------------------------------------------------
  // Closing
  // -------------------------------------------------------------------------------------------
  function setStyles(el, props) {
    const before = [];
    for (const [name, value] of Object.entries(props)) {
      before.push([name, el.style.getPropertyValue(name), el.style.getPropertyPriority(name)]);
      el.style.setProperty(name, value, "important");
    }
    return () => {
      for (const [name, value, priority] of before) {
        if (value) el.style.setProperty(name, value, priority);
        else el.style.removeProperty(name);
      }
    };
  }

  /** Whether the site itself has taken the popup off screen (ignoring our own hiding). */
  function siteClosed(el, state) {
    if (!el.isConnected) return true;
    state.undo();
    const cs = getComputedStyle(el);
    const gone = !shown(el) || share(el) < 0.005 || (+cs.opacity < 0.05 && cs.pointerEvents === "none") || (el.localName === "dialog" && !el.open);
    if (!gone) state.undo = setStyles(el, state.styles);
    return gone;
  }

  /** Worth a closer look before taking it for a part of the page: it mentions cookies, or its contents aren't there yet. */
  const mayBeCookies = (el) => /cookie|consent/i.test(`${el.id} ${el.className} ${clip(el.textContent || "", 20000)}`) || !!el.querySelector("iframe") || !!shadowOf(el) || !(el.textContent || "").trim();

  /** Takes a cookie notice out of view without answering it. Its scripts stay, so nothing on the page waits for them. */
  function hideCookies(el, info) {
    const state = { undo() {}, text: info.facts.text, cookies: true };
    closed.set(el, state);
    layers.delete(el);
    hide(el, state);
  }

  function closePopup(el, info) {
    const { facts } = info;
    const state = { styles: { opacity: "0", "pointer-events": "none", transition: "none" }, undo: null, text: facts.text };
    state.undo = setStyles(el, state.styles); // out of sight at once, but still there for the site's own code
    closed.set(el, state);
    layers.delete(el);
    lastClosedAt = now();

    // The same popup coming back again and again isn't taking no for an answer: stop pressing, just hide it.
    const key = clip(`${el.localName} ${nameOf(el)} ${facts.text}`, 300);
    const times = pressedBefore.get(key) || 0;
    pressedBefore.set(key, times + 1);
    if (times < 3) {
      const closer = bestCloser(facts);
      try {
        if (closer) press(closer.el);
        else for (const frame of facts.frames) askIndex(frame, "close");
      } catch (e) {}
    }

    const check = (last) => {
      if (closed.get(el) !== state || !active) return;
      if (siteClosed(el, state)) {
        closed.delete(el); // the site may reuse the element for something else later
        lastSettledAt = now();
        look(0);
      } else if (last) {
        hide(el, state);
        lastSettledAt = -1e9; // nothing left to wait for
        look(0);
      }
    };
    setTimeout(() => check(false), CLOSE_CHECKS_MS[0]);
    setTimeout(() => check(true), CLOSE_CHECKS_MS[1]);
  }

  /** The fallback: take it out of the layout, and give it back if the site puts something else in it. */
  function hide(el, state) {
    try {
      if (el.localName === "dialog" && el.open) el.close(); // a modal <dialog> blocks the page even when invisible
      else if (el.matches(":popover-open")) el.hidePopover();
    } catch (e) {}
    state.undo();
    state.undo = setStyles(el, { display: "none" });
    for (const n of document.querySelectorAll("[inert]")) if (share(n) > 0.5) n.removeAttribute("inert");
    state.observer = new MutationObserver(() => {
      if (closed.get(el) !== state) return state.observer.disconnect();
      // Some sites rewrite the whole style attribute as they show the popup.
      if (el.style.display !== "none" && !(state.cookies ? askedForCookies(now()) : askedFor(now())) && state.rehides++ < 20) state.undo = setStyles(el, { display: "none" });
      const text = tidy(el.textContent).toLowerCase();
      // Reused after a click ("Sign in" in the same container), or for something that isn't marketing.
      if (state.cookies) {
        if (askedForCookies(now())) release(el, state); // opened by hand ("Cookie settings" at the bottom of the page)
        return;
      }
      const reused = askedFor(now()) || (Math.abs(text.length - state.hiddenLength) > 40 && !MARKETING.some((re) => re.test(text)));
      if (reused) release(el, state);
    });
    state.rehides = 0;
    state.hiddenLength = tidy(el.textContent).length;
    state.observer.observe(el, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["class", "style", "open", "aria-hidden", "hidden"] });
  }

  function release(el, state) {
    if (state.observer) state.observer.disconnect();
    state.undo();
    while (unlocked.length) unlocked.pop()(); // whatever is shown now decides for itself whether the page scrolls
    closed.delete(el);
    look(0);
  }

  // -------------------------------------------------------------------------------------------
  // Unfreezing the page
  // -------------------------------------------------------------------------------------------
  const LOCK_NAME = /modal|pop-?up|dialog|overlay|lightbox|newsletter|klaviyo|privy|no-?scroll|scroll-?lock|noscroll|locked|frozen|freeze/i;
  let everScrollable = false; // the page has been seen scrollable, so not scrolling isn't just how it's built
  let lockSince = 0;
  let unlocks = 0;
  const unlocked = []; // undoes each style set to unfreeze the page, last one last

  /** How the page is being kept from scrolling, or null if it isn't. */
  function lockOf() {
    const html = document.documentElement;
    const body = document.body;
    if (!body) return null;
    const h = getComputedStyle(html);
    const b = getComputedStyle(body);
    const stuck = (v) => v === "hidden" || v === "clip";
    const lock = { html: stuck(h.overflowY), body: stuck(b.overflowY), fixed: b.position === "fixed" };
    // With its own scrolling set on <html>, <body>'s overflow only matters if it also cuts the page short.
    if (lock.body && !lock.html && h.overflowY !== "visible" && body.offsetHeight > innerHeight + 40) lock.body = false;
    return lock.html || lock.body || lock.fixed ? lock : null;
  }

  const tallerThanWindow = () => Math.max(document.documentElement.scrollHeight, document.body.scrollHeight) > innerHeight + 40;

  function unlock(lock) {
    if (unlocks++ > 40) return; // a page that insists
    const html = document.documentElement;
    const body = document.body;
    const top = lock.fixed ? -parseFloat(getComputedStyle(body).top) || 0 : 0;
    const free = (el, props) => unlocked.push(setStyles(el, props));
    if (lock.html) free(html, { "overflow-y": "visible" });
    if (lock.body) free(body, { "overflow-y": "visible" });
    if (lock.fixed) {
      free(body, { position: "static", width: "auto", height: "auto" });
      if (top > 0) window.scrollTo({ top, behavior: "instant" });
    }
    // Some sites also pin the height to the window's.
    for (const el of [html, body]) {
      if ((el === html ? lock.html : lock.body) && Math.abs(el.offsetHeight - innerHeight) < 2 && el.scrollHeight > innerHeight + 40) {
        free(el, { height: "auto", "max-height": "none" });
      }
    }
  }

  function repair(freeze, found) {
    if (!freeze) {
      lockSince = 0;
      if (tallerThanWindow()) everScrollable = true;
    } else if (!lockSince) lockSince = now();
    const justClosed = now() - lastClosedAt < 4000;
    if (justClosed) {
      if ([...closed.values()].some((s) => !s.observer)) return; // still finding out whether its close button worked
      if (now() - lastSettledAt < 500) return look(300); // …and giving the site a moment to tidy up by itself
    }
    const stuck = !!freeze && !builtFrozen && tallerThanWindow();
    if ((!stuck && !justClosed) || document.fullscreenElement) return;

    let cover = null;
    for (const el of found.keys()) {
      if (isFurniture(el) || (layers.has(el) && layers.get(el).fixture) || transparent(el) || [...closed.keys()].some((c) => contains(c, el))) continue;
      if (share(el) < 0.08 && !el.matches(DIALOG)) continue;
      if (emptyCover(el)) cover = el;
      else return; // something is open that may have every right to hold the page still
    }
    if (!stuck && !cover) return;

    if (!justClosed) {
      if (askedFor(now()) || now() - lockSince < (cover ? 1500 : 700)) return look(400);
      // Nothing was closed here, so be sure it's a leftover (of another blocker, usually): the page did scroll
      // before, and either that was well after it loaded or the lock's name says what it's for.
      const says = LOCK_NAME.test(`${nameOf(document.documentElement)} ${nameOf(document.body)}`);
      if (!everScrollable || !(says || lockSince - started > 1000)) return;
    }
    if (cover) closed.set(cover, { undo: setStyles(cover, { display: "none" }), observer: { disconnect() {} } });
    if (stuck) unlock(freeze);
    lockSince = 0;
    look(300);
  }

  // -------------------------------------------------------------------------------------------
  // Looking
  // -------------------------------------------------------------------------------------------
  // Changes to the page prompt a look. What happens inside shadow roots goes unseen, though, so also look now and then.
  const HEARTBEAT_NEW_MS = 1000; // in the first minute…
  const HEARTBEAT_MS = 3000; // …and after that

  let timer = 0;
  let due = 0;
  let lastLook = -1e9;
  let lastCost = 0;

  /** In a background tab, one look is enough: what's there from the start belongs to the page, popups come later. */
  const unseen = () => document.hidden && everSurveyed;

  function look(delay) {
    if (!active || unseen()) return;
    const gap = Math.max(now() - started < 30000 ? FIRST_30S_GAP : LATER_GAP, lastCost * 20);
    const at = Math.max(now() + (delay === undefined ? 40 : delay), lastLook + gap);
    if (timer && due <= at) return;
    clearTimeout(timer);
    due = at;
    timer = setTimeout(run, at - now());
  }

  function run() {
    timer = 0;
    if (!active || unseen() || !document.body) return;
    const t0 = now();
    lastLook = t0;
    try {
      survey(t0);
    } catch (e) {}
    lastCost = now() - t0;
    look(now() - started < 60000 ? HEARTBEAT_NEW_MS : HEARTBEAT_MS);
  }

  const settledOn = (info) => info.verdict === "leave" || info.verdict === "fixture";

  function survey(time) {
    const found = findLayers();
    const freeze = lockOf();
    for (const [el, info] of layers) {
      if (found.has(el)) info.missing = 0;
      else if (!el.isConnected || !shown(el) || time - (info.missing = info.missing || time) > 1500) layers.delete(el); // if it returns, it's a new appearance
    }
    for (const [el, state] of closed) if (!el.isConnected && state.observer) state.observer.disconnect(), closed.delete(el);

    const calm = time - lastModalAt; // how long nothing else has opened
    const first = !everSurveyed;
    everSurveyed = true;
    const covered = [...found.keys()].some((el) => covers(el) && !isFurniture(el));
    if (first && freeze && !covered && !dialogs.length) builtFrozen = true;

    for (const [el, chain] of found) {
      if (isFurniture(el)) continue;
      let info = layers.get(el);
      if (!info) {
        // Fixed parts of the page itself: there from the start, on a page that scrolls, and not a dialog.
        const fixture = first && !freeze && !el.matches(DIALOG) && !covers(el);
        if (fixture && !mayBeCookies(el)) {
          furniture.set(el, share(el));
          continue;
        }
        layers.set(el, (info = { since: time, verdict: "", size: "", looks: 0, facts: null, backdrop: false, missing: 0, calm, fixture }));
        if (covers(el) || el.matches(DIALOG)) lastModalAt = time;
      } else if (settledOn(info) && time - info.since > 3000 && !freeze && !el.matches(DIALOG) && !covers(el) && tallerThanWindow()) {
        furniture.set(el, share(el)); // the same, on a page that built itself after loading
        continue;
      }
      if (transparent(el)) {
        look(120); // still fading in
        continue;
      }
      // Part of an outer layer that's already being dealt with or was judged important.
      if (chain.some((o) => o !== el && (closed.has(o) || (layers.has(o) && layers.get(o).verdict === "leave" && !tooBig(layers.get(o)))) && contains(o, el))) continue;
      info.backdrop = covered;
      const size = `${(el.textContent || "").length} ${el.getElementsByTagName("*").length} ${Math.round(share(el) * 20)}`;
      const waitingOnFrame = info.facts && info.facts.frames.some((f) => share(f) > 0.03);
      if (settledOn(info) && size === info.size && !waitingOnFrame) continue;
      if (info.looks++ > 25) continue;
      info.size = size;
      // (A page that fits the window isn't locked: it scrolls inside itself.)
      if (harmlessCookies(el, info, !!freeze && tallerThanWindow())) {
        hideCookies(el, info);
        continue;
      }
      if (info.fixture) {
        info.verdict = "fixture";
        continue;
      }
      info.verdict = judge(el, info, !!freeze);
      if (info.verdict === "wait") look(300);
      if (info.verdict === "close") closePopup(el, info);
    }
    repair(freeze, found);
  }
  let everSurveyed = false;
  let lastModalAt = 0; // when a dialog or a cover last appeared
  let builtFrozen = false; // the page never scrolled as a whole (it has its own scrolling areas): never unlock it
  const tooBig = (info) => !!info.facts && (info.facts.nodes > MAX_NODES || info.facts.text.length >= MAX_TEXT);

  // -------------------------------------------------------------------------------------------
  // On and off
  // -------------------------------------------------------------------------------------------
  let observer = null;

  function start() {
    if (active) return;
    active = pageChanged = true;
    started = started || now();
    observer = new MutationObserver(() => {
      pageChanged = true;
      look();
    });
    observer.observe(document, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style", "open", "hidden", "aria-hidden", "aria-modal", "inert"],
    });
    look(0);
  }

  function stop() {
    if (!active) return;
    active = false;
    observer.disconnect();
    clearTimeout(timer);
    timer = 0;
    for (const [el, state] of closed) release(el, state);
    layers.clear();
    beneath.clear();
  }

  const settled = () => look();
  document.addEventListener("transitionend", settled, { capture: true, passive: true });
  document.addEventListener("animationend", settled, { capture: true, passive: true });
  document.addEventListener("animationstart", settled, { capture: true, passive: true });
  let everVisible = !document.hidden;
  document.addEventListener("visibilitychange", () => {
    if (!everVisible && !document.hidden) {
      // Opened in the background and first seen now: for the visitor, this is when the page loads.
      everVisible = true;
      if (started) started = now();
    }
    look();
  });
  window.addEventListener("load", settled, { once: true });

  let wanted = false;
  let ready = document.readyState !== "loading";
  const update = () => (wanted && ready ? start() : stop());
  if (!ready) {
    document.addEventListener("DOMContentLoaded", () => {
      ready = true;
      update();
    }, { once: true });
  }
  CONFIG.onChange(({ popups }) => {
    wanted = popups === "block";
    update();
  });
})();
