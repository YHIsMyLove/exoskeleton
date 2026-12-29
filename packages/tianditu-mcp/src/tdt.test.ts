import { describe, expect, it } from "vitest";
import { createTdtClient, parseDriveXml, parseWktBoundary, type TdtFetch } from "./tdt.js";

const jsonResponse = (value: unknown, status = 200): Response =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });

function fakeFetch(handler: (url: string) => Response): {
  fetchImpl: TdtFetch;
  urls: string[];
  inits: Array<RequestInit | undefined>;
} {
  const urls: string[] = [];
  const inits: Array<RequestInit | undefined> = [];
  return {
    urls,
    inits,
    fetchImpl: async (url: string, init?: RequestInit) => {
      urls.push(url);
      inits.push(init);
      return handler(url);
    },
  };
}

const clientWith = (fetchImpl: TdtFetch, apiKey = "test-key") =>
  createTdtClient({ apiKey, baseUrl: "https://api.tianditu.gov.cn", fetchImpl });

describe("createTdtClient / tdt_poi_search", () => {
  it("普通搜索默认补全国范围与 level=12，并把 pois 的 lonlat 拆成 lon/lat", async () => {
    const fake = fakeFetch(() =>
      jsonResponse({
        count: 2,
        resultType: 1,
        keyWord: "庆化实验学校",
        pois: [
          {
            name: "庆化实验学校",
            address: "朔州西路8西南方向100米",
            lonlat: "107.63527,35.70127",
            poiType: "101",
          },
        ],
        status: { infocode: 1000, cndesc: "服务正常" },
      }),
    );
    const client = clientWith(fake.fetchImpl);
    const result = await client.call("tdt_poi_search", { keyword: "庆化实验学校" });

    expect(result).toMatchObject({ total: 2, resultType: 1, keyword: "庆化实验学校" });
    expect(result.items).toEqual([
      expect.objectContaining({
        name: "庆化实验学校",
        lon: 107.63527,
        lat: 35.70127,
        lonlat: "107.63527,35.70127",
      }),
    ]);
    expect(fake.urls).toHaveLength(1);
    expect((fake.inits[0]?.headers as Record<string, string> | undefined)?.["User-Agent"]).toMatch(
      /Mozilla/,
    );
    const url = new URL(fake.urls[0]);
    expect(url.pathname).toBe("/v2/search");
    expect(url.searchParams.get("type")).toBe("query");
    expect(url.searchParams.get("tk")).toBe("test-key");
    const postStr = JSON.parse(url.searchParams.get("postStr") ?? "{}");
    expect(postStr).toMatchObject({
      keyWord: "庆化实验学校",
      queryType: 1,
      mapBound: "73.0,18.0,136.0,54.0",
      level: 12,
      start: 0,
      count: 10,
    });
  });

  it("周边搜索把 mode=around 映射成 queryType=3 并强制要求中心与半径", async () => {
    const fake = fakeFetch(() =>
      jsonResponse({ count: 0, resultType: 1, pois: [], status: { infocode: 3001 } }),
    );
    const client = clientWith(fake.fetchImpl);
    await expect(
      client.call("tdt_poi_search", {
        keyword: "学校",
        mode: "around",
        pointLonlat: "107.64,35.73",
      }),
    ).rejects.toThrow(/pointLonlat 与 queryRadius/);

    const result = await client.call("tdt_poi_search", {
      keyword: "学校",
      mode: "around",
      pointLonlat: "107.64,35.73",
      queryRadius: 2000,
    });
    expect(result.total).toBe(0);
    const postStr = JSON.parse(new URL(fake.urls[0]).searchParams.get("postStr") ?? "{}");
    expect(postStr).toMatchObject({
      queryType: 3,
      pointLonlat: "107.64,35.73",
      queryRadius: 2000,
    });
  });

  it("接口返回非 1000/3001 信息码时抛错并带中文描述", async () => {
    const fake = fakeFetch(() =>
      jsonResponse({ status: { infocode: 2003, cndesc: "Parameter missing" } }),
    );
    const client = clientWith(fake.fetchImpl);
    await expect(client.call("tdt_poi_search", { keyword: "x" })).rejects.toThrow(
      /2003.*Parameter missing/,
    );
  });

  it("mode=view 缺 mapBound 或 level 时明确报错，category/division 缺 specify 也报错", async () => {
    const client = clientWith(fakeFetch(() => jsonResponse({})).fetchImpl);
    await expect(client.call("tdt_poi_search", { keyword: "x", mode: "view" })).rejects.toThrow(
      /mapBound 与 level/,
    );
    await expect(client.call("tdt_poi_search", { keyword: "x", mode: "division" })).rejects.toThrow(
      /specify/,
    );
    await expect(client.call("tdt_poi_search", { keyword: "x", mode: "polygon" })).rejects.toThrow(
      /polygon 模式需要 polygon/,
    );
  });
});

