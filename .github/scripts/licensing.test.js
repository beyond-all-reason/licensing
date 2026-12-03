// SPDX-License-Identifier: GPL-2.0-or-later
// Run: node .github/scripts/licensing.test.js [path-to-repo-with-ledgers]
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const lib = require('./licensing.js');

const here = path.resolve(__dirname, '..', '..');
const cfg = lib.loadConfig(here);

// Art detection
assert.strictEqual(lib.isArt('unitpics/armcom.png', cfg), true);
assert.strictEqual(lib.isArt('luaui/images/foo.png', cfg), true);
assert.strictEqual(lib.isArt('luaui/widgets/foo.png', cfg), true, 'art extension outside art dirs still counts');
assert.strictEqual(lib.isArt('luaui/images/tool.lua', cfg), false);
assert.strictEqual(lib.isArt('sounds/LICENSE_MANIFEST.md', cfg), false);
assert.strictEqual(lib.isArt('anims/license.txt', cfg), false);
assert.strictEqual(lib.isArt('fonts/OFL-Poppins.txt', cfg), false);
assert.strictEqual(lib.isArt('anims/icexuick_100/cursorattack.txt', cfg), true);
assert.strictEqual(lib.isArt('shaders/foo.glsl', cfg), false);
assert.strictEqual(lib.isArt('objects3d/foo.bos', cfg), false);
assert.strictEqual(lib.artTopForPath('luaui/images/x/y.png', cfg), 'luaui/images');
assert.strictEqual(lib.artTopForPath('luaui/widgets/y.png', cfg), null);

// Labels
assert.strictEqual(lib.licenseLabel('LicenseRef-BAR-CLA-1.0', cfg), 'license: BAR-CLA');
assert.strictEqual(lib.licenseLabel('CC-BY-SA-4.0', cfg), 'license: CC-BY-SA-4.0');
assert.strictEqual(lib.licenseLabel('GPL-2.0-or-later', cfg), 'license: GPL');
assert.strictEqual(lib.licenseLabel('Weird-1.0', cfg), 'license: Weird-1.0');

// Classification against synthetic ledgers
const ledgers = {
  signatures: [
    { file: 'unitpics/intent.png', github_username: 'alice', license: 'CC-BY-SA-4.0', status: 'intent', pr: 7 },
  ],
  assignments: [
    { file: 'unitpics/done.png', license: 'LicenseRef-BAR-CLA-1.0', contributor: 'Beherith', pr: 'manual-audit' },
    { file: 'sounds/wait.wav', license: '', contributor: 'Winter', status: 'awaiting_license', pr: 'manual-audit' },
    { file: 'objects3d/old.s3o', license: 'GPL-2.0-or-later', contributor: 'Floris', pr: 12 },
  ],
  flags: null,
};
const prFiles = [
  { filename: 'unitpics/new.png', status: 'added' },
  { filename: 'unitpics/done.png', status: 'modified' },
  { filename: 'sounds/wait.wav', status: 'modified' },
  { filename: 'sounds/gap.wav', status: 'modified' },
  { filename: 'objects3d/new.s3o', status: 'renamed', previous_filename: 'objects3d/old.s3o' },
  { filename: 'objects3d/moved.s3o', status: 'renamed', previous_filename: 'objects3d/nowhere.s3o' },
  { filename: 'unitpics/intent.png', status: 'added' },
  { filename: 'luarules/gadgets/x.lua', status: 'added' },
  { filename: 'anims/LICENSE_MANIFEST.md', status: 'modified' },
  { filename: 'sounds/bye.wav', status: 'removed' },
];
const c = lib.classifyPrFiles(prFiles, ledgers, cfg);
assert.deepStrictEqual(c.needsLicense, ['unitpics/new.png'], 'only added files without any record need a license');
assert.deepStrictEqual(c.licensed.map(x => [x.file, x.status]), [
  ['unitpics/done.png', 'confirmed'], ['objects3d/new.s3o', 'confirmed'], ['unitpics/intent.png', 'intent'],
]);
assert.strictEqual(c.licensed[1].renamed_from, 'objects3d/old.s3o');
assert.strictEqual(c.licensed[2].pr, 7);
assert.deepStrictEqual(c.legacy.map(x => [x.file, x.status]), [
  ['sounds/wait.wav', 'awaiting'], ['sounds/gap.wav', 'none'], ['objects3d/moved.s3o', 'none'],
]);
assert.deepStrictEqual(c.modified, ['sounds/wait.wav', 'sounds/gap.wav']);
assert.strictEqual(c.artFiles.length, 7);

