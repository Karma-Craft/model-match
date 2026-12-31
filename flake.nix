{
  description = "Routes each coding-agent session across local and cloud LLM Backends";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";

  outputs =
    { self, nixpkgs }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-darwin"
      ];
      forAllSystems = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
      treefmtFor = pkgs: pkgs.treefmt.withConfig ./nix/treefmt.nix;
    in
    {
      devShells = forAllSystems (
        pkgs:
        let
          # Everything `ci/scripts` calls, so a local run and a CI run use the same versions.
          ciTools = [
            pkgs.actionlint
            pkgs.biome
            pkgs.bun
            pkgs.nodejs
            pkgs.typescript
            pkgs.zizmor
          ];
          # The agent that the acceptance tests run. Only Linux: the binary cache has no macOS build,
          # and building OpenCode takes too long for CI. Without it, those tests are skipped.
          testAgent = nixpkgs.lib.optionalAttrs pkgs.stdenv.hostPlatform.isLinux {
            MODELMATCH_TEST_OPENCODE = nixpkgs.lib.getExe pkgs.opencode;
          };
        in
        {
          ci = pkgs.mkShellNoCC ({ packages = ciTools; } // testAgent);
          default = pkgs.mkShellNoCC ({ packages = ciTools ++ [ (treefmtFor pkgs) ]; } // testAgent);
        }
      );

      formatter = forAllSystems treefmtFor;

      packages = forAllSystems (pkgs: {
        default = pkgs.callPackage ./nix/package.nix { };
      });

      checks = forAllSystems (pkgs: {
        formatting = (treefmtFor pkgs).check self;
        # `nix flake check` only evaluates `packages`.
        package = self.packages.${pkgs.stdenv.hostPlatform.system}.default;
        # The Classifier tools are Python, standard library only. Their tests read the spec and the
        # core's prompt-cut fixture, so they run from the whole tree.
        tools =
          pkgs.runCommand "model-match-tools-tests"
            {
              nativeBuildInputs = [ pkgs.python3 ];
              # The tests serve a stub Classifier on loopback.
              __darwinAllowLocalNetworking = true;
            }
            ''
              cd ${self}
              python3 -B -m unittest discover -s tools
              touch "$out"
            '';
      });

      homeModules.default = ./nix/module.nix;
    };
}
