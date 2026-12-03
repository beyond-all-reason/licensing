// SPDX-License-Identifier: GPL-2.0-or-later
// Shared rules for the CLA bot: config, art detection, ledgers, manifests.
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const DEFAULT_CONFIG = {
  art_dirs: ['anims', 'bitmaps', 'fonts', 'icons', 'modelmaterials', 'modelmaterials_gl4',
    'music', 'objects3d', 'sidepics', 'sounds', 'unitpics', 'unittextures'],
  art_extensions: ['s3o', 'obj', 'fbx', 'dae', '3ds', 'png', 'jpg', 'jpeg', 'tga', 'dds', 'bmp',
    'gif', 'svg', 'psd', 'xcf', 'ogg', 'wav', 'mp3', 'flac', 'opus', 'bvh', 'blend', 'kra', 'spr',
    'ttf', 'otf', 'ttc'],
  code_extensions: ['glsl', 'frag', 'vert', 'glslf', 'glslv', 'bos', 'cob', 'lua', 'py'],
  doc_extensions: ['md', 'ipynb'],
  notice_stem_pattern: 'licen[cs]e|^ofl(?:$|[-_])',
  licenses: {
    'LicenseRef-BAR-CLA-1.0': { name: 'BAR Project License (CLA)', label: 'license: BAR-CLA' },
    'CC-BY-SA-4.0': { name: 'CC-BY-SA 4.0', label: 'license: CC-BY-SA-4.0' },
  },
  pr_choices: ['LicenseRef-BAR-CLA-1.0', 'CC-BY-SA-4.0'],
  ledger: {
    signatures: '.github/cla-signatures.json',
    assignments: '.github/file-license-assignments.json',
    flags: 'license_comments_flags.json',
    contributors: '.github/contributors.json',
  },
  bot: { name: 'BAR CLA Bot', email: 'cla-bot@beyondallreason.info' },
  status_context: 'BAR CLA / License Check',
  legal_dir: 'legal',
};

function loadConfig(root) {
  root = root || process.env.GITHUB_WORKSPACE || process.cwd();
  let cfg = {};
  try {
    cfg = JSON.parse(fs.readFileSync(path.join(root, '.github', 'licensing.json'), 'utf8'));
  } catch (e) { /* defaults apply */ }
  // A private mirror shares this file with the public repo; overrides keyed by
  // owner/name let it differ (extra PR choices, other bot identity).
  const slug = process.env.GITHUB_REPOSITORY || '';
  const over = (cfg.overrides && slug && cfg.overrides[slug]) || {};
  const merged = Object.assign({}, DEFAULT_CONFIG, cfg, over);
  merged.ledger = Object.assign({}, DEFAULT_CONFIG.ledger, cfg.ledger || {}, over.ledger || {});
  merged.bot = Object.assign({}, DEFAULT_CONFIG.bot, cfg.bot || {}, over.bot || {});
  merged.licenses = Object.assign({}, cfg.licenses || DEFAULT_CONFIG.licenses, over.licenses || {});
  delete merged.overrides;
  merged.root = root;
  merged._noticeRe = new RegExp(merged.notice_stem_pattern, 'i');
  merged._artDirsSorted = [...merged.art_dirs].sort((a, b) => b.length - a.length);
  return merged;
}

function extOf(file) {
  const base = path.posix.basename(file);
  const i = base.lastIndexOf('.');
  return i < 0 ? '' : base.slice(i + 1).toLowerCase();
}

function isCode(file, cfg) {
  return cfg.code_extensions.includes(extOf(file));
}

// Manifests, license notices and docs sit beside assets but are not assets.
function isNonAsset(file, cfg) {
  const ext = extOf(file);
  if (cfg.code_extensions.includes(ext) || cfg.doc_extensions.includes(ext)) return true;
  if (ext !== 'txt') return false;
  const base = path.posix.basename(file);
  return cfg._noticeRe.test(base.slice(0, base.length - 4));
}

function artTopForPath(file, cfg) {
  for (const d of cfg._artDirsSorted) {
    if (file.startsWith(d + '/')) return d;
  }
  return null;
}

