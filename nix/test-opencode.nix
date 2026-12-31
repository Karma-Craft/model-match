# The OpenCode that the tests run. Linux has it from nixpkgs. The binary cache has no macOS build,
# and building it takes too long for CI, so macOS has the official binary of the same version.
{
  lib,
  stdenvNoCC,
  fetchurl,
  makeBinaryWrapper,
  opencode,
  ripgrep,
  sysctl,
  unzip,
  versionCheckHook,
  writableTmpDirAsHomeHook,
}:
let
  # A flake.lock update that changes nixpkgs' OpenCode must change both of these.
  version = "2.6.7";
  hash = "sha256-2eM9yGEXhPmL/fKQpD+jzQjGw9qB4kG+pYP+CccozlE=";
in
if !stdenvNoCC.hostPlatform.isDarwin then
  opencode
else
  assert lib.assertMsg (opencode.version == version) ''
    nix/test-opencode.nix pins OpenCode ${version}, and nixpkgs has ${opencode.version}.
    Set `version` to it, and `hash` to the hash of its opencode-darwin-arm64.zip.
  '';
  stdenvNoCC.mkDerivation {
    pname = "opencode-bin";
    inherit version;

    src = fetchurl {
      url = "https://github.com/anomalyco/opencode/releases/download/v${version}/opencode-darwin-arm64.zip";
      inherit hash;
    };
    sourceRoot = ".";

    nativeBuildInputs = [
      makeBinaryWrapper
      unzip
    ];
    # Stripping breaks a Bun executable.
    dontStrip = true;

    # Wrapped as nixpkgs wraps its own build.
    installPhase = ''
      runHook preInstall
      install -Dm755 opencode $out/bin/opencode
      wrapProgram $out/bin/opencode \
        --set OPENCODE_DISABLE_AUTOUPDATE true \
        --prefix PATH : ${lib.makeBinPath [ sysctl ]} \
        --suffix PATH : ${lib.makeBinPath [ ripgrep ]}
      runHook postInstall
    '';

    doInstallCheck = true;
    nativeInstallCheckInputs = [
      versionCheckHook
      writableTmpDirAsHomeHook
    ];
    # OpenCode writes its log to HOME even to print its version.
    versionCheckKeepEnvironment = [ "HOME" ];
    versionCheckProgramArg = "--version";

    meta.mainProgram = "opencode";
  }