describe("createTdtClient / 地理编码与逆地理编码", () => {
  it("地图地理编码返回数值 lon/lat", async () => {
    const fake = fakeFetch(() =>
      jsonResponse({
        status: "0",
        msg: "ok",
        location: {
          score: 100,
          level: "兴趣点",
          lon: "107.63837",
          lat: "35.70166",
          keyWord: "北京市海淀区中关村第一小学",
        },
      }),
    );
    const result = await clientWith(fake.fetchImpl).call("tdt_addr_to_geocode", {
      address: "北京市海淀区中关村第一小学",
    });
    expect(result).toMatchObject({ lon: 107.63837, lat: 35.70166, score: 100 });
    const url = new URL(fake.urls[0]);
    expect(url.pathname).toBe("/geocoder");
    expect(JSON.parse(url.searchParams.get("ds") ?? "{}")).toEqual({
      keyWord: "北京市海淀区中关村第一小学",
    });
  });

  it("逆地理编码返回 result 并校验 status", async () => {
    const fake = fakeFetch(() =>
      jsonResponse({
        status: "0",
        result: { formatted_address: "北京市海淀区", addressComponent: { city: "北京市" } },
      }),
    );
    const result = await clientWith(fake.fetchImpl).call("tdt_geocode_to_addr", {
      lon: 107.64,
      lat: 35.73,
    });
    expect(result).toEqual({
      formatted_address: "北京市海淀区",
      addressComponent: { city: "北京市" },
    });
    const url = new URL(fake.urls[0]);
    expect(url.searchParams.get("type")).toBe("geocode");
    expect(JSON.parse(url.searchParams.get("postStr") ?? "{}")).toEqual({
      lon: 107.64,
      lat: 35.73,
    });
  });

  it("状态非 0 时明确失败，不返回空成功", async () => {
    const client = clientWith(
      fakeFetch(() => jsonResponse({ status: "1", msg: "无结果" })).fetchImpl,
    );
    await expect(client.call("tdt_addr_to_geocode", { address: "x" })).rejects.toThrow(/无结果/);
    await expect(client.call("tdt_geocode_to_addr", { lon: 107, lat: 35 })).rejects.toThrow(
      /无结果/,
    );
  });
});