function isArt(file, cfg) {
  if (isNonAsset(file, cfg)) return false;
  return cfg.art_extensions.includes(extOf(file)) || artTopForPath(file, cfg) !== null;
}

function readJson(p, fallback) {
  try {
    const txt = fs.readFileSync(p, 'utf8').replace(/^﻿/, '');
    return txt.trim() ? JSON.parse(txt) : fallback;
  } catch (e) {
    return fallback;
  }
}

function writeJson(p, data) {
  fs.writeFileSync(p, JSON.stringify(data, null, 2) + '\n');
}

function loadLedgers(cfg) {
  const r = cfg.root;
  const flagsRaw = readJson(path.join(r, cfg.ledger.flags), null);
  return {
    signatures: readJson(path.join(r, cfg.ledger.signatures), []),
    assignments: readJson(path.join(r, cfg.ledger.assignments), []),
    flags: flagsRaw && Array.isArray(flagsRaw.files) ? flagsRaw : null,
  };
}

function saveLedgers(cfg, ledgers, which) {
  const r = cfg.root;
  const all = !which;
  if (all || which.includes('signatures')) writeJson(path.join(r, cfg.ledger.signatures), ledgers.signatures);
  if (all || which.includes('assignments')) writeJson(path.join(r, cfg.ledger.assignments), ledgers.assignments);
  if ((all || which.includes('flags')) && ledgers.flags) writeJson(path.join(r, cfg.ledger.flags), ledgers.flags);
}

// Assignments ledger is authoritative; signatures hold intent for open PRs.
function recordFor(file, ledgers) {
  const a = ledgers.assignments.find(x => x.file === file);
  if (a) {
    const license = a.license || '';
    return {
      file, license, author: a.contributor || '', pr: a.pr,
      status: license ? 'confirmed' : 'awaiting', source: 'assignment',
      submitted_by: a.submitted_by || null,
    };
  }
  const s = ledgers.signatures.find(x => x.file === file);
  if (s) {
    return {
      file, license: s.license || '', author: s.github_username || '', pr: s.pr,
      status: s.status === 'confirmed' ? 'confirmed' : 'intent', source: 'signature',
      submitted_by: s.proxy_submitter || null, derived_from: s.derived_from || null,
    };
  }
  return null;
}

// Covered by a record: a license, or an open intent that follows a source file.
function covered(rec) {
  return !!rec && (!!rec.license || (rec.status === 'intent' && !!rec.derived_from));
}

// Split a PR's files (pulls.listFiles items) by what the bot must do with them.
// Only files the PR adds can be licensed by its author; edits and moves keep
// their record. Intent counts as licensed; callers check status and pr.
// `edited` lists every modified art file with its current record.
function classifyPrFiles(prFiles, ledgers, cfg) {
  const out = { artFiles: [], needsLicense: [], licensed: [], legacy: [], modified: [], edited: [] };
  for (const f of prFiles) {
    const file = f.filename;
    if (f.status === 'removed' || !isArt(file, cfg)) continue;
    out.artFiles.push(file);
    const rec = recordFor(file, ledgers);
    if (f.status === 'renamed' && f.previous_filename) {
      const old = recordFor(f.previous_filename, ledgers);
      const r = rec && rec.license ? rec : old;
      if (r && r.license) {
        out.licensed.push({ file, license: r.license, author: r.author, status: r.status, pr: r.pr, renamed_from: r === old ? f.previous_filename : undefined });
      } else {
        out.legacy.push({ file, status: r ? r.status : 'none', author: r ? r.author : '', renamed_from: f.previous_filename });
      }
      continue;
    }
    if (f.status === 'modified') {
      out.edited.push({ file, license: rec ? rec.license : '', author: rec ? rec.author : '', status: rec ? rec.status : 'none' });
    }
    if (covered(rec)) {
      out.licensed.push({ file, license: rec.license, author: rec.author, status: rec.status, pr: rec.pr, derived_from: rec.derived_from || undefined });
      continue;
    }
    if (f.status === 'modified') {
      out.modified.push(file);
      out.legacy.push({ file, status: rec ? rec.status : 'none', author: rec ? rec.author : '' });
      continue;
    }
    out.needsLicense.push(file);
  }
  return out;
}

