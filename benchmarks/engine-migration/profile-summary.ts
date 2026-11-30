import { readFileSync, writeFileSync } from "node:fs";

type CpuProfile = {
  nodes: { id: number; callFrame: { functionName: string; url: string } }[];
  samples: number[];
  timeDeltas: number[];
};

const input = process.argv[2];
const output = process.argv[3];
if (!input || !output) throw new Error("usage: node profile-summary.ts <cpuprofile> <out.json>");

const profile = JSON.parse(readFileSync(input, "utf8")) as CpuProfile;
const nodes = new Map(profile.nodes.map((node) => [node.id, node]));
const selfTime = new Map<string, number>();
for (let index = 0; index < profile.samples.length; index += 1) {
  const node = nodes.get(profile.samples[index]!);
  const delta = profile.timeDeltas[index] ?? 0;
  const key = `${node?.callFrame.functionName || "(anonymous)"} ${node?.callFrame.url || ""}`.trim();
  selfTime.set(key, (selfTime.get(key) ?? 0) + delta);
}
const total = [...selfTime.values()].reduce((sum, value) => sum + value, 0);
const top = [...selfTime.entries()]
  .sort((left, right) => right[1] - left[1])
  .slice(0, 25)
  .map(([name, microseconds]) => ({
    name,
    selfMs: microseconds / 1000,
    percent: total === 0 ? 0 : (microseconds / total) * 100,
  }));
writeFileSync(output, `${JSON.stringify({ totalMs: total / 1000, top }, null, 2)}\n`);
console.log(JSON.stringify({ totalMs: total / 1000, top: top.slice(0, 10) }, null, 2));
