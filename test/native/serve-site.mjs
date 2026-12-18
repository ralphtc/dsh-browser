import { startSite } from "../fixtures/site.mjs";
const site = await startSite(Number(process.env.SITE_PORT || 3198));
console.log("site on " + site.base);