describe("createTdtClient / 路线规划", () => {
  const driveXml = `<?xml version="1.0" encoding="UTF-8" ?>
<result orig='107.638,35.734' mid='' dest='107.63527,35.70127'>
  <routes count='2' time='0.0'>
    <item id='0'>
      <strguide>从南大街向南出发</strguide>
      <signage></signage>
      <streetName>南大街</streetName>
      <nextStreetName>岐黄大道</nextStreetName>
      <tollStatus>0</tollStatus>
      <turnlatlon>107.63799,35.734</turnlatlon>
    </item>
  </routes>
  <distance>4.51</distance>
  <duration>356.0</duration>
  <routelatlon>107.638,35.734;107.63799,35.72;107.63527,35.70127</routelatlon>
  <mapinfo><center>107.63719,35.71761</center><scale>10</scale></mapinfo>
</result>`;

  it("parseDriveXml 解析路线分段、距离、耗时、路线坐标与地图信息", () => {
    expect(parseDriveXml(driveXml)).toEqual({
      origin: "107.638,35.734",
      destination: "107.63527,35.70127",
      distanceKm: 4.51,
      durationSeconds: 356,
      routes: [
        {
          id: "0",
          strguide: "从南大街向南出发",
          signage: "",
          streetName: "南大街",
          nextStreetName: "岐黄大道",
          tollStatus: "0",
          turnlatlon: "107.63799,35.734",
        },
      ],
      routeLine: [
        { lon: 107.638, lat: 35.734 },
        { lon: 107.63799, lat: 35.72 },
        { lon: 107.63527, lat: 35.70127 },
      ],
      geojson: {
        type: "LineString",
        coordinates: [
          [107.638, 35.734],
          [107.63799, 35.72],
          [107.63527, 35.70127],
        ],
      },
      mapInfo: { center: "107.63719,35.71761", scale: "10" },
    });
  });

  it("parseDriveXml 缺少或非法 routelatlon 时 routeLine 为空、geojson 为 null", () => {
    const xml = `<result orig='1,2' dest='3,4'><routes></routes><distance>1</distance><duration>60</duration><routelatlon>bad;a,b</routelatlon><mapinfo></mapinfo></result>`;
    const parsed = parseDriveXml(xml);
    expect(parsed.routeLine).toEqual([]);
    expect(parsed.geojson).toBeNull();
  });

  it("驾车规划映射 style 并返回解析后的结构", async () => {
    const fake = fakeFetch(() => new Response(driveXml, { status: 200 }));
    const result = await clientWith(fake.fetchImpl).call("tdt_drive_plan", {
      origin: "107.638,35.734",
      destination: "107.63527,35.70127",
      style: "avoid_highway",
      midpoints: "107.64,35.72",
    });
    expect(result).toMatchObject({ distanceKm: 4.51, style: "avoid_highway" });
    const url = new URL(fake.urls[0]);
    expect(url.pathname).toBe("/drive");
    expect(JSON.parse(url.searchParams.get("postStr") ?? "{}")).toEqual({
      orig: "107.638,35.734",
      dest: "107.63527,35.70127",
      style: "2",
      mid: "107.64,35.72",
    });
  });

  it("公交规划把 resultCode 翻成中文说明，非法坐标直接拒绝", async () => {
    const fake = fakeFetch(() => jsonResponse({ resultCode: 1, searchArea: 2000, results: [] }));
    const client = clientWith(fake.fetchImpl);
    const result = await client.call("tdt_bus_plan", {
      origin: "107.638,35.734",
      destination: "107.63527,35.70127",
    });
    expect(result).toMatchObject({ resultCode: 1, message: "找不到起点" });
    await expect(
      client.call("tdt_bus_plan", { origin: "abc", destination: "107.6,35.7" }),
    ).rejects.toThrow(/origin 必须是/);
  });
});

