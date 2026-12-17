// Vercel Function: every store route goes through one web-standard handler (see vercel.json rewrites).
import { handle } from "../src/app.js";

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const DELETE = handle;
export const OPTIONS = handle;
