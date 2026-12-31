# Generated from the JSON Schema of config.json by `generate-options.ts`. Do not edit.
{ lib, pkgs }:
let
  inherit (lib) mkOption types;
in
types.submodule {
  options = {
    "$schema" = mkOption {
      type = types.nullOr (types.str);
      default = null;
    };
    routing = mkOption {
      type = types.nullOr (
        types.submodule {
          options = {
            bias = mkOption {
              type = types.nullOr (
                types.enum [
                  "prefer-local"
                  "balanced"
                  "best"
                ]
              );
              default = null;
            };
            bands = mkOption {
              type = types.nullOr (
                types.submodule {
                  options = {
                    routine = mkOption {
                      type = types.nullOr (
                        types.enum [
                          1
                          2
                          3
                          4
                          5
                        ]
                      );
                      default = null;
                    };
                    ordinary = mkOption {
                      type = types.nullOr (
                        types.enum [
                          1
                          2
                          3
                          4
                          5
                        ]
                      );
                      default = null;
                    };
                    hard = mkOption {
                      type = types.nullOr (
                        types.enum [
                          1
                          2
                          3
                          4
                          5
                        ]
                      );
                      default = null;
                    };
                  };
                }
              );
              default = null;
            };
            disabledEfforts = mkOption {
              type = types.nullOr (
                types.listOf (
                  types.enum [
                    "none"
                    "low"
                    "medium"
                    "high"
                    "max"
                  ]
                )
              );
              default = null;
            };
          };
        }
      );
      default = null;
    };
    reserve = mkOption {
      type = types.nullOr (types.attrsOf (types.numbers.nonnegative));
      default = null;
    };
    classifier = mkOption {
      type = types.nullOr (
        types.submodule {
          options = {
            url = mkOption {
              type = types.nullOr (types.str);
              default = null;
            };
            model = mkOption {
              type = types.nullOr (types.str);
              default = null;
            };
            key = mkOption {
              type = types.nullOr (
                types.attrTag {
                  env = mkOption { type = types.str; };
                  file = mkOption {
                    type =
                      types.addCheck (types.strMatching "/.*") (
                        path: !builtins.hasContext path && !lib.hasPrefix "${builtins.storeDir}/" (toString (/. + path))
                      )
                      // {
                        description = "absolute path outside the Nix store";
                      };
                  };
                }
              );
              default = null;
            };
            budgetMs = mkOption {
              type = types.nullOr (types.ints.positive);
              default = null;
            };
          };
        }
      );
      default = null;
    };
    backends = mkOption {
      type = types.nullOr (
        types.attrsOf (
          types.submodule {
            options = {
              location = mkOption {
                type = types.enum [
                  "cloud"
                  "local"
                ];
              };
              families = mkOption {
                type = types.nullOr (
                  types.attrsOf (
                    types.submodule {
                      options = {
                        tier = mkOption {
                          type = types.enum [
                            1
                            2
                            3
                            4
                            5
                          ];
                        };
                        match = mkOption { type = types.str; };
                        efforts = mkOption {
                          type = types.nullOr (
                            types.listOf (
                              types.enum [
                                "none"
                                "low"
                                "medium"
                                "high"
                                "max"
                              ]
                            )
                          );
                          default = null;
                        };
                        prose = mkOption {
                          type = types.nullOr (types.bool);
                          default = null;
                        };
                        enable = mkOption {
                          type = types.nullOr (types.bool);
                          default = null;
                        };
                        requires = mkOption {
                          type = types.nullOr (types.attrsOf (types.numbers.nonnegative));
                          default = null;
                        };
                      };
                    }
                  )
                );
                default = null;
              };
              failureKinds = mkOption {
                type = types.nullOr (
                  types.submodule {
                    freeformType = types.attrsOf (
                      types.submodule {
                        options = {
                          match = mkOption {
                            type = types.nullOr (
                              types.submodule {
                                options = {
                                  status = mkOption {
                                    type = types.nullOr (types.listOf (types.int));
                                    default = null;
                                  };
                                  message = mkOption {
                                    type = types.nullOr (types.str);
                                    default = null;
                                  };
                                  connection = mkOption {
                                    type = types.nullOr (types.listOf (types.enum [ "refused" ]));
                                    default = null;
                                  };
                                };
                              }
                            );
                            default = null;
                          };
                          down = mkOption {
                            type = types.either (types.enum [
                              "none"
                              "untilRecovered"
                            ]) (types.attrTag { cooldownSeconds = mkOption { type = types.ints.positive; }; });
                          };
                          failover = mkOption { type = types.either (types.bool) (types.enum [ "once" ]); };
                        };
                      }
                    );
                    options = {
                      auth = mkOption {
                        type = types.nullOr (
                          types.submodule {
                            options = {
                              match = mkOption {
                                type = types.nullOr (
                                  types.submodule {
                                    options = {
                                      status = mkOption {
                                        type = types.nullOr (types.listOf (types.int));
                                        default = null;
                                      };
                                      message = mkOption {
                                        type = types.nullOr (types.str);
                                        default = null;
                                      };
                                      connection = mkOption {
                                        type = types.nullOr (types.listOf (types.enum [ "refused" ]));
                                        default = null;
                                      };
                                    };
                                  }
                                );
                                default = null;
                              };
                              down = mkOption {
                                type = types.nullOr (
                                  types.either (types.enum [
                                    "none"
                                    "untilRecovered"
                                  ]) (types.attrTag { cooldownSeconds = mkOption { type = types.ints.positive; }; })
                                );
                                default = null;
                              };
                              failover = mkOption {
                                type = types.nullOr (types.either (types.bool) (types.enum [ "once" ]));
                                default = null;
                              };
                            };
                          }
                        );
                        default = null;
                      };
                      quota = mkOption {
                        type = types.nullOr (
                          types.submodule {
                            options = {
                              match = mkOption {
                                type = types.nullOr (
                                  types.submodule {
                                    options = {
                                      status = mkOption {
                                        type = types.nullOr (types.listOf (types.int));
                                        default = null;
                                      };
                                      message = mkOption {
                                        type = types.nullOr (types.str);
                                        default = null;
                                      };
                                      connection = mkOption {
                                        type = types.nullOr (types.listOf (types.enum [ "refused" ]));
                                        default = null;
                                      };
                                    };
                                  }
                                );
                                default = null;
                              };
                              down = mkOption {
                                type = types.nullOr (
                                  types.either (types.enum [
                                    "none"
                                    "untilRecovered"
                                  ]) (types.attrTag { cooldownSeconds = mkOption { type = types.ints.positive; }; })
                                );
                                default = null;
                              };
                              failover = mkOption {
                                type = types.nullOr (types.either (types.bool) (types.enum [ "once" ]));
                                default = null;
                              };
                            };
                          }
                        );
                        default = null;
                      };
                      rate-limit = mkOption {
                        type = types.nullOr (
                          types.submodule {
                            options = {
                              match = mkOption {
                                type = types.nullOr (
                                  types.submodule {
                                    options = {
                                      status = mkOption {
                                        type = types.nullOr (types.listOf (types.int));
                                        default = null;
                                      };
                                      message = mkOption {
                                        type = types.nullOr (types.str);
                                        default = null;
                                      };
                                      connection = mkOption {
                                        type = types.nullOr (types.listOf (types.enum [ "refused" ]));
                                        default = null;
                                      };
                                    };
                                  }
                                );
                                default = null;
                              };
                              down = mkOption {
                                type = types.nullOr (
                                  types.either (types.enum [
                                    "none"
                                    "untilRecovered"
                                  ]) (types.attrTag { cooldownSeconds = mkOption { type = types.ints.positive; }; })
                                );
                                default = null;
                              };
                              failover = mkOption {
                                type = types.nullOr (types.either (types.bool) (types.enum [ "once" ]));
                                default = null;
                              };
                            };
                          }
                        );
                        default = null;
                      };
                      overloaded = mkOption {
                        type = types.nullOr (
                          types.submodule {
                            options = {
                              match = mkOption {
                                type = types.nullOr (
                                  types.submodule {
                                    options = {
                                      status = mkOption {
                                        type = types.nullOr (types.listOf (types.int));
                                        default = null;
                                      };
                                      message = mkOption {
                                        type = types.nullOr (types.str);
                                        default = null;
                                      };
                                      connection = mkOption {
                                        type = types.nullOr (types.listOf (types.enum [ "refused" ]));
                                        default = null;
                                      };
                                    };
                                  }
                                );
                                default = null;
                              };
                              down = mkOption {
                                type = types.nullOr (
                                  types.either (types.enum [
                                    "none"
                                    "untilRecovered"
                                  ]) (types.attrTag { cooldownSeconds = mkOption { type = types.ints.positive; }; })
                                );
                                default = null;
                              };
                              failover = mkOption {
                                type = types.nullOr (types.either (types.bool) (types.enum [ "once" ]));
                                default = null;
                              };
                            };
                          }
                        );
                        default = null;
                      };
                      unreachable = mkOption {
                        type = types.nullOr (
                          types.submodule {
                            options = {
                              match = mkOption {
                                type = types.nullOr (
                                  types.submodule {
                                    options = {
                                      status = mkOption {
                                        type = types.nullOr (types.listOf (types.int));
                                        default = null;
                                      };
                                      message = mkOption {
                                        type = types.nullOr (types.str);
                                        default = null;
                                      };
                                      connection = mkOption {
                                        type = types.nullOr (types.listOf (types.enum [ "refused" ]));
                                        default = null;
                                      };
                                    };
                                  }
                                );
                                default = null;
                              };
                              down = mkOption {
                                type = types.nullOr (
                                  types.either (types.enum [
                                    "none"
                                    "untilRecovered"
                                  ]) (types.attrTag { cooldownSeconds = mkOption { type = types.ints.positive; }; })
                                );
                                default = null;
                              };
                              failover = mkOption {
                                type = types.nullOr (types.either (types.bool) (types.enum [ "once" ]));
                                default = null;
                              };
                            };
                          }
                        );
                        default = null;
                      };
                      other = mkOption {
                        type = types.nullOr (
                          types.submodule {
                            options = {
                              down = mkOption {
                                type = types.nullOr (
                                  types.either (types.enum [
                                    "none"
                                    "untilRecovered"
                                  ]) (types.attrTag { cooldownSeconds = mkOption { type = types.ints.positive; }; })
                                );
                                default = null;
                              };
                              failover = mkOption {
                                type = types.nullOr (types.either (types.bool) (types.enum [ "once" ]));
                                default = null;
                              };
                            };
                          }
                        );
                        default = null;
                      };
                    };
                  }
                );
                default = null;
              };
              api = mkOption {
                type = types.nullOr (types.enum [ "openai-compatible" ]);
                default = null;
              };
              baseURL = mkOption {
                type = types.nullOr (types.str);
                default = null;
              };
              probe = mkOption {
                type = types.nullOr (
                  types.either (types.enum [ false ]) (
                    types.submodule {
                      options = {
                        url = mkOption { type = types.str; };
                        timeoutMs = mkOption {
                          type = types.nullOr (types.ints.between 1 5000);
                          default = null;
                        };
                        bearer = mkOption {
                          type = types.nullOr (
                            types.attrTag {
                              env = mkOption { type = types.str; };
                              file = mkOption {
                                type =
                                  types.addCheck (types.strMatching "/.*") (
                                    path: !builtins.hasContext path && !lib.hasPrefix "${builtins.storeDir}/" (toString (/. + path))
                                  )
                                  // {
                                    description = "absolute path outside the Nix store";
                                  };
                              };
                            }
                          );
                          default = null;
                        };
                      };
                    }
                  )
                );
                default = null;
              };
            };
          }
        )
      );
      default = null;
    };
    adapters = mkOption {
      type = types.nullOr (
        types.submodule {
          freeformType = types.attrsOf ((pkgs.formats.json { }).type);
          options = {
            opencode = mkOption {
              type = types.nullOr (
                types.submodule {
                  options = {
                    enable = mkOption { type = types.bool; };
                    providers = mkOption {
                      type = types.nullOr (types.attrsOf (types.str));
                      default = null;
                    };
                    efforts = mkOption {
                      type = types.nullOr (
                        types.attrsOf (
                          types.submodule {
                            options = {
                              none = mkOption {
                                type = types.nullOr (types.str);
                                default = null;
                              };
                              low = mkOption {
                                type = types.nullOr (types.str);
                                default = null;
                              };
                              medium = mkOption {
                                type = types.nullOr (types.str);
                                default = null;
                              };
                              high = mkOption {
                                type = types.nullOr (types.str);
                                default = null;
                              };
                              max = mkOption {
                                type = types.nullOr (types.str);
                                default = null;
                              };
                            };
                          }
                        )
                      );
                      default = null;
                    };
                    alias = mkOption {
                      type = types.nullOr (
                        types.submodule {
                          options = {
                            hosts = mkOption {
                              type = types.nullOr (types.listOf (types.str));
                              default = null;
                            };
                          };
                        }
                      );
                      default = null;
                    };
                    decisionLog = mkOption {
                      type = types.nullOr (
                        types.submodule {
                          options = {
                            enable = mkOption {
                              type = types.nullOr (types.bool);
                              default = null;
                            };
                            promptText = mkOption {
                              type = types.nullOr (types.bool);
                              default = null;
                            };
                          };
                        }
                      );
                      default = null;
                    };
                  };
                }
              );
              default = null;
            };
          };
        }
      );
      default = null;
    };
  };
}
