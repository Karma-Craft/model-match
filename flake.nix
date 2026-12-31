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

      checks = forAllSystems (pkgs: {
        formatting = (treefmtFor pkgs).check self;
      });

      homeModules.default = ./nix/module.nix;
    };
}
