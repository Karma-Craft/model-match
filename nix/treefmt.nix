{ pkgs, ... }:
{
  runtimeInputs = [
    pkgs.biome
    pkgs.nixfmt
  ];

  settings = {
    on-unmatched = "info";

    formatter.biome = {
      command = "biome";
      options = [
        "format"
        "--write"
        "--no-errors-on-unmatched"
      ];
      includes = [
        "*.ts"
        "*.mjs"
        "*.json"
      ];
    };

    formatter.nixfmt = {
      command = "nixfmt";
      includes = [ "*.nix" ];
    };
  };
}
