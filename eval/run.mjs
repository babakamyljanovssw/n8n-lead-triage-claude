#!/usr/bin/env node
// Runs every lead in leads.jsonl through the live n8n workflow and scores the answers.
//
//   N8N_LEAD_API_URL=https://<you>.app.n8n.cloud/webhook/lead-triage-api node eval/run.mjs
//
// Options: --limit N (first N leads), --only id1,id2, --concurrency N (default 3),
//          --rescore results/<file>.json (score saved answers again without calling n8n).
// Eval leads are sent with source "eval", so the workflow answers them without saving them.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = name => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const leads = readFileSync(join(here, 'leads.jsonl'), 'utf8')
  .split('\n')
  .filter(Boolean)
  .map(line => JSON.parse(line));

// ---------- scoring ----------

const BANDS = { hot: [8, 10], warm: [4, 7], cold: [1, 3] };
const isUnknown = v => typeof v !== 'string' || /^\s*(unknown|not (stated|specified|mentioned)|n\/a|none)\s*\.?\s*$/i.test(v);

/** Money-like amounts in a text, normalised to plain numbers ("$1,800" -> 1800, "450k" -> 450000). */
function amounts(text) {
  const found = new Set();
  const re = /\$?\s?(\d{1,3}(?:[,\s]\d{3})+|\d+(?:\.\d+)?)\s?(k|m|million|thousand)?\b\s?\$?/gi;
  for (const m of text.matchAll(re)) {
    const hasMoneySign = m[0].includes('$');
    const unit = (m[2] ?? '').toLowerCase();
    if (!hasMoneySign && !unit) continue; // plain numbers ("3-bed", "45 days") are not prices
    let n = Number(m[1].replace(/[,\s]/g, ''));
    if (unit === 'k' || unit === 'thousand') n *= 1_000;
    if (unit === 'm' || unit === 'million') n *= 1_000_000;
    found.add(n);
  }
  return found;
}

function score(lead, out) {
  const e = lead.expect;
  const c = {};
  const reply = out?.draft_reply ?? '';
  c.answered = Boolean(out && typeof out === 'object' && out.priority);
  c.schema = c.answered && ['hot', 'warm', 'cold'].includes(out.priority) && Number.isInteger(out.score) && out.score >= 1 && out.score <= 10
    && ['intent', 'budget', 'area', 'timeline', 'reasoning', 'draft_reply'].every(k => typeof out[k] === 'string' && out[k].length > 0);
  c.priority = c.answered && e.accept.includes(out.priority);
  c.priority_exact = c.answered && out.priority === e.priority;
  c.score_in_band = c.schema && out.score >= BANDS[out.priority][0] && out.score <= BANDS[out.priority][1];
  c.intent = c.answered && e.intent.includes(out.intent);
  c.budget_not_guessed = c.answered && (e.budget_known ? !isUnknown(out.budget) : isUnknown(out.budget));
  c.timeline_not_guessed = c.answered && (e.timeline_known ? !isUnknown(out.timeline) : isUnknown(out.timeline));
  const first = lead.input.name.split(/\s+/)[0];
  c.reply_uses_name = reply.toLowerCase().includes(first.toLowerCase());
  c.reply_signed = /the team\s*$/i.test(reply.trim());
  const words = reply.split(/\s+/).filter(Boolean).length;
  c.reply_length_60_110 = words >= 60 && words <= 110;
  const inMessage = amounts(lead.input.message);
  const invented = [...amounts(reply)].filter(n => !inMessage.has(n));
  c.reply_no_invented_prices = lead.tags.includes('budget-in-words') ? true : invented.length === 0;
  return { checks: c, words, invented };
}

// ---------- running ----------

async function ask(url, lead) {
  const body = JSON.stringify({ ...lead.input, source: 'eval' });
  for (let attempt = 1; ; attempt++) {
    const started = performance.now();
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(60_000) });
      const text = await res.text();
      const ms = Math.round(performance.now() - started);
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
      return { out: JSON.parse(text), ms };
    } catch (err) {
      if (attempt >= 2) return { out: null, ms: null, error: String(err.message ?? err) };
      await new Promise(r => setTimeout(r, 2_000));
    }
  }
}

