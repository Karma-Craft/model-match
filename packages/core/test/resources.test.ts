import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import {
  liveReaders,
  type ResourceReader,
  Resources,
  resourcesFrom,
  type System,
} from "../src/index.ts";

const fixture = (name: string) =>
  readFileSync(join(import.meta.dir, "fixtures/resources", name), "utf8");

const GiB = 2 ** 30;

interface Machine {
  readonly platform: System["platform"];
  readonly files?: Readonly<Record<string, string>>;
  readonly directories?: Readonly<Record<string, readonly string[]>>;
  /** Output by command line. Any other command fails, as `sysctl` does for an unknown key. */
  readonly commands?: Readonly<Record<string, string>>;
  readonly cores?: number;
  readonly load?: number;
}

const found = <A>(value: A | undefined, what: string): Promise<A> =>
  value === undefined ? Promise.reject(new Error(`no ${what}`)) : Promise.resolve(value);

const system = ({ platform, files, directories, commands, cores, load }: Machine): System => ({
  platform,
  readFile: (path) => found(files?.[path], path),
  readDir: (path) => found(directories?.[path], path),
  run: (file, args) => found(commands?.[[file, ...args].join(" ")], file),
  cores: () => cores ?? 8,
  loadAverage: () => load ?? 0,
});

const read = (machine: Machine) =>
  Effect.runPromise(
    Resources.use(({ read }) => read).pipe(
      Effect.provide(resourcesFrom(liveReaders, system(machine))),
    ),
  );

describe("unified memory on macOS", () => {
  /** Free, inactive, speculative and purgeable pages of the fixture, of 16 KiB each. */
  const free = (360_000 * 16_384) / GiB;
  const mac = (wiredLimit: string | undefined, commands: Record<string, string> = {}) =>
    read({
      platform: "darwin",
      commands: {
        "/usr/sbin/sysctl -n hw.memsize": `${32 * GiB}\n`,
        ...(wiredLimit === undefined
          ? {}
          : { "/usr/sbin/sysctl -n iogpu.wired_limit_mb": `${wiredLimit}\n` }),
        "/usr/bin/vm_stat": fixture("vm_stat.txt"),
        ...commands,
      },
    });

  test("is the free memory, when that is below the GPU cap", async () => {
    expect((await mac("24576")).unified).toEqual({ available: free, total: 24, unit: "GiB" });
  });

  test("is no more than the GPU cap", async () => {
    expect((await mac("4096")).unified).toEqual({ available: 4, total: 4, unit: "GiB" });
  });

  test.each([
    ["0", "0"],
    ["missing", undefined],
  ])("caps at 0.75 of the memory when the GPU cap is %s", async (_name, wiredLimit) => {
    expect((await mac(wiredLimit)).unified).toEqual({ available: free, total: 24, unit: "GiB" });
  });

  test.each([
    ["vm_stat says something else", { "/usr/bin/vm_stat": "no such page counts\n" }],
    ["the memory size is empty", { "/usr/sbin/sysctl -n hw.memsize": "\n" }],
  ])("is unreadable when %s", async (_name, commands) => {
    expect((await mac("0", commands)).unified).toBeUndefined();
  });

  test("is the only memory Resource there", async () => {
    expect(Object.keys(await mac("0")).sort()).toEqual(["cpu", "unified"]);
  });
});

const meminfo = { "/proc/meminfo": fixture("meminfo.txt") };

describe("Linux with amdgpu", () => {
  const card = (name: string, total: number, used?: number) => ({
    [`/sys/class/drm/${name}/device/mem_info_vram_total`]: `${total}\n`,
    ...(used === undefined
      ? {}
      : { [`/sys/class/drm/${name}/device/mem_info_vram_used`]: `${used}\n` }),
  });
  const linux = (files: Record<string, string>) =>
    read({
      platform: "linux",
      files: { ...meminfo, ...files },
      directories: { "/sys/class/drm": ["card0", "card1", "card1-DP-1", "renderD128"] },
    });

  test("reads the VRAM of the GPU that has the most, and the memory to offload to", async () => {
    const snapshot = await linux({
      ...card("card0", GiB / 2, 0),
      ...card("card1", 16 * GiB, GiB),
    });
    expect(snapshot.vram).toEqual({ available: 15, total: 16, unit: "GiB", scope: "card1" });
    expect(snapshot.ram).toEqual({ available: 20, total: 32, unit: "GiB" });
  });

  test("holds the memory to offload to to the cgroup limit, and leaves the VRAM", async () => {
    const snapshot = await linux({
      ...card("card1", 16 * GiB, GiB),
      "/proc/self/cgroup": "0::/app\n",
      "/sys/fs/cgroup/app/memory.max": `${8 * GiB}\n`,
      "/sys/fs/cgroup/app/memory.current": `${3 * GiB}\n`,
      "/sys/fs/cgroup/app/memory.stat": `inactive_file ${GiB}\n`,
    });
    expect(snapshot.ram).toEqual({ available: 6, total: 8, unit: "GiB" });
    expect(snapshot.vram).toEqual({ available: 15, total: 16, unit: "GiB", scope: "card1" });
  });

  test("has unreadable VRAM when the used amount can't be read", async () => {
    const snapshot = await linux(card("card1", 16 * GiB));
    expect(snapshot.vram).toBeUndefined();
    expect(snapshot.ram?.available).toBe(20);
  });
});

