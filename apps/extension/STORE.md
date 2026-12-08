<!--
SPDX-FileCopyrightText: 2026 The Untraded Authors
SPDX-License-Identifier: AGPL-3.0-only
-->

# Store listings

Ready to paste into addons.mozilla.org and the Chrome Web Store. The name and the summary come from `public/_locales`.

Category: "Games" (Chrome: "Games"; Firefox: "Games & Entertainment"). Licence (Firefox): GNU AGPL v3, for the code; the icons and the logo are Untraded's, all rights reserved (`TRADEMARKS.md`), and the font is IBM Plex Sans, under the SIL Open Font License: pick "Custom licence" and say all three. Website: `https://untraded.gg`. Support: `https://github.com/untraded/untraded/issues`.

## Description, English

> Import your FACEIT matches into Untraded, the open-source CS2 coach, in one click per match.
>
> How it works:
> 1. Link the extension to your Untraded account.
> 2. Press "Import the 5 oldest", or "All": your first match opens on FACEIT.
> 3. Click "Watch demo", as you always do. Untraded takes the demo, and the next match opens.
>
> No 250 MB file on your disk, no form to fill in.
>
> You stay in control: the extension never clicks for you, never touches FACEIT's checks, and leaves your other downloads alone. If Untraded refuses a demo, your browser simply downloads it.
>
> Works with app.untraded.gg and with your own Untraded instance. An Untraded account is required.
>
> Free software (AGPL): https://github.com/untraded/untraded. Not affiliated with, or endorsed by, FACEIT or Valve.

## Description, French

> Importe tes matchs FACEIT dans Untraded, le coach CS2 open source, en un clic par match.
>
> Comment ça marche :
> 1. Relie l'extension à ton compte Untraded.
> 2. Appuie sur « Importer les 5 plus anciens », ou « Tous » : ton premier match s'ouvre sur FACEIT.
> 3. Clique sur « Watch demo », comme d'habitude. Untraded prend la démo, et le match suivant s'ouvre.
>
> Ni fichier de 250 Mo sur ton disque, ni formulaire à remplir.
>
> Tu gardes la main : l'extension ne clique jamais à ta place, ne touche pas aux vérifications de FACEIT et laisse tes autres téléchargements tranquilles. Si Untraded refuse une démo, ton navigateur la télécharge normalement.
>
> Marche avec app.untraded.gg et avec ta propre instance d'Untraded. Un compte Untraded est nécessaire.
>
> Logiciel libre (AGPL) : https://github.com/untraded/untraded. Sans lien avec FACEIT ni Valve, et sans leur approbation.

## Single purpose (Chrome)

> Send the FACEIT demos a player downloads to their Untraded account.

## Permission justifications (Chrome)

| Permission | Text |
|---|---|
| `downloads` | Detects that the user started the download of a FACEIT demo, to hand its link to their Untraded account, and cancels that download once Untraded has accepted it. All other downloads are ignored. |
| `storage` | Keeps the link with the user's Untraded account, the light or dark theme shown there, the progress of an import and the matches to leave for last (skipped, or with an unusable demo). |
| `alarms` | Checks every 30 seconds whether the server is ready for the next demo during an import, and for up to 15 minutes after a demo was sent whether the server received it. |
| `scripting` | Adds the account-linking script, shipped in the package, to the pages of the Untraded instance the user links: one they host themselves and have allowed, or one already open at installation. No other script is injected. |
| Host permissions | app.untraded.gg: the service the extension talks to, and whose light or dark theme it follows. www.faceit.com: shows a status box telling the user what to click; page content is not read. Optional hosts: Untraded can be self-hosted at any address; the user types it and is asked for that one host only. |
| Remote code | No, I am not using remote code. |

## Data (Chrome: "Data usage"; Firefox: declared in the manifest)

Tick **Authentication information** (the token of the user's Untraded account) and **Website content** (the link of the demo the user downloads). Tick the three certifications: no sale, no unrelated use, no creditworthiness.

## Notes for the reviewer

> The extension needs an Untraded account (https://app.untraded.gg, sign in with Steam) and a FACEIT match. Without one, the popup's unlinked state can be seen. The source's automated bench (`apps/extension/bench`) runs whole imports on a local fake FACEIT. Not minified; build instructions in `apps/extension/README.md`.

Chrome also asks for the address of a privacy policy: publish the statement below on a page of the site first.

## Privacy statement, English

> **Untraded: FACEIT demo import — privacy**
>
> The extension sends data to one place only: the Untraded instance you link it to (app.untraded.gg, or your own).
>
> What it sends: the token of your Untraded account, to identify you; and, when you download a FACEIT demo during an import (or at any time, if you turn on "Always send"), the temporary link of that demo, so that Untraded can fetch it. The demo is then handled under your Untraded instance's own privacy terms.
>
> What it keeps, in your browser only: the address of the instance, the token, the light or dark theme shown there, and the progress of the current import and the matches you skipped or whose demo was unusable (FACEIT match identifiers). Demo links are never stored. Unlinking erases the token, the theme and that progress; removing the extension erases everything.
>
> What it does not do: it does not read FACEIT's pages, cookies or account; it does not look at your other downloads beyond checking that they are not FACEIT demos; no analytics, no advertising, no sale of data.
>
> The use of information received from Google APIs will adhere to the Chrome Web Store User Data Policy, including the Limited Use requirements.
>
> Questions: https://github.com/untraded/untraded/issues

## Privacy statement, French

> **Untraded : import des démos FACEIT — vie privée**
>
> L'extension n'envoie des données qu'à un seul endroit : l'instance d'Untraded à laquelle tu la relies (app.untraded.gg, ou la tienne).
>
> Ce qu'elle envoie : le jeton de ton compte Untraded, pour t'identifier ; et, quand tu télécharges une démo FACEIT pendant un import (ou à tout moment, si tu actives « Toujours envoyer »), le lien temporaire de cette démo, pour qu'Untraded la récupère. La démo suit ensuite les règles de vie privée de ton instance d'Untraded.
>
> Ce qu'elle garde, dans ton navigateur seulement : l'adresse de l'instance, le jeton, le thème clair ou sombre qui y est affiché, et l'avancée de l'import en cours et les matchs que tu as passés ou dont la démo était inutilisable (identifiants de matchs FACEIT). Les liens des démos ne sont jamais gardés. Délier l'extension efface le jeton, le thème et cette avancée ; la retirer efface tout.
>
> Ce qu'elle ne fait pas : elle ne lit ni les pages, ni les cookies, ni le compte FACEIT ; elle ne regarde tes autres téléchargements que pour vérifier que ce ne sont pas des démos FACEIT ; ni mesure d'audience, ni publicité, ni vente de données.
>
> L'usage des informations reçues des API de Google respecte le règlement du Chrome Web Store sur les données des utilisateurs, y compris ses exigences d'usage limité.
>
> Questions : https://github.com/untraded/untraded/issues