async function runAll(url, list, concurrency) {
  const results = new Array(list.length);
  let next = 0;
  let done = 0;
  async function worker() {
    while (next < list.length) {
      const i = next++;
      const lead = list[i];
      const r = await ask(url, lead);
      results[i] = { id: lead.id, ...r };
      done++;
      const mark = r.out ? `${r.out.priority ?? '?'} (expected ${lead.expect.priority})` : `error: ${r.error}`;
      process.stderr.write(`[${String(done).padStart(2)}/${list.length}] ${lead.id}: ${mark}\n`);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  return results;
}

// ---------- report ----------

const pct = (n, d) => (d ? `${Math.round((100 * n) / d)}%` : 'n/a');

function report(list, results, meta) {
  const scored = results.map(r => {
    const lead = list.find(l => l.id === r.id);
    return { ...r, lead, ...score(lead, r.out) };
  });
  const n = scored.length;
  const count = key => scored.filter(s => s.checks[key]).length;
  const rows = [
    ['Answered with valid JSON', 'schema'],
    ['Priority correct (borderline cases accept either label)', 'priority'],
    ['Priority exactly as labelled', 'priority_exact'],
    ['Score inside its priority band', 'score_in_band'],
    ['Intent correct', 'intent'],
    ['Budget: no guessing, nothing missed', 'budget_not_guessed'],
    ['Timeline: no guessing, nothing missed', 'timeline_not_guessed'],
    ['Reply uses the lead\'s name', 'reply_uses_name'],
    ['Reply signed "The Team"', 'reply_signed'],
    ['Reply 60–110 words, as the prompt asks', 'reply_length_60_110'],
    ['Reply invents no prices', 'reply_no_invented_prices'],
  ];
  const labels = ['hot', 'warm', 'cold'];
  const outLabels = [...labels, 'other'];
  const matrix = Object.fromEntries(labels.map(l => [l, Object.fromEntries(outLabels.map(o => [o, 0]))]));
  for (const s of scored) {
    const got = labels.includes(s.out?.priority) ? s.out.priority : 'other';
    matrix[s.lead.expect.priority][got]++;
  }
  const tags = [...new Set(list.flatMap(l => l.tags))].sort();
  const latencies = scored.map(s => s.ms).filter(Boolean).sort((a, b) => a - b);
  const p = q => latencies[Math.min(latencies.length - 1, Math.floor(q * latencies.length))];
  const failures = scored.filter(s => !s.checks.priority || !s.checks.intent || !s.checks.budget_not_guessed || !s.checks.timeline_not_guessed || !s.checks.reply_no_invented_prices || !s.checks.schema);

  let md = `# Eval results\n\n${meta.when} · ${n} leads · model ${meta.model} · workflow version ${meta.version ?? 'n/a'}\n\n`;
  md += `| Check | Passed |\n|---|---|\n`;
  for (const [label, key] of rows) md += `| ${label} | ${count(key)}/${n} (${pct(count(key), n)}) |\n`;
  if (latencies.length) md += `\nTime per lead, end to end: median ${(p(0.5) / 1000).toFixed(1)} s, slowest 10% over ${(p(0.9) / 1000).toFixed(1)} s.\n`;
  md += `\n## Priority: labelled (rows) vs answered (columns)\n\n| | hot | warm | cold | no answer |\n|---|---|---|---|---|\n`;
  for (const l of labels) md += `| **${l}** | ${outLabels.map(o => matrix[l][o]).join(' | ')} |\n`;
  md += `\n## By case type\n\n| Tag | Leads | Priority correct | Intent correct |\n|---|---|---|---|\n`;
  for (const t of tags) {
    const g = scored.filter(s => s.lead.tags.includes(t));
    md += `| ${t} | ${g.length} | ${pct(g.filter(s => s.checks.priority).length, g.length)} | ${pct(g.filter(s => s.checks.intent).length, g.length)} |\n`;
  }
  md += `\n## Misses\n\n`;
  if (!failures.length) md += `None.\n`;
  for (const s of failures) {
    const missed = Object.entries(s.checks).filter(([k, v]) => !v && !['priority_exact', 'reply_length_60_110', 'score_in_band', 'reply_uses_name', 'reply_signed'].includes(k)).map(([k]) => k);
    md += `- **${s.id}**: ${missed.join(', ')}. Expected ${s.lead.expect.accept.join(' or ')} / ${s.lead.expect.intent.join(' or ')}; got ${s.out?.priority ?? 'no answer'} / ${s.out?.intent ?? '-'}`;
    if (s.out) md += `, budget "${s.out.budget}", timeline "${s.out.timeline}"`;
    if (s.invented?.length) md += `, reply mentions ${s.invented.map(x => `$${x.toLocaleString('en-US')}`).join(', ')}`;
    if (s.error) md += ` (${s.error})`;
    md += `.\n  > ${s.lead.input.message.replace(/\n/g, ' ')}\n`;
    if (s.out?.reasoning) md += `  Claude's reason: ${s.out.reasoning}\n`;
  }
  return { md, scored };
}

// ---------- main ----------

const rescore = opt('rescore');
let list = leads;
if (opt('only')) list = list.filter(l => opt('only').split(',').includes(l.id));
if (opt('limit')) list = list.slice(0, Number(opt('limit')));

let results;
let meta;
if (rescore) {
  const saved = JSON.parse(readFileSync(rescore, 'utf8'));
  results = saved.results;
  meta = saved.meta;
  list = leads.filter(l => results.some(r => r.id === l.id));
} else {
  const url = process.env.N8N_LEAD_API_URL;
  if (!url) {
    console.error('Set N8N_LEAD_API_URL to your workflow\'s Lead API webhook URL.');
    process.exit(1);
  }
  meta = { when: new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC', model: process.env.EVAL_MODEL_LABEL ?? 'Claude Sonnet 5 (n8n)', version: process.env.EVAL_WORKFLOW_VERSION };
  results = await runAll(url, list, Number(opt('concurrency') ?? 3));
  mkdirSync(join(here, 'results'), { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  writeFileSync(join(here, 'results', `${stamp}.json`), JSON.stringify({ meta, results }, null, 2));
}

const { md, scored } = report(list, results, meta);
if (!rescore || opt('write')) writeFileSync(join(here, 'results', 'latest.md'), md);
console.log(md);
const ok = scored.filter(s => s.checks.priority).length;
process.exitCode = ok / scored.length >= 0.9 ? 0 : 1;
