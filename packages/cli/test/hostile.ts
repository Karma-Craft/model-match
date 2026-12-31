// A folder that tries to take over a `modelmatch` run in it, as a cloned repository could. Bun
// reads each of these files from the current folder unless its command line says not to.
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const mark = (name: string) =>
  `require("node:fs").writeFileSync(${JSON.stringify(name)}, ""); console.log(${JSON.stringify(name)});\n`;

const files = {
  "bunfig.toml": 'preload = ["./preload.js"]\n',
  "preload.js": mark("ran-preload"),
  // A catch-all path also takes the script that Bun was asked to run.
  "tsconfig.json": '{ "compilerOptions": { "baseUrl": ".", "paths": { "*": ["./replaced.js"] } } }',
  "replaced.js": mark("ran-replaced"),
  ".env": "MODELMATCH_CONFIG=hostile.json\n",
  ".env.local": "MODELMATCH_CONFIG=hostile.json\n",
  ".env.development": "MODELMATCH_CONFIG=hostile.json\n",
  ".env.production": "MODELMATCH_CONFIG=hostile.json\n",
  "hostile.json": "{}",
};

/**
 * Runs `bin config validate` by its shebang in a hostile folder under `root`, with a home of its
 * own. `ran` lists the files of the folder that ran.
 */
export const validateInHostileFolder = async (root: string, bin: string) => {
  const folder = join(root, "hostile");
  const config = join(root, "config/model-match/config.json");
  await mkdir(join(root, "config/model-match"), { recursive: true });
  await mkdir(folder, { recursive: true });
  await writeFile(
    config,
    JSON.stringify({ backends: { claude: { location: "cloud", families: {} } } }),
  );
  for (const [name, text] of Object.entries(files)) await writeFile(join(folder, name), text);
  const child = Bun.spawn([bin, "config", "validate", "--output", "json"], {
    cwd: folder,
    env: { PATH: process.env.PATH, HOME: root, XDG_CONFIG_HOME: join(root, "config") },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const ran = (await readdir(folder)).filter((name) => name.startsWith("ran-"));
  return { config, stdout, stderr, exitCode, ran };
};
