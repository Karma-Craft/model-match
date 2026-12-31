import type { Resource, Snapshot } from "../ports/resources.ts";

/** What the readers need of the operating system. */
export interface System {
  readonly platform: NodeJS.Platform;
  readonly readFile: (path: string) => Promise<string>;
  readonly readDir: (path: string) => Promise<readonly string[]>;
  /** The output of a command that exits with 0. */
  readonly run: (file: string, args: readonly string[]) => Promise<string>;
  /** The online logical cores. */
  readonly cores: () => number;
  /** The 1-minute load average. */
  readonly loadAverage: () => number;
}

/**
 * Reads the Resources it knows of. It leaves out each one that it can't read, or that the machine
 * doesn't have. A new Resource id needs only a new reader.
 */
export type ResourceReader = (system: System) => Promise<Snapshot>;

const GiB = 2 ** 30;
const MiB = 2 ** 20;

/** A whole number, or nothing: `Number` would read an empty text as 0. */
const whole = (text: string | undefined): number | undefined => {
  const digits = text?.trim();
  return digits && /^\d+$/.test(digits) ? Number(digits) : undefined;
};

const textOf = (reading: Promise<string>) => reading.catch(() => undefined);

const gib = (available: number, total: number): Resource => ({
  available: Math.min(Math.max(available, 0), total) / GiB,
  total: total / GiB,
  unit: "GiB",
});

/** Unified memory on macOS. A model can use only what the GPU may wire, which caps both amounts. */
export const readUnified: ResourceReader = async ({ platform, run }) => {
  if (platform !== "darwin") return {};
  const sysctl = async (key: string) => whole(await textOf(run("/usr/sbin/sysctl", ["-n", key])));
  // 0, or no such key, means that no cap is set, and macOS then wires about three quarters.
  const wired = await sysctl("iogpu.wired_limit_mb");
  const memory = wired ? undefined : await sysctl("hw.memsize");
  const total = wired ? wired * MiB : memory && memory * 0.75;
  const statistics = await textOf(run("/usr/bin/vm_stat", []));
  const count = (pattern: RegExp) => whole(statistics?.match(pattern)?.[1]);
  const pageSize = count(/page size of (\d+) bytes/);
  const pages = ["free", "inactive", "speculative", "purgeable"].map((kind) =>
    count(new RegExp(`^Pages ${kind}:\\s+(\\d+)\\.`, "m")),
  );
  if (!total || !pageSize || !pages.every((found) => found !== undefined)) return {};
  const free = pages.reduce((sum, found) => sum + found, 0) * pageSize;
  return { unified: gib(free, total) };
};

/** The cgroup v2 directories that limit this process: its own, and every one above it. */
const cgroups = async ({ readFile }: System): Promise<readonly string[]> => {
  const path = (await textOf(readFile("/proc/self/cgroup")))?.match(/^0::\/(.*)$/m)?.[1];
  if (path === undefined) return [];
  const names = path.split("/").filter(Boolean);
  return Array.from({ length: names.length + 1 }, (_, depth) =>
    ["/sys/fs/cgroup", ...names.slice(0, depth)].join("/"),
  );
};

/** The VRAM of the amdgpu card with the most of it, as one model is loaded on one GPU. */
const readVram = async ({ readDir, readFile }: System) => {
  const drm = "/sys/class/drm";
  const names = await readDir(drm).catch(() => []);
  const bytes = async (card: string, file: string) =>
    whole(await textOf(readFile(`${drm}/${card}/device/${file}`)));
  const cards = await Promise.all(
    names
      .filter((name) => /^card\d+$/.test(name))
      .map(async (card) => ({ card, total: await bytes(card, "mem_info_vram_total") })),
  );
  const [largest] = cards
    .flatMap(({ card, total }) => (total ? [{ card, total }] : []))
    .sort((a, b) => b.total - a.total);
  if (!largest) return undefined;
  const { card, total } = largest;
  const used = await bytes(card, "mem_info_vram_used");
  return {
    vram: used === undefined ? undefined : { ...gib(total - used, total), scope: card },
  };
};

/** What a cgroup limit leaves of memory. Inactive file pages are reclaimed before it applies. */
const limited = async (system: System, available: number, total: number) => {
  let left = { available, total };
  for (const directory of await cgroups(system)) {
    const read = (file: string) => textOf(system.readFile(`${directory}/${file}`));
    const max = whole(await read("memory.max"));
    if (max === undefined) continue;
    const current = whole(await read("memory.current"));
    const inactive = whole((await read("memory.stat"))?.match(/^inactive_file (\d+)$/m)?.[1]);
    // A limit whose use is unknown may leave nothing.
    if (current === undefined || inactive === undefined) return undefined;
    left = {
      available: Math.min(left.available, max - (current - inactive)),
      total: Math.min(left.total, max),
    };
  }
  return gib(left.available, left.total);
};

/**
 * `vram` and `ram` on Linux. `ram` is held to the cgroup's limit, with amdgpu too, where it is what a
 * model may be offloaded to. The cgroup is this process's own, not the model server's.
 */
export const readLinuxMemory: ResourceReader = async (system) => {
  if (system.platform !== "linux") return {};
  const meminfo = await textOf(system.readFile("/proc/meminfo"));
  const bytes = (key: string) => {
    const kib = whole(meminfo?.match(new RegExp(`^${key}:\\s+(\\d+) kB$`, "m"))?.[1]);
    return kib === undefined ? undefined : kib * 1024;
  };
  const [available, total] = [bytes("MemAvailable"), bytes("MemTotal")];
  const gpu = await readVram(system);
  const ram =
    available === undefined || total === undefined
      ? undefined
      : await limited(system, available, total);
  return {
    ...(ram ? { ram } : {}),
    ...(gpu?.vram ? { vram: gpu.vram } : {}),
  };
};

/** The cores a cgroup CPU quota allows, if one is set. */
const quota = async (system: System) => {
  const quotas = await Promise.all(
    (await cgroups(system)).map(async (directory) => {
      const text = await textOf(system.readFile(`${directory}/cpu.max`));
      const [most, period] = (text ?? "")
        .trim()
        .split(/\s+/)
        .map((part) => whole(part));
      return most !== undefined && period ? most / period : Infinity;
    }),
  );
  return Math.min(...quotas);
};

/** The usable cores, and how many of them the load leaves free. */
export const readCpu: ResourceReader = async (system) => {
  const online = system.cores();
  const total = system.platform === "linux" ? Math.min(online, await quota(system)) : online;
  if (total <= 0) return {};
  const available = Math.max(total - system.loadAverage(), 0);
  return { cpu: { available, total, unit: "cores" } };
};

/** Every Resource that v0.1.0 can read. `disk` has no reader. */
export const liveReaders: readonly ResourceReader[] = [readUnified, readLinuxMemory, readCpu];
