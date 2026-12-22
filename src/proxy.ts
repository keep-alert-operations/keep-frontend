import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

// Forwards /api and /auth to the trusted Product API named by KEEP_BACKEND_URL, read
// on every request so that one image serves every environment (REV-89). Where ingress
// routes both prefixes straight to Python, no request reaches this file.
//
// Next.js puts the address in the x-middleware-rewrite response header, so an address
// with credentials ("@") is refused.
const BACKEND = /^https?:\/\/[^\s?#@]+$/;

export function proxy(request: NextRequest) {
  const backend = process.env.KEEP_BACKEND_URL;
  // Without this answer, the workspace's catch-all page would answer 200 with HTML.
  if (!backend) return new NextResponse("Not Found", { status: 404 });
  if (!BACKEND.test(backend)) {
    console.error(
      "KEEP_BACKEND_URL must be an absolute trusted HTTP(S) origin without credentials",
    );
    return new NextResponse("Internal Server Error", { status: 500 });
  }
  const { pathname, search } = request.nextUrl;
  return NextResponse.rewrite(
    new URL(backend.replace(/\/$/, "") + pathname + search),
  );
}

export const config = { matcher: ["/api/:path*", "/auth/:path*"] };
