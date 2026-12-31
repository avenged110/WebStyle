# WebStyle

A Chromium extension for general website modifications: it stops autoplaying media, closes newsletter and coupon popups, and overrides fonts, with separate settings for each site.

- **Autoplay** is blocked everywhere unless you allow it on a site. Videos and audio wait until you play them yourself, and auto-advancing carousels are paused, with their own pause button where they have one (you can start them again with it). Endless animations that are out of view stand still until you scroll to them.
- **Modal dialogs** that nobody asked for are blocked everywhere unless you allow them on a site. Newsletter signups, coupons, notification pitches and the like are closed when they open by themselves, using their own close button where possible, and pages left frozen by a popup (including one hidden by another blocker) scroll again. Popups you open yourself are left alone, and so are sign-in, payment, cart, age, region and subscription prompts. Cookie notices that are merely in the way (bars and corner boxes) are hidden without answering them; ones that cover the page or keep it from scrolling are left for you to answer. When in doubt, it does nothing.
- **Text** is left as the site made it unless you choose Helvetica, bold, or both. Icon fonts (Material Icons/Symbols, Font Awesome, Glyphicons) are left alone so icons don't turn into words.

Autoplay and modal dialogs can also be allowed on a site just until the browser is restarted.

Settings for a site include its subdomains. A subdomain can have settings of its own, which only replace the ones you change; the rest still come from the main site.

## Using it

- The popover lists the site you're on first (marked "This Site"), then every other site you've added, newest first. Click a site to expand it and change its settings; click it again, or press the up arrow key, to collapse it.
- Changing a setting adds the site to the list, where it stays until you click "Remove This Site". (A site that's only allowed until restart leaves the list by itself when the browser restarts.)
- Font changes apply instantly to open tabs. For the rest, "Refresh the Page" appears below the settings whenever the page you're on was loaded with different ones.
- The gear button opens the settings page, with the number of sites and overrides, backups, and the version. Export saves a .txt file with all of your sites to your downloads folder. Import merges a backup into your list (sites in both take the backup's settings). The Back button or the left arrow key takes you back.
- Right-click a video or audio player for "Play Media" / "Pause Media", even if something is covering it.

Unwanted dialogs are recognized by their English wording and by the services that make them, so some will get through, especially in other languages. If something you need doesn't open on a site, set Modal Dialogs to "Allowed until restart" there and refresh the page. Some carousels move once or a few times before WebStyle can tell what's moving them.

## Installation

Unzip the extension and place the folder somewhere permanent. Navigate to chrome://extensions, enable the "Developer Mode" toggle, click the "Load Unpacked" button, and select the WebStyle folder in the filesystem dialog.

## Support

If you find a bug, please report it here on GitHub and I will try to fix it. Please be as thorough in your reporting as you can.

You're welcome to request features or changes if you're so-inclined, and I will give such requests due consideration, but just know that this extension was built first and foremost for an audience of one and I consider it feature-complete at this time.

WebStyle is available in English only, by design.

## Note

I am not a software engineer; all of the code for this project was written by Anthropic's Claude models. That said, I use all of the applications under this account regularly in my daily life, so while they're not perfect, I'm confident in their efficacy and general reliability.

## License

WebStyle is free software, licensed under the GNU General Public License, version 3 only (GPL-3.0-only). Copyright © 2026 avenged110. The full license text is in `COPYING`.
