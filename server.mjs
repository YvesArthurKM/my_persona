// Run locally with: node --env-file=.env server.mjs
import { createServer } from "node:http";
import { handleRequest } from "./app.mjs";

const port = Number(process.env.PORT || 3000);
createServer((request, response) => handleRequest(request, response))
  .listen(port, "127.0.0.1", () => console.log(`Open http://localhost:${port}`));