const rec = lib.recordFor('unitpics/intent.png', ledgers);
assert.strictEqual(rec.status, 'intent');

// Renames touch every ledger
const renameMap = new Map([['unitpics/done.png', 'unitpics/renamed.png']]);
const rn = lib.applyRenames(renameMap, ledgers, cfg);
assert.strictEqual(rn.count, 1);
assert.deepStrictEqual(rn.tops, ['unitpics']);
assert.strictEqual(ledgers.assignments[0].file, 'unitpics/renamed.png');

// Manifest format
const md = lib.renderManifest('luaui/images', [
  { file: 'luaui/images/b.png', license: '', contributor: 'Winter', status: 'awaiting_license', pr: 'manual-audit', date: '2026-10-14T10:00:00Z' },
  { file: 'luaui/images/a.png', license: 'MIT', contributor: 'Floris', pr: 42, date: '2026-05-01', submitted_by: 'PtaQQ' },
], cfg);
assert.ok(md.includes('[legal/POLICY_PROJECT_LICENSE.md](../../legal/POLICY_PROJECT_LICENSE.md)'));
assert.ok(md.includes('| `a.png` | `MIT` | Floris (submitted by PtaQQ) | #42 | 2026-05-01 |'));
assert.ok(md.includes('| `b.png` | _awaiting license_ | Winter | manual-audit | 2026-10-14 |'));
assert.ok(md.endsWith('|\n'));

// PR license section
const secFiles = ['unitpics/a.png', 'unitpics/b.png', 'sounds/c.wav'];
const section = lib.renderLicenseSection(cfg, secFiles, 'https://example.org/r/blob/main');
assert.ok(section.includes('<!-- BAR-ALL-FILES -->'));
assert.strictEqual((section.match(/<details>/g) || []).length, 3, 'several files start collapsed');
const one = lib.renderLicenseSection(cfg, ['unitpics/a.png'], 'https://example.org/r/blob/main');
assert.ok(!one.includes('<!-- BAR-ALL-FILES -->') && one.includes('<details open>'));
const tick = (text, id, nth) => {
  let seen = 0;
  return text.replace(new RegExp('- \\[ \\] (\\*\\*[^*]+\\*\\* `' + id + '`)', 'g'), (m, rest) => (seen++ === nth ? `- [x] ${rest}` : m));
};
assert.strictEqual(lib.parseLicenseSection('no section here', cfg, 'me'), null);
let parsed = lib.parseLicenseSection('intro' + section, cfg, 'me');
assert.strictEqual(parsed.selections.size, 0);
assert.strictEqual(parsed.errors.length, 3, 'nothing ticked: every file is a problem');
parsed = lib.parseLicenseSection(tick(section, 'CC-BY-SA-4.0', 0), cfg, 'me');
assert.deepStrictEqual(parsed.errors, []);
assert.deepStrictEqual([...parsed.selections.keys()], secFiles);
assert.ok([...parsed.selections.values()].every(s => s.license === 'CC-BY-SA-4.0' && s.creditedAuthor === null));
parsed = lib.parseLicenseSection(tick(tick(section, 'CC-BY-SA-4.0', 0), 'LicenseRef-BAR-CLA-1.0', 2), cfg, 'me');
assert.strictEqual(parsed.selections.get('unitpics/b.png').license, 'LicenseRef-BAR-CLA-1.0', 'a file choice wins');
assert.strictEqual(parsed.selections.get('unitpics/a.png').license, 'CC-BY-SA-4.0');
parsed = lib.parseLicenseSection(tick(tick(section, 'CC-BY-SA-4.0', 0), 'LicenseRef-BAR-CLA-1.0', 0), cfg, 'me');
assert.deepStrictEqual(parsed.errors, [{ file: 'All new files', problem: 'more than one box ticked' }]);
parsed = lib.parseLicenseSection(tick(section, 'LicenseRef-BAR-CLA-1.0', 1), cfg, 'me');
assert.strictEqual(parsed.selections.size, 1);
assert.strictEqual(parsed.errors.length, 2, 'files left empty without an all-files choice');
const proxied = tick(section, 'CC-BY-SA-4.0', 0)
  .replace('- [ ] I am submitting this file on behalf of another person\n  Original author: `@username`',
    '- [x] I am submitting this file on behalf of another person\n  Original author: `@someone`');
