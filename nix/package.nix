# The `model-match` package: what `build.ts` writes, laid out as the npm tarball is, so that the
# folder itself is what OpenCode's `plugins` list takes.
{
  lib,
  stdenvNoCC,
  fetchurl,
  bun,
  coreutils,
}:
let
  manifest = lib.importJSON ../package.json;

  # The build bundles one library, `effect`, which depends on nothing. Its version and hash are
  # bun.lock's, so there is no second pin to keep. Its line no longer matches if it gains a dependency.
  locked =
    let
      line = lib.findFirst (lib.hasPrefix "    \"effect\": [") "" (
        lib.splitString "\n" (builtins.readFile ../bun.lock)
      );
      found = builtins.match ".*\"effect@([^\"]+)\", \"\", [{][}], \"(sha512-[^\"]+)\".*" line;
    in
    if found == null then
      throw "model-match: cannot read effect from bun.lock, or it now has dependencies"
    else
      {
        version = builtins.elemAt found 0;
        hash = builtins.elemAt found 1;
      };
  effect = fetchurl {
    url = "https://registry.npmjs.org/effect/-/effect-${locked.version}.tgz";
    inherit (locked) hash;
  };
in
stdenvNoCC.mkDerivation {
  pname = manifest.name;
  inherit (manifest) version;

  src = lib.fileset.toSource {
    root = ../.;
    fileset = lib.fileset.unions [
      ../LICENSE
      ../README.md
      ../build.ts
      ../package.json
      ../presets
      ../tsconfig.base.json
      ../tsconfig.json
      (lib.fileset.fileFilter (file: file.hasExt "ts" || file.hasExt "json") ../packages)
    ];
  };

  strictDeps = true;
  nativeBuildInputs = [ bun ];
  # For the shebang of the CLI, which `patchShebangs` rewrites only when it finds `env` too.
  buildInputs = [
    bun
    coreutils
  ];

  buildPhase = ''
    runHook preBuild
    export HOME="$TMPDIR"
    mkdir -p node_modules/effect node_modules/@model-match
    tar -xzf ${effect} -C node_modules/effect --strip-components=1
    for workspace in packages/*; do
      ln -s "../../$workspace" "node_modules/@model-match/''${workspace#packages/}"
    done
    bun build.ts
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall
    mkdir -p "$out/bin"
    cp -r LICENSE README.md package.json dist presets schema.json "$out"
    ln -s ../dist/modelmatch.js "$out/bin/modelmatch"
    runHook postInstall
  '';

  meta = {
    inherit (manifest) description;
    homepage = "https://github.com/Karma-Craft/model-match";
    license = lib.licenses.mit;
    mainProgram = "modelmatch";
  };
}
