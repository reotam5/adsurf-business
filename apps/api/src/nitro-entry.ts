import { app } from "./server.js";

await app.ready();

export default (req: any, res: any) => {
  app.server.emit("request", req, res);
};