function licenseName(id, cfg) {
  const l = cfg.licenses[id];
  return l && l.name ? l.name : id;
}

function licenseLabel(id, cfg) {
  const l = cfg.licenses[id];
  return l && l.label ? l.label : `license: ${id}`;
}

function allLicenseLabels(cfg) {
  return Object.keys(cfg.licenses).map(id => licenseLabel(id, cfg));
}

// Rewrites ledger paths for renames; returns the art tops touched.
function applyRenames(renameMap, ledgers, cfg) {
  const tops = new Set();
  let count = 0;
  const lists = [ledgers.signatures, ledgers.assignments, ledgers.flags ? ledgers.flags.files : []];
  for (const list of lists) {
    for (const e of list) {
      const dst = renameMap.get(e.file);
      if (!dst) continue;
      for (const p of [e.file, dst]) {
        const t = artTopForPath(p, cfg);
        if (t) tops.add(t);
      }
      e.file = dst;
      count++;
    }
  }
  return { count, tops: [...tops] };
}

function byFile(a, b) {
  const x = a.file || '', y = b.file || '';
  return x < y ? -1 : x > y ? 1 : 0;
}

// [display name, lowercased login] pairs from contributors.json.
function contributorMap(cfg) {
  const map = readJson(path.join(cfg.root, cfg.ledger.contributors), {});
  const out = [];
  for (const [name, info] of Object.entries(map)) {
    if (name.startsWith('_')) continue;
    const gh = typeof info === 'string' ? info : (info && info.github) || '';
    if (gh) out.push([name, gh.toLowerCase()]);
  }
  return out;
}

// Ledger names a GitHub login may answer for: its own login plus any
// display names mapped to it in contributors.json.
function ledgerNamesFor(login, cfg) {
  const names = new Set([login]);
  for (const [name, gh] of contributorMap(cfg)) if (gh === login.toLowerCase()) names.add(name);
  return [...names];
}

// Name the ledger records for a login: its mapped display name, else the login.
function ledgerNameFor(login, cfg) {
  const hit = contributorMap(cfg).find(([, gh]) => gh === (login || '').toLowerCase());
  return hit ? hit[0] : login;
}

function awaitingRowsFor(login, ledgers, cfg) {
  const names = new Set(ledgerNamesFor(login, cfg).map(n => n.toLowerCase()));
  return ledgers.assignments.filter(a => !a.license && names.has((a.contributor || '').toLowerCase()));
}

const SECTION_RE = /<!-- BAR-LICENSE-SELECTION -->([\s\S]*?)<!-- END-BAR-LICENSE-SELECTION -->/;
const ALL_FILES_RE = /<!-- BAR-ALL-FILES -->([\s\S]*?)<!-- END-BAR-ALL-FILES -->/;
const TICKED_RE = /- \[x\] \*\*[^*\n]+\*\* `([^`\n]+)`/gi;

function choiceBoxLines(cfg, docBase) {
  return cfg.pr_choices.map(id => {
    const l = cfg.licenses[id] || {};
    const doc = l.doc ? ` ([details](${docBase}/${l.doc}))` : '';
    return `- [ ] **${l.name || id}** \`${id}\` — ${l.blurb || ''}${doc}\n`;
  }).join('');
}