parsed = lib.parseLicenseSection(proxied, cfg, 'me');
assert.strictEqual(parsed.selections.get('unitpics/a.png').creditedAuthor, 'someone');
assert.strictEqual(parsed.selections.get('unitpics/b.png').creditedAuthor, null);
const swapped = lib.withLicenseSection('My PR text\n\n<!-- BAR-LICENSE-SELECTION -->old<!-- END-BAR-LICENSE-SELECTION -->\n', section);
assert.ok(swapped.startsWith('My PR text\n\n<!-- BAR-LICENSE-SELECTION -->'));
assert.strictEqual((swapped.match(/<!-- BAR-LICENSE-SELECTION -->/g) || []).length, 1);
assert.strictEqual(lib.sectionChanged('text' + section, section), false);
assert.strictEqual(lib.sectionChanged(('text' + section).replace(/\n/g, '\r\n'), section), false, 'CRLF bodies compare equal');
assert.strictEqual(lib.sectionChanged('text', section), true);

// Derived files: suggestion, rendering, parsing
const derLedgers = { signatures: [], assignments: [
  { file: 'unitpics/armaap.dds', license: '', contributor: 'Hornet', status: 'awaiting_license' },
  { file: 'unitpics/LEGESTOR.dds', license: 'CC-BY-SA-4.0', contributor: 'Cremuss' },
  { file: 'unitpics/x/dup.png', license: 'MIT', contributor: 'A' },
  { file: 'objects3d/dup.png', license: 'MIT', contributor: 'B' },
  { file: 'sounds/a/dup2.wav', license: 'MIT', contributor: 'A' },
  { file: 'sounds/b/dup2.wav', license: 'MIT', contributor: 'B' },
], flags: null };
assert.strictEqual(lib.suggestSource('unitpics/scavengers/armaap.dds', derLedgers), 'unitpics/armaap.dds');
assert.strictEqual(lib.suggestSource('unitpics/scavengers/legestor.dds', derLedgers), 'unitpics/LEGESTOR.dds', 'name match ignores case');
assert.strictEqual(lib.suggestSource('unitpics/x/y/dup.png', derLedgers), 'unitpics/x/dup.png', 'own folder tree wins');
assert.strictEqual(lib.suggestSource('sounds/c/dup2.wav', derLedgers), null, 'ambiguous: no guess');
assert.strictEqual(lib.suggestSource('unitpics/none.png', derLedgers), null);
const derFiles = ['unitpics/scavengers/armaap.dds', 'unitpics/scavengers/legestor.dds', 'unitpics/scavengers/fresh.dds'];
const derSources = { 'unitpics/scavengers/armaap.dds': 'unitpics/armaap.dds', 'unitpics/scavengers/legestor.dds': 'unitpics/LEGESTOR.dds' };
const derSec = lib.renderLicenseSection(cfg, derFiles, 'https://example.org/r/blob/main', { sources: derSources });
assert.ok(derSec.includes('- [ ] Derived from `unitpics/armaap.dds`'));
assert.ok(derSec.includes('- [ ] Derived from `path/to/source-file`'));
const bulkDerived = derSec.replace('- [ ] **Derived from existing files**', '- [x] **Derived from existing files**');
parsed = lib.parseLicenseSection(bulkDerived, cfg, 'me');
assert.deepStrictEqual(parsed.errors, [{ file: 'unitpics/scavengers/fresh.dds', problem: 'derived, but no source file named' }]);
assert.deepStrictEqual(parsed.selections.get('unitpics/scavengers/armaap.dds'), { license: null, creditedAuthor: null, derivedFrom: 'unitpics/armaap.dds', remade: false });
parsed = lib.parseLicenseSection(tick(bulkDerived, 'LicenseRef-BAR-CLA-1.0', 3), cfg, 'me');
assert.deepStrictEqual(parsed.errors, [], 'a license on the file wins over all-files derived');
assert.strictEqual(parsed.selections.get('unitpics/scavengers/fresh.dds').license, 'LicenseRef-BAR-CLA-1.0');
parsed = lib.parseLicenseSection(tick(derSec, 'CC-BY-SA-4.0', 0).replace('- [ ] Derived from `unitpics/armaap.dds`', '- [x] Derived from `unitpics/armaap.dds`'), cfg, 'me');
assert.strictEqual(parsed.selections.get('unitpics/scavengers/armaap.dds').derivedFrom, 'unitpics/armaap.dds', 'derived on the file wins over an all-files license');
assert.strictEqual(parsed.selections.get('unitpics/scavengers/fresh.dds').license, 'CC-BY-SA-4.0');
parsed = lib.parseLicenseSection(tick(bulkDerived, 'CC-BY-SA-4.0', 0), cfg, 'me');
assert.deepStrictEqual(parsed.errors[0], { file: 'All new files', problem: 'more than one box ticked' });
const derOne = lib.renderLicenseSection(cfg, ['unitpics/scavengers/armaap.dds'], 'https://example.org/r/blob/main', { sources: derSources });
parsed = lib.parseLicenseSection(derOne.replace('- [ ] Derived from', '- [x] Derived from')
  .replace('- [ ] I am submitting', '- [x] I am submitting').replace('`@username`', '`@someone`'), cfg, 'me');
