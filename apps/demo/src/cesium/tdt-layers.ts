import * as Cesium from "cesium";

/** 天地图 WMTS 子域 t0~t7。 */
export const TIANDITU_SUBDOMAINS = ["0", "1", "2", "3", "4", "5", "6", "7"] as const;

export type TiandituLayer = "img" | "cia";

/** 构造天地图 Web 墨卡托 WMTS 瓦片 URL 模板（Cesium UrlTemplateImageryProvider 占位符）。 */
export function buildTiandituWmtsUrl(layer: TiandituLayer, token: string): string {
  const tk = encodeURIComponent(token.trim());
  return (
    `https://t{s}.tianditu.gov.cn/${layer}_w/wmts` +
    `?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=${layer}&STYLE=default` +
    `&TILEMATRIXSET=w&FORMAT=tiles&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&tk=${tk}`
  );
}

export interface TiandituViewer {
  imageryLayers: Pick<Cesium.ImageryLayerCollection, "addImageryProvider">;
}

/**
 * 给 viewer 加天地图影像 + 注记两层底图。
 * token 为空或构造失败返回 false（调用方回退内置网格底图）；不打印 token。
 */
export function addTiandituBaseLayers(
  viewer: TiandituViewer,
  token: string | undefined | null,
): boolean {
  const tk = token?.trim();
  if (!tk) return false;
  try {
    const make = (layer: TiandituLayer): Cesium.ImageryLayer =>
      viewer.imageryLayers.addImageryProvider(
        new Cesium.UrlTemplateImageryProvider({
          url: buildTiandituWmtsUrl(layer, tk),
          subdomains: [...TIANDITU_SUBDOMAINS],
          maximumLevel: 18,
          credit: "天地图",
        }),
      );
    make("img");
    make("cia");
    return true;
  } catch {
    return false;
  }
}
