// Builds the site from the templates in src/ and src/strings.json, in English and Spanish:
// the home page, one page per topic (how, try, connect, status, who, integrations, agent, attacks, next) and the owner page.
// The home page is short on purpose: one sentence, one small demo, and links. The detail lives on the topic pages.
// Numbers that would go stale are not typed into the text: `[[name]]` in a string is filled from the repository
// (vector files, package versions, the recorded attack battery) and from src/facts.json.
// No dependencies: run `node build.mjs` and commit the output.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const here = new URL(".", import.meta.url);
const read = (name) => readFileSync(new URL(`src/${name}`, here), "utf8");
const strings = JSON.parse(readFileSync(new URL("src/strings.json", here), "utf8"));

// Each page is a list of the sections of src/template.html, named by the class after "wrap"
// (or "hero"). `nav` is the key of its label in strings.nav and of its summary in strings.dir.
const PAGES = [
  { file: "index", sections: ["hero", "twice", "outcomes", "stack", "close"] },
  { file: "try", nav: "try", sections: ["live", "cheat"] },
  { file: "who", nav: "who", sections: ["who", "compare"] },
  { file: "how", nav: "how", sections: ["how", "principles"] },
  { file: "integrations", nav: "connected", sections: ["connected"] },
  { file: "agent", nav: "agent", sections: ["wallets"] },
  { file: "connect", nav: "start", sections: ["start"] },
  { file: "status", nav: "status", sections: ["status"] },
  { file: "attacks", nav: "attacks", sections: ["attacks"] },
  { file: "next", nav: "next", sections: ["next"] },
];

// ---- facts read from the repository, so the pages cannot disagree with it
const repo = (path) => readFileSync(new URL(`../../${path}`, here), "utf8");
const version = (path) => JSON.parse(repo(path)).version;
const verdictVectors = JSON.parse(repo("vectors/kyp-verdict-0.json"));
const reportVectors = JSON.parse(repo("vectors/kyp-incidents-0.json"));
const attacks = JSON.parse(read("attacks.json"));
const counted = JSON.parse(read("facts.json"));
const isAttack = (row) => row.group !== "control";
const FACTS = {
  verdictVectors: verdictVectors.canonicalization.length + verdictVectors.cases.length,
  reportVectors: reportVectors.cases.length,
  attacks: attacks.filter(isAttack).length,
  attacksOk: attacks.filter((r) => isAttack(r) && r.ok).length,
  controls: attacks.filter((r) => !isAttack(r)).length,
  controlsOk: attacks.filter((r) => !isAttack(r) && r.ok).length,
  protocolVersion: version("packages/kyp/package.json"),
  agentVersion: version("packages/agent/package.json"),
  mppVersion: version("packages/mpp/package.json"),
  evaluatorVersion: version("apps/evaluator-mcp/package.json"),
  pyVersion: /^version = "([^"]+)"/m.exec(repo("implementations/python/pyproject.toml"))[1],
  contractTests: counted.contractTests,
};
FACTS.vectors = FACTS.verdictVectors + FACTS.reportVectors;
const thousands = (n, lang) => String(n).replace(/\B(?=(\d{3})+$)/g, lang === "es" ? "." : ",");
const fact = (name, lang) => {
  if (name === "tests") return thousands(counted.tests, lang);
  if (!(name in FACTS)) throw new Error(`Unknown fact [[${name}]]`);
  return String(FACTS[name]);
};

const escapeHtml = (value) =>
  String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function lookup(tree, path) {
  const value = path.split(".").reduce((node, key) => (node == null ? undefined : node[key]), tree);
  if (typeof value !== "string") throw new Error(`Missing string "${path}" for "${tree.lang}"`);
  return value;
}

// JSON inside a script tag: only "<" needs escaping to keep it from closing the tag.
const embed = (value) => JSON.stringify(value).replace(/</g, "\\u003c");

/** `raw` values are trusted markup or JSON built here; everything else is escaped text from strings.json. */
function render(template, tree, raw = {}) {
  const json = { demoJson: embed(tree.demoData), ownerJson: embed(tree.owner.js), benchJson: embed(tree.bench.js), ...raw };
  return template
    .replace(/\{\{([\w.]+)\}\}/g, (_, path) => json[path] ?? escapeHtml(lookup(tree, path)))
    .replace(/\[\[(\w+)\]\]/g, (_, name) => fact(name, tree.lang));
}

// Split the one template into head, sections and tail.
const template = read("template.html");
// The verdict desk: whole on the "Try it" page, reduced to the picker, the track and the answer on the home page.
const desk = read("desk.html");
const [head, rest] = template.split(/(?<=<main id="main">\r?\n)/);
const [body, tail] = rest.split(/(?= {4}<\/main>)/);
const sections = new Map();
for (const html of body.split(/(?<= {6}<\/section>\r?\n)\r?\n?/)) {
  const name = /<section class="(?:wrap )?([\w-]+)"/.exec(html)?.[1];
  if (!name) throw new Error("A block of the template is not a section");
  sections.set(name, [...(sections.get(name) ?? []), html]);
}
const used = new Set(PAGES.flatMap((p) => p.sections));
for (const name of sections.keys()) if (!used.has(name)) throw new Error(`Section "${name}" is on no page`);