assert.strictEqual(parsed.errors.length, 1, 'derived and on behalf of someone do not mix');
parsed = lib.parseLicenseSection(derOne.replace('- [ ] Derived from `unitpics/armaap.dds`', '- [x] Derived from unitpics/other.dds'), cfg, 'me');
assert.strictEqual(parsed.selections.get('unitpics/scavengers/armaap.dds').derivedFrom, 'unitpics/other.dds', 'a typed path without backticks counts');

// Edited files: remade from scratch
const edited = [
  { file: 'bitmaps/gpl/sporetrail_xl.tga', license: 'GPL-2.0-or-later', author: 'ForbodingAngel', status: 'confirmed' },
  { file: 'objects3d/turret.s3o', license: '', author: 'FireStorm', status: 'awaiting' },
];
const edSec = lib.renderLicenseSection(cfg, [], 'https://example.org/r/blob/main', { edited });
assert.ok(edSec.includes('bitmaps/gpl/sporetrail_xl.tga — ForbodingAngel, GPL-2.0-or-later'));
assert.ok(edSec.includes('objects3d/turret.s3o — FireStorm, awaiting consent'));
assert.ok(!edSec.includes('BAR-ALL-FILES'));
parsed = lib.parseLicenseSection(edSec, cfg, 'me');
assert.deepStrictEqual(parsed, { selections: new Map(), errors: [] }, 'untouched edit blocks need nothing');
const remadeBody = edSec.replace('- [ ] **Remade from scratch**', '- [x] **Remade from scratch**');
parsed = lib.parseLicenseSection(remadeBody, cfg, 'me');
assert.deepStrictEqual(parsed.errors, [{ file: 'bitmaps/gpl/sporetrail_xl.tga', problem: 'remade: tick exactly one license' }]);
const remadeByOther = tick(remadeBody, 'CC-BY-SA-4.0', 0).replace('Made by someone else: `@username`', 'Made by someone else: `@Protar1458`');
parsed = lib.parseLicenseSection(remadeByOther, cfg, 'me');
assert.deepStrictEqual(parsed.errors, []);
assert.deepStrictEqual(parsed.selections.get('bitmaps/gpl/sporetrail_xl.tga'), { license: 'CC-BY-SA-4.0', creditedAuthor: 'Protar1458', derivedFrom: null, remade: true });
parsed = lib.parseLicenseSection(tick(remadeBody, 'CC-BY-SA-4.0', 0), cfg, 'me');
assert.strictEqual(parsed.selections.get('bitmaps/gpl/sporetrail_xl.tga').creditedAuthor, null, 'made by the PR author');
parsed = lib.parseLicenseSection(tick(edSec, 'CC-BY-SA-4.0', 1), cfg, 'me');
assert.deepStrictEqual(parsed.errors, [{ file: 'objects3d/turret.s3o', problem: 'license ticked without "Remade from scratch"' }]);

