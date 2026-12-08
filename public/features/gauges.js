/* The cluster's processor, memory and storage as three gauges: on the desktop and in the Health check. */

export function overallBars(c, nodeCount) {
  // Whole numbers from 10 GB up, so the amount fits on one line under a gauge.
  const size = (n) => (n >= 1024 ? `${(n / 1024).toFixed(1)} TB` : n >= 10 ? `${Math.round(n)} GB` : `${Math.round(n * 10) / 10} GB`);
  // A half-circle gauge each. The arc turns the look's warning colour from 80% and its alert colour from 95%.
  const gauge = (label, value, pct) => {
    const p = Math.max(0, Math.min(Math.round(pct), 100));
    const level = p >= 95 ? "bad" : p >= 80 ? "warn" : "";
    return `<div class="gauge ${level}" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${p}" aria-label="${label}, ${p}%, ${value}">
      <svg viewBox="0 0 100 56" aria-hidden="true"><path class="track" d="M8 50 A42 42 0 0 1 92 50" pathLength="100"/><path class="fill" d="M8 50 A42 42 0 0 1 92 50" pathLength="100" stroke-dasharray="${p} 100"/></svg>
      <b>${p}%</b><span>${label}</span><small>${value}</small></div>`;
  };
  return `<div class="overall" aria-label="${nodeCount === 1 ? "This node" : "Whole cluster"}">
    ${gauge("Processor", `${c.cores} cores`, c.cpuPct)}
    ${gauge("Memory", `${size(c.memUsedGb)} of ${size(c.memTotalGb)}`, c.memPct)}
    ${gauge("Storage", `${size(c.diskUsedGb)} of ${size(c.diskTotalGb)}`, c.diskPct)}
  </div>`;
}
