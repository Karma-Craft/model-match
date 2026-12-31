import {
  type AgentCatalog,
  type AgentNames,
  type AliasChoice,
  type Backend,
  backingModel,
  type Effort,
  effortScale,
  type ListedModel,
  type ModelRef,
  type Route,
  type RoutingConfig,
  toRoute,
} from "@model-match/core";
import type { Plugin } from "@opencode/plugin";
import { Option } from "effect";

type ModelEditor = Parameters<Parameters<Plugin.Context["model"]["transform"]>[0]>[0];
type OpenCodeModel = ReturnType<ModelEditor["list"]>[number];

const aliasID = "auto";
const aliasName = "Model Match";

export const listedModel = ({
  providerID,
  id,
  variants,
}: {
  readonly providerID: string;
  readonly id: string;
  readonly variants: readonly { readonly id: string }[];
}): ListedModel => ({ providerID, id, variants: variants.map(({ id }) => id) });

/** An `auto` with another name is a real model of its provider. */
const isAlias = ({ id, name }: OpenCodeModel) => id === aliasID && name === aliasName;

const isUsable = (model: OpenCodeModel) =>
  model.enabled && (model.type ?? "chat") === "chat" && !isAlias(model);

/** The one `<provider>/auto` model, and the Alias host whose provider it is in. */
export class Alias {
  readonly #aliasHostOrder: readonly Backend[];
  readonly #routing: RoutingConfig;
  readonly #names: AgentNames;
  /** The Alias host, with its models as they were when the alias was added. */
  #placed: { readonly aliasHost: Backend; readonly catalog: AgentCatalog } | undefined;

  constructor(aliasHostOrder: readonly Backend[], routing: RoutingConfig, names: AgentNames) {
    this.#aliasHostOrder = aliasHostOrder;
    this.#routing = routing;
    this.#names = names;
  }

  /** Whether the alias was added, the last time OpenCode built its models. */
  get hosted(): boolean {
    return this.#placed !== undefined;
  }

  /**
   * Adds the alias to OpenCode's models. OpenCode calls this each time it rebuilds the list, and
   * twice in one rebuild while `keepAlias` replaces it.
   */
  readonly add = (editor: ModelEditor): void => {
    this.#placed = undefined;
    for (const aliasHost of this.#aliasHostOrder) {
      const providerID = this.#names.providerFor(aliasHost.name);
      const catalog = {
        models: editor.list(providerID).filter(isUsable).map(listedModel),
        providerFor: this.#names.providerFor,
      };
      const backing = Option.getOrUndefined(backingModel(aliasHost, catalog, this.#routing, {}));
      const model = backing && editor.get(providerID, backing.candidate.id);
      const taken = editor.get(providerID, aliasID);
      if (!model || (taken && !isAlias(taken))) continue;
      // The copy keeps `modelID`, which is what the provider is asked for.
      editor.update(providerID, aliasID, (alias) => {
        Object.assign(alias, structuredClone(model), { name: aliasName });
      });
      this.#placed = { aliasHost, catalog };
      return;
    }
  };

  readonly read = ({ providerID, id, variant }: ModelRef): Option.Option<AliasChoice> => {
    const aliasHost = this.#placed?.aliasHost.name;
    if (
      aliasHost === undefined ||
      id !== aliasID ||
      providerID !== this.#names.providerFor(aliasHost)
    ) {
      return Option.none();
    }
    const named = (effort: Effort) =>
      effort === "none" ? effort : this.#names.variantFor(aliasHost, effort);
    const explicitEffort = effortScale.find((effort) => named(effort) === variant);
    return Option.some(explicitEffort === undefined ? {} : { explicitEffort });
  };

  readonly backingModel = (choice: AliasChoice): Option.Option<Route> =>
    Option.fromUndefinedOr(this.#placed).pipe(
      Option.flatMap(({ aliasHost, catalog }) =>
        backingModel(aliasHost, catalog, this.#routing, choice),
      ),
      Option.map((selected) => toRoute(selected, this.#names)),
    );
}