const SOURCE_PLACEHOLDER = 'path/to/source-file';
const BULK_DERIVED_RE = /- \[x\] \*\*Derived from existing files\*\*/i;
const DERIVED_LINE_RE = /- \[([ x])\] Derived from:?\s*`?([^`\s]+)`?/i;
const REMADE_RE = /- \[x\] \*\*Remade from scratch\*\*/i;

// Repository file a new file was most likely made from: same name, case-insensitive,
// in the file's own folder tree when several share the name.
function suggestSource(file, ledgers) {
  const base = path.posix.basename(file).toLowerCase();
  const dir = path.posix.dirname(file);
  const hits = ledgers.assignments.map(a => a.file)
    .filter(f => f !== file && path.posix.basename(f).toLowerCase() === base);
  if (hits.length <= 1) return hits[0] || null;
  const near = hits.filter(f => dir.startsWith(path.posix.dirname(f) + '/'));
  return near.length === 1 ? near[0] : null;
}

function recordNote(e) {
  if (e.license) return `${e.author || 'unknown author'}, ${e.license}`;
  if (e.status === 'awaiting') return `${e.author}, awaiting consent`;
  return 'no record yet';
}

// Ticked blocks of an earlier section, by marker, so a re-render keeps them.
function tickedBlocks(previous) {
  const m = (previous || '').replace(/\r\n/g, '\n').match(SECTION_RE);
  const out = new Map();
  if (!m) return out;
  const re = /<!-- (BAR-FILE-BLOCK|BAR-EDIT-BLOCK) file="([^"]+)" -->[\s\S]*?<!-- END-\1 file="[^"]+" -->/g;
  let b;
  while ((b = re.exec(m[1])) !== null) if (/- \[x\]/i.test(b[0])) out.set(`${b[1]}:${b[2]}`, b[0]);
  const all = m[1].match(/<!-- BAR-ALL-FILES -->[\s\S]*?<!-- END-BAR-ALL-FILES -->/);
  if (all && /- \[x\]/i.test(all[0])) out.set('BAR-ALL-FILES', all[0]);
  return out;
}

// PR-body section: a block per new file, one choice for all, a remade block per edited file.
// opts: sources (file -> suggested source), edited (classifyPrFiles().edited),
// previous (current PR body; its ticked blocks are kept).
function renderLicenseSection(cfg, files, docBase, opts = {}) {
  const boxes = choiceBoxLines(cfg, docBase);
  const edited = opts.edited || [];
  const sources = opts.sources || {};
  const keep = tickedBlocks(opts.previous);
  const several = files.length > 1;
  let out = '\n\n<!-- BAR-LICENSE-SELECTION -->\n---\n\n## \u{1F4CB} License Selection\n\n';
  if (files.length) {
    out += several
      ? '> Tick one choice under **All new files** to use it for every new file, or expand a file to choose for it alone; a choice on a file wins. Then post `/confirm-license`.\n\n'
      : '> Tick a choice for the new file below, then post `/confirm-license`.\n\n';
    out += '> A recolour, resize or edit of a file already in the repository is **derived**: it keeps that file\'s author and license.\n\n';
  }
  out += '> You retain copyright in every case.\n\n';
  if (several) {
    const fresh = `<!-- BAR-ALL-FILES -->\n**All new files (${files.length})** (tick one to use it for every file):\n${boxes}`
      + '- [ ] **Derived from existing files** — each file keeps the author and license of the file named in its block\n'
      + '<!-- END-BAR-ALL-FILES -->';
    const old = keep.get('BAR-ALL-FILES');
    out += (old ? old.replace(/\*\*All (?:new )?files \(\d+\)\*\*/, `**All new files (${files.length})**`) : fresh) + '\n\n';
  }
  for (const f of files) {
    const old = keep.get(`BAR-FILE-BLOCK:${f}`);
    if (old) { out += old + '\n\n'; continue; }
    const src = sources[f];
    out += `<!-- BAR-FILE-BLOCK file="${f}" -->\n`
      + `<details${several ? '' : ' open'}>\n`
      + `<summary><strong>${f.replace(/`/g, '\\`')}</strong></summary>\n\n`
      + `**License** (tick exactly one${several ? ', or leave empty to follow All new files' : ''}):\n${boxes}`
      + `- [ ] Derived from \`${src || SOURCE_PLACEHOLDER}\` ← ${src ? 'correct the path if it is another file' : 'replace with the file it was made from'}\n\n`
      + '**Authorship** (tick only if submitting on behalf of another person):\n'
      + '- [ ] I am submitting this file on behalf of another person\n'
      + '  Original author: `@username` ← replace with their GitHub handle\n\n'
      + '</details>\n\n'
      + `<!-- END-BAR-FILE-BLOCK file="${f}" -->\n\n`;
  }
  if (edited.length) {
    out += `### Edited existing files (${edited.length})\n\n`
      + '> Fixes and tweaks need nothing: each file keeps its recorded author and license. Expand a file only if it was remade from scratch.\n\n';
    const nested = boxes.replace(/^- /gm, '  - ');
    for (const e of edited) {
      const old = keep.get(`BAR-EDIT-BLOCK:${e.file}`);
      if (old) { out += old + '\n\n'; continue; }
      out += `<!-- BAR-EDIT-BLOCK file="${e.file}" -->\n`
        + '<details>\n'
        + `<summary>${e.file.replace(/`/g, '\\`')} — ${recordNote(e)}</summary>\n\n`
        + '- [ ] **Remade from scratch** — nothing of the old file is left; record a new author and license:\n'
        + nested
        + '\n  Made by someone else: `@username` ← replace with their GitHub handle, or leave it if you made it\n\n'
        + '</details>\n\n'
        + `<!-- END-BAR-EDIT-BLOCK file="${e.file}" -->\n\n`;
    }
  }
  return out + '<!-- END-BAR-LICENSE-SELECTION -->';
}

// Puts the section at the end of the body, replacing one already there.
function withLicenseSection(body, section) {
  return (body || '').replace(SECTION_RE, '').trimEnd() + section;
}

// True when the body has no section or one that differs from the given render.
function sectionChanged(body, section) {
  const m = (body || '').replace(/\r\n/g, '\n').match(SECTION_RE);
  return !m || m[0] !== section.trim();
}

function handleAfter(content, label) {
  const after = content.split(label)[1] || '';
  return [...after.matchAll(/@`?([A-Za-z0-9][A-Za-z0-9-]*)`?/g)].map(x => x[1]).find(h => h.toLowerCase() !== 'username') || null;
}

// Reads the ticked boxes: null without a section, else selections per file and the problems found.
// A selection is { license, creditedAuthor, derivedFrom, remade }.
function parseLicenseSection(body, cfg, prAuthor) {
  const m = (body || '').replace(/\r\n/g, '\n').match(SECTION_RE);
  if (!m) return null;
  const me = (prAuthor || '').toLowerCase();
  const ids = text => [...text.matchAll(TICKED_RE)].map(x => x[1]).filter(id => cfg.pr_choices.includes(id));
  const selections = new Map();
  const errors = [];
  const all = m[1].match(ALL_FILES_RE);
  const bulk = all ? ids(all[1]) : [];
  const bulkDerived = !!all && BULK_DERIVED_RE.test(all[1]);
  const bulkCount = bulk.length + (bulkDerived ? 1 : 0);
  if (bulkCount > 1) errors.push({ file: 'All new files', problem: 'more than one box ticked' });
  const blockRe = /<!-- BAR-FILE-BLOCK file="([^"]+)" -->([\s\S]*?)<!-- END-BAR-FILE-BLOCK file="[^"]+" -->/g;
  let block;
  while ((block = blockRe.exec(m[1])) !== null) {
    const [, file, content] = block;
    const ticked = ids(content);
    const line = content.match(DERIVED_LINE_RE);
    const derivedHere = !!line && line[1].toLowerCase() === 'x';
    if (ticked.length + (derivedHere ? 1 : 0) > 1) { errors.push({ file, problem: 'more than one box ticked' }); continue; }
    let license = ticked[0] || null;
    let derived = derivedHere;
    if (!license && !derived) {
      if (bulkCount !== 1) {
        if (bulkCount === 0) errors.push({ file, problem: 'no box ticked' });
        continue;
      }
      license = bulk[0] || null;
      derived = bulkDerived;
    }
    const proxy = /- \[x\] I am submitting this file on behalf of another person/i.test(content);
    if (derived) {
      const src = line ? line[2].replace(/^\.?\//, '') : '';
      if (!src || src === SOURCE_PLACEHOLDER) { errors.push({ file, problem: 'derived, but no source file named' }); continue; }
      if (src === file) { errors.push({ file, problem: 'a file cannot be derived from itself' }); continue; }
      if (proxy) { errors.push({ file, problem: 'a derived file keeps its source\'s author; untick "on behalf of another person"' }); continue; }
      selections.set(file, { license: null, creditedAuthor: null, derivedFrom: src, remade: false });
      continue;
    }
    let creditedAuthor = null;
    if (proxy) {
      const handle = handleAfter(content, /Original author:/i);
      if (!handle) { errors.push({ file, problem: 'proxy ticked but no original author handle filled in' }); continue; }
      if (handle.toLowerCase() === me) { errors.push({ file, problem: 'original author cannot be yourself' }); continue; }
      creditedAuthor = handle;
    }
    selections.set(file, { license, creditedAuthor, derivedFrom: null, remade: false });
  }
  const editRe = /<!-- BAR-EDIT-BLOCK file="([^"]+)" -->([\s\S]*?)<!-- END-BAR-EDIT-BLOCK file="[^"]+" -->/g;
  while ((block = editRe.exec(m[1])) !== null) {
    const [, file, content] = block;
    const ticked = ids(content);
    if (!REMADE_RE.test(content)) {
      if (ticked.length) errors.push({ file, problem: 'license ticked without "Remade from scratch"' });
      continue;
    }
    if (ticked.length !== 1) { errors.push({ file, problem: 'remade: tick exactly one license' }); continue; }
    const handle = handleAfter(content, /Made by someone else:/i);
    const creditedAuthor = handle && handle.toLowerCase() !== me ? handle : null;
    selections.set(file, { license: ticked[0], creditedAuthor, derivedFrom: null, remade: true });
  }
  return { selections, errors };
}

// Short words accepted after /confirm-license; the first one per license is shown to people.
const CONSENT_ALIASES = { cla: 'LicenseRef-BAR-CLA-1.0', 'cc-by-sa': 'CC-BY-SA-4.0', 'bar-cla': 'LicenseRef-BAR-CLA-1.0', cc: 'CC-BY-SA-4.0' };

function consentAlias(id) {
  return Object.keys(CONSENT_ALIASES).find(k => CONSENT_ALIASES[k] === id) || id;
}

// One "/confirm-license <choice>" line per pr_choice; docBase is the URL prefix of the repo root.
function consentChoiceLines(cfg, docBase) {
  return cfg.pr_choices.map(id => {
    const l = cfg.licenses[id] || {};
    const doc = l.doc ? ` ([details](${docBase}/${l.doc}))` : '';
    return `- \`/confirm-license ${consentAlias(id)}\` — **${l.name || id}**: ${l.consent_blurb || l.blurb || ''}${doc}`;
  });
}