// Re-rendering keeps ticked blocks and adds new files
const firstRender = lib.renderLicenseSection(cfg, ['unitpics/a.png', 'unitpics/b.png'], 'https://example.org/r/blob/main', { edited });
const userTicked = 'Body' + tick(firstRender, 'LicenseRef-BAR-CLA-1.0', 2).replace('- [ ] **Remade from scratch**', '- [x] **Remade from scratch**');
const rerender = lib.renderLicenseSection(cfg, ['unitpics/a.png', 'unitpics/b.png', 'unitpics/c.png'], 'https://example.org/r/blob/main', { edited, previous: userTicked });
parsed = lib.parseLicenseSection(rerender, cfg, 'me');
assert.strictEqual(parsed.selections.get('unitpics/b.png').license, 'LicenseRef-BAR-CLA-1.0', 'ticked file block kept');
assert.ok(rerender.includes('<!-- BAR-FILE-BLOCK file="unitpics/c.png" -->'));
assert.ok(rerender.includes('**All new files (3)**'));
assert.ok(/- \[x\] \*\*Remade from scratch\*\*/.test(rerender), 'ticked edit block kept');
assert.strictEqual(lib.sectionChanged(userTicked, lib.renderLicenseSection(cfg, ['unitpics/a.png', 'unitpics/b.png'], 'https://example.org/r/blob/main', { edited, previous: userTicked })), false, 'same files: no rewrite');

// Derived intents count as covered even when the source awaits consent
const covLedgers = { signatures: [{ file: 'unitpics/scavengers/armaap.dds', license: '', github_username: 'me', status: 'intent', pr: 9, derived_from: 'unitpics/armaap.dds' }], assignments: derLedgers.assignments, flags: null };
const cov = lib.classifyPrFiles([{ filename: 'unitpics/scavengers/armaap.dds', status: 'added' }, { filename: 'unitpics/armaap.dds', status: 'modified' }], covLedgers, cfg);
assert.deepStrictEqual(cov.needsLicense, []);
assert.strictEqual(cov.licensed[0].derived_from, 'unitpics/armaap.dds');
assert.deepStrictEqual(cov.edited.map(e => [e.file, e.status, e.author]), [['unitpics/armaap.dds', 'awaiting', 'Hornet']]);
const mdDerived = lib.renderManifest('unitpics', [{ file: 'unitpics/scavengers/armaap.dds', license: '', contributor: 'Hornet', modified_by: 'Egzothicki', status: 'awaiting_license', pr: 9, date: '2026-12-03' }], cfg);
assert.ok(mdDerived.includes('| `scavengers/armaap.dds` | _awaiting license_ | Hornet (modified by Egzothicki) | #9 | 2026-12-03 |'));

