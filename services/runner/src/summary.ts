import type { ReportRow } from './contract.ts';
import { costPerLead, formatUnits, parseDecimal } from './decimal.ts';

export interface Rules {
  /** Flag campaigns whose cost per lead is above this amount, e.g. "50.00". */
  cplAbove?: string;
}

export interface CampaignLine {
  campaign: string;
  spend: bigint;
  leads: bigint;
  cpl: bigint | null;
  flags: string[];
}

export interface Totals {
  spend: bigint;
  leads: bigint;
  cpl: bigint | null;
  campaigns: CampaignLine[];
}

export function summarize(rows: ReportRow[], rules: Rules = {}): Totals {
  const threshold = rules.cplAbove !== undefined ? parseDecimal(rules.cplAbove) : undefined;
  if (rules.cplAbove !== undefined && threshold === undefined) throw new Error(`Rule cplAbove "${rules.cplAbove}" is not a number.`);
  let spend = 0n;
  let leads = 0n;
  const campaigns: CampaignLine[] = rows.map((r) => {
    spend += r.spend;
    leads += r.leads;
    const cpl = costPerLead(r.spend, r.leads);
    const flags: string[] = [];
    if (r.leads === 0n && r.spend > 0n) flags.push('spend with zero leads');
    if (threshold !== undefined && cpl !== null && cpl > threshold) flags.push(`cost per lead above ${formatUnits(threshold)}`);
    return { campaign: r.campaign, spend: r.spend, leads: r.leads, cpl, flags };
  });
  campaigns.sort((a, b) => (b.spend > a.spend ? 1 : b.spend < a.spend ? -1 : a.campaign.localeCompare(b.campaign)));
  return { spend, leads, cpl: costPerLead(spend, leads), campaigns };
}

export const fmtCpl = (cpl: bigint | null) => (cpl === null ? 'N/A' : formatUnits(cpl));

/** Plain-text summary for the .txt deliverable and the Notepad view. */
export function summaryText(opts: { title: string; reportDate: string; currency: string; totals: Totals; sourceFile: string }): string {
  const { totals: t, currency: c } = opts;
  const pad = (s: string, n: number) => (s.length >= n ? s : s + ' '.repeat(n - s.length));
  const lpad = (s: string, n: number) => (s.length >= n ? s : ' '.repeat(n - s.length) + s);
  const name = Math.max(8, ...t.campaigns.map((x) => x.campaign.length));
  const lines = [
    `${opts.title} · ${opts.reportDate}`,
    '',
    `Total spend:    ${c} ${formatUnits(t.spend)}`,
    `Total leads:    ${t.leads}`,
    `Cost per lead:  ${t.cpl === null ? 'N/A (no leads)' : `${c} ${fmtCpl(t.cpl)}`}`,
    '',
    `${pad('Campaign', name)}  ${lpad('Spend', 12)}  ${lpad('Leads', 6)}  ${lpad('CPL', 9)}  Flags`,
    ...t.campaigns.map((x) => `${pad(x.campaign, name)}  ${lpad(formatUnits(x.spend), 12)}  ${lpad(String(x.leads), 6)}  ${lpad(fmtCpl(x.cpl), 9)}  ${x.flags.join('; ')}`),
    '',
    `Source: ${opts.sourceFile}`,
    'Calculated locally from the verified export. No AI was used for these numbers.',
  ];
  return lines.join('\r\n') + '\r\n';
}

/** Fill {{name}} placeholders. Unknown placeholders are an error, so a typo never reaches a client. */
export function fillTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, k: string) => {
    if (!(k in vars)) throw new Error(`Template uses {{${k}}}, which is not defined.`);
    return vars[k] as string;
  });
}

export function templateVars(opts: { reportDate: string; currency: string; totals: Totals }): Record<string, string> {
  const { totals: t } = opts;
  const flagged = t.campaigns.filter((x) => x.flags.length);
  return {
    reportDate: opts.reportDate,
    currency: opts.currency,
    totalSpend: formatUnits(t.spend),
    totalLeads: String(t.leads),
    costPerLead: fmtCpl(t.cpl),
    costPerLeadText: t.cpl === null ? 'N/A (no leads)' : `${opts.currency} ${fmtCpl(t.cpl)}`,
    campaignCount: String(t.campaigns.length),
    topCampaign: t.campaigns[0]?.campaign ?? 'n/a',
    flaggedList: flagged.length ? flagged.map((x) => `- ${x.campaign}: ${x.flags.join('; ')}`).join('\n') : '- None',
  };
}