// Resolves "/confirm-license <choice>" to a license id from pr_choices.
function parseConsentChoice(body, cfg) {
  const m = (body || '').trim().match(/^\/confirm-license(?:\s+(\S+))?\s*$/i);
  if (!m) return null;
  const arg = (m[1] || '').toLowerCase();
  if (!arg) return { license: null, missing: true };
  const id = CONSENT_ALIASES[arg] || cfg.pr_choices.find(c => c.toLowerCase() === arg) || null;
  return { license: id, missing: false };
}

// Applies one license to every awaiting row of the answering contributor.
function applyConsent(rows, license, source, ref, date) {
  for (const a of rows) {
    a.license = license;
    a.pr = ref;
    a.date = date;
    a.source = source;
    delete a.status;
  }
  return rows.length;
}

function prCell(pr) {
  if (pr === null || pr === undefined || pr === '' || pr === 0) return '';
  const s = String(pr);
  return /^\d+$/.test(s) ? `#${s}` : s;
}

// Same table the auditor writes, so either tool can regenerate a manifest.
function renderManifest(top, entries, cfg) {
  const legalPrefix = '../'.repeat(top.split('/').length);
  // Code-point order, same as Python's sorted(), so both tools emit identical files.
  const sorted = [...entries].sort((a, b) => byFile(a, b));
  const lines = [];
  lines.push(`# License Manifest — \`${top}/\``);
  lines.push('');
  lines.push('<!-- AUTO-GENERATED by the BAR License Auditor / .github/workflows/cla-check.yml on every PR merge. Do not edit by hand. -->');
  lines.push('');
  lines.push(`This file lists the recorded license, contributor, and source PR for every art asset under \`${top}/\` that has passed through the BAR CLA bot. Assets not yet processed through the CLA flow are not listed here — they fall under the project policy in [legal/POLICY_PROJECT_LICENSE.md](${legalPrefix}${cfg.legal_dir}/POLICY_PROJECT_LICENSE.md).`);
  lines.push('');
  lines.push(`Total assets recorded: **${sorted.length}**`);
  lines.push('');
  lines.push('| File | License | Contributor | PR | Date |');
  lines.push('|---|---|---|---|---|');
  for (const e of sorted) {
    const fpath = (e.file || '').replace(/\\/g, '/');
    const sub = fpath.startsWith(top + '/') ? fpath.slice(top.length + 1) : fpath;
    const lic = e.license || '';
    let contrib = e.contributor || '';
    if (e.modified_by) contrib += ` (modified by ${e.modified_by})`;
    if (e.submitted_by) contrib += ` (submitted by ${e.submitted_by})`;
    const date = (e.date || '').split('T')[0];
    let licCell = lic ? `\`${lic}\`` : '';
    if (!lic && e.status === 'awaiting_license') licCell = '_awaiting license_';
    const fileCell = sub ? `\`${sub}\`` : '';
    lines.push(`| ${fileCell} | ${licCell} | ${contrib} | ${prCell(e.pr)} | ${date} |`);
  }
  if (sorted.length === 0) lines.push('| _(no assets recorded yet)_ |  |  |  |  |');
  lines.push('');
  return lines.join('\n');
}

