import * as route0 from "./routes/api/auth/name/handler";
import * as route1 from "./routes/api/auth/start/handler";
import * as route2 from "./routes/api/auth/verify/handler";
import * as route3 from "./routes/api/board/handler";
import * as route4 from "./routes/api/conversations/handler";
import * as route5 from "./routes/api/conversations/[id]/handler";
import * as route6 from "./routes/api/conversations/[id]/files/[file]/handler";
import * as route7 from "./routes/api/conversations/[id]/read/handler";
import * as route8 from "./routes/api/conversations/[id]/replies/handler";
import * as route9 from "./routes/api/email/local/handler";
import * as route10 from "./routes/api/feedback/handler";
import * as route11 from "./routes/api/feedback/[id]/video/handler";
import * as route12 from "./routes/api/items/[id]/vote/handler";
import * as route13 from "./routes/api/linear/webhook/handler";
import * as route14 from "./routes/api/messages/handler";
import * as route15 from "./routes/api/messages/[id]/handler";
import * as route16 from "./routes/api/messages/[id]/files/[file]/handler";
import * as route17 from "./routes/api/messages/[id]/read/handler";
import * as route18 from "./routes/api/messages/[id]/replies/handler";
import * as route19 from "./routes/api/requests/handler";
import * as route20 from "./routes/callback/handler";
import * as route21 from "./routes/callback/company/handler";
import * as route22 from "./routes/logout/handler";
import type { RequestHandler } from "./lib/server/request";
export const routes: [RegExp, Record<string, RequestHandler>][] = [
  [/^\/api\/auth\/name$/, route0],
  [/^\/api\/auth\/start$/, route1],
  [/^\/api\/auth\/verify$/, route2],
  [/^\/api\/board$/, route3],
  [/^\/api\/conversations$/, route4],
  [/^\/api\/conversations\/(?<id>[^\/]+)$/, route5],
  [/^\/api\/conversations\/(?<id>[^\/]+)\/files\/(?<file>[^\/]+)$/, route6],
  [/^\/api\/conversations\/(?<id>[^\/]+)\/read$/, route7],
  [/^\/api\/conversations\/(?<id>[^\/]+)\/replies$/, route8],
  [/^\/api\/email\/local$/, route9],
  [/^\/api\/feedback$/, route10],
  [/^\/api\/feedback\/(?<id>[^\/]+)\/video$/, route11],
  [/^\/api\/items\/(?<id>[^\/]+)\/vote$/, route12],
  [/^\/api\/linear\/webhook$/, route13],
  [/^\/api\/messages$/, route14],
  [/^\/api\/messages\/(?<id>[^\/]+)$/, route15],
  [/^\/api\/messages\/(?<id>[^\/]+)\/files\/(?<file>[^\/]+)$/, route16],
  [/^\/api\/messages\/(?<id>[^\/]+)\/read$/, route17],
  [/^\/api\/messages\/(?<id>[^\/]+)\/replies$/, route18],
  [/^\/api\/requests$/, route19],
  [/^\/callback$/, route20],
  [/^\/callback\/company$/, route21],
  [/^\/logout$/, route22],
];