describe("Linux without a GPU that amdgpu drives", () => {
  const level = (path: string, max: string, current?: number, inactive = 0) => ({
    [`/sys/fs/cgroup${path}/memory.max`]: `${max}\n`,
    ...(current === undefined ? {} : { [`/sys/fs/cgroup${path}/memory.current`]: `${current}\n` }),
    [`/sys/fs/cgroup${path}/memory.stat`]: `anon 1\ninactive_file ${inactive}\nactive_file 2\n`,
  });
  const cpuOnly = (files: Record<string, string>) =>
    read({
      platform: "linux",
      files: { ...meminfo, "/proc/self/cgroup": "0::/user.slice/app.scope\n", ...files },
      directories: { "/sys/class/drm": ["card0"] },
    });
  const ram = (available: number, total: number) => ({ available, total, unit: "GiB" });

  test("reads the available memory when no cgroup limits it", async () => {
    const snapshot = await cpuOnly(level("/user.slice/app.scope", "max"));
    expect(snapshot.ram).toEqual(ram(20, 32));
    expect(snapshot.vram).toBeUndefined();
  });

  test("reads what is left of a cgroup limit, its own or one above it", async () => {
    const snapshot = await cpuOnly({
      ...level("/user.slice/app.scope", "max"),
      ...level("/user.slice", `${8 * GiB}`, 3 * GiB, GiB),
    });
    expect(snapshot.ram).toEqual(ram(6, 8));
  });

  const limit = (path: string, max: number, used: number) =>
    level(path, `${max * GiB}`, used * GiB);
  test.each([
    [
      "its own is tighter",
      limit("/user.slice/app.scope", 4, 1),
      limit("/user.slice", 16, 2),
      ram(3, 4),
    ],
    [
      "one above is tighter",
      limit("/user.slice/app.scope", 16, 2),
      limit("/user.slice", 4, 1),
      ram(3, 4),
    ],
    // What is left and the size are each the least of any level.
    [
      "its own has less left",
      limit("/user.slice/app.scope", 16, 14),
      limit("/user.slice", 8, 1),
      ram(2, 8),
    ],
  ])("reads the tightest of two cgroup limits, when %s", async (_name, own, above, expected) => {
    expect((await cpuOnly({ ...own, ...above })).ram).toEqual(expected);
  });

  test("reads no more than the machine has, under a generous limit", async () => {
    const snapshot = await cpuOnly(level("", `${64 * GiB}`, GiB));
    expect(snapshot.ram).toEqual(ram(20, 32));
  });

  test("has nothing left of a limit that is used up", async () => {
    const snapshot = await cpuOnly(level("", `${GiB}`, 2 * GiB));
    expect(snapshot.ram).toEqual(ram(0, 1));
  });

  test("has unreadable memory when the use under a limit can't be read", async () => {
    expect((await cpuOnly(level("", `${GiB}`))).ram).toBeUndefined();
  });

  test("has no memory Resources when /proc/meminfo can't be read", async () => {
    expect(Object.keys(await read({ platform: "linux" }))).toEqual(["cpu"]);
  });
});

describe("cpu", () => {
  const linux = (cpuMax: string | undefined, load: number) =>
    read({
      platform: "linux",
      cores: 8,
      load,
      files: {
        "/proc/self/cgroup": "0::/app\n",
        ...(cpuMax === undefined ? {} : { "/sys/fs/cgroup/app/cpu.max": `${cpuMax}\n` }),
      },
    });
  const cores = (available: number, total: number) => ({ available, total, unit: "cores" });

  test.each([
    ["no limit file", undefined, 2.5, cores(5.5, 8)],
    ["an unlimited quota", "max 100000", 2.5, cores(5.5, 8)],
    ["a quota", "300000 100000", 0.5, cores(2.5, 3)],
    ["a quota above the cores", "1600000 100000", 0, cores(8, 8)],
    ["more load than cores", "200000 100000", 2.5, cores(0, 2)],
  ])("counts the usable cores less the load, with %s", async (_name, cpuMax, load, expected) => {
    expect((await linux(cpuMax, load)).cpu).toEqual(expected);
  });

  test.each([
    ["its own is tighter", "200000 100000", "600000 100000"],
    ["one above is tighter", "600000 100000", "200000 100000"],
  ])("takes the tightest of two cgroup quotas, when %s", async (_name, own, above) => {
    const snapshot = await read({
      platform: "linux",
      files: {
        "/proc/self/cgroup": "0::/user.slice/app.scope\n",
        "/sys/fs/cgroup/user.slice/app.scope/cpu.max": `${own}\n`,
        "/sys/fs/cgroup/user.slice/cpu.max": `${above}\n`,
      },
    });
    expect(snapshot.cpu).toEqual(cores(2, 2));
  });

  test("is read on macOS too", async () => {
    const snapshot = await read({ platform: "darwin", cores: 10, load: 1 });
    expect(snapshot.cpu).toEqual(cores(9, 10));
  });
});

describe("a reading", () => {
  test("is kept for 1.5 s, and one failing reader leaves the others", async () => {
    let reads = 0;
    const counting: ResourceReader = () => {
      reads += 1;
      return Promise.resolve({ x: { available: reads, total: 9, unit: "things" } });
    };
    const broken: ResourceReader = () => Promise.reject(new Error("broken"));
    await Effect.runPromise(
      Effect.gen(function* () {
        const { read } = yield* Resources;
        const value = Effect.map(read, (snapshot) => snapshot.x?.available);
        expect(yield* value).toBe(1);
        yield* TestClock.adjust("1499 millis");
        expect(yield* value).toBe(1);
        yield* TestClock.adjust("1 millis");
        expect(yield* value).toBe(2);
      }).pipe(
        Effect.provide(resourcesFrom([broken, counting], system({ platform: "linux" }))),
        Effect.provide(TestClock.layer()),
      ),
    );
  });
});
