{
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

    treefmt-nix.url = "github:numtide/treefmt-nix";
    treefmt-nix.inputs.nixpkgs.follows = "nixpkgs";
  };

  outputs = {
    nixpkgs,
    treefmt-nix,
    ...
  }: let
    # Swift comes from Apple's toolchain, not from nix: the Apple frameworks a
    # Swift project builds on ship only with it, and nixpkgs lags behind.
    forEachSystem = f:
      nixpkgs.lib.genAttrs ["aarch64-darwin"]
      (system: f nixpkgs.legacyPackages.${system});

    # One environment, entered by the shell and by the checks alike.
    tools = pkgs: with pkgs; [just];
  in {
    # Every language in the tree, behind one command. The global pre-commit
    # hook checks a repository by running this, so a language left out here is
    # a language nothing checks.
    formatter = forEachSystem (pkgs:
      treefmt-nix.lib.mkWrapper pkgs {
        projectRootFile = "flake.nix";
        settings.formatter.swift-format = {
          command = "/usr/bin/swift";
          options = ["format" "--in-place"];
          includes = ["*.swift"];
        };
        programs.alejandra.enable = true;
        programs.just.enable = true;
      });

    # Without a C compiler, so that Apple's toolchain stays the one on PATH.
    devShells = forEachSystem (pkgs: {
      default = pkgs.mkShellNoCC {packages = tools pkgs;};
    });
  };
}
