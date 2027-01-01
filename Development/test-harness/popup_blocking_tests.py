#!/usr/bin/env python3
# popup_blocking_tests.py
# Copyright © 2026 avenged110.
# SPDX-License-Identifier: GPL-3.0-only
"""Popup blocking: marketing popups that must be closed, and dialogs that must be left alone (stdlib only).

Usage: python3 popup_blocking_tests.py <extension dir> [name filter...]

Each case is a small page served from site-a.test. After it has settled, the test checks whether #pop is still on
screen and whether a real mouse wheel still scrolls the page.
"""
import http.server
import json
import os
import sys
import threading
import time

from cdp import Browser

EXT = os.path.abspath(sys.argv[1])
ONLY = sys.argv[2:]

BASE = """<!doctype html><html lang=en><head><meta charset=utf-8><title>%(name)s</title><style>
body{margin:0;font:16px/1.5 Georgia,serif} main{padding:20px 40px;max-width:900px} header.top{position:sticky;top:0;background:#eee;padding:10px;z-index:5}
.cover{position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:1000}
.box{position:fixed;left:50%%;top:50%%;transform:translate(-50%%,-50%%);width:480px;background:#fff;padding:24px;z-index:1001;box-sizing:border-box}
.lock{overflow:hidden} .gone{display:none}
</style></head><body><header class=top>My store <a href=/a>Shop</a> <a href=/b>About</a> <button id=open>%(open)s</button></header>
<main><h1>Welcome</h1><p id=plain>%(lorem)s</p>%(paras)s</main>
<script>
const log=[]; const $=(s)=>document.querySelector(s);
function add(html, lock){ const t=document.createElement('div'); t.innerHTML=html; const n=[...t.childNodes]; document.body.append(...n); if(lock) document.body.classList.add('lock'); return n; }
function shut(){ log.push('closed by site'); $('#pop').remove(); const b=$('#back'); if(b) b.remove(); document.body.classList.remove('lock'); }
%(js)s
</script></body></html>"""
LOREM = "Plain page text that has nothing to do with any of this, just enough words to be a paragraph. " * 4

EMAIL = "<input type=email placeholder='Email address'><button type=button>Sign me up</button>"
X = "<button type=button aria-label=Close onclick=shut()>×</button>"
NEWS = f"<h2>Get 15% off your first order</h2><p>Join our newsletter for exclusive offers.</p>{EMAIL}<small>By signing up you agree to our Privacy Policy and Terms.</small>"