describe("parseWktBoundary 行政区边界 WKT 转 GeoJSON", () => {
  it("解析 POLYGON 与带空格的多面 MULTIPOLYGON，并补齐未闭合的环", () => {
    expect(parseWktBoundary("POLYGON((116 40,117 40,117 41,116 40))")).toEqual({
      type: "Polygon",
      coordinates: [
        [
          [116, 40],
          [117, 40],
          [117, 41],
          [116, 40],
        ],
      ],
    });
    expect(
      parseWktBoundary("MULTIPOLYGON (((116 40,117 40,117 41)),((118 40,119 40,119 41,118 40)))"),
    ).toEqual({
      type: "MultiPolygon",
      coordinates: [
        [
          [
            [116, 40],
            [117, 40],
            [117, 41],
            [116, 40],
          ],
        ],
        [
          [
            [118, 40],
            [119, 40],
            [119, 41],
            [118, 40],
          ],
        ],
      ],
    });
  });

  it("非面 WKT、括号不配平、点数不足或坐标越界都返回 null", () => {
    expect(parseWktBoundary("POINT(116 40)")).toBeNull();
    expect(parseWktBoundary("POLYGON((116 40,117 40,117 41)")).toBeNull();
    expect(parseWktBoundary("POLYGON((116 40,117 40))")).toBeNull();
    expect(parseWktBoundary("POLYGON((200 40,117 40,117 41,200 40))")).toBeNull();
    expect(parseWktBoundary("")).toBeNull();
  });
});

