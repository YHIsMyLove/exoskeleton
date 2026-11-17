// 本地 mock REST 服务：模拟智能图像识别平台的 2 个接口
// GET  /gaeaAI/AI/tasks/operation/ImageTaskStatusQuery/:task_id  影像任务进度查询
// POST /gaeaAI/AI/tasks/operation/ImageTaskCancel/:task_id       影像任务取消
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const PORT = 18081;
const LOG = path.join(import.meta.dirname, "..", "logs", "mock-requests.jsonl");

function log(entry) {
  fs.appendFileSync(LOG, JSON.stringify(entry) + "\n");
  console.log(`[mock] ${entry.method} ${entry.url}`);
}

const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    log({ t: new Date().toISOString(), method: req.method, url: req.url, path: url.pathname, body });

    const send = (status, obj) => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(obj));
    };

    const progress = url.pathname.match(/^\/gaeaAI\/AI\/tasks\/operation\/ImageTaskStatusQuery\/([^/]+)$/);
    if (progress && req.method === "GET") {
      return send(200, {
        code: 200,
        message: "success",
        data: {
          task_id: decodeURIComponent(progress[1]),
          task_name: "河道疑似违建影像识别",
          status: "RUNNING",
          progress: 62,
          start_time: "2026-11-17 14:03:11",
        },
      });
    }

    const cancel = url.pathname.match(/^\/gaeaAI\/AI\/tasks\/operation\/ImageTaskCancel\/([^/]+)$/);
    if (cancel && req.method === "POST") {
      return send(200, { code: 200, message: "cancelled", data: { task_id: decodeURIComponent(cancel[1]) } });
    }

    send(404, { code: 404, message: `mock 未实现该接口: ${req.method} ${url.pathname}` });
  });
});

server.listen(PORT, "127.0.0.1", () => console.log(`[mock] listening on http://127.0.0.1:${PORT}`));