# name, script, (closed?, scrolls?), extra: actions before checking, seconds to settle, …
CLOSED, LEFT = True, False
BAR = "position:fixed;left:0;right:0;bottom:0;background:#fff;z-index:9999;"
CORNER = "position:fixed;right:20px;bottom:20px;width:340px;background:#fff;border:1px solid"
CASES = [
    # ---------------------------------------------------------------- to be closed
    ("newsletter in a corner", f"setTimeout(()=>add(`<div id=pop style='{CORNER}'>{X}{NEWS}</div>`),800)", CLOSED, {"log": True}),
    ("newsletter in a corner, opened while the tab was in the background", f"setTimeout(()=>add(`<div id=pop style='{CORNER}'>{X}{NEWS}</div>`),800)", CLOSED, {"log": True, "background": 5}),
    ("plain promo dialog, opened while the tab was in the background for a while", f"setTimeout(()=>add(`<div class=cover id=pop><div class=box role=dialog>{X}<h2>Something new</h2><p>Come and take a look.</p></div></div>`,1),800)", CLOSED, {"log": True, "background": 18}),
    ("newsletter: closed with its own X, site unlocks", f"setTimeout(()=>add(`<div class=cover id=pop><div class=box>{X}{NEWS}</div></div>`,1),800)", CLOSED, {"log": True}),
    ("newsletter: X and backdrop are siblings", f"setTimeout(()=>add(`<div class=cover id=back></div><div class=box id=pop role=dialog aria-modal=true>{X}{NEWS}</div>`,1),800)", CLOSED, {"log": True}),
    ("newsletter: no way to close it, body pinned with position:fixed",
     f"scrollTo(0,300); setTimeout(()=>{{add(`<div class=cover id=pop><div class=box>{NEWS}</div></div>`); document.body.style.cssText='position:fixed;top:-300px;width:100%';}},800)", CLOSED, {"at": 300}),
    ("newsletter: dead close button, separate backdrop, no scroll lock",
     f"setTimeout(()=>add(`<div class=cover id=back></div><div class=box id=pop><button type=button class=close-btn></button>{NEWS}</div>`),800)", CLOSED, {"js": "!$('#back').checkVisibility()"}),
    ("newsletter: dead close button, html and body locked, inert page",
     f"setTimeout(()=>{{add(`<div class=cover id=pop><div class=box><a href='#' class=modal__close></a>{NEWS}</div></div>`,1);document.documentElement.style.overflow='hidden';$('main').inert=true}},800)", CLOSED, {"js": "!$('main').inert"}),
    ("newsletter: <dialog> with 'No thanks'", f"setTimeout(()=>{{add(`<dialog id=pop>{NEWS}<button type=button onclick=\"log.push('no');this.closest('dialog').close()\">No thanks</button></dialog>`);$('#pop').showModal()}},800)", CLOSED, {"log": True}),
    ("newsletter: <dialog> that can't be dismissed", f"setTimeout(()=>{{add(`<dialog id=pop>{NEWS}</dialog>`,1);$('#pop').showModal()}},800)", CLOSED, {}),
    ("newsletter: in a closed shadow root", f"setTimeout(()=>{{add('<div id=pop></div>',1);$('#pop').attachShadow({{mode:'closed'}}).innerHTML=`<div style='position:fixed;inset:0;background:#0008;z-index:99999'><div style='margin:15vh auto;width:460px;background:#fff'><button aria-label='Close dialog' type=button></button>{NEWS}</div></div>`}},800)", CLOSED, {"shadow": True}),
    ("newsletter: from another site, in a frame", "setTimeout(()=>{add(`<div class=cover id=pop><iframe style='position:absolute;left:25%;top:10%;width:50%;height:70%' src='http://other.test/creative.html'></iframe></div>`,1)},800);addEventListener('message',e=>e.data==='bye'&&shut())", CLOSED, {"log": True, "settle": 3.5}),
    ("newsletter: fixed frame from another site", "setTimeout(()=>{add(`<iframe id=pop style='position:fixed;inset:0;width:100%;height:100%;border:0;z-index:2147483647' src='http://other.test/creative.html'></iframe>`,1)},800);addEventListener('message',e=>e.data==='bye'&&shut())", CLOSED, {"log": True, "settle": 3.5}),
    ("newsletter: frame from another site in a holder with no size", "setTimeout(()=>{add(`<div id=pop style='position:fixed;top:0;left:0;z-index:2147483647'><iframe style='position:fixed;left:20%;top:10%;width:60%;height:70%;border:0' src='http://other.test/creative.html'></iframe></div>`,1)},800);addEventListener('message',e=>e.data==='bye'&&shut())", CLOSED, {"log": True, "settle": 3.5}),
    ("newsletter: in the page from the start, faded in by class",
     f"add(`<style>#pop{{opacity:0;visibility:hidden;transition:opacity .4s}}#pop.on{{opacity:1;visibility:visible}}</style><div class=cover id=pop><div class=box><button type=button class='popup-close' onclick=\"log.push('x');$('#pop').classList.remove('on');document.body.classList.remove('lock')\"></button>{NEWS}</div></div>`);setTimeout(()=>{{$('#pop').classList.add('on');document.body.classList.add('lock')}},900)", CLOSED, {"log": True}),
    ("coupon only: '20% off', no email, 'No, I'd rather pay full price'", "setTimeout(()=>add(`<div class=cover id=pop><div class=box><h2>Wait! Take 20% off</h2><p>Before you go, grab your discount code.</p><button type=button>Reveal my code</button><button type=button onclick=shut()>No, I’d rather pay full price</button></div></div>`,1),800)", CLOSED, {"log": True}),
    ("SMS signup by a known vendor", "setTimeout(()=>add(`<div class='cover klaviyo-form' id=pop><div class=box><h2>Unlock 10% off</h2><input type=tel placeholder='Phone number'><button type=button>Continue</button><button type=button onclick=shut()>No thanks</button><small>By signing up via text you agree to receive recurring automated marketing messages. Msg & data rates may apply.</small></div></div>`,1),800)", CLOSED, {"log": True}),
    ("newsletter with a hidden CAPTCHA (Shopify)", f"setTimeout(()=>add(`<div class=cover id=pop><div class=box>{X}{NEWS}<div class='h-captcha'></div><small>This site is protected by hCaptcha.</small></div></div>`,1),800)", CLOSED, {"log": True}),
    ("push notification pitch", "setTimeout(()=>add(`<div id=pop style='position:fixed;top:0;left:30%;width:420px;padding:20px;background:#fff;z-index:9999'><p>We'd like to send you notifications for the latest news and updates.</p><button type=button>Allow</button><button type=button onclick=shut()>No thanks</button></div>`),800)", CLOSED, {"log": True}),
    ("corner flyout with a close button", f"setTimeout(()=>add(`<div id=pop style='position:fixed;right:20px;bottom:20px;width:320px;padding:16px;background:#fff;z-index:50'>{X}{NEWS}</div>`),1500)", CLOSED, {"log": True}),
    ("late popup, after reading and clicking plain text", f"setTimeout(()=>add(`<div class=cover id=pop><div class=box>{X}{NEWS}</div></div>`,1),4000)", CLOSED, {"log": True, "click": "#plain", "settle": 5.5}),
    ("unlabeled dialog right after loading", f"setTimeout(()=>add(`<div class=cover id=back></div><div class=box id=pop role=dialog>{X}<h2>Our summer collection is here</h2><p>Light layers for warm days.</p><a href=/summer>Shop now</a></div>`,1),800)", CLOSED, {"log": True}),
    ("popup that keeps coming back", f"const again=()=>add(`<div class=cover id=pop><div class=box><button type=button aria-label=Close onclick=\"shut();setTimeout(again,300)\">×</button>{NEWS}</div></div>`,1);setTimeout(again,800)", CLOSED, {"settle": 8}),
    ("dialog hidden by another blocker, page left frozen", f"add('<style>.promo-modal{{display:none!important}}</style>');setTimeout(()=>add(`<div class='cover promo-modal' id=pop><div class=box>{NEWS}</div></div>`,1),2000)", CLOSED, {"settle": 4.5}),
    ("dialog hidden by another blocker, backdrop left behind", f"add('<style>#pop{{display:none!important}}</style>');setTimeout(()=>add(`<div class=cover id=back></div><div class=box id=pop>{NEWS}</div>`,1),2000)", CLOSED, {"settle": 6, "js": "!$('#back').checkVisibility()"}),
    ("container reused for sign-in after a click",
     f"setTimeout(()=>add(`<div class=cover id=pop><div class=box id=slot>{NEWS}</div></div>`,1),800);$('#open').onclick=()=>{{$('#slot').innerHTML='<h2>Sign in</h2><input type=email><input type=password>';document.body.classList.add('lock')}}", LEFT, {"wait_then_click": 3, "scrolls": False, "settle": 2, "open": "Sign in"}),

    ("nothing but a picture that links somewhere", "setTimeout(()=>add(`<div class=cover id=back></div><div class=box id=pop role=dialog><button type=button aria-label=Close onclick=shut()></button><a href=/give><img style='width:430px;height:500px;background:#a00'></a></div>`,1),1500)", CLOSED, {"log": True, "settle": 4.5}),
    ("on leaving the window, with a plain-text 'No Thanks'", "document.addEventListener('mouseout',e=>{if(!e.relatedTarget&&e.clientY<=0&&!$('#pop'))add(`<div class=cover id=pop><div class=box><h3>Try our tool</h3><p>Built for the cloud. 14 day free trial.</p><a href=/x>Get more information</a><p onclick=shut()>No Thanks</p></div></div>`,1)})", CLOSED, {"log": True, "click": "#plain", "leave": 1, "settle": 2.5}),
    ("on leaving the window, a sales form with a country picker", "document.addEventListener('mouseout',e=>{if(!e.relatedTarget&&e.clientY<=0&&!$('#pop'))add(`<div class=cover id=pop><div class=box><button type=button onclick=shut() aria-label=Close></button><h3>Talk to our advisor</h3><input placeholder='Your name'><input type=email placeholder='Your email'><select><option>Select country</select><input type=tel placeholder='Phone number'><button type=button>Request a call</button></div></div>`,1)})", CLOSED, {"log": True, "click": "#plain", "leave": 1, "settle": 2.5}),
    ("sales pitch with several choices, seconds after the page was in use", "setTimeout(()=>add(`<div class=cover id=back></div><div class=box id=pop role=dialog aria-modal=true><button type=button onclick=shut()><span style='position:absolute;clip-path:inset(50%)'>Close</span>×</button><h2>Interested in a bootcamp?</h2><p>Click on the bootcamp you would like to learn more about.</p>${['Essentials','Entrepreneur','Security','Web','Back end','Full stack','Job hunting'].map(t=>`<button>${t} 15 weeks</button>`).join('')}</div>`,1),5500)", CLOSED, {"log": True, "settle": 7.5}),
    ("in an open shadow root, long after the page went quiet", f"add('<x-popups id=pop></x-popups>');const r=$('#pop').attachShadow({{mode:'open'}});setTimeout(()=>{{r.innerHTML=`<div style='position:fixed;inset:0;background:#0008;z-index:9999'><div style='margin:15vh auto;width:460px;background:#fff'>{NEWS}</div></div>`}},5000)", CLOSED, {"shadow": True, "settle": 8}),

    ("newsletter right after accepting cookies", f"$('#open').remove();add(`<div class=box>We use cookies to improve this site. <button type=button id=open>Accept all</button></div>`);$('#open').onclick=()=>{{$('#open').parentElement.remove();setTimeout(()=>add(`<div class=cover id=pop><div class=box>{X}{NEWS}</div></div>`,1),500)}}", CLOSED, {"wait_then_click": 1, "log": True, "open": "Accept all"}),
    ("newsletter right after following a link within a web app", f"$('#open').outerHTML='<a id=open href=/shoes>Shoes</a>';$('#open').onclick=(e)=>{{e.preventDefault();history.pushState(0,'','/shoes');setTimeout(()=>add(`<div class=cover id=pop><div class=box>{X}{NEWS}</div></div>`,1),500)}}", CLOSED, {"wait_then_click": 1, "log": True, "open": "x"}),
    # ---------------------------------------------------------------- cookie notices that are merely in the way
    ("cookie notice with 'No thanks'", "setTimeout(()=>add(`<div id=pop role=dialog aria-label=Cookies style='position:fixed;left:16px;bottom:16px;width:320px;padding:12px;background:#fff;z-index:90'><p>Cookies</p><p>Site statistics set no cookies. The only ones that need your OK help me improve the website.</p><button type=button onclick=shut()>No thanks</button><button>Accept</button></div>`),800)", CLOSED, {"scrolls": True}),
    ("cookie bar along the bottom", f"setTimeout(()=>add(`<div id=pop style='{BAR}height:120px'>This website uses cookies. <button>OK</button></div>`),500)", CLOSED, {}),
    ("cookie bar that's a thin strip, there from the start", f"add(`<div id=pop style='{BAR}height:36px'>We use cookies to improve your experience. <a href=/privacy>Learn more</a> <button>Got it</button></div>`)", CLOSED, {}),
    ("cookie bar at the top", f"add(`<div id=pop style='position:fixed;left:0;right:0;top:0;height:60px;background:#fff;z-index:9999'>By using this site you agree to our use of cookies. <button>Accept</button></div>`)", CLOSED, {}),
    ("cookie box in a corner, with choices", f"setTimeout(()=>add(`<div id=pop role=dialog style='{CORNER}'><h2>Cookie preferences</h2><p>We use cookies to analyze traffic.</p><label><input type=checkbox> Statistics</label><button>Accept all</button><button>Reject all</button></div>`),600)", CLOSED, {}),
    ("cookie bar in a closed shadow root", f"setTimeout(()=>{{add('<div id=pop></div>');$('#pop').attachShadow({{mode:'closed'}}).innerHTML=`<div style='{BAR}height:110px'>We use cookies to personalize content. <button>Accept all cookies</button></div>`}},500)", None, {"js": "document.elementFromPoint(innerWidth/2,innerHeight-40).id!=='pop'"}),
    ("cookie bar whose text arrives later", f"add(`<div id=pop style='{BAR}height:100px'></div>`);setTimeout(()=>$('#pop').innerHTML='This site uses cookies to give you the best experience. <button>Accept</button>',1500)", CLOSED, {}),
    ("cookie bar whose style attribute is rewritten as it opens", f"add(`<div id=pop style='{BAR}height:100px'>We use cookies to improve this site. <button>OK</button></div>`);setTimeout(()=>$('#pop').setAttribute('style','{BAR}height:101px'),1500)", CLOSED, {}),
    ("cookie bar on a page that scrolls inside itself", f"document.documentElement.style.cssText=document.body.style.cssText='height:100%;overflow:hidden;margin:0';$('main').style.cssText='height:80vh;overflow:auto';add(`<div id=pop style='{BAR}height:100px'>We use cookies to improve this site. <button>OK</button></div>`)", CLOSED, {"scrolls": False}),
    ("cookie bar on a page that gets locked later: hidden, and the page scrolls", f"add(`<div id=pop style='{BAR}height:200px'>We use cookies to improve this site. <button>Accept</button></div>`);setTimeout(()=>document.body.classList.add('lock'),1500)", CLOSED, {"scrolls": True}),
    ("cookie bar that shows itself again after a click elsewhere", f"add(`<div id=pop style='{BAR}height:100px'>We use cookies to improve this site. <button>OK</button></div>`);$('#open').onclick=()=>$('#pop').className='again'", CLOSED, {"wait_then_click": 1}),
    ("cookie bar with a page-sized see-through holder", f"add(`<div id=hold style='position:fixed;inset:0;pointer-events:none;z-index:9999'><div id=pop style='position:absolute;left:0;right:0;bottom:0;height:110px;background:#fff;pointer-events:auto'>We use cookies to improve this site. <button>OK</button></div></div>`)", CLOSED, {}),
    # ---------------------------------------------------------------- to be left alone
    ("cookie notice that locks the page", f"setTimeout(()=>add(`<div id=pop style='{BAR}height:200px'>We use cookies to improve this site. <button>Accept</button></div>`,1),500)", LEFT, {"scrolls": False}),
    ("cookie box beside a dimmed page", f"setTimeout(()=>add(`<div class=cover></div><div id=pop style='{CORNER};z-index:99999'>We use cookies to improve this site. <button>Accept</button></div>`),500)", LEFT, {}),
    ("cookie notice that locks the page from the start", f"add(`<div id=pop style='{BAR}height:200px'>We use cookies to improve this site. <button>Accept</button></div>`,1)", LEFT, {"scrolls": False}),
    ("cookie notice in the middle of the page", "setTimeout(()=>add(`<div class=box id=pop role=dialog>We use cookies to improve this site. <button>Accept</button></div>`),500)", LEFT, {}),
    ("cookie settings opened by hand", f"add(`<div id=pop style='{BAR}height:100px'>We use cookies to improve this site. <button>OK</button></div>`);$('#open').onclick=()=>$('#pop').className='open'", LEFT, {"wait_then_click": 2, "open": "Cookie settings"}),
    ("sign-in box that mentions cookies", f"setTimeout(()=>add(`<div id=pop style='{CORNER}'>We use cookies to improve this site. Please sign in to continue.<button>Sign in</button></div>`),500)", LEFT, {}),
    ("fixed bar about baking", f"add(`<div id=pop style='{BAR}height:80px'>Holiday cookies! Bake our best chocolate chip cookies this weekend. <a href=/r>Recipes</a></div>`)", LEFT, {}),
    ("size guide opened from a link to its own page", f"$('#open').outerHTML='<a id=open href=/size-guide>Size guide</a>';$('#open').onclick=(e)=>{{e.preventDefault();add(`<div class=cover id=pop><div class=box role=dialog>{X}<h2>Size guide</h2><p>Small: 34 to 36. Medium: 38 to 40.</p></div></div>`,1)}}", LEFT, {"wait_then_click": 1, "open": "x"}),
    ("newsletter form opened from a link to its own page", f"$('#open').outerHTML='<a id=open href=/newsletter>Get our newsletter</a>';$('#open').onclick=(e)=>{{e.preventDefault();setTimeout(()=>add(`<div class=cover id=pop><div class=box>{X}{NEWS}</div></div>`,1),800)}}", LEFT, {"wait_then_click": 1, "open": "x"}),
    ("signup box that's part of the page's corner from the start", f"add(`<div id=pop style='{CORNER}'>{X}{NEWS}</div>`)", LEFT, {}),
    ("the same, in a tab opened in the background", f"add(`<div id=pop style='{CORNER}'>{X}{NEWS}</div>`)", LEFT, {"background": 5}),
    ("sign-in dialog with a password, by itself", f"setTimeout(()=>add(`<div class=cover id=pop><div class=box>{X}<h2>Sign in</h2><input type=email placeholder=Email><input type=password><button>Sign in</button></div></div>`,1),800)", LEFT, {}),
    ("sign-in with Google only, by itself", f"setTimeout(()=>add(`<div class=cover id=pop><div class=box role=dialog>{X}<h2>Welcome back</h2><button>Continue with Google</button><button>Continue with Apple</button></div></div>`,1),800)", LEFT, {}),
    ("account creation with a discount (ambiguous)", f"setTimeout(()=>add(`<div class=cover id=pop><div class=box>{X}<h2>Create an account and get 10% off</h2><input type=email><input type=password></div></div>`,1),800)", LEFT, {}),
    ("verification code", "setTimeout(()=>add(`<div class=cover id=pop><div class=box role=dialog><button aria-label=Close>×</button><h2>Check your email</h2><p>We sent a verification code to you.</p><input maxlength=1><input maxlength=1><input maxlength=1><input maxlength=1></div></div>`,1),800)", LEFT, {}),
    ("CAPTCHA", "setTimeout(()=>add(`<div class=cover id=pop><div class=box role=dialog><button aria-label=Close>×</button><div class=g-recaptcha>Select all images with traffic lights</div></div></div>`,1),800)", LEFT, {}),
    ("age gate", "setTimeout(()=>add(`<div class=cover id=pop><div class=box role=dialog><h2>Are you over 21?</h2><button>Yes, enter</button><button aria-label=Close>No</button></div></div>`,1),500)", LEFT, {}),
    ("cookie consent", "setTimeout(()=>add(`<div class=cover id=pop><div class=box role=dialog><h2>Your privacy</h2><p>We and our partners use cookies to improve your experience and show personalized offers.</p><button>Accept all</button><button>Reject all</button><button aria-label=Close>×</button></div></div>`,1),500)", LEFT, {}),
    ("region picker", "setTimeout(()=>add(`<div class=cover id=pop><div class=box role=dialog><button aria-label=Close>×</button><h2>Choose your country</h2><button>United States</button><button>Canada</button></div></div>`,1),500)", LEFT, {}),
    ("subscription wall", "setTimeout(()=>add(`<div class=cover id=pop><div class=box role=dialog><button aria-label=Close>×</button><h2>Subscribe now to continue reading</h2><p>$1 a week. Cancel anytime.</p><button>Subscribe</button></div></div>`,1),800)", LEFT, {}),
    ("cart drawer with a promo code field", "setTimeout(()=>add(`<div class=cover id=pop><div style='position:absolute;right:0;top:0;bottom:0;width:380px;background:#fff'><button aria-label=Close>×</button><h2>Your cart</h2><p>You saved 10% off!</p><input placeholder='Promo code'><button>Checkout</button></div></div>`,1),1500)", LEFT, {}),
    ("unsaved changes", "setTimeout(()=>add(`<div class=cover id=pop><div class=box role=alertdialog><h2>You have unsaved changes</h2><button>Discard</button><button>Cancel</button></div></div>`,1),800)", LEFT, {}),
    ("newsletter dialog the visitor opened", f"$('#open').onclick=()=>add(`<div class=cover id=pop><div class=box>{X}{NEWS}</div></div>`,1)", LEFT, {"click": "#open", "open": "Get offers", "settle": 2.5}),
    ("newsletter dialog the visitor opened, slow to load", f"$('#open').onclick=()=>setTimeout(()=>add(`<div class=cover id=pop><div class=box>{X}{NEWS}</div></div>`,1),3000)", LEFT, {"click": "#open", "open": "Subscribe", "settle": 5}),
    ("menu the visitor opened keeps the page locked", "$('#open').onclick=()=>add(`<div id=pop style='position:fixed;inset:0;background:#fff;z-index:99'><a href=/1>Women</a><a href=/2>Men</a><a href=/3>Sale: up to 50% off</a></div>`,1)", LEFT, {"click": "#open", "open": "Menu", "settle": 4}),
    ("busy dialog opened by the address (a task card)", "setTimeout(()=>add(`<div class=cover id=pop><div class=box role=dialog><button aria-label=Close>×</button><h2>Fix the login page</h2><p>Card in list Doing</p><textarea>Description</textarea><button>Members</button><button>Labels</button><button>Dates</button><button>Attachment</button><button>Move</button><button>Copy</button><button>Archive</button></div></div>`,1),500)", LEFT, {}),
    ("invitation with 'Accept' and 'Decline'", "setTimeout(()=>add(`<div class=cover id=pop><div class=box role=dialog><h2>Sam invited you to a workspace</h2><button onclick=shut()>Decline</button><button>Accept</button></div></div>`,1),800)", LEFT, {}),
    ("photo viewer opened by the address", "setTimeout(()=>add(`<div class=cover id=pop role=dialog><button aria-label=Close>×</button><img alt='A mountain lake' style='width:900px;height:640px' src='data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%22900%22 height=%22640%22/%3E'></div>`,1),500)", LEFT, {}),
    ("support chat window", "setTimeout(()=>add(`<div id=pop class='intercom-messenger' style='position:fixed;right:20px;bottom:20px;width:360px;height:420px;background:#fff;z-index:9999'><button aria-label=Close>×</button><p>Hi! Ask us anything, or subscribe to our newsletter.</p><input placeholder=Message></div>`),800)", LEFT, {"scrolls": True}),
    ("fixed footer with a signup form", f"add(`<footer id=pop style='position:fixed;left:0;right:0;bottom:0;height:260px;background:#ddd;z-index:1'>{NEWS}<a href=/1>Help</a><a href=/2>Jobs</a></footer>`)", LEFT, {"scrolls": True}),
    ("fixed sidebar with a signup form, there from the start", f"add(`<aside id=pop style='position:fixed;right:0;top:60px;width:300px;height:500px;background:#ddd'>{NEWS}</aside>`)", LEFT, {"scrolls": True}),
    ("newsletter section in the page itself", f"$('main').insertAdjacentHTML('afterbegin',`<section id=pop style='position:relative;z-index:20'>{NEWS}</section>`)", LEFT, {"scrolls": True}),
    ("sign-in dialog that shows up on leaving the window", "document.addEventListener('mouseout',e=>{if(!e.relatedTarget&&e.clientY<=0&&!$('#pop'))add(`<div class=cover id=pop><div class=box role=dialog><button type=button aria-label=Close>×</button><h2>Your session is about to expire</h2><button>Stay signed in</button></div></div>`,1)})", LEFT, {"leave": 1}),
    ("promo bar along the top", "add(`<div id=pop style='position:fixed;left:0;right:0;top:0;height:44px;background:#fdd;z-index:9999'>20% off everything, join our newsletter <button aria-label=Close>×</button></div>`)", LEFT, {"scrolls": True}),
    ("app with its own scrolling area isn't unlocked", f"document.body.style.cssText='position:fixed;inset:0;overflow:hidden';$('main').style.cssText='height:100vh;overflow:auto';setTimeout(()=>add(`<div class=cover id=back2><div class=box>{NEWS}</div></div>`),800)", None, {"js": "getComputedStyle(document.body).position==='fixed'&&getComputedStyle(document.body).overflowY==='hidden'&&!$('#back2').checkVisibility()"}),
    ("page that is meant not to scroll", "document.documentElement.style.overflow='hidden'", None, {"scrolls": False, "settle": 4}),
]

