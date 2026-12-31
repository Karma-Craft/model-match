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
        in
        {
          ci = pkgs.mkShellNoCC { packages = ciTools; };
          default = pkgs.mkShellNoCC { packages = ciTools ++ [ (treefmtFor pkgs) ]; };
        }
      );

      formatter = forAllSystems treefmtFor;

      checks = forAllSystems (pkgs: {
        formatting = (treefmtFor pkgs).check self;
      });

      homeModules.default = ./nix/module.nix;
    };
}
