# `programs.model-match`: writes config.json and installs the OpenCode server plugin.
{ self }:
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.programs.model-match;
  json = pkgs.formats.json { };

  # An option that is not set is `null`, which config.json leaves out.
  settings = lib.filterAttrsRecursive (_: value: value != null) cfg.settings;
  written = json.generate "config.json" (
    settings // { "$schema" = "https://karma-craft.github.io/model-match/schema/config.json"; }
  );
  # A config that the router would reject fails the build, and so `switch`.
  validated = pkgs.runCommand "model-match-config.json" { } ''
    ${lib.getExe' cfg.package "modelmatch"} config validate --output text --file ${written}
    cp ${written} "$out"
  '';

  opencode = cfg.settings.adapters.opencode or null;
in
{
  options.programs.model-match = {
    enable = lib.mkEnableOption "model-match, which routes each coding-agent session to a model";

    package = lib.mkOption {
      type = lib.types.package;
      default = self.packages.${pkgs.stdenv.hostPlatform.system}.default;
      defaultText = lib.literalExpression "inputs.model-match.packages.\${system}.default";
      description = "The model-match package, with the plugins and the `modelmatch` CLI.";
    };

    settings = lib.mkOption {
      type = import ./options.gen.nix { inherit lib pkgs; };
      default = { };
      description = ''
        config.json as it is written, checked by `modelmatch config validate` when it is built.
        `$schema` is set for you, to the schema that the docs site serves from the `main` branch,
        and a value given here is replaced. Nix sorts attribute names, so where the router breaks a
        tie by declaration order, a generated config breaks it alphabetically.
      '';
    };

    tuiPluginPath = lib.mkOption {
      type = lib.types.str;
      readOnly = true;
      default = "${cfg.package}";
      defaultText = lib.literalExpression "\"\${config.programs.model-match.package}\"";
      description = "The folder to add to `plugins` in OpenCode's cli.json, for the TUI plugin.";
    };
  };

  config = lib.mkIf cfg.enable {
    # Only the CLI: the package's other files would collide in the profile.
    home.packages = [
      (pkgs.linkFarm "modelmatch" { "bin/modelmatch" = "${cfg.package}/bin/modelmatch"; })
    ];

    xdg.configFile = {
      "model-match/config.json".source = validated;
      "opencode/plugins/model-match.js" = lib.mkIf (opencode != null && opencode.enable) {
        source = "${cfg.package}/dist/model-match.js";
      };
    };
  };
}
