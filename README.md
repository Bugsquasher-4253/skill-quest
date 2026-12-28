# SKILL QUEST: find your next superpower

Gamified discovery for **real** Claude skills. Search in plain English or play a mission, and install with one copy.

**Every search is a live web search, with no database:**
1. **Gemini** reads the request ("I want to edit YouTube videos") and works out which skills fit.
2. **skills.sh** (the open skills directory) and 20 trusted GitHub repos are searched. Results are ranked by fit and by real install counts.
3. **Every result is checked**: its `SKILL.md` is fetched live from GitHub. If it doesn't exist right now, it isn't shown, so there are no broken links.

**Games**
- **The Expedition:** pick a region and a quest, choose your AI, then open a pack of 5 real skills. The cards flip to reveal their rarity, which comes from real install counts: Legendary (500k+), Epic (100k+), Rare (10k+) or Common.
- **Install Duel:** two real skills; guess which has more installs and build a streak.
- **Deck:** keep cards, earn XP, levels and badges, and get one command to install the whole deck.

**Works with any AI tool:** Claude Code, Claude.ai, Codex, Antigravity, Cursor, Gemini CLI, GitHub Copilot, Windsurf and OpenCode. Install steps use each tool's official skill folder and the open `skills` CLI (`npx skills add … -a <tool>`).

**Design:** a warm storybook look (cream paper, sage, olive, rust, ochre) with an original illustrated valley drawn in code (SVG). The opening has the "Skill Quest" letters slide in, then a small window grows into the full hero; the hero gently shrinks into a card as you scroll. Text effects follow 21st.dev patterns (Blur In, Word Pull Up, Shine Border, Parallax, Edge Blur Marquee), rebuilt in plain CSS/JS. Every animation uses composited transforms or opacity, so it holds about 60fps.

**Polish checklist applied:** one left edge per section · meta tags + preview image (`og.png`) · 60fps motion · one hue per colour scale · buttons never wrap · eased gradients · slashed zeros in code · overlapping layers fade as a group · highlights don't shift text · one set of design tokens · visible focus ring · no sideways scrolling (checked at 320px) · no thin or tiny text, all text ≥ 4.5:1 contrast · results say "More/Fewer installs", not just green/red · full-screen sections use `svh` · shadows tinted warm · hanging punctuation.

Saved skills, XP and badges stay in the visitor's browser. No login.

## Quick guide for new visitors

The first time someone opens the site, a 4-step guide appears after the opening animation: say what you want, pick your AI, install in one copy, play to discover. There's a **Skip guide** button, and Esc or a click outside also closes it. It shows only once per browser, and it's skipped when someone arrives from a shared search link. Anyone can reopen it with **Guide** (the ? icon) in the top bar or "Take the 30-second guide" in the How it works section.

## Files
| File | What it does |
|---|---|
| `index.html` | The whole website |
| `api/skills.js` | The whole backend (one Vercel function) |
| `server.js` | Local preview only |
| `vercel.json` | Gives the search function 30s on Vercel |

## Run it on your Mac
```
cd ~/skill-quest
node server.js
```
Open the link it prints (normally http://localhost:4747). **Don't double-click index.html**: a page opened as a file can't reach the search server.
Your Gemini key is read from `.env.local`, which git ignores.

## Publish on Vercel
1. Push this folder to GitHub and import it on vercel.com (**Add New → Project**). No build settings are needed.
2. In **Settings → Environment Variables**, add `GEMINI_API_KEY` with your key. Then redeploy.
3. **For the X / social preview card:** in `index.html`, change the two `/og.png` image tags to your full address (for example `https://your-site.vercel.app/og.png`). X needs a full URL to show the image.
4. Share the link. Repeat searches are cached by Vercel, so they load instantly.

Without a Gemini key the site still works; it just matches the user's literal words instead of understanding them.
