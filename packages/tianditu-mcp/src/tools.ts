import type { Tool } from "@modelcontextprotocol/sdk/types.js";

/** 工具名 = wiki/索引里的能力 id，保证 exo-cap 聚合时同名映射。 */
export const TOOLS: Tool[] = [
  {
    name: "tdt_poi_search",
    description:
      "天地图地名搜索 V2.0：按关键词检索 POI。mode 选择查询类型：ordinary=普通搜索(1)，place=地名搜索(7)，view=视野内搜索(2)，around=周边搜索(3)，polygon=多边形搜索(10)，division=行政区划区域搜索(12)，category=数据分类搜索(13)，statistics=统计搜索(14)。返回 items（名称/地址/经纬度/类型）、总数及其它统计信息。",
    inputSchema: {
      type: "object",
      properties: {
        keyword: { type: "string", description: "搜索关键字，如「庆化实验学校」「医院」" },
        mode: {
          type: "string",
          enum: [
            "ordinary",
            "place",
            "view",
            "around",
            "polygon",
            "division",
            "category",
            "statistics",
          ],
          description:
            "查询类型，缺省 ordinary。ordinary/place/view 可带 mapBound 与 level；around 需 pointLonlat 与 queryRadius；polygon 需 polygon；division/category/statistics 需 specify 行政区划码",
        },
        mapBound: {
          type: "string",
          description: "查询范围「minx,miny,maxx,maxy」，如 106.5,35.2,108.8,36.3",
        },
        level: { type: "number", description: "查询级别 1-18" },
        pointLonlat: { type: "string", description: "周边搜索中心点「经度,纬度」" },
        queryRadius: { type: "number", description: "周边搜索半径（米），最大 10000" },
        polygon: { type: "string", description: "多边形范围「lon1,lat1,lon2,lat2,lon3,lat3」" },
        specify: { type: "string", description: "行政区划国标码，9 位，如 156621000" },
        dataTypes: { type: "string", description: "分类名称或编码，多个用英文逗号分隔" },
        show: { type: "number", description: "1=基本信息，2=详细信息" },
        start: { type: "number", description: "起始位置，默认 0" },
        count: { type: "number", description: "返回条数，默认 10，最大 100/300" },
      },
      required: ["keyword"],
    },
  },
  {
    name: "tdt_addr_to_geocode",
    description:
      "天地图地理编码：把完整地址解析为经纬度（CGCS2000/WGS84），返回 lon、lat、score、level。",
    inputSchema: {
      type: "object",
      properties: {
        address: {
          type: "string",
          description: "待解析的完整地址，如「北京市海淀区中关村大街」",
        },
      },
      required: ["address"],
    },
  },
  {
    name: "tdt_geocode_to_addr",
    description: "天地图逆地理编码：根据经纬度返回格式化地址、省市县、道路与附近 POI。",
    inputSchema: {
      type: "object",
      properties: {
        lon: { type: "number", description: "经度" },
        lat: { type: "number", description: "纬度" },
      },
      required: ["lon", "lat"],
    },
  },
  {
    name: "tdt_drive_plan",
    description:
      "天地图驾车路线规划：按起点、终点坐标返回距离、耗时、分段导航指令（可带途经点）以及整条路线的坐标点 routeLine 与可直接用于 cesium__geometry_load 画线的 GeoJSON LineString（geojson 字段）；画线后可配合 cesium__camera_fly_along_line 沿线飞行。",
    inputSchema: {
      type: "object",
      properties: {
        origin: { type: "string", description: "起点「经度,纬度」" },
        destination: { type: "string", description: "终点「经度,纬度」" },
        style: {
          type: "string",
          enum: ["fastest", "shortest", "avoid_highway", "walking"],
          description: "路线策略，缺省 fastest",
        },
        midpoints: { type: "string", description: "途经点「经度,纬度;经度,纬度」，最多 10 个" },
      },
      required: ["origin", "destination"],
    },
  },
  {
    name: "tdt_bus_plan",
    description:
      "天地图公交路线规划：按起点、终点坐标查询公交/地铁换乘线路；返回 resultCode（0=正常）与 results 线路列表。",
    inputSchema: {
      type: "object",
      properties: {
        origin: { type: "string", description: "起点「经度,纬度」" },
        destination: { type: "string", description: "终点「经度,纬度」" },
        linetype: {
          type: "string",
          description: "线路类型，缺省 1（较快捷）；可用 2/3/4 等天地图 linetype 值",
        },
      },
      required: ["origin", "destination"],
    },
  },
  {
    name: "tdt_admin_division",
    description:
      "天地图行政区划 V2.0：按行政区划名称（支持模糊）或 9 位行政区划编码查询行政区信息，返回名称、gb 编码、级别（国家级5/省级4/市级3/区县级2）、中心点 center（lon/lat）、下级 children 与边界 geojson。extensions=true 时返回边界轮廓的 GeoJSON（Polygon/MultiPolygon，可直接交给 cesium__geometry_load 画边界）；childLevel 控制展开几级下级（0-3）；keyword 只有一个字符时只返回 suggestion 候选词。",
    inputSchema: {
      type: "object",
      properties: {
        keyword: {
          type: "string",
          description:
            "行政区划名称或 9 位行政区划编码，如「北京」「酒泉市」「156110000」；名称支持模糊查询",
        },
        childLevel: {
          type: "number",
          description:
            "返回下级的级数：0=不返回下级（默认），1=返回下一级，2=返回下两级，3=返回下三级",
        },
        extensions: {
          type: "boolean",
          description: "是否需要边界轮廓 geojson，默认 false；需要画行政区边界时设 true",
        },
      },
      required: ["keyword"],
    },
  },
];

export const TOOL_NAMES = new Set(TOOLS.map((tool) => tool.name));