// Consent helpers
assert.deepStrictEqual(lib.ledgerNamesFor('PtaQQ', cfg), ['PtaQQ', 'PtaQ']);
assert.deepStrictEqual(lib.ledgerNamesFor('nobody', cfg), ['nobody']);
assert.deepStrictEqual(lib.parseConsentChoice('/confirm-license cla', cfg), { license: 'LicenseRef-BAR-CLA-1.0', missing: false });
assert.deepStrictEqual(lib.parseConsentChoice('/confirm-license CC-BY-SA-4.0', cfg), { license: 'CC-BY-SA-4.0', missing: false });
assert.deepStrictEqual(lib.parseConsentChoice('/confirm-license', cfg), { license: null, missing: true });
assert.deepStrictEqual(lib.parseConsentChoice('/confirm-license mit', cfg), { license: null, missing: false });
assert.strictEqual(lib.parseConsentChoice('thanks', cfg), null);
assert.strictEqual(lib.consentAlias('LicenseRef-BAR-CLA-1.0'), 'cla');
assert.strictEqual(lib.consentAlias('CC-BY-SA-4.0'), 'cc-by-sa');
assert.strictEqual(lib.consentAlias('MIT'), 'MIT');
const choiceLines = lib.consentChoiceLines(cfg, 'https://example.org/r/blob/main');
assert.strictEqual(choiceLines.length, cfg.pr_choices.length);
assert.ok(choiceLines[0].startsWith('- `/confirm-license cla` — **BAR Project License (CLA)**: '));
assert.ok(choiceLines[0].endsWith('([details](https://example.org/r/blob/main/legal/CLA_SUMMARY.md))'));
for (const line of choiceLines) {
  const word = line.match(/confirm-license (\S+)`/)[1];
  assert.ok(lib.parseConsentChoice(`/confirm-license ${word}`, cfg).license, `${word} must parse`);
}
const consentLedgers = {
  signatures: [],
  assignments: [
    { file: 'unitpics/a.png', license: '', contributor: 'PtaQ', status: 'awaiting_license', pr: 'manual-audit', date: '2026-09-01' },
    { file: 'unitpics/b.png', license: '', contributor: 'ptaqq', status: 'awaiting_license', pr: 'manual-audit', date: '2026-09-01' },
    { file: 'unitpics/c.png', license: 'MIT', contributor: 'PtaQ', pr: 3, date: '2026-09-01' },
    { file: 'unitpics/d.png', license: '', contributor: 'Someone', status: 'awaiting_license', pr: 'manual-audit', date: '2026-09-01' },
  ],
  flags: null,
};
const mine = lib.awaitingRowsFor('PtaQQ', consentLedgers, cfg);
assert.deepStrictEqual(mine.map(r => r.file), ['unitpics/a.png', 'unitpics/b.png']);
assert.strictEqual(lib.applyConsent(mine, 'CC-BY-SA-4.0', 'consent-issue', 77, '2026-11-06'), 2);
assert.deepStrictEqual(consentLedgers.assignments[0], { file: 'unitpics/a.png', license: 'CC-BY-SA-4.0', contributor: 'PtaQ', pr: 77, date: '2026-11-06', source: 'consent-issue' });
assert.strictEqual(lib.awaitingRowsFor('PtaQQ', consentLedgers, cfg).length, 0);
assert.strictEqual(lib.ledgerNameFor('ptaqq', cfg), 'PtaQ', 'mapped login resolves to the ledger name');
assert.strictEqual(lib.ledgerNameFor('nobody', cfg), 'nobody', 'unmapped login is its own ledger name');

// Per-repository overrides
{
  const os = require('os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lic-'));
  fs.mkdirSync(path.join(dir, '.github'));
  fs.writeFileSync(path.join(dir, '.github', 'licensing.json'), JSON.stringify({
    pr_choices: ['A'], licenses: { A: { name: 'A' } },
    overrides: { 'org/private': { pr_choices: ['A', 'B'], licenses: { B: { name: 'B', label: 'license: B' } }, bot: { name: 'Private Bot' } } },
  }));
  const saved = process.env.GITHUB_REPOSITORY;
  process.env.GITHUB_REPOSITORY = 'org/public';
  const pub = lib.loadConfig(dir);
  assert.deepStrictEqual(pub.pr_choices, ['A']);
  assert.strictEqual(pub.bot.name, 'BAR CLA Bot');
  process.env.GITHUB_REPOSITORY = 'org/private';
  const priv = lib.loadConfig(dir);
  assert.deepStrictEqual(priv.pr_choices, ['A', 'B']);
  assert.strictEqual(priv.licenses.A.name, 'A');
  assert.strictEqual(priv.licenses.B.label, 'license: B');
  assert.strictEqual(priv.bot.name, 'Private Bot');
  assert.strictEqual(priv.overrides, undefined);
  if (saved === undefined) delete process.env.GITHUB_REPOSITORY; else process.env.GITHUB_REPOSITORY = saved;
  fs.rmSync(dir, { recursive: true });
}

// Optional parity check: regenerate manifests from a real ledger and diff against disk
const target = process.argv[2];
if (target) {
  const tcfg = lib.loadConfig(path.resolve(target));
  const led = lib.loadLedgers(tcfg);
  let mismatches = 0;
  for (const top of tcfg.art_dirs) {
    const p = path.join(tcfg.root, top, 'LICENSE_MANIFEST.md');
    if (!fs.existsSync(p)) continue;
    const entries = led.assignments.filter(e => lib.artTopForPath(e.file, tcfg) === top);
    const want = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
    const got = lib.renderManifest(top, entries, tcfg);
    if (want !== got) {
      mismatches++;
      const w = want.split('\n'), g = got.split('\n');
      const i = w.findIndex((l, k) => l !== g[k]);
      console.log(`MISMATCH ${top}: line ${i + 1}\n  disk: ${w[i]}\n  lib : ${g[i]}`);
    }
  }
  console.log(`manifest parity against ${target}: ${mismatches} mismatching manifest(s)`);
  assert.strictEqual(mismatches, 0);
}

console.log('licensing.js: all tests passed');