const DEMO = / {4}<script type="application\/json" id="kyp-demo">[^\n]*\n {4}<script type="module" src="\/app\.js"><\/script>\r?\n/;
const BENCH = / {4}<script type="application\/json" id="kyp-bench">[^\n]*\n {4}<script type="module" src="\/bench\.js"><\/script>\r?\n/;
if (!DEMO.test(tail) || !BENCH.test(tail)) throw new Error("The script tags of the template moved");

const url = (lang, file) => `${lang === "es" ? "/es" : ""}${file === "index" ? "" : `/${file}`}` || "/";

/** The recorded attack battery as table rows: what was tried, what happened without KYP and with it. */
function attackRows(tree) {
  const t = tree.atk;
  const say = (text) => t.phr[text] ?? text.replace(/^(block|hold|refused) /, (_, word) => `${t.word[word]} `);
  const kind = (text) => (/^(block|refused)/.test(text) ? "block" : /hold/.test(text) ? "hold" : "allow");
  let html = "";
  for (const group of ["store", "agent", "seller", "control"]) {
    html += `          <tbody>\n            <tr class="group"><th colspan="3" scope="colgroup">${escapeHtml(t.groups[group])}</th></tr>\n`;
    for (const row of attacks.filter((r) => r.group === group)) {
      const what = tree.lang === "en" ? row.what : t.what[row.id];
      if (typeof what !== "string") throw new Error(`No "${tree.lang}" text for the attack "${row.id}"`);
      if (!row.ok) throw new Error(`The recorded battery has a failing row: ${row.id}`);
      html += `            <tr><th scope="row">${escapeHtml(what)}</th><td class="off" data-l="${escapeHtml(t.c2)}: ">${escapeHtml(say(row.without))}</td><td class="${kind(row.withKyp)}" data-l="${escapeHtml(t.c3)}: ">${escapeHtml(say(row.withKyp))}</td></tr>\n`;
    }
    html += "          </tbody>\n";
  }
  return html;
}

/** The "What exists" table: `[what, state, "on" | "draft"]` per row. */
const statusRows = (tree) =>
  tree.st.rows.map(([what, state, dot]) => `          <tr><td>${escapeHtml(what)}</td><td><span class="dot ${dot === "draft" ? "draft" : "on"}"></span>${escapeHtml(state)}</td></tr>\n`).join("");

/** The "What it opens" list: `[title, what it opens, what exists today, what is only direction]` per row. */
const nextRows = (tree) =>
  tree.nx.rows
    .map(
      ([title, text, exists, direction]) =>
        `          <li><h3>${escapeHtml(title)}</h3><p>${escapeHtml(text)}</p><div class="proof"><p><span class="tag on">${escapeHtml(tree.nx.exists)}</span> ${escapeHtml(exists)}</p><p><span class="tag draft">${escapeHtml(tree.nx.direction)}</span> ${escapeHtml(direction)}</p></div></li>\n`,
    )
    .join("");

function page(def, tree) {
  const { lang } = tree;
  const blocks = def.sections.flatMap((name) => {
    const found = sections.get(name);
    if (!found) throw new Error(`No section "${name}" in the template`);
    return found;
  });
  const small = def.sections.includes("hero");
  let main = blocks.join("\n").replace("{{desk}}", () => (small ? desk.replace('class="desk"', 'class="desk mini"') : desk));
  // A topic page opens with its own heading: the first h2 becomes the h1.
  if (def.nav) main = main.replace(/<h2>([\s\S]*?)<\/h2>/, '<h1 class="title">$1</h1>');
  let end = tail;
  if (!def.sections.includes("hero") && !def.sections.includes("live")) end = end.replace(DEMO, "");
  if (!def.sections.includes("connected")) end = end.replace(BENCH, "");

  const raw = {
    "page.title": escapeHtml(def.nav ? `KYP: ${lookup(tree, `nav.${def.nav}`)}` : "KYP: Know Your Payment"),
    "page.description": escapeHtml(def.nav ? lookup(tree, `dir.${def.nav}`) : lookup(tree, "meta.description")),
    "page.path": url(lang, def.file),
    "page.en": url("en", def.file),
    "page.es": url("es", def.file),
    "page.other": url(lang === "es" ? "en" : "es", def.file),
    attacksRows: def.sections.includes("attacks") ? attackRows(tree) : "",
    statusRows: def.sections.includes("status") ? statusRows(tree) : "",
    nextRows: def.sections.includes("next") ? nextRows(tree) : "",
  };
  raw["cur.home"] = def.file === "index" ? ' aria-current="page"' : "";
  for (const other of PAGES.filter((p) => p.nav)) {
    raw[`href.${other.nav}`] = url(lang, other.file);
    raw[`cur.${other.nav}`] = other === def ? ' aria-current="page"' : "";
  }
  return render(head + main + end, tree, raw);
}

mkdirSync(new URL("es/", here), { recursive: true });
for (const def of PAGES) {
  writeFileSync(new URL(`${def.file}.html`, here), page(def, strings.en));
  writeFileSync(new URL(`es/${def.file}.html`, here), page(def, strings.es));
}
const owner = read("owner.html");
writeFileSync(new URL("owner.html", here), render(owner, strings.en));
writeFileSync(new URL("es/owner.html", here), render(owner, strings.es));
console.log(`built ${PAGES.map((p) => p.file).join(", ")} and owner, each in English and Spanish`);
