# `nix flake check` for the Home Manager module and its generated options.
{
  self,
  home-manager,
  pkgs,
}:
let
  inherit (pkgs) lib;
  package = self.packages.${pkgs.stdenv.hostPlatform.system}.default;

  homeWith =
    module:
    home-manager.lib.homeManagerConfiguration {
      inherit pkgs;
      # The name by which the spec's example reaches this flake.
      extraSpecialArgs.inputs.model-match = self;
      modules = [
        self.homeModules.default
        {
          home = {
            username = "USER";
            homeDirectory = if pkgs.stdenv.hostPlatform.isDarwin then "/Users/USER" else "/home/USER";
            stateVersion = "26.05";
          };
        }
        module
      ];
    };
  configOf = home: home.config.xdg.configFile."model-match/config.json".source;
  pluginFile = "opencode/plugins/model-match.js";
  schemaURL = "https://karma-craft.github.io/model-match/schema/config.json";

  # The Nix example of the spec, word for word.
  specExample =
    let
      after = marker: text: lib.elemAt (lib.splitString marker text) 1;
      spec = builtins.readFile ../docs/specs/cross-backend-routing.md;
      block = lib.head (lib.splitString "\n```" (after "```nix\n" (after "\n### Nix module\n" spec)));
    in
    import (builtins.toFile "spec-example.nix" block);
  example = homeWith specExample;

  minimal = settings: {
    programs.model-match = {
      enable = true;
      settings = lib.recursiveUpdate { backends = { }; } settings;
    };
  };

  # Passes the types, and only `modelmatch` can tell that it is wrong.
  invalid = homeWith (minimal {
    classifier.url = "http://example.com";
  });

  without = map (settings: homeWith (minimal settings)) [
    { adapters.opencode.enable = false; }
    { }
  ];

  evaluates =
    settings:
    (builtins.tryEval (builtins.seq (configOf (homeWith (minimal settings))).drvPath true)).success;
  # Paths that are, or lead into, the Nix store, so every user can read the file.
  storePaths = [
    "${./checks.nix}"
    (toString ./checks.nix)
    (builtins.unsafeDiscardStringContext "${./checks.nix}")
    # Only the context says that this one comes from the store.
    (builtins.appendContext "/run/secrets/key" (builtins.getContext "${./checks.nix}"))
    "${builtins.storeDir}/key"
    "/${builtins.storeDir}/key"
    "/run/..${builtins.storeDir}/key"
  ];
  secretRefs = file: [
    { classifier.key = { inherit file; }; }
    {
      backends.mlx = {
        location = "local";
        baseURL = "http://127.0.0.1:8080/v1";
        families = { };
        probe = {
          url = "http://127.0.0.1:8080/v1/models";
          bearer = { inherit file; };
        };
      };
    }
  ];
in
{
  options-gen =
    pkgs.runCommand "model-match-options-gen"
      {
        nativeBuildInputs = [
          pkgs.bun
          pkgs.nixfmt
        ];
      }
      ''
        export HOME="$TMPDIR"
        bun ${./generate-options.ts} ${package}/schema.json options.gen.nix
        diff -u ${./options.gen.nix} options.gen.nix
        touch "$out"
      '';

  home-module =
    # A SecretRef `file` is a string: a Nix path would copy the secret into the store.
    assert lib.all evaluates (secretRefs "/run/secrets/key");
    assert !lib.any evaluates (secretRefs ./checks.nix);
    assert !lib.any evaluates (secretRefs "relative/key");
    assert lib.all (file: !lib.any evaluates (secretRefs file)) storePaths;
    # Only looks like a store path.
    assert lib.all evaluates (secretRefs "${builtins.storeDir}-keys/key");
    assert lib.all (home: !(home.config.xdg.configFile ? ${pluginFile})) without;
    pkgs.runCommand "model-match-home-module"
      {
        nativeBuildInputs = [ pkgs.jq ];
        # Evaluates the whole home configuration, without building it.
        activation = builtins.unsafeDiscardStringContext example.activationPackage.drvPath;
        without = map configOf without;
        ownSchema = configOf (
          homeWith (minimal {
            "$schema" = "mine";
          })
        );
      }
      ''
        config=${configOf example}
        schema=$(jq -r '."$schema"' "$config")
        [[ $schema == ${schemaURL} ]]
        jq -e '
          .backends.claude.families.opus.enable == false
          and .backends.claude.families.sonnet.tier == 4
          and .backends.mlx.families.qwen.requires.unified == 35
          and ([.. | nulls] | length) == 0
        ' "$config"
        [[ $(jq -r '."$schema"' "$ownSchema") == "$schema" ]]

        cmp ${example.config.xdg.configFile.${pluginFile}.source} ${package}/dist/model-match.js
        test -f ${example.config.programs.model-match.tuiPluginPath}/dist/tui.js
        HOME="$TMPDIR" ${example.config.home.path}/bin/modelmatch --version
        touch "$out"
      '';

  # A required field that is left unset is not written as `{}`, so the build fails as it would for a
  # hand-written config.json without it.
  home-module-unset =
    pkgs.runCommand "model-match-home-module-unset"
      {
        noBackends = pkgs.testers.testBuildFailure (
          configOf (homeWith {
            programs.model-match.enable = true;
          })
        );
        noFamilies = pkgs.testers.testBuildFailure (
          configOf (
            homeWith (minimal {
              backends.claude.location = "cloud";
            })
          )
        );
      }
      ''
        grep -F 'backends' "$noBackends/testBuildFailure.log"
        grep -F 'backends.claude.families' "$noFamilies/testBuildFailure.log"
        touch "$out"
      '';

  home-module-invalid-config =
    pkgs.runCommand "model-match-home-module-invalid-config"
      {
        failed = pkgs.testers.testBuildFailure (configOf invalid);
      }
      ''
        grep -F 'classifier.url' "$failed/testBuildFailure.log"
        touch "$out"
      '';
}
