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
> 2. Press "Import the 10 most recent", or "All": your first match opens on FACEIT.
> 3. Click "Watch demo", as you always do. Untraded takes the demo, and the next match opens.
>
> After that, the icon counts the matches that wait. Turn on "Always send" if you like, and a click on "Watch demo" is all it takes, at any time.
>
> No 250 MB file on your disk, no form to fill in.
>
> You stay in control: the extension never clicks for you, never touches FACEIT's checks, and leaves your other downloads alone. If Untraded refuses a demo when you click, your browser simply downloads it.
>
> Works with app.untraded.gg and with your own Untraded instance. An Untraded account is required.
>
> Free software (AGPL): https://github.com/untraded/untraded. Not affiliated with, or endorsed by, FACEIT or Valve.

## Description, French

> Importe tes matchs FACEIT dans Untraded, le coach CS2 open source, en un clic par match.
>
> Comment ça marche :
> 1. Relie l'extension à ton compte Untraded.
> 2. Appuie sur « Importer les 10 plus récents », ou « Tous » : ton premier match s'ouvre sur FACEIT.
> 3. Clique sur « Watch demo », comme d'habitude. Untraded prend la démo, et le match suivant s'ouvre.
>
> Ensuite, l'icône compte les matchs qui attendent. Active « Toujours envoyer » si tu veux : un clic sur « Watch demo » suffit alors, à tout moment.
>
> Ni fichier de 250 Mo sur ton disque, ni formulaire à remplir.
>
> Tu gardes la main : l'extension ne clique jamais à ta place, ne touche pas aux vérifications de FACEIT et laisse tes autres téléchargements tranquilles. Si Untraded refuse une démo quand tu cliques, ton navigateur la télécharge normalement.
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
| `storage` | Keeps the link with the user's Untraded account, the light or dark theme shown there, the "Always send" setting, the progress of an import (with the map numbers of a best-of-three), the result of the last import and its last message, the demos sent until the server has them, the address of a site just left, the matches still to import and those to leave for last (skipped, or with an unusable demo). |
| `alarms` | Checks every 30 seconds whether the server is ready for the next demo during an import, and for up to 15 minutes after a demo was sent whether the server received it. Outside an import, asks the user's Untraded instance every 30 minutes for the matches still to import, to count them on the icon. |
| `scripting` | Adds a script, shipped in the package, to the pages of the Untraded instance the user links: one they host themselves and have allowed, or one already open at installation. It links the account, lets the site's own "Import my matches" button start an import, and reads whether the site shows its light or dark theme. No other script is injected. |
| Host permissions | app.untraded.gg: the service the extension talks to, and whose light or dark theme it follows. www.faceit.com: shows a status box telling the user what to click; page content is not read, only the page's address, to recognise the match, and it is not sent anywhere. Optional hosts: Untraded can be self-hosted at any address; the user types it and is asked for that one host only. |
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
> What it sends: the token of your Untraded account, to identify you, with each request. It asks which matches are still to import: every 30 minutes, when the browser starts, when you link or update the extension, when you open it or your instance's page starts an import, during an import and, if you turned on "Always send", when you open a FACEIT match page. It asks what became of a demo sent: every 30 seconds, for 15 minutes at most, and when the browser starts. If your instance has no encryption, it asks for both only during an import and when you open the extension. And, when you download a FACEIT demo during an import (or at any time, if you turn on "Always send"), the temporary link of that demo, so that Untraded can fetch it. The demo is then handled under your Untraded instance's own privacy terms. To know which matches are still to import, that instance asks FACEIT for your recent matches, by your Steam ID, if you agreed to it there.
>
> What it keeps, in your browser only: the address of the instance, the token, the light or dark theme shown there, whether you turned on "Always send", the progress of the current import, how the last one ended, the last message shown on FACEIT's pages, the demos sent (file name and result, erased after a day), and the matches still to import, those you skipped and those whose demo was unusable (FACEIT match identifiers). Demo links are never stored. Unlinking erases all of this but the address of the site you left, kept until you close the message about it; removing the extension erases everything.
>
> What it does not do: it does not read FACEIT's pages, cookies or account: only the address of a FACEIT page, to recognise a match, which is neither kept nor sent; it does not look at your other downloads beyond checking, from their address and the page they come from, that they are not FACEIT demos; no analytics, no advertising, no sale of data.
>
> The use of information received from Google APIs will adhere to the Chrome Web Store User Data Policy, including the Limited Use requirements.
>
> Questions: https://github.com/untraded/untraded/issues

## Privacy statement, French

> **Untraded : import des démos FACEIT — vie privée**
>
> L'extension n'envoie des données qu'à un seul endroit : l'instance d'Untraded à laquelle tu la relies (app.untraded.gg, ou la tienne).
>
> Ce qu'elle envoie : le jeton de ton compte Untraded, pour t'identifier, à chaque demande. Elle demande quels matchs il reste à importer : toutes les 30 minutes, au démarrage du navigateur, quand tu relies ou mets à jour l'extension, quand tu l'ouvres ou que la page de ton instance lance un import, pendant un import et, si tu as activé « Toujours envoyer », quand tu ouvres la page d'un match FACEIT. Elle demande ce qu'est devenue une démo envoyée : toutes les 30 secondes, pendant 15 minutes au plus, et au démarrage du navigateur. Si ton instance n'a pas de chiffrement, elle ne demande l'un et l'autre que pendant un import et quand tu ouvres l'extension. Et, quand tu télécharges une démo FACEIT pendant un import (ou à tout moment, si tu actives « Toujours envoyer »), le lien temporaire de cette démo, pour qu'Untraded la récupère. La démo suit ensuite les règles de vie privée de ton instance d'Untraded. Pour savoir quels matchs il reste à importer, cette instance demande à FACEIT tes matchs récents, par ton identifiant Steam, si tu l'as accepté sur le site.
>
> Ce qu'elle garde, dans ton navigateur seulement : l'adresse de l'instance, le jeton, le thème clair ou sombre qui y est affiché, ton choix pour « Toujours envoyer », l'avancée de l'import en cours, la fin du dernier, le dernier message affiché sur les pages FACEIT, les démos envoyées (nom du fichier et résultat, effacées après un jour), et les matchs qu'il reste à importer, ceux que tu as passés et ceux dont la démo était inutilisable (identifiants de matchs FACEIT). Les liens des démos ne sont jamais gardés. Délier l'extension efface tout cela, sauf l'adresse du site quitté, gardée jusqu'à ce que tu fermes le message à son sujet ; la retirer efface tout.
>
> Ce qu'elle ne fait pas : elle ne lit ni les pages, ni les cookies, ni le compte FACEIT : seulement l'adresse d'une page FACEIT, pour reconnaître un match, ni gardée ni envoyée ; elle ne regarde tes autres téléchargements que pour vérifier, par leur adresse et la page d'où ils viennent, que ce ne sont pas des démos FACEIT ; ni mesure d'audience, ni publicité, ni vente de données.
>
> L'usage des informations reçues des API de Google respecte le règlement du Chrome Web Store sur les données des utilisateurs, y compris ses exigences d'usage limité.
>
> Questions : https://github.com/untraded/untraded/issues