CREATIVE = f"<!doctype html><body><button type=button aria-label='Close' onclick=\"top.postMessage('bye','*')\">×</button>{NEWS}</body>".encode()
PAGES = {}
for i, (name, js, want, x) in enumerate(CASES):
    PAGES[f"/{i}.html"] = (BASE % {"name": name, "open": x.get("open", "Open"), "lorem": LOREM, "paras": f"<p>{LOREM}</p>" * 25, "js": js}).encode()


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        body = CREATIVE if self.path == "/creative.html" else PAGES.get(self.path)
        self.send_response(200 if body else 404)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(body or b"")


server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
b = Browser(EXT, server.server_address[1])
w = b.worker()
passed = failed = 0


def report(ok, name, detail=""):
    global passed, failed
    passed, failed = passed + ok, failed + (not ok)
    print(("  ok   " if ok else "  FAIL ") + name + ("" if ok else f"   {detail}"), flush=True)


def center(p, selector):
    return p.eval(f"(()=>{{const r=$({json.dumps(selector)}).getBoundingClientRect();return [r.x+r.width/2,r.y+Math.min(r.height/2,20)]}})()")


VISIBLE = """(()=>{const e=$('#pop'); if(!e||!e.isConnected) return false; if(!e.checkVisibility({visibilityProperty:true})) return false;
  for(let n=e;n&&n.nodeType===1;n=n.parentNode) if(+getComputedStyle(n).opacity<0.05) return false; return true})()"""


