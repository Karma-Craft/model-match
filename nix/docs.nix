# The docs site, with the config schema at `schema/config.json`. `docs/site/generate.ts` writes its
# pages, and `.github/workflows/docs.yml` publishes it.
{ self, pkgs }:
let
  inherit (pkgs) lib;
  package = self.packages.${pkgs.stdenv.hostPlatform.system}.default;

  module = lib.evalModules {
    modules = [
      self.homeModules.default
      {
        # Only the options are read, so Home Manager's own are not needed.
        _module.check = false;
        _module.args.pkgs = pkgs;
      }
    ];
  };
  options = pkgs.nixosOptionsDoc {
    options = { inherit (module.options) programs; };
    # The options generated from the schema have no descriptions.
    warningsAreErrors = false;
    transformOptions = option: option // { declarations = [ ]; };
  };

  source = lib.fileset.toSource {
    root = ../.;
    fileset = lib.fileset.unions [
      ../GLOSSARY.md
      ../README.md
      ../docs/recipes
      ../docs/site
      ../presets
    ];
  };
in
pkgs.runCommand "model-match-docs"
  {
    nativeBuildInputs = [
      pkgs.bun
      pkgs.mdbook
    ];
  }
  ''
    export HOME="$TMPDIR"
    bun ${source}/docs/site/generate.ts ${package} ${options.optionsCommonMark} book
    mdbook build book --dest-dir "$out"
    cmp "$out/schema/config.json" ${package}/schema.json
  ''
