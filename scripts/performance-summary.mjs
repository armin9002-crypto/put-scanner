import { readFile, readdir } from 'node:fs/promises';

// Summarize opt-in browser measurements without imposing machine-specific limits.
const directory = new URL('../e2e-artifacts/performance/', import.meta.url);
const labels = process.argv.slice(2);
if (!labels.length) throw new Error('Usage: node scripts/performance-summary.mjs <before-label> [after-label]');
const files = await readdir(directory);
function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return undefined;
  const middle = Math.floor(sorted.length / 2);
  return Math.round(sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2);
}

async function appScriptTime(file) {
  try {
    const profile = JSON.parse(await readFile(new URL(file.replace(/\.json$/, '.cpuprofile'), directory), 'utf8'));
    const appNodes = new Set(profile.nodes.filter(node => /\/assets\/.*\.js(?:$|\?)/.test(node.callFrame.url)).map(node => node.id));
    return profile.samples?.reduce((total, node, index) => total + (appNodes.has(node) ? profile.timeDeltas[index] / 1000 : 0), 0);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    return undefined;
  }
}

const summaries = [];
for (const label of labels) {
  for (const route of ['scanner', 'portfolio', 'options', 'watchlist', 'screener', 'pulse', 'recommendations']) {
    const selected = files.filter(file => file.startsWith(`${label}-`) && file.endsWith(`-${route}.json`));
    const samples = await Promise.all(selected.map(async file => JSON.parse(await readFile(new URL(file, directory), 'utf8'))));
    if (!samples.length) continue;
    const appScriptTimes = await Promise.all(selected.map(appScriptTime));
    const largestTasks = samples.map(sample => Math.max(0, ...sample.longTasks.filter(task => task.start >= sample.navigationStart).map(task => task.duration)));
    const requests = samples.map(sample => Object.fromEntries(Object.entries(sample.after)
      .map(([endpoint, count]) => [endpoint, count - (route === 'scanner' ? 0 : sample.before[endpoint] || 0)])
      .filter(([endpoint, count]) => count && !/^screener-\d+$/.test(endpoint))
      .sort(([a], [b]) => a.localeCompare(b))));
    const providerAttempts = samples.map(sample => sample.providerResponses?.reduce((sum, response) => sum + response.attempts, 0));
    summaries.push({
      label, route, samples: samples.length, medianNavigationMs: median(samples.map(sample => sample.mountMs)),
      minNavigationMs: Math.round(Math.min(...samples.map(sample => sample.mountMs))),
      maxNavigationMs: Math.round(Math.max(...samples.map(sample => sample.mountMs))),
      medianRefreshMs: median(samples.map(sample => sample.refreshMs)),
      medianActionMs: median(samples.map(sample => sample.actionMs)),
      medianSampledCpuMs: median(samples.map(sample => sample.cpuMs)),
      medianAppScriptMs: median(appScriptTimes),
      medianLargestTaskMs: median(largestTasks),
      medianScenarioProviderAttempts: median(providerAttempts),
      rows: samples[0].rows, requests,
    });
  }
}
console.log(JSON.stringify(summaries, null, 2));
if (labels.length === 2) {
  for (const before of summaries.filter(summary => summary.label === labels[0])) {
    const after = summaries.find(summary => summary.label === labels[1] && summary.route === before.route);
    if (!after || before.rows !== after.rows || [...before.requests, ...after.requests].some(requests => JSON.stringify(requests) !== JSON.stringify(before.requests[0]))) {
      throw new Error(`Row population or navigation request counts changed for ${before.route}`);
    }
  }
  console.error('Before/after row populations and navigation request counts match.');
}