def run(i, name, want, x):
    w.eval(f"chrome.tabs.create({{url:'http://site-a.test/{i}.html',active:{'false' if 'background' in x else 'true'}}}).then(()=>0)")
    p = b.page(f"/{i}.html")
    try:
        time.sleep(x.get("background", 0))
        p.call("Page.bringToFront")
        time.sleep(0.4)
        if "click" in x:
            p.click(*center(p, x["click"]))
        if "wait_then_click" in x:
            time.sleep(x["wait_then_click"])
            p.click(*center(p, "#open"))
        if "leave" in x:
            time.sleep(x["leave"])
            p.eval("document.documentElement.dispatchEvent(new MouseEvent('mouseout',{bubbles:true,clientX:400,clientY:-5}))")
        time.sleep(x.get("settle", 3))
        got = {"visible": p.eval(VISIBLE), "log": p.eval("log"), "y": p.eval("scrollY")}
        if x.get("shadow"):  # the host has no box of its own
            got["visible"] = p.eval("getComputedStyle($('#pop')).display!=='none' && document.elementFromPoint(innerWidth/2,innerHeight/2).id==='pop'")
        ok = want is None or got["visible"] == (not want)
        if x.get("log"):
            ok = ok and bool(got["log"])
        if "at" in x:
            ok = ok and got["y"] == x["at"]
        if "js" in x:
            got["js"] = p.eval(x["js"])
            ok = ok and got["js"]
        # A real wheel over the page's left edge, away from any dialog of its own.
        y0 = got["y"]
        p.call("Input.dispatchMouseEvent", {"type": "mouseWheel", "x": 12, "y": 300, "deltaX": 0, "deltaY": 240})
        time.sleep(0.5)
        got["scrolled"] = p.eval("scrollY") != y0
        scrolls = x.get("scrolls", True if want else None)
        if scrolls is not None:
            ok = ok and got["scrolled"] == scrolls
        report(ok, name, got)
    finally:
        p.eval("window.close(),0")
        p.close()


try:
    print("Popups that should be closed, and dialogs that shouldn't")
    for i, (name, js, want, x) in enumerate(CASES):
        if not ONLY or any(o in name for o in ONLY):
            run(i, name, want, x)
    if not ONLY:
        print("Allowed on a site")
        w.eval("chrome.storage.local.set({'site:site-a.test':{added:1,changed:1,popups:'allow'}})")
        run(0, "always allowed: the popup stays", LEFT, {})
        w.eval("chrome.storage.local.remove('site:site-a.test').then(()=>chrome.storage.session.set({'temp:site-a.test':{added:1,changed:1,popups:true}}))")
        run(0, "allowed until restart: the popup stays", LEFT, {})
        w.eval("chrome.storage.session.clear()")
        run(0, "blocked again: closed", CLOSED, {"log": True})
finally:
    print(f"\n{passed} passed, {failed} failed")
    b.close()
    server.shutdown()
sys.exit(1 if failed else 0)
