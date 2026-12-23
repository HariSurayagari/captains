# Captains

Permanent agents that live at the top of your T3 Code sidebar. Each one has a job, a face, and its own crew of threads.

![T3 Code with six pixel captains at the top of the sidebar and a dithered planet behind the composer](media/window.webp)

> **Unofficial.** Captains is a custom frontend for [T3 Code](https://github.com/pingdotgg/t3code), made by [@be_arsh](https://x.com/be_arsh). It isn't affiliated with or endorsed by T3 Tools, Inc.

You don't fork the app. T3 Code has a menu item, **View → Use Custom Frontend…**, that loads your build of the interface into the app you already have. The app and its server keep updating like normal, and one click puts the original interface back.

## What you get

- **Captains.** Give an agent one job and pin it as a tile. The threads it starts stay under it.
- **A chief of staff.** Captains can give each other work and send back the result. Ask the chief for something, and it goes to whichever captain owns that job.
- **Ready-made captains.** Start from a chief of staff, bug fixer, reviewer or changelog writer, and change what you like.
- **Drag to hand off.** Drop any thread on a captain and it joins that captain's crew.
- **18 pixel faces.** They blink, and they light up while they work.
- **Hover for the news.** What a captain is doing right now, the last thing it said, and what its crew is up to.
- **Sections.** Group threads by hand, with an icon and a color. Running threads collect under Working.
- **Routines and a calendar.** Wake a captain on a schedule and see the week ahead.
- **A Customize panel.** Big tiles, small tiles or a list. Full, compact or one-line threads. Turn off what you don't want.

| | |
| --- | --- |
| ![Hovering a captain shows its last message and its threads](media/captains.webp) | ![Making a chief of staff: ready-made captains, face, color, name, job and routine](media/new-captain.webp) |

## Install

You need [T3 Code](https://t3.codes) on desktop. Paste this into any T3 Code thread, and your agent does the rest:

```text
Install Captains for me: https://github.com/SoulSniper-V2/captains

Read install.sh first and tell me in a few lines what it does. Then run
it. It finds my T3 Code version by itself and takes a few minutes. When
it's done, give me the path it printed and the clicks that are left.
```

Or run it yourself:

```sh
curl -fsSL https://raw.githubusercontent.com/SoulSniper-V2/captains/main/install.sh | bash
```

Then, in T3 Code:

1. Open **View → Use Custom Frontend…**
2. Paste the path. It's already on your clipboard.
3. Choose **Trust and Use**.
4. For the dithered planet, pick **Moonlight** in **Settings → Appearance**.

It downloads the source of the T3 Code version you have, adds Captains and builds it into `~/t3code-captains`. If you don't have [Vite+](https://viteplus.dev/guide/), the tool T3 Code builds with, it keeps a private copy in `~/.captains` and leaves your shell alone. It also adds the Moonlight theme, unless you already have it.

**Read the code before you trust it.** A custom frontend runs with your desktop app's permissions: it can read your conversations and run commands. That goes for this one too. Everything Captains adds is in [`src`](src).

To go back, choose **View → Restore Bundled Frontend**.

### Versions

Works with v0.1.17 and newer. If a new nightly changes the same lines Captains does, the installer builds the interface from the last version that fits, and you can run it again once Captains catches up.

I've only run the installer on macOS. On Linux, add your version: `curl -fsSL https://raw.githubusercontent.com/SoulSniper-V2/captains/main/install.sh | bash -s -- 0.1.17`

### When T3 Code updates

The app updates itself. This frontend stays at the version you built, so run the installer again to catch up.

To remove everything, choose **View → Restore Bundled Frontend**, then delete `~/t3code-captains` and `~/.captains`.

## The dithered planet

That's a theme called **Moonlight**. The installer adds it for you. It works without Captains too: to get only the theme, copy it over, then pick it in Settings → Appearance.

```sh
mkdir -p ~/.t3/userdata/themes && cp theme/moonlight.* ~/.t3/userdata/themes/
```

## Make it yours

`src/captains` is the whole feature. The faces are text grids in [`sprites.ts`](src/captains/sprites.ts), so drawing a new one takes a minute. Forks and pull requests are welcome.

Known gaps: the new text is English only, and it doesn't pass T3 Code's own lint rules for translation and styling.

## Thanks

To [Julius Marminge](https://github.com/juliusmarminge), who built [custom frontends](https://github.com/pingdotgg/t3code/pull/51214), and to Theo and everyone at T3 Tools for keeping T3 Code open source.

MIT. Captains is © 2026 SoulSniper-V2. It's built on T3 Code's source, © 2026 T3 Tools Inc., so both names are in the license. See [LICENSE](LICENSE). The license covers the code, not the T3 Code name or logo.
