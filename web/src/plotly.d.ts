// plotly.js-dist-min ships no type declarations. We use only a tiny slice of the API
// (newPlot / react / purge with plain data + layout objects), so declare that minimal shape.
declare module "plotly.js-dist-min" {
  export type PlotData = Record<string, unknown>;
  export type Layout = Record<string, unknown>;
  export type Config = Record<string, unknown>;

  export function newPlot(
    root: HTMLElement | string,
    data: PlotData[],
    layout?: Partial<Layout>,
    config?: Partial<Config>,
  ): Promise<void>;

  export function react(
    root: HTMLElement | string,
    data: PlotData[],
    layout?: Partial<Layout>,
    config?: Partial<Config>,
  ): Promise<void>;

  export function purge(root: HTMLElement | string): void;
}
