#!/usr/bin/env node
// Release readiness, supply-chain hygiene, external catalog scanner runner,
// and awesome-list PR draft generator for Google Antigravity plugins:
//   node ./scripts/ship.mjs [target] [--strict] [--scan] [--catalogs] [--draft-prs] [--skip-agy] [--json]
import { parseArgs } from "node:util";
import { loadCatalogRegistry, shipCheck } from "./lib/ship.mjs";

const HELP = `usage: node ./scripts/ship.mjs [repo-root | plugin-dir] [options]

  [target]        repository root or plugin payload directory (default: .)
  --strict        exit 1 on warnings as well as FAIL checks
  --scan          also run external catalog scanners (e.g. HOL plugin-scanner==3.57.0 via uvx/pipx)
  --catalogs      print curated Antigravity / AI-plugin catalogs and exit
  --draft-prs     render format-exact Markdown entries & PR checklists for matching catalogs
  --skip-agy      skip local \`agy plugin validate --strict --json\`
  --json          emit machine-readable JSON output`;

function printCatalogs(registry) {
  console.log(`Curated plugin catalogs (schema v${registry.schemaVersion}, updated ${registry.updatedAt}):\n`);
  for (const cat of registry.catalogs) {
    const gate = cat.minScore ? `gate: ${cat.scannerIds.join(", ")} >= ${cat.minScore}/100` : "gate: maintainer review";
    console.log(`- [${cat.tier}] ${cat.repo}  (${gate})`);
    console.log(`  files:  ${cat.files.join(", ")}  |  ordering: ${cat.ordering}`);
    console.log(`  format: ${cat.entryFormat}`);
    console.log(`  notes:  ${cat.notes}\n`);
  }
  console.log("Registered external scanners:");
  for (const s of registry.scanners) {
    console.log(`- ${s.id}: ${s.packageSpec} (min ${s.minScore}/100) — ${s.docsUrl}`);
  }
}

function printReport(report, { strict }) {
  console.log(`ship pre-flight: ${report.repoRoot}`);
  for (const c of report.checks) {
    console.log(`${c.pass ? "ok  " : "FAIL"}  ${c.name}${c.note ? `  (${c.note})` : ""}`);
  }
  for (const w of report.warnings) {
    console.log(`warn  ${w.name}${w.note ? `  (${w.note})` : ""}`);
  }
  for (const n of report.notes) {
    console.log(`note  ${n.name}${n.note ? `  (${n.note})` : ""}`);
  }

  for (const s of report.externalScanners) {
    if (s.findings && s.findings.length > 0) {
      console.log(`\nExternal scanner findings (${s.name}):`);
      for (const f of s.findings) {
        const loc = f.filePath ? `${f.filePath}${f.lineNumber ? `:${f.lineNumber}` : ""}` : "(repo)";
        console.log(`  [${f.severity}] ${f.ruleId}  ${loc}${f.title ? ` — ${f.title}` : ""}`);
      }
    }
  }

  if (report.drafts && report.drafts.length > 0) {
    console.log("\nCatalog submission drafts (read-only — review before opening PRs):");
    for (const p of report.drafts) {
      console.log(`\n=== ${p.displayName} (${p.pluginName}${p.version ? ` v${p.version}` : ""}) ===`);
      for (const e of p.entries) {
        const gate = e.minScore ? ` [gate >= ${e.minScore}/100]` : "";
        console.log(`\n• [${e.tier}] ${e.repo}${gate}`);
        console.log(`  Files: ${e.files.join(", ")} (${e.ordering})`);
        console.log(`  Entry: ${e.entry}`);
        if (e.bilingual.includes("zh-CN")) {
          console.log("  Note:  Also add a matching Simplified Chinese entry to README_CN.md.");
        }
        if (e.rescanHint) {
          console.log(`  Scan:  ${e.rescanHint}`);
        }
      }
    }
  }

  const ok = strict ? report.strictPass : report.pass;
  const failedCount = report.checks.filter((c) => !c.pass).length;
  console.log(
    ok
      ? `\nship: ready (${report.checks.length} check(s) passed${strict ? ", strict: 0 warnings" : ""})`
      : `\nship: blocked (${failedCount} failed check(s), ${report.warnings.length} warning(s)${strict ? ", --strict" : ""})`,
  );
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      strict: { type: "boolean", default: false },
      scan: { type: "boolean", default: false },
      catalogs: { type: "boolean", default: false },
      "draft-prs": { type: "boolean", default: false },
      "skip-agy": { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help) {
    console.log(HELP);
    return 0;
  }

  const registry = loadCatalogRegistry();
  if (values.catalogs && positionals.length === 0 && !values["draft-prs"] && !values.scan) {
    if (values.json) {
      console.log(JSON.stringify(registry, null, 2));
    } else {
      printCatalogs(registry);
    }
    return 0;
  }

  const target = positionals[0] || ".";
  const report = shipCheck(target, {
    scan: values.scan,
    skipAgy: values["skip-agy"],
    draftPrs: values["draft-prs"] || values.catalogs,
    registry,
  });

  const ok = values.strict ? report.strictPass : report.pass;
  if (values.json) {
    console.log(JSON.stringify(report, null, 2));
    return ok ? 0 : 1;
  }

  printReport(report, { strict: values.strict });
  return ok ? 0 : 1;
}

try {
  process.exit(main());
} catch (err) {
  console.error(`ship: ${err.message}`);
  process.exit(1);
}