// True when the folder is on disk or, in a sparse checkout, in HEAD.
function topPresent(cfg, top) {
  if (fs.existsSync(path.join(cfg.root, top))) return true;
  try {
    execFileSync('git', ['-C', cfg.root, 'cat-file', '-e', `HEAD:${top}`], { stdio: 'ignore' });
    return true;
  } catch (e) {
    return false;
  }
}

// Writes manifests for the given tops (all art tops when null); skips tops
// absent from the repository or with no entries. Returns written paths relative to root.
function regenerateManifests(cfg, assignments, tops) {
  const byTop = new Map();
  for (const e of assignments) {
    const t = artTopForPath(e.file || '', cfg);
    if (!t) continue;
    if (!byTop.has(t)) byTop.set(t, []);
    byTop.get(t).push(e);
  }
  const written = [];
  const wanted = tops ? tops : cfg.art_dirs;
  for (const top of wanted) {
    if (!topPresent(cfg, top)) continue;
    const entries = byTop.get(top) || [];
    if (entries.length === 0) continue;
    const rel = path.posix.join(top, 'LICENSE_MANIFEST.md');
    fs.mkdirSync(path.join(cfg.root, top), { recursive: true });
    fs.writeFileSync(path.join(cfg.root, rel), renderManifest(top, entries, cfg));
    written.push(rel);
  }
  return written;
}

module.exports = {
  DEFAULT_CONFIG, loadConfig, extOf, isCode, isNonAsset, isArt, artTopForPath,
  readJson, writeJson, loadLedgers, saveLedgers, recordFor, covered, classifyPrFiles, suggestSource,
  licenseName, licenseLabel, allLicenseLabels, applyRenames, byFile, renderManifest, regenerateManifests,
  ledgerNamesFor, ledgerNameFor, awaitingRowsFor, parseConsentChoice, applyConsent,
  consentAlias, consentChoiceLines,
  renderLicenseSection, withLicenseSection, sectionChanged, parseLicenseSection,
};
