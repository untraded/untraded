// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The messages a source file asks for, as far as its text alone says: a key missing in both
// languages breaks nothing, and the player reads its name. A key put in a variable first, or asked
// of a translator handed over without its namespace, is not seen.

/** From the bracket at `open`, each part between its commas, and where it closes. */
function parts(text: string, open: number): { parts: string[]; end: number } {
  const found: string[] = [];
  let depth = 0;
  let start = open + 1;
  for (let i = open; i < text.length; i++) {
    const char = text[i] ?? "";
    if (char === '"' || char === "`" || char === "'") {
      for (i++; i < text.length && text[i] !== char; i++) if (text[i] === "\\") i++;
    } else if ("([{".includes(char)) depth++;
    else if (")]}".includes(char) && --depth === 0) {
      found.push(text.slice(start, i));
      return { parts: found.map((part) => part.trim()), end: i };
    } else if (char === "," && depth === 1) {
      found.push(text.slice(start, i));
      start = i + 1;
    }
  }
  return { parts: [], end: text.length };
}

const ASKED = /^(?:await )?(?:getTranslations|useTranslations)\("([\w.]+)"\)$/;

/** The translators of a file: the namespaces each name stands for in it. Not one that also stands
 * there for a translator handed over as a plain function. */
function translators(text: string): Map<string, Set<string>> {
  const names = new Map<string, Set<string>>();
  const add = (name: string | undefined, namespace: string | undefined) => {
    if (!name || !namespace || !/^\w+$/.test(name)) return;
    names.set(name, (names.get(name) ?? new Set()).add(namespace));
  };
  for (const [, name, from = ""] of text.matchAll(/const (\w+) = ([^;]+);/g))
    add(name, ASKED.exec(from.trim())?.[1]);
  for (const [, name, namespace] of text.matchAll(
    /(\w+): Awaited<\s*ReturnType<typeof getTranslations<"([\w.]+)">>\s*>/g,
  ))
    add(name, namespace);
  for (const { index } of text.matchAll(/const \[/g)) {
    const bound = parts(text, index + "const ".length);
    const from = /^\s*=\s*await Promise\.all\(\[/.exec(text.slice(bound.end + 1));
    if (!from) continue;
    const given = parts(text, bound.end + from[0].length);
    bound.parts.forEach((name, i) => {
      add(name, ASKED.exec(given.parts[i] ?? "")?.[1]);
    });
  }
  for (const [, name = ""] of text.matchAll(/(\w+): \(key: string/g)) names.delete(name);
  return names;
}

/** What `text` asks for: the namespaces it may be in, and the key, `*` for what is only known as
 * the page runs. */
export function askedKeys(text: string): { namespaces: string[]; key: string }[] {
  const asked: { namespaces: string[]; key: string }[] = [];
  for (const [name, namespaces] of translators(text)) {
    for (const call of text.matchAll(
      new RegExp(`(?<![\\w.])${name}(?:\\.(?:rich|raw|markup))?\\(`, "g"),
    )) {
      const [key = ""] = parts(text, call.index + call[0].length - 1).parts;
      // A key made by a function is not here.
      if (/\w\(/.test(key.replaceAll(/`[^`]*`/g, ""))) continue;
      for (const literal of key.matchAll(/"([^"]*)"|`([^`]*)`/g)) {
        const before = key.slice(0, literal.index).trimEnd();
        const after = key.slice(literal.index + literal[0].length).trimStart();
        // What a condition compares is not a key.
        if (!/(?:^|[?:(]|\|\|)$/.test(before) || /^[!=]==/.test(after)) continue;
        const said =
          literal[1] ?? literal[2]?.replaceAll(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, "*") ?? "";
        asked.push({ namespaces: [...namespaces], key: said });
      }
    }
  }
  return asked;
}