describe("createTdtClient / tdt_admin_division 行政区划", () => {
  const adminJson = {
    status: 200,
    message: "成功",
    data: {
      suggestion: [],
      district: [
        {
          gb: "156620000",
          name: "甘肃省",
          boundary: "MULTIPOLYGON(((97.2 39.5,97.3 39.6,97.1 39.4,97.2 39.5)))",
          center: { lng: 103.823557, lat: 36.058039 },
          level: 4,
          children: [
            {
              gb: "156620900",
              name: "酒泉市",
              boundary: "POLYGON((98 39,99 39,99 40,98 39))",
              center: { lng: 98.494285, lat: 39.73287 },
              level: 3,
              children: [],
            },
          ],
        },
      ],
    },
  };

  const normalizedGansu = {
    name: "甘肃省",
    gb: "156620000",
    level: 4,
    levelName: "省级",
    center: { lon: 103.823557, lat: 36.058039 },
    geojson: {
      type: "MultiPolygon",
      coordinates: [
        [
          [
            [97.2, 39.5],
            [97.3, 39.6],
            [97.1, 39.4],
            [97.2, 39.5],
          ],
        ],
      ],
    },
  };

  it("按名称查询并展开下级、返回边界 GeoJSON 与 FeatureCollection", async () => {
    const fake = fakeFetch(() => jsonResponse(adminJson));
    const result = await clientWith(fake.fetchImpl).call("tdt_admin_division", {
      keyword: "甘肃",
      childLevel: 1,
      extensions: true,
    });

    const url = new URL(fake.urls[0]);
    expect(url.pathname).toBe("/v2/administrative");
    expect(url.searchParams.get("keyword")).toBe("甘肃");
    expect(url.searchParams.get("childLevel")).toBe("1");
    expect(url.searchParams.get("extensions")).toBe("true");
    expect(url.searchParams.get("tk")).toBe("test-key");

    expect(result).toMatchObject({
      status: 200,
      message: "成功",
      keyword: "甘肃",
      childLevel: 1,
      extensions: true,
      suggestion: [],
      count: 1,
    });
    expect(result.districts).toEqual([
      {
        ...normalizedGansu,
        children: [
          {
            name: "酒泉市",
            gb: "156620900",
            level: 3,
            levelName: "市级",
            center: { lon: 98.494285, lat: 39.73287 },
            geojson: {
              type: "Polygon",
              coordinates: [
                [
                  [98, 39],
                  [99, 39],
                  [99, 40],
                  [98, 39],
                ],
              ],
            },
            children: [],
          },
        ],
      },
    ]);
    const collection = result.featureCollection as {
      type: string;
      features: Array<{ properties: Record<string, unknown>; geometry: unknown }>;
    };
    expect(collection.type).toBe("FeatureCollection");
    expect(collection.features).toHaveLength(2);
    expect(collection.features[0].properties).toMatchObject({
      name: "甘肃省",
      gb: "156620000",
      levelName: "省级",
    });
    expect(collection.features[1].properties).toMatchObject({
      name: "酒泉市",
      gb: "156620900",
      levelName: "市级",
    });
  });

  it("缺省 childLevel=0、extensions=false；单字符只返回 suggestion 候选词", async () => {
    const fake = fakeFetch(() =>
      jsonResponse({
        status: 200,
        message: "成功",
        data: { suggestion: ["北京", "北海"], district: [] },
      }),
    );
    const result = await clientWith(fake.fetchImpl).call("tdt_admin_division", {
      keyword: "北",
    });
    const url = new URL(fake.urls[0]);
    expect(url.searchParams.get("childLevel")).toBe("0");
    expect(url.searchParams.get("extensions")).toBe("false");
    expect(result).toMatchObject({
      keyword: "北",
      childLevel: 0,
      extensions: false,
      suggestion: ["北京", "北海"],
      districts: [],
      count: 0,
      featureCollection: null,
    });
  });

  it("boundary 非法时不报错，仅 geojson/featureCollection 为 null", async () => {
    const fake = fakeFetch(() =>
      jsonResponse({
        status: 200,
        message: "成功",
        data: {
          suggestion: [],
          district: [
            {
              name: "某区",
              gb: "156621000",
              boundary: "not-wkt",
              center: { lng: 107.6, lat: 35.7 },
              level: 2,
            },
          ],
        },
      }),
    );
    const result = await clientWith(fake.fetchImpl).call("tdt_admin_division", {
      keyword: "某区",
      extensions: "true",
    });
    expect(result.extensions).toBe(true);
    expect(result).toMatchObject({
      count: 1,
      featureCollection: null,
    });
    expect(result.districts).toEqual([
      {
        name: "某区",
        gb: "156621000",
        level: 2,
        levelName: "区县级",
        center: { lon: 107.6, lat: 35.7 },
        geojson: null,
        children: [],
      },
    ]);
  });

  it("非法参数与接口异常明确报错", async () => {
    const client = clientWith(fakeFetch(() => jsonResponse({})).fetchImpl);
    await expect(client.call("tdt_admin_division", {})).rejects.toThrow(/keyword/);
    await expect(
      client.call("tdt_admin_division", { keyword: "北京", childLevel: 4 }),
    ).rejects.toThrow(/childLevel 必须是 0-3/);
    await expect(
      client.call("tdt_admin_division", { keyword: "北京", childLevel: 1.5 }),
    ).rejects.toThrow(/childLevel 必须是 0-3/);
    await expect(
      client.call("tdt_admin_division", { keyword: "北京", extensions: "yes" }),
    ).rejects.toThrow(/布尔值/);

    const failing = clientWith(
      fakeFetch(() => jsonResponse({ status: 400, message: "参数错误" })).fetchImpl,
    );
    await expect(failing.call("tdt_admin_division", { keyword: "北京" })).rejects.toThrow(
      /行政区划失败（400）：参数错误/,
    );
  });
});

describe("createTdtClient / key 与网络失败", () => {
  it("未配置 TIANDITU_API_KEY 时明确报错，不发起请求", async () => {
    let called = false;
    const client = clientWith(async () => {
      called = true;
      return jsonResponse({});
    }, "");
    await expect(client.call("tdt_addr_to_geocode", { address: "x" })).rejects.toThrow(
      /TIANDITU_API_KEY/,
    );
    expect(called).toBe(false);
  });

  it("HTTP 非 2xx 与无效 JSON 都明确失败", async () => {
    await expect(
      clientWith(fakeFetch(() => new Response("bad", { status: 500 })).fetchImpl).call(
        "tdt_addr_to_geocode",
        { address: "x" },
      ),
    ).rejects.toThrow(/HTTP 500/);
    await expect(
      clientWith(fakeFetch(() => new Response("not-json", { status: 200 })).fetchImpl).call(
        "tdt_addr_to_geocode",
        { address: "x" },
      ),
    ).rejects.toThrow(/JSON/);
  });
});
