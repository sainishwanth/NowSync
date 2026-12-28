import type { Named, UpdateSet } from './contract';

export type EditorContext = {
  origin: string; connected: boolean; ambiguous: boolean; production: boolean;
  pushEnabled: boolean; notProductionSince?: string; ageSeconds?: number;
  user?: Named; scope?: Named; updateSet?: UpdateSet & { isDefault?: boolean };
};

// The status bar interprets icon syntax even in plain strings. The tooltip is
// a string, never a MarkdownString. Cut by code point, not UTF-16 code unit.
function label(name: string | undefined, limit = 72) {
  const chars = Array.from((name || '?').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '�').replaceAll('$', '＄'));
  return chars.length > limit ? chars.slice(0, limit).join('') + '…' : chars.join('');
}

export const lastKnown = 'production (last known)';

// lastProduction: some browser has called the instance production, and no connected
// one has denied it since. Without a browser that is still a warning, never a "no".
export function describe(origin: string, c: EditorContext | undefined, elapsed: number, lastProduction: boolean) {
  const instance = label(origin.split('.')[0].slice('https://'.length), 20);
  if (!c) {
    return { text: `${instance} · context unavailable` + (lastProduction ? ` · ! ${lastKnown}` : ''),
      tooltip: 'Context unavailable. Click for record actions.', warning: lastProduction };
  }
  const set = c.updateSet;
  const state = !c.connected ? 'browser not connected' : c.ambiguous ? 'browsers differ' : '';
  const warnings = [];
  if (c.production) warnings.push('production');
  else if (!c.connected && lastProduction) warnings.push(lastKnown);
  const isDefault = set?.name.trim().toLowerCase() === 'default' ? true : set?.isDefault;
  if (isDefault) warnings.push('Default');
  else if (!state && isDefault == null) warnings.push('Default?');
  if (set && set.state.toLowerCase().replaceAll('_', ' ') !== 'in progress') warnings.push('closed');
  const seconds = (c.ageSeconds ?? 0) + Math.max(0, Math.floor(elapsed / 1000));
  const age = c.ageSeconds === undefined ? 'age unknown' : seconds < 60 ? `${seconds}s ago` : `${Math.floor(seconds / 60)}m ago`;
  const summary = [instance, state || `${label(c.scope?.name, 14)} · ${label(set?.name, 18)}`];
  if (warnings.length) summary.push('! ' + warnings.join(', '));
  if (c.connected) summary.push(age);
  const details = [label(origin, 96), c.connected ? `Last reported ${age}` : state];
  if (c.ambiguous) details.push('Browsers or accounts differ. Check the browser before pushing.');
  if (!state) {
    details.push(`User: ${label(c.user?.name)}`, `Scope: ${label(c.scope?.name)}`,
      `Update set: ${label(set?.name)} (${label(set?.state)})`,
      `Default: ${isDefault == null ? 'unknown' : isDefault ? 'yes' : 'no'}`);
  }
  if (c.connected) details.push(`Treated as production: ${c.production ? 'yes' : 'no'}`);
  else if (lastProduction) details.push('Treated as production: yes (last known)');
  if (c.notProductionSince) details.push(`Marked not production since ${label(c.notProductionSince)}`);
  details.push(`Push setting: ${c.pushEnabled ? 'on' : 'off'}. Push checks again.`);
  return { text: summary.join(' · '), tooltip: details.join('\n'), warning: warnings.length > 0 };
}
