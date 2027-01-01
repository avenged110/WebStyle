# WebStyle

A Chromium extension for general website modifications: It (hopefully) stops all autoplaying media, closes newsletter and coupon popups, and overrides fonts, with separate settings for each site.

- **Autoplay** is blocked everywhere by default unless you allow it on a site. Videos and audio wait until you play them yourself, and auto-advancing carousels are paused, with their own pause button where they have one. Endless animations that are out of view stand still until you scroll to them.
- **Modal dialogs** that nobody asked for are blocked everywhere by default unless you allow them on a site. Newsletter signups, coupons, notification pitches and the like are closed when they open by themselves (before you ever see them), using their own close button where possible, and pages left frozen by a popup (including one hidden by another blocker) scroll again. Popups you open yourself are left alone, and so are sign-in, payment, cart, age, region, and subscription prompts. Cookie notices that are merely in the way (banners and corner boxes) are hidden without answering them; ones that cover the page or keep it from scrolling are left for you to deal with. When in doubt, the extension does nothing.
- **Text** is left as the site made it unless you choose Helvetica, bold, or both. Icon fonts (Material Icons/Symbols, Font Awesome, Glyphicons) are left alone so icons don't turn into words.

Autoplay and modal dialogs can also be manually whitelisted on a site just until the browser is restarted.

Settings for a site include its subdomains. A subdomain can have settings of its own, which only replace the ones you change; the rest still come from the main site.

![WebStyle's popover showing a list of configured sites](README_hero_image.png)

## Using it

- The popover lists the site you're currently looking at first, then every other site you've added. Click a site to expand it and change its configuration.
- Changing a configuration adds the site to the list, where it stays until you remove it. A site that's only allowed until restart leaves the list by itself when the browser restarts.
- Font changes apply instantly for open tabs. For the others, a "Refresh the Page" button appears below the settings whenever the page you're looking at was loaded with a different configuration.
- The gear button opens the settings page where you can change the sort order and backup or restore your configuration. Export saves a .txt file with all of your configured sites to your downloads folder. Import merges a backup into your existing list (sites appearing in both take the backup's settings).
- Secondary-click a video or audio player for "Play Media" / "Pause Media," even if something is covering it.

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
